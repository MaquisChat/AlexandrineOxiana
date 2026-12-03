/**
 * FR-833 (R863): after a destruction "with derived files", the search index no longer holds the destroyed text — in the
 * live index at once, in the bytes of library.sqlite and its side files, in memory for an encrypted project, after a
 * crash inside the change, and in an index written by older code (repaired once by a rebuild at its first open).
 */
import Database from "better-sqlite3";
import { readFileSync, readdirSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Project, SourceFile } from "@ao/core";
import { addSource, makeKit, makeProject, scratchFile, type Kit } from "../export/test-kit.js";
import { destroyRaw } from "../retention.js";
import { migrationsUrl } from "../resources.js";
import { SimulatedCrash, seams } from "../repo/testing.js";
import { INDEX_FILE, IndexHandle, getMeta, indexProject, indexSource, setMeta } from "./db.js";
import { openIndexChecked, rebuildIndexIfNeeded } from "./rebuild.js";
import { search } from "./search.js";
import { createIndexSink, recordStamps } from "./sink.js";

let kit: Kit;
let handle: IndexHandle;

beforeEach(async () => {
  kit = await makeKit("ao-fr833-");
  handle = new IndexHandle(kit.lib.root);
  await kit.reopen({ index: createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring }) });
});
afterEach(async () => {
  seams.crashAt = undefined;
  try {
    handle.close();
  } catch {
    // already closed
  }
  await kit.close();
});

const GOV = (encrypted: boolean) => `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
  deidentifiedExportsOnly: true
encryption:
  atRest: ${encrypted ? "required" : "optional"}
consent:
  requireLegalBasis: false
retention:
  rawDataDestroyAfter: 2026-12-01
captureMethods: [manual_upload]
`;

const abs = (rel: string) => join(kit.lib.root, ...rel.split("/"));
const found = (text: string, projectId?: string) => search(handle.db, { text, ...(projectId ? { projectId } : {}) }).items.map((i) => i.id);

async function rawSource(p: Project, originals = 1): Promise<SourceFile> {
  const files = [];
  for (let i = 0; i < originals; i++) files.push({ path: await scratchFile(kit, `interview-${i}.mp3`, `RAW audio bytes ${i}`), role: "original" as const, handling: "copy" as const });
  return addSource(kit, p, { type: "interview", title: "Harbour master interview", identifiable: true, files });
}

/** A derived text file of `sf` made from the original `parent`, at time `at`. */
async function derived(p: Project, sf: SourceFile, kind: string, ext: string, body: string, parent = sf.assets[0]!.id, at = kit.clock.now.toISOString()) {
  const f = await scratchFile(kit, `d.${ext}`, body);
  return kit.repo.addDerivedAsset(p.id, sf.source.id, {
    fromPath: f, kind, tool: "test", ext,
    derivation: { parents: [parent], operation: kind, provider: "test", ranAt: "local", params: {}, at, triggeredBy: "tester" },
  });
}

/** Every byte of library.sqlite, -wal and -shm, as latin1 (a UTF-8 word is looked for by its bytes). */
async function rawIndexBytes(root = kit.lib.root): Promise<string> {
  let out = "";
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      out += (await readFile(join(root, INDEX_FILE + suffix))).toString("latin1");
    } catch {
      // side file absent
    }
  }
  return out;
}
const bytesOf = (word: string) => Buffer.from(word, "utf8").toString("latin1");

describe("FR-833: a destruction with derived files clears the destroyed text from the live index", () => {
  it("an OCR text: its rare word is no longer found; the source is still found by its title", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    await derived(p, sf, "ocr-text", "txt", "the zorblaxian harbour ledger");
    expect(found("zorblaxian")).toEqual([sf.source.id]);
    await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester", { includeDerived: true });
    expect(kit.repo.indexErrors).toEqual([]);
    expect(found("zorblaxian")).toEqual([]);
    expect(found("harbour master")).toEqual([sf.source.id]);
  });

  it("a transcript (.vtt): its rare word is no longer found", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    await derived(p, sf, "transcript", "vtt", "WEBVTT\n\n1\n00:00:01.000 --> 00:00:03.000\nthe quimbletrout spoke\n");
    expect(found("quimbletrout")).toEqual([sf.source.id]);
    await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester", { includeDerived: true });
    expect(found("quimbletrout")).toEqual([]);
    expect(found("harbour")).toEqual([sf.source.id]);
  });

  it("two originals with an OCR text each: the newest text destroyed, the remaining live text is indexed in its place", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p, 2);
    const [o1, o2] = sf.assets;
    await derived(p, sf, "ocr-text", "txt", "older brantlewick page", o1!.id, "2026-11-10T09:00:00.000Z");
    await derived(p, sf, "ocr-text", "txt", "newest skelvorn page", o2!.id, "2026-11-10T10:00:00.000Z");
    // Only the newest text of a kind is indexed: before, the index held the second text alone.
    expect(found("skelvorn")).toEqual([sf.source.id]);
    expect(found("brantlewick")).toEqual([]);
    await destroyRaw(kit.repo, p.id, [o2!.id], "tester", { includeDerived: true });
    expect(found("skelvorn")).toEqual([]);
    expect(found("brantlewick")).toEqual([sf.source.id]);
  });

  it("(guard) without derived files the text stays live and found", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const ocr = await derived(p, sf, "ocr-text", "txt", "the zorblaxian harbour ledger");
    await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester");
    expect((await kit.repo.getSource(p.id, sf.source.id)).assets.find((a) => a.id === ocr.id)?.status).toBeUndefined();
    expect(found("zorblaxian")).toEqual([sf.source.id]);
  });

  it("(guard) an ordinary edit while the live text file cannot be read keeps the search text", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const ocr = await derived(p, sf, "ocr-text", "txt", "the zorblaxian harbour ledger");
    // The file cannot be read at this moment (a folder stands where it was).
    await rm(abs(ocr.path));
    await mkdir(abs(ocr.path));
    await kit.repo.updateSource(p.id, sf.source.id, { publisher: "Port Authority" });
    expect(kit.repo.indexErrors).toEqual([]);
    expect(found("zorblaxian")).toEqual([sf.source.id]);
  });

  it("R863 2 (b): an ordinary edit of a source with no live text file left clears the text the index still held", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    await derived(p, sf, "ocr-text", "txt", "the zorblaxian harbour ledger");
    await derived(p, sf, "transcript", "vtt", "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nquimbletrout\n");
    // Destroyed while nothing re-indexed it (a repository without the index): the index still holds the words.
    await kit.reopen();
    await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester", { includeDerived: true });
    expect(found("zorblaxian")).toEqual([sf.source.id]);
    await kit.reopen({ index: createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring }) });
    await kit.repo.updateSource(p.id, sf.source.id, { publisher: "Port Authority" });
    expect(kit.repo.indexErrors).toEqual([]);
    expect(found("zorblaxian")).toEqual([]);
    expect(found("quimbletrout")).toEqual([]);
    expect(found("harbour master")).toEqual([sf.source.id]);
  });

  it("R863 3: at a destruction another live text file that cannot be read does not carry the destroyed words along", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p, 2);
    const [o1, o2] = sf.assets;
    const keep = await derived(p, sf, "ocr-text", "txt", "older brantlewick page", o1!.id, "2026-11-10T09:00:00.000Z");
    await derived(p, sf, "ocr-text", "txt", "newest skelvorn page", o2!.id, "2026-11-10T10:00:00.000Z");
    expect(found("skelvorn")).toEqual([sf.source.id]);
    await rm(abs(keep.path));
    await mkdir(abs(keep.path));
    await destroyRaw(kit.repo, p.id, [o2!.id], "tester", { includeDerived: true });
    expect(found("skelvorn")).toEqual([]);
    // What could not be read is dropped for now (the next re-index once it is readable brings it back).
    expect(found("brantlewick")).toEqual([]);
    expect(found("harbour")).toEqual([sf.source.id]);
  });

  it("the due path (onlyDue) with derived files", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    await derived(p, sf, "ocr-text", "txt", "the zorblaxian harbour ledger");
    await derived(p, sf, "transcript", "vtt", "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nquimbletrout\n");
    await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester", { includeDerived: true, onlyDue: new Date("2026-12-02T12:00:00Z") });
    expect(found("zorblaxian")).toEqual([]);
    expect(found("quimbletrout")).toEqual([]);
    expect(found("harbour")).toEqual([sf.source.id]);
  });
});

describe("FR-833 (R863 4): nothing of the destroyed text in the index's bytes", () => {
  it("a Latin word and a CJK word (cjk_bigrams) are in no byte of library.sqlite, -wal or -shm after the destruction and a checkpoint", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const latin = "vexmorquilant";
    const cjk = "鬱蒼霹靂";
    await derived(p, sf, "ocr-text", "txt", `${latin} harbour ledger ${cjk}の記録`);
    expect(found(latin)).toEqual([sf.source.id]);
    expect(found("霹靂")).toEqual([sf.source.id]);
    handle.db.pragma("wal_checkpoint(TRUNCATE)");
    // The words are in the bytes before (so the check below can see them).
    expect((await rawIndexBytes()).includes(bytesOf(latin))).toBe(true);
    expect((await rawIndexBytes()).includes(bytesOf("霹靂"))).toBe(true);
    await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester", { includeDerived: true });
    expect(found(latin)).toEqual([]);
    expect(found("霹靂")).toEqual([]);
    handle.db.pragma("wal_checkpoint(TRUNCATE)");
    const raw = await rawIndexBytes();
    for (const w of [latin, cjk, "鬱蒼", "蒼霹", "霹靂"]) expect(raw.includes(bytesOf(w)), w).toBe(false);
  });

  it("every on-disk full-text table of the index has FTS5's secure-delete option set (migration 0004)", () => {
    for (const t of ["source_text", "annotation_text"]) {
      expect(handle.db.prepare(`SELECT v FROM main.${t}_config WHERE k = 'secure-delete'`).get(), t).toEqual({ v: 1 });
    }
  });
});

/** The index's migrations up to `version`, applied to a new database at `path` as the code of that version did. */
function indexAtVersion(path: string, version: number): Database.Database {
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("secure_delete = ON");
  const dir = migrationsUrl();
  for (const f of readdirSync(dir).filter((x) => /^\d{4}\.sql$/.test(x)).sort()) {
    if (Number(f.slice(0, 4)) > version) continue;
    db.exec(readFileSync(new URL(f, dir), "utf8"));
    setMeta(db, "schemaVersion", String(Number(f.slice(0, 4))));
  }
  return db;
}

describe("FR-833 (R863 5): an index written by the old code is repaired once, at its first open", () => {
  it("an index at schema 3 holding a destroyed text's words: after the open (rebuild on the mark) not found, and in no byte", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const word = "plintherbosk";
    const cjk = "霹靂";
    await derived(p, sf, "ocr-text", "txt", `${word} ledger 鬱蒼${cjk}`);
    await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester", { includeDerived: true });
    const after = await kit.repo.getSource(p.id, sf.source.id);
    expect(after.assets.filter((a) => a.status === "destroyed").length).toBe(2);

    // The faulty state: an index at schema 3 (the migrations of the previous version), holding the source as it is now
    // (its text destroyed) with the row the old code left: the destroyed text kept as its extracted text.
    handle.close();
    for (const s of ["", "-wal", "-shm"]) await rm(join(kit.lib.root, INDEX_FILE + s), { force: true });
    const old = indexAtVersion(join(kit.lib.root, INDEX_FILE), 3);
    indexProject(old, { ...kit.repo.getProject(p.id) });
    indexSource(old, after, `${word} ledger 鬱蒼${cjk}`);
    await recordStamps(old, kit.lib.root, kit.ring);
    expect(old.prepare("SELECT source_id FROM source_text WHERE source_text MATCH ?").all(word)).toEqual([{ source_id: sf.source.id }]);
    expect(getMeta(old, "needsRebuild")).toBeUndefined();
    old.close();
    expect((await rawIndexBytes()).includes(bytesOf(word))).toBe(true);

    // The open, as the service and reconnect make it: the index is checked and rebuilt when marked or stale.
    const checked = await openIndexChecked(kit.lib.root);
    handle = checked.handle;
    expect(checked.needsRebuild).toBe("marked");
    const r = await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, { force: checked.needsRebuild !== undefined });
    expect(r?.errors).toEqual([]);
    expect(getMeta(handle.db, "needsRebuild")).toBeUndefined();
    expect(getMeta(handle.db, "schemaVersion")).toBe("4");
    expect(found(word)).toEqual([]);
    expect(found(cjk)).toEqual([]);
    expect(found("harbour")).toEqual([sf.source.id]);
    const raw = await rawIndexBytes();
    for (const w of [word, cjk]) expect(raw.includes(bytesOf(w)), w).toBe(false);
    // Repaired once: the next open has nothing to do.
    handle.close();
    const again = await openIndexChecked(kit.lib.root);
    handle = again.handle;
    expect(again.needsRebuild).toBeUndefined();
    expect(await rebuildIndexIfNeeded(handle, kit.ring, kit.lib)).toBeUndefined();
  });

  it("migration 0004 marks an index that holds sources, and leaves an empty one (a new library, a rebuild's new file) unmarked", async () => {
    const p = await makeProject(kit, GOV(false));
    await rawSource(p);
    handle.close();
    const path = join(kit.tmp, "v3.sqlite");
    const db = indexAtVersion(path, 3);
    indexSource(db, await kit.repo.getSource(p.id, kit.repo.listSourceIds(p.id)[0]!), "x");
    db.close();
    const emptyPath = join(kit.tmp, "v3-empty.sqlite");
    indexAtVersion(emptyPath, 3).close();
    const { openIndexAt } = await import("./db.js");
    const marked = openIndexAt(path);
    expect(getMeta(marked, "needsRebuild")).toBe("destroyed-text");
    marked.close();
    const empty = openIndexAt(emptyPath);
    expect(getMeta(empty, "needsRebuild")).toBeUndefined();
    empty.close();
    handle = new IndexHandle(kit.lib.root);
  });
});

describe("FR-833 (R863 6): an unlocked encrypted project", () => {
  it("after the destruction search no longer finds the destroyed words (the in-memory schema is updated the same way)", async () => {
    const p = await makeProject(kit, GOV(true), true);
    const sf = await rawSource(p);
    await derived(p, sf, "ocr-text", "txt", "the zorblaxian harbour ledger");
    expect(found("zorblaxian", p.id)).toEqual([sf.source.id]);
    await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester", { includeDerived: true });
    expect(kit.repo.indexErrors).toEqual([]);
    expect(found("zorblaxian", p.id)).toEqual([]);
    expect(found("harbour", p.id)).toEqual([sf.source.id]);
  });

  it("two originals: the remaining sealed live text is read with the project's key and indexed in memory in its place", async () => {
    const p = await makeProject(kit, GOV(true), true);
    const sf = await rawSource(p, 2);
    const [o1, o2] = sf.assets;
    await derived(p, sf, "ocr-text", "txt", "older brantlewick page", o1!.id, "2026-11-10T09:00:00.000Z");
    await derived(p, sf, "ocr-text", "txt", "newest skelvorn page", o2!.id, "2026-11-10T10:00:00.000Z");
    expect(found("skelvorn", p.id)).toEqual([sf.source.id]);
    await destroyRaw(kit.repo, p.id, [o2!.id], "tester", { includeDerived: true });
    expect(found("skelvorn", p.id)).toEqual([]);
    expect(found("brantlewick", p.id)).toEqual([sf.source.id]);
  });

  it("R863 3: a remaining sealed text that cannot be opened does not carry the destroyed words along", async () => {
    const p = await makeProject(kit, GOV(true), true);
    const sf = await rawSource(p, 2);
    const [o1, o2] = sf.assets;
    const keep = await derived(p, sf, "ocr-text", "txt", "older brantlewick page", o1!.id, "2026-11-10T09:00:00.000Z");
    await derived(p, sf, "ocr-text", "txt", "newest skelvorn page", o2!.id, "2026-11-10T10:00:00.000Z");
    expect(keep.encrypted).toBe(true);
    await writeFile(abs(keep.path), "not a sealed file");
    await destroyRaw(kit.repo, p.id, [o2!.id], "tester", { includeDerived: true });
    expect(found("skelvorn", p.id)).toEqual([]);
    expect(found("brantlewick", p.id)).toEqual([]);
    expect(found("harbour", p.id)).toEqual([sf.source.id]);
  });
});

describe("FR-833: a crash inside the destruction's change (R26)", () => {
  async function reopenAll() {
    handle.close();
    await kit.reopen();
    const checked = await openIndexChecked(kit.lib.root);
    handle = checked.handle;
    await kit.reopen({ index: createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring }) });
    await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, { force: checked.needsRebuild !== undefined });
  }

  it("(guard) rolled back (before the commit): the text file is live again; completed (after the commit): its words are gone", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const ocr = await derived(p, sf, "ocr-text", "txt", "the zorblaxian harbour ledger");

    seams.crashAt = "before-audit";
    await expect(destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester", { includeDerived: true })).rejects.toBeInstanceOf(SimulatedCrash);
    await reopenAll();
    expect((await kit.repo.getSource(p.id, sf.source.id)).assets.find((a) => a.id === ocr.id)?.status).toBeUndefined();
    expect(await readFile(abs(ocr.path), "utf8")).toContain("zorblaxian");
    expect(found("zorblaxian")).toEqual([sf.source.id]);

    seams.crashAt = "before-marker-delete";
    await expect(destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester", { includeDerived: true })).rejects.toBeInstanceOf(SimulatedCrash);
    await reopenAll();
    expect((await kit.repo.getSource(p.id, sf.source.id)).assets.find((a) => a.id === ocr.id)?.status).toBe("destroyed");
    expect(found("zorblaxian")).toEqual([]);
    expect(found("harbour")).toEqual([sf.source.id]);
  });
});
