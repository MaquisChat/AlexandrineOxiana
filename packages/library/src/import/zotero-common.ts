/**
 * The Zotero mapping shared by the local data-folder import (zotero-local.ts, R72) and the Web API
 * import (zotero-web.ts, R78): item types, creators and their roles, the fields read into reference
 * metadata, dates, citation keys in Extra, and reader annotations (anchors in PDFs and EPUBs). Both
 * adapters read Zotero's own field names (the Web API's `data` uses the same names as zotero.sqlite).
 */
import { EPUB_SORT_INDEX_PATTERN, SORT_INDEX_PATTERN, biblioOf, type Creator, type SourceType } from "@ao/core";
import type { ScanAnnotation, ScanRect } from "./bulk/scan.js";
import { clean } from "../extract/names.js";
import { arxivOf, cap, doiOf, isbnsOf, issnOf, tagList, text, type RecordFields } from "./refman.js";

/** A table lookup that never reaches Object.prototype ("constructor", "__proto__" … are unknown keys). */
export const ownValue = <T>(table: Readonly<Record<string | number, T>>, key: string | number): T | undefined =>
  Object.hasOwn(table, key) ? table[key] : undefined;

const MAX_RECTS = 1000;
const MAX_INK_POINTS = 100_000;
const MAX_PAGE_INDEX = 100_000;
const MAX_COORD = 1e6;

/** Zotero item type → SourceType (Zotero 7's item types; anything else is "other"). */
export const ITEM_TYPES: Readonly<Record<string, SourceType>> = {
  journalArticle: "article-journal", magazineArticle: "article-journal", newspaperArticle: "article-journal",
  conferencePaper: "article-journal", book: "book", bookSection: "chapter", encyclopediaArticle: "chapter",
  dictionaryEntry: "chapter", thesis: "thesis", report: "report", standard: "report", webpage: "webpage", blogPost: "webpage",
  forumPost: "social-post", preprint: "preprint", manuscript: "manuscript", letter: "manuscript", presentation: "presentation",
  dataset: "dataset", interview: "interview", videoRecording: "video", film: "video", tvBroadcast: "video",
  audioRecording: "audio", podcast: "audio", radioBroadcast: "audio", artwork: "image", map: "image",
  document: "other", email: "other", instantMessage: "other", computerProgram: "other", case: "other", statute: "other",
  bill: "other", hearing: "other", patent: "other", attachment: "other",
};

/** Zotero creator type → role (each type's primary creator is the author; the rest contributors; a hearing's: recordFields). */
export const CREATOR_ROLES: Readonly<Record<string, Creator["role"]>> = {
  author: "author", director: "author", podcaster: "author", presenter: "author", artist: "author", programmer: "author",
  performer: "author", inventor: "author", sponsor: "author", cartographer: "author", creator: "author",
  editor: "editor", seriesEditor: "editor", translator: "translator", interviewer: "interviewer", interviewee: "interviewee",
};

const CONTAINER_FIELDS = ["publicationTitle", "bookTitle", "proceedingsTitle", "websiteTitle", "blogTitle", "forumTitle", "encyclopediaTitle", "dictionaryTitle", "programTitle"];
const PUBLISHER_FIELDS = ["publisher", "university", "institution", "label", "company", "studio", "network", "distributor", "repository"];
const GENRE_FIELDS = ["genre", "type", "thesisType", "reportType", "websiteType", "letterType", "manuscriptType", "presentationType", "postType", "mapType"];
const MEDIUM_FIELDS = ["medium", "videoRecordingFormat", "audioRecordingFormat", "audioFileType", "artworkMedium", "interviewMedium"];
const TITLE_FIELDS = ["title", "caseName", "nameOfAct", "subject"];
/** "date", or the name a case, a statute and a patent keep their date under (no other type has one of its own, FR-1022). */
const DATE_FIELDS = ["date", "dateDecided", "dateEnacted", "issueDate"];
/** The number of a report, a bill, a case, a statute, a patent, a hearing, a broadcast or podcast, a standard or manuscript (FR-1022). */
const NUMBER_FIELDS = ["reportNumber", "billNumber", "docketNumber", "publicLawNumber", "patentNumber", "documentNumber", "episodeNumber", "number"];

/** Zotero annotation types (itemAnnotations.type). */
export const ANNOTATION_KINDS: Readonly<Record<number, ScanAnnotation["kind"]>> = { 1: "highlight", 2: "note", 3: "image", 4: "ink", 5: "underline", 6: "note" };

/** Zotero's "YYYY-MM-DD HH:MM:SS" (UTC) → ISO 8601, or undefined. */
export function zoteroTimestamp(v: unknown): string | undefined {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}/u.test(v)) return undefined;
  const d = new Date(`${v.slice(0, 10)}T${v.slice(11, 19)}Z`);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

/**
 * Zotero's multipart date ("2024-03-00 March 2024") → "2024-03"; one Zotero could not parse
 * ("0000-00-00 Spring 2020") → the text after the first space; a free-text date → its text.
 */
export function zoteroDate(v: string): string | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:\s|$)/u.exec(v);
  if (!m) return v || undefined;
  if (m[1] === "0000") return v.slice(11).trim() || undefined;
  if (m[2] === "00") return m[1];
  if (m[3] === "00") return `${m[1]}-${m[2]}`;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

/**
 * Zotero's date of access → the timestamp the app keeps (FR-1022): "2021-07-01 10:11:12" in the data folder and
 * "2021-07-01T10:11:12Z" on the server, both UTC, or a day alone (from its start). Less than a day, or a day that never was: none.
 */
function zoteroAccessed(v: string): string | undefined {
  const m = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}:\d{2})Z?)?$/u.exec(v);
  const d = m && new Date(`${m[1]}T${m[2] ?? "00:00:00"}Z`);
  // An impossible day (February 30) reads as one in the next month: not the day that was written.
  return d && !Number.isNaN(d.getTime()) && d.toISOString().startsWith(m[1]!) ? d.toISOString() : undefined;
}

/** The "Citation Key: …" line of Extra (Better BibTeX's convention, also Zotero 7's), else a legacy "bibtex: …" line. */
export function extraCitationKey(extra: string): string | undefined {
  let legacy: string | undefined;
  for (const line of extra.split("\n")) {
    const t = line.trim();
    const lower = t.toLowerCase();
    const k = lower.startsWith("citation key:") ? text(t.slice(13)) : lower.startsWith("bibtex:") ? text(t.slice(7)) : "";
    if (!k || k.length > 200 || /\s/u.test(k)) continue;
    if (lower.startsWith("citation key:")) return k;
    legacy ??= k;
  }
  return legacy;
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= MAX_COORD;

function rectOf(r: unknown): ScanRect | undefined {
  if (!Array.isArray(r) || r.length !== 4 || !r.every(finite)) return undefined;
  const [x1, y1, x2, y2] = r as number[];
  return { x: Math.min(x1!, x2!), y: Math.min(y1!, y2!), w: Math.abs(x2! - x1!), h: Math.abs(y2! - y1!) };
}

/** Bounding box of ink paths ([x1, y1, x2, y2, …] each), or undefined. */
function inkBox(paths: unknown): ScanRect | undefined {
  if (!Array.isArray(paths) || !paths.length || paths.length > MAX_RECTS) return undefined;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, points = 0;
  for (const p of paths) {
    if (!Array.isArray(p) || p.length < 2 || p.length % 2 !== 0) return undefined;
    points += p.length / 2;
    if (points > MAX_INK_POINTS) return undefined;
    for (let i = 0; i < p.length; i += 2) {
      const x = p[i], y = p[i + 1];
      if (!finite(x) || !finite(y)) return undefined;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/** The anchor a position JSON describes (PDF page + rectangles, or an EPUB CFI), or undefined. Never throws. */
function anchorOf(position: string | null | undefined): ScanAnnotation["anchor"] {
  if (!position || position.length >= 65536) return undefined; // read with substr(…, 65536): a full-length value was cut
  let p: unknown;
  try {
    p = JSON.parse(position);
  } catch {
    return undefined;
  }
  if (!p || typeof p !== "object" || Array.isArray(p)) return undefined;
  const o = p as Record<string, unknown>;
  if (o.type === "FragmentSelector" && typeof o.value === "string" && o.value.startsWith("epubcfi(") && o.value.length <= 4096) {
    return { kind: "epub-cfi", cfi: o.value };
  }
  const pi = o.pageIndex;
  if (typeof pi !== "number" || !Number.isInteger(pi) || pi < 0 || pi > MAX_PAGE_INDEX) return undefined;
  let rects: ScanRect[] = [];
  if (Array.isArray(o.rects)) {
    if (!o.rects.length || o.rects.length > MAX_RECTS) return undefined;
    for (const r of o.rects) {
      const rect = rectOf(r);
      if (!rect) return undefined;
      rects.push(rect);
    }
  } else {
    const box = inkBox(o.paths);
    if (!box) return undefined;
    rects = [box];
  }
  return { kind: "pdf", page: pi + 1, rects };
}

/**
 * Zotero's sort index when it has the form of the anchor's own kind (a PDF's for a place in a PDF, an EPUB's for a
 * place in an EPUB; FR-1125), else undefined: a malformed one, or one in the other form, is dropped silently.
 */
function sortIndexOf(v: unknown, kind: "pdf" | "epub-cfi"): string | undefined {
  return typeof v === "string" && (kind === "pdf" ? SORT_INDEX_PATTERN : EPUB_SORT_INDEX_PATTERN).test(v) ? v : undefined;
}

export interface ZoteroAnnotationRow {
  key: string;
  type: number;
  authorName?: string | null;
  /** The member of a group library who made it: its name where it has none of its own (FR-1022). */
  madeBy?: string | null;
  text?: string | null;
  comment?: string | null;
  color?: string | null;
  pageLabel?: string | null;
  position?: string | null;
  /** Zotero's sort index ("PPPPP|OOOOOO|TTTTT" in a PDF, "SSSSS|OOOOOOOO" in an EPUB): reading order within the document. */
  sortIndex?: string | null;
  dateAdded?: string | null;
}

const MARK = /<(\/?)(b|i|sub|sup)>/giu;

/**
 * Text without the four marks of Zotero's reader (bold, italic, subscript, superscript), paired as the reader pairs them:
 * an opening mark with the first closing one of its name after it, inside the run it stands in. Any other mark is text
 * that somebody typed. `acrossLines`: only pairs whose two marks stand on different lines. One pass, whatever the text.
 */
function withoutMarks(s: string, acrossLines: boolean): string {
  const marks = s.split("\n").flatMap((l, line) => [...l.matchAll(MARK)].map((m) => ({ line, closing: m[1] === "/", name: m[2]!.toLowerCase() })));
  // From the last mark to the first: the next closing mark of the same name after each opening one.
  const next = new Map<string, number>();
  const closingOf = new Array<number | undefined>(marks.length);
  for (let i = marks.length - 1; i >= 0; i--) {
    const m = marks[i]!;
    if (m.closing) next.set(m.name, i);
    else closingOf[i] = next.get(m.name);
  }
  const pairs = new Set<number>();
  const runs: number[] = []; // where the runs around the present mark end, the innermost last
  for (let i = 0; i < marks.length; i++) {
    if (runs.at(-1) === i) runs.pop();
    const end = closingOf[i];
    if (end === undefined || end >= (runs.at(-1) ?? marks.length)) continue;
    if (acrossLines && marks[end]!.line === marks[i]!.line) continue;
    pairs.add(i).add(end);
    runs.push(end);
  }
  let n = 0;
  return s.replace(MARK, (mark) => (pairs.has(n++) ? "" : mark));
}

/**
 * A comment as it reads in Zotero, without the formatting (FR-1022): its lines are kept, each cleaned as `text` cleans a
 * whole value. `marks`: the reader's marks go, first those of one line, as the reader shows them, then those that go over
 * several lines, as its own toolbar stores them. "<" and "&" that somebody typed are stored as typed: nothing to undo.
 */
function commentText(s: string, marks: boolean): string {
  let lines = s.replace(/\r\n?/gu, "\n").split("\n");
  if (marks) lines = withoutMarks(lines.map((l) => withoutMarks(l, false)).join("\n"), true).split("\n");
  return lines.map(clean).join("\n").trim();
}

/** One `itemAnnotations` row → ScanAnnotation anchored in `file` (undefined for an unknown type). */
export function zoteroAnnotation(row: ZoteroAnnotationRow, file: string | undefined): ScanAnnotation | undefined {
  const kind = ownValue(ANNOTATION_KINDS, row.type);
  if (!kind) return undefined;
  const quote = text(row.text);
  const comment = cap(row.comment ?? "");
  // A "text" annotation (type 6) is text the reader typed on the page: its body, which has no marks in Zotero.
  const body = row.type === 6 ? quote || commentText(comment, false) : commentText(comment, true);
  // The same comment as imports before FR-1022 read it: in one line, marks and all.
  const formerBody = row.type === 6 ? quote || text(comment) : text(comment);
  const color = text(row.color);
  const pageLabel = text(row.pageLabel).slice(0, 64);
  const author = (text(row.authorName) || text(row.madeBy)).slice(0, 200);
  const createdAt = zoteroTimestamp(row.dateAdded);
  const found = anchorOf(row.position);
  const sortIndex = found && sortIndexOf(row.sortIndex, found.kind);
  const anchor = found && sortIndex ? { ...found, sortIndex } : found;
  return {
    key: `zotero:${row.key}`,
    kind,
    ...(body ? { body } : {}),
    ...(formerBody !== body ? { formerBody } : {}),
    ...(quote && row.type !== 6 ? { quote } : {}),
    ...(/^#[0-9a-f]{3,8}$/iu.test(color) ? { color } : {}),
    ...(pageLabel ? { pageLabel } : {}),
    ...(author ? { author } : {}),
    ...(createdAt ? { createdAt } : {}),
    ...(anchor ? { anchor, ...(file ? { file } : {}) } : {}),
  };
}

/** The item's fields as RecordFields (+ the Extra text). */
export function recordFields(type: string, f: Map<string, string>, creators: ZoteroCreator[], tags: string[]): { fields: RecordFields; extra: string } {
  const first = (names: string[]) => {
    for (const n of names) {
      const v = text(f.get(n));
      if (v) return v;
    }
    return "";
  };
  const extra = f.get("extra") ?? "";
  const out: RecordFields = { type: ownValue(ITEM_TYPES, type) ?? "other" };
  const title = first(TITLE_FIELDS);
  if (title) out.title = title;
  if (creators.length) {
    // FR-1022: "contributor" is the one role a hearing has, and so its first: there it is the author.
    const role = (c: Creator) => (type === "hearing" && c.role === "contributor" ? "author" : c.role);
    out.creators = creators.map(({ formerRole: _f, ...c }) => ({ ...c, role: role(c) }));
    const former = creators.map(({ formerRole, ...c }) => ({ ...c, role: formerRole ?? c.role }));
    if (former.some((c, i) => c.role !== out.creators![i]!.role)) out.formerCreators = former;
  }
  const date = zoteroDate(first(DATE_FIELDS));
  if (date) out.issued = date;
  const container = first(CONTAINER_FIELDS);
  if (container) out.container = container;
  const publisher = first(PUBLISHER_FIELDS);
  if (publisher) out.publisher = publisher;
  // R87: bibliographic detail (Zotero's own field names).
  Object.assign(
    out,
    biblioOf({
      volume: first(["volume"]),
      issue: first(["issue"]),
      page: first(["pages"]),
      edition: first(["edition"]),
      publisherPlace: first(["place"]),
      collectionTitle: first(["series"]),
      collectionNumber: first(["seriesNumber"]),
      numberOfPages: first(["numPages"]),
      // R88: the item type's own "type" field is its genre; recording and artwork formats its medium.
      genre: first(GENRE_FIELDS),
      medium: first(MEDIUM_FIELDS),
      number: first(NUMBER_FIELDS),
    }),
  );
  const accessed = zoteroAccessed(text(f.get("accessDate")));
  if (accessed) out.accessed = accessed;
  let doi = doiOf(f.get("DOI"));
  if (!doi) {
    // Item types without a DOI field keep it in Extra ("DOI: 10…").
    const line = extra.split("\n").find((l) => /^\s*doi:/iu.test(l));
    if (line) doi = doiOf(line.slice(line.indexOf(":") + 1));
  }
  if (doi) out.doi = doi;
  const isbn = f.get("ISBN") ? isbnsOf([f.get("ISBN")!]) : [];
  if (isbn.length) out.isbn = isbn;
  const issn = issnOf(f.get("ISSN"));
  if (issn) out.issn = issn;
  const url = text(f.get("url"));
  if (url) out.url = url;
  const archive = text(f.get("archiveID"));
  if (archive.toLowerCase().startsWith("arxiv:")) {
    const a = arxivOf(archive.slice(6));
    if (a) out.arxiv = a;
  }
  const t = tagList(tags);
  if (t.length) out.tags = t;
  return { fields: out, extra };
}


/** A creator with the role that imports before FR-1022 read, where that was another one (recordFields takes it off). */
export type ZoteroCreator = Creator & { formerRole?: Creator["role"] };

/** A Zotero creator → Creator (role from CREATOR_ROLES): a single-field name is a literal; a name without a first name is a family name. */
export function zoteroCreator(first: unknown, last: unknown, singleField: boolean, type: unknown): ZoteroCreator | undefined {
  const role = { role: ownValue(CREATOR_ROLES, String(type)) ?? "contributor", ...(type === "creator" ? { formerRole: "contributor" as const } : {}) };
  const l = text(typeof last === "string" ? last : "");
  const f = text(typeof first === "string" ? first : "");
  if (singleField || !f) {
    if (!l) return undefined;
    return singleField ? { literal: l, ...role } : { family: l, ...role };
  }
  return l ? { family: l, given: f, ...role } : { literal: f, ...role };
}
