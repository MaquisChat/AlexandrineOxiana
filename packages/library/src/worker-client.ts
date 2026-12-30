/**
 * Client for the Python media worker (`services/media-worker`, spec 2.1 / 5.2 / 5.3).
 *
 * `startWorker` spawns the worker, writes a random token as one line on its standard input (which stays
 * open: the worker stops when it closes, R155), and waits for `AO_WORKER_READY port=<n>`.
 * `WorkerClient.submit` runs one job for a project:
 *
 *   1. policy: `process` with `{ op, provider: 'local' }` (transcription, image_proxy, video_proxy,
 *      ocr), evaluated by the repo with the system tz and `now`; a deny is audited through the repo
 *      and thrown as PolicyDeniedError before the worker is contacted. An allow is audited once per
 *      run of the job (R367): at its submission, not again when a pending job is resubmitted.
 *      `capture.download` is not evaluated here: the caller has already passed (and audited) a
 *      `capture` decision.
 *   2. a record in the project's job journal (`<Project>/jobs/journal.jsonl`, sealed in encrypted
 *      projects, R31; see job-journal.ts), written before the `jobs` row of the index, which is
 *      only a cache of it (status queued → running → done | failed | cancelled), so that a job
 *      the app did not see finish is resubmitted on the next launch (`resumePending`, which reads
 *      the journals). `capture.download` is never resumed (its capture decision and caller are
 *      gone): it is marked failed `INTERRUPTED`, and leftover `.tmp/capture-*` / `worker-*` /
 *      `batch-*` folders are swept. A read-only library records nothing (and resumes nothing).
 *   3. a private temp folder `<Library>/.tmp/worker-<id>/` (0700): an encrypted input is decrypted
 *      into it (0600), and the worker writes its outputs there. Decision 38 (b): for an encrypted project this folder is
 *      `worker-<id>/` in the private folder of this computer (working-copies.ts), never under the library's folder, but
 *      for the one case `copiesArePrivate` leaves there; a result that goes into the job's own folder of the library (a
 *      transcription's) goes, sealed, into `<Library>/.tmp/worker-sealed-<id>/`. FR-1074: a download of ANY project works
 *      there too (the browser's sign-ins lie where the tool works); its details files come over without them (`withoutSignIns`).
 *   4. polling every 500 ms, progress forwarded; an aborted signal cancels the worker job. FR-863: the worker keeps a
 *      finished job until one cancel reaches it, so the job's end, once fetched, is acknowledged with that cancel.
 *   5. outputs are moved to the caller's `output` (encrypted with the project key when the project
 *      is encrypted or the decision requires it); the temp folder is removed in `finally`.
 *      FR-825 point 4: an encrypted project's transcription asks the worker for its two texts in the
 *      job's result instead of files, and they are written sealed from memory (never plain on disk).
 *
 * FR-828 point 4: given a job process launcher (`jobProcess`, as the app's service and command line give), a client runs
 * each transcription in a process of its own (job-process.ts) instead of the worker's HTTP path: the process is killed
 * (SIGKILL) inside `lockProject` at its project's lock, at the caller's cancel, at a destruction of its recording and at
 * the client's close, and its exit is awaited (a lock's only up to LOCK_CANCEL_BOUND_MS). One at a time.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { close as closeFd, existsSync } from "node:fs";
import * as fsp from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import type { Asset, EntityType, PolicyDecision, ProcessingOp } from "@ao/core";
import { decryptStream, encryptStream } from "./crypto/format.js";
import { checkWrite, copyFileAtomic, renameWithRetry, writeFileAtomic } from "./fs/atomic.js";
import { isDiskFull } from "./fs/disk-full.js";
import { insideFolder, insideLibrary, libraryRealRoot, realOrNearest, within } from "./fs/inside-library.js";
import type { IndexDb } from "./index/db.js";
import {
  LOCKED_CODE, UNFINISHED, appendJobRecords, appendNewJobRecord, assertNoSecrets, claimJobRecord, compactJobJournal, errorCode, fromLibraryPath, isPending,
  readJobJournal, refreshJobRows, toLibraryPath, upgradeLegacyJobs, upsertJobRow, type JobAbout, type JobInputAsset, type JobRecord, type JobStatus,
  type ProjectKey, type StoredJob, type WorkerJobType,
} from "./job-journal.js";
import { NotFoundError, PolicyDeniedError, ProjectLockedError } from "./repo/errors.js";
import { activeTemp, heldTemp, holdPlace, isStaleWorkDir, releasePlace } from "./tmp-registry.js";
import { holdRemoveAndOwn } from "./lock-overwrites.js";
import { closingSignal, holdLibrary, holdsLibraryOnceAnswered, isClosed, onClose, type Library } from "./library.js";
import { beingDestroyed, enterJob, removeStaleEntry, setAsideAndHold, type JobHandle } from "./destroy-jobs.js";
import { openForOverwriteSync, overwriteDetached, shredPath } from "./fs/shred.js";
import { encryptBytes, makeInside } from "./repo/io.js";
import { authorizeProcessing, copiesInPrivateFolder, downloadsInPrivateFolder, projectDataKey, projectEncrypted, repoLibrary, type Repo } from "./repo/repo.js";
import { clearWorkingCopies, leaveOutPlaces, privateFolder, withoutPrivatePlaces } from "./working-copies.js";
import { acquireSlot, devWorkerPython, jobProcessSeams, withTelemetryOff, workerArgv, type JobProcess, type JobProcessLauncher, type JobProcessRequest } from "./job-process.js";

export type { JobAbout, JobInputAsset, JobRecord, WorkerJobType } from "./job-journal.js";

/** The processing op each job type is evaluated as (null: the caller passed a `capture` decision). */
export const JOB_OPS: Record<WorkerJobType, ProcessingOp | null> = {
  "audio.transcribe": "transcription",
  "capture.download": null,
  "image.proxy": "image_proxy",
  "video.proxy": "video_proxy",
  "pdf.ocr": "ocr",
};

/** Job types whose `output` is a folder; the others produce a file (pdf.ocr also `<output>.txt`). */
const DIR_OUTPUTS: ReadonlySet<WorkerJobType> = new Set(["audio.transcribe", "capture.download"]);

/**
 * FR-825 point 4: job types whose results an encrypted project's job asks the worker to return as texts in its result
 * (`params.returnText`), with the only names they may have; they are written sealed from memory, never plain.
 */
const TEXT_RESULTS: Partial<Record<WorkerJobType, readonly string[]>> = { "audio.transcribe": ["segments.json", "transcript.vtt"] };

export interface WorkerJob {
  type: WorkerJobType;
  /**
   * Absolute path of the input file, or the URL for `capture.download`. It must lie inside the
   * library, or be the file of `inputAsset` (a file linked in place): anything else is refused
   * with a TypeError (R379: the journal stores no absolute path).
   */
  input: string;
  /** The input is in the library's encrypted file format (decrypted with the project key first). */
  inputEncrypted?: boolean;
  /** The asset whose linked file `input` is: the journal records the asset, not the path (R379). */
  inputAsset?: JobInputAsset;
  /** Final destination, inside the library (R379): a folder for audio.transcribe and capture.download, else a file. */
  output: string;
  params?: Record<string, unknown>;
  /** Entity recorded on a deny audit event. */
  entity?: { type: EntityType; id: string };
  /** Called with 0..1 whenever the worker reports progress. */
  onProgress?: (progress: number) => void;
  /**
   * Aborting cancels the job (the worker kills its child processes); it is recorded cancelled.
   * Aborting with a JobInterruptedError as the reason stops it the same way but leaves it pending
   * (no final line): it runs again at the next resubmission (a close, a shutdown; Task 62).
   */
  signal?: AbortSignal;
  /** The job's id (a UUID the caller chose, Task 62); refused when the journal already has it. Default: a new one. */
  id?: string;
  /** What the job is for (recorded on every line of it, Task 62). */
  about?: JobAbout;
  /**
   * FR-826 (1): looks at each finished file where the worker wrote it, before it is sealed and handed over (in an
   * encrypted project no second readable copy is made for it). A lock or a destruction does not wait for it. It only
   * looks, and says itself what it found; when it throws, the job fails. Not recorded: a rerun after a restart has none.
   */
  check?: (path: string) => Promise<void>;
  /**
   * Runs once the outputs are in place and before the job is recorded done (Task 62): e.g. storing
   * them in the library. When it throws, the job is recorded failed and the error is thrown. A crash
   * during it leaves the job running in the journal, so it runs once more at the next launch.
   */
  finish?: (result: JobResult) => Promise<void>;
}

/** What a resubmission's `prepare` may add to a job it reruns, and be told how it ended (Task 62). */
export interface ResumeExtras {
  /** The input and output worked out again from the library as it is now (e.g. after a move). */
  input?: string;
  inputEncrypted?: boolean;
  /** With `input`: the asset whose linked file it is (R379). */
  inputAsset?: JobInputAsset;
  output?: string;
  onProgress?: (progress: number) => void;
  signal?: AbortSignal;
  finish?: (result: JobResult) => Promise<void>;
  /** After the rerun: `claimed` false when another resubmission took the job first, or another rerun of this process runs it now (nothing ran here; no error). */
  onEnd?: (outcome: { claimed: boolean; result?: JobResult; error?: unknown }) => void;
}

/**
 * The reason to abort a job's signal with to stop it without recording an outcome: the job stays
 * pending and runs again at the next resubmission (Task 62: a close or shutdown, R142's rerun).
 */
export class JobInterruptedError extends Error {
  override name = "JobInterruptedError";
  constructor() {
    super("the job was interrupted; it runs again when the library is next opened");
  }
}

/** Tells a rerun's `onEnd` how it ended (its own failure must not break the resubmission). */
function tell(extras: ResumeExtras, outcome: Parameters<NonNullable<ResumeExtras["onEnd"]>>[0]): void {
  try {
    extras.onEnd?.(outcome);
  } catch {
    // the caller's bookkeeping
  }
}

const isInterrupt = (signal: AbortSignal | undefined): boolean => !!signal?.aborted && signal.reason instanceof JobInterruptedError;
const JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CLOSED = "the library was closed; the job runs again when it is next opened";
/** What a job whose input is missing fails with (the worker's own words for it). */
const INPUT_NOT_FOUND = "INPUT_NOT_FOUND";
const inputNotFound = () => new WorkerJobError(INPUT_NOT_FOUND, "the input file does not exist");

export interface JobResult {
  /** The client's job id (the `jobs` row). */
  id: string;
  type: WorkerJobType;
  /** Where its files are: the caller's `output`, or its place among the sealed results (`sealedPlace`). */
  output: string;
  /** Every file written under the destination. */
  files: string[];
  /** Worker meta, with worker temp paths rewritten to their final paths; a download's lists name only files inside `output`. */
  meta: Record<string, unknown>;
  /** True when the files were written encrypted with the project key. */
  encrypted: boolean;
}

export class WorkerJobError extends Error {
  override name = "WorkerJobError";
  constructor(
    readonly code: string,
    message: string,
    readonly detail?: string,
    /** The platform's own words for why it refused (the worker's `platformReason`: no link, at most 200 characters). */
    readonly platformReason?: string,
  ) {
    super(message);
  }
}

/** The worker could not be reached (or no longer accepts our token). The job stays pending. */
export class WorkerUnavailableError extends Error {
  override name = "WorkerUnavailableError";
}

/**
 * FR-834 (ruling 2): a job refused because a destruction of its input file is in progress (from before the destruction's
 * plan until it has returned). Nothing of the file was read, copied or sent. Like an unreachable worker, it leaves a
 * queue's entry pending (the destruction may fail): the queues bring it back; the service answers it with the words it
 * gives a file that is no longer there (409 CONFLICT).
 */
export class DestructionInProgressError extends WorkerUnavailableError {
  override name = "DestructionInProgressError";
  constructor() {
    super("the file is being destroyed; no job runs on it");
  }
}

/**
 * FR-834 (rulings 3, 5): a running job that a destruction of its input file ended (as a lock ends one: one cancel, a
 * bounded wait; its work folder destroyed). Nothing is recorded by the job: after a destruction that went through, its
 * journal record is ended (cancelled); after one that failed, it stays pending and runs again.
 */
export class JobEndedByDestructionError extends WorkerUnavailableError {
  override name = "JobEndedByDestructionError";
  constructor() {
    super("the job was ended because its file is being destroyed");
  }
}

/**
 * A worker failure about one of the optional tools (Task 48a, R126), naming it by its catalogue id
 * (`ffmpeg`, `ocr`, `speech-small`, `video-downloader` ...): TOOL_NOT_INSTALLED on an ordinary job
 * whose tool is missing, or a failed install, update or removal. Still a WorkerJobError.
 */
export class WorkerToolError extends WorkerJobError {
  override name = "WorkerToolError";
  constructor(
    code: string,
    message: string,
    readonly tool: string,
    detail?: string,
    platformReason?: string,
  ) {
    super(code, message, detail, platformReason);
  }
}

/** The worker's `platformReason`, kept only when it is a non-empty string (and never longer than the worker sends it). */
function platformReasonOf(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : undefined;
}

/** The error for a worker `{ code, message, detail?, tool?, platformReason? }`. */
function workerError(e: { code: string; message: string; detail?: string | undefined; tool?: string | undefined; platformReason?: unknown }): WorkerJobError {
  const reason = platformReasonOf(e.platformReason);
  return typeof e.tool === "string" && e.tool ? new WorkerToolError(e.code, e.message, e.tool, e.detail, reason) : new WorkerJobError(e.code, e.message, e.detail, reason);
}

export interface WorkerEndpoint {
  baseUrl: string;
  token: string;
}

export interface WorkerClientOptions {
  repo: Repo;
  worker: WorkerEndpoint;
  /**
   * The library index (an IndexHandle, or anything whose `db` is the live connection): its `jobs`
   * table is kept as a cache of the job journals. Optional: the journals are the record.
   */
  index?: { readonly db: IndexDb };
  /** Poll interval (default 500 ms). */
  pollMs?: number;
  /**
   * FR-828 point 4: runs each transcription in a process of its own (the app's service and command line give
   * `defaultJobProcessLauncher()`); without it a transcription goes to the worker's HTTP path, as before.
   */
  jobProcess?: JobProcessLauncher;
}

/** FR-828 point 4: the job types run in a process of their own when the client has a launcher. */
const OWN_PROCESS: ReadonlySet<WorkerJobType> = new Set(["audio.transcribe"]);
/** FR-828 point 4: after a job process's exit, how long its last frames may take to be read before they are given up. */
const FRAMES_AFTER_EXIT_MS = 1_000;
/**
 * FR-828 point 4: after a job process's last frame (`done`, `failed` or `refused`), how long it may take to exit before
 * the engine kills it (generous: a slow but healthy end is never cut; a helper that hangs there would hold the one slot).
 */
export const EXIT_AFTER_LAST_FRAME_MS = 10_000;

/** Resolves once every one of `ps` has settled, or at `untilMs` (Date.now() time), whichever comes first. Never rejects. */
function allUntil(ps: Array<Promise<unknown>>, untilMs: number): Promise<void> {
  if (!ps.length) return Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    Promise.allSettled(ps).then(() => undefined),
    new Promise<void>((r) => (timer = setTimeout(r, Math.max(0, untilMs - Date.now())))),
  ]).finally(() => clearTimeout(timer));
}

/** A job process's `failed` or `refused` error, used only when it has the worker's shape (else a plain failure). */
function frameError(e: unknown): NonNullable<WorkerJobState["error"]> {
  const o = e as Record<string, unknown> | null;
  if (!o || typeof o !== "object" || typeof o.code !== "string" || !o.code || typeof o.message !== "string") return { code: "FAILED", message: "the job failed" };
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  const detail = str(o.detail);
  const tool = str(o.tool);
  const platformReason = str(o.platformReason);
  return { code: o.code, message: o.message, ...(detail ? { detail } : {}), ...(tool ? { tool } : {}), ...(platformReason ? { platformReason } : {}) };
}

interface WorkerJobState {
  id: string;
  status: "queued" | "running" | "done" | "failed" | "cancelled";
  progress?: number;
  /** `texts` (FR-825 point 4): parsed from the worker's answer, never trusted (see `takeTexts`). */
  result?: { output: string; meta?: Record<string, unknown>; texts?: unknown };
  error?: { code: string; message: string; detail?: string; tool?: string; platformReason?: string };
}

const TERMINAL = new Set(["done", "failed", "cancelled"]);
/**
 * FR-825: how long a job cut by its project's lock waits, counted from the lock, for the media worker to answer the one
 * cancel it is sent and to report the job ended. The lock itself waits for none of it (the job's work folder is removed
 * inside `lockProject`); a worker that does not answer within it is left: the job ends all the same.
 */
export const LOCK_CANCEL_BOUND_MS = 2_000;

/** FR-828 Part 0: the libraries whose close already drains the lock's held copies. */
const overwritesDrained = new WeakSet<Library>();

/**
 * FR-825 (R852 2): how often the background "tail" of a job its project's lock cut, whose worker had not said within
 * LOCK_CANCEL_BOUND_MS that the job stopped, asks the worker how the job stands (until it says it ended).
 */
export const LOCK_TAIL_POLL_MS = 1_000;

/** FR-825: what a job of an encrypted project knows of its project's lock (one per run of a job). No key, no content. */
/** FR-828 point 4, FR-1210 (2): what a job that runs in a process of its own shares with that process's run. */
interface OwnRef {
  /** The job's own process, once started (killed by the lock and a destruction). */
  proc?: JobProcess;
  /** Its transcription slot, when a lock's bound passed before its exit (given back by the exit tail, at the exit). */
  release?: () => void;
  /** The unencrypted copy of its input, when one was made (never the input itself). */
  copy?: string;
  /** A descriptor on that copy, opened as its name went; closed, or zeroed and closed, by the job. */
  held?: number;
  /** Settles (never rejects) once the copy's name has gone. */
  unnamed?: Promise<void>;
}

interface LockCut {
  /** When the lock cut the job (Date.now()); 0 while it has not. */
  at: number;
  /** The job was sent to the worker (or its sending began): the worker may hold it. */
  posted: boolean;
  /** The one cancel was sent (by the lock or by the caller's own abort). */
  cancelSent: boolean;
  /** FR-863: a cancel of this job was answered by the worker (it has dropped, or will never set, the job's result). */
  cancelAnswered: boolean;
  /** The worker reported the job ended: it writes nothing more. */
  ended: boolean;
  /** FR-834: what cut the job first: its project's lock, or a destruction of its input (unset while neither has). */
  by?: "lock" | "destroy";
}

/** FR-825: the stop of a cancel sent for a job of an encrypted project: its lock, or LOCK_CANCEL_BOUND_MS (none for a plain one). */
function lockBound(lockStop: AbortSignal | undefined): AbortSignal | undefined {
  return lockStop ? AbortSignal.any([lockStop, AbortSignal.timeout(LOCK_CANCEL_BOUND_MS)]) : undefined;
}

/** Waits `ms`, or less when `signal` is aborted meanwhile. */
function sleepUnless(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}
/** Failed polls retried (with backoff) before the worker is treated as gone. */
const POLL_RETRIES = 3;

/** Job ids being run by any client of this process (a fast path; the journal claim is what guarantees one run). */
const claimed = new Set<string>();

/**
 * FR-1188: `<project id> <job id>` of the jobs whose finish step has succeeded in this process and whose end is not recorded
 * yet (a drive without an answer as the project was locked, or the library closed). Taken up again, such a job is only
 * recorded as done: run again, it would store its outcome twice. Ids only; of the process, so that they outlive a client.
 */
const outcomeStored = new Set<string>();

/** Whether a job is being run by a worker client of this process now (R466 M6: running, not "waiting to run again"). */
export function jobRunningHere(id: string): boolean {
  return claimed.has(id);
}

/** Another resubmission claimed the job first (or it has finished): nothing to do. */
class NotClaimed extends Error {}

export class WorkerClient {
  private readonly repo: Repo;
  private readonly worker: WorkerEndpoint;
  private readonly index?: { readonly db: IndexDb };
  /** The newest record of each job this client is running (the base of its next line). */
  private readonly records = new Map<string, JobRecord>();
  private readonly pollMs: number;
  private readonly active = new Set<string>();
  /** R142: the project key each running job captured at its start (a copy, zeroed when the job ends). */
  private readonly keys = new Map<string, NonNullable<ProjectKey>>();

  constructor(opts: WorkerClientOptions) {
    this.repo = opts.repo;
    this.worker = opts.worker;
    this.index = opts.index;
    this.pollMs = opts.pollMs ?? 500;
    this.jobProcess = opts.jobProcess;
  }

  /** FR-828 point 4: the launcher of the job processes (none: the worker's HTTP path). */
  private readonly jobProcess?: JobProcessLauncher;
  /** FR-828 point 4: the live job processes (each removed at its exit). */
  private readonly own = new Set<{ projectId: string; proc: JobProcess }>();
  /** FR-828 point 4: every run of a job (any kind) this client has in hand; `settled` resolves at the end of its `finally`. */
  private readonly runs = new Set<{ projectId: string; settled: Promise<void> }>();
  /** FR-828 point 4: places a lock holds for a job process that had not exited by the bound (freed at its exit). */
  private readonly exitTails = new Set<Promise<void>>();
  /**
   * FR-828 Part 0: one close drain of the lock's held copies per library (lock-overwrites.ts). A lock that arrives while
   * its library's close is already running is not taken by that close (the close's drain took its list of entries when
   * it started, and a drain registered now comes too late to be run), so its entry has only its timer.
   */
  private readonly watchClose = (drain: () => Promise<void>): void => {
    const lib = repoLibrary(this.repo);
    if (overwritesDrained.has(lib)) return;
    overwritesDrained.add(lib);
    onClose(lib, { drain, holdsTurn: () => false });
  };

  /**
   * FR-828 point 4: resolves once every job process of the project has exited and been reaped, or at `untilMs` (a
   * Date.now() time), whichever comes first. Only that project's processes. Never rejects.
   */
  processesEnded(projectId: string, untilMs: number): Promise<void> {
    return allUntil([...this.own].filter((e) => e.projectId === projectId).map((e) => e.proc.exited), untilMs);
  }

  /**
   * FR-828 point 4: resolves once every run of the project's jobs (any kind) this client has in hand has settled (its
   * `finally` done: journal line written, key copy dropped, place freed or held), or at `untilMs`. Never rejects.
   */
  settledFor(projectId: string, untilMs: number): Promise<void> {
    return allUntil([...this.runs].filter((e) => e.projectId === projectId).map((e) => e.settled), untilMs);
  }

  /** Test seam: how many captured project keys running jobs hold (0 once every job has ended). */
  get heldKeys(): number {
    return this.keys.size;
  }

  /** Closed (Task 62): nothing more is written to any journal, nothing more is stored. */
  private closed = false;
  /** Journal writes and `finish` steps in progress (`close` waits for them). */
  private readonly writing = new Set<Promise<unknown>>();

  /** Runs one write unless the client is closed (then WorkerUnavailableError: the job stays pending). */
  private async write<T>(fn: () => Promise<T>): Promise<T> {
    if (this.closed) throw new WorkerUnavailableError(CLOSED);
    const p = fn();
    this.writing.add(p);
    try {
      return await p;
    } finally {
      this.writing.delete(p);
    }
  }

  /**
   * Closes the client before its library's lock is released (Task 62, N-5): from now on it appends
   * no journal line, stores nothing and starts nothing; resolves once the writes in progress have
   * ended. A job still running then gets no final line: it stays pending and runs again at the
   * next launch. Stop running jobs first (abort with JobInterruptedError) so the worker stops too.
   */
  async close(): Promise<void> {
    this.closed = true;
    // FR-828 point 4: every job process is killed, and its exit awaited (within the bound); its job stays pending.
    const procs = [...this.own].map((e) => e.proc);
    for (const p of procs) p.kill();
    await allUntil(procs.map((p) => p.exited), Date.now() + LOCK_CANCEL_BOUND_MS);
    this.ending.abort(); // FR-825: the tails end (a held place stays held until the process ends)
    while (this.writing.size) await Promise.allSettled([...this.writing]);
    while (this.tails.size) await Promise.allSettled([...this.tails]);
  }

  /** FR-825 (R852 2): aborted when the client is closed: the tails of jobs a lock cut end. */
  private readonly ending = new AbortController();
  /** FR-825 (R852 2): the tails running now (each holds a worker job id, or its pending send, and a folder's name). */
  private readonly tails = new Set<Promise<void>>();
  /**
   * FR-825 (R866 2, R869 1): tails waiting for their job's send or for their one cancel (each bounded on its own, never cut
   * by a close): `close()` does not wait for them. A tail moves to `tails` once it polls (a close ends that at once).
   */
  private readonly lateTails = new Set<Promise<void>>();

  /**
   * FR-825 (R857 3): how a job a lock cut is offered again once its life is over (its place freed) and its project is
   * unlocked: by default the project's pending jobs through `resumePending(projectId)`; the app gives its own (the same
   * offer its unlock makes, with each rerun's finish step). Never rejects; logs nothing.
   */
  private reoffer: (projectId: string) => void = (projectId) => void this.resumePending(projectId).catch(() => {});

  /** FR-825 (R857 3): the app's own way to offer a project's pending jobs again (as at its unlock). */
  setReoffer(fn: (projectId: string) => void): void {
    this.reoffer = fn;
  }

  /** FR-825 (R857 3): offers a project's pending jobs again, once a job its lock cut has ended, if it is unlocked now. */
  private reofferIfFree(projectId: string): void {
    try {
      if (this.closed || this.ending.signal.aborted || !this.repo.isUnlocked(projectId)) return;
      this.reoffer(projectId);
    } catch {
      // never thrown from here
    }
  }

  /** Test seam: resolves once every tail of a job a lock cut has ended. */
  async tailsEnded(): Promise<void> {
    while (this.tails.size || this.lateTails.size) await Promise.allSettled([...this.tails, ...this.lateTails]);
  }

  submit(projectId: string, job: WorkerJob): Promise<JobResult> {
    if (job.id !== undefined && !JOB_ID.test(job.id)) return Promise.reject(new TypeError("a worker job's id must be a UUID"));
    return this.run(job.id ?? randomUUID(), projectId, job, undefined, job.id !== undefined);
  }

  /**
   * Records a pending job (queued, running in no process, or cancelled by a lock) as cancelled, so
   * it is never run again (Task 62). Claimed like a rerun, so a resubmission and a cancel cannot
   * both win. False when the job is not pending, unknown, or running in this process (stop that
   * one through its signal instead).
   */
  async cancelPending(projectId: string, id: string): Promise<boolean> {
    if (this.closed) return false;
    return this.write(() => cancelPendingJob(this.repo, projectId, id, this.index));
  }

  /**
   * Resubmits jobs whose newest journal record is queued or running (the app quit or the worker
   * died before they finished). Call once at launch, before new submissions; stale worker temp
   * folders are removed. Works from the journals alone: rows written before the journal existed
   * are first written into them (`upgradeLegacyJobs`), each readable journal is compacted when
   * mostly superseded, and the index rows are made to match it. Journals of locked encrypted
   * projects cannot be read: their jobs stay pending (rows the index knows are reported with
   * ProjectLockedError). A read-only library is not written to: nothing is resumed. Jobs cancelled
   * because their project was locked before they started are resubmitted too (R142): the app calls
   * this for that one project (`projectId`) when it is unlocked, as registered work (R106).
   *
   * Each rerun is claimed in the journal first (`claimJobRecord`): of overlapping resubmissions
   * exactly one runs a given pending record; the others skip it. `shouldStop` is asked before each
   * job (a move or close stops resubmission between jobs; calling this again later continues).
   * `signal` is given to each rerun: aborted with JobInterruptedError, it stops the job in hand,
   * which stays pending, and no further job starts (Task 62, N-5). `prepare` may add progress, a
   * signal and a finish step to a rerun (e.g. storing a transcript) and is told how it ended. A job whose finish step
   * succeeded earlier in this process is not run again: it is recorded as done, and reported without a result (FR-1188).
   */
  async resumePending(
    projectId?: string,
    opts: { shouldStop?: () => boolean; signal?: AbortSignal; prepare?: (rec: JobRecord) => ResumeExtras | undefined | Promise<ResumeExtras | undefined> } = {},
  ): Promise<Array<{ id: string; projectId: string; result?: JobResult; error?: unknown }>> {
    const library = repoLibrary(this.repo);
    if (library.mode !== "read-write" || this.closed) return [];
    const hold = () => holdLibrary(library); // FR-1188
    await this.removeStaleTemp();
    const db = this.db();
    if (db) await this.write(() => upgradeLegacyJobs(db, library.root, { get: (keyId: string) => this.keyById(keyId) }, hold)).catch(() => undefined);
    const out: Array<{ id: string; projectId: string; result?: JobResult; error?: unknown }> = [];
    const todo: JobRecord[] = [];
    const opened: Array<{ folder: string; id: string; key: ProjectKey }> = [];
    // R400 (c): what is returned for a job names no path (Node's own messages can quote one).
    const report = (id: string, pid: string, error: unknown) => out.push({ id, projectId: pid, error: pathless(error, library.root) });
    for (const p of this.repo.listProjects()) {
      if (projectId !== undefined && p.id !== projectId) continue;
      let key: { key: Uint8Array; keyId: string } | null;
      try {
        key = projectDataKey(this.repo, p.id);
      } catch (error) {
        if (!(error instanceof ProjectLockedError)) throw error;
        // FR-896: the connection live now (a swap since the start closes the one taken above); no await in between.
        const live = this.db();
        const rows = (live ? live.prepare("SELECT id FROM jobs WHERE project_id = ? AND status IN ('queued', 'running') ORDER BY created_at, id").all(p.id) : []) as Array<{ id: string }>;
        for (const r of rows) out.push({ id: r.id, projectId: p.id, error });
        continue;
      }
      try {
        await this.write(() => compactJobJournal(library.root, p.folder, p.id, key, undefined, undefined, hold));
        opened.push({ folder: p.folder, id: p.id, key });
        const journal = await this.write(() => refreshJobRows(() => this.db(), library.root, p.folder, p.id, key));
        for (const r of journal.records.values()) if (isPending(r)) todo.push(r);
      } catch (error) {
        report("", p.id, error);
      }
    }
    todo.sort((a, b) => (a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt.localeCompare(b.createdAt)));
    for (const rec of todo) {
      if (opts.shouldStop?.() || opts.signal?.aborted || this.closed) break;
      if (claimed.has(rec.id)) continue; // running in this process now
      if (rec.kind === "capture.download" || !rec.job) {
        // Never resumed: a capture's caller (and the capture decision it made) is gone, and its
        // output folder has been swept; the researcher captures the link again. A record without
        // its job (from before the journal, unreadable) cannot run again either.
        const code = rec.kind === "capture.download" ? "INTERRUPTED" : "UNRECOVERABLE";
        const ok = await this.claim(rec, { ...this.next(rec, "failed", code), attempt: randomUUID() }).catch(() => false);
        if (!ok) continue;
        out.push({
          id: rec.id,
          projectId: rec.projectId,
          error: new WorkerJobError(code, code === "INTERRUPTED" ? "the capture was interrupted; capture the link again" : "the job's record cannot be read; start it again"),
        });
        continue;
      }
      // FR-834 (ruling 2): a destruction of its input is in progress: not run now (left pending, nothing reported).
      if (beingDestroyed({ root: library.root, projectId: rec.projectId, ...(rec.job.inputAsset ? { inputAsset: rec.job.inputAsset } : { input: fromLibraryPath(library.root, rec.job.input) }) })) continue;
      let extras: ResumeExtras;
      let input: { path: string; encrypted: boolean; asset?: JobInputAsset } | undefined;
      let output: string | undefined;
      try {
        extras = (await opts.prepare?.(rec)) ?? {};
        // R379: the stored paths resolved against the library's root now (or the linked asset's
        // record); what `prepare` worked out again takes their place.
        input =
          extras.input !== undefined
            ? { path: extras.input, encrypted: extras.inputEncrypted === true, ...(extras.inputAsset ? { asset: extras.inputAsset } : {}) }
            : await this.storedInput(rec.projectId, rec.job);
        output = extras.output ?? fromLibraryPath(library.root, rec.job.output);
        // R400 (b): a line that would read outside the library or write outside its work folder
        // (by real path) is settled as a missing input, before anything is sent.
        if (input && output !== undefined && !(await this.placesAllowed(rec.projectId, { type: rec.job.type, input: input.path, ...(input.asset ? { inputAsset: input.asset } : {}), output }))) {
          input = undefined;
        }
      } catch (error) {
        report(rec.id, rec.projectId, error); // left pending, as it was
        continue;
      }
      // FR-1188: its outcome is stored already: only its end is recorded. Not possible now: it stays pending, for the next time.
      const stored = `${rec.projectId} ${rec.id}`;
      if (outcomeStored.has(stored)) {
        const ok = await this.claim(rec, { ...this.next(rec, "done"), attempt: randomUUID() }).catch(() => false);
        tell(extras, { claimed: ok });
        if (ok) {
          outcomeStored.delete(stored);
          out.push({ id: rec.id, projectId: rec.projectId });
        }
        continue;
      }
      // FR-838 (1): a record whose stored input is a destroyed file (the note that ends it was never written) is ended
      // quietly as cancelled, as its destruction would have ended it: nothing is sent, nothing is reported.
      if (extras.input === undefined && (await this.inputDestroyed(rec.projectId, rec.job))) {
        await this.write(() => cancelPendingJob(this.repo, rec.projectId, rec.id, this.index)).catch(() => false);
        tell(extras, { claimed: false });
        continue;
      }
      if (!input || output === undefined) {
        // The input is not in this library (an old line naming where the library was before a
        // move, an asset that is gone): it fails as a missing input does, recorded once.
        const error = inputNotFound();
        const ok = await this.claim(rec, { ...this.next(rec, "failed", INPUT_NOT_FOUND), attempt: randomUUID() }).catch(() => false);
        tell(extras, { claimed: ok, ...(ok ? { error } : {}) });
        if (ok) out.push({ id: rec.id, projectId: rec.projectId, error });
        continue;
      }
      const signals = [opts.signal, extras.signal].filter((s): s is AbortSignal => s !== undefined);
      const { inputAsset: _stored, ...recorded } = rec.job;
      const job: WorkerJob = {
        ...recorded,
        input: input.path,
        inputEncrypted: input.encrypted,
        ...(input.asset ? { inputAsset: input.asset } : {}),
        output,
        ...(extras.onProgress ? { onProgress: extras.onProgress } : {}),
        ...(signals.length ? { signal: signals.length === 1 ? signals[0]! : AbortSignal.any(signals) } : {}),
        ...(extras.finish ? { finish: extras.finish } : {}),
      };
      try {
        const result = await this.run(rec.id, rec.projectId, job, rec);
        tell(extras, { claimed: true, result });
        out.push({ id: rec.id, projectId: rec.projectId, result });
      } catch (error) {
        // Another rerun of this process holds the job (both passed the check above before either ran
        // it): not claimed here, as when the journal's claim went to another (R486 c). The run that
        // holds it goes on and is followed; this one neither fails it nor reports it.
        const heldHere = (error instanceof WorkerJobError && error.code === "ALREADY_RUNNING") || error instanceof DestructionInProgressError;
        const took = !(error instanceof NotClaimed) && !heldHere;
        tell(extras, took ? { claimed: true, error } : { claimed: false });
        if (took) report(rec.id, rec.projectId, error);
      }
    }
    // R400 (e): once the jobs are settled, a journal still holding a line with an absolute path
    // (an old line now superseded) is compacted, so that none is left after the first resume.
    for (const j of opened) {
      if (this.closed) break;
      const rewritten = await this.write(() => compactJobJournal(library.root, j.folder, j.id, j.key, undefined, undefined, hold)).catch(() => false);
      if (rewritten) await this.write(() => refreshJobRows(() => this.db(), library.root, j.folder, j.id, j.key)).catch(() => undefined);
    }
    return out;
  }

  // ---- internals ----

  private async run(id: string, projectId: string, job: WorkerJob, resumed?: JobRecord, chosenId = false): Promise<JobResult> {
    if (this.closed) throw new WorkerUnavailableError(CLOSED);
    if (claimed.has(id)) throw new WorkerJobError("ALREADY_RUNNING", "the job is already running");
    // FR-825 (R852 1): a job whose place a lock holds (its worker job has not said it stopped) does not run again yet:
    // the old worker job may still write there. It stays pending (a rerun reports it as held here, R486 c).
    if (heldTemp.has(`worker-${id}`)) throw new WorkerJobError("ALREADY_RUNNING", "the job is already running");
    // FR-834 (ruling 2): a job on a file a destruction is destroying is refused before anything of the file is read; else
    // it is registered (in the same step) so that such a destruction can end it.
    const root = repoLibrary(this.repo).root;
    const sealed = projectEncrypted(this.repo, projectId) ? sealedPlace(root, id, job) : undefined;
    // Decision 38 (b): nor before the place of its sealed result is free (a destruction that failed lets it go in the end).
    if (sealed !== undefined && heldTemp.has(basename(sealed.folder))) throw new WorkerJobError("ALREADY_RUNNING", "the job is already running");
    const on = { root, projectId, ...(job.inputAsset ? { inputAsset: job.inputAsset } : job.type === "capture.download" ? {} : { input: job.input }) };
    const ending = enterJob(on);
    if (!ending) throw new DestructionInProgressError();
    // Decision 38 (b): the folder of its sealed result is the job's second one: such a destruction sets it aside too, and
    // frees its place once the job has left (as a queue's own folder). Given up again when the job turns out not to use one.
    const sealing = sealed === undefined ? undefined : enterJob({ ...on, folder: sealed.folder });
    // FR-834 (ruling 5): after the destruction that ended it, the job is ended for good in its journal (it went through),
    // or offered again (it failed: the job is pending, as after a lock).
    // FR-837 (R892): how it went is kept (`life.destroyed`) for a folder left in place, whose place is released later.
    const life: { cutEnded: boolean; destroyed?: boolean } = { cutEnded: false };
    ending.onAfter(async (destroyed) => {
      life.destroyed = destroyed;
      if (destroyed) await this.cancelPending(projectId, id).catch(() => false);
      else this.reofferIfFree(projectId);
    });
    sealing?.onAfter((destroyed) => {
      if (!destroyed) void sealing.shredded.then(() => this.reofferIfFree(projectId));
    });
    claimed.add(id);
    // FR-828 point 4: the run in hand, until the very end of its `finally` (`settledFor`).
    let settle!: () => void;
    const run = { projectId, settled: new Promise<void>((r) => (settle = r)) };
    this.runs.add(run);
    try {
      return await this.runClaimed(id, projectId, job, resumed, chosenId, life, ending, sealed && { ...sealed, unused: () => sealing?.leave() });
    } catch (err) {
      leaveOutPlaces(err); // decision 38 (b): no error of a job names the private folder
      throw err;
    } finally {
      if (runSeams.beforeEnd && process.env.NODE_ENV === "test") await runSeams.beforeEnd().catch(() => {});
      // FR-1284 (2): every line of the run's end runs whatever an earlier one did (the run always leaves the client's
      // hand, settled); the first error is thrown at the end, in place of the job's outcome as any error of an end.
      let runEndError: { thrown: unknown } | undefined;
      const keepRunEnd = (e: unknown) => void (runEndError ??= { thrown: e });
      try {
        claimed.delete(id);
      } catch (e) {
        keepRunEnd(e);
      }
      try {
        ending.leave();
      } catch (e) {
        keepRunEnd(e);
      }
      try {
        sealing?.leave();
      } catch (e) {
        keepRunEnd(e);
      }
      try {
        // FR-825 (R857 3): a job a lock cut, ended with its place freed: its project's pending jobs are offered again (an
        // unlock meanwhile found it still running here and passed it over).
        if (life.cutEnded) this.reofferIfFree(projectId);
      } catch (e) {
        keepRunEnd(e);
      }
      try {
        this.runs.delete(run);
      } catch (e) {
        keepRunEnd(e);
      }
      try {
        settle();
      } catch (e) {
        keepRunEnd(e);
      }
      if (runEndError) throw runEndError.thrown;
    }
  }

  private async runClaimed(
    id: string,
    projectId: string,
    job: WorkerJob,
    resumed: JobRecord | undefined,
    chosenId: boolean,
    life: { cutEnded: boolean; destroyed?: boolean },
    ending: JobHandle,
    sealed: (SealedPlace & { unused(): void }) | undefined,
  ): Promise<JobResult> {
    // FR-969: link downloads, profile listings and their transcripts stage outside a repository turn.
    // Keep the submitting session separate from job.signal (an ordinary cancel can race a completed job).
    const lib = repoLibrary(this.repo);
    const closing = closingSignal(lib);
    const checkCapture = !resumed && !job.finish && DIR_OUTPUTS.has(job.type) ? () => {
      if (isClosed(lib)) throw new WorkerUnavailableError(CLOSED);
      if (closing?.aborted) throw new WorkerJobError("CANCELLED", "the job was cancelled");
    } : undefined;
    let decision: PolicyDecision | undefined;
    let stored: StoredJob;
    try {
      const op = JOB_OPS[job.type];
      if (op === undefined) throw new TypeError(`unknown worker job type "${String(job.type)}"`);
      assertNoSecrets(job.params ?? {}); // job records are kept in files: never a secret (R31)
      stored = await this.storedJob(projectId, job); // R379: no absolute path in the record
      if (!(await this.placesAllowed(projectId, job))) throw new TypeError("a worker job may read only inside the library and write only into its work folder");
      if (op !== null) {
        // R367: an allow is audited here, once per run of the job: when it is first submitted, not
        // when a pending job is run again (after a restart, an unlock or an interrupt it is the
        // same run, under the same journal record). The entry names the job's kind, its entity and
        // the processing asked for; nothing of the content. A deny is audited every time.
        const processing = { op, provider: "local" } as const;
        decision = await authorizeProcessing(
          this.repo,
          projectId,
          { action: "process", process: processing },
          { op: `worker.${job.type}`, entity: job.entity, ...(resumed ? {} : { auditAllow: { details: { process: processing } } }) },
        );
      }
    } catch (err) {
      // Task 62 (I3): a rerun refused for good (the rules, a job that can never run) ends with that
      // reason, claimed once in the journal, so no later launch evaluates (and audits) it again.
      if (resumed && (err instanceof PolicyDeniedError || err instanceof TypeError)) {
        const code = err instanceof PolicyDeniedError ? "POLICY_DENIED" : "UNRECOVERABLE";
        await this.claim(resumed, { ...this.next(resumed, "failed", code), attempt: randomUUID() }).catch(() => false);
      }
      throw err;
    }
    const live = projectDataKey(this.repo, projectId); // throws ProjectLockedError when locked
    // R142: the job keeps its own copy of the key from here to its end (a lock zeroes the ring's),
    // for its input, its sealed output and its journal lines; the copy is zeroed when it ends.
    const dataKey = live ? { key: Uint8Array.from(live.key), keyId: live.keyId } : null;
    if (dataKey) this.keys.set(id, dataKey);
    // FR-825 point 4: an encrypted project's transcription takes its texts in memory (the only place this is decided;
    // never recorded: every run decides again).
    const inMemory = dataKey !== null ? TEXT_RESULTS[job.type] : undefined;
    // FR-825: the stop the lock of this encrypted project aborts at once (`lockStopOf`, as imports and lookups use);
    // a project that is not encrypted has no lock: none is taken, and its job runs on as before.
    const lockStop = dataKey ? this.repo.lockStopOf(projectId) : undefined;
    // FR-834: the stop a destruction of the job's input aborts (any project, encrypted or not); the job's waits end at
    // either. A job of a plain project that no destruction ends runs as before.
    const destroyStop = ending.signal;
    const stop = lockStop ? AbortSignal.any([lockStop, destroyStop]) : destroyStop;
    // FR-834: a cancel the caller (or a failure) sends: bounded by the lock in an encrypted project (FR-825), and given
    // up when a destruction ends the job (no time-out of its own in a plain project, as before). FR-1222 (11): made when
    // the cancel is sent, so the bound counts from the cancel and not from the start of the job's run.
    const cancelStop = () => lockBound(lockStop ? stop : undefined) ?? destroyStop;
    // The caller's cancel alone keeps the stop made here, when the run begins, as before FR-1222 (11): made at the send it
    // would end a profile's list read at a close of the library as CANCELLED (an audit entry and an estimate's answer
    // where there was none), and that waits for the owner's word. The tests marked as failing in
    // fr863-worker-keeps-job.test.ts show what stays open.
    const callerCancelStop = cancelStop();
    const cut: LockCut = { at: 0, posted: false, cancelSent: false, cancelAnswered: false, ended: false };
    const lockedNow = () => dataKey !== null && (lockStop?.aborted === true || !this.repo.isUnlocked(projectId));
    // FR-834: what ended the job, if anything has: what cut it first, else a destruction, else its project's lock.
    const endedBy = (): "lock" | "destroy" | undefined => cut.by ?? (destroyStop.aborted ? "destroy" : lockedNow() ? "lock" : undefined);
    /** Ends the job as what cut it ends it (after the worker was asked to stop, when `workerId` is given). */
    const endIfCut = async (workerId?: string): Promise<void> => {
      const by = endedBy();
      if (!by) return;
      if (workerId !== undefined) await this.endForLock(workerId, cut);
      if (by === "destroy") throw new JobEndedByDestructionError();
      await this.cancelForLock(id, projectId, job);
    };
    const mustEncrypt = decision?.result === "allow_with_conditions" && decision.conditions.some((c) => c.type === "encrypt");
    if (mustEncrypt && !dataKey) throw new WorkerJobError("ENCRYPTION_REQUIRED", "the decision requires encryption but the project is not encrypted");
    const now = new Date().toISOString();
    const first: JobRecord = { v: 1, id, projectId, kind: stored.type, status: "queued", createdAt: now, updatedAt: now, job: stored, ...(job.about ? { about: job.about } : {}) };
    this.records.set(id, resumed ?? first);
    try {
      if (resumed) {
        // A rerun: claimed in the journal, once (R142); a second resubmission finds the claim.
        // Its job as it runs now (R379): an old line's absolute paths are written relative here.
        const next: JobRecord = { ...this.next(resumed, "queued"), job: stored, attempt: randomUUID() };
        if (!(await this.claim(resumed, next, dataKey))) throw new NotClaimed();
        this.records.set(id, next);
      } else if (chosenId) {
        // An id the caller chose is used once: never a second job under the same record.
        if (!(await this.appendFirst(first, dataKey))) throw new WorkerJobError("ALREADY_RUNNING", "a job with this id is already recorded");
      } else {
        await this.transition(id, "queued");
      }
    } catch (err) {
      this.records.delete(id);
      this.dropKey(id);
      throw err;
    }

    const root = lib.root;
    let tmp = join(root, ".tmp", `worker-${id}`);
    let output = job.output;
    // Decision 38 (b): the library's folder of a job that works in the private one (a transcription's), once it has it.
    let sealedDir: string | undefined;
    // FR-828 point 4: the job's own process, once started (killed by the lock and a destruction, below); `release`: its
    // transcription slot, when a lock's bound passed before its exit (given back by the exit tail, at the exit).
    // FR-1210 (2): `copy`: the unencrypted copy of its input, when one was made for it; `held`: a descriptor on that copy,
    // opened as its name went (`runOwnProcess`), until the job's last step; `unnamed`: settles once the name has gone.
    const ownRef: OwnRef = {};
    // FR-1210 (2): a destruction of the input that comes after the process's exit, while the job's last steps run, no
    // longer finds the copy in the work folder (FR-879: its name goes at the exit). What the job still holds of it is
    // zeroed then, once (`overwriteDetached`: only when no name reaches it); every error is swallowed, and the
    // descriptor is closed afterwards. Each close is started and never awaited: the last close of a removed file frees
    // its blocks, which must hold up neither a lock nor the service's one thread.
    let zeroing: Promise<void> | undefined;
    let zeroingAt = 0;
    const zeroHeld = () => {
      const fd = ownRef.held;
      if (fd === undefined) return;
      ownRef.held = undefined;
      zeroingAt = Date.now();
      zeroing = (ownRef.unnamed ?? Promise.resolve())
        .then(() => overwriteDetached(fd))
        .then(
          () => {},
          () => {},
        )
        .then(() => closeFd(fd, () => {}));
    };
    // A descriptor whose zeroing has not begun is let go, with nothing written: at the project's lock, at once (after a
    // lock the app keeps no descriptor on an unencrypted recording; a lock's zeroing is its own registry's), and at the
    // job's end when no destruction came (at a normal end the copy is removed, not overwritten).
    const letGo = () => {
      const fd = ownRef.held;
      if (fd === undefined) return;
      ownRef.held = undefined;
      closeFd(fd, () => {});
    };
    // FR-879: a job that runs in a process of its own takes its turn (one transcription at a time) BEFORE its input is
    // decrypted: `turn` is its release, from the grant until the turn is handed to `runOwnProcess` (`turnHandedOver`),
    // which gives it back, or leaves it to the exit tail. On every other way out it is given back below (finally).
    const ownProcess = this.jobProcess !== undefined && OWN_PROCESS.has(job.type);
    let turn: (() => void) | undefined;
    let turnHandedOver = false;
    const onLock = () => {
      if (cut.at) return;
      cut.at = Date.now();
      cut.by = "lock";
      ownRef.proc?.kill(); // FR-828 point 4: SIGKILL is sent before lockProject returns, before the folder's name goes
      // FR-828 Part 0 (R882): its files are opened, then the names go (as before), then they are zeroed at the bound.
      holdRemoveAndOwn(tmp, () => holdPlace(tmp), { root, projectId, at: cut.at, boundMs: LOCK_CANCEL_BOUND_MS, watchClose: this.watchClose });
      if (sealedDir !== undefined) holdPlace(sealedDir); // sealed: nothing to zero; it goes, as it did inside that folder
    };
    // FR-834 (ruling 4): a destruction of the input moves the work folder aside at once (the destruction overwrites and
    // removes it) and holds its place with an empty file, as the lock does.
    // R891 2: when it could not be moved aside, the folder is the destruction's to overwrite in place (`leftInPlace`).
    let leftInPlace = false;
    const onDestroy = () => {
      zeroHeld(); // FR-1210 (2): nothing reads the removed copy any more
      if (cut.at) return;
      cut.at = Date.now();
      cut.by = "destroy";
      ownRef.proc?.kill(); // FR-828 point 4: the process ends first (the folder is overwritten only after its exit)
      const aside = setAsideAndHold(tmp);
      if (aside !== undefined) ending.setAside(aside);
      leftInPlace = aside === tmp;
    };
    // FR-825 (R852 2): what the tail needs if the worker has not said within the bound that the job stopped.
    let workerId: string | undefined;
    let posting: Promise<{ id: string }> | undefined;
    this.active.add(id);
    activeTemp.add(`worker-${id}`);
    try {
      await makeInside(root, join(root, ".tmp"));
      // Decision 38 (b): asked once, here; every step below works with what was answered.
      const isDownload = job.type === "capture.download";
      if (isDownload ? await downloadsInPrivateFolder(this.repo, projectId) : dataKey && (await copiesInPrivateFolder(this.repo, projectId))) {
        tmp = await privatePlace(root, `worker-${id}`);
        if (sealed !== undefined) {
          sealedDir = sealed.folder;
          output = sealed.output;
          activeTemp.add(basename(sealedDir));
          await fsp.rm(sealedDir, { recursive: true, force: true });
          await privateDir(sealedDir);
        }
      } else sealed?.unused();
      await fsp.rm(tmp, { recursive: true, force: true });
      await privateDir(tmp);
      // FR-825: from here on the lock removes the folder itself, at once (a lock before this is seen just below).
      lockStop?.addEventListener("abort", letGo); // FR-1210 (2): listening until the job's very last step
      lockStop?.addEventListener("abort", onLock, { once: true });
      destroyStop.addEventListener("abort", onDestroy, { once: true });
      // R142: a job whose project is locked before it starts does not start (and decrypts nothing);
      // it runs again at the next unlock. FR-834: nor one whose input a destruction ended meanwhile.
      await endIfCut();
      checkCapture?.();
      // Refused here, before any wait for a turn (FR-879): this needs no look at the input.
      const inputKey = job.inputEncrypted ? dataKey : null;
      if (job.inputEncrypted && !inputKey) throw new WorkerJobError("INPUT_NOT_DECRYPTABLE", "the input is encrypted but the project is not");
      if (ownProcess) {
        const callerStop = () => {
          if (job.signal?.aborted) throw isInterrupt(job.signal) ? (job.signal.reason as JobInterruptedError) : new WorkerJobError("CANCELLED", "the job was cancelled");
        };
        // A lock or a destruction ended the wait, or came with the grant: the job ends as they end it (the caller's own
        // abort, if it came too, first).
        const endCut = async (): Promise<JobResult> => {
          callerStop();
          if (endedBy() === "destroy") throw new JobEndedByDestructionError();
          return await this.cancelForLock(id, projectId, job);
        };
        // The process's own temporary folder (empty; removed with the work folder), made before the wait.
        await privateDir(join(tmp, "tmp"));
        // FR-879: the wait for the turn. Nothing of the input has been read: while the job waits there is no copy of it.
        // The wait ends at a lock, a destruction, the caller's abort or the client's close.
        try {
          turn = await acquireSlot(AbortSignal.any([stop, this.ending.signal, ...(job.signal ? [job.signal] : [])]));
        } catch {
          if (stop.aborted) return await endCut();
          callerStop();
          throw new WorkerUnavailableError(CLOSED);
        }
        // Granted: every stop is checked again before the first byte is written (a lock in the same moment as the grant;
        // a turn granted after the client's close began writes nothing and starts nothing: the job stays pending).
        if (stop.aborted || endedBy()) return await endCut();
        callerStop();
        if (this.closed) throw new WorkerUnavailableError(CLOSED);
      }
      let input = job.input;
      if (inputKey) {
        await privateDir(join(tmp, "in"));
        input = join(tmp, "in", basename(job.input).replace(/\.enc$/i, ""));
        const getKey = (keyId: string) => (keyId === inputKey.keyId ? inputKey.key : undefined);
        // FR-825 (R852 4): the decryption ends at the lock (the copy's own stop, FR-780, lets go only of a source that
        // stopped answering; a large file read without pause would run on, holding the key): its stream is destroyed.
        // FR-1210 (3): and at the caller's stop (a person's Stop, an interrupt), so that the turn is not held, and every
        // waiting transcription with it, until a long recording is decrypted to its end.
        const copyStop = job.signal ? AbortSignal.any([stop, job.signal]) : stop;
        try {
          await copyFileAtomic(job.input, input, {
            [checkWrite]: checkCapture,
            transform: (r) => endsAtLock(r.pipe(decryptStream(getKey)), copyStop),
            mode: 0o600,
          });
        } catch (err) {
          // A copy that was cut (told by its error's class, never by its text), with the caller's stop come: the job ends
          // as the check after a complete copy ends it (the caller's stop first, when a lock or a destruction came too:
          // they take the work folder away, so the copy may also fail on that before any of it is read).
          // A copy that failed by itself fails as before, also when the stop arrives a moment later.
          if (job.signal?.aborted && (err instanceof CopyCut || cut.at)) throw isInterrupt(job.signal) ? (job.signal.reason as JobInterruptedError) : new WorkerJobError("CANCELLED", "the job was cancelled");
          throw err;
        }
        if (ownProcess) ownRef.copy = input;
      }
      const outDir = join(tmp, "out");
      await privateDir(outDir);
      const isDir = DIR_OUTPUTS.has(job.type);
      const workerOutput = isDir ? outDir : join(outDir, basename(output));
      const finalBase = isDir ? output : dirname(output);

      if (job.signal?.aborted) throw isInterrupt(job.signal) ? (job.signal.reason as JobInterruptedError) : new WorkerJobError("CANCELLED", "the job was cancelled");
      await endIfCut();
      checkCapture?.();
      // FR-825 point 4: what is sent (never recorded): an encrypted project's transcription asks for its texts.
      const params = inMemory ? { ...(job.params ?? {}), returnText: true } : (job.params ?? {});
      let state: WorkerJobState;
      if (ownProcess) {
        // FR-828 point 4: the job runs in a process of its own; undefined: a lock or a destruction cut it.
        // FR-879: its turn goes with it (given back there, or by the exit tail).
        turnHandedOver = true;
        const own = await this.runOwnProcess(id, projectId, job, { type: "audio.transcribe", input, output: workerOutput, params }, tmp, turn!, stop, lockStop, cut, ownRef, endedBy, checkCapture);
        if (!own) {
          if (job.signal?.aborted) throw isInterrupt(job.signal) ? (job.signal.reason as JobInterruptedError) : new WorkerJobError("CANCELLED", "the job was cancelled");
          if (endedBy() === "destroy") throw new JobEndedByDestructionError();
          return await this.cancelForLock(id, projectId, job);
        }
        state = own;
      } else {
        cut.posted = true;
        // FR-825: a lock while the job is being sent waits for the worker's answer (its id, to cancel it) at most until
        // the bound; then the job ends (cancelled-locked, below), the worker's answer or not.
        // R852 2 (M-3): the send itself is not given up at the bound: it goes on, and the tail cancels the worker's job by
        // the id that arrives. (Only the tail, once the client is closed, aborts it.)
        posting = this.request<{ id: string }>("POST", "/jobs", { type: job.type, input, output: workerOutput, params });
        posting.catch(() => {}); // followed below, or by the tail
        let sendTimer: ReturnType<typeof setTimeout> | undefined;
        let onLockWhileSending: (() => void) | undefined;
        const bound = new Promise<undefined>((resolve) => {
          onLockWhileSending = () => {
            sendTimer = setTimeout(() => resolve(undefined), Math.max(0, (cut.at || Date.now()) + LOCK_CANCEL_BOUND_MS - Date.now()));
          };
        });
        if (stop.aborted) onLockWhileSending!();
        else stop.addEventListener("abort", onLockWhileSending!, { once: true });
        try {
          const sent = await Promise.race([posting, bound]);
          if (!sent) throw new WorkerUnavailableError("the media worker did not answer in time");
          workerId = sent.id;
        } finally {
          stop.removeEventListener("abort", onLockWhileSending!);
          clearTimeout(sendTimer);
        }
        await endIfCut(workerId);
        try {
          await this.transition(id, "running");
        } catch (err) {
          // Not recorded as running: the worker must not go on with a job the library is not tracking.
          // FR-825 (R857 4): for a job of an encrypted project the cancel waits neither past a lock nor for ever.
          cut.cancelSent = true;
          await this.sendCancel(workerId, cut, cancelStop());
          throw err;
        }
        const polled = await this.poll(workerId, job, cut, stop, cancelStop, callerCancelStop);
        if (!polled) {
          // FR-825: the lock ended the wait. The worker is asked (once) to cancel, within a bound; then the job ends as
          // the caller's own abort, if it came too, asks; else cancelled-locked (R142: run again at the unlock).
          // FR-834: a destruction of its input ends the wait the same way; the job then ends unrecorded (pending).
          await this.endForLock(workerId, cut);
          if (job.signal?.aborted) throw isInterrupt(job.signal) ? (job.signal.reason as JobInterruptedError) : new WorkerJobError("CANCELLED", "the job was cancelled");
          if (endedBy() === "destroy") throw new JobEndedByDestructionError();
          return await this.cancelForLock(id, projectId, job);
        }
        cut.ended = true; // the worker reported the job ended: it writes nothing more
        state = polled;
      }

      if (state.status === "cancelled") throw isInterrupt(job.signal) ? (job.signal!.reason as JobInterruptedError) : new WorkerJobError("CANCELLED", "the job was cancelled");
      if (state.status === "failed") {
        throw workerError(state.error ?? { code: "FAILED", message: "the job failed" });
      }
      // FR-825 point 4: the texts are taken out of the answer at once (only checked ones are kept); a malformed answer fails.
      let texts = takeTexts(state, inMemory);
      // R142 (Task 62, I2): a job cannot finish on a project locked by now: nothing is published or
      // stored, it is recorded cancelled-locked (its job kept) and runs once at the next unlock.
      // FR-825: a job without a finish step too (OCR, viewing proxies): nothing is published after the lock.
      // FR-834: nor after a destruction of its input ended it.
      await endIfCut();
      // FR-825 point 4: asked for its texts, the worker handed over neither texts nor files: failed (never done with
      // nothing stored, never pending to run again for ever).
      if (inMemory && !texts && (await walkFiles(outDir).catch(() => [])).length === 0) throw new WorkerJobError("FAILED", "the job failed");
      if (job.check) {
        await unlessStopped(checkEach(job.check, outDir), stop);
        await endIfCut();
      }
      // Publishing, the finish step and the `done` line are one guarded write (M8, M9): a closed
      // client starts none of them (the job stays pending), and `close()` waits for all of them.
      // FR-834 (R891 1): publishing and the finish step read the work folder and do not end at a stop: a destruction
      // does not overwrite the folder under them (it waits for the job's end, or overwrites it then).
      ending.busy(true);
      return await this.write(async () => {
        // R400 (b): checked again just before publishing (a link planted while the job ran).
        if (!(await outputInWork(root, { type: job.type, output }))) throw inputNotFound();
        // FR-825: a lock while the outputs are sealed (it removes the folder they are read from) publishes nothing:
        // what was written of them is removed again, and the job is cancelled-locked.
        const written: string[] = [];
        // FR-834: what a destruction of the input finds published is overwritten before it is removed.
        const unpublish = async () => {
          const by = endedBy();
          for (const f of written) await (by === "destroy" ? shredPath(f) : fsp.rm(f, { force: true })).catch(() => {});
          if (by === "destroy") throw new JobEndedByDestructionError();
          await this.cancelForLock(id, projectId, job, false);
        };
        let files: string[];
        let kept: string[] = []; // FR-1074: details files that stay behind
        try {
          if (isDownload) kept = await withoutSignIns(outDir);
          // FR-825 point 4: texts handed over in memory are sealed from it; files (an older worker's) are published.
          checkCapture?.();
          files = texts
            ? await sealTexts(root, texts, finalBase, dataKey!, written, checkCapture)
            : await publish(root, outDir, finalBase, dataKey, written, checkCapture, kept);
          checkCapture?.();
          texts = undefined;
        } catch (err) {
          if (endedBy()) await unpublish();
          throw err;
        }
        // FR-834 (R891 1): the check before the finish step: a job cut (by a destruction or a lock) does not call it.
        if (endedBy()) await unpublish();
        const meta = rewritePaths(state.result?.meta ?? {}, outDir, finalBase) as Record<string, unknown>;
        if (isDownload) keepOwnFiles(meta, finalBase, kept.map((f) => join(finalBase, relative(outDir, f))));
        const result: JobResult = { id, type: job.type, output, files, meta, encrypted: dataKey !== null };
        if (job.finish) {
          try {
            await job.finish(result);
          } catch (err) {
            if (endedBy() === "destroy") throw new JobEndedByDestructionError();
            if (err instanceof ProjectLockedError || lockedNow()) {
              await this.transition(id, "cancelled", LOCKED_CODE, true, false);
              throw new ProjectLockedError(projectId);
            }
            throw err;
          }
          outcomeStored.add(`${projectId} ${id}`);
        }
        // FR-1188: its outcome is stored: no answer about the lock for a moment must not record the job as failed.
        // A lock, a destruction or a close waits for that answer within the bound only: then the job is left as a crash
        // leaves it (pending), and its key goes.
        if (!(await settledWithin(holdsLibraryOnceAnswered(repoLibrary(this.repo)), AbortSignal.any([stop, this.ending.signal]), LOCK_CANCEL_BOUND_MS))) {
          this.records.delete(id);
          throw new WorkerUnavailableError("the library's drive did not answer in time");
        }
        await this.transition(id, "done", undefined, false, false);
        // A library that turned read-only meanwhile (its folder gone, the lock lost) records nothing: then the job is still known.
        if (this.records.get(id)?.status === "done") outcomeStored.delete(`${projectId} ${id}`);
        return result;
      });
    } catch (caught) {
      // FR-1074: the app itself takes a download's files into the library: a disk full then (or for the private folder) is
      // told as the helper tells its own, by the same code.
      const err = job.type === "capture.download" && isDiskFull(caught) ? new WorkerJobError("DISK_FULL", "the job failed") : caught;
      const recorded = this.records.get(id)?.status;
      // FR-825: whatever else ended a job the lock cut (a step refused in its removed work folder), it ends as a lock
      // ends it (R142: cancelled-locked; its job kept only with a finish step, R850 (A)), unless the caller's own abort came too.
      // FR-834: a job a destruction cut (and not its lock first) ends unrecorded, whatever else ended it: it stays pending
      // until the destruction has returned (ended for good, or offered again).
      // FR-969: auto-transcription passes the session itself as its signal. Its closure cannot override a lock or destruction.
      const callerAborted = job.signal?.aborted && !(checkCapture && job.signal === closing);
      if (endedBy() === "destroy" && !callerAborted) throw err instanceof JobEndedByDestructionError ? err : new JobEndedByDestructionError();
      if (cut.at && cut.by !== "destroy" && !(err instanceof ProjectLockedError) && !callerAborted) {
        if (recorded !== undefined && UNFINISHED.has(recorded)) await this.transition(id, "cancelled", LOCKED_CODE, job.finish !== undefined).catch(() => {});
        throw new ProjectLockedError(projectId);
      }
      // Not recorded: a worker that went away, an interrupt or a close leave the job pending.
      if (!(err instanceof WorkerUnavailableError) && !(err instanceof JobInterruptedError) && recorded !== undefined && UNFINISHED.has(recorded)) {
        const cancelled = err instanceof WorkerJobError && err.code === "CANCELLED";
        // A failure to record the outcome leaves the job pending (resubmitted later): the job's own error is the useful one.
        await this.transition(id, cancelled ? "cancelled" : "failed", errorCode(err instanceof WorkerJobError ? err.code : undefined)).catch(() => {});
      }
      throw err;
    } finally {
      // FR-1252 (1): every step of the job's end runs whatever an earlier one did; the first error is thrown at the end.
      // FR-1284 (1): declared above both blocks, so that the last step keeps its errors in the same box.
      let endError: { thrown: unknown } | undefined;
      const keep = (e: unknown) => void (endError ??= { thrown: e });
      try {
        try {
          lockStop?.removeEventListener("abort", onLock);
        } catch (e) {
          keep(e);
        }
        try {
          destroyStop.removeEventListener("abort", onDestroy);
        } catch (e) {
          keep(e);
        }
        try {
          this.records.delete(id);
        } catch (e) {
          keep(e);
        }
        try {
          this.dropKey(id);
        } catch (e) {
          keep(e);
        }
        try {
          this.active.delete(id);
        } catch (e) {
          keep(e);
        }
        // FR-879: a turn taken and not handed to the job's process (the copy failed or was cut, a stop came after the
        // grant) is given back here, once; and only after the work folder (the copy in it) is gone, so that the next
        // job's copy does not begin beside it. (Removed as below; a folder left to a destruction is that destruction's.)
        if (turn !== undefined && !turnHandedOver) {
          try {
            if (!leftInPlace) await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
          } catch (e) {
            keep(e);
          }
          try {
            turn();
          } catch (e) {
            keep(e);
          }
        }
        // FR-825 (R852 1, 2): what took the place of a folder the lock removed stays, and its name held, while the worker
        // may still be writing (it did not say within the bound that the job ended): a tail, without the key, waits for it.
        if (leftInPlace) {
          // FR-834 (R891 2): a folder a destruction cut that could not be moved aside is left to the destruction, which
          // overwrites it in place and removes it; then its place is released, or waited for by the tail as at a lock.
          // FR-837 (R892, attack B11): when the overwrite failed the owner keeps the place held until it is done; after a
          // FAILED destruction the job's re-offer then found the place held, so it is offered again once the place is released.
          try {
            if (cut.posted && !cut.ended) void ending.shredded.then(() => this.tail(tmp, cut, workerId, posting, projectId));
            else
              void ending.shredded.then(() => {
                releasePlace(tmp);
                if (life.destroyed === false) this.reofferIfFree(projectId);
              });
          } catch (e) {
            keep(e);
          }
        } else if (cut.at && cut.posted && !cut.ended && ownRef.proc) {
          // FR-828 point 4: a lock's bound passed before the job's process exited: its place and its slot stay held until
          // the exit.
          try {
            this.exitTail(tmp, ownRef.proc, projectId, ownRef.release);
          } catch (e) {
            keep(e);
          }
        } else if (cut.at && cut.posted && !cut.ended) {
          try {
            this.tail(tmp, cut, workerId, posting, projectId);
          } catch (e) {
            keep(e);
          }
        } else {
          try {
            await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
          } catch (e) {
            keep(e);
          }
          try {
            heldTemp.delete(`worker-${id}`);
          } catch (e) {
            keep(e);
          }
          // FR-834: a job a destruction cut is offered again only once the destruction failed (ruling 5).
          if (cut.at && cut.by !== "destroy") life.cutEnded = true;
        }
        try {
          activeTemp.delete(`worker-${id}`);
        } catch (e) {
          keep(e);
        }
        if (sealedDir !== undefined) {
          // Only the app writes there, and it is done: the folder goes, or a lock's empty file. A destruction's empty file is
          // the destruction's (it frees the place once the job has left); a folder made after it is empty, and goes here.
          if (destroyStop.aborted) {
            try {
              await fsp.rmdir(sealedDir).catch(() => {});
            } catch (e) {
              keep(e);
            }
          } else {
            try {
              await fsp.rm(sealedDir, { recursive: true, force: true }).catch(() => {});
            } catch (e) {
              keep(e);
            }
            try {
              heldTemp.delete(basename(sealedDir));
            } catch (e) {
              keep(e);
            }
          }
          try {
            activeTemp.delete(basename(sealedDir));
          } catch (e) {
            keep(e);
          }
        }
        if (endError) throw endError.thrown;
      } finally {
        // FR-1210 (2), the job's last step. A destruction came (also after the listener above was removed): what is still
        // held is zeroed, and the job's end waits for it at most one bound from the zeroing's start, so that the
        // destruction, which waits for this end within its own bounds, usually reports with the zeros written. A lock or
        // the client's close ends the wait at once (the lock's answer waits for this `finally`, and never for a zeroing);
        // a zeroing not finished then goes on by itself and closes its descriptor. No destruction: closed, nothing written.
        // FR-1222 (7): the step stands in a `finally` of its own, so that nothing before it in the job's end can skip it.
        // FR-1284 (1): each line of the step has a guard of its own, so that a throw at one skips none behind it; an error
        // kept from an earlier step stays the one thrown (the same value again), else the step's own first error is.
        try {
          if (destroyStop.aborted) zeroHeld();
        } catch (e) {
          keep(e);
        }
        try {
          if (zeroing !== undefined) await settledOrStopped(zeroing, zeroingAt + LOCK_CANCEL_BOUND_MS, [lockStop, this.ending.signal]);
        } catch (e) {
          keep(e);
        }
        try {
          letGo();
        } catch (e) {
          keep(e);
        }
        try {
          lockStop?.removeEventListener("abort", letGo);
        } catch (e) {
          keep(e);
        }
        if (endError) throw endError.thrown;
      }
    }
  }

  /**
   * Polls the worker until the job ends; undefined as soon as `lockStop` is aborted (FR-825: the lock ends the wait; FR-834:
   * or a destruction of the job's input). `cancelStop`: makes the stop of the cancel sent
   * when the worker is given up, when it is sent; `callerCancelStop`: the stop of the caller's cancel, made when the run began.
   */
  private async poll(workerId: string, job: WorkerJob, cut: LockCut, lockStop: AbortSignal, cancelStop: () => AbortSignal | undefined, callerCancelStop: AbortSignal | undefined): Promise<WorkerJobState | undefined> {
    let last = -1;
    let failures = 0;
    for (;;) {
      if (lockStop?.aborted) return undefined;
      if (job.signal?.aborted && !cut.cancelSent) {
        cut.cancelSent = true;
        // FR-825 (R852 3): for a job of an encrypted project the caller's cancel waits neither past a lock nor for ever.
        // FR-834: nor, in any project, past a destruction of the job's input.
        await this.sendCancel(workerId, cut, callerCancelStop);
      }
      await sleepUnless(this.pollMs, lockStop);
      if (lockStop?.aborted) return undefined;
      let state: WorkerJobState;
      try {
        state = await this.request<WorkerJobState>("GET", `/jobs/${encodeURIComponent(workerId)}`, undefined, lockStop);
        failures = 0;
      } catch (err) {
        if (lockStop?.aborted) return undefined;
        if (!(err instanceof WorkerUnavailableError)) throw err;
        if (++failures <= POLL_RETRIES) {
          await sleepUnless(this.pollMs * 2 ** failures, lockStop); // backoff
          continue;
        }
        // Give up: ask the worker (best effort) to stop, so it does not keep writing into the temp
        // folder we are about to delete. The job stays pending and is resubmitted on next launch.
        // FR-825 (R857 4): for a job of an encrypted project the cancel waits neither past a lock nor for ever.
        cut.cancelSent = true;
        await this.sendCancel(workerId, cut, cancelStop());
        throw err;
      }
      if (typeof state.progress === "number" && state.progress !== last && state.status !== "cancelled") {
        last = state.progress;
        try {
          job.onProgress?.(state.progress);
        } catch {
          // a progress callback must not break the job
        }
      }
      if (TERMINAL.has(state.status)) {
        // FR-863: the worker keeps the job until it hears this. Cut neither by the lock nor by a destruction (a lock
        // that lands now must still leave the worker without the result), only by the bound; a lock that came just
        // before counts the bound from itself.
        await this.acknowledge(workerId, cut, state, AbortSignal.timeout(cut.at ? Math.max(1, cut.at + LOCK_CANCEL_BOUND_MS - Date.now()) : LOCK_CANCEL_BOUND_MS));
        return state;
      }
    }
  }

  /** One cancel of the worker's job, sent and awaited; never rejects. `cut.cancelAnswered` says whether the worker answered it (FR-863). */
  private sendCancel(workerId: string, cut: LockCut, signal: AbortSignal | undefined): Promise<void> {
    return this.request("POST", `/jobs/${encodeURIComponent(workerId)}/cancel`, undefined, signal).then(
      () => {
        cut.cancelAnswered = true;
      },
      () => {},
    );
  }

  /**
   * FR-863: the acknowledgement of a job's end the worker has just handed over (`state`). The worker keeps a finished
   * job, result included, until one cancel reaches it (an answer lost on its way can be asked for again); this is that
   * cancel. Nothing is sent when a cancel of the job was already answered (the worker then held no result to hand
   * over, and forgot the job at the request that answered its end), nor for a job reported cancelled (only a cancel the
   * worker received makes it so). Never rejects; the job ends as `state` says whatever becomes of this.
   */
  private async acknowledge(workerId: string, cut: LockCut, state: WorkerJobState, signal: AbortSignal): Promise<void> {
    if (cut.cancelAnswered || state.status === "cancelled") return;
    cut.cancelSent = true;
    await this.sendCancel(workerId, cut, signal);
  }

  /**
   * FR-828 point 4: runs a job in a process of its own (design FR-828 P4, D.1 steps 2 to 10). It is handed the job's turn
   * (`release`, FR-879: one transcription at a time; the caller waited for it before the input was decrypted, and made
   * the process's temporary folder, `<tmp>/tmp`) and gives it back on every way out, or leaves it to the exit tail
   * (`ownRef.release`) when a lock's bound passed before the exit. No `await` comes before its `try`. In
   * ONE synchronous step it checks every stop and starts the process, registered at once where the lock and a destruction
   * kill it (`ownRef`). Reads its frames (`accepted` records the job running; a process whose `accepted` does not name its
   * own pid, or that sends any other frame the protocol does not allow, is killed at once; progress goes to `onProgress`), and awaits
   * its exit, at a lock only up to LOCK_CANCEL_BOUND_MS from the lock (`cut.ended` stays false: the place stays held).
   * Undefined when a lock or a destruction cut it; else the outcome as the worker's job state: done only after exactly one
   * `done` frame, the end of its output and exit code 0 with nothing malformed; a `failed` or `refused` frame is the
   * job's error; anything else FAILED. Its standard error, the request and the frames' content are never logged here.
   */
  private async runOwnProcess(
    id: string,
    projectId: string,
    job: WorkerJob,
    request: JobProcessRequest,
    tmp: string,
    release: () => void,
    stop: AbortSignal,
    lockStop: AbortSignal | undefined,
    cut: LockCut,
    ownRef: OwnRef,
    endedBy: () => "lock" | "destroy" | undefined,
    checkCapture?: () => void,
  ): Promise<WorkerJobState | undefined> {
    const callerStop = () => {
      if (job.signal?.aborted) throw isInterrupt(job.signal) ? (job.signal.reason as JobInterruptedError) : new WorkerJobError("CANCELLED", "the job was cancelled");
    };
    const tmpDir = join(tmp, "tmp"); // the process's own temporary folder (made by the caller; removed with the work folder)
    let onCancel: (() => void) | undefined;
    let armBound: (() => void) | undefined;
    let boundTimer: ReturnType<typeof setTimeout> | undefined;
    let boundWon = false;
    let exitTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (jobProcessSeams.beforeSpawn && process.env.NODE_ENV === "test") await jobProcessSeams.beforeSpawn();
      // ONE synchronous step from here to the registration: no lock can come between the check and `ownRef.proc` (B14).
      if (stop.aborted || endedBy()) return undefined;
      callerStop();
      if (this.closed) throw new WorkerUnavailableError(CLOSED);
      checkCapture?.();
      let proc: JobProcess;
      try {
        proc = this.jobProcess!.start(request, { tmpDir });
      } catch {
        throw new WorkerUnavailableError("the media helper could not be started");
      }
      ownRef.proc = proc;
      const entry = { projectId, proc };
      this.own.add(entry);
      void proc.exited.then(() => this.own.delete(entry));
      cut.posted = true;
      // The person's cancel (and an interrupt) kills it; a lock waits for its exit only up to the bound from the lock.
      const cancelKill = () => proc.kill();
      onCancel = cancelKill;
      job.signal?.addEventListener("abort", cancelKill, { once: true });
      const bound = new Promise<"bound">((resolve) => {
        armBound = () => {
          if (cut.by !== "lock" || boundTimer !== undefined) return;
          boundTimer = setTimeout(() => resolve("bound"), Math.max(0, cut.at + LOCK_CANCEL_BOUND_MS - Date.now()));
        };
      });
      lockStop?.addEventListener("abort", armBound!, { once: true });
      if (jobProcessSeams.afterSpawn && process.env.NODE_ENV === "test") await jobProcessSeams.afterSpawn();
      armBound!(); // a lock that came already
      let accepted = false;
      let finals = 0;
      let result: unknown;
      let error: unknown;
      let malformed = false;
      let eof = false;
      let decided = false;
      let failure: unknown;
      let last = -1;
      let recording: Promise<void> = Promise.resolve();
      // After its last frame the process must exit within EXIT_AFTER_LAST_FRAME_MS, else it is killed (its outcome then
      // follows the rules below: a `done` counts only with exit code 0).
      const lastFrame = () => {
        if (exitTimer !== undefined) return;
        const seam = process.env.NODE_ENV === "test" ? jobProcessSeams.exitAfterLastFrameMs : undefined;
        exitTimer = setTimeout(() => proc.kill(), seam ?? EXIT_AFTER_LAST_FRAME_MS);
      };
      // A frame the protocol does not allow: the run is malformed (FAILED at its exit), nothing more the process sends is
      // taken (no `running` line can follow), and it is killed at once.
      const notAllowed = () => {
        malformed = true;
        decided = true;
        proc.kill();
      };
      const reading = (async () => {
        for (;;) {
          const e = await proc.next();
          if (e === "eof") return void (eof = true);
          if (decided) continue;
          if (finals > 0) {
            notAllowed(); // nothing may follow the last frame
            continue;
          }
          if (e.event === "accepted" && !accepted) {
            if (typeof e.pid !== "number" || e.pid !== proc.pid) {
              // Not the process the engine started (another pid, or none).
              notAllowed();
              continue;
            }
            accepted = true;
            if (!stop.aborted && !job.signal?.aborted) {
              recording = this.transition(id, "running").catch((err: unknown) => {
                // Not recorded as running: the process must not go on with a job the library is not tracking.
                failure = err;
                proc.kill();
              });
              await recording;
            }
          } else if (e.event === "progress" && typeof e.value === "number" && Number.isFinite(e.value) && accepted) {
            if (e.value !== last && !stop.aborted) {
              last = e.value;
              try {
                job.onProgress?.(e.value);
              } catch {
                // a progress callback must not break the job
              }
            }
          } else if (e.event === "done" && accepted) {
            finals++;
            result = e.result;
            lastFrame();
          } else if (e.event === "failed" || e.event === "refused") {
            finals++;
            error = e.error;
            lastFrame();
          } else {
            // Not a frame, an unknown event, `progress` or `done` before `accepted`, a second `accepted`, a progress
            // value that is no finite number.
            notAllowed();
          }
        }
      })();
      const ended = await Promise.race([proc.exited, bound]);
      boundWon = ended === "bound";
      if (ended !== "bound") {
        cut.ended = true; // exited and reaped: it holds nothing and writes nothing more
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([reading, new Promise((r) => (timer = setTimeout(r, FRAMES_AFTER_EXIT_MS)))]).finally(() => clearTimeout(timer));
      }
      decided = true;
      await recording; // a `running` line in progress is written before any later line
      if (ended === "bound" || endedBy()) return undefined;
      callerStop();
      if (failure !== undefined) throw failure;
      const clean = ended.code === 0 && eof && !malformed && finals === 1 && result !== null && typeof result === "object" && !Array.isArray(result);
      if (clean) return { id, status: "done", result: result as NonNullable<WorkerJobState["result"]> };
      if (this.closed) throw new WorkerUnavailableError(CLOSED);
      if (ended.startFailed) throw new WorkerUnavailableError("the media helper could not be started");
      if (finals === 1 && error !== undefined && !malformed) return { id, status: "failed", error: frameError(error) };
      throw new WorkerJobError("FAILED", "the job failed");
    } finally {
      clearTimeout(boundTimer);
      clearTimeout(exitTimer);
      if (armBound) lockStop?.removeEventListener("abort", armBound);
      if (onCancel) job.signal?.removeEventListener("abort", onCancel);
      // One transcription at a time, always: a process the bound left alive keeps the slot until its exit (exit tail).
      if (boundWon) ownRef.release = release;
      else {
        // FR-879: the process is gone (or was never started), so nothing reads the unencrypted copy of the input any
        // more: it goes before the turn does, so that the next job's copy does not begin beside it. A folder a lock or a
        // destruction cut is theirs (the lock has removed it already).
        if (!cut.at) {
          // FR-1210 (2): the copy is opened (the guarded open: that regular file, one name only) in the same step in which
          // its removal begins, so that a destruction that comes before the job's last step can still zero it. The name
          // goes, and the turn goes back, at the same moments as before. On Windows nothing is opened (as at a lock).
          if (ownRef.copy !== undefined && process.platform !== "win32") ownRef.held = openForOverwriteSync(ownRef.copy);
          ownRef.unnamed = fsp.rm(join(tmp, "in"), { recursive: true, force: true }).then(
            () => {},
            () => {},
          );
          await ownRef.unnamed;
        }
        release();
      }
    }
  }

  private async request<T>(method: "GET" | "POST", path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    let res: Response;
    let text: string;
    try {
      res = await fetch(this.worker.baseUrl + path, {
        method,
        headers: { Authorization: `Bearer ${this.worker.token}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        ...(signal ? { signal } : {}),
      });
      text = await res.text();
    } catch (err) {
      throw new WorkerUnavailableError(`the media worker is not reachable (${err instanceof Error ? err.message : String(err)})`);
    }
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    if (res.status === 401) throw new WorkerUnavailableError("the media worker rejected the token (was it restarted?)");
    if (!res.ok) {
      const e = (json as { error?: { code?: string; message?: string; detail?: string } } | undefined)?.error;
      throw new WorkerJobError(e?.code ?? `HTTP_${res.status}`, e?.message ?? `the media worker answered ${res.status}`, e?.detail);
    }
    return json as T;
  }

  /**
   * Records the job as cancelled by its project's lock and stops it. It keeps its job, to run at the next unlock (R142),
   * only when it has a finish step (R850 (A)): a job without one has no caller left to take its output on a rerun; the
   * queue that asked for it (OCR, viewing copies) brings it back from its own record.
   */
  private async cancelForLock(id: string, projectId: string, job: WorkerJob, guarded = true): Promise<never> {
    await this.transition(id, "cancelled", LOCKED_CODE, job.finish !== undefined, guarded);
    throw new ProjectLockedError(projectId);
  }

  /**
   * FR-825 (R852 2): the background tail of a job its project's lock cut whose worker had not said, within the bound,
   * that the job ended. The job itself has ended (its promise settled, its key copy dropped): the tail holds only the
   * worker's job id (or the pending send), the work folder's path and the project's id (no key). If the job was still being sent, it lets the send
   * finish and sends the ONE cancel by the id that arrives; then it asks the worker every LOCK_TAIL_POLL_MS how the job
   * stands until the worker says it ended, and only then removes the empty file and releases the name; then, if the project
   * is unlocked, its pending jobs are offered again (R857 3; the key comes the normal way). Its polling ends when the client is closed or the worker is gone (the name then stays held until the process ends). A close cuts neither the pending send nor the one cancel (R866 2, R869 1): the id the send answers with still gets that cancel (its own time-out only), and nothing more is asked; `close()` does not wait for either. Never rejects; logs nothing.
   */
  private tail(tmp: string, cut: LockCut, knownId: string | undefined, posting: Promise<{ id: string }> | undefined, projectId: string): void {
    const ending = this.ending.signal;
    // R869 1: while the tail waits for the send or for its one cancel it is in `lateTails`, which `close()` does not wait
    // for (a close cuts neither); it moves to `tails` only for its polling, which a close ends at once.
    let self!: Promise<void>;
    const run = async (): Promise<void> => {
      await null; // `self` is set
      let workerId = knownId;
      if (workerId === undefined) {
        if (!posting) return;
        try {
          workerId = (await posting).id;
        } catch {
          return; // the worker is gone: the place stays held
        }
      }
      const path = `/jobs/${encodeURIComponent(workerId)}`;
      // R866 2, R869 1: the ONE cancel, by the id that arrived, bounded by its own time-out only (never cut by a close).
      if (!cut.cancelSent) {
        cut.cancelSent = true;
        await this.sendCancel(workerId, cut, AbortSignal.timeout(LOCK_CANCEL_BOUND_MS));
      }
      // Closed meanwhile: nothing more is asked, and the place stays held (nobody confirmed the job stopped).
      if (ending.aborted) return;
      this.lateTails.delete(self);
      this.tails.add(self);
      const asked = () => AbortSignal.any([ending, AbortSignal.timeout(LOCK_CANCEL_BOUND_MS)]);
      let failures = 0;
      while (!ending.aborted) {
        await sleepUnless(LOCK_TAIL_POLL_MS, ending);
        if (ending.aborted) return;
        try {
          const state = await this.request<WorkerJobState>("GET", path, undefined, asked());
          failures = 0;
          if (TERMINAL.has(state.status)) {
            cut.ended = true;
            // FR-863: a job the worker kept (the one cancel never reached it) is acknowledged before its place goes;
            // as that one cancel, bounded by its own time-out only and not waited for by a close.
            this.tails.delete(self);
            this.lateTails.add(self);
            await this.acknowledge(workerId, cut, state, AbortSignal.timeout(LOCK_CANCEL_BOUND_MS));
            // Closed meanwhile: nothing is removed after a close; the place stays held, as for every tail a close ends.
            if (ending.aborted) return;
            releasePlace(tmp);
            this.reofferIfFree(projectId); // R857 3: the job's life is over
            return;
          }
        } catch (err) {
          // The worker no longer knows the job, or does not answer at all: gone. The place stays held.
          if (err instanceof WorkerJobError || ++failures > POLL_RETRIES) return;
        }
      }
    };
    self = run().catch(() => {});
    this.lateTails.add(self);
    void self.finally(() => {
      this.lateTails.delete(self);
      this.tails.delete(self);
    });
  }

  /**
   * FR-828 point 4: the place of a job whose process had not exited by the lock's bound stays held (the empty file and
   * its name) until the process exits (SIGKILL was sent at the lock; the exit comes when the kernel lets it go); then it
   * is freed and, if the project is unlocked, its pending jobs are offered again (once). Its transcription slot
   * (`release`) is given back at that exit too, never earlier. No key, no content, no polling.
   */
  private exitTail(tmp: string, proc: JobProcess, projectId: string, release: (() => void) | undefined): void {
    const t = proc.exited.then(() => {
      release?.();
      releasePlace(tmp);
      this.reofferIfFree(projectId);
    });
    this.exitTails.add(t);
    void t.finally(() => this.exitTails.delete(t));
  }

  /**
   * FR-825: a job its project's lock cut: the worker is sent the one cancel (unless one was sent already) and asked how
   * the job stands until it reports it ended, all within LOCK_CANCEL_BOUND_MS from the lock; a worker that does not
   * answer is not waited for longer. `cut.ended` tells whether it reported the job ended.
   */
  private async endForLock(workerId: string, cut: LockCut): Promise<void> {
    const deadline = (cut.at || Date.now()) + LOCK_CANCEL_BOUND_MS;
    const left = () => deadline - Date.now();
    const path = `/jobs/${encodeURIComponent(workerId)}`;
    if (!cut.cancelSent) {
      cut.cancelSent = true;
      if (left() > 0) await this.sendCancel(workerId, cut, AbortSignal.timeout(left()));
    }
    while (left() > 0) {
      try {
        const state = await this.request<WorkerJobState>("GET", path, undefined, AbortSignal.timeout(left()));
        if (TERMINAL.has(state.status)) {
          cut.ended = true;
          // FR-863: a job the worker kept (no cancel of it was answered) is acknowledged, within the lock's bound.
          await this.acknowledge(workerId, cut, state, AbortSignal.timeout(Math.max(1, left())));
          return;
        }
      } catch {
        // not answering (or gone): asked again until the bound
      }
      if (left() > 0) await new Promise((r) => setTimeout(r, Math.min(this.pollMs, Math.max(0, left()))));
    }
    if (cut.by === "destroy" && cutSeams.afterDeadline && process.env.NODE_ENV === "test") await cutSeams.afterDeadline();
  }

  /**
   * The job as its journal lines record it (R379): input and output relative to the library root;
   * a capture's input is its URL; a file linked in place is recorded as its asset. A path that is
   * neither inside the library nor the named asset's linked file is a programming error: a
   * TypeError that names no path.
   */
  private async storedJob(projectId: string, job: WorkerJob): Promise<StoredJob> {
    const root = repoLibrary(this.repo).root;
    let input: string | undefined = job.type === "capture.download" ? job.input : toLibraryPath(root, job.input);
    let inputAsset: JobInputAsset | undefined;
    if (input === undefined && job.inputAsset && (await this.isLinkedFile(projectId, job.inputAsset, job.input))) {
      input = "";
      inputAsset = { sourceId: job.inputAsset.sourceId, assetId: job.inputAsset.assetId };
    }
    if (input === undefined) throw new TypeError("a worker job's input must be a file inside the library or a linked file of one of its assets");
    const output = toLibraryPath(root, job.output);
    if (output === undefined) throw new TypeError("a worker job's output must be inside the library");
    return {
      type: job.type,
      input,
      ...(job.inputEncrypted ? { inputEncrypted: true } : {}),
      ...(inputAsset ? { inputAsset } : {}),
      output,
      params: job.params ?? {},
      ...(job.entity ? { entity: job.entity } : {}),
    };
  }

  /**
   * R400 (b): where a job may read and write, by real path (links followed). Its input (not a
   * capture's URL) lies inside the library's real root, or is the current file of the linked asset
   * it names; its output lies in the library's own work folder (see `outputInWork`).
   */
  private async placesAllowed(projectId: string, job: Pick<WorkerJob, "type" | "input" | "inputAsset" | "output">): Promise<boolean> {
    const root = repoLibrary(this.repo).root;
    if (job.type !== "capture.download") {
      const linked = job.inputAsset !== undefined && (await this.isLinkedFile(projectId, job.inputAsset, job.input));
      if (!linked && !(await insideLibrary(job.input, { root }))) return false;
    }
    return outputInWork(root, job);
  }

  /** Whether `path` is the file the asset is linked to (by its absolute or its library-relative path). */
  private async isLinkedFile(projectId: string, ref: JobInputAsset, path: string): Promise<boolean> {
    const linked = (await this.assetOf(projectId, ref))?.linked;
    if (!linked) return false;
    const root = repoLibrary(this.repo).root;
    const p = resolve(path);
    return p === resolve(linked.absolutePath) || p === resolve(root, ...linked.libraryRelativePath.split("/"));
  }

  /** The asset (not destroyed) of a source; undefined when either is gone. Other failures to read are thrown. */
  private async assetOf(projectId: string, ref: JobInputAsset): Promise<Asset | undefined> {
    const sf = await this.repo.getSource(projectId, ref.sourceId).catch((err: unknown) => {
      if (err instanceof NotFoundError) return undefined;
      throw err;
    });
    return sf?.assets.find((a) => a.id === ref.assetId && a.status !== "destroyed");
  }

  /**
   * A stored job's input as an absolute path now (R379): a linked asset's file from its record
   * (as it is now, after a relink too), else the stored path under the library's current root.
   * Undefined when it is not in this library or the asset is gone.
   */
  private async storedInput(projectId: string, job: StoredJob): Promise<{ path: string; encrypted: boolean; asset?: JobInputAsset } | undefined> {
    const root = repoLibrary(this.repo).root;
    if (job.inputAsset) {
      const asset = await this.assetOf(projectId, job.inputAsset);
      if (!asset) return undefined;
      const path = asset.linked ? asset.linked.absolutePath : fromLibraryPath(root, asset.path);
      return path === undefined ? undefined : { path, encrypted: asset.encrypted, ...(asset.linked ? { asset: job.inputAsset } : {}) };
    }
    const path = fromLibraryPath(root, job.input);
    return path === undefined ? undefined : { path, encrypted: job.inputEncrypted === true };
  }

  /**
   * FR-838 (1): whether a stored job's input is a destroyed file: its linked asset's record says so, or (a job naming
   * only a path, whose file is no longer there) the asset at that path does. False when no asset is found, or on any
   * failure to read (the record is then settled as before).
   */
  private async inputDestroyed(projectId: string, job: StoredJob): Promise<boolean> {
    try {
      const ref = job.inputAsset;
      if (ref) {
        const sf = await this.repo.getSource(projectId, ref.sourceId);
        return sf.assets.find((a) => a.id === ref.assetId)?.status === "destroyed";
      }
      const root = repoLibrary(this.repo).root;
      const path = fromLibraryPath(root, job.input);
      if (path === undefined || existsSync(path)) return false;
      for (const sourceId of this.repo.listSourceIds(projectId)) {
        const sf = await this.repo.getSource(projectId, sourceId);
        const asset = sf.assets.find((a) => !a.linked && resolve(root, ...a.path.split("/")) === resolve(path));
        if (asset) return asset.status === "destroyed";
      }
      return false;
    } catch {
      return false;
    }
  }

  private dropKey(id: string): void {
    this.keys.get(id)?.key.fill(0);
    this.keys.delete(id);
  }

  private db(): IndexDb | undefined {
    const db = this.index?.db;
    return db?.open ? db : undefined;
  }

  /** The key of an unlocked encrypted project, by key id (opens sealed rows of the legacy upgrade). */
  private keyById(keyId: string): Uint8Array | undefined {
    for (const p of this.repo.listProjects()) {
      try {
        const k = projectDataKey(this.repo, p.id);
        if (k && k.keyId === keyId) return k.key;
      } catch {
        // locked
      }
    }
    return undefined;
  }

  /** The job's next state, from its current record (finished jobs keep no paths or parameters). */
  private next(prev: JobRecord, status: JobStatus, error?: string, keepJob = false): JobRecord {
    const { job, error: _previous, ...base } = prev;
    return {
      ...base,
      status,
      updatedAt: new Date().toISOString(),
      ...((UNFINISHED.has(status) || keepJob) && job ? { job } : {}),
      ...(error && !UNFINISHED.has(status) ? { error } : {}),
    };
  }

  /** Claims a pending record for one run (see claimJobRecord); then updates its cache row. */
  private async claim(expected: JobRecord, next: JobRecord, key?: ProjectKey): Promise<boolean> {
    const library = repoLibrary(this.repo);
    if (library.mode !== "read-write") return false;
    const k = key !== undefined ? key : projectDataKey(this.repo, expected.projectId);
    return this.write(async () => {
      if (!(await claimJobRecord(library.root, this.repo.getProject(expected.projectId).folder, k, expected, next, () => holdLibrary(library)))) return false;
      const db = this.db();
      if (db) upsertJobRow(db, next);
      return true;
    });
  }

  /** The first record of a job whose id the caller chose: appended only if the id is new. */
  private async appendFirst(rec: JobRecord, key: ProjectKey): Promise<boolean> {
    const library = repoLibrary(this.repo);
    if (library.mode !== "read-write") return true; // a read-only library records nothing
    return this.write(async () => {
      if (!(await appendNewJobRecord(library.root, this.repo.getProject(rec.projectId).folder, key, rec, () => holdLibrary(library)))) return false;
      const db = this.db();
      if (db) upsertJobRow(db, rec);
      return true;
    });
  }

  /**
   * The one writer of job records: appends the job's new state to its project's journal (sealed
   * in encrypted projects), then updates the cache row. Finished jobs keep no paths or parameters.
   * Nothing is written in a read-only library. Throws (writing nothing more) when the journal
   * cannot be appended, e.g. the project was locked meanwhile.
   */
  private async transition(id: string, status: JobStatus, error?: string, keepJob = false, guarded = true): Promise<void> {
    const prev = this.records.get(id);
    if (!prev) return;
    const library = repoLibrary(this.repo);
    if (library.mode !== "read-write") return;
    const rec = this.next(prev, status, error, keepJob);
    // The job's captured key (R142), else the project's (ProjectLockedError while locked).
    const key = this.keys.get(id) ?? projectDataKey(this.repo, prev.projectId);
    const append = async () => {
      await appendJobRecords(library.root, this.repo.getProject(prev.projectId).folder, key, [rec], () => holdLibrary(library));
      this.records.set(id, rec);
      const db = this.db();
      if (db) upsertJobRow(db, rec);
    };
    // Unguarded only from inside a guarded write (the step it ends is already tracked).
    await (guarded ? this.write(append) : append());
  }

  private async removeStaleTemp(): Promise<void> {
    await clearWorkingCopies(); // decision 38 (b): the private folder too, whatever can be read of the library's
    const dir = join(repoLibrary(this.repo).root, ".tmp");
    let names: string[] = [];
    try {
      names = await fsp.readdir(dir);
    } catch {
      return;
    }
    for (const n of names) {
      // FR-837 (R896 3): a work folder a destruction had set aside is overwritten before it is removed.
      if (isStaleWorkDir(n) && !this.active.has(n.slice("worker-".length))) await removeStaleEntry(join(dir, n));
    }
  }
}

/** Waits for `p`; once `stop` is aborted, for `ms` more at most. False when it was not settled by then. */
async function settledWithin(p: Promise<unknown>, stop: AbortSignal, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let begin = () => {};
  const late = new Promise<false>((resolve) => {
    begin = () => void (timer ??= setTimeout(() => resolve(false), ms));
  });
  if (stop.aborted) begin();
  else stop.addEventListener("abort", begin, { once: true });
  try {
    return await Promise.race([p.then(() => true), late]);
  } finally {
    stop.removeEventListener("abort", begin);
    clearTimeout(timer);
  }
}

/**
 * WorkerClient.cancelPending without a client (the media worker need not be running): records a
 * pending job of the project as cancelled (`CANCELLED`, its job dropped), claimed in the journal's
 * turn so that a resubmission and the cancel cannot both win. False when it is not pending, is
 * unknown, is running in this process, or the library is read-only.
 */
export async function cancelPendingJob(repo: Repo, projectId: string, id: string, index?: { readonly db: IndexDb }): Promise<boolean> {
  const library = repoLibrary(repo);
  if (library.mode !== "read-write" || claimed.has(id)) return false;
  const key = projectDataKey(repo, projectId);
  const folder = repo.getProject(projectId).folder;
  const rec = (await readJobJournal(library.root, folder, projectId, key)).records.get(id);
  if (!rec || !isPending(rec)) return false;
  const { job: _job, error: _error, ...base } = rec;
  const next: JobRecord = { ...base, status: "cancelled", updatedAt: new Date().toISOString(), error: "CANCELLED", attempt: randomUUID() };
  if (!(await claimJobRecord(library.root, folder, key, rec, next, () => holdLibrary(library)))) return false;
  const db = index?.db;
  if (db?.open) upsertJobRow(db, next);
  return true;
}

/**
 * FR-825 (R852 4): the decrypting stream of a job's input, destroyed at its project's lock (at once when it has come
 * already): the copy then rejects at its next chunk, and the job ends as a lock ends it, within the bound.
 */
function endsAtLock<S extends Readable>(stream: S, lockStop: AbortSignal | undefined): S {
  if (!lockStop) return stream;
  const end = () => stream.destroy(new CopyCut("the project was locked"));
  if (lockStop.aborted) end();
  else {
    lockStop.addEventListener("abort", end, { once: true });
    stream.once("close", () => lockStop.removeEventListener("abort", end));
  }
  return stream;
}

/** FR-1210 (3): the error a job's input copy is cut with (its text is never shown); told from a copy's own failure by its class. */
class CopyCut extends Error {}

/**
 * FR-1210 (2): resolves once `p` has settled, at `untilMs` (a Date.now() time), or when one of `stops` aborts (at once
 * when one already has), whichever comes first. Never rejects.
 */
function settledOrStopped(p: Promise<unknown>, untilMs: number, stops: Array<AbortSignal | undefined>): Promise<void> {
  const live = stops.filter((s): s is AbortSignal => s !== undefined);
  if (live.some((s) => s.aborted)) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = () => {
      clearTimeout(timer);
      for (const s of live) s.removeEventListener("abort", done);
      resolve();
    };
    for (const s of live) s.addEventListener("abort", done, { once: true });
    timer = setTimeout(done, Math.max(0, untilMs - Date.now()));
    void p.then(done, done);
  });
}

async function privateDir(path: string): Promise<void> {
  await fsp.mkdir(path, { mode: 0o700 });
  if (process.platform !== "win32") await fsp.chmod(path, 0o700); // the umask may have narrowed nothing, but be explicit
}

/**
 * FR-998: a Mac's companion file `._<name>`, which keeps extra details of the file `<name>` beside it on a disk without the
 * Mac's own file system. With no such file beside it, a `._` name is a file's own: yt-dlp names what it lists for a search
 * page after the words searched for.
 */
const isCompanion = (path: string): boolean => basename(path).startsWith("._") && existsSync(join(dirname(path), basename(path).slice(2)));

async function walkFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
    // FR-655 (WB7 M2): the worker's scratch folder, beside a file output; it is still there when its removal failed.
    if (e.isDirectory() && e.name.startsWith(".work-")) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walkFiles(p)));
    else if (e.isFile() && !isCompanion(p)) out.push(p);
  }
  return out.sort();
}

/**
 * R400 (c): an error safe to hand back from a resubmission: one whose message or `path` names a
 * path (Node's file-system errors quote the path they failed on) is replaced by a WorkerJobError
 * that names none; any other error is returned as it is.
 */
function pathless(error: unknown, root: string): unknown {
  if (!(error instanceof Error)) return error;
  const quoted = typeof (error as { path?: unknown }).path === "string" || error.message.includes(root) || /(^|[\s'"(])(\/|[A-Za-z]:\\)/.test(error.message);
  return quoted ? new WorkerJobError(error instanceof WorkerJobError ? error.code : "FAILED", "the job failed") : error;
}

/** Decision 38 (b): the library's folder of a job whose result goes into the job's own folder, and the result's place in it. */
interface SealedPlace {
  folder: string;
  output: string;
}

/**
 * Decision 38 (b): a job whose working copy lies in the private folder has a second folder, in the library's `.tmp`, when
 * its result goes into a folder named after the job itself (a transcription's: `outputFor`, transcription-jobs.ts). Only
 * sealed files are written there. It has a name of its own, because the lists of folders in use and held know only names
 * (tmp-registry.ts). Worked out here, for each run, and never recorded: a record written before (or by an older version)
 * runs the same way. Undefined for any other job: its result goes into a folder of its caller's.
 */
function sealedPlace(root: string, id: string, job: Pick<WorkerJob, "output">): SealedPlace | undefined {
  const own = join(root, ".tmp", `worker-${id}`);
  const rel = relative(own, job.output);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined;
  const folder = join(root, ".tmp", `worker-sealed-${id}`);
  return { folder, output: join(folder, rel) };
}

/**
 * Decision 38 (b): a job's own folder in the private folder of this computer (not made yet). When no safe private folder
 * can be made, the job fails as any failed job does (a full disk is told as one); never the library's folder instead.
 */
async function privatePlace(root: string, name: string): Promise<string> {
  try {
    return join(await privateFolder(root), name);
  } catch (err) {
    throw isDiskFull(err) ? err : new WorkerJobError("FAILED", "the job failed");
  }
}

/**
 * R400 (b): whether a job's output lies in the library's own work folder: the folder its files are
 * published into (the output for a folder output, else the output's parent) is, by real path, a
 * folder below `<root>/.tmp` — not `.tmp` itself, and not through a link that leads elsewhere.
 * Every caller's output is there (proxies, text recognition, transcriptions, captures).
 */
async function outputInWork(root: string, job: Pick<WorkerJob, "type" | "output">): Promise<boolean> {
  const base = DIR_OUTPUTS.has(job.type) ? job.output : dirname(job.output);
  const work = join(await libraryRealRoot(root), ".tmp");
  const real = await realOrNearest(base);
  return real !== work && insideFolder(work, real);
}

/** FR-826 (1): `check` on each file the worker wrote. */
async function checkEach(check: (path: string) => Promise<void>, outDir: string): Promise<void> {
  for (const f of await walkFiles(outDir)) await check(f);
}

/** Resolves when `p` has ended, or as soon as `stop` is aborted (what `p` then comes to is left alone). */
function unlessStopped(p: Promise<void>, stop: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const end = () => resolve();
    if (stop.aborted) end();
    else stop.addEventListener("abort", end, { once: true });
    p.then(resolve, reject).finally(() => stop.removeEventListener("abort", end));
  });
}

/** What names a sign-in in the details file of a download: the cookies, and the headers a request was sent with. */
const SIGN_IN_KEYS = new Set(["cookies", "cookie", "http_headers", "_http_headers"]);
/** A details file, or one the tool has not given its name yet (`<name>.info.json.<letters>.tmp`). */
const DETAILS = /\.json(?:(?:\..*)?\.(?:tmp|temp|part))?$/i;

/** `value` without the sign-ins in it, at every depth; `value` itself when it holds none. */
function dropSignIns(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  let changed = false;
  const drop = (v: unknown) => {
    const out = dropSignIns(v);
    if (out !== v) changed = true;
    return out;
  };
  if (Array.isArray(value)) {
    const list = value.map(drop);
    return changed ? list : value;
  }
  const kept = Object.entries(value).filter(([k]) => !SIGN_IN_KEYS.has(k.toLowerCase()));
  if (kept.length < Object.keys(value).length) changed = true;
  const out = Object.fromEntries(kept.map(([k, v]) => [k, drop(v)]));
  return changed ? out : value;
}

/**
 * FR-1074: takes the browser's sign-ins out of the details files of a download, where the tool wrote them, before anything
 * is handed over. A file without one is not touched. Gives the files that must stay behind: one that cannot be read
 * (cut off while it was written: what is in it cannot be known, and a capture can read nothing from it either), and one
 * the tool had not finished.
 */
async function withoutSignIns(outDir: string): Promise<string[]> {
  const behind: string[] = [];
  for (const f of await walkFiles(outDir)) {
    if (!DETAILS.test(basename(f))) continue;
    if (!/\.json$/i.test(f)) {
      behind.push(f);
      continue;
    }
    const raw = await fsp.readFile(f);
    let clean: string | undefined;
    try {
      const value: unknown = JSON.parse(raw.toString("utf8"));
      const out = dropSignIns(value);
      if (out !== value) clean = JSON.stringify(out);
    } catch {
      behind.push(f);
      continue;
    }
    if (clean !== undefined) await fsp.writeFile(f, clean);
  }
  return behind;
}

/** Moves (or encrypts) every file under `from`, but for those in `behind`, to the same relative path under `to`. */
async function publish(root: string, from: string, to: string, dataKey: { key: Uint8Array; keyId: string } | null, written: string[], check?: () => void, behind: readonly string[] = []): Promise<string[]> {
  for (const src of await walkFiles(from)) {
    if (behind.includes(src)) continue;
    const dest = join(to, relative(from, src));
    check?.();
    await makeInside(root, dirname(dest));
    if (dataKey) {
      await copyFileAtomic(src, dest, { [checkWrite]: check, transform: (r) => r.pipe(encryptStream(dataKey.key, dataKey.keyId)), mode: 0o600 });
    } else {
      try {
        await renameWithRetry(src, dest, check);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
        await copyFileAtomic(src, dest, { [checkWrite]: check });
      }
    }
    written.push(dest);
    if (publishSeams.afterFile && process.env.NODE_ENV === "test") await publishSeams.afterFile(dest);
  }
  return written;
}

/**
 * FR-825 point 4: the texts of a worker's answer, taken out of it (the answer keeps none). Undefined when it holds none
 * (a worker that wrote files, or none). Fails (FAILED) when texts come that were not asked for (`names` undefined), or
 * are not exactly the asked names, each a string. Only the asked names are used, in their order (never a name of the answer).
 */
function takeTexts(state: WorkerJobState, names: readonly string[] | undefined): Array<[string, string]> | undefined {
  const raw = state.result?.texts;
  if (state.result) delete state.result.texts;
  if (raw === undefined) return undefined;
  const refused = () => new WorkerJobError("FAILED", "the job failed");
  if (names === undefined) throw refused();
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw refused();
  const given = raw as Record<string, unknown>;
  const keys = Object.keys(given);
  if (keys.length !== names.length || !names.every((n) => keys.includes(n))) throw refused();
  if (!names.every((n) => typeof given[n] === "string")) throw refused();
  return names.map((n) => [n, given[n] as string]);
}

/**
 * FR-825 point 4: writes each text sealed with the project key to `<to>/<name>` (0600, atomically), pushing each to
 * `written` as soon as it is in place; the plain bytes are zeroed once sealed. Nothing plain is written.
 */
async function sealTexts(root: string, items: ReadonlyArray<readonly [string, string]>, to: string, dataKey: { key: Uint8Array; keyId: string }, written: string[], check?: () => void): Promise<string[]> {
  for (const [name, text] of items) {
    const dest = join(to, name);
    check?.();
    await makeInside(root, to);
    check?.();
    const plain = Buffer.from(text, "utf8");
    try {
      const sealed = await encryptBytes(dataKey.key, dataKey.keyId, plain);
      await writeFileAtomic(dest, sealed, { mode: 0o600, [checkWrite]: check });
    } finally {
      plain.fill(0);
    }
    written.push(dest);
    if (publishSeams.afterFile && process.env.NODE_ENV === "test") await publishSeams.afterFile(dest);
  }
  return written;
}

/** Test seam (NODE_ENV "test"): a job a destruction cut, its worker not having confirmed, after its own deadline, before it ends. */
export const cutSeams: { afterDeadline?: () => Promise<void> } = {};

/** Test seam (NODE_ENV "test"): awaited first in the `finally` of a job's run (before it lets go of the job). */
export const runSeams: { beforeEnd?: () => Promise<void> } = {};

/** Test seam (NODE_ENV "test"): after each file a job publishes. */
export const publishSeams: { afterFile?: (dest: string) => Promise<void> } = {};

function rewritePaths(value: unknown, from: string, to: string): unknown {
  if (typeof value === "string") {
    if (value === from) return to;
    if (value.startsWith(from + sep)) return join(to, value.slice(from.length + 1));
    return withoutPrivatePlaces(value); // decision 38 (b): a tool's words may name another place in the work folder
  }
  if (Array.isArray(value)) return value.map((v) => rewritePaths(v, from, to));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, rewritePaths(v, from, to)]));
  }
  return value;
}

/**
 * FR-655 (WB7 M1): the lists of files in a download's answer (`files`, `infoJson`, `comments`) keep only paths inside the
 * folder the job hands its files over in (`into`). A capture reads and stores what they name, so a path of any other file
 * of the computer is dropped. A file of that folder that is not there stays listed, and the capture does with it what it
 * always did (a missing recording fails it): dropped here, the rest would be saved without a word.
 * FR-998: a Mac's companion file is dropped too: the worker lists it like any other, and the job does not hand it over.
 * FR-1074: so is a details file that stayed behind (`behind`).
 */
function keepOwnFiles(meta: Record<string, unknown>, into: string, behind: readonly string[]): void {
  for (const list of ["files", "infoJson", "comments"]) {
    const named = meta[list];
    if (Array.isArray(named)) meta[list] = named.filter((f) => typeof f === "string" && within(into, f) && !isCompanion(f) && !behind.includes(f));
  }
}

// ---------- the optional tools (Task 48a, R126) ----------

export type ToolAction = "install" | "update" | "remove";

const TOOL_ID = /^[a-z0-9-]{1,64}$/;

async function workerRequest<T>(worker: WorkerEndpoint, method: "GET" | "POST", path: string, onRefused?: () => void): Promise<T> {
  let res: Response;
  try {
    res = await fetch(worker.baseUrl + path, {
      method,
      headers: { Authorization: `Bearer ${worker.token}`, ...(method === "POST" ? { "Content-Type": "application/json" } : {}) },
      ...(method === "POST" ? { body: "{}" } : {}),
    });
  } catch (err) {
    throw new WorkerUnavailableError(`the media worker is not reachable (${err instanceof Error ? err.message : String(err)})`);
  }
  const text = await res.text();
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  if (!res.ok) {
    const e = (json as { error?: { code?: string; message?: string; detail?: string; tool?: string } } | undefined)?.error;
    // Only these submission errors precede enqueueing in the worker. A 500 can follow it.
    if ((res.status === 400 && e?.code === "INVALID_REQUEST") ||
        (res.status === 401 && e?.code === "UNAUTHORIZED") ||
        (res.status === 404 && (e?.code === "UNKNOWN_TOOL" || e?.code === "NOT_FOUND"))) onRefused?.();
    if (res.status === 401) throw new WorkerUnavailableError("the media worker rejected the token (was it restarted?)");
    throw workerError({ code: e?.code ?? `HTTP_${res.status}`, message: e?.message ?? `the media worker answered ${res.status}`, detail: e?.detail, tool: e?.tool });
  }
  return json as T;
}

/**
 * The worker's optional tools, not bound to any library: the catalogue (`GET /tools`), and
 * installing, updating and removing a tool as a worker job (`POST /tools/<id>/<action>`, then
 * `GET /jobs/<id>` until it ends) with progress and cancel. Downloads go to the tools and models
 * folders the worker was started with, never into a library.
 */
export class WorkerToolsClient {
  private readonly pollMs: number;
  private readonly cancelGraceMs: number;

  /**
   * `cancelGraceMs`: how long the worker may take to confirm a cancel (default 2 min) before the job
   * is given up on as CANCEL_UNCONFIRMED (not CANCELLED: only the worker says it stopped).
   */
  constructor(
    private readonly worker: WorkerEndpoint,
    opts: { pollMs?: number; cancelGraceMs?: number } = {},
  ) {
    this.pollMs = opts.pollMs ?? 500;
    this.cancelGraceMs = opts.cancelGraceMs ?? 120_000;
  }

  /** `GET /tools`: every optional tool with its purpose, size, version and whether it is installed. */
  catalogue<T = unknown>(): Promise<T> {
    return workerRequest<T>(this.worker, "GET", "/tools");
  }

  /** `POST /tools/update` (ADR 0009: yt-dlp updates itself in place). Failures keep the worker's code. */
  updateCaptureTools<T = unknown>(): Promise<T> {
    return workerRequest<T>(this.worker, "POST", "/tools/update");
  }

  /** Runs one install, update or removal to its end; the result is the worker job's result. */
  async run(action: ToolAction, toolId: string, opts: {
    onProgress?: (progress: number) => void;
    signal?: AbortSignal;
    /** True before submission, false only after refusal or confirmation that this exact job ended. */
    onPending?: (pending: boolean) => void;
  } = {}): Promise<Record<string, unknown>> {
    if (!TOOL_ID.test(toolId)) throw new WorkerJobError("UNKNOWN_TOOL", "there is no such tool");
    if (opts.signal?.aborted) throw new WorkerJobError("CANCELLED", "the job was cancelled");
    const { onPending } = opts;
    onPending?.(true);
    const submitted = await workerRequest<{ id: string }>(this.worker, "POST", `/tools/${toolId}/${action}`, () => onPending?.(false));
    if (onPending && (typeof submitted?.id !== "string" || !/^[A-Za-z0-9-]{1,64}$/.test(submitted.id))) {
      throw new WorkerJobError("FAILED", "the job failed");
    }
    const { id } = submitted;
    const jobPath = `/jobs/${encodeURIComponent(id)}`;
    let cancelSent = 0;
    let last = -1;
    let failures = 0;
    for (;;) {
      if (opts.signal?.aborted && !cancelSent) {
        cancelSent = Date.now();
        await workerRequest(this.worker, "POST", `${jobPath}/cancel`).catch(() => {});
      }
      // A job the worker does not end after a cancel is not waited for for ever.
      if (cancelSent && Date.now() - cancelSent > this.cancelGraceMs) throw new WorkerJobError("CANCEL_UNCONFIRMED", "the media worker did not confirm that the job stopped");
      await new Promise((r) => setTimeout(r, this.pollMs));
      let state: WorkerJobState & { type?: string };
      try {
        state = await workerRequest<WorkerJobState>(this.worker, "GET", jobPath);
        failures = 0;
      } catch (err) {
        if (!(err instanceof WorkerUnavailableError) || ++failures > POLL_RETRIES) throw err;
        await new Promise((r) => setTimeout(r, this.pollMs * 2 ** failures));
        continue;
      }
      if (onPending) {
        if (state?.id !== id || state.type !== `tool.${action}` ||
            !(state.status === "queued" || state.status === "running" || TERMINAL.has(state.status))) {
          throw new WorkerJobError("FAILED", "the job failed");
        }
        if (TERMINAL.has(state.status)) onPending(false);
      }
      if (typeof state.progress === "number" && state.progress !== last && state.status === "running") {
        last = state.progress;
        try {
          opts.onProgress?.(state.progress);
        } catch {
          // a progress callback must not break the job
        }
      }
      if (state.status === "done") return (state.result ?? {}) as unknown as Record<string, unknown>;
      if (state.status === "cancelled") throw new WorkerJobError("CANCELLED", "the job was cancelled");
      if (state.status === "failed") throw workerError(state.error ?? { code: "FAILED", message: "the job failed" });
    }
  }
}

// ---------- starting the worker ----------

export interface StartWorkerOptions {
  /** Explicit argv. Default: `$AO_WORKER_BIN` (packaged sidecar), else `<venv python> -m ao_worker`. */
  command?: string[];
  /** Python for the dev worker (default `services/media-worker/.venv`'s). */
  python?: string;
  /** Extra environment, e.g. AO_MODELS_DIR and AO_TOOLS_DIR. */
  env?: Record<string, string>;
  /** Default 30 s. */
  readyTimeoutMs?: number;
  /** Worker stderr lines (its log). */
  onLog?: (line: string) => void;
}

export interface WorkerHandle extends WorkerEndpoint {
  process: ChildProcess;
  /** Stops the worker (SIGTERM, SIGKILL after 5 s) and waits for it to exit. */
  stop(): Promise<void>;
}

const READY_RE = /^AO_WORKER_READY port=(\d+)\s*$/;

// The worker (and the tools it runs) get only what they need from the app's environment.
const WORKER_ENV_NAMES = new Set([
  "PATH", "HOME", "USER", "LOGNAME", "USERPROFILE", "LANG", "LANGUAGE", "TZ", "TMPDIR", "TEMP", "TMP",
  "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA",
  "DBUS_SESSION_BUS_ADDRESS",
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY",
  "SSL_CERT_FILE", "SSL_CERT_DIR", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE",
  "TESSDATA_PREFIX",
]);
const WORKER_ENV_PREFIXES = ["LC_", "XDG_", "AO_"];
// Secrets of the app that the worker (and the tools it runs) must never see.
// AO_SERVICE_TOKEN: the library service refuses to start with it set (it takes its token on standard
// input, R98), so it cannot be here; denied anyway, in case another host process ever sets it.
const WORKER_ENV_DENY = new Set(["AO_WORKER_TOKEN", "AO_PASSPHRASE", "AO_SERVICE_TOKEN"]);

/** The allowlisted subset of `env` passed to the worker (names compared case-insensitively), plus
 * the four switches of `withTelemetryOff`, each set to 1 (FR-872, FR-875, FR-876). */
export function workerEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || WORKER_ENV_DENY.has(k.toUpperCase())) continue;
    const u = k.toUpperCase();
    if (WORKER_ENV_NAMES.has(u) || WORKER_ENV_PREFIXES.some((p) => u.startsWith(p))) out[k] = v;
  }
  return withTelemetryOff(out);
}

export { devWorkerPython };

export async function startWorker(opts: StartWorkerOptions = {}): Promise<WorkerHandle> {
  const { argv, cwd } = opts.command ? { argv: opts.command, cwd: undefined } : workerArgv("worker", opts.python);
  const token = randomBytes(32).toString("hex");
  const child = spawn(argv[0]!, argv.slice(1), {
    cwd,
    // The token travels on standard input only, as one line (R98, R155); the worker refuses one in
    // its environment or arguments. Standard input then stays open for the worker's whole life: the
    // worker stops when it closes, so this process exiting, crashing or being killed leaves no worker.
    // FR-872: opts.env cannot turn the voice filter's usage reporting back on.
    env: withTelemetryOff({
      ...workerEnv(process.env),
      ...opts.env,
      AO_WORKER_PORT: "0",
      PYTHONUNBUFFERED: "1",
    }),
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  child.stdin!.on("error", () => {}); // the worker gone early: its exit is reported below
  child.stdin!.write(`${token}\n`);
  const exited = new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve();
    else child.once("exit", () => resolve());
  });
  const stderrTail: string[] = [];
  createInterface({ input: child.stderr! }).on("line", (line) => {
    stderrTail.push(line);
    if (stderrTail.length > 20) stderrTail.shift();
    opts.onLog?.(line);
  });
  const isRunning = () => child.exitCode === null && child.signalCode === null;
  const stop = async (): Promise<void> => {
    if (!isRunning()) return exited;
    child.stdin?.end();
    child.kill("SIGTERM");
    const timer = setTimeout(() => {
      if (isRunning()) child.kill("SIGKILL");
    }, 5000);
    await exited;
    clearTimeout(timer);
  };

  const port = await new Promise<number>((resolve, reject) => {
    const timeoutMs = opts.readyTimeoutMs ?? 30_000;
    const lines = createInterface({ input: child.stdout! });
    let done = false;
    const finish = (err: Error | null, p?: number) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(p!);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      void exited.then(() => finish(new Error(`media worker was not ready within ${timeoutMs} ms`)));
    }, timeoutMs);
    lines.on("line", (line) => {
      const m = READY_RE.exec(line);
      if (m) finish(null, Number(m[1]));
    });
    child.once("error", (err) => finish(new Error(`media worker could not be started: ${err.message}`)));
    child.once("exit", (code, signal) => {
      // let stderr drain so the reason is in the message
      setTimeout(() => {
        finish(new Error(`media worker exited with ${code !== null ? `code ${code}` : `signal ${signal}`} before it was ready${stderrTail.length ? `: ${stderrTail.slice(-5).join(" | ")}` : ""}`));
      }, 50);
    });
  });
  return { baseUrl: `http://127.0.0.1:${port}`, token, process: child, stop };
}
