/** Rebuild `library.sqlite` from the library's files, and detect when it is out of date. */
import * as fsp from "node:fs/promises";
import { join, resolve } from "node:path";
import { newId } from "@ao/core";
import type { KeyRing } from "../crypto/keys.js";
import { renameWithRetry } from "../fs/atomic.js";
import { hasNoName, openForOverwrite, overwriteThrough, sameFile } from "../fs/shred.js";
import type { Library } from "../library.js";
import { ReadOnlyLibraryError, isLockedRefusal } from "../repo/errors.js";
import { maySourceFolder, readMaybe } from "../repo/io.js";
import { REVIEW_FILE, parseReviewFile, reviewRow, type ReviewItemRow } from "../repo/review.js";
import { projectsAsOpened, type Manifest, type ProjectsAsOpened } from "../repo/state.js";
import { computeStamps, listProjectEntries, newestChangeId, projectKey, type Stamps } from "./changes.js";
import {
  INDEX_FILE, IndexHandle, deleteMeta, getMeta, indexLockedSource, indexProject, indexProjectEntities, indexSource, openIndexAt, setMeta, upsertReviewItem,
  type IndexDb,
} from "./db.js";
import { readExtractedText, readSource, textToIndex } from "./load.js";
import { JOBS_FILE, markLegacyJobs, readJobJournal, upgradeLegacyJobs, upsertJobRow, type JobRecord } from "../job-journal.js";
import { indexUnlockedProject } from "./sink.js";

export interface RebuildResult {
  indexed: number;
  /** Ids of encrypted projects whose key was not available (indexed from manifest.json only). */
  lockedProjects: string[];
  errors: Array<{ folder: string; message: string }>;
  /**
   * The pass was overtaken by a destruction (FR-833, R871): its new file was destroyed, never put in place; the old
   * index stays (and `rebuildIndexIfNeeded` builds again while its mark is set). Absent otherwise.
   */
  overtaken?: true;
  /**
   * FR-893: true on a pass that put its file in place while an index sink write had begun on the handle since the
   * pass started, or was still running when the new file was opened: the file keeps its "stale" mark (a write may
   * have gone into the replaced file). Absent otherwise (a clean pass removed the mark).
   */
  dirty?: true;
}

export interface RebuildOptions {
  /**
   * Test seam: runs after the new index is complete and closed, right before it replaces the old one. It is given the
   * pass's signal, which a destruction that overtakes the pass aborts (R880).
   */
  beforeRename?: (signal: AbortSignal) => void | Promise<void>;
  /** Test seam: runs after the live connection is closed, before the rename (throw to simulate a rename failure). */
  afterClose?: () => void | Promise<void>;
  /**
   * Test seam (FR-893): runs once the swap has settled (the new file is in place and writes held at the swap's gate
   * may go on), before unlocked encrypted projects are loaded into memory.
   */
  afterSwap?: () => Promise<void>;
  /** Test seam: replaces the per-project in-memory reload. */
  reloadProject?: typeof indexUnlockedProject;
  /** Stops the rebuild between sources (e.g. the library is closing); the old database stays in place. */
  signal?: AbortSignal;
  /** Test seam (a crash point): runs once the new index is built, just before its mark is cleared; given the pass's signal. */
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
export function markRebuildsOvertaken(root: string): Promise<void>[] {
  const r = resolve(root);
  const ended: Promise<void>[] = [];
  for (const e of RUNNING_REBUILDS.values()) {
    if (e.root !== r || e.swapping) continue;
    e.overtaken = true;
    if (!e.stop.signal.aborted) e.stop.abort(new RebuildOvertaken());
    ended.push(e.ended);
  }
  if (process.env.NODE_ENV === "test") rebuildSeams.onOvertaken?.();
  return ended;
}

/**
 * Resolves once every pass in `passes` (from `markRebuildsOvertaken`) has ended and discarded its files, or after
 * `REBUILD_DISCARD_WAIT_MS`, whichever comes first (R880). Never rejects. A pass needs nothing a destruction holds
 * (the write queue, a project's maintenance hold) to reach its discard; the bound covers a pass stalled elsewhere.
 */
export async function rebuildDiscardsSettled(passes: Promise<void>[], ms?: number): Promise<void> {
  if (passes.length === 0) return;
  const bound = ms ?? (process.env.NODE_ENV === "test" && rebuildSeams.discardWaitMs !== undefined ? rebuildSeams.discardWaitMs : REBUILD_DISCARD_WAIT_MS);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([Promise.all(passes), new Promise<void>((r) => (timer = setTimeout(r, bound)))]);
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
 * - "stale" / "forced": a rebuild was started on an index that did not match the files, or was asked for; "stale"
 *   is also what a pass's new file carries when it is put in place (FR-893), until the pass finds that no index sink
 *   write began during it;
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
 * before the swap's rename replaces it, or a pass's -wal/-shm before SQLite's close of its connection removes them.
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
  if (library.mode !== "read-write") throw new ReadOnlyLibraryError(library.readOnlyReason);
  // An encrypted project locked while the new index is built (its key wiped mid-read) is never left with part of
  // its rows (R404): the half-built index is dropped (the old one is untouched) and the build starts again, that
  // project now indexed as a locked project is (manifest-level rows). Retries are bounded; then the refusal stands.
  for (let attempt = 0; ; attempt++) {
    try {
      return await rebuildOnce(handle, keyRing, onProgress, opts, projectsAsOpened(library));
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
): Promise<RebuildResult> {
  // FR-893: the sink writes begun on the handle before this pass. Read before anything of the library is read, so
  // that any write begun since (its change already on disk or not) is seen when the new file is put in place.
  const writesAtStart = handle.writes;
  const root = handle.root;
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
  /** Opens the handle's swap gate (FR-893): index sink writes held at it go on, into whichever file is then in place. */
  let openGate: (() => void) | undefined;
  const settle = () => {
    if (!swapped) return; // no swap was claimed
    // The gate opens first, so that a seam that throws cannot leave a sink write waiting (FR-893, ruling D-2).
    openGate?.();
    if (process.env.NODE_ENV === "test") rebuildSeams.onSwapSettled?.();
    swapped?.();
  };
  /** The index being replaced, open for its overwrite once the rename has put the new file in its place (R874 2). */
  let oldFh: fsp.FileHandle | undefined;
  let ended!: () => void;
  const running: RunningPass = { root: resolve(root), overtaken: false, stop: new AbortController(), ended: new Promise<void>((r) => (ended = r)) };
  // R880: the pass stops at its next check when the library closes (`opts.signal`) or a destruction overtakes it.
  const signal = opts.signal ? AbortSignal.any([opts.signal, running.stop.signal]) : running.stop.signal;
  RUNNING_REBUILDS.set(tmp, running); // its own file: a destruction meanwhile leaves it alone (R868 3), or overtakes it (R871)
  try {
    const old = handle.isOpen ? handle.db : undefined;
    // Job rows from before the journal are written into the journals first (R31 upgrade).
    const legacy = old ? await upgradeLegacyJobs(old, root, keyRing) : undefined;
    const carried = readCarried(old);
    nextDb = openIndexAt(tmp);
    // The new index is marked from its first write (R161 a, Task 46a C1), and it is put in place still marked
    // ("stale", FR-893): the mark is removed only once it is in place and the pass is found clean (below), so only a
    // completed build that no sink write overtook can ever be taken for the library's content.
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
    // FR-893: complete, but a sink write may meanwhile have gone into the live file, which this one replaces.
    setMeta(nextDb, NEEDS_REBUILD, "stale");
    await emptyPassLog(nextDb, tmp);
    nextDb.close();
    nextDb = undefined;
    await opts.beforeRename?.(signal);
    signal.throwIfAborted();
    // R871: the check and the claim of the swap are one synchronous step. A destruction that committed before it has
    // marked this pass (at its commit, before its re-index): the file is destroyed, never put in place, and the old
    // index — which that destruction's re-index and checkpoint clear — stays. One that commits after it finds the pass
    // swapping, and its re-index waits for the swap to end (`rebuildSwapsSettled`), then writes into the new file.
    if (running.overtaken) {
      if (process.env.NODE_ENV === "test") await rebuildSeams.beforeDiscard?.();
      await shredIndexFiles(tmp);
      return { ...result, overtaken: true };
    }
    running.swapping = new Promise<void>((r) => (swapped = r));
    // FR-893: index sink writes wait at the handle's gate from here until the swap settles (`settle`, called on every
    // way out: below, and in `finally`), so none meets the closed connection; each goes into the file then in place.
    openGate = handle.closeGate();
    // FR-833 round 28: the live log emptied and zeroed (`IndexHandle.scrubLog`); busy aborts with the old DB intact.
    if (handle.isOpen && handle.scrubLog() === "busy") throw new Error("index checkpoint failed: the database is busy");
    handle.close();
    await opts.afterClose?.();
    await fsp.rm(`${dest}-wal`, { force: true });
    await fsp.rm(`${dest}-shm`, { force: true });
    // R874 2: the index being replaced can hold a destroyed text (a staleness rebuild after a crash, the one-time
    // repair): it is opened BEFORE the rename (which stays atomic: the old index is intact if it fails), and its whole
    // length is overwritten through that handle once the rename has unlinked it, before the swap settles. On Windows
    // the handle is not held (see openToOverwrite).
    oldFh = await openToOverwrite(dest);
    if (process.env.NODE_ENV === "test" && rebuildSeams.renameFails?.()) throw new Error("simulated rename failure");
    await renameWithRetry(tmp, dest);
    const replaced = oldFh;
    oldFh = undefined;
    let dirty = true;
    try {
      handle.reopen();
      // FR-893 (ruling D-1): in the same synchronous step as the reopen. Clean only when no sink write began since the
      // pass started and none is still running: then nothing can have gone into the replaced file, and the mark the
      // new file carries is removed. Otherwise it stays, and the index counts as stale (rebuildIndexIfNeeded builds
      // again; a lone pass, as the command line's, leaves it for the next open).
      dirty = handle.writes !== writesAtStart || handle.active > 0;
      if (!dirty) deleteMeta(handle.db, NEEDS_REBUILD);
    } finally {
      if (replaced) await overwriteAndClose(replaced);
    }
    if (dirty) result.dirty = true;
    settle();
    await opts.afterSwap?.();
    result.errors.push(...(await reloadUnlocked(handle, root, keyRing, opts.reloadProject)));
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
        const reloadErrors = await reloadUnlocked(handle, root, keyRing, opts.reloadProject);
        if (err !== null && typeof err === "object") (err as { reloadErrors?: unknown }).reloadErrors = reloadErrors;
      }
    }
    if (stoppedByDestruction) return { indexed: 0, lockedProjects: [], errors: [], overtaken: true };
    // A close while (or after) a destruction stopped the pass: the close's own reason, as before.
    if (err instanceof RebuildOvertaken && opts.signal?.aborted) throw opts.signal.reason;
    throw err;
  } finally {
    RUNNING_REBUILDS.delete(tmp);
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
      errors.push(...(await reload(handle.db, root, keyRing, d.project.id)).errors);
    } catch (err) {
      errors.push({ folder: e.rel, message: err instanceof Error ? err.message : String(err) });
    }
  }
  return errors;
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
  const result: RebuildResult = { indexed: 0, lockedProjects: [], errors: [] };
  // Stamps first: a change made while we walk then shows up as stale rather than being missed.
  const stamps: Stamps = await computeStamps(root, keyRing);

  const jobs: Array<() => Promise<void>> = [];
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
          else indexSource(db, sf, textToIndex(await readExtractedText(root, sf, null))); // a new file: nothing to keep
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
  return result;
}

/**
 * True when the index no longer matches the files: its recorded change state differs from the
 * library's. Per project, readable change logs (unencrypted, or key in the ring — sealed lines are
 * opened) are compared by newest change id; locked projects by manifest mtime. Always true while
 * a migration's "rebuild needed" mark is set (R161 a): only a completed rebuild clears it.
 */
export async function isIndexStale(root: string, db: IndexDb, keyRing: KeyRing): Promise<boolean> {
  if (getMeta(db, NEEDS_REBUILD) !== undefined) return true;
  const recorded = getMeta(db, "projectStamps");
  if (recorded === undefined) return true;
  const current = await computeStamps(root, keyRing);
  return !sameStamps(JSON.parse(recorded) as Stamps, current);
}

function sameStamps(a: Stamps, b: Stamps): boolean {
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  if (ka.length !== kb.length || ka.some((k, i) => k !== kb[i])) return false;
  return ka.every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));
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
    handle = new IndexHandle(root);
    started = "unreadable";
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

/** Passes a rebuild may take when the library keeps changing under it. */
const MAX_PASSES = 3;

/**
 * Rebuilds the index when `force` is set or it no longer matches the files (`isIndexStale`; a check
 * that fails counts as stale). Before the first pass the live index is marked ("stale" or "forced",
 * unless it already carries a mark, which is kept): a rebuild that does not complete (a close, a move,
 * a failure, a crash) leaves the mark, so the next open rebuilds again, and writes made meanwhile
 * cannot make the index look current (C1). A change written while a pass walked the files makes it
 * stale again, so it is checked after each pass and rebuilt again (at most three passes; when the
 * last is still stale the index is left marked, FR-893). Returns
 * the last pass's result, or undefined when the index was current. A read-only library cannot
 * rebuild (ReadOnlyLibraryError). Locked encrypted projects are indexed from their manifests only;
 * unlocking one completes it (R30).
 */
export async function rebuildIndexIfNeeded(
  handle: IndexHandle,
  keyRing: KeyRing,
  library: Pick<Library, "mode" | "readOnlyReason">,
  opts: RebuildIfNeededOptions = {},
): Promise<RebuildResult | undefined> {
  if (library.mode !== "read-write") throw new ReadOnlyLibraryError(library.readOnlyReason);
  const stale = async () => isIndexStale(handle.root, handle.db, keyRing).catch(() => true);
  const mark = (why: string) => {
    if (getMeta(handle.db, NEEDS_REBUILD) === undefined) setMeta(handle.db, NEEDS_REBUILD, why);
  };
  if (!opts.force && !(await stale())) {
    opts.onChecked?.(false);
    return undefined;
  }
  mark(opts.force ? "forced" : "stale");
  opts.onChecked?.(true);
  opts.onStart?.();
  let result: RebuildResult | undefined;
  let current = false;
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    opts.signal?.throwIfAborted();
    if (pass > 0) mark("stale"); // changed during the last pass: marked again until this one completes
    result = await rebuildIndex(handle, keyRing, library, opts.onProgress, { ...opts.rebuild, ...(opts.signal ? { signal: opts.signal } : {}) });
    if (!(await stale())) {
      current = true;
      break;
    }
  }
  // FR-893 (ruling D-6): the last pass allowed is still stale (a sink write overtook it, or the files changed in
  // another way): the index stays marked, so no later stamp refresh can make it look current; the next open (or a
  // rebuild asked for) builds it again. No further pass is started here.
  if (!current) mark("stale");
  return result;
}
