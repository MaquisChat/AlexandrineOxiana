/**
 * FR-780 (R715): `copyFileAtomic` and `sha256File` give up a source read that does not answer, with REAL handles. A
 * FIFO stands in for a drive that stopped answering: once its writer is open the reader's `read` waits in a libuv thread
 * until something is written; with no writer, the reader's open waits. This proves what the seam cannot: a destroyed
 * stream and a FileHandle with a read in flight do not settle until the read returns, and the copy no longer awaits
 * them. The writer is always closed in the end (in a `finally` and when the test ends), which lets the stuck read go.
 */
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { mkdir, mkdtemp, open, readFile, readdir, rm, writeFile, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { PassThrough, type Readable } from "node:stream";
import { encryptStream } from "../crypto/format.js";
import { sha256File } from "../import/common.js";
import { decryptBytes } from "../repo/io.js";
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

/**
 * A clock with virtual time: `advance(ms)` runs every armed timer whose time has come. It models a source that answers
 * every `ms`: only a limit that is NOT re-armed by each answer runs out.
 */
function virtualClock(): SourceClock & { advance(ms: number): void; made(): number; armed(): number } {
  let now = 0;
  let n = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    setTimeout(fn, ms) {
      timers.set(++n, { at: now + ms, fn });
      return n;
    },
    clearTimeout(h) {
      timers.delete(h as number);
    },
    advance(ms) {
      now += ms;
      for (const [id, t] of [...timers]) {
        if (t.at > now) continue;
        timers.delete(id);
        t.fn();
      }
    },
    made: () => n,
    armed: () => timers.size,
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
      // R742 I1: the chunk re-arms the limit, the copy's own write then clears it (nothing runs during the write), and
      // the next read arms it again. The resting state is therefore the SECOND arming since the chunk went in, with one
      // timer armed; sampling after the first would look into the write, where none is.
      await until(() => clock.made() >= made + 2 && clock.armed() === 1, `chunk ${i} to re-arm the limit once its own write returned`);
      expect(clock.armed()).toBe(1); // one armed timer ...
      expect(clock.cleared()).toBeGreaterThan(cleared); // ... the previous ones cleared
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
  it.skipIf(!posix)(
    "copyFileAtomic through the encryption stream: a source that keeps answering in small chunks after the stop finishes whole, though nothing is written for many limits (R379, R247 d)",
    async () => {
      const vclock = virtualClock();
      sourceTest.clock = vclock;
      const fifo = makeFifo();
      const dest = join(destDir, "secret.pdf.enc");
      const key = randomBytes(32);
      const keyId = randomUUID();
      let received = 0;
      // A pass-through before the hasher, only to see when each chunk has arrived.
      const decode = (r: Readable) =>
        r.pipe(
          new PassThrough({
            transform(chunk: Buffer, _e, cb) {
              received++;
              cb(null, chunk);
            },
          }),
        );
      const copy = copyFileAtomic(fifo, dest, { stop: AbortSignal.abort(new Error("locked")), decode, transform: (r) => r.pipe(encryptStream(key, keyId)) });
      const s = settledFlag(copy);
      const w = await openWriter(fifo);
      await until(() => vclock.armed() === 1, "the limit armed at the start");
      const written: Buffer[] = [];
      // Ten chunks of 20 KB, one every 20 s of the virtual clock: 200 s in all, far under the encryption stream's 1 MiB
      // hold-back, so the only re-arm between them is the source's own chunk.
      for (let i = 0; i < 10; i++) {
        const chunk = Buffer.alloc(20_000, i + 1);
        written.push(chunk);
        const before = received;
        await w.write(chunk);
        await until(() => received > before, `chunk ${i} to arrive`);
        await new Promise((r) => setImmediate(r));
        vclock.advance(20_000);
        expect(s.settled).toBe(false);
      }
      await closeWriter(w);
      const all = Buffer.concat(written);
      const r = await within(copy, 10_000, "the answering encrypted copy");
      expect(r.sha256).toBe(createHash("sha256").update(all).digest("hex"));
      expect(r.bytes).toBe(all.length);
      const stored = await readFile(dest);
      expect(r.storedSha256).toBe(createHash("sha256").update(stored).digest("hex"));
      const plain = await decryptBytes((id) => (id === keyId ? key : undefined), stored);
      expect(Buffer.compare(plain, all)).toBe(0);
      expect(vclock.armed()).toBe(0);
    },
  );

  it.skipIf(!posix)("sha256File when-stalled: a hash whose source keeps answering after the stop finishes, every chunk re-arming the limit", async () => {
    const vclock = virtualClock();
    sourceTest.clock = vclock;
    const fifo = makeFifo();
    const hashing = sha256File(fifo, { stop: AbortSignal.abort(new Error("locked")), rule: "when-stalled" });
    const s = settledFlag(hashing);
    const w = await openWriter(fifo);
    await until(() => vclock.armed() === 1, "the limit armed at the start");
    const written: Buffer[] = [];
    for (let i = 0; i < 6; i++) {
      const chunk = Buffer.alloc(5_000, i + 1);
      written.push(chunk);
      const made = vclock.made();
      await w.write(chunk);
      await until(() => vclock.made() > made, `chunk ${i} to re-arm the limit`, 3_000);
      expect(vclock.armed()).toBe(1);
      vclock.advance(20_000);
      expect(s.settled).toBe(false);
    }
    await closeWriter(w);
    expect(await within(hashing, 10_000, "the answering hash")).toBe(createHash("sha256").update(Buffer.concat(written)).digest("hex"));
    expect(vclock.armed()).toBe(0);
  });
});
