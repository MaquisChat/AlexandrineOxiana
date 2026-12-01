/**
 * FR-786 (R758): a probe that knows when the library's OWN folder stops answering.
 *
 * Every LIBRARY_PROBE_EVERY_MS it asks for the `stat` of `<library>/library.json`, one probe at a time, so that it never
 * holds more than one file thread. A probe that has been in flight for SOURCE_STALL_MS makes the folder "not answering"
 * (`onChange(true)`, once); the probe's answer, or an error, clears it (`onChange(false)`): an error is an answer, the
 * folder is there and said something. A read stuck in the operating system cannot be cancelled: a probe that never
 * answers keeps its thread until the process ends, also after `stop()` (R758 2, accepted).
 *
 * A busy thread is not a silent folder (R758 3): the interval's tick runs on the service's one thread, and after that
 * thread was held by long work of its own the probe's answer may be waiting to run. So a tick that finds the probe
 * SOURCE_STALL_MS in flight first lets the pending answers run once (`defer`, `setImmediate`) and declares silence only
 * if the probe is still unanswered then.
 *
 * The time is the monotonic clock (`performance.now()`), never the wall clock (R735 2). Nothing is logged.
 */
import { stat as fsStat } from "node:fs/promises";
import { join } from "node:path";
import { SOURCE_STALL_MS } from "./source-stop.js";

/** How often the library's folder is probed (R758 2). */
export const LIBRARY_PROBE_EVERY_MS = 5_000;

/** The probe's clock: its interval, the time now in milliseconds (monotonic), and one deferral past pending answers. */
export interface FolderWatchClock {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(h: unknown): void;
  now(): number;
  /** Runs `fn` once the answers already waiting have run (`setImmediate`; R758 3). */
  defer(fn: () => void): void;
}

export interface LibraryFolderWatch {
  /** Whether the folder is now "not answering"; false once the watch is stopped. */
  silent(): boolean;
  /** Stops the probing, without a call; a probe that settles afterwards calls nothing. */
  stop(): void;
}

/** The default clock: an unref'd interval (the watch never keeps the process up), `performance.now()`, `setImmediate`. */
const realClock: FolderWatchClock = {
  setInterval(fn, ms) {
    const t = setInterval(fn, ms);
    t.unref();
    return t;
  },
  clearInterval(h) {
    clearInterval(h as NodeJS.Timeout);
  },
  now: () => performance.now(),
  defer(fn) {
    setImmediate(fn);
  },
};

export function watchLibraryFolder(
  root: string,
  onChange: (silent: boolean) => void,
  opts: { stat?: (path: string) => Promise<unknown>; clock?: FolderWatchClock } = {},
): LibraryFolderWatch {
  const stat = opts.stat ?? ((path: string) => fsStat(path));
  const clock = opts.clock ?? realClock;
  const target = join(root, "library.json");
  /** The probe in flight, by identity: a settle of any other is ignored. */
  let inflight: { started: number } | undefined;
  /** A deferred silence check is pending (R758 3): a tick meanwhile does not queue a second one. */
  let checking = false;
  let silent = false;
  let stopped = false;
  /**
   * Tells `onChange`, swallowing its throw: a listener's fault never ends the service (it would be an uncaught exception
   * in the deferred check and an unhandled rejection in the settle). Nothing is logged: an error may carry a path or a
   * name. The watch's state is already set, so it goes on as if `onChange` had returned.
   */
  const tell = (now: boolean) => {
    try {
      onChange(now);
    } catch {
      /* swallowed on purpose */
    }
  };

  const probe = () => {
    const token = { started: clock.now() };
    inflight = token;
    const answered = () => {
      if (inflight !== token) return;
      inflight = undefined;
      if (stopped || !silent) return;
      silent = false;
      tell(false);
    };
    let pending: Promise<unknown>;
    try {
      pending = Promise.resolve(stat(target));
    } catch {
      pending = Promise.resolve(); // a stat that throws at once has answered
    }
    pending.then(answered, answered);
  };

  const tick = () => {
    if (stopped) return;
    if (!inflight) {
      probe();
      return;
    }
    if (silent || checking || clock.now() - inflight.started < SOURCE_STALL_MS) return;
    const token = inflight;
    checking = true;
    clock.defer(() => {
      checking = false;
      if (stopped || silent || inflight !== token) return;
      silent = true;
      tell(true);
    });
  };

  const handle = clock.setInterval(tick, LIBRARY_PROBE_EVERY_MS);
  return {
    silent: () => silent,
    stop() {
      if (stopped) return;
      stopped = true;
      silent = false; // a stopped watch claims nothing
      clock.clearInterval(handle);
    },
  };
}
