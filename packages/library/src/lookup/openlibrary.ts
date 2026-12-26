/** Open Library: `https://openlibrary.org/isbn/{isbn}.json` (redirects to the edition) + author records. */
import { biblioOf, toIsbn13, type Creator } from "@ao/core";
import { normalizeDate, organisationName, parseName } from "../extract/names.js";
import { LookupHttpError, LookupLeftOutError } from "./http.js";
import { requestRules, type LookupContext, type LookupResult } from "./context.js";
import { cleanBiblio, withSubtitle } from "./crossref.js";
import { plainName, plainText } from "./plain-text.js";

interface Edition {
  title?: string;
  subtitle?: string;
  authors?: Array<{ key?: string }>;
  works?: Array<{ key?: string }>;
  publishers?: string[];
  publish_date?: string;
  isbn_13?: string[];
  isbn_10?: string[];
  by_statement?: string;
  number_of_pages?: number;
  publish_places?: string[];
  edition_name?: string;
  series?: string[];
}

const MAX_AUTHORS = 10;
const WORK_KEY = /^\/works\/OL\d+W$/u;
const AUTHOR_KEY = /^\/authors\/OL\d+A$/u;

export async function openLibraryIsbn(isbn13: string, ctx: LookupContext): Promise<LookupResult | null> {
  const opts = { ttlDays: 30, ...requestRules(ctx) };
  const ed = await ctx.http.getJson<Edition>(`https://openlibrary.org/isbn/${isbn13}.json`, { ...opts, cacheKey: `openlibrary:isbn:${isbn13}` });
  const title = plainText(ed?.title ?? "");
  if (!ed || !title) return null;

  const named = (list: Array<{ key?: string } | null | undefined> | undefined) => (list ?? []).flatMap((a) => (a?.key && AUTHOR_KEY.test(a.key) ? [a.key] : []));
  const people = async (authors: string[]): Promise<Creator[]> => {
    const creators: Creator[] = [];
    for (const key of authors.slice(0, MAX_AUTHORS)) {
      const rec = await ctx.http.getJson<{ name?: string; personal_name?: string; entity_type?: string }>(`https://openlibrary.org${key}.json`, {
        ...opts,
        cacheKey: `openlibrary:author:${key}`,
      });
      const name = rec?.name ?? rec?.personal_name ?? "";
      const literal = rec?.entity_type === "org" ? plainText(name) : "";
      if (literal) {
        creators.push({ literal: organisationName(literal), role: "author" });
        continue;
      }
      const c = parseName(plainName(name));
      if (c) creators.push(c);
    }
    return creators;
  };
  let creators = await people(named(ed.authors));
  const work = ed.works?.[0]?.key;
  if (!named(ed.authors).length && work && WORK_KEY.test(work)) {
    // FR-1038: a book that a person added there by hand has its authors on the work, none on the edition.
    try {
      const w = await ctx.http.getJson<{ authors?: Array<{ author?: { key?: string } } | null> }>(`https://openlibrary.org${work}.json`, { ...opts, cacheKey: `openlibrary:work:${work}` });
      creators = await people(named(w?.authors?.map((a) => a?.author)));
    } catch (e) {
      // An addition only: the edition that was read is not lost with it.
      if (!(e instanceof LookupHttpError || e instanceof LookupLeftOutError)) throw e;
      ctx.debug?.(`the authors of an Open Library edition's work could not be read: ${e.message}`);
    }
  }

  const isbns = [...new Set([isbn13, ...(ed.isbn_13 ?? []), ...(ed.isbn_10 ?? [])].map((i) => toIsbn13(i)).filter((i): i is string => !!i))];
  const issued = normalizeDate(ed.publish_date);
  const sub = plainText(ed.subtitle ?? "");
  return {
    title: withSubtitle(title, sub),
    creators,
    ...(issued ? { issued } : {}),
    ...(ed.publishers?.[0] ? { publisher: plainText(ed.publishers[0]) } : {}),
    ...cleanBiblio(
      biblioOf({
        publisherPlace: ed.publish_places?.[0],
        edition: ed.edition_name,
        numberOfPages: Number.isInteger(ed.number_of_pages) && ed.number_of_pages! > 0 ? ed.number_of_pages : undefined,
        collectionTitle: ed.series?.[0],
      }),
    ),
    type: "book",
    identifiers: { isbn: isbns },
    provider: "openlibrary",
  };
}
