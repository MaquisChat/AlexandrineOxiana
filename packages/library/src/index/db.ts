/**
 * SQLite index (`library.sqlite`): schema, migrations, indexing and lookups. The files are the
 * record; this is a rebuildable cache.
 *
 * R30: for an encrypted project only manifest-level fields reach the persistent database. All other
 * content (titles, creators, extracted text, CJK bigrams, DOI/ISBN/platform/sha256 keys, collection
 * and tag names, consents ...) is written to the connection's in-memory TEMP schema (`t_*` tables,
 * `PRAGMA temp_store = MEMORY`) while the project is unlocked, and dropped on lock. TEMP views
 * (`v_*`) present both stores as one to `search` and `findSourceBy`.
 */
import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { primary, type ConsentRecord, type Collection, type Participant, type Project, type Session, type SourceFile, type SourceType, type Tag } from "@ao/core";
import type { ReviewItemRow } from "../repo/review.js";
import { openForOverwriteSync, overwriteDetachedSync } from "../fs/shred.js";
import { migrationsUrl } from "../resources.js";
import { annotationChunks, cjkBigrams, commentChunks, commentWords } from "./text.js";

export type IndexDb = Database.Database;

export const INDEX_FILE = "library.sqlite";

export interface SourceRow {
  id: string;
  projectId: string;
  type: SourceType;
  /** Primary title variant ("" while the source's project is locked). */
  title: string;
  creatorsText: string;
  issuedYear?: string;
  folder: string;
  needsReview: boolean;
  /** True while only manifest-level data is available (encrypted project, locked). */
  locked: boolean;
  /** The extra text needed to match every term. Absent when the record alone matches. */
  matchedIn?: "annotation" | "comment";
  /** The saved comments exceed the searchable text limit. */
  commentsPartial?: true;
  /** Only part of its annotations' text is searchable (more than 2 MB or 10,000 annotations; R161 b). */
  annotationsPartial?: true;
}

/** How long a busy log waits before it is tried again in the background (FR-833 round 28, Ruling R-Q2: 30 s). */
export const LOG_RETRY_MS = 30_000;

/** Owns the live connection so a rebuild can swap it; everything that writes must go through it. */
export class IndexHandle {
  private conn: IndexDb;
  private begun = 0;
  private active = 0;
  private gate: Promise<void> | undefined;
  private readonly loaders = new Set<Promise<void>>();

  beginWrite(): void {
    this.begun++;
    this.active++;
  }
  endWrite(): void {
    this.active--;
  }
  get writesBegun(): number {
    return this.begun;
  }
  get writesActive(): boolean {
    return this.active !== 0;
  }
  async withLiveDb<T>(step: (db: IndexDb) => T): Promise<T> {
    while (this.gate) await this.gate;
    return step(this.conn);
  }
  /** The unlock loader keeps its connection across journal and source reads. */
  async loadOnLiveDb(load: (db: IndexDb) => Promise<unknown>): Promise<void> {
    await this.withLiveDb(async (db) => {
      const loading = load(db);
      const done = loading.then(() => {}, () => {});
      this.loaders.add(done);
      try {
        await loading;
      } finally {
        this.loaders.delete(done);
      }
    });
  }
  /** Announces a load that begins later (a rebuild's, before it ends its swap); ended by the returned function. */
  announceLoad(): () => void {
    let ended!: () => void;
    const done = new Promise<void>((r) => (ended = r));
    this.loaders.add(done);
    return () => {
      this.loaders.delete(done);
      ended();
    };
  }
  claimSwap(gate: Promise<void>): void {
    this.gate = gate;
  }
  waitForLoaders(): Promise<void[]> | undefined {
    if (this.loaders.size) return Promise.all(this.loaders);
  }
  releaseSwap(gate: Promise<void>): void {
    if (this.gate === gate) this.gate = undefined;
  }
  /** FR-973: for each rebuild pass under way, the sources changed meanwhile. */
  private readonly watched = new Set<Set<string>>();
  /** The sources whose earlier state the live index can hold: changed while it was built, or not written into it yet. */
  private behind = new Set<string>();
  /** A rebuild pass begins: `swapped` when its index is in place, `ended` in any case. */
  watchWrites(): { swapped: () => void; ended: () => void } {
    // A change committed before the pass is in the files it reads.
    const changed = new Set<string>();
    this.watched.add(changed);
    return { swapped: () => (this.behind = changed), ended: () => this.watched.delete(changed) };
  }
  /** A source's change is committed and its index write begins (before any wait, so also while a swap is under way). */
  writing(id: string): void {
    this.behind.add(id);
    for (const w of this.watched) w.add(id);
  }
  /** A source's current state was written into the live index. */
  wrote(id: string): void {
    this.behind.delete(id);
  }
  isBehind(id: string): boolean {
    return this.behind.has(id);
  }
  private readonly logRetryMs: number;
  /** A scrub of the log is owed (it was busy, or WAL could not be restored): retried by `timer`. */
  private owed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  constructor(readonly root: string, opts: { logRetryMs?: number } = {}) {
    this.logRetryMs = opts.logRetryMs ?? LOG_RETRY_MS;
    const o = openIndexScrubbed(join(root, INDEX_FILE));
    this.conn = o.db;
    if (o.scrub === "busy" || !o.walRestored) this.owe();
  }
  get db(): IndexDb {
    return this.conn;
  }
  get isOpen(): boolean {
    return this.conn.open;
  }
  /** True while a scrub of the log is owed (read by tests). */
  get logOwed(): boolean {
    return this.owed;
  }
  /**
   * Empties the write-ahead log and zeroes the file that held it (`scrubLog`). Busy, or WAL not restored: owed, and
   * tried again in the background every `logRetryMs` until it succeeds or the index closes. Never throws.
   */
  scrubLog(opts: { wait?: boolean } = {}): LogScrub {
    const r = scrubLog(this.conn, opts);
    if (r.scrub === "busy" || !r.walRestored) this.owe();
    else {
      this.owed = false;
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    return r.scrub;
  }
  /** Marks the scrub owed and starts the one retry timer (never more than one; none on a closed connection). */
  private owe(): void {
    this.owed = true;
    if (!this.conn.open || this.timer !== undefined) return;
    this.timer = setTimeout(() => this.tick(), this.logRetryMs);
    this.timer.unref?.();
  }
  /** The background retry: one try without the busy wait (a refused try costs about a millisecond). */
  private tick(): void {
    this.timer = undefined;
    if (!this.conn.open) return;
    this.scrubLog({ wait: false });
  }
  /**
   * Closes the connection, first emptying the write-ahead log (FR-833, R868 1 b): the log is emptied by a short switch
   * of journal mode and the detached file zeroed (FR-833 round 28); refused (another connection attached): TRUNCATE as
   * before. The retry timer goes first, so none survives a close. A scrub that is busy here is left to the next open.
   */
  close(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.conn.open) return;
    scrubLog(this.conn);
    this.conn.close();
  }
  /** Closes the current connection (if open) and opens `<root>/library.sqlite` again. */
  reopen(): IndexDb {
    this.close();
    const o = openIndexScrubbed(join(this.root, INDEX_FILE));
    this.conn = o.db;
    if (o.scrub === "busy" || !o.walRestored) this.owe();
    else this.owed = false;
    return this.conn;
  }
}

/** Opens (creating and migrating if needed) `<root>/library.sqlite`. */
export function openIndex(root: string): IndexDb {
  return openIndexAt(join(root, INDEX_FILE));
}

/** Opens the index at an explicit path (rebuild uses a temporary file). */
export function openIndexAt(path: string): IndexDb {
  return openIndexScrubbed(path).db;
}

/** `openIndexAt`, with the result of the open's scrub of the log (the handle owes it when busy). */
function openIndexScrubbed(path: string): { db: IndexDb; scrub: LogScrub; walRestored: boolean } {
  const db = new Database(path, { timeout: 1000 });
  try {
    db.pragma("journal_mode = WAL");
    db.pragma("synchronous = NORMAL");
    db.pragma("secure_delete = ON");
    db.pragma("temp_store = MEMORY");
    migrate(db);
    db.exec(TEMP_SQL);
  } catch (err) {
    db.close();
    throw err;
  }
  // FR-833 (R868 1 b; round 28): every open empties the log before the index is used (nothing to do when it is absent or
  // empty), so a scrub a destruction owed — it stayed busy, or the process ended first — is made now: a short switch of
  // journal mode lets SQLite empty and unlink the log, and the detached file is zeroed. Refused (another connection
  // attached): TRUNCATE as before. Busy, the open goes on and the handle retries in the background.
  const r = scrubLog(db);
  return { db, ...r };
}

/** Throws unless a `wal_checkpoint(TRUNCATE)` fully succeeded. */
export function checkpointTruncate(db: IndexDb): void {
  const r = db.pragma("wal_checkpoint(TRUNCATE)") as Array<{ busy: number; log: number; checkpointed: number }>;
  if (r[0] && r[0].busy !== 0) throw new Error("index checkpoint failed: the database is busy");
}

/**
 * What a scrub of the log did. `scrubbed`: no frame is left in any file, and the log that held them (if any) was zeroed
 * or never held words; `emptied`: the switch was refused and TRUNCATE succeeded (the frames in no file, their blocks
 * freed unzeroed); `busy`: the log may still hold frames in the file.
 */
export type LogScrub = "scrubbed" | "emptied" | "busy";

/** Test seam, honoured only when NODE_ENV is "test": runs between the scrub's two switches of journal mode. */
export const indexSeams: { betweenSwitches?: () => void } = {};

const modeOf = (db: IndexDb): string => String(db.pragma("main.journal_mode", { simple: true }));

/**
 * Empties the index's write-ahead log and zeroes the file that held it (FR-833 round 28). Synchronous throughout: no
 * other JavaScript runs between its steps. The log is opened first through the guarded open (one name only); a short
 * switch of `main`'s journal mode to DELETE lets SQLite checkpoint completely and unlink the log (it refuses while
 * another connection is attached), the switch back to WAL and one read of `main` make the new side files, and the held
 * descriptor is then zeroed only when no name reaches it. Refused: TRUNCATE as before. On Windows: TRUNCATE (FR-833's
 * Windows half). `wait: false` turns the busy wait off for the whole scrub, both switches and the TRUNCATE (the
 * background retry never blocks), and restores the earlier value after. Never throws.
 */
export function scrubLog(db: IndexDb, opts: { wait?: boolean } = {}): { scrub: LogScrub; walRestored: boolean } {
  try {
    if (!db.open || db.inTransaction) return { scrub: "busy", walRestored: true };
  } catch {
    return { scrub: "busy", walRestored: true };
  }
  let previous: unknown;
  try {
    if (opts.wait === false) {
      previous = db.pragma("busy_timeout", { simple: true });
      db.pragma("busy_timeout = 0");
    }
    return scrubSteps(db);
  } catch {
    return { scrub: "busy", walRestored: true };
  } finally {
    if (previous !== undefined) {
      try {
        db.pragma(`busy_timeout = ${Number(previous)}`);
      } catch {
        // closed
      }
    }
  }
}

/** `scrubLog`'s steps, with the connection's busy wait as the caller set it. */
function scrubSteps(db: IndexDb): { scrub: LogScrub; walRestored: boolean } {
  const wal = `${db.name}-wal`;
  let nothingToZero = false;
  zero: {
    if (process.platform === "win32") {
      nothingToZero = true;
      break zero;
    }
    let mode: string;
    try {
      mode = modeOf(db);
    } catch {
      break zero;
    }
    if (mode === "wal") {
      let size = 0;
      try {
        size = lstatSync(wal).size;
      } catch {
        size = 0; // absent
      }
      if (size === 0) {
        nothingToZero = true;
        break zero;
      }
    }
    const fd = openForOverwriteSync(wal);
    let left = false;
    try {
      try {
        db.pragma("main.journal_mode = DELETE");
      } catch {
        // refused (another connection attached, a statement running): read back below
      }
      try {
        left = modeOf(db) === "delete";
      } catch {
        left = false;
      }
      if (!left) break zero;
      if (process.env.NODE_ENV === "test") indexSeams.betweenSwitches?.();
      try {
        db.pragma("main.journal_mode = WAL");
      } catch {
        // refused: read back below, owed
      }
      let walRestored = false;
      try {
        walRestored = modeOf(db) === "wal";
      } catch {
        walRestored = false;
      }
      try {
        db.prepare("SELECT 1 FROM main.meta LIMIT 1").get(); // the new -wal and -shm exist, as after an open
      } catch {
        // the next use makes them
      }
      let zeroed = false;
      if (fd !== undefined) {
        try {
          zeroed = overwriteDetachedSync(fd);
        } catch {
          // freed with its bytes, as before
        }
      }
      return { scrub: zeroed ? "scrubbed" : "emptied", walRestored };
    } finally {
      if (fd !== undefined) {
        try {
          closeSync(fd);
        } catch {
          // closed
        }
      }
    }
  }
  // The fallback: today's TRUNCATE.
  try {
    const r = db.pragma("wal_checkpoint(TRUNCATE)") as Array<{ busy: number }>;
    let walRestored = true;
    try {
      walRestored = modeOf(db) === "wal";
    } catch {
      walRestored = false;
    }
    if (r[0] && r[0].busy !== 0) return { scrub: "busy", walRestored };
    return { scrub: nothingToZero ? "scrubbed" : "emptied", walRestored };
  } catch {
    return { scrub: "busy", walRestored: true };
  }
}

function migrationFiles(): Array<{ version: number; file: string }> {
  return readdirSync(migrationsUrl())
    .filter((f) => /^\d{4}\.sql$/.test(f))
    .sort()
    .map((f) => ({ version: Number(f.slice(0, 4)), file: f }));
}

/** Applies pending migrations in order; each runs in a transaction and records `schemaVersion` in meta. */
function migrate(db: IndexDb): void {
  const hasMeta = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='meta'").get() !== undefined;
  const current = hasMeta ? Number(getMeta(db, "schemaVersion") ?? 0) : 0;
  for (const m of migrationFiles()) {
    if (m.version <= current) continue;
    const sql = readFileSync(new URL(m.file, migrationsUrl()), "utf8");
    db.transaction(() => {
      db.exec(sql);
      setMeta(db, "schemaVersion", String(m.version));
    })();
  }
}

export function getMeta(db: IndexDb, key: string): string | undefined {
  return (db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined)?.value;
}

export function setMeta(db: IndexDb, key: string, value: string): void {
  db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
}

export function deleteMeta(db: IndexDb, key: string): void {
  db.prepare("DELETE FROM meta WHERE key = ?").run(key);
}

// ---------------------------------------------------------------------------------------------
// TEMP schema (in memory, per connection): content of unlocked encrypted projects.

const FTS_COLUMNS = `source_id UNINDEXED, project_id UNINDEXED, title_all, creators, container, extracted_text, cjk_bigrams,
  tokenize = 'unicode61 remove_diacritics 2'`;
const ANNOTATION_FTS_COLUMNS = `source_id UNINDEXED, project_id UNINDEXED, annotations, annotation_bigrams,
  tokenize = 'unicode61 remove_diacritics 2'`;

const TEMP_SQL = `
CREATE TEMP TABLE IF NOT EXISTS t_sources (
  id TEXT PRIMARY KEY, fts_rowid INTEGER NOT NULL UNIQUE, project_id TEXT NOT NULL, type TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '', creators_text TEXT NOT NULL DEFAULT '', issued_year TEXT, folder TEXT NOT NULL,
  needs_review INTEGER NOT NULL DEFAULT 0, locked INTEGER NOT NULL DEFAULT 0, platform TEXT, platform_post_id TEXT,
  doi TEXT, isbn13 TEXT, sha256s_json TEXT NOT NULL DEFAULT '[]', annotations_partial INTEGER NOT NULL DEFAULT 0,
  comments_partial INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS temp.t_sources_project ON t_sources (project_id);
CREATE INDEX IF NOT EXISTS temp.t_sources_platform_post ON t_sources (platform, platform_post_id);
CREATE INDEX IF NOT EXISTS temp.t_sources_doi ON t_sources (doi);
CREATE TEMP TABLE IF NOT EXISTS t_source_hashes (source_id TEXT NOT NULL, sha256 TEXT NOT NULL, PRIMARY KEY (source_id, sha256));
CREATE INDEX IF NOT EXISTS temp.t_source_hashes_sha ON t_source_hashes (sha256);
CREATE TEMP TABLE IF NOT EXISTS t_source_isbns (source_id TEXT NOT NULL, isbn13 TEXT NOT NULL, PRIMARY KEY (source_id, isbn13));
CREATE INDEX IF NOT EXISTS temp.t_source_isbns_isbn ON t_source_isbns (isbn13);
CREATE TEMP TABLE IF NOT EXISTS t_assets (
  id TEXT PRIMARY KEY, source_id TEXT NOT NULL, role TEXT NOT NULL, kind TEXT NOT NULL, path TEXT NOT NULL,
  sha256 TEXT NOT NULL, bytes INTEGER NOT NULL, mime TEXT NOT NULL, encrypted INTEGER NOT NULL
);
CREATE TEMP TABLE IF NOT EXISTS t_source_collections (source_id TEXT NOT NULL, collection_id TEXT NOT NULL, PRIMARY KEY (source_id, collection_id));
CREATE TEMP TABLE IF NOT EXISTS t_source_tags (source_id TEXT NOT NULL, tag_id TEXT NOT NULL, PRIMARY KEY (source_id, tag_id));
CREATE TEMP TABLE IF NOT EXISTS t_collections (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, parent_id TEXT, name TEXT NOT NULL);
CREATE TEMP TABLE IF NOT EXISTS t_tags (id TEXT NOT NULL, scope TEXT NOT NULL, name TEXT NOT NULL, color TEXT, project_id TEXT NOT NULL DEFAULT '', PRIMARY KEY (id, project_id));
CREATE TEMP TABLE IF NOT EXISTS t_participants (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, code TEXT NOT NULL);
CREATE TEMP TABLE IF NOT EXISTS t_sessions (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, date TEXT NOT NULL);
CREATE TEMP TABLE IF NOT EXISTS t_consents (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, participant_id TEXT NOT NULL, scope TEXT NOT NULL, date TEXT NOT NULL,
  expires TEXT, withdrawn_at TEXT
);
-- FR-1042: projects whose rows here were dropped by the lock of another project opened by the same key (ids only).
CREATE TEMP TABLE IF NOT EXISTS t_dropped_with_sharer (project_id TEXT PRIMARY KEY);
CREATE VIRTUAL TABLE IF NOT EXISTS temp.t_source_text USING fts5(${FTS_COLUMNS});
CREATE VIRTUAL TABLE IF NOT EXISTS temp.t_annotation_text USING fts5(${ANNOTATION_FTS_COLUMNS});
CREATE TEMP TABLE IF NOT EXISTS t_annotation_chunks (
  source_id TEXT NOT NULL, seq INTEGER NOT NULL, fts_rowid INTEGER NOT NULL, sha256 TEXT NOT NULL, PRIMARY KEY (source_id, seq)
);
CREATE INDEX IF NOT EXISTS temp.t_annotation_chunks_rowid ON t_annotation_chunks (fts_rowid);

CREATE VIRTUAL TABLE IF NOT EXISTS temp.t_comment_text USING fts5(
  source_id UNINDEXED, project_id UNINDEXED, comments, comment_bigrams,
  tokenize = 'unicode61 remove_diacritics 2'
);
INSERT INTO temp.t_comment_text (t_comment_text, rank) VALUES ('secure-delete', 1);
CREATE TEMP TABLE IF NOT EXISTS t_comment_chunks (
  source_id TEXT NOT NULL, seq INTEGER NOT NULL, fts_rowid INTEGER NOT NULL, sha256 TEXT NOT NULL, PRIMARY KEY (source_id, seq)
);
CREATE INDEX IF NOT EXISTS temp.t_comment_chunks_rowid ON t_comment_chunks (fts_rowid);

CREATE TEMP VIEW IF NOT EXISTS v_sources AS
  SELECT s.id, s.project_id, s.type,
         COALESCE(t.title, s.title) AS title, COALESCE(t.creators_text, s.creators_text) AS creators_text,
         s.issued_year, s.folder, COALESCE(t.needs_review, s.needs_review) AS needs_review,
         CASE WHEN s.locked = 1 AND t.id IS NULL THEN 1 ELSE 0 END AS locked,
         COALESCE(t.annotations_partial, s.annotations_partial) AS annotations_partial,
         COALESCE(t.comments_partial, s.comments_partial) AS comments_partial
  FROM main.sources s LEFT JOIN temp.t_sources t ON t.id = s.id;
-- A tag id listed by several unlocked encrypted projects is one tag.
CREATE TEMP VIEW IF NOT EXISTS v_tags AS
  SELECT id, scope, name, color FROM main.tags
  UNION ALL SELECT id, MIN(scope), MIN(name), MIN(color) FROM temp.t_tags GROUP BY id;
CREATE TEMP VIEW IF NOT EXISTS v_hashes AS
  SELECT source_id, sha256 FROM main.source_hashes UNION ALL SELECT source_id, sha256 FROM temp.t_source_hashes;
CREATE TEMP VIEW IF NOT EXISTS v_isbns AS
  SELECT source_id, isbn13 FROM main.source_isbns UNION ALL SELECT source_id, isbn13 FROM temp.t_source_isbns;
CREATE TEMP VIEW IF NOT EXISTS v_source_collections AS
  SELECT source_id, collection_id FROM main.source_collections UNION ALL SELECT source_id, collection_id FROM temp.t_source_collections;
CREATE TEMP VIEW IF NOT EXISTS v_source_tags AS
  SELECT source_id, tag_id FROM main.source_tags UNION ALL SELECT source_id, tag_id FROM temp.t_source_tags;
`;

interface Store {
  sources: string;
  hashes: string;
  isbns: string;
  fts: string;
  /** Annotation text (R161 b): its FTS table and the chunk table (rowid and hash per chunk). */
  annFts: string;
  annChunks: string;
  commentFts: string;
  commentChunks: string;
  assets: string;
  colls: string;
  tags: string;
  /** Pseudo-`main.`/`temp.` prefix for project-level tables. */
  collections: string;
  tagTable: string;
  participants: string;
  sessions: string;
  consents: string;
}
const MAIN: Store = {
  sources: "main.sources", hashes: "main.source_hashes", isbns: "main.source_isbns", fts: "main.source_text",
  annFts: "main.annotation_text", annChunks: "main.annotation_chunks",
  commentFts: "main.comment_text", commentChunks: "main.comment_chunks",
  assets: "main.assets", colls: "main.source_collections", tags: "main.source_tags", collections: "main.collections",
  tagTable: "main.tags", participants: "main.participants", sessions: "main.sessions", consents: "main.consents",
};
const TEMP: Store = {
  sources: "temp.t_sources", hashes: "temp.t_source_hashes", isbns: "temp.t_source_isbns", fts: "temp.t_source_text",
  annFts: "temp.t_annotation_text", annChunks: "temp.t_annotation_chunks",
  commentFts: "temp.t_comment_text", commentChunks: "temp.t_comment_chunks",
  assets: "temp.t_assets", colls: "temp.t_source_collections", tags: "temp.t_source_tags", collections: "temp.t_collections",
  tagTable: "temp.t_tags", participants: "temp.t_participants", sessions: "temp.t_sessions", consents: "temp.t_consents",
};

// ---------------------------------------------------------------------------------------------
// Normalisation of identifiers (used both when indexing and when looking up).

export function normalizeDoi(doi: string): string {
  return doi.trim().replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/i, "").toLowerCase();
}

/** ISBN-13 digits from a valid ISBN-10 or ISBN-13 (hyphens/spaces allowed); undefined when invalid. */
export function normalizeIsbn13(isbn: string): string | undefined {
  const s = isbn.replace(/[\s-]/g, "").toUpperCase();
  const check13 = (d: string) => {
    let sum = 0;
    for (let i = 0; i < 12; i++) sum += Number(d[i]) * (i % 2 === 0 ? 1 : 3);
    return (10 - (sum % 10)) % 10;
  };
  if (/^\d{13}$/.test(s)) return check13(s) === Number(s[12]) ? s : undefined;
  if (!/^\d{9}[\dX]$/.test(s)) return undefined;
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += Number(s[i]) * (10 - i);
  sum += s[9] === "X" ? 10 : Number(s[9]);
  if (sum % 11 !== 0) return undefined;
  const core = `978${s.slice(0, 9)}`;
  return `${core}${check13(core)}`;
}

function creatorName(c: { family?: string; given?: string; literal?: string; handle?: string }): string {
  if (c.family && c.given) return `${c.family}, ${c.given}`;
  return c.family || c.literal || c.handle || c.given || "";
}

function needsReview(sf: SourceFile): boolean {
  return Object.values(sf.verification).some((v) => v.status === "conflict" || v.status === "unverified");
}

// ---------------------------------------------------------------------------------------------
// Indexing

interface Detail {
  id: string;
  projectId: string;
  type: string;
  title: string;
  creatorsText: string;
  issuedYear: string | null;
  folder: string;
  needsReview: boolean;
  locked: boolean;
  platform: string | null;
  platformPostId: string | null;
  doi: string | null;
  isbns: string[];
  sha256s: string[];
}

interface FtsText {
  titleAll: string;
  creators: string;
  container: string;
}

function putSource(db: IndexDb, S: Store, d: Detail, fts: FtsText | null, extractedText: string | undefined): void {
  const existing = db.prepare(`SELECT fts_rowid FROM ${S.sources} WHERE id = ?`).get(d.id) as { fts_rowid: number } | undefined;
  const ftsRowid =
    existing?.fts_rowid ?? (db.prepare(`SELECT COALESCE(MAX(fts_rowid), 0) + 1 AS n FROM ${S.sources}`).get() as { n: number }).n;
  db.prepare(
    `INSERT INTO ${S.sources} (id, fts_rowid, project_id, type, title, creators_text, issued_year, folder, needs_review, locked,
        platform, platform_post_id, doi, isbn13, sha256s_json)
     VALUES (@id, @ftsRowid, @projectId, @type, @title, @creatorsText, @issuedYear, @folder, @needsReview, @locked,
        @platform, @platformPostId, @doi, @isbn13, @sha)
     ON CONFLICT(id) DO UPDATE SET project_id=excluded.project_id, type=excluded.type, title=excluded.title,
        creators_text=excluded.creators_text, issued_year=excluded.issued_year, folder=excluded.folder,
        needs_review=excluded.needs_review, locked=excluded.locked, platform=excluded.platform,
        platform_post_id=excluded.platform_post_id, doi=excluded.doi, isbn13=excluded.isbn13,
        sha256s_json=excluded.sha256s_json,
        annotations_partial=excluded.annotations_partial, comments_partial=excluded.comments_partial`,
  ).run({
    ...d,
    ftsRowid,
    needsReview: d.needsReview ? 1 : 0,
    locked: d.locked ? 1 : 0,
    isbn13: d.isbns[0] ?? null,
    sha: JSON.stringify(d.sha256s),
  });
  db.prepare(`DELETE FROM ${S.hashes} WHERE source_id = ?`).run(d.id);
  for (const h of d.sha256s) db.prepare(`INSERT OR IGNORE INTO ${S.hashes} (source_id, sha256) VALUES (?, ?)`).run(d.id, h);
  db.prepare(`DELETE FROM ${S.isbns} WHERE source_id = ?`).run(d.id);
  for (const i of d.isbns) db.prepare(`INSERT OR IGNORE INTO ${S.isbns} (source_id, isbn13) VALUES (?, ?)`).run(d.id, i);

  const old = db.prepare(`SELECT extracted_text FROM ${S.fts} WHERE rowid = ?`).get(ftsRowid) as { extracted_text: string } | undefined;
  db.prepare(`DELETE FROM ${S.fts} WHERE rowid = ?`).run(ftsRowid);
  if (!fts) return;
  const extracted = extractedText ?? old?.extracted_text ?? "";
  const bigrams = cjkBigrams([fts.titleAll, fts.creators, fts.container, extracted].join("\n"));
  db.prepare(
    `INSERT INTO ${S.fts} (rowid, source_id, project_id, title_all, creators, container, extracted_text, cjk_bigrams)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(ftsRowid, d.id, d.projectId, fts.titleAll, fts.creators, fts.container, extracted, bigrams);
}

/** Reuse unchanged chunks (R161 b). Include the project id in the hash because it keys the purge on lock. */
function putChunks(
  db: IndexDb, S: Store, sourceId: string, projectId: string, kind: "annotation" | "comment",
  { chunks, partial }: { chunks: string[]; partial: boolean },
): void {
  const fts = kind === "annotation" ? S.annFts : S.commentFts;
  const chunkTable = kind === "annotation" ? S.annChunks : S.commentChunks;
  const old = db.prepare(`SELECT seq, fts_rowid, sha256 FROM ${chunkTable} WHERE source_id = ? ORDER BY seq`).all(sourceId) as Array<{ seq: number; fts_rowid: number; sha256: string }>;
  if (!chunks.length && !old.length && !partial) return;
  const insert = db.prepare(`INSERT INTO ${fts} (source_id, project_id, ${kind}s, ${kind}_bigrams) VALUES (?, ?, ?, ?)`);
  const drop = db.prepare(`DELETE FROM ${fts} WHERE rowid = ?`);
  const record = db.prepare(`INSERT OR REPLACE INTO ${chunkTable} (source_id, seq, fts_rowid, sha256) VALUES (?, ?, ?, ?)`);
  chunks.forEach((text, seq) => {
    const sha = chunkHash(projectId, text);
    const prev = old[seq];
    if (prev && prev.sha256 === sha) return;
    if (prev) drop.run(prev.fts_rowid);
    const words = kind === "comment" ? commentWords(text) : text;
    const rowid = Number(insert.run(sourceId, projectId, words, cjkBigrams(text)).lastInsertRowid);
    record.run(sourceId, seq, rowid, sha);
  });
  for (const prev of old.slice(chunks.length)) drop.run(prev.fts_rowid);
  db.prepare(`DELETE FROM ${chunkTable} WHERE source_id = ? AND seq >= ?`).run(sourceId, chunks.length);
  db.prepare(`UPDATE ${S.sources} SET ${kind}s_partial = ? WHERE id = ?`).run(partial ? 1 : 0, sourceId);
}

/** Remove both kinds of chunked text, including the search terms stored by FTS. */
function clearChunks(db: IndexDb, fts: string, chunkTable: string, sourceId: string): void {
  for (const r of db.prepare(`SELECT fts_rowid FROM ${chunkTable} WHERE source_id = ?`).all(sourceId) as Array<{ fts_rowid: number }>) {
    db.prepare(`DELETE FROM ${fts} WHERE rowid = ?`).run(r.fts_rowid);
  }
  db.prepare(`DELETE FROM ${chunkTable} WHERE source_id = ?`).run(sourceId);
}

function clearSourceText(db: IndexDb, S: Store, id: string): void {
  clearChunks(db, S.annFts, S.annChunks, id);
  clearChunks(db, S.commentFts, S.commentChunks, id);
}

/**
 * Whether the index holds comment text of this source, in the persistent tables or in an unlocked project's memory
 * tables (the pair the writer fills, `putChunks`). Read only. A locked project's memory rows are purged: false.
 */
export function commentsIndexed(db: IndexDb, sourceId: string): boolean {
  return [MAIN, TEMP].some((S) => db.prepare(
    `SELECT 1 FROM ${S.commentChunks} c JOIN ${S.commentFts} t ON t.rowid = c.fts_rowid WHERE c.source_id = ? LIMIT 1`,
  ).get(sourceId) !== undefined);
}

export interface IndexSourceOptions {
  /** Eligible comment bodies only, in capture order. Omission clears any stale comments. */
  commentText?: string;
  /** The source belongs to an encrypted project (R30): only manifest-level fields go to the persistent DB. */
  protected?: boolean;
  /** With `protected`: also write the content to the in-memory TEMP schema (the project is unlocked). Default true. */
  withTemp?: boolean;
}

/**
 * The hashes by which a source's files are recognised as already in the project. Destroyed files (retention, R92) are
 * no longer duplicate keys: a re-import is not "already here".
 */
export function duplicateHashes({ source, assets }: Pick<SourceFile, "source" | "assets">): string[] {
  const destroyed = new Set(assets.filter((a) => a.status === "destroyed").map((a) => a.id));
  return [
    ...new Set(
      [...Object.entries(source.provenance.fileHashes).filter(([k]) => !destroyed.has(k)).map(([, h]) => h), ...assets.filter((a) => !destroyed.has(a.id)).map((a) => a.sha256)].map((h) =>
        h.toLowerCase(),
      ),
    ),
  ];
}

/** In `annotations_partial`, beside its 1 ("only part is searchable"): the source's annotations could not be read when it was indexed (FR-1005). */
export const ANNOTATIONS_UNREAD = 2;
/** Beside it: the words the index holds are those of a list begun anew meanwhile, not of the ones that could not be read. */
const ANNOTATIONS_ANEW = 4;

const chunkHash = (projectId: string, text: string) => createHash("sha256").update(projectId).update("\u0000").update(text).digest("hex");

/** Whether the words the index holds of a plain source's annotations are those of `sf` (FR-1005). */
export function holdsAnnotationsOf(db: IndexDb, sf: SourceFile): boolean {
  const held = db.prepare(`SELECT sha256 FROM ${MAIN.annChunks} WHERE source_id = ? ORDER BY seq`).all(sf.source.id) as Array<{ sha256: string }>;
  const { chunks } = annotationChunks(sf.annotations);
  return held.length === chunks.length && chunks.every((text, i) => held[i]!.sha256 === chunkHash(sf.source.projectIds[0] ?? "", text));
}

/**
 * Indexes (or re-indexes) one source. `extractedText` undefined keeps any text indexed earlier.
 * The text of its annotations comes from `sf.annotations` (callers that read source.json from
 * disk load annotations.json too, see load.ts); like the rest of the content it goes to TEMP only
 * when the source is protected (R30). Annotations that are counted but could not be read now (no
 * hash, see SourceFile) are not gone: the words the index holds of them stay, and the source is marked
 * (ANNOTATIONS_UNREAD), to be made again once they can be read and hold other words (`isIndexStale`; FR-1005). The words
 * of a list begun anew meanwhile take their place until then.
 */
export function indexSource(db: IndexDb, sf: SourceFile, extractedText?: string, opts: IndexSourceOptions = {}): void {
  const s = sf.source;
  const projectId = s.projectIds[0] ?? "";
  const sha256s = duplicateHashes(sf);
  const isbns = [...new Set((s.identifiers.isbn ?? []).map(normalizeIsbn13).filter((x): x is string => x !== undefined))];
  const detail: Detail = {
    id: s.id,
    projectId,
    type: s.type,
    title: primary(s.title),
    creatorsText: s.creators.map(creatorName).filter(Boolean).join("; "),
    issuedYear: s.issued ? s.issued.slice(0, 4) : null,
    folder: s.folder,
    needsReview: needsReview(sf),
    locked: false,
    platform: s.identifiers.platform ?? null,
    platformPostId: s.identifiers.platformPostId ?? null,
    doi: s.identifiers.doi ? normalizeDoi(s.identifiers.doi) : null,
    isbns,
    sha256s,
  };
  const fts = {
    titleAll: s.title.variants.map((v) => v.value).join(" • "),
    creators: detail.creatorsText,
    container: s.container ? s.container.variants.map((v) => v.value).join(" • ") : "",
  };
  const prot = opts.protected === true;
  db.transaction(() => {
    const S = prot ? TEMP : MAIN;
    if (prot) {
      putSource(db, MAIN, manifestDetail(detail), null, undefined);
      clearSourceText(db, MAIN, s.id);
      if (opts.withTemp === false) {
        deleteSourceFrom(db, TEMP, s.id);
        replaceMembership(db, s.id, s.projectIds, null);
        return;
      }
    } else if (db.prepare("SELECT 1 FROM temp.t_sources WHERE id = ?").get(s.id)) {
      // v_sources and the search tiers join by id. A plain replacement must not
      // inherit an unlocked project's content, even if the project changes.
      deleteSourceFrom(db, TEMP, s.id);
    }
    const unread = sf.annotationCount !== undefined && !sf.annotationsSha256;
    const anew = unread && sf.annotations.length > 0;
    const held = unread ? (db.prepare(`SELECT annotations_partial AS partial FROM ${S.sources} WHERE id = ?`).get(s.id) as { partial: number } | undefined) : undefined;
    putSource(db, S, detail, fts, extractedText);
    const keep = unread && !!sf.annotationCount && !anew && !((held?.partial ?? 0) & ANNOTATIONS_ANEW);
    if (keep) db.prepare(`UPDATE ${S.sources} SET annotations_partial = ? WHERE id = ?`).run(held?.partial ?? 0, s.id);
    else putChunks(db, S, s.id, projectId, "annotation", annotationChunks(sf.annotations));
    if (unread) db.prepare(`UPDATE ${S.sources} SET annotations_partial = annotations_partial | ? WHERE id = ?`).run(ANNOTATIONS_UNREAD | (anew ? ANNOTATIONS_ANEW : 0), s.id);
    putChunks(db, S, s.id, projectId, "comment", commentChunks(opts.commentText ?? ""));
    db.prepare(`DELETE FROM ${S.assets} WHERE source_id = ?`).run(s.id);
    for (const a of sf.assets) {
      db.prepare(`INSERT OR REPLACE INTO ${S.assets} (id, source_id, role, kind, path, sha256, bytes, mime, encrypted) VALUES (?,?,?,?,?,?,?,?,?)`).run(
        a.id, s.id, a.role, a.kind, a.path, a.sha256, a.bytes, a.mime, a.encrypted ? 1 : 0,
      );
    }
    replaceMembership(db, s.id, s.projectIds, { collectionIds: s.collectionIds, tagIds: s.tagIds, S });
  })();
}

function manifestDetail(d: Detail): Detail {
  return {
    ...d, title: "", creatorsText: "", needsReview: false, locked: true, platform: null, platformPostId: null, doi: null, isbns: [], sha256s: [],
  };
}

function replaceMembership(
  db: IndexDb,
  id: string,
  projectIds: string[],
  m: { collectionIds: string[]; tagIds: string[]; S: Store } | null,
): void {
  db.prepare("DELETE FROM main.source_projects WHERE source_id = ?").run(id);
  for (const p of projectIds) db.prepare("INSERT OR IGNORE INTO main.source_projects VALUES (?, ?)").run(id, p);
  if (!m) return;
  db.prepare(`DELETE FROM ${m.S.colls} WHERE source_id = ?`).run(id);
  for (const c of m.collectionIds) db.prepare(`INSERT OR IGNORE INTO ${m.S.colls} VALUES (?, ?)`).run(id, c);
  db.prepare(`DELETE FROM ${m.S.tags} WHERE source_id = ?`).run(id);
  for (const t of m.tagIds) db.prepare(`INSERT OR IGNORE INTO ${m.S.tags} VALUES (?, ?)`).run(id, t);
}

/** Indexes a source of a locked project from its manifest entry only: type and year, no titles, no text. */
export function indexLockedSource(
  db: IndexDb,
  e: { id: string; projectId: string; type: string; issuedYear?: string; folder: string },
): void {
  db.transaction(() => {
    putSource(
      db,
      MAIN,
      {
        id: e.id, projectId: e.projectId, type: e.type, title: "", creatorsText: "", issuedYear: e.issuedYear ?? null,
        folder: e.folder, needsReview: false, locked: true, platform: null, platformPostId: null, doi: null, isbns: [], sha256s: [],
      },
      null,
      undefined,
    );
    clearSourceText(db, MAIN, e.id);
    deleteSourceFrom(db, TEMP, e.id);
    replaceMembership(db, e.id, [e.projectId], null);
  })();
}

function deleteSourceFrom(db: IndexDb, S: Store, id: string): void {
  const r = db.prepare(`SELECT fts_rowid FROM ${S.sources} WHERE id = ?`).get(id) as { fts_rowid: number } | undefined;
  if (r) db.prepare(`DELETE FROM ${S.fts} WHERE rowid = ?`).run(r.fts_rowid);
  clearSourceText(db, S, id);
  for (const t of [S.sources, S.hashes, S.isbns, S.assets, S.colls, S.tags]) {
    db.prepare(`DELETE FROM ${t} WHERE ${t === S.sources ? "id" : "source_id"} = ?`).run(id);
  }
}

export function removeSource(db: IndexDb, id: string): void {
  db.transaction(() => {
    deleteSourceFrom(db, MAIN, id);
    deleteSourceFrom(db, TEMP, id);
    db.prepare("DELETE FROM main.source_projects WHERE source_id = ?").run(id);
  })();
}

/**
 * Drops everything held in memory for an encrypted project (called when it is locked).
 * FR-1042, `note`: what becomes of the note that this project's rows were dropped by the lock of another project opened
 * by the same key (`droppedWithSharer`); the note is in memory and goes with this connection (a rebuild puts a new one
 * in place). "own": the purge is the project's own (its own lock, its own reload): the note is removed. "sharer": the
 * lock is the other project's: if anything of this project was held, the note is written. "keep": the purge belongs to
 * the reload that puts those rows back: the note stays as it is until that reload has ended (`forgetDroppedWithSharer`).
 */
export function purgeProject(db: IndexDb, projectId: string, note: "own" | "sharer" | "keep" = "own"): void {
  db.transaction(() => {
    const ids = (db.prepare("SELECT id FROM temp.t_sources WHERE project_id = ?").all(projectId) as Array<{ id: string }>).map((r) => r.id);
    let held = ids.length;
    for (const id of ids) deleteSourceFrom(db, TEMP, id);
    for (const t of ["t_collections", "t_participants", "t_sessions", "t_consents"]) {
      held += db.prepare(`DELETE FROM temp.${t} WHERE project_id = ?`).run(projectId).changes;
    }
    // tags listed in the project's project.json go with it whatever their scope ('workspace' included)
    held += db.prepare("DELETE FROM temp.t_tags WHERE project_id = ?").run(projectId).changes;
    // safety net: anything else still keyed by the project
    db.prepare("DELETE FROM temp.t_source_text WHERE project_id = ?").run(projectId);
    db.prepare("DELETE FROM temp.t_comment_text WHERE project_id = ?").run(projectId);
    db.prepare("DELETE FROM temp.t_comment_chunks WHERE source_id NOT IN (SELECT id FROM temp.t_sources)").run();
    db.prepare("DELETE FROM temp.t_annotation_text WHERE project_id = ?").run(projectId);
    db.prepare("DELETE FROM temp.t_annotation_chunks WHERE source_id NOT IN (SELECT id FROM temp.t_sources)").run();
    if (note === "own") db.prepare("DELETE FROM temp.t_dropped_with_sharer WHERE project_id = ?").run(projectId);
    else if (note === "sharer" && held > 0) db.prepare("INSERT OR IGNORE INTO temp.t_dropped_with_sharer (project_id) VALUES (?)").run(projectId);
  })();
}

/** FR-1042: whether the project's memory rows were dropped by the lock of a project that shares its key and are not back yet. */
export function droppedWithSharer(db: IndexDb, projectId: string): boolean {
  return db.prepare("SELECT 1 FROM temp.t_dropped_with_sharer WHERE project_id = ?").get(projectId) !== undefined;
}

/** FR-1042: the rows a sharer's lock dropped are back (the reload ran to its end with the key in place): the note goes. */
export function forgetDroppedWithSharer(db: IndexDb, projectId: string): void {
  db.prepare("DELETE FROM temp.t_dropped_with_sharer WHERE project_id = ?").run(projectId);
}

export function indexProject(db: IndexDb, p: Project, locked = false): void {
  db.prepare(
    `INSERT INTO main.projects (id, name, folder, encrypted, locked, created_at) VALUES (?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET name=excluded.name, folder=excluded.folder, encrypted=excluded.encrypted,
       locked=excluded.locked, created_at=excluded.created_at`,
  ).run(p.id, p.name, p.folder, p.encryption.enabled ? 1 : 0, locked ? 1 : 0, p.createdAt);
}

/** Collections, tags and fieldwork records of a project: persistent when plain, TEMP when encrypted (R30). */
export function indexProjectEntities(
  db: IndexDb,
  data: { project: { id: string }; collections: Collection[]; tags: Tag[]; participants: Participant[]; sessions: Session[]; consents: ConsentRecord[] },
  prot: boolean,
): void {
  const S = prot ? TEMP : MAIN;
  db.transaction(() => {
    for (const c of data.collections) db.prepare(`INSERT OR REPLACE INTO ${S.collections} VALUES (?,?,?,?)`).run(c.id, c.projectId, c.parentId ?? null, c.name);
    for (const t of data.tags) {
      if (prot) db.prepare("INSERT OR REPLACE INTO temp.t_tags VALUES (?,?,?,?,?)").run(t.id, t.scope, t.name, t.color ?? null, data.project.id);
      else db.prepare(`INSERT OR REPLACE INTO ${S.tagTable} VALUES (?,?,?,?)`).run(t.id, t.scope, t.name, t.color ?? null);
    }
    for (const p of data.participants) db.prepare(`INSERT OR REPLACE INTO ${S.participants} VALUES (?,?,?)`).run(p.id, p.projectId, p.code);
    for (const s of data.sessions) db.prepare(`INSERT OR REPLACE INTO ${S.sessions} VALUES (?,?,?)`).run(s.id, s.projectId, s.date);
    for (const c of data.consents) {
      db.prepare(`INSERT OR REPLACE INTO ${S.consents} VALUES (?,?,?,?,?,?,?)`).run(c.id, c.projectId, c.participantId, c.scope, c.date, c.expires ?? null, c.withdrawn?.at ?? null);
    }
  })();
}

/** Inserts or replaces a review-queue row (a cache of `review/pending.jsonl`, R31). */
export function upsertReviewItem(db: IndexDb, row: ReviewItemRow): void {
  db.prepare("INSERT OR REPLACE INTO review_items (id, project_id, batch_id, source_id, kind, status, payload_json, created_at) VALUES (?,?,?,?,?,?,?,?)").run(
    row.id, row.projectId, row.batchId ?? null, row.sourceId ?? null, row.kind, row.status, JSON.stringify(row.payload), row.createdAt,
  );
}

// ---------------------------------------------------------------------------------------------
// Lookups

export type SourceQuery = { platform: string; postId: string } | { doi: string } | { isbn: string } | { sha256: string };

export const SOURCE_COLUMNS =
  "s.id, s.project_id, s.type, s.title, s.creators_text, s.issued_year, s.folder, s.needs_review, s.locked, s.annotations_partial, s.comments_partial";

export interface RawRow {
  id: string;
  project_id: string;
  type: SourceType;
  title: string;
  creators_text: string;
  issued_year: string | null;
  folder: string;
  needs_review: number;
  locked: number;
  annotations_partial: number;
  comments_partial: number;
}

export function toRow(r: RawRow): SourceRow {
  return {
    id: r.id,
    projectId: r.project_id,
    type: r.type,
    title: r.title,
    creatorsText: r.creators_text,
    ...(r.issued_year ? { issuedYear: r.issued_year } : {}),
    folder: r.folder,
    needsReview: r.needs_review === 1,
    locked: r.locked === 1,
    ...(r.comments_partial === 1 ? { commentsPartial: true as const } : {}),
    ...(r.annotations_partial & 1 ? { annotationsPartial: true as const } : {}),
  };
}

/** Finds sources by a stable external identifier (duplicate detection at import). */
export function findSourceBy(db: IndexDb, q: SourceQuery): SourceRow[] {
  let ids: string;
  let params: unknown[];
  if ("platform" in q) {
    ids = "SELECT id FROM main.sources WHERE platform = ? AND platform_post_id = ? UNION SELECT id FROM temp.t_sources WHERE platform = ? AND platform_post_id = ?";
    params = [q.platform, q.postId, q.platform, q.postId];
  } else if ("doi" in q) {
    const doi = normalizeDoi(q.doi);
    ids = "SELECT id FROM main.sources WHERE doi = ? UNION SELECT id FROM temp.t_sources WHERE doi = ?";
    params = [doi, doi];
  } else if ("isbn" in q) {
    const isbn = normalizeIsbn13(q.isbn);
    if (!isbn) return [];
    ids = "SELECT source_id FROM v_isbns WHERE isbn13 = ?";
    params = [isbn];
  } else {
    ids = "SELECT source_id FROM v_hashes WHERE sha256 = ?";
    params = [q.sha256.toLowerCase()];
  }
  const sql = `SELECT DISTINCT ${SOURCE_COLUMNS} FROM v_sources s WHERE s.id IN (${ids}) ORDER BY s.id`;
  return (db.prepare(sql).all(...params) as RawRow[]).map(toRow);
}

