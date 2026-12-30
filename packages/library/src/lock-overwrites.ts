/**
 * FR-828 Part 0 (Ruling R882): what a lock removes of a job's working copy is overwritten with zeros where the app can
 * do so. Inside the lock, BEFORE the work folder's names are removed, its files are opened (`holdTreeForOverwriteSync`:
 * the largest first, at most LOCK_HOLD_CAP_PER_FOLDER for one folder and LOCK_HOLD_CAP_TOTAL for the process); then the
 * names are removed as before; then, at the lock's bound (`at + boundMs`, ONE timer, P0-1), zeros are written through
 * the held descriptors into files no name reaches any more, one file after another, and each descriptor is closed.
 *
 * Process-wide and in memory, as `heldTemp`. A copy that could not be held (over a cap, refused by the guarded open),
 * that was not zeroed for want of room (FR-886: a file with holes whose zeros would not fit on its disk; counted with
 * those only deleted) or could not be zeroed (an I/O error, a name that still reaches it) stops nothing (P0-4): it is
 * counted, its descriptor closed, and ONE line with the numbers only (no path, no name) goes to the app's log (the
 * service's standard error, which the app's shell writes to its log). A quit counts as a crash for what is left
 * (P0-5): blocks not yet zeroed stay un-overwritten.
 *
 * FR-891: a copy that was NOT held and that the removal LEFT under its name (the removal failed, or left it) was not
 * deleted, and is not counted at all: after the removal the call looks again (`stillNamedSync`) and takes out of the
 * count each such file it sees again, the same file, unchanged, in the same folder. (A HELD copy that keeps its name
 * is never written and is counted as a failed overwrite, as before.) The line has no number for a file left, so the
 * log says nothing of it.
 *
 * FR-886 holds for every caller alike: the job's work folder at a lock, and a destruction's set-aside folders met by a
 * lock (destroy-jobs.ts). There too a file with holes that has no room is left un-overwritten and counted as only
 * deleted; the destruction hears of neither outcome (`overwritesSettled` answers only what is still pending), as it
 * heard of no failed overwrite before.
 *
 * Nothing here is awaited by the lock, by `processesEnded` or by `settledFor`: the lock's answer never waits for the
 * zeroing (B11). A destruction waits for its project's entries (`overwritesSettled`, keyed by the project id alone, P0-8).
 */
import { close, closeSync } from "node:fs";
import { dirname } from "node:path";
import { NoRoomToZero, holdTreeForOverwriteSync, overwriteDetached, stillNamedSync, type FileId, type NotHeldFile } from "./fs/shred.js";
import { statfsFree } from "./import/sqlite-copy.js";

/** P0-3: at most this many descriptors held for one work folder; the rest only deleted, as before. */
export const LOCK_HOLD_CAP_PER_FOLDER = 64;
/** P0-3: at most this many held in the whole process at once. */
export const LOCK_HOLD_CAP_TOTAL = 512;

export interface LockOverwriteMeta {
  /** The library's folder (only for the close's drain). */
  root: string;
  projectId: string;
  /** When the lock cut the job (Date.now()); the zeroing starts at `at + boundMs`. */
  at: number;
  /** The lock's bound (LOCK_CANCEL_BOUND_MS); also the most the close's drain waits. */
  boundMs: number;
  /** Registers the library's close drain (the caller keeps one per library); given `drain`, which never rejects. */
  watchClose?: (drain: () => Promise<void>) => void;
}

interface Entry {
  root: string;
  /** The folder the work folder lay in (for the free space of ITS disk; the library can be on another). */
  dir: string;
  projectId: string;
  fds: number[];
  /**
   * Copies only deleted (over a cap, refused at the open, or with holes the disk has no room to zero: FR-886). FR-891:
   * not those the removal left under their names (taken out before the entry is made).
   */
  plain: number;
  /** Zeroings that failed. */
  failed: number;
  boundMs: number;
  started: boolean;
  timer?: NodeJS.Timeout;
  done: Promise<void>;
  resolveDone: () => void;
}

const entries = new Set<Entry>();
/** Descriptors held by entries now (for the process cap). */
let heldNow = 0;

/** Test seams (read only under NODE_ENV "test"). */
export const lockOverwriteSeams: {
  /** Called after the opens, before the removal (it may throw: the removal still runs). */
  onHold?: (path: string) => void;
  /** Awaited before each file's zeroing (it may hold it, or throw: counted as failed). */
  beforeFill?: (fd: number) => Promise<void>;
  capPerFolder?: number;
  capTotal?: number;
  /** FR-886: answers the free bytes of the disk `dir` is on, instead of statfs. */
  freeSpace?: (dir: string) => Promise<number>;
  /** Takes the log line instead of the standard error. */
  log?: (line: string) => void;
  /**
   * Test only (it does nothing outside NODE_ENV "test"): settles what a test left in the registry, so that the tests
   * after it start clean. An entry not started yet is dropped: its timer cleared, every descriptor it holds closed (not
   * zeroed), its waiters released. An entry whose zeroing has started is left to its own fill, which closes its
   * descriptors. When no entry is left, the count of held descriptors is set back to 0.
   */
  settle: () => void;
} = {
  settle: () => {
    if (!testing()) return;
    for (const e of [...entries]) {
      if (e.started) continue;
      e.started = true;
      if (e.timer) clearTimeout(e.timer);
      giveUp(e.fds);
      entries.delete(e);
      e.resolveDone();
    }
    if (entries.size === 0) heldNow = 0;
  },
};

const testing = () => process.env.NODE_ENV === "test";
const capPerFolder = () => (testing() ? (lockOverwriteSeams.capPerFolder ?? LOCK_HOLD_CAP_PER_FOLDER) : LOCK_HOLD_CAP_PER_FOLDER);
const capTotal = () => (testing() ? (lockOverwriteSeams.capTotal ?? LOCK_HOLD_CAP_TOTAL) : LOCK_HOLD_CAP_TOTAL);
const freeSpace = (dir: string) => ((testing() ? lockOverwriteSeams.freeSpace : undefined) ?? statfsFree)(dir);

/** ONE line to the app's log, numbers only (P0-4). Never throws. */
function report(plain: number, failed: number): void {
  if (plain === 0 && failed === 0) return;
  const line = `A lock deleted ${plain} working files of a job without overwriting them, and ${failed} overwrites of working files failed (FR-828).`;
  try {
    if (testing() && lockOverwriteSeams.log) lockOverwriteSeams.log(line);
    else process.stderr.write(`${line}\n`);
  } catch {
    // the log is not this call's to fail over
  }
}

function closeFd(fd: number): Promise<void> {
  return new Promise((r) => {
    try {
      close(fd, () => r());
    } catch {
      r();
    }
  });
}

/**
 * The one call at a lock (judge F4): opens the files under `path` (largest first, under the caps), runs `remove` (the
 * names MUST go, whatever happens to the hold), and registers what it holds, to be zeroed at `meta.at + meta.boundMs`.
 * NEVER throws; if anything fails, every descriptor it opened is closed (those copies are then only deleted, counted).
 * FR-891: after the removal, a file that was not held and is still there under its name is taken out of the count of
 * those only deleted (it was not deleted). The removal is not trusted for that, thrown or not: the call looks.
 * Synchronous: it runs inside `lockProject`. Returns nothing the caller must keep.
 */
export function holdRemoveAndOwn(path: string, remove: () => void, meta: LockOverwriteMeta): void {
  const dir = dirname(path); // the removal takes `path` away; its parent stays
  let fds: number[] = [];
  let plain = 0;
  // FR-891: the files not held and the folder walked; kept in this call only (never logged, stored or returned).
  let notHeld: NotHeldFile[] = [];
  let walked: FileId | undefined;
  try {
    const room = Math.max(0, Math.min(capPerFolder(), capTotal() - heldNow));
    const held = holdTreeForOverwriteSync(path, room);
    fds = held.fds;
    plain = held.plain;
    notHeld = held.notHeld;
    walked = held.root;
    heldNow += fds.length;
    if (testing()) lockOverwriteSeams.onHold?.(path);
  } catch {
    plain += fds.length;
    giveUp(fds);
    fds = [];
  }
  try {
    remove();
  } catch {
    // a HELD file that keeps its name is never written (its link count stays above 0): counted at the zeroing
  }
  try {
    // FR-891: a file not held that the removal left under its name was not deleted: not counted.
    plain = Math.max(0, plain - stillNamedSync(path, walked, notHeld));
  } catch {
    // the count stays as it was
  }
  if (fds.length === 0) {
    report(plain, 0);
    return;
  }
  try {
    meta.watchClose?.(() => drain(meta.root));
  } catch {
    // without the close's drain the entry still starts at its bound
  }
  try {
    own(fds, plain, dir, meta);
  } catch {
    giveUp(fds);
    report(plain + fds.length, 0);
  }
}

/** Closes descriptors that will not be zeroed (synchronously: the caller is inside the lock). */
function giveUp(fds: number[]): void {
  for (const fd of fds) {
    heldNow--;
    try {
      closeSync(fd);
    } catch {
      // nothing was written through it
    }
  }
}

function own(fds: number[], plain: number, dir: string, meta: LockOverwriteMeta): void {
  let resolveDone!: () => void;
  const done = new Promise<void>((r) => (resolveDone = r));
  const e: Entry = { root: meta.root, dir, projectId: meta.projectId, fds, plain, failed: 0, boundMs: meta.boundMs, started: false, done, resolveDone };
  // P0-1: ONE timer, at the lock's bound: the zeroing starts there and nowhere else (except the library's close).
  // The timer is NOT unref'ed (ruled): a process that ends because its event loop runs empty stays alive until the
  // zeroing has run (an unref'ed timer would let it end with the decrypted copy un-overwritten). The service does not
  // end that way: it ends by `process.exit` after its library's close, so there only the close's drain, which waits at
  // most the bound, zeroes what is left.
  e.timer = setTimeout(() => start(e), Math.max(0, meta.at + meta.boundMs - Date.now()));
  entries.add(e); // last: nothing after it can fail, so a registered entry's descriptors are closed only by its fill
}

function start(e: Entry): void {
  if (e.started) return;
  e.started = true;
  if (e.timer) clearTimeout(e.timer);
  void fill(e);
}

/**
 * Zeros each held file in turn, then closes it; a failure is counted and the others go on. Never rejects. FR-886: the
 * free space is asked at each file's own turn (what was closed before has given its blocks back); a file with holes
 * that would not fit is not written and counts with those only deleted.
 */
async function fill(e: Entry): Promise<void> {
  for (const fd of e.fds) {
    try {
      if (testing() && lockOverwriteSeams.beforeFill) await lockOverwriteSeams.beforeFill(fd);
      if (!(await overwriteDetached(fd, () => freeSpace(e.dir)))) e.failed++;
    } catch (err) {
      if (err instanceof NoRoomToZero) e.plain++;
      else e.failed++;
    } finally {
      await closeFd(fd);
      heldNow--;
    }
  }
  entries.delete(e);
  report(e.plain, e.failed);
  e.resolveDone();
}

/**
 * The library's close (P0-5, judge F9): every entry of that library not started yet starts now, and the close waits at
 * most the bound for them; what is not done then goes on in the background while the process lives (a quit counts as
 * a crash for what is left). It may start early because the worker client's close, which comes before the library's,
 * has killed the job processes and waited at most the bound for their exits (a process that had not exited by then was
 * not awaited); a job on the long-lived worker's HTTP path may still be alive
 * and write into a nameless file after the zeros (an accepted, listed limit: design H3). Never rejects.
 */
async function drain(root: string): Promise<void> {
  const mine = [...entries].filter((e) => e.root === root);
  if (mine.length === 0) return;
  for (const e of mine) start(e);
  const bound = Math.max(...mine.map((e) => e.boundMs));
  await waitUntil(Promise.all(mine.map((e) => e.done)), Date.now() + bound);
}

async function waitUntil(p: Promise<unknown>, untilMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([p, new Promise<void>((r) => (timer = setTimeout(r, Math.max(0, untilMs - Date.now()))))]);
  if (timer) clearTimeout(timer);
}

/**
 * P0-6, P0-8: resolves once every entry of the project (keyed by its id alone) has ended, or at `untilMs`; `pending`:
 * how many have not ended then (one not started yet counts). Starts nothing. Never rejects.
 */
export async function overwritesSettled(projectId: string, untilMs: number): Promise<{ pending: number }> {
  const mine = [...entries].filter((e) => e.projectId === projectId);
  if (mine.length === 0) return { pending: 0 };
  await waitUntil(Promise.all(mine.map((e) => e.done)), untilMs);
  return { pending: mine.filter((e) => entries.has(e)).length };
}

/** Test reading: descriptors held now. */
export function heldCount(): number {
  return heldNow;
}

/** Test reading: entries not ended yet. */
export function entryCount(): number {
  return entries.size;
}
