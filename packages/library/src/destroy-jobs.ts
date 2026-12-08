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
 */
import { randomUUID } from "node:crypto";
import { renameSync, rmSync, writeFileSync } from "node:fs";
import * as fsp from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { folderStill, openForOverwrite, overwriteThrough, shredPath } from "./fs/shred.js";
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
  /** Told how the destruction that ended it went. */
  after?: (destroyed: boolean) => Promise<void> | void;
  ended?: Destruction;
  /** The overwrite and removal of what it set aside, once begun (begun once only). */
  shred?: Promise<void>;
  /** Resolves once the destruction that cut it has dealt with what it set aside. */
  readonly shredded: Promise<void>;
  readonly markShredded: () => void;
}

/** A destruction in progress (opaque to its caller). */
export interface Destruction {
  readonly root: string;
  readonly projectId: string;
  readonly assets: Set<string>;
  readonly paths: Set<string>;
  readonly ended: RunningJob[];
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

/** A destruction begins (before its plan is made). */
export function beginDestruction(root: string, projectId: string): Destruction {
  const d: Destruction = { root: resolve(root), projectId, assets: new Set(), paths: new Set(), ended: [] };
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
 * Overwrites and removes what a job or queue item set aside (once; `shredPath`). A queue's folder: its empty file is
 * removed and its name freed once the item has ended (nothing writes there after).
 */
function destroyAside(j: RunningJob): Promise<void> {
  j.shred ??= (async () => {
    const aside = j.aside;
    j.aside = undefined;
    try {
      if (aside === undefined) return;
      // The folder could not be moved aside (it is the held name itself): destroyed in place, then the empty file put there.
      const inPlace = heldTemp.has(basename(aside));
      try {
        await shredPath(aside);
      } finally {
        if (inPlace) placeHolder(aside);
        else activeTemp.delete(basename(aside));
      }
    } finally {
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
    }
  })();
  return j.shred;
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
      if (j.folder !== undefined && !takenOver) j.aside = setAsideAndHold(j.folder);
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
 * nothing is overwritten under a job still running (it is when that job ends).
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
/** A work folder `setAsideAndHold` moved aside: a worker job's, an OCR or viewing-copy item's or a transcript edit's, then `-<uuid>`. */
const SET_ASIDE = new RegExp(`^worker-(?:(?:ocr|proxy|edit)-)?${UUID}-${UUID}$`);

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
