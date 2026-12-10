/**
 * FR-828 point 4: each transcription runs in a process of its own, which the engine starts and ENDS (SIGKILL) at a lock,
 * a cancel, a destruction of its recording and the library's close.
 *
 * The process is the media worker's program in its `--one-job` mode (`services/media-worker/ao_worker/one_job.py`, whose
 * docstring is the line protocol): ONE request line on its standard input, which then stays open as its life line (it
 * ends itself when it closes); frames on its standard output (`accepted`, `progress`, one `done` or `failed`, or
 * `refused`); logs on its standard error, which are drained here (never shown, never answered, never audited).
 *
 * The process gets three pipes and nothing else, an environment narrower than the long-lived worker's (no token, no
 * passphrase, no proxy, no tools folder), no path on its command line, and the job's own private temporary folder.
 * One transcription runs at a time in this process (TRANSCRIPTION_SLOTS, the owner's choice); the others wait queued.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { jobLauncherPath, mediaWorkerSourceDir } from "./resources.js";

/** The media worker's source folder (its dev venv); none in a built folder, where AO_WORKER_BIN is required. */
export const workerDir = (): string => {
  const dir = mediaWorkerSourceDir();
  if (!dir) throw new Error("The media worker is not configured: set AO_WORKER_BIN to the packaged worker.");
  return dir;
};

export function devWorkerPython(): string {
  return join(workerDir(), ".venv", process.platform === "win32" ? "Scripts\\python.exe" : "bin/python");
}

/**
 * The command line of the media worker's program: `$AO_WORKER_BIN` (the packaged sidecar), else `<venv python> -m …`
 * run in the worker's folder. `mode` "one-job" adds only `--one-job` (or names the module): never a path of a library.
 */
export function workerArgv(mode: "worker" | "one-job", python?: string): { argv: string[]; cwd?: string } {
  const bin = process.env.AO_WORKER_BIN;
  if (bin) return { argv: mode === "worker" ? [bin] : [bin, "--one-job"] };
  const py = python ?? devWorkerPython();
  if (!existsSync(py)) throw new Error(`media worker venv not found (${py}); run \`pnpm setup:py\``);
  return { argv: [py, "-m", mode === "worker" ? "ao_worker" : "ao_worker.one_job"], cwd: workerDir() };
}

// What a job process gets of the app's environment (names compared case-insensitively): the system's own, the models
// folder, the log level and the test fake's control folder (inert without the fake). Nothing else: no token, no
// passphrase, no proxy or certificate setting, no tools folder.
const JOB_ENV_NAMES = new Set([
  "PATH", "HOME", "USER", "LOGNAME", "LANG", "LANGUAGE", "TZ",
  "SYSTEMROOT", "WINDIR", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "PROGRAMDATA", "COMSPEC", "PATHEXT",
  "XDG_CACHE_HOME", "AO_MODELS_DIR", "AO_WORKER_LOG_LEVEL", "AO_FAKE_SPEECH_CONTROL",
]);

// FR-872: onnxruntime (the worker's voice filter) reports usage to an outside host unless ORT_DISABLE_TELEMETRY is set
// before its first import. FR-875/FR-876: HF_HUB_OFFLINE stops the speech library's hub downloads,
// HF_HUB_DISABLE_TELEMETRY its usage requests, DENO_NO_UPDATE_CHECK the video downloader's helper program's update
// check. The worker forces all four itself; every environment the app gives the worker's program (the long-lived
// worker's and each job process's) holds them too, set by this one function.
const OFF_SWITCHES = ["ORT_DISABLE_TELEMETRY", "HF_HUB_OFFLINE", "HF_HUB_DISABLE_TELEMETRY", "DENO_NO_UPDATE_CHECK"];

/** `env` with each of the four switches set to "1" and no other spelling of those names (FR-872, FR-875, FR-876). */
export function withTelemetryOff(env: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (!OFF_SWITCHES.includes(k.toUpperCase())) out[k] = v;
  for (const k of OFF_SWITCHES) out[k] = "1";
  return out;
}

/**
 * The allow-listed subset of `env` a job process gets, with its own temporary folder (`tmpDir`), unbuffered Python and
 * the four switches of `withTelemetryOff` set to 1 (forced after the allow-list, which never copies the parent's value
 * of those names).
 */
export function jobProcessEnv(env: NodeJS.ProcessEnv, tmpDir: string, modelsDir?: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    const u = k.toUpperCase();
    if (modelsDir !== undefined && u === "AO_MODELS_DIR") continue;
    if (v !== undefined && (JOB_ENV_NAMES.has(u) || u.startsWith("LC_"))) out[k] = v;
  }
  if (modelsDir !== undefined) out.AO_MODELS_DIR = modelsDir;
  return withTelemetryOff({ ...out, TMPDIR: tmpDir, TEMP: tmpDir, TMP: tmpDir, PYTHONUNBUFFERED: "1" });
}

/** One frame of a job process (anything that is not one of these is `malformed`). */
export type OneJobEvent =
  | { event: "accepted"; pid: unknown }
  | { event: "progress"; value: unknown }
  | { event: "done"; result: unknown }
  | { event: "failed"; error: unknown }
  | { event: "refused"; error: unknown }
  | { event: "malformed" };

/** How a job process ended. `startFailed`: it could not be started at all (no exit will come). */
export interface JobProcessExit {
  code: number | null;
  signal: string | null;
  startFailed: boolean;
}

export interface JobProcess {
  /** PID of the started process, including while the POSIX launcher is preparing to exec the worker. */
  readonly pid: number | undefined;
  /** The next frame, in order; "eof" once its standard output has ended (and every frame was taken). */
  next(): Promise<OneJobEvent | "eof">;
  /** Resolves once, when the process has exited and been reaped (or could not be started). Never rejects. */
  readonly exited: Promise<JobProcessExit>;
  /** SIGKILL at once (TerminateProcess on Windows). Never throws. */
  kill(): void;
}

/** The one request line (the launcher adds `parent`, this process's id). */
export interface JobProcessRequest {
  type: "audio.transcribe";
  input: string;
  output: string;
  params: Record<string, unknown>;
}

export interface JobProcessLauncher {
  /** Starts the process synchronously (its pid is known when this returns) and writes the request line. */
  start(request: JobProcessRequest, opts: { tmpDir: string; modelsDir?: string }): JobProcess;
}

/** A log line is cut to this many characters (a library may write megabytes on one line). */
const LOG_LINE_MAX = 2_000;
/** What is kept of one standard error line while it is read: enough bytes for LOG_LINE_MAX characters of any kind. */
const LOG_LINE_BYTES = 4 * LOG_LINE_MAX;
/**
 * A frame longer than this (bytes) marks the run malformed and its process is killed; the reader keeps no more of it.
 * Generous: a `done` frame with the texts of a long recording is several megabytes.
 */
export const FRAME_MAX_BYTES = 128 * 1024 * 1024;

/**
 * Reads `input` line by line ("\n", a "\r" before it dropped) and never holds more than `maxBytes` of one line: the
 * rest of a longer line is dropped while it is read (`overflow` is called once, as soon as the line passes the bound),
 * and the line is then given cut (`cut` true). A last line without "\n" is given at the end. `end` once, after it. An `error` of
 * `input` ends the reader too (its unfinished line dropped, `end` once).
 */
export function readLines(
  input: NodeJS.ReadableStream,
  maxBytes: number,
  on: { line: (text: string, cut: boolean) => void; overflow?: () => void; end: () => void },
): void {
  let parts: Buffer[] = [];
  let size = 0;
  let cut = false;
  const take = (b: Buffer) => {
    if (cut) return;
    const room = maxBytes - size;
    if (b.length > room) {
      if (room > 0) parts.push(Buffer.from(b.subarray(0, room)));
      size += Math.max(0, room);
      cut = true;
      on.overflow?.();
      return;
    }
    if (b.length) parts.push(Buffer.from(b));
    size += b.length;
  };
  const give = (atNewline: boolean) => {
    let buf = Buffer.concat(parts, size);
    if (atNewline && !cut && buf.length && buf[buf.length - 1] === 13) buf = buf.subarray(0, buf.length - 1);
    const wasCut = cut;
    parts = [];
    size = 0;
    cut = false;
    on.line(buf.toString("utf8"), wasCut);
  };
  input.on("data", (chunk: Buffer | string) => {
    const b = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    let start = 0;
    for (;;) {
      const nl = b.indexOf(10, start);
      if (nl === -1) {
        take(b.subarray(start));
        return;
      }
      take(b.subarray(start, nl));
      give(true);
      start = nl + 1;
    }
  });
  let ended = false;
  input.on("end", () => {
    if (ended) return;
    ended = true;
    if (size > 0 || cut) give(false);
    on.end();
  });
  // A read error must never end this process (an `error` without a listener would): it ends the reader, once; the
  // unfinished line is dropped, and a later `end` does nothing more.
  input.on("error", () => {
    if (ended) return;
    ended = true;
    parts = [];
    size = 0;
    cut = false;
    on.end();
  });
}

function parseFrame(line: string): OneJobEvent {
  let v: unknown;
  try {
    v = JSON.parse(line);
  } catch {
    return { event: "malformed" };
  }
  if (v === null || typeof v !== "object" || Array.isArray(v)) return { event: "malformed" };
  const o = v as Record<string, unknown>;
  switch (o.event) {
    case "accepted":
      return { event: "accepted", pid: o.pid };
    case "progress":
      return { event: "progress", value: o.value };
    case "done":
      return { event: "done", result: o.result };
    case "failed":
      return { event: "failed", error: o.error };
    case "refused":
      return { event: "refused", error: o.error };
    default:
      return { event: "malformed" };
  }
}

/**
 * The launcher the app uses: the media worker's program in its `--one-job` mode (`workerArgv`), or `command` (tests).
 * `onLog` gets each line of the process's standard error (logs: counts and codes only).
 */
export function defaultJobProcessLauncher(
  opts: {
    onLog?: (line: string) => void;
    command?: string[];
    cwd?: string;
    /** tests: FRAME_MAX_BYTES */ frameMaxBytes?: number;
    /** tests: LOG_LINE_BYTES */ logLineMaxBytes?: number;
  } = {},
): JobProcessLauncher {
  return {
    start(request, { tmpDir, modelsDir }) {
      const { argv, cwd } = opts.command ? { argv: opts.command, cwd: opts.cwd } : workerArgv("one-job");
      const native = process.platform === "linux" || process.platform === "darwin";
      const startFailure: JobProcessExit = { code: null, signal: null, startFailed: true };
      // Keep the synchronous missing-program result. The actual exec remains authoritative after this check.
      if (native && isAbsolute(argv[0]!) && !existsSync(argv[0]!)) {
        return { pid: undefined, exited: Promise.resolve(startFailure), next: async () => "eof", kill() {} };
      }
      const child = spawn(native ? jobLauncherPath() : argv[0]!, native ? argv : argv.slice(1), {
        ...(cwd !== undefined ? { cwd } : {}),
        env: jobProcessEnv(process.env, tmpDir, modelsDir),
        stdio: native ? ["pipe", "pipe", "pipe", "pipe"] : ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      // The native launcher writes one byte if setup or exec fails. Exec closes the private pipe,
      // leaving the worker free to use every exit code (including 126 and 127).
      const status = child.stdio[3];
      const execFailed = new Promise<boolean>((resolve) => {
        if (!native) return resolve(false);
        if (!status || !("readable" in status)) return resolve(true);
        status.on("data", () => resolve(true));
        status.once("error", () => resolve(true));
        status.once("end", () => resolve(false));
        status.once("close", () => resolve(true));
      });
      const exited = new Promise<JobProcessExit>((resolve) => {
        child.once("exit", (code, signal) => {
          void execFailed.then((failed) => resolve(failed ? startFailure : { code, signal, startFailed: false }));
        });
        child.once("error", () => {
          if (child.pid === undefined) resolve(startFailure);
        });
      });
      // The request, then the life line stays open (never ended here: its end tells the process to stop).
      child.stdin!.on("error", () => {});
      child.stdin!.write(`${JSON.stringify({ ...request, parent: process.pid })}\n`);
      const kill = () => {
        try {
          if (process.platform === "win32") child.kill();
          else child.kill("SIGKILL");
        } catch {
          // already gone
        }
      };
      const queue: Array<OneJobEvent | "eof"> = [];
      const waiting: Array<(e: OneJobEvent | "eof") => void> = [];
      const push = (e: OneJobEvent | "eof") => {
        const w = waiting.shift();
        if (w) w(e);
        else queue.push(e);
      };
      let eof = false;
      // F7: no line of the process is held whole: a frame past the bound is malformed and the process is killed at once.
      readLines(child.stdout!, opts.frameMaxBytes ?? FRAME_MAX_BYTES, {
        line: (line, cut) => {
          if (!cut) push(parseFrame(line));
        },
        overflow: () => {
          push({ event: "malformed" });
          kill();
        },
        end: () => {
          eof = true;
          push("eof");
        },
      });
      // B3: standard error is always read, so that a chatty library never blocks the process in a write; of one line no
      // more is kept than the log keeps.
      readLines(child.stderr!, opts.logLineMaxBytes ?? LOG_LINE_BYTES, {
        line: (line) => {
          try {
            opts.onLog?.(line.slice(0, LOG_LINE_MAX));
          } catch {
            // a log callback must not break the job
          }
        },
        end: () => {},
      });
      return {
        pid: child.pid,
        exited,
        next: () => {
          const e = queue.shift();
          if (e !== undefined) return Promise.resolve(e);
          if (eof) return Promise.resolve("eof");
          return new Promise((r) => waiting.push(r));
        },
        kill,
      };
    },
  };
}

// ---------- one transcription at a time ----------

/** How many transcription processes run at once in this process (the owner's choice: one at a time). */
export const TRANSCRIPTION_SLOTS = 1;

let slotsInUse = 0;
const slotWaiters: Array<{ grant: () => void }> = [];
/** Raised by `resetSlotsForTest`: a release handed out before it gives nothing back. */
let slotGeneration = 0;

/**
 * A transcription slot (process-wide, first come first served): resolves with its release (idempotent) once one is free;
 * rejects with the stop's reason when `stop` is aborted while it waits (it then holds nothing).
 */
export function acquireSlot(stop: AbortSignal): Promise<() => void> {
  return new Promise((resolve, reject) => {
    if (stop.aborted) return reject(stop.reason);
    let released = false;
    let generation = slotGeneration;
    const release = () => {
      if (released) return;
      released = true;
      if (generation !== slotGeneration) return;
      slotsInUse--;
      const next = slotWaiters.shift();
      if (next) next.grant();
    };
    const waiter = {
      grant: () => {
        stop.removeEventListener("abort", onAbort);
        generation = slotGeneration;
        slotsInUse++;
        resolve(release);
      },
    };
    const onAbort = () => {
      const i = slotWaiters.indexOf(waiter);
      if (i !== -1) slotWaiters.splice(i, 1);
      reject(stop.reason);
    };
    if (slotsInUse < TRANSCRIPTION_SLOTS) return waiter.grant();
    slotWaiters.push(waiter);
    stop.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Test seam (NODE_ENV "test" only): every slot free and no waiter, so that one faulty test does not hold the slot for the
 * tests after it. Releases handed out before give nothing back; waiters forgotten here are never granted.
 */
export function resetSlotsForTest(): void {
  if (process.env.NODE_ENV !== "test") throw new Error("resetSlotsForTest is a test seam");
  slotGeneration++;
  slotsInUse = 0;
  slotWaiters.length = 0;
}

/**
 * Test seams (NODE_ENV "test"): awaited just before the last check and the start, and just after the start;
 * `exitAfterLastFrameMs` replaces EXIT_AFTER_LAST_FRAME_MS (worker-client.ts).
 */
export const jobProcessSeams: { beforeSpawn?: () => Promise<void>; afterSpawn?: () => Promise<void>; exitAfterLastFrameMs?: number } = {};
