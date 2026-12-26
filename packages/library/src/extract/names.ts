/** Small, pure helpers shared by the extractors and the lookup clients. */
import type { Creator } from "@ao/core";

type Role = Creator["role"];

/**
 * A person's name as written ("Family, Given" or "Given Family") to a Creator. Trailing
 * cataloguing punctuation ("Adebayo, Ngozi,") is dropped; a single word becomes `literal`.
 */
/** Longest name text considered; longer input is cut first (keeps every step linear, R55). */
export const MAX_NAME_CHARS = 2000;
const TRAILING = new Set([" ", ",", ";", ":"]);
const isLetter = (ch: string | undefined) => !!ch && /^\p{L}$/u.test(ch);

export function parseName(raw: string, role: Role = "author"): Creator | undefined {
  let s = clean(raw.slice(0, MAX_NAME_CHARS));
  // Trailing cataloguing punctuation, scanned from the end (no backtracking regex).
  let end = s.length;
  while (end > 0 && TRAILING.has(s[end - 1]!)) end--;
  s = s.slice(0, end);
  // "Tomás." loses its full stop, but the initial in "Smith, J." keeps it (two letters before the dot).
  const chars = Array.from(s);
  if (chars.length >= 3 && chars[chars.length - 1] === "." && isLetter(chars[chars.length - 2]) && isLetter(chars[chars.length - 3])) s = s.slice(0, -1);
  if (!s) return undefined;
  const comma = s.indexOf(",");
  if (comma > 0) {
    const family = s.slice(0, comma).trim();
    const rest = s.slice(comma + 1);
    const next = rest.indexOf(",");
    const given = (next >= 0 ? rest.slice(0, next) : rest).trim();
    return given ? { family, given, role } : { family, role };
  }
  const parts = s.split(/\s+/u);
  if (parts.length === 1) return { literal: s, role };
  return { given: parts.slice(0, -1).join(" "), family: parts[parts.length - 1]!, role };
}

/**
 * An organisation's name as a catalogue writes it, as one name (FR-1038): without the punctuation a catalogue puts at the
 * end ("Bureau of the Census."), but with the full stop of an abbreviation ("Harbour Books Inc.").
 */
export function organisationName(raw: string): string {
  const s = clean(raw.slice(0, MAX_NAME_CHARS)).replace(/[ ,;:]+$/u, "");
  return /\p{Ll}{4}\.$/u.test(s) ? s.slice(0, -1) : s;
}

/** Splits a free-text author list ("A; B", "A and B", "A & B") into Creators. */
export function parseNameList(raw: string, role: Role = "author"): Creator[] {
  // Whitespace collapsed first, so the separator pattern never rescans a long run of spaces.
  const t = clean(raw.slice(0, MAX_NAME_CHARS * 10));
  const parts = t.includes(";") ? t.split(";") : t.split(/ (?:and|&) /iu);
  return parts.map((p) => parseName(p, role)).filter((c): c is Creator => c !== undefined);
}

/** Collapses whitespace and strips control characters. */
export function clean(s: string): string {
  return s.replace(/[\u0000-\u001f\u007f]+/gu, " ").replace(/\s+/gu, " ").trim();
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};
const pad = (n: number) => String(n).padStart(2, "0");

function ymd(y: number, m?: number, d?: number): string | undefined {
  if (y < 1000 || y > 2999) return undefined;
  if (m === undefined) return String(y);
  if (m < 1 || m > 12) return String(y);
  if (d === undefined || d < 1 || d > 31) return `${y}-${pad(m)}`;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/**
 * A loosely written date to EDTF-lite (YYYY, YYYY-MM or YYYY-MM-DD), or undefined. Handles ISO
 * dates and timestamps (the calendar date as written, no zone conversion), "2018/06/15",
 * PDF dates ("D:20210304050607Z"), "May 1, 2009", "1 May 2009", "May 2009" and a bare year.
 */
export function normalizeDate(raw: string | undefined | null): string | undefined {
  if (!raw) return undefined;
  const s = clean(String(raw)).slice(0, 200);
  let m = /^D:(\d{4})(\d{2})?(\d{2})?/.exec(s);
  if (m) return ymd(Number(m[1]), m[2] ? Number(m[2]) : undefined, m[3] ? Number(m[3]) : undefined);
  m = /^(\d{4})(?:[-/.](\d{1,2})(?:[-/.](\d{1,2}))?)?(?=$|[T\s])/.exec(s);
  if (m) return ymd(Number(m[1]), m[2] ? Number(m[2]) : undefined, m[3] ? Number(m[3]) : undefined);
  const mon = (w: string) => MONTHS[w.toLowerCase().slice(0, 4)] ?? MONTHS[w.toLowerCase().slice(0, 3)];
  m = /^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$/.exec(s);
  if (m && mon(m[1]!)) return ymd(Number(m[3]), mon(m[1]!), Number(m[2]));
  m = /^(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})$/.exec(s);
  if (m && mon(m[2]!)) return ymd(Number(m[3]), mon(m[2]!), Number(m[1]));
  m = /^([A-Za-z]{3,9})\.?,?\s+(\d{4})$/.exec(s);
  if (m && mon(m[1]!)) return ymd(Number(m[2]), mon(m[1]!));
  m = /(?<!\d)(1[5-9]\d{2}|20\d{2})(?!\d)/.exec(s);
  return m ? m[1] : undefined;
}

export { cleanText, decodeEntities, markupToText } from "./markup-text.mjs";
