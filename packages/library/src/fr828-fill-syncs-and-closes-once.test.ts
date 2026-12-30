/**
 * FR-828 Part 0 (Ruling R882): the zeroing of a held copy, seen through `node:fs` itself. For each held descriptor the
 * fill writes the zeros, then syncs them (`fsync`, after the last write), then closes the descriptor, and closes it
 * EXACTLY ONCE (a second close of the same number could close a descriptor the process has opened meanwhile).
 *
 * In a file of its own: `node:fs`'s `write`, `fsync`, `close` and `closeSync` are replaced, for this file only, by spies
 * that call the real functions (the spies keep the real functions' own properties, so that `promisify` treats them
 * alike). A close is counted of either kind, the callback `close` and the synchronous `closeSync`.
 *
 * Only the modules vitest transforms (this file, lock-overwrites.ts, fs/shred.ts, and import/sqlite-copy.ts, which
 * lock-overwrites.ts imports for the free space and which calls none of the four) get these spies; Node's own
 * `writeFileSync` and `rmSync` close through Node's internal functions, and vitest's own file access gets the real
 * `node:fs`. Between the clearing of the spies and the end of the zeroing the only other callers of the spied
 * `closeSync` are the hold's refusals and its error path (shred.ts) and `giveUp` (lock-overwrites.ts). Here none of them
 * runs (both files are regular with one name, and nothing fails), and that is checked: no close of any number, of
 * either kind, comes before the end of the hold (the `onHold` seam marks that moment). A refused number could otherwise
 * be opened again by the next open and held, and its refusal's close counted for it. From the end of the hold every held
 * number stays open until its own close, so no other file can take it before then.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import * as fs from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entryCount, heldCount, holdRemoveAndOwn, lockOverwriteSeams, overwritesSettled } from "./lock-overwrites.js";

vi.mock("node:fs", async (orig) => {
  const real = await orig<typeof import("node:fs")>();
  /** A spy that calls `f` and carries `f`'s own symbol properties (e.g. how `promisify` names `write`'s results). */
  const spy = <F extends (...args: never[]) => unknown>(f: F): F => {
    const s = vi.fn(f);
    for (const k of Object.getOwnPropertySymbols(f)) Object.defineProperty(s, k, Object.getOwnPropertyDescriptor(f, k)!);
    return s as unknown as F;
  };
  const mocked = { ...real, write: spy(real.write), fsync: spy(real.fsync), close: spy(real.close), closeSync: spy(real.closeSync) };
  return { ...mocked, default: mocked };
});

const writeSpy = () => vi.mocked(fs.write);
const fsyncSpy = () => vi.mocked(fs.fsync);
const closeSpy = () => vi.mocked(fs.close);
const closeSyncSpy = () => vi.mocked(fs.closeSync);

let scratch: string;

/** The order numbers (vitest's invocationCallOrder) of the calls of `f` whose first argument is `fd`. */
function callsOn(f: { mock: { calls: unknown[][]; invocationCallOrder: number[] } }, fd: number): number[] {
  return f.mock.calls.flatMap((c, i) => (c[0] === fd ? [f.mock.invocationCallOrder[i]!] : []));
}

/** Called by the `onHold` seam: its call's order number marks the end of the hold (all opens done, no name removed). */
const holdEnded = vi.fn();
/** The order numbers of every close of `fd`, of either kind (`close` and `closeSync`), in the order they were made. */
const closesOn = (fd: number): number[] => [...callsOn(closeSpy(), fd), ...callsOn(closeSyncSpy(), fd)].sort((a, b) => a - b);

/** A work folder with a 3 MB file (three 1 MB writes) and a small one; the lock's bound already past. */
async function heldAndFilled(): Promise<number[]> {
  const path = join(scratch, "w");
  mkdirSync(path);
  writeFileSync(join(path, "decoded.wav"), Buffer.alloc(3 * 1024 * 1024, 7));
  writeFileSync(join(path, "partial.txt"), "words");
  const held: number[] = [];
  lockOverwriteSeams.beforeFill = async (fd) => void held.push(fd);
  lockOverwriteSeams.onHold = () => holdEnded();
  holdEnded.mockClear();
  writeSpy().mockClear();
  fsyncSpy().mockClear();
  closeSpy().mockClear();
  closeSyncSpy().mockClear();
  holdRemoveAndOwn(path, () => fs.rmSync(path, { recursive: true, force: true }), { root: scratch, projectId: "P1", at: Date.now() - 300, boundMs: 300 });
  expect(await overwritesSettled("P1", Date.now() + 10_000)).toEqual({ pending: 0 });
  expect(holdEnded).toHaveBeenCalledTimes(1);
  // No close of any number before the hold ended: nothing was refused, so no close can be counted for a reused number.
  const holdEnd = holdEnded.mock.invocationCallOrder[0]!;
  expect([...closeSpy().mock.invocationCallOrder, ...closeSyncSpy().mock.invocationCallOrder].filter((o) => o < holdEnd)).toEqual([]);
  return held;
}

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "ao-fr828-fill-"));
  lockOverwriteSeams.log = () => {};
});

afterEach(async (ctx) => {
  lockOverwriteSeams.beforeFill = undefined;
  lockOverwriteSeams.onHold = undefined;
  lockOverwriteSeams.log = undefined;
  const leak = entryCount() !== 0 || heldCount() !== 0 ? `the test "${ctx.task.name}" left the lock-overwrite registry not empty: ${entryCount()} entries, ${heldCount()} descriptors` : undefined;
  if (leak) lockOverwriteSeams.settle();
  await rm(scratch, { recursive: true, force: true });
  if (leak) throw new Error(leak);
});

describe("FR-828 Part 0: the fill syncs the zeros, then closes each held descriptor once", () => {
  it("fsync is called for each held descriptor after its last write and before its close (R27: a fill without fsync fails here)", async () => {
    const held = await heldAndFilled();
    expect(held).toHaveLength(2);
    for (const fd of held) {
      const writes = callsOn(writeSpy(), fd);
      const syncs = callsOn(fsyncSpy(), fd);
      const closes = closesOn(fd); // the first close of either kind
      expect(writes.length).toBeGreaterThanOrEqual(1);
      expect(syncs).toHaveLength(1);
      expect(closes.length).toBeGreaterThanOrEqual(1);
      expect(syncs[0]!).toBeGreaterThan(Math.max(...writes));
      expect(syncs[0]!).toBeLessThan(Math.min(...closes));
    }
    expect(callsOn(writeSpy(), held[0]!)).toHaveLength(3); // the 3 MB copy, first (largest first), in 1 MB writes
  });

  it("each held descriptor is closed exactly once, by close or closeSync (R09, L04: a second close in the fill's finally fails here)", async () => {
    const held = await heldAndFilled();
    expect(held).toHaveLength(2);
    expect(held.map((fd) => closesOn(fd).length)).toEqual([1, 1]);
    expect(heldCount()).toBe(0);
  });
});
