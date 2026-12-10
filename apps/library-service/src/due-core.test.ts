/**
 * Stage 1, Task 1: the timing core (`due-core.ts`). It decides WHEN an item is due and runs one at a time; it knows
 * nothing about what an item is. Stand-ins for `items`, `obstacle` and `run`, under fake timers and the fake clock
 * (wall and monotonic), as the Zotero scheduler's own harness — never a real wait. A sleep (or a clock set) is
 * `vi.setSystemTime(now + ms)` with no timer fired: the wall clock jumps and the monotonic clock stands.
 */
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CHECK_FIRST_RUN_MS,
  CHECK_STEADY_FLOOR_MS,
  CHECK_TICK_MS,
  DueCore,
  type DueCoreOptions,
  type DueItem,
  type DueObstacle,
  type DueRunEnd,
} from "./due-core.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;

// A garbage collector got at run time (no Vitest configuration is changed for it).
setFlagsFromString("--expose_gc");
const gc = runInNewContext("gc") as () => void;
/** Collects, lets pending jobs run, and collects again (a WeakRef's target is let go only after its job ends). */
const collect = async () => {
  gc();
  await new Promise<void>((r) => setImmediate(r));
  gc();
  await new Promise<void>((r) => setImmediate(r));
  gc();
};

describe("the timing core (fake timers, the fake clock)", () => {
  const T0 = new Date("2027-03-12T09:00:00.000Z").getTime();
  const iso = (ms: number) => new Date(ms).toISOString();
  const item = (key: string, extra: Partial<DueItem> = {}): DueItem => ({
    key,
    group: "p1",
    everyMs: DAY,
    countFrom: iso(T0 - 60 * DAY),
    paused: false,
    ...extra,
  });

  /** What `items()` answers (copied at each read); undefined: the items cannot be used. */
  let items: DueItem[] | undefined;
  /** Groups whose items `items()` leaves out (a locked project). */
  let locked: Set<string>;
  let starts: Array<{ key: string; at: number; mono: number }>;
  let held: Map<string, DueObstacle>;
  let obstacleAsks: string[];
  /** How the next runs of a key end (taken in order); default attempted. */
  let ends: Map<string, DueRunEnd[]>;
  /** When set, runs end only when the test says so. */
  let gate: Map<string, () => void> | undefined;
  /** True: an attempted run writes its start as the item's lastAttemptAt (as the holder records the attempt). */
  let recordAttempts: boolean;
  /** Called inside a run, before it ends (a lock landing during the run). */
  let duringRun: ((i: DueItem) => void) | undefined;
  let notes: string[];
  let core: DueCore<DueItem> | undefined;

  const options = (o: Partial<DueCoreOptions<DueItem>> = {}): DueCoreOptions<DueItem> => ({
    now: () => new Date(),
    firstRunMs: CHECK_FIRST_RUN_MS,
    steadyFloorMs: CHECK_STEADY_FLOOR_MS,
    items: async () => items?.filter((i) => !locked.has(i.group)).map((i) => ({ ...i })),
    obstacle: async (i) => {
      obstacleAsks.push(i.key);
      return held.get(i.key);
    },
    run: async (i) => {
      starts.push({ key: i.key, at: Date.now(), mono: performance.now() });
      const end = ends.get(i.key)?.shift() ?? { attempted: true };
      if (end.attempted && recordAttempts) {
        const own = items?.find((x) => x.key === i.key);
        if (own) own.lastAttemptAt = iso(Date.now());
      }
      if (gate) await new Promise<void>((r) => gate!.set(i.key, r));
      duringRun?.(i);
      return end;
    },
    debug: (note) => void notes.push(note),
    ...o,
  });
  const make = (o: Partial<DueCoreOptions<DueItem>> = {}) => (core = new DueCore(options(o)));
  const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const minutes = (m: number) => advance(m * MIN);
  /** The computer slept (or its clock was set): the wall clock jumps, no timer fires, the monotonic clock stands. */
  const clockJump = (ms: number) => vi.setSystemTime(new Date(Date.now() + ms));
  const keys = () => starts.map((s) => s.key);
  const release = async (key: string) => {
    gate!.get(key)!();
    gate!.delete(key);
    await advance(0);
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] });
    vi.setSystemTime(T0);
    items = [];
    locked = new Set();
    starts = [];
    held = new Map();
    obstacleAsks = [];
    ends = new Map();
    gate = undefined;
    recordAttempts = true;
    duringRun = undefined;
    notes = [];
  });
  afterEach(async () => {
    // A run held by the test is let go, so nothing is left waiting.
    for (const r of gate?.values() ?? []) r();
    await core?.stop();
    core = undefined;
    vi.useRealTimers();
  });

  it("nothing starts in the first 2 minutes after opening, also with every check overdue", async () => {
    expect([CHECK_TICK_MS, CHECK_FIRST_RUN_MS, CHECK_STEADY_FLOOR_MS]).toEqual([60_000, 120_000, 3_600_000]);
    items = ["a", "b", "c"].map((k) => item(k, { lastAttemptAt: iso(T0 - 30 * DAY) }));
    gate = new Map();
    // The default tick (no tickMs given).
    make().start();
    expect(core!.dueAt(items[0]!)).toBe(T0 + 2 * MIN);
    await advance(MIN + 59_000);
    expect(starts).toEqual([]);
    await advance(1_000);
    expect(starts).toEqual([{ key: "a", at: T0 + 2 * MIN, mono: expect.any(Number) }]);
    // The others wait for the one going.
    await minutes(5);
    expect(keys()).toEqual(["a"]);
  });

  it("a pause during an outstanding obstacle check invalidates the selection before it starts", async () => {
    items = [item("paused"), item("other")];
    let release!: () => void;
    make({ obstacle: async (i) => {
      if (i.key === "paused") await new Promise<void>((resolve) => { release = resolve; });
      return undefined;
    } }).start();
    await minutes(2);
    expect(release).toBeTypeOf("function");
    items[0]!.paused = true;
    core!.itemsChanged();
    release();
    await core!.idle();
    expect(keys()).toEqual(["other"]);
  });

  it("checks run one at a time, oldest due first; the next after the first has ended", async () => {
    items = [
      item("a", { lastAttemptAt: iso(T0 - 10 * DAY) }),
      item("b", { lastAttemptAt: iso(T0 - 30 * DAY) }),
      item("c", { lastAttemptAt: iso(T0 - 20 * DAY) }),
    ];
    gate = new Map();
    make({ tickMs: MIN }).start();
    await minutes(2);
    expect(keys()).toEqual(["b"]);
    // Ticks while a run goes on start nothing else.
    await minutes(10);
    expect(keys()).toEqual(["b"]);
    await release("b");
    expect(keys()).toEqual(["b", "c"]);
    await release("c");
    expect(keys()).toEqual(["b", "c", "a"]);
    await release("a");
    expect(starts).toHaveLength(3);
    await minutes(60);
    expect(starts).toHaveLength(3);
  });

  it("a 3-day sleep gives one check, not three (one timer, re-armed)", async () => {
    items = [item("daily", { countFrom: iso(T0) }), item("weekly", { everyMs: WEEK, countFrom: iso(T0) })];
    make({ tickMs: MIN }).start();
    await minutes(2);
    expect(starts).toEqual([]);
    expect(vi.getTimerCount()).toBe(1);
    // The lid is closed for three days: no tick was missed and queued; one timer, one pass on waking.
    clockJump(3 * DAY);
    await minutes(1);
    expect(keys()).toEqual(["daily"]);
    expect(vi.getTimerCount()).toBe(1);
    await minutes(60);
    expect(keys()).toEqual(["daily"]);
    expect(vi.getTimerCount()).toBe(1);
    // The weekly one is due a week after it was set, not now.
    expect(core!.dueAt(items[1]!)).toBe(T0 + WEEK);
  });

  it("after three weeks closed, one catch-up, then the next a full week after it", async () => {
    items = [item("w", { everyMs: WEEK, lastAttemptAt: iso(T0 - 21 * DAY) })];
    make({ tickMs: MIN }).start();
    await minutes(2);
    expect(starts.map((s) => s.at)).toEqual([T0 + 2 * MIN]);
    await advance(WEEK - MIN);
    expect(starts).toHaveLength(1);
    await minutes(1);
    expect(starts.map((s) => s.at)).toEqual([T0 + 2 * MIN, T0 + 2 * MIN + WEEK]);
  });

  it("held: nothing run, nothing counted; tried again at the next tick; runs once the hold goes", async () => {
    items = [item("a", { lastAttemptAt: iso(T0 - 30 * DAY) }), item("b", { lastAttemptAt: iso(T0 - 30 * DAY) })];
    held.set("a", { kind: "held", why: "read-only" });
    held.set("b", { kind: "busy" });
    make({ tickMs: MIN }).start();
    await minutes(2);
    obstacleAsks = [];
    await minutes(10);
    expect(starts).toEqual([]);
    // Asked again at every tick (once each per pass), never run.
    expect(obstacleAsks.filter((k) => k === "a")).toHaveLength(10);
    expect(obstacleAsks.filter((k) => k === "b")).toHaveLength(10);
    // Nothing counted: still due now.
    expect(core!.dueAt(items[0]!)).toBeLessThanOrEqual(Date.now());
    held.delete("a");
    await minutes(1);
    expect(starts.map((s) => [s.key, s.at])).toEqual([["a", T0 + 13 * MIN]]);
    held.delete("b");
    await minutes(1);
    expect(keys()).toEqual(["a", "b"]);
    await minutes(60);
    expect(starts).toHaveLength(2);
  });

  it("run answered attempted:false (held at the door) does not count: due again at the next tick", async () => {
    items = [item("a", { lastAttemptAt: iso(T0 - 30 * DAY) })];
    ends.set("a", [{ attempted: false }]);
    make({ tickMs: MIN }).start();
    await minutes(2);
    // Not tried again in the same pass.
    expect(keys()).toEqual(["a"]);
    expect(core!.dueAt(items[0]!)).toBeLessThanOrEqual(Date.now());
    await minutes(1);
    expect(starts.map((s) => s.at)).toEqual([T0 + 2 * MIN, T0 + 3 * MIN]);
    // That one was attempted: the next a full interval after it.
    await advance(DAY - MIN);
    expect(starts).toHaveLength(2);
    await minutes(1);
    expect(starts.map((s) => s.at)).toEqual([T0 + 2 * MIN, T0 + 3 * MIN, T0 + 3 * MIN + DAY]);
  });

  it("a failed or refused attempt waits the full interval", async () => {
    // The holder records a failed or refused attempt as an attempt; the core cannot tell them from a success.
    items = [item("a", { lastAttemptAt: iso(T0 - 30 * DAY) })];
    make({ tickMs: MIN }).start();
    await minutes(2);
    expect(starts).toHaveLength(1);
    await advance(DAY - MIN);
    expect(starts).toHaveLength(1);
    await minutes(1);
    expect(starts.map((s) => s.at)).toEqual([T0 + 2 * MIN, T0 + 2 * MIN + DAY]);
    // A restart (a new core) reads the recorded attempt: the next a full interval after it, not 2 minutes after opening.
    await core!.stop();
    make({ tickMs: MIN }).start();
    await minutes(2);
    expect(starts).toHaveLength(2);
    await advance(DAY - 3 * MIN);
    expect(starts).toHaveLength(2);
    await minutes(1);
    expect(starts.map((s) => s.at)).toEqual([T0 + 2 * MIN, T0 + 2 * MIN + DAY, T0 + 2 * MIN + 2 * DAY]);
  });

  it("never more often than the interval by its own count, even if items() still shows the old lastAttemptAt", async () => {
    recordAttempts = false;
    items = [item("a", { lastAttemptAt: iso(T0 - 30 * DAY) })];
    make({ tickMs: MIN }).start();
    await minutes(2);
    expect(starts).toHaveLength(1);
    expect(items[0]!.lastAttemptAt).toBe(iso(T0 - 30 * DAY));
    await advance(DAY - MIN);
    expect(starts).toHaveLength(1);
    await minutes(1);
    expect(starts.map((s) => s.at)).toEqual([T0 + 2 * MIN, T0 + 2 * MIN + DAY]);
    // An attempt made outside a pass ("Check now") counts too.
    await minutes(30);
    core!.noteAttempt(items[0]!);
    const noted = Date.now();
    await advance(DAY - MIN);
    expect(starts).toHaveLength(2);
    await minutes(1);
    expect(starts.map((s) => s.at).at(-1)).toBe(noted + DAY);
  });

  it("a lastAttemptAt in the future counts from when first seen, for one interval", async () => {
    // Written before the clock was set back two hours.
    items = [item("a", { lastAttemptAt: iso(T0 + 2 * HOUR) })];
    make({ tickMs: MIN }).start();
    // First seen at the first pass, one minute after the start.
    await minutes(1);
    const due = T0 + MIN + DAY;
    expect(core!.dueAt(items[0]!)).toBe(due);
    // It does not jump once the wall clock passes its own time.
    await minutes(3 * 60);
    expect(core!.dueAt(items[0]!)).toBe(due);
    expect(starts).toEqual([]);
    await advance(due - Date.now() - MIN);
    expect(starts).toEqual([]);
    await minutes(1);
    expect(starts.map((s) => s.at)).toEqual([due]);
  });

  it("a wall clock leaping a week every 5 minutes gives one check per hour, not one per tick", async () => {
    items = [item("a", { lastAttemptAt: iso(T0 - 30 * DAY) })];
    const mono0 = performance.now();
    make({ tickMs: MIN }).start();
    await minutes(2);
    expect(starts).toHaveLength(1);
    for (let i = 0; i < 36; i++) {
      clockJump(WEEK);
      await minutes(5);
    }
    // One per steady hour (the floor), over three hours of running time: not 180.
    expect(starts.map((s) => s.mono - mono0)).toEqual([2 * MIN, 62 * MIN, 122 * MIN, 182 * MIN]);
  });

  it("a run ended by a lock ends the pass; the other group's due item runs at the next tick", async () => {
    items = [item("a", { group: "A", lastAttemptAt: iso(T0 - 30 * DAY) }), item("b", { group: "B", lastAttemptAt: iso(T0 - 20 * DAY) })];
    ends.set("a", [{ attempted: true, endedByLock: true }]);
    duringRun = (i) => {
      if (i.group !== "A") return;
      locked.add("A");
      core!.forget("A");
    };
    make({ tickMs: MIN }).start();
    await minutes(2);
    expect(keys()).toEqual(["a"]);
    await advance(59_000);
    expect(keys()).toEqual(["a"]);
    await advance(1_000);
    expect(starts.map((s) => [s.key, s.at])).toEqual([
      ["a", T0 + 2 * MIN],
      ["b", T0 + 3 * MIN],
    ]);
  });

  it("activate(group) after an unlock: its overdue item waits 2 minutes; another group's does not", async () => {
    locked.add("A");
    items = [
      item("a", { group: "A", lastAttemptAt: iso(T0 - 30 * DAY) }),
      // Due 11 minutes after the start.
      item("b", { group: "B", lastAttemptAt: iso(T0 - DAY + 11 * MIN) }),
    ];
    make({ tickMs: MIN }).start();
    await minutes(10);
    expect(starts).toEqual([]);
    // Unlocked at 10 minutes.
    locked.delete("A");
    core!.activate("A");
    expect(core!.dueAt(items[0]!)).toBe(T0 + 12 * MIN);
    expect(core!.dueAt(items[1]!)).toBe(T0 + 11 * MIN);
    await minutes(1);
    expect(starts.map((s) => [s.key, s.at])).toEqual([["b", T0 + 11 * MIN]]);
    await minutes(1);
    expect(starts.map((s) => [s.key, s.at])).toEqual([
      ["b", T0 + 11 * MIN],
      ["a", T0 + 12 * MIN],
    ]);
  });

  it("forget(group) leaves no key or group of it in memory()", async () => {
    items = [
      item("a1", { group: "A", lastAttemptAt: iso(T0 - 30 * DAY) }),
      item("b1", { group: "B", lastAttemptAt: iso(T0 - 20 * DAY) }),
      // Dated in the future: pinned when first seen.
      item("a2", { group: "A", lastAttemptAt: iso(T0 + HOUR) }),
    ];
    make({ tickMs: MIN }).start();
    core!.activate("A");
    core!.activate("B");
    await minutes(2);
    expect(keys()).toEqual(["a1", "b1"]);
    const before = core!.memory();
    expect(before.groups.sort()).toEqual(["A", "B"]);
    expect(before.keys.sort()).toEqual(["a1", "a2", "b1"]);
    locked.add("A");
    core!.forget("A");
    expect(core!.memory()).toEqual({ groups: ["B"], keys: ["b1"] });
    await minutes(5);
    expect(core!.memory()).toEqual({ groups: ["B"], keys: ["b1"] });

    // A lock landing while a run of the group is going (and answered "not attempted"): nothing of it comes back, not
    // even the mark of the item's attempt before it.
    locked.delete("A");
    core!.activate("A");
    const a3 = item("a3", { group: "A", everyMs: 2 * HOUR, lastAttemptAt: iso(T0 - 30 * DAY) });
    items.push(a3);
    core!.noteAttempt(a3);
    ends.set("a3", [{ attempted: false }]);
    gate = new Map();
    await advance(2 * HOUR - MIN);
    expect(keys()).toEqual(["a1", "b1"]);
    await minutes(1);
    expect(keys()).toEqual(["a1", "b1", "a3"]);
    expect(core!.memory().keys).toContain("a3");
    locked.add("A");
    core!.forget("A");
    await release("a3");
    await minutes(5);
    expect(core!.memory()).toEqual({ groups: ["B"], keys: ["b1"] });
    expect(keys()).toEqual(["a1", "b1", "a3"]);
  });

  it("items() undefined or throwing: nothing runs; one debug note until a pass succeeds", async () => {
    let mode: "undefined" | "throw" | "ok" = "undefined";
    make({
      tickMs: MIN,
      items: async () => {
        if (mode === "throw") throw new Error("EACCES /Users/someone/Library/project-a3/schedules.json");
        if (mode === "undefined") return undefined;
        return [item("a", { countFrom: iso(T0) })];
      },
    }).start();
    await minutes(60);
    expect(starts).toEqual([]);
    expect(notes).toHaveLength(1);
    mode = "throw";
    await minutes(60);
    expect(notes).toHaveLength(1);
    mode = "ok";
    await minutes(1);
    expect(notes).toHaveLength(1);
    mode = "throw";
    await minutes(60);
    expect(notes).toHaveLength(2);
    expect(starts).toEqual([]);
    expect(notes.every((n) => !/EACCES|Users|project-a3|schedules|"a"/.test(n))).toBe(true);
  });

  it("stop leaves no timer; a pass in flight starts nothing more; paused items never run", async () => {
    // Paused: never, over a week of ticks.
    items = [item("p", { paused: true, lastAttemptAt: iso(T0 - 30 * DAY) })];
    make({ tickMs: MIN }).start();
    expect(vi.getTimerCount()).toBe(1);
    expect(core!.dueAt(items[0]!)).toBe(Infinity);
    await advance(WEEK);
    expect(starts).toEqual([]);
    await core!.stop();
    expect(vi.getTimerCount()).toBe(0);
    await advance(DAY);
    expect(starts).toEqual([]);
    expect(core!.dueAt(items[0]!)).toBe(Infinity);

    // A pass reading the items when stop is called: stop does not wait for the read (R1), and nothing starts after it.
    items = [item("a", { lastAttemptAt: iso(T0 - 30 * DAY) }), item("b", { lastAttemptAt: iso(T0 - 30 * DAY) })];
    let letItems!: () => void;
    let reading = false;
    make({
      tickMs: MIN,
      items: () =>
        new Promise((r) => {
          reading = true;
          letItems = () => r(items!.map((i) => ({ ...i })));
        }),
    }).start();
    await minutes(2);
    expect(reading).toBe(true);
    let stopped = false;
    const stopping = core!.stop().then(() => (stopped = true));
    await advance(0);
    expect(stopped).toBe(true);
    letItems();
    await stopping;
    await advance(0);
    expect(starts).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);

    // A pass asking whether an item can start when stop is called: nothing starts.
    let letObstacle!: () => void;
    make({
      tickMs: MIN,
      obstacle: () => new Promise((r) => (letObstacle = () => r(undefined))),
    }).start();
    await minutes(2);
    const stopping2 = core!.stop();
    letObstacle();
    await stopping2;
    expect(starts).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);

    // A run going when stop is called: stop does not wait for it, and nothing after it starts.
    gate = new Map();
    make({ tickMs: MIN }).start();
    await minutes(2);
    expect(keys()).toEqual(["a"]);
    await core!.stop();
    expect(vi.getTimerCount()).toBe(0);
    await release("a");
    await minutes(60);
    expect(keys()).toEqual(["a"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a forgotten group's items are let go while another group's run goes on", async () => {
    items = [item("a", { group: "A", lastAttemptAt: iso(T0 - 10 * DAY) }), item("b", { group: "B", lastAttemptAt: iso(T0 - 30 * DAY) })];
    /** Weak references to every object of group A that `items()` handed to the core. */
    const refsOfA: WeakRef<DueItem>[] = [];
    gate = new Map();
    make({
      tickMs: MIN,
      items: async () =>
        items
          ?.filter((i) => !locked.has(i.group))
          .map((i) => {
            const copy = { ...i };
            if (copy.group === "A") refsOfA.push(new WeakRef(copy));
            return copy;
          }),
    }).start();
    await minutes(2);
    // B's run is held open; A was read with it.
    expect(keys()).toEqual(["b"]);
    expect(refsOfA.length).toBeGreaterThan(0);
    locked.add("A");
    core!.forget("A");
    await collect();
    expect(refsOfA.filter((r) => r.deref() !== undefined)).toHaveLength(0);
    expect(core!.memory()).toEqual({ groups: ["B"], keys: ["b"] });
  });

  it("stop returns even if items() never settles; no timer is left and nothing starts", async () => {
    items = [item("a", { lastAttemptAt: iso(T0 - 30 * DAY) })];
    make({ tickMs: MIN, items: () => new Promise<never>(() => {}) }).start();
    await minutes(2);
    let stopped = false;
    void core!.stop().then(() => (stopped = true));
    await advance(0);
    expect(stopped).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    await advance(DAY);
    expect(starts).toEqual([]);
    expect(notes).toEqual([]);
    expect(core!.memory()).toEqual({ groups: [], keys: [] });
  });

  it("stop returns even if obstacle never settles; no timer is left and nothing starts or is counted", async () => {
    items = [item("a", { lastAttemptAt: iso(T0 - 30 * DAY) })];
    make({
      tickMs: MIN,
      obstacle: (i) => {
        obstacleAsks.push(i.key);
        return new Promise<never>(() => {});
      },
    }).start();
    await minutes(2);
    expect(obstacleAsks).toEqual(["a"]);
    let stopped = false;
    void core!.stop().then(() => (stopped = true));
    await advance(0);
    expect(stopped).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    await advance(DAY);
    expect(starts).toEqual([]);
    expect(obstacleAsks).toEqual(["a"]);
    expect(notes).toEqual([]);
    expect(core!.memory()).toEqual({ groups: [], keys: [] });
  });

  it("dueAt is a query: it puts nothing of a forgotten group back into memory()", async () => {
    // Dated in the future (a clock set back).
    const a = item("a", { group: "A", lastAttemptAt: iso(T0 + 2 * HOUR) });
    const b = item("b", { group: "B", lastAttemptAt: iso(T0 + 2 * HOUR) });
    items = [a, b];
    make({ tickMs: MIN }).start();
    // The pass pins the future base when first seen, one minute after the start.
    await minutes(1);
    expect(core!.memory()).toEqual({ groups: ["A", "B"], keys: ["a", "b"] });
    const seen = T0 + MIN + DAY;
    await minutes(10);
    // For an item the pass has seen, the answer is as before.
    expect(core!.dueAt(b)).toBe(seen);
    locked.add("A");
    core!.forget("A");
    expect(core!.memory()).toEqual({ groups: ["B"], keys: ["b"] });
    // A query on the forgotten item answers (from now, as the pass would) and writes nothing.
    expect(core!.dueAt(a)).toBe(Date.now() + DAY);
    expect(core!.memory()).toEqual({ groups: ["B"], keys: ["b"] });
    // Nor does a query on an item no pass has seen.
    expect(core!.dueAt(item("c", { group: "C", lastAttemptAt: iso(T0 + 3 * HOUR) }))).toBe(Date.now() + DAY);
    expect(core!.memory()).toEqual({ groups: ["B"], keys: ["b"] });
    expect(core!.dueAt(b)).toBe(seen);
  });

  it("an obstacle that throws counts as held: no run, asked again at the next tick, one debug note", async () => {
    items = [item("a", { lastAttemptAt: iso(T0 - 30 * DAY) })];
    make({
      tickMs: MIN,
      obstacle: async (i) => {
        obstacleAsks.push(i.key);
        throw new Error("EACCES /Users/someone/project-a3");
      },
    }).start();
    await minutes(2);
    obstacleAsks = [];
    await minutes(10);
    expect(starts).toEqual([]);
    expect(obstacleAsks).toEqual(Array(10).fill("a"));
    expect(notes).toEqual(["due core: whether an item may start could not be told; it waits"]);
  });

  it("a run that throws counts as an attempt: the item waits its interval", async () => {
    // The run fails before the holder records anything: only the core's own count holds it.
    items = [item("a", { lastAttemptAt: iso(T0 - 30 * DAY) })];
    make({
      tickMs: MIN,
      run: async (i) => {
        starts.push({ key: i.key, at: Date.now(), mono: performance.now() });
        throw new Error("boom");
      },
    }).start();
    await minutes(2);
    expect(starts.map((s) => s.at)).toEqual([T0 + 2 * MIN]);
    expect(core!.dueAt(items[0]!)).toBe(T0 + 2 * MIN + DAY);
    await advance(DAY - MIN);
    expect(starts).toHaveLength(1);
    await minutes(1);
    expect(starts.map((s) => s.at)).toEqual([T0 + 2 * MIN, T0 + 2 * MIN + DAY]);
  });

  it("dueAt on a stopped core answers Infinity", async () => {
    items = [item("a", { lastAttemptAt: iso(T0 - 30 * DAY) })];
    make({ tickMs: MIN }).start();
    expect(core!.dueAt(items[0]!)).toBe(T0 + 2 * MIN);
    await core!.stop();
    expect(core!.dueAt(items[0]!)).toBe(Infinity);
  });
});
