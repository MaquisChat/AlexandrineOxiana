/** Crossref REST API: `https://api.crossref.org/works/{doi}`. */
import { EdtfLite, biblioOf, normalizeTitle, toIsbn13, type Biblio, type Creator, type SourceType } from "@ao/core";
import { clean } from "../extract/names.js";
import { requestRules, type LookupContext, type LookupResult } from "./context.js";
import { NO_SPACE, plainName, plainText } from "./plain-text.js";

interface CrossrefPerson {
  given?: string;
  family?: string;
  name?: string;
}
interface CrossrefWork {
  DOI?: string;
  type?: string;
  title?: string[];
  subtitle?: string[];
  author?: CrossrefPerson[];
  editor?: CrossrefPerson[];
  translator?: CrossrefPerson[];
  "container-title"?: string[];
  publisher?: string;
  issued?: { "date-parts"?: Array<Array<number | null>> };
  "published-print"?: { "date-parts"?: Array<Array<number | null>> };
  /** A thesis has often this date alone. */
  approved?: { "date-parts"?: Array<Array<number | null>> };
  published?: { "date-parts"?: Array<Array<number | null>> };
  ISSN?: string[];
  ISBN?: string[];
  volume?: string;
  issue?: string;
  page?: string;
  "article-number"?: string;
  edition?: string | number;
  "edition-number"?: string | number;
  "publisher-location"?: string;
}

const TYPES: Record<string, SourceType> = {
  "journal-article": "article-journal",
  "proceedings-article": "article-journal",
  book: "book",
  monograph: "book",
  "edited-book": "book",
  "reference-book": "book",
  "book-chapter": "chapter",
  "book-section": "chapter",
  "book-part": "chapter",
  "reference-entry": "chapter",
  "posted-content": "preprint",
  report: "report",
  "report-component": "report",
  dissertation: "thesis",
  dataset: "dataset",
};

/** Path-encodes a DOI but keeps its slashes readable (Crossref and OpenAlex accept both). */
export const encodeDoi = (doi: string) => encodeURIComponent(doi).replace(/%2F/giu, "/");

/** Crossref date-parts to EDTF-lite; parts stop at the first that is missing or no month or day ([[2020, null, 5]], [[2020, 0]] → "2020"). */
export function datePartsToEdtf(dp: Array<Array<number | null>> | undefined): string | undefined {
  let date: string | undefined;
  for (const n of (dp?.[0] ?? []).slice(0, 3)) {
    if (typeof n !== "number" || !Number.isInteger(n) || (date === undefined && n < 1000)) break;
    const next: string = date === undefined ? String(n) : `${date}-${String(n).padStart(2, "0")}`;
    if (!EdtfLite.safeParse(next).success) break;
    date = next;
  }
  return date;
}

function people(list: CrossrefPerson[] | undefined, role: Creator["role"]): Creator[] {
  return (list ?? []).flatMap((p): Creator[] => {
    const family = p.family ? plainName(p.family) : undefined;
    const given = p.given ? plainName(p.given) : undefined;
    if (family) return [{ ...(given ? { given } : {}), family, role }];
    if (p.name) return [{ literal: plainText(p.name), role }];
    return [];
  });
}

/** Bibliographic text from a service, cleaned like its other values (control characters, spacing). */
export function cleanBiblio(b: Biblio): Biblio {
  const out: Biblio = {};
  for (const [k, v] of Object.entries(b) as Array<[keyof Biblio, string]>) {
    const t = clean(v);
    if (t) out[k] = t;
  }
  return out;
}

/** FR-1038: the title holds the subtitle already: at its end, or, for more than one word, anywhere (case and punctuation aside). */
function holdsSubtitle(title: string, sub: string): boolean {
  const t = normalizeTitle(title);
  const s = normalizeTitle(sub);
  if (!s) return false;
  if (NO_SPACE.test(s)) return t.endsWith(s);
  return ` ${t}`.endsWith(` ${s}`) || (s.includes(" ") && ` ${t} `.includes(` ${s} `));
}

/** The title with its subtitle, once. */
export function withSubtitle(title: string, sub: string): string {
  if (!sub || holdsSubtitle(title, sub)) return title;
  return /[:?!]$/.test(title.trimEnd()) ? `${title.trimEnd()} ${sub}` : `${title}: ${sub}`;
}

/**
 * FR-1038: what the work appeared in, and the series. Crossref names the outermost first: a whole book's container title
 * is its series; of the two of a chapter, a conference paper or an "other" the last is the book and the first the series.
 */
function appearedIn(w: CrossrefWork, type: SourceType): { container?: string; collectionTitle?: string } {
  const names = [...new Set((w["container-title"] ?? []).map((n) => plainText(n)).filter(Boolean))];
  if (!names.length) return {};
  if (type === "book") return { collectionTitle: names[0]! };
  if (names.length > 1 && (type === "chapter" || w.type === "proceedings-article" || w.type === "other")) return { container: names.at(-1)!, collectionTitle: names[0]! };
  return { container: names[0]! };
}

/** Publishers whose place is known to come glued to their name ("Oxford University PressNew York"). */
const PRESS = /^((?:Oxford|Cambridge|Harvard|Princeton|Yale|Stanford|Columbia|Cornell|Duke|Edinburgh|Manchester|Amsterdam) University Press)(\p{Lu}.*)$/u;

/** FR-1038: the publisher and its place, parted where they are certainly glued together. */
function publisherOf(w: CrossrefWork): { publisher?: string; publisherPlace?: string } {
  const name = plainText(w.publisher ?? "");
  const place = plainText(w["publisher-location"] ?? "");
  const glued = PRESS.exec(name);
  // With the place given apart: glued when no blank stands before it at the name's end.
  const ends = place !== "" && /^\p{Lu}/u.test(place) && name.endsWith(place) && /\p{Ll}$/u.test(name.slice(0, -place.length));
  const publisher = glued ? glued[1]! : ends ? name.slice(0, -place.length) : name;
  const publisherPlace = place || glued?.[2];
  return { ...(publisher ? { publisher } : {}), ...(publisherPlace ? { publisherPlace } : {}) };
}

/** `words`: the item's own title or the typed line (see plainText). */
export function mapCrossref(w: CrossrefWork, doi: string, words?: string): LookupResult | null {
  const title = plainText(w.title?.[0] ?? "", words);
  if (!title) return null;
  const sub = plainText(w.subtitle?.[0] ?? "", words);
  const issn = w.ISSN?.[0];
  const isbns = [...new Set((w.ISBN ?? []).map((i) => toIsbn13(i)).filter((i): i is string => !!i))];
  // `issued` is the earliest of all dates, often the day an article went online: the printed date first (FR-1038).
  const issued =
    datePartsToEdtf(w["published-print"]?.["date-parts"]) ??
    datePartsToEdtf(w.issued?.["date-parts"]) ??
    datePartsToEdtf(w.published?.["date-parts"]) ??
    (w.type === "dissertation" ? datePartsToEdtf(w.approved?.["date-parts"]) : undefined);
  // A part of a book may come as "other": with an ISBN and a container it is a chapter (FR-1038).
  const type = w.type === "other" && isbns.length && w["container-title"]?.length ? "chapter" : (TYPES[w.type ?? ""] ?? "other");
  const { publisher, publisherPlace } = publisherOf(w);
  const { container, collectionTitle } = appearedIn(w, type);
  return {
    title: withSubtitle(title, sub),
    creators: [...people(w.author, "author"), ...people(w.editor, "editor"), ...people(w.translator, "translator")],
    ...(issued ? { issued } : {}),
    ...(container ? { container } : {}),
    ...(publisher ? { publisher } : {}),
    ...cleanBiblio(
      biblioOf({ volume: w.volume, issue: w.issue, page: w.page || w["article-number"], edition: w["edition-number"] ?? w.edition, publisherPlace, collectionTitle }),
    ),
    type,
    identifiers: { doi: (w.DOI ?? doi).toLowerCase(), ...(isbns.length ? { isbn: isbns } : {}), ...(issn ? { issn } : {}) },
    provider: "crossref",
  };
}

/** null: Crossref does not know the DOI. Throws LookupHttpError when it cannot be asked. */
export async function crossrefWork(doi: string, ctx: LookupContext): Promise<LookupResult | null> {
  const res = await ctx.http.getJson<{ message?: CrossrefWork }>(`https://api.crossref.org/works/${encodeDoi(doi)}`, {
    cacheKey: `crossref:doi:${doi}`,
    ttlDays: 30,
    ...requestRules(ctx),
  });
  return res?.message ? mapCrossref(res.message, doi, ctx.ownTitle) : null;
}
