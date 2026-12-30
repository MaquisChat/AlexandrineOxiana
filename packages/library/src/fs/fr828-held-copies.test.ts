/**
 * FR-828 Part 0 (Ruling R882), the file-level half: a lock opens a work folder's files before it removes their names
 * (`holdTreeForOverwriteSync`) and zeroes them after it has answered (`overwriteDetached`, the asynchronous twin of
 * FR-833's `overwriteDetachedSync`). Only a file that no name reaches is ever written; the largest files are held first
 * under the cap; a link, a FIFO or a file with a second name is never held.
 *
 * Every descriptor a test gets is closed by the test (afterEach checks that none is left open on the test's files).
 */
import { execFileSync } from "node:child_process";
import { closeSync, fstatSync, ftruncateSync, linkSync, mkdirSync, openSync, readSync, readdirSync, readlinkSync, statSync, symlinkSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NoRoomToZero, ZERO_ROOM_MARGIN, holdTreeForOverwriteSync, overwriteDetached, shredSeams } from "./shred.js";

let dir: string;
const opened: number[] = [];

/** Reads the whole file open at `fd` (its size now). */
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
/** B21: zeros only, over a length above 0 (a truncated file would read as empty, not as zeros). */
const zeros = (fd: number) => {
  const b = readAll(fd);
  return b.length > 0 && b.every((x) => x === 0);
};
const inoOf = (fd: number) => fstatSync(fd, { bigint: true }).ino;
const readFd = (p: string) => {
  const fd = openSync(p, "r");
  opened.push(fd);
  return fd;
};
const keep = (fds: number[]) => {
  opened.push(...fds);
  return fds;
};
/** The descriptors of this process that point at the file (any name, or none) with inode `ino`. */
function fdsOn(ino: bigint): string[] {
  if (process.platform !== "linux") return [];
  const out: string[] = [];
  for (const n of readdirSync("/proc/self/fd")) {
    try {
      if (statSync(`/proc/self/fd/${n}`, { bigint: true }).ino === ino) out.push(`${n} -> ${readlinkSync(`/proc/self/fd/${n}`)}`);
    } catch {
      // a descriptor closed meanwhile (the listing's own)
    }
  }
  return out;
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ao-fr828-held-"));
});
afterEach(async () => {
  shredSeams.failFor = undefined;
  for (const fd of opened.splice(0)) {
    try {
      closeSync(fd);
    } catch {
      // closed by the test
    }
  }
  await rm(dir, { recursive: true, force: true });
});

describe("FR-828 Part 0: overwriteDetached (the asynchronous overwrite through a held descriptor)", () => {
  it("writes nothing while a name still reaches the file (false; the bytes stay)", async () => {
    const p = join(dir, "named.bin");
    writeFileSync(p, "PERSON-BYTES-1234");
    const fd = keep([openSync(p, "r+")])[0]!;
    expect(await overwriteDetached(fd)).toBe(false);
    expect(readAll(fd).toString()).toBe("PERSON-BYTES-1234");
  });

  it("after the name is gone: zeros over the size found at the write (a file grown after the open), the whole of it", async () => {
    const p = join(dir, "grows.bin");
    writeFileSync(p, Buffer.alloc(10, 7));
    const fd = keep([openSync(p, "r+")])[0]!;
    const reader = readFd(p);
    writeSync(fd, Buffer.alloc(3 * 1024 * 1024 + 5, 9), 0, 3 * 1024 * 1024 + 5, 10); // grown past one chunk after the open
    unlinkSync(p);
    expect(fstatSync(fd).nlink).toBe(0);
    expect(await overwriteDetached(fd)).toBe(true);
    expect(fstatSync(reader).size).toBe(3 * 1024 * 1024 + 15);
    expect(zeros(reader)).toBe(true);
  });

  it("an I/O error is thrown out (the caller counts it)", async () => {
    const p = join(dir, "x.bin");
    writeFileSync(p, "x");
    const fd = openSync(p, "r+");
    closeSync(fd);
    await expect(overwriteDetached(fd)).rejects.toThrow();
  });
});

const MB = 1024 * 1024;
const MARKER = "SPARSE-MARKER-0001";
/** A file of `size` bytes that is one hole but for a marker at its start; a write descriptor and a reader on it. */
function sparse(name: string, size = 8 * MB): { p: string; fd: number; reader: number } {
  const p = join(dir, name);
  const fd = keep([openSync(p, "w+")])[0]!;
  ftruncateSync(fd, size);
  writeSync(fd, MARKER, 0);
  return { p, fd, reader: readFd(p) };
}
/** The bytes the file would newly take if it were zeroed over its whole size (its size less what it holds now). */
function growthOf(fd: number): number {
  const st = fstatSync(fd, { bigint: true });
  const g = st.size - st.blocks * 512n;
  return g > 0n ? Number(g) : 0;
}
const blocksOf = (fd: number) => fstatSync(fd, { bigint: true }).blocks;
const marker = (fd: number) => {
  const b = Buffer.alloc(MARKER.length);
  readSync(fd, b, 0, b.length, 0);
  return b.toString();
};

describe("FR-886: overwriteDetached does not zero a sparse file the disk has no room for", () => {
  it("sparse, no name, 1 MB free: refused with NoRoomToZero, nothing written, the file takes no more room; the free space is asked twice (the second look), not again", async (ctx) => {
    const f = sparse("holes.bin");
    if (growthOf(f.fd) === 0) return ctx.skip(); // a file system without holes cannot show this
    unlinkSync(f.p);
    const before = blocksOf(f.fd);
    let asked = 0;
    const free = async () => (asked++, 1 * MB);
    await expect(overwriteDetached(f.fd, free)).rejects.toBeInstanceOf(NoRoomToZero);
    expect(asked).toBe(2);
    expect(marker(f.reader)).toBe(MARKER);
    expect(blocksOf(f.fd)).toBe(before);
    expect(fstatSync(f.fd).size).toBe(8 * MB);
  });

  it("the margin's two edges: one byte less than the growth plus the margin is refused; exactly that much is zeroed", async (ctx) => {
    expect(ZERO_ROOM_MARGIN).toBeGreaterThan(0);
    const a = sparse("edge-under.bin");
    if (growthOf(a.fd) === 0) return ctx.skip(); // no holes on this file system
    unlinkSync(a.p);
    const under = growthOf(a.fd) + ZERO_ROOM_MARGIN - 1;
    await expect(overwriteDetached(a.fd, async () => under)).rejects.toBeInstanceOf(NoRoomToZero);
    expect(marker(a.reader)).toBe(MARKER);

    const b = sparse("edge-fits.bin");
    unlinkSync(b.p);
    const fits = growthOf(b.fd) + ZERO_ROOM_MARGIN;
    expect(await overwriteDetached(b.fd, async () => fits)).toBe(true);
    expect(fstatSync(b.reader).size).toBe(8 * MB);
    expect(zeros(b.reader)).toBe(true);
  });

  it("sparse, the free space cannot be told (Infinity): zeroed over the whole size", async () => {
    const f = sparse("holes.bin");
    unlinkSync(f.p);
    expect(await overwriteDetached(f.fd, async () => Number.POSITIVE_INFINITY)).toBe(true);
    expect(fstatSync(f.reader).size).toBe(8 * MB);
    expect(zeros(f.reader)).toBe(true);
  });

  it("a dense file never asks for the free space: zeroed even when none is free", async (ctx) => {
    const p = join(dir, "dense.bin");
    writeFileSync(p, Buffer.alloc(2 * MB, 7));
    const fd = keep([openSync(p, "r+")])[0]!;
    const reader = readFd(p);
    if (growthOf(fd) !== 0) return ctx.skip(); // a file system that counts blocks late, or compresses: the file looks sparse
    unlinkSync(p);
    let asked = 0;
    expect(await overwriteDetached(fd, async () => (asked++, 0))).toBe(true);
    expect(asked).toBe(0);
    expect(zeros(reader)).toBe(true);
  });

  it("without the second argument a sparse file is zeroed as before (the other caller)", async () => {
    const f = sparse("holes.bin");
    unlinkSync(f.p);
    expect(await overwriteDetached(f.fd)).toBe(true);
    expect(fstatSync(f.reader).size).toBe(8 * MB);
    expect(zeros(f.reader)).toBe(true);
  });

  it("a sparse file a name still reaches: false, nothing written, the free space not asked (the link count comes first)", async () => {
    const f = sparse("named.bin");
    let asked = 0;
    expect(await overwriteDetached(f.fd, async () => (asked++, 0))).toBe(false);
    expect(asked).toBe(0);
    expect(marker(f.reader)).toBe(MARKER);
  });

  it("the question fails, or answers no number: the file is zeroed (the overwrite never fails over the question)", async () => {
    const a = sparse("ask-throws.bin");
    unlinkSync(a.p);
    expect(await overwriteDetached(a.fd, () => Promise.reject(new Error("statfs failed")))).toBe(true);
    expect(zeros(a.reader)).toBe(true);
    const b = sparse("ask-nan.bin");
    unlinkSync(b.p);
    expect(await overwriteDetached(b.fd, async () => Number.NaN)).toBe(true);
    expect(zeros(b.reader)).toBe(true);
    const c = sparse("ask-nothing.bin");
    unlinkSync(c.p);
    expect(await overwriteDetached(c.fd, (async () => undefined) as unknown as () => Promise<number>)).toBe(true);
    expect(zeros(c.reader)).toBe(true);
  });

  it("an answer below zero is no free space anyone can have: it counts as 'cannot tell', and the file is zeroed", async () => {
    const f = sparse("ask-negative.bin");
    unlinkSync(f.p);
    expect(await overwriteDetached(f.fd, async () => -1)).toBe(true);
    expect(fstatSync(f.reader).size).toBe(8 * MB);
    expect(zeros(f.reader)).toBe(true);
  });
});

describe("FR-828 Part 0: holdTreeForOverwriteSync (the opens inside the lock)", () => {
  it("opens every regular file of a folder tree (each with one name), the folder itself as it was", () => {
    mkdirSync(join(dir, "w", "in"), { recursive: true });
    mkdirSync(join(dir, "w", "out", "deep"), { recursive: true });
    writeFileSync(join(dir, "w", "in", "copy.m4a"), "INPUT");
    writeFileSync(join(dir, "w", "out", "a.txt"), "A");
    writeFileSync(join(dir, "w", "out", "deep", "b.txt"), "B");
    const want = [join(dir, "w", "in", "copy.m4a"), join(dir, "w", "out", "a.txt"), join(dir, "w", "out", "deep", "b.txt")].map((p) => statSync(p, { bigint: true }).ino).sort();
    const r = holdTreeForOverwriteSync(join(dir, "w"), 64);
    keep(r.fds);
    expect(r.plain).toBe(0);
    expect(r.fds.map(inoOf).sort()).toEqual(want);
    expect(readdirSync(join(dir, "w")).sort()).toEqual(["in", "out"]); // nothing removed here (the caller removes)
  });

  it("F2: the LARGEST files first, up to the cap, whatever the directory's order; the rest counted as plain", () => {
    const w = join(dir, "w");
    mkdirSync(w);
    for (let i = 0; i < 20; i++) writeFileSync(join(w, `f${i}`), Buffer.alloc(10 + i, 1));
    // The biggest file is the one the directory lists LAST: a walk in directory order stops at the cap before it.
    const order = readdirSync(w);
    const last = order.at(-1)!;
    writeFileSync(join(w, last), Buffer.alloc(5_000, 1));
    const second = order.at(-2)!;
    writeFileSync(join(w, second), Buffer.alloc(4_000, 1));
    const r = holdTreeForOverwriteSync(w, 3);
    keep(r.fds);
    expect(r.fds).toHaveLength(3);
    expect(r.plain).toBe(17);
    const held = r.fds.map(inoOf);
    expect(held).toContain(statSync(join(w, last), { bigint: true }).ino);
    expect(held).toContain(statSync(join(w, second), { bigint: true }).ino);
  });

  it("a cap of 0 opens nothing and counts every file as plain", () => {
    writeFileSync(join(dir, "a"), "a");
    writeFileSync(join(dir, "b"), "b");
    const r = holdTreeForOverwriteSync(dir, 0);
    keep(r.fds);
    expect(r).toEqual({ fds: [], plain: 2 });
  });

  it("B1: a file with a second name is never opened (counted as plain); the others are", () => {
    const w = join(dir, "w");
    mkdirSync(w);
    writeFileSync(join(w, "linked"), "PERSON-COPY");
    linkSync(join(w, "linked"), join(dir, "outside-name"));
    writeFileSync(join(w, "own"), "OWN");
    const r = holdTreeForOverwriteSync(w, 64);
    keep(r.fds);
    expect(r.plain).toBe(1);
    expect(r.fds.map(inoOf)).toEqual([statSync(join(w, "own"), { bigint: true }).ino]);
  });

  it("B2: a symbolic link (to a file or to a folder) is neither followed nor opened", () => {
    const w = join(dir, "w");
    mkdirSync(w);
    mkdirSync(join(dir, "thesis"));
    writeFileSync(join(dir, "thesis", "chapter.docx"), "THESIS");
    writeFileSync(join(dir, "notes.txt"), "NOTES");
    symlinkSync(join(dir, "thesis"), join(w, "to-folder"));
    symlinkSync(join(dir, "notes.txt"), join(w, "to-file"));
    writeFileSync(join(w, "own"), "OWN");
    const r = holdTreeForOverwriteSync(w, 64);
    keep(r.fds);
    expect(r.plain).toBe(0);
    expect(r.fds.map(inoOf)).toEqual([statSync(join(w, "own"), { bigint: true }).ino]);
  });

  it("a FIFO is skipped without waiting on it", () => {
    if (process.platform === "win32") return;
    const w = join(dir, "w");
    mkdirSync(w);
    execFileSync("mkfifo", [join(w, "pipe")]);
    writeFileSync(join(w, "own"), "OWN");
    const t0 = Date.now();
    const r = holdTreeForOverwriteSync(w, 64);
    keep(r.fds);
    expect(Date.now() - t0).toBeLessThan(1_000);
    expect(r.plain).toBe(0);
    expect(r.fds.map(inoOf)).toEqual([statSync(join(w, "own"), { bigint: true }).ino]);
  });

  it("a file the guarded open refuses (FR-833's seam: a swapped file) is counted as plain", () => {
    const w = join(dir, "w");
    mkdirSync(w);
    writeFileSync(join(w, "swapped"), "S");
    writeFileSync(join(w, "own"), "OWN");
    shredSeams.failFor = (p) => p.endsWith("swapped");
    const r = holdTreeForOverwriteSync(w, 64);
    keep(r.fds);
    expect(r.plain).toBe(1);
    expect(r.fds.map(inoOf)).toEqual([statSync(join(w, "own"), { bigint: true }).ino]);
  });

  it("a refused file does not take a place under the cap (the next largest is held instead)", () => {
    const w = join(dir, "w");
    mkdirSync(w);
    writeFileSync(join(w, "big-refused"), Buffer.alloc(900, 1));
    writeFileSync(join(w, "mid"), Buffer.alloc(500, 1));
    writeFileSync(join(w, "small"), Buffer.alloc(100, 1));
    shredSeams.failFor = (p) => p.endsWith("big-refused");
    const r = holdTreeForOverwriteSync(w, 1);
    keep(r.fds);
    expect(r.fds.map(inoOf)).toEqual([statSync(join(w, "mid"), { bigint: true }).ino]);
    expect(r.plain).toBe(2);
  });

  it("stops descending at 16 folders below the start: a file deeper is not opened (its folder counted as plain)", () => {
    const parts16 = Array.from({ length: 16 }, (_, i) => `d${i + 1}`);
    mkdirSync(join(dir, "w", ...parts16, "d17"), { recursive: true });
    writeFileSync(join(dir, "w", ...parts16, "at16"), "AT16");
    writeFileSync(join(dir, "w", ...parts16, "d17", "at17"), "AT17");
    const r = holdTreeForOverwriteSync(join(dir, "w"), 64);
    keep(r.fds);
    expect(r.fds.map(inoOf)).toEqual([statSync(join(dir, "w", ...parts16, "at16"), { bigint: true }).ino]);
    expect(r.plain).toBe(1);
  });

  it("a single file is held as one; a missing path holds nothing; nothing ever throws", () => {
    writeFileSync(join(dir, "one"), "ONE");
    const r = holdTreeForOverwriteSync(join(dir, "one"), 64);
    keep(r.fds);
    expect(r.fds.map(inoOf)).toEqual([statSync(join(dir, "one"), { bigint: true }).ino]);
    expect(holdTreeForOverwriteSync(join(dir, "none"), 64)).toEqual({ fds: [], plain: 0 });
  });

  it("B19 (W16, unit): on Windows nothing is opened", () => {
    writeFileSync(join(dir, "one"), "ONE");
    const ino = statSync(join(dir, "one"), { bigint: true }).ino;
    const real = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { ...real, value: "win32" });
    let r;
    try {
      r = holdTreeForOverwriteSync(dir, 64);
    } finally {
      Object.defineProperty(process, "platform", real);
    }
    keep(r.fds);
    expect(r).toEqual({ fds: [], plain: 0 });
    expect(fdsOn(ino)).toEqual([]);
  });

  it.runIf(process.platform === "linux")("an opened descriptor is the test's to close: after the close none points at the files (no leak inside the walk)", () => {
    const w = join(dir, "w");
    mkdirSync(w);
    for (let i = 0; i < 5; i++) writeFileSync(join(w, `f${i}`), Buffer.alloc(10 + i, 1));
    const inos = readdirSync(w).map((n) => statSync(join(w, n), { bigint: true }).ino);
    const r = holdTreeForOverwriteSync(w, 2); // three refused by the cap: none of them may stay open
    expect(r.fds).toHaveLength(2);
    expect(inos.flatMap(fdsOn)).toHaveLength(2);
    for (const fd of r.fds) closeSync(fd);
    expect(inos.flatMap(fdsOn)).toEqual([]);
  });
});
