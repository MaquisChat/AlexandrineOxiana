import { afterEach, expect, it, onTestFinished } from "vitest";
import { articleText, cut } from "./capture/page-text-dom.mjs";
import { pageInputBody, pagePostBody, PAGE_INPUT_UNITS, PAGE_OUTPUT_UNITS } from "./helper-frames.mjs";
import { HelperError, startHelper } from "./helper-process.js";
import { markupToText } from "./extract/markup-text.mjs";
import { sourceResolver, useResolverForTests } from "./resources.js";

afterEach(() => useResolverForTests(undefined));

// The whole source path: the native launcher on macOS and Linux, the host's real file grants, and the real
// worker with jsdom, Readability and all that they import.
async function textOnce(op: "article" | "whole" | "social", html: string, postId?: string) {
  const helper = startHelper(512, "page");
  onTestFinished(async () => {
    helper.kill();
    await helper.exited;
  });
  expect(helper.pid).toBeGreaterThan(1);
  expect(helper.pid).not.toBe(process.pid);
  expect(await helper.request("start")).toEqual({ id: 1, op: "loaded" });
  if (postId !== undefined) expect(await helper.request("post", pagePostBody(postId))).toEqual({ id: 2, op: "ready" });
  const answer = await helper.request(op, pageInputBody(html));
  expect(helper.dead).toBe(true);
  await expect(helper.request("whole", pageInputBody(html))).rejects.toBeInstanceOf(HelperError);
  await helper.exited;
  if (process.platform !== "win32") {
    expect(() => process.kill(helper.pid!, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
  }
  return answer;
}

const paragraph = "The harbour office kept a daily record of the tides, the wind and every vessel that came in. ";
const story = `<html><head><title>Tides</title></head><body><nav><a href="/a">Menu entry</a></nav>
  <article><h1>Tides — 潮</h1>${`<p>${paragraph.repeat(3)}</p>`.repeat(4)}</article></body></html>`;

it("makes an article's text without resolving any other helper's worker", async () => {
  function unexpected(): never { throw new Error("another helper's resource requested"); }
  useResolverForTests({
    ...sourceResolver(), sandboxWorkerUrl: unexpected, citeprocRequireFrom: unexpected, htmlStripWorkerUrl: unexpected,
  });
  const { id, op, body } = await textOnce("article", story);
  expect([id, op]).toEqual([2, "readability"]);
  // The same text as made here, without a helper's permissions and limits.
  expect(body).toBe(articleText(story, { minChars: 500, maxChars: PAGE_OUTPUT_UNITS }));
  expect(body).toContain(paragraph.repeat(3).trim());
  expect(body).not.toContain("Menu entry");
});

it("makes the whole page's text of a short page and when asked for that alone", async () => {
  expect(await textOnce("article", "<p>café &amp; 潮</p>")).toEqual({ id: 2, op: "whole-page", body: "café & 潮" });
  const { op, body } = await textOnce("whole", story);
  expect(op).toBe("whole-page");
  expect(body).toBe(markupToText(story, PAGE_OUTPUT_UNITS));
  expect(body).toContain("Menu entry");
});

it("answers an empty page without text", async () => {
  expect(await textOnce("article", "")).toEqual({ id: 2, op: "null-whole" });
});

it("takes a page and returns a text of the greatest size", async () => {
  const page = "<p>" + "🖋".repeat((PAGE_INPUT_UNITS - 3) >> 1) + "a";
  expect(page.length).toBe(PAGE_INPUT_UNITS);
  const { op, body } = await textOnce("whole", page);
  expect(op).toBe("whole-page");
  expect(body === cut(page.slice(3), PAGE_OUTPUT_UNITS)).toBe(true);
});

it("makes a caption's text for its own post only", async () => {
  // The synthetic layout that socialPostText knows.
  const post = `<!doctype html><html lang="en"><head><link rel="canonical" href="https://www.instagram.com/p/DA_b-9/"></head>
    <body><main role="main"><article class="x1iyjqo2"><header><a href="/harbour/">harbour</a></header>
    <ul class="_a9z6"><li class="_a9zj"><div class="_a9zr"><h1 class="_ap3a" dir="auto">High tide 潮<br>at noon</h1></div></li></ul>
    <div class="x1lkfr7t"><a class="x1i10hfl" href="/p/DA_b-9/"><time class="x1p4m5qa" datetime="2026-01-01T00:00:00Z">1 d</time></a></div>
    </article></main></body></html>`;
  expect(await textOnce("social", post, "DA_b-9")).toEqual({ id: 3, op: "social-post", body: "High tide 潮\nat noon" });
  expect(await textOnce("social", post, "other")).toEqual({ id: 3, op: "null-social" });
});

it("names the page text reader when its worker is missing from the installation", () => {
  useResolverForTests({ ...sourceResolver(), pageTextWorkerUrl: () => new URL("./missing.mjs", import.meta.url) });
  expect(() => startHelper(512, "page")).toThrow("the saved page's text reader is missing from the installation");
});
