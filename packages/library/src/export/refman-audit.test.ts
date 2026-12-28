/**
 * FR-966. A reference file written for the user has a "started" audit entry before it can appear or replace anything and
 * a "finished" entry (`export.refman`) after it, both with one random id. "Started" is never taken back, and nothing is
 * added or guessed at the next opening. When only the "finished" entry fails, the file stays, the export succeeds and the
 * last of its notes says so. The text handed out without a file keeps its one entry, with no id.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuditEvent, Project } from "@ao/core";
import { IN_LIBRARY_TEXT } from "@ao/shared";
import * as atomic from "../fs/atomic.js";
import { markOffline } from "../library.js";
import { LibraryClosedError, ProjectLockedError, ReadOnlyLibraryError } from "../repo/errors.js";
import { openRepo, publishRecorded } from "../repo/repo.js";
import { SimulatedCrash, seams } from "../repo/testing.js";
import { DEIDENTIFIED_NOTE, EXPORT_FILE_IS_FOLDER, EXPORT_FILE_IS_LINK, PARTICIPANT_CODE_MISSING_NOTE, REFMAN_UNFINISHED_NOTE, exportRefman, writeRefmanExport } from "./refman-export.js";
import { DEID_GOV, OPEN_GOV, addSource, auditEvents, makeKit, makeProject, type Kit } from "./test-kit.js";

const STARTED = "export.refman-started";
const FINISHED = "export.refman";
const NAME = "Zanzibar Orchard";
const TITLE = "Harbour ledgers of Lamu";
const FILE = "Quiet Lagoon.ris";
const KEYS = ["excluded", "exported", "format", "includeTags", "saveId"];
/** The export's own note of a source it left out, which comes before the one about the audit log. */
const LEFT_OUT = "1 source was left out because this project allows only de-identified exports and it holds identifiable data.";
/** Five notes of the export's own, in their order: the most that one reference export can have. */
const FIVE_OWN = [
  LEFT_OUT,
  "1 source was left out because a participant in it has no participant code yet.",
  "1 citation key was changed to be valid or unique in this export.",
  "In 1 source participants' names were replaced by their codes.",
  "1 citation key was not exported because the source involves a participant (a key is often made from a name); a plain key was used instead.",
];
const publishFile = atomic.writeFileAtomic;

let kit: Kit;
beforeEach(async () => {
  kit = await makeKit("ao-refman-audit-");
  await mkdir(join(kit.tmp, "Chosen Place"));
  await mkdir(join(kit.lib.root, "Exports"), { recursive: true });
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
const filesIn = async (dir: string) => (await readdir(dir)).sort();

async function projectWith(encrypted = false): Promise<{ p: Project; ids: string[] }> {
  const p = await makeProject(kit, OPEN_GOV, encrypted, NAME);
  return { p, ids: [(await addSource(kit, p, { title: TITLE })).source.id] };
}
const save = (p: Project, ids: string[], out: string) => writeRefmanExport(kit.repo, p.id, ids, "ris", out);

/** Runs `step` around the writing of the exported file only (the engine's other files are written as ever). */
function onPublish(out: string, step: (write: () => Promise<void>) => Promise<void>) {
  return vi.spyOn(atomic, "writeFileAtomic").mockImplementation((path, data, opts) => {
    const write = () => publishFile(path, data, opts);
    return path === out ? step(write) : write();
  });
}

/** Runs `step` around the append of the entry named `action`. */
function onEntry(action: string, step: (append: () => Promise<void>) => Promise<void>) {
  const core = kit.repo["core"];
  const append = core.auditNow.bind(core);
  return vi.spyOn(core, "auditNow").mockImplementation((st, input) => (input.action === action ? step(() => append(st, input)) : append(st, input)));
}

/** Runs `step` once the export has asked for its own write turn; with `inTurn`, as the first thing in that turn. */
function onTurn(step: () => unknown, inTurn = false) {
  const core = kit.repo["core"];
  const serial = core.serial.bind(core);
  vi.spyOn(core, "serial").mockImplementation((run) => {
    if (!/publishRecorded/u.test(new Error().stack ?? "")) return serial(run);
    if (inTurn) {
      return serial(async () => {
        await step();
        return run();
      });
    }
    const work = serial(run);
    step();
    return work;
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

const FOLDERS = [{ folder: "the library's Exports" }, { folder: "a chosen folder" }];
const dirOf = (folder: string) => (folder === "a chosen folder" ? join(kit.tmp, "Chosen Place") : join(kit.lib.root, "Exports"));

describe("FR-966: a completed reference export", () => {
  it.each(FOLDERS.flatMap((f) => [{ ...f, encrypted: false }, { ...f, encrypted: true }]))(
    "has one started entry before the file and one finished entry after it, in $folder (encrypted: $encrypted)",
    async ({ folder, encrypted }) => {
      const { p, ids } = await projectWith(encrypted);
      const tag = await kit.repo.createTag(p.id, "Saltpetre");
      const dir = dirOf(folder);
      const out = join(dir, FILE);
      const seen: string[] = [];
      onEntry(STARTED, async (append) => {
        expect(await filesIn(dir)).toEqual([]);
        await append();
        seen.push("started");
      });
      onPublish(out, async (write) => {
        expect(await actions(p)).toEqual([STARTED]);
        await write();
        seen.push("published");
      });
      onEntry(FINISHED, async (append) => {
        expect(await filesIn(dir)).toEqual([FILE]);
        await append();
        seen.push("finished");
      });
      const tagged = await addSource(kit, p, { title: "Tagged title", tagIds: [tag.id] });
      const all = [...ids, tagged.source.id];
      const r = await writeRefmanExport(kit.repo, p.id, all, "ris", out, { includeTags: true });
      expect(seen).toEqual(["started", "published", "finished"]);
      expect(r).toMatchObject({ exported: 2, excluded: [], notes: [] });
      expect(await readFile(out, "utf8")).toBe(r.text);
      if (process.platform !== "win32") expect((await stat(out)).mode & 0o777).toBe(0o600);
      expect(r.text).toContain("Saltpetre");

      const [started, finished, ...rest] = await entries(p);
      expect(rest).toEqual([]);
      const saveId = idOf(started);
      expect(saveId).toMatch(/^[0-9a-f]{32}$/u);
      const same = { entity: { type: "project", id: p.id }, decision: { result: "allow" } };
      const details = { saveId, format: "ris", exported: 2, excluded: 0, includeTags: true };
      expect(started).toMatchObject({ action: STARTED, ...same });
      expect(finished).toMatchObject({ action: FINISHED, ...same });
      expect(started!.details).toEqual(details);
      expect(finished!.details).toEqual(details);
      const text = JSON.stringify([started, finished]);
      for (const secret of [kit.tmp, "Exports", "Chosen Place", NAME, TITLE, "Tagged title", "Saltpetre", tag.id, FILE, ".ris", ...all]) expect(text).not.toContain(secret);
      await unchangedByReopening(p);
    },
  );

  it("gives each export its own id, and both entries the counts, never which sources were left out", async () => {
    const p = await makeProject(kit, DEID_GOV, false, NAME);
    const held = await addSource(kit, p, { title: "Withheld title", identifiable: true });
    const out = join(dirOf("a chosen folder"), FILE);
    for (let i = 0; i < 2; i++) await save(p, [held.source.id], out);
    const all = await entries(p);
    expect(all.map((e) => e.action)).toEqual([STARTED, FINISHED, STARTED, FINISHED]);
    for (const e of all) {
      expect(e.details).toMatchObject({ format: "ris", exported: 0, excluded: 1, includeTags: false });
      expect(Object.keys(e.details!).sort()).toEqual(KEYS);
    }
    expect(idOf(all[0])).toBe(idOf(all[1]));
    expect(idOf(all[2])).toBe(idOf(all[3]));
    expect(idOf(all[0])).not.toBe(idOf(all[2]));
    expect(JSON.stringify(all)).not.toContain(held.source.id);
  });

  it("the text handed out without a file keeps its one entry, with no id", async () => {
    const { p, ids } = await projectWith();
    await exportRefman(kit.repo, p.id, ids, "bibtex");
    const all = await entries(p);
    expect(all.map((e) => e.action)).toEqual([FINISHED]);
    expect(all[0]!.details).toEqual({ format: "bibtex", exported: 1, excluded: 0, includeTags: false });
  });

  it("the text handed out without a file gets no sentence about the log: a failure of its one entry is the error, as ever", async () => {
    const { p, ids } = await projectWith();
    expect((await exportRefman(kit.repo, p.id, ids, "bibtex")).notes).toEqual([]);
    seams.failAuditAppendFor = p.id;
    await expect(exportRefman(kit.repo, p.id, ids, "bibtex")).rejects.toThrow("simulated audit append failure");
    seams.failAuditAppendFor = undefined;
    expect(await actions(p)).toEqual([FINISHED]);
  });
});

/** What a repository opened with this `onExportUnrecorded` was told, call by call. */
function listener() {
  const told: Array<[action: string, error: unknown]> = [];
  return { told, onExportUnrecorded: (action: string, error: unknown) => void told.push([action, error]) };
}

describe("FR-990: why a reference export's finished entry could not be written", () => {
  it("is handed once to the repository's onExportUnrecorded, with the action and the very error; the export, its notes, its file and the log are as without one", async () => {
    const p = await makeProject(kit, DEID_GOV, false, NAME);
    const kept = await addSource(kit, p, { title: TITLE });
    const held = await addSource(kit, p, { title: "Withheld title", identifiable: true });
    const out = join(dirOf("a chosen folder"), FILE);
    const { told, onExportUnrecorded } = listener();
    await kit.reopen({ onExportUnrecorded });
    const failure = Object.assign(new Error("ENOSPC: no space left on device, write '/Users/ana/Fieldwork 2024/audit/000001.jsonl'"), { code: "ENOSPC" });
    const spy = onEntry(FINISHED, () => Promise.reject(failure));
    const r = await save(p, [kept.source.id, held.source.id], out);
    spy.mockRestore();
    expect(told).toHaveLength(1);
    expect(told[0]![0]).toBe("export.refman");
    expect(told[0]![1]).toBe(failure);
    expect(r.notes).toEqual([LEFT_OUT, "The references were exported, but the audit log shows only that the export was started."]);
    expect(r).toMatchObject({ exported: 1, excluded: [{ sourceId: held.source.id, reason: DEIDENTIFIED_NOTE }] });
    expect(await readFile(out, "utf8")).toBe(r.text);
    expect(await actions(p)).toEqual([STARTED]);
    await unchangedByReopening(p);
  });

  it("is told with the store's own failure too (the seam), by a repository opened as the app opens one", async () => {
    const { p, ids } = await projectWith();
    const out = join(dirOf("the library's Exports"), FILE);
    const { told, onExportUnrecorded } = listener();
    kit.repo = await openRepo(kit.lib, kit.ring, { clock: () => kit.clock.now, tz: "UTC", actor: "tester", onExportUnrecorded });
    const spy = onPublish(out, async (write) => {
      await write();
      seams.failAuditAppendFor = p.id;
    });
    const r = await save(p, ids, out);
    seams.failAuditAppendFor = undefined;
    spy.mockRestore();
    expect(r.notes).toEqual([REFMAN_UNFINISHED_NOTE]);
    expect(told.map(([action]) => action)).toEqual(["export.refman"]);
    expect(told[0]![1]).toBeInstanceOf(Error);
    expect((told[0]![1] as Error).message).toBe("simulated audit append failure");
  });

  it.each([
    { how: "throws", listen: (): void => { throw new Error("the listener broke"); } },
    { how: "is an async function that rejects (its promise is not handed on, and does not end the process)", listen: (async () => { throw new Error("the listener rejected"); }) as unknown as () => void },
    // FR-990 review: the write turn does not wait for what a listener returns. Awaited, this case would never end.
    { how: "returns a promise that never settles (the write turn does not wait for it)", listen: (() => new Promise(() => {})) as unknown as () => void },
    // A promise of another realm is no `Promise` of this one, and its rejection ends the process as well.
    { how: "returns another realm's promise that rejects (it does not end the process either)", listen: (() => runInNewContext("Promise.reject(new Error('rejected elsewhere'))")) as unknown as () => void },
  ])("a listener that $how changes nothing: the same successful export, the same notes, the started entry alone", async ({ listen }) => {
    const { p, ids } = await projectWith();
    const out = join(dirOf("a chosen folder"), FILE);
    // Counted by hand: a spy would take the rejection of what the listener returns for itself.
    let calls = 0;
    await kit.reopen({
      onExportUnrecorded: () => {
        calls++;
        return listen();
      },
    });
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const spy = onEntry(FINISHED, () => Promise.reject(new Error("no entry")));
      const r = await save(p, ids, out);
      spy.mockRestore();
      await new Promise((resolve) => setImmediate(resolve));
      expect(calls).toBe(1);
      expect(r.notes).toEqual([REFMAN_UNFINISHED_NOTE]);
      expect(r.exported).toBe(1);
      expect(await readFile(out, "utf8")).toBe(r.text);
      expect(await actions(p)).toEqual([STARTED]);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
    // The repository is whole: the next export has both entries.
    expect((await save(p, ids, out)).notes).toEqual([]);
    expect(await actions(p)).toEqual([STARTED, STARTED, FINISHED]);
  });

  it("publishRecorded itself still answers with what was published, finished false and the very error", async () => {
    const { p } = await projectWith();
    const { told, onExportUnrecorded } = listener();
    await kit.reopen({ onExportUnrecorded });
    const failure = Object.assign(new Error("The disk said no"), { code: "EIO" });
    const spy = onEntry(FINISHED, () => Promise.reject(failure));
    const answer = await publishRecorded(kit.repo, p.id, "export.refman", { exported: 1 }, async (_clock, _tz, started) => {
      await started();
      return "put";
    });
    spy.mockRestore();
    expect(answer).toEqual({ result: "put", finished: false, error: failure });
    expect((answer as { error: unknown }).error).toBe(failure);
    expect(told).toEqual([["export.refman", failure]]);
    expect(await actions(p)).toEqual([STARTED]);
  });

  it("is not told of a whole export, of a failed started entry, of a failed writing, of the program's death at the finished entry, or of the text handed out without a file", async () => {
    const { p, ids } = await projectWith();
    const out = join(dirOf("a chosen folder"), FILE);
    const { told, onExportUnrecorded } = listener();
    await kit.reopen({ onExportUnrecorded });

    expect((await save(p, ids, out)).notes).toEqual([]);
    expect(await actions(p)).toEqual([STARTED, FINISHED]);

    seams.failAuditAppendFor = p.id;
    await expect(save(p, ids, out)).rejects.toThrow("simulated audit append failure");
    await expect(exportRefman(kit.repo, p.id, ids, "bibtex")).rejects.toThrow("simulated audit append failure");
    seams.failAuditAppendFor = undefined;

    const failure = Object.assign(new Error("The disk said no"), { code: "EIO" });
    const publish = onPublish(out, () => Promise.reject(failure));
    await expect(save(p, ids, out)).rejects.toBe(failure);
    publish.mockRestore();

    const entry = onEntry(FINISHED, () => Promise.reject(new SimulatedCrash("died before the finished entry")));
    await expect(save(p, ids, out)).rejects.toBeInstanceOf(SimulatedCrash);
    entry.mockRestore();

    expect(told).toEqual([]);
  });
});

describe.each(FOLDERS)("FR-966: a failure of a reference export in $folder", ({ folder }) => {
  it.each([{ existing: false }, { existing: true }])("of the started entry stops the export: no entry, nothing written, an earlier file as it was (there: $existing); a retry works", async ({ existing }) => {
    const { p, ids } = await projectWith();
    const out = join(dirOf(folder), FILE);
    if (existing) await writeFile(out, "an earlier file");
    const publish = onPublish(out, (write) => write());
    seams.failAuditAppendFor = p.id;
    await expect(save(p, ids, out)).rejects.toThrow("simulated audit append failure");
    seams.failAuditAppendFor = undefined;
    expect(publish.mock.calls.filter(([path]) => dirname(path) === dirOf(folder))).toEqual([]);
    expect(await filesIn(dirOf(folder))).toEqual(existing ? [FILE] : []);
    if (existing) expect(await readFile(out, "utf8")).toBe("an earlier file");
    expect(await actions(p)).toEqual([]);
    const r = await save(p, ids, out);
    expect(await readFile(out, "utf8")).toBe(r.text);
    expect(await actions(p)).toEqual([STARTED, FINISHED]);
    await unchangedByReopening(p);
  });

  it.each([{ appeared: false }, { appeared: true }])("of the writing shows its own error and keeps the started entry (the file appeared: $appeared); a retry has its own entries", async ({ appeared }) => {
    const { p, ids } = await projectWith();
    const out = join(dirOf(folder), FILE);
    const failure = Object.assign(new Error("The disk said no"), { code: "EIO" });
    const spy = onPublish(out, async (write) => {
      if (appeared) await write(); // a network drive can report failure for a rename that worked
      throw failure;
    });
    await expect(save(p, ids, out)).rejects.toBe(failure);
    expect(await filesIn(dirOf(folder))).toEqual(appeared ? [FILE] : []);
    expect(await actions(p)).toEqual([STARTED]);
    spy.mockRestore();
    await save(p, ids, out);
    const all = await entries(p);
    expect(all.map((e) => e.action)).toEqual([STARTED, STARTED, FINISHED]);
    expect(idOf(all[1])).toBe(idOf(all[2]));
    expect(idOf(all[0])).not.toBe(idOf(all[1]));
    await unchangedByReopening(p);
  });

  it("of the finished entry leaves a successful export that says so last in its notes and never in the file; a retry has both entries and no such note", async () => {
    const p = await makeProject(kit, DEID_GOV, false, NAME);
    const kept = await addSource(kit, p, { title: TITLE });
    const held = await addSource(kit, p, { title: "Withheld title", identifiable: true });
    const out = join(dirOf(folder), FILE);
    const run = () => save(p, [kept.source.id, held.source.id], out);
    const spy = onPublish(out, async (write) => {
      await write();
      seams.failAuditAppendFor = p.id;
    });
    const r = await run();
    seams.failAuditAppendFor = undefined;
    spy.mockRestore();
    expect(REFMAN_UNFINISHED_NOTE).toBe("The references were exported, but the audit log shows only that the export was started.");
    expect(r.notes).toEqual([LEFT_OUT, REFMAN_UNFINISHED_NOTE]);
    expect(r).toMatchObject({ exported: 1, excluded: [{ sourceId: held.source.id, reason: DEIDENTIFIED_NOTE }] });
    expect(await filesIn(dirOf(folder))).toEqual([FILE]);
    const text = await readFile(out, "utf8");
    expect(text).toBe(r.text);
    expect(text).toContain(TITLE);
    expect(text).not.toContain("audit log");
    expect(await actions(p)).toEqual([STARTED]);
    await unchangedByReopening(p);

    const again = await run();
    expect(again).toEqual({ ...r, notes: [LEFT_OUT] });
    expect(await readFile(out, "utf8")).toBe(text);
    expect(await actions(p)).toEqual([STARTED, STARTED, FINISHED]);
  });

  // A sentence put second is still last when the export has one note of its own, one put third when it has two, and so on.
  // So here it has as many as it can: two sources share a citation key, one names a participant in its title (its key is
  // not exported either), one is identifiable, and one involves a participant and has an author without a code.
  it("of the finished entry is said after every note of the export's own, here five, the most it can have; a retry has those five and no other", async () => {
    const p = await makeProject(kit, DEID_GOV, true, NAME);
    const person = await kit.repo.createParticipant(p.id, { details: { fullName: "Amina Sefu" } });
    const ids: string[] = [];
    for (const source of [
      { title: TITLE, citationKey: "lamu1890" },
      { title: "Second title", citationKey: "lamu1890" },
      { title: "Letters of Amina Sefu" },
      { title: "Withheld title", identifiable: true },
      { title: "Linked title" },
    ]) {
      ids.push((await addSource(kit, p, source)).source.id);
    }
    await kit.repo.linkSourceToFieldwork(p.id, ids[4]!, { participantIds: [person.id] });
    const out = join(dirOf(folder), FILE);
    const spy = onPublish(out, async (write) => {
      await write();
      seams.failAuditAppendFor = p.id;
    });
    const r = await save(p, ids, out);
    seams.failAuditAppendFor = undefined;
    spy.mockRestore();
    expect(r.notes).toEqual([...FIVE_OWN, REFMAN_UNFINISHED_NOTE]);
    expect(r.exported).toBe(3);
    expect(r.excluded).toEqual([
      { sourceId: ids[3], reason: DEIDENTIFIED_NOTE },
      { sourceId: ids[4], reason: PARTICIPANT_CODE_MISSING_NOTE },
    ]);
    const text = await readFile(out, "utf8");
    expect(text).toBe(r.text);
    expect(text).toContain("Second title");
    expect(text).not.toContain("audit log");
    expect(await actions(p)).toEqual([STARTED]);

    const again = await save(p, ids, out);
    expect(again).toEqual({ ...r, notes: FIVE_OWN });
    expect(await readFile(out, "utf8")).toBe(text);
    expect(await actions(p)).toEqual([STARTED, STARTED, FINISHED]);
  });

  // The file is whole by the time the finished entry is tried, so no kind of failure there is the export's error. The
  // append looks at no state of the library: the three refusals are thrown by hand, as code changed later might.
  it.each<{ failure: string; error: (out: string, p: Project) => Error }>([
    { failure: "an input/output error naming the place", error: (out) => Object.assign(new Error(`the log said no: ${out}`), { code: "EIO", path: out }) },
    { failure: "a full disk", error: () => Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC", errno: -28, syscall: "write" }) },
    { failure: "the refusal of a closed library", error: () => new LibraryClosedError() },
    { failure: "the refusal of a read-only library", error: () => new ReadOnlyLibraryError("offline") },
    { failure: "the refusal of a locked project", error: (_out, p) => new ProjectLockedError(p.id) },
  ])("of the finished entry, whatever it was ($failure), is told in the one sentence alone: nothing of the error or of the place reaches the notes", async ({ error }) => {
    const { p, ids } = await projectWith();
    const out = join(dirOf(folder), FILE);
    const spy = onEntry(FINISHED, async () => {
      throw error(out, p);
    });
    const r = await save(p, ids, out);
    spy.mockRestore();
    expect(r.notes).toEqual(["The references were exported, but the audit log shows only that the export was started."]);
    expect(await readFile(out, "utf8")).toBe(r.text);
    expect(await actions(p)).toEqual([STARTED]);
  });
});

describe.each(FOLDERS)("FR-966: the program dies during a reference export in $folder", ({ folder }) => {
  it("while writing the started entry: an earlier file as it was, and the cut-off line is trimmed as ever", async () => {
    const { p, ids } = await projectWith();
    const out = join(dirOf(folder), FILE);
    await writeFile(out, "an earlier file");
    seams.crashAt = "torn-audit";
    await expect(save(p, ids, out)).rejects.toBeInstanceOf(SimulatedCrash);
    expect(await readFile(out, "utf8")).toBe("an earlier file");
    await kit.reopen();
    expect(await actions(p)).toEqual([]);
    expect(await kit.repo.verifyAudit(p.id)).toMatchObject({ ok: true });
  });

  it("after the started entry, before the file has its name: started only", async () => {
    const { p, ids } = await projectWith();
    const out = join(dirOf(folder), FILE);
    await writeFile(out, "an earlier file");
    const spy = onPublish(out, async () => {
      await writeFile(atomic.tempPathFor(out), "half");
      throw new SimulatedCrash("died before the rename");
    });
    await expect(save(p, ids, out)).rejects.toBeInstanceOf(SimulatedCrash);
    spy.mockRestore();
    expect(await readFile(out, "utf8")).toBe("an earlier file");
    expect(await actions(p)).toEqual([STARTED]);
    await unchangedByReopening(p);
  });

  it.each(["before", "while"])("after the file, %s writing the finished entry: the file and started only", async (when) => {
    const { p, ids } = await projectWith();
    const out = join(dirOf(folder), FILE);
    if (when === "before") {
      onEntry(FINISHED, async () => {
        throw new SimulatedCrash("died before the finished entry");
      });
    } else {
      onPublish(out, async (write) => {
        await write();
        seams.crashAt = "torn-audit";
      });
    }
    await expect(save(p, ids, out)).rejects.toBeInstanceOf(SimulatedCrash);
    vi.restoreAllMocks();
    expect(await readFile(out, "utf8")).toContain(TITLE);
    await kit.reopen();
    expect(await actions(p)).toEqual([STARTED]);
    await unchangedByReopening(p);
  });
});

describe("FR-966: the destination is checked again before and after the started entry", () => {
  const CHANGES = [
    { change: "a link", message: EXPORT_FILE_IS_LINK },
    { change: "a folder", message: EXPORT_FILE_IS_FOLDER },
    { change: "a place in the library", message: IN_LIBRARY_TEXT.exportFile },
  ];
  it.each(CHANGES.flatMap((c) => [{ ...c, when: "before" }, { ...c, when: "after" }]))("one that became $change $when it is refused; what is there is untouched", async ({ change, message, when }) => {
    const { p, ids } = await projectWith();
    const dir = dirOf("a chosen folder");
    const rules = join(kit.lib.root, p.folder, "governance.yaml");
    const out = join(dir, change === "a place in the library" ? "governance.yaml" : FILE);
    const target = change === "a link" ? join(kit.tmp, "target.ris") : rules;
    if (change === "a link") await writeFile(target, "keep me");
    const before = await readFile(target);
    const become = async () => {
      if (change === "a link") await symlink(target, out);
      else if (change === "a folder") await mkdir(out);
      else {
        await rm(dir, { recursive: true });
        await symlink(dirname(rules), dir, "junction");
      }
    };
    if (when === "before") onTurn(become, true);
    else {
      onEntry(STARTED, async (append) => {
        await append();
        await become();
      });
    }
    const publish = onPublish(out, (write) => write());
    await expect(save(p, ids, out)).rejects.toMatchObject({ message });
    expect(publish.mock.calls.filter(([path]) => path === out)).toEqual([]);
    expect(await readFile(target)).toEqual(before);
    if (change === "a folder") expect(await filesIn(out)).toEqual([]);
    expect(await actions(p)).toEqual(when === "before" ? [] : [STARTED]);
  });
});

describe("FR-966: the states of the library during a reference export", () => {
  it("a project locked after its text was made still gets the file and both entries", async () => {
    const { p, ids } = await projectWith(true);
    const out = join(dirOf("a chosen folder"), FILE);
    let lock: Promise<void> | undefined;
    onTurn(() => {
      lock = kit.repo.lockProject(p.id);
    });
    const r = await save(p, ids, out);
    await lock;
    expect(lock).toBeDefined();
    expect(kit.repo.isUnlocked(p.id)).toBe(false);
    expect(await readFile(out, "utf8")).toBe(r.text);
    expect(await actions(p)).toEqual([STARTED, FINISHED]);
  });

  it.each([{ selection: "a source" }, { selection: "nothing" }])("a library that becomes read-only before the export's turn is refused with no entry and no file (exporting $selection)", async ({ selection }) => {
    const { p, ids } = await projectWith();
    const out = join(dirOf("a chosen folder"), FILE);
    let offline: Promise<void> | undefined;
    onTurn(() => {
      offline = markOffline(kit.lib);
    });
    await expect(save(p, selection === "nothing" ? [] : ids, out)).rejects.toBeInstanceOf(ReadOnlyLibraryError);
    expect(offline).toBeDefined();
    await offline;
    expect(existsSync(out)).toBe(false);
    expect(await actions(p)).toEqual([]);
  });

  it("an export of nothing from a library already read-only writes no file", async () => {
    const { p } = await projectWith();
    const out = join(dirOf("a chosen folder"), FILE);
    await markOffline(kit.lib);
    await expect(save(p, [], out)).rejects.toBeInstanceOf(ReadOnlyLibraryError);
    expect(existsSync(out)).toBe(false);
    expect(await actions(p)).toEqual([]);
  });

  it("a close before the export's turn leaves no entry and no file", async () => {
    const { p, ids } = await projectWith();
    const out = join(dirOf("a chosen folder"), FILE);
    let close: Promise<void> | undefined;
    // Asked just before the export asks for its turn: the export finds the library closed.
    const core = kit.repo["core"];
    const serial = core.serial.bind(core);
    vi.spyOn(core, "serial").mockImplementation((run) => {
      if (/publishRecorded/u.test(new Error().stack ?? "")) close = kit.lib.close();
      return serial(run);
    });
    await expect(save(p, ids, out)).rejects.toBeInstanceOf(LibraryClosedError);
    expect(close).toBeDefined();
    await close;
    expect(existsSync(out)).toBe(false);
    expect(await actions(p)).toEqual([]);
  });

  it.each(["started", "publication", "finished"])("a close at the %s waits for the export, which ends with its file and both entries", async (step) => {
    const { p, ids } = await projectWith();
    const out = join(dirOf("a chosen folder"), FILE);
    const entered = gate();
    const resume = gate();
    const hold = async (go: () => Promise<void>) => {
      entered.release();
      await resume.promise;
      await go();
    };
    if (step === "publication") onPublish(out, hold);
    else onEntry(step === "started" ? STARTED : FINISHED, hold);
    const work = save(p, ids, out);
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
    expect(await readFile(out, "utf8")).toBe(r.text);
    expect(await filesIn(dirname(out))).toEqual([basename(out)]);
    expect(await actions(p)).toEqual([STARTED, FINISHED]);
  });
});
