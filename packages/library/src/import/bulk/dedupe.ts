/**
 * Duplicate detection for a batch against the index's dedupe keys (R59, R30) plus an in-batch key
 * set, never by reading every source per item:
 *
 *   - same file (SHA-256), same DOI, same ISBN: indexed lookups (`findSourceBy`; the TEMP schema
 *     holds an unlocked encrypted project's keys) restricted to the project's live sources;
 *   - fuzzy (title + first creator + year): the project's title/creator/year keys are read from the
 *     index once per batch into buckets by (first creator, year), so each item compares only with
 *     its bucket and the neighbouring years;
 *   - every source the batch creates or merges into is added to the in-batch keys at once, so two
 *     identical files in one batch give one created source and one duplicate even before the index
 *     catches up.
 *
 * FR-973: a rebuild of the index swaps its connection, so none is kept: every lookup asks the live one, waiting while a
 * swap closes the index and while an encrypted project's rows are loaded again. A new index can lack a source written
 * while it was built (until the rebuild's next pass), or hold its earlier state, so at the first lookup on each
 * connection those of the project's sources are read from their files into the in-batch keys. A key can be out of date (a
 * file destroyed, a DOI corrected), in the batch or in the index, which is written after the change: so every match by an
 * exact key is confirmed in the source's record.
 */
import { normalizeTitle, primary, toIsbn13, type DupKey, type SourceFile } from "@ao/core";
import { duplicateHashes, findSourceBy, normalizeDoi, normalizeIsbn13, type IndexDb, type IndexHandle } from "../../index/db.js";
import { LibraryClosedError } from "../../repo/errors.js";

type Existing = DupKey & { sourceId: string };
type SourceRecord = Pick<SourceFile, "source" | "assets">;
/** Exact key → the ids that have it, the latest added last. */
type Keys = Map<string, string[]>;

const familyOf = (creatorsText: string) => creatorsText.split(";")[0]!.split(",")[0]!.trim();
const bucketKey = (family: string, year: number) => `${normalizeTitle(family)}|${year}`;
const yearOf = (y: string | undefined) => {
  const m = y?.match(/\d{4}/);
  return m ? Number(m[0]) : null;
};

/** What the duplicate check reads besides the index. */
export interface DedupeProject {
  id: string;
  /** Its content is in the index's in-memory rows only (R30). */
  encrypted: boolean;
  /** Whether the project has the source now: sources added during the batch (e.g. dropped files) count too. */
  has(id: string): boolean;
  /** The ids of its sources now, from its own record. */
  ids(): string[];
  /** One source's record and assets from its files; undefined when it cannot be read. */
  read(id: string): Promise<SourceRecord | undefined>;
}

export class BatchDedupe {
  private readonly sha: Keys = new Map();
  private readonly doi: Keys = new Map();
  private readonly isbn: Keys = new Map();
  private buckets: Map<string, Existing[]> | null = null;
  /** Fuzzy keys of sources added before the buckets were loaded. */
  private readonly early: Existing[] = [];

  /** Placeholders of sources queued but not stored yet. */
  private readonly pending = new Set<string>();

  /** Sources whose keys are in the in-batch keys. */
  private readonly added = new Set<string>();
  /** FR-1024: the hash of an original that was not stored → the sources that came in with its converted file, the latest last. */
  private readonly originals: Keys = new Map();
  /** The connection the project's sources were last compared with. */
  private compared: IndexDb | undefined;

  constructor(
    private readonly index: IndexHandle,
    private readonly project: DedupeProject,
    /** Waits for `p`, or until the caller must stop (it then rejects with the stop's reason). */
    private readonly until: <T>(p: Promise<T>) => Promise<T>,
  ) {}

  /** Runs `step` on the live connection, once every source of the project is in it or in the in-batch keys (see above). */
  private async live<T>(step: (db: IndexDb) => T): Promise<T> {
    for (;;) {
      const got = await this.until(
        this.index.withLiveDb((db): { value: T } | { loading: Promise<unknown> } | { db: IndexDb; missing: string[] } => {
          // Closed, and no swap under way: the library closed, or a swap failed. The batch's condition, never the item's.
          if (!db.open) throw new LibraryClosedError();
          const loading = this.project.encrypted ? this.index.waitForLoaders() : undefined;
          if (loading) return { loading };
          if (db === this.compared) return { value: step(db) };
          const rows = db.prepare("SELECT id FROM v_sources WHERE project_id = ? AND locked = 0").all(this.project.id) as Array<{ id: string }>;
          const indexed = new Set(rows.map((r) => r.id));
          return { db, missing: this.project.ids().filter((id) => (!indexed.has(id) && !this.added.has(id)) || this.index.isBehind(id)) };
        }),
      );
      if ("value" in got) return got.value;
      if ("loading" in got) {
        await this.until(got.loading);
        continue;
      }
      for (const id of got.missing) {
        const sf = await this.until(this.project.read(id));
        if (sf) this.add(sf);
      }
      this.compared = got.db;
    }
  }

  /** Asks the index once: rejects when it cannot be asked at all. */
  ready(): Promise<void> {
    return this.live(() => undefined);
  }

  /** Whether the index holds an asset entry (any status) of this source with this hash (Z4, I1). */
  async hasAsset(sourceId: string, sha256: string): Promise<boolean> {
    const sql = "SELECT 1 FROM main.assets WHERE source_id = ? AND sha256 = ? UNION ALL SELECT 1 FROM temp.t_assets WHERE source_id = ? AND sha256 = ? LIMIT 1";
    return this.live((db) => db.prepare(sql).get(sourceId, sha256, sourceId, sha256) !== undefined);
  }

  private alive(id: string): boolean {
    return id.startsWith("pending:") ? this.pending.has(id) : this.project.has(id);
  }

  /** The exact keys among a candidate's keys, by the index's own rule, each with the map it belongs to. */
  private keysOf(k: Pick<DupKey, "sha256s" | "doi" | "isbns">): Array<[Keys, string]> {
    const isbns = (k.isbns ?? []).map(normalizeIsbn13).filter((v) => v !== undefined);
    return [
      ...k.sha256s.map((h): [Keys, string] => [this.sha, h.toLowerCase()]),
      ...(k.doi ? [[this.doi, normalizeDoi(k.doi)] as [Keys, string]] : []),
      ...isbns.map((v): [Keys, string] => [this.isbn, v]),
    ];
  }

  /** The exact keys of a stored source, by the index's own rule. */
  private keysOfRecord(rec: SourceRecord): Array<[Keys, string]> {
    const { doi, isbn } = rec.source.identifiers;
    return this.keysOf({ sha256s: duplicateHashes(rec), ...(doi ? { doi } : {}), ...(isbn ? { isbns: isbn } : {}) });
  }

  /** Puts `id` last under the key. A stored source stays there beside a placeholder, which may never be stored. */
  private hold(keys: Keys, key: string, id: string): void {
    const others = (keys.get(key) ?? []).filter((o) => o !== id && (!o.startsWith("pending:") || this.pending.has(o)));
    keys.set(key, [...others, id]);
  }

  /** Whether a stored source has the key in its record now. One that cannot be read keeps it, as its index row would. */
  private async confirmed(id: string, keys: Keys, key: string): Promise<boolean> {
    const rec = await this.project.read(id);
    return !rec || this.keysOfRecord(rec).some(([ks, k]) => ks === keys && k === key);
  }

  /**
   * A bucket's entry without its DOI and ISBNs when one of them is the candidate's and its source no longer has it.
   * `settled`: the keys an earlier stored match has. The first match by a key wins, so later entries are not read for it:
   * else each of many items with one ISBN would read all those before it.
   */
  private async current(e: Existing, c: DupKey, settled: Set<string>): Promise<Existing> {
    if (e.sourceId.startsWith("pending:")) return e;
    const wanted = this.keysOf(c);
    const shared = this.keysOf(e).filter(([keys, key]) => !settled.has(key) && wanted.some(([ks, k]) => ks === keys && k === key));
    for (const [keys, key] of shared) {
      if (await this.confirmed(e.sourceId, keys, key)) continue;
      const { doi: _doi, isbns: _isbns, ...rest } = e;
      return rest;
    }
    for (const [, key] of shared) settled.add(key); // only an entry kept whole
    return e;
  }

  /** The latest in-batch source under a key that is alive and still has it. */
  private async inBatch(keys: Keys, key: string, storedOnly: boolean): Promise<string | undefined> {
    for (const id of [...(keys.get(key) ?? [])].reverse()) {
      if (!this.alive(id)) continue;
      if (id.startsWith("pending:")) {
        if (!storedOnly) return id;
      } else if (await this.confirmed(id, keys, key)) return id;
      else keys.set(key, (keys.get(key) ?? []).filter((o) => o !== id));
    }
    return undefined;
  }

  /**
   * Exact keys come from the index on every lookup, so they include sources added meanwhile by anyone. The in-batch key
   * is asked again after it: that lookup may have read sources the index lacks.
   */
  private async find(keys: Keys, key: string, q: Parameters<typeof findSourceBy>[1], storedOnly = false): Promise<string | undefined> {
    const held = await this.inBatch(keys, key, storedOnly);
    if (held) return held;
    for (const { id } of await this.live((db) => findSourceBy(db, q)))
      if (this.alive(id) && (await this.confirmed(id, keys, key))) return id;
    return this.inBatch(keys, key, storedOnly);
  }

  /** The source holding a file with this SHA-256, if any. */
  bySha(sha256: string): Promise<string | undefined> {
    const h = sha256.toLowerCase();
    return this.find(this.sha, h, { sha256: h });
  }

  /** A stored source (never a queued placeholder) holding a file with this SHA-256, from the live index. */
  storedBySha(sha256: string): Promise<string | undefined> {
    const h = sha256.toLowerCase();
    return this.find(this.sha, h, { sha256: h }, true);
  }

  /** FR-1024: `id` came in converted; the file with this hash is the original it was converted from. */
  addOriginal(sha256: string, id: string): void {
    this.hold(this.originals, sha256, id);
  }

  /** The source that came in with the converted file of one of these originals, unless its files were destroyed here since. */
  async byOriginal(sha256s: string[]): Promise<string | undefined> {
    for (const h of sha256s)
      for (const id of [...(this.originals.get(h) ?? [])].reverse()) {
        if (!this.alive(id)) continue;
        const rec = await this.project.read(id);
        if (!rec || duplicateHashes(rec).length) return id;
      }
    return undefined;
  }

  private async loadBuckets(): Promise<Map<string, Existing[]>> {
    if (this.buckets) {
      await this.live(() => undefined); // a new connection's missing sources are put in the buckets
      return this.buckets;
    }
    const sql = `SELECT id, title, creators_text, issued_year, doi, isbn13 FROM main.sources WHERE project_id = ? AND locked = 0
         UNION ALL SELECT id, title, creators_text, issued_year, doi, isbn13 FROM temp.t_sources WHERE project_id = ?`;
    const rows = (await this.live((db) => db.prepare(sql).all(this.project.id, this.project.id))) as Array<{ id: string; title: string; creators_text: string; issued_year: string | null; doi: string | null; isbn13: string | null }>;
    this.buckets = new Map();
    for (const r of rows) {
      if (!this.alive(r.id)) continue;
      this.put({
        sourceId: r.id,
        sha256s: [],
        ...(r.title ? { title: r.title } : {}),
        ...(familyOf(r.creators_text) ? { firstCreatorFamily: familyOf(r.creators_text) } : {}),
        ...(r.issued_year ? { year: r.issued_year } : {}),
        ...(r.doi ? { doi: r.doi } : {}),
        ...(r.isbn13 ? { isbns: [r.isbn13] } : {}),
      });
    }
    for (const e of this.early) if (this.alive(e.sourceId)) this.put(e); // beside an indexed row, which can be older
    this.early.length = 0;
    return this.buckets;
  }

  private put(e: Existing): void {
    const y = yearOf(e.year);
    if (!this.buckets || !e.title || !e.firstCreatorFamily || y === null) return;
    const k = bucketKey(e.firstCreatorFamily, y);
    const list = this.buckets.get(k) ?? [];
    list.push(e);
    this.buckets.set(k, list);
  }

  /** The existing sources a candidate could duplicate (to pass to `findDuplicate`). */
  async candidates(c: DupKey): Promise<Existing[]> {
    const out: Existing[] = [];
    const seen = new Set<string>();
    const settled = new Set<string>();
    const add = (id: string | undefined, e: Omit<Existing, "sourceId">) => {
      if (!id || !this.alive(id) || seen.has(`${id}|${e.doi ?? ""}|${e.isbns?.[0] ?? ""}|${e.title ?? ""}`)) return;
      seen.add(`${id}|${e.doi ?? ""}|${e.isbns?.[0] ?? ""}|${e.title ?? ""}`);
      out.push({ sourceId: id, ...e });
      if (!id.startsWith("pending:")) for (const [, key] of this.keysOf(e)) settled.add(key);
    };
    for (const h of c.sha256s) add(await this.bySha(h), { sha256s: [h] });
    if (c.doi) {
      const d = normalizeDoi(c.doi);
      add(await this.find(this.doi, d, { doi: d }), { sha256s: [], doi: d });
    }
    for (const i of c.isbns ?? []) {
      const v = toIsbn13(i);
      if (!v) continue;
      add(await this.find(this.isbn, v, { isbn: v }), { sha256s: [], isbns: [v] });
    }
    const y = yearOf(c.year);
    if (c.title && c.firstCreatorFamily && y !== null) {
      const buckets = await this.loadBuckets();
      for (const yy of [y - 1, y, y + 1]) for (const e of buckets.get(bucketKey(c.firstCreatorFamily, yy)) ?? []) if (this.alive(e.sourceId)) out.push(await this.current(e, c, settled));
    }
    return out;
  }

  /**
   * A source queued to be created (not stored yet): found as `placeholder` until `dropPending`.
   * The caller stores the queue before trusting a match against a placeholder.
   */
  addPending(placeholder: string, k: DupKey): void {
    this.pending.add(placeholder);
    for (const [keys, key] of this.keysOf(k)) this.hold(keys, key, placeholder);
    const e: Existing = { sourceId: placeholder, ...k, sha256s: [] };
    if (this.buckets) this.put(e);
    else this.early.push(e);
  }

  /** Placeholders stop matching (their sources were stored, or not). */
  dropPending(placeholders: Iterable<string>): void {
    for (const p of placeholders) this.pending.delete(p);
  }

  /** Adds a source the batch created or merged into, or one the index lacks. */
  add(rec: SourceRecord): void {
    const s = rec.source;
    this.added.add(s.id);
    for (const [keys, key] of this.keysOfRecord(rec)) this.hold(keys, key, s.id);
    const c = s.creators[0];
    const family = c?.family ?? c?.literal;
    const e: Existing = {
      sourceId: s.id,
      sha256s: [],
      title: primary(s.title),
      ...(family ? { firstCreatorFamily: family } : {}),
      ...(s.issued ? { year: s.issued.slice(0, 4) } : {}),
      ...(s.identifiers.doi ? { doi: s.identifiers.doi } : {}),
      ...(s.identifiers.isbn?.length ? { isbns: s.identifiers.isbn.map(normalizeIsbn13).filter((v) => v !== undefined) } : {}),
    };
    if (this.buckets) this.put(e);
    else this.early.push(e);
  }
}
