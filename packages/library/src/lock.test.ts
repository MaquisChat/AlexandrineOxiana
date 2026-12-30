/**
 * FR-815 (R817): the library's lock between two computers whose clocks differ. A lock of another device that this
 * computer's clock calls stale (its `heartbeatAt` more than STALE_MS behind) is taken over only when the file system's
 * own clock agrees: the lock file has not been written for more than STALE_MS, measured against a file this opener has
 * just made in the library's folder (the probe). Where that cannot be measured, the clock alone decides, as before.
 *
 * The file system's clock is the real one here (one local disk): a fresh lock file is one just written, an old one is
 * given an old modification time (`utimes`), as a holder that died leaves it. The probe's making and reading are watched
 * and made to fail through `node:fs/promises`, mocked with the real functions as defaults.
 */
import { mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:fs/promises", async (orig) => {
  const actual = await orig<typeof import("node:fs/promises")>();
  return { ...actual, open: vi.fn(actual.open), stat: vi.fn(actual.stat), readFile: vi.fn(actual.readFile), rename: vi.fn(actual.rename), unlink: vi.fn(actual.unlink), realpath: vi.fn(actual.realpath) };
});
import * as fsp from "node:fs/promises";
const real = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");

import type { Deps } from "./deps.js";
import { isTempNameOf } from "./fs/atomic.js";
import { createLibrary, openLibrary, type Library } from "./library.js";
import { KeyRing } from "./crypto/keys.js";
import { LOCK_SURE_MS, LockNotWritableError, STALE_MS, _lockReadRetry, acquireLock, peekLock, readLock, releaseLock, startHeartbeat, withinLockAnswer, type LockInfo } from "./lock.js";
import { openTestRepo } from "./repo/testing.js";

const MIN = 60_000;
let tmp: string;
let root: string;
let now: number;
/** Every path the code under test opened inside the library's folder (not the folder itself, which a write syncs), in order. */
let opened: string[];

const mkDeps = (over: Partial<Deps> = {}): Deps => ({
  clock: () => new Date(now),
  deviceId: "dev-B",
  hostname: "host-B",
  pid: 200,
  isPidAlive: () => true,
  appConfigDir: join(tmp, "config"),
  settleMs: 0,
  setInterval: () => ({}),
  clearInterval: () => {},
  ...over,
});
const lockFile = () => join(root, ".lock");
const holderA = (heartbeatAt: number, over: Partial<LockInfo> = {}): LockInfo => ({
  deviceId: "dev-A",
  hostname: "host-A",
  pid: 100,
  openedAt: new Date(heartbeatAt - 5 * MIN).toISOString(),
  heartbeatAt: new Date(heartbeatAt).toISOString(),
  ...over,
});
/**
 * Writes `l` as the lock, its modification time `ageMs` in the past: by default one second (a live holder's heartbeat;
 * not the very instant of the probe, which R819 2 counts as "cannot be measured", and which a file system here gives two
 * files written one after the other); an old one is a holder that died.
 */
async function plantLock(l: LockInfo, ageMs = 1_000): Promise<string> {
  const raw = JSON.stringify(l);
  await writeFile(lockFile(), raw);
  await setAge(ageMs);
  return raw;
}
async function setAge(ageMs: number): Promise<void> {
  const t = new Date(Date.now() - ageMs);
  await utimes(lockFile(), t, t);
}
/** The files opened in the library's folder other than the lock's own temporary file: the probes. */
const probesMade = () => opened.filter((p) => !isTempNameOf(basename(p), ".lock"));

/**
 * FR-1219 (4): a watch on the lock's register of removals (`removals` in lock.ts, a `Map` private to its module, keyed by
 * a JSON array that ends in the folder's real path), kept from here through `Map.prototype` and only for keys that name
 * this test's temporary folder. It notes each entry made and which entries are there now, and it counts the looks. Its
 * purpose: a fault that leaves an ended removal registered makes a take look again and again without ever giving the
 * thread back, so that no time limit of the test run can fire; past `LOOKS_LIMIT` looks in one test the look throws
 * instead, the take rejects and the test fails by name. (A true wait looks a handful of times.)
 */
const mapSet = Map.prototype.set;
const mapDelete = Map.prototype.delete;
const mapHas = Map.prototype.has;
const LOOKS_LIMIT = 1_000;
const register = { entered: [] as string[], there: new Set<string>(), looks: 0, onEntered: undefined as (() => void) | undefined };
const isRemovalKey = (k: unknown): k is string => typeof k === "string" && k.startsWith('["') && k.includes(basename(tmp));
function watchRegister(): void {
  Object.assign(register, { entered: [], there: new Set<string>(), looks: 0, onEntered: undefined });
  Map.prototype.set = function (this: Map<unknown, unknown>, k: unknown, v: unknown) {
    if (isRemovalKey(k)) {
      register.entered.push(k);
      register.there.add(k);
      register.onEntered?.();
    }
    return mapSet.call(this, k, v);
  };
  Map.prototype.delete = function (this: Map<unknown, unknown>, k: unknown) {
    if (isRemovalKey(k)) register.there.delete(k);
    return mapDelete.call(this, k);
  };
  Map.prototype.has = function (this: Map<unknown, unknown>, k: unknown) {
    if (isRemovalKey(k) && ++register.looks > LOOKS_LIMIT) throw new Error("an ended removal is still registered: the take would never answer");
    return mapHas.call(this, k);
  };
}
function unwatchRegister(): void {
  Map.prototype.set = mapSet;
  Map.prototype.delete = mapDelete;
  Map.prototype.has = mapHas;
}
const probeLeftovers = async () => (await readdir(root)).filter((n) => n !== ".lock" && n !== "library.json");

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-lock-"));
  root = join(tmp, "Lib");
  await fsp.mkdir(root);
  now = Date.now();
  opened = [];
  watchRegister();
  vi.mocked(fsp.open).mockImplementation(((p: Parameters<typeof real.open>[0], ...rest: unknown[]) => {
    if (String(p).startsWith(`${root}/`)) opened.push(String(p));
    return (real.open as (...a: unknown[]) => ReturnType<typeof real.open>)(p, ...rest);
  }) as typeof real.open);
  vi.mocked(fsp.stat).mockImplementation(real.stat as typeof fsp.stat);
});
afterEach(async () => {
  unwatchRegister();
  vi.mocked(fsp.open).mockImplementation(real.open);
  vi.mocked(fsp.stat).mockImplementation(real.stat as typeof fsp.stat);
  vi.mocked(fsp.readFile).mockImplementation(real.readFile);
  vi.mocked(fsp.rename).mockImplementation(real.rename);
  vi.mocked(fsp.unlink).mockImplementation(real.unlink);
  vi.mocked(fsp.realpath).mockImplementation(real.realpath as typeof fsp.realpath);
  await rm(tmp, { recursive: true, force: true });
});

describe("FR-815 (R817): a lock of another device is stale by time only when the file system's clock agrees", () => {
  it("a LIVE holder whose clock is 10 minutes behind: refused, the lock byte for byte as it was, no probe left", async () => {
    const raw = await plantLock(holderA(now - 10 * MIN));
    const got = await acquireLock(root, mkDeps());
    expect(got).toEqual({ acquired: false, holder: holderA(now - 10 * MIN) });
    expect(await readFile(lockFile(), "utf8")).toBe(raw);
    // The probe was made, named as the engine's temporary files of the root are (swept at a writable open), and is gone.
    expect(probesMade()).toHaveLength(1);
    expect(isTempNameOf(basename(probesMade()[0]!), "library.json")).toBe(true);
    expect(await probeLeftovers()).toEqual([]);
  });

  it("a holder on another computer that died (its heartbeat AND its file old): taken over, as before", async () => {
    await plantLock(holderA(now - 10 * MIN), 10 * MIN);
    expect(await acquireLock(root, mkDeps())).toEqual({ acquired: true });
    expect(JSON.parse(await readFile(lockFile(), "utf8")).deviceId).toBe("dev-B");
    expect(probesMade()).toHaveLength(1);
    expect(await probeLeftovers()).toEqual([]);
  });

  it("a lock the clock calls live is refused without a probe, whatever its file's age (the probe only makes it more careful)", async () => {
    const raw = await plantLock(holderA(now - 1 * MIN), 10 * MIN);
    expect(await acquireLock(root, mkDeps())).toEqual({ acquired: false, holder: holderA(now - 1 * MIN) });
    expect(await readFile(lockFile(), "utf8")).toBe(raw);
    expect(opened).toEqual([]);
  });

  it("the file's age is measured against the probe: a lock file written STALE_MS - 5 s before it is still live", async () => {
    await plantLock(holderA(now - 10 * MIN), STALE_MS - 5_000);
    expect((await acquireLock(root, mkDeps())).acquired).toBe(false);
    await plantLock(holderA(now - 10 * MIN), STALE_MS + 5_000);
    expect((await acquireLock(root, mkDeps())).acquired).toBe(true);
    expect(await probeLeftovers()).toEqual([]);
  });

  describe("where the file's age cannot be measured, the clock alone decides (taken over), and no probe stays", () => {
    const fresh = () => plantLock(holderA(now - 10 * MIN));

    it("reading the probe throws (between its making and its reading)", async () => {
      await fresh();
      vi.mocked(fsp.stat).mockImplementation((async (p: Parameters<typeof real.stat>[0]) => {
        if (String(p) !== lockFile() && String(p).startsWith(root)) throw Object.assign(new Error("EIO"), { code: "EIO" });
        return real.stat(p);
      }) as typeof fsp.stat);
      expect(await acquireLock(root, mkDeps())).toEqual({ acquired: true });
      expect(probesMade()).toHaveLength(1);
      expect(await probeLeftovers()).toEqual([]);
    });

    it("reading the lock file's time throws", async () => {
      await fresh();
      vi.mocked(fsp.stat).mockImplementation((async (p: Parameters<typeof real.stat>[0]) => {
        if (String(p) === lockFile()) throw Object.assign(new Error("EIO"), { code: "EIO" });
        return real.stat(p);
      }) as typeof fsp.stat);
      expect(await acquireLock(root, mkDeps())).toEqual({ acquired: true });
      expect(await probeLeftovers()).toEqual([]);
    });

    it("a time that is not a number", async () => {
      for (const which of ["probe", "lock"] as const) {
        await fresh();
        vi.mocked(fsp.stat).mockImplementation((async (p: Parameters<typeof real.stat>[0]) => {
          const s = await real.stat(p);
          const isLock = String(p) === lockFile();
          return (which === "lock") === isLock ? Object.assign(s, { mtimeMs: Number.NaN }) : s;
        }) as typeof fsp.stat);
        expect(await acquireLock(root, mkDeps()), which).toEqual({ acquired: true });
        expect(await probeLeftovers(), which).toEqual([]);
      }
    });

    it("the probe cannot be made (an error other than a refused write)", async () => {
      await fresh();
      vi.mocked(fsp.open).mockImplementation((async (p: Parameters<typeof real.open>[0], ...rest: unknown[]) => {
        if (String(p).startsWith(root) && !isTempNameOf(basename(String(p)), ".lock")) throw Object.assign(new Error("EIO"), { code: "EIO" });
        return (real.open as (...a: unknown[]) => ReturnType<typeof real.open>)(p, ...rest);
      }) as typeof real.open);
      expect(await acquireLock(root, mkDeps())).toEqual({ acquired: true });
      expect(await probeLeftovers()).toEqual([]);
    });
  });

  it("a probe refused as not writable: LockNotWritableError, as for a lock that cannot be written; the lock untouched", async () => {
    for (const code of ["EACCES", "EROFS", "EPERM"]) {
      const raw = await plantLock(holderA(now - 10 * MIN));
      vi.mocked(fsp.open).mockImplementation((async (p: Parameters<typeof real.open>[0], ...rest: unknown[]) => {
        // Only the probe is refused: the lock's own write would succeed, so the refusal comes from the probe.
        if (String(p).startsWith(`${root}/`) && !isTempNameOf(basename(String(p)), ".lock")) throw Object.assign(new Error(code), { code });
        return (real.open as (...a: unknown[]) => ReturnType<typeof real.open>)(p, ...rest);
      }) as typeof real.open);
      await expect(acquireLock(root, mkDeps()), code).rejects.toBeInstanceOf(LockNotWritableError);
      expect(await readFile(lockFile(), "utf8")).toBe(raw);
      expect(await probeLeftovers()).toEqual([]);
    }
  });

  it("the same host with a dead process: taken over at once, and no probe is made", async () => {
    await plantLock(holderA(now, { hostname: "host-B" }));
    expect(await acquireLock(root, mkDeps({ isPidAlive: (pid) => pid !== 100 }))).toEqual({ acquired: true });
    expect(probesMade()).toEqual([]);
  });

  it("no lock and our own lock: no probe is made", async () => {
    expect(await acquireLock(root, mkDeps())).toEqual({ acquired: true });
    expect(await acquireLock(root, mkDeps())).toEqual({ acquired: true });
    expect(probesMade()).toEqual([]);
  });

  it("peekLock stays a pure read with the clock's rule: it makes no probe and calls the skewed live lock not held", async () => {
    await plantLock(holderA(now - 10 * MIN));
    expect(await peekLock(root, mkDeps())).toBeNull();
    expect(opened).toEqual([]);
    // …and acquireLock, which every writer goes through, refuses it.
    expect((await acquireLock(root, mkDeps())).acquired).toBe(false);
  });

  it("openLibrary of a library whose live holder's clock is 10 minutes behind: read-only, locked by that device", async () => {
    const a = await createLibrary(root.replace(/Lib$/u, "Lib2"), "Two", mkDeps({ deviceId: "dev-A", hostname: "host-A", pid: 100 }));
    root = a.root;
    await setAge(1_000); // A's last heartbeat, a second ago
    // A's clock is 10 minutes behind B's: its fresh heartbeat reads as 10 minutes old here.
    now += 10 * MIN;
    const b = await openLibrary(root, mkDeps());
    expect(b.mode).toBe("read-only");
    expect(b.readOnlyReason).toBe("locked-by-other-device");
    expect(b.lockedBy).toBe("host-A");
    expect(JSON.parse(await readFile(lockFile(), "utf8")).deviceId).toBe("dev-A");
    await b.close();
    await a.close();
  });
});

describe("R819: the times that are not one clock's, and the holder named", () => {
  /**
   * The probe's, the lock file's and `library.json`'s modification times as the file system reports them (`library.json`
   * by default as the probe's: a file system giving every file one time). A file that is not there stays not there.
   */
  const stampTimes = (probe: number, lock: number, meta: number = probe) =>
    vi.mocked(fsp.stat).mockImplementation((async (p: Parameters<typeof real.stat>[0]) => {
      const s = await real.stat(p);
      const at = String(p) === lockFile() ? lock : String(p) === join(root, "library.json") ? meta : probe;
      return Object.assign(s, { mtimeMs: at });
    }) as typeof fsp.stat);
  const plantMeta = () => writeFile(join(root, "library.json"), "{}");
  const T = Date.parse("2026-12-02T10:00:00.000Z");

  it("I-1: a lock file stamped 2 h AFTER the probe (heartbeat 3 h old): not one clock, so the clock alone decides: taken over, as at the base", async () => {
    await plantLock(holderA(now - 3 * 60 * MIN));
    const t = new Date(Date.now() + 2 * 60 * MIN);
    await utimes(lockFile(), t, t);
    expect(await acquireLock(root, mkDeps())).toEqual({ acquired: true });
    expect(await probeLeftovers()).toEqual([]);
  });

  it("I-1: the 2 s line: a lock file stamped up to 2 s after the probe is written just now (refused); 2001 ms after is not one clock (taken over)", async () => {
    const raw = await plantLock(holderA(now - 10 * MIN));
    stampTimes(T, T + 2_000);
    expect(await acquireLock(root, mkDeps())).toEqual({ acquired: false, holder: holderA(now - 10 * MIN) });
    expect(await readFile(lockFile(), "utf8")).toBe(raw);
    stampTimes(T, T + 2_001);
    expect(await acquireLock(root, mkDeps())).toEqual({ acquired: true });
    expect(await probeLeftovers()).toEqual([]);
  });

  it("Minor 1: equal times (a file system giving every file one time) cannot measure: taken over; a difference of 1 ms is written just now: refused", async () => {
    await plantMeta(); // R821: library.json is there and, as every file, carries the one time
    for (const same of [0, T]) {
      await plantLock(holderA(now - 10 * MIN));
      stampTimes(same, same);
      expect(await acquireLock(root, mkDeps()), String(same)).toEqual({ acquired: true });
    }
    for (const [probe, lock] of [[T + 1, T], [T, T + 1]] as const) {
      await plantLock(holderA(now - 10 * MIN));
      stampTimes(probe, lock);
      expect(await acquireLock(root, mkDeps()), `${probe - lock}`).toEqual({ acquired: false, holder: holderA(now - 10 * MIN) });
    }
    expect(await probeLeftovers()).toEqual([]);
  });

  it("R821: a file system with 1 s times, a LIVE holder (clock behind) whose heartbeat fell in the probe's second, library.json older: refused, the lock as it was", async () => {
    await plantMeta();
    const raw = await plantLock(holderA(now - 10 * MIN));
    stampTimes(T, T, T - 37_000);
    expect(await acquireLock(root, mkDeps())).toEqual({ acquired: false, holder: holderA(now - 10 * MIN) });
    expect(await readFile(lockFile(), "utf8")).toBe(raw);
    expect(await probeLeftovers()).toEqual([]);
  });

  it("R821: an exact zero with library.json's time not to be had (absent, not a number, a read that fails): cannot be measured, taken over", async () => {
    for (const how of ["absent", "NaN", "error"] as const) {
      await rm(join(root, "library.json"), { force: true });
      if (how !== "absent") await plantMeta();
      await plantLock(holderA(now - 10 * MIN));
      stampTimes(T, T, Number.NaN);
      if (how === "error") {
        vi.mocked(fsp.stat).mockImplementation((async (p: Parameters<typeof real.stat>[0]) => {
          if (String(p) === join(root, "library.json")) throw Object.assign(new Error("EIO"), { code: "EIO" });
          return Object.assign(await real.stat(p), { mtimeMs: T });
        }) as typeof fsp.stat);
      }
      expect(await acquireLock(root, mkDeps()), how).toEqual({ acquired: true });
      expect(await probeLeftovers(), how).toEqual([]);
    }
  });

  /** Runs `act` just before the probe is made (after acquireLock's first read of the lock). */
  const beforeProbe = (act: () => Promise<void>) =>
    vi.mocked(fsp.open).mockImplementation((async (p: Parameters<typeof real.open>[0], ...rest: unknown[]) => {
      if (String(p).startsWith(`${root}/`) && !isTempNameOf(basename(String(p)), ".lock")) {
        opened.push(String(p));
        await act();
      }
      return (real.open as (...a: unknown[]) => ReturnType<typeof real.open>)(p, ...rest);
    }) as typeof real.open);

  it("Minor 2: the lock replaced by a third program's between the first read and the probe: the refusal names the third program's holder", async () => {
    await plantLock(holderA(now - 10 * MIN));
    const c = holderA(now - 10 * MIN, { deviceId: "dev-C", hostname: "host-C", pid: 300 });
    beforeProbe(async () => {
      await real.writeFile(lockFile(), JSON.stringify(c));
      await setAge(1_000);
    });
    expect(await acquireLock(root, mkDeps())).toEqual({ acquired: false, holder: c });
    expect(JSON.parse(await readFile(lockFile(), "utf8"))).toEqual(c);
    expect(await probeLeftovers()).toEqual([]);
  });

  it("Minor 2: refused by the file system's time, then the lock is gone or half there: round the loop again; gone is taken, half there and just written is left (FR-1068)", async () => {
    for (const after of ["gone", "corrupt"] as const) {
      await plantLock(holderA(now - 10 * MIN));
      let once = true;
      vi.mocked(fsp.stat).mockImplementation((async (p: Parameters<typeof real.stat>[0]) => {
        const s = await real.stat(p);
        if (String(p) === lockFile() && once) {
          once = false;
          if (after === "gone") await real.unlink(lockFile());
          else await real.writeFile(lockFile(), "garbage{");
        }
        return s;
      }) as typeof fsp.stat);
      expect(await acquireLock(root, mkDeps()), after).toEqual({ acquired: after === "gone" });
      if (after === "gone") expect(JSON.parse(await readFile(lockFile(), "utf8")).deviceId).toBe("dev-B");
      else expect(await readFile(lockFile(), "utf8")).toBe("garbage{");
    }
    expect(await probeLeftovers()).toEqual([]);
  });
});

describe("FR-815 (R817): a probe left behind by an opener that died", () => {
  let lib: Library | undefined;
  afterEach(async () => {
    await lib?.close();
    lib = undefined;
  });

  it("the library still opens, and the writable open's sweep removes it", async () => {
    // The probe's own name, as made by a real take-over.
    await plantLock(holderA(now - 10 * MIN));
    await acquireLock(root, mkDeps());
    const probe = basename(probesMade()[0]!);
    await rm(join(tmp, "Lib"), { recursive: true });
    const deps = mkDeps({ deviceId: "dev-A", hostname: "host-A", pid: 100 });
    lib = await createLibrary(root, "Lib", deps);
    await lib.close();
    await writeFile(join(root, probe), "");
    lib = await openLibrary(root, deps);
    expect(lib.mode).toBe("read-write");
    expect(await readdir(root)).toContain(probe);
    const ring = new KeyRing();
    await openTestRepo(lib, ring, { clock: () => new Date(now), tz: "UTC", actor: "tester", scryptN: 2 ** 10 });
    expect(await readdir(root)).not.toContain(probe);
    ring.clear();
  });
});

/**
 * FR-1068 (fault 24): a lock file of which a sync program has only half delivered the content. The engine writes its own
 * lock to a temporary file and renames it, so half content comes from outside: another computer may hold the library.
 */
describe("FR-1068: a lock file that is half there", () => {
  const HALF = JSON.stringify(holderA(0)).slice(0, 40);
  const plantHalf = async (ageMs: number) => {
    await writeFile(lockFile(), HALF);
    await setAge(ageMs);
  };
  const lockText = () => real.readFile(lockFile(), "utf8");
  /** Runs `after` when the code under test has put a new lock in its place, the first time only. */
  const oncePlaced = (after: () => Promise<void>) => {
    let once = true;
    vi.mocked(fsp.rename).mockImplementation(async (from, to) => {
      await real.rename(from, to);
      if (String(to) === lockFile() && once) {
        once = false;
        await after();
      }
    });
  };

  it("one second old: not taken, no holder named, its bytes and its time as they were, no probe left", async () => {
    await plantHalf(1_000);
    const before = (await real.stat(lockFile())).mtimeMs;
    expect(await acquireLock(root, mkDeps())).toEqual({ acquired: false });
    expect([await lockText(), (await real.stat(lockFile())).mtimeMs]).toEqual([HALF, before]);
    expect(await probeLeftovers()).toEqual([]);
  });

  it("three minutes old: taken over, as before", async () => {
    await plantHalf(3 * MIN);
    expect(await acquireLock(root, mkDeps())).toEqual({ acquired: true });
    expect(JSON.parse(await lockText()).deviceId).toBe("dev-B");
    expect(await probeLeftovers()).toEqual([]);
  });

  it("whole after the one settling time it is waited for: its holder is named; a stale one is judged by the usual rules", async () => {
    for (const [holder, ageMs, taken] of [[holderA(now), 1_000, false], [holderA(now - 10 * MIN), 10 * MIN, true]] as const) {
      await plantHalf(1_000);
      let arrived: Promise<unknown> | undefined;
      vi.mocked(fsp.open).mockImplementation(((p: Parameters<typeof real.open>[0], ...rest: unknown[]) => {
        // The probe is made as the half lock is judged: the rest of the lock comes 30 ms later, within the wait.
        if (String(p).startsWith(join(root, "library.json"))) arrived ??= new Promise((r) => setTimeout(r, 30)).then(() => plantLock(holder, ageMs));
        return (real.open as (...a: unknown[]) => ReturnType<typeof real.open>)(p, ...rest);
      }) as typeof real.open);
      expect(await acquireLock(root, mkDeps({ settleMs: 300 }))).toEqual(taken ? { acquired: true } : { acquired: false, holder });
      await arrived;
    }
  });

  it("still half after it: the wait is not made a second time", async () => {
    await plantHalf(1_000);
    const timer = vi.spyOn(globalThis, "setTimeout");
    try {
      expect(await acquireLock(root, mkDeps({ settleMs: 37 }))).toEqual({ acquired: false });
      expect(timer.mock.calls.filter(([, ms]) => ms === 37)).toHaveLength(1);
    } finally {
      timer.mockRestore();
    }
  });

  it("an old half lock, and a new one arrives directly before ours goes to its place: left alone", async () => {
    await plantHalf(3 * MIN);
    vi.mocked(fsp.open).mockImplementation((async (p: Parameters<typeof real.open>[0], ...rest: unknown[]) => {
      if (isTempNameOf(basename(String(p)), ".lock")) await setAge(1_000);
      return (real.open as (...a: unknown[]) => ReturnType<typeof real.open>)(p, ...rest);
    }) as typeof real.open);
    expect(await acquireLock(root, mkDeps())).toEqual({ acquired: false });
    expect(await lockText()).toBe(HALF);
  });

  it("half there after this opening itself wrote the lock: written once more, as before", async () => {
    oncePlaced(() => plantHalf(1_000));
    expect(await acquireLock(root, mkDeps())).toEqual({ acquired: true });
    expect(JSON.parse(await lockText()).deviceId).toBe("dev-B");
  });

  describe("a lock file that cannot be read is told from one that is half there", () => {
    /** The first `n` readings of the lock fail. */
    const failReads = (n: number) => {
      vi.mocked(fsp.readFile).mockImplementation((async (p: unknown, ...rest: unknown[]) => {
        if (String(p) === lockFile() && n-- > 0) throw Object.assign(new Error("EIO"), { code: "EIO" });
        return (real.readFile as (...a: unknown[]) => unknown)(p, ...rest);
      }) as typeof fsp.readFile);
    };
    let waits: number[];
    const { sleep } = _lockReadRetry;
    beforeEach(() => {
      waits = [];
      _lockReadRetry.sleep = async (ms) => void waits.push(ms);
    });
    afterEach(() => {
      _lockReadRetry.sleep = sleep;
    });

    it("read again after 200 and 600 ms, then 'unread'; half content is 'corrupt' at once", async () => {
      await plantLock(holderA(now));
      failReads(2);
      expect(await readLock(root)).toEqual(holderA(now));
      expect(waits).toEqual([200, 600]);
      failReads(3);
      expect(await readLock(root)).toBe("unread");
      waits = [];
      await plantHalf(1_000);
      expect(await readLock(root)).toBe("corrupt");
      expect(waits).toEqual([]);
    });

    it("one failure, then a good reading: the holder is named, and a free library is taken", async () => {
      const raw = await plantLock(holderA(now));
      failReads(1);
      expect(await acquireLock(root, mkDeps())).toEqual({ acquired: false, holder: holderA(now) });
      expect(await lockText()).toBe(raw);
      await rm(lockFile());
      failReads(1);
      expect(await acquireLock(root, mkDeps())).toEqual({ acquired: true });
    });

    it("never readable: taken over, as before", async () => {
      await plantLock(holderA(now));
      failReads(6); // the judging and the look directly before the new lock goes to its place
      expect(await acquireLock(root, mkDeps())).toEqual({ acquired: true });
    });
  });

  describe("the holder's heartbeat", () => {
    let mono: number;
    let lost: (LockInfo | null)[];
    const beating = async (more: Partial<Deps> = {}) => {
      mono = 0;
      lost = [];
      let tick!: () => Promise<void>;
      const deps = mkDeps({ monotonic: () => mono, setInterval: (fn) => ((tick = fn as unknown as typeof tick), {}), ...more });
      expect((await acquireLock(root, deps)).acquired).toBe(true);
      const beat = startHeartbeat(root, deps, (h) => lost.push(h));
      return { beat, tick: () => tick(), own: await lockText() };
    };
    const pass = (ms: number) => {
      now += ms;
      mono += ms;
    };

    /** Half a lock, or an empty file, put there now; from then on its age grows with the time that passes. */
    const deliver = async (text = HALF) => {
      const from = now;
      await writeFile(lockFile(), text);
      await setAge(0);
      return async () => {
        if ((await lockText()) === text) await setAge(now - from);
      };
    };

    it("leaves a young half lock alone, neither sure nor lost; when it has grown old before its eyes, writes over it and goes on", async () => {
      for (const text of [HALF, ""]) {
        const { beat, tick } = await beating();
        pass(1_000);
        const grow = await deliver(text);
        const seen: unknown[] = [];
        for (let t = 30; t <= 300; t += 30) {
          pass(t === 30 ? 20_000 : 30_000); // never exactly two minutes old: the real clock goes on too
          await grow();
          await tick();
          seen.push([t, beat.sure(), (await lockText()) === text]);
        }
        expect(seen).toEqual([30, 60, 90, 120, 150, 180, 210, 240, 270, 300].map((t) => [t, t <= 60 || t >= 150, t < 150]));
        expect(lost).toEqual([]);
        expect(JSON.parse(await lockText())).toMatchObject({ deviceId: "dev-B", heartbeatAt: new Date(now).toISOString() });
        await beat.stop();
      }
      expect(await probeLeftovers()).toEqual([]);
    });

    it("grown old, but another opener writes its lock directly after ours: lost to that one", async () => {
      const { tick } = await beating();
      const grow = await deliver();
      for (let t = 30; t <= 120; t += 30) {
        pass(t === 30 ? 20_000 : 30_000); // as above
        await grow();
        await tick();
      }
      oncePlaced(async () => void (await plantLock(holderA(now))));
      pass(30_000);
      await grow();
      await tick();
      expect([lost, JSON.parse(await lockText())]).toEqual([[holderA(now)], holderA(now)]);
    });

    it("grown old while the computer slept, or gone meanwhile: lost, nothing written", async () => {
      for (const then of ["slept", "gone"] as const) {
        const { tick } = await beating();
        const grow = await deliver();
        for (let t = 30; t <= 90; t += 30) {
          pass(30_000);
          await grow();
          await tick();
        }
        if (then === "gone") await rm(lockFile());
        pass(then === "slept" ? 10 * MIN : 60_000);
        if (then === "slept") await grow();
        await tick();
        expect(lost, then).toEqual([null]);
        if (then === "slept") expect(await lockText()).toBe(HALF);
        else await expect(lockText()).rejects.toMatchObject({ code: "ENOENT" });
      }
    });

    it("a lock that cannot be read at one heartbeat is written anew, as before", async () => {
      const { sleep } = _lockReadRetry;
      _lockReadRetry.sleep = async () => {};
      try {
        const { beat, tick } = await beating();
        pass(30_000);
        let n = 6; // the look, and the one directly before the new lock goes to its place, each with its two repeats
        vi.mocked(fsp.readFile).mockImplementation((async (p: unknown, ...rest: unknown[]) => {
          if (String(p) === lockFile() && n-- > 0) throw Object.assign(new Error("EIO"), { code: "EIO" });
          return (real.readFile as (...a: unknown[]) => unknown)(p, ...rest);
        }) as typeof fsp.readFile);
        await tick();
        expect(JSON.parse(await lockText()).heartbeatAt).toBe(new Date(now).toISOString());
        pass(LOCK_SURE_MS);
        expect([beat.sure(), lost]).toEqual([true, []]);
      } finally {
        _lockReadRetry.sleep = sleep;
      }
    });

    it("the drive does not say how old the half lock is: left alone at a heartbeat, and not lost after a gap", async () => {
      for (const gap of [30_000, 10 * MIN]) {
        const { beat, tick } = await beating({ lockAnswerMs: 300 });
        await plantHalf(3 * MIN);
        pass(gap);
        let free!: () => void;
        const silent = new Promise<void>((r) => (free = r));
        vi.mocked(fsp.stat).mockImplementation((async (p: Parameters<typeof real.stat>[0]) => {
          await silent;
          return real.stat(p);
        }) as typeof fsp.stat);
        await tick();
        expect([await lockText(), lost], String(gap)).toEqual([HALF, []]);
        free();
        vi.mocked(fsp.stat).mockImplementation(real.stat as typeof fsp.stat);
        await beat.stop();
        await vi.waitFor(async () => expect(await probeLeftovers()).toEqual([]));
      }
    });

    it("a folder that refuses the probe and the lock: after a gap lost, as a lock that cannot be written", async () => {
      const { tick } = await beating();
      await plantHalf(1_000);
      pass(10 * MIN);
      vi.mocked(fsp.open).mockImplementation((async () => {
        throw Object.assign(new Error("EROFS"), { code: "EROFS" });
      }) as typeof real.open);
      await tick();
      expect([lost, await lockText()]).toEqual([[null], HALF]);
    });

    it("after a gap, a young half lock is no answer: not ours, not lost, not touched; whole again, it is judged", async () => {
      for (const then of ["own", "another's", "still half, now old"] as const) {
        const { beat, tick, own } = await beating();
        pass(10 * MIN);
        await plantHalf(1_000);
        await beat.confirm();
        expect([beat.sure(), lost, await lockText()], then).toEqual([false, [], HALF]);
        if (then === "own") await writeFile(lockFile(), own);
        else if (then === "another's") await plantLock(holderA(now));
        else await setAge(3 * MIN);
        await tick();
        expect([beat.sure(), lost], then).toEqual(then === "own" ? [true, []] : [false, [then === "another's" ? holderA(now) : null]]);
        await beat.stop();
        await rm(lockFile(), { force: true });
      }
      expect(await probeLeftovers()).toEqual([]);
    });
  });
});

describe("the giving back of a lock waited for within a limit (FR-1188)", () => {
  afterEach(() => void vi.useRealTimers());
  const tried = (release: Promise<void>, over: Partial<Deps> = {}) => {
    const said: string[] = [];
    void withinLockAnswer(release, mkDeps(over)).then(() => said.push("goes on"), (e: Error) => said.push(e.message));
    return said;
  };
  it("a silent drive is waited for 30 s, as at a check of the lock, unless told otherwise", async () => {
    vi.useFakeTimers();
    const [usual, short] = [tried(new Promise(() => {})), tried(new Promise(() => {}), { lockAnswerMs: 150 })];
    await vi.advanceTimersByTimeAsync(149);
    expect([usual, short]).toEqual([[], []]);
    await vi.advanceTimersByTimeAsync(1);
    expect([usual, short]).toEqual([[], ["goes on"]]);
    await vi.advanceTimersByTimeAsync(29_849);
    expect(usual).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(usual).toEqual(["goes on"]);
  });
  it("an answer or an error within that time is told at once, and no timer stays behind", async () => {
    vi.useFakeTimers();
    const [given, failed] = [tried(Promise.resolve()), tried(Promise.reject(new Error("i/o error")))];
    await vi.advanceTimersByTimeAsync(0);
    expect([given, failed, vi.getTimerCount()]).toEqual([["goes on"], ["i/o error"], 0]);
  });
});

describe("FR-1199 (3): a removal of the lock file still under way, and a take of the same lock by the same process", () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const gate = () => {
    let go!: () => void;
    const at = new Promise<void>((r) => (go = r));
    return { at, go };
  };
  /** What `p` has said after `ms`: its answer, or that it waits still. */
  const soFar = <T>(p: Promise<T>, ms = 150) => Promise.race([p, wait(ms).then(() => "waits" as const)]);
  const onDisk = async () => readFile(lockFile(), "utf8").then((t) => (JSON.parse(t) as LockInfo).pid, () => "none");
  /**
   * Each removal of the lock file, in the order it was asked for, stands still until its `go`; then the real removal runs,
   * or `fails` is thrown in its place. `there` resolves when it is reached. `lock` is the lock file as the giving back
   * spells it, where that is not through `root`.
   */
  function heldRemovals(count: number, fails?: string, lock = lockFile()) {
    const holds = Array.from({ length: count }, () => ({ there: gate(), go: gate() }));
    let n = 0;
    vi.mocked(fsp.unlink).mockImplementation((async (p: Parameters<typeof real.unlink>[0]) => {
      const h = String(p) === lock ? holds[n++] : undefined;
      if (h) {
        h.there.go();
        await h.go.at;
        if (fails) throw Object.assign(new Error("i/o error"), { code: fails });
      }
      return real.unlink(p);
    }) as typeof real.unlink);
    return holds.map((h) => ({ there: h.there.at, go: h.go.go }));
  }
  const taken = async (deps = mkDeps()) => {
    expect(await acquireLock(root, deps)).toEqual({ acquired: true });
    return deps;
  };

  // FR-1219 (4): whatever a test did, done or failed, one removal or two: when they have ended nothing stays registered.
  // The entry leaves a few turns after its removal has ended, so the loop is given one turn first.
  afterEach(async () => {
    await new Promise((r) => setImmediate(r));
    expect([...register.there]).toEqual([]);
  });

  it("the take waits until the removal has ended, and its lock is there afterwards", async () => {
    const deps = await taken();
    const [h] = heldRemovals(1);
    const giving = releaseLock(root, deps);
    await h!.there;
    const taking = acquireLock(root, deps);
    const early = await soFar(taking);
    h!.go();
    await giving;
    expect({ early, got: await taking, lock: await onDisk() }).toEqual({ early: "waits", got: { acquired: true }, lock: 200 });
    // FR-1219 (4): the watch on the register sees this file's removals at all (it would be blind to a register of another form).
    expect({ entered: register.entered.length > 0, looked: register.looks > 0 }).toEqual({ entered: true, looked: true });
  });

  it("FR-1219 (4): a take begun in the very call that hands the removal to the drive waits for it", async () => {
    // The earliest a take can begin after the hand-over. It does not catch a gap shorter than the take's own first call
    // to the drive (the folder's real path); the order test below holds that.
    const deps = await taken();
    const go = gate();
    let taking: ReturnType<typeof acquireLock> | undefined;
    vi.mocked(fsp.unlink).mockImplementation(((p: Parameters<typeof real.unlink>[0]) => {
      if (taking || String(p) !== lockFile()) return real.unlink(p);
      taking = acquireLock(root, deps);
      return go.at.then(() => real.unlink(p));
    }) as typeof real.unlink);
    const giving = releaseLock(root, deps);
    await vi.waitFor(() => expect(taking).toBeDefined(), { interval: 5 });
    const early = await soFar(taking!);
    go.go();
    await giving;
    expect({ early, got: await soFar(taking!, 2_000), lock: await onDisk() }).toEqual({ early: "waits", got: { acquired: true }, lock: 200 });
  });

  // The reach of each case: the link cases (this one and the reverse below) are the ones that hold that the key is the
  // folder's real path; the dotted and the up-and-back case hold only against a key made from the path as written.
  it.each([
    ["a symbolic link to it", () => join(tmp, "Link")],
    ["a dotted path", () => `${root}/.`],
    ["a path that goes up and comes back", () => `${tmp}/Other/../Lib`],
  ])("FR-1219 (4): a removal through the folder's own path holds up a take through %s", async (_, spelled) => {
    await real.symlink(root, join(tmp, "Link"));
    await real.mkdir(join(tmp, "Other"));
    const deps = await taken();
    const [h] = heldRemovals(1);
    const giving = releaseLock(root, deps);
    await h!.there;
    const taking = acquireLock(spelled(), deps);
    const early = await soFar(taking);
    h!.go();
    await giving;
    expect({ early, got: await soFar(taking, 2_000), lock: await onDisk() }).toEqual({ early: "waits", got: { acquired: true }, lock: 200 });
  });

  it("FR-1219 (4): a removal through a symbolic link to the folder holds up a take through the folder's own path", async () => {
    const link = join(tmp, "Link");
    await real.symlink(root, link);
    const deps = await taken();
    const [h] = heldRemovals(1, undefined, join(link, ".lock"));
    const giving = releaseLock(link, deps);
    await h!.there;
    const taking = acquireLock(root, deps);
    const early = await soFar(taking);
    h!.go();
    await giving;
    expect({ early, got: await soFar(taking, 2_000), lock: await onDisk() }).toEqual({ early: "waits", got: { acquired: true }, lock: 200 });
  });

  // FR-1254 (2): this pins today's fallback only: where the folder's real path cannot be read, the key is made from
  // `resolve(root)`, so spellings that `resolve` alone brings together still meet. It does not hold the open case of
  // FR-1219 (3): spellings that only the real path brings together (through a symbolic link) do not meet then.
  // The relative case is the one that holds the fallback against a tidying that does not make the path absolute, and
  // its other failure (not a refusal) against a fallback for one kind of failure only.
  it.each([
    ["a dotted path", () => `${root}/.`, "EACCES"],
    ["a path that goes up and comes back", () => `${tmp}/Other/../Lib`, "EACCES"],
    ["a relative path", () => relative(process.cwd(), root), "EIO"],
  ])("FR-1254 (2): the folder's real path cannot be read: a removal through %s still holds up a take through the folder's own path", async (_, spelled, code) => {
    await real.mkdir(join(tmp, "Other"));
    const deps = await taken();
    const asked: string[] = [];
    vi.mocked(fsp.realpath).mockImplementation((async (p: unknown) => {
      asked.push(String(p));
      throw Object.assign(new Error(code === "EIO" ? "i/o error" : "permission denied"), { code });
    }) as unknown as typeof fsp.realpath);
    // The lock file as the giving back spells it (the relative spelling stays relative there).
    const [h] = heldRemovals(1, undefined, join(spelled(), ".lock"));
    const giving = releaseLock(spelled(), deps);
    // If the giving back fails before it reaches the removal, the test fails here by that error and does not wait.
    await Promise.race([h!.there, giving]);
    const taking = acquireLock(root, deps);
    const early = await soFar(taking);
    h!.go();
    await giving;
    expect({ early, got: await soFar(taking, 2_000), lock: await onDisk() }).toEqual({ early: "waits", got: { acquired: true }, lock: 200 });
    // Both keys were made without the real path, each from its own spelling.
    expect(asked).toEqual([spelled(), root]);
    // FR-1302 (1): the key the register was given, whole: who (device, process) and the folder as `resolve` gives it; no
    // coarser key and no other case would be this string. (`root` is absolute and tidy, so `resolve` leaves it as it is.)
    // A wrong key that the watch does not know (`isRemovalKey`: it must begin with `["` and hold the temporary folder's
    // name as made) is not noted at all: this line then fails with an empty list, not with two strings that differ.
    expect(register.entered).toEqual([JSON.stringify([deps.deviceId, deps.pid, root])]);
  });

  it("FR-1254 (2): the folder's real path cannot be read: another process, and a take in another folder of the same name, are not held up", async () => {
    // The fallback key is no coarser than the real one: it still says who (device and process) and which folder in full.
    const other = join(tmp, "Other", "Lib");
    await real.mkdir(other, { recursive: true });
    const deps = await taken();
    const asked: string[] = [];
    vi.mocked(fsp.realpath).mockImplementation((async (p: unknown) => {
      asked.push(String(p));
      throw Object.assign(new Error("permission denied"), { code: "EACCES" });
    }) as unknown as typeof fsp.realpath);
    const [h] = heldRemovals(1);
    const giving = releaseLock(root, deps);
    await Promise.race([h!.there, giving]);
    const mine = JSON.parse(await readFile(lockFile(), "utf8")) as LockInfo;
    const process2 = acquireLock(root, mkDeps({ pid: 201 }));
    const elsewhere = acquireLock(other, deps);
    const early = { process2: await soFar(process2), elsewhere: await soFar(elsewhere) };
    h!.go();
    await giving;
    await Promise.all([process2, elsewhere]);
    expect(early).toEqual({ process2: { acquired: false, holder: mine }, elsewhere: { acquired: true } });
    // All three keys were made without the real path.
    expect(asked).toEqual([root, root, other]);
  });

  it("another computer, and another process of this one, are not held up by it", async () => {
    const deps = await taken();
    const [h] = heldRemovals(1);
    const giving = releaseLock(root, deps);
    await h!.there;
    const mine = JSON.parse(await readFile(lockFile(), "utf8")) as LockInfo;
    expect(await soFar(acquireLock(root, mkDeps({ deviceId: "dev-C", hostname: "host-C" })))).toEqual({ acquired: false, holder: mine });
    expect(await soFar(acquireLock(root, mkDeps({ pid: 201 })))).toEqual({ acquired: false, holder: mine });
    h!.go();
    await giving;
    expect(await onDisk()).toBe("none");
  });

  it("a removal that fails: the giving back says so as before, the take that waited answers, and nothing is thrown late", async () => {
    const late: unknown[] = [];
    const told = (e: unknown) => void late.push(e);
    process.on("unhandledRejection", told);
    try {
      const deps = await taken();
      const [h] = heldRemovals(1, "EIO");
      const giving = releaseLock(root, deps).then(() => "gone", (e: NodeJS.ErrnoException) => e.code);
      await h!.there;
      const taking = acquireLock(root, deps);
      const early = await soFar(taking);
      h!.go();
      expect({ early, gave: await giving, got: await soFar(taking), lock: await onDisk() }).toEqual({ early: "waits", gave: "EIO", got: { acquired: true }, lock: 200 });
      expect(await soFar(acquireLock(root, deps))).toEqual({ acquired: true });
      await wait(50);
      expect(late).toEqual([]);
    } finally {
      process.off("unhandledRejection", told);
    }
  });

  it("a lock file gone under the removal is no error, as before, and the next take does not wait", async () => {
    const deps = await taken();
    vi.mocked(fsp.unlink).mockImplementation((async (p: Parameters<typeof real.unlink>[0]) => {
      await real.unlink(p);
      throw Object.assign(new Error("no such file"), { code: "ENOENT" });
    }) as typeof real.unlink);
    await expect(releaseLock(root, deps)).resolves.toBeUndefined();
    expect(await onDisk()).toBe("none");
    expect(await soFar(acquireLock(root, deps))).toEqual({ acquired: true });
    expect(await onDisk()).toBe(200);
  });

  it("two removals under way at once: the take waits for both, whichever ends first", async () => {
    const deps = await taken();
    const [first, second] = heldRemovals(2);
    const giving = [releaseLock(root, deps)];
    await first!.there;
    giving.push(releaseLock(root, deps));
    await second!.there;
    const taking = acquireLock(root, deps);
    second!.go();
    await giving[1];
    const afterOne = [await soFar(taking), await onDisk()];
    first!.go();
    await giving[0];
    expect({ afterOne, got: await soFar(taking), lock: await onDisk() }).toEqual({ afterOne: ["waits", "none"], got: { acquired: true }, lock: 200 });
  });

  it("a removal begun while the take waits out its settling time: no answer before it has ended, and the lock is laid again", async () => {
    const deps = mkDeps({ settleMs: 300 });
    const [h] = heldRemovals(1);
    const taking = acquireLock(root, deps);
    await vi.waitFor(async () => expect(await onDisk()).toBe(200), { interval: 5 });
    const giving = releaseLock(root, deps);
    await h!.there;
    const early = await soFar(taking, 600);
    h!.go();
    await giving;
    expect({ early, got: await soFar(taking, 2_000), lock: await onDisk() }).toEqual({ early: "waits", got: { acquired: true }, lock: 200 });
  });

  it("a removal begun during the take's last look at the lock: the look is not believed, the lock is laid again", async () => {
    const deps = mkDeps();
    const [h] = heldRemovals(1);
    // The take's last look is its first reading that finds a lock: answered only when the test says so.
    const look = { there: gate(), go: gate(), on: true };
    vi.mocked(fsp.readFile).mockImplementation((async (...a: Parameters<typeof real.readFile>) => {
      const answer = await real.readFile(...a);
      if (look.on && String(a[0]) === lockFile()) {
        look.on = false;
        look.there.go();
        await look.go.at;
      }
      return answer;
    }) as typeof real.readFile);
    const taking = acquireLock(root, deps);
    await look.there.at;
    const giving = releaseLock(root, deps);
    await h!.there;
    look.go.go();
    const early = await soFar(taking);
    h!.go();
    await giving;
    expect({ early, got: await soFar(taking, 2_000), lock: await onDisk() }).toEqual({ early: "waits", got: { acquired: true }, lock: 200 });
  });

  it("of two removals the first ends: a take begun then still waits for the second", async () => {
    const deps = await taken();
    const [first, second] = heldRemovals(2);
    const giving = [releaseLock(root, deps)];
    await first!.there;
    giving.push(releaseLock(root, deps));
    await second!.there;
    first!.go();
    await giving[0];
    const taking = acquireLock(root, deps);
    const early = [await soFar(taking), await onDisk()];
    second!.go();
    await giving[1];
    expect({ early, got: await soFar(taking, 2_000), lock: await onDisk() }).toEqual({ early: ["waits", "none"], got: { acquired: true }, lock: 200 });
  });

  it("a second removal begun while the take waits for the first: it waits for that one too, and writes nothing before", async () => {
    const deps = await taken();
    const [first, second] = heldRemovals(2);
    const giving = [releaseLock(root, deps)];
    await first!.there;
    const taking = acquireLock(root, deps);
    await wait(50);
    giving.push(releaseLock(root, deps));
    await second!.there;
    first!.go();
    await giving[0];
    const early = [await soFar(taking), await onDisk()];
    second!.go();
    await giving[1];
    expect({ early, got: await soFar(taking, 2_000), lock: await onDisk() }).toEqual({ early: ["waits", "none"], got: { acquired: true }, lock: 200 });
  });

  it("a removal begun while the first attempt judges another's old lock: the second attempt waits for it as well", async () => {
    const deps = mkDeps();
    // Old by the clock, its file written just now: the take measures it with a probe and then looks again.
    await plantLock(holderA(now - 10 * MIN));
    const [h] = heldRemovals(1);
    let giving: Promise<void> | undefined;
    vi.mocked(fsp.open).mockImplementation((async (p: Parameters<typeof real.open>[0], ...rest: unknown[]) => {
      if (!giving && String(p).startsWith(`${root}/`) && !isTempNameOf(basename(String(p)), ".lock")) {
        // As the probe is made, this process's own lock lies there (another opening's) and is being given back.
        await plantLock({ deviceId: "dev-B", hostname: "host-B", pid: 200, openedAt: new Date(now).toISOString(), heartbeatAt: new Date(now).toISOString() });
        giving = releaseLock(root, deps);
        await h!.there;
      }
      return (real.open as (...a: unknown[]) => ReturnType<typeof real.open>)(p, ...rest);
    }) as typeof real.open);
    const taking = acquireLock(root, deps);
    const early = await soFar(taking);
    h!.go();
    await giving;
    expect({ early, got: await soFar(taking, 2_000), lock: await onDisk() }).toEqual({ early: "waits", got: { acquired: true }, lock: 200 });
  });

  it("a removal in one folder holds up no take in another folder by the same process", async () => {
    const deps = await taken();
    const other = join(tmp, "Lib2");
    await fsp.mkdir(other);
    const [h] = heldRemovals(1);
    const giving = releaseLock(root, deps);
    await h!.there;
    expect(await soFar(acquireLock(other, deps))).toEqual({ acquired: true });
    h!.go();
    await giving;
    expect(await onDisk()).toBe("none");
  });

  it("nothing lies between the asking of `free` and the removal: no call to the drive and not one turn, and the removal is registered before that turn", async () => {
    const deps = await taken();
    const seen: string[] = [];
    vi.mocked(fsp.realpath).mockImplementation(((...a: Parameters<typeof real.realpath>) => {
      seen.push("realpath");
      return real.realpath(...a);
    }) as typeof fsp.realpath);
    vi.mocked(fsp.readFile).mockImplementation(((...a: Parameters<typeof real.readFile>) => {
      seen.push("readFile");
      return real.readFile(...a);
    }) as typeof real.readFile);
    vi.mocked(fsp.stat).mockImplementation(((...a: Parameters<typeof real.stat>) => {
      seen.push("stat");
      return real.stat(...a);
    }) as typeof fsp.stat);
    vi.mocked(fsp.unlink).mockImplementation(((p: Parameters<typeof real.unlink>[0]) => {
      seen.push("unlink");
      return real.unlink(p);
    }) as typeof real.unlink);
    register.onEntered = () => seen.push("registered");
    await releaseLock(root, deps, () => {
      seen.push("free");
      queueMicrotask(() => seen.push("turn"));
      return true;
    });
    expect(seen.slice(seen.indexOf("free"))).toEqual(["free", "unlink", "registered", "turn"]);
    expect(seen).toContain("realpath");
  });

  it("a lock that is not ours, or that `free` keeps, is not removed and holds no take up", async () => {
    const deps = await taken();
    await releaseLock(root, deps, () => false);
    await releaseLock(root, mkDeps({ deviceId: "dev-C" }));
    expect([vi.mocked(fsp.unlink).mock.calls.filter(([p]) => String(p) === lockFile()), await onDisk()]).toEqual([[], 200]);
    expect(await soFar(acquireLock(root, deps))).toEqual({ acquired: true });
  });
});
