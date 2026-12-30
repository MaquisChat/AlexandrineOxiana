/**
 * FR-828 Part 0 (Ruling R882), the file-level half: a lock opens a work folder's files before it removes their names
 * (`holdTreeForOverwriteSync`) and zeroes them after it has answered (`overwriteDetached`, the asynchronous twin of
 * FR-833's `overwriteDetachedSync`). Only a file that no name reaches is ever written; the largest files are held first
 * under the cap; a link, a FIFO or a file with a second name is never held.
 *
 * Every descriptor a test gets is closed by the test (afterEach checks that none is left open on the test's files).
 */
import { execFileSync } from "node:child_process";
import { chmodSync, closeSync, fstatSync, ftruncateSync, linkSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NoRoomToZero, ZERO_ROOM_MARGIN, holdTreeForOverwriteSync, overwriteDetached, shredSeams, stillNamedSync } from "./shred.js";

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
/** FR-891: what the hold's list says of the file at `p` now (its path, identity, change time and size). */
const idOf = (p: string) => {
  const st = lstatSync(p, { bigint: true });
  return { path: p, dev: st.dev, ino: st.ino, ctimeNs: st.ctimeNs, size: st.size };
};
const folderId = (p: string) => {
  const st = lstatSync(p, { bigint: true });
  return { dev: st.dev, ino: st.ino };
};
const byPath = <T extends { path: string }>(l: T[]) => [...l].sort((a, b) => (a.path < b.path ? -1 : 1));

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

  it("FR-891: `root` is the folder the walk STARTED at, never a folder below it; a file not held in a sub-folder is listed with its own path", () => {
    const w = join(dir, "w");
    mkdirSync(join(w, "in"), { recursive: true });
    mkdirSync(join(w, "out", "deep"), { recursive: true });
    writeFileSync(join(w, "in", "copy.m4a"), "INPUT");
    writeFileSync(join(w, "out", "deep", "b.txt"), "B");
    const r = holdTreeForOverwriteSync(w, 0);
    expect(r.root).toEqual(folderId(w));
    for (const below of [join(w, "in"), join(w, "out"), join(w, "out", "deep")]) expect(r.root).not.toEqual(folderId(below));
    expect(r.plain).toBe(2);
    expect(byPath(r.notHeld)).toEqual(byPath([idOf(join(w, "in", "copy.m4a")), idOf(join(w, "out", "deep", "b.txt"))]));
    expect(stillNamedSync(w, r.root, r.notHeld)).toBe(2);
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
    // FR-891: the list names exactly the 17 files over the cap, and the folder walked.
    expect(byPath(r.notHeld)).toEqual(byPath(order.filter((n) => !held.includes(statSync(join(w, n), { bigint: true }).ino)).map((n) => idOf(join(w, n)))));
    expect(r.notHeld).toHaveLength(r.plain);
    expect(r.root).toEqual(folderId(w));
  });

  it("a cap of 0 opens nothing and counts every file as plain", () => {
    writeFileSync(join(dir, "a"), "a");
    writeFileSync(join(dir, "b"), "b");
    const r = holdTreeForOverwriteSync(dir, 0);
    keep(r.fds);
    expect({ ...r, notHeld: byPath(r.notHeld) }).toEqual({ fds: [], plain: 2, notHeld: [idOf(join(dir, "a")), idOf(join(dir, "b"))], root: folderId(dir) });
    expect(r.root).toBeDefined();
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
    expect(r.notHeld).toEqual([idOf(join(w, "linked"))]);
    expect(r.root).toEqual(folderId(w));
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
    expect(r.notHeld).toEqual([idOf(join(w, "swapped"))]);
    expect(r.root).toEqual(folderId(w));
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
    expect(byPath(r.notHeld)).toEqual([idOf(join(w, "big-refused")), idOf(join(w, "small"))]);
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
    // FR-891: the folder too deep is counted but not listed (seeing it again says nothing of the files below it).
    expect(r.notHeld).toEqual([]);
    expect(r.root).toEqual(folderId(join(dir, "w")));
  });

  it("a single file is held as one; a missing path holds nothing; nothing ever throws", () => {
    writeFileSync(join(dir, "one"), "ONE");
    const r = holdTreeForOverwriteSync(join(dir, "one"), 64);
    keep(r.fds);
    expect(r.fds.map(inoOf)).toEqual([statSync(join(dir, "one"), { bigint: true }).ino]);
    expect(r.plain).toBe(0);
    expect(r.notHeld).toEqual([]);
    expect(r.root).toBeUndefined(); // FR-891: a root only for a folder
    const none = holdTreeForOverwriteSync(join(dir, "none"), 64);
    expect(none).toEqual({ fds: [], plain: 0, notHeld: [] });
    expect(none.root).toBeUndefined();
    // A single file over the cap is listed, still with no root (so it is never taken for a file the removal left).
    const over = holdTreeForOverwriteSync(join(dir, "one"), 0);
    expect(over).toEqual({ fds: [], plain: 1, notHeld: [idOf(join(dir, "one"))] });
    expect(over.root).toBeUndefined();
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
    expect(r).toEqual({ fds: [], plain: 0, notHeld: [] });
    expect(r.notHeld).toHaveLength(r.plain);
    expect(r.root).toBeUndefined();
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

describe("FR-891: stillNamedSync (which of the files not held the removal left under their names)", () => {
  /** A work folder `w` with files `a` and `b`, as the hold with a cap of 0 lists them. */
  function listed() {
    const w = join(dir, "w");
    mkdirSync(w);
    writeFileSync(join(w, "a"), "AAAA");
    writeFileSync(join(w, "b"), "BBBB");
    const r = holdTreeForOverwriteSync(w, 0);
    expect(r.plain).toBe(2);
    expect(r.notHeld).toHaveLength(2);
    return { w, a: join(w, "a"), b: join(w, "b"), root: r.root, notHeld: r.notHeld };
  }

  it("counts the files that are still there, the same files, untouched, in the same folder", () => {
    const { w, b, root, notHeld } = listed();
    expect(stillNamedSync(w, root, notHeld)).toBe(2);
    unlinkSync(b);
    expect(stillNamedSync(w, root, notHeld)).toBe(1);
  });

  it("a file that is gone, and a folder that is gone, count nothing", () => {
    const { w, a, b, root, notHeld } = listed();
    unlinkSync(a);
    unlinkSync(b);
    expect(stillNamedSync(w, root, notHeld)).toBe(0);
    rmSync(w, { recursive: true });
    expect(stillNamedSync(w, root, notHeld)).toBe(0);
  });

  it("another file under the name is not the file (the first one kept alive under a name elsewhere)", () => {
    const { w, a, root, notHeld } = listed();
    renameSync(a, join(dir, "moved-away"));
    writeFileSync(a, "AAAA");
    expect(stillNamedSync(w, root, notHeld)).toBe(1); // only `b`
  });

  it("the identity is compared on its own: an item with the change time of the file under its name but another file's number (or device) counts nothing", () => {
    const { w, a, b, root } = listed();
    const ia = idOf(a);
    expect(stillNamedSync(w, root, [ia])).toBe(1); // the item as the walk saw it
    expect(idOf(b).ino).not.toBe(ia.ino);
    expect(stillNamedSync(w, root, [{ ...ia, ino: idOf(b).ino }])).toBe(0);
    expect(stillNamedSync(w, root, [{ ...ia, dev: ia.dev + 1n }])).toBe(0);
  });

  it("FR-1310 (3): the size is compared on its own: an item with the number and change time of the file under its name but another size counts nothing", () => {
    const { w, a, root } = listed();
    const ia = idOf(a);
    expect(ia.size).toBe(4n); // "AAAA": so 0n below is another size
    expect(stillNamedSync(w, root, [ia])).toBe(1); // the item as the walk saw it
    expect(stillNamedSync(w, root, [{ ...ia, size: ia.size + 1n }])).toBe(0);
    expect(stillNamedSync(w, root, [{ ...ia, size: 0n }])).toBe(0);
    // Only the size differed: the file under the name is the same file, with the change time the item carries.
    const now = lstatSync(a, { bigint: true });
    expect(now.dev).toBe(ia.dev);
    expect(now.ino).toBe(ia.ino);
    expect(now.ctimeNs).toBe(ia.ctimeNs);
    expect(now.size).toBe(ia.size);
  });

  it("the same file touched since the walk (its change time moved) is not taken for untouched", async () => {
    const { w, a, root, notHeld } = listed();
    const before = lstatSync(a, { bigint: true });
    // The system's clock for the change time is coarse (a few milliseconds): wait until a change shows.
    for (let i = 0; i < 400 && lstatSync(a, { bigint: true }).ctimeNs === before.ctimeNs; i++) {
      await new Promise((r) => setTimeout(r, 5));
      chmodSync(a, i % 2 === 0 ? 0o600 : 0o644);
    }
    const after = lstatSync(a, { bigint: true });
    expect(after.ino).toBe(before.ino);
    expect(after.ctimeNs).not.toBe(before.ctimeNs);
    expect(stillNamedSync(w, root, notHeld)).toBe(1); // only `b`
  });

  it("a symbolic link under the name is not the file", () => {
    const { w, a, root, notHeld } = listed();
    renameSync(a, join(dir, "moved-away"));
    symlinkSync(join(dir, "moved-away"), a);
    expect(stillNamedSync(w, root, notHeld)).toBe(1);
  });

  it("the work path now a FILE: nothing is looked at, 0, no throw (also for an item at the work path itself)", () => {
    const { w, root, notHeld } = listed();
    rmSync(w, { recursive: true });
    writeFileSync(w, "");
    expect(stillNamedSync(w, root, notHeld)).toBe(0);
    // An item whose path IS the work path, the very file that is there now: never taken out.
    expect(stillNamedSync(w, folderId(w), [idOf(w)])).toBe(0);
    expect(stillNamedSync(w, root, [idOf(w)])).toBe(0);
  });

  it("the work path now ANOTHER folder (the files moved into it, still the same files): 0", () => {
    const { w, root, notHeld } = listed();
    const other = join(dir, "other");
    mkdirSync(other);
    expect(stillNamedSync(w, folderId(other), notHeld)).toBe(0);
    expect(stillNamedSync(w, root, notHeld)).toBe(2); // the same items, with the folder the walk saw
  });

  it("no root (the hold walked a single file, or nothing): 0; an empty list: 0", () => {
    const { w, root, notHeld } = listed();
    expect(stillNamedSync(w, undefined, notHeld)).toBe(0);
    expect(stillNamedSync(w, root, [])).toBe(0);
  });

  it("an lstat that throws (a path below a file) counts nothing and does not throw", () => {
    const { w, a, b, root, notHeld } = listed();
    const below = { ...idOf(a), path: join(b, "below") };
    expect(() => lstatSync(below.path, { bigint: true, throwIfNoEntry: false })).toThrow(); // ENOTDIR, also with throwIfNoEntry false
    expect(stillNamedSync(w, root, [below])).toBe(0);
    expect(stillNamedSync(w, root, [below, ...notHeld])).toBe(2);
    expect(stillNamedSync(join(b, "below"), root, notHeld)).toBe(0); // the look at the work path itself throws
  });
});
