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
 * Tests: `sourceTest.before` holds a read before it starts and `sourceTest.clock` replaces the timers of the stall
 * limit; both are honoured only when NODE_ENV is "test" (R47).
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

/** Test seams (R47): honoured only when NODE_ENV is "test". */
export const sourceTest: { before?: (step: SourceStep, path: string) => Promise<void>; clock?: SourceClock } = {};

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

/**
 * A limit of SOURCE_STALL_MS that runs only once `stop` has aborted (at once when it already has): `progress()` re-arms
 * a running limit (a chunk arrived), `dispose()` clears it and the listener. `onStall` runs at most once.
 */
export function stallWatch(stop: AbortSignal | undefined, onStall: () => void): { progress(): void; dispose(): void } {
  if (!stop) return { progress() {}, dispose() {} };
  const clock = sourceClock();
  let timer: unknown;
  let armed = false;
  let over = false;
  const fire = () => {
    if (over) return;
    over = true;
    armed = false;
    stop.removeEventListener("abort", arm);
    onStall();
  };
  function arm() {
    if (over) return;
    if (armed) clock.clearTimeout(timer);
    timer = clock.setTimeout(fire, SOURCE_STALL_MS);
    armed = true;
  }
  if (stop.aborted) arm();
  else stop.addEventListener("abort", arm, { once: true });
  return {
    progress() {
      if (armed && !over) arm();
    },
    dispose() {
      if (over) return;
      over = true;
      if (armed) clock.clearTimeout(timer);
      armed = false;
      stop.removeEventListener("abort", arm);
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
    });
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
