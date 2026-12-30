/**
 * The download runs this service holds (whole channels, R668, R669, R679, R680): a channel, playlist or
 * profile downloaded one video at a time by the library's download runs (download-run.ts), each written
 * to its project's job journal.
 *
 * - **Held.** A run is held from its start or its Resume until its promise has ended, and recorded as
 *   held before anything is awaited, so of two requests at once for the same run (or the same address)
 *   exactly one passes. A run the journal says is running but which nothing holds is shown interrupted.
 * - **The turn (R669).** Per project, the runs are kept in the order they were started or resumed; a
 *   run's turn comes when every run before it has ended (finished, paused, stopped, failed or cut). So
 *   one run of a project downloads at a time and the next begins by itself, in this run of the app only:
 *   nothing is kept across a close, so after a restart nothing begins by itself (R668).
 * - **A start keeps the capture queue alive** (`captureQueues.startProfile`, `capture.progress`), so the
 *   Capture screen's queue goes on as before. Every change of a run is published as `background.progress`
 *   (the first as soon as its record exists), only while its project is unlocked.
 * - **A lock** of an encrypted project cuts every held run of it and forgets it at once: no address, no
 *   title, no run id stays here (R30, R50, R464 b). Nothing more is written or published; after the
 *   unlock its runs are shown interrupted, with Resume downloads (R669 item 1).
 * - **A close** cuts every run (nothing more is written once the library's lock goes; nothing continues
 *   after a quit, R668). **A move** asks each run to stop between videos and wakes its waits at once
 *   (R680). A move that is refused or rolled back leaves the runs as they were: each halted run takes
 *   its place in the order again at once (R687). A move that goes ahead: a plain project's run that was
 *   downloading continues on the moved library by itself (`capture.profile.continue`, R106), only if its
 *   journal still says queued, downloading or waiting and nobody paused, stopped or resumed it meanwhile;
 *   an encrypted project's run, or one only waiting its turn, does not (R534 b, R668) and is shown
 *   interrupted. A continuation that does not go on is dropped, never kept for a later move. A run woken
 *   out of a slow-down wait sleeps the rest of it before it asks the platform again; a Pause or Stop asked
 *   while a run was halted is written as such (R690).
 */
import { randomUUID } from "node:crypto";
import { classifyUrl } from "@ao/core";
import {
  CaptureCancelledError,
  InvalidInputError,
  PolicyDeniedError,
  WorkerUnavailableError,
  checkCaptureAllowed,
  errorName,
  withStoredAddress,
  plainReason,
  setRunState,
  createDownloadRuns,
  type CaptureOutcome,
  type DownloadRuns,
  type ProfileCaptureReport,
  type RunControl,
  type RunOptions,
  type WorkerClient,
} from "@ao/library";
import {
  RUN_ALREADY_RUNNING,
  RUN_ALREADY_RUNNING_TEXT,
  RUN_NOT_RUNNING_TEXT,
  type CaptureEstimate,
  type CaptureQueueProgressEvent,
  type CaptureStartedBy,
  type DownloadProblemsResponse,
  type DownloadRunState,
  type DownloadRunSummary,
} from "@ao/shared";
import { ApiError, errorLogFields, notFound } from "./errors.js";
import { requireUnlocked } from "./routes/capture.js";
import type { ServiceState, Session } from "./state.js";

/** Test seams (R47: the service honours them only when NODE_ENV is exactly "test"). */
export interface DownloadSeams {
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  freeBytes?: (dir: string) => Promise<number | null>;
}

interface Held {
  runId: string;
  projectId: string;
  /** The order of starts and Resumes in this service. */
  seq: number;
  /** The address in its canonical form (forgotten with the entry at a lock). */
  key: string | undefined;
  asked: "pause" | "stop" | undefined;
  req: AbortController;
  /** Aborted by a Stop only, also one that follows a Pause (`req` is aborted once, by the first ask): Ruling R837 (4). */
  stopAsked: AbortController;
  cut: AbortController;
  stop: AbortController;
  cancelled: boolean;
  /** Asked to stop between videos: by a move (it may continue on the moved library). */
  halted: boolean;
  /** Its turn came: it has been downloading or waiting. */
  begun: boolean;
  state: DownloadRunState | undefined;
  /** It feeds the Capture screen's queue (a start, and its continuation after a move). */
  queue: boolean;
  report: ProfileCaptureReport | undefined;
  /** What this part of the run saved so far, and what its parts before a library move did (FR-1177). */
  saved: SavedCounts;
  earlier: SavedCounts;
  /** Resolves when the run is no longer held (it ended, or it never began: an early exit). */
  settled: Promise<void>;
  settle: () => void;
}

/** Videos saved, whole and only in part. (One that failed is tried again by the run's next part, and counted there.) */
interface SavedCounts {
  created: number;
  incomplete: number;
}

/**
 * How a run started by `start` ended, told once per run from its registered work's `finally` (stage 1, T3: a scheduled
 * check records its outcome from it): when it truly ends, is left waiting for a person, or is dropped. A run halted by a
 * library move has not ended: it is told when its continuation ends, or, when the continuation is dropped or does not go
 * on, from its journal as it then reads (`tellAsRead`; cut when that cannot be read) (Ruling R837 (3)).
 * `state` is the run's last state as the library reported it (undefined when it never reported one); `report` the capture's report, if one came; `cut` true when a lock or a close cut it (then nothing of
 * it may be recorded); `errorCode` the report's code, or the code of what the run threw (`POLICY_DENIED` for a refusal
 * by the rules: the run's own decision or a store, after the door); `reason` the refusal's own text when the run threw
 * one (Ruling R837: no report then).
 */
export interface RunEnd {
  runId: string;
  state: DownloadRunState | undefined;
  report?: ProfileCaptureReport;
  /** FR-1177: what the run's parts before a library move saved, which its `report` (the last part's) does not count. */
  earlier?: SavedCounts;
  cut: boolean;
  errorCode?: string;
  reason?: string;
}

/** A failure's code (a plain upper-case word), when it carries one. */
function codeOf(err: unknown): string | undefined {
  if (err instanceof WorkerUnavailableError) return "WORKER_UNAVAILABLE";
  if (err instanceof PolicyDeniedError) return "POLICY_DENIED";
  const code = (err as { code?: unknown } | undefined)?.code;
  return typeof code === "string" && /^[A-Z][A-Z_]{0,63}$/.test(code) ? code : undefined;
}

/** Tells a run's end (a throw from the teller is not the run's own failure). */
function tell(onEnd: (end: RunEnd) => void, end: RunEnd): void {
  try {
    onEnd(end);
  } catch {
    // nothing more of it
  }
}

/** The journal states of a run that is going on (a continuation goes on only from one of them, R687). */
const LIVE = new Set<DownloadRunState>(["queued", "downloading", "waiting"]);
/** The states that say all there is to say of a run's end without its report (FR-1190). */
const TOLD_AS_READ: ReadonlySet<DownloadRunState> = new Set(["paused", "paused-rate-limited", "paused-disk", "paused-tool", "stopped", "interrupted"]);

/** A continuation that found its run no longer going on (paused, stopped, finished, discarded): it is dropped. */
class NotContinued extends Error {
  override name = "NotContinued";
}

const runningConflict = () => new ApiError(409, "CONFLICT", RUN_ALREADY_RUNNING_TEXT, RUN_ALREADY_RUNNING);
const runFinished = () => new ApiError(409, "CONFLICT", plainReason("RUN_FINISHED"), "RUN_FINISHED");

/** Stands in for the media helper where none is needed (reading the journal). */
const NO_WORKER = {
  submit: () => Promise.reject(new WorkerUnavailableError("the media helper is not ready")),
} as unknown as WorkerClient;

/** A real timer, woken early by the signal (the sleep seam's stand-in outside tests). */
function realSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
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

/** An address in the form two spellings of it share. */
export function addressKey(url: string): string {
  try {
    return classifyUrl(url).canonicalUrl;
  } catch {
    return url;
  }
}

export class DownloadRunner {
  private readonly runs = new Map<string, Held>();
  private readonly order = new Map<string, Held[]>();
  private seq = 0;
  /** Told for each video a run put on the transcription list (Task 7 sets it). */
  onQueuedForTranscription: (projectId: string, sourceId: string) => void = () => {};

  constructor(private readonly state: ServiceState) {}

  /** Downloading, waiting, or waiting its turn in this service. */
  held(runId: string): boolean {
    return this.runs.has(runId);
  }

  /**
   * Any run of the project held here: downloading, waiting, waiting its turn or being resumed. The project's scheduled
   * checks are held ("busy") while it answers true; it says nothing of other projects (one unattended start at a time
   * in the library is the holder's own rule, profile-checks.ts, Ruling R837 (7)).
   */
  heldIn(projectId: string): boolean {
    for (const h of this.runs.values()) if (h.projectId === projectId) return true;
    return false;
  }

  /** A run downloading or waiting in any project (one only waiting its turn does not count). */
  active(): boolean {
    for (const h of this.runs.values()) if (h.state === "downloading" || h.state === "waiting") return true;
    return false;
  }

  /** What this runner holds, for tests and diagnostics: ids, states and addresses, nothing else. */
  memory(): Array<{ runId: string; projectId: string; key?: string; state?: string }> {
    return [...this.runs.values()].map((h) => ({ runId: h.runId, projectId: h.projectId, ...(h.key ? { key: h.key } : {}), ...(h.state ? { state: h.state } : {}) }));
  }

  private seams(): DownloadSeams {
    return this.state.opts.downloads ?? {};
  }

  private library(s: Session, worker: WorkerClient): DownloadRuns {
    const seams = this.seams();
    return createDownloadRuns({
      repo: s.repo,
      worker,
      ...(s.index ? { index: s.index } : {}),
      ...(seams.sleep ? { sleep: seams.sleep } : {}),
      ...(seams.freeBytes ? { freeBytes: seams.freeBytes } : {}),
    });
  }

  private reader(s: Session): DownloadRuns {
    return this.library(s, s.workerClient ?? NO_WORKER);
  }

  private readonly isHeld = (runId: string) => this.runs.has(runId);

  /** Whether Video tools (ffmpeg) are installed, as far as the optional tools list knows (null: not known). */
  async videoToolsInstalled(): Promise<boolean | null> {
    const tools = (await this.state.ensureWorker()).tools;
    if (!tools) return null;
    const cat = await tools.catalogue<{ tools?: Array<{ id?: unknown; installed?: unknown }> }>().catch(() => undefined);
    const t = cat?.tools?.find((x) => x.id === "ffmpeg");
    return typeof t?.installed === "boolean" ? t.installed : null;
  }

  /** `signal`: the asker has gone (the route's client); the estimate ends as at the library's close. */
  async estimate(s: Session, projectId: string, url: string, opts: RunOptions, signal?: AbortSignal): Promise<CaptureEstimate> {
    const worker = await this.state.workerClient();
    const e = await this.library(s, worker).estimate(projectId, url, opts, signal ? AbortSignal.any([s.closing.signal, signal]) : s.closing.signal);
    return { ...e, videoToolsInstalled: await this.videoToolsInstalled() };
  }

  /**
   * Records a run as held, in its project's order, before anything is awaited. A continuation keeps the place
   * (`seq`) its run had, so after a refused move the runs go on in the order they were in (R687).
   */
  private register(projectId: string, runId: string, key: string | undefined, queue: boolean, seq = ++this.seq): { h: Held; before: Held[] } {
    const all = this.order.get(projectId) ?? [];
    const before = all.filter((x) => x.seq < seq);
    let settle!: () => void;
    const settled = new Promise<void>((r) => (settle = r));
    const h: Held = {
      runId,
      projectId,
      seq,
      key,
      asked: undefined,
      req: new AbortController(),
      stopAsked: new AbortController(),
      cut: new AbortController(),
      stop: new AbortController(),
      cancelled: false,
      halted: false,
      begun: false,
      state: undefined,
      queue,
      report: undefined,
      saved: { created: 0, incomplete: 0 },
      earlier: { created: 0, incomplete: 0 },
      settled,
      settle,
    };
    this.runs.set(runId, h);
    this.order.set(projectId, [...before, h, ...all.filter((x) => x.seq >= seq)]);
    return { h, before };
  }

  /** The run is no longer held here (it ended, or a lock or close cut it). */
  private forget(h: Held): void {
    if (this.runs.get(h.runId) === h) this.runs.delete(h.runId);
    const rest = (this.order.get(h.projectId) ?? []).filter((x) => x !== h);
    if (rest.length) this.order.set(h.projectId, rest);
    else this.order.delete(h.projectId);
  }

  /**
   * Runs `body` as registered work with the run's control. The answer is the first summary `answerWhen`
   * accepts (or the run's end); a rejection before it rejects the answer.
   */
  private launch(
    s: Session,
    h: Held,
    body: (ctl: RunControl) => Promise<DownloadRunSummary>,
    answerWhen: (run: DownloadRunSummary) => boolean,
    onEnd?: (end: RunEnd) => void,
  ): Promise<DownloadRunSummary> {
    const { state } = this;
    const pid = h.projectId;
    let answered = false;
    let answer!: (run: DownloadRunSummary) => void;
    let refuse!: (err: unknown) => void;
    const answering = new Promise<DownloadRunSummary>((res, rej) => {
      answer = res;
      refuse = rej;
    });
    // The turn comes when no run before it in the project's order is held any more. Read again after each
    // wait: a run halted by a refused move takes its place again at once (R687).
    const ahead = () => (this.order.get(pid) ?? []).filter((x) => x.seq < h.seq);
    const turn = async (): Promise<void> => {
      for (let a = ahead(); a.length; a = ahead()) await Promise.all(a.map((x) => x.settled));
    };
    const ctl: RunControl = {
      requested: () => h.asked,
      requestedSignal: h.req.signal,
      stopSignal: h.stopAsked.signal,
      cancelled: () => h.cancelled,
      signal: h.cut.signal,
      halt: () => h.halted,
      haltSignal: h.stop.signal,
      onChange: (run) => {
        if (h.cancelled) return;
        h.state = run.state;
        if (run.state === "downloading" || run.state === "waiting") h.begun = true;
        state.publishBackground(pid, { downloads: run });
        if (!answered && answerWhen(run)) {
          answered = true;
          answer(run);
        }
      },
      onItem: (done: number, total: number, outcome: CaptureOutcome) => {
        // As the report counts them (profile-capture.ts).
        if (outcome.status === "incomplete") h.saved.incomplete++;
        else if (outcome.status !== "failed" && outcome.status !== "duplicate" && outcome.status !== "refreshed") h.saved.created++;
        // Ended meanwhile (a lock, a close): nothing more of it is recorded or published (Task 63 I3).
        if (!h.queue || h.cancelled || state.captureEnded(h.runId)) return;
        state.captureQueues.progress(h.runId, done, total, outcome);
        state.events.publish("capture.progress", { queueId: h.runId, projectId: pid, done, total, outcome: withStoredAddress(outcome), finished: false } satisfies CaptureQueueProgressEvent);
      },
      onReport: (report) => {
        if (!h.cancelled) h.report = report;
      },
      onQueuedForTranscription: (sourceId) => {
        if (!h.cancelled) this.onQueuedForTranscription(pid, sourceId);
      },
      turn,
    };
    void state.startWork("download-run", async (work) => {
      // A move's drain: the run stops between videos and its waits wake at once (R680).
      work.onStopping = () => this.haltForMove(h);
      if (work.stopping) this.haltForMove(h);
      let failure: unknown;
      let ended = false;
      /** Ended by a move's halt between videos (not cut): it may continue, so it has not ended. */
      const haltedForMove = (err: unknown) => !ended && h.halted && !h.cancelled && err instanceof CaptureCancelledError;
      /** It failed after its route had answered: nobody else is told of it (R687 I1). */
      let late = false;
      try {
        const run = await body(ctl);
        ended = true;
        if (!answered) {
          answered = true;
          answer(run);
        }
      } catch (err) {
        failure = err;
        if (!answered) {
          answered = true;
          refuse(err);
        } else late = true;
      } finally {
        this.forget(h);
        h.settle();
        // Told once per run, when it truly ended (a throw from the teller is not the run's own failure). Not a run halted
        // by a move: it has not ended, and its onEnd goes on to its continuation; nor a continuation that does not go on:
        // it is told below with its run as the journal reads (Ruling R837 (3)).
        if (onEnd && !haltedForMove(failure) && !(failure instanceof NotContinued)) {
          const report = h.cancelled ? undefined : h.report;
          const errorCode = report?.errorCode ?? (ended ? undefined : codeOf(failure));
          const reason = !report && !ended && failure instanceof PolicyDeniedError ? failure.reason : undefined;
          tell(onEnd, { runId: h.runId, state: h.state, ...(report ? { report } : {}), ...(report && (h.earlier.created || h.earlier.incomplete) ? { earlier: h.earlier } : {}), cut: h.cancelled, ...(errorCode ? { errorCode } : {}), ...(reason !== undefined ? { reason } : {}) });
        }
      }
      // Halted by a move between videos. While the move still stops work, what comes next is decided when the
      // library it belongs to is open again (refused: the same library; moved: the new one). A move already rolled
      // back (its drain ran out of time) leaves the run as it was: it takes its place again at once (R687).
      if (haltedForMove(failure)) {
        const fromRoot = s.lib.root;
        if (work.stopping) return (next: Session) => this.afterMove(next, h, fromRoot, onEnd);
        this.afterMove(s, h, fromRoot, onEnd);
        return;
      }
      if (failure instanceof NotContinued) {
        // A continuation whose run the researcher paused, stopped, finished or discarded meanwhile: dropped.
        this.endQueue(h, new CaptureCancelledError());
        await this.publishRun(s, h);
        if (onEnd) await this.tellAsRead(s, h, onEnd);
        return;
      }
      this.endQueue(h, ended ? undefined : failure);
      // Never lost in silence: logged as registered work's failures are, and the run published as it now reads
      // (interrupted, or failed with its reason). Not for a run a lock or a close cut: nothing more is told of it.
      if (late && !h.cancelled) {
        state.opts.log.warn(errorLogFields(failure), "download-run failed");
        await this.publishRun(s, h);
      }
      return;
    });
    return answering;
  }

  private encrypted(s: Session, projectId: string): boolean {
    try {
      return s.repo.getProject(projectId).encryption.enabled;
    } catch {
      return true;
    }
  }

  /** The Capture screen's queue of a start ends with the run (unless a lock or close already ended it). */
  private endQueue(h: Held, failure: unknown): void {
    if (!h.queue) return;
    const { state } = this;
    if (state.profileRunEnded(h.runId)) return; // its end was published when it was ended
    const pid = h.projectId;
    if (h.cancelled) failure ??= new CaptureCancelledError();
    if (h.report && !h.cancelled) {
      state.captureQueues.finish(h.runId, { report: h.report });
      state.events.publish("capture.progress", { queueId: h.runId, projectId: pid, finished: true, report: h.report } satisfies CaptureQueueProgressEvent);
    } else if (failure !== undefined) {
      state.captureQueues.finish(h.runId, { error: failure });
      state.events.publish("capture.progress", { queueId: h.runId, projectId: pid, finished: true, error: errorName(failure) } satisfies CaptureQueueProgressEvent);
    } else {
      // Stopped while it waited its turn: nothing was asked of the platform.
      state.captureQueues.finish(h.runId, {});
      state.events.publish("capture.progress", { queueId: h.runId, projectId: pid, finished: true } satisfies CaptureQueueProgressEvent);
    }
  }

  private haltForMove(h: Held): void {
    if (h.cancelled || h.halted) return;
    h.halted = true;
    h.stop.abort();
  }

  /**
   * A run halted by a move, once the library it belongs to is open again (R687, R668):
   * - the move was refused or rolled back (the same library): every halted run goes on, in its place in the order;
   * - the move went ahead: only a plain project's run that was downloading carries on by itself
   *   (`capture.profile.continue`); an encrypted project's run, and one that was only waiting its turn, do not.
   * Never a run the researcher asked to pause or stop, one held again meanwhile, one of a project that is locked
   * now, or (checked against its journal as it continues) one no longer queued, downloading or waiting.
   * A continuation that does not go on is dropped, and its run is published as it now reads.
   */
  private afterMove(next: Session, old: Held, fromRoot: string, onEnd?: (end: RunEnd) => void): void {
    const pid = old.projectId;
    const refused = next.lib.root === fromRoot;
    let unlocked = false;
    try {
      unlocked = next.repo.isUnlocked(pid);
    } catch {
      // not a project of this library
    }
    const goesOn = this.state.session === next && unlocked && old.asked === undefined && !this.runs.has(old.runId) && (refused || (old.begun && !this.encrypted(next, pid)));
    if (!goesOn) {
      this.endQueue(old, new CaptureCancelledError());
      // Its end is told (Ruling R837 (3)) once the run is published as it now reads (a Stop asked meanwhile written).
      // Registered work (FR-946): a later move waits for it before its copy, within its limit. It says nothing to go on
      // with, so nothing of the run is kept for that move (R687).
      void this.state.startWork("download-run", async () => {
        await this.publishRun(next, old);
        if (onEnd) await this.tellAsRead(next, old, onEnd);
      });
      return;
    }
    const { h } = this.register(pid, old.runId, old.key, old.queue, old.seq);
    h.earlier = { created: old.earlier.created + old.saved.created, incomplete: old.earlier.incomplete + old.saved.incomplete };
    this.launch(
      next,
      h,
      async (ctl) => {
        const now = await this.reader(next).get(pid, old.runId, () => true);
        if (!now || !LIVE.has(now.state)) throw new NotContinued();
        // Woken out of a slow-down (or lost-connection) wait by the move (R680): the rest of the wait the platform
        // asked for is slept first, the run still waiting and held; nothing is asked of the platform before it ends
        // (R690). A Stop or Pause ends it with that end, a lock or close cuts it, another move halts it again.
        if (now.state === "waiting" && now.wait) {
          const rest = Date.parse(now.updatedAt) + now.wait.ms - this.state.opts.now().getTime();
          if (rest > 0) {
            h.begun = true;
            h.state = "waiting";
            await (this.seams().sleep ?? realSleep)(rest, AbortSignal.any([h.req.signal, h.cut.signal, h.stop.signal]));
            if (h.cancelled || h.halted) throw new CaptureCancelledError();
            if (h.asked) {
              const run = await this.writeAsked(next, h);
              if (!run) throw new NotContinued();
              ctl.onChange(run);
              return run;
            }
          }
        }
        return this.library(next, await this.state.workerClient()).resume(pid, old.runId, "continue", ctl);
      },
      () => true,
      onEnd,
    ).catch(() => {});
  }

  /**
   * Tells a run's end from its journal as it reads now (a run halted by a move whose continuation does not go on,
   * Ruling R837 (3)): its state, nothing else, and that only where the state alone says how the run ended (`TOLD_AS_READ`).
   * Any other is told as interrupted, of which nothing is recorded (FR-1190): one that a person resumed goes on and is not
   * the check's any more; one that finished or failed by itself has its counts or its reason in the journal, from which its
   * outcome is taken at the next opening or unlock (FR-939). A journal that cannot be read (the project locked, the run
   * discarded) is told as cut, so that nothing false is recorded. Never throws.
   */
  private async tellAsRead(s: Session, h: Held, onEnd: (end: RunEnd) => void): Promise<void> {
    let run: DownloadRunSummary | undefined;
    try {
      run = await this.reader(s).get(h.projectId, h.runId, this.isHeld);
    } catch {
      run = undefined;
    }
    tell(onEnd, run ? { runId: h.runId, state: TOLD_AS_READ.has(run.state) ? run.state : "interrupted", cut: false } : { runId: h.runId, state: undefined, cut: true });
  }

  /**
   * The researcher's Pause or Stop of a run that ended (or slept) without the library honouring it, after a move
   * (R690): written to the journal as `paused` or `stopped`. A run no longer going on stays as it is.
   */
  private async writeAsked(s: Session, h: Held): Promise<DownloadRunSummary | undefined> {
    const reader = this.reader(s);
    if (h.asked === "stop") return reader.stopNotRunning(h.projectId, h.runId, true);
    const now = await reader.get(h.projectId, h.runId, () => true);
    if (!now || !LIVE.has(now.state)) return now;
    await setRunState(s.repo, h.projectId, h.runId, "paused", { reason: plainReason("RUN_PAUSED") });
    return reader.get(h.projectId, h.runId, () => true);
  }

  /** Publishes the run as it now reads (a Pause or Stop asked of it while it ended is written first). Never throws. */
  private async publishRun(s: Session, h: Held): Promise<void> {
    if (h.cancelled) return;
    try {
      const reader = this.reader(s);
      if (h.asked && !this.runs.has(h.runId)) await this.writeAsked(s, h);
      const run = await reader.get(h.projectId, h.runId, this.isHeld);
      if (run) this.state.publishBackground(h.projectId, { downloads: run });
    } catch {
      // a project locked or gone meanwhile: nothing is told of it
    }
  }

  /**
   * Starts a run of `url`. `how.startedBy` is what the Capture screen's queue says started it (default the desktop app;
   * "schedule" only from the scheduled checks, profile-checks.ts); `how.onEnd` is told once when the run has ended (see `RunEnd`).
   */
  async start(s: Session, projectId: string, url: string, opts: RunOptions, how?: { startedBy?: CaptureStartedBy; onEnd?: (end: RunEnd) => void }): Promise<DownloadRunSummary> {
    const key = addressKey(url);
    // Checked and recorded with nothing awaited in between.
    if (this.addressHeld(projectId, key)) throw runningConflict();
    const runId = randomUUID();
    const { h } = this.register(projectId, runId, key, true);
    this.state.captureQueues.startProfile(runId, projectId, url, how?.startedBy ?? "desktop");
    this.state.profileRunStarted(runId, projectId);
    return this.launch(
      s,
      h,
      async (ctl) => {
        const runs = this.library(s, await this.state.workerClient());
        // Starting an address again: its older unfinished runs that nothing holds go (the new run takes
        // everything missing anyway). A finished one stays.
        for (const old of await runs.list(projectId, this.isHeld)) {
          if (ctl.cancelled()) break;
          if (old.runId === runId || old.state === "finished" || this.isHeld(old.runId) || addressKey(old.url) !== key) continue;
          if (await runs.discard(projectId, old.runId)) this.state.publishBackground(projectId, { discarded: old.runId });
        }
        return runs.start(projectId, runId, url, opts, ctl);
      },
      () => true,
      how?.onEnd,
    );
  }

  /** Another held run of the project (or one being resumed) has this address. */
  private addressHeld(projectId: string, key: string, except?: Held): boolean {
    for (const x of this.runs.values()) if (x !== except && x.projectId === projectId && x.key === key) return true;
    return false;
  }

  /**
   * The researcher's press of "Resume downloads". The run is recorded as held at the press, before anything is
   * awaited (R687 I3): a Discard, a Pause or Stop, a start of its address and a second Resume all see it held
   * from that instant, and every early exit lets it go again. Refused when another held run of the project has
   * its address (as a start is, I2). The project's rules are asked first (403 with their reason, the refusal
   * audited); the lock is checked again right before the run goes on (423, nothing held). The run then waits
   * its turn; its own decision is audited when it begins (`capture.profile.resume`, R668).
   */
  async resume(s: Session, projectId: string, runId: string): Promise<DownloadRunSummary> {
    if (this.runs.has(runId)) throw runningConflict();
    const { h, before } = this.register(projectId, runId, undefined, false);
    let launched = false;
    /** Cut by a lock (or a close) during an await: 423, and nothing of it stays. */
    const stillHeld = () => {
      if (!h.cancelled) return;
      requireUnlocked(s, projectId);
      throw new CaptureCancelledError();
    };
    try {
      const found = await this.reader(s).get(projectId, runId, this.isHeld);
      stillHeld();
      if (!found) throw notFound("That download run");
      if (found.state === "finished" && found.failed === 0) throw runFinished();
      const key = addressKey(found.url);
      if (this.addressHeld(projectId, key, h)) throw runningConflict();
      h.key = key;
      await checkCaptureAllowed(s.repo, projectId, [found.url]);
      stillHeld();
      const worker = await this.state.workerClient();
      stillHeld();
      requireUnlocked(s, projectId);
      launched = true;
      return await this.launch(
        s,
        h,
        (ctl) => this.library(s, worker).resume(projectId, runId, "researcher", ctl),
        // The answer says queued only while another run of the project is before it.
        (run) => run.state !== "queued" || before.length > 0,
      );
    } catch (err) {
      // The run finished between the check above and the library's own (Minor 9).
      if (err instanceof InvalidInputError && err.message === plainReason("RUN_FINISHED")) throw runFinished();
      throw err;
    } finally {
      if (!launched) {
        this.forget(h);
        h.settle();
      }
    }
  }

  async request(s: Session, projectId: string, runId: string, what: "pause" | "stop"): Promise<DownloadRunSummary> {
    const h = this.runs.get(runId);
    const reader = this.reader(s);
    if (!h || h.projectId !== projectId) {
      if (what === "pause") throw new ApiError(409, "CONFLICT", RUN_NOT_RUNNING_TEXT);
      const run = await reader.stopNotRunning(projectId, runId);
      if (!run) throw notFound("That download run");
      this.state.publishBackground(projectId, { downloads: run });
      return run;
    }
    if (what === "pause") {
      // A run only waiting its turn (or being resumed) is not running: it is stopped, not paused.
      if (!h.begun) throw new ApiError(409, "CONFLICT", RUN_NOT_RUNNING_TEXT);
      if (h.asked !== "stop") h.asked = "pause";
    } else h.asked = "stop";
    h.req.abort();
    // A Stop during a listing ends it at once (the library's run, Ruling R837 (4)).
    if (h.asked === "stop") h.stopAsked.abort();
    if (!h.begun) {
      // Waiting its turn: it leaves the queue at once. Being resumed: it never begins. Either way it is stopped
      // (a Resume that ended early wrote nothing, so the Stop is written here; a stopped or finished run stays).
      await h.settled;
      if (!this.runs.has(runId)) {
        const run = await reader.stopNotRunning(projectId, runId);
        if (!run) throw notFound("That download run");
        this.state.publishBackground(projectId, { downloads: run });
        return run;
      }
    }
    const run = await reader.get(projectId, runId, this.isHeld);
    if (!run) throw notFound("That download run");
    return run;
  }

  async discard(s: Session, projectId: string, runId: string): Promise<void> {
    if (this.isHeld(runId)) throw runningConflict();
    if (!(await this.reader(s).discard(projectId, runId))) throw notFound("That download run");
    this.state.publishBackground(projectId, { discarded: runId });
  }

  list(s: Session, projectId: string): Promise<DownloadRunSummary[]> {
    return this.reader(s).list(projectId, this.isHeld);
  }

  problems(s: Session, projectId: string, runId: string): Promise<DownloadProblemsResponse> {
    return this.reader(s).problems(projectId, runId);
  }

  /**
   * A lock or a close cuts every held run of the project at once: nothing more is written or published,
   * the download in flight is asked to stop, and the run is forgotten here (no address, title or id).
   * A move asks the runs to stop between videos (as its drain does).
   */
  stopProject(projectId: string, why: "lock" | "close" | "move"): void {
    for (const h of [...this.runs.values()]) {
      if (h.projectId !== projectId) continue;
      if (why === "move") {
        this.haltForMove(h);
        continue;
      }
      h.cancelled = true;
      h.cut.abort();
      h.key = undefined;
      h.report = undefined;
      this.forget(h);
    }
  }
}

/** The test-only switch for the free space the download runs see (R687 D, R289 a). */
export const TEST_FREE_BYTES_ENV = "AO_TEST_FREE_BYTES";

/**
 * Test-only (honoured ONLY when NODE_ENV is exactly "test"; otherwise not looked at): `AO_TEST_FREE_BYTES`, a whole
 * number of bytes, is the free space every download run reads (the disk floor and the estimate), so that no browser
 * scenario depends on the disk of the machine it runs on. In test mode a value not in that form refuses the start.
 */
export function downloadFreeBytesFromEnv(env: NodeJS.ProcessEnv): ((dir: string) => Promise<number | null>) | undefined {
  if (env.NODE_ENV !== "test") return undefined;
  const raw = env[TEST_FREE_BYTES_ENV];
  if (raw === undefined) return undefined;
  if (!/^\d{1,16}$/.test(raw)) throw new Error(`${TEST_FREE_BYTES_ENV} must be a whole number of bytes.`);
  const bytes = Number(raw);
  return async () => bytes;
}
