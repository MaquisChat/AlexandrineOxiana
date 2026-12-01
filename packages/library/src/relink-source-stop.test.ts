/**
 * R778 I2 (FR-789, FR-780, FR-783): a relink copies a missing file back from a folder OUTSIDE the library, in a turn of
 * the library-wide write queue. That copy obeys the queue's rules for a drive that stops answering, as an attach's copy
 * does: once a stop has been asked (a lock with a key, the library's close, "Stop waiting"), it is given up after the
 * source has given nothing for SOURCE_STALL_MS; before any stop nothing is given up; a source that answers, however
 * slowly, is never cut; and after SOURCE_STALL_MS of silence the repo's `sourceWait()` says it. A relink let go this way
 * says "The folder did not answer. Try again when it is reachable." for the file, copies nothing and leaves nothing.
 *
 * No real stalled drive and no real timer: the copy is held at the seam `sourceTest.before("copy")` or reads a FIFO; the
 * stall limit runs on a manual `sourceTest.clock`, the silence on a virtual `sourceTest.waitClock`. Every hold is
 * released when the test ends and before `afterEach` closes anything (R706).
 */
import { execFileSync } from "node:child_process";
import { mkdir, open, readFile, readdir, rename, stat, unlink, writeFile, type FileHandle } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Project } from "@ao/core";
import { FOLDER_NOT_ANSWERING_TEXT } from "@ao/shared";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { OPEN_GOV, addSource, makeKit, makeProject, scratchFile, walk, type Kit } from "./export/test-kit.js";
import { SOURCE_STALL_MS, sourceReadsOutstandingUnder, sourceTest, type SourceClock, type WaitClock } from "./fs/source-stop.js";
import { relinkMissing, relinkSeams, type RelinkResult } from "./reconnect.js";
import type { SourceWait } from "./repo/state.js";

const posix = process.platform !== "win32";

/** A clock whose armed timers run only on `fire()`. */
function manualClock(): SourceClock & { fire(): void; armed(): number } {
  const timers = new Map<number, () => void>();
  let n = 0;
  return {
    setTimeout(fn) {
      timers.set(++n, fn);
      return n;
    },
    clearTimeout(h) {
      timers.delete(h as number);
    },
    fire() {
      const fns = [...timers.values()];
      timers.clear();
      for (const f of fns) f();
    },
    armed: () => timers.size,
  };
}

/** A clock with virtual time: `advance(ms)` moves `now()` and runs every timer whose time has come, in order. */
function virtualClock(): WaitClock & { advance(ms: number): void; armed(): number } {
  let now = 0;
  let n = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    setTimeout(fn, ms) {
      timers.set(++n, { at: now + ms, fn });
      return n;
    },
    clearTimeout(h) {
      timers.delete(h as number);
    },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = Math.max(now, due[1].at);
        due[1].fn();
      }
      now = end;
    },
    armed: () => timers.size,
  };
}

let kit: Kit;
let clock: ReturnType<typeof manualClock>;
let wclock: ReturnType<typeof virtualClock>;
let calls: Array<[SourceWait | undefined, "given-up" | undefined]>;
const letGoBeforeClose: Array<() => void> = [];

beforeEach(async () => {
  kit = await makeKit("ao-relink-stop-");
  clock = manualClock();
  wclock = virtualClock();
  sourceTest.clock = clock;
  sourceTest.waitClock = wclock;
  calls = [];
  const off = kit.repo.onSourceWait((w, ended) => calls.push([w, ended]));
  onTestFinished(off);
});
afterEach(async () => {
  for (const r of letGoBeforeClose.splice(0)) r();
  relinkSeams.beforeCopy = undefined;
  await sourceReadsOutstandingUnder(kit.tmp);
  sourceTest.before = undefined;
  sourceTest.clock = undefined;
  sourceTest.waitClock = undefined;
  await kit.close();
});

/** Holds the copy of `path` at the seam: `reached` once it waits there; released at the test's end, before any close. */
function holdCopyOf(path: string): { reached: Promise<void>; release: () => void; released: () => boolean } {
  let release!: () => void;
  let wasReleased = false;
  const gate = new Promise<void>((r) => (release = () => ((wasReleased = true), r())));
  let reach!: () => void;
  const reached = new Promise<void>((r) => (reach = r));
  sourceTest.before = async (st, p) => {
    if (st !== "copy" || p !== path) return;
    reach();
    await gate;
  };
  onTestFinished(() => release());
  letGoBeforeClose.push(() => release());
  return { reached, release: () => release(), released: () => wasReleased };
}

/** Rejects (a failure bound only) if `p` does not settle within `ms`. */
async function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([p, new Promise<never>((_, rej) => (t = setTimeout(() => rej(new Error(`${what} did not happen within ${ms} ms`)), ms)))]);
  } finally {
    clearTimeout(t);
  }
}

/** Waits (bounded, a failure bound only) until `cond` holds. */
async function until(cond: () => boolean | Promise<boolean>, what: string, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

const turns = async (n = 3) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};
const settledFlag = (p: Promise<unknown>) => {
  const s = { settled: false };
  p.then(
    () => (s.settled = true),
    () => (s.settled = true),
  );
  return s;
};
const noTemp = (paths: string[]) => paths.filter((x) => /\.tmp-/.test(x));
const lastCall = () => calls[calls.length - 1];

/** A source of `p` whose only file is then removed from the library; a copy of it waits in `<tmp>/Found`. */
async function missingFile(p: Project, content = "%PDF-1.4 a paper to relink\n"): Promise<{ path: string; target: string; found: string; content: Buffer }> {
  const sf = await addSource(kit, p, { title: "To relink", files: [{ path: await scratchFile(kit, "paper.pdf", content), role: "original", handling: "copy" }] });
  const path = sf.assets[0]!.path;
  const target = join(kit.lib.root, path);
  const bytes = await readFile(target);
  await unlink(target);
  const found = join(kit.tmp, "Found", "copy.pdf");
  await mkdir(dirname(found), { recursive: true });
  await writeFile(found, bytes);
  return { path, target, found, content: bytes };
}

const relink = () => relinkMissing(kit.lib, join(kit.tmp, "Found"), kit.repo, { keyRing: kit.ring });
const letGo = (path: string): Partial<RelinkResult> => ({ relinked: 0, stillMissing: 1, relinkedPaths: [], skipped: [], warnings: [`${path}: ${FOLDER_NOT_ANSWERING_TEXT}`] });

/** Nothing of the relink is left: no file at the target, no temporary file anywhere in the library, no mark. */
async function nothingLeft(p: Project, target: string): Promise<void> {
  await expect(stat(target)).rejects.toMatchObject({ code: "ENOENT" });
  expect(noTemp(await walk(kit.lib.root))).toEqual([]);
  expect(await readdir(join(kit.lib.root, kit.repo.getProject(p.id).folder, "attention")).catch(() => [] as string[])).toEqual([]);
}

describe("R778 I2: a relink's copy obeys the write queue's rules for a drive that stops answering", () => {
  it("a lock asked while a relink's copy is held arms the stall rule; once it fires the lock completes and the relink says the folder did not answer, with nothing copied or left", async () => {
    const a = await makeProject(kit, OPEN_GOV);
    const b = await makeProject(kit, OPEN_GOV, true);
    const m = await missingFile(a);
    const hold = holdCopyOf(m.found);
    const running = relink();
    await within(hold.reached, 10_000, "the relink's copy to reach the seam");
    expect(clock.armed()).toBe(0); // no limit before a stop
    const locking = kit.repo.lockProject(b.id);
    const s = settledFlag(locking);
    await turns();
    expect(s.settled).toBe(false); // the lock waits for the turn in progress ...
    expect(clock.armed()).toBe(1); // ... whose copy now has a limit
    clock.fire();
    await within(locking, 10_000, "the lock");
    expect(kit.repo.isUnlocked(b.id)).toBe(false);
    expect(await within(running, 10_000, "the relink")).toMatchObject(letGo(m.path));
    expect(hold.released()).toBe(false); // let go while its read is still held
    await nothingLeft(a, m.target);
  });

  it("the library's close while a relink's copy is held returns once the stall rule fires; the relink copies nothing and leaves nothing", async () => {
    const a = await makeProject(kit, OPEN_GOV);
    const m = await missingFile(a);
    const hold = holdCopyOf(m.found);
    const running = relink();
    await within(hold.reached, 10_000, "the relink's copy to reach the seam");
    const closing = kit.lib.close();
    const s = settledFlag(closing);
    await turns();
    expect(s.settled).toBe(false);
    expect(clock.armed()).toBe(1);
    clock.fire();
    await within(closing, 10_000, "the close");
    expect(await within(running, 10_000, "the relink")).toMatchObject(letGo(m.path));
    expect(hold.released()).toBe(false);
    await expect(stat(m.target)).rejects.toMatchObject({ code: "ENOENT" });
    expect(noTemp(await walk(kit.lib.root))).toEqual([]);
  });

  it("after SOURCE_STALL_MS of silence the relink's wait is the repo's sourceWait(); 'Stop waiting' ends it, and the relink says the folder did not answer", async () => {
    const a = await makeProject(kit, OPEN_GOV);
    const m = await missingFile(a);
    const hold = holdCopyOf(m.found);
    const running = relink();
    await within(hold.reached, 10_000, "the relink's copy to reach the seam");
    wclock.advance(SOURCE_STALL_MS - 1);
    expect(calls).toEqual([]);
    expect(kit.repo.sourceWait()).toBeUndefined();
    wclock.advance(1);
    expect(calls).toHaveLength(1);
    const w = calls[0]![0]!;
    expect(w).toMatchObject({ projectId: a.id, path: m.found, stopping: false });
    expect(kit.repo.sourceWait()).toEqual(w);
    expect(clock.armed()).toBe(0); // reported, and still nothing given up: no stop was asked
    expect(kit.repo.stopSourceWait(w.id)).toBe(true);
    expect(kit.repo.sourceWait()).toMatchObject({ id: w.id, stopping: true });
    expect(clock.armed()).toBe(1);
    clock.fire(); // already silent for the limit: let go at once
    expect(await within(running, 10_000, "the relink")).toMatchObject(letGo(m.path));
    expect(lastCall()).toEqual([undefined, "given-up"]);
    expect(kit.repo.sourceWait()).toBeUndefined();
    expect(hold.released()).toBe(false);
    await nothingLeft(a, m.target);
  });

  it("a lock asked in the relink's turn before its copy lets go at once: nothing of the file is read, no limit runs, and the lock completes", async () => {
    const a = await makeProject(kit, OPEN_GOV);
    const b = await makeProject(kit, OPEN_GOV, true);
    const m = await missingFile(a);
    let read = false;
    sourceTest.before = async (_st, p) => {
      if (p === m.found) read = true;
    };
    let locking: Promise<void> | undefined;
    relinkSeams.beforeCopy = async () => {
      locking = kit.repo.lockProject(b.id);
    };
    expect(await within(relink(), 10_000, "the relink")).toMatchObject(letGo(m.path));
    await within(locking!, 10_000, "the lock");
    expect(kit.repo.isUnlocked(b.id)).toBe(false);
    expect(read).toBe(false);
    expect(clock.armed()).toBe(0);
    await nothingLeft(a, m.target);
  });

  it("a copy let go because its own (encrypted) project was locked is 'project-locked', as before", async () => {
    const a = await makeProject(kit, OPEN_GOV, true);
    const m = await missingFile(a);
    const hold = holdCopyOf(m.found);
    const running = relink();
    await within(hold.reached, 10_000, "the relink's copy to reach the seam");
    const locking = kit.repo.lockProject(a.id);
    await turns();
    expect(clock.armed()).toBe(1);
    clock.fire();
    await within(locking, 10_000, "the lock");
    expect(await within(running, 10_000, "the relink")).toMatchObject({ relinked: 0, stillMissing: 1, skipped: [{ path: m.path, reason: "project-locked" }], warnings: [] });
    expect(hold.released()).toBe(false);
    await expect(stat(m.target)).rejects.toMatchObject({ code: "ENOENT" });
    expect(noTemp(await walk(kit.lib.root))).toEqual([]);
  });

  it.skipIf(!posix)("a source that keeps answering slowly is never cut, even with a lock asked: the file is relinked and the lock completes after", async () => {
    // Both the stall limit and the silence on one virtual clock, so that time passes for both alike.
    sourceTest.clock = wclock;
    const a = await makeProject(kit, OPEN_GOV);
    const b = await makeProject(kit, OPEN_GOV, true);
    const pieces = Array.from({ length: 6 }, (_, i) => `piece ${i} of a paper read slowly\n`.repeat(40));
    const m = await missingFile(a, pieces.join(""));
    // Matched by its content, then read through a FIFO: each piece arrives only when the test writes it.
    let fifoReady!: () => void;
    const swapped = new Promise<void>((r) => (fifoReady = r));
    relinkSeams.beforeCopy = async (src) => {
      await rename(src, `${src}.matched`);
      execFileSync("mkfifo", [src]);
      fifoReady();
    };
    const running = relink();
    await within(swapped, 10_000, "the copy to begin");
    const w: FileHandle = await open(m.found, "w");
    let closed = false;
    const closeWriter = async () => {
      if (closed) return;
      closed = true;
      await w.close().catch(() => {});
    };
    onTestFinished(closeWriter);
    letGoBeforeClose.push(() => void closeWriter());
    const locking = kit.repo.lockProject(b.id);
    const s = settledFlag(locking);
    const dir = dirname(m.target);
    const copiedSoFar = async () => {
      const names = (await readdir(dir)).filter((n) => /\.tmp-/u.test(n));
      let n = 0;
      for (const x of names) n += (await stat(join(dir, x))).size;
      return n;
    };
    let sent = 0;
    for (const piece of pieces) {
      wclock.advance(29_000);
      expect(calls).toEqual([]);
      const bytes = Buffer.from(piece);
      await w.write(bytes);
      sent += bytes.length;
      await until(async () => (await copiedSoFar()) >= sent, "the piece to be copied");
      await turns();
    }
    expect(s.settled).toBe(false); // the lock waits for the answering copy
    await closeWriter();
    const r = await within(running, 10_000, "the relink");
    expect(r).toMatchObject({ relinked: 1, stillMissing: 0, relinkedPaths: [m.path], skipped: [], warnings: [] });
    expect((await readFile(m.target)).equals(m.content)).toBe(true);
    await within(locking, 10_000, "the lock");
    expect(kit.repo.isUnlocked(b.id)).toBe(false);
    expect(calls).toEqual([]);
  }, 60_000);
});
