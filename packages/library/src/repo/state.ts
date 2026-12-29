/** Repository state: the open library, its projects, and helpers every repo module uses. */
import { AsyncLocalStorage, AsyncResource } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import * as fsp from "node:fs/promises";
import { join } from "node:path";
import {
  ConsentRecord,
  Collection,
  Participant,
  Project,
  Session,
  Tag,
  dateRuleZone,
  type DateRule,
  type SourceFile,
  type AuditEvent,
} from "@ao/core";
import type { KeyRing } from "../crypto/keys.js";
import { SourceWaitStoppedError, sourceWaitTracker, type SilentRead, type SourceWaitReport, type SourceWaitTracker } from "../fs/source-stop.js";
import { MOVED_MARKER, closingSignal, confirmLock, lockLost, lockSure, isClosed, onClose, projectMovedAway, type Library } from "../library.js";
import { AnchorStore, AuditStore, type AuditInput, type IntegrityWarning, type PictureCommentUpdate } from "./audit-store.js";
import { LibraryClosedError, NotFoundError, ProjectLockedError, ReadOnlyLibraryError } from "./errors.js";
import { absPath, maySourceFolder, readEntryRecord, readMaybe, readSourceRecord } from "./io.js";
import type { InternalOptions } from "./seams.js";
import type { UndoCause } from "./txn.js";
import type { ReviewItemRow } from "./review.js";
import type { ChangeStamps } from "../index/changes.js";

/** Search-index port (Task 12). Called last in a mutation, after files, change log and audit. */
export interface IndexSink {
  indexSource(sf: SourceFile, extractedText?: string): void | Promise<void>;
  removeSource(id: string): void | Promise<void>;
  indexProject(p: Project): void | Promise<void>;
  /**
   * A locked encrypted project that is new to the index (a copy restored with a key that was not
   * kept): the project and, from its manifest alone, its sources (R30: type and year, no titles, no
   * text). Optional; absent means `indexProject` is called instead.
   */
  indexLockedProject?(p: Project, sources: ManifestEntry[]): void | Promise<void>;
  /**
   * Called synchronously when an encrypted project is locked: drop everything held for it beyond
   * manifest-level fields (R30). Optional; absent means nothing to drop.
   * FR-1042, `withSharer`: the lock is not this project's own but that of another project opened by the same key.
   */
  purgeProject?(projectId: string, withSharer?: boolean): void;
  /**
   * Called after an encrypted project was unlocked so its content can be indexed again; in a read-only library too. `hold`
   * (FR-1188) is awaited directly before anything is written into the library: it throws without the lock. Optional.
   */
  projectUnlocked?(projectId: string, hold: () => Promise<void>): void | Promise<void>;
  /**
   * FR-1042: called after the unlock of another project opened by the same key. Indexes this project's content again
   * only if `purgeProject(id, true)` had dropped it and nothing has replaced it since; otherwise nothing. Optional.
   */
  sharerUnlocked?(projectId: string, hold: () => Promise<void>): void | Promise<void>;
  /**
   * Empties the index's write-ahead log into its file (`wal_checkpoint(TRUNCATE)`), so that what was just removed from
   * the index is in no byte of its files (FR-833, R868 1): a busy log is tried again (three tries, 200 ms apart); if it
   * stays busy nothing is thrown and the checkpoint is owed (made at the index's close and next open). Optional: a sink
   * without a database has none.
   */
  checkpointLog?(): void | Promise<void>;
  /** A review-queue entry was written to `review/pending.jsonl` (R31). Optional. */
  indexReviewItem?(row: ReviewItemRow): void | Promise<void>;
  /**
   * FR-897: the sink one governed change's index hooks write through; called as a method (the view calls the methods
   * of the sink it was asked of). Its writes record no stamp, and its `checkpointLog` waits for the change's end.
   * `finish(ok)`, called once after the hooks: when `ok` (every hook succeeded) it reads `seen` and moves the project's
   * recorded stamp from `seen.before` to `seen.after` when the change vouches for it, and otherwise leaves it; then,
   * whatever happened, it makes the checkpoint a hook asked for (R868 1: the log is emptied after the change's last
   * index write). Optional; absent means the sink itself, no stamp move and no deferred checkpoint.
   * A restore writes its copy's rows through such a view too and never calls `finish`: the copy has no stamp to move yet (FR-924).
   */
  forChange?(
    projectId: string,
    seen: () => ChangeStamps | undefined | Promise<ChangeStamps | undefined>,
  ): IndexSink & { finish(ok: boolean): Promise<void> };
}

export const NOOP_INDEX: IndexSink = { indexSource() {}, removeSource() {}, indexProject() {} };

export interface RepoOptions {
  index?: IndexSink;
  /** IANA zone used for policy calendar dates and derived-file timestamps (R17). */
  tz?: string;
  clock?: () => Date;
  actor?: string;
  device?: string;
  /**
   * Open without healing anything (`ao verify-audit`): no crash recovery, no trimming, no
   * anchor-mismatch events and no re-anchoring; problems are only reported in integrityWarnings.
   */
  noHeal?: boolean;
  /**
   * FR-990: called when an export stands and only its "finished" audit entry could not be written, with the entry's
   * action and what the append threw. For a log: the export's outcome does not depend on it, and what it throws is
   * dropped. It runs inside the export's write turn and is not awaited, so it must be a plain function that returns
   * nothing.
   */
  onExportUnrecorded?: (action: ExportAction, error: unknown) => void;
}

/** The audit actions of the exports that write a "started" and a "finished" entry (`publishRecorded`). */
export type ExportAction = "export.bibliography" | "export.refman" | "export.project";

/** `<Project>/project.json`. */
export interface ProjectJson {
  formatVersion: 1;
  project: Project;
  collections: Collection[];
  tags: Tag[];
  participants: Participant[];
  sessions: Session[];
  consents: ConsentRecord[];
  /**
   * Codes of deleted participants (R117 C1): retired forever, never given to anyone else, so a
   * pseudonym map entry or an old citation can never point at a different person.
   */
  retiredParticipantCodes?: string[];
}

export function parseProjectJson(v: unknown): ProjectJson {
  const o = v as Record<string, unknown> | null;
  if (!o || typeof o !== "object" || o.formatVersion !== 1) throw new Error("project.json: unsupported formatVersion");
  return {
    formatVersion: 1,
    project: Project.parse(o.project),
    collections: Collection.array().parse(o.collections ?? []),
    tags: Tag.array().parse(o.tags ?? []),
    participants: Participant.array().parse(o.participants ?? []),
    sessions: Session.array().parse(o.sessions ?? []),
    consents: ConsentRecord.array().parse(o.consents ?? []),
    ...(Array.isArray(o.retiredParticipantCodes) ? { retiredParticipantCodes: (o.retiredParticipantCodes as unknown[]).filter((c): c is string => typeof c === "string") } : {}),
  };
}

/**
 * FR-803 (R796): the marks of a project folder besides its record. A folder of `Projects/` whose `project.json` is
 * missing but that holds one of these is a project whose record is lost (said, never touched); one that holds none of
 * them is not a project (a note, an empty folder: skipped silently, as before). The rule of "Move library" (governance.yaml
 * or Sources) and of a restore's evidence (an audit log), together.
 */
const PROJECT_MARKS = ["governance.yaml", "Sources", "audit"] as const;

/** How the record file of a project folder is damaged (FR-803): what the integrity warning's detail says. */
export type ProjectRecordDamage = "torn or not JSON" | "not a project record" | "empty" | "missing" | "a folder";

/**
 * R798 3: the errors of reading an existing `project.json` that belong to that file or the disk it is on (a permission
 * refused, a disk error): its project is left out and said, as a damaged one is. Any other (EMFILE, ENOMEM and the like:
 * this process, not the file) still fails the opening, as before.
 */
const RECORD_CANNOT_BE_OPENED = new Set(["EACCES", "EPERM", "EIO", "ENXIO", "ENODEV", "ESTALE", "ELOOP", "ETIMEDOUT"]);

/** What `readProjectRecord` finds at an entry of `Projects/`. */
export type ProjectRecord =
  | { kind: "none" }
  | { kind: "project"; data: ProjectJson }
  | { kind: "damaged"; damage: ProjectRecordDamage; message: string }
  | { kind: "unreadable"; code: string; message: string };

/** A project folder the opening leaves out (FR-803, R798 3): its record is damaged, or cannot be opened. */
export type LeftOutRecord = Extract<ProjectRecord, { kind: "damaged" | "unreadable" }>;

/**
 * FR-803 (R796): the one rule, for the opening, the index rebuild and "Check library" alike, of what the entry `name` of
 * `Projects/` is: `none` (not a project: an entry that is not a folder, R778 M5, or a folder with neither a record nor
 * another mark of a project), `project` (its record, read), `damaged` (a project whose record file is damaged: torn,
 * not JSON, of the wrong shape, empty, a folder (R798 3), or missing while the folder keeps the other marks of a
 * project), or `unreadable` (R798 3: its record exists and cannot be opened: `RECORD_CANNOT_BE_OPENED`). Reads only.
 * Any other error reading the record is thrown, as before.
 */
export async function readProjectRecord(root: string, name: string): Promise<ProjectRecord> {
  const dir = join(root, "Projects", name);
  let raw: Buffer | null;
  // `message`: what the index rebuild and "Check library" say of such a folder when the opening did not (as before
  // FR-803: the error's or the parser's own words).
  try {
    raw = await readEntryRecord(join(dir, "project.json"));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? "";
    if (code === "EISDIR") return { kind: "damaged", damage: "a folder", message: (err as Error).message };
    if (RECORD_CANNOT_BE_OPENED.has(code)) return { kind: "unreadable", code, message: (err as Error).message };
    throw err;
  }
  if (!raw) {
    if (!(await fsp.lstat(dir).then((st) => st.isDirectory(), () => false))) return { kind: "none" };
    // Second look S1: in the old copy of a move (its top MOVED.json, read-only as "moved"), a folder with no record is
    // what "Delete the old copy" keeps (a file added after the move) or one cut short leaves: not a project, as before
    // FR-803. A record that exists and is damaged there is still said, below.
    if (await fsp.stat(join(root, MOVED_MARKER)).then((st) => st.isFile(), () => false)) return { kind: "none" };
    for (const mark of PROJECT_MARKS) {
      if (await fsp.lstat(join(dir, mark)).then(() => true, () => false)) return { kind: "damaged", damage: "missing", message: "project.json: missing" };
    }
    return { kind: "none" };
  }
  const text = raw.toString("utf8");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (err) {
    return { kind: "damaged", damage: text.trim() === "" ? "empty" : "torn or not JSON", message: `project.json: ${(err as Error).message}` };
  }
  try {
    return { kind: "project", data: parseProjectJson(json) };
  } catch (err) {
    return { kind: "damaged", damage: "not a project record", message: `project.json: ${(err as Error).message}` };
  }
}

/**
 * FR-803 (R798 1): what the opening of a library said of its project folders, for the index rebuild and "Check library"
 * on the same library (the handle it was opened with). They leave out exactly the folders the opening left out (said by
 * a `project-record-damaged` or `project-record-unreadable` warning), even once repaired, until the library is opened again; any other folder whose
 * record cannot be read is reported by them as before, and a project the repository still holds keeps its rows in the
 * index (`held`: its record as loaded).
 */
export interface ProjectsAsOpened {
  /** Library-relative folders (`Projects/<name>`) the opening left out. */
  leftOut(rel: string): boolean;
  /** The record of the project the repository holds at that folder, as loaded. */
  held(rel: string): ProjectJson | undefined;
  /**
   * FR-1067: the sources of projects that are not encrypted whose records the opening read, as far as the repository still
   * holds them. One made since is not among them: its row in the index may still be on its way.
   */
  sourcesRead(): Array<{ id: string; folder: string }>;
}

/** Kinds of the opening's warning of a folder it left out (FR-803; R798 3). */
export const LEFT_OUT_AT_OPENING: ReadonlySet<IntegrityWarning["kind"]> = new Set(["project-record-damaged", "project-record-unreadable"]);

const openings = new WeakMap<object, { core: RepoCore; read: Array<{ projectId: string; ids: string[] }> }>();

/** Records the repository opened on `library` (its latest opening): see `projectsAsOpened`. */
export function noteOpening(core: RepoCore): void {
  const plain = [...core.projects].filter(([, st]) => !core.encrypted(st));
  openings.set(core.library, { core, read: plain.map(([projectId, st]) => ({ projectId, ids: [...st.sources.keys()] })) });
}

/** What the latest opening of a repository on `library` said of its project folders; undefined when none was opened. */
export function projectsAsOpened(library: object | undefined): ProjectsAsOpened | undefined {
  const opening = library === undefined ? undefined : openings.get(library);
  if (!opening) return undefined;
  const { core, read } = opening;
  return {
    leftOut: (rel) => core.integrityWarnings.some((w) => LEFT_OUT_AT_OPENING.has(w.kind) && w.file === rel),
    held: (rel) => [...core.projects.values()].find((st) => st.rel === rel)?.data,
    sourcesRead: () => read.flatMap(({ projectId, ids }) => {
      const now = core.projects.get(projectId)?.sources;
      return ids.flatMap((id) => {
        const folder = now?.get(id);
        return folder === undefined ? [] : [{ id, folder }];
      });
    }),
  };
}

/**
 * FR-967: the repository that makes changes through each handle — its latest opening that is not for checking only
 * (`noHeal`) — and a promise that settles when that opening has ended, opened or failed. A repository reads the heads
 * of the audit logs and the projects' records once, at its opening, and gives changes their turn in its own queue: two
 * of them changing things through one handle would number audit events alike and write over each other's changes.
 */
const writers = new WeakMap<Library, { core: RepoCore; opened: Promise<void> }>();

/**
 * FR-967: refuses (TypeError) an opening that would take over, asked from inside a change of a repository on the same
 * handle: the opening would wait for that change — at once, or behind the openings already waiting for it — and the
 * change for the opening. As `close()` refuses a change that closes its own library (R551 M2). A callback that only
 * carries the context of a turn that has ended is not inside a change; a check-only repository is never waited for.
 */
export function assertOpeningOutsideChange(library: Library): void {
  const turn = inTurn.getStore();
  if (turn !== undefined && turn.core.library === library && !turn.core.noHeal && turn.core.inRunningTurn()) {
    throw new TypeError("openRepo: a change cannot open another repository on its own library");
  }
}

/**
 * FR-967: `core` takes over as the repository that makes changes through its handle. The one before it, if any, begins
 * no further change from now on (`RepoCore.giveWay`). `earlier`, when there was one, resolves once that repository's
 * opening has ended and its queue is empty: the opening of `core` reads and writes nothing before. `opened` is to be
 * called when the opening of `core` has ended, whatever its outcome.
 */
export function takeOverWriting(core: RepoCore): { earlier: Promise<void> | undefined; opened: () => void } {
  const before = writers.get(core.library);
  let end!: () => void;
  const opening = new Promise<void>((resolve) => (end = resolve));
  writers.set(core.library, { core, opened: opening });
  core.opening = opening;
  const opened = () => {
    core.opening = undefined;
    end();
  };
  return { earlier: before?.core.giveWay(before.opened), opened };
}

/**
 * FR-803: the folders of `Projects/` (by name) whose record file is damaged or cannot be opened (R798 3), found before the opening acts on anything,
 * so that nothing is done in them (no roll-back of an interrupted change there). Hidden folders and projects moved away
 * are not projects of this library. A folder that cannot be read now is left to the loading, which says it as before.
 */
export async function damagedProjectFolders(root: string): Promise<Set<string>> {
  const out = new Set<string>();
  let names: string[] = [];
  try {
    names = await fsp.readdir(join(root, "Projects"));
  } catch {
    return out;
  }
  for (const name of names) {
    if (name.startsWith(".") || (await projectMovedAway(root, name))) continue;
    const r = await readProjectRecord(root, name).catch(() => null);
    if (r?.kind === "damaged" || r?.kind === "unreadable") out.add(name);
  }
  return out;
}

/** `<Project>/manifest.json` (encrypted projects): structure only, nothing identifying. */
export interface ManifestEntry {
  id: string;
  type: string;
  issuedYear?: string;
  /** Library-relative source folder (already pseudonymized). */
  folder: string;
  /** Library-relative file paths (already pseudonymized, `.enc`-suffixed). */
  files: string[];
}
export interface Manifest {
  formatVersion: 1;
  sources: ManifestEntry[];
}

export interface ProjectState {
  project: Project;
  /** Library-relative project folder, e.g. `Projects/My Project`. */
  rel: string;
  data: ProjectJson;
  audit: AuditStore;
  /** Source id → library-relative folder. */
  sources: Map<string, string>;
  manifest: Manifest;
  /**
   * Writes are refused (RecoveryPendingError) until the library is reopened and the cause is
   * resolved: an in-process rollback failed, a write-ahead marker is unresolved, an incomplete
   * audit or change-log line could not be trimmed, or an audit append failed while opening.
   */
  recoveryPending?: boolean;
  /**
   * R528 M3: what holds it besides an interrupted change is lifted only by opening the library again (an audit append
   * that failed at the opening; a resolve held at a mismatch of the audit anchor, R131 d). Said only when no marker of
   * the project is left (`unfinished` empty): an interrupted change is said first.
   */
  reopenToResume?: boolean;
  /**
   * Library-relative paths named by a marker of this project that is not finished or rolled back yet (R473 I1): a
   * change whose roll-back failed here, or a marker found pending at open. Until it is, those files are half changed.
   */
  unfinished?: Set<string>;
  /**
   * R1176 (changes R82): at the opening the log was missing or empty, this computer has no record of its head, and several
   * computers use the library: it has not arrived yet, and the app writes nothing into it by itself (`logNotHere`).
   */
  logAwaited?: boolean;
  /** What that opening found, for `RepoCore.recordLogFinding`. */
  logFinding?: Pick<AuditInput, "action" | "entity" | "details">;
  /** The project's audit log did not verify when opened: marks cannot be recorded in it (Task 50). */
  auditUnverified?: boolean;
}

/** Whether the project's log is still awaited (`logAwaited`): until an entry stands in it, such as one of the person's change. */
export function logNotHere(st: ProjectState): boolean {
  return st.logAwaited === true && st.audit.head === null;
}

/** One turn of a repo's write queue. */
interface Turn {
  readonly core: RepoCore;
  /**
   * FR-780 (R715): the turn's own stop, aborted when a lock of any project or the library's close waits for this turn
   * (`askRunningTurnToEnd`). A copy of a source inside the change is then given up if its source stops answering
   * (`Tx.sourceStop`); a change that answers is never cut. A new one per turn: a stop never reaches the next turn.
   */
  readonly stop: AbortController;
  /** FR-783: the reports of source waits begun in this turn (`sourceWaitReport`), closed when it ends. */
  waitReports?: SourceWaitTracker[];
}

/**
 * FR-783 (R735): a change that waits on a source file which has given nothing for SOURCE_STALL_MS (a read of it inside
 * the change, not the copy's own write). `id` is new for each silence; `stopping` is true once the change has been asked
 * to end (`askRunningTurnToEnd`: a lock with a key, the library's close, `stopSourceWait`). The full `path` stays in the
 * engine and the service; it is never logged.
 */
export interface SourceWait {
  readonly id: string;
  readonly projectId: string;
  readonly path: string;
  readonly stopping: boolean;
}
/**
 * The write-queue turn the current code runs in, if any. A timer or callback started inside a turn carries the
 * turn's context with it, even after the turn has ended.
 */
const inTurn = new AsyncLocalStorage<Turn>();
/** FR-1131: the repository whose opening the current code runs in, if any (it may have ended: see `RepoCore.opening`). */
const inOpening = new AsyncLocalStorage<RepoCore>();
/** FR-1131: runs `fn` as the opening of `core`. */
export function runOpening<T>(core: RepoCore, fn: () => Promise<T>): Promise<T> {
  return inOpening.run(core, fn);
}

/**
 * Run when a project is locked, in the lock's own turn (and when the lock is asked): each module that keeps a
 * project's decrypted content in memory drops it there (R386 a: the watched-folders register, the Find queue).
 */
export const lockPurges: Array<(core: RepoCore, st: ProjectState) => void> = [];

/**
 * An attempt to undo an interrupted change that did not complete: its causes, whether a step failed for no cause the undo
 * could name, and whether a copy of the change is still kept where that chooses the state (R528: `copyKeptOf`).
 */
export interface RollbackAttempt {
  causes: UndoCause[];
  stepFailed: boolean;
  copyKept?: true;
}

/** R528 M3: why a project refuses changes (`recoveryPending`), as the refusal says it. */
export function pendingReason(st: Pick<ProjectState, "reopenToResume" | "unfinished">): "interrupted-change" | "reopen" {
  return st.reopenToResume === true && !st.unfinished?.size ? "reopen" : "interrupted-change";
}

export class RepoCore {
  readonly projects = new Map<string, ProjectState>();
  readonly integrityWarnings: IntegrityWarning[] = [];
  /**
   * FR-736: the latest attempt to undo each interrupted change whose undo is not complete, by transaction (at the
   * opening, a choice recorded earlier, "Roll it back", or the change's own undo in this process): what kept it from
   * completing. The list of interrupted changes says it; a complete undo takes its entry away.
   */
  readonly rollbackAttempts = new Map<string, RollbackAttempt>();
  /** Index failures after a committed mutation (the index is rebuildable; the mutation stands). */
  readonly indexErrors: Array<{ op: string; error: unknown }> = [];
  readonly anchors: AnchorStore;
  readonly index: IndexSink;
  readonly tz: string;
  readonly clock: () => Date;
  readonly actor: string;
  /** FR-990: see `RepoOptions.onExportUnrecorded`. */
  readonly onExportUnrecorded: ((action: ExportAction, error: unknown) => void) | undefined;
  readonly device: string;
  readonly scryptN: number | undefined;
  readonly auditSegmentSize: number | undefined;
  /** The library's own audit log (Task 50, R154 a), loaded at open; its latest event. */
  libraryAudit?: AuditStore;
  libraryAuditLast?: AuditEvent | null;
  /** The library log's entries of its latest day, for dropping a repeated refusal (N6). */
  libraryAuditRecent?: AuditEvent[];
  /** Times (ms) of each computer's first and last entry in the logs of this library, by device id (`noteDevices`). */
  readonly devices = new Map<string, { first: number; last: number }>();
  /** The write queue: turns waiting, those asked to go next (`serialNext`) ahead of the rest. */
  private readonly waiting: Array<() => void> = [];
  private readonly urgent: Array<() => void> = [];
  /** A turn is running or about to start. */
  private writing = false;
  /** Called once the queue is empty (no turn running or waiting): the handle's `close()` waits for this (R546 1). */
  private idleWaiters: Array<() => void> = [];
  /** The turn running now, if any. */
  private running: Turn | undefined;
  /** Locks asked and not yet done (the key is wiped when the turn in progress ends), by project id (R386 b). */
  readonly pendingLocks = new Map<string, Promise<void>>();
  /** Unlocks in progress, per project: a lock asked meanwhile is a new lock after them (R404 c). */
  readonly pendingUnlocks = new Map<string, Promise<void>>();
  /** Locks asked so far, per project: an unlock that sees this change while it runs was overtaken by a lock (R435 a). */
  readonly lockAsks = new Map<string, number>();
  /**
   * FR-769 (R641 A1): per project, the stop its running imports and attaches carry in their lookup context
   * (`lockStopOf`): aborted at the project's lock, then dropped, so the next one given after an unlock is fresh.
   */
  readonly lockStops = new Map<string, AbortController>();
  /** FR-783: the wait of the running turn, if one of its reads is silent (at most one is shown). */
  private wait: { readonly turn: Turn; readonly silent: SilentRead; view: SourceWait } | undefined;
  private readonly waitListeners = new Set<(wait: SourceWait | undefined, ended?: "given-up") => void>();
  /** FR-967: a later repository was opened on this handle and took this one's place; this one begins no further change. */
  private replaced = false;
  /** FR-1131: settles when this repository's own opening has ended; set only while it runs (never for `noHeal`). */
  opening: Promise<void> | undefined;
  /** FR-1131: the lock was lost while this repository opened: it was not made whole, and it takes no change whatever the handle becomes. */
  openedInPart = false;

  constructor(
    readonly library: Library,
    readonly keyRing: KeyRing,
    opts: RepoOptions & InternalOptions,
  ) {
    this.anchors = AnchorStore.forConfigDir(library.appConfigDir);
    this.noHeal = opts.noHeal === true;
    this.index = opts.index ?? NOOP_INDEX;
    this.tz = opts.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    this.clock = opts.clock ?? (() => new Date());
    this.actor = opts.actor ?? "local-user";
    this.onExportUnrecorded = opts.onExportUnrecorded;
    this.device = opts.device ?? library.deviceId;
    this.scryptN = opts.scryptN;
    this.auditSegmentSize = opts.auditSegmentSize;
    // FR-749 (R546 1, R247 d): the handle's close() waits for the change in its store turn before the lock goes; the
    // turns still waiting are refused as they come up (`enqueue`), so the queue empties without writing.
    // FR-780 (R715): the close first asks the change in its turn to end — only a copy whose source stopped answering
    // is then given up (after SOURCE_STALL_MS without a chunk); any other change finishes as before.
    onClose(library, {
      drain: () => {
        this.askRunningTurnToEnd(new LibraryClosedError());
        // FR-1131: an opening writes outside the queue. It is waited for as the change in its turn is (R247 d).
        return this.opening ? this.opening.then(() => this.whenIdle()) : this.whenIdle();
      },
      holdsTurn: () => this.inRunningTurn() || (this.opening !== undefined && inOpening.getStore() === this),
    });
  }

  /** FR-780 (R715): the stop of the write-queue turn the caller runs in (none outside a turn of this repo). */
  turnStop(): AbortSignal | undefined {
    const t = inTurn.getStore();
    return t !== undefined && t.core === this ? t.stop.signal : undefined;
  }

  /**
   * FR-780 (R715): a lock (of any project: the queue is library-wide) or the library's close waits for the running turn;
   * its stop is aborted with `reason`, which arms the stall limit of a source read inside its change. No-op when idle.
   */
  askRunningTurnToEnd(reason: Error): void {
    // R717 (accepted): an AbortController keeps the FIRST reason it was given; a later lock or close leaves it as it is.
    this.running?.stop.abort(reason);
    // FR-783: a wait reported in the running turn now says that it is being ended.
    const w = this.wait;
    if (w && w.turn === this.running && !w.view.stopping) {
      w.view = { ...w.view, stopping: true };
      this.emitWait(w.view);
    }
  }

  /**
   * FR-783: where the source reads of the change running now report (`runMutation`); called inside its turn. A read
   * silent for SOURCE_STALL_MS becomes this repo's `sourceWait()`, until it answers, ends or is given up, or the turn
   * ends. Outside a running turn of this repo: a report that reports nothing.
   */
  sourceWaitReport(projectId: string): SourceWaitReport {
    const turn = inTurn.getStore();
    if (turn === undefined || turn.core !== this || turn !== this.running) return { begin: () => ({ answered() {}, writing() {}, end() {} }) };
    const tracker = sourceWaitTracker((silent, ended) => {
      if (this.running !== turn) return; // the turn has ended: its wait was cleared then
      const w = this.wait;
      if (!silent) {
        if (w?.turn !== turn) return;
        this.wait = undefined;
        this.emitWait(undefined, ended);
        return;
      }
      if (w?.turn === turn && w.silent === silent) return;
      const view: SourceWait = { id: randomUUID(), projectId, path: silent.path, stopping: turn.stop.signal.aborted };
      this.wait = { turn, silent, view };
      this.emitWait(view);
    });
    (turn.waitReports ??= []).push(tracker);
    return tracker;
  }

  /** FR-783: the wait of the change running now, if one of its source reads has been silent for SOURCE_STALL_MS. */
  sourceWait(): SourceWait | undefined {
    return this.wait?.view;
  }

  /** FR-783: `fn` is told each change of `sourceWait()` (undefined when it ends; "given-up" when its read was let go). */
  onSourceWait(fn: (wait: SourceWait | undefined, ended?: "given-up") => void): () => void {
    this.waitListeners.add(fn);
    return () => {
      this.waitListeners.delete(fn);
    };
  }

  /**
   * FR-783 (R735): the person stops waiting for the file of wait `id`. Only when `id` is the wait of the RUNNING turn
   * is that turn asked to end (as a lock asks it, with SourceWaitStoppedError): true. A stale id (that turn has ended,
   * and another may be running) stops nothing: false. Writes no audit line (R735 10).
   */
  stopSourceWait(id: string): boolean {
    const w = this.wait;
    if (!w || w.view.id !== id || w.turn !== this.running) return false;
    this.askRunningTurnToEnd(new SourceWaitStoppedError());
    return true;
  }

  private emitWait(wait: SourceWait | undefined, ended?: "given-up"): void {
    for (const fn of [...this.waitListeners]) {
      try {
        fn(wait, ended);
      } catch {
        // a listener's own failure: the engine goes on
      }
    }
  }

  /** FR-783: a turn has ended: its reports report nothing more, and a wait still recorded for it is cleared. */
  private endWaits(turn: Turn): void {
    for (const r of turn.waitReports?.splice(0) ?? []) r.close();
    if (this.wait?.turn !== turn) return;
    this.wait = undefined;
    this.emitWait(undefined);
  }

  /** Resolves when no turn is running or waiting. */
  private whenIdle(): Promise<void> {
    if (!this.writing) return Promise.resolve();
    return new Promise<void>((r) => this.idleWaiters.push(r));
  }

  /**
   * FR-967: a later repository takes this one's place (`takeOverWriting`). From now on this one begins no change: it
   * refuses as after a close (`refusesNewChanges`). The change in its turn is asked to end as a close asks it (FR-780)
   * and finishes. Resolves once this repository's own opening (`opened`) has ended and its queue is empty.
   */
  giveWay(opened: Promise<void>): Promise<void> {
    this.replaced = true;
    this.askRunningTurnToEnd(new LibraryClosedError());
    return opened.then(() => this.whenIdle());
  }

  /**
   * FR-749 (R546 1, 2): true when a change may not begin now — the library's handle has been closed, or the session the
   * asking work runs for has begun to close it (`whileOpen`). Only a change already in its turn (begun before) goes on;
   * every other is refused with LibraryClosedError. FR-967: so it is once a later repository on the handle has taken
   * this one's place (`giveWay`).
   */
  private refusesNewChanges(): boolean {
    return this.replaced || isClosed(this.library) || closingSignal(this.library)?.aborted === true;
  }

  get root(): string {
    return this.library.root;
  }

  /**
   * The zone a project's date rule is read in (R160 as amended, `dateRuleZone`): its time zone
   * when set, else the computer's zone (`tz`) for protocol and other dates, UTC for retention.
   */
  zoneOf(project: { timeZone?: string | undefined }, rule: DateRule = "protocol"): string {
    return dateRuleZone(project, rule, this.tz);
  }

  abs(rel: string): string {
    return absPath(this.root, rel);
  }

  /** Opened for checking only (RepoOptions.noHeal): nothing is written. */
  readonly noHeal: boolean;

  /** The handle is read-write, and this repository was not opened in part (FR-1131). */
  get writable(): boolean {
    return this.library.mode === "read-write" && !this.openedInPart;
  }

  assertWritable(): void {
    // A closed library refuses every write (R546 1); the change in its store turn when it was closed finishes (R247 d).
    if (this.refusesNewChanges() && !this.holdsTurn()) throw new LibraryClosedError();
    if (!this.writable || this.noHeal) throw new ReadOnlyLibraryError(this.noHeal ? "not-writable" : this.library.readOnlyReason);
  }

  /**
   * FR-1151: awaited directly before each step that writes. Costs two looks at a clock while the last good check of the
   * lock is recent; else (the computer slept) the lock file is asked first. A lock that is lost refuses the step.
   */
  async holdLock(): Promise<void> {
    await confirmLock(this.library);
    if (!this.lockHeld()) throw new ReadOnlyLibraryError(this.library.readOnlyReason);
  }

  /** `holdLock` for a caller that stops instead of failing. */
  async keepsLock(): Promise<boolean> {
    await confirmLock(this.library);
    return this.lockHeld();
  }

  /** Neither lost nor in doubt still (the drive was taken out while it was asked: the heartbeat is stopped). */
  lockHeld(): boolean {
    return !lockLost(this.library) && lockSure(this.library);
  }

  /** Runs write operations one at a time, so audit sequence numbers and files never interleave. */
  serial<T>(fn: () => Promise<T>): Promise<T> {
    return this.enqueue(fn, false);
  }

  /**
   * Runs `fn` as the next turn of the write queue: after the turn in progress, ahead of the turns already waiting.
   * Locking a project (and unlocking an unlocked one) goes here (R379): it never lands inside a change being saved,
   * and it waits only for that change, not for the queue behind it (each change of a long import is one turn).
   */
  serialNext<T>(fn: () => Promise<T>): Promise<T> {
    return this.enqueue(fn, true);
  }

  /** No turn is running or about to start. */
  queueIdle(): boolean {
    return !this.writing;
  }

  /**
   * A test that admits only the turn running now (none, when none is running) and the code that runs in its
   * context: what still gets a project's key between a lock being asked and the key being wiped (R386 b).
   * A later turn, and any code outside the write queue, is not admitted. A timer or callback started inside the
   * running turn is (it carries that turn's context), until the key is wiped when the turn ends.
   */
  admitsOnlyRunningTurn(): () => boolean {
    const turn = this.running;
    return () => turn !== undefined && inTurn.getStore() === turn;
  }

  private enqueue<T>(fn: () => Promise<T>, next: boolean): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      // Bound to the caller's async context, as a promise reaction would be.
      const start = AsyncResource.bind(() => {
        // A turn that had not begun when the library was closed never begins (R546 1): refused, nothing run.
        if (this.refusesNewChanges()) {
          reject(new LibraryClosedError());
          this.startNext();
          return;
        }
        const turn: Turn = { core: this, stop: new AbortController() };
        this.running = turn;
        let run: Promise<T>;
        try {
          // FR-1151: after a gap the turn asks for the lock before anything in it reads or writes. Not a project's lock
          // (`next`): its key is wiped whatever the drive says.
          const first = next || lockSure(this.library) ? fn : async () => {
            await confirmLock(this.library);
            if (this.library.mode === "read-write" && !isClosed(this.library) && !this.lockHeld()) throw new ReadOnlyLibraryError(); // no answer
            return fn();
          };
          run = Promise.resolve(inTurn.run(turn, first));
        } catch (err) {
          run = Promise.reject(err);
        }
        // FR-783: a wait still recorded for the turn is cleared before its caller hears the turn's answer.
        run
          .then(
            (v) => {
              this.endWaits(turn);
              resolve(v);
            },
            (err: unknown) => {
              this.endWaits(turn);
              reject(err);
            },
          )
          .finally(() => {
            if (this.running === turn) this.running = undefined;
            this.startNext();
          });
      });
      (next ? this.urgent : this.waiting).push(start);
      if (!this.writing) {
        this.writing = true;
        queueMicrotask(() => this.startNext());
      }
    });
  }

  private startNext(): void {
    const start = this.urgent.shift() ?? this.waiting.shift();
    this.writing = start !== undefined;
    if (!start) for (const w of this.idleWaiters.splice(0)) w();
    start?.();
  }

  /** True while running in a turn of this repo's write queue (`serial`): no other write is in progress. */
  holdsTurn(): boolean {
    return inTurn.getStore()?.core === this;
  }

  /**
   * R555 2: true only inside the turn that is RUNNING now. A callback set up inside a turn carries that turn's context
   * after it ended (see `inTurn`); it is not inside a change, so it may close the library.
   */
  inRunningTurn(): boolean {
    const t = inTurn.getStore();
    return t !== undefined && t.core === this && t === this.running;
  }

  state(projectId: string): ProjectState {
    const st = this.projects.get(projectId);
    if (!st) throw new NotFoundError("Project", projectId);
    return st;
  }

  encrypted(st: ProjectState): boolean {
    return st.project.encryption.enabled;
  }

  /** The project's data key; throws ProjectLockedError when encrypted and not unlocked. */
  key(st: ProjectState): { key: Uint8Array; keyId: string } {
    const keyId = st.project.encryption.keyId;
    const key = keyId ? this.keyRing.get(keyId) : undefined;
    if (!keyId || !key) throw new ProjectLockedError(st.project.id);
    return { key, keyId };
  }

  assertUnlocked(st: ProjectState): void {
    if (this.encrypted(st)) this.key(st);
  }

  anchorKey(projectId: string): string {
    return `${this.library.id}/${projectId}`;
  }

  /** Base fields of an audit event for this repo. */
  auditBase(st: ProjectState, at: string): Pick<AuditEvent, "at" | "actor" | "device" | "projectId"> {
    return { at, actor: this.actor, device: this.device, projectId: st.project.id };
  }

  /** Appends one audit event and records the new head as the external anchor. */
  async auditNow(st: ProjectState, input: AuditInput): Promise<void> {
    await this.recordLogFinding(st, input.at);
    await st.audit.append(input, () => this.holdLock(), () => this.keepsLock());
    await this.updateAnchor(st, input.at);
  }

  /**
   * What the opening found in a log it left empty (`logNotHere`) goes into it directly before its first entry, such as one
   * of the person's change or of an unlock: after that entry nothing else would say that a log had been there.
   */
  async recordLogFinding(st: ProjectState, at: string): Promise<void> {
    await st.audit.settle(); // FR-989: an entry that failed before can be in the log all the same
    if (!st.logFinding || !logNotHere(st)) return;
    await st.audit.append({ ...this.auditBase(st, at), ...st.logFinding }, () => this.holdLock(), () => this.keepsLock());
    await this.updateAnchor(st, at);
  }

  /** Best effort: a failed anchor write must not undo a committed mutation; the next open re-checks. */
  async updateAnchor(st: ProjectState, at: string, pictureComments?: PictureCommentUpdate): Promise<void> {
    if (!st.audit.head) return;
    try {
      await this.anchors.set(this.anchorKey(st.project.id), st.audit.head, at, pictureComments);
    } catch {
      // ignored: the anchor lives outside the library and is advisory
    }
  }
}

/** Notes which computers wrote these entries, and when: at an opening from all logs of the library, for `severalComputers`. */
export function noteDevices(core: RepoCore, events: ReadonlyArray<AuditEvent | null>): void {
  for (const e of events) {
    const at = Date.parse(e?.at ?? "");
    if (!e?.device || Number.isNaN(at)) continue;
    const seen = core.devices.get(e.device);
    core.devices.set(e.device, seen ? { first: Math.min(seen.first, at), last: Math.max(seen.last, at) } : { first: at, last: at });
  }
}

const RECENT_MS = 30 * 86_400_000;

/**
 * Whether several computers use this library, by the entries of its logs (FR-1065): another one has an entry later than
 * this computer's first, or one of the last 30 days, or it has one at all while this computer has none. So a computer that
 * replaced an older one counts as the only one after a month.
 */
export function severalComputers(core: RepoCore): boolean {
  const own = core.devices.get(core.device);
  const recent = core.clock().getTime() - RECENT_MS;
  return [...core.devices].some(([device, seen]) => device !== core.device && (!own || seen.last > own.first || seen.last >= recent));
}

/** Reads every project folder under `Projects/` (skipping staging folders that start with "."). */
export async function loadProjects(core: RepoCore): Promise<Array<{ st: ProjectState; events: Array<AuditEvent | null>; verify: Awaited<ReturnType<typeof AuditStore.load>>["verify"] }>> {
  const projectsDir = join(core.root, "Projects");
  let names: string[] = [];
  try {
    names = await fsp.readdir(projectsDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const out = [];
  for (const name of names.sort()) {
    if (name.startsWith(".")) continue;
    // A project moved to another library (split move): its old folder is not part of this one.
    if (await projectMovedAway(core.root, name)) continue;
    const loaded = await loadProjectFolder(core, name, (rel, rec) => {
      // FR-803 (R796): the library opens without it; it is said, by its folder (the researcher's own name, never in the
      // detail), and nothing in its folder is read further or ever written, moved or removed. R798 3: so is a record
      // that cannot be opened, by a warning of its own kind.
      if (core.integrityWarnings.some((w) => LEFT_OUT_AT_OPENING.has(w.kind) && w.file === rel)) return;
      core.integrityWarnings.push(
        rec.kind === "damaged"
          ? {
              projectId: "*",
              kind: "project-record-damaged",
              file: rel,
              detail: `a project folder's record file (project.json) is damaged (${rec.damage}); that project was not opened and nothing in its folder was changed`,
            }
          : {
              projectId: "*",
              kind: "project-record-unreadable",
              file: rel,
              detail: `a project folder's record file (project.json) could not be opened (${rec.code}); that project was not opened and nothing in its folder was changed`,
            },
      );
    });
    if (loaded) out.push(loaded);
  }
  return out;
}

/**
 * Reads one project folder `Projects/<name>`: null when it holds no project, or a project whose record is damaged or
 * cannot be opened (FR-803, R798 3: then `onDamaged` is told, and nothing more of the folder is read).
 */
export async function loadProjectFolder(
  core: RepoCore,
  name: string,
  onDamaged?: (rel: string, rec: LeftOutRecord) => void,
): Promise<{ st: ProjectState; events: Array<AuditEvent | null>; verify: Awaited<ReturnType<typeof AuditStore.load>>["verify"] } | null> {
  const projectsDir = join(core.root, "Projects");
  // R778 M5: an entry of Projects/ that is not a folder holds no project: skipped, silently.
  const rec = await readProjectRecord(core.root, name);
  if (rec.kind === "none") return null;
  const rel = `Projects/${name}`;
  if (rec.kind === "damaged" || rec.kind === "unreadable") {
    onDamaged?.(rel, rec);
    return null;
  }
  const data = rec.data;
  const { store, events, verify } = await AuditStore.load(join(projectsDir, name, "audit"), core.auditSegmentSize);
  const st: ProjectState = {
    project: { ...data.project, folder: rel },
    rel,
    data,
    audit: store,
    sources: new Map(),
    manifest: { formatVersion: 1, sources: [] },
  };
  await loadSourceIndex(core, st);
  return { st, events, verify };
}

/** Source id → folder, from manifest.json (encrypted) or by reading each source.json. */
async function loadSourceIndex(core: RepoCore, st: ProjectState): Promise<void> {
  if (core.encrypted(st)) {
    const raw = await readMaybe(core.abs(`${st.rel}/manifest.json`));
    if (raw) st.manifest = JSON.parse(raw.toString("utf8")) as Manifest;
    for (const e of st.manifest.sources) st.sources.set(e.id, e.folder);
    return;
  }
  let names: string[] = [];
  try {
    names = await fsp.readdir(core.abs(`${st.rel}/Sources`));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  for (const name of names) {
    // FR-792: the one rule of which entries are read as a source folder, shared with the index rebuild.
    if (!maySourceFolder(name)) continue;
    const raw = await readSourceRecord(core.abs(`${st.rel}/Sources/${name}/source.json`));
    if (!raw) continue;
    try {
      const j = JSON.parse(raw.toString("utf8")) as { source?: { id?: unknown } };
      if (typeof j.source?.id === "string") st.sources.set(j.source.id, `${st.rel}/Sources/${name}`);
    } catch {
      // unreadable source.json: left for "rebuild from folder" to report
    }
  }
}
