/**
 * FR-1303: `openForWriting` answers whether a handle of this process has the folder's lock. It asks the map of claims,
 * whose keys are made from the folder's real path, or from `resolve(root)` where the real path cannot be read. The
 * question has to make its key the same way, or a spelling that `resolve` alone brings to the folder (dotted, up and
 * back, relative) is told "not open for writing here" while it is.
 *
 * Not held here, and still open (kin of FR-1219 (3) and FR-1254 (2)): a spelling through a symbolic link, asked while
 * the real path cannot be read, does not meet the claim; `resolve` does not follow links.
 *
 * The real path is watched and made to fail through `node:fs/promises`, mocked with the real function as the default.
 * The temp folder is named by its real path, so that a claim made at a readable opening has the text `resolve` gives.
 */
import { mkdir, mkdtemp, rm, symlink, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:fs/promises", async (orig) => {
  const actual = await orig<typeof import("node:fs/promises")>();
  return { ...actual, realpath: vi.fn(actual.realpath) };
});
import * as fsp from "node:fs/promises";
const real = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");

import { createLibrary, openLibrary, type Deps, type Library } from "./index.js";
import { keepLockFile, openForWriting } from "./library.js";
import { acquireLock, releaseLock } from "./lock.js";

let tmp: string;
let root: string;
let asked: string[];
let open: Library[];

function mkDeps(over: Partial<Deps> = {}): Deps {
  return {
    clock: () => new Date("2026-11-09T10:00:00Z"),
    deviceId: "dev-A",
    hostname: "host-A",
    pid: 100,
    isPidAlive: () => true,
    appConfigDir: join(tmp, "config"),
    settleMs: 0,
    setInterval: () => ({}),
    clearInterval: () => {},
    ...over,
  };
}
const depsB = () => mkDeps({ deviceId: "dev-B", hostname: "host-B", pid: 200 });

/** From now on every ask for a real path fails with `code` (and is noted). */
const unreadable = (code = "EACCES") =>
  vi.mocked(fsp.realpath).mockImplementation((async (p: unknown) => {
    asked.push(String(p));
    throw Object.assign(new Error(code === "EIO" ? "i/o error" : "permission denied"), { code });
  }) as unknown as typeof fsp.realpath);
/** Real paths are read as usual, and each ask is noted. */
const readable = () =>
  vi.mocked(fsp.realpath).mockImplementation(((p: unknown, ...rest: unknown[]) => {
    asked.push(String(p));
    return (real.realpath as (...a: unknown[]) => unknown)(p, ...rest);
  }) as unknown as typeof fsp.realpath);
const keep = (lib: Library): Library => (open.push(lib), lib);

const dotted = () => `${root}/.`;
const upAndBack = () => `${tmp}/Other/../Lib`;
const relativePath = () => relative(process.cwd(), root);

beforeEach(async () => {
  tmp = await real.realpath(await mkdtemp(join(tmpdir(), "fr1303-")));
  root = join(tmp, "Lib");
  asked = [];
  open = [];
  vi.mocked(fsp.realpath).mockImplementation(real.realpath as typeof fsp.realpath);
  await mkdir(join(tmp, "Other", "Lib"), { recursive: true });
  await (await createLibrary(root, "Mine", mkDeps())).close();
});
afterEach(async () => {
  for (const lib of open) await lib.close().catch(() => {});
  vi.mocked(fsp.realpath).mockImplementation(real.realpath as typeof fsp.realpath);
  await rm(tmp, { recursive: true, force: true });
});

describe("FR-1303: whether this process has the folder open for writing, asked by another spelling of the folder", () => {
  it.each([
    ["a dotted path", dotted, "EACCES"],
    ["a path that goes up and comes back", upAndBack, "EACCES"],
    ["a relative path", relativePath, "EIO"],
  ])("the real path cannot be read from the opening on: %s finds the opening", async (_, spelled, code) => {
    unreadable(code);
    const lib = keep(await openLibrary(root, mkDeps()));
    expect(lib.mode).toBe("read-write");
    asked = [];
    expect(await openForWriting(spelled())).toBe(true);
    // The key was made without the real path, from the spelling asked.
    expect(asked).toEqual([spelled()]);
  });

  it.each([
    ["a dotted path", dotted, "EIO"],
    ["a relative path", relativePath, "EACCES"],
  ])("the real path can be read at the opening and not at the question: %s finds the opening", async (_, spelled, code) => {
    const lib = keep(await openLibrary(root, mkDeps()));
    expect(lib.mode).toBe("read-write");
    unreadable(code);
    expect(await openForWriting(spelled())).toBe(true);
    expect(asked).toEqual([spelled()]);
  });

  it("the real path cannot be read: the folder's own path finds the opening; another folder of the same name, a closed one and one never opened do not", async () => {
    const never = join(tmp, "Never");
    await (await createLibrary(never, "Never", mkDeps())).close();
    unreadable();
    const lib = keep(await openLibrary(root, mkDeps()));
    const spellings = [root, dotted(), upAndBack(), relativePath()];
    const during = {
      mode: lib.mode,
      own: await openForWriting(root),
      sameName: await openForWriting(join(tmp, "Other", "Lib")),
      sameNameDotted: await openForWriting(`${join(tmp, "Other", "Lib")}/.`),
      never: await openForWriting(never),
      notThere: await openForWriting(join(tmp, "Nothing")),
    };
    await lib.close();
    const after: boolean[] = [];
    for (const s of spellings) after.push(await openForWriting(s));
    expect({ during, after }).toEqual({
      during: { mode: "read-write", own: true, sameName: false, sameNameDotted: false, never: false, notThere: false },
      after: [false, false, false, false],
    });
  });

  it("the real path cannot be read: a library that is open here read-only only is not open for writing, by any spelling", async () => {
    // Another live computer has the lock (on disk only: no opening, so no claim in this process).
    expect(await acquireLock(root, depsB())).toEqual({ acquired: true });
    try {
      unreadable();
      const lib = keep(await openLibrary(root, mkDeps()));
      expect(lib.mode).toBe("read-only");
      const got: boolean[] = [];
      for (const s of [root, dotted(), upAndBack(), relativePath()]) got.push(await openForWriting(s));
      expect(got).toEqual([false, false, false, false]);
    } finally {
      vi.mocked(fsp.realpath).mockImplementation(real.realpath as typeof fsp.realpath);
      await releaseLock(root, depsB());
    }
  });

  it("the real path cannot be read: a second, read-only opening beside the writing one leaves the folder open for writing, and its end too", async () => {
    unreadable();
    const first = keep(await openLibrary(root, mkDeps()));
    const second = keep(await openLibrary(root, mkDeps()));
    expect({ first: first.mode, second: second.mode }).toEqual({ first: "read-write", second: "read-only" });
    expect(await openForWriting(root)).toBe(true);
    await second.close();
    expect(await openForWriting(root)).toBe(true);
    await first.close();
    expect(await openForWriting(root)).toBe(false);
  });

  it("while the lock is being given back, the folder is no longer open for writing (the claim is still there, not held)", async () => {
    const lib = keep(await openLibrary(root, mkDeps()));
    expect(await openForWriting(dotted())).toBe(true);
    // The giving back asks for the folder's real path after the claim has stopped being held and before the claim
    // is taken away. The question is put at that moment (once; its own ask for the real path is let through).
    const during: boolean[] = [];
    let asking = false;
    vi.mocked(fsp.realpath).mockImplementation((async (p: unknown) => {
      if (!asking && during.length === 0) {
        asking = true;
        during.push(await openForWriting(dotted()));
        asking = false;
      }
      throw Object.assign(new Error("i/o error"), { code: "EIO", path: String(p) });
    }) as unknown as typeof fsp.realpath);
    await lib.close();
    expect(during).toEqual([false]);
    expect(await openForWriting(dotted())).toBe(false);
  });

  /**
   * Two writing openings of the one folder: the lock file of the first is taken away from outside, so the second takes
   * the lock and its claim keeps the first one's below it. Gives what `openForWriting` says while `closing` gives the
   * lock back (asked as in the test above: at the giving back's own ask for the real path, the claim no longer held).
   */
  const askedWhileGivingBack = async (closing: Library): Promise<boolean[]> => {
    const during: boolean[] = [];
    let asking = false;
    vi.mocked(fsp.realpath).mockImplementation((async (p: unknown) => {
      if (!asking && during.length === 0) {
        asking = true;
        during.push(await openForWriting(dotted()));
        asking = false;
      }
      throw Object.assign(new Error("i/o error"), { code: "EIO", path: String(p) });
    }) as unknown as typeof fsp.realpath);
    await closing.close();
    vi.mocked(fsp.realpath).mockImplementation(real.realpath as typeof fsp.realpath);
    return during;
  };
  const twoWritingOpenings = async (): Promise<[Library, Library]> => {
    const first = keep(await openLibrary(root, mkDeps()));
    await unlink(join(root, ".lock"));
    const second = keep(await openLibrary(root, mkDeps()));
    expect({ first: first.mode, second: second.mode }).toEqual({ first: "read-write", second: "read-write" });
    expect(await openForWriting(dotted())).toBe(true);
    return [first, second];
  };

  it("an opening that took the claim over gives the lock back while the one below it still holds: the folder stays open for writing", async () => {
    const [first, second] = await twoWritingOpenings();
    // At that moment the upper claim is not held and the one below it is.
    expect(await askedWhileGivingBack(second)).toEqual([true]);
    expect(await openForWriting(dotted())).toBe(true);
    await first.close();
    expect(await openForWriting(dotted())).toBe(false);
  });

  it("an opening that took the claim over gives the lock back after the one below it has ended: the folder is no longer open for writing", async () => {
    const [first, second] = await twoWritingOpenings();
    await first.close();
    expect(await openForWriting(dotted())).toBe(true);
    // At that moment the upper claim is not held, and the one below it is still there and not held either.
    expect(await askedWhileGivingBack(second)).toEqual([false]);
    expect(await openForWriting(dotted())).toBe(false);
  });

  /**
   * Three writing openings of the one folder, each taking the claim over from the one before (its lock file taken away
   * from outside each time): the third's claim keeps the second's below it, and that one the first's. The two tests
   * with it ask through `askedWhileGivingBack`, so they lean, as the two above do, on the giving back asking for the
   * real path after its claim is no longer held and before the claim is put back or removed.
   */
  const threeWritingOpenings = async (): Promise<[Library, Library, Library]> => {
    const [first, second] = await twoWritingOpenings();
    await unlink(join(root, ".lock"));
    const third = keep(await openLibrary(root, mkDeps()));
    expect(third.mode).toBe("read-write");
    expect(await openForWriting(dotted())).toBe(true);
    return [first, second, third];
  };
  /**
   * No claim on the folder is left in this process, held or not: `free` of `keepLockFile` says so once the step that
   * asked has let go. Only the map of claims is asked; nothing here says whether a lock file is there or gone.
   */
  const noClaimLeft = async (): Promise<boolean> => {
    const { letGo, free } = await keepLockFile(root, mkDeps());
    letGo();
    return free();
  };

  it("three openings stacked, the middle one ended: the top one gives the lock back while only the lowest still holds, and the folder stays open for writing", async () => {
    const [first, second, third] = await threeWritingOpenings();
    await second.close();
    expect(await openForWriting(dotted())).toBe(true);
    // At that moment neither the top claim nor the one below it is held; the lowest, two steps down, is.
    expect(await askedWhileGivingBack(third)).toEqual([true]);
    expect(await openForWriting(dotted())).toBe(true);
    await first.close();
    expect(await openForWriting(dotted())).toBe(false);
    expect(await noClaimLeft()).toBe(true);
  });

  it("three openings stacked, the middle and the lowest ended: the top one gives the lock back, and the folder is no longer open for writing", async () => {
    const [first, second, third] = await threeWritingOpenings();
    await second.close();
    await first.close();
    expect(await openForWriting(dotted())).toBe(true);
    // At that moment none of the three claims is held, and all three are still there.
    expect(await askedWhileGivingBack(third)).toEqual([false]);
    expect(await openForWriting(dotted())).toBe(false);
    expect(await noClaimLeft()).toBe(true);
  });

  it("three openings stacked, the top and the lowest ended: the middle one still holds, and the folder stays open for writing until it ends", async () => {
    const [first, second, third] = await threeWritingOpenings();
    // The top one's end puts back the claim directly below it, the middle one's, and not the lowest.
    await third.close();
    expect(await openForWriting(dotted())).toBe(true);
    await first.close();
    expect(await openForWriting(dotted())).toBe(true);
    await second.close();
    expect(await openForWriting(dotted())).toBe(false);
    expect(await noClaimLeft()).toBe(true);
  });

  it("four openings stacked, the two middle ones ended: the top one gives the lock back while only the lowest still holds, and the folder stays open for writing", async () => {
    const [first, second, third] = await threeWritingOpenings();
    await unlink(join(root, ".lock"));
    const fourth = keep(await openLibrary(root, mkDeps()));
    expect(fourth.mode).toBe("read-write");
    await second.close();
    await third.close();
    expect(await openForWriting(dotted())).toBe(true);
    // At that moment the top claim and the two below it are not held; the lowest, three steps down, is.
    expect(await askedWhileGivingBack(fourth)).toEqual([true]);
    expect(await openForWriting(dotted())).toBe(true);
    await first.close();
    expect(await openForWriting(dotted())).toBe(false);
    expect(await noClaimLeft()).toBe(true);
  });

  it("the real path can be read: it is asked first, once per question, so a symbolic link to the folder finds the opening", async () => {
    const link = join(tmp, "Link");
    await symlink(root, link);
    const lib = keep(await openLibrary(root, mkDeps()));
    expect(lib.mode).toBe("read-write");
    readable();
    const spellings = [root, dotted(), link, upAndBack(), relativePath()];
    const got: boolean[] = [];
    for (const s of spellings) got.push(await openForWriting(s));
    expect(got).toEqual([true, true, true, true, true]);
    expect(asked).toEqual(spellings);
    expect(await openForWriting(join(tmp, "Other", "Lib"))).toBe(false);
    await lib.close();
    expect(await openForWriting(link)).toBe(false);
  });
});
