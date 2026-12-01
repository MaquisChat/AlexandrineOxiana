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
 *
 * FR-795 (R759 2, 3): an optional `onAnswer` is handed what each settled probe found (`folderAnswerOf`): the folder is
 * `there`, `gone` (with the error's code, or `NOTFILE`), or the answer says nothing about it (`no-verdict`: a fault of
 * this process, not of the folder). It is called once per settled probe, before `onChange(false)`, never after `stop()`;
 * a throw from it is swallowed like one from `onChange`. The probe itself only reports: what two `gone` answers in a row
 * mean is the caller's to decide. An answer carries an error code only, never a path or a name (R759 11).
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

/** What one settled probe found (FR-795, R759 3). */
export type FolderAnswer = { kind: "there" } | { kind: "gone"; code: string } | { kind: "no-verdict" };

/**
 * Error codes that are faults of this process or of the request (out of file handles, memory or buffers, a call
 * interrupted, to be retried or cancelled, a resource busy), not of the folder: they say nothing about whether it is
 * there (R759 3, with ENOBUFS and ECANCELED added in T4's fix round). Node's own codes (`ERR_…`) are such faults too
 * (`folderAnswerOf`). A wrong "gone" is costly (two in a row lock projects and stop work), so a doubt is no verdict.
 */
export const NO_VERDICT_CODES: ReadonlySet<string> = new Set([
  "EMFILE",
  "ENFILE",
  "ENOMEM",
  "EAGAIN",
  "EINTR",
  "EBUSY",
  "ENOBUFS",
  "ECANCELED",
]);

/**
 * Classifies a probe's outcome; it never throws. A resolved value whose `isFile` is a function returning exactly false
 * (library.json is a folder or something else) is `gone` with code `NOTFILE`; any other resolved value is `there` (a
 * `stat` that resolves to nothing, as an injected one may, says the folder answered). An `isFile` that throws is
 * `no-verdict`. A rejection whose code is a non-empty string is `gone` with it, unless the code is in NO_VERDICT_CODES or
 * is one of Node's own (`ERR_…`); one with no such code is `no-verdict`.
 */
export function folderAnswerOf(r: { ok: true; value: unknown } | { ok: false; error: unknown }): FolderAnswer {
  try {
    if (r.ok) {
      const v = r.value as { isFile?: unknown } | null | undefined;
      if (v !== null && typeof v === "object") {
        const isFile = v.isFile;
        if (typeof isFile === "function" && isFile.call(v) === false) return { kind: "gone", code: "NOTFILE" };
      }
      return { kind: "there" };
    }
    const e = r.error as { code?: unknown } | null | undefined;
    const code = e !== null && typeof e === "object" ? e.code : undefined;
    if (typeof code !== "string" || code === "" || NO_VERDICT_CODES.has(code) || code.startsWith("ERR_")) {
      return { kind: "no-verdict" };
    }
    return { kind: "gone", code };
  } catch {
    return { kind: "no-verdict" }; // an `isFile` or a `code` that throws: a fault here, not an answer about the folder
  }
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
  opts: { stat?: (path: string) => Promise<unknown>; clock?: FolderWatchClock; onAnswer?: (a: FolderAnswer) => void } = {},
): LibraryFolderWatch {
  const stat = opts.stat ?? ((path: string) => fsStat(path));
  const onAnswer = opts.onAnswer;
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
  /** Hands `onAnswer` what the probe found, swallowing its throw as `tell` does (the watch's state is already set). */
  const hand = (r: { ok: true; value: unknown } | { ok: false; error: unknown }) => {
    if (!onAnswer) return;
    const answer = folderAnswerOf(r); // never throws, so every settled probe is handed one answer
    try {
      onAnswer(answer);
    } catch {
      /* swallowed on purpose */
    }
  };

  const probe = () => {
    const token = { started: clock.now() };
    inflight = token;
    const answered = (r: { ok: true; value: unknown } | { ok: false; error: unknown }) => {
      if (inflight !== token) return;
      inflight = undefined;
      if (stopped) return;
      hand(r);
      if (!silent) return;
      silent = false;
      tell(false);
    };
    let pending: Promise<unknown>;
    try {
      pending = Promise.resolve(stat(target));
    } catch (error) {
      pending = Promise.reject(error); // a stat that throws at once has answered, with its error
    }
    pending.then(
      (value) => answered({ ok: true, value }),
      (error: unknown) => answered({ ok: false, error }),
    );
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
