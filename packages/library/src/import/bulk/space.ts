/**
 * Room on the library's disk for a Bulk Import (R413). A full disk is the BATCH's condition, not an item's:
 *
 *  - (a) before a batch that copies files starts, the size of the files to be copied, plus a margin (10% of that
 *    size, at least MIN_MARGIN), plus for a Zotero local import the copy of its database, is compared with the
 *    free room on the disk that holds the library; too little refuses the start (`fitSentence`). The size is what
 *    a dry run of the same source found within the last 30 minutes (`rememberScan`, kept in memory only): only what
 *    the run would copy (R436 b). With no such dry run the start is not refused: the per-file check protects;
 *  - (b) during the run, before an item's files are copied, the free room must be at least their size plus
 *    FILE_MARGIN (`fileMargin`), or the batch stops (run.ts).
 *
 * The free room is read with statfs (`statfsFree`, as the Zotero copy and Zotero Web's downloads do); a disk that
 * cannot tell skips the checks.
 *
 * FR-826 (decision 38 b): the working copies of an import into an ENCRYPTED project (the Zotero database's copy, a ZIP's
 * entries, Zotero Web's downloads) lie in the private folder of this computer, not in the library's. Each disk is asked
 * only for what goes there: when that folder is on another disk than the library (`onAnotherDisk`), the database copy
 * is not counted on the library's disk in (a), and it leaves free, where it lies, the margin alone. On one disk, and for
 * a project that is not encrypted, nothing differs.
 */
import * as fsp from "node:fs/promises";
import { join } from "node:path";
import { statfsFree } from "../sqlite-copy.js";
import { forgetUnsavedStops } from "./batch.js";
import type { ImportSourceAdapter } from "./scan.js";

/** The least room kept free beyond what a batch copies (R413 a; also the Zotero database copy's margin, R413 d). */
export const MIN_MARGIN = 500e6;
/** The room kept free beyond each item's files during the run (R413 b). */
export const FILE_MARGIN = 200e6;

/**
 * Test seams, honoured only when NODE_ENV is "test" (R47): the free room, and smaller margins (so a tiny temporary
 * file system can stand for a full disk).
 */
export const bulkSpaceSeams: {
  freeSpace?: (dir: string) => Promise<number>;
  minMargin?: number;
  fileMargin?: number;
  /** In place of the system's answer to `onAnotherDisk`. */
  anotherDisk?: (libraryRoot: string, place: string) => boolean;
} = {};
const seamsOn = () => process.env.NODE_ENV === "test";

/** The margin kept free beyond `bytes` copied: 10% of them, at least MIN_MARGIN (R413 a). */
export function spaceMargin(bytes: number): number {
  const min = seamsOn() && bulkSpaceSeams.minMargin !== undefined ? bulkSpaceSeams.minMargin : MIN_MARGIN;
  return Math.max(min, Math.ceil(Math.max(0, bytes) / 10));
}

/** The room kept free beyond each item's files during the run (R413 b). */
export function fileMargin(): number {
  return seamsOn() && bulkSpaceSeams.fileMargin !== undefined ? bulkSpaceSeams.fileMargin : FILE_MARGIN;
}

/** Free bytes on the disk that holds `dir`; Infinity when it cannot tell. */
export function freeRoom(dir: string): Promise<number> {
  return seamsOn() && bulkSpaceSeams.freeSpace ? bulkSpaceSeams.freeSpace(dir) : statfsFree(dir);
}

/**
 * FR-826: whether `place` (this computer's temporary place) lies on another disk than the library at `libraryRoot`.
 * When the system cannot say, they count as one disk, as before.
 */
export async function onAnotherDisk(libraryRoot: string, place: string): Promise<boolean> {
  if (seamsOn() && bulkSpaceSeams.anotherDisk) return bulkSpaceSeams.anotherDisk(libraryRoot, place);
  try {
    const [lib, other] = await Promise.all([fsp.stat(libraryRoot), fsp.stat(place)]);
    return lib.dev !== other.dev;
  } catch {
    return false;
  }
}

/** A size in the interface's style (watch.ts `sizeText`, packages/ui `formatSize`): "300 bytes", "4 kB", "12 MB", "3.2 GB". */
export function sizeWords(bytes: number): string {
  const b = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
  if (b >= 1e9) return `${(b / 1e9).toFixed(1).replace(/\.0$/u, "")} GB`;
  if (b >= 1e6) return `${Math.round(b / 1e6)} MB`;
  if (b >= 1e3) return `${Math.round(b / 1e3)} kB`;
  return b === 0 ? "nothing" : `${b} bytes`;
}

/** `sizeWords` for a room that is needed: the same steps (0.1 GB, 1 MB, 1 kB), but rounded up, never down (R441 c). */
export function sizeWordsUp(bytes: number): string {
  const b = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
  if (b >= 1e9) return `${(Math.ceil(b / 1e8) / 10).toFixed(1).replace(/\.0$/u, "")} GB`;
  if (b >= 1e6) return `${Math.ceil(b / 1e6)} MB`;
  if (b >= 1e3) return `${Math.ceil(b / 1e3)} kB`;
  return b === 0 ? "nothing" : `${b} bytes`;
}

/**
 * R436 c (correcting R413 a): why a batch that copies `copyBytes` (and, for a Zotero local import, a working copy of
 * its database of `dbBytes`) does not fit in `freeBytes`: the room it needs is the files, the database copy and the
 * margin the library keeps free (spaceMargin). `canLink`: the files could be left where they are.
 */
export function fitSentence(copyBytes: number, dbBytes: number, freeBytes: number, canLink: boolean): string {
  const need = copyBytes + dbBytes + spaceMargin(copyBytes);
  const parts = dbBytes > 0 ? `${sizeWords(copyBytes)} of files to copy, a working copy of the Zotero database, and room the library keeps free to work` : `${sizeWords(copyBytes)} of files to copy, and room the library keeps free to work`;
  const start = `This import needs about ${sizeWordsUp(need)} free on the library's disk (${parts}), but only ${sizeWords(freeBytes)} is free.`;
  return canLink ? `${start} Free some space, or choose to leave the files where they are, and start again.` : `${start} Free some space and start again.`;
}

/** R413 b: the note of a batch stopped by a full disk (or a quota). */
export const DISK_FULL_NOTE = "The import stopped because the disk is full. Free some space, then resume the import.";
/**
 * R436 d (correcting R413 c): the note of a batch that stopped with its project refusing every write because a change
 * could not be undone, whatever error stopped it. FR-736: reopening does not finish an undo that a file in the way or a
 * lost copy holds; the library's warning about it says what does. R530: true of every hold (an interrupted change, or one
 * lifted only by opening the library again). Its ending ", then resume the import." is what a resumed run drops it by.
 */
export const RECOVERY_NOTE =
  "The import stopped because this project takes no changes until a problem is resolved. Do what the warning on the library's main screen says, then resume the import.";
/** R436 d: the same after a full disk (or a quota): the change the full disk stopped is the one that could not be undone. */
export const DISK_FULL_UNDONE_NOTE =
  "The import stopped because the disk is full, and its last change could not be undone. Free some space, close and reopen the library, then resume the import.";

/** R413 b: no room for an item's files (FILE_MARGIN kept): the batch stops as for a full disk, before anything of the item is written. */
export class NoRoomError extends Error {
  override name = "NoRoomError";
  readonly code = "ENOSPC";
  constructor() {
    super("not enough free space on the library's disk for the next item's files");
  }
}

/** What a dry run found of a source's files: their total size to be copied, and of it the files the source links in place. */
export interface SpaceEstimate {
  totalBytes: number;
  linkedBytes: number;
}

/** R436 b: how long a dry run is used for the start's check. */
export const SCAN_FRESH_MS = 30 * 60_000;

/** The files and folders approved outside the source (they change what a scan counts), in one canonical form. */
export interface ScanApprovals {
  folders?: string[];
  files?: string[];
  rememberFolders?: string[];
}
const approvalsKey = (ap: ScanApprovals | undefined) =>
  JSON.stringify([[...new Set([...(ap?.folders ?? []), ...(ap?.rememberFolders ?? [])])].sort(), [...new Set(ap?.files ?? [])].sort()]);

/**
 * The latest dry run of each source, by project, kind, location and approvals, with when it was made and the id of the
 * library it was made in (in memory only, never written; R715: dropped when that library closes).
 */
const lastScans = new Map<string, SpaceEstimate & { at: number; libraryId: string }>();
const MAX_REMEMBERED = 64;
const scanKey = (projectId: string, a: Pick<ImportSourceAdapter, "kind" | "location">, ap: ScanApprovals | undefined) =>
  `${projectId}\u0000${a.kind}\u0000${a.location}\u0000${approvalsKey(ap)}`;

/** FR-781: the lock stops already told to drop their project's remembered scans (each told once). */
const forgetAtLock = new WeakSet<AbortSignal>();

/** FR-781: every dry run remembered for the project goes (their keys hold its source's location and approved paths). */
function forgetScans(projectId: string): void {
  const p = `${projectId}\u0000`;
  for (const k of [...lastScans.keys()]) if (k.startsWith(p)) lastScans.delete(k);
}

/**
 * Remembers what a dry run found at `at` (ms, the repo's clock; R413 a, R436 b): a start from the same source then goes by
 * it. FR-781 (R30, R50): nothing of a locked project is kept in memory — `lockStop` is the project's lock stop
 * (FR-769, `Repo.lockStopOf`): a scan whose project is already locked is not remembered, and at the project's lock every
 * scan remembered for it is dropped (a project that is not encrypted has nothing to lock: its stop never ends).
 */
export function rememberScan(
  projectId: string,
  a: Pick<ImportSourceAdapter, "kind" | "location">,
  ap: ScanApprovals | undefined,
  est: SpaceEstimate,
  at: number,
  lockStop: AbortSignal,
  libraryId: string,
): void {
  if (lockStop.aborted) return;
  const k = scanKey(projectId, a, ap);
  lastScans.delete(k);
  lastScans.set(k, { ...est, at, libraryId });
  while (lastScans.size > MAX_REMEMBERED) lastScans.delete(lastScans.keys().next().value!);
  if (!forgetAtLock.has(lockStop)) {
    forgetAtLock.add(lockStop);
    lockStop.addEventListener("abort", () => forgetScans(projectId), { once: true });
  }
}

/** R436 b: the dry run of the same source and approvals made within SCAN_FRESH_MS before `now`; undefined otherwise (no check). */
export function rememberedScan(projectId: string, a: Pick<ImportSourceAdapter, "kind" | "location">, ap: ScanApprovals | undefined, now: number): SpaceEstimate | undefined {
  const s = lastScans.get(scanKey(projectId, a, ap));
  if (!s || now - s.at > SCAN_FRESH_MS || now < s.at) return undefined;
  return { totalBytes: s.totalBytes, linkedBytes: s.linkedBytes };
}

/**
 * R715 (FR-781): a close of a library is at least a lock of every project in it: every dry run remembered in that
 * library goes, whatever its project (the service calls this where the close clears the keys), and with them the stopping
 * notes kept for its batches (FR-701 iii). Another library's stay.
 */
export function forgetLibraryScans(libraryId: string): void {
  for (const [k, v] of [...lastScans]) if (v.libraryId === libraryId) lastScans.delete(k);
  // FR-701 (iii): so do the stopping notes kept for its batches whose record could not be saved.
  forgetUnsavedStops((s) => s.libraryId === libraryId);
}

/**
 * Test seam (R47; FR-781), honoured only when NODE_ENV is "test": the keys of the dry runs remembered for `projectId`
 * (each holds the source's location and the approved folders and files). Anything else: none.
 */
export function rememberedScanKeysOf(projectId: string): string[] {
  if (!seamsOn()) return [];
  return [...lastScans.keys()].filter((k) => k.startsWith(`${projectId}\u0000`));
}

/** A Zotero data folder's location may name another of its libraries (zotero-local.ts): the folder is what comes before. */
export const zoteroDataDir = (location: string) => location.replace(/#library=\d{1,9}$/u, "");

/** R413 a, d: the size of a Zotero local import's database copy (the files copyDatabases copies, with their companions). */
export async function zoteroCopyBytes(dataDir: string): Promise<number> {
  let n = 0;
  for (const name of ["zotero.sqlite", "better-bibtex.sqlite"]) {
    for (const s of ["", "-shm", "-wal", "-journal"]) {
      const st = await fsp.stat(join(dataDir, name + s)).catch(() => null);
      if (st?.isFile()) n += st.size;
    }
  }
  return n;
}

/** R413 b, c: whether an error is a full disk (or quota). R781: it lives in `fs/disk-full.ts`, below the archive layer. */
export { isDiskFull } from "../../fs/disk-full.js";
