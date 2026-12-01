/**
 * FR-783 (R735): the engine knows when a change waits on a source file that has stopped answering. A read of a source
 * inside a change reports to that change's turn (`withSourceWaitReport`, set by `runMutation`): once it has given nothing
 * for SOURCE_STALL_MS — measured on the wait clock, monotonic in the product (ruling 2) — the repo says so
 * (`onSourceWait`), with the project and the file; an answer, the read's end or the turn's end clears it. Only a READ
 * counts: the copy's own write to the library's disk is not the source's silence (ruling 3). Nothing here arms a limit:
 * R715's rule (no give-up without a stop) is unchanged.
 *
 * No real stalled mount and no real timer: the copy is held at the seam `sourceTest.before("copy")` or reads a FIFO;
 * the silence runs on a virtual `sourceTest.waitClock`; the stall limit on a manual `sourceTest.clock`. Every hold is
 * released in `onTestFinished` and before `afterEach` closes anything (R706).
 */
import { execFileSync } from "node:child_process";
import { mkdir, open, readdir, stat, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { OPEN_GOV, addSource, makeKit, makeProject, scratchFile, type Kit } from "../export/test-kit.js";
import type { SourceWait } from "../repo/state.js";
import { copyFileAtomic } from "./atomic.js";
import { SOURCE_STALL_MS, SourceAbandonedError, sourceReadsOutstandingUnder, sourceTest, stallWatch, stallable, withSourceStop, type SourceClock, type WaitClock } from "./source-stop.js";

/** R735 3: the writes of the copy's temporary file (its own write to the library's disk), held while `writes.hold`. */
const writes = vi.hoisted(() => ({ hold: undefined as undefined | { prefix: string; gate: Promise<void>; reach: () => void } }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const openHeld = async (...a: Parameters<typeof real.open>) => {
    const fh = await real.open(...a);
    const h = writes.hold;
    if (h && String(a[0]).startsWith(h.prefix)) {
      const write = fh.write.bind(fh) as (...w: unknown[]) => Promise<unknown>;
      (fh as unknown as { write: (...w: unknown[]) => Promise<unknown> }).write = async (...w: unknown[]) => {
        h.reach();
        await h.gate;
        return write(...w);
      };
    }
    return fh;
  };
  const out = { ...real, open: openHeld };
  return { ...out, default: out };
});

const posix = process.platform !== "win32";
const STORE = { action: "store" as const, store: { identifiable: false, hasLocation: false } };

/** A clock whose armed timers run only on `fire()`; `arms` is the time each timer was armed for, in order. */
function manualClock(): SourceClock & { fire(): void; armed(): number; arms: number[] } {
  const timers = new Map<number, () => void>();
  let n = 0;
  const arms: number[] = [];
  return {
    arms,
    setTimeout(fn, ms) {
      timers.set(++n, fn);
      arms.push(ms);
      return n;
    },
    clearTimeout(h) {
      timers.delete(h as number);
    },
    fire() {
      const fns = [...timers.values()];
      timers.clear();
      for (const f of fns) f();
    },
    armed: () => timers.size,
  };
}

/** A wait clock with virtual time: `advance(ms)` moves `now()` and runs every timer whose time has come, in order. */
function virtualWaitClock(): WaitClock & { advance(ms: number): void; armed(): number } {
  let now = 0;
  let n = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    setTimeout(fn, ms) {
      timers.set(++n, { at: now + ms, fn });
      return n;
    },
    clearTimeout(h) {
      timers.delete(h as number);
    },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = Math.max(now, due[1].at);
        due[1].fn();
      }
      now = end;
    },
    armed: () => timers.size,
  };
}

let kit: Kit;
let clock: ReturnType<typeof manualClock>;
let wclock: ReturnType<typeof virtualWaitClock>;
/** Every call of the repo's wait listener, in order. */
let calls: Array<[SourceWait | undefined, "given-up" | undefined]>;
/** Holds released before `afterEach` closes anything (R706). */
const letGoBeforeClose: Array<() => void> = [];

beforeEach(async () => {
  kit = await makeKit("ao-source-wait-");
  clock = manualClock();
  wclock = virtualWaitClock();
  sourceTest.clock = clock;
  sourceTest.waitClock = wclock;
  calls = [];
  const off = kit.repo.onSourceWait((w, ended) => calls.push([w, ended]));
  onTestFinished(off);
});
afterEach(async () => {
  for (const r of letGoBeforeClose.splice(0)) r();
  writes.hold = undefined;
  await sourceReadsOutstandingUnder(kit.tmp);
  sourceTest.before = undefined;
  sourceTest.clock = undefined;
  sourceTest.waitClock = undefined;
  await kit.close();
});

/** Holds the read of `path` at `step`: `reached` once it waits there; `release`/`fail` let it go (also at the test's end). */
function holdAt(step: string, path: string): { reached: Promise<void>; release: () => void; fail: (e: Error) => void; released: () => boolean } {
  let release!: () => void;
  let fail!: (e: Error) => void;
  let wasReleased = false;
  const gate = new Promise<void>((r, j) => {
    release = () => ((wasReleased = true), r());
    fail = (e) => ((wasReleased = true), j(e));
  });
  gate.catch(() => {});
  let reach!: () => void;
  const reached = new Promise<void>((r) => (reach = r));
  sourceTest.before = async (st, p) => {
    if (st !== step || p !== path) return;
    reach();
    await gate;
  };
  onTestFinished(() => release());
  letGoBeforeClose.push(() => release());
  return { reached, release: () => release(), fail: (e) => fail(e), released: () => wasReleased };
}

/** Rejects (a failure bound only) if `p` does not settle within `ms`. */
async function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([p, new Promise<never>((_, rej) => (t = setTimeout(() => rej(new Error(`${what} did not happen within ${ms} ms`)), ms)))]);
  } finally {
    clearTimeout(t);
  }
}

/** Waits (bounded, a failure bound only) until `cond` holds. */
async function until(cond: () => boolean | Promise<boolean>, what: string, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

const turns = async (n = 3) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};
const errOf = (p: Promise<unknown>) =>
  p.then(
    () => "resolved" as const,
    (e: unknown) => e,
  );
const withFile = (path: string) => ({ files: [{ path, role: "original" as const, handling: "copy" as const }] });
const lastCall = () => calls[calls.length - 1];

/** A FIFO in the kit's scratch folder: a read of it waits until something is written. */
async function makeFifo(name: string): Promise<string> {
  const dir = join(kit.tmp, "share");
  await mkdir(dir, { recursive: true });
  const p = join(dir, name);
  execFileSync("mkfifo", [p]);
  return p;
}
async function openWriter(fifo: string): Promise<FileHandle> {
  const w = await open(fifo, "w");
  const realClose = w.close.bind(w);
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await realClose().catch(() => {});
  };
  onTestFinished(close);
  letGoBeforeClose.push(() => void close());
  return Object.assign(w, { close });
}
/** The bytes the copy has written into its temporary file in `dir` so far. */
async function tempBytes(dir: string): Promise<number> {
  const names = (await readdir(dir)).filter((n) => /\.tmp-/u.test(n));
  if (names.length === 0) return 0;
  return (await stat(join(dir, names[0]!))).size;
}

describe("a change that waits on a silent source is known (FR-783)", () => {
  it("a copy silent for SOURCE_STALL_MS inside a change is reported once, with its project id and path; one that answers every 29 s is never reported", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const file = await scratchFile(kit, "paper.pdf", "%PDF-1.4 silent");
    const hold = holdAt("copy", file);
    const change = errOf(addSource(kit, p, { title: "Silent", ...withFile(file) }));
    await within(hold.reached, 10_000, "the copy to reach the seam");
    wclock.advance(SOURCE_STALL_MS - 1);
    expect(calls).toEqual([]);
    wclock.advance(1);
    expect(calls).toHaveLength(1);
    const [w, ended] = calls[0]!;
    expect(w).toMatchObject({ projectId: p.id, path: file, stopping: false });
    expect(typeof w!.id).toBe("string");
    expect(ended).toBeUndefined();
    expect(kit.repo.sourceWait()).toEqual(w);
    wclock.advance(10 * SOURCE_STALL_MS);
    expect(calls).toHaveLength(1); // reported once
    hold.release();
    expect(await within(change, 10_000, "the change")).not.toBeInstanceOf(Error);
    expect(kit.repo.sourceWait()).toBeUndefined();
    expect(lastCall()).toEqual([undefined, undefined]);

    if (!posix) return;
    // A copy whose source answers every 29 s: never reported.
    calls = [];
    sourceTest.before = undefined;
    const fifo = await makeFifo("slow.pdf");
    const rel = `${p.folder}/slow.bin`;
    const copying = kit.repo.mutate(p.id, STORE, (tx) => tx.copyFile(fifo, rel));
    const w2 = await openWriter(fifo);
    const dir = join(kit.lib.root, p.folder);
    let sent = 0;
    for (let i = 0; i < 10; i++) {
      wclock.advance(29_000);
      expect(calls).toEqual([]);
      const chunk = Buffer.alloc(1_000, i + 1);
      await w2.write(chunk);
      sent += chunk.length;
      await until(async () => (await tempBytes(dir)) >= sent, `chunk ${i} to be copied`);
      await turns();
    }
    await w2.close();
    expect((await within(copying, 10_000, "the answering copy")).bytes).toBe(sent);
    expect(calls).toEqual([]);
    expect(kit.repo.sourceWait()).toBeUndefined();
  }, 60_000);

  it.skipIf(!posix)("a chunk after the report clears it, and a later silence reports a new id", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const fifo = await makeFifo("intermittent.pdf");
    const rel = `${p.folder}/intermittent.bin`;
    const dir = join(kit.lib.root, p.folder);
    const copying = kit.repo.mutate(p.id, STORE, (tx) => tx.copyFile(fifo, rel));
    const w = await openWriter(fifo);
    await until(() => wclock.armed() > 0, "the copy's read to begin");
    await turns();
    wclock.advance(SOURCE_STALL_MS);
    expect(calls).toHaveLength(1);
    const first = calls[0]![0]!;
    expect(first).toMatchObject({ projectId: p.id, path: fifo, stopping: false });
    await w.write(Buffer.from("a chunk"));
    await until(() => calls.length === 2, "the chunk to clear the report");
    expect(calls[1]).toEqual([undefined, undefined]);
    expect(kit.repo.sourceWait()).toBeUndefined();
    await until(async () => (await tempBytes(dir)) >= 7, "the chunk to be written");
    await turns();
    wclock.advance(SOURCE_STALL_MS);
    expect(calls).toHaveLength(3);
    const second = calls[2]![0]!;
    expect(second).toMatchObject({ projectId: p.id, path: fifo, stopping: false });
    expect(second.id).not.toBe(first.id);
    await w.close();
    await within(copying, 10_000, "the copy");
    expect(lastCall()).toEqual([undefined, undefined]);
    expect(kit.repo.sourceWait()).toBeUndefined();
  }, 30_000);

  it.each(["success", "an EIO from the source", "give-up", "a throw in the change after the copy", "a turn that ends with the watch never disposed"] as const)(
    "the wait is cleared on every way out: %s",
    async (how) => {
      const p = await makeProject(kit, OPEN_GOV);
      const file = await scratchFile(kit, "paper.pdf", "%PDF-1.4 a way out");
      const rel = `${p.folder}/out.bin`;
      const ctl = new AbortController();
      let change: Promise<unknown>;
      let hold: ReturnType<typeof holdAt> | undefined;
      let endTurn: (() => void) | undefined;
      if (how === "a turn that ends with the watch never disposed") {
        let reach!: () => void;
        const reached = new Promise<void>((r) => (reach = r));
        const gate = new Promise<void>((r) => (endTurn = r));
        letGoBeforeClose.push(() => endTurn!());
        onTestFinished(() => endTurn!());
        change = errOf(
          kit.repo.mutate(p.id, STORE, async (tx) => {
            stallWatch(tx.sourceStop(), () => {}, file); // begun and never disposed
            reach();
            await gate;
          }),
        );
        await within(reached, 10_000, "the read to begin");
      } else {
        hold = holdAt("copy", file);
        change = errOf(
          withSourceStop(ctl.signal, () =>
            kit.repo.mutate(p.id, STORE, async (tx) => {
              await tx.copyFile(file, rel);
              if (how === "a throw in the change after the copy") throw new Error("the change failed after its copy");
            }),
          ),
        );
        await within(hold.reached, 10_000, "the copy to reach the seam");
      }
      wclock.advance(SOURCE_STALL_MS);
      expect(calls).toHaveLength(1);
      expect(calls[0]![0]).toMatchObject({ projectId: p.id, path: file, stopping: false });
      switch (how) {
        case "success":
        case "a throw in the change after the copy":
          hold!.release();
          break;
        case "an EIO from the source":
          hold!.fail(Object.assign(new Error("EIO: i/o error, read"), { code: "EIO" }));
          break;
        case "give-up":
          ctl.abort(new Error("the caller's own stop"));
          expect(clock.armed()).toBe(1);
          clock.fire();
          break;
        case "a turn that ends with the watch never disposed":
          endTurn!();
          break;
      }
      const result = await within(change, 10_000, "the change to end");
      if (how === "success" || how === "a turn that ends with the watch never disposed") expect(result).toBe("resolved");
      else if (how === "give-up") expect(result).toBeInstanceOf(SourceAbandonedError);
      else expect(result).toBeInstanceOf(Error);
      expect(kit.repo.sourceWait()).toBeUndefined();
      expect(lastCall()![0]).toBeUndefined();
      expect(lastCall()![1]).toBe(how === "give-up" ? "given-up" : undefined);
      // Nothing is left running on the wait clock: a later silence reports nothing.
      wclock.advance(10 * SOURCE_STALL_MS);
      expect(lastCall()![0]).toBeUndefined();
      expect(wclock.armed()).toBe(0);
    },
    30_000,
  );

  it("a read outside a change (Bulk Import's own `stallable`, run.ts:1334) is never reported", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const file = await scratchFile(kit, "paper.pdf", "%PDF-1.4 outside");
    // A change of the same project runs meanwhile; the read outside it is not of its scope.
    let endTurn!: () => void;
    const gate = new Promise<void>((r) => (endTurn = r));
    letGoBeforeClose.push(() => endTurn());
    onTestFinished(() => endTurn());
    let entered!: () => void;
    const inside = new Promise<void>((r) => (entered = r));
    const change = kit.repo.mutate(p.id, STORE, async () => {
      entered();
      await gate;
    });
    await inside;
    let release!: (v: string) => void;
    const read = new Promise<string>((r) => (release = r));
    onTestFinished(() => release("released"));
    const ctl = new AbortController();
    const reading = stallable(ctl.signal, "hash", file, () => read);
    wclock.advance(10 * SOURCE_STALL_MS);
    expect(calls).toEqual([]);
    expect(kit.repo.sourceWait()).toBeUndefined();
    release("answered");
    expect(await reading).toBe("answered");
    endTurn();
    await change;
    expect(calls).toEqual([]);
  });

  it("no stall timer runs before a stop while a wait is reported", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const file = await scratchFile(kit, "paper.pdf", "%PDF-1.4 no limit");
    const hold = holdAt("copy", file);
    const change = errOf(addSource(kit, p, { title: "No limit", ...withFile(file) }));
    await within(hold.reached, 10_000, "the copy to reach the seam");
    wclock.advance(SOURCE_STALL_MS + 1_000);
    expect(kit.repo.sourceWait()).toMatchObject({ projectId: p.id, path: file, stopping: false });
    expect(clock.armed()).toBe(0); // R715: no limit at all before a stop
    wclock.advance(20 * SOURCE_STALL_MS);
    expect(clock.armed()).toBe(0);
    hold.release();
    expect(await within(change, 10_000, "the change")).not.toBeInstanceOf(Error);
  });

  it("a copy whose own write is held for 60 s is never reported", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const file = await scratchFile(kit, "paper.pdf", "%PDF-1.4 a copy whose own write is slow");
    const rel = `${p.folder}/slow-write.bin`;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    letGoBeforeClose.push(() => release());
    onTestFinished(() => release());
    let reach!: () => void;
    const reached = new Promise<void>((r) => (reach = r));
    writes.hold = { prefix: `${join(kit.lib.root, p.folder, "slow-write.bin")}.tmp-`, gate, reach };
    const copying = kit.repo.mutate(p.id, STORE, (tx) => tx.copyFile(file, rel));
    await within(reached, 10_000, "the copy's own write to be held");
    await turns();
    for (let i = 0; i < 6; i++) wclock.advance(10_000); // 60 s of the copy's own write
    expect(calls).toEqual([]);
    expect(kit.repo.sourceWait()).toBeUndefined();
    release();
    expect((await within(copying, 10_000, "the copy")).bytes).toBeGreaterThan(0);
    expect(calls).toEqual([]);
  });
});

describe("only a silent READ of the source, under a stop, is the source's silence (FR-783, R742)", () => {
  const settledFlag = (p: Promise<unknown>) => {
    const f = { settled: false };
    p.then(
      () => (f.settled = true),
      () => (f.settled = true),
    );
    return f;
  };
  /** Holds the copy's own writes of its temporary file for `rel`: `reached` once one waits; `release` lets them go. */
  function holdOwnWrite(rel: string): { reached: Promise<void>; release: () => void } {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    letGoBeforeClose.push(() => release());
    onTestFinished(() => release());
    let reach!: () => void;
    const reached = new Promise<void>((r) => (reach = r));
    writes.hold = { prefix: `${join(kit.lib.root, rel)}.tmp-`, gate, reach };
    return { reached, release: () => release() };
  }

  it("a stop asked after 31 s of the copy's own write arms nothing until the write returns, then 30 000 ms; the copy finishes", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const file = await scratchFile(kit, "paper.pdf", "%PDF-1.4 a copy whose own write is slow, stopped meanwhile");
    const rel = `${p.folder}/own-write-stop.bin`;
    const own = holdOwnWrite(rel);
    const ctl = new AbortController();
    const copying = withSourceStop(ctl.signal, () => kit.repo.mutate(p.id, STORE, (tx) => tx.copyFile(file, rel)));
    const done = settledFlag(copying);
    await within(own.reached, 10_000, "the copy's own write to be held");
    await turns();
    wclock.advance(31_000); // 31 s in the copy's own write: the source answered
    ctl.abort(new Error("the caller's own stop"));
    expect(clock.arms).toEqual([]); // nothing armed while the copy writes
    expect(clock.armed()).toBe(0);
    wclock.advance(60_000);
    await turns();
    expect(clock.armed()).toBe(0);
    expect(done.settled).toBe(false);
    own.release();
    expect((await within(copying, 10_000, "the copy")).bytes).toBeGreaterThan(0);
    expect(clock.arms).toEqual([SOURCE_STALL_MS]); // the full 30 s, from the write's return
    expect(calls).toEqual([]);
  });

  it("a stop asked before the copy's own write began: the running limit is cleared at the write, nothing armed while it lasts, 30 000 ms at the next read; the copy finishes", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const file = await scratchFile(kit, "paper.pdf", "%PDF-1.4 stopped, then a slow own write");
    const rel = `${p.folder}/stop-then-write.bin`;
    const hold = holdAt("copy", file);
    const own = holdOwnWrite(rel);
    const ctl = new AbortController();
    const copying = withSourceStop(ctl.signal, () => kit.repo.mutate(p.id, STORE, (tx) => tx.copyFile(file, rel)));
    const done = settledFlag(copying);
    await within(hold.reached, 10_000, "the copy to reach the seam");
    ctl.abort(new Error("the caller's own stop"));
    expect(clock.armed()).toBe(1); // the held read's own limit
    hold.release();
    await within(own.reached, 10_000, "the copy's own write to be held");
    await turns();
    expect(clock.armed()).toBe(0); // the limit that ran was cleared when the copy turned to its own write
    wclock.advance(31_000);
    await turns();
    expect(clock.armed()).toBe(0);
    expect(done.settled).toBe(false);
    const before = clock.arms.length;
    own.release();
    expect((await within(copying, 10_000, "the copy")).bytes).toBeGreaterThan(0);
    expect(clock.arms.slice(before)).toEqual([SOURCE_STALL_MS]);
    expect(calls).toEqual([]);
  });

  it.skipIf(!posix)("a copy with no stop inside a change is never reported, and stopSourceWait has nothing to stop", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const fifo = await makeFifo("no-stop.pdf");
    const dest = join(kit.lib.root, p.folder, "no-stop.bin");
    let turnStop: AbortSignal | undefined;
    // As the transaction's backup of a library file (txn.ts `replaced`): copyFileAtomic with no stop, inside a change.
    const copying = kit.repo.mutate(p.id, STORE, async (tx) => {
      turnStop = tx.sourceStop();
      return copyFileAtomic(fifo, dest);
    });
    const w = await openWriter(fifo); // completes once the copy's read has opened the FIFO
    await turns();
    wclock.advance(10 * SOURCE_STALL_MS);
    expect(calls).toEqual([]);
    expect(kit.repo.sourceWait()).toBeUndefined();
    expect(wclock.armed()).toBe(0);
    expect(kit.repo.stopSourceWait("any-id")).toBe(false);
    expect(turnStop).toBeDefined();
    expect(turnStop!.aborted).toBe(false);
    expect(clock.armed()).toBe(0);
    await w.write(Buffer.from("late"));
    await w.close();
    expect((await within(copying, 10_000, "the copy")).bytes).toBe(4);
    expect(calls).toEqual([]);
  });

  it.skipIf(!posix)("after a stop, a chunk re-arms a full 30 s from that chunk: stop at 10 s gives 20 000, a chunk at 15 s gives 30 000; the copy finishes", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const fifo = await makeFifo("rearm.pdf");
    const rel = `${p.folder}/rearm.bin`;
    const dir = join(kit.lib.root, p.folder);
    const ctl = new AbortController();
    const copying = withSourceStop(ctl.signal, () => kit.repo.mutate(p.id, STORE, (tx) => tx.copyFile(fifo, rel)));
    const w = await openWriter(fifo);
    await turns();
    wclock.advance(10_000);
    ctl.abort(new Error("the caller's own stop"));
    expect(clock.arms).toEqual([20_000]);
    expect(clock.armed()).toBe(1);
    wclock.advance(5_000);
    const chunk = Buffer.from("a chunk at 15 s");
    await w.write(chunk);
    await until(async () => (await tempBytes(dir)) >= chunk.length, "the chunk to be written");
    await turns();
    expect(clock.arms.length).toBeGreaterThan(1);
    expect(clock.arms.slice(1)).toEqual(clock.arms.slice(1).map(() => SOURCE_STALL_MS));
    expect(clock.armed()).toBe(1);
    await w.close();
    expect((await within(copying, 10_000, "the copy")).bytes).toBe(chunk.length);
  });

  it.skipIf(!posix)("a copy that answers every 29 s for ten rounds after a stop is never given up", async () => {
    sourceTest.clock = wclock; // the stall limit on the same virtual time as the silence
    const p = await makeProject(kit, OPEN_GOV);
    const fifo = await makeFifo("slow-after-stop.pdf");
    const rel = `${p.folder}/slow-after-stop.bin`;
    const dir = join(kit.lib.root, p.folder);
    const ctl = new AbortController();
    const copying = withSourceStop(ctl.signal, () => kit.repo.mutate(p.id, STORE, (tx) => tx.copyFile(fifo, rel)));
    const done = settledFlag(copying);
    const w = await openWriter(fifo);
    await turns();
    ctl.abort(new Error("the caller's own stop"));
    let sent = 0;
    for (let i = 0; i < 10; i++) {
      wclock.advance(29_000);
      await turns();
      expect(done.settled).toBe(false);
      const chunk = Buffer.alloc(1_000, i + 1);
      await w.write(chunk);
      sent += chunk.length;
      await until(async () => (await tempBytes(dir)) >= sent, `chunk ${i} to be copied`);
      await turns();
    }
    await w.close();
    expect((await within(copying, 10_000, "the answering copy")).bytes).toBe(sent);
    expect(calls).toEqual([]);
  }, 60_000);
});
