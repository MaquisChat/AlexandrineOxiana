/**
 * Stage 2, Task 2: a web page saved with the extension gets its text as a derived asset (kind `page-text`) of its
 * `html-snapshot` original, made from the STRIPPED HTML after the source is created, in a second governed change
 * (`asset.derive`, triggeredBy "capture"), and found by search. A social post saved with the extension gets none (Open
 * point A, answer (a)). In an encrypted project the text is sealed on disk and never plain anywhere under the library's
 * folder, at any point (every write is watched), nor in library.sqlite, -wal or -shm; after a lock the search finds
 * nothing and the in-memory index holds none of it. The capture's answer never fails because the text could not be made:
 * the source stays, and `pageTextNeeded` still names its page for the later press.
 *
 * Ruling R847 (1, 3): the text is made AFTER the capture's answer, by a job of the open library (`pageTextIdle` waits for
 * it): the answer is not held by it; at the library's close, and at an encrypted project's lock, its waiting jobs leave
 * the queue and its running workers end at once (their heartbeats stop), and nothing is stored afterwards. Ruling R847
 * (2): the main thread never parses or decodes a page (markupToText is counted).
 */
import { readFile } from "node:fs/promises";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { join, sep } from "node:path";
import type { Project } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tinyPng } from "../../../../tests/fixtures/generate.mjs";
import { OPEN_GOV, PASS, addSource, auditEvents, makeKit, makeProject, plainOf, walk, type Kit } from "../export/test-kit.js";
import { INDEX_FILE, IndexHandle, createIndexSink, search } from "../index/index.js";
import { ProjectLockedError } from "../repo/errors.js";
import { captureBrowserPage, stripHtmlSnapshot } from "./browser-capture.js";
import type { LinkCapture } from "./link-capture.js";
import { PAGE_TEXT_TIMEOUT_MS, PAGE_TEXT_WHOLE_TIMEOUT_MS, disposePageText, pageTextIdle, pageTextJob, pageTextNeeded, pageTextOf, pageTextStats, pageTextTuning } from "./page-text.js";
import { holdPageTextWorkers, type HeldPageTextWorker } from "./page-text-testing.js";

/** Ruling R847 (2): every call of markupToText on the main thread is counted; none is allowed in any test here. */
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

/** Every write of a file the library's code makes (path and bytes), whichever way it is written. */
const writes: Array<{ path: string; data: Buffer }> = [];
const asBuf = (d: unknown) => (Buffer.isBuffer(d) ? d : typeof d === "string" ? Buffer.from(d, "utf8") : d instanceof Uint8Array ? Buffer.from(d) : Buffer.from(String(d)));
vi.mock("../fs/atomic.js", async (orig) => {
  const real = await orig<typeof import("../fs/atomic.js")>();
  return {
    ...real,
    writeFileAtomic: async (p: string, d: Uint8Array | string, o?: object) => {
      writes.push({ path: p, data: asBuf(d) });
      return real.writeFileAtomic(p, d, o);
    },
    writeSmallFileAtomic: async (p: string, d: Uint8Array | string, o?: object) => {
      writes.push({ path: p, data: asBuf(d) });
      return real.writeSmallFileAtomic(p, d, o);
    },
    writeFileAtomicSync: (p: string, d: Uint8Array | string, o?: object) => {
      writes.push({ path: p, data: asBuf(d) });
      return real.writeFileAtomicSync(p, d, o);
    },
    copyFileAtomic: async (...a: Parameters<typeof real.copyFileAtomic>) => {
      const r = await real.copyFileAtomic(...a);
      writes.push({ path: a[1], data: await readFile(a[1]) });
      return r;
    },
  };
});
vi.mock("node:fs/promises", async (orig) => {
  const real = await orig<typeof import("node:fs/promises")>();
  const writeFile = async (p: Parameters<typeof real.writeFile>[0], d: Parameters<typeof real.writeFile>[1], o?: Parameters<typeof real.writeFile>[2]) => {
    if (typeof p === "string") writes.push({ path: p, data: asBuf(d) });
    return real.writeFile(p, d, o);
  };
  const appendFile = async (p: Parameters<typeof real.appendFile>[0], d: Parameters<typeof real.appendFile>[1], o?: Parameters<typeof real.appendFile>[2]) => {
    if (typeof p === "string") writes.push({ path: p, data: asBuf(d) });
    return real.appendFile(p, d, o);
  };
  return { ...real, default: { ...real, writeFile, appendFile }, writeFile, appendFile };
});

const GOV = OPEN_GOV.replace("downloader]", "downloader, browser_capture]");
const RARE = "Rarewordqxz";
const para = (word: string) => `<p>${`${word} sits among the ordinary words of a long paragraph, `.repeat(30)}</p>`;
const HTML =
  `<html><head><title>A page</title></head><body><nav><a href="/">Menuwordqm</a> <a href="/b">Menuwordqm</a></nav>` +
  `<article><h1>Heading</h1>${para(RARE)}${para("Secondqxz")}</article><script>var s = 1;</script></body></html>`;
const PNG = tinyPng().toString("base64");
const input = { url: "https://example.org/a-page", screenshotPng: PNG, html: HTML };
/** FR-928 (R1101) Guard A: PAGE_TEXT_MAX_HTML_CHARS (page-text.test.ts checks the constant). */
const HTML_LIMIT = 3 * 1024 * 1024;

let kit: Kit;
let handle: IndexHandle;
beforeEach(async () => {
  writes.length = 0;
  kit = await makeKit("ao-browser-text-");
  handle = new IndexHandle(kit.lib.root);
  await kit.reopen({ index: createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring }) });
});
let held: HeldPageTextWorker | undefined;
afterEach(async () => {
  await held?.release();
  await kit.lib.close(); // ends every text job of the library at once
  await pageTextIdle(kit.repo);
  await held?.dispose();
  held = undefined;
  pageTextTuning.timeoutMs = PAGE_TEXT_TIMEOUT_MS;
  pageTextTuning.wholeTimeoutMs = PAGE_TEXT_WHOLE_TIMEOUT_MS;
  vi.restoreAllMocks();
  handle.close();
  await kit.close();
  const calls = mainThread.markupToText;
  mainThread.markupToText = 0;
  expect(calls).toBe(0);
});

const pageTexts = async (p: Project, id: string) => (await kit.repo.getSource(p.id, id)).assets.filter((a) => a.kind === "page-text");

/** The library's files and the index's three files, as they are now, that hold `word` in the clear. */
async function plainHolders(word: string): Promise<string[]> {
  const found: string[] = [];
  for (const rel of await walk(kit.lib.root)) {
    const raw = await readFile(join(kit.lib.root, rel)).catch(() => undefined);
    if (raw?.includes(word)) found.push(rel);
  }
  return found;
}

describe("a web page saved with the extension gets its text", () => {
  it("a new extension capture of a web page adds a page-text asset whose parent is the html-snapshot, found by search", async () => {
    const p = await makeProject(kit, GOV);
    const r = await captureBrowserPage(kit.repo, p.id, input);
    expect(r.status).toBe("created");
    await pageTextIdle(kit.repo);
    const sf = await kit.repo.getSource(p.id, r.sourceId);
    const html = sf.assets.find((a) => a.kind === "html-snapshot")!;
    const texts = sf.assets.filter((a) => a.kind === "page-text");
    expect(texts).toHaveLength(1);
    const t = texts[0]!;
    const want = (await pageTextOf(await stripHtmlSnapshot(HTML)))!;
    expect(want.method).toBe("readability");
    expect(t).toMatchObject({ role: "derived", encrypted: false, mime: "text/plain", bytes: Buffer.byteLength(want.text) });
    expect(t.derivation).toEqual({ parents: [html.id], operation: "page-text", provider: "ao-library", ranAt: "local", params: { method: "readability" }, at: "2026-11-10T09:30:00.000Z", triggeredBy: "capture" });
    expect(t.path.slice(t.path.lastIndexOf("/") + 1)).toMatch(/readability.*\.txt$/);
    expect(await readFile(join(kit.lib.root, ...t.path.split("/")), "utf8")).toBe(want.text);
    expect(want.text).toContain(RARE);
    expect(want.text).not.toContain("Menuwordqm");
    expect(search(handle.db, { text: RARE }).items.map((i) => i.id)).toEqual([r.sourceId]);
    // The second change: one audited asset.derive about the new asset, after the source's own entries.
    const last = (await auditEvents(kit, p)).at(-1)!;
    expect(last).toMatchObject({ action: "store", entity: { type: "asset", id: t.id }, decision: { result: "allow" }, details: { op: "asset.derive" } });
    expect(pageTextNeeded(sf)).toBeUndefined();
  });

  it("a page with no article gets the whole page's text, marked so", async () => {
    const p = await makeProject(kit, GOV);
    const links = `<html><body><ul>${Array.from({ length: 20 }, (_, i) => `<li><a href="/p${i}">Linkqxz ${i}</a></li>`).join("")}</ul></body></html>`;
    const r = await captureBrowserPage(kit.repo, p.id, { ...input, html: links });
    await pageTextIdle(kit.repo);
    const [t] = await pageTexts(p, r.sourceId);
    expect(t!.derivation!.params).toEqual({ method: "whole-page" });
    expect(t!.path).toMatch(/whole-page.*\.txt$/);
    expect(search(handle.db, { text: "Linkqxz" }).total).toBe(1);
  });

  it("a social post captured by the extension gets no page-text", async () => {
    const p = await makeProject(kit, GOV);
    const r = await captureBrowserPage(kit.repo, p.id, { ...input, url: "https://www.instagram.com/p/Cq1AbCdEfGh/" });
    await pageTextIdle(kit.repo);
    const sf = await kit.repo.getSource(p.id, r.sourceId);
    expect(sf.source.type).toBe("social-post");
    expect(sf.assets.map((a) => a.kind).sort()).toEqual(["html-snapshot", "screenshot"]);
    expect(search(handle.db, { text: RARE }).total).toBe(0);
    expect((await auditEvents(kit, p)).some((e) => (e.details as { op?: string }).op === "asset.derive")).toBe(false);
  });

  it("a page joined to the source the downloader made gets none (that source was not captured in the browser)", async () => {
    const p = await makeProject(kit, GOV);
    const post = await addSource(kit, kit.repo.getProject(p.id), { title: "A post", type: "webpage" });
    const linkCapture = { captureUrl: async () => ({ status: "created", sourceId: post.source.id }) } as unknown as LinkCapture;
    const r = await captureBrowserPage(kit.repo, p.id, input, { linkCapture });
    expect(r.status).toBe("merged");
    await pageTextIdle(kit.repo);
    expect(await pageTexts(p, post.source.id)).toEqual([]);
  });

  it("the page's HTML refused (only the screenshot kept): no text, the capture still succeeds", async () => {
    const p = await makeProject(kit, GOV);
    const deep = `<html><body>${para(RARE)}${"<div>".repeat(2_100)}</body></html>`;
    const r = await captureBrowserPage(kit.repo, p.id, { ...input, html: deep });
    await pageTextIdle(kit.repo);
    expect(r).toMatchObject({ status: "created", htmlNote: "The page's HTML was not kept (too deeply nested); its screenshot was." });
    const sf = await kit.repo.getSource(p.id, r.sourceId);
    expect(sf.assets.map((a) => a.kind)).toEqual(["screenshot"]);
    expect(search(handle.db, { text: RARE }).total).toBe(0);
  });

  it("a worker out of time: the whole page's text (the second run's) is stored, made from the STRIPPED HTML", async () => {
    pageTextTuning.timeoutMs = 1;
    const p = await makeProject(kit, GOV);
    // The stripping drops an <object> with everything inside it; the whole page's text of the page as sent would keep it.
    const page = HTML.replace("<nav>", `<object data="/o">Objecttextqz</object><nav>`);
    const r = await captureBrowserPage(kit.repo, p.id, { ...input, html: page });
    await pageTextIdle(kit.repo);
    const [t] = await pageTexts(p, r.sourceId);
    expect(t!.derivation!.params).toEqual({ method: "whole-page" });
    const stored = await readFile(join(kit.lib.root, ...t!.path.split("/")), "utf8");
    expect(stored).toBe((await pageTextOf(await stripHtmlSnapshot(page)))!.text);
    expect(stored).toContain("Menuwordqm");
    expect(stored).not.toContain("Objecttextqz");
    expect(search(handle.db, { text: "Menuwordqm" }).total).toBe(1);
  });
});

describe("the capture's answer never fails because the text could not be made", () => {
  it.each([
    ["a lock landing just before the text's change", "lock"],
    ["a refusal or a closed library (the change throws)", "throw"],
  ])("%s: the source stays, created, and the press will find it", async (_name, how) => {
    const p = await makeProject(kit, GOV, true);
    const real = kit.repo.addDerivedText.bind(kit.repo);
    const spy = vi.spyOn(kit.repo, "addDerivedText").mockImplementation(async (...a: Parameters<typeof real>) => {
      if (how === "lock") {
        kit.repo.lockProject(p.id);
        return real(...a);
      }
      throw new Error("refused");
    });
    const r = await captureBrowserPage(kit.repo, p.id, input);
    await pageTextIdle(kit.repo);
    expect(spy).toHaveBeenCalledTimes(1);
    if (how === "lock") await expect(spy.mock.results[0]!.value).rejects.toBeInstanceOf(ProjectLockedError);
    expect(r.status).toBe("created");
    if (!kit.repo.isUnlocked(p.id)) await kit.repo.unlockProject(p.id, PASS);
    const sf = await kit.repo.getSource(p.id, r.sourceId);
    expect(sf.assets.map((a) => a.kind).sort()).toEqual(["html-snapshot", "screenshot"]);
    expect(pageTextNeeded(sf)?.id).toBe(sf.assets.find((a) => a.kind === "html-snapshot")!.id);
  });
});

describe("an encrypted project's page text", () => {
  it("an encrypted project's page text: sealed on disk, no plain file under .tmp at any point, none in library.sqlite, -wal or -shm", async () => {
    const p = await makeProject(kit, GOV, true);
    const seen: string[][] = [];
    const real = kit.repo.addDerivedText.bind(kit.repo);
    vi.spyOn(kit.repo, "addDerivedText").mockImplementation(async (...a: Parameters<typeof real>) => {
      seen.push(await plainHolders(RARE)); // the text is in hand, its change not begun
      const made = await real(...a);
      seen.push(await plainHolders(RARE)); // the change committed
      return made;
    });
    const r = await captureBrowserPage(kit.repo, p.id, input);
    await pageTextIdle(kit.repo); // the text is made after the answer: the watch goes on over the background job
    expect(seen).toEqual([[], []]);
    const [t] = await pageTexts(p, r.sourceId);
    expect(t).toMatchObject({ encrypted: true });
    expect(t!.path).toMatch(/\.txt\.enc$/);
    expect((await plainOf(kit, p, t!.path)).toString("utf8")).toContain(RARE);
    // Every write under the library's folder, at any point of the capture: none holds the text in the clear.
    const root = kit.lib.root + sep;
    const ours = writes.filter((w) => w.path.startsWith(root));
    expect(ours.some((w) => w.path.startsWith(join(kit.lib.root, ".tmp") + sep))).toBe(true); // the watch saw the work folder's files
    expect(ours.some((w) => w.path === join(kit.lib.root, ...t!.path.split("/")) || w.path.startsWith(join(kit.lib.root, ...t!.path.split("/")) + ".tmp-"))).toBe(true); // and the text's own file
    expect(ours.filter((w) => w.data.includes(RARE)).map((w) => w.path)).toEqual([]);
    // Searchable while unlocked, from memory only.
    expect(search(handle.db, { text: RARE }).items.map((i) => i.id)).toEqual([r.sourceId]);
    handle.db.pragma("wal_checkpoint(TRUNCATE)");
    expect(await plainHolders(RARE)).toEqual([]);
    const indexBytes = async () => {
      let out = Buffer.alloc(0);
      for (const s of ["", "-wal", "-shm"]) out = Buffer.concat([out, await readFile(join(kit.lib.root, INDEX_FILE + s)).catch(() => Buffer.alloc(0))]);
      return out;
    };
    expect((await indexBytes()).includes(RARE)).toBe(false);
    // After a lock: found nowhere, and gone from the in-memory index.
    kit.repo.lockProject(p.id);
    expect(search(handle.db, { text: RARE }).total).toBe(0);
    expect(handle.db.prepare("SELECT COUNT(*) AS n FROM temp.t_source_text").get()).toEqual({ n: 0 });
    handle.db.pragma("wal_checkpoint(TRUNCATE)");
    expect((await indexBytes()).includes(RARE)).toBe(false);
    expect(await plainHolders(RARE)).toEqual([]);
    expect(writes.filter((w) => w.path.startsWith(root) && w.data.includes(RARE))).toEqual([]);
  });
});

describe("Ruling R847 (1): the text is made after the capture's answer, by a job of the open library", () => {
  const page = (tag: string) => HTML.replace("Heading", `Heading Tag${tag}`);

  it("the answer comes back while the text's worker is still held; after its release and pageTextIdle, exactly one page-text", async () => {
    held = await holdPageTextWorkers();
    const p = await makeProject(kit, GOV);
    const r = await captureBrowserPage(kit.repo, p.id, { ...input, html: page("answerqa") });
    expect(r).toEqual({ sourceId: r.sourceId, status: "created" });
    await held.beating("answerqa:article");
    expect((await kit.repo.getSource(p.id, r.sourceId)).assets.map((a) => a.kind).sort()).toEqual(["html-snapshot", "screenshot"]);
    expect(await pageTexts(p, r.sourceId)).toEqual([]);
    await held.release();
    await pageTextIdle(kit.repo);
    const texts = await pageTexts(p, r.sourceId);
    expect(texts).toHaveLength(1);
    expect((await readFile(join(kit.lib.root, ...texts[0]!.path.split("/")), "utf8")).startsWith("Heldtextqh answerqa")).toBe(true);
    expect([pageTextStats().active, pageTextStats().queued]).toEqual([0, 0]);
  });

  it("twenty captures, ten at once (within the page cleaner's own 2 + 8, so every page keeps its HTML): every answer at once; the TEXT queue holds 2 workers at most and 8 waiting; the others get no text and no main-thread work", async () => {
    held = await holdPageTextWorkers();
    const p = await makeProject(kit, GOV);
    const before = pageTextStats().started;
    const cap = (i: number) => captureBrowserPage(kit.repo, p.id, { ...input, url: `https://example.org/page-${i}`, html: page(`many${i}q`) });
    // Two waves of ten at once: the cleaner (2 at once, 8 waiting) takes every page, so only the text queue can drop one.
    const rs = [...(await Promise.all(Array.from({ length: 10 }, (_, i) => cap(i)))), ...(await Promise.all(Array.from({ length: 10 }, (_, i) => cap(10 + i))))];
    expect(rs.map((r) => r.status)).toEqual(Array(20).fill("created"));
    expect(rs.filter((r) => r.htmlNote)).toEqual([]);
    for (const r of rs) expect((await kit.repo.getSource(p.id, r.sourceId)).assets.map((a) => a.kind).sort()).toEqual(["html-snapshot", "screenshot"]);
    // Every answer came while no text was made: 2 held workers, 8 waiting, the 10 others dropped by the text queue.
    expect([pageTextStats().active, pageTextStats().queued]).toEqual([2, 8]);
    for (const r of rs) expect(await pageTexts(p, r.sourceId)).toEqual([]);
    await held.release();
    await pageTextIdle(kit.repo);
    expect(pageTextStats().started - before).toBe(10);
    const counts = await Promise.all(rs.map(async (r) => (await pageTexts(p, r.sourceId)).length));
    expect(counts.filter((n) => n === 1)).toHaveLength(10);
    expect(counts.filter((n) => n === 0)).toHaveLength(10);
    // The first wave (2 running + 8 waiting) got its text; the second wave found the text queue full.
    expect(counts).toEqual([...Array(10).fill(1), ...Array(10).fill(0)]);
    expect([pageTextStats().active, pageTextStats().queued]).toEqual([0, 0]);
  }, 120_000);

  it("after disposePageText (a move's quiesce) a later capture into the same open library gets its text", async () => {
    const p = await makeProject(kit, GOV);
    const first = await captureBrowserPage(kit.repo, p.id, { ...input, url: "https://example.org/before-dispose" });
    await pageTextIdle(kit.repo);
    expect(await pageTexts(p, first.sourceId)).toHaveLength(1);
    await disposePageText(kit.repo);
    const second = await captureBrowserPage(kit.repo, p.id, { ...input, url: "https://example.org/after-dispose" });
    expect(second.status).toBe("created");
    await pageTextIdle(kit.repo);
    const texts = await pageTexts(p, second.sourceId);
    expect(texts).toHaveLength(1);
    expect(await readFile(join(kit.lib.root, ...texts[0]!.path.split("/")), "utf8")).toContain(RARE);
  }, 60_000);

  it("the service keeps answering while a page of U+00A0 just under the text worker's input limit (FR-928, R1101) is in work: the longest event-loop block of the job stays under 250 ms", async () => {
    const p = await makeProject(kit, GOV);
    const nbspPage = (n: number) => `<html><body><p>Nbspwordqn</p><p>${"\u00a0".repeat(n)}</p></body></html>`;
    // Stored, each U+00A0 is written as "&nbsp;": as many as keep the stored page within the limit.
    const base = (await stripHtmlSnapshot(nbspPage(0))).length;
    const nbsp = nbspPage(Math.floor((HTML_LIMIT - base) / 6));
    const r = await captureBrowserPage(kit.repo, p.id, { ...input, html: nbsp });
    expect(r.status).toBe("created");
    expect(pageTextStats().active).toBe(1); // the job is in work after the answer: the window below covers it whole
    const delay = monitorEventLoopDelay({ resolution: 10 });
    let longest = 0;
    let last = performance.now();
    const tick = setInterval(() => {
      const now = performance.now();
      longest = Math.max(longest, now - last);
      last = now;
    }, 5);
    delay.enable();
    const t = Date.now();
    await pageTextIdle(kit.repo);
    clearInterval(tick);
    delay.disable();
    const took = Date.now() - t;
    const worst = Math.max(longest, delay.max / 1e6);
    console.info(`R847 measure: job ${took} ms; longest event-loop block ${Math.round(worst)} ms`);
    expect(worst).toBeLessThan(250);
    // The page's text, or (out of both budgets) none; never anything made on the main thread.
    const texts = await pageTexts(p, r.sourceId);
    expect(texts.length).toBeLessThanOrEqual(1);
    const stored = (await kit.repo.getSource(p.id, r.sourceId)).assets.find((a) => a.kind === "html-snapshot")!;
    expect(stored.bytes).toBeLessThanOrEqual(HTML_LIMIT);
    expect(stored.bytes).toBeGreaterThan(HTML_LIMIT - 6);
  }, 120_000);

  it("FR-928 (R1101) Guard A: the 5 MB page of U+00A0 is stored far over the text worker's input limit (each U+00A0 written as \"&nbsp;\"): the capture answers as today, its text job starts no worker, no page-text is added, and pageTextNeeded still names its HTML for the later press", async () => {
    held = await holdPageTextWorkers();
    pageTextTuning.timeoutMs = 300;
    pageTextTuning.wholeTimeoutMs = 300;
    const p = await makeProject(kit, GOV);
    const nbsp = `<html><body><p>Nbspwordqn</p><p>${"\u00a0".repeat(5 * 1024 * 1024 - 100)}</p></body></html>`;
    const before = pageTextStats().started;
    const r = await captureBrowserPage(kit.repo, p.id, { ...input, html: nbsp });
    expect(r.status).toBe("created");
    await pageTextIdle(kit.repo);
    expect(pageTextStats()).toMatchObject({ started: before, active: 0, queued: 0 });
    expect(held.count()).toBe(0);
    const sf = await kit.repo.getSource(p.id, r.sourceId);
    expect(sf.assets.map((a) => a.kind).sort()).toEqual(["html-snapshot", "screenshot"]);
    expect(sf.assets.find((a) => a.kind === "html-snapshot")!.bytes).toBeGreaterThan(HTML_LIMIT);
    expect(pageTextNeeded(sf)?.kind).toBe("html-snapshot");
  }, 120_000);

  it("the library's close drops a waiting job and ends the running ones at once: the close does not wait, nothing is stored afterwards, nothing rejects unhandled", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => void unhandled.push(e);
    process.on("unhandledRejection", onUnhandled);
    try {
      held = await holdPageTextWorkers();
      pageTextTuning.timeoutMs = 60_000;
      const p = await makeProject(kit, GOV);
      const stored = vi.spyOn(kit.repo, "addDerivedText");
      const rs = [];
      for (const tag of ["closeaq", "closebq", "closecq"]) rs.push(await captureBrowserPage(kit.repo, p.id, { ...input, url: `https://example.org/${tag}`, html: page(tag) }));
      await Promise.all([held.beating("closeaq:article"), held.beating("closebq:article")]);
      expect([pageTextStats().active, pageTextStats().queued]).toEqual([2, 1]);
      const t = Date.now();
      await kit.lib.close();
      expect(Date.now() - t).toBeLessThan(5_000);
      expect([pageTextStats().active, pageTextStats().queued]).toEqual([0, 0]);
      await pageTextIdle(kit.repo);
      expect(await held.quietAfter()).toBeLessThanOrEqual(1);
      expect(held.count("closecq:article")).toBe(0);
      await held.release();
      expect(stored).not.toHaveBeenCalled();
      expect((await walk(kit.lib.root)).filter((f) => f.includes("page-text"))).toEqual([]);
      // Nothing starts once the library is closed.
      const before = pageTextStats().started;
      await captureBrowserPage(kit.repo, p.id, input).catch(() => undefined);
      const run = vi.fn(async () => {});
      pageTextJob(kit.repo, undefined, run);
      await pageTextIdle(kit.repo);
      expect(run).not.toHaveBeenCalled();
      expect(pageTextStats().started).toBe(before);
      await new Promise((r) => setTimeout(r, 50));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  }, 60_000);
});

describe("Ruling R847 (3): at an encrypted project's lock its text work ends at once", () => {
  it("after lockProject has returned no worker of that project runs and the queue holds none of its pages; another project's job goes on", async () => {
    held = await holdPageTextWorkers();
    pageTextTuning.timeoutMs = 60_000;
    const a = await makeProject(kit, GOV, true);
    const b = await makeProject(kit, GOV);
    const stored = vi.spyOn(kit.repo, "addDerivedText");
    const cap = (p: Project, tag: string) => captureBrowserPage(kit.repo, p.id, { ...input, url: `https://example.org/${tag}`, html: HTML.replace("Heading", `Heading Tag${tag}`) });
    const a1 = await cap(a, "lockaq");
    const a2 = await cap(a, "lockbq");
    await Promise.all([held.beating("lockaq:article"), held.beating("lockbq:article")]);
    const b1 = await cap(b, "plainq");
    const a3 = await cap(a, "lockcq");
    expect([pageTextStats().active, pageTextStats().queued]).toEqual([2, 2]);
    const t = Date.now();
    kit.repo.lockProject(a.id);
    // Inside the lock: both of a's workers ended, a's waiting page dropped; only b's page waits (for the next turn).
    expect([pageTextStats().active, pageTextStats().queued]).toEqual([0, 1]);
    await held.beating("plainq:article");
    expect([pageTextStats().active, pageTextStats().queued]).toEqual([1, 0]);
    expect(Date.now() - t).toBeLessThan(5_000);
    expect(await held.quietAfter("lockaq:article")).toBeLessThanOrEqual(1);
    expect(await held.quietAfter("lockbq:article")).toBeLessThanOrEqual(1);
    expect(held.count("lockcq:article")).toBe(0);
    expect(held.count("lockaq:whole") + held.count("lockbq:whole")).toBe(0);
    expect(await held.quietAfter("plainq:article")).toBeGreaterThan(10); // b's job goes on
    await held.release();
    await pageTextIdle(kit.repo);
    expect(stored.mock.calls.map((c) => c[0])).toEqual([b.id]);
    expect(await pageTexts(b, b1.sourceId)).toHaveLength(1);
    await kit.repo.unlockProject(a.id, PASS);
    for (const r of [a1, a2, a3]) {
      const sf = await kit.repo.getSource(a.id, r.sourceId);
      expect(sf.assets.map((x) => x.kind).sort()).toEqual(["html-snapshot", "screenshot"]);
      expect(pageTextNeeded(sf)?.kind).toBe("html-snapshot");
    }
  }, 60_000);

  it("a project that is not encrypted has no lock: its job is untouched by another project's lock", async () => {
    held = await holdPageTextWorkers();
    const a = await makeProject(kit, GOV, true);
    const b = await makeProject(kit, GOV);
    const r = await captureBrowserPage(kit.repo, b.id, { ...input, html: HTML.replace("Heading", "Heading Tagplainonlyq") });
    await held.beating("plainonlyq:article");
    kit.repo.lockProject(a.id);
    expect(pageTextStats().active).toBe(1);
    await held.release();
    await pageTextIdle(kit.repo);
    expect(await pageTexts(b, r.sourceId)).toHaveLength(1);
  });
});

describe("FR-928 (R1101) Guard B: a stop while the text's worker still loads its modules ends the job as today; the page is never posted to it; the worker is ended once it reports loaded, and keeps its slot until it has ended", () => {
  const page = (tag: string) => HTML.replace("Heading", `Heading Tag${tag}`);
  /** Resolves once `ok()` holds (checked every 10 ms); throws after 20 s. */
  const until = async (ok: () => boolean) => {
    const end = Date.now() + 20_000;
    while (!ok()) {
      if (Date.now() > end) throw new Error("the condition did not come true in time");
      await new Promise((r) => setTimeout(r, 10));
    }
  };

  it("the library's close: the close does not wait, the job ends, nothing is stored, nothing rejects unhandled", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => void unhandled.push(e);
    process.on("unhandledRejection", onUnhandled);
    try {
      held = await holdPageTextWorkers({ loading: true });
      pageTextTuning.timeoutMs = 60_000;
      const p = await makeProject(kit, GOV);
      const stored = vi.spyOn(kit.repo, "addDerivedText");
      const r = await captureBrowserPage(kit.repo, p.id, { ...input, url: "https://example.org/loadclose", html: page("loadcloseq") });
      expect(r.status).toBe("created");
      const [id] = await held.loading(1);
      const t = Date.now();
      await kit.lib.close();
      expect(Date.now() - t).toBeLessThan(5_000);
      await pageTextIdle(kit.repo);
      // Not ended while it loads, and its slot is not free while it lives (a held worker counts against the pool) …
      expect(await held.quietAfter(`loading:${id}`)).toBeGreaterThan(10);
      expect(pageTextStats()).toMatchObject({ active: 1, queued: 0, held: 1 });
      // … but as soon as it reports loaded; then its slot is free.
      await held.releaseLoading();
      await until(() => pageTextStats().held === 0 && pageTextStats().active === 0);
      expect(await held.quietAfter()).toBeLessThanOrEqual(1);
      expect(held.posted(id!)).toEqual([]); // nothing of the page ever reached that worker
      expect(held.count("loadcloseq:article")).toBe(0);
      expect(stored).not.toHaveBeenCalled();
      expect((await walk(kit.lib.root)).filter((f) => f.includes("page-text"))).toEqual([]);
      await new Promise((r) => setTimeout(r, 50));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  }, 60_000);

  it("an encrypted project's lock: the job ends inside the lock and nothing is stored; after the unlock pageTextNeeded still names the page", async () => {
    held = await holdPageTextWorkers({ loading: true });
    pageTextTuning.timeoutMs = 60_000;
    const a = await makeProject(kit, GOV, true);
    const stored = vi.spyOn(kit.repo, "addDerivedText");
    const r = await captureBrowserPage(kit.repo, a.id, { ...input, url: "https://example.org/loadlock", html: page("loadlockq") });
    const [id] = await held.loading(1);
    const t = Date.now();
    kit.repo.lockProject(a.id);
    expect(Date.now() - t).toBeLessThan(5_000);
    // The job ended inside the lock; its worker, still loading, keeps the slot until it has ended.
    expect(await held.quietAfter(`loading:${id}`)).toBeGreaterThan(10);
    expect(pageTextStats()).toMatchObject({ active: 1, queued: 0, held: 1 });
    await held.releaseLoading();
    await until(() => pageTextStats().held === 0 && pageTextStats().active === 0);
    expect(await held.quietAfter()).toBeLessThanOrEqual(1);
    expect(held.posted(id!)).toEqual([]); // nothing of the page ever reached that worker
    expect(held.count("loadlockq:article")).toBe(0);
    await pageTextIdle(kit.repo);
    expect(stored).not.toHaveBeenCalled();
    await kit.repo.unlockProject(a.id, PASS);
    const sf = await kit.repo.getSource(a.id, r.sourceId);
    expect(sf.assets.map((x) => x.kind).sort()).toEqual(["html-snapshot", "screenshot"]);
    expect(pageTextNeeded(sf)?.kind).toBe("html-snapshot");
  }, 60_000);

  it("a move's quiesce (disposePageText): it resolves at once and nothing is stored", async () => {
    held = await holdPageTextWorkers({ loading: true });
    pageTextTuning.timeoutMs = 60_000;
    const p = await makeProject(kit, GOV);
    const stored = vi.spyOn(kit.repo, "addDerivedText");
    const r = await captureBrowserPage(kit.repo, p.id, { ...input, url: "https://example.org/loadmove", html: page("loadmoveq") });
    const [id] = await held.loading(1);
    const t = Date.now();
    await disposePageText(kit.repo);
    expect(Date.now() - t).toBeLessThan(5_000);
    expect(await held.quietAfter(`loading:${id}`)).toBeGreaterThan(10);
    expect(pageTextStats()).toMatchObject({ active: 1, queued: 0, held: 1 });
    await held.releaseLoading();
    await until(() => pageTextStats().held === 0 && pageTextStats().active === 0);
    expect(await held.quietAfter()).toBeLessThanOrEqual(1);
    expect(held.posted(id!)).toEqual([]); // nothing of the page ever reached that worker
    expect(held.count("loadmoveq:article")).toBe(0);
    expect(stored).not.toHaveBeenCalled();
    expect(pageTextNeeded(await kit.repo.getSource(p.id, r.sourceId))?.kind).toBe("html-snapshot");
  }, 60_000);
});
