import type { Creator, FieldEvidence } from "../model/index.js";
import { primary } from "../model/text.js";
import type { MultiText } from "../model/text.js";

/** What an external lookup (Crossref, OpenLibrary, ...) returned for an identifier. */
export type LookupEvidence = {
  provider: string;
  matchedIdentifier?: string;
  title?: string;
  creators?: Creator[];
  issued?: string;
};

/** Only this many characters of the document text are searched. */
export const DOC_TEXT_LIMIT = 20_000;

/** Source kinds that, on their own, justify "single-source" (filename and ai never do). */
export const TRUSTED_KINDS: ReadonlySet<string> = new Set([
  "embedded", "lookup", "zotero", "refman", "platform-json", "page-dom", "ocr",
]);

const KEEP_MARKS = /([\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3099\u309A\uFF9E\uFF9F]+)/u;

/**
 * NFKD, strip combining marks, lowercase, drop punctuation and symbols, collapse whitespace.
 * Kana and Hangul runs use NFKC instead, so voicing marks survive (バ stays distinct from ハ).
 */
export function normalizeTitle(s: string): string {
  return s
    .split(KEEP_MARKS)
    .map((part, i) => (i % 2 === 1 ? part.normalize("NFKC") : part.normalize("NFKD").replace(/\p{M}+/gu, "")))
    .join("")
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

export const NO_SPACE_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

function tokens(normalized: string): Set<string> {
  const out = new Set<string>();
  for (const word of normalized.split(" ")) {
    if (!word) continue;
    if (NO_SPACE_SCRIPT.test(word)) {
      const chars = Array.from(word);
      if (chars.length === 1) out.add(chars[0]!);
      for (let i = 0; i + 1 < chars.length; i++) out.add(chars[i]! + chars[i + 1]!);
    } else out.add(word);
  }
  return out;
}

/** A title's letters and digits without its blanks. */
const lettersOf = (s: string) => normalizeTitle(s).replace(/ /gu, "");

/**
 * Two titles are the same but for case, accents, signs and blanks (FR-1038). A lookup service's title may hold a tag where
 * the printed one has a blank, or where it has nothing: read either way it is one title.
 */
export function sameLetters(a: string, b: string): boolean {
  const x = lettersOf(a);
  return x !== "" && x === lettersOf(b);
}

/**
 * Token-set similarity in [0,1]: Dice coefficient 2*|A ∩ B| / (|A| + |B|) over the sets of
 * normalized tokens. Tokens are whitespace-separated words, except words containing
 * Han/kana/Thai/etc. (scripts written without spaces), which are replaced by their character
 * bigrams (a single character stays as itself). Either side empty gives 0. Titles of the same letters (sameLetters) give 1.
 */
export function titleSimilarity(a: string, b: string): number {
  if (sameLetters(a, b)) return 1;
  const A = tokens(normalizeTitle(a));
  const B = tokens(normalizeTitle(b));
  if (A.size === 0 || B.size === 0) return 0;
  let common = 0;
  for (const t of A) if (B.has(t)) common++;
  return (2 * common) / (A.size + B.size);
}

/** The similarity at or above which two titles agree (the import's and the checks' threshold), when their numbers match (titlesAgree). */
export const TITLE_AGREE = 0.9;

/** Words after which a roman numeral or a spelled-out number is a number of the title (FR-695, R425). */
const VOLUME_WORDS = new Set(["volume", "vol", "part", "pt", "book", "number", "no", "issue", "edition", "band", "teil", "tome", "tomo", "parte"]);
const SPELLED: ReadonlyMap<string, number> = new Map(
  [
    ["one", "first"], ["two", "second"], ["three", "third"], ["four", "fourth"], ["five", "fifth"], ["six", "sixth"],
    ["seven", "seventh"], ["eight", "eighth"], ["nine", "ninth"], ["ten", "tenth"], ["eleven", "eleventh"], ["twelve", "twelfth"],
  ].flatMap(([a, b], i) => [[a!, i + 1] as const, [b!, i + 1] as const]),
);
/** R766 (M2): a well-formed roman numeral from I to XXXIX (the letters i, v, x only): "di", "mix", "cd" are words. */
const ROMAN = /^x{0,3}(?:ix|iv|v?i{0,3})$/u;
const ROMAN_VALUE: Readonly<Record<string, number>> = { i: 1, v: 5, x: 10 };

/** A volume word followed directly by a full stop and a letter or digit ("Vol.II", "No.3", "pt.1"): R766 (M1 a). */
const GLUED_VOLUME_WORD = new RegExp(`(?<![\\p{L}\\p{N}])(${[...VOLUME_WORDS].join("|")})\\.(?=[\\p{L}\\p{N}])`, "giu");

/** The value of one decimal digit of any script: Unicode's decimal digits come in runs of ten, each run starting at zero. */
function digitValue(d: string): string {
  const cp = d.codePointAt(0)!;
  let k = 0;
  while (cp - k - 1 >= 0 && /\p{Nd}/u.test(String.fromCodePoint(cp - k - 1))) k++;
  return String(k % 10);
}

function romanValue(w: string): number | undefined {
  if (!w || !ROMAN.test(w)) return undefined;
  let total = 0;
  for (let k = 0; k < w.length; k++) {
    const v = ROMAN_VALUE[w[k]!]!;
    const next = k + 1 < w.length ? ROMAN_VALUE[w[k + 1]!]! : 0;
    total += v < next ? -v : v;
  }
  return total;
}

/**
 * The numbers of a title, in order (FR-695, R425), after normalizeTitle: every run of digits anywhere ("2019",
 * "2nd" is 2, "covid19" is 19; leading zeros dropped), and a roman numeral (I to XXXIX) or a spelled-out number (one to twelve,
 * first to twelfth) only where it directly follows a volume word (volume, vol, part, pt, book, number, no, issue,
 * edition, band, teil, tome, tomo, parte). "Elizabeth II" has none.
 */
export function titleNumbers(title: string): string[] {
  return readTitleNumbers(title).map((n) => n.value);
}

/** The numbers of titleNumbers, each with whether it directly follows a volume word. */
export function readTitleNumbers(title: string): Array<{ value: string; afterVolumeWord: boolean }> {
  const out: Array<{ value: string; afterVolumeWord: boolean }> = [];
  // R766 (M1 a): a volume word written without a space before its numeral ("Vol.II", "No.3") is split off it first.
  const words = normalizeTitle(title.replace(GLUED_VOLUME_WORD, "$1 ")).split(" ");
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    const afterVolumeWord = i > 0 && VOLUME_WORDS.has(words[i - 1]!);
    // R766 (M1 b): digits of every script, by their value ("٢٠١٩" is 2019).
    for (const m of w.matchAll(/\p{Nd}+/gu)) out.push({ value: Array.from(m[0], digitValue).join("").replace(/^0+(?=\d)/u, ""), afterVolumeWord });
    if (afterVolumeWord && !/\p{Nd}/u.test(w)) {
      const v = SPELLED.get(w) ?? romanValue(w);
      if (v !== undefined) out.push({ value: String(v), afterVolumeWord });
    }
  }
  return out;
}

/**
 * Two titles agree (FR-695, R425): similar at or above TITLE_AGREE, and with the same numbers in the same order
 * (titleNumbers) — two titles whose numbers differ, or of which only one has a number, do not agree, however similar
 * the rest. The one rule of the import's resolution and of the checks' title corroboration.
 */
export function titlesAgree(a: string, b: string): boolean {
  if (titleSimilarity(a, b) < TITLE_AGREE) return false;
  const x = titleNumbers(a), y = titleNumbers(b);
  return x.length === y.length && x.every((n, i) => n === y[i]);
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Read an RFC 6901 pointer from a value; undefined when absent. */
export function getByPointer(root: unknown, pointer: string): unknown {
  let cur: unknown = root;
  if (pointer === "") return cur;
  for (const raw of pointer.split("/").slice(1)) {
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(cur)) cur = cur[Number(key)];
    else if (isRecord(cur)) cur = cur[key];
    else return undefined;
  }
  return cur;
}

/** Plain text of a value that may be a string, number or MultiText; undefined otherwise. */
export function textOf(v: unknown): string | undefined {
  if (typeof v === "string") return v;
  if (typeof v === "number") return String(v);
  if (isRecord(v) && Array.isArray(v.variants)) {
    const ok = v.variants.every((x) => isRecord(x) && typeof x.value === "string");
    return ok ? primary(v as unknown as MultiText) : undefined;
  }
  return undefined;
}

/** Every text variant of a value (all MultiText variants, or the single string). */
export function textVariants(v: unknown): string[] {
  if (typeof v === "string") return [v];
  if (isRecord(v) && Array.isArray(v.variants)) {
    return v.variants.flatMap((x) => (isRecord(x) && typeof x.value === "string" ? [x.value] : []));
  }
  return [];
}

/** Handles are compared case-insensitively, ignoring a leading "@". */
export function handleKey(s: string): string {
  return s.trim().replace(/^@/, "").toLowerCase();
}

/** Independence key: the kind, or "lookup:<provider>" for lookups. */
export function sourceKey(e: Pick<FieldEvidence, "source">): string {
  return e.source.kind === "lookup" ? `lookup:${e.source.provider ?? ""}` : e.source.kind;
}

export type Edtf = { y: number; m?: number; d?: number };

export function parseEdtf(s: unknown): Edtf | undefined {
  if (typeof s !== "string") return undefined;
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?[?~]?$/.exec(s.trim());
  if (!m) return undefined;
  if (m[4] !== undefined && (Number(m[4]) > 23 || Number(m[5]) > 59 || (m[6] !== undefined && Number(m[6]) > 60))) return undefined;
  const y = Number(m[1]);
  const mo = m[2] ? Number(m[2]) : undefined;
  const d = m[3] ? Number(m[3]) : undefined;
  if (mo !== undefined && (mo < 1 || mo > 12)) return undefined;
  if (d !== undefined && mo !== undefined) {
    const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    const max = mo === 2 ? (leap ? 29 : 28) : [31, 0, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1]!;
    if (d < 1 || d > max) return undefined;
  }
  return { y, m: mo, d };
}

/** Equal at the precision of the less precise value. */
export function datesEqual(a: Edtf, b: Edtf): boolean {
  if (a.y !== b.y) return false;
  if (a.m === undefined || b.m === undefined) return true;
  if (a.m !== b.m) return false;
  if (a.d === undefined || b.d === undefined) return true;
  return a.d === b.d;
}

/** Dates a platform snapshot offers: UTC date of `timestamp` (epoch seconds), and `upload_date` (YYYYMMDD). */
export function snapshotDates(snap: Record<string, unknown> | undefined): Edtf[] {
  const out: Edtf[] = [];
  if (!snap) return out;
  const ts = typeof snap.timestamp === "number" ? snap.timestamp : typeof snap.timestamp === "string" ? Number(snap.timestamp) : NaN;
  if (Number.isFinite(ts)) {
    const d = new Date(ts * 1000);
    if (!Number.isNaN(d.getTime())) out.push(parseEdtf(d.toISOString().slice(0, 10))!);
  }
  const u = typeof snap.upload_date === "string" ? /^(\d{4})(\d{2})(\d{2})$/.exec(snap.upload_date) : null;
  if (u) out.push({ y: Number(u[1]), m: Number(u[2]), d: Number(u[3]) });
  return out;
}

/** At most 80 characters of a value, for use inside a reason sentence. */
export function clip(v: unknown): string {
  const s = textOf(v) ?? (typeof v === "object" ? JSON.stringify(v) ?? "" : String(v));
  return s.length > 80 ? `${s.slice(0, 77)}...` : s;
}

const WORD_CHAR = /[\p{L}\p{N}]/u;
const isLatinWordChar = (ch: string | undefined) => !!ch && WORD_CHAR.test(ch) && !NO_SPACE_SCRIPT.test(ch);

/**
 * Does normalized `hay` contain normalized `needle`, with word boundaries wherever the needle starts
 * or ends in a spaced-script (Latin etc.) character? Works for mixed Latin+CJK needles.
 */
export function hasTokens(hay: string, needle: string): boolean {
  if (!needle) return false;
  const first = needle[0], last = needle[needle.length - 1];
  for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + 1)) {
    if (isLatinWordChar(first) && isLatinWordChar(hay[i - 1])) continue;
    if (isLatinWordChar(last) && isLatinWordChar(hay[i + needle.length])) continue;
    return true;
  }
  return false;
}

/**
 * Is a normalized title/name long enough to be grounded by text alone, and does the text contain it?
 * Titles: at least 2 tokens or 8 characters (CJK: 2 characters). Names: at least 3 characters (CJK: 2).
 */
/** Long enough to be trusted as a match on its own? Titles: 2 tokens or 8 chars; names: 3 chars; CJK: 2 chars. */
export function longEnough(needle: string, kind: "title" | "name"): boolean {
  if (NO_SPACE_SCRIPT.test(needle)) return Array.from(needle).length >= 2;
  if (kind === "title") return needle.split(" ").length >= 2 || needle.length >= 8;
  return needle.length >= 3;
}

export function groundedIn(hay: string, needle: string, kind: "title" | "name"): boolean {
  return longEnough(needle, kind) && hasTokens(hay, needle);
}

/** Number of date components given (1 year, 2 month, 3 day). */
export const datePrecision = (e: Edtf): number => (e.d !== undefined ? 3 : e.m !== undefined ? 2 : 1);

// ---------------------------------------------------------------- dates written in running text

const MONTH_NAMES: string[][] = [
  ["january", "jan", "enero", "ene", "janeiro", "janvier", "janv", "januar", "janner"],
  ["february", "feb", "febrero", "fevereiro", "fev", "fevrier", "fevr", "februar"],
  ["march", "mar", "marzo", "marco", "mars", "marz"],
  ["april", "apr", "abril", "abr", "avril", "avr"],
  ["may", "mayo", "maio", "mai"],
  ["june", "jun", "junio", "junho", "juin", "juni"],
  ["july", "jul", "julio", "julho", "juillet", "juil", "juli"],
  ["august", "aug", "agosto", "ago", "aout"],
  ["september", "sep", "sept", "septiembre", "setiembre", "setembro", "septembre"],
  ["october", "oct", "octubre", "outubro", "octobre", "oktober", "okt"],
  ["november", "nov", "noviembre", "novembro", "novembre"],
  ["december", "dec", "diciembre", "dic", "dezembro", "dez", "decembre", "dezember"],
];
/**
 * Month names and common abbreviations (English, Spanish, Portuguese, French, German), accents removed.
 * Portuguese "set" and "out" are left out: they are everyday English words ("3 out of 2020 items").
 */
const MONTH_OF: ReadonlyMap<string, number> = new Map(MONTH_NAMES.flatMap((names, i) => names.map((n) => [n, i + 1] as const)));
const MONTH_RE = [...MONTH_OF.keys()].sort((a, b) => b.length - a.length).join("|");
const ORDINAL = "(?:st|nd|rd|th|er|e|o|a)?";
/** 17 May 2020 · 17. Mai 2020 · 17 de mayo de 2020 · the 17th of May, 2020 · 17-May-2020. No comma between day and month. */
const DAY_MONTH_YEAR = new RegExp(
  `(?<![\\p{L}\\p{N}])(?<!\\d[.,:/\u2013\u2014-])(?<!\\p{N}\\s)(\\d{1,2})${ORDINAL}(?:\\.?\\s+(?:(?:de|of|do|da|di|del|den|des)\\s+)?|-)(${MONTH_RE})(?![\\p{L}])(?:\\.?,?\\s+(?:(?:de|del|of|do|da)\\s+)?|-)(\\d{4})(?!\\d)`, "giu");
/** May 17, 2020 · June 5th 2020 · May the 17th, 2020 */
const MONTH_DAY_YEAR = new RegExp(`(?<![\\p{L}])(${MONTH_RE})(?![\\p{L}])\\.?\\s+(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(?:of\\s+)?(\\d{4})(?!\\d)`, "giu");
/** May 2020 · May, 2020 · mayo de 2020 · Sept. 2020 */
const MONTH_YEAR = new RegExp(`(?<![\\p{L}])(${MONTH_RE})(?![\\p{L}])\\.?,?\\s+(?:(?:de|del|of|do|da)\\s+)?(\\d{4})(?!\\d)`, "giu");
/** A number right after one of these is a volume, issue or page number, never a day or month. */
const NUMBER_LABEL = /(?:(?:^|[^\p{L}\p{N}])(?:no|nos|nr|n|num|number|vol|volume|issue|iss|p|pp|page|pages|heft|bd|jg|t|s|art|article)[.°]?|#)\s*:?\s*$/iu;
const fold = (s: string) => s.normalize("NFKD").replace(/\p{M}+/gu, "");
const labelled = (s: string, index: number) => NUMBER_LABEL.test(fold(s.slice(0, index)));

/**
 * Does the quoted passage state this date, with every component the date gives (year; month; day)
 * together in one recognizable date expression? A year alone only backs a year-only date.
 * Works on the raw passage (punctuation kept, whitespace collapsed), so "No. 3, May 2020" is not a day.
 * Recognized: 2020-05-17, 2020/05, 17.05.2020 or 5/17/2020 (only when day and month cannot be
 * swapped), 05/2020, 2020年5月17日, and month names: "17 May 2020", "May 17, 2020",
 * "17 de mayo de 2020", "le 1er mai 2020", "17. Mai 2020", "March 2020".
 * Not a day or month: a number right after a label such as "No.", "Vol.", "Number", "#", "p.", "Heft", "Jg."
 * (a colon after the label is allowed), the end of a page range ("pp. 5–17 May"), or a number directly
 * after another bare number ("Vol 12 3 May 2020").
 */
export function quoteStatesDate(quote: string, date: Edtf): boolean {
  const text = quote.normalize("NFKC").replace(/\s+/gu, " ");
  const stated: Edtf[] = [];
  const add = (e: Edtf | undefined) => {
    if (e && (e.m === undefined || (e.m >= 1 && e.m <= 12)) && (e.d === undefined || (e.d >= 1 && e.d <= 31))) stated.push(e);
  };
  if (new RegExp(`(?<!\\d)${String(date.y).padStart(4, "0")}(?!\\d)`).test(text)) add({ y: date.y });
  const n = (s: string | undefined) => (s === undefined ? undefined : Number(s));
  // Numeric forms. A date is not part of a longer dotted/slashed number (a DOI, a section number).
  for (const m of text.matchAll(/(?<![\d./-])(\d{4})[-/.](\d{1,2})(?:[-/.](\d{1,2}))?(?![./-]?\d)/g)) add({ y: Number(m[1]), m: n(m[2]), d: n(m[3]) });
  for (const m of text.matchAll(/(?<!\d)(\d{4})\s*[年년]\s*(\d{1,2})\s*[月월](?:\s*(\d{1,2})\s*[日일])?/g)) add({ y: Number(m[1]), m: n(m[2]), d: n(m[3]) });
  for (const m of text.matchAll(/(?<![\d./-])(\d{1,2})[-/.](\d{4})(?![./-]?\d)/g)) {
    if (!labelled(text, m.index)) add({ y: Number(m[2]), m: n(m[1]) }); // 05/2020, but not "Heft 5/2020"
  }
  for (const m of text.matchAll(/(?<![\d./-])(\d{1,2})([-/.])(\d{1,2})\2(\d{4})(?![./-]?\d)/g)) {
    const a = Number(m[1]), b = Number(m[3]), y = Number(m[4]);
    if (a === b) add({ y, m: a, d: a });
    else if (a > 12 && b <= 12) add({ y, m: b, d: a });
    else if (b > 12 && a <= 12) add({ y, m: a, d: b });
    // else 05/06/2020: day and month could be either way round, so it backs neither
  }
  // Month names.
  const f = fold(text);
  const month = (name: string) => MONTH_OF.get(name.toLowerCase());
  for (const m of f.matchAll(DAY_MONTH_YEAR)) {
    if (!labelled(f, m.index)) add({ y: Number(m[3]), m: month(m[2]!), d: Number(m[1]) });
  }
  for (const m of f.matchAll(MONTH_DAY_YEAR)) add({ y: Number(m[3]), m: month(m[1]!), d: Number(m[2]) });
  for (const m of f.matchAll(MONTH_YEAR)) {
    // Lower-case "may" and "march" directly before a year are ordinary English words ("results may 2020 vary").
    if (m[1] !== "may" && m[1] !== "march") add({ y: Number(m[2]), m: month(m[1]!) });
  }
  return stated.some((s) => s.y === date.y && (date.m === undefined || s.m === date.m) && (date.d === undefined || s.d === date.d));
}
