// A child with individually controlled pipes and process events. The frame reader/writer
// are real. Real launch, permissions and end-of-process checks live in helper-spawn.test.ts.
import { EventEmitter, once } from "node:events";
import { PassThrough } from "node:stream";
import { setImmediate as turn } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pageInputBody, pagePostBody, stripInputBody, STRIP_STRING_LIMIT } from "./helper-frames.mjs";
import { helperSeams, HelperError, startHelper } from "./helper-process.js";
import { HelperBudget, helperUsage, reserveHelperBytes } from "./citation/sandbox-input.js";
import { renderForConsumer, renderInSandbox, shutdownSandbox } from "./citation/sandbox.js";
import { sourceResolver, useResolverForTests } from "./resources.js";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (real) => ({ ...await real<typeof import("node:child_process")>(), spawn }));

function pipe() {
  return Object.assign(new PassThrough(), { ref: vi.fn(), unref: vi.fn() });
}

class Child extends EventEmitter {
  pid: number | undefined = 12345;
  readonly stdin = pipe();
  readonly stdout = pipe();
  readonly stderr = pipe();
  readonly status = pipe();
  readonly stdio = [this.stdin, this.stdout, this.stderr, this.status];
  readonly kill = vi.fn(() => true);
  readonly ref = vi.fn();
  readonly unref = vi.fn();
  input = "";
  constructor() {
    super();
    this.stdin.on("data", (b: Buffer) => { this.input += b.toString(); });
  }
  async launch(hello = HELLO) {
    this.emit("spawn");
    this.status.end();
    this.stdout.write(hello);
    await turn();
  }
  finish() {
    if (this.pid !== undefined) this.emit("exit", 0, null);
    for (const s of this.stdio) s.destroy();
    this.emit("close", 0, null);
  }
}

const HELLO = "1 cite 0 hello none 0\n";
const READY = "1 cite 1 ready none 0\n";
const STYLE = { encoding: "l1" as const, length: 4, chunks: () => [Buffer.from("demo")] };
const JSON_BODY = { encoding: "json" as const, length: 2, chunks: () => [Buffer.from("{}")] };
const RESOURCE_FAILURE = { reason: "resources", memory: false };
let child: Child;

beforeEach(() => {
  useResolverForTests({ ...sourceResolver(), helperHostUrl: () => new URL(import.meta.url) });
  child = new Child();
  spawn.mockReset().mockReturnValue(child);
});
afterEach(() => {
  delete helperSeams.beforeSend;
  vi.unstubAllEnvs();
  child.finish();
  useResolverForTests(undefined);
});

it("maps synchronous spawn and resolver exceptions to a fixed outcome without diagnostics", () => {
  const secret = "fixture-only detail";
  spawn.mockImplementationOnce(() => { throw new Error(secret); });
  const check = () => {
    let failure: unknown;
    try { startHelper(512); } catch (e) { failure = e; }
    expect(failure).toBeInstanceOf(HelperError);
    expect(failure).toMatchObject(RESOURCE_FAILURE);
    expect(String(failure)).not.toContain(secret);
  };
  check();
  useResolverForTests({ ...sourceResolver(), helperHostUrl: () => { throw new Error(secret); } });
  check();
  expect(spawn).toHaveBeenCalledTimes(1);
});

it("handles error then close without exit when spawn gave no PID", async () => {
  child.pid = undefined;
  const h = startHelper(512);
  const call = h.request("style", STYLE);
  child.emit("error", new Error("fixture failure"));
  child.finish();
  await expect(call).rejects.toMatchObject(RESOURCE_FAILURE);
  await h.exited;
  expect(child.kill).not.toHaveBeenCalled();
});

it.each(["status", "hello"])("waits for both launch signals, receiving %s last", async (last) => {
  const h = startHelper(512);
  const call = h.request("style", STYLE);
  child.emit("spawn");
  if (last === "status") child.stdout.write(HELLO);
  else child.status.end();
  await turn();
  if (last === "hello" || process.platform !== "win32") expect(child.input).toBe("");
  if (last === "status") child.status.end();
  else child.stdout.write(HELLO);
  await turn();
  expect(child.input).toBe("1 cite 1 style l1 4\ndemo");
  child.stdout.write(READY);
  expect(await call).toEqual({ id: 1, op: "ready" });
  expect(child.stdin.writable).toBe(true);
  h.kill();
  child.finish();
  await h.exited;
});

it.skipIf(process.platform === "win32").each(["byte", "error", "close"])("drops a pending style on launch status %s", async (fault) => {
  const h = startHelper(512);
  const call = h.request("style", STYLE);
  child.emit("spawn");
  child.stdout.write(HELLO);
  if (fault === "byte") child.status.end("!");
  if (fault === "error") child.status.emit("error", new Error());
  if (fault === "close") child.status.destroy();
  await expect(call).rejects.toMatchObject(RESOURCE_FAILURE);
  expect(child.input).toBe("");
  expect(child.kill).toHaveBeenCalledWith("SIGKILL");
  child.finish();
  await h.exited;
});

it("checks admission again before first send and before each chunk", async () => {
  const h = startHelper(512);
  const allowed = vi.fn().mockReturnValue(false);
  const rejected = expect(h.request("style", STYLE, allowed)).rejects.toMatchObject(RESOURCE_FAILURE);
  await child.launch();
  await rejected;
  expect(allowed).toHaveBeenCalled();
  expect(child.input).toBe("");
  child.finish();
  await h.exited;
  child = new Child();
  spawn.mockReturnValue(child);
  const next = startHelper(512);
  const interrupted = expect(next.request("style", {
    ...STYLE, chunks: () => [Buffer.from("de"), Buffer.from("mo")],
  }, () => !child.input.endsWith("de"))).rejects.toMatchObject(RESOURCE_FAILURE);
  await child.launch();
  await interrupted;
  expect(child.input).toBe("1 cite 1 style l1 4\nde");
  child.finish();
  await next.exited;
});

it("honors the send seam only in test mode and never commits a withheld request", async () => {
  const h = startHelper(512);
  helperSeams.beforeSend = vi.fn(() => false);
  const call = h.request("style", STYLE);
  await child.launch();
  expect(helperSeams.beforeSend).toHaveBeenCalledWith("style", child.pid, STYLE);
  expect(child.input).toBe("");
  h.kill();
  await expect(call).rejects.toMatchObject(RESOURCE_FAILURE);
  child.finish();
  await h.exited;
  child = new Child();
  spawn.mockReturnValue(child);
  vi.stubEnv("NODE_ENV", "production");
  const next = startHelper(512);
  const sent = next.request("style", STYLE);
  await child.launch();
  expect(child.input).toContain("demo");
  child.stdout.write(READY);
  await sent;
  next.kill();
});

it.each([
  ["end-memory", "resources", true], ["end-host", "resources", false],
  ["end-error", "error", false], ["end-exit", "error", false],
] as const)("retains the %s classification through child errors and exit", async (op, reason, memory) => {
  const h = startHelper(512);
  const call = h.request("style", STYLE);
  await child.launch();
  child.stdout.write("1 cite 1 " + op + " none 0\n");
  child.emit("error", new Error());
  child.finish();
  await expect(call).rejects.toMatchObject({ reason, memory });
  await h.exited;
  expect(h.dead).toBe(true);
});

it.each([
  HELLO, "1 cite 1 prepared none 0\n", "1 cite 1 out l1 0\n", "1 cite 0 end-error none 0\n",
  "1 cite 2 ready none 0\n", "1 cite 1 ready none ", "",
])("rejects wrong phase, wrong ID or incomplete response %j", async (frame) => {
  const h = startHelper(512);
  const call = h.request("style", STYLE);
  await child.launch();
  child.stdout.end(frame);
  await expect(call).rejects.toMatchObject(RESOURCE_FAILURE);
  expect(h.dead).toBe(true);
  child.finish();
  await h.exited;
});

it("validates each request ID and keeps a delivered answer if unsolicited bytes follow", async () => {
  const h = startHelper(512);
  const style = h.request("style", STYLE);
  await child.launch();
  child.stdout.write(READY);
  await style;
  const prepare = h.request("prepare", JSON_BODY);
  await turn();
  child.stdout.write("1 cite 2 prepared none 0\n");
  await prepare;
  const render = h.request("render", JSON_BODY);
  await turn();
  expect(child.input).toContain("1 cite 2 prepare json 2\n{}1 cite 3 render json 2\n{}");
  child.stdout.write("1 cite 3 out l1 2\nok1 cite 3 out l1 2\nx2");
  expect(await render).toEqual({ id: 3, op: "out", body: "ok" });
  await turn();
  expect(h.dead).toBe(true);
  child.finish();
  await h.exited;
});

it("invalidates on PID exit but drains a buffered reply and counts the remaining pipes", async () => {
  const h = startHelper(512);
  const call = h.request("style", STYLE);
  await child.launch();
  const completed = vi.fn();
  void h.exited.then(completed);
  child.emit("exit", 0, null);
  expect(h.dead).toBe(true);
  child.stdout.end(READY);
  expect(await call).toEqual({ id: 1, op: "ready" });
  await turn();
  expect(completed).not.toHaveBeenCalled();
  child.finish();
  await h.exited;
  expect(completed).toHaveBeenCalledOnce();
});

it.each(["throws", "returns false", "emits error"])("keeps a PID counted when kill %s", async (mode) => {
  const h = startHelper(512);
  const call = h.request("style", STYLE);
  await child.launch();
  child.kill.mockImplementation(() => {
    if (mode === "throws") throw new Error();
    if (mode === "emits error") child.emit("error", new Error());
    return false;
  });
  const completed = vi.fn();
  void h.exited.then(completed);
  h.kill();
  await expect(call).rejects.toMatchObject(RESOURCE_FAILURE);
  for (const s of child.stdio) s.emit("error", new Error("late"));
  await turn();
  expect(child.kill).toHaveBeenCalledOnce();
  expect(completed).not.toHaveBeenCalled();
  child.finish();
  await h.exited;
  expect(completed).toHaveBeenCalledOnce();
});

it("cancels a stalled write and ignores its late callback and EPIPE", async () => {
  const h = startHelper(512);
  let fail!: (e: Error) => void;
  child.stdin.write = vi.fn((_chunk, cb) => { fail = cb; return false; }) as typeof child.stdin.write;
  const call = h.request("style", STYLE);
  await child.launch();
  h.kill();
  await expect(call).rejects.toMatchObject(RESOURCE_FAILURE);
  child.finish();
  await h.exited;
  fail(new Error("late"));
  child.stdin.emit("error", Object.assign(new Error(), { code: "EPIPE" }));
  expect(child.stdin.listenerCount("drain")).toBe(0);
});

it("restores references for retirement even when no request is waiting", async () => {
  const h = startHelper(512);
  const call = h.request("style", STYLE);
  await child.launch();
  h.unref();
  expect(child.unref).not.toHaveBeenCalled();
  child.stdout.write(READY);
  await call;
  h.unref();
  for (const handle of [child, child.stdin, child.stdout, child.stderr]) {
    expect(handle.unref).toHaveBeenCalledOnce();
    handle.ref.mockClear();
  }
  const inputClosed = once(child.stdin, "close");
  h.kill();
  for (const handle of [child, child.stdin, child.stdout, child.stderr]) expect(handle.ref).toHaveBeenCalled();
  await inputClosed;
  child.finish();
  await h.exited;
});

it("rejects a forged response coalesced with hello, before any style bytes could arrive", async () => {
  const h = startHelper(512);
  const call = h.request("style", STYLE);
  child.emit("spawn");
  child.status.end();
  await turn();
  child.stdout.write(HELLO + READY);
  await expect(call).rejects.toMatchObject(RESOURCE_FAILURE);
  child.finish();
  await h.exited;
});

it("handles a failed spawn without streams when the service runs out of descriptors", async () => {
  child.pid = undefined;
  const bare = Object.assign(new EventEmitter(), { pid: undefined, stdio: undefined });
  spawn.mockReturnValue(bare);
  const h = startHelper(512);
  bare.emit("error", Object.assign(new Error(), { code: "EMFILE" }));
  await expect(h.request("style", STYLE)).rejects.toMatchObject(RESOURCE_FAILURE);
  await expect(h.exited).resolves.toBeUndefined();
});

it("does not revoke a complete reply when a terminal event precedes the last write callback", async () => {
  const h = startHelper(512);
  const send = child.stdin.write.bind(child.stdin);
  let complete!: () => void;
  child.stdin.write = vi.fn((chunk: Buffer, callback) => {
    if (chunk.toString() === "demo") {
      complete = callback;
      return true;
    }
    return send(chunk, callback);
  }) as typeof child.stdin.write;
  const call = h.request("style", STYLE);
  await child.launch();
  child.stdout.write(READY + "1 cite 1 end-exit none 0\n");
  complete();
  await expect(call).resolves.toEqual({ id: 1, op: "ready" });
  expect(h.dead).toBe(true);
  child.finish();
  await h.exited;
});

it.each([READY, "invalid final bytes\n"])("bars immediate reuse when a valid reply is followed by %j", async (extra) => {
  const h = startHelper(512);
  const response = h.request("style", STYLE).then((frame) => ({ frame, dead: h.dead }));
  await child.launch();
  child.stdout.write(READY + extra);
  expect(await response).toEqual({ frame: { id: 1, op: "ready" }, dead: true });
  child.finish();
  await h.exited;
});

async function preparedHelper() {
  const h = startHelper(512);
  const style = h.request("style", STYLE);
  await child.launch();
  child.stdout.write(READY);
  await style;
  const prepare = h.request("prepare", JSON_BODY);
  await turn();
  child.stdout.write("1 cite 2 prepared none 0\n");
  await prepare;
  return h;
}

it.each(["1", "1 cite 4 out l1 2", "incorrect"])("closes admission on a trailing partial header %j", async (extra) => {
  const h = await preparedHelper();
  const first = h.request("render", JSON_BODY);
  await turn();
  child.stdout.write("1 cite 3 out l1 2\nok" + extra);
  expect(await first).toEqual({ id: 3, op: "out", body: "ok" });
  const unavailable = h.dead;
  const second = h.request("render", JSON_BODY).catch((e) => e.reason);
  await turn();
  child.stdout.end(extra === "1" ? " cite 4 out l1 2\nXX" : "\nXX");
  expect(await second).toBe("resources");
  expect(unavailable).toBe(true);
  expect(child.input).not.toContain("1 cite 4 render");
  child.finish();
  await h.exited;
});

it.each(["ready", "end-memory"])("binds a split %s header to the phase when its first byte arrived", async (op) => {
  const h = startHelper(512);
  const call = h.request("style", STYLE).catch((e) => e);
  child.emit("spawn");
  child.status.end();
  await turn();
  child.stdout.write(HELLO + "1");
  await turn(); // enough time to offer the remaining style bytes
  const unavailable = h.dead;
  child.stdout.write(` cite 1 ${op} none 0\n`);
  expect(await call).toMatchObject({ reason: "resources", memory: op === "end-memory" });
  expect(unavailable).toBe(true);
  child.finish();
  await h.exited;
});

function blockLastWrite() {
  const write = child.stdin.write.bind(child.stdin);
  const late = vi.fn<(error?: Error) => void>();
  child.stdin.write = vi.fn((chunk: Buffer, callback) => {
    if (chunk.toString() !== "{}") return write(chunk, callback);
    late.mockImplementation(callback);
    return false;
  }) as typeof child.stdin.write;
  return late;
}

it.each([
  ["exit", "out"], ["exit", "end-memory"], ["close", "out"], ["close", "end-memory"],
  ["late error", "out"], ["late error", "end-memory"],
] as const)("drains buffered stdout after %s with the final write blocked (%s)", async (event, op) => {
  const h = await preparedHelper();
  const late = blockLastWrite();
  const render = h.request("render", JSON_BODY).catch((e) => e);
  await turn();
  expect(late.getMockImplementation()).toBeDefined();
  if (event === "close") child.stdin.destroy();
  else child.emit("exit", 0, null);
  if (event === "late error") late(new Error());
  await turn();
  expect(h.dead).toBe(true);
  child.stdout.write("1 cite 3 ");
  await turn();
  child.stdout.end(op === "out" ? "out l1 2\nok" : "end-memory none 0\n");
  const result = await render;
  if (op === "out") expect(result).toEqual({ id: 3, op, body: "ok" });
  else expect(result).toMatchObject({ reason: "resources", memory: true });
  child.finish();
  await h.exited;
  late(new Error("late"));
  expect(child.stdin.listenerCount("drain")).toBe(0);
});

it.each(["cancel", "error", "callback", "truncated"])("keeps %s definitive during final write cancellation", async (event) => {
  const h = await preparedHelper();
  const late = blockLastWrite();
  const render = h.request("render", JSON_BODY).catch((e) => e);
  await turn();
  if (event === "error") child.stdin.emit("error", new Error());
  if (event === "callback") late(new Error());
  child.emit("exit", 0, null);
  await turn();
  if (event === "cancel") h.kill();
  child.stdout.end(event === "truncated" ? "1 cite 3 out l1 2\nx" : "1 cite 3 end-memory none 0\n");
  expect(await render).toMatchObject(RESOURCE_FAILURE);
  child.finish();
  await h.exited;
});

const STRIP_HELLO = "1 strip 0 hello none 0\n";

it("keeps the complete clean reply ahead of a blocked write, but waits for PID and pipes to free the place", async () => {
  const h = startHelper(512, "strip");
  const late = blockLastWrite();
  const reserve = vi.fn();
  const call = h.request("clean", stripInputBody("{}"), undefined, reserve).catch((e) => e);
  await child.launch(STRIP_HELLO);
  expect(child.input).toBe("1 strip 1 clean l1 2\n");
  expect(late.getMockImplementation()).toBeDefined();
  child.stdout.write("1 strip 1 html u16 4\n");
  expect(reserve).toHaveBeenCalledWith(4, 2);
  child.stdout.write(Buffer.from("文!", "utf16le"));
  const exited = vi.fn();
  void h.exited.then(exited);
  await turn();
  expect(h.dead).toBe(true);
  expect(child.kill).toHaveBeenCalledWith("SIGKILL");
  expect(await call).toEqual({ id: 1, op: "html", body: "文!" });
  await expect(h.request("clean", stripInputBody(""))).rejects.toMatchObject(RESOURCE_FAILURE);
  expect(exited).not.toHaveBeenCalled();
  child.finish();
  await h.exited;
  late(new Error("late"));
  expect(child.stdin.listenerCount("drain")).toBe(0);
});

it.each([["l1", "latin1", "ÿ"], ["u16", "utf16le", "漢"]] as const)(
  "keeps a large %s cleaner reply as bytes only above the string threshold", async (encoding, codec, last) => {
    for (const units of [STRIP_STRING_LIMIT, STRIP_STRING_LIMIT + 1]) {
      child = new Child();
      spawn.mockReturnValue(child);
      const h = startHelper(512, "strip");
      const reserve = vi.fn();
      const call = h.request("clean", stripInputBody("x"), undefined, reserve);
      await child.launch(STRIP_HELLO);
      const text = "x".repeat(units - 1) + last;
      const bytes = Buffer.from(text, codec);
      child.stdout.write(`1 strip 1 html ${encoding} ${bytes.length}\n`);
      child.stdout.write(bytes);
      const { body } = await call;
      expect(reserve).toHaveBeenCalledWith(bytes.length, units);
      expect(typeof body).toBe(units > STRIP_STRING_LIMIT ? "object" : "string");
      expect(body!.length).toBe(units);
      expect(body!.slice(units - 2, units)).toBe("x" + last);
      child.finish();
      await h.exited;
    }
  },
);

it("leaves a citation output above the cleaner's threshold as a string", async () => {
  const h = await preparedHelper();
  const call = h.request("render", JSON_BODY);
  await turn();
  const units = STRIP_STRING_LIMIT + 1;
  child.stdout.write(`1 cite 3 out l1 ${units}\n`);
  child.stdout.write(Buffer.alloc(units, "x"));
  const { body } = await call;
  expect(typeof body).toBe("string");
  expect(body!.length).toBe(units);
  h.kill();
  child.finish();
  await h.exited;
});

it.each(["depth", "elements", "attributes", "attribute-bytes", "unsettled", "failed"])(
  "passes through the bodyless cleaner answer %s exactly once", async (op) => {
    const h = startHelper(512, "strip");
    const reserve = vi.fn();
    const call = h.request("clean", stripInputBody(""), undefined, reserve).catch((e) => e);
    await child.launch(STRIP_HELLO);
    expect(child.input).toBe("1 strip 1 clean l1 0\n");
    child.stdout.write(`1 strip 1 ${op} none 0\n1 strip 1 html l1 1\nx`);
    expect(await call).toEqual({ id: 1, op });
    expect(h.dead).toBe(true);
    expect(reserve).not.toHaveBeenCalled();
    child.finish();
    await h.exited;
  },
);

it.each(["1 strip 1 clean l1 0\n", "1 cite 1 out l1 0\n", "1 strip 1 html l1 50331649\n"])(
  "rejects the wrong cleaner answer %j without reserving", async (frame) => {
    const h = startHelper(512, "strip");
    const reserve = vi.fn();
    const call = h.request("clean", stripInputBody("x"), undefined, reserve).catch((e) => e);
    await child.launch(STRIP_HELLO);
    expect(child.input).toBe("1 strip 1 clean l1 1\nx");
    child.stdout.end(frame);
    expect(await call).toMatchObject(RESOURCE_FAILURE);
    expect(reserve).not.toHaveBeenCalled();
    child.finish();
    await h.exited;
  },
);

it("refuses a forged reply coalesced with hello even with zero input bytes", async () => {
  const h = startHelper(512, "strip");
  const call = h.request("clean", stripInputBody("")).catch((e) => e);
  child.emit("spawn");
  child.status.end();
  await turn();
  child.stdout.write(STRIP_HELLO + "1 strip 1 html l1 2\nok");
  expect(await call).toMatchObject(RESOURCE_FAILURE);
  expect(child.input).toBe("");
  child.finish();
  await h.exited;
});

it("reserves the clean answer before allocating any body bytes", async () => {
  const h = startHelper(512, "strip");
  const reserve = vi.fn(() => { throw new Error(); });
  const call = h.request("clean", stripInputBody("x"), undefined, reserve).catch((e) => e);
  await child.launch(STRIP_HELLO);
  const allocate = vi.spyOn(Buffer, "allocUnsafe");
  try {
    child.stdout.write("1 strip 1 html l1 8193\n");
    expect(reserve).toHaveBeenCalledWith(8193, 8193);
    expect(allocate).not.toHaveBeenCalledWith(8193);
  } finally {
    allocate.mockRestore();
  }
  expect(await call).toMatchObject(RESOURCE_FAILURE);
  child.finish();
  await h.exited;
});

it("rejects a style on a cleaner before sending anything", async () => {
  const h = startHelper(512, "strip");
  const call = h.request("style", STYLE).catch((e) => e);
  await turn();
  expect(h.dead).toBe(true);
  expect(await call).toMatchObject(RESOURCE_FAILURE);
  expect(child.input).toBe("");
  child.finish();
  await h.exited;
});

it("does not send a clean request to a prepared citation helper", async () => {
  const h = await preparedHelper();
  const shouldSend = vi.fn();
  const call = h.request("clean", stripInputBody("x"), shouldSend).catch((e) => e);
  expect(shouldSend).not.toHaveBeenCalled();
  await turn();
  expect(h.dead).toBe(true);
  expect(await call).toMatchObject(RESOURCE_FAILURE);
  expect(child.input).not.toContain("clean");
  child.finish();
  await h.exited;
});

const PAGE_HELLO = "1 page 0 hello none 0\n";
const LOADED = "1 page 1 loaded none 0\n";

async function loadedPage() {
  const h = startHelper(512, "page");
  const start = h.request("start");
  await child.launch(PAGE_HELLO);
  expect(child.input).toBe("1 page 1 start none 0\n");
  child.stdout.write(LOADED);
  expect(await start).toEqual({ id: 1, op: "loaded" });
  expect(h.dead).toBe(false);
  return h;
}

it("launches the page helper with its own worker, roots and heap, and without the code generation flag", async () => {
  const from = (kind: "cite" | "strip" | "page") => {
    startHelper(512, kind);
    return spawn.mock.lastCall![1] as string[];
  };
  const args = from("page");
  const flags = args.filter((a) => a.startsWith("--") && a !== "--helper");
  const worker = fileURLToPath(sourceResolver().pageTextWorkerUrl());
  expect(args.slice(-4)).toEqual([fileURLToPath(import.meta.url), "page", worker, "512"]);
  const roots = sourceResolver().helperReadRoots("page").map((root) => "--allow-fs-read=" + root);
  expect(flags).toEqual(["--permission", ...roots, "--allow-worker", "--disable-warning=SecurityWarning"]);
  for (const kind of ["cite", "strip"] as const) expect(from(kind)).toContain("--disallow-code-generation-from-strings");
});

it("sends the start without a body only once the send is still wanted", async () => {
  const h = startHelper(512, "page");
  helperSeams.beforeSend = vi.fn();
  const allowed = vi.fn(() => false);
  const call = h.request("start", undefined, allowed).catch((e) => e);
  await child.launch(PAGE_HELLO);
  expect(await call).toMatchObject(RESOURCE_FAILURE);
  expect(helperSeams.beforeSend).toHaveBeenCalledWith("start", child.pid, undefined);
  expect(allowed).toHaveBeenCalledOnce();
  expect(child.input).toBe("");
  child.finish();
  await h.exited;
});

it.each([
  ["article", "readability l1 2", "ok"], ["article", "whole-page l1 2", "ok"], ["whole", "whole-page l1 2", "ok"],
  ["article", "null-whole none 0", undefined], ["whole", "null-whole none 0", undefined],
  ["article", "failed none 0", undefined], ["whole", "failed none 0", undefined],
] as const)("answers %s with %s, retires at once and holds the place until exit", async (op, head, body) => {
  const h = await loadedPage();
  const reserve = vi.fn();
  const page = pageInputBody("{}");
  helperSeams.beforeSend = vi.fn();
  const late = blockLastWrite();
  const call = h.request(op, page, undefined, reserve);
  await turn();
  expect(helperSeams.beforeSend).toHaveBeenCalledWith(op, child.pid, page);
  expect(child.input).toBe(`1 page 1 start none 0\n1 page 2 ${op} l1 2\n`);
  child.stdout.write(`1 page 2 ${head}\n${body ?? ""}`);
  const answer = head.split(" ")[0];
  expect(await call).toEqual(body ? { id: 2, op: answer, body } : { id: 2, op: answer });
  expect(reserve.mock.calls).toEqual(body ? [[2, 2]] : []);
  expect(h.dead).toBe(true);
  expect(child.kill).toHaveBeenCalledWith("SIGKILL");
  const exited = vi.fn();
  void h.exited.then(exited);
  await expect(h.request("whole", page)).rejects.toMatchObject(RESOURCE_FAILURE);
  expect(exited).not.toHaveBeenCalled();
  child.finish();
  await h.exited;
  late(new Error("late"));
  expect(child.stdin.listenerCount("drain")).toBe(0);
});

it.each([["social-post u16 2\n", "漢"], ["null-social none 0\n", ""], ["failed none 0\n", ""]])(
  "sends the post before its page and answers %j", async (head, body) => {
    const h = await loadedPage();
    const post = h.request("post", pagePostBody("DA_b-9"));
    await turn();
    child.stdout.write("1 page 2 ready none 0\n");
    expect(await post).toEqual({ id: 2, op: "ready" });
    expect(h.dead).toBe(false);
    const reserve = vi.fn();
    const call = h.request("social", pageInputBody("漢"), undefined, reserve);
    await turn();
    child.stdout.write("1 page 3 " + head);
    child.stdout.write(Buffer.from(body, "utf16le"));
    expect(await call).toEqual({ id: 3, op: head.split(" ")[0], ...(body && { body }) });
    expect(reserve.mock.calls).toEqual(body ? [[2, 1]] : []);
    expect(h.dead).toBe(true);
    expect(child.input).toContain("1 page 1 start none 0\n1 page 2 post l1 6\nDA_b-91 page 3 social u16 2\n");
    child.finish();
    await h.exited;
  },
);

it("waits for the start to be sent before it reports the worker loaded", async () => {
  const h = startHelper(512, "page");
  let sent!: () => void;
  child.stdin.write = vi.fn((_chunk, callback) => { sent = callback; return true; }) as typeof child.stdin.write;
  const done = vi.fn();
  const call = h.request("start").then(done);
  await child.launch(PAGE_HELLO);
  child.stdout.write(LOADED);
  await turn();
  expect(done).not.toHaveBeenCalled();
  expect(h.dead).toBe(false);
  sent();
  await call;
  expect(done).toHaveBeenCalledWith({ id: 1, op: "loaded" });
  h.kill();
  child.finish();
  await h.exited;
});

it("refuses a loaded report coalesced with hello, before the start was sent", async () => {
  const h = startHelper(512, "page");
  const call = h.request("start").catch((e) => e);
  child.emit("spawn");
  child.status.end();
  await turn();
  child.stdout.write(PAGE_HELLO + LOADED);
  expect(await call).toMatchObject(RESOURCE_FAILURE);
  expect(child.input).toBe("");
  child.finish();
  await h.exited;
});

it.each([
  ["article", "social-post l1 1"], ["article", "null-social none 0"], ["article", "ready none 0"], ["article", "loaded none 0"],
  ["whole", "readability l1 1"], ["whole", "social-post l1 1"], ["whole", "null-social none 0"],
  ["social", "whole-page l1 1"], ["social", "null-whole none 0"], ["social", "readability l1 1"],
  ["post", "loaded none 0"], ["post", "null-social none 0"], ["post", "failed none 0"],
  ["article", "readability l1 1000001"], ["article", "whole-page u16 2000002"],
] as const)("rejects the wrong answer to %s (%s) without reserving", async (op, head) => {
  const h = await loadedPage();
  if (op === "social") {
    const post = h.request("post", pagePostBody("a"));
    await turn();
    child.stdout.write("1 page 2 ready none 0\n");
    await post;
  }
  const reserve = vi.fn();
  const call = h.request(op, op === "post" ? pagePostBody("a") : pageInputBody("x"), undefined, reserve).catch((e) => e);
  await turn();
  child.stdout.write(`1 page ${op === "social" ? 3 : 2} ${head}\n`);
  expect(await call).toMatchObject(RESOURCE_FAILURE);
  expect(reserve).not.toHaveBeenCalled();
  child.finish();
  await h.exited;
});

it("rejects a page's answer to the start", async () => {
  const h = startHelper(512, "page");
  const call = h.request("start").catch((e) => e);
  await child.launch(PAGE_HELLO);
  child.stdout.write("1 page 1 failed none 0\n");
  expect(await call).toMatchObject(RESOURCE_FAILURE);
  child.finish();
  await h.exited;
});

it("reserves a page's text before allocating any body bytes", async () => {
  const h = await loadedPage();
  const reserve = vi.fn(() => { throw new Error(); });
  const call = h.request("article", pageInputBody("x"), undefined, reserve).catch((e) => e);
  await turn();
  const allocate = vi.spyOn(Buffer, "allocUnsafe");
  try {
    child.stdout.write("1 page 2 readability u16 8194\n");
    expect(reserve).toHaveBeenCalledWith(8194, 4097);
    expect(allocate).not.toHaveBeenCalledWith(8194);
  } finally {
    allocate.mockRestore();
  }
  expect(await call).toMatchObject(RESOURCE_FAILURE);
  child.finish();
  await h.exited;
});

it("stops sending the page as soon as it is no longer wanted", async () => {
  const h = await loadedPage();
  let wanted = true;
  const write = child.stdin.write.bind(child.stdin);
  child.stdin.write = vi.fn((chunk: Buffer, callback) => {
    if (chunk.toString() === "de") wanted = false;
    return write(chunk, callback);
  }) as typeof child.stdin.write;
  const page = { ...STYLE, chunks: () => [Buffer.from("de"), Buffer.from("mo")] };
  const call = h.request("article", page, () => wanted).catch((e) => e);
  expect(await call).toMatchObject(RESOURCE_FAILURE);
  expect(child.input).toBe("1 page 1 start none 0\n1 page 2 article l1 4\nde");
  expect(child.kill).toHaveBeenCalledWith("SIGKILL");
  child.finish();
  await h.exited;
});

it.each([
  ["article", pageInputBody("x")], ["post", pagePostBody("a")], ["style", STYLE], ["start", STYLE],
] as const)("refuses %s as a page helper's first request", async (op, body) => {
  const h = startHelper(512, "page");
  const call = h.request(op, body).catch((e) => e);
  expect(h.dead).toBe(true);
  expect(await call).toMatchObject(RESOURCE_FAILURE);
  expect(child.input).toBe("");
  child.finish();
  await h.exited;
});

it.each([
  ["start", undefined], ["social", pageInputBody("x")], ["article", undefined], ["prepare", JSON_BODY],
] as const)("refuses %s once the page helper has loaded (%#)", async (op, body) => {
  const h = await loadedPage();
  const sent = child.input;
  const call = h.request(op, body).catch((e) => e);
  expect(h.dead).toBe(true);
  expect(await call).toMatchObject(RESOURCE_FAILURE);
  expect(child.input).toBe(sent);
  child.finish();
  await h.exited;
});

it("takes nothing but the caption's page after a post", async () => {
  const h = await loadedPage();
  const post = h.request("post", pagePostBody("a"));
  await turn();
  child.stdout.write("1 page 2 ready none 0\n");
  await post;
  const call = h.request("whole", pageInputBody("x")).catch((e) => e);
  expect(await call).toMatchObject(RESOURCE_FAILURE);
  expect(child.input).not.toContain("whole");
  child.finish();
  await h.exited;
});

it.each(["start", "article", "post"] as const)("does not take a page helper's %s on a citation or cleaner helper", async (op) => {
  for (const kind of ["cite", "strip"] as const) {
    child = new Child();
    spawn.mockReturnValue(child);
    const h = startHelper(512, kind);
    const call = h.request(op, op === "start" ? undefined : pageInputBody("x")).catch((e) => e);
    expect(h.dead).toBe(true);
    expect(await call).toMatchObject(RESOURCE_FAILURE);
    child.finish();
    await h.exited;
  }
});

it("rejects unknown helper kinds before spawn", () => {
  expect(() => startHelper(512, "unknown" as "strip")).toThrow(HelperError);
  expect(spawn).not.toHaveBeenCalled();
});

const request = { styleXml: "demo", locales: {}, lang: "en", kind: "bibliography", format: "text" } as const;

it("keeps service admission closed across explicit pool shutdown", async () => {
  // Isolate the irreversible service stop from other tests in this file.
  vi.resetModules();
  const processLayer = await import("./helper-process.js");
  const pool = await import("./citation/sandbox.js");
  expect(processLayer.helpersStopped()).toBe(false);
  processLayer.stopHelperAdmissions();
  await pool.shutdownSandbox();
  expect(processLayer.helpersStopped()).toBe(true);
  expect(() => processLayer.startHelper(512)).toThrow(processLayer.HelperError);
  await expect(pool.renderInSandbox({ ...request, items: [] })).rejects.toMatchObject({ reason: "resources" });
  expect(spawn).not.toHaveBeenCalled();
});

async function readyToRender(c: Child) {
  await c.launch();
  c.stdout.write(READY);
  await turn();
  c.stdout.write("1 cite 2 prepared none 0\n");
  await turn();
}

it("reserves competing replies at the valid header before allocating either body", async () => {
  const other = new Child();
  spawn.mockReturnValueOnce(child).mockReturnValueOnce(other);
  const consumer = new HelperBudget();
  const first = renderForConsumer({ ...request, items: [] }, consumer).catch((e) => e.reason);
  const second = renderInSandbox({ ...request, styleXml: "other", items: [] }).catch((e) => e.reason);
  const releases: Array<() => void> = [];
  const n = 65538;
  try {
    await Promise.all([readyToRender(child), readyToRender(other)]);
    // Leave room for the wide answer and one byte less than the second answer.
    const room = 2 * n + 3 * 8193 - 1;
    const remaining = 384 * 1024 * 1024 - helperUsage() - room;
    for (let i = 0; i < remaining; i += 128 * 1024 * 1024) {
      releases.push(reserveHelperBytes(Math.min(128 * 1024 * 1024, remaining - i)));
    }
    const before = helperUsage();
    child.stdout.write(`1 cite 3 out u16 ${n}`);
    expect(helperUsage()).toBe(before);
    const allocate = vi.spyOn(Buffer, "allocUnsafe");
    try {
      child.stdout.write("\n");
      expect(allocate).toHaveBeenCalledWith(n);
      expect(helperUsage()).toBe(before + 2 * n);
      other.stdout.write("1 cite 3 out l1 8193\n");
      await turn();
      expect(allocate).not.toHaveBeenCalledWith(8193);
      expect(other.kill).toHaveBeenCalled();
    } finally {
      allocate.mockRestore();
    }
    expect(await second).toBe("resources");
    const text = "文".repeat(n / 2);
    child.stdout.write(Buffer.from(text, "utf16le"));
    expect(await first).toBe(text);
    other.finish();
    await turn();
    for (const release of releases) release();
    expect(helperUsage()).toBe(n);
  } finally {
    const done = shutdownSandbox();
    for (const release of releases) release();
    consumer.release();
    other.finish();
    child.finish();
    await done;
  }
  expect(helperUsage()).toBe(0);
});

it("keeps a blocked render's reply charge through cancellation and pipe cleanup", async () => {
  const send = child.stdin.write.bind(child.stdin);
  let blocked = false;
  child.stdin.write = vi.fn((chunk: Buffer, cb) => {
    if (chunk.toString().startsWith('{"kind"')) {
      blocked = true;
      return false;
    }
    return send(chunk, cb);
  }) as typeof child.stdin.write;
  const result = renderInSandbox({ ...request, items: [] }).catch((e) => e.reason);
  try {
    await readyToRender(child);
    expect(blocked).toBe(true);
    const active = helperUsage();
    child.stdout.write("1 cite 3 out l1 4\ntext");
    await turn();
    expect(helperUsage()).toBe(active + 12);
    const closing = shutdownSandbox();
    expect(await result).toBe("resources");
    await turn();
    expect(helperUsage()).toBe(active + 12);
    child.finish();
    await closing;
  } finally {
    child.finish();
    await shutdownSandbox();
  }
  expect(helperUsage()).toBe(0);
});
