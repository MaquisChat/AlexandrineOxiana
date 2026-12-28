import { execFileSync } from "node:child_process";
import { getEventListeners } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HelperBudget, helperUsage, wakeHelperWaiters } from "../citation/sandbox-input.js";
import {
  type Body, type BoundedStripFrame, STRIP_OUTPUT_LIMIT, STRIP_SLICE_LIMIT, STRIP_STRING_LIMIT, stripOutputBody,
} from "../helper-frames.mjs";
import { HTML_CLEANER, ResourceMissingError } from "../resources.js";
import { PLACES, StripPool, TIMEOUT_MS, WAITING } from "./strip-pool.js";

// Every test below is written for two places and eight waiting pages: its counts of processes, of pages in the
// queue and of bytes. With another number the first tests fail and leave charges behind, and a later one, which runs
// a script outside the test tool, then never ends, so that nothing at all is shown (FR-991).
if (PLACES !== 2 || WAITING !== 8) {
  throw new Error(`strip-pool.test.ts is written for 2 places and 8 waiting pages; the pool has ${PLACES} and ${WAITING}. Adapt its tests with the number.`);
}

const host = vi.hoisted(() => ({ stopped: false, launch: vi.fn<() => Child>(), available: undefined as number | undefined }));
vi.mock("node:v8", async (orig) => {
  const real = await orig<typeof import("node:v8")>();
  return {
    ...real,
    getHeapStatistics: () => ({ ...real.getHeapStatistics(), ...(host.available === undefined ? {} : { total_available_size: host.available }) }),
  };
});
vi.mock("../helper-process.js", () => ({ helpersStopped: () => host.stopped, startHelper: host.launch }));

// Separate accepting a complete frame from reaping the process and draining pending writes.
const children: Child[] = [];
class Child {
  pid: number | undefined = children.push(this);
  exit!: () => void;
  readonly exited = new Promise<void>((resolve) => { this.exit = resolve; });
  readonly kill = vi.fn();
  body!: Body;
  allowed!: () => boolean;
  reserve!: (bytes: number, units: number) => void;
  reply!: (frame: BoundedStripFrame) => void;
  fail!: (error: Error) => void;
  request(op: string, body: Body, allowed: () => boolean, reserve: Child["reserve"]) {
    expect(op).toBe("clean");
    this.body = body;
    this.allowed = allowed;
    this.reserve = reserve;
    return new Promise<BoundedStripFrame>((resolve, reject) => {
      this.reply = resolve;
      this.fail = reject;
    });
  }
  answer(body = "") {
    this.reserve(stripOutputBody(body).length, body.length);
    this.reply({ id: 1, op: "html", body });
  }
}

let consumer: HelperBudget;
let pool: StripPool;
const run = (html: string, stop?: AbortSignal) => pool.run(html, consumer, stop);
/** A charge of other work, given back after the test at the latest. */
let others: HelperBudget[] = [];
function hold(bytes: number) {
  const other = new HelperBudget();
  others.push(other);
  other.charge(bytes);
  return other;
}
const tick = () => vi.advanceTimersByTimeAsync(0);
const MiB = 1024 * 1024;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  children.length = 0;
  host.stopped = false;
  host.available = undefined;
  host.launch.mockReset().mockImplementation(() => new Child());
  consumer = new HelperBudget();
  pool = new StripPool();
});

afterEach(() => {
  vi.useRealTimers();
  consumer.release();
  for (const other of others.splice(0)) other.release();
  expect(helperUsage()).toBe(0);
});

it("hands a retiring slot directly to the oldest waiter, even with a reentrant arrival", async () => {
  const calls = Array.from({ length: 10 }, (_, i) => run(String(i)));
  expect(pool.stats()).toEqual({ active: 2, alive: 2, peak: 2, queued: 8, started: 2 });
  await expect(run("overflow")).rejects.toMatchObject({ reason: "busy" });
  children[0]!.answer("0");
  await calls[0];
  expect(pool.stats()).toMatchObject({ active: 2, alive: 2, queued: 8 });
  let arrival!: Promise<BoundedStripFrame>;
  // A wake-then-increment implementation lets this callback take the waiter's place.
  void children[0]!.exited.then(() => { arrival = run("a"); });
  children[0]!.exit();
  await tick();
  expect(pool.stats()).toEqual({ active: 2, alive: 2, peak: 2, queued: 8, started: 3 });
  calls.push(arrival);
  for (let i = 1; i < calls.length; ++i) {
    const child = children[i]!;
    const label = i.toString(16);
    expect(Buffer.concat([...child.body.chunks()]).toString()).toBe(label);
    child.answer(label);
    child.exit();
    await expect(calls[i]).resolves.toEqual({ id: 1, op: "html", body: label });
    await tick();
  }
  expect(pool.stats()).toEqual({ active: 0, alive: 0, peak: 2, queued: 0, started: 11 });
  expect(helperUsage()).toBe(11);
});

it("drops the backing strings of short active and queued slices before yielding", () => {
  // Collect outside Vitest. The stub resolves on a microtask, so both slots
  // stay occupied until after the synchronous heap measurements.
  const stub = `
    export const helpersStopped = () => false;
    export function startHelper() {
      const { promise, resolve } = Promise.withResolvers();
      return { pid: 1, exited: promise, kill: resolve,
        async request() { return { id: 1, op: "depth" }; } };
    }
  `;
  const result = execFileSync(process.execPath, ["--expose-gc", "--import", "tsx", "--input-type=module", "-e", `
    import { registerHooks } from "node:module";
    import { HelperBudget, helperUsage } from ${JSON.stringify(new URL("../citation/sandbox-input.ts", import.meta.url).href)};
    registerHooks({ resolve(specifier, context, next) {
      if (specifier !== "../helper-process.js") return next(specifier, context);
      return { shortCircuit: true, url: ${JSON.stringify("data:text/javascript," + encodeURIComponent(stub))} };
    } });
    const { StripPool } = await import(${JSON.stringify(new URL("./strip-pool.ts", import.meta.url).href)});
    const pool = new StripPool();
    const consumer = new HelperBudget();
    const heap = () => { global.gc(); return process.memoryUsage().heapUsed; };
    const { signal } = new AbortController(); // As every capture passes one.
    const submit = c => pool.run(c.repeat(8 * 1024 * 1024).slice(1, 49), consumer, signal);
    const start = heap();
    const calls = [submit("a"), pool.run("b", consumer)];
    const active = heap();
    const initial = helperUsage();
    calls.push(submit("c"));
    const queued = heap();
    const charge = helperUsage() - initial;
    const stats = pool.stats();
    await Promise.all(calls);
    await new Promise(setImmediate);
    console.log(JSON.stringify({ stats, active: active - start, queued: queued - active, charge,
      retired: heap() - start, remaining: helperUsage() }));
  `], { encoding: "utf8" });
  const sample = JSON.parse(result);
  expect(sample.stats).toMatchObject({ active: 2, alive: 2, queued: 1 });
  expect.soft(sample.active).toBeLessThan(2 * MiB);
  expect.soft(sample.charge).toBeLessThan(65536);
  expect.soft(sample.queued).toBeLessThan(sample.charge + 2 * MiB);
  expect(sample.retired).toBeLessThan(2 * MiB);
  expect(sample.remaining).toBe(0);
});

it("copies an input of up to 1 Mi units outside the V8 heap, and sends a longer one from the caller's own string", () => {
  // Collect outside Vitest, with both places taken so that every sample waits in the queue.
  const stub = `
    export const helpersStopped = () => false;
    export function startHelper() {
      const { promise, resolve } = Promise.withResolvers();
      return { pid: 1, exited: promise, kill: resolve, request: () => new Promise(done => setTimeout(done, 1, { id: 1, op: "depth" })) };
    }
  `;
  const result = execFileSync(process.execPath, ["--expose-gc", "--import", "tsx", "--input-type=module", "-e", `
    import { registerHooks } from "node:module";
    import { HelperBudget, helperUsage } from ${JSON.stringify(new URL("../citation/sandbox-input.ts", import.meta.url).href)};
    registerHooks({ resolve(specifier, context, next) {
      if (specifier !== "../helper-process.js") return next(specifier, context);
      return { shortCircuit: true, url: ${JSON.stringify("data:text/javascript," + encodeURIComponent(stub))} };
    } });
    const { StripPool } = await import(${JSON.stringify(new URL("./strip-pool.ts", import.meta.url).href)});
    const pool = new StripPool();
    const consumer = new HelperBudget();
    const memory = () => { global.gc(); const { heapUsed, arrayBuffers } = process.memoryUsage(); return { heapUsed, arrayBuffers }; };
    // All in one turn, before any answer.
    for (const page of ["a", "b"]) void pool.run(page, consumer);
    const limit = 1024 * 1024;
    // On the V8 heap, as a capture's are. The caller keeps these and, for the slice below, nothing at all.
    const whole = [limit, limit + 1].map(n => JSON.parse(JSON.stringify("漢".repeat(n))));
    const samples = [];
    for (const submit of [
      () => void pool.run(whole[0], consumer),
      () => void pool.run(whole[1], consumer),
      () => void pool.run("c".repeat(16 * limit).slice(1, limit + 1), consumer),
    ]) {
      const before = memory();
      const charged = helperUsage();
      submit();
      const after = memory();
      samples.push({ grown: after.heapUsed - before.heapUsed, outside: after.arrayBuffers - before.arrayBuffers, charge: helperUsage() - charged });
    }
    console.log(JSON.stringify(samples));
  `], { encoding: "utf8" });
  const [copied, own, slice] = JSON.parse(result) as { grown: number; outside: number; charge: number }[];
  // The 16 MiB string behind the slice is gone. Only the copy stays, at one byte a unit where its text allows that.
  for (const { grown } of [copied!, own!, slice!]) expect.soft(grown).toBeLessThan(0.5 * MiB);
  expect.soft(copied!.outside).toBeGreaterThan(1.9 * MiB);
  expect.soft(copied!.outside).toBeLessThan(2.1 * MiB);
  expect.soft(slice!.outside).toBeGreaterThan(0.9 * MiB);
  expect.soft(slice!.outside).toBeLessThan(1.1 * MiB);
  expect.soft(own!.outside).toBeLessThan(0.1 * MiB);
  expect.soft(own!.charge).toBe(4096 + 2 * MiB + 2);
  for (const { charge } of [copied!, slice!]) expect.soft(charge).toBe(4096 + 2 * MiB);
});

it("lets go of an input when it is refused, and otherwise once its process has exited", () => {
  // Collect outside Vitest. Nothing but the pool holds the 16 MiB inputs, so the heap counts them.
  const stub = `
    export const helpersStopped = () => !!globalThis.stopped;
    export function startHelper() {
      const { promise: exited, resolve: exit } = Promise.withResolvers();
      const child = { pid: 1, exited, exit, kill() {}, request(op, body, allowed, reserve) {
        child.body = body;
        const { promise, resolve, reject } = Promise.withResolvers();
        Object.assign(child, { reserve, fail: reject, answer: resolve });
        return promise;
      } };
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
    const { StripPool } = await import(${JSON.stringify(new URL("./strip-pool.ts", import.meta.url).href)});
    const children = globalThis.children = [];
    const limits = { timeoutMs: 50 };
    const pool = new StripPool(limits);
    const consumer = new HelperBudget();
    const size = 16 * 1024 * 1024;
    const log = [];
    const input = c => JSON.parse(JSON.stringify((c + "漢").repeat(size / 4))); // On the V8 heap.
    const submit = c => pool.run(input(c), consumer).then(frame => log.push(c + " " + frame.op), e => log.push(c + " " + e.reason));
    // Like the real supervisor, a dead child fails and drops its call. Only the pool could still keep its input.
    const exit = child => {
      child.fail(new Error());
      child.exit();
      child.body = child.reserve = child.fail = child.answer = undefined;
    };
    const held = async () => {
      await new Promise(setImmediate);
      global.gc();
      return Math.round((process.memoryUsage().heapUsed - start) / size);
    };
    global.gc();
    const start = process.memoryUsage().heapUsed;
    const samples = [];
    const sample = async (step, inputs) => samples.push([step, inputs ?? await held(), log.splice(0).join(", ")]);
    const first = [submit("a"), submit("b")];
    limits.timeoutMs = 600_000;
    for (const c of "cdefghij") void submit(c);
    await submit("k");
    const full = await held();
    const charge = helperUsage();
    await Promise.all(first); // Even if they ran out of time above.
    await sample("queue full", full);
    await submit("a");
    await sample("timed out, still running");
    const kept = helperUsage() === charge;
    exit(children[0]);
    exit(children[1]);
    await sample("exited");
    children[2].answer({ id: 1, op: "depth" });
    await sample("answered, still running");
    for (let i = 2; i < 10; i++) {
      exit(children[i]);
      await new Promise(setImmediate); // The next page starts.
    }
    await sample("queue ended");
    for (const c of "lmn") void submit(c);
    const other = new HelperBudget();
    other.grow(384 * 1024 * 1024 - helperUsage());
    children[10].reserve(48 * 1024 * 1024);
    children[10].answer({ id: 1, op: "html", body: "" }); // Its caller now has the memory the next page needs.
    await new Promise(setImmediate);
    exit(children[10]);
    await sample("no memory for the next");
    exit(children[11]); // Gives back what the waiting page needs.
    await sample("memory given back");
    other.release();
    consumer.release();
    for (const c of "xyz") void submit(c);
    globalThis.stopped = true;
    exit(children[12]);
    exit(children[13]);
    await sample("shut down");
    console.log(JSON.stringify({ samples, kept, remaining: helperUsage() }));
  `], { encoding: "utf8" });
  expect(JSON.parse(result)).toEqual({
    samples: [
      ["queue full", 10, "k busy, a timeout, b timeout"],
      ["timed out, still running", 10, "a recent"],
      ["exited", 8, ""],
      ["answered, still running", 8, "c depth"],
      ["queue ended", 0, "d failed, e failed, f failed, g failed, h failed, i failed, j failed"],
      ["no memory for the next", 2, "l html"],
      ["memory given back", 1, "m failed"],
      ["shut down", 0, "n failed, y failed, z failed, x failed"],
    ],
    kept: true, remaining: 0,
  });
});

it("frees a settled reply before the helper exits, and the input once it has", () => {
  // Collect outside Vitest. Like the real supervisor, the stub drops its call when it answers.
  const stub = `
    export const helpersStopped = () => false;
    export function startHelper() {
      const { promise: exited, resolve: exit } = Promise.withResolvers();
      const child = { pid: 1, exited, exit, kill() {},
        request(op, body, allowed, reserve) {
          child.input = new WeakRef(body);
          const { promise, resolve } = Promise.withResolvers();
          child.answer = bytes => {
            child.answer = undefined;
            reserve(bytes.length, bytes.length);
            child.reply = new WeakRef(bytes);
            resolve({ id: 1, op: "html", body: { length: bytes.length, slice: () => bytes.toString("latin1", 0, 1) } });
          };
          return promise;
        } };
      return globalThis.child = child;
    }
  `;
  const result = execFileSync(process.execPath, ["--expose-gc", "--import", "tsx", "--input-type=module", "-e", `
    import { registerHooks } from "node:module";
    import { HelperBudget, helperUsage } from ${JSON.stringify(new URL("../citation/sandbox-input.ts", import.meta.url).href)};
    registerHooks({ resolve(specifier, context, next) {
      if (specifier !== "../helper-process.js") return next(specifier, context);
      return { shortCircuit: true, url: ${JSON.stringify("data:text/javascript," + encodeURIComponent(stub))} };
    } });
    const { StripPool } = await import(${JSON.stringify(new URL("./strip-pool.ts", import.meta.url).href)});
    const pool = new StripPool();
    const size = 32 * 1024 * 1024;
    const collected = async ref => {
      await new Promise(setImmediate);
      global.gc();
      return ref.deref() === undefined;
    };
    // The frame and the caller's promise go out of scope with this call.
    async function settle(consumer) {
      const call = pool.run("input", consumer);
      globalThis.child.answer(Buffer.alloc(size, "x"));
      try {
        return (await call).body.slice(0, 1);
      } catch (error) {
        return error.reason;
      }
    }
    const samples = [];
    for (const refuse of [false, true]) {
      const consumer = new HelperBudget();
      if (refuse) consumer.release(); // The transfer fails, so the call is rejected after a reply.
      const outcome = await settle(consumer);
      const delivered = helperUsage();
      consumer.release();
      const released = delivered - helperUsage();
      const reply = await collected(globalThis.child.reply);
      const { alive } = pool.stats();
      globalThis.child.exit();
      samples.push({ outcome, released, reply, alive,
        input: await collected(globalThis.child.input), remaining: helperUsage() });
    }
    console.log(JSON.stringify(samples));
  `], { encoding: "utf8" });
  expect(JSON.parse(result)).toEqual([
    { outcome: "x", released: 32 * MiB + 2 * STRIP_SLICE_LIMIT, reply: true, alive: 1, input: true, remaining: 0 },
    { outcome: "failed", released: 0, reply: true, alive: 1, input: true, remaining: 0 },
  ]);
});

it("reserves bounded scratch while reading queued input", async () => {
  const calls = [run(""), run("x")];
  const allocate = Buffer.allocUnsafe;
  const observed: { size: number; charge: number }[] = [];
  const spy = vi.spyOn(Buffer, "allocUnsafe").mockImplementation((size) => {
    observed.push({ size, charge: helperUsage() });
    return allocate(size);
  });
  try {
    calls.push(run("漢".repeat(100_000)));
  } finally {
    spy.mockRestore();
  }
  const queued = helperUsage();
  for (let i = 0; i < calls.length; i++) {
    children[i]!.answer();
    children[i]!.exit();
    await tick();
  }
  await Promise.all(calls);
  expect(observed).toEqual([{ size: 65536, charge: queued + 65536 }]);
});

it("preserves split pairs and distinguishes lone surrogates in the wire body and timeout key", async () => {
  const html = "x".repeat(32767) + "🌳\ud800x\udfff";
  const first = run(html);
  expect(Buffer.concat([...children[0]!.body.chunks()]).toString("utf16le")).toBe(html);
  vi.advanceTimersByTime(20_000);
  await expect(first).rejects.toMatchObject({ reason: "timeout" });
  children[0]!.exit();
  await expect(run(html)).rejects.toMatchObject({ reason: "recent" });
  const distinct = run(html.replace("\ud800", "\ud801"));
  children[1]!.answer();
  children[1]!.exit();
  await distinct;
});

it("reserves ten wide inputs and two maximum replies before dispatch and transfers only retained bytes", async () => {
  const wide = "漢".repeat(5 * MiB);
  const calls = Array.from({ length: 10 }, () => run(wide));
  // Each input: entry and the caller's own string at two bytes a unit, with no second copy.
  const inputs = 10 * (4096 + 10 * MiB);
  // Each place: pipe scratch, one maximum wide slice and the largest wire buffer.
  const places = 2 * (MiB + 2 * STRIP_SLICE_LIMIT + STRIP_OUTPUT_LIMIT);
  expect(helperUsage()).toBe(inputs + places);
  expect(helperUsage()).toBe(209_756_160);
  expect(host.launch).toHaveBeenCalledWith(512, "strip");
  const held = helperUsage();
  children[0]!.answer("é");
  children[1]!.answer("漢");
  await Promise.all(calls.slice(0, 2));
  expect(helperUsage()).toBe(held);
  for (let i = 0; i < calls.length; ++i) {
    if (i >= 2) children[i]!.reply({ id: 1, op: "depth" });
    children[i]!.exit();
    await tick();
  }
  expect((await Promise.all(calls)).slice(2)).toEqual(Array(8).fill({ id: 1, op: "depth" }));
  expect(helperUsage()).toBe(3);
});

it("charges the consumer for the wire buffer of a bounded reply and one slice until it is released", async () => {
  const call = run("x");
  const held = helperUsage();
  const body = { length: STRIP_OUTPUT_LIMIT, slice: () => "" };
  children[0]!.reserve(STRIP_OUTPUT_LIMIT, STRIP_OUTPUT_LIMIT);
  children[0]!.reply({ id: 1, op: "html", body });
  expect((await call).body).toBe(body);
  expect(helperUsage()).toBe(held);
  children[0]!.exit();
  await tick();
  // The place's allowance for one slice goes with the bytes, as only the caller reads slices now.
  expect(helperUsage()).toBe(STRIP_OUTPUT_LIMIT + 2 * STRIP_SLICE_LIMIT);
});

it("covers the buffer and string of the largest decoded reply within one place", async () => {
  const call = run("");
  // At the threshold the wire buffer and its decoded string briefly coexist.
  expect(helperUsage()).toBeGreaterThanOrEqual(2 * 2 * STRIP_STRING_LIMIT + MiB + 2 * STRIP_SLICE_LIMIT);
  children[0]!.reserve(2 * STRIP_STRING_LIMIT, STRIP_STRING_LIMIT);
  children[0]!.reply({ id: 1, op: "html", body: "x" });
  await call;
  children[0]!.exit();
  await tick();
  expect(helperUsage()).toBe(2 * STRIP_STRING_LIMIT);
});

it("allows a wide direct import above both 5 Mi units and 10 MiB wire bytes", async () => {
  const call = run(" ".repeat(10 * MiB) + "漢");
  expect(children[0]!.body).toMatchObject({ length: 20 * MiB + 2, encoding: "u16" });
  children[0]!.answer();
  children[0]!.exit();
  await call;
});

/** What one place reserves: pipe scratch, one slice and the largest wire buffer. */
const PLACE = MiB + 2 * STRIP_SLICE_LIMIT + STRIP_OUTPUT_LIMIT;
const SMALL = 4096 + 2; // The charge of a one-unit page in the queue.

it.each([0, 128 * MiB])("starts a page at once however little V8 heap is free: %i bytes, with other work's charge held", async (available) => {
  // The page costs that heap a few MiB at most. Heap that comes free again wakes no waiter, so none may wait for it.
  hold(1);
  host.available = available;
  for (const html of ["x", "x".repeat(MiB), "漢".repeat(5 * MiB)]) {
    const call = run(html);
    expect(pool.stats()).toMatchObject({ active: 1, queued: 0 });
    children.at(-1)!.answer("kept");
    children.at(-1)!.exit();
    expect(await call).toMatchObject({ body: "kept" });
    await tick();
  }
  expect(helperUsage()).toBe(1 + 12);
});

it("keeps a page whose memory does not fit first in the queue until other work gives enough back", async () => {
  const calls = Array.from({ length: 5 }, (_, i) => run(String(i)));
  const other = hold(384 * MiB - helperUsage());
  await expect(run("late")).rejects.toMatchObject({ reason: "busy" }); // An input is charged before it may wait.
  children[0]!.answer("x".repeat(8192)); // Its caller keeps part of what page 2 needs.
  children[0]!.exit();
  await calls[0];
  await tick();
  expect(pool.stats()).toEqual({ active: 1, alive: 1, peak: 2, queued: 3, started: 2 });
  other.shrink(8192 - SMALL - 1);
  await tick();
  expect(pool.stats()).toMatchObject({ active: 1, queued: 3 });
  other.shrink(1);
  expect(children).toHaveLength(2); // Whoever gives memory back can first take what it needs next, as a citation does.
  other.grow(1);
  await tick();
  expect(children).toHaveLength(2);
  other.shrink(1);
  await tick();
  expect(pool.stats()).toMatchObject({ active: 2, queued: 2 });
  for (let i = 1; i < 5; i++) {
    expect(Buffer.concat([...children[i]!.body.chunks()]).toString()).toBe(String(i));
    children[i]!.answer(String(i));
    children[i]!.exit();
    await expect(calls[i]).resolves.toMatchObject({ body: String(i) });
    await tick();
  }
  expect(vi.getTimerCount()).toBe(0);
});

it("lets ten pages wait for memory on an idle pool, with their whole time still ahead of them", async () => {
  const other = hold(384 * MiB - PLACE);
  const calls = Array.from({ length: 10 }, (_, i) => run(String(i)));
  expect(pool.stats()).toEqual({ active: 0, alive: 0, peak: 0, queued: 10, started: 0 });
  await expect(run("overflow")).rejects.toMatchObject({ reason: "busy" });
  vi.advanceTimersByTime(600_000);
  expect(pool.stats()).toMatchObject({ active: 0, queued: 10 });
  other.release();
  await tick();
  expect(pool.stats()).toMatchObject({ active: 2, queued: 8 });
  vi.advanceTimersByTime(19_999);
  for (let i = 0; i < 10; i++) {
    children[i]!.answer(String(i));
    children[i]!.exit();
    await expect(calls[i]).resolves.toMatchObject({ body: String(i) });
    await tick();
  }
});

it("refuses a waiting page once nothing is left that could give memory back, and goes on with the next", async () => {
  // Far larger pages than any capture's. Ten of those (R1150) leave room for both places.
  const html = "x".repeat(18 * MiB);
  const other = hold(344 * MiB);
  const calls = Array.from({ length: 10 }, (_, i) => {
    if (i) other.shrink(36 * MiB);
    return run(html);
  });
  await tick();
  expect(pool.stats()).toMatchObject({ active: 0, queued: 10 });
  other.release();
  // The pages behind it cannot give anything back before their own turn, so they do not keep it waiting.
  await expect(calls[0]).rejects.toMatchObject({ reason: "busy" });
  expect(pool.stats()).toMatchObject({ active: 1, queued: 8 });
  for (let i = 1; i < 10; i++) {
    children[i - 1]!.answer();
    children[i - 1]!.exit();
    await calls[i];
    await tick();
  }
  expect(pool.stats()).toMatchObject({ active: 0, queued: 0, started: 9 });
});

it("ends a page when its capture ends: a waiting one leaves the queue, a running one's process is ended (FR-987)", async () => {
  const stops = Array.from({ length: 5 }, () => new AbortController());
  const calls = stops.map(({ signal }, i) => run(String(i), signal));
  const reason = new Error("stopped");
  const held = helperUsage();
  stops[3]!.abort(reason); // Neither the first nor the last of those waiting.
  await expect(calls[3]).rejects.toBe(reason);
  expect(pool.stats()).toMatchObject({ active: 2, queued: 2 });
  expect(helperUsage()).toBe(held - SMALL);
  await expect(run("late", stops[3]!.signal)).rejects.toBe(reason);
  expect(helperUsage()).toBe(held - SMALL);

  // Page 0 is being cleaned. Its capture ends: its process is ended at once, and its caller hears the reason.
  stops[0]!.abort(reason);
  expect(children[0]!.kill).toHaveBeenCalledOnce();
  expect(children[0]!.allowed()).toBe(false);
  await expect(calls[0]).rejects.toBe(reason);
  expect(getEventListeners(stops[0]!.signal, "abort")).toHaveLength(0);
  // The place and the charge stay until the process has gone. No page takes the place before that.
  expect(pool.stats()).toMatchObject({ active: 2, alive: 2, queued: 2 });
  expect(helperUsage()).toBe(held - SMALL);
  expect(children).toHaveLength(2);
  children[0]!.exit();
  await tick();
  expect(children).toHaveLength(3);
  expect(pool.stats()).toMatchObject({ active: 2, alive: 2, queued: 1 });

  for (const [n, i] of [[1, 1], [2, 2], [3, 4]] as const) {
    const child = children[n]!;
    expect(Buffer.concat([...child.body.chunks()]).toString()).toBe(String(i));
    expect(getEventListeners(stops[i]!.signal, "abort")).toHaveLength(1); // Kept while the page is cleaned.
    child.answer(String(i));
    child.exit();
    await expect(calls[i]).resolves.toMatchObject({ body: String(i) });
    expect(getEventListeners(stops[i]!.signal, "abort")).toHaveLength(0); // Gone once it has settled.
    await tick();
  }
  expect(pool.stats()).toMatchObject({ active: 0, queued: 0, started: 4 });
  // A stopped page did not run out of time: sent again, it is cleaned.
  const again = run("0");
  children[4]!.answer("0");
  children[4]!.exit();
  await expect(again).resolves.toMatchObject({ body: "0" });
  await tick();
});

it("ignores a capture's end once its page has settled (FR-987)", async () => {
  const stop = new AbortController();
  const call = run("kept", stop.signal);
  children[0]!.answer("kept");
  await expect(call).resolves.toMatchObject({ body: "kept" });
  expect(getEventListeners(stop.signal, "abort")).toHaveLength(0);
  expect(children[0]!.kill).toHaveBeenCalledOnce(); // As after every reply: one process a page.
  stop.abort(new Error("late"));
  expect(children[0]!.kill).toHaveBeenCalledOnce();
  expect(pool.stats()).toMatchObject({ active: 1, alive: 1 });
  children[0]!.exit();
  await tick();
  expect(pool.stats()).toMatchObject({ active: 0, alive: 0, queued: 0 });
});

it("answers a capture's end that comes when the page's time is up as a page out of time (FR-987)", async () => {
  const stop = new AbortController();
  const call = run("slow", stop.signal);
  const clock = vi.spyOn(performance, "now").mockReturnValue(TIMEOUT_MS); // The pool's timer has yet to run.
  try {
    stop.abort(new Error("stopped"));
    expect(children[0]!.kill).toHaveBeenCalledOnce();
    await expect(call).rejects.toMatchObject({ reason: "timeout" });
    await expect(run("slow")).rejects.toMatchObject({ reason: "recent" });
  } finally {
    clock.mockRestore();
  }
  children[0]!.exit();
  await tick();
});

it("no longer listens for a capture's end once its page is refused as busy from the queue (FR-987)", async () => {
  // Page 0 is refused from the queue, as in the test of a waiting page that nothing could give memory back to.
  const html = "x".repeat(18 * MiB);
  const other = hold(344 * MiB);
  const stop = new AbortController();
  const calls = Array.from({ length: 10 }, (_, i) => {
    if (i) other.shrink(36 * MiB);
    return run(html, i ? undefined : stop.signal);
  });
  await tick();
  expect(pool.stats()).toMatchObject({ active: 0, queued: 10 });
  expect(getEventListeners(stop.signal, "abort")).toHaveLength(1);
  other.release();
  await expect(calls[0]).rejects.toMatchObject({ reason: "busy" });
  expect(pool.stats()).toMatchObject({ active: 1, queued: 8 });
  expect(getEventListeners(stop.signal, "abort")).toHaveLength(0);
  // Its capture ends later. No other page leaves the queue for it.
  stop.abort();
  expect(pool.stats()).toMatchObject({ active: 1, queued: 8 });
  for (let i = 1; i < 10; i++) {
    children[i - 1]!.answer();
    children[i - 1]!.exit();
    await calls[i];
    await tick();
  }
  expect(pool.stats()).toMatchObject({ active: 0, queued: 0, started: 9 });
});

it("goes on with the next page when the one that waits for memory leaves", async () => {
  const stop = new AbortController();
  hold(384 * MiB - PLACE - 10 * MiB);
  const large = run("漢".repeat(5 * MiB), stop.signal);
  const next = run("n");
  expect(pool.stats()).toMatchObject({ active: 0, queued: 2 });
  stop.abort();
  await expect(large).rejects.toBe(stop.signal.reason);
  await tick();
  expect(pool.stats()).toMatchObject({ active: 1, queued: 0 });
  children[0]!.answer("n");
  children[0]!.exit();
  await expect(next).resolves.toMatchObject({ body: "n" });
  await tick();
});

it("ends pages that wait for memory at service shutdown, though nothing is given back", async () => {
  hold(384 * MiB - PLACE);
  const calls = [run("a"), run("b")];
  host.stopped = true;
  wakeHelperWaiters(); // As stopHelperAdmissions does.
  for (const call of calls) await expect(call).rejects.toMatchObject({ reason: "failed" });
  expect(pool.stats()).toMatchObject({ active: 0, queued: 0, started: 0 });
});

it("gives a page 20 s when the pool is given no time, and otherwise exactly the time it is given (FR-985)", async () => {
  /** A page of `strips` runs out of time after exactly `ms`, and no sooner. */
  const timesOutAfter = async (strips: StripPool, ms: number) => {
    const call = strips.run(`<p>${children.length}</p>`, consumer);
    const child = children.at(-1)!;
    vi.advanceTimersByTime(ms - 1);
    expect(child.allowed()).toBe(true);
    expect(child.kill).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(child.allowed()).toBe(false);
    expect(child.kill).toHaveBeenCalledOnce();
    await expect(call).rejects.toMatchObject({ reason: "timeout" });
    child.exit();
    await tick();
  };
  await timesOutAfter(pool, 20_000);
  await timesOutAfter(new StripPool({ heapMb: 256 }), 20_000);
  // One number: the pool's own, which the captures state as HTML_STRIP_TIMEOUT_MS (html-strip.test.ts).
  expect(TIMEOUT_MS).toBe(20_000);
  // As the captures give theirs (browser-capture.ts `htmlStripTuning`): one object, read as each page starts.
  const limits: { timeoutMs?: number } = { timeoutMs: 10_000 };
  const given = new StripPool(limits);
  await timesOutAfter(given, 10_000);
  limits.timeoutMs = 40_000;
  await timesOutAfter(given, 40_000);
  delete limits.timeoutMs;
  await timesOutAfter(given, 20_000);
});

it("gives a page that waited the time in force when it starts, not the time in force when it was sent (FR-985)", async () => {
  const limits = { timeoutMs: 10_000 };
  pool = new StripPool(limits);
  const calls = [run("a"), run("b"), run("c")];
  limits.timeoutMs = 40_000; // While the third page waits for a place.
  for (const i of [0, 1]) {
    children[i]!.answer();
    children[i]!.exit();
    await calls[i];
  }
  await tick();
  expect(children).toHaveLength(3);
  const child = children[2]!;
  vi.advanceTimersByTime(39_999);
  expect(child.allowed()).toBe(true);
  expect(child.kill).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(child.allowed()).toBe(false);
  expect(child.kill).toHaveBeenCalledOnce();
  await expect(calls[2]).rejects.toMatchObject({ reason: "timeout" });
  child.exit();
  await tick();
});

it("times out blocked sends, retaining charges and capacity until exit, and excludes queue wait", async () => {
  const first = run("a");
  const second = run("b");
  const third = run("c");
  const held = helperUsage();
  vi.advanceTimersByTime(20_000);
  await expect(first).rejects.toMatchObject({ reason: "timeout" });
  await expect(second).rejects.toMatchObject({ reason: "timeout" });
  expect(children[0]!.allowed()).toBe(false);
  expect(children[0]!.kill).toHaveBeenCalled();
  expect(helperUsage()).toBe(held);
  await expect(run("a")).rejects.toMatchObject({ reason: "recent" });
  expect(children).toHaveLength(2);
  children[0]!.fail(new Error());
  children[0]!.exit();
  children[1]!.exit();
  await tick();
  vi.advanceTimersByTime(19_999);
  expect(children[2]!.allowed()).toBe(true);
  children[2]!.answer();
  children[2]!.exit();
  await third;
  // The refusal lasts ten minutes from the time-out and no less: one millisecond before their end the page is still
  // refused, without a process.
  vi.advanceTimersByTime(600_000 - 19_999 - 1);
  const early = run("a");
  expect(children).toHaveLength(3);
  await expect(early).rejects.toMatchObject({ reason: "recent" });
  vi.advanceTimersByTime(1);
  const retry = run("a");
  children[3]!.answer();
  children[3]!.exit();
  await retry;
});

/** Sends a page: it is taken (its process answers and exits), or refused at once as recent, without a process. */
async function send(html: string) {
  const before = children.length;
  const call = run(html);
  if (children.length === before) {
    await expect(call).rejects.toMatchObject({ reason: "recent" });
    return "refused";
  }
  children[before]!.answer();
  children[before]!.exit();
  await call;
  await tick();
  return "taken";
}

it("holds each page's refusal for its own ten minutes", async () => {
  // Page "a" runs out of time, and one minute after it pages "b" and "c" together.
  const first = run("a");
  vi.advanceTimersByTime(20_000);
  await expect(first).rejects.toMatchObject({ reason: "timeout" });
  children[0]!.exit();
  await tick();
  vi.advanceTimersByTime(40_000);
  const later = [run("b"), run("c")];
  vi.advanceTimersByTime(20_000);
  for (const call of later) await expect(call).rejects.toMatchObject({ reason: "timeout" });
  children[1]!.exit();
  children[2]!.exit();
  await tick();
  // One millisecond before its ten minutes are over "a" is still refused, though two pages ran out of time since.
  vi.advanceTimersByTime(600_000 - 60_000 - 1);
  expect(await send("a")).toBe("refused");
  // Then "a" is taken again. "b" and "c", sent first, are not: the end of one page's refusal ends no other's.
  vi.advanceTimersByTime(1);
  expect(await send("b")).toBe("refused");
  expect(await send("c")).toBe("refused");
  expect(await send("a")).toBe("taken");
  // Theirs end one minute later, and no sooner. "c" goes before "b": a pool that dropped only the oldest ended refusal
  // at a send would still refuse it.
  vi.advanceTimersByTime(60_000 - 1);
  expect(await send("b")).toBe("refused");
  expect(await send("c")).toBe("refused");
  vi.advanceTimersByTime(1);
  expect(await send("c")).toBe("taken");
  expect(await send("b")).toBe("taken");
});

it("counts a page's ten minutes from its last time-out, and ends another page's on time meanwhile", async () => {
  // The same page twice at once, and another page: the second copy of "a" waits for a place.
  const calls = [run("a"), run("b"), run("a")];
  expect(children).toHaveLength(2);
  vi.advanceTimersByTime(20_000);
  for (const call of calls.slice(0, 2)) await expect(call).rejects.toMatchObject({ reason: "timeout" });
  children[0]!.exit();
  children[1]!.exit();
  await tick();
  // The second copy starts at 20 000 ms and runs out of time at 40 000 ms.
  expect(children).toHaveLength(3);
  vi.advanceTimersByTime(20_000);
  await expect(calls[2]).rejects.toMatchObject({ reason: "timeout" });
  children[2]!.exit();
  await tick();
  // Ten minutes after the first two time-outs "b" is taken again, and no sooner. "a" is not: it ran out of time again.
  vi.advanceTimersByTime(600_000 - 20_000 - 1);
  expect(await send("b")).toBe("refused");
  vi.advanceTimersByTime(1);
  expect(await send("b")).toBe("taken");
  expect(await send("a")).toBe("refused");
  // Its ten minutes end 20 s later: ten minutes after its last time-out.
  vi.advanceTimersByTime(20_000 - 1);
  expect(await send("a")).toBe("refused");
  vi.advanceTimersByTime(1);
  expect(await send("a")).toBe("taken");
});

it("ends a page's refusal on time while two pages are being cleaned and a third waits", async () => {
  const first = run("a");
  vi.advanceTimersByTime(20_000);
  await expect(first).rejects.toMatchObject({ reason: "timeout" });
  children[0]!.exit();
  await tick();
  // Sent at 610 000 ms: when the ten minutes of "a" are over, both places are taken and one page waits.
  vi.advanceTimersByTime(600_000 - 10_000);
  const busy = [run("b"), run("c"), run("d")];
  expect(pool.stats()).toMatchObject({ active: 2, queued: 1 });
  vi.advanceTimersByTime(10_000 - 1);
  await expect(run("a")).rejects.toMatchObject({ reason: "recent" });
  expect(pool.stats()).toMatchObject({ active: 2, queued: 1 });
  vi.advanceTimersByTime(1);
  const again = run("a");
  again.catch(() => {}); // If it is refused, the next line says so.
  expect(pool.stats()).toMatchObject({ active: 2, queued: 2 });
  for (const i of [1, 2]) {
    children[i]!.answer();
    children[i]!.exit();
  }
  await tick();
  expect(children).toHaveLength(5);
  for (const i of [3, 4]) {
    children[i]!.answer();
    children[i]!.exit();
  }
  await Promise.all([...busy, again]);
  await tick();
});

it("includes synchronous launch and refuses late replies even before the timer runs", async () => {
  pool = new StripPool({ heapMb: 256, timeoutMs: 20 });
  let now = 0;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  try {
    host.launch.mockImplementationOnce(() => { now = 20; return new Child(); });
    await expect(run("x")).rejects.toMatchObject({ reason: "timeout" });
    expect(host.launch).toHaveBeenCalledWith(256, "strip");
    expect(children[0]!.body).toBeUndefined();
    children[0]!.exit();
    const call = run("y");
    children[1]!.answer();
    now = 40;
    expect(children[1]!.allowed()).toBe(false);
    await expect(call).rejects.toMatchObject({ reason: "timeout" });
    children[1]!.exit();
    await tick();
  } finally {
    clock.mockRestore();
  }
});

it("retains the place on asynchronous failure without a PID and preserves missing resources", async () => {
  const missing = new ResourceMissingError(HTML_CLEANER);
  host.launch.mockImplementationOnce(() => { throw missing; });
  await expect(run("x")).rejects.toBe(missing);
  expect(pool.stats().active).toBe(0);
  expect(helperUsage()).toBe(0);
  host.launch.mockImplementationOnce(() => {
    const child = new Child();
    child.pid = undefined;
    return child;
  });
  const failed = run("x");
  children[0]!.fail(new Error("private"));
  await expect(failed).rejects.toMatchObject({ reason: "failed", message: "" });
  expect(pool.stats()).toMatchObject({ active: 1, alive: 0 });
  const retry = run("x");
  const queued = run("z");
  expect(children).toHaveLength(2);
  children[0]!.exit();
  await tick();
  children[1]!.answer();
  children[1]!.exit();
  children[2]!.answer();
  children[2]!.exit();
  await Promise.all([retry, queued]);
});

it("stops new work and rejects waiting callers on service shutdown", async () => {
  const calls = [run("a"), run("b"), run("c"), run("d")];
  host.stopped = true;
  await expect(run("e")).rejects.toMatchObject({ reason: "failed" });
  expect(children[0]!.allowed()).toBe(false);
  for (const child of children) {
    child.fail(new Error());
    child.exit();
  }
  await Promise.all(calls.map((call) => expect(call).rejects.toMatchObject({ reason: "failed" })));
  expect(children).toHaveLength(2);
  expect(pool.stats()).toMatchObject({ active: 0, queued: 0 });
});

it("survives a thrown kill and a synchronous launch failure while handing off a slot", async () => {
  const calls = [run("blocked"), run("other"), run("bad"), run("next")];
  children[0]!.kill.mockImplementationOnce(() => { throw new Error(); });
  vi.advanceTimersByTime(20_000);
  for (const call of calls.slice(0, 2)) await expect(call).rejects.toMatchObject({ reason: "timeout" });
  expect(children).toHaveLength(2);
  host.launch.mockImplementationOnce(() => { throw new Error(); });
  children[0]!.exit();
  await expect(calls[2]).rejects.toMatchObject({ reason: "failed" });
  expect(pool.stats()).toMatchObject({ alive: 2, active: 2, queued: 0 });
  children[2]!.answer("ok");
  children[2]!.exit();
  children[1]!.exit();
  await expect(calls[3]).resolves.toMatchObject({ body: "ok" });
});

it("does not transfer a late result if the deadline is reached during settlement", async () => {
  const call = run("deadline");
  children[0]!.answer("late");
  const clock = vi.spyOn(performance, "now").mockReturnValue(20_000).mockReturnValueOnce(19_999);
  try {
    await expect(call).rejects.toMatchObject({ reason: "timeout" });
    children[0]!.exit();
    await tick();
    expect(helperUsage()).toBe(0);
  } finally {
    clock.mockRestore();
  }
});
