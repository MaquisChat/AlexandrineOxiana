/**
 * Stage 1, Task 1 (Ruling R827): the timing core of things that fall due (scheduled profile checks). It decides WHEN an
 * item is due and runs one item at a time through the caller's `run`; it knows nothing about what an item is (no
 * profile, project or capture), writes no file, reads no key and starts nothing by itself outside `run`. It copies the
 * Zotero scheduler's patterns (zotero-sync-scheduler.ts), not its code.
 *
 * ONE timer, re-armed after each pass (never an interval: a computer that slept makes one pass on waking, not one per
 * missed tick). A pass reads `items()` afresh, takes the due items oldest due first, asks `obstacle` and then `run`,
 * waits for the run to end, and reads the items again before the next: never two at once.
 *
 * Held (R274 a): an item with an obstacle, or whose `run` answers `{ attempted: false }`, is not an attempt: nothing is
 * counted, and it is looked at again at the next tick (not again in the same pass).
 *
 * When an item is due (its due time is the LATEST of):
 *   - the core's start, and the activation of the item's group (an unlock), each + `firstRunMs`;
 *   - the core's own last start of the item in this process (or `noteAttempt`) + `everyMs` (R274 b), and + the
 *     `steadyFloorMs` on the steady clock alone (R276 c), whatever the wall clock does;
 *   - `max(lastAttemptAt, countFrom)` + `everyMs`; a base dated in the future is taken as now when first seen, for as
 *     long as it is the item's base (R276 b), so a clock set back holds an item for one interval, not longer.
 * Each "since" is measured on two clocks, the wall clock and the steady one, and the LONGER counts.
 *
 * A run ended by a lock ends the pass; the other items wait for the next tick (R711, R276 a's second half). A pass
 * whose items cannot be read starts nothing and says so once, until a pass succeeds again (R276 e). `forget(group)`
 * (a lock) drops every mark of the group: nothing of a locked project stays in the core (R30, R50).
 */

/** The default tick (no tick is ever shorter outside tests). */
export const CHECK_TICK_MS = 60_000,
  /** The first run after the core started, or after a group was activated, comes no sooner than this (R827 (3)). */
  CHECK_FIRST_RUN_MS = 120_000,
  /** At least this much STEADY time between two attempts of one item by this process (R827 (10)). */
  CHECK_STEADY_FLOOR_MS = 3_600_000;

export interface DueItem {
  key: string;
  group: string;
  everyMs: number;
  countFrom: string;
  lastAttemptAt?: string;
  paused: boolean;
}

/** Why an item cannot start now: "busy" (another run goes on), "held" (it cannot become due until something changes). */
export type DueObstacle = { kind: "busy" } | { kind: "held"; why: string };

/** How a run ended: attempted (counted; `endedByLock` ends the pass), or not attempted (held at the door: not counted). */
export type DueRunEnd = { attempted: true; endedByLock?: true } | { attempted: false };

export interface DueCoreOptions<I extends DueItem> {
  /** The wall clock. */
  now(): Date;
  /** Test seam: the steady clock (ms; default performance.now). */
  monotonic?(): number;
  /** The tick (default CHECK_TICK_MS; shorter only in tests). */
  tickMs?: number;
  firstRunMs: number;
  steadyFloorMs: number;
  /** The items, read at every pass; undefined when none can be used. */
  items(): Promise<readonly I[] | undefined>;
  /** Why the item cannot start now, or undefined. */
  obstacle(item: I): Promise<DueObstacle | undefined>;
  /** Starts the item and settles when it has ended. */
  run(item: I): Promise<DueRunEnd>;
  /** A fixed note (no key, no group, no error text). */
  debug?(note: string): void;
}

/** A moment on both clocks. */
interface Mark {
  wall: number;
  mono: number;
}

/** A date as wall ms; an unreadable one is left out (it counts as no date). */
const wallOf = (iso: string | undefined): number => {
  const t = iso === undefined ? NaN : Date.parse(iso);
  return Number.isFinite(t) ? t : -Infinity;
};

export class DueCore<I extends DueItem> {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = true;
  private activated: Mark | undefined;
  /** The pass in flight (stop waits for it), and the way to stop it waiting for a run. */
  private passing: Promise<void> | undefined;
  private wake: (() => void) | undefined;
  /** When each group was activated (an unlock). */
  private readonly groups = new Map<string, Mark>();
  /** When this core last started (or was told of) an attempt of each item, in this process (R274 b). */
  private readonly started = new Map<string, { group: string; mark: Mark }>();
  /** A base dated in the future, by item: its time and when it was first seen (R276 b). */
  private readonly future = new Map<string, { group: string; at: number; seen: Mark }>();
  /** Items held or not attempted in the pass in flight: not looked at again before the next tick. */
  private readonly tried = new Map<string, string>();
  /** Changes invalidate a selection without resetting attempts or the timer. */
  private revision = 0;
  /** A run held across a lock must not put its group back into memory. */
  private forgets = 0;
  /** R276 e: a pass could not read the items and said so; said again only after a pass that succeeded. */
  private failing = false;
  private obstacleFailing = false;
  private readonly tickMs: number;

  constructor(private readonly o: DueCoreOptions<I>) {
    this.tickMs = o.tickMs ?? CHECK_TICK_MS;
  }

  private mark(): Mark {
    return { wall: this.o.now().getTime(), mono: (this.o.monotonic ?? (() => performance.now()))() };
  }

  /** Started (the library opened): the first run comes no sooner than `firstRunMs` from now. Starting a started one does nothing. */
  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.activated = this.mark();
    this.arm();
  }

  /**
   * Stopped: no timer is left, a pass in flight starts nothing more and ends at once; it is waited for, but not a read
   * of `items()`, a question to `obstacle` or a run already started (it returns even if one of those never settles).
   */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.wake?.();
    await this.passing;
  }

  /** Settles when no pass is in flight (tests). */
  async idle(): Promise<void> {
    while (this.passing) await this.passing;
  }

  /** A group became usable (an unlock): its first run no sooner than `firstRunMs` from now. */
  activate(group: string): void {
    this.groups.set(group, this.mark());
  }

  itemsChanged(): void {
    this.revision++;
  }

  /** A lock: every mark of the group goes. */
  forget(group: string): void {
    this.forgets++;
    this.itemsChanged();
    this.groups.delete(group);
    for (const m of [this.started, this.future] as Map<string, { group: string }>[]) {
      for (const [k, v] of m) if (v.group === group) m.delete(k);
    }
    for (const [k, g] of this.tried) if (g === group) this.tried.delete(k);
  }

  /** An attempt made outside a pass ("Check now") counts for the core's own count. */
  noteAttempt(item: I): void {
    this.started.set(item.key, { group: item.group, mark: this.mark() });
  }

  /** The wall time (ms) from which the item is due; Infinity when paused, stopped or never. A query: it writes nothing. */
  dueAt(item: I): number {
    return this.parts(item, this.mark(), false).due;
  }

  /** What the core remembers, by group and key (tests: nothing of a forgotten group). */
  memory(): { groups: string[]; keys: string[] } {
    const groups = new Set<string>(this.groups.keys());
    const keys = new Set<string>();
    for (const m of [this.started, this.future] as Map<string, { group: string }>[]) {
      for (const [k, v] of m) {
        keys.add(k);
        groups.add(v.group);
      }
    }
    for (const [k, g] of this.tried) {
      keys.add(k);
      groups.add(g);
    }
    return { groups: [...groups].sort(), keys: [...keys].sort() };
  }

  private arm(): void {
    if (this.stopped || this.timer !== undefined) return;
    const t = setTimeout(() => {
      this.timer = undefined;
      const p = this.pass().finally(() => {
        if (this.passing === p) this.passing = undefined;
        this.arm();
      });
      this.passing = p;
    }, this.tickMs);
    t.unref?.();
    this.timer = t;
  }

  private async pass(): Promise<void> {
    try {
      // A pass ended by stop counts nothing.
      if (await this.passOnce()) this.failing = false;
    } catch {
      if (!this.failing) this.o.debug?.("due core: the items could not be read; nothing was started");
      this.failing = true;
    } finally {
      this.tried.clear();
    }
  }

  /** One pass; false when stop ended it (it then counts nothing). */
  private async passOnce(): Promise<boolean> {
    const told = { obstacleFailed: false };
    let stoppedIt = false;
    try {
      for (;;) {
        const forgets = this.forgets;
        const revision = this.revision;
        // The choice is made in a frame of its own, so that while the run goes on the pass holds the picked item only:
        // nothing else `items()` answered (a forgotten group's items among them) stays reachable from here (R30, R50).
        const choice = await this.choose(revision, told);
        if (choice === "stopped") {
          stoppedIt = true;
          return false;
        }
        if (choice === "again" || revision !== this.revision) continue;
        if (choice === "none") return true;
        const picked = choice.picked;
        const end = await this.runOne(picked);
        if (this.stopped || !end) {
          stoppedIt = true;
          return false;
        }
        if (end.attempted && end.endedByLock) return true;
        if (!end.attempted && this.forgets === forgets) this.tried.set(picked.key, picked.group);
      }
    } finally {
      // Said once, until a pass that could tell; a pass ended by stop changes nothing.
      if (!stoppedIt) {
        if (told.obstacleFailed && !this.obstacleFailing) this.o.debug?.("due core: whether an item may start could not be told; it waits");
        this.obstacleFailing = told.obstacleFailed;
      }
    }
  }

  /** Reads the items and picks the first due one that may start; nothing it read outlives it but the picked item. */
  private async choose(revision: number, told: { obstacleFailed: boolean }): Promise<{ picked: I } | "none" | "again" | "stopped"> {
    const answer = await this.orStop(this.o.items());
    if (!answer || this.stopped) return "stopped";
    const read = answer.value;
    if (!read) throw new Error("no items");
    // A change or lock came while the items were read: read them again.
    if (revision !== this.revision) return "again";
    const now = this.mark();
    const due = read
      .filter((i) => !this.tried.has(i.key))
      .map((i) => ({ i, ...this.parts(i, now, true) }))
      .filter((d) => d.due <= now.wall)
      .sort((a, b) => a.natural - b.natural);
    for (const { i } of due) {
      let ob: DueObstacle | undefined;
      try {
        const asked = await this.orStop(this.o.obstacle(i));
        if (!asked) return "stopped";
        ob = asked.value;
      } catch {
        // It cannot be told whether the item may start: it waits, as held.
        told.obstacleFailed = true;
        ob = { kind: "held", why: "unknown" };
      }
      if (this.stopped) return "stopped";
      if (revision !== this.revision) return "again";
      if (ob) {
        this.tried.set(i.key, i.group);
        continue;
      }
      return { picked: i };
    }
    return "none";
  }

  /** Waits for `p`, unless the core is stopped first or meanwhile (undefined then); a rejection of `p` is thrown. */
  private async orStop<T>(p: Promise<T>): Promise<{ value: T } | undefined> {
    if (this.stopped) return undefined;
    try {
      return await Promise.race([p.then((value) => ({ value })), new Promise<undefined>((r) => (this.wake = () => r(undefined)))]);
    } finally {
      this.wake = undefined;
    }
  }

  /** Runs one item and waits for its end, unless the core is stopped meanwhile (undefined then). */
  private async runOne(item: I): Promise<DueRunEnd | undefined> {
    const key = item.key;
    const before = this.started.get(key);
    const mine = { group: item.group, mark: this.mark() };
    this.started.set(key, mine);
    const ran = this.o.run(item).then(
      (end) => {
        // Not attempted: not counted — the mark before it comes back, unless the group was forgotten meanwhile.
        if (!end.attempted && this.started.get(key) === mine) {
          if (before) this.started.set(key, before);
          else this.started.delete(key);
        }
        return end;
      },
      (): DueRunEnd => {
        this.o.debug?.("due core: a run ended on an error");
        return { attempted: true };
      },
    );
    return (await this.orStop(ran))?.value;
  }

  /**
   * The item's due time (the rules above) and its own due time without the start floors (to order due items). Only a
   * pass (`pin`) records a base dated in the future; a query answers as if it were first seen now, and writes nothing.
   */
  private parts(item: I, now: Mark, pin: boolean): { due: number; natural: number } {
    const never = { due: Infinity, natural: Infinity };
    if (item.paused || this.stopped || !this.activated) return never;
    const every = item.everyMs;
    if (!Number.isFinite(every) || every <= 0) return never;
    /** The wall time at which `need` ms will have passed since `m`, the longer of the two clocks counting. */
    const after = (m: Mark, need: number) => now.wall + Math.max(0, need - Math.max(now.wall - m.wall, now.mono - m.mono));
    let natural = -Infinity;
    const own = this.started.get(item.key);
    if (own) natural = Math.max(natural, after(own.mark, every), now.wall + Math.max(0, this.o.steadyFloorMs - (now.mono - own.mark.mono)));
    const base = Math.max(wallOf(item.lastAttemptAt), wallOf(item.countFrom));
    const pinned = this.future.get(item.key);
    if (pinned && pinned.at === base) {
      // Still the item's base: taken as now when first seen, also once the wall clock has passed its time.
      natural = Math.max(natural, after(pinned.seen, every));
    } else if (base > now.wall) {
      if (pin) this.future.set(item.key, { group: item.group, at: base, seen: now });
      natural = Math.max(natural, after(now, every));
    } else {
      if (pin) this.future.delete(item.key);
      if (base > -Infinity) natural = Math.max(natural, base + every);
    }
    let due = Math.max(natural, after(this.activated, this.o.firstRunMs));
    const group = this.groups.get(item.group);
    if (group) due = Math.max(due, after(group, this.o.firstRunMs));
    return { due, natural };
  }
}
