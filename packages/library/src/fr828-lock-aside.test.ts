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
import { closeSync, existsSync, fstatSync, lstatSync, openSync, readFileSync, readSync, readdirSync } from "node:fs";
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
    // A: the project's lock stop is already aborted when A's folder is dealt with: the lock's end holds its file (zeroed
    // at its bound, 5 s here: only the close's drain starts it earlier) and is the first to call the library's watch.
    refuseFirstOnce();
    const a = await workFolder(["a.txt"]);
    job(p.id, a.place, a.input, { leaveAtCut: true });
    const dA = destruction(p.id, a.id, endsFor(AbortSignal.abort(), watch, 5_000));
    await endJobsOn(dA, B).catch(() => {});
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
