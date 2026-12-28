/**
 * FR-966. A whole project exported in open formats has a "started" audit entry before its first readable copy is made and
 * a "finished" entry (`export.project`) in the write turn that gives the folder its name, both with one random id.
 * "Started" is never taken back, a folder that has its name is never removed, and no later opening adds anything. When
 * only the "finished" entry fails, the export succeeds and the last of the notes it returns says so; no file holds it.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rename, stat, symlink, utimes } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuditEvent, Project, SourceDraft } from "@ao/core";
import { exportClosedSentence } from "@ao/shared";
import { setExifReaderForTests } from "../extract/exif.js";
import { shutdownExtractors } from "../extract/index.js";
import * as atomic from "../fs/atomic.js";
import * as shred from "../fs/shred.js";
import { markOffline } from "../library.js";
import { LibraryClosedError, ProjectLockedError, ReadOnlyLibraryError, isLockedRefusal } from "../repo/errors.js";
import { SimulatedCrash, seams } from "../repo/testing.js";
import { destroyRaw } from "../retention.js";
import { WITHHELD_NOTE } from "./bibliography.js";
import { ExportCancelledError, ExportDestinationError, ExportFailedError, PROJECT_EXPORT_UNFINISHED_NOTE, exportProjectOpenFormats } from "./project-export.js";
import { DEID_GOV, OPEN_GOV, addSource, auditEvents, makeKit, makeProject, scratchFile, walk, type Kit } from "./test-kit.js";

/** Every folder asked for by its path, to see one that was made and removed again. */
const foldersMade = vi.hoisted((): string[] => []);
/** Set: a .partial folder's mode cannot be changed, as on some network drives. */
const chmodFails = vi.hoisted(() => ({ on: false }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const mkdir = ((path: string, opts?: Parameters<typeof real.mkdir>[1]) => {
    foldersMade.push(String(path));
    return real.mkdir(path, opts);
  }) as typeof real.mkdir;
  const chmod: typeof real.chmod = (path, mode) =>
    chmodFails.on && String(path).endsWith(".partial")
      ? Promise.reject(Object.assign(new Error("not permitted"), { code: "EPERM" }))
      : real.chmod(path, mode);
  return { ...real, mkdir, chmod };
});

const STARTED = "export.project-started";
const FINISHED = "export.project";
const NAME = "Zanzibar Orchard";
const TITLE = "Harbour ledgers of Lamu";
const copyFile = atomic.copyFileAtomic;
const renameFolder = atomic.renameWithRetry;

let kit: Kit;
let dest: string;
beforeEach(async () => {
  kit = await makeKit("ao-project-audit-");
  dest = join(kit.tmp, "Chosen Place");
  foldersMade.length = 0;
  chmodFails.on = false;
});
afterEach(async () => {
  vi.restoreAllMocks();
  seams.failAuditAppendFor = undefined;
  seams.crashAt = undefined;
  setExifReaderForTests(undefined);
  await kit.close();
});
afterAll(async () => {
  await shutdownExtractors();
});

const entries = async (p: Project) => (await auditEvents(kit, p)).filter((e) => e.action.startsWith("export."));
const actions = async (p: Project) => (await entries(p)).map((e) => e.action);
const idOf = (e: AuditEvent | undefined) => e?.details?.saveId;
const foldersIn = async (dir: string) => (existsSync(dir) ? (await readdir(dir)).sort() : []);
const run = (p: Project) => exportProjectOpenFormats(kit.repo, p.id, dest);

async function projectWith(encrypted = false): Promise<{ p: Project; id: string }> {
  const p = await makeProject(kit, OPEN_GOV, encrypted, NAME);
  const file = await scratchFile(kit, "Quiet Lagoon.pdf", "%PDF-1.7\nledger\n%%EOF\n");
  const sf = await addSource(kit, p, { title: TITLE, files: [{ path: file, role: "original", handling: "copy" }] });
  return { p, id: sf.source.id };
}

/** A project that withholds one of its two sources from every export: its exports have a note, and so a notes.txt. */
async function projectWithholding(): Promise<Project> {
  const p = await makeProject(kit, DEID_GOV, false, NAME);
  const file = await scratchFile(kit, "Quiet Lagoon.pdf", "%PDF-1.7\nledger\n%%EOF\n");
  await addSource(kit, p, { title: TITLE, files: [{ path: file, role: "original", handling: "copy" }] });
  await addSource(kit, p, { title: "Withheld title", identifiable: true });
  return p;
}

/**
 * Rules that hide locations and allow only de-identified exports: an export leaves out an identifiable source, a photo
 * that has a location, and a photo whose details cannot be read.
 */
const HIDES_LOCATIONS = `identifiability:
  containsIdentifiable: true
  deidentifiedExportsOnly: true
  pseudonymizeFileNames: false
encryption:
  atRest: required
sharing:
  locationMetadata: strip
consent:
  requireLegalBasis: false
captureMethods: [manual_upload]
`;
const LOCATED_LEFT_OUT = "1 file with a location was left out: this project hides locations and no viewing copy without the location exists yet.";
const UNREAD_LEFT_OUT = "1 file whose details could not be read was left out: the app treats it as if it contained location data, and this project hides locations.";
/** Five notes of the export's own, in their order: the most for a project that was never restored from a backup. */
const FIVE_OWN = [
  WITHHELD_NOTE(1),
  "1 source is not in sources.bib and sources.csl.json because it involves a participant and no participant's name is recorded in this project yet, so the app cannot tell which names to replace. Cite it by hand.",
  LOCATED_LEFT_OUT,
  UNREAD_LEFT_OUT,
  "1 file was destroyed under the project's retention rule and is not included.",
];

/**
 * A project whose exports have those five notes and leave three files out. It holds an identifiable source and four
 * photos: one with a location, one whose details cannot be read, one destroyed, and a plain one that involves a
 * participant whose name is not recorded. What the export reads of a photo's details is answered from the word in the
 * photo.
 */
async function projectWithFiveNotes(): Promise<Project> {
  const p = await makeProject(kit, HIDES_LOCATIONS, true, NAME);
  await addSource(kit, p, { title: "Withheld title", identifiable: true });
  const person = await kit.repo.createParticipant(p.id, {});
  let n = 0;
  for (const word of ["LOCATED", "UNREAD", "DESTROYED", "PLAIN"]) {
    const png = await scratchFile(kit, `IMG_${++n}.png`, `png ${word} ${n}`);
    const draft: SourceDraft = {
      projectIds: [p.id],
      type: "field-photo",
      title: { variants: [{ lang: "en", kind: "original", value: `Photo ${n}` }] },
      creators: [],
      identifiers: {},
      caseAttributes: {},
      availability: { status: "available" },
      collectionIds: [],
      tagIds: [],
      participantIds: word === "PLAIN" ? [person.id] : [],
    };
    const photo = await kit.repo.createSource(p.id, draft, [{ path: png, role: "original", handling: "copy", mime: "image/png" }], {
      provenance: { captureMethod: "manual_upload", capturedAt: kit.clock.now.toISOString(), tool: { name: "t", version: "1" }, fileHashes: {}, legal: { status: "public" }, identifiable: false },
      ...(word === "PLAIN" ? {} : { hasLocation: true }),
    });
    if (word === "DESTROYED") await destroyRaw(kit.repo, p.id, [photo.assets[0]!.id], "tester");
  }
  setExifReaderForTests(async (path) => {
    const body = await readFile(path, "utf8").catch(() => "");
    if (body.includes("UNREAD")) return { Error: "File format error" };
    if (body.includes("LOCATED")) return { GPSLatitude: 51.5, GPSLongitude: -0.12 };
    return { ImageWidth: 4 };
  });
  return p;
}

/** Every file of an export by its place in it, with its bytes. */
async function filesOf(root: string): Promise<Map<string, Buffer>> {
  const out = new Map<string, Buffer>();
  for (const rel of await walk(root)) {
    const path = join(root, ...rel.split("/"));
    if ((await stat(path)).isFile()) out.set(rel, await readFile(path));
  }
  return out;
}

/** Runs `step` around the copying of each original into the export. */
function onCopy(step: (copy: () => Promise<unknown>) => Promise<unknown>) {
  return vi.spyOn(atomic, "copyFileAtomic").mockImplementation(((...args: Parameters<typeof copyFile>) => {
    const copy = () => copyFile(...args);
    return args[1].includes(".partial") ? step(copy) : copy();
  }) as typeof copyFile);
}

/** Runs `step` around the rename that gives the export its final name. */
function onRename(step: (go: () => Promise<void>, to: string) => Promise<void>) {
  return vi.spyOn(atomic, "renameWithRetry").mockImplementation((from, to, check) => {
    const go = () => renameFolder(from, to, check);
    return from.endsWith(".partial") ? step(go, to) : go();
  });
}

/** Runs `step` around the append of the entry named `action`. */
function onEntry(action: string, step: (append: () => Promise<void>) => Promise<void>) {
  const core = kit.repo["core"];
  const append = core.auditNow.bind(core);
  return vi.spyOn(core, "auditNow").mockImplementation((st, input) => (input.action === action ? step(() => append(st, input)) : append(st, input)));
}

/** Runs `step` when the export asks for the turn that publishes it. */
function beforeTurn(step: () => void) {
  const core = kit.repo["core"];
  const serial = core.serial.bind(core);
  vi.spyOn(core, "serial").mockImplementation((work) => {
    if (/publishRecorded/u.test(new Error().stack ?? "")) step();
    return serial(work);
  });
}

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/** The log is intact, and a later opening adds nothing about any export. */
async function unchangedByReopening(p: Project) {
  const before = await entries(p);
  await kit.reopen();
  expect(await entries(p)).toEqual(before);
  expect(kit.repo.integrityWarnings.filter((w) => w.kind === "audit-recorded-late")).toEqual([]);
  expect(await kit.repo.verifyAudit(p.id)).toMatchObject({ ok: true, anchored: true });
  expect(existsSync(join(kit.lib.root, p.folder, "attention"))).toBe(false);
}

/** The one finished folder in the destination, whole. */
async function expectWhole() {
  const [name, ...others] = await foldersIn(dest);
  expect(others).toEqual([]);
  expect(name).not.toMatch(/\.partial$/u);
  const inIt = await walk(join(dest, name!));
  expect(inIt).toContain("sources.bib");
  expect(inIt.some((n) => n.endsWith(".pdf"))).toBe(true);
}

describe("FR-966: a completed project export", () => {
  it.each([{ encrypted: false }, { encrypted: true }])("has its started entry before the first copy and its finished one after the final name (encrypted: $encrypted)", async ({ encrypted }) => {
    const { p, id } = await projectWith(encrypted);
    const seen: string[] = [];
    onEntry(STARTED, async (append) => {
      expect(await foldersIn(dest)).toEqual([]);
      await append();
      seen.push("started");
    });
    onCopy(async (copy) => {
      expect(await actions(p)).toEqual([STARTED]);
      seen.push("copied");
      return copy();
    });
    onRename(async (go) => {
      expect(await actions(p)).toEqual([STARTED]);
      await go();
      seen.push("named");
    });
    onEntry(FINISHED, async (append) => {
      await expectWhole();
      await append();
      seen.push("finished");
    });
    const r = await run(p);
    expect(seen).toEqual(["started", "copied", "named", "finished"]);
    expect(r).toMatchObject({ exported: 1, withheld: 0, omittedFiles: 0, notes: [] });

    const [started, finished, ...rest] = await entries(p);
    expect(rest).toEqual([]);
    const saveId = idOf(started);
    expect(saveId).toMatch(/^[0-9a-f]{32}$/u);
    const same = { entity: { type: "project", id: p.id }, decision: { result: "allow" } };
    expect(started).toMatchObject({ action: STARTED, ...same });
    expect(finished).toMatchObject({ action: FINISHED, ...same });
    expect(started!.details).toEqual({ exported: 1, withheld: 0, saveId });
    expect(finished!.details).toEqual({ exported: 1, withheld: 0, files: 1, omittedFiles: 0, saveId });
    const text = JSON.stringify([started, finished]);
    for (const secret of [kit.tmp, "Chosen Place", NAME, TITLE, "Quiet Lagoon", basename(r.path), id]) expect(text).not.toContain(secret);
    await unchangedByReopening(p);
  });

  it("both entries hold how many sources were withheld", async () => {
    const p = await makeProject(kit, DEID_GOV, false, NAME);
    const held = await addSource(kit, p, { title: "Withheld title", identifiable: true });
    await run(p);
    const all = await entries(p);
    expect(all.map((e) => e.action)).toEqual([STARTED, FINISHED]);
    for (const e of all) expect(e.details).toMatchObject({ exported: 0, withheld: 1 });
    expect(JSON.stringify(all)).not.toContain(held.source.id);
  });

  it("two exports at once make two folders and two matching pairs", async () => {
    const { p } = await projectWith();
    const [a, b] = await Promise.all([run(p), run(p)]);
    expect(a.path).not.toBe(b.path);
    expect(await foldersIn(dest)).toEqual([basename(a.path), basename(b.path)].sort());
    const all = await entries(p);
    const ids = (action: string) => all.filter((e) => e.action === action).map(idOf).sort();
    expect(all).toHaveLength(4);
    expect(new Set(ids(STARTED)).size).toBe(2);
    expect(ids(FINISHED)).toEqual(ids(STARTED));
  });
});

describe("FR-966: a project export that does not finish", () => {
  it("without a started entry copies nothing and makes no folder; a retry works", async () => {
    const { p } = await projectWith(true);
    const copy = onCopy((go) => go());
    seams.failAuditAppendFor = p.id;
    await expect(run(p)).rejects.toBeInstanceOf(ExportFailedError);
    seams.failAuditAppendFor = undefined;
    expect(copy).not.toHaveBeenCalled();
    expect(await foldersIn(dest)).toEqual([]);
    expect(await actions(p)).toEqual([]);
    await run(p);
    await expectWhole();
    expect(await actions(p)).toEqual([STARTED, FINISHED]);
    await unchangedByReopening(p);
  });

  it("a failure during the copy leaves no folder and the started entry alone; a retry has its own id", async () => {
    const { p } = await projectWith(true);
    const spy = onCopy(async (copy) => {
      await copy();
      throw Object.assign(new Error("The disk said no"), { code: "EIO" });
    });
    await expect(run(p)).rejects.toMatchObject({ name: "ExportFailedError", code: "EIO" });
    spy.mockRestore();
    expect(await foldersIn(dest)).toEqual([]);
    expect(await actions(p)).toEqual([STARTED]);
    await run(p);
    const all = await entries(p);
    expect(all.map((e) => e.action)).toEqual([STARTED, STARTED, FINISHED]);
    expect(idOf(all[1])).toBe(idOf(all[2]));
    expect(idOf(all[0])).not.toBe(idOf(all[1]));
  });

  it("a lock asked for while the started entry is written leaves no folder, not even an empty one", async () => {
    const { p } = await projectWith(true);
    let locked: Promise<unknown> | undefined;
    onEntry(STARTED, async (append) => {
      locked = kit.repo.lockProject(p.id); // it takes the next turn, before the export asks for the key
      await append();
    });
    const err = await run(p).catch((e: unknown) => e);
    expect(isLockedRefusal(err)).toBe(true);
    await locked;
    expect(foldersMade.some((f) => f.endsWith(".partial"))).toBe(true); // it was made, and removed again
    expect(await foldersIn(dest)).toEqual([]);
    expect(await actions(p)).toEqual([STARTED]);
  });

  it.skipIf(process.platform === "win32")("a folder whose mode cannot be set is removed again", async () => {
    const { p } = await projectWith();
    chmodFails.on = true;
    await expect(run(p)).rejects.toThrow();
    expect(foldersMade.some((f) => f.endsWith(".partial"))).toBe(true);
    expect(await foldersIn(dest)).toEqual([]);
    expect(await actions(p)).toEqual([STARTED]);
  });

  it("a leftover that could not be removed is removed by a later export of the same run of the app", async () => {
    const { p } = await projectWith();
    onCopy(() => Promise.reject(new Error("the drive failed")));
    const shredPath = shred.shredPath;
    vi.spyOn(shred, "shredPath").mockImplementation((path, ...rest) =>
      path.endsWith(".partial") ? Promise.reject(new Error("the drive failed")) : shredPath(path, ...rest),
    );
    await expect(run(p)).rejects.toThrow();
    const [left] = await foldersIn(dest);
    expect(left).toMatch(/\.partial$/u);
    vi.restoreAllMocks();
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await utimes(join(dest, left!), old, old);
    await run(p);
    await expectWhole();
  });

  it("a lock during the copy is still 'locked', leaves no folder and the started entry alone", async () => {
    const { p } = await projectWith(true);
    onCopy(async (copy) => {
      await kit.repo.lockProject(p.id);
      return copy();
    });
    expect(isLockedRefusal(await run(p).catch((e: unknown) => e))).toBe(true);
    expect(await foldersIn(dest)).toEqual([]);
    expect(await actions(p)).toEqual([STARTED]);
  });

  it("the program dying during the copy leaves the .partial folder and the started entry alone", async () => {
    const { p } = await projectWith(true);
    onCopy(async (copy) => {
      await copy();
      throw new SimulatedCrash("died during the copy");
    });
    const dead = vi.spyOn(shred, "shredPath").mockRejectedValue(new SimulatedCrash("a dead program removes nothing"));
    await expect(run(p)).rejects.toThrow();
    dead.mockRestore();
    const left = await foldersIn(dest);
    expect(left).toEqual([expect.stringMatching(/\.partial$/u)]);
    expect(await actions(p)).toEqual([STARTED]);
    await unchangedByReopening(p);
    expect(await foldersIn(dest)).toEqual(left);
  });

  it("a rename that reports a failure after it worked leaves the finished folder and the started entry alone", async () => {
    const { p } = await projectWith();
    onRename(async (go) => {
      await go();
      throw Object.assign(new Error("The disk said no"), { code: "EIO" });
    });
    await expect(run(p)).rejects.toMatchObject({ name: "ExportFailedError", code: "EIO" });
    await expectWhole();
    expect(await actions(p)).toEqual([STARTED]);
    await unchangedByReopening(p);
  });

  it.each([
    { others: "no other note (an encrypted project)", withheld: 0 },
    { others: "a note of its own before it", withheld: 1 },
  ])("without its finished entry it is still exported, with $others: the folder whole, the started entry alone, the one sentence last in the notes and in no file", async ({ withheld }) => {
    const p = withheld ? await projectWithholding() : (await projectWith(true)).p;
    const own = withheld ? [WITHHELD_NOTE(1)] : [];
    const spy = onRename(async (go) => {
      await go();
      seams.failAuditAppendFor = p.id;
    });
    const r = await run(p);
    seams.failAuditAppendFor = undefined;
    spy.mockRestore();
    expect(PROJECT_EXPORT_UNFINISHED_NOTE).toBe("The project was exported, but the audit log shows only that the export was started.");
    expect(r.notes).toEqual([...own, PROJECT_EXPORT_UNFINISHED_NOTE]);
    expect(r).toMatchObject({ exported: 1, withheld, omittedFiles: 0 });
    await expectWhole();
    const unfinished = await filesOf(r.path);
    expect([...unfinished.keys()]).toEqual(expect.arrayContaining(["sources.bib", "sources.csl.json"]));
    for (const [, bytes] of unfinished) expect(bytes.toString("utf8")).not.toContain("audit log");
    expect(await actions(p)).toEqual([STARTED]);
    await unchangedByReopening(p);

    // A finished export of the same project: the same answer but for the sentence, and the same files, byte for byte.
    // notes.txt is among them only when the export has a note of its own.
    const again = await run(p);
    expect(again.path).not.toBe(r.path);
    expect(again).toEqual({ ...r, path: again.path, notes: own });
    const finished = await filesOf(again.path);
    expect(unfinished).toEqual(finished);
    expect(unfinished.get("notes.txt")?.toString("utf8")).toBe(withheld ? `${WITHHELD_NOTE(1)}\n` : undefined);
    expect(await actions(p)).toEqual([STARTED, STARTED, FINISHED]);
  });

  // A sentence put second is still last when the export has one note of its own, one put third when it has two, and so on;
  // and a count that is always 0 is right when no file is left out. So here the export has five notes of its own and
  // leaves three files out.
  it("without its finished entry, an export that leaves three files out still counts them and says the one sentence after all five of its own notes; notes.txt holds those five alone", async () => {
    const p = await projectWithFiveNotes();
    const spy = onRename(async (go) => {
      await go();
      seams.failAuditAppendFor = p.id;
    });
    const r = await run(p);
    seams.failAuditAppendFor = undefined;
    spy.mockRestore();
    expect(r.notes).toEqual([...FIVE_OWN, PROJECT_EXPORT_UNFINISHED_NOTE]);
    expect(r).toMatchObject({ exported: 4, withheld: 1, omittedFiles: 3 });
    expect(await foldersIn(dest)).toEqual([basename(r.path)]);
    const unfinished = await filesOf(r.path);
    const photos = [...unfinished].filter(([name]) => name.endsWith(".png")).map(([, bytes]) => bytes.toString("utf8"));
    expect(photos).toEqual(["png PLAIN 4"]);
    expect(unfinished.get("notes.txt")?.toString("utf8")).toBe(`${FIVE_OWN.join("\n")}\n`);
    for (const [, bytes] of unfinished) expect(bytes.toString("utf8")).not.toContain("audit log");
    expect(await actions(p)).toEqual([STARTED]);

    // A finished export of the same project: the same answer but for the sentence, and the same files, byte for byte.
    const again = await run(p);
    expect(again.path).not.toBe(r.path);
    expect(again).toEqual({ ...r, path: again.path, notes: FIVE_OWN });
    expect(await filesOf(again.path)).toEqual(unfinished);
    expect(await actions(p)).toEqual([STARTED, STARTED, FINISHED]);
  });

  // The folder has its name by the time the finished entry is tried, so no kind of failure there is the export's error.
  // Each of these, thrown on, would be answered in words of its own that are untrue here: a cancelled export says that
  // none was made, a failed one that it could not be completed. The append looks at no state of the library: the three
  // refusals are thrown by hand, as code changed later might.
  it.each<{ failure: string; untrue: string; error: (p: Project) => Error }>([
    { failure: "the refusal of a closed library", untrue: "a cancelled export", error: () => new LibraryClosedError() },
    { failure: "the refusal of a read-only library", untrue: "a failed export", error: () => new ReadOnlyLibraryError("offline") },
    { failure: "the refusal of a locked project", untrue: "a locked project's refusal", error: (p) => new ProjectLockedError(p.id) },
    {
      failure: "an input/output error naming a file",
      untrue: "a failed export (EIO)",
      error: (p) => {
        const path = join(kit.lib.root, p.folder, "audit", "0001.jsonl");
        return Object.assign(new Error(`EIO: i/o error, write '${path}'`), { code: "EIO", path });
      },
    },
    {
      failure: "a full disk",
      untrue: "a failed export (ENOSPC)",
      error: () => Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC", errno: -28, syscall: "write" }),
    },
  ])("a finished entry that fails with $failure is not $untrue: it is exported, with the sentence alone", async ({ error }) => {
    const { p } = await projectWith();
    onEntry(FINISHED, () => Promise.reject(error(p)));
    const r = await run(p);
    expect(r.notes).toEqual(["The project was exported, but the audit log shows only that the export was started."]);
    await expectWhole();
    expect(await actions(p)).toEqual([STARTED]);
  });

  it.each(["before", "while"])("the program dying %s the finished entry is written is no export that succeeded: the folder whole and the started entry alone", async (when) => {
    const { p } = await projectWith();
    if (when === "before") {
      onEntry(FINISHED, async () => {
        throw new SimulatedCrash("died before the finished entry");
      });
    } else {
      onRename(async (go) => {
        await go();
        seams.crashAt = "torn-audit";
      });
    }
    const dead = vi.spyOn(shred, "shredPath").mockRejectedValue(new SimulatedCrash("a dead program removes nothing"));
    await expect(run(p)).rejects.toThrow();
    dead.mockRestore();
    vi.restoreAllMocks();
    await expectWhole();
    await kit.reopen();
    expect(await actions(p)).toEqual([STARTED]);
    await unchangedByReopening(p);
  });

  it("a destination that leads into the library by the time it is to be named is refused; nothing gets the final name", async () => {
    const { p } = await projectWith();
    const elsewhere = join(kit.tmp, "earlier");
    const inLibrary = join(kit.lib.root, p.folder);
    const before = await foldersIn(inLibrary);
    const named = onRename((go) => go());
    onCopy(async (copy) => {
      const r = await copy();
      // Swapped as the last file of the export is written: the turn's own check is what sees it.
      const write = atomic.writeFileAtomic;
      vi.spyOn(atomic, "writeFileAtomic").mockImplementation(async (path, data, opts) => {
        await write(path, data, opts);
        if (basename(path) !== "sources.bib") return;
        await rename(dest, elsewhere);
        await symlink(inLibrary, dest, "junction");
      });
      return r;
    });
    await expect(run(p)).rejects.toBeInstanceOf(ExportDestinationError);
    expect(named.mock.calls.filter(([from]) => from.endsWith(".partial"))).toEqual([]);
    expect(await foldersIn(inLibrary)).toEqual(before);
    expect(await actions(p)).toEqual([STARTED]);
  });

  it("a destination that leads into the library by the time the earlier leftovers are removed gets no entry", async () => {
    const { p } = await projectWith();
    const inLibrary = join(kit.lib.root, p.folder);
    const before = await foldersIn(inLibrary);
    const leftover = join(dest, `${NAME} - export - modified 2026-01-05 0800.partial`);
    await mkdir(leftover, { recursive: true });
    await utimes(leftover, new Date("2026-01-05T08:00:00Z"), new Date("2026-01-05T08:00:00Z"));
    const remove = shred.shredPath;
    let swapped = false;
    vi.spyOn(shred, "shredPath").mockImplementation(async (path) => {
      await remove(path);
      if (path !== leftover) return;
      await rename(dest, join(kit.tmp, "earlier"));
      await symlink(inLibrary, dest, "junction");
      swapped = true;
    });
    await expect(run(p)).rejects.toBeInstanceOf(ExportDestinationError);
    expect(swapped).toBe(true);
    expect(await foldersIn(inLibrary)).toEqual(before);
    expect(await actions(p)).toEqual([]);
  });

  it("a destination that leads into the library once the started entry is written gets no copy and no folder, not even for a moment", async () => {
    const { p } = await projectWith();
    const inLibrary = join(kit.lib.root, p.folder);
    const before = await foldersIn(inLibrary);
    await mkdir(dest);
    onEntry(STARTED, async (append) => {
      await append();
      await rename(dest, join(kit.tmp, "earlier"));
      await symlink(inLibrary, dest, "junction");
    });
    const made = onCopy((copy) => copy());
    await expect(run(p)).rejects.toBeInstanceOf(ExportDestinationError);
    expect(made).not.toHaveBeenCalled();
    expect(foldersMade).toContain(dest); // the recorder sees the export's own calls
    expect(foldersMade.filter((path) => path.endsWith(".partial"))).toEqual([]);
    expect(await foldersIn(inLibrary)).toEqual(before);
    expect(await actions(p)).toEqual([STARTED]);
  });

  it("a library that goes offline before the publishing turn is refused before the final name; no folder is left", async () => {
    const { p } = await projectWith();
    let offline: Promise<void> | undefined;
    beforeTurn(() => {
      offline = markOffline(kit.lib);
    });
    await expect(run(p)).rejects.toBeInstanceOf(ExportFailedError);
    expect(offline).toBeDefined();
    await offline;
    expect(await foldersIn(dest)).toEqual([]);
    expect(await actions(p)).toEqual([STARTED]);
  });
});

describe("FR-990: why a project export's finished entry could not be written", () => {
  it("is handed once to the repository's onExportUnrecorded, with the action and the very error; the export and its notes are as without one", async () => {
    const { p } = await projectWith();
    const told: Array<[string, unknown]> = [];
    await kit.reopen({ onExportUnrecorded: (action, error) => void told.push([action, error]) });
    const failure = Object.assign(new Error("ENOSPC: no space left on device, write '/Users/ana/Fieldwork 2024/audit/000001.jsonl'"), { code: "ENOSPC" });
    const spy = onEntry(FINISHED, () => Promise.reject(failure));
    const r = await run(p);
    spy.mockRestore();
    expect(told).toHaveLength(1);
    expect(told[0]![0]).toBe("export.project");
    expect(told[0]![1]).toBe(failure);
    expect(r.notes).toEqual(["The project was exported, but the audit log shows only that the export was started."]);
    expect(r).toMatchObject({ exported: 1, withheld: 0, omittedFiles: 0 });
    await expectWhole();
    expect(await actions(p)).toEqual([STARTED]);

    // A whole export, and one whose started entry fails, tell it nothing.
    expect((await run(p)).notes).toEqual([]);
    seams.failAuditAppendFor = p.id;
    await expect(run(p)).rejects.toBeDefined();
    seams.failAuditAppendFor = undefined;
    expect(told).toHaveLength(1);
  });
});

describe("FR-966: a close during a project export", () => {
  it("before the publishing turn: cancelled in its own sentence, no folder, the started entry alone", async () => {
    const { p } = await projectWith();
    let close: Promise<void> | undefined;
    beforeTurn(() => {
      close = kit.lib.close();
    });
    const err = await run(p).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ExportCancelledError);
    expect((err as Error).message).toBe(exportClosedSentence(NAME));
    expect(close).toBeDefined();
    await close;
    expect(await foldersIn(dest)).toEqual([]);
    expect(await actions(p)).toEqual([STARTED]);
  });

  it.each(["final name", "finished entry"])("at the %s: it waits for the export, which ends with its folder and both entries; the folder is never removed", async (step) => {
    const { p } = await projectWith();
    const entered = gate();
    const resume = gate();
    const hold = async (go: () => Promise<void>) => {
      entered.release();
      await resume.promise;
      await go();
    };
    if (step === "final name") onRename(hold);
    else onEntry(FINISHED, hold);
    const removed = vi.spyOn(shred, "shredPath");
    const work = run(p);
    await Promise.race([entered.promise, work]);
    let closed = false;
    const close = kit.lib.close().then(() => {
      closed = true;
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(closed).toBe(false);
    resume.release();
    const r = await work;
    await close;
    expect(dirname(r.path)).toBe(dest);
    await expectWhole();
    expect(removed.mock.calls.map(([path]) => path)).not.toContain(r.path);
    expect(await actions(p)).toEqual([STARTED, FINISHED]);
  });
});
