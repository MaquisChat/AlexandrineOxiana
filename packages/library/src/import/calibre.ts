/**
 * Calibre library for Bulk Import (spec 5.4; Task 24, R65). Provenance `calibre_import`.
 *
 * Calibre's `metadata.db` is never opened in place (Calibre may be running): it is copied into a
 * private (0700) folder inside the batch's work folder (`<Library>/.tmp/batch-<id>/`, swept on
 * startup as a `batch-*` leftover; for an encrypted project `batch-<id>/` in this app's private folder
 * on this computer, outside the library: FR-826, decision 38 b), opened read-only, read in full, closed, and deleted before the
 * first item is yielded; a failed copy or query deletes it too. The join: `books`, `authors`
 * (through `books_authors_link`), `identifiers`, `tags` (through `books_tags_link`), `series`
 * (through `books_series_link`; an old library may lack it) and `data`, whose rows name the format
 * files at `<library>/<books.path>/<data.name>.<format in lower case>`.
 *
 * `books.path` and `data.name` come from a file anyone could edit, so each format file must
 * resolve inside the Calibre library folder, lexically and after following symbolic links: an
 * absolute path, a ".." escape or a link pointing out skips that format file with a file note
 * (CALIBRE_FILE_NOTE; nothing outside the library is read) and the book's metadata still imports
 * (R66). A missing format file, or one that is not a regular file, is skipped with a note too
 * (refman.ts `checkFiles`); a book left with no files is a metadata-only item. Only a library whose
 * metadata.db cannot be read is an unreadable item.
 *
 * Item keys are `<library folder name>@<hash of its absolute path>#book-<id>` (stable; R63 HMAC in
 * provenance); `externalKeys` keeps the Calibre book id and uuid.
 */
import * as fsp from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Creator } from "@ao/core";
import { parseName } from "../extract/names.js";
import type { ImportSourceAdapter, ScanContext, ScanItem } from "./bulk/scan.js";
import { folderListing, scanRead } from "./bulk/scan-read.js";
import { SourceFolderNotAnsweringError } from "../fs/source-stop.js";
import { isDiskFull } from "./bulk/space.js";
import { goneInTrialScan } from "../tmp-registry.js";
import { CopyNoSpace, CopyTooLarge, CopyUnstable, CopyUnusual, UNUSUAL_STATE_REASON, cappedRows, columnsOf, copyDatabases, openCopy, plainTables, t64 } from "./sqlite-copy.js";
import { arxivOf, exportIdentity, isbnsOf, recordItem, skippedNote, tagList, text, doiOf, issnOf, type RecordFields } from "./refman.js";

export const CALIBRE_REASONS = {
  unreadable: "The Calibre library could not be read (its metadata.db is missing or damaged), so nothing was imported from it.",
  tooLarge: "The Calibre library is too large to import (its metadata.db is over 1 GB or lists too many books), so nothing was imported from it.",
  busy: "Calibre is busy saving — try again in a moment or close Calibre.",
  noSpace: "There is not enough free disk space to read the Calibre library; free some space and try again.",
  unusual: UNUSUAL_STATE_REASON,
} as const;

/** The largest metadata.db copied (R68 I1). */
export const MAX_CALIBRE_DB_BYTES = 1024 * 1024 * 1024;
const MAX_BOOKS = 200_000;
const MAX_LINK_ROWS = 2_000_000;
const REQUIRED_TABLES = ["books", "authors", "books_authors_link", "identifiers", "tags", "books_tags_link", "data"];

class CalibreUnreadable extends Error {
  constructor(public readonly reason: string) {
    super(reason);
  }
}

/** File note for a format file whose recorded location points outside the library (never the path). */
export const CALIBRE_FILE_NOTE = "attached file is outside the Calibre library";

/** Calibre's "no date" (UNDEFINED_DATE) and anything before year 1000 are not dates. */
const isRealDate = (d: string) => /^\d{4}/u.test(d) && Number(d.slice(0, 4)) >= 1000;

/** A moment as Calibre writes it ("2018-12-31 23:00:00+00:00"); one without an offset is in UTC. */
const MOMENT = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})?$/u;

/**
 * The year and month of a stored publication date (FR-1024), undefined for "no date". Calibre writes the computer's
 * midnight of the day in UTC: in Lagos, 1 January 2019 is "2018-12-31 23:00:00+00:00". So the date is read in this
 * computer's own time zone, as Calibre reads it. The day is not kept: Calibre itself says that it can be wrong by one, and
 * where a file gives no day it writes the 15th.
 */
function issuedOf(stored: string): string | undefined {
  const m = MOMENT.exec(stored);
  const at = m ? new Date(`${m[1]}T${m[2]}${m[3] ?? "Z"}`) : undefined;
  // Anything else (a bare year) is no moment to read in a time zone: its own year and month.
  const read = at && !Number.isNaN(at.getTime()) ? `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}` : stored.slice(0, 7);
  return isRealDate(read) ? read : undefined;
}

/** Calibre keeps a comma in an author's name and in an identifier as a bar, because it parts lists of them with commas. */
const withCommas = (kept: string) => kept.replaceAll("|", ",");

/** A web address: a bar in its first eight characters is the colon, which older versions of Calibre kept as a bar too. */
const addressOf = (kept: string) => withCommas(kept.slice(0, 8).replaceAll("|", ":") + kept.slice(8));

/** The author Calibre writes for a book that has none (when its window is in English). */
const NO_AUTHOR = "Unknown";

/** The name by which a source's first author is compared (common.ts `candidateKey`). */
const familyOf = (c: Creator | undefined) => c?.family ?? c?.literal;

export interface CalibreCopy {
  path: string;
  remove(): Promise<void>;
}

/** Copies `<libraryDir>/metadata.db` (and its -wal/-shm, if any) into a new 0700 folder inside `workDir` (sqlite-copy.ts). */
export async function copyCalibreDb(libraryDir: string, workDir: string, signal?: AbortSignal): Promise<CalibreCopy> {
  try {
    const copy = await copyDatabases(libraryDir, { required: ["metadata.db"] }, workDir, "calibre", MAX_CALIBRE_DB_BYTES, signal ? { signal } : {});
    return { path: copy.paths.get("metadata.db")!, remove: copy.remove };
  } catch (err) {
    if (err instanceof CopyTooLarge) throw new CalibreUnreadable(CALIBRE_REASONS.tooLarge);
    if (err instanceof CopyUnstable) throw new CalibreUnreadable(CALIBRE_REASONS.busy);
    if (err instanceof CopyNoSpace) throw new CalibreUnreadable(CALIBRE_REASONS.noSpace);
    if (err instanceof CopyUnusual) throw new CalibreUnreadable(CALIBRE_REASONS.unusual);
    throw err;
  }
}

interface BookRow {
  id: number;
  title: string | null;
  path: string | null;
  pubdate: string | null;
  uuid: string | null;
}

interface CalibreBook {
  id: number;
  fields: RecordFields;
  uuid?: string;
  /** The first author's family name as the import read it before FR-1024, when it is another one now. */
  formerFamily?: string;
  /** Relative format file locations (null: the row points outside the library). */
  files: Array<string | null>;
}

/**
 * Reads every book from a (copied) metadata.db. Every name read must be a real table (a view named
 * `books` could run any query, e.g. an endless recursive CTE); `trusted_schema` is off so schema
 * objects cannot call functions with side effects; rows are read with iterate() under caps (books
 * ≤ 200,000; each link/data table ≤ 2,000,000), past which the library is refused (R68 I1).
 */
function readBooks(dbPath: string): CalibreBook[] {
  const db = openCopy(dbPath);
  try {
    const tables = plainTables(db, [...REQUIRED_TABLES, "publishers", "books_publishers_link", "series", "books_series_link"]);
    for (const t of REQUIRED_TABLES) if (!tables.has(t)) throw new CalibreUnreadable(CALIBRE_REASONS.unreadable);
    const rows = <T>(sql: string, max: number): T[] => cappedRows<T>(db, sql, max, () => new CalibreUnreadable(CALIBRE_REASONS.tooLarge));
    const books = rows<BookRow>(`SELECT id, ${t64("title", "title")}, ${t64("path", "path")}, ${t64("pubdate", "pubdate")}, ${t64("uuid", "uuid")} FROM books ORDER BY id`, MAX_BOOKS);
    const group = <T>(list: Array<{ book: number } & T>) => {
      const m = new Map<number, T[]>();
      for (const r of list) {
        const l = m.get(r.book) ?? [];
        l.push(r);
        m.set(r.book, l);
      }
      return m;
    };
    const authors = group(rows<{ book: number; name: string }>(`SELECT l.book AS book, ${t64("a.name", "name")} FROM books_authors_link l JOIN authors a ON a.id = l.author ORDER BY l.book, l.id`, MAX_LINK_ROWS));
    const ids = group(rows<{ book: number; type: string; val: string }>(`SELECT book, ${t64("type", "type")}, ${t64("val", "val")} FROM identifiers ORDER BY book, id`, MAX_LINK_ROWS));
    const tags = group(rows<{ book: number; name: string }>(`SELECT l.book AS book, ${t64("t.name", "name")} FROM books_tags_link l JOIN tags t ON t.id = l.tag ORDER BY l.book, l.id`, MAX_LINK_ROWS));
    const data = group(rows<{ book: number; format: string; name: string }>(`SELECT book, ${t64("format", "format")}, ${t64("name", "name")} FROM data ORDER BY book, id`, MAX_LINK_ROWS));
    const publishers =
      tables.has("books_publishers_link") && tables.has("publishers")
        ? group(rows<{ book: number; name: string }>(`SELECT l.book AS book, ${t64("p.name", "name")} FROM books_publishers_link l JOIN publishers p ON p.id = l.publisher ORDER BY l.book, l.id`, MAX_LINK_ROWS))
        : new Map<number, Array<{ name: string }>>();
    const numberInSeries = columnsOf(db, "books").has("series_index") ? t64("b.series_index", "number") : "NULL AS number";
    const series =
      tables.has("books_series_link") && tables.has("series")
        ? group(rows<{ book: number; name: string; number: string | null }>(`SELECT l.book AS book, ${t64("s.name", "name")}, ${numberInSeries} FROM books_series_link l JOIN series s ON s.id = l.series JOIN books b ON b.id = l.book ORDER BY l.book, l.id`, MAX_LINK_ROWS))
        : new Map<number, Array<{ name: string; number: string | null }>>();

    return books.map((b): CalibreBook => {
      const f: RecordFields = { type: "book" };
      const title = text(b.title);
      if (title) f.title = title;
      const names = (authors.get(b.id) ?? []).map((a) => text(a.name));
      const known = names.length === 1 && names[0] === NO_AUTHOR ? [] : names;
      const creators = known.map((n) => parseName(withCommas(n))).filter((c): c is Creator => !!c);
      if (creators.length) f.creators = creators;
      const former = familyOf(parseName(names[0] ?? ""));
      const issued = issuedOf(text(b.pubdate));
      if (issued) f.issued = issued;
      const publisher = text(publishers.get(b.id)?.[0]?.name);
      if (publisher) f.publisher = publisher;
      const inSeries = series.get(b.id)?.[0];
      const seriesTitle = text(inSeries?.name);
      if (seriesTitle) {
        f.collectionTitle = seriesTitle;
        // Only with a series: Calibre keeps the number 1 for a book in none too.
        const number = text(inSeries?.number);
        if (number && Number.isFinite(Number(number))) f.collectionNumber = String(Number(number)); // "1.0" is written 1; 1.5 stays
      }
      for (const i of ids.get(b.id) ?? []) {
        const type = text(i.type).toLowerCase();
        const kept = text(i.val);
        if (type === "isbn") f.isbn = isbnsOf([...(f.isbn ?? []), withCommas(kept)]);
        else if (type === "doi") f.doi ??= doiOf(withCommas(kept));
        else if (type === "arxiv") f.arxiv ??= arxivOf(kept);
        else if (type === "issn") f.issn ??= issnOf(withCommas(kept));
        else if (type === "url" && !f.url) f.url = addressOf(kept);
      }
      if (!f.isbn?.length) delete f.isbn;
      const t = tagList((tags.get(b.id) ?? []).map((x) => x.name));
      if (t.length) f.tags = t;
      const files = formatFiles(b.path, data.get(b.id) ?? []);
      return { id: b.id, fields: f, files, ...(former && former !== familyOf(creators[0]) ? { formerFamily: former } : {}), ...(b.uuid ? { uuid: text(b.uuid) } : {}) };
    });
  } finally {
    db.close();
  }
}

/** A relative location that stays inside its base: no absolute path, drive, NUL or ".." segment. */
function safeRelative(p: string): boolean {
  if (!p || p.includes("\u0000") || isAbsolute(p) || /^[A-Za-z]:/u.test(p) || p.startsWith("\\")) return false;
  return !p.split(/[\\/]/u).some((s) => s === "..");
}

/** `<path>/<name>.<format>` for each data row (relative to the library); null for a row that escapes it. */
function formatFiles(path: string | null, rows: Array<{ format: string; name: string }>): Array<string | null> {
  const dir = path ?? "";
  const dirOk = safeRelative(dir);
  return rows.map((r) => {
    const name = r.name ?? "";
    const format = (r.format ?? "").toLowerCase();
    if (!dirOk || !safeRelative(name) || name.includes("/") || name.includes("\\") || !/^[a-z0-9_]{1,16}$/u.test(format)) return null;
    return `${dir}/${name}.${format}`;
  });
}

/** The format of a book's file: its ending (formatFiles). */
const formatOf = (p: string) => p.slice(p.lastIndexOf(".") + 1);

/** How the format begins under which Calibre keeps the file from before a conversion to the same format (original_epub). */
const KEPT_ORIGINAL = "original_";

const inside = (root: string, p: string) => {
  const rel = relative(root, p);
  return rel !== "" && !rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel);
};

/**
 * Absolute paths of a book's files inside the library, and how many resolve (lexically or through links) outside it.
 * The original that Calibre kept of a converted book is no second file of it: left out while the converted file is there
 * (`originals`: a source that came in before the conversion holds only that one, so the book is still known by it).
 * FR-780 (R724 I1): each realpath is let go at once at the scan's stop.
 */
async function locate(root: string, realRoot: string, rels: Array<string | null>, signal: AbortSignal): Promise<{ paths: string[]; originals: string[]; outside: number }> {
  const paths: string[] = [];
  const there = new Set<string>();
  let outside = 0;
  for (const rel of rels) {
    const p = rel === null ? null : resolve(root, ...rel.split(/[\\/]/u));
    // A file that does not exist is not refused here: checkFiles notes it as not found.
    const real = p && inside(root, p) ? await scanRead(signal, "realpath", p, () => fsp.realpath(p).catch(() => undefined)) : null;
    if (!p || real === null || (real !== undefined && !inside(realRoot, real))) {
      outside++;
      continue;
    }
    paths.push(p);
    if (real !== undefined) there.add(formatOf(p));
  }
  const converted = (p: string) => formatOf(p).startsWith(KEPT_ORIGINAL) && there.has(formatOf(p).slice(KEPT_ORIGINAL.length));
  return { paths: paths.filter((p) => !converted(p)), originals: paths.filter(converted), outside };
}

async function* scanCalibre(libraryDir: string, signal: AbortSignal, ctx: ScanContext | undefined): AsyncGenerator<ScanItem> {
  const root = resolve(libraryDir);
  const prefix = exportIdentity(root);
  const fail = (): ScanItem => ({ key: `${prefix}#`, files: [], unreadable: CALIBRE_REASONS.unreadable });
  if (!ctx) {
    yield fail();
    return;
  }
  let books: CalibreBook[];
  let realRoot: string;
  /** FR-826: an error of the work folder itself (none can be made, or it is not there any more) is the batch's. */
  let noWork: { err: unknown } | undefined;
  let hadWork = false;
  try {
    // FR-780 (R724 I1): the library folder's realpath and the copy of its metadata.db are each one read, let go at once at
    // the scan's stop (a copy that answers late is removed).
    realRoot = await scanRead(signal, "realpath", folderListing(root), () => fsp.realpath(root));
    const work = await ctx.workDir().catch((err: unknown) => {
      noWork = { err };
      throw err;
    });
    hadWork = true;
    const copy = await scanRead(signal, "open", join(root, "metadata.db"), () => copyCalibreDb(root, work, signal), { onLate: (c) => c.remove() });
    try {
      books = readBooks(copy.path);
    } finally {
      await copy.remove();
    }
  } catch (err) {
    // The scan's stop (a cancel, the project's lock), never "missing or damaged".
    if ((err as Error)?.name === "AbortError" || signal.aborted) throw signal.aborted ? signal.reason : err;
    // R729 N1: a folder with a read still outstanding is the batch's condition, never "missing or damaged".
    if (err instanceof SourceFolderNotAnsweringError) throw err;
    // R439 (4), as R436 a: a full disk (or a quota) while copying the database ends the scan: the run stops the batch,
    // resumable (copyDatabases has removed its folder). Never "missing or damaged".
    if (isDiskFull(err)) throw err;
    // FR-826: the work folder's own error leaves as it is; and the engine is asked for the folder again, so that one
    // cleared during the copy is told as that (WorkFolderGoneError). Never "missing or damaged". Only a trial scan whose
    // folder is gone answers as it did before, with the line below.
    if (noWork && !goneInTrialScan(ctx, (noWork as { err: unknown }).err)) throw (noWork as { err: unknown }).err;
    if (hadWork && !ctx.dryRun) await ctx.workDir();
    yield err instanceof CalibreUnreadable ? { ...fail(), unreadable: err.reason } : fail();
    return;
  }
  // R392: the books read from the database's copy are the total, told before the first; a book with nothing to
  // import (passed by below) lowers it.
  let told = books.length;
  ctx.total?.(told);
  let skipped = 0;
  for (const b of books) {
    signal.throwIfAborted();
    const key = `${prefix}#book-${b.id}`;
    const externalKeys = { "calibre-book": String(b.id), ...(b.uuid ? { "calibre-uuid": b.uuid } : {}) };
    const { paths, originals, outside } = await locate(root, realRoot, b.files, signal);
    const item = await recordItem(key, b.fields, paths.map((p) => ({ paths: [p] })), { externalKeys, notes: Array<string>(outside).fill(CALIBRE_FILE_NOTE), signal });
    if (item) yield { ...item, ...(originals.length ? { knownFiles: originals } : {}), ...(b.formerFamily ? { formerFamily: b.formerFamily } : {}) };
    else {
      skipped++;
      ctx.total?.(--told);
    }
  }
  if (skipped) ctx.note?.(skippedNote(skipped));
  ctx.containerRead?.(`${prefix}#`); // FR-800: the library folder read, whatever it held
}

/** A Calibre library folder (the one holding `metadata.db`). */
export function calibreAdapter(libraryDir: string): ImportSourceAdapter {
  return {
    kind: "calibre",
    location: libraryDir,
    roots: [resolve(libraryDir)],
    scan: (signal, ctx) => scanCalibre(libraryDir, signal, ctx),
  };
}
