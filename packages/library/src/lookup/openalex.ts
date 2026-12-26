/** OpenAlex: `https://api.openalex.org/works/doi:{doi}` and title search. */
import { biblioOf, type Creator, type SourceType } from "@ao/core";
import { clean, normalizeDate, parseName } from "../extract/names.js";
import { isOpenAlexBudgetSpent, openAlexSearchPaused, openAlexSearchPausedUntil, pauseOpenAlexSearches, withoutCommands } from "../find/search.js";
import { requestRules, type LookupContext, type LookupResult } from "./context.js";
import { cleanBiblio, encodeDoi } from "./crossref.js";
import { plainName, plainText } from "./plain-text.js";
import { LookupHttpError, LookupLeftOutError, MAX_HOLD_MS, type GetOptions } from "./http.js";

interface OpenAlexWork {
  doi?: string | null;
  title?: string | null;
  display_name?: string | null;
  publication_date?: string | null;
  /** How much of `publication_date` the record states: "day", "month" or "year"; the rest is filled up with the first. */
  publication_date_precision?: string | null;
  publication_year?: number | null;
  type?: string | null;
  authorships?: Array<{ author?: { display_name?: string | null; type?: string | null } | null; raw_author_name?: string | null }> | null;
  biblio?: { volume?: string | null; issue?: string | null; first_page?: string | null; last_page?: string | null } | null;
  /** The works this one is part of: a chapter's book ("subwork"), a figure's article ("component"). */
  parent_works?: Array<{ display_name?: string | null; link_type?: string | null }> | null;
  primary_location?: { source?: { display_name?: string | null; type?: string | null; host_organization_name?: string | null; issn_l?: string | null; issn?: string[] | null } | null } | null;
}

const TYPES: Record<string, SourceType> = {
  article: "article-journal",
  review: "article-journal",
  letter: "article-journal",
  editorial: "article-journal",
  "conference-paper": "article-journal",
  "book-review": "article-journal",
  "data-paper": "article-journal",
  book: "book",
  "book-chapter": "chapter",
  "reference-entry": "chapter",
  preprint: "preprint",
  dissertation: "thesis",
  dataset: "dataset",
  report: "report",
};

/**
 * FR-1038: what the work appeared in, and the series. OpenAlex's source is what hosts the work: only a journal or a
 * conference is what it appeared in; a book series is its series; an ebook platform or a repository is neither. A
 * chapter's book, and a conference paper's proceedings, are its parent work.
 */
function appearedIn(w: OpenAlexWork, type: SourceType): { container?: string; collectionTitle?: string } {
  const source = w.primary_location?.source;
  const name = plainText(source?.display_name ?? "");
  const book = type === "chapter" || w.type === "conference-paper" ? plainText((w.parent_works ?? []).find((p) => p.link_type !== "component" && p.link_type !== "data-series" && p.display_name)?.display_name ?? "") : "";
  const container = book || (source?.type === "journal" || source?.type === "conference" ? name : "");
  return { ...(container ? { container } : {}), ...(source?.type === "book series" && name ? { collectionTitle: name } : {}) };
}

/** FR-1038: only as much of the date as is known. Where OpenAlex does not say how much, 1 January is a year only. */
function issuedOf(w: OpenAlexWork): string | undefined {
  const date = normalizeDate(w.publication_date);
  if (!date) return w.publication_year ? String(w.publication_year) : undefined;
  const p = w.publication_date_precision;
  if (p === "year") return date.slice(0, 4);
  if (p === "month") return date.slice(0, 7);
  return p !== "day" && date.endsWith("-01-01") ? date.slice(0, 4) : date;
}

/** `words`: the item's own title or the typed line (see plainText). */
export function mapOpenAlex(w: OpenAlexWork, words?: string): LookupResult | null {
  const title = plainText(w.title ?? w.display_name ?? "", words);
  if (!title) return null;
  const doi = w.doi ? w.doi.replace(/^https?:\/\/(?:dx\.)?doi\.org\//iu, "").toLowerCase() : undefined;
  const issued = issuedOf(w);
  const source = w.primary_location?.source;
  const creators = (w.authorships ?? []).flatMap((a): Creator[] => {
    const name = a.author?.display_name ?? a.raw_author_name ?? "";
    const literal = a.author?.type === "organization" ? plainText(name) : "";
    if (literal) return [{ literal, role: "author" as const }];
    const c = parseName(plainName(name));
    return c ? [c] : [];
  });
  const b = w.biblio;
  const first = b?.first_page?.trim();
  const last = b?.last_page?.trim();
  const page = first && last && last !== first ? `${first}–${last}` : first || undefined;
  // An own property only: a kind such as "constructor" or "__proto__" is "other" (R271 M1).
  const type = typeof w.type === "string" && Object.hasOwn(TYPES, w.type) ? TYPES[w.type]! : "other";
  const { container, collectionTitle } = appearedIn(w, type);
  // Not that of a repository or a platform, which only hosts the work.
  const issn = ["journal", "conference", "book series"].includes(source?.type ?? "") ? (source?.issn_l ?? source?.issn?.[0]) : undefined;
  return {
    title,
    creators,
    ...(issued ? { issued } : {}),
    ...cleanBiblio(biblioOf({ volume: b?.volume, issue: b?.issue, page, collectionTitle })),
    ...(container ? { container } : {}),
    ...(source?.host_organization_name ? { publisher: plainText(source.host_organization_name) } : {}),
    type,
    ...(w.type === "book-review" ? { bookReview: true as const } : {}),
    identifiers: { ...(doi ? { doi } : {}), ...(issn ? { issn } : {}) },
    provider: "openalex",
  };
}

const nowOf = (ctx: LookupContext) => (ctx.clock?.() ?? new Date()).getTime();

/**
 * FR-1039: what a lookup ends with while OpenAlex's free allowance of the day is spent. Nothing is waited for: a caller
 * that leaves out services that ask to wait gets that (kept for "Look up again"; never further ahead than a hold, so
 * that the kept time counts), any other the failed lookup it would have had after its retries.
 */
function allowanceSpent(ctx: LookupContext): Error {
  ctx.debug?.("metadata lookup via openalex: its free daily allowance is used up");
  if (ctx.askedToWait !== "leave-out") return new LookupHttpError("The metadata service answered HTTP 429", 429);
  const now = nowOf(ctx);
  return new LookupLeftOutError("api.openalex.org", Math.min(openAlexSearchPausedUntil(ctx.http) ?? now, now + MAX_HOLD_MS));
}

/** FR-1039: Find and acquire's rule and pause for the imports too: a 429 that shows the day's allowance spent is not retried and pauses every search. */
async function asked<T>(ctx: LookupContext, ask: (rule: Pick<GetOptions, "final429">) => Promise<T>): Promise<T> {
  try {
    return await ask({ final429: (a) => isOpenAlexBudgetSpent(a, nowOf(ctx)) });
  } catch (e) {
    if (!(e instanceof LookupHttpError && e.status === 429 && e.rateLimit?.final)) throw e;
    pauseOpenAlexSearches(ctx, e);
    throw allowanceSpent(ctx);
  }
}

export async function openAlexWork(doi: string, ctx: LookupContext): Promise<LookupResult | null> {
  const w = await asked(ctx, (rule) =>
    ctx.http.getJson<OpenAlexWork>(`https://api.openalex.org/works/doi:${encodeDoi(doi)}`, {
      cacheKey: `openalex:doi:${doi}`,
      ttlDays: 30,
      ...requestRules(ctx),
      ...rule,
    }),
  );
  return w ? mapOpenAlex(w, ctx.ownTitle) : null;
}

/** Asked with the title alone (FR-1040): the service wants every word in the title, abstract or full text, and knows no name there. */
export async function openAlexSearch(title: string, ctx: LookupContext): Promise<LookupResult[]> {
  const q = withoutCommands(clean(title));
  if (!q) return [];
  const url = `https://api.openalex.org/works?${new URLSearchParams({ search: q, "per-page": "5" })}`;
  // FR-1039: an answer kept before these words were asked in small letters may be a wrong "nothing", and the key ignores
  // capitals: a question that holds one of them has a key of its own since.
  const words = /(?<![\p{L}\p{N}])(?:and|or|not)(?![\p{L}\p{N}])/iu.test(q) ? "words:" : "";
  const res = await asked(ctx, (rule) =>
    ctx.http.getJson<{ results?: OpenAlexWork[] }>(url, {
      cacheKey: `openalex:search:${words}${q.toLowerCase()}`,
      ttlDays: 30,
      ...requestRules(ctx),
      ...rule,
      beforeAsking: () => {
        if (openAlexSearchPaused(ctx)) throw allowanceSpent(ctx);
      },
    }),
  );
  return (res?.results ?? []).map((w) => mapOpenAlex(w, title)).filter((r): r is LookupResult => r !== null);
}
