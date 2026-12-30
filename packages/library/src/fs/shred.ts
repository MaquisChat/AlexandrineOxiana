/**
 * Overwrite-then-unlink (spec 6.3(5), R90 d): every regular file is overwritten in place with
 * zeros (its full length, flushed to the device with fsync) before it is removed; folders are
 * walked (symbolic links are removed, never followed).
 *
 * This is a best effort, and the destruction certificate says so: on SSDs (wear levelling), on
 * copy-on-write file systems (APFS, Btrfs, ZFS), with snapshots, and in folders a cloud sync
 * client or a backup tool copies, earlier copies of the bytes can survive an overwrite.
 *
 * FR-851: an overwrite acts only on the file that was checked. Every open for an overwrite is the one guarded open
 * (`openChecked`): it does not follow a symbolic link at the last part of the path (O_NOFOLLOW; not on Windows), it does
 * not wait on a FIFO (O_NONBLOCK), and the opened file must be a regular file with the identity the caller's `lstat`
 * found (same inode, and same device except on Windows), else it is closed with nothing written. A walk checks its
 * folder again before each child; after a file's overwrite its name is checked again before it is removed.
 * What this does NOT close (Node has no `openat` or `unlinkat`): a folder in the middle of the path swapped in the
 * moment between two adjacent calls (a check and an open, a check and an unlink), a timed swap there and back, a folder
 * above where a walk starts, Node's own recursive removal (`fsp.rm` with `recursive`), and a hard link to another file
 * renamed in (refused now, but a later pass by name takes it for the app's own: Ruling R906 point 6). One timed swap there
 * and back is named here (Ruling R920 Q-2): a folder renamed away and back around a walk's re-check ends that walk as if
 * it were gone, and a file left in it is then removed without an overwrite by the caller's removal. Only a program of
 * the same user can make these swaps, inside folders only that user can write.
 *
 * FR-833 (round 28): the synchronous twins (`openForOverwriteSync`, `overwriteDetachedSync`) exist for the index's
 * write-ahead log, which is opened before a synchronous SQLite step and written after it. An overwrite through a held
 * handle writes only into a file that no name reaches any more (its link count is 0), and the guarded open refuses a
 * file that has a second name (link count above 1): a file a person reaches through a hard link is never zeroed.
 *
 * FR-828 Part 0 (Ruling R882): a lock opens a work folder's files before it removes their names
 * (`holdTreeForOverwriteSync`) and zeroes them after it has answered (`overwriteDetached`); only a file no name reaches
 * is written.
 */
import { closeSync, constants, fstat, fstatSync, fsync, fsyncSync, lstatSync, openSync, readdirSync, write, writeSync, type BigIntStats } from "node:fs";
import * as fsp from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const CHUNK = 1024 * 1024;

/** Read and write; never through a symbolic link at the last part (where the system has the flag); never waiting on a FIFO. */
const OVERWRITE_FLAGS = constants.O_RDWR | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/** A file's identity as an exact (bigint) `lstat` gave it. */
export interface FileId {
  dev: bigint;
  ino: bigint;
}

/**
 * What was found at a path is not what was checked there (a link at the last part, another file, a folder that is no
 * longer the walked one). Internal: it carries no system code, so a person is never shown words of its own for it.
 */
export class NotTheCheckedFile extends Error {
  constructor(readonly kind: "link" | "other" | "folder") {
    super("the file found is not the one checked");
    this.name = "NotTheCheckedFile";
  }
}

/**
 * Whether `st` is the file `id` names. Windows (Ruling R918 Q1): the inode (file id) alone, as the device number of a
 * by-name and a by-handle answer may come from different structures; a rename cannot cross volumes there.
 */
export function sameFile(st: { dev: bigint; ino: bigint }, id: FileId): boolean {
  return st.ino === id.ino && (process.platform === "win32" || st.dev === id.dev);
}

/** Test seam: overwriting fails for the paths it matches (as an I/O error would). */
export const shredSeams: { failFor?: (path: string) => boolean } = {};

/** Overwrites the whole length of the file open at `fh` with zeros and flushes it to the device (fsync); does not close it. */
export async function overwriteThrough(fh: fsp.FileHandle): Promise<void> {
  const { size } = await fh.stat();
  const zeros = Buffer.alloc(Math.min(CHUNK, Math.max(size, 1)));
  for (let off = 0; off < size; ) {
    const n = Math.min(zeros.length, size - off);
    off += (await fh.write(zeros, 0, n, off)).bytesWritten;
  }
  await fh.sync();
}

/** The one guarded open (see the module comment): the regular file `seen` names, opened for writing, or `NotTheCheckedFile`. */
async function openChecked(path: string, seen: FileId): Promise<fsp.FileHandle> {
  let fh: fsp.FileHandle;
  try {
    fh = await fsp.open(path, OVERWRITE_FLAGS);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ELOOP") throw new NotTheCheckedFile("link");
    throw err;
  }
  const st = await fh.stat({ bigint: true }).catch(async (err: unknown) => {
    await fh.close();
    throw err;
  });
  if (!st.isFile() || !sameFile(st, seen)) {
    await fh.close();
    throw new NotTheCheckedFile("other");
  }
  return fh;
}

/**
 * Opens the file at `path` for an overwrite through the handle (`overwriteThrough`), e.g. before it is replaced by a
 * rename (FR-833, R874 2). `seen` is the identity of the caller's own `lstat` of `path` (`{ bigint: true }`): the opened
 * file must be that regular file (FR-851). The seam `failFor` makes the open fail, before anything is opened.
 */
export async function openForOverwrite(path: string, seen: FileId): Promise<fsp.FileHandle> {
  if (shredSeams.failFor?.(path)) throw new Error("simulated overwrite failure");
  return openChecked(path, seen);
}

/**
 * The synchronous guarded open for an overwrite (FR-833 round 28): the regular file at `path`, opened as `openChecked`
 * opens it, with exactly one name (link count 1). Undefined when the seam `failFor` matches, the path is absent or not a
 * regular file, the open fails (a symbolic link at the last part included), or the opened file is not the one checked
 * or has a second name (closed with nothing written). Never throws.
 */
export function openForOverwriteSync(path: string): number | undefined {
  if (shredSeams.failFor?.(path)) return undefined;
  let seen;
  try {
    seen = lstatSync(path, { bigint: true });
  } catch {
    return undefined;
  }
  if (!seen.isFile()) return undefined;
  let fd: number;
  try {
    fd = openSync(path, OVERWRITE_FLAGS);
  } catch {
    return undefined;
  }
  try {
    const st = fstatSync(fd, { bigint: true });
    if (st.isFile() && sameFile(st, seen) && st.nlink === 1n) return fd;
  } catch {
    // refused below
  }
  try {
    closeSync(fd);
  } catch {
    // nothing was written
  }
  return undefined;
}

/**
 * Overwrites with zeros (its whole length, then fsync) the file open at `fd`, only when no name reaches it any more
 * (link count 0): true when written, false when a name still reaches it (nothing written). Does not close `fd`. An I/O
 * error is thrown (the caller catches it).
 */
export function overwriteDetachedSync(fd: number): boolean {
  const st = fstatSync(fd, { bigint: true });
  if (st.nlink !== 0n) return false;
  const size = Number(st.size);
  const zeros = Buffer.alloc(Math.min(CHUNK, Math.max(size, 1)));
  for (let off = 0; off < size; ) {
    const n = Math.min(zeros.length, size - off);
    off += writeSync(fd, zeros, 0, n, off);
  }
  fsyncSync(fd);
  return true;
}

/** How many folders below its start a lock's walk goes down (a deeper folder is not walked: counted as plain). */
const HOLD_DEPTH = 16;

/** FR-891: a regular file a lock's hold did not hold, as the walk's own `lstat` saw it (its identity, change time and size). */
export interface NotHeldFile extends FileId {
  path: string;
  ctimeNs: bigint;
  size: bigint;
}

/**
 * FR-828 Part 0 (Ruling R882): inside a lock, BEFORE the names are removed, the regular files under `path` are opened
 * through the guarded open (`openForOverwriteSync`: no link followed, the file checked is the file opened, one name only),
 * the LARGEST first, at most `cap` of them (so that a large decrypted copy is never among the files only deleted). The
 * walk never follows a symbolic link (`lstat`); a link, a FIFO or a socket is skipped (the removal takes it). `plain`
 * counts the regular files not held (refused by the open, or over the cap) and the folders too deep to walk. Synchronous;
 * never throws (a descriptor already opened is closed when something fails). On Windows nothing is opened (B19).
 * FR-891: `notHeld` lists every regular FILE counted in `plain` (never a folder too deep: seeing that folder again says
 * nothing of the files below it), and `root` is the identity of `path` when the walk found a folder there (undefined
 * for a single file or a missing path). With them the caller can see, after its removal, which of those files the
 * removal LEFT under their names (`stillNamedSync`): such a file was not deleted and is not counted as deleted.
 * The walk is not bounded in the number of entries: it reads every entry of the folder to sort by size, also beyond the
 * cap (measured: about 126 ms more for 20 000 files; listed for later). A folder inside the work folder that another
 * program of the same user swaps for a link, between the walk and the open, can make the hold open a file outside the
 * work folder; that file is never written (its link count is not 0 at the write) and is closed at the bound.
 */
export function holdTreeForOverwriteSync(path: string, cap: number): { fds: number[]; plain: number; notHeld: NotHeldFile[]; root?: FileId } {
  if (process.platform === "win32") return { fds: [], plain: 0, notHeld: [] };
  const files: NotHeldFile[] = [];
  let plain = 0;
  let root: FileId | undefined;
  const walk = (p: string, depth: number): void => {
    let st;
    try {
      st = lstatSync(p, { bigint: true, throwIfNoEntry: false });
    } catch {
      return;
    }
    if (st === undefined) return;
    if (st.isFile()) {
      files.push({ path: p, size: st.size, dev: st.dev, ino: st.ino, ctimeNs: st.ctimeNs });
      return;
    }
    if (!st.isDirectory()) return;
    if (depth === 0) root = { dev: st.dev, ino: st.ino };
    if (depth > HOLD_DEPTH) {
      plain++;
      return;
    }
    let names: string[];
    try {
      names = readdirSync(p);
    } catch {
      return;
    }
    for (const name of names) walk(join(p, name), depth + 1);
  };
  const listed = (f: NotHeldFile): NotHeldFile => ({ path: f.path, dev: f.dev, ino: f.ino, ctimeNs: f.ctimeNs, size: f.size });
  const fds: number[] = [];
  const notHeld: NotHeldFile[] = [];
  try {
    walk(path, 0);
    files.sort((a, b) => (a.size === b.size ? 0 : a.size > b.size ? -1 : 1));
    for (const f of files) {
      const fd = fds.length < cap ? openForOverwriteSync(f.path) : undefined;
      if (fd === undefined) {
        plain++;
        notHeld.push(listed(f));
      } else fds.push(fd);
    }
    return { fds, plain, notHeld, root };
  } catch {
    // Not reached as the code stands (the walk and the guarded open catch their own errors), and not tested.
    for (const fd of fds.splice(0)) {
      try {
        closeSync(fd);
      } catch {
        // nothing was written through it
      }
    }
    return { fds: [], plain: plain + files.length, notHeld: files.map(listed), root };
  }
}

/**
 * FR-891: how many of the files a lock's hold did not hold (`notHeld`, with the folder `root` it walked at `path`) are
 * STILL THERE after the caller's removal. A file counts only when it is positively seen: `path` is still the same
 * folder, and the file's own path answers a regular file with the identity, the change time AND the size the walk saw
 * (FR-1310 (3): the size comes from the same `lstat`, no further call). Anything
 * else counts nothing (so the caller goes on counting it as deleted): absent, an `lstat` that throws, another file under
 * the name, the same file changed since, a work path that is now a file or another folder, no root. A work path that
 * was a single file is never looked at: a file removed and an empty one made at once at the same path gets the same
 * inode number (measured on ext4), and that is exactly what the lock's held place does. The change time and the size
 * guard the same inside a folder that stays; they are not proof (the system's clock for the change time is coarse, a few
 * milliseconds, and a file made again inside one tick with the same size is not told apart). Synchronous;
 * never throws. Cost: nothing when every file was held or there is no root; else one `lstat` of `path`, and one per
 * listed file only when the folder is still there (the removal failed or left something). That look is not bounded in
 * the number of files (measured: about 41 ms for 19 936 files over a cap of 64, beside 75 to 110 ms for the hold itself).
 * Limits, where a file left stays counted as deleted (as before FR-891; never the other way, but for the reused number above: a file made again in a folder that stays, inside one tick and with the same size): a file with two names
 * INSIDE the folder, of which the removal took one (taking a name moves the file's change time); a file with a second
 * name outside whose outside name went; a file touched since the walk; a work path that is a single file.
 */
export function stillNamedSync(path: string, root: FileId | undefined, notHeld: readonly NotHeldFile[]): number {
  if (root === undefined || notHeld.length === 0) return 0;
  try {
    const top = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    if (top === undefined || !top.isDirectory() || !sameFile(top, root)) return 0;
  } catch {
    return 0;
  }
  let still = 0;
  for (const f of notHeld) {
    try {
      const st = lstatSync(f.path, { bigint: true, throwIfNoEntry: false });
      if (st !== undefined && st.isFile() && sameFile(st, f) && st.ctimeNs === f.ctimeNs && st.size === f.size) still++;
    } catch {
      // not seen: stays counted as deleted
    }
  }
  return still;
}

const fstatAsync = promisify(fstat);
const writeAsync = promisify(write);
const fsyncAsync = promisify(fsync);

/** FR-886: a file with holes was not zeroed, because the disk has no room for the blocks the zeros would take. */
export class NoRoomToZero extends Error {
  override name = "NoRoomToZero";
}

/**
 * FR-886: the room kept free beyond what the zeros would newly take (64 MB), so that the library's other writes on
 * that disk go on while the zeros are written.
 */
export const ZERO_ROOM_MARGIN = 64 * 1024 * 1024;

/**
 * FR-886: whether zeros over the whole size of the file `st` describes fit on its disk. What the zeros would newly
 * take is the size less what the file holds now (`blocks`, in units of 512 bytes); a file that holds its whole size
 * already (no holes, or its room reserved ahead) fits without the question. `free` is asked only otherwise; a question
 * that fails or answers no number, or a number below zero (no disk has that), counts as "cannot tell", and that fits
 * (as Infinity does).
 */
async function roomToZero(st: BigIntStats, free: () => Promise<number>): Promise<boolean> {
  const growth = st.size - st.blocks * 512n;
  if (growth <= 0n) return true;
  let room: unknown;
  try {
    room = await free();
  } catch {
    return true;
  }
  if (typeof room !== "number" || Number.isNaN(room) || room < 0) return true;
  return Number(growth) + ZERO_ROOM_MARGIN <= room;
}

/**
 * FR-828 Part 0: the asynchronous twin of `overwriteDetachedSync` (a decrypted recording can be gigabytes: the zeros go
 * through the thread pool in 1 MB writes, never blocking the service). Zeros over the size found NOW, then fsync, only
 * when no name reaches the file (link count 0): true when written, false when a name still reaches it (nothing written).
 * Does not close `fd`. An I/O error is thrown (the caller counts it).
 *
 * FR-886: the zeros are written over the file's whole size, so a file with holes takes real space while it is zeroed.
 * With `free` (the free bytes of the disk the file is on; Infinity when that cannot be told), a file whose holes, plus
 * ZERO_ROOM_MARGIN, do not fit in the free space is left un-overwritten: nothing is written and `NoRoomToZero` is
 * thrown (the caller counts it as only deleted; its name is gone, its blocks are freed at the close, their content
 * stays on the disk until reused, as for a file over the hold's cap). Before it refuses it syncs the file and looks a
 * second time (a file system that allots blocks late can report too few for a file just written); a file that fits at
 * the first look is not synced before its zeros. Without `free` nothing is compared. Limits: the free space is read
 * just before the zeros, so another writer can still take the room (then the write fails, as before). Any file system
 * that reports fewer blocks than a file's size for a file without holes (one that compresses, keeps small files inside
 * the inode, counts blocks late even after a sync, or reports none) makes that file look sparse: there, and only when
 * less than the file's size plus the margin is free, a file that would have been zeroed is left un-overwritten. A file
 * system that copies on write may need new room even for a file without holes; that is not looked at.
 *
 * On macOS Node's fsync asks for F_FULLFSYNC (the drive's own cache is flushed too); where the file system refuses
 * that, it falls back to F_BARRIERFSYNC and then to a plain fsync, after which the zeros can stay in the drive's cache
 * for a moment.
 */
export async function overwriteDetached(fd: number, free?: () => Promise<number>): Promise<boolean> {
  let st = await fstatAsync(fd, { bigint: true });
  if (st.nlink !== 0n) return false;
  if (free && !(await roomToZero(st, free))) {
    await fsyncAsync(fd);
    st = await fstatAsync(fd, { bigint: true });
    if (st.nlink !== 0n) return false;
    if (!(await roomToZero(st, free))) throw new NoRoomToZero("no room for the zeros");
  }
  const size = Number(st.size);
  const zeros = Buffer.alloc(Math.min(CHUNK, Math.max(size, 1)));
  for (let off = 0; off < size; ) {
    const n = Math.min(zeros.length, size - off);
    const { bytesWritten } = await writeAsync(fd, zeros, 0, n, off);
    if (bytesWritten <= 0) throw new Error("nothing was written");
    off += bytesWritten;
  }
  await fsyncAsync(fd);
  return true;
}

/** True when no name reaches the file open at `fh` any more (link count 0). */
export async function hasNoName(fh: fsp.FileHandle): Promise<boolean> {
  return (await fh.stat({ bigint: true })).nlink === 0n;
}

/** Overwrites the regular file `seen` names at `path` and closes it (the close comes before any removal). */
async function overwriteFile(path: string, seen: FileId): Promise<void> {
  const fh = await openChecked(path, seen);
  try {
    await overwriteThrough(fh);
  } finally {
    await fh.close();
  }
}

/** The folder at `path` is still the one walked (`id`), else `NotTheCheckedFile("folder")`; an lstat error is thrown as it is. */
export async function folderStill(path: string, id: FileId): Promise<void> {
  const st = await fsp.lstat(path, { bigint: true });
  if (!st.isDirectory() || !sameFile(st, id)) throw new NotTheCheckedFile("folder");
}

/** An answer that means the path is gone, or is no longer a folder (a lock's empty file took its place): nothing to do. */
const goneOrFile = (err: unknown) => {
  const code = (err as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
};
/** An answer of `rmdir` that means something is (again) inside the folder. */
const notEmpty = (err: unknown) => {
  const code = (err as NodeJS.ErrnoException).code;
  return code === "ENOTEMPTY" || code === "EEXIST";
};
/** Without a bound of time: the passes a removal makes, and the walks `shredPath` makes of a folder. */
const HELD_PASSES = 2;

/** Whether `lstat` (links not followed) still shows at `path` the folder `id` names: false when the path is gone, is not a directory, or has another identity. Another error is thrown. */
async function stillTheFolder(path: string, id: FileId): Promise<boolean> {
  let st;
  try {
    st = await fsp.lstat(path, { bigint: true });
  } catch (err) {
    if (goneOrFile(err)) return false;
    throw err;
  }
  return st.isDirectory() && sameFile(st, id);
}

/**
 * FR-868 (round 29 Part 3, ruling M-1): removes a folder that may be a HELD PLACE's own path without ever removing that
 * path recursively; nothing is REMOVED through something put at the path (at most its names are read): what is inside is
 * removed, then the folder itself with `rmdir`, which cannot remove a file and does not follow a link. `id` is the identity the
 * caller checked. Right before each entry's removal and right before the `rmdir`, `lstat` must show a directory with that
 * identity; if the path is gone, is not a directory, or has another identity, this returns with nothing more touched
 * (what is there is not the folder walked: a link, a pipe or another folder is not ours and is left; a stray under
 * `.tmp` is taken by the sweep at the next opening). Between a check and the step it guards a swap is still possible (a
 * removal by path cannot close that); the checks close the long windows (a file's overwrite, a wait). At `rmdir`'s
 * answers: the path is gone or has become a file (a lock's empty file put there meanwhile): done. The folder is not empty
 * (something wrote into it meanwhile): what is inside is removed again, until `untilMs` (a Date.now() time), or for one
 * pass more when no bound is given; then the removal has failed (thrown). Pinned by tests T1, T2 and T5.
 */
export async function removeHeldFolder(path: string, id: FileId, untilMs?: number): Promise<void> {
  for (let pass = 1; ; pass++) {
    let names: string[];
    try {
      names = await fsp.readdir(path);
    } catch (err) {
      if (goneOrFile(err)) return;
      throw err;
    }
    for (const name of names) {
      if (!(await stillTheFolder(path, id))) return;
      try {
        await fsp.rm(join(path, name), { recursive: true, force: true });
      } catch (err) {
        if (!goneOrFile(err)) throw err;
      }
    }
    if (!(await stillTheFolder(path, id))) return;
    try {
      await fsp.rmdir(path);
      return;
    } catch (err) {
      if (goneOrFile(err)) return;
      if (!notEmpty(err) || (untilMs === undefined ? pass >= HELD_PASSES : Date.now() >= untilMs)) throw err;
    }
  }
}

/**
 * Overwrites and removes the file or folder at `path` (missing: nothing to do). `expect`, when given, is the identity
 * found when the path was collected: what is at the path now must be that (FR-851, a destruction's stray copies).
 * Stops at its first failure, unless `carryOn` is given (FR-837, Ruling R892: its one caller is the overwrite of a work
 * folder a destruction set aside, `destroyAside` and its owner's tries in destroy-jobs.ts): then a folder's walk goes on
 * past a child that failed, every other child is overwritten and removed, and the first failure is thrown at the end
 * with the folder left in place. A folder that is no longer the one walked still ends the walk at once.
 * FR-868 (ruling M-1): the last removal of a folder is a plain `rmdir`, never a recursive removal (it cannot follow a
 * link put at the path, nor remove a lock's empty file put there). Gone, or no longer a folder (ENOENT, ENOTDIR): done,
 * nothing touched. Something written into the folder during the walk (ENOTEMPTY, EEXIST): the folder is walked again by
 * this same checked walk, then `rmdir` again; at most two walks in all, after which that answer is thrown. Any other
 * answer is thrown at once. A walk after the first begins with the folder's check, before it reads the names: a missing
 * name ends it quietly (as in the first walk), and a folder that is no longer the one walked is `NotTheCheckedFile`.
 * Pinned by tests T3, T4 and T8, and the N-1 and N-2 tests.
 */
export async function shredPath(path: string, expect?: FileId, opts: { carryOn?: boolean } = {}): Promise<void> {
  let st;
  try {
    st = await fsp.lstat(path, { bigint: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    throw err;
  }
  if (expect !== undefined && !sameFile(st, expect)) throw new NotTheCheckedFile("other");
  if (st.isDirectory()) {
    for (let walk = 1; ; walk++) {
      let failed = false;
      let first: unknown;
      if (walk > 1) {
        try {
          await folderStill(path, st);
        } catch (err) {
          // Gone since the last rmdir (a lock took it, or another program removed it): nothing has failed in this walk.
          if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
          throw err;
        }
      }
      for (const name of await fsp.readdir(path)) {
        try {
          await folderStill(path, st);
        } catch (err) {
          // The folder's name is gone (removed by another program): its walk ends here, as at the start (a missing name follows nothing).
          if ((err as NodeJS.ErrnoException).code === "ENOENT") {
            if (failed) throw first;
            return;
          }
          throw err;
        }
        if (!opts.carryOn) {
          await shredPath(join(path, name));
          continue;
        }
        try {
          await shredPath(join(path, name), undefined, opts);
        } catch (err) {
          if (!failed) first = err;
          failed = true;
        }
      }
      if (failed) throw first;
      // FR-868 (M-1): the last removal is a plain rmdir (it neither follows a link put at the path nor removes a file).
      try {
        await fsp.rmdir(path);
        return;
      } catch (err) {
        if (goneOrFile(err)) return;
        if (!notEmpty(err) || walk >= HELD_PASSES) throw err;
      }
    }
  }
  if (shredSeams.failFor?.(path)) throw new Error("simulated overwrite failure");
  if (st.isFile()) {
    await overwriteFile(path, st);
    // After a long overwrite, the name must still be that file before it is removed (a folder above it swapped meanwhile).
    let now;
    try {
      now = await fsp.lstat(path, { bigint: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
      throw err;
    }
    if (!now.isFile() || !sameFile(now, st)) throw new NotTheCheckedFile("other");
  }
  await fsp.rm(path, { force: true });
}
