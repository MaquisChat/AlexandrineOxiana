/**
 * R362 c (defect D27; R310 h): nothing inside the open library's own folder is attached or imported. The attach (the
 * service's attach route, drag and drop) and the folder import (dry run, start, resume; the service's routes and the
 * command line go through these) refuse, by real path, a file inside the library and a folder inside it or holding it,
 * before anything is read or written. A found file waiting in `find/held/` comes in only through "Use this file".
 */
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, stat as fsStat, symlink, unlink, writeFile } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import { newId, type Project } from "@ao/core";
import { IN_LIBRARY_TEXT } from "@ao/shared";
import { MockAgent } from "undici";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildPdf, buildZip } from "../../../../tests/fixtures/generate.mjs";
import { backupProject } from "../export/backup.js";
import { attachConsentDocument } from "../consent-docs.js";
import { addProtocolDocuments, listProtocolDocuments } from "../protocol-docs.js";
import { OPEN_GOV, addSource, auditEvents, makeKit, makeProject, scratchFile, type Kit } from "../export/test-kit.js";
import { appendFindEntries } from "../find/queue-store.js";
import type { FindEntry } from "../find/types.js";
import { IndexHandle } from "../index/db.js";
import { HttpClient } from "../lookup/index.js";
import { holdMismatchedFile, readReviewEntries, type HeldFileFacts } from "../repo/review.js";
import type { RepoCore } from "../repo/state.js";
import * as insideLib from "../fs/inside-library.js";
import { insideFolder } from "../fs/inside-library.js";
import { createAttach } from "./attach.js";
import { BatchRefusedError, createBulkImport, folderAdapter, zipAdapter, type BulkImport, type ImportSourceAdapter } from "./bulk/index.js";
import { bibtexAdapter, cslJsonAdapter, risAdapter } from "./refman.js";
import { zoteroLocalAdapter } from "./zotero-local.js";
import { zoteroRdfAdapter } from "./zotero-rdf.js";

/** R368 c: run right after the library check answers (a link swapped between the check and the read). */
const hooks = vi.hoisted(() => ({
  afterCheck: undefined as undefined | (() => Promise<void>),
  /** FR-629: a stand-in for the disk's device-and-inode answer, given to the import's own calls that pass none. */
  stat: undefined as undefined | ((p: string) => Promise<{ dev: bigint; ino: bigint }>),
}));
vi.mock("../fs/inside-library.js", async (importOriginal) => {
  const m = await importOriginal<typeof import("../fs/inside-library.js")>();
  const wrap =
    <A extends unknown[]>(f: (...a: A) => Promise<boolean>) =>
    async (...a: A) => {
      const r = await f(...a);
      const h = hooks.afterCheck;
      hooks.afterCheck = undefined;
      await h?.();
      return r;
    };
  const named = m as unknown as Record<string, unknown>;
  return {
    ...m,
    insideLibrary: wrap(m.insideLibrary),
    folderId: (dir: string, stat?: Parameters<typeof m.folderId>[1]) => m.folderId(dir, stat ?? hooks.stat),
    onFolderPath: (real: string, id: Parameters<typeof m.onFolderPath>[1], stat?: Parameters<typeof m.onFolderPath>[2]) => m.onFolderPath(real, id, stat ?? hooks.stat),
    ...(typeof named.realInsideLibrary === "function" ? { realInsideLibrary: wrap(named.realInsideLibrary as (...a: unknown[]) => Promise<boolean>) } : {}),
  };
});

const GOV = `${OPEN_GOV}processing:
  metadata_lookup: []
`;
const NOW = "2026-11-10T09:30:00.000Z";

let kit: Kit;
let agent: MockAgent;
let http: HttpClient;
let handle: IndexHandle;
let bulk: BulkImport;

beforeEach(async () => {
  kit = await makeKit("ao-in-library-");
  agent = new MockAgent();
  agent.disableNetConnect();
  http = new HttpClient({ libraryRoot: kit.lib.root, dispatcher: agent, sleep: async () => {}, maxRetries: 0 });
  handle = new IndexHandle(kit.lib.root);
  bulk = createBulkImport({ repo: kit.repo, http, index: handle });
});
afterEach(async () => {
  hooks.afterCheck = undefined;
  hooks.stat = undefined;
  handle.close();
  await agent.close();
  await kit.close();
});

const coreOf = () => (kit.repo as unknown as { core: RepoCore }).core;
const attach = () => createAttach({ repo: kit.repo, http });
const facts = (): HeldFileFacts => ({
  why: "other-doi",
  kind: "pdf",
  bytes: 1234,
  fileDoi: "10.5555/ao.d27.other",
  embeddedTitle: "A Different Paper Entirely",
  textStart: "A Different Paper Entirely. Abstract.",
  acquired: { method: "free_copy", via: "service", service: "arxiv", address: "https://arxiv.org/pdf/2101.00001", at: NOW, tool: { name: "find-and-acquire", version: "0.1.0" }, access: "public" },
});

interface World {
  p: Project;
  sourceId: string;
  /** The held file's absolute path (under the project's `find/held/`). */
  held: string;
  reviewId: string;
}

/** A project with a source whose found file waits in `find/held/` for the researcher's check. */
async function world(): Promise<World> {
  const p = await makeProject(kit, GOV);
  const sf = await addSource(kit, p, { title: "Rivers and Memory in Upland Villages" });
  const entry: FindEntry = { id: newId(), projectId: p.id, typed: "Okafor, Rivers", state: "fetching", createdAt: NOW, updatedAt: NOW, attempts: 0, sourceId: sf.source.id };
  await appendFindEntries(coreOf(), p.id, [entry], "add");
  const pdf = await scratchFile(kit, "found.pdf", await buildPdf({ title: "A Different Paper Entirely", lines: ["A Different Paper Entirely"] }));
  const r = await holdMismatchedFile(coreOf(), p.id, { entry: { ...entry, state: "needs-check", reason: { code: "file-other-doi" } }, sourceId: sf.source.id, fromPath: pdf, facts: facts() });
  return { p, sourceId: sf.source.id, held: join(kit.lib.root, kit.repo.getProject(p.id).folder, r.held), reviewId: r.reviewId };
}

/** Everything a refusal must leave as it was: the source, the held file, the review entry and the audit log. */
async function snapshot(w: World) {
  const sf = await kit.repo.getSource(w.p.id, w.sourceId);
  const pending = (await readReviewEntries(coreOf(), coreOf().state(w.p.id))).filter((e) => e.status === "pending").map((e) => e.id);
  return { source: JSON.stringify(sf.source), assets: JSON.stringify(sf.assets), held: (await readFile(w.held)).toString("base64"), pending, audit: (await auditEvents(kit, w.p)).length };
}

const outsidePdf = async (name = "mine.pdf") => scratchFile(kit, name, await buildPdf({ title: `Outside ${name}`, lines: [`Outside ${name}`] }));

describe("attach refuses a file inside the library's own folder (R362 c)", () => {
  it("a found file waiting in find/held/ dropped on its source: refused, nothing changed", async () => {
    const w = await world();
    const before = await snapshot(w);
    const out = await attach().attachFiles(w.p.id, [w.held], { toSourceId: w.sourceId });
    expect(out).toEqual([{ path: w.held, outcome: "failed", reason: IN_LIBRARY_TEXT.file }]);
    expect(await snapshot(w)).toEqual(before);
    expect(before.pending).toEqual([w.reviewId]);
  });

  it("dropped on the library (a new source): refused, no source made", async () => {
    const w = await world();
    const ids = kit.repo.listSourceIds(w.p.id);
    const out = await attach().attachFiles(w.p.id, [w.held]);
    expect(out).toEqual([{ path: w.held, outcome: "failed", reason: IN_LIBRARY_TEXT.file }]);
    expect(kit.repo.listSourceIds(w.p.id)).toEqual(ids);
  });

  it("a file of another source of the same library", async () => {
    const w = await world();
    const other = await addSource(kit, w.p, { title: "Another", files: [{ path: await outsidePdf("other.pdf"), role: "original", handling: "copy" }] });
    const stored = join(kit.lib.root, other.assets.find((a) => a.role === "original")!.path);
    const before = await snapshot(w);
    const out = await attach().attachFiles(w.p.id, [stored], { toSourceId: w.sourceId });
    expect(out).toEqual([{ path: stored, outcome: "failed", reason: IN_LIBRARY_TEXT.file }]);
    expect(await snapshot(w)).toEqual(before);
  });

  it("a symbolic link outside the library that points inside it", async () => {
    const w = await world();
    const link = join(kit.tmp, "elsewhere", "looks-mine.pdf");
    await mkdir(join(kit.tmp, "elsewhere"), { recursive: true });
    await symlink(w.held, link);
    const before = await snapshot(w);
    const out = await attach().attachFiles(w.p.id, [link], { toSourceId: w.sourceId });
    expect(out).toEqual([{ path: link, outcome: "failed", reason: IN_LIBRARY_TEXT.file }]);
    expect(await snapshot(w)).toEqual(before);
  });

  it("a symbolic link to a folder on the way (the folder outside, its target the library)", async () => {
    const w = await world();
    await symlink(kit.lib.root, join(kit.tmp, "lib-link"));
    const via = join(kit.tmp, "lib-link", relative(kit.lib.root, w.held));
    const out = await attach().attachFiles(w.p.id, [via], { toSourceId: w.sourceId });
    expect(out).toEqual([{ path: via, outcome: "failed", reason: IN_LIBRARY_TEXT.file }]);
  });

  it("a path into the library written with ..", async () => {
    const w = await world();
    await mkdir(join(kit.tmp, "in"), { recursive: true });
    const dotted = `${kit.tmp}/in/../Lib/${relative(kit.lib.root, w.held)}`;
    const out = await attach().attachFiles(w.p.id, [dotted], { toSourceId: w.sourceId });
    expect(out).toEqual([{ path: dotted, outcome: "failed", reason: IN_LIBRARY_TEXT.file }]);
  });

  it("a path inside the library that does not exist: refused by its nearest existing parent", async () => {
    const w = await world();
    const ghost = join(kit.lib.root, "Exports", "not-yet", "x.pdf");
    const out = await attach().attachFiles(w.p.id, [ghost], { toSourceId: w.sourceId });
    expect(out).toEqual([{ path: ghost, outcome: "failed", reason: IN_LIBRARY_TEXT.file }]);
  });

  it("several dropped files, one inside: that one refused and named, the others attached as before", async () => {
    const w = await world();
    const a = await outsidePdf("a.pdf");
    const out = await attach().attachFiles(w.p.id, [a, w.held], { toSourceId: w.sourceId });
    expect(out).toEqual([
      { path: a, outcome: "attached", sourceId: w.sourceId },
      { path: w.held, outcome: "failed", reason: IN_LIBRARY_TEXT.file },
    ]);
    expect((await kit.repo.getSource(w.p.id, w.sourceId)).assets.filter((x) => x.role === "original")).toHaveLength(1);
    expect((await readReviewEntries(coreOf(), coreOf().state(w.p.id))).filter((e) => e.status === "pending").map((e) => e.id)).toEqual([w.reviewId]);
  });

  it("an ordinary file outside the library still attaches; a file whose name only starts with the library's name too", async () => {
    const w = await world();
    const sibling = join(kit.tmp, "Lib-notes", "paper.pdf");
    await mkdir(join(kit.tmp, "Lib-notes"), { recursive: true });
    await copyFile(await outsidePdf("p.pdf"), sibling);
    const out = await attach().attachFiles(w.p.id, [sibling], { toSourceId: w.sourceId });
    expect(out).toEqual([{ path: sibling, outcome: "attached", sourceId: w.sourceId }]);
  });
});

describe("inside a folder, by name (the rule both checks use)", () => {
  it("a different letter case is inside on a case-insensitive system (macOS, Windows), not on Linux", () => {
    expect(insideFolder("/Users/a/Library Folder", "/users/a/library folder/Projects/x.pdf", "darwin")).toBe(true);
    expect(insideFolder("C:\\Users\\a\\Lib", "c:\\users\\a\\LIB\\x.pdf", "win32")).toBe(true);
    expect(insideFolder("/home/a/Lib", "/home/a/lib/x.pdf", "linux")).toBe(false);
    expect(insideFolder("/home/a/Lib", "/home/a/Lib/x.pdf", "linux")).toBe(true);
    expect(insideFolder("/home/a/Lib", "/home/a/Lib", "linux")).toBe(true);
    expect(insideFolder("/home/a/Lib", "/home/a/Lib-2/x.pdf", "linux")).toBe(false);
    expect(insideFolder("/home/a/Lib", "/home/a/Lib/..inner/x.pdf", "linux")).toBe(true);
  });
});

describe("the folder import refuses a folder inside the library or holding it (R362 c)", () => {
  const refused = async (p: Project, dir: string) => {
    const before = await readdir(join(kit.lib.root, kit.repo.getProject(p.id).folder));
    await expect(bulk.dryRun(p.id, folderAdapter(dir))).rejects.toThrow(new BatchRefusedError(IN_LIBRARY_TEXT.folder));
    await expect(bulk.startBatch(p.id, folderAdapter(dir))).rejects.toThrow(new BatchRefusedError(IN_LIBRARY_TEXT.folder));
    await expect(bulk.startBatch(p.id, folderAdapter(dir))).rejects.toMatchObject({ kind: "invalid", denied: false });
    expect(await bulk.listBatches(p.id)).toEqual([]);
    expect(await readdir(join(kit.lib.root, kit.repo.getProject(p.id).folder))).toEqual(before);
  };

  it("the library's own folder", async () => {
    const w = await world();
    await refused(w.p, kit.lib.root);
  });

  it("a project's folder, and its find/held/ folder", async () => {
    const w = await world();
    await refused(w.p, join(kit.lib.root, kit.repo.getProject(w.p.id).folder));
    await refused(w.p, join(kit.lib.root, kit.repo.getProject(w.p.id).folder, "find", "held"));
  });

  it("a folder that holds the library", async () => {
    const w = await world();
    await refused(w.p, kit.tmp);
  });

  it("a link outside the library to the library's folder", async () => {
    const w = await world();
    await symlink(kit.lib.root, join(kit.tmp, "lib-link"));
    await refused(w.p, join(kit.tmp, "lib-link"));
  });

  it("a resumed batch whose folder is now the library's (a link swapped in) is refused too", async () => {
    const w = await world();
    const dir = join(kit.tmp, "papers");
    await mkdir(dir, { recursive: true });
    for (const n of ["one", "two", "three"]) await copyFile(await outsidePdf(`${n}.pdf`), join(dir, `${n}.pdf`));
    const h = await bulk.startBatch(w.p.id, folderAdapter(dir));
    expect((await h.suspend()).state).toBe("paused");
    const rec = (await bulk.listBatches(w.p.id))[0]!;
    const before = await snapshot(w);
    await expect(bulk.resumeBatch(w.p.id, rec.batchId, folderAdapter(kit.lib.root))).rejects.toThrow(new BatchRefusedError(IN_LIBRARY_TEXT.folder));
    await expect(bulk.resumeBatch(w.p.id, rec.batchId, folderAdapter(join(kit.lib.root, "Projects")))).rejects.toThrow(new BatchRefusedError(IN_LIBRARY_TEXT.folder));
    expect(await snapshot(w)).toEqual(before);
  });

  it("a file in an ordinary folder that is a link into the library is not imported, even with the library's folder approved", async () => {
    const w = await world();
    const dir = join(kit.tmp, "papers");
    await mkdir(dir, { recursive: true });
    await copyFile(await outsidePdf("one.pdf"), join(dir, "one.pdf"));
    await symlink(w.held, join(dir, "found.pdf"));
    const summary = await bulk.dryRun(w.p.id, folderAdapter(dir), { approveOutside: { folders: [kit.lib.root] } });
    expect(summary.unreadable).toEqual([{ path: "found.pdf", reason: IN_LIBRARY_TEXT.file }]);
    expect(summary.outsideFiles).toEqual([]);
    const before = await snapshot(w);
    const h = await bulk.startBatch(w.p.id, folderAdapter(dir), { approveOutside: { folders: [kit.lib.root] } });
    const result = await h.done;
    expect(result.counts).toMatchObject({ items: 2, failed: 1 });
    expect(result.counts.created + result.counts.needsReview).toBe(1);
    const report = await bulk.batchReport(w.p.id, h.batchId);
    expect(report.failures).toEqual([{ item: "found.pdf", reason: IN_LIBRARY_TEXT.file }]);
    // The held file, its source and its review entry as they were (the other file's own entries aside).
    const after = await snapshot(w);
    expect([after.source, after.assets, after.held]).toEqual([before.source, before.assets, before.held]);
    expect(after.pending).toContain(w.reviewId);
  });

  it("an ordinary folder outside the library still imports", async () => {
    const w = await world();
    const dir = join(kit.tmp, "Lib-papers");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "one.pdf"), await readFile(await outsidePdf("one.pdf")));
    const h = await bulk.startBatch(w.p.id, folderAdapter(dir));
    const c = (await h.done).counts;
    expect(c).toMatchObject({ items: 1, failed: 0 });
    expect(c.created + c.needsReview).toBe(1);
  });
});

describe("an import whose own file or folder lies inside the library is refused whole (R368 a)", () => {
  /** Refused at the dry run and the start with `text`, before anything is read: no batch, no source, nothing changed. */
  const refusedWhole = async (w: World, adapter: () => ImportSourceAdapter, text: string) => {
    const ids = kit.repo.listSourceIds(w.p.id);
    const before = await snapshot(w);
    const folder = await readdir(join(kit.lib.root, kit.repo.getProject(w.p.id).folder));
    await expect(bulk.dryRun(w.p.id, adapter())).rejects.toThrow(new BatchRefusedError(text));
    await expect(bulk.startBatch(w.p.id, adapter())).rejects.toThrow(new BatchRefusedError(text));
    await expect(bulk.startBatch(w.p.id, adapter())).rejects.toMatchObject({ kind: "invalid", denied: false });
    expect(await bulk.listBatches(w.p.id)).toEqual([]);
    expect(kit.repo.listSourceIds(w.p.id)).toEqual(ids);
    expect(await snapshot(w)).toEqual(before);
    expect(await readdir(join(kit.lib.root, kit.repo.getProject(w.p.id).folder))).toEqual(folder);
  };

  it("a ZIP import of this project's own backup (it holds the held file): refused, the held file and its review entry untouched", async () => {
    const w = await world();
    const backup = await backupProject(kit.repo, w.p.id);
    expect(relative(kit.lib.root, backup.path).startsWith("Backups")).toBe(true);
    await refusedWhole(w, () => zipAdapter(backup.path), IN_LIBRARY_TEXT.importFile);
    expect((await snapshot(w)).pending).toEqual([w.reviewId]);
  });

  it("a ZIP inside the library reached through a link outside it", async () => {
    const w = await world();
    const backup = await backupProject(kit.repo, w.p.id);
    await mkdir(join(kit.tmp, "elsewhere"), { recursive: true });
    const link = join(kit.tmp, "elsewhere", "papers.zip");
    await symlink(backup.path, link);
    await refusedWhole(w, () => zipAdapter(link), IN_LIBRARY_TEXT.importFile);
  });

  it("a BibTeX, RIS, CSL-JSON or Zotero RDF export file inside the library", async () => {
    const w = await world();
    const dir = join(kit.lib.root, "Exports");
    await mkdir(dir, { recursive: true });
    const files = {
      bib: `@article{a, title = {Held}, file = {${w.held}}}\n`,
      ris: `TY  - JOUR\nTI  - Held\nL1  - ${w.held}\nER  - \n`,
      json: JSON.stringify([{ id: "a", type: "article-journal", title: "Held", file: w.held }]),
      rdf: "<rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\"></rdf:RDF>",
    };
    for (const [ext, text] of Object.entries(files)) await writeFile(join(dir, `refs.${ext}`), text);
    await refusedWhole(w, () => bibtexAdapter(join(dir, "refs.bib")), IN_LIBRARY_TEXT.importFile);
    await refusedWhole(w, () => risAdapter(join(dir, "refs.ris")), IN_LIBRARY_TEXT.importFile);
    await refusedWhole(w, () => cslJsonAdapter(join(dir, "refs.json")), IN_LIBRARY_TEXT.importFile);
    await refusedWhole(w, () => zoteroRdfAdapter(join(dir, "refs.rdf")), IN_LIBRARY_TEXT.importFile);
  });

  it("a Zotero data folder inside the library (also as another of its libraries), or holding it: the folder's sentence", async () => {
    const w = await world();
    const z = join(kit.lib.root, "Exports", "Zotero");
    await mkdir(join(z, "storage"), { recursive: true });
    await refusedWhole(w, () => zoteroLocalAdapter(z), IN_LIBRARY_TEXT.folder);
    await refusedWhole(w, () => zoteroLocalAdapter(`${z}#library=2`), IN_LIBRARY_TEXT.folder);
    await refusedWhole(w, () => zoteroLocalAdapter(kit.tmp), IN_LIBRARY_TEXT.folder);
  });

  it("FR-628 (R375 b): a Zotero data folder that holds the library, named as another of its libraries (#library=N): the folder's sentence", async () => {
    const w = await world();
    await refusedWhole(w, () => zoteroLocalAdapter(`${kit.tmp}#library=2`), IN_LIBRARY_TEXT.folder);
  });

  it("a paused ZIP batch resumed with its file now inside the library is refused, nothing changed", async () => {
    const w = await world();
    const pdfs = await Promise.all(["one", "two", "three"].map(async (n) => ({ name: `${n}.pdf`, data: await readFile(await outsidePdf(`${n}.pdf`)) })));
    const zip = join(kit.tmp, "papers.zip");
    await writeFile(zip, buildZip(pdfs));
    const h = await bulk.startBatch(w.p.id, zipAdapter(zip));
    expect((await h.suspend()).state).toBe("paused");
    const rec = (await bulk.listBatches(w.p.id))[0]!;
    const backup = await backupProject(kit.repo, w.p.id);
    const before = await snapshot(w);
    await expect(bulk.resumeBatch(w.p.id, rec.batchId, zipAdapter(backup.path))).rejects.toThrow(new BatchRefusedError(IN_LIBRARY_TEXT.importFile));
    expect(await snapshot(w)).toEqual(before);
  });

  it("the same ZIP and export file outside the library import as before", async () => {
    const w = await world();
    const zip = join(kit.tmp, "Lib-zips", "papers.zip");
    await mkdir(join(kit.tmp, "Lib-zips"), { recursive: true });
    await writeFile(zip, buildZip([{ name: "one.pdf", data: await readFile(await outsidePdf("one.pdf")) }]));
    const c = (await (await bulk.startBatch(w.p.id, zipAdapter(zip))).done).counts;
    expect(c).toMatchObject({ items: 1, failed: 0 });
    expect(c.created + c.needsReview).toBe(1);
    const bib = join(kit.tmp, "Lib-zips", "refs.bib");
    await writeFile(bib, "@book{b, title = {Street Food and the State}, author = {Adebayo, Tunde}, year = {2019}}\n");
    expect((await bulk.dryRun(w.p.id, bibtexAdapter(bib))).items).toBe(1);
  });
});

describe("the batch's own work folder is exempt only for the files the run itself wrote there (R368 a)", () => {
  it("an export's file field naming this batch's work folder (a held file's copy put there by hand) is not imported on resume", async () => {
    const w = await world();
    const dir = join(kit.tmp, "refs");
    await mkdir(dir, { recursive: true });
    const bib = join(dir, "refs.bib");
    const entry = (k: string, file?: string) => `@book{${k}, title = {Street Food ${k}}, author = {Adebayo, Tunde}, year = {2019}${file ? `, file = {${file}}` : ""}}\n`;
    await writeFile(bib, ["a", "b", "c", "d"].map((k) => entry(k)).join(""));
    const h = await bulk.startBatch(w.p.id, bibtexAdapter(bib));
    expect((await h.suspend()).state).toBe("paused");
    const rec = (await bulk.listBatches(w.p.id))[0]!;
    const work = join(kit.lib.root, ".tmp", `batch-${rec.batchId}`);
    await mkdir(work, { recursive: true });
    const planted = join(work, "planted.pdf");
    await copyFile(w.held, planted);
    await writeFile(bib, ["a", "b", "c", "d"].map((k) => entry(k)).join("") + entry("planted", planted));
    const before = await snapshot(w);
    const done = await (await bulk.resumeBatch(w.p.id, rec.batchId)).done;
    expect(done.state).toBe("finished");
    const report = await bulk.batchReport(w.p.id, rec.batchId);
    expect(report.fileNotes).toEqual(expect.arrayContaining([expect.objectContaining({ note: expect.stringContaining("inside this library's own folder") })]));
    // No source of this batch holds the held file's bytes.
    const sha = (await kit.repo.getSource(w.p.id, w.sourceId)).assets.length;
    expect(sha).toBe(JSON.parse(before.assets).length);
    for (const id of kit.repo.listSourceIds(w.p.id)) {
      expect((await kit.repo.getSource(w.p.id, id)).assets.filter((a) => a.role === "original")).toEqual([]);
    }
  });
});

describe("a consent form or a protocol document inside the library is refused (R368 b)", () => {
  /** An unencrypted project holding identifiable data (consent forms are identifiable sources). */
  const IDENT_GOV = `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
captureMethods: [manual_upload]
`;
  const otherProject = async () => {
    const b = await makeProject(kit, IDENT_GOV, false, "Field B");
    const part = await kit.repo.createParticipant(b.id, {});
    const c = await kit.repo.createConsent(b.id, { participantId: part.id, scope: "audio", date: "2026-03-14" });
    return { b, consentId: c.id };
  };

  it("project A's held file dropped as project B's consent form: refused, no source, the review entry untouched", async () => {
    const w = await world();
    const { b, consentId } = await otherProject();
    const before = await snapshot(w);
    await expect(attachConsentDocument(kit.repo, b.id, consentId, w.held)).rejects.toThrow(IN_LIBRARY_TEXT.file);
    expect(kit.repo.listSourceIds(b.id)).toEqual([]);
    expect((await kit.repo.getFieldwork(b.id)).consents[0]!.documentAssetId).toBeUndefined();
    expect(await snapshot(w)).toEqual(before);
  });

  it("the same through a link outside the library", async () => {
    const w = await world();
    const { b, consentId } = await otherProject();
    await mkdir(join(kit.tmp, "elsewhere"), { recursive: true });
    const link = join(kit.tmp, "elsewhere", "signed.pdf");
    await symlink(w.held, link);
    await expect(attachConsentDocument(kit.repo, b.id, consentId, link)).rejects.toThrow(IN_LIBRARY_TEXT.file);
    expect(kit.repo.listSourceIds(b.id)).toEqual([]);
  });

  it("an ordinary consent form outside the library still attaches", async () => {
    const { b, consentId } = await otherProject();
    const r = await attachConsentDocument(kit.repo, b.id, consentId, await outsidePdf("signed.pdf"));
    expect(kit.repo.listSourceIds(b.id)).toEqual([r.sourceId]);
  });

  it("a held file dropped as a protocol document: refused, nothing stored; an ordinary document is added", async () => {
    const w = await world();
    const { b } = await otherProject();
    const before = await snapshot(w);
    const ok = await outsidePdf("approval.pdf");
    const r = await addProtocolDocuments(kit.repo, b.id, [w.held, ok]);
    expect(r[0]).toEqual({ file: basename(w.held), outcome: "failed", reason: IN_LIBRARY_TEXT.file });
    expect(r[1]).toMatchObject({ outcome: "added" });
    expect((await listProtocolDocuments(kit.repo, b.id)).map((d) => d.name)).toEqual(["approval.pdf"]);
    expect(await snapshot(w)).toEqual(before);
  });
});

describe("the attach checks the real path once and reads through it (R368 c)", () => {
  const sha = async (p: string) => createHash("sha256").update(await readFile(p)).digest("hex");
  /** A decoy outside the library (no title of its own), and a link to it named as the researcher named it. */
  const decoyAndLink = async (w: World) => {
    const decoy = await scratchFile(kit, "zz-decoy-123.pdf", await buildPdf({ extra: "decoy bytes" }));
    await mkdir(join(kit.tmp, "elsewhere"), { recursive: true });
    const link = join(kit.tmp, "elsewhere", "Okafor - Rivers of Memory.pdf");
    await symlink(decoy, link);
    // Right after the check answers, the link is re-pointed at the held file.
    hooks.afterCheck = async () => {
      await unlink(link);
      await symlink(w.held, link);
    };
    return { decoy, link };
  };

  it("dropped on a source: the link swapped to the held file after the check — the decoy's bytes are stored, never the held file's", async () => {
    const w = await world();
    const { decoy, link } = await decoyAndLink(w);
    const out = await attach().attachFiles(w.p.id, [link], { toSourceId: w.sourceId });
    expect(out).toEqual([{ path: link, outcome: "attached", sourceId: w.sourceId }]);
    const originals = (await kit.repo.getSource(w.p.id, w.sourceId)).assets.filter((a) => a.role === "original");
    expect(originals.map((a) => a.sha256)).toEqual([await sha(decoy)]);
    expect(originals.map((a) => a.sha256)).not.toContain(await sha(w.held));
    expect((await snapshot(w)).pending).toEqual([w.reviewId]);
  });

  it("dropped on the library: the decoy's bytes are stored, and the source is named by the file as dropped (the link's name)", async () => {
    const w = await world();
    const { decoy, link } = await decoyAndLink(w);
    const ids = kit.repo.listSourceIds(w.p.id);
    const [o] = await attach().attachFiles(w.p.id, [link]);
    expect(o).toMatchObject({ path: link, outcome: expect.stringMatching(/^(created|needs-review)$/u) });
    expect(kit.repo.listSourceIds(w.p.id)).toHaveLength(ids.length + 1);
    const sf = await kit.repo.getSource(w.p.id, o!.sourceId!);
    expect(sf.assets.filter((a) => a.role === "original").map((a) => a.sha256)).toEqual([await sha(decoy)]);
    expect(sf.source.title.variants[0]!.value).toBe("Okafor - Rivers of Memory");
    expect(JSON.stringify(sf)).not.toContain("zz-decoy-123");
    // The held file's review entry is still waiting (the new source may have its own entry for review).
    expect((await snapshot(w)).pending).toContain(w.reviewId);
  });
});

describe("the library's folder by device and inode (R368 d)", () => {
  // A second spelling of the library (a bind mount, macOS's /System/Volumes/Data/…, a case-insensitive volume on
  // Linux) cannot be made in a test here: a fake stat gives a folder the library's device and inode instead.
  const fns = insideLib as unknown as Record<string, (...a: unknown[]) => Promise<boolean>>;
  const statWith = (alias: string, libRoot: string, failing: string[] = []) => async (p: string) => {
    if (failing.includes(p)) throw Object.assign(new Error("EACCES"), { code: "EACCES" });
    const st = await fsStat(p === alias ? libRoot : p, { bigint: true });
    return { dev: st.dev, ino: st.ino };
  };

  it("a path whose folder is the library's folder by device and inode is inside, whatever its name", async () => {
    const alias = join(kit.tmp, "Mounted", "Library-again");
    await mkdir(join(alias, "Projects"), { recursive: true });
    const p = join(alias, "Projects", "x.pdf");
    const stat = statWith(alias, kit.lib.root);
    expect(insideFolder(kit.lib.root, p)).toBe(false);
    expect(await fns.realInsideLibrary!(p, { root: kit.lib.root }, stat)).toBe(true);
    expect(await fns.insideLibrary!(p, { root: kit.lib.root }, stat)).toBe(true);
    // An import's own folder by that spelling: inside it, or holding it.
    expect(await fns.importOverlapsLibrary!(alias, { root: kit.lib.root }, stat)).toBe(true);
    expect(await fns.importOverlapsLibrary!(join(alias, "Projects"), { root: kit.lib.root }, stat)).toBe(true);
  });

  it("a folder elsewhere is not; a stat that fails on a folder on the way is 'not that folder', never an error", async () => {
    const other = join(kit.tmp, "Other", "deep");
    await mkdir(other, { recursive: true });
    const p = join(other, "x.pdf");
    const stat = statWith("/nowhere", kit.lib.root, [other, join(kit.tmp, "Other")]);
    expect(await fns.realInsideLibrary!(p, { root: kit.lib.root }, stat)).toBe(false);
    expect(await fns.importOverlapsLibrary!(other, { root: kit.lib.root }, stat)).toBe(false);
    // The walk stops at the root and asks each folder once.
    const asked: string[] = [];
    await fns.onFolderPath!(p, { dev: 0n, ino: 0n }, async (q: string) => {
      asked.push(q);
      return { dev: 1n, ino: 1n };
    });
    expect(asked[0]).toBe(p);
    expect(asked.at(-1)).toBe("/");
    expect(new Set(asked).size).toBe(asked.length);
  });

  it("FR-629 (R375 c): the import's per-file check — a file in a folder that is the library's folder by device and inode is not imported", async () => {
    const w = await world();
    const dir = join(kit.tmp, "Mounted");
    const alias = join(dir, "Library-again");
    await mkdir(join(alias, "Projects"), { recursive: true });
    await copyFile(await outsidePdf("one.pdf"), join(dir, "one.pdf"));
    await copyFile(await outsidePdf("two.pdf"), join(alias, "Projects", "x.pdf"));
    hooks.stat = statWith(alias, kit.lib.root);
    const summary = await bulk.dryRun(w.p.id, folderAdapter(dir));
    expect(summary.unreadable.map((u) => u.reason)).toEqual([IN_LIBRARY_TEXT.file]);
    const h = await bulk.startBatch(w.p.id, folderAdapter(dir));
    const result = await h.done;
    expect(result.counts).toMatchObject({ items: 2, failed: 1 });
    expect(result.counts.created + result.counts.needsReview).toBe(1);
    expect((await bulk.batchReport(w.p.id, h.batchId)).failures.map((f) => f.reason)).toEqual([IN_LIBRARY_TEXT.file]);
  });
});
