/** OpenAlex: `https://api.openalex.org/works/doi:{doi}` and title search. */
import { biblioOf, type SourceType } from "@ao/core";
import { clean, normalizeDate, parseName } from "../extract/names.js";
import { isOpenAlexBudgetSpent, openAlexSearchPaused, openAlexSearchPausedUntil, pauseOpenAlexSearches, withoutCommands } from "../find/search.js";
import { requestRules, type LookupContext, type LookupResult } from "./context.js";
import { cleanBiblio, encodeDoi } from "./crossref.js";
import { LookupHttpError, LookupLeftOutError, MAX_HOLD_MS, type GetOptions } from "./http.js";

interface OpenAlexWork {
  doi?: string | null;
  title?: string | null;
  display_name?: string | null;
  publication_date?: string | null;
  publication_year?: number | null;
  type?: string | null;
  authorships?: Array<{ author?: { display_name?: string | null } | null; raw_author_name?: string | null }> | null;
  biblio?: { volume?: string | null; issue?: string | null; first_page?: string | null; last_page?: string | null } | null;
  primary_location?: { source?: { display_name?: string | null; host_organization_name?: string | null } | null } | null;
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
  const title = clean(w.title ?? w.display_name ?? "");
  if (!title) return null;
  const doi = w.doi ? w.doi.replace(/^https?:\/\/(?:dx\.)?doi\.org\//iu, "").toLowerCase() : undefined;
  const issued = normalizeDate(w.publication_date) ?? (w.publication_year ? String(w.publication_year) : undefined);
  const source = w.primary_location?.source;
  const creators = (w.authorships ?? []).flatMap((a) => {
    const c = parseName(a.author?.display_name ?? a.raw_author_name ?? "");
    return c ? [c] : [];
  });
  const b = w.biblio;
  const first = b?.first_page?.trim();
  const last = b?.last_page?.trim();
  const page = first && last && last !== first ? `${first}–${last}` : first || undefined;
  return {
    title,
    creators,
    ...(issued ? { issued } : {}),
    ...cleanBiblio(biblioOf({ volume: b?.volume, issue: b?.issue, page })),
    ...(source?.display_name ? { container: clean(source.display_name) } : {}),
    ...(source?.host_organization_name ? { publisher: clean(source.host_organization_name) } : {}),
    // An own property only: a kind such as "constructor" or "__proto__" is "other" (R271 M1).
    type: typeof w.type === "string" && Object.hasOwn(TYPES, w.type) ? TYPES[w.type]! : "other",
    identifiers: doi ? { doi } : {},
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
  return w ? mapOpenAlex(w) : null;
}

export async function openAlexSearch(title: string, creator: string | undefined, ctx: LookupContext): Promise<LookupResult[]> {
  const q = withoutCommands(clean([title, creator].filter(Boolean).join(" ")));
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
  return (res?.results ?? []).map(mapOpenAlex).filter((r): r is LookupResult => r !== null);
}
