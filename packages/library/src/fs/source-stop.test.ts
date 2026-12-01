/**
 * FR-780 (R715): the means to stop WAITING for a read of a source file that may never answer. `abandonable` gives the
 * read up at once when its stop aborts; `stallable` only once the stop has aborted AND the clock has run out
 * (SOURCE_STALL_MS). A read given up keeps running in its thread: it stays registered for its folder until it settles,
 * and its late answer goes to `onLate`. No real stalled mount and no real timer: the seam `sourceTest`.
 */
import { join } from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { OPEN_GOV, makeKit, makeProject } from "../export/test-kit.js";
import { importChange } from "../repo/repo.js";
import {
  SOURCE_STALL_MS,
  SourceAbandonedError,
  SourceFolderNotAnsweringError,
  abandonReason,
  abandonable,
  abandonedReadsOutstanding,
  currentSourceStop,
  sourceFolderOutstanding,
  sourceReadsOutstandingUnder,
  sourceTest,
  stallable,
  waitClock,
  withSourceStop,
  type SourceClock,
  type WaitClock,
} from "./source-stop.js";

const STORE = { action: "store" as const, store: { identifiable: false, hasLocation: false } };

/** A clock whose armed timers run only on `fire()`. */
function manualClock(): SourceClock & { fire(): void; armed(): number } {
  const timers = new Map<number, () => void>();
  let n = 0;
  return {
    setTimeout(fn) {
      timers.set(++n, fn);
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

/** A promise held until `release`; released in any case when the test ends. */
function held<T>(): { promise: Promise<T>; release(v: T): void } {
  let release!: (v: T) => void;
  const promise = new Promise<T>((r) => (release = r));
  onTestFinished(() => release(undefined as T));
  return { promise, release: (v) => release(v) };
}

const turns = async (n = 3) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

afterEach(() => {
  sourceTest.before = undefined;
  sourceTest.clock = undefined;
});

describe("the stop of a source read (FR-780)", () => {
  it("the stall limit is thirty seconds, and the errors say so in plain words", () => {
    expect(SOURCE_STALL_MS).toBe(30_000);
    const e = new SourceAbandonedError("why", "copy");
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe("SourceAbandonedError");
    expect(e.message).toBe("A file being brought in was let go before it answered.");
    const f = new SourceFolderNotAnsweringError();
    expect(f.name).toBe("SourceFolderNotAnsweringError");
    expect(f.message).toBe("The folder did not answer.");
    const cause = new Error("locked");
    expect(abandonReason(new SourceAbandonedError(cause, "hash"))).toBe(cause);
    const plain = abandonReason(new SourceAbandonedError("no error", "hash"));
    expect(plain).toBeInstanceOf(Error);
    expect(plain.name).toBe("AbortError");
  });

  it("abandonable: a stop while the read is held rejects at once with SourceAbandonedError carrying the stop's reason and step; the late answer goes to onLate", async () => {
    const read = held<string>();
    const ctl = new AbortController();
    const onLate = vi.fn();
    const onAbandon = vi.fn();
    const path = join("/nowhere", "held-a", "paper.pdf");
    const p = abandonable(ctl.signal, "hash", path, () => read.promise, { onLate, onAbandon });
    await turns();
    const reason = { why: "stopped" };
    ctl.abort(reason);
    const err = await p.then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(SourceAbandonedError);
    expect((err as SourceAbandonedError).reason).toBe(reason);
    expect((err as SourceAbandonedError).step).toBe("hash");
    expect(onAbandon).toHaveBeenCalledTimes(1);
    expect(onLate).not.toHaveBeenCalled();
    read.release("late value");
    await sourceReadsOutstandingUnder(join("/nowhere", "held-a"));
    expect(onLate).toHaveBeenCalledTimes(1);
    expect(onLate).toHaveBeenCalledWith("late value");
  });

  it("abandonable: a read that answers before any stop returns its value, and its abort listener is removed", async () => {
    const ctl = new AbortController();
    const add = vi.spyOn(ctl.signal, "addEventListener");
    const remove = vi.spyOn(ctl.signal, "removeEventListener");
    expect(await abandonable(ctl.signal, "stat", "/nowhere/x", async () => 7)).toBe(7);
    expect(add).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove.mock.calls[0]![1]).toBe(add.mock.calls[0]![1]);
    ctl.abort();
    expect(abandonedReadsOutstanding()).toBe(0);
  });

  it("abandonable: an already aborted stop starts no read", async () => {
    const op = vi.fn(async () => 1);
    const before = vi.fn(async () => {});
    sourceTest.before = before;
    const reason = new Error("closing");
    await expect(abandonable(AbortSignal.abort(reason), "sniff", "/nowhere/y", op)).rejects.toMatchObject({ name: "SourceAbandonedError", reason, step: "sniff" });
    expect(op).toHaveBeenCalledTimes(0);
    expect(before).toHaveBeenCalledTimes(0);
    expect(abandonedReadsOutstanding()).toBe(0);
  });

  it("abandonable: the seam holds the read before the operation starts; a late rejection and a failing onLate are swallowed", async () => {
    const gate = held<void>();
    sourceTest.before = vi.fn(async () => gate.promise);
    const op = vi.fn(async () => {
      throw new Error("late failure");
    });
    const ctl = new AbortController();
    const p = abandonable(ctl.signal, "metadata", "/nowhere/held-b/f.pdf", op, {
      onLate: () => {
        throw new Error("never");
      },
    });
    await turns();
    expect(sourceTest.before).toHaveBeenCalledWith("metadata", "/nowhere/held-b/f.pdf");
    expect(op).not.toHaveBeenCalled();
    ctl.abort();
    await expect(p).rejects.toBeInstanceOf(SourceAbandonedError);
    gate.release();
    await sourceReadsOutstandingUnder("/nowhere/held-b");
    expect(abandonedReadsOutstanding()).toBe(0);
  });

  it("stallable: a held read is given up only when the clock fires after the stop", async () => {
    const clock = manualClock();
    sourceTest.clock = clock;
    const read = held<number>();
    const ctl = new AbortController();
    let settled = false;
    const p = stallable(ctl.signal, "copy", "/nowhere/held-c/v.mov", () => read.promise);
    p.then(
      () => (settled = true),
      () => (settled = true),
    );
    await turns();
    expect(clock.armed()).toBe(0); // no limit at all before a stop
    ctl.abort(new Error("lock"));
    expect(clock.armed()).toBe(1);
    await turns();
    expect(settled).toBe(false);
    clock.fire();
    await expect(p).rejects.toMatchObject({ name: "SourceAbandonedError", step: "copy" });
    expect(abandonedReadsOutstanding()).toBe(1);
    read.release(1);
    await sourceReadsOutstandingUnder("/nowhere/held-c");
    expect(abandonedReadsOutstanding()).toBe(0);
  });

  it("stallable: a read that answers after the stop and before the clock fires returns its value", async () => {
    const clock = manualClock();
    sourceTest.clock = clock;
    const read = held<string>();
    const ctl = new AbortController();
    const p = stallable(ctl.signal, "copy", "/nowhere/z", () => read.promise);
    await turns();
    ctl.abort();
    expect(clock.armed()).toBe(1);
    read.release("answered");
    expect(await p).toBe("answered");
    expect(clock.armed()).toBe(0); // its timer is cleared
    clock.fire();
    expect(abandonedReadsOutstanding()).toBe(0);
  });

  it("stallable: an already aborted stop still runs the read, under the limit", async () => {
    const clock = manualClock();
    sourceTest.clock = clock;
    const op = vi.fn(async () => "ok");
    expect(await stallable(AbortSignal.abort(), "open", "/nowhere/w", op)).toBe("ok");
    expect(op).toHaveBeenCalledTimes(1);
    expect(clock.armed()).toBe(0);
  });

  it("an abandoned read is outstanding for its folder until it settles", async () => {
    const dir = join("/nowhere", "share", "papers");
    const read = held<void>();
    const ctl = new AbortController();
    const p = abandonable(ctl.signal, "hash", join(dir, "paper.pdf"), () => read.promise);
    expect(sourceFolderOutstanding(join(dir, "other.pdf"))).toBe(false); // in flight is not abandoned
    ctl.abort();
    await expect(p).rejects.toBeInstanceOf(SourceAbandonedError);
    expect(sourceFolderOutstanding(join(dir, "other.pdf"))).toBe(true);
    expect(sourceFolderOutstanding(join("/nowhere", "share", "photos", "other.pdf"))).toBe(false);
    expect(sourceFolderOutstanding(join(dir, "sub", "other.pdf"))).toBe(false);
    expect(abandonedReadsOutstanding()).toBe(1);
    expect(sourceReadsOutstandingUnder(join("/nowhere", "elsewhere"))).toBeUndefined();
    const under = sourceReadsOutstandingUnder(join("/nowhere", "share"));
    expect(under).toBeDefined();
    let resolved = false;
    void under!.then(() => (resolved = true));
    await turns();
    expect(resolved).toBe(false);
    read.release();
    await under;
    expect(abandonedReadsOutstanding()).toBe(0);
    expect(sourceFolderOutstanding(join(dir, "other.pdf"))).toBe(false);
    expect(sourceReadsOutstandingUnder(join("/nowhere", "share"))).toBeUndefined();
  });

  it("withSourceStop: the stop is seen inside a write-queue turn begun in its scope, not in one begun outside", async () => {
    const kit = await makeKit("ao-source-stop-");
    onTestFinished(() => kit.close());
    const p = await makeProject(kit, OPEN_GOV);
    const ctl = new AbortController();
    const gate = held<void>();
    let entered!: () => void;
    const inside = new Promise<void>((r) => (entered = r));
    const scoped = withSourceStop(ctl.signal, () =>
      importChange(
        kit.repo,
        p.id,
        STORE,
        async () => {
          entered();
          await gate.promise;
          return currentSourceStop();
        },
        { op: "test.scoped" },
      ),
    );
    await inside;
    // Begun outside while the scoped turn runs: it waits behind it and must not see its stop.
    const outside = importChange(kit.repo, p.id, STORE, async () => currentSourceStop(), { op: "test.outside" });
    expect(currentSourceStop()).toBeUndefined();
    gate.release();
    expect(await scoped).toBe(ctl.signal);
    expect(await outside).toBeUndefined();
    // Without a stop, an outer one stays in force.
    expect(await withSourceStop(ctl.signal, () => withSourceStop(undefined, async () => currentSourceStop()))).toBe(ctl.signal);
  });

  it("sourceTest is ignored unless NODE_ENV is test", async () => {
    const before = vi.fn(async () => {});
    sourceTest.before = before;
    const was = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = "production";
      expect(await abandonable(new AbortController().signal, "stat", "/nowhere/p", async () => 1)).toBe(1);
      expect(await stallable(new AbortController().signal, "copy", "/nowhere/p", async () => 2)).toBe(2);
    } finally {
      process.env.NODE_ENV = was;
    }
    expect(before).toHaveBeenCalledTimes(0);
  });

  it("sourceTest.waitClock is honoured only when NODE_ENV is exactly test; otherwise the monotonic clock (R47, R735 2)", () => {
    const fake: WaitClock = { now: () => -42, setTimeout: () => 0, clearTimeout: () => {} };
    sourceTest.waitClock = fake;
    onTestFinished(() => {
      sourceTest.waitClock = undefined;
    });
    const was = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = "test";
      expect(waitClock()).toBe(fake);
      for (const env of ["production", "development", "TEST", "test ", ""]) {
        process.env.NODE_ENV = env;
        const c = waitClock();
        expect(c).not.toBe(fake);
        const a = performance.now();
        const v = c.now();
        const b = performance.now();
        expect(v).toBeGreaterThanOrEqual(a);
        expect(v).toBeLessThanOrEqual(b);
      }
    } finally {
      process.env.NODE_ENV = was;
    }
  });
});
