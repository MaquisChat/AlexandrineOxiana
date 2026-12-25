/**
 * FR-984. A whole-project export that stops removes the `.partial` folder it made, and never another folder that the same
 * path leads to by then: the chosen place swapped for a link, or the folder itself replaced. The export notes which
 * folder it made right after making it, and clears only that one. Another person's folder is planted under the same name
 * here, and must be as it was afterwards.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { link, lstat, mkdir, readFile, readdir, rename, stat, symlink } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "@ao/core";
import { shutdownExtractors } from "../extract/index.js";
import * as atomic from "../fs/atomic.js";
import { NotTheCheckedFile, shredPath } from "../fs/shred.js";
import { isLockedRefusal } from "../repo/errors.js";
import { ExportDestinationError, exportProjectOpenFormats } from "./project-export.js";
import { OPEN_GOV, addSource, auditEvents, makeKit, makeProject, scratchFile, walk, type Kit } from "./test-kit.js";

/** Steps a test puts just before the export's own calls on its `.partial` folder. Each runs once, and may throw. */
const at = vi.hoisted(() => {
  type Step = (() => Promise<void>) | undefined;
  return {
    made: undefined as Step, // before the folder is made
    look: undefined as Step, // before the first look at which folder it is
    mode: undefined as Step, // before its mode is set (never on Windows)
    place: undefined as Step, // before the export looks where the folder really is
  };
});
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const stepped = <F>(key: keyof typeof at, call: F): F =>
    (async (...args: unknown[]) => {
      if (String(args[0]).endsWith(".partial")) {
        const step = at[key];
        at[key] = undefined;
        await step?.();
      }
      return (call as (...a: unknown[]) => unknown)(...args);
    }) as F;
  return {
    ...real,
    mkdir: stepped("made", real.mkdir),
    lstat: stepped("look", real.lstat),
    chmod: stepped("mode", real.chmod),
    realpath: stepped("place", real.realpath),
  };
});

const STARTED = "export.project-started";
const NAME = "Zanzibar Orchard";
const THEIRS = "a person's own notes\n";
const EIO = () => Object.assign(new Error("The disk said no"), { code: "EIO" });
const FAILED_EIO = { name: "ExportFailedError", code: "EIO" };
const copyFile = atomic.copyFileAtomic;

let kit: Kit;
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
  at.made = at.look = at.mode = at.place = undefined;
  vi.restoreAllMocks();
  await kit.close();
});
afterAll(async () => {
  await shutdownExtractors();
});

const actions = async (p: Project) => (await auditEvents(kit, p)).map((e) => e.action).filter((a) => a.startsWith("export."));
const foldersIn = async (dir: string) => (existsSync(dir) ? (await readdir(dir)).sort() : []);
const run = (p: Project) => exportProjectOpenFormats(kit.repo, p.id, dest);

async function projectWith(encrypted = false): Promise<{ p: Project }> {
  const p = await makeProject(kit, OPEN_GOV, encrypted, NAME);
  const file = await scratchFile(kit, "Quiet Lagoon.pdf", "%PDF-1.7\nledger\n%%EOF\n");
  await addSource(kit, p, { title: "Harbour ledgers of Lamu", files: [{ path: file, role: "original", handling: "copy" }] });
  return { p };
}

/** Runs `step` around the copying of each original into the export; `to` is where the copy goes. */
function onCopy(step: (copy: () => Promise<unknown>, to: string) => Promise<unknown>) {
  return vi.spyOn(atomic, "copyFileAtomic").mockImplementation(((...args: Parameters<typeof copyFile>) => {
    const copy = () => copyFile(...args);
    return args[1].includes(".partial") ? step(copy, args[1]) : copy();
  }) as typeof copyFile);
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
    await expect(run(p)).rejects.toBeInstanceOf(ExportDestinationError);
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

  it("the chosen place leads into the library as the folder is made: refused with no copy, and the folder made there goes", async () => {
    const { p } = await projectWith();
    const inLibrary = join(kit.lib.root, p.folder);
    const before = await foldersIn(inLibrary);
    let during: string[] = [];
    at.made = () => swapFor(inLibrary);
    at.place = async () => {
      during = (await foldersIn(inLibrary)).filter((n) => n.endsWith(".partial"));
    };
    const copied = onCopy((copy) => copy());
    await expect(run(p)).rejects.toBeInstanceOf(ExportDestinationError);
    expect(during).toHaveLength(1);
    expect(await foldersIn(inLibrary)).toEqual(before);
    expect(copied).not.toHaveBeenCalled();
    expect(await actions(p)).toEqual([STARTED]);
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
