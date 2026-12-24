import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished } from "vitest";
import { PAGE_TEXT_MAX_CHARS, PAGE_TEXT_MIN_ARTICLE_CHARS } from "./capture/page-text.js";

const host = fileURLToPath(new URL("./helper-host.mjs", import.meta.url));
const hello = "1 page 0 hello none 0\n";
const start = "1 page 1 start none 0\n";
const loaded = "1 page 1 loaded none 0\n";
const post = "1 page 2 post l1 5\nDA_b-";
const ready = "1 page 2 ready none 0\n";
const article = "1 page 2 article l1 1\nx";
const whole = "1 page 2 whole l1 1\nx";
const social = "1 page 3 social l1 1\nx";
const end = (id: number, op = "host") => `1 page ${id} end-${op} none 0\n`;
const idle = "setInterval(() => {}, 1000);";
/** A worker that loads and then answers its first message with `value`. */
const answering = (value: string) => `
  parentPort.once("message", m => parentPort.postMessage(${value}));
  parentPort.postMessage({ loaded: true });
`;

function fixture(code: string) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "ao page ")));
  const file = join(dir, "worker.mjs");
  writeFileSync(file, 'import { parentPort, workerData, resourceLimits } from "node:worker_threads";\n' + code);
  onTestFinished(() => { unlinkSync(file); rmdirSync(dir); });
  return file;
}

// Literal frames, independent of the service's codec. Each step is sent once everything expected before it
// has come: [what the host has written so far, what to send then]. Waits for the real host's exit.
async function run(code: string, steps: [string, string | Buffer][], { parent = process.pid, extra = [] as string[], heap = 512 } = {}) {
  const worker = fixture(code);
  const child = spawn(process.execPath, [
    "--permission", ...[dirname(host), dirname(worker)].map((p) => "--allow-fs-read=" + p), "--allow-worker",
    "--disable-warning=SecurityWarning", host, "page", worker, String(heap), ...extra,
  ], {
    cwd: dirname(host), windowsHide: true,
    env: { AO_HELPER_PARENT: String(parent), NODE_V8_COVERAGE: undefined, SYSTEMROOT: process.env.SYSTEMROOT },
  });
  const closed = once(child, "close");
  onTestFinished(async () => {
    child.kill("SIGKILL");
    await closed;
  });
  const chunks: Buffer[] = [];
  let diagnostics = 0;
  const left = [...steps];
  child.stderr.on("data", (b: Buffer) => { diagnostics += b.length; });
  child.stdin.on("error", () => {});
  child.stdout.on("data", (b: Buffer) => {
    chunks.push(b);
    if (left.length && Buffer.concat(chunks).toString("latin1") === left[0]![0]) child.stdin.write(left.shift()![1]);
  });
  await closed;
  expect(diagnostics).toBe(0);
  return Buffer.concat(chunks).toString("latin1");
}
const page = (request = article): [string, string][] => [[hello, start], [hello + loaded, request]];
const caption: [string, string][] = [...page(post), [hello + loaded + ready, social]];

describe("one-attempt page text helper host", () => {
  it("requires the expected parent and no citation anchor", async () => {
    expect(await run(idle, page(), { parent: process.pid + 1 })).toBe("");
    expect(await run(idle, page(), { extra: [host] })).toBe("");
  });

  it("reports loaded only after the worker does, and starts it with the heap asked for and no page", async () => {
    const reply = await run(`
      if (workerData != null || resourceLimits.maxOldGenerationSizeMb !== 512) throw new Error();
      parentPort.once("message", m => {
        const keys = Object.keys(m).sort().join();
        parentPort.postMessage({ ok: true, text: [m.html, m.mode, m.minChars, m.maxChars, keys].join("|"), method: "readability" });
      });
      parentPort.postMessage({ loaded: true });
    `, page());
    const text = `x|article|${PAGE_TEXT_MIN_ARTICLE_CHARS}|${PAGE_TEXT_MAX_CHARS}|html,maxChars,minChars,mode`;
    expect(reply).toBe(hello + loaded + `1 page 2 readability l1 ${text.length}\n${text}` + end(2, "exit"));
  });

  it("holds the post and hands it over with the page", async () => {
    const reply = await run(answering('{ ok: true, text: [m.html, m.mode, m.postId].join("|"), method: "social-post" }'), caption);
    expect(reply).toBe(hello + loaded + ready + "1 page 3 social-post l1 19\nx|social-post|DA_b-" + end(3, "exit"));
  });

  it("passes on wide text and lone surrogates exactly", async () => {
    const body = Buffer.from("漢\ud800", "utf16le").toString("latin1");
    const input: [string, Buffer][] = [
      [hello, Buffer.from(start)], [hello + loaded, Buffer.from("1 page 2 whole u16 4\n" + body, "latin1")],
    ];
    expect(await run(answering('{ ok: true, text: m.html, method: "whole-page" }'), input))
      .toBe(hello + loaded + "1 page 2 whole-page u16 4\n" + body + end(2, "exit"));
  });

  it.each([
    [article, '"whole-page"', "null-whole"], [whole, '"whole-page"', "null-whole"],
  ])("answers a page without text (%#)", async (request, method, op) => {
    expect(await run(answering(`{ ok: true, text: null, method: ${method} }`), page(request)))
      .toBe(hello + loaded + `1 page 2 ${op} none 0\n` + end(2, "exit"));
  });

  it("answers a post without a caption", async () => {
    expect(await run(answering('{ ok: true, text: null, method: "social-post" }'), caption))
      .toBe(hello + loaded + ready + "1 page 3 null-social none 0\n" + end(3, "exit"));
  });

  it("returns only a plain failure and discards the worker's output", async () => {
    const code = 'console.log("private"); console.error("private");' + answering("{ ok: false }");
    expect(await run(code, page())).toBe(hello + loaded + "1 page 2 failed none 0\n" + end(2, "exit"));
  });

  it.each([
    [article, '{ ok: true, text: null, method: "readability" }'],
    [article, '{ ok: true, text: "private", method: "social-post" }'],
    [whole, '{ ok: true, text: "private", method: "readability" }'],
    [article, '{ ok: true, text: "private", method: "private" }'],
    [article, '{ ok: true, text: "", method: "whole-page" }'],
    [article, '{ ok: true, text: 1, method: "whole-page" }'],
    [article, '{ ok: true, text: "文".repeat(1000001), method: "whole-page" }'],
    [article, '{ ok: true, text: "private", method: "whole-page", extra: 1 }'],
    [article, '{ ok: true, text: "private" }'],
    [article, '{ ok: 1, text: "private", method: "whole-page" }'],
    [article, '{ ok: false, error: "private" }'],
    [article, "{ loaded: true }"], [article, "null"], [article, '"private"'], [article, "[false]"],
  ])("rejects a malformed answer without passing it on (%#)", async (request, value) => {
    expect(await run(answering(value), page(request))).toBe(hello + loaded + end(2));
  });

  it("rejects an article's answer to a post", async () => {
    expect(await run(answering('{ ok: true, text: "private", method: "whole-page" }'), caption)).toBe(hello + loaded + ready + end(3));
  });

  it("carries the greatest text in full and drains it before a later error", async () => {
    const reply = await run(`
      parentPort.once("message", () => {
        parentPort.postMessage({ ok: true, text: "文".repeat(1000000), method: "whole-page" });
        throw new Error("private");
      });
      parentPort.postMessage({ loaded: true });
    `, page());
    const text = Buffer.from("文".repeat(1000000), "utf16le").toString("latin1");
    expect(reply === hello + loaded + "1 page 2 whole-page u16 2000000\n" + text + end(2, "error")).toBe(true);
  });

  it.each([
    "{ loaded: 1 }", "{ loaded: true, extra: 1 }", '{ ok: true, text: "private", method: "whole-page" }', '"private"',
  ])("rejects another message before the worker has loaded (%#)", async (value) => {
    expect(await run(`parentPort.postMessage(${value});` + idle, page())).toBe(hello + end(1));
  });

  it("rejects a second loaded report", async () => {
    const twice = "parentPort.postMessage({ loaded: true });".repeat(2) + idle;
    expect(await run(twice, [[hello, start]])).toBe(hello + loaded + end(1));
  });

  it("does not deliver a second answer", async () => {
    const reply = await run(`
      parentPort.once("message", () => {
        for (const text of ["a", "private"]) parentPort.postMessage({ ok: true, text, method: "whole-page" });
      });
      parentPort.postMessage({ loaded: true });
    `, page());
    expect(reply).toBe(hello + loaded + "1 page 2 whole-page l1 1\na" + end(2));
  });

  it.each([
    ["exits", "process.exit(0);", "exit"], ["throws", 'throw new Error("private");', "error"],
  ])("reports a worker that %s while loading", async (_, code, op) => {
    expect(await run(code, page())).toBe(hello + end(1, op));
  });

  it("reports a worker that ran out of memory and nothing of the page", async () => {
    const reply = await run(`
      parentPort.once("message", () => { const all = []; for (;;) all.push(new Array(1000).fill(all.length)); });
      parentPort.postMessage({ loaded: true });
    `, page(), { heap: 32 });
    expect(reply).toBe(hello + loaded + end(2, "memory"));
  });

  const quiet = "parentPort.postMessage({ loaded: true });" + idle;
  it.each<[string, [string, string][], string]>([
    ["a page before the start", [[hello, "1 page 1 article l1 1\nx"]], end(0)],
    ["a post before the start", [[hello, "1 page 1 post l1 1\nx"]], end(0)],
    ["a second start", [[hello, start], [hello + loaded, "1 page 2 start none 0\n"]], loaded + end(1)],
    ["a caption without its post", [[hello, start], [hello + loaded, "1 page 2 social l1 1\nx"]], loaded + end(1)],
    ["a skipped number", [[hello, start], [hello + loaded, "1 page 3 article l1 1\nx"]], loaded + end(1)],
    ["a reply's name", [[hello, start], [hello + loaded, "1 page 2 whole-page l1 1\nx"]], loaded + end(1)],
    ["another kind", [[hello, "1 strip 1 clean l1 1\nx"]], end(0)],
    ["an unusable post", [[hello, start], [hello + loaded, "1 page 2 post l1 3\na/b"]], loaded + end(2)],
    ["an article after a post", [...page(post), [hello + loaded + ready, "1 page 3 article l1 1\nx"]], loaded + ready + end(2)],
    ["a whole page after a post", [...page(post), [hello + loaded + ready, "1 page 3 whole l1 1\nx"]], loaded + ready + end(2)],
    ["a second post", [...page(post), [hello + loaded + ready, "1 page 3 post l1 1\nx"]], loaded + ready + end(2)],
    ["a byte while the page is read", page(article + "1"), loaded + end(2)],
  ])("rejects %s", async (_, steps, reply) => {
    expect(await run(quiet, steps)).toBe(hello + reply);
  });

  it("rejects the page if it comes before the worker has loaded", async () => {
    expect(await run(idle, [[hello, start + article]])).toBe(hello + end(1));
  });

  it("rejects the first byte of another request after the answer", async () => {
    const answered = hello + loaded + "1 page 2 whole-page l1 1\na";
    const code = answering('{ ok: true, text: "a", method: "whole-page" }') + idle;
    expect(await run(code, [...page(), [answered, "1"]])).toBe(answered + end(2));
  });
});
