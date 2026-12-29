import { execFileSync } from "node:child_process";
import { getEventListeners } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HelperBudget, helperUsage, onHelperRelease, wakeHelperWaiters } from "../citation/sandbox-input.js";
import { type Body, type Frame, PAGE_INPUT_UNITS, PAGE_OUTPUT_UNITS } from "../helper-frames.mjs";
import { PAGE_TEXT_READER, ResourceMissingError } from "../resources.js";
import { type PageRequest, PageTextPool, PLACES, WAITING } from "./page-text-pool.js";

// Every test below is written for two places and eight waiting pages. With another number about twenty of them fail,
// most with left-over charges or a time limit that say nothing of the number (FR-1240 (4), tried).
if (PLACES !== 2 || WAITING !== 8) {
  throw new Error(`page-text-pool.test.ts is written for 2 places and 8 waiting pages; the pool has ${PLACES} and ${WAITING}. Adapt its tests with the number.`);
}

const host = vi.hoisted(() => ({ stopped: false, launch: vi.fn<() => Child>() }));
vi.mock("../helper-process.js", () => ({ helpersStopped: () => host.stopped, startHelper: host.launch }));

// Separate an answer from the process's exit, and record what each process was sent.
const children: Child[] = [];
class Child {
  pid: number | undefined = children.push(this);
  exit!: () => void;
  readonly exited = new Promise<void>((resolve) => { this.exit = resolve; });
  readonly kill = vi.fn();
  readonly sent: string[] = [];
  body?: Body;
  allowed!: () => boolean;
  reply!: (frame: Frame) => void;
  fail!: (error: Error) => void;
  request(op: string, body: Body | undefined, allowed: () => boolean) {
    this.sent.push(op);
    this.body = body;
    this.allowed = allowed;
    return new Promise<Frame>((resolve, reject) => {
      this.reply = resolve;
      this.fail = reject;
    });
  }
  async answer(op: string, body?: string) {
    this.reply({ id: this.sent.length, op, ...(body === undefined ? {} : { body }) });
    await tick();
  }
  /** Ends the process, as the supervisor does: any call still open fails first. */
  async end() {
    this.fail(new Error("private"));
    this.exit();
    await tick();
  }
  get text() {
    return Buffer.concat([...this.body!.chunks()]).toString(this.body!.encoding === "u16" ? "utf16le" : "latin1");
  }
}

let consumer: HelperBudget;
let pool: PageTextPool;
/** Settled results, in order. */
let log: string[];
function run(html: string, stop?: AbortSignal, more: Partial<PageRequest> = {}) {
  const call = pool.run({ html, ...more }, consumer, stop);
  void call.then((made) => log.push(`${html.slice(0, 8)}: ${made ? made.method : "none"}`));
  return call;
}
let others: HelperBudget[] = [];
function hold(bytes: number) {
  const other = new HelperBudget();
  others.push(other);
  other.charge(bytes);
  return other;
}
const tick = () => vi.advanceTimersByTimeAsync(0);
const MiB = 1024 * 1024;
const LIMIT = 384 * MiB;
/** What one place reserves besides the page: pipe scratch, then the largest text as wire bytes and as a string. */
const PLACE = MiB + 4 * PAGE_OUTPUT_UNITS;
const none = undefined;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  children.length = 0;
  log = [];
  host.stopped = false;
  host.launch.mockReset().mockImplementation(() => new Child());
  consumer = new HelperBudget();
  pool = new PageTextPool();
});

// Every path has given back its places, its timers and all but its texts.
afterEach(async () => {
  for (const other of others.splice(0)) other.release();
  await tick();
  expect(pool.stats()).toMatchObject({ active: 0, occupied: 0, alive: 0, queued: 0 });
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
  consumer.release();
  expect(helperUsage()).toBe(0);
});

it("sends the page once the helper has loaded, and gives its text before the process has exited", async () => {
  const call = run("<p>漢</p>");
  expect(host.launch).toHaveBeenCalledWith(512, "page");
  expect(children[0]!.sent).toEqual(["start"]);
  expect(children[0]!.body).toBeUndefined();
  await children[0]!.answer("loaded");
  expect(children[0]!.sent).toEqual(["start", "article"]);
  expect(children[0]!.text).toBe("<p>漢</p>");
  await children[0]!.answer("readability", "漢");
  await expect(call).resolves.toEqual({ text: "漢", method: "readability" });
  expect(children[0]!.kill).toHaveBeenCalled();
  expect(pool.stats()).toEqual({ active: 0, occupied: 1, alive: 1, queued: 0, started: 1, peak: 1 });
  expect(helperUsage()).toBe(PLACE + 2 * 8); // The text's share has only changed hands.
  await children[0]!.end();
  expect(helperUsage()).toBe(2);
  expect(children).toHaveLength(1);
});

it.each([
  ["article", "whole-page", "text", { text: "text", method: "whole-page" }],
  ["article", "null-whole", none, none],
  ["social", "social-post", "caption", { text: "caption", method: "social-post" }],
  ["social", "null-social", none, none],
])("takes %s's answer %s as final", async (mode, op, body, made) => {
  const call = run("page", none, mode === "social" ? { postId: "Ab_-1" } : {});
  await children[0]!.answer("loaded");
  if (mode === "social") {
    expect(children[0]!.sent).toEqual(["start", "post"]);
    expect(children[0]!.text).toBe("Ab_-1");
    await children[0]!.answer("ready");
  }
  expect(children[0]!.sent.at(-1)).toBe(mode);
  await children[0]!.answer(op, body);
  await expect(call).resolves.toEqual(made);
  await children[0]!.end();
  expect(children).toHaveLength(1);
});

it.each(["failed", "null-social", "social-post", "readability"])(
  "makes the whole page's text after a first answer of %s without a text, and only once the first process has exited", async (op) => {
    const call = run("page");
    await children[0]!.answer("loaded");
    const held = helperUsage();
    await children[0]!.answer(op);
    expect(children[0]!.kill).toHaveBeenCalled();
    vi.advanceTimersByTime(600_000);
    await tick();
    expect(children).toHaveLength(1);
    expect(log).toEqual([]);
    expect(pool.stats()).toMatchObject({ active: 1, occupied: 1, alive: 1 });
    await children[0]!.end();
    expect(pool.stats()).toEqual({ active: 1, occupied: 1, alive: 1, queued: 0, started: 2, peak: 1 });
    expect(helperUsage()).toBe(held); // One allowance for both.
    await children[1]!.answer("loaded");
    expect(children[1]!.sent).toEqual(["start", "whole"]);
    expect(children[1]!.text).toBe("page");
    await children[1]!.answer("whole-page", "text");
    await expect(call).resolves.toEqual({ text: "text", method: "whole-page" });
    await children[1]!.end();
  });

it.each(["failed", "readability", "null-social"])("ends with no text when the second attempt answers %s", async (op) => {
  const call = run("page");
  await children[0]!.end();
  await children[1]!.answer("loaded");
  await children[1]!.answer(op, op === "readability" ? "text" : none);
  await expect(call).resolves.toBeUndefined();
  expect(pool.stats()).toMatchObject({ active: 0, occupied: 1 });
  await children[1]!.end();
  expect(children).toHaveLength(2);
});

it("never makes a second attempt for a social post, or sends an identity that is none", async () => {
  const failed = run("page", none, { postId: "x" });
  await children[0]!.answer("loaded");
  await children[0]!.answer("ready");
  await children[0]!.answer("whole-page", "comments");
  await expect(failed).resolves.toBeUndefined();
  await children[0]!.end();
  for (const postId of ["", "a b"]) {
    const call = run("page", none, { postId });
    const child = children.at(-1)!;
    await child.answer("loaded");
    await expect(call).resolves.toBeUndefined();
    expect(child.sent).toEqual(["start"]);
    await child.end();
  }
  expect(children).toHaveLength(3);
});

it("counts each attempt's time from before its launch, through loading and sending, and gives the second a fresh limit", async () => {
  host.launch.mockImplementationOnce(() => {
    expect(vi.getTimerCount()).toBe(1);
    return new Child();
  });
  const call = run("page");
  await vi.advanceTimersByTimeAsync(14_999);
  await children[0]!.answer("loaded");
  expect(children[0]!.allowed()).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(children[0]!.allowed()).toBe(false);
  expect(children[0]!.kill).toHaveBeenCalled();
  await children[0]!.answer("readability", "late");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(log).toEqual([]);
  await children[0]!.end();
  await vi.advanceTimersByTimeAsync(9_999);
  expect(children[1]!.allowed()).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  await expect(call).resolves.toBeUndefined();
  expect(pool.stats()).toMatchObject({ active: 0, occupied: 1 });
  await children[1]!.end();
  expect(children).toHaveLength(2);
});

it("reads its limits as each attempt starts", async () => {
  const limits = { heapMb: 64, timeoutMs: 20, wholeTimeoutMs: 1000 };
  pool = new PageTextPool(limits);
  const call = run("page");
  expect(host.launch).toHaveBeenLastCalledWith(64, "page");
  Object.assign(limits, { heapMb: 32, wholeTimeoutMs: 30 });
  await vi.advanceTimersByTimeAsync(20);
  await children[0]!.end();
  expect(host.launch).toHaveBeenLastCalledWith(32, "page");
  await vi.advanceTimersByTimeAsync(30);
  await expect(call).resolves.toBeUndefined();
  await children[1]!.end();
});

it("keeps an answer that comes with the exit", async () => {
  const call = run("page");
  await children[0]!.answer("loaded");
  children[0]!.reply({ id: 2, op: "readability", body: "text" });
  children[0]!.exit();
  await expect(call).resolves.toEqual({ text: "text", method: "readability" });
  await tick();
  expect(children).toHaveLength(1);
});

it("gives no text when the reader is missing or no process can be launched", async () => {
  host.launch.mockImplementation(() => { throw new ResourceMissingError(PAGE_TEXT_READER); });
  await expect(run("missing")).resolves.toBeUndefined();
  expect(host.launch).toHaveBeenCalledTimes(2);
  expect(pool.stats()).toMatchObject({ occupied: 0, started: 0 });
  await expect(run("post", none, { postId: "x" })).resolves.toBeUndefined();
  expect(host.launch).toHaveBeenCalledTimes(3);

  // An asynchronous failure has no PID, but still an end of its own.
  host.launch.mockImplementation(() => Object.assign(new Child(), { pid: undefined }));
  const call = run("no PID");
  children[0]!.fail(new Error());
  await tick();
  expect(pool.stats()).toMatchObject({ active: 1, occupied: 1, alive: 0, started: 0 });
  await children[0]!.end();
  await children[1]!.end();
  await expect(call).resolves.toBeUndefined();
});

it("runs two at once, serves eight waiting pages in order, and gives the next no text", async () => {
  const calls = Array.from({ length: 10 }, (_, i) => run(String(i)));
  expect(pool.stats()).toEqual({ active: 2, occupied: 2, alive: 2, queued: 8, started: 2, peak: 2 });
  await expect(run("overflow")).resolves.toBeUndefined();
  for (let i = 0; i < 10; ++i) {
    const child = children[i]!;
    await child.answer("loaded");
    expect(child.text).toBe(String(i));
    await child.answer("whole-page", String(i));
    await expect(calls[i]).resolves.toMatchObject({ text: String(i) });
    expect(children).toHaveLength(Math.min(i + 2, 10)); // Settled, but the place is held until the exit.
    await child.end();
    expect(pool.stats().occupied).toBe(Math.min(2, 9 - i));
  }
  expect(pool.stats()).toMatchObject({ started: 10, peak: 2 });
});

it("lets a page wait while a settled job's process has yet to exit, though eight already do", async () => {
  const calls = Array.from({ length: 10 }, (_, i) => run(String(i)));
  await children[0]!.answer("loaded");
  await children[0]!.answer("whole-page", "0");
  calls.push(run("10"));
  await expect(run("overflow")).resolves.toBeUndefined();
  expect(pool.stats()).toMatchObject({ active: 1, occupied: 2, queued: 9 });
  await children[0]!.end();
  for (let i = 1; i < 11; ++i) {
    await children[i]!.answer("loaded");
    await children[i]!.answer("whole-page", String(i));
    await expect(calls[i]).resolves.toMatchObject({ text: String(i) });
    await children[i]!.end();
  }
  expect(pool.stats()).toMatchObject({ started: 11, peak: 2 });
});

it("gives a freed place to the oldest waiter, before any later page", async () => {
  const calls = ["a", "b", "c"].map((html) => run(html));
  void children[0]!.exited.then(() => { calls.push(run("late")); });
  await children[0]!.answer("loaded");
  await children[0]!.answer("null-whole");
  await children[0]!.end();
  expect(children).toHaveLength(3);
  await children[2]!.answer("loaded");
  expect(children[2]!.text).toBe("c");
  for (const i of [1, 2, 3]) {
    if (i !== 2) await children[i]!.answer("loaded");
    await children[i]!.answer("null-whole");
    await children[i]!.end();
  }
  await Promise.all(calls);
});

it("gives no text for a page over the limit, or for one already stopped", async () => {
  await expect(run("x".repeat(PAGE_INPUT_UNITS + 1))).resolves.toBeUndefined();
  await expect(run("x", AbortSignal.abort())).resolves.toBeUndefined();
  expect(host.launch).not.toHaveBeenCalled();
});

it.each(["loading", "post", "page"])("ends a job at once while its helper has the %s, keeping the place until its exit", async (phase) => {
  const stop = new AbortController();
  const call = run("page", stop.signal, phase === "post" ? { postId: "x" } : {});
  const next = [run("other"), run("next")];
  if (phase !== "loading") await children[0]!.answer("loaded");
  const held = helperUsage();
  stop.abort();
  // All in the same turn as the stop.
  expect(children[0]!.allowed()).toBe(false);
  expect(children[0]!.kill).toHaveBeenCalled();
  expect(pool.stats()).toMatchObject({ active: 1, occupied: 2, alive: 2, queued: 1 });
  expect(getEventListeners(stop.signal, "abort")).toHaveLength(0);
  expect(helperUsage()).toBe(held);
  await expect(call).resolves.toBeUndefined();
  const { length } = children[0]!.sent;
  await children[0]!.answer(phase === "loading" ? "loaded" : phase === "post" ? "ready" : "readability", "late");
  expect(children[0]!.sent).toHaveLength(length); // Nothing more is sent.
  expect(children).toHaveLength(2);
  await children[0]!.end();
  expect(children).toHaveLength(3); // The next page, not a second attempt.
  for (const child of children.slice(1)) {
    await child.answer("loaded");
    await child.answer("whole-page", "x");
    await child.end();
  }
  await Promise.all(next);
  expect(log).toEqual(["page: none", "other: whole-page", "next: whole-page"]);
});

it("ends the wait between two attempts at once, and never starts the second", async () => {
  const stop = new AbortController();
  const call = run("page", stop.signal);
  await children[0]!.answer("loaded");
  await children[0]!.answer("failed");
  expect(pool.stats()).toMatchObject({ active: 1, occupied: 1 });
  stop.abort();
  expect(pool.stats()).toMatchObject({ active: 0, occupied: 1, alive: 1 });
  expect(getEventListeners(stop.signal, "abort")).toHaveLength(0);
  await expect(call).resolves.toBeUndefined();
  await children[0]!.end();
  expect(children).toHaveLength(1);
});

it("stops the second attempt too", async () => {
  const stop = new AbortController();
  const call = run("page", stop.signal);
  await children[0]!.end();
  await children[1]!.answer("loaded");
  stop.abort();
  expect(children[1]!.kill).toHaveBeenCalled();
  expect(pool.stats()).toMatchObject({ active: 0, occupied: 1 });
  await expect(call).resolves.toBeUndefined();
  await children[1]!.end();
});

it("gives no text when the stop comes between the answer and its delivery", async () => {
  const stop = new AbortController();
  const call = run("page", stop.signal);
  await children[0]!.answer("loaded");
  children[0]!.reply({ id: 2, op: "readability", body: "text" });
  stop.abort();
  await expect(call).resolves.toBeUndefined();
  await children[0]!.end();
  expect(helperUsage()).toBe(0);
});

it("starts none of the pages that one lock stops together, and goes on with the others", async () => {
  const lock = new AbortController();
  const calls = Array.from({ length: 10 }, (_, i) => run(String(i), i % 2 ? none : AbortSignal.any([lock.signal])));
  lock.abort();
  expect(pool.stats()).toMatchObject({ active: 1, occupied: 2, queued: 4 });
  await tick();
  expect(log).toEqual([0, 2, 4, 6, 8].map((i) => `${i}: none`));
  await children[0]!.end();
  for (const [n, i] of [1, 3, 5, 7, 9].entries()) {
    const child = children[n + 1]!;
    await child.answer("loaded");
    expect(child.text).toBe(String(i));
    await child.answer("whole-page", "x");
    await child.end();
    await expect(calls[i]).resolves.toBeDefined();
  }
  expect(children).toHaveLength(6);
});

it("leaves no listener on a signal that never fires", async () => {
  const { signal } = new AbortController();
  const calls = [run("a", signal), run("b", signal, { postId: "x" }), run("c", signal)];
  expect(getEventListeners(signal, "abort")).toHaveLength(3);
  await children[0]!.answer("loaded");
  await children[0]!.answer("readability", "a");
  expect(getEventListeners(signal, "abort")).toHaveLength(2);
  await children[0]!.end();
  await children[1]!.end();
  await children[2]!.end();
  await children[3]!.end();
  await Promise.all(calls);
  expect(getEventListeners(signal, "abort")).toHaveLength(0);
});

it("keeps a page that has no room first in the queue until enough is given back, with its whole time ahead of it", async () => {
  const other = hold(LIMIT - PLACE + 1);
  // Two bytes a unit for a page that nobody counts yet, and nothing for one its caller has counted.
  const calls = [run("四角"), run("charged", none, { charged: true })];
  expect(pool.stats()).toMatchObject({ active: 0, occupied: 0, queued: 2 });
  await vi.advanceTimersByTimeAsync(600_000);
  other.shrink(4);
  await tick();
  expect(pool.stats()).toMatchObject({ active: 0, queued: 2 }); // Not even the second, for which there is room.
  other.shrink(1);
  expect(children).toHaveLength(0); // Whoever gives memory back can first take what it needs next.
  await tick();
  expect(pool.stats()).toMatchObject({ active: 1, queued: 1 });
  expect(helperUsage()).toBe(LIMIT);
  await vi.advanceTimersByTimeAsync(14_999);
  await children[0]!.answer("loaded");
  expect(children[0]!.text).toBe("四角");
  await children[0]!.answer("null-whole");
  await children[0]!.end();
  expect(helperUsage()).toBe(LIMIT - 4);
  await children[1]!.answer("loaded");
  expect(children[1]!.text).toBe("charged");
  await children[1]!.answer("null-whole");
  await children[1]!.end();
  await Promise.all(calls);
});

it("lets ten pages wait for memory, and still gives only the next no text", async () => {
  const other = hold(LIMIT);
  const calls = Array.from({ length: 10 }, (_, i) => run(String(i)));
  await expect(run("overflow")).resolves.toBeUndefined();
  expect(pool.stats()).toMatchObject({ occupied: 0, queued: 10 });
  other.release();
  await tick();
  for (let i = 0; i < 10; ++i) {
    await children[i]!.answer("loaded");
    await children[i]!.answer("whole-page", String(i));
    await expect(calls[i]).resolves.toMatchObject({ text: String(i) });
    await children[i]!.end();
  }
});

it("lets the wait for memory end at once with its job, and goes on with a smaller page", async () => {
  hold(LIMIT - PLACE - 100);
  const stop = new AbortController();
  const calls = [run("x".repeat(51), stop.signal), run("next")];
  expect(pool.stats()).toMatchObject({ occupied: 0, queued: 2 });
  stop.abort();
  expect(pool.stats()).toMatchObject({ occupied: 0, queued: 1 });
  expect(getEventListeners(stop.signal, "abort")).toHaveLength(0);
  await expect(calls[0]).resolves.toBeUndefined();
  await tick();
  expect(pool.stats()).toMatchObject({ occupied: 1, queued: 0 });
  await children[0]!.answer("loaded");
  await children[0]!.answer("null-whole");
  await children[0]!.end();
  await calls[1];
});

it("holds nothing for a page that waits, so other work that waits for the same memory gets it", async () => {
  const other = hold(LIMIT);
  const call = run("x".repeat(1000));
  expect(helperUsage()).toBe(LIMIT);
  let taken: HelperBudget | undefined;
  onHelperRelease(() => { taken = hold(LIMIT - helperUsage()); });
  other.release();
  await tick();
  // The page asked first here. Whatever is left goes to the other.
  expect(taken!.charged).toBe(LIMIT - PLACE - 2000);
  await children[0]!.end();
  await children[1]!.end();
  await expect(call).resolves.toBeUndefined();
});

it("gives the largest text within the place's allowance, however little is left, even to a released consumer", async () => {
  const text = "漢".repeat(PAGE_OUTPUT_UNITS);
  for (const released of [false, true]) {
    if (released) consumer.release();
    const other = hold(LIMIT - helperUsage() - PLACE);
    const call = run("page", none, { charged: true });
    await children.at(-1)!.answer("loaded");
    await children.at(-1)!.answer("readability", text);
    expect((await call)!.text).toBe(text);
    expect(helperUsage()).toBe(LIMIT);
    await children.at(-1)!.end();
    other.release();
    expect(helperUsage()).toBe(released ? 0 : 2 * PAGE_OUTPUT_UNITS);
  }
});

it("holds a place although the process cannot be killed", async () => {
  const stop = new AbortController();
  const calls = [run("a", stop.signal), run("b"), run("c")];
  children[0]!.kill.mockImplementation(() => { throw new Error(); });
  stop.abort();
  await expect(calls[0]).resolves.toBeUndefined();
  await vi.advanceTimersByTimeAsync(1000);
  expect(children).toHaveLength(2);
  await children[0]!.end();
  expect(children).toHaveLength(3);
  for (const i of [1, 2, 3, 4]) await children[i]!.end();
  await Promise.all(calls);
});

it("ends everything when the service stops helper work, without a second attempt", async () => {
  const calls = [run("a"), run("b"), run("c")];
  await children[0]!.answer("loaded");
  host.stopped = true;
  expect(children[0]!.allowed()).toBe(false);
  await expect(run("late")).resolves.toBeUndefined();
  await children[0]!.end();
  await expect(calls[0]).resolves.toBeUndefined();
  await expect(calls[2]).resolves.toBeUndefined();
  await children[1]!.end();
  expect(children).toHaveLength(2);

  host.stopped = false;
  hold(LIMIT);
  const waiting = run("no room");
  host.stopped = true;
  wakeHelperWaiters(); // As stopHelperAdmissions does.
  await expect(waiting).resolves.toBeUndefined();
});

it("lets go of the page as its job settles, though the process has yet to exit", () => {
  // Collect outside Vitest. The stub drops its call when killed or answered, as the real supervisor does.
  const stub = `
    export const helpersStopped = () => false;
    export function startHelper() {
      const { promise: exited, resolve: exit } = Promise.withResolvers();
      let call;
      const child = { pid: 1, exited, exit, kill() { call = undefined; },
        async reply(op, body) { const { resolve } = call; call = undefined; resolve({ id: 1, op, body }); await new Promise(setImmediate); },
        request(op, body) { return new Promise(resolve => { call = { body, resolve }; }); } };
      globalThis.children.push(child);
      return child;
    }
  `;
  const result = execFileSync(process.execPath, ["--expose-gc", "--import", "tsx", "--input-type=module", "-e", `
    import { registerHooks } from "node:module";
    import { HelperBudget, helperUsage } from ${JSON.stringify(new URL("../citation/sandbox-input.ts", import.meta.url).href)};
    registerHooks({ resolve(specifier, context, next) {
      if (specifier !== "../helper-process.js") return next(specifier, context);
      return { shortCircuit: true, url: ${JSON.stringify("data:text/javascript," + encodeURIComponent(stub))} };
    } });
    const { PageTextPool } = await import(${JSON.stringify(new URL("./page-text-pool.ts", import.meta.url).href)});
    const children = globalThis.children = [];
    const pool = new PageTextPool();
    const consumer = new HelperBudget();
    const size = 3 * 1024 * 1024;
    const stops = [0, 1, 2].map(() => new AbortController());
    const heap = async () => { await new Promise(setImmediate); global.gc(); return process.memoryUsage().heapUsed; };
    const start = await heap();
    const held = async () => Math.round((await heap() - start) / size);
    // On the V8 heap, and held by nothing but the pool. The promises are dropped too.
    for (const { signal } of stops) void pool.run({ html: JSON.parse(JSON.stringify("x".repeat(size))) }, consumer, signal);
    const samples = [await held()];
    await children[0].reply("loaded");
    await children[1].reply("loaded");
    await children[0].reply("null-whole");
    samples.push(await held());
    stops[1].abort();
    stops[2].abort(); // Still in the queue.
    samples.push(await held(), pool.stats().alive);
    children[0].exit();
    children[1].exit();
    await heap();
    console.log(JSON.stringify([...samples, helperUsage()]));
  `], { encoding: "utf8" });
  expect(JSON.parse(result)).toEqual([3, 2, 0, 2, 0]);
});
