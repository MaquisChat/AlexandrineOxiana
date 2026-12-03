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
  /** Counts the forgets, so that a pass that read items before one reads them again. */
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

  /** Stopped: no timer is left, a pass in flight starts nothing more and is waited for; a run already started is not. */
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

  /** A lock: every mark of the group goes. */
  forget(group: string): void {
    this.forgets++;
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

  /** The wall time (ms) from which the item is due; Infinity when paused, stopped or never. */
  dueAt(item: I): number {
    return this.parts(item, this.mark()).due;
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
      await this.passOnce();
      this.failing = false;
    } catch {
      if (!this.failing) this.o.debug?.("due core: the items could not be read; nothing was started");
      this.failing = true;
    } finally {
      this.tried.clear();
    }
  }

  private async passOnce(): Promise<void> {
    let obstacleFailed = false;
    try {
      for (;;) {
        const forgets = this.forgets;
        const read = await this.o.items();
        if (this.stopped) return;
        if (!read) throw new Error("no items");
        // A lock came while the items were read: read them again.
        if (forgets !== this.forgets) continue;
        const now = this.mark();
        const due = read
          .filter((i) => !this.tried.has(i.key))
          .map((i) => ({ i, ...this.parts(i, now) }))
          .filter((d) => d.due <= now.wall)
          .sort((a, b) => a.natural - b.natural);
        let picked: I | undefined;
        let again = false;
        for (const { i } of due) {
          let ob: DueObstacle | undefined;
          try {
            ob = await this.o.obstacle(i);
          } catch {
            // It cannot be told whether the item may start: it waits, as held.
            obstacleFailed = true;
            ob = { kind: "held", why: "unknown" };
          }
          if (this.stopped) return;
          if (forgets !== this.forgets) {
            again = true;
            break;
          }
          if (ob) {
            this.tried.set(i.key, i.group);
            continue;
          }
          picked = i;
          break;
        }
        if (again) continue;
        if (!picked) return;
        const end = await this.runOne(picked);
        if (this.stopped || !end) return;
        if (end.attempted && end.endedByLock) return;
        if (!end.attempted && this.forgets === forgets) this.tried.set(picked.key, picked.group);
      }
    } finally {
      if (obstacleFailed && !this.obstacleFailing) this.o.debug?.("due core: whether an item may start could not be told; it waits");
      this.obstacleFailing = obstacleFailed;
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
    const end = await Promise.race([ran, new Promise<undefined>((r) => (this.wake = () => r(undefined)))]);
    this.wake = undefined;
    return end;
  }

  /** The item's due time (the rules above) and its own due time without the start floors (to order due items). */
  private parts(item: I, now: Mark): { due: number; natural: number } {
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
      this.future.set(item.key, { group: item.group, at: base, seen: now });
      natural = Math.max(natural, after(now, every));
    } else {
      this.future.delete(item.key);
      if (base > -Infinity) natural = Math.max(natural, base + every);
    }
    let due = Math.max(natural, after(this.activated, this.o.firstRunMs));
    const group = this.groups.get(item.group);
    if (group) due = Math.max(due, after(group, this.o.firstRunMs));
    return { due, natural };
  }
}
