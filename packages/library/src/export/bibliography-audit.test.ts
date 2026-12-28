/**
 * FR-966. A saved bibliography has a "started" audit entry before the file can appear and a "finished" entry
 * (`export.bibliography`) after it, both with one random id. "Started" is never taken back, and nothing is added or
 * guessed at the next opening. An empty selection needs no renderer and still makes the real decision, file and entries.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuditEvent, Project } from "@ao/core";
import { IN_LIBRARY_TEXT } from "@ao/shared";
import * as atomic from "../fs/atomic.js";
import * as customStyles from "../citation/custom-styles.js";
import * as folders from "../fs/inside-library.js";
import { markOffline, openLibrary, whileOpen } from "../library.js";
import { InvalidInputError, LibraryClosedError, ProjectLockedError, ReadOnlyLibraryError } from "../repo/errors.js";
import * as io from "../repo/io.js";
import { SimulatedCrash, openTestRepo, seams } from "../repo/testing.js";
import { BIBLIOGRAPHY_UNFINISHED_NOTE, WITHHELD_NOTE, exportBibliography } from "./bibliography.js";
import { DEID_GOV, OPEN_GOV, addSource, auditEvents, makeKit, makeProject, type Kit } from "./test-kit.js";

const STARTED = "export.bibliography-started";
const FINISHED = "export.bibliography";
const NAME = "Zanzibar Orchard";
const publishFile = atomic.writeFileAtomic;

let kit: Kit;
beforeEach(async () => {
  kit = await makeKit("ao-bib-audit-");
});
afterEach(async () => {
  vi.restoreAllMocks();
  seams.failAuditAppendFor = undefined;
  seams.crashAt = undefined;
  await kit.close();
});

const entries = async (p: Project) => (await auditEvents(kit, p)).filter((e) => e.action.startsWith("export."));
const actions = async (p: Project) => (await entries(p)).map((e) => e.action);
const idOf = (e: AuditEvent | undefined) => e?.details?.saveId;
const filesIn = async (dir: string) => (existsSync(dir) ? (await readdir(dir)).sort() : []);
const save = (p: Project, dest?: string) => exportBibliography(kit.repo, p.id, { sourceIds: [] }, "apa", "text", dest);

/** Runs `step` around the bibliography's own publication only (the engine's other files are written as ever). */
function onPublish(dir: string, step: (write: () => Promise<void>, path: string) => Promise<void>) {
  return vi.spyOn(atomic, "writeFileAtomic").mockImplementation((path, data, opts) => {
    const write = () => publishFile(path, data, opts);
    return dirname(path) === dir ? step(write, path) : write();
  });
}

/** Runs `step` around the append of the entry named `action`. */
function onEntry(action: string, step: (append: () => Promise<void>) => Promise<void>) {
  const core = kit.repo["core"];
  const append = core.auditNow.bind(core);
  vi.spyOn(core, "auditNow").mockImplementation((st, input) => (input.action === action ? step(() => append(st, input)) : append(st, input)));
}

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/** The log is intact, and a later opening adds nothing about any save. */
async function unchangedByReopening(p: Project) {
  const before = await entries(p);
  await kit.reopen();
  expect(await entries(p)).toEqual(before);
  expect(kit.repo.integrityWarnings.filter((w) => w.kind === "audit-recorded-late")).toEqual([]);
  expect(await kit.repo.verifyAudit(p.id)).toMatchObject({ ok: true, anchored: true });
  expect(existsSync(join(kit.lib.root, p.folder, "attention"))).toBe(false);
}

const FOLDERS = [{ folder: "the library's Exports" }, { folder: "a chosen folder" }];
const destOf = (folder: string) => (folder === "a chosen folder" ? join(kit.tmp, "Chosen Place") : undefined);
const dirOf = (folder: string) => destOf(folder) ?? join(kit.lib.root, "Exports");

describe("FR-966: a completed save", () => {
  it.each(FOLDERS.flatMap((f) => [{ ...f, encrypted: false }, { ...f, encrypted: true }]))(
    "has one started entry before the file and one finished entry after it, in $folder (encrypted: $encrypted)",
    async ({ folder, encrypted }) => {
      const p = await makeProject(kit, OPEN_GOV, encrypted, NAME);
      const dir = dirOf(folder);
      const seen: string[] = [];
      onEntry(STARTED, async (append) => {
        expect(await filesIn(dir)).toEqual([]);
        await append();
        seen.push("started");
      });
      onPublish(dir, async (write) => {
        expect(await actions(p)).toEqual([STARTED]);
        await write();
        seen.push("published");
      });
      onEntry(FINISHED, async (append) => {
        expect(await filesIn(dir)).toHaveLength(1);
        await append();
        seen.push("finished");
      });
      const r = await save(p, destOf(folder));
      expect(seen).toEqual(["started", "published", "finished"]);
      expect(r.notes).toEqual([]);
      expect(await readFile(r.path!, "utf8")).toBe(r.content);

      const [started, finished, ...rest] = await entries(p);
      expect(rest).toEqual([]);
      const saveId = idOf(started);
      expect(saveId).toMatch(/^[0-9a-f]{32}$/u);
      const same = { entity: { type: "project", id: p.id }, decision: { result: "allow" }, details: { saveId, style: "apa", format: "text", exported: 0, withheld: 0 } };
      expect(started).toMatchObject({ action: STARTED, ...same });
      expect(finished).toMatchObject({ action: FINISHED, ...same });
      expect(Object.keys(started!.details!).sort()).toEqual(["exported", "format", "saveId", "style", "withheld"]);
      expect(Object.keys(finished!.details!).sort()).toEqual(["exported", "format", "saveId", "style", "withheld"]);
      const text = JSON.stringify([started, finished]);
      for (const secret of [kit.tmp, "Exports", "Chosen Place", NAME, basename(r.path!), ".txt"]) expect(text).not.toContain(secret);
      await unchangedByReopening(p);
    },
  );

  it("gives each save its own id, and both entries the counts of what was exported and withheld", async () => {
    const p = await makeProject(kit, DEID_GOV, false, NAME);
    const held = await addSource(kit, p, { title: "Withheld title", identifiable: true });
    for (let i = 0; i < 2; i++) await exportBibliography(kit.repo, p.id, { sourceIds: [held.source.id] }, "apa", "html");
    const all = await entries(p);
    expect(all.map((e) => e.action)).toEqual([STARTED, FINISHED, STARTED, FINISHED]);
    for (const e of all) expect(e.details).toMatchObject({ format: "html", exported: 0, withheld: 1 });
    expect(idOf(all[0])).toBe(idOf(all[1]));
    expect(idOf(all[2])).toBe(idOf(all[3]));
    expect(idOf(all[0])).not.toBe(idOf(all[2]));
    expect(JSON.stringify(all)).not.toContain("Withheld title");
  });
});

describe.each(FOLDERS)("FR-966: a failure in $folder", ({ folder }) => {
  it("of the started entry stops the save: no file, no entry; a retry saves", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, NAME);
    const publish = onPublish(dirOf(folder), (write) => write());
    seams.failAuditAppendFor = p.id;
    await expect(save(p, destOf(folder))).rejects.toThrow("simulated audit append failure");
    seams.failAuditAppendFor = undefined;
    expect(publish.mock.calls.filter(([path]) => dirname(path) === dirOf(folder))).toEqual([]);
    expect(await filesIn(dirOf(folder))).toEqual([]);
    expect(await actions(p)).toEqual([]);
    const r = await save(p, destOf(folder));
    expect(await filesIn(dirOf(folder))).toEqual([basename(r.path!)]);
    expect(await actions(p)).toEqual([STARTED, FINISHED]);
    await unchangedByReopening(p);
  });

  it.each([{ appeared: false }, { appeared: true }])("of the publication shows its own error and keeps the started entry (the file appeared: $appeared); a retry has its own entries", async ({ appeared }) => {
    const p = await makeProject(kit, OPEN_GOV, false, NAME);
    const failure = Object.assign(new Error("The disk said no"), { code: "EIO" });
    const spy = onPublish(dirOf(folder), async (write) => {
      if (appeared) await write(); // a network drive can report failure for a rename that worked
      throw failure;
    });
    await expect(save(p, destOf(folder))).rejects.toBe(failure);
    expect(await filesIn(dirOf(folder))).toHaveLength(appeared ? 1 : 0);
    expect(await actions(p)).toEqual([STARTED]);
    spy.mockRestore();
    const r = await save(p, destOf(folder));
    expect(r.notes).toEqual([]);
    expect(await filesIn(dirOf(folder))).toHaveLength(appeared ? 2 : 1);
    const all = await entries(p);
    expect(all.map((e) => e.action)).toEqual([STARTED, STARTED, FINISHED]);
    expect(idOf(all[1])).toBe(idOf(all[2]));
    expect(idOf(all[0])).not.toBe(idOf(all[1]));
    await unchangedByReopening(p);
  });

  it("of the finished entry leaves a successful save that shows the file and says so; a retry makes another copy", async () => {
    const p = await makeProject(kit, DEID_GOV, false, NAME);
    const held = await addSource(kit, p, { title: "Withheld title", identifiable: true });
    const run = () => exportBibliography(kit.repo, p.id, { sourceIds: [held.source.id] }, "apa", "text", destOf(folder));
    const spy = onPublish(dirOf(folder), async (write) => {
      await write();
      seams.failAuditAppendFor = p.id;
    });
    const r = await run();
    seams.failAuditAppendFor = undefined;
    spy.mockRestore();
    expect(BIBLIOGRAPHY_UNFINISHED_NOTE).toBe("The bibliography was saved, but the audit log shows only that the save was started.");
    expect(r.notes).toEqual([WITHHELD_NOTE(1), BIBLIOGRAPHY_UNFINISHED_NOTE]);
    expect(await readFile(r.path!, "utf8")).toBe(r.content);
    expect(r.content).toContain(WITHHELD_NOTE(1));
    expect(r.content).not.toContain("audit log");
    expect(await actions(p)).toEqual([STARTED]);
    await unchangedByReopening(p);

    const again = await run();
    expect(again.path).not.toBe(r.path);
    expect(again.notes).toEqual([WITHHELD_NOTE(1)]);
    expect(await filesIn(dirOf(folder))).toHaveLength(2);
    expect(await actions(p)).toEqual([STARTED, STARTED, FINISHED]);
  });
});

describe("FR-990: why a saved bibliography's finished entry could not be written", () => {
  it("is handed once to the repository's onExportUnrecorded, with the action and the very error; the save and its notes are as without one", async () => {
    const p = await makeProject(kit, DEID_GOV, false, NAME);
    const held = await addSource(kit, p, { title: "Withheld title", identifiable: true });
    const told: Array<[string, unknown]> = [];
    await kit.reopen({ onExportUnrecorded: (action, error) => void told.push([action, error]) });
    const failure = Object.assign(new Error("EIO: i/o error, write '/Users/ana/Fieldwork 2024/audit/000001.jsonl'"), { code: "EIO" });
    onEntry(FINISHED, () => Promise.reject(failure));
    const r = await exportBibliography(kit.repo, p.id, { sourceIds: [held.source.id] }, "apa", "text");
    vi.restoreAllMocks();
    expect(told).toHaveLength(1);
    expect(told[0]![0]).toBe("export.bibliography");
    expect(told[0]![1]).toBe(failure);
    expect(r.notes).toEqual([WITHHELD_NOTE(1), "The bibliography was saved, but the audit log shows only that the save was started."]);
    expect(await readFile(r.path!, "utf8")).toBe(r.content);
    expect(await actions(p)).toEqual([STARTED]);

    expect((await save(p)).notes).toEqual([]);
    expect(told).toHaveLength(1);
  });
});

describe.each(FOLDERS)("FR-966: the program dies in $folder", ({ folder }) => {
  it("while writing the started entry: no file, and the cut-off line is trimmed as ever", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, NAME);
    seams.crashAt = "torn-audit";
    await expect(save(p, destOf(folder))).rejects.toBeInstanceOf(SimulatedCrash);
    expect(await filesIn(dirOf(folder))).toEqual([]);
    await kit.reopen();
    expect(await actions(p)).toEqual([]);
    expect(await kit.repo.verifyAudit(p.id)).toMatchObject({ ok: true });
  });

  it("after the started entry, before the file has its name: started only, and a leftover temporary file stays", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, NAME);
    const dir = dirOf(folder);
    const spy = onPublish(dir, async (_write, path) => {
      await writeFile(atomic.tempPathFor(path), "half");
      throw new SimulatedCrash("died before the rename");
    });
    await expect(save(p, destOf(folder))).rejects.toBeInstanceOf(SimulatedCrash);
    spy.mockRestore();
    const left = await filesIn(dir);
    expect(left).toHaveLength(1);
    expect(left[0]).toMatch(/\.tmp-[0-9a-f]{16}$/u);
    expect(await actions(p)).toEqual([STARTED]);
    await unchangedByReopening(p);
    expect(await filesIn(dir)).toEqual(left);
  });

  it.each(["before", "while"])("after the file, %s writing the finished entry: the file and started only", async (when) => {
    const p = await makeProject(kit, OPEN_GOV, false, NAME);
    if (when === "before") {
      onEntry(FINISHED, async () => {
        throw new SimulatedCrash("died before the finished entry");
      });
    } else {
      onPublish(dirOf(folder), async (write) => {
        await write();
        seams.crashAt = "torn-audit";
      });
    }
    await expect(save(p, destOf(folder))).rejects.toBeInstanceOf(SimulatedCrash);
    vi.restoreAllMocks();
    expect(await filesIn(dirOf(folder))).toHaveLength(1);
    await kit.reopen();
    expect(await actions(p)).toEqual([STARTED]);
    await unchangedByReopening(p);
  });
});

describe("FR-966: the folder is checked before and after the started entry", () => {
  it("a folder refused before it leaves no entry", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, NAME);
    await expect(save(p, join(kit.lib.root, p.folder, "new"))).rejects.toBeInstanceOf(InvalidInputError);
    expect(await actions(p)).toEqual([]);
  });

  it("a folder replaced while the save waits for another library's save gets no entry and no file", async () => {
    const other = await makeKit("ao-bib-audit-other-");
    const written = gate();
    const resume = gate();
    try {
      const p = await makeProject(kit, OPEN_GOV, false, NAME);
      const q = await makeProject(other, OPEN_GOV, false, NAME);
      const dir = join(kit.tmp, "shared");
      const earlier = join(kit.tmp, "earlier");
      await mkdir(dir);
      onPublish(dir, async (write) => {
        await write();
        written.release();
        await resume.promise;
      });
      const first = exportBibliography(other.repo, q.id, { sourceIds: [] }, "apa", "text", dir);
      await written.promise;

      // The second save joins the queue as soon as it has read which folder it is to write to.
      const real = vi.spyOn(folders, "realOrNearest");
      const id = vi.spyOn(folders, "folderId");
      const second = save(p, dir).catch((err: unknown) => err);
      await vi.waitFor(() => {
        expect(real).toHaveBeenCalledWith(dir);
        expect(id).toHaveBeenCalledWith(dir);
      });
      await Promise.all([...real.mock.results, ...id.mock.results].map((r) => r.value));
      await new Promise((r) => setImmediate(r));
      await rename(dir, earlier);
      await mkdir(dir);
      resume.release();

      const saved = await first;
      expect(await second).toMatchObject({ code: "EPERM" });
      expect(await actions(p)).toEqual([]);
      expect(await filesIn(dir)).toEqual([]);
      expect(await filesIn(earlier)).toEqual([basename(saved.path!)]);
    } finally {
      resume.release();
      await other.close();
    }
  });

  it.each(["into the project", "to another folder"])("a folder redirected %s while it is written gets no file and is not listed; started stays", async (where) => {
    const p = await makeProject(kit, OPEN_GOV, false, NAME);
    const outside = join(kit.tmp, "outside");
    const alias = join(kit.tmp, "alias");
    const target = where === "into the project" ? join(kit.lib.root, p.folder) : join(kit.tmp, "other");
    await mkdir(outside);
    if (where === "to another folder") await mkdir(target);
    await symlink(outside, alias, "junction");
    const before = await filesIn(target);
    const list = vi.spyOn(io, "namesIn");
    onEntry(STARTED, async (append) => {
      await append();
      await rename(alias, join(kit.tmp, "earlier"));
      await symlink(target, alias, "junction");
    });
    await expect(save(p, alias)).rejects.toMatchObject(where === "into the project" ? { message: IN_LIBRARY_TEXT.exportFile } : { code: "EPERM" });
    expect(list).not.toHaveBeenCalledWith(alias);
    expect(await filesIn(outside)).toEqual([]);
    expect(await filesIn(target)).toEqual(before);
    expect(await actions(p)).toEqual([STARTED]);
  });
});

describe("FR-966: the states of the library", () => {
  it("a damaged log still takes both entries and still shows as damaged", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, NAME);
    await kit.repo.createTag(p.id, "one");
    const log = join(kit.lib.root, p.folder, "audit", "0001.jsonl");
    const lines = (await readFile(log, "utf8")).split("\n");
    lines[0] = lines[0]!.replace('"tester"', '"altered"');
    await writeFile(log, lines.join("\n"));
    await kit.reopen();
    expect((await kit.repo.verifyAudit(p.id)).ok).toBe(false);
    const r = await save(p);
    expect(r.notes).toEqual([]);
    expect(await actions(p)).toEqual([STARTED, FINISHED]);
    expect((await kit.repo.verifyAudit(p.id)).ok).toBe(false);
  });

  it("a lock file deleted from outside while the library is open refuses nothing new", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, NAME);
    const locks = (await readdir(kit.lib.root)).filter((n) => /lock/iu.test(n));
    expect(locks).toHaveLength(1);
    await rm(join(kit.lib.root, locks[0]!));
    const r = await save(p);
    expect(existsSync(r.path!)).toBe(true);
    expect(await actions(p)).toEqual([STARTED, FINISHED]);
  });

  it("a read-only library is refused before anything is written, and still shows an earlier started entry", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, NAME);
    onEntry(FINISHED, async () => {
      throw new Error("the disk said no");
    });
    await save(p);
    const files = await filesIn(dirOf("Exports"));
    const lib = await openLibrary(kit.lib.root, { clock: () => kit.clock.now, deviceId: "dev-B", hostname: "host-B", pid: process.pid, isPidAlive: () => true, appConfigDir: join(kit.tmp, "config-B"), settleMs: 0, setInterval: () => ({}), clearInterval: () => {} });
    try {
      expect(lib.mode).toBe("read-only");
      const repo = await openTestRepo(lib, kit.ring, { clock: () => kit.clock.now, tz: "UTC", actor: "reader" });
      await expect(exportBibliography(repo, p.id, { sourceIds: [] }, "apa", "text", join(kit.tmp, "Elsewhere"))).rejects.toBeInstanceOf(ReadOnlyLibraryError);
      expect(existsSync(join(kit.tmp, "Elsewhere"))).toBe(false);
      expect((await repo.readAudit(p.id)).events.filter((e) => e.action.startsWith("export.")).map((e) => e.action)).toEqual([STARTED]);
    } finally {
      await lib.close();
    }
    expect(await filesIn(dirOf("Exports"))).toEqual(files);
    expect(await actions(p)).toEqual([STARTED]);
  });

  it("a library that becomes read-only before the save's turn is refused with no entry, folder or file", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, NAME);
    const dir = join(kit.tmp, "Elsewhere");
    const core = kit.repo["core"];
    const serial = core.serial.bind(core);
    let offline: Promise<void> | undefined;
    // The save's own turn is queued after its first check, and begins only in a later microtask.
    vi.spyOn(core, "serial").mockImplementation((run) => {
      const work = serial(run);
      if (/saveBibliography/u.test(new Error().stack ?? "")) offline = markOffline(kit.lib);
      return work;
    });
    await expect(save(p, dir)).rejects.toBeInstanceOf(ReadOnlyLibraryError);
    expect(offline).toBeDefined();
    await offline;
    expect(existsSync(dir)).toBe(false);
    expect(await actions(p)).toEqual([]);
  });

  it("a locked project refuses a new save with no entry", async () => {
    const p = await makeProject(kit, OPEN_GOV, true, NAME);
    const a = await addSource(kit, p, { title: "Sealed title" });
    await kit.repo.lockProject(p.id);
    await expect(exportBibliography(kit.repo, p.id, { sourceIds: [a.source.id] }, "apa", "text")).rejects.toBeInstanceOf(ProjectLockedError);
    expect(await actions(p)).toEqual([]);
    expect(await filesIn(dirOf("Exports"))).toEqual([]);
  });

  it.skipIf(!customStyles.bundleAvailable())("a project locked after its text was made still gets the file and both entries", async () => {
    const p = await makeProject(kit, OPEN_GOV, true, NAME);
    const a = await addSource(kit, p, { title: "Sealed title" });
    const render = customStyles.renderBibliographyIn;
    vi.spyOn(customStyles, "renderBibliographyIn").mockImplementation(async (...args) => {
      const body = await render(...args);
      await kit.repo.lockProject(p.id);
      return body;
    });
    const r = await exportBibliography(kit.repo, p.id, { sourceIds: [a.source.id] }, "apa", "text");
    expect(kit.repo.isUnlocked(p.id)).toBe(false);
    expect(r.notes).toEqual([]);
    const all = await entries(p);
    expect(all.map((e) => e.action)).toEqual([STARTED, FINISHED]);
    expect(JSON.stringify(all)).not.toContain("Sealed title");
  });
});

describe("FR-966: a stop and a close at each step", () => {
  it.each(FOLDERS.flatMap((f) => ["started", "publication", "finished"].map((step) => ({ ...f, step }))))(
    "at the $step in $folder waits for the save, which ends with its file and both entries",
    async ({ folder, step }) => {
      const p = await makeProject(kit, OPEN_GOV, false, NAME);
      const entered = gate();
      const resume = gate();
      const hold = async (go: () => Promise<void>) => {
        entered.release();
        await resume.promise;
        await go();
      };
      if (step === "publication") onPublish(dirOf(folder), hold);
      else onEntry(step === "started" ? STARTED : FINISHED, hold);
      const stop = new AbortController();
      const work = whileOpen(kit.lib, stop.signal, () => save(p, destOf(folder)));
      await entered.promise;
      stop.abort();
      let closed = false;
      const close = kit.lib.close().then(() => {
        closed = true;
      });
      const late = save(p, destOf(folder)).catch((err: unknown) => err);
      await new Promise((r) => setTimeout(r, 20));
      expect(closed).toBe(false);
      resume.release();
      const r = await work;
      await close;
      expect(await late).toBeInstanceOf(LibraryClosedError);
      expect(r.notes).toEqual([]);
      expect(await realpath(r.path!)).toBeTruthy();
      expect(await filesIn(dirOf(folder))).toHaveLength(1);
      expect(await actions(p)).toEqual([STARTED, FINISHED]);
    },
  );

  it("a stop before the save turn leaves no entry and no file", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, NAME);
    const stop = new AbortController();
    const entered = gate();
    const resume = gate();
    const turn = kit.repo["core"].serial(async () => {
      entered.release();
      await resume.promise;
    });
    await entered.promise;
    const work = whileOpen(kit.lib, stop.signal, () => save(p)).catch((err: unknown) => err);
    stop.abort();
    resume.release();
    await turn;
    expect(await work).toBeInstanceOf(LibraryClosedError);
    expect(await actions(p)).toEqual([]);
    expect(await filesIn(dirOf("Exports"))).toEqual([]);
  });
});
