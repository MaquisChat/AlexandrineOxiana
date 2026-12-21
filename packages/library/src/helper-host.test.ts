import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { setImmediate as tick } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished } from "vitest";
import { INPUT_LIMIT, readFrames, writeFrame, type Frame } from "./helper-frames.mjs";
import { sourceResolver } from "./resources.js";

const host = fileURLToPath(new URL("./helper-host.mjs", import.meta.url));
const orderedHost = fileURLToPath(new URL("../tests/helper-host/ordered-host.mjs", import.meta.url));
const fixture = fileURLToPath(new URL("../tests/helper-host/worker.mjs", import.meta.url));
const source = sourceResolver();
const anchor = source.citeprocRequireFrom();
const locale = join(source.cslBundleDir(), "locales", "locales-en-US.xml");

function launch({ real = false, parent = process.pid, partial = false, heap = 128, order = "" } = {}) {
  const workerPath = real ? fileURLToPath(source.sandboxWorkerUrl()) : fixture;
  const reads = [dirname(host), dirname(workerPath)];
  if (real) reads.push(dirname(anchor), realpathSync(join(dirname(anchor), "node_modules", "citeproc")));
  const child = spawn(process.execPath, [
    "--permission", ...reads.map((p) => "--allow-fs-read=" + p), "--allow-worker",
    "--disable-warning=SecurityWarning", "--disallow-code-generation-from-strings",
    ...(order ? [orderedHost, order] : [host]), "cite", workerPath, String(heap), anchor,
  ], {
    cwd: dirname(host), windowsHide: true,
    env: { AO_HELPER_PARENT: String(parent), NODE_V8_COVERAGE: undefined, SYSTEMROOT: process.env.SYSTEMROOT },
  });
  const closed = once(child, "close");
  const frames = new PassThrough({ objectMode: true });
  const reader = frames[Symbol.asyncIterator]();
  let diagnostics = 0;
  child.stderr.on("data", (b: Buffer) => { diagnostics += b.length; });
  child.stdin.on("error", () => {});
  const valid = readFrames(child.stdout, "cite", () => true, (frame) => frames.write(frame))
    .then(() => true, () => false).finally(() => frames.end());
  onTestFinished(async () => {
    child.kill("SIGKILL");
    child.stdout.resume();
    await closed;
    expect(diagnostics).toBe(0);
    if (!partial) expect(await valid).toBe(true);
  });
  async function next(): Promise<Frame | undefined> {
    return (await reader.next()).value;
  }
  async function send(id: number, op: string, value: unknown) {
    const encoding = op === "style" ? "l1" : "json";
    const bytes = Buffer.from(typeof value === "string" ? value : JSON.stringify(value), encoding === "l1" ? "latin1" : "utf8");
    await writeFrame(child.stdin, "cite", id, op, {
      encoding, length: bytes.length,
      *chunks() { for (let i = 0; i < bytes.length; i += 65536) yield bytes.subarray(i, i + 65536); },
    });
  }
  async function start(xml: string) {
    expect(await next()).toEqual({ id: 0, op: "hello" });
    await send(1, "style", xml);
    expect(await next()).toEqual({ id: 1, op: "ready" });
  }
  async function prepare(xml: string) {
    await start(xml);
    await send(2, "prepare", { lang: "en-US", locales: real ? { "en-US": readFileSync(locale, "utf8") } : {} });
    expect(await next()).toEqual({ id: 2, op: "prepared" });
  }
  return { child, closed, next, send, start, prepare };
}

const render = { lang: "en-US", format: "text", kind: "bibliography", items: [] };

describe("citation helper host", () => {
  it("checks the parent before hello", async () => {
    const h = launch({ parent: process.pid + 1 });
    expect(await h.next()).toBeUndefined();
  });

  it("preserves an explicit fractional heap and the quarter-heap young-generation rule", async () => {
    const h = launch({ heap: 117.5 });
    await h.prepare("limits");
    await h.send(3, "render", render);
    const result = await h.next();
    expect(result?.op).toBe("out");
    expect(JSON.parse(result!.body!)).toMatchObject({
      maxOldGenerationSizeMb: 117.5, maxYoungGenerationSizeMb: 29, stackSizeMb: 4,
    });
  });

  it("rejects a request before style without waiting for its body", async () => {
    const h = launch();
    expect(await h.next()).toEqual({ id: 0, op: "hello" });
    h.child.stdin.write("1 cite 1 prepare json 99\n");
    expect((await h.next())?.op).toBe("end-host");
  });

  const prepareBody = JSON.stringify({ lang: "en-US", locales: {} });
  const prepareHeader = "1 cite 2 prepare json " + Buffer.byteLength(prepareBody);
  const renderBody = JSON.stringify(render);
  const renderHeader = "1 cite 3 render json " + Buffer.byteLength(renderBody);

  it("rejects a prepare header begun before ready even if its newline follows ready", async () => {
    const h = launch();
    expect(await h.next()).toEqual({ id: 0, op: "hello" });
    h.child.stdin.write("1 cite 1 style l1 4\necho" + prepareHeader);
    // The style reply is already queued and must precede the terminal frame.
    expect(await h.next()).toEqual({ id: 1, op: "ready" });
    h.child.stdin.write("\n" + prepareBody);
    expect(await h.next()).toEqual({ id: 1, op: "end-host" });
    expect(await h.next()).toBeUndefined();
  });

  it("rejects a render header begun while the worker is still preparing", async () => {
    const h = launch();
    await h.start("echo");
    h.child.stdin.write(prepareHeader + "\n" + prepareBody + renderHeader);
    const first = await h.next();
    // If the host missed the early header, complete it only after prepared.
    const replies = [first];
    if (first?.op === "prepared") {
      h.child.stdin.write("\n" + renderBody);
      replies.push(await h.next());
    }
    expect(replies).toEqual([{ id: 2, op: "end-host" }]);
    expect(await h.next()).toBeUndefined();
  });

  it("accepts split headers begun after the preceding reply", async () => {
    const h = launch();
    await h.start("echo");
    h.child.stdin.write(prepareHeader);
    await tick();
    h.child.stdin.write("\n" + prepareBody);
    expect(await h.next()).toEqual({ id: 2, op: "prepared" });
    h.child.stdin.write(renderHeader);
    await tick();
    h.child.stdin.write("\n" + renderBody);
    expect(await h.next()).toEqual({ id: 3, op: "out", body: "" });
  });

  it.each([
    "1 cite 2 style l1 9", "1 cite 2 prepared none 0", "1 cite 3 prepare json 9",
    "1 cite 1 prepare json 9", "1 cite 2 prepare json " + INPUT_LIMIT,
  ])("rejects wrong phase, sequence and aggregate length before allocation (%#)", async (line) => {
    const h = launch();
    await h.start("style");
    h.child.stdin.write(line + "\n");
    expect((await h.next())?.op).toBe("end-host");
  });

  it.each([
    '{"lang":"x","lang":"y","locales":{}}',
    '{"lang":"x","locales":{"a":"a","a":"b"}}',
    '{"lang":"x","locales":{"a":3}}',
    '{"lang":"x","locales":{},"id":7}',
    '{"lang":"private"',
  ])("rejects malformed, extra or duplicate JSON fields (%#)", async (body) => {
    const h = launch();
    await h.start("style");
    await h.send(2, "prepare", body);
    expect(await h.next()).toEqual({ id: 2, op: "end-host" });
  });

  it.each([
    { ...render, lang: "unprepared" }, { ...render, format: "unknown" },
    { ...render, items: [{ id: "q", type: "book", editor: [{ family: 1 }] }] },
    { ...render, items: [{ id: "q", type: "book", issued: { "date-parts": [["a"]] } }] },
    { ...render, cites: [{ id: "q", other: "extra" }] },
    JSON.stringify({ ...render, items: [{ id: "q", type: "book", issued: { "date-parts": [[2000]] } }] }).replace("2000", "1e500"),
  ])("checks render shape and prepared language (%#)", async (body) => {
    const h = launch();
    await h.prepare("echo");
    await h.send(3, "render", body);
    expect(await h.next()).toEqual({ id: 3, op: "end-host" });
  });

  it("keeps typed long tags, arbitrary locale names, wide text and empty results", async () => {
    const h = launch();
    await h.start("echo");
    const lang = "x".repeat(80);
    await h.send(2, "prepare", { lang, locales: { ["__proto__"]: "x", "2": "y", "": "z" } });
    expect(await h.next()).toEqual({ id: 2, op: "prepared" });
    const title = "\ud800\nŁé🥇";
    await h.send(3, "render", { ...render, lang, items: [{ id: "x", type: "book", title }] });
    expect(await h.next()).toEqual({ id: 3, op: "out", body: title });
    await h.send(4, "render", { ...render, lang });
    expect(await h.next()).toEqual({ id: 4, op: "out", body: "" });
    await h.send(5, "prepare", { lang, locales: {} });
    expect(await h.next()).toEqual({ id: 5, op: "end-host" });
  });

  it("returns all 36 MiB of a wide reply at the limit", async () => {
    const h = launch();
    await h.prepare("limit");
    await h.send(3, "render", render);
    const reply = await h.next();
    expect(reply?.op).toBe("out");
    expect(reply?.id).toBe(3);
    expect(reply?.body?.length).toBe(18 * 1024 * 1024);
    expect(/[^中]/u.test(reply!.body!)).toBe(false);
  });

  it.each([
    ["missing", "end-host"], ["extra", "end-host"], ["stale", "end-host"],
    ["wrong", "end-host"], ["large", "end-host"], ["noisy", "refused"],
    ["error", "end-error"], ["exit", "end-exit"],
  ])("validates the inner reply and suppresses diagnostics (%s)", async (style, op) => {
    const h = launch();
    await h.prepare(style);
    await h.send(3, "render", render);
    const reply = await h.next();
    expect(reply?.body?.length).toBeUndefined(); // Avoid printing an oversized reply on failure.
    expect(reply).toEqual({ id: 3, op });
    if (op !== "refused") expect(await h.next()).toBeUndefined();
  });

  it.each([["duplicate", "end-host", 0], ["answer-then-error", "end-error", 150000]] as const)(
    "serializes a completed answer before a terminal event (%s)", async (style, op, size) => {
      const h = launch();
      await h.prepare(style);
      await h.send(3, "render", render);
      expect(await h.next()).toEqual({ id: 3, op: "out", body: "中".repeat(size) });
      expect(await h.next()).toEqual({ id: 3, op });
      expect(await h.next()).toBeUndefined();
    },
  );

  it.each([
    ["error-first", "end-error"], ["answer-first", "end-error"],
    ["memory-first", "end-memory"], ["error-before-next", "end-error"],
  ])("drains the posted answer and ends once in controlled order (%s)", async (order, op) => {
    const h = launch({ order });
    await h.prepare("echo");
    await h.send(3, "render", render);
    const answer = await h.next();
    expect(answer?.op).toBe("out");
    expect(answer).toEqual({ id: 3, op: "out", body: "中".repeat(150000) });
    if (order === "error-before-next") {
      h.child.stdin.write("1 cite 4 render json " + Buffer.byteLength(renderBody) + "\n" + renderBody);
    }
    expect(await h.next()).toEqual({ id: 3, op });
    expect(await h.next()).toBeUndefined();
  });

  it("keeps the memory classification when exit drains no answer", async () => {
    const h = launch({ order: "memory-only" });
    await h.prepare("echo");
    await h.send(3, "render", render);
    expect(await h.next()).toEqual({ id: 3, op: "end-memory" });
    expect(await h.next()).toBeUndefined();
  });

  it("exits at stdin EOF even with a large reply blocked", async () => {
    const h = launch({ partial: true });
    await h.prepare("blocked");
    h.child.stdout.pause();
    const readable = once(h.child.stdout, "readable");
    await h.send(3, "render", render);
    await readable;
    const exited = once(h.child, "exit");
    h.child.stdin.end();
    await exited;
    h.child.stdout.resume();
  });

  it.skipIf(!existsSync(locale))("carries ids through the real processor and resets the same item on each render", async () => {
    const h = launch({ real: true });
    await h.prepare(`<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0">
      <info><title>Test</title><id>urn:test</id><updated>2026-01-01T00:00:00Z</updated></info>
      <citation><layout><text variable="title"/></layout></citation>
      <bibliography><layout><text variable="title"/></layout></bibliography>
    </style>`);
    for (const [id, title] of [[3, "First"], [4, "Revised"]] as const) {
      await h.send(id, "render", { ...render, items: [{ id: "x", type: "book", title }] });
      expect(await h.next()).toEqual({ id, op: "out", body: title });
    }
  });
});
