/**
 * FR-828 Part 0, stage S5 (design-FR828R882.md C.5, with the judge's F1 and F7; rulings P0-1, P0-4, P0-7, P0-8):
 * what a destruction has set aside of a job's work folder is overwritten with zeros at a lock, not only deleted.
 *
 * Part 1: the owner of a set-aside folder whose overwrite failed (FR-837) ends at the lock with the one call that holds
 * the folder's files, removes the names and zeroes the files at the bound (`holdRemoveAndOwn`).
 *
 * The jobs here are made with `enterJob` and cut by `beginDestruction`, `coverPlan` and `endJobsOn`, called directly, in a
 * real library with an encrypted project, so that the lock is the real `lockProject` (its lock stop's abort runs the
 * listeners inside the call). "Held": a READ descriptor the test opens on a file before the lock. "Reads zeros": its
 * size is above 0 and every byte over that size is 0. After each test the registry of held copies is empty (checked
 * loudly, as in fr828-lock-overwrite.test.ts).
 */
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { getEventListeners } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OPEN_GOV, makeKit, makeProject, type Kit } from "./export/test-kit.js";
import { beginDestruction, coverPlan, endDestruction, endJobsOn, enterJob, retrySeams, setAsideAndHold, type Ends } from "./destroy-jobs.js";
import { shredSeams } from "./fs/shred.js";
import { entryCount, heldCount, lockOverwriteSeams, overwritesSettled } from "./lock-overwrites.js";
import { activeTemp } from "./tmp-registry.js";

// `renameSync` can be refused (a folder left in place), and some calls of `node:fs/promises` can be held or watched:
// every wrapper passes through unless a test sets its hook.
const hooks = vi.hoisted(() => ({
  /** `renameSync` fails with EPERM for a source path this matches. */
  renameFails: undefined as undefined | ((from: string) => boolean),
  /** Awaited before each `lstat` of `node:fs/promises`. */
  lstat: undefined as undefined | ((path: string) => Promise<void> | void),
  /** Awaited after each `open` of `node:fs/promises` has opened its file, before the handle is given back. */
  open: undefined as undefined | ((path: string) => Promise<void> | void),
}));
vi.mock("node:fs", async (orig) => {
  const real = await orig<typeof import("node:fs")>();
  const renameSync = ((from: unknown, to: unknown) => {
    if (hooks.renameFails?.(String(from))) throw Object.assign(new Error("EPERM: operation not permitted, rename"), { code: "EPERM" });
    return real.renameSync(from as string, to as string);
  }) as typeof real.renameSync;
  return { ...real, default: { ...real, renameSync }, renameSync };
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
  const wrapped = { ...real, lstat, open };
  return { ...wrapped, default: wrapped };
});

const MARK = "FR828-S5-plain-words-Zr4Qe8;";
/** The bound the destructions here are given (the lock's bound in the app: 2 000 ms; shorter here to keep tests short). */
const B = 300;

let kit: Kit;
let tmpd: string;
const opened: number[] = [];
const releases: Array<() => void> = [];
const unhandled: unknown[] = [];
const onUnhandled = (e: unknown) => void unhandled.push(e);

beforeEach(async () => {
  kit = await makeKit("ao-fr828-aside-");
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
  shredSeams.failFor = undefined;
  retrySeams.delaysMs = undefined;
  lockOverwriteSeams.onHold = undefined;
  lockOverwriteSeams.beforeFill = undefined;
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
  await kit.close();
  if (leak) throw new Error(leak);
});

// ---------- helpers ----------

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

/** Every regular file under the library's `.tmp` (read synchronously, by name) whose content holds MARK. */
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
  return {
    watchClose: (d: () => Promise<void>) => {
      first ??= d;
    },
    closeDrain: () => (first ? first() : Promise.resolve()),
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
    const p = await makeProject(kit, OPEN_GOV, true, "E");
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
    const p = await makeProject(kit, OPEN_GOV, true, "E");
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
    const p = await makeProject(kit, OPEN_GOV, true, "E");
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
    const dB = destruction(p.id, b.id, endsFor(new AbortController().signal, watch, 5_000));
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
  it("F1's probe: the destruction's first try held at its check of the set-aside folder; when lockProject has returned no name under .tmp reaches the plain words", async () => {
    const p = await makeProject(kit, OPEN_GOV, true, "E");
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
    const p = await makeProject(kit, OPEN_GOV, true, "E");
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
    const p = await makeProject(kit, OPEN_GOV, true, "E");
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
    const p = await makeProject(kit, OPEN_GOV, true, "E");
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
    const p = await makeProject(kit, OPEN_GOV, true, "E");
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

  it("the set-aside name taken by another folder before the lock: the lock touches nothing of it (identity)", async () => {
    const p = await makeProject(kit, OPEN_GOV, true, "E");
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
    expect(readFileSync(join(aside, "theirs.txt"), "utf8")).toBe("someone else's words");
    h.leave();
    await endDestruction(d, true, B);
    expect(await within(h.shredded, 1_000)).not.toBe("late");
    expect(readFileSync(join(aside, "theirs.txt"), "utf8")).toBe("someone else's words");
    expect(entryCount()).toBe(0);
  });
});
