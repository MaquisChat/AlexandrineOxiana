/**
 * FR-833 (R863): after a destruction "with derived files", the search index no longer holds the destroyed text — in the
 * live index at once, in the bytes of library.sqlite and its side files, in memory for an encrypted project, after a
 * crash inside the change, and in an index written by older code (repaired once by a rebuild at its first open).
 */
import Database from "better-sqlite3";
import { closeSync, fstatSync, openSync, readFileSync, readSync, readdirSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Project, SourceFile } from "@ao/core";
import { addSource, makeKit, makeProject, scratchFile, type Kit } from "../export/test-kit.js";
import { destroyRaw } from "../retention.js";
import { migrationsUrl } from "../resources.js";
import { SimulatedCrash, seams } from "../repo/testing.js";
import { INDEX_FILE, IndexHandle, getMeta, indexProject, setMeta } from "./db.js";
import { openIndexChecked, rebuildIndexIfNeeded, rebuildSeams } from "./rebuild.js";
import { search } from "./search.js";
import { createIndexSink, recordStamps } from "./sink.js";

let kit: Kit;
let handle: IndexHandle;
/** Read descriptors the tests hold (`holdOpen`): closed only after the pass and the handle are closed. */
let held: number[] = [];

beforeEach(async () => {
  kit = await makeKit("ao-fr833-");
  handle = new IndexHandle(kit.lib.root);
  await kit.reopen({ index: createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring }) });
});
afterEach(async () => {
  seams.crashAt = undefined;
  for (const k of Object.keys(rebuildSeams)) delete (rebuildSeams as Record<string, unknown>)[k];
  try {
    handle.close();
  } catch {
    // already closed
  }
  for (const fd of held.splice(0)) closeSync(fd);
  await kit.close();
});

/**
 * A read descriptor held on `path`: it tells an overwrite from a plain removal. (FR-833 round 28: a hard link would give
 * the file a second name, and a file with a second name is never written now.)
 */
function holdOpen(path: string): number {
  const fd = openSync(path, "r");
  held.push(fd);
  return fd;
}
/** What a held descriptor reads over the file's whole current length. */
function readHeld(fd: number): Buffer {
  const size = fstatSync(fd).size;
  const b = Buffer.alloc(size);
  for (let off = 0; off < size; ) {
    const n = readSync(fd, b, off, size - off, off);
    if (n === 0) break;
    off += n;
  }
  return b;
}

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
  it("a Latin word and a CJK word (cjk_bigrams) are in no byte of library.sqlite, -wal or -shm once the destruction has returned (R868 1)", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const latin = "vexmorquilant";
    const cjk = "鬱蒼霹靂";
    await derived(p, sf, "ocr-text", "txt", `${latin} harbour ledger ${cjk}の記録`);
    expect(found(latin)).toEqual([sf.source.id]);
    expect(found("霹靂")).toEqual([sf.source.id]);
    // The words are in the bytes before (so the check below can see them).
    expect((await rawIndexBytes()).includes(bytesOf(latin))).toBe(true);
    expect((await rawIndexBytes()).includes(bytesOf("霹靂"))).toBe(true);
    await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester", { includeDerived: true });
    expect(found(latin)).toEqual([]);
    expect(found("霹靂")).toEqual([]);
    // No checkpoint made here: the destruction made it.
    const raw = await rawIndexBytes();
    for (const w of [latin, cjk, "鬱蒼", "蒼霹", "霹靂"]) expect(raw.includes(bytesOf(w)), w).toBe(false);
  });

  it("every on-disk full-text table of the index has FTS5's secure-delete option set (migrations 0004 and 0005)", () => {
    for (const t of ["source_text", "annotation_text", "comment_text"]) {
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

/** Reproduce a v3 record without using the current writer, which also needs the v5 comment tables. */
function seedV3(db: Database.Database, sf: SourceFile, text: string): void {
  const { id, projectIds, type, folder } = sf.source;
  db.prepare("INSERT INTO sources (id, fts_rowid, project_id, type, folder) VALUES (?, 1, ?, ?, ?)").run(id, projectIds[0], type, folder);
  db.prepare("INSERT INTO source_projects VALUES (?, ?)").run(id, projectIds[0]);
  db.prepare("INSERT INTO source_text (rowid, source_id, project_id, extracted_text) VALUES (1, ?, ?, ?)").run(id, projectIds[0], text);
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
    seedV3(old, after, `${word} ledger 鬱蒼${cjk}`);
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
    expect(getMeta(handle.db, "schemaVersion")).toBe("5");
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
    seedV3(db, await kit.repo.getSource(p.id, kit.repo.listSourceIds(p.id)[0]!), "x");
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

describe("FR-833 follow-up (R868 1): the destruction checkpoints the index; a checkpoint owed is made at close and open", () => {
  const LATIN = "vexmorquilant";
  const CJK = "鬱蒼霹靂";
  const WORDS = [LATIN, CJK, "鬱蒼", "蒼霹", "霹靂"];
  const noneIn = async () => {
    const raw = await rawIndexBytes();
    return WORDS.filter((w) => raw.includes(bytesOf(w)));
  };
  async function setUp() {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    await derived(p, sf, "ocr-text", "txt", `${LATIN} harbour ledger ${CJK}の記録`);
    expect(await noneIn()).not.toEqual([]);
    return { p, sf };
  }
  /** A second connection holding a read transaction from before the destruction: a TRUNCATE checkpoint is busy. */
  function reader() {
    const r = new Database(join(kit.lib.root, INDEX_FILE), { timeout: 50 });
    r.prepare("BEGIN").run();
    r.prepare("SELECT COUNT(*) FROM sources").get();
    return r;
  }

  it("busy once: tried again after a wait, the destruction's checkpoint then empties the log", async () => {
    const { p, sf } = await setUp();
    const r = reader();
    const waits: number[] = [];
    const sleep = async (ms: number) => {
      waits.push(ms);
      if (r.inTransaction) r.prepare("COMMIT").run(); // the reader ends during the first wait
    };
    await kit.reopen({ index: createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring }, { sleep }) });
    try {
      await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester", { includeDerived: true });
      expect(kit.repo.indexErrors).toEqual([]);
      expect(waits).toEqual([200]);
      expect(await noneIn()).toEqual([]);
    } finally {
      r.close();
    }
    expect(found("harbour")).toEqual([sf.source.id]);
  });

  it("busy throughout: the destruction succeeds without an error (three tries); the checkpoint owed is made at the index's close", async () => {
    const { p, sf } = await setUp();
    const r = reader();
    const waits: number[] = [];
    await kit.reopen({ index: createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring }, { sleep: async (ms) => void waits.push(ms) }) });
    try {
      const res = await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester", { includeDerived: true });
      expect(res.certificatePath).toBeTruthy();
      expect(kit.repo.indexErrors).toEqual([]);
      expect(waits).toEqual([200, 200]);
      expect(found(LATIN)).toEqual([]);
      expect(await noneIn()).not.toEqual([]); // owed
      r.prepare("COMMIT").run(); // the reader has ended (its connection stays open, so closing ours is not the last close)
      handle.close();
      expect(await noneIn()).toEqual([]);
    } finally {
      r.close();
    }
  });

  it("a crash between the destruction and its checkpoint: the next open of the index makes it", async () => {
    const { p, sf } = await setUp();
    seams.crashAt = "before-index-checkpoint";
    await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester", { includeDerived: true });
    expect(kit.repo.indexErrors.map((e) => e.error)).toEqual([expect.any(SimulatedCrash)]);
    // The files as the process left them when it died (a close would checkpoint: put them back as they were).
    const left: Record<string, Buffer> = {};
    for (const s of ["", "-wal"]) left[s] = await readFile(join(kit.lib.root, INDEX_FILE + s));
    handle.close();
    for (const s of ["", "-wal", "-shm"]) await rm(join(kit.lib.root, INDEX_FILE + s), { force: true });
    for (const [s, b] of Object.entries(left)) await writeFile(join(kit.lib.root, INDEX_FILE + s), b);
    expect(await noneIn()).not.toEqual([]);
    const checked = await openIndexChecked(kit.lib.root);
    handle = checked.handle;
    expect(await noneIn()).toEqual([]);
    expect(found(LATIN)).toEqual([]);
    expect(found("harbour")).toEqual([sf.source.id]);
  });
});

describe("FR-833 follow-up (R868 3): a destruction overwrites and removes the index's kept-aside copies", () => {
  const WORD = "quillobranth";
  async function setUp() {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    await derived(p, sf, "ocr-text", "txt", `${WORD} harbour ledger`);
    handle.db.pragma("wal_checkpoint(TRUNCATE)");
    const copy = await readFile(join(kit.lib.root, INDEX_FILE));
    expect(copy.toString("latin1").includes(WORD)).toBe(true);
    const corrupt = join(kit.lib.root, `${INDEX_FILE}.corrupt-20261110T093000000Z`);
    const leftover = join(kit.lib.root, `${INDEX_FILE}.rebuild-0190f0f0-0000-7000-8000-000000000001`);
    await writeFile(corrupt, copy);
    await writeFile(leftover, copy);
    await writeFile(`${leftover}-wal`, copy);
    // Neighbours that are not the app's kept-aside copies.
    await writeFile(join(kit.lib.root, `${INDEX_FILE}.backup`), "a neighbour");
    await writeFile(join(kit.lib.root, "notes-library.sqlite.corrupt-x"), "another neighbour");
    // A descriptor held on the corrupt copy: tells an overwrite from a plain removal.
    const outside = holdOpen(corrupt);
    return { p, sf, corrupt, leftover, outside };
  }
  const indexNamed = () => readdirSync(kit.lib.root).filter((f) => f.startsWith(INDEX_FILE)).sort();

  for (const includeDerived of [true, false]) {
    it(`every library.sqlite.corrupt-* and unowned rebuild leftover is overwritten and removed (${includeDerived ? "with" : "without"} derived files); nothing else is touched`, async () => {
      const { p, sf, outside } = await setUp();
      const before = readdirSync(kit.lib.root).filter((f) => !f.startsWith(INDEX_FILE)).sort();
      const live = ["", "-wal", "-shm"].filter((x) => readdirSync(kit.lib.root).includes(INDEX_FILE + x));
      expect(live).toEqual(["", "-wal", "-shm"]);
      await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester", { includeDerived });
      expect(kit.repo.indexErrors).toEqual([]);
      expect(indexNamed()).toEqual(["library.sqlite", "library.sqlite-shm", "library.sqlite-wal", "library.sqlite.backup"]);
      expect(await readFile(join(kit.lib.root, `${INDEX_FILE}.backup`), "utf8")).toBe("a neighbour");
      expect(readdirSync(kit.lib.root).filter((f) => !f.startsWith(INDEX_FILE)).sort()).toEqual(before);
      expect(await readFile(join(kit.lib.root, "notes-library.sqlite.corrupt-x"), "utf8")).toBe("another neighbour");
      const zeros = readHeld(outside);
      expect(zeros.length).toBeGreaterThan(0);
      expect(zeros.every((b) => b === 0)).toBe(true);
      if (includeDerived) {
        for (const f of indexNamed()) expect((await readFile(join(kit.lib.root, f))).toString("latin1").includes(WORD), f).toBe(false);
      }
    });
  }

  it("a rebuild running during the destruction keeps its own file; it then builds again, and the index holds no destroyed word", async () => {
    rebuildSeams.discardWaitMs = 100; // the seam holds the pass while it awaits the destruction (FR-833 round 28, G4)
    const { p, sf } = await setUp();
    let once = false;
    let ownDuring: string[] = [];
    const r = await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, {
      force: true,
      rebuild: {
        beforeComplete: async () => {
          if (once) return;
          once = true;
          const own = indexNamed().filter((f) => f.startsWith(`${INDEX_FILE}.rebuild-`) && !f.includes("0190f0f0"));
          await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester", { includeDerived: true });
          ownDuring = indexNamed().filter((f) => own.includes(f));
          // R871: right after the destruction the live index finds nothing and holds no byte of it.
          expect(found(WORD)).toEqual([]);
          expect((await rawIndexBytes()).includes(WORD)).toBe(false);
          expect(ownDuring.length).toBeGreaterThan(0);
          expect(ownDuring).toEqual(own);
          expect(indexNamed().some((f) => f.includes("0190f0f0") || f.includes(".corrupt-"))).toBe(false);
        },
      },
    });
    expect(once).toBe(true);
    expect(r?.errors).toEqual([]);
    expect(found(WORD)).toEqual([]);
    expect(found("harbour")).toEqual([sf.source.id]);
    expect(indexNamed().filter((f) => f.startsWith(`${INDEX_FILE}.rebuild-`))).toEqual([]);
    expect((await rawIndexBytes()).includes(WORD)).toBe(false);
  });
});

describe("FR-833 second follow-up (R871): a rebuild pass that a destruction overtakes never becomes the index", () => {
  async function sources(n: number, word = (i: number) => `zarquentil${"abcdefgh"[i]}x`) {
    const p = await makeProject(kit, GOV(false));
    const out: SourceFile[] = [];
    for (let i = 0; i < n; i++) {
      const sf = await rawSource(p);
      await derived(p, sf, "ocr-text", "txt", `${word(i)} harbour ledger`);
      expect(found(word(i))).toEqual([sf.source.id]);
      out.push(sf);
    }
    return { p, list: out, words: out.map((_, i) => word(i)) };
  }
  /** The live index finds none of `words` and its three files hold no byte of them (`searchable`: the handle is open). */
  async function clean(words: string[], searchable = true) {
    if (searchable) for (const w of words) expect(found(w), w).toEqual([]);
    const raw = await rawIndexBytes();
    for (const w of words) expect(raw.includes(w), `bytes: ${w}`).toBe(false);
  }
  const own = () => readdirSync(kit.lib.root).filter((f) => f.startsWith(`${INDEX_FILE}.rebuild-`) && !/-(wal|shm|journal)$/.test(f));

  it("a destruction inside the pass: the pass's file is destroyed (overwritten), never put in place; a second pass builds; no word at any step", async () => {
    rebuildSeams.discardWaitMs = 100; // the seam holds the pass while it awaits the destruction (FR-833 round 28, G4)
    const { p, list, words } = await sources(1);
    let outside = -1;
    let passes = 0;
    const seen: string[] = [];
    const r = await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, {
      force: true,
      rebuild: {
        beforeComplete: async () => {
          passes++;
          seen.push(`complete-${passes}`);
          if (passes === 1) {
            const mine = own();
            expect(mine).toHaveLength(1);
            outside = holdOpen(join(kit.lib.root, mine[0]!));
            await destroyRaw(kit.repo, p.id, [list[0]!.assets[0]!.id], "tester", { includeDerived: true });
          }
          await clean(words);
        },
        beforeRename: async () => {
          seen.push(`rename-${passes}`);
          await clean(words);
        },
        afterClose: async () => {
          seen.push(`closed-${passes}`);
          await clean(words, false);
        },
      },
    });
    // The first pass ended at its check (no close, no rename): stopped by the destruction at the check after this seam
    // (R880), it never reached its rename seam either; the second put its file in place.
    expect(seen).toEqual(["complete-1", "complete-2", "rename-2", "closed-2"]);
    expect(r).not.toHaveProperty("overtaken");
    await clean(words);
    expect(found("harbour")).toEqual([list[0]!.source.id]);
    expect(own()).toEqual([]);
    const bytes = readHeld(outside);
    expect(bytes.length).toBeGreaterThan(0);
    expect(bytes.every((b) => b === 0)).toBe(true);
    expect(getMeta(handle.db, "needsRebuild")).toBeUndefined();
  });

  it("the other order: a destruction committed during the swap re-indexes into the new file once it is in place; no word when it returns, nor after", async () => {
    const { p, list, words } = await sources(1);
    let committed!: () => void;
    const commit = new Promise<void>((r) => (committed = r));
    rebuildSeams.onOvertaken = () => committed();
    let asked!: () => void;
    const reindexing = new Promise<void>((r) => (asked = r));
    rebuildSeams.onSwapWait = () => asked();
    let pending: Promise<void> | undefined;
    let after: { found: string[]; bytes: boolean } | undefined;
    let passes = 0;
    try {
      await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, {
        force: true,
        rebuild: {
          beforeComplete: () => {
            passes++;
          },
          afterClose: async () => {
            if (passes !== 1) return;
            // The pass has checked its mark and closed the live index: the destruction commits now, mid-swap.
            pending = destroyRaw(kit.repo, p.id, [list[0]!.assets[0]!.id], "tester", { includeDerived: true }).then(async () => {
              after = { found: found(words[0]!), bytes: (await rawIndexBytes()).includes(words[0]!) };
            });
            await commit;
            await reindexing; // its re-index has started: it must wait for this swap
          },
        },
      });
      await pending;
    } finally {
      rebuildSeams.onOvertaken = undefined;
      rebuildSeams.onSwapWait = undefined;
    }
    expect(kit.repo.indexErrors).toEqual([]);
    expect(after).toEqual({ found: [], bytes: false });
    await clean(words);
    expect(found("harbour")).toEqual([list[0]!.source.id]);
  });

  it("overtaken on every pass up to the limit: the old index stays in place, still marked, with no destroyed word", async () => {
    const { p, list, words } = await sources(3);
    let passes = 0;
    // Each destruction, and the check made when it returns (the live index holds none of the words destroyed so far).
    const returned: Promise<void>[] = [];
    const r = await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, {
      force: true,
      rebuild: {
        beforeComplete: async (signal: AbortSignal) => {
          const k = passes + 1;
          const destruction = destroyRaw(kit.repo, p.id, [list[passes]!.assets[0]!.id], "tester", { includeDerived: true });
          returned.push(destruction.then(() => clean(words.slice(0, k))));
          passes++;
          // As a busy pass meets its next check (R880): the destruction stops this pass, which then ends as overtaken.
          await Promise.race([destruction, new Promise<void>((res) => (signal.aborted ? res() : signal.addEventListener("abort", () => res(), { once: true })))]);
        },
      },
    });
    await Promise.all(returned);
    expect(returned).toHaveLength(3);
    expect(passes).toBe(3);
    expect(r).toMatchObject({ overtaken: true });
    expect(getMeta(handle.db, "needsRebuild")).toBe("forced");
    expect(own()).toEqual([]);
    await clean(words);
    expect(found("harbour").sort()).toEqual(list.map((x) => x.source.id).sort());
  });
});

describe("FR-833 follow-up (R868 4): the destroyed-text mark does not make search answers incomplete", () => {
  it("marked destroyed-text: no incomplete flag, the index is not partial; marked annotations: incomplete as before", async () => {
    const { indexIsPartial } = await import("./rebuild.js");
    const p = await makeProject(kit, GOV(false));
    await rawSource(p);
    setMeta(handle.db, "needsRebuild", "destroyed-text");
    expect(search(handle.db, { text: "harbour" })).not.toHaveProperty("incomplete");
    expect(search(handle.db, {})).not.toHaveProperty("incomplete");
    expect(indexIsPartial(handle.db)).toBe(false);
    setMeta(handle.db, "needsRebuild", "annotations");
    expect(search(handle.db, { text: "harbour" }).incomplete).toBe(true);
    expect(indexIsPartial(handle.db)).toBe(false);
  });
});
