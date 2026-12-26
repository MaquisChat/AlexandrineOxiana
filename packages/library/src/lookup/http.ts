/**
 * HTTP client for the public metadata services (Crossref, OpenAlex, Open Library, Library of
 * Congress), spec 5.1 / 5.4 step 3.6 and R50.
 *
 *  - Cache: `<Library>/.cache/lookups/<sha256(cacheKey)>.json` (dir 0700, files 0600, written
 *    atomically; a symlinked cache directory is refused), 30-day TTL for answers, 1 day for
 *    not-found; an entry stored "in the future" is expired. Only JSON that parses is cached on
 *    getJson paths. An entry holds only the time it was stored, the status (200 or 404) and the
 *    body: never the URL, request headers or the contact email. Sensitive lookups (encrypted
 *    projects; the default unless `sensitive: false`) are cached in memory only (R30, R52).
 *  - Each attempt (redirects and body included) has an overall deadline (default 60 s).
 *  - Per-host rate limits (Crossref 5/s, of which searches 1/s, or 3/s with a contact e-mail; OpenAlex 5/s, Open Library 1/s, LoC 1/s; others 1/s).
 *  - Per-host concurrency: Crossref one request at a time (its public pool, F2); others unlimited.
 *  - A 429's allowance headers (X-RateLimit-Remaining, X-RateLimit-Reset) are kept on the error as
 *    numbers; a caller may judge from them and the start of the body that the answer is final
 *    (OpenAlex's spent daily budget, F2), and it is then not retried. The body is never kept.
 *  - Per-host concurrency places are handed out first in, first out.
 *  - 429 / 5xx / network errors: 3 retries with exponential backoff (0.5 s, 1 s, 2 s), or the
 *    server's Retry-After, capped (default 60 s).
 *  - Redirects are followed (at most 3) only within the same origin.
 *  - User-Agent `AlexandrineOxiana/<version> (+https://github.com/maquiscatta-sys/AlexandrineOxiana)`; the default
 *    carries no e-mail. `; mailto:<email>` is added inside the parentheses only on requests to a host for which
 *    `contactEmailFor(host)` gives a well-formed address (F12, R290 e: Crossref's, to api.crossref.org only).
 *  - Keys (F12, R290 a): a key travels in the `Authorization: Bearer` header only, never in an address, and only to
 *    a host of KEYED_HOSTS reached over https on its default port, each host bound to its own key in the client itself
 *    (R298 b): `keyFor(host)` is asked for api.openalex.org only (OpenAlex's key), and elicit.com gets only a request's
 *    own key bound to it (`PostOptions.key`, Elicit's). ONE place decides it (the private `keyFor`). Before a GET to
 *    api.openalex.org the client awaits `keyReady(host)` (R297 b: the caller's lazy, bounded read of the key; a failure
 *    of it sends the request without a key). A request that
 *    carries a key is never redirected (any 3xx is refused, the same site included); its answer is cached under the
 *    caller's `cacheKey`, which holds no header, and is served from the cache whatever the key; an answer that holds
 *    the key or the e-mail sent is not cached; no error's message or property carries the key (the library's own
 *    words are not passed on for a keyed request). `keyTag(host)` gives a digest of the key in use (never the key) for
 *    the pause of OpenAlex's daily allowance, which is kept per key (A2, R290 h).
 *    FR-1050: a key that OpenAlex refuses (401) is left out and the same question asked once more, so that a wrong key
 *    is never worse than none; `GetOptions.refusedKeyFinal` ("Test") keeps the refusal.
 *  - `postJson` (Elicit's search): one POST, never cached, never retried, never redirected, under its own time limit.
 *  - Under NODE_ENV=test only, AO_LOOKUP_FIXTURES replays recorded answers and fetches nothing
 *    (recorded.ts, R47/R130).
 *  - `GetOptions.query` (F10: the e-mail Unpaywall requires) is added to the address of the first request only. It is
 *    never part of the cache key (the caller's `cacheKey` names the request without it), a cached entry, an error's
 *    message or any property of an error, and a recorded answer is looked up by the address without it.
 *  - arXiv's export host: one request every 3 seconds, one at a time (its API terms; F10, R254 a).
 *  - An answer whose body holds a value of the request's private `query` (an echoed e-mail) is returned but never
 *    cached, on disk or in memory (R257 h). `GetOptions.final5xx` (R257 i) makes a 5xx final: not retried.
 *  - Decision 31 (b), R556 (2): `GetOptions.askedToWait: "leave-out"` (the interactive attach and a watched folder's
 *    bringing-in). A 429, or a 503 with a wait asked (a readable Retry-After), is not waited for: the call ends at once
 *    with LookupLeftOutError, and the client keeps, per host and in memory only, "not before T" (the time asked, a 429
 *    without one counting as a minute, at most an hour: R411 b). Until T every such call to that host is left out
 *    without anything being sent: the hold is looked at just before every send and every retry (R563 I1). Any caller's
 *    429, or 503 with a wait asked, sets the hold; any 2xx from the host to a request that left after the hold was set
 *    clears it (FR-753 1). A call without the option neither looks at nor waits for a hold: it is exactly as before
 *    (R563 I2). The holds are lost when the client goes (the library is closed, the app quits).
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import * as fsp from "node:fs/promises";
import { libraryVersion } from "../resources.js";
import { join } from "node:path";
import { request, type Dispatcher } from "undici";
import { writeFileAtomic } from "../fs/atomic.js";
import { closingSignalAt } from "../library.js";
import { recordedLookupsFromEnv, type RecordedFiles, type RecordedLookups } from "./recorded.js";

const VERSION: string = libraryVersion();
const PROJECT_URL = "https://github.com/maquiscatta-sys/AlexandrineOxiana";
export const USER_AGENT = `AlexandrineOxiana/${VERSION} (+${PROJECT_URL})`;

/** Requests per second, per host. */
export const DEFAULT_RATE_LIMITS: Readonly<Record<string, number>> = {
  "api.crossref.org": 5,
  "api.openalex.org": 5,
  "openlibrary.org": 1,
  "lx2.loc.gov": 1,
  "www.loc.gov": 1,
  "lccn.loc.gov": 1,
  "export.arxiv.org": 1 / 3,
  // Elicit: one request every 2 s (docs.elicit.com; plan "Rates").
  "elicit.com": 1 / 2,
};
const DEFAULT_RATE = 1;
/**
 * FR-1039: Crossref's searches (`/works?…`, not `/works/<doi>`) have a limit of their own since December 2025: one a
 * second, three with a contact e-mail.
 */
const isCrossrefSearch = (u: URL) => u.hostname === "api.crossref.org" && u.pathname === "/works";
const CROSSREF_SEARCH_RATE = { alone: 1, withEmail: 3 } as const;
/** Requests open at once, per host; a host not listed is unlimited. */
export const DEFAULT_CONCURRENCY: Readonly<Record<string, number>> = {
  "api.crossref.org": 1,
  "export.arxiv.org": 1,
};
/**
 * The only hosts a key is ever sent to (R290 a): OpenAlex's key to `api.openalex.org`, Elicit's to `elicit.com`; https
 * on the default port only. A key function that answers for another host is never even asked.
 */
export const KEYED_HOSTS: ReadonlySet<string> = new Set(["api.openalex.org", "elicit.com"]);
/** The one host whose key `keyFor(host)` gives (OpenAlex's); every other keyed host takes only a request's own key (R298 b). */
const KEY_FOR_HOST = "api.openalex.org";
/** A key the client sends: visible ASCII without spaces, at most 4,096 characters (nothing that could change a header). */
const KEY_SHAPE = /^[\x21-\x7e]{1,4096}$/u;
/** The start of a 429's body shown to the caller's decision. */
const RATE_LIMIT_BODY_BYTES = 4096;
const DAY_MS = 86_400_000;
/** Not-found answers are kept this long at most (a DOI may be registered tomorrow). */
const NEGATIVE_TTL_MS = DAY_MS;
export const DEFAULT_ATTEMPT_TIMEOUT_MS = 60_000;
const MAX_BODY_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const MEMORY_ENTRIES = 2000;
// A deliberately simple shape check; anything with whitespace, control characters, brackets or
// semicolons is refused so the address can never change the header's structure.
export const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

/**
 * A 429 answer, shown to `GetOptions.final429` for that one decision and then dropped: the header
 * values parsed as whole numbers (absent when not digits), the raw Retry-After, and the first
 * 4 KiB of the body. The body is never kept on an error, logged or cached.
 */
export interface RateLimitAnswer {
  remaining?: number;
  reset?: number;
  retryAfter?: string;
  body: string;
}

/** What is kept of a 429 on the error: parsed numbers and the caller's decision, never text from the answer. */
export interface RateLimitInfo {
  remaining?: number;
  reset?: number;
  /** True when `final429` said retrying cannot help (the request was not retried). */
  final: boolean;
}

/** A lookup request that failed (after retries), or a response the client refused. */
export class LookupHttpError extends Error {
  override name = "LookupHttpError";
  /** Set when the last answer was a 429 (not enumerable: it stays out of serialised errors). */
  declare readonly rateLimit?: RateLimitInfo;
  /** The last answer's raw Retry-After, when it gave one (at most 100 characters; not enumerable). R411 b. */
  declare readonly retryAfter?: string;
  constructor(
    message: string,
    readonly status?: number,
    rateLimit?: RateLimitInfo,
  ) {
    super(message);
    if (rateLimit) Object.defineProperty(this, "rateLimit", { value: Object.freeze({ ...rateLimit }), enumerable: false });
  }
}

/** An answer larger than the client reads (MAX_BODY_BYTES): the same question for less may still be answered (FR-1039). */
export class LookupTooLargeError extends LookupHttpError {}

/** The service gave no answer at all in the time given (`GetOptions.silentOnce`). */
export class LookupSilentError extends LookupHttpError {}

/** A time-out: of the connection, of the answer's start or of its body, or of the whole attempt. */
const SILENT_CODES: ReadonlySet<unknown> = new Set(["UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "ETIMEDOUT"]);
const isSilence = (e: unknown): boolean => e instanceof Error && (e.name === "TimeoutError" || SILENT_CODES.has((e as { code?: unknown }).code));

/**
 * FR-749 (R546 2, 3): the library session this lookup runs for has begun to close — the client was stopped (`stop`) or
 * the work runs for a closing session (`whileOpen`) — so the lookup was let go:
 * a wait (a Retry-After, a back-off, a place or a slot at the host) was cut short, or a request in the air abandoned.
 * Nothing is asked again because of it (R411: never sooner than the service allows).
 */
export class LookupCancelledError extends Error {
  override name = "LookupCancelledError";
  constructor() {
    super("The lookup was stopped because the library is being closed");
  }
}

/**
 * Decision 31 (b), R556 (2): a service asked to wait (a 429, or a 503 with a wait asked), or is still within the time it
 * asked for, and the caller asked not to wait (`askedToWait: "leave-out"`): the lookup was left out at once. Not a
 * LookupHttpError: it is neither "failed" nor "not found". `notBefore` is the time (client clock, ms) before which that
 * host is not asked again; `services` names the providers left out (set by the lookup chain; [] from the client itself).
 */
export class LookupLeftOutError extends Error {
  override name = "LookupLeftOutError";
  constructor(
    readonly host: string,
    readonly notBefore: number,
    readonly services: readonly string[] = [],
  ) {
    super("The metadata service asked to wait, so it was left out for now");
  }
}

/** The longest "not before" the client keeps for a host (R411 b: a longer wish is cut to the hour). */
export const MAX_HOLD_MS = 3_600_000;
/** What a 429 that names no time counts as (R556 2 i). */
export const UNNAMED_WAIT_MS = 60_000;

/** Keeps an answer's Retry-After on its error, not enumerable (R411 b: the free-copy runner's next try honours it). */
function withRetryAfter(e: LookupHttpError, value: string | undefined): void {
  if (value !== undefined) Object.defineProperty(e, "retryAfter", { value: value.slice(0, 100), enumerable: false });
}

/** A header value as a whole number, or undefined when it is not 1 to 12 digits. */
function wholeNumber(v: string | undefined): number | undefined {
  const t = v?.trim();
  return t && /^\d{1,12}$/u.test(t) ? Number(t) : undefined;
}

export interface HttpClientOptions {
  /** The library root; the cache lives in `<root>/.cache/lookups/`. */
  libraryRoot: string;
  /**
   * The contact e-mail for a host's User-Agent (polite-pool etiquette; F12: Crossref's e-mail for api.crossref.org
   * only), or undefined. Asked for every request's host; an address that is not well formed is never sent.
   */
  contactEmailFor?: (host: string) => string | undefined;
  /**
   * The key for a host (F12: OpenAlex's for api.openalex.org), or undefined. Asked only for a host of KEYED_HOSTS,
   * at each request (a key added or changed is used by the next request). Never stored by the client.
   */
  keyFor?: (host: string) => string | undefined;
  /**
   * F12 (R297 b): awaited before each GET to api.openalex.org, before `keyFor` is asked: the caller's chance to read
   * the key lazily (one read shared by every request) within its own short bound. Never asked for another host. A
   * rejection is ignored: the request goes, without a key if none is held.
   */
  keyReady?: (host: string) => Promise<void>;
  /** undici dispatcher (tests pass a MockAgent). */
  dispatcher?: Dispatcher;
  /** Milliseconds since the epoch (rate limits and cache age). */
  clock?: () => number;
  sleep?: (ms: number) => Promise<void>;
  rateLimits?: Record<string, number>;
  /** Requests open at once per host (merged over DEFAULT_CONCURRENCY). */
  concurrency?: Record<string, number>;
  /** Retries after the first attempt (default 3). */
  maxRetries?: number;
  /** Cap on a server's Retry-After (default 60 s). */
  maxRetryAfterMs?: number;
  /** First backoff step (default 500 ms; doubled per retry). */
  backoffMs?: number;
  timeoutMs?: number;
  /** Overall deadline of one attempt, redirects and body included (default 60 s). */
  attemptTimeoutMs?: number;
  /**
   * TESTS ONLY: where the recorded-answers switch is read (default process.env; honoured only under
   * NODE_ENV=test). Application code never passes it. Note that vitest sets NODE_ENV=test, so an
   * AO_LOOKUP_FIXTURES exported in a developer's shell also reaches the library's own tests.
   */
  env?: NodeJS.ProcessEnv;
}

export interface GetOptions {
  /** Identifies the request in the cache; the file name is its sha256. */
  cacheKey: string;
  ttlDays?: number;
  /** Lookup made for an encrypted project: memory cache only, nothing written to disk. Default true (fail-closed). */
  sensitive?: boolean;
  /** Consulted on a 429: true means retrying cannot help (e.g. a daily budget spent), so it is not retried. */
  final429?: (answer: RateLimitAnswer) => boolean;
  /** True: a 5xx answer is final for this request (not retried). Free-copy lookups set it (R257 i). */
  final5xx?: boolean;
  /** True: a 401 to a request with a key is final, not asked again without the key ("Test" says it; FR-1050). */
  refusedKeyFinal?: boolean;
  /** True: a time-out is final for this request (LookupSilentError; not retried). The Library of Congress sets it (FR-1039). */
  silentOnce?: boolean;
  /** FR-1039: called when no kept answer serves and the service would be asked; what it throws ends the lookup, nothing asked. */
  beforeAsking?: () => void;
  /**
   * Decision 31 (b), R556 (2): "leave-out" — a service that asks to wait (429, or 503 with a wait asked), or whose
   * "not before" has not passed, is not waited for: the call ends at once with LookupLeftOutError. Default "wait"
   * (today's behaviour). Only the interactive attach and a watched folder's bringing-in pass "leave-out".
   */
  askedToWait?: "wait" | "leave-out";
  /**
   * Decision 31 (c), R585 M2: called each time a request of this call actually leaves (just before it is sent; not for
   * an answer from the cache, a request the hold left out, or one the closing stopped first). "Look up again" counts
   * with it what was really sent.
   */
  onSend?: () => void;
  /**
   * Parameters added to the address when it is requested (F10: Unpaywall's `email`), percent-encoded. Never part of
   * the cache key, a cached entry, a log line, an error's message or any property of an error: the same answer is
   * served from the cache whatever their values. Not sent again after a redirect.
   */
  query?: Readonly<Record<string, string>>;
  /**
   * FR-765: the caller's stop (a Find run stopped by "Stop", a project's lock, a library move or a close). Once it is
   * aborted nothing more is handed to the network for this call: a wait for a place, a slot, a Retry-After or a back-off
   * ends at once, no retry, redirect hop or request is made (it is looked at right before each one), and a request in
   * the air is aborted; the call rejects with the signal's reason and caches nothing. Other calls on the client are not
   * touched, and what a service already told the client (a host's hold) stays.
   */
  signal?: AbortSignal;
}

/** One POST (F12: Elicit's search). */
export interface PostOptions {
  /** The request's own key, sent only when the address's host is `host` (and that host is keyed). */
  key?: { host: string; value: string };
  /** Limit of the whole call, the wait for a place included (default: the client's attempt deadline). */
  timeoutMs?: number;
  signal?: AbortSignal;
  /**
   * Shown a refusal (a status other than 200) with the first 4 KiB of its body, for that one decision; the body is
   * then dropped (never kept on the error, logged or cached).
   */
  onRefusal?: (status: number, bodyStart: string) => void;
}

interface CacheEntry {
  v: 1;
  storedAt: number;
  status: 200 | 404;
  body: string | null;
}

interface MemoryEntry extends CacheEntry {
  sensitive: boolean;
}

export class HttpClient {
  /** The default User-Agent: no e-mail (R290 e). */
  readonly userAgent: string = USER_AGENT;
  private readonly contactEmailFor?: (host: string) => string | undefined;
  private readonly keyForHost?: (host: string) => string | undefined;
  private readonly keyReady?: (host: string) => Promise<void>;
  private readonly cacheDir: string;
  /**
   * R247 (c): whether the library's root folder existed when the client was made. If it did, a cache write never
   * creates it again (a library closed, moved or deleted meanwhile gets nothing written into a folder of that name).
   * A client made for a folder that does not exist yet creates it as before.
   */
  private readonly rootExisted: boolean;
  /** The library this client serves (R551 M3: only that library's closing scope cuts its waits). */
  private readonly libraryRoot: string;
  /** R247 (c): false once the service has said the library is closing or moving: nothing more is written to disk. */
  private diskCache = true;
  /** FR-971: the disk cache writes begun and not yet ended (`cacheWritesSettled`). */
  private readonly cacheWrites = new Set<Promise<void>>();
  /** FR-749 (R546 2, 3): aborted by `stop()`: from then on the client sends nothing more, for every caller. */
  private readonly stopped = new AbortController();
  private readonly dispatcher?: Dispatcher;
  private readonly clock: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly rates: Record<string, number>;
  private readonly maxRetries: number;
  private readonly maxRetryAfterMs: number;
  private readonly backoffMs: number;
  private readonly timeoutMs: number;
  private readonly attemptTimeoutMs: number;
  /** Test mode only: recorded answers replace every request (and a lookup without one fails). */
  private readonly recorded: RecordedLookups | undefined;
  private readonly memory = new Map<string, MemoryEntry>();
  private readonly nextSlot = new Map<string, number>();
  private readonly hostQueue = new Map<string, Promise<unknown>>();
  private readonly concurrency: Record<string, number>;
  private readonly open = new Map<string, number>();
  private readonly waiting = new Map<string, Array<() => void>>();
  /** Decision 31 (b), R411: per host, the time (client clock) before which it is not asked again. Memory only. */
  private readonly notBefore = new Map<string, number>();
  /** FR-753 (1): per host, how many times a hold was set; a request notes the count as it leaves. Memory only. */
  private readonly holdsSet = new Map<string, number>();

  constructor(opts: HttpClientOptions) {
    this.contactEmailFor = opts.contactEmailFor;
    this.keyForHost = opts.keyFor;
    this.keyReady = opts.keyReady;
    this.cacheDir = join(opts.libraryRoot, ".cache", "lookups");
    this.libraryRoot = opts.libraryRoot;
    this.rootExisted = existsSync(opts.libraryRoot);
    this.dispatcher = opts.dispatcher;
    this.clock = opts.clock ?? Date.now;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.rates = { ...DEFAULT_RATE_LIMITS, ...opts.rateLimits };
    this.concurrency = { ...DEFAULT_CONCURRENCY, ...opts.concurrency };
    this.maxRetries = opts.maxRetries ?? 3;
    this.maxRetryAfterMs = opts.maxRetryAfterMs ?? 60_000;
    this.backoffMs = opts.backoffMs ?? 500;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.attemptTimeoutMs = opts.attemptTimeoutMs ?? DEFAULT_ATTEMPT_TIMEOUT_MS;
    this.recorded = recordedLookupsFromEnv(opts.env ?? process.env);
  }

  /**
   * Task F14 (R317): the recorded FILE answers when the switch above is on (test mode only), else undefined. Read
   * with the switch, once, here; the find runner hands it to `fetchFile`, which then never reaches the network.
   */
  get recordedFiles(): RecordedFiles | undefined {
    return this.recorded?.files;
  }

  /** Parsed JSON, or null when the resource does not exist (404). A 200 that is not JSON is never cached. */
  async getJson<T = unknown>(url: string, opts: GetOptions): Promise<T | null> {
    let parsed: unknown;
    const body = await this.get(url, opts, (b) => {
      try {
        parsed = JSON.parse(b);
      } catch {
        throw new LookupHttpError("The metadata service returned a response that is not JSON");
      }
    });
    if (body === null) return null;
    return (parsed !== undefined ? parsed : JSON.parse(body)) as T;
  }

  /** The response body, or null when the resource does not exist (404). */
  getText(url: string, opts: GetOptions & { validate?: (body: string) => void }): Promise<string | null> {
    return this.get(url, opts, opts.validate);
  }

  private async get(url: string, opts: GetOptions, validate?: (body: string) => void): Promise<string | null> {
    const sensitive = opts.sensitive !== false;
    const name = createHash("sha256").update(opts.cacheKey).digest("hex");
    const ttl = (opts.ttlDays ?? 30) * DAY_MS;
    const fresh = (e: CacheEntry | undefined): e is CacheEntry => {
      if (!e) return false;
      const age = this.clock() - e.storedAt;
      return age >= 0 && age < (e.status === 404 ? Math.min(ttl, NEGATIVE_TTL_MS) : ttl);
    };

    const mem = this.memory.get(name);
    if (fresh(mem)) return mem.body;
    if (!sensitive) {
      const disk = await this.readCache(name);
      if (fresh(disk) && (disk.body === null || this.valid(disk.body, validate))) {
        this.remember(name, disk, false);
        return disk.body;
      }
    }

    opts.beforeAsking?.();
    const res = await this.fetchWithRetries(url, opts.final429, opts.query, opts.final5xx === true, opts.askedToWait === "leave-out", opts.onSend, opts.signal, opts);
    if (res.body !== null) validate?.(res.body); // throws: nothing is cached
    const entry: CacheEntry = { v: 1, storedAt: this.clock(), status: res.status, body: res.body };
    // Never cached (R257 h; R290 a, e): an answer that holds the private query, or the key or the e-mail sent with it.
    if (res.body !== null && (echoesQuery(res.body, opts.query) || echoesQuery(res.body, res.sent))) return entry.body;
    // FR-767 (R30, R50): a caller stopped once its answer was read (a lock: Find stopped, then the purge) keeps nothing.
    if (opts.signal?.aborted) return entry.body;
    this.remember(name, entry, sensitive);
    if (!sensitive) await this.writeCache(name, entry);
    return entry.body;
  }

  private valid(body: string, validate?: (body: string) => void): boolean {
    try {
      validate?.(body);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Drops every response cached for a sensitive (encrypted-project) lookup. Call when an
   * encrypted project is locked, so nothing looked up for it stays in memory (R30).
   */
  purgeSensitive(): void {
    for (const [k, e] of this.memory) if (e.sensitive) this.memory.delete(k);
  }

  /**
   * FR-749 (R546 2, 3; R247 c): the library is being closed (its close, the close inside opening or creating another
   * library, the service's stop). From now on this client sends NOTHING more, for every caller (an attach, a watched
   * folder, Bulk Import, Find and acquire): requests waiting for a place or a slot are dropped, Retry-After and back-off
   * waits end, no retry is made, a request in the air is aborted; each such call settles at once with
   * LookupCancelledError. Nothing is asked again because of it (R411). Answers already in the memory cache still serve.
   */
  stop(): void {
    this.stopped.abort();
  }

  /**
   * Decision 31 (c), R411: the time (client clock, ms) before which `host` is not to be asked — the hold a 429 or a 503
   * with a wait asked set — or undefined when it may be asked now. Only reads: "Look up again" leaves a held service out
   * without sending, and without counting a try.
   */
  heldUntil(host: string): number | undefined {
    const t = this.notBefore.get(host);
    return t !== undefined && this.clock() < t ? t : undefined;
  }

  /**
   * R600 I1: holds `host` until `t` (client clock, ms) — a hold carried over a reopening from the times the services
   * named, kept on the entries. Capped at MAX_HOLD_MS from now, as every hold is; never shortens a hold already kept; a
   * time already passed holds nothing.
   */
  holdUntil(host: string, t: number): void {
    const until = Math.min(t, this.clock() + MAX_HOLD_MS);
    if (until <= this.clock()) return;
    this.notBefore.set(host, Math.max(this.notBefore.get(host) ?? 0, until));
    this.holdsSet.set(host, (this.holdsSet.get(host) ?? 0) + 1);
  }

  /**
   * What ends this call's waits: the client's stop, the closing of the session the current work runs for, and the
   * caller's own stop (`GetOptions.signal`, FR-765).
   */
  private halt(caller?: AbortSignal): AbortSignal {
    const scope = closingSignalAt(this.libraryRoot);
    const all = [this.stopped.signal, ...(scope ? [scope] : []), ...(caller ? [caller] : [])];
    return all.length > 1 ? AbortSignal.any(all) : this.stopped.signal;
  }

  /** Why a call was let go: LookupCancelledError when the library is closing, else the caller's stop reason (FR-765). */
  private cancelled(caller?: AbortSignal): unknown {
    if (this.stopped.signal.aborted || closingSignalAt(this.libraryRoot)?.aborted || !caller?.aborted) return new LookupCancelledError();
    return caller.reason;
  }

  /**
   * Throws LookupCancelledError once the client is stopped or the current work's session is closing, and the caller's
   * stop reason once the caller has stopped (FR-765). Called right before every request (FR-764: undici hands a request
   * whose signal is already aborted to the dispatcher all the same, which opens a connection to the host).
   */
  private assertOpen(caller?: AbortSignal): void {
    if (this.stopped.signal.aborted || closingSignalAt(this.libraryRoot)?.aborted || caller?.aborted) throw this.cancelled(caller);
  }

  /** `p`, or the call is let go (`cancelled`) as soon as the client stops, the work's session closes or the caller stops. */
  private untilClosing<T>(p: Promise<T>, caller?: AbortSignal): Promise<T> {
    const sig = this.halt(caller);
    if (sig.aborted) return Promise.reject(this.cancelled(caller));
    return new Promise<T>((resolve, reject) => {
      const stop = () => reject(this.cancelled(caller));
      sig.addEventListener("abort", stop, { once: true });
      p.then(resolve, reject).finally(() => sig.removeEventListener("abort", stop));
    });
  }

  /**
   * R247 (c): `false` when the library is being closed, switched or moved: from then on no answer, however late, is
   * written to the disk cache (reads go on, and the memory cache still serves). `true` again when it is in use.
   */
  setDiskCache(on: boolean): void {
    this.diskCache = on;
  }

  /**
   * FR-971 (R1152; R247 c): settles once every disk cache write begun before the call has ended, whatever its outcome.
   * Asked after `setDiskCache(false)`, before the library's lock is released or its folder copied. It waits for the
   * local disk only, never for a request, and has no time limit of its own.
   */
  async cacheWritesSettled(): Promise<void> {
    await Promise.all(this.cacheWrites);
  }

  /** Whether a disk cache write may begin or go on to its file: never once the client is stopped (it is not used again). */
  private mayWriteCache(): boolean {
    return this.diskCache && !this.stopped.signal.aborted;
  }

  private remember(name: string, e: CacheEntry, sensitive: boolean): void {
    const prior = this.memory.get(name);
    this.memory.delete(name);
    this.memory.set(name, { ...e, sensitive: sensitive || !!prior?.sensitive });
    if (this.memory.size > MEMORY_ENTRIES) this.memory.delete(this.memory.keys().next().value!);
  }

  /** True when `dir` exists as a real directory (not a symlink or anything else). */
  private async realDir(dir: string): Promise<boolean> {
    try {
      const st = await fsp.lstat(dir);
      return st.isDirectory() && !st.isSymbolicLink();
    } catch {
      return false;
    }
  }

  private async readCache(name: string): Promise<CacheEntry | undefined> {
    try {
      // Same rule as writing: never through a symlinked .cache or .cache/lookups.
      if (!(await this.realDir(join(this.cacheDir, ".."))) || !(await this.realDir(this.cacheDir))) return undefined;
      const e = JSON.parse(await fsp.readFile(join(this.cacheDir, `${name}.json`), "utf8")) as CacheEntry;
      if (e?.v !== 1 || typeof e.storedAt !== "number" || (e.status !== 200 && e.status !== 404)) return undefined;
      if (e.body !== null && typeof e.body !== "string") return undefined;
      return e;
    } catch {
      return undefined;
    }
  }

  /** Begins a disk cache write in the step it is asked, unless none may begin any more. Never rejects. */
  private async writeCache(name: string, e: CacheEntry): Promise<void> {
    if (!this.mayWriteCache()) return;
    const write = this.writeCacheFile(name, e);
    this.cacheWrites.add(write);
    await write;
    this.cacheWrites.delete(write);
  }

  private async writeCacheFile(name: string, e: CacheEntry): Promise<void> {
    try {
      const parent = join(this.cacheDir, "..");
      if (this.rootExisted) {
        // Never above `.cache`: a library folder that is gone is not made again (R247 c).
        await fsp.mkdir(parent, { mode: 0o700 }).catch((err: NodeJS.ErrnoException) => {
          if (err.code !== "EEXIST") throw err;
        });
      } else {
        // Reached only by a client made for a folder that did not exist yet: in practice the library's own tests (and
        // tools that make a client before its folder). The service always makes its client for an open library, whose
        // folder exists, so it takes the branch above (R247 c, m4).
        await fsp.mkdir(parent, { recursive: true, mode: 0o700 });
      }
      if (!(await this.realDir(parent))) return;
      await fsp.mkdir(this.cacheDir, { mode: 0o700 }).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== "EEXIST") throw err;
      });
      // Never chmod or write through a symlink planted in place of the cache directory.
      if (!(await this.realDir(this.cacheDir))) return;
      if (process.platform !== "win32") await fsp.chmod(this.cacheDir, 0o700);
      if (!this.mayWriteCache()) return;
      await writeFileAtomic(join(this.cacheDir, `${name}.json`), JSON.stringify(e), { mode: 0o600 });
    } catch {
      // The cache is an optimisation: a read-only or full disk only costs a repeat lookup.
    }
  }

  /**
   * THE one place that decides a key (R290 a): for an https address on its default port, with no user name, whose
   * host is in KEYED_HOSTS, the request's own key when one is given and bound to that host (a key given for another
   * host gives none), else `keyFor(host)` — asked for api.openalex.org only (R298 b: elicit.com takes only a request's
   * own key); a key that is not of KEY_SHAPE is never sent. Undefined for every other address.
   */
  private keyFor(u: URL, own?: { host: string; value: string }): string | undefined {
    if (u.protocol !== "https:" || u.port !== "" || u.username !== "" || u.password !== "" || !KEYED_HOSTS.has(u.hostname)) return undefined;
    let key: string | undefined;
    if (own) key = own.host === u.hostname ? own.value : undefined;
    else if (u.hostname !== KEY_FOR_HOST) key = undefined;
    else {
      try {
        key = this.keyForHost?.(u.hostname);
      } catch {
        key = undefined;
      }
    }
    return typeof key === "string" && KEY_SHAPE.test(key) ? key : undefined;
  }

  /**
   * A digest of the key the next request to `host` would carry ("" without one): it tells keys apart for the pause of
   * OpenAlex's daily allowance (A2, R290 h) and is never the key. Held in memory only, by whoever asks.
   */
  keyTag(host: string): string {
    let u: URL;
    try {
      u = new URL(`https://${host}/`);
    } catch {
      return "";
    }
    const key = this.keyFor(u);
    return key ? createHash("sha256").update(`ao-key-tag\u0000${key}`).digest("hex").slice(0, 32) : "";
  }

  /** The User-Agent of a request to `host`: the default, or with `mailto:` when that host has a well-formed e-mail. */
  private userAgentFor(host: string): { ua: string; email?: string } {
    let email: string | undefined;
    try {
      email = this.contactEmailFor?.(host)?.trim();
    } catch {
      email = undefined;
    }
    return email && email.length <= 254 && EMAIL_RE.test(email) ? { ua: `AlexandrineOxiana/${VERSION} (+${PROJECT_URL}; mailto:${email})`, email } : { ua: USER_AGENT };
  }

  /**
   * One POST of a JSON body (F12: Elicit's search), its answer parsed: `{ status: 200, json }`. Never cached, never
   * retried, never redirected (any 3xx is refused), bounded as every answer (5 MB) and in time (`timeoutMs`, the wait
   * for a place included). Any other status is a LookupHttpError with that status (a 429's allowance numbers on it as
   * for a GET, `final`); `onRefusal` sees the start of its body first. In test mode with recorded answers nothing is
   * fetched: the call fails (there are no recorded POST answers).
   */
  async postJson(url: string, body: unknown, opts: PostOptions = {}): Promise<{ status: 200; json: unknown }> {
    if (this.recorded) throw new LookupHttpError("No recorded answer for this lookup (test mode: nothing is fetched)");
    const u = new URL(url);
    // A POST carries only its own key: `keyFor(host)` is never asked for it.
    const key = this.keyFor(u, opts.key ?? { host: "", value: "" });
    this.assertOpen();
    const limit = AbortSignal.timeout(opts.timeoutMs ?? this.attemptTimeoutMs);
    const halt = this.halt();
    const signal = AbortSignal.any([...(opts.signal ? [opts.signal] : []), limit, halt]);
    const payload = JSON.stringify(body);
    let giveBack: (() => void) | undefined;
    let slot: ((sent: boolean) => void) | undefined;
    let given = false;
    try {
      const waited = (async () => {
        const g = await this.hold(u.hostname);
        if (given) g(); // the call was given up while it waited: the place goes straight back
        else giveBack = g;
        // FR-768: a call given up while it waits for its slot gives it back (not slept for, not moved on).
        const s = await this.throttle(u.hostname, signal);
        if (given) s(false);
        else slot = s;
      })();
      await Promise.race([
        waited,
        new Promise<never>((_, reject) => {
          if (signal.aborted) reject(new Error("aborted"));
          signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        }),
      ]);
      // FR-764: a stop or the limit that came in the turns since the wait ended keeps the request from the network
      // (undici hands a request whose signal is already aborted to the dispatcher all the same).
      if (signal.aborted) throw new Error("aborted");
      slot?.(true);
      const res = await request(u, {
        method: "POST",
        headers: {
          // A POST carries no contact e-mail, whatever `contactEmailFor` says (Elicit receives the typed words only).
          "user-agent": USER_AGENT,
          accept: "application/json",
          "content-type": "application/json",
          ...(key ? { authorization: `Bearer ${key}` } : {}),
        },
        body: payload,
        dispatcher: this.dispatcher,
        signal,
        headersTimeout: this.timeoutMs,
        bodyTimeout: this.timeoutMs,
      });
      const header = (n: string) => {
        const v = res.headers[n];
        return Array.isArray(v) ? v[0] : v;
      };
      if (res.statusCode !== 200) {
        const start = await readStart(res.body, RATE_LIMIT_BODY_BYTES);
        try {
          opts.onRefusal?.(res.statusCode, start);
        } catch {
          // the caller's decision never breaks the call
        }
        if (res.statusCode >= 300 && res.statusCode < 400) throw new LookupHttpError("The service redirected; a request to it is never redirected", res.statusCode);
        if (res.statusCode === 429) {
          const remaining = wholeNumber(header("x-ratelimit-remaining"));
          const reset = wholeNumber(header("x-ratelimit-reset"));
          throw new LookupHttpError("The service answered HTTP 429", 429, { ...(remaining !== undefined ? { remaining } : {}), ...(reset !== undefined ? { reset } : {}), final: true });
        }
        throw new LookupHttpError(`The service answered HTTP ${res.statusCode}`, res.statusCode);
      }
      const text = await readBounded(res.body);
      try {
        return { status: 200, json: JSON.parse(text) as unknown };
      } catch {
        throw new LookupHttpError("The service returned a response that is not JSON");
      }
    } catch (e) {
      if (e instanceof LookupHttpError) throw e;
      if (halt.aborted) throw new LookupCancelledError(); // the library is being closed (R546 2, 3)
      // Nothing of the library's own words: they could hold the address or the request.
      throw new LookupHttpError(signal.aborted ? "The service did not answer in time" : "The service could not be reached");
    } finally {
      given = true;
      slot?.(false); // not sent: the slot is given back (once sent, this does nothing)
      giveBack?.();
    }
  }

  /**
   * Waits for the host's next free slot; slots are handed out in call order. Resolves with the slot's settling, which the
   * caller calls at once: `true` when its request leaves now (the host's next slot is then one gap away), `false` when
   * it does not (FR-753 2: left out at the last check before sending; the client stopped, closing, or the caller
   * stopped). The next caller's turn begins only once this one is settled. FR-768 (R641 A2): a slot not used is given
   * back — the next slot is not moved, and a turn whose caller has already stopped does not sleep either. Pacing itself
   * is never skipped: every request that leaves waits for the slot the last one that left set.
   */
  private async throttle(host: string, caller?: AbortSignal, rate = this.rates[host] ?? DEFAULT_RATE): Promise<(sent: boolean) => void> {
    const prev = this.hostQueue.get(host) ?? Promise.resolve();
    let next!: () => void;
    this.hostQueue.set(host, new Promise<void>((r) => (next = r)));
    let settled = false;
    const settle = (sent: boolean) => {
      if (settled) return;
      settled = true;
      if (sent) this.nextSlot.set(host, this.clock() + 1000 / rate);
      next();
    };
    const turn = prev.then(async () => {
      if (this.halt(caller).aborted) return settle(false); // stopped while queued: no sleep, the slot stays
      const wait = (this.nextSlot.get(host) ?? 0) - this.clock();
      if (wait > 0) await this.sleep(wait);
    });
    try {
      await this.untilClosing(turn, caller);
    } catch (e) {
      // The caller stopped (or the wait failed): its turn, once it has come and gone, gives the slot back.
      void turn.then(
        () => settle(false),
        () => settle(false),
      );
      throw e;
    }
    return settle;
  }

  /**
   * Holds one of the host's places, waiting first in, first out when all are taken; the returned
   * function gives it back. A place given back goes straight to the longest waiter (the count of
   * open places does not drop in between), so a newcomer can never overtake a waiter.
   */
  private async hold(host: string, caller?: AbortSignal): Promise<() => void> {
    const limit = this.concurrency[host];
    if (limit === undefined || !(limit >= 1)) return () => {};
    const queue = this.waiting.get(host) ?? [];
    this.waiting.set(host, queue);
    if ((this.open.get(host) ?? 0) < limit && queue.length === 0) this.open.set(host, (this.open.get(host) ?? 0) + 1);
    else {
      // Resolved with the place already counted as ours. A wait the library's closing cuts short leaves the line, so no
      // place is ever handed to a caller that has gone (R546 2).
      const sig = this.halt(caller);
      this.assertOpen(caller);
      await new Promise<void>((r, reject) => {
        const leave = () => {
          const i = queue.indexOf(granted);
          if (i >= 0) {
            queue.splice(i, 1);
            reject(this.cancelled(caller));
          }
        };
        const granted = () => {
          sig.removeEventListener("abort", leave);
          r();
        };
        queue.push(granted);
        sig.addEventListener("abort", leave, { once: true });
      });
    }
    let given = false;
    return () => {
      if (given) return;
      given = true;
      const next = queue.shift();
      if (next) next();
      else this.open.set(host, (this.open.get(host) ?? 1) - 1);
    };
  }

  /** Records "not before now + ms" (at most an hour) for `host`, keeping a later time already held; returns the time held. */
  private holdHost(host: string, ms: number): number {
    const t = Math.max(this.notBefore.get(host) ?? 0, this.clock() + Math.min(Math.max(0, ms), MAX_HOLD_MS));
    this.notBefore.set(host, t);
    this.holdsSet.set(host, (this.holdsSet.get(host) ?? 0) + 1);
    return t;
  }

  /** R556 (2) ii: throws LookupLeftOutError while `host`'s "not before" has not passed. */
  private leftOutIfHeld(host: string): void {
    const t = this.notBefore.get(host);
    if (t !== undefined && this.clock() < t) throw new LookupLeftOutError(host, t);
  }

  private retryDelay(attempt: number, retryAfter: string | undefined): number {
    const ms = retryAfterMs(retryAfter, this.clock());
    if (ms !== undefined) return Math.min(ms, this.maxRetryAfterMs);
    return this.backoffMs * 2 ** attempt;
  }

  private async fetchWithRetries(
    url: string,
    final429?: (a: RateLimitAnswer) => boolean,
    query?: Readonly<Record<string, string>>,
    final5xx = false,
    leaveOut = false,
    onSend?: () => void,
    caller?: AbortSignal,
    rules: Pick<GetOptions, "silentOnce" | "refusedKeyFinal"> = {},
  ): Promise<{ status: 200 | 404; body: string | null; sent?: Record<string, string> }> {
    if (this.recorded) return this.recorded.answer(url);
    this.assertOpen(caller);
    const first = new URL(url);
    const host = first.hostname;
    // R556 (2) ii: within a host's "not before", a caller that does not wait is left out at once: nothing is sent.
    if (leaveOut) this.leftOutIfHeld(host);
    if (this.keyReady && first.hostname === KEY_FOR_HOST && this.keyForHost) {
      try {
        await this.keyReady(first.hostname);
      } catch {
        // The key could not be read: the request goes without it (never failing because of the key).
      }
    }
    const key = this.keyFor(first);
    const { ua, email } = this.userAgentFor(first.hostname);
    /** What was sent that an answer must not be cached with (an answer that echoes it is not kept). */
    const sent: Record<string, string> = { ...(key ? { key } : {}), ...(email ? { email } : {}) };
    const params = query ? Object.entries(query) : [];
    const target = params.length ? `${url}${url.includes("?") ? "&" : "?"}${params.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&")}` : url;
    let lastError: LookupHttpError | undefined;
    const send: { ua: string; key?: string; email?: string } = { ua, ...(key ? { key } : {}), ...(email ? { email } : {}) };
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      // R563 I1: before every retry too (a hold another call set meanwhile); and again just before the send, below. A
      // caller without the choice neither looks at nor waits for a hold (R563 I2).
      if (leaveOut && attempt > 0) this.leftOutIfHeld(host);
      let res: Awaited<ReturnType<HttpClient["fetchFollowingRedirects"]>> | undefined;
      try {
        res = await this.fetchFollowingRedirects(target, send, leaveOut, onSend, caller);
      } catch (e) {
        if (e instanceof LookupHttpError || e instanceof LookupLeftOutError) throw e; // refused redirect, oversized body, held: not retried
        // The library is being closed, or the caller stopped: a request in the air is abandoned and never sent again
        // (R546 2, FR-765).
        if (e instanceof LookupCancelledError || this.halt(caller).aborted) throw this.cancelled(caller);
        // The library's own words can hold the address it was asked; with a query (an e-mail), a key or a contact
        // e-mail they are not passed on.
        const why = params.length || key || email ? "" : `: ${e instanceof Error ? e.message : String(e)}`;
        lastError = new LookupHttpError(`The metadata service could not be reached${why}`);
        if (rules.silentOnce && isSilence(e)) throw new LookupSilentError(lastError.message);
      }
      if (res) {
        // R563 I2: a good answer clears the host's hold, whoever received it: the service is answering again. FR-753 (1):
        // only an answer whose request left after the hold was set (none set since it left); an earlier request's late
        // answer says nothing of the wait the service asked for since.
        if (res.status >= 200 && res.status < 300 && res.holdsAtSend === (this.holdsSet.get(host) ?? 0)) this.notBefore.delete(host);
        if (res.status === 200) return { status: 200, body: res.body, sent };
        if (res.status === 401 && send.key && !rules.refusedKeyFinal) {
          delete send.key; // FR-1050: once more without it (a second 401 ends the lookup below)
          attempt--;
          continue;
        }
        if (res.status === 404 || res.status === 410) return { status: 404, body: null, sent };
        // R556 (2) i, R563 I1: a 429 (a minute when it names no time), or a 503 that asks for a wait, sets the host's
        // hold, whoever received it; a call with the choice is then left out at once, any other goes on as before.
        const holdMs = holdAskedMs(res.status, res.retryAfter, this.clock());
        // FR-1039: a 429 the caller judges final (OpenAlex's day spent) is told to every caller as that, so that it can
        // pause its searches.
        const final = res.rateLimit !== undefined && final429?.(res.rateLimit) === true;
        if (holdMs !== undefined) {
          const t = this.holdHost(host, holdMs);
          if (leaveOut && !final) throw new LookupLeftOutError(host, t);
        }
        if (res.status === 429 && res.rateLimit) {
          // The answer (body included) is shown to the caller's decision and then dropped: only
          // the parsed numbers and the decision stay on the error.
          const { remaining, reset } = res.rateLimit;
          lastError = new LookupHttpError(`The metadata service answered HTTP 429`, 429, {
            ...(remaining !== undefined ? { remaining } : {}),
            ...(reset !== undefined ? { reset } : {}),
            final,
          });
          withRetryAfter(lastError, res.retryAfter);
          if (final) throw lastError;
        } else {
          lastError = new LookupHttpError(`The metadata service answered HTTP ${res.status}`, res.status);
          withRetryAfter(lastError, res.retryAfter);
          if (res.status < 500 || final5xx) throw lastError;
        }
      }
      // The wait before asking again (a Retry-After, a back-off) is cut short when the library is being closed; that
      // ends the lookup: nothing is asked again sooner than the service allows (R411, R546 2).
      if (attempt < this.maxRetries) await this.untilClosing(this.sleep(this.retryDelay(attempt, res?.retryAfter)), caller);
    }
    throw lastError!;
  }

  /**
   * One attempt; its deadline starts once the first rate-limit slot is granted (queueing is not
   * counted). Each hop holds one of its host's concurrency places until its body has been read.
   */
  private async fetchFollowingRedirects(
    url: string,
    send: { ua: string; key?: string; email?: string },
    leaveOut = false,
    onSend?: () => void,
    caller?: AbortSignal,
  ): Promise<{ status: number; body: string | null; retryAfter?: string; rateLimit?: RateLimitAnswer; holdsAtSend: number }> {
    let current = new URL(url);
    let signal: AbortSignal | undefined;
    /** FR-753 (1): the host's count of holds set when the last hop's request left. */
    let holdsAtSend = 0;
    for (let hop = 0; ; hop++) {
      // FR-1039: a search waits for its own turn first, before it takes a place or a slot of the host: no DOI waits for it.
      const turn = isCrossrefSearch(current) ? await this.throttle("api.crossref.org/works", caller, CROSSREF_SEARCH_RATE[send.email ? "withEmail" : "alone"]) : undefined;
      let giveBack: (() => void) | undefined;
      try {
        giveBack = await this.hold(current.hostname, caller);
        const slot = await this.throttle(current.hostname, caller);
        try {
          // R563 I1: a call with the choice looks at the hold immediately before it sends (another call may have set it
          // while this one waited for its place or its slot).
          if (leaveOut) this.leftOutIfHeld(current.hostname);
          // FR-764, FR-765: nothing is handed to the network once the client is stopped, the session is closing or the
          // caller has stopped — looked at right before every request, each redirect hop included.
          this.assertOpen(caller);
        } catch (e) {
          slot(false); // FR-753 (2): nothing is sent, so the slot is given back
          throw e;
        }
        slot(true);
        turn?.(true);
        holdsAtSend = this.holdsSet.get(current.hostname) ?? 0;
        if (!signal) {
          signal = AbortSignal.any([AbortSignal.timeout(this.attemptTimeoutMs), this.halt(caller)]);
        }
        onSend?.();
        const res = await request(current, {
          method: "GET",
          headers: {
            "user-agent": send.ua,
            accept: "application/json, application/xml;q=0.9, */*;q=0.1",
            ...(send.key ? { authorization: `Bearer ${send.key}` } : {}),
          },
          dispatcher: this.dispatcher,
          signal,
          headersTimeout: this.timeoutMs,
          bodyTimeout: this.timeoutMs,
        });
        const header = (n: string) => {
          const v = res.headers[n];
          return Array.isArray(v) ? v[0] : v;
        };
        if (res.statusCode >= 300 && res.statusCode < 400 && res.statusCode !== 304) {
          await res.body.dump();
          // A request that carries a key is never redirected, the same site included (R290 a).
          if (send.key) throw new LookupHttpError("The metadata service redirected a request that carries a key; not followed", res.statusCode);
          const loc = header("location");
          if (!loc || hop >= MAX_REDIRECTS) throw new LookupHttpError("The metadata service redirected too often", res.statusCode);
          const next = new URL(loc, current);
          if (next.origin !== current.origin) throw new LookupHttpError("The metadata service redirected to another site; not followed", res.statusCode);
          current = next;
          continue;
        }
        if (res.statusCode === 429) {
          const remaining = wholeNumber(header("x-ratelimit-remaining"));
          const reset = wholeNumber(header("x-ratelimit-reset"));
          const retryAfter = header("retry-after")?.slice(0, 100);
          const body = await readStart(res.body, RATE_LIMIT_BODY_BYTES);
          const rateLimit: RateLimitAnswer = {
            ...(remaining !== undefined ? { remaining } : {}),
            ...(reset !== undefined ? { reset } : {}),
            ...(retryAfter !== undefined ? { retryAfter } : {}),
            body,
          };
          return { status: 429, body: null, retryAfter, rateLimit, holdsAtSend };
        }
        if (res.statusCode !== 200) {
          await res.body.dump();
          return { status: res.statusCode, body: null, retryAfter: header("retry-after"), holdsAtSend };
        }
        return { status: 200, body: await readBounded(res.body), holdsAtSend };
      } finally {
        turn?.(false); // not sent: given back (once sent, this does nothing)
        giveBack?.();
      }
    }
  }
}

/**
 * True when `body` holds a value of the private query, as sent or percent-encoded, in any letter case, in the body as
 * received or with its `\uXXXX` escapes decoded (R261).
 */
function echoesQuery(body: string, query: Readonly<Record<string, string>> | undefined): boolean {
  if (!query) return false;
  const lower = body.toLowerCase();
  const decoded = body.replace(/\\u([0-9a-fA-F]{4})/gu, (_m, h: string) => String.fromCharCode(parseInt(h, 16))).toLowerCase();
  return Object.values(query).some((v) => {
    if (v.length === 0) return false;
    const want = v.toLowerCase();
    const enc = encodeURIComponent(v).toLowerCase();
    return lower.includes(want) || lower.includes(enc) || decoded.includes(want) || decoded.includes(enc);
  });
}

/**
 * A Retry-After (or Backoff) header — seconds or an HTTP date — in milliseconds from `now`; undefined when absent or
 * unreadable. Seconds with a fraction, which Zotero's server can send ("12.5"), count as the next whole second (FR-1021).
 */
export function retryAfterMs(value: string | undefined, now: number): number | undefined {
  if (value === undefined) return undefined;
  const v = value.trim();
  if (/^\d{1,10}(?:\.\d+)?$/.test(v)) return Math.ceil(Number(v)) * 1000;
  const t = Date.parse(v);
  return Number.isNaN(t) ? undefined : Math.max(0, t - now);
}

/** An HTTP date as RFC 9110 5.6.7 allows it (IMF-fixdate, RFC 850, asctime); anything else is not read as a date. */
const HTTP_DATE =
  /^(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT|[A-Z][a-z]+day, \d{2}-[A-Z][a-z]{2}-\d{2} \d{2}:\d{2}:\d{2} GMT|(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) [A-Z][a-z]{2} [ \d]\d \d{2}:\d{2}:\d{2} \d{4})$/u;

/**
 * Decision 31 (b), R563 M1: how long a host is held after an answer, or undefined for no hold. A 429 holds: a usable
 * positive Retry-After (whole seconds or an HTTP date in the future) is honoured, anything else (absent, unreadable,
 * zero, negative, a past date) counts as one minute. A 503 holds only when it asks for a usable positive wait; a 503
 * with none takes today's failure path. The hour's cut is `holdHost`'s. The waits of a caller that waits stay
 * `retryAfterMs`'s (R563 I2): this rule is the hold's only.
 */
export function holdAskedMs(status: number, value: string | undefined, now: number): number | undefined {
  if (status !== 429 && status !== 503) return undefined;
  const v = value?.trim();
  const asked = v === undefined ? undefined : /^\d{1,10}$/u.test(v) ? Number(v) * 1000 : HTTP_DATE.test(v) ? Date.parse(v) - now : undefined;
  const usable = asked !== undefined && Number.isFinite(asked) && asked > 0 ? asked : undefined;
  return status === 429 ? (usable ?? UNNAMED_WAIT_MS) : usable;
}

/** The first `max` bytes of a body (as text); the rest is not read. Never throws. */
async function readStart(body: AsyncIterable<Buffer | Uint8Array> & { destroy?: (e?: Error) => void }, max: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const c of body) {
      chunks.push(Buffer.from(c));
      size += c.length;
      if (size >= max) {
        body.destroy?.();
        break;
      }
    }
  } catch {
    // A body that breaks off is read as far as it came.
  }
  return Buffer.concat(chunks).subarray(0, max).toString("utf8");
}

async function readBounded(body: AsyncIterable<Buffer | Uint8Array> & { destroy?: (e?: Error) => void }): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of body) {
    size += c.length;
    if (size > MAX_BODY_BYTES) {
      body.destroy?.();
      throw new LookupTooLargeError("The metadata service's response is too large");
    }
    chunks.push(Buffer.from(c));
  }
  return Buffer.concat(chunks).toString("utf8");
}
