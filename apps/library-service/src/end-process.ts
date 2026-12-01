/**
 * How the service process ends itself (FR-780, R715 ruling 6; R728).
 *
 * A read of a source file that stopped answering and was let go (`abandonedReadsOutstanding`) may still hold one of
 * Node's file threads, and then `process.exit` does not return: libuv joins its file threads as the process exits
 * (measured on Linux: source-stops.test.ts, "probe"). The service would then stay until the desktop shell's forced stop.
 *
 * So the service ends itself by SIGKILL instead:
 * - after a clean close, when such a read is outstanding;
 * - always at the forced exit (FORCE_EXIT_MS: it gave up closing cleanly, and a read stuck with no stop asked would
 *   hang `process.exit(1)` there too).
 * After a clean close with nothing outstanding it ends by `process.exit(code)`, exactly as before.
 *
 * Before the SIGKILL it does what `process.exit` does short of the step that hangs (Node's `exit` in
 * lib/internal/process/per_thread.js: set `process.exitCode`, mark `process._exiting`, emit "exit" once), so that every
 * "exit" listener of the process runs, synchronously, as at a real exit. In this service those are:
 * - batch-cluster's (exiftool-vendored's process pool, BatchCluster `#exitListener`): it SIGKILLs every exiftool child
 *   not yet exited. Nothing else ends them: the service never calls `shutdownExtractors`.
 * - pino's (through on-exit-leak-free, `autoEnd`): `flushSync` of the log's asynchronous destination (sonic-boom).
 * The listeners run synchronously and the SIGKILL follows at once. After a clean close, BEFORE the listeners, it waits
 * until the log's last asynchronous write has landed (`logWritten`) and what was written on stdout and stderr is out
 * (once `process._exiting` is set, Node runs no stream callback any more); at the forced exit it waits for nothing.
 *
 * The other children of the service end by themselves on both paths, as at any exit: the media worker when its
 * standard input closes (worker-client.ts; after a clean close it was already stopped by the close), the Mac's
 * `caffeinate -w <pid>` when this pid is gone. The shell does not tell a SIGKILL apart from an exit: it waits for the
 * process group to be gone and looks at no exit code or signal (apps/desktop/src-tauri/src/service.rs `stop`, lib.rs
 * `watch_service`).
 */
import { abandonedReadsOutstanding } from "@ao/library";

export interface EndOptions {
  /** The forced exit: end now, whether or not a read is counted, waiting for nothing. */
  forced?: boolean;
  /** The service's logger (Fastify's pino), whose last asynchronous write is waited for after a clean close. */
  log?: object;
}

/** Ends the process with `code`: by `process.exit` after a clean close with nothing outstanding, else by SIGKILL. */
export function endService(code: number, opts: EndOptions = {}): void {
  if (!opts.forced && abandonedReadsOutstanding() === 0) {
    process.exit(code);
    return;
  }
  if (opts.forced) {
    runExitListeners(code);
    killSelf();
    return;
  }
  // Every wait comes BEFORE the listeners: once `process._exiting` is set, Node runs no stream callback any more.
  logWritten(opts.log, () =>
    outputOut(() => {
      runExitListeners(code);
      killSelf();
    }),
  );
}

function killSelf(): void {
  process.kill(process.pid, "SIGKILL");
}

/** What `process.exit` does before it ends the process: the "exit" listeners run once, with `code`. */
function runExitListeners(code: number): void {
  process.exitCode = code;
  const p = process as NodeJS.Process & { _exiting?: boolean };
  if (p._exiting) return;
  p._exiting = true;
  try {
    process.emit("exit", code);
  } catch {
    // a listener's own failure: the process ends all the same
  }
}

/** Once everything written before now on stdout and stderr has been handed over (or the stream failed). */
function outputOut(then: () => void): void {
  let waiting = 2;
  const drained = () => {
    if (--waiting === 0) then();
  };
  for (const stream of [process.stdout, process.stderr]) {
    try {
      stream.on("error", () => {}); // a closed pipe (the shell gone) must not throw now: its callback still runs
      stream.write("", () => drained());
    } catch {
      drained();
    }
  }
}

/** The pino logger's destination, a sonic-boom stream (pino keeps it under its `pino.stream` symbol). */
interface SonicBoomLike {
  _writing?: boolean;
  once(event: "drain" | "error", fn: () => void): unknown;
  off?(event: "drain" | "error", fn: () => void): unknown;
}
function logDestination(log: object | undefined): SonicBoomLike | undefined {
  if (!log) return undefined;
  let o: object | null = log;
  while (o) {
    const sym = Object.getOwnPropertySymbols(o).find((s) => s.description === "pino.stream");
    if (sym) {
      const stream = (o as Record<symbol, unknown>)[sym];
      return stream && typeof (stream as SonicBoomLike).once === "function" ? (stream as SonicBoomLike) : undefined;
    }
    o = Object.getPrototypeOf(o) as object | null;
  }
  return undefined;
}

/**
 * Calls `then` once the log's asynchronous destination has no write in hand (sonic-boom emits "drain" when all it was
 * given is written). pino's own exit flush (`flushSync`) writes what is still queued, but not a write already handed to
 * a file thread: a SIGKILL would lose that one. A destination of another shape is not waited for. A write that never
 * lands (every file thread held) is ended by the forced exit.
 */
function logWritten(log: object | undefined, then: () => void): void {
  const stream = logDestination(log);
  if (!stream || stream._writing !== true) {
    then();
    return;
  }
  let done = false;
  const once = () => {
    if (done) return;
    done = true;
    stream.off?.("drain", once);
    stream.off?.("error", once);
    then();
  };
  stream.once("drain", once);
  stream.once("error", once);
}
