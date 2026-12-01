/**
 * FR-780 (R715): the means to stop WAITING for a read of a source file — a file the researcher brings in, which may sit
 * on a network or cloud drive that stops answering in the middle of a read. Such a read cannot be cancelled: it keeps
 * one of the process's file threads until the drive answers. What can be done is to stop waiting for it.
 *
 * - `abandonable`: for a read BEFORE a change. When its stop aborts, it rejects at once with SourceAbandonedError.
 * - `stallable`: for a read INSIDE a change. Once its stop has aborted, it is given up only when the read has not
 *   answered for SOURCE_STALL_MS; before any stop there is no limit at all, so a slow but answering read is never cut
 *   (R247 d, R379 keep their letter).
 *
 * A read given up goes on in its thread: its path is registered until it settles (`noteAbandonedRead`), so that a new
 * read of the same folder is not started meanwhile (`sourceFolderOutstanding`), and its late answer goes to
 * `onLate` (which closes a handle) and is otherwise dropped.
 *
 * FR-783 (R735): a read inside a change also reports to that change's turn (`withSourceWaitReport`, set by
 * `runMutation`) when it has given nothing for SOURCE_STALL_MS, so that the person can be told what saving waits on and
 * stop waiting (`SourceWaitStoppedError`). The silence is measured on the monotonic clock (`performance.now()`), never
 * the wall clock: setting the Mac's clock neither makes a silence nor hides one (R735 2).
 *
 * Tests: `sourceTest.before` holds a read before it starts, `sourceTest.clock` replaces the timers of the stall limit
 * and `sourceTest.waitClock` the clock of the silence; all are honoured only when NODE_ENV is "test" (R47).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

/** How long a read under an aborted stop may give nothing before it is given up (the folder gate's 30 s, R715 8). */
export const SOURCE_STALL_MS = 30_000;

export type SourceStep = "realpath" | "stat" | "sniff" | "hash" | "metadata" | "sidecars" | "open" | "copy";

/** A read of a source file was given up because a stop was asked (`reason`) while it had not answered. */
export class SourceAbandonedError extends Error {
  override name = "SourceAbandonedError";
  constructor(
    readonly reason: unknown,
    readonly step: SourceStep,
  ) {
    super("A file being brought in was let go before it answered.");
  }
}

/** A file was not read because an earlier read in its folder was given up and has still not answered. */
export class SourceFolderNotAnsweringError extends Error {
  override name = "SourceFolderNotAnsweringError";
  constructor() {
    super("The folder did not answer.");
  }
}

/** FR-783 (R735): the reason a change is asked to end when the person stops waiting for its silent source. */
export class SourceWaitStoppedError extends Error {
  override name = "SourceWaitStoppedError";
  constructor() {
    super("Waiting for a file was stopped.");
  }
}

export interface AbandonHooks<T> {
  /** Called once, when the read is given up. */
  onAbandon?: () => void;
  /** The read's late answer, after it was given up (e.g. a handle to close). Its errors are swallowed. */
  onLate?: (value: T) => void | Promise<void>;
}

export interface SourceClock {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** The clock of a source's silence (FR-783): its timers, and the time now in milliseconds (monotonic). */
export interface WaitClock extends SourceClock {
  now(): number;
}

/** Test seams (R47): honoured only when NODE_ENV is "test". */
export const sourceTest: { before?: (step: SourceStep, path: string) => Promise<void>; clock?: SourceClock; waitClock?: WaitClock } = {};

const isTest = () => process.env.NODE_ENV === "test";

const realClock: SourceClock = {
  setTimeout(fn, ms) {
    const t = setTimeout(fn, ms);
    t.unref();
    return t;
  },
  clearTimeout(h) {
    clearTimeout(h as NodeJS.Timeout);
  },
};

/** The clock of the stall limit: the test's in tests, else the global timers (unref'd: a limit never keeps the process up). */
export function sourceClock(): SourceClock {
  return (isTest() && sourceTest.clock) || realClock;
}

/** R735 2: the monotonic clock, never `Date.now()`; its timers unref'd (a wait never keeps the process up). */
const realWaitClock: WaitClock = { ...realClock, now: () => performance.now() };

/** The clock of a source's silence: the test's in tests, else the monotonic one. */
export function waitClock(): WaitClock {
  return (isTest() && sourceTest.waitClock) || realWaitClock;
}

async function seamBefore(step: SourceStep, path: string): Promise<void> {
  const before = isTest() ? sourceTest.before : undefined;
  if (before) await before(step, path);
}

/** `err.reason` when it is an Error, else an Error named "AbortError" (for a caller that turns it into an outcome). */
export function abandonReason(err: SourceAbandonedError): Error {
  if (err.reason instanceof Error) return err.reason;
  const e = new Error("This operation was aborted");
  e.name = "AbortError";
  return e;
}

/** FR-783: what a read inside a change tells its turn's report (`SourceWaitReport.begin`). */
export interface SourceWaitHandle {
  /** The source gave something (a chunk, or the read itself answered). */
  answered(): void;
  /**
   * R735 3: the copy turns to its own write to the library's disk (`true`), or that write returned and the next read of
   * the source begins (`false`, counted as an answer). Time spent in the copy's own write is not the source's silence.
   */
  writing(on: boolean): void;
  /** The read is over: it ended (`false`) or was given up under a stop (`true`). */
  end(givenUp: boolean): void;
}

/** FR-783: where the reads of a source inside a change report (one per change's turn). */
export interface SourceWaitReport {
  begin(path: string): SourceWaitHandle;
}

/** The report of the change the current code runs in, if any (`runMutation`). */
const scopeReport = new AsyncLocalStorage<SourceWaitReport | undefined>();

/** Runs `fn` with `report` as the place a source read inside it reports its silence (none: a read reports nothing). */
export function withSourceWaitReport<T>(report: SourceWaitReport | undefined, fn: () => Promise<T>): Promise<T> {
  return scopeReport.run(report, fn);
}

/** The stall limit of one read, and what it tells the report of its change. */
export interface StallWatch {
  /** A chunk arrived: the time of the last answer; re-arms a running limit. */
  progress(): void;
  /**
   * R735 3, R742: the copy turns to its own write to the library's disk. That time is not the source's silence, for the
   * give-up as well as for the report: a running limit is cleared, and none is armed until `nextRead()`.
   */
  ownWrite(): void;
  /** The copy's own write returned and the next read begins: an answer; once the stop has aborted, the full limit is armed. */
  nextRead(): void;
  dispose(): void;
}

const NO_WATCH: StallWatch = { progress() {}, ownWrite() {}, nextRead() {}, dispose() {} };

/**
 * A limit of SOURCE_STALL_MS that runs only once `stop` has aborted (at once when it already has): `progress()` re-arms
 * a running limit (a chunk arrived), `dispose()` clears it and the listener. `onStall` runs at most once. Without a stop
 * there is nothing to watch: no limit, and no report (R742 I2: only a read that has a stop is reported; inside a change
 * every read of a SOURCE has the turn's stop, `Tx.sourceStop`).
 *
 * It always keeps the time of the source's last answer (the start of the read, before any). R735 1 (a): once the stop
 * has aborted, the limit is counted from that last answer, not from the stop: a read already silent for 31 s is let go
 * at once (a 0-ms timer), one silent for 10 s after 20 s more. Before any stop there is still no limit at all (R715).
 *
 * R735 3, R742 I1: while the copy is in its own write (`ownWrite()` … `nextRead()`) nothing is armed and a running limit
 * is cleared; `nextRead()` counts as an answer, so a stop asked during (or before) a long write of ours arms the full
 * SOURCE_STALL_MS from the write's return. A copy whose source answers therefore finishes after a stop, however long
 * its own write took.
 *
 * FR-783: with `path`, inside a change (a report in scope), the read reports to the change's turn: `begin(path)`,
 * `answered()` at each answer, `end(false)` at dispose, `end(true)` when given up.
 */
export function stallWatch(stop: AbortSignal | undefined, onStall: () => void, path?: string): StallWatch {
  if (!stop) return NO_WATCH;
  const report = path !== undefined ? scopeReport.getStore() : undefined;
  const wclock = waitClock();
  let last = wclock.now();
  const handle = report?.begin(path!);
  const clock = sourceClock();
  let timer: unknown;
  let armed = false;
  let over = false;
  /** The copy is in its own write to the library's disk (R735 3): no limit runs. */
  let writing = false;
  const clear = () => {
    if (armed) clock.clearTimeout(timer);
    armed = false;
  };
  const fire = () => {
    if (over) return;
    over = true;
    armed = false;
    stop.removeEventListener("abort", arm);
    handle?.end(true);
    onStall();
  };
  function arm() {
    if (over || writing) return;
    clear();
    timer = clock.setTimeout(fire, Math.max(0, SOURCE_STALL_MS - (wclock.now() - last)));
    armed = true;
  }
  if (stop.aborted) arm();
  else stop.addEventListener("abort", arm, { once: true });
  /** The source answered: the time of the last answer; a running limit counts from it. */
  const answer = () => {
    last = wclock.now();
    if (armed) arm();
  };
  return {
    progress() {
      if (over) return;
      handle?.answered();
      answer();
    },
    ownWrite() {
      if (over) return;
      handle?.writing(true);
      writing = true;
      clear();
    },
    nextRead() {
      if (over) return;
      handle?.writing(false);
      writing = false;
      answer();
      if (stop.aborted) arm();
    },
    dispose() {
      if (over) return;
      over = true;
      clear();
      stop.removeEventListener("abort", arm);
      handle?.end(false);
    },
  };
}

/** A silent read as a report gives it: its path, and the wait clock's time of its last answer. */
export interface SilentRead {
  readonly path: string;
  readonly since: number;
}

/** A report that can be closed: its reads' timers cleared, nothing reported any more (the turn has ended). */
export interface SourceWaitTracker extends SourceWaitReport {
  close(): void;
}

const INERT_HANDLE: SourceWaitHandle = { answered() {}, writing() {}, end() {} };

/**
 * FR-783: a report that tells `onChange` which read, if any, has been silent for SOURCE_STALL_MS. One lazy timer per
 * begun read, on the wait clock: when it fires it compares the time now with the read's last answer; silent long
 * enough, it is reported (`onChange({ path, since })`, the same object until it changes); not yet, it is re-armed for
 * the remainder. So an answer costs an assignment, not a timer. An answer after a report clears it (`onChange(undefined)`)
 * and a later silence is a new report; a read given up while reported ends it with "given-up". While the copy is in its
 * own write (R735 3) nothing is reported. Of several silent reads, the first reported is the one given.
 */
export function sourceWaitTracker(onChange: (silent: SilentRead | undefined, ended?: "given-up") => void): SourceWaitTracker {
  const clock = waitClock();
  interface Read {
    readonly path: string;
    last: number;
    writing: boolean;
    view: SilentRead | undefined;
    timer: unknown;
    over: boolean;
  }
  const live = new Set<Read>();
  const silent: Read[] = [];
  let shown: SilentRead | undefined;
  let closed = false;
  const emit = (ended?: "given-up") => {
    const top = silent[0]?.view;
    if (top === shown) return;
    shown = top;
    onChange(top, top === undefined ? ended : undefined);
  };
  return {
    begin(path) {
      if (closed) return INERT_HANDLE;
      const r: Read = { path, last: clock.now(), writing: false, view: undefined, timer: undefined, over: false };
      const check = () => {
        r.timer = undefined;
        if (r.over || r.view) return;
        if (r.writing) {
          r.timer = clock.setTimeout(check, SOURCE_STALL_MS);
          return;
        }
        const quiet = clock.now() - r.last;
        if (quiet >= SOURCE_STALL_MS) {
          r.view = { path: r.path, since: r.last };
          silent.push(r);
          emit();
        } else r.timer = clock.setTimeout(check, SOURCE_STALL_MS - quiet);
      };
      /** An answer (or a turn to the copy's own write) after a report: it is cleared, and the next silence watched. */
      const unreport = () => {
        if (!r.view) return;
        r.view = undefined;
        silent.splice(silent.indexOf(r), 1);
        emit();
        if (r.timer === undefined) r.timer = clock.setTimeout(check, SOURCE_STALL_MS);
      };
      r.timer = clock.setTimeout(check, SOURCE_STALL_MS);
      live.add(r);
      return {
        answered() {
          if (r.over) return;
          r.last = clock.now();
          unreport();
        },
        writing(on) {
          if (r.over) return;
          r.writing = on;
          if (!on) r.last = clock.now();
          unreport();
        },
        end(givenUp) {
          if (r.over) return;
          r.over = true;
          live.delete(r);
          if (r.timer !== undefined) clock.clearTimeout(r.timer);
          r.timer = undefined;
          if (!r.view) return;
          r.view = undefined;
          silent.splice(silent.indexOf(r), 1);
          emit(givenUp ? "given-up" : undefined);
        },
      };
    },
    close() {
      closed = true;
      for (const r of live) {
        r.over = true;
        if (r.timer !== undefined) clock.clearTimeout(r.timer);
        r.timer = undefined;
      }
      live.clear();
      silent.length = 0;
      shown = undefined;
    },
  };
}

/** What a given-up read leaves: its late answer handed to `onLate`, settling when that is done; never rejects. */
function lateOf<T>(run: Promise<T>, hooks: AbandonHooks<T> | undefined): Promise<void> {
  return run.then(
    async (v) => {
      try {
        await hooks?.onLate?.(v);
      } catch {
        // a late answer's own failure: nothing waits for it
      }
    },
    () => {},
  );
}

function giveUp<T>(path: string, run: Promise<T>, hooks: AbandonHooks<T> | undefined): void {
  try {
    hooks?.onAbandon?.();
  } catch {
    // the caller's own step; the read is given up all the same
  }
  noteAbandonedRead(path, lateOf(run, hooks));
}

/**
 * A read before a change: rejects at once with SourceAbandonedError when `stop` aborts; `op` is not even started when
 * it already has. Otherwise it is `op` (after the test seam).
 */
export function abandonable<T>(stop: AbortSignal | undefined, step: SourceStep, path: string, op: () => Promise<T>, hooks?: AbandonHooks<T>): Promise<T> {
  if (stop?.aborted) return Promise.reject(new SourceAbandonedError(stop.reason, step));
  const run = (async () => {
    // R717 (accepted): a read held by the test seam and given up meanwhile still starts `op` once released (test only:
    // production has no hook, so there the read is already under way when the stop comes).
    await seamBefore(step, path);
    return op();
  })();
  if (!stop) return run;
  return new Promise<T>((resolve, reject) => {
    let done = false;
    const onAbort = () => {
      if (done) return;
      done = true;
      reject(new SourceAbandonedError(stop.reason, step));
      giveUp(path, run, hooks);
    };
    stop.addEventListener("abort", onAbort, { once: true });
    run.then(
      (v) => {
        if (done) return;
        done = true;
        stop.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e: unknown) => {
        if (done) return;
        done = true;
        stop.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

/**
 * A read inside a change: `op` runs even under an aborted stop; once `stop` has aborted, it is given up (rejects with
 * SourceAbandonedError) only if it has not answered within SOURCE_STALL_MS.
 */
export function stallable<T>(stop: AbortSignal | undefined, step: SourceStep, path: string, op: () => Promise<T>, hooks?: AbandonHooks<T>): Promise<T> {
  const run = (async () => {
    await seamBefore(step, path);
    return op();
  })();
  if (!stop) return run;
  return new Promise<T>((resolve, reject) => {
    let done = false;
    const watch = stallWatch(stop, () => {
      if (done) return;
      done = true;
      reject(new SourceAbandonedError(stop.reason, step));
      giveUp(path, run, hooks);
    }, path);
    run.then(
      (v) => {
        if (done) return;
        done = true;
        watch.dispose();
        resolve(v);
      },
      (e: unknown) => {
        if (done) return;
        done = true;
        watch.dispose();
        reject(e);
      },
    );
  });
}

/** The caller's own stop, carried into the write-queue turns begun in its scope (`Tx.sourceStop`). */
const scopeStop = new AsyncLocalStorage<AbortSignal | (() => AbortSignal | undefined) | undefined>();

/**
 * Runs `fn` with `stop` as the current source stop; without one, an outer stop stays in force. `stop` may be a function
 * (R724 I3): it is then asked at each read (`currentSourceStop`), so a caller whose stop is replaced while `fn` runs (a
 * Bulk Import suspend that is withdrawn) gives every read that starts later the stop as it is then. Such a function
 * REPLACES any outer stop for the whole of `fn`: when it returns undefined, a read then has no stop at all (the outer
 * one is not consulted). Bulk Import's `ownStop`, the only caller that passes a function, always returns a signal.
 */
export function withSourceStop<T>(stop: AbortSignal | (() => AbortSignal | undefined) | undefined, fn: () => Promise<T>): Promise<T> {
  if (!stop) return fn();
  return scopeStop.run(stop, fn);
}

export function currentSourceStop(): AbortSignal | undefined {
  const s = scopeStop.getStore();
  return typeof s === "function" ? s() : s;
}

interface Outstanding {
  readonly path: string;
  readonly dir: string;
  readonly settled: Promise<void>;
}
/** Reads given up and not yet settled (each holds a file thread until its drive answers). */
const outstanding = new Set<Outstanding>();

/** Registers a read of `path` that was given up, until `settled` settles. */
export function noteAbandonedRead(path: string, settled: Promise<unknown>): void {
  const abs = resolve(path);
  const s = Promise.resolve(settled).then(
    () => {},
    () => {},
  );
  const entry: Outstanding = { path: abs, dir: dirname(abs), settled: s };
  outstanding.add(entry);
  void s.then(() => outstanding.delete(entry));
}

/** An abandoned read of a file in `dirname(path)` has not settled. */
export function sourceFolderOutstanding(path: string): boolean {
  const dir = dirname(resolve(path));
  for (const e of outstanding) if (e.dir === dir) return true;
  return false;
}

/** Settles once every abandoned read of a file under `root` has; undefined when there is none. */
export function sourceReadsOutstandingUnder(root: string): Promise<void> | undefined {
  const base = resolve(root);
  const under = [...outstanding].filter((e) => {
    const r = relative(base, e.path);
    return r !== "" && r !== ".." && !r.startsWith(`..${sep}`) && !isAbsolute(r);
  });
  if (under.length === 0) return undefined;
  return Promise.all(under.map((e) => e.settled)).then(() => {});
}

/** How many abandoned reads have not settled. */
export function abandonedReadsOutstanding(): number {
  return outstanding.size;
}
