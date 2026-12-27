/**
 * Decision 38 (b) (FR-825 (3), FR-826 (5) and (6)): the private folder of this computer for the unencrypted working
 * copies of an ENCRYPTED project's jobs, in the place of `<library>/.tmp`: the library may be in a synced folder, on a
 * network place or on a drive that is pulled out. FR-1074: and for the downloads of ANY project, whose tool keeps the
 * browser's sign-ins where it works.
 *
 * One folder for each running app (the service, or one `ao` command), in the person's own temporary place:
 * `ao-copies-<process number>-<moment that process was started>-<random letters>`, made by `mkdtemp` when the first job
 * needs it. `privateFolder` is the only function that makes one, and it looks at it again before each use: a job makes
 * its own folder in it and never a folder above. When no safe one can be made the job fails; nothing falls back to the
 * library's folder. No name of a project or a library is in the path, and the path stands in no record, audit entry,
 * error, answer or log line (`withoutPrivatePlaces`, `leaveOutPlaces`).
 *
 * What a crash left goes at the next start, whichever library it came from (`clearWorkingCopies`). The number and the
 * moment in the name say whose folder it is: a folder is a leftover when no program has the number now, or when the one
 * that has it was started at another moment. A folder whose program still runs is another copy of the app: left alone.
 * Where the system does not say, the folder stays and is looked at again the next time. Only a real folder of this
 * person with our name is taken, or the empty file left in the place of one; never a link.
 *
 * What removes, holds or overwrites one job's folder works by its path (tmp-registry.ts, lock-overwrites.ts,
 * destroy-jobs.ts) and is the same for both places; the lists of folders in use and held know only names, so no two
 * folders have the same one.
 */
import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync, writeSync, type BigIntStats } from "node:fs";
import * as fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { isSetAsideName, removeStaleEntry } from "./destroy-jobs.js";
import { libraryRealRoot, realInsideLibrary } from "./fs/inside-library.js";
import { folderStill, sameFile, type FileId } from "./fs/shred.js";
import { classifyLocation, defaultLocationEnv, type LocationEnv } from "./location.js";
import { activeTemp, heldTemp } from "./tmp-registry.js";

/** `ao-copies-<process number>-<moment>-<random letters>`: anything else in the temporary place is never touched. */
const NAME = /^ao-copies-([1-9]\d{0,9})-([0-9a-z]+)-[0-9A-Za-z]{6}$/;
/** The same, anywhere in a text. */
const NAMED = /ao-copies-\d+-[0-9a-z]+-[0-9A-Za-z]{6}/g;

/** The most the last step of the process waits for its removals: other last steps wait behind it (service end-process.ts). */
export const EXIT_BOUND_MS = 3_000;
/** An empty file keeps the place of a removed leftover at least this long: a helper that outlives a crash ends itself in seconds. */
export const KEEP_PLACE_MS = 60_000;

const testing = () => process.env.NODE_ENV === "test";

/** Test seams (read only under NODE_ENV "test"). */
export const workingCopySeams: {
  /** Stands in for this computer's places when a project's rules leave out "This computer". */
  locationEnv?: LocationEnv;
  /** Awaited before a leftover's files are removed. */
  beforeClearing?: () => Promise<void>;
  /** The bound of the last step, in place of EXIT_BOUND_MS. */
  exitBoundMs?: number;
} = {};

// ---------- where a project's copies lie ----------

/**
 * Whether the working copies of an ENCRYPTED project, and the downloads of any (FR-1074), lie in the private folder. `allowed`: the kinds of places its rules
 * name for the library (`residency.allowed`; undefined when they cannot be read). One case stays in the library's
 * folder, as before, until the owner has answered (design paper, section 6): the rules leave out "This computer", and the
 * library is on a drive, or in a place the app cannot tell. A synced folder or a network place never holds a copy.
 */
export async function copiesArePrivate(root: string, allowed: readonly string[] | undefined): Promise<boolean> {
  if (allowed === undefined || allowed.includes("device")) return true;
  const env = (testing() ? workingCopySeams.locationEnv : undefined) ?? (await defaultLocationEnv());
  const places = [...new Set([resolve(root), await libraryRealRoot(root)])].map((p) => classifyLocation(p, env));
  if (places.some((p) => p.kind === "cloud_folder" || p.kind === "network")) return true;
  return !places.some((p) => p.kind === "removable" || !p.certain);
}

/**
 * `text` with every path in a private folder (of this app or an earlier one) replaced by "<path>", as the service shows
 * any path in its answers: from the start of the path to the end of the quoted name, or of the line.
 */
export function withoutPrivatePlaces(text: string): string {
  let out = "";
  let from = 0;
  for (const m of text.matchAll(NAMED)) {
    if (m.index < from) continue; // in the path just left out
    // The place this app made it in may have a space in its name; another one is taken back to the last space or quote.
    const base = [...made.keys()].map((p) => `${dirname(p)}${sep}`).find((b) => text.endsWith(b, m.index));
    let start = m.index - (base?.length ?? 0);
    while (base === undefined && start > from && !/[\s'"]/.test(text[start - 1]!)) start--;
    let end = m.index + m[0].length;
    while (end < text.length && !/['"\n]/.test(text[end]!)) end++;
    out += `${text.slice(from, Math.max(from, start))}<path>`;
    from = end;
  }
  return from === 0 ? text : out + text.slice(from);
}

/**
 * An error on its way out of a helper job: no path in a private folder stays in it or in what caused it, neither in its
 * words nor in the system's `path` and `dest`. It stays the same error, with its kind and its code (a full disk is told
 * by it). `also`: further places that are left out of the words.
 */
export function leaveOutPlaces(err: unknown, also: readonly string[] = []): void {
  const clean = (text: string) => withoutPrivatePlaces(also.reduce((t, p) => (p === "" ? t : t.split(p).join("<path>")), text));
  for (let e: unknown = err, depth = 0; e instanceof Error && depth < 8; e = e.cause, depth++) {
    const fields = e as unknown as Record<string, unknown>;
    for (const k of ["message", "stack", "detail", "platformReason"]) {
      const was = fields[k];
      if (typeof was === "string" && clean(was) !== was) fields[k] = clean(was);
    }
    for (const k of ["path", "dest"]) {
      const was = fields[k];
      if (typeof was === "string" && clean(was) !== was) delete fields[k];
    }
  }
}

/** The private folders this app has made (their real paths): a tool's own file names in them are not stored (capture/snapshot.ts). */
export const privateFolders = (): string[] => [...made.keys()];

// ---------- the moment a program was started ----------

/** What is asked of the system about a program (a test gives its own answers). */
export interface Programs {
  platform: NodeJS.Platform;
  /** Whether some program has this number now. */
  running(pid: number): boolean;
  /** A file under `/proc` (Linux). */
  read(path: string): Promise<string>;
  /** `ps` for this number: its state, then the moment of its start (Mac). */
  ps(pid: number): Promise<string>;
}

const system: Programs = {
  platform: process.platform,
  running(pid) {
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      return (err as NodeJS.ErrnoException).code !== "ESRCH";
    }
  },
  read: (path) => fsp.readFile(path, "utf8"),
  ps: (pid) =>
    new Promise((done, failed) => {
      // One language and one time zone, so that the same moment always reads the same.
      execFile("/bin/ps", ["-p", String(pid), "-o", "stat=", "-o", "lstart="], { encoding: "utf8", timeout: 5_000, env: { LC_ALL: "C", TZ: "UTC" } }, (err, out) => (err ? failed(err) : done(out)));
    }),
};

/** No program has the number now (or it has ended and only its parent has not taken note yet). */
export const GONE = "gone";
/** The system does not say when the program with the number was started (Windows; a call that failed). */
export const UNKNOWN = "unknown";
/** In a folder's name: the moment of its own process was not known. */
const UNKNOWN_IN_NAME = "0";

/** Linux: field 22 of `/proc/<number>/stat` (ticks since this start of the computer), with the id of that start. */
function fromProc(stat: string, boot: string): { ended: boolean; start: string } | undefined {
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" "); // the program's name, in brackets, may hold anything
  const [state, start] = [fields[0], fields[19]];
  if (!state || !start || !/^\d+$/.test(start) || boot.trim() === "") return undefined;
  return { ended: state === "Z" || state === "X", start: `${boot.trim()} ${start}` };
}

/** Mac: `ps -o stat= -o lstart=`, for example "Ss   Fri Dec 25 05:03:12 2026". */
function fromPs(said: string): { ended: boolean; start: string } | undefined {
  const m = /^\s*(\S+)\s+(\S.*\d{4})\s*$/.exec(said);
  return m ? { ended: m[1]!.startsWith("Z"), start: m[2]!.replace(/\s+/g, " ") } : undefined;
}

/**
 * The moment the program with this number was started, as a short text that differs between two starts; GONE when no
 * program has the number, UNKNOWN when the system does not say. Never throws.
 */
export async function momentOf(pid: number, sys: Programs = system): Promise<string> {
  if (!sys.running(pid)) return GONE;
  let said: { ended: boolean; start: string } | undefined;
  try {
    if (sys.platform === "linux") said = fromProc(await sys.read(`/proc/${pid}/stat`), await sys.read("/proc/sys/kernel/random/boot_id"));
    else if (sys.platform === "darwin") said = fromPs(await sys.ps(pid));
  } catch {
    // it ended meanwhile, or the system does not say
  }
  if (said === undefined) return sys.running(pid) ? UNKNOWN : GONE;
  return said.ended ? GONE : createHash("sha256").update(said.start).digest("hex").slice(0, 12);
}

/** This process's own moment, as its folder's name carries it (and the page browser's folder: capture/page-fetch/work.ts). */
let ownMoment: string | undefined;
export async function myMoment(): Promise<string> {
  if (ownMoment === undefined) {
    const m = await momentOf(process.pid);
    if (m === GONE || m === UNKNOWN) return UNKNOWN_IN_NAME; // asked again at the next folder
    ownMoment = m;
  }
  return ownMoment;
}

// ---------- the folder ----------

/** The folders this process made, by path, with what each was when it was made. */
const made = new Map<string, FileId>();
/** The one in use. */
let current: string | undefined;
/** One making at a time: two jobs that start together share one folder. */
let making: Promise<unknown> = Promise.resolve();

const mine = (st: BigIntStats) => process.getuid === undefined || st.uid === BigInt(process.getuid());
const onlyMine = (st: BigIntStats) => process.platform === "win32" || (Number(st.mode) & 0o777) === 0o700;
const idOf = (st: BigIntStats): FileId => ({ dev: st.dev, ino: st.ino });
const look = (path: string) => fsp.lstat(path, { bigint: true }).catch(() => undefined);

/** No safe private folder can be made, for a reason that is not the system's own refusal: the job fails, in the words any failed job has. */
export class NoPrivateFolderError extends Error {
  constructor() {
    super("the job failed");
    this.name = "NoPrivateFolderError";
  }
}

/**
 * This app's private folder, for a job of the library at `root`: the one in use when it is still a real folder, the
 * person's own, closed to everybody else and the one this process made; else a new one (the system may have cleared the
 * temporary place). Fails when the temporary place lies inside that library, or no safe folder can be made there (the
 * error names no place).
 */
export function privateFolder(root: string): Promise<string> {
  const run = making.then(() => folderFor(root)).catch((err: unknown) => {
    const { path, dest } = (err ?? {}) as { path?: unknown; dest?: unknown };
    leaveOutPlaces(err, [path, dest].filter((p): p is string => typeof p === "string"));
    throw err;
  });
  making = run.catch(() => {});
  return run;
}

async function folderFor(root: string): Promise<string> {
  const base = await fsp.realpath(tmpdir());
  if (await realInsideLibrary(base, { root })) throw new NoPrivateFolderError();
  if (current !== undefined && dirname(current) === base) {
    const st = await look(current);
    const id = made.get(current);
    if (st?.isDirectory() && id && sameFile(st, id) && mine(st) && onlyMine(st)) return current;
  }
  current = undefined;
  const path = await fsp.mkdtemp(join(base, `ao-copies-${process.pid}-${await myMoment()}-`));
  if (process.platform !== "win32") await fsp.chmod(path, 0o700); // mkdtemp gives it already, whatever the umask
  const st = await fsp.lstat(path, { bigint: true });
  if (!st.isDirectory() || !mine(st) || !onlyMine(st)) throw new NoPrivateFolderError();
  made.set(path, idOf(st));
  armLastStep();
  current = path;
  return path;
}

// ---------- the clearing ----------

/** How a clearing went, in numbers only: what it removed, and what the system refused to remove (tried again next time). */
export interface Cleared {
  removed: number;
  left: number;
}

/** Empty files this process put in the place of a leftover: they stay until another start of the app. */
const placed = new Set<string>();
/** Leftovers already moved out of a helper's reach, whose removal failed: not moved again. */
const movedOut = new Set<string>();
let tellLeft: ((left: number) => void) | undefined;

/** The app's log is told how many folders or files a clearing could not remove (the service sets it; nothing else is told). */
export function onCopiesLeft(tell: ((left: number) => void) | undefined): void {
  tellLeft = tell;
}

let running: Promise<Cleared> | undefined;
let queued: Promise<Cleared> | undefined;

/**
 * Removes what earlier runs of the app left in the temporary place, and what no job uses in this app's own folder. The
 * service begins it at its start; every opening of a library for writing waits for it, so that nobody can destroy a file
 * whose copy a crash left behind; it runs again when the helper is connected and at an unlock, so that a removal the
 * system refused is soon tried again. One runs at a time; a call that comes meanwhile gets a new one after it. What a
 * destruction had set aside is overwritten first. Never rejects.
 */
export function clearWorkingCopies(): Promise<Cleared> {
  if (running === undefined) {
    running = clear().finally(() => (running = undefined));
    return running;
  }
  queued ??= running.then(() => {
    queued = undefined;
    return clearWorkingCopies();
  });
  return queued;
}

async function clear(): Promise<Cleared> {
  const done: Cleared = { removed: 0, left: 0 };
  try {
    const base = await fsp.realpath(tmpdir());
    // Read again until nothing new is there: another copy of the app that clears at the same time may have moved a
    // leftover to a new name since (`moveOut`).
    const met = new Set<string>();
    const apps = new Set<string>();
    for (let first = true; ; first = false) {
      const found = (await fsp.readdir(base)).filter((n) => NAME.test(n) && !met.has(n) && (first || !movedOut.has(join(base, n))));
      if (found.length === 0) break;
      for (const name of found) {
        // A new name of an app already met: moved out of its helper's reach by that other copy. It is removed where it is:
        // two copies that took it from each other again and again would never end.
        const movedAlready = !first && apps.has(name.slice(0, -6));
        const m = NAME.exec(name)!;
        await clearOne(join(base, name), Number(m[1]), m[2]!, movedAlready, done).catch(() => done.left++);
      }
      for (const name of found) {
        met.add(name);
        apps.add(name.slice(0, -6));
      }
    }
  } catch {
    // no temporary place, or it cannot be read: nothing of ours can be reached there
  }
  if (done.left > 0) {
    try {
      tellLeft?.(done.left);
    } catch {
      // the log is not this call's to fail over
    }
  }
  return done;
}

async function clearOne(path: string, pid: number, moment: string, movedAlready: boolean, done: Cleared): Promise<void> {
  const st = await look(path);
  if (!st || !mine(st) || (!st.isDirectory() && !st.isFile())) return;
  if (pid === process.pid) await making; // one being made now is in `made` after this
  const own = made.get(path);
  if (own !== undefined) {
    if (st.isDirectory() && sameFile(st, own)) await clearOwn(path, done);
    return;
  }
  if (placed.has(path)) return;
  const holder = await momentOf(pid);
  // Another copy of the app that runs, or one of which the system does not say when it was started. With this process's own
  // number nothing need be said: it did not make the folder, so an earlier program did.
  if (holder !== GONE && (holder === moment || (pid !== process.pid && (holder === UNKNOWN || moment === UNKNOWN_IN_NAME)))) return;
  if (st.isFile()) {
    if (st.size !== 0n || Date.now() - Number(st.mtimeMs) < KEEP_PLACE_MS) return;
    await fsp.unlink(path);
    return;
  }
  if (testing()) await workingCopySeams.beforeClearing?.();
  if (await removeLeftover(path, idOf(st), movedAlready || movedOut.has(path))) done.removed++;
}

/** This app's own folder: whatever no job uses goes (a removal at a job's end that the system refused). */
async function clearOwn(path: string, done: Cleared): Promise<void> {
  for (const name of await fsp.readdir(path)) {
    if (activeTemp.has(name) || heldTemp.has(name)) continue;
    let entry = join(path, name);
    if (!isSetAsideName(name)) {
      // In the same step as the check: a job that runs again under this name has a folder of its own from here on.
      const free = join(path, `worker-gone-${randomUUID()}`);
      try {
        renameSync(entry, free);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") done.left++; // ENOENT: its job removed it meanwhile
        continue;
      }
      entry = free;
    }
    await removeStaleEntry(entry);
    if (await look(entry)) done.left++;
    else done.removed++;
  }
  // Not in use any more (the temporary place, or its rights, changed): the folder itself goes once it is empty.
  if (path !== current && (await fsp.rmdir(path).then(() => true, () => false))) made.delete(path);
}

/**
 * A leftover of an app that is gone: moved to a new name of the same kind and an empty file put in its place, in one
 * step, so that a helper that outlives the crash can neither write on in it by its path nor make it again; then what a
 * destruction had set aside is overwritten, every file of it, and everything is removed. Throws when something is left:
 * its name still says whose it was, and the next clearing tries again. False when the folder is not there any more:
 * another copy of the app has removed it, or has moved it to a new name, which this clearing meets when it reads again.
 */
async function removeLeftover(path: string, id: FileId, movedAlready: boolean): Promise<boolean> {
  let at = path;
  try {
    if (!movedAlready) at = moveOut(path, id);
    for (const name of await fsp.readdir(at)) {
      await folderStill(at, id); // never through something put in its place
      await removeStaleEntry(join(at, name)); // carries on: one that is refused does not keep the others
    }
    await folderStill(at, id);
    await fsp.rmdir(at);
  } catch (err) {
    const st = await look(at);
    if (st?.isDirectory() && sameFile(st, id)) throw err;
    movedOut.delete(at);
    return false;
  }
  movedOut.delete(at);
  return true;
}

/** Moves a private folder to a new name of the same kind and keeps its place with an empty file (synchronous). The new path. */
function moveOut(path: string, id: FileId): string {
  const aside = `${path.slice(0, -6)}${randomBytes(3).toString("hex")}`;
  const st = lstatSync(path, { bigint: true });
  if (!st.isDirectory() || !sameFile(st, id)) throw new Error("not the folder found");
  renameSync(path, aside);
  movedOut.add(aside);
  keepPlace(path);
  return aside;
}

function keepPlace(path: string): void {
  try {
    writeFileSync(path, "", { flag: "wx", mode: 0o600 });
    placed.add(path);
  } catch {
    // taken again already: what is there is met at the next clearing
  }
}

// ---------- the last step of the process ----------

let armed = false;
function armLastStep(): void {
  if (armed) return;
  armed = true;
  process.on("exit", () => removeAtExit());
}

/**
 * The last step of the process (an `exit` listener; the service runs it too before it ends itself by force): the jobs
 * have ended before it, so nearly always the folder is empty and only goes. What is left in it is removed, helper jobs
 * first, for at most EXIT_BOUND_MS. What a destruction had set aside is overwritten first, as at a clearing. When a
 * helper may still be writing, the folder is first moved out of its reach and an empty file keeps the place, as at a
 * lock. What is not done in time goes at the next start. Synchronous; never throws.
 */
export function removeAtExit(): void {
  const until = Date.now() + ((testing() ? workingCopySeams.exitBoundMs : undefined) ?? EXIT_BOUND_MS);
  for (const [path, id] of made) {
    try {
      const st = lstatSync(path, { bigint: true, throwIfNoEntry: false });
      if (!st?.isDirectory() || !sameFile(st, id)) continue;
      const helper = (name: string) => name.startsWith("worker-");
      // Overwriting takes the longest: after the helper jobs that are only removed.
      const rank = (name: string) => (!helper(name) ? 2 : isSetAsideName(name) ? 1 : 0);
      const names = readdirSync(path).sort((a, b) => rank(a) - rank(b));
      let at = path;
      if (names.some((n) => helper(n) && (activeTemp.has(n) || heldTemp.has(n)))) {
        try {
          at = moveOut(path, id);
        } catch {
          // removed where it is
        }
      }
      let all = true;
      for (const name of names) all = removeUntil(join(at, name), until, isSetAsideName(name)) && all;
      if (all) rmdirSync(at);
    } catch {
      // left to the next start
    }
  }
}

/**
 * Removes `path` and what is in it, file by file, until the time is up; a link is removed as a link. `overwrite`: each
 * file is overwritten first, and one that could not be stays for the next start. Whether all of it went.
 */
function removeUntil(path: string, until: number, overwrite: boolean): boolean {
  if (Date.now() >= until) return false;
  try {
    const st = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    if (st === undefined) return true;
    if (!st.isDirectory()) {
      if (overwrite && st.isFile() && !overwriteUntil(path, idOf(st), until)) return false;
      unlinkSync(path);
      return true;
    }
    let all = true;
    for (const name of readdirSync(path)) all = removeUntil(join(path, name), until, overwrite) && all;
    if (all) rmdirSync(path);
    return all;
  } catch {
    return false;
  }
}

/** Overwrites the file found at `path` with zeros until the time is up; never through a link. Whether all of it was. */
function overwriteUntil(path: string, id: FileId, until: number): boolean {
  const zeros = Buffer.alloc(1024 * 1024);
  const fd = openSync(path, constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const st = fstatSync(fd, { bigint: true });
    if (!sameFile(st, id)) return false;
    const size = Number(st.size);
    for (let at = 0; at < size; ) {
      if (Date.now() >= until) return false;
      at += writeSync(fd, zeros, 0, Math.min(zeros.length, size - at), at);
    }
    fsyncSync(fd);
    return true;
  } finally {
    closeSync(fd);
  }
}

