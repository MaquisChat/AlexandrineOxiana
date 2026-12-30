/**
 * `approved-import-folders.json` (a writer found by Task 68's wider search, fix round 1): the
 * registry's rule. A read error other than "missing" refuses `rememberApprovedFolders` and writes
 * nothing; damaged content is kept aside as `approved-import-folders.json.corrupt-<stamp>` before a
 * fresh store is written, and a device-level notice says so. Reading stays as it was: anything it
 * cannot read approves nothing (an import then asks again), and reading never writes.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `failRead`: reads of a file whose name ends so are refused. `afterRead` (FR-518): while a test has armed it, it is
 * called after every attempt to read the approved-folders file, a refused one included, with the number of the
 * attempt; it plays another program that saves the file in between. A test disarms it before it reads the file itself.
 */
const io = vi.hoisted(() => ({
  failRead: undefined as string | undefined,
  afterRead: undefined as ((attempt: number) => void | Promise<void>) | undefined,
  attempts: 0,
}));
vi.mock("node:fs/promises", async (orig) => {
  const real = await orig<typeof import("node:fs/promises")>();
  const readFile = (async (p: unknown, ...rest: unknown[]) => {
    const hook = String(p).endsWith("approved-import-folders.json") ? io.afterRead : undefined;
    const attempt = hook ? ++io.attempts : 0;
    const refused = !!io.failRead && String(p).endsWith(io.failRead);
    let got: unknown;
    let failed: unknown;
    try {
      if (!refused) got = await (real.readFile as (...a: unknown[]) => unknown)(p, ...rest);
    } catch (err) {
      failed = err;
    }
    if (hook) await hook(attempt);
    if (refused) throw Object.assign(new Error("EIO: i/o error, read"), { code: "EIO" });
    if (failed) throw failed;
    return got;
  }) as typeof real.readFile;
  return { ...real, default: { ...real, readFile }, readFile };
});

import { deviceNoticesIdle, readDeviceNotices } from "../device-notices.js";
import { ApprovedFoldersUnreadableError, approvedFolders, carryApprovedFolders, dropCarriedApprovedFolders, rememberApprovedFolders } from "./approved-folders.js";

const FILE = "approved-import-folders.json";
let dir: string;
let a: string;
let b: string;
const lib = () => ({ id: "L1", appConfigDir: join(dir, "config") });
const cfg = (n: string) => join(dir, "config", n);

beforeEach(async () => {
  io.failRead = undefined;
  io.afterRead = undefined;
  io.attempts = 0;
  dir = await mkdtemp(join(tmpdir(), "ao-approved-"));
  await mkdir(join(dir, "config"));
  a = join(dir, "A");
  b = join(dir, "B");
  await mkdir(a);
  await mkdir(b);
});
afterEach(async () => {
  io.failRead = undefined;
  io.afterRead = undefined;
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

describe("FR-1207 (6): a split given up before its mark takes the copy of the approved folders back", () => {
  const config = () => join(dir, "config");
  const read = async () => JSON.parse(await readFile(cfg(FILE), "utf8")) as Record<string, string[]>;
  const at = (id: string) => ({ id, appConfigDir: config() });

  it("the copy says what it wrote under the new number, and nothing when it wrote nothing", async () => {
    await writeFile(cfg(FILE), JSON.stringify({ L1: ["/a", "/b"], R2: ["/b", "/c"] }));
    expect(await carryApprovedFolders(config(), "L1", "R1")).toEqual(["/a", "/b"]);
    expect(await carryApprovedFolders(config(), "L1", "R2")).toEqual(["/b", "/c", "/a"]);
    expect(await carryApprovedFolders(config(), "L1", "R1")).toBeUndefined();
    expect(await carryApprovedFolders(config(), "L9", "R3")).toBeUndefined();
    expect(await carryApprovedFolders(config(), "L1", "L1")).toBeUndefined();
  });

  it("taken back after the copy: the file is byte for byte as before, the library keeps its approvals, others keep theirs", async () => {
    await rememberApprovedFolders(at("L1"), [a, b]);
    await rememberApprovedFolders(at("Other"), [b]);
    const before = await snapshot();
    const list = await approvedFolders(at("L1"));
    const carried = await carryApprovedFolders(config(), "L1", "R1");
    expect(carried).toEqual(list);
    expect(Object.keys(await read())).toEqual(["L1", "Other", "R1"]);
    await dropCarriedApprovedFolders(config(), "R1", carried!);
    expect(await snapshot()).toEqual(before);
    expect(await approvedFolders(at("L1"))).toEqual(list);
    expect(await approvedFolders(at("R1"))).toEqual([]);
  });

  it("a file written by hand: the same content afterwards, and the number is only a key", async () => {
    await writeFile(cfg(FILE), JSON.stringify({ L1: ["/a", "/b"], Other: ["/x/y"] }));
    for (const to of ["R1", "__proto__", "constructor"]) {
      const carried = await carryApprovedFolders(config(), "L1", to);
      expect(Object.keys(await read())).toEqual(["L1", "Other", to]);
      await dropCarriedApprovedFolders(config(), to, carried!);
      expect(await read()).toEqual({ L1: ["/a", "/b"], Other: ["/x/y"] });
      expect(Object.keys(await read())).toEqual(["L1", "Other"]);
    }
  });

  it("the list under the new number changed since (more, fewer, another order): no byte changes", async () => {
    await rememberApprovedFolders(at("L1"), [a, b]);
    const carried = (await carryApprovedFolders(config(), "L1", "R1"))!;
    const c = join(dir, "C");
    await mkdir(c);
    await rememberApprovedFolders(at("R1"), [c]);
    const more = await snapshot();
    await dropCarriedApprovedFolders(config(), "R1", carried);
    expect(await snapshot()).toEqual(more);
    for (const list of [[carried[0]!], [carried[1]!, carried[0]!], [carried[0]!, "/else"], []]) {
      await writeFile(cfg(FILE), JSON.stringify({ L1: carried, R1: list }));
      const now = await snapshot();
      await dropCarriedApprovedFolders(config(), "R1", carried);
      expect(await snapshot(), JSON.stringify(list)).toEqual(now);
    }
  });

  it("nothing under the new number, or no file at all: no byte changes and no file is made", async () => {
    await dropCarriedApprovedFolders(config(), "R1", ["/a"]);
    expect(await snapshot()).toEqual({});
    await writeFile(cfg(FILE), JSON.stringify({ L1: ["/a"], Other: ["/a"] }));
    const before = await snapshot();
    await dropCarriedApprovedFolders(config(), "R1", ["/a"]);
    await dropCarriedApprovedFolders(config(), "toString", ["/a"]);
    expect(await snapshot()).toEqual(before);
  });

  it("the file is damaged by then: no byte changes, nothing is set aside, no notice", async () => {
    for (const content of [JSON.stringify({ L1: ["/a", "relative"], R1: ["/a"] }), JSON.stringify({ R1: ["/a"], Other: 5 }), "{ nope"]) {
      await writeFile(cfg(FILE), content);
      const before = await snapshot();
      await dropCarriedApprovedFolders(config(), "R1", ["/a"]);
      expect(await snapshot(), content).toEqual(before);
    }
    expect((await readdir(config())).filter((n) => n.includes(".corrupt-"))).toEqual([]);
    await deviceNoticesIdle();
    expect(await readDeviceNotices(config())).toEqual([]);
  });

  it("the file cannot be read: refused, nothing written; the next change still works", async () => {
    await writeFile(cfg(FILE), JSON.stringify({ L1: ["/a"], R1: ["/a"] }));
    const before = await snapshot();
    io.failRead = FILE;
    const err = await dropCarriedApprovedFolders(config(), "R1", ["/a"]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApprovedFoldersUnreadableError);
    expect(await snapshot()).toEqual(before);
    io.failRead = undefined;
    await dropCarriedApprovedFolders(config(), "R1", ["/a"]);
    expect(await read()).toEqual({ L1: ["/a"] });
  });

  it("with other changes at once, each lands: the taking back waits its turn", async () => {
    await rememberApprovedFolders(at("L1"), [a]);
    const carried = (await carryApprovedFolders(config(), "L1", "R1"))!;
    await Promise.all([rememberApprovedFolders(at("L1"), [b]), dropCarriedApprovedFolders(config(), "R1", carried), rememberApprovedFolders(at("Other"), [b])]);
    const now = await read();
    expect(Object.keys(now).sort()).toEqual(["L1", "Other"]);
    expect(now.L1).toHaveLength(2);
  });
});

describe("FR-518: what another program saves in the file between a change's read and its save is kept", () => {
  const config = () => join(dir, "config");
  const at = (id: string) => ({ id, appConfigDir: config() });
  /** The file as it lies there (not through the replaced `readFile`); undefined: no file. */
  const onDisk = () => (existsSync(cfg(FILE)) ? (JSON.parse(readFileSync(cfg(FILE), "utf8")) as Record<string, string[]>) : undefined);
  const put = (content: Record<string, string[]>) => writeFile(cfg(FILE), JSON.stringify(content, null, 2));
  /** Arms the hook: `steps[n]` plays the other program after the n-th attempt to read the file. */
  const between = (steps: Record<number, () => void | Promise<void>>) => {
    io.attempts = 0;
    io.afterRead = (attempt) => steps[attempt]?.();
  };
  /** Runs a change with the hook armed and disarms it before the test looks at the file. */
  const run = async <T>(steps: Record<number, () => void | Promise<void>>, change: () => Promise<T>): Promise<T> => {
    between(steps);
    try {
      return await change();
    } finally {
      io.afterRead = undefined;
    }
  };
  const quiet = async () => {
    expect((await readdir(config())).filter((n) => n.includes(".corrupt-"))).toEqual([]);
    await deviceNoticesIdle();
    expect(await readDeviceNotices(config())).toEqual([]);
  };

  it("remembering for one library while another program saves an approval for another: both are in the file", async () => {
    const real = await realpath(a);
    await put({ Other: ["/x/y"] });
    expect(await run({ 1: () => put({ Other: ["/x/y"], B: ["/b/c"] }) }, () => rememberApprovedFolders(at("A"), [a]))).toBe(1);
    expect(onDisk()).toEqual({ Other: ["/x/y"], B: ["/b/c"], A: [real] });
  });

  it("two first writers (no file at the read): both lists are in the file", async () => {
    const real = await realpath(a);
    expect(await run({ 1: () => put({ B: ["/b/c"] }) }, () => rememberApprovedFolders(at("A"), [a]))).toBe(1);
    expect(onDisk()).toEqual({ B: ["/b/c"], A: [real] });
  });

  it("a copy while another program saves an approval under another library: it survives, and the copy is whole", async () => {
    await put({ L1: ["/a", "/b"] });
    const carried = await run({ 1: () => put({ L1: ["/a", "/b"], Other: ["/x/y"] }) }, () => carryApprovedFolders(config(), "L1", "R1"));
    expect(carried).toEqual(["/a", "/b"]);
    expect(onDisk()).toEqual({ L1: ["/a", "/b"], Other: ["/x/y"], R1: ["/a", "/b"] });
  });

  it("a copy while another program adds a folder to the list copied: the copy is made again, and says what it wrote", async () => {
    await put({ L1: ["/a"] });
    const carried = await run({ 1: () => put({ L1: ["/a", "/b"] }) }, () => carryApprovedFolders(config(), "L1", "R1"));
    expect(carried).toEqual(["/a", "/b"]);
    expect(onDisk()).toEqual({ L1: ["/a", "/b"], R1: ["/a", "/b"] });
  });

  it("a taking back while another program saves another library's list: that list survives and the copy is gone", async () => {
    await put({ L1: ["/a", "/b"], R1: ["/a", "/b"] });
    await run({ 1: () => put({ L1: ["/a", "/b"], R1: ["/a", "/b"], Other: ["/x/y"] }) }, () => dropCarriedApprovedFolders(config(), "R1", ["/a", "/b"]));
    expect(onDisk()).toEqual({ L1: ["/a", "/b"], Other: ["/x/y"] });
  });

  it("a taking back while another program changes the list under the new number: no byte is written, the list stays", async () => {
    await put({ L1: ["/a", "/b"], R1: ["/a", "/b"] });
    let ino = 0;
    await run(
      {
        1: async () => {
          await put({ L1: ["/a", "/b"], R1: ["/a", "/b", "/c"] });
          ino = statSync(cfg(FILE)).ino;
        },
      },
      () => dropCarriedApprovedFolders(config(), "R1", ["/a", "/b"]),
    );
    expect(onDisk()).toEqual({ L1: ["/a", "/b"], R1: ["/a", "/b", "/c"] });
    // The same file still lies there (not a new one renamed over it); a number Windows does not keep steady.
    if (process.platform !== "win32") expect(statSync(cfg(FILE)).ino).toBe(ino);
  });

  it("remembering a folder another program has added for the same library in between: nothing is written, the answer is 0", async () => {
    const real = await realpath(a);
    await put({ Other: ["/x/y"] });
    let ino = 0;
    const added = await run(
      {
        1: async () => {
          await put({ Other: ["/x/y"], L1: [real] });
          ino = statSync(cfg(FILE)).ino;
        },
      },
      () => rememberApprovedFolders(at("L1"), [a]),
    );
    expect(added).toBe(0);
    expect(onDisk()).toEqual({ Other: ["/x/y"], L1: [real] });
    // The same file still lies there (not a new one renamed over it); a number Windows does not keep steady.
    if (process.platform !== "win32") expect(statSync(cfg(FILE)).ino).toBe(ino);
  });

  it("the tries end: a file that changes after every read is saved over at the fifth try, built on what it held then", async () => {
    const real = await realpath(a);
    await put({ Other: ["/n/0"] });
    between({});
    io.afterRead = (attempt) => put({ Other: [`/n/${attempt}`] });
    const added = await rememberApprovedFolders(at("L1"), [a]).finally(() => (io.afterRead = undefined));
    expect(added).toBe(1);
    // Five reads and four comparisons; the fifth read saw what was written after the eighth attempt.
    expect(io.attempts).toBe(9);
    expect(onDisk()).toEqual({ Other: ["/n/8"], L1: [real] });
  });

  it("a change of the same length by another program is a change: it is kept", async () => {
    const real = await realpath(a);
    await put({ Other: ["/x/y"] });
    expect(await run({ 1: () => put({ Other: ["/x/z"] }) }, () => rememberApprovedFolders(at("A"), [a]))).toBe(1);
    expect(onDisk()).toEqual({ Other: ["/x/z"], A: [real] });
  });

  it("the file is written as before: two-space JSON, keys in their order", async () => {
    const real = await realpath(a);
    await put({ Other: ["/x/y"] });
    expect(await run({ 1: () => put({ Other: ["/x/y"], B: ["/b/c"] }) }, () => rememberApprovedFolders(at("A"), [a]))).toBe(1);
    expect(readFileSync(cfg(FILE), "utf8")).toBe(JSON.stringify({ Other: ["/x/y"], B: ["/b/c"], A: [real] }, null, 2));
  });

  it("changed after the first and the second try, damaged before the third: the second try's result is saved, not the first's", async () => {
    const real = await realpath(a);
    await put({ Other: ["/x/y"] });
    let damagedIt = false;
    const added = await run(
      {
        // Attempts: 1 read, 2 comparison, 3 the second try's read, 4 its comparison, 5 the third try's read.
        1: () => put({ Other: ["/x/y"], Else: ["/e/f"] }),
        3: () => put({ Other: ["/x/y"], Else: ["/e/f"], More: ["/m/n"] }),
        4: async () => {
          await writeFile(cfg(FILE), "{ nope");
          damagedIt = true;
        },
      },
      () => rememberApprovedFolders(at("L1"), [a]),
    );
    expect(damagedIt).toBe(true);
    expect(added).toBe(1);
    expect(onDisk()).toEqual({ Other: ["/x/y"], Else: ["/e/f"], L1: [real] });
    await quiet();
  });

  const laterTry: Array<[string, Record<string, string[]>, () => Promise<unknown>, unknown, (real: string) => Record<string, string[]>]> = [
    ["remembering", { Other: ["/x/y"] }, () => rememberApprovedFolders(at("L1"), [a]), 1, (real) => ({ Other: ["/x/y"], L1: [real] })],
    ["a copy", { L1: ["/a"] }, () => carryApprovedFolders(config(), "L1", "R1"), ["/a"], () => ({ L1: ["/a"], R1: ["/a"] })],
    ["a taking back", { L1: ["/a"], R1: ["/a"] }, () => dropCarriedApprovedFolders(config(), "R1", ["/a"]), undefined, () => ({ L1: ["/a"] })],
  ];
  for (const [what, start, change, answer, end] of laterTry) {
    it(`${what}, and the file is damaged by another program before the second try: the first try's result is saved, nothing set aside, no notice`, async () => {
      const real = await realpath(a);
      await put(start);
      let damagedIt = false;
      const got = await run(
        {
          1: () => put({ ...start, Else: ["/e/f"] }),
          2: async () => {
            await writeFile(cfg(FILE), "{ nope");
            damagedIt = true;
          },
        },
        change,
      );
      expect(damagedIt).toBe(true);
      expect(got).toEqual(answer);
      expect(onDisk()).toEqual(end(real));
      await quiet();
    });

    it(`${what}, and the file cannot be read at the second try: not refused, the first try's result is saved`, async () => {
      const real = await realpath(a);
      await put(start);
      let refusedIt = false;
      const got = await run(
        {
          1: () => put({ ...start, Else: ["/e/f"] }),
          2: () => {
            io.failRead = FILE;
            refusedIt = true;
          },
        },
        change,
      );
      io.failRead = undefined;
      expect(refusedIt).toBe(true);
      expect(got).toEqual(answer);
      expect(onDisk()).toEqual(end(real));
      await quiet();
    });

    it(`${what}, and the comparison cannot read the file: the first try's result is saved as before, with no further read`, async () => {
      const real = await realpath(a);
      await put(start);
      const got = await run(
        {
          1: async () => {
            await put({ ...start, Else: ["/e/f"] });
            io.failRead = FILE;
          },
        },
        change,
      );
      io.failRead = undefined;
      expect(got).toEqual(answer);
      // The read and the refused comparison; the other program's change is lost, as it was before the comparison.
      expect(io.attempts).toBe(2);
      expect(onDisk()).toEqual(end(real));
      await quiet();
    });
  }

  it("damaged at the first read and changed in between: what lies there is set aside, one notice, the fresh store written", async () => {
    const real = await realpath(a);
    await writeFile(cfg(FILE), "{ nope");
    const good = JSON.stringify({ Other: ["/x/y"] }, null, 2);
    expect(await run({ 1: () => writeFile(cfg(FILE), good) }, () => rememberApprovedFolders(at("L1"), [a]))).toBe(1);
    const kept = (await readdir(config())).filter((n) => n.startsWith(`${FILE}.corrupt-`));
    expect(kept).toHaveLength(1);
    expect(readFileSync(cfg(kept[0]!), "utf8")).toBe(good);
    expect(onDisk()).toEqual({ L1: [real] });
    await deviceNoticesIdle();
    expect((await readDeviceNotices(config())).map((n) => n.kind)).toEqual(["approved-folders-list-set-aside"]);
  });

  it("the file is removed in between: the second try starts from nothing, only the writer's own list is written", async () => {
    const real = await realpath(a);
    await put({ Other: ["/x/y"] });
    expect(await run({ 1: () => rm(cfg(FILE)) }, () => rememberApprovedFolders(at("L1"), [a]))).toBe(1);
    expect(onDisk()).toEqual({ L1: [real] });
    await quiet();
  });
});
