/**
 * Moving a library inside the app (spec 4.5): plan → copy → verify → switch,
 * then, only after explicit confirmation, delete the old copy. ADR 0008.
 *
 * Nothing in the source is deleted or changed before every file has been
 * re-read at the destination and its SHA-256 matched against the source. The
 * move holds the source lock throughout, so nothing writes to it meanwhile.
 * Each project's residency rules decide whether it may go to the destination;
 * a project that may not can be excluded and stays behind in the old folder,
 * which then becomes a separate library.
 *
 * The switch is a list of idempotent steps recorded in the destination's
 * journal (phase `switching`) before the first of them runs, so a crash in the
 * middle is finished by `completeMove` (or by rerunning `executeMove`). While
 * the journal exists the destination opens read-only (`move-incomplete`); the
 * old copy is marked with MOVED.json and opens read-only (`moved`).
 */
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, type Stats } from "node:fs";
import * as fsp from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { dateRuleZone, evaluate, newId, parseGovernance, type PolicyDecision, type ResidencyKind } from "@ao/core";
import { MOVE_FOLDER_STALE_COPY_TEXT, MOVE_FOLDER_UNFINISHED_TEXT } from "@ao/shared";
import { scrubPaths } from "./app-settings.js";
import { KeyRing } from "./crypto/keys.js";
import type { Deps } from "./deps.js";
import { beforePlace, copyFileAtomic, isTempNameOf, removeTempFilesOf, writeFileAtomic } from "./fs/atomic.js";
import { checkpointTruncate, INDEX_FILE, type IndexHandle } from "./index/db.js";
import { FINDER_FILES, MOVED_MARKER, MOVE_JOURNAL, entriesBesidesFinderFiles, holdLibrary, holdsLibrary, holdsLibraryOnceAnswered, isClosed, keepLockFile, openForWriting, lockLost, lockSure, movedAwayKey, openLibraryInternal, projectIdIn, projectMovedAway, type Library, type LibraryJson } from "./library.js";
import { classifyLocation, type Location, type LocationEnv } from "./location.js";
import { acquireLock, lockStamp, peekLock, readLock, releaseLock, startHeartbeat, withinLockAnswer } from "./lock.js";
import {
  OldCopiesUnreadableError,
  addPendingOldCopy,
  getPendingOldCopy,
  isExpired,
  moveFinished,
  listPendingOldCopies,
  listUnfinishedMoves,
  markPendingComplete,
  readVerifiedHashes,
  markPendingDeleted,
  markedBefore,
  sameFolder,
  type PendingOldCopy,
} from "./old-copies.js";
import { carryApprovedFolders } from "./import/approved-folders.js";
import { carryWatchSettings } from "./import/watch.js";
import { carryZoteroSync } from "./import/zotero-sync-settings.js";
import { addKnownPath, registerLibrary } from "./registry.js";
import { PathEscapeError } from "./repo/errors.js";
import { assertContained } from "./repo/io.js";
import { AnchorStore } from "./repo/audit-store.js";
import { carryOutbox, holdEntry, holdOutbox, holdsLock, newAttentionId, outboxTakes, projectFolderOf, projectFolders, reasonOf, writeAttention, writeOutbox, type AttentionRecord, type HeldFor, type UnrecordedAudit } from "./repo/attention.js";
import { KEPT_WARNINGS_FILE, readKeptWarnings } from "./repo/kept-warnings.js";
import { openRepo, openRepoForMove, recordOrMark, recoveryPendingProjects, repoLibrary, type Repo } from "./repo/repo.js";
import { SimulatedCrash } from "./repo/seams.js";
import { parseProjectJson } from "./repo/state.js";

export { MOVE_JOURNAL, MOVED_MARKER };
export { listPendingOldCopies, listUnfinishedMoves };
export type { PendingOldCopy } from "./old-copies.js";

/** Library folders every library has (see createLibrary); recreated at the destination when not copied. */
const LIBRARY_DIRS = ["Projects", "Exports", "Backups", ".cache", ".tmp"];
/** Never copied: the lock, transaction scratch space, SQLite side files (checkpointed or rebuildable), move markers. */
const NEVER_COPIED = new Set([".lock", ".tmp", `${INDEX_FILE}-wal`, `${INDEX_FILE}-shm`, `${INDEX_FILE}-journal`, MOVE_JOURNAL, MOVED_MARKER]);
/**
 * Library-level data that may hold any project's content (index rows, exports,
 * backups, caches). When projects are excluded it stays behind with them; the
 * index is rebuilt at the destination from the files.
 */
const SHARED_DERIVED = new Set([INDEX_FILE, "Exports", "Backups", ".cache"]);
const JOURNAL_EVERY_FILES = 50;
const JOURNAL_EVERY_MS = 5000;
const MAX_LISTED = 20;
const TEMP_FILE = /\.tmp-[0-9a-f]+$/;
const PLAUSIBLE: ResidencyKind[] = ["device", "removable", "network"];

export type MoveRefusal =
  | "read-only"
  | "pending-writes"
  | "overlap"
  | "destination-not-empty"
  | "policy-denied"
  | "unknown-project"
  | "unreadable-project"
  | "name-collision"
  | "old-copy-in-use"
  /** deleteOldCopy: another computer opened the old copy while it was being deleted; what is left stays (FR-1188). */
  | "old-copy-taken"
  /** finishMoveAt: the library's new place is open on another computer. */
  | "in-use"
  /** deleteOldCopy: the move of this old copy has not finished (its journal is still at the new place, R583 M2). */
  | "move-unfinished"
  /** finishMoveAt: the library at the new place was saved by a newer version of the app. */
  | "newer-format"
  | "nothing-to-complete";

/** The move may not start (or the old copy may not be deleted now); nothing was changed ("old-copy-taken" aside). */
export class MoveNotAllowedError extends Error {
  override name = "MoveNotAllowedError";
  constructor(
    readonly code: MoveRefusal,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Files that could not be copied faithfully: symbolic links or special files in
 * the library, or destination files that are missing, different, or
 * unexpected. The source and the registry are unchanged; the destination and
 * its journal are left in place for inspection (a rerun resumes).
 */
export class MoveVerificationError extends Error {
  override name = "MoveVerificationError";
  constructor(
    /** Up to 20 library-relative paths. */
    readonly paths: string[],
    /** How many paths failed in all. */
    readonly total: number,
    detail: string,
  ) {
    super(`${detail}: ${paths.join(", ")}${total > paths.length ? ` and ${total - paths.length} more` : ""}`);
  }
}

export class InvalidConfirmTokenError extends Error {
  override name = "InvalidConfirmTokenError";
  constructor(readonly reason: "unknown" | "wrong-root" | "expired") {
    super(
      reason === "expired"
        ? "The offer to delete the old copy has expired (24 hours after the move); the old copy was kept and stays read-only. Delete it by hand if you no longer need it"
        : "This confirmation does not allow deleting that folder (unknown, already used, or for another folder)",
    );
  }
}

export interface MoveProgress {
  phase: "plan" | "copy" | "verify" | "switch";
  filesDone: number;
  fileCount: number;
  bytesDone: number;
  totalBytes: number;
}

export interface ProjectPlan {
  projectId: string;
  name: string;
  /** Library-relative project folder, e.g. `Projects/My Project`. */
  folder: string;
  decision: PolicyDecision;
}

export interface MovePlan {
  /** The destination's residency kind (the stricter of the typed path and its real path). */
  destination: Location;
  /** Every classification considered: the typed path, and its real path when different. */
  destinations: Location[];
  perProject: ProjectPlan[];
  /** `Projects/<n>` folders validly marked as moved to another library: not projects of this library, not copied. */
  projectsMovedAway: string[];
  /** Everything that would be copied with no project excluded. */
  totalBytes: number;
  fileCount: number;
}

export interface PlanOptions {
  /** The open repo of the source library, so projects that refuse writes (recoveryPending) block the move. Never written to. */
  sourceRepo?: Repo;
  now?: Date;
  /** IANA zone for calendar-date rules (default: the system zone). */
  tz?: string;
  actor?: string;
  /**
   * FR-947 (planMove only): runs `look` in a turn of the library's write queue, where no change is being written, and
   * answers what it found; undefined when no turn came in time. Asked for when a write-ahead marker is met.
   */
  inWriteTurn?: (look: () => Promise<number>) => Promise<number | undefined>;
}

export interface MoveOptions extends Omit<PlanOptions, "now" | "inWriteTurn"> {
  deps: Deps;
  env: LocationEnv;
  excludeProjectIds?: string[];
  /** Called as work progresses; throwing (or rejecting) aborts the move like an interruption. */
  onProgress?: (p: MoveProgress) => void | Promise<void>;
  /**
   * The library's open index. It is checkpointed before the copy, so `library.sqlite` is complete without its WAL, and
   * the move closes it together with the source library, before the source's lock is released (R570 b).
   */
  index?: IndexHandle;
  /** An already-open repo on the destination library (rare); otherwise the move opens the destination itself. */
  destRepo?: Repo;
}

export interface MoveResult {
  newRoot: string;
  verified: true;
  /** Pass to deleteOldCopy (single use, valid 24 hours, this process only; after a restart use `{ confirm: true }`). */
  confirmToken: string;
  fileCount: number;
  totalBytes: number;
  /** Files copied by this run (a resumed run skips files already copied and verified). */
  filesCopied: number;
  /** `Projects/<n>` folders validly marked as moved to another library; they were not moved. */
  projectsMovedAway: string[];
  /** Problems after the switch that did not undo it (e.g. an audit event that could not be appended). */
  warnings: string[];
}

interface Walked {
  files: Array<{ rel: string; size: number; mode: number }>;
  dirs: Array<{ rel: string; mode: number }>;
  /** Symbolic links and special files. */
  odd: string[];
}

export type SwitchStep = "register" | "mark-old" | "close-source" | "audit-split" | "audit-move" | "finalize";

/** The switch, planned in full before its first step. No absolute paths: the old root is in the pending record (app config). */
interface SwitchPlan {
  moveId: string;
  pendingId: string;
  libraryName: string;
  steps: SwitchStep[];
  done: SwitchStep[];
  remainingLibraryId?: string;
  movedFolders: string[];
  movedProjectIds: string[];
  excludedProjectIds: string[];
  projectsMovedAway: string[];
  fileCount: number;
  totalBytes: number;
  details: Record<string, unknown>;
}

interface Journal {
  libraryId: string;
  fromHint: string;
  startedAt: string;
  filesDone: string[];
  phase?: "copying" | "switching";
  switch?: SwitchPlan;
}

/**
 * Test seams: simulate a crash right after a switch step. Only tests set them (by a deep import of this module: the
 * package's index does not export them); unset, which they are in the app, they do nothing.
 */
export const moveSeams: {
  /** `"switching-journal"`: right after the switching journal is written, before the old copy is marked (FR-068, R607). */
  crashAfter?: SwitchStep | "switching-journal";
  /** deleteOldCopy: reading this old-copy folder fails. */
  unreadableDir?: string;
  /**
   * One write of the switch fails as on a full disk (once): the journal's write after step `after`, the marking of the
   * old copy's record as complete, or the removal of the journal (FR-755).
   */
  fail?: { at: "journal"; after: SwitchStep } | { at: "mark-complete" } | { at: "unlink" } | { at: "split-mark"; afterFolders: number } | { at: "mark-old"; code: string } | { at: "moved-away-record" };
  /** deleteOldCopy of a split (FR-799): the process dies (once) before removing a moved backup, when `afterBackups` are removed. */
  crashInDelete?: { afterBackups: number };
  /** The walk of a library (FR-823): runs before each folder is listed, the walk's top included. */
  beforeReaddir?: (dir: string) => Promise<void>;
  /** The walk of a library (FR-823): runs after each folder is listed, before any of its entries is looked at. */
  afterReaddir?: (dir: string, names: readonly string[]) => Promise<void>;
} = {};
/** Throws the seam's simulated "no space left" once, when it names `at` (and `after`: the step, or how many moved folders a split has marked). */
function failSeam(at: "journal" | "mark-complete" | "unlink" | "split-mark" | "moved-away-record", after?: SwitchStep | number): void {
  const f = moveSeams.fail;
  if (!f || f.at !== at || (f.at === "journal" && f.after !== after) || (f.at === "split-mark" && f.afterFolders !== after)) return;
  moveSeams.fail = undefined;
  throw Object.assign(new Error("no space left on device (simulated)"), { code: "ENOSPC" });
}
export class SimulatedMoveCrash extends Error {
  override name = "SimulatedMoveCrash";
}

const abs = (root: string, rel: string) => join(root, ...rel.split("/"));
const hintFor = (root: string, deps: Pick<Deps, "hostname">) => `${deps.hostname}:${basename(root)}`;
const isWin = process.platform === "win32";
const permBits = (mode: number) => mode & 0o777;
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * What a walk does with an entry that is gone by the time it is looked at (ENOENT): "fail" throws it; "skip" leaves it
 * out — a file, or a folder below the top with what it held — as the work of a library in use removes and renames its
 * own temporary files meanwhile (FR-823). In "skip" an entry is gone only when its folder, read once more, no longer
 * lists it (a name that is listed but can never be looked at still fails), and the top itself gone fails, before or
 * after its own listing. Every other failure throws in both.
 */
type Vanished = "fail" | "skip";
/** The one failure that can say an entry is gone (FR-823), of the entry or of the folder read again. */
const isGone = (err: unknown) => (err as NodeJS.ErrnoException).code === "ENOENT";

/** Walks `root` without following links; `skip(rel)` prunes files and whole folders. */
async function walk(root: string, skip: (rel: string) => boolean, vanished: Vanished = "fail"): Promise<Walked> {
  const out: Walked = { files: [], dirs: [], odd: [] };
  let leftOut = false;
  /** "skip": each folder's names as it was last read again (none when it was gone itself). */
  const reread = new Map<string, Set<string>>();
  /**
   * "skip": `err`, met looking at `name` in `dir`, leaves it out only if `dir`, read again, lists it no more (or is gone
   * itself). A name the folder's last reading again already did not list is gone without reading it once more (many
   * entries gone from one folder read it again once, not once each); a name it still listed, or a folder not read again
   * yet, reads it again. A reading again that fails otherwise throws `err`, the entry's own failure (as before FR-823).
   */
  const gone = async (err: unknown, dir: string, name: string): Promise<boolean> => {
    if (vanished !== "skip" || !isGone(err)) return false;
    let listed = reread.get(dir);
    if (!listed || listed.has(name)) {
      let names: string[] = [];
      try {
        names = await fsp.readdir(dir);
      } catch (again) {
        if (!isGone(again)) throw err;
      }
      listed = new Set(names);
      reread.set(dir, listed);
      if (listed.has(name)) return false;
    }
    leftOut = true;
    return true;
  };
  /** False when the folder (below the top) was gone before it could be listed. */
  const visit = async (dir: string, base: string): Promise<boolean> => {
    if (moveSeams.beforeReaddir) await moveSeams.beforeReaddir(dir);
    let names: string[];
    try {
      names = (await fsp.readdir(dir)).sort();
    } catch (err) {
      if (base && (await gone(err, dirname(dir), basename(dir)))) return false;
      throw err;
    }
    if (moveSeams.afterReaddir) await moveSeams.afterReaddir(dir, names);
    for (const name of names) {
      const rel = base ? `${base}/${name}` : name;
      if (skip(rel)) continue;
      const p = join(dir, name);
      let st: Stats;
      try {
        st = await fsp.lstat(p);
      } catch (err) {
        if (await gone(err, dir, name)) continue;
        throw err;
      }
      if (st.isDirectory()) {
        const at = out.dirs.push({ rel, mode: st.mode }) - 1;
        if (!(await visit(p, rel))) out.dirs.splice(at, 1);
      } else if (st.isFile()) {
        out.files.push({ rel, size: st.size, mode: st.mode });
      } else {
        out.odd.push(rel);
      }
    }
    return true;
  };
  await visit(root, "");
  // The top itself gone after its own listing (renamed, its drive taken away): its entries only seemed gone one by one;
  // the walk fails as when the top cannot be listed. Through a link, as the walk reached it: a library opened at a link
  // whose folder went is gone too.
  if (leftOut) await fsp.stat(root);
  return out;
}

function sha256File(path: string): Promise<string> {
  return new Promise((res, rej) => {
    const h = createHash("sha256");
    createReadStream(path)
      .on("error", rej)
      .on("data", (c) => h.update(c))
      .on("end", () => res(h.digest("hex")));
  });
}

const foldsCase = process.platform === "win32" || process.platform === "darwin";
const fold = (s: string) => (foldsCase ? s.toLowerCase() : s);
const sameName = (a: string, b: string) => fold(a) === fold(b);
/** `child` is `parent` or inside it (whole segments; case-insensitive on macOS and Windows). */
function inside(child: string, parent: string): boolean {
  const rel = relative(fold(parent), fold(child));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** Real path of `p`, resolving symbolic links in its existing ancestors. */
async function realish(p: string): Promise<string> {
  let cur = resolve(p);
  const rest: string[] = [];
  for (;;) {
    try {
      return join(await fsp.realpath(cur), ...rest.reverse());
    } catch {
      const up = dirname(cur);
      if (up === cur) return resolve(p);
      rest.push(basename(cur));
      cur = up;
    }
  }
}

async function readJournal(dest: string): Promise<Journal | null> {
  try {
    const j = JSON.parse(await fsp.readFile(join(dest, MOVE_JOURNAL), "utf8")) as Partial<Journal>;
    if (typeof j.libraryId !== "string" || !Array.isArray(j.filesDone)) return null;
    return {
      libraryId: j.libraryId,
      fromHint: String(j.fromHint ?? ""),
      startedAt: String(j.startedAt ?? ""),
      filesDone: j.filesDone.filter((f): f is string => typeof f === "string"),
      ...(j.phase === "switching" && j.switch ? { phase: "switching" as const, switch: j.switch } : { phase: "copying" as const }),
    };
  } catch {
    return null;
  }
}
const writeJournal = (dest: string, j: Journal) => writeFileAtomic(join(dest, MOVE_JOURNAL), JSON.stringify(j));
/**
 * FR-1188: the journal of a running switch, written again only while it is still there. Gone, the move was finished while
 * this computer slept (by another program of it): written anew it would close a library that may be in use by now. The
 * steps left then run without it; each is made once however often it runs.
 */
async function rewriteJournal(dest: string, j: Journal): Promise<void> {
  const place = join(dest, MOVE_JOURNAL);
  const gone = new Error("the journal is gone");
  const there = () => fsp.lstat(place).then(() => {}, (e: NodeJS.ErrnoException) => Promise.reject(e.code === "ENOENT" ? gone : e));
  await writeFileAtomic(place, JSON.stringify(j), { [beforePlace]: there }).catch((e: unknown) => (e === gone ? undefined : Promise.reject(e)));
}

/** `.tmp/txn-*.json` write-ahead markers, including ones recovery cannot parse (those block too). */
async function markerFiles(root: string): Promise<number> {
  const names = await fsp.readdir(join(root, ".tmp")).catch(() => [] as string[]);
  return names.filter((n) => /^txn-.*\.json$/i.test(n)).length;
}

/**
 * acceptMovePlan met a write-ahead marker: a change still being written by work that runs until the move stops it, or a
 * change interrupted earlier — it cannot tell which while that work runs. It judges nothing more (R513 M2): the move's
 * own plan, after the stop, answers in the old order ("pending writes" before the destination and any project's rules).
 */
class PlanAfterStop extends Error {}

/**
 * Shared refusals of planMove and executeMove. Returns the journal of an interrupted move, if any. `checkPending` false
 * (acceptMovePlan, while work may still be writing): a project left refusing changes by an interrupted change (the
 * open repo's own state, which running work does not change) still refuses at once, as "pending writes"; a write-ahead
 * marker ends the early plan with nothing judged (PlanAfterStop), so that no later check is answered before it.
 * `inWriteTurn` (FR-947, the dialog's plan, taken while the library is in use): a marker may be that of a change being
 * written at this instant; it is looked for once more in a turn of the write queue before it refuses. Not for a change
 * the open repo knows as interrupted: that refuses at once.
 */
async function preflight(lib: Library, destRoot: string, repo?: Repo, checkPending = true, inWriteTurn?: PlanOptions["inWriteTurn"]): Promise<Journal | null> {
  if (lib.mode !== "read-write") {
    throw new MoveNotAllowedError("read-only", `The library is open read-only${lib.readOnlyReason ? ` (${lib.readOnlyReason})` : ""}; it cannot be moved`);
  }
  let markers = (await markerFiles(lib.root)) > 0;
  const interrupted = () => repo !== undefined && recoveryPendingProjects(repo).length > 0;
  let recovering = interrupted();
  if (markers && !recovering && checkPending && inWriteTurn) {
    markers = ((await inWriteTurn(() => markerFiles(lib.root))) ?? (await markerFiles(lib.root))) > 0;
    recovering = interrupted(); // the change waited for may have failed and not been undone
  }
  if (markers && !recovering && !checkPending) throw new PlanAfterStop();
  if (markers || recovering) {
    throw new MoveNotAllowedError("pending-writes", "Some changes were interrupted and are not resolved yet; finish or resolve pending writes first (reopen the library)");
  }
  const src = await realish(lib.root);
  const dest = await realish(destRoot);
  if (inside(dest, src) || inside(src, dest)) {
    throw new MoveNotAllowedError("overlap", "The destination must not be the library folder, inside it, or contain it");
  }
  let names: string[];
  try {
    const st = await fsp.stat(destRoot);
    if (!st.isDirectory()) throw new MoveNotAllowedError("destination-not-empty", "The destination exists and is not a folder");
    names = await entriesBesidesFinderFiles(destRoot); // the Finder's own files count as empty (FR-047)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  if (names.length === 0) return null;
  if (names.some((n) => sameName(n, MOVE_JOURNAL))) {
    const j = await readJournal(destRoot);
    if (j?.libraryId === lib.id && j.phase !== "switching") return j;
    // FR-068 (R607 a): a stopped move's switch. One that may be resumed is finished by the move before its plan
    // (finishesSwitch); its folder is still not empty to a plan. Any other is refused in words of its own.
    // R612 I-A: in the words the judgement chose: the delete-words only where the folder is provably a stale copy.
    const judged = j?.phase === "switching" ? await stoppedSwitch(lib, destRoot, j) : "resume";
    if (judged === "stale") throw new MoveNotAllowedError("destination-not-empty", MOVE_FOLDER_STALE_COPY_TEXT);
    if (judged === "unfinished") throw new MoveNotAllowedError("destination-not-empty", MOVE_FOLDER_UNFINISHED_TEXT);
  }
  throw new MoveNotAllowedError("destination-not-empty", "The destination folder is not empty; choose an empty folder");
}

/**
 * FR-068 (R607 a): THE one judgement of a move into the folder `dest` whose journal `j` is in its switching phase. The
 * switch is resumed ("resume") only where all of these hold: (i) the library being moved IS that move's old place (its
 * real path, and its library id); (ii) this computer's record of that very move (the journal's `pendingId`) exists and
 * names both places; (iii) the old copy's mark of THAT move is recorded in the journal as made, or is seen at the old
 * place carrying that move's id (oldCopyShowsMark: a mark without an id, written by an older build, counts here only
 * where the journal records it). In every other case "refuse": the old copy may have gone on as the library and changed
 * since the copy was verified, or the folder is another move's or another copy's. Reads only; writes nothing. The plan
 * (preflight) and the move (finishesSwitch, also when asked without a plan) both decide by it.
 *
 * R612 I-A: a refusal is "stale" ONLY where the folder is provably a stale copy — this computer's record of that move
 * exists and its old place is seen to be the living, unmarked library of the move's library id, or is marked by a mark
 * that names another library or carries another move's id (that move never marked it, and the finishing at an opening
 * refuses the folder). Every other refusal is "unfinished" (that move's mark recorded or seen, a mark without a move's
 * id, an unreadable mark, the old place out of reach or holding another library, the record missing): the folder may
 * then hold the library itself.
 *
 * FR-760 (1), R641 B1: "occupied" for the library that stayed behind after that very split: the plan refuses it in the
 * ordinary "not empty" words, and the move never resumes for it.
 */
async function stoppedSwitch(lib: Pick<Library, "id" | "root" | "appConfigDir">, dest: string, j: Journal): Promise<"resume" | "stale" | "unfinished" | "occupied"> {
  const sw = j.switch;
  if (j.phase !== "switching" || !sw) return "unfinished";
  // FR-760 (1), R641 B1: the library that stayed behind after this very split (its id is the one the split made) is not
  // the library this move moved: the folder is the other library's new place, and to it it holds something like any
  // other ("not empty"). Resuming here finished the other library's split and answered "done" for a move never made.
  if (sw.remainingLibraryId !== undefined && lib.id === sw.remainingLibraryId) return "occupied";
  const rec = await getPendingOldCopy({ appConfigDir: lib.appConfigDir, clock: () => new Date() }, sw.pendingId).catch(() => undefined);
  if (!rec || rec.libraryId !== j.libraryId || rec.moveId !== sw.moveId) return "unfinished";
  const recorded = sw.done.includes("mark-old");
  const seen = recorded ? "this-move" : await oldPlaceShows(rec, j);
  const isOldPlace =
    lib.id === j.libraryId &&
    (await sameFolder(rec.oldRoot, lib.root)) &&
    (await sameFolder(rec.newRoot, dest));
  if (isOldPlace && seen === "this-move") return "resume";
  return seen === "living" || seen === "another" ? "stale" : "unfinished";
}

/**
 * R612 I-A: what the old place of the move `j` (this computer's record `rec`) is seen to show, read once: "this-move" (a
 * mark of this move: the top's MOVED.json, or for a split a moved project's, naming the library and carrying this move's
 * id, or the old folder's library.json rewritten as this split's remaining library), "no-id" (a mark naming the library
 * without a move's id: an older build's, which may be this move's), "unclear" (a mark that cannot be read), "another" (a
 * mark naming another library or carrying another move's id), "living" (no mark at all, and the library.json of the
 * move's library id), "other" (no mark, and another or no library there), "unreachable". In that order of precedence.
 * A folder named MOVED.json is no mark (as staleMoveCopyAt reads it). Reads only.
 */
async function oldPlaceShows(rec: PendingOldCopy, j: Journal): Promise<"this-move" | "no-id" | "unclear" | "another" | "living" | "other" | "unreachable"> {
  if (!(await fsp.stat(rec.oldRoot).then((st) => st.isDirectory(), () => false))) return "unreachable";
  const sw = j.switch!;
  const marks = [join(rec.oldRoot, MOVED_MARKER), ...(rec.split ? sw.movedFolders.map((f) => join(rec.oldRoot, ...f.split("/"), MOVED_MARKER)) : [])];
  const found = new Set<string>();
  for (const p of marks) {
    const there = await fsp.lstat(p).then((st) => !st.isDirectory(), (err: NodeJS.ErrnoException) => (err.code === "ENOENT" ? false : null));
    if (there === false) continue;
    try {
      if (there === null) throw new Error("cannot be looked at");
      const m = JSON.parse(await fsp.readFile(p, "utf8")) as { libraryId?: unknown; moveId?: unknown };
      if (m.libraryId !== j.libraryId) found.add("another");
      else if (m.moveId === undefined) found.add("no-id");
      else found.add(m.moveId === sw.moveId ? "this-move" : "another");
    } catch {
      found.add("unclear");
    }
  }
  let metaId: unknown;
  try {
    metaId = (JSON.parse(await fsp.readFile(join(rec.oldRoot, "library.json"), "utf8")) as Partial<LibraryJson>).libraryId;
  } catch {
    metaId = undefined;
  }
  if (rec.split && sw.remainingLibraryId !== undefined && metaId === sw.remainingLibraryId) found.add("this-move");
  for (const k of ["this-move", "no-id", "unclear", "another"] as const) if (found.has(k)) return k;
  return metaId === j.libraryId ? "living" : "other";
}

const isFile = (p: string) => fsp.lstat(p).then((s) => s.isFile(), () => false);
const isThere = (p: string) => fsp.lstat(p).then(() => true, () => false);

/**
 * The projects in `Projects/`, and folders there that belong to no project of
 * this library (old copies marked MOVED.json, not copied). A folder that
 * looks like a project (governance.yaml or Sources) but whose project.json is
 * missing or unreadable refuses the move: its governance cannot be checked.
 */
async function readProjects(root: string): Promise<{ projects: Array<{ id: string; name: string; folder: string; timeZone?: string }>; movedAway: string[] }> {
  let names: string[] = [];
  try {
    names = (await fsp.readdir(join(root, "Projects"))).sort();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const projects = [];
  const movedAway: string[] = [];
  const unreadable: string[] = [];
  for (const n of names) {
    const folder = `Projects/${n}`;
    const dir = join(root, "Projects", n);
    if (!(await fsp.lstat(dir).then((s) => s.isDirectory(), () => false))) continue;
    if (await projectMovedAway(root, n)) {
      movedAway.push(folder);
      continue;
    }
    let p: { id: string; name: string; timeZone?: string } | null = null;
    if (!n.startsWith(".")) {
      try {
        p = parseProjectJson(JSON.parse(await fsp.readFile(join(dir, "project.json"), "utf8"))).project;
      } catch {
        p = null;
      }
    }
    if (p) projects.push({ id: p.id, name: p.name, folder, ...(p.timeZone ? { timeZone: p.timeZone } : {}) });
    else if ((await isThere(join(dir, "governance.yaml"))) || (await isThere(join(dir, "Sources"))) || (await isThere(join(dir, "project.json")))) {
      unreadable.push(folder);
    }
  }
  if (unreadable.length > 0) {
    throw new MoveNotAllowedError(
      "unreadable-project",
      `These project folders have no readable project.json, so their governance cannot be checked; repair or remove them first: ${unreadable.slice(0, MAX_LISTED).join(", ")}`,
    );
  }
  return { projects, movedAway };
}

const denyOf = (reason: string, warnings: string[] = []): PolicyDecision => ({ result: "deny", reason, warnings });

function skipper(excludedFolders: string[], split: boolean): (rel: string) => boolean {
  return (rel) => {
    if (!rel.includes("/") && NEVER_COPIED.has(rel)) return true;
    if (split && !rel.includes("/") && SHARED_DERIVED.has(rel)) return true;
    // FR-729: a split's kept warnings are divided between the two libraries (splitExtras), never copied whole.
    if (split && rel === KEPT_WARNINGS_FILE) return true;
    // A project-level marker that did not validate stays behind: copied, it might validate at the destination.
    if (/^Projects\/[^/]+\/MOVED\.json$/.test(rel)) return true;
    return excludedFolders.some((f) => rel === f || rel.startsWith(`${f}/`));
  };
}

/**
 * What a split move carries beside the walk of the library (whose library-wide files it skips): `files`, copied as they
 * are and verified like every other (the moved projects' backups, FR-682); `made`, files written at the new place from
 * the old place's own, read again and compared at the verification like every copied file.
 */
interface SplitExtras {
  files: Array<{ rel: string; size: number; mode: number }>;
  made: Map<string, Buffer>;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** A file that cannot be read or parsed is as one that is absent (R772 I1: a torn Backups manifest or state never stops a split). */
const readJsonMaybe = (p: string): Promise<unknown> =>
  fsp
    .readFile(p, "utf8")
    .then((t) => JSON.parse(t) as unknown)
    .catch(() => undefined);

/**
 * The backup-named files in the library's Backups folder at `root` (read only), each with the project it belongs to: its
 * manifest entry's, or, where the manifest does not list it, the state's `owners`, or the record of a backup not settled
 * yet whose own file it is, unless it is certainly unfinished (FR-1142) (undefined where none tells). Where such a backup
 * has no file of its own under its name (another file has it, or it was never given), `names` has its temporary file; where
 * that is gone too and it cannot be told whether the backup was finished, the file under its name counts as its own unless
 * it names another project: it may be that archive, changed since. A
 * manifest or state that cannot be read or parsed is as one that is absent (`manifest`/`state` undefined).
 */
async function backupOwnersAt(root: string): Promise<{ dir: string; names: string[]; ownerOf: (n: string) => string | undefined; renamed: Map<string, string>; manifest: unknown; listed?: Record<string, unknown>[]; state: unknown; proven: Map<string, Record<string, unknown>> }> {
  const { isBackupFileName, isOurs, mayBeBackupOf, pendingOf, proofOf, straysAt, BACKUPS_MANIFEST, BACKUPS_STATE } = await import("./export/backup.js");
  const dir = join(root, "Backups");
  const names = (await fsp.readdir(dir).catch(() => [] as string[])).filter(isBackupFileName).sort();
  const manifest = await readJsonMaybe(join(dir, BACKUPS_MANIFEST));
  const listed = isRecord(manifest) && manifest.formatVersion === 1 && Array.isArray(manifest.backups) ? (manifest.backups as unknown[]).filter(isRecord) : undefined;
  const state = await readJsonMaybe(join(dir, BACKUPS_STATE));
  const owners = isRecord(state) && isRecord(state.owners) ? state.owners : {};
  const unsettled = new Map<string, string>();
  const proven = new Map<string, Record<string, unknown>>();
  /** A listed name that another file has now, and the one the backup was given since. */
  const renamed = new Map<string, string>();
  const recorded = new Set<string>();
  for (const [id, op] of Object.entries(isRecord(state) ? pendingOf(state.pending) : {})) {
    if (op.kind !== "create") continue;
    if (op.tmp) recorded.add(op.tmp);
    const proof = await proofOf(root, id, op, (listed ?? []) as unknown as import("./export/backup.js").BackupEntry[]).catch(() => ({ finished: undefined, file: op.file, sha256: op.entry?.sha256, listed: undefined }));
    if (!proof.file || proof.finished === false) continue;
    const entry = op.entry ?? proof.listed;
    const ours = (n: string) => isOurs(join(dir, n), op.tmp ? join(dir, op.tmp) : undefined, proof.sha256).catch(() => false);
    let file = proof.file;
    let own = await ours(file);
    if (!own && op.file && op.file !== file && (await ours(op.file))) {
      own = true;
      renamed.set(file, op.file);
      file = op.file;
    }
    // The list that proves it may stay behind: the record says it from here on (FR-1142).
    if (proof.listed) proven.set(id, { ...op, file, entry: { ...entry, file }, commits: true });
    const final = join(dir, file);
    const temp = !own && op.tmp !== undefined && (await isFile(join(dir, op.tmp))) ? op.tmp : undefined;
    // Not the archive as recorded: it goes along where it may be that one, or, of a backup known to be finished, where it
    // names the project itself (changed since).
    // One without an entry in its record goes along too where it cannot be told, unless the list says whose that file is.
    const named = entry ?? (proof.finished === undefined && !(listed ?? []).some((b) => b.file === file) ? ({ projectId: op.projectId } as import("./export/backup.js").BackupEntry) : undefined);
    const at = temp ?? (own || (named && (await isFile(final)) && (await mayBeBackupOf(final, named, proof.finished === undefined))) ? file : undefined);
    if (!at) continue;
    unsettled.set(at, op.projectId);
    if (temp) names.push(temp);
  }
  // An archive under a temporary name whose record was lost: the new place makes it one again (FR-1142).
  for (const { tmp, projectId, listed: entry } of await straysAt(root, recorded, (listed ?? []) as unknown as import("./export/backup.js").BackupEntry[])) {
    names.push(tmp);
    unsettled.set(tmp, projectId);
    // Its id comes from its name: a split asks this twice, and compares.
    const h = sha256Of(Buffer.from(tmp));
    if (entry) proven.set(`${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`, { kind: "create", projectId, at: entry.createdAt, tmp, file: entry.file, entry, commits: true });
  }
  const ownerOf = (n: string) => {
    if (renamed.has(n)) return undefined;
    const entry = listed?.find((e) => e.file === n);
    return typeof entry?.projectId === "string" ? entry.projectId : Object.hasOwn(owners, n) && typeof owners[n] === "string" ? owners[n] : unsettled.get(n);
  };
  return { dir, names, ownerOf, renamed, manifest, ...(listed ? { listed } : {}), state, proven };
}

/**
 * FR-682 (R409 c): the moved projects' backups. A backup is one project's (one file per project and time, spec 9): it
 * goes with its project when the Backups manifest names that project as its owner, or, where the manifest does not list
 * it, the backups' state file does (as the look into an old copy tells a backup's project, retention.ts; FR-1142: or its
 * record there of a backup finished and not listed yet). A backup that names neither, or anything else in Backups/
 * (another file, a link), cannot be told and stays. At the new place the
 * manifest lists those backups alone (none written where the old one cannot be read: the new library then makes its own
 * from the backups themselves, as it does for a manifest that is missing), and the state file keeps what it holds of the
 * moved projects (owners of their backups, failures, the notes of their destructions). FR-1142: the record of a
 * backup or prune not settled yet goes with its project too, whose audit log decides it or takes its entry: the new
 * place's first ordinary opening settles it, and the old library, which no longer has the project, writes none.
 * Nothing at the old place is changed by the move: "Delete the old copy"
 * removes the moved backups there, each only while it is what was verified.
 */
async function backupsSplit(root: string, movedProjectIds: readonly string[], extras: SplitExtras): Promise<void> {
  const { pendingOf, BACKUPS_MANIFEST, BACKUPS_STATE } = await import("./export/backup.js");
  const { dir, names, ownerOf, renamed, manifest, listed, state: read, proven } = await backupOwnersAt(root);
  const state = isRecord(read) ? read : {};
  const moved = new Set(movedProjectIds);
  const moving = new Set<string>();
  for (const n of names) {
    const owner = ownerOf(n);
    if (owner === undefined || !moved.has(owner)) continue;
    const st = await fsp.lstat(join(dir, n)).catch(() => null);
    if (!st?.isFile()) continue;
    moving.add(n);
    extras.files.push({ rel: `Backups/${n}`, size: st.size, mode: st.mode });
  }
  if (listed && isRecord(manifest)) {
    // An entry whose archive has only its temporary name goes with that (FR-1142): the new place gives it its name.
    const byTemp = (e: Record<string, unknown>) => [...proven.values()].some((op) => op.file === e.file && op.projectId === e.projectId && typeof op.tmp === "string" && moving.has(op.tmp));
    const backups = listed
      .map((e) => (typeof e.file === "string" && renamed.has(e.file) ? { ...e, file: renamed.get(e.file) } : e))
      .filter((e) => typeof e.file === "string" && (moving.has(e.file) || byTemp(e)));
    const unresolved = Array.isArray(manifest.unresolved) ? (manifest.unresolved as unknown[]).filter((f): f is string => typeof f === "string" && moving.has(f)) : [];
    if (backups.length || unresolved.length) {
      extras.made.set(`Backups/${BACKUPS_MANIFEST}`, Buffer.from(`${JSON.stringify({ formatVersion: 1, backups, ...(unresolved.length ? { unresolved } : {}) }, null, 2)}
`));
    }
  }
  const pick = (v: unknown, keep: (k: string) => boolean) => (isRecord(v) ? Object.fromEntries(Object.entries(v).filter(([k]) => keep(k))) : {});
  const ofMoved = (k: string) => moved.has(k);
  // A removal's record without the files still here that do not go along: they were not removed.
  const pending = Object.entries(pendingOf(state.pending)).flatMap(([id, op]) =>
    moved.has(op.projectId) ? [[id, op.kind === "prune" ? { ...op, files: op.files.filter((f) => moving.has(f) || !names.includes(f)) } : (proven.get(id) ?? op)] as const] : [],
  );
  for (const [id, op] of proven) if (moved.has(String(op.projectId)) && !pending.some(([known]) => known === id)) pending.push([id, op] as never);
  const out = {
    formatVersion: 1,
    owners: pick(state.owners, (f) => moving.has(f)),
    failures: pick(state.failures, ofMoved),
    pending: Object.fromEntries(pending),
    undestroyed: pick(state.undestroyed, ofMoved),
    destructionProblems: pick(state.destructionProblems, ofMoved),
    retries: pick(state.retries, (k) => [...moved].some((id) => k.startsWith(`${id}:`))),
    oldCopiesUndestroyed: pick(state.oldCopiesUndestroyed, ofMoved),
  };
  const { oldCopiesUndestroyed, ...rest } = out;
  if (Object.values(out).some((v) => isRecord(v) && Object.keys(v).length > 0)) {
    // As the state's own writer writes it (backup.ts): the old copies' notes only when there are any.
    extras.made.set(`Backups/${BACKUPS_STATE}`, Buffer.from(`${JSON.stringify(Object.keys(oldCopiesUndestroyed).length ? out : rest, null, 2)}
`));
  }
}

/**
 * FR-729 (R484 g): the kept warnings (recovery-warnings.json) divided by the projects they name. A warning this build
 * reads that names a moved project goes with it (`moving`, written at the new place); every other entry — one naming a
 * project that stays, or no project, or one another build wrote that this one cannot read — stays with the old library
 * (`staying`, the old file rewritten without the moving ones). A file that cannot be read or is of a later format cannot
 * be told apart: undefined, it stays with the old library only, untouched. Undefined too when nothing moves.
 */
async function keptWarningsSplit(root: string, movedProjectIds: readonly string[]): Promise<{ moving: string; staying: string } | undefined> {
  const kept = await readKeptWarnings(root);
  if (kept === "damaged" || kept.newer) return undefined;
  const moving = kept.list.filter((w) => movedProjectIds.includes(w.projectId));
  if (moving.length === 0) return undefined;
  const staying = kept.list.filter((w) => !movedProjectIds.includes(w.projectId));
  // As the file's own writer writes it (kept-warnings.ts): another build's entries first, as they were.
  return {
    moving: JSON.stringify({ formatVersion: 1, warnings: moving }),
    staying: JSON.stringify({ formatVersion: 1, warnings: [...kept.others, ...staying] }),
  };
}

/** What a split moving `movedProjectIds` carries beside its walk of the library at `root` (read only). */
async function splitExtras(root: string, movedProjectIds: readonly string[]): Promise<SplitExtras> {
  const out: SplitExtras = { files: [], made: new Map() };
  const warnings = await keptWarningsSplit(root, movedProjectIds);
  if (warnings) out.made.set(KEPT_WARNINGS_FILE, Buffer.from(warnings.moving));
  await backupsSplit(root, movedProjectIds, out);
  return out;
}
const sha256Of = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/** The verification's words, before the paths it names. */
const VERIFICATION_FAILED = "Verification failed; nothing was switched or deleted";

function abortOnOdd(w: Walked): void {
  if (w.odd.length > 0) {
    throw new MoveVerificationError(w.odd.slice(0, MAX_LISTED), w.odd.length, "The library contains symbolic links or special files, which are not moved");
  }
}

/** Paths that would land on the same name where names are compared case-insensitively or after Unicode normalization. */
function assertNoCollisions(w: Walked): void {
  const seen = new Map<string, string>();
  const pairs: string[] = [];
  for (const rel of [...w.dirs.map((d) => d.rel), ...w.files.map((f) => f.rel)]) {
    const key = rel.normalize("NFC").toLowerCase();
    const other = seen.get(key);
    if (other !== undefined) pairs.push(`${other} ↔ ${rel}`);
    else seen.set(key, rel);
  }
  if (pairs.length > 0) {
    throw new MoveNotAllowedError(
      "name-collision",
      `These names differ only in letter case or Unicode form and would collide on many disks; rename one of each pair first: ${pairs.slice(0, MAX_LISTED).join("; ")}${pairs.length > MAX_LISTED ? ` and ${pairs.length - MAX_LISTED} more` : ""}`,
    );
  }
}

/** Package-internal (also backups, R125). Classifications of the typed path and its real path; the first cloud folder, else the real path's. */
export async function locate(destRoot: string, env: LocationEnv): Promise<{ destination: Location; destinations: Location[] }> {
  const typed = classifyLocation(resolve(destRoot), env);
  const realPath = await realish(destRoot);
  const destinations = realPath === resolve(destRoot) ? [typed] : [typed, classifyLocation(realPath, env)];
  const destination = destinations.find((l) => l.kind === "cloud_folder") ?? destinations[destinations.length - 1]!;
  return { destination, destinations };
}

/** Package-internal (also backups, R125). Each destination candidate: a certain classification as is; an uncertain one as every plausible kind. */
export function candidates(destinations: Location[]): Array<{ loc: Location; guessed: boolean }> {
  const out: Array<{ loc: Location; guessed: boolean }> = [];
  const add = (loc: Location, guessed: boolean) => {
    if (!out.some((c) => c.loc.kind === loc.kind && c.loc.cloudFolderId === loc.cloudFolderId)) out.push({ loc, guessed });
  };
  for (const d of destinations) add(d, !d.certain);
  for (const d of destinations) if (!d.certain) for (const kind of PLAUSIBLE) add({ kind, certain: false }, true);
  return out;
}

/**
 * Checks whether the library can move to `destRoot` and evaluates each
 * project's residency rules for it: for the typed path and its real path
 * (symbolic links resolved), and, where the kind is uncertain, for every
 * plausible kind; any deny denies the project. Throws MoveNotAllowedError for a
 * read-only library, unresolved interrupted writes, an overlapping or
 * non-empty destination, unreadable project folders or colliding names, and
 * MoveVerificationError for symbolic links in the library.
 *
 * The plan the move's dialog shows, taken while the library is in use: an entry gone while it is counted (its folder
 * no longer lists it) is left out of the counts (FR-823). executeMove takes its own plan, strict, once the work is
 * stopped.
 */
export async function planMove(lib: Library, destRoot: string, env: LocationEnv, opts: PlanOptions = {}): Promise<MovePlan> {
  return planWith(lib, destRoot, env, opts, true, "skip");
}

/** planMove, with or without its check for interrupted changes (see preflight), its walk failing or not on an entry gone meanwhile. */
async function planWith(lib: Library, destRoot: string, env: LocationEnv, opts: PlanOptions, checkPending: boolean, vanished: Vanished): Promise<MovePlan> {
  await preflight(lib, destRoot, opts.sourceRepo, checkPending, opts.inWriteTurn);
  const { destination, destinations } = await locate(destRoot, env);
  const now = (opts.now ?? new Date()).toISOString();
  const { projects, movedAway } = await readProjects(lib.root);
  const perProject: ProjectPlan[] = [];
  for (const p of projects) {
    let decision: PolicyDecision | undefined;
    try {
      const cfg = parseGovernance(await fsp.readFile(join(lib.root, ...p.folder.split("/"), "governance.yaml"), "utf8"));
      for (const { loc, guessed } of candidates(destinations)) {
        const d = evaluate(cfg, {
          action: "move",
          projectId: p.id,
          actor: opts.actor ?? "local-user",
          now,
          // The project's zone when set, else the computer's (R160 as amended).
          tz: dateRuleZone(p, "protocol", opts.tz),
          // A guessed kind is refused in words that say it may be that kind (R473 M4).
          move: { destination: loc.kind, ...(loc.cloudFolderId ? { cloudFolderId: loc.cloudFolderId } : {}), ...(guessed ? { uncertain: true } : {}) },
        });
        if (d.result === "deny") {
          decision = d;
          break;
        }
        decision ??= d;
      }
    } catch (e) {
      // Error text is scrubbed of absolute paths where it is captured: it may be recorded (Task 50 N5).
      decision = denyOf(`Policy could not be evaluated: ${scrubPaths(msg(e), [lib.root])}`);
    }
    perProject.push({ projectId: p.id, name: p.name, folder: p.folder, decision: decision ?? denyOf("Policy could not be evaluated") });
  }
  const w = await walk(lib.root, skipper(movedAway, false), vanished);
  abortOnOdd(w);
  assertNoCollisions(w);
  return { destination, destinations, perProject, projectsMovedAway: movedAway, fileCount: w.files.length, totalBytes: w.files.reduce((s, f) => s + f.size, 0) };
}

/** In-memory confirmation tokens → their persisted pending record. */
const tokens = new Map<string, { pendingId: string; deps: Deps; tz?: string; actor?: string }>();

/**
 * A switch interrupted at `dest` that the move finishes, taking no plan: only that very move's, once its old copy is
 * marked (stoppedSwitch, R607 a). Any other switching journal there is refused by the move's plan.
 */
async function finishesSwitch(lib: Library, dest: string): Promise<boolean> {
  const prior = await readJournal(dest);
  return prior?.phase === "switching" && (await stoppedSwitch(lib, dest, prior)) === "resume";
}

/**
 * The move's refusals of its plan: a project to exclude that is not here; projects whose rules deny it, each audited.
 * Accepted, the projects moved.
 */
async function refuseUnaccepted(lib: Library, dest: string, plan: MovePlan, exclude: string[], opts: MoveOptions): Promise<ProjectPlan[]> {
  const { deps } = opts;
  const known = new Set(plan.perProject.map((p) => p.projectId));
  const unknown = exclude.filter((id) => !known.has(id));
  if (unknown.length > 0) throw new MoveNotAllowedError("unknown-project", `No such project in this library: ${unknown.join(", ")}`);
  const moved = plan.perProject.filter((p) => !exclude.includes(p.projectId));
  const denied = moved.filter((p) => p.decision.result === "deny");
  if (denied.length > 0) {
    // Each refusal is audited in the refused project (Task 50); one that cannot be is marked for the next open.
    const details = {
      op: "library.move",
      toHint: hintFor(dest, deps),
      destinationKind: plan.destination.kind,
      destinationCertain: plan.destinations.every((d) => d.certain),
      ...(plan.destination.cloudFolderId ? { cloudFolderId: plan.destination.cloudFolderId } : {}),
    };
    let unrecorded = false;
    for (const p of denied) {
      const reason = p.decision.result === "deny" ? p.decision.reason : "";
      const w = await auditOrMark(lib.root, p.projectId, p.folder, opts.sourceRepo, lib, "move", details, { actor: opts.actor, deps }, { libraryId: lib.id, held: (await holdsLock(lib)) ? lib : undefined }, { reason });
      if (w?.includes("either")) unrecorded = true;
    }
    const why = denied.map((p) => `${p.name}: ${p.decision.result === "deny" ? p.decision.reason : ""}`).join("; ");
    throw new MoveNotAllowedError(
      "policy-denied",
      `Some projects may not be moved there (exclude them or choose another destination): ${why}${unrecorded ? " (this refusal could not be recorded in the audit log)" : ""}`,
    );
  }
  return moved;
}

/**
 * R503 l (FR-733): the move's own plan, accepted or refused, for a caller that must stop work still writing in the
 * library (a running transcription) only once the move is accepted. The same code as executeMove's first steps — a
 * switch already decided is accepted (the move finishes it); otherwise the plan is taken and refused as executeMove
 * refuses it (each policy refusal audited in its project), in executeMove's order — and nothing is written at the
 * destination. Two things it leaves to executeMove, which takes its plan again once that work has stopped: a write-ahead
 * marker in the library (a change still being written by the running work, or one interrupted earlier: it judges
 * nothing after it, so that "pending writes" is still answered before the destination and any project's rules, unaudited,
 * R513 M2), and any failure that is not one of the move's refusals (a file that changed under the plan's walk). A project
 * left refusing changes by an interrupted change is refused here at once, as executeMove refuses it. Nothing of this
 * plan is used by executeMove.
 */
export async function acceptMovePlan(lib: Library, destRoot: string, opts: MoveOptions): Promise<void> {
  const { deps, env } = opts;
  const dest = resolve(destRoot);
  try {
    if (await finishesSwitch(lib, dest)) return;
    const exclude = [...new Set(opts.excludeProjectIds ?? [])].sort();
    const plan = await planWith(lib, dest, env, { sourceRepo: opts.sourceRepo, now: deps.clock(), tz: opts.tz, actor: opts.actor }, false, "fail");
    await refuseUnaccepted(lib, dest, plan, exclude, opts);
  } catch (err) {
    // PlanAfterStop: an interrupted change may be there; the plan after the stop judges it first, as before (R513 M2).
    if (err instanceof PlanAfterStop) return;
    if (err instanceof MoveNotAllowedError || err instanceof MoveVerificationError) throw err;
  }
}

/**
 * Copies the library to `destRoot`, verifies every file, and switches to it.
 * Resumable: `<dest>/.move-journal.json` records the files copied so far, and
 * a rerun skips those whose destination copy still matches the source. A rerun
 * after a crash during the switch finishes the switch (see completeMove).
 */
export async function executeMove(lib: Library, destRoot: string, opts: MoveOptions): Promise<MoveResult> {
  const { deps, env } = opts;
  const dest = resolve(destRoot);
  const progress = async (p: MoveProgress) => {
    await opts.onProgress?.(p);
  };

  // A switch interrupted by a crash, its old copy marked: finish it (the source is closed as the move would have).
  if (await finishesSwitch(lib, dest)) {
    return completeMove(dest, deps, env, { source: lib, index: opts.index, tz: opts.tz, actor: opts.actor, destRepo: opts.destRepo });
  }

  const exclude = [...new Set(opts.excludeProjectIds ?? [])].sort();
  // The move's own plan, after the stop: strict, as each of its walks (an entry gone now is a change during the move).
  const plan = await planWith(lib, dest, env, { sourceRepo: opts.sourceRepo, now: deps.clock(), tz: opts.tz, actor: opts.actor }, true, "fail");
  await progress({ phase: "plan", filesDone: 0, fileCount: plan.fileCount, bytesDone: 0, totalBytes: plan.totalBytes });
  const moved = await refuseUnaccepted(lib, dest, plan, exclude, opts);
  const excludedFolders = plan.perProject.filter((p) => exclude.includes(p.projectId)).map((p) => p.folder);
  const { movedAway } = await readProjects(lib.root);
  const journal = await preflight(lib, dest, opts.sourceRepo);
  // FR-068 (R607 b): a resumed copy writes nothing before the destination is walked: a symbolic link or special file
  // there (one in place of a folder would take the copy outside the folder) refuses, in the verification's words.
  if (journal) {
    const odd = (await walk(dest, () => false)).odd;
    if (odd.length > 0) throw new MoveVerificationError(odd.slice(0, MAX_LISTED), odd.length, VERIFICATION_FAILED);
  }

  if (opts.index?.isOpen) checkpointTruncate(opts.index.db);
  const split = excludedFolders.length > 0;
  // FR-1111: a split needs this computer's record of the audit logs below. One that cannot be read stops the move here,
  // before the long copy.
  const records = AnchorStore.forConfigDir(deps.appConfigDir);
  if (split) await records.checkReadable();
  const skip = skipper([...excludedFolders, ...movedAway], split);
  const src = await walk(lib.root, skip);
  abortOnOdd(src);
  const movedIds = moved.map((p) => p.projectId);
  const extras: SplitExtras = split ? await splitExtras(lib.root, movedIds) : { files: [], made: new Map() };
  src.files.push(...extras.files);
  const fileCount = src.files.length + extras.made.size;
  const totalBytes = src.files.reduce((s, f) => s + f.size, 0) + [...extras.made.values()].reduce((s, b) => s + b.length, 0);

  // Copy.
  await fsp.mkdir(dest, { recursive: true });
  const fromHint = hintFor(lib.root, deps);
  const j: Journal = journal ?? { libraryId: lib.id, fromHint, startedAt: deps.clock().toISOString(), filesDone: [] };
  j.phase = "copying";
  const expected = new Set([...src.files.map((f) => f.rel), ...extras.made.keys()]);
  // Journaled files are never trusted: each is re-hashed against the source before it is skipped.
  const journaled = new Set(j.filesDone.filter((f) => expected.has(f)));
  const done = new Set(journaled);
  const flush = () => writeJournal(dest, { ...j, filesDone: [...done] });
  await flush();
  // Temp files of an interrupted copy (ours: they shadow a file this move copies).
  const leftovers = await walk(dest, (rel) => rel === ".tmp");
  for (const f of leftovers.files) {
    const base = f.rel.replace(TEMP_FILE, "");
    if (TEMP_FILE.test(f.rel) && (expected.has(base) || base === MOVE_JOURNAL)) await fsp.unlink(abs(dest, f.rel));
  }
  for (const d of src.dirs) await fsp.mkdir(abs(dest, d.rel), { recursive: true });
  for (const d of LIBRARY_DIRS) await fsp.mkdir(join(dest, d), { recursive: true });

  let filesDone = 0;
  let bytesDone = 0;
  let filesCopied = 0;
  let sinceFlush = 0;
  let lastFlush = Date.now();
  await progress({ phase: "copy", filesDone, fileCount, bytesDone, totalBytes });
  try {
    for (const f of src.files) {
      const from = abs(lib.root, f.rel);
      const to = abs(dest, f.rel);
      let skipIt = false;
      if (journaled.has(f.rel)) {
        const st = await fsp.lstat(to).catch(() => null);
        skipIt =
          st !== null &&
          st.isFile() &&
          (isWin || permBits(st.mode) === permBits(f.mode)) &&
          (await sha256File(to)) === (await sha256File(from));
      }
      if (!skipIt) {
        await copyFileAtomic(from, to, { mode: permBits(f.mode) });
        filesCopied++;
      }
      done.add(f.rel);
      filesDone++;
      bytesDone += f.size;
      sinceFlush++;
      if (sinceFlush >= JOURNAL_EVERY_FILES || Date.now() - lastFlush >= JOURNAL_EVERY_MS) {
        await flush();
        sinceFlush = 0;
        lastFlush = Date.now();
      }
      await progress({ phase: "copy", filesDone, fileCount, bytesDone, totalBytes });
    }
  } finally {
    await flush().catch(() => {});
  }
  // What a split writes at the new place from the old place's own files (FR-729), each time whole.
  for (const [rel, bytes] of extras.made) await writeFileAtomic(abs(dest, rel), bytes, { mode: 0o600 });
  // Folder permissions last, so a read-only folder does not block copying into it.
  if (!isWin) {
    for (const d of [...src.dirs].reverse()) await fsp.chmod(abs(dest, d.rel), permBits(d.mode)).catch(() => {});
  }

  // Verify: re-read both sides; never trust what the copy reported.
  await progress({ phase: "verify", filesDone: 0, fileCount, bytesDone: 0, totalBytes });
  const bad: string[] = [];
  const again = await walk(lib.root, skip);
  // A split's moved backups, found again as the copy found them (FR-682).
  const madeAgain: SplitExtras = split ? await splitExtras(lib.root, movedIds) : { files: [], made: new Map() };
  again.files.push(...madeAgain.files);
  const nowSet = new Set(again.files.map((f) => f.rel));
  for (const rel of [...again.files.map((f) => f.rel), ...again.odd]) if (!expected.has(rel)) bad.push(rel); // appeared in the source
  // What was written from the old place's files is made again from them now, and must be what the new place holds.
  for (const rel of madeAgain.made.keys()) if (!extras.made.has(rel)) bad.push(rel);
  const hashes: Record<string, string> = {};
  filesDone = 0;
  bytesDone = 0;
  for (const f of src.files) {
    const to = abs(dest, f.rel);
    const st = await fsp.lstat(to).catch(() => null);
    if (!nowSet.has(f.rel) || !st?.isFile() || (!isWin && permBits(st.mode) !== permBits(f.mode))) {
      bad.push(f.rel);
    } else {
      const [a, b] = await Promise.all([sha256File(abs(lib.root, f.rel)), sha256File(to)]);
      if (a !== b) bad.push(f.rel);
      else hashes[f.rel] = a;
    }
    filesDone++;
    bytesDone += f.size;
    await progress({ phase: "verify", filesDone, fileCount, bytesDone, totalBytes });
  }
  for (const [rel] of extras.made) {
    const now = madeAgain.made.get(rel);
    const at = await fsp.readFile(abs(dest, rel)).catch(() => null);
    if (!now || !at || sha256Of(now) !== sha256Of(at)) bad.push(rel);
    else hashes[rel] = sha256Of(at);
  }
  const dirSet = new Set([...src.dirs.map((d) => d.rel), ...LIBRARY_DIRS]);
  const atDest = await walk(dest, (rel) => rel === MOVE_JOURNAL || rel === ".tmp");
  // The Finder's own files at the destination's top (there before the move, which counted the folder as empty; FR-047) are left.
  for (const f of atDest.files) if (!expected.has(f.rel) && !FINDER_FILES.has(f.rel)) bad.push(f.rel);
  for (const d of atDest.dirs) if (!dirSet.has(d.rel)) bad.push(d.rel);
  bad.push(...atDest.odd);
  if (bad.length > 0) {
    const uniq = [...new Set(bad)];
    throw new MoveVerificationError(uniq.slice(0, MAX_LISTED), uniq.length, VERIFICATION_FAILED);
  }

  // Switch: plan every step, record it, then run the steps.
  await progress({ phase: "switch", filesDone: fileCount, fileCount, bytesDone: totalBytes, totalBytes });
  const movedProjectIds = moved.map((p) => p.projectId).sort();
  const moveId = newId();
  // FR-1111: the library that stays gets a new id, and this computer's record of its audit logs goes by that id: it is
  // carried over before anything is switched, so that every later opening there, after a crash too, has it to compare with.
  // Until library.json carries the new id, nothing reads these records. A failure stops the move here.
  const remainingLibraryId = split ? newId() : undefined;
  if (remainingLibraryId) await records.carryOver(lib.id, remainingLibraryId, [...exclude, "*"]);
  // FR-1134: the folders approved for imports were approved for the library as a whole, so the half that stays keeps them
  // too: copied once, here, before that half exists, so that nothing approved for either half later reaches the other
  // (a finishing does not copy again). A convenience: a list that cannot be read or written never stops a split, and the
  // library that stays then asks again.
  if (remainingLibraryId) await carryApprovedFolders(deps.appConfigDir, lib.id, remainingLibraryId).catch(() => {});
  // Durably, before the old copy is marked: the destination stays findable after any crash
  // (listUnfinishedMoves, Library.movedTo, and the registry's known paths).
  // A list that cannot be read stops the move here, before anything is switched (Task 68, ruling 1).
  const rec = await addPendingOldCopy(
    deps,
    {
      oldRoot: resolve(lib.root),
      newRoot: dest,
      libraryId: lib.id,
      split,
      movedFolders: moved.map((p) => p.folder),
      movedProjectIds,
      movedAway,
      moveId,
    },
    { files: hashes, dirs: src.dirs.map((d) => d.rel) },
  ).catch((err: unknown) => {
    throw err instanceof OldCopiesUnreadableError ? new OldCopiesUnreadableError("move") : err;
  });
  await addKnownPath(lib.id, dest, deps);
  j.phase = "switching";
  j.filesDone = [...done];
  j.switch = {
    moveId,
    pendingId: rec.id,
    libraryName: lib.name,
    steps: ["mark-old", "register", "close-source", ...(split ? (["audit-split"] as const) : []), "audit-move", "finalize"],
    done: [],
    ...(remainingLibraryId ? { remainingLibraryId } : {}),
    movedFolders: moved.map((p) => p.folder),
    movedProjectIds,
    excludedProjectIds: exclude,
    projectsMovedAway: movedAway,
    fileCount,
    totalBytes,
    details: {
      moveId,
      fromHint,
      toHint: hintFor(dest, deps),
      destinationKind: plan.destination.kind,
      destinationCertain: plan.destinations.every((d) => d.certain),
      ...(plan.destination.cloudFolderId ? { cloudFolderId: plan.destination.cloudFolderId } : {}),
      projectsMoved: movedProjectIds,
      projectsExcluded: exclude,
      fileCount,
      totalBytes,
      verified: true,
    },
  };
  await writeJournal(dest, j);
  if (moveSeams.crashAfter === "switching-journal") {
    moveSeams.crashAfter = undefined;
    throw new SimulatedMoveCrash("simulated crash after the switching journal was written");
  }
  const res = await runSwitch(dest, j, rec, deps, { source: lib, compared: true, index: opts.index, tz: opts.tz, actor: opts.actor, destRepo: opts.destRepo });
  return { ...res, filesCopied };
}

interface SwitchContext {
  /** The source library handle, when this process still has it open. */
  source?: Library;
  /** The move itself just compared the old place with what it copied; else a split's old place is compared before it is marked (FR-1188). */
  compared?: boolean;
  /** The source's open index: closed with the source, before its lock is released (R570 b). */
  index?: IndexHandle;
  tz?: string;
  actor?: string;
  destRepo?: Repo;
  /** The old copy's lock, which finishMoveAt holds already (taken before the destination was opened). */
  oldLock?: OldCopyLock | undefined;
  /** Called once the old copy is marked (finishMoveAt releases its lock then). */
  afterMarkOld?: () => Promise<void>;
}

/**
 * Finishes a move whose switch was interrupted (journal phase `switching`):
 * runs the steps not yet done, each idempotent. Needs this device's record of
 * the old copy (app config folder).
 */
export async function completeMove(destRoot: string, deps: Deps, _env?: LocationEnv, ctx: SwitchContext = {}): Promise<MoveResult> {
  const dest = resolve(destRoot);
  const j = await readJournal(dest);
  if (j?.phase !== "switching" || !j.switch) {
    throw new MoveNotAllowedError("nothing-to-complete", "No verified move is waiting to be finished in this folder; rerun the move to resume copying");
  }
  const rec = await getPendingOldCopy(deps, j.switch.pendingId);
  if (!rec) {
    throw new MoveNotAllowedError("nothing-to-complete", "This move was started on another device or its record is missing; finish it on that device");
  }
  // Only at the place this computer's record names, for the library it names (R578): a copy of the destination made by
  // hand, journal and all, is not that move's destination.
  if (!(await sameFolder(rec.newRoot, dest)) || rec.libraryId !== j.libraryId) {
    throw new MoveNotAllowedError("nothing-to-complete", "This folder is not the destination this computer recorded for that move");
  }
  return runSwitch(dest, j, rec, deps, ctx);
}

/**
 * R583: why finishMoveAt did not finish a move that is this computer's own: the journal at the new place cannot be read;
 * the old copy cannot be reached when its marks must be looked at; files at the new place no longer match the move's
 * check (`count`, and whether the old copy at `oldRoot` still matches it: `oldWhole`); a split's projects not yet marked
 * were changed in the library they came from after they were copied; a mark the journal records as made in the old copy
 * is no longer there (removed by hand, R590 N3). Its message carries no path.
 */
export class MoveFinishRefusedError extends Error {
  override name = "MoveFinishRefusedError";
  constructor(
    readonly kind: "journal-damaged" | "old-copy-unreachable" | "files-differ" | "source-changed" | "mark-missing",
    message: string,
    readonly detail: { count?: number; oldRoot?: string; oldWhole?: boolean } = {},
  ) {
    super(message);
  }
}

/**
 * FR-755 (R578, R583): finishes, at an opening of `destRoot`, a move whose switch did not finish — only when it is this
 * computer's own move and `destRoot` is the folder its record names, and only once the old copy was marked as moved (the
 * journal records the step, or the old copy shows the marks: its top's MOVED.json, or for a split a moved project's mark
 * or its rewritten library.json). Returns undefined, writing nothing, when there is nothing this computer may finish here
 * (no journal; a move still copying; no record of the move here, as for a library brought from another computer; another
 * folder than the record's, as for a copy made by hand; the old copy not yet marked, so it is still the library).
 *
 * Before anything is written it checks the new place again against the checksums the move recorded (every file present;
 * the same content, except library.json and the projects' audit logs, which the switch's own steps may have written:
 * present), and for a split whose marking stopped part-way, that the moved projects not yet marked are unchanged in the
 * library they came from. Either failing, it refuses (MoveFinishRefusedError) and writes nothing. The second is asked once
 * more directly before the marks, as a synced folder may deliver while the new place is opened: then no mark is written.
 *
 * It holds the destination's lock for every step (the destination is opened read-write, ignoring the journal; held by
 * another, it refuses) and, when the old copy must be marked again, that copy's own lock for that step. A step that fails
 * throws; the journal then records only the steps that completed, and the next opening tries again.
 *
 * FR-977: its own opening of the destination delivers no waiting note (openRepoForMove). A finishing cut short after such
 * a delivery would be refused at every later opening: the late entry is not one of the lines the check allows, and the
 * note's file, which the move verified, would be gone.
 */
export async function finishMoveAt(destRoot: string, deps: Deps, opts: { tz?: string; actor?: string } = {}): Promise<MoveResult | undefined> {
  const dest = resolve(destRoot);
  const j = await readJournal(dest);
  if (!j) {
    if (await fsp.lstat(join(dest, MOVE_JOURNAL)).then(() => true, () => false)) throw new MoveFinishRefusedError("journal-damaged", "The move's journal at the new place cannot be read");
    return undefined;
  }
  if (j.phase !== "switching" || !j.switch) return undefined;
  const sw = j.switch;
  const rec = await getPendingOldCopy(deps, sw.pendingId).catch(() => undefined);
  if (!rec || !(await sameFolder(rec.newRoot, dest)) || rec.libraryId !== j.libraryId) return undefined;
  const markAgain = !sw.done.includes("mark-old");
  // FR-068 (R607 a): as the move judges (stoppedSwitch), never over an old copy not marked by THIS move; a mark without a
  // move's id (written by an older build, which a move it left half-switched must still be finished by) counts here.
  if (markAgain && !(await oldCopyShowsMark(rec, j, "id-or-none"))) return undefined;
  // R590 N3: every mark the journal records as made is still there (one removed by hand would let the old copy take
  // changes the finishing leaves behind). An old copy that cannot be reached is not looked at (R583 M4: finished without it).
  if (!markAgain && (await fsp.stat(rec.oldRoot).then((st) => st.isDirectory(), () => false))) {
    // A split's by its own marks: an earlier move's in their place may not hold the project back (FR-1188).
    const there = rec.split ? sw.movedFolders.map(async (f) => (await projectMarkedBy(rec, j, f)) || (await leftLater(rec, j, f))) : [markNames(join(rec.oldRoot, MOVED_MARKER), j.libraryId)];
    for (const mark of await Promise.all(there)) {
      if (!mark) throw new MoveFinishRefusedError("mark-missing", "A mark the move recorded in its old copy is no longer there", { oldRoot: rec.oldRoot });
    }
  }

  // R583 M5: the new place checked again against the move's own record of every file it verified. R590 N2: each audit
  // log (a project's, and the library's own, R599 M-1) must begin with exactly what was verified, followed only by the
  // finishing's own lines; and the new place's audit logs must show no fault to a check that writes nothing (empty,
  // shortened, chain broken, head not anchored).
  // FR-1143: the Finder's own files, which the record holds too, are no difference at either place.
  const verified = (await readVerifiedHashes(rec)).files;
  const differ = await besidesFinderFiles(dest, await notMatching(dest, verified, (rel) => (rel === "library.json" ? "present" : AUDIT_LOG.test(rel) ? "begins" : "same")));
  for (const where of await auditFaultsAt(dest, deps)) if (!differ.some((rel) => rel.startsWith(where))) differ.push(where);
  if (differ.length > 0) {
    const oldWhole =
      (await fsp.stat(rec.oldRoot).then(() => true, () => false)) &&
      (await besidesFinderFiles(rec.oldRoot, await notMatching(rec.oldRoot, verified, (rel) => (rel === "library.json" || rel === INDEX_FILE || SPLIT_MADE.has(rel) ? "present" : "same")))).length === 0;
    throw new MoveFinishRefusedError("files-differ", `${differ.length} file(s) at the new place no longer match the move's check`, { count: differ.length, oldRoot: rec.oldRoot, oldWhole });
  }
  // The old copy's lock first, when it is to be marked again: refused before anything else is written anywhere; released
  // as soon as it is marked.
  let oldLock = markAgain ? await takeOldCopyLock(rec.oldRoot, deps) : undefined;
  const releaseOld = async (opts?: { limited: boolean }) => {
    const held = oldLock;
    oldLock = undefined;
    await held?.release(opts);
  };
  let lib: Library | undefined;
  try {
    // Only now that the lock is ours: whoever works there while the files are compared would be missed (FR-1151).
    if (oldLock && (await changedSinceCopied(rec, j)).length > 0) {
      throw sourceChanged(rec);
    }
    lib = await openLibraryInternal(dest, deps, {}, { ignoreMoveJournal: true });
    if (lib.readOnlyReason === "locked-by-other-device") throw new MoveNotAllowedError("in-use", "The library's new place is open elsewhere");
    if (lib.readOnlyReason === "newer-format") throw new MoveNotAllowedError("newer-format", "The library at the new place was saved by a newer version of the app");
    if (lib.mode !== "read-write" || lib.id !== j.libraryId) {
      throw new MoveNotAllowedError("read-only", `The library's new place could not be opened for writing (${lib.readOnlyReason ?? "another library"})`);
    }
    const repo = await openRepoForMove(lib, new KeyRing(), { clock: deps.clock, ...(opts.tz ? { tz: opts.tz } : {}), ...(opts.actor ? { actor: opts.actor } : {}) });
    return await runSwitch(dest, j, rec, deps, { destRepo: repo, oldLock, afterMarkOld: () => releaseOld({ limited: true }), ...(opts.tz ? { tz: opts.tz } : {}), ...(opts.actor ? { actor: opts.actor } : {}) });
  } finally {
    await lib?.close();
    await releaseOld();
  }
}

const sourceChanged = (rec: PendingOldCopy) =>
  new MoveFinishRefusedError("source-changed", "Projects not yet marked as moved were changed in the library they came from", { oldRoot: rec.oldRoot });

/**
 * The Finder's own file by its whole name (FINDER_FILES), or the companion `._…` it has on some drives: no work of a
 * person, and rewritten by macOS whenever its folder is looked at. `rel` is a library-relative path with `/`.
 */
const finderOwn = (rel: string): boolean => FINDER_FILES.has(basename(rel).replace(/^\._/, ""));

/**
 * FR-1143: `bad` (what notMatching found under `root`) without the Finder's own files that are a plain file there now, or
 * not there at all: changed, emptied or taken away since the move verified them, they are no difference. A link, a folder
 * or anything else of that name stays one, and so does a name that cannot be looked at for another reason than its absence.
 */
async function besidesFinderFiles(root: string, bad: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const rel of bad) {
    const harmless = finderOwn(rel) && (await fsp.lstat(abs(root, rel)).then((st) => st.isFile(), (err: NodeJS.ErrnoException) => err.code === "ENOENT"));
    if (!harmless) out.push(rel);
  }
  return out;
}

/**
 * A split marked part-way: the moved projects not yet marked could have been opened and changed in the old library; with
 * `every`, the marked ones too (that library is still open for writing here since before the marks, and takes work in
 * them). Their files there that are no longer what was copied, or, all of them being so, the ones that came since, laid by
 * hand or by a synced folder (FR-1188), or the project's folder when it holds a folder that may not be read (it could be
 * when it was copied); none for a move of the whole library. Asked under the old copy's lock. No work are the Finder's own
 * files (with the companions `._…` they have on some drives), and the mark itself with what a cut-off writing of it left
 * (never copied, and written anew). A project that has gone elsewhere since took its later work along (leftLater).
 */
async function changedSinceCopied(rec: PendingOldCopy, j: Journal, every = false): Promise<string[]> {
  if (!rec.split) return [];
  const asked: string[] = [];
  for (const f of j.switch!.movedFolders) if (every || !((await projectMarkedBy(rec, j, f)) || (await leftLater(rec, j, f)))) asked.push(f);
  const verified = (await readVerifiedHashes(rec)).files;
  const work = (rel: string) => !finderOwn(rel);
  const bad = await notMatching(rec.oldRoot, Object.fromEntries(Object.entries(verified).filter(([rel]) => work(rel) && asked.some((f) => rel.startsWith(`${f}/`)))), () => "same");
  if (bad.length > 0) return bad;
  for (const f of asked) {
    try {
      const now = await walk(abs(rec.oldRoot, f), (rel) => rel === MOVED_MARKER || isTempNameOf(rel, MOVED_MARKER));
      bad.push(...[...now.files.map((x) => x.rel).filter(work), ...now.odd].map((rel) => `${f}/${rel}`).filter((rel) => !Object.hasOwn(verified, rel)));
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "EACCES" && code !== "EPERM") throw err;
      bad.push(f);
    }
  }
  return bad;
}

/**
 * FR-1188: the moved project's folder `f` at the old place is marked by THIS split: its mark names the library and carries
 * the move's id, or, written by an older build, none, this move's destination and a time not before the move's record. An
 * earlier move's mark does not count.
 */
const projectMarkedBy = (rec: PendingOldCopy, j: Journal, f: string): Promise<boolean> =>
  markOfMove(join(rec.oldRoot, ...f.split("/"), MOVED_MARKER), j.libraryId, j.switch!.moveId, j.switch!.details.toHint, rec.createdAt);

/**
 * FR-1188: another split has taken the moved project out of the folder `f` since this one stopped (another computer, which
 * does not know of this one, opens the old library and splits it): the mark there is a later move's, and the project
 * still counts as moved away. That mark stays, and what was done in the app before it went along with the later split.
 */
async function leftLater(rec: PendingOldCopy, j: Journal, f: string): Promise<boolean> {
  try {
    const m = JSON.parse(await fsp.readFile(join(rec.oldRoot, ...f.split("/"), MOVED_MARKER), "utf8")) as { libraryId?: unknown; moveId?: unknown; movedAt?: unknown };
    return m.libraryId === j.libraryId && typeof m.moveId === "string" && m.moveId !== j.switch!.moveId && !markedBefore(m, rec.createdAt) && (await projectMovedAway(rec.oldRoot, basename(f)));
  } catch {
    return false;
  }
}

/** Files a split writes at the new place from the old place's own (splitExtras): at the old place they differ by design. */
const SPLIT_MADE = new Set<string>([KEPT_WARNINGS_FILE, "Backups/backups-manifest.json", "Backups/backups-state.json"]);

/** An audit log: a project's (appended by the switch's own audit steps) or the library's own (R599 M-1: the same rule). */
const AUDIT_LOG = /^(?:Projects\/[^/]+\/)?audit\/[^/]+\.jsonl$/u;

/**
 * The files of `expected` (library-relative path → SHA-256, the move's own verification record) that are missing under
 * `root` or, where `rule` says "same", differ from what was verified. Read as the move's verification reads (sha256File).
 */
async function notMatching(root: string, expected: Record<string, string>, rule: (rel: string) => "same" | "present" | "begins"): Promise<string[]> {
  const bad: string[] = [];
  for (const [rel, hash] of Object.entries(expected)) {
    const p = abs(root, rel);
    const st = await fsp.lstat(p).catch(() => null);
    const r = rule(rel);
    if (!st?.isFile()) bad.push(rel);
    else if (r === "same" && (await sha256File(p).catch(() => "")) !== hash) bad.push(rel);
    else if (r === "begins" && !(await beginsWithVerified(p, hash).catch(() => false))) bad.push(rel);
  }
  return bad;
}

/**
 * What the finishing itself may append to an audit log at the new place: the switch's own event (audit-move), and the
 * record its own writable opening makes when this computer's anchor of the log was lost (R599 M-1: a fact about this
 * computer, not a change of the library). `audit.anchor-mismatch` is not among them: it is refused.
 */
const SWITCH_OWN_ACTIONS = new Set(["library.move", "audit.anchor-missing"]);

/**
 * R590 N2: the audit log at `p` begins with exactly what the move verified, and goes on only with the switch's own lines.
 * The move's record holds each file's SHA-256 and no size, so the verified beginning is found by its hash: the log is
 * read once, and the hash of every beginning that ends a line (or is empty, or is the whole file) is compared with the
 * recorded one. Every complete line after it must be an audit event the switch writes; a last line cut off by a crash
 * (no line end) is not a record and is left to the opening's own repair.
 */
async function beginsWithVerified(p: string, hash: string): Promise<boolean> {
  const buf = await fsp.readFile(p);
  const h = createHash("sha256");
  let end = h.copy().digest("hex") === hash ? 0 : -1;
  for (let from = 0; end < 0 && from < buf.length; ) {
    const nl = buf.indexOf(0x0a, from);
    const to = nl < 0 ? buf.length : nl + 1;
    h.update(buf.subarray(from, to));
    from = to;
    if (h.copy().digest("hex") === hash) end = to;
  }
  if (end < 0) return false;
  const rest = buf.subarray(end).toString("utf8").split("\n");
  rest.pop(); // what follows the last line end: nothing, or a line cut off by a crash
  return rest.every((line) => {
    try {
      return SWITCH_OWN_ACTIONS.has((JSON.parse(line) as { action?: unknown }).action as string);
    } catch {
      return false;
    }
  });
}

/** R590 N2: the faults of the new place's audit logs that the finishing refuses over. */
const AUDIT_FAULTS = new Set(["empty", "truncated", "chain-broken", "head-mismatch"]);

/**
 * R590 N2: the new place's audit logs with a fault (`Projects/<n>/audit/`, or `audit/` for the library's own log), found
 * by the library's own check, opened read-only so that nothing is written and no fault is recorded over (a writable
 * opening records a fault in the log and anchors it anew, after which no later opening reports it).
 */
async function auditFaultsAt(dest: string, deps: Deps): Promise<string[]> {
  const lib = await openLibraryInternal(dest, deps, {}, {});
  try {
    // With its journal, the new place opens read-only (no lock, nothing written); any other state is refused later.
    if (lib.readOnlyReason !== "move-incomplete") return [];
    const repo = await openRepo(lib, new KeyRing(), { clock: deps.clock, noHeal: true });
    const out: string[] = [];
    for (const w of repo.integrityWarnings) {
      if (!AUDIT_FAULTS.has(w.kind)) continue;
      const where = w.projectId === "*" ? "audit/" : `${(await projectFolderOf(dest, w.projectId)) ?? `Projects/${w.projectId}`}/audit/`;
      if (!out.includes(where)) out.push(where);
    }
    return out;
  } finally {
    await lib.close();
  }
}

/**
 * R583 I1, FR-068 (R607 a): what the old copy demonstrably shows of THIS move's marking: the top's MOVED.json, or for a
 * split any moved project's MOVED.json, naming the library and carrying this move's id; or the old folder's library.json
 * already rewritten as this move's remaining library. A mark carrying another move's id never counts; one without an id
 * (written by an older build) counts only with `unnamed` "id-or-none". The old copy cannot be reached at all: it cannot be
 * told (MoveFinishRefusedError "old-copy-unreachable").
 */
async function oldCopyShowsMark(rec: PendingOldCopy, j: Journal, unnamed: "id-only" | "id-or-none"): Promise<boolean> {
  if (!(await fsp.stat(rec.oldRoot).then((st) => st.isDirectory(), () => false))) {
    throw new MoveFinishRefusedError("old-copy-unreachable", "The old copy cannot be reached to see whether it is marked as moved", { oldRoot: rec.oldRoot });
  }
  const sw = j.switch!;
  // FR-760 (2), R641 B2: a mark without an id counts only where the folder's own record of the move (its journal) agrees
  // on where that move went: the mark's toHint is the journal's (every build wrote the mark's toHint from it). An older
  // build's later move to another folder marked the old copy too; that mark is not this move's.
  const ofThisMove = (p: string) => markOfMove(p, j.libraryId, sw.moveId, unnamed === "id-or-none" ? sw.details.toHint : undefined, rec.split ? rec.createdAt : undefined);
  if (!rec.split) return ofThisMove(join(rec.oldRoot, MOVED_MARKER));
  for (const f of sw.movedFolders) if (await ofThisMove(join(rec.oldRoot, ...f.split("/"), MOVED_MARKER))) return true;
  try {
    const meta = JSON.parse(await fsp.readFile(join(rec.oldRoot, "library.json"), "utf8")) as Partial<LibraryJson>;
    return sw.remainingLibraryId !== undefined && meta.libraryId === sw.remainingLibraryId;
  } catch {
    return false;
  }
}

/**
 * The moved marker at `p` names the library `libraryId` and carries the move's id `moveId` (or, with `unnamedTo` given,
 * no move id, the destination hint `unnamedTo`, and a time not before `recordedAt`, a split's record: a move is recorded
 * before it marks, so an older mark is an earlier move's to a folder of the same name, FR-1188).
 */
async function markOfMove(p: string, libraryId: string, moveId: string, unnamedTo: unknown, recordedAt?: string): Promise<boolean> {
  try {
    const m = JSON.parse(await fsp.readFile(p, "utf8")) as { libraryId?: unknown; moveId?: unknown; toHint?: unknown; movedAt?: unknown };
    return m.libraryId === libraryId && (m.moveId === undefined ? unnamedTo !== undefined && m.toHint === unnamedTo && !(recordedAt && markedBefore(m, recordedAt)) : m.moveId === moveId);
  } catch {
    return false;
  }
}

/** The moved marker at `p` names the library `libraryId`. */
async function markNames(p: string, libraryId: string): Promise<boolean> {
  try {
    return (JSON.parse(await fsp.readFile(p, "utf8")) as { libraryId?: unknown }).libraryId === libraryId;
  } catch {
    return false;
  }
}

/**
 * R583 I1 (R581): after a move failed, whether its old copy is marked as moved — then it must take no more changes. Read
 * from the journal at the destination (the step recorded) and, where the journal's write was what failed or a split's
 * marking stopped part-way, from what the old copy shows. False when there is no switching journal of this computer's
 * for that old copy, or the old copy cannot be reached.
 */
export async function oldCopyMarkedFor(destRoot: string, oldRoot: string, deps: Deps): Promise<boolean> {
  const j = await readJournal(resolve(destRoot));
  if (j?.phase !== "switching" || !j.switch) return false;
  const rec = await getPendingOldCopy(deps, j.switch.pendingId).catch(() => undefined);
  if (!rec || rec.oldRoot !== resolve(oldRoot)) return false;
  if (j.switch.done.includes("mark-old")) return true;
  return oldCopyShowsMark(rec, j, "id-or-none").catch(() => false);
}

/** The old copy's lock, held by this process to mark or delete it, with a heartbeat of its own (FR-1151, FR-1188). */
interface OldCopyLock {
  /** Awaited directly before each write into the old copy: throws unless the lock is surely ours still (asleep since, it is asked again). */
  held(): Promise<void>;
  /** The same for work that must not end half done: no answer is asked again until there is one. False: the lock is lost. */
  heldOnceAnswered(): Promise<boolean>;
  /** `limited`, once the old copy is marked: a silent drive does not hold up the move's answer (`withinLockAnswer`). */
  release(opts?: { limited?: boolean }): Promise<void>;
}

/**
 * Takes the old copy's lock for this process, to mark it (R247 c). Refused when another computer or process holds it, and
 * when this process already holds it (a library still open here: taking it over would end that hold at its release).
 */
async function takeOldCopyLock(oldRoot: string, deps: Deps): Promise<OldCopyLock> {
  if (await lockOfThisProcess(oldRoot, deps)) {
    throw new MoveNotAllowedError("old-copy-in-use", "The old copy of the library is still open, so the move cannot be finished now");
  }
  return acquireOldCopyLock(oldRoot, deps, () => new MoveNotAllowedError("old-copy-in-use", "The old copy of the library is open on another computer, so the move cannot be finished now"));
}

/** A temporary file of the lock's own writing, whole or cut off, or gone again by now; not a file or link of the person's under such a name. */
async function isLockTemp(path: string): Promise<boolean> {
  try {
    const st = await fsp.lstat(path);
    if (!st.isFile() || st.size > 4096) return false;
    const text = await fsp.readFile(path, "utf8");
    const begins = '{"deviceId":"';
    return text.startsWith(begins) || begins.startsWith(text);
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT";
  }
}

/** Whether the lock file at `oldRoot` names this process. */
async function lockOfThisProcess(oldRoot: string, deps: Deps): Promise<boolean> {
  const held = await readLock(oldRoot);
  return held !== null && typeof held !== "string" && held.deviceId === deps.deviceId && held.pid === deps.pid;
}

/** The old copy's lock with its heartbeat; `inUse`: what is thrown when another holds it, now or later. */
async function acquireOldCopyLock(oldRoot: string, deps: Deps, inUse: () => Error): Promise<OldCopyLock> {
  const { letGo, free } = await keepLockFile(oldRoot, deps);
  const takenAt = lockStamp(deps);
  try {
    if (!(await acquireLock(oldRoot, deps)).acquired) throw inUse();
  } catch (err) {
    // Another step here may have ended meanwhile and left its lock file to this one.
    letGo();
    await releaseLock(oldRoot, deps, free).catch(() => {});
    throw err;
  }
  let lost = false;
  const beat = startHeartbeat(oldRoot, deps, () => (lost = true), takenAt);
  const release = async () => {
    await beat.stop();
    letGo();
    // Not while another step here has the folder, or the library there is open or being opened here: the lock is theirs now.
    await releaseLock(oldRoot, deps, free);
  };
  return {
    async held() {
      await beat.confirm();
      if (lost) throw inUse();
      if (!beat.sure()) throw new MoveFinishRefusedError("old-copy-unreachable", "The old copy gives no answer about its lock", { oldRoot });
    },
    async heldOnceAnswered() {
      while (!lost && !beat.sure()) await beat.confirm();
      return !lost;
    },
    release: (opts) => (opts?.limited ? withinLockAnswer(release(), deps) : release()),
  };
}

async function runSwitch(dest: string, j: Journal, rec: PendingOldCopy, deps: Deps, ctx: SwitchContext): Promise<MoveResult> {
  const sw = j.switch!;
  // Registering is an idempotent upsert; always redo it so the destination is first even if
  // the old copy was opened (and re-registered) between a crash and this completion.
  sw.done = sw.done.filter((s) => s !== "register");
  const warnings: string[] = [];
  const oldRoot = rec.oldRoot;
  const step = async (name: SwitchStep, fn: () => Promise<void>) => {
    if (!sw.steps.includes(name) || sw.done.includes(name)) return;
    await fn();
    sw.done.push(name);
    if (name !== "finalize") {
      failSeam("journal", name);
      await rewriteJournal(dest, j);
    }
    if (moveSeams.crashAfter === name) {
      moveSeams.crashAfter = undefined;
      throw new SimulatedMoveCrash(`simulated crash after ${name}`);
    }
  };
  let oldLock = ctx.oldLock;
  /**
   * FR-1151: asleep since the check, another computer may have worked in the old place: what was verified is not what is
   * there, so the old place is not marked and stays the library. Not asked of a source that never had the lock (opened anew
   * after its mark was written: read-only, "moved"): the old copy's own lock is taken below, and is what is asked then.
   */
  const sourceHeld = async () => {
    if (oldLock) return oldLock.held();
    if (!ctx.source || resolve(ctx.source.root) !== oldRoot || isClosed(ctx.source)) return;
    if (ctx.source.mode !== "read-write" && !lockLost(ctx.source) && lockSure(ctx.source)) return;
    if (!(await holdsLibrary(ctx.source))) throw new MoveVerificationError(["library.json"], 1, VERIFICATION_FAILED);
  };
  /** Writes in the old folder stay inside it; with a split, only library.json and Projects/<moved>/ may be touched. */
  const oldWrite = async (rel: string, data: string, mode?: number) => {
    if (rec.split && rel !== "library.json" && rel !== KEPT_WARNINGS_FILE && !sw.movedFolders.some((f) => rel.startsWith(`${f}/`))) throw new PathEscapeError(rel);
    const p = abs(oldRoot, rel);
    await assertContained(oldRoot, p);
    await writeFileAtomic(p, data, { ...(mode === undefined ? {} : { mode }), [beforePlace]: sourceHeld });
  };

  /** The library is open for writing here since before its marks: it takes work in every project, a marked one too. */
  const sourceOpen = () => ctx.source !== undefined && resolve(ctx.source.root) === oldRoot && ctx.source.mode === "read-write" && !isClosed(ctx.source);
  /** FR-1188: what was done at a split's old place since it was copied would stay behind: refused before anything is marked. */
  const compare = async () => {
    if (ctx.compared) return;
    const changed = await changedSinceCopied(rec, j, sourceOpen());
    if (changed.length === 0) return;
    throw ctx.oldLock ? sourceChanged(rec) : new MoveVerificationError(changed.slice(0, MAX_LISTED), changed.length, VERIFICATION_FAILED);
  };
  if (sw.done.includes("mark-old") && sourceOpen()) await compare();

  // The old copy is marked first, so it can never be opened read-write after the switch began.
  // Written only under the old copy's lock (R247 c): the source's, when this process has it open; otherwise its own,
  // taken for this step and released after it (refused when another holds it).
  await step("mark-old", async () => {
    await sourceHeld();
    if (oldLock || sourceOpen()) {
      await compare();
      return markOld();
    }
    const own = (oldLock = await takeOldCopyLock(oldRoot, deps));
    let limited = false; // not marked: the refusal waits, so that it can be asked again at once
    try {
      await compare();
      await markOld();
      limited = true;
    } finally {
      oldLock = undefined;
      await own.release({ limited });
    }
  });
  await ctx.afterMarkOld?.();
  async function markOld(): Promise<void> {
    // R612 m-A (test seam): the first write of the mark into the old folder fails with this code, before anything is written there.
    const f = moveSeams.fail;
    if (f?.at === "mark-old") {
      moveSeams.fail = undefined;
      throw Object.assign(new Error(`writing the mark failed (simulated ${f.code})`), { code: f.code });
    }
    // FR-068 (R607 a): the mark carries the move's id, so that a mark is known to be this move's. Every reader keeps working
    // with marks that lack it (older builds wrote them), and older builds read this one (they need libraryId and movedAt).
    const mark = { libraryId: j.libraryId, movedAt: deps.clock().toISOString(), toHint: sw.details.toHint, moveId: sw.moveId };
    if (!rec.split) {
      await oldWrite(MOVED_MARKER, JSON.stringify(mark, null, 2));
      return;
    }
    // Moved project folders first (valid while library.json still names this library), then the
    // old folder becomes a separate library with its own id, remembering the one it was split from.
    // FR-655 (WB2 M5): each says what its project.json was at the move, from the move's own record of what it verified (so
    // also when the marking is finished later). Without that record the mark is an older build's, judged by the times.
    const verified = (await readVerifiedHashes(rec).catch(() => undefined))?.files;
    for (const [i, f] of sw.movedFolders.entries()) {
      if (await leftLater(rec, j, f)) continue;
      // FR-1138: with the project's id, so that a later split knows a copy of the mark laid into another project.
      const projectId = await projectIdIn(join(oldRoot, ...f.split("/")));
      const projectSha256 = verified?.[`${f}/project.json`];
      await oldWrite(`${f}/${MOVED_MARKER}`, JSON.stringify({ ...mark, projectId, ...(projectSha256 ? { projectSha256 } : {}) }, null, 2));
      failSeam("split-mark", i + 1);
    }
    // FR-729: the moved projects' kept warnings went with them; the old library keeps the rest (nothing is in both). Run
    // again after an interruption, it finds none of them left and writes nothing.
    const warnings = await keptWarningsSplit(oldRoot, sw.movedProjectIds);
    if (warnings) await oldWrite(KEPT_WARNINGS_FILE, warnings.staying, 0o600);
    const meta = JSON.parse(await fsp.readFile(join(oldRoot, "library.json"), "utf8")) as LibraryJson;
    // FR-1138: the old place went on since (this step was written but not recorded, and a later split gave the place another
    // id): library.json and the place's entry in the registry are that split's now.
    if (meta.libraryId !== j.libraryId && meta.libraryId !== sw.remainingLibraryId) return;
    const restName = meta.libraryId === sw.remainingLibraryId ? meta.name : `${sw.libraryName} (remaining projects)`;
    if (meta.libraryId !== sw.remainingLibraryId) {
      const movedAway = await movedAwayKeys(oldRoot, meta, sw, j.libraryId);
      await oldWrite("library.json", JSON.stringify({ ...meta, libraryId: sw.remainingLibraryId, name: restName, splitFrom: j.libraryId, movedAway }, null, 2));
    }
    await registerLibrary({ libraryId: sw.remainingLibraryId!, name: restName, path: oldRoot }, deps);
  }
  await step("register", () => registerLibrary({ libraryId: j.libraryId, name: sw.libraryName, path: dest }, deps));
  await step("close-source", async () => {
    // The source repo, if any, is never written after this: its library handle is closed.
    // Its index goes with it, before the lock is released (R551 M7, R570 b): a later close of the same library (the
    // service's closeLibrary) only gets this close's promise, so its own step that closes the index never runs.
    // On a fresh move it was checkpointed before the copy and not written since (the verify compared it), so it closes
    // without changing library.sqlite; only its working files (never copied) go. On a RESUMED switch (executeMove →
    // completeMove after a restart) nothing checkpointed it first: what the reopened service wrote into it since is folded
    // into the old copy's library.sqlite as it closes, which may then differ from the new place's, and deleteOldCopy keeps
    // that one file (it fails closed).
    if (ctx.source && resolve(ctx.source.root) === oldRoot) await ctx.source.close({ beforeRelease: () => ctx.index?.close(), limitRelease: true });
  });
  const { groups: stayed, heldFor } = rec.split ? await whereStayed(oldRoot, j) : { groups: [], heldFor: undefined };
  await step("audit-split", async () => {
    const details = { moveId: sw.moveId, fromHint: sw.details.fromHint, toHint: sw.details.toHint, projectsMoved: sw.movedProjectIds, projectsRemaining: sw.excludedProjectIds };
    // FR-1200: an entry that cannot be written while the old place says nothing of its number is held, not addressed.
    const keep = heldFor ? (projectId: string, entry: AttentionRecord) => holdEntry(deps.appConfigDir, heldFor, projectId, entry) : undefined;
    for (const at of stayed) await auditIn(oldRoot, deps, ctx, at.projectIds, "library.split", details, warnings, { expectId: at.libraryId, ...(keep ? { keep } : {}) });
  });
  // FR-1105 (4): what waits on this computer for the projects that stayed goes to the number of the library they are in now.
  // After the step above, whose opening of the old library would record it and tell nobody; and while the journal is here:
  // until it is gone no opening of the new place writes such an entry off as a missing project's. No step of its own: it
  // runs again whenever the switch does, and finds nothing more to do.
  // FR-1200: the old place's library.json could not be read, so the number it has now is not known (it may have been split
  // again, and the number this split gave gone on with the projects that split took). The entries are then held on this
  // computer, where no opening writes them off. The library with the number this split gave takes those of the projects
  // it has; one with another number takes none (see takeHeld), and the digests kept with each entry are for the day it may.
  if (heldFor) await holdOutbox(deps.appConfigDir, heldFor, sw.excludedProjectIds);
  else for (const at of stayed) await carryOutbox(deps.appConfigDir, j.libraryId, at.libraryId, at.projectIds);
  // FR-1134: this computer's watched folders and their choices are kept by the library's number too: those of the projects
  // that stayed go where the projects are now. Like the line above, no step of its own. Unlike it, a convenience: a file
  // that cannot be read or written ends that carry (the folder then shows as not set up, never as watched without its
  // pause) and never the switch, which a library left read-only would pay for. Nothing is said: no path may be.
  for (const at of stayed) await carryWatchSettings(deps.appConfigDir, j.libraryId, at.libraryId, at.projectIds).catch(() => {});
  // And its Zotero sync: the links (each with its pause and its unfinished batch) and the runs of the projects that stayed,
  // the runs first, so that no link is where a back-off is not known. On its own, so that neither carry ends the other.
  const carriedAt = deps.clock();
  for (const at of stayed) await carryZoteroSync(deps.appConfigDir, j.libraryId, at.libraryId, at.projectIds, carriedAt).catch(() => {});
  await step("audit-move", () =>
    auditIn(dest, deps, { ...ctx, repo: ctx.destRepo }, sw.movedProjectIds, "library.move", sw.details, warnings, { expectId: j.libraryId, ignoreMoveJournal: true }),
  );
  await step("finalize", async () => {
    failSeam("mark-complete");
    await markPendingComplete(deps, rec.id);
    failSeam("unlink");
    await fsp.unlink(join(dest, MOVE_JOURNAL)).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== "ENOENT") throw err;
    });
  });

  const confirmToken = randomBytes(32).toString("hex");
  tokens.set(confirmToken, { pendingId: rec.id, deps, tz: ctx.tz, actor: ctx.actor });
  return {
    newRoot: dest,
    verified: true,
    confirmToken,
    fileCount: sw.fileCount,
    totalBytes: sw.totalBytes,
    filesCopied: 0,
    projectsMovedAway: sw.projectsMovedAway ?? [],
    warnings,
  };
}

/**
 * FR-1150: which library holds each project that stayed in this split now, as groups by the library's number: the old
 * place's new number, unless the old place was split again before this split was finished. Then the number this split
 * gave went to that later split's new place, with the projects it took, and what stayed goes by the number the old place
 * has now. A project taken by a split after that one is under the number its mark names.
 *
 * What the old folder says (it may be shared) only chooses the address an entry waits under. A library there that does
 * not come from this split counts for nothing: all go by the number this split gave.
 *
 * FR-1200: `heldFor` is set when the old folder's library.json could not be read (the folder away, the drive gone, no
 * permission, a file half written: one rule for all). The groups are then the one group under the number this split
 * gave, as before, for what is carried by convenience (watched folders, Zotero sync); the waiting entries are not
 * addressed by it but held for the split `heldFor` names.
 */
async function whereStayed(oldRoot: string, j: Journal): Promise<{ groups: Array<{ libraryId: string; projectIds: string[] }>; heldFor?: HeldFor }> {
  const sw = j.switch!;
  const given = sw.remainingLibraryId!;
  const ours = [...sw.movedFolders.map((f) => ({ folder: f.slice("Projects/".length) })), ...sw.movedProjectIds.map((project) => ({ project }))];
  const said = { unread: false };
  const groups = await whereNow(oldRoot, j, given, sw.excludedProjectIds, ours, said);
  return said.unread ? { groups, heldFor: { given, from: j.libraryId, proofs: ours.map((by) => movedAwayKey(j.libraryId, by)) } } : { groups };
}

/**
 * The one reader of "which library holds each of these projects now" (FR-1150, FR-1153), by what the folder `oldRoot`
 * says: `given` is the number the projects `ids` were left under there, `j.libraryId` the number of the library they
 * were of before, whose marks say nothing new of a project, and `ours` what that library's `movedAway` keys must name
 * (or `splitFrom` name `given`) for a library with another number there to count as coming from it.
 * `said.unread` is set when the folder's library.json could not be read at all (FR-1200); what is returned is the same.
 */
async function whereNow(
  oldRoot: string,
  j: { libraryId: string },
  given: string,
  ids: string[],
  ours: Array<{ folder: string } | { project: string }>,
  said?: { unread: boolean },
): Promise<Array<{ libraryId: string; projectIds: string[] }>> {
  const all = [{ libraryId: given, projectIds: ids }];
  let meta: Partial<LibraryJson> | null;
  try {
    meta = JSON.parse(await fsp.readFile(join(oldRoot, "library.json"), "utf8")) as Partial<LibraryJson> | null;
  } catch {
    if (said) said.unread = true;
    return all;
  }
  const present = meta?.libraryId;
  if (typeof present !== "string" || present === given || !outboxTakes(present)) return all;
  // `splitFrom` names the split before only; `movedAway` keeps what every earlier one took (FR-1138), this one's too.
  const listed = Array.isArray(meta!.movedAway) ? meta!.movedAway : [];
  if (meta!.splitFrom !== given && !ours.some((by) => listed.includes(movedAwayKey(j.libraryId, by)))) return all;
  const folders = await projectFolders(oldRoot);
  const groups = new Map<string, string[]>();
  for (const id of ids) {
    const folder = folders.get(id);
    let at = given;
    if (folder !== undefined && !(await projectMovedAway(oldRoot, basename(folder)))) at = present;
    else if (folder !== undefined) {
      // Left behind by a later split: never put with the present library, or a note could be written into that outdated copy.
      const mark = await fsp
        .readFile(join(oldRoot, ...folder.split("/"), MOVED_MARKER), "utf8")
        .then((t) => JSON.parse(t) as { libraryId?: unknown } | null)
        .catch(() => null);
      const named = mark?.libraryId;
      if (typeof named === "string" && named !== present && named !== j.libraryId && outboxTakes(named)) at = named;
    }
    groups.set(at, [...(groups.get(at) ?? []), id]);
  }
  return [...groups].map(([libraryId, projectIds]) => ({ libraryId, projectIds }));
}

/**
 * FR-1138: the projects that are not of the old library any more once this split is done (LibraryJson.movedAway): the ones
 * this split moved, and the ones already moved away, by the folders as they are now (one may have been renamed by hand since
 * the split was planned) and as they were then. Their marks are read, never written: each still belongs to its own move.
 * Left out are a project worked in again since the split was planned, and a living one that holds a copy of another
 * project's mark (the mark names the project it was written for; one by an older version of the app does not, and counts).
 * For a mark that cannot be read now, the older list is kept as it is, and the folder is listed under the split before.
 * Called while library.json still has the id of the library that is split.
 */
async function movedAwayKeys(oldRoot: string, meta: LibraryJson, sw: SwitchPlan, libraryId: string): Promise<string[]> {
  const keys = new Set<string>();
  const add = async (folder: string, from: string) => {
    keys.add(movedAwayKey(from, { folder: folder.slice("Projects/".length) }));
    const id = await projectIdIn(join(oldRoot, ...folder.split("/")));
    if (id !== undefined) keys.add(movedAwayKey(from, { project: id }));
  };
  for (const f of sw.movedFolders) await add(f, libraryId);
  const away = new Set(sw.projectsMovedAway ?? []);
  for (const n of await fsp.readdir(join(oldRoot, "Projects"))) if (await projectMovedAway(oldRoot, n)) away.add(`Projects/${n}`);
  for (const f of away) {
    const mark = await fsp
      .readFile(join(oldRoot, ...f.split("/"), MOVED_MARKER), "utf8")
      .then((t) => JSON.parse(t) as { libraryId?: unknown; projectId?: unknown } | null)
      .catch(() => undefined);
    const id = mark?.libraryId;
    if (typeof id === "string") {
      if (!(await projectMovedAway(oldRoot, f.slice("Projects/".length)))) continue;
      const here = await projectIdIn(join(oldRoot, ...f.split("/")));
      if (typeof mark?.projectId === "string" && here !== undefined && here !== mark.projectId) continue;
    }
    if (typeof id !== "string" && Array.isArray(meta.movedAway)) for (const k of meta.movedAway) keys.add(k);
    const from = typeof id === "string" ? id : meta.splitFrom;
    if (from !== undefined) await add(f, from);
    // Its project.json may not be readable now: the mark says which project it is.
    if (from !== undefined && typeof mark?.projectId === "string") keys.add(movedAwayKey(from, { project: mark.projectId }));
  }
  return [...keys];
}

/**
 * Records `action` for one project through `repo` when it is open on the library at `root` and
 * holds the project; otherwise (no open repo, or not this library) marks the project as needing
 * attention (`<Project>/attention/`) so the next writable open records it late (Task 50, R28,
 * R82). Returns a plain warning when the event was not recorded now.
 */
async function auditOrMark(
  root: string,
  projectId: string,
  folder: string | null,
  repo: Repo | undefined,
  lib: Pick<Library, "id" | "root"> | undefined,
  action: string,
  details: Record<string, unknown>,
  who: { actor?: string; deps: Deps },
  /**
   * `held`: the library there, whose lock this device was found to hold; asked again as the mark is written (FR-1188).
   * `keep` (FR-1200): where the mark waits on this computer in place of the outbox under `libraryId`.
   */
  where: { libraryId: string; held: Library | undefined; keep?: (projectId: string, entry: AttentionRecord) => Promise<void> },
  refusal?: { reason: string },
  cause?: unknown,
): Promise<string | undefined> {
  if (repo) {
    const l = repoLibrary(repo);
    const sameLib = resolve(l.root) === resolve(root) && (!lib || l.id === lib.id);
    if (sameLib && repo.listProjects().some((p) => p.id === projectId)) return recordOrMark(repo, projectId, action, details, refusal);
  }
  const what = `The ${action} audit event could not be recorded for project ${projectId}${cause !== undefined ? ` (${msg(cause)})` : ""}`;
  const rec: UnrecordedAudit = {
    formatVersion: 1,
    id: newAttentionId(),
    kind: "audit-unrecorded",
    occurredAt: who.deps.clock().toISOString(),
    actor: who.actor ?? "local-user",
    device: who.deps.deviceId,
    action,
    ...(refusal ? { decision: { result: "deny" as const, reason: refusal.reason } } : {}),
    details,
    state: "ready",
    reason: cause !== undefined ? reasonOf(cause) : "RepoNotOpen",
  };
  // Only into a library this device holds the lock for (R154 e); otherwise, or when the project
  // folder cannot take it, the mark waits on this device and is delivered at its next writable open.
  const library = where.held;
  if (library) {
    try {
      const rel = folder ?? (await projectFolderOf(root, projectId));
      if (!rel) throw new Error("the project folder was not found");
      await writeAttention(root, rel, rec, () => holdLibrary(library));
      return `${what}; the project is marked as needing attention and the event is recorded when the library is next opened`;
    } catch {
      // falls through to the outbox
    }
  }
  try {
    if (where.keep) await where.keep(projectId, rec);
    else await writeOutbox(who.deps.appConfigDir, where.libraryId, projectId, rec);
  } catch (e) {
    return `${what}; it could not be kept for later either (${msg(e)})`;
  }
  return `${what}; it is kept on this computer and recorded when the library is next opened here with write access`;
}

/** Why auditIn did not write, as its warning says it. */
const NOT_THIS_REPO = "the repo passed is not open on this library";
const OTHER_LIBRARY = "the folder holds a different library";

/**
 * Appends `action` to each project through `ctx.repo` or a repo opened on
 * `root` (which also records the location hint when it opens the library).
 * A failure does not undo the move (the data is already verified at the
 * destination): it is reported in `warnings` and the project is marked as
 * needing attention, so the next writable open records the event (Task 50).
 * A mark is only written in a folder that holds the expected library.
 */
async function auditIn(
  root: string,
  deps: Deps,
  ctx: { repo?: Repo; tz?: string; actor?: string },
  projectIds: string[],
  action: string,
  details: Record<string, unknown>,
  warnings: string[],
  /**
   * `saidAs`: what the warning and the waiting entry name as the cause in place of `err`; `refused`: by this function's own look, not by a failed opening.
   * `keep`: see auditOrMark.
   */
  check: { expectId: string; ignoreMoveJournal?: boolean; saidAs?: (err: unknown, refused: boolean) => unknown; keep?: (projectId: string, entry: AttentionRecord) => Promise<void> },
): Promise<void> {
  if (projectIds.length === 0) return;
  let lib: Library | undefined;
  let repo: Repo | undefined;
  let cause: unknown;
  let refused = false;
  const refuse = (why: string) => {
    refused = true;
    return new Error(why);
  };
  try {
    repo = ctx.repo;
    if (repo) {
      const l = repoLibrary(repo);
      if (resolve(l.root) !== resolve(root) || l.id !== check.expectId) throw refuse(NOT_THIS_REPO);
    } else {
      lib = await openLibraryInternal(root, deps, {}, { ignoreMoveJournal: check.ignoreMoveJournal });
      if (lib.id !== check.expectId) throw refuse(OTHER_LIBRARY);
      if (lib.mode !== "read-write") throw refuse(`the library opened read-only (${lib.readOnlyReason ?? "unknown"}); pass its open repo`);
      const o = { clock: deps.clock, ...(ctx.tz ? { tz: ctx.tz } : {}), ...(ctx.actor ? { actor: ctx.actor } : {}) };
      // FR-977: at a new place whose move has not finished, no waiting note is delivered.
      repo = check.ignoreMoveJournal ? await openRepoForMove(lib, new KeyRing(), o) : await openRepo(lib, new KeyRing(), o);
    }
  } catch (err) {
    repo = undefined;
    cause = check.saidAs ? check.saidAs(err, refused) : err;
  }
  try {
    // This device may write into the folder only while it holds that library's lock (R154 e).
    const held = lib !== undefined && lib.id === check.expectId && (await holdsLock(lib)) ? lib : undefined;
    for (const id of projectIds) {
      const w = await auditOrMark(root, id, null, repo, undefined, action, details, { actor: ctx.actor, deps }, { libraryId: check.expectId, held, ...(check.keep ? { keep: check.keep } : {}) }, undefined, cause);
      if (w) warnings.push(w);
    }
  } finally {
    await lib?.close();
  }
}

/**
 * Files (and links or special files) under `bases` of the old copy, without following links.
 * A folder that cannot be read is reported as `<rel>/` in `unreadable` (fail closed).
 */
async function scanOldCopy(
  root: string,
  bases: string[],
  skipFolders: string[],
): Promise<{ files: string[]; unreadable: string[]; movedAwayPresent: string[] }> {
  const out = { files: [] as string[], unreadable: [] as string[], movedAwayPresent: [] as string[] };
  const visit = async (rel: string, isBase: boolean): Promise<void> => {
    let entries: Array<import("node:fs").Dirent>;
    try {
      if (moveSeams.unreadableDir !== undefined && moveSeams.unreadableDir === rel) {
        throw Object.assign(new Error("permission denied (simulated)"), { code: "EACCES" });
      }
      entries = await fsp.readdir(rel ? abs(root, rel) : root, { withFileTypes: true });
    } catch (err) {
      if (isBase && (err as NodeJS.ErrnoException).code === "ENOENT") return;
      out.unreadable.push(`${rel}/`);
      return;
    }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (skipFolders.includes(r)) {
          out.movedAwayPresent.push(r);
          continue;
        }
        await visit(r, false);
      } else {
        out.files.push(r);
      }
    }
  };
  for (const b of bases) await visit(b, true);
  return out;
}

export interface DeleteOldCopyResult {
  filesDeleted: number;
  /** Up to 50 library-relative paths in the old copy that were not part of the verified move; they and the library's identity files were kept. */
  leftovers: string[];
  /**
   * Library-relative files of the old copy that were kept: changed since the move, or not safely inside it. FR-1208 (3):
   * never the Finder's own file (`.DS_Store`, `.localized`, their `._` companions) that the move verified and that is a
   * plain file now: changed or emptied since, it is deleted with the rest.
   */
  kept: string[];
  /** `Projects/<n>` folders moved away by an earlier move: not part of this one, left untouched. */
  movedAwayKept: string[];
  /** The old folder itself was removed (it was empty at the end). */
  rootRemoved: boolean;
  warnings: string[];
}

/**
 * Deletes the old copy after a finished move. `auth` is the token the move
 * returned (single use, this process), or, after a restart, `{ confirm: true }`
 * for a copy listed by listPendingOldCopies (pass `deps`); either way within 24
 * hours of the move. Holds the old folder's lock while deleting (refused if
 * another device holds it). Only files verified at the destination and still
 * identical are deleted, never through a symbolic link or outside `oldRoot`.
 * FR-1208 (3): the Finder's own files among them (`.DS_Store`, `.localized`,
 * their `._` companions) need not be identical, only plain files still: macOS
 * rewrites them whenever a folder is opened, and one kept would keep the folder.
 * One that was not there at the move is, as any such file, left in place.
 * When the old folder kept excluded projects (a separate library now), only the
 * moved projects' folders are deleted there. Recorded as
 * `library.old-copy-deleted` in the destination; pass `destRepo` if it is open.
 */
export async function deleteOldCopy(
  oldRoot: string,
  auth: string | { confirm: true },
  opts: { deps?: Deps; destRepo?: Repo; remainingRepo?: Repo; tz?: string; actor?: string } = {},
): Promise<DeleteOldCopyResult> {
  const root = resolve(oldRoot);
  let rec: PendingOldCopy | undefined;
  let deps: Deps;
  let tz = opts.tz;
  let actor = opts.actor;
  /** The token taken out while the deletion runs; put back when it is stopped part-way, so that it can be asked again. */
  let used: (() => void) | undefined;
  if (typeof auth === "string") {
    const t = tokens.get(auth);
    if (!t) throw new InvalidConfirmTokenError("unknown");
    deps = t.deps;
    used = () => void tokens.set(auth, t);
    tz ??= t.tz;
    actor ??= t.actor;
    rec = await getPendingOldCopy(deps, t.pendingId);
    if (!rec) {
      tokens.delete(auth);
      throw new InvalidConfirmTokenError("unknown");
    }
  } else {
    if (auth?.confirm !== true || !opts.deps) throw new InvalidConfirmTokenError("unknown");
    deps = opts.deps;
    const forRoot = (await listPendingOldCopies(deps)).filter((r) => r.oldRoot === root).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    if (forRoot.length === 0) throw new InvalidConfirmTokenError("unknown");
    rec = forRoot.find((r) => !r.expired) ?? forRoot[0]!;
  }
  if (!rec.complete) throw new InvalidConfirmTokenError("unknown");
  if (root !== rec.oldRoot) throw new InvalidConfirmTokenError("wrong-root");
  // R583 M2, R590 N4: not while the move is unfinished, nor while that cannot be told (the new place cannot be read).
  const finished = await moveFinished(rec);
  if (finished === "cannot-tell") {
    throw new MoveNotAllowedError(
      "move-unfinished",
      "The old copy cannot be deleted now: the library's new place cannot be reached, so the app cannot tell whether its move has finished. Connect the drive the new place is on and try again.",
    );
  }
  if (finished !== "finished") {
    throw new MoveNotAllowedError("move-unfinished", "The move of this library has not finished, so its old copy cannot be deleted yet. Open the library at its new place first; the move is finished then.");
  }
  if (isExpired(rec, deps)) throw new InvalidConfirmTokenError("expired");
  if (!rec.split) {
    const meta = await fsp.readFile(join(root, "library.json"), "utf8").then((t) => JSON.parse(t) as Partial<LibraryJson>, () => null);
    if (meta !== null && meta.libraryId !== rec.libraryId) throw new InvalidConfirmTokenError("wrong-root");
  }
  // The old folder's lock for the whole deletion; held already by a library open for writing here is fine. A lock file that
  // names this process without one (its opening gave the lock up, or could not remove the file) is taken anew.
  if (await peekLock(root, deps)) throw new MoveNotAllowedError("old-copy-in-use", "The old copy is open on a device; close it there first");
  const inUse = () => new MoveNotAllowedError("old-copy-in-use", "The old copy is open on a device; close it there first");
  const own = (await openForWriting(root)) ? undefined : await acquireOldCopyLock(root, deps, inUse).catch(() => Promise.reject(inUse()));
  const at = opts.remainingRepo && repoLibrary(opts.remainingRepo);
  const openHere = at && at.mode === "read-write" && resolve(at.root) === root ? at : undefined;
  /**
   * FR-1188: awaited directly before each step that changes the old folder. Asleep since the last one, another computer may
   * have opened the library that stayed there: then the deletion ends here. A drive that gives no answer is waited for, as
   * the deletion of a file on it would wait.
   */
  const stillHeld = async () => {
    const held = own ? own.heldOnceAnswered() : openHere ? holdsLibraryOnceAnswered(openHere) : lockOfThisProcess(root, deps);
    if (!(await held)) throw new MoveNotAllowedError("old-copy-taken", inUse().message);
  };
  if (typeof auth === "string") tokens.delete(auth);

  const kept: string[] = [];
  const warnings: string[] = [];
  let leftovers: string[] = [];
  let movedAwayKept: string[] = [];
  let filesDeleted = 0;
  let rootRemoved = false;
  /** The moved projects' backups this deletion removed from the old place's Backups/ (names). */
  const removedBackups: string[] = [];
  /**
   * The deletion's entry in each moved project's log, with the counts as they stand. FR-1153: addressed to the library that
   * holds the project now, read from the place the move went to. That place may have been split since: it then has a new
   * number and the projects that stayed in it, and the library's own number went on with the others. Unsplit (or unreadable,
   * or holding a library that does not come from this one) it is one address, the move's own.
   */
  const record = async (into: string[]) => {
    const details = { oldHint: hintFor(root, deps), scope: rec.split ? "moved-projects-only" : "whole-library", filesDeleted, filesKept: kept.length, leftovers: leftovers.length, rootRemoved };
    const groups = await whereNow(rec.newRoot, rec, rec.libraryId, rec.movedProjectIds, rec.movedProjectIds.map((project) => ({ project })));
    for (const at of groups) {
      // The move's own number: as ever. Another one: through the repo passed that is open on exactly that library there,
      // else auditIn opens the place itself. Under a number that is not the place's, auditIn keeps the entries on this
      // computer; a repo open on the place then goes with them all the same, so that the place, open here, is not opened
      // a second time (auditIn opens no folder when the repo passed is another library's).
      const there = [opts.destRepo, opts.remainingRepo].filter((r) => r !== undefined && resolve(repoLibrary(r).root) === resolve(rec.newRoot));
      const repo = at.libraryId === rec.libraryId ? opts.destRepo : (there.find((r) => repoLibrary(r!).id === at.libraryId) ?? there[0]);
      // An entry that cannot be written at once under another number than the move's own waits with the warning it had
      // before entries were addressed by the place's present number: the same words in the same case.
      const saidAs = at.libraryId === rec.libraryId ? undefined : (err: unknown, refused: boolean) => (opts.destRepo !== undefined ? new Error(NOT_THIS_REPO) : refused ? new Error(OTHER_LIBRARY) : err);
      await auditIn(rec.newRoot, deps, { repo, tz, actor }, at.projectIds, "library.old-copy-deleted", details, into, { expectId: at.libraryId, ...(saidAs ? { saidAs } : {}) });
    }
  };
  /**
   * FR-1188 (5): a deletion that is stopped after it removed a file writes its entry all the same, with what this run
   * removed, and then ends with the error that stopped it, unchanged: a failure of the entry never takes its place (the
   * entry then waits as a mark or on this computer, as ever), and its warnings go with the error. A simulated death of
   * the process writes nothing, and one met while the entry is written is passed on, as the process would end there.
   * (No step of the deletion throws the repo's SimulatedCrash as the stopping error today; it is named for one that may.)
   */
  const stopped = async (err: unknown): Promise<never> => {
    if (filesDeleted > 0 && !(err instanceof SimulatedMoveCrash) && !(err instanceof SimulatedCrash)) {
      await record([]).catch((e: unknown) => {
        if (e instanceof SimulatedCrash) throw e;
      });
    }
    throw err;
  };
  let stop: { err: unknown } | undefined;
  try {
    const hashes = await readVerifiedHashes(rec);
    // With a split, only the moved projects' folders may be touched (allow-list), and their backups the move verified
    // (FR-682: a backup's name in Backups/, listed in the move's own record of what it verified; FR-1142: or its
    // temporary name, of one not settled yet).
    const { isBackupFileName, recordMovedAwayBackups } = await import("./export/backup.js");
    const movedBackup = (rel: string) => rel.startsWith("Backups/") && isBackupFileName(rel.slice("Backups/".length).replace(TEMP_FILE, "")) && rel in hashes.files;
    const inScope = (rel: string) => !rec.split || rec.movedFolders.some((f) => rel === f || rel.startsWith(`${f}/`)) || movedBackup(rel);
    // FR-799: before any moved backup is removed, the library that stayed is left a record of their names, for its next
    // writable opening to forget them through its own writers. Without the record (R799 1: it cannot be written), they are
    // removed all the same, as before the record existed: the person asked for the old copy to be deleted, and that
    // library's list then keeps their names, which nothing shows and a later backup of the same name replaces.
    if (rec.split) {
      const toRemove = Object.keys(hashes.files).filter(movedBackup).map((rel) => rel.slice("Backups/".length));
      if (toRemove.length > 0) {
        await (async () => {
          failSeam("moved-away-record");
          await recordMovedAwayBackups(root, toRemove, stillHeld);
        })().catch(() => {});
      }
    }
    // Content that was never part of the verified move (added since, or never copied): never deleted,
    // and while any is left the old copy keeps its identity (library.json, MOVED.json) and stays read-only.
    const ignorable = new Set([".lock", MOVED_MARKER, `${INDEX_FILE}-wal`, `${INDEX_FILE}-shm`, ...rec.movedFolders.map((f) => `${f}/${MOVED_MARKER}`)]);
    // Folders moved away by an earlier move were deliberately not part of this one: left untouched, reported apart.
    const movedAway = rec.split ? [] : (rec.movedAway ?? []);
    const scan = await scanOldCopy(root, rec.split ? rec.movedFolders : [""], movedAway);
    // Nor are the lock's own temporary files (the heartbeat may be writing one now); one left by a crash goes at the end.
    const lockTemps = new Set<string>();
    for (const rel of scan.files) if (isTempNameOf(rel, ".lock") && (await isLockTemp(join(root, rel)))) lockTemps.add(rel);
    const unverified = [...scan.files.filter((rel) => !ignorable.has(rel) && !lockTemps.has(rel) && !(rel in hashes.files)), ...scan.unreadable].sort();
    movedAwayKept = scan.movedAwayPresent;
    leftovers = unverified.slice(0, 50);
    if (scan.unreadable.length > 0) {
      warnings.push(`${scan.unreadable.length} folder(s) of the old copy could not be read; they and the old copy's library.json and MOVED.json were kept`);
    }
    const added = unverified.length - scan.unreadable.length;
    if (added > 0) {
      warnings.push(`${added} file(s) in the old copy were not part of the move and were left in place; the old copy stays read-only until you remove them`);
    }
    const hasLeft = (prefix: string) => unverified.some((r) => !prefix || r.startsWith(`${prefix}/`));
    const deleteVerified = async (rel: string, hash: string) => {
      const p = abs(root, rel);
      const st = await fsp.lstat(p).catch((e: NodeJS.ErrnoException) => (e.code === "ENOENT" ? null : ("error" as const)));
      if (st === null) return;
      if (st === "error") {
        kept.push(rel); // cannot tell what is there: fail closed
        return;
      }
      try {
        await assertContained(root, p);
      } catch (err) {
        if (!(err instanceof PathEscapeError)) throw err;
        kept.push(rel);
        return;
      }
      // FR-1208 (3): the Finder's own file of the move's list, a plain file now, is taken for what the move verified
      // whatever it holds (macOS rewrites it whenever its folder is opened), as the finishing of a move takes it
      // (FR-1143). It is read all the same: one that cannot be read stops the deletion as any other file does.
      if (!st.isFile() || ((await sha256File(p)) !== hash && !finderOwn(rel))) {
        kept.push(rel);
        return;
      }
      if (rec.split && movedBackup(rel)) {
        const crash = moveSeams.crashInDelete;
        if (crash && crash.afterBackups === removedBackups.length) {
          moveSeams.crashInDelete = undefined;
          throw new SimulatedMoveCrash("simulated crash before a moved backup is removed");
        }
      }
      await stillHeld();
      await fsp.unlink(p);
      filesDeleted++;
      if (rec.split && movedBackup(rel)) removedBackups.push(rel.slice("Backups/".length));
    };
    for (const [rel, hash] of Object.entries(hashes.files)) {
      if (!inScope(rel) || (!rec.split && rel === "library.json")) continue;
      await deleteVerified(rel, hash);
    }
    // library.json last: it goes only when nothing of the old copy is left (kept or unverified),
    // so whatever remains still opens as a library, read-only (MOVED.json).
    const libHash = hashes.files["library.json"];
    if (!rec.split && libHash !== undefined && kept.length === 0 && unverified.length === 0) await deleteVerified("library.json", libHash);
    const removeMarker = async (rel: string) => {
      const p = abs(root, rel);
      if (!(await isFile(p))) return;
      await assertContained(root, p);
      await stillHeld();
      await fsp.unlink(p);
    };
    if (!rec.split) {
      // SQLite side files of the (checkpointed or rebuildable) index; never copied.
      for (const n of [`${INDEX_FILE}-wal`, `${INDEX_FILE}-shm`]) {
        if (!(await isFile(join(root, n)))) continue;
        await stillHeld();
        await fsp.unlink(join(root, n));
      }
      // The marker keeps the old copy read-only while anything of it is left.
      if (kept.length === 0 && !hasLeft("")) await removeMarker(MOVED_MARKER);
    } else {
      for (const f of rec.movedFolders) if (!kept.some((k) => k.startsWith(`${f}/`)) && !hasLeft(f)) await removeMarker(`${f}/${MOVED_MARKER}`);
    }
    // Remove folders that are now empty, deepest first; rmdir never removes content or follows a link.
    const dirs = [...hashes.dirs.filter(inScope), ...(rec.split ? [] : [".tmp"])].sort((a, b) => b.split("/").length - a.split("/").length);
    for (const d of dirs) {
      await stillHeld();
      await fsp.rmdir(abs(root, d)).catch(() => {});
    }
    // R772 M4: a backup in the old place's Backups that cannot be matched to a project (no manifest entry, no owner on
    // record) was neither moved nor deleted: said, never touched.
    if (rec.split) {
      const at = await backupOwnersAt(root);
      let unmatched = 0;
      for (const n of at.names) {
        const owner = at.ownerOf(n);
        // FR-799 (R779): one the move could not match then, and that is a moved project's only by the list this library
        // has rebuilt since, was not moved either (it is not in the move's record of what it verified): counted too.
        if (owner !== undefined && !(rec.movedProjectIds.includes(owner) && !(`Backups/${n}` in hashes.files))) continue;
        if ((await fsp.lstat(join(at.dir, n)).catch(() => null))?.isFile()) unmatched++;
      }
      if (unmatched === 1) warnings.push("1 backup in the old library's Backups folder could not be matched to a project and was left where it is.");
      else if (unmatched > 1) warnings.push(`${unmatched} backups in the old library's Backups folder could not be matched to a project and were left where they are.`);
    }
  } catch (err) {
    stop = { err }; // acted on below, once the old copy's lock is given back
  } finally {
    await own?.release().catch(() => {});
  }
  if (stop) {
    const { err } = stop;
    // The token counts again only now, directly before the answer: pressed again meanwhile, one deletion runs. Not
    // when the entry's writing ended in a simulated death of the process: a process that died holds no token.
    await stopped(err).catch((e: unknown) => {
      if (e === err && err instanceof MoveNotAllowedError) used?.();
      throw e;
    });
  }
  try {
    if (!rec.split && kept.length === 0 && leftovers.length === 0) await removeTempFilesOf(join(root, ".lock")).catch(() => {});
    if (!rec.split) rootRemoved = await fsp.rmdir(root).then(() => true, () => false);
    // R772 M1 (a): the library that stayed, when it is open here, forgets the moved backups just removed and the moved
    // projects' notes, through its own writer (never written from here). Not open here (the usual case: the service holds
    // the library at its new place), its bookkeeping keeps them: nothing lists them, and a later backup of the same name
    // replaces the entry. Bookkeeping only: a failure leaves it as it was.
    const remaining = opts.remainingRepo;
    if (rec.split && remaining && resolve(repoLibrary(remaining).root) === root && repoLibrary(remaining).id !== rec.libraryId && removedBackups.length > 0) {
      const { forgetMovedAwayBackups, forgetRecordedMovedAwayBackups } = await import("./export/backup.js");
      await forgetMovedAwayBackups(remaining, removedBackups, rec.movedProjectIds).catch(() => {});
      // FR-799: and the record left for its next opening, acted on now.
      await forgetRecordedMovedAwayBackups(remaining).catch(() => {});
    }
    // The record is not dropped while anything of the library stays at the old place (R409 a): it is
    // marked deleted (with `remains` when a file was kept or left, or the place still holds data of
    // the moved projects), so a destruction under the retention rule that names this copy goes on
    // looking there. (Imported when needed: retention.ts imports backups, which import this module.)
    const { oldPlaceLook } = await import("./retention.js");
    const remains = kept.length > 0 || leftovers.length > 0 || (await oldPlaceLook(rec)) !== "none";
    await markPendingDeleted(deps, rec.id, remains);
  } catch (err) {
    // Everything may be gone by now: the entry says so although the deletion's last steps failed.
    await stopped(err);
  }

  await record(warnings);
  const { pruneDeletedOldCopy, recordOldCopyDeleted } = await import("./retention.js");
  // A destruction under the retention rule that named this old copy as not destroyed records it as
  // removed once none of its files is left there, and its warning ends (R379), in the library open
  // here. Elsewhere, the next retry pass there looks at the place.
  const dest = opts.destRepo && repoLibrary(opts.destRepo).id === rec.libraryId ? opts.destRepo : undefined;
  if (dest) {
    for (const p of dest.listProjects()) {
      await recordOldCopyDeleted(dest, p.id, rec.id).catch((err: unknown) => {
        warnings.push(`That the old copy was deleted could not be recorded for a destruction in project ${p.id} yet (${msg(err)}); it is recorded when the library is next opened`);
      });
    }
  }
  // Dropped now when nothing of the library is left there and no destruction names it.
  await pruneDeletedOldCopy(deps, rec.libraryId, rec.id, join(dest ? repoLibrary(dest).root : rec.newRoot, "Backups")).catch(() => {});
  return { filesDeleted, kept: kept.sort(), leftovers, movedAwayKept, rootRemoved, warnings };
}
