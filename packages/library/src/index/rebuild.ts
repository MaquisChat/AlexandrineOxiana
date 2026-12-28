/** Rebuild `library.sqlite` from the library's files, and detect when it is out of date. */
import * as fsp from "node:fs/promises";
import { join, resolve } from "node:path";
import { newId } from "@ao/core";
import type { KeyRing } from "../crypto/keys.js";
import { renameWithRetry } from "../fs/atomic.js";
import { hasNoName, openForOverwrite, overwriteThrough, sameFile } from "../fs/shred.js";
import { holdLibrary, type Library } from "../library.js";
import { ReadOnlyLibraryError, isLockedRefusal } from "../repo/errors.js";
import { maySourceFolder, readMaybe } from "../repo/io.js";
import { REVIEW_FILE, parseReviewFile, reviewRow, type ReviewItemRow } from "../repo/review.js";
import { setAsideFiles } from "../repo/joined-annotations.js";
import { projectsAsOpened, type Manifest, type ProjectsAsOpened } from "../repo/state.js";
import { computeStamps, listProjectEntries, newestChangeId, projectKey, stampStands, type Stamps } from "./changes.js";
import {
  ANNOTATIONS_UNREAD, INDEX_FILE, IndexHandle, deleteMeta, getMeta, holdsAnnotationsOf, indexLockedSource, indexProject, indexProjectEntities, indexSource, openIndexAt, setMeta, upsertReviewItem,
  type IndexDb,
} from "./db.js";
import { readIndexTexts, readSource } from "./load.js";
import { JOBS_FILE, markLegacyJobs, readJobJournal, refreshJobRows, upgradeLegacyJobs, upsertJobRow, type Hold, type JobRecord } from "../job-journal.js";
import { indexUnlockedProject } from "./sink.js";

export interface RebuildResult {
  /** A counted write overlapped this pass, or a destruction overtook it. */
  dirty: boolean;
  indexed: number;
  /** Ids of encrypted projects whose key was not available (indexed from manifest.json only). */
  lockedProjects: string[];
  errors: Array<{ folder: string; message: string }>;
  /**
   * The pass was overtaken by a destruction (FR-833, R871): its new file was destroyed, never put in place; the old
   * index stays (and `rebuildIndexIfNeeded` builds again while its mark is set). Absent otherwise.
   */
  overtaken?: true;
}

export interface RebuildOptions {
  /**
   * Test seam: runs after the new index is complete and closed, right before it replaces the old one. It is given the
   * pass's signal, which a destruction that overtakes the pass aborts (R880).
   */
  beforeRename?: (signal: AbortSignal) => void | Promise<void>;
  /** Test seam: runs after the live connection is closed, before the rename (throw to simulate a rename failure). */
  afterClose?: () => void | Promise<void>;
  /** After the swap gate settles, before unlocked projects are loaded. */
  afterSwap?: () => void | Promise<void>;
  /** Test seam: replaces the per-project in-memory reload. */
  reloadProject?: typeof indexUnlockedProject;
  /** Stops the rebuild between sources (e.g. the library is closing); the old database stays in place. */
  signal?: AbortSignal;
  /** Test seam (a crash point): runs once the new index is built, just before its mark is set to stale; given the pass's signal. */
  beforeComplete?: (signal: AbortSignal) => void | Promise<void>;
}

/**
 * Review items live in `review/pending.jsonl` (R31): rows read from those files replace the old
 * database's rows, which are copied over so that rows of locked encrypted projects (whose files
 * cannot be read) stay as they were. Jobs are never copied: they are read from each project's job
 * journal (`jobs/journal.jsonl`). The one exception is the upgrade of a database written before
 * the journal existed: its job rows of locked encrypted projects, not yet written into their
 * journals (`upgradeLegacyJobs`), are kept until the project is unlocked.
 */

const REBUILD_PREFIX = `${INDEX_FILE}.rebuild-`;
const CORRUPT_PREFIX = `${INDEX_FILE}.corrupt-`;

/**
 * The rebuild passes running in this process, by their new file (absolute path): never destroyed as leftovers (R868
 * 3). `overtaken`: a destruction of this library committed while the pass ran, so what it read may hold destroyed text
 * (R871); `swapping`: the pass has passed its check and is putting its file in place (settles when that has ended);
 * `stop`: ends THIS pass at its next check (R880); `ended`: resolves once the pass has ended, its files discarded.
 */
interface RunningPass {
  root: string;
  overtaken: boolean;
  destructions: Promise<void>[];
  swapping?: Promise<void>;
  stop: AbortController;
  ended: Promise<void>;
}
const RUNNING_REBUILDS = new Map<string, RunningPass>();

/** The reason a pass is stopped by a destruction that overtook it (R880): it then ends as `overtaken`, not as a close. */
class RebuildOvertaken extends Error {
  constructor() {
    super("the rebuild pass was overtaken by a destruction");
  }
}

/**
 * How long a destruction waits, at most, for the passes it overtook to have overwritten their files (R880). Past it
 * the destruction goes on and never fails for it; the pass still discards its files when it ends.
 */
export const REBUILD_DISCARD_WAIT_MS = 10_000;

/**
 * Test seams, honoured only when NODE_ENV is "test" (R47): `onOvertaken` is called when a destruction marks the running
 * passes; `onSwapWait` when a destruction's re-index asks whether a swap is under way; `renameFails` makes the swap's
 * rename throw (after the old index was opened for its overwrite); `onSwapSettled` is called as a swap settles, right
 * before a waiting re-index is released.
 */
export const rebuildSeams: {
  onOvertaken?: () => void;
  onSwapWait?: () => void;
  renameFails?: () => boolean;
  onSwapSettled?: () => void;
  /** Holds an overtaken pass's discard (R880: the bound of a destruction's wait). */
  beforeDiscard?: () => Promise<void>;
  /** Replaces `REBUILD_DISCARD_WAIT_MS` (FR-833 round 28: tests whose seam holds a pass while it awaits a destruction). */
  discardWaitMs?: number;
} = {};

/**
 * Called synchronously when a destruction's change has committed, before its re-index (FR-833, R871 1): every rebuild
 * pass of the library at `root` running in this process that has not yet passed its check is marked overtaken, and is
 * stopped at its next check (R880); it then destroys its new file instead of putting it in place. Returns, for each
 * such pass, a promise that resolves once it has ended (its files discarded): see `rebuildDiscardsSettled`.
 */
export function markRebuildsOvertaken(root: string, retryAllowed?: Promise<void>): Promise<void>[] {
  const r = resolve(root);
  const ended: Promise<void>[] = [];
  for (const e of RUNNING_REBUILDS.values()) {
    if (e.root !== r || e.swapping) continue;
    e.overtaken = true;
    if (retryAllowed) e.destructions.push(retryAllowed);
    if (!e.stop.signal.aborted) e.stop.abort(new RebuildOvertaken());
    ended.push(e.ended);
  }
  if (process.env.NODE_ENV === "test") rebuildSeams.onOvertaken?.();
  return ended;
}

/**
 * Resolves once every pass in `passes` (from `markRebuildsOvertaken`) has ended and discarded its files, or after
 * `REBUILD_DISCARD_WAIT_MS`, whichever comes first (R880). Returns false when the bound expires. A pass needs nothing
 * a destruction holds (the write queue, a project's maintenance hold) to reach its discard.
 */
export async function rebuildDiscardsSettled(passes: Promise<void>[], ms?: number): Promise<boolean> {
  if (passes.length === 0) return true;
  const bound = ms ?? (process.env.NODE_ENV === "test" && rebuildSeams.discardWaitMs !== undefined ? rebuildSeams.discardWaitMs : REBUILD_DISCARD_WAIT_MS);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.all(passes).then(() => true),
      new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), bound); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Resolves once no rebuild pass of the library at `root` is putting its file in place (R871 3): a destruction's
 * re-index waits for it, so it writes into whichever file is then the index, never into a closed connection.
 */
export async function rebuildSwapsSettled(root: string): Promise<void> {
  const r = resolve(root);
  if (process.env.NODE_ENV === "test") rebuildSeams.onSwapWait?.();
  for (const e of [...RUNNING_REBUILDS.values()]) if (e.root === r && e.swapping) await e.swapping;
}

/**
 * Overwrites and removes (`shredIndexFile`) the index's kept-aside copies in the library folder (FR-833, R868 3): every
 * `library.sqlite.corrupt-*` file and every `library.sqlite.rebuild-*` leftover (with its -wal/-shm/-journal) that no
 * rebuild running in this process owns. Called after every destruction: they are the app's own and can hold the
 * destroyed text. Best effort: a file that cannot be removed is left (and not reported anywhere yet), and nothing throws.
 */
export async function shredIndexCopies(root: string): Promise<void> {
  let names: string[];
  try {
    names = await fsp.readdir(root);
  } catch {
    return;
  }
  for (const f of names) {
    if (f.startsWith(REBUILD_PREFIX)) {
      if (RUNNING_REBUILDS.has(join(root, f.replace(/-(wal|shm|journal)$/, "")))) continue;
    } else if (!f.startsWith(CORRUPT_PREFIX)) continue;
    await shredIndexFile(join(root, f));
  }
}

/**
 * Overwrites and removes one index file when it is a regular file; a symbolic link is removed, never followed (R874 3).
 * A folder (or anything else) of that name is left alone, not walked. FR-833 round 28 (point 3): a file with a second
 * name (a hard link: a person's own file, or the live index) is never written: only this name is removed. The open is
 * FR-851's guarded open, and the link count is checked again on the opened handle. Never throws: a file whose
 * overwrite or removal fails is LEFT in place, never removed without its overwrite; the next destruction
 * (`shredIndexCopies`) or the next rebuild's start tries again.
 */
async function shredIndexFile(path: string): Promise<void> {
  try {
    const st = await fsp.lstat(path, { bigint: true });
    if (st.isSymbolicLink()) {
      await fsp.rm(path, { force: true });
      return;
    }
    if (!st.isFile()) return;
    if (st.nlink > 1n) {
      await fsp.unlink(path); // the name only; nothing opened
      return;
    }
    const fh = await openForOverwrite(path, st);
    let written = false;
    try {
      if ((await fh.stat({ bigint: true })).nlink === 1n) {
        await overwriteThrough(fh);
        written = true;
      }
    } finally {
      await fh.close();
    }
    if (!written) {
      await fsp.unlink(path); // a second name appeared since the lstat: the name only
      return;
    }
    // After the overwrite, the name must still be that file before it is removed (as shredPath does).
    const now = await fsp.lstat(path, { bigint: true });
    if (now.isFile() && sameFile(now, st)) await fsp.rm(path, { force: true });
  } catch {
    // absent, or left in place (see above)
  }
}

/** A rebuild pass's file with its -wal, -shm and -journal, each overwritten and removed (`shredIndexFile`; R874 1). */
async function shredIndexFiles(base: string): Promise<void> {
  for (const suffix of ["", "-wal", "-shm", "-journal"]) await shredIndexFile(base + suffix);
}

/**
 * The lasting "rebuild needed" mark (meta key, R161 a). Its value says why:
 * - "annotations": migration 0002 left an older index without annotation text;
 * - "destroyed-text": migration 0004 found an index written by older code, which can hold a destroyed text (FR-833);
 * - "missing" / "unreadable": library.sqlite was missing or could not be opened, and a new, empty
 *   one was started; until a rebuild completes it holds only what was written since (half-built);
 * - "stale" / "forced": a rebuild was started on an index that did not match the files, or was asked for;
 * - "rebuilding": only in a new index while it is being built.
 * Only a completed rebuild clears it; while it is set the index counts as stale.
 */
const NEEDS_REBUILD = "needsRebuild";

/** Marks that mean the index holds only part of the library (it was missing or unreadable): never shown as its content. */
const PARTIAL_MARKS = new Set(["missing", "unreadable", "rebuilding"]);

/** True when the index holds only part of the library: it was started empty and no rebuild has completed since (C1). */
export function indexIsPartial(db: IndexDb): boolean {
  const mark = getMeta(db, NEEDS_REBUILD);
  return mark !== undefined && PARTIAL_MARKS.has(mark);
}

/**
 * Opens an index file for an overwrite through the handle once something else has unlinked it (R874): the live index
 * before the swap's rename replaces it, a pass's -wal/-shm before SQLite's close of its connection removes them, or
 * the live index's -wal before `openIndexChecked` opens the index (FR-866).
 * Undefined when it is absent or not a regular file, when it has a second name (FR-833 round 28: a hard link a person
 * made is never zeroed), on Windows (a rename over, or a removal of, an open file fails there, so that step is as
 * before), or when the open fails (never an error of the rebuild; not logged: the library has no log, and no sentence
 * is shown).
 */
async function openToOverwrite(path: string): Promise<fsp.FileHandle | undefined> {
  if (process.platform === "win32") return undefined;
  let fh: fsp.FileHandle | undefined;
  try {
    const st = await fsp.lstat(path, { bigint: true });
    if (!st.isFile()) return undefined;
    fh = await openForOverwrite(path, st);
    if ((await fh.stat({ bigint: true })).nlink === 1n) return fh;
  } catch {
    // refused below
  }
  await fh?.close().catch(() => undefined);
  return undefined;
}

/**
 * Overwrites (zeros, fsync) an index file through its open handle, then closes it. FR-833 round 28: only a file that no
 * name reaches any more is written (else it is closed with nothing written). Never throws.
 */
async function overwriteAndClose(fh: fsp.FileHandle): Promise<void> {
  try {
    if (await hasNoName(fh)) await overwriteThrough(fh);
  } catch {
    // left as it is (unlinked already): best effort, like the shredding of kept-aside copies
  } finally {
    await fh.close().catch(() => undefined);
  }
}

/**
 * A rebuild pass's final step (FR-833 round 28): its log is opened through the guarded open, the switch of its journal
 * mode to DELETE lets SQLite checkpoint completely and unlink the log, and the held file is then zeroed (only when no
 * name reaches it). A refused switch fails the pass with the internal checkpoint error (the pass is discarded, as a
 * failed checkpoint was). Every handle it opened is closed.
 */
async function emptyPassLog(db: IndexDb, base: string): Promise<void> {
  let side = await openToOverwrite(`${base}-wal`);
  try {
    try {
      db.pragma("main.journal_mode = DELETE"); // one self-contained file
    } catch {
      // refused: read back below
    }
    let mode = "";
    try {
      mode = String(db.pragma("main.journal_mode", { simple: true }));
    } catch {
      mode = "";
    }
    if (mode !== "delete") throw new Error("index checkpoint failed: the database is busy");
    if (side) {
      const held = side;
      side = undefined;
      await overwriteAndClose(held);
    }
  } finally {
    await side?.close().catch(() => undefined);
  }
}

/**
 * Builds a fresh index in `library.sqlite.rebuild-<id>`, then closes the handle's live connection,
 * removes its WAL/SHM, atomically renames the new file over `library.sqlite`, reopens and swaps the
 * handle's connection, and reloads unlocked encrypted projects into memory. The old database stays
 * usable until the rename; a failure or crash before it leaves it untouched (a failed checkpoint
 * aborts the rebuild). A read-only library cannot rebuild.
 */
export async function rebuildIndex(
  handle: IndexHandle,
  keyRing: KeyRing,
  library: Pick<Library, "mode" | "readOnlyReason">,
  onProgress?: (done: number, total: number) => void,
  opts: RebuildOptions = {},
): Promise<RebuildResult> {
  return runRebuild(handle, keyRing, library, onProgress, opts, []);
}

async function runRebuild(
  handle: IndexHandle,
  keyRing: KeyRing,
  library: Pick<Library, "mode" | "readOnlyReason">,
  onProgress: ((done: number, total: number) => void) | undefined,
  opts: RebuildOptions,
  destructions: Promise<void>[],
): Promise<RebuildResult> {
  if (library.mode !== "read-write") throw new ReadOnlyLibraryError(library.readOnlyReason);
  // An encrypted project locked while the new index is built (its key wiped mid-read) is never left with part of
  // its rows (R404): the half-built index is dropped (the old one is untouched) and the build starts again, that
  // project now indexed as a locked project is (manifest-level rows). Retries are bounded; then the refusal stands.
  for (let attempt = 0; ; attempt++) {
    try {
      const result = await rebuildOnce(handle, keyRing, onProgress, opts, projectsAsOpened(library), destructions, () => holdLibrary(library));
      // The pass outcome is available to the caller without changing the serialized rebuild report.
      Object.defineProperty(result, "dirty", { enumerable: false });
      return result;
    } catch (err) {
      if (!isLockedRefusal(err) || attempt >= 3) throw err;
    }
  }
}

async function rebuildOnce(
  handle: IndexHandle,
  keyRing: KeyRing,
  onProgress: ((done: number, total: number) => void) | undefined,
  opts: RebuildOptions,
  opened: ProjectsAsOpened | undefined,
  destructions: Promise<void>[],
  hold: Hold,
): Promise<RebuildResult> {
  const root = handle.root;
  const start = handle.writesBegun;
  const alreadyWriting = handle.writesActive;
  // Leftovers of an earlier crashed rebuild (the library lock makes us the only writer): overwritten, then removed
  // (R874 1), since one can hold a text destroyed since.
  const leftovers = new Set<string>();
  for (const f of await fsp.readdir(root)) if (f.startsWith(REBUILD_PREFIX)) leftovers.add(f.replace(/-(wal|shm|journal)$/, ""));
  // A pass running in this process owns its files (as in `shredIndexCopies`): not a leftover (R880 2).
  for (const f of leftovers) if (!RUNNING_REBUILDS.has(join(root, f))) await shredIndexFiles(join(root, f));

  const dest = join(root, INDEX_FILE);
  const tmp = join(root, `${REBUILD_PREFIX}${newId()}`);
  let nextDb: IndexDb | undefined;
  /** Ends the swap (R871): a destruction's re-index waiting on it then writes into the index in place. */
  let swapped: (() => void) | undefined;
  const settle = () => {
    if (!swapped) return; // no swap was claimed
    handle.releaseSwap(running.swapping!);
    swapped();
    swapped = undefined;
    if (process.env.NODE_ENV === "test") rebuildSeams.onSwapSettled?.();
  };
  /** The index being replaced, open for its overwrite once the rename has put the new file in its place (R874 2). */
  let oldFh: fsp.FileHandle | undefined;
  /** This pass closed the live connection: a job row due meanwhile was skipped, or went into the file replaced. */
  let closedByPass = false;
  let ended!: () => void;
  const running: RunningPass = { root: resolve(root), overtaken: false, destructions, stop: new AbortController(), ended: new Promise<void>((r) => (ended = r)) };
  // R880: the pass stops at its next check when the library closes (`opts.signal`) or a destruction overtakes it.
  const signal = opts.signal ? AbortSignal.any([opts.signal, running.stop.signal]) : running.stop.signal;
  RUNNING_REBUILDS.set(tmp, running); // its own file: a destruction meanwhile leaves it alone (R868 3), or overtakes it (R871)
  const writes = handle.watchWrites();
  try {
    const old = handle.isOpen ? handle.db : undefined;
    // Job rows from before the journal are written into the journals first (R31 upgrade).
    const legacy = old ? await upgradeLegacyJobs(old, root, keyRing, hold) : undefined;
    const carried = readCarried(old);
    nextDb = openIndexAt(tmp);
    // Keep the replacement marked through the rename. Only a clean pass clears the live mark.
    setMeta(nextDb, NEEDS_REBUILD, "rebuilding");
    const result = await populate(nextDb, root, keyRing, carried, onProgress, signal, opened);
    if (legacy) {
      result.errors.push(...legacy.errors);
      if (legacy.waiting.length) {
        for (const r of legacy.waiting) {
          nextDb.prepare("INSERT OR REPLACE INTO jobs (id, project_id, kind, status, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(
            r.id, r.project_id, r.kind, r.status, r.payload_json, r.created_at,
          );
        }
        markLegacyJobs(nextDb);
      }
    }
    signal.throwIfAborted();
    await opts.beforeComplete?.(signal);
    signal.throwIfAborted();
    setMeta(nextDb, NEEDS_REBUILD, "stale");
    await emptyPassLog(nextDb, tmp);
    nextDb.close();
    nextDb = undefined;
    await opts.beforeRename?.(signal);
    signal.throwIfAborted();
    // A loader admitted during the wait also keeps the old connection until it finishes.
    for (let pending = handle.waitForLoaders(); pending; pending = handle.waitForLoaders()) {
      await waitUntilSettled(pending, signal);
      signal.throwIfAborted();
    }
    // R871: the check and the claim of the swap are one synchronous step. A destruction that committed before it has
    // marked this pass (at its commit, before its re-index): the file is destroyed, never put in place, and the old
    // index — which that destruction's re-index and checkpoint clear — stays. One that commits after it finds the pass
    // swapping, and its re-index waits for the swap to end (`rebuildSwapsSettled`), then writes into the new file.
    if (running.overtaken) {
      if (process.env.NODE_ENV === "test") await rebuildSeams.beforeDiscard?.();
      await shredIndexFiles(tmp);
      return { ...result, dirty: true, overtaken: true };
    }
    running.swapping = new Promise<void>((r) => (swapped = r));
    handle.claimSwap(running.swapping);
    // FR-833 round 28: the live log emptied and zeroed (`IndexHandle.scrubLog`); busy aborts with the old DB intact.
    if (handle.isOpen && handle.scrubLog() === "busy") throw new Error("index checkpoint failed: the database is busy");
    handle.close();
    closedByPass = true;
    await opts.afterClose?.();
    signal.throwIfAborted();
    await fsp.rm(`${dest}-wal`, { force: true });
    await fsp.rm(`${dest}-shm`, { force: true });
    // R874 2: the index being replaced can hold a destroyed text (a staleness rebuild after a crash, the one-time
    // repair): it is opened BEFORE the rename (which stays atomic: the old index is intact if it fails), and its whole
    // length is overwritten through that handle once the rename has unlinked it, before the swap settles. On Windows
    // the handle is not held (see openToOverwrite).
    oldFh = await openToOverwrite(dest);
    if (process.env.NODE_ENV === "test" && rebuildSeams.renameFails?.()) throw new Error("simulated rename failure");
    signal.throwIfAborted();
    await renameWithRetry(tmp, dest);
    const replaced = oldFh;
    oldFh = undefined;
    try {
      writes.swapped(); // also when the reopen fails and the error path opens it
      handle.reopen();
      result.dirty = alreadyWriting || start !== handle.writesBegun || handle.writesActive;
      if (!result.dirty) deleteMeta(handle.db, NEEDS_REBUILD);
    } finally {
      if (replaced) await overwriteAndClose(replaced);
    }
    // FR-973: announced before the swap ends, so that an import never takes an encrypted project's rows for complete
    // between the swap and their load.
    const loaded = handle.announceLoad();
    try {
      settle();
      await opts.afterSwap?.();
      result.errors.push(...(await reloadUnlocked(handle, root, keyRing, hold, opts.reloadProject)));
    } finally {
      loaded();
    }
    // FR-896: after the announcement has ended, so that an import waiting for an encrypted project's load does not wait
    // for the journals of the plain ones too.
    await refreshPlainJobRows(handle, root, opened, opts.signal);
    // A project locked during the reload holds manifest-level rows only, as a locked project does: reported as one.
    for (const e of await listProjectEntries(root).catch(() => [])) {
      const d = e.data;
      if (d?.project.encryption.enabled && projectKey(d, keyRing) === undefined && !result.lockedProjects.includes(d.project.id)) result.lockedProjects.push(d.project.id);
    }
    return result;
  } catch (err) {
    // R874 1: closing the pass's connection lets SQLite remove its -wal and -shm itself (unlinked, not overwritten):
    // they are held open across the close and overwritten through the handles.
    const sides: fsp.FileHandle[] = [];
    if (nextDb?.open) for (const s of ["-wal", "-shm"]) { const fh = await openToOverwrite(tmp + s); if (fh) sides.push(fh); }
    try {
      nextDb?.close();
    } catch {
      // already closed
    }
    for (const fh of sides) await overwriteAndClose(fh);
    // R880: stopped because a destruction overtook it, and the library is not closing: it ends as `overtaken`
    // (`rebuildIndexIfNeeded` then builds again). A close wins over it: the rebuild rejects as before.
    const stoppedByDestruction = err instanceof RebuildOvertaken && err === running.stop.signal.reason && !opts.signal?.aborted;
    if (stoppedByDestruction && process.env.NODE_ENV === "test") await rebuildSeams.beforeDiscard?.();
    // Whether or not the pass was overtaken: no order of an abort and a destruction leaves its bytes (R874 1).
    await shredIndexFiles(tmp);
    // A swap that failed before or at its rename: the old index is still in place, so it is not overwritten.
    await oldFh?.close().catch(() => undefined);
    oldFh = undefined;
    if (!handle.isOpen) {
      try {
        handle.reopen(); // whichever database is at library.sqlite is intact
      } catch {
        // the original error is the useful one
      }
      if (handle.isOpen) {
        // the new connection has no in-memory content; errors ride along on the thrown error
        const reloadErrors = await reloadUnlocked(handle, root, keyRing, hold, opts.reloadProject);
        if (err !== null && typeof err === "object") (err as { reloadErrors?: unknown }).reloadErrors = reloadErrors;
      }
    }
    // Only after this pass's own close: a pass stopped before it leaves the live rows alone.
    if (closedByPass && handle.isOpen) await refreshPlainJobRows(handle, root, opened, opts.signal);
    if (stoppedByDestruction) return { dirty: true, indexed: 0, lockedProjects: [], errors: [], overtaken: true };
    // A close while (or after) a destruction stopped the pass: the close's own reason, as before.
    if (err instanceof RebuildOvertaken && opts.signal?.aborted) throw opts.signal.reason;
    throw err;
  } finally {
    RUNNING_REBUILDS.delete(tmp);
    writes.ended();
    // A failed swap: the catch above has reopened whichever index is in place; a waiting re-index may now write.
    settle();
    ended(); // the pass's files are discarded (or in place): a destruction waiting on it may go on (R880)
  }
}

/**
 * Loads every unlocked encrypted project into the handle's in-memory schema. A failure in one
 * project is collected (never thrown) so the others are still loaded.
 */
async function reloadUnlocked(
  handle: IndexHandle,
  root: string,
  keyRing: KeyRing,
  hold: Hold,
  reload: typeof indexUnlockedProject = indexUnlockedProject,
): Promise<Array<{ folder: string; message: string }>> {
  const errors: Array<{ folder: string; message: string }> = [];
  let entries: Awaited<ReturnType<typeof listProjectEntries>> = [];
  try {
    entries = await listProjectEntries(root);
  } catch (err) {
    return [{ folder: "Projects", message: err instanceof Error ? err.message : String(err) }];
  }
  for (const e of entries) {
    const d = e.data;
    if (!d || !d.project.encryption.enabled || !projectKey(d, keyRing)) continue;
    try {
      errors.push(...(await reload(handle.db, root, keyRing, d.project.id, hold)).errors);
    } catch (err) {
      errors.push({ folder: e.rel, message: err instanceof Error ? err.message : String(err) });
    }
  }
  return errors;
}

/**
 * FR-896: a job step's row written into the file just replaced, or skipped while the index was closed, is not in the
 * file now in place. Each plain project's rows are made to match its journal again, in the journal's turn (so no newer
 * row is overwritten by an older read). Unlocked encrypted projects are done by `reloadUnlocked`; locked ones have no
 * readable journal. The rows are a cache: a read or SQLite failure of one project is not reported (the walk reported
 * an unreadable journal already) and is put right by the next resumption or pass.
 */
async function refreshPlainJobRows(
  handle: IndexHandle,
  root: string,
  opened: ProjectsAsOpened | undefined,
  signal: AbortSignal | undefined,
): Promise<void> {
  let entries: Awaited<ReturnType<typeof listProjectEntries>>;
  try {
    entries = await listProjectEntries(root);
  } catch {
    return;
  }
  for (const e of entries) {
    if (signal?.aborted || !handle.isOpen) return; // the library is closing
    if (opened?.leftOut(e.rel)) continue; // as the walk (FR-803)
    const d = e.data ?? opened?.held(e.rel);
    if (!d || d.project.encryption.enabled) continue;
    await refreshJobRows(() => (handle.isOpen ? handle.db : undefined), root, e.rel, d.project.id, null).catch(() => undefined);
  }
}

function readCarried(old: IndexDb | undefined): Record<string, Array<Record<string, unknown>>> {
  try {
    return { review_items: old ? (old.prepare("SELECT * FROM review_items").all() as Array<Record<string, unknown>>) : [] };
  } catch {
    return { review_items: [] }; // unreadable old database: nothing to carry
  }
}

async function populate(
  db: IndexDb,
  root: string,
  keyRing: KeyRing,
  carried: Record<string, Array<Record<string, unknown>>>,
  onProgress?: (done: number, total: number) => void,
  signal?: AbortSignal,
  /** FR-803 (R798 1): what the library's opening said of its project folders. */
  opened?: ProjectsAsOpened,
): Promise<RebuildResult> {
  const result: RebuildResult = { dirty: false, indexed: 0, lockedProjects: [], errors: [] };
  // Stamps first: a change made while we walk then shows up as stale rather than being missed.
  const stamps: Stamps = await computeStamps(root, keyRing);

  const jobs: Array<() => Promise<void>> = [];
  /** FR-1108 (4): the encrypted projects walked with their key, each checked against its manifest once the rows are written. */
  const walkedWithKey: Array<{ id: string; rel: string }> = [];
  const reviewRows: ReviewItemRow[] = [];
  const jobRecords: JobRecord[] = [];
  for (const e of await listProjectEntries(root)) {
    // FR-803 (R798 1): a folder the opening left out (its record damaged) is said by the opening, not here: indexed as if
    // it were not there, even once repaired, until the library is opened again.
    if (opened?.leftOut(e.rel)) continue;
    if (!e.data) result.errors.push({ folder: e.rel, message: e.error ?? "unreadable project" });
    // Any other folder whose record cannot be read is reported, as before; a project the repository still holds there
    // (its record damaged while the library is open) keeps its rows, indexed from its record as loaded.
    const data = e.data ?? opened?.held(e.rel);
    if (!data) continue;
    const project = { ...data.project, folder: e.rel };
    const k = projectKey(data, keyRing);
    indexProject(db, project, k === undefined);
    if (k === undefined) {
      result.lockedProjects.push(project.id);
      const raw = await readMaybe(join(root, e.rel, "manifest.json")).catch(() => null);
      let manifest: Manifest = { formatVersion: 1, sources: [] };
      if (raw) {
        try {
          manifest = JSON.parse(raw.toString("utf8")) as Manifest;
        } catch (err) {
          result.errors.push({ folder: `${e.rel}/manifest.json`, message: (err as Error).message });
        }
      }
      for (const m of manifest.sources ?? []) {
        jobs.push(async () => {
          indexLockedSource(db, { id: m.id, projectId: project.id, type: m.type, folder: m.folder, ...(m.issuedYear ? { issuedYear: m.issuedYear } : {}) });
          result.indexed++; // in the index, minus its text
        });
      }
      continue;
    }
    // The review queue's file record (R31) is read for every project whose key is available.
    try {
      const raw = await readMaybe(join(root, e.rel, ...REVIEW_FILE.split("/")));
      if (raw) {
        const { entries, skipped } = parseReviewFile(raw.toString("utf8"), project.id, k ? k.key : null);
        for (const r of entries) reviewRows.push(reviewRow(r, k !== null));
        if (skipped) result.errors.push({ folder: `${e.rel}/${REVIEW_FILE}`, message: `${skipped} unreadable line(s) skipped` });
      }
    } catch (err) {
      if (isLockedRefusal(err)) throw err; // locked meanwhile: the build starts again (see rebuildIndex)
      result.errors.push({ folder: `${e.rel}/${REVIEW_FILE}`, message: err instanceof Error ? err.message : String(err) });
    }
    // So is its job journal (R31): the jobs table is filled from it alone.
    try {
      const journal = await readJobJournal(root, e.rel, project.id, k);
      jobRecords.push(...journal.records.values());
      if (journal.unreadable.length) result.errors.push({ folder: `${e.rel}/${JOBS_FILE}`, message: `${journal.unreadable.length} unreadable line(s) skipped` });
    } catch (err) {
      if (isLockedRefusal(err)) throw err;
      result.errors.push({ folder: `${e.rel}/${JOBS_FILE}`, message: err instanceof Error ? err.message : String(err) });
    }
    // Plain projects are indexed fully here. An unlocked encrypted project gets manifest-level rows
    // only; its content is loaded into memory after the new file is in place (R30).
    const prot = k !== null;
    if (prot) walkedWithKey.push({ id: project.id, rel: e.rel });
    if (!prot) indexProjectEntities(db, data, false);
    let names: string[] = [];
    try {
      names = await fsp.readdir(join(root, e.rel, "Sources"));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
    for (const name of names.sort()) {
      if (!maySourceFolder(name)) continue; // the app's own staging folder (FR-792: the repo's rule)
      const folder = `${e.rel}/Sources/${name}`;
      jobs.push(async () => {
        try {
          // An encrypted project's annotations are loaded with its content, into memory, after the swap.
          const sf = await readSource(join(root, folder), k, { annotations: !prot });
          if (!sf) return; // not a source folder
          if (prot) indexSource(db, sf, undefined, { protected: true, withTemp: false });
          else {
            const texts = await readIndexTexts(root, sf, null, { project: e.rel, projectId: project.id, folder, signal });
            indexSource(db, sf, texts.extracted, { commentText: texts.comments });
          }
          result.indexed++;
        } catch (err) {
          if (isLockedRefusal(err)) throw err;
          result.errors.push({ folder, message: err instanceof Error ? err.message : String(err) });
        }
      });
    }
  }

  const total = jobs.length;
  onProgress?.(0, total);
  let done = 0;
  for (const job of jobs) {
    signal?.throwIfAborted();
    await job();
    onProgress?.(++done, total);
  }
  for (const [table, rows] of Object.entries(carried)) {
    for (const r of rows) {
      const cols = Object.keys(r);
      db.prepare(`INSERT OR REPLACE INTO ${table} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`).run(...cols.map((c) => r[c]));
    }
  }
  // The files win over carried rows: they are the record (rows of locked projects stay as carried).
  for (const r of reviewRows) upsertReviewItem(db, r);
  for (const r of jobRecords) upsertJobRow(db, r);
  setMeta(db, "projectStamps", JSON.stringify(stamps));
  setMeta(db, "lastChangeId", newestChangeId(stamps) ?? "");
  const apart: string[] = [];
  for (const p of walkedWithKey) if (!(await rowsAreTheManifests(db, root, p.rel, p.id))) apart.push(p.id);
  if (apart.length) setMeta(db, ROWS_APART, JSON.stringify(apart));
  return result;
}

/**
 * In meta (FR-1108 (4)): the ids of the encrypted projects that this index's rebuild walked with their key and whose
 * rows it could not write as their manifest names them (a source folder that has not arrived or cannot be read, an
 * entry the manifest lacks). The stamp kept of such a project holds the manifest's time like any other, and it is the
 * very stamp read while the project stays unlocked; but it does not stand for the project locked (`sameStamps`), so the
 * next opening with the project locked rebuilds and writes the rows from the manifest. Only a rebuild writes or drops it
 * (each builds a new file): a later change or unlock moves the stamp and leaves the mark.
 */
const ROWS_APART = "rowsApartFromManifest";

function rowsApart(db: IndexDb): Set<string> {
  try {
    const raw = getMeta(db, ROWS_APART);
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set(); // not ours to read: as no mark (the stamps decide)
  }
}

/**
 * FR-1108 (4): whether the rows on disk of an encrypted project, as a walk of its source folders with the key wrote
 * them, are the rows a rebuild with the project locked writes from `manifest.json` (id, type, year and folder of every
 * source, and no other source). A manifest that is missing or cannot be read answers no.
 */
async function rowsAreTheManifests(db: IndexDb, root: string, rel: string, projectId: string): Promise<boolean> {
  let named: string[];
  try {
    const raw = await readMaybe(join(root, rel, "manifest.json"));
    if (!raw) return false;
    const manifest = JSON.parse(raw.toString("utf8")) as Manifest;
    named = (manifest.sources ?? []).map((m) => JSON.stringify([m.id, m.type, m.issuedYear ?? null, m.folder]));
  } catch {
    return false;
  }
  const rows = (db.prepare("SELECT id, type, issued_year, folder FROM main.sources WHERE project_id = ?").all(projectId) as Array<{ id: string; type: string; issued_year: string | null; folder: string }>)
    .map((r) => JSON.stringify([r.id, r.type, r.issued_year || null, r.folder]));
  return JSON.stringify(named.sort()) === JSON.stringify(rows.sort());
}

/**
 * True when the index no longer matches the files: its recorded change state differs from the
 * library's. Per project, readable change logs (unencrypted, or key in the ring — sealed lines are
 * opened) are compared by newest change id and count of lines (FR-916), an encrypted one's also by
 * manifest mtime; locked projects by manifest mtime alone, also against the stamp kept while the
 * project was unlocked (FR-1108 (4), `stampStands`). Always true while a migration's "rebuild needed" mark is set (R161 a): only a
 * completed rebuild clears it. True too when annotations that could not be read when their source was
 * indexed can be read now and hold other words than the index (FR-1005): a file that comes back alone changes no change log.
 */
export async function isIndexStale(
  root: string,
  db: IndexDb,
  keyRing: KeyRing,
  /** Every kept stamp must be the very one read now (a rebuild's check of its own pass, `rebuildIndexIfNeeded`). */
  strict = false,
): Promise<boolean> {
  if (getMeta(db, NEEDS_REBUILD) !== undefined) return true;
  const recorded = getMeta(db, "projectStamps");
  if (recorded === undefined) return true;
  const current = await computeStamps(root, keyRing);
  return !sameStamps(JSON.parse(recorded) as Stamps, current, strict, rowsApart(db)) || (await unreadAnnotationsAreBack(root, db));
}

/** In meta: the sources with a set-aside annotations file are marked in this index (FR-1005). */
const SET_ASIDE_MARKED = "setAsideAnnotationsMarked";

/** Whether annotations the index marks as not read can be read now, with words it does not hold (plain projects: an encrypted one's are read at every unlock). */
async function unreadAnnotationsAreBack(root: string, db: IndexDb): Promise<boolean> {
  if (getMeta(db, SET_ASIDE_MARKED) === undefined) {
    // An index an earlier version made marks none: once, every source with a set-aside annotations file is marked.
    const mark = db.prepare("UPDATE main.sources SET annotations_partial = annotations_partial | ? WHERE id = ?");
    for (const { id, folder } of db.prepare("SELECT id, folder FROM main.sources").all() as Array<{ id: string; folder: string }>) {
      if ((await setAsideFiles(join(root, folder))).length) mark.run(ANNOTATIONS_UNREAD, id);
    }
    setMeta(db, SET_ASIDE_MARKED, "1");
  }
  const rows = db.prepare("SELECT id, folder FROM main.sources WHERE annotations_partial & ?").all(ANNOTATIONS_UNREAD) as Array<{ id: string; folder: string }>;
  for (const { id, folder } of rows) {
    const sf = await readSource(join(root, folder), null).catch(() => null);
    if (sf?.source.id === id && sf.annotations.length && !holdsAnnotationsOf(db, sf)) return true;
  }
  return false;
}

/**
 * The same projects, and each kept stamp stands for the one read now (`stampStands`; FR-1108 (4)). Only as the very same
 * stamp for a project in `apart` (`ROWS_APART`): its rows were not its manifest's when the rebuild stamped it.
 */
function sameStamps(recorded: Stamps, current: Stamps, strict: boolean, apart: Set<string>): boolean {
  const ka = Object.keys(recorded).sort();
  const kb = Object.keys(current).sort();
  if (ka.length !== kb.length || ka.some((k, i) => k !== kb[i])) return false;
  return ka.every((k) => (strict || apart.has(k) ? JSON.stringify(recorded[k]) === JSON.stringify(current[k]) : stampStands(recorded[k], current[k])));
}

/**
 * Why a library's index must be rebuilt as soon as it is opened: library.sqlite was missing or
 * unreadable (a new one was started), or it carries the "rebuild needed" mark (an earlier rebuild did
 * not complete, or a migration left content out).
 */
export type IndexRebuildNeed = "missing" | "unreadable" | "marked";

export interface CheckedIndex {
  handle: IndexHandle;
  /** Rebuild at once, whatever the staleness check would say; undefined when only that check decides. */
  needsRebuild: IndexRebuildNeed | undefined;
  /** The index holds only part of the library (see indexIsPartial): its list is not the library's content. */
  partial: boolean;
  /** Plain-language notes (never a path). */
  warnings: string[];
}

/**
 * Opens a read-write library's index for use (spec 4.3, 9: the files are the record, the index is
 * rebuildable). A missing library.sqlite is started empty, and an unreadable one is kept aside as
 * `library.sqlite.corrupt-<time>` and started again; either way the new one is marked at once
 * ("missing" / "unreadable"), so that what is written into it before a rebuild completes is never
 * taken for the library's content, even after a crash (C1). Staleness is checked separately
 * (`rebuildIndexIfNeeded`), since it reads every project's change log.
 *
 * FR-866: a log found beside the index is held (`openToOverwrite`: the -wal only, never the database or its -shm)
 * before the index is opened, and zeroed through that handle once no name reaches it: SQLite unlinks it when the
 * failed open is closed, deletes it at the open beside an empty database, or leaves its name, which the set-aside
 * then removes. A log that keeps its name (an ordinary open) is closed with nothing written.
 */
export async function openIndexChecked(
  root: string,
  now: () => Date = () => new Date(),
  /** `newLibrary`: the library was just created, so its new, empty index is its whole content (not marked). */
  opts: { newLibrary?: boolean } = {},
): Promise<CheckedIndex> {
  const dbPath = join(root, INDEX_FILE);
  const warnings: string[] = [];
  let started: "missing" | "unreadable" | undefined;
  try {
    await fsp.access(dbPath);
  } catch {
    started = "missing";
    // A WAL without its database is no use to the new one (FR-833 round 28, Q4: overwritten before its name goes).
    for (const s of ["-wal", "-shm"]) await shredIndexFile(dbPath + s);
  }
  let handle: IndexHandle | undefined;
  let heldLog = await openToOverwrite(`${dbPath}-wal`);
  /** Zeroes the held log when no name reaches it any more, and closes it; once, and never an error. */
  const letLogGo = async (): Promise<void> => {
    const fh = heldLog;
    heldLog = undefined;
    if (fh) await overwriteAndClose(fh);
  };
  try {
    try {
      handle = new IndexHandle(root);
      // A file that is not a database can open lazily; read from it to be sure.
      handle.db.prepare("SELECT COUNT(*) FROM meta").get();
    } catch {
      try {
        handle?.close();
      } catch {
        // not open
      }
      const stamp = now().toISOString().replace(/[-:.]/g, "");
      await renameWithRetry(dbPath, `${dbPath}.corrupt-${stamp}`);
      for (const s of ["-wal", "-shm"]) await fsp.rm(dbPath + s, { force: true });
      warnings.push("library.sqlite could not be opened; it was kept as library.sqlite.corrupt-<time> and rebuilt");
      await letLogGo(); // before the new index is opened: a failing second open still leaves zeros
      handle = new IndexHandle(root);
      started = "unreadable";
    }
  } finally {
    await letLogGo();
  }
  if (started === "unreadable" || (started === "missing" && !opts.newLibrary)) setMeta(handle.db, NEEDS_REBUILD, started);
  if (started === "missing" && opts.newLibrary) started = undefined;
  const needsRebuild: IndexRebuildNeed | undefined = started ?? (getMeta(handle.db, NEEDS_REBUILD) !== undefined ? "marked" : undefined);
  return { handle, needsRebuild, partial: indexIsPartial(handle.db), warnings };
}

export interface RebuildIfNeededOptions {
  /** Rebuild whatever the index says (it was missing, unreadable or marked, or the researcher asked). */
  force?: boolean;
  onProgress?: (done: number, total: number) => void;
  /**
   * Called once the decision is made: `stale` false (current, nothing done) or true (a rebuild
   * follows, and the index has been marked). Until then an index sink should hold its stamps (M6).
   */
  onChecked?: (stale: boolean) => void;
  /** Called once, when a rebuild is about to start (not when the index is current). */
  onStart?: () => void;
  signal?: AbortSignal;
  /** Test seams of each pass. */
  rebuild?: Omit<RebuildOptions, "signal">;
}

async function waitUntilSettled(finished: Promise<unknown>, signal?: AbortSignal): Promise<void> {
  if (!signal) { await finished; return; }
  signal.throwIfAborted();
  let abort!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    await Promise.race([finished, stopped]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

/** Passes a rebuild may take when the library keeps changing under it. */
const MAX_PASSES = 3;

/**
 * FR-1067: whether the index has no row for a source whose record this opening read. In a folder that a sync program
 * fills, a project's change log can be here before the folders of its sources: an index built then is stamped with the
 * log's last line and counts as current for good, although those sources were not there to be read.
 *
 * A source that the rebuild could not index either is no reason, or it would be one at every opening: each missing one
 * is read here as the rebuild reads it (so a complete index costs no read at all). That leaves out a record that is
 * damaged and a folder without a record. Never asked for: a project the opening left out (its record damaged), a
 * locked encrypted project (its rows are what its manifest holds, and the manifest's time is its stamp, or is in the
 * stamp kept while it was unlocked, FR-1108 (4)) and an unlocked one (each unlock
 * reads all of its folders, `indexUnlockedProject`).
 */
async function lacksSourceRead(handle: IndexHandle, opened: ProjectsAsOpened | undefined): Promise<boolean> {
  const read = opened?.sourcesRead() ?? [];
  if (!read.length) return false;
  const rows = new Set((handle.db.prepare("SELECT id FROM main.sources").all() as Array<{ id: string }>).map((r) => r.id));
  for (const s of read) {
    if (rows.has(s.id)) continue;
    const sf = await readSource(join(handle.root, s.folder), null, { annotations: false }).catch(() => null);
    if (sf?.source.id === s.id) return true;
  }
  return false;
}

/**
 * Rebuilds the index when `force` is set, when it no longer matches the files (`isIndexStale`; a check
 * that fails counts as stale) or when it lacks a source the opening read (`lacksSourceRead`). Before the
 * first pass the live index is marked ("stale" or "forced", unless it already carries a mark, which is
 * kept): a rebuild that does not complete (a close, a move, a failure, a crash) leaves the mark, so the
 * next open rebuilds again, and writes made meanwhile cannot make the index look current (C1). A change
 * written while a pass walked the files makes it stale again, so it is checked after each pass and
 * rebuilt again (at most three passes). Returns the last pass's result, or undefined when the index was
 * current. A read-only library cannot rebuild (ReadOnlyLibraryError). Locked encrypted projects are
 * indexed from their manifests only; unlocking one completes it (R30).
 */
export async function rebuildIndexIfNeeded(
  handle: IndexHandle,
  keyRing: KeyRing,
  library: Pick<Library, "mode" | "readOnlyReason">,
  opts: RebuildIfNeededOptions = {},
): Promise<RebuildResult | undefined> {
  if (library.mode !== "read-write") throw new ReadOnlyLibraryError(library.readOnlyReason);
  const stale = async (strict = false) => isIndexStale(handle.root, handle.db, keyRing, strict).catch(() => true);
  const mark = (why: string) => {
    if (getMeta(handle.db, NEEDS_REBUILD) === undefined) setMeta(handle.db, NEEDS_REBUILD, why);
  };
  if (!opts.force && !(await stale()) && !(await lacksSourceRead(handle, projectsAsOpened(library)).catch(() => false))) {
    opts.onChecked?.(false);
    return undefined;
  }
  mark(opts.force ? "forced" : "stale");
  opts.onChecked?.(true);
  opts.onStart?.();
  let result: RebuildResult | undefined;
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    opts.signal?.throwIfAborted();
    if (pass > 0) mark("stale"); // changed during the last pass: marked again until this one completes
    const destructions: Promise<void>[] = [];
    const rebuildOptions = { ...opts.rebuild, ...(opts.signal ? { signal: opts.signal } : {}) };
    result = await runRebuild(handle, keyRing, library, opts.onProgress, rebuildOptions, destructions);
    // The pass has signalled its discard. Only the destructions it released can delay its retry.
    if (result.overtaken && pass + 1 < MAX_PASSES && destructions.length) await waitUntilSettled(Promise.all(destructions), opts.signal);
    // FR-1108 (4): strictly here. A project locked while the pass ran makes another pass, as it always did: the pass
    // read that project with a key that went away under it.
    if (!(await stale(true))) break;
    if (pass + 1 === MAX_PASSES) mark("stale");
  }
  return result;
}
