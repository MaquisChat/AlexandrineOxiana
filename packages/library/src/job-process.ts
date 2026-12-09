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
import { join } from "node:path";
import { createInterface } from "node:readline";
import { mediaWorkerSourceDir } from "./resources.js";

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

// FR-872: onnxruntime (the worker's voice filter) reports usage to an outside host unless this is set before its
// first import. The worker forces it itself; every environment the app gives the worker's program (the long-lived
// worker's and each job process's) holds it too, set by this one function.
const TELEMETRY_OFF = "ORT_DISABLE_TELEMETRY";

/** `env` with ORT_DISABLE_TELEMETRY=1 and no other spelling of that name (FR-872). */
export function withTelemetryOff(env: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (k.toUpperCase() !== TELEMETRY_OFF) out[k] = v;
  out[TELEMETRY_OFF] = "1";
  return out;
}

/**
 * The allow-listed subset of `env` a job process gets, with its own temporary folder (`tmpDir`), unbuffered Python and
 * ORT_DISABLE_TELEMETRY=1 (forced after the allow-list, which never copies the parent's value of that name).
 */
export function jobProcessEnv(env: NodeJS.ProcessEnv, tmpDir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    const u = k.toUpperCase();
    if (v !== undefined && (JOB_ENV_NAMES.has(u) || u.startsWith("LC_"))) out[k] = v;
  }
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
  /** Undefined when the process could not be started. */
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
  start(request: JobProcessRequest, opts: { tmpDir: string }): JobProcess;
}

/** How many standard error lines a job process keeps (they are drained so that a full pipe never blocks it). */
const LOG_TAIL = 20;
/** A log line is cut to this many characters (a library may write megabytes on one line). */
const LOG_LINE_MAX = 2_000;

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
export function defaultJobProcessLauncher(opts: { onLog?: (line: string) => void; command?: string[]; cwd?: string } = {}): JobProcessLauncher {
  return {
    start(request, { tmpDir }) {
      const { argv, cwd } = opts.command ? { argv: opts.command, cwd: opts.cwd } : workerArgv("one-job");
      const child = spawn(argv[0]!, argv.slice(1), {
        ...(cwd !== undefined ? { cwd } : {}),
        env: jobProcessEnv(process.env, tmpDir),
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      const exited = new Promise<JobProcessExit>((resolve) => {
        child.once("exit", (code, signal) => resolve({ code, signal, startFailed: false }));
        // A process that could not be started emits `error` and never `exit` (B6).
        child.once("error", () => {
          if (child.pid === undefined) resolve({ code: null, signal: null, startFailed: true });
        });
      });
      // The request, then the life line stays open (never ended here: its end tells the process to stop).
      child.stdin!.on("error", () => {});
      child.stdin!.write(`${JSON.stringify({ ...request, parent: process.pid })}\n`);
      const queue: Array<OneJobEvent | "eof"> = [];
      const waiting: Array<(e: OneJobEvent | "eof") => void> = [];
      const push = (e: OneJobEvent | "eof") => {
        const w = waiting.shift();
        if (w) w(e);
        else queue.push(e);
      };
      let eof = false;
      const out = createInterface({ input: child.stdout! });
      out.on("line", (line) => push(parseFrame(line)));
      out.on("close", () => {
        eof = true;
        push("eof");
      });
      // B3: standard error is always read, so that a chatty library never blocks the process in a write.
      const tail: string[] = [];
      createInterface({ input: child.stderr! }).on("line", (line) => {
        tail.push(line.slice(0, LOG_LINE_MAX));
        if (tail.length > LOG_TAIL) tail.shift();
        try {
          opts.onLog?.(line.slice(0, LOG_LINE_MAX));
        } catch {
          // a log callback must not break the job
        }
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
        kill: () => {
          try {
            if (process.platform === "win32") child.kill();
            else child.kill("SIGKILL");
          } catch {
            // already gone
          }
        },
      };
    },
  };
}

// ---------- one transcription at a time ----------

/** How many transcription processes run at once in this process (the owner's choice: one at a time). */
export const TRANSCRIPTION_SLOTS = 1;

let slotsInUse = 0;
const slotWaiters: Array<{ grant: () => void }> = [];

/**
 * A transcription slot (process-wide, first come first served): resolves with its release (idempotent) once one is free;
 * rejects with the stop's reason when `stop` is aborted while it waits (it then holds nothing).
 */
export function acquireSlot(stop: AbortSignal): Promise<() => void> {
  return new Promise((resolve, reject) => {
    if (stop.aborted) return reject(stop.reason);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      slotsInUse--;
      const next = slotWaiters.shift();
      if (next) next.grant();
    };
    const waiter = {
      grant: () => {
        stop.removeEventListener("abort", onAbort);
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
 * Test seams (NODE_ENV "test"): awaited just before the last check and the start, and just after the start;
 * `exitAfterLastFrameMs` replaces EXIT_AFTER_LAST_FRAME_MS (worker-client.ts).
 */
export const jobProcessSeams: { beforeSpawn?: () => Promise<void>; afterSpawn?: () => Promise<void>; exitAfterLastFrameMs?: number } = {};
