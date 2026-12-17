/**
 * Stage 2, Task 2: a saved page's text, made without running the page. Readability's article (jsdom, no script, no
 * fetch, a silent console) in a worker that gets and gives text by message only; else the whole page's text, by the ONE
 * markupToText, in the same worker run. The worker pool has the page cleaner's limits (R104 I2, R107): 2 at once, 8
 * waiting, a time budget, a heap cap. Ruling R847 (2): nothing of the page is parsed or decoded on the main thread; one
 * job is at most two worker runs — when the first runs out of time or memory or fails, a second makes ONLY the whole
 * page's text under its own budget; when that fails too, or the queue is full, the page gets no text now. Ruling R847 (4):
 * a time-out, or the job's stop, really ends its worker.
 */
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { BroadcastChannel, Worker } from "node:worker_threads";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Asset, SourceFile } from "@ao/core";
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { sourceResolver, useResolverForTests } from "../resources.js";
import { stripHtmlSnapshot } from "./browser-capture.js";
import { articleText } from "./page-text-dom.mjs";
import { holdPageTextWorkers } from "./page-text-testing.js";
import {
  PAGE_TEXT_KIND,
  PAGE_TEXT_LOAD_HOLD_MS,
  PAGE_TEXT_MAX_CHARS,
  PAGE_TEXT_MAX_HTML_CHARS,
  PAGE_TEXT_MAX_WAITING,
  PAGE_TEXT_MAX_WORKERS,
  PAGE_TEXT_MIN_ARTICLE_CHARS,
  PAGE_TEXT_TIMEOUT_MS,
  PAGE_TEXT_WHOLE_TIMEOUT_MS,
  pageTextApplies,
  pageTextNeeded,
  pageTextOf,
  pageTextStats,
  pageTextTuning,
  socialPostTextOf,
} from "./page-text.js";

/**
 * Ruling R847 (2): every call of markupToText on the main thread is counted (the one implementation, markup-text.mjs,
 * which extract/names.ts re-exports); none is allowed in any test here. The tests' own expected texts come from the real
 * module (`real`), which is not counted.
 */
const mainThread = vi.hoisted(() => ({ markupToText: 0 }));
vi.mock("../extract/markup-text.mjs", async (orig) => {
  const mod = await orig<typeof import("../extract/markup-text.mjs")>();
  return {
    ...mod,
    markupToText: (...a: Parameters<typeof mod.markupToText>) => {
      mainThread.markupToText++;
      return mod.markupToText(...a);
    },
  };
});
const real = await vi.importActual<typeof import("../extract/markup-text.mjs")>("../extract/markup-text.mjs");
/** The whole page's text as the worker makes it: markupToText, cut at the limit never inside a character. */
const wholeOf = (html: string) => {
  const t = real.markupToText(html, PAGE_TEXT_MAX_CHARS);
  return t.length > PAGE_TEXT_MAX_CHARS ? t.slice(0, /[\uD800-\uDBFF]/.test(t[PAGE_TEXT_MAX_CHARS - 1]!) ? PAGE_TEXT_MAX_CHARS - 1 : PAGE_TEXT_MAX_CHARS) : t;
};
/** The real markupToText as a seam worker imports it (the one implementation). */
const MARKUP_URL = new URL("../extract/markup-text.mjs", import.meta.url).href;

/** jsdom's resource loader (the package ships no types; the library declares none for it). */
const { ResourceLoader } = createRequire(import.meta.url)("jsdom") as { ResourceLoader: { prototype: { fetch: (...a: unknown[]) => unknown } } };

afterEach(() => {
  useResolverForTests(undefined);
  pageTextTuning.timeoutMs = PAGE_TEXT_TIMEOUT_MS;
  pageTextTuning.wholeTimeoutMs = PAGE_TEXT_WHOLE_TIMEOUT_MS;
  pageTextTuning.loadHoldMs = PAGE_TEXT_LOAD_HOLD_MS;
  vi.restoreAllMocks();
  // Ruling R847 (2): the main thread never parsed or decoded a page (counted per test).
  const calls = mainThread.markupToText;
  mainThread.markupToText = 0;
  expect(calls).toBe(0);
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Ruling R847 (4): heartbeats from seam workers (a BroadcastChannel; each beat carries the page's tag, `Tag<word>`).
 * `quietAfter()` waits a moment for beats already sent, then counts the beats of a further window: a worker that still
 * runs beats about 40 times in it.
 */
function heartbeats() {
  const name = `ao-page-text-beat-${Math.random().toString(36).slice(2)}`;
  const chan = new BroadcastChannel(name);
  const counts = new Map<string, number>();
  const firsts = new Map<string, () => void>();
  chan.onmessage = (e: unknown) => {
    const tag = String((e as { data: unknown }).data);
    counts.set(tag, (counts.get(tag) ?? 0) + 1);
    firsts.get(tag)?.();
  };
  onTestFinished(() => chan.close());
  const total = () => [...counts.values()].reduce((a, b) => a + b, 0);
  return {
    name,
    count: (tag: string) => counts.get(tag) ?? 0,
    /** Resolves at the tag's first beat. */
    beating: (tag: string) => (counts.get(tag) ? Promise.resolve() : new Promise<void>((r) => firsts.set(tag, r))),
    /** Beats of `tag` (or of all) in a 400 ms window after a 200 ms grace. */
    async quietAfter(tag?: string): Promise<number> {
      await sleep(200);
      const c0 = tag ? (counts.get(tag) ?? 0) : total();
      await sleep(400);
      return (tag ? (counts.get(tag) ?? 0) : total()) - c0;
    },
  };
}

/** A seam worker body that beats every 10 ms on `chan` with the page's tag and never answers, in both runs. */
const beatingWorker = (chan: string) => `import { BroadcastChannel } from "node:worker_threads";
const beats = new BroadcastChannel(${JSON.stringify(chan)});
parentPort.once("message", (m) => { const tag = /Tag(\\w+)/.exec(String(m.html))?.[1] ?? "none"; setInterval(() => beats.postMessage(tag + ":" + m.mode), 10); });`;

const para = (word: string, n = 40) => `<p>${`${word} sits among ordinary words of a long paragraph, `.repeat(n)}</p>`;
const ARTICLE_PAGE =
  `<html><head><title>A page</title></head><body>` +
  `<header><nav><ul><li><a href="/a">Menuwordqz home</a></li><li><a href="/b">Menuwordqz about</a></li><li><a href="/c">Menuwordqz shop</a></li></ul></nav></header>` +
  `<main><article><h1>The article's heading</h1>${para("Articlewordqx")}${para("Secondparaqx")}${para("Thirdparaqx")}</article></main>` +
  `<footer><p>Footerwordqv copyright</p></footer></body></html>`;
const LINKS_PAGE =
  `<html><body><h1>Links</h1><ul>` +
  Array.from({ length: 30 }, (_, i) => `<li><a href="/p${i}">Linkwordqk ${i}</a></li>`).join("") +
  `</ul></body></html>`;

/** A worker script in place of the real one (the resolver's test seam, R47), written exactly as given. */
async function seamFile(source: string): Promise<URL> {
  const dir = await mkdtemp(join(tmpdir(), "ao-page-text-seam-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "worker.mjs");
  await writeFile(file, source);
  const url = pathToFileURL(file);
  useResolverForTests({ ...sourceResolver(), pageTextWorkerUrl: () => url });
  return url;
}

/** A seam worker: `body` after the import of parentPort; then it reports loaded, as the real worker does (FR-928, R1101). */
const seamWorker = (body: string): Promise<URL> =>
  seamFile(`import { parentPort } from "node:worker_threads";\n${body}\nparentPort.postMessage({ loaded: true });\n`);

/** Resolves once `ok()` holds (checked every 10 ms); throws after `ms`. */
async function until(ok: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("the condition did not come true in time");
    await sleep(10);
  }
}

/** Everything written to the process's own output while `fn` runs (and a moment after, for piped worker output). */
async function processOutput<T>(fn: () => Promise<T>): Promise<{ result: T; out: string }> {
  let out = "";
  const grab = (chunk: unknown) => {
    out += typeof chunk === "string" ? chunk : Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
    return true;
  };
  const so = vi.spyOn(process.stdout, "write").mockImplementation(grab as never);
  const se = vi.spyOn(process.stderr, "write").mockImplementation(grab as never);
  const consoles = (["log", "info", "warn", "error", "debug", "trace"] as const).map((m) => vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void grab(a.map(String).join(" "))));
  try {
    const result = await fn();
    await new Promise((r) => setTimeout(r, 200));
    return { result, out };
  } finally {
    so.mockRestore();
    se.mockRestore();
    for (const c of consoles) c.mockRestore();
  }
}

describe("the constants are the plan's", () => {
  it("kind, thresholds, budget and pool limits", () => {
    expect([PAGE_TEXT_KIND, PAGE_TEXT_MIN_ARTICLE_CHARS, PAGE_TEXT_MAX_CHARS, PAGE_TEXT_TIMEOUT_MS]).toEqual(["page-text", 500, 1_000_000, 15_000]);
    expect([PAGE_TEXT_MAX_WORKERS, PAGE_TEXT_MAX_WAITING]).toEqual([2, 8]);
    expect(pageTextTuning.timeoutMs).toBe(15_000);
    // Ruling R847 (2): the second run's own budget.
    expect(PAGE_TEXT_WHOLE_TIMEOUT_MS).toBe(10_000);
    expect(pageTextTuning.wholeTimeoutMs).toBe(10_000);
  });
});

describe("pageTextOf", () => {
  it("an article page gives Readability's text: the article's words, not the menu's", async () => {
    const r = await pageTextOf(ARTICLE_PAGE);
    expect(r?.method).toBe("readability");
    expect(r!.text).toContain("Articlewordqx");
    expect(r!.text).toContain("Thirdparaqx");
    expect(r!.text).not.toContain("Menuwordqz");
    expect(r!.text).not.toContain("Footerwordqv");
    // Text, never markup; the paragraphs on lines of their own.
    expect(r!.text).not.toMatch(/[<>]/);
    expect(r!.text.split("\n").some((l) => l.startsWith("Secondparaqx"))).toBe(true);
    expect(r!.text.split("\n").some((l) => l.startsWith("Thirdparaqx"))).toBe(true);
  });

  it("a page with no article (a list of links) gives the whole page's text, made by markupToText in the same worker run", async () => {
    const before = pageTextStats().started;
    const r = await pageTextOf(LINKS_PAGE);
    expect(r).toEqual({ text: wholeOf(LINKS_PAGE), method: "whole-page" });
    expect(r!.text).toContain("Linkwordqk 29");
    expect(pageTextStats().started - before).toBe(1);
  });

  it("an article shorter than 500 characters gives the whole page's text", async () => {
    const page = `<html><body><nav>Navwordqn</nav><article><h1>Short</h1><p>${"x".repeat(420)} Shortwordqs</p></article></body></html>`;
    const before = pageTextStats().started;
    const r = await pageTextOf(page);
    expect(r).toEqual({ text: wholeOf(page), method: "whole-page" });
    expect(r!.text).toContain("Navwordqn");
    expect(pageTextStats().started - before).toBe(1);
  });

  describe("Ruling R847 (6): the 500-character threshold at its edge, through the real worker", () => {
    // One paragraph in an article: its text is the article's text, exactly `n` characters.
    const edge = (n: number) => {
      const body = "Edgewordqe " + "abcdefghi ".repeat(60);
      const p = body.slice(0, n - 1).trimEnd().padEnd(n - 1, "z") + "!";
      return `<html><body><nav><a href="/">Edgenavqe</a></nav><article><p>${p}</p></article></body></html>`;
    };
    it("an article of exactly 500 characters is Readability's", async () => {
      const r = await pageTextOf(edge(500));
      expect(r?.method).toBe("readability");
      expect(r!.text).toHaveLength(500);
      expect(r!.text).not.toContain("Edgenavqe");
    });
    it("an article of 499 characters gives the whole page's text", async () => {
      const r = await pageTextOf(edge(499));
      expect(r).toEqual({ text: wholeOf(edge(499)), method: "whole-page" });
      expect(r!.text).toContain("Edgenavqe");
    });
  });

  it("a page with no text at all gives none", async () => {
    expect(await pageTextOf(`<html><head><title>only a title</title></head><body><img alt=""><div>   </div></body></html>`)).toBeUndefined();
  });

  describe("no script of the page runs and nothing is fetched while its text is made", () => {
    let server: Server;
    let hits: string[];
    let port: number;
    beforeAll(async () => {
      hits = [];
      server = createServer((req, res) => {
        hits.push(req.url ?? "");
        res.writeHead(200, { "content-type": req.url?.endsWith(".css") ? "text/css" : "text/html" });
        res.end(req.url?.endsWith(".css") ? "p { color: red }" : "<p>framed</p>");
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
      port = (server.address() as { port: number }).port;
      return () => new Promise<void>((r) => server.close(() => r()));
    });

    /** A page with every way a page could run or fetch something; each script marks the article's text if it runs. */
    const hostile = (base: string) =>
      `<html><head><link rel="stylesheet" href="${base}/style.css"><style>@import url("${base}/import.css");</style>` +
      `<script src="${base}/remote.js"></script><script>globalThis.__ran = 1;</script></head>` +
      `<body onload="document.querySelector('article p').append(' Onloadqj')">` +
      `<img src="${base}/x.png" onerror="document.querySelector('article p').append(' Onerrorqj')">` +
      `<iframe src="${base}/frame.html"></iframe><iframe srcdoc="<script>parent.document.querySelector('article p').append(' Srcdocqj')</script>"></iframe>` +
      `<object data="${base}/obj.html"></object><video poster="${base}/poster.png"></video>` +
      `<article><h1>Heading</h1>${para("Bodywordqj")}${para("Morewordqj")}</article>` +
      `<script>globalThis.__ran = 1; document.querySelector("article p").append(" Scriptranqj"); fetch("${base}/fetch"); new XMLHttpRequest().open("GET", "${base}/xhr");</script>` +
      `<style>a{color:red;}} @media {{{ </style><style>@import url(x.css); .a{</style></body></html>`;
    const MARKS = ["Scriptranqj", "Onerrorqj", "Srcdocqj", "Onloadqj"];

    it("in the worker: the unstripped page's scripts never run, nothing is fetched, nothing reaches the console", async () => {
      const { result, out } = await processOutput(() => pageTextOf(hostile(`http://127.0.0.1:${port}`)));
      expect(result?.method).toBe("readability");
      expect(result!.text).toContain("Bodywordqj");
      for (const w of MARKS) expect(result!.text, w).not.toContain(w);
      expect((globalThis as { __ran?: unknown }).__ran).toBeUndefined();
      await new Promise((r) => setTimeout(r, 300));
      expect(hits).toEqual([]);
      expect(out).toBe("");
    });

    it("in the worker's own code: no script runs, no resource is asked for, and a page's CSS and markup errors reach no console", async () => {
      const asked = vi.spyOn(ResourceLoader.prototype, "fetch");
      const { result, out } = await processOutput(async () => articleText(hostile(`http://127.0.0.1:${port}`), { minChars: PAGE_TEXT_MIN_ARTICLE_CHARS, maxChars: PAGE_TEXT_MAX_CHARS }));
      expect(result).toContain("Bodywordqj");
      for (const w of MARKS) expect(result, w).not.toContain(w);
      expect((globalThis as { __ran?: unknown }).__ran).toBeUndefined();
      expect(asked).not.toHaveBeenCalled();
      expect(out).toBe("");
      await new Promise((r) => setTimeout(r, 300));
      expect(hits).toEqual([]);
    });
  });

  it("the worker's scripts import nothing that can reach a file or the network: they get and give text by message only", async () => {
    const imports = (src: string) => [...src.matchAll(/^\s*import\s[^;]*?from\s+["']([^"']+)["']/gm)].map((m) => m[1]).sort();
    const worker = await readFile(new URL("./page-text-worker.mjs", import.meta.url), "utf8");
    const dom = await readFile(new URL("./page-text-dom.mjs", import.meta.url), "utf8");
    const markup = await readFile(new URL("../extract/markup-text.mjs", import.meta.url), "utf8");
    expect(imports(worker)).toEqual(["../extract/markup-text.mjs", "./page-text-dom.mjs", "node:worker_threads"]);
    expect(imports(dom)).toEqual(["@mozilla/readability", "jsdom"]);
    expect(imports(markup)).toEqual([]);
    const code = (src: string) => src.replace(/^\s*\/\/.*$/gm, "");
    expect(code(markup)).not.toMatch(/import\(|require\(|process\.|globalThis/);
    expect(code(worker)).not.toMatch(/workerData|import\(|require\(/);
    expect(code(dom)).not.toMatch(/import\(|require\(|runScripts|resources\s*:/);
    // The document is made in one place, with the address, the silent console and nothing else.
    expect(code(dom).match(/new JSDOM\([^\n]*/g)).toEqual(['new JSDOM(html, { url: "about:blank", virtualConsole: new VirtualConsole() });']);
  });

  it("whatever a worker writes to its console reaches no output of the process", async () => {
    await seamWorker(`console.log("Workerlogqw"); console.error("Workererrqw"); process.stdout.write("Workerstdoutqw");
parentPort.once("message", () => parentPort.postMessage({ ok: true, text: "Seamtextqw ".repeat(80), method: "readability" }));`);
    const { result, out } = await processOutput(() => pageTextOf("<p>x</p>"));
    expect(result?.method).toBe("readability");
    expect(out).toBe("");
  });

  describe("Ruling R847 (2): when the first run runs out of time or memory, or fails, a second run makes ONLY the whole page's text", () => {
    /** Run (i) behaves as `article` says; run (ii) (mode "whole") answers with the real markupToText, as the real worker does. */
    const secondRunAnswers = (article: string) => `import { markupToText } from ${JSON.stringify(MARKUP_URL)};
parentPort.once("message", (m) => {
  if (m.mode === "whole") { const t = markupToText(String(m.html), m.maxChars); parentPort.postMessage({ ok: true, text: t || null, method: "whole-page" }); return; }
  ${article}
});`;
    const page = `<html><body><article>${para("Loopwordql")}</article></body></html>`;

    it("out of time (a worker that never answers, as Readability looping would): the second run's whole page; the event loop kept turning", async () => {
      await seamWorker(secondRunAnswers(`for (;;) {}`));
      pageTextTuning.timeoutMs = 600;
      let ticks = 0;
      const timer = setInterval(() => ticks++, 20);
      const before = pageTextStats().started;
      const t = Date.now();
      const r = await pageTextOf(page);
      clearInterval(timer);
      expect(Date.now() - t).toBeGreaterThanOrEqual(550);
      expect(r).toEqual({ text: wholeOf(page), method: "whole-page" });
      expect(pageTextStats().started - before).toBe(2);
      expect(ticks).toBeGreaterThanOrEqual(10); // the event loop kept turning while the worker spun
    }, 60_000);

    it("out of memory: ended by its heap cap well before its budget, then the second run", async () => {
      await seamWorker(secondRunAnswers(`const kept = []; for (;;) kept.push(new Array(1 << 20).fill(1.5));`));
      pageTextTuning.timeoutMs = 90_000;
      const t = Date.now();
      expect(await pageTextOf(page)).toEqual({ text: wholeOf(page), method: "whole-page" });
      expect(Date.now() - t).toBeLessThan(60_000);
    }, 120_000);

    it.each([
      ["throws", `throw new Error("broken");`],
      ["answers a text that is not text", `parentPort.postMessage({ ok: true, text: 42, method: "readability" });`],
      ["answers that it failed", `parentPort.postMessage({ ok: false });`],
      ["answers without a method", `parentPort.postMessage({ ok: true, text: "x".repeat(600) });`],
      ["answers a method it was not asked for", `parentPort.postMessage({ ok: true, text: "x".repeat(600), method: "guess" });`],
      ["answers a text longer than the limit", `parentPort.postMessage({ ok: true, text: "x".repeat(${PAGE_TEXT_MAX_CHARS + 1}), method: "readability" });`],
      ["answers an empty text", `parentPort.postMessage({ ok: true, text: "", method: "readability" });`],
    ])("the first run %s: the second run's whole page", async (_name, article) => {
      await seamWorker(secondRunAnswers(article));
      const before = pageTextStats().started;
      expect(await pageTextOf(page)).toEqual({ text: wholeOf(page), method: "whole-page" });
      expect(pageTextStats().started - before).toBe(2);
    });

    it("a second run answers only the whole page: an article from it is not taken", async () => {
      await seamWorker(`parentPort.once("message", (m) => { if (m.mode === "whole") parentPort.postMessage({ ok: true, text: "y".repeat(600), method: "readability" }); else for (;;) {} });`);
      pageTextTuning.timeoutMs = 300;
      expect(await pageTextOf(page)).toBeUndefined();
    });

    it("when the second run fails too, the page gets no text now: two runs, never a third, each under its own budget", async () => {
      await seamWorker(`parentPort.once("message", () => { for (;;) {} });`);
      pageTextTuning.timeoutMs = 400;
      pageTextTuning.wholeTimeoutMs = 700;
      const before = pageTextStats().started;
      const t = Date.now();
      expect(await pageTextOf(page)).toBeUndefined();
      const took = Date.now() - t;
      expect(took).toBeGreaterThanOrEqual(1_050);
      expect(took).toBeLessThan(10_000);
      expect(pageTextStats().started - before).toBe(2);
      expect([pageTextStats().active, pageTextStats().queued]).toEqual([0, 0]);
    }, 30_000);

    it("the first run answers \"no article\": the whole page comes from that same run, no second run", async () => {
      await seamWorker(`parentPort.once("message", (m) => parentPort.postMessage(m.mode === "article" ? { ok: true, text: "Samerunqs", method: "whole-page" } : { ok: true, text: "Secondrunqs", method: "whole-page" }));`);
      const before = pageTextStats().started;
      expect(await pageTextOf(page)).toEqual({ text: "Samerunqs", method: "whole-page" });
      expect(pageTextStats().started - before).toBe(1);
    });

    it("an installation without the worker's script: no text now", async () => {
      useResolverForTests({
        ...sourceResolver(),
        pageTextWorkerUrl: () => {
          throw new Error("missing");
        },
      });
      expect(await pageTextOf(page)).toBeUndefined();
      expect([pageTextStats().active, pageTextStats().queued]).toEqual([0, 0]);
    });
  });

  describe("Ruling R847 (4): a time-out, or the job's stop, really ends the worker", () => {
    it("after the time-outs of both runs the worker's heartbeats stop", async () => {
      const beats = heartbeats();
      await seamWorker(beatingWorker(beats.name));
      pageTextTuning.timeoutMs = 300;
      pageTextTuning.wholeTimeoutMs = 300;
      const job = pageTextOf("<p>Tagtimeoutqt</p>");
      await beats.beating("timeoutqt:article");
      expect(await job).toBeUndefined();
      expect(beats.count("timeoutqt:whole")).toBeGreaterThan(0); // the second run started, and beat too
      expect(await beats.quietAfter()).toBeLessThanOrEqual(1);
    }, 30_000);

    it("a running worker is ended at its job's stop, not at its budget; a waiting job leaves the queue at once", async () => {
      const beats = heartbeats();
      await seamWorker(beatingWorker(beats.name));
      pageTextTuning.timeoutMs = 60_000;
      const stopA = new AbortController();
      const stopB = new AbortController();
      const others = new AbortController();
      onTestFinished(() => others.abort());
      const a = pageTextOf("<p>Tagrunqa</p>", stopA.signal);
      const o = pageTextOf("<p>Tagotherqo</p>", others.signal);
      await Promise.all([beats.beating("runqa:article"), beats.beating("otherqo:article")]);
      const b = pageTextOf("<p>Tagwaitqb</p>", stopB.signal);
      expect(pageTextStats()).toMatchObject({ active: 2, queued: 1 });
      const t = Date.now();
      stopB.abort();
      expect(pageTextStats()).toMatchObject({ active: 2, queued: 0 });
      stopA.abort();
      expect(pageTextStats()).toMatchObject({ active: 1, queued: 0 });
      expect(await a).toBeUndefined();
      expect(await b).toBeUndefined();
      expect(Date.now() - t).toBeLessThan(5_000);
      expect(await beats.quietAfter("runqa:article")).toBeLessThanOrEqual(1);
      expect(beats.count("waitqb:article")).toBe(0); // the waiting page never reached a worker
      expect(beats.count("runqa:whole")).toBe(0); // a stopped job has no second run
      expect(await beats.quietAfter("otherqo:article")).toBeGreaterThan(10); // the other job goes on
      others.abort();
      expect(await o).toBeUndefined();
    }, 30_000);

    it("a job whose stop is already given starts nothing", async () => {
      const beats = heartbeats();
      await seamWorker(beatingWorker(beats.name));
      const before = pageTextStats().started;
      expect(await pageTextOf("<p>Tagdeadqd</p>", AbortSignal.abort())).toBeUndefined();
      expect(pageTextStats().started).toBe(before);
    });

    it("a stop that lands after the job's turn is granted but before its worker starts: no worker starts, the job ends at once", async () => {
      const beats = heartbeats();
      await seamWorker(beatingWorker(beats.name));
      expect(pageTextTuning.timeoutMs).toBe(PAGE_TEXT_TIMEOUT_MS); // the 15 s budget the job must not wait for
      const stop = new AbortController();
      const before = pageTextStats().started;
      const t = Date.now();
      const job = pageTextOf("<p>Taggapqg</p>", stop.signal);
      // pageTextOf took its turn synchronously (a free slot, none waiting) and awaits it: its worker is not started yet.
      expect(pageTextStats()).toMatchObject({ active: 1, queued: 0, started: before });
      stop.abort(); // in the gap between the turn and the worker's start
      expect(await job).toBeUndefined();
      expect(Date.now() - t).toBeLessThan(5_000);
      expect(pageTextStats().started).toBe(before);
      expect(await beats.quietAfter()).toBe(0);
      expect(beats.count("gapqg:article")).toBe(0);
      expect([pageTextStats().active, pageTextStats().queued]).toEqual([0, 0]);
    }, 60_000);
  });

  it("each worker's heap is capped at 256 MB", async () => {
    await seamWorker(`import { getHeapStatistics } from "node:v8";
parentPort.once("message", () => parentPort.postMessage({ ok: true, text: "heap " + Math.round(getHeapStatistics().heap_size_limit / 2 ** 20) + " " + "pad ".repeat(200), method: "readability" }));`);
    const r = await pageTextOf("<p>x</p>");
    const mb = Number(/^heap (\d+)/.exec(r!.text)?.[1]);
    expect(mb).toBeGreaterThanOrEqual(256);
    expect(mb).toBeLessThan(400);
  });

  it("at most 2 workers at once and 8 waiting; beyond that the page gets no text now (Ruling R847 (2): nothing on the main thread)", async () => {
    await seamWorker(`parentPort.once("message", () => setTimeout(() => parentPort.postMessage({ ok: true, text: "Slowtextqp ".repeat(80), method: "readability" }), 400));`);
    const before = pageTextStats();
    const jobs = Array.from({ length: 12 }, () => pageTextOf("<p>Wholeqp</p>"));
    expect(pageTextStats()).toMatchObject({ active: 2, queued: 8 });
    const all = await Promise.all(jobs);
    const after = pageTextStats();
    expect(after.peak).toBe(2);
    expect(after.started - before.started).toBe(10);
    expect(all.filter((r) => r?.method === "readability")).toHaveLength(10);
    expect(all.filter((r) => r === undefined)).toHaveLength(2);
    expect([after.active, after.queued]).toEqual([0, 0]);
  }, 60_000);

  it("text longer than 1,000,000 characters is cut there", async () => {
    // Readability's article.
    const long = `<html><body><article><h1>Long</h1>${Array.from({ length: 3_000 }, (_, i) => `<p>Para ${i} ${"lorem ipsum dolor sit amet ".repeat(16)}</p>`).join("")}</article></body></html>`;
    const r = await pageTextOf(long);
    expect(r?.method).toBe("readability");
    expect(r!.text.length).toBe(1_000_000);
    // The whole page's (the first run out of time at once: the real worker's second run): cut there too, never inside a character.
    pageTextTuning.timeoutMs = 1;
    const whole = await pageTextOf(`<html><body><ul><li>${"a".repeat(999_999)}😀 tail</li></ul></body></html>`);
    expect(whole?.method).toBe("whole-page");
    expect(whole!.text.length).toBe(999_999);
    expect(/[\uD800-\uDBFF]$/.test(whole!.text)).toBe(false);
    const ascii = await pageTextOf(`<html><body><ul><li>${"b".repeat(1_200_000)}</li></ul></body></html>`);
    expect(ascii!.text.length).toBe(1_000_000);
  }, 120_000);

  it("Ruling R847 (6): an article with an emoji across the 1,000,000 edge, through the real worker: cut before the emoji, no U+FFFD", async () => {
    const r = await pageTextOf(`<html><body><article><p>${"a".repeat(999_999)}😀 tail of the article</p></article></body></html>`);
    expect(r?.method).toBe("readability");
    expect(r!.text.length).toBe(999_999);
    expect(/[\uD800-\uDBFF]$/.test(r!.text)).toBe(false);
    expect(Buffer.from(r!.text, "utf8").toString("utf8")).not.toContain("\uFFFD");
  }, 120_000);

  describe("hostile pages end in a text or in none, within the limits", () => {
    it.each([
      ["nested 1,999 deep", `<html><body>${"<div>".repeat(1_999)}<p>Deepwordqd</p></body></html>`, "Deepwordqd"],
      // Both just under PAGE_TEXT_MAX_HTML_CHARS (FR-928, R1101): a longer page never reaches a worker.
      ["one text node of 3 MB", `<html><body><p>${"Hugewordqh ".repeat(280_000)}</p></body></html>`, "Hugewordqh"],
      ["120,000 elements", `<html><body><article>${"<span>Manywordqm </span>".repeat(120_000)}</article></body></html>`, "Manywordqm"],
      ["misnested formatting 20,000 times", `<html><body>${"<b><i>Misnestqb</b></i>".repeat(20_000)}</body></html>`, "Misnestqb"],
    ])("%s", async (_name, page, word) => {
      const t = Date.now();
      const r = await pageTextOf(page);
      expect(Date.now() - t).toBeLessThan(PAGE_TEXT_TIMEOUT_MS + PAGE_TEXT_WHOLE_TIMEOUT_MS + 10_000);
      expect(r === undefined || r.text.length <= PAGE_TEXT_MAX_CHARS).toBe(true);
      expect(r!.text).toContain(word);
      expect(r!.text).not.toMatch(/[<>]/);
    }, 90_000);
  });
});

describe("pageTextNeeded for captured web pages", () => {
  const asset = (over: Partial<Asset>): Asset => ({ id: "01J0000000000000000000HTML", sourceId: "s", role: "original", kind: "html-snapshot", path: "p", encrypted: false, sha256: "0".repeat(64), bytes: 1, mime: "text/html", ...over }) as Asset;
  const sf = (type: string, captureMethod: string, assets: Asset[]): SourceFile => ({ source: { type, provenance: { captureMethod } }, assets }) as unknown as SourceFile;
  const html = asset({});
  const child = asset({ id: "01J00000000000000000000TXT", role: "derived", kind: "page-text", mime: "text/plain", derivation: { parents: [html.id], operation: "page-text", provider: "ao-library", ranAt: "local", params: {}, at: "2026-12-03T00:00:00.000Z", triggeredBy: "capture" } });

  it("page_fetch needs a live original without a text child and keeps the social exclusions", () => {
    const page = sf("webpage", "page_fetch", [html]);
    expect(pageTextApplies(page)).toBe(true);
    expect(pageTextNeeded(page)).toBe(html);
    expect(pageTextNeeded(sf("webpage", "page_fetch", [html, child]))).toBeUndefined();
    expect(pageTextNeeded(sf("webpage", "page_fetch", [asset({ kind: "page-pdf" })]))).toBeUndefined();
    expect(pageTextNeeded(sf("webpage", "page_fetch", [asset({ status: "destroyed" })]))).toBeUndefined();
    expect(pageTextNeeded(sf("social-post", "page_fetch", [html]))).toBeUndefined();
    page.source.provenance.originalUrl = "https://www.instagram.com/p/Test/";
    expect(pageTextNeeded(page)).toBeUndefined();
  });

  it("the webpage's browser_capture html-snapshot original without a page-text child", () => {
    expect(pageTextNeeded(sf("webpage", "browser_capture", [asset({ id: "01J000000000000000000SHOT", kind: "screenshot" }), html]))).toBe(html);
    expect(pageTextNeeded(sf("webpage", "browser_capture", [html, child]))).toBeUndefined();
  });

  it("a social post saved with the extension, an imported page, a page without its HTML or with its HTML destroyed: none", () => {
    expect(pageTextNeeded(sf("social-post", "browser_capture", [html]))).toBeUndefined();
    expect(pageTextNeeded(sf("webpage", "manual_upload", [html]))).toBeUndefined();
    expect(pageTextNeeded(sf("webpage", "downloader", [html]))).toBeUndefined();
    expect(pageTextNeeded(sf("webpage", "browser_capture", [asset({ kind: "screenshot" })]))).toBeUndefined();
    expect(pageTextNeeded(sf("webpage", "browser_capture", [asset({ status: "destroyed" })]))).toBeUndefined();
    expect(pageTextNeeded(sf("webpage", "browser_capture", [asset({ role: "derived" })]))).toBeUndefined();
  });

  it("a page-text child that was destroyed, or one of another file, does not count", () => {
    expect(pageTextNeeded(sf("webpage", "browser_capture", [html, { ...child, status: "destroyed" } as Asset]))).toBe(html);
    expect(pageTextNeeded(sf("webpage", "browser_capture", [html, { ...child, derivation: { ...child.derivation!, parents: ["01J0000000000000000000OTHR"] } } as Asset]))).toBe(html);
  });

  it("the one choice of which sources get a text is pageTextApplies", () => {
    expect(pageTextApplies(sf("webpage", "browser_capture", []))).toBe(true);
    expect(pageTextApplies(sf("social-post", "browser_capture", []))).toBe(false);
    expect(pageTextApplies(sf("webpage", "manual_upload", []))).toBe(false);
  });
});

// ------------------------------------------------------------------------------------------
// FR-928 (R1101, step 1): a page-text worker can never end the library service. Guard A: a page whose (stripped) HTML is
// longer than PAGE_TEXT_MAX_HTML_CHARS never reaches a worker — Node gives a worker at its heap cap about 16 MB more
// while it stops it, and one larger allocation there ends the whole process (CI #534, #542). Guard B: a stop asked while
// a worker still loads its modules is held until the worker reports that it has loaded — terminate() during the
// instantiation of ES modules loaded with require() ends the whole process ("IsGraphAsync", CI #547).

/** PAGE_TEXT_MAX_HTML_CHARS as measured (page-text.ts); the inputs below are built from it. */
const HTML_LIMIT = 3 * 1024 * 1024;

/** NODE_OPTIONS without its process-wide heap setting, which would override the worker caps under test; every other option kept. */
const withoutHeapSetting = (o: string | undefined) => (o ?? "").replace(/(^|\s)--max[-_]old[-_]space[-_]size(=|\s+)\S+/g, "").trim();
const PAGE_TEXT_TS = new URL("./page-text.ts", import.meta.url).href;
const RESOURCES_TS = new URL("../resources.ts", import.meta.url).href;
/** tsx's API (its "./esm/api" export), which registers tsx for the thread that calls it only. */
const TSX_API = pathToFileURL(join(dirname(createRequire(import.meta.url).resolve("tsx/package.json")), "dist", "esm", "api", "index.mjs")).href;

interface ChildRun<T> {
  code: number | null;
  signal: NodeJS.Signals | null;
  /** The first line of a fatal error of V8, when the child printed one. */
  fatal: string | null;
  /** What the child printed on its line "AO_CHILD <json>". */
  result: T | undefined;
}

/**
 * Runs `source` (an ES module) in a child process: with `--max-old-space-size=<heapMb>`, as the desktop shell starts the
 * service (src-tauri/src/service.rs), or with no heap setting at all (each worker then has its own cap). A fatal error of
 * V8 then fails the test instead of ending the test runner. tsx loads the child's TypeScript on its main thread only: a
 * worker inherits `--import tsx`, and tsx would then load the worker's require() of ES modules as CommonJS, which is not
 * what the service's workers do (nor vitest's).
 */
async function inChild<T>(source: string, heapMb?: number): Promise<ChildRun<T>> {
  const dir = await mkdtemp(join(tmpdir(), "ao-page-text-child-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const script = join(dir, "child.mjs");
  await writeFile(script, source);
  const boot = join(dir, "boot.mjs");
  await writeFile(boot, `import { register } from ${JSON.stringify(TSX_API)};\nregister();\nawait import(${JSON.stringify(pathToFileURL(script).href)});\n`);
  const child = spawn(process.execPath, [...(heapMb ? [`--max-old-space-size=${heapMb}`] : []), boot], {
    cwd: fileURLToPath(new URL("../..", import.meta.url)),
    env: { ...process.env, NODE_OPTIONS: withoutHeapSetting(process.env.NODE_OPTIONS) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  onTestFinished(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
  child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
  const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>((resolve) => child.once("close", (c, s) => resolve([c, s])));
  const line = stdout.split("\n").find((l) => l.startsWith("AO_CHILD "));
  return { code, signal, fatal: /FATAL ERROR[^\n]*/.exec(stderr)?.[0] ?? null, result: line ? (JSON.parse(line.slice("AO_CHILD ".length)) as T) : undefined };
}

/** The page of `n` U+00A0 as the library stores it: through the real cleaner, which writes each U+00A0 as "&nbsp;". */
async function storedNbspPage(n: number): Promise<string> {
  const one = await stripHtmlSnapshot(`<html><body><p>Nbspwordqn</p><p>\u00a0</p></body></html>`);
  expect(one.split("&nbsp;")).toHaveLength(2);
  return one.replace("&nbsp;", "&nbsp;".repeat(n));
}

describe("FR-928 (R1101) Guard A: a page longer than PAGE_TEXT_MAX_HTML_CHARS never reaches a worker", () => {
  it("the limit is the measured one", () => {
    expect(PAGE_TEXT_MAX_HTML_CHARS).toBe(HTML_LIMIT);
  });

  it("one character over the limit: no worker starts, and the page gets no text now, as when both runs run out of memory (R847 (2)); a page at the limit reaches its worker as before", async () => {
    await seamWorker(`parentPort.once("message", (m) => parentPort.postMessage({ ok: true, text: "Seamlengthqa " + String(m.html).length + " " + "pad ".repeat(150), method: "readability" }));`);
    const at = `<p>${"x".repeat(HTML_LIMIT - 7)}</p>`;
    const over = `<p>${"x".repeat(HTML_LIMIT - 6)}</p>`;
    expect([at.length, over.length]).toEqual([HTML_LIMIT, HTML_LIMIT + 1]);
    const before = pageTextStats().started;
    expect(await pageTextOf(over)).toBeUndefined();
    expect(await socialPostTextOf(over, "Ab_9-z", new AbortController().signal)).toBeUndefined();
    expect(pageTextStats()).toMatchObject({ started: before, active: 0, queued: 0 });
    const r = await pageTextOf(at);
    expect(r?.method).toBe("readability");
    expect(r!.text.startsWith(`Seamlengthqa ${HTML_LIMIT} `)).toBe(true);
    expect(pageTextStats().started).toBe(before + 1);
  }, 60_000);

  it("the 5 MB page of U+00A0 of CI #534 and #542, as stored (each U+00A0 written as \"&nbsp;\": six times its raw length), is far over the limit: no worker starts", async () => {
    const beats = heartbeats();
    await seamWorker(beatingWorker(beats.name));
    pageTextTuning.timeoutMs = 300;
    pageTextTuning.wholeTimeoutMs = 300;
    const raw = 5 * 1024 * 1024 - 100; // the page of browser-capture-text.test.ts
    const page = await storedNbspPage(raw);
    expect(page.length).toBeGreaterThan(6 * raw);
    expect(page.length).toBeGreaterThan(HTML_LIMIT);
    const before = pageTextStats().started;
    expect(await pageTextOf(page)).toBeUndefined();
    expect(pageTextStats().started).toBe(before);
    expect(await beats.quietAfter()).toBe(0);
  }, 60_000);

  it.each([
    ["its own 256 MB cap (no process-wide heap setting)", undefined],
    ["the app's 512 MB setting", 512],
  ] as const)("a page of U+00A0 just under the limit, through the real worker under %s: neither run runs out of memory, the page's text comes back, the process goes on", async (_name, heapMb) => {
    const base = (await storedNbspPage(0)).length;
    const page = await storedNbspPage(Math.floor((HTML_LIMIT - base) / 6));
    expect(page.length).toBeLessThanOrEqual(HTML_LIMIT);
    expect(page.length).toBeGreaterThan(HTML_LIMIT - 6);
    const dir = await mkdtemp(join(tmpdir(), "ao-page-text-limit-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const file = join(dir, "page.html");
    await writeFile(file, page);
    type Run = { article: unknown; afterArticle: number; whole: unknown; started: number; execArgv: string[]; nodeOptions: string };
    const { code, signal, fatal, result } = await inChild<Run>(
      `import { readFile } from "node:fs/promises";
import { pageTextOf, pageTextStats, pageTextTuning } from ${JSON.stringify(PAGE_TEXT_TS)};
const page = await readFile(${JSON.stringify(file)}, "utf8");
// Generous time limits, so that only the memory cap could end a run.
pageTextTuning.timeoutMs = 120_000;
pageTextTuning.wholeTimeoutMs = 120_000;
const article = await pageTextOf(page);
const afterArticle = pageTextStats().started;
// The first run out of time at once: the second run, which makes only the whole page's text.
pageTextTuning.timeoutMs = 1;
const whole = await pageTextOf(page);
console.log("AO_CHILD " + JSON.stringify({ article, afterArticle, whole, started: pageTextStats().started, execArgv: process.execArgv, nodeOptions: process.env.NODE_OPTIONS ?? "" }));
`,
      heapMb,
    );
    expect({ code, signal, fatal }).toEqual({ code: 0, signal: null, fatal: null });
    const r = result!;
    expect(r.nodeOptions).not.toMatch(/max[-_]old[-_]space[-_]size/);
    expect(r.execArgv.filter((a) => /max[-_]old[-_]space[-_]size/.test(a))).toEqual(heapMb ? [`--max-old-space-size=${heapMb}`] : []);
    // One run, not two: the first did not run out of memory (R847 (2) would have started a second).
    expect(r.article).toEqual({ text: "Nbspwordqn", method: "whole-page" });
    expect(r.afterArticle).toBe(1);
    expect(r.whole).toEqual({ text: "Nbspwordqn", method: "whole-page" });
    expect(r.started).toBe(3);
  }, 240_000);
});

describe("FR-928 (R1101): R847 (2) kept under the app's own heap setting (the service's 512 MB ceiling)", () => {
  it("a first run whose memory grows 8 MB at a time ends only its worker: the process goes on, the caller gets the run's own failure, and the second run's whole page comes back", async () => {
    // Node gives a worker at its cap about 16 MB more while it stops it: a run that grows in steps within that ends
    // alone. (A run that grows 48 MB at a time ended the whole process; Guard A keeps the real worker from such steps.)
    const seam = await seamWorker(`import { markupToText } from ${JSON.stringify(MARKUP_URL)};
parentPort.once("message", (m) => {
  if (m.mode === "whole") { const t = markupToText(String(m.html), m.maxChars); parentPort.postMessage({ ok: true, text: t || null, method: "whole-page" }); return; }
  const kept = [];
  for (let i = 0; ; i++) kept.push(String(i % 10).repeat(8 << 20).toUpperCase());
});`);
    const page = `<html><body><article>${para("Smallstepqz")}</article></body></html>`;
    type Run = { text: unknown; ms: number; execArgv: string[]; nodeOptions: string };
    const { code, signal, fatal, result } = await inChild<Run>(
      `import { pageTextOf, pageTextTuning } from ${JSON.stringify(PAGE_TEXT_TS)};
import { sourceResolver, useResolverForTests } from ${JSON.stringify(RESOURCES_TS)};
useResolverForTests({ ...sourceResolver(), pageTextWorkerUrl: () => new URL(${JSON.stringify(seam.href)}) });
// A generous time limit, so that the memory cap, not the clock, ends the first run.
pageTextTuning.timeoutMs = 90_000;
const t = Date.now();
const text = await pageTextOf(${JSON.stringify(page)});
console.log("AO_CHILD " + JSON.stringify({ text, ms: Date.now() - t, execArgv: process.execArgv, nodeOptions: process.env.NODE_OPTIONS ?? "" }));
`,
      512,
    );
    // The process went on: no fatal error of V8 ended it with its worker.
    expect({ code, signal, fatal }).toEqual({ code: 0, signal: null, fatal: null });
    const r = result!;
    expect(r.execArgv).toContain("--max-old-space-size=512");
    expect(r.nodeOptions).not.toMatch(/max[-_]old[-_]space[-_]size/);
    // The caller got the first run's own failure, well before its time limit, and went on to the second run.
    expect(r.text).toEqual({ text: wholeOf(page), method: "whole-page" });
    expect(r.ms).toBeLessThan(60_000);
  }, 150_000);
});

/**
 * An ES module graph whose instantiation is long: root.mjs imports `n` names from hub.mjs, which re-exports `n` one-name
 * modules with `export *`. V8 resolves each imported name through every star export (about n² steps) inside the
 * instantiation, between the hub's initialization and the root's.
 */
async function slowGraph(dir: string, n: number): Promise<string> {
  const graph = join(dir, "graph");
  await mkdir(graph);
  for (let i = 0; i < n; i += 100) {
    await Promise.all(Array.from({ length: Math.min(100, n - i) }, (_, k) => writeFile(join(graph, `s${i + k}.mjs`), `export const v${i + k} = ${i + k};\n`)));
  }
  await writeFile(join(graph, "hub.mjs"), Array.from({ length: n }, (_, i) => `export * from "./s${i}.mjs";`).join("\n") + "\n");
  await writeFile(join(graph, "root.mjs"), `import { ${Array.from({ length: n }, (_, i) => `v${i}`).join(", ")} } from "./hub.mjs";\nexport const count = ${n};\n`);
  return join(graph, "root.mjs");
}
const GRAPH_MODULES = 2_000;

/** Until no job runs or waits and no stop is held (as 64f06582 counts them) and no worker lives (FR-928). */
const idlePool = () => until(() => pageTextStats().active === 0 && pageTextStats().queued === 0 && pageTextStats().held === 0 && !(pageTextStats().alive > 0));

/** The most workers alive at once (pageTextStats().alive) from now to the test's end: sampled every 2 ms and when read. */
function aliveWatch() {
  let most = 0;
  const sample = () => {
    const a = pageTextStats().alive;
    if (a > most) most = a;
  };
  const timer = setInterval(sample, 2);
  onTestFinished(() => clearInterval(timer));
  return {
    sample,
    most: () => {
      sample();
      return most;
    },
  };
}

/** The real worker as a seam worker imports it (the source layout). */
const WORKER_URL = new URL("./page-text-worker.mjs", import.meta.url).href;
/** An Instagram post's page whose caption socialPostText takes (as in social-post-text.test.ts). */
const POST_ID = "Ab_9-z";
const POST_PAGE =
  `<head><link rel="canonical" href="https://instagram.com/p/${POST_ID}/"></head><body><main><article>` +
  `<ul class="_a9z6"><li><div class="_a9zr"><h1 class="_ap3a">Captionqc<br>two &amp; three</h1></div></li><li>reply</li></ul>` +
  `<div><a href="/p/${POST_ID}/"><time datetime="2026-03-14">today</time></a></div></article></main></body>`;

describe("FR-928 (R1101) Guard B: a stop asked while a worker still loads its modules is held until the worker reports that it has loaded", () => {
  it("the hold's limit", () => {
    expect(PAGE_TEXT_LOAD_HOLD_MS).toBe(30_000);
    expect(pageTextTuning.loadHoldMs).toBe(30_000);
  });

  it("stops while the worker instantiates ES modules it loads with require() (as jsdom loads parse5) do not end the process; each stopped job ends at once with no text, as today", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ao-page-text-graph-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const root = await slowGraph(dir, GRAPH_MODULES);
    const name = `ao-page-text-graph-${Math.random().toString(36).slice(2)}`;
    const seam = join(dir, "worker.mjs");
    // Tells the test when it starts loading and when it has loaded; reports loaded to its parent, as the real worker does.
    await writeFile(
      seam,
      `import { createRequire } from "node:module";
import { BroadcastChannel, parentPort } from "node:worker_threads";
const chan = new BroadcastChannel(${JSON.stringify(name)});
chan.postMessage("loading");
createRequire(import.meta.url)(${JSON.stringify(root)});
chan.postMessage("loaded");
parentPort.postMessage({ loaded: true });
parentPort.once("message", () => parentPort.postMessage({ ok: true, text: "Graphtextqg ".repeat(60), method: "readability" }));
`,
    );
    type Run = { first: unknown; ms: number; stops: Array<{ f: number; text: unknown; ms: number; held: unknown }>; stats: Record<string, number> };
    const { code, signal, fatal, result } = await inChild<Run>(`import { BroadcastChannel } from "node:worker_threads";
import { pageTextOf, pageTextStats } from ${JSON.stringify(PAGE_TEXT_TS)};
import { sourceResolver, useResolverForTests } from ${JSON.stringify(RESOURCES_TS)};
useResolverForTests({ ...sourceResolver(), pageTextWorkerUrl: () => new URL(${JSON.stringify(pathToFileURL(seam).href)}) });
const listeners = new Set();
const chan = new BroadcastChannel(${JSON.stringify(name)});
chan.onmessage = (e) => { const at = performance.now(); for (const l of [...listeners]) l(e.data, at); };
/** The time of the next message \`what\` from a worker. */
const next = (what) => new Promise((resolve) => { const l = (d, at) => { if (d === what) { listeners.delete(l); resolve(at); } }; listeners.add(l); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Until no stop is held (at most a minute). */
const settled = async () => { const end = Date.now() + 60_000; while (pageTextStats().held && Date.now() < end) await sleep(5); };
// One run undisturbed: how long its worker takes from the start of its loading to its report.
const loading = next("loading");
const loaded = next("loaded");
const first = await pageTextOf("<p>Graphpageqg</p>");
const ms = (await loaded) - (await loading);
// Then stops at points across the loading, most of which is the instantiation of the graph. The wait before each is a
// busy one: the event loop does not turn, so the worker's report cannot be read before the stop.
const stops = [];
for (const f of [0.25, 0.4, 0.55, 0.7, 0.85]) {
  await settled();
  const stop = new AbortController();
  const at = next("loading");
  const job = pageTextOf("<p>Graphpageqg</p>", stop.signal);
  const until = (await at) + f * ms;
  while (performance.now() < until);
  const t = performance.now();
  stop.abort();
  const text = await job;
  stops.push({ f, text: text ?? null, ms: performance.now() - t, held: pageTextStats().held });
}
await settled();
chan.close();
console.log("AO_CHILD " + JSON.stringify({ first, ms, stops, stats: pageTextStats() }));
`);
    // On the code before Guard B the child ends with "FATAL ERROR: v8::Module::IsGraphAsync" at its first stop.
    expect({ code, signal, fatal }).toEqual({ code: 0, signal: null, fatal: null });
    const r = result!;
    expect(r.first).toEqual({ text: "Graphtextqg ".repeat(60), method: "readability" });
    expect(r.ms).toBeGreaterThan(50);
    expect(r.stops).toHaveLength(5);
    for (const s of r.stops) {
      expect(s).toMatchObject({ text: null, held: 1 });
      expect(s.ms).toBeLessThan(1_000);
    }
    expect(r.stats).toMatchObject({ active: 0, queued: 0, held: 0 });
  }, 180_000);

  it("stops at points across the real worker's loading: none ends the process, each job ends at once with no text, and each held stop is carried out once the worker reports loaded", async () => {
    type Run = { first: { text?: string; method?: string } | undefined; stops: Array<{ d: number; started: number; text: unknown; ms: number; held: unknown }>; settleMs: number; stats: Record<string, number> };
    const { code, signal, fatal, result } = await inChild<Run>(`import { pageTextOf, pageTextStats } from ${JSON.stringify(PAGE_TEXT_TS)};
const page = ${JSON.stringify(`<html><body><article><h1>Real</h1>${para("Realloadqr")}</article></body></html>`)};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Until no stop is held (at most a minute). */
const settled = async () => { const end = Date.now() + 60_000; while (pageTextStats().held && Date.now() < end) await sleep(5); };
const first = await pageTextOf(page);
const stops = [];
for (const d of [0, 2, 5, 10, 20, 40, 80, 120, 160, 200, 250, 300]) {
  await settled();
  const stop = new AbortController();
  const before = pageTextStats().started;
  const job = pageTextOf(page, stop.signal);
  await new Promise((r) => setImmediate(r)); // its worker is started
  // A busy wait: the event loop does not turn, so the worker's report cannot be read before the stop.
  const until = performance.now() + d;
  while (performance.now() < until);
  const t = performance.now();
  stop.abort();
  const text = await job;
  stops.push({ d, started: pageTextStats().started - before, text: text ?? null, ms: performance.now() - t, held: pageTextStats().held });
}
const t = performance.now();
await settled();
console.log("AO_CHILD " + JSON.stringify({ first, stops, settleMs: performance.now() - t, stats: pageTextStats() }));
`);
    expect({ code, signal, fatal }).toEqual({ code: 0, signal: null, fatal: null });
    const r = result!;
    expect(r.first?.method).toBe("readability");
    expect(r.first?.text).toContain("Realloadqr");
    for (const s of r.stops) {
      expect(s).toMatchObject({ started: 1, text: null, held: 1 });
      expect(s.ms).toBeLessThan(1_000);
    }
    // The real worker reports loaded: its held stop is carried out well within the hold's limit.
    expect(r.settleMs).toBeLessThan(20_000);
    expect(r.stats).toMatchObject({ active: 0, queued: 0, held: 0 });
  }, 180_000);

  it("a stop while the worker loads: the job ends at once, as today; the worker keeps the job's slot until it has ended; nothing of the page was ever posted to that worker; it is ended once it reports loaded, not before", async () => {
    await idlePool();
    const held = await holdPageTextWorkers({ loading: true });
    onTestFinished(() => held.dispose());
    pageTextTuning.timeoutMs = 60_000;
    const stop = new AbortController();
    const before = pageTextStats().started;
    const job = pageTextOf("<p>Tagloadstopql</p>", stop.signal);
    const [id] = await held.loading(1);
    expect(pageTextStats()).toMatchObject({ active: 1, queued: 0, started: before + 1 });
    const t = Date.now();
    stop.abort();
    expect(await job).toBeUndefined();
    expect(Date.now() - t).toBeLessThan(1_000);
    // Not ended while it loads, and its slot is not free while it lives (FR-928: a held worker counts against the pool) …
    expect(await held.quietAfter(`loading:${id}`)).toBeGreaterThan(10);
    expect(pageTextStats()).toMatchObject({ active: 1, queued: 0, held: 1, alive: 1 });
    // … but it is ended as soon as it reports loaded, and then its slot is free.
    await held.releaseLoading();
    await until(() => pageTextStats().held === 0 && pageTextStats().active === 0);
    expect(pageTextStats()).toMatchObject({ alive: 0 });
    expect(await held.quietAfter()).toBeLessThanOrEqual(1);
    // The page is handed to a worker only once it has reported loaded: this one never had it.
    expect(held.posted(id!)).toEqual([]);
    expect(held.count("loadstopql:article")).toBe(0);
    expect(held.count("loadstopql:whole")).toBe(0); // a stopped job has no second run
    expect(pageTextStats()).toMatchObject({ active: 0, queued: 0, started: before + 1 });
  }, 30_000);

  it("the page is posted to a worker only once it has reported loaded: nothing while it loads, and nothing ever to one whose job was stopped while it loaded", async () => {
    const held = await holdPageTextWorkers({ loading: true });
    onTestFinished(() => held.dispose());
    pageTextTuning.timeoutMs = 60_000;
    const job = pageTextOf("<p>Tagpostqp</p>");
    const stop = new AbortController();
    const stopped = pageTextOf("<p>Tagpoststopqp</p>", stop.signal);
    const [a, b] = await held.loading(2);
    await sleep(200);
    // Both still load: neither has been handed its page.
    expect([held.posted(a!), held.posted(b!)]).toEqual([[], []]);
    stop.abort();
    expect(await stopped).toBeUndefined();
    await held.releaseLoading();
    await held.beating("postqp:article");
    await held.release();
    expect(await job).toEqual({ text: `Heldtextqh postqp ${"pad ".repeat(150)}`, method: "readability" });
    await until(() => pageTextStats().held === 0);
    // The running job's worker got its page once, after its report; the stopped job's worker never got anything.
    const posts = [held.posted(a!), held.posted(b!)].map((p) => p.map((m) => { const { html, mode } = m as { html?: unknown; mode?: unknown }; return `${String(html)} ${String(mode)}`; }));
    expect(posts.sort()).toEqual([[], ["<p>Tagpostqp</p> article"]]);
    expect(held.count("poststopqp:article")).toBe(0);
  }, 30_000);

  it("a time-out while the worker loads: the worker keeps the job's slot until it has ended, and the second run starts only then (never two workers for one job); the first is ended once it reports loaded, never handed the page", async () => {
    await idlePool();
    const held = await holdPageTextWorkers({ loading: true });
    onTestFinished(() => held.dispose());
    const alive = aliveWatch();
    pageTextTuning.timeoutMs = 300;
    pageTextTuning.wholeTimeoutMs = 60_000;
    const before = pageTextStats().started;
    const job = pageTextOf("<p>Tagloadtimeql</p>");
    const [first] = await held.loading(1);
    await sleep(600); // past the first run's time-out
    expect(await held.quietAfter(`loading:${first}`)).toBeGreaterThan(10); // the first is not ended while it loads
    // At 64f06582 the second run's worker started at the first's time-out, beside it.
    expect(pageTextStats()).toMatchObject({ started: before + 1, active: 1, queued: 0, held: 1 });
    await held.releaseLoading();
    await held.beating("loadtimeql:whole");
    expect(await held.quietAfter(`loading:${first}`)).toBe(0);
    await held.release();
    expect(await job).toEqual({ text: `Heldtextqh loadtimeql ${"pad ".repeat(150)}`, method: "whole-page" });
    expect(held.posted(first!)).toEqual([]); // ended at its report, never handed the page
    expect(held.count("loadtimeql:article")).toBe(0);
    await until(() => pageTextStats().active === 0 && pageTextStats().alive === 0);
    expect(pageTextStats()).toMatchObject({ started: before + 2, queued: 0, held: 0 });
    expect(alive.most()).toBe(1);
  }, 30_000);

  it("a stop while the second run waits for a first worker that timed out while it loaded: the job ends at once with no text, no second worker starts, and the first worker keeps the job's slot until it has ended", async () => {
    await idlePool();
    const held = await holdPageTextWorkers({ loading: true });
    onTestFinished(() => held.dispose());
    const alive = aliveWatch();
    pageTextTuning.timeoutMs = 300;
    pageTextTuning.wholeTimeoutMs = 60_000;
    const before = pageTextStats().started;
    const stop = new AbortController();
    let settled = false;
    const job = pageTextOf("<p>Tagwaitstopqw</p>", stop.signal);
    void job.then(() => (settled = true));
    const [first] = await held.loading(1);
    // The first run times out while its worker loads (that worker is held), and the job waits for that worker's end.
    await until(() => pageTextStats().held === 1);
    await sleep(200);
    expect(settled).toBe(false);
    expect(pageTextStats()).toMatchObject({ started: before + 1, active: 1, queued: 0, held: 1, alive: 1 });
    const t = Date.now();
    stop.abort();
    // At once: with the wait made to ignore the stop, the job settled only at the first worker's end (here not until its
    // loading is let go; in the app up to PAGE_TEXT_LOAD_HOLD_MS later).
    expect(await Promise.race([job, sleep(5_000).then(() => "still waiting")])).toBeUndefined();
    expect(Date.now() - t).toBeLessThan(1_000);
    // The first worker still loads, is not ended, and keeps the job's slot; no second worker started.
    expect(await held.quietAfter(`loading:${first}`)).toBeGreaterThan(10);
    expect(pageTextStats()).toMatchObject({ started: before + 1, active: 1, queued: 0, held: 1, alive: 1 });
    await held.releaseLoading();
    await until(() => pageTextStats().active === 0 && pageTextStats().held === 0 && pageTextStats().alive === 0);
    expect(await held.quietAfter(`loading:${first}`)).toBeLessThanOrEqual(1);
    expect(held.posted(first!)).toEqual([]); // ended at its report, never handed the page
    expect(held.count("waitstopqw:article")).toBe(0);
    expect(held.count("waitstopqw:whole")).toBe(0);
    expect(pageTextStats()).toMatchObject({ started: before + 1, queued: 0 });
    expect(alive.most()).toBe(1);
  }, 30_000);

  it.each([
    ["runs out of time", 2_000, ""],
    ["answers nonsense", 60_000, "parentPort.postMessage({ ok: false });"],
  ])("a first run that %s after its worker loaded, then a stop while the second run's worker loads: the first worker's exit leaves the second run's loading alone, so the job's slot is kept until the second worker has ended", async (_name, timeoutMs, article) => {
    await idlePool();
    const beats = heartbeats();
    const dir = await mkdtemp(join(tmpdir(), "ao-page-text-second-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const firstMark = join(dir, "first");
    const flag = join(dir, "loaded");
    // The job's first worker loads at once, is handed the page and beats "page:<mode>" until it is ended; every later
    // worker beats "loading" until the flag (or the folder's removal), then reports loaded.
    await seamFile(`import { existsSync, writeFileSync } from "node:fs";
import { BroadcastChannel, parentPort } from "node:worker_threads";
const beats = new BroadcastChannel(${JSON.stringify(beats.name)});
let first = true;
try { writeFileSync(${JSON.stringify(firstMark)}, "1", { flag: "wx" }); } catch { first = false; }
const pause = new Int32Array(new SharedArrayBuffer(4));
while (!first && !existsSync(${JSON.stringify(flag)}) && existsSync(${JSON.stringify(dir)})) { beats.postMessage("loading"); Atomics.wait(pause, 0, 0, 10); }
parentPort.once("message", (m) => {
  const beat = () => beats.postMessage("page:" + m.mode);
  beat();
  setInterval(beat, 10);
  if (m.mode === "article") { ${article} }
});
parentPort.postMessage({ loaded: true });
`);
    pageTextTuning.timeoutMs = timeoutMs;
    pageTextTuning.wholeTimeoutMs = 60_000;
    const before = pageTextStats().started;
    const stop = new AbortController();
    const job = pageTextOf("<p>Tagsecondqs</p>", stop.signal);
    await beats.beating("page:article"); // the first worker loaded and was handed the page
    await beats.beating("loading"); // its run failed and it is being ended: the second run's worker loads
    // The first worker has ended (its exit came after the second run had started); the second still loads.
    await until(() => pageTextStats().started === before + 2 && pageTextStats().alive === 1);
    expect(await beats.quietAfter("page:article")).toBeLessThanOrEqual(1);
    expect(pageTextStats()).toMatchObject({ active: 1, queued: 0, held: 0, alive: 1 });
    const t = Date.now();
    stop.abort();
    expect(await job).toBeUndefined();
    expect(Date.now() - t).toBeLessThan(1_000);
    // The second worker is not ended while it loads, and keeps the job's slot. Had the first worker's exit cleared the
    // second run's loading, the slot would have been freed at the stop, with the second worker still alive.
    expect(await beats.quietAfter("loading")).toBeGreaterThan(10);
    expect(pageTextStats()).toMatchObject({ active: 1, queued: 0, held: 1, alive: 1 });
    await writeFile(flag, "1");
    await until(() => pageTextStats().active === 0 && pageTextStats().held === 0 && pageTextStats().alive === 0);
    expect(await beats.quietAfter()).toBe(0);
    expect(beats.count("page:whole")).toBe(0); // ended at its report, never handed the page
    expect(pageTextStats()).toMatchObject({ started: before + 2, queued: 0 });
  }, 30_000);

  it("a worker that never reports loaded is ended anyway once the hold's limit has passed", async () => {
    const held = await holdPageTextWorkers({ loading: true }); // its loading is never let go
    onTestFinished(() => held.dispose());
    pageTextTuning.timeoutMs = 60_000;
    pageTextTuning.loadHoldMs = 1_000;
    const stop = new AbortController();
    const job = pageTextOf("<p>Tagneverql</p>", stop.signal);
    const [id] = await held.loading(1);
    const t = Date.now();
    stop.abort();
    expect(await job).toBeUndefined();
    await sleep(500);
    const c = held.count(`loading:${id}`);
    await sleep(200);
    expect(held.count(`loading:${id}`)).toBeGreaterThan(c + 5); // still alive half-way through the hold
    expect(pageTextStats()).toMatchObject({ active: 1, held: 1 }); // and its slot still taken
    await until(() => pageTextStats().held === 0);
    expect(Date.now() - t).toBeGreaterThanOrEqual(950);
    expect(await held.quietAfter(`loading:${id}`)).toBeLessThanOrEqual(1); // ended at the limit, though it never loaded
    expect(held.posted(id!)).toEqual([]);
  }, 30_000);

  it("a worker whose loading fails while its stop is held: the hold ends with the worker", async () => {
    const beats = heartbeats();
    const dir = await mkdtemp(join(tmpdir(), "ao-page-text-fail-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const flag = join(dir, "fail");
    await seamFile(`import { existsSync } from "node:fs";
import { BroadcastChannel } from "node:worker_threads";
const beats = new BroadcastChannel(${JSON.stringify(beats.name)});
const pause = new Int32Array(new SharedArrayBuffer(4));
while (!existsSync(${JSON.stringify(flag)})) { beats.postMessage("loading"); Atomics.wait(pause, 0, 0, 10); }
throw new Error("Loadfailqf");
`);
    pageTextTuning.timeoutMs = 60_000;
    pageTextTuning.loadHoldMs = 60_000;
    const stop = new AbortController();
    const job = pageTextOf("<p>x</p>", stop.signal);
    await beats.beating("loading");
    stop.abort();
    expect(await job).toBeUndefined();
    expect(pageTextStats().held).toBe(1);
    await writeFile(flag, "1");
    const t = Date.now();
    await until(() => pageTextStats().held === 0 && pageTextStats().active === 0, 10_000);
    expect(Date.now() - t).toBeLessThan(5_000);
    expect(await beats.quietAfter("loading")).toBe(0);
  }, 30_000);

  it("a burst of stops while workers load: never more than PAGE_TEXT_MAX_WORKERS workers alive (each held worker keeps its job's slot until it has ended); each stopped job ends at once with no text; a job started during the burst gets its text once the slots are free", async () => {
    await idlePool();
    const held = await holdPageTextWorkers({ loading: true });
    onTestFinished(() => held.dispose());
    const alive = aliveWatch();
    pageTextTuning.timeoutMs = 60_000;
    const before = pageTextStats().started;
    let kept: ReturnType<typeof pageTextOf> | undefined;
    const STOPS = 10;
    for (let i = 0; i < STOPS; i++) {
      if (i === 4) kept = pageTextOf("<p>Tagburstkeepqk</p>"); // not stopped
      const stop = new AbortController();
      const job = pageTextOf(`<p>Tagburst${i}qb</p>`, stop.signal);
      await new Promise((r) => setImmediate(r));
      alive.sample();
      // When a worker started for it, the stop lands while that worker loads; otherwise while the job waits.
      const n = pageTextStats().started - before;
      if (n) await held.loading(n);
      const t = Date.now();
      stop.abort();
      alive.sample();
      expect(await job).toBeUndefined();
      expect(Date.now() - t).toBeLessThan(1_000);
    }
    // The workers still loading, counted by their own beats: at 64f06582 every stopped job's worker lived on (eleven).
    expect((await held.loadingNow()).length).toBeLessThanOrEqual(PAGE_TEXT_MAX_WORKERS);
    expect(alive.most()).toBeLessThanOrEqual(PAGE_TEXT_MAX_WORKERS);
    expect(pageTextStats()).toMatchObject({ active: PAGE_TEXT_MAX_WORKERS, held: PAGE_TEXT_MAX_WORKERS, alive: PAGE_TEXT_MAX_WORKERS, queued: 1 });
    // Once the held workers report loaded they are ended; then the job that waited gets a slot, and its text.
    await held.releaseLoading();
    await held.beating("burstkeepqk:article");
    await held.release();
    expect(await kept).toEqual({ text: `Heldtextqh burstkeepqk ${"pad ".repeat(150)}`, method: "readability" });
    await until(() => pageTextStats().active === 0 && pageTextStats().alive === 0);
    expect(alive.most()).toBeLessThanOrEqual(PAGE_TEXT_MAX_WORKERS);
    expect(pageTextStats()).toMatchObject({ queued: 0, held: 0, started: before + PAGE_TEXT_MAX_WORKERS + 1 });
    for (let i = 0; i < STOPS; i++) expect(held.count(`burst${i}qb:article`)).toBe(0); // no stopped job's page reached a worker
  }, 60_000);

  it("only its loaded report ends a worker's loading: a message before it (an answer) fails the run, but the worker is not ended while it still loads, is never handed the page, and keeps the job's slot until it has ended", async () => {
    await idlePool();
    const beats = heartbeats();
    const dir = await mkdtemp(join(tmpdir(), "ao-page-text-early-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const flag = join(dir, "loaded");
    // It answers first, then goes on loading until the flag; it beats "page" if it is ever handed one.
    await seamFile(`import { existsSync } from "node:fs";
import { BroadcastChannel, parentPort } from "node:worker_threads";
const beats = new BroadcastChannel(${JSON.stringify(beats.name)});
parentPort.postMessage({ ok: true, text: "Earlyqe", method: "social-post" });
const pause = new Int32Array(new SharedArrayBuffer(4));
while (!existsSync(${JSON.stringify(flag)}) && existsSync(${JSON.stringify(dir)})) { beats.postMessage("loading"); Atomics.wait(pause, 0, 0, 10); }
parentPort.once("message", () => { beats.postMessage("page"); parentPort.postMessage({ ok: true, text: "Lateql", method: "social-post" }); });
parentPort.postMessage({ loaded: true });
`);
    pageTextTuning.timeoutMs = 60_000;
    const before = pageTextStats().started;
    const job = socialPostTextOf(POST_PAGE, POST_ID, new AbortController().signal);
    await beats.beating("loading");
    // The run fails at once (an answer before the report is nonsense; a social post has no second run) …
    expect(await Promise.race([job, sleep(5_000).then(() => "still running")])).toBeUndefined();
    // … but the worker is still loading: at 64f06582 it was taken as loaded and ended at once.
    expect(await beats.quietAfter("loading")).toBeGreaterThan(10);
    expect(pageTextStats()).toMatchObject({ started: before + 1, active: 1, held: 1, alive: 1 });
    await writeFile(flag, "1");
    await until(() => pageTextStats().held === 0 && pageTextStats().active === 0 && pageTextStats().alive === 0);
    expect(await beats.quietAfter("loading")).toBe(0);
    expect(beats.count("page")).toBe(0); // ended at its report, never handed the page
  }, 30_000);

  it("the real worker reports loaded only once it has loaded every module: none is loaded after its report, in any mode (a later load could be cut by a held stop)", async () => {
    type Loads = { thread: number; reported: boolean; before: string[]; after: string[] };
    const name = `ao-page-text-loads-${Math.random().toString(36).slice(2)}`;
    const chan = new BroadcastChannel(name);
    onTestFinished(() => chan.close());
    const records: Loads[] = [];
    chan.onmessage = (e: unknown) => void records.push((e as { data: Loads }).data);
    // The real worker under a module-load hook of its own thread, which notes every module loaded before and after the
    // worker posts its report, and sends what it noted as the worker answers.
    await seamFile(`import { registerHooks } from "node:module";
import { BroadcastChannel, parentPort, threadId } from "node:worker_threads";
const chan = new BroadcastChannel(${JSON.stringify(name)});
const before = [];
const after = [];
let reported = false;
registerHooks({ load(url, context, next) { (reported ? after : before).push(url); return next(url, context); } });
const post = parentPort.postMessage.bind(parentPort);
parentPort.postMessage = (m, transfer) => {
  if (m?.loaded === true) reported = true;
  else chan.postMessage({ thread: threadId, reported, before, after });
  return post(m, transfer);
};
await import(${JSON.stringify(WORKER_URL)});
`);
    const styled = `<html><head><style>p { color: red } @media print { p { display: none } }</style></head><body><article style="display: block">${para("Styledqs")}</article><p style="visibility: hidden">x</p></body></html>`;
    expect((await pageTextOf(ARTICLE_PAGE))?.method).toBe("readability");
    expect((await pageTextOf(LINKS_PAGE))?.method).toBe("whole-page"); // no article: the whole page, in the same run
    expect((await pageTextOf(styled))?.method).toBe("readability");
    expect(await socialPostTextOf(POST_PAGE, POST_ID, new AbortController().signal)).toEqual({ text: "Captionqc\ntwo & three", method: "social-post" });
    pageTextTuning.timeoutMs = 1; // the first run out of time: the second, which makes only the whole page's text
    expect((await pageTextOf(LINKS_PAGE))?.method).toBe("whole-page");
    await until(() => records.length >= 5);
    expect(records).toHaveLength(5);
    for (const r of records) {
      expect(r.reported).toBe(true);
      // The hook saw the worker's own modules, Readability's and jsdom's load (parse5, an ES module jsdom requires, too) …
      expect(r.before.some((u) => u.endsWith("/capture/page-text-dom.mjs"))).toBe(true);
      expect(r.before.some((u) => u.endsWith("/extract/markup-text.mjs"))).toBe(true);
      expect(r.before.some((u) => /\/@mozilla\/readability\/Readability\.js$/.test(u))).toBe(true);
      expect(r.before.some((u) => /\/jsdom\/lib\/api\.js$/.test(u))).toBe(true);
      expect(r.before.some((u) => /\/parse5\/dist\/index\.js$/.test(u))).toBe(true);
      // … all before the report: none after it.
      expect(r.after).toEqual([]);
    }
  }, 120_000);

  it("the held seam keeps what is posted to a worker by the worker itself: a post after its exit (threadId -1) is not missed", async () => {
    const held = await holdPageTextWorkers();
    onTestFinished(() => held.dispose());
    const w = new Worker("", { eval: true });
    const id = w.threadId;
    await new Promise((r) => w.once("exit", r));
    expect(w.threadId).toBe(-1);
    w.postMessage("Lateqz");
    expect(held.posted(id)).toEqual(["Lateqz"]);
  });
});
