/**
 * FR-814: the file lock on a file system whose clock is not this computer's (a network home folder, a folder shared
 * into a virtual machine). A lock that this computer's clock calls stale is taken over only when the file system's own
 * clock does not contradict it: the lock's file time against a file the waiter has just made beside it (the probe),
 * both stamped by one clock. Where that cannot be measured, this computer's clock alone decides, as before.
 *
 * The file system's clock is the real one here (one local disk); the COMPUTER's clock is moved (`Date.now` only, running
 * on at the real pace). Files are dated by the real clock. The guarded file is there and an hour old in most tests: a
 * lock and a probe made in one tick of the file system's clock are told apart by it (see the equal-times tests).
 * The probe's making, reading and removal are watched and made to fail through `node:fs/promises`, mocked with the
 * real functions as defaults.
 */
import { mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:fs/promises", async (orig) => {
  const actual = await orig<typeof import("node:fs/promises")>();
  return { ...actual, open: vi.fn(actual.open), lstat: vi.fn(actual.lstat), stat: vi.fn(actual.stat), unlink: vi.fn(actual.unlink) };
});
import * as fsp from "node:fs/promises";
const real = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");

import { FILE_LOCK_STALE_MS, FileLockBusyError, FileLockUnavailableError, fileLockPath, withFileLock } from "./file-lock.js";

const MIN = 60_000;
/** The real clock (the file system's, on this disk), kept from before any test moves the computer's. */
const realNow = Date.now.bind(Date);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errno = (code: string) => Object.assign(new Error(code), { code });
const isProbe = (p: unknown) => String(p).includes(".probe-");

let dir: string;
let guarded: string;
let lock: string;
/** Every name given to `open`, to `unlink`, and the probes whose exclusive create succeeded. */
let opened: string[];
let unlinked: string[];
let probesMade: string[];
/** What `open` does for a probe's name instead of the real thing (a failure to plant). */
let probeOpen: ((p: string) => Promise<never>) | undefined;
/** A time to report in place of a file's own, by name and by the call that asked (undefined: the file's own). */
let timeOf: (p: string, which: "lstat" | "stat") => number | undefined;
/** What reading a probe's time does instead of the real thing. */
let probeStat: (() => Promise<never>) | undefined;
/** Something that happens on the disk while a probe's time is being read (another program at work in that instant). */
let whileProbeRead: ((p: string) => Promise<void>) | undefined;
/** What each probe was asked to be made with, what it was on the disk when its time was read, and which were closed. */
let probeAsked: { name: string; flags: unknown; mode: unknown }[];
let probeOnDisk: { name: string; size: number; mode: number }[];
let probesClosed: string[];
/** Every name whose time was asked for, with the call that asked. */
let timesRead: { name: string; which: "lstat" | "stat" }[];

type AnyFn = (...a: unknown[]) => unknown;
const statLike = (which: "lstat" | "stat") =>
  (async (p: unknown, ...rest: unknown[]) => {
    timesRead.push({ name: String(p), which });
    if (which === "lstat" && isProbe(p) && probeStat) return probeStat();
    const st = (await (real[which] as AnyFn)(p, ...rest)) as { mtimeMs: number; size: number; mode: number };
    if (isProbe(p)) {
      probeOnDisk.push({ name: String(p), size: st.size, mode: st.mode & 0o777 });
      await whileProbeRead?.(String(p));
    }
    const t = timeOf(String(p), which);
    if (t !== undefined) st.mtimeMs = t;
    return st;
  }) as unknown;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ao-file-lock-clock-"));
  guarded = join(dir, "settings.json");
  lock = fileLockPath(guarded);
  opened = [];
  unlinked = [];
  probesMade = [];
  probeOpen = undefined;
  probeStat = undefined;
  whileProbeRead = undefined;
  probeAsked = [];
  probeOnDisk = [];
  probesClosed = [];
  timesRead = [];
  timeOf = () => undefined;
  vi.mocked(fsp.open).mockImplementation((async (p: unknown, ...rest: unknown[]) => {
    opened.push(String(p));
    if (isProbe(p)) probeAsked.push({ name: String(p), flags: rest[0], mode: rest[1] });
    if (isProbe(p) && probeOpen) return probeOpen(String(p));
    const fh = (await (real.open as AnyFn)(p, ...rest)) as import("node:fs/promises").FileHandle;
    if (isProbe(p)) {
      probesMade.push(String(p));
      const close = fh.close.bind(fh);
      fh.close = async () => {
        probesClosed.push(String(p));
        await close();
      };
    }
    return fh;
  }) as typeof fsp.open);
  vi.mocked(fsp.lstat).mockImplementation(statLike("lstat") as typeof fsp.lstat);
  vi.mocked(fsp.stat).mockImplementation(statLike("stat") as typeof fsp.stat);
  vi.mocked(fsp.unlink).mockImplementation(((p: unknown) => {
    unlinked.push(String(p));
    return real.unlink(p as string);
  }) as typeof fsp.unlink);
});
/**
 * What holds of every probe in every test: it is asked for beside the lock (or beside a take-over file of it), so it is
 * stamped by the clock that stamped the lock; its name is 16 random hex digits; it is made exclusively and for its owner
 * alone; it is empty; and its handle is closed.
 */
function probesAsPromised() {
  const tail = /^(\.break-x?[0-9a-f]{32})*\.probe-[0-9a-f]{16}$/u;
  for (const a of probeAsked) {
    expect(a.name.startsWith(lock), `a probe beside the lock: ${a.name}`).toBe(true);
    expect(a.name.slice(lock.length)).toMatch(tail);
    expect(a.flags).toBe("wx");
    expect(a.mode).toBe(0o600);
  }
  for (const d of probeOnDisk) expect(d).toEqual({ name: d.name, size: 0, mode: 0o600 });
  expect([...probesClosed].sort()).toEqual([...probesMade].sort());
}
afterEach(async () => {
  try {
    probesAsPromised();
  } finally {
    await restoreAndClear();
  }
});
async function restoreAndClear() {
  vi.restoreAllMocks();
  vi.mocked(fsp.open).mockImplementation(real.open);
  vi.mocked(fsp.lstat).mockImplementation(real.lstat);
  vi.mocked(fsp.stat).mockImplementation(real.stat);
  vi.mocked(fsp.unlink).mockImplementation(real.unlink);
  await rm(dir, { recursive: true, force: true });
}

/** This computer's clock runs `offset` ms from the file system's (the real one), at the real pace. */
const clockOff = (offset: number) => vi.spyOn(Date, "now").mockImplementation(() => realNow() + offset);
/** The guarded file, there for an hour by the file system's clock. */
async function guardedThere(ageMs = 60 * MIN) {
  await writeFile(guarded, "{}\n", { mode: 0o600 });
  const t = new Date(realNow() - ageMs);
  await utimes(guarded, t, t);
}
/** A lock file as another process leaves it, `ageMs` old by the FILE SYSTEM's clock (undefined: made just now). */
async function foreignLock(path: string, ageMs?: number, token = "f".repeat(32)): Promise<string> {
  const content = JSON.stringify({ token, at: new Date(realNow()).toISOString() });
  await writeFile(path, content, { mode: 0o600 });
  if (ageMs !== undefined) {
    const t = new Date(realNow() - ageMs);
    await utimes(path, t, t);
  }
  return content;
}
/** Nothing of the lock is left in the folder: no lock file, no take-over file, no probe. */
const leftovers = async () => (await readdir(dir)).filter((n) => n.includes(".lock"));
const probesLeft = async () => (await readdir(dir)).filter((n) => n.includes(".probe-"));
/** One call that should find the lock taken: the error, whether the step ran. */
async function tryLock(o: { waitMs?: number; retryMs?: number; seenStale?: () => Promise<void> } = {}) {
  let ran = false;
  const err = await withFileLock(guarded, async () => void (ran = true), { waitMs: 300, retryMs: 20, ...o }).then(
    () => undefined,
    (e: unknown) => e,
  );
  return { err, ran };
}
/** Only a lock, a take-over file or a probe this call made was ever removed. */
function onlyOursRemoved() {
  for (const p of unlinked) {
    const ours = p === lock || (!isProbe(p) && p.startsWith(`${lock}.break-`)) || probesMade.includes(p);
    expect(ours, `removed ${p.slice(dir.length + 1)}`).toBe(true);
  }
}

/**
 * The take-over's second look (the lock must still be the same stale lock when the waiter holds the take-over file). A
 * dead lock is seen stale; before the waiter acts it is dated to now (its holder was only stopped, and is back): it
 * is no longer stale at the second look and is not removed.
 */
async function freshAtTheSecondLook() {
  const before = await foreignLock(lock, FILE_LOCK_STALE_MS + 1_000);
  let seen = 0;
  const seenStale = async () => {
    seen++;
    const t = new Date(realNow());
    await utimes(lock, t, t);
  };
  const { err, ran } = await tryLock({ seenStale });
  expect(seen).toBe(1);
  expect(err).toBeInstanceOf(FileLockBusyError);
  expect(ran).toBe(false);
  expect(unlinked).not.toContain(lock);
  expect(await readFile(lock, "utf8")).toBe(before);
  expect(await leftovers()).toEqual(["settings.json.lock"]);
}
/**
 * The dead lock's holder was only stopped: it wakes and releases, and another program takes a new lock, all while the
 * waiter (holding the take-over file) is busy with its second look's probe. The token is read after the probe, so the
 * waiter finds another lock than the one it came for and removes nothing.
 */
async function replacedDuringTheSecondProbe() {
  await foreignLock(lock, FILE_LOCK_STALE_MS + 1_000, "a".repeat(32));
  let n = 0;
  let theirs: string | undefined;
  whileProbeRead = async (p) => {
    if (!p.startsWith(`${lock}.probe-`) || ++n !== 2) return;
    await real.unlink(lock);
    theirs = await foreignLock(lock, undefined, "b".repeat(32));
  };
  const { err, ran } = await tryLock();
  expect(theirs).toBeDefined();
  expect(err).toBeInstanceOf(FileLockBusyError);
  expect(ran).toBe(false);
  expect(unlinked).not.toContain(lock);
  expect(await readFile(lock, "utf8")).toBe(theirs);
  expect(await probesLeft()).toEqual([]);
}

const CLOCKS = [
  ["10 minutes ahead of", 10 * MIN],
  ["10 minutes behind", -10 * MIN],
] as const;

describe.each(CLOCKS)("FR-814: this computer's clock %s the file system's", (_name, offset) => {
  beforeEach(async () => {
    await guardedThere();
    clockOff(offset);
  });

  it("a lock made just now by a live holder is not taken over: busy after the wait, the step never ran, the lock as it was", async () => {
    const before = await foreignLock(lock);
    const { err, ran } = await tryLock();
    expect(err).toBeInstanceOf(FileLockBusyError);
    expect(ran).toBe(false);
    expect(await readFile(lock, "utf8")).toBe(before);
    expect(probesMade.length).toBeGreaterThan(0);
    expect(await probesLeft()).toEqual([]);
    onlyOursRemoved();
  });

  it("six holders never overlap: each waits until the one before has released", async () => {
    let active = 0;
    let most = 0;
    const step = async () => {
      active++;
      most = Math.max(most, active);
      await sleep(30);
      active--;
    };
    await Promise.all(Array.from({ length: 6 }, () => withFileLock(guarded, step, { retryMs: 5 })));
    expect(most).toBe(1);
    expect(await leftovers()).toEqual([]);
    onlyOursRemoved();
  });

  it("one look reads the lock's time once: the age it judges is the one it read with the lock's identity", async () => {
    await foreignLock(lock);
    const { err, ran } = await tryLock({ waitMs: 0 });
    expect(err).toBeInstanceOf(FileLockBusyError);
    expect(ran).toBe(false);
    expect(probesMade).toHaveLength(1);
    expect(timesRead.filter((r) => r.name === lock)).toEqual([{ name: lock, which: "lstat" }]);
  });

  it("a dead lock dated to now between the waiter's two looks is not removed", freshAtTheSecondLook);

  it("a lock replaced by a live holder's while the second look's probe is made is not removed", replacedDuringTheSecondProbe);

  it("case (a): a lock 10 s old by the file system (its holder may have died a moment ago) is waited for, as under a right clock", async () => {
    const before = await foreignLock(lock, 10_000);
    const { err, ran } = await tryLock();
    expect(err).toBeInstanceOf(FileLockBusyError);
    expect(ran).toBe(false);
    expect(await readFile(lock, "utf8")).toBe(before);
    expect(await probesLeft()).toEqual([]);
  });

  it("a lock 31 s old by the file system was left by a process that died: taken over, the step runs", async () => {
    await foreignLock(lock, FILE_LOCK_STALE_MS + 1_000);
    const { err, ran } = await tryLock();
    expect(err).toBeUndefined();
    expect(ran).toBe(true);
    expect(await leftovers()).toEqual([]);
    onlyOursRemoved();
  });

  it("R306 c: a lock dated 31 s AHEAD of the file system's clock is taken over too", async () => {
    await foreignLock(lock, -(FILE_LOCK_STALE_MS + 1_000));
    const { err, ran } = await tryLock();
    expect(err).toBeUndefined();
    expect(ran).toBe(true);
    expect(await leftovers()).toEqual([]);
  });

  it.each([
    ["is refused (EACCES)", "EACCES"],
    ["finds its name taken (EEXIST)", "EEXIST"],
    ["fails otherwise (EIO)", "EIO"],
  ])("a probe that cannot be made, %s: this computer's clock decides as before, and the error is never the lock's own", async (_n, code) => {
    await foreignLock(lock);
    probeOpen = () => Promise.reject(errno(code));
    const { err, ran } = await tryLock();
    expect(err).not.toBeInstanceOf(FileLockUnavailableError);
    expect(err).toBeUndefined();
    expect(ran).toBe(true);
    expect(opened.some(isProbe)).toBe(true);
    expect(await leftovers()).toEqual([]);
    onlyOursRemoved();
  });

  it("a probe whose time cannot be read: the clock decides as before, and the probe is removed", async () => {
    await foreignLock(lock);
    probeStat = () => Promise.reject(errno("EIO"));
    const { err, ran } = await tryLock();
    expect(err).toBeUndefined();
    expect(ran).toBe(true);
    expect(probesMade.length).toBeGreaterThan(0);
    expect(await leftovers()).toEqual([]);
    onlyOursRemoved();
  });

  it("a probe whose time is not a number: the clock decides as before, and the probe is removed", async () => {
    await foreignLock(lock);
    timeOf = (p) => (isProbe(p) ? Number.NaN : undefined);
    const { err, ran } = await tryLock();
    expect(err).toBeUndefined();
    expect(ran).toBe(true);
    expect(probesMade.length).toBeGreaterThan(0);
    expect(await leftovers()).toEqual([]);
  });

  it("a name that is not this call's is never removed: a file already at the probe's name stays, content and all", async () => {
    await foreignLock(lock);
    const planted: string[] = [];
    probeOpen = async (p) => {
      await real.writeFile(p, "someone else's", { mode: 0o600 });
      planted.push(p);
      throw errno("EEXIST");
    };
    const { err, ran } = await tryLock();
    expect(err).toBeUndefined();
    expect(ran).toBe(true);
    expect(planted.length).toBeGreaterThan(0);
    for (const p of planted) {
      expect(unlinked).not.toContain(p);
      expect(await readFile(p, "utf8")).toBe("someone else's");
    }
    onlyOursRemoved();
  });

  it("the probe is gone after a call that simply took the lock, and none was made (nothing was in the way)", async () => {
    expect(await withFileLock(guarded, async () => 7)).toBe(7);
    expect(opened.some(isProbe)).toBe(false);
    expect(await leftovers()).toEqual([]);
  });

  it("two waiters that both see the same dead lock do not both take it (twenty rounds, both made to look before either acts)", async () => {
    for (let round = 0; round < 20; round++) {
      await foreignLock(lock, FILE_LOCK_STALE_MS + 1_000);
      let looked = 0;
      let open!: () => void;
      const both = new Promise<void>((r) => (open = r));
      const seenStale = async () => {
        if (++looked === 2) open();
        await Promise.race([both, sleep(200)]);
      };
      let active = 0;
      let most = 0;
      const step = async () => {
        active++;
        most = Math.max(most, active);
        await sleep(15);
        active--;
      };
      await Promise.all([withFileLock(guarded, step, { retryMs: 5, seenStale }), withFileLock(guarded, step, { retryMs: 5, seenStale })]);
      expect(looked, `round ${round}`).toBeGreaterThanOrEqual(2);
      expect(most, `round ${round}`).toBe(1);
      expect(await leftovers()).toEqual([]);
    }
    onlyOursRemoved();
  });

  it("a take-over left half done by a process that died (its take-over file is old too) is itself taken over", async () => {
    const token = "a".repeat(32);
    await foreignLock(lock, FILE_LOCK_STALE_MS + 1_000, token);
    await foreignLock(`${lock}.break-${token}`, FILE_LOCK_STALE_MS + 1_000);
    const { err, ran } = await tryLock({ waitMs: 500, retryMs: 10 });
    expect(err).toBeUndefined();
    expect(ran).toBe(true);
    expect(await leftovers()).toEqual([]);
    onlyOursRemoved();
  });

  it("a take-over file made just now (another waiter is at work) is not taken over, and the dead lock is left to that waiter", async () => {
    const token = "a".repeat(32);
    const before = await foreignLock(lock, FILE_LOCK_STALE_MS + 1_000, token);
    const takeover = `${lock}.break-${token}`;
    const theirs = await foreignLock(takeover);
    const { err, ran } = await tryLock();
    expect(err).toBeInstanceOf(FileLockBusyError);
    expect(ran).toBe(false);
    expect(await readFile(lock, "utf8")).toBe(before);
    expect(await readFile(takeover, "utf8")).toBe(theirs);
    expect(await probesLeft()).toEqual([]);
    onlyOursRemoved();
  });
});

describe.each(CLOCKS)("FR-814: the lock and the probe carry one time, this computer's clock %s the file system's", (_name, offset) => {
  /** One time for the lock, its take-over files and every probe, as a file system gives that stamps coarsely (or always the same). */
  let one: number;
  beforeEach(() => {
    one = Math.floor(realNow() / 1000) * 1000;
    timeOf = (p) => (p.includes(".lock") ? one : undefined);
    clockOff(offset);
  });

  it("no guarded file yet: not measured, the clock decides as before (taken over)", async () => {
    await foreignLock(lock);
    const { err, ran } = await tryLock();
    expect(err).toBeUndefined();
    expect(ran).toBe(true);
    expect(await leftovers()).toEqual([]);
  });

  it("the guarded file carries that same time too (every file one time): not measured, the clock decides as before (taken over)", async () => {
    await guardedThere();
    timeOf = (p) => (p.includes(".lock") || p === guarded ? one : undefined);
    await foreignLock(lock);
    const { err, ran } = await tryLock();
    expect(err).toBeUndefined();
    expect(ran).toBe(true);
    expect(await leftovers()).toEqual([]);
  });

  it("the guarded file's time is not a number: not measured, the clock decides as before (taken over)", async () => {
    await guardedThere();
    timeOf = (p) => (p.includes(".lock") ? one : p === guarded ? Number.NaN : undefined);
    await foreignLock(lock);
    const { err, ran } = await tryLock();
    expect(err).toBeUndefined();
    expect(ran).toBe(true);
  });

  it("the guarded file carries another time: the file system keeps real times and the lock was made in the probe's own tick: busy, the lock as it was", async () => {
    await guardedThere();
    const before = await foreignLock(lock);
    const { err, ran } = await tryLock();
    expect(err).toBeInstanceOf(FileLockBusyError);
    expect(ran).toBe(false);
    expect(await readFile(lock, "utf8")).toBe(before);
    expect(await probesLeft()).toEqual([]);
    onlyOursRemoved();
  });

  it("the guarded file is a link: the file it points to is asked for its time, not the link", async () => {
    const target = join(dir, "elsewhere.json");
    await real.writeFile(target, "{}\n", { mode: 0o600 });
    const t = new Date(realNow() - 60 * MIN);
    await utimes(target, t, t);
    await real.symlink(target, guarded);
    // The link itself was made in the lock's tick; the settings file behind it an hour ago.
    timeOf = (p, which) => (p.includes(".lock") || (p === guarded && which === "lstat") ? one : undefined);
    const before = await foreignLock(lock);
    const { err, ran } = await tryLock();
    expect(err).toBeInstanceOf(FileLockBusyError);
    expect(ran).toBe(false);
    expect(await readFile(lock, "utf8")).toBe(before);
    expect(timesRead.filter((r) => r.name === guarded && r.which === "lstat")).toEqual([]);
  });

  it("a take-over file is judged against the guarded file too: one made in its probe's own tick is another waiter's at work, left alone", async () => {
    await guardedThere();
    const token = "a".repeat(32);
    const takeover = `${lock}.break-${token}`;
    // The dead lock keeps its own (old) time; the take-over file and every probe carry the one time.
    timeOf = (p) => (p.includes(".lock") && p !== lock ? one : undefined);
    const before = await foreignLock(lock, FILE_LOCK_STALE_MS + 1_000, token);
    const theirs = await foreignLock(takeover);
    const { err, ran } = await tryLock();
    expect(err).toBeInstanceOf(FileLockBusyError);
    expect(ran).toBe(false);
    expect(await readFile(lock, "utf8")).toBe(before);
    expect(await readFile(takeover, "utf8")).toBe(theirs);
    expect(await probesLeft()).toEqual([]);
    onlyOursRemoved();
  });
});

describe("FR-814: where the clocks agree, a probe is made only for a lock the clock calls stale", () => {
  it("a lock 31 s old (its holder died): taken over as before, with one probe for each of the waiter's two looks, both removed", async () => {
    await guardedThere();
    await foreignLock(lock, FILE_LOCK_STALE_MS + 1_000);
    const { err, ran } = await tryLock();
    expect(err).toBeUndefined();
    expect(ran).toBe(true);
    expect(probesMade).toHaveLength(2);
    expect(await leftovers()).toEqual([]);
    onlyOursRemoved();
  });

  it("a dead lock dated to now between the waiter's two looks is not removed", async () => {
    await guardedThere();
    await freshAtTheSecondLook();
  });

  it("a lock replaced by a live holder's while the second look's probe is made is not removed", async () => {
    await guardedThere();
    await replacedDuringTheSecondProbe();
  });

  it("a fresh lock: busy, and no probe is ever made", async () => {
    await guardedThere();
    const before = await foreignLock(lock);
    const { err, ran } = await tryLock();
    expect(err).toBeInstanceOf(FileLockBusyError);
    expect(ran).toBe(false);
    expect(await readFile(lock, "utf8")).toBe(before);
    expect(opened.some(isProbe)).toBe(false);
    expect(opened.length).toBeGreaterThan(3);
  });

  it("six holders in turn: no probe is ever made", async () => {
    await Promise.all(Array.from({ length: 6 }, () => withFileLock(guarded, () => sleep(20), { retryMs: 5 })));
    expect(opened.some(isProbe)).toBe(false);
    expect(await leftovers()).toEqual([]);
  });
});
