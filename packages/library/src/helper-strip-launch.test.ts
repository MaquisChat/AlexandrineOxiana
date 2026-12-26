import { afterEach, expect, it, onTestFinished } from "vitest";
import { PRESCAN_LIMITS, SNAPSHOT_CHARSET, SNAPSHOT_CSP } from "./capture/html-strip.mjs";
import { stripInputBody } from "./helper-frames.mjs";
import { HelperError, startHelper } from "./helper-process.js";
import { sourceResolver, useResolverForTests } from "./resources.js";

afterEach(() => useResolverForTests(undefined));

// Exercise the whole source path, including the native launcher on macOS and Linux,
// the host's real file grants, and parse5's transitive entities imports in the worker.
async function cleanOnce(page: string) {
  const helper = startHelper(512, "strip");
  onTestFinished(async () => {
    helper.kill();
    await helper.exited;
  });
  expect(helper.pid).toBeGreaterThan(1);
  expect(helper.pid).not.toBe(process.pid);
  const answer = await helper.request("clean", stripInputBody(page));
  expect(helper.dead).toBe(true);
  await expect(helper.request("clean", stripInputBody("again"))).rejects.toBeInstanceOf(HelperError);
  await helper.exited;
  if (process.platform !== "win32") {
    expect(() => process.kill(helper.pid!, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
  }
  return answer;
}

it("cleans and escapes a page without resolving any citation worker or anchor", async () => {
  function unexpected(): never { throw new Error("citation resource requested"); }
  useResolverForTests({ ...sourceResolver(), sandboxWorkerUrl: unexpected, citeprocRequireFrom: unexpected });
  const reply = await cleanOnce("<p>caf&eacute; &#38; tea</p><script>discard()</script>");
  expect(reply).toEqual({
    id: 1, op: "html",
    body: `<html><head>${SNAPSHOT_CSP}${SNAPSHOT_CHARSET}</head><body><p>café &amp; tea</p></body></html>`,
  });
});

it("preserves a direct import over 10 Mi UTF-16 units with the first wide character at the end", async () => {
  const tail = ">漢</p>";
  const page = "<p" + " ".repeat(10_485_761 - 2 - tail.length) + tail;
  expect(page.length).toBe(10_485_761);
  expect(await cleanOnce(page)).toEqual({
    id: 1, op: "html",
    body: `<html><head>${SNAPSHOT_CSP}${SNAPSHOT_CHARSET}</head><body><p>漢</p></body></html>`,
  });
});

it("delivers the cleaner's depth refusal without a body and retires the process", async () => {
  expect(await cleanOnce("<div>".repeat(PRESCAN_LIMITS.depth + 1))).toEqual({ id: 1, op: "depth" });
});
