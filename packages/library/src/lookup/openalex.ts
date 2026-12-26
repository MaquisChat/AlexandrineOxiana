/** OpenAlex: `https://api.openalex.org/works/doi:{doi}` and title search. */
import { biblioOf, type SourceType } from "@ao/core";
import { clean, normalizeDate, parseName } from "../extract/names.js";
import { requestRules, type LookupContext, type LookupResult } from "./context.js";
import { cleanBiblio, encodeDoi } from "./crossref.js";
import { plainText } from "./plain-text.js";

interface OpenAlexWork {
  doi?: string | null;
  title?: string | null;
  display_name?: string | null;
  publication_date?: string | null;
  publication_year?: number | null;
  type?: string | null;
  authorships?: Array<{ author?: { display_name?: string | null } | null; raw_author_name?: string | null }> | null;
  biblio?: { volume?: string | null; issue?: string | null; first_page?: string | null; last_page?: string | null } | null;
  primary_location?: { source?: { display_name?: string | null; host_organization_name?: string | null; issn_l?: string | null; issn?: string[] | null } | null } | null;
}

const TYPES: Record<string, SourceType> = {
  article: "article-journal",
  review: "article-journal",
  letter: "article-journal",
  editorial: "article-journal",
  book: "book",
  "book-chapter": "chapter",
  preprint: "preprint",
  dissertation: "thesis",
  dataset: "dataset",
  report: "report",
};

export function mapOpenAlex(w: OpenAlexWork): LookupResult | null {
  const title = plainText(w.title ?? w.display_name ?? "");
  if (!title) return null;
  const doi = w.doi ? w.doi.replace(/^https?:\/\/(?:dx\.)?doi\.org\//iu, "").toLowerCase() : undefined;
  const issued = normalizeDate(w.publication_date) ?? (w.publication_year ? String(w.publication_year) : undefined);
  const source = w.primary_location?.source;
  const creators = (w.authorships ?? []).flatMap((a) => {
    const c = parseName(plainText(a.author?.display_name ?? a.raw_author_name ?? ""));
    return c ? [c] : [];
  });
  const b = w.biblio;
  const first = b?.first_page?.trim();
  const last = b?.last_page?.trim();
  const page = first && last && last !== first ? `${first}–${last}` : first || undefined;
  const issn = source?.issn_l ?? source?.issn?.[0];
  return {
    title,
    creators,
    ...(issued ? { issued } : {}),
    ...cleanBiblio(biblioOf({ volume: b?.volume, issue: b?.issue, page })),
    ...(source?.display_name ? { container: plainText(source.display_name) } : {}),
    ...(source?.host_organization_name ? { publisher: plainText(source.host_organization_name) } : {}),
    // An own property only: a kind such as "constructor" or "__proto__" is "other" (R271 M1).
    type: typeof w.type === "string" && Object.hasOwn(TYPES, w.type) ? TYPES[w.type]! : "other",
    identifiers: { ...(doi ? { doi } : {}), ...(issn ? { issn } : {}) },
    provider: "openalex",
  };
}

export async function openAlexWork(doi: string, ctx: LookupContext): Promise<LookupResult | null> {
  const w = await ctx.http.getJson<OpenAlexWork>(`https://api.openalex.org/works/doi:${encodeDoi(doi)}`, {
    cacheKey: `openalex:doi:${doi}`,
    ttlDays: 30,
    ...requestRules(ctx),
  });
  return w ? mapOpenAlex(w) : null;
}

export async function openAlexSearch(title: string, creator: string | undefined, ctx: LookupContext): Promise<LookupResult[]> {
  const q = clean([title, creator].filter(Boolean).join(" "));
  if (!q) return [];
  const url = `https://api.openalex.org/works?${new URLSearchParams({ search: q, "per-page": "5" })}`;
  const res = await ctx.http.getJson<{ results?: OpenAlexWork[] }>(url, {
    cacheKey: `openalex:search:${q.toLowerCase()}`,
    ttlDays: 30,
    ...requestRules(ctx),
  });
  return (res?.results ?? []).map(mapOpenAlex).filter((r): r is LookupResult => r !== null);
}
