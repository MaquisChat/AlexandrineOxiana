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
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, fstatSync, ftruncateSync, linkSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuditEvent, Project, SourceFile } from "@ao/core";
import { OPEN_GOV, PASS, addSource, auditEvents, makeKit, makeProject, scratchFile, type Kit } from "./export/test-kit.js";
import { acquireSlot, resetSlotsForTest, type JobProcess, type JobProcessExit, type JobProcessLauncher, type OneJobEvent } from "./job-process.js";
import { LOCK_HOLD_CAP_PER_FOLDER, LOCK_HOLD_CAP_TOTAL, entryCount, heldCount, holdRemoveAndOwn, lockOverwriteSeams, overwritesSettled, type LockOverwriteMeta } from "./lock-overwrites.js";
import { ProjectLockedError } from "./repo/errors.js";
import { encryptBytes } from "./repo/io.js";
import { DestroyPlanStaleError } from "./repo/errors.js";
import { projectDataKey } from "./repo/repo.js";
import { destroyRaw, listDestructions, retentionSeams } from "./retention.js";
import { LOCK_CANCEL_BOUND_MS, WorkerClient, WorkerJobError, type WorkerJob } from "./worker-client.js";
import { ownTempPlace, type OwnTempPlace } from "./working-copies-testing.js";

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
const ZERO_CHUNK = Buffer.alloc(1024 * 1024);
/** B21: zeros only, over a length above 0 (read through the held descriptor in 1 MB pieces). */
const zeros = (fd: number) => {
  const size = fstatSync(fd).size;
  if (size === 0) return false;
  const buf = Buffer.alloc(Math.min(size, ZERO_CHUNK.length));
  for (let off = 0; off < size; ) {
    const n = readSync(fd, buf, 0, Math.min(buf.length, size - off), off);
    if (n === 0 || !buf.subarray(0, n).equals(ZERO_CHUNK.subarray(0, n))) return false;
    off += n;
  }
  return true;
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

afterEach(async (ctx) => {
  for (const r of holds.splice(0)) r();
  lockOverwriteSeams.beforeFill = undefined;
  lockOverwriteSeams.onHold = undefined;
  lockOverwriteSeams.capPerFolder = undefined;
  lockOverwriteSeams.capTotal = undefined;
  lockOverwriteSeams.freeSpace = undefined;
  // Every entry a test made has ended (zeroed or counted, its descriptors closed); a test that leaves one fails here,
  // by its own name, after the registry has been settled (so that the tests after it start clean).
  const left = await within(until(() => entryCount() === 0 && heldCount() === 0, 10_000), 11_000).catch(() => "late");
  const leak = left === "late" ? `the test "${ctx.task.name}" left the lock-overwrite registry not empty: ${entryCount()} entries, ${heldCount()} descriptors` : undefined;
  if (leak) lockOverwriteSeams.settle();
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
  if (leak) throw new Error(leak);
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

  describe("FR-891: a file the hold did not hold and the removal LEFT under its name is not counted as deleted", () => {
    const ONE = "A lock deleted 1 working files of a job without overwriting them, and 0 overwrites of working files failed (FR-828).";
    /** `f-0` gets a second name outside the work folder: the guarded open refuses it (never held), and its inode stays alive. */
    function refusedFirst(): { path: string; files: string[] } {
      const w = folder("w", 2);
      linkSync(w.files[0]!, join(scratch, "second-name"));
      return w;
    }
    /** A removal that fails part-way: `f-1`'s name goes, then it throws (the refused `f-0` keeps its name). */
    const partWay = (files: string[]) => () => {
      rmSync(files[1]!, { force: true });
      throw new Error("a removal that fails part-way");
    };

    it("a removal that fails part-way: the refused file is still there, so no line; the other file is zeroed; nothing stays held", async () => {
      const { path, files } = refusedFirst();
      const other = readFd(files[1]!);
      expect(() => holdRemoveAndOwn(path, partWay(files), meta("P1", { at: Date.now() - 300 }))).not.toThrow();
      expect(heldCount()).toBe(1);
      expect(await overwritesSettled("P1", Date.now() + 5_000)).toEqual({ pending: 0 });
      expect(lines).toEqual([]);
      expect(readFileSync(files[0]!, "utf8")).toBe("MARK-0;".repeat(10));
      expect(existsSync(files[1]!)).toBe(false);
      expect(zeros(other)).toBe(true);
      expect(heldCount()).toBe(0);
      expect(entryCount()).toBe(0);
    });

    it("the refused file lies in a SUB-FOLDER of the work folder and the removal fails at once: still there, so no line (the folder compared is the work folder)", async () => {
      const path = join(scratch, "w");
      mkdirSync(join(path, "in"), { recursive: true });
      const file = join(path, "in", "copy");
      writeFileSync(file, "MARK-IN;".repeat(10));
      linkSync(file, join(scratch, "second-name"));
      const fails = () => {
        throw new Error("a removal that fails at once");
      };
      expect(() => holdRemoveAndOwn(path, fails, meta("P1", { at: Date.now() - 300 }))).not.toThrow();
      expect(await overwritesSettled("P1", Date.now() + 5_000)).toEqual({ pending: 0 });
      expect(lines).toEqual([]);
      expect(readFileSync(file, "utf8")).toBe("MARK-IN;".repeat(10));
      expect(heldCount()).toBe(0);
      expect(entryCount()).toBe(0);
    });

    it("the same folder held twice with a removal that fails both times (the owner's second hold): still no line", async () => {
      const { path, files } = refusedFirst();
      const other = readFd(files[1]!);
      holdRemoveAndOwn(path, partWay(files), meta("P1", { at: Date.now() - 300 }));
      holdRemoveAndOwn(path, partWay(files), meta("P1", { at: Date.now() - 300 }));
      expect(await overwritesSettled("P1", Date.now() + 5_000)).toEqual({ pending: 0 });
      expect(lines).toEqual([]);
      expect(readFileSync(files[0]!, "utf8")).toBe("MARK-0;".repeat(10));
      expect(zeros(other)).toBe(true);
      expect(heldCount()).toBe(0);
      expect(entryCount()).toBe(0);
    });

    it("a removal that does not throw but leaves a file (over the cap, not refused): only the file that went is counted", () => {
      lockOverwriteSeams.capPerFolder = 0;
      const { path, files } = folder("w", 2);
      holdRemoveAndOwn(path, () => unlinkSync(files[1]!), meta("P1"));
      expect(lines).toEqual([ONE]);
      expect(readFileSync(files[0]!, "utf8")).toBe("MARK-0;".repeat(10));
      expect(heldCount()).toBe(0);
      expect(entryCount()).toBe(0);
    });

    it("the list of files not held is kept when the hold's seam throws: a file the removal left is still not counted", () => {
      lockOverwriteSeams.capPerFolder = 0;
      const { path, files } = folder("w", 2);
      lockOverwriteSeams.onHold = () => {
        throw new Error("a hold that fails");
      };
      expect(() => holdRemoveAndOwn(path, () => unlinkSync(files[1]!), meta("P1"))).not.toThrow();
      expect(lines).toEqual([ONE]);
    });

    it("guard: the refused file's name really goes (the removal works): it is counted, one line of 1", async () => {
      const { path, files } = refusedFirst();
      const other = readFd(files[1]!);
      holdRemoveAndOwn(path, removal(path), meta("P1", { at: Date.now() - 300 }));
      expect(existsSync(path)).toBe(false);
      expect(await overwritesSettled("P1", Date.now() + 5_000)).toEqual({ pending: 0 });
      expect(lines).toEqual([ONE]);
      expect(zeros(other)).toBe(true);
    });

    it("guard: the removal takes the folder and ANOTHER file comes under the refused file's path: still counted", async () => {
      const { path, files } = refusedFirst();
      const was = inoOf(files[0]!);
      holdRemoveAndOwn(
        path,
        () => {
          rmSync(path, { recursive: true, force: true });
          mkdirSync(path);
          writeFileSync(files[0]!, "MARK-0;".repeat(10));
        },
        meta("P1", { at: Date.now() - 300 }),
      );
      expect(inoOf(files[0]!)).not.toBe(was); // the second name keeps the first file's inode alive
      expect(await overwritesSettled("P1", Date.now() + 5_000)).toEqual({ pending: 0 });
      expect(lines).toEqual([ONE]);
    });

    it("guard: the folder stays, the refused file's name goes and ANOTHER file comes under it: still counted", async () => {
      const { path, files } = refusedFirst();
      const was = inoOf(files[0]!);
      holdRemoveAndOwn(
        path,
        () => {
          unlinkSync(files[0]!);
          unlinkSync(files[1]!);
          writeFileSync(files[0]!, "MARK-0;".repeat(10));
        },
        meta("P1", { at: Date.now() - 300 }),
      );
      expect(inoOf(files[0]!)).not.toBe(was);
      expect(await overwritesSettled("P1", Date.now() + 5_000)).toEqual({ pending: 0 });
      expect(lines).toEqual([ONE]);
    });

    it("guard: the removal takes the folder and leaves an empty file at its place (as the held place): still counted", async () => {
      const { path } = refusedFirst();
      holdRemoveAndOwn(
        path,
        () => {
          rmSync(path, { recursive: true, force: true });
          writeFileSync(path, "", { flag: "wx", mode: 0o600 });
        },
        meta("P1", { at: Date.now() - 300 }),
      );
      expect(await overwritesSettled("P1", Date.now() + 5_000)).toEqual({ pending: 0 });
      expect(lines).toEqual([ONE]);
    });

    it("guard: the work path is ONE file over the cap, removed and an empty file put there (the inode number may be the same): still counted", () => {
      lockOverwriteSeams.capPerFolder = 0;
      const path = join(scratch, "single");
      writeFileSync(path, "MARK-single");
      holdRemoveAndOwn(
        path,
        () => {
          rmSync(path, { recursive: true, force: true });
          writeFileSync(path, "", { flag: "wx", mode: 0o600 });
        },
        meta("P1"),
      );
      expect(lines).toEqual([ONE]);
    });

    it("guard: a folder too deep to walk stays counted when the removal fails (what lies below it was not looked at)", () => {
      const path = join(scratch, "w");
      const deep = join(path, ...Array.from({ length: 17 }, (_, i) => `d${i + 1}`));
      mkdirSync(deep, { recursive: true });
      writeFileSync(join(deep, "at17"), "AT17");
      holdRemoveAndOwn(
        path,
        () => {
          throw new Error("a removal that fails");
        },
        meta("P1"),
      );
      expect(lines).toEqual([ONE]);
      expect(existsSync(join(deep, "at17"))).toBe(true);
    });
  });

  /** FR-886: a work folder with one dense file (`f-0`) and one file of `size` bytes that is a hole but for a marker. */
  function withSparse(size: number): { path: string; dense: number; sparse: number; holes: boolean } {
    const { path, files } = folder("w", 1);
    const p = join(path, "holes.bin");
    const fd = openSync(p, "w+");
    try {
      ftruncateSync(fd, size);
      writeSync(fd, "SPARSE-MARKER", 0);
    } finally {
      closeSync(fd);
    }
    const st = statSync(p, { bigint: true });
    return { path, dense: readFd(files[0]!), sparse: readFd(p), holes: st.blocks * 512n < st.size };
  }

  it("FR-886: a sparse working file the disk has no room for is not zeroed: counted as only deleted, not as failed; the dense one is zeroed; the free space asked is the work folder's parent's", async (ctx) => {
    const w = withSparse(8 * 1024 * 1024);
    if (!w.holes) return ctx.skip(); // a file system without holes cannot show this
    const asked: string[] = [];
    lockOverwriteSeams.freeSpace = async (d) => (asked.push(d), 1024 * 1024);
    const root = join(scratch, "library-root");
    mkdirSync(root);
    holdRemoveAndOwn(w.path, removal(w.path), meta("P1", { root, at: Date.now() - 300 }));
    expect(heldCount()).toBe(2);
    expect(await overwritesSettled("P1", Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/\b1 working files\b/);
    expect(lines[0]).toMatch(/\b0 overwrites\b/);
    expect(zeros(w.dense)).toBe(true);
    expect(readAll(w.sparse).subarray(0, 13).toString()).toBe("SPARSE-MARKER");
    expect(fstatSync(w.sparse, { bigint: true }).blocks * 512n).toBeLessThan(8n * 1024n * 1024n);
    expect(asked.length).toBeGreaterThan(0);
    expect(new Set(asked)).toEqual(new Set([scratch])); // not the work folder (gone), not the library's folder
    expect(heldCount()).toBe(0);
    expect(entryCount()).toBe(0);
  });

  it("FR-886: when the free space cannot be told, the sparse file is zeroed like the dense one, and nothing is reported", async () => {
    const w = withSparse(8 * 1024 * 1024);
    lockOverwriteSeams.freeSpace = async () => Number.POSITIVE_INFINITY;
    holdRemoveAndOwn(w.path, removal(w.path), meta("P1", { at: Date.now() - 300 }));
    expect(await overwritesSettled("P1", Date.now() + 5_000)).toEqual({ pending: 0 });
    expect([zeros(w.dense), zeros(w.sparse)]).toEqual([true, true]);
    expect(fstatSync(w.sparse).size).toBe(8 * 1024 * 1024);
    expect(lines).toEqual([]);
    expect(heldCount()).toBe(0);
  });

  it("FR-886: without the seam (the real free space of the temporary folder) a small sparse file is zeroed", async () => {
    // Needs 1 MB and the margin free where the temporary folder lies. It shows that the default does not refuse.
    const w = withSparse(1024 * 1024);
    holdRemoveAndOwn(w.path, removal(w.path), meta("P1", { at: Date.now() - 300 }));
    expect(await overwritesSettled("P1", Date.now() + 5_000)).toEqual({ pending: 0 });
    expect([zeros(w.dense), zeros(w.sparse)]).toEqual([true, true]);
    expect(lines).toEqual([]);
  });

  it("FR-886: the free space is asked at each file's own turn, not once for the folder: the first sparse file finds no room and is only deleted, the second finds room and is zeroed", async (ctx) => {
    const path = join(scratch, "w");
    mkdirSync(path);
    const readers: number[] = [];
    for (const name of ["holes-a.bin", "holes-b.bin"]) {
      const p = join(path, name);
      const fd = openSync(p, "w+");
      try {
        ftruncateSync(fd, 8 * 1024 * 1024);
        writeSync(fd, "SPARSE-MARKER", 0);
      } finally {
        closeSync(fd);
      }
      const st = statSync(p, { bigint: true });
      if (st.blocks * 512n >= st.size) return ctx.skip(); // a file system without holes cannot show this
      readers.push(readFd(p));
    }
    // The first file's turn asks twice (its two looks) and hears 1 MB; from then on the disk has room.
    let asked = 0;
    lockOverwriteSeams.freeSpace = async () => (++asked <= 2 ? 1024 * 1024 : 1024 * 1024 * 1024);
    holdRemoveAndOwn(path, removal(path), meta("P1", { at: Date.now() - 300 }));
    expect(heldCount()).toBe(2);
    expect(await overwritesSettled("P1", Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(asked).toBe(3); // two looks for the first file, one for the second
    expect(readers.map((fd) => zeros(fd)).sort()).toEqual([false, true]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/\b1 working files\b/);
    expect(lines[0]).toMatch(/\b0 overwrites\b/);
    expect(heldCount()).toBe(0);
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
    // Its time limit is asserted (not left to the test's time-out): a drain without a bound would answer "late" here.
    expect(await within(drains[0]!().then(() => "drained"), 600 + 1_000)).toBe("drained");
    const took = Date.now() - t0;
    expect(h.calls.length).toBe(1); // started by the drain, long before its own time
    expect(took).toBeGreaterThanOrEqual(590);
    expect(took).toBeLessThan(600 + 1_000);
    expect(heldCount()).toBe(2); // not closed by the drain
    h.release();
    expect(await overwritesSettled("P1", Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(readers.map(zeros)).toEqual([true, true]);
  });

  it("the close's drain takes only the entries of ITS OWN library: another library's entry is not started before its bound, and another library's held fill is not waited for", async () => {
    const bound = 3_000;
    const drainsA: Array<() => Promise<void>> = [];
    const drainsB: Array<() => Promise<void>> = [];
    const rootA = join(scratch, "library-a");
    const rootB = join(scratch, "library-b");
    // A work folder with one file whose size says whose it is: B's held fill 333 bytes, B's later entry 222, A's 111.
    const sized = (name: string, n: number) => {
      const path = join(scratch, name);
      mkdirSync(path);
      writeFileSync(join(path, "copy"), Buffer.alloc(n, 0x41));
      return path;
    };
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    holds.push(release);
    const filled: number[] = [];
    lockOverwriteSeams.beforeFill = async (fd) => {
      const size = fstatSync(fd).size;
      filled.push(size);
      if (size === 333) await gate;
    };
    const bHeld = sized("b-held", 333);
    holdRemoveAndOwn(bHeld, removal(bHeld), meta("PB", { root: rootB, at: Date.now() - bound, boundMs: bound, watchClose: (d) => void drainsB.push(d) }));
    await until(() => filled.length === 1, 3_000).catch(() => {});
    expect(filled).toEqual([333]); // B's first zeroing has started (at its bound) and is held
    const bLater = sized("b-later", 222);
    holdRemoveAndOwn(bLater, removal(bLater), meta("PB", { root: rootB, at: Date.now() + 60_000, boundMs: bound, watchClose: (d) => void drainsB.push(d) }));
    const a = sized("a", 111);
    holdRemoveAndOwn(a, removal(a), meta("PA", { root: rootA, at: Date.now() + 60_000, boundMs: bound, watchClose: (d) => void drainsA.push(d) }));
    expect(drainsA).toHaveLength(1);
    const t0 = Date.now();
    expect(await within(drainsA[0]!().then(() => "drained"), bound + 1_000)).toBe("drained");
    const took = Date.now() - t0;
    expect(filled).toEqual([333, 111]); // A's entry started by A's close; B's later entry not (its bound is a minute away)
    expect(took).toBeLessThan(bound / 2); // A's close did not wait for B's held fill (that would hold it the whole bound)
    expect(await overwritesSettled("PA", Date.now() + 5_000)).toEqual({ pending: 0 });
    // B's own close: its held fill released, its later entry started by it; everything zeroed and closed.
    release();
    expect(await within(drainsB[0]!().then(() => "drained"), bound + 1_000)).toBe("drained");
    expect(await overwritesSettled("PB", Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(filled).toEqual([333, 111, 222]);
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

  it("the test-only `settle`: outside NODE_ENV \"test\" it does nothing; under it, an entry not started is dropped (every descriptor closed, its waiters released, its timer never fires)", async () => {
    const a = folder("s", 2);
    const inos = a.files.map(inoOf);
    // The held numbers, taken inside the hold (the names are still there, the test has opened nothing on these files).
    let heldFds: number[] = [];
    lockOverwriteSeams.onHold = () => void (heldFds = linux ? inos.flatMap(fdsOn) : []);
    const fills: number[] = [];
    lockOverwriteSeams.beforeFill = async (fd) => void fills.push(fd);
    const at = Date.now();
    const boundMs = 300;
    holdRemoveAndOwn(a.path, removal(a.path), meta("PS", { at, boundMs }));
    expect(entryCount()).toBe(1);
    expect(heldCount()).toBe(2);
    if (linux) expect(heldFds).toHaveLength(2);
    const openOn = (fd: number) => {
      try {
        return inos.includes(fstatSync(fd, { bigint: true }).ino);
      } catch {
        return false;
      }
    };
    // (i) Outside tests: NODE_ENV is another value around this one call only (the other seams are read only under "test").
    const env = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      lockOverwriteSeams.settle();
    } finally {
      if (env === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = env;
    }
    expect(entryCount()).toBe(1);
    expect(heldCount()).toBe(2);
    expect(heldFds.map(openOn)).toEqual(heldFds.map(() => true));
    // (ii) Under "test": a waiter started before the call is released; the entry is dropped and its descriptors closed.
    const waiter = overwritesSettled("PS", Date.now() + 5_000);
    lockOverwriteSeams.settle();
    // Checked right after the synchronous call, before anything else can open a file and take one of these numbers.
    const badf = heldFds.map((fd) => {
      try {
        fstatSync(fd);
        return "open";
      } catch (err) {
        return (err as NodeJS.ErrnoException).code;
      }
    });
    expect(badf).toEqual(heldFds.map(() => "EBADF"));
    expect(entryCount()).toBe(0);
    expect(heldCount()).toBe(0);
    expect(await within(waiter, 200)).toEqual({ pending: 0 });
    // The entry's own timer never fires: its bound passes and no zeroing starts.
    await new Promise((r) => setTimeout(r, Math.max(0, at + boundMs + 300 - Date.now())));
    expect(fills).toEqual([]);
  });

  it("the test-only `settle` leaves an entry whose zeroing has started, and its held descriptors stay counted", async () => {
    const h = holdFills();
    const started = folder("started", 2);
    holdRemoveAndOwn(started.path, removal(started.path), meta("PH", { at: Date.now() - 300 }));
    await until(() => h.calls.length === 1, 3_000).catch(() => {});
    expect(h.calls).toHaveLength(1); // its fill has started and is held at its first file
    const later = folder("later", 1);
    holdRemoveAndOwn(later.path, removal(later.path), meta("PL", { boundMs: 60_000 }));
    expect(entryCount()).toBe(2);
    expect(heldCount()).toBe(3);
    lockOverwriteSeams.settle();
    expect(entryCount()).toBe(1);
    expect(heldCount()).toBe(2); // the held fill's two, not 0
    h.release();
    expect(await overwritesSettled("PH", Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(heldCount()).toBe(0);
    expect(h.calls).toHaveLength(2); // the dropped entry never started
  });
});

// ---------- the engine: a lock of an encrypted project while its transcription runs in a (stand-in) process ----------

const IN_MARK = "FR828P0-input-audio-Kq7Vb2";
let kit: Kit;
let files: string;
let endpoint: { baseUrl: string; token: string };
const cleanups: Array<() => Promise<void> | void> = [];
/** What happened, in order, across the seams: "kill" (the stand-in launcher's record of a kill), then the test's own marks. */
const events: string[] = [];

/** The numbers of a log line: [deleted without an overwrite, overwrites that failed]. */
const counted = (line: string) => {
  const m = /deleted (\d+) .* and (\d+) overwrites/.exec(line);
  return m ? [Number(m[1]), Number(m[2])] : line;
};

interface FakeProc extends JobProcess {
  kills: number;
  exit(e?: Partial<JobProcessExit>): void;
}

/**
 * A launcher whose processes the test drives (as fr828-own-process.test.ts's): `exited` resolves `exitAfterKillMs` after a
 * kill (never, when undefined: a process the kernel does not let go). Each kill is recorded in `events` ("kill").
 */
function fakeLauncher(opts: { exitAfterKillMs?: number } = {}) {
  const procs: FakeProc[] = [];
  let pid = 4_100_000;
  const launcher: JobProcessLauncher & { procs: FakeProc[] } = {
    procs,
    start() {
      const queue: Array<OneJobEvent | "eof"> = [];
      const waiting: Array<(e: OneJobEvent | "eof") => void> = [];
      const push = (e: OneJobEvent | "eof") => {
        const w = waiting.shift();
        if (w) w(e);
        else queue.push(e);
      };
      let resolveExit!: (e: JobProcessExit) => void;
      let gone = false;
      const exited = new Promise<JobProcessExit>((r) => (resolveExit = r));
      const proc: FakeProc = {
        pid: ++pid,
        kills: 0,
        exited,
        next: () => (queue.length ? Promise.resolve(queue.shift()!) : new Promise((r) => waiting.push(r))),
        exit: (e = {}) => {
          if (gone) return;
          gone = true;
          push("eof");
          resolveExit({ code: null, signal: "SIGKILL", startFailed: false, ...e });
        },
        kill: () => {
          proc.kills++;
          events.push("kill");
          if (opts.exitAfterKillMs !== undefined) setTimeout(() => proc.exit(), opts.exitAfterKillMs);
        },
      };
      procs.push(proc);
      return proc;
    },
  };
  return launcher;
}

let projects = 0;
/** Governance under which a raw original is due for destruction (as fr828-own-process.test.ts's). */
const DESTROY_GOV = `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
  deidentifiedExportsOnly: true
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
retention:
  rawDataDestroyAfter: 2026-12-01
captureMethods: [manual_upload]
`;
const DAY = new Date("2026-12-02T10:15:00.000Z");

/** An encrypted, unlocked project with one sealed recording (its plain text: IN_MARK, then `pad` bytes). */
async function encrypted(pad = 0, gov = OPEN_GOV): Promise<{ p: Project; input: string }> {
  const p = await makeProject(kit, gov, true, `E${++projects}`);
  const { key, keyId } = projectDataKey(kit.repo, p.id)!;
  const input = join(files, `${p.id}-interview.m4a.enc`);
  await writeFile(input, await encryptBytes(key, keyId, `audio bytes ${IN_MARK}${"a".repeat(pad)}`));
  return { p, input };
}

let outs = 0;
const tjob = (input: string, isEncrypted = true, over: Partial<WorkerJob> = {}): WorkerJob => ({
  type: "audio.transcribe",
  input,
  inputEncrypted: isEncrypted,
  output: join(files, `out-${++outs}`, "transcript"),
  params: {},
  finish: async () => {},
  ...over,
});

function newClient(launcher: JobProcessLauncher) {
  const c = new WorkerClient({ repo: kit.repo, worker: endpoint, pollMs: 10, jobProcess: launcher });
  c.setReoffer(() => {});
  cleanups.push(() => c.close());
  return c;
}

/** A run's outcome, never rejecting. */
const track = <T>(p: Promise<T>) => ({ run: p.then((v) => v as T | unknown, (e: unknown) => e) });

/** The test's own temporary place, with the app's private folder in it, where an encrypted project's copies lie (decision 38 b). */
let temp: OwnTempPlace;

/** The helper jobs' work folders: a plain project's in `.tmp`, an encrypted project's in the private folder. */
const workDirs = async () => (await Promise.all([join(kit.lib.root, ".tmp"), temp.copies()].map((d) => readdir(d).catch(() => [] as string[])))).flat().filter((n) => n.startsWith("worker-")).sort();

async function walk(dir: string, base = ""): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await walk(join(dir, e.name), rel)));
    else out.push(rel);
  }
  return out;
}
/** Every file a name under the library's folder, or in the private folder, reaches that holds the recording's bytes in the clear. */
async function plainFiles(): Promise<string[]> {
  const found: string[] = [];
  for (const place of [kit.lib.root, temp.copies()]) {
    for (const rel of await walk(place)) {
      const raw = await readFile(join(place, rel)).catch(() => Buffer.alloc(0));
      if (raw.includes(IN_MARK)) found.push(rel);
    }
  }
  return found.sort();
}

/** An encrypted project's transcription running in a fake process: its work folder and the decrypted copy in it. */
async function runningJob(opts: { exitAfterKillMs?: number; pad?: number; gov?: string } = { exitAfterKillMs: 0 }) {
  const { p, input } = await encrypted(opts.pad ?? 0, opts.gov);
  const launcher = fakeLauncher(opts);
  cleanups.push(() => launcher.procs.forEach((x) => x.exit()));
  const c = newClient(launcher);
  const t = track(c.submit(p.id, tjob(input)));
  await until(() => launcher.procs.length === 1);
  const [name] = await workDirs();
  const dir = join(temp.copies(), name!);
  const copy = join(dir, "in", readdirSync(join(dir, "in"))[0]!);
  return { p, c, t, launcher, dir, copy };
}

/** A raw original (another file of the project than the job's recording), to be destroyed. */
async function rawSource(p: Project): Promise<SourceFile> {
  const files = [{ path: await scratchFile(kit, "other.mp3", "RAW other recording"), role: "original" as const, handling: "copy" as const }];
  return addSource(kit, p, { type: "interview", title: "Interview two", identifiable: true, files });
}
const destroyEvents = (events: AuditEvent[]) => events.filter((e) => e.action === "delete" && (e.details as { op?: string }).op === "retention.destroy");
const statusOf = async (p: Project, sf: SourceFile) => (await kit.repo.getSource(p.id, sf.source.id)).assets[0]?.status;

/** Closes the test's own read descriptors now (so that a check of this process's descriptors sees only the engine's). */
function closeReaders(fds: number[]): void {
  for (const fd of fds) {
    closeSync(fd);
    opened.splice(opened.indexOf(fd), 1);
  }
}

/** Whether the one transcription slot is free now (taken and given back at once when it is; never left taken). */
async function slotFree(ms = 20): Promise<boolean> {
  const ac = new AbortController();
  let late = false;
  const got = acquireSlot(ac.signal).then(
    (r) => {
      if (late) r();
      return r;
    },
    () => undefined,
  );
  const r = await within(got, ms);
  if (r === "late") {
    late = true;
    ac.abort(new Error("probe"));
    return false;
  }
  r?.();
  return r !== undefined;
}

describe("FR-828 Part 0: the lock of an encrypted project zeroes its job's working copy after it answers", () => {
  beforeEach(async () => {
    events.length = 0;
    kit = await makeKit("ao-fr828-p0-");
    temp = ownTempPlace(kit.tmp);
    files = join(kit.lib.root, ".tmp", "test-files");
    await mkdir(files, { recursive: true });
    const server = createServer((req, res) => {
      req.resume();
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: "INTERNAL", message: "no" } }));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    endpoint = { baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`, token: "t" };
    cleanups.push(
      () =>
        new Promise<void>((r) => {
          server.closeAllConnections();
          server.close(() => r());
        }),
    );
  });
  afterEach(async () => {
    for (const r of holds.splice(0)) r();
    retentionSeams.betweenPlanAndChange = undefined;
    for (const c of cleanups.splice(0)) await c();
    temp.restore();
    await kit.close();
    // The one transcription slot is shared by every test: a test that leaves it taken fails here, loudly.
    let free = await slotFree();
    for (const end = Date.now() + 3_000; !free && Date.now() < end; free = await slotFree()) await new Promise((r) => setTimeout(r, 20));
    if (!free) {
      resetSlotsForTest();
      throw new Error("the transcription slot was not free after the test (freed now for the tests after it)");
    }
  });

  it("W1: a lock leaves no name and zeroes the decrypted copy after it answers", async () => {
    const { p, t, dir, copy } = await runningJob();
    expect(readAll(readFd(copy)).toString()).toContain(IN_MARK);
    const held = readFd(copy);
    const lock = kit.repo.lockProject(p.id);
    // When lockProject has returned (synchronously): no name reaches the copy, an empty file holds the folder's place.
    expect(existsSync(copy)).toBe(false);
    expect(statSync(dir).isFile()).toBe(true);
    expect(statSync(dir).size).toBe(0);
    expect(heldCount()).toBe(1);
    await lock;
    expect(await plainFiles()).toEqual([]);
    expect(await t.run).toBeInstanceOf(ProjectLockedError);
    expect(await overwritesSettled(p.id, Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(zeros(held)).toBe(true);
    expect(lines).toEqual([]);
  });

  it("W1b: inside lockProject the order is: the process killed, the files held (their names still there), the names removed", async () => {
    const { p, t, copy } = await runningJob();
    lockOverwriteSeams.onHold = () => void events.push(`hold, names there: ${existsSync(copy)}`);
    void kit.repo.lockProject(p.id);
    events.push(`returned, names there: ${existsSync(copy)}`);
    expect(events).toEqual(["kill", "hold, names there: true", "returned, names there: false"]);
    expect(heldCount()).toBe(1);
    expect(await t.run).toBeInstanceOf(ProjectLockedError);
    expect(await overwritesSettled(p.id, Date.now() + 5_000)).toEqual({ pending: 0 });
  });

  it("W1b (the hold fails): the names still go inside lockProject; nothing held; the copy counted as only deleted", async () => {
    const { p, t, dir, copy } = await runningJob();
    lockOverwriteSeams.onHold = () => {
      throw new Error("a hold that fails");
    };
    void kit.repo.lockProject(p.id);
    expect(existsSync(copy)).toBe(false);
    expect(statSync(dir).isFile()).toBe(true);
    expect(heldCount()).toBe(0);
    expect(entryCount()).toBe(0);
    expect(lines.map(counted)).toEqual([[1, 0]]);
    expect(await t.run).toBeInstanceOf(ProjectLockedError);
  });

  it("W2: a file with a second name is never written (nor opened); an ordinary file beside it is zeroed", async () => {
    const { p, t, dir, copy } = await runningJob();
    const outside = join(kit.tmp, "person-own-name.m4a");
    linkSync(copy, outside);
    mkdirSync(join(dir, "out"), { recursive: true });
    const other = join(dir, "out", "partial.txt");
    writeFileSync(other, `words ${IN_MARK}`);
    const heldOther = readFd(other);
    void kit.repo.lockProject(p.id);
    expect(existsSync(copy)).toBe(false);
    expect(heldCount()).toBe(1); // the ordinary file only
    expect(await t.run).toBeInstanceOf(ProjectLockedError);
    expect(await overwritesSettled(p.id, Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(readAll(readFd(outside)).toString()).toBe(`audio bytes ${IN_MARK}`);
    expect(zeros(heldOther)).toBe(true);
    expect(lines.map(counted)).toEqual([[1, 0]]);
  });

  it("W3: a link under the folder (to a folder, to a file) is not followed: the outside files are untouched; an ordinary file beside them is zeroed", async () => {
    const { p, t, dir, copy } = await runningJob();
    const thesis = join(kit.tmp, "thesis");
    mkdirSync(thesis);
    writeFileSync(join(thesis, "chapter.docx"), "THESIS-BYTES");
    writeFileSync(join(kit.tmp, "notes.txt"), "NOTES-BYTES");
    mkdirSync(join(dir, "out"), { recursive: true });
    symlinkSync(thesis, join(dir, "out", "x"));
    symlinkSync(join(kit.tmp, "notes.txt"), join(dir, "out", "y"));
    const other = join(dir, "out", "partial.txt");
    writeFileSync(other, `words ${IN_MARK}`);
    const heldOther = readFd(other);
    const heldCopy = readFd(copy);
    void kit.repo.lockProject(p.id);
    expect(heldCount()).toBe(2); // the copy and the ordinary file: nothing through a link
    expect(await t.run).toBeInstanceOf(ProjectLockedError);
    expect(await overwritesSettled(p.id, Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(readAll(readFd(join(thesis, "chapter.docx"))).toString()).toBe("THESIS-BYTES");
    expect(readAll(readFd(join(kit.tmp, "notes.txt"))).toString()).toBe("NOTES-BYTES");
    expect(zeros(heldOther)).toBe(true);
    expect(zeros(heldCopy)).toBe(true);
  });

  it("W4b: the zeroing starts at the bound, not inside the lock (a process that never exits)", async () => {
    const { p, t, copy, launcher } = await runningJob({});
    const held = readFd(copy);
    const starts: number[] = [];
    lockOverwriteSeams.beforeFill = async () => void starts.push(Date.now());
    const t0 = Date.now();
    void kit.repo.lockProject(p.id);
    expect(await overwritesSettled(p.id, t0 + LOCK_CANCEL_BOUND_MS + 3_000)).toEqual({ pending: 0 });
    expect(starts).toHaveLength(1);
    expect(starts[0]! - t0).toBeGreaterThanOrEqual(LOCK_CANCEL_BOUND_MS - 50);
    expect(starts[0]! - t0).toBeLessThan(LOCK_CANCEL_BOUND_MS + 1_500);
    expect(zeros(held)).toBe(true);
    launcher.procs[0]!.exit();
    expect(await t.run).toBeInstanceOf(ProjectLockedError);
  });

  it("W5: a large copy (256 MB) does not hold the lock, and its zeroing never blocks the service for 100 ms", async () => {
    const { p, t, dir } = await runningJob();
    const big = join(dir, "in", "decoded.wav");
    await writeFile(big, Buffer.alloc(256 * 1024 * 1024, 7));
    const held = readFd(big);
    let maxGap = 0;
    let last = 0;
    let fillStart = 0;
    let tick: NodeJS.Timeout | undefined;
    lockOverwriteSeams.beforeFill = async () => {
      if (tick) return;
      last = fillStart = Date.now();
      tick = setInterval(() => {
        const now = Date.now();
        maxGap = Math.max(maxGap, now - last);
        last = now;
      }, 1);
    };
    try {
      const t0 = Date.now();
      void kit.repo.lockProject(p.id);
      const lockMs = Date.now() - t0;
      expect(heldCount()).toBe(2);
      expect(await t.run).toBeInstanceOf(ProjectLockedError);
      expect(await overwritesSettled(p.id, Date.now() + 30_000)).toEqual({ pending: 0 });
      const fillMs = Date.now() - fillStart;
      expect(tick).toBeDefined();
      // A loose absolute limit (a loaded machine once took 246 ms here); the ratio below is the guard that bites.
      expect(lockMs).toBeLessThan(1_000);
      // Spread over many turns of the event loop: a zeroing written in one synchronous run is one pause nearly as long
      // as the whole zeroing, whatever the machine's speed.
      expect(maxGap * 3).toBeLessThan(fillMs);
      expect(maxGap).toBeLessThan(100);
      expect(zeros(held)).toBe(true);
    } finally {
      clearInterval(tick);
    }
  }, 60_000);

  it("W9: the library's close starts the zeroing early, waits at most the bound, and the zeroing goes on after it", async () => {
    const { p, t, c, copy } = await runningJob();
    const held = readFd(copy);
    const h = holdFills();
    const lockAt = Date.now();
    void kit.repo.lockProject(p.id);
    expect(await t.run).toBeInstanceOf(ProjectLockedError);
    await c.close();
    const t0 = Date.now();
    // Its time limit is asserted (not left to the test's time-out): a close that waited for the held zeroing would
    // answer "late" here.
    expect(await within(kit.lib.close().then(() => "closed"), LOCK_CANCEL_BOUND_MS + 1_000)).toBe("closed");
    const took = Date.now() - t0;
    expect(h.calls).toHaveLength(1); // started by the close
    expect(h.calls[0]!.at - lockAt).toBeLessThan(LOCK_CANCEL_BOUND_MS - 500); // long before its own time
    expect(took).toBeGreaterThanOrEqual(LOCK_CANCEL_BOUND_MS - 100); // the close waited for it ...
    expect(took).toBeLessThan(LOCK_CANCEL_BOUND_MS + 500); // ... at most the bound
    expect(heldCount()).toBe(1); // not closed by the close
    h.release();
    expect(await overwritesSettled(p.id, Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(zeros(held)).toBe(true);
  });

  it("W12: the cap (8 here): 20 small files in out/ and the larger decrypted copy: every name goes; exactly 8 zeroed, the copy among them; 13 only deleted, counted", async () => {
    lockOverwriteSeams.capPerFolder = 8;
    const { p, t, dir, copy } = await runningJob({ exitAfterKillMs: 0, pad: 4_000 });
    mkdirSync(join(dir, "out"), { recursive: true });
    // Twenty small files of twenty different sizes (100 to 290 bytes), the sizes not in the order the files are made, so
    // that neither the order in which the files are made nor its reverse is the order by size; the copy (about 4 000
    // bytes) is the largest.
    const smallSize = (i: number) => 100 + ((i * 7) % 20) * 10;
    const smalls = Array.from({ length: 20 }, (_, i) => {
      const f = join(dir, "out", `page-${i}.txt`);
      const text = `p${i} ${IN_MARK} `;
      writeFileSync(f, text.padEnd(smallSize(i), "w"));
      return f;
    });
    const copySize = statSync(copy).size;
    expect(copySize).toBeGreaterThan(290);
    const heldCopy = readFd(copy);
    const heldSmall = smalls.map(readFd);
    // "Largest first", seen by itself: the order in which the held files are zeroed, by their sizes.
    const fillSizes: number[] = [];
    lockOverwriteSeams.beforeFill = async (fd) => void fillSizes.push(fstatSync(fd).size);
    void kit.repo.lockProject(p.id);
    expect(statSync(dir).isFile()).toBe(true); // all 21 names gone
    expect(heldCount()).toBe(8);
    expect(await t.run).toBeInstanceOf(ProjectLockedError);
    expect(await overwritesSettled(p.id, Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(fillSizes).toEqual([copySize, 290, 280, 270, 260, 250, 240, 230]);
    expect(zeros(heldCopy)).toBe(true);
    expect(heldSmall.filter(zeros)).toHaveLength(7);
    expect(heldSmall.filter((fd) => readAll(fd).toString().includes(IN_MARK))).toHaveLength(13); // the known bound
    expect(lines.map(counted)).toEqual([[13, 0]]);
  });

  it.runIf(linux)("W13: no descriptor leaks: a zeroing that fails on the second file goes on; then no descriptor of this process points at the files; one failure counted", async () => {
    const { p, t, dir, copy } = await runningJob();
    mkdirSync(join(dir, "out"), { recursive: true });
    const sized = [3_000, 2_000, 1_000].map((n, i) => {
      const f = join(dir, "out", `f${i}`);
      writeFileSync(f, Buffer.alloc(n, 0x41 + i));
      return f;
    });
    const all = [...sized, copy]; // largest first: the copy (about 40 bytes) is last
    const inos = all.map(inoOf);
    const readers = all.map(readFd);
    let n = 0;
    let failedIno: bigint | undefined;
    lockOverwriteSeams.beforeFill = async (fd) => {
      if (++n === 2) {
        failedIno = statSync(`/proc/self/fd/${fd}`, { bigint: true }).ino;
        throw new Error("an I/O error");
      }
    };
    void kit.repo.lockProject(p.id);
    expect(heldCount()).toBe(4);
    expect(await t.run).toBeInstanceOf(ProjectLockedError);
    expect(await overwritesSettled(p.id, Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(heldCount()).toBe(0);
    expect(inos.indexOf(failedIno!)).toBe(1);
    expect(readers.map(zeros)).toEqual([true, false, true, true]); // the third and fourth still zeroed
    expect(lines.map(counted)).toEqual([[0, 1]]);
    closeReaders(readers);
    expect(inos.flatMap(fdsOn)).toEqual([]);
  });

  it.runIf(linux)("W14: a held descriptor is not inherited: a child started during a held zeroing has none on the held file", async () => {
    const { p, t, copy } = await runningJob();
    const ino = inoOf(copy);
    const h = holdFills();
    void kit.repo.lockProject(p.id);
    expect(await t.run).toBeInstanceOf(ProjectLockedError);
    await until(() => h.calls.length === 1, LOCK_CANCEL_BOUND_MS + 3_000).catch(() => {});
    expect(h.calls).toHaveLength(1);
    expect(fdsOn(ino)).toHaveLength(1); // the engine's own: this probe sees a nameless held file
    const r = spawnSync(
      process.execPath,
      ["-e", `const fs=require("fs");const o=[];for(const n of fs.readdirSync("/proc/self/fd")){try{o.push(String(fs.statSync("/proc/self/fd/"+n,{bigint:true}).ino))}catch{}}console.log(JSON.stringify(o))`],
      { encoding: "utf8" },
    );
    const childInos = JSON.parse(r.stdout) as string[];
    expect(childInos.length).toBeGreaterThanOrEqual(3);
    expect(childInos).not.toContain(String(ino));
    h.release();
    expect(await overwritesSettled(p.id, Date.now() + 5_000)).toEqual({ pending: 0 });
  });

  it("W15: a plain project's job is never held: its whole life, ended by the person's cancel, opens nothing and registers nothing", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Plain");
    const input = join(files, "plain.m4a");
    await writeFile(input, `audio bytes ${IN_MARK}`);
    const holdsSeen: string[] = [];
    lockOverwriteSeams.onHold = (path) => void holdsSeen.push(path);
    const launcher = fakeLauncher({ exitAfterKillMs: 0 });
    cleanups.push(() => launcher.procs.forEach((x) => x.exit()));
    const c = newClient(launcher);
    const ac = new AbortController();
    const t = track(c.submit(p.id, tjob(input, false, { signal: ac.signal })));
    await until(() => launcher.procs.length === 1);
    ac.abort();
    expect(await within(t.run, 5_000)).toBeInstanceOf(WorkerJobError);
    expect(holdsSeen).toEqual([]);
    expect(entryCount()).toBe(0);
    expect(heldCount()).toBe(0);
    expect(await overwritesSettled(p.id, Date.now() + 100)).toEqual({ pending: 0 });
    expect(await workDirs()).toEqual([]);
  });

  it("W16: on Windows the lock removes the folder as before and holds nothing", async () => {
    const { p, t, dir, copy } = await runningJob();
    const held = readFd(copy);
    const real = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { ...real, value: "win32" });
    try {
      void kit.repo.lockProject(p.id);
    } finally {
      Object.defineProperty(process, "platform", real);
    }
    expect(existsSync(copy)).toBe(false);
    expect(statSync(dir).isFile()).toBe(true);
    expect(heldCount()).toBe(0);
    expect(entryCount()).toBe(0);
    expect(await t.run).toBeInstanceOf(ProjectLockedError);
    await new Promise((r) => setTimeout(r, LOCK_CANCEL_BOUND_MS + 300));
    expect(readAll(held).toString()).toContain(IN_MARK); // only deleted, as before
  });
  it("W6: a destruction in the project waits for its zeroing: its change comes after the zeroing has ended, and it succeeds", async () => {
    const { p, t, copy } = await runningJob({ exitAfterKillMs: 0, gov: DESTROY_GOV });
    const sf = await rawSource(p);
    const held = readFd(copy);
    const h = holdFills();
    void kit.repo.lockProject(p.id);
    expect(await t.run).toBeInstanceOf(ProjectLockedError);
    await kit.repo.unlockProject(p.id, PASS);
    await until(() => h.calls.length === 1, LOCK_CANCEL_BOUND_MS + 3_000).catch(() => {});
    expect(h.calls).toHaveLength(1);
    const order: string[] = [];
    retentionSeams.betweenPlanAndChange = async () => void order.push("change");
    kit.clock.now = DAY;
    const t0 = Date.now();
    const release = setTimeout(() => {
      order.push("zeroing released");
      h.release();
    }, 500);
    try {
      const r = await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester", {});
      expect(order).toEqual(["zeroing released", "change"]);
      expect(Date.now() - t0).toBeGreaterThanOrEqual(490);
      expect(existsSync(r.certificatePath)).toBe(true);
      expect(await statusOf(p, sf)).toBe("destroyed");
      expect(zeros(held)).toBe(true);
    } finally {
      clearTimeout(release);
    }
  });

  it("W7: a destruction whose project's zeroing has not ended at the bound fails BEFORE its change (no certificate, nothing destroyed, no audit entry), once, not as a stale plan; then it succeeds", async () => {
    const { p, t } = await runningJob({ exitAfterKillMs: 0, gov: DESTROY_GOV });
    const sf = await rawSource(p);
    const h = holdFills();
    void kit.repo.lockProject(p.id);
    expect(await t.run).toBeInstanceOf(ProjectLockedError);
    await kit.repo.unlockProject(p.id, PASS);
    await until(() => h.calls.length === 1, LOCK_CANCEL_BOUND_MS + 3_000).catch(() => {});
    expect(h.calls).toHaveLength(1);
    let changes = 0;
    retentionSeams.betweenPlanAndChange = async () => void changes++;
    kit.clock.now = DAY;
    const t0 = Date.now();
    const got = await within(
      destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester", {}).then(
        () => "resolved",
        (e: unknown) => e,
      ),
      LOCK_CANCEL_BOUND_MS + 1_000,
    );
    const took = Date.now() - t0;
    expect(got).toBeInstanceOf(Error);
    expect(got).not.toBeInstanceOf(DestroyPlanStaleError);
    expect((got as Error).constructor).toBe(Error); // an internal error: the service gives its general sentence
    expect(took).toBeGreaterThanOrEqual(LOCK_CANCEL_BOUND_MS - 50); // it waited the bound
    expect(changes).toBe(0);
    expect(await listDestructions(kit.repo, p.id)).toEqual([]);
    expect(await statusOf(p, sf)).not.toBe("destroyed");
    expect(destroyEvents(await auditEvents(kit, p))).toEqual([]);
    h.release();
    expect(await overwritesSettled(p.id, Date.now() + 5_000)).toEqual({ pending: 0 });
    const r = await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester", {});
    expect(existsSync(r.certificatePath)).toBe(true);
    expect(await statusOf(p, sf)).toBe("destroyed");
    expect(destroyEvents(await auditEvents(kit, p))).toHaveLength(1);
  });

  it("W8: another project's zeroing does not hold a destruction (same library)", async () => {
    const b = await runningJob();
    const h = holdFills();
    void kit.repo.lockProject(b.p.id);
    expect(await b.t.run).toBeInstanceOf(ProjectLockedError);
    await until(() => h.calls.length === 1, LOCK_CANCEL_BOUND_MS + 3_000).catch(() => {});
    expect(h.calls).toHaveLength(1);
    expect(entryCount()).toBe(1);
    const a = await makeProject(kit, DESTROY_GOV, true, "A");
    const sf = await rawSource(a);
    kit.clock.now = DAY;
    const t0 = Date.now();
    const got = await within(
      destroyRaw(kit.repo, a.id, [sf.assets[0]!.id], "tester", {}).then(
        (r) => r,
        (e: unknown) => e,
      ),
      LOCK_CANCEL_BOUND_MS + 1_000,
    );
    expect(got).not.toBeInstanceOf(Error);
    expect(Date.now() - t0).toBeLessThan(LOCK_CANCEL_BOUND_MS - 500);
    expect(await statusOf(a, sf)).toBe("destroyed");
    expect(entryCount()).toBe(1); // B's zeroing is still held
    h.release();
  });
});
