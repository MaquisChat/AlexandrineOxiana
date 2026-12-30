/**
 * FR-828 Part 0, stage S5 (design-FR828R882.md C.5, with the judge's F1 and F7; rulings P0-1, P0-4, P0-7, P0-8):
 * what a destruction has set aside of a job's work folder is overwritten with zeros at a lock, not only deleted.
 *
 * Part 1: the owner of a set-aside folder whose overwrite failed (FR-837) ends at the lock with the one call that holds
 * the folder's files, removes the names and zeroes the files at the bound (`holdRemoveAndOwn`).
 *
 * The jobs here are made with `enterJob` and cut by `beginDestruction`, `coverPlan` and `endJobsOn`, called directly, in a
 * real library with an encrypted project, so that the lock is the real `lockProject` (its lock stop's abort runs the
 * listeners inside the call). The work folders lie in the app's private folder, where an encrypted project's lie since
 * decision 38 (b), and in the library's `.tmp` where a test has no encrypted project.
 * "Held": a READ descriptor the test opens on a file before the lock. "Reads zeros": its
 * size is above 0 and every byte over that size is 0. After each test the registry of held copies is empty (checked
 * loudly, as in fr828-lock-overwrite.test.ts).
 */
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { getEventListeners } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OPEN_GOV, PASS, makeKit, makeProject, type Kit } from "./export/test-kit.js";
import { beginDestruction, coverPlan, endDestruction, endJobsOn, enterJob, retrySeams, setAsideAndHold, type Ends } from "./destroy-jobs.js";
import { NotTheCheckedFile, removeHeldFolder, shredPath, shredSeams, type FileId } from "./fs/shred.js";
import { entryCount, heldCount, lockOverwriteSeams, overwritesSettled } from "./lock-overwrites.js";
import { activeTemp, heldTemp } from "./tmp-registry.js";
import { privateFolder } from "./working-copies.js";
import { ownTempPlace, type OwnTempPlace } from "./working-copies-testing.js";

// `renameSync` can be refused (a folder left in place), and some calls of `node:fs/promises` can be held or watched:
// every wrapper passes through unless a test sets its hook.
const hooks = vi.hoisted(() => ({
  /** `renameSync` fails with EPERM for a source path this matches. */
  renameFails: undefined as undefined | ((from: string) => boolean),
  /** Awaited before each `lstat` of `node:fs/promises`. */
  lstat: undefined as undefined | ((path: string) => Promise<void> | void),
  /** Awaited after each `open` of `node:fs/promises` has opened its file, before the handle is given back. */
  open: undefined as undefined | ((path: string) => Promise<void> | void),
  /** Awaited before each `rm`, `rmdir` and `readdir` of `node:fs/promises` (FR-868). */
  rm: undefined as undefined | ((path: string, recursive: boolean) => Promise<void> | void),
  rmdir: undefined as undefined | ((path: string) => Promise<void> | void),
  /** Run right after each `rm` and `rmdir` of `node:fs/promises` has ended (resolved or failed), before its caller goes on. */
  afterRemoval: undefined as undefined | ((path: string) => void),
  readdir: undefined as undefined | ((path: string) => Promise<void> | void),
  /** Run before each `lstatSync` of `node:fs` (it may throw, as an `lstat` that fails would). */
  lstatSync: undefined as undefined | ((path: string) => void),
  /** Every recursive removal asked of `node:fs` or `node:fs/promises` (`rm`, `rmSync` with `recursive`), by path. */
  recursive: [] as string[],
  /** `rmSync` fails with EPERM, before it removes anything, for a path this matches (a lock's removal that fails). */
  rmSyncFails: undefined as undefined | ((path: string) => boolean),
}));
vi.mock("node:fs", async (orig) => {
  const real = await orig<typeof import("node:fs")>();
  const renameSync = ((from: unknown, to: unknown) => {
    if (hooks.renameFails?.(String(from))) throw Object.assign(new Error("EPERM: operation not permitted, rename"), { code: "EPERM" });
    return real.renameSync(from as string, to as string);
  }) as typeof real.renameSync;
  const rmSync = ((p: unknown, o?: { recursive?: boolean }) => {
    if (hooks.rmSyncFails?.(String(p))) throw Object.assign(new Error("EPERM: operation not permitted, rm"), { code: "EPERM" });
    if (o?.recursive) hooks.recursive.push(String(p));
    return real.rmSync(p as string, o as never);
  }) as typeof real.rmSync;
  const lstatSync = ((p: unknown, o?: unknown) => {
    hooks.lstatSync?.(String(p));
    return real.lstatSync(p as string, o as never);
  }) as typeof real.lstatSync;
  const over = { renameSync, rmSync, lstatSync };
  return { ...real, ...over, default: { ...real, ...over } };
});
vi.mock("node:fs/promises", async (orig) => {
  const real = await orig<typeof import("node:fs/promises")>();
  const lstat = (async (p: unknown, o?: unknown) => {
    if (hooks.lstat) await hooks.lstat(String(p));
    return real.lstat(p as string, o as never);
  }) as typeof real.lstat;
  const open = (async (p: unknown, ...rest: unknown[]) => {
    const fh = await real.open(p as string, ...(rest as []));
    if (hooks.open) await hooks.open(String(p));
    return fh;
  }) as typeof real.open;
  const rm = (async (p: unknown, o?: { recursive?: boolean }) => {
    if (o?.recursive) hooks.recursive.push(String(p));
    if (hooks.rm) await hooks.rm(String(p), o?.recursive === true);
    try {
      return await real.rm(p as string, o as never);
    } finally {
      hooks.afterRemoval?.(String(p));
    }
  }) as typeof real.rm;
  const rmdir = (async (p: unknown, o?: unknown) => {
    if (hooks.rmdir) await hooks.rmdir(String(p));
    try {
      return await real.rmdir(p as string, o as never);
    } finally {
      hooks.afterRemoval?.(String(p));
    }
  }) as typeof real.rmdir;
  const readdir = (async (p: unknown, o?: unknown) => {
    if (hooks.readdir) await hooks.readdir(String(p));
    return real.readdir(p as string, o as never);
  }) as typeof real.readdir;
  const wrapped = { ...real, lstat, open, rm, rmdir, readdir };
  return { ...wrapped, default: wrapped };
});

const MARK = "FR828-S5-plain-words-Zr4Qe8;";
/** The bound the destructions here are given (the lock's bound in the app: 2 000 ms; shorter here to keep tests short). */
const B = 300;

let kit: Kit;
let temp: OwnTempPlace;
/** Where the work folders lie: the library's `.tmp`; the private folder once the test has made its encrypted project. */
let tmpd: string;
const opened: number[] = [];
const releases: Array<() => void> = [];
/** The encrypted projects and lock stops a test made: locked (aborted) after each test, so that every owner left ends. */
const toLock: string[] = [];
const stops: AbortController[] = [];
/** The close drains of every `onceDrain` a test made: run after each test, so that no owner a test left outlives it. */
const closeDrains: Array<() => Promise<void>> = [];
const unhandled: unknown[] = [];
const onUnhandled = (e: unknown) => void unhandled.push(e);

beforeEach(async () => {
  kit = await makeKit("ao-fr828-aside-");
  temp = ownTempPlace(kit.tmp);
  tmpd = join(kit.lib.root, ".tmp");
  await mkdir(tmpd, { recursive: true });
  unhandled.length = 0;
  process.on("unhandledRejection", onUnhandled);
  process.on("uncaughtException", onUnhandled);
});

afterEach(async (ctx) => {
  for (const r of releases.splice(0)) r();
  hooks.renameFails = undefined;
  hooks.lstat = undefined;
  hooks.open = undefined;
  hooks.rm = undefined;
  hooks.rmdir = undefined;
  hooks.afterRemoval = undefined;
  hooks.readdir = undefined;
  hooks.lstatSync = undefined;
  hooks.recursive.length = 0;
  hooks.rmSyncFails = undefined;
  shredSeams.failFor = undefined;
  retrySeams.delaysMs = undefined;
  lockOverwriteSeams.onHold = undefined;
  lockOverwriteSeams.beforeFill = undefined;
  lockOverwriteSeams.log = undefined;
  // Every owner a test left (a test that failed half-way) ends now, at its lock or as at the library's close.
  for (const s of stops.splice(0)) s.abort();
  for (const id of toLock.splice(0)) await kit.repo.lockProject(id).catch(() => {});
  for (const c of closeDrains.splice(0)) await c().catch(() => {});
  // Every entry a test made has ended (zeroed or counted, its descriptors closed); a test that leaves one fails here,
  // by its own name, after the registry has been settled (so that the tests after it start clean).
  const left = await within(until(() => entryCount() === 0 && heldCount() === 0, 10_000), 11_000).catch(() => "late");
  const leak = left === "late" ? `the test "${ctx.task.name}" left the lock-overwrite registry not empty: ${entryCount()} entries, ${heldCount()} descriptors` : undefined;
  if (leak) lockOverwriteSeams.settle();
  for (const fd of opened.splice(0)) {
    try {
      closeSync(fd);
    } catch {
      // closed by the test
    }
  }
  process.off("unhandledRejection", onUnhandled);
  process.off("uncaughtException", onUnhandled);
  temp.restore();
  await kit.close();
  if (leak) throw new Error(leak);
});

// ---------- helpers ----------

async function encryptedProject() {
  const p = await makeProject(kit, OPEN_GOV, true, "E");
  toLock.push(p.id);
  tmpd = await privateFolder(kit.lib.root);
  return p;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean | Promise<boolean>, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await sleep(5);
  }
}
/** Waits until `fn` holds or `ms` has passed (never throws: the assertions after it say what was wrong). */
async function settleWithin(ms: number, fn: () => boolean | Promise<boolean>): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end && !(await fn())) await sleep(5);
}
/** `p`, or "late" when it has not settled within `ms`. */
const within = <T,>(p: Promise<T>, ms: number): Promise<T | "late"> => Promise.race([p, new Promise<"late">((r) => setTimeout(() => r("late"), ms))]);

function readAll(fd: number): Buffer {
  const size = fstatSync(fd).size;
  const buf = Buffer.alloc(size);
  for (let off = 0; off < size; ) {
    const n = readSync(fd, buf, off, size - off, off);
    if (n === 0) break;
    off += n;
  }
  return buf;
}
/** Zeros only, over a length above 0 (read through the held descriptor). */
const zeros = (fd: number) => {
  const b = readAll(fd);
  return b.length > 0 && b.every((x) => x === 0);
};
const readFd = (p: string) => {
  const fd = openSync(p, "r");
  opened.push(fd);
  return fd;
};

/** Every regular file among the work folders (read synchronously, by name) whose content holds MARK. */
function plainUnderTmpSync(dir = tmpd): string[] {
  const found: string[] = [];
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return found;
  }
  for (const n of names) {
    const p = join(dir, n);
    const st = lstatSync(p, { throwIfNoEntry: false });
    if (st?.isDirectory()) found.push(...plainUnderTmpSync(p));
    else if (st?.isFile() && readFileSync(p).includes(MARK)) found.push(p);
  }
  return found;
}

/** A job's work folder `worker-<id>` with the given files (each MARK repeated). */
async function workFolder(files: string[], repeat = 200): Promise<{ id: string; place: string; input: string }> {
  const id = randomUUID();
  const place = join(tmpd, `worker-${id}`);
  await mkdir(place);
  for (const f of files) await writeFile(join(place, f), `${f} ${MARK.repeat(repeat)}`);
  return { id, place, input: join(kit.lib.root, `in-${id}.mp3`) };
}

/**
 * A worker job (no queue folder) on `input`, cut as the worker client cuts it: its folder set aside (or left in place
 * when the rename is refused) and its place held. `leaveAtCut`: the job ends at the cut, so that the destruction's first
 * try runs inside `endJobsOn`.
 */
function job(projectId: string, place: string, input: string, opts: { leaveAtCut?: boolean } = {}) {
  const h = enterJob({ root: kit.lib.root, projectId, input });
  if (!h) throw new Error("refused");
  activeTemp.add(basename(place));
  h.signal.addEventListener("abort", () => {
    const a = setAsideAndHold(place);
    if (a !== undefined) h.setAside(a);
    if (opts.leaveAtCut) h.leave();
  });
  return h;
}

/**
 * How the owner ends, as retention.ts builds it: ONE close drain per library (later calls do nothing, as its
 * `ownerDrained` does). `closeDrain` runs the drain the library's close would run.
 */
function onceDrain() {
  let first: (() => Promise<void>) | undefined;
  const closeDrain = () => (first ? first() : Promise.resolve());
  closeDrains.push(closeDrain);
  return {
    watchClose: (d: () => Promise<void>) => {
      first ??= d;
    },
    closeDrain,
  };
}
function endsFor(lockStop: AbortSignal | undefined, watch = onceDrain(), boundMs = B): Ends {
  return { ...(lockStop ? { lockStop } : {}), closed: () => false, watchClose: watch.watchClose, boundMs };
}

/** A destruction of `input` in the project (its library's root). */
function destruction(projectId: string, id: string, ends: Ends) {
  const d = beginDestruction(kit.lib.root, projectId, ends);
  coverPlan(d, [{ sourceId: "s1", assetId: id, path: `in-${id}.mp3` }]);
  return d;
}

/** The overwrite of the first file it is asked about is refused once; returns that file's path once known. */
function refuseFirstOnce(): () => string | undefined {
  let first: string | undefined;
  const calls = new Map<string, number>();
  shredSeams.failFor = (path) => {
    const n = (calls.get(path) ?? 0) + 1;
    calls.set(path, n);
    first ??= path;
    return path === first && n === 1;
  };
  return () => first;
}

/** A gate: `wait()` is held until `open()`; released by afterEach in any case. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  releases.push(() => open());
  return { open: () => open(), wait: () => opened };
}

// ---------- Part 1 ----------

describe("FR-828 Part 0 (C.5.1): the owner of a set-aside folder whose overwrite failed zeroes it at the lock", () => {
  it("W10: the owner holds the folder; lockProject: the set-aside name is gone when it returns; after the zeroing has settled the held descriptor reads zeros; nothing is left in the registry", async () => {
    retrySeams.delaysMs = [60_000, 60_000, 60_000, 60_000];
    const p = await encryptedProject();
    const lockStop = kit.repo.lockStopOf(p.id);
    const refused = refuseFirstOnce();
    const { id, place, input } = await workFolder(["a.txt", "b.txt"]);
    job(p.id, place, input, { leaveAtCut: true });
    const d = destruction(p.id, id, endsFor(lockStop));
    await expect(endJobsOn(d, B)).rejects.toThrow("simulated overwrite failure");
    await endDestruction(d, false, B);
    const held = retrySeams.held();
    expect(held).toHaveLength(1);
    const aside = held[0]!;
    expect(dirname(refused()!)).toBe(aside);
    const fd = readFd(refused()!);
    expect(readAll(fd).toString()).toContain(MARK);
    const locking = kit.repo.lockProject(p.id);
    const goneAtLock = !existsSync(aside);
    const plainAtLock = plainUnderTmpSync();
    await locking;
    expect(goneAtLock).toBe(true);
    expect(plainAtLock).toEqual([]);
    expect(await overwritesSettled(p.id, Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(zeros(fd)).toBe(true);
    expect(fstatSync(fd).size).toBeGreaterThan(0);
    expect(entryCount()).toBe(0);
    expect(heldCount()).toBe(0);
    expect(retrySeams.held()).toEqual([]);
    expect(activeTemp.has(basename(aside))).toBe(false);
    expect(unhandled).toEqual([]);
  });

  it("a try of the owner in flight at the lock (its file open by name) writes its zeros into a file that then has no name, and ends quietly: nothing tried after, nothing left, nothing thrown", async () => {
    retrySeams.delaysMs = [50, 60_000, 60_000, 60_000];
    const p = await encryptedProject();
    const lockStop = kit.repo.lockStopOf(p.id);
    const refused = refuseFirstOnce();
    const { id, place, input } = await workFolder(["a.txt", "b.txt"], 20_000);
    job(p.id, place, input, { leaveAtCut: true });
    // The lock's own zeroing is late (1.5 s) and watched: zeros read before it starts are the try's.
    const d = destruction(p.id, id, endsFor(lockStop, onceDrain(), 1_500));
    const fills: number[] = [];
    lockOverwriteSeams.beforeFill = async () => void fills.push(Date.now());
    // The owner's next try opens the refused file by its name; it is held right after that open (the first try never
    // opens it: its overwrite is refused before the open).
    const opened = gate();
    const atOpen = gate();
    hooks.open = async (path) => {
      if (path !== refused()) return;
      hooks.open = undefined;
      atOpen.open();
      await opened.wait();
    };
    await expect(endJobsOn(d, B)).rejects.toThrow("simulated overwrite failure");
    await endDestruction(d, false, B);
    const [aside] = retrySeams.held();
    expect(aside).toBeDefined();
    const fd = readFd(refused()!);
    await atOpen.wait();
    const locking = kit.repo.lockProject(p.id);
    const goneAtLock = !existsSync(aside!);
    await locking;
    expect(goneAtLock).toBe(true);
    opened.open();
    // The try writes its zeros through its handle into the file no name reaches now (before the lock's own zeroing).
    await settleWithin(1_000, () => zeros(fd));
    expect(fills).toEqual([]);
    expect(zeros(fd)).toBe(true);
    await sleep(200);
    expect(existsSync(aside!)).toBe(false);
    expect(retrySeams.held()).toEqual([]);
    expect(retrySeams.timersRef()).toEqual([]);
    expect(await overwritesSettled(p.id, Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(unhandled).toEqual([]);
  });

  it("the lock's zeroing is drained by the library's close, and the owner's close drain is not lost to it (one close drain per library): a later owner of the same library still ends at the close", async () => {
    retrySeams.delaysMs = [60_000, 60_000, 60_000, 60_000];
    const p = await encryptedProject();
    const watch = onceDrain();
    // A: the project's lock stop is already aborted when A's first overwrite fails: the owner ends at once through the
    // lock's end, which holds the refused file (zeroed at its bound, 5 s here: only the close's drain starts it earlier)
    // and is the first to call the library's watch.
    refuseFirstOnce();
    const a = await workFolder(["a.txt"]);
    job(p.id, a.place, a.input, { leaveAtCut: true });
    const dA = destruction(p.id, a.id, endsFor(AbortSignal.abort(), watch, 5_000));
    await expect(endJobsOn(dA, B)).rejects.toThrow("simulated overwrite failure");
    await endDestruction(dA, false, B);
    expect(retrySeams.held()).toEqual([]);
    expect(existsSync(a.place) && lstatSync(a.place).isDirectory()).toBe(false);
    expect(entryCount()).toBe(1);
    // B: another folder of the same library whose overwrite fails: its owner waits (no lock).
    refuseFirstOnce();
    const b = await workFolder(["a.txt"]);
    job(p.id, b.place, b.input, { leaveAtCut: true });
    const stopB = new AbortController();
    stops.push(stopB);
    const dB = destruction(p.id, b.id, endsFor(stopB.signal, watch, 5_000));
    await expect(endJobsOn(dB, B)).rejects.toThrow("simulated overwrite failure");
    await endDestruction(dB, false, B);
    const heldB = retrySeams.held();
    expect(heldB).toHaveLength(1);
    // The library's close runs its ONE drain: B's owner ends (its folder removed) and A's zeroing has run.
    await watch.closeDrain();
    expect(retrySeams.held()).toEqual([]);
    expect(existsSync(heldB[0]!)).toBe(false);
    expect(entryCount()).toBe(0);
    expect(unhandled).toEqual([]);
  });
});

// ---------- Part 2 ----------

/**
 * Holds the `nth` `lstat` (of `node:fs/promises`) of job `id`'s set-aside folder (or of `exact`, its own place when left
 * in place): the first is the top of `shredPath`, the second its check of the folder (`folderStill`) before the first
 * child, the third that check before the second child.
 */
function holdFolderCheck(id: string, nth: number, exact?: string) {
  const held = gate();
  const reached = gate();
  let n = 0;
  hooks.lstat = async (path) => {
    const mine = exact !== undefined ? path === exact : dirname(path) === tmpd && basename(path).startsWith(`worker-${id}-`);
    if (!mine || ++n !== nth) return;
    reached.open();
    await held.wait();
  };
  return { reached: reached.wait, release: held.open };
}

const setAsideNames = (id: string) => readdirSync(tmpd).filter((n) => n.startsWith(`worker-${id}-`));

describe("FR-828 Part 0 (C.5.2, judge F1 and F7): a lock while a destruction has a folder set aside", () => {
  it("F1's probe: the destruction's first try held at its check of the set-aside folder; when lockProject has returned no name in the private folder reaches the plain words", async () => {
    const p = await encryptedProject();
    const lockStop = kit.repo.lockStopOf(p.id);
    const { id, place, input } = await workFolder(["a.txt", "b.txt"]);
    job(p.id, place, input, { leaveAtCut: true });
    const d = destruction(p.id, id, endsFor(lockStop));
    const hold = holdFolderCheck(id, 2);
    const ending = endJobsOn(d, B).then(
      () => "resolved",
      (e: unknown) => e,
    );
    await hold.reached();
    const locking = kit.repo.lockProject(p.id);
    const plainAtLock = plainUnderTmpSync();
    await locking;
    hold.release();
    await ending;
    await endDestruction(d, true, B);
    expect(plainAtLock).toEqual([]);
  });

  it("W11 (the try ends without a failure): the first try held at its check of the set-aside folder; lockProject: no name reaches the plain words when it returns; the try then ends without throwing; the held descriptors read zeros; nothing is left", async () => {
    const p = await encryptedProject();
    const lockStop = kit.repo.lockStopOf(p.id);
    const { id, place, input } = await workFolder(["a.txt", "b.txt"]);
    const fds = ["a.txt", "b.txt"].map((f) => readFd(join(place, f)));
    const h = job(p.id, place, input, { leaveAtCut: true });
    const d = destruction(p.id, id, endsFor(lockStop));
    const hold = holdFolderCheck(id, 2);
    const ending = endJobsOn(d, B).then(
      () => "resolved",
      (e: unknown) => e,
    );
    await hold.reached();
    const [asideName] = setAsideNames(id);
    expect(asideName).toBeDefined();
    const locking = kit.repo.lockProject(p.id);
    const plainAtLock = plainUnderTmpSync();
    const asideAtLock = existsSync(join(tmpd, asideName!));
    await locking;
    expect(plainAtLock).toEqual([]);
    expect(asideAtLock).toBe(false);
    hold.release();
    expect(await ending).toBe("resolved");
    await endDestruction(d, true, B);
    expect(await within(h.shredded, 1_000)).not.toBe("late");
    expect(await overwritesSettled(p.id, Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(fds.map(zeros)).toEqual([true, true]);
    expect(retrySeams.held()).toEqual([]);
    expect(activeTemp.has(asideName!)).toBe(false);
    expect(setAsideNames(id)).toEqual([]);
    expect(unhandled).toEqual([]);
  });

  it("W11 (an earlier file of the try had failed): the try goes to the owner, which sees the lock and finds nothing there; the destruction's try fails as before; the held descriptors read zeros; nothing is left", async () => {
    const p = await encryptedProject();
    const lockStop = kit.repo.lockStopOf(p.id);
    refuseFirstOnce();
    const { id, place, input } = await workFolder(["a.txt", "b.txt"]);
    const fds = ["a.txt", "b.txt"].map((f) => readFd(join(place, f)));
    const h = job(p.id, place, input, { leaveAtCut: true });
    const d = destruction(p.id, id, endsFor(lockStop));
    // Held before the second child: the first child's overwrite has failed by then.
    const hold = holdFolderCheck(id, 3);
    const ending = endJobsOn(d, B).then(
      () => "resolved",
      (e: unknown) => e,
    );
    await hold.reached();
    const [asideName] = setAsideNames(id);
    const locking = kit.repo.lockProject(p.id);
    const plainAtLock = plainUnderTmpSync();
    await locking;
    expect(plainAtLock).toEqual([]);
    hold.release();
    const out = await ending;
    expect(out).toBeInstanceOf(Error);
    expect((out as Error).message).toBe("simulated overwrite failure");
    await endDestruction(d, false, B);
    expect(await within(h.shredded, 1_000)).not.toBe("late");
    expect(retrySeams.held()).toEqual([]);
    expect(await overwritesSettled(p.id, Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(fds.map(zeros)).toEqual([true, true]);
    expect(activeTemp.has(asideName!)).toBe(false);
    expect(setAsideNames(id)).toEqual([]);
    expect(unhandled).toEqual([]);
  });

  it("a lock before the first try has begun (the job still runs): the set-aside name is gone when lockProject returns and out of use at once (F7); the job's end then finds nothing to overwrite; the held descriptors read zeros", async () => {
    const p = await encryptedProject();
    const lockStop = kit.repo.lockStopOf(p.id);
    const { id, place, input } = await workFolder(["a.txt", "b.txt"]);
    const fds = ["a.txt", "b.txt"].map((f) => readFd(join(place, f)));
    const h = job(p.id, place, input);
    const d = destruction(p.id, id, endsFor(lockStop));
    await endJobsOn(d, 50);
    const [asideName] = setAsideNames(id);
    expect(asideName).toBeDefined();
    expect(activeTemp.has(asideName!)).toBe(true);
    const locking = kit.repo.lockProject(p.id);
    const goneAtLock = !existsSync(join(tmpd, asideName!));
    const plainAtLock = plainUnderTmpSync();
    const inUseAtLock = activeTemp.has(asideName!);
    await locking;
    expect(goneAtLock).toBe(true);
    expect(plainAtLock).toEqual([]);
    expect(inUseAtLock).toBe(false);
    h.leave();
    await endDestruction(d, true, B);
    expect(await within(h.shredded, 1_000)).not.toBe("late");
    expect(await overwritesSettled(p.id, Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(fds.map(zeros)).toEqual([true, true]);
    expect(retrySeams.held()).toEqual([]);
    expect(activeTemp.has(asideName!)).toBe(false);
    expect(unhandled).toEqual([]);
  });

  it("a lock after the destruction went through: the listener is gone (none left on the lock stop), nothing is held, nothing registered", async () => {
    const p = await encryptedProject();
    const lockStop = kit.repo.lockStopOf(p.id);
    const before = getEventListeners(lockStop, "abort").length;
    const { id, place, input } = await workFolder(["a.txt"]);
    const h = job(p.id, place, input, { leaveAtCut: true });
    const d = destruction(p.id, id, endsFor(lockStop));
    await endJobsOn(d, B);
    await endDestruction(d, true, B);
    expect(await within(h.shredded, 1_000)).not.toBe("late");
    expect(setAsideNames(id)).toEqual([]);
    expect(getEventListeners(lockStop, "abort").length).toBe(before);
    const holds: string[] = [];
    lockOverwriteSeams.onHold = (path) => void holds.push(path);
    await kit.repo.lockProject(p.id);
    expect(holds).toEqual([]);
    expect(entryCount()).toBe(0);
    expect(unhandled).toEqual([]);
  });

  it("a plain project: with no lock stop nothing listens and nothing is held; with a plain project's stop (it never aborts) the listener is gone once the try has ended", async () => {
    const holds: string[] = [];
    lockOverwriteSeams.onHold = (path) => void holds.push(path);
    const p = await makeProject(kit, OPEN_GOV, false, "Plain");
    // No lock stop at all.
    const one = await workFolder(["a.txt"]);
    const fd1 = readFd(join(one.place, "a.txt"));
    job(p.id, one.place, one.input, { leaveAtCut: true });
    const d1 = destruction(p.id, one.id, endsFor(undefined));
    await endJobsOn(d1, B);
    await endDestruction(d1, true, B);
    expect(zeros(fd1)).toBe(true);
    expect(setAsideNames(one.id)).toEqual([]);
    // The plain project's own stop.
    const stop = kit.repo.lockStopOf(p.id);
    const before = getEventListeners(stop, "abort").length;
    const two = await workFolder(["a.txt"]);
    job(p.id, two.place, two.input);
    const d2 = destruction(p.id, two.id, endsFor(stop));
    await endJobsOn(d2, 50);
    expect(getEventListeners(stop, "abort").length).toBe(before + 1);
    expect(stop.aborted).toBe(false);
    await endDestruction(d2, true, B);
    expect(getEventListeners(stop, "abort").length).toBe(before);
    expect(holds).toEqual([]);
    expect(entryCount()).toBe(0);
  });

  it("a queue item's own folder (set aside by endJobsOn itself) is taken by a lock before the first try: gone when lockProject returns, its name let go; the held descriptor reads zeros", async () => {
    const p = await encryptedProject();
    const lockStop = kit.repo.lockStopOf(p.id);
    const id = randomUUID();
    const folder = join(tmpd, `worker-ocr-${id}`);
    await mkdir(folder);
    await writeFile(join(folder, "page.txt"), `page ${MARK.repeat(200)}`);
    const fd = readFd(join(folder, "page.txt"));
    const input = join(kit.lib.root, `in-${id}.mp3`);
    const h = enterJob({ root: kit.lib.root, projectId: p.id, input, folder })!;
    activeTemp.add(basename(folder));
    const d = destruction(p.id, id, endsFor(lockStop));
    await endJobsOn(d, 50);
    const [asideName] = readdirSync(tmpd).filter((n) => n.startsWith(`worker-ocr-${id}-`));
    expect(asideName).toBeDefined();
    const locking = kit.repo.lockProject(p.id);
    const goneAtLock = !existsSync(join(tmpd, asideName!));
    const inUseAtLock = activeTemp.has(asideName!);
    await locking;
    expect(goneAtLock).toBe(true);
    expect(inUseAtLock).toBe(false);
    h.leave();
    await endDestruction(d, true, B);
    expect(await within(h.shredded, 1_000)).not.toBe("late");
    expect(await overwritesSettled(p.id, Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(zeros(fd)).toBe(true);
  });

  it("setAside called before the destruction is known (no `ended` yet): armed when endJobsOn sets it; the lock takes the folder", async () => {
    const p = await encryptedProject();
    const lockStop = kit.repo.lockStopOf(p.id);
    const { id, place, input } = await workFolder(["a.txt"]);
    const fd = readFd(join(place, "a.txt"));
    const h = enterJob({ root: kit.lib.root, projectId: p.id, input })!;
    activeTemp.add(basename(place));
    const aside = setAsideAndHold(place)!;
    h.setAside(aside);
    const d = destruction(p.id, id, endsFor(lockStop));
    await endJobsOn(d, 50);
    const locking = kit.repo.lockProject(p.id);
    const goneAtLock = !existsSync(aside);
    await locking;
    expect(goneAtLock).toBe(true);
    h.leave();
    await endDestruction(d, true, B);
    expect(await within(h.shredded, 1_000)).not.toBe("late");
    expect(await overwritesSettled(p.id, Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(zeros(fd)).toBe(true);
    expect(activeTemp.has(basename(aside))).toBe(false);
  });

  it("the set-aside name taken by another folder before the lock: the lock touches nothing of it (identity)", async () => {
    const p = await encryptedProject();
    const lockStop = kit.repo.lockStopOf(p.id);
    const { id, place, input } = await workFolder(["a.txt"]);
    const h = job(p.id, place, input);
    const d = destruction(p.id, id, endsFor(lockStop));
    await endJobsOn(d, 50);
    const [asideName] = setAsideNames(id);
    const aside = join(tmpd, asideName!);
    // Another program moves the folder away and puts its own under the name.
    renameSync(aside, join(kit.lib.root, "moved-away"));
    mkdirSync(aside);
    writeFileSync(join(aside, "theirs.txt"), "someone else's words");
    await kit.repo.lockProject(p.id);
    expect(existsSync(join(aside, "theirs.txt"))).toBe(true);
    expect(readFileSync(join(aside, "theirs.txt"), "utf8")).toBe("someone else's words");
    h.leave();
    await endDestruction(d, true, B);
    expect(await within(h.shredded, 1_000)).not.toBe("late");
    expect(existsSync(join(aside, "theirs.txt"))).toBe(true);
    expect(readFileSync(join(aside, "theirs.txt"), "utf8")).toBe("someone else's words");
    expect(entryCount()).toBe(0);
  });
});

// ---------- Part 3: FR-868 ----------

/** The place is the lock's empty file. */
const isEmptyFile = (p: string) => {
  const st = lstatSync(p, { throwIfNoEntry: false });
  return st !== undefined && st.isFile() && st.size === 0;
};
const isFolder = (p: string) => lstatSync(p, { throwIfNoEntry: false })?.isDirectory() === true;

/** What `lstat` (links not followed) gives as the identity of the folder at `p` now. */
const idNow = (p: string): FileId => {
  const st = lstatSync(p, { bigint: true });
  return { dev: st.dev, ino: st.ino };
};
const KEEP = "someone else's words, not the job's";
const KEEP_K = "someone else's words in a folder, not the job's";
/** A folder of the test's own (inside its temporary library folder, outside `.tmp`) holding `keep.txt` and `keepdir/k.txt`. */
function target(name: string): string {
  const x = join(kit.lib.root, `target-${name}-${randomUUID()}`);
  mkdirSync(join(x, "keepdir"), { recursive: true });
  writeFileSync(join(x, "keep.txt"), KEEP);
  writeFileSync(join(x, "keepdir", "k.txt"), KEEP_K);
  return x;
}
/** Both files of a target are still there, with their content. */
const intact = (x: string) =>
  existsSync(join(x, "keep.txt")) &&
  existsSync(join(x, "keepdir", "k.txt")) &&
  readFileSync(join(x, "keep.txt"), "utf8") === KEEP &&
  readFileSync(join(x, "keepdir", "k.txt"), "utf8") === KEEP_K;
const isLink = (p: string) => lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink() === true;
/** Where a test moves a folder it swaps away (inside its temporary library folder). */
const movedAway = () => join(kit.lib.root, `moved-${randomUUID()}`);
/** Another program swaps the folder at `p`: moved away, and a symbolic link to `x` (or the folder `x` itself) put there. */
function swapFor(p: string, x: string, as: "link" | "folder"): void {
  const refuse = hooks.renameFails;
  hooks.renameFails = undefined;
  try {
    renameSync(p, movedAway());
    if (as === "link") symlinkSync(x, p, "dir");
    else renameSync(x, p);
  } finally {
    hooks.renameFails = refuse;
  }
}

describe("FR-868: no recursive removal against a held place's own path (the helper)", () => {
  /** A folder with two files, under the scratch `.tmp`. */
  async function folderWith(): Promise<string> {
    const f = join(tmpd, `place-${randomUUID()}`);
    await mkdir(f);
    await writeFile(join(f, "a.txt"), "plain A");
    await writeFile(join(f, "b.txt"), "plain B");
    return f;
  }
  /** A folder under `.tmp` whose entries bear the same names as a target's (`keep.txt`, `keepdir/k.txt`). */
  async function sameNames(): Promise<string> {
    const f = join(tmpd, `place-${randomUUID()}`);
    await mkdir(join(f, "keepdir"), { recursive: true });
    await writeFile(join(f, "keep.txt"), "the job's words");
    await writeFile(join(f, "keepdir", "k.txt"), "the job's words in a folder");
    return f;
  }
  /** What a lock does to a place: the folder removed, the empty file put there. */
  const lockAt = (f: string) => {
    rmSync(f, { recursive: true, force: true });
    hooks.recursive.pop(); // the test's own stand-in for the lock is not the helper's removal
    writeFileSync(f, "", { flag: "wx", mode: 0o600 });
  };

  it("the path has become a file (the lock's empty file) when the removal begins: it is left as it is", async () => {
    const f = await folderWith();
    const id = idNow(f);
    let once = false;
    const atStart = (p: string) => {
      if (p !== f || once) return;
      once = true;
      lockAt(f);
    };
    hooks.readdir = atStart;
    hooks.rm = (p) => atStart(p);
    await removeHeldFolder(f, id).catch(() => {});
    expect(once).toBe(true);
    expect(isEmptyFile(f)).toBe(true);
  });

  it("the path has become a file at the folder's own removal (rmdir): it is left as it is", async () => {
    const f = await folderWith();
    const id = idNow(f);
    let once = false;
    hooks.rmdir = (p) => {
      if (p !== f || once) return;
      once = true;
      lockAt(f);
    };
    await removeHeldFolder(f, id).catch(() => {});
    expect(once).toBe(true);
    expect(isEmptyFile(f)).toBe(true);
  });

  it("something written into the folder meanwhile is removed again, and the folder goes; never a recursive removal of the path itself", async () => {
    const f = await folderWith();
    const id = idNow(f);
    let rmdirs = 0;
    hooks.rmdir = (p) => {
      if (p !== f) return;
      if (++rmdirs === 1) writeFileSync(join(f, "late.txt"), "a late write");
    };
    await removeHeldFolder(f, id);
    expect(rmdirs).toBe(2);
    expect(existsSync(f)).toBe(false);
    expect(hooks.recursive.filter((p) => p === f)).toEqual([]);
  });

  it("written into again at every try: it gives up at its bound (the removal has failed) without a recursive removal of the path; the folder is left", async () => {
    const f = await folderWith();
    const id = idNow(f);
    let rmdirs = 0;
    hooks.rmdir = (p) => {
      if (p === f) writeFileSync(join(f, `late-${++rmdirs}.txt`), "a late write");
    };
    const t0 = Date.now();
    const out = await removeHeldFolder(f, id, Date.now() + 300).then(
      () => "removed",
      (e: unknown) => e,
    );
    const took = Date.now() - t0;
    expect(out).toBeInstanceOf(Error);
    expect(took).toBeGreaterThanOrEqual(290);
    expect(took).toBeLessThan(5_000);
    expect(rmdirs).toBeGreaterThanOrEqual(2);
    expect(isFolder(f)).toBe(true);
    expect(hooks.recursive.filter((p) => p === f)).toEqual([]);
  });

  it("without a bound: one pass more, as a recursive removal makes, then it has failed", async () => {
    const f = await folderWith();
    const id = idNow(f);
    let rmdirs = 0;
    hooks.rmdir = (p) => {
      if (p === f) writeFileSync(join(f, `late-${++rmdirs}.txt`), "a late write");
    };
    const out = await removeHeldFolder(f, id).then(
      () => "removed",
      (e: unknown) => e,
    );
    expect(out).toBeInstanceOf(Error);
    expect(rmdirs).toBe(2);
    expect(isFolder(f)).toBe(true);
    expect(hooks.recursive.filter((p) => p === f)).toEqual([]);
  });

  it("T1: a symbolic link to another folder at the path from the start (the identity given is the real folder's that was there before): the helper returns, the other folder is intact, the link is left", async () => {
    const x = target("t1");
    const f = await folderWith();
    const id = idNow(f);
    swapFor(f, x, "link");
    const out = await removeHeldFolder(f, id).then(
      () => "resolved",
      (e: unknown) => e,
    );
    expect(out).toBe("resolved");
    expect(intact(x)).toBe(true);
    expect(isLink(f)).toBe(true);
  });

  for (const as of ["link", "folder"] as const) {
    it(`T2: the folder swapped right before its SECOND entry's removal for ${as === "link" ? "a symbolic link to a folder" : "another real folder"} whose entries bear the same names: nothing of that folder is removed`, async () => {
      const x = target(`t2-${as}`);
      const f = await sameNames();
      const id = idNow(f);
      let removed = 0;
      // Right after the first entry's removal has ended, before the helper goes on to the second.
      hooks.afterRemoval = (q) => {
        if (dirname(q) !== f || ++removed !== 1) return;
        swapFor(f, x, as);
      };
      const out = await removeHeldFolder(f, id).then(
        () => "resolved",
        (e: unknown) => e,
      );
      expect(removed).toBeGreaterThanOrEqual(1);
      expect(out).toBe("resolved");
      if (as === "link") {
        expect(intact(x)).toBe(true);
        expect(isLink(f)).toBe(true);
      } else {
        // The other folder is the one at the path now.
        expect(isFolder(f)).toBe(true);
        expect(intact(f)).toBe(true);
      }
    });
  }

  it("T2: the folder swapped right before its own rmdir for another real folder that is EMPTY: that folder is still there afterwards", async () => {
    const f = await folderWith();
    const id = idNow(f);
    let removed = 0;
    // Right after the last (second) entry's removal has ended: the next step is the folder's own rmdir.
    hooks.afterRemoval = (q) => {
      if (dirname(q) !== f || ++removed !== 2) return;
      const empty = join(kit.lib.root, `empty-${randomUUID()}`);
      mkdirSync(empty);
      swapFor(f, empty, "folder");
    };
    const out = await removeHeldFolder(f, id).then(
      () => "resolved",
      (e: unknown) => e,
    );
    expect(removed).toBe(2);
    expect(out).toBe("resolved");
    expect(isFolder(f)).toBe(true);
    expect(readdirSync(f)).toEqual([]);
  });
});

describe("FR-868 (M-1): shredPath's last removal of a folder is a plain rmdir, walked again when something was written in", () => {
  it("T3: a SUBFOLDER swapped for a link to another folder after its last child was overwritten and removed: that folder is intact; the link is removed AS A LINK by the top folder's second walk, and the top folder is gone", async () => {
    const x = target("t3");
    const top = join(tmpd, `worker-${randomUUID()}`);
    const sub = join(top, "sub");
    mkdirSync(sub, { recursive: true });
    writeFileSync(join(sub, "a.txt"), MARK.repeat(50));
    writeFileSync(join(top, "z.txt"), MARK.repeat(50));
    let swapped = false;
    hooks.afterRemoval = (q) => {
      if (q !== join(sub, "a.txt") || swapped) return;
      swapped = true;
      swapFor(sub, x, "link");
    };
    let walks = 0;
    hooks.readdir = (p) => void (p === top && walks++);
    const out = await shredPath(top, undefined, { carryOn: true }).then(
      () => "resolved",
      (e: unknown) => e,
    );
    expect(swapped).toBe(true);
    expect(out).toBe("resolved");
    expect(intact(x)).toBe(true);
    expect(walks).toBe(2);
    expect(lstatSync(top, { throwIfNoEntry: false })).toBeUndefined();
  });

  it("T4: the TOP folder swapped for a link right before its last removal: shredPath resolves, the other folder is intact, the link is left", async () => {
    const x = target("t4");
    const top = join(tmpd, `worker-${randomUUID()}`);
    mkdirSync(top);
    writeFileSync(join(top, "a.txt"), MARK.repeat(50));
    let swapped = false;
    hooks.afterRemoval = (q) => {
      if (q !== join(top, "a.txt") || swapped) return;
      swapped = true;
      swapFor(top, x, "link");
    };
    const out = await shredPath(top, undefined, { carryOn: true }).then(
      () => "resolved",
      (e: unknown) => e,
    );
    expect(swapped).toBe(true);
    expect(out).toBe("resolved");
    expect(intact(x)).toBe(true);
    expect(isLink(top)).toBe(true);
  });

  it("T8: a file written into the folder after the first walk and before its rmdir is overwritten (zeros through a descriptor held on it) and removed in a second walk, and the folder goes", async () => {
    const f = join(tmpd, `worker-${randomUUID()}`);
    mkdirSync(f);
    writeFileSync(join(f, "a.txt"), MARK.repeat(50));
    let fd: number | undefined;
    const beforeLast = (p: string) => {
      if (p !== f || fd !== undefined) return;
      writeFileSync(join(f, "late.txt"), MARK.repeat(50));
      fd = readFd(join(f, "late.txt"));
    };
    hooks.rmdir = beforeLast;
    hooks.rm = (p) => beforeLast(p);
    const out = await shredPath(f).then(
      () => "resolved",
      (e: unknown) => e,
    );
    expect(out).toBe("resolved");
    expect(fd).toBeDefined();
    expect(zeros(fd!)).toBe(true);
    expect(lstatSync(f, { throwIfNoEntry: false })).toBeUndefined();
  });

  it("T8: a folder written into again before every rmdir (the writer stops by itself after five files) is walked exactly twice and the ENOTEMPTY answer is thrown; the folder is left", async () => {
    const f = join(tmpd, `worker-${randomUUID()}`);
    mkdirSync(f);
    writeFileSync(join(f, "a.txt"), MARK.repeat(50));
    let writes = 0;
    let walks = 0;
    hooks.readdir = (p) => void (p === f && walks++);
    const beforeLast = (p: string) => {
      if (p === f && writes < 5) writeFileSync(join(f, `late-${++writes}.txt`), "a late write");
    };
    hooks.rmdir = beforeLast;
    hooks.rm = (p) => beforeLast(p);
    const out = await shredPath(f).then(
      () => "resolved",
      (e: unknown) => e,
    );
    expect(out).toBeInstanceOf(Error);
    expect((out as NodeJS.ErrnoException).code).toBe("ENOTEMPTY");
    expect(walks).toBe(2);
    expect(isFolder(f)).toBe(true);
  });
});

describe("FR-868: a lock during the last removal of a folder left IN PLACE leaves the place guarded", () => {
  /** A work folder left in place (its rename refused), as the fr837 tests force it. */
  async function inPlace(files: string[]) {
    const w = await workFolder(files);
    hooks.renameFails = (from) => from === w.place;
    return w;
  }
  /**
   * The first `rm` or `rmdir` of `place` itself runs `fn` first (a removal of it is under way); `after()` tells whether
   * the place was the empty file right when that removal had ended, before its caller went on.
   */
  function atRemovalOf(place: string, fn: () => void): (() => boolean) & { after: () => boolean | undefined } {
    let fired = false;
    let after: boolean | undefined;
    const at = (p: string) => {
      if (p !== place || fired) return;
      fired = true;
      hooks.afterRemoval = (q) => {
        if (q !== place || after !== undefined) return;
        after = isEmptyFile(place);
      };
      fn();
    };
    hooks.rm = (p) => at(p);
    hooks.rmdir = (p) => at(p);
    return Object.assign(() => fired, { after: () => after });
  }

  it("B1: the owner's try reaches its last removal of the folder in place and the lock lands then: after that removal the place is the empty file and its name is still held", async () => {
    retrySeams.delaysMs = [50, 60_000, 60_000, 60_000];
    const p = await encryptedProject();
    const lockStop = kit.repo.lockStopOf(p.id);
    refuseFirstOnce();
    const { id, place, input } = await inPlace(["a.txt", "b.txt"]);
    job(p.id, place, input, { leaveAtCut: true });
    const d = destruction(p.id, id, endsFor(lockStop));
    let locking: Promise<void> | undefined;
    const fired = atRemovalOf(place, () => void (locking = kit.repo.lockProject(p.id)));
    await expect(endJobsOn(d, B)).rejects.toThrow("simulated overwrite failure");
    await endDestruction(d, false, B);
    expect(retrySeams.held()).toEqual([place]);
    await until(fired, 5_000);
    await locking;
    await settleWithin(1_000, () => retrySeams.held().length === 0);
    await sleep(100);
    expect(retrySeams.held()).toEqual([]);
    expect(isEmptyFile(place)).toBe(true);
    expect(heldTemp.has(basename(place))).toBe(true);
    expect(plainUnderTmpSync()).toEqual([]);
    expect(unhandled).toEqual([]);
  });

  it("A2: the library's close has begun its bounded removal of the folder in place and the lock lands then: after the close's drain the place is the empty file and its name is still held", async () => {
    retrySeams.delaysMs = [60_000, 60_000, 60_000, 60_000];
    const p = await encryptedProject();
    const lockStop = kit.repo.lockStopOf(p.id);
    refuseFirstOnce();
    const { id, place, input } = await inPlace(["a.txt", "b.txt"]);
    job(p.id, place, input, { leaveAtCut: true });
    const watch = onceDrain();
    const d = destruction(p.id, id, endsFor(lockStop, watch));
    await expect(endJobsOn(d, B)).rejects.toThrow("simulated overwrite failure");
    await endDestruction(d, false, B);
    expect(retrySeams.held()).toEqual([place]);
    let locking: Promise<void> | undefined;
    const fired = atRemovalOf(place, () => void (locking = kit.repo.lockProject(p.id)));
    await watch.closeDrain();
    await locking;
    expect(fired()).toBe(true);
    expect(retrySeams.held()).toEqual([]);
    expect(isEmptyFile(place)).toBe(true);
    expect(heldTemp.has(basename(place))).toBe(true);
    expect(unhandled).toEqual([]);
  });

  it("W10 in place: the owner holds the folder in place; lockProject: when it returns the place is the empty file, its name held, nothing plain; the held descriptor then reads zeros", async () => {
    retrySeams.delaysMs = [60_000, 60_000, 60_000, 60_000];
    const p = await encryptedProject();
    const lockStop = kit.repo.lockStopOf(p.id);
    const refused = refuseFirstOnce();
    const { id, place, input } = await inPlace(["a.txt", "b.txt"]);
    job(p.id, place, input, { leaveAtCut: true });
    const d = destruction(p.id, id, endsFor(lockStop));
    await expect(endJobsOn(d, B)).rejects.toThrow("simulated overwrite failure");
    await endDestruction(d, false, B);
    expect(retrySeams.held()).toEqual([place]);
    const fd = readFd(refused()!);
    const locking = kit.repo.lockProject(p.id);
    const placeAtLock = isEmptyFile(place);
    const plainAtLock = plainUnderTmpSync();
    await locking;
    expect(placeAtLock).toBe(true);
    expect(plainAtLock).toEqual([]);
    expect(heldTemp.has(basename(place))).toBe(true);
    expect(await overwritesSettled(p.id, Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(zeros(fd)).toBe(true);
    expect(retrySeams.held()).toEqual([]);
    expect(isEmptyFile(place)).toBe(true);
  });

  for (const nth of [2, 3] as const) {
    it(`W11 in place (${nth === 2 ? "the try ends without a failure" : "an earlier file of the try had failed"}): the first try held at its check of the folder; lockProject: the place is the empty file, its name held, nothing plain; the try ends without throwing; the held descriptors read zeros`, async () => {
      const p = await encryptedProject();
      const lockStop = kit.repo.lockStopOf(p.id);
      if (nth === 3) refuseFirstOnce();
      const { id, place, input } = await inPlace(["a.txt", "b.txt"]);
      const fds = ["a.txt", "b.txt"].map((f) => readFd(join(place, f)));
      const h = job(p.id, place, input, { leaveAtCut: true });
      const d = destruction(p.id, id, endsFor(lockStop));
      const hold = holdFolderCheck(id, nth, place);
      const ending = endJobsOn(d, B).then(
        () => "resolved",
        (e: unknown) => e,
      );
      await hold.reached();
      const locking = kit.repo.lockProject(p.id);
      const placeAtLock = isEmptyFile(place);
      const plainAtLock = plainUnderTmpSync();
      await locking;
      expect(placeAtLock).toBe(true);
      expect(plainAtLock).toEqual([]);
      hold.release();
      // A folder in place: the walk meets the lock's empty file, not nothing; the try ends as at a folder that is gone.
      expect(await ending).toBe("resolved");
      await endDestruction(d, true, B);
      expect(await within(h.shredded, 1_000)).not.toBe("late");
      expect(await overwritesSettled(p.id, Date.now() + 5_000)).toEqual({ pending: 0 });
      expect(fds.map(zeros)).toEqual([true, true]);
      expect(isEmptyFile(place)).toBe(true);
      expect(heldTemp.has(basename(place))).toBe(true);
      expect(retrySeams.held()).toEqual([]);
      expect(unhandled).toEqual([]);
    });
  }

  it("a lock before the first try, the folder in place (the job still runs): when lockProject returns the place is the empty file, its name held, nothing plain; the job's end finds nothing to overwrite and the destruction's wait ends without a failure; the held descriptors read zeros", async () => {
    const p = await encryptedProject();
    const lockStop = kit.repo.lockStopOf(p.id);
    const { id, place, input } = await inPlace(["a.txt", "b.txt"]);
    const fds = ["a.txt", "b.txt"].map((f) => readFd(join(place, f)));
    const h = job(p.id, place, input);
    const d = destruction(p.id, id, endsFor(lockStop));
    // The cut is the first, synchronous step of endJobsOn: the folder is left in place, its name held.
    const ending = endJobsOn(d, 2_000).then(
      () => "resolved",
      (e: unknown) => e,
    );
    expect(heldTemp.has(basename(place))).toBe(true);
    expect(isFolder(place)).toBe(true);
    const locking = kit.repo.lockProject(p.id);
    const placeAtLock = isEmptyFile(place);
    const plainAtLock = plainUnderTmpSync();
    await locking;
    expect(placeAtLock).toBe(true);
    expect(plainAtLock).toEqual([]);
    h.leave();
    expect(await ending).toBe("resolved");
    await endDestruction(d, true, B);
    expect(await within(h.shredded, 1_000)).not.toBe("late");
    expect(await overwritesSettled(p.id, Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(fds.map(zeros)).toEqual([true, true]);
    expect(isEmptyFile(place)).toBe(true);
    expect(heldTemp.has(basename(place))).toBe(true);
    expect(retrySeams.held()).toEqual([]);
    expect(unhandled).toEqual([]);
  });

  it("W11 in place, the lock during the first try's last removal of the folder: after that removal the place is the empty file and its name is still held", async () => {
    const p = await encryptedProject();
    const lockStop = kit.repo.lockStopOf(p.id);
    const { id, place, input } = await inPlace(["a.txt", "b.txt"]);
    const h = job(p.id, place, input, { leaveAtCut: true });
    const d = destruction(p.id, id, endsFor(lockStop));
    let locking: Promise<void> | undefined;
    const fired = atRemovalOf(place, () => void (locking = kit.repo.lockProject(p.id)));
    const out = await endJobsOn(d, B).then(
      () => "resolved",
      (e: unknown) => e,
    );
    await locking;
    expect(fired()).toBe(true);
    // Right when that removal has ended (before the try's own end puts an empty file back).
    expect(fired.after()).toBe(true);
    expect(out).toBe("resolved");
    await endDestruction(d, true, B);
    expect(await within(h.shredded, 1_000)).not.toBe("late");
    expect(isEmptyFile(place)).toBe(true);
    expect(heldTemp.has(basename(place))).toBe(true);
    expect(unhandled).toEqual([]);
  });
});

describe("FR-868 (M-1): no removal reads or removes through a link put at the path", () => {
  it("T5: the owner's last try (giveUp, removeBounded): the set-aside name swapped for a link to another folder between its identity check and the helper's first step: that folder is intact", async () => {
    retrySeams.delaysMs = [50];
    const x = target("t5");
    const p = await makeProject(kit, OPEN_GOV, false, "Plain");
    const stop = new AbortController();
    stops.push(stop);
    shredSeams.failFor = (path) => basename(path) === "a.txt";
    const { id, place, input } = await workFolder(["a.txt", "b.txt"]);
    job(p.id, place, input, { leaveAtCut: true });
    const d = destruction(p.id, id, endsFor(stop.signal));
    // The reads of the set-aside folder: the first try's walk, the one try again's walk, then the helper's (removeBounded).
    let reads = 0;
    let swapped: string | undefined;
    hooks.readdir = (q) => {
      if (dirname(q) !== tmpd || !basename(q).startsWith(`worker-${id}-`) || ++reads !== 3) return;
      swapped = q;
      swapFor(q, x, "link");
    };
    await expect(endJobsOn(d, B)).rejects.toThrow("simulated overwrite failure");
    await endDestruction(d, false, B);
    await until(() => retrySeams.held().length === 0, 5_000);
    expect(swapped).toBeDefined();
    expect(intact(x)).toBe(true);
    expect(isLink(swapped!)).toBe(true);
    expect(unhandled).toEqual([]);
  });

  it("T6: inside lockProject (the owner's endAtLock), a folder IN PLACE swapped for a link to another folder between the hold's opens and the removal: that folder is intact, nothing is thrown out of lockProject, the place is the lock's empty file", async () => {
    retrySeams.delaysMs = [60_000, 60_000, 60_000, 60_000];
    lockOverwriteSeams.log = () => {};
    const x = target("t6");
    const p = await encryptedProject();
    const lockStop = kit.repo.lockStopOf(p.id);
    refuseFirstOnce();
    const { id, place, input } = await workFolder(["a.txt", "b.txt"]);
    hooks.renameFails = (from) => from === place;
    job(p.id, place, input, { leaveAtCut: true });
    const d = destruction(p.id, id, endsFor(lockStop));
    await expect(endJobsOn(d, B)).rejects.toThrow("simulated overwrite failure");
    await endDestruction(d, false, B);
    expect(retrySeams.held()).toEqual([place]);
    let swapped = false;
    lockOverwriteSeams.onHold = (q) => {
      if (q !== place || swapped) return;
      swapped = true;
      swapFor(place, x, "link");
    };
    const out = await kit.repo.lockProject(p.id).then(
      () => "resolved",
      (e: unknown) => e,
    );
    expect(swapped).toBe(true);
    expect(out).toBe("resolved");
    expect(intact(x)).toBe(true);
    expect(isEmptyFile(place)).toBe(true);
    expect(retrySeams.held()).toEqual([]);
    expect(unhandled).toEqual([]);
  });

  it("T7: inside lockProject (asideAtLock, before the first try), a folder IN PLACE swapped for a link to another folder between the hold's opens and the removal: that folder is intact, nothing is thrown out of lockProject, the place is the lock's empty file", async () => {
    lockOverwriteSeams.log = () => {};
    const x = target("t7");
    const p = await encryptedProject();
    const lockStop = kit.repo.lockStopOf(p.id);
    const { id, place, input } = await workFolder(["a.txt"]);
    hooks.renameFails = (from) => from === place;
    const h = job(p.id, place, input);
    const d = destruction(p.id, id, endsFor(lockStop));
    const ending = endJobsOn(d, 2_000).then(
      () => "resolved",
      (e: unknown) => e,
    );
    expect(isFolder(place)).toBe(true);
    let swapped = false;
    lockOverwriteSeams.onHold = (q) => {
      if (q !== place || swapped) return;
      swapped = true;
      swapFor(place, x, "link");
    };
    const out = await kit.repo.lockProject(p.id).then(
      () => "resolved",
      (e: unknown) => e,
    );
    const placeAtLock = isEmptyFile(place);
    h.leave();
    expect(await ending).toBe("resolved");
    await endDestruction(d, true, B);
    expect(swapped).toBe(true);
    expect(out).toBe("resolved");
    expect(intact(x)).toBe(true);
    expect(placeAtLock).toBe(true);
    expect(unhandled).toEqual([]);
  });

  for (const where of ["endAtLock", "asideAtLock"] as const) {
    it(`${where === "endAtLock" ? "T6" : "T7"} (set aside): inside lockProject (${where === "endAtLock" ? "the owner's endAtLock" : "asideAtLock, before the first try"}), a SET-ASIDE name swapped for a link to a folder whose entries bear the job's names, between the hold's opens and the removal: that folder is intact, the link is removed as a link, nothing is thrown out of lockProject`, async () => {
      lockOverwriteSeams.log = () => {};
      retrySeams.delaysMs = [60_000, 60_000, 60_000, 60_000];
      const x = target(`${where}-aside`);
      const p = await encryptedProject();
      const lockStop = kit.repo.lockStopOf(p.id);
      const { id, place, input } = await workFolder(["keep.txt"]);
      let aside: string;
      let h: ReturnType<typeof job>;
      let d: ReturnType<typeof destruction>;
      let ending: Promise<unknown> | undefined;
      if (where === "asideAtLock") {
        h = job(p.id, place, input);
        d = destruction(p.id, id, endsFor(lockStop));
        ending = endJobsOn(d, 2_000).then(
          () => "resolved",
          (e: unknown) => e,
        );
        aside = join(tmpd, setAsideNames(id)[0]!);
      } else {
        refuseFirstOnce();
        h = job(p.id, place, input, { leaveAtCut: true });
        d = destruction(p.id, id, endsFor(lockStop));
        await expect(endJobsOn(d, B)).rejects.toThrow("simulated overwrite failure");
        await endDestruction(d, false, B);
        aside = retrySeams.held()[0]!;
      }
      expect(isFolder(aside)).toBe(true);
      let swapped = false;
      lockOverwriteSeams.onHold = (q) => {
        if (q !== aside || swapped) return;
        swapped = true;
        swapFor(aside, x, "link");
      };
      const out = await kit.repo.lockProject(p.id).then(
        () => "resolved",
        (e: unknown) => e,
      );
      const atLock = lstatSync(aside, { throwIfNoEntry: false });
      if (where === "asideAtLock") {
        h.leave();
        expect(await ending).toBe("resolved");
        await endDestruction(d, true, B);
      }
      expect(await overwritesSettled(p.id, Date.now() + 5_000)).toEqual({ pending: 0 });
      expect(swapped).toBe(true);
      expect(out).toBe("resolved");
      expect(intact(x)).toBe(true);
      expect(atLock).toBeUndefined();
      expect(retrySeams.held()).toEqual([]);
      expect(unhandled).toEqual([]);
    });
  }
});

describe("FR-828 Part 0 (M-2): the lock's listener is armed on the project's CURRENT stop", () => {
  it("the destruction begins; the project is locked and unlocked (its stop is now a new one); a job enters, is cut and set aside; the project is locked again: when lockProject returns no name in the private folder reaches the plain words, and the held descriptor then reads zeros", async () => {
    const p = await encryptedProject();
    const first = kit.repo.lockStopOf(p.id);
    const { id, place, input } = await workFolder(["a.txt"]);
    const fd = readFd(join(place, "a.txt"));
    // As retention.ts's ownerEnds: the stop captured at the start, and the stop as it is now.
    const d = beginDestruction(kit.lib.root, p.id, { ...endsFor(first), lockStopNow: () => kit.repo.lockStopOf(p.id) });
    await kit.repo.lockProject(p.id);
    await kit.repo.unlockProject(p.id, PASS);
    expect(first.aborted).toBe(true);
    expect(kit.repo.lockStopOf(p.id)).not.toBe(first);
    const h = job(p.id, place, input);
    coverPlan(d, [{ sourceId: "s1", assetId: id, path: `in-${id}.mp3` }]);
    await endJobsOn(d, 50);
    expect(setAsideNames(id)).toHaveLength(1);
    await kit.repo.lockProject(p.id);
    const plainAtLock = plainUnderTmpSync();
    expect(plainAtLock).toEqual([]);
    h.leave();
    await endDestruction(d, true, B);
    expect(await within(h.shredded, 1_000)).not.toBe("late");
    expect(await overwritesSettled(p.id, Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(zeros(fd)).toBe(true);
    expect(unhandled).toEqual([]);
  });

  /**
   * N-7: the destruction begins; the project is locked and unlocked; a job enters and is cut; the first try fails once
   * on a file. Returns what the owner had at the moment the try rejected.
   */
  async function ownerAfterLockAndUnlock(lines: string[], holds: string[]) {
    lockOverwriteSeams.log = (l) => void lines.push(l);
    lockOverwriteSeams.onHold = (q) => void holds.push(q);
    const p = await encryptedProject();
    const first = kit.repo.lockStopOf(p.id);
    const { id, place, input } = await workFolder(["a.txt", "b.txt", "c.txt"]);
    const fds = ["a.txt", "b.txt", "c.txt"].map((f) => readFd(join(place, f)));
    // As retention.ts's ownerEnds: the stop captured at the start, and the stop as it is now.
    const d = beginDestruction(kit.lib.root, p.id, { ...endsFor(first), lockStopNow: () => kit.repo.lockStopOf(p.id) });
    await kit.repo.lockProject(p.id);
    await kit.repo.unlockProject(p.id, PASS);
    expect(first.aborted).toBe(true);
    const refused = refuseFirstOnce();
    job(p.id, place, input, { leaveAtCut: true });
    coverPlan(d, [{ sourceId: "s1", assetId: id, path: `in-${id}.mp3` }]);
    await expect(endJobsOn(d, B)).rejects.toThrow("simulated overwrite failure");
    // Right when the try has rejected (no timer can have run since the owner took the folder).
    const heldThen = retrySeams.held();
    const holdsThen = [...holds];
    const folderThen = heldThen.length === 1 && isFolder(heldThen[0]!);
    await endDestruction(d, false, B);
    return { p, fds, refused, heldThen, holdsThen, folderThen };
  }

  it("N-7: after a lock and an unlock since the destruction began, a first try that fails goes to an owner that does NOT end at once (nothing held, the folder still set aside under its name); the owner's next try overwrites and removes it by name", async () => {
    retrySeams.delaysMs = [200, 60_000, 60_000, 60_000];
    const lines: string[] = [];
    const holds: string[] = [];
    const { fds, refused, heldThen, holdsThen, folderThen } = await ownerAfterLockAndUnlock(lines, holds);
    expect(holdsThen).toEqual([]);
    expect(heldThen).toHaveLength(1);
    expect(folderThen).toBe(true);
    const aside = heldThen[0]!;
    expect(dirname(refused()!)).toBe(aside);
    await until(() => retrySeams.held().length === 0, 5_000);
    expect(existsSync(aside)).toBe(false);
    expect(holds).toEqual([]);
    expect(fds.map(zeros)).toEqual([true, true, true]);
    expect(activeTemp.has(basename(aside))).toBe(false);
    expect(lines).toEqual([]);
    expect(entryCount()).toBe(0);
    expect(unhandled).toEqual([]);
  });

  it("N-7: the same, and the project is locked while that owner waits: the lock ends the owner (the set-aside name is gone and nothing plain is named when lockProject returns; the held descriptors read zeros after the settle)", async () => {
    retrySeams.delaysMs = [60_000, 60_000, 60_000, 60_000];
    const lines: string[] = [];
    const holds: string[] = [];
    const { p, fds, heldThen, holdsThen, folderThen } = await ownerAfterLockAndUnlock(lines, holds);
    expect(holdsThen).toEqual([]);
    expect(heldThen).toHaveLength(1);
    expect(folderThen).toBe(true);
    const aside = heldThen[0]!;
    expect(retrySeams.held()).toEqual([aside]);
    const locking = kit.repo.lockProject(p.id);
    const goneAtLock = !existsSync(aside);
    const plainAtLock = plainUnderTmpSync();
    await locking;
    expect(goneAtLock).toBe(true);
    expect(plainAtLock).toEqual([]);
    expect(holds).toEqual([aside]);
    expect(await overwritesSettled(p.id, Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(fds.map(zeros)).toEqual([true, true, true]);
    expect(retrySeams.held()).toEqual([]);
    expect(activeTemp.has(basename(aside))).toBe(false);
    expect(lines).toEqual([]);
    expect(unhandled).toEqual([]);
  });
});

describe("FR-828 Part 0 (M-3): a try whose folder in place the lock took ends quietly, but only when the folder is really gone from its place", () => {
  /** The overwrite of the first file it is asked about is refused every time (by the try and by the lock's guarded open). */
  function refuseFirstAlways(): () => string | undefined {
    let first: string | undefined;
    shredSeams.failFor = (path) => {
      first ??= path;
      return path === first;
    };
    return () => first;
  }
  async function inPlace(files: string[]) {
    const w = await workFolder(files);
    hooks.renameFails = (from) => from === w.place;
    return w;
  }

  it("(i) the lock lands while the first try has a file OPEN: the try resolves, nothing plain is named when lockProject returns, the place is the empty file, and the held descriptors read zeros after the settle", async () => {
    const p = await encryptedProject();
    const lockStop = kit.repo.lockStopOf(p.id);
    const { id, place, input } = await inPlace(["a.txt", "b.txt"]);
    const fds = ["a.txt", "b.txt"].map((f) => readFd(join(place, f)));
    const h = job(p.id, place, input, { leaveAtCut: true });
    const d = destruction(p.id, id, endsFor(lockStop));
    const held = gate();
    const reached = gate();
    hooks.open = async (q) => {
      if (q !== join(place, "b.txt")) return;
      hooks.open = undefined;
      reached.open();
      await held.wait();
    };
    const ending = endJobsOn(d, B).then(
      () => "resolved",
      (e: unknown) => e,
    );
    await reached.wait();
    const locking = kit.repo.lockProject(p.id);
    const plainAtLock = plainUnderTmpSync();
    await locking;
    held.open();
    expect(plainAtLock).toEqual([]);
    expect(await ending).toBe("resolved");
    await endDestruction(d, true, B);
    expect(await within(h.shredded, 1_000)).not.toBe("late");
    expect(await overwritesSettled(p.id, Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(fds.map(zeros)).toEqual([true, true]);
    expect(isEmptyFile(place)).toBe(true);
    expect(heldTemp.has(basename(place))).toBe(true);
    expect(retrySeams.held()).toEqual([]);
    expect(unhandled).toEqual([]);
  });

  it("(ii) an earlier file of the try failed and the lock cannot hold that file either: the try resolves, and the lock's log line counts 1 file deleted without overwriting", async () => {
    const lines: string[] = [];
    lockOverwriteSeams.log = (l) => void lines.push(l);
    const p = await encryptedProject();
    const lockStop = kit.repo.lockStopOf(p.id);
    const refused = refuseFirstAlways();
    const { id, place, input } = await inPlace(["a.txt", "b.txt"]);
    const fds = new Map(["a.txt", "b.txt"].map((f) => [join(place, f), readFd(join(place, f))]));
    const h = job(p.id, place, input, { leaveAtCut: true });
    const d = destruction(p.id, id, endsFor(lockStop));
    // Held at its check of the folder before the second child: the first child's overwrite has failed by then.
    const hold = holdFolderCheck(id, 3, place);
    const ending = endJobsOn(d, B).then(
      () => "resolved",
      (e: unknown) => e,
    );
    await hold.reached();
    await kit.repo.lockProject(p.id);
    hold.release();
    expect(await ending).toBe("resolved");
    await endDestruction(d, true, B);
    expect(await within(h.shredded, 1_000)).not.toBe("late");
    expect(await overwritesSettled(p.id, Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(lines).toEqual(["A lock deleted 1 working files of a job without overwriting them, and 0 overwrites of working files failed (FR-828)."]);
    // The refused file was only deleted; the other was held and zeroed.
    expect([...fds].map(([path, fd]) => [path === refused(), zeros(fd)])).toEqual(expect.arrayContaining([[true, false], [false, true]]));
    expect(isEmptyFile(place)).toBe(true);
    expect(retrySeams.held()).toEqual([]);
    expect(unhandled).toEqual([]);
  });

  it("(iii) the lock's own removal FAILS (the folder stays at its place) and the try then fails: the failure reaches the owner (which ends at the lock and holds the folder again) and the try rejects", async () => {
    lockOverwriteSeams.log = () => {};
    const p = await encryptedProject();
    const lockStop = kit.repo.lockStopOf(p.id);
    refuseFirstAlways();
    const { id, place, input } = await inPlace(["a.txt", "b.txt"]);
    const h = job(p.id, place, input, { leaveAtCut: true });
    const d = destruction(p.id, id, endsFor(lockStop));
    const holds: string[] = [];
    lockOverwriteSeams.onHold = (q) => void holds.push(q);
    let failed = false;
    hooks.rmSyncFails = (q) => {
      if (q !== place || failed) return false;
      failed = true;
      return true;
    };
    const hold = holdFolderCheck(id, 3, place);
    const ending = endJobsOn(d, B).then(
      () => "resolved",
      (e: unknown) => e,
    );
    await hold.reached();
    await kit.repo.lockProject(p.id);
    expect(failed).toBe(true);
    expect(isFolder(place)).toBe(true);
    hold.release();
    const out = await ending;
    expect(out).toBeInstanceOf(Error);
    expect((out as Error).message).toBe("simulated overwrite failure");
    await endDestruction(d, false, B);
    expect(await within(h.shredded, 1_000)).not.toBe("late");
    expect(holds).toEqual([place, place]);
    expect(isEmptyFile(place)).toBe(true);
    expect(heldTemp.has(basename(place))).toBe(true);
    expect(retrySeams.held()).toEqual([]);
    expect(await overwritesSettled(p.id, Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(unhandled).toEqual([]);
  });

  it("(iii-b) FR-891: the lock's own removal FAILS and leaves the refused file under its name; the owner's second hold removes it: the log counts that file ONCE, not at both holds", async () => {
    const lines: string[] = [];
    lockOverwriteSeams.log = (l) => void lines.push(l);
    const p = await encryptedProject();
    const lockStop = kit.repo.lockStopOf(p.id);
    refuseFirstAlways();
    const { id, place, input } = await inPlace(["a.txt", "b.txt"]);
    const h = job(p.id, place, input, { leaveAtCut: true });
    const d = destruction(p.id, id, endsFor(lockStop));
    const holds: string[] = [];
    lockOverwriteSeams.onHold = (q) => void holds.push(q);
    let failed = false;
    hooks.rmSyncFails = (q) => {
      if (q !== place || failed) return false;
      failed = true;
      return true;
    };
    const hold = holdFolderCheck(id, 3, place);
    const ending = endJobsOn(d, B).then(
      () => "resolved",
      (e: unknown) => e,
    );
    await hold.reached();
    await kit.repo.lockProject(p.id);
    expect(failed).toBe(true);
    expect(isFolder(place)).toBe(true);
    const linesAtLock = [...lines];
    hold.release();
    expect(await ending).toBeInstanceOf(Error);
    await endDestruction(d, false, B);
    expect(await within(h.shredded, 1_000)).not.toBe("late");
    expect(holds).toEqual([place, place]);
    expect(isEmptyFile(place)).toBe(true);
    expect(await overwritesSettled(p.id, Date.now() + 5_000)).toEqual({ pending: 0 });
    // The first hold's removal failed: its refused file was still there, so that hold says nothing of it.
    expect(linesAtLock).toEqual([]);
    expect(lines).toEqual(["A lock deleted 1 working files of a job without overwriting them, and 0 overwrites of working files failed (FR-828)."]);
    expect(retrySeams.held()).toEqual([]);
    expect(unhandled).toEqual([]);
  });
});

describe("FR-828 Part 0 (M-4): the bound of the lock's zeroing of a set-aside folder", () => {
  it("a lock takes the set-aside folder of a job that has NOT ended: nothing is zeroed before the entry's time plus its bound (a held descriptor still reads the plain words shortly before it; the zeroing starts at or after it)", async () => {
    const p = await encryptedProject();
    const lockStop = kit.repo.lockStopOf(p.id);
    const { id, place, input } = await workFolder(["a.txt"]);
    const fd = readFd(join(place, "a.txt"));
    const h = job(p.id, place, input);
    const d = destruction(p.id, id, endsFor(lockStop));
    await endJobsOn(d, 50);
    expect(setAsideNames(id)).toHaveLength(1);
    const fills: number[] = [];
    lockOverwriteSeams.beforeFill = async () => void fills.push(Date.now());
    // The entry's time is taken inside lockProject, so at or after t0: its zeroing is due at or after t0 + B.
    const t0 = Date.now();
    await kit.repo.lockProject(p.id);
    await sleep(Math.max(0, t0 + B - 100 - Date.now()));
    const plainBefore = readAll(fd).includes(MARK);
    const fillsBefore = fills.length;
    h.leave();
    await endDestruction(d, true, B);
    expect(await overwritesSettled(p.id, Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(plainBefore).toBe(true);
    expect(fillsBefore).toBe(0);
    expect(fills).toHaveLength(1);
    // A timer may fire a millisecond early.
    expect(fills[0]!).toBeGreaterThanOrEqual(t0 + B - 2);
    expect(zeros(fd)).toBe(true);
    expect(unhandled).toEqual([]);
  });
});

describe("FR-868 (M-1): shredPath's walks after the first begin with the folder's check", () => {
  for (const kind of ["aside", "inPlace"] as const) {
    it(`N-1 (S5L-2a, ${kind === "aside" ? "set aside" : "in place"}): a lock takes the folder between the rmdir that answered "not empty" and shredPath's second walk: the try resolves, nothing plain is named when lockProject returns, and the late file's held descriptor reads zeros after the settle`, async () => {
      lockOverwriteSeams.log = () => {};
      const p = await encryptedProject();
      const lockStop = kit.repo.lockStopOf(p.id);
      const { id, place, input } = await workFolder(["a.txt"]);
      if (kind === "inPlace") hooks.renameFails = (from) => from === place;
      const h = job(p.id, place, input, { leaveAtCut: true });
      const d = destruction(p.id, id, endsFor(lockStop));
      const mine = (q: string) => (kind === "inPlace" ? q === place : dirname(q) === tmpd && basename(q).startsWith(`worker-${id}-`));
      // A late file written right before the first rmdir (so it answers "not empty"), then the lock right after it.
      let lateFd: number | undefined;
      let rmdirSeen = false;
      hooks.rmdir = (q) => {
        if (!mine(q) || rmdirSeen) return;
        rmdirSeen = true;
        writeFileSync(join(q, "late.txt"), MARK.repeat(20));
        lateFd = readFd(join(q, "late.txt"));
      };
      let locking: Promise<void> | undefined;
      let plainAtLock: string[] | undefined;
      hooks.afterRemoval = (q) => {
        if (!mine(q) || !rmdirSeen || locking) return;
        locking = kit.repo.lockProject(p.id);
        plainAtLock = plainUnderTmpSync();
      };
      const out = await endJobsOn(d, B).then(
        () => "resolved",
        (e: unknown) => e,
      );
      await locking;
      await endDestruction(d, out === "resolved", B);
      expect(await within(h.shredded, 1_000)).not.toBe("late");
      expect(locking).toBeDefined();
      expect(out).toBe("resolved");
      expect(plainAtLock).toEqual([]);
      expect(await overwritesSettled(p.id, Date.now() + 5_000)).toEqual({ pending: 0 });
      expect(lateFd).toBeDefined();
      expect(zeros(lateFd!)).toBe(true);
      expect(retrySeams.held()).toEqual([]);
      if (kind === "inPlace") {
        expect(isEmptyFile(place)).toBe(true);
        expect(heldTemp.has(basename(place))).toBe(true);
      } else expect(setAsideNames(id)).toEqual([]);
      expect(unhandled).toEqual([]);
    });
  }

  it("N-1 (S5L-2b): another program removes the set-aside folder between the rmdir that answered \"not empty\" and shredPath's second walk (no lock): the try resolves and the owner holds nothing", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Plain");
    const { id, place, input } = await workFolder(["a.txt"]);
    const h = job(p.id, place, input, { leaveAtCut: true });
    const d = destruction(p.id, id, endsFor(undefined));
    const mine = (q: string) => dirname(q) === tmpd && basename(q).startsWith(`worker-${id}-`);
    let rmdirSeen = false;
    hooks.rmdir = (q) => {
      if (!mine(q) || rmdirSeen) return;
      rmdirSeen = true;
      writeFileSync(join(q, "late.txt"), "late");
    };
    let removed = false;
    hooks.afterRemoval = (q) => {
      if (!mine(q) || !rmdirSeen || removed) return;
      removed = true;
      rmSync(q, { recursive: true, force: true });
    };
    const out = await endJobsOn(d, B).then(
      () => "resolved",
      (e: unknown) => e,
    );
    await endDestruction(d, out === "resolved", B);
    expect(await within(h.shredded, 1_000)).not.toBe("late");
    expect(removed).toBe(true);
    expect(out).toBe("resolved");
    expect(retrySeams.held()).toEqual([]);
    expect(setAsideNames(id)).toEqual([]);
    expect(unhandled).toEqual([]);
  });

  it("N-2 (S5L-1d, i): written into at the first rmdir, then the folder swapped for a link to another folder before shredPath's second walk reads its names: that folder is intact, the link is left, and shredPath rejects with NotTheCheckedFile", async () => {
    for (const carryOn of [false, true]) {
      const x = target(`n2i-${carryOn}`);
      const f = join(tmpd, `worker-${randomUUID()}`);
      mkdirSync(f);
      writeFileSync(join(f, "a.txt"), MARK);
      let rmdirs = 0;
      hooks.rmdir = (q) => {
        if (q === f && ++rmdirs === 1) writeFileSync(join(f, "late.txt"), MARK);
      };
      let swapped = false;
      hooks.afterRemoval = (q) => {
        if (q !== f || rmdirs !== 1 || swapped) return;
        swapped = true;
        swapFor(f, x, "link");
      };
      const out = await shredPath(f, undefined, { carryOn }).then(
        () => "resolved",
        (e: unknown) => e,
      );
      hooks.rmdir = undefined;
      hooks.afterRemoval = undefined;
      expect(swapped).toBe(true);
      expect(out).toBeInstanceOf(NotTheCheckedFile);
      expect(intact(x)).toBe(true);
      expect(isLink(f)).toBe(true);
    }
  });

  it("N-2 (S5L-1d, ii): written into at the first rmdir with entries that bear another folder's names, then the folder swapped for a link to that folder right AFTER shredPath's second walk has read its names, before its first child: that folder is intact, the link is left, and shredPath rejects with NotTheCheckedFile", async () => {
    for (const carryOn of [false, true]) {
      const x = target(`n2ii-${carryOn}`);
      const f = join(tmpd, `worker-${randomUUID()}`);
      mkdirSync(f);
      writeFileSync(join(f, "a.txt"), MARK);
      let rmdirs = 0;
      hooks.rmdir = (q) => {
        if (q !== f || ++rmdirs !== 1) return;
        mkdirSync(join(f, "keepdir"));
        writeFileSync(join(f, "keep.txt"), MARK);
        writeFileSync(join(f, "keepdir", "k.txt"), MARK);
      };
      let reads = 0;
      hooks.readdir = (q) => void (q === f && reads++);
      // The first `lstat` of the folder or of a child of it after the second walk's readdir has begun (that readdir has
      // then read the names): the walk's check of the folder before its first child, or that child's own `lstat`.
      let swapped = false;
      hooks.lstat = (q) => {
        if (swapped || reads !== 2 || (q !== f && dirname(q) !== f)) return;
        swapped = true;
        swapFor(f, x, "link");
      };
      const out = await shredPath(f, undefined, { carryOn }).then(
        () => "resolved",
        (e: unknown) => e,
      );
      hooks.rmdir = undefined;
      hooks.readdir = undefined;
      hooks.lstat = undefined;
      expect(swapped).toBe(true);
      expect(intact(x)).toBe(true);
      expect(out).toBeInstanceOf(NotTheCheckedFile);
      expect(isLink(f)).toBe(true);
    }
  });
});

describe("FR-828 Part 0 (M-3): the conditions of the try's quiet end and of shredPath's last removal", () => {
  it("S5L-7a: a SET-ASIDE folder taken by a lock right before the first try's last removal (its rmdir then answers ENOENT): the try resolves, and the held descriptor reads zeros after the settle", async () => {
    lockOverwriteSeams.log = () => {};
    const p = await encryptedProject();
    const lockStop = kit.repo.lockStopOf(p.id);
    const { id, place, input } = await workFolder(["a.txt"]);
    const fd = readFd(join(place, "a.txt"));
    const h = job(p.id, place, input, { leaveAtCut: true });
    const d = destruction(p.id, id, endsFor(lockStop));
    let locking: Promise<void> | undefined;
    hooks.rmdir = (q) => {
      if (dirname(q) !== tmpd || !basename(q).startsWith(`worker-${id}-`) || locking) return;
      locking = kit.repo.lockProject(p.id);
    };
    const out = await endJobsOn(d, B).then(
      () => "resolved",
      (e: unknown) => e,
    );
    await locking;
    await endDestruction(d, out === "resolved", B);
    expect(await within(h.shredded, 1_000)).not.toBe("late");
    expect(await overwritesSettled(p.id, Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(locking).toBeDefined();
    expect(out).toBe("resolved");
    expect(zeros(fd)).toBe(true);
    expect(retrySeams.held()).toEqual([]);
    expect(setAsideNames(id)).toEqual([]);
    expect(unhandled).toEqual([]);
  });

  it("S5L-7c: a folder IN PLACE swapped by another program for another folder while the first try (with an earlier failure) waits at its folder check; the lock finds another identity and takes nothing: the try does not end quietly (it rejects), and the other folder is untouched", async () => {
    lockOverwriteSeams.log = () => {};
    const holds: string[] = [];
    lockOverwriteSeams.onHold = (q) => void holds.push(q);
    const p = await encryptedProject();
    const lockStop = kit.repo.lockStopOf(p.id);
    refuseFirstOnce();
    const { id, place, input } = await workFolder(["a.txt", "b.txt"]);
    hooks.renameFails = (from) => from === place;
    const h = job(p.id, place, input, { leaveAtCut: true });
    const d = destruction(p.id, id, endsFor(lockStop));
    const hold = holdFolderCheck(id, 3, place);
    const ending = endJobsOn(d, B).then(
      () => "resolved",
      (e: unknown) => e,
    );
    await hold.reached();
    const x = target("7c");
    swapFor(place, x, "folder");
    await kit.repo.lockProject(p.id);
    hold.release();
    const out = await ending;
    await endDestruction(d, false, B);
    expect(await within(h.shredded, 1_000)).not.toBe("late");
    expect(holds).toEqual([]);
    expect(out).toBeInstanceOf(NotTheCheckedFile);
    expect(intact(place)).toBe(true);
    expect(retrySeams.held()).toEqual([]);
    expect(unhandled).toEqual([]);
  });

  it("S5L-7d: a folder IN PLACE taken by a lock (with an earlier failure), then another program puts ANOTHER folder at the place before the try's next check: the folder walked is gone, so the try ends quietly; the other folder is untouched", async () => {
    lockOverwriteSeams.log = () => {};
    const p = await encryptedProject();
    const lockStop = kit.repo.lockStopOf(p.id);
    refuseFirstOnce();
    const { id, place, input } = await workFolder(["a.txt", "b.txt"]);
    hooks.renameFails = (from) => from === place;
    const h = job(p.id, place, input, { leaveAtCut: true });
    const d = destruction(p.id, id, endsFor(lockStop));
    const hold = holdFolderCheck(id, 3, place);
    const ending = endJobsOn(d, B).then(
      () => "resolved",
      (e: unknown) => e,
    );
    await hold.reached();
    await kit.repo.lockProject(p.id);
    expect(isEmptyFile(place)).toBe(true);
    // The lock's empty file is there; another program replaces it with a folder of its own.
    const x = target("7d");
    rmSync(place, { force: true });
    renameSync(x, place);
    hold.release();
    const out = await ending;
    await endDestruction(d, out === "resolved", B);
    expect(await within(h.shredded, 1_000)).not.toBe("late");
    expect(await overwritesSettled(p.id, Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(out).toBe("resolved");
    expect(intact(place)).toBe(true);
    expect(retrySeams.held()).toEqual([]);
    expect(unhandled).toEqual([]);
  });

  it("stillAt: an lstat error other than a missing name (EIO) when the try asks whether its folder in place is still there, after a lock took it: the folder is not known to be gone, so the try rejects (the failure goes to the owner) instead of ending quietly", async () => {
    lockOverwriteSeams.log = () => {};
    const p = await encryptedProject();
    const lockStop = kit.repo.lockStopOf(p.id);
    refuseFirstOnce();
    const { id, place, input } = await workFolder(["a.txt", "b.txt"]);
    hooks.renameFails = (from) => from === place;
    const fds = ["a.txt", "b.txt"].map((f) => readFd(join(place, f)));
    const h = job(p.id, place, input, { leaveAtCut: true });
    const d = destruction(p.id, id, endsFor(lockStop));
    const hold = holdFolderCheck(id, 3, place);
    const ending = endJobsOn(d, B).then(
      () => "resolved",
      (e: unknown) => e,
    );
    await hold.reached();
    await kit.repo.lockProject(p.id);
    expect(isEmptyFile(place)).toBe(true);
    // Only the `lstatSync` that destroy-jobs.ts's `stillAt` makes of the place, once.
    let failedAt = 0;
    hooks.lstatSync = (q) => {
      if (failedAt > 0 || q !== place || !(new Error().stack ?? "").includes("stillAt")) return;
      failedAt++;
      throw Object.assign(new Error("EIO: i/o error, lstat"), { code: "EIO" });
    };
    hold.release();
    const out = await ending;
    hooks.lstatSync = undefined;
    await endDestruction(d, out === "resolved", B);
    expect(await within(h.shredded, 1_000)).not.toBe("late");
    expect(await overwritesSettled(p.id, Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(failedAt).toBe(1);
    expect(out).toBeInstanceOf(NotTheCheckedFile);
    // The owner ended at once (the project is locked): the place is the empty file again, its name held.
    expect(retrySeams.held()).toEqual([]);
    expect(isEmptyFile(place)).toBe(true);
    expect(heldTemp.has(basename(place))).toBe(true);
    expect(fds.map(zeros)).toEqual([true, true]);
    expect(unhandled).toEqual([]);
  });
});
