/**
 * Reference export (spec 5.1 "Zotero export"; Task 26, R78b): a project's sources as BibTeX,
 * RIS or CSL-JSON, for Zotero and other reference managers. Our own writers (citation-js was
 * rejected, R66), each read back exactly by our import adapters (refman.ts; round-trip tests):
 *
 *   - BibTeX: UTF-8; every value braced; `\ { } % & $ # _ ~ ^` escaped (`\textbackslash{}`,
 *     `\textbraceleft{}`, `\%` …, `\textasciitilde{}`, `\textasciicircum{}`), `--` kept literal (`-{}-`), line
 *     breaks become spaces; names `{Family}, {Given}` (literal names `{Whole Name}`); URLs and DOIs
 *     verbatim with `{ } \` and spaces percent-encoded. Citation keys are kept; characters BibTeX
 *     cannot hold in a key become `_` (noted).
 *   - RIS: one `TAG  - value` line per value; any line break or control character in a value is a
 *     space, so a value can never start a line (no `ER  -` or `TY  -` injection).
 *   - CSL-JSON: `JSON.stringify` (standard escaping); `id` and `citation-key` = the citation key.
 * Citation keys are made unique within one export (a, b, c … appended, noted).
 *
 * Participants (R88, R379 FR-A14, R390): every source goes through the bibliography's participant rules
 * (`participantRules` and core's `toCslItem`, one code path). In a project with participants' names to replace, EVERY
 * text the writers emit goes through the same name rule (`scrubText` with the project's names, taken from `toCslItem`)
 * whether or not `toCslItem` emits that field for that kind of source: title, container, publisher and every
 * bibliographic field scrubbed (the source's own container and publisher kept, not a platform's name); creators coded
 * as `toCslItem` codes them, in their order and roles; the address and the identifiers withheld when they name a
 * participant. Where the rules touch a source (it is linked to participants, a creator is coded, any of its text
 * changes, or its own key names a participant), its citation key is withheld: the writer makes its own from the
 * source's id (`ref-` and eight characters of it), holding no name and the same in every export; a note says when
 * names were replaced by codes. A source that fails closed (a participant without a code where codes are required, or
 * any participant where the project keeps no list of names) is left out, named by its id in `excluded` and counted in
 * a note. A source the rules do not touch is written exactly as before.
 *
 * Exported: type, title, creators (author / editor / translator), date, container, publisher,
 * DOI, ISBN, ISSN, URL, arXiv id (BibTeX), the citation key, and tags only with `includeTags`; and
 * the bibliographic detail each format can hold (R87): BibTeX volume, number (an article's issue,
 * else the series number; a non-article's issue as `issue`), pages (an en dash as `--`), edition,
 * address, series, pagetotal, a report's number; RIS VL, IS, SP/EP, ET, CY, T3; CSL-JSON every variable, genre and
 * medium included.
 * Never exported: file paths, notes, annotations, provenance.
 *
 * Governance: each source is evaluated with `evaluate({action:'export', export:{identifiable,
 * hasLocation:false}})` (no files or locations are exported). A deny refuses the whole export
 * (PolicyDeniedError, audited, nothing written); `deidentified-only` leaves identifiable sources
 * out with a note.
 *
 * Audit (FR-966): `export.refman` with the format, the counts and whether tags were asked for; never a path, a name, a
 * title, a tag or a source's id. The text handed out without a file (`exportRefman`) has that one entry. A file has
 * `export.refman-started` too, just before it can appear or replace an earlier one, joined to `export.refman` by a random
 * `saveId`, both in the write turn that writes it. "Started" alone means that the file may or may not have been written.
 * When only `export.refman` cannot be written, the file is whole and stays, and the export succeeds: the last of its
 * notes says so (REFMAN_UNFINISHED_NOTE). The file itself never holds that note.
 *
 * `writeRefmanExport` writes the file atomically (0600) to the path the user chose — never inside the open library's
 * own folder (R379, FR-A14: by real path, links followed, a path not there yet by its nearest existing parent; an
 * original, the rules file or any other library file is never replaced by an export) except its `Exports` folder
 * (R408 c), never over a folder or a
 * symbolic link. A refused destination is an invalid input: nothing is evaluated, written or audited. The destination is
 * checked again just before and just after the "started" entry; one refused after it keeps that entry.
 */
import type { Biblio, BiblioField, CslItem, CslName, Creator, Source, SourceFile, SourceType, ToCslOptions } from "@ao/core";
import { BIBLIO_FIELDS, ParticipantCodeMissingError, biblioOf, mapKeys, primary, toCslItem } from "@ao/core";
import { lstat } from "node:fs/promises";
import { IN_LIBRARY_TEXT } from "@ao/shared";
import { writeFileAtomic } from "../fs/atomic.js";
import { exportDestinationInsideLibrary } from "../fs/inside-library.js";
import { InvalidInputError } from "../repo/errors.js";
import { appendLibraryEvent, authorizeProcessing, projectCollectionsAndTags, publishRecorded, repoLibrary, type Repo } from "../repo/repo.js";
import { participantRules } from "./bibliography.js";

export type RefmanFormat = "bibtex" | "ris" | "csl-json";
export const REFMAN_FORMATS: readonly RefmanFormat[] = ["bibtex", "ris", "csl-json"];

export interface RefmanExportOptions {
  /** Also export the sources' tags (keywords). Off by default: tag names can identify people (R64). */
  includeTags?: boolean;
}

export interface RefmanExportResult {
  text: string;
  exported: number;
  excluded: Array<{ sourceId: string; reason: string }>;
  notes: string[];
}

/** The destination is an existing folder (R379, FR-A14). */
export const EXPORT_FILE_IS_FOLDER = "That place is a folder. Give the name of the file to write.";
/** The destination is a symbolic link: an export never writes through one, nor replaces it (R379, FR-A14). */
export const EXPORT_FILE_IS_LINK = "That place is a link to another file. Give the name of a file to write, not a link.";

export const DEIDENTIFIED_NOTE = "This project allows only de-identified exports, and this source holds identifiable data.";
/** A source that fails closed under the participant rules (R88 I2, R379 FR-A14). */
export const PARTICIPANT_CODE_MISSING_NOTE = "A participant in this source has no participant code yet, so it cannot be exported.";
/**
 * A source linked to a participant in a project that keeps no list of participants' names (it is not encrypted): the
 * app cannot tell which names to replace, so it fails closed as the bibliography does (R390 d).
 */
export const PARTICIPANT_NO_LIST_NOTE = "This source involves a participant, and this project keeps no list of participants' names, so it cannot be exported.";
/**
 * FR-689: a source linked to a participant in an encrypted project whose list of names is empty: the participant has a
 * code, but no name is recorded to replace, so it fails closed for that reason (not "no participant code").
 */
export const PARTICIPANT_NO_NAMES_NOTE = "This source involves a participant, and no participant's name is recorded in this project yet, so it cannot be exported.";
/** FR-966 (the owner's words, word for word): the file is written, and only its "finished" audit entry could not be. */
export const REFMAN_UNFINISHED_NOTE = "The references were exported, but the audit log shows only that the export was started.";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const EXPORT_NOTES = {
  deidentified: (n: number) =>
    `${plural(n, "source was", "sources were")} left out because this project allows only de-identified exports and ${n === 1 ? "it holds" : "they hold"} identifiable data.`,
  keyChanged: (n: number) => `${plural(n, "citation key was", "citation keys were")} changed to be valid or unique in this export.`,
  codeMissing: (n: number) =>
    `${plural(n, "source was", "sources were")} left out because a participant in ${n === 1 ? "it has" : "them has"} no participant code yet.`,
  noList: (n: number) =>
    `${plural(n, "source was", "sources were")} left out because ${n === 1 ? "it involves" : "they involve"} a participant and this project keeps no list of participants' names (it is not encrypted), so the app cannot tell which names to replace. Cite them by hand, or keep such sources in an encrypted project.`,
  noNames: (n: number) =>
    `${plural(n, "source was", "sources were")} left out because ${n === 1 ? "it involves" : "they involve"} a participant and no participant's name is recorded in this project yet, so the app cannot tell which names to replace. Cite ${n === 1 ? "it" : "them"} by hand.`,
  namesReplaced: (n: number) => `In ${plural(n, "source", "sources")} participants' names were replaced by their codes.`,
  keyWithheld: (n: number) =>
    `${plural(n, "citation key was", "citation keys were")} not exported because the source involves a participant (a key is often made from a name); a plain key was used instead.`,
};

/** What one exported reference holds (no files, notes, annotations or provenance). */
interface Ref extends Biblio {
  key: string;
  type: SourceType;
  title: string;
  creators: Creator[];
  issued?: string;
  container?: string;
  publisher?: string;
  doi?: string;
  isbn: string[];
  issn?: string;
  url?: string;
  arxiv?: string;
  tags: string[];
  /**
   * Internal, written to no file: the name rule changed the page value, so a hyphen in it may belong to a
   * participant's code ("P-001") and is not read as a page range (FR-690).
   */
  pageRewritten?: true;
}

/** Collapses line breaks, tabs and control characters into single spaces. */
const oneLine = (s: string) => s.replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]+/gu, " ").replace(/ {2,}/gu, " ").trim();

// ------------------------------------------------------------------------------------------
// BibTeX

const BIB_ESCAPES: Readonly<Record<string, string>> = {
  "\\": "\\textbackslash{}",
  // Braces as commands, so no reader that only counts braces (or skips `\{`) is ever unbalanced (R80 I4).
  "{": "\\textbraceleft{}",
  "}": "\\textbraceright{}",
  "%": "\\%",
  "&": "\\&",
  $: "\\$",
  "#": "\\#",
  _: "\\_",
  "~": "\\textasciitilde{}",
  "^": "\\textasciicircum{}",
};

/** A text value for inside `{…}`: special characters escaped, `--` kept literal, one line. UTF-8 is kept as is. */
export function escapeBibtex(s: string): string {
  const t = oneLine(s);
  let out = "";
  for (let i = 0; i < t.length; i++) {
    const c = t[i]!;
    if (c === "-" && t[i + 1] === "-") out += "-{}";
    else out += BIB_ESCAPES[c] ?? c;
  }
  return out;
}

/** A URL or DOI, verbatim except what would break the value. */
const bibVerbatim = (s: string) => oneLine(s).replace(/[{}\\ ]/gu, (c) => encodeURIComponent(c));

const BIB_TYPE: Partial<Record<SourceType, string>> = {
  "article-journal": "article", book: "book", chapter: "incollection", thesis: "phdthesis", report: "techreport",
  webpage: "online", dataset: "dataset", manuscript: "unpublished",
};

/** A valid BibTeX key (letters, digits and `_ : . - + /`). */
const bibKey = (k: string) => k.replace(/[^\p{L}\p{N}_:.+/-]/gu, "_");

function bibName(c: Creator): string | undefined {
  if (c.family) return `{${escapeBibtex(c.family)}}, ${c.given ? `{${escapeBibtex(c.given)}}` : ""}`.trimEnd();
  const whole = c.literal ?? c.given;
  return whole ? `{${escapeBibtex(whole)}}` : undefined;
}

function toBibtex(refs: Ref[]): string {
  const out: string[] = ["% Exported by Alexandrine Oxiana (UTF-8)", ""];
  for (const r of refs) {
    const f: Array<[string, string]> = [];
    const text = (name: string, v: string | undefined) => {
      if (v) f.push([name, `{${escapeBibtex(v)}}`]);
    };
    const names = (role: "author" | "editor" | "translator") =>
      roleOf(r.creators, role)
        .map(bibName)
        .filter((x): x is string => !!x)
        .join(" and ");
    text("title", r.title);
    for (const role of ["author", "editor", "translator"] as const) {
      const n = names(role);
      if (n) f.push([role, `{${n}}`]);
    }
    if (r.issued) {
      f.push(["date", `{${escapeBibtex(r.issued)}}`]);
      f.push(["year", `{${escapeBibtex(r.issued.slice(0, 4))}}`]);
    }
    text(r.type === "article-journal" || r.type === "preprint" ? "journal" : "booktitle", r.container);
    text("publisher", r.publisher);
    text("address", r.publisherPlace);
    text("edition", r.edition);
    text("volume", r.volume);
    const article = r.type === "article-journal" || r.type === "preprint";
    if (article) text("number", r.issue);
    else if (r.type === "report") {
      text("issue", r.issue);
      text("number", r.number);
    } else {
      text("issue", r.issue);
      text("number", r.collectionNumber);
    }
    if (r.page) f.push(["pages", `{${escapeBibtex(r.page).replace(/–/gu, "--")}}`]);
    text("series", r.collectionTitle);
    text("pagetotal", r.numberOfPages);
    if (r.doi) f.push(["doi", `{${bibVerbatim(r.doi)}}`]);
    if (r.isbn.length) f.push(["isbn", `{${escapeBibtex(r.isbn.join(", "))}}`]);
    text("issn", r.issn);
    if (r.url) f.push(["url", `{${bibVerbatim(r.url)}}`]);
    if (r.arxiv) {
      f.push(["eprint", `{${escapeBibtex(r.arxiv)}}`]);
      f.push(["archiveprefix", "{arXiv}"]);
    }
    if (r.tags.length) text("keywords", r.tags.join(", "));
    out.push(`@${BIB_TYPE[r.type] ?? "misc"}{${r.key},`, ...f.map(([k, v]) => `  ${k} = ${v},`), "}", "");
  }
  return out.join("\n");
}

// ------------------------------------------------------------------------------------------
// RIS

const RIS_TYPE: Partial<Record<SourceType, string>> = {
  "article-journal": "JOUR", book: "BOOK", chapter: "CHAP", report: "RPRT", thesis: "THES", dataset: "DATA", webpage: "ELEC",
  presentation: "SLIDE", manuscript: "MANSCPT", audio: "AUDIO", video: "VIDEO", image: "ART",
};

/** One RIS line: the value on one line, so it can never start a new tag (no `ER  -` injection). */
export function risLine(tag: string, value: string): string {
  return `${tag}  - ${oneLine(value)}`;
}

function risName(c: Creator): string | undefined {
  if (c.family) return c.given ? `${c.family}, ${c.given}` : c.family;
  return c.literal ?? c.given;
}

function toRis(refs: Ref[]): string {
  const out: string[] = [];
  for (const r of refs) {
    const add = (tag: string, v: string | undefined) => {
      if (v && oneLine(v)) out.push(risLine(tag, v));
    };
    out.push(risLine("TY", RIS_TYPE[r.type] ?? "GEN"));
    add("ID", r.key);
    add("TI", r.title);
    for (const [role, tag] of [["author", "AU"], ["editor", "ED"], ["translator", "A4"]] as const) for (const c of roleOf(r.creators, role)) add(tag, risName(c));
    if (r.issued) add("PY", r.issued.split("-").join("/"));
    add("T2", r.container);
    add("PB", r.publisher);
    add("CY", r.publisherPlace);
    add("ET", r.edition);
    add("VL", r.volume);
    add("IS", r.issue);
    if (r.page) {
      // Split at an en dash or "--" first, so "A-1–A-9" is A-1 to A-9; else at the first hyphen. A value the name
      // rule rewrote is split only at an en dash or "--": its hyphen may be a participant's code's ("X P-001 page"),
      // so it is written whole as the start page. The price: a range before the name ("12-19 (P-001)") stays whole
      // too, and a code that itself holds an en dash or "--" is still split there (FR-690).
      const p = r.page.trim();
      const m = /^(.+?)\s*(?:–|--+)\s*(.+)$/u.exec(p) ?? (r.pageRewritten ? null : /^([^-]+)-(.+)$/u.exec(p));
      add("SP", m ? m[1]!.trim() : p);
      if (m) add("EP", m[2]!.trim());
    }
    add("T3", r.collectionTitle);
    add("DO", r.doi);
    for (const i of r.isbn) add("SN", i);
    add("SN", r.issn);
    add("UR", r.url);
    for (const t of r.tags) add("KW", t);
    out.push("ER  - ", "");
  }
  return out.join("\n");
}

// ------------------------------------------------------------------------------------------
// CSL-JSON

const CSL_TYPE: Partial<Record<SourceType, string>> = {
  "article-journal": "article-journal", book: "book", chapter: "chapter", report: "report", thesis: "thesis", webpage: "webpage",
  dataset: "dataset", manuscript: "manuscript", presentation: "speech", preprint: "article", audio: "song", video: "motion_picture",
  image: "graphic", interview: "interview", "social-post": "post",
};

function cslName(c: Creator): Record<string, string> | undefined {
  if (c.family) return { family: c.family, ...(c.given ? { given: c.given } : {}) };
  const literal = c.literal ?? c.given;
  return literal ? { literal } : undefined;
}

function toCslJson(refs: Ref[]): string {
  const items = refs.map((r) => {
    const people = (role: "author" | "editor" | "translator") => roleOf(r.creators, role).map(cslName).filter((x) => !!x);
    const parts = r.issued ? r.issued.split("-").map(Number).filter((n) => Number.isInteger(n)) : [];
    const o: Record<string, unknown> = { id: r.key, "citation-key": r.key, type: CSL_TYPE[r.type] ?? "document", title: r.title };
    for (const role of ["author", "editor", "translator"] as const) {
      const p = people(role);
      if (p.length) o[role] = p;
    }
    if (parts.length) o.issued = { "date-parts": [parts] };
    if (r.container) o["container-title"] = r.container;
    if (r.publisher) o.publisher = r.publisher;
    for (const [k, v] of [
      ["publisher-place", r.publisherPlace], ["volume", r.volume], ["issue", r.issue], ["page", r.page], ["edition", r.edition],
      ["number-of-pages", r.numberOfPages], ["collection-title", r.collectionTitle], ["collection-number", r.collectionNumber],
      ["genre", r.genre], ["medium", r.medium], ["number", r.number],
    ] as const) if (v) o[k] = v;
    if (r.doi) o.DOI = r.doi;
    if (r.isbn.length) o.ISBN = r.isbn.join(", ");
    if (r.issn) o.ISSN = r.issn;
    if (r.url) o.URL = r.url;
    if (r.tags.length) o.keyword = r.tags.join(", ");
    return o;
  });
  return `${JSON.stringify(items, null, 2)}\n`;
}

// ------------------------------------------------------------------------------------------
// Participants (R88, R379 FR-A14)

const CSL_ROLES = ["author", "interviewer", "contributor", "editor", "translator"] as const;

const creatorOf = (n: CslName, role: Creator["role"]): Creator =>
  n.literal !== undefined ? { literal: n.literal, role } : { ...(n.family ? { family: n.family } : {}), ...(n.given ? { given: n.given } : {}), role };

/**
 * The name rule of the participant rules for one source (R390 a), taken from `toCslItem` itself so it is the
 * bibliography's rule exactly: `scrub` is `scrubText` with the project's names and the source's coded creators (a text
 * set as the publisher of the same source as a plain document, which `toCslItem` scrubs whatever the source's kind);
 * `names` is the address rule (a text set as its URL, which `toCslItem` leaves out when it names a participant).
 */
function nameRule(sf: SourceFile, opts: ToCslOptions) {
  const probe = (patch: Partial<Source>) => toCslItem({ ...sf, source: { ...sf.source, type: "other", ...patch } }, opts);
  return {
    scrub: (t: string) => (t ? (probe({ publisher: t }).publisher ?? t) : t),
    names: (t: string) => !!t.trim() && probe({ identifiers: { url: t } }).URL === undefined,
    /** A creator as `toCslItem` writes it (a participant as their code), with the source's own role kept. */
    creator: (c: Creator): Creator | undefined => {
      const item = probe({ creators: [c] });
      const n = CSL_ROLES.map((r) => item[r]?.[0]).find((x) => !!x);
      return n ? creatorOf(n, c.role) : undefined;
    },
  };
}

/**
 * The reference with every text it writes put through the name rule (R390 a): title, container, publisher and every
 * bibliographic field scrubbed; the creators coded (in their order and roles); the address and the identifiers (DOI,
 * ISBN, ISSN, arXiv id) withheld when they name a participant (scrubbing one would make a false identifier).
 */
function scrubbedRef(ref: Omit<Ref, "key">, rule: ReturnType<typeof nameRule>, creators: Creator[]): Omit<Ref, "key"> {
  const out: Omit<Ref, "key"> = { ...ref, title: rule.scrub(ref.title), creators, isbn: ref.isbn.filter((i) => !rule.names(i)) };
  if (out.container) out.container = rule.scrub(out.container);
  if (out.publisher) out.publisher = rule.scrub(out.publisher);
  for (const k of BIBLIO_FIELDS) {
    const v = out[k];
    if (typeof v === "string" && v) out[k] = rule.scrub(v);
  }
  if (out.page !== ref.page) out.pageRewritten = true;
  for (const k of ["doi", "issn", "url", "arxiv"] as const) if (out[k] && rule.names(out[k])) delete out[k];
  return out;
}

/** One source under the participant rules: the reference to write, whether it was coded, whether any name in it was replaced. */
interface RuledRef {
  ref: Omit<Ref, "key">;
  coded: boolean;
  /** A creator coded, or a text or tag name scrubbed (or withheld for naming a participant): told in a note (R390 e). */
  replaced: boolean;
}

/**
 * The participant rules' reading of one source: the reference to write, or failing closed. Coded (touched) when the
 * source is linked to participants, `toCslItem` codes or scrubs anything, any text the writers emit changes under the
 * name rule, or its own citation key names a participant (R390 a: the key by the address rule). Tag names, when
 * written, go through the name rule on every entry (R390 b); they say nothing of the source itself, so they alone do
 * not make it coded.
 */
function underParticipantRules(sf: SourceFile, opts: ToCslOptions, ref: Omit<Ref, "key">): RuledRef | "code-missing" {
  let item: CslItem;
  try {
    item = toCslItem(sf, opts);
  } catch (err) {
    if (err instanceof ParticipantCodeMissingError) return "code-missing";
    throw err;
  }
  // No names to replace (no map): nothing can be touched, the reference is written as it is.
  if (!opts.pseudonyms?.size && sf.source.participantIds.length === 0) return { ref, coded: false, replaced: false };
  const rule = nameRule(sf, opts);
  const tags = ref.tags.map(rule.scrub);
  const tagsScrubbed = tags.some((t, i) => t !== ref.tags[i]);
  const coded = { ...scrubbedRef(ref, rule, sf.source.creators.map(rule.creator).filter((c): c is Creator => !!c)), tags };
  // The same source read with no names to replace (and no participant link, which needs them): what toCslItem changed.
  const plain = toCslItem({ ...sf, source: { ...sf.source, participantIds: [] } }, { ...opts, pseudonyms: new Map(), requireParticipantCodes: false });
  const cslOf = (i: CslItem) => JSON.stringify({ ...i, "citation-key": undefined });
  const textOf = (r: Omit<Ref, "key">) => JSON.stringify({ ...r, creators: [], tags: [] });
  const changed = cslOf(item) !== cslOf(plain) || textOf(coded) !== textOf(ref);
  const replaced = changed || tagsScrubbed;
  if (sf.source.participantIds.length > 0) return { ref: coded, coded: true, replaced };
  const same = !changed && !rule.names(sf.source.citationKey);
  return same ? { ref: { ...ref, tags }, coded: false, replaced } : { ref: coded, coded: true, replaced };
}

// ------------------------------------------------------------------------------------------

/** Creators that go in the `role` list: editors and translators in theirs, everyone else as authors. */
function roleOf(creators: Creator[], role: "author" | "editor" | "translator"): Creator[] {
  return creators.filter((c) => (role === "author" ? c.role !== "editor" && c.role !== "translator" : c.role === role));
}

function refOf(s: Source, tagNames: Map<string, string>, includeTags: boolean): Omit<Ref, "key"> {
  return {
    type: s.type,
    title: primary(s.title),
    creators: s.creators,
    ...(s.issued ? { issued: s.issued } : {}),
    ...(s.container && primary(s.container) ? { container: primary(s.container) } : {}),
    ...(s.publisher ? { publisher: s.publisher } : {}),
    ...biblioOf(s),
    ...(s.identifiers.doi ? { doi: s.identifiers.doi } : {}),
    isbn: s.identifiers.isbn ?? [],
    ...(s.identifiers.issn ? { issn: s.identifiers.issn } : {}),
    ...(s.identifiers.url ? { url: s.identifiers.url } : {}),
    ...(s.identifiers.arxiv ? { arxiv: s.identifiers.arxiv } : {}),
    tags: includeTags ? s.tagIds.map((id) => tagNames.get(id)).filter((t): t is string => !!t) : [],
  };
}

/**
 * The export (governance evaluated per source); not yet audited as an export. Package-internal
 * (open-format project export, R90 c, which audits the whole export once).
 */
export async function buildExport(
  repo: Repo,
  projectId: string,
  sourceIds: string[],
  format: RefmanFormat,
  opts: RefmanExportOptions = {},
): Promise<RefmanExportResult> {
  if (!REFMAN_FORMATS.includes(format)) throw new TypeError(`unknown export format "${String(format)}"`);
  repo.getProject(projectId);
  const tagNames = new Map<string, string>();
  if (opts.includeTags) for (const t of (await projectCollectionsAndTags(repo, projectId)).tags) tagNames.set(t.id, t.name);
  const refs: Ref[] = [];
  const excluded: RefmanExportResult["excluded"] = [];
  const used = new Set<string>();
  let changedKeys = 0;
  let withheldKeys = 0;
  let codeMissing = 0;
  let noList = 0;
  let noNames = 0;
  let replacedNames = 0;
  // The bibliography's participant rules (R88 I2), read once per export.
  const rules = await participantRules(repo, projectId);
  const project = repo.getProject(projectId);
  const cslOptions = (sf: SourceFile): ToCslOptions => ({
    citationLanguage: project.targetLanguages[0] ?? "en-US",
    translatedTitles: "off",
    script: "original",
    pseudonyms: rules.pseudonyms,
    requireParticipantCodes: rules.requireCodes && sf.source.provenance.identifiable,
  });
  for (const id of [...new Set(sourceIds)]) {
    const sf = await repo.getSource(projectId, id);
    const s = sf.source;
    // No files or locations are exported, only reference metadata.
    const d = await authorizeProcessing(
      repo,
      projectId,
      { action: "export", export: { identifiable: s.provenance.identifiable, hasLocation: false } },
      { op: "export.refman", entity: { type: "source", id } },
    );
    if (d.result === "allow_with_conditions" && d.conditions.some((c) => c.type === "deidentified-only")) {
      excluded.push({ sourceId: id, reason: DEIDENTIFIED_NOTE });
      continue;
    }
    const ref = refOf(s, tagNames, opts.includeTags === true);
    const ruled = underParticipantRules(sf, cslOptions(sf), ref);
    if (ruled === "code-missing") {
      // No list of names to replace (an unencrypted project) is told apart from a participant really without a code.
      if (!rules.keepsNameList && s.participantIds.length > 0) {
        excluded.push({ sourceId: id, reason: PARTICIPANT_NO_LIST_NOTE });
        noList++;
      } else if (s.participantIds.length > 0 && mapKeys(rules.pseudonyms).size === 0) {
        // FR-689: an encrypted project whose list holds no name: toCslItem's own condition (core csl-map.ts).
        excluded.push({ sourceId: id, reason: PARTICIPANT_NO_NAMES_NOTE });
        noNames++;
      } else {
        excluded.push({ sourceId: id, reason: PARTICIPANT_CODE_MISSING_NOTE });
        codeMissing++;
      }
      continue;
    }
    const coded = ruled.coded;
    if (ruled.replaced) replacedNames++;
    // A coded source's own key is withheld (it is usually made from a name): the writer makes a plain one.
    if (coded && s.citationKey.trim()) withheldKeys++;
    // A coded source's plain key is made from its own id (R390 e, M1): the same from one export to the next, whatever
    // else is exported, and holding no name. The id's last eight characters: a UUIDv7 begins with its creation time, so
    // its first eight are shared by every source made within about a minute; its last eight are random.
    const wanted = coded ? `ref-${id.slice(-8).toLowerCase()}` : s.citationKey.trim() || `ref${refs.length + 1}`;
    let key = format === "bibtex" ? bibKey(wanted) : oneLine(wanted);
    if (used.has(key.toLowerCase())) {
      let n = 0;
      const base = key;
      do key = `${base}${suffix(n++)}`;
      while (used.has(key.toLowerCase()));
    }
    if (!coded && key !== s.citationKey) changedKeys++;
    used.add(key.toLowerCase());
    refs.push({ key, ...ruled.ref });
  }
  const text = format === "bibtex" ? toBibtex(refs) : format === "ris" ? toRis(refs) : toCslJson(refs);
  const notes: string[] = [];
  if (excluded.length > codeMissing + noList + noNames) notes.push(EXPORT_NOTES.deidentified(excluded.length - codeMissing - noList - noNames));
  if (codeMissing) notes.push(EXPORT_NOTES.codeMissing(codeMissing));
  if (noList) notes.push(EXPORT_NOTES.noList(noList));
  if (noNames) notes.push(EXPORT_NOTES.noNames(noNames));
  if (changedKeys) notes.push(EXPORT_NOTES.keyChanged(changedKeys));
  if (replacedNames) notes.push(EXPORT_NOTES.namesReplaced(replacedNames));
  if (withheldKeys) notes.push(EXPORT_NOTES.keyWithheld(withheldKeys));
  return { text, exported: refs.length, excluded, notes };
}

/** What an entry of an export says: `excluded` holds ids, so only how many there are. */
const auditDetails = (format: RefmanFormat, r: RefmanExportResult, opts: RefmanExportOptions) => ({
  format,
  exported: r.exported,
  excluded: r.excluded.length,
  includeTags: opts.includeTags === true,
});

/**
 * The export text of `sourceIds` (in that order), audited as handed out. Throws PolicyDeniedError
 * when the project's rules refuse the export of any of them (audited; nothing is produced).
 */
export async function exportRefman(
  repo: Repo,
  projectId: string,
  sourceIds: string[],
  format: RefmanFormat,
  opts: RefmanExportOptions = {},
): Promise<RefmanExportResult> {
  const r = await buildExport(repo, projectId, sourceIds, format, opts);
  await appendLibraryEvent(repo, projectId, "export.refman", auditDetails(format, r, opts));
  return r;
}

/** a … z, aa, ab … */
function suffix(n: number): string {
  let s = "";
  for (let i = n; ; i = Math.floor(i / 26) - 1) {
    s = String.fromCharCode(97 + (i % 26)) + s;
    if (i < 26) return s;
  }
}

/**
 * Refuses a destination inside the open library's own folder other than its `Exports` folder (by real path; the check
 * the imports and the open-format export use, R362 c, R92 I1, with `Exports` allowed, R408 c), an existing folder and a symbolic link (R379, FR-A14). InvalidInputError, path-free.
 */
async function checkDestination(repo: Repo, outputPath: string): Promise<void> {
  if (await exportDestinationInsideLibrary(outputPath, repoLibrary(repo))) throw new InvalidInputError(IN_LIBRARY_TEXT.exportFile);
  const st = await lstat(outputPath).catch(() => null);
  if (st?.isSymbolicLink()) throw new InvalidInputError(EXPORT_FILE_IS_LINK);
  if (st?.isDirectory()) throw new InvalidInputError(EXPORT_FILE_IS_FOLDER);
}

/**
 * The export, its text written atomically (0600) to `outputPath` between its two audit entries (FR-966). Nothing is
 * written when the export or the destination is refused (the destination is checked first, so a refused one is not even
 * evaluated) or when the "started" entry cannot be. When only the "finished" entry fails, the file stays and the export
 * succeeds, with REFMAN_UNFINISHED_NOTE as the last of its `notes`; nothing of the error or of the place is in them.
 */
export async function writeRefmanExport(
  repo: Repo,
  projectId: string,
  sourceIds: string[],
  format: RefmanFormat,
  outputPath: string,
  opts: RefmanExportOptions = {},
): Promise<RefmanExportResult> {
  await checkDestination(repo, outputPath);
  const r = await buildExport(repo, projectId, sourceIds, format, opts);
  const saved = await publishRecorded(repo, projectId, "export.refman", auditDetails(format, r, opts), async (_clock, _tz, started, stillWritable) => {
    await checkDestination(repo, outputPath); // again: it may have changed since the reading, or while this waited its turn
    await started();
    await checkDestination(repo, outputPath);
    stillWritable(); // FR-979, A5: a library lost during that look gets no file
    await writeFileAtomic(outputPath, r.text, { mode: 0o600 });
  });
  return saved.finished ? r : { ...r, notes: [...r.notes, REFMAN_UNFINISHED_NOTE] };
}
