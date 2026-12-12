/** Multilingual full-text search over the index (persistent store plus the in-memory store of unlocked encrypted projects). */
import type { SourceType } from "@ao/core";
import { SOURCE_COLUMNS, getMeta, toRow, type IndexDb, type RawRow, type SourceRow } from "./db.js";
import { InvalidInputError } from "../repo/errors.js";
import { buildMatchQuery, matchTerms } from "./text.js";

export interface SearchQuery {
  /** A locked project may list only its persisted manifest, even if TEMP cleanup failed. */
  manifestOnly?: boolean;
  text?: string;
  projectId?: string;
  types?: SourceType[];
  collectionId?: string;
  /** Sources carrying ALL of these tags. */
  tagIds?: string[];
  limit?: number;
  offset?: number;
  /** The bound on each term's matches in a search of several terms (default MAX_TERM_MATCHES). */
  maxTermMatches?: number;
}

/**
 * A page of sources. `incomplete`: the index is awaiting a rebuild (R161 a), so some content
 * (annotation text) is not searchable yet; the interface says so.
 */
export interface SearchResult {
  total: number;
  items: SourceRow[];
  incomplete?: true;
}

// The FTS tables are named unqualified (source_text, t_source_text, annotation_text,
// t_annotation_text, comment_text, t_comment_text) so MATCH and bm25() can refer to them.
export function search(db: IndexDb, q: SearchQuery): SearchResult {
  const where: string[] = [];
  const params: unknown[] = [];
  if (q.projectId) {
    where.push("EXISTS (SELECT 1 FROM main.source_projects p WHERE p.source_id = s.id AND p.project_id = ?)");
    params.push(q.projectId);
  }
  if (q.types && q.types.length > 0) {
    where.push(`s.type IN (${q.types.map(() => "?").join(",")})`);
    params.push(...q.types);
  }
  const limit = Math.max(0, Math.floor(q.limit ?? 50));
  const offset = Math.max(0, Math.floor(q.offset ?? 0));
  if (q.manifestOnly) {
    if (!q.projectId || q.text || q.collectionId || q.tagIds?.length) return { total: 0, items: [], ...incomplete(db) };
    where.push("s.locked = 1");
    const from = `FROM main.sources s WHERE ${where.join(" AND ")}`;
    const total = (db.prepare(`SELECT COUNT(*) AS n ${from}`).get(...params) as { n: number }).n;
    const rows = db.prepare(`SELECT s.id, s.project_id, s.type, s.issued_year, s.folder, s.locked,
      '' AS title, '' AS creators_text, 0 AS needs_review, 0 AS annotations_partial, 0 AS comments_partial
      ${from} ORDER BY s.id LIMIT ? OFFSET ?`).all(...params, limit, offset) as RawRow[];
    return { total, items: rows.map(toRow), ...incomplete(db) };
  }
  if (q.collectionId) {
    where.push("EXISTS (SELECT 1 FROM v_source_collections c WHERE c.source_id = s.id AND c.collection_id = ?)");
    params.push(q.collectionId);
  }
  for (const t of new Set(q.tagIds ?? [])) {
    where.push("EXISTS (SELECT 1 FROM v_source_tags g WHERE g.source_id = s.id AND g.tag_id = ?)");
    params.push(t);
  }
  const match = q.text ? buildMatchQuery(q.text) : undefined;

  if (!match) {
    const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const total = (db.prepare(`SELECT COUNT(*) AS n FROM v_sources s ${w}`).get(...params) as { n: number }).n;
    const rows = db
      .prepare(`SELECT ${SOURCE_COLUMNS} FROM v_sources s ${w} ORDER BY s.title COLLATE NOCASE, s.id LIMIT ? OFFSET ?`)
      .all(...params, limit, offset) as RawRow[];
    return { total, items: rows.map(toRow), ...incomplete(db) };
  }

  // Each term has a lowest matching tier per source (record 0, annotation 1, comment 2).
  // Requiring all terms and taking the maximum of those minima gives the first tier
  // that satisfies the whole query, including terms found in different chunks (N1).
  // Only ids and tiers are combined, with project scope applied inside every lookup (N5).
  const recTerms = [...new Set(matchTerms(q.text!))];
  const annTerms = [...new Set(matchTerms(q.text!, "annotation_bigrams"))];
  const commentTerms = [...new Set(matchTerms(q.text!, "comment_bigrams"))];
  if (recTerms.length > MAX_QUERY_TERMS) throw new InvalidInputError(`Use at most ${MAX_QUERY_TERMS} words in a search.`);
  // A matching row's source is found through its rowid (sources.fts_rowid, annotation_chunks), never
  // by reading the FTS row's own columns, which would read its text.
  const scope = q.projectId ? " AND x.id IN (SELECT source_id FROM main.source_projects WHERE project_id = ?)" : "";
  const scopeArgs = q.projectId ? [q.projectId] : [];
  const FROM = {
    rec: `source_text JOIN (SELECT id, fts_rowid FROM main.sources) x ON x.fts_rowid = source_text.rowid WHERE source_text MATCH ?`,
    tRec: `t_source_text JOIN (SELECT id, fts_rowid FROM temp.t_sources) x ON x.fts_rowid = t_source_text.rowid WHERE t_source_text MATCH ?`,
    ann: `annotation_text JOIN (SELECT source_id AS id, fts_rowid FROM main.annotation_chunks) x ON x.fts_rowid = annotation_text.rowid WHERE annotation_text MATCH ?`,
    tAnn: `t_annotation_text JOIN (SELECT source_id AS id, fts_rowid FROM temp.t_annotation_chunks) x ON x.fts_rowid = t_annotation_text.rowid WHERE t_annotation_text MATCH ?`,
    com: `comment_text JOIN (SELECT source_id AS id, fts_rowid FROM main.comment_chunks) x ON x.fts_rowid = comment_text.rowid WHERE comment_text MATCH ?`,
    tCom: `t_comment_text JOIN (SELECT source_id AS id, fts_rowid FROM temp.t_comment_chunks) x ON x.fts_rowid = t_comment_text.rowid WHERE t_comment_text MATCH ?`,
  };
  const tables = [
    [FROM.rec, recTerms, 0], [FROM.tRec, recTerms, 0],
    [FROM.ann, annTerms, 1], [FROM.tAnn, annTerms, 1],
    [FROM.com, commentTerms, 2], [FROM.tCom, commentTerms, 2],
  ] as const;
  const idSet = tables.map(([from, , tier]) => `SELECT x.id, ${tier} AS tier FROM ${from}${scope}`).join(" UNION ALL ");
  const idSetArgs = (i: number) => tables.flatMap(([, terms]) => [terms[i]!, ...scopeArgs]);
  let order = recTerms.map((_, i) => i);
  if (recTerms.length > 1) {
    // The bound counts the searched project's matches only (N6); it also orders the terms, rarest first.
    const cap = q.maxTermMatches ?? MAX_TERM_MATCHES;
    const counts = recTerms.map((_, i) => termMatches(db, tables.map(([from, terms]) => [from, terms[i]!]), cap, scope, scopeArgs));
    if (counts.some((n) => n === 0)) return { total: 0, items: [], ...incomplete(db) }; // a term found nowhere: nothing to combine
    if (counts.some((n) => n > cap)) {
      throw new InvalidInputError("This search matches too many sources to combine its words. Use a more specific word, or fewer words.");
    }
    order = order.sort((a, b) => counts[a]! - counts[b]!);
  }
  const rarest = order[0]!;
  const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const sql = `
    WITH cand AS MATERIALIZED (
      SELECT id AS source_id, MAX(tier) AS tier FROM (
        ${order.map(() => `SELECT id, MIN(tier) AS tier FROM (${idSet}) GROUP BY id`).join("\n        UNION ALL ")}
      ) GROUP BY id HAVING COUNT(*) = ${order.length}
    ), rec AS (
      SELECT source_id, MIN(rank) AS rank FROM (
        SELECT x.id AS source_id, bm25(source_text, ${RECORD_WEIGHTS}) AS rank FROM ${FROM.rec} AND x.id IN (SELECT source_id FROM cand)
        UNION ALL SELECT x.id, bm25(t_source_text, ${RECORD_WEIGHTS}) FROM ${FROM.tRec} AND x.id IN (SELECT source_id FROM cand)
      ) GROUP BY source_id
    ), ann AS (
      SELECT source_id, MIN(rank) AS rank FROM (
        SELECT x.id AS source_id, bm25(annotation_text) AS rank FROM ${FROM.ann} AND x.id IN (SELECT source_id FROM cand)
        UNION ALL SELECT x.id, bm25(t_annotation_text) FROM ${FROM.tAnn} AND x.id IN (SELECT source_id FROM cand)
      ) GROUP BY source_id
    ), com AS (
      SELECT source_id, MIN(rank) AS rank FROM (
        SELECT x.id AS source_id, bm25(comment_text) AS rank FROM ${FROM.com} AND x.id IN (SELECT source_id FROM cand WHERE tier = 2)
        UNION ALL SELECT x.id, bm25(t_comment_text) FROM ${FROM.tCom} AND x.id IN (SELECT source_id FROM cand WHERE tier = 2)
      ) GROUP BY source_id
    ), hits AS (
      SELECT c.source_id, c.tier, COALESCE(r.rank, a.rank, m.rank, 0) AS rank FROM cand c
      LEFT JOIN rec r ON r.source_id = c.source_id
      LEFT JOIN ann a ON a.source_id = c.source_id AND c.tier = 1
      LEFT JOIN com m ON m.source_id = c.source_id AND c.tier = 2
    )
    SELECT ${SOURCE_COLUMNS}, h.tier, COUNT(*) OVER () AS total
    FROM hits h JOIN v_sources s ON s.id = h.source_id ${w}
    ORDER BY h.tier, h.rank, s.id LIMIT ? OFFSET ?`;
  const args = [...order.flatMap(idSetArgs), match, match, annTerms[rarest]!, annTerms[rarest]!, commentTerms[rarest]!, commentTerms[rarest]!, ...params];
  const rows = db.prepare(sql).all(...args, limit, offset) as Array<RawRow & { tier: number; total: number }>;
  let total = rows[0]?.total;
  if (total === undefined) {
    // A page past the end: count without a page.
    total = offset === 0 ? 0 : (db.prepare(sql.replace(/ORDER BY h\.tier[^]*$/u, "LIMIT 1")).get(...args) as { total: number } | undefined)?.total ?? 0;
  }
  const items = rows.map((r) => {
    const row = toRow(r);
    if (r.tier > 0) row.matchedIn = r.tier === 1 ? "annotation" : "comment";
    return row;
  });
  return { total, items, ...incomplete(db) };
}

/** At most this many terms in one text search (each one is a set of matches to intersect). */
export const MAX_QUERY_TERMS = 16;
/** In a search of several terms, a term may match at most this many rows (records, annotation and comment chunks). */
export const MAX_TERM_MATCHES = 50_000;

/** How many rows a term matches in the six tables (`[from, expression]`), in scope, counting at most `cap` + 1. */
function termMatches(db: IndexDb, tables: Array<[string, string]>, cap: number, scope: string, scopeArgs: string[]): number {
  let n = 0;
  for (const [from, expr] of tables) {
    n += (db.prepare(`SELECT COUNT(*) AS n FROM (SELECT 1 FROM ${from}${scope} LIMIT ?)`).get(expr, ...scopeArgs, cap + 1 - n) as { n: number }).n;
    if (n > cap) break;
  }
  return n;
}

/** Weights of source_text's columns for bm25: source_id, project_id, title_all, creators, container, extracted_text, cjk_bigrams. */
const RECORD_WEIGHTS = "0, 0, 10, 4, 4, 1, 1";

/**
 * R161 (a): while the index awaits a rebuild (an older index was migrated) every answer says so. Not for the
 * "destroyed-text" mark (FR-833, R868 4): that index is complete (the rebuild only rewrites its file), so no answer
 * says it is incomplete.
 */
function incomplete(db: IndexDb): { incomplete?: true } {
  const mark = getMeta(db, "needsRebuild");
  return mark !== undefined && mark !== "destroyed-text" ? { incomplete: true } : {};
}
