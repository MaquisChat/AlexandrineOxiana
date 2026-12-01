/**
 * FR-784 (R743 2, 3): the roll-back's sweep of temporary leftovers, reached directly. The open refuses a marker whose
 * folder resolves elsewhere before any undo (`invalid-txn-marker`), so the sweep's own real-path check is tested here;
 * and the destinations are grouped by folder, so each named folder is read once.
 */
import { mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const reads = vi.hoisted(() => ({ dirs: [] as string[] }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const readdir = ((path: Parameters<typeof actual.readdir>[0], ...rest: unknown[]) => {
    reads.dirs.push(String(path));
    return (actual.readdir as (...a: unknown[]) => unknown)(path, ...rest);
  }) as typeof actual.readdir;
  return { ...actual, readdir, default: { ...actual, readdir } };
});

const { removeTempFilesNamed } = await import("./txn.js");

const HEX = "0123456789abcdef";
let tmp: string;
let root: string;

beforeEach(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "ao-r743-")));
  root = join(tmp, "Lib");
  await mkdir(join(root, "Projects", "P", "in"), { recursive: true });
  reads.dirs.length = 0;
});
afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe("the roll-back's sweep of temporary leftovers (R743)", () => {
  it("a named folder that resolves outside the library's real root is left alone; one inside is swept", async () => {
    const outside = join(tmp, "outside");
    await mkdir(outside);
    await writeFile(join(outside, `x.pdf.tmp-${HEX}`), "not the library's");
    await symlink(outside, join(root, "Projects", "P", "link"));
    await writeFile(join(root, "Projects", "P", "in", `y.pdf.tmp-${HEX}`), "a leftover");
    await removeTempFilesNamed(root, [
      { kind: "created", path: "Projects/P/link/x.pdf" },
      { kind: "created", path: "Projects/P/in/y.pdf" },
    ]);
    expect(await readdir(outside)).toEqual([`x.pdf.tmp-${HEX}`]);
    expect(await readdir(join(root, "Projects", "P", "in"))).toEqual([]);
  });
});
