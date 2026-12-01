/**
 * FR-654 M4: a folder whose name merely BEGINS with two dots (`..data`) is inside the scanned folder; only `..` as a
 * whole segment leads outside (the shape R233 M2 fixed in fs/inside-library.ts).
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OutsidePolicy } from "./outside.js";

let tmp: string;
beforeEach(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "ao-outside-")));
});
afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe("OutsidePolicy.check: what is inside the source's folder (FR-654 M4)", () => {
  it("a file in a sub-folder named `..data` (or `...`) is inside; one beside the folder is not", async () => {
    const root = join(tmp, "Papers");
    await mkdir(join(root, "..data"), { recursive: true });
    await mkdir(join(root, "..."), { recursive: true });
    await writeFile(join(root, "..data", "a.pdf"), "a");
    await writeFile(join(root, "...", "b.pdf"), "b");
    await writeFile(join(root, "..c.pdf"), "c");
    await writeFile(join(tmp, "beside.pdf"), "d");
    const policy = (await OutsidePolicy.create([root], []))!;
    expect((await policy.check(join(root, "..data", "a.pdf"))).ok).toBe(true);
    expect((await policy.check(join(root, "...", "b.pdf"))).ok).toBe(true);
    expect((await policy.check(join(root, "..c.pdf"))).ok).toBe(true);
    expect((await policy.check(join(tmp, "beside.pdf"))).ok).toBe(false);
    expect((await policy.check(join(root, "..", "beside.pdf"))).ok).toBe(false);
  });

  it("the folder itself and a file directly in it are inside; a folder whose name only starts like it is not", async () => {
    const root = join(tmp, "Papers");
    await mkdir(root, { recursive: true });
    await mkdir(join(tmp, "Papers2"), { recursive: true });
    await writeFile(join(root, "a.pdf"), "a");
    await writeFile(join(tmp, "Papers2", "b.pdf"), "b");
    const policy = (await OutsidePolicy.create([root], []))!;
    expect((await policy.check(root)).ok).toBe(true);
    expect((await policy.check(join(root, "a.pdf"))).ok).toBe(true);
    expect((await policy.check(join(tmp, "Papers2", "b.pdf"))).ok).toBe(false);
  });
});
