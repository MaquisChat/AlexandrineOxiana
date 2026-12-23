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
 * while it was built (until the rebuild's next pass), so at the first lookup on each connection the project's sources
 * it lacks are read from their files into the in-batch keys.
 */
import { normalizeTitle, primary, toIsbn13, type DupKey, type SourceFile } from "@ao/core";
import { findSourceBy, normalizeDoi, type IndexDb, type IndexHandle } from "../../index/db.js";
import { LibraryClosedError } from "../../repo/errors.js";

type Existing = DupKey & { sourceId: string };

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
  /** One source from its files; undefined when it cannot be read. */
  read(id: string): Promise<SourceFile | undefined>;
}

export class BatchDedupe {
  private readonly sha = new Map<string, string>();
  private readonly doi = new Map<string, string>();
  private readonly isbn = new Map<string, string>();
  private buckets: Map<string, Existing[]> | null = null;
  /** Fuzzy keys of sources added before the buckets were loaded. */
  private readonly early: Existing[] = [];

  /** Placeholders of sources queued but not stored yet. */
  private readonly pending = new Set<string>();

  /** Sources whose keys are in the in-batch keys. */
  private readonly added = new Set<string>();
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
          return { db, missing: this.project.ids().filter((id) => !indexed.has(id) && !this.added.has(id)) };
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

  /**
   * Exact keys come from the index on every lookup, so they include sources added meanwhile by anyone. The in-batch key
   * is asked again after it: that lookup may have read sources the index lacks.
   */
  private async find(held: () => string | undefined, q: Parameters<typeof findSourceBy>[1]): Promise<string | undefined> {
    return held() ?? (await this.live((db) => findSourceBy(db, q))).find((row) => this.alive(row.id))?.id ?? held();
  }

  /** The in-batch source under a key, while it is alive. */
  private inBatch(keys: Map<string, string>, key: string): string | undefined {
    const id = keys.get(key);
    return id && this.alive(id) ? id : undefined;
  }

  /** The source holding a file with this SHA-256, if any. */
  bySha(sha256: string): Promise<string | undefined> {
    const h = sha256.toLowerCase();
    return this.find(() => this.inBatch(this.sha, h), { sha256: h });
  }

  /** A stored source (never a queued placeholder) holding a file with this SHA-256, from the live index. */
  storedBySha(sha256: string): Promise<string | undefined> {
    const h = sha256.toLowerCase();
    const stored = () => {
      const id = this.inBatch(this.sha, h);
      return id?.startsWith("pending:") ? undefined : id;
    };
    return this.find(stored, { sha256: h });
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
    const loaded = new Set<string>();
    for (const r of rows) {
      loaded.add(r.id);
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
    for (const e of this.early) if (!loaded.has(e.sourceId) && this.alive(e.sourceId)) this.put(e);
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
    const add = (id: string | undefined, e: Omit<Existing, "sourceId">) => {
      if (!id || !this.alive(id) || seen.has(`${id}|${e.doi ?? ""}|${e.isbns?.[0] ?? ""}|${e.title ?? ""}`)) return;
      seen.add(`${id}|${e.doi ?? ""}|${e.isbns?.[0] ?? ""}|${e.title ?? ""}`);
      out.push({ sourceId: id, ...e });
    };
    for (const h of c.sha256s) add(await this.bySha(h), { sha256s: [h] });
    if (c.doi) {
      const d = normalizeDoi(c.doi);
      add(await this.find(() => this.inBatch(this.doi, d), { doi: d }), { sha256s: [], doi: d });
    }
    for (const i of c.isbns ?? []) {
      const v = toIsbn13(i);
      if (!v) continue;
      add(await this.find(() => this.inBatch(this.isbn, v), { isbn: v }), { sha256s: [], isbns: [v] });
    }
    const y = yearOf(c.year);
    if (c.title && c.firstCreatorFamily && y !== null) {
      const buckets = await this.loadBuckets();
      for (const yy of [y - 1, y, y + 1]) for (const e of buckets.get(bucketKey(c.firstCreatorFamily, yy)) ?? []) if (this.alive(e.sourceId)) out.push(e);
    }
    return out;
  }

  /**
   * A source queued to be created (not stored yet): found as `placeholder` until `dropPending`.
   * The caller stores the queue before trusting a match against a placeholder.
   */
  addPending(placeholder: string, k: DupKey): void {
    this.pending.add(placeholder);
    for (const h of k.sha256s) this.sha.set(h.toLowerCase(), placeholder);
    if (k.doi) this.doi.set(normalizeDoi(k.doi), placeholder);
    for (const i of k.isbns ?? []) {
      const v = toIsbn13(i);
      if (v) this.isbn.set(v, placeholder);
    }
    const e: Existing = { sourceId: placeholder, ...k, sha256s: [] };
    if (this.buckets) this.put(e);
    else this.early.push(e);
  }

  /** Placeholders stop matching (their sources were stored, or not). */
  dropPending(placeholders: Iterable<string>): void {
    for (const p of placeholders) this.pending.delete(p);
  }

  /** Adds a source the batch created or merged into, or one the index lacks. */
  add(sf: SourceFile): void {
    const s = sf.source;
    this.added.add(s.id);
    for (const a of sf.assets) if (a.role === "original") this.sha.set(a.sha256.toLowerCase(), s.id);
    if (s.identifiers.doi) this.doi.set(normalizeDoi(s.identifiers.doi), s.id);
    for (const i of s.identifiers.isbn ?? []) {
      const v = toIsbn13(i);
      if (v) this.isbn.set(v, s.id);
    }
    const c = s.creators[0];
    const family = c?.family ?? c?.literal;
    const e: Existing = {
      sourceId: s.id,
      sha256s: [],
      title: primary(s.title),
      ...(family ? { firstCreatorFamily: family } : {}),
      ...(s.issued ? { year: s.issued.slice(0, 4) } : {}),
      ...(s.identifiers.doi ? { doi: s.identifiers.doi } : {}),
      ...(s.identifiers.isbn?.length ? { isbns: s.identifiers.isbn } : {}),
    };
    if (this.buckets) this.put(e);
    else this.early.push(e);
  }
}
