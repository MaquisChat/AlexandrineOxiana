/**
 * Stage 2, Task 2: a saved page's text, made without running the page. Readability's article (jsdom, no script, no
 * fetch, a silent console) in a worker that gets and gives text by message only; else the whole page's text on the main
 * thread (markupToText). The worker pool has the page cleaner's limits (R104 I2, R107): 2 at once, 8 waiting, a time
 * budget, a heap cap; a worker that fails, runs out of time or memory, or finds the queue full ends in the whole page.
 */
import { createServer, type Server } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import type { Asset, SourceFile } from "@ao/core";
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { markupToText } from "../extract/names.js";
import { sourceResolver, useResolverForTests } from "../resources.js";
import { articleText } from "./page-text-dom.mjs";
import {
  PAGE_TEXT_KIND,
  PAGE_TEXT_MAX_CHARS,
  PAGE_TEXT_MAX_WAITING,
  PAGE_TEXT_MAX_WORKERS,
  PAGE_TEXT_MIN_ARTICLE_CHARS,
  PAGE_TEXT_TIMEOUT_MS,
  pageTextApplies,
  pageTextNeeded,
  pageTextOf,
  pageTextStats,
  pageTextTuning,
} from "./page-text.js";

/** jsdom's resource loader (the package ships no types; the library declares none for it). */
const { ResourceLoader } = createRequire(import.meta.url)("jsdom") as { ResourceLoader: { prototype: { fetch: (...a: unknown[]) => unknown } } };

afterEach(() => {
  useResolverForTests(undefined);
  pageTextTuning.timeoutMs = PAGE_TEXT_TIMEOUT_MS;
  vi.restoreAllMocks();
});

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

/** A worker script in place of the real one (the resolver's test seam, R47). */
async function seamWorker(body: string): Promise<URL> {
  const dir = await mkdtemp(join(tmpdir(), "ao-page-text-seam-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "worker.mjs");
  await writeFile(file, `import { parentPort } from "node:worker_threads";\n${body}\n`);
  const url = pathToFileURL(file);
  useResolverForTests({ ...sourceResolver(), pageTextWorkerUrl: () => url });
  return url;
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

  it("a page with no article (a list of links) gives the whole page's text", async () => {
    const r = await pageTextOf(LINKS_PAGE);
    expect(r).toEqual({ text: markupToText(LINKS_PAGE, PAGE_TEXT_MAX_CHARS), method: "whole-page" });
    expect(r!.text).toContain("Linkwordqk 29");
  });

  it("an article shorter than 500 characters gives the whole page's text", async () => {
    const page = `<html><body><nav>Navwordqn</nav><article><h1>Short</h1><p>${"x".repeat(420)} Shortwordqs</p></article></body></html>`;
    const r = await pageTextOf(page);
    expect(r?.method).toBe("whole-page");
    expect(r!.text).toContain("Navwordqn");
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
    expect(imports(worker)).toEqual(["./page-text-dom.mjs", "node:worker_threads"]);
    expect(imports(dom)).toEqual(["@mozilla/readability", "jsdom"]);
    const code = (src: string) => src.replace(/^\s*\/\/.*$/gm, "");
    expect(code(worker)).not.toMatch(/workerData|import\(|require\(/);
    expect(code(dom)).not.toMatch(/import\(|require\(|runScripts|resources\s*:/);
    // The document is made in one place, with the address, the silent console and nothing else.
    expect(code(dom).match(/new JSDOM\([^\n]*/g)).toEqual(['new JSDOM(html, { url: "about:blank", virtualConsole: new VirtualConsole() });']);
  });

  it("whatever a worker writes to its console reaches no output of the process", async () => {
    await seamWorker(`console.log("Workerlogqw"); console.error("Workererrqw"); process.stdout.write("Workerstdoutqw");
parentPort.once("message", () => parentPort.postMessage({ ok: true, text: "Seamtextqw ".repeat(80) }));`);
    const { result, out } = await processOutput(() => pageTextOf("<p>x</p>"));
    expect(result?.method).toBe("readability");
    expect(out).toBe("");
  });

  it("a page that takes longer than 15 s or exhausts the heap falls back to markupToText and the service keeps answering", async () => {
    // Longer than its budget: a worker that never answers (as Readability looping on a page would).
    await seamWorker(`parentPort.once("message", () => { for (;;) {} });`);
    pageTextTuning.timeoutMs = 600;
    let ticks = 0;
    const timer = setInterval(() => ticks++, 20);
    const page = `<html><body><article>${para("Loopwordql")}</article></body></html>`;
    const t = Date.now();
    const r = await pageTextOf(page);
    clearInterval(timer);
    expect(Date.now() - t).toBeGreaterThanOrEqual(550);
    expect(r).toEqual({ text: markupToText(page, PAGE_TEXT_MAX_CHARS), method: "whole-page" });
    expect(ticks).toBeGreaterThanOrEqual(10); // the event loop kept turning while the worker spun

    // Out of memory: a worker that grows without end is ended by its heap cap, well before its budget.
    await seamWorker(`parentPort.once("message", () => { const kept = []; for (;;) kept.push(new Array(1 << 20).fill(1.5)); });`);
    pageTextTuning.timeoutMs = 90_000;
    const t2 = Date.now();
    const r2 = await pageTextOf(page);
    expect(r2?.method).toBe("whole-page");
    expect(Date.now() - t2).toBeLessThan(60_000);

    // A worker that fails at once, or answers nonsense.
    await seamWorker(`throw new Error("broken");`);
    expect((await pageTextOf(page))?.method).toBe("whole-page");
    await seamWorker(`parentPort.once("message", () => parentPort.postMessage({ ok: true, text: 42 }));`);
    expect((await pageTextOf(page))?.method).toBe("whole-page");
    await seamWorker(`parentPort.once("message", () => parentPort.postMessage({ ok: false }));`);
    expect((await pageTextOf(page))?.method).toBe("whole-page");
    // An installation without the worker's script.
    useResolverForTests({
      ...sourceResolver(),
      pageTextWorkerUrl: () => {
        throw new Error("missing");
      },
    });
    expect((await pageTextOf(page))?.method).toBe("whole-page");
  }, 120_000);

  it("each worker's heap is capped at 256 MB", async () => {
    await seamWorker(`import { getHeapStatistics } from "node:v8";
parentPort.once("message", () => parentPort.postMessage({ ok: true, text: "heap " + Math.round(getHeapStatistics().heap_size_limit / 2 ** 20) + " " + "pad ".repeat(200) }));`);
    const r = await pageTextOf("<p>x</p>");
    const mb = Number(/^heap (\d+)/.exec(r!.text)?.[1]);
    expect(mb).toBeGreaterThanOrEqual(256);
    expect(mb).toBeLessThan(400);
  });

  it("at most 2 workers at once and 8 waiting; beyond that the page's text is the whole page's, made without a worker", async () => {
    await seamWorker(`parentPort.once("message", () => setTimeout(() => parentPort.postMessage({ ok: true, text: "Slowtextqp ".repeat(80) }), 400));`);
    const before = pageTextStats();
    const all = await Promise.all(Array.from({ length: 12 }, () => pageTextOf("<p>Wholeqp</p>")));
    const after = pageTextStats();
    expect(after.peak).toBe(2);
    expect(after.started - before.started).toBe(10);
    expect(all.filter((r) => r?.method === "readability")).toHaveLength(10);
    expect(all.filter((r) => r?.method === "whole-page").map((r) => r!.text)).toEqual(["Wholeqp", "Wholeqp"]);
    expect([after.active, after.queued]).toEqual([0, 0]);
  }, 60_000);

  it("text longer than 1,000,000 characters is cut there", async () => {
    // Readability's article.
    const long = `<html><body><article><h1>Long</h1>${Array.from({ length: 3_000 }, (_, i) => `<p>Para ${i} ${"lorem ipsum dolor sit amet ".repeat(16)}</p>`).join("")}</article></body></html>`;
    const r = await pageTextOf(long);
    expect(r?.method).toBe("readability");
    expect(r!.text.length).toBe(1_000_000);
    // The whole page's (a worker that never answers): cut there too, never inside a character.
    await seamWorker(`parentPort.once("message", () => { for (;;) {} });`);
    pageTextTuning.timeoutMs = 300;
    const whole = await pageTextOf(`<html><body><ul><li>${"a".repeat(999_999)}😀 tail</li></ul></body></html>`);
    expect(whole?.method).toBe("whole-page");
    expect(whole!.text.length).toBe(999_999);
    expect(/[\uD800-\uDBFF]$/.test(whole!.text)).toBe(false);
    const ascii = await pageTextOf(`<html><body><ul><li>${"b".repeat(1_200_000)}</li></ul></body></html>`);
    expect(ascii!.text.length).toBe(1_000_000);
  }, 120_000);

  describe("hostile pages end in a text or in none, within the limits", () => {
    it.each([
      ["nested 1,999 deep", `<html><body>${"<div>".repeat(1_999)}<p>Deepwordqd</p></body></html>`, "Deepwordqd"],
      ["one text node of 4 MB", `<html><body><p>${"Hugewordqh ".repeat(380_000)}</p></body></html>`, "Hugewordqh"],
      ["150,000 elements", `<html><body><article>${"<span>Manywordqm </span>".repeat(150_000)}</article></body></html>`, "Manywordqm"],
      ["misnested formatting 20,000 times", `<html><body>${"<b><i>Misnestqb</b></i>".repeat(20_000)}</body></html>`, "Misnestqb"],
    ])("%s", async (_name, page, word) => {
      const t = Date.now();
      const r = await pageTextOf(page);
      expect(Date.now() - t).toBeLessThan(PAGE_TEXT_TIMEOUT_MS + 10_000);
      expect(r === undefined || r.text.length <= PAGE_TEXT_MAX_CHARS).toBe(true);
      expect(r!.text).toContain(word);
      expect(r!.text).not.toMatch(/[<>]/);
    }, 90_000);
  });
});

describe("pageTextNeeded (Open point A, answer (a): web pages captured in the browser only)", () => {
  const asset = (over: Partial<Asset>): Asset => ({ id: "01J0000000000000000000HTML", sourceId: "s", role: "original", kind: "html-snapshot", path: "p", encrypted: false, sha256: "0".repeat(64), bytes: 1, mime: "text/html", ...over }) as Asset;
  const sf = (type: string, captureMethod: string, assets: Asset[]): SourceFile => ({ source: { type, provenance: { captureMethod } }, assets }) as unknown as SourceFile;
  const html = asset({});
  const child = asset({ id: "01J00000000000000000000TXT", role: "derived", kind: "page-text", mime: "text/plain", derivation: { parents: [html.id], operation: "page-text", provider: "ao-library", ranAt: "local", params: {}, at: "2026-12-03T00:00:00.000Z", triggeredBy: "capture" } });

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
