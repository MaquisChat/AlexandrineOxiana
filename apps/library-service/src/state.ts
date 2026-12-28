/**
 * What the service holds while it runs: the one open library (its repo, key ring, index, the one
 * shared lookup HttpClient, Bulk Import, viewing-proxy and OCR queues, watched folders, running
 * batches), the media worker, the event bus and the daily backup scheduler (R96 carry-overs).
 * Everything that changes the library goes through `@ao/library`.
 */
import { access, readFile, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join as joinPath, relative, resolve as resolvePath, sep as pathSep } from "node:path";
import { userInfo } from "node:os";
import { isDeepStrictEqual } from "node:util";
import {
  HttpClient,
  IndexHandle,
  KeyRing,
  LibraryClosedError,
  WorkerUnavailableError,
  backupFailure,
  backupIfDue,
  backupsAwaitingRemoval,
  PROVIDER_HOSTS,
  dueLookUps,
  keptNotBefore,
  lookUpAgain,
  type LookUpAgainResult,
  oldCopiesAwaitingDeletion,
  oldCopiesBehindWarning,
  resumeDestruction,
  createBulkImport,
  errorName,
  withStoredAddress,
  createIndexSink,
  disposeOcrQueue,
  disposePageText,
  disposeProxyQueue,
  ocrQueueFor,
  openRepo,
  projectWarnings,
  proxyQueueFor,
  resumeZoteroWebImport,
  scrubPaths,
  startMediaWorker,
  startWatchedFolders,
  usedBySeveralComputers,
  WatchedFoldersUnreadableError,
  type BackupFailure,
  type PendingRemoval,
  type BatchHandle,
  type BulkImport,
  type ListedReviewEntry,
  type Deps,
  type FolderWatch,
  type BatchResult,
  type WatchDeps,
  type WatchStatus,
  type Library,
  type Repo,
  type SourceWait,
  type ToolsUpdate,
  type WorkerClient,
  type JobProcessLauncher,
  type WorkerEndpoint,
  type WorkerToolsClient,
  type CaptureOptions,
  JobInterruptedError,
  CaptureQueueRegistry,
  createLinkCapture,
  forgetLastOpenLibrary,
  lastOpenLibrary,
  listBackups,
  listLibraries,
  getMeta,
  indexIsPartial,
  openIndexChecked,
  openLibrary,
  rebuildIndexIfNeeded,
  rememberLastOpenLibrary,
  type RebuildResult,
  createFindRunner,
  DEFAULT_SEARCH_SETTINGS,
  type FindRunner,
  type IndexDb,
  // Task F12: "Search sources" — the settings file, the keys by host, the e-mail by host.
  getSecret,
  readSearchSettings,
  searchContactEmail,
  type SearchSettings,
  type SearchSettingsRead,
  writeQueueTurn,
  finishMoveAt,
  isClosed,
  MOVE_JOURNAL,
  MOVED_MARKER,
  MoveNotAllowedError,
  MoveFinishRefusedError,
  WATCH_REASONS,
} from "@ao/library";
import type { BackgroundProgressEvent, CaptureQueueProgressEvent, CaptureStartedBy, DestructionOldCopiesPending, DestructionOldCopiesState, DestructionOldCopy, DeviceNotice, FindProgressEvent, IncompleteRollback, SourceWaitView } from "@ao/shared";
import { DESTRUCTION_OLD_COPIES_PENDING_WARNING, SCHEDULED_CHECK_FAILED_WARNING, WEB_PAGE_BASIS_BORROWED_WARNING, oldCopiesPendingText } from "@ao/shared";
import { AppSettingUnreadableError, forgetLibraryScans, forgetSensitiveIfLocked, privateFolders, readDeviceNotices } from "@ao/library";
import { watchLibraryFolder, type LibraryFolderWatch } from "@ao/library";
import type { LibraryFolderView } from "@ao/shared";
import { LIBRARY_PROBE_EVERY_MS, markOffline, type FolderAnswer, type FolderWatchClock } from "@ao/library";
import { GONE_KEYS_KEPT_MINUTES, LIBRARY_FOLDER_GONE_TEXT, OPEN_SUPERSEDED_TEXT } from "@ao/shared";

import { ApiError, errorLogFields, eventError, kindNote } from "./errors.js";

/** The watched folders' own warnings (`WATCH_REASONS`, and the set-aside choices' sentence of `watch-choices.ts`). */
const WATCH_WARNINGS = [WATCH_REASONS.settingsUnreadable, "This computer's choices for its watched folders were damaged"];
const privateProjectWarning = (kind: string) => kind === SCHEDULED_CHECK_FAILED_WARNING || kind === WEB_PAGE_BASIS_BORROWED_WARNING;
import { heldBy, lookupHeldUntil } from "./look-up-holds.js";
import { EventBus } from "./events.js";
import { MediaTickets } from "./media.js";
import { ZoteroSyncHolder } from "./routes/zotero-sync.js";
import { ProfileChecks } from "./profile-checks.js";
import { readFindScreen } from "./find-screen.js";
import { Transcriptions } from "./transcriptions.js";
import { PageCaptures } from "./page-captures.js";
import { DownloadRunner, type DownloadSeams } from "./downloads.js";
import { KeepAwake } from "./keep-awake.js";
import { SpeedMeter, TranscriptionListRunner } from "./transcription-list.js";

/** A running media worker, shared by every library the service opens. */
export interface ServiceWorker {
  /** A client bound to `repo` (jobs recorded in its index). */
  clientFor(repo: Repo, index?: IndexHandle): WorkerClient;
  versions(): Promise<Record<string, string | null>>;
  updateTools(): Promise<ToolsUpdate>;
  /** The optional tools (Task 48a): absent in a worker that cannot install them. */
  tools?: WorkerToolsClient;
  stop(): Promise<void>;
}

export interface WorkerProvider {
  start(): Promise<ServiceWorker>;
}

/**
 * The worker client of an open library. It is given the index handle itself, not its current
 * connection, so that job rows reach the live database after a rebuild swaps it.
 */
export function workerClientFor(Client: typeof WorkerClient, worker: WorkerEndpoint, repo: Repo, index?: IndexHandle, jobProcess?: JobProcessLauncher): WorkerClient {
  return new Client({ repo, worker, pollMs: 200, ...(index ? { index } : {}), ...(jobProcess ? { jobProcess } : {}) });
}

/**
 * FR-828 point 4 (stage 3): how long the lock route waits, at most, for the project's work to stop: the engine's
 * LOCK_CANCEL_BOUND_MS (not exported by `@ao/library`; a test pins that the two are equal).
 */
export const LOCK_SETTLE_BOUND_MS = 2_000;

/** The default worker: `AO_WORKER_BIN`, or the venv made by `pnpm setup:py`. */
export const defaultWorkerProvider = (onLog?: (line: string) => void): WorkerProvider => ({
  async start() {
    const mw = await startMediaWorker(onLog ? { onLog } : {});
    const { WorkerClient, defaultJobProcessLauncher } = await import("@ao/library");
    // FR-828 point 4: each transcription runs in a process of its own, which the engine kills (never the HTTP path).
    const jobProcess = defaultJobProcessLauncher(onLog ? { onLog } : {});
    return {
      clientFor: (repo, index) => workerClientFor(WorkerClient, mw.handle, repo, index, jobProcess),
      versions: () => mw.versions(),
      updateTools: () => mw.updateTools(),
      tools: mw.tools,
      stop: () => mw.stop(),
    };
  },
});

/** The session warning when this computer's watched folders could not be read at open (Rm4). */
export const WATCHED_FOLDERS_UNREADABLE = "watched-folders-unreadable";

/**
 * FR-755 (R578): the session warnings of an opening that met this computer's own unfinished move at the library's new
 * place: finished there, or not finished yet, by the plain cause (the page says each in words; the detail is never shown).
 */
export const MOVE_FINISHED_AT_OPENING = "move-finished-at-opening";
export type MoveNotFinishedKind = "move-not-finished-disk-full" | "move-not-finished-not-writable" | "move-not-finished-in-use" | "move-not-finished";

/**
 * What an opening tells once (a session warning). `count` and `place` are for the screen only (R583 M5: how many files no
 * longer match, and the old copy's place, which the researcher chose): never logged or recorded.
 */
export interface OpeningNote {
  kind: string;
  detail: string;
  count?: number;
  place?: string;
  /** The project the note is about (a change recorded late by an opening that was not the session's). Absent: the library as a whole. */
  projectId?: string;
}

/** The note of a failed finishing: its kind by the plain cause, with what its words need. */
function notFinishedNote(err: unknown, detail: string): OpeningNote {
  if (err instanceof MoveFinishRefusedError && err.kind === "files-differ") {
    return { kind: err.detail.oldWhole ? "move-not-finished-files-differ" : "move-not-finished-files-differ-old-unconfirmed", detail, count: err.detail.count ?? 0, place: err.detail.oldRoot ?? "" };
  }
  // R583 M4: what the app cannot finish, or not now, each in its own words.
  if (err instanceof MoveFinishRefusedError && err.kind === "old-copy-unreachable") return { kind: "move-not-finished-old-copy-unreachable", detail, place: err.detail.oldRoot ?? "" };
  if (err instanceof MoveFinishRefusedError && err.kind === "journal-damaged") return { kind: "move-cannot-finish-journal-damaged", detail };
  if (err instanceof MoveFinishRefusedError && err.kind === "source-changed") return { kind: "move-cannot-finish-source-changed", detail };
  // R590 N3: a mark the move recorded in its old copy was removed by hand.
  if (err instanceof MoveFinishRefusedError && err.kind === "mark-missing") return { kind: "move-cannot-finish-mark-missing", detail };
  if (err instanceof MoveNotAllowedError && err.code === "newer-format") return { kind: "move-not-finished-newer-format", detail };
  return { kind: notFinishedKind(err), detail };
}

/** The plain cause of a failed finishing, as the kind of its session warning. */
function notFinishedKind(err: unknown): MoveNotFinishedKind {
  const code = (err as { code?: unknown } | null)?.code;
  if (code === "ENOSPC" || code === "EDQUOT") return "move-not-finished-disk-full";
  if (code === "EACCES" || code === "EPERM" || code === "EROFS" || (err instanceof MoveNotAllowedError && err.code === "read-only")) return "move-not-finished-not-writable";
  if (err instanceof MoveNotAllowedError && (err.code === "old-copy-in-use" || err.code === "in-use")) return "move-not-finished-in-use";
  return "move-not-finished";
}
const exists = (p: string) => access(p).then(() => true, () => false);

/** FR-962. Pending exports keep their original signal even if a failed move
 * allows fresh requests. Shutdown's request grace precedes session removal. */
export function bibliographiesFor(s: Session) {
  return s.bibliographies ??= { connected: 0, acceptedMoves: 0, writes: new AbortController() };
}

export interface Session {
  lib: Library;
  repo: Repo;
  ring: KeyRing;
  /** Absent for a read-only library (nothing may write its index). */
  index: IndexHandle | undefined;
  /** The one lookup client of this library (R96: shared by attach, Bulk Import and watched folders). */
  http: HttpClient;
  /**
   * FR-749 (R546 2, 3): aborted the moment a close of this library begins (the close route, the close inside opening
   * or creating another library, the service's stop). An attach or a watched folder's bringing-in not yet in its store
   * turn is then cancelled; with it the lookup client is stopped (`beginClosing`).
   */
  closing: AbortController;
  /** FR-969. Count browser saves through settlement, independently of their
   * connections. Session removal ends their write scope after shutdown grace. */
  browserSaves: { pending: number; stop: AbortController };
  bibliographies?: { connected: number; acceptedMoves: number; writes: AbortController };
  bulk: BulkImport | undefined;
  watches: Map<string, FolderWatch[]>;
  /** Batches started (or resumed) by this service, by id. */
  batches: Map<string, { projectId: string; handle: BatchHandle }>;
  /**
   * FR-783 (R735 5): the stops of the drops that carry an `attachId`, by `${projectId}:${attachId}`, while each attach
   * runs (removed when it answers, whatever its outcome). `POST /projects/:id/attach/stop` aborts one.
   */
  attaches: Map<string, AbortController>;
  /** Old library folders awaiting deletion after a move, by confirm token. */
  moveTokens: Map<string, string>;
  workerClient: WorkerClient | undefined;
  unsubscribe: Array<() => void>;
  /** The index is being rebuilt, could not be rebuilt, or cannot be written (read-only); absent when it is ready (D8). */
  indexStatus?: IndexStatus;
  /** The rebuild running now (stopped when the library closes or moves). */
  indexRebuild?: { ac: AbortController; done: Promise<unknown> };
  /**
   * FR-898: a rebuild that waits until the work has stopped (`followUpIndexLater`). `writes`: the index writes begun when
   * the wait began. FR-1202: also the next try of such a rebuild that failed before it changed anything.
   */
  indexFollowUp?: { timer: ReturnType<typeof setTimeout>; writes: number };
  /** While on, index writes record no change stamps: from the open until the staleness check has run (M6). */
  stampHold: { on: boolean };
  /**
   * Warnings for this session only, shown with the library's integrity warnings (Task 68 fix round 2,
   * Rm4): e.g. this computer's watched folders could not be read at open, so none run now.
   */
  sessionWarnings?: OpeningNote[];
  /** FR-720: the start of the watches that did not start at open, under way after the list could be read again. */
  watchRestart?: Promise<void>;
  /** R508 M3: each project's start of its watches under way (the opening's or a restart's): one per project at a time. */
  watchStarting: Map<string, Promise<void>>;
  /** Find and acquire's runner (Task F5): one per open read-write library, made at `activate`; see "Find and acquire" below. */
  find?: FindRunner;
  /** The index errors already seen when the index was last known good (Task F5): a new one means it cannot be trusted. */
  findIndexErrors?: number;
  /**
   * Decision 31 (c), R600 I1: the services' holds carried over this opening (from the times kept on the entries), set on
   * `http` before anything of this session asks them. Never rejects.
   */
  holdsCarried?: Promise<void>;
  /**
   * R1176 (changes R99 I7): several computers use the library, and SETTLE_MS have not passed since it was opened: their
   * newest changes may still be on their way, so no automatic backup is made (`runScheduledBackups`) and nothing is looked up again.
   */
  settling?: boolean;
}

/** R1176: how long the first automatic backup and "Look up again" wait after an opening (see `Session.settling`). */
const SETTLE_MS = 10 * 60_000;
/** R1176: a project whose last backup is older than this is backed up at once all the same. */
const BACKUP_OVERDUE_MS = 3 * 86_400_000;

/**
 * The state of the open library's index, as `index` in GET /libraries, the open's answer,
 * `library.state` and the source list (D8): absent when it is ready.
 */
export type IndexStatus =
  /**
   * `partial`: the index was missing or unreadable and no rebuild has completed since, so it holds
   * only what was written meanwhile: the list is not the library's content (C1); the interface shows
   * "being rebuilt" (or the failure) in its place, never a short list.
   */
  | { state: "rebuilding"; done: number; total: number; partial?: true }
  /** `message`: plain language, paths scrubbed. */
  | { state: "failed"; message: string; partial?: true }
  /** A read-only library: nothing may write its index, so sources are listed from the files. */
  | { state: "unavailable"; reason: string };

export interface StateOptions {
  deps: Deps;
  worker: WorkerProvider | null;
  autoStartWorker: boolean;
  now: () => Date;
  /** How often the backup scheduler checks for due backups (default 1 hour). */
  backupCheckMs: number;
  /** How often the automatic "Look up again" pass runs while a library is open (default LOOK_UP_AGAIN_CHECK_MS). */
  lookUpAgainCheckMs?: number;
  log: { info(o: object, msg?: string): void; warn(o: object, msg?: string): void };
  watchStabilityMs?: number;
  /** How long an import may take to reach a safe point when paused (default SUSPEND_TIMEOUT_MS). */
  suspendTimeoutMs?: number;
  /** Opens a library (test seam; default the library's openLibrary). */
  openLibrary?: typeof openLibrary;
  /** How long a close waits for registered work before abandoning what can be (test seam; default CLOSE_GRACE_MS). */
  closeGraceMs?: number;
  /** Rebuilds the index when needed (test seam; default the library's rebuildIndexIfNeeded). */
  rebuildIndexIfNeeded?: typeof rebuildIndexIfNeeded;
  /** Test seam (honoured only when NODE_ENV is exactly "test", R47): the first quiet time before an index follow-up (default INDEX_QUIET_MS). */
  indexQuietMs?: number;
  /** Test seam (a fake clock): starts the timer of GET /libraries' wait at start; returns its cancel. */
  startupTimer?: (fire: () => void, ms: number) => () => void;
  /** Test seam: the tick of the automatic Zotero sync's scheduler (Task Z10; default 60,000 ms). Not an environment variable. */
  zoteroTickMs?: number;
  /** Test seam: the tick of the scheduled profile checks' core (stage 1, T3; default 60,000 ms). Not an environment variable. */
  profileCheckTickMs?: number;
  /** Test seams (honoured only when NODE_ENV is exactly "test", R47): the download runs' sleep and free-space reading. */
  downloads?: DownloadSeams;
  /** Test seam (honoured only when NODE_ENV is exactly "test", R47): keeping the Mac awake's platform, spawn and pid. */
  keepAwake?: ConstructorParameters<typeof KeepAwake>[0];
  /** Test seam (honoured only when NODE_ENV is exactly "test", R47): the transcription list's retry timer; returns its cancel. */
  transcriptionListTimer?: (fire: () => void, ms: number) => () => void;
  /** Test seam (honoured only when NODE_ENV is exactly "test", R47): starts the probe of a library's own folder (FR-786). */
  watchLibraryFolder?: typeof watchLibraryFolder;
  /** Test seams (honoured only when NODE_ENV is exactly "test", R47): the library's folder gone (FR-795, R796). */
  folderGone?: FolderGoneSeams;
}

/**
 * FR-795 (R796): the test seams of a library's folder gone, each honoured only when NODE_ENV is exactly "test" (R47).
 * `readLibraryJson`: the read of `library.json` when the folder answers again (default `readFile`); `readTimer`: the
 * bound on that read (FOLDER_BACK_READ_MS; returns its cancel).
 */
export interface FolderGoneSeams {
  readLibraryJson?: (path: string) => Promise<string>;
  readTimer?: (fire: () => void, ms: number) => () => void;
  /** R796 ruling 13: GONE_KEYS_KEPT_MINUTES overridden (0: locked at once, as R759's ruling 4; Infinity: never). */
  keysKeptMinutes?: number;
  /**
   * R796 ruling 13: the interval the time the keys are kept is checked on (default: an unref'd timer, every 5 s), and
   * R801 ruling 30: its monotonic clock (`now`, ms; default `performance.now()`).
   */
  keysClock?: Pick<FolderWatchClock, "setInterval" | "clearInterval" | "now">;
  /** R796 ruling 17: told the reopen's carried key buffers when it takes them, so that a test can see them zeroed. */
  onKeysCarried?: (keys: readonly Uint8Array[]) => void;
}

/** FR-795 (R796 ruling 20, T6 Minor 2): how long the read of `library.json` may take when the folder answers again. */
export const FOLDER_BACK_READ_MS = 10_000;
/**
 * R801 (ruling 30, keys review M5): the kept keys' time is up when the wall clock reads MORE than this earlier than at
 * the going. Time synchronisation corrects a clock backward by milliseconds; with no tolerance such a step would lock
 * every kept key and lose what a person was typing. A clock set back further still locks at the next tick.
 */
export const KEYS_WALL_CLOCK_BACK_TOLERANCE_MS = 5_000;

/** An entry's key for the look-ups under way. */
const lookUpKey = (projectId: string, entryId: string) => JSON.stringify([projectId, entryId]);

/**
 * Decision 31 (c), R566 (3): the automatic "Look up again" pass takes at most this many entries, one after another; the
 * next pass (the timer's, an unlock's, the next opening's) takes the rest.
 */
export const LOOK_UP_AGAIN_PASS_MAX = 20;
/** Decision 31 (c): the automatic pass's quiet timer while a library is open (ten minutes). */
export const LOOK_UP_AGAIN_CHECK_MS = 10 * 60_000;

/** How long GET /libraries waits, once, for the reopen at start (D5, I1). */
export const STARTUP_WAIT_MS = 30_000;

/**
 * A finished move whose old copy may still be deleted: its single-use token, for 15 minutes (R99),
 * or until the old copy is deleted; with the move's own warnings (scrubbed), so that a screen that
 * lost the move's stream shows them too (R379, I2).
 */
export interface PendingMove {
  oldRoot: string;
  newRoot: string;
  confirmToken: string;
  expiresAt: string;
  warnings: string[];
}
export const MOVE_TOKEN_TTL_MS = 15 * 60_000;
/**
 * The last move that stopped with an error, for the screen that lost its connection to it (R379):
 * kept for MOVE_TOKEN_TTL_MS or until a later move finishes or fails (a refused request without an
 * attempt of its own never erases it, R399 c). `attempt` is the screen's own id for the request, so
 * an earlier failure is never taken for this one; the message is scrubbed.
 */
export interface FailedMove {
  newRoot: string;
  attempt: string | null;
  error: { code: string; message: string; reason?: string };
  expiresAt: string;
}
/** How long a running batch may take to reach a safe point when it is paused for shutdown or a move. */
export const SUSPEND_TIMEOUT_MS = 60_000;
/** How long the move dialog's plan waits for the change being written as it is taken (FR-947). */
const PLAN_TURN_MS = 2_000;

/** Lets registered background work stop between its items (R106). */
export interface WorkControl {
  stopping: boolean;
  /**
   * Set by work that can be abandoned part-way (Task 62, N-5): a close or shutdown calls it for
   * what is still running when its grace period ends; the work stops at once, writes nothing more
   * and leaves its job pending, to run again at the next open.
   */
  interrupt?: () => void;
  /** A rerun of pending jobs (`worker-resume`) whose job in hand is a transcription (R466 I1): a move stops it as it stops one. */
  transcribing?: boolean;
  /**
   * Told when `stopping` is set by a move's drain (whole channels, R680): work that sleeps for long (a download
   * run's gap or a two-hour wait) wakes at once instead of being found only at its next check.
   */
  onStopping?: () => void;
}

/** A transcription running now, whatever started it: one asked for here, or a rerun of a pending one (R466 I1). */
const isTranscribing = (w: { kind: string; ctl: WorkControl }): boolean => w.kind === "transcription" || (w.kind === "worker-resume" && w.ctl.transcribing === true);

/** FR-898: how long no index write may have begun before the service rebuilds a marked index again; doubled for each follow-up in a row that was disturbed too. */
export const INDEX_QUIET_MS = 30_000;
/** The longest such quiet time. */
const INDEX_QUIET_MAX_MS = 15 * 60_000;
/** FR-1202: how many follow-ups that failed before they changed anything are tried again, in one chain of follow-ups. */
const INDEX_FOLLOW_UP_RETRIES = 2;

/** How long a close waits for registered work before abandoning what can be (default; Task 62). */
export const CLOSE_GRACE_MS = 30_000;
/**
 * F12 (R297 b, R298 g): the longest any request waits for the password store's first answer about OpenAlex's key
 * (one read, shared by every caller, counted from when it started). Past it the request goes without the key.
 */
export const SEARCH_KEY_WAIT_MS = 1_500;
/** A password store that failed (or a read that never answered) is not asked again for this long. */
const SEARCH_STORE_RETRY_MS = 60_000;
/** Work a close or shutdown asks to stop between its items, and abandons after the grace period (N-5). */
const STOPPED_AT_CLOSE: ReadonlySet<string> = new Set(["worker-resume", "transcription"]);

export interface BackupRun {
  projectId: string;
  ok: boolean;
  backedUp: boolean;
  error?: string;
}

/** The person at this computer, as the audit log names them. */
export const actor = (): string => {
  try {
    return userInfo().username;
  } catch {
    return "researcher";
  }
};

/**
 * FR-786 / FR-795: an opened library's folder probe. `repo` once its repository is open; `goneRun` the "gone" answers in a
 * row; `gone` once the folder is found gone (what its going did); `reading` while a "there" answer's `library.json` is
 * read; `stopping` the stop of the session's work the going began.
 */
interface LibraryFolderEntry {
  watch: LibraryFolderWatch;
  repo?: Repo;
  goneRun: number;
  gone?: { otherLibrary?: true; projectsKept?: true; projectsLocked?: true; downloadsStopped?: true };
  reading?: boolean;
  stopping?: Promise<void>;
  /** R796 (ruling 13): the projects whose keys are kept in the session's ring while the folder is gone (memory only). */
  kept?: Set<string>;
  /** R796 (ruling 13): cancels the one timer that wipes the kept keys when the time runs out. */
  keysTimer?: () => void;
  /** R801 (ruling 30): whether the ONE time limit counted from the going has run out (it outlives a reopen's start). */
  keysUp?: () => boolean;
}

/** FR-795 (T6): the reopen of a library whose folder is back, while it runs (`ServiceState.goneReopen`). */
interface GoneReopen {
  superseded: boolean;
  /** What the going did, still said until the adoption (a different library is no longer at the place). */
  gone: NonNullable<LibraryFolderEntry["gone"]>;
  /** The open state as it was when the reopen began: what a stream opened meanwhile is told. */
  state: Record<string, unknown>;
  /** The reopen's quiet close, once begun: a close that supersedes the reopen waits for it. */
  closing?: Promise<void>;
  done?: Promise<void>;
  /**
   * R796 (rulings 16, 17): the keys kept while the folder was gone, copied from the old session's ring when the reopen
   * began, by project; memory only. Each is zeroed once used, and all of them in the reopen's `finally`.
   */
  carried: Map<string, { keyId: string; key: Buffer }>;
  /** The new repository, once the adoption hands the keys over (a lock asked meanwhile locks there). */
  repo?: Repo;
  /** The projects unlocked by their carried key in the new repository. */
  unlocked: Set<string>;
  /** The projects a lock was asked for during the reopen: their keys are not handed over. */
  lockAsked: Set<string>;
  /** R801 (ruling 30): cancels the going's time limit, which covers the carried copies until the hand-over. */
  keysTimer?: () => void;
}

export class ServiceState {
  session: Session | undefined;
  readonly events = new EventBus();
  /** Media tickets (R135): memory only; all end when the library closes or moves, or the service stops. */
  readonly media = new MediaTickets(() => this.opts.now().getTime());
  /** Transcriptions as jobs (Task 62): live state over the projects' job journals. */
  readonly transcriptions = new Transcriptions(this);
  /** Zotero account sync (Task Z8): the one run in progress, its abort and the back-off; stopped (with its record) before batches are suspended at a close or move. */
  readonly zoteroSync = new ZoteroSyncHolder();
  /** Scheduled profile checks (stage 1, T3): started and stopped beside the Zotero scheduler; a lock forgets the project. */
  readonly profileChecks = new ProfileChecks();
  readonly pageCaptures = new PageCaptures(this);
  private downloadRunner: DownloadRunner | undefined;
  /** The download runs this service holds (whole channels, R668, R669). */
  get downloads(): DownloadRunner {
    if (!this.downloadRunner) {
      const runner = new DownloadRunner(this);
      // A run with transcribe puts each stored video on the transcription list: its loop is started (Task 7).
      runner.onQueuedForTranscription = (projectId) => {
        const s = this.session;
        if (s) this.transcriptionList.kick(s, projectId);
      };
      this.downloadRunner = runner;
    }
    return this.downloadRunner;
  }
  /** Told after every `background.progress` event (Task 7 keeps the Mac awake from here). */
  readonly onBackground: Array<() => void> = [];
  private listRunner: TranscriptionListRunner | undefined;
  /** The projects' transcription lists, one loop per project (whole channels, Task 7). */
  get transcriptionList(): TranscriptionListRunner {
    return (this.listRunner ??= new TranscriptionListRunner(this));
  }
  /** Transcription speed measured on this Mac, per speech model (memory only). */
  readonly speedMeter = new SpeedMeter();
  private awake: KeepAwake | undefined;
  /** `caffeinate` while downloads or transcriptions run (macOS only). */
  get keepAwake(): KeepAwake {
    return (this.awake ??= new KeepAwake({ log: this.opts.log, ...(this.opts.keepAwake ?? {}) }));
  }
  /** The researcher's setting "Keep this Mac awake while downloads or transcriptions run" (default on; background.json). */
  private keepAwakeSetting = true;
  /** Sets the keep-awake setting (as read or saved) and follows it at once. */
  setKeepAwakeSetting(on: boolean): void {
    this.keepAwakeSetting = on;
    this.updateKeepAwake();
  }
  /** Keeps the Mac awake exactly while the setting is on and a list of any project is active. */
  updateKeepAwake(): void {
    const wanted = !this.shuttingDown && this.session !== undefined && this.keepAwakeSetting && (this.downloads.active() || this.transcriptionList.active());
    this.keepAwake.update(wanted);
  }

  /**
   * Publishes a `background.progress` event, only while the project is unlocked: nothing of a locked project's
   * work goes out (R30, R50).
   */
  publishBackground(projectId: string, payload: Omit<BackgroundProgressEvent, "projectId">): void {
    const s = this.session;
    if (!s) return;
    try {
      if (!s.repo.isUnlocked(projectId)) return;
    } catch {
      return; // not a project of this library
    }
    this.events.publish("background.progress", { projectId, ...payload } satisfies BackgroundProgressEvent);
    for (const fn of [...this.onBackground]) {
      try {
        fn();
      } catch {
        // one listener's failure never stops the others
      }
    }
  }
  private worker: ServiceWorker | undefined;
  private workerStarting: Promise<ServiceWorker> | undefined;
  private readonly tasks = new Set<Promise<unknown>>();
  private backupTimer: ReturnType<typeof setInterval> | undefined;
  /** R1176: runs what waited, SETTLE_MS after the opening (see `Session.settling`). */
  private settleTimer: ReturnType<typeof setTimeout> | undefined;
  /** Decision 31 (c): the automatic "Look up again" pass's timer (started in `activate`, stopped at close and quiesce). */
  private lookUpTimer: ReturnType<typeof setInterval> | undefined;
  /** The pass running now (one at a time), and whether another was asked for while it ran (an unlock, the timer). */
  private lookUpPass: Promise<void> | undefined;
  /** R600 m6: the projects unlocked while a pass ran: the next pass takes only their entries. */
  private readonly lookUpPassFor = new Set<string>();
  /** Look-ups take turns: the automatic pass's entries and the researcher's act, one at a time per service. */
  private lookUpTurn: Promise<unknown> = Promise.resolve();
  /** The entry (project and id) whose look-up runs in its turn now (R592: a press for it answers "under way"). */
  private readonly lookUpRunning = new Set<string>();
  /** R600 m1: the entries a researcher's press is waiting for, or running, its turn for. */
  private readonly lookUpPressed = new Set<string>();
  /** Roots of libraries seen this run: paths inside them are shown library-relative in errors. */
  readonly roots = new Set<string>();
  readonly tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  private move: PendingMove | undefined;
  private moveFailure: FailedMove | undefined;
  /** A library move is running: every change is refused (503 MOVE_IN_PROGRESS) (R102 N2). */
  moving = false;
  /**
   * R513 M1: the running move is still waiting for changes in flight or taking its plan, and has stopped nothing yet:
   * background work starts as at any other time (the stop that follows an accepted plan stops whatever runs then), so
   * that a move refused at its plan has skipped nothing — a media worker that became ready meanwhile resumes its pending
   * work at once, as it would without a move. From the plan's acceptance to the move's end no background work starts
   * (R102 N2, R106 C1).
   */
  planningMove = false;
  /** Background work waits for the move (see planningMove). */
  get startsHeld(): boolean {
    return this.moving && !this.planningMove;
  }
  /**
   * Move requests asked for (marked in the move route's own onRequest hook) and not yet ended or
   * refused: move/status says `running` from the earliest point of the request (R399 b).
   */
  movesAsked = 0;
  /** Shutdown has started: no library may be opened or adopted any more (R101 M7). */
  shuttingDown = false;

  /** Opens a library folder (honours the shutdown gate before and after the lock is taken). */
  async openLibrary(root: string, stillWanted?: () => boolean): Promise<Library> {
    if (this.shuttingDown) throw new ApiError(503, "UNAVAILABLE", "The library service is shutting down.");
    const note = await this.finishUnfinishedMove(root);
    const open = this.opts.openLibrary ?? openLibrary;
    const lib = await open(root, this.deps, { onLockLost: () => this.publishState(), ...(stillWanted ? { stillWanted } : {}) });
    if (note) this.noteOpening(lib, note);
    return lib;
  }

  /** What an opening of a library found to tell once, by the handle it opened (taken up by `adopt`). */
  private readonly openingNotes = new WeakMap<Library, OpeningNote>();
  /** The finishing of an unfinished move under way, by folder: a second opening of the same folder waits for it. */
  private readonly finishing = new Map<string, Promise<OpeningNote | undefined>>();
  /**
   * Moves finished here and not yet said: by library id, the folder finished (its real path: another copy of the library
   * elsewhere has the same id) and what was recorded late there since. In memory only; used up by the adoption that says it.
   */
  private readonly finishedUnsaid = new Map<string, { folder: string; late: OpeningNote[] }>();

  /** What a folder is, whatever path or link leads to it. */
  realFolder(root: string): Promise<string> {
    return realpath(root).catch(() => resolvePath(root));
  }

  /**
   * What an opening of `folder` (its real path) that may yet be dropped recorded late: kept only while a move finished
   * there waits to be said, once for each project.
   */
  recordedLate(libraryId: string, folder: string, warnings: ReadonlyArray<{ projectId: string; kind: string; detail: string }>): void {
    const unsaid = this.finishedUnsaid.get(libraryId);
    if (unsaid?.folder !== folder) return;
    const waiting = unsaid.late;
    for (const w of warnings) {
      if (w.kind === "audit-recorded-late" && !waiting.some((n) => n.projectId === w.projectId)) waiting.push({ projectId: w.projectId, kind: w.kind, detail: w.detail });
    }
  }

  /** `note` is shown with the library opened as `lib`, for that session only (FR-755). */
  noteOpening(lib: Library, note: OpeningNote): void {
    this.openingNotes.set(lib, note);
  }

  /**
   * FR-755 (R578): before a folder is opened (the open route, reconnect, the reopening at start), finishes this computer's
   * own move into it whose switch did not finish (the engine's finishMoveAt: only at the place its record names, once the
   * old copy is marked; otherwise it writes nothing). A move finished here is remembered (`finishedUnsaid`) and told by
   * the next adoption of that folder for writing, whichever opening that is. The note returned says that the move is not finished yet and
   * why (or, when the library's id cannot be read, that it is finished); nothing when there was no such move. Never
   * throws: a failed finishing leaves the folder to open read-only as before. Two openings of one folder at once share one
   * finishing; the second gets no note.
   */
  async finishUnfinishedMove(root: string): Promise<OpeningNote | undefined> {
    // By what the folder is (R583 M1): an opening through a link and one by the real path share the finishing.
    const key = await this.realFolder(root);
    const running = this.finishing.get(key);
    if (running) {
      await running;
      return undefined;
    }
    const run = (async () => {
      if (!(await exists(joinPath(key, MOVE_JOURNAL))) || (await exists(joinPath(key, MOVED_MARKER)))) return undefined;
      try {
        const done = await finishMoveAt(key, this.deps, { tz: this.tz, actor: actor() });
        if (!done) return undefined;
        this.opts.log.info({}, "an unfinished move was finished at the library's new place");
        const id = await readFile(joinPath(key, "library.json"), "utf8").then((x) => (JSON.parse(x) as { libraryId?: unknown }).libraryId).catch(() => undefined);
        if (typeof id !== "string") return { kind: MOVE_FINISHED_AT_OPENING, detail: "" };
        this.finishedUnsaid.set(id, { folder: key, late: [] });
        return undefined; // said by the next adoption of this folder for writing (`adopt`), whichever opening that is
      } catch (err) {
        this.opts.log.warn(errorLogFields(err), "an unfinished move could not be finished at the library's new place");
        // FR-793: the note's detail is the sentence a route would answer for this failure, never its raw text (the
        // warning's kind is its code); the screen says each kind in its own words.
        return notFinishedNote(err, eventError(err, this.roots).message);
      }
    })();
    this.finishing.set(key, run);
    try {
      return await run;
    } finally {
      this.finishing.delete(key);
    }
  }

  // ---- the work registry (R106 C1) -----------------------------------------------------

  private workSeq = 0;
  /** Background work running now: capture queues, profile captures, recheck jobs, retries, worker resumption, backups. */
  private readonly work = new Map<number, { kind: string; ctl: WorkControl; done: Promise<void> }>();
  /** Work stopped part-way for a move (or shutdown): continued only on its own library (by root, R108). */
  private stoppedWork: Array<{ root: string | undefined; cont: (s: Session) => void }> = [];
  /** Mutating requests in progress (set by the server; the move waits for them, R106 I1). */
  inFlightMutating: () => number = () => 0;
  /** After a move whose new copy could not be opened: what to resume once it is (R106). */
  private pendingResume: { root: string; batches: Array<{ projectId: string; batchId: string }> } | undefined;

  /**
   * Runs background work in the registry. `fn` checks `ctl.stopping` between its items; when it
   * stops early it returns how to continue (given the library open then), which runs after the
   * move. Work that cannot stop part-way simply finishes (it is drained).
   */
  /** Runs `fn` in the work registry; the promise settles (never rejects) when it has ended. */
  startWork(kind: string, fn: (ctl: WorkControl) => Promise<((s: Session) => void) | void>): Promise<void> {
    const id = ++this.workSeq;
    const ctl: WorkControl = { stopping: false };
    const root = this.session?.lib.root;
    const done = fn(ctl)
      .then(
        (cont) => {
          if (cont) this.stoppedWork.push({ root, cont });
        },
        (err: unknown) => this.opts.log.warn({ ...errorLogFields(err), work: kind }, "work failed"),
      )
      .finally(() => {
        this.work.delete(id);
        // R778 M4 (FR-701 i): work outside any request whose change's own undo failed: the main screen is told at its end.
        this.publishIfWarningsChangedQuietly();
      });
    this.work.set(id, { kind, ctl, done });
    this.track(done, kind);
    return done;
  }

  /** Background work running now, by kind (diagnostics, tests). */
  workKinds(): string[] {
    return [...this.work.values()].map((w) => w.kind);
  }

  /** How many continuations of work stopped for a move are kept, waiting for their library (diagnostics, tests). */
  stoppedWorkCount(): number {
    return this.stoppedWork.length;
  }

  /** Asks every registered item (those `which` selects) to stop between items and waits for all to end; false if one did not in time. */
  async drainWork(timeoutMs: number, which: (w: { kind: string; ctl: WorkControl }) => boolean = () => true): Promise<boolean> {
    const items = [...this.work.values()].filter(which);
    for (const w of items) w.ctl.stopping = true;
    for (const w of items) w.ctl.onStopping?.();
    const all = Promise.allSettled(items.map((w) => w.done)).then(() => true);
    const ok = (await withTimeout(all, timeoutMs).catch(() => undefined)) === true;
    if (!ok) for (const w of items) w.ctl.stopping = false; // rolled back: the rest carries on
    return ok;
  }

  /**
   * After a move refused before anything was copied (FR-385): the transcriptions its quiesce stopped
   * stay pending in their journals; once they have ended here, they run again in the library still
   * open (not awaited by the refusal).
   */
  resumeStoppedTranscriptions(s: Session): void {
    const stopped = [...this.work.values()].filter(isTranscribing).map((w) => w.done);
    this.track(
      Promise.allSettled(stopped).then(() => {
        if (this.session === s && !this.startsHeld) this.resumeWorkerJobs(s);
      }),
      "resuming transcriptions after a refused move",
    );
  }

  /** Continues the work stopped for a move, when it belongs to the library open now (R108); the rest waits for its own. */
  restartStoppedWork(): void {
    const s = this.session;
    if (!s) return;
    const mine = this.stoppedWork.filter((w) => w.root === s.lib.root);
    this.stoppedWork = this.stoppedWork.filter((w) => w.root !== s.lib.root);
    for (const { cont } of mine) {
      try {
        cont(s);
      } catch (err) {
        this.opts.log.warn(errorLogFields(err), "resuming stopped work failed");
      }
    }
  }

  /**
   * After a move from `fromRoot` to `root`: the work stopped for it now belongs to `root`, and what
   * was paused resumes when the library there is opened (now, or after a failed open).
   */
  resumeWhenOpened(root: string, batches: Array<{ projectId: string; batchId: string }>, fromRoot?: string): void {
    if (fromRoot !== undefined) for (const w of this.stoppedWork) if (w.root === fromRoot) w.root = root;
    this.pendingResume = { root, batches };
  }

  // ---- capture queues ----

  /** `lib`: the library the queue's current run belongs to (it changes when a move carries the queue on, 41a N4). */
  private readonly captures = new Map<string, { projectId: string; done: number; total: number; finished: boolean; lib?: object }>();
  /** Every capture queue and profile run this service started, readable again (Task 63; bounded: queues.ts). */
  private captureRegistry: CaptureQueueRegistry | undefined;
  get captureQueues(): CaptureQueueRegistry {
    return (this.captureRegistry ??= new CaptureQueueRegistry({ now: () => this.opts.now().getTime() }));
  }

  /** Queues and profile runs ended from outside whose run has not returned yet (queue id → project and why; no address). */
  private readonly endedCaptures = new Map<string, { projectId: string; why: "lock" | "close" }>();
  /** The abort signal of each running capture: aborted when it is ended, so its worker job is asked to stop (N5). */
  private readonly captureAborts = new Map<string, AbortController>();

  /** The signal a running capture passes to its downloads (one per queue or profile run). */
  captureSignal(queueId: string): AbortSignal {
    let c = this.captureAborts.get(queueId);
    if (!c) this.captureAborts.set(queueId, (c = new AbortController()));
    return c.signal;
  }
  /** Profile runs running now (queue id → project id). */
  private readonly profileRuns = new Map<string, string>();

  /**
   * Ends every running capture of `projectId` at once, as a fact (Task 63 fix round 2, I3): at its
   * lock, and for an encrypted project when its library closes or moves (R30, R50). Each running
   * queue or profile run is marked ended here, and its end is published here, once. From then on it
   * stores, records and publishes nothing, whatever the project's state is later. Its download in
   * flight is asked to stop (its signal is aborted: the worker client sends the worker's cancel, N5),
   * and whatever comes back is discarded. It keeps its
   * extension slot and holds the project's new captures off (409 CAPTURE_STOPPING) until its run has
   * really returned. The readable records of the project's queues are forgotten at once; the ended
   * queues keep only their progress counters (no address) until they return.
   */
  endCaptures(projectId: string, why: "lock" | "close"): void {
    const error = why === "lock" ? "ProjectLockedError: the project was locked, so the capture stopped" : "LibraryClosedError: the library was closed or moved, so the capture stopped";
    const end = (queueId: string) => {
      if (this.endedCaptures.has(queueId)) return; // ended already (a second lock)
      this.endedCaptures.set(queueId, { projectId, why });
      this.captureAborts.get(queueId)?.abort();
      this.events.publish("capture.progress", { queueId, projectId, finished: true, error } satisfies CaptureQueueProgressEvent);
    };
    let cut = 0;
    for (const [id, q] of this.captures) {
      if (q.projectId !== projectId) continue;
      if (q.finished) this.captures.delete(id);
      else {
        // The links not captured (the one in flight too: what it brings back is discarded), counted
        // from the queue's counters before it is ended; no address is read (R464 b).
        if (why === "lock" && !this.endedCaptures.has(id)) cut += Math.max(0, q.total - q.done);
        end(id);
      }
    }
    if (cut > 0) this.cutByLock.set(projectId, (this.cutByLock.get(projectId) ?? 0) + cut);
    for (const [id, pid] of this.profileRuns) if (pid === projectId) end(id);
    this.captureQueues.forgetProject(projectId);
  }

  /**
   * How many links a lock cut from each project's capture queues before they were captured (FR-370,
   * FR-371; R464 b): a COUNT only, never an address (an encrypted project's addresses leave memory at
   * its lock: R30, R50, R435), in memory only, until the desktop app's "Got it" or the service ends.
   * Told with the project's queues, which a locked project does not answer (423).
   */
  private readonly cutByLock = new Map<string, number>();

  /** The links a lock cut from `projectId`'s queues and not yet acknowledged, if any. */
  capturesCutByLock(projectId: string): number | undefined {
    return this.cutByLock.get(projectId);
  }

  /** The desktop app's "Got it": the count is forgotten. */
  acknowledgeCapturesCutByLock(projectId: string): void {
    this.cutByLock.delete(projectId);
  }

  /** Whether the queue or profile run was ended from outside (it then stores, records and publishes nothing). */
  captureEnded(queueId: string): boolean {
    return this.endedCaptures.has(queueId);
  }

  /** Why an ended capture of `projectId` is still finishing its current download (a lock, or a close or move), if one is. */
  captureStopping(projectId: string): "lock" | "close" | undefined {
    for (const e of this.endedCaptures.values()) if (e.projectId === projectId) return e.why;
    return undefined;
  }

  /** A profile run starts (its end is `profileRunEnded`). */
  profileRunStarted(queueId: string, projectId: string): void {
    this.profileRuns.set(queueId, projectId);
  }

  /** A profile run has returned: true when it had been ended from outside (then nothing of it is published). */
  profileRunEnded(queueId: string): boolean {
    this.profileRuns.delete(queueId);
    this.captureAborts.delete(queueId);
    return this.endedCaptures.delete(queueId);
  }

  /** The progress of a capture queue (also after a move). */
  captureQueue(queueId: string): { projectId: string; done: number; total: number; finished: boolean; lib?: object } | undefined {
    return this.captures.get(queueId);
  }

  /**
   * Captures `urls` one at a time in the registry: progress as `capture.progress`; a move stops it
   * between links and it continues with the rest on the moved library (R106 C1). With `after`, the
   * queue waits for that (another queue) to end before its first link (R116). The promise settles
   * when this run of the queue has ended. The queue is recorded (readable again) at once, before
   * anything is awaited. With `libraryId` (FR-1198: the library the links were accepted in), a queue
   * that finds another library open when its work begins ends as a failed queue and captures nothing;
   * a continuation after a move hands none over and is not checked.
   */
  startCaptureQueue(
    queueId: string,
    projectId: string,
    urls: string[],
    opts: CaptureOptions,
    at: { offset?: number; total?: number; after?: Promise<unknown>; startedBy?: CaptureStartedBy; libraryId?: string } = {},
  ): Promise<void> {
    // A queue ended while it was stopped for a move (an encrypted project's queue at the close): it
    // is not continued, and only now gives its extension slot back.
    if (this.endedCaptures.delete(queueId)) {
      this.captures.delete(queueId);
      this.captureAborts.delete(queueId);
      return Promise.resolve();
    }
    const offset = at.offset ?? 0;
    const total = at.total ?? urls.length;
    // Bounded as the readable queues are: a finished queue they have forgotten is forgotten here too.
    for (const [id, q] of this.captures) if (q.finished && !this.captureQueues.has(id)) this.captures.delete(id);
    const info = this.captures.get(queueId) ?? { projectId, done: offset, total, finished: false };
    if (this.session) info.lib = this.session.lib;
    this.captures.set(queueId, info);
    this.captureQueues.startLinks(queueId, projectId, urls, at.startedBy ?? "desktop");
    // Every way out but a continuation after a move marks the queue finished (41a I3): an unfinished
    // queue keeps an extension's links slot taken.
    const fail = (err: unknown) => {
      info.finished = true;
      this.captureAborts.delete(queueId);
      this.captureQueues.finish(queueId, { error: err });
      this.events.publish("capture.progress", { queueId, projectId, finished: true, error: errorName(err) } satisfies CaptureQueueProgressEvent);
    };
    return this.startWork("capture", async (ctl) => {
      await at.after?.catch(() => {});
      let outcomes: Awaited<ReturnType<ReturnType<typeof createLinkCapture>["captureUrls"]>>;
      // Ended from outside (a lock, a close): decided then, whatever the project's state is later (I3).
      const ended = () => this.endedCaptures.has(queueId);
      /** The run has returned: an ended queue only now frees its slot and its project's new captures. */
      const release = () => {
        this.endedCaptures.delete(queueId);
        this.captures.delete(queueId);
        this.captureAborts.delete(queueId);
      };
      try {
        const s = this.requireSession();
        // FR-1198: the library open now is not the one these links were accepted in (ids, so a moved library counts as itself).
        if (at.libraryId !== undefined && s.lib.id !== at.libraryId) throw new LibraryClosedError();
        const worker = await this.workerClient();
        const capture = createLinkCapture({ repo: s.repo, worker, index: s.index });
        outcomes = await capture.captureUrls(
          projectId,
          urls,
          opts,
          (done, _t, outcome) => {
            if (ended()) return;
            info.done = offset + done;
            info.finished = info.done === total;
            this.captureQueues.progress(queueId, info.done, total, outcome);
            if (info.finished) this.captureQueues.finish(queueId, {});
            this.events.publish("capture.progress", { queueId, projectId, done: info.done, total, outcome: withStoredAddress(outcome), finished: info.finished } satisfies CaptureQueueProgressEvent);
          },
          { shouldStop: () => ctl.stopping, cancelled: ended, signal: this.captureSignal(queueId) },
        );
      } catch (err) {
        if (ended()) release();
        else fail(err);
        return;
      }
      if (ended()) {
        release();
        return;
      }
      if (outcomes.length < urls.length) {
        const rest = urls.slice(outcomes.length);
        const next = offset + outcomes.length;
        return () => void this.startCaptureQueue(queueId, projectId, rest, opts, { offset: next, total });
      }
      info.finished = true;
      this.captureAborts.delete(queueId);
      this.captureQueues.finish(queueId, {});
      return;
    });
  }

  /** 503 MOVE_IN_PROGRESS while a library move runs. */
  assertNotMoving(): void {
    if (this.moving) throw new ApiError(503, "MOVE_IN_PROGRESS", "The library is being moved. Try again when the move has finished.");
  }

  constructor(readonly opts: StateOptions) {
    this.onBackground.push(() => this.updateKeepAwake());
  }

  get deps(): Deps {
    return this.opts.deps;
  }

  /** The current library's shared lookup client. */
  get http(): HttpClient | undefined {
    return this.session?.http;
  }

  // ---- background work ----------------------------------------------------------------

  /** Runs `p` in the background; failures are logged (scrubbed), never thrown. */
  track<T>(p: Promise<T>, what = "background work"): void {
    const t = p.catch((err: unknown) => {
      this.opts.log.warn({ ...errorLogFields(err), work: what }, "background work failed");
    });
    this.tasks.add(t);
    void t.finally(() => this.tasks.delete(t));
  }

  /** Waits until no background work is running (tests, shutdown). */
  async idle(): Promise<void> {
    for (let i = 0; i < 100; i++) {
      const s = this.session;
      if (this.tasks.size === 0) {
        if (!s) return;
        await proxyQueueFor(s.repo).idle();
        await ocrQueueFor(s.repo).idle();
        if (this.tasks.size === 0) return;
      }
      await Promise.allSettled([...this.tasks]);
    }
  }

  describe(err: unknown): string {
    return scrubPaths(err instanceof Error ? `${err.name}: ${err.message}` : String(err), this.roots);
  }

  // ---- the open library --------------------------------------------------------------

  requireSession(): Session {
    const s = this.session;
    // FR-795 (T6): during the reopen of a library whose folder is back, from its quiet close to its adoption: S6.
    if (!s && this.goneReopen) throw new ApiError(503, "LIBRARY_OFFLINE", LIBRARY_FOLDER_GONE_TEXT, "offline");
    if (!s) throw new ApiError(503, "LIBRARY_OFFLINE", "No library is open.");
    // R573 Minor 2: once a move has closed the old copy (its library and its index), until the service has switched to
    // the new place, a read is refused as every change is, rather than meeting the closed index.
    if (this.moving && (isClosed(s.lib) || s.index?.isOpen === false)) this.assertNotMoving();
    if (s.lib.mode === "read-only" && s.lib.readOnlyReason === "offline") throw new ApiError(503, "LIBRARY_OFFLINE", LIBRARY_FOLDER_GONE_TEXT, "offline"); // FR-795: S6
    return s;
  }

  /** The session, refusing a read-only library with 409 READ_ONLY (reason: why it is read-only). */
  requireWritable(): Session & { index: IndexHandle; bulk: BulkImport } {
    this.assertNotMoving();
    const s = this.requireSession();
    if (s.lib.mode === "read-only" || !s.index || !s.bulk) {
      throw new ApiError(409, "READ_ONLY", "This library is open read-only, so nothing can be changed.", s.lib.readOnlyReason ?? "read-only");
    }
    return s as Session & { index: IndexHandle; bulk: BulkImport };
  }

  /**
   * Makes `lib` the open library (closing any other first) and remembers it for the next start
   * (D5). A read-write library's index is checked: missing or unreadable, it is rebuilt from the
   * files in the background, as is a stale one (D8); `newLibrary` skips that (nothing to index).
   */
  async adopt(lib: Library, opts: { newLibrary?: boolean; stillWanted?: () => boolean; unlockCarried?: (repo: Repo) => Promise<void> } = {}): Promise<Session> {
    const unwanted = async (): Promise<never> => {
      // The reopen at start was superseded (I1): released at once, never replacing the open library.
      await lib.close().catch(() => {});
      this.stopLibraryFolderWatch(lib);
      throw new Error("superseded");
    };
    if (opts.stillWanted && !opts.stillWanted()) return unwanted();
    if (this.shuttingDown) {
      // Opened while the service was stopping: released at once, never adopted (R101 M7).
      await lib.close().catch(() => {});
      throw new ApiError(503, "UNAVAILABLE", "The library service is shutting down.");
    }
    if (this.session && this.session.lib !== lib) await this.closeLibrary();
    this.roots.add(lib.root);
    // FR-786: the library's own folder is probed from here until its close has returned (or this adoption fails).
    this.startLibraryFolderWatch(lib);
    const ring = new KeyRing();
    let index: IndexHandle | undefined;
    let repo: Repo;
    let needsRebuild = false;
    let partial = false;
    // Held until the staleness check has run (a new library has nothing to check).
    const stampHold = { on: !opts.newLibrary };
    try {
      if (lib.mode === "read-write") {
        const checked = await openIndexChecked(lib.root, this.opts.now, opts.newLibrary ? { newLibrary: true } : {});
        index = checked.handle;
        needsRebuild = checked.needsRebuild !== undefined;
        partial = checked.partial;
        // The index's own fixed sentence (R775: any other text is not logged).
        for (const w of checked.warnings) this.opts.log.warn({ warning: kindNote(w, ["library.sqlite could not be opened"]) }, "index");
      }
      repo = await openRepo(lib, ring, {
        actor: actor(),
        tz: this.tz,
        // The service's clock (Task 49): the destruction retry's back-off and the audit log use the same time.
        clock: this.opts.now,
        ...(index ? { index: createIndexSink(index, { root: lib.root, keyRing: ring }, { holdStamps: () => stampHold.on }) } : {}),
        // FR-990: the export stands and the person reads its one sentence; the cause is kept here, by its kind alone.
        // Each call names its action by a literal: the log's guard takes no value by the name "action".
        onExportUnrecorded: (action, error): void => {
          switch (action) {
            case "export.bibliography":
              this.opts.log.warn({ ...errorLogFields(error), action: "export.bibliography" }, "an export's finished entry could not be written");
              break;
            case "export.refman":
              this.opts.log.warn({ ...errorLogFields(error), action: "export.refman" }, "an export's finished entry could not be written");
              break;
            case "export.project":
              this.opts.log.warn({ ...errorLogFields(error), action: "export.project" }, "an export's finished entry could not be written");
              break;
          }
        },
      });
    } catch (err) {
      index?.close();
      await lib.close().catch(() => {});
      this.stopLibraryFolderWatch(lib);
      throw err;
    }
    const folderWatch = this.libraryFolderWatches.get(lib);
    if (folderWatch) folderWatch.repo = repo;
    const s: Session = {
      lib,
      repo,
      ring,
      index,
      // F12 (R290 a, e): OpenAlex's key and Crossref's e-mail by the request's host, from "Search sources".
      http: new HttpClient({
        libraryRoot: lib.root,
        keyFor: (h) => this.searchKeyForHost(h),
        keyReady: (h) => this.searchKeyReady(h),
        contactEmailFor: (h) => this.searchEmailForHost(h),
      }),
      closing: new AbortController(),
      browserSaves: { pending: 0, stop: new AbortController() },
      bulk: undefined,
      watches: new Map(),
      watchStarting: new Map(),
      batches: new Map(),
      attaches: new Map(),
      moveTokens: new Map(),
      workerClient: undefined,
      unsubscribe: [],
      stampHold,
    };
    if (!index) s.indexStatus = { state: "unavailable", reason: lib.readOnlyReason ?? "read-only" };
    // Never shown as an empty library while the index is rebuilt (D8).
    else if (needsRebuild) s.indexStatus = { state: "rebuilding", done: 0, total: 0, ...(partial ? { partial: true as const } : {}) };
    // Asked before the last look at `stillWanted`: nothing may wait between that look and the session.
    const folder = await this.realFolder(lib.root);
    // R796 (ruling 26): the keys carried over the reopen of a library whose folder was gone are handed over BEFORE the
    // library is said open, so that the first state, and every answer from then on, find those projects unlocked.
    if (opts.unlockCarried) await opts.unlockCarried(repo);
    if (opts.stillWanted && !opts.stillWanted()) {
      this.recordedLate(lib.id, folder, repo.integrityWarnings);
      index?.close();
      ring.clear(); // a key handed over to a library no longer wanted goes with it
      return unwanted();
    }
    const note = this.openingNotes.get(lib);
    if (note) {
      this.openingNotes.delete(lib);
      s.sessionWarnings = [...(s.sessionWarnings ?? []), note];
    }
    // Not for a read-only library: an opening being dropped can still be recording at that moment.
    const unsaid = lib.mode === "read-write" ? this.finishedUnsaid.get(lib.id) : undefined;
    if (unsaid?.folder === folder) {
      this.finishedUnsaid.delete(lib.id);
      // Said once: what this session's own opening says of a project is not said again for it.
      const said = (n: OpeningNote) => repo.integrityWarnings.some((w) => w.kind === n.kind && w.projectId === n.projectId);
      s.sessionWarnings = [...(s.sessionWarnings ?? []), ...unsaid.late.filter((n) => !said(n)), { kind: MOVE_FINISHED_AT_OPENING, detail: "" }];
    }
    this.session?.browserSaves.stop.abort(new LibraryClosedError());
    this.session?.bibliographies?.writes.abort();
    this.session = s;
    this.notFound = undefined;
    // FR-786 (I1): from here only this library's folder speaks; a frame that said another's was silent is taken back.
    this.publishLibraryFolder();
    this.activate(s);
    await s.holdsCarried;
    if (index && !opts.newLibrary) this.startIndexRebuild(s, needsRebuild, { atOpen: true });
    await rememberLastOpenLibrary(lib.id, this.deps).catch((err: unknown) => this.opts.log.warn(errorLogFields(err), "remembering the open library"));
    return s;
  }

  // ---- the index (D8) --------------------------------------------------------------------

  /**
   * Rebuilds the open library's index when `force` is set or it no longer matches the files: the
   * state says `rebuilding` while it runs (progress as `job.progress` kind "index"), then ready, or
   * `failed` with a plain reason (also sent as `job.progress` with ok:false). Resolves with the
   * result (undefined when the index was current); rejects when it failed. One at a time: while one
   * runs, a second is refused (409).
   *
   * FR-898: a normal end is not always a repaired index: when changes came during every pass, the index stays marked.
   * That, and a rebuild a move stopped although the library then stays open, is made up for by a further rebuild once the
   * work has stopped (`followUpIndexLater`). This one's result does not wait for it. `followUp`: this is such a rebuild,
   * the one of that round.
   *
   * FR-1202: a failure is not tried again, but for a follow-up that failed before it replaced the index where nothing was
   * said: that one is tried again by the same wait, `INDEX_FOLLOW_UP_RETRIES` times at most in one chain of follow-ups.
   * `failed`: how many follow-ups of this chain failed so far in that way.
   */
  async rebuildIndex(s: Session, force: boolean, how: { atOpen?: boolean; followUp?: number; failed?: number } = {}): Promise<RebuildResult | undefined> {
    const index = s.index;
    if (!index || s.lib.mode !== "read-write") throw new ApiError(409, "READ_ONLY", "This library is open read-only, so its index cannot be rebuilt.", s.lib.readOnlyReason ?? "read-only");
    if (s.indexRebuild) throw new ApiError(409, "CONFLICT", "The library's index is already being rebuilt.");
    const ac = new AbortController();
    const rebuild = this.opts.rebuildIndexIfNeeded ?? rebuildIndexIfNeeded;
    const live = () => this.session === s && !ac.signal.aborted;
    const writes = index.writesBegun;
    const before = { status: s.indexStatus, db: index.isOpen ? index.db : undefined };
    // Whether the live index holds only part of the library (its mark says so until a rebuild completes).
    const partialOf = (): { partial?: true } => (index.isOpen && indexIsPartial(index.db) ? { partial: true } : {});
    const run = (async () => {
      try {
        const r = await rebuild(index, s.ring, s.lib, {
          force,
          signal: ac.signal,
          // Decided (and marked when stale): writes may record their stamps again (M6).
          onChecked: () => {
            s.stampHold.on = false;
          },
          onStart: () => {
            if (!live()) return;
            s.indexStatus = { state: "rebuilding", done: 0, total: 0, ...partialOf() };
            this.publishState();
          },
          onProgress: (done, total) => {
            if (!live()) return;
            s.indexStatus = { state: "rebuilding", done, total, ...partialOf() };
            this.events.publish("job.progress", { kind: "index", done, total });
          },
        });
        // Also when a move asked it to stop too late: it is complete, and the library may stay open.
        if (live() || this.mayFollowUpIndex(s)) {
          const wasShown = s.indexStatus !== undefined;
          s.indexStatus = undefined;
          if (r?.errors.length) this.opts.log.warn({ errors: r.errors.length }, "index rebuild: some folders could not be read");
          if (wasShown || r) this.publishState();
          s.findIndexErrors = this.findIndexErrorCount(s);
        }
        // `dirty` is not enumerable: read here, never from a copy. A follow-up that nothing disturbed is not repeated:
        // a mark that no rebuild can clear would have the whole library read again for ever. A follow-up hands its
        // chain's count of failures on; a rebuild that is none begins a new chain.
        const disturbed = r?.dirty === true || index.writesBegun !== writes;
        if (this.indexMarked(index) && how.followUp === undefined) this.followUpIndexLater(s, 0);
        else if (this.indexMarked(index) && disturbed) this.followUpIndexLater(s, how.followUp! + 1, false, how.failed ?? 0);
        else this.dropIndexFollowUp(s);
        return r;
      } catch (err) {
        // FR-898: nobody asked for a follow-up. One that fails before it replaced the index leaves it as it was, so where
        // nothing was said before it, nothing is said after it, and Find goes on. (A swap opens a new connection.)
        const untouched = how.followUp !== undefined && before.status === undefined && index.isOpen && index.db === before.db;
        const failed = how.failed ?? 0;
        // Stopped by a move (after a close or a stop of the session's work, none is waited for). A failure is not
        // retried, but that of an untouched follow-up (FR-1202): nothing rebuilds the index otherwise before the next
        // open, and nothing was said. The mark the failed run left stands; the bound keeps a cause that lasts from
        // having the whole library read again for ever.
        if (ac.signal.aborted) this.followUpIndexLater(s, how.followUp ?? 0, true, failed);
        else if (untouched && failed < INDEX_FOLLOW_UP_RETRIES) this.followUpIndexLater(s, how.followUp! + 1, false, failed + 1);
        else this.dropIndexFollowUp(s);
        // FR-833 (R868 4): the rebuild an open makes for the "destroyed-text" mark alone fails silently: that index is
        // complete and searchable as it is; the mark stays, so the next open tries again. So does a follow-up of it.
        const quiet = untouched || ((how.atOpen === true || how.followUp !== undefined) && index.isOpen && getMeta(index.db, "needsRebuild") === "destroyed-text");
        if (live() && quiet) {
          const wasShown = s.indexStatus !== undefined;
          s.indexStatus = undefined;
          this.opts.log.warn(errorLogFields(err), "index rebuild at open failed; tried again at the next open");
          if (wasShown) this.publishState();
        } else if (live()) {
          // FR-652: the route's sentence for a failure it knows (a full disk), never the error's own message;
          // scrubbed as every event's is (Minor 7).
          const known = eventError(err, this.roots);
          const message = `The library's search index could not be rebuilt.${known.code === "INTERNAL" ? "" : ` ${known.message}`} Your sources are safe in the library folder; try "Rebuild library from folder" again.`;
          s.indexStatus = { state: "failed", message, ...partialOf() };
          this.events.publish("job.progress", { kind: "index", ok: false, error: message });
          this.publishState();
        }
        throw err;
      } finally {
        if (s.indexRebuild?.ac === ac) s.indexRebuild = undefined;
      }
    })();
    s.indexRebuild = { ac, done: run.catch(() => {}) };
    return run;
  }

  /** `rebuildIndex` in the background (work registry); a failure is in the state, never thrown (nor, where it is said, tried again by itself). */
  startIndexRebuild(s: Session, force: boolean, how: { atOpen?: boolean } = {}): void {
    if (s.indexRebuild) {
      // One already runs: a forced one follows it.
      if (force) void this.startWork("index", async () => {
        await s.indexRebuild?.done;
        if (this.session === s && !s.indexRebuild) await this.rebuildIndex(s, true).catch(() => {});
      });
      return;
    }
    void this.startWork("index", async () => {
      await this.rebuildIndex(s, force, how).catch(() => {});
    });
  }

  /** Whether an index follow-up may wait and run: `s` is the open library, may be written and is not being closed. */
  private mayFollowUpIndex(s: Session): boolean {
    return this.session === s && !this.shuttingDown && !s.closing.signal.aborted && s.lib.mode === "read-write";
  }

  /** Whether the live index says that it needs rebuilding (never throws: it is asked from a timer). */
  private indexMarked(index: IndexHandle): boolean {
    try {
      return index.isOpen && getMeta(index.db, "needsRebuild") !== undefined;
    } catch {
      return false;
    }
  }

  /**
   * Whether the words the index holds can be taken for what the library holds: it is open, not being rebuilt (nor
   * checked after an open, nor left by a rebuild that failed), waits for no rebuild, and no unlocked project is being loaded into it.
   */
  indexSettled(s: Session): boolean {
    const index = s.index;
    if (this.session !== s || !index || !index.isOpen) return false;
    // A failed rebuild's index can hold only part of the library.
    if (s.stampHold.on || s.indexRebuild || s.indexStatus !== undefined) return false;
    if (s.indexFollowUp || this.indexMarked(index)) return false;
    return index.waitForLoaders() === undefined;
  }

  /**
   * FR-898: rebuilds the index of `s` once more when no index write has begun for a quiet time, counted anew whenever one
   * did. One wait per session; it is not registered work (nothing waits for it), only the rebuild itself is. `stopped`: a
   * move stopped the rebuild; it is then made up for whatever the mark says, since between two passes the mark is away.
   * A move keeps the wait: nothing starts while it holds the library, and a completed one closes this session.
   * `failed` (FR-1202): how many follow-ups of this chain failed before they changed anything; the rebuild is told, and
   * tries no more than `INDEX_FOLLOW_UP_RETRIES` of them again.
   */
  private followUpIndexLater(s: Session, round: number, stopped = false, failed = 0): void {
    this.dropIndexFollowUp(s);
    const index = s.index;
    if (!index || !this.mayFollowUpIndex(s)) return;
    const quiet = (process.env.NODE_ENV === "test" ? this.opts.indexQuietMs : undefined) ?? INDEX_QUIET_MS;
    const timer = setTimeout(() => {
      const f = s.indexFollowUp;
      if (f?.timer !== timer) return;
      s.indexFollowUp = undefined;
      if (!this.mayFollowUpIndex(s)) return;
      if (this.startsHeld || s.indexRebuild || !index.isOpen || index.writesActive || index.writesBegun !== f.writes) return this.followUpIndexLater(s, round, stopped, failed);
      if (!stopped && !this.indexMarked(index)) return;
      // Nothing is waited for between the look above and the start.
      void this.startWork("index", async () => {
        await this.rebuildIndex(s, true, { followUp: round, failed }).catch(() => {});
      });
    }, Math.min(quiet * 2 ** round, INDEX_QUIET_MAX_MS));
    timer.unref();
    s.indexFollowUp = { timer, writes: index.writesBegun };
  }

  private dropIndexFollowUp(s: Session): void {
    clearTimeout(s.indexFollowUp?.timer);
    s.indexFollowUp = undefined;
  }

  /** Stops a running rebuild between sources (the old index stays) and waits for it to end. */
  async stopIndexRebuild(s: Session): Promise<void> {
    const r = s.indexRebuild;
    if (!r) return;
    r.ac.abort();
    await r.done;
  }

  // ---- the library open when the service last ran (D5, I1) -------------------------------

  /** The remembered library could not be opened at start: named for the "Library not found" screen. */
  notFound: { libraryId: string; name: string } | undefined;
  /** The remembered library is still being opened (the attempt at start has not ended): named for the interface. */
  reopening: { libraryId: string; name: string } | undefined;
  /** Settles when the reopen at start has ended. */
  startup: Promise<void> = Promise.resolve();
  /** The one attempt at start; `superseded` once the researcher opens, creates or closes a library. */
  private reopenAttempt: { superseded: boolean } | undefined;
  /** GET /libraries' one wait for the attempt (shared by every request that comes during it). */
  private startupWait: Promise<void> | undefined;

  /**
   * At start: reopens the library open when the service last ran, at its last known place, as one
   * tracked attempt (I1). While it runs, `reopening` names it. A folder that is gone, unreadable or
   * holds another library leaves it closed and named in `notFound`. Once the attempt is superseded
   * (the researcher opened, created or closed a library: `supersedeReopen`) or the service is
   * stopping, its late result is dropped: what it opened is closed again and its lock released, and
   * it never replaces the library open now. Never throws.
   */
  reopenLast(): Promise<void> {
    const attempt = { superseded: false };
    this.reopenAttempt = attempt;
    this.startupWait = undefined; // a new attempt: GET /libraries may wait for it once
    const dropped = () => attempt.superseded || this.shuttingDown;
    this.startup = (async () => {
      try {
        const id = await lastOpenLibrary(this.deps);
        if (!id || this.session || dropped()) return;
        const entry = (await listLibraries(this.deps).catch(() => [])).find((e) => e.libraryId === id);
        if (!entry || dropped()) return; // not known any more: the chooser
        this.reopening = { libraryId: entry.libraryId, name: entry.name };
        const at = entry.lastKnownPaths[0];
        try {
          if (!at) throw new Error("no known location");
          const lib = await this.openLibrary(at, () => !dropped());
          if (dropped()) {
            await lib.close().catch(() => {});
            return;
          }
          if (lib.id !== id) {
            await lib.close().catch(() => {});
            throw new Error("another library is at the remembered place");
          }
          this.roots.add(lib.root);
          await this.adopt(lib, { stillWanted: () => !dropped() });
        } catch (err) {
          if (dropped()) return; // superseded meanwhile: nothing to report
          this.notFound = { libraryId: entry.libraryId, name: entry.name };
          this.opts.log.warn(errorLogFields(err), "the last open library could not be reopened");
        }
      } finally {
        if (this.reopenAttempt === attempt) {
          this.reopenAttempt = undefined;
          this.reopening = undefined;
        }
      }
    })().catch((err: unknown) => this.opts.log.warn(errorLogFields(err), "reopening the last library"));
    return this.startup;
  }

  /** FR-798: the open, create or reconnect of a library in hand; a later one supersedes it. */
  private openAttempt: AbortController | undefined;

  /**
   * FR-798 (R801 ruling 31): a later open, create or reconnect SUPERSEDES the one in hand, as the reopen at start is
   * superseded (`reopenLast`); it never waits behind it. The superseded one goes on until its open returns (a read stuck
   * in the operating system cannot be cancelled); what it opened is then closed in full and never becomes the session
   * (`check(lib)`, or `adopt`'s `stillWanted`: its lock file, its keys, its folder probe), and it is answered 409
   * OPEN_SUPERSEDED. A close does not supersede it (as before FR-798, an open in hand goes on).
   */
  async openSuperseding<T>(fn: (o: { stillWanted: () => boolean; check: (lib?: Library) => Promise<void>; signal: AbortSignal }) => Promise<T>): Promise<T> {
    this.openAttempt?.abort(new Error("superseded"));
    const attempt = new AbortController();
    this.openAttempt = attempt;
    const stillWanted = () => !attempt.signal.aborted;
    const check = async (lib?: Library) => {
      if (stillWanted()) return;
      await lib?.close().catch(() => {});
      throw new Error("superseded");
    };
    try {
      const r = await fn({ stillWanted, check, signal: attempt.signal });
      await check();
      return r;
    } catch (err) {
      if (!stillWanted()) throw new ApiError(409, "OPEN_SUPERSEDED", OPEN_SUPERSEDED_TEXT);
      throw err;
    } finally {
      if (this.openAttempt === attempt) this.openAttempt = undefined;
    }
  }

  /** The researcher chose (opened, created or closed a library): the reopen at start no longer applies (I1). */
  supersedeReopen(): void {
    if (!this.reopenAttempt) return;
    this.reopenAttempt.superseded = true;
    this.reopenAttempt = undefined;
    this.reopening = undefined;
  }

  /**
   * For GET /libraries: waits for the reopen at start, once and for at most STARTUP_WAIT_MS (a network
   * drive that does not answer). Requests during that wait share it; afterwards it resolves at once,
   * and the answer names the library still being opened (`reopening`).
   */
  waitForStartup(): Promise<void> {
    if (!this.startupWait) {
      const setTimer =
        this.opts.startupTimer ??
        ((fire: () => void, ms: number) => {
          const t = setTimeout(fire, ms);
          return () => clearTimeout(t);
        });
      let cancel = () => {};
      const deadline = new Promise<void>((r) => (cancel = setTimer(r, STARTUP_WAIT_MS)));
      this.startupWait = Promise.race([this.startup, deadline]).finally(() => cancel());
    }
    return this.startupWait;
  }

  /** The researcher closed the library: the next start shows the chooser (D5). */
  async forgetOpenLibrary(): Promise<void> {
    this.notFound = undefined;
    await forgetLastOpenLibrary(this.deps).catch((err: unknown) => this.opts.log.warn(errorLogFields(err), "forgetting the open library"));
  }

  /**
   * Starts the open library's background work: Bulk Import with the library's queues (job events
   * subscribed), the worker attached (pending work resumed), watched folders, a backup check and the
   * daily scheduler. Run at open, and again after a move that failed after `quiesce`.
   */
  activate(s: Session): void {
    // R789 (Minor 2): the library's folder is gone (e.g. during a move then not made): the work `stopSessionWork` stopped
    // is not started again on the kept, offline session; only its state is said.
    if (this.libraryFolderWatches.get(s.lib)?.gone) {
      this.publishState();
      return;
    }
    for (const u of s.unsubscribe.splice(0)) u();
    // FR-783: a change that waits on a silent source file is said to every window (`source.wait`, and `library.state`'s
    // `sourceWait` for a stream opened meanwhile). Nothing of it is logged.
    s.unsubscribe.push(
      s.repo.onSourceWait((w, ended) => {
        // Defensive only (R752 M1): `closeLibrary` unsubscribes this listener (with `s.unsubscribe`) before the engine's
        // close can say anything more, and the close says "no wait" itself, once.
        if (this.session !== s) return;
        this.events.publish("source.wait", { wait: w ? this.sourceWaitView(s, w) : null, ...(ended ? { ended } : {}) });
      }),
    );
    const proxies = proxyQueueFor(s.repo);
    const ocr = ocrQueueFor(s.repo);
    s.bulk = s.index
      ? createBulkImport({
          repo: s.repo,
          http: s.http,
          index: s.index,
          proxies,
          queueOcr: async (p, ids) => {
            // Awaited by the batch: one governed change per group, recorded before the batch moves on (R106).
            await ocr.enqueueMany(p, ids);
          },
          debug: this.importLog,
        }) : undefined;
    s.unsubscribe.push(proxies.onResult((r) => this.events.publish("job.progress", { kind: "proxy", ...r })));
    s.unsubscribe.push(ocr.onResult((r) => this.events.publish("job.progress", { kind: "ocr", ...r })));
    s.settling ??= s.lib.mode === "read-write" && usedBySeveralComputers(s.repo);
    if (s.lib.mode === "read-write") {
      // Decision 31 (c), R600 I1: the holds the services named are carried over the reopening first (the opening's answer
      // waits for that, in `adopt`, so that an attach or a press after it respects them). R608 n2: set before the watches
      // start, which wait for it (`startWatches`), so that no bring-in asks a held service before its hold is carried.
      s.holdsCarried = this.carryLookUpHolds(s);
      void this.startProjectsWatches(
        s,
        s.repo.listProjects().map((p) => p.id),
      );
      // A backup that came due while the app was closed is made now (R99 I7).
      this.startWork("backup", async () => {
        await this.runScheduledBackups();
      });
      // Then the entries whose left-out lookups came due while the app was closed are looked up again, in the background.
      this.startLookUpAgain();
    }
    s.http.setDiskCache(true); // in use again (after a move that was not made)
    this.startFind(s);
    if (this.worker) this.attachWorker(s, this.worker);
    else if (this.opts.autoStartWorker && this.opts.worker) this.track(this.ensureWorker(), "starting the media helper");
    this.startBackupScheduler(s);
    this.startLookUpAgainTimer();
    // Automatic Zotero syncs (Task Z10): the first no sooner than 2 minutes from now; read-write only. Stopped (awaited)
    // before the sync's holder at close, switch, quiesce and shutdown, and started again here after a move or a reopen.
    this.zoteroSync.startScheduler(this, s);
    // Scheduled profile checks likewise (a new timing core for each opening): the first no sooner than 2 minutes from now.
    this.profileChecks.startScheduler(this, s);
    this.publishState();
    // Opened at last after a move whose first open failed: what was paused for it resumes (R106).
    if (this.pendingResume && this.pendingResume.root === s.lib.root && s.lib.mode === "read-write") {
      const { batches } = this.pendingResume;
      this.pendingResume = undefined;
      this.resumeBatches(batches);
      this.restartStoppedWork();
    }
  }

  /** Receives each watched folder's status (set by routes/watched-folders.ts, which coalesces and publishes it; Task W7). */
  onWatchStatus?: (s: Session, projectId: string, st: WatchStatus) => void;

  /** What every watched folder of the open library is started with (its status included, R99, W7). */
  watchDeps(s: Session, projectId: string): WatchDeps & { onWarning: (w: string) => void } {
    return {
      repo: s.repo,
      http: s.http,
      lib: s.lib,
      closing: s.closing.signal,
      proxies: proxyQueueFor(s.repo),
      ...(this.opts.watchStabilityMs !== undefined ? { stabilityMs: this.opts.watchStabilityMs, pollMs: Math.max(50, this.opts.watchStabilityMs) } : {}),
      // Task W7: per-file events are no longer published; the folder's status is, as `watch.status` (routes/watched-folders.ts).
      onStatus: (st) => {
        this.onWatchStatus?.(s, projectId, st);
        // R778 M4: a file brought in (or refused) changes the folder's status: an undo that failed in it is told.
        if (this.session === s) this.publishIfWarningsChangedQuietly();
      },
      // The watched folders' own fixed sentences (R775: any other text is not logged).
      onWarning: (w) => this.opts.log.warn({ warning: kindNote(w, WATCH_WARNINGS) }, "watched folders"),
    };
  }

  /**
   * Starts the watched folders of these projects, each tracked as background work: at the library's opening (every
   * project), and again for those that did not start then once this computer's list can be read (FR-720). True when
   * every one started. A project whose start is still under way is not started beside it: that start is waited for and
   * counts as this one (R508 M3), so a folder never gets two watches.
   */
  async startProjectsWatches(s: Session, projectIds: string[]): Promise<boolean> {
    const runs = projectIds.map((id) => {
      const under = s.watchStarting.get(id);
      if (under) return under;
      const run: Promise<void> = this.startWatches(s, id).finally(() => {
        if (s.watchStarting.get(id) === run) s.watchStarting.delete(id);
      });
      s.watchStarting.set(id, run);
      this.track(run, "watched folders");
      return run;
    });
    return (await Promise.allSettled(runs)).every((r) => r.status === "fulfilled");
  }

  /**
   * FR-720: this computer's list of watched folders was read successfully (the list route). When it could not be read
   * at the opening, the watches that did not start then are started the opening's way, and once every one has, the
   * warning that they were not started is taken away; a start that fails again leaves it. One at a time.
   *
   * R508 I1: never while a move or the service's stop is under way (nothing may write into a library being copied, R102
   * N2; the move has stopped every watch), and only in a read-write library, as at the opening; the warning then stays and
   * the next successful read afterwards starts them in the library open then. A locked project's list is refused before
   * this is reached (423); a locked project's watch is started as the opening starts it, and waits until the unlock.
   */
  async watchedFoldersReadAgain(s: Session): Promise<void> {
    if (this.moving || this.shuttingDown) return;
    if (this.session !== s || s.lib.mode !== "read-write" || !s.sessionWarnings?.some((w) => w.kind === WATCHED_FOLDERS_UNREADABLE)) return;
    if (s.watchRestart) return s.watchRestart;
    const run = (async () => {
      const ids = s.repo.listProjects().map((p) => p.id).filter((id) => !s.watches.has(id));
      // A move or the stop that began meanwhile has stopped (or will stop) these watches: the warning stays (R515 N1).
      if (!(await this.startProjectsWatches(s, ids)) || this.session !== s || this.moving || this.shuttingDown) return;
      s.sessionWarnings = (s.sessionWarnings ?? []).filter((w) => w.kind !== WATCHED_FOLDERS_UNREADABLE);
      this.publishState();
    })().finally(() => {
      if (s.watchRestart === run) s.watchRestart = undefined;
    });
    s.watchRestart = run;
    return run;
  }

  /**
   * FR-845: the project's rules were saved: each of its watched folders asks them again about the files they refused, as
   * soon as it is at work. Nothing is waited for: the folders ask by themselves.
   */
  askWatchesAgain(s: Session, projectId: string): void {
    for (const w of s.watches.get(projectId) ?? []) w.rulesSaved();
  }

  /** Starts the project's watched folders (all of them; replaces any running). */
  async startWatches(s: Session, projectId: string): Promise<void> {
    // R608 n2: a bring-in attaches leaving a held service out, so nothing starts before the holds are carried (never
    // rejects). A close that began meanwhile (the session gone, its closing signal set) starts nothing.
    await s.holdsCarried;
    if (this.session !== s || s.closing.signal.aborted) return;
    await this.stopWatches(s, projectId);
    let watches: FolderWatch[];
    try {
      watches = await startWatchedFolders(this.watchDeps(s, projectId), projectId);
    } catch (err) {
      // Never silent (R154; Task 68 round 2, Rm4): said on screen for this session, once.
      if (err instanceof WatchedFoldersUnreadableError && this.session === s) {
        s.sessionWarnings ??= [];
        if (!s.sessionWarnings.some((w) => w.kind === WATCHED_FOLDERS_UNREADABLE)) {
          s.sessionWarnings.push({ kind: WATCHED_FOLDERS_UNREADABLE, detail: err.message });
          this.publishState();
        }
      }
      throw err;
    }
    if (this.session !== s) {
      await Promise.all(watches.map((w) => w.stop()));
      return;
    }
    s.watches.set(projectId, [...(s.watches.get(projectId) ?? []), ...watches]);
  }

  /**
   * Stops the project's watches, or every watch of the library. For the whole library (a move, a close), every start of
   * watches still under way (`watchStarting`: the opening's or a restart's) is waited for first, so that none ends after
   * this stop and leaves a watch running (R515 N1); the wait is bounded by the time the service gives background work to
   * reach a safe point (`suspendTimeoutMs`). A start still under way after it stays in `watchStarting` (the move refuses).
   */
  async stopWatches(s: Session, projectId?: string): Promise<void> {
    if (projectId === undefined && s.watchStarting.size) {
      await withTimeout(Promise.allSettled([...s.watchStarting.values()]), this.opts.suspendTimeoutMs ?? SUSPEND_TIMEOUT_MS).catch(() => {});
    }
    const ids = projectId ? [projectId] : [...s.watches.keys()];
    await Promise.allSettled(ids.flatMap((id) => s.watches.get(id) ?? []).map((w) => w.stop()));
    for (const id of ids) s.watches.delete(id);
  }

  // ---- import batches ------------------------------------------------------------------

  /** R436 e: handles whose run has settled (each stays in `s.batches` until followBatch's end has run). */
  private readonly settledHandles = new WeakSet<BatchHandle>();

  /** R436 e: whether this handle's run has settled (it is then not running, though still kept for a moment). */
  batchSettled(h: BatchHandle): boolean {
    return this.settledHandles.has(h);
  }

  /** Follows a running batch: progress and its end as `import.progress`; it leaves the registry when it ends (R99 I3). */
  followBatch(s: Session, projectId: string, h: BatchHandle): void {
    const settled = () => void this.settledHandles.add(h);
    h.done.then(settled, settled);
    s.batches.set(h.batchId, { projectId, handle: h });
    this.track(
      (async () => {
        try {
          // R392: `total` only when the source told one (never a guess).
          // FR-693: `listing` while the source reads its list (the entries read so far).
          for await (const p of h.progress)
            this.events.publish("import.progress", { batchId: h.batchId, projectId, state: "running", done: p.done, ...(p.total !== undefined ? { total: p.total } : {}), ...(p.listing !== undefined ? { listing: p.listing } : {}) });
          const r = await h.done;
          this.events.publish("import.progress", { batchId: h.batchId, projectId, state: r.state, counts: r.counts });
        } catch (err) {
          // The event: the code and the sentence. The log keeps the trail by the KIND of error only (its name, its codes
          // and its frames): a message can quote a project's folder, a file's name, a title or an address with its key,
          // and no scrub recognises them all (R755, FR-794).
          this.opts.log.warn(errorLogFields(err), "import batch failed");
          this.events.publish("import.progress", { batchId: h.batchId, projectId, state: "failed", error: eventError(err, this.roots) });
        } finally {
          if (s.batches.get(h.batchId)?.handle === h) s.batches.delete(h.batchId);
          if (this.session === s) this.publishState();
        }
      })(),
      "import",
    );
  }

  /**
   * Pauses every running batch at its next safe point and leaves it `paused` on disk (R99 I4/I5).
   * Returns the batches paused and those that did not reach a safe point in time (still running).
   */
  async suspendBatches(s: Session): Promise<{
    paused: Array<{ projectId: string; batchId: string }>;
    stuck: Array<{ projectId: string; batchId: string; handle: BatchHandle; pending: Promise<BatchResult | undefined> }>;
  }> {
    const running = [...s.batches.entries()].map(([batchId, b]) => ({ batchId, ...b }));
    const ms = this.opts.suspendTimeoutMs ?? SUSPEND_TIMEOUT_MS;
    const results = await Promise.all(
      running.map(async (b) => {
        const pending = b.handle.suspend().catch(() => undefined as BatchResult | undefined);
        return { b: { ...b, pending }, r: await withTimeout(pending, ms).catch(() => undefined) };
      }),
    );
    return {
      paused: results.filter((x) => x.r?.state === "paused").map((x) => ({ projectId: x.b.projectId, batchId: x.b.batchId })),
      stuck: results.filter((x) => x.r === undefined && s.batches.get(x.b.batchId)?.handle === x.b.handle).map((x) => x.b),
    };
  }

  // ---- library move --------------------------------------------------------------------

  /**
   * Before a library move (R99 I5): running batches paused (refused if one cannot be), watches
   * stopped, viewing-proxy and OCR queues disposed of and the backup scheduler stopped, so nothing
   * writes to the library while it is copied; a scheduled check's last writes waited for (FR-942).
   * Returns the batches to resume afterwards.
   */
  async quiesce(s: Session): Promise<Array<{ projectId: string; batchId: string }>> {
    if (this.session === s) this.pageCaptures.endAll("close");
    // A ticket never outlives the library where it was issued (R135 2): ended as the move starts.
    this.media.revokeAll();
    // An index rebuild stops between sources (the library at its new place checks its index again; if the move is refused
    // or fails with the library kept open, the rebuild is made up for: FR-898).
    await this.stopIndexRebuild(s);
    await this.zoteroSync.stopScheduler();
    await this.profileChecks.stopScheduler();
    await this.zoteroSync.stop("library-closed");
    const ms = this.opts.suspendTimeoutMs ?? SUSPEND_TIMEOUT_MS;
    // Background work first: captures and rechecks stop between items, the rest finishes (R106 C1).
    // A running transcription is not waited for here: it is stopped below, once nothing else refuses the move.
    if (!(await this.drainWork(ms, (w) => !isTranscribing(w)))) {
      this.zoteroSync.startScheduler(this, s);
      this.profileChecks.startScheduler(this, s);
      this.restartStoppedWork();
      throw new ApiError(409, "CONFLICT", "Some background work could not be paused in time, so the library was not moved; try again in a moment.");
    }
    // FR-942 (Ruling R1101): a scheduled check's last writes into this library (its attempt, its end until the outcome is
    // written, a refusal at the door) are not registered work: waited for here, the set read again until none is left (an
    // end told while the drain stopped its run joined it after the move began). Not all tracked work: an import's progress
    // runs for the whole import, before imports are paused below. Then one turn of the library's write queue: a check's
    // door asked before the checks were stopped has queued its rules' decision there in the step it was asked (and with a
    // refusal, its audit entry), so every such decision is written once the turn comes; no door is asked after (the
    // scheduler stopped, Check now held). From then on a check's write that begins is refused until the move ends or is
    // refused (profile-checks.ts, `record`).
    if (!(await this.profileChecks.settleWrites(ms, s)) || !(await this.writeTurnWithin(s, ms))) {
      this.zoteroSync.startScheduler(this, s);
      this.profileChecks.startScheduler(this, s);
      this.restartStoppedWork();
      throw new ApiError(409, "CONFLICT", "Some background work could not be paused in time, so the library was not moved; try again in a moment.");
    }
    const { paused, stuck } = await this.suspendBatches(s);
    if (stuck.length) {
      // Refused: everything paused for it carries on (R102 N3). A suspend that lands late is counted:
      // it is awaited (a while longer) and that batch resumed; one that never lands is withdrawn.
      const late = await Promise.all(stuck.map(async (b) => ({ b, r: await withTimeout(b.pending, ms).catch(() => undefined) })));
      for (const { b, r } of late) {
        if (r?.state === "paused") paused.push({ projectId: b.projectId, batchId: b.batchId });
        else {
          try {
            b.handle.resume();
          } catch {
            // already ended
          }
        }
      }
      this.resumeBatches(paused);
      this.zoteroSync.startScheduler(this, s);
      this.profileChecks.startScheduler(this, s);
      this.restartStoppedWork();
      throw new ApiError(409, "CONFLICT", "An import could not be paused in time, so the library was not moved; try again in a moment.");
    }
    // The move goes ahead: every transcription running in the library is stopped at once, as at a close
    // (N-5), whatever started it (FR-385; R466 I1, M1) — one asked for here, or a rerun of a pending one
    // (after an unlock, a launch, or a move that carried it on). It stays pending in its project's journal;
    // a write already under way finishes first (the worker client's guarded write). Then it is waited for.
    for (const w of this.work.values()) if (isTranscribing(w)) w.ctl.interrupt?.();
    if (!(await this.drainWork(ms))) {
      this.resumeBatches(paused);
      this.zoteroSync.startScheduler(this, s);
      this.profileChecks.startScheduler(this, s);
      this.restartStoppedWork();
      throw new ApiError(409, "CONFLICT", "Some background work could not be paused in time, so the library was not moved; try again in a moment.");
    }
    try {
      this.stopBackupScheduler();
      this.stopLookUpAgainTimer();
      await this.stopWatches(s);
      // A start of watches that did not end in time could still leave a watch running during the copy: refused (R515 N1).
      if (s.watchStarting.size) throw new ApiError(409, "CONFLICT", "Some background work could not be paused in time, so the library was not moved; try again in a moment.");
      await disposeProxyQueue(s.repo);
      await disposeOcrQueue(s.repo);
      // Ruling R847 (1): a saved page's text in work is ended at once (as at a close), not waited for.
      await disposePageText(s.repo);
      // Last, so that a rollback above leaves the queue running (R247 M6); `stopAll` always settles, never throws.
      await this.endFind(s);
      // Nothing is written into the folder being copied, the lookup cache included (R247 c).
      s.http.setDiskCache(false);
      // FR-971 (R1152): a cache write already in progress ends before anything is copied.
      if (!(await withTimeout(s.http.cacheWritesSettled().then(() => true), ms))) throw new ApiError(409, "CONFLICT", "Some background work could not be paused in time, so the library was not moved; try again in a moment.");
    } catch (err) {
      // Closed meanwhile (the service's stop): nothing is started again on it.
      if (this.session === s) this.activate(s);
      this.resumeBatches(paused);
      this.restartStoppedWork();
      throw err;
    }
    return paused;
  }

  /**
   * After a move (or a failed one): the batches paused for it are resumed in the library now open.
   * Each resume is in the work registry (R108), so a move's quiesce waits until the batch runs (and
   * can be paused) instead of missing it.
   */
  resumeBatches(list: Array<{ projectId: string; batchId: string }>): void {
    const s = this.session;
    const bulk = s?.bulk;
    const index = s?.index;
    // Bulk Import exists only with an index (activate), so a Web batch never falls back to the generic resume (M10).
    if (!s || !bulk || !index) return;
    for (const b of list) {
      if (!s.repo.listProjects().some((p) => p.id === b.projectId)) continue;
      this.startWork("resume-import", async () => {
        // A Zotero Web batch finishes as every Web resume does: it records the library version (Z2, A5).
        const listed = (await bulk.listBatches(b.projectId)).find((x) => x.batchId === b.batchId);
        const kind = listed?.kind;
        // R252: its Zotero library claimed in this same step; taken (or the batch is a sync's own), it stays paused.
        const release = listed?.ref ? (listed.origin === "zotero-sync" ? undefined : this.zoteroSync.claim(listed.ref, s)) : () => {};
        if (!release) return;
        const h = await (kind === "zotero-web"
          ? resumeZoteroWebImport({ repo: s.repo, http: s.http, index, proxies: proxyQueueFor(s.repo) }, b.projectId, b.batchId)
          : bulk.resumeBatch(b.projectId, b.batchId)
        ).catch((err: unknown) => (release(), Promise.reject(err)));
        void h.done.then(release, release);
        this.followBatch(s, b.projectId, h);
      });
    }
  }

  recordMove(m: Omit<PendingMove, "expiresAt">): PendingMove {
    this.move = { ...m, expiresAt: new Date(this.opts.now().getTime() + MOVE_TOKEN_TTL_MS).toISOString() };
    return this.move;
  }

  /** FR-1188: the deletion of this move's old copy was stopped part-way: it can be asked again for as long as after the move. */
  keepMove(m: PendingMove): void {
    if (!this.move || this.move.confirmToken === m.confirmToken) this.recordMove(m);
  }

  /** The finished move whose old copy may still be deleted, while its token is valid. */
  pendingMove(): PendingMove | undefined {
    if (this.move && Date.parse(this.move.expiresAt) <= this.opts.now().getTime()) this.move = undefined;
    return this.move;
  }

  forgetMove(): void {
    this.move = undefined;
  }

  recordMoveFailure(m: Omit<FailedMove, "expiresAt">): void {
    this.moveFailure = { ...m, expiresAt: new Date(this.opts.now().getTime() + MOVE_TOKEN_TTL_MS).toISOString() };
  }

  /** The last move that stopped with an error, while it is kept (R379). */
  failedMove(): FailedMove | undefined {
    if (this.moveFailure && Date.parse(this.moveFailure.expiresAt) <= this.opts.now().getTime()) this.moveFailure = undefined;
    return this.moveFailure;
  }

  forgetMoveFailure(): void {
    this.moveFailure = undefined;
  }

  /** Closes the open library: running batches cancelled, watches stopped, queues disposed of, lock released. */
  /**
   * Closes the open library. Every request that opens, creates, reconnects or closes a library calls
   * this first, so it is also where the reopen at start is superseded (I1).
   */
  async closeLibrary(opts: { quiet?: boolean } = {}): Promise<void> {
    // R801 (keys review I1): the FIRST step, before anything is waited for: the keys kept while the library's folder is
    // gone are locked through the lock's own steps (R379, R386 b), so that no close held on that folder keeps them.
    this.lockKeptKeys(this.session);
    this.pageCaptures.endAll(this.shuttingDown ? "quit" : "close");
    this.supersedeReopen();
    // FR-795 (T6): a close, a switch or another library's opening during the reopen of a library whose folder is back
    // supersedes it (nothing is adopted afterwards); the reopen's own quiet close, if under way, is this close's work.
    const reopen = opts.quiet ? undefined : this.goneReopen;
    if (reopen) {
      reopen.superseded = true;
      // R801 (ruling 30): its carried copies are zeroed AT ONCE, not when its open (which may hang) returns; and (keys
      // review I3) a key already handed over into the new, not-yet-adopted ring is locked there now, not when the unlock
      // in flight (which may wait on a disk gone again) returns.
      this.lockCarried(reopen);
      this.goneReopen = undefined;
      await reopen.closing?.catch(() => {});
    }
    // Media tickets end with the library (R135 2), and so do their streams.
    this.media.revokeAll();
    const s = this.session;
    if (!s) {
      // Superseded between the quiet close and the adoption: the library is closed now, and said so.
      if (reopen) {
        this.publishLibraryFolder();
        this.publishState();
      }
      return;
    }
    this.session = undefined;
    s.browserSaves.stop.abort(new LibraryClosedError());
    s.bibliographies?.writes.abort();
    this.cachedProjectWarnings = {};
    // FR-795 (R759): a closed state never says the folder is gone; said at once, if it was.
    this.publishLibraryFolder();
    // FR-795: a stop begun when the folder went ends first (the same steps, never two at once).
    const goneStop = this.libraryFolderWatches.get(s.lib)?.stopping;
    if (goneStop) await goneStop;
    await this.stopSessionWork(s, "close");
    // The engine's close waits for the change in its store turn (and a backup in flight) before the lock goes (R247 d);
    // that change still needs its project's key and updates the index, so both go only after it (R551 M7) — the index
    // before the lock is released (its file is in the library, R247 c), the keys once it is. FR-971 (R1152): a lookup
    // cache write already in progress is waited for likewise, without a limit of its own, whatever stopped the work
    // (`stopSessionWork` let none begin any more).
    await s.lib
      .close({
        beforeRelease: async () => {
          await s.http.cacheWritesSettled();
          try {
            s.index?.close();
          } catch {
            // already closed
          }
        },
      })
      .catch(() => {});
    // FR-786: only now, the close having returned, does the probe of the library's folder stop (a close stuck on that
    // folder keeps the notice true); a silent folder is then said to be no longer waited on.
    this.stopLibraryFolderWatch(s.lib);
    s.ring.clear();
    // R715 (FR-781): a close is at least a lock of every project in the library: what the import remembered of them goes
    // with the keys (its dry runs, kept under their folders' and approved files' paths).
    forgetLibraryScans(s.lib.id);
    // FR-795 (T6): the reopen's quiet close says nothing: the screens stay where they are until the adoption.
    if (!opts.quiet) this.publishState();
  }

  /** The sessions whose work `stopSessionWork` has stopped (R789 Minor 1: the stop runs once per session). */
  private readonly sessionWorkStopped = new WeakSet<Session>();

  /**
   * FR-795 (R759 5): the session's work stops, as a close stops it: these are the close's own steps, moved here unchanged
   * (their order, waits and limits), and `closeLibrary` calls them. `"gone"` (the library's folder went) runs them on a
   * session that is kept: its index, its lock file and its handle stay; the library is already read-only (offline).
   * Returns the imports left paused, to resume when the library is opened again. R789 (Minor 1): it runs once per
   * session; asked again (a close after the folder went) it returns at once, nothing waited for a second time.
   */
  async stopSessionWork(s: Session, why: "close" | "gone"): Promise<{ paused: Array<{ projectId: string; batchId: string }> }> {
    if (this.sessionWorkStopped.has(s)) return { paused: [] };
    this.sessionWorkStopped.add(s);
    // FR-783: a wait shown goes with the session, at once (the engine's later word of it is not published: activate).
    if (s.repo.sourceWait()) this.events.publish("source.wait", { wait: null });
    // An encrypted project's capture queues go with its key (R30, R50); a plain project's stay readable.
    for (const p of s.repo.listProjects()) if (p.encryption.enabled) this.endCaptures(p.id, "close");
    // Every download run ends here and writes nothing more; nothing continues by itself after a quit (R668).
    for (const p of s.repo.listProjects()) this.downloads.stopProject(p.id, "close");
    // The transcription lists' loops end too; their transcription in hand stays pending and runs again at the next open.
    this.transcriptionList.stopAll();
    this.keepAwake.stop();
    // Find and acquire stops for good, awaited (bounded): its own work and the researcher's acts already in their store
    // turn end first, and any act still waiting for its turn is refused by the runner (R245). So none of its writes
    // lands after the lock is released. Then the lookup client sends nothing more (FR-749, R546): see beginClosing.
    await this.beginClosing(s);
    this.stopBackupScheduler();
    this.stopLookUpAgainTimer();
    // N-5: the rerun of interrupted jobs starts no further job, and a transcription is asked to stop
    // too; what is still running when the grace period ends is abandoned below.
    const stoppable = [...this.work.values()].filter((w) => STOPPED_AT_CLOSE.has(w.kind));
    for (const w of stoppable) w.ctl.stopping = true;
    // A live transcription is resumable: abandoned at once rather than after the grace period (M7).
    for (const w of stoppable) if (w.kind === "transcription") w.ctl.interrupt?.();
    this.dropIndexFollowUp(s);
    await this.stopIndexRebuild(s);
    // A Zotero sync stops first, with its record, its batch suspended (Task Z8): nothing of it is written after the lock goes.
    // Its scheduler before it (Task Z10): no automatic run can start once the holder has stopped.
    await this.zoteroSync.stopScheduler();
    await this.profileChecks.stopScheduler();
    await this.zoteroSync.stop(why === "close" && this.shuttingDown ? "app-closed" : "library-closed");
    // Running imports are paused (resumable), never cancelled (R99 I4); one that cannot reach a safe
    // point in time is cancelled instead (state `cancelled`, still resumable) before the lock goes (R102 N3).
    const { paused, stuck } = await this.suspendBatches(s).catch(() => ({ paused: [], stuck: [...s.batches.entries()].map(([batchId, b]) => ({ batchId, ...b })) }));
    for (const b of stuck) {
      try {
        b.handle.cancel();
      } catch {
        // already ended
      }
    }
    await Promise.allSettled(stuck.map((b) => withTimeout(b.handle.done, this.opts.suspendTimeoutMs ?? SUSPEND_TIMEOUT_MS)));
    await this.stopWatches(s);
    for (const u of s.unsubscribe) u();
    await disposeProxyQueue(s.repo).catch(() => {});
    await disposeOcrQueue(s.repo).catch(() => {});
    await withTimeout(Promise.allSettled([...this.tasks]), this.opts.closeGraceMs ?? CLOSE_GRACE_MS).catch(() => {});
    // Abandoned now (they stay pending in their journals and run again at the next open) ...
    const left = [...this.work.values()].filter((w) => STOPPED_AT_CLOSE.has(w.kind));
    for (const w of left) w.ctl.interrupt?.();
    await withTimeout(Promise.allSettled(left.map((w) => w.done)), 5_000).catch(() => {});
    // ... and whatever has not ended writes nothing more: no journal line after the lock is released.
    await s.workerClient?.close?.().catch(() => {});
    this.transcriptions.forget(s.lib);
    s.http.purgeSensitive();
    // No late lookup answer writes into this library once its lock is released (R247 c).
    s.http.setDiskCache(false);
    return { paused };
  }

  // ---- Find and acquire (Task F5; R237, A3) ---------------------------------------------
  //
  // One runner per open read-write library, made at `activate`. `resume(projectId)` for each unlocked project at open
  // and at unlock, whatever the index's state (R247 a): while the index is not ready the runner itself starts no entry
  // and makes no record, and goes on by itself once it is; `stop(projectId)` at an encrypted project's lock, before
  // its key is dropped (routes/projects.ts);
  // `stopAll()` awaited (it is bounded) at close, at a library switch (both `closeLibrary`), before a move and at
  // quiesce (R106, `quiesce`), so that no write of the runner lands after the library's lock is released.

  /** "Check everything I have", as remembered on this computer (`find-screen.json`): read at open, set by PUT /find/screen. */
  findCheckEverything = false;

  /**
   * Task F15 (R328 f): when the last hand-over through the library was (ms; -Infinity: none). Kept by the service, in
   * memory only, so that the pause outlives a library's close and reopening; given to each runner.
   */
  private libraryHandOverAt = Number.NEGATIVE_INFINITY;

  // ---- "Search sources" (Task F12; R290) ---------------------------------------------------
  //
  // The settings file is read anew for each entry and each GET; the copy kept here (`searchSettingsNow`) is what the
  // lookup client's per-host e-mail follows between reads. Keys are read from the password store when needed and then
  // held in memory only; a PUT or DELETE of the secret replaces what is held at once (no restart). A key is never
  // logged, put in an error, an event, an audit line or a settings file.
  //   - OpenAlex's key belongs to OpenAlex (R297 b), not to Find's switches: when one is saved it goes with every
  //     request the app makes to api.openalex.org, imports included. It is read lazily, when the first such request
  //     is about to be made (the client's `keyReady`): ONE read in flight, shared by every caller, and no request
  //     waits for it beyond SEARCH_KEY_WAIT_MS from its start (R298 g); past that, or when the store fails, the
  //     request goes without the key and the store is not asked again for a minute. An entry never waits or fails
  //     because of it (the runner's settings step does not read it).
  //   - Elicit's key is read only when the runner asks for it (Elicit on, allowed, about to be asked), or for a Test.

  /** The "Search sources" settings as last read or saved. */
  searchSettingsNow: SearchSettings = { record: DEFAULT_SEARCH_SETTINGS.record.map((x) => ({ ...x })), copies: (DEFAULT_SEARCH_SETTINGS.copies ?? []).map((x) => ({ ...x })) };
  /** Keys read from the password store (null: none stored); a name absent has not been read yet. Memory only. */
  private readonly searchKeys = new Map<"elicit-api-key" | "openalex-api-key", string | null>();
  /** Bumped by every PUT or DELETE of a key: a read that started before it does not overwrite what it set. */
  private readonly searchKeyGen = new Map<string, number>();
  /** When the password store last failed to answer for a key (it is not asked again for a minute). */
  private readonly searchStoreFailedAt = new Map<string, number>();
  /** The read of a key in flight (one per key, shared by every caller), and when it started. */
  private readonly searchKeyReads = new Map<string, { read: Promise<string | undefined>; startedAt: number }>();

  /** Reads the settings file anew (never throws: an unreadable file gives the defaults and says so). */
  async readSearchSources(): Promise<SearchSettingsRead> {
    const r = await readSearchSettings(this.deps.appConfigDir);
    this.searchSettingsNow = r.settings;
    return r;
  }

  /** After a save: what the client follows from now on (no key is read here: OpenAlex's is read lazily). */
  searchSourcesSaved(s: SearchSettings): void {
    this.searchSettingsNow = s;
  }

  /**
   * A key, read from the password store once and then held (undefined when none is stored or the store cannot be
   * read). One read in flight per key, shared by every caller; a store that fails, or a read that has not answered in
   * a minute, is not asked again for a minute.
   */
  searchKey(name: "elicit-api-key" | "openalex-api-key"): Promise<string | undefined> {
    if (this.searchKeys.has(name)) return Promise.resolve(this.searchKeys.get(name) ?? undefined);
    const now = Date.now();
    if ((this.searchStoreFailedAt.get(name) ?? -Infinity) > now - SEARCH_STORE_RETRY_MS) return Promise.resolve(undefined);
    const inFlight = this.searchKeyReads.get(name);
    if (inFlight && inFlight.startedAt > now - SEARCH_STORE_RETRY_MS) return inFlight.read;
    const gen = this.searchKeyGen.get(name) ?? 0;
    const entry = { read: Promise.resolve<string | undefined>(undefined), startedAt: now };
    entry.read = (async () => {
      let v: string | null;
      try {
        v = await getSecret(name);
      } catch {
        // No password store (or a locked one): nothing held; asked again after a minute, or at once after a PUT.
        this.searchStoreFailedAt.set(name, Date.now());
        return undefined;
      } finally {
        if (this.searchKeyReads.get(name) === entry) this.searchKeyReads.delete(name);
      }
      if ((this.searchKeyGen.get(name) ?? 0) === gen) this.searchKeys.set(name, v);
      return v ?? undefined;
    })();
    // Set before anything of the read has run past its first await (its own `finally` clears it).
    this.searchKeyReads.set(name, entry);
    return entry.read;
  }

  /**
   * A key within the bound (R298 g, R304 a, b): what is held, or else the one shared read (started or joined), waited
   * for at most until SEARCH_KEY_WAIT_MS after that read began — the same bound for both keys, so a hung store delays
   * only the first caller of its minute. `unreadable` when the store failed or did not answer in that time (nothing is
   * held then); `key` undefined and `unreadable` false: none is saved. Never rejects.
   */
  async searchKeyWithin(name: "elicit-api-key" | "openalex-api-key"): Promise<{ key?: string; unreadable: boolean }> {
    const held = (): { key?: string; unreadable: boolean } => {
      const v = this.searchKeys.get(name);
      return { ...(v ? { key: v } : {}), unreadable: false };
    };
    if (this.searchKeys.has(name)) return held();
    const read = this.searchKey(name);
    const inFlight = this.searchKeyReads.get(name);
    if (inFlight) {
      const left = inFlight.startedAt + SEARCH_KEY_WAIT_MS - Date.now();
      if (left > 0) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([read.then(() => undefined), new Promise<void>((r) => (timer = setTimeout(r, left)))]);
        } finally {
          clearTimeout(timer);
        }
      }
    } else {
      await read;
    }
    return this.searchKeys.has(name) ? held() : { unreadable: true };
  }

  /**
   * The lookup client's wait before a request to `host` (R297 b, R298 g): for api.openalex.org, `searchKeyWithin` its
   * key (a request then goes with what is held, or without). Nothing for any other host.
   */
  async searchKeyReady(host: string): Promise<void> {
    if (host !== "api.openalex.org") return;
    await this.searchKeyWithin("openalex-api-key");
  }

  /** A key saved (`value`) or removed (null) through the secrets routes: used by the next request. */
  searchKeyChanged(name: "elicit-api-key" | "openalex-api-key", value: string | null): void {
    this.searchKeyGen.set(name, (this.searchKeyGen.get(name) ?? 0) + 1);
    this.searchStoreFailedAt.delete(name);
    this.searchKeys.set(name, value);
  }

  /**
   * The lookup client's key for a host: OpenAlex's for api.openalex.org, whatever Find's switches say (R297 b);
   * nothing for any other host. Only what is held: the read is `searchKeyReady`'s.
   */
  searchKeyForHost(host: string): string | undefined {
    if (host !== "api.openalex.org") return undefined;
    return this.searchKeys.get("openalex-api-key") ?? undefined;
  }

  /** The lookup client's contact e-mail for a host: Crossref's, to api.crossref.org only. */
  searchEmailForHost(host: string): string | undefined {
    return searchContactEmail(this.searchSettingsNow, host);
  }

  private findIndexErrorCount(s: Session): number {
    // A compaction's note is not an index error (the queue store leaves its notes there too).
    return s.repo.indexErrors.filter((e) => e.op !== "project.find.compact").length;
  }

  /**
   * Whether the index can be trusted for Find and acquire's duplicate check: open, its check after the open has run,
   * no rebuild running or failed, and no change that could not be indexed since it was last known good.
   */
  findIndexReady(s: Session): boolean {
    return this.findIndexState(s) === "ready";
  }

  /**
   * The index as Find and acquire sees it (R247 b): "rebuilding" while a rebuild (or the check after an open) really
   * runs; "needs-rebuild" when it cannot be trusted and nothing runs: a change could not be indexed since it was last
   * known good, or a rebuild failed. The index errors carry no project (`repo.indexErrors` holds an operation and an
   * error only), so they are counted for the whole library.
   */
  findIndexState(s: Session): "ready" | "rebuilding" | "needs-rebuild" {
    if (this.session !== s || !s.index || !s.index.isOpen) return "needs-rebuild";
    if (s.stampHold.on || s.indexRebuild || s.indexStatus?.state === "rebuilding") return "rebuilding";
    if (s.indexStatus !== undefined || this.findIndexErrorCount(s) > (s.findIndexErrors ?? 0)) return "needs-rebuild";
    return "ready";
  }

  /** Makes the open library's runner (once) and resumes what may run now. */
  private startFind(s: Session): void {
    if (s.lib.mode !== "read-write" || !s.index || s.find) return;
    void readFindScreen(this.deps.appConfigDir).then((v) => {
      if (this.session === s) this.findCheckEverything = v.checkEverything;
    });
    // F12: the e-mail by host follows "Search sources" from the open on (imports' lookups included). OpenAlex's key is
    // read lazily, by the first request to api.openalex.org (R297 b).
    void this.readSearchSources();
    const handle = s.index;
    // Always the index's live connection: a rebuild swaps it.
    const index = new Proxy({} as IndexDb, {
      get: (_t, k) => {
        const db = handle.db;
        const v: unknown = Reflect.get(db, k, db);
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(db) : v;
      },
    });
    s.findIndexErrors = this.findIndexErrorCount(s);
    s.find = createFindRunner({
      repo: s.repo,
      index,
      http: s.http,
      // Task F12: "Search sources", read anew when each entry's work starts (a save takes effect for the next entry).
      // No key is read here (R298 g): OpenAlex's is read lazily by its first request, within its own short bound.
      settings: async () => (await this.readSearchSources()).settings,
      // Asked by the runner only when Elicit is on and the project's rules allow it.
      // Read as OpenAlex's is (R304 b): one shared read, bounded from its start; unreadable → the entry goes on without Elicit.
      elicitKey: async () => (await this.searchKeyWithin("elicit-api-key")).key,
      checkEverything: () => this.findCheckEverything,
      onChange: (e) => {
        if (this.session === s) this.events.publish("find.progress", { projectId: e.projectId, entryId: e.entryId, state: e.state } satisfies FindProgressEvent);
      },
      indexReady: () => this.findIndexReady(s),
      // F15 (R328 f): the pause after a hand-over is the service's, not the runner's.
      libraryHandOver: {
        get: () => this.libraryHandOverAt,
        set: (at) => {
          this.libraryHandOverAt = at;
        },
      },
      debug: this.findLog,
    });
    this.resumeFind(s);
  }

  /**
   * R393 b: the import's debug sink. Only the engine's own notes ("bulk import …": an unexpected error's kind, code and
   * the program's stack frames, built without the error's message) are logged; other notes that reach the sink (a
   * lookup's error text) are not, since they may hold a title or an address.
   */
  readonly importLog = (note: string): void => {
    if (note.startsWith("bulk import")) this.opts.log.warn({ note: kindNote(note, ["bulk import"]) }, "import");
  };

  /**
   * R775 (FR-794 I1): find and acquire's debug sink, which the runner also hands to its look-ups. Only the runner's own
   * notes ("find: …", which name kinds only) are logged; any other note (a look-up's error text, which can hold the
   * address it asked) is dropped, as the import's sink does (R393 b).
   */
  readonly findLog = (note: string): void => {
    if (note.startsWith("find:")) this.opts.log.info({ note: kindNote(note, ["find:"]) }, "find and acquire");
  };

  /**
   * Resumes the queue of every unlocked project (or of `projectId`), whatever the index's state (R247 a). R534 c: the
   * opening's pass over the resting entries is background work `idle()` waits for (a lock or a close ends it).
   */
  resumeFind(s: Session, projectId?: string): void {
    const r = s.find;
    if (!r || this.startsHeld) return;
    for (const p of s.repo.listProjects()) if ((projectId === undefined || p.id === projectId) && s.repo.isUnlocked(p.id)) this.track(r.resume(p.id), "find's opening");
  }

  /**
   * R312 c (R297 c): an OpenAlex key was saved — in every unlocked project of the open library, the entries waiting for
   * OpenAlex's spent allowance go on now (the runner's `wakeAllowance`: only those; nothing in flight is aborted).
   */
  wakeFindAllowance(): void {
    const s = this.session;
    const r = s?.find;
    if (!s || !r || this.startsHeld) return;
    for (const p of s.repo.listProjects()) if (s.repo.isUnlocked(p.id)) void r.wakeAllowance(p.id);
  }

  /**
   * R326: the researcher's "Search sources" were saved — in every unlocked project of the open library, the entries
   * resting "switched off" by the settings go on if the settings now allow it (the runner's `wakeSettings`: only those;
   * nothing in flight is touched). The save does not wait for it.
   */
  wakeFindSettings(): void {
    const s = this.session;
    const r = s?.find;
    if (!s || !r || this.startsHeld) return;
    for (const p of s.repo.listProjects()) if (s.repo.isUnlocked(p.id)) void r.wakeSettings(p.id);
  }

  /** At an encrypted project's lock, before its key is dropped: nothing more is written for it until `resumeFind`. */
  stopFind(s: Session, projectId: string): void {
    s.find?.stop(projectId);
  }

  /** Stops the runner for good and waits for it (bounded: FIND_STOP_SETTLE_MS); `activate` makes a new one. */
  /**
   * FR-749 (R546 2, 3; R247 c): the start of every close of the library, and of the service's stop. At once, the session's
   * closing signal: an attach or a watched folder's bringing-in that has written nothing yet is cancelled (its lookup's
   * waits cut short; nothing of it is written), and none of their changes begins; a change in its store turn finishes.
   * Then Find and acquire stops (its runner lets go of its own lookups and records nothing of them), and the session's
   * lookup client is stopped: it sends nothing more, for any caller (Bulk Import, Find, whatever holds it). FR-971: in
   * the same step, not once Find has stopped (its runner is already closed by then and records nothing). Idempotent.
   */
  async beginClosing(s: Session): Promise<void> {
    if (this.shuttingDown) this.pageCaptures.endAll("quit");
    s.closing.abort();
    const findStopped = this.endFind(s);
    s.http.stop();
    await findStopped;
  }

  private async endFind(s: Session): Promise<void> {
    const r = s.find;
    s.find = undefined;
    await r?.stopAll();
  }

  // ---- the media worker --------------------------------------------------------------

  /** The media worker, started on first need; when it becomes ready, pending work resumes (R96). */
  async ensureWorker(): Promise<ServiceWorker> {
    if (this.worker) return this.worker;
    if (!this.opts.worker) throw new WorkerUnavailableError("the media helper is not available in this service");
    this.workerStarting ??= this.opts.worker.start().then(
      (w) => {
        this.worker = w;
        this.workerStarting = undefined;
        if (this.session) this.attachWorker(this.session, w);
        return w;
      },
      (err: unknown) => {
        this.workerStarting = undefined;
        // FR-793: the helper's start-up text (it can name a program, a folder or a command) is not carried on: the
        // answer says the helper is not running, and the log keeps the failure by its kind (FR-794).
        this.opts.log.warn(errorLogFields(err), "the media helper could not be started");
        throw new WorkerUnavailableError("the media helper could not be started");
      },
    );
    return this.workerStarting;
  }

  /** The worker client of the open library (starting the worker if needed). */
  async workerClient(): Promise<WorkerClient> {
    const s = this.requireSession();
    await this.ensureWorker();
    if (!s.workerClient) throw new WorkerUnavailableError("the media helper is not ready");
    return s.workerClient;
  }

  /** Worker ready for this library: queues get it, and interrupted jobs and pending proxies / OCR resume. */
  private attachWorker(s: Session, w: ServiceWorker): void {
    // R801 (general review Minor 6): nothing is attached to a session whose folder is gone (its stop has run once and
    // would never close the client); the library opened again at its place attaches the worker in its `activate`.
    if (this.libraryFolderWatches.get(s.lib)?.gone) return;
    const client = w.clientFor(s.repo, s.index);
    s.workerClient = client;
    // FR-825 (R857 3): a job a lock cut, whose place is freed while its project is unlocked, is offered again as the
    // unlock offers it (each rerun with its finish step), once. (A stand-in client in a test may not have it.)
    client.setReoffer?.((projectId) => {
      if (this.session === s && s.workerClient === client) this.resumeWorkerJobs(s, projectId);
    });
    proxyQueueFor(s.repo).setWorker(client);
    ocrQueueFor(s.repo).setWorker(client);
    // Once a move is stopping work for itself nothing is resumed: the library open after it resumes (R106 C1, R513 M1).
    if (s.lib.mode !== "read-write" || this.startsHeld) return;
    this.resumeWorkerJobs(s);
    for (const p of s.repo.listProjects()) if (s.repo.isUnlocked(p.id)) this.resumeProject(s, p.id);
    // The transcription lists carry on by themselves (whole channels, R668): each unlocked project's loop starts.
    for (const p of s.repo.listProjects()) if (s.repo.isUnlocked(p.id)) this.transcriptionList.kick(s, p.id);
  }

  /**
   * Resubmits the worker jobs left pending (all projects at launch; one project at its unlock,
   * including jobs a lock cancelled before they started, R142), as registered work (R106 C1): a
   * move or close waits for it, it stops between jobs when asked and continues on the library open
   * afterwards, and nothing starts during a move. The journal claim keeps each rerun to one run.
   */
  resumeWorkerJobs(s: Session, projectId?: string): void {
    const client = s.workerClient;
    if (!client || s.lib.mode !== "read-write" || this.startsHeld) return;
    void this.startWork("worker-resume", async (ctl) => {
      // A close abandons the job in hand once its grace period ends (N-5): it stays pending.
      const ac = new AbortController();
      let interrupted = false;
      ctl.interrupt = () => {
        interrupted = true;
        ac.abort(new JobInterruptedError());
      };
      await client.resumePending(projectId, {
        shouldStop: () => ctl.stopping,
        signal: ac.signal,
        // A pending transcription runs again with its finish step and is followed like a new one (Task 62).
        prepare: (rec) => {
          ctl.transcribing = rec.kind === "audio.transcribe"; // the job in hand (R466 I1)
          return this.transcriptions.rerun(s, rec);
        },
      });
      // Stopped between jobs: carried on in the library open next. Abandoned part-way (a close, a move: R466 I1):
      // not carried on from here, since the library open next reruns every pending job when its worker is
      // attached (or, after a refused move, resumeStoppedTranscriptions does), and two reruns at once would race.
      if (ctl.stopping && !interrupted) return (next: Session) => this.resumeWorkerJobs(next, projectId);
    });
  }

  /**
   * Resumes a project's pending viewing proxies and OCR (at open / worker ready / unlock); at an
   * unlock (`workerJobs`) also its pending worker jobs.
   */
  resumeProject(s: Session, projectId: string, opts: { workerJobs?: boolean } = {}): void {
    if (!s.workerClient || s.lib.mode !== "read-write" || this.startsHeld) return;
    this.track(proxyQueueFor(s.repo).resumePending(projectId), "resuming viewing proxies");
    this.track(ocrQueueFor(s.repo).resumePending(projectId), "resuming OCR");
    if (opts.workerJobs) this.resumeWorkerJobs(s, projectId);
  }

  // ---- state for the UI ----------------------------------------------------------------

  /** `library.state` (also part of GET /libraries/integrity): mode, integrity and project warnings. */
  libraryState(): Record<string, unknown> {
    const s = this.session;
    // FR-786: whether the library's own folder answers, present only while it does not (a close may still wait on it).
    const folder = this.libraryFolderView();
    const libraryFolder = folder ? { libraryFolder: folder } : {};
    if (!s && this.goneReopen) {
      // FR-795 (T6): during the reopen of a library whose folder is back, a stream is told the open state as it was when
      // the reopen began (read-only, offline), never `open: false`: the screens stay where they are.
      const { libraryFolder: _said, ...was } = this.goneReopen.state;
      return { ...was, ...libraryFolder };
    }
    if (!s) return { open: false, ...libraryFolder };
    const names = new Map(s.repo.listProjects().map((p) => [p.id, p.name]));
    return {
      open: true,
      libraryId: s.lib.id,
      name: s.lib.name,
      mode: s.lib.mode,
      ...(s.lib.readOnlyReason ? { readOnlyReason: s.lib.readOnlyReason } : {}),
      ...(s.lib.movedTo?.unfinished ? { moveUnfinishedTo: s.lib.movedTo.newRoot } : {}),
      // R590 N5: the move's journal at the new place is damaged: the app cannot finish that move.
      ...(s.lib.movedTo?.unfinished && s.lib.movedTo.journalDamaged ? { moveCannotFinish: true } : {}),
      // FR-068 (R607 c): the copy of a move that stopped before its old copy was marked: where the library still is.
      ...(s.lib.staleMoveOf ? { staleMoveOf: s.lib.staleMoveOf } : {}),
      ...(s.lib.lockedBy ? { lockedBy: s.lib.lockedBy } : {}),
      ...(s.indexStatus ? { index: s.indexStatus } : {}),
      integrityWarnings: this.integrityWarnings(s, names),
      projectWarnings: this.cachedProjectWarnings,
      // Why a project shows `backup-failed` (R125: a refusal gives the engine's reason), path-scrubbed.
      backupFailures: this.cachedBackupFailures,
      // What stands behind `destruction-backups-pending` (R147): which backups still wait to be
      // removed after a destruction, and why the app does not remove them by itself when it does not.
      destructionBackupsPending: this.cachedPendingRemovals,
      // What stands behind `destruction-old-copies-pending` (R379, R409 d): the sentence that fits, for
      // each destruction the old copies still holding its files (by the time of the move), and each
      // old copy with its place from this computer's list — for the researcher's own screen only:
      // the place is never written into the library, a certificate, an audit entry or an export.
      destructionOldCopiesPending: this.cachedOldCopies,
      // This computer's own notices (Task 68, R154, R178): kind and time only; shown in the banner area.
      notices: this.cachedNotices,
      // FR-783: the change that waits on a silent source file now, as `source.wait` says it; null when none.
      sourceWait: this.sourceWaitOf(s),
      ...libraryFolder,
    };
  }

  // ---- the library's own folder (FR-786, R758) -------------------------------------------
  //
  // One probe per opened library (by its handle), started in `adopt` and stopped only once that library's `close()` has
  // returned, or when its adoption fails. Said in `source.wait` frames of their own, `{ libraryFolder: view | null }`,
  // published directly (never through `publishState`, which would read the same silent folder again). Nothing of it is
  // logged; it carries no name and no path.

  /** The probes of the opened libraries; `repo` once the library's repository is open (for `lockWaiting`). */
  private readonly libraryFolderWatches = new Map<Library, LibraryFolderEntry>();
  /**
   * FR-795 (R759 1), T6: the reopen of the same library back in its place, while it runs (one at a time). From the quiet
   * close to the adoption there is no session: `gone` (what the going did) is still said, `state` (the open state as it
   * was when the reopen began) is what a stream is told, and `requireSession` answers S6. A close, a switch or another
   * library's opening supersedes it (`superseded`): nothing is adopted afterwards.
   */
  private goneReopen: GoneReopen | undefined;
  /** The last such reopen's end, superseded or not (diagnostics, tests). */
  private goneReopenDone: Promise<void> | undefined;
  /** The view the last `libraryFolder` frame said (null: none, or the folder answered): a frame goes only on a change. */
  private libraryFolderSaid: LibraryFolderView | null = null;

  /**
   * The probes that speak to the screens (I1): while a library is open, only its own; with none open (the chooser, while
   * a close still waits), the closing library's. A library whose close still waits never speaks for another one.
   */
  private libraryFolderSpeakers(): LibraryFolderEntry[] {
    const s = this.session;
    if (!s) return [...this.libraryFolderWatches.values()];
    const own = this.libraryFolderWatches.get(s.lib);
    return own ? [own] : [];
  }

  /** Whether the open library's folder (with none open: a closing library's) has not answered for 30 s. */
  libraryFolderSilent(): boolean {
    return this.libraryFolderSpeakers().some(({ watch }) => watch.silent());
  }

  /** What the screens are told (null while the folder answers): `lockWaiting` when a lock of an encrypted project waits on it. */
  libraryFolderView(): LibraryFolderView | null {
    let silent = false;
    let lockWaiting = false;
    // FR-795 (R759): what the folder's going did, said only while its library is open (a closed state never says "gone").
    // T6: from the reopen's quiet close to its adoption there is no session, and the going is still said.
    const gone = this.session ? this.libraryFolderWatches.get(this.session.lib)?.gone : this.goneReopen?.gone;
    for (const { watch, repo } of this.libraryFolderSpeakers()) {
      if (!watch.silent()) continue;
      silent = true;
      if (repo && !lockWaiting) {
        try {
          lockWaiting = repo.listProjects().some((p) => repo.lockPending(p.id));
        } catch {
          // a repository that cannot say: no lock is claimed to wait
        }
      }
    }
    if (!silent && !gone) return null;
    return {
      lockWaiting,
      ...(gone
        ? {
            gone: true as const,
            ...(gone.otherLibrary ? { otherLibrary: true as const } : {}),
            ...(gone.projectsKept ? { projectsKept: true as const } : {}),
            ...(gone.projectsLocked ? { projectsLocked: true as const } : {}),
            ...(gone.downloadsStopped ? { downloadsStopped: true as const } : {}),
          }
        : {}),
    };
  }

  /**
   * Says the folder's state now, only when it differs from what the last frame said (Minor 8). Never throws: it runs as
   * the probe's listener, from the lock route, at an adoption and at a watch's stop.
   */
  publishLibraryFolder(): void {
    try {
      const view = this.libraryFolderView();
      const said = this.libraryFolderSaid;
      // Every key counts (FR-795: `gone`, `otherLibrary`, `projectsLocked`, `downloadsStopped` as well as `lockWaiting`).
      if (isDeepStrictEqual(view, said)) return;
      this.libraryFolderSaid = view;
      this.events.publish("source.wait", { libraryFolder: view });
    } catch {
      // a listener's fault never reaches the probe; nothing is logged
    }
  }

  private startLibraryFolderWatch(lib: Library): void {
    if (this.libraryFolderWatches.has(lib)) return;
    const watchFolder = (process.env.NODE_ENV === "test" ? this.opts.watchLibraryFolder : undefined) ?? watchLibraryFolder;
    // FR-795: each settled probe's answer, for the open library only; a fault here never reaches the probe.
    const onAnswer = (a: FolderAnswer) => {
      try {
        const s = this.session;
        if (s && s.lib === lib) this.onFolderAnswer(s, a);
      } catch {
        // nothing is logged
      }
    };
    const watch = watchFolder(lib.root, () => this.publishLibraryFolder(), { onAnswer });
    this.libraryFolderWatches.set(lib, { watch, goneRun: 0 });
  }

  /** Stops `lib`'s probe (once its close has returned); a folder said silent is then said no longer waited on (if it spoke). */
  private stopLibraryFolderWatch(lib: Library): void {
    const entry = this.libraryFolderWatches.get(lib);
    if (!entry) return;
    this.libraryFolderWatches.delete(lib);
    this.stopKeysTimer(entry);
    entry.watch.stop();
    // Said only if it changes what the screens were told (with another library open, nothing: I1).
    this.publishLibraryFolder();
  }

  // ---- the library's folder gone (FR-795, R759) -------------------------------------------------

  /**
   * One settled probe of the open library's folder. Two "gone" answers in a row and the folder is gone (`folderGone`,
   * once); a "there" or a "no-verdict" answer resets the count; a "there" while gone goes to `onFolderBack`. Never throws.
   */
  onFolderAnswer(s: Session, a: FolderAnswer): void {
    const entry = this.libraryFolderWatches.get(s.lib);
    if (!entry) return;
    if (a.kind === "gone") {
      entry.goneRun++;
      // What was at the place has gone too: a different library is no longer there.
      if (entry.gone?.otherLibrary) {
        delete entry.gone.otherLibrary;
        this.publishLibraryFolder();
      }
      if (entry.goneRun >= 2 && !entry.gone) this.folderGone(s);
      return;
    }
    entry.goneRun = 0;
    if (a.kind === "there" && entry.gone) this.onFolderBack(s);
  }

  /**
   * The open library's folder is gone (R759 1, 3, 4, 5): every write is refused from here on and the heartbeat stops
   * (`markOffline`); every encrypted project is locked through the lock route's own steps (R789); the session's work
   * stops as a close stops it, the session itself kept (T6 reopens it); the imports left paused are kept for the reopen.
   * Said in ONE frame carrying everything that is so (the coordinator's addition 1), never through `publishState`.
   * Nothing is logged with a path or a name.
   */
  private folderGone(s: Session): void {
    const entry = this.libraryFolderWatches.get(s.lib);
    if (!entry || entry.gone) return;
    const gone: NonNullable<LibraryFolderEntry["gone"]> = {};
    entry.gone = gone;
    // Invalidate reads taken before the folder disappeared, including for plain projects and kept keys.
    if (this.session === s) {
      this.warningLockEpoch++;
      this.cachedProjectWarnings = Object.fromEntries(Object.entries(this.cachedProjectWarnings).map(([id, kinds]) =>
        [id, kinds.filter((kind) => kind !== WEB_PAGE_BASIS_BORROWED_WARNING)]));
    }
    // 1. The handle is read-only (offline) at once, synchronously. Not awaited: `markOffline` waits for a heartbeat write
    //    already in progress (R21 T4 review M5), and nothing below waits for that write.
    void markOffline(s.lib).catch(() => {});
    // Media tickets end with the library (R135 2), as at a close.
    this.media.revokeAll();
    // 2. Every encrypted project is locked (one that holds a key is said); a download run held for any project is cut (step 3).
    const projects = s.repo.listProjects();
    const ids = new Set(projects.map((p) => p.id));
    if (this.downloads.memory().some((r) => ids.has(r.projectId))) gone.downloadsStopped = true;
    // R796 (ruling 13, replacing R759's ruling 4): the keys of the projects unlocked at this moment are KEPT in the ring
    // for GONE_KEYS_KEPT_MINUTES (said `projectsKept`); every OTHER encrypted project is locked, so that an unlock in
    // flight is overtaken (R435 a, R789 I1) and no key comes back while the folder is gone. With the time at 0 every
    // encrypted project is locked at once, said `projectsLocked` if one was unlocked (R759's ruling 4 as first built).
    const minutes = this.goneKeysKeptMinutes();
    const encrypted = projects.filter((p) => p.encryption.enabled).map((p) => p.id);
    const unlocked = encrypted.filter((id) => s.repo.isUnlocked(id));
    const kept = minutes > 0 ? new Set(unlocked) : new Set<string>();
    if (kept.size) {
      gone.projectsKept = true;
      entry.kept = kept;
    } else if (unlocked.length) gone.projectsLocked = true;
    for (const id of encrypted) {
      if (kept.has(id)) continue;
      try {
        void this.lockEncryptedNow(s, id, "gone");
      } catch {
        // a project that cannot be found any more has nothing to lock
      }
    }
    if (kept.size && Number.isFinite(minutes)) this.startKeysTimer(s, entry, minutes);
    // 3, 4. The work stops; what was paused is kept to resume when this library is opened again at this place.
    const root = s.lib.root;
    entry.stopping = this.stopSessionWork(s, "gone").then(
      ({ paused }) => {
        if (!paused.length) return;
        const kept = this.pendingResume?.root === root ? this.pendingResume.batches : [];
        this.pendingResume = { root, batches: [...kept, ...paused] };
      },
      (err: unknown) => this.opts.log.warn(errorLogFields(err), "stopping the work when the library's folder went"),
    );
    // 5. Said once, with every key that applies: by now the handle is offline, the keys are locked (each from the moment
    //    it was asked, R386 b) and the download runs cut (the stop's first, synchronous steps). The screens' read-only
    //    state follows in `library.state`.
    this.publishLibraryFolder();
    this.publishState();
  }

  /**
   * A "there" answer while the folder is gone: `library.json` at the place is read. A different library's id is said
   * (`otherLibrary`) and that library is not opened; the same id is opened again (`reopenAfterGone`, T6).
   * One read at a time; nothing is written by the read; nothing is logged.
   */
  onFolderBack(s: Session): void {
    const entry = this.libraryFolderWatches.get(s.lib);
    if (!entry?.gone || entry.reading) return;
    entry.reading = true;
    const seams = this.folderGoneSeams();
    const read = seams.readLibraryJson ?? ((path: string) => readFile(path, "utf8"));
    const setTimer =
      seams.readTimer ??
      ((fire: () => void, ms: number) => {
        const t = setTimeout(fire, ms);
        t.unref();
        return () => clearTimeout(t);
      });
    // R796 (T6 Minor 2): the read is bounded; one that has not answered by then is no verdict (a later "there" reads
    // again). A read stuck in the operating system cannot be cancelled: its late answer is dropped.
    let cancel = () => {};
    const bound = new Promise<"timeout">((r) => (cancel = setTimer(() => r("timeout"), FOLDER_BACK_READ_MS)));
    void (async () => {
      let id: unknown;
      try {
        const text = await Promise.race([read(joinPath(s.lib.root, "library.json")), bound]);
        if (text === "timeout") return; // no verdict on what is there
        id = (JSON.parse(text) as { libraryId?: unknown }).libraryId;
      } catch {
        return; // unreadable: no verdict on what is there
      } finally {
        cancel();
      }
      const gone = entry.gone;
      if (this.session !== s || !gone) return;
      const other = id !== s.lib.id;
      // T6: the same library back in its place is opened again, in full.
      if (!other) {
        void this.reopenAfterGone(s).catch(() => {});
        return;
      }
      if (gone.otherLibrary) return;
      gone.otherLibrary = true;
      this.publishLibraryFolder();
    })()
      .catch(() => {})
      .finally(() => {
        entry.reading = false;
      });
  }

  /**
   * FR-795 (R759 1, 7), T6: the same library is back in its place (its id checked): it is opened again in full, never
   * "online again in place". One at a time. A quiet close (it ends what a close ends — keys, media tickets, move tokens,
   * download runs — and publishes nothing: no `open: false`, the going still said, every request answered S6), then the
   * ordinary open and adoption at the same place: the lock taken again (held by another device: read-only), an
   * interrupted change rolled back and said once, the index checked; the adoption publishes the open state with no
   * `libraryFolder` and resumes the imports kept paused (`pendingResume`). A different library found by the open is not
   * adopted, and neither is anything once a close, a switch or another library's opening has superseded the reopen (its
   * lock is released). A reopen that fails leaves the library closed (`open: false`) and named in `notFound`, for the
   * "Library not found" screen. Never throws; nothing identifying is logged.
   */
  async reopenAfterGone(s: Session): Promise<void> {
    const entry = this.libraryFolderWatches.get(s.lib);
    // One at a time (R796, T6 Minor 4): the quiet close below clears `session` synchronously, so a second "there" meets
    // `this.session !== s` (and `onFolderBack` reads one at a time); `goneReopen` is a second guard of the same rule.
    if (this.goneReopen || this.session !== s || !entry?.gone || this.shuttingDown) return;
    const { root, id: libraryId, name } = s.lib;
    // R801 (ruling 30, changing ruling 17): the time counted from the going is NOT cancelled by the reopen; it covers the
    // carried copies until the hand-over. Already up (between two ticks): the kept keys are locked now, none carried.
    if (entry.keysUp?.()) this.keysTimeUp(s);
    const keysUp = entry.keysUp;
    const { otherLibrary: _other, ...gone } = entry.gone;
    // R796 (ruling 16): the kept keys are copied out of the old session's ring before its quiet close (which zeroes the
    // ring); a key being locked is hidden by the ring and not carried. The old session's timer gives way to the reopen's.
    this.stopKeysTimer(entry);
    const carried = new Map<string, { keyId: string; key: Buffer }>();
    for (const id of entry.kept ?? []) {
      try {
        const keyId = s.repo.getProject(id).encryption.keyId;
        const key = keyId ? s.ring.get(keyId) : undefined;
        if (keyId && key) carried.set(id, { keyId, key: Buffer.from(key) });
      } catch {
        // a project that cannot be found any more has no key to carry
      }
    }
    entry.kept = undefined;
    // A quiet close holds a public state frame while keys are carried. Keep private warnings out of that snapshot.
    const publicWarnings = Object.fromEntries(Object.entries(this.cachedProjectWarnings).map(([id, kinds]) =>
      [id, kinds.filter((kind) => !privateProjectWarning(kind))]));
    const run: GoneReopen = { superseded: false, gone, state: { ...this.libraryState(), projectWarnings: publicWarnings }, carried, unlocked: new Set(), lockAsked: new Set() };
    this.goneReopen = run;
    if (keysUp && carried.size) run.keysTimer = this.everyKeysTick(keysUp, () => this.carriedTimeUp(run));
    this.folderGoneSeams().onKeysCarried?.([...carried.values()].map((c) => c.key));
    const dropped = () => run.superseded || this.shuttingDown;
    run.done = (async () => {
      try {
        run.closing = this.closeLibrary({ quiet: true });
        await run.closing;
        if (dropped()) return;
        const lib = await this.openLibrary(root, () => !dropped());
        if (dropped()) {
          await lib.close().catch(() => {});
          return;
        }
        if (lib.id !== libraryId) {
          await lib.close().catch(() => {});
          throw new Error("another library is at the library's place");
        }
        this.roots.add(lib.root);
        const adopted = await this.adopt(lib, { stillWanted: () => !dropped(), unlockCarried: (repo) => this.unlockCarried(run, repo) });
        // R801 (general review Minor 3): the keys went in before `activate`, which has already started for these projects
        // what an unlock starts (Find, the scheduled backups with the destruction retry, the look-up holds and the
        // look-up-again pass, and, with the worker attached, its jobs and the transcription lists). Only what it has not
        // done runs now: without a worker, the transcription list's loop, as the unlock route starts it.
        if (this.session === adopted && !adopted.workerClient) {
          for (const id of run.unlocked) if (adopted.repo.isUnlocked(id)) this.transcriptionList.kick(adopted, id);
        }
      } catch (err) {
        if (dropped()) return; // superseded meanwhile: nothing to report
        this.goneReopen = undefined;
        this.notFound = { libraryId, name };
        this.opts.log.warn(errorLogFields(err), "the library could not be opened again when its folder was back");
        this.publishLibraryFolder();
        this.publishState();
      } finally {
        // R796 (ruling 17): no carried copy outlives the reopen, whatever its end.
        this.dropCarried(run);
        if (this.goneReopen === run) this.goneReopen = undefined;
      }
    })();
    this.goneReopenDone = run.done;
    await run.done;
  }

  /** R796 (ruling 13): how long the keys are kept after the folder went, in minutes (the constant; a test may override it). */
  private goneKeysKeptMinutes(): number {
    const m = this.folderGoneSeams().keysKeptMinutes ?? GONE_KEYS_KEPT_MINUTES;
    return Number.isNaN(m) || m < 0 ? 0 : m;
  }

  /**
   * R796 (ruling 13): ONE timer per going. It ticks every LIBRARY_PROBE_EVERY_MS and compares the service's wall clock
   * (`opts.now`) with the going's time plus the minutes kept, so that a machine that slept through the time locks the
   * kept keys on its first tick after waking. Cancelled when the time is up, at the last kept key's lock, when a reopen
   * begins, and at every close.
   */
  private startKeysTimer(s: Session, entry: LibraryFolderEntry, minutes: number): void {
    this.stopKeysTimer(entry);
    // R801 (ruling 30): up when the wall clock has reached the deadline (a machine that slept locks on waking), OR reads
    // earlier than at the going (set back; by more than KEYS_WALL_CLOCK_BACK_TOLERANCE_MS, keys review M5), OR the
    // monotonic clock says the minutes have passed — whichever comes first.
    const ms = minutes * 60_000;
    const clock = this.keysClock();
    const wallAt = this.opts.now().getTime();
    const monoAt = clock.now();
    entry.keysUp = () => {
      const wall = this.opts.now().getTime();
      return wall >= wallAt + ms || wall < wallAt - KEYS_WALL_CLOCK_BACK_TOLERANCE_MS || clock.now() - monoAt >= ms;
    };
    entry.keysTimer = this.everyKeysTick(entry.keysUp, () => this.keysTimeUp(s));
  }

  /** The keys' clock (a test's manual one, else an unref'd timer). */
  private keysClock(): Pick<FolderWatchClock, "setInterval" | "clearInterval" | "now"> {
    return (
      this.folderGoneSeams().keysClock ?? {
        now: () => performance.now(),
        setInterval: (fn: () => void, ms: number) => {
          const t = setInterval(fn, ms);
          t.unref();
          return t;
        },
        clearInterval: (h: unknown) => clearInterval(h as NodeJS.Timeout),
      }
    );
  }

  /** Every LIBRARY_PROBE_EVERY_MS: `then` once `up` says the time is up. Returns the cancel. */
  private everyKeysTick(up: () => boolean, then: () => void): () => void {
    const clock = this.keysClock();
    const handle = clock.setInterval(() => {
      try {
        if (up()) then();
      } catch {
        // nothing is logged; the next tick tries again
      }
    }, LIBRARY_PROBE_EVERY_MS);
    return () => clock.clearInterval(handle);
  }

  /** R801 (ruling 30): the reopen's carried copies are zeroed and forgotten, and its share of the time limit ends. */
  private dropCarried(run: GoneReopen): void {
    run.keysTimer?.();
    run.keysTimer = undefined;
    for (const c of run.carried.values()) c.key.fill(0);
    run.carried.clear();
  }

  /**
   * R801 (ruling 30, keys review I3): every project carried or already handed over is asked to lock (not handed over
   * after this), every carried copy is zeroed, and, once the new repository exists, each is locked through the
   * repository's own lock: one handed over into the new, not-yet-adopted ring is hidden at once and wiped at once, or as
   * soon as a write of the app's own that holds it returns (R379, R386 b); an unlock in flight is overtaken (R435 a).
   * Run when the time runs out during the reopen and when the reopen is superseded.
   */
  private lockCarried(run: GoneReopen): void {
    for (const id of [...run.carried.keys(), ...run.unlocked]) run.lockAsked.add(id);
    this.dropCarried(run);
    if (run.repo) for (const id of run.lockAsked) void run.repo.lockProject(id).catch(() => {});
  }

  /**
   * R801 (ruling 30): the time ran out during the reopen, before the hand-over: every carried copy is zeroed at once,
   * a project whose unlock by key is under way in the new repository is locked there (the lock overtakes it, R435 a), and
   * the frame says `projectsLocked`. The reopen goes on and hands nothing over.
   */
  private carriedTimeUp(run: GoneReopen): void {
    this.lockCarried(run);
    delete run.gone.projectsKept;
    run.gone.projectsLocked = true;
    this.publishLibraryFolder();
  }

  private stopKeysTimer(entry: LibraryFolderEntry): void {
    const stop = entry.keysTimer;
    entry.keysTimer = undefined;
    stop?.();
  }

  /**
   * R796 (ruling 15): the time ran out with the folder still gone: every kept key is wiped through the lock's own steps
   * (`lockEncryptedNow(…, "gone")`: R379 and R386 b unchanged), and ONE frame says `projectsLocked` without `projectsKept`.
   */
  private keysTimeUp(s: Session): void {
    const entry = this.libraryFolderWatches.get(s.lib);
    if (!entry) return;
    if (this.session !== s || !entry.gone || !entry.kept?.size) {
      this.stopKeysTimer(entry);
      entry.kept = undefined;
      return;
    }
    this.lockKeptKeys(s);
    delete entry.gone.projectsKept;
    entry.gone.projectsLocked = true;
    this.publishLibraryFolder();
    this.publishState();
  }

  /**
   * R796 (ruling 15), R801: every key kept while `s`'s folder is gone is locked through the lock's own steps
   * (`lockEncryptedNow(…, "gone")`: hidden at once, wiped as soon as no write of the app's own holds it, R379, R386 b),
   * and the time's timer ends. Publishes nothing. Run at the time's end and as the first step of every close.
   */
  private lockKeptKeys(s: Session | undefined): void {
    const entry = s && this.libraryFolderWatches.get(s.lib);
    if (!s || !entry) return;
    this.stopKeysTimer(entry);
    const kept = entry.kept;
    entry.kept = undefined;
    for (const id of kept ?? []) {
      try {
        void this.lockEncryptedNow(s, id, "gone");
      } catch {
        // a project that cannot be found any more has nothing to lock
      }
    }
  }

  /**
   * R796 (ruling 14): a lock asked while the folder is gone, for an encrypted project of the open library. Every other
   * request is answered S6, but a lock needs no disk: a kept key is wiped at once (between write turns: R379), a locked
   * project is locked again as a lock of a locked project is today; the answer is a lock's. When the last kept key is
   * locked so, `projectsKept` goes (one frame) and the time's timer with it. False when this is not such a lock.
   */
  lockWhileGone(id: string): boolean {
    const s = this.session;
    if (!s) {
      // During the reopen (from its quiet close to the adoption): a carried key is wiped and not handed over; one already
      // handed over is locked in the new repository (a lock overtakes an unlock in flight, R435 a).
      const run = this.goneReopen;
      if (!run || !(run.carried.has(id) || run.unlocked.has(id))) return false;
      run.lockAsked.add(id);
      const c = run.carried.get(id);
      if (c) {
        c.key.fill(0);
        run.carried.delete(id);
      }
      if (run.repo) void run.repo.lockProject(id).catch(() => {});
      // R801 (general review Minor 2): the last carried key locked: `projectsKept` goes at once (one frame).
      if (!run.carried.size && ![...run.unlocked].some((u) => !run.lockAsked.has(u)) && run.gone.projectsKept) {
        run.keysTimer?.();
        run.keysTimer = undefined;
        delete run.gone.projectsKept;
        this.publishLibraryFolder();
      }
      return true;
    }
    const entry = this.libraryFolderWatches.get(s.lib);
    if (!entry?.gone) return false;
    let encrypted: boolean;
    try {
      encrypted = s.repo.getProject(id).encryption.enabled;
    } catch {
      return false; // not a project of this library: answered S6 as every request
    }
    if (!encrypted) return false;
    void this.lockEncryptedNow(s, id, "gone");
    if (entry.kept?.delete(id) && entry.kept.size === 0) {
      entry.kept = undefined;
      this.stopKeysTimer(entry);
      delete entry.gone.projectsKept;
      this.publishLibraryFolder();
    }
    this.publishState();
    return true;
  }

  /** The test seams of a library's folder gone (R47: honoured only when NODE_ENV is exactly "test"). */
  private folderGoneSeams(): FolderGoneSeams {
    return (process.env.NODE_ENV === "test" ? this.opts.folderGone : undefined) ?? {};
  }

  /**
   * R796 (T6 I2): from the reopen's quiet close to its adoption there is no session; `GET /libraries` names the library
   * being opened again as it was when the reopen began (read-only, offline), never nothing (a screen would go to the
   * chooser). Undefined when no such reopen runs.
   */
  libraryBeingReopened(): { libraryId: string; name: string; mode: "read-only"; readOnlyReason: "offline" } | undefined {
    const run = this.goneReopen;
    if (this.session || !run) return undefined;
    const { libraryId, name } = run.state as { libraryId?: unknown; name?: unknown };
    if (typeof libraryId !== "string" || typeof name !== "string") return undefined;
    return { libraryId, name, mode: "read-only", readOnlyReason: "offline" };
  }

  /**
   * R796 (T5's second look): the move's "not moved" path on a session whose folder is gone: what the move paused and
   * stopped is NOT started on it (it would only fail on the offline handle); it waits for the library opened again at
   * this place (`activate` resumes it there). Returns whether it was kept so.
   */
  keepForReopenIfGone(s: Session, paused: Array<{ projectId: string; batchId: string }>): boolean {
    if (!this.libraryFolderWatches.get(s.lib)?.gone) return false;
    const root = s.lib.root;
    const kept = this.pendingResume?.root === root ? this.pendingResume.batches : [];
    this.pendingResume = { root, batches: [...kept, ...paused] };
    return true;
  }

  /**
   * R796 (ruling 16): the adoption's hand-over, before the library is said open: each carried key unlocks its project in
   * the new repository through the engine's unlock by key (checked against the project on disk now); one that does not
   * fit, or that a lock overtook, leaves the project locked, with nothing said. Each copy is zeroed once used.
   */
  private async unlockCarried(run: GoneReopen, repo: Repo): Promise<void> {
    run.repo = repo;
    for (const [id, c] of run.carried) {
      try {
        if (run.superseded || this.shuttingDown || run.lockAsked.has(id)) continue;
        await repo.unlockProjectWithKey(id, c.keyId, c.key);
        run.unlocked.add(id);
      } catch {
        // does not fit the project on disk, or a lock overtook it: the project stays locked; nothing is logged
      } finally {
        c.key.fill(0);
        run.carried.delete(id);
      }
    }
    // The hand-over has happened (the session is set next, with no wait between): the time limit no longer applies.
    this.dropCarried(run);
  }

  /**
   * What an unlock starts once the key is in the ring (the unlock route's steps, R142, R99 I7, R566 (4), R600 I1): the
   * project's pending viewing proxies, OCR and worker jobs, its transcription list, Find, its daily backup, and the
   * look-up-again pass after the holds are carried.
   */
  async afterUnlock(s: Session, id: string): Promise<void> {
    this.resumeProject(s, id, { workerJobs: true });
    // Its scheduled checks are read again; the first no sooner than 2 minutes from now (downloads stay as they are).
    this.profileChecks.projectOpened(id);
    // Its transcription list carries on by itself (whole channels, R669: nothing leaves the Mac); downloads do not.
    this.transcriptionList.kick(s, id);
    this.resumeFind(s, id); // Find and acquire (Task F5): its queue goes on (the runner waits for the index itself)
    this.startWork("backup", async () => {
      await this.runScheduledBackups(id);
    });
    // Decision 31 (c), R566 (4): a locked project's left-out lookups waited for its unlock; the automatic pass runs now,
    // after the holds its entries keep are carried to the lookup client (R600 I1).
    await this.carryLookUpHolds(s, [id]);
    this.startLookUpAgain([id]);
  }

  /** Whether a reopen begun by the folder back in its place is under way (diagnostics, tests). */
  folderBackRunning(): boolean {
    return this.goneReopen !== undefined;
  }

  /** Settles once the reopen begun by the folder back in its place, if any, has ended (diagnostics, tests). */
  async folderBackSettled(): Promise<void> {
    await this.goneReopenDone;
  }

  /** Settles once every stop the folder's going began has ended (diagnostics, tests). */
  async folderGoneSettled(): Promise<void> {
    await Promise.allSettled([...this.libraryFolderWatches.values()].map((e) => e.stopping));
  }

  /**
   * An encrypted project is locked at once (R386 b; R379: the key is wiped when the change being saved, if any, ends): the
   * lock route's own steps, factored here (FR-795) so that the folder's going locks through them too. `"gone"` publishes
   * no frame of the folder's: the going says it once, with everything (`folderGone`). Throws, synchronously, for a
   * project that does not exist. Returns the lock's promise (it never rejects).
   */
  lockEncryptedNow(s: Session, id: string, why: "lock" | "gone"): Promise<void> {
    // Find and acquire (Task F5) stops for an encrypted project BEFORE its key is dropped: nothing more is written.
    if (s.repo.getProject(id).encryption.enabled) this.stopFind(s, id);
    // R386 b: the project counts as locked for every read and every new change from here on (the list says so
    // too); the key itself is wiped when the change being saved, if any, ends (R379): the answer does not wait.
    const locking = s.repo.lockProject(id).catch(() => {});
    if (s.repo.getProject(id).encryption.enabled && this.session === s) {
      this.warningLockEpoch++;
      const kinds = this.cachedProjectWarnings[id];
      if (kinds?.some(privateProjectWarning)) {
        this.cachedProjectWarnings = { ...this.cachedProjectWarnings, [id]: kinds.filter((kind) => !privateProjectWarning(kind)) };
      }
    }
    // FR-786: while the library's folder does not answer, a lock that waits on it is said (`lockWaiting`), and said
    // again once it has ended. Published directly, and only when it changes what the screens were told (Minor 8).
    if (why === "lock") {
      this.publishLibraryFolder();
      void locking.finally(() => this.publishLibraryFolder());
    }
    // Its recordings stop playing: media tickets end with the key (R135 2).
    this.media.revokeProject(id);
    // Nothing looked up for an encrypted project stays in memory once it is locked (R30, R50),
    // nor what it was capturing: its running captures end now, for good (Task 63 I3). A project that
    // is not encrypted has nothing to lock, and its captures run on.
    s.http.purgeSensitive();
    if (s.repo.getProject(id).encryption.enabled) {
      this.endCaptures(id, "lock");
      // Its download runs too, the one downloading and those waiting their turn: cut and forgotten, nothing
      // more written or published; after the unlock they are shown interrupted, with Resume downloads (R669).
      this.downloads.stopProject(id, "lock");
      // Its scheduled checks: nothing of them stays in memory, a check going records nothing more (R30, R50).
      this.profileChecks.forgetProject(id);
      this.transcriptions.forgetProject(id); // what it was transcribing too (Task 62 R1-2); its journal keeps the run
      // Its transcription list's loop ends at once; the transcription in hand runs again at the unlock (R142).
      this.transcriptionList.stopProject(id);
      this.updateKeepAwake();
    }
    // Every window must drop private content before the lock route waits for jobs.
    if (why === "lock" && this.session === s) this.publishState(s.repo.getProject(id).encryption.enabled ? s : undefined);
    return locking;
  }

  /**
   * FR-828 point 4 (stage 3; the owner's decision of 8 December 2026, amending R386 b for the lock route's answer only):
   * resolves once every job process of the ENCRYPTED project has exited and every run of its jobs (any kind) has
   * settled, at most LOCK_SETTLE_BOUND_MS after `at` (a `performance.now()` reading the route takes before the lock's own
   * steps). The time left is read once, from the monotonic clock, and is never more than the bound; both waits and one
   * timer of its own start at that instant, so a change of the machine's clock during the wait moves nothing. Only that
   * project's work. At once without a worker client, and for a project that is not encrypted (its lock cuts nothing).
   * Never rejects.
   */
  async lockSettled(s: Session, id: string, at: number): Promise<void> {
    const c = s.workerClient;
    if (!c) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (!s.repo.getProject(id).encryption.enabled) return;
      const left = Math.min(LOCK_SETTLE_BOUND_MS, Math.max(0, LOCK_SETTLE_BOUND_MS - (performance.now() - at)));
      const until = Date.now() + left;
      await Promise.race([Promise.all([c.processesEnded(id, until), c.settledFor(id, until)]), new Promise<void>((r) => (timer = setTimeout(r, left)))]);
    } catch {
      // never in the product: both waits resolve at the deadline at the latest and never reject (a stand-in client may
      // lack them; an unknown project lands here too): the lock's answer never fails
    } finally {
      clearTimeout(timer);
    }
  }

  /** FR-783: the wait of the open library's change in progress, as the screens are told it (null when none). */
  sourceWaitOf(s: Session): SourceWaitView | null {
    const w = s.repo.sourceWait();
    return w ? this.sourceWaitView(s, w) : null;
  }

  /**
   * FR-783 (R735 6): what a screen is told of a wait: the project's name (as the project list shows it, locked projects
   * included) and the last name of the file's folder only — never the path, never the file's name. The folder is left
   * out while the project is encrypted and locked, or a lock of it is pending, and for a file inside the library's own
   * folder (a capture's or Zotero's own copy). Computed afresh each time from the engine's wait: the service keeps
   * nothing of it, and nothing of it is logged. R752 M5: a wait whose project the list no longer has (it could vanish
   * only if a project were taken out of the library while a change of it runs) is not said at all — no made-up name.
   */
  private sourceWaitView(s: Session, w: SourceWait): SourceWaitView | null {
    const project = s.repo.listProjects().find((p) => p.id === w.projectId)?.name;
    if (project === undefined) return null;
    const view: SourceWaitView = { id: w.id, projectId: w.projectId, project, stopping: w.stopping };
    const folder = this.waitFolderShown(s, w) ? basename(dirname(w.path)) : "";
    return folder ? { ...view, folder } : view;
  }

  private waitFolderShown(s: Session, w: SourceWait): boolean {
    try {
      // R752 I1, M4: a lock asked and pending counts as locked — inside the waiting change's turn (where the wait's timer
      // runs) the key is still visible to `isUnlocked`. `lockPending` only reads (`lockStopOf` would create a stop).
      if (!s.repo.isUnlocked(w.projectId) || s.repo.lockPending(w.projectId)) return false;
    } catch {
      return false; // the project is gone: nothing more is said of it
    }
    // R752 M6: lexical, not through the real path. No case reaches a difference today: attach copies through the file's
    // real path, and captures and Zotero copy by paths made from the library's root.
    const inside = (root: string) => {
      const rel = relative(resolvePath(root), resolvePath(w.path));
      return rel === "" || (rel.split(pathSep)[0] !== ".." && !isAbsolute(rel));
    };
    // The app's private folder too (decision 38 b): a copy there is the app's own, as one in the library's folder was.
    return ![s.lib.root, ...this.roots, ...privateFolders()].some(inside);
  }

  private cachedNotices: DeviceNotice[] = [];

  /** This computer's notices as last read (refreshNotices). */
  get notices(): DeviceNotice[] {
    return this.cachedNotices;
  }
  private noticesUnreadableLogged = false;

  /**
   * Reads this computer's device-level notices again (Task 68). A notices file that cannot be read
   * shows none, and the log says so once, in plain words without a path; nothing is written.
   */
  async refreshNotices(): Promise<void> {
    try {
      this.cachedNotices = await readDeviceNotices(this.deps.appConfigDir);
      this.noticesUnreadableLogged = false;
    } catch (err) {
      if (!(err instanceof AppSettingUnreadableError)) throw err;
      this.cachedNotices = [];
      if (!this.noticesUnreadableLogged) this.opts.log.warn({}, "The app's list of notices on this computer could not be read, so none are shown.");
      this.noticesUnreadableLogged = true;
    }
  }

  /** A lock invalidates all earlier reads, however they finish. Within an epoch the newest completed read wins. */
  private warningLockEpoch = 0;
  private warningRead = 0;
  private committedWarningRead = 0;
  private cachedProjectWarnings: Record<string, string[]> = {};
  private cachedBackupFailures: Record<string, BackupFailure> = {};
  private cachedPendingRemovals: Record<string, PendingRemoval[]> = {};
  private cachedOldCopies: Record<string, DestructionOldCopiesState> = {};

  /**
   * What the researcher's screen is told of the old copies behind `destruction-old-copies-pending`
   * (R409 d): each by the date of its move, its place when this computer's list knows it, and
   * whether the app can still delete it (its offer is open AND this service holds its token).
   */
  private async oldCopiesState(s: Session, projectId: string): Promise<DestructionOldCopiesState> {
    const behind = await oldCopiesBehindWarning(s.repo, projectId).catch(() => ({ destructions: [] as DestructionOldCopiesPending[], unchecked: true, oldCopies: [] }));
    const move = this.pendingMove();
    const oldCopies: DestructionOldCopy[] = behind.oldCopies.map((c) => ({
      ...(c.movedOn ? { movedOn: c.movedOn } : {}),
      ...(c.place ? { place: c.place } : {}),
      // FR-1152: after a split the place is the project's folder; the app's deletion is of the whole old folder's move.
      canDelete: c.offerOpen && !!move && resolvePath(move.oldRoot) === (c.root ?? c.place),
    }));
    const unchecked = behind.unchecked;
    return { message: oldCopiesPendingText({ oldCopies, ...(unchecked ? { unchecked: true } : {}) }), destructions: behind.destructions, oldCopies, ...(unchecked ? { unchecked: true as const } : {}) };
  }

  /** The open library's way into its write queue, for a check that confirms a finding there (FR-420, R469 b). */
  writeQueueTurn(s: Session): <T>(fn: () => Promise<T>) => Promise<T> {
    return writeQueueTurn(s.repo);
  }

  /**
   * FR-942: whether a turn of the library's write queue comes within `ms`, every change queued before it having ended
   * (a turn refused because the library was closed comes too: those before it have ended as well).
   */
  private async writeTurnWithin(s: Session, ms: number): Promise<boolean> {
    try {
      const turn = this.writeQueueTurn(s)(async () => true).catch(() => true);
      return (await withTimeout(turn, ms)) === true;
    } catch {
      return false;
    }
  }

  /** FR-947: what `look` finds in a turn of the library's write queue; undefined when none comes in time (or the library was closed). */
  async lookInWriteTurn<T>(s: Session, look: () => Promise<T>): Promise<T | undefined> {
    return withTimeout(this.writeQueueTurn(s)(look), PLAN_TURN_MS).catch(() => undefined);
  }

  integrityWarnings(
    s: Session,
    names = new Map(s.repo.listProjects().map((p) => [p.id, p.name])),
  ): Array<{ projectId: string; project: string; kind: string; detail: string; state?: IncompleteRollback; keptId?: string; count?: number; place?: string }> {
    return [
      ...s.repo.integrityWarnings.map((w) => ({
        projectId: w.projectId,
        project: w.projectId === "*" ? "library" : (names.get(w.projectId) ?? "a project"),
        kind: w.kind,
        detail: scrubPaths(w.detail, this.roots),
        // FR-736: an undo not complete says its state (never its paths here: those are for the list only, R503 d).
        ...(w.rollback ? { state: w.rollback } : {}),
        // FR-729: kept with the library until dismissed (POST /libraries/recovery-warnings/:id/dismiss).
        ...(w.keptId ? { keptId: w.keptId } : {}),
        // FR-803 (R796): the folder of a project whose record is damaged (R798 3: or cannot be opened), by its name, for
        // its sentence on the screen (the researcher's own text, shown as theirs; never logged).
        ...((w.kind === "project-record-damaged" || w.kind === "project-record-unreadable") && w.file?.startsWith("Projects/") ? { place: w.file.slice("Projects/".length) } : {}),
      })),
      ...(s.sessionWarnings ?? []).map((w) => ({
        projectId: w.projectId ?? "*",
        project: w.projectId === undefined ? "library" : (names.get(w.projectId) ?? "a project"),
        kind: w.kind,
        detail: scrubPaths(w.detail, this.roots),
        ...(w.count !== undefined ? { count: w.count } : {}),
        // The old copy's place, for its sentence on the screen (R583 M5): the researcher's own path, shown as theirs.
        ...(w.place !== undefined ? { place: w.place } : {}),
      })),
    ];
  }

  /** The projects' standing warnings (backup failed, deletion records unreadable), by project id. */
  async projectWarnings(s: Session): Promise<Record<string, string[]>> {
    if (this.session !== s) return {};
    const epoch = this.warningLockEpoch;
    const read = ++this.warningRead;
    const out: Record<string, string[]> = {};
    const failures: Record<string, BackupFailure> = {};
    const waiting: Record<string, PendingRemoval[]> = {};
    const copies: Record<string, DestructionOldCopiesState> = {};
    for (const p of s.repo.listProjects()) {
      out[p.id] = await projectWarnings(s.repo, p.id).catch(() => []);
      const f = out[p.id]!.includes("backup-failed") ? await backupFailure(s.repo, p.id).catch(() => undefined) : undefined;
      if (f) failures[p.id] = { ...f, reason: scrubPaths(f.reason, this.roots) };
      const w = out[p.id]!.includes("destruction-backups-pending") ? await this.pendingRemovals(s, p.id) : [];
      if (w.length) waiting[p.id] = w;
      if (out[p.id]!.includes(DESTRUCTION_OLD_COPIES_PENDING_WARNING)) {
        copies[p.id] = await this.oldCopiesState(s, p.id);
      }
    }
    if (this.session !== s) return {};
    if (epoch !== this.warningLockEpoch || read < this.committedWarningRead) return this.cachedProjectWarnings;
    this.committedWarningRead = read;
    this.cachedProjectWarnings = out;
    this.cachedBackupFailures = failures;
    this.cachedPendingRemovals = waiting;
    this.cachedOldCopies = copies;
    return out;
  }

  /** Which backups still wait to be removed after a destruction in the project, and why (R147), as the interface is told: path-scrubbed. */
  private async pendingRemovals(s: Session, projectId: string): Promise<PendingRemoval[]> {
    const w = await backupsAwaitingRemoval(s.repo, projectId).catch((): PendingRemoval[] => []);
    return w.map((x) => (x.reason ? { ...x, reason: scrubPaths(x.reason, this.roots) } : x));
  }

  /**
   * FR-701 (i): the open library's integrity warnings as last published. A change whose own undo fails during a request
   * raises its warning in the engine while the request fails; `publishIfWarningsChanged` then publishes the state, so the
   * main screen's banner (which follows `library.state`) shows the warning that the refusal of every later write points to.
   */
  private publishedWarnings = "";

  private warningsMark(s: Session): string {
    return s.repo.integrityWarnings.map((w) => [w.projectId, w.kind, w.rollback ?? "", w.keptId ?? "", w.detail].join("\u0000")).join("\n");
  }

  /** FR-701 (i): publishes the library's state when its integrity warnings changed since it was last published. */
  publishIfWarningsChanged(): void {
    const s = this.session;
    if (s && this.warningsMark(s) !== this.publishedWarnings) this.publishState();
  }

  /**
   * R778 M4: as `publishIfWarningsChanged`, at the end of work that runs outside any request (background work, a Zotero
   * sync's link, a watched folder's intake), so the main screen is told when the undo of one of its changes failed. Never
   * in the way of that work's own end.
   */
  publishIfWarningsChangedQuietly(): void {
    try {
      this.publishIfWarningsChanged();
    } catch {
      // the next publish carries it
    }
  }

  /** On an access change, invalidate every window synchronously, even if the warnings
   * or notices read stalls. Only send a follow-up if the refreshed state differs. */
  publishState(accessChanged?: Session): void {
    const s = this.session;
    if (accessChanged && (s !== accessChanged || accessChanged.closing.signal.aborted || isClosed(accessChanged.lib))) return;
    this.publishedWarnings = s ? this.warningsMark(s) : "";
    if (!s) {
      this.cachedProjectWarnings = {};
      this.cachedBackupFailures = {};
      this.cachedPendingRemovals = {};
      this.cachedOldCopies = {};
      this.events.publish("library.state", this.libraryState());
      return;
    }
    const immediate = accessChanged ? this.libraryState() : undefined;
    if (immediate) this.events.publish("library.state", immediate);
    this.track(
      Promise.all([this.projectWarnings(s), this.refreshNotices()]).then(() => {
        if (this.session !== s || (immediate && (s.closing.signal.aborted || isClosed(s.lib)))) return;
        const current = this.libraryState();
        if (!immediate || !isDeepStrictEqual(immediate, current)) this.events.publish("library.state", current);
      }),
      "library state",
    );
  }

  // ---- daily backups (R90 b, R96) --------------------------------------------------------

  /** One pass of the backup scheduler: every project whose automatic backup is due is backed up. */
  async runScheduledBackups(onlyProjectId?: string): Promise<BackupRun[]> {
    const s = this.session;
    if (!s || s.lib.mode !== "read-write" || this.startsHeld || this.shuttingDown) return [];
    const out: BackupRun[] = [];
    let retried = false;
    for (const p of s.repo.listProjects()) {
      if (onlyProjectId && p.id !== onlyProjectId) continue;
      // A destruction whose backups could not all be removed is retried on every pass (R138 e, N1):
      // at open, at unlock and hourly, until the audit log records every listed backup as gone
      // (R147). Never for a locked project: nothing of it can be read or recorded.
      if (s.repo.isUnlocked(p.id)) {
        const worked = await resumeDestruction(s.repo, p.id).catch((err: unknown) => {
          this.opts.log.warn(errorLogFields(err), "resuming a destruction failed");
          return ["failed"];
        });
        // A pass that only observes (the files and the audit log disagree) tries nothing, yet may
        // change what stands behind the warning: the interface is told whenever that is no longer
        // what it was last told.
        if (worked.length || !isDeepStrictEqual(await this.pendingRemovals(s, p.id), this.cachedPendingRemovals[p.id] ?? [])) retried = true;
        // So may what stands behind `destruction-old-copies-pending` (R379: an old copy deleted by hand, a list read again).
        const copies = await oldCopiesAwaitingDeletion(s.repo, p.id).catch((): DestructionOldCopiesPending[] => []);
        if (!isDeepStrictEqual(copies, this.cachedOldCopies[p.id]?.destructions ?? [])) retried = true;
      }
      if (p.backups?.automatic === false) continue;
      try {
        if (s.settling) {
          const [last] = await listBackups(s.repo, p.id);
          if (this.opts.now().getTime() - Date.parse(last?.createdAt ?? p.createdAt) <= BACKUP_OVERDUE_MS) continue;
        }
        // R551 I2: a close that begins meanwhile cancels it: nothing made, nothing recorded (it could not run now).
        const r = await backupIfDue(s.repo, p.id, this.opts.now(), { signal: s.closing.signal });
        out.push({ projectId: p.id, ok: true, backedUp: r !== null });
        if (r) this.events.publish("job.progress", { kind: "backup", projectId: p.id, ok: true });
      } catch (err) {
        // Kept as the project's warning `backup-failed` by the library; surfaced here too.
        out.push({ projectId: p.id, ok: false, backedUp: false, error: this.describe(err) });
        this.events.publish("job.progress", { kind: "backup", projectId: p.id, ok: false, error: eventError(err, this.roots) });
      }
    }
    if (out.length || retried) this.publishState();
    return out;
  }

  private startBackupScheduler(s: Session): void {
    this.stopBackupScheduler();
    const t = setInterval(
      () =>
        this.startWork("backup", async () => {
          await this.runScheduledBackups();
        }),
      this.opts.backupCheckMs,
    );
    t.unref?.();
    this.backupTimer = t;
    if (!s.settling) return;
    this.settleTimer = setTimeout(() => {
      s.settling = false;
      this.startWork("backup", async () => {
        await this.runScheduledBackups();
      });
      this.startLookUpAgain();
    }, SETTLE_MS);
    this.settleTimer.unref?.();
  }

  stopBackupScheduler(): void {
    if (this.backupTimer) clearInterval(this.backupTimer);
    this.backupTimer = undefined;
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = undefined;
  }

  // ---- "Look up again" (decision 31 (c); R566 3, 4, 5; R577 i, iv) --------------------------

  /**
   * Starts the automatic pass as registered work of the session (`idle()` waits for it, a move's quiesce drains it): at
   * the opening, at an unlock, and on the quiet timer. One pass at a time: asked for while one runs, another runs once
   * that one has ended (so an unlock during a pass is not missed). Read-write libraries only.
   */
  startLookUpAgain(projectIds?: readonly string[]): void {
    const s = this.session;
    if (!s || s.settling || s.lib.mode !== "read-write" || this.startsHeld || this.shuttingDown || s.closing.signal.aborted) return;
    if (this.lookUpPass) {
      // R600 m6: asked for while a pass runs — a timer tick is dropped (that pass is taking what is due); an unlock's
      // project is taken by a pass of its own entries only, once this pass has ended.
      for (const p of projectIds ?? []) this.lookUpPassFor.add(p);
      return;
    }
    this.lookUpPass = this.startWork("lookup-again", async (ctl) => {
      try {
        await s.holdsCarried; // R600 I1: the holds carried over the opening first
        await this.runLookUpAgain(ctl, projectIds);
        while (this.lookUpPassFor.size && !ctl.stopping) {
          const next = [...this.lookUpPassFor];
          this.lookUpPassFor.clear();
          await this.runLookUpAgain(ctl, next);
        }
      } finally {
        this.lookUpPass = undefined;
        this.lookUpPassFor.clear();
      }
    });
  }

  /**
   * Decision 31 (c), R600 I1 (R411, choice 31c-3): the session's lookup client keeps a service's hold in memory only, so
   * at an opening (and at an unlock, for that project) the hold is carried over from the entries: for each service, the
   * latest time kept (the library's `keptNotBefore`: a wrong clock's time is not kept) among the readable projects'
   * not-yet-answered asked-to-wait lookups that is still ahead; the client holds that service's host until then (capped
   * at its longest hold; a hold it already has is never shortened). A project that cannot be read is skipped.
   */
  async carryLookUpHolds(s: Session, projectIds?: readonly string[]): Promise<void> {
    if (s.lib.mode !== "read-write" || !s.bulk) return;
    const now = this.opts.now().getTime();
    const latest = new Map<string, number>();
    for (const p of projectIds ?? s.repo.listProjects().map((x) => x.id)) {
      if (!s.repo.isUnlocked(p)) continue;
      let items: Awaited<ReturnType<BulkImport["listProjectReview"]>>["items"];
      try {
        items = (await s.bulk.listProjectReview(p)).items;
      } catch (err) {
        this.opts.log.warn(errorLogFields(err), "looking up again: the review queue could not be read");
        continue;
      }
      for (const e of items) {
        for (const l of e.leftOut ?? []) {
          // Asked to wait (not failed outright) and not answered ("found", "nothing").
          if (l.why === "failed" || l.outcome === "found" || l.outcome === "nothing") continue;
          const t = keptNotBefore(l, now);
          if (t === undefined || t <= now) continue;
          for (const svc of l.services) latest.set(svc, Math.max(latest.get(svc) ?? 0, t));
        }
      }
    }
    for (const [svc, t] of latest) {
      const host = (PROVIDER_HOSTS as Record<string, string>)[svc];
      if (host) s.http.holdUntil(host, t);
    }
  }

  /**
   * One automatic pass (R566 3): for each unlocked project of the open read-write library, the entries `dueLookUps`
   * lists (oldest first), each looked up again by the library's `lookUpAgain` — strictly one after another, at most
   * LOOK_UP_AGAIN_PASS_MAX entries in all. It stops at once when the library begins to close, when a move holds work
   * back or asks the work to stop, or when another library is open. A service that asks to wait again is held by the
   * session's lookup client, and `lookUpAgain` leaves a held service out without sending (R411), so the rest of the pass
   * sends it nothing. A lookup that failed outright is never due (R577 iv): only the researcher's act asks it. Returns
   * how many entries it took.
   */
  async runLookUpAgain(ctl: WorkControl = { stopping: false }, projectIds?: readonly string[]): Promise<number> {
    const s = this.session;
    let taken = 0;
    const stop = () => ctl.stopping || this.startsHeld || this.shuttingDown || s?.closing.signal.aborted === true || this.session !== s;
    if (!s || s.lib.mode !== "read-write" || stop()) return taken;
    for (const p of s.repo.listProjects().filter((x) => !projectIds || projectIds.includes(x.id))) {
      if (stop()) return taken;
      // A locked project waits for its unlock (R566 4): nothing of it is read or asked.
      if (!s.repo.isUnlocked(p.id)) continue;
      let due: Awaited<ReturnType<typeof dueLookUps>>;
      try {
        due = await dueLookUps(s.repo, p.id, this.opts.now());
      } catch (err) {
        this.opts.log.warn(errorLogFields(err), "looking up again: the review queue could not be read");
        continue;
      }
      // R608 n3: while the client holds a service, the entries' lookups are read once for the project, and an entry whose
      // every due lookup's every service is held is skipped without being taken (no queue read, nothing counted).
      const held = due.length ? await this.heldEntries(s, p.id) : undefined;
      for (const d of due) {
        if (taken >= LOOK_UP_AGAIN_PASS_MAX || stop()) return taken;
        if (held?.(d.entryId)) continue;
        let r: LookUpAgainResult;
        try {
          r = await this.lookUpInTurn(p.id, d.entryId, () => lookUpAgain(s.repo, s.http, p.id, d.entryId, { by: "automatic", closing: s.closing.signal, now: this.opts.now() }));
        } catch (err) {
          // A refusal by the project's rules (audited by the library) or a failure of this one entry: the next goes on.
          this.opts.log.warn(errorLogFields(err), "looking up again: an entry was not looked up");
          continue;
        }
        // R600 m6: the bound counts only the entries for which a request LEFT — not one every service of which is held,
        // nor one the rules no longer allow, nor one under way (R585 3: nothing sent, nothing written).
        if (r.done) {
          if (r.sent > 0) taken++;
          continue;
        }
        // The library began to close (or another opened): nothing more is sent or written.
        if (r.why === "closing" || r.why === "cancelled" || r.why === "read-only") return taken;
        // Locked meanwhile: the rest of this project waits for its unlock.
        if (r.why === "locked") break;
      }
    }
    return taken;
  }

  /**
   * R608 n3: when the session's lookup client holds some service, whether the pass skips an entry of this project: every
   * service of every one of its due lookups is held (the one rule the queue's `lookUp` applies, `lookupHeldUntil`). The
   * project's entries are read once for the whole pass of it, not once per entry. The due lookups are taken as the
   * asked-to-wait lookups with no outcome (the only ones the pass may take): when each of those waits for a hold, the
   * engine would answer "not due". Undefined when no service is held, or the entries cannot be read (nothing is skipped).
   */
  private async heldEntries(s: Session, projectId: string): Promise<((entryId: string) => boolean) | undefined> {
    const held = heldBy(s.http, this.opts.now().getTime());
    if (!s.bulk || !Object.keys(PROVIDER_HOSTS).some((service) => held(service, {}) !== undefined)) return undefined;
    let items: ListedReviewEntry[];
    try {
      items = (await s.bulk.listProjectReview(projectId)).items;
    } catch {
      return undefined;
    }
    const skipped = new Set(
      items
        .filter((e) => {
          const due = (e.leftOut ?? []).filter((l) => l.why !== "failed" && !l.outcome);
          return due.length > 0 && due.every((l) => lookupHeldUntil(l, held) !== undefined);
        })
        .map((e) => e.id),
    );
    return (entryId) => skipped.has(entryId);
  }

  /**
   * The researcher's "Look up again" (the route): takes its turn with the automatic pass's entries. R585 (3), R592: while
   * a look-up of the SAME entry runs (the pass's, or an earlier press), it does not wait for its turn: it answers at once
   * that one is under way — nothing audited, nothing sent, nothing written (the library's own refusal, by its name).
   */
  async lookUpAgainByHand(s: Session, projectId: string, entryId: string): Promise<LookUpAgainResult> {
    await s.holdsCarried;
    // R600 m1: a press already waiting for its turn counts as under way from the moment it was queued.
    const key = lookUpKey(projectId, entryId);
    if (this.lookUpRunning.has(key) || this.lookUpPressed.has(key)) return { done: false, why: "under-way" };
    this.lookUpPressed.add(key);
    try {
      return await this.lookUpInTurn(projectId, entryId, () => lookUpAgain(s.repo, s.http, projectId, entryId, { by: "researcher", closing: s.closing.signal, now: this.opts.now() }));
    } finally {
      this.lookUpPressed.delete(key);
    }
  }

  /** The service's clock (the entries' times and the pass's "now"). */
  now(): Date {
    return this.opts.now();
  }

  /**
   * One look-up at a time (the pass's entries and the researcher's presses take turns): two look-ups of one entry at
   * once would both send (the engine report's §9 item 6). The entry whose look-up runs now is known (`lookUpRunning`).
   */
  private lookUpInTurn<T>(projectId: string, entryId: string, fn: () => Promise<T>): Promise<T> {
    const key = lookUpKey(projectId, entryId);
    const go = async () => {
      this.lookUpRunning.add(key);
      try {
        return await fn();
      } finally {
        this.lookUpRunning.delete(key);
        // R600 I2 (R30, R50): locked while the look-up was in the air — its late answer was kept as sensitive after the
        // lock route's purge: nothing looked up for an encrypted project stays in memory once it is locked.
        const s = this.session;
        if (s) forgetSensitiveIfLocked(s.repo, s.http, projectId);
      }
    };
    const run = this.lookUpTurn.then(go, go);
    this.lookUpTurn = run.catch(() => {});
    return run;
  }

  private startLookUpAgainTimer(): void {
    this.stopLookUpAgainTimer();
    const t = setInterval(() => this.startLookUpAgain(), this.opts.lookUpAgainCheckMs ?? LOOK_UP_AGAIN_CHECK_MS);
    t.unref?.();
    this.lookUpTimer = t;
  }

  stopLookUpAgainTimer(): void {
    if (this.lookUpTimer) clearInterval(this.lookUpTimer);
    this.lookUpTimer = undefined;
  }

  // ---- shutdown --------------------------------------------------------------------------

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    await this.closeLibrary();
    this.keepAwake.stop();
    const w = this.worker ?? (await this.workerStarting?.catch(() => undefined));
    this.worker = undefined;
    await w?.stop().catch(() => {});
    this.events.clear();
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => resolve(undefined), ms);
    t.unref?.();
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(t);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}
