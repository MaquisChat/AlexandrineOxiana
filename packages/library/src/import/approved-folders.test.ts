/**
 * `approved-import-folders.json` (a writer found by Task 68's wider search, fix round 1): the
 * registry's rule. A read error other than "missing" refuses `rememberApprovedFolders` and writes
 * nothing; damaged content is kept aside as `approved-import-folders.json.corrupt-<stamp>` before a
 * fresh store is written, and a device-level notice says so. Reading stays as it was: anything it
 * cannot read approves nothing (an import then asks again), and reading never writes.
 */
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({ failRead: undefined as string | undefined }));
vi.mock("node:fs/promises", async (orig) => {
  const real = await orig<typeof import("node:fs/promises")>();
  const readFile = (async (p: unknown, ...rest: unknown[]) => {
    if (io.failRead && String(p).endsWith(io.failRead)) throw Object.assign(new Error("EIO: i/o error, read"), { code: "EIO" });
    return (real.readFile as (...a: unknown[]) => unknown)(p, ...rest);
  }) as typeof real.readFile;
  return { ...real, default: { ...real, readFile }, readFile };
});

import { deviceNoticesIdle, readDeviceNotices } from "../device-notices.js";
import { ApprovedFoldersUnreadableError, approvedFolders, carryApprovedFolders, rememberApprovedFolders } from "./approved-folders.js";

const FILE = "approved-import-folders.json";
let dir: string;
let a: string;
let b: string;
const lib = () => ({ id: "L1", appConfigDir: join(dir, "config") });
const cfg = (n: string) => join(dir, "config", n);

beforeEach(async () => {
  io.failRead = undefined;
  dir = await mkdtemp(join(tmpdir(), "ao-approved-"));
  await mkdir(join(dir, "config"));
  a = join(dir, "A");
  b = join(dir, "B");
  await mkdir(a);
  await mkdir(b);
});
afterEach(async () => {
  io.failRead = undefined;
  await deviceNoticesIdle();
  await rm(dir, { recursive: true, force: true });
});

async function snapshot(): Promise<Record<string, string>> {
  const failing = io.failRead;
  io.failRead = undefined;
  const out: Record<string, string> = {};
  for (const n of (await readdir(join(dir, "config"))).sort()) out[n] = await readFile(cfg(n), "utf8").catch(() => "<not a file>");
  io.failRead = failing;
  return out;
}

describe("approved-import-folders.json", () => {
  it("missing on a fresh folder: nothing approved yet; remembering works; two at once both land", async () => {
    expect(await approvedFolders(lib())).toEqual([]);
    await Promise.all([rememberApprovedFolders(lib(), [a]), rememberApprovedFolders(lib(), [b])]);
    expect((await approvedFolders(lib())).length).toBe(2);
  });

  const unreadable: Array<[string, () => Promise<void>]> = [
    [
      "a passing I/O error (the file itself is intact)",
      async () => {
        await writeFile(cfg(FILE), JSON.stringify({ Other: ["/x/y"] }));
        io.failRead = FILE;
      },
    ],
    ["a directory in its place", () => mkdir(cfg(FILE))],
    ["a link that cannot be followed (stands in for no permission when the tests run as root)", () => symlink(cfg(FILE), cfg(FILE))],
  ];
  for (const [what, make] of unreadable) {
    it(`${what}: remembering is refused in plain words (no path) and nothing is written; reading approves nothing`, async () => {
      await make();
      const before = await snapshot();
      const err = await rememberApprovedFolders(lib(), [a]).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ApprovedFoldersUnreadableError);
      expect((err as Error).message).toMatch(/folders approved for imports/);
      expect((err as Error).message).not.toContain(dir);
      expect(await approvedFolders(lib())).toEqual([]);
      expect(await snapshot()).toEqual(before);
    });
  }

  for (const [what, content] of [
    ["invalid JSON", "{ nope"],
    ["the wrong shape", "[1, 2]"],
    ["an entry this app cannot use", JSON.stringify({ Other: ["relative/folder"] })],
  ] as const) {
    it(`${what}: kept aside as approved-import-folders.json.corrupt-<stamp>, the new folder written, one notice`, async () => {
      await writeFile(cfg(FILE), content);
      expect(await rememberApprovedFolders(lib(), [a])).toBe(1);
      const kept = (await readdir(join(dir, "config"))).filter((n) => n.startsWith(`${FILE}.corrupt-`));
      expect(kept).toHaveLength(1);
      expect(await readFile(cfg(kept[0]!), "utf8")).toBe(content);
      expect((await approvedFolders(lib())).length).toBe(1);
      await deviceNoticesIdle();
      expect((await readDeviceNotices(join(dir, "config"))).map((n) => n.kind)).toEqual(["approved-folders-list-set-aside"]);
    });
  }
});

describe("FR-1134: after a split, the library that stays keeps the folders approved for imports", () => {
  const config = () => join(dir, "config");
  const read = async () => JSON.parse(await readFile(cfg(FILE), "utf8")) as Record<string, string[]>;
  const at = (id: string) => ({ id, appConfigDir: config() });

  it("the list is copied as its stored words, and the library it came from keeps it; a second copy changes no byte", async () => {
    await rememberApprovedFolders(at("L1"), [a, b]);
    await writeFile(cfg(FILE), JSON.stringify({ ...(await read()), Other: ["/x/y"] }, null, 2));
    const list = await approvedFolders(at("L1"));
    await carryApprovedFolders(config(), "L1", "R1");
    expect(await read()).toEqual({ L1: list, Other: ["/x/y"], R1: list });
    const once = await snapshot();
    await carryApprovedFolders(config(), "L1", "R1");
    expect(await snapshot()).toEqual(once);
    // What is approved later stays with the library it was approved for.
    const c = join(dir, "C");
    await mkdir(c);
    await rememberApprovedFolders(at("L1"), [c]);
    expect(await approvedFolders(at("R1"))).toEqual(list);
  });

  it("a link whose target changed since is not followed again, and a folder that is gone stays listed", async () => {
    const link = join(dir, "Link");
    await symlink(a, link);
    const gone = join(dir, "gone", "folder");
    await writeFile(cfg(FILE), JSON.stringify({ L1: [link, gone] }));
    await rm(link);
    await symlink(b, link);
    await carryApprovedFolders(config(), "L1", "R1");
    expect(await read()).toEqual({ L1: [link, gone], R1: [link, gone] });
  });

  it("the new number already has a list: what is missing is added; ids are only keys", async () => {
    await writeFile(cfg(FILE), JSON.stringify({ L1: ["/a", "/b"], R1: ["/b", "/c"], constructor: ["/k"] }));
    await carryApprovedFolders(config(), "L1", "R1");
    await carryApprovedFolders(config(), "toString", "R1");
    await carryApprovedFolders(config(), "constructor", "__proto__");
    const now = await read();
    expect(now.R1).toEqual(["/b", "/c", "/a"]);
    expect(Object.entries(now).find(([k]) => k === "__proto__")?.[1]).toEqual(["/k"]);
    expect(await approvedFolders(at("toString"))).toEqual([]);
  });

  it("a list that is nearly full takes only what still fits (1000 folders)", async () => {
    const there = Array.from({ length: 998 }, (_, n) => `/there/${n}`);
    await writeFile(cfg(FILE), JSON.stringify({ L1: ["/a", "/there/5", "/b", "/c", "/d"], R1: there }));
    await carryApprovedFolders(config(), "L1", "R1");
    const now = await read();
    expect(now.R1).toEqual([...there, "/a", "/b"]);
    expect(now.L1).toEqual(["/a", "/there/5", "/b", "/c", "/d"]);
    const full = await snapshot();
    await carryApprovedFolders(config(), "L1", "R1");
    expect(await snapshot()).toEqual(full);
  });

  it.skipIf(process.platform === "win32")("what is written is the owner's alone (0600): by a copy, by remembering, and after a damaged file was set aside", async () => {
    const mode = async () => (await stat(cfg(FILE))).mode & 0o777;
    await rememberApprovedFolders(at("L1"), [a]);
    expect(await mode()).toBe(0o600);
    await rm(cfg(FILE));
    await writeFile(cfg(FILE), JSON.stringify({ L1: ["/a"] }), { mode: 0o600 });
    await carryApprovedFolders(config(), "L1", "R1");
    expect(await mode()).toBe(0o600);
    await rm(cfg(FILE));
    await writeFile(cfg(FILE), JSON.stringify({ L1: ["/a", "relative"] }), { mode: 0o600 });
    await carryApprovedFolders(config(), "L1", "R2");
    expect((await read()).R2).toEqual(["/a"]);
    expect(await mode()).toBe(0o600);
  });

  it("nothing stored (no file, or nothing for the library), or the same number: no file is made or rewritten", async () => {
    await carryApprovedFolders(config(), "L1", "R1");
    expect(await snapshot()).toEqual({});
    await writeFile(cfg(FILE), JSON.stringify({ Other: ["/x/y"], L1: ["/a"] }));
    const before = await snapshot();
    await carryApprovedFolders(config(), "L9", "R1");
    await carryApprovedFolders(config(), "L1", "L1");
    expect(await snapshot()).toEqual(before);
  });

  it("a damaged file is set aside with its notice, and the usable entries are copied", async () => {
    const content = JSON.stringify({ L1: ["/a", "relative/folder"], Other: 5 });
    await writeFile(cfg(FILE), content);
    await carryApprovedFolders(config(), "L1", "R1");
    const kept = (await readdir(config())).filter((n) => n.startsWith(`${FILE}.corrupt-`));
    expect(kept).toHaveLength(1);
    expect(await readFile(cfg(kept[0]!), "utf8")).toBe(content);
    expect(await read()).toEqual({ L1: ["/a"], R1: ["/a"] });
    await deviceNoticesIdle();
    expect((await readDeviceNotices(config())).map((n) => n.kind)).toEqual(["approved-folders-list-set-aside"]);
  });

  it("a file that cannot be read: refused in plain words (no path), nothing written", async () => {
    await writeFile(cfg(FILE), JSON.stringify({ L1: ["/a"] }));
    const before = await snapshot();
    io.failRead = FILE;
    const err = await carryApprovedFolders(config(), "L1", "R1").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApprovedFoldersUnreadableError);
    expect((err as Error).message).not.toContain(dir);
    expect(await snapshot()).toEqual(before);
  });
});
