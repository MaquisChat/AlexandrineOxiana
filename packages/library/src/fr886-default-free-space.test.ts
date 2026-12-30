/**
 * FR-886: without any test seam, the lock's registry asks the REAL free space (`statfs`) of the folder the work folder
 * lay in, and a file with holes that would not fit there is left un-overwritten and counted as only deleted.
 *
 * In a file of its own: `node:fs/promises`'s `statfs` is replaced, for this file only, by one that answers a nearly
 * full disk (4 MB free) for this test's scratch folder and the real answer for every other path. So the shipped
 * default is what refuses here (a default that never asked statfs, or asked it of another folder, would zero the
 * file), and no disk is filled to show it. Only the modules vitest transforms get the replacement.
 */
import { closeSync, fstatSync, ftruncateSync, mkdirSync, openSync, readSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import * as fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entryCount, heldCount, holdRemoveAndOwn, lockOverwriteSeams, overwritesSettled } from "./lock-overwrites.js";

/** The folder whose disk is "nearly full", and every path statfs was asked about. */
const disk = vi.hoisted(() => ({ full: undefined as string | undefined, asked: [] as string[] }));

vi.mock("node:fs/promises", async (orig) => {
  const real = await orig<typeof import("node:fs/promises")>();
  const statfs = async (path: string, ...rest: unknown[]) => {
    disk.asked.push(String(path));
    const st = await (real.statfs as unknown as (p: string, ...r: unknown[]) => Promise<{ bavail: number; bsize: number }>)(path, ...rest);
    if (String(path) !== disk.full) return st;
    return Object.assign(Object.create(Object.getPrototypeOf(st) as object), st, { bavail: Math.floor((4 * 1024 * 1024) / st.bsize), bfree: Math.floor((4 * 1024 * 1024) / st.bsize) });
  };
  const mocked = { ...real, statfs };
  return { ...mocked, default: mocked };
});

let scratch: string;
const lines: string[] = [];
const opened: number[] = [];

beforeEach(async () => {
  scratch = await fsp.mkdtemp(join(tmpdir(), "ao-fr886-default-"));
  lines.length = 0;
  disk.asked.length = 0;
  disk.full = undefined;
  lockOverwriteSeams.log = (l) => void lines.push(l);
});

afterEach(async (ctx) => {
  lockOverwriteSeams.log = undefined;
  disk.full = undefined;
  for (const fd of opened.splice(0)) closeSync(fd);
  const leak = entryCount() !== 0 || heldCount() !== 0 ? `the test "${ctx.task.name}" left the lock-overwrite registry not empty: ${entryCount()} entries, ${heldCount()} descriptors` : undefined;
  if (leak) lockOverwriteSeams.settle();
  await fsp.rm(scratch, { recursive: true, force: true });
  if (leak) throw new Error(leak);
});

/** A work folder with a small dense file and an 8 MB file that is a hole but for a marker; readers on both. */
function workFolder(): { path: string; dense: number; sparse: number; holes: boolean } {
  const path = join(scratch, "w");
  mkdirSync(path);
  writeFileSync(join(path, "dense.txt"), "words ".repeat(100));
  const p = join(path, "holes.bin");
  const fd = openSync(p, "w+");
  try {
    ftruncateSync(fd, 8 * 1024 * 1024);
    writeSync(fd, "SPARSE-MARKER", 0);
  } finally {
    closeSync(fd);
  }
  const st = statSync(p, { bigint: true });
  const dense = openSync(join(path, "dense.txt"), "r");
  const sparse = openSync(p, "r");
  opened.push(dense, sparse);
  return { path, dense, sparse, holes: st.blocks * 512n < st.size };
}
const head = (fd: number, n: number) => {
  const b = Buffer.alloc(n);
  readSync(fd, b, 0, n, 0);
  return b;
};

describe("FR-886: the registry's own free-space question (no seam)", () => {
  it("statfs of the work folder's parent says 4 MB free: the 8 MB file with holes is not zeroed and is counted as only deleted; the dense one is zeroed", async (ctx) => {
    const w = workFolder();
    if (!w.holes) return ctx.skip(); // a file system without holes cannot show this
    expect(lockOverwriteSeams.freeSpace).toBeUndefined();
    disk.full = scratch;
    holdRemoveAndOwn(w.path, () => rmSync(w.path, { recursive: true, force: true }), { root: join(scratch, "library-root"), projectId: "P1", at: Date.now() - 300, boundMs: 300 });
    expect(await overwritesSettled("P1", Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(disk.asked.length).toBeGreaterThan(0);
    expect(new Set(disk.asked)).toEqual(new Set([scratch]));
    expect(head(w.sparse, 13).toString()).toBe("SPARSE-MARKER");
    expect(fstatSync(w.sparse, { bigint: true }).blocks * 512n).toBeLessThan(8n * 1024n * 1024n);
    expect(head(w.dense, 600).every((x) => x === 0)).toBe(true);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/\b1 working files\b/);
    expect(lines[0]).toMatch(/\b0 overwrites\b/);
  });

  it("the same folder on a disk with room (the real statfs answer): both files are zeroed and nothing is reported", async () => {
    // Needs 8 MB and the margin free where the temporary folder lies.
    const w = workFolder();
    holdRemoveAndOwn(w.path, () => rmSync(w.path, { recursive: true, force: true }), { root: scratch, projectId: "P1", at: Date.now() - 300, boundMs: 300 });
    expect(await overwritesSettled("P1", Date.now() + 5_000)).toEqual({ pending: 0 });
    expect(new Set(disk.asked)).toEqual(new Set([scratch]));
    expect(head(w.sparse, 13).every((x) => x === 0)).toBe(true);
    expect(head(w.dense, 600).every((x) => x === 0)).toBe(true);
    expect(lines).toEqual([]);
  });
});
