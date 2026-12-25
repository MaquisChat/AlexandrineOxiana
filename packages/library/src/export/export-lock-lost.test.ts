/**
 * FR-979. An export asks again whether its library may still be changed, just before each of its two audit entries: its
 * write turn may have waited since the turn's own check (another library's save into the same folder, a slow
 * destination). A library that lost its lock or went offline meanwhile gets no "started" entry and no file: the export is
 * refused as read-only. So is one whose library is lost after its "started" entry, up to the write itself (the owner's
 * answer A5): that entry stays, and no file is written. One that goes read-only after the file was written keeps the file, with "started" alone and the
 * approved sentence. A close is no reason: an export in its turn still ends with its file and both entries (R247 d).
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "@ao/core";
import { shutdownExtractors } from "../extract/index.js";
import * as atomic from "../fs/atomic.js";
import * as folders from "../fs/inside-library.js";
import { markOffline, whileOpen } from "../library.js";
import { ReadOnlyLibraryError } from "../repo/errors.js";
import { exportBibliography } from "./bibliography.js";
import { ExportFailedError, exportProjectOpenFormats } from "./project-export.js";
import { writeRefmanExport } from "./refman-export.js";
import { OPEN_GOV, addSource, auditEvents, makeKit, makeProject, scratchFile, walk, type Kit } from "./test-kit.js";

const NAME = "Zanzibar Orchard";
const TITLE = "Harbour ledgers of Lamu";
const FILE = "Quiet Lagoon.ris";
/** The approved sentences of an export whose "finished" entry is missing (R1154, R1163), word for word. */
const BIBLIOGRAPHY_SENTENCE = "The bibliography was saved, but the audit log shows only that the save was started.";
const REFMAN_SENTENCE = "The references were exported, but the audit log shows only that the export was started.";
const PROJECT_SENTENCE = "The project was exported, but the audit log shows only that the export was started.";
const publishFile = atomic.writeFileAtomic;
const renameFolder = atomic.renameWithRetry;

/** The heartbeat's callbacks, as the library hands them to its timer: the last one is the open library's. */
const beats: Array<() => unknown> = [];
let kit: Kit;
beforeEach(async () => {
  beats.length = 0;
  kit = await makeKit("ao-lock-lost-", {
    setInterval: (fn) => {
      beats.push(fn);
      return {};
    },
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await kit.close();
});
afterAll(async () => {
  await shutdownExtractors();
});

const entriesOf = async (k: Kit, p: Project) => (await auditEvents(k, p)).filter((e) => e.action.startsWith("export."));
const actions = async (p: Project, k = kit) => (await entriesOf(k, p)).map((e) => e.action);
const filesIn = async (dir: string) => (existsSync(dir) ? (await readdir(dir)).sort() : []);
const save = (p: Project, dest?: string, k = kit) => exportBibliography(k.repo, p.id, { sourceIds: [] }, "apa", "text", dest);

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/** Runs `step` around the writing of each exported file in `dir` (the engine's other files are written as ever). */
function onPublish(dir: string, step: (write: () => Promise<void>) => Promise<void>) {
  return vi.spyOn(atomic, "writeFileAtomic").mockImplementation((path, data, opts) => {
    const write = () => publishFile(path, data, opts);
    return dirname(path) === dir ? step(write) : write();
  });
}

/** Another computer holds the lock now, and this library's next heartbeat finds that out (as in library.test.ts). */
async function loseLock() {
  const at = kit.clock.now.toISOString();
  await writeFile(join(kit.lib.root, ".lock"), JSON.stringify({ deviceId: "dev-B", hostname: "host-B", pid: 4242, openedAt: at, heartbeatAt: at }));
  await beats.at(-1)!();
}

/** Runs `step` once, inside the export's own turn, when its "started" entry is in the log and nothing else has happened. */
function afterStarted(step: () => Promise<unknown>) {
  const core = kit.repo["core"];
  const append = core.auditNow.bind(core);
  vi.spyOn(core, "auditNow").mockImplementation(async (st, event) => {
    await append(st, event);
    if (event.action.endsWith("-started")) await step();
  });
}

/**
 * Runs `step` once, inside the export's own turn, at the `nth` look at its destination after its "started" entry, once
 * that look has answered. Gives back how many such looks there were.
 */
function atLookAfterStarted(nth: number, step: () => Promise<unknown>): () => number {
  let started = false;
  let looks = 0;
  afterStarted(async () => {
    started = true;
  });
  const real = folders.exportDestinationInsideLibrary;
  vi.spyOn(folders, "exportDestinationInsideLibrary").mockImplementation(async (...args) => {
    const inside = await real(...args);
    if (started && ++looks === nth) await step();
    return inside;
  });
  return () => looks;
}

/** The library's folder is really gone from its place, and the program knows it. `folderBack` undoes the first half. */
async function folderGone() {
  await rename(kit.lib.root, `${kit.lib.root}-gone`);
  await markOffline(kit.lib);
}
async function folderBack() {
  await rm(kit.lib.root, { recursive: true, force: true }); // whatever was made in its place meanwhile
  await rename(`${kit.lib.root}-gone`, kit.lib.root);
}

/** The two ways an open library stops being changeable from this program, with the reason its refusal then gives. */
const CAUSES = [
  { cause: "another computer took its lock", reason: "locked-by-other-device", strike: loseLock },
  { cause: "its folder went away", reason: "offline", strike: () => markOffline(kit.lib) },
];

/**
 * Holds the export once at a look at its destination that it makes INSIDE its own write turn: after the turn's check of
 * the library, before the "started" entry. A look made outside the turn passes. If the export never looks there in its
 * turn, the test fails as "ended before it was held": it cannot pass by mistake.
 */
function stallInTurn(look: "folderId" | "exportDestinationInsideLibrary") {
  const core = kit.repo["core"];
  const held = gate();
  const resume = gate();
  let once = false;
  const hold = async () => {
    if (once || !core.holdsTurn()) return;
    once = true;
    held.release();
    await resume.promise;
  };
  if (look === "folderId") {
    const real = folders.folderId;
    vi.spyOn(folders, "folderId").mockImplementation(async (...args) => {
      await hold();
      return real(...args);
    });
  } else {
    const real = folders.exportDestinationInsideLibrary;
    vi.spyOn(folders, "exportDestinationInsideLibrary").mockImplementation(async (...args) => {
      await hold();
      return real(...args);
    });
  }
  return {
    /** Resolves once `work` is held in its turn. */
    reached: (work: Promise<unknown>) =>
      Promise.race([
        held.promise,
        work.then(() => {
          throw new Error("The export ended before it was held in its turn");
        }),
      ]),
    resume: resume.release,
  };
}

/** `kit`'s project `p` and another library's project `q`, with that library's save held in the folder both save into. */
async function behindAnotherSave() {
  const other = await makeKit("ao-lock-lost-other-");
  const written = gate();
  const resume = gate();
  const p = await makeProject(kit, OPEN_GOV, false, NAME);
  const q = await makeProject(other, OPEN_GOV, false, NAME);
  const dir = join(kit.tmp, "shared");
  await mkdir(dir);
  onPublish(dir, async (write) => {
    await write();
    written.release();
    await resume.promise;
  });
  const first = save(q, dir, other);
  await written.promise;
  /** Starts a save of `p` and returns it once it waits in the folder's queue: it has read which folder it is to write to. */
  const queue = async <T>(start: () => Promise<T>): Promise<{ second: Promise<T | Error> }> => {
    const real = vi.spyOn(folders, "realOrNearest");
    const id = vi.spyOn(folders, "folderId");
    const second = start().catch((err: Error) => err);
    // No short limit: a busy machine may take its time to reach the folder.
    await vi.waitFor(
      () => {
        expect(real).toHaveBeenCalledWith(dir);
        expect(id).toHaveBeenCalledWith(dir);
      },
      { timeout: 20_000 },
    );
    await Promise.all([...real.mock.results, ...id.mock.results].map((r) => r.value));
    await new Promise((r) => setImmediate(r));
    return { second };
  };
  return { other, p, q, dir, first, queue, resume: resume.release };
}

const FOLDERS = [{ folder: "the library's Exports" }, { folder: "a chosen folder" }];
const destOf = (folder: string) => (folder === "a chosen folder" ? join(kit.tmp, "Chosen Place") : undefined);
const dirOf = (folder: string) => destOf(folder) ?? join(kit.lib.root, "Exports");

describe("FR-979: a bibliography whose library can no longer be changed", () => {
  it.each(CAUSES)("is refused when $cause while it waited for another library's save: no entry, no file, and the folder is free again", async ({ reason, strike }) => {
    const { other, p, q, dir, first, queue, resume } = await behindAnotherSave();
    try {
      const { second } = await queue(() => save(p, dir));
      const before = await auditEvents(kit, p);
      await strike();
      expect(kit.lib.mode).toBe("read-only");
      expect(kit.lib.readOnlyReason).toBe(reason);
      resume();

      const saved = await first;
      const refused = await second;
      expect.soft(refused).toBeInstanceOf(ReadOnlyLibraryError);
      expect.soft(refused).toMatchObject({ reason });
      expect.soft(await auditEvents(kit, p)).toEqual(before);
      expect.soft(await filesIn(dir)).toEqual([basename(saved.path!)]);
      expect(await actions(q, other)).toEqual(["export.bibliography-started", "export.bibliography"]);

      // The folder's queue is free again: a later save into it is not held up by the refused one.
      const later = await save(q, dir, other);
      expect.soft(await filesIn(dir)).toEqual([basename(saved.path!), basename(later.path!)].sort());
    } finally {
      resume();
      await other.close();
    }
  });

  it.each(FOLDERS)("is refused when its library goes read-only while its own destination stalls, in $folder: no entry, no file", async ({ folder }) => {
    const p = await makeProject(kit, OPEN_GOV, false, NAME);
    const stall = stallInTurn("folderId");
    const work = save(p, destOf(folder)).catch((err: Error) => err);
    await stall.reached(work);
    await markOffline(kit.lib);
    stall.resume();
    const refused = await work;
    expect.soft(refused).toBeInstanceOf(ReadOnlyLibraryError);
    expect.soft(refused).toMatchObject({ reason: "offline" });
    expect.soft(await actions(p)).toEqual([]);
    expect(await filesIn(dirOf(folder))).toEqual([]);
  });

  it.each(CAUSES.flatMap((c) => FOLDERS.map((f) => ({ ...c, ...f }))))("is refused when $cause just after its started entry, in $folder: that entry alone, no file", async ({ reason, strike, folder }) => {
    const p = await makeProject(kit, OPEN_GOV, false, NAME);
    afterStarted(strike);
    const refused = await save(p, destOf(folder)).catch((err: Error) => err);
    expect(kit.lib.readOnlyReason).toBe(reason);
    expect.soft(refused).toBeInstanceOf(ReadOnlyLibraryError);
    expect.soft(refused).toMatchObject({ reason });
    expect.soft(await actions(p)).toEqual(["export.bibliography-started"]);
    expect(await filesIn(dirOf(folder))).toEqual([]);
  });

  it.each(CAUSES.flatMap((c) => FOLDERS.flatMap((f) => [1, 2].map((nth) => ({ ...c, ...f, nth })))))("is refused when $cause at look $nth at its folder after the started entry, in $folder: that entry alone, no file", async ({ reason, strike, folder, nth }) => {
    const p = await makeProject(kit, OPEN_GOV, false, NAME);
    const looks = atLookAfterStarted(nth, strike);
    const refused = await save(p, destOf(folder)).catch((err: Error) => err);
    expect(kit.lib.readOnlyReason).toBe(reason);
    expect(looks()).toBe(2); // the second look is the last thing before the write
    expect.soft(refused).toBeInstanceOf(ReadOnlyLibraryError);
    expect.soft(refused).toMatchObject({ reason });
    expect.soft(await actions(p)).toEqual(["export.bibliography-started"]);
    expect(await filesIn(dirOf(folder))).toEqual([]);
  });

  it("is refused when its library goes read-only before the second try under a shorter name: the started entry alone, no file", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Zanzibar Orchard ".repeat(12).trim());
    const dir = join(kit.tmp, "Chosen Place");
    let tries = 0;
    onPublish(dir, async (write) => {
      tries++;
      await write().catch(async (err: Error) => {
        await markOffline(kit.lib);
        throw err;
      });
    });
    const refused = await save(p, dir).catch((err: Error) => err);
    expect(tries).toBe(1); // the first name was too long for the disk, and the second was never tried
    expect(kit.lib.readOnlyReason).toBe("offline");
    expect.soft(refused).toBeInstanceOf(ReadOnlyLibraryError);
    expect.soft(await actions(p)).toEqual(["export.bibliography-started"]);
    expect(await filesIn(dir)).toEqual([]);
  });

  it.each([
    { when: "at the first look at its folder", nth: 1, entries: [] },
    { when: "at the last look before its started entry", nth: 2, entries: [] },
    { when: "at look 1 after its started entry", nth: 3, entries: ["export.bibliography-started"] },
    { when: "at look 2 after its started entry", nth: 4, entries: ["export.bibliography-started"] },
  ])("saved to the library's Exports, is refused as read-only when that library's folder is really gone $when: no file, nothing made in its place", async ({ nth, entries }) => {
    const p = await makeProject(kit, OPEN_GOV, false, NAME);
    const core = kit.repo["core"];
    const real = folders.exportDestinationInsideLibrary;
    let looks = 0;
    vi.spyOn(folders, "exportDestinationInsideLibrary").mockImplementation(async (...args) => {
      const inside = await real(...args);
      if (core.holdsTurn() && ++looks === nth) await folderGone();
      return inside;
    });
    const refused = await save(p).catch((err: Error) => err);
    const madeInItsPlace = existsSync(kit.lib.root);
    await folderBack();
    expect.soft(looks).toBe(nth); // it stops there
    expect.soft(refused).toBeInstanceOf(ReadOnlyLibraryError);
    expect.soft(refused).toMatchObject({ reason: "offline" });
    expect.soft(madeInItsPlace).toBe(false);
    expect.soft(await actions(p)).toEqual(entries);
    expect(await filesIn(dirOf("the library's Exports"))).toEqual([]);
  });

  it("saved to the library's Exports, is refused as read-only when that library's folder is really gone before the second try under a shorter name", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Zanzibar Orchard ".repeat(12).trim());
    let tries = 0;
    onPublish(dirOf("the library's Exports"), async (write) => {
      tries++;
      await write().catch(async (err: Error) => {
        await folderGone();
        throw err;
      });
    });
    const refused = await save(p).catch((err: Error) => err);
    await folderBack();
    expect(tries).toBe(1);
    expect.soft(refused).toBeInstanceOf(ReadOnlyLibraryError);
    expect.soft(refused).toMatchObject({ reason: "offline" });
    expect.soft(await actions(p)).toEqual(["export.bibliography-started"]);
    expect(await filesIn(dirOf("the library's Exports"))).toEqual([]);
  });

  it.each(FOLDERS)("stands when its library goes read-only after the file was published, in $folder: the file, the started entry alone and the one sentence", async ({ folder }) => {
    const p = await makeProject(kit, OPEN_GOV, false, NAME);
    onPublish(dirOf(folder), async (write) => {
      await write();
      await markOffline(kit.lib);
    });
    const r = await save(p, destOf(folder));
    expect.soft(r.notes).toEqual([BIBLIOGRAPHY_SENTENCE]);
    expect.soft(await actions(p)).toEqual(["export.bibliography-started"]);
    expect(await filesIn(dirOf(folder))).toEqual([basename(r.path!)]);
    expect(await readFile(r.path!, "utf8")).toBe(r.content);
    expect(r.content).not.toContain("audit log");
  });

  it("a stop and a close that begin while it waits for another library's save still end with its file and both entries", async () => {
    const { other, p, dir, first, queue, resume } = await behindAnotherSave();
    try {
      const stop = new AbortController();
      const { second } = await queue(() => whileOpen(kit.lib, stop.signal, () => save(p, dir)));
      stop.abort();
      let closed = false;
      const close = kit.lib.close().then(() => {
        closed = true;
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(closed).toBe(false);
      resume();

      const saved = await first;
      const r = await second;
      await close;
      if (r instanceof Error) throw r;
      expect(r.notes).toEqual([]);
      expect(await filesIn(dir)).toEqual([basename(saved.path!), basename(r.path!)].sort());
      expect(await readFile(r.path!, "utf8")).toBe(r.content);
      expect(await actions(p)).toEqual(["export.bibliography-started", "export.bibliography"]);
    } finally {
      resume();
      await other.close();
    }
  });
});

describe("FR-979: a reference file whose library can no longer be changed", () => {
  async function projectWith(): Promise<{ p: Project; ids: string[]; out: string }> {
    const p = await makeProject(kit, OPEN_GOV, false, NAME);
    const out = join(kit.tmp, "Chosen Place", FILE);
    await mkdir(dirname(out));
    return { p, ids: [(await addSource(kit, p, { title: TITLE })).source.id], out };
  }

  it.each([{ existing: false }, { existing: true }])("is refused when its library goes read-only while its destination stalls: no entry, nothing written, an earlier file as it was (there: $existing)", async ({ existing }) => {
    const { p, ids, out } = await projectWith();
    if (existing) await writeFile(out, "an earlier file");
    const stall = stallInTurn("exportDestinationInsideLibrary");
    const work = writeRefmanExport(kit.repo, p.id, ids, "ris", out).catch((err: Error) => err);
    await stall.reached(work);
    await markOffline(kit.lib);
    stall.resume();
    const refused = await work;
    expect.soft(refused).toBeInstanceOf(ReadOnlyLibraryError);
    expect.soft(refused).toMatchObject({ reason: "offline" });
    expect.soft(await actions(p)).toEqual([]);
    expect.soft(await filesIn(dirname(out))).toEqual(existing ? [FILE] : []);
    if (existing) expect(await readFile(out, "utf8")).toBe("an earlier file");
  });

  it.each(CAUSES.flatMap((c) => [false, true].map((existing) => ({ ...c, existing }))))("is refused when $cause just after its started entry: that entry alone, nothing written, an earlier file as it was (there: $existing)", async ({ reason, strike, existing }) => {
    const { p, ids, out } = await projectWith();
    if (existing) await writeFile(out, "an earlier file");
    afterStarted(strike);
    const refused = await writeRefmanExport(kit.repo, p.id, ids, "ris", out).catch((err: Error) => err);
    expect(kit.lib.readOnlyReason).toBe(reason);
    expect.soft(refused).toBeInstanceOf(ReadOnlyLibraryError);
    expect.soft(refused).toMatchObject({ reason });
    expect.soft(await actions(p)).toEqual(["export.refman-started"]);
    expect.soft(await filesIn(dirname(out))).toEqual(existing ? [FILE] : []);
    if (existing) expect(await readFile(out, "utf8")).toBe("an earlier file");
  });

  it.each(CAUSES.flatMap((c) => [false, true].map((existing) => ({ ...c, existing }))))("is refused when $cause at the last look at its destination: the started entry alone, nothing written, an earlier file as it was (there: $existing)", async ({ reason, strike, existing }) => {
    const { p, ids, out } = await projectWith();
    if (existing) await writeFile(out, "an earlier file");
    const looks = atLookAfterStarted(1, strike);
    const refused = await writeRefmanExport(kit.repo, p.id, ids, "ris", out).catch((err: Error) => err);
    expect(kit.lib.readOnlyReason).toBe(reason);
    expect(looks()).toBe(1);
    expect.soft(refused).toBeInstanceOf(ReadOnlyLibraryError);
    expect.soft(refused).toMatchObject({ reason });
    expect.soft(await actions(p)).toEqual(["export.refman-started"]);
    expect.soft(await filesIn(dirname(out))).toEqual(existing ? [FILE] : []);
    if (existing) expect(await readFile(out, "utf8")).toBe("an earlier file");
  });

  it("stands when its library goes read-only after the file was written: the file whole, the started entry alone and the one sentence", async () => {
    const { p, ids, out } = await projectWith();
    onPublish(dirname(out), async (write) => {
      await write();
      await markOffline(kit.lib);
    });
    const r = await writeRefmanExport(kit.repo, p.id, ids, "ris", out);
    expect.soft(r.notes).toEqual([REFMAN_SENTENCE]);
    expect.soft(await actions(p)).toEqual(["export.refman-started"]);
    expect(r.exported).toBe(1);
    const text = await readFile(out, "utf8");
    expect(text).toBe(r.text);
    expect(text).toContain(TITLE);
    expect(text).not.toContain("audit log");
  });
});

describe("FR-979: a whole project whose library can no longer be changed", () => {
  // Refused after the copies, when its reference files are to be made: that answer is older than FR-979 and stays as it is.
  it.each(CAUSES)("is not made when $cause just after its started entry: that entry alone, no folder and no leftover", async ({ reason, strike }) => {
    const p = await makeProject(kit, OPEN_GOV, false, NAME);
    const file = await scratchFile(kit, "Quiet Lagoon.pdf", "%PDF-1.7\nledger\n%%EOF\n");
    await addSource(kit, p, { title: TITLE, files: [{ path: file, role: "original", handling: "copy" }] });
    const dest = join(kit.tmp, "Chosen Place");
    afterStarted(strike);
    const refused = await exportProjectOpenFormats(kit.repo, p.id, dest).catch((err: Error) => err);
    expect(kit.lib.readOnlyReason).toBe(reason);
    expect.soft(refused).toBeInstanceOf(ExportFailedError);
    expect.soft(await actions(p)).toEqual(["export.project-started"]);
    expect(await filesIn(dest)).toEqual([]);
  });

  it("stands when its library goes read-only as the folder gets its name: the folder whole, the started entry alone and the one sentence", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, NAME);
    const file = await scratchFile(kit, "Quiet Lagoon.pdf", "%PDF-1.7\nledger\n%%EOF\n");
    await addSource(kit, p, { title: TITLE, files: [{ path: file, role: "original", handling: "copy" }] });
    const dest = join(kit.tmp, "Chosen Place");
    vi.spyOn(atomic, "renameWithRetry").mockImplementation(async (from, to, check) => {
      await renameFolder(from, to, check);
      if (from.endsWith(".partial")) await markOffline(kit.lib);
    });
    const r = await exportProjectOpenFormats(kit.repo, p.id, dest);
    expect.soft(r.notes).toEqual([PROJECT_SENTENCE]);
    expect.soft(await actions(p)).toEqual(["export.project-started"]);
    expect(await filesIn(dest)).toEqual([basename(r.path)]);
    expect(r.path).not.toMatch(/\.partial$/u);
    const inIt = await walk(r.path);
    expect(inIt).toContain("sources.bib");
    expect(inIt.some((n) => n.endsWith(".pdf"))).toBe(true);
  });
});
