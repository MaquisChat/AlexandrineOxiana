import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { useResolverForTests } from "../resources.js";
import { stripHtmlSnapshot } from "./browser-capture.js";
import { stripHtml } from "./html-strip.mjs";
import { socialPostText } from "./page-text-dom.mjs";
import { usePageTextWorkerForTests } from "./page-text-testing.js";
import { PAGE_TEXT_TIMEOUT_MS, pageTextStats, pageTextTuning, socialPostTextOf } from "./page-text.js";

const id = "Ab_9-z";
const path = `/p/${id}/`;
const url = `https://instagram.com${path}`;
const canonical = `<link rel="canonical" href="${url}">`;
const stamp = `<div><a href="${path}"><time datetime="2026-03-14">today</time></a></div>`;
const caption = '<li><div class="_a9zr"><h1 class="_ap3a">One<br>two &amp; three</h1></div></li>';
const list = `<ul class="_a9z6">${caption}<li>reply</li></ul>`;
const article = `<article>${list}${stamp}</article>`;
const page = `<head>${canonical}</head><body><main>${article}</main></body>`;

afterEach(async () => {
  await until(() => pageTextStats().occupied === 0); // a place outlives its job until its process has ended
  useResolverForTests(undefined);
  pageTextTuning.timeoutMs = PAGE_TEXT_TIMEOUT_MS;
});

/** Resolves once `ok()` holds (checked every 10 ms); throws after 20 s. */
async function until(ok: () => boolean): Promise<void> {
  const end = Date.now() + 20_000;
  while (!ok()) {
    if (Date.now() > end) throw new Error("the condition did not come true in time");
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("socialPostTextOf", () => {
  it("returns just the caption of the stripped Instagram fixture, without author, reply, likes or navigation", async () => {
    const raw = await readFile(new URL("../../../../tests/fixtures/pages/instagram-post.html", import.meta.url), "utf8");
    expect(await socialPostTextOf(await stripHtmlSnapshot(raw), "C0FAKEPOST1", new AbortController().signal)).toEqual({
      method: "social-post",
      text: "Morning light over the estuary. Notes on tide levels to follow. #fieldwork #tides",
    });
  });

  it("reads text and line breaks, accepting either trailing slash spelling", async () => {
    expect(await socialPostTextOf(page.replaceAll(path, path.slice(0, -1)), id, new AbortController().signal))
      .toEqual({ method: "social-post", text: "One\ntwo & three" });
  });

  it("never falls back to readable surrounding text when the caption is missing", async () => {
    const before = pageTextStats().started;
    expect(await socialPostTextOf(page.replace(caption, "reply ".repeat(500)), id, new AbortController().signal)).toBeUndefined();
    expect(pageTextStats().started - before).toBe(1);
  });

  it("ends after one run on timeout", async () => {
    const before = pageTextStats().started;
    pageTextTuning.timeoutMs = 1;
    expect(await socialPostTextOf(page, id, new AbortController().signal)).toBeUndefined();
    const s = pageTextStats();
    expect(s.started).toBe(before + 1);
    // The job has ended, and keeps its place until its process has (FR-928).
    expect(s.active).toBe(0);
    await until(() => pageTextStats().occupied === 0);
    expect(pageTextStats().started).toBe(before + 1);
  });

  it.each(["throw new Error('failed')", "parentPort.postMessage({ok:true,method:'whole-page',text:'reply'})"])(
    "rejects a broken worker without a second run (%s)", async (body) => {
      const code = `import { parentPort } from 'node:worker_threads'; parentPort.once('message', () => { ${body} }); parentPort.postMessage({ loaded: true });`;
      const dir = await mkdtemp(join(tmpdir(), "ao-social-text-seam-"));
      onTestFinished(() => rm(dir, { recursive: true, force: true }));
      await writeFile(join(dir, "worker.mjs"), code);
      usePageTextWorkerForTests(join(dir, "worker.mjs"));
      const before = pageTextStats().started;
      expect(await socialPostTextOf(page, id, new AbortController().signal)).toBeUndefined();
      expect(pageTextStats().started - before).toBe(1);
    },
  );

  it("aborts running and waiting jobs together and frees their places once their processes, still loading, have ended", async () => {
    const stop = new AbortController();
    const jobs = Array.from({ length: 3 }, () => socialPostTextOf(page, id, stop.signal));
    await Promise.resolve();
    expect(pageTextStats()).toMatchObject({ active: 2, queued: 1 });
    stop.abort();
    expect(await Promise.all(jobs)).toEqual([undefined, undefined, undefined]);
    // Each process keeps its place until it has ended (FR-928).
    expect(pageTextStats()).toMatchObject({ active: 0, occupied: 2, queued: 0 });
    await until(() => pageTextStats().occupied === 0);
    expect(pageTextStats()).toMatchObject({ active: 0, alive: 0, queued: 0 });
  });
});

describe("Instagram caption evidence", () => {
  it.each([
    ["first item marked as comment", "<li>", '<li role="comment">'],
    ["comment microdata", "<li>", '<li itemscope itemtype="https://schema.org/Comment">'],
    ["author heading", "<h1", '<h1 itemprop="author"'],
    ["reply class", "_a9zr", "_a9zr reply"],
    ["reply label", "<article", '<article aria-label="Replies"'],
    ["unmarked text before first item", caption, "Original caption" + caption],
    ["unmarked text after first item", caption, caption + "Other caption"],
    ["unmarked element after first item", caption, caption + "<span>Other caption</span>"],
    ["conflicting bookmark", list, '<header><a rel="bookmark" href="/p/Bb/">other</a></header>' + list],
    ["conflicting absolute link", list, '<header><a href="https://www.instagram.com/p/Bb/">other</a></header>' + list],
    ["padded og:url", canonical, canonical + '<meta property="og:url " content="https://instagram.com/p/Bb/">'],
    ["padded name", canonical, canonical + '<meta name=" OG:URL" content="https://instagram.com/p/Bb/">'],
    ["case change in local permalink", stamp, stamp.replace(path, path.toLowerCase())],
  ])("rejects %s after snapshot stripping", (_, from, to) => {
    expect(socialPostText(stripHtml(page.replace(from, to)), id, 500)).toBeNull();
  });

  it.each([
    ["missing canonical", canonical, ""],
    ["duplicate canonical", canonical, canonical + canonical],
    ["body canonical", canonical, "</head><body>" + canonical],
    ["conflicting og:url", canonical, canonical + '<meta property="og:url" content="https://instagram.com/p/other/">'],
    ["credentials", url, "https://user@instagram.com" + path],
    ["wrong host", url, "https://instagram.com.invalid" + path],
    ["wrong scheme", url, "http://instagram.com" + path],
    ["query", url, url + "?a=b"],
    ["different case", url, url.toLowerCase()],
    ["base changes relative link", canonical, canonical + '<base href="https://example.org">'],
    ["no timestamp", stamp, ""],
    ["likes link", stamp, stamp.replace(path, path + "liked_by/")],
    ["wrong post", stamp, stamp.replace(path, "/p/other/")],
    ["two permalinks", stamp, stamp + stamp.replace(path, "/p/other/")],
    ["reply timestamp only", stamp, "<section>" + stamp + "</section>"],
    ["duplicate article", article, article + article],
    ["nested article", article, "<article>" + article + "</article>"],
    ["recommendation", article, "<aside>" + article + "</aside>"],
    ["caption in a later reply", caption, "<li>first</li>" + caption],
    ["caption-shaped reply alongside caption", caption, caption + caption],
    ["duplicate list", list, list + list],
    ["nested author", "One", "<a>author</a>"],
    ["author beside heading", "<h1", "<span>author</span><h1"],
    ["hidden list", "<ul", "<ul hidden"],
    ["hidden ancestor", "<main", '<main aria-hidden="true"'],
    ["invisible caption", "<h1", '<h1 style="display:none"'],
    ["CSS-hidden list", canonical, canonical + "<style>ul {display:none}</style>"],
    ["second direct link", stamp, stamp + '<div><a href="/p/other/">other</a></div>'],
    ["ambiguous preceding list", list, "<ul><li>original</li></ul>" + list],
    ["blank caption", "One<br>two &amp; three", " <br> "],
  ])("rejects %s", (_, from, to) => {
    expect(socialPostText(page.replace(from, to), id, 500)).toBeNull();
  });

  it.each(["", "a/b", ".", "ab%20", "a?b", "a#b", "a b"])("rejects malformed ID %j even when both links agree", (bad) => {
    expect(socialPostText(page.replaceAll(id, bad), bad, 500)).toBeNull();
  });

  it("caps the isolated caption without splitting a surrogate pair", () => {
    expect(socialPostText(page.replace("One", "x🌊"), id, 2)).toBe("x");
  });
});
