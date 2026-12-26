/**
 * Stage 1, Task 3 (Rulings R827, R829): the holder of scheduled profile checks. It feeds the timing core (due-core.ts)
 * with the open library's schedules and starts a due check through THE door of a capture by hand (`startProfileRun`,
 * routes/capture.ts) with `startedBy: "schedule"`: the rules asked first, the browser sign-in's acknowledgement, one run
 * per address, the project's turn, one capture per platform. Nothing else in the service starts a run with it.
 *
 * - **Held** (not an attempt: nothing written, nothing audited, looked at again at the next tick): the library not open
 *   read-write, a move under way or the service shutting down ("read-only"); the project locked; any run of the project
 *   held by the runner, or a check of it going ("busy"); a run of it interrupted or paused ("run-waiting": nothing goes
 *   on by itself after a quit, R668); its rules cannot be read ("rules-unreadable", R829: asked BEFORE the door with the
 *   read a capture uses, so that no refused decision is written to the audit log at every tick); and the door's own
 *   423, `CAPTURE_STOPPING`, `CAPTURE_RUNNING` and `RUN_ALREADY_RUNNING`. In a pass, also any check going in any project,
 *   whichever core started it: one UNATTENDED start at a time in the library (Ruling R837 (7)). "Check now" is the
 *   person's own act, like a capture by hand: it is held only by its own project's holds, so it may start while another
 *   project's check runs (the platform's lane, R116, still puts two captures of one platform one after the other).
 * - **Refused** (an attempt; outcome `refused` with the engine's own text): the door's `PolicyDeniedError`, the
 *   acknowledgement missing, a run that ends failed with `LEGAL_BASIS_REQUIRED`, `POLICY_CHANGED` or `POLICY_DENIED` (the
 *   last also when the run's own start or a store is refused after the door: `RunEnd.reason`, Ruling R837).
 * - **Failed** (an attempt; outcome `failed` with the code): the media helper, a tool not installed, any other failure.
 * - **Started**: the attempt is recorded right after the door answered (it counts even if the app quits during the run);
 *   the outcome when the runner tells the run's end (`onEnd`, from its registered work's `finally`); from then until the
 *   guard is freed, recording it is the service's background work (`state.track`), as no core follows a Check now or a
 *   check whose core was stopped (a library move) (CI #545). The attempt's write is tracked too, until it is written
 *   (FR-942). A run cut by a lock
 *   or a close records nothing more. At the next opening, and at the unlock, an attempt without an outcome whose run's
 *   journal says how it ended takes its outcome from there, without the profile's flags (FR-939, `recoverOutcomes`). A
 *   run halted by a library move has not ended: the check stays going (no other
 *   unattended start in any project) until its continuation's end is told, which is recorded in the same library open
 *   where it was moved; one left interrupted waits for "Resume downloads" and records nothing (Ruling R837 (3)).
 * - **A library move** (FR-942, Ruling R1101): a check's last writes are not registered work, so the move's drain does
 *   not wait for them. The holder keeps them in its own set (`writing`), each with the library it writes into: the
 *   attempt's write, from the door's last check (`beforeStart`, in the step that starts the run) until it is written;
 *   the end, from `onEnd` until its outcome is written and the guard freed; a refusal at the door, until its outcome is
 *   written. The move, once its work is drained, waits until no write of the library it moves is in the set
 *   (`settleWrites`; a write stuck in another library, closed since, cannot land in this one), then for one turn of the
 *   library's write queue (state.ts: a door already asked has queued its decision, and the audit of a refusal, there),
 *   within its limit, or is refused. From then until the move ends or is refused (the scheduler started again), a write
 *   of a check that begins is refused with a note (`record`), as it would land in the library being copied. None begins
 *   from a check of this library's scheduler or a Check now (the scheduler is stopped, Check now held, the runs halted),
 *   nor from a run halted by an EARLIER move whose continuation does not go on (downloads.ts, `afterMove`): its end is
 *   told from the runner's registered work, which the move has waited for by then (FR-946).
 * - Recording can be refused: `PolicyDeniedError` (the rules became unreadable meanwhile) is swallowed with one fixed
 *   note, and the core's own count of the attempt stands; `NotFoundError` (the schedule was removed meanwhile) and a lock
 *   are swallowed silently.
 * - **Memory** (R30, R50): the holder keeps no schedule of its own; the core holds what its pass read. A lock
 *   (`forgetProject`) leaves the project out of every later read, makes the core forget it, drops the holder's entries
 *   of it and settles its check's wait at once. A NEW core for each opened library (`startScheduler`).
 * - **The sign-in wait (R827 (6), R834)**: not built. A run leaves `queued` for `downloading` before its listing, and the
 *   listing (where the browser's sign-in is read, and the computer may ask for permission) writes nothing to the run's
 *   journal until it has come back whole: the journal cannot tell an unanswered prompt from a long channel's listing.
 *   A Stop asked during the listing ends the run (Ruling R837).
 *
 * Every note is fixed text: no address, handle, project, title or engine reason (R775).
 */
import { aborted } from "node:util";
import {
  CaptureCancelledError,
  LibraryClosedError,
  NotFoundError,
  PolicyDeniedError,
  ProjectLockedError,
  WorkerUnavailableError,
  awaitsOutcome,
  listSchedules,
  plainReason,
  projectPolicy,
  profileFieldsChanged,
  readRuns,
  recordScheduleAttempt,
  recordScheduleOutcome,
  type CaptureRunData,
  type ProfileSchedule,
  type RunOptions,
} from "@ao/library";
import { CAPTURE_RUNNING, CAPTURE_STOPPING, PROFILE_CHECK_INTERVAL_MS, RUN_ALREADY_RUNNING, SCHEDULED_CHECK_TEXT, type CheckHold, type DownloadRunState, type ScheduledCheckOutcome } from "@ao/shared";
import type { RunEnd } from "./downloads.js";
import { CHECK_FIRST_RUN_MS, CHECK_STEADY_FLOOR_MS, DueCore, type DueItem, type DueObstacle, type DueRunEnd } from "./due-core.js";
import { ApiError, kindNote, toApiError } from "./errors.js";
import { requireUnlocked, startProfileRun } from "./routes/capture.js";
import type { ServiceState, Session } from "./state.js";

export type { CheckHold } from "@ao/shared";

/** A run in one of these states waits for the researcher ("Resume downloads", or a stop): the project's checks wait too. */
const RUN_WAITING: ReadonlySet<DownloadRunState> = new Set(["interrupted", "paused", "paused-rate-limited", "paused-disk", "paused-tool"]);
const PAUSED: ReadonlySet<DownloadRunState> = new Set(["paused", "paused-rate-limited", "paused-disk", "paused-tool"]);
/** A run that ends failed with one of these was refused by the rules (or by a legal basis missing). */
const REFUSED_CODES: ReadonlySet<string> = new Set(["LEGAL_BASIS_REQUIRED", "POLICY_CHANGED", "POLICY_DENIED"]);
/** The door's answers that mean "not now" (held), not an attempt. */
const HELD_REASONS: ReadonlySet<string> = new Set([CAPTURE_STOPPING, CAPTURE_RUNNING, RUN_ALREADY_RUNNING]);

const NOTE_FILE = "profile checks: a project's scheduled checks could not be read; none of them runs";
const NOTE_RULES = "profile checks: a check could not be recorded, because the project's rules cannot be read";
const NOTE_RECORD = "profile checks: a check could not be recorded";

/** What the holder reads and calls (the library's and the door's own; a test hands stand-ins). */
export interface ProfileCheckDeps {
  listSchedules: typeof listSchedules;
  recordScheduleAttempt: typeof recordScheduleAttempt;
  recordScheduleOutcome: typeof recordScheduleOutcome;
  projectPolicy: typeof projectPolicy;
  profileFieldsChanged: typeof profileFieldsChanged;
  startProfileRun: typeof startProfileRun;
  readRuns: typeof readRuns;
}

const LIBRARY_DEPS: ProfileCheckDeps = { listSchedules, recordScheduleAttempt, recordScheduleOutcome, projectPolicy, profileFieldsChanged, startProfileRun, readRuns };

/** A schedule as the core sees it: keyed by project and schedule, grouped by project. */
interface CheckItem extends DueItem {
  sch: ProfileSchedule;
}

/** A check going: started at the door, until its end was told (or its project locked). */
interface Going {
  projectId: string;
  scheduleId: string;
  preflight: boolean;
  runId: string | undefined;
  /** Settles the check's wait at once (a lock): nothing more of it is recorded. */
  forget(): void;
}

const keyOf = (projectId: string, scheduleId: string) => `${projectId}\u0000${scheduleId}`;

function itemOf(projectId: string, sch: ProfileSchedule): CheckItem {
  return {
    key: keyOf(projectId, sch.id),
    group: projectId,
    everyMs: PROFILE_CHECK_INTERVAL_MS[sch.every] ?? NaN,
    // A resume counts as a new start; a set clears the resume instant (Task 2).
    countFrom: sch.resumedAt ?? sch.setAt,
    ...(sch.lastAttempt ? { lastAttemptAt: sch.lastAttempt.at } : {}),
    paused: sch.paused,
    sch,
  };
}

/**
 * The run options of a check: the schedule's own (a check always reads the whole profile: `until` and `maxItems` are
 * never passed, `since` is), its stored legal basis (none stored: none passed, and the capture takes the rules' default
 * itself, as by hand), and its transcription, the project's switch when it says "project-default" or nothing.
 */
export function scheduledRunOptions(s: Session, projectId: string, sch: ProfileSchedule): RunOptions {
  const o = sch.options;
  const transcribe = o.transcribe === true || o.transcribe === false ? o.transcribe : s.repo.getProject(projectId).automation?.transcribeNewMedia === true;
  return {
    transcribe,
    ...(o.since !== undefined ? { since: o.since } : {}),
    ...(o.contentTypes !== undefined ? { contentTypes: [...o.contentTypes] } : {}),
    ...(o.quality !== undefined ? { quality: o.quality } : {}),
    ...(o.cookiesFromBrowser !== undefined ? { cookiesFromBrowser: o.cookiesFromBrowser } : {}),
    ...(o.transcribeModel !== undefined ? { transcribeModel: o.transcribeModel } : {}),
    ...(o.includeComments === true ? { includeComments: true } : {}),
    ...(o.metadataOnly === true ? { metadataOnly: true } : {}),
    ...(sch.legalBasis !== undefined ? { legalBasis: sch.legalBasis } : {}),
  };
}

/** How a door's refusal counts: held (not an attempt), or an attempt with its outcome (without the instant). */
type DoorVerdict = { held: true } | { held: false; outcome: { kind: "refused"; reason: string } | { kind: "failed"; code: string } };

function verdictOf(err: unknown): DoorVerdict {
  if (err instanceof PolicyDeniedError) return { held: false, outcome: { kind: "refused", reason: err.reason } };
  if (err instanceof ProjectLockedError || err instanceof CaptureCancelledError) return { held: true };
  if (err instanceof WorkerUnavailableError) return { held: false, outcome: { kind: "failed", code: "WORKER_UNAVAILABLE" } };
  if (err instanceof ApiError) {
    if (err.status === 423 || (err.reason !== undefined && HELD_REASONS.has(err.reason))) return { held: true };
    if (err.code === "ACKNOWLEDGEMENT_REQUIRED") return { held: false, outcome: { kind: "refused", reason: err.message } };
    if (err.status === 503) return { held: false, outcome: { kind: "failed", code: "WORKER_UNAVAILABLE" } };
    return { held: false, outcome: { kind: "failed", code: err.code } };
  }
  return { held: false, outcome: { kind: "failed", code: "CAPTURE_FAILED" } };
}

const checkHeld = (why: CheckHold) => new ApiError(409, "CHECK_HELD", SCHEDULED_CHECK_TEXT.held[why], why);

/** A request stays in the same session and unlock, even if a later unlock restores access. */
export function scheduleAccess(state: ServiceState, s: Session, projectId: string): () => ApiError | undefined {
  const locks = s.repo.lockAsksOf(projectId);
  return () => {
    if (state.session !== s || s.closing.signal.aborted) return toApiError(new LibraryClosedError());
    if (!s.repo.isUnlocked(projectId) || s.repo.lockPending(projectId) || s.repo.lockAsksOf(projectId) !== locks) return toApiError(new ProjectLockedError(projectId));
    return undefined;
  };
}

/** The outcome of a run that ended (not cut), from what the runner told: the whole run's counts, also of its parts before a library move (FR-1177). */
function outcomeOfEnd(end: RunEnd): { kind: "completed"; created: number; removed: number; back: number; edited: number; notSaved: number } | { kind: "paused" | "stopped" } | { kind: "refused"; reason: string } | { kind: "failed"; code: string } {
  const st = end.state;
  if (st === "finished") {
    const r = end.report;
    const e = end.earlier;
    return { kind: "completed", created: (r?.created ?? 0) + (e?.created ?? 0), removed: r?.newlyUnavailable ?? 0, back: r?.reappeared ?? 0, edited: r?.edited ?? 0, notSaved: (r?.failed ?? 0) + (r?.incomplete ?? 0) + (e?.incomplete ?? 0) };
  }
  if (st !== undefined && PAUSED.has(st)) return { kind: "paused" };
  if (st === "stopped") return { kind: "stopped" };
  const code = end.errorCode ?? end.report?.errorCode;
  // Refused by the rules: the engine's own reason (the report's, or the thrown refusal's when the run's own start or a
  // store was refused after the door and no report came; then the journal may not have been told "failed").
  if (code !== undefined && REFUSED_CODES.has(code)) return { kind: "refused", reason: end.report?.reason ?? end.reason ?? plainReason(code) };
  return { kind: "failed", code: code ?? "CAPTURE_FAILED" };
}

/**
 * FR-939: the outcome of the check whose run's journal reads `run` (written last at `endedAt`), for an attempt made at
 * `attemptAt`; undefined when the journal does not say how the check ended: a run not ended (it waits for "Resume
 * downloads"), one that did not go its own course (a researcher resumed it, or stopped it once it was interrupted: that
 * end is not the check's, Ruling R837 (3)) or of an older build, or a finished one without its counts.
 */
function outcomeOfJournal(run: CaptureRunData, runId: string, endedAt: string, attemptAt: string): ScheduledCheckOutcome | undefined {
  if (!run.byItself || run.state === "queued" || run.state === "downloading" || run.state === "waiting") return undefined;
  // Never before its attempt (the clock set back meanwhile): it would still read as unfinished.
  const at = Date.parse(endedAt) > Date.parse(attemptAt) ? endedAt : attemptAt;
  if (run.state === "finished") {
    const n = run.counts;
    if (!n) return undefined;
    return { kind: "completed", at, runId, created: n.created, removed: n.removed, back: n.back, edited: n.edited, notSaved: n.notSaved };
  }
  const o = outcomeOfEnd({ runId, state: run.state, cut: false, ...(run.errorCode !== undefined ? { errorCode: run.errorCode } : {}), ...(run.reason !== undefined ? { reason: run.reason } : {}) });
  return (o.kind === "paused" || o.kind === "stopped" ? { ...o, at, runId } : { ...o, at }) as ScheduledCheckOutcome;
}

export class ProfileChecks {
  private core: DueCore<CheckItem> | undefined;
  /** Each schedule has its own revision. A lock forgets the whole project. */
  private readonly edits = new Map<string, Map<string, number>>();
  /**
   * The checks going (scheduled or "Check now"), in any project, whichever core started them: while one is going a pass
   * starts nothing (one unattended start at a time); "Check now" is held only by its own project's (Ruling R837 (7)).
   */
  private readonly going = new Set<Going>();
  /** Projects whose schedules file could not be read (one note each, until it reads again). */
  private readonly unreadable = new Set<string>();
  /**
   * FR-942 (Ruling R1101): the checks' writes under way, which a library move waits for before its copy, each with the
   * session of the library it writes into: the attempt's write (from the door's last check until it is written), the end
   * (from `onEnd` until its outcome is written and the guard freed: `settled`), a refusal at the door (until its outcome
   * is written). Each leaves the set when it has settled.
   */
  private readonly writing = new Map<Promise<unknown>, Session>();
  /** A library move has waited for `writing`: a write of a check that begins while it is under way is refused (`record`). */
  private writesClosed = false;

  constructor(private readonly deps: ProfileCheckDeps = LIBRARY_DEPS) {}

  /** What the holder and its core remember (tests: nothing of a locked project). */
  memory(): { core: { groups: string[]; keys: string[] }; going: number; unreadable: number } {
    return { core: this.core?.memory() ?? { groups: [], keys: [] }, going: this.going.size, unreadable: this.unreadable.size };
  }

  /**
   * The library `s` is open: a NEW core (the core keeps its marks across a stop and a start), the first check no sooner
   * than 2 minutes from now. Read-write libraries only. Beside the Zotero scheduler's start (state.ts).
   */
  startScheduler(state: ServiceState, s: Session): void {
    this.edits.clear();
    this.stateOf = state;
    // The move that closed the checks' writes was refused, or the library is open again (at its new place, or another).
    this.writesClosed = false;
    if (s.lib.mode !== "read-write") return;
    const old = this.core;
    if (old) void old.stop();
    const tick = state.opts.profileCheckTickMs;
    const core: DueCore<CheckItem> = new DueCore<CheckItem>({
      now: () => state.opts.now(),
      ...(tick !== undefined ? { tickMs: tick } : {}),
      firstRunMs: CHECK_FIRST_RUN_MS,
      steadyFloorMs: CHECK_STEADY_FLOOR_MS,
      items: () => this.items(state, s),
      obstacle: (item) => this.obstacle(state, s, item),
      run: (item) => this.runDue(state, s, core, item),
      debug: (note) => this.note(state, note),
    });
    this.core = core;
    if (state.session === s) core.start();
    this.recoverOutcomes(state, s, () => s.repo.listProjects().map((p) => p.id));
  }

  /**
   * FR-939: the attempts of these projects that have no outcome although their run's journal says how it ended (the
   * service quit, or the project was locked, between the two) take it from there, once. In the background: the opening
   * or the unlock does not wait for it.
   */
  private recoverOutcomes(state: ServiceState, s: Session, projects: () => string[]): void {
    if (s.lib.mode !== "read-write") return;
    const all = async () => {
      for (const id of projects()) await this.recoverIn(state, s, id);
    };
    state.track(all().catch(() => {}), "recovering scheduled checks' outcomes");
  }

  private async recoverIn(state: ServiceState, s: Session, projectId: string): Promise<void> {
    if (state.session !== s || s.closing.signal.aborted || this.lockedNow(s, projectId)) return;
    try {
      const waiting = (await this.deps.listSchedules(s.repo, projectId)).filter(awaitsOutcome);
      if (waiting.length === 0) return;
      const runs = new Map((await this.deps.readRuns(s.repo, projectId)).map((r) => [r.runId, r.record]));
      const found: Array<{ scheduleId: string; runId: string; outcome: ScheduledCheckOutcome }> = [];
      for (const sch of waiting) {
        const { runId, at } = sch.lastAttempt!;
        const rec = runs.get(runId!);
        const outcome = rec && outcomeOfJournal(rec.run, runId!, rec.updatedAt, at);
        if (outcome) found.push({ scheduleId: sch.id, runId: runId!, outcome });
      }
      // Rules that cannot be read refuse the write: not asked (a refusal would be audited at every opening).
      if (found.length === 0 || (await this.deps.projectPolicy(s.repo, projectId)) === null) return;
      for (const { scheduleId, runId, outcome } of found) {
        // A check still going (continued after a move, or its end being recorded) writes its own outcome.
        if (this.running(projectId, scheduleId)) continue;
        // A move waits for no more writes: the rest at the next opening (at its new place, or here if it is refused).
        if (this.writesClosed && state.moving) return;
        // A library move waits for it, as for a check's other writes (FR-942).
        const saved = this.saveOutcome(state, s, projectId, scheduleId, outcome, undefined, runId);
        this.underWay(saved, s);
        await saved;
      }
    } catch {
      // Locked meanwhile, or a file that cannot be read (the next pass says so): as before.
    }
  }

  /** Stopped (close, switch, before a move, shutdown): no timer left, nothing started after; a run going is not waited for. */
  async stopScheduler(): Promise<void> {
    const core = this.core;
    this.core = undefined;
    this.edits.clear();
    for (const g of this.going) if (g.preflight) g.forget();
    await core?.stop();
  }

  /**
   * A move of the library `s`, once its work is drained and the scheduler stopped (FR-942, Ruling R1101): waits until no
   * check's write into it is under way, reading the set again each time (an end told while the drain stopped its run
   * joined it after the move began). Its writes are those of `s`, and those of an earlier opening of the same folder (one
   * begun there before a close could still land in the folder being copied); a write into another library, closed since
   * (one stuck on a folder that went away), is not waited for: it cannot land in this one. True when there are none: then
   * a write of a check that begins is refused until the scheduler is started again (the move refused, or the library
   * opened) or the move has ended. False when one is still under way after `ms`: nothing is closed, and the move is
   * refused (the write lands where it was begun, in the library still open).
   */
  async settleWrites(ms: number, s: Session): Promise<boolean> {
    const into = (w: Session) => w === s || w.lib.root === s.lib.root;
    const mine = () => [...this.writing].filter(([, w]) => into(w)).map(([p]) => p);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<false>((r) => {
      timer = setTimeout(() => r(false), ms);
      timer.unref?.();
    });
    try {
      for (let under = mine(); under.length > 0; under = mine()) {
        const all = Promise.allSettled(under).then(() => true as const);
        if (!(await Promise.race([all, late]))) return false;
      }
      // Read empty in this same step: nothing can join between the read and the closing.
      this.writesClosed = true;
      return true;
    } finally {
      clearTimeout(timer);
    }
  }

  /** A write of a check into `into`'s library under way (see `writing`), until it settles; it never rejects. */
  private underWay(p: Promise<unknown>, into: Session): void {
    this.writing.set(p, into);
    const gone = () => void this.writing.delete(p);
    void p.then(gone, gone);
  }

  /** A lock: nothing of the project stays here or in the core; its check's wait settles now and records nothing more. */
  forgetProject(projectId: string): void {
    this.core?.forget(projectId);
    this.edits.delete(projectId);
    this.unreadable.delete(projectId);
    for (const g of [...this.going]) if (g.projectId === projectId) g.forget();
  }

  /** A schedule was set, paused, resumed or removed while a pass might be checking its holds. */
  itemsChanged(projectId: string, scheduleId: string): void {
    let schedules = this.edits.get(projectId);
    if (!schedules) {
      schedules = new Map();
      this.edits.set(projectId, schedules);
    }
    schedules.set(scheduleId, (schedules.get(scheduleId) ?? 0) + 1);
    for (const g of this.going) if (g.projectId === projectId && g.scheduleId === scheduleId && g.preflight) g.forget();
    this.core?.itemsChanged();
  }

  /** An unlock: the project's first check no sooner than 2 minutes from now. */
  projectOpened(projectId: string): void {
    this.core?.activate(projectId);
    const state = this.stateOf;
    const s = state?.session;
    if (state && s) this.recoverOutcomes(state, s, () => [projectId]);
  }

  /**
   * Why the project's checks wait now, or undefined. A locked project answers 423 (nothing is said of it). The order: the
   * library, the runs of the project, its rules (asked last: a read of a file, the read a capture uses).
   */
  holdOf(s: Session, projectId: string): Promise<CheckHold | undefined> {
    return this.hold(this.stateOf, s, projectId);
  }

  private async hold(st: ServiceState | undefined, s: Session, projectId: string): Promise<CheckHold | undefined> {
    if (!st || st.session !== s || s.lib.mode !== "read-write" || st.startsHeld || st.shuttingDown || s.closing.signal.aborted) return "read-only";
    requireUnlocked(s, projectId);
    if (this.goingIn(projectId) || st.downloads.heldIn(projectId) || st.captureStopping(projectId)) return "busy";
    const runs = await st.downloads.list(s, projectId);
    if (runs.some((r) => RUN_WAITING.has(r.state))) return "run-waiting";
    if ((await this.deps.projectPolicy(s.repo, projectId)) === null) return "rules-unreadable";
    return undefined;
  }

  /**
   * The "not before" instant of a schedule (ISO), the core's waits counted (the first 2 minutes after the library was
   * opened or the project unlocked, its own last start); undefined while the scheduler is stopped, for a paused schedule,
   * or for a locked project. The project is required (Ruling R834): a schedule carries none, and the wait after its
   * unlock and its lock need it; a call without it answers nothing.
   */
  nextDueAt(sch: ProfileSchedule, projectId: string): string | undefined {
    const core = this.core;
    const s = this.stateOf?.session;
    if (!core || sch.paused || typeof projectId !== "string" || !s || this.lockedNow(s, projectId)) return undefined;
    const due = core.dueAt(itemOf(projectId, sch));
    return Number.isFinite(due) ? new Date(due).toISOString() : undefined;
  }

  /** Whether a check of the schedule is going now. */
  running(projectId: string, scheduleId: string): boolean {
    for (const g of this.going) if (g.projectId === projectId && g.scheduleId === scheduleId) return true;
    return false;
  }

  private startGuard(state: ServiceState, s: Session, projectId: string, scheduleId: string, access = scheduleAccess(state, s, projectId)): () => ApiError | undefined {
    const core = this.core;
    const revision = this.edits.get(projectId)?.get(scheduleId);
    return () => {
      const denied = access();
      if (denied) return denied;
      if (s.lib.mode !== "read-write" || state.startsHeld || state.shuttingDown || this.core !== core) return checkHeld("read-only");
      if (revision !== this.edits.get(projectId)?.get(scheduleId) || state.downloads.heldIn(projectId)) return checkHeld("busy");
      return undefined;
    };
  }

  /**
   * "Check now": the same steps outside a pass, with trigger "now"; counted for the core's own count once attempted.
   * A locked project answers 423 before anything; a hold answers 409 CHECK_HELD with the hold as its reason, and
   * nothing is written; a refusal or failure at the door is recorded and then answered as the door answered it.
   */
  async checkNow(state: ServiceState, s: Session, projectId: string, scheduleId: string): Promise<{ runId: string }> {
    const access = scheduleAccess(state, s, projectId);
    const denied = access();
    if (denied) throw denied;
    const core = this.core;
    const guard = this.startGuard(state, s, projectId, scheduleId, access);
    const sch = (await this.deps.listSchedules(s.repo, projectId)).find((x) => x.id === scheduleId);
    if (!sch) throw new NotFoundError("Scheduled check", scheduleId);
    const hold = await this.hold(state, s, projectId);
    if (hold) throw checkHeld(hold);
    const started = await this.begin(state, s, projectId, sch, "now", guard);
    if ("held" in started) throw started.held;
    if (core === this.core && !access()) core?.noteAttempt(itemOf(projectId, sch));
    if ("refused" in started) throw started.refused;
    void started.ended;
    return { runId: started.runId };
  }

  // ---- inside ----

  /** The service state the scheduler was last started with (for the queries Task 4's routes make; no project's data). */
  private stateOf: ServiceState | undefined;

  private note(state: ServiceState, note: string): void {
    state.opts.log.info({ note: kindNote(note, ["profile checks:", "due core:"]) }, "profile checks");
  }

  private goingIn(projectId: string): boolean {
    for (const g of this.going) if (g.projectId === projectId) return true;
    return false;
  }

  private lockedNow(s: Session, projectId: string): boolean {
    try {
      return !s.repo.isUnlocked(projectId) || s.repo.lockPending(projectId);
    } catch {
      return true; // not a project of this library: nothing is said of it
    }
  }

  /** The open library's schedules, project by project; a locked project is never read, one locked meanwhile left out. */
  private async items(state: ServiceState, s: Session): Promise<CheckItem[]> {
    if (state.session !== s || s.closing.signal.aborted) return [];
    const out: CheckItem[] = [];
    for (const { id } of s.repo.listProjects()) {
      if (this.lockedNow(s, id)) continue;
      let list: ProfileSchedule[];
      try {
        list = await this.deps.listSchedules(s.repo, id);
      } catch (err) {
        if (err instanceof ProjectLockedError || this.lockedNow(s, id)) continue;
        // Unreadable (R829: strict, refused as a whole) or newer: nothing of it runs; said once until it reads again.
        if (!this.unreadable.has(id)) {
          this.unreadable.add(id);
          this.note(state, NOTE_FILE);
        }
        continue;
      }
      if (state.session !== s) return [];
      // Locked while it was read: nothing of it is handed on.
      if (this.lockedNow(s, id)) continue;
      this.unreadable.delete(id);
      for (const sch of list) out.push(itemOf(id, sch));
    }
    return out;
  }

  private async obstacle(state: ServiceState, s: Session, item: CheckItem): Promise<DueObstacle | undefined> {
    // One unattended start at a time in the library: nothing while any check is going, whichever core started it.
    if (this.going.size > 0) return { kind: "busy" };
    if (this.lockedNow(s, item.group)) return { kind: "held", why: "locked" };
    const hold = await this.hold(state, s, item.group);
    if (!hold) return undefined;
    return hold === "busy" ? { kind: "busy" } : { kind: "held", why: hold };
  }

  /** A due check, in a pass: settles when it has ended (or was held, refused, failed, or its project locked). */
  private async runDue(state: ServiceState, s: Session, core: DueCore<CheckItem>, item: CheckItem): Promise<DueRunEnd> {
    if (this.core !== core || state.session !== s || this.lockedNow(s, item.group)) return { attempted: false };
    const started = await this.begin(state, s, item.group, item.sch, "scheduled", this.startGuard(state, s, item.group, item.sch.id));
    if ("held" in started) return { attempted: false };
    if ("refused" in started) return { attempted: true };
    return started.ended;
  }

  /**
   * Asks the door, records, and follows the run to its end. Answers: held (nothing written); refused or failed at the door
   * (recorded, an attempt; the door's error kept for Check now); or started, with the promise of its end.
   */
  private async begin(
    state: ServiceState,
    s: Session,
    projectId: string,
    sch: ProfileSchedule,
    trigger: "scheduled" | "now",
    guard: () => ApiError | undefined,
  ): Promise<{ held: ApiError } | { refused: unknown } | { runId: string; ended: Promise<DueRunEnd> }> {
    const blocked = guard();
    if (blocked) return { held: blocked };
    if (trigger === "scheduled" ? this.going.size > 0 : this.goingIn(projectId)) return { held: checkHeld("busy") };
    const lifetime = new AbortController();
    /** The session open when the end was told: a run continued after a library move ends in the moved library's. */
    let endedIn: Session | undefined;
    /** Where the end is recorded: the moved library, for a run continued after a move (Ruling R837 (3)); else `s`. */
    const endsInto = () => (endedIn !== undefined && endedIn !== s && endedIn.lib.id === s.lib.id ? endedIn : s);
    /** The attempt, a write under way from the door's last check (see `beforeStart`) until it is written or not made. */
    let attemptDone = () => {};
    let told!: (end: RunEnd | "forgotten") => void;
    const told$ = new Promise<RunEnd | "forgotten">((r) => (told = r));
    const g: Going = {
      projectId,
      scheduleId: sch.id,
      preflight: true,
      runId: undefined,
      forget: () => {
        lifetime.abort();
        this.going.delete(g);
        told("forgotten");
      },
    };
    // Counted as going before anything is awaited: a second check cannot pass beside it.
    this.going.add(g);
    // Settled once on each way out, after the guard is freed and the outcome written: the run never started (the catch
    // below, after its refused outcome), or its end handled.
    let settle!: () => void;
    const settled = new Promise<void>((r) => (settle = r));
    const done = () => {
      this.going.delete(g);
      settle();
    };
    const at = () => state.opts.now().toISOString();
    let runId: string;
    try {
      const run = await this.deps.startProfileRun(state, s, projectId, sch.url, scheduledRunOptions(s, projectId, sch), {
        startedBy: "schedule",
        beforeStart: () => {
          const held = guard();
          if (held) throw held;
          if (lifetime.signal.aborted || (trigger === "scheduled" && this.going.size > 1)) throw checkHeld("busy");
          g.preflight = false;
          // The run starts in this same step: its attempt is a write under way from now, so that a library move's wait
          // never falls between the run's start and the attempt's write (FR-942).
          this.underWay(new Promise<void>((r) => (attemptDone = r)), s);
        },
        onEnd: (end) => {
          endedIn = state.session;
          told(end);
          // From its end on, recording it is the service's background work (CI #545): no core follows it after a move,
          // and none follows a Check now. A move of the library it is recorded in waits for it before its copy (FR-942).
          state.track(settled, "recording a scheduled check's end");
          this.underWay(settled, endsInto());
        },
      });
      runId = run.runId;
    } catch (err) {
      // The guard is freed first; `settled` only after the refused outcome is written (or an early return), so a
      // tracked end covers that write too. A library move waits for it before its copy (FR-942): added before the guard
      // is asked, in the same step, so that either the move waits for the write or the write is not begun. No run
      // started (or its start failed after the door's last check): no attempt is written.
      this.underWay(settled, s);
      attemptDone();
      this.going.delete(g);
      try {
        // A preflight can fail after a lock, close or edit too. The obsolete failure is never recorded.
        const stale = g.preflight && guard();
        if (stale) return { held: stale };
        if (err instanceof ApiError && err.code === "CHECK_HELD") return { held: err };
        const v = verdictOf(err);
        if (v.held || lifetime.signal.aborted) return { held: err instanceof ApiError && err.status === 423 ? err : checkHeld("busy") };
        await this.saveOutcome(state, s, projectId, sch.id, { ...v.outcome, at: at() }, { trigger });
        return { refused: err };
      } finally {
        settle();
      }
    }
    g.runId = runId;
    const ended = (async (): Promise<DueRunEnd> => {
      try {
        // Right after the start: the attempt counts even if the app quits during the run. Until it is written, it is the
        // service's background work (state.idle() waits for it), and a library move waits for it before its copy (FR-942).
        let kept: "kept" | "gone" | false = false;
        try {
          if (!lifetime.signal.aborted) {
            const attempt = this.record(state, s, projectId, () => this.deps.recordScheduleAttempt(s.repo, projectId, sch.id, { trigger, runId }));
            state.track(attempt, "recording a scheduled check's attempt");
            this.underWay(attempt, s);
            kept = await attempt;
          }
        } finally {
          attemptDone();
        }
        const end = await told$;
        if (end === "forgotten" || lifetime.signal.aborted || end.cut) return { attempted: true, endedByLock: true };
        // A schedule removed before its attempt could be recorded: nothing else is written.
        if (kept === "gone") return { attempted: true };
        // Left interrupted (a continuation after a move that did not begin again): it waits for "Resume downloads", as
        // after a quit, and nothing is recorded (the project's checks are held run-waiting meanwhile).
        if (end.state === "interrupted") return { attempted: true };
        // Continued after a library move (Ruling R837 (3)): recorded in the same library, now open where it was moved.
        const rs = endsInto();
        const o = outcomeOfEnd(end);
        const outcome = (o.kind === "paused" || o.kind === "stopped" || o.kind === "completed" ? { ...o, at: at(), runId } : { ...o, at: at() }) as ScheduledCheckOutcome;
        const sourceId = end.report?.profileSourceId;
        if (outcome.kind === "completed" && sourceId && state.session === rs && !rs.closing.signal.aborted && !this.lockedNow(rs, projectId)) {
          // Only the flags leave the snapshot reader. The numeric result still stands if a source was removed or unreadable.
          const stop = AbortSignal.any([lifetime.signal, rs.closing.signal]);
          const flags = await Promise.race([
            this.deps.profileFieldsChanged(rs.repo, projectId, sourceId, stop).catch(() => undefined),
            aborted(stop, g).then(() => undefined),
          ]);
          if (stop.aborted || state.session !== rs) return { attempted: true, endedByLock: true };
          if (flags && Object.keys(flags).length) outcome.profile = flags;
        }
        await this.saveOutcome(state, rs, projectId, sch.id, outcome);
        return { attempted: true };
      } finally {
        done();
      }
    })();
    return { runId, ended };
  }

  private async saveOutcome(state: ServiceState, s: Session, id: string, scheduleId: string, outcome: ScheduledCheckOutcome, attempt?: { trigger: "scheduled" | "now" }, onlyForRun?: string): Promise<void> {
    const saved = await this.record(state, s, id, () => this.deps.recordScheduleOutcome(s.repo, id, scheduleId, outcome, attempt, onlyForRun));
    if (saved === "kept" && state.session === s && !s.closing.signal.aborted) state.publishState();
  }

  /**
   * One record: nothing once the project is locked or the library closed. A refusal by the rules (they became unreadable)
   * is swallowed with a fixed note; a schedule removed meanwhile and a lock are swallowed silently ("gone" for the first).
   * Nothing either once a library move has waited for the checks' writes, while it is under way (FR-942): it is copying
   * the library. Refused with a note; none is known to begin then (see the header).
   */
  private async record(state: ServiceState, s: Session, projectId: string, write: () => Promise<unknown>): Promise<"kept" | "gone" | false> {
    if (state.session !== s || s.closing.signal.aborted || this.lockedNow(s, projectId)) return false;
    if (this.writesClosed && state.moving) {
      this.note(state, NOTE_RECORD);
      return false;
    }
    try {
      await write();
      return "kept";
    } catch (err) {
      if (err instanceof NotFoundError) return "gone";
      if (err instanceof ProjectLockedError || this.lockedNow(s, projectId)) return false;
      this.note(state, err instanceof PolicyDeniedError ? NOTE_RULES : NOTE_RECORD);
      return false;
    }
  }
}
