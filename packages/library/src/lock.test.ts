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
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:fs/promises", async (orig) => {
  const actual = await orig<typeof import("node:fs/promises")>();
  return { ...actual, open: vi.fn(actual.open), stat: vi.fn(actual.stat) };
});
import * as fsp from "node:fs/promises";
const real = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");

import type { Deps } from "./deps.js";
import { isTempNameOf } from "./fs/atomic.js";
import { createLibrary, openLibrary, type Library } from "./library.js";
import { KeyRing } from "./crypto/keys.js";
import { LockNotWritableError, STALE_MS, acquireLock, peekLock, type LockInfo } from "./lock.js";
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
const probeLeftovers = async () => (await readdir(root)).filter((n) => n !== ".lock" && n !== "library.json");

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-lock-"));
  root = join(tmp, "Lib");
  await fsp.mkdir(root);
  now = Date.now();
  opened = [];
  vi.mocked(fsp.open).mockImplementation(((p: Parameters<typeof real.open>[0], ...rest: unknown[]) => {
    if (String(p).startsWith(`${root}/`)) opened.push(String(p));
    return (real.open as (...a: unknown[]) => ReturnType<typeof real.open>)(p, ...rest);
  }) as typeof real.open);
  vi.mocked(fsp.stat).mockImplementation(real.stat as typeof fsp.stat);
});
afterEach(async () => {
  vi.mocked(fsp.open).mockImplementation(real.open);
  vi.mocked(fsp.stat).mockImplementation(real.stat as typeof fsp.stat);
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

  it("no lock, our own lock, and a corrupt lock: no probe is made", async () => {
    expect(await acquireLock(root, mkDeps())).toEqual({ acquired: true });
    expect(await acquireLock(root, mkDeps())).toEqual({ acquired: true });
    await writeFile(lockFile(), "garbage{");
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

  it("Minor 2: refused by the file system's time, then the lock is gone or corrupt: round the loop again, as for a lock that vanished", async () => {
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
      expect(await acquireLock(root, mkDeps()), after).toEqual({ acquired: true });
      expect(JSON.parse(await readFile(lockFile(), "utf8")).deviceId, after).toBe("dev-B");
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
