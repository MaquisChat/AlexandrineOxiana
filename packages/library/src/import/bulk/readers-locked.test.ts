/**
 * FR-700 (R435 f): the readers of a project's import batches that answered "nothing" when a lock landed mid-read now
 * answer as for a locked project (ProjectLockedError), through the seam the lock tests use (`openingSeam`: the lock is
 * asked as an opening is about to happen, and that opening finds the key wiped). What they answer for a batch folder
 * without a record, and for no batch at all, is as before.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Project } from "@ao/core";
import { MockAgent } from "undici";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OPEN_GOV, PASS, makeKit, makeProject, type Kit } from "../../export/test-kit.js";
import { buildPdf } from "../../../../../tests/fixtures/generate.mjs";
import { buildCalibreLibrary } from "../../../tests/fixtures/refman/calibre.mjs";
import { IndexHandle } from "../../index/db.js";
import { createIndexSink } from "../../index/sink.js";
import { HttpClient } from "../../lookup/index.js";
import { ProjectLockedError } from "../../repo/errors.js";
import { openingSeam } from "../../repo/testing.js";
import { calibreAdapter } from "../calibre.js";
import { bibtexAdapter } from "../refman.js";
import { findBatch, undoneBatchIds } from "./batch.js";
import { createBulkImport, type BulkImport } from "./index.js";
import { knownVersions, loadOriginals } from "./run.js";

/** No lookups: nothing is asked of the network. */
const GOV = `${OPEN_GOV}processing:\n  metadata_lookup: []\n`;
const BIB = join(import.meta.dirname, "..", "..", "..", "tests", "fixtures", "refman", "sample.bib");

let kit: Kit;
let handle: IndexHandle;
let bulk: BulkImport;
beforeEach(async () => {
  kit = await makeKit("ao-readers-locked-");
  handle = new IndexHandle(kit.lib.root);
  await kit.reopen({ index: createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring }) });
  const agent = new MockAgent();
  agent.disableNetConnect();
  bulk = createBulkImport({ repo: kit.repo, http: new HttpClient({ libraryRoot: kit.lib.root, dispatcher: agent, sleep: async () => {}, maxRetries: 0 }), index: handle });
});
afterEach(async () => {
  openingSeam.onOpen = undefined;
  handle.close();
  await kit.close();
});

/** The project is locked at the next opening of a sealed file, which then finds the key wiped. */
function lockAtNextOpening(p: Project): void {
  openingSeam.onOpen = () => {
    openingSeam.onOpen = undefined;
    void kit.repo.lockProject(p.id);
  };
}

/** An encrypted project with two batches of the same export; the first undone. */
async function twoBatches(): Promise<{ p: Project; first: string; kind: string }> {
  const p = await makeProject(kit, GOV, true);
  const a = await bulk.startBatch(p.id, bibtexAdapter(BIB));
  await a.done;
  await bulk.undoBatch(p.id, a.batchId);
  const b = await bulk.startBatch(p.id, bibtexAdapter(BIB));
  await b.done;
  const kind = (await findBatch(kit.repo, p.id, a.batchId))!.source.kind;
  return { p, first: a.batchId, kind };
}

describe("FR-700: undoneBatchIds", () => {
  it("a lock landing mid-read is the project's locked error, never 'no batch undone'", async () => {
    const { p, first } = await twoBatches();
    expect(await undoneBatchIds(kit.repo, p.id)).toEqual(new Set([first]));
    lockAtNextOpening(p);
    await expect(undoneBatchIds(kit.repo, p.id)).rejects.toBeInstanceOf(ProjectLockedError);
    await kit.repo.unlockProject(p.id, PASS);
    expect(await undoneBatchIds(kit.repo, p.id)).toEqual(new Set([first]));
  }, 120_000);

  it("a batch folder without its record, and no batch at all, answer as before", async () => {
    const p = await makeProject(kit, GOV, true);
    expect(await undoneBatchIds(kit.repo, p.id)).toEqual(new Set());
    await mkdir(join(kit.lib.root, kit.repo.getProject(p.id).folder, "imports", "batch-0001"), { recursive: true });
    expect(await undoneBatchIds(kit.repo, p.id)).toEqual(new Set());
  });
});

describe("FR-700: knownVersions (an incremental import's items already in)", () => {
  it("a lock landing mid-read is the project's locked error, never a batch left out (its items taken as new)", async () => {
    const { p, kind } = await twoBatches();
    const unlocked = await knownVersions(kit.repo, p.id, kind as never);
    lockAtNextOpening(p);
    await expect(knownVersions(kit.repo, p.id, kind as never)).rejects.toBeInstanceOf(ProjectLockedError);
    await kit.repo.unlockProject(p.id, PASS);
    expect(await knownVersions(kit.repo, p.id, kind as never)).toEqual(unlocked);
  }, 120_000);

  it("a batch folder without its record, and no batch at all, answer as before", async () => {
    const p = await makeProject(kit, GOV, true);
    expect(await knownVersions(kit.repo, p.id, "zotero-web")).toEqual(new Map());
    await mkdir(join(kit.lib.root, kit.repo.getProject(p.id).folder, "imports", "batch-0001"), { recursive: true });
    expect(await knownVersions(kit.repo, p.id, "zotero-web")).toEqual(new Map());
  });
});

describe("FR-1024: loadOriginals (Calibre books that came in converted)", () => {
  it("a lock landing mid-read is the project's locked error, never a batch left out (its books taken as new)", async () => {
    const pdf = await buildPdf({ extra: "converted" });
    const calibre = buildCalibreLibrary(join(kit.lib.root, "..", "Calibre Library"), { pdf });
    const gov = GOV.replace("refman_import", "refman_import, calibre_import");
    const p = await makeProject(kit, gov, true);
    await (await bulk.startBatch(p.id, calibreAdapter(calibre.dir))).done;
    const read = async () => {
      const held: string[] = [];
      await loadOriginals(kit.repo, p.id, { addOriginal: (sha, id) => void held.push(`${sha} ${id}`) });
      return held;
    };
    const unlocked = await read();
    expect(unlocked).toEqual([expect.stringMatching(/^[0-9a-f]{64} \S+$/u)]); // the one converted book
    lockAtNextOpening(p);
    await expect(read()).rejects.toBeInstanceOf(ProjectLockedError);
    await kit.repo.unlockProject(p.id, PASS);
    expect(await read()).toEqual(unlocked);
  }, 120_000);
});
