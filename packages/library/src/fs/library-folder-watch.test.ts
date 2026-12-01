/**
 * FR-786 (R758): a probe of the library's own folder. Every LIBRARY_PROBE_EVERY_MS it asks for the `stat` of
 * `<library>/library.json`, one at a time; a probe in flight for SOURCE_STALL_MS makes the folder "not answering", and its
 * answer (or an error, which is an answer) clears it. A tick that finds the probe 30 s in flight first lets the pending
 * answers run once (`defer`): a busy thread is not a silent folder (R758 3). No real stalled mount and no real timer: an
 * injected `stat` and a manual clock; the last test uses Vitest's fake timers for the default clock.
 */
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { HEARTBEAT_MS, ReadOnlyLibraryError, createLibrary, markOffline } from "../index.js";
import { openTestRepo } from "../repo/testing.js";
import { SOURCE_STALL_MS } from "./source-stop.js";
import {
  LIBRARY_PROBE_EVERY_MS,
  NO_VERDICT_CODES,
  folderAnswerOf,
  watchLibraryFolder,
  type FolderAnswer,
  type FolderWatchClock,
} from "./library-folder-watch.js";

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
    answerWith(v: unknown) {
      const p = pending.shift();
      if (!p) throw new Error("no probe in flight");
      p.resolve(v);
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

/**
 * FR-795 (R759 2, 3, 11): each settled probe is handed to `onAnswer`, classified. `there`: library.json is a file (or a
 * resolved value that says nothing, as T1's tests give). `gone`: any error code that is not process-local, or a
 * library.json that is not a file (`NOTFILE`). `no-verdict`: a process-local code, or an error with no code.
 */
/**
 * Waits for a state that only the REAL file system brings about (its `stat` runs on libuv's thread pool, which a loaded
 * machine may hold for a long time). It polls the true state with no sleep, and its deadline (60 s, inside the test's
 * own 120 s) is one that load does not reach: it only ends a run that would otherwise hang.
 */
const realDisk = (check: () => void) => vi.waitFor(check, { timeout: 60_000, interval: 5 });
const REAL_DISK_TEST_MS = 120_000;

describe("watchLibraryFolder: what each probe found (FR-795)", () => {
  function setupA(onAnswer?: (a: FolderAnswer) => void) {
    const c = manualClock();
    const s = heldStat();
    const log: Array<FolderAnswer | boolean> = [];
    const w = watchLibraryFolder(ROOT, (silent) => log.push(silent), {
      stat: s.stat,
      clock: c.clock,
      onAnswer: (a) => {
        log.push(a);
        onAnswer?.(a);
      },
    });
    onTestFinished(() => w.stop());
    return { c, s, w, log };
  }

  it("a file is there", async () => {
    const { c, s, log } = setupA();
    try {
      await c.tick();
      s.answer();
      await settle();
      expect(log).toEqual([{ kind: "there" }]);
      expect(folderAnswerOf({ ok: true, value: { isFile: () => true } })).toEqual({ kind: "there" });
      expect(folderAnswerOf({ ok: true, value: undefined })).toEqual({ kind: "there" });
      expect(folderAnswerOf({ ok: true, value: {} })).toEqual({ kind: "there" });
    } finally {
      s.releaseAll();
    }
  });

  it.each(["ENOENT", "ENOTDIR", "EIO", "ENXIO", "ENOTCONN", "ESTALE", "ETIMEDOUT", "EACCES", "EPERM"])("%s is gone with its code", async (code) => {
    const { c, s, w, log } = setupA();
    try {
      await c.tick();
      s.fail(code);
      await settle();
      expect(log).toEqual([{ kind: "gone", code }]);
      expect(w.silent()).toBe(false);
      expect(NO_VERDICT_CODES.has(code)).toBe(false);
      expect(folderAnswerOf({ ok: false, error: Object.assign(new Error(code), { code }) })).toEqual({ kind: "gone", code });
    } finally {
      s.releaseAll();
    }
  });

  it.each(["EMFILE", "ENFILE", "ENOMEM", "EAGAIN", "EINTR", "EBUSY"])("%s is no verdict", async (code) => {
    const { c, s, log } = setupA();
    try {
      await c.tick();
      s.fail(code);
      await settle();
      expect(log).toEqual([{ kind: "no-verdict" }]);
      expect(NO_VERDICT_CODES.has(code)).toBe(true);
    } finally {
      s.releaseAll();
    }
  });

  it("the no-verdict codes are exactly the eight process-local ones (R759 3, amended in T4's fix round)", () => {
    expect([...NO_VERDICT_CODES].sort()).toEqual(["EAGAIN", "EBUSY", "ECANCELED", "EINTR", "EMFILE", "ENFILE", "ENOBUFS", "ENOMEM"]);
  });

  it.each(["ENOBUFS", "ECANCELED"])("%s (a fault of the system or the request, not of the disk) is no verdict", async (code) => {
    const { c, s, log } = setupA();
    try {
      await c.tick();
      s.fail(code);
      await settle();
      expect(log).toEqual([{ kind: "no-verdict" }]);
    } finally {
      s.releaseAll();
    }
  });

  it.each(["ERR_INVALID_ARG_TYPE", "ERR_INVALID_ARG_VALUE", "ERR_ACCESS_DENIED", "ERR_"])(
    "a code of Node's own (%s) is a fault of this process: no verdict",
    async (code) => {
      const { c, s, log } = setupA();
      try {
        await c.tick();
        s.fail(code);
        await settle();
        expect(log).toEqual([{ kind: "no-verdict" }]);
        expect(folderAnswerOf({ ok: false, error: Object.assign(new TypeError(code), { code }) })).toEqual({ kind: "no-verdict" });
      } finally {
        s.releaseAll();
      }
    },
  );

  it("an empty code is no code: no verdict", async () => {
    const { c, s, log } = setupA();
    try {
      await c.tick();
      s.fail("");
      await settle();
      expect(log).toEqual([{ kind: "no-verdict" }]);
      expect(folderAnswerOf({ ok: false, error: Object.assign(new Error("e"), { code: "" }) })).toEqual({ kind: "no-verdict" });
    } finally {
      s.releaseAll();
    }
  });

  it("an isFile that throws, or a getter isFile that throws, is no verdict: onAnswer once, onChange as before, nothing escapes", async () => {
    const strays = strayErrors();
    const throwing = {
      isFile: () => {
        throw new Error("isFile fault");
      },
    };
    const getter = Object.defineProperty({}, "isFile", {
      get: () => {
        throw new Error("getter fault");
      },
    });
    expect(folderAnswerOf({ ok: true, value: throwing })).toEqual({ kind: "no-verdict" });
    expect(folderAnswerOf({ ok: true, value: getter })).toEqual({ kind: "no-verdict" });
    // Through the watch: the first probe is held 30 s (silence), then resolves with the throwing isFile; the second
    // resolves with the throwing getter.
    const c = manualClock();
    const s = heldStat();
    const log: Array<FolderAnswer | boolean> = [];
    const w = watchLibraryFolder(ROOT, (x) => log.push(x), { stat: s.stat, clock: c.clock, onAnswer: (a) => log.push(a) });
    try {
      await c.tick();
      const started = c.now;
      while (c.now - started < SOURCE_STALL_MS) await c.tick();
      expect(log).toEqual([true]);
      s.answerWith(throwing);
      await settle();
      await settle();
      expect(log).toEqual([true, { kind: "no-verdict" }, false]);
      expect(w.silent()).toBe(false);
      await c.tick();
      s.answerWith(getter);
      await settle();
      await settle();
      expect(s.stat).toHaveBeenCalledTimes(2);
      expect(log).toEqual([true, { kind: "no-verdict" }, false, { kind: "no-verdict" }]);
      expect(strays).toEqual([]);
    } finally {
      w.stop();
      s.releaseAll();
    }
  });

  it("only an isFile that returns false says not a file: any other return is there", () => {
    for (const r of [true, 0, "", "no", null, undefined, 1, {}]) {
      expect(folderAnswerOf({ ok: true, value: { isFile: () => r } })).toEqual({ kind: "there" });
    }
    expect(folderAnswerOf({ ok: true, value: { isFile: () => false } })).toEqual({ kind: "gone", code: "NOTFILE" });
    expect(folderAnswerOf({ ok: true, value: { isFile: false } })).toEqual({ kind: "there" }); // not a function: says nothing
  });

  it("an error without a code is no verdict", async () => {
    const c = manualClock();
    const log: FolderAnswer[] = [];
    const stat = vi.fn(() => Promise.reject(new Error("no code")));
    const w = watchLibraryFolder(ROOT, () => {}, { stat, clock: c.clock, onAnswer: (a) => log.push(a) });
    try {
      await c.tick();
      expect(log).toEqual([{ kind: "no-verdict" }]);
      // A code that is not a string, a rejection that is not an error, and none at all.
      expect(folderAnswerOf({ ok: false, error: new Error("no code") })).toEqual({ kind: "no-verdict" });
      expect(folderAnswerOf({ ok: false, error: Object.assign(new Error("n"), { code: 5 }) })).toEqual({ kind: "no-verdict" });
      expect(folderAnswerOf({ ok: false, error: "a string" })).toEqual({ kind: "no-verdict" });
      expect(folderAnswerOf({ ok: false, error: undefined })).toEqual({ kind: "no-verdict" });
      expect(folderAnswerOf({ ok: false, error: null })).toEqual({ kind: "no-verdict" });
    } finally {
      w.stop();
    }
  });

  it("a stat that throws at once is classified like a rejection", async () => {
    const c = manualClock();
    const log: FolderAnswer[] = [];
    const stat = vi.fn(() => {
      throw Object.assign(new Error("thrown at once"), { code: "EIO" });
    });
    const w = watchLibraryFolder(ROOT, () => {}, { stat, clock: c.clock, onAnswer: (a) => log.push(a) });
    try {
      await c.tick();
      expect(log).toEqual([{ kind: "gone", code: "EIO" }]);
      await c.tick();
      expect(stat).toHaveBeenCalledTimes(2);
      expect(log).toEqual([
        { kind: "gone", code: "EIO" },
        { kind: "gone", code: "EIO" },
      ]);
    } finally {
      w.stop();
    }
  });

  it("library.json that is a folder is gone (NOTFILE)", async () => {
    const tmp = await mkdtemp(join(tmpdir(), "ao-folder-answer-"));
    onTestFinished(() => rm(tmp, { recursive: true, force: true }));
    await mkdir(join(tmp, "library.json"));
    const c = manualClock();
    const log: FolderAnswer[] = [];
    const w = watchLibraryFolder(tmp, () => {}, { clock: c.clock, onAnswer: (a) => log.push(a) });
    try {
      await c.tick();
      await realDisk(() => expect(log).toEqual([{ kind: "gone", code: "NOTFILE" }]));
      expect(folderAnswerOf({ ok: true, value: { isFile: () => false } })).toEqual({ kind: "gone", code: "NOTFILE" });
    } finally {
      w.stop();
    }
  }, REAL_DISK_TEST_MS);

  it("onAnswer once per settled probe; none after stop(); onChange as before", async () => {
    const { c, s, w, log } = setupA();
    try {
      await c.tick();
      s.answer();
      await settle();
      await c.tick();
      s.fail("ENOENT");
      await settle();
      await c.tick();
      s.fail("EMFILE");
      await settle();
      expect(log).toEqual([{ kind: "there" }, { kind: "gone", code: "ENOENT" }, { kind: "no-verdict" }]);

      // A held probe: no answer while it is held, silence after 30 s, then its answer BEFORE onChange(false).
      await c.tick();
      const started = c.now;
      while (c.now - started < SOURCE_STALL_MS) await c.tick();
      expect(log.slice(3)).toEqual([true]);
      s.fail("EIO");
      await settle();
      expect(log.slice(3)).toEqual([true, { kind: "gone", code: "EIO" }, false]);
      expect(s.stat).toHaveBeenCalledTimes(4);

      // A probe in flight at stop(): its later settle calls nothing.
      await c.tick();
      expect(s.stat).toHaveBeenCalledTimes(5);
      w.stop();
      s.answer();
      await settle();
      c.raw()();
      await settle();
      c.runDeferred();
      expect(log.slice(3)).toEqual([true, { kind: "gone", code: "EIO" }, false]);
      expect(s.stat).toHaveBeenCalledTimes(5);
    } finally {
      s.releaseAll();
    }
  });

  it("the real folder renamed away and back under the temp root: gone ENOENT, then there", async () => {
    const tmp = await mkdtemp(join(tmpdir(), "ao-folder-answer-"));
    onTestFinished(() => rm(tmp, { recursive: true, force: true }));
    const root = join(tmp, "Research");
    await mkdir(root);
    await writeFile(join(root, "library.json"), "{}");
    const c = manualClock();
    const log: FolderAnswer[] = [];
    const changes: boolean[] = [];
    const w = watchLibraryFolder(root, (x) => changes.push(x), { clock: c.clock, onAnswer: (a) => log.push(a) });
    try {
      await c.tick();
      await realDisk(() => expect(log).toEqual([{ kind: "there" }]));
      await rename(root, `${root}-away`);
      await c.tick();
      await realDisk(() => expect(log).toEqual([{ kind: "there" }, { kind: "gone", code: "ENOENT" }]));
      await rename(`${root}-away`, root);
      await c.tick();
      await realDisk(() => expect(log).toEqual([{ kind: "there" }, { kind: "gone", code: "ENOENT" }, { kind: "there" }]));
      expect(changes).toEqual([]);
    } finally {
      w.stop();
    }
  }, REAL_DISK_TEST_MS);

  it("an onAnswer that throws on a resolved probe disturbs nothing and escapes nowhere", async () => {
    const strays = strayErrors();
    const seen: FolderAnswer[] = [];
    const { c, s, w, log } = setupA((a) => {
      seen.push(a);
      throw new Error("listener fault");
    });
    try {
      await c.tick();
      const started = c.now;
      while (c.now - started < SOURCE_STALL_MS) await c.tick();
      expect(w.silent()).toBe(true);
      s.answer();
      await settle();
      await settle();
      expect(log).toEqual([true, { kind: "there" }, false]);
      expect(w.silent()).toBe(false);
      await c.tick(); // the next tick probes again
      expect(s.stat).toHaveBeenCalledTimes(2);
      s.answer();
      await settle();
      await settle();
      expect(seen).toEqual([{ kind: "there" }, { kind: "there" }]);
      expect(strays).toEqual([]);
    } finally {
      s.releaseAll();
    }
  });

  it("an onAnswer that throws on a rejected probe disturbs nothing and escapes nowhere", async () => {
    const strays = strayErrors();
    const { c, s, w, log } = setupA(() => {
      throw new Error("listener fault");
    });
    try {
      await c.tick();
      const started = c.now;
      while (c.now - started < SOURCE_STALL_MS) await c.tick();
      s.fail("ENOENT");
      await settle();
      await settle();
      expect(log).toEqual([true, { kind: "gone", code: "ENOENT" }, false]);
      expect(w.silent()).toBe(false);
      await c.tick();
      expect(s.stat).toHaveBeenCalledTimes(2);
      s.fail("EIO");
      await settle();
      await settle();
      expect(log).toEqual([true, { kind: "gone", code: "ENOENT" }, false, { kind: "gone", code: "EIO" }]);
      expect(strays).toEqual([]);
    } finally {
      s.releaseAll();
    }
  });

  it("an onAnswer that throws, without a clock, is no unhandled rejection from the settle", async () => {
    const strays = strayErrors();
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
    const s = heldStat();
    const log: FolderAnswer[] = [];
    const w = watchLibraryFolder(ROOT, () => {}, {
      stat: s.stat,
      onAnswer: (a) => {
        log.push(a);
        throw new Error("listener fault");
      },
    });
    try {
      await vi.advanceTimersByTimeAsync(LIBRARY_PROBE_EVERY_MS);
      s.answer();
      await settle();
      await settle();
      await vi.advanceTimersByTimeAsync(LIBRARY_PROBE_EVERY_MS);
      s.fail("ENOENT");
      await settle();
      await settle();
      expect(log).toEqual([{ kind: "there" }, { kind: "gone", code: "ENOENT" }]);
      expect(strays).toEqual([]);
    } finally {
      w.stop();
      s.releaseAll();
      vi.useRealTimers();
    }
  });
});

describe("markOffline from the package index (FR-795)", () => {
  /** A library under a fresh temp root whose heartbeat timers are held by the test; time is `clock.now`. */
  async function library(tmp: string) {
    const clock = { now: new Date("2026-12-01T10:00:00.000Z") };
    const timers: Array<{ fn: () => unknown; ms: number; cleared: boolean }> = [];
    const deps: Deps = {
      clock: () => clock.now,
      deviceId: "dev-A",
      hostname: "host-A",
      pid: 100,
      isPidAlive: () => true,
      appConfigDir: join(tmp, "config"),
      settleMs: 0,
      setInterval: (fn, ms) => {
        const t = { fn: fn as () => unknown, ms, cleared: false };
        timers.push(t);
        return t;
      },
      clearInterval: (h) => {
        (h as { cleared: boolean }).cleared = true;
      },
    };
    const root = join(tmp, "Libs", "Research");
    const lib = await createLibrary(root, "Research", deps);
    const repo = await openTestRepo(lib, new KeyRing(), { clock: () => clock.now, tz: "UTC", actor: "tester", scryptN: 2 ** 10 });
    /** Five heartbeat ticks, 30 s apart: 150 s of the fake clock. Each tick is run (also a cleared one: it must do nothing). */
    const fiveTicks = async () => {
      const hb = timers.filter((t) => t.ms === HEARTBEAT_MS);
      expect(hb).toHaveLength(1);
      for (let i = 0; i < 5; i++) {
        clock.now = new Date(clock.now.getTime() + HEARTBEAT_MS);
        await hb[0]!.fn();
      }
      return hb[0]!;
    };
    return { lib, repo, root, fiveTicks };
  }
  const GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
`;

  it("a change is refused with ReadOnlyLibraryError('offline'); with the folder renamed away, 5 heartbeat ticks over 150 s of the fake clock leave the reason 'offline', never 'locked-by-other-device'", async () => {
    const tmp = await mkdtemp(join(tmpdir(), "ao-mark-offline-"));
    onTestFinished(() => rm(tmp, { recursive: true, force: true }));

    // The control: without markOffline, the same five ticks with the folder away make it "locked by another device".
    const ctl = await library(join(tmp, "control"));
    await rename(ctl.root, `${ctl.root}-away`);
    try {
      await ctl.fiveTicks();
      expect(ctl.lib.readOnlyReason).toBe("locked-by-other-device");
    } finally {
      await rename(`${ctl.root}-away`, ctl.root);
      await ctl.lib.close();
    }

    const { lib, repo, root, fiveTicks } = await library(join(tmp, "gone"));
    let away = false;
    try {
      expect(lib.mode).toBe("read-write");
      await markOffline(lib);
      expect(lib.mode).toBe("read-only");
      expect(lib.readOnlyReason).toBe("offline");
      const refused = await repo.createProject({ name: "Q", governanceYaml: GOV, encryption: { enabled: false } }).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(refused).toBeInstanceOf(ReadOnlyLibraryError);
      expect((refused as ReadOnlyLibraryError).reason).toBe("offline");

      await rename(root, `${root}-away`);
      away = true;
      const hb = await fiveTicks();
      expect(hb.cleared).toBe(true);
      expect(lib.mode).toBe("read-only");
      expect(lib.readOnlyReason).toBe("offline");
    } finally {
      if (away) await rename(`${root}-away`, root);
      await lib.close();
    }
  });
});
