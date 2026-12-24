import { open, readFile, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { tempPathFor, writeFileAtomic } from "./fs/atomic.js";
import type { Deps } from "./deps.js";

export interface LockInfo {
  deviceId: string;
  hostname: string;
  pid: number;
  openedAt: string;
  heartbeatAt: string;
}

export const HEARTBEAT_MS = 30_000;
export const STALE_MS = 120_000;
const DEFAULT_SETTLE_MS = 1500;

const lockPath = (root: string) => join(root, ".lock");

function isLockInfo(v: unknown): v is LockInfo {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.deviceId === "string" &&
    typeof o.hostname === "string" &&
    typeof o.pid === "number" &&
    typeof o.openedAt === "string" &&
    typeof o.heartbeatAt === "string"
  );
}

/** Returns the lock, null if absent, or "corrupt" if it cannot be parsed. */
export async function readLock(root: string): Promise<LockInfo | null | "corrupt"> {
  let raw: string;
  try {
    raw = await readFile(lockPath(root), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    return "corrupt";
  }
  try {
    const v: unknown = JSON.parse(raw);
    return isLockInfo(v) ? v : "corrupt";
  } catch {
    return "corrupt";
  }
}

const isOurs = (l: LockInfo, deps: Deps) => l.deviceId === deps.deviceId && l.pid === deps.pid;

/**
 * Stale by this computer's clock: `heartbeatAt` (the holder's clock) unreadable or more than STALE_MS behind it, or the
 * holder a dead process of this host. A holder whose clock is AHEAD of this one's never looks stale by time until the
 * difference has passed too: one that died is kept for the difference plus STALE_MS (only a longer wait; FR-815, R817 6).
 * A holder whose clock is BEHIND looks stale while live: `acquireLock` then also asks the file system's clock.
 */
function isStale(l: LockInfo, deps: Deps): boolean {
  const hb = Date.parse(l.heartbeatAt);
  if (Number.isNaN(hb) || deps.clock().getTime() - hb > STALE_MS) return true;
  return deadHere(l, deps);
}

const deadHere = (l: LockInfo, deps: Deps) => l.hostname === deps.hostname && !deps.isPidAlive(l.pid);

/**
 * FR-815 (R817): whether the lock file has not been written for more than STALE_MS by the file system's OWN clock: a
 * probe made just now in the library's folder against the lock file's modification time, both stamped by one clock (the
 * file server's, or the disk's host), so a difference between two computers' clocks cancels out. A live holder rewrites
 * the lock every HEARTBEAT_MS. True also where that cannot be measured (this computer's clock alone then decides, as
 * before). The probe is named as a temporary file of `library.json` (`tempPathFor`), so a writable open's sweep of the
 * root removes one whose maker died (R736 1; not one of `.lock`, which that sweep keeps), and it is removed on every path.
 * A probe refused as not writable means the lock could not be written either: LockNotWritableError, as for the lock.
 * R819: under one clock the probe is stamped after the lock, so a lock stamped more than ONE_CLOCK_MS after the probe
 * (a FAT disk moved between time zones, a client stamping its own times) or at exactly the probe's time (a file system
 * giving every file one time) is not measured: the clock decides. Up to ONE_CLOCK_MS after is written just now (a
 * heartbeat between the probe and the stat, or a coarse time rounded up). R821: an exact zero is told apart by the time
 * of `library.json`, a file this opener did not just write. If it differs, the file system keeps real times and the
 * holder's heartbeat fell into the probe's own tick (a few milliseconds on most systems; 1 s or 2 s on a file system with
 * coarse times): a live holder, written just now. If it is the same time too (a file system giving every file one time,
 * or library.json written in that same tick), or cannot be read (absent, an error, not a number), the time is not
 * measured and that attempt follows the clock alone, as before FR-815.
 */
/** R819: how much later than the probe a lock file of one clock may be stamped (see `writtenLongAgo`). */
const ONE_CLOCK_MS = 2_000;

async function writtenLongAgo(root: string): Promise<boolean> {
  const probe = tempPathFor(join(root, "library.json"));
  let fh: Awaited<ReturnType<typeof open>>;
  try {
    fh = await open(probe, "wx");
  } catch (err) {
    if (NOT_WRITABLE_CODES.has((err as NodeJS.ErrnoException).code ?? "")) throw new LockNotWritableError(root, err);
    return true; // an exclusive open that failed made no file: nothing of ours to remove
  }
  try {
    await fh.close();
    const made = (await stat(probe)).mtimeMs;
    const held = (await stat(lockPath(root))).mtimeMs;
    if (!Number.isFinite(made) || !Number.isFinite(held) || held - made > ONE_CLOCK_MS) return true;
    if (made === held) {
      // R821: a file the opener did not just write tells a ticking file system (a heartbeat in the probe's tick: live)
      // from one giving every file one time (or no answer): then the clock decides.
      const meta = await stat(join(root, "library.json")).then((s) => s.mtimeMs, () => Number.NaN);
      return !Number.isFinite(meta) || meta === made;
    }
    return made - held > STALE_MS;
  } catch {
    return true;
  } finally {
    await unlink(probe).catch(() => {});
  }
}

/**
 * Pure read: is the library currently held by someone else? Writes nothing, so it judges by this computer's clock alone
 * (`isStale`): a live holder whose clock is behind reads here as not held, and `acquireLock`, which also asks the file
 * system's clock, then refuses it. A caller may write only after `acquireLock` (FR-815, R817 3).
 */
export async function peekLock(root: string, deps: Deps): Promise<LockInfo | null> {
  const l = await readLock(root);
  if (l === null || l === "corrupt" || isOurs(l, deps) || isStale(l, deps)) return null;
  return l;
}

export class LockNotWritableError extends Error {
  constructor(root: string, cause: unknown) {
    super(`Cannot write the lock in ${root}`, { cause });
    this.name = "LockNotWritableError";
  }
}

export const NOT_WRITABLE_CODES = new Set(["EACCES", "EROFS", "EPERM"]);

/** `stillMine` (FR-975): asked just before the lock is written; an opening that gave way in this process writes nothing. */
export async function acquireLock(
  root: string,
  deps: Deps,
  stillMine: () => boolean = () => true,
): Promise<{ acquired: true } | { acquired: false; holder: LockInfo }> {
  // Attempt twice: if the lock vanishes during the settle window (its holder
  // released it), try once more instead of giving up.
  let last: LockInfo | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const existing = await readLock(root);
    if (existing !== null && existing !== "corrupt" && !isOurs(existing, deps)) {
      // Another's lock that the clock calls stale is taken over only when the file system's clock agrees (FR-815).
      if (!isStale(existing, deps)) return { acquired: false, holder: existing };
      if (!deadHere(existing, deps) && !(await writtenLongAgo(root))) {
        // R819 3: written just now: name the holder there now; a lock gone or corrupt meanwhile goes round again.
        const there = await readLock(root);
        if (there !== null && there !== "corrupt" && !isOurs(there, deps)) return { acquired: false, holder: there };
        last = existing;
        continue;
      }
    }
    const nowIso = deps.clock().toISOString();
    const mine: LockInfo = {
      deviceId: deps.deviceId,
      hostname: deps.hostname,
      pid: deps.pid,
      openedAt: nowIso,
      heartbeatAt: nowIso,
    };
    last = mine;
    if (!stillMine()) return { acquired: false, holder: mine };
    try {
      await writeFileAtomic(lockPath(root), JSON.stringify(mine));
    } catch (err) {
      if (NOT_WRITABLE_CODES.has((err as NodeJS.ErrnoException).code ?? "")) {
        throw new LockNotWritableError(root, err);
      }
      throw err;
    }
    // Two devices may take over at once; the last writer wins. Wait, re-read,
    // and only proceed if the lock is still ours.
    const settle = deps.settleMs ?? DEFAULT_SETTLE_MS;
    if (settle > 0) await new Promise((r) => setTimeout(r, settle));
    const after = await readLock(root);
    if (after === null || after === "corrupt") continue;
    if (!isOurs(after, deps)) return { acquired: false, holder: after };
    return { acquired: true };
  }
  return { acquired: false, holder: last! };
}

export interface Heartbeat {
  /** Stops the timer now; resolves once any in-flight tick has finished. */
  stop(): Promise<void>;
}

/**
 * Starts the 30 s heartbeat. `onLost(holder)` fires once if the lock now
 * belongs to someone else (holder), or if we could not refresh it for longer
 * than the stale window (holder = null); the heartbeat then stops itself.
 * Across cloud-sync delay this detection is best-effort: another device's
 * lock may arrive late, so a brief window of two writers is possible.
 */
export function startHeartbeat(
  root: string,
  deps: Deps,
  onLost?: (holder: LockInfo | null) => void,
): Heartbeat {
  const set =
    deps.setInterval ??
    ((fn: () => void, ms: number) => {
      const t = setInterval(fn, ms);
      t.unref?.();
      return t;
    });
  const clear = deps.clearInterval ?? ((h: unknown) => clearInterval(h as NodeJS.Timeout));
  let inflight: Promise<void> | undefined;
  let stopped = false;
  let lastOk = deps.clock().getTime();
  let handle: unknown;
  const stopTimer = () => {
    if (stopped) return;
    stopped = true;
    clear(handle);
  };
  const lose = (holder: LockInfo | null) => {
    stopTimer();
    onLost?.(holder);
  };
  const tick = async () => {
    try {
      const l = await readLock(root);
      if (stopped) return;
      if (l !== null && l !== "corrupt" && !isOurs(l, deps)) return lose(l);
      const base = l === null || l === "corrupt" ? undefined : l;
      const nowIso = deps.clock().toISOString();
      const next: LockInfo = base
        ? { ...base, heartbeatAt: nowIso }
        : { deviceId: deps.deviceId, hostname: deps.hostname, pid: deps.pid, openedAt: nowIso, heartbeatAt: nowIso };
      await writeFileAtomic(lockPath(root), JSON.stringify(next));
      lastOk = deps.clock().getTime();
    } catch {
      if (!stopped && deps.clock().getTime() - lastOk > STALE_MS) lose(null);
    }
  };
  // The callback returns the tick promise so tests can await it.
  handle = set((() => {
    if (stopped || inflight) return;
    inflight = tick().finally(() => {
      inflight = undefined;
    });
    return inflight;
  }) as () => void, HEARTBEAT_MS);
  return {
    async stop() {
      stopTimer();
      await inflight;
    },
  };
}

/** Removes the lock only if it is still ours, and (FR-975) `free` says that no newer opening of this process relies on it. */
export async function releaseLock(root: string, deps: Deps, free: () => boolean = () => true): Promise<void> {
  const l = await readLock(root);
  if (l === null || l === "corrupt" || !isOurs(l, deps) || !free()) return;
  try {
    await unlink(lockPath(root));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
}
