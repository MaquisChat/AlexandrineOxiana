/**
 * FR-780 (R715): `copyFileAtomic` and `sha256File` give up a source read that does not answer, with REAL handles. A
 * FIFO stands in for a drive that stopped answering: once its writer is open the reader's `read` waits in a libuv thread
 * until something is written; with no writer, the reader's open waits. This proves what the seam cannot: a destroyed
 * stream and a FileHandle with a read in flight do not settle until the read returns, and the copy no longer awaits
 * them. The writer is always closed in the end (in a `finally` and when the test ends), which lets the stuck read go.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { mkdir, mkdtemp, open, readFile, readdir, rm, writeFile, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { sha256File } from "../import/common.js";
import { copyFileAtomic } from "./atomic.js";
import { SourceAbandonedError, sourceReadsOutstandingUnder, sourceTest, type SourceClock } from "./source-stop.js";

const posix = process.platform !== "win32";

/** A clock whose armed timers run only on `fire()`; `made` counts the timers ever armed. */
function manualClock(): SourceClock & { fire(): void; armed(): number; made(): number; cleared(): number } {
  const timers = new Map<number, () => void>();
  let n = 0;
  let cleared = 0;
  return {
    setTimeout(fn) {
      timers.set(++n, fn);
      return n;
    },
    clearTimeout(h) {
      if (timers.delete(h as number)) cleared++;
    },
    fire() {
      const fns = [...timers.values()];
      timers.clear();
      for (const f of fns) f();
    },
    armed: () => timers.size,
    made: () => n,
    cleared: () => cleared,
  };
}

const fdCount = () => readdirSync("/dev/fd").length;

/** Waits (bounded, a failure bound only) until `cond` holds. */
async function until(cond: () => boolean, what: string, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** Rejects (a failure bound only) if `p` does not settle within `ms`. */
async function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([p, new Promise<never>((_, rej) => (t = setTimeout(() => rej(new Error(`${what} did not settle within ${ms} ms`)), ms)))]);
  } finally {
    clearTimeout(t);
  }
}

let dir: string;
let fifoDir: string;
let destDir: string;
let clock: ReturnType<typeof manualClock>;
/** Writers still open: closed before anything else is torn down. */
const writers: FileHandle[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ao-atomic-abandon-"));
  fifoDir = join(dir, "share");
  destDir = join(dir, "dest");
  await mkdir(fifoDir);
  await mkdir(destDir);
  clock = manualClock();
  sourceTest.clock = clock;
});
afterEach(async () => {
  for (const w of writers.splice(0)) await w.close().catch(() => {});
  await sourceReadsOutstandingUnder(fifoDir);
  sourceTest.clock = undefined;
  sourceTest.before = undefined;
  await rm(dir, { recursive: true, force: true });
});

function makeFifo(name = "stuck.pdf"): string {
  const p = join(fifoDir, name);
  execFileSync("mkfifo", [p]);
  return p;
}

/** Opens the FIFO's writer (which completes a reader's open, or waits for one). */
async function openWriter(fifo: string): Promise<FileHandle> {
  const w = await open(fifo, "w");
  writers.push(w);
  onTestFinished(() => w.close().catch(() => {}));
  return w;
}

async function closeWriter(w: FileHandle): Promise<void> {
  writers.splice(writers.indexOf(w), 1);
  await w.close();
}

const settledFlag = (p: Promise<unknown>) => {
  const s = { settled: false };
  p.then(
    () => (s.settled = true),
    () => (s.settled = true),
  );
  return s;
};

describe("copyFileAtomic and sha256File let go of a source that stops answering (FR-780)", () => {
  it.skipIf(!posix).each([false, true])(
    "copyFileAtomic (noFollow %s): abandoned while its source read is held, it rejects and removes its temporary file before the read is released; the source handle's close is not awaited",
    async (noFollow) => {
      const baseline = fdCount();
      const fifo = makeFifo();
      const dest = join(destDir, "copy.pdf");
      const ctl = new AbortController();
      const copy = copyFileAtomic(fifo, dest, { stop: ctl.signal, noFollow });
      const s = settledFlag(copy);
      const w = await openWriter(fifo); // the reader's open completes; its read now waits for data
      await new Promise((r) => setTimeout(r, 50));
      expect(s.settled).toBe(false);
      expect(clock.armed()).toBe(0); // no limit before a stop
      const reason = new Error("locked");
      ctl.abort(reason);
      expect(clock.armed()).toBe(1);
      await new Promise((r) => setImmediate(r));
      expect(s.settled).toBe(false); // a stop alone cuts nothing: only the limit running out does
      clock.fire();
      const err = await within(copy.then(() => undefined, (e: unknown) => e), 10_000, "the abandoned copy");
      expect(err).toBeInstanceOf(SourceAbandonedError);
      expect((err as SourceAbandonedError).step).toBe("copy");
      expect((err as SourceAbandonedError).reason).toBe(reason);
      expect((await readdir(destDir)).filter((n) => /\.tmp-/.test(n) || n === "copy.pdf")).toEqual([]);
      expect(writers).toContain(w); // the read is still held
      expect(sourceReadsOutstandingUnder(fifoDir)).toBeDefined();
      await w.write(Buffer.from("late bytes"));
      await closeWriter(w);
      await within(sourceReadsOutstandingUnder(fifoDir) ?? Promise.resolve(), 10_000, "the late read");
      expect(await readdir(destDir)).toEqual([]);
      await until(() => fdCount() === baseline, "the descriptors to close");
      expect(fdCount()).toBe(baseline);
    },
  );

  it.skipIf(!posix).each([true, false])(
    "copyFileAtomic (noFollow %s): abandoned while the source is still opening (no writer yet), the late handle is closed",
    async (noFollow) => {
      const baseline = fdCount();
      const fifo = makeFifo();
      const dest = join(destDir, "copy.pdf");
      const ctl = new AbortController();
      const copy = copyFileAtomic(fifo, dest, { stop: ctl.signal, noFollow });
      const s = settledFlag(copy);
      await new Promise((r) => setTimeout(r, 50));
      ctl.abort(new Error("closing"));
      await until(() => clock.armed() === 1, "the limit to be armed");
      expect(s.settled).toBe(false);
      clock.fire();
      const err = await within(copy.then(() => undefined, (e: unknown) => e), 10_000, "the abandoned copy");
      expect(err).toBeInstanceOf(SourceAbandonedError);
      expect(await readdir(destDir)).toEqual([]);
      const w = await openWriter(fifo); // the late open completes now
      await closeWriter(w);
      await within(sourceReadsOutstandingUnder(fifoDir) ?? Promise.resolve(), 10_000, "the late open");
      await until(() => fdCount() === baseline, "the descriptors to close");
      expect(fdCount()).toBe(baseline);
      expect(await readdir(destDir)).toEqual([]);
    },
  );

  it.skipIf(!posix)("copyFileAtomic: a stop re-arms the stall timer on every chunk, so a copy that keeps answering finishes", async () => {
    const fifo = makeFifo();
    const dest = join(destDir, "slow.pdf");
    const copy = copyFileAtomic(fifo, dest, { stop: AbortSignal.abort(new Error("locked")) });
    const w = await openWriter(fifo);
    await until(() => clock.armed() === 1, "the limit armed at the start");
    const written: Buffer[] = [];
    for (let i = 0; i < 5; i++) {
      const made = clock.made();
      const cleared = clock.cleared();
      const chunk = Buffer.from(`chunk ${i} `.repeat(100 + i));
      written.push(chunk);
      await w.write(chunk);
      await until(() => clock.made() > made, `chunk ${i} to re-arm the limit`);
      expect(clock.armed()).toBe(1); // one armed timer ...
      expect(clock.cleared()).toBeGreaterThan(cleared); // ... the previous one cleared
    }
    await closeWriter(w);
    const all = Buffer.concat(written);
    const r = await within(copy, 10_000, "the answering copy");
    expect(r).toEqual({ sha256: createHash("sha256").update(all).digest("hex"), bytes: all.length, storedSha256: createHash("sha256").update(all).digest("hex") });
    expect(Buffer.compare(await readFile(dest), all)).toBe(0);
    expect(clock.armed()).toBe(0);
  });

  it("copyFileAtomic: with a stop that never aborts, the result is identical to a copy without one", async () => {
    const src = join(dir, "plain.bin");
    const data = Buffer.alloc(300_000);
    for (let i = 0; i < data.length; i++) data[i] = (i * 31) % 251;
    await writeFile(src, data);
    const a = await copyFileAtomic(src, join(destDir, "a.bin"));
    const b = await copyFileAtomic(src, join(destDir, "b.bin"), { stop: new AbortController().signal });
    const c = await copyFileAtomic(src, join(destDir, "c.bin"), { stop: new AbortController().signal, noFollow: true, mode: 0o600 });
    expect(b).toEqual(a);
    expect(c).toEqual(a);
    expect(Buffer.compare(await readFile(join(destDir, "b.bin")), data)).toBe(0);
    expect(Buffer.compare(await readFile(join(destDir, "c.bin")), data)).toBe(0);
    expect(clock.made()).toBe(0); // no timer at all without a stop asked
    expect((await readdir(destDir)).sort()).toEqual(["a.bin", "b.bin", "c.bin"]);
  });

  it.skipIf(!posix)("sha256File: abandoned at once while its read is held; the descriptor is closed once the read returns", async () => {
    const baseline = fdCount();
    const fifo = makeFifo();
    const ctl = new AbortController();
    const hashing = sha256File(fifo, { stop: ctl.signal });
    const w = await openWriter(fifo);
    await new Promise((r) => setTimeout(r, 50));
    const reason = new Error("closing");
    ctl.abort(reason);
    const err = await within(hashing.then(() => undefined, (e: unknown) => e), 10_000, "the abandoned hash");
    expect(err).toMatchObject({ name: "SourceAbandonedError", step: "hash", reason });
    expect(clock.made()).toBe(0); // at once: no limit
    expect(sourceReadsOutstandingUnder(fifoDir)).toBeDefined();
    expect(fdCount()).toBeGreaterThan(baseline); // the descriptor waits for its read
    await w.write(Buffer.from("late"));
    await closeWriter(w);
    await within(sourceReadsOutstandingUnder(fifoDir) ?? Promise.resolve(), 10_000, "the late read");
    await until(() => fdCount() === baseline, "the descriptor to close");
    expect(fdCount()).toBe(baseline);
  });

  it.skipIf(!posix)("sha256File when-stalled: given up only once the limit runs out after the stop; an answering hash finishes", async () => {
    const fifo = makeFifo();
    const ctl = new AbortController();
    const hashing = sha256File(fifo, { stop: ctl.signal, rule: "when-stalled" });
    const s = settledFlag(hashing);
    const w = await openWriter(fifo);
    ctl.abort(new Error("locked"));
    await until(() => clock.armed() === 1, "the limit to be armed");
    await w.write(Buffer.from("some"));
    await new Promise((r) => setTimeout(r, 50));
    expect(s.settled).toBe(false);
    clock.fire();
    await expect(within(hashing, 10_000, "the stalled hash")).rejects.toMatchObject({ name: "SourceAbandonedError", step: "hash" });
    await closeWriter(w);
    await within(sourceReadsOutstandingUnder(fifoDir) ?? Promise.resolve(), 10_000, "the late read");
    // A regular file under an aborted stop still hashes to its end.
    const src = join(dir, "x.bin");
    await writeFile(src, "abc");
    expect(await sha256File(src, { stop: AbortSignal.abort(), rule: "when-stalled" })).toBe(createHash("sha256").update("abc").digest("hex"));
    expect(await sha256File(src)).toBe(createHash("sha256").update("abc").digest("hex"));
  });
});
