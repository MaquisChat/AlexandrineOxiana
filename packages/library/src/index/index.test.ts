import { appendFile, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { newId, type Annotation, type Provenance, type SourceDraft } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { backupProject, restoreBackup } from "../export/backup.js";
import { createLibrary, type Library } from "../library.js";
import { ReadOnlyLibraryError, type Repo } from "../repo/index.js";
import { importChange } from "../repo/repo.js";
import { openTestRepo } from "../repo/testing.js";
import {
  INDEX_FILE,
  IndexHandle,
  createIndexSink,
  findSourceBy,
  getMeta,
  indexSource,
  isIndexStale,
  openIndex,
  openIndexChecked,
  rebuildIndex,
  rebuildIndexIfNeeded,
  search,
} from "./index.js";
import { changeLogReads, newestProjectChangeId } from "./changes.js";
import { indexProjectEntities, openIndexAt, purgeProject } from "./db.js";
import { indexUnlockedProject } from "./sink.js";
import { stripVtt } from "./load.js";
import { ANNOTATION_CHUNK_BYTES, ANNOTATION_INDEX_BYTES, annotationChunks, buildMatchQuery, cjkBigrams } from "./text.js";

const NOW = "2026-11-09T14:30:00.000Z";
const OPEN_GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
`;
const STRICT_GOV = `captureMethods: [manual_upload, downloader]
`;

let tmp: string;
let lib: Library;
let ring: KeyRing;
let repo: Repo;
let handle: IndexHandle;
let pdf: string;

function deps(): Deps {
  return {
    clock: () => new Date(NOW),
    deviceId: "dev-A",
    hostname: "host-A",
    pid: process.pid,
    isPidAlive: () => true,
    appConfigDir: join(tmp, "config"),
    settleMs: 0,
    setInterval: () => ({}),
    clearInterval: () => {},
  };
}

function draft(title: string | Array<{ lang: string; kind: "original" | "translated" | "romanized"; value: string }>, over: Partial<SourceDraft> = {}): SourceDraft {
  const variants = typeof title === "string" ? [{ lang: "en", kind: "original" as const, value: title }] : title;
  return {
    projectIds: [],
    type: "article-journal",
    title: { variants },
    creators: [{ family: "Smith", given: "Jane", role: "author" }],
    issued: "2025",
    identifiers: {},
    caseAttributes: {},
    availability: { status: "available" },
    collectionIds: [],
    tagIds: [],
    participantIds: [],
    ...over,
  };
}

function prov(over: Partial<Provenance> = {}): Provenance {
  return {
    captureMethod: "manual_upload",
    capturedAt: NOW,
    tool: { name: "ao", version: "0.0.0" },
    fileHashes: {},
    legal: { status: "public" },
    identifiable: false,
    ...over,
  };
}

const files = () => [{ path: pdf, role: "original" as const, handling: "copy" as const }];

async function mkRepo(withSink = true): Promise<Repo> {
  return openTestRepo(lib, ring, {
    clock: () => new Date(NOW),
    tz: "UTC",
    actor: "tester",
    scryptN: 2 ** 10,
    ...(withSink ? { index: createIndexSink(handle, { root: lib.root, keyRing: ring }) } : {}),
  });
}

async function openProject(name = "P"): Promise<string> {
  return (await repo.createProject({ name, governanceYaml: OPEN_GOV, encryption: { enabled: false } })).project.id;
}

const ids = (r: { items: Array<{ id: string }> }) => r.items.map((i) => i.id).sort();

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-index-"));
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  pdf = join(tmp, "input.pdf");
  await writeFile(pdf, Buffer.from("%PDF-1.7\nhello\n%%EOF\n"));
  handle = new IndexHandle(lib.root);
  repo = await mkRepo();
});

afterEach(async () => {
  try {
    handle.close();
  } catch {
    // already closed
  }
  await lib.close();
  ring.clear();
  await rm(tmp, { recursive: true, force: true });
});


describe("schema", () => {
  it("uses WAL, records the latest schemaVersion and creates the required tables", () => {
    expect(handle.db.pragma("journal_mode", { simple: true })).toBe("wal");
    expect(getMeta(handle.db, "schemaVersion")).toBe("6");
    const names = (handle.db.prepare("SELECT name FROM sqlite_master").all() as Array<{ name: string }>).map((r) => r.name);
    for (const t of [
      "projects", "sources", "assets", "source_collections", "source_tags",
      "review_items", "jobs", "meta", "source_text", "source_hashes", "comment_text", "comment_chunks",
    ]) expect(names).toContain(t);
    expect(names).not.toContain("import_batches"); // never written; dropped by migration 0003
    // written only by a whole rebuild and read by nothing; dropped by migration 0006 (FR-1108 (2))
    for (const t of ["collections", "tags", "participants", "sessions", "consents"]) expect(names).not.toContain(t);
    // reopening does not re-run migrations
    handle.reopen();
    expect(getMeta(handle.db, "schemaVersion")).toBe("6");
  });
});

describe("search", () => {
  it("finds a Spanish source by its English translated title, and Café by cafe", async () => {
    const pid = await openProject();
    const es = await repo.createSource(
      pid,
      draft([
        { lang: "es", kind: "original", value: "Cocina familiar y memoria" },
        { lang: "en", kind: "translated", value: "Family cooking and memory" },
      ]),
      files(),
      { provenance: prov() },
    );
    const cafe = await repo.createSource(pid, draft("Un Café en Madrid"), files(), { provenance: prov() });
    const r = search(handle.db, { text: "cooking" });
    expect(ids(r)).toEqual([es.source.id]);
    expect(r.items[0]!.title).toBe("Cocina familiar y memoria");
    expect(r.items[0]).toMatchObject({ projectId: pid, type: "article-journal", issuedYear: "2025", locked: false, needsReview: false });
    expect(search(handle.db, { text: "cafe" }).items.map((i) => i.id)).toEqual([cafe.source.id]);
    expect(search(handle.db, { text: "CAFÉ" }).total).toBe(1);
    expect(search(handle.db, { text: "fam" }).total).toBe(1); // prefix
    expect(search(handle.db, { text: "memory madrid" }).total).toBe(0); // AND
    expect(search(handle.db, { text: "Smith" }).total).toBe(2); // creators
  });

  it("filters by project, type, collection, tags; empty text is filter-only; paging", async () => {
    const p1 = await openProject("One");
    const p2 = await openProject("Two");
    const a = await repo.createSource(p1, draft("Alpha"), files(), { provenance: prov() });
    const b = await repo.createSource(p1, draft("Beta", { type: "book" }), files(), { provenance: prov() });
    const c = await repo.createSource(p2, draft("Gamma"), files(), { provenance: prov() });
    const col = await repo.createCollection(p1, "Col");
    const t1 = await repo.createTag(p1, "t1");
    const t2 = await repo.createTag(p1, "t2");
    await repo.setMembership(p1, a.source.id, { collectionIds: [col.id], tagIds: [t1.id, t2.id] });
    await repo.setMembership(p1, b.source.id, { tagIds: [t1.id] });

    expect(search(handle.db, {}).total).toBe(3);
    expect(search(handle.db, { text: "   " }).total).toBe(3);
    expect(ids(search(handle.db, { projectId: p1 }))).toEqual([a.source.id, b.source.id].sort());
    expect(ids(search(handle.db, { types: ["book"] }))).toEqual([b.source.id]);
    expect(ids(search(handle.db, { collectionId: col.id }))).toEqual([a.source.id]);
    expect(ids(search(handle.db, { tagIds: [t1.id] }))).toEqual([a.source.id, b.source.id].sort());
    expect(ids(search(handle.db, { tagIds: [t1.id, t2.id] }))).toEqual([a.source.id]);
    expect(ids(search(handle.db, { text: "gamma", projectId: p1 }))).toEqual([]);
    expect(ids(search(handle.db, { text: "gamma", projectId: p2 }))).toEqual([c.source.id]);
    const page = search(handle.db, { limit: 2, offset: 0 });
    expect(page.total).toBe(3);
    expect(page.items).toHaveLength(2);
    expect(search(handle.db, { limit: 2, offset: 2 }).items).toHaveLength(1);
  });

  it("a metadata re-index clears extracted text that no live text file of the source holds (FR-833, R863 2 b)", async () => {
    const pid = await openProject();
    const sf = await repo.createSource(pid, draft("Plain title"), files(), { provenance: prov() });
    // indexSource with extracted text, then a metadata edit without it: the source has no live text file, so the
    // indexed text is cleared, never kept (keeping it is only for a live text file that cannot be read at the moment:
    // destroyed-text.test.ts).
    indexSource(handle.db, sf, "the quick brown fox");
    expect(search(handle.db, { text: "fox" }).total).toBe(1);
    await repo.updateSource(pid, sf.source.id, { publisher: "X" });
    expect(search(handle.db, { text: "fox" }).total).toBe(0);
    expect(search(handle.db, { text: "plain title" }).total).toBe(1);
  });

  it("is safe against FTS5 syntax in user text", async () => {
    const pid = await openProject();
    const a = await repo.createSource(pid, draft("Near and far: a study"), files(), { provenance: prov() });
    await repo.createSource(pid, draft("Something else"), files(), { provenance: prov() });
    const nasty = [
      '"', '""', '"unterminated', "*", "**", "NEAR", "NEAR(a b)", "a NEAR/2 b", "AND", "OR", "NOT", "a OR b", "-far", "far -study",
      "title:foo", "cjk_bigrams:x", "{title_all}:x", "(", ")", "(((", "^far", "far*", "'; DROP TABLE sources; --", "\\", "\u0000", "a\"b",
    ];
    for (const text of nasty) expect(() => search(handle.db, { text }), JSON.stringify(text)).not.toThrow();
    // user text is data: '-far' means the word far, "NEAR" the word near, "*" matches nothing special
    expect(ids(search(handle.db, { text: "-far" }))).toEqual([a.source.id]);
    expect(ids(search(handle.db, { text: "NEAR" }))).toEqual([a.source.id]);
    expect(ids(search(handle.db, { text: '"near" far' }))).toEqual([a.source.id]);
    expect(search(handle.db, { text: "*" }).total).toBe(2); // nothing searchable: filter-only
    expect(search(handle.db, { text: "title:foo" }).total).toBe(0); // 'title' and 'foo' are plain words
    expect(search(handle.db, { text: "far OR nothing" }).total).toBe(0); // OR is a word, not an operator
    expect(buildMatchQuery('x" OR "y')).toBe('"x"* AND "OR"* AND "y"*');
  });

  it("finds CJK text through character bigrams", async () => {
    const pid = await openProject();
    const jp = await repo.createSource(pid, draft([{ lang: "ja", kind: "original", value: "家庭料理の記憶" }]), files(), { provenance: prov() });
    await repo.createSource(pid, draft("English only"), files(), { provenance: prov() });
    expect(ids(search(handle.db, { text: "料理" }))).toEqual([jp.source.id]);
    expect(ids(search(handle.db, { text: "家庭料理の記憶" }))).toEqual([jp.source.id]);
    expect(ids(search(handle.db, { text: "憶" }))).toEqual([jp.source.id]); // last character
    expect(ids(search(handle.db, { text: "料" }))).toEqual([jp.source.id]); // single char
    expect(search(handle.db, { text: "料記" }).total).toBe(0); // not adjacent
    expect(search(handle.db, { text: "料理 english" }).total).toBe(0);
    expect(cjkBigrams("家庭料理の記憶 abc")).toBe("家庭 庭料 料理 理の の記 記憶 憶");
    expect(buildMatchQuery("料理")).toBe('cjk_bigrams : "料理"');
  });
});

describe("rebuildIndex", () => {
  async function seed() {
    const pid = await openProject();
    const a = await repo.createSource(
      pid,
      draft([
        { lang: "es", kind: "original", value: "Cocina familiar" },
        { lang: "en", kind: "translated", value: "Family cooking" },
      ]),
      files(),
      { provenance: prov() },
    );
    const b = await repo.createSource(pid, draft("Un Café"), files(), { provenance: prov() });
    return { pid, a, b };
  }

  it("rebuilding after deleting library.sqlite gives the same results", async () => {
    await seed();
    const queries = [{ text: "cooking" }, { text: "cafe" }, {}, { types: ["article-journal" as const] }];
    const before = queries.map((q) => search(handle.db, q));
    handle.close();
    for (const s of ["", "-wal", "-shm"]) await rm(join(lib.root, INDEX_FILE + s), { force: true });
    const progress: Array<[number, number]> = [];
    const res = await rebuildIndex(handle, ring, lib, (d, t) => progress.push([d, t]));
    expect(res).toEqual({ indexed: 2, lockedProjects: [], errors: [] });
    expect(progress.at(-1)).toEqual([2, 2]);
    expect(queries.map((q) => search(handle.db, q))).toEqual(before);
    expect((await readdir(lib.root)).filter((f) => f.includes("rebuild"))).toEqual([]);
    expect(await isIndexStale(lib.root, handle.db, ring)).toBe(false);
  });

  it("reports a corrupt source.json and indexes the others", async () => {
    const { pid, a } = await seed();
    const bad = await repo.createSource(pid, draft("Broken one"), files(), { provenance: prov() });
    await writeFile(join(lib.root, bad.source.folder, "source.json"), "{ not json");
    const res = await rebuildIndex(handle, ring, lib);
    expect(res.indexed).toBe(2);
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]!.folder).toBe(bad.source.folder);
    expect(res.errors[0]!.message).toBeTruthy();
    expect(search(handle.db, { text: "cooking" }).items.map((i) => i.id)).toEqual([a.source.id]);
    expect(search(handle.db, { text: "broken" }).total).toBe(0);
  });

  it("FR-792: a source folder whose name begins with a dot is found by search after a rebuild, as the repo loads it; the app's own staging folder is still skipped", async () => {
    const { pid, b } = await seed();
    const sources = join(lib.root, b.source.folder, "..");
    const projectRel = b.source.folder.slice(0, b.source.folder.lastIndexOf("/Sources/"));
    // Made by hand (or by an early version): the folder renamed to begin with a dot, its record saying so.
    const handMade = `${projectRel}/Sources/.hand-made`;
    await rename(join(lib.root, b.source.folder), join(lib.root, handMade));
    const sj = JSON.parse(await readFile(join(lib.root, handMade, "source.json"), "utf8")) as { source: { folder: string } };
    sj.source.folder = handMade;
    await writeFile(join(lib.root, handMade, "source.json"), JSON.stringify(sj));
    // The app's own staging folder, holding a valid record of another source: never read as a source.
    const staged = await repo.createSource(pid, draft("Staged tamarind"), files(), { provenance: prov() });
    await rename(join(lib.root, staged.source.folder), join(sources, ".creating-0123"));
    // The Finder's own file in Sources/: not a source folder, and not an error.
    await writeFile(join(sources, ".DS_Store"), "the Finder's own file\n");

    // The repo, opened again, loads the dotted source.
    const again = await mkRepo(false);
    expect((await again.getSource(pid, b.source.id)).source.title.variants[0]!.value).toBe("Un Café");
    const res = await rebuildIndex(handle, ring, lib);
    expect(res).toEqual({ indexed: 2, lockedProjects: [], errors: [] });
    expect(ids(search(handle.db, { text: "cafe" }))).toEqual([b.source.id]);
    expect(search(handle.db, { text: "tamarind" }).total).toBe(0);
  });

  it("refuses to rebuild a read-only library", async () => {
    await expect(rebuildIndex(handle, ring, { mode: "read-only", readOnlyReason: "offline" })).rejects.toBeInstanceOf(
      ReadOnlyLibraryError,
    );
  });

  it("a crash before the rename leaves the old database intact; the next rebuild cleans up", async () => {
    await seed();
    const before = search(handle.db, { text: "cooking" });
    handle.close();
    const oldBytes = await readFile(join(lib.root, INDEX_FILE));
    await expect(
      rebuildIndex(handle, ring, lib, undefined, {
        beforeRename: () => {
          throw new Error("power cut");
        },
      }),
    ).rejects.toThrow("power cut");
    expect(await readFile(join(lib.root, INDEX_FILE))).toEqual(oldBytes);
    expect((await readdir(lib.root)).filter((f) => f.includes("rebuild"))).toEqual([]);
    expect(search(handle.db, { text: "cooking" })).toEqual(before);

    // a hard kill leaves the temp file behind; the old DB still works and the next rebuild removes it
    await writeFile(join(lib.root, `${INDEX_FILE}.rebuild-dead`), "garbage");
    await rebuildIndex(handle, ring, lib);
    expect((await readdir(lib.root)).filter((f) => f.includes("rebuild"))).toEqual([]);
    expect(search(handle.db, { text: "cooking" })).toEqual(before);
  });

  it("a failure while building (progress callback throws) leaves the old database intact", async () => {
    await seed();
    handle.close();
    const oldBytes = await readFile(join(lib.root, INDEX_FILE));
    await expect(
      rebuildIndex(handle, ring, lib, (d) => {
        if (d === 1) throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await readFile(join(lib.root, INDEX_FILE))).toEqual(oldBytes);
    expect((await readdir(lib.root)).filter((f) => f.includes("rebuild"))).toEqual([]);
  });

  it("indexes a locked project from the manifest only: type and year, no titles, no text", async () => {
    const created = await repo.createProject({ name: "Secret", governanceYaml: STRICT_GOV, encryption: { enabled: true, passphrase: "pw" } });
    const pid = created.project.id;
    const sf = await repo.createSource(pid, draft("Very identifying title", { type: "interview" }), files(), {
      provenance: prov({ identifiable: true, legal: { status: "consented", basis: "consent form" } }),
    });
    expect(search(handle.db, { text: "identifying" }).total).toBe(1); // unlocked: indexed
    repo.lockProject(pid);
    const res = await rebuildIndex(handle, ring, lib);
    expect(res.lockedProjects).toEqual([pid]);
    expect(res.indexed).toBe(1);
    expect(search(handle.db, { text: "identifying" }).total).toBe(0);
    const rows = search(handle.db, { projectId: pid }).items;
    expect(rows).toEqual([
      { id: sf.source.id, projectId: pid, type: "interview", title: "", creatorsText: "", issuedYear: "2025", folder: sf.source.folder, needsReview: false, locked: true },
    ]);
    // nothing identifying anywhere in the database file
    const raw = (await readFile(join(lib.root, INDEX_FILE))).toString("latin1");
    // (the folder name, taken from the plaintext manifest, is the only place a title can appear)
    expect(handle.db.prepare("SELECT COUNT(*) AS n FROM source_text").get()).toEqual({ n: 0 });
    expect(raw).not.toContain("Smith");
    // unlocking and rebuilding indexes it fully
    await repo.unlockProject(pid, "pw");
    const res2 = await rebuildIndex(handle, ring, lib);
    expect(res2.lockedProjects).toEqual([]);
    expect(search(handle.db, { text: "identifying" }).items[0]).toMatchObject({ id: sf.source.id, locked: false, title: "Very identifying title" });
  });
});

describe("a copy restored with the passphrase while its project is locked (Task 50b, I1)", () => {
  it("is indexed as any locked project is: from its manifest only, nothing identifying; unlocking it indexes it fully", async () => {
    const created = await repo.createProject({ name: "Secret", governanceYaml: STRICT_GOV, encryption: { enabled: true, passphrase: "pw" } });
    const pid = created.project.id;
    await repo.createSource(pid, draft("Very identifying title", { type: "interview" }), files(), {
      provenance: prov({ identifiable: true, legal: { status: "consented", basis: "consent form" } }),
    });
    const b = await backupProject(repo, pid);
    repo.lockProject(pid);
    const r = await restoreBackup(repo, b.path, { passphrase: "pw" });
    expect(repo.indexErrors).toEqual([]);
    // The restore unlocked nothing: no title of either project can be found.
    expect(search(handle.db, { text: "identifying" }).total).toBe(0);
    expect(handle.db.prepare("SELECT COUNT(*) AS n FROM temp.t_sources").get()).toEqual({ n: 0 });
    const [sid] = repo.listSourceIds(r.projectId);
    const rows = search(handle.db, { projectId: r.projectId }).items;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: sid, projectId: r.projectId, type: "interview", title: "", creatorsText: "", issuedYear: "2025", needsReview: false, locked: true });
    expect(rows[0]!.folder.startsWith(`${r.folder}/`)).toBe(true);
    expect(handle.db.prepare("SELECT locked FROM projects WHERE id = ?").get(r.projectId)).toEqual({ locked: 1 });
    // Its change state is recorded as a locked project's is (by its manifest), so the copy alone does not make the index stale.
    expect((JSON.parse(getMeta(handle.db, "projectStamps")!) as Record<string, { mode: string }>)[r.projectId]!.mode).toBe("manifest");

    await repo.unlockProject(r.projectId, "pw");
    expect(repo.indexErrors).toEqual([]);
    expect(search(handle.db, { text: "identifying", projectId: r.projectId }).items[0]).toMatchObject({ id: sid, locked: false, title: "Very identifying title" });
  });
});

describe("isIndexStale", () => {
  it("is true after an extra change is appended to the change log", async () => {
    const pid = await openProject();
    await repo.createSource(pid, draft("A"), files(), { provenance: prov() });
    await rebuildIndex(handle, ring, lib);
    expect(await isIndexStale(lib.root, handle.db, ring)).toBe(false);
    const dir = join(lib.root, "Projects", "P", "changes");
    const file = (await readdir(dir))[0]!;
    const change = { id: newId(), at: NOW, author: "x", device: "d", projectId: pid, entity: { type: "source", id: newId() }, op: "delete" };
    await appendFile(join(dir, file), `${JSON.stringify(change)}\n`);
    expect(await isIndexStale(lib.root, handle.db, ring)).toBe(true);
  });

  it("is true for a fresh database with nothing recorded", async () => {
    await openProject();
    const fresh = openIndex(tmp);
    expect(await isIndexStale(lib.root, fresh, ring)).toBe(true);
    fresh.close();
  });

  it("reads sealed change lines of an unlocked encrypted project; locked ones compare by manifest mtime", async () => {
    const created = await repo.createProject({ name: "Secret", governanceYaml: STRICT_GOV, encryption: { enabled: true, passphrase: "pw" } });
    const pid = created.project.id;
    await repo.createSource(pid, draft("S"), files(), { provenance: prov({ identifiable: true, legal: { status: "consented", basis: "consent form" } }) });
    await rebuildIndex(handle, ring, lib);
    expect(await isIndexStale(lib.root, handle.db, ring)).toBe(false);
    const stamps = JSON.parse(getMeta(handle.db, "projectStamps")!) as Record<string, { mode: string; id?: string }>;
    expect(stamps[pid]!.mode).toBe("changes");
    expect(getMeta(handle.db, "lastChangeId")).toBe(stamps[pid]!.id);

    // a sealed line written by a later (unindexed) change is noticed while the key is in the ring
    // a change made by something that does not feed the index (no sink)
    const plain = await mkRepo(false);
    const another = await plain.updateSource(pid, plain.listSourceIds(pid)[0]!, { publisher: "Q" });
    expect(another.source.publisher).toBe("Q");
    expect(await isIndexStale(lib.root, handle.db, ring)).toBe(true);
    await rebuildIndex(handle, ring, lib);
    expect(await isIndexStale(lib.root, handle.db, ring)).toBe(false);

    // lock: the project's stamp mode changes; the kept stamp holds the manifest's time and stands for the locked
    // project (FR-1108 (4)), though it is not the very stamp read now; after a rebuild, by mtime alone
    repo.lockProject(pid);
    expect(await isIndexStale(lib.root, handle.db, ring)).toBe(false);
    expect(await isIndexStale(lib.root, handle.db, ring, true)).toBe(true);
    await rebuildIndex(handle, ring, lib);
    expect(await isIndexStale(lib.root, handle.db, ring, true)).toBe(false);
    expect(await isIndexStale(lib.root, handle.db, ring)).toBe(false);
    const manifest = join(lib.root, "Projects", "Secret", "manifest.json");
    const st = await stat(manifest);
    await utimes(manifest, st.atime, new Date(st.mtimeMs + 5000));
    expect(await isIndexStale(lib.root, handle.db, ring)).toBe(true);
  });
});

describe("IndexSink through openRepo", () => {
  it("keeps the index (and its freshness) current across mutations", async () => {
    const pid = await openProject();
    expect(repo.indexErrors).toEqual([]);
    const sf = await repo.createSource(pid, draft("Original words"), files(), { provenance: prov() });
    expect(search(handle.db, { text: "original" }).total).toBe(1);
    expect(handle.db.prepare("SELECT name FROM projects").all()).toEqual([{ name: "P" }]);
    expect(await isIndexStale(lib.root, handle.db, ring)).toBe(false);

    await repo.updateSource(pid, sf.source.id, {
      title: { variants: [{ lang: "en", kind: "original", value: "Changed phrase" }] },
    });
    expect(search(handle.db, { text: "original" }).total).toBe(0);
    expect(search(handle.db, { text: "changed" }).total).toBe(1);
    expect(await isIndexStale(lib.root, handle.db, ring)).toBe(false);

    const tag = await repo.createTag(pid, "x");
    await repo.setMembership(pid, sf.source.id, { tagIds: [tag.id] });
    expect(search(handle.db, { tagIds: [tag.id] }).total).toBe(1);

    await repo.deleteSource(pid, sf.source.id);
    expect(search(handle.db, {}).total).toBe(0);
    expect(search(handle.db, { text: "changed" }).total).toBe(0);
    expect(handle.db.prepare("SELECT COUNT(*) AS n FROM assets").get()).toEqual({ n: 0 });
    expect(repo.indexErrors).toEqual([]);
    expect(await isIndexStale(lib.root, handle.db, ring)).toBe(false);
  });
});

describe("findSourceBy", () => {
  it("finds by platform post, DOI, ISBN (10 or 13) and sha256", async () => {
    const pid = await openProject();
    const hash = "a".repeat(64);
    const yt = await repo.createSource(
      pid,
      draft("Video", { type: "video", identifiers: { platform: "youtube", platformPostId: "abc123" } }),
      files(),
      { provenance: prov({ fileHashes: { "x.mp4": hash } }) },
    );
    const art = await repo.createSource(pid, draft("Article", { identifiers: { doi: "10.1000/XYZ.1" } }), files(), { provenance: prov() });
    const book = await repo.createSource(pid, draft("Book", { type: "book", identifiers: { isbn: ["0-306-40615-2"] } }), files(), { provenance: prov() });
    const rid = (r: Array<{ id: string }>) => r.map((x) => x.id);

    expect(rid(findSourceBy(handle.db, { platform: "youtube", postId: "abc123" }))).toEqual([yt.source.id]);
    expect(findSourceBy(handle.db, { platform: "instagram", postId: "abc123" })).toEqual([]);
    expect(rid(findSourceBy(handle.db, { doi: "https://doi.org/10.1000/xyz.1" }))).toEqual([art.source.id]);
    expect(rid(findSourceBy(handle.db, { doi: "10.1000/XYZ.1" }))).toEqual([art.source.id]);
    expect(findSourceBy(handle.db, { doi: "10.1/none" })).toEqual([]);
    expect(rid(findSourceBy(handle.db, { isbn: "9780306406157" }))).toEqual([book.source.id]);
    expect(rid(findSourceBy(handle.db, { isbn: "0306406152" }))).toEqual([book.source.id]);
    expect(rid(findSourceBy(handle.db, { isbn: "978-0-306-40615-7" }))).toEqual([book.source.id]);
    expect(findSourceBy(handle.db, { isbn: "garbage" })).toEqual([]);
    expect(rid(findSourceBy(handle.db, { sha256: hash }))).toEqual([yt.source.id]);
    // asset hashes (the stored original file) match too
    const assetHash = yt.assets[0]!.sha256;
    expect(rid(findSourceBy(handle.db, { sha256: assetHash }))).toContain(yt.source.id);
    expect(findSourceBy(handle.db, { sha256: "b".repeat(64) })).toEqual([]);
    const idx = (handle.db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all() as Array<{ name: string }>).map((r) => r.name);
    expect(idx).toEqual(expect.arrayContaining(["sources_platform_post", "sources_doi", "sources_isbn13", "source_hashes_sha256"]));
  });
});

const SECRET_GOV_LEGAL = { status: "consented" as const, basis: "consent form" };

async function rawIndexBytes(): Promise<string> {
  let out = "";
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      out += (await readFile(join(lib.root, INDEX_FILE + suffix))).toString("latin1");
    } catch {
      // side file absent
    }
  }
  return out;
}

describe("R30: encrypted content stays out of the persistent database", () => {
  it("indexes in memory only, purges on lock, and finds the source again after unlock", async () => {
    const created = await repo.createProject({ name: "Secret", governanceYaml: STRICT_GOV, encryption: { enabled: true, passphrase: "pw" } });
    const pid = created.project.id;
    const extra = join(tmp, "ocr.txt");
    await writeFile(extra, "zzquuxtranscript distinctive body text");
    const sf = await repo.createSource(
      pid,
      draft("Wolfsbane Interview Qxzv", {
        type: "interview",
        creators: [{ family: "Zzyzxfamily", given: "Pelagia", role: "interviewee" }],
        identifiers: { doi: "10.9999/secret-doi", isbn: ["9780306406157"], platform: "other", platformPostId: "secretpost" },
      }),
      files(),
      { provenance: prov({ identifiable: true, legal: SECRET_GOV_LEGAL, fileHashes: { "a.mp3": "c".repeat(64) } }) },
    );
    await repo.addDerivedAsset(pid, sf.source.id, {
      fromPath: extra, kind: "ocr-text", tool: "t", ext: "txt",
      derivation: { parents: [], operation: "ocr", provider: "local", ranAt: "local", params: {}, at: NOW, triggeredBy: "tester" },
    });
    const col = await repo.createCollection(pid, "Qcollectionname");
    expect(col.name).toBe("Qcollectionname");

    // everything is searchable while unlocked, by every key
    expect(search(handle.db, { text: "Wolfsbane" }).items[0]).toMatchObject({ id: sf.source.id, locked: false, title: "Wolfsbane Interview Qxzv" });
    expect(search(handle.db, { text: "Zzyzxfamily" }).total).toBe(1);
    expect(search(handle.db, { text: "zzquuxtranscript" }).total).toBe(1);
    expect(findSourceBy(handle.db, { doi: "10.9999/secret-doi" })).toHaveLength(1);
    expect(findSourceBy(handle.db, { isbn: "9780306406157" })).toHaveLength(1);
    expect(findSourceBy(handle.db, { platform: "other", postId: "secretpost" })).toHaveLength(1);
    expect(findSourceBy(handle.db, { sha256: "c".repeat(64) })).toHaveLength(1);

    const secrets = ["Wolfsbane", "Zzyzxfamily", "Pelagia", "zzquuxtranscript", "secret-doi", "secretpost", "Qcollectionname", "c".repeat(64)];
    // while unlocked the persistent file already holds none of it (it is in memory only)
    handle.db.pragma("wal_checkpoint(TRUNCATE)");
    let raw = await rawIndexBytes();
    // folder names come from the plaintext manifest; mask them before looking for the title
    raw = raw.split(sf.source.folder).join("<folder>");
    for (const x of secrets) expect(raw, x).not.toContain(x);

    repo.lockProject(pid);
    handle.db.pragma("wal_checkpoint(TRUNCATE)");
    raw = (await rawIndexBytes()).split(sf.source.folder).join("<folder>");
    for (const x of secrets) expect(raw, x).not.toContain(x);
    expect(search(handle.db, { text: "Wolfsbane" }).total).toBe(0);
    expect(search(handle.db, { text: "zzquuxtranscript" }).total).toBe(0);
    expect(findSourceBy(handle.db, { doi: "10.9999/secret-doi" })).toEqual([]);
    expect(findSourceBy(handle.db, { sha256: "c".repeat(64) })).toEqual([]);
    expect(handle.db.prepare("SELECT COUNT(*) AS n FROM temp.t_sources").get()).toEqual({ n: 0 });
    expect(handle.db.prepare("SELECT COUNT(*) AS n FROM temp.t_collections").get()).toEqual({ n: 0 });
    // manifest-level row remains
    expect(search(handle.db, { projectId: pid }).items).toEqual([
      { id: sf.source.id, projectId: pid, type: "interview", title: "", creatorsText: "", issuedYear: "2025", folder: sf.source.folder, needsReview: false, locked: true },
    ]);

    await repo.unlockProject(pid, "pw");
    expect(repo.indexErrors).toEqual([]);
    expect(search(handle.db, { text: "Wolfsbane" }).items[0]).toMatchObject({ id: sf.source.id, locked: false });
    expect(search(handle.db, { text: "zzquuxtranscript" }).total).toBe(1);
    expect(findSourceBy(handle.db, { isbn: "9780306406157" })).toHaveLength(1);
    handle.db.pragma("wal_checkpoint(TRUNCATE)");
    raw = (await rawIndexBytes()).split(sf.source.folder).join("<folder>");
    for (const x of secrets) expect(raw, x).not.toContain(x);
  });

  it("a rebuild with the project unlocked keeps it searchable (in memory) and persists nothing sensitive", async () => {
    const pid = (await repo.createProject({ name: "Secret", governanceYaml: STRICT_GOV, encryption: { enabled: true, passphrase: "pw" } })).project.id;
    const sf = await repo.createSource(pid, draft("Rebuilt Wolfsbane"), files(), { provenance: prov({ identifiable: true, legal: SECRET_GOV_LEGAL }) });
    await rebuildIndex(handle, ring, lib);
    expect(search(handle.db, { text: "wolfsbane" }).items[0]).toMatchObject({ id: sf.source.id, locked: false });
    handle.db.pragma("wal_checkpoint(TRUNCATE)");
    const raw = (await rawIndexBytes()).split(sf.source.folder).join("<folder>");
    expect(raw).not.toContain("Wolfsbane");
  });
});

describe("review fixes", () => {
  it("I1: every valid ISBN is findable; invalid ones are skipped", async () => {
    const pid = await openProject();
    const b = await repo.createSource(
      pid,
      draft("Two editions", { type: "book", identifiers: { isbn: ["978-0-306-40615-7", "9780306406158", "0-306-40615-2", "0-19-852663-6"] } }),
      files(),
      { provenance: prov() },
    );
    expect(findSourceBy(handle.db, { isbn: "9780306406157" }).map((r) => r.id)).toEqual([b.source.id]);
    expect(findSourceBy(handle.db, { isbn: "0198526636" }).map((r) => r.id)).toEqual([b.source.id]); // the second, distinct ISBN
    expect(findSourceBy(handle.db, { isbn: "9780198526636" }).map((r) => r.id)).toEqual([b.source.id]);
    expect(findSourceBy(handle.db, { isbn: "9780306406158" })).toEqual([]); // bad check digit
    expect(handle.db.prepare("SELECT COUNT(*) AS n FROM source_isbns").get()).toEqual({ n: 2 });
  });

  it("I2: sink writes after a rebuild land in the new database, and no WAL is orphaned", async () => {
    const pid = await openProject();
    await repo.createSource(pid, draft("Before rebuild"), files(), { provenance: prov() });
    await rebuildIndex(handle, ring, lib);
    expect(handle.isOpen).toBe(true);
    await repo.createSource(pid, draft("After rebuild"), files(), { provenance: prov() });
    expect(search(handle.db, { text: "after" }).total).toBe(1);
    handle.close();
    expect((await readdir(lib.root)).filter((f) => f.startsWith(INDEX_FILE)).sort()).toEqual([INDEX_FILE]);
    const other = openIndexAt(join(lib.root, INDEX_FILE));
    expect(search(other, { text: "after" }).total).toBe(1);
    expect(search(other, { text: "before" }).total).toBe(1);
    other.close();
    handle.reopen();
  });

  it("I2: a checkpoint that cannot complete aborts the rebuild with the old database intact", async () => {
    const pid = await openProject();
    await repo.createSource(pid, draft("Keep me"), files(), { provenance: prov() });
    // a reader pinned to an old snapshot keeps the WAL from being truncated
    const reader = openIndexAt(join(lib.root, INDEX_FILE));
    reader.prepare("BEGIN").run();
    reader.prepare("SELECT COUNT(*) FROM meta").get();
    await repo.createSource(pid, draft("Written after the snapshot"), files(), { provenance: prov() });
    await expect(rebuildIndex(handle, ring, lib)).rejects.toThrow(/checkpoint/);
    reader.close();
    expect(handle.isOpen).toBe(true);
    expect(search(handle.db, { text: "snapshot" }).total).toBe(1);
    expect((await readdir(lib.root)).filter((f) => f.includes("rebuild"))).toEqual([]);
  });

  it("I3: a read-only library cannot rebuild and the index is untouched", async () => {
    const pid = await openProject();
    await repo.createSource(pid, draft("Stays"), files(), { provenance: prov() });
    await expect(rebuildIndex(handle, ring, { mode: "read-only", readOnlyReason: "offline" })).rejects.toBeInstanceOf(ReadOnlyLibraryError);
    expect(search(handle.db, { text: "stays" }).total).toBe(1);
  });

  it("I4: rebuild carries review_items over; jobs come from the journals (R31), never from old rows", async () => {
    const pid = await openProject();
    handle.db.prepare("INSERT INTO review_items VALUES ('r1', ?, NULL, NULL, 'import', 'pending', '{\"a\":1}', ?)").run(pid, NOW);
    handle.db.prepare("INSERT INTO jobs VALUES ('j1', ?, 'pdf.ocr', 'queued', '{}', ?)").run(pid, NOW);
    await rebuildIndex(handle, ring, lib);
    expect(handle.db.prepare("SELECT id, kind, status, payload_json FROM review_items").all()).toEqual([
      { id: "r1", kind: "import", status: "pending", payload_json: '{"a":1}' },
    ]);
    // This version writes a job's journal line before its row: a row without one is not a record.
    // (Rows of databases made before the journal are upgraded: job-journal.test.ts.)
    expect(handle.db.prepare("SELECT id FROM jobs").all()).toEqual([]);
  });

  it("I5: rebuild restores extracted text from ocr-text and transcript (.vtt) assets, plain and encrypted", async () => {
    const pid = await openProject();
    const sf = await repo.createSource(pid, draft("Has derived"), files(), { provenance: prov() });
    const ocr = join(tmp, "o.txt");
    await writeFile(ocr, "older ocr words");
    const ocr2 = join(tmp, "o2.txt");
    await writeFile(ocr2, "newest ocr marmalade");
    const vtt = join(tmp, "t.vtt");
    await writeFile(vtt, "WEBVTT\n\n1\n00:00:01.000 --> 00:00:03.000\n<v Bob>spoken pineapple</v>\n\nNOTE hidden remark\n\n2\n00:00:04.000 --> 00:00:05.000\nsecond cue\n");
    const mk = (fromPath: string, kind: string, ext: string, at: string) => ({
      fromPath, kind, tool: "t", ext,
      derivation: { parents: [], operation: kind, provider: "local", ranAt: "local", params: {}, at, triggeredBy: "tester" },
    });
    await repo.addDerivedAsset(pid, sf.source.id, mk(ocr, "ocr-text", "txt", "2026-11-09T10:00:00.000Z"));
    await repo.addDerivedAsset(pid, sf.source.id, mk(ocr2, "ocr-text", "txt", "2026-11-09T11:00:00.000Z"));
    await repo.addDerivedAsset(pid, sf.source.id, mk(vtt, "transcript", "vtt", "2026-11-09T11:00:00.000Z"));
    expect(search(handle.db, { text: "marmalade" }).total).toBe(1); // live sink path
    await rebuildIndex(handle, ring, lib);
    expect(search(handle.db, { text: "marmalade" }).total).toBe(1);
    expect(search(handle.db, { text: "pineapple" }).total).toBe(1);
    expect(search(handle.db, { text: "older" }).total).toBe(0); // only the newest ocr-text
    expect(search(handle.db, { text: "hidden" }).total).toBe(0); // NOTE blocks stripped
    expect(search(handle.db, { text: "Bob" }).total).toBe(0); // markup stripped
    expect(search(handle.db, { text: "second cue" }).total).toBe(1);
    expect(stripVtt("WEBVTT\n\n00:00:01.000 --> 00:00:02.000 align:start\nhi <b>there</b>\n")).toBe("hi there");

    // encrypted project: restored into memory only
    const epid = (await repo.createProject({ name: "Enc", governanceYaml: STRICT_GOV, encryption: { enabled: true, passphrase: "pw" } })).project.id;
    const es = await repo.createSource(epid, draft("Enc source"), files(), { provenance: prov({ identifiable: true, legal: SECRET_GOV_LEGAL }) });
    await repo.addDerivedAsset(epid, es.source.id, mk(ocr2, "ocr-text", "txt", "2026-11-09T11:00:00.000Z"));
    await rebuildIndex(handle, ring, lib);
    expect(search(handle.db, { text: "marmalade", projectId: epid }).total).toBe(1);
  });

  it("stage 2: a saved page's text (kind page-text) is searchable as ocr-text is: live, after a rebuild; an encrypted project's in memory only, gone on lock", async () => {
    const pageText = (parent: string) => ({
      text: "Pagetextqzw words of the saved page", kind: "page-text", tool: "readability",
      derivation: { parents: [parent], operation: "page-text", provider: "ao-library", ranAt: "local", params: { method: "readability" }, at: NOW, triggeredBy: "capture" },
    });
    const pid = await openProject();
    const sf = await repo.createSource(pid, draft("A saved page", { type: "webpage" }), files(), { provenance: prov() });
    await repo.addDerivedText(pid, sf.source.id, pageText(sf.assets[0]!.id));
    expect(ids(search(handle.db, { text: "Pagetextqzw" }))).toEqual([sf.source.id]); // live sink path
    await rebuildIndex(handle, ring, lib);
    expect(ids(search(handle.db, { text: "Pagetextqzw" }))).toEqual([sf.source.id]);

    const epid = (await repo.createProject({ name: "Enc", governanceYaml: STRICT_GOV, encryption: { enabled: true, passphrase: "pw" } })).project.id;
    const es = await repo.createSource(epid, draft("Enc page", { type: "webpage" }), files(), { provenance: prov({ identifiable: true, legal: SECRET_GOV_LEGAL }) });
    await repo.addDerivedText(epid, es.source.id, { ...pageText(es.assets[0]!.id), text: "Encpagetextqzw sealed words" });
    expect(ids(search(handle.db, { text: "Encpagetextqzw" }))).toEqual([es.source.id]);
    handle.db.pragma("wal_checkpoint(TRUNCATE)");
    expect(await rawIndexBytes()).not.toContain("Encpagetextqzw");
    await rebuildIndex(handle, ring, lib);
    expect(ids(search(handle.db, { text: "Encpagetextqzw" }))).toEqual([es.source.id]);
    handle.db.pragma("wal_checkpoint(TRUNCATE)");
    expect(await rawIndexBytes()).not.toContain("Encpagetextqzw");
    repo.lockProject(epid);
    expect(search(handle.db, { text: "Encpagetextqzw" }).total).toBe(0);
    expect(handle.db.prepare("SELECT COUNT(*) AS n FROM temp.t_source_text").get()).toEqual({ n: 0 });
    handle.db.pragma("wal_checkpoint(TRUNCATE)");
    expect(await rawIndexBytes()).not.toContain("Encpagetextqzw");
    await repo.unlockProject(epid, "pw");
    expect(ids(search(handle.db, { text: "Encpagetextqzw" }))).toEqual([es.source.id]);
  });

  it("I6: a mutation reads only its own project's change log", async () => {
    const p1 = await openProject("One");
    const p2 = await openProject("Two");
    await repo.createSource(p2, draft("Other"), files(), { provenance: prov() });
    changeLogReads.length = 0;
    await repo.createSource(p1, draft("Mine"), files(), { provenance: prov() });
    expect(changeLogReads.length).toBeGreaterThan(0);
    expect(new Set(changeLogReads)).toEqual(new Set(["Projects/One"]));
    expect(await isIndexStale(lib.root, handle.db, ring)).toBe(false);
  });

  it("minor: terms without letters or digits are dropped; sha256 is case-insensitive", async () => {
    const pid = await openProject();
    const hash = "ab".repeat(32);
    const s = await repo.createSource(pid, draft("Un Café"), files(), { provenance: prov({ fileHashes: { x: hash } }) });
    expect(search(handle.db, { text: "cafe \u0301" }).items.map((i) => i.id)).toEqual([s.source.id]);
    expect(buildMatchQuery("\u0301 !!")).toBeUndefined();
    expect(findSourceBy(handle.db, { sha256: hash.toUpperCase() })).toHaveLength(1);
    expect(findSourceBy(handle.db, { sha256: hash })).toHaveLength(1);
  });
});

describe("fix round 2", () => {
  async function encProject(name: string, title: string) {
    const pid = (await repo.createProject({ name, governanceYaml: STRICT_GOV, encryption: { enabled: true, passphrase: "pw" } })).project.id;
    const sf = await repo.createSource(pid, draft(title, { identifiers: { doi: `10.1/${name.toLowerCase()}` } }), files(), {
      provenance: prov({ identifiable: true, legal: SECRET_GOV_LEGAL }),
    });
    return { pid, sf };
  }

  it("1: a rename failure after the connection was closed still reloads unlocked encrypted projects", async () => {
    const { sf } = await encProject("E1", "Persisting Wolfsbane");
    await expect(
      rebuildIndex(handle, ring, lib, undefined, {
        afterClose: () => {
          throw new Error("rename failed");
        },
      }),
    ).rejects.toThrow("rename failed");
    expect(handle.isOpen).toBe(true);
    expect(search(handle.db, { text: "wolfsbane" }).items[0]).toMatchObject({ id: sf.source.id, locked: false });
    expect(findSourceBy(handle.db, { doi: "10.1/e1" })).toHaveLength(1);
  });

  it("1: a reload failure in one project does not skip the others and is reported", async () => {
    const a = await encProject("E1", "First Wolfsbane");
    const b = await encProject("E2", "Second Wolfsbane");
    const res = await rebuildIndex(handle, ring, lib, undefined, {
      reloadProject: async (db, root, keyRing, pid, hold) => {
        if (pid === a.pid) throw new Error("reload boom");
        return indexUnlockedProject(db, root, keyRing, pid, hold);
      },
    });
    expect(res.errors).toEqual([{ folder: "Projects/E1", message: "reload boom" }]);
    expect(search(handle.db, { text: "second" }).items.map((i) => i.id)).toEqual([b.sf.source.id]);
    expect(findSourceBy(handle.db, { doi: "10.1/e2" })).toHaveLength(1);
  });

  it("2: locking while a project is being loaded leaves nothing in memory", async () => {
    const { pid } = await encProject("E1", "Racy Wolfsbane");
    await repo.createSource(pid, draft("Another racy one"), files(), { provenance: prov({ identifiable: true, legal: SECRET_GOV_LEGAL }) });
    repo.lockProject(pid);
    await repo.unlockProject(pid, "pw");
    expect(search(handle.db, { text: "racy" }).total).toBe(2);
    let reads = 0;
    await indexUnlockedProject(handle.db, lib.root, ring, pid, async () => {}, {
      afterRead: () => {
        if (++reads === 1) repo.lockProject(pid);
      },
    });
    for (const t of ["t_sources", "t_source_text", "t_assets", "t_source_hashes", "t_collections", "t_tags"]) {
      expect(handle.db.prepare(`SELECT COUNT(*) AS n FROM temp.${t}`).get(), t).toEqual({ n: 0 });
    }
    expect(search(handle.db, { text: "racy" }).total).toBe(0);
    expect(reads).toBe(1);
  });

  it("R778 M1 (FR-792): an unlocked encrypted project's source folder whose name begins with a dot is loaded by indexUnlockedProject; a file in Sources/ is neither a source nor an error", async () => {
    const { pid, sf } = await encProject("E1", "Dotted Wolfsbane");
    const sources = join(lib.root, sf.source.folder, "..");
    await rename(join(lib.root, sf.source.folder), join(sources, ".hand-made"));
    await writeFile(join(sources, ".DS_Store"), "the Finder's own file\n");
    purgeProject(handle.db, pid);
    expect(search(handle.db, { text: "wolfsbane" }).total).toBe(0);
    expect(await indexUnlockedProject(handle.db, lib.root, ring, pid, async () => {})).toMatchObject({ indexed: 1, errors: [] });
    expect(search(handle.db, { text: "wolfsbane" }).items).toEqual([expect.objectContaining({ id: sf.source.id, locked: false })]);
  });

  it("3: purge removes the project's tags whatever their scope, and other rows keyed by it", async () => {
    const pid = newId();
    const other = newId();
    const mk = (project: string) => ({
      project: { id: project },
      collections: [{ id: newId(), projectId: project, name: "c" }],
      tags: [
        { id: newId(), scope: "workspace" as const, name: "ws tag" },
        { id: newId(), scope: project, name: "own tag" },
      ],
      participants: [{ id: newId(), projectId: project, code: "P-1", consentIds: [] }],
      sessions: [{ id: newId(), projectId: project, date: "2026-01-01", participantIds: [] }],
      consents: [{ id: newId(), projectId: project, participantId: newId(), scope: "s", date: "2026-01-01" }],
    });
    indexProjectEntities(handle.db, mk(pid));
    indexProjectEntities(handle.db, mk(other));
    purgeProject(handle.db, pid);
    expect(handle.db.prepare("SELECT project_id FROM temp.t_tags ORDER BY name").all()).toEqual([
      { project_id: other },
      { project_id: other },
    ]);
    for (const t of ["t_collections", "t_participants", "t_sessions", "t_consents"]) {
      expect(handle.db.prepare(`SELECT DISTINCT project_id FROM temp.${t}`).all(), t).toEqual([{ project_id: other }]);
    }
  });

  it("3b: a tag id listed by two unlocked encrypted projects survives locking one", async () => {
    const a = await encProject("E1", "A");
    const b = await encProject("E2", "B");
    const tag = { id: newId(), scope: "workspace" as const, name: "shared" };
    const data = (pid: string) => ({ project: { id: pid }, collections: [], tags: [tag], participants: [], sessions: [], consents: [] });
    indexProjectEntities(handle.db, data(a.pid));
    indexProjectEntities(handle.db, data(b.pid));
    const visible = () => handle.db.prepare("SELECT DISTINCT id FROM temp.t_tags WHERE id = ?").all(tag.id).length;
    expect(visible()).toBe(1); // one tag, not two
    repo.lockProject(a.pid);
    expect(visible()).toBe(1);
    repo.lockProject(b.pid);
    expect(visible()).toBe(0);
  });

  it("reload errors from a failed rebuild are attached to the thrown error", async () => {
    const a = await encProject("E1", "A");
    const err = await rebuildIndex(handle, ring, lib, undefined, {
      afterClose: () => {
        throw new Error("rename failed");
      },
      reloadProject: async () => {
        throw new Error("reload boom");
      },
    }).then(
      () => new Error("unexpected success") as Error & { reloadErrors?: unknown },
      (e: unknown) => e as Error & { reloadErrors?: unknown },
    );
    expect(err.message).toBe("rename failed");
    expect(err.reloadErrors).toEqual([{ folder: "Projects/E1", message: "reload boom" }]);
    expect(a.pid).toBeTruthy();
  });
});

describe("change-log stamp, read incrementally (R62)", () => {
  it("a rolled-back line replaced by another of the same length is not reported (no ghost id)", async () => {
    const root = await mkdtemp(join(tmpdir(), "ao-stamp-"));
    try {
      const dir = join(root, "Projects/P/changes");
      await mkdir(dir, { recursive: true });
      const file = join(dir, "2026-11.jsonl");
      const line = (id: string) => `${JSON.stringify({ id, at: "2026-11-10T00:00:00.000Z", path: "/title", value: "x".repeat(300) })}\n`;
      const a = "019a0000-0000-7000-8000-00000000000a";
      const ghost = "019a0000-0000-7000-8000-0000000000ff";
      const b = "019a0000-0000-7000-8000-0000000000bb";
      await writeFile(file, line(a));
      expect(await newestProjectChangeId(root, "Projects/P", "p", null)).toBe(a);
      await appendFile(file, line(ghost));
      expect(await newestProjectChangeId(root, "Projects/P", "p", null)).toBe(ghost);
      // Rollback (truncate), then another create appends a line of the same length.
      await writeFile(file, line(a));
      await appendFile(file, line(b));
      expect(await newestProjectChangeId(root, "Projects/P", "p", null)).toBe(b);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("D8: a missing or stale index is rebuilt when the library is opened", () => {
  async function seedTwo() {
    const pid = await openProject();
    await repo.createSource(pid, draft("Harbour ledger of 1932"), files(), { provenance: prov() });
    await repo.createSource(pid, draft("Salt marsh survey"), files(), { provenance: prov() });
    return pid;
  }

  it("openIndexChecked: says the index was missing, and creates an empty one to rebuild into", async () => {
    await seedTwo();
    handle.close();
    for (const s of ["", "-wal", "-shm"]) await rm(join(lib.root, INDEX_FILE + s), { force: true });
    const c = await openIndexChecked(lib.root);
    try {
      expect(c.needsRebuild).toBe("missing");
      expect(search(c.handle.db, {}).total).toBe(0);
    } finally {
      c.handle.close();
    }
  });

  it("openIndexChecked: an existing index needs no rebuild by itself (staleness is checked later)", async () => {
    await seedTwo();
    handle.close();
    const c = await openIndexChecked(lib.root);
    expect(c.needsRebuild).toBeUndefined();
    expect(search(c.handle.db, {}).total).toBe(2);
    c.handle.close();
  });

  it("openIndexChecked: an unreadable index is set aside (it is only a cache) and a new one started", async () => {
    await seedTwo();
    handle.close();
    for (const s of ["-wal", "-shm"]) await rm(join(lib.root, INDEX_FILE + s), { force: true });
    await writeFile(join(lib.root, INDEX_FILE), "this is not a database at all, it is long enough to be read as a header ".repeat(20));
    const c = await openIndexChecked(lib.root);
    try {
      expect(c.needsRebuild).toBe("unreadable");
      expect((await readdir(lib.root)).some((f) => f.startsWith(`${INDEX_FILE}.corrupt-`))).toBe(true);
      expect(c.warnings.join(" ")).not.toContain(lib.root);
    } finally {
      c.handle.close();
    }
  });

  it("rebuildIndexIfNeeded: a current index is left alone; a stale one is rebuilt, with progress", async () => {
    await seedTwo();
    expect(await rebuildIndexIfNeeded(handle, ring, lib)).toBeUndefined();
    // a change made by something that does not feed the index: stale
    const plain = await mkRepo(false);
    const pid = plain.listProjects()[0]!.id;
    await plain.createSource(pid, draft("Tide notes"), files(), { provenance: prov() });
    expect(search(handle.db, { text: "tide" }).total).toBe(0);
    const progress: Array<[number, number]> = [];
    let started = 0;
    const r = await rebuildIndexIfNeeded(handle, ring, lib, { onStart: () => started++, onProgress: (d, t) => progress.push([d, t]) });
    expect(r).toMatchObject({ indexed: 3, errors: [] });
    expect(started).toBe(1);
    expect(progress.at(-1)).toEqual([3, 3]);
    expect(search(handle.db, { text: "tide" }).total).toBe(1);
    expect(await isIndexStale(lib.root, handle.db, ring)).toBe(false);
  });

  it("rebuildIndexIfNeeded: force rebuilds even a current index", async () => {
    await seedTwo();
    const r = await rebuildIndexIfNeeded(handle, ring, lib, { force: true });
    expect(r).toMatchObject({ indexed: 2 });
  });

  it("rebuildIndexIfNeeded: a change made during the rebuild is caught by a second pass", async () => {
    const pid = await seedTwo();
    const plain = await mkRepo(false);
    let passes = 0;
    const r = await rebuildIndexIfNeeded(handle, ring, lib, {
      force: true,
      rebuild: {
        beforeRename: async () => {
          // written after the first pass walked the files (no sink: only a rebuild can see it)
          if (passes++ === 0) await plain.createSource(pid, draft("Written during the rebuild"), files(), { provenance: prov() });
        },
      },
    });
    expect(passes).toBe(2);
    expect(r).toMatchObject({ indexed: 3 });
    expect(search(handle.db, { text: "during" }).total).toBe(1);
    expect(await isIndexStale(lib.root, handle.db, ring)).toBe(false);
  });

  it("rebuildIndexIfNeeded: an aborted rebuild leaves the old index in place and open", async () => {
    await seedTwo();
    const ac = new AbortController();
    await expect(
      rebuildIndexIfNeeded(handle, ring, lib, {
        force: true,
        signal: ac.signal,
        onProgress: (d) => {
          if (d === 1) ac.abort();
        },
      }),
    ).rejects.toThrow();
    expect(handle.isOpen).toBe(true);
    expect(search(handle.db, {}).total).toBe(2);
    expect((await readdir(lib.root)).filter((f) => f.includes("rebuild"))).toEqual([]);
  });

  it("rebuildIndexIfNeeded: refuses a read-only library", async () => {
    await expect(rebuildIndexIfNeeded(handle, ring, { mode: "read-only", readOnlyReason: "locked-by-other-device" }, { force: true })).rejects.toBeInstanceOf(ReadOnlyLibraryError);
  });
});

// ---- Task 58: the text of annotations is searchable (R74) ----

describe("annotation text (Task 58, R74)", () => {
  const ann = (sourceId: string, over: Partial<Annotation> = {}): Annotation => ({
    id: newId(),
    sourceId,
    kind: "highlight",
    anchors: [],
    author: "tester",
    createdAt: NOW,
    ...over,
  });
  /** Replaces a source's annotations through one governed change (as an import or the reader would). */
  const setAnnotations = (pid: string, sid: string, make: (cur: Annotation[]) => Annotation[], identifiable = false) =>
    importChange(
      repo,
      pid,
      { action: "store", store: { identifiable, hasLocation: false, ...(identifiable ? { legalBasis: SECRET_GOV_LEGAL.basis } : {}) } },
      async (ops) => {
        const cur = await ops.readSource(sid);
        await ops.writeSource(cur, { ...cur, annotations: make(cur.annotations) });
      },
      { op: "test.annotations" },
    );
  const annRows = () =>
    handle.db
      .prepare(
        `SELECT c.source_id, c.seq, c.sha256, a.project_id, a.annotations, a.annotation_bigrams, s.annotations_partial
         FROM main.annotation_chunks c JOIN main.annotation_text a ON a.rowid = c.fts_rowid JOIN main.sources s ON s.id = c.source_id
         ORDER BY c.source_id, c.seq`,
      )
      .all();

  it("finds a source by an annotation's quoted text or comment and says the match is in an annotation", async () => {
    const pid = await openProject();
    const sf = await repo.createSource(pid, draft("Plain title"), files(), { provenance: prov() });
    const other = await repo.createSource(pid, draft("Another plain one"), files(), { provenance: prov() });
    await setAnnotations(pid, sf.source.id, () => [
      ann(sf.source.id, { quote: "informal xylophonic markets", body: "quibbleclaim comment" }),
      ann(sf.source.id, { kind: "note", body: "家庭料理の記憶 in a note" }),
    ]);
    const hit = search(handle.db, { text: "xylophonic" });
    expect(hit.items).toEqual([expect.objectContaining({ id: sf.source.id, matchedIn: "annotation" })]);
    expect(hit.total).toBe(1);
    expect(search(handle.db, { text: "quibbleclaim" }).items).toEqual([expect.objectContaining({ id: sf.source.id, matchedIn: "annotation" })]);
    expect(search(handle.db, { text: "料理" }).items).toEqual([expect.objectContaining({ id: sf.source.id, matchedIn: "annotation" })]);
    // A match in the record itself carries no annotation mark.
    const rec = search(handle.db, { text: "plain" });
    expect(ids(rec)).toEqual([sf.source.id, other.source.id].sort());
    for (const i of rec.items) expect(i).not.toHaveProperty("matchedIn");
    // The terms may be spread over the record and the annotations (N1).
    expect(search(handle.db, { text: "plain quibbleclaim" }).items).toEqual([expect.objectContaining({ id: sf.source.id, matchedIn: "annotation" })]);
    expect(search(handle.db, { text: "xylophonic quibbleclaim" }).items).toEqual([expect.objectContaining({ id: sf.source.id, matchedIn: "annotation" })]);
    // Filters still apply.
    expect(search(handle.db, { text: "xylophonic", types: ["book"] }).total).toBe(0);
    expect(search(handle.db, { text: "xylophonic", projectId: await openProject("Other") }).total).toBe(0);
  });

  it("an edit that changes or removes an annotation updates the index; an unrelated edit keeps it; deletion removes it", async () => {
    const pid = await openProject();
    const sf = await repo.createSource(pid, draft("Plain title"), files(), { provenance: prov() });
    await setAnnotations(pid, sf.source.id, () => [ann(sf.source.id, { quote: "firstzebra" }), ann(sf.source.id, { body: "secondyak" })]);
    expect(search(handle.db, { text: "firstzebra" }).total).toBe(1);
    await setAnnotations(pid, sf.source.id, (cur) => cur.map((a) => (a.quote === "firstzebra" ? { ...a, quote: "thirdgnu" } : a)));
    expect(search(handle.db, { text: "firstzebra" }).total).toBe(0);
    expect(search(handle.db, { text: "thirdgnu" }).total).toBe(1);
    await repo.updateSource(pid, sf.source.id, { title: { variants: [{ lang: "en", kind: "original", value: "Renamed" }] } });
    expect(search(handle.db, { text: "thirdgnu" }).total).toBe(1);
    expect(search(handle.db, { text: "secondyak" }).total).toBe(1);
    await setAnnotations(pid, sf.source.id, (cur) => cur.filter((a) => a.body !== "secondyak"));
    expect(search(handle.db, { text: "secondyak" }).total).toBe(0);
    expect(search(handle.db, { text: "thirdgnu" }).total).toBe(1);
    await repo.deleteSource(pid, sf.source.id);
    expect(search(handle.db, { text: "thirdgnu" }).total).toBe(0);
  });

  it("a rebuild from the files gives the same index as the incremental writes", async () => {
    const pid = await openProject();
    const a = await repo.createSource(pid, draft("Alpha"), files(), { provenance: prov() });
    const b = await repo.createSource(pid, draft("Beta"), files(), { provenance: prov() });
    await setAnnotations(pid, a.source.id, () => [ann(a.source.id, { quote: "ocelot", body: "家庭料理" }), ann(a.source.id, { kind: "note", body: "marmot" })]);
    await setAnnotations(pid, b.source.id, () => [ann(b.source.id, { quote: "ocelot again" })]);
    await setAnnotations(pid, b.source.id, () => []);
    const queries = [{ text: "ocelot" }, { text: "marmot" }, { text: "料理" }, { text: "beta" }, {}, { text: "smith marmot" }, { text: "alpha ocelot 料理" }];
    const before = { rows: annRows(), results: queries.map((q) => search(handle.db, q)) };
    expect(before.results[0]!.items).toEqual([expect.objectContaining({ id: a.source.id, matchedIn: "annotation" })]);
    expect(before.results[5]!.items).toEqual([expect.objectContaining({ id: a.source.id, matchedIn: "annotation" })]);
    expect(before.results[6]!.items).toEqual([expect.objectContaining({ id: a.source.id, matchedIn: "annotation" })]);
    await rebuildIndex(handle, ring, lib);
    expect({ rows: annRows(), results: queries.map((q) => search(handle.db, q)) }).toEqual(before);
  });

  it("an encrypted project's annotation text is in memory only, gone on lock, back on unlock and after a rebuild", async () => {
    const pid = (await repo.createProject({ name: "Secret", governanceYaml: STRICT_GOV, encryption: { enabled: true, passphrase: "pw" } })).project.id;
    const sf = await repo.createSource(pid, draft("Sealed source"), files(), { provenance: prov({ identifiable: true, legal: SECRET_GOV_LEGAL }) });
    await setAnnotations(pid, sf.source.id, () => [ann(sf.source.id, { quote: "Qwombatquote", body: "Qcapybaracomment 秘密の注釈" })], true);
    expect(search(handle.db, { text: "qwombatquote" }).items).toEqual([expect.objectContaining({ id: sf.source.id, matchedIn: "annotation" })]);
    expect(search(handle.db, { text: "qcapybaracomment" }).total).toBe(1);
    const secrets = ["Qwombatquote", "Qcapybaracomment", "秘密", "密の"];
    const inFile = async () => {
      handle.db.pragma("wal_checkpoint(TRUNCATE)");
      const raw = (await rawIndexBytes()).split(sf.source.folder).join("<folder>");
      // UTF-8 bytes of the CJK secrets, read as latin1 like the rest
      return secrets.filter((x) => raw.includes(Buffer.from(x, "utf8").toString("latin1")));
    };
    expect(await inFile()).toEqual([]);
    repo.lockProject(pid);
    expect(search(handle.db, { text: "qwombatquote" }).total).toBe(0);
    expect(search(handle.db, { text: "秘密" }).total).toBe(0);
    expect(await inFile()).toEqual([]);
    await repo.unlockProject(pid, "pw");
    expect(search(handle.db, { text: "qwombatquote" }).items).toEqual([expect.objectContaining({ id: sf.source.id, matchedIn: "annotation" })]);
    await rebuildIndex(handle, ring, lib);
    expect(search(handle.db, { text: "qcapybaracomment" }).total).toBe(1);
    expect(search(handle.db, { text: "秘密" }).total).toBe(1);
    expect(await inFile()).toEqual([]);
    repo.lockProject(pid);
    await rebuildIndex(handle, ring, lib);
    expect(search(handle.db, { text: "qwombatquote" }).total).toBe(0);
    expect(await inFile()).toEqual([]);
  });

  /** Replaces the index with a version-1 one holding `sf`'s record (as an existing library has it). */
  async function oldIndex(sf: { source: { id: string } }, pid: string): Promise<void> {
    handle.close();
    for (const s of ["", "-wal", "-shm"]) await rm(join(lib.root, INDEX_FILE + s), { force: true });
    const old = new Database(join(lib.root, INDEX_FILE));
    old.exec(await readFile(new URL("./migrations/0001.sql", import.meta.url), "utf8"));
    old.prepare("INSERT INTO meta (key, value) VALUES ('schemaVersion', '1'), ('projectStamps', '{}')").run();
    old.prepare("INSERT INTO sources (id, fts_rowid, project_id, type, title, folder) VALUES (?, 1, ?, 'article-journal', 'Old index title', 'f')").run(sf.source.id, pid);
    old.prepare("INSERT INTO source_projects VALUES (?, ?)").run(sf.source.id, pid);
    old.prepare("INSERT INTO source_text (rowid, source_id, project_id, title_all, creators, container, extracted_text, cjk_bigrams) VALUES (1, ?, ?, 'Old index title', '', '', 'kept text', '')").run(sf.source.id, pid);
    old.close();
  }

  it("R161 (a): a migrated index stays marked incomplete through writes and reopening until a completed rebuild", async () => {
    const pid = await openProject();
    const sf = await repo.createSource(pid, draft("Old index title"), files(), { provenance: prov() });
    await setAnnotations(pid, sf.source.id, () => [ann(sf.source.id, { quote: "pangolinquote" })]);
    await oldIndex(sf, pid);
    handle.reopen();
    expect(getMeta(handle.db, "schemaVersion")).toBe("6");
    // The old rows still answer, and the answer says the index is incomplete.
    const kept = search(handle.db, { text: "kept" });
    expect(kept.items.map((i) => i.id)).toEqual([sf.source.id]);
    expect(kept.incomplete).toBe(true);
    expect(search(handle.db, {}).incomplete).toBe(true);
    expect(await isIndexStale(lib.root, handle.db, ring)).toBe(true);
    // An ordinary write in another project records fresh stamps: still stale, still incomplete.
    const other = await openProject("Other");
    await repo.createSource(other, draft("Fresh write"), files(), { provenance: prov() });
    expect(await isIndexStale(lib.root, handle.db, ring)).toBe(true);
    handle.reopen();
    expect(await isIndexStale(lib.root, handle.db, ring)).toBe(true);
    expect(search(handle.db, { text: "pangolinquote" })).toMatchObject({ total: 0, incomplete: true });
    // A rebuild that crashes before it completes leaves the marker.
    await expect(rebuildIndex(handle, ring, lib, undefined, { beforeRename: () => Promise.reject(new Error("power cut")) })).rejects.toThrow("power cut");
    expect(await isIndexStale(lib.root, handle.db, ring)).toBe(true);
    expect(search(handle.db, {}).incomplete).toBe(true);
    // A completed rebuild clears it.
    await rebuildIndex(handle, ring, lib);
    expect(await isIndexStale(lib.root, handle.db, ring)).toBe(false);
    const found = search(handle.db, { text: "pangolinquote" });
    expect(found.items).toEqual([expect.objectContaining({ id: sf.source.id, matchedIn: "annotation" })]);
    expect(found).not.toHaveProperty("incomplete");
  });

  it("R161 (a): a new index is not marked; a migrated empty one is not either", async () => {
    expect(search(handle.db, {})).not.toHaveProperty("incomplete");
    expect(getMeta(handle.db, "needsRebuild")).toBeUndefined();
  });

  it("I3: a title match ranks above a body-text match, which ranks above an annotation-only match", async () => {
    const pid = await openProject();
    const viaAnn = await repo.createSource(pid, draft("Spice notes"), files(), { provenance: prov() });
    await setAnnotations(pid, viaAnn.source.id, () => [ann(viaAnn.source.id, { body: "a short note on tamarind" })]);
    const byTitle = await repo.createSource(pid, draft("Tamarind trade"), files(), { provenance: prov() });
    const filler = Array.from({ length: 5_000 }, (_, i) => `word${i}`).join(" ");
    await setAnnotations(pid, byTitle.source.id, () => [ann(byTitle.source.id, { body: filler })]);
    const byBody = await repo.createSource(pid, draft("Market ledgers"), files(), { provenance: prov() });
    indexSource(handle.db, await repo.getSource(pid, byBody.source.id), `${filler} tamarind`);
    const r = search(handle.db, { text: "tamarind" });
    expect(r.items.map((i) => i.id)).toEqual([byTitle.source.id, byBody.source.id, viaAnn.source.id]);
    expect(r.items.map((i) => i.matchedIn ?? null)).toEqual([null, null, "annotation"]);
    expect(r.total).toBe(3);
    expect(search(handle.db, { text: "tamarind", limit: 1, offset: 2 }).items.map((i) => i.id)).toEqual([viaAnn.source.id]);
  });

  it("N2: the column weights put a title match above a short body that names the word", async () => {
    const pid = await openProject();
    // The title source also has a long body; without weights its length makes it lose (probe W2).
    const byTitle = await repo.createSource(pid, draft("Okra history"), files(), { provenance: prov() });
    indexSource(handle.db, await repo.getSource(pid, byTitle.source.id), Array.from({ length: 3_000 }, (_, i) => `word${i}`).join(" "));
    const byBody = await repo.createSource(pid, draft("Market ledgers"), files(), { provenance: prov() });
    indexSource(handle.db, await repo.getSource(pid, byBody.source.id), "a short note on okra and its sellers");
    expect(search(handle.db, { text: "okra" }).items.map((i) => i.id)).toEqual([byTitle.source.id, byBody.source.id]);
  });

  it("R161 (b): at most 2 MB of annotation text is indexed, in document order and bounded chunks; the source says it is partly searchable", async () => {
    const pid = await openProject();
    const sf = await repo.createSource(pid, draft("Heavily annotated"), files(), { provenance: prov() });
    // 3,000 annotations of 1,000 characters: 3 MB, over the 2 MB cap.
    await setAnnotations(pid, sf.source.id, () => Array.from({ length: 3_000 }, (_, i) => ann(sf.source.id, { quote: `firstword${i} ${"x".repeat(980)}` })));
    expect(search(handle.db, { text: "firstword0" }).items).toEqual([expect.objectContaining({ id: sf.source.id, matchedIn: "annotation", annotationsPartial: true })]);
    expect(search(handle.db, { text: "firstword1500" }).total).toBe(1);
    expect(search(handle.db, { text: "firstword2999" }).total).toBe(0); // past the cap
    const rows = annRows() as Array<{ annotations: string }>;
    const bytes = rows.reduce((n, r) => n + Buffer.byteLength(r.annotations), 0);
    expect(bytes).toBeLessThanOrEqual(ANNOTATION_INDEX_BYTES);
    expect(bytes).toBeGreaterThan(ANNOTATION_INDEX_BYTES - 2_000);
    for (const r of rows) expect(Buffer.byteLength(r.annotations)).toBeLessThanOrEqual(ANNOTATION_CHUNK_BYTES);
    // A source within the cap is not marked.
    await setAnnotations(pid, sf.source.id, (cur) => cur.slice(0, 10));
    expect(search(handle.db, { text: "firstword0" }).items[0]).not.toHaveProperty("annotationsPartial");
  });

  it("chunks annotation text by whole annotations, splits only a longer one, with overlap, never inside a character, and caps the count (M3)", () => {
    const { chunks, partial } = annotationChunks([{ quote: "a", body: "b" }, { body: "c" }, { quote: "" }], 100, 10, 10_000, 4);
    expect([...chunks]).toEqual(["a\nb\nc"]);
    expect(partial).toBe(false);
    // An annotation that fits a chunk of its own is never split across two (N1).
    expect(annotationChunks([{ body: "a".repeat(6) }, { body: "b".repeat(6) }], 100, 10, 10_000, 4).chunks).toEqual(["aaaaaa", "bbbbbb"]);
    // A longer one is split; each part repeats the end of the one before (at most `overlap` bytes).
    const long = annotationChunks([{ body: "😀".repeat(20) }], 1_000, 10, 10_000, 4);
    const parts = [...long.chunks];
    let joined = parts[0]!;
    for (const [i, p] of parts.entries()) {
      expect(Buffer.byteLength(p)).toBeLessThanOrEqual(10);
      expect(p).not.toMatch(/[\uD800-\uDBFF]$/u);
      if (i === 0) continue;
      expect(p.startsWith("😀")).toBe(true); // the previous part's last character (4 bytes)
      joined += p.slice("😀".length);
    }
    expect(joined).toBe("😀".repeat(20));
    const many = annotationChunks(Array.from({ length: 10_005 }, () => ({ body: "w" })), 1_000_000, 1_000);
    expect([...many.chunks].join("\n").split("\n")).toHaveLength(10_000);
    expect(many.partial).toBe(true);
  });

  // ---- N1: the terms of a query may be spread over the record and the annotations ----

  it("N1: a query matches a source whose record and annotations together hold every term", async () => {
    const pid = await openProject();
    const sf = await repo.createSource(pid, draft("Feeding the city", { creators: [{ family: "Bourdieu", given: "Pierre", role: "author" }] }), files(), { provenance: prov() });
    const other = await repo.createSource(pid, draft("Habitus elsewhere"), files(), { provenance: prov() });
    await setAnnotations(pid, sf.source.id, () => [ann(sf.source.id, { quote: "the habitus of vendors" }), ann(sf.source.id, { body: "fieldwork diary" })]);
    // Author (record) plus a word of an annotation.
    expect(search(handle.db, { text: "bourdieu habitus" }).items).toEqual([expect.objectContaining({ id: sf.source.id, matchedIn: "annotation" })]);
    // Two words in two different annotations.
    expect(search(handle.db, { text: "vendors diary" }).items).toEqual([expect.objectContaining({ id: sf.source.id, matchedIn: "annotation" })]);
    // A record match still ranks first and carries no annotation mark.
    const both = search(handle.db, { text: "habitus" });
    expect(both.items.map((i) => i.id)).toEqual([other.source.id, sf.source.id]);
    expect(both.items[0]).not.toHaveProperty("matchedIn");
    // A term found nowhere still finds nothing.
    expect(search(handle.db, { text: "bourdieu nowhereword" }).total).toBe(0);
  });

  it("N1: a pair of words is found whichever side of a chunk boundary each falls on, and a phrase across a split annotation is found", async () => {
    const pid = await openProject();
    const sf = await repo.createSource(pid, draft("Chunked"), files(), { provenance: prov() });
    const filler = (n: number) => Array.from({ length: n }, (_, i) => ann(sf.source.id, { body: `filler${i} ${"y".repeat(990)}` }));
    // alphaword in the first annotation, omegaword about 100 KB later: two chunks.
    await setAnnotations(pid, sf.source.id, () => [ann(sf.source.id, { body: "alphaword" }), ...filler(100), ann(sf.source.id, { body: "omegaword" })]);
    const seqs = (word: string) =>
      (handle.db.prepare("SELECT c.seq FROM main.annotation_chunks c JOIN main.annotation_text a ON a.rowid = c.fts_rowid WHERE a.annotation_text MATCH ? AND c.source_id = ?").all(`"${word}"`, sf.source.id) as Array<{ seq: number }>).map((r) => r.seq);
    expect(seqs("alphaword")).not.toEqual(seqs("omegaword"));
    expect(search(handle.db, { text: "alphaword omegaword" }).items).toEqual([expect.objectContaining({ id: sf.source.id, matchedIn: "annotation" })]);
    // The same pair in one chunk.
    await setAnnotations(pid, sf.source.id, () => [ann(sf.source.id, { body: "alphaword" }), ann(sf.source.id, { body: "omegaword" })]);
    expect(search(handle.db, { text: "alphaword omegaword" }).total).toBe(1);
    // One annotation longer than a chunk, with a CJK phrase across the split.
    const head = "z ".repeat((ANNOTATION_CHUNK_BYTES - 6) / 2);
    await setAnnotations(pid, sf.source.id, () => [ann(sf.source.id, { body: `${head}家庭料理の記憶 ${"w ".repeat(1000)}` })]);
    expect(search(handle.db, { text: "家庭料理の記憶" }).items).toEqual([expect.objectContaining({ id: sf.source.id, matchedIn: "annotation" })]);
  });

  it("N1: a query whose words match too much, or with too many words, is refused in plain words", async () => {
    const pid = await openProject();
    for (let i = 0; i < 6; i++) await repo.createSource(pid, draft(`Common word ${i}`), files(), { provenance: prov() });
    // A bound set very low for the test: each word may match at most 5 rows.
    expect(() => search(handle.db, { text: "common word", maxTermMatches: 5 })).toThrow(/matches too many sources to combine its words.*more specific/i);
    expect(search(handle.db, { text: "common word" }).total).toBe(6);
    expect(() => search(handle.db, { text: Array.from({ length: 17 }, (_, i) => `w${i}`).join(" ") })).toThrow(/at most 16 words/);
  });

  it("N6: the bound counts only the searched project's matches", async () => {
    const busy = await openProject("Busy");
    for (let i = 0; i < 6; i++) await repo.createSource(busy, draft(`Thing ${i}`), files(), { provenance: prov() });
    const quiet = await openProject("Quiet");
    const sf = await repo.createSource(quiet, draft("Thing apart"), files(), { provenance: prov() });
    await setAnnotations(quiet, sf.source.id, () => [ann(sf.source.id, { body: "uniqueword here" })]);
    // Six "thing" sources elsewhere do not refuse a search of this project.
    expect(search(handle.db, { text: "thing uniqueword", projectId: quiet, maxTermMatches: 5 }).items).toEqual([expect.objectContaining({ id: sf.source.id, matchedIn: "annotation" })]);
    // The library-wide search still counts them all.
    expect(() => search(handle.db, { text: "thing uniqueword", maxTermMatches: 5 })).toThrow(/too many sources/);
    // A word found nowhere in the project ends the search at once, with nothing.
    expect(search(handle.db, { text: "thing nowhereword", projectId: quiet, maxTermMatches: 5 }).total).toBe(0);
  });

  it("N1: a locked encrypted project's annotations combine with nothing (R30); unlocked they do", async () => {
    const pid = (await repo.createProject({ name: "Secret", governanceYaml: STRICT_GOV, encryption: { enabled: true, passphrase: "pw" } })).project.id;
    const sf = await repo.createSource(pid, draft("Sealed source"), files(), { provenance: prov({ identifiable: true, legal: SECRET_GOV_LEGAL }) });
    await setAnnotations(pid, sf.source.id, () => [ann(sf.source.id, { quote: "qwombatquote" }), ann(sf.source.id, { body: "qcapybara" })], true);
    expect(search(handle.db, { text: "smith qwombatquote qcapybara" }).items).toEqual([expect.objectContaining({ id: sf.source.id, matchedIn: "annotation" })]);
    repo.lockProject(pid);
    expect(search(handle.db, { text: "smith qwombatquote" }).total).toBe(0);
    expect(search(handle.db, { text: "qwombatquote qcapybara" }).total).toBe(0);
  });
});
