/**
 * Searching by what was typed, and deciding when the app is sure (Find and acquire, F2).
 *
 * `searchWorks` asks Crossref (`query.bibliographic`) and OpenAlex (`search=`) for works by the
 * typed words, through the governed lookup client: each provider only when the project's rules
 * allow it (`providerAllowed`; a refusal is a debug note), and nothing but the typed words is
 * sent (the client's User-Agent; no e-mail, project or library identifier). Answers are untrusted:
 * at most 5 items read per service, every string cut and cleaned (title ≤ 1,000 characters, a
 * name ≤ 200, at most 100 creators), a DOI kept only when it is one, and a broken answer gives a
 * note, never an exception. Candidates are merged by DOI (case folded) or by normalised title,
 * first family name and year, at most 10 are kept, the likeliest first.
 *
 * `decideMatch` is the plan's rule "Sure enough to complete without asking" (Global Constraints),
 * six conditions and the score 0.6·titleCover + 0.3·creator + 0.1·year. Where the plan left a
 * reading open, the stricter one is taken (see `isSure`): never sure when it should ask.
 *
 * OpenAlex's daily allowance: a 429 that positively shows the budget spent (isOpenAlexBudgetSpent)
 * is not retried; OpenAlex searches through that same HttpClient pause for as long as the answer
 * says (X-RateLimit-Reset, Retry-After), with the note "openalex-budget". The pause is kept
 * in `budgetPause`, a WeakMap keyed by the HttpClient, so it lasts as long as the client does and
 * no longer — and, within a client, per OpenAlex key in use (F12, A2, R290 h): told apart by the client's
 * `keyTag` (a digest held in memory only, never the key), so that a key added or changed lifts a pause that belonged
 * to "no key" (or to another key). An ordinary 429 is retried by the client as before and pauses nothing.
 *
 * F12 (R290 c): Elicit is one more source (`sources` may hold "elicit", asked with `opts.elicitKey` only): its
 * candidates join the others through the same merge, and `decideMatch` is unchanged (a candidate only Elicit gave is
 * never sure). Elicit's failure, refusal or pause never fails or delays the search beyond its own time limit: the
 * others' answers stand, with the note "elicit-failed" (which the runner does not count against a complete answer
 * while another source answered).
 */
import { createHash } from "node:crypto";
import { normalizeTitle, sameLetters, titleSimilarity, type Creator } from "@ao/core";
import { isSensitive, providerAllowed, stopOf, type LookupContext, type LookupResult } from "../lookup/context.js";
import { mapCrossref } from "../lookup/crossref.js";
import { LookupHttpError, retryAfterMs, type GetOptions, type HttpClient, type RateLimitAnswer } from "../lookup/http.js";
import { mapOpenAlex } from "../lookup/openalex.js";
import { ISSN_MAX, WORK_DETAIL_MAX, detailsOf, type WorkCandidate } from "./candidates.js";
import { elicitAsk } from "./elicit.js";
import { FIND_DOI_MAX } from "./types.js";
import { cleanText, parseReference, segmentTokens, segmentsOf, tokensOf, type Reference, type Segment } from "./reference.js";

export type { WorkCandidate } from "./candidates.js";

export type SearchNote = "openalex-budget" | "crossref-failed" | "openalex-failed" | "elicit-failed";
export type SearchSource = "crossref" | "openalex" | "elicit";
export type MatchDecision = { kind: "sure"; id: string } | { kind: "choose"; ids: string[] } | { kind: "none" };
export type CandidateScore = { score: number; titleCover: number; creator: boolean; year: boolean };

export const FIND_MAX_CANDIDATES = 10;
export const FIND_TITLE_MAX = 1000;
export const FIND_NAME_MAX = 200;
export const FIND_CREATORS_MAX = 100;
/** Items read from one service's answer: as many as were asked for. */
const PER_SERVICE = 5;
/** Any string from a service is cut to this many UTF-16 units before any other work on it. */
const RAW_MAX = 4000;
const CONTAINER_MAX = 1000;
const ISBN_MAX = 20;
const DOI_MAX = FIND_DOI_MAX;
const DOI_RE = /^10\.\d{4,9}\/\S+$/u;
const SEARCH_TTL_DAYS = 7;

/** Typed words that need no explaining (rule 3). */
export const STOP_WORDS: ReadonlySet<string> = new Set(["and", "et", "al", "by", "the", "of", "in"]);
/** Parts of a family name that do not identify it on their own ("de" Beauvoir, "van" Gennep). */
const PARTICLES: ReadonlySet<string> = new Set(["de", "da", "di", "du", "del", "della", "der", "den", "des", "van", "von", "la", "le", "y", "bin", "ibn", "al", "el", "ten", "ter"]);

/**
 * What Crossref is asked for, by its own names (FR-1038): only names on its published list, which
 * tests/crossref-double.ts holds. One other name gets the whole search refused (HTTP 400).
 */
const CROSSREF_SELECT =
  "DOI,title,subtitle,author,editor,issued,published-print,approved,type,container-title,volume,issue,page,article-number,ISSN,publisher,publisher-location,ISBN";

/** Percent-encodes every character outside the URL-unreserved set (so the URL parser changes nothing). */
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/gu, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** The one address Crossref is asked, for the typed text. */
export const crossrefSearchUrl = (text: string) => `https://api.crossref.org/works?query.bibliographic=${enc(text)}&rows=5&select=${CROSSREF_SELECT}`;
/**
 * FR-1039: OpenAlex reads AND, OR and NOT in capitals as commands ("NOT VOTE" leaves out every work with "vote"), so a
 * title printed in capitals is asked with these three words in small letters.
 */
export const withoutCommands = (text: string): string => text.replace(/(?<![\p{L}\p{N}])(?:AND|OR|NOT)(?![\p{L}\p{N}])/gu, (w) => w.toLowerCase());
/** The one address OpenAlex is asked, for the typed text. */
export const openAlexSearchUrl = (text: string) => `https://api.openalex.org/works?search=${enc(withoutCommands(text))}&per-page=5`;

// ---------------------------------------------------------------------------------------------
// OpenAlex's daily allowance

const OPENALEX_HOST = "api.openalex.org";

/**
 * Per lookup client, per OpenAlex key in use (its digest, "" for no key; never the key): until when (ms since the
 * epoch) OpenAlex searches are paused.
 */
const budgetPause = new WeakMap<HttpClient, Map<string, number>>();

/** The pause of the key in use now, if any. */
function pauseOf(http: HttpClient): number | undefined {
  return budgetPause.get(http)?.get(http.keyTag(OPENALEX_HOST));
}
function setPause(http: HttpClient, until: number): void {
  const m = budgetPause.get(http) ?? new Map<string, number>();
  m.set(http.keyTag(OPENALEX_HOST), until);
  budgetPause.set(http, m);
}
function liftPause(http: HttpClient): void {
  budgetPause.get(http)?.delete(http.keyTag(OPENALEX_HOST));
}

/** Until when OpenAlex searches through this client, with the key in use now, are paused (ms since the epoch), or undefined. */
export function openAlexSearchPausedUntil(http: HttpClient): number | undefined {
  return pauseOf(http);
}

/** A wait this long (or shorter) is a limit of the moment, not of the day. */
const SHORT_WAIT_MS = 60_000;

/** X-RateLimit-Reset as a time (ms since the epoch): whole seconds from now; epoch seconds from 1e9; epoch ms from 1e12. */
const resetTime = (reset: number, now: number): number => (reset >= 1e12 ? reset : reset >= 1e9 ? reset * 1000 : now + reset * 1000);

/** Why OpenAlex refused, as its answer's body names it (`reason`), or undefined when it names none. */
const reasonOf = (body: string): string | undefined => /"reason"\s*:\s*"([^"\\]*)"/u.exec(body)?.[1];

/**
 * A 429 that positively shows the day's free allowance spent, so that asking again cannot help before it comes back
 * (FR-1039). OpenAlex names the limit that was met in the body's `reason`, and only "daily_budget" is the day's: the
 * others ("requests_per_second", a new account's "first_dollar", "broad_boolean_query" …) ask for a short wait, though
 * their sentences name the budget too and they carry the day's X-RateLimit-Reset. Without a `reason` it is the day's
 * only when X-RateLimit-Remaining is exactly 0 together with a wait of more than a minute (Retry-After; when that names
 * no wait, X-RateLimit-Reset). Every other 429 is ordinary: the client waits as told and asks again, and nothing
 * is paused.
 */
export function isOpenAlexBudgetSpent(a: RateLimitAnswer, now: number = Date.now()): boolean {
  const reason = reasonOf(a.body);
  if (reason !== undefined) return reason === "daily_budget";
  if (a.remaining !== 0) return false;
  const wait = retryAfterMs(a.retryAfter, now) || (a.reset === undefined ? 0 : resetTime(a.reset, now) - now);
  return wait > SHORT_WAIT_MS;
}

/**
 * No day of OpenAlex's is longer than this: 24 hours, and once up to 36 (in December 2026, when it spread its budgets'
 * resets over the day). A time further ahead is a broken answer, not a wait.
 */
const LONGEST_WAIT_MS = 48 * 3_600_000;

/**
 * When the allowance comes back (FR-1039; before, R231 b ended every pause at 00:00 UTC): the time the refusal itself
 * names, by X-RateLimit-Reset or by Retry-After, and the LATER of the two, so that OpenAlex is never asked sooner than
 * it told. Each of its budgets comes back at a minute of the day of its own, so this may well be past 00:00 UTC. A time
 * in the past, unreadable, missing or beyond LONGEST_WAIT_MS is not one; with none left it is the next 00:00 UTC.
 */
function budgetResetAt(e: Pick<LookupHttpError, "rateLimit" | "retryAfter">, now: number): number {
  const wait = retryAfterMs(e.retryAfter, now);
  const reset = e.rateLimit?.reset;
  const told = [reset === undefined ? 0 : resetTime(reset, now), wait === undefined ? 0 : now + wait].filter((t) => t > now && t <= now + LONGEST_WAIT_MS);
  if (told.length) return Math.max(...told);
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

const nowOf = (ctx: LookupContext) => (ctx.clock?.() ?? new Date()).getTime();

/**
 * Task F8: the people search and a person's works count against the same daily allowance (a search, a filtered list):
 * a 429 that showed it spent there pauses every OpenAlex search through this client, exactly as a works search's does.
 */
export function pauseOpenAlexSearches(ctx: LookupContext, e: LookupHttpError): void {
  setPause(ctx.http, budgetResetAt(e, nowOf(ctx)));
}

/** Task F8: whether OpenAlex searches through this context's client are paused now (a pause that has ended is lifted). */
export function openAlexSearchPaused(ctx: LookupContext): boolean {
  const until = pauseOf(ctx.http);
  if (until === undefined) return false;
  if (nowOf(ctx) < until) return true;
  liftPause(ctx.http);
  return false;
}

// ---------------------------------------------------------------------------------------------
// Bounding what a service returned

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** At most `max` UTF-16 units, never splitting a surrogate pair. */
function cut(s: string, max: number): string {
  if (s.length <= max) return s;
  let end = max;
  const c = s.charCodeAt(end - 1);
  if (c >= 0xd800 && c <= 0xdbff) end--;
  return s.slice(0, end).trimEnd();
}

/** F12: a string from a service, cut and cleaned as every search answer's are; undefined when nothing is left. */
export function boundedText(v: unknown, max = RAW_MAX): string | undefined {
  return str(v, max);
}

/** A string from a service, cut and cleaned; undefined when it is not a string or nothing is left. */
function str(v: unknown, max = RAW_MAX): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = cleanText(cut(v, max));
  return t || undefined;
}

/** A short code (type, date, DOI) kept only when it is a string of at most `max` units. */
const short = (v: unknown, max: number): string | undefined => (typeof v === "string" && v.length <= max ? v : undefined);

const firstStr = (v: unknown): string | undefined => (Array.isArray(v) ? str(v.slice(0, 5).find((x) => typeof x === "string")) : undefined);

function defined<T extends object>(o: T): T {
  for (const k of Object.keys(o) as Array<keyof T>) if (o[k] === undefined) delete o[k];
  return o;
}

type CrossrefWorkIn = Parameters<typeof mapCrossref>[0];
type OpenAlexWorkIn = Parameters<typeof mapOpenAlex>[0];

function crossrefPerson(p: unknown) {
  if (!isRecord(p)) return null;
  return defined({ given: str(p.given), family: str(p.family), name: str(p.name) });
}

/** One Crossref item reduced to the selected fields, each bounded; null when it is not an object. */
function crossrefItem(v: unknown): CrossrefWorkIn | null {
  if (!isRecord(v)) return null;
  const people = (a: unknown) =>
    Array.isArray(a) ? a.slice(0, FIND_CREATORS_MAX).map(crossrefPerson).filter((p): p is NonNullable<typeof p> => p !== null) : undefined;
  const title = firstStr(v.title);
  const subtitle = firstStr(v.subtitle);
  const containers = Array.isArray(v["container-title"]) ? v["container-title"].slice(0, 5).flatMap((x) => str(x) ?? []) : [];
  const date = (d: unknown) =>
    isRecord(d) && Array.isArray(d["date-parts"]) && Array.isArray(d["date-parts"][0])
      ? { "date-parts": [(d["date-parts"][0] as unknown[]).slice(0, 3).map((n) => (typeof n === "number" ? n : null))] }
      : undefined;
  const isbn = Array.isArray(v.ISBN) ? v.ISBN.slice(0, ISBN_MAX).filter((s): s is string => typeof s === "string" && s.length <= 40) : undefined;
  const issn = Array.isArray(v.ISSN) ? v.ISSN.slice(0, 5).filter((s): s is string => typeof s === "string" && s.length <= ISSN_MAX) : undefined;
  return defined({
    DOI: short(v.DOI, DOI_MAX),
    type: short(v.type, 60),
    title: title ? [title] : undefined,
    subtitle: subtitle ? [subtitle] : undefined,
    author: people(v.author),
    editor: people(v.editor),
    issued: date(v.issued),
    "published-print": date(v["published-print"]),
    approved: date(v.approved),
    "container-title": containers.length ? containers : undefined,
    publisher: str(v.publisher),
    "publisher-location": str(v["publisher-location"]),
    volume: short(v.volume, WORK_DETAIL_MAX.volume),
    issue: short(v.issue, WORK_DETAIL_MAX.issue),
    page: short(v.page, WORK_DETAIL_MAX.page),
    "article-number": short(v["article-number"], WORK_DETAIL_MAX.page),
    ISBN: isbn,
    ISSN: issn,
  });
}

/** One OpenAlex result reduced to the fields mapOpenAlex reads, each bounded. */
function openAlexItem(v: unknown): OpenAlexWorkIn | null {
  if (!isRecord(v)) return null;
  const authorships = Array.isArray(v.authorships)
    ? v.authorships.slice(0, FIND_CREATORS_MAX).flatMap((a) =>
        isRecord(a) ? [{ author: isRecord(a.author) ? { display_name: str(a.author.display_name, 1000) ?? null, type: short(a.author.type, 60) ?? null } : null, raw_author_name: str(a.raw_author_name, 1000) ?? null }] : [],
      )
    : undefined;
  const source = isRecord(v.primary_location) && isRecord(v.primary_location.source) ? v.primary_location.source : undefined;
  const b = isRecord(v.biblio) ? v.biblio : undefined;
  const parents = Array.isArray(v.parent_works) ? v.parent_works.slice(0, 10).filter(isRecord) : undefined;
  return defined({
    doi: short(v.doi, DOI_MAX),
    title: str(v.title),
    display_name: str(v.display_name),
    publication_date: short(v.publication_date, 50),
    publication_date_precision: short(v.publication_date_precision, 20),
    publication_year: typeof v.publication_year === "number" && Number.isInteger(v.publication_year) ? v.publication_year : undefined,
    type: short(v.type, 60),
    authorships,
    biblio: b
      ? {
          volume: short(b.volume, WORK_DETAIL_MAX.volume) ?? null,
          issue: short(b.issue, WORK_DETAIL_MAX.issue) ?? null,
          first_page: short(b.first_page, WORK_DETAIL_MAX.page) ?? null,
          last_page: short(b.last_page, WORK_DETAIL_MAX.page) ?? null,
        }
      : undefined,
    parent_works: parents?.map((p) => ({ display_name: str(p.display_name) ?? null, link_type: short(p.link_type, 60) ?? null })),
    primary_location: source
      ? { source: { display_name: str(source.display_name) ?? null, type: short(source.type, 60) ?? null, host_organization_name: str(source.host_organization_name) ?? null, issn_l: short(source.issn_l, ISSN_MAX) ?? null } }
      : undefined,
  });
}

/** A DOI in canonical form (lower case, no resolver prefix), or undefined when it is not a DOI. */
export function canonDoi(raw: string | undefined): string | undefined {
  if (!raw || raw.length > DOI_MAX) return undefined;
  const d = raw.trim().replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/iu, "").toLowerCase();
  return DOI_RE.test(d) ? d : undefined;
}

function boundCreator(c: Creator): Creator | null {
  const name = (v: string | undefined) => (v ? cut(cleanText(v), FIND_NAME_MAX) || undefined : undefined);
  const out = defined({ family: name(c.family), given: name(c.given), literal: name(c.literal), role: c.role });
  return out.family || out.given || out.literal ? out : null;
}

/** F12: a mapped answer of any search service (Elicit's) as a candidate, bounded exactly as Crossref's and OpenAlex's are. */
export function boundCandidate(r: LookupResult, provider: SearchSource): WorkCandidate | null {
  return toCandidate(r, provider);
}

/** A mapped answer as a candidate (id given later), bounded; null without a title. */
function toCandidate(r: LookupResult, provider: SearchSource): WorkCandidate | null {
  const title = cut(cleanText(r.title), FIND_TITLE_MAX);
  if (!title) return null;
  const doi = canonDoi(r.identifiers.doi);
  const isbn = (r.identifiers.isbn ?? []).slice(0, ISBN_MAX);
  const container = r.container ? cut(cleanText(r.container), CONTAINER_MAX) : "";
  const publisher = r.publisher ? cut(cleanText(r.publisher), FIND_NAME_MAX) : "";
  const issn = r.identifiers.issn;
  return withoutArticlePlace({
    id: "",
    title,
    creators: r.creators.slice(0, FIND_CREATORS_MAX).map(boundCreator).filter((c): c is Creator => c !== null),
    ...(r.issued ? { issued: r.issued } : {}),
    type: r.type,
    ...(r.bookReview ? { bookReview: true as const } : {}),
    ...(container ? { container } : {}),
    ...(publisher ? { publisher } : {}),
    ...detailsOf(r),
    identifiers: { ...(doi ? { doi } : {}), ...(isbn.length ? { isbn } : {}), ...(issn && issn.length <= ISSN_MAX ? { issn } : {}) },
    providers: [provider],
  });
}

/** FR-1038: an article is kept without its publisher's place: a style prints that behind the journal's name. */
function withoutArticlePlace(c: WorkCandidate): WorkCandidate {
  if (c.type !== "article-journal") return c;
  const { publisherPlace: _p, ...rest } = c;
  return rest;
}

// ---------------------------------------------------------------------------------------------
// Asking the services

/** `answered`: the service was asked and gave an answer of the expected shape (with works in it or none). */
type Asked = { found: WorkCandidate[]; note?: SearchNote; answered?: true };

function failed(ctx: LookupContext, provider: SearchSource, e: unknown): Asked {
  // The note names the provider and an HTTP status only: never the address or the typed words.
  const status = e instanceof LookupHttpError && e.status ? ` (HTTP ${e.status})` : "";
  ctx.debug?.(`work search via ${provider} failed${status}`);
  return { found: [], note: provider === "crossref" ? "crossref-failed" : "openalex-failed" };
}

function badShape(ctx: LookupContext, provider: SearchSource): Asked {
  ctx.debug?.(`work search via ${provider}: the answer was not of the expected shape; no candidates from it`);
  return { found: [], note: provider === "crossref" ? "crossref-failed" : "openalex-failed" };
}

/** An answer that is not JSON, or JSON of another shape: never cached, never an error to the caller. */
export class BadAnswer extends Error {}

/**
 * The list of items in a service's answer, or null when it does not exist (404). The shape is
 * checked inside the client's `validate`, before anything is cached: an answer of the wrong shape
 * throws BadAnswer and is not kept (M6), so the next search asks again.
 */
export async function fetchItems(ctx: LookupContext, url: string, opts: GetOptions, pick: (json: unknown) => unknown[] | null): Promise<unknown[] | null> {
  const got: { items: unknown[] | null } = { items: null };
  const check = (body: string) => {
    let json: unknown;
    try {
      json = JSON.parse(body);
    } catch {
      throw new BadAnswer();
    }
    got.items = pick(json);
    if (!got.items) throw new BadAnswer();
  };
  // FR-765: the context's stop (a Find run's) goes with every request.
  const body = await ctx.http.getText(url, { ...opts, ...stopOf(ctx), validate: check });
  if (body === null) return null;
  if (!got.items) check(body); // served from the memory cache: validated when it was stored
  return got.items;
}

const crossrefItems = (json: unknown) => (isRecord(json) && isRecord(json.message) && Array.isArray(json.message.items) ? json.message.items : null);
const openAlexResults = (json: unknown) => (isRecord(json) && Array.isArray(json.results) ? json.results : null);

/** The key's "works-2" (FR-1038): an answer kept from before volume, pages and ISSN were asked for is not used again. */
async function askCrossref(ref: Reference, ctx: LookupContext): Promise<Asked> {
  if (!providerAllowed(ctx, "crossref")) return { found: [] };
  let items: unknown[] | null;
  try {
    items = await fetchItems(ctx, crossrefSearchUrl(ref.text), { cacheKey: `find:crossref:works-2:${ref.text}`, ttlDays: SEARCH_TTL_DAYS, sensitive: isSensitive(ctx) }, crossrefItems);
  } catch (e) {
    return e instanceof BadAnswer ? badShape(ctx, "crossref") : failed(ctx, "crossref", e);
  }
  if (items === null) return { found: [] };
  const found: WorkCandidate[] = [];
  for (const item of items.slice(0, PER_SERVICE)) {
    const w = crossrefItem(item);
    const r = w ? mapCrossref(w, "", ref.text) : null;
    const c = r ? toCandidate(r, "crossref") : null;
    if (c) found.push(c);
  }
  return { found };
}

async function askOpenAlex(words: string, typed: string, ctx: LookupContext): Promise<Asked> {
  if (!providerAllowed(ctx, "openalex")) return { found: [] };
  const until = pauseOf(ctx.http);
  if (until !== undefined) {
    if (nowOf(ctx) < until) {
      ctx.debug?.("work search via openalex skipped: its free daily allowance is used up");
      return { found: [], note: "openalex-budget" };
    }
    liftPause(ctx.http);
  }
  let results: unknown[] | null;
  try {
    results = await fetchItems(
      ctx,
      openAlexSearchUrl(words),
      { cacheKey: `find:openalex:works:${withoutCommands(words)}`, ttlDays: SEARCH_TTL_DAYS, sensitive: isSensitive(ctx), final429: (a) => isOpenAlexBudgetSpent(a, nowOf(ctx)) },
      openAlexResults,
    );
  } catch (e) {
    if (e instanceof BadAnswer) return badShape(ctx, "openalex");
    // Only a 429 that our own isOpenAlexBudgetSpent judged final pauses OpenAlex.
    if (e instanceof LookupHttpError && e.status === 429 && e.rateLimit?.final) {
      pauseOpenAlexSearches(ctx, e);
      ctx.debug?.("work search via openalex paused: its free daily allowance is used up");
      return { found: [], note: "openalex-budget" };
    }
    return failed(ctx, "openalex", e);
  }
  if (results === null) return { found: [], answered: true };
  const found: WorkCandidate[] = [];
  for (const item of results.slice(0, PER_SERVICE)) {
    const w = openAlexItem(item);
    const r = w ? mapOpenAlex(w, typed) : null;
    const c = r ? toCandidate(r, "openalex") : null;
    if (c) found.push(c);
  }
  return { found, answered: true };
}

const YEAR_WORD = /\b(?:1\d{3}|20\d{2})[a-z]?\b/gu;
/** The end of a sentence: not the full stop of an abbreviation, nor of an initial or "U.S." (the letters of roman numbers end one). */
const SENTENCE_END = /(?<!(?:^|[\s(])(?:Dr|Mrs?|Ms|St|Prof|Jr|Sr|vs|Vols?|Pt|No(?=\.\s\d))|(?:^|[\s.(])[A-HJ-UWYZ])[.?!]\s+/u;
/** The end of a sentence after a single capital that a word stands before: "Plan B. Tidewater House". */
const LETTER_END = /(?<=\p{L}{2}\s[A-HJ-UWYZ])\.\s+/u;
const WORD = String.raw`[\p{L}\p{M}'’-]+`;
const NAME = String.raw`\p{Lu}[\p{L}\p{M}'’-]*`;
// A single letter with a full stop is an initial, never a name ("Hobsbawm, E. J.").
const GIVEN = String.raw`(?:(?!\p{Lu}\.)${NAME}(?: (?!\p{Lu}\.)${NAME})?(?: \p{Lu}\.)*|\p{Lu}\.(?:[ -]?\p{Lu}\.)*)`;
const PERSON = String.raw`(?:(?:\p{Lu}\.|${NAME}) ){0,3}${NAME}`;
/** The authors at the start of a bibliography's entry, and what follows: "Willis, Paul, and Ann Lee. Learning to Labour. Saxon House, 1977". */
const ENTRY = new RegExp(String.raw`^(?:${WORD} ){0,3}${WORD}, (${GIVEN})(?:(?:, ${PERSON}){0,5},? (?:and|&) ${PERSON})?(?:\.|(?<=\.))\s+(.+)$`, "u");
/** A family name and a given name with an initial, with or without a year, and nothing else: "Scott, James C. (1998)". */
const NAME_ONLY = new RegExp(String.raw`^(?:${WORD} ){0,3}${WORD}, (?:${NAME} ){0,2}\p{Lu}\.(?:[ -]?\p{Lu}\.)*,?(?: \(?\d{4}[a-z]?\)?\.?)?$`, "u");
/** "Willis, Paul." or "Willis, P." with nothing after it. */
const AUTHOR_ONLY = new RegExp(String.raw`^(?:${WORD} ){0,3}${WORD}, (?:${NAME}(?: \p{Lu}\.)*|\p{Lu}\.(?:[ -]?\p{Lu}\.)*)\.?$`, "u");
/** What may stand before or after a person's name without being a part of it. */
const beside = () => `(?:${[...ROLE_WORDS, "jr", "sr", "i{2,3}", "iv"].join("|")})`;
/**
 * "King, Martin Luther" (or all in small letters), "Van Dyke, Dick Wayne", "Garcia Marquez, Gabriel Jose (ed.)": a family
 * name (with its particles) and two or three words that can be given names as well as a title ("Goffman, Frame Analysis").
 * No digit, so a year or a number says it is a work.
 */
function maybePerson(text: string): boolean {
  const line = cleanText(text)
    .replace(new RegExp(String.raw`(?:[\s,;(]+${beside()}\b[.)]*)*[\s\p{P}]*$`, "iu"), "")
    .replace(new RegExp(String.raw`(?<=[,;，])\s*(?:${beside()}\b\.?\s+)+`, "iu"), " ");
  const [family = "", given = "", ...more] = line.split(/[,;，]/u).map((x) => x.trim().split(/\s+/u));
  if (!given || more.length || given.length < 2 || given.length > 3) return false;
  const names = [...family].filter((w) => !PARTICLES.has(w.toLowerCase()));
  if (names.length < 1 || names.length > 3) return false;
  const all = [...names, ...given];
  return all.every((w) => new RegExp(`^${NAME}$`, "u").test(w)) || (!/\p{Lu}/u.test(line) && all.every((w) => new RegExp(`^${WORD}$`, "u").test(w) && !STOP_WORDS.has(w)));
}
/** ", 1977" at the end of a title: the year of the reference. */
const YEAR_AT_END = /,\s*\(?(?:1\d{3}|20\d{2})[a-z]?\)?[\s.]*$/u;
/** "(New York: Routledge, 1990)" at the end, or "New York: Routledge, 1990" after a full stop. */
const PLACE_AND_PUBLISHER = /\s\([^()]*\b(?:1\d{3}|20\d{2})\)[\s.]*$|(?<=[.?!])\s+(?:\p{Lu}[^\s:.?!]*,? ){0,3}\p{Lu}[^\s:.?!]*: [^:.?!]*,\s*(?:1\d{3}|20\d{2})[\s.]*$/u;
/** The line as far as a title that ends in a year of its own ("… since 1945.", "… 1875-1914."), where the reference's year ends the line. */
const TITLE_WITH_YEAR = /^(?=.*\p{Lu})(.*?(?:(?<![\p{L}\p{M}'’-])(?!(?:al|others|\p{Ll}+(?<=, \d{1,2} \p{Ll}+))\s)\p{Ll}[\p{L}\p{M}'’-]*\s|\d{4}\s?[–—-]\s?)(?:1\d{3}|20\d{2}))\.\s.*\b(?:1\d{3}|20\d{2})[\s.]*$/u;
/**
 * FR-1040: the words of a typed line that can be its title, or undefined when the line gives none but itself: the quoted
 * phrase; else the sentence after the authors of a bibliography's entry, or after the year of a full reference ("Willis, P.
 * (1977). Learning to Labour. Saxon House"); else the longest part between commas, full stops, brackets, dashes, without
 * the year, the place and publisher, and a "by Paul Willis" at the end (of two as long, the later: a name usually comes
 * first). One word is a title only in quotes or where a full reference has its title: "Weber, Max" is a person. OpenAlex
 * knows no name, publisher or year in a work's words and wants every word there; a part of a title is enough for it.
 */
export function titleWordsOf(ref: Reference): string | undefined {
  const words = (s: string) => tokensOf(s).filter((t) => !STOP_WORDS.has(t)).length;
  const trim = (s: string) => cleanText(s).replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, "");
  const sentences = (s: string) => {
    const [first = "", ...others] = s.split(SENTENCE_END);
    // A single capital may end the title, when only words with capitals follow it in that sentence (a publisher).
    const [title = "", ...rest] = first.split(LETTER_END);
    const publisher = rest.length > 0 && !rest.join(" ").split(/\s+/u).some((w) => /^\p{Ll}/u.test(w) && !STOP_WORDS.has(w));
    return [...(publisher ? [title, ...rest] : [first]), ...others].map((x) => x.trim());
  };
  const comma = /[,;，、；。()[\]]|[.?!](?:\s+|$)|\s[–—-]\s/u;
  const entryTitle = (): string | undefined => {
    const [, given = "", rest = ""] = ENTRY.exec(ref.text) ?? [];
    const dated = /^\(?(?:1\d{3}|20\d{2})[a-z]?(?:\)[.,:]?|\.)\s+(.+)$/u.exec(rest)?.[1];
    const [first = "", second] = sentences(dated ?? rest);
    if (second === undefined) return undefined;
    const title = trim(first.replace(/\s*\((?:1\d{3}|20\d{2})[a-z]?\)/gu, "").replace(YEAR_AT_END, ""));
    // "Getty, J. Paul. …": one word after an initial can be a name still.
    return !dated && /(?:^|\P{L})\p{Lu}\.?$/u.test(given) && words(title) < 2 ? undefined : title;
  };
  let found = ref.quoted ?? entryTitle();
  if (!found && !NAME_ONLY.test(ref.text)) {
    const upToTitle = TITLE_WITH_YEAR.exec(ref.text)?.[1];
    const after = upToTitle ? undefined : /\b(?:1\d{3}|20\d{2})[a-z]?(?:\)[.,:]?|\.)\s+(.+)$/u.exec(ref.text)?.[1];
    const all = after ? sentences(after) : [];
    if (all.length > 1) found = all.map(trim).find((x) => words(x) > 0);
    else {
      const whole = after && words(after) ? after : (upToTitle ?? ref.text);
      const bare = whole.replace(PLACE_AND_PUBLISHER, "");
      // "Willis, Paul. Learning: A Study, 1977" has its title there, not a place.
      const line = (AUTHOR_ONLY.test(bare) ? whole : bare).replace(/(?<=\S)\sby\s+\p{Lu}.*$/u, "");
      const parts = line.split(comma).map((x) => trim(x.replace(YEAR_WORD, " ")));
      const most = Math.max(...parts.map(words));
      if (most > 1 || (most === 1 && after)) found = parts[parts.map(words).lastIndexOf(most)];
    }
  }
  return found && words(found) > 0 && tokensOf(found).join(" ") !== tokensOf(ref.text).join(" ") ? found : undefined;
}

/**
 * F12: Elicit, under its own time limit; any outcome but an answer is the note "elicit-failed" (no candidates), never
 * an exception and never a wait beyond that limit. Its refusal by the rules is no note (as for the other sources).
 */
async function askElicit(ref: Reference, key: string, ctx: LookupContext, timeoutMs?: number): Promise<Asked> {
  const out = await elicitAsk(ref.text, key, ctx, timeoutMs !== undefined ? { timeoutMs } : {});
  if (out.kind === "answered") return { found: out.candidates };
  if (out.kind === "not-allowed") return { found: [] };
  return { found: [], note: "elicit-failed" };
}

/**
 * Task F8: one OpenAlex work object (a single work asked by its id) as a candidate, checked and bounded exactly as an
 * item of a works search is (title ≤ 1,000 characters, a name ≤ 200, at most 100 creators, a DOI only when it is one).
 * Its `id` is left empty for the caller; null when it is not a work with a title.
 */
export function openAlexCandidate(item: unknown): WorkCandidate | null {
  const w = openAlexItem(item);
  const r = w ? mapOpenAlex(w) : null;
  return r ? toCandidate(r, "openalex") : null;
}

// ---------------------------------------------------------------------------------------------
// Merging

const firstFamily = (c: WorkCandidate) => {
  const p = c.creators[0];
  return p ? normalizeTitle(p.family ?? p.literal ?? "") : "";
};
const yearOf = (issued: string | undefined): number | undefined => {
  const m = issued ? /^(\d{4})/u.exec(issued) : null;
  return m ? Number(m[1]) : undefined;
};
const mergeKey = (c: WorkCandidate) => `${normalizeTitle(c.title)}|${firstFamily(c)}|${yearOf(c.issued) ?? ""}`;

function disjoint(a: readonly string[], b: readonly string[]): boolean {
  return !a.some((x) => b.includes(x));
}

/**
 * One work: the same DOI; or, with no conflicting identifier, the same normalised title, first
 * family name and year (both needed: two records with no author are never merged by title alone).
 */
function sameWork(a: WorkCandidate, b: WorkCandidate): boolean {
  const da = a.identifiers.doi;
  const db = b.identifiers.doi;
  if (da && db) return da === db;
  const ia = a.identifiers.isbn ?? [];
  const ib = b.identifiers.isbn ?? [];
  if (ia.length && ib.length && disjoint(ia, ib)) return false;
  return sameLetters(a.title, b.title) && firstFamily(a) !== "" && firstFamily(a) === firstFamily(b) && yearOf(a.issued) === yearOf(b.issued);
}

/**
 * FR-1038: the merged candidate `m` of `a` and `b` with its book and series put right. Where Crossref gives as the book
 * what OpenAlex calls the book series (one real answer names the two the other way round), OpenAlex's word counts; the
 * series is never kept as the book too, and what Crossref says a whole book stands in is its series.
 */
function bookAndSeries(m: WorkCandidate, a: WorkCandidate, b: WorkCandidate): WorkCandidate {
  const only = (c: WorkCandidate, p: SearchSource) => c.providers.length === 1 && c.providers[0] === p;
  const [cr, oa] = only(a, "crossref") ? [a, b] : [b, a];
  if (!only(cr, "crossref") || !only(oa, "openalex") || !cr.container) return m;
  const isSeries = !!oa.collectionTitle && sameLetters(cr.container, oa.collectionTitle);
  // Not where Crossref's own kind says what it stands in: an article's journal or a chapter's book is no series of OpenAlex's "book".
  if (!isSeries && (m.type !== "book" || cr.type === "article-journal" || cr.type === "chapter")) return m;
  const { container: _c, collectionTitle: known, ...rest } = m;
  const book = m.type === "book" ? undefined : (cr.collectionTitle ?? oa.container);
  // An article's journal stays what it appeared in, whatever OpenAlex calls it.
  if (!book && m.type === "article-journal") return { ...rest, container: cr.container };
  return { ...rest, ...(book ? { container: book } : {}), collectionTitle: isSeries ? cr.container : (known ?? cr.container) };
}

/** `a` with what only `b` knows: the first service's values win. */
function merge(a: WorkCandidate, b: WorkCandidate): WorkCandidate {
  const isbn = [...new Set([...(a.identifiers.isbn ?? []), ...(b.identifiers.isbn ?? [])])].slice(0, ISBN_MAX);
  const doi = a.identifiers.doi ?? b.identifiers.doi;
  const issued = a.issued ?? b.issued;
  const container = a.container ?? b.container;
  const publisher = a.publisher ?? b.publisher;
  const issn = a.identifiers.issn ?? b.identifiers.issn;
  const merged: WorkCandidate = {
    ...a,
    creators: a.creators.length ? a.creators : b.creators,
    ...(issued ? { issued } : {}),
    type: a.type === "other" ? b.type : a.type,
    ...(a.bookReview || b.bookReview ? { bookReview: true as const } : {}),
    ...(container ? { container } : {}),
    ...(publisher ? { publisher } : {}),
    ...detailsOf(b),
    ...detailsOf(a),
    identifiers: { ...(doi ? { doi } : {}), ...(isbn.length ? { isbn } : {}), ...(issn ? { issn } : {}) },
    providers: [...new Set([...a.providers, ...b.providers])],
  };
  return withoutArticlePlace(bookAndSeries(merged, a, b));
}

/**
 * R298 a: the same work from Elicit as from Crossref or OpenAlex. Elicit supplies and replaces no field of the
 * bibliographic services' candidate (a gap stays a gap): it only adds its name to the providers.
 */
function joinedByElicit(a: WorkCandidate): WorkCandidate {
  return { ...a, providers: [...new Set([...a.providers, "elicit" as const])] };
}

function withIds(list: WorkCandidate[]): WorkCandidate[] {
  const used = new Set<string>();
  return list.map((c) => {
    const basis = c.identifiers.doi ? `doi:${c.identifiers.doi}` : c.identifiers.isbn?.length ? `isbn:${c.identifiers.isbn[0]}` : `key:${mergeKey(c)}`;
    let id = `w${createHash("sha256").update(basis).digest("hex").slice(0, 20)}`;
    for (let n = 2; used.has(id); n++) id = `${id.split("-")[0]}-${n}`;
    used.add(id);
    return { ...c, id };
  });
}

/**
 * Works for a typed reference from Crossref and OpenAlex (in `opts.sources`, each asked at most
 * once, OpenAlex once more with the title's words when nothing fits (FR-1040), and only when the project's rules allow it): merged, at most 10, the likeliest first.
 * Never throws for a service's failure or a broken answer: those become `notes` (in source order).
 * The reference is parsed again from its `text` (M5): a Reference built elsewhere (a stored queue
 * entry) whose text is over 500 characters or has no words sends nothing.
 * `byTitle`: the works that only the second question found, by their ids, where the line may be a person's name.
 */
export async function searchWorks(
  given: Reference,
  ctx: LookupContext,
  opts: { sources: SearchSource[]; elicitKey?: string; elicitTimeoutMs?: number },
): Promise<{ candidates: WorkCandidate[]; notes: SearchNote[]; byTitle?: string[] }> {
  const ref = typeof given?.text === "string" ? parseReference(given.text) : null;
  if (!ref || !ref.tokens.length) return { candidates: [], notes: [] };
  // F12: Elicit only with its key (else it is not asked at all, as if it were off).
  const sources = [...new Set(opts.sources)].filter((s): s is SearchSource => s === "crossref" || s === "openalex" || (s === "elicit" && typeof opts.elicitKey === "string" && opts.elicitKey !== ""));
  const asked = await Promise.all(
    sources.map((s) => (s === "crossref" ? askCrossref(ref, ctx) : s === "openalex" ? askOpenAlex(ref.text, ref.text, ctx) : askElicit(ref, opts.elicitKey!, ctx, opts.elicitTimeoutMs))),
  );
  // R298 a: Crossref and OpenAlex first, in the settings' order (the first one's values win, gaps filled from the
  // other); Elicit always last, whatever the order: it adds a candidate of its own, or only its name to theirs.
  const isElicit = (c: WorkCandidate) => c.providers.length === 1 && c.providers[0] === "elicit";
  const mergeAll = () => {
    const merged: WorkCandidate[] = [];
    const found = asked.flatMap((a) => a.found);
    for (const c of [...found.filter((x) => !isElicit(x)), ...found.filter(isElicit)]) {
      const i = merged.findIndex((m) => sameWork(m, c));
      if (i < 0) merged.push(c);
      else if (isElicit(c) && !isElicit(merged[i]!)) merged[i] = joinedByElicit(merged[i]!);
      else merged[i] = merge(merged[i]!, c);
    }
    return merged;
  };
  let merged = mergeAll();
  const prep = prepare(ref);
  // FR-1040: nothing fits (no work whose title and creator were typed): OpenAlex, which wants every word of the line in
  // the work's own text, is asked once more with the words that can be the title. `decideMatch` judges as before.
  const at = sources.indexOf("openalex");
  const title = asked[at]?.answered && !merged.some((c) => fits(prep, c)) ? titleWordsOf(ref) : undefined;
  let before: WorkCandidate[] | undefined;
  if (title) {
    if (maybePerson(ref.text)) before = merged.filter((c) => c.creators.length > 0); // one without an author made nobody sure
    const more = await askOpenAlex(title, ref.text, ctx);
    asked[at] = { ...more, found: [...asked[at]!.found, ...more.found] };
    merged = mergeAll();
  }
  const scored = merged
    .map((c, i) => {
      const t = titleInfo(c, prep);
      return { c, i, t, s: scoreWith(prep, c, t) };
    })
    .sort((x, y) => y.s.score - x.s.score || y.c.providers.length - x.c.providers.length || x.i - y.i);
  const ranked = booksFirst(scored)
    .slice(0, FIND_MAX_CANDIDATES)
    .map((x) => x.c);
  const candidates = withIds(ranked);
  const byTitle = before ? candidates.filter((c) => !before.some((b) => sameWork(b, c))).map((c) => c.id) : [];
  return { candidates, notes: asked.flatMap((a) => (a.note ? [a.note] : [])), ...(byTitle.length ? { byTitle } : {}) };
}

// ---------------------------------------------------------------------------------------------
// The confidence rule

interface Prepared {
  typed: Set<string>;
  segments: Segment[];
  year?: number;
  /** How often each typed word occurs (a word may be both a title word and a name only if typed twice). */
  wordCount: Map<string, number>;
  /** The typed runs of scripts written without spaces. */
  runs: string[];
  /** Each typed word that is a number (see numberValue), with its value. */
  numbers: Array<{ word: string; value: number }>;
}

/** After one of these, a roman numeral (of any length) is a number. */
export const VOLUME_WORDS: ReadonlySet<string> = new Set(["volume", "vol", "part", "book", "edition", "ed", "band", "tome", "tomo"]);
const ROMAN = /^[ivxlcdm]{1,15}$/u;
/** Roman numerals that are numbers wherever they stand: two or more letters, ii to xx (never i, v, x: initials and names). */
const BARE_ROMAN: ReadonlySet<string> = new Set(["ii", "iii", "iv", "vi", "vii", "viii", "ix", "xi", "xii", "xiii", "xiv", "xv", "xvi", "xvii", "xviii", "xix", "xx"]);

/** A well-formed roman numeral's value, or undefined. */
function romanValue(s: string): number | undefined {
  const v: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };
  let total = 0;
  for (let i = 0; i < s.length; i++) {
    const a = v[s[i]!]!;
    const b = i + 1 < s.length ? v[s[i + 1]!]! : 0;
    total += a < b ? -a : a;
  }
  // Re-encode to refuse ill-formed numerals ("iiii", "vv", "ic").
  const parts: Array<[number, string]> = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
  let n = total;
  let out = "";
  for (const [val, sym] of parts) while (n >= val) ((out += sym), (n -= val));
  return total > 0 && out === s ? total : undefined;
}

/**
 * A word's value as a number (R228 c, R231 c), or undefined: digits; a digit ordinal ("2nd",
 * "3rd", "1st", "4th"); a bare roman numeral ii–xx; or any roman numeral right after a volume
 * word (volume, vol, part, book, edition, ed, band, tome, tomo). Ordinal words ("second") are not.
 */
export function numberValue(word: string, prev: string | undefined): number | undefined {
  if (/^\d{1,12}$/u.test(word)) return Number(word);
  const o = /^(\d{1,12})(?:st|nd|rd|th)$/u.exec(word);
  if (o) return Number(o[1]);
  if (BARE_ROMAN.has(word)) return romanValue(word);
  if (prev !== undefined && VOLUME_WORDS.has(prev) && ROMAN.test(word)) return romanValue(word);
  return undefined;
}

const isYearWord = (w: string) => /^\d{4}$/u.test(w) && Number(w) >= 1000 && Number(w) <= 2099;

/** The numbers among a text's words, each with the word it was read from. */
function numbersIn(segments: Segment[]): Array<{ word: string; value: number }> {
  const out: Array<{ word: string; value: number }> = [];
  for (let k = 0; k < segments.length; k++) {
    const seg = segments[k]!;
    if (!("word" in seg)) continue;
    const prev = segments[k - 1];
    const value = numberValue(seg.word, prev && "word" in prev ? prev.word : undefined);
    if (value !== undefined) out.push({ word: seg.word, value });
  }
  return out;
}

function prepare(ref: Reference): Prepared {
  // A Reference built elsewhere (a stored queue entry) is bounded here too.
  const segments = segmentsOf(cut(ref.text, RAW_MAX));
  const wordCount = new Map<string, number>();
  const runs: string[] = [];
  for (const s of segments) {
    if ("word" in s) wordCount.set(s.word, (wordCount.get(s.word) ?? 0) + 1);
    else runs.push(s.chars.join(""));
  }
  return { typed: new Set(ref.tokens), segments, ...(ref.year !== undefined ? { year: ref.year } : {}), wordCount, runs, numbers: numbersIn(segments) };
}

/** The title before its subtitle ("Distinction" of "Distinction: A Social Critique …"), or null. */
function mainTitle(title: string): string | null {
  const m = /[:：]|\s[—–-]\s/u.exec(title);
  return m && m.index > 0 ? title.slice(0, m.index).trim() || null : null;
}

interface TitleInfo {
  full: string;
  main: string | null;
  fullTokens: string[];
  mainTokens: string[] | null;
  /** The title's runs of scripts written without spaces, joined. */
  runs: string;
  /** The values of the numbers in the whole title. */
  numbers: Set<number>;
  /** The values of the numbers in the part after the main title (empty without a subtitle). */
  subtitleNumbers: Set<number>;
  /** See joinedWords. */
  joined: string[];
  /** The typed words, and `joined`. */
  typed: Set<string>;
}

/**
 * FR-1038: the typed words that neighbouring words of the title make when written together, each with those words
 * ("postmodernism" for "Post modern ism"). A title kept from before the typed line was read with it (plainText) may hold
 * a blank where a service's tag stood in a word: it counts as the same title.
 */
function joinedWords(segs: Segment[], typed: ReadonlySet<string>): string[] {
  const longest = Math.max(0, ...[...typed].map((w) => w.length));
  const out: string[] = [];
  for (let i = 0; i < segs.length; i++) {
    let run = "";
    for (let j = i; j < segs.length && run.length < longest; j++) {
      const seg = segs[j]!;
      if (!("word" in seg)) break;
      run += seg.word;
      if (j > i && typed.has(run)) out.push(run, ...segs.slice(i, j + 1).map((s) => (s as { word: string }).word));
    }
  }
  return out;
}

function titleInfo(c: WorkCandidate, p: Prepared): TitleInfo {
  const full = cut(c.title, FIND_TITLE_MAX);
  const main = mainTitle(full);
  const segs = segmentsOf(full);
  const subtitle = main ? full.slice(full.indexOf(main) + main.length) : "";
  const joined = joinedWords(segs, p.typed);
  return {
    full,
    main,
    fullTokens: [...new Set(segs.flatMap(segmentTokens))],
    mainTokens: main ? tokensOf(main) : null,
    runs: segs.flatMap((s) => ("chars" in s ? [s.chars.join("")] : [])).join(" "),
    numbers: new Set(numbersIn(segs).map((n) => n.value)),
    // A 4-digit number from 1000 to 2099 in a subtitle is a year, not a volume (M1).
    subtitleNumbers: new Set(subtitle ? numbersIn(segmentsOf(subtitle)).filter((n) => !isYearWord(n.word)).map((n) => n.value) : []),
    joined,
    typed: new Set([...p.typed, ...joined]),
  };
}

function coverOf(tokens: string[], typed: Set<string>): number {
  if (!tokens.length) return 0;
  let n = 0;
  for (const t of tokens) if (typed.has(t)) n++;
  return n / tokens.length;
}

function occurrences(hay: string, needle: string): number {
  if (!needle) return 0;
  let n = 0;
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length)) n++;
  return n;
}

const creatorsOf = (c: WorkCandidate) => c.creators.slice(0, FIND_CREATORS_MAX);

/** The characters of a name's runs in scripts written without spaces, joined ("" when it has none). */
const runsOf = (name: string | undefined): string =>
  name ? segmentsOf(cut(name, FIND_NAME_MAX)).flatMap((x) => ("chars" in x ? [x.chars.join("")] : [])).join("") : "";

/**
 * Rule 2: a family name (or a whole literal name) is typed. A part of it that is also a word of
 * the candidate's title counts only when typed twice, so one typed word is never both the title
 * and the author ("Granovetter" typed for a work titled "Granovetter").
 *
 * In a script written without spaces (R228 b), a family name counts as typed only where it stands
 * as a typed run of its own (set off by a space or punctuation), or where it is directly followed,
 * inside a typed run, by that creator's given name ("丸山眞男"). A character that merely occurs
 * inside a longer run ("李" in "李白詩選", "王" in "王国の思想") never counts.
 */
function creatorTyped(p: Prepared, c: WorkCandidate, t: TitleInfo): boolean {
  const titleWords = new Set(t.fullTokens);
  const typedEnough = (seg: Segment, given: string): boolean => {
    if ("word" in seg) return (p.wordCount.get(seg.word) ?? 0) >= (titleWords.has(seg.word) ? 2 : 1);
    const s = seg.chars.join("");
    const alone = p.runs.filter((r) => r === s).length;
    const withGiven = given ? p.runs.reduce((n, r) => n + occurrences(r, s + given), 0) : 0;
    return alone + withGiven >= (t.runs.includes(s) ? 2 : 1);
  };
  for (const person of creatorsOf(c)) {
    if (person.family) {
      const segs = segmentsOf(cut(person.family, FIND_NAME_MAX));
      const named = segs.length > 1 ? segs.filter((s) => !("word" in s && PARTICLES.has(s.word))) : segs;
      const given = runsOf(person.given);
      if (named.some((s) => typedEnough(s, given))) return true;
    } else if (person.literal) {
      const segs = segmentsOf(cut(person.literal, FIND_NAME_MAX)).filter((s) => !("word" in s && STOP_WORDS.has(s.word)));
      if (segs.length && segs.every((s) => typedEnough(s, ""))) return true;
    }
  }
  return false;
}

function yearMatches(p: Prepared, c: WorkCandidate): boolean {
  if (p.year === undefined) return true;
  const y = yearOf(c.issued);
  return y !== undefined && Math.abs(y - p.year) <= 1;
}

function scoreWith(p: Prepared, c: WorkCandidate, t: TitleInfo = titleInfo(c, p)): CandidateScore {
  const titleCover = Math.max(coverOf(t.fullTokens, t.typed), t.mainTokens ? coverOf(t.mainTokens, t.typed) : 0);
  const creator = creatorTyped(p, c, t);
  const year = yearMatches(p, c);
  const score = Math.round((0.6 * titleCover + 0.3 * (creator ? 1 : 0) + 0.1 * (year ? 1 : 0)) * 1e6) / 1e6;
  return { score, titleCover: Math.round(titleCover * 1e6) / 1e6, creator, year };
}

/** FR-1040: a candidate whose title (rule 1's 90%) and creator were both typed. */
function fits(p: Prepared, c: WorkCandidate): boolean {
  const s = scoreWith(p, c);
  return s.titleCover >= 0.9 && s.creator;
}

/**
 * How well a candidate fits the typed reference. `titleCover` is the share of the candidate's
 * title tokens that were typed, taken over the whole title or, when it has one, the title before
 * its subtitle (whichever is higher); `creator` is rule 2; `year` is true when the typed year is
 * within ±1 of the candidate's, or no year was typed. Score = 0.6·titleCover + 0.3·creator + 0.1·year.
 */
export function scoreCandidate(ref: Reference, c: WorkCandidate): CandidateScore {
  return scoreWith(prepare(ref), c);
}

/** Words that contradict a title when typed beside it and left unexplained (R228 c). "un-" is not one. */
const NEGATIONS: ReadonlySet<string> = new Set(["no", "not", "non", "without", "against", "anti"]);
/** Role words typed beside a name (M2), with or without a full stop: not a person, not counted. */
const ROLE_WORDS: ReadonlySet<string> = new Set(["ed", "eds", "editor", "editors", "edited", "prof", "professor", "dr", "trans", "transl", "translated", "translator", "tr", "hrsg", "dir"]);

/**
 * Rule 3: the typed tokens explained by none of the title, the creators' names, a 4-digit number
 * or the small words (`count`), and whether one of them is a contradiction:
 *  - a negation (R228 c);
 *  - a word standing directly beside a family name of the candidate's creators (only punctuation,
 *    "&" or "and" between) that is not an initial of the given name of a creator with that family
 *    name (R231 d): it reads as another person ("John Smith" for Adam Smith). Given names and
 *    other creators' names are explained words, so they never reach this test.
 * Typed numbers are judged separately (see isSure), by their value.
 */
function unexplained(p: Prepared, c: WorkCandidate, t: TitleInfo): { count: number; contradiction: boolean } {
  const known = new Set<string>([...t.fullTokens, ...t.joined, ...STOP_WORDS]);
  const byFamily = new Map<string, Creator[]>();
  for (const person of creatorsOf(c)) {
    for (const n of [person.family, person.given, person.literal]) if (n) for (const tok of tokensOf(cut(n, FIND_NAME_MAX))) known.add(tok);
    if (person.family) {
      for (const tok of tokensOf(cut(person.family, FIND_NAME_MAX))) {
        if (PARTICLES.has(tok)) continue;
        byFamily.set(tok, [...(byFamily.get(tok) ?? []), person]);
      }
    }
  }
  // The word beside a name: "and", role words and family-name particles are stepped over (I5:
  // "Hélène de Beauvoir" stands beside "beauvoir", not beside "de").
  const besideFamily = (k: number, dir: -1 | 1): Creator[] => {
    let j = k + dir;
    for (let seg = p.segments[j]; seg && "word" in seg && (seg.word === "and" || PARTICLES.has(seg.word) || ROLE_WORDS.has(seg.word)); seg = p.segments[j]) j += dir;
    const seg = p.segments[j];
    return seg && "word" in seg ? (byFamily.get(seg.word) ?? []) : [];
  };
  let count = 0;
  let contradiction = false;
  for (let k = 0; k < p.segments.length; k++) {
    const seg = p.segments[k]!;
    if ("word" in seg) {
      // A role word ("ed.", "Prof", "trans.") is neither another person nor the one allowed word (M2).
      if (ROLE_WORDS.has(seg.word)) continue;
      if (!known.has(seg.word) && !/^\d{4}$/u.test(seg.word)) {
        count++;
        if (NEGATIONS.has(seg.word)) contradiction = true;
        const owners = [...besideFamily(k, -1), ...besideFamily(k, 1)];
        const initial = Array.from(seg.word).length === 1 && owners.some((o) => tokensOf(cut(o.given ?? "", FIND_NAME_MAX)).some((g) => g.startsWith(seg.word)));
        if (owners.length && !initial) contradiction = true;
      }
      continue;
    }
    // A run without spaces: a character is explained when a known pair (or a known single
    // character) covers it; each stretch of unexplained characters counts as one token.
    const ch = seg.chars;
    const covered = ch.map((x) => known.has(x));
    for (let i = 0; i + 1 < ch.length; i++) {
      if (known.has(ch[i]! + ch[i + 1]!)) covered[i] = covered[i + 1] = true;
    }
    for (let i = 0; i < ch.length; i++) if (!covered[i] && (i === 0 || covered[i - 1])) count++;
  }
  return { count, contradiction };
}

/** The highest titleSimilarity between two candidates' whole titles or titles before the subtitle. */
function closeTitles(a: TitleInfo, b: TitleInfo): number {
  let best = 0;
  for (const x of [a.full, a.main]) for (const y of [b.full, b.main]) if (x && y) best = Math.max(best, titleSimilarity(x, y));
  return best;
}

/**
 * Two records known to be one work: they share a DOI or an ISBN, and neither has a DOI or an
 * ISBN list the other contradicts (a chapter shares its book's ISBN but has its own DOI).
 */
function provablySame(a: WorkCandidate, b: WorkCandidate): boolean {
  const da = a.identifiers.doi;
  const db = b.identifiers.doi;
  const ia = a.identifiers.isbn ?? [];
  const ib = b.identifiers.isbn ?? [];
  if (da && db && da !== db) return false;
  if (ia.length && ib.length && disjoint(ia, ib)) return false;
  return (!!da && da === db) || ia.some((i) => ib.includes(i));
}

type Scored = { c: WorkCandidate; i: number; s: CandidateScore; t: TitleInfo };

/**
 * The six conditions. Readings the plan left open, each taken the strict way:
 *  - rule 5 blocks unless the other record is provably the same work (see provablySame): a
 *    close title with no identifier at all may be another edition;
 *  - rule 2 does not let one typed word be both a title word and the author (see creatorTyped);
 *  - a candidate given only by Elicit is never sure on its own.
 *
 * And the coordinator's rulings (R228, R231). Contradictions, on every path:
 *  - an unexplained typed negation (no, not, non, without, against, anti) asks;
 *  - a typed number (digits; a digit ordinal such as "2nd"; a bare roman numeral ii–xx; any roman
 *    numeral right after volume, vol, part, book, edition, ed, band, tome or tomo) asks unless the
 *    candidate's title holds a number of the same value, or it is the typed year and rule 4 holds;
 *  - an unexplained typed word directly beside a matched family name (only punctuation, "&",
 *    "and", role words or the name's particles between) that is not an initial of that creator's
 *    given name asks (see unexplained); role words (ed, eds, editor, editors, edited, prof,
 *    professor, dr, trans, transl, translated, translator, tr, hrsg, dir) are not counted at all.
 * The main-title guard: when rule 1's 90% is reached only through the title before the subtitle
 * (the whole title's cover is below 0.9), the candidate is sure only if, besides rules 2–6,
 *  (1) no typed word is unexplained;
 *  (2) its type is "book" (the only book type of SourceType: Crossref's book, monograph,
 *      edited-book and reference-book, and OpenAlex's book, all map to it);
 *  (3) the main title has at least two words other than the small words, or else a year was typed
 *      and it matches (rule 4's ±1);
 *  (4) every number in the subtitle (as counted above, except a 4-digit year from 1000 to 2099)
 *      has the same value as a typed number.
 * Otherwise "choose", with that candidate first.
 */
const BOOK_TYPES: ReadonlySet<string> = new Set(["book"]);

/**
 * FR-1047: the likeliest first, but a book before an article of the same title: a journal registers a review under the
 * book's own title. Only a book that fits the typed name, or beside an article that does not either.
 */
function booksFirst<T extends Pick<Scored, "c" | "s" | "t">>(list: T[]): T[] {
  const out = [...list];
  for (const b of list) {
    if (!BOOK_TYPES.has(b.c.type)) continue;
    const from = out.indexOf(b);
    const to = out.findIndex((a, i) => i < from && a.c.type === "article-journal" && (b.s.creator || !a.s.creator) && closeTitles(a.t, b.t) >= 0.8);
    if (to >= 0) out.splice(to, 0, ...out.splice(from, 1));
  }
  return out;
}

function isSure(p: Prepared, best: Scored, all: Scored[]): boolean {
  const { c, s, t } = best;
  if (!c.providers.length || c.providers.every((x) => x === "elicit")) return false;
  if (s.titleCover < 0.9) return false; // 1
  const byMainTitleOnly = coverOf(t.fullTokens, t.typed) < 0.9;
  if (!s.creator) return false; // 2
  // FR-1047: a review bears the title of its book and often names the book's author as a later author.
  if (c.bookReview) return false;
  if (c.type === "article-journal" && !creatorTyped(p, { ...c, creators: c.creators.slice(0, 1) }, t)) return false;
  const u = unexplained(p, c, t);
  if (u.contradiction) return false; // negations, a word beside the name
  for (const n of p.numbers) {
    const isTheYear = p.year !== undefined && n.value === p.year && s.year;
    if (!t.numbers.has(n.value) && !isTheYear) return false; // a typed number the title does not hold
  }
  if (u.count > (byMainTitleOnly ? 0 : 1)) return false; // 3, and guard (1)
  if (!s.year) return false; // 4
  if (byMainTitleOnly) {
    if (!BOOK_TYPES.has(c.type)) return false; // guard (2)
    const mainWords = (t.mainTokens ?? []).filter((x) => !STOP_WORDS.has(x)).length;
    if (mainWords < 2 && !(p.year !== undefined && s.year)) return false; // guard (3)
    const typedValues = new Set(p.numbers.map((n) => n.value));
    for (const v of t.subtitleNumbers) if (!typedValues.has(v)) return false; // guard (4): which volume?
  }
  for (const o of all) {
    if (o === best) continue;
    if (closeTitles(t, o.t) >= 0.8 && !provablySame(c, o.c)) return false; // 5
  }
  const next = all.find((o) => o !== best);
  if (next && next.s.score > s.score - 0.2 + 1e-9) return false; // 6
  return true;
}

/**
 * Sure (complete the record without asking), choose (the candidates, likeliest first), or none
 * (no candidate scores 0.4). Pure: it reads only the reference and the candidates given. Never sure of a work in
 * `byTitle` (see `searchWorks`): the words that found it may be a person's given names.
 */
export function decideMatch(ref: Reference, candidates: WorkCandidate[], byTitle: readonly string[] = []): MatchDecision {
  if (!candidates.length) return { kind: "none" };
  const p = prepare(ref);
  const scored: Scored[] = candidates
    .map((c, i) => {
      const t = titleInfo(c, p);
      return { c, i, s: scoreWith(p, c, t), t };
    })
    .sort((x, y) => y.s.score - x.s.score || x.i - y.i);
  const best = scored[0]!;
  if (best.s.score < 0.4) return { kind: "none" };
  if (!byTitle.includes(best.c.id) && isSure(p, best, scored)) return { kind: "sure", id: best.c.id };
  return { kind: "choose", ids: booksFirst(scored).map((x) => x.c.id) };
}
