/**
 * FR-886: the second look of `overwriteDetached` before it leaves a file with holes un-overwritten, seen through
 * `node:fs` itself. A file that does not fit at the first look is synced, then looked at AGAIN (a fresh `fstat`: its
 * link count and its blocks as they are after the sync), and only then refused; nothing is written to it.
 *
 * In a file of its own: `node:fs`'s `fstat`, `fsync` and `write` are replaced, for this file only, by spies that call
 * the real functions (they keep the real functions' own properties, so that `promisify` treats them alike). A test can
 * change what one `fstat` answers (`alter`). Only the modules vitest transforms (this file and fs/shred.ts) get them.
 */
import { closeSync, fstatSync, ftruncateSync, openSync, readSync, unlinkSync, writeSync, type BigIntStats } from "node:fs";
import * as fs from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NoRoomToZero, overwriteDetached } from "./shred.js";

/** What a test puts in the place of an `fstat` answer: called with the descriptor, the answer and the call's number (from 1). */
const alter = vi.hoisted(() => ({ fn: undefined as undefined | ((fd: number, st: unknown, nth: number) => unknown), calls: 0 }));

vi.mock("node:fs", async (orig) => {
  const real = await orig<typeof import("node:fs")>();
  /** A spy that calls `f` and carries `f`'s own symbol properties (e.g. how `promisify` names `write`'s results). */
  const spy = <F extends (...args: never[]) => unknown>(f: F): F => {
    const s = vi.fn(f);
    for (const k of Object.getOwnPropertySymbols(f)) Object.defineProperty(s, k, Object.getOwnPropertyDescriptor(f, k)!);
    return s as unknown as F;
  };
  const fstat = (fd: number, options: unknown, cb: (err: unknown, st?: unknown) => void) =>
    (real.fstat as unknown as (fd: number, options: unknown, cb: (err: unknown, st?: unknown) => void) => void)(fd, options, (err, st) => {
      if (err || !alter.fn) return cb(err, st);
      cb(null, alter.fn(fd, st, ++alter.calls));
    });
  const mocked = { ...real, fstat: spy(fstat as never), fsync: spy(real.fsync), write: spy(real.write) };
  return { ...mocked, default: mocked };
});

const MB = 1024 * 1024;
const MARKER = "SPARSE-MARKER-0002";
let dir: string;
const opened: number[] = [];

/** The order numbers (vitest's invocationCallOrder) of the calls of `f` whose first argument is `fd`. */
function callsOn(f: unknown, fd: number): number[] {
  const m = (f as { mock: { calls: unknown[][]; invocationCallOrder: number[] } }).mock;
  return m.calls.flatMap((c, i) => (c[0] === fd ? [m.invocationCallOrder[i]!] : []));
}

/** A nameless file of 8 MB that is one hole but for a marker at its start; undefined where files have no holes. */
function sparseNameless(): { fd: number; reader: number } | undefined {
  const p = join(dir, "holes.bin");
  const fd = openSync(p, "w+");
  const reader = openSync(p, "r");
  opened.push(fd, reader);
  ftruncateSync(fd, 8 * MB);
  writeSync(fd, MARKER, 0);
  unlinkSync(p);
  const st = fstatSync(fd, { bigint: true });
  return st.blocks * 512n < st.size ? { fd, reader } : undefined;
}
const marker = (fd: number) => {
  const b = Buffer.alloc(MARKER.length);
  readSync(fd, b, 0, b.length, 0);
  return b.toString();
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ao-fr886-look-"));
  alter.fn = undefined;
  alter.calls = 0;
  vi.mocked(fs.fstat).mockClear();
  vi.mocked(fs.fsync).mockClear();
  vi.mocked(fs.write).mockClear();
});
afterEach(async () => {
  alter.fn = undefined;
  for (const fd of opened.splice(0)) {
    try {
      closeSync(fd);
    } catch {
      // closed by the test
    }
  }
  await rm(dir, { recursive: true, force: true });
});

describe("FR-886: the second look before a file with holes is left un-overwritten", () => {
  it("a refusal comes after one sync and a second fstat, in that order, and after no write", async (ctx) => {
    const f = sparseNameless();
    if (!f) return ctx.skip(); // a file system without holes cannot show this
    await expect(overwriteDetached(f.fd, async () => 1 * MB)).rejects.toBeInstanceOf(NoRoomToZero);
    const stats = callsOn(fs.fstat, f.fd);
    const syncs = callsOn(fs.fsync, f.fd);
    expect(stats).toHaveLength(2);
    expect(syncs).toHaveLength(1);
    expect(syncs[0]!).toBeGreaterThan(stats[0]!);
    expect(syncs[0]!).toBeLessThan(stats[1]!);
    expect(callsOn(fs.write, f.fd)).toEqual([]);
    expect(marker(f.reader)).toBe(MARKER);
  });

  it("a file that fits at the first look is not synced before its zeros: one fstat, one sync after the last write", async (ctx) => {
    const f = sparseNameless();
    if (!f) return ctx.skip();
    expect(await overwriteDetached(f.fd, async () => Number.POSITIVE_INFINITY)).toBe(true);
    const writes = callsOn(fs.write, f.fd);
    const syncs = callsOn(fs.fsync, f.fd);
    expect(callsOn(fs.fstat, f.fd)).toHaveLength(1);
    expect(writes).toHaveLength(8);
    expect(syncs).toHaveLength(1);
    expect(syncs[0]!).toBeGreaterThan(Math.max(...writes));
  });

  it("the second look uses the file's numbers as they are after the sync: a file that holds its whole size by then is zeroed, not refused", async (ctx) => {
    const f = sparseNameless();
    if (!f) return ctx.skip();
    // The second fstat answers what a file system that allots blocks late would answer once the sync has run: the
    // whole size held. (The first answer is the real one: all but the marker's block is a hole.)
    alter.fn = (_fd, st, nth) => {
      const real = st as BigIntStats;
      return nth === 2 ? Object.assign(Object.create(Object.getPrototypeOf(real) as object), real, { blocks: real.size / 512n }) : real;
    };
    let asked = 0;
    expect(await overwriteDetached(f.fd, async () => (asked++, 1 * MB))).toBe(true);
    expect(asked).toBe(1); // the second look found nothing to grow, and did not ask
    expect(marker(f.reader)).not.toBe(MARKER);
    expect(fstatSync(f.reader, { bigint: true }).blocks * 512n).toBeGreaterThanOrEqual(8n * BigInt(MB));
  });

  it("a name that reaches the file at the second look: false, nothing written, not refused for want of room", async (ctx) => {
    const f = sparseNameless();
    if (!f) return ctx.skip();
    alter.fn = (_fd, st, nth) => {
      const real = st as BigIntStats;
      return nth === 2 ? Object.assign(Object.create(Object.getPrototypeOf(real) as object), real, { nlink: 1n }) : real;
    };
    let asked = 0;
    expect(await overwriteDetached(f.fd, async () => (asked++, 1 * MB))).toBe(false);
    expect(asked).toBe(1);
    expect(callsOn(fs.write, f.fd)).toEqual([]);
    expect(marker(f.reader)).toBe(MARKER);
  });
});
