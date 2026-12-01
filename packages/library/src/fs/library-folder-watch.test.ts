/**
 * FR-786 (R758): a probe of the library's own folder. Every LIBRARY_PROBE_EVERY_MS it asks for the `stat` of
 * `<library>/library.json`, one at a time; a probe in flight for SOURCE_STALL_MS makes the folder "not answering", and its
 * answer (or an error, which is an answer) clears it. A tick that finds the probe 30 s in flight first lets the pending
 * answers run once (`defer`): a busy thread is not a silent folder (R758 3). No real stalled mount and no real timer: an
 * injected `stat` and a manual clock; the last test uses Vitest's fake timers for the default clock.
 */
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { SOURCE_STALL_MS } from "./source-stop.js";
import { LIBRARY_PROBE_EVERY_MS, watchLibraryFolder, type FolderWatchClock } from "./library-folder-watch.js";

const ROOT = join("/", "nowhere", "library");

/** Lets every answer that is already waiting run (microtasks and the I/O turn). */
const settle = () => new Promise<void>((r) => setImmediate(r));

/**
 * A clock that holds `now` and fires the interval only on `tick()`. `tick()` moves the time on by one interval, runs
 * the tick, then (as `setImmediate` would) lets waiting answers run before the deferred checks. `fireOnly()` runs the
 * tick alone, so a test can release a probe in the same turn, before `runDeferred()`.
 */
function manualClock() {
  let now = 0;
  let fn: (() => void) | undefined;
  let cleared = false;
  const deferred: Array<() => void> = [];
  const clock: FolderWatchClock = {
    setInterval(f, ms) {
      expect(ms).toBe(LIBRARY_PROBE_EVERY_MS);
      fn = f;
      return 1;
    },
    clearInterval(h) {
      expect(h).toBe(1);
      cleared = true;
    },
    now: () => now,
    defer(f) {
      deferred.push(f);
    },
  };
  const runDeferred = () => {
    for (const f of deferred.splice(0)) f();
  };
  return {
    clock,
    get now() {
      return now;
    },
    set now(t: number) {
      now = t;
    },
    cleared: () => cleared,
    /** The interval's function, even after it was cleared (to show a stray tick does nothing). */
    raw: () => fn!,
    fireOnly() {
      if (!cleared) fn!();
    },
    runDeferred,
    async tick() {
      now += LIBRARY_PROBE_EVERY_MS;
      if (!cleared) fn!();
      await settle();
      runDeferred();
      await settle();
    },
  };
}

/** A `stat` whose every call is held until the test answers or rejects it; all are released when the test ends. */
function heldStat() {
  const pending: Array<{ resolve: (v: unknown) => void; reject: (e: unknown) => void }> = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const paths: string[] = [];
  const stat = vi.fn((path: string) => {
    paths.push(path);
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    return new Promise<unknown>((resolve, reject) => {
      pending.push({
        resolve: (v) => {
          inFlight--;
          resolve(v);
        },
        reject: (e) => {
          inFlight--;
          reject(e);
        },
      });
    });
  });
  const releaseAll = () => {
    for (const p of pending.splice(0)) p.resolve({});
  };
  onTestFinished(releaseAll);
  return {
    stat,
    paths,
    maxInFlight: () => maxInFlight,
    inFlight: () => inFlight,
    answer() {
      const p = pending.shift();
      if (!p) throw new Error("no probe in flight");
      p.resolve({ isFile: () => true });
    },
    fail(code: string) {
      const p = pending.shift();
      if (!p) throw new Error("no probe in flight");
      p.reject(Object.assign(new Error(code), { code }));
    },
    releaseAll,
  };
}

/**
 * Records every uncaught exception and unhandled rejection while the test runs (Vitest's own handlers still see them
 * too and fail the run). The listeners are removed when the test ends.
 */
function strayErrors(): unknown[] {
  const seen: unknown[] = [];
  const onError = (e: unknown) => seen.push(e);
  process.on("uncaughtException", onError);
  process.on("unhandledRejection", onError);
  onTestFinished(() => {
    process.off("uncaughtException", onError);
    process.off("unhandledRejection", onError);
  });
  return seen;
}

function setup() {
  const c = manualClock();
  const s = heldStat();
  const calls: boolean[] = [];
  const w = watchLibraryFolder(ROOT, (silent) => calls.push(silent), { stat: s.stat, clock: c.clock });
  onTestFinished(() => w.stop());
  return { c, s, w, calls };
}

describe("watchLibraryFolder (FR-786)", () => {
  it("a folder that answers every probe is never silent, and at most one stat is in flight", async () => {
    const { c, s, w, calls } = setup();
    try {
      for (let i = 0; i < 20; i++) {
        await c.tick();
        s.answer();
        await settle();
      }
      expect(calls).toEqual([]);
      expect(w.silent()).toBe(false);
      expect(s.stat).toHaveBeenCalledTimes(20);
      expect(s.maxInFlight()).toBe(1);
      expect(new Set(s.paths)).toEqual(new Set([join(ROOT, "library.json")]));
    } finally {
      s.releaseAll();
    }
  });

  it("a probe held for 30 s makes the folder silent once; its answer clears it; a second hold is a second report", async () => {
    const { c, s, w, calls } = setup();
    try {
      await c.tick(); // the probe starts at 5 s
      const started = c.now;
      while (c.now - started < SOURCE_STALL_MS) {
        expect(calls).toEqual([]);
        await c.tick();
      }
      expect(calls).toEqual([true]);
      expect(w.silent()).toBe(true);
      for (let i = 0; i < 10; i++) await c.tick();
      expect(calls).toEqual([true]);
      expect(s.stat).toHaveBeenCalledTimes(1);

      s.answer();
      await settle();
      expect(calls).toEqual([true, false]);
      expect(w.silent()).toBe(false);

      await c.tick(); // a new probe, held again
      expect(s.stat).toHaveBeenCalledTimes(2);
      const again = c.now;
      while (c.now - again < SOURCE_STALL_MS) {
        expect(calls).toEqual([true, false]);
        await c.tick();
      }
      expect(calls).toEqual([true, false, true]);
      expect(w.silent()).toBe(true);
    } finally {
      s.releaseAll();
    }
  });

  it("a probe held 29 s and then answered never makes it silent", async () => {
    const { c, s, w, calls } = setup();
    try {
      await c.tick();
      const started = c.now;
      c.now = started + SOURCE_STALL_MS - 1_000 - LIBRARY_PROBE_EVERY_MS;
      await c.tick(); // at 29 s in flight
      expect(c.now - started).toBe(29_000);
      expect(calls).toEqual([]);
      s.answer();
      await settle();
      for (let i = 0; i < 20; i++) {
        await c.tick();
        s.answer();
        await settle();
      }
      expect(calls).toEqual([]);
      expect(w.silent()).toBe(false);
    } finally {
      s.releaseAll();
    }
  });

  it.each(["ENOENT", "EIO"])("an error from the stat is an answer (%s)", async (code) => {
    // A rejection at 31 s: silent, then cleared.
    {
      const { c, s, calls } = setup();
      try {
        await c.tick();
        const started = c.now;
        c.now = started + 31_000 - LIBRARY_PROBE_EVERY_MS;
        await c.tick();
        expect(calls).toEqual([true]);
        s.fail(code);
        await settle();
        expect(calls).toEqual([true, false]);
      } finally {
        s.releaseAll();
      }
    }
    // A rejection at 1 s: no call, and the next ticks probe again.
    {
      const { c, s, w, calls } = setup();
      try {
        await c.tick();
        c.now += 1_000;
        s.fail(code);
        await settle();
        for (let i = 0; i < 10; i++) {
          await c.tick();
          s.answer();
          await settle();
        }
        expect(calls).toEqual([]);
        expect(w.silent()).toBe(false);
        expect(s.stat).toHaveBeenCalledTimes(11);
      } finally {
        s.releaseAll();
      }
    }
  });

  it("while one probe is held, further ticks start no second stat", async () => {
    const { c, s } = setup();
    try {
      for (let i = 0; i < 20; i++) await c.tick();
      expect(s.stat).toHaveBeenCalledTimes(1);
      expect(s.maxInFlight()).toBe(1);
    } finally {
      s.releaseAll();
    }
  });

  it("a probe whose answer is already waiting when the 30 s tick runs is not silence (R758 3)", async () => {
    const { c, s, w, calls } = setup();
    try {
      await c.tick();
      const started = c.now;
      c.now = started + SOURCE_STALL_MS; // the thread was busy: the next tick runs 30 s after the probe began
      c.fireOnly();
      s.answer(); // the disk answered long ago; its answer runs in the same turn, before the deferred check
      await settle();
      c.runDeferred();
      await settle();
      expect(calls).toEqual([]);
      expect(w.silent()).toBe(false);
      // The watch goes on: the next tick probes again.
      await c.tick();
      expect(s.stat).toHaveBeenCalledTimes(2);
    } finally {
      s.releaseAll();
    }
  });

  it("stop(): no tick runs; a held probe released after stop calls nothing", async () => {
    const { c, s, w, calls } = setup();
    try {
      await c.tick();
      const started = c.now;
      while (c.now - started < SOURCE_STALL_MS) await c.tick();
      expect(calls).toEqual([true]);
      w.stop();
      expect(c.cleared()).toBe(true);
      expect(w.silent()).toBe(false); // a stopped watch claims nothing
      s.answer();
      await settle();
      expect(calls).toEqual([true]);
      // A stray tick after stop (the interval's function called anyway) starts no stat and reports nothing.
      c.raw()();
      await settle();
      c.runDeferred();
      expect(s.stat).toHaveBeenCalledTimes(1);
      expect(calls).toEqual([true]);
      expect(w.silent()).toBe(false);
    } finally {
      s.releaseAll();
    }
  });

  it("stop() between the 30 s tick and its deferred check reports nothing", async () => {
    const { c, s, w, calls } = setup();
    try {
      await c.tick();
      c.now += SOURCE_STALL_MS;
      c.fireOnly();
      w.stop();
      c.runDeferred();
      await settle();
      expect(calls).toEqual([]);
      expect(w.silent()).toBe(false);
    } finally {
      s.releaseAll();
    }
  });

  it("a stat that throws at once is an answer: no silence, and the next tick probes again", async () => {
    const c = manualClock();
    const s = heldStat();
    let first = true;
    const stat = vi.fn((path: string) => {
      if (first) {
        first = false;
        throw new Error("thrown at once");
      }
      return s.stat(path);
    });
    const calls: boolean[] = [];
    const w = watchLibraryFolder(ROOT, (silent) => calls.push(silent), { stat, clock: c.clock });
    try {
      await c.tick(); // the first probe throws at once
      c.now += 31_000 - LIBRARY_PROBE_EVERY_MS;
      await c.tick(); // 31 s later: not "in flight", so a new probe starts
      expect(stat).toHaveBeenCalledTimes(2);
      expect(calls).toEqual([]);
      expect(w.silent()).toBe(false);
    } finally {
      w.stop();
      s.releaseAll();
    }
  });

  it("an onChange(true) that throws escapes not the deferred check; the watch goes on (manual clock)", async () => {
    const strays = strayErrors();
    const c = manualClock();
    const s = heldStat();
    const calls: boolean[] = [];
    const w = watchLibraryFolder(
      ROOT,
      (silent) => {
        calls.push(silent);
        if (silent) throw new Error("listener fault");
      },
      { stat: s.stat, clock: c.clock },
    );
    try {
      await c.tick();
      const started = c.now;
      while (c.now - started < SOURCE_STALL_MS) await c.tick(); // the deferred check runs inside tick(): a throw would fail here
      expect(calls).toEqual([true]);
      expect(w.silent()).toBe(true);
      s.answer();
      await settle();
      expect(calls).toEqual([true, false]);
      expect(w.silent()).toBe(false);
      expect(strays).toEqual([]);
    } finally {
      w.stop();
      s.releaseAll();
    }
  });

  it("an onChange(false) that throws in the settle is no unhandled rejection; the next tick probes again", async () => {
    const strays = strayErrors();
    const c = manualClock();
    const s = heldStat();
    const calls: boolean[] = [];
    const w = watchLibraryFolder(
      ROOT,
      (silent) => {
        calls.push(silent);
        if (!silent) throw new Error("listener fault");
      },
      { stat: s.stat, clock: c.clock },
    );
    try {
      await c.tick();
      const started = c.now;
      while (c.now - started < SOURCE_STALL_MS) await c.tick();
      expect(calls).toEqual([true]);
      s.answer();
      await settle();
      await settle();
      expect(calls).toEqual([true, false]);
      expect(w.silent()).toBe(false);
      expect(strays).toEqual([]);
      await c.tick();
      expect(s.stat).toHaveBeenCalledTimes(2);
    } finally {
      w.stop();
      s.releaseAll();
    }
  });

  it("without a clock, a throwing onChange escapes neither the setImmediate check nor the settle", async () => {
    const strays = strayErrors();
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
    const s = heldStat();
    const calls: boolean[] = [];
    const w = watchLibraryFolder(
      ROOT,
      (silent) => {
        calls.push(silent);
        throw new Error("listener fault");
      },
      { stat: s.stat },
    );
    try {
      await vi.advanceTimersByTimeAsync(LIBRARY_PROBE_EVERY_MS); // the probe starts
      await vi.advanceTimersByTimeAsync(SOURCE_STALL_MS);
      await settle(); // the real setImmediate check runs
      await settle();
      expect(calls).toEqual([true]);
      expect(w.silent()).toBe(true);
      s.answer();
      await settle();
      await settle();
      expect(calls).toEqual([true, false]);
      expect(w.silent()).toBe(false);
      expect(strays).toEqual([]);
    } finally {
      w.stop();
      s.releaseAll();
      vi.useRealTimers();
    }
  });

  it("without a clock, the time is the monotonic one", async () => {
    // The interval and `performance` are fake; `setImmediate` (the deferral, R758 3) and `Date` stay real.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
    const s = heldStat();
    const calls: boolean[] = [];
    const realNow = Date.now.bind(Date);
    const w = watchLibraryFolder(ROOT, (silent) => calls.push(silent), { stat: s.stat });
    try {
      await vi.advanceTimersByTimeAsync(LIBRARY_PROBE_EVERY_MS); // the probe starts
      expect(s.stat).toHaveBeenCalledTimes(1);
      const year = 366 * 24 * 3600 * 1000;
      vi.spyOn(Date, "now").mockImplementation(() => realNow() + year);
      try {
        await vi.advanceTimersByTimeAsync(SOURCE_STALL_MS - LIBRARY_PROBE_EVERY_MS);
        await settle();
        expect(calls).toEqual([]); // 25 s on the fake interval: not silent, whatever the wall clock says
        await vi.advanceTimersByTimeAsync(LIBRARY_PROBE_EVERY_MS);
        await settle();
        expect(calls).toEqual([true]); // 30 s on the monotonic clock
      } finally {
        vi.mocked(Date.now).mockRestore();
      }
    } finally {
      w.stop();
      s.releaseAll();
      vi.useRealTimers();
    }
  });

  it("without a clock, the 30 s check waits for an answer already queued before it (setImmediate, R758 3)", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
    const s = heldStat();
    const calls: boolean[] = [];
    const w = watchLibraryFolder(ROOT, (silent) => calls.push(silent), { stat: s.stat });
    try {
      await vi.advanceTimersByTimeAsync(LIBRARY_PROBE_EVERY_MS); // the probe starts
      await vi.advanceTimersByTimeAsync(SOURCE_STALL_MS - LIBRARY_PROBE_EVERY_MS);
      expect(calls).toEqual([]);
      // The disk's answer is already queued (a real `setImmediate`) when the 30 s tick runs, synchronously, after it.
      setImmediate(() => s.answer());
      vi.advanceTimersByTime(LIBRARY_PROBE_EVERY_MS);
      await settle();
      await settle();
      expect(calls).toEqual([]);
      expect(w.silent()).toBe(false);
    } finally {
      w.stop();
      s.releaseAll();
      vi.useRealTimers();
    }
  });
});
