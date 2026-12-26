/**
 * FR-834: the media worker's running jobs and the destructions of the files they run on, in this process (the one
 * that holds the library's lock, as `heldTemp`). A worker client registers each job it runs (`enterJob`), by its input:
 * the asset it names (`inputAsset`), else its input path. A destruction (retention.ts) registers itself before its plan
 * (`beginDestruction`), covers the files of each attempt's plan (`coverPlan`), then, before its change, ends every
 * running job on a covered file together (`endJobsOn`): each job is asked to stop (it sends the worker its ONE cancel and
 * waits at most LOCK_CANCEL_BOUND_MS, as at a lock), sets its work folder aside, and the destruction overwrites and
 * unlinks every file of it with its own `shredPath`, once the job has ended (R891: never under work that still runs). While a destruction is registered, a job on a covered file is
 * refused before anything of the file is read (`enterJob` gives null). When it returns (`endDestruction`), each ended job
 * is told how it went: ended for good after a destruction that went through, pending (offered again) after one that failed.
 * Leftovers of a crashed process are not in scope: the next start's sweep removes them.
 *
 * FR-837 (Ruling R892, design FR837R892, Ruling R928): a set-aside folder whose overwrite fails is not left to the next
 * sweep's plain removal. Its name stays in use and an owner in this process (`leftAside`) tries again after 2, 10, 60 and
 * 300 seconds (`shredPath` carrying on past a file that fails, the folder's identity checked before each try); it ends
 * at the project's lock (the folder removed inside the lock), at the library's close (a bounded wait and a bounded
 * removal), or after the last try with a bounded plain removal. A folder left in place is moved to a set-aside name as
 * soon as it can be. The owner writes nothing but zeros into its own folder and removes it: no library change.
 */
import { randomUUID } from "node:crypto";
import { lstatSync, renameSync, rmSync, writeFileSync } from "node:fs";
import * as fsp from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { folderStill, openForOverwrite, overwriteThrough, removeHeldFolder, shredPath, type FileId } from "./fs/shred.js";
import { holdRemoveAndOwn } from "./lock-overwrites.js";
import { activeTemp, heldTemp } from "./tmp-registry.js";

/** What a job runs on: its library, its project, and its input (an asset by id, else a file path). */
export interface JobInputRef {
  root: string;
  projectId: string;
  /** The input file's path (absolute); none for an input that is not a file (a capture's URL). */
  input?: string;
  inputAsset?: { sourceId: string; assetId: string };
  /**
   * A queue's own work folder (OCR, viewing copies), held for the item's whole span: a destruction that covers the item
   * sets it aside at once, overwrites and removes it, and frees its name once the item has ended.
   */
  folder?: string;
}

interface RunningJob extends JobInputRef {
  readonly stop: AbortController;
  /** Settles once the job's run has ended (its promise settled). */
  readonly done: Promise<void>;
  /** The job's run has ended. */
  left: boolean;
  /** The job is in a step that reads its work folder and does not end at a stop (a worker job's publishing and finish step). */
  busy: boolean;
  /** The folder the job set aside when the destruction cut it (shredded by the destruction). */
  aside?: string;
  /** FR-837: the identity of what was set aside, taken when it was set aside. */
  asideId?: FileId;
  /**
   * FR-828 Part 0 (judge F1): what the destruction's try is overwriting now (set before `shredPath`, cleared at that try's
   * own end); `taken` once a lock has taken it.
   */
  shredding?: { path: string; id: FileId; inPlace: boolean; taken?: boolean };
  /** FR-828 Part 0 (C.5.2): removes the lock listener of what is set aside (a no-op once removed or run). */
  offAside?: () => void;
  /** Told how the destruction that ended it went. */
  after?: (destroyed: boolean) => Promise<void> | void;
  ended?: Destruction;
  /** The overwrite and removal of what it set aside, once begun (begun once only). */
  shred?: Promise<void>;
  /** Resolves once the destruction that cut it has dealt with what it set aside. */
  readonly shredded: Promise<void>;
  readonly markShredded: () => void;
}

/**
 * FR-837 (R892): how the owner of a folder whose overwrite failed ends, given by the destruction (retention.ts builds
 * these, so that this module does not import the library's handle).
 */
export interface Ends {
  /** The project's lock stop (an encrypted project's; a plain project's never aborts): at its abort the folder is removed at once. */
  lockStop?: AbortSignal;
  /**
   * FR-828 Part 0 (M-2): the project's lock stop as it is now (a lock drops the project's stop and an unlock makes a new
   * one, so `lockStop`, captured at the destruction's start, can be a stale, aborted one).
   */
  lockStopNow?: () => AbortSignal | undefined;
  /** The library's close has begun. */
  closed: () => boolean;
  /** Registers the drain the library's close runs (once per library; later calls do nothing). */
  watchClose: (drain: () => Promise<void>) => void;
  /** The bound of a wait or a removal at the close, and of the removal after the last try. */
  boundMs: number;
}

/** A destruction in progress (opaque to its caller). */
export interface Destruction {
  readonly root: string;
  readonly projectId: string;
  readonly assets: Set<string>;
  readonly paths: Set<string>;
  readonly ended: RunningJob[];
  readonly ends?: Ends;
}

/** What a registered job is given. */
export interface JobHandle {
  /** Aborted when a destruction of the job's input ends it. */
  readonly signal: AbortSignal;
  /** The job, cut by that destruction, moved its work folder to `path`: the destruction overwrites and removes it. */
  setAside(path: string): void;
  /** How the destruction that ended the job went (`destroyed`: its change went through). */
  onAfter(fn: (destroyed: boolean) => Promise<void> | void): void;
  /** The job's run has ended. */
  leave(): void;
  /** Resolves once the destruction that cut the job has overwritten and removed what it set aside (or tried to). */
  readonly shredded: Promise<void>;
  /** The job enters (true) or leaves (false) a step that reads its work folder and does not end at a stop. */
  busy(on: boolean): void;
}

/** Test seam (NODE_ENV "test"): an OCR or viewing-copy item after its worker job, a transcript edit after writing its file; before the store. */
export const queueSeams: { beforeStore?: (kind: "ocr" | "proxy" | "edit") => Promise<void> } = {};
export async function storeSeam(kind: "ocr" | "proxy" | "edit"): Promise<void> {
  if (queueSeams.beforeStore && process.env.NODE_ENV === "test") await queueSeams.beforeStore(kind);
}

const running = new Set<RunningJob>();
const destructions = new Set<Destruction>();
/** Destructions that have returned failed (R894 1: a job one of them cut and that still runs is taken over by the next). */
const failedOnes = new WeakSet<Destruction>();

const assetKey = (sourceId: string, assetId: string) => `${sourceId}\u0000${assetId}`;

function covers(d: Destruction, j: JobInputRef): boolean {
  if (d.root !== resolve(j.root) || d.projectId !== j.projectId) return false;
  if (j.inputAsset) return d.assets.has(assetKey(j.inputAsset.sourceId, j.inputAsset.assetId));
  return j.input !== undefined && d.paths.has(resolve(j.input));
}

/**
 * FR-837 (R896 1e, Ruling A): whether any destruction is in progress in this project of this library. Asked by work that
 * has just stored a file, at the moment it removes its own working copy of it (overwritten when this holds, else
 * unlinked). The whole project, not the stored asset: a destruction plans again inside its change when a file arrived
 * meanwhile (FR-832), so a file stored during one can be covered a moment after this was asked.
 */
export function destroyingIn(root: string, projectId: string): boolean {
  const r = resolve(root);
  for (const d of destructions) if (d.root === r && d.projectId === projectId) return true;
  return false;
}

/** Whether a destruction in progress covers this input (a job on it does not start). */
export function beingDestroyed(j: JobInputRef): boolean {
  for (const d of destructions) if (covers(d, j)) return true;
  return false;
}

/**
 * Registers a job that is about to run, in the same step as the check: null when a destruction in progress covers its
 * input (the job is refused, nothing of the file read).
 */
export function enterJob(j: JobInputRef): JobHandle | null {
  if (beingDestroyed(j)) return null;
  let leave!: () => void;
  const done = new Promise<void>((r) => (leave = r));
  let markShredded!: () => void;
  const shredded = new Promise<void>((r) => (markShredded = r));
  const entry: RunningJob = { ...j, stop: new AbortController(), done, left: false, busy: false, shredded, markShredded };
  running.add(entry);
  return {
    shredded,
    signal: entry.stop.signal,
    setAside: (path) => {
      entry.aside = path;
      entry.asideId = idOf(path);
      // Before the destruction is known (`ended` not set yet) nothing is armed here: `endJobsOn` arms it.
      watchAside(entry);
    },
    onAfter: (fn) => {
      entry.after = fn;
    },
    busy: (on) => {
      entry.busy = on;
    },
    leave: () => {
      entry.left = true;
      running.delete(entry);
      leave();
    },
  };
}

/** A destruction begins (before its plan is made). `ends`: how the owner of a folder whose overwrite failed ends (FR-837). */
export function beginDestruction(root: string, projectId: string, ends?: Ends): Destruction {
  const d: Destruction = { root: resolve(root), projectId, assets: new Set(), paths: new Set(), ended: [], ...(ends ? { ends } : {}) };
  destructions.add(d);
  return d;
}

/** The files of an attempt's plan (library-relative paths): covered from now on, with those of earlier attempts. */
export function coverPlan(d: Destruction, files: Iterable<{ sourceId: string; assetId: string; path: string }>): void {
  for (const f of files) {
    d.assets.add(assetKey(f.sourceId, f.assetId));
    d.paths.add(resolve(d.root, ...f.path.split("/")));
  }
}

/** Resolves when `p` settles or after `ms`, whichever comes first. */
function within(p: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p.then(
      () => undefined,
      () => undefined,
    ),
    new Promise<void>((r) => (timer = setTimeout(r, ms))),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Overwrites and removes what a job or queue item set aside (once; `shredPath`, carrying on past a file that fails). A
 * queue's folder: its empty file is removed and its name freed once the item has ended (nothing writes there after).
 * FR-837 (R892): when the overwrite fails, the folder goes to its owner (`leaveAside`), which tries again; its name stays
 * in use meanwhile, and a folder left in place keeps its place held (the job's end step waits) until the owner has moved
 * it aside or ended. The failure is still thrown: before the change it fails the destruction; after it, it is swallowed.
 */
function destroyAside(j: RunningJob): Promise<void> {
  j.shred ??= (async () => {
    try {
      await shredAside(j);
    } finally {
      // The try has ended (or the owner has taken the folder, and its own listener covers it now).
      unwatchAside(j);
    }
  })();
  return j.shred;
}

async function shredAside(j: RunningJob): Promise<void> {
  {
    const aside = j.aside;
    let id = j.asideId;
    j.aside = undefined;
    j.asideId = undefined;
    const finishJob = () => {
      unwatchAside(j);
      j.markShredded();
      const folder = j.folder;
      if (folder !== undefined) {
        const free = () => {
          try {
            rmSync(folder, { force: true });
          } catch {
            // not the empty file (taken again meanwhile): left to the next sweep
          }
          heldTemp.delete(basename(folder));
        };
        if (j.left) free();
        else void j.done.then(free);
      }
    };
    if (aside === undefined) return finishJob();
    // The folder could not be moved aside (it is the held name itself): destroyed in place, then the empty file put there.
    const inPlace = heldTemp.has(basename(aside));
    const done = () => {
      if (inPlace) placeHolder(aside);
      else activeTemp.delete(basename(aside));
      finishJob();
    };
    id ??= idOf(aside);
    // Nothing there: nothing to overwrite (as a missing folder always was).
    if (id === undefined) return done();
    j.shredding = { path: aside, id, inPlace };
    try {
      await shredPath(aside, id, { carryOn: true });
    } catch (err) {
      const taken = j.shredding?.taken === true;
      j.shredding = undefined;
      // A lock took the folder during this try (C.5.2, M-3). In place the try meets the lock's EMPTY FILE, not a missing
      // name (at a folder check, or at a file's own check after its overwrite: ENOTDIR), and there the walk cannot tell
      // the take from an earlier failure. So when the folder is really gone from its place (the lock's removal worked),
      // the try ends quietly whatever the error was: the lock holds, or has counted in its log line, what was left. When
      // the folder is still at its place (the lock's removal failed), the error goes to the owner and is thrown, as any
      // failure is. For a set-aside name nothing changes: an earlier failure is thrown, otherwise the try resolves (a
      // missing name ends a walk quietly), except when the name goes in the moment between shredPath's check of the
      // folder and its reading of the names: that ENOENT is thrown, and the owner then finds nothing there.
      if (taken && inPlace && !stillAt(aside, id)) return done();
      leaveAside({ path: aside, id, inPlace, root: j.ended?.root ?? resolve(j.root), projectId: j.ended?.projectId ?? j.projectId, ends: j.ended?.ends, ...(inPlace ? { finish: finishJob } : {}), tries: 0, over: false, settled: false });
      if (!inPlace) finishJob();
      throw err;
    }
    j.shredding = undefined;
    done();
  }
}

// ---------- FR-828 Part 0 (C.5.2, judge F1 and F7): a lock while a folder is set aside ----------

const noop = () => {};

/**
 * Where a folder is recorded as set aside: when the destruction's project has a lock stop, the lock takes the folder
 * (`asideAtLock`). Armed once, whichever of `setAside` and `ended` comes first, on the project's CURRENT stop
 * (`lockStopNow`; the stop captured at the destruction's start only when there is none): a lock and an unlock since the
 * start leave the captured stop aborted and the next lock aborts a new one (M-2, pinned by its test). A current stop
 * that is aborted (the project is locked, or its lock is pending, right now) arms nothing: the destruction overwrites the
 * folder as before, and a failure goes to the owner, which ends at once through `endAtLock`. Never throws.
 */
function watchAside(j: RunningJob): void {
  try {
    if (j.offAside !== undefined || j.aside === undefined) return;
    const ends = j.ended?.ends;
    const stop = ends?.lockStopNow?.() ?? ends?.lockStop;
    if (!stop || stop.aborted) return;
    const onLock = () => asideAtLock(j);
    stop.addEventListener("abort", onLock, { once: true });
    j.offAside = () => stop.removeEventListener("abort", onLock);
  } catch {
    // without the listener the folder is dealt with as before
  }
}

/** The listener is removed (the try has ended, or the owner has taken the folder); never armed again. */
function unwatchAside(j: RunningJob): void {
  const off = j.offAside;
  j.offAside = noop;
  try {
    off?.();
  } catch {
    // already gone
  }
}

/**
 * The lock (inside `lockProject`, synchronously): what is set aside, or what the destruction's try is overwriting now,
 * is taken if it is still the folder that was set aside: its files are opened, the names removed, and the files zeroed
 * at the destruction's bound (the job may still write until then: P0-1, one timer). A folder left in place gets its
 * empty file back and its name stays held; a set-aside name is let go (F7). A try in flight on a set-aside name then
 * meets a missing name. A try in flight on a folder in place meets the lock's EMPTY FILE, not a missing name, and there
 * the walk cannot tell the take from an earlier failure: it ends quietly when the folder is really gone from its place,
 * and goes to the owner when the folder is still there (the removal here failed), as `shredAside` says (M-3). Never throws.
 */
function asideAtLock(j: RunningJob): void {
  try {
    j.offAside = noop;
    let path: string;
    let id: FileId | undefined;
    let inPlace: boolean;
    const fromAside = j.aside !== undefined;
    if (j.aside !== undefined) {
      path = j.aside;
      id = j.asideId;
      inPlace = heldTemp.has(basename(path));
    } else if (j.shredding !== undefined && !j.shredding.taken) {
      ({ path, id, inPlace } = j.shredding);
    } else return;
    if (id === undefined || !sameId(idOf(path), id)) return;
    if (fromAside) {
      // A `destroyAside` not yet begun finds nothing and only marks the job as done.
      j.aside = undefined;
      j.asideId = undefined;
    } else j.shredding!.taken = true;
    const root = j.ended?.root ?? resolve(j.root);
    const ends = j.ended?.ends;
    // FR-868 (M-1): no recursive removal of a held place's own path OUTSIDE a lock's synchronous step. This is that step:
    // nothing of this process runs between the identity check above, this removal and the empty file put back below,
    // and a link another program puts at the path is removed as a link (tests T6 and T7, in place and set aside).
    holdRemoveAndOwn(path, () => rmSync(path, { recursive: true, force: true }), {
      root,
      projectId: j.ended?.projectId ?? j.projectId,
      at: Date.now(),
      boundMs: ends?.boundMs ?? 2_000,
      watchClose: lockWatch(root, ends),
    });
    if (inPlace) placeHolder(path);
    else activeTemp.delete(basename(path));
  } catch {
    // nothing more can be done here
  }
}

// ---------- FR-837 (R892): the owner of a set-aside folder whose overwrite failed ----------

/** After the first try: the tries again (Ruling R928, Q1). */
const RETRY_DELAYS_MS = [2_000, 10_000, 60_000, 300_000];

/** Test seams (inert outside NODE_ENV "test"). */
export const retrySeams: {
  /** The delays of the tries again, in place of RETRY_DELAYS_MS. */
  delaysMs?: number[];
  /** Stands in for the removal at the close and after the last try. */
  rm?: (path: string) => Promise<void>;
  /** The paths the owner holds now. */
  held: () => string[];
  /** For each held path whose next try waits: whether its timer keeps the process alive. */
  timersRef: () => boolean[];
} = {
  held: () => (process.env.NODE_ENV === "test" ? [...leftAside.keys()] : []),
  timersRef: () => (process.env.NODE_ENV === "test" ? [...leftAside.values()].flatMap((e) => (e.timer ? [e.timer.hasRef()] : [])) : []),
};

interface LeftAside {
  /** Where the folder is now (a set-aside name, or its own held name while it is in place). */
  path: string;
  /** Its identity when it was set aside: nothing else is overwritten or removed. */
  readonly id: FileId;
  inPlace: boolean;
  readonly root: string;
  /** FR-828 Part 0 (P0-8): the project of the destruction that cut the job (the key of the lock's zeroing). */
  readonly projectId: string;
  readonly ends?: Ends;
  /** The job's end step, deferred while the folder is in place (its place stays held until then). */
  finish?: () => void;
  tries: number;
  timer?: ReturnType<typeof setTimeout>;
  inFlight?: Promise<void>;
  /** Ended (a lock, a close, the last try): no try begins or goes on after. */
  over: boolean;
  settled: boolean;
  offLock?: () => void;
}

/** The folders whose overwrite failed, by where they are now (in memory: a restart's sweep overwrites set-aside names). */
const leftAside = new Map<string, LeftAside>();

const retryDelays = () => (process.env.NODE_ENV === "test" && retrySeams.delaysMs ? retrySeams.delaysMs : RETRY_DELAYS_MS);

/** The identity of what is at `path` now (`lstat`, links not followed); undefined when nothing is there. Never throws. */
function idOf(path: string): FileId | undefined {
  try {
    const st = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    return st ? { dev: st.dev, ino: st.ino } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether `lstat` (links not followed) still shows at `path` the folder `id` names. Nothing there, not a directory or
 * another identity: false. An error of `lstat` other than a missing name: true (the folder is not known to be gone).
 */
function stillAt(path: string, id: FileId): boolean {
  try {
    const st = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    return st !== undefined && st.isDirectory() && sameId({ dev: st.dev, ino: st.ino }, id);
  } catch {
    return true;
  }
}

/** As shred.ts's identity check (Windows: the inode alone, Ruling R918 Q1). */
function sameId(now: FileId | undefined, id: FileId): boolean {
  return now !== undefined && now.ino === id.ino && (process.platform === "win32" || now.dev === id.dev);
}

/**
 * The folder whose overwrite failed goes to its owner (the first try's failure, in `destroyAside`). The owner reads the
 * project's CURRENT stop (`lockStopNow`; the stop captured at the destruction's start only when there is none): after a
 * lock and an unlock since the start it tries again by name, as for a project that was never locked, and the next lock
 * ends it; while the project is locked, or its lock is pending, it ends at once through `endAtLock` (N-7, pinned by its
 * tests).
 */
function leaveAside(e: LeftAside): void {
  // A folder in place is moved to a set-aside name at once if it can be now (a crash then leaves a name the sweep overwrites).
  if (e.inPlace) moveOut(e);
  const stop = e.ends?.lockStopNow?.() ?? e.ends?.lockStop;
  if (stop?.aborted) return endAtLock(e);
  if (e.ends?.closed()) {
    void endAtClose(e);
    return;
  }
  leftAside.set(e.path, e);
  if (stop) {
    const onLock = () => endAtLock(e);
    stop.addEventListener("abort", onLock, { once: true });
    e.offLock = () => stop.removeEventListener("abort", onLock);
  }
  e.ends?.watchClose(drainRoot(e.root));
  schedule(e);
}

/** A folder in place is moved to a set-aside name (its name in use first, as `setAsideAndHold`); stays in place if it cannot be. Synchronous. */
function moveOut(e: LeftAside): void {
  try {
    if (!sameId(idOf(e.path), e.id)) return;
    const next = `${e.path}-${randomUUID()}`;
    activeTemp.add(basename(next));
    try {
      renameSync(e.path, next);
    } catch {
      activeTemp.delete(basename(next));
      return;
    }
    placeHolder(e.path);
    if (leftAside.get(e.path) === e) {
      leftAside.delete(e.path);
      leftAside.set(next, e);
    }
    e.path = next;
    e.inPlace = false;
    const finish = e.finish;
    e.finish = undefined;
    finish?.();
  } catch {
    // left as it is: the next try sees it again
  }
}

function schedule(e: LeftAside): void {
  if (e.over) return;
  const timer = setTimeout(() => tryAgain(e), retryDelays()[e.tries] ?? 0);
  timer.unref?.();
  e.timer = timer;
}

function clearTimer(e: LeftAside): void {
  if (e.timer) clearTimeout(e.timer);
  e.timer = undefined;
}

/** One more try: the identity is decided here (never from a failure's kind); every failure of the walk is tried again. */
function tryAgain(e: LeftAside): void {
  e.timer = undefined;
  if (e.over) return;
  if (e.ends?.closed()) {
    void endAtClose(e);
    return;
  }
  e.tries++;
  e.inFlight = (async () => {
    if (e.inPlace) moveOut(e);
    const now = idOf(e.path);
    // Nothing left, or not ours any more (swapped under the name): nothing is touched, the name is let go (R906 6).
    if (!sameId(now, e.id)) return settle(e);
    try {
      await shredPath(e.path, e.id, { carryOn: true });
    } catch {
      if (e.over) return;
      if (e.tries < retryDelays().length) schedule(e);
      else await giveUp(e);
      return;
    }
    if (e.over) return;
    settle(e);
  })().catch(() => {});
}

/** After the last try: a plain removal (identity checked, bounded; Ruling R928, Q2); the name is let go. */
async function giveUp(e: LeftAside): Promise<void> {
  await removeBounded(e);
  settle(e);
}

/**
 * Removes the folder if it is still the one set aside, waiting at most the bound (a drive gone does not hold anything up). Never throws.
 * FR-868 (M-1): what is inside, then the folder with `rmdir` (`removeHeldFolder`, given the identity checked here, which
 * it checks again before each step): a lock that lands during this removal of a folder left in place puts its empty
 * file there, and this removal leaves that file; a link put at the path is left, and nothing is removed through it (at
 * most its names are read; test T5).
 */
async function removeBounded(e: LeftAside): Promise<void> {
  try {
    if (!sameId(idOf(e.path), e.id)) return;
    const bound = e.ends?.boundMs ?? 2_000;
    const rm = process.env.NODE_ENV === "test" && retrySeams.rm ? retrySeams.rm : (p: string) => removeHeldFolder(p, e.id, Date.now() + bound);
    await within(rm(e.path), bound);
  } catch {
    // left: its name is let go and the next opening's sweep overwrites it
  }
}

/**
 * The project's lock (inside `lockProject`: its stop's abort runs this synchronously): the folder is removed now, also
 * when a close has already begun to end it (that close's wait and removal come later). Never throws.
 * FR-828 Part 0 (C.5.1): its files are opened before the names go and are zeroed at the bound (`holdRemoveAndOwn`). The
 * owner has no writer of its own (its first try ran after the job had ended); a try in flight writes its zeros by name
 * into files that then have no name, which is harmless, and then meets a missing name (a set-aside name) or the lock's
 * empty file (a folder in place); either way it ends quietly, as the owner is over.
 */
function endAtLock(e: LeftAside): void {
  try {
    if (e.settled) return;
    e.over = true;
    clearTimer(e);
  } catch {
    return;
  }
  try {
    if (sameId(idOf(e.path), e.id)) {
      const path = e.path;
      // FR-868 (M-1): no recursive removal of a held place's own path OUTSIDE a lock's synchronous step. This is that
      // step: nothing of this process runs between the identity check above, this removal and the empty file `settle`
      // puts back, and a link another program puts at the path is removed as a link (tests T6 and T7, in place and set aside).
      holdRemoveAndOwn(path, () => rmSync(path, { recursive: true, force: true }), {
        root: e.root,
        projectId: e.projectId,
        at: Date.now(),
        boundMs: e.ends?.boundMs ?? 2_000,
        watchClose: lockWatch(e.root, e.ends),
      });
    }
  } catch {
    // (on Windows a file held open cannot be removed: the holdPlace limit)
  }
  try {
    settle(e);
  } catch {
    // nothing more can be done here
  }
}

/** The library's close (or a failure after it began; Ruling R928, Q5): a bounded wait for a try in flight, a bounded removal. Never rejects. */
async function endAtClose(e: LeftAside): Promise<void> {
  try {
    if (e.over) return;
    e.over = true;
    clearTimer(e);
    await within(e.inFlight ?? Promise.resolve(), e.ends?.boundMs ?? 2_000);
    await removeBounded(e);
  } catch {
    // ended all the same
  }
  try {
    settle(e);
  } catch {
    // nothing more can be done here
  }
}

/**
 * The drain a library's close runs: every folder of that library its owner holds is ended, and the lock's zeroing of
 * what was set aside there is drained (lock-overwrites.ts).
 */
function drainRoot(root: string): () => Promise<void> {
  return () =>
    Promise.all([...[...leftAside.values()].filter((e) => e.root === root).map((e) => endAtClose(e)), lockDrains.get(root)?.()]).then(
      () => undefined,
      () => undefined,
    );
}

/** FR-828 Part 0: the lock's close drain of each library's root, for what this module's locks hold (see `lockWatch`). */
const lockDrains = new Map<string, () => Promise<void>>();

/**
 * FR-828 Part 0: the close drain of the lock's zeroing goes through the owner's own drain of the library. `Ends.watchClose`
 * keeps ONE drain per library (the first given); were the lock's drain given to it directly, a lock that came first would
 * take that place and a later owner of the same library would never be ended at the close.
 */
function lockWatch(root: string, ends: Ends | undefined): ((drain: () => Promise<void>) => void) | undefined {
  if (!ends) return undefined;
  return (drain) => {
    lockDrains.set(root, drain);
    ends.watchClose(drainRoot(root));
  };
}

/** The owner is done with the folder (once): its name is let go (a folder in place gets its empty file back) and the job's end step runs. */
function settle(e: LeftAside): void {
  if (e.settled) return;
  e.settled = true;
  e.over = true;
  if (leftAside.get(e.path) === e) leftAside.delete(e.path);
  try {
    e.offLock?.();
  } catch {
    // a listener already gone
  }
  clearTimer(e);
  if (e.inPlace) placeHolder(e.path);
  else activeTemp.delete(basename(e.path));
  const finish = e.finish;
  e.finish = undefined;
  finish?.();
}

/**
 * Before the destruction's change: every running job on a covered file is ended, all together, each waited for at most
 * `boundMs` (one bound in all). R891 1: what the jobs that have ended set aside is overwritten and removed now; what a job
 * still running set aside stays aside, its name held, and is overwritten and removed when that job ends (nothing is
 * overwritten under work that still runs), or by `endDestruction` after a change that went through.
 */
export async function endJobsOn(d: Destruction, boundMs: number): Promise<void> {
  // R894 1: a job still running that an earlier destruction cut, and that destruction is over (it failed), is taken
  // over: it is this destruction's from now on (waited for, overwritten and told as one it cut itself). What it set
  // aside at the first cut is the one folder dealt with; nothing is set aside again.
  const hits = [...running].filter((j) => (!j.ended || (failedOnes.has(j.ended) && !destructions.has(j.ended))) && covers(d, j));
  await Promise.all(
    hits.map(async (j) => {
      const takenOver = j.ended !== undefined;
      j.ended = d;
      d.ended.push(j);
      j.stop.abort();
      if (j.folder !== undefined && !takenOver) {
        j.aside = setAsideAndHold(j.folder);
        if (j.aside !== undefined) j.asideId = idOf(j.aside);
      }
      // FR-828 Part 0 (C.5.2): `ended` is set now, whether the folder was set aside before or just above.
      watchAside(j);
      await within(j.done, boundMs);
      // R892 1: a worker job outside a step that reads its folder ends at its own deadline (the same bound, a moment
      // later): its end is waited for, at most one more bound IN ALL (the hits wait together, each from the same first
      // bound, not one after another). A queue item, or a job in its publishing or finish step, is not waited for here.
      if (!j.left && j.folder === undefined && !j.busy) await within(j.done, boundMs);
      if (j.left) await destroyAside(j);
      else void j.done.then(() => destroyAside(j)).catch(() => {});
    }),
  );
}

/**
 * The destruction has returned: each job it ended is told how it went (after a change that went through, before new
 * jobs are let in again; after a failure, once they are). A job that has ended is told now (its journal write waited for
 * at most `boundMs`); one still in a step that does not end at a stop (its finish step) is told when it ends.
 * R891 1: after a change that went through, the jobs still running are waited for at most one more bound in all, and
 * what any of them set aside is then overwritten and removed, ended or not; after a failure nothing is waited for, and
 * nothing is overwritten under a job still running (it is when that job ends). FR-837 (R892): a failed overwrite is no
 * longer only swallowed here: the folder has gone to its owner, which tries again.
 */
export async function endDestruction(d: Destruction, destroyed: boolean, boundMs: number): Promise<void> {
  if (destroyed && d.ended.length) {
    const open = d.ended.filter((j) => !j.left);
    if (open.length) await within(Promise.all(open.map((j) => j.done)), boundMs);
    await Promise.all(d.ended.map((j) => destroyAside(j).catch(() => {})));
  }
  const told = (j: RunningJob) => Promise.resolve(j.after?.(destroyed)).catch(() => {});
  const tell = () =>
    Promise.all(
      d.ended.map((j) => {
        if (j.left) return within(told(j), boundMs);
        // R894 1: told when it ends, unless a later destruction has taken it over by then (that one tells it).
        void j.done.then(() => (j.ended === d ? told(j) : undefined));
        return undefined;
      }),
    );
  if (destroyed) await tell();
  else failedOnes.add(d);
  destructions.delete(d);
  if (!destroyed) await tell();
}

/**
 * A job cut by a destruction: its work folder is moved aside at once (to a `worker-…` name a sweep would remove after a
 * crash; in use meanwhile) and an empty file takes its place, its name held (as `holdPlace` does at a lock), so that the
 * worker's late `mkdir -p` and writes fail. Synchronous. Returns where the folder now is (the path itself when it could
 * not be moved: it is then destroyed in place and the empty file put there afterwards, by the destruction); undefined when there was no folder.
 */
export function setAsideAndHold(path: string): string | undefined {
  heldTemp.add(basename(path));
  const aside = `${path}-${randomUUID()}`;
  activeTemp.add(basename(aside));
  try {
    renameSync(path, aside);
  } catch (err) {
    activeTemp.delete(basename(aside));
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      placeHolder(path);
      return undefined;
    }
    return path;
  }
  placeHolder(path);
  return aside;
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/**
 * A work folder `setAsideAndHold` moved aside: a worker job's (or that of its sealed result, decision 38 b), an OCR or
 * viewing-copy item's or a transcript edit's, then `-<uuid>`.
 */
const SET_ASIDE = new RegExp(`^worker-(?:(?:ocr|proxy|edit|sealed)-)?${UUID}-${UUID}$`);

/**
 * FR-837 (R896 3): whether a `.tmp` entry's name is one `setAsideAndHold` made (a folder a destruction set aside, to be
 * overwritten). A sweep that finds one left (a crash while it was set aside, an overwrite that failed) overwrites it.
 */
export function isSetAsideName(name: string): boolean {
  return SET_ASIDE.test(name);
}

/**
 * FR-837 (R896 3, R906 7): a sweep's removal of a stale `.tmp` entry: one a destruction had set aside has every regular
 * file in it overwritten first, where that is possible (a failure on one file does not stop the others), then it is
 * removed, so nothing is left readable by name; any other is removed plainly, as before (a start does not overwrite an
 * interrupted import's gigabytes). A symbolic link is never followed: it is removed as a link. Never throws.
 */
export async function removeStaleEntry(path: string): Promise<void> {
  if (isSetAsideName(basename(path))) await overwriteEach(path);
  await fsp.rm(path, { recursive: true, force: true }).catch(() => {});
}

/**
 * Overwrites every regular file at or under `path` (walked by `lstat`, links not followed), carrying on past a failure. Never throws.
 * FR-851: each file is opened only if it is the regular file its `lstat` found, and a folder is checked again before each
 * of its children (a folder that is no longer the one walked is left: the entry's removal meets a link as a link).
 */
async function overwriteEach(path: string): Promise<void> {
  const st = await fsp.lstat(path, { bigint: true }).catch(() => null);
  if (st?.isDirectory()) {
    for (const name of await fsp.readdir(path).catch(() => [] as string[])) {
      if (!(await folderStill(path, st).then(() => true, () => false))) return;
      await overwriteEach(join(path, name));
    }
    return;
  }
  if (!st?.isFile()) return;
  try {
    const fh = await openForOverwrite(path, st);
    try {
      await overwriteThrough(fh);
    } finally {
      await fh.close();
    }
  } catch {
    // this file is removed plainly with its entry; the others are still overwritten
  }
}

function placeHolder(path: string): void {
  try {
    writeFileSync(path, "", { flag: "wx", mode: 0o600 });
  } catch {
    // already taken: nothing more can be done here
  }
}
