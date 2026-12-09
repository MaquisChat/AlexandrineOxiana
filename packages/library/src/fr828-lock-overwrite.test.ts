/**
 * FR-828 Part 0 (Ruling R882): after "Lock project", the working copies of that project's jobs are OVERWRITTEN WITH
 * ZEROS, not only deleted (design-FR828R882.md with the judge's changes and the coordinator's rulings P0-1 to P0-8).
 *
 * At the lock, before the names are removed, the engine opens the folder's files (largest first, under the caps), then
 * removes the names as before, and 2 seconds after the lock writes zeros through the open descriptors (into files no
 * name reaches) and closes them. A destruction in the same project waits for that (at most 2 seconds, then fails once
 * with the general sentence, nothing changed). The lock's own answer never waits for it.
 *
 * "Held" below: a READ descriptor the test opens on a file before the lock. "Reads zeros": its size is above 0 and every
 * byte over that size is 0 (B21). Every descriptor and process a test makes is ended by the test; after each test the
 * registry of held copies is empty (checked loudly).
 */
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readSync, readdirSync, readlinkSync, rmSync, statSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOCK_HOLD_CAP_PER_FOLDER, LOCK_HOLD_CAP_TOTAL, entryCount, heldCount, holdRemoveAndOwn, lockOverwriteSeams, overwritesSettled, type LockOverwriteMeta } from "./lock-overwrites.js";

let scratch: string;
const opened: number[] = [];
const lines: string[] = [];
/** Releases of `beforeFill` holds a test made (released in afterEach so that no fill is left waiting). */
const holds: Array<() => void> = [];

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
/** B21: zeros only, over a length above 0. */
const zeros = (fd: number) => {
  const b = readAll(fd);
  return b.length > 0 && b.every((x) => x === 0);
};
const readFd = (p: string) => {
  const fd = openSync(p, "r");
  opened.push(fd);
  return fd;
};
/** Whether this system lists a process's descriptors under /proc (the checks that read them run only there). */
const linux = process.platform === "linux";
/** The descriptors of this process that point at the file with inode `ino` (any name, or none). Linux only. */
function fdsOn(ino: bigint): number[] {
  const out: number[] = [];
  for (const n of readdirSync("/proc/self/fd")) {
    try {
      if (statSync(`/proc/self/fd/${n}`, { bigint: true }).ino === ino) out.push(Number(n));
    } catch {
      // the listing's own descriptor, closed meanwhile
    }
  }
  return out;
}
const inoOf = (p: string) => statSync(p, { bigint: true }).ino;

async function until(fn: () => boolean | Promise<boolean>, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}
/** `p`, or "late" when it has not settled within `ms` (a wait that never ends then fails by assertion). */
const within = <T>(p: Promise<T>, ms: number): Promise<T | "late"> => Promise.race([p, new Promise<"late">((r) => setTimeout(() => r("late"), ms))]);

/** Holds every fill at its start until the returned release is called. */
function holdFills(): { release: () => void; calls: Array<{ fd: number; at: number }> } {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  holds.push(release);
  const calls: Array<{ fd: number; at: number }> = [];
  lockOverwriteSeams.beforeFill = async (fd) => {
    calls.push({ fd, at: Date.now() });
    await gate;
  };
  return { release, calls };
}

/** A work folder with `n` files (`name-i`, content `MARK-i` repeated `size` times). */
function folder(name: string, n: number, size = 10): { path: string; files: string[] } {
  const path = join(scratch, name);
  mkdirSync(path, { recursive: true });
  const files: string[] = [];
  for (let i = 0; i < n; i++) {
    const f = join(path, `f-${i}`);
    writeFileSync(f, `MARK-${i};`.repeat(size));
    files.push(f);
  }
  return { path, files };
}
const removal = (p: string) => () => rmSync(p, { recursive: true, force: true });
const meta = (projectId: string, over: Partial<LockOverwriteMeta> = {}): LockOverwriteMeta => ({ root: scratch, projectId, at: Date.now(), boundMs: 300, ...over });

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "ao-fr828-lockow-"));
  lockOverwriteSeams.log = (l) => void lines.push(l);
});

afterEach(async () => {
  for (const r of holds.splice(0)) r();
  lockOverwriteSeams.beforeFill = undefined;
  lockOverwriteSeams.onHold = undefined;
  lockOverwriteSeams.capPerFolder = undefined;
  lockOverwriteSeams.capTotal = undefined;
  // Every entry a test made has ended (zeroed or counted, its descriptors closed); a test that leaves one fails here.
  const left = await within(until(() => entryCount() === 0 && heldCount() === 0, 10_000), 11_000).catch(() => "late");
  lockOverwriteSeams.log = undefined;
  lines.length = 0;
  for (const fd of opened.splice(0)) {
    try {
      closeSync(fd);
    } catch {
      // closed by the test
    }
  }
  await rm(scratch, { recursive: true, force: true });
  if (left === "late") throw new Error(`the lock-overwrite registry was not empty after the test: ${entryCount()} entries, ${heldCount()} descriptors`);
});

describe("FR-828 Part 0: lock-overwrites (the one call that holds, removes and owns)", () => {
  it("the caps are 64 descriptors for one folder and 512 for the process (P0-3)", () => {
    expect(LOCK_HOLD_CAP_PER_FOLDER).toBe(64);
    expect(LOCK_HOLD_CAP_TOTAL).toBe(512);
  });

  it("opens before the removal, the names go in the same call, the zeros come at `at + bound` and not before; then every descriptor is closed", async () => {
    const { path, files } = folder("w", 2);
    const readers = files.map(readFd);
    const seenAtHold: boolean[] = [];
    lockOverwriteSeams.onHold = () => void seenAtHold.push(files.every((f) => existsSync(f)));
    const at = Date.now();
    holdRemoveAndOwn(path, removal(path), meta("P1", { at, boundMs: 400 }));
    expect(seenAtHold).toEqual([true]); // the opens came while the names were still there
    expect(existsSync(path)).toBe(false); // the names are gone when the call returns
    expect(heldCount()).toBe(2);
    expect(entryCount()).toBe(1);
    await new Promise((r) => setTimeout(r, 150));
    expect(readers.map((fd) => readAll(fd).toString().startsWith("MARK-"))).toEqual([true, true]); // not zeroed inside the lock
    expect(await overwritesSettled("P1", Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(Date.now() - at).toBeGreaterThanOrEqual(395);
    expect(readers.map(zeros)).toEqual([true, true]);
    expect(heldCount()).toBe(0);
    expect(entryCount()).toBe(0);
    expect(lines).toEqual([]); // nothing to report: every copy held and zeroed
  });

  it("the hold throws (a seam): the names STILL go, every descriptor it opened is closed, nothing is registered; one line counts them", async () => {
    const { path, files } = folder("w", 3);
    const inos = files.map(inoOf);
    lockOverwriteSeams.onHold = () => {
      throw new Error("a hold that fails");
    };
    expect(() => holdRemoveAndOwn(path, removal(path), meta("P1"))).not.toThrow();
    expect(existsSync(path)).toBe(false);
    expect(heldCount()).toBe(0);
    expect(entryCount()).toBe(0);
    if (linux) expect(inos.flatMap(fdsOn)).toEqual([]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/\b3\b/);
  });

  it("the removal throws: the call does not throw; files that keep their names are never written (counted as not zeroed)", async () => {
    const { path, files } = folder("w", 2);
    expect(() =>
      holdRemoveAndOwn(
        path,
        () => {
          throw new Error("a removal that fails");
        },
        meta("P1", { at: Date.now() - 300 }),
      ),
    ).not.toThrow();
    expect(await overwritesSettled("P1", Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(files.map((f) => readAll(readFd(f)).toString().startsWith("MARK-"))).toEqual([true, true]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/\b2\b/);
  });

  it("the per-process cap: with 10 in all and 8 per folder, a second folder's lock holds only 2 while the first's are held; the rest only deleted, counted", async () => {
    lockOverwriteSeams.capPerFolder = 8;
    lockOverwriteSeams.capTotal = 10;
    const h = holdFills();
    const a = folder("a", 8);
    const b = folder("b", 8);
    holdRemoveAndOwn(a.path, removal(a.path), meta("PA", { at: Date.now() - 300 }));
    expect(heldCount()).toBe(8);
    holdRemoveAndOwn(b.path, removal(b.path), meta("PB", { at: Date.now() - 300 }));
    expect(heldCount()).toBe(10);
    expect(existsSync(a.path) || existsSync(b.path)).toBe(false);
    h.release();
    await overwritesSettled("PA", Date.now() + 5_000);
    await overwritesSettled("PB", Date.now() + 5_000);
    expect(heldCount()).toBe(0);
    expect(lines).toHaveLength(1); // only the second folder had copies it could not hold
    expect(lines[0]).toMatch(/\b6\b/);
  });

  it("P0-4: the line holds numbers only: no path, no file name, no project id", async () => {
    lockOverwriteSeams.capPerFolder = 1;
    const { path, files } = folder("w-secret-folder-name", 3);
    holdRemoveAndOwn(path, removal(path), meta("PROJ-ID-77", { at: Date.now() - 300 }));
    await overwritesSettled("PROJ-ID-77", Date.now() + 5_000);
    expect(lines).toHaveLength(1);
    const line = lines[0]!;
    expect(line).not.toMatch(/[/\\]/);
    expect(line).not.toContain("secret");
    expect(line).not.toContain("PROJ-ID-77");
    for (const f of files) expect(line).not.toContain(f.slice(f.lastIndexOf("/") + 1));
    expect(line).toMatch(/\b2\b/);
  });

  it("without the seam, the line goes to the service's standard error (the app's log), one line", async () => {
    lockOverwriteSeams.log = undefined;
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      lockOverwriteSeams.capPerFolder = 0;
      const { path } = folder("w", 2);
      holdRemoveAndOwn(path, removal(path), meta("P1"));
      const ours = write.mock.calls.map((c) => String(c[0])).filter((l) => /\b2\b/.test(l));
      expect(ours).toHaveLength(1);
      expect(ours[0]!.endsWith("\n")).toBe(true);
      expect(ours[0]!.trimEnd()).not.toContain("\n");
    } finally {
      write.mockRestore();
    }
  });

  it("P0-8: the wait is keyed by the project's id alone: another root's entry of the same id is waited for; another project's is not; bounded", async () => {
    const h = holdFills();
    const other = join(scratch, "elsewhere");
    const a = folder("a", 1);
    holdRemoveAndOwn(a.path, removal(a.path), meta("SAME", { root: other, at: Date.now() - 300 }));
    await until(() => h.calls.length === 1, 3_000).catch(() => {});
    expect(h.calls).toHaveLength(1);
    const t0 = Date.now();
    expect(await overwritesSettled("ANOTHER", Date.now() + 1_000)).toEqual({ pending: 0 });
    expect(Date.now() - t0).toBeLessThan(200);
    const t1 = Date.now();
    expect(await overwritesSettled("SAME", Date.now() + 400)).toEqual({ pending: 1 });
    expect(Date.now() - t1).toBeGreaterThanOrEqual(390);
    expect(Date.now() - t1).toBeLessThan(2_000);
    h.release();
    expect(await overwritesSettled("SAME", Date.now() + 5_000)).toEqual({ pending: 0 });
  });

  it("an entry not yet started counts as pending (its zeroing waits for its bound, not for the waiter)", async () => {
    const a = folder("a", 1);
    const reader = readFd(a.files[0]!);
    holdRemoveAndOwn(a.path, removal(a.path), meta("P1", { boundMs: 1_000 }));
    expect(await overwritesSettled("P1", Date.now() + 200)).toEqual({ pending: 1 });
    expect(readAll(reader).toString().startsWith("MARK-")).toBe(true);
    expect(await overwritesSettled("P1", Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(zeros(reader)).toBe(true);
  });

  it("the close's drain starts what has not started, waits at most the bound, and the zeroing goes on after it (descriptors never closed unzeroed)", async () => {
    const drains: Array<() => Promise<void>> = [];
    const watchClose = (d: () => Promise<void>) => void drains.push(d);
    const h = holdFills();
    const a = folder("a", 2);
    const readers = a.files.map(readFd);
    holdRemoveAndOwn(a.path, removal(a.path), meta("P1", { boundMs: 600, at: Date.now() + 60_000, watchClose }));
    expect(drains).toHaveLength(1);
    const t0 = Date.now();
    await drains[0]!();
    const took = Date.now() - t0;
    expect(h.calls.length).toBe(1); // started by the drain, long before its own time
    expect(took).toBeGreaterThanOrEqual(590);
    expect(took).toBeLessThan(600 + 1_000);
    expect(heldCount()).toBe(2); // not closed by the drain
    h.release();
    expect(await overwritesSettled("P1", Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(readers.map(zeros)).toEqual([true, true]);
  });

  it("a fill that fails on one file goes on with the others and closes every descriptor (the failure counted in one line)", async () => {
    const a = folder("a", 3);
    const inos = a.files.map(inoOf);
    const readers = a.files.map(readFd);
    let n = 0;
    const failedFd: number[] = [];
    lockOverwriteSeams.beforeFill = async (fd) => {
      if (++n === 2) {
        failedFd.push(fd);
        throw new Error("an I/O error");
      }
    };
    holdRemoveAndOwn(a.path, removal(a.path), meta("P1", { at: Date.now() - 300 }));
    expect(await overwritesSettled("P1", Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(readers.map(zeros).filter(Boolean)).toHaveLength(2);
    expect(heldCount()).toBe(0);
    if (linux) expect(inos.map((i) => fdsOn(i).length)).toEqual([1, 1, 1]); // only the test's own readers are left
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/\b1\b/);
  });
});
