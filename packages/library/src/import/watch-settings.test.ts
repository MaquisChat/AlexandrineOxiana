/**
 * `watched-folders.json` follows the registry's rule (Task 68 fix round 1, I1; R178 a): a read
 * error other than "missing" refuses and writes nothing; only damaged CONTENT is kept aside (as
 * `watched-folders.json.corrupt-<stamp>`), and only once that succeeded is a fresh store written;
 * a device-level notice tells the researcher.
 */
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({ failRead: undefined as string | undefined, failRename: false, afterRead: undefined as { name: string; run: () => Promise<void> } | undefined }));
vi.mock("node:fs/promises", async (orig) => {
  const real = await orig<typeof import("node:fs/promises")>();
  const readFile = (async (p: unknown, ...rest: unknown[]) => {
    if (io.failRead && String(p).endsWith(io.failRead)) throw Object.assign(new Error("EIO: i/o error, read"), { code: "EIO" });
    const out = await (real.readFile as (...a: unknown[]) => unknown)(p, ...rest);
    // Once, right after a reading of the named file: what another hand changes between two readings.
    const then = io.afterRead;
    if (then && String(p).endsWith(then.name)) {
      io.afterRead = undefined;
      await then.run();
    }
    return out;
  }) as typeof real.readFile;
  const rename = (async (from: unknown, to: unknown) => {
    if (io.failRename && String(from).endsWith("watched-folders.json")) throw Object.assign(new Error("EACCES: permission denied, rename"), { code: "EACCES" });
    return real.rename(from as string, to as string);
  }) as typeof real.rename;
  return { ...real, default: { ...real, readFile, rename }, readFile, rename };
});

import type { Project } from "@ao/core";
import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { deviceNoticesIdle, readDeviceNotices } from "../device-notices.js";
import { createLibrary, type Library } from "../library.js";
import type { Repo } from "../repo/repo.js";
import { openTestRepo } from "../repo/testing.js";
import { WatchedFoldersUnreadableError, addWatchedFolder, carryWatchSettings, listWatchedFolders, removeWatchedFolder, setWatchFolder } from "./watch.js";

const GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
captureMethods: [manual_upload]
processing:
  metadata_lookup: []
`;

let tmp: string;
let lib: Library;
let repo: Repo;
let ring: KeyRing;
let inbox: string;
const cfg = (n: string) => join(tmp, "config", n);
const FILE = "watched-folders.json";
const OTHER = { otherLib: { p1: { w9: "/some/folder" } } };

const deps = (): Deps => ({
  clock: () => new Date(),
  deviceId: "dev-A",
  hostname: "host-A",
  pid: process.pid,
  isPidAlive: () => true,
  appConfigDir: join(tmp, "config"),
  settleMs: 0,
  setInterval: () => ({}),
  clearInterval: () => {},
});

beforeEach(async () => {
  io.failRead = undefined;
  io.afterRead = undefined;
  io.failRename = false;
  tmp = await mkdtemp(join(tmpdir(), "ao-watch-settings-"));
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  repo = await openTestRepo(lib, ring, { scryptN: 2 ** 10, actor: "tester" });
  inbox = join(tmp, "Inbox");
  await mkdir(inbox);
});
afterEach(async () => {
  io.failRead = undefined;
  io.failRename = false;
  await deviceNoticesIdle();
  await lib.close();
  ring.clear();
  await rm(tmp, { recursive: true, force: true });
});

const project = async (): Promise<Project> => (await repo.createProject({ name: `P${Math.random().toString(36).slice(2, 7)}`, governanceYaml: GOV, encryption: { enabled: false } })).project;

async function snapshot(): Promise<Record<string, string>> {
  const failing = io.failRead;
  io.failRead = undefined;
  const out: Record<string, string> = {};
  for (const n of (await readdir(join(tmp, "config"))).sort()) out[n] = await readFile(cfg(n), "utf8").catch(() => "<not a file>");
  io.failRead = failing;
  return out;
}

describe("watched-folders.json: a read error refuses and writes nothing", () => {
  const unreadable: Array<[string, () => Promise<void>]> = [
    [
      "a passing I/O error (the file itself is intact)",
      async () => {
        await writeFile(cfg(FILE), JSON.stringify(OTHER));
        io.failRead = FILE;
      },
    ],
    ["a directory in its place", () => mkdir(cfg(FILE))],
    ["a link that cannot be followed (stands in for no permission when the tests run as root)", () => symlink(cfg(FILE), cfg(FILE))],
  ];
  for (const [what, make] of unreadable) {
    it(`${what}: add, set, remove and list refuse in plain words (no path); nothing is moved or written`, async () => {
      const p = await project();
      const wf = await addWatchedFolder({ repo, lib }, p.id, inbox);
      await rm(cfg(FILE));
      await make();
      const before = await snapshot();
      const warnings: string[] = [];
      const d = { repo, lib, onWarning: (w: string) => warnings.push(w) };
      for (const op of [() => addWatchedFolder(d, p.id, inbox), () => setWatchFolder(d, p.id, wf.id, inbox), () => listWatchedFolders(d, p.id), () => removeWatchedFolder(d, p.id, wf.id)]) {
        const err = await op().catch((e: unknown) => e);
        expect(err, what).toBeInstanceOf(WatchedFoldersUnreadableError);
        expect((err as Error).message).toMatch(/list of watched folders/);
        expect((err as Error).message).not.toContain(tmp);
      }
      expect(await snapshot()).toEqual(before);
      expect(warnings).toEqual([]);
      await deviceNoticesIdle();
      expect(await readDeviceNotices(join(tmp, "config"))).toEqual([]);
    });
  }
});

describe("watched-folders.json: damaged content is kept aside, then a fresh store, and the researcher is told", () => {
  const damaged: Array<[string, string]> = [
    ["invalid JSON", "{ not json"],
    ["a truncated file", JSON.stringify(OTHER).slice(0, 15)],
    ["the wrong shape", JSON.stringify(["a"])],
    ["an entry this app cannot use (a relative folder)", JSON.stringify({ otherLib: { p1: { w9: "relative/folder" } } })],
  ];
  for (const [what, content] of damaged) {
    it(`${what}: kept aside as watched-folders.json.corrupt-<stamp>; the new entry written; one notice raised`, async () => {
      const p = await project();
      await mkdir(join(tmp, "config"), { recursive: true });
      await writeFile(cfg(FILE), content);
      const warnings: string[] = [];
      const wf = await addWatchedFolder({ repo, lib, onWarning: (w) => warnings.push(w) }, p.id, inbox);
      await listWatchedFolders({ repo, lib }, p.id);
      const kept = (await readdir(join(tmp, "config"))).filter((n) => n.startsWith("watched-folders.json.corrupt-"));
      expect(kept).toHaveLength(1);
      expect(await readFile(cfg(kept[0]!), "utf8")).toBe(content);
      expect(await readFile(cfg(FILE), "utf8")).toContain(wf.id);
      expect(warnings).toHaveLength(1);
      await deviceNoticesIdle();
      expect((await readDeviceNotices(join(tmp, "config"))).map((n) => n.kind)).toEqual(["watched-folders-list-set-aside"]);
    });
  }

  it("when the damaged file cannot be set aside, nothing is written over it and the change is refused", async () => {
    const p = await project();
    await mkdir(join(tmp, "config"), { recursive: true });
    await writeFile(cfg(FILE), "{ not json");
    io.failRename = true;
    const err = await addWatchedFolder({ repo, lib }, p.id, inbox).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WatchedFoldersUnreadableError);
    expect(await readFile(cfg(FILE), "utf8")).toBe("{ not json");
  });

  it("missing on a fresh folder: nothing yet, and an add works; two changes at once both land", async () => {
    const p = await project();
    const second = join(tmp, "Inbox2");
    await mkdir(second);
    const [a, b] = await Promise.all([addWatchedFolder({ repo, lib }, p.id, inbox), addWatchedFolder({ repo, lib }, p.id, second)]);
    const listed = await listWatchedFolders({ repo, lib }, p.id);
    expect(listed.map((w) => w.id).sort()).toEqual([a.id, b.id].sort());
    expect(listed.every((w) => typeof w.dir === "string")).toBe(true);
    await deviceNoticesIdle();
    expect(await readDeviceNotices(join(tmp, "config"))).toEqual([]);
  });
});

describe("FR-1134: after a split, the watched folders and choices of the projects that stayed go to their library's new number", () => {
  const CHOICES = "watched-folder-choices.json";
  const config = () => join(tmp, "config");
  const L = "lib-L";
  const R = "lib-R";
  const rec = (over: Record<string, unknown> = {}) => ({ paused: false, notDownloaded: "leave", confirmedBytes: 0, confirmation: 0, fetchedBytes: 0, ...over });
  const PAUSED = rec({ paused: true, notDownloaded: "download", confirmedBytes: 5000, confirmation: 3, fetchedBytes: 1200 });
  const plant = async (folders: unknown, choices?: unknown) => {
    await mkdir(config(), { recursive: true });
    if (folders !== undefined) await writeFile(cfg(FILE), JSON.stringify(folders, null, 2));
    if (choices !== undefined) await writeFile(cfg(CHOICES), JSON.stringify(choices, null, 2));
  };
  const read = async (n: string) => JSON.parse(await readFile(cfg(n), "utf8")) as Record<string, Record<string, Record<string, unknown>>>;
  /** The files of the two stores in the settings folder (set-aside copies included). */
  const watchFiles = async () => Object.keys(await snapshot()).filter((n) => n.startsWith("watched-"));
  const carry = (projects: string[], from = L, to = R) => carryWatchSettings(config(), from, to, projects);

  it("named projects only: folder and choices arrive unchanged; a third project and another library are untouched; nothing of the named ones is left; a second call changes no byte", async () => {
    await plant(
      { [L]: { p1: { w1: "/data/one" }, p2: { w2: "/data/two", w3: "/data/three" }, p3: { w4: "/data/four" } }, otherLib: { p1: { w1: "/else/where" } } },
      { [L]: { p1: { w1: PAUSED }, p2: { w3: rec({ paused: true }) }, p3: { w4: rec({ confirmedBytes: 7, confirmation: 1 }) } }, otherLib: { p1: { w1: PAUSED } } },
    );
    await carry(["p1", "p2"]);
    expect(await read(FILE)).toEqual({ [L]: { p3: { w4: "/data/four" } }, otherLib: { p1: { w1: "/else/where" } }, [R]: { p1: { w1: "/data/one" }, p2: { w2: "/data/two", w3: "/data/three" } } });
    expect(await read(CHOICES)).toEqual({ [L]: { p3: { w4: rec({ confirmedBytes: 7, confirmation: 1 }) } }, otherLib: { p1: { w1: PAUSED } }, [R]: { p1: { w1: PAUSED }, p2: { w3: rec({ paused: true }) } } });
    const once = await snapshot();
    expect(await watchFiles()).toEqual([CHOICES, FILE].sort());
    await carry(["p1", "p2"]);
    expect(await snapshot()).toEqual(once);
    await deviceNoticesIdle();
    expect(await readDeviceNotices(config())).toEqual([]);
  });

  it("nothing stored, the same number, or no project named: no file is made or rewritten", async () => {
    await mkdir(config(), { recursive: true });
    const fresh = await snapshot();
    await carry(["p1"]);
    expect(await snapshot()).toEqual(fresh);
    expect(await watchFiles()).toEqual([]);
    // Not as the app writes it (one line): any rewrite would show.
    await writeFile(cfg(FILE), JSON.stringify({ [L]: { p1: { w1: "/data/one" } } }));
    await writeFile(cfg(CHOICES), JSON.stringify({ [L]: { p1: { w1: PAUSED } } }));
    const before = await snapshot();
    await carry(["p1"], L, L);
    await carry([]);
    await carry(["p9"]);
    await carry(["p1"], "lib-X", R);
    expect(await snapshot()).toEqual(before);
  });

  it("a record of choices without a folder (paused, no folder on this computer) is carried too", async () => {
    await plant(undefined, { [L]: { p1: { w1: PAUSED } } });
    await carry(["p1"]);
    expect(await read(CHOICES)).toEqual({ [R]: { p1: { w1: PAUSED } } });
    expect(await watchFiles()).toEqual([CHOICES]);
  });

  const cutStates: Array<[string, unknown, unknown]> = [
    ["the choices under both numbers, the folder still under the old one", { [L]: { p1: { w1: "/data/one" } } }, { [L]: { p1: { w1: PAUSED } }, [R]: { p1: { w1: PAUSED } } }],
    ["folder and choices under the new number, only the old number's choices left", { [R]: { p1: { w1: "/data/one" } } }, { [L]: { p1: { w1: PAUSED } }, [R]: { p1: { w1: PAUSED } } }],
    ["the folder under both numbers (a build that copied), the choices under both", { [L]: { p1: { w1: "/data/one" } }, [R]: { p1: { w1: "/data/one" } } }, { [L]: { p1: { w1: PAUSED } }, [R]: { p1: { w1: PAUSED } } }],
  ];
  for (const [what, folders, choices] of cutStates) {
    it(`left by a cut, ${what}: it ends as a carry that was not cut`, async () => {
      await plant(folders, choices);
      await carry(["p1"]);
      expect(await read(FILE)).toEqual({ [R]: { p1: { w1: "/data/one" } } });
      expect(await read(CHOICES)).toEqual({ [R]: { p1: { w1: PAUSED } } });
    });
  }

  it("the new number already has the watch's folder: its folder and choices stay, the old number's go, an agreed download too", async () => {
    await plant({ [L]: { p1: { w1: "/data/one", w2: "/data/two" } }, [R]: { p1: { w1: "/chosen/since", w2: "/chosen/too" } } }, { [L]: { p1: { w1: PAUSED, w2: PAUSED } }, [R]: { p1: { w2: rec() } } });
    await carry(["p1"]);
    expect(await read(FILE)).toEqual({ [R]: { p1: { w1: "/chosen/since", w2: "/chosen/too" } } });
    // w1 has no record there: the defaults she has there now stay the defaults.
    expect(await read(CHOICES)).toEqual({ [R]: { p1: { w2: rec() } } });
  });

  it("the new number's choices say resumed and it has no folder: the folder is carried and stays resumed", async () => {
    await plant({ [L]: { p1: { w1: "/data/one" } } }, { [L]: { p1: { w1: PAUSED } }, [R]: { p1: { w1: rec() } } });
    await carry(["p1"]);
    expect(await read(FILE)).toEqual({ [R]: { p1: { w1: "/data/one" } } });
    expect(await read(CHOICES)).toEqual({ [R]: { p1: { w1: rec() } } });
  });

  it("the folder is already another watch's under the new number: it is not carried (one folder feeds one project)", async () => {
    await plant({ [L]: { p1: { w1: "/data/one", w2: "/data/two" } }, [R]: { p7: { w9: "/data/one" } } }, { [L]: { p1: { w1: PAUSED } } });
    await carry(["p1"]);
    expect(await read(FILE)).toEqual({ [R]: { p7: { w9: "/data/one" }, p1: { w2: "/data/two" } } });
    expect((await read(CHOICES))[R]).toEqual({ p1: { w1: PAUSED } });
  });

  it("the watch's folder under the new number goes away between the carry's two readings: the old folder is not put there without its choices", async () => {
    // At the first reading the watch has a folder under the new number, so its paused record is not copied.
    await plant({ [L]: { p1: { w1: "/data/one" } }, [R]: { p1: { w1: "/chosen/since" } }, otherLib: { p1: { w1: "/else/where" } } }, { [L]: { p1: { w1: PAUSED } } });
    io.afterRead = { name: FILE, run: () => writeFile(cfg(FILE), JSON.stringify({ [L]: { p1: { w1: "/data/one" } }, otherLib: { p1: { w1: "/else/where" } } }, null, 2)) };
    await carry(["p1"]);
    expect(io.afterRead).toBeUndefined();
    // Not set up there, rather than read without the pause.
    expect(await read(FILE)).toEqual({ otherLib: { p1: { w1: "/else/where" } } });
    expect(await read(CHOICES)).toEqual({});
  });

  it("two watches that hold one folder (records from before one folder fed one project) are both carried: which of them reads it is decided at the start, as before the split", async () => {
    await plant({ [L]: { p1: { w1: "/data/shared" }, p2: { w2: "/data/shared", w3: "/data/three" } } }, { [L]: { p2: { w2: PAUSED } } });
    await carry(["p1", "p2"]);
    expect(await read(FILE)).toEqual({ [R]: { p1: { w1: "/data/shared" }, p2: { w2: "/data/shared", w3: "/data/three" } } });
    expect(await read(CHOICES)).toEqual({ [R]: { p2: { w2: PAUSED } } });
  });

  it("the choices cannot be read: no folder is carried and no file changes; readable again, the carry is whole", async () => {
    await plant({ [L]: { p1: { w1: "/data/one" } } }, { [L]: { p1: { w1: PAUSED } } });
    const before = await snapshot();
    io.failRead = CHOICES;
    const err = await carry(["p1"]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WatchedFoldersUnreadableError);
    expect((err as Error).message).not.toContain(tmp);
    expect(await snapshot()).toEqual(before);
    io.failRead = undefined;
    await carry(["p1"]);
    expect(await read(FILE)).toEqual({ [R]: { p1: { w1: "/data/one" } } });
    expect(await read(CHOICES)).toEqual({ [R]: { p1: { w1: PAUSED } } });
  });

  it("the list of folders cannot be read: no file changes", async () => {
    await plant({ [L]: { p1: { w1: "/data/one" } } }, { [L]: { p1: { w1: PAUSED } } });
    const before = await snapshot();
    io.failRead = FILE;
    await expect(carry(["p1"])).rejects.toBeInstanceOf(WatchedFoldersUnreadableError);
    expect(await snapshot()).toEqual(before);
  });

  it("a folder that does not exist and one behind a link are carried as the stored words: nothing on the drive is asked", async () => {
    const target = join(tmp, "Target");
    const link = join(tmp, "Link");
    await mkdir(target);
    await symlink(target, link);
    const gone = join(tmp, "not", "there");
    await plant({ [L]: { p1: { w1: gone, w2: link } } });
    await carry(["p1"]);
    expect(await read(FILE)).toEqual({ [R]: { p1: { w1: gone, w2: link } } });
  });

  it("damaged choices are set aside with their notice, and the usable ones go on; ids are only keys", async () => {
    await plant({ [L]: { ["__proto__x"]: { w1: "/data/one" }, constructor: { w2: "/data/two" } } }, { [L]: { constructor: { w2: PAUSED, w3: { paused: "yes" } } } });
    const proto = await read(FILE);
    expect(Object.keys(proto[L]!)).toEqual(["__proto__x", "constructor"]);
    await carry(["constructor", "toString"]);
    expect(await read(FILE)).toEqual({ [L]: { ["__proto__x"]: { w1: "/data/one" } }, [R]: { constructor: { w2: "/data/two" } } });
    expect(await read(CHOICES)).toEqual({ [R]: { constructor: { w2: PAUSED } } });
    expect((await readdir(config())).filter((n) => n.startsWith(`${CHOICES}.corrupt-`))).toHaveLength(1);
    await deviceNoticesIdle();
    expect((await readDeviceNotices(config())).map((n) => n.kind)).toEqual(["watched-folder-choices-set-aside"]);
  });

  it.skipIf(process.platform === "win32")("what it writes is the owner's alone (0600)", async () => {
    await plant({ [L]: { p1: { w1: "/data/one" } } }, { [L]: { p1: { w1: PAUSED } } });
    await carry(["p1"]);
    const { stat } = await import("node:fs/promises");
    for (const n of [FILE, CHOICES]) expect((await stat(cfg(n))).mode & 0o777, n).toBe(0o600);
  });
});
