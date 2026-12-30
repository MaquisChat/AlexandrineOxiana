import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, readdir, realpath } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { newId } from "@ao/core";
import type { Deps } from "./deps.js";
import { beforePlace, writeFileAtomic } from "./fs/atomic.js";
import { CloseInsideChangeError, ReadOnlyLibraryError } from "./repo/errors.js";
import {
  LockNotWritableError,
  NOT_WRITABLE_CODES,
  acquireLock,
  lockStamp,
  peekLock,
  readLock,
  releaseLock,
  startHeartbeat,
  withinLockAnswer,
  type LockInfo,
} from "./lock.js";
import { logAsMoved, logsMovedFrom, movedToFor, staleMoveCopyAt, unfinishedSplitFrom, unmarkedMoveCopyAt, type MovedTo } from "./old-copies.js";
import { registerLibrary } from "./registry.js";

export const FORMAT_VERSION = 1;
const SUBDIRS = ["Projects", "Exports", "Backups", ".cache", ".tmp"];
const MAX_HISTORY = 50;

export interface LibraryJson {
  libraryId: string;
  name: string;
  formatVersion: 1;
  createdAt: string;
  locationHistory: Array<{ at: string; hint: string }>;
  /** Set on the library left behind by a move that excluded projects: the id of the library it was split from. */
  splitFrom?: string;
  /**
   * FR-1138: the projects that splits took away from here, this library's own split and every earlier one (movedAwayKey:
   * two for each, its folder's name and its id). `splitFrom` holds one id and the next split writes over it; these stay.
   * Older versions of the app keep the field and do not read it. A new place gets a copy of this file, so the entries are
   * digests: no name in clear.
   */
  movedAway?: string[];
}

/** FR-1138: how library.json names a project a split took away: by the library id its mark names, and its folder's name or its id. */
export function movedAwayKey(markLibraryId: string, by: { folder: string } | { project: string }): string {
  const what = "folder" in by ? `folder\n${by.folder.normalize("NFC").toLowerCase()}` : `project\n${by.project}`;
  return createHash("sha256").update(`${markLibraryId}\n${what}`).digest("hex");
}

/** The id of the project in the folder `dir`, from its project.json; undefined when that cannot be read. */
export async function projectIdIn(dir: string): Promise<string | undefined> {
  try {
    const id = (JSON.parse(await readFile(join(dir, "project.json"), "utf8")) as { project?: { id?: unknown } }).project?.id;
    return typeof id === "string" ? id : undefined;
  } catch {
    return undefined;
  }
}

export interface Library {
  id: string;
  name: string;
  root: string;
  mode: "read-write" | "read-only";
  /**
   * `moved`: the library was moved elsewhere and this folder is the old copy (MOVED.json).
   * `move-incomplete`: a move into this folder has not finished (.move-journal.json).
   */
  readOnlyReason?: "locked-by-other-device" | "newer-format" | "offline" | "not-writable" | "moved" | "move-incomplete";
  /**
   * For a `moved` old copy: where it went, from this device's records. `unfinished` means the
   * move's switch did not finish; complete it with `completeMove(newRoot, …)`.
   */
  movedTo?: MovedTo;
  /**
   * FR-068 (R607 c): with `move-incomplete`, this folder holds the copy of this computer's move that stopped before its
   * old copy was marked, and the library is seen to be still at this old place: nothing here is the library. Its audit
   * logs are then not compared with this computer's record of them (they are only older than the living library's).
   */
  staleMoveOf?: string;
  /**
   * R612 m-B: with `move-incomplete`, this folder holds the copy of this computer's move whose own mark is neither
   * recorded in its journal nor seen at the old place (staleMoveOf, or the old place moved on, deleted or out of reach):
   * no audit anchor can be newer than this copy unless the library went on elsewhere, so its audit logs are not compared
   * with this computer's record of them. Their chains are still checked.
   */
  anchorsNotCompared?: true;
  /**
   * FR-1112, only for a folder that carries MOVED.json: whether the audit log in `dir` (library-relative) is byte for byte
   * what this computer's own move out of the folder verified. Such a log was not cut short: the record went on at the new place.
   */
  logAsMoved?: (dir: string) => Promise<boolean>;
  /**
   * With `locked-by-other-device`: the name of the device holding the lock (its hostname from the
   * lock file), when known and plausible. Only the device's name: the lock records no user name.
   */
  lockedBy?: string;
  /** App-level config folder (outside the library), from Deps; holds the registry and audit anchors. */
  appConfigDir: string;
  /** This device's id, from Deps; recorded in audit events and change log entries. */
  deviceId: string;
  /**
   * Refuses every further write, waits for the change in its store turn (and a backup in flight) and for a repository
   * that is being opened on the handle (FR-1131), then releases the lock (R247 c, d; R546 1). `beforeRelease` runs after
   * that wait and before the release (R551 M7: the index, which the change still updated, is closed there — its file is in
   * the library). A second call returns the first's promise. `limitRelease` (FR-1188, a move's old place once it is marked):
   * a drive that gives no answer as the lock is given back is waited for only as long as a check of the lock waits
   * (`Deps.lockAnswerMs`); the giving back then goes on by itself. Every other close ends only when the lock is given back.
   */
  close(opts?: { beforeRelease?: () => void | Promise<void>; limitRelease?: boolean }): Promise<void>;
}

export class NotALibraryError extends Error {
  constructor(root: string) {
    super(`Not a library (no library.json): ${root}`);
    this.name = "NotALibraryError";
  }
}
export class CorruptLibraryError extends Error {
  constructor(detail: string) {
    super(`Corrupt library: ${detail}`);
    this.name = "CorruptLibraryError";
  }
}
/**
 * FR-047: the Finder's housekeeping files, which it writes into any folder it has shown. A folder whose only entries are
 * these — regular files of exactly these names — counts as empty where the library needs an empty folder (a new
 * library, a move's destination); they are left where they are. Anything else (another hidden file, a folder or a
 * link of such a name) still counts.
 */
export const FINDER_FILES: ReadonlySet<string> = new Set([".DS_Store", ".localized"]);

/** The names in `dir` other than the Finder's own housekeeping files (FINDER_FILES, as regular files). */
export async function entriesBesidesFinderFiles(dir: string): Promise<string[]> {
  return (await readdir(dir, { withFileTypes: true })).filter((e) => !(FINDER_FILES.has(e.name) && e.isFile())).map((e) => e.name);
}

export class FolderNotEmptyError extends Error {
  constructor(root: string) {
    super(`Folder is not empty: ${root}`);
    this.name = "FolderNotEmptyError";
  }
}
export class LibraryNotWritableError extends Error {
  constructor(root: string) {
    super(`Library folder is not writable: ${root}`);
    this.name = "LibraryNotWritableError";
  }
}
/** The folder holds a different library than the one expected (reconnect). */
export class WrongLibraryError extends Error {
  override name = "WrongLibraryError";
  constructor(
    readonly expectedId: string,
    readonly foundId: string,
  ) {
    super(`This folder holds a different library (${foundId}), not the one being reconnected (${expectedId})`);
  }
}

/**
 * The folder is the old copy of a library that was moved elsewhere (MOVED.json). `movedTo` is
 * where it went, from this device's records, when known; `toHint` is the marker's
 * `host:folder` hint.
 */
export class LibraryMovedError extends Error {
  override name = "LibraryMovedError";
  constructor(
    readonly root: string,
    readonly movedTo?: MovedTo,
    readonly toHint?: string,
  ) {
    super(
      `This folder is an old copy of a library that was moved${movedTo ? ` to ${movedTo.newRoot}` : toHint ? ` (to ${toHint})` : ""}; reconnect to the new location instead`,
    );
  }
}

export interface OpenOptions {
  /** Called when a read-write handle loses its lock (see startHeartbeat). */
  onLockLost?: (holder: LockInfo | null) => void;
  /**
   * FR-975: false once a later choice superseded this opening. It then takes no write access (none is taken from the later
   * opening either) and leaves no lock: the handle is read-only, for the caller to close.
   */
  stillWanted?: () => boolean;
}

/**
 * FR-975: the opening of each folder (by its real path) that has, or is about to have, write access in this process. The
 * lock file names the process only, so this says which of its handles the lock belongs to. A claim is made BEFORE the
 * lock is waited for. A later opening takes over a claim not yet `held` (it never waits behind it: its read may be stuck
 * for ever, FR-798, R801 ruling 31); the earlier one finds it gone and stays read-only. A `held` one is taken over only
 * when the lock file is no longer this process's: the claim that takes over keeps it `below`, and it is put back once the
 * openings above it have ended, however many overlapped. Only the handle whose claim it is removes the claim, and only it
 * (or the last one, when nobody has a claim) removes the lock file.
 */
interface Claim {
  held: boolean;
  below?: Claim | undefined;
}
const claims = new Map<string, Claim>();
/** `claim`, or the nearest one below it, that is held. */
const nearestHeld = (claim: Claim | undefined): Claim | undefined => {
  while (claim && !claim.held) claim = claim.below;
  return claim;
};

/** FR-1188: folders (with this computer's id) whose lock file a step of this process holds for itself (marking or deleting an old copy), or is about to take, and how often. */
const lockInUse = new Map<string, number>();
/**
 * FR-1188, package-internal: until `letGo`, nobody else here takes the folder's lock file away. Asked for before the lock is
 * taken, so that a step giving it back in that moment sees it. `free`, for `releaseLock` after `letGo`: no other step here
 * counts on the lock, and no opening here has a claim on the folder, held or still being taken (that opening gives it back).
 */
export async function keepLockFile(root: string, deps: Pick<Deps, "deviceId">): Promise<{ letGo: () => void; free: () => boolean }> {
  const folder = await realpath(root).catch(() => resolve(root));
  const key = `${deps.deviceId} ${folder}`;
  lockInUse.set(key, (lockInUse.get(key) ?? 0) + 1);
  return {
    letGo: () => {
      const left = (lockInUse.get(key) ?? 1) - 1;
      if (left > 0) lockInUse.set(key, left);
      else lockInUse.delete(key);
    },
    free: () => !lockInUse.has(key) && !claims.has(folder),
  };
}

/**
 * FR-1188, package-internal: a handle of this process has the folder's lock (a lock file that names us can be a leftover).
 * FR-1303: the key is made as the opening makes it for its claim, also where the folder's real path cannot be read.
 * A caller hands over an absolute path: a relative one (or an empty one) is read against the working directory of the
 * moment of the question, which need not be that of the opening.
 */
export async function openForWriting(root: string): Promise<boolean> {
  return !!nearestHeld(claims.get(await realpath(root).catch(() => resolve(root))));
}

export class AlreadyALibraryError extends Error {
  constructor(root: string) {
    super(`Folder already contains a library: ${root}`);
    this.name = "AlreadyALibraryError";
  }
}

/** Left in the old folder (or old project folder) after a library move. */
export const MOVED_MARKER = "MOVED.json";
/** Journal of a library move, in the destination until the move has finished. */
export const MOVE_JOURNAL = ".move-journal.json";

/**
 * True when `Projects/<folderName>` holds a valid marker of a project moved to
 * another library: it parses, names this library or the one it was split
 * from (or, FR-1138, library.json lists this very folder, or the project in
 * it, with the library the marker names: an earlier split), and its
 * project.json has not changed since the marker was written.
 * Anything else is an ordinary project folder (governed, loaded, moved).
 *
 * FR-655 (WB2 M5): a marker with `projectSha256` (project.json's as it was at the move) is judged by that alone, so a
 * copy that did not keep the files' times wakes nothing. One without it (an older build's), or a project.json that
 * cannot be read now, is judged by the times. No project.json: moved.
 */
export async function projectMovedAway(root: string, folderName: string): Promise<boolean> {
  const dir = join(root, "Projects", folderName);
  try {
    const mst = await lstat(join(dir, MOVED_MARKER));
    if (!mst.isFile()) return false;
    const m = JSON.parse(await readFile(join(dir, MOVED_MARKER), "utf8")) as { libraryId?: unknown; movedAt?: unknown; projectSha256?: unknown };
    if (typeof m.libraryId !== "string" || typeof m.movedAt !== "string" || Number.isNaN(Date.parse(m.movedAt))) return false;
    const meta = JSON.parse(await readFile(metaPath(root), "utf8")) as Partial<LibraryJson>;
    if (m.libraryId !== meta.libraryId && m.libraryId !== meta.splitFrom) {
      const listed = Array.isArray(meta.movedAway) ? meta.movedAway : [];
      if (!listed.includes(movedAwayKey(m.libraryId, { folder: folderName }))) {
        // The folder renamed by hand since: the project in it is the listed one.
        const id = await projectIdIn(dir);
        if (id === undefined || !listed.includes(movedAwayKey(m.libraryId, { project: id }))) return false;
      }
    }
    if (typeof m.projectSha256 === "string") {
      const now = await readFile(join(dir, "project.json")).catch(() => null);
      if (now) return createHash("sha256").update(now).digest("hex") === m.projectSha256;
    }
    const pj = await lstat(join(dir, "project.json")).catch(() => null);
    return !(pj && pj.mtimeMs > Math.max(Date.parse(m.movedAt), mst.mtimeMs));
  } catch {
    return false;
  }
}

const metaPath = (root: string) => join(root, "library.json");
const hintFor = (root: string, deps: Deps) => `${deps.hostname}:${basename(root)}`;

async function exists(path: string): Promise<boolean> {
  try {
    await readFile(path);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
}

export async function createLibrary(
  root: string,
  name: string,
  deps: Deps,
  opts: OpenOptions = {},
): Promise<Library> {
  if (await exists(metaPath(root))) throw new AlreadyALibraryError(root);
  try {
    await mkdir(root, { recursive: true });
    if ((await entriesBesidesFinderFiles(root)).length > 0) throw new FolderNotEmptyError(root);
    for (const d of SUBDIRS) await mkdir(join(root, d), { recursive: true });
    const at = deps.clock().toISOString();
    const meta: LibraryJson = {
      libraryId: newId(),
      name,
      formatVersion: FORMAT_VERSION,
      createdAt: at,
      locationHistory: [{ at, hint: hintFor(root, deps) }],
    };
    await writeFileAtomic(metaPath(root), JSON.stringify(meta, null, 2));
  } catch (err) {
    if (NOT_WRITABLE_CODES.has((err as NodeJS.ErrnoException).code ?? "")) throw new LibraryNotWritableError(root);
    throw err;
  }
  const lib = await openLibrary(root, deps, opts);
  if (lib.readOnlyReason === "not-writable") throw new LibraryNotWritableError(root);
  return lib;
}

/** Reads and validates `<root>/library.json` (NotALibraryError, CorruptLibraryError). Writes nothing. */
export async function readLibraryMeta(root: string): Promise<LibraryJson> {
  return readMeta(root);
}

async function readMeta(root: string): Promise<LibraryJson> {
  let raw: string;
  try {
    raw = await readFile(metaPath(root), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT" || (err as NodeJS.ErrnoException).code === "ENOTDIR") {
      throw new NotALibraryError(root);
    }
    throw err;
  }
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    throw new CorruptLibraryError("library.json is not valid JSON");
  }
  const o = v as Partial<LibraryJson> | null;
  if (
    typeof o !== "object" ||
    o === null ||
    typeof o.libraryId !== "string" ||
    typeof o.name !== "string" ||
    typeof o.formatVersion !== "number" ||
    !Number.isInteger(o.formatVersion) ||
    o.formatVersion < 1
  ) {
    throw new CorruptLibraryError("library.json is missing required fields or has a bad formatVersion");
  }
  return {
    ...(o as LibraryJson),
    createdAt: typeof o.createdAt === "string" ? o.createdAt : "",
    locationHistory: Array.isArray(o.locationHistory) ? o.locationHistory : [],
  };
}

export function openLibrary(root: string, deps: Deps, opts: OpenOptions = {}): Promise<Library> {
  return openLibraryInternal(root, deps, opts, {});
}

/** Package-internal: `ignoreMoveJournal` lets the move itself open its destination before the move has finished. */
export async function openLibraryInternal(
  root: string,
  deps: Deps,
  opts: OpenOptions,
  internal: { ignoreMoveJournal?: boolean },
): Promise<Library> {
  const meta = await readMeta(root);
  const key = await realpath(root).catch(() => resolve(root));
  const readOnly = (reason: NonNullable<Library["readOnlyReason"]>, movedTo?: Library["movedTo"], holder?: LockInfo | null): Library =>
    makeHandle(meta, root, deps, { mode: "read-only", reason, ...holderName(holder) }, movedTo);

  // Read-only opens must not touch the library folder at all.
  if ((meta.formatVersion as number) > FORMAT_VERSION) {
    await note(root, meta, deps);
    return readOnly("newer-format");
  }
  // A moved-away copy or an unfinished move: read-only, and not recorded as the library's location.
  if (await exists(join(root, MOVED_MARKER))) {
    const movedTo = await movedToFor(deps, resolve(root), meta.libraryId).catch(() => undefined);
    let logs: ReturnType<typeof logsMovedFrom> | undefined;
    const asMoved = async (dir: string) => logAsMoved(await (logs ??= logsMovedFrom(deps, root, meta.libraryId)), root, dir);
    return Object.assign(readOnly("moved", movedTo), { logAsMoved: asMoved });
  }
  // R590 N1: the old library of this computer's unfinished split (some moved project marked, not all): read-only as moved,
  // the projects that stayed included, until the new place has finished the move. Then no backup and no change can write
  // into a moving project the finishing would have to leave behind.
  const split = await unfinishedSplitFrom(deps, root, meta.libraryId).catch(() => undefined);
  if (split) return readOnly("moved", split);
  if (!internal.ignoreMoveJournal && (await exists(join(root, MOVE_JOURNAL)))) {
    const staleMoveOf = await staleMoveCopyAt(deps, root, meta.libraryId).catch(() => undefined);
    // R612 m-B: the copy of this computer's move whose own mark is neither recorded nor seen: its logs are not compared
    // with this computer's record of them (the banner's words still follow staleMoveOf alone).
    const anchorsNotCompared = staleMoveOf !== undefined || (await unmarkedMoveCopyAt(deps, root, meta.libraryId).catch(() => false));
    const lib = readOnly("move-incomplete");
    return Object.assign(lib, { ...(staleMoveOf ? { staleMoveOf } : {}), ...(anchorsNotCompared ? { anchorsNotCompared: true as const } : {}) });
  }
  // Same-process double open: the lock on disk is ours, so the lock rules
  // alone would let a second handle through. The lock is read after the claim is seen held (a read begun before may
  // answer from before it was written), and the claim is looked at again after the read.
  const wanted = () => opts.stillWanted?.() ?? true;
  let before = nearestHeld(claims.get(key));
  while (wanted() && before) {
    const onDisk = await readLock(root);
    if (onDisk !== null && typeof onDisk !== "string" && onDisk.deviceId === deps.deviceId && onDisk.pid === deps.pid) {
      await note(root, meta, deps);
      return readOnly("locked-by-other-device", undefined, onDisk);
    }
    const now = nearestHeld(claims.get(key));
    if (now === before) break;
    before = now;
  }
  if (!wanted()) return readOnly("locked-by-other-device");
  const claim: Claim = { held: false, below: before };
  claims.set(key, claim);
  const mine = () => claims.get(key) === claim;
  const unclaim = () => {
    claim.held = false;
    if (!mine()) return;
    const below = nearestHeld(claim.below);
    if (below) claims.set(key, below);
    else claims.delete(key);
  };
  /** Gives the lock back, unless a later opening has the claim now. The claim stays (not held) until the file is gone. */
  const release = async () => {
    claim.held = false;
    try {
      await releaseLock(root, deps, () => !lockInUse.get(`${deps.deviceId} ${key}`) && (mine() || !claims.has(key)));
    } finally {
      unclaim();
    }
  };
  const peeked = await peekLock(root, deps);
  if (peeked) {
    unclaim();
    await note(root, meta, deps);
    return readOnly("locked-by-other-device", undefined, peeked);
  }
  let takenAt = lockStamp(deps); // FR-1151: from before the lock is read, not from when the answer is here
  let got: Awaited<ReturnType<typeof acquireLock>>;
  try {
    got = await acquireLock(root, deps, () => mine() && wanted());
  } catch (err) {
    // The lock there may be of an earlier opening that gave way to this one, and left it. A held claim's lock stays.
    if (nearestHeld(claim.below)) unclaim();
    else await release().catch(() => {});
    if (err instanceof LockNotWritableError) {
      await note(root, meta, deps);
      return readOnly("not-writable");
    }
    throw err;
  }
  if (!mine() || !wanted()) {
    // A later opening took over while the lock was waited for, or the person chose another library.
    await release().catch(() => {});
    return readOnly("locked-by-other-device");
  }
  if (!got.acquired) {
    unclaim();
    await note(root, meta, deps);
    return readOnly("locked-by-other-device", undefined, got.holder);
  }

  claim.held = true;
  const state: HandleState = { mode: "read-write" };
  let hb: ReturnType<typeof startHeartbeat> | undefined;
  let made: Library | undefined;
  /** Lock lost: demote this handle to read-only and tell the caller. */
  const lockLost = (holder: LockInfo | null) => {
    const c = made && controls.get(made);
    if (c) c.lost = true;
    state.mode = "read-only";
    state.reason = "locked-by-other-device";
    state.lockedBy = holderName(holder).lockedBy;
    unclaim();
    opts.onLockLost?.(holder);
  };
  try {
    const beat = (hb = startHeartbeat(root, deps, lockLost, takenAt));
    // Re-read: library.json may have changed while we waited for the lock.
    const fresh = await readMeta(root);
    const hint = hintFor(root, deps);
    const history = fresh.locationHistory;
    if (history[history.length - 1]?.hint !== hint) {
      history.push({ at: deps.clock().toISOString(), hint });
      fresh.locationHistory = history.slice(-MAX_HISTORY);
      // FR-1151: asleep since the reading, another computer may have changed the file (a split gives it another id): then
      // this line of the history is left out, and the handle says itself that the library is another's.
      class NotHeld extends Error {}
      const held = async () => {
        await beat.confirm();
        if (state.mode !== "read-write" || !beat.sure()) throw new NotHeld();
      };
      await writeFileAtomic(metaPath(root), JSON.stringify(fresh, null, 2), { [beforePlace]: held }).catch((err: unknown) => {
        if (!(err instanceof NotHeld)) throw err;
      });
    }
    await note(root, fresh, deps);
  } catch (err) {
    claim.held = false;
    await hb?.stop();
    await release().catch(() => {});
    throw err;
  }

  const lib = makeHandle(meta, root, deps, state, undefined, async () => {
    claim.held = false;
    const c = made && controls.get(made);
    if (c) c.released = true;
    await hb?.stop();
    await release();
  });
  made = lib;
  const ctl = controls.get(lib)!;
  ctl.lost = state.reason === "locked-by-other-device";
  // Of the last heartbeat, ended or not: work under way as the folder went (offline) is not sure of the lock for longer.
  let last = hb;
  ctl.sure = () => last?.sure() ?? true;
  ctl.confirm = async () => hb?.confirm();
  ctl.giveUp = () => hb?.giveUp();
  ctl.stopLock = async () => {
    // Offline: the heartbeat could neither refresh nor read the lock; stop it rather than let it
    // report a lost lock after the stale window. The lock file (if still there) is left as is.
    await hb?.stop();
    hb = undefined;
  };
  ctl.reacquire = async (acceptNotWritable: boolean) => {
    // Back online: the lock must be ours again before the handle may write.
    const holder = await peekLock(root, deps);
    if (ctl.closed) return;
    if (holder || !mine()) {
      lockLost(holder);
      return;
    }
    let again: Awaited<ReturnType<typeof acquireLock>>;
    try {
      takenAt = lockStamp(deps);
      again = await acquireLock(root, deps, mine);
    } catch (err) {
      // A drive that is still coming back may refuse writes for a moment: stay offline (the
      // caller retries) unless the caller has seen this persist.
      if (err instanceof LockNotWritableError && acceptNotWritable) {
        state.mode = "read-only";
        state.reason = "not-writable";
        unclaim();
        return;
      }
      throw err;
    }
    if (ctl.closed) {
      // Closed while we were re-acquiring: give the lock back.
      if (again.acquired) await release().catch(() => {});
      return;
    }
    if (!again.acquired || !mine()) {
      lockLost(again.acquired ? null : (again.holder ?? null));
      return;
    }
    hb = last = startHeartbeat(root, deps, lockLost, takenAt);
    ctl.lost = false;
    state.mode = "read-write";
    state.reason = undefined;
    state.lockedBy = undefined;
  };
  return lib;
}

/**
 * The device name to show for a lock holder: its hostname, if it is a plausible device name (1 to
 * 253 characters, no control, format or line-separator characters). The lock file is written by
 * whatever device holds the library, so anything else is not passed on.
 */
function holderName(holder: LockInfo | null | undefined): { lockedBy?: string } {
  const h = holder?.hostname;
  if (typeof h !== "string") return {};
  const name = h.trim();
  if (name.length === 0 || name.length > 253 || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(name)) return {};
  return { lockedBy: name };
}

interface HandleState {
  mode: Library["mode"];
  reason?: Library["readOnlyReason"];
  /** The lock holder's device name while `reason` is locked-by-other-device. */
  lockedBy?: string | undefined;
}

/** Package-internal control of a handle's availability (see `watchAvailability` in reconnect.ts). */
interface HandleControl {
  state: HandleState;
  closed: boolean;
  /** FR-1151: the lock was lost: another computer may have the library. Nothing begun here is finished or undone. */
  lost?: boolean;
  /** FR-1188: closed, and the lock is being given back: from here on another computer may have the library. */
  released?: boolean;
  /** FR-1151, read-write handles only: see `Heartbeat`. */
  sure?: () => boolean;
  confirm?: () => Promise<void>;
  giveUp?: () => void;
  /**
   * FR-749 (R546 1): what `close()` waits for before the lock is released — the change already in its store turn of
   * each repository opened on this handle (registered with `onClose`), and its opening while that still runs
   * (FR-1131), without a time limit (R247 d).
   */
  drains: Array<CloseDrain>;
  /** FR-749 (R551 M1): the first `close()`'s promise; every later call returns it (never before the lock is released, but for `limitRelease`). */
  closing?: Promise<void>;
  /** The mode and reason before the library went offline. */
  beforeOffline?: { mode: Library["mode"]; reason?: Library["readOnlyReason"] };
  /** Read-write handles only: stop the heartbeat while offline. */
  stopLock?: () => Promise<void>;
  /** Read-write handles only: re-acquire the lock when the library is back. */
  reacquire?: (acceptNotWritable: boolean) => Promise<void>;
}
const controls = new WeakMap<Library, HandleControl>();

function makeHandle(
  meta: LibraryJson,
  root: string,
  deps: Deps,
  state: HandleState,
  movedTo: Library["movedTo"],
  release?: () => Promise<void>,
): Library {
  const ctl: HandleControl = { state, closed: false, drains: [] };
  const lib: Library = {
    id: meta.libraryId,
    name: meta.name,
    root,
    get mode() {
      return state.mode;
    },
    get readOnlyReason() {
      return state.reason;
    },
    get lockedBy() {
      return state.reason === "locked-by-other-device" ? state.lockedBy : undefined;
    },
    ...(movedTo ? { movedTo } : {}),
    appConfigDir: deps.appConfigDir,
    deviceId: deps.deviceId,
    close(opts) {
      // R551 M2: a change that closes its own library would wait for itself for ever: refused, and the library stays
      // open (the change's own turn then ends as it would have). Checked first (R555 1): also while another close
      // already waits for that change, whose promise it must not be handed.
      if (ctl.drains.some((d) => d.holdsTurn())) return Promise.reject(new CloseInsideChangeError());
      // R551 M1: a second call (while the first still waits for a change in its turn) is the first call.
      if (ctl.closing) return ctl.closing;
      // From here every further write through this handle is refused (`isClosed`, R546 1); a change already in its
      // store turn finishes and is recorded first, and only then is the lock released (R247 c, d).
      ctl.closed = true;
      ctl.closing = (async () => {
        await Promise.allSettled(ctl.drains.map((d) => d.drain()));
        try {
          await opts?.beforeRelease?.();
        } catch {
          // the caller's own step; the lock is released all the same
        }
        const released = release?.();
        await (released && opts?.limitRelease ? withinLockAnswer(released, deps) : released);
      })();
      return ctl.closing;
    },
  };
  controls.set(lib, ctl);
  return lib;
}

/**
 * The library folder is unreachable (drive unplugged, network gone). The handle becomes read-only
 * with reason `offline`, remembering its previous mode; a read-write handle stops its heartbeat. No-op
 * when already offline or closed. Exported for the service, which calls it when its folder is gone
 * (FR-795, R759 2).
 */
export async function markOffline(lib: Library): Promise<void> {
  const ctl = controls.get(lib);
  if (!ctl || ctl.closed || ctl.beforeOffline) return;
  ctl.beforeOffline = { mode: ctl.state.mode, reason: ctl.state.reason };
  ctl.state.mode = "read-only";
  ctl.state.reason = "offline";
  if (ctl.beforeOffline.mode === "read-write") await ctl.stopLock?.();
}

/**
 * Package-internal: the library folder is reachable again. A handle that was read-write re-acquires
 * the lock first (another device may have taken it meanwhile: then it stays read-only,
 * `locked-by-other-device`); any other handle gets its previous reason back. No-op unless offline.
 * With `acceptNotWritable: false`, a lock that cannot be written (LockNotWritableError) leaves the
 * handle offline and is thrown, so the caller can retry; otherwise the handle becomes `not-writable`.
 *
 * Not used by the service (FR-795): a folder that is back is opened again in full (R759 1, 2).
 */
export async function markOnline(lib: Library, opts: { acceptNotWritable?: boolean } = {}): Promise<void> {
  const ctl = controls.get(lib);
  if (!ctl || !ctl.beforeOffline) return;
  const before = ctl.beforeOffline;
  ctl.beforeOffline = undefined;
  if (ctl.closed) return;
  if (before.mode === "read-write" && ctl.reacquire) {
    try {
      await ctl.reacquire(opts.acceptNotWritable ?? true);
    } catch (err) {
      ctl.beforeOffline = before; // still unreachable after all: stay offline, retry later
      throw err;
    }
    return;
  }
  ctl.state.mode = before.mode;
  ctl.state.reason = before.reason;
}

/**
 * What a repository opened on a handle gives its `close()` (FR-749, R546 1; R551 M2): `drain` is awaited before the lock
 * is released (its opening, while that runs, and its write queue: the change in its store turn finishes); `holdsTurn` is
 * true while the caller runs inside its opening or one of its changes (which cannot close their own library: they would
 * wait for themselves).
 */
export interface CloseDrain {
  drain: () => Promise<void>;
  holdsTurn: () => boolean;
}

/** Package-internal (FR-749, R546 1): registers a repository's `CloseDrain` with its handle. Never throws. */
export function onClose(lib: Library, d: CloseDrain): void {
  controls.get(lib)?.drains.push(d);
}

/**
 * FR-749 (R546 2): the closing signal of the library session a piece of work runs for (an attach, a watched folder's
 * bringing-in). Once it is aborted — the service has begun to close the library — that work begins no further change
 * (its repository refuses it with LibraryClosedError, as a closed handle does), and the lookup client cuts its waits
 * short (a wait cut is never a request sent again). A change already in its store turn is not touched by it.
 * R551 M3: the scope is bound to ITS library: only that library's repository (and its lookup client) consult it.
 */
const closingScope = new AsyncLocalStorage<{ lib: Library; signal: AbortSignal }>();

/** Runs `fn` as work of `lib`'s session that `signal` closes (see `closingSignal`); without a signal, `fn` as it is. */
export function whileOpen<T>(lib: Library, signal: AbortSignal | undefined, fn: () => Promise<T>): Promise<T> {
  return signal ? closingScope.run({ lib, signal }, fn) : fn();
}

/** The closing signal of `lib`'s session the current work runs for (`whileOpen`), if any; another library's: none. */
export function closingSignal(lib: Library): AbortSignal | undefined {
  const s = closingScope.getStore();
  return s && s.lib === lib ? s.signal : undefined;
}

/** As `closingSignal`, for the library at `root` (the lookup client knows its library by its folder). */
export function closingSignalAt(root: string): AbortSignal | undefined {
  const s = closingScope.getStore();
  return s && s.lib.root === root ? s.signal : undefined;
}

/**
 * R551 M3: runs `fn` outside any session's closing scope. Background work a piece of work merely STARTS (a viewing
 * proxy an attach queued) is not that work: it is not refused because the attach's session began to close later; it
 * meets the closed library as any other work does.
 */
export function outsideClosingScope<T>(fn: () => T): T {
  return closingScope.exit(fn);
}

/**
 * FR-1151, package-internal: whether the handle's lock is surely ours without asking (its last good check is recent). A
 * handle without a lock has nothing to ask.
 */
export function lockSure(lib: Library): boolean {
  return controls.get(lib)?.sure?.() ?? true;
}
/** FR-1151: asks the lock file when the last good check is too old (`lockSure`). Afterwards the handle says what is so. */
export async function confirmLock(lib: Library): Promise<void> {
  if (!lockSure(lib)) await controls.get(lib)?.confirm?.();
}
/**
 * FR-1151, package-internal: the lock is surely the handle's now, asked after a gap. False once it is lost or gives no
 * answer, or once a close has given it back. For work outside a repository's queue; inside it, `RepoCore.holdLock`.
 */
export async function holdsLibrary(lib: Library): Promise<boolean> {
  await confirmLock(lib);
  return lib.mode === "read-write" && !lockLost(lib) && lockSure(lib) && !controls.get(lib)?.released;
}
/** `holdsLibrary` for a step that is refused without the lock (FR-1188): awaited directly before it writes. */
export async function holdLibrary(lib: Pick<Library, "mode" | "readOnlyReason">): Promise<void> {
  if (!(await holdsLibrary(lib as Library))) throw new ReadOnlyLibraryError(lib.readOnlyReason);
}
/**
 * `holdsLibrary` for a step that others wait on, which must not end half done (FR-1188): a drive that gives no answer is
 * asked again until it does. False only once the lock is lost or the library is closed.
 */
export async function holdsLibraryOnceAnswered(lib: Library): Promise<boolean> {
  while (!(await holdsLibrary(lib))) if (isClosed(lib) || lockLost(lib) || lib.mode !== "read-write") return false;
  return true;
}
/** FR-1151, package-internal: a change or an opening was left unfinished for want of an answer: the handle turns read-only. */
export function giveUpLock(lib: Library): void {
  controls.get(lib)?.giveUp?.();
}
/** FR-1151, package-internal: the handle had the lock and lost it. */
export function lockLost(lib: Library): boolean {
  return controls.get(lib)?.lost === true;
}

/** Package-internal: true once `close()` was called on the handle. */
export function isClosed(lib: Library): boolean {
  return controls.get(lib)?.closed ?? false;
}

/** Records the library in the app-level registry (outside the library folder). */
async function note(root: string, meta: LibraryJson, deps: Deps): Promise<void> {
  try {
    await registerLibrary({ libraryId: meta.libraryId, name: meta.name, path: root }, deps);
  } catch {
    // the registry is a convenience; never fail an open because of it
  }
}
