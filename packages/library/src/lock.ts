import { open, readFile, realpath, stat, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { beforePlace, checkWrite, tempPathFor, writeFileAtomic } from "./fs/atomic.js";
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
/**
 * FR-1151: how long the lock counts as ours after a check that began then: two heartbeats, half of what makes a lock
 * stale. Older than that (the computer slept, the process stood still, the drive did not answer), the lock file is read
 * again before anything is written.
 */
export const LOCK_SURE_MS = 2 * HEARTBEAT_MS;
const LOCK_ANSWER_MS = 30_000;
/** How often a check after a gap asks again (a second apart) before it gives up. */
const RECHECKS = 20;

type Found = LockInfo | null | "corrupt" | "unread";
/** What was judged is not what is there now (`found`), or this check may not write any more. Nothing was written. */
class Doubt extends Error {
  constructor(readonly found?: Found) {
    super("the lock file is in doubt");
  }
}
/**
 * FR-1151: read once more when the new lock lies ready beside the old one: what was judged (`seen`) must still be there, or
 * another opener or holder wrote in between. FR-1068: two half locks look alike, so one of just now is told by its age,
 * unless this opening may write over it all the same (`anyHalf`).
 */
const stillThere = async (root: string, seen: Found, anyHalf = false): Promise<void> => {
  const now = await readLock(root);
  if (JSON.stringify(now) !== JSON.stringify(seen)) throw new Doubt(now);
  if (now === "corrupt" && !anyHalf && !(await writtenLongAgo(root))) throw new Doubt(now);
};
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

/**
 * One reading of the lock: null if absent, "corrupt" if it is there but not whole, "unread" if it could not be read
 * (FR-1068). Our own lock is renamed into its place whole, so half a lock comes from outside: a sync program that has not
 * delivered the rest of another computer's lock yet.
 */
async function readOnce(root: string): Promise<Found> {
  let raw: string;
  try {
    raw = await readFile(lockPath(root), "utf8");
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT" ? null : "unread";
  }
  try {
    const v: unknown = JSON.parse(raw);
    return isLockInfo(v) ? v : "corrupt";
  } catch {
    return "corrupt";
  }
}

/** FR-1068: the waits before a lock file that could not be read is read again; `sleep` is replaced by tests. */
const READ_AGAIN_MS = [200, 600];
export const _lockReadRetry = {
  sleep: (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** `readOnce`, and once more after each wait while the lock file cannot be read. */
export async function readLock(root: string): Promise<LockInfo | null | "corrupt" | "unread"> {
  let found = await readOnce(root);
  for (const wait of READ_AGAIN_MS) {
    if (found !== "unread") break;
    await _lockReadRetry.sleep(wait);
    found = await readOnce(root);
  }
  return found;
}

const isOurs = (l: LockInfo, deps: Deps) => l.deviceId === deps.deviceId && l.pid === deps.pid;

/**
 * FR-1199 (3): the removals of a lock file that this process has handed to the drive and that have not ended yet, by who
 * removes and where (`removalKey`). The promise ends when every removal registered under the key has ended, done or
 * failed; it never rejects. A lock taken while one is under way would be taken away by it when the drive carries it out
 * late (a network drive that was silent and came back), and nothing in the lock file tells the two locks apart: both
 * name this process. So `acquireLock` waits for them.
 */
const removals = new Map<string, Promise<void>>();
/**
 * Who and where: a removal by another identity is another computer's (or, in tests, plays one) and is not waited for.
 * The folder as `library.ts` names it for its claims, so that two spellings of one folder meet.
 */
const removalKey = async (root: string, deps: Deps): Promise<string> =>
  JSON.stringify([deps.deviceId, deps.pid, await realpath(root).catch(() => resolve(root))]);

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
  if (l === null || typeof l === "string" || isOurs(l, deps) || isStale(l, deps)) return null;
  return l;
}

export class LockNotWritableError extends Error {
  constructor(root: string, cause: unknown) {
    super(`Cannot write the lock in ${root}`, { cause });
    this.name = "LockNotWritableError";
  }
}

export const NOT_WRITABLE_CODES = new Set(["EACCES", "EROFS", "EPERM"]);

/**
 * `stillMine` (FR-975): asked just before the lock is written; an opening that gave way in this process writes nothing.
 * FR-1068: `holder` is missing when the lock there is half of one, written just now: nobody can be named yet.
 * FR-1199 (3): while a removal of this folder's lock by this process is under way (`removals`), nothing is read or
 * written here and `acquired: true` is not said: it is waited for, before each attempt and again around the last look.
 * The wait has no limit. Where the drive is silent to every call, the first read here waits in the same way already.
 * Where only the old removal is late, going on after a limit would give the lock up in exactly the long case, and a
 * refusal after a limit would be an answer the caller does not get today. It ends when the drive answers the removal
 * or fails it.
 */
export async function acquireLock(
  root: string,
  deps: Deps,
  stillMine: () => boolean = () => true,
): Promise<{ acquired: true } | { acquired: false; holder?: LockInfo }> {
  // Attempt twice: if the lock vanishes during the settle window (its holder
  // released it), try once more instead of giving up.
  let last: LockInfo | undefined;
  const settle = deps.settleMs ?? DEFAULT_SETTLE_MS;
  const settled = () => (settle > 0 ? new Promise((r) => setTimeout(r, settle)) : undefined);
  /** This opening has put its own lock in its place: half a lock there now is written over, as before FR-1068. */
  let wrote = false;
  let waited = false;
  const key = await removalKey(root, deps);
  for (let attempt = 0; attempt < 2; attempt++) {
    while (removals.has(key)) await removals.get(key);
    let existing = await readLock(root);
    if (existing === "corrupt" && !wrote && !(await writtenLongAgo(root))) {
      // FR-1068: half a lock, written just now: the rest may be on its way. Waited for once; still half, it stays.
      if (!waited) {
        waited = true;
        await settled();
        existing = await readLock(root);
      }
      if (existing === "corrupt") return { acquired: false };
    }
    if (existing !== null && typeof existing !== "string" && !isOurs(existing, deps)) {
      // Another's lock that the clock calls stale is taken over only when the file system's clock agrees (FR-815).
      if (!isStale(existing, deps)) return { acquired: false, holder: existing };
      if (!deadHere(existing, deps) && !(await writtenLongAgo(root))) {
        // R819 3: written just now: name the holder there now; a lock gone or half there meanwhile goes round again.
        const there = await readLock(root);
        if (there !== null && typeof there !== "string" && !isOurs(there, deps)) return { acquired: false, holder: there };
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
      await writeFileAtomic(lockPath(root), JSON.stringify(mine), { [beforePlace]: () => stillThere(root, existing, wrote) });
      wrote = true;
    } catch (err) {
      if (err instanceof Doubt) {
        // Judged anew; the second time, the one who is there now is named.
        if (err.found === "corrupt") last = undefined;
        else if (err.found && typeof err.found !== "string" && !isOurs(err.found, deps)) last = err.found;
        continue;
      }
      if (NOT_WRITABLE_CODES.has((err as NodeJS.ErrnoException).code ?? "")) {
        throw new LockNotWritableError(root, err);
      }
      throw err;
    }
    // Two devices may take over at once; the last writer wins. Wait, re-read,
    // and only proceed if the lock is still ours.
    await settled();
    // FR-1199 (3): looked at only with no removal of ours under way, and again when one began during the look.
    let after: Found;
    do {
      while (removals.has(key)) await removals.get(key);
      after = await readLock(root);
    } while (removals.has(key));
    if (after === null || typeof after === "string") continue;
    if (!isOurs(after, deps)) return { acquired: false, holder: after };
    return { acquired: true };
  }
  return { acquired: false, ...(last ? { holder: last } : {}) };
}

/** FR-1151: the time by the wall clock and by the one that only goes forward: one may stand still in sleep, the other may be set. */
export interface LockStamp {
  wall: number;
  mono: number;
}
export const lockStamp = (deps: Deps): LockStamp => ({ wall: deps.clock().getTime(), mono: (deps.monotonic ?? (() => performance.now()))() });

export interface Heartbeat {
  /** Stops the timer now; resolves once any in-flight tick has finished. */
  stop(): Promise<void>;
  /** FR-1151: the last good check of the lock is recent by the wall clock and by the monotonic one. Reads nothing. */
  sure(): boolean;
  /** FR-1151: resolves once the lock is surely ours again, or lost (`onLost` was called), or the heartbeat is stopped. */
  confirm(): Promise<void>;
  /** In the middle of a change, without an answer: the change is left to a later opening, so the handle is given up. */
  giveUp(): void;
}

/**
 * Starts the 30 s heartbeat. `onLost(holder)` fires once if the lock now
 * belongs to someone else (holder), or if we could not refresh it for longer
 * than the stale window (holder = null); the heartbeat then stops itself.
 * Across cloud-sync delay this detection is best-effort: another device's
 * lock may arrive late, so a brief window of two writers is possible.
 * `takenAt` (FR-1151): a time before the lock was taken, so that a sleep while it was taken shows too.
 */
export function startHeartbeat(
  root: string,
  deps: Deps,
  onLost?: (holder: LockInfo | null) => void,
  takenAt: LockStamp = lockStamp(deps),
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
  const stamp = () => lockStamp(deps);
  /** By both clocks. A wall clock that went back is no proof. */
  const within = (s: LockStamp, ms: number) => {
    const n = stamp();
    return n.wall >= s.wall && n.wall - s.wall <= ms && n.mono - s.mono <= ms;
  };
  let lastOk = takenAt;
  const sure = () => within(lastOk, LOCK_SURE_MS);
  /**
   * FR-1068: the last look that found a young half lock and nothing else, with no gap since the last good check. While such
   * looks follow one another the computer was awake throughout: the half lock may be written over once it is old. A gap
   * (sleep, a silent drive) ends that, and the check after a gap decides.
   */
  let halfSeen: LockStamp | undefined;
  const watched = () => halfSeen !== undefined && within(halfSeen, LOCK_SURE_MS);
  /** Two minutes since the last good check, by either clock. A wall clock that went back does not make it so: then the other one tells. */
  const overdue = () => {
    const n = stamp();
    return n.wall - lastOk.wall > STALE_MS || n.mono - lastOk.mono > STALE_MS;
  };
  let handle: unknown;
  const stopTimer = () => {
    if (stopped) return;
    stopped = true;
    clear(handle);
  };
  const lose = (holder: LockInfo | null) => {
    if (stopped) return;
    stopTimer();
    onLost?.(holder);
  };
  const limit = () => performance.now() + (deps.lockAnswerMs ?? LOCK_ANSWER_MS);
  /** `p`, or undefined when the drive has not answered by `until` (the call itself cannot be taken back). */
  const answer = async <T>(p: Promise<T>, until: number): Promise<T | undefined> => {
    let t: NodeJS.Timeout | undefined;
    const late = new Promise<undefined>((r) => (t = setTimeout(() => r(undefined), Math.max(0, until - performance.now()))));
    return Promise.race([p, late]).finally(() => clearTimeout(t));
  };
  /** The last call to the drive, while it has not ended. */
  let underWay: Promise<void> | undefined;
  /**
   * `answer` of a call to the drive, begun only when the one before has ended: each call that hangs holds one of the
   * process's few file threads, so on a silent drive only one is ever under way.
   */
  const ask = async <T>(call: () => Promise<T>, until: number): Promise<T | undefined> => {
    const tq = performance.now(); const had = underWay !== undefined;
    if (underWay && !(await answer(underWay.then(() => true), until))) return undefined;
    const ts = performance.now();
    const p = call();
    void p.then(() => {}, () => {}).then(() => process.stderr.write(`TMPDBG   ask waitedPrev=${had ? Math.round(ts - tq) : "-"}ms call=${Math.round(performance.now() - ts)}ms left=${Math.round(until - performance.now())}ms\n`));
    const ended: Promise<void> = p.then(() => {}, () => {}).then(() => {
      if (underWay === ended) underWay = undefined;
    });
    underWay = ended;
    return answer(p, until);
  };
  /**
   * Writes our lock over `seen`, judged ours at `at`, unless something else is there by now, this check was given up, the
   * heartbeat ended, or the computer slept since: another computer's lock is not written over. False: no answer in time.
   */
  const renew = async (seen: Found, next: LockInfo, at: LockStamp, until: number): Promise<boolean> => {
    let givenUp = false;
    const fresh = () => {
      if (stopped || givenUp || !within(at, LOCK_SURE_MS)) throw new Doubt();
    };
    const write = () => writeFileAtomic(lockPath(root), JSON.stringify(next), { [checkWrite]: fresh, [beforePlace]: () => stillThere(root, seen) });
    const done = await ask(() => write().then(() => true), until);
    givenUp = !done;
    return done === true;
  };
  /**
   * FR-1068: half a lock, written just now: perhaps another computer's, still on its way. It says nothing yet, neither that
   * the lock is ours nor that it is lost, and is left as it is. Undefined: no answer in time. A folder that refuses the
   * probe refuses our lock too: not young, so that goes on as a lock that cannot be written.
   */
  const youngHalf = (until: number): Promise<boolean | undefined> => ask(() => writtenLongAgo(root).then((old) => !old, () => false), until);
  /** The lock is another's: lost. True when it was. */
  const foreign = (l: Found | undefined): boolean => {
    if (!l || typeof l === "string" || isOurs(l, deps)) return false;
    lose(l);
    return true;
  };
  const settle = deps.settleMs ?? DEFAULT_SETTLE_MS;
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /** After a renewal: the lock as it is when another opener had time to write its own. */
  const settledRead = async (until: number): Promise<Found | undefined> => {
    if (settle > 0) await pause(settle);
    return ask(() => readOnce(root), until);
  };
  /**
   * FR-1151: the check after a gap. Another computer may have taken the library over, and may have left it again: a
   * lock that is gone is lost too, unless the whole folder is not there (a drive still coming back). A lock still ours
   * is renewed as `acquireLock` takes one: written, waited for, read again, since another opener may be taking it now.
   * What fails is tried again. A drive that does not answer in time leaves the lock in doubt (not `sure`, not lost): the
   * next step or heartbeat asks again. Failures count as loss once the last good check is two minutes old, as ever;
   * half a lock written just now does not (FR-1068): it is no answer either. Nor does one whose growing old was `watched`:
   * the next heartbeat writes over it.
   */
  const recheck = async (): Promise<void> => {
    const until = limit();
    let last: Found = null;
    // Read once each time: this loop is itself the trying again.
    for (let n = 0; n < RECHECKS && !stopped; n++) {
      const at = stamp();
      const l = await ask(() => readOnce(root), until);
      if (stopped || l === undefined || foreign(l)) return;
      last = l;
      if (l === null) {
        const folder = await ask(() => stat(join(root, "library.json")).then(() => true, () => false), until);
        if (stopped || folder === undefined) return;
        if (folder) {
          // Looked at once more: the drive may have come back between the two looks.
          const again = await ask(() => readOnce(root), until);
          if (stopped || again === undefined || foreign(again)) return;
          if (again === null) return lose(null);
        }
      } else if (typeof l !== "string") {
        const done = await renew(l, { ...l, heartbeatAt: new Date(at.wall).toISOString() }, at, until).catch(() => undefined);
        if (stopped || done === false) return;
        if (done) {
          const after = await settledRead(until);
          if (stopped || after === undefined || foreign(after)) return;
          last = after;
          if (after !== null && typeof after !== "string" && within(at, LOCK_SURE_MS)) {
            lastOk = at;
            return;
          }
        }
      }
      if (performance.now() >= until) break;
      await pause(settle > 0 ? 1_000 : 0);
    }
    if (stopped || !overdue()) return;
    if (last === "corrupt" && (watched() || (await youngHalf(limit())) !== false)) return;
    if (!stopped) lose(null);
  };
  const tick = async () => {
    const wasSure = sure();
    if (!wasSure && !watched()) return recheck();
    const at = stamp();
    const until = limit();
    try {
      const l = await ask(() => readLock(root), until);
      if (stopped || foreign(l)) return;
      if (l === undefined) throw new Doubt();
      if (l === "corrupt") {
        const young = await youngHalf(until);
        if (young) halfSeen = at;
        if (young !== false) throw new Doubt();
      } else if (!wasSure) return recheck();
      const base = l === null || typeof l === "string" ? undefined : l;
      const nowIso = deps.clock().toISOString();
      const next: LockInfo = base
        ? { ...base, heartbeatAt: nowIso }
        : { deviceId: deps.deviceId, hostname: deps.hostname, pid: deps.pid, openedAt: nowIso, heartbeatAt: nowIso };
      if (!(await renew(l, next, at, until))) throw new Doubt();
      if (!wasSure) {
        // FR-1068: over a half lock watched growing old. Another opener may have judged it old at the same time.
        const after = await settledRead(until);
        if (stopped || foreign(after)) return;
        if (!after || typeof after === "string" || !within(at, LOCK_SURE_MS)) throw new Doubt();
      }
      lastOk = at;
    } catch (err) {
      if (stopped || (err instanceof Doubt && foreign(err.found))) return;
    }
    if (!stopped && !sure()) await recheck();
  };
  // The callback returns the tick promise so tests can await it.
  const run = (): Promise<void> | undefined => {
    if (stopped || inflight) return;
    inflight = tick().finally(() => {
      inflight = undefined;
    });
    return inflight;
  };
  handle = set(run as () => void, HEARTBEAT_MS);
  return {
    async stop() {
      stopTimer();
      await inflight;
    },
    sure,
    async confirm() {
      // One check, with one limit, whether it joins a heartbeat that runs or begins its own.
      if (!stopped && !sure()) { const t0 = performance.now(); const joined = inflight !== undefined; await answer(Promise.resolve(inflight ?? run()), limit()); process.stderr.write(`TMPDBG confirm ${Math.round(performance.now() - t0)}ms joined=${joined} sure=${sure()} stopped=${stopped} @${Math.round(performance.now())} ${(new Error().stack ?? '').split('\n').slice(2, 9).map((l) => l.trim().replace(/\(?file:.*\/src\//, '(')).join(' < ')}\n`); }
    },
    giveUp() {
      lose(null);
    },
  };
}

/**
 * FR-1188: waits for `release`, the giving back of a lock, for as long as a check of the lock waits for the drive's answers
 * and no longer. It goes on by itself after that; an error that comes only then is nobody's any more.
 */
export async function withinLockAnswer(release: Promise<void>, deps: Deps): Promise<void> {
  let t: NodeJS.Timeout | undefined;
  const late = new Promise<void>((r) => (t = setTimeout(r, deps.lockAnswerMs ?? LOCK_ANSWER_MS)));
  await Promise.race([release, late]).finally(() => clearTimeout(t));
}

/**
 * Removes the lock only if it is still ours, and (FR-975) `free` says that no newer opening of this process relies on it.
 * FR-1199 (3): the removal is entered in `removals` in the same step in which it is handed to the drive, directly after
 * `free` was asked, and stays there until it has ended; a take by this process waits for it. The key is worked out
 * before the lock is read, so that nothing lies between `free` and the removal. What the caller gets is as before.
 */
export async function releaseLock(root: string, deps: Deps, free: () => boolean = () => true): Promise<void> {
  const key = await removalKey(root, deps);
  const l = await readLock(root);
  if (l === null || typeof l === "string" || !isOurs(l, deps) || !free()) return;
  // Begun here and now (up to the call's own first wait); a throw of the call itself becomes its failure.
  // No `await` may come between `free`, this call and `removals.set` below: a take could look at the map in that gap.
  const removal = (async () => unlink(lockPath(root)))();
  const earlier = removals.get(key);
  const ended: Promise<void> = Promise.allSettled([earlier, removal]).then(() => {
    if (removals.get(key) === ended) removals.delete(key);
  });
  removals.set(key, ended);
  try {
    await removal;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
}
