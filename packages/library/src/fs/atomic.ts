/**
 * Crash-safe file writes: write to `<dest>.tmp-<random>` in the same
 * directory, fsync it, rename over the destination, then fsync the directory
 * (best effort). A crash leaves either the old file or the new one, plus at
 * worst a stray temp file beside it: inside a library, the roll-back of the
 * change that named the destination removes it (`removeTempFilesOf`, FR-784).
 */
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { createReadStream } from "node:fs";
import * as fsp from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { Transform, type Readable } from "node:stream";
import { SimulatedCrash } from "../repo/seams.js";
import { SourceAbandonedError, abandonable, noteAbandonedRead, stallWatch, stallable } from "./source-stop.js";

/** The random part of a temporary file's name, in bytes (twice as many lowercase hex digits). */
const TEMP_RANDOM_BYTES = 8;
/** The suffix every writer here gives its temporary file, `.tmp-` and the hex digits: the one pattern the sweep matches. */
const TEMP_SUFFIX = new RegExp(`^\\.tmp-[0-9a-f]{${TEMP_RANDOM_BYTES * 2}}$`, "u");

/** The temporary name the writers here give a file on its way to `dest`: `<dest>.tmp-<16 hex>` (`isTempNameOf`). */
export function tempPathFor(dest: string): string {
  return `${dest}.tmp-${randomBytes(TEMP_RANDOM_BYTES).toString("hex")}`;
}

/** Whether `name` is the name of a temporary file the writers here make for a destination named `destName` (FR-784). */
export function isTempNameOf(name: string, destName: string): boolean {
  return name.startsWith(destName) && TEMP_SUFFIX.test(name.slice(destName.length));
}

/** Test seam (R47): a SimulatedCrash is the process dying there, so the temporary file stays, as a kill leaves it. */
const killedThere = (err: unknown): boolean => process.env.NODE_ENV === "test" && err instanceof SimulatedCrash;

async function fsyncDir(dir: string): Promise<void> {
  // Not supported on every platform (e.g. Windows); the rename is still atomic.
  let fh: fsp.FileHandle | undefined;
  try {
    fh = await fsp.open(dir, "r");
    await fh.sync();
  } catch {
    // best effort
  } finally {
    await fh?.close().catch(() => {});
  }
}

async function removeQuietly(path: string): Promise<void> {
  try {
    await fsp.unlink(path);
  } catch {
    // already gone, or we are crashing anyway
  }
}

const RETRY_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
const RETRY_DELAYS_MS = [20, 40, 80, 160, 320];

/**
 * Windows rename retry. Antivirus scanners, indexers and sync clients briefly
 * hold files open there, making rename fail with EPERM/EACCES/EBUSY. We retry
 * up to 5 times (20 → 320 ms backoff, ~620 ms in all), only on win32 or when a
 * test sets `force`. Elsewhere those codes are real permission errors. Also
 * used for directory renames (trash, rollback, project staging), and for reading
 * the anchors file (`readMaybeWithRetry`, FR-732 2).
 */
export const _renameRetry = {
  force: false,
  sleep: (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** Runs `op`, trying again on a file briefly held by another program, as above (the one wait-and-retry). */
async function withHeldFileRetry<T>(op: () => Promise<T>): Promise<T> {
  const retry = process.platform === "win32" || _renameRetry.force;
  for (let attempt = 0; ; attempt++) {
    try {
      return await op();
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? "";
      const delay = RETRY_DELAYS_MS[attempt];
      if (!retry || !RETRY_CODES.has(code) || delay === undefined) throw err;
      await _renameRetry.sleep(delay);
    }
  }
}

/** Package-internal: a temporary output can lose permission to write while awaiting I/O (FR-969). */
export const checkWrite = Symbol("checkWrite");
/** FR-1151: awaited once, directly before the file goes to its place. A throw leaves the place as it was. */
export const beforePlace = Symbol("beforePlace");
interface AsyncWriteGuard {
  [beforePlace]?: () => Promise<void>;
  [checkWrite]?: () => void;
}
/**
 * Package-internal (FR-1291 (1)): a synchronous check for the writers of one small file, called once the temporary
 * file is written, synced and closed. Nothing is awaited between its return and the start of the rename, so a
 * comparison made in it is as late as a comparison can be made without a lock. A throw leaves the place as it was,
 * removes the temporary file and comes out of the save as it is. Where the rename is tried again (Windows) it is
 * called before each attempt; the rename is not synchronous there, so more time stays open after it.
 */
export const beforePlaceSync = Symbol("beforePlaceSync");
interface SyncPlaceGuard {
  [beforePlaceSync]?: () => void;
}

export async function renameWithRetry(from: string, to: string, check?: () => void): Promise<void> {
  await withHeldFileRetry(() => {
    check?.();
    return fsp.rename(from, to);
  });
}

/**
 * Reads a whole file, or null when there is none, with the same retry as `renameWithRetry` for a file briefly held
 * by another program (FR-732 2: the anchors file, which a scanner or sync client may hold while an export reads it).
 */
export async function readMaybeWithRetry(path: string): Promise<Buffer | null> {
  try {
    return await withHeldFileRetry(() => fsp.readFile(path));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

async function commit(tmp: string, dest: string, check?: () => void): Promise<void> {
  await renameWithRetry(tmp, dest, check);
  await fsyncDir(dirname(dest));
}

/** Applies `mode` to an open temp file before it is renamed into place (ignored on Windows). */
async function applyMode(fh: fsp.FileHandle, mode: number | undefined): Promise<void> {
  if (mode === undefined || process.platform === "win32") return;
  await fh.chmod(mode);
}

export interface WriteOptions {
  /** POSIX permission bits for the file, e.g. 0o600 for key files. Ignored on Windows. */
  mode?: number;
}

/** Atomically replaces `path` with `data`. */
export async function writeFileAtomic(
  path: string,
  data: Uint8Array | string,
  opts: WriteOptions & AsyncWriteGuard & SyncPlaceGuard = {},
): Promise<void> {
  const check = opts[checkWrite];
  const place = opts[beforePlaceSync];
  // Before each attempt of the rename: the writer's own check first, then the check of the place (FR-1291 (1)).
  const atRename = place
    ? () => {
        check?.();
        place();
      }
    : check;
  const tmp = tempPathFor(path);
  // If the exclusive open fails, the temp path is not ours: never unlink it.
  check?.();
  const fh = await fsp.open(tmp, "wx", opts.mode);
  try {
    try {
      await applyMode(fh, opts.mode);
      check?.();
      await fh.writeFile(data);
      await fh.sync();
    } finally {
      await fh.close();
    }
    await opts[beforePlace]?.();
    await commit(tmp, path, atRename);
  } catch (err) {
    await removeQuietly(tmp);
    throw err;
  }
}

/**
 * `writeFileAtomic`, synchronously: for small bookkeeping files written on every step of a
 * transaction (the write-ahead marker), where a thread-pool round trip per call costs more than the
 * write itself. Same guarantees: temp file, fsync, rename, directory fsync (best effort).
 */
export function writeFileAtomicSync(path: string, data: Uint8Array | string, opts: WriteOptions & SyncPlaceGuard = {}): void {
  if (process.platform === "win32" || _renameRetry.force) {
    // The Windows retry needs to wait between attempts: keep the asynchronous path's behaviour.
    // Asked before the temporary file is made, so that nothing is left beside the destination (FR-1320).
    throw new SyncRenameUnavailable();
  }
  const tmp = tempPathFor(path);
  const fd = fs.openSync(tmp, "wx", opts.mode);
  try {
    try {
      // Never on Windows (see above), so the mode can always be set on the open file.
      if (opts.mode !== undefined) fs.fchmodSync(fd, opts.mode);
      fs.writeFileSync(fd, data);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    opts[beforePlaceSync]?.();
    fs.renameSync(tmp, path);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      // already gone
    }
    throw err;
  }
  try {
    const dfd = fs.openSync(dirname(path), "r");
    try {
      fs.fsyncSync(dfd);
    } finally {
      fs.closeSync(dfd);
    }
  } catch {
    // best effort
  }
}

class SyncRenameUnavailable extends Error {}

/**
 * Writes `path` atomically, synchronously where the platform allows (see writeFileAtomicSync),
 * else through writeFileAtomic (Windows: rename retries).
 */
export async function writeSmallFileAtomic(path: string, data: Uint8Array | string, opts: WriteOptions & AsyncWriteGuard & SyncPlaceGuard = {}): Promise<void> {
  if (process.platform === "win32" || _renameRetry.force) return writeFileAtomic(path, data, opts);
  await opts[beforePlace]?.();
  writeFileAtomicSync(path, data, opts);
}

export interface CopyOptions {
  /**
   * Optional transformation of the content on its way to disk (e.g.
   * `r => r.pipe(encryptStream(key, keyId))`). It receives the plaintext
   * stream and returns the stream to write; it must consume all of `r`.
   */
  transform?: (r: Readable) => Readable;
  /**
   * Optional decoding of the source before it is hashed (e.g. `r => r.pipe(decryptStream(getKey))`
   * for a source already in the library's encrypted format): the SHA-256 and byte count are then of
   * the decoded content.
   */
  decode?: (r: Readable) => Readable;
  /** Open the source with O_NOFOLLOW where the platform has it: a symbolic link there fails (ELOOP). */
  noFollow?: boolean;
  /** POSIX permission bits for `dest`, e.g. 0o600. Ignored on Windows. */
  mode?: number;
  /**
   * FR-780 (R715): a stop asked of the change this copy is made for (a lock, the library's close, the caller's own).
   * Once it has aborted (or when it already has), the copy is given up — SourceAbandonedError, the temporary file
   * removed — only when the source has given nothing for SOURCE_STALL_MS; every chunk re-arms the limit, so a copy
   * that keeps answering, however slowly, finishes. Without an abort there is no limit at all.
   */
  stop?: AbortSignal;
}

/**
 * Atomically copies `src` to `dest`, optionally through `transform`.
 * Returns the SHA-256 (hex) and byte count of the source content, i.e. the
 * plaintext when `transform` encrypts, and `storedSha256`, the SHA-256 of the
 * bytes as written to `dest`, hashed as they are written.
 */
export async function copyFileAtomic(
  src: string,
  dest: string,
  opts: CopyOptions & AsyncWriteGuard = {},
): Promise<{ sha256: string; bytes: number; storedSha256: string }> {
  // R454: every stream below is made, given its error listeners and consumed with NO `await` in between. The source
  // starts reading (and failing: a missing file, a lock, a damaged or foreign file) as soon as it is made; an `await`
  // there lets that error arrive with no listener — an uncaught exception, which stops the service — and leaves the
  // copy waiting for ever on a stream that is already dead. So both files are opened and the mode applied first.
  const tmp = tempPathFor(dest);
  const check = opts[checkWrite];
  const stop = opts.stop;
  // With noFollow, the source is opened first, without following a link at its path (ELOOP). The open is a read of the
  // source: given up under a stop that has run out its limit, and a handle that arrives late is closed (FR-780).
  const nf = opts.noFollow ? fs.constants.O_NOFOLLOW : undefined;
  const srcFh = nf ? await stallable(stop, "open", src, () => fsp.open(src, fs.constants.O_RDONLY | nf), { onLate: (h) => h.close() }) : undefined;
  /** Set once the copy has been given up (FR-780): the source handle's close is then started and never awaited. */
  let abandoned: SourceAbandonedError | undefined;
  let fh: fsp.FileHandle | undefined;
  try {
    check?.();
    fh = await fsp.open(tmp, "wx", opts.mode);
    await applyMode(fh, opts.mode);
    // The test seam of a held copy (R47), here so that a temporary file exists when it is given up.
    await stallable(stop, "copy", src, async () => {});
  } catch (err) {
    if (err instanceof SourceAbandonedError) abandoned = err;
    await fh?.close().catch(() => {});
    if (abandoned) void srcFh?.close().catch(() => {});
    else await srcFh?.close().catch(() => {});
    if (fh && !killedThere(err)) await removeQuietly(tmp); // a failed exclusive open made no temp file (it may be another's)
    throw err;
  }
  const hash = createHash("sha256");
  /** Of the bytes as written to `dest` (after `transform`), in the same pass (R519 (2)): differs from `hash` when encrypting. */
  const stored = createHash("sha256");
  let bytes = 0;
  // FR-780: the stall limit, armed only once `stop` has aborted and re-armed by every chunk the source gives. R742 I1:
  // while the loop awaits its own write (`ownWrite()` … `nextRead()`) no limit runs — a running one is cleared — and the
  // write's return arms the full SOURCE_STALL_MS again, so a slow library disk is never taken for a source that stopped.
  // (That write is awaited here, outside any race: a write that never returns holds the copy whatever the limit does.)
  const watch = stallWatch(stop, () => {
    abandoned = new SourceAbandonedError(stop!.reason, "copy");
    // A destroyed read stream does not end while its read is in flight (it closes its descriptor when that read
    // returns), so the copy's own streams are destroyed: the `for await` below rejects at once.
    const r = raw;
    noteAbandonedRead(src, r ? new Promise<void>((done) => (r.closed ? done() : r.once("close", () => done()))) : Promise.resolve());
    hasher.destroy(abandoned);
    out.destroy(abandoned);
  }, src);
  const hasher = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      watch.progress();
      hash.update(chunk);
      bytes += chunk.length;
      cb(null, chunk);
    },
  });
  let raw: Readable | undefined;
  let source: Readable | undefined;
  let out: Readable = hasher;
  try {
    // From here to the `for await`, nothing awaits (R454).
    const r = srcFh ? srcFh.createReadStream() : createReadStream(src);
    raw = r;
    // `raw` has its listener before `decode` is called (R455), so even a `decode` that throws leaves nothing
    // uncaught. `pipe` does not forward errors; this does: to the decoded stream once there is one, else the hasher.
    r.on("error", (err: Error) => (source !== undefined && source !== r ? source : hasher).destroy(err));
    const s = opts.decode ? opts.decode(r) : r;
    source = s;
    if (s !== r) s.on("error", (err: Error) => hasher.destroy(err));
    const hashed = s.pipe(hasher);
    out = opts.transform ? opts.transform(hashed) : hashed;
    if (out !== hashed) hashed.on("error", (err) => out.destroy(err));
    for await (const chunk of out as AsyncIterable<Uint8Array>) {
      if (abandoned) throw abandoned;
      stored.update(chunk);
      // R735 3, R742 I1: the copy's own write to the library's disk is not the source's silence (the report, the limit).
      watch.ownWrite();
      for (let off = 0; off < chunk.length; ) {
        check?.();
        off += (await fh.write(chunk, off)).bytesWritten;
      }
      watch.nextRead();
    }
    if (abandoned) throw abandoned;
    if (!hasher.writableFinished) {
      throw new Error("copyFileAtomic: transform did not consume the whole source");
    }
    watch.dispose();
    await fh.sync();
    await fh.close();
    fh = undefined;
    await opts[beforePlace]?.();
    await commit(tmp, dest, check);
    return { sha256: hash.digest("hex"), bytes, storedSha256: stored.digest("hex") };
  } catch (err) {
    watch.dispose();
    raw?.destroy();
    source?.destroy();
    hasher.destroy();
    out.destroy();
    await fh?.close().catch(() => {});
    // A source handle with a read in flight closes only once that read returns: when the copy was given up, its close
    // is started and not awaited (the read may never answer).
    if (abandoned) void srcFh?.close().catch(() => {});
    else await srcFh?.close().catch(() => {});
    await removeQuietly(tmp);
    throw abandoned ?? err;
  }
}

/**
 * The SHA-256 and byte count of a source file (FR-780, R715). With a `stop`: "at-once" (the default) gives the read up
 * as soon as the stop aborts; "when-stalled" (inside a change) only once the stop has aborted and the file has given
 * nothing for SOURCE_STALL_MS, every chunk re-arming the limit. Given up, the stream is destroyed (its descriptor
 * closes when the read in flight returns) and the read stays registered until then.
 */
export async function hashSource(path: string, opts: { stop?: AbortSignal; rule?: "at-once" | "when-stalled" } = {}): Promise<{ sha256: string; bytes: number }> {
  const { stop } = opts;
  if (!stop) return hashStream(path);
  if ((opts.rule ?? "at-once") === "at-once") {
    let stream: fs.ReadStream | undefined;
    return abandonable(stop, "hash", path, () => hashStream(path, undefined, (s) => (stream = s)), { onAbandon: () => stream?.destroy() });
  }
  await stallable(stop, "hash", path, async () => {}); // the test seam of a held hash (R47)
  return hashStream(path, stop);
}

async function hashStream(path: string, stop?: AbortSignal, made?: (s: fs.ReadStream) => void): Promise<{ sha256: string; bytes: number }> {
  const h = createHash("sha256");
  let bytes = 0;
  const stream = createReadStream(path);
  made?.(stream);
  let abandoned: SourceAbandonedError | undefined;
  let giveUp!: (e: SourceAbandonedError) => void;
  const givenUp = new Promise<never>((_, reject) => (giveUp = reject));
  givenUp.catch(() => {});
  const watch = stallWatch(stop, () => {
    abandoned = new SourceAbandonedError(stop!.reason, "hash");
    const closed = new Promise<void>((done) => (stream.closed ? done() : stream.once("close", () => done())));
    noteAbandonedRead(path, closed);
    stream.destroy();
    giveUp(abandoned);
  }, path);
  const run = (async () => {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      watch.progress();
      h.update(chunk);
      bytes += chunk.length;
    }
    return { sha256: h.digest("hex"), bytes };
  })();
  try {
    if (!stop) return await run;
    run.catch(() => {});
    const r = await Promise.race([run, givenUp]);
    if (abandoned) throw abandoned;
    return r;
  } finally {
    watch.dispose();
  }
}

/**
 * FR-784: removes the temporary files the writers here left beside `dest` (a process killed between a temporary file's
 * open and its rename): in `dest`'s folder only (no walk), the regular files whose name is `dest`'s name followed by
 * exactly the writers' suffix (`isTempNameOf`) — never a folder, never through a symbolic link (lstat), never a file of
 * another name. A folder that is not there holds none. Every leftover is tried; the first failure is then thrown.
 * `beforeLook` runs before each leftover is looked at (the caller's test seam).
 */
export async function removeTempFilesOf(dest: string, opts: { beforeLook?: (abs: string) => void } = {}): Promise<void> {
  await removeTempFilesIn(dirname(dest), [basename(dest)], opts);
}

/** `removeTempFilesOf` for several destinations in one folder `dir`, named by `destNames`: the folder is read once. */
export async function removeTempFilesIn(dir: string, destNames: Iterable<string>, opts: { beforeLook?: (abs: string) => void } = {}): Promise<void> {
  const wanted = [...new Set(destNames)];
  let names: string[];
  try {
    names = await fsp.readdir(dir);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return;
    throw err;
  }
  let failed: unknown;
  for (const name of names) {
    if (!wanted.some((destName) => isTempNameOf(name, destName))) continue;
    const p = join(dir, name);
    try {
      opts.beforeLook?.(p);
      if (!(await fsp.lstat(p)).isFile()) continue;
      await fsp.unlink(p);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") failed ??= err;
    }
  }
  if (failed !== undefined) throw failed;
}
