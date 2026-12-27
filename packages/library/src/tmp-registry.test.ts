/**
 * FR-1014: `holdPlace` at a lock, when another thread of the process makes or renames a file in the work folder in the
 * very moment of its removal. The writer is played by a seam right after the removal, so that it always falls there.
 */
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { heldTemp, holdPlace, releasePlace } from "./tmp-registry.js";

const seam: { afterRemoval?: (path: string) => void } = {};
vi.mock("node:fs", async (orig) => {
  const real = await orig<typeof import("node:fs")>();
  return {
    ...real,
    rmSync: (...a: Parameters<typeof real.rmSync>) => {
      real.rmSync(...a);
      seam.afterRemoval?.(String(a[0]));
    },
  };
});

let dir: string;
let folder: string;
let removals: number;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ao-hold-place-"));
  folder = join(dir, "find-x");
  removals = 0;
});
afterEach(() => {
  seam.afterRemoval = undefined;
  heldTemp.delete(basename(folder));
  rmSync(dir, { recursive: true, force: true });
});

/** The folder is there with a readable file in it. */
function written(): void {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "handed-over"), "readable");
}
/** A late writer that is there again after each of the first `times` removals. */
function lateWriter(times: number): void {
  seam.afterRemoval = (path) => {
    if (path === folder && ++removals <= times) {
      written();
      throw Object.assign(new Error("not empty"), { code: "ENOTEMPTY" });
    }
  };
}

describe("holdPlace", () => {
  for (const times of [0, 1, 3]) {
    it(`a file that comes into the folder during ${times} removals: when it has returned an empty file holds the place`, () => {
      written();
      lateWriter(times);
      holdPlace(folder);
      expect(lstatSync(folder).isFile()).toBe(true);
      expect([readFileSync(folder, "utf8"), heldTemp.has("find-x"), removals]).toEqual(["", true, times + 1]);
      seam.afterRemoval = undefined;
      releasePlace(folder);
      expect([existsSync(folder), heldTemp.has("find-x")]).toEqual([false, false]);
    });
  }

  it("a folder that never goes: it gives up after a few tries, throws nothing, and the name is held", () => {
    written();
    lateWriter(Infinity);
    holdPlace(folder);
    expect(removals).toBeGreaterThan(1);
    expect(removals).toBeLessThanOrEqual(20);
    expect(heldTemp.has("find-x")).toBe(true);
  });

  it("the folder above is not there: one try, and nothing is made", () => {
    lateWriter(0);
    rmSync(dir, { recursive: true });
    holdPlace(folder);
    expect([removals, existsSync(dir), heldTemp.has("find-x")]).toEqual([1, false, true]);
  });
});
