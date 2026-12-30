/**
 * FR-1108 (2): the index file kept tables of a project's own records (`collections`, `tags`, `participants`,
 * `sessions`, `consents`) that only a whole rebuild wrote and nothing read, so a plain project's deleted participant
 * code or withdrawn consent stayed in `library.sqlite` until some whole rebuild. Migration 0006 drops the five tables
 * from an existing file, with no rebuild; a rebuild no longer writes them. The in-memory tables of an unlocked
 * encrypted project (`temp.t_*`) are as they were: the note of FR-1042 counts their rows (E5, E6).
 * Helpers as in `fr1108-locked-after-unlocked.test.ts`; `opening()` is the service's order of calls.
 */
import { readFileSync, readdirSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { newId, type Provenance, type SourceDraft } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { createLibrary, type Library } from "../library.js";
import type { IndexSink, Repo } from "../repo/index.js";
import { openTestRepo } from "../repo/testing.js";
import { migrationsUrl } from "../resources.js";
import type { Stamp } from "./changes.js";
import { droppedWithSharer, indexProjectEntities, openIndexAt, purgeProject, setMeta } from "./db.js";
import { INDEX_FILE, IndexHandle, createIndexSink, getMeta, isIndexStale, openIndex, openIndexChecked, rebuildIndexIfNeeded, search } from "./index.js";

const NOW = "2026-11-12T10:00:00.000Z";
const OPEN_GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
processing:
  metadata_lookup: []
`;

const FIVE = ["collections", "tags", "participants", "sessions", "consents"] as const;
/** The five tables as migration 0001 made them (an index of the version before; that version's own file has them already). */
const FIVE_SQL = `
CREATE TABLE IF NOT EXISTS collections (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, parent_id TEXT, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tags (id TEXT PRIMARY KEY, scope TEXT NOT NULL, name TEXT NOT NULL, color TEXT);
CREATE TABLE IF NOT EXISTS participants (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, code TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, date TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS consents (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, participant_id TEXT NOT NULL, scope TEXT NOT NULL,
  date TEXT NOT NULL, expires TEXT, withdrawn_at TEXT);
`;

/** Words of a project's own records; none is in a source's title, creators, container or text, or in a project's name. */
interface Words {
  collection: string;
  renamed: string;
  tag: string;
  kept: string;
  gone: string;
  session: string;
  scope: string;
  consentDate: string;
  expires: string;
}
const PLAIN: Words = {
  collection: "Quagga Marsh Notes", renamed: "Tapir Ridge Papers", tag: "numbat-grey", kept: "P-ZEBRAFINCH-77", gone: "P-OKAPI-31",
  session: "2031-07-19", scope: "dunlin-recordings", consentDate: "2032-03-04", expires: "2033-05-06",
};
const SEALED: Words = {
  collection: "Axolotl Fen Letters", renamed: "Serval Bank Rolls", tag: "pangolin-ochre", kept: "P-KAKAPO-58", gone: "P-SAIGA-64",
  session: "2034-08-21", scope: "curlew-interviews", consentDate: "2035-01-09", expires: "2036-02-11",
};
const all = (w: Words) => Object.values(w).filter((x) => x !== w.renamed);

let tmp: string;
let lib: Library;
let ring: KeyRing;
let pdf: string;
let pid: string;
let sid: string;
let made: { plain: Made; sealed: Made };
const handles: IndexHandle[] = [];
const raws: Database.Database[] = [];

interface Made {
  collection: string;
  tag: string;
  kept: string;
  gone: string;
  session: string;
  consent: string;
}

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

const draft = (title: string): SourceDraft => ({
  projectIds: [],
  type: "article-journal",
  title: { variants: [{ lang: "en", kind: "original", value: title }] },
  creators: [],
  identifiers: {},
  caseAttributes: {},
  availability: { status: "available" },
  collectionIds: [],
  tagIds: [],
  participantIds: [],
});
const prov = (): Provenance => ({ captureMethod: "manual_upload", capturedAt: NOW, tool: { name: "ao", version: "0" }, fileHashes: {}, legal: { status: "public" }, identifiable: false });
const files = () => [{ path: pdf, role: "original" as const, handling: "copy" as const }];

const repoOver = (sink?: IndexSink): Promise<Repo> =>
  openTestRepo(lib, ring, { clock: () => new Date(NOW), tz: "UTC", actor: "tester", scryptN: 2 ** 10, ...(sink ? { index: sink } : {}) });
const track = (h: IndexHandle) => (handles.push(h), h);

/** A new opening of the library, as the app's; `rebuilt`: a rebuild began; `needs`: what the check of the file said. */
async function opening(): Promise<{ h: IndexHandle; repo: Repo; rebuilt: boolean; needs: string | undefined }> {
  const c = await openIndexChecked(lib.root);
  const h = track(c.handle);
  let held = true;
  let rebuilt = false;
  const repo = await repoOver(createIndexSink(h, { root: lib.root, keyRing: ring }, { holdStamps: () => held }));
  await rebuildIndexIfNeeded(h, ring, lib, { force: c.needsRebuild !== undefined, onChecked: () => { held = false; }, onStart: () => { rebuilt = true; } });
  return { h, repo, rebuilt, needs: c.needsRebuild };
}
/** The session ends and its process with it: the index closed, no key kept. */
const end = (o: { h: IndexHandle }) => {
  o.h.close();
  ring.clear();
};
const removeIndexFile = async (root = lib.root) => {
  for (const s of ["", "-wal", "-shm"]) await rm(join(root, INDEX_FILE) + s, { force: true });
};
/** Every byte of the index file and its two side files. */
async function rawIndexBytes(root = lib.root): Promise<string> {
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
const stamps = (h: IndexHandle) => JSON.parse(getMeta(h.db, "projectStamps") ?? "{}") as Record<string, Stamp>;
const tablesOf = (db: Database.Database, schema: "main" | "temp") =>
  (db.prepare(`SELECT name FROM ${schema}.sqlite_master ORDER BY name`).all() as Array<{ name: string }>).map((r) => r.name);
const held = (db: Database.Database, projectId: string) =>
  Object.fromEntries(FIVE.map((t) => [t, (db.prepare(`SELECT COUNT(*) AS n FROM temp.t_${t} WHERE project_id = ?`).get(projectId) as { n: number }).n]));
/** A plain connection, as a tool outside the app opens the file. */
const rawDb = (root = lib.root) => {
  const db = new Database(join(root, INDEX_FILE));
  raws.push(db);
  return db;
};

/** A collection, a project tag, two participants (one with a consent), a session and a consent, through the repository. */
async function records(repo: Repo, projectId: string, w: Words): Promise<Made> {
  const collection = (await repo.createCollection(projectId, w.collection)).id;
  const tag = (await repo.createTag(projectId, w.tag)).id;
  const kept = (await repo.createParticipant(projectId, { code: w.kept })).id;
  const gone = (await repo.createParticipant(projectId, { code: w.gone })).id;
  const session = (await repo.createSession(projectId, { date: w.session })).id;
  const consent = (await repo.createConsent(projectId, { participantId: kept, scope: w.scope, date: w.consentDate, expires: w.expires })).id;
  return { collection, tag, kept, gone, session, consent };
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr1108e-"));
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  pdf = join(tmp, "input.pdf");
  await writeFile(pdf, Buffer.from("%PDF-1.7\nhello\n%%EOF\n"));
  const h = track(new IndexHandle(lib.root));
  const repo = await repoOver(createIndexSink(h, { root: lib.root, keyRing: ring }));
  pid = (await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } })).project.id;
  await repo.createSource(pid, draft("Harbour ledger"), files(), { provenance: prov() });
  const plain = await records(repo, pid, PLAIN);
  sid = (await repo.createProject({ name: "S", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "pw" } })).project.id;
  await repo.createSource(sid, draft("Sealed notes"), files(), { provenance: prov() });
  const sealed = await records(repo, sid, SEALED);
  made = { plain, sealed };
  expect(repo.indexErrors).toEqual([]);
  h.close();
  ring.clear();
  // A whole rebuild, as a first opening of a library that arrived makes it (the encrypted project locked).
  await removeIndexFile();
  const first = await opening();
  expect(first.rebuilt).toBe(true);
  end(first);
});

afterEach(async () => {
  for (const db of raws.splice(0)) if (db.open) db.close();
  for (const h of handles.splice(0)) {
    try {
      h.close();
    } catch {
      // closed
    }
  }
  await lib.close();
  ring.clear();
  await rm(tmp, { recursive: true, force: true });
});

describe("FR-1108 (2): a plain project's own records are not in the index file", () => {
  it("E1: after a whole rebuild the file holds no collection or tag name, participant code, session date or consent field", async () => {
    // The beforeEach's rebuild has ended and its connection is closed: the bytes are those a copy of the folder carries.
    const closed = await rawIndexBytes();
    for (const w of [...all(PLAIN), ...all(SEALED)]) expect(closed.includes(w), w).toBe(false);
    const db = rawDb();
    for (const t of FIVE) expect(tablesOf(db, "main"), t).not.toContain(t);
    // The source is there as before.
    expect(db.prepare("SELECT title FROM sources WHERE project_id = ?").all(pid)).toEqual([{ title: "Harbour ledger" }]);
  });

  it("E4: a deletion, a rename and a withdrawal after the rebuild leave neither the old nor the new words in the file, and the stamp moves as before", async () => {
    const o = await opening();
    expect(o.rebuilt).toBe(false);
    const before = stamps(o.h)[pid];
    expect(before).toBeDefined();
    const m = made.plain;
    await o.repo.deleteParticipant(pid, m.gone);
    await o.repo.deleteSession(pid, m.session);
    await o.repo.renameCollection(pid, m.collection, PLAIN.renamed);
    await o.repo.deleteTag(pid, m.tag);
    await o.repo.withdrawConsent(pid, m.consent);
    expect(o.repo.indexErrors).toEqual([]);
    expect(stamps(o.h)[pid]).not.toEqual(before); // FR-897: the change is in the stamp, so no later opening rebuilds
    o.h.db.pragma("wal_checkpoint(TRUNCATE)");
    const open = await rawIndexBytes();
    for (const w of Object.values(PLAIN)) expect(open.includes(w), w).toBe(false);
    end(o);
    const closed = await rawIndexBytes();
    for (const w of Object.values(PLAIN)) expect(closed.includes(w), w).toBe(false);
    const next = await opening();
    expect(next.rebuilt).toBe(false);
  });
});

describe("FR-1108 (2): an index file of the version before", () => {
  /** The index's migrations up to `version`, applied to a new database as the code of that version did. */
  function indexAtVersion(path: string, version: number): Database.Database {
    const db = new Database(path);
    raws.push(db);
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

  it("E2: the first open drops the five tables and their words from the file, marks no rebuild and keeps stamps, sources and memberships", async () => {
    const root = await mkdtemp(join(tmp, "old-"));
    const old = indexAtVersion(join(root, INDEX_FILE), 5);
    const w = PLAIN;
    const N = 3000; // many pages of each table, not one
    old.transaction(() => {
      const c = old.prepare("INSERT INTO collections VALUES (?,?,?,?)");
      const t = old.prepare("INSERT INTO tags VALUES (?,?,?,?)");
      const p = old.prepare("INSERT INTO participants VALUES (?,?,?)");
      const s = old.prepare("INSERT INTO sessions VALUES (?,?,?)");
      const k = old.prepare("INSERT INTO consents VALUES (?,?,?,?,?,?,?)");
      for (let i = 0; i < N; i++) {
        c.run(`c${i}`, "p", null, `${w.collection} ${i}`);
        t.run(`t${i}`, "p", `${w.tag}-${i}`, null);
        p.run(`p${i}`, "p", `${w.kept}-${i}`);
        s.run(`s${i}`, "p", w.session);
        k.run(`k${i}`, "p", `p${i}`, `${w.scope}-${i}`, w.consentDate, w.expires, null);
      }
      p.run("gone", "p", w.gone);
      old.exec(`INSERT INTO projects (id, name, folder, encrypted, locked, created_at) VALUES ('p', 'P', 'Projects/P', 0, 0, '${NOW}');
        INSERT INTO sources (id, fts_rowid, project_id, type, title, folder) VALUES ('a', 1, 'p', 'video', 'Saved', 'f');
        INSERT INTO source_collections VALUES ('a', 'c1');
        INSERT INTO source_tags VALUES ('a', 't1')`);
    })();
    const stampsBefore = JSON.stringify({ p: { mode: "changes", id: "01J0000000000000000000000", count: 7 } });
    setMeta(old, "projectStamps", stampsBefore);
    const rows = (db: Database.Database) => ({
      sources: db.prepare("SELECT * FROM main.sources").all(),
      colls: db.prepare("SELECT * FROM main.source_collections").all(),
      tags: db.prepare("SELECT * FROM main.source_tags").all(),
      projects: db.prepare("SELECT * FROM main.projects").all(),
    });
    const before = rows(old);
    expect(before.sources).toHaveLength(1);
    old.pragma("wal_checkpoint(TRUNCATE)");
    old.close();
    // The words are in the file the version before left (or the rest of this test would prove nothing).
    const was = await rawIndexBytes(root);
    for (const x of all(w)) expect(was.includes(x), x).toBe(true);

    const db = openIndex(root);
    raws.push(db);
    const newest = Math.max(...readdirSync(migrationsUrl()).filter((f) => /^\d{4}\.sql$/.test(f)).map((f) => Number(f.slice(0, 4))));
    expect(newest).toBeGreaterThanOrEqual(6);
    expect(getMeta(db, "schemaVersion")).toBe(String(newest));
    for (const t of FIVE) expect(tablesOf(db, "main"), t).not.toContain(t);
    expect(getMeta(db, "needsRebuild")).toBeUndefined();
    expect(getMeta(db, "projectStamps")).toBe(stampsBefore);
    expect(rows(db)).toEqual(before);
    expect(search(db, {}).items).toMatchObject([{ id: "a", title: "Saved" }]);
    db.pragma("wal_checkpoint(TRUNCATE)");
    const open = await rawIndexBytes(root);
    for (const x of all(w)) expect(open.includes(x), x).toBe(false);
    db.close();
    const closed = await rawIndexBytes(root);
    for (const x of all(w)) expect(closed.includes(x), x).toBe(false);
  });

  it("E3: the next opening of a current index of the version before does not rebuild, and search answers as before", async () => {
    const old = rawDb();
    old.exec(FIVE_SQL);
    old.prepare("INSERT OR REPLACE INTO collections VALUES (?,?,?,?)").run(made.plain.collection, pid, null, PLAIN.collection);
    old.prepare("INSERT OR REPLACE INTO tags VALUES (?,?,?,?)").run(made.plain.tag, pid, PLAIN.tag, null);
    old.prepare("INSERT OR REPLACE INTO participants VALUES (?,?,?)").run(made.plain.kept, pid, PLAIN.kept);
    old.prepare("INSERT OR REPLACE INTO sessions VALUES (?,?,?)").run(made.plain.session, pid, PLAIN.session);
    old.prepare("INSERT OR REPLACE INTO consents VALUES (?,?,?,?,?,?,?)").run(made.plain.consent, pid, made.plain.kept, PLAIN.scope, PLAIN.consentDate, PLAIN.expires, null);
    setMeta(old, "schemaVersion", "5");
    const stampsBefore = getMeta(old, "projectStamps");
    expect(stampsBefore).toBeDefined();
    old.close();

    const o = await opening();
    expect({ needs: o.needs, rebuilt: o.rebuilt }).toEqual({ needs: undefined, rebuilt: false });
    expect(await isIndexStale(lib.root, o.h.db, ring)).toBe(false);
    expect(getMeta(o.h.db, "needsRebuild")).toBeUndefined();
    expect(getMeta(o.h.db, "projectStamps")).toBe(stampsBefore);
    const listed = search(o.h.db, { projectId: pid });
    expect(listed.items.map((i) => i.title)).toEqual(["Harbour ledger"]);
    expect(listed.incomplete).toBeFalsy();
    expect(search(o.h.db, { text: "harbour" }).total).toBe(1);
  });
});

describe("FR-1108 (2): the in-memory half is as it was", () => {
  it("E5: an unlocked encrypted project's records are loaded into memory and dropped at its lock; the file holds none of them", async () => {
    const o = await opening();
    expect(o.rebuilt).toBe(false);
    await o.repo.unlockProject(sid, "pw");
    expect(o.repo.indexErrors).toEqual([]);
    expect(held(o.h.db, sid)).toEqual({ collections: 1, tags: 1, participants: 2, sessions: 1, consents: 1 });
    expect(o.h.db.prepare("SELECT name FROM temp.t_collections WHERE project_id = ?").all(sid)).toEqual([{ name: SEALED.collection }]);
    expect(o.h.db.prepare("SELECT scope, date, expires FROM temp.t_consents WHERE project_id = ?").all(sid)).toEqual([
      { scope: SEALED.scope, date: SEALED.consentDate, expires: SEALED.expires },
    ]);
    expect(held(o.h.db, pid)).toEqual({ collections: 0, tags: 0, participants: 0, sessions: 0, consents: 0 }); // a plain project's are nowhere
    for (const t of FIVE) expect(tablesOf(o.h.db, "main"), t).not.toContain(t);
    expect(tablesOf(o.h.db, "temp")).not.toContain("v_tags");
    o.h.db.pragma("wal_checkpoint(TRUNCATE)");
    const unlocked = await rawIndexBytes();
    for (const w of [...all(SEALED), ...all(PLAIN)]) expect(unlocked.includes(w), w).toBe(false);
    await o.repo.lockProject(sid);
    expect(held(o.h.db, sid)).toEqual({ collections: 0, tags: 0, participants: 0, sessions: 0, consents: 0 });
    o.h.db.pragma("wal_checkpoint(TRUNCATE)");
    const locked = await rawIndexBytes();
    for (const w of all(SEALED)) expect(locked.includes(w), w).toBe(false);
  });

  it("E6: the note of FR-1042 is written for a project that held a record and no source, of whichever kind, and not for one that held nothing", () => {
    const db = openIndexAt(join(tmp, "e6.sqlite"));
    raws.push(db);
    const none = () => ({ collections: [], tags: [], participants: [], sessions: [], consents: [] });
    const one = (project: string) => ({
      collections: [{ id: newId(), projectId: project, name: "c" }],
      // a tag of the 'workspace' scope: the row is kept under the project that lists it, not under its scope
      tags: [{ id: newId(), scope: "workspace", name: "listed tag" }],
      participants: [{ id: newId(), projectId: project, code: "P-1", consentIds: [] }],
      sessions: [{ id: newId(), projectId: project, date: "2026-01-01", participantIds: [] }],
      consents: [{ id: newId(), projectId: project, participantId: newId(), scope: "s", date: "2026-01-01" }],
    });
    for (const kind of FIVE) {
      const project = newId();
      indexProjectEntities(db, { project: { id: project }, ...none(), [kind]: one(project)[kind] });
      expect(held(db, project), kind).toEqual({ collections: 0, tags: 0, participants: 0, sessions: 0, consents: 0, [kind]: 1 });
      purgeProject(db, project, "sharer");
      expect(droppedWithSharer(db, project), kind).toBe(true);
      expect(held(db, project), kind).toEqual({ collections: 0, tags: 0, participants: 0, sessions: 0, consents: 0 });
    }
    const empty = newId();
    indexProjectEntities(db, { project: { id: empty }, ...none() });
    purgeProject(db, empty, "sharer");
    expect(droppedWithSharer(db, empty)).toBe(false);
    // Nothing of this reached the file's own tables.
    for (const t of FIVE) expect(tablesOf(db, "main"), t).not.toContain(t);
  });
});
