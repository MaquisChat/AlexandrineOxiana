/**
 * FR-984. A whole-project export that stops removes the `.partial` folder it made, and never another folder that the same
 * path leads to by then: the chosen place swapped for a link, or the folder itself replaced. The export notes which
 * folder it made right after making it, and clears only that one. Another person's folder is planted under the same name
 * here, and must be as it was afterwards. Where the export's folder was moved away between two sources, the export stops
 * and does not make it again: a second one would not be known as its own, and its readable copies would stay.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { link, lstat, mkdir, readFile, readdir, realpath, rename, stat, symlink, utimes } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, SourceFile } from "@ao/core";
import { shutdownExtractors } from "../extract/index.js";
import * as atomic from "../fs/atomic.js";
import { NotTheCheckedFile, shredPath } from "../fs/shred.js";
import { isLockedRefusal } from "../repo/errors.js";
import { exportProjectOpenFormats } from "./project-export.js";
import { OPEN_GOV, addSource, auditEvents, makeKit, makeProject, scratchFile, walk, type Kit } from "./test-kit.js";

/** Steps a test puts beside the export's own calls on its `.partial` folder. Each runs once, and may throw. */
const at = vi.hoisted(() => {
  type Step = (() => Promise<void>) | undefined;
  return {
    made: undefined as Step, // before the folder is made
    ready: undefined as Step, // once it is made, before the export goes on
    below: undefined as Step, // once the next folder in it is made
    look: undefined as Step, // before the first look at which folder it is
    mode: undefined as Step, // before its mode is set (never on Windows)
    place: undefined as Step, // before the export looks where the folder really is
  };
});
/** Set: the disk gives the `.partial` folder a number above 2^53, where only a bigint is exact. */
const bigNumbers = vi.hoisted(() => ({ on: false }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const stepped = <F>(key: keyof typeof at, call: F, where = /\.partial$/u): F =>
    (async (...args: unknown[]) => {
      if (where.test(String(args[0]))) {
        const step = at[key];
        at[key] = undefined;
        await step?.();
      }
      return (call as (...a: unknown[]) => unknown)(...args);
    }) as F;
  const ready = stepped("ready", async (_path: string) => {});
  const below = stepped("below", async (_path: string) => {}, /\.partial[\\/]/u);
  const mkdir = async (path: string, opts?: Parameters<typeof real.mkdir>[1]) => {
    const answer = await real.mkdir(path, opts);
    await ready(path);
    await below(path);
    return answer;
  };
  const lstat = async (path: string, opts?: Parameters<typeof real.lstat>[1]) => {
    const st = await real.lstat(path, opts);
    if (!bigNumbers.on || !path.endsWith(".partial")) return st;
    const exact = 2n ** 60n + 2n * BigInt(st.ino) + 1n; // odd: no plain number that large is equal to it
    return Object.assign(st, { ino: typeof st.ino === "bigint" ? exact : Number(exact) });
  };
  return {
    ...real,
    mkdir: stepped("made", mkdir as typeof real.mkdir),
    lstat: stepped("look", lstat as typeof real.lstat),
    chmod: stepped("mode", real.chmod),
    realpath: stepped("place", real.realpath),
  };
});

const STARTED = "export.project-started";
const NAME = "Zanzibar Orchard";
const THEIRS = "a person's own notes\n";
const EIO = () => Object.assign(new Error("The disk said no"), { code: "EIO" });
const FAILED_EIO = { name: "ExportFailedError", code: "EIO" };
const GONE = { name: "ExportFailedError", code: "ENOENT" };
const IN_LIBRARY = { name: "ExportDestinationError", message: "Choose a folder outside the library for the export" };
const copyFile = atomic.copyFileAtomic;
const writeFile = atomic.writeFileAtomic;

let kit: Kit;
let outer: Kit | undefined; // set: `kit` lies in the folder of this one, reached through a link
let dest: string; // the chosen place
let moved: string; // where a test moves it
let other: string; // another place, chosen for nothing
beforeEach(async () => {
  kit = await makeKit("ao-project-own-folder-");
  dest = join(kit.tmp, "Chosen Place");
  moved = join(kit.tmp, "Chosen Place, moved");
  other = join(kit.tmp, "Another Place");
});
afterEach(async () => {
  at.made = at.ready = at.below = at.look = at.mode = at.place = undefined;
  bigNumbers.on = false;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await kit.close();
  await outer?.close();
  outer = undefined;
});
afterAll(async () => {
  await shutdownExtractors();
});

const actions = async (p: Project) => (await auditEvents(kit, p)).map((e) => e.action).filter((a) => a.startsWith("export."));
const foldersIn = async (dir: string) => (existsSync(dir) ? (await readdir(dir)).sort() : []);
const run = (p: Project) => exportProjectOpenFormats(kit.repo, p.id, dest);

async function projectWith(encrypted = false, sources = 1): Promise<{ p: Project; last: SourceFile }> {
  const p = await makeProject(kit, OPEN_GOV, encrypted, NAME);
  let last!: SourceFile;
  for (let n = 1; n <= sources; n++) {
    const file = await scratchFile(kit, "Quiet Lagoon.pdf", `%PDF-1.7\nledger ${n}\n%%EOF\n`);
    last = await addSource(kit, p, { title: "Harbour ledgers of Lamu", files: [{ path: file, role: "original", handling: "copy" }] });
  }
  return { p, last };
}

/** Adds a text made from the source's original, as text recognition does. */
async function addText(p: Project, of: SourceFile, lang: string): Promise<void> {
  await kit.repo.addDerivedAsset(p.id, of.source.id, {
    fromPath: await scratchFile(kit, `${lang}.txt`, `the text in ${lang}`),
    kind: "ocr-text",
    tool: "test",
    ext: "txt",
    lang,
    derivation: { parents: [of.assets[0]!.id], operation: "ocr", provider: "test", ranAt: "local", params: {}, at: kit.clock.now.toISOString(), triggeredBy: "tester" },
  });
}

/** Another library takes the kit's place, in a temporary folder behind a link, as on a Mac: its path is not where it really is. */
async function libraryBehindLink(): Promise<void> {
  outer = kit;
  const link = join(outer.tmp, "Temporary");
  await mkdir(join(outer.tmp, "Real Temporary"));
  await symlink(join(outer.tmp, "Real Temporary"), link, "junction");
  for (const name of ["TMPDIR", "TEMP"]) vi.stubEnv(name, link); // TEMP: the same on Windows
  kit = await makeKit();
  expect(kit.lib.root.startsWith(link)).toBe(true);
  expect(await realpath(kit.lib.root)).not.toBe(kit.lib.root);
}

/** Runs `step` around the copying of each original into the export; `to` is where the copy goes. */
function onCopy(step: (copy: () => Promise<unknown>, to: string) => Promise<unknown>) {
  return vi.spyOn(atomic, "copyFileAtomic").mockImplementation(((...args: Parameters<typeof copyFile>) => {
    const copy = () => copyFile(...args);
    return args[1].includes(".partial") ? step(copy, args[1]) : copy();
  }) as typeof copyFile);
}

/** The second original's copy fails once it is there. */
function secondCopyFails() {
  let copies = 0;
  return onCopy(async (copy) => {
    await copy();
    if (++copies === 2) throw EIO();
  });
}

/** Runs `step` once, when the first source is whole in the export: nothing in the export's folder is open then. */
function afterFirstSource(step: () => Promise<void>) {
  let done = false;
  return vi.spyOn(atomic, "writeFileAtomic").mockImplementation(async (path, ...rest) => {
    await writeFile(path, ...rest);
    if (done || !path.includes(".partial") || !path.endsWith(".md")) return;
    done = true;
    await step();
  });
}

/** Runs `step` around the append of the entry named `action`. */
function onEntry(action: string, step: (append: () => Promise<void>) => Promise<void>) {
  const core = kit.repo["core"];
  const append = core.auditNow.bind(core);
  return vi.spyOn(core, "auditNow").mockImplementation((st, input) => (input.action === action ? step(() => append(st, input)) : append(st, input)));
}

/** The name of the export's own folder: the one entry of the chosen place while the export runs. */
async function workingName(): Promise<string> {
  const names = await readdir(dest);
  expect(names).toEqual([expect.stringMatching(/\.partial$/u)]);
  return names[0]!;
}

/** A folder named `name` in `place`, holding a person's file. */
function plant(place: string, name: string): void {
  mkdirSync(join(place, name), { recursive: true });
  writeFileSync(join(place, name, "notes.txt"), THEIRS);
}

/** The chosen place renamed away, and a link to `target` put under its name. */
async function swapFor(target: string): Promise<void> {
  await rename(dest, moved);
  await symlink(target, dest, "junction");
}

/** The swap FR-984 is about: `place` gets a folder named like the export's own, and the chosen place leads to `place`. */
async function swapForTheirs(place: string): Promise<string> {
  const name = await workingName();
  plant(place, name);
  await swapFor(place);
  return name;
}

/** The planted folder is as it was. */
async function expectAsItWas(place: string, name: string): Promise<void> {
  expect(await readdir(place)).toContain(name);
  expect(await readdir(join(place, name))).toEqual(["notes.txt"]);
  expect(await readFile(join(place, name, "notes.txt"), "utf8")).toBe(THEIRS);
}

describe("FR-984: a project export that stops leaves another folder of its folder's name as it is", () => {
  it("a copy fails after the chosen place was swapped for a link to a place that holds a folder of that name", async () => {
    const { p } = await projectWith();
    let name = "";
    onCopy(async (copy) => {
      await copy();
      name = await swapForTheirs(other);
      throw EIO();
    });
    await expect(run(p)).rejects.toMatchObject(FAILED_EIO);
    await expectAsItWas(other, name);
    expect(await actions(p)).toEqual([STARTED]);
  });

  it("a lock as the export starts, and the chosen place swapped once the folder is made", async () => {
    const { p } = await projectWith(true);
    let locked: Promise<unknown> | undefined;
    onEntry(STARTED, async (append) => {
      locked = kit.repo.lockProject(p.id); // it takes the next turn, before the export asks for the key
      await append();
    });
    let name = "";
    at.place = async () => {
      name = await swapForTheirs(other);
    };
    expect(isLockedRefusal(await run(p).catch((e: unknown) => e))).toBe(true);
    await locked;
    await expectAsItWas(other, name);
    expect(await actions(p)).toEqual([STARTED]);
  });

  it.skipIf(process.platform === "win32")("a mode that cannot be set, and the chosen place swapped by then", async () => {
    const { p } = await projectWith();
    let name = "";
    at.mode = async () => {
      name = await swapForTheirs(other);
      throw Object.assign(new Error("not permitted"), { code: "EPERM" });
    };
    await expect(run(p)).rejects.toMatchObject({ name: "ExportFailedError", code: "EPERM" });
    await expectAsItWas(other, name);
  });

  it("a copy fails after the folder itself was renamed aside and another put under its name, with no link", async () => {
    const { p } = await projectWith();
    let name = "";
    onCopy(async (copy) => {
      await copy();
      name = await workingName();
      await rename(join(dest, name), join(dest, "set aside"));
      plant(dest, name);
      throw EIO();
    });
    await expect(run(p)).rejects.toMatchObject(FAILED_EIO);
    expect(await foldersIn(dest)).toEqual([name, "set aside"].sort());
    await expectAsItWas(dest, name);
  });

  it("the chosen place swapped for a link into the library once the folder is made: refused, and the library's folder stays", async () => {
    const { p } = await projectWith();
    const inLibrary = join(kit.lib.root, p.folder);
    let name = "";
    at.place = async () => {
      name = await swapForTheirs(inLibrary);
    };
    await expect(run(p)).rejects.toMatchObject(IN_LIBRARY);
    await expectAsItWas(inLibrary, name);
  });

  // The look that notes which folder was made can fail too. Then the export does not know its folder, and clears nothing.
  it("the look at the folder just made fails, and the chosen place is swapped by then", async () => {
    const { p } = await projectWith();
    let name = "";
    at.look = async () => {
      name = await swapForTheirs(other);
      throw EIO();
    };
    await expect(run(p)).rejects.toMatchObject(FAILED_EIO);
    await expectAsItWas(other, name);
  });

  it("another folder put under its name between two sources: the export stops there and puts nothing into that one", async () => {
    const { p } = await projectWith(true, 2);
    let name = "";
    afterFirstSource(async () => {
      name = await swapForTheirs(other);
    });
    await expect(run(p)).rejects.toMatchObject(GONE);
    await expectAsItWas(other, name);
  });

  it("the rule it rests on: shredPath, told which folder to expect, refuses another one at that path and touches nothing in it", async () => {
    const mine = join(kit.tmp, "mine");
    await mkdir(mine);
    const st = await lstat(mine, { bigint: true });
    await rename(mine, join(kit.tmp, "mine, moved"));
    plant(kit.tmp, "mine");
    await expect(shredPath(mine, { dev: st.dev, ino: st.ino })).rejects.toBeInstanceOf(NotTheCheckedFile);
    await expectAsItWas(kit.tmp, "mine");
  });
});

describe("FR-984: the look that notes which folder a project export made", () => {
  // A swap before the look is not seen, so nothing may lengthen that moment.
  it("is asked for before anything else gets a turn, once the folder is made", async () => {
    const { p } = await projectWith();
    const order: string[] = [];
    at.ready = async () => void setImmediate(() => order.push("another turn"));
    at.look = async () => void order.push("the look");
    await run(p);
    expect(order).toEqual(["the look", "another turn"]);
  });

  it("fails with nothing swapped: the empty folder stays, and a later export in the same run of the app removes it", async () => {
    const { p } = await projectWith();
    at.look = () => Promise.reject(EIO());
    await expect(run(p)).rejects.toMatchObject(FAILED_EIO);
    const left = join(dest, await workingName());
    expect(await readdir(left)).toEqual([]);
    const old = new Date(Date.now() - 2 * 3600_000); // a leftover is removed once it is an hour old
    await utimes(left, old, old);
    const { path } = await run(p);
    expect(await foldersIn(dest)).toEqual([basename(path)]);
  });

  it("is exact: a folder whose number is above 2^53 is still known as the export's own, and is removed", async () => {
    const { p } = await projectWith();
    bigNumbers.on = true;
    onCopy(async (copy) => {
      await copy();
      throw EIO();
    });
    await expect(run(p)).rejects.toMatchObject(FAILED_EIO);
    expect(await foldersIn(dest)).toEqual([]);
  });
});

describe("FR-984: a project export that stops still removes its own folder", () => {
  it("its readable copies are overwritten before they are removed", async () => {
    const { p } = await projectWith(true);
    const secondName = join(kit.tmp, "second name");
    let size = 0;
    onCopy(async (copy, to) => {
      await copy();
      size = (await stat(to)).size;
      await link(to, secondName);
      throw EIO();
    });
    await expect(run(p)).rejects.toMatchObject(FAILED_EIO);
    expect(await foldersIn(dest)).toEqual([]);
    expect(size).toBeGreaterThan(0);
    expect(await readFile(secondName)).toEqual(Buffer.alloc(size));
  });

  it("the chosen place a link from the start, and never swapped", async () => {
    const { p } = await projectWith();
    const realPlace = join(kit.tmp, "Real Place");
    await mkdir(realPlace);
    await symlink(realPlace, dest, "junction");
    let during: string[] = [];
    onCopy(async (copy) => {
      await copy();
      during = await foldersIn(realPlace);
      throw EIO();
    });
    await expect(run(p)).rejects.toMatchObject(FAILED_EIO);
    expect(during).toEqual([expect.stringMatching(/\.partial$/u)]);
    expect(await foldersIn(realPlace)).toEqual([]);
  });

  async function leadsIntoLibrary() {
    const { p } = await projectWith();
    const inLibrary = join(kit.lib.root, p.folder);
    const before = await foldersIn(inLibrary);
    let during: string[] = [];
    at.made = () => swapFor(inLibrary);
    at.place = async () => {
      during = (await foldersIn(inLibrary)).filter((n) => n.endsWith(".partial"));
    };
    const copied = onCopy((copy) => copy());
    await expect(run(p)).rejects.toMatchObject(IN_LIBRARY);
    expect(during).toHaveLength(1);
    expect(await foldersIn(inLibrary)).toEqual(before);
    expect(copied).not.toHaveBeenCalled();
    expect(await actions(p)).toEqual([STARTED]);
  }
  it("the chosen place leads into the library as the folder is made: refused with no copy, and the folder made there goes", leadsIntoLibrary);

  it("the same with the temporary folder behind a link: where the library really is counts, not its path", async () => {
    await libraryBehindLink();
    await leadsIntoLibrary();
  });

  // A limit, not a wish: the export knows its folder by a path, so it cannot follow one that was moved.
  it("named, not closed by FR-984: the chosen place moved away keeps the folder and its readable copies where it went", async () => {
    const { p } = await projectWith();
    let name = "";
    onCopy(async (copy) => {
      await copy();
      name = await workingName();
      await rename(dest, moved);
      throw EIO();
    });
    await expect(run(p)).rejects.toMatchObject(FAILED_EIO);
    expect(existsSync(dest)).toBe(false);
    expect(await foldersIn(moved)).toEqual([name]);
    expect((await walk(join(moved, name))).some((n) => n.endsWith(".pdf"))).toBe(true);
  });
});

// What was copied before the move stays where the folder went (the limit above). Nothing is copied after it.
describe("FR-984: a project export whose folder is gone between two sources stops, and does not make it again", () => {
  it.each<[string, () => Promise<void>]>([
    ["its folder", async () => rename(join(dest, await workingName()), moved)],
    ["the chosen place, with the folder it lies in,", () => rename(dirname(dest), moved)],
  ])("%s moved away: no later copy is made, and nothing is left in the chosen place", async (_gone, takeAway) => {
    dest = join(kit.tmp, "Shelf", "Chosen Place");
    const { p } = await projectWith(true, 2);
    afterFirstSource(takeAway);
    const copied = secondCopyFails();
    const err = await run(p).catch((e: unknown) => e);
    expect(await foldersIn(dest)).toEqual([]);
    expect(err).toMatchObject(GONE);
    expect(copied).toHaveBeenCalledTimes(1);
  });

  it("nothing else goes wrong: it is still not answered as a finished export, which would lack the first source", async () => {
    const { p } = await projectWith(true, 2);
    afterFirstSource(async () => rename(join(dest, await workingName()), moved));
    await expect(run(p)).rejects.toMatchObject(GONE);
    expect(await foldersIn(dest)).toEqual([]);
    expect(await actions(p)).toEqual([STARTED]);
  });

  it("its folder moved away while the next source's folders are being made", async () => {
    const { p } = await projectWith(true, 2);
    afterFirstSource(async () => {
      const name = await workingName();
      at.below = () => rename(join(dest, name), moved);
    });
    await expect(run(p)).rejects.toMatchObject(GONE);
    expect(await foldersIn(dest)).toEqual([]);
  });

  it("its folder moved away between a source's original and the text made from it", async () => {
    const { p, last } = await projectWith(true);
    await addText(p, last, "en");
    let copies = 0;
    onCopy(async (copy) => {
      await copy();
      if (++copies === 1) await rename(join(dest, await workingName()), moved);
    });
    await expect(run(p)).rejects.toMatchObject(GONE);
    expect(await foldersIn(dest)).toEqual([]);
    expect(copies).toBe(1);
  });

  it("its folder given the finished name by hand: only that folder stays", async () => {
    const { p } = await projectWith(true, 2);
    let finished = "";
    afterFirstSource(async () => {
      const name = await workingName();
      finished = name.replace(/\.partial$/u, "");
      await rename(join(dest, name), join(dest, finished));
    });
    await expect(run(p)).rejects.toMatchObject({ name: "ExportFailedError" });
    expect(await foldersIn(dest)).toEqual([finished]);
  });

  it("the chosen place swapped for a link into the library: the library holds nothing new", async () => {
    const { p } = await projectWith(true, 2);
    const inLibrary = join(kit.lib.root, p.folder);
    const before = await foldersIn(inLibrary);
    afterFirstSource(() => swapFor(inLibrary));
    await expect(run(p)).rejects.toMatchObject(GONE);
    expect(await foldersIn(inLibrary)).toEqual(before);
  });
});

describe("FR-984: a project export makes its folders one by one", () => {
  it("one that is there already is used, for a source's second derived text, and each is closed to others", async () => {
    const { p, last } = await projectWith();
    for (const lang of ["en", "sw"]) await addText(p, last, lang);
    const { path } = await run(p);
    const texts = (await walk(path)).filter((n) => n.includes("/files/derived/"));
    expect((await Promise.all(texts.map((n) => readFile(join(path, n), "utf8")))).sort()).toEqual(["the text in en", "the text in sw"]);
    if (process.platform === "win32") return;
    const modes: number[] = [];
    for (let dir = dirname(join(path, texts[0]!)); dir !== dest; dir = dirname(dir)) modes.push((await stat(dir)).mode & 0o777);
    expect(modes).toEqual([0o700, 0o700, 0o700, 0o700, 0o700]); // derived, files, the source, Sources, the export
  });
});
