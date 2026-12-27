import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createBulkImport } from "../import/bulk/index.js";
import { bibtexAdapter } from "../import/refman.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { DEFAULT_GOVERNANCE, findDuplicate, newId, primary, type Project, type SourceDraft } from "@ao/core";
import { Dispatcher, MockAgent, getGlobalDispatcher, setGlobalDispatcher } from "undici";
import { buildPdf } from "../../../../tests/fixtures/generate.mjs";
import { crossrefSearchAnswer } from "../../tests/crossref-double.js";
import { activeTemp } from "../tmp-registry.js";
import { ownTempPlace, type OwnTempPlace } from "../working-copies-testing.js";
import { FIND_HELD_MAX, holdMismatchedFile, readReviewEntries, resolveHeldFile } from "../repo/review.js";
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { Deps } from "../deps.js";
import { createLibrary, openLibrary, type Library } from "../library.js";
import { KeyRing } from "../crypto/keys.js";
import { IndexHandle, createIndexSink } from "../index/index.js";
import { findSourceBy } from "../index/db.js";
import { HttpClient, type HttpClientOptions } from "../lookup/http.js";
import { LOOKUP_FIXTURES_ENV, recordedLookupsFromEnv } from "../lookup/recorded.js";
import { serialStore } from "../import/project-queue.js";
import { InvalidInputError, NotFoundError, ReadOnlyLibraryError } from "../repo/errors.js";
import { addCapturedOriginal, recoveryPendingProjects, repoLibrary, type Repo } from "../repo/repo.js";
import type { RepoCore } from "../repo/state.js";
import { SimulatedCrash, openTestRepo, seams } from "../repo/testing.js";
import { parseReference } from "./reference.js";
import { decideMatch, openAlexSearchUrl, scoreCandidate, searchWorks } from "./search.js";
import { FindQueueFullError, appendFindEntries, readFindQueue } from "./queue-store.js";
import {
  FIND_CONCURRENCY,
  FIND_ENTRY_KEY,
  FIND_LOOKUP_TIMEOUT_MS,
  FIND_RETRY_DELAYS_MS,
  FIND_SETTINGS_TIMEOUT_MS,
  FIND_STOP_SETTLE_MS,
  FIND_TOOL,
  FIND_INDEX_WAIT_MS,
  FIND_DOWNLOAD_TIMEOUT_MS,
  FIND_SOURCE_WATCH_MS,
  cleanAcquiredAddress,
  FindAlreadyAddedError,
  FindEntryStateError,
  FindIndexNotReadyError,
  FindNoAuthorError,
  FindUnknownOptionError,
  FindProjectStoppedError,
  FindRunnerClosedError,
  FindLibraryRefusedError,
  createFindRunner,
  libraryChancesOf,
  offerLeavesAChoice,
  runnerSeams,
  type FindRunner,
  type FindRunnerDeps,
  type HandedFile,
} from "./runner.js";
import { DEFAULT_SEARCH_SETTINGS, FIND_QUEUE_MAX, type FindEntry, type FindState, type SearchSettings } from "./types.js";
import { SEARCH_SOURCES_FILE, readSearchSettings, writeSearchSettings } from "./settings.js";
import { FIND_LIBRARY_TEXT, FIND_LINK_TEXT, FIND_REASON_TEXT, FIND_STOPPED_TEXT, HELD_FILE_LOOKS_RIGHT_TEXT, LIBRARY_FILE_MAX_BYTES, LIBRARY_PAUSE_MS, LIBRARY_TICKET_MS, libraryReadyIn } from "@ao/shared";
import type { LibraryAccess } from "./where.js";
import { checkFileAgainstRecord } from "./file-check.js";

// R338 h: the file check can be held by a test (a check that never ends); the real one otherwise (`mockReset`
// restores it).
vi.mock("./file-check.js", async (orig) => {
  const m = await orig<typeof import("./file-check.js")>();
  return { ...m, checkFileAgainstRecord: vi.fn(m.checkFileAgainstRecord) };
});

// ---------------------------------------------------------------------------------------------------------------
// The world: a library with an index, made-up search services, a fake clock and fake timers.

const NOW = Date.parse("2026-11-13T10:00:00.000Z");
/** OpenAlex's refusals (429) as its published request code builds them: headers and body (see the file). */
const OA_429 = JSON.parse(readFileSync(new URL("../../tests/fixtures/find/openalex-429s-handbuilt.json", import.meta.url), "utf8")) as Record<
  "daily" | "firstDollar",
  { headers: Record<string, string>; body: unknown }
>;
const GOV = (extra = "") => `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
processing:
  metadata_lookup: [crossref, openalex]
${extra}`;

let tmp: string;
/** The test's own temporary place: an encrypted project's work folder lies in the private folder in it (FR-826). */
let temp: OwnTempPlace;
let lib: Library;
let ring: KeyRing;
let handle: IndexHandle;
let repo: Repo;
let agent: MockAgent;
let gated: Gated;
let http: HttpClient;
/** Every lookup client the tests of this file make (`lookupClient`), those replaced since too. */
let clients: HttpClient[];
let timers: FakeTimers;
let runners: FindRunner[];
let notes: string[];
let changes: Array<{ projectId: string; entryId: string; state: FindState }>;
let settings: SearchSettings;
/** What `deps.settings()` does (default: answers `settings`). */
let settingsFn: () => Promise<SearchSettings>;
let everything: boolean;
/** What `deps.checkEverything()` does (default: answers `everything`). */
let everythingFn: () => boolean;
/** Every search request: the service and the words it was sent. */
let asked: Array<{ service: "crossref" | "openalex"; text: string }>;
/** What each service answers for a text (default: nothing found). */
let answers: Map<string, { crossref?: unknown; openalex?: unknown }>;

class FakeTimers {
  now = NOW;
  private seq = 0;
  readonly pending = new Map<number, { fn: () => void; at: number }>();
  setTimeout = (fn: () => void, ms: number): unknown => {
    const id = ++this.seq;
    this.pending.set(id, { fn, at: this.now + ms });
    return id;
  };
  clearTimeout = (h: unknown): void => {
    this.pending.delete(h as number);
  };
  advance(ms: number): void {
    this.now += ms;
    for (const [id, t] of [...this.pending].sort((a, b) => a[1].at - b[1].at)) {
      if (t.at > this.now) continue;
      this.pending.delete(id);
      t.fn();
    }
  }
}

/** A dispatcher that holds requests for a text until released (a service that answers late), then asks the mock. */
class Gated extends Dispatcher {
  private readonly holds = new Map<string, Promise<void>>();
  /** Every request as it was sent (before any hold). */
  readonly sent: Array<{ service: "crossref" | "openalex"; text: string }> = [];
  constructor(private readonly inner: MockAgent) {
    super();
  }
  /** Holds the requests for `text` (to one service, or to both) until the returned function is called. */
  hold(text: string, service?: "crossref" | "openalex"): () => void {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const keys = service ? [`${service}|${text}`] : [`crossref|${text}`, `openalex|${text}`];
    for (const k of keys) this.holds.set(k, gate);
    return () => {
      release();
      for (const k of keys) this.holds.delete(k);
    };
  }
  override dispatch(opts: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandler): boolean {
    const service = String(opts.origin).includes("crossref") ? "crossref" : "openalex";
    const text = textOf(String(opts.path)) ?? "";
    // `sent` is the works searches (F4's tests count them); F8's requests (people, a person's works, one work) are kept apart.
    if (isWorksSearch(String(opts.path))) this.sent.push({ service, text });
    else sentF8.push(String(opts.path));
    const gate = this.holds.get(`${service}|${text}`);
    if (!gate) return this.inner.dispatch(opts, handler);
    void gate.then(() => this.inner.dispatch(opts, handler));
    return true;
  }
  override close(): Promise<void> {
    return this.inner.close();
  }
  override destroy(): Promise<void> {
    return this.inner.destroy();
  }
}

function textOf(path: string): string | undefined {
  const q = new URL(`https://x${path}`).searchParams;
  return q.get("query.bibliographic") ?? q.get("search") ?? undefined;
}
const isWorksSearch = (path: string) => path.startsWith("/works?") && !path.includes("filter=");

// Task F8: OpenAlex's people, a person's works and single works (made-up answers), and every such request.
/** What the people search answers per typed text (default: nobody); "fail" or "budget" as for the works search. */
let peopleAnswers: Map<string, unknown>;
/** A person's works (all of them, newest first; the mock pages them by 100), per person id. */
let personWorks: Map<string, unknown[]>;
/** A page that fails or meets the spent allowance: `${personId}:${page}`. */
let worksTrouble: Map<string, "fail" | "budget">;
/** Single works by id (default: 404); "fail" for a 503. */
let singleWorks: Map<string, unknown>;
let askedPeople: string[];
let askedWorks: Array<{ id: string; page: number }>;
let askedSingle: string[];
/** Every F8 request path as sent (before any hold). */
let sentF8: string[] = [];

/** FR-1151: how long the computer slept, by the clock that only goes forward. */
let slept = 0;
const mkDeps = (): Deps => ({
  clock: () => new Date(NOW),
  deviceId: "dev-A",
  hostname: "host-A",
  pid: process.pid,
  isPidAlive: () => true,
  appConfigDir: join(tmp, "config"),
  settleMs: 0,
  setInterval: () => ({}),
  clearInterval: () => {},
  monotonic: () => performance.now() + slept,
});
const repoFor = (l: Library = lib): Promise<Repo> =>
  // The repository's clock (the lookups' clock too: OpenAlex's pause) follows the fake timers.
  openTestRepo(l, ring, { tz: "UTC", actor: "tester", scryptN: 2 ** 10, clock: () => new Date(timers.now), index: createIndexSink(handle, { root: l.root, keyRing: ring }) });
const coreOf = (r: Repo = repo) => (r as unknown as { core: RepoCore }).core;

function lookupClient(o: HttpClientOptions): HttpClient {
  const client = new HttpClient(o);
  clients.push(client);
  return client;
}
/**
 * FR-968: the lookup clients write no more to their disk cache: none begins a write, and those begun have ended. One
 * that lands while the folder is being deleted leaves it "not empty" and fails the test (R1142). No pause, and no second
 * try of the deletion: either would hide that.
 */
async function endCacheWrites(): Promise<void> {
  for (const c of clients) c.setDiskCache(false);
  await Promise.all(clients.map((c) => c.cacheWritesSettled()));
}

function mockServices(): void {
  agent = new MockAgent();
  agent.disableNetConnect();
  const json = (body: unknown) => ({ statusCode: 200, data: JSON.stringify(body), responseOptions: { headers: { "content-type": "application/json" } } });
  const refused = (r: { headers: Record<string, string>; body: unknown }) => ({ statusCode: 429, data: JSON.stringify(r.body), responseOptions: { headers: r.headers } });
  const BUDGET = refused(OA_429.daily);
  const oa = agent.get("https://api.openalex.org");
  oa.intercept({ path: (p: string) => p.startsWith("/authors?"), method: "GET" })
    .reply((o) => {
      const text = textOf(String(o.path)) ?? "";
      askedPeople.push(text);
      const a = peopleAnswers.get(text);
      if (a === "fail") return { statusCode: 503, data: "unavailable" };
      if (a === "budget") return BUDGET;
      return json(a ?? { meta: { count: 0, page: 1, per_page: 20 }, results: [] });
    })
    .persist();
  oa.intercept({ path: (p: string) => p.startsWith("/works?") && p.includes("filter="), method: "GET" })
    .reply((o) => {
      const q = new URL(`https://x${String(o.path)}`).searchParams;
      const id = /authorships\.author\.id:(A\d+)/u.exec(q.get("filter") ?? "")?.[1] ?? "";
      const n = Number(q.get("page"));
      askedWorks.push({ id, page: n });
      const trouble = worksTrouble.get(`${id}:${n}`);
      if (trouble === "fail") return { statusCode: 503, data: "unavailable" };
      if (trouble === "budget") return BUDGET;
      const all = personWorks.get(id) ?? [];
      return json({ meta: { count: all.length, page: n, per_page: 100 }, results: all.slice((n - 1) * 100, n * 100) });
    })
    .persist();
  oa.intercept({ path: (p: string) => /^\/works\/W\d+$/u.test(p), method: "GET" })
    .reply((o) => {
      const id = String(o.path).slice("/works/".length);
      askedSingle.push(id);
      const w = singleWorks.get(id);
      if (w === "fail") return { statusCode: 503, data: "unavailable" };
      if (w === "budget") return BUDGET;
      return w ? json(w) : { statusCode: 404, data: JSON.stringify({ error: "not found" }) };
    })
    .persist();
  for (const service of ["crossref", "openalex"] as const) {
    agent
      .get(service === "crossref" ? "https://api.crossref.org" : "https://api.openalex.org")
      .intercept({ path: (p: string) => isWorksSearch(p), method: "GET" })
      .reply((o) => {
        const text = textOf(String(o.path)) ?? "";
        asked.push({ service, text });
        const a = answers.get(text)?.[service];
        if (a === "fail") return { statusCode: 503, data: "unavailable" };
        // FR-765: a same-site redirect (followed by the client) to the search for "<text> onward".
        if (a === "moved") return { statusCode: 302, data: "", responseOptions: { headers: { location: `/works?search=${encodeURIComponent(`${text} onward`)}` } } };
        // OpenAlex's free daily allowance is spent (F2 pauses OpenAlex for as long as the answer says: until 00:27 UTC).
        if (a === "budget") return BUDGET;
        // FR-1039: a new OpenAlex account's pace: refused once with a short wait, then the service has nothing.
        if (a === "pace") {
          answers.set(text, { ...answers.get(text), [service]: undefined });
          return refused(OA_429.firstDollar);
        }
        const body = a ?? (service === "crossref" ? cr() : OA_EMPTY);
        // FR-1038: Crossref gives only the fields asked for, and refuses a name it does not know.
        const said = service === "crossref" ? crossrefSearchAnswer(String(o.path), body) : { statusCode: 200, data: JSON.stringify(body) };
        return { ...said, responseOptions: { headers: { "content-type": "application/json" } } };
      })
      .persist();
  }
  gated = new Gated(agent);
  let httpNow = NOW;
  http = lookupClient({
    libraryRoot: lib.root,
    dispatcher: gated,
    // The client's clock moves with the fake timers too (its own waits add to it).
    clock: () => httpNow + (timers.now - NOW),
    sleep: async (ms) => {
      httpNow += ms;
    },
    env: {},
    maxRetries: 0,
  });
}

beforeEach(async () => {
  slept = 0;
  tmp = await mkdtemp(join(tmpdir(), "ao-find-runner-"));
  temp = ownTempPlace(tmp);
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", mkDeps());
  handle = new IndexHandle(lib.root);
  timers = new FakeTimers();
  repo = await repoFor();
  runners = [];
  clients = [];
  notes = [];
  changes = [];
  asked = [];
  answers = new Map();
  peopleAnswers = new Map();
  personWorks = new Map();
  worksTrouble = new Map();
  singleWorks = new Map();
  askedPeople = [];
  askedWorks = [];
  askedSingle = [];
  sentF8 = [];
  // The record part (F4, F8) is tested with every free-copy service off (F11 tests the copy part with its own settings).
  settings = { ...DEFAULT_SEARCH_SETTINGS, copies: DEFAULT_SEARCH_SETTINGS.copies!.map((c) => ({ ...c, on: false })) };
  settingsFn = async () => settings;
  everythingFn = () => everything;
  everything = false;
  mockServices();
});
afterEach(async () => {
  for (const r of runners) await r.stopAll();
  await endCacheWrites();
  seams.crashAt = undefined;
  seams.failAuditAppendFor = undefined;
  seams.failUndo = undefined;
  runnerSeams.beforeCreate = undefined;
  runnerSeams.afterCreate = undefined;
  runnerSeams.inAct = undefined;
  runnerSeams.inCreate = undefined;
  await agent.close();
  handle.close();
  await lib.close();
  ring.clear();
  temp.restore();
  await rm(tmp, { recursive: true, force: true });
});

function runner(extra: Partial<FindRunnerDeps> = {}): FindRunner {
  const r = createFindRunner({
    repo,
    index: handle.db,
    http,
    settings: () => settingsFn(),
    checkEverything: () => everythingFn(),
    now: () => new Date(timers.now),
    onChange: (e) => changes.push(e),
    timers,
    debug: (n) => notes.push(n),
    ...extra,
  });
  runners.push(r);
  return r;
}

const project = async (o: { encrypted?: boolean; gov?: string; name?: string } = {}): Promise<Project> =>
  (
    await repo.createProject({
      name: o.name ?? `P${Math.random().toString(36).slice(2, 7)}`,
      governanceYaml: o.gov ?? GOV(),
      encryption: o.encrypted ? { enabled: true, passphrase: "pw" } : { enabled: false },
    })
  ).project;

// Made-up works in the services' shapes (10.5555 is a test prefix; the people are invented).
type Work = { doi?: string; title: string; family: string; given?: string; year: number; type?: string; noContainer?: boolean; more?: Record<string, unknown> };
const crItem = (w: Work) => ({
  ...(w.doi ? { DOI: w.doi } : {}),
  type: w.type ?? "journal-article",
  title: [w.title],
  author: [{ given: w.given ?? "Mirabel", family: w.family }],
  issued: { "date-parts": [[w.year]] },
  ...(w.noContainer ? {} : { "container-title": ["Journal of Invented Studies"] }),
  ...w.more,
});
const cr = (...ws: Work[]) => ({ status: "ok", "message-type": "work-list", message: { "total-results": ws.length, items: ws.map(crItem) } });
const OA_EMPTY = { meta: { count: 0, page: 1, per_page: 5 }, results: [] };

const ZORBLATT: Work = { doi: "10.5555/ao.f4.zorblatt", title: "Zorblatt Grammar of Habitus", family: "Quillfeather", year: 1999 };
const LINE = "Quillfeather, Zorblatt Grammar of Habitus, 1999";
const LINE_2 = "Zorblatt Grammar of Habitus by Quillfeather 1999";
const know = (line: string, crossref: unknown, openalex?: unknown) => answers.set(parseReference(line)!.text, { crossref, ...(openalex !== undefined ? { openalex } : {}) });

const queue = (p: Project, r: Repo = repo) => readFindQueue(coreOf(r), p.id);
async function entryOf(p: Project, id: string, r: Repo = repo): Promise<FindEntry | undefined> {
  return (await queue(p, r)).get(id);
}
/** Real waiting for real file work (never for a delay of the runner: those run on the fake timers). */
async function until(what: () => Promise<boolean> | boolean, label = "condition"): Promise<void> {
  const end = Date.now() + 15_000;
  while (!(await what())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}
const FINAL: FindState[] = ["choose", "already", "maybe-duplicate", "record-complete", "not-found", "failed"];
const settled = (p: Project, id: string, r: Repo = repo) => until(async () => FINAL.includes((await entryOf(p, id, r))?.state ?? "looking-up"), "the entry to settle");
const sourcesOf = async (p: Project, r: Repo = repo) => Promise.all(r.listSourceIds(p.id).map((id) => r.getSource(p.id, id)));

async function everythingUnder(dir: string): Promise<string> {
  let out = "";
  for (const d of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const full = join(dir, d.name);
    out += d.name + "\n";
    if (d.isDirectory()) out += await everythingUnder(full);
    else out += (await readFile(full)).toString("latin1") + "\n";
  }
  return out;
}
const auditText = (p: Project) => everythingUnder(join(lib.root, p.folder, "audit"));
const txnMarkers = async () => (await readdir(join(lib.root, ".tmp")).catch(() => [] as string[])).filter((n) => /^txn-.*\.json$/u.test(n));

/** A source made in the project as another way in would make it (a drag-and-drop import: its own duplicate check in its turn). */
async function importLikeAttach(p: Project, w: Work, holdInTurn?: () => Promise<void>): Promise<void> {
  await serialStore(repo, p.id, async () => {
    await holdInTurn?.();
    const keys = [];
    for (const id of repo.listSourceIds(p.id)) {
      const s = await repo.getSourceRecord(p.id, id);
      keys.push({ sourceId: id, sha256s: [], ...(s.identifiers.doi ? { doi: s.identifiers.doi } : {}) });
    }
    if (findDuplicate({ sha256s: [], ...(w.doi ? { doi: w.doi } : {}) }, keys)) return;
    await repo.createSource(p.id, draftOf(w), [], {
      provenance: { captureMethod: "manual_upload", capturedAt: new Date(NOW).toISOString(), tool: { name: "drag-and-drop", version: "0" }, fileHashes: {}, legal: { status: "unknown" }, identifiable: false },
    });
  });
}
const draftOf = (w: Work, title = w.title): SourceDraft => ({
  projectIds: [],
  type: "article-journal",
  title: { variants: [{ lang: "en", kind: "original", value: title }] },
  creators: [{ role: "author", family: w.family, given: w.given ?? "Mirabel" }],
  issued: String(w.year),
  identifiers: w.doi ? { doi: w.doi } : {},
  caseAttributes: {},
  availability: { status: "available" },
  collectionIds: [],
  tagIds: [],
  participantIds: [],
});

/**
 * FR-968: a cache write of `client` is begun and held, and a second lookup is in the air. Only the step that waits for
 * the client's writes (`cacheWritesSettled`) has the second answered and, a moment later, lets the first go. Counts the
 * writes begun, and those ended while the library's folder was still there.
 */
async function holdCacheWrite(client: HttpClient): Promise<{ begun: number; ended: number }> {
  const writes = { begun: 0, ended: 0 };
  const root = lib.root;
  let letGo!: () => void;
  const held = new Promise<void>((r) => (letGo = r));
  const inner = client as unknown as { writeCacheFile(name: string, entry: unknown): Promise<void> };
  const write = inner.writeCacheFile.bind(client);
  inner.writeCacheFile = async (name, entry) => {
    writes.begun++;
    await held;
    await write(name, entry);
    if (await readdir(root).then(() => true, () => false)) writes.ended++;
  };
  const answer = gated.hold("in the air");
  const settled = client.cacheWritesSettled.bind(client);
  client.cacheWritesSettled = () => {
    answer();
    setTimeout(letGo, 50);
    return settled();
  };
  const ask = (text: string) => void client.getJson(openAlexSearchUrl(text), { cacheKey: text, sensitive: false }).catch(() => undefined);
  ask("written");
  await until(() => writes.begun === 1, "the cache write to begin");
  ask("in the air");
  await until(() => gated.sent.some((x) => x.text === "in the air"), "the second lookup to be sent");
  return writes;
}
/** FR-968: what the clean-up after this test does, looked at once it is over (after every `afterEach`). */
async function cleanUpWaitsFor(client: HttpClient): Promise<void> {
  const folder = tmp;
  const writes = await holdCacheWrite(client);
  onTestFinished(async () => {
    expect(writes, "the cache writes when the clean-up was over").toEqual({ begun: 1, ended: 1 });
    expect(await readdir(folder).catch((err: NodeJS.ErrnoException) => err.code)).toBe("ENOENT");
  });
}

// ---------------------------------------------------------------------------------------------------------------

describe("FR-968: the clean-up after a test", () => {
  it("waits for a cache write that has begun, lets no other begin, and then the folder goes", () => cleanUpWaitsFor(http));
});

describe("the made-up services behave as the rule says (a guard for the tests below)", () => {
  it("both typed lines are sure of Zorblatt", async () => {
    know(LINE, cr(ZORBLATT));
    const policy = { ...DEFAULT_GOVERNANCE, processing: { ...DEFAULT_GOVERNANCE.processing, metadata_lookup: ["crossref", "openalex"] } };
    const ref = parseReference(LINE)!;
    const { candidates } = await searchWorks(ref, { http, policy, projectId: "x", actor: "t", sensitive: false }, { sources: ["crossref", "openalex"] });
    expect(decideMatch(ref, candidates).kind).toBe("sure");
    expect(decideMatch(parseReference(LINE_2)!, candidates).kind).toBe("sure");
  });
});

describe("a typed line becomes a record", () => {
  it("a sure match creates one source with provenance reference_lookup and no file", async () => {
    know(LINE, cr(ZORBLATT));
    const p = await project();
    const r = runner();
    const { added, mergedLines } = await r.add(p.id, [LINE]);
    expect(mergedLines).toBe(0);
    expect(added).toHaveLength(1);
    expect(added[0]!.state).toBe("looking-up");
    await settled(p, added[0]!.id);
    // The event is sent once the change is committed (its audit included).
    await until(() => changes.some((c) => c.entryId === added[0]!.id && c.state === "record-complete"), "the event");
    // The record made, the copy part goes on and rests: every copy service is off in these tests' settings (R312 c).
    await until(async () => (await entryOf(p, added[0]!.id))?.reason !== undefined, "the copy part to rest");
    const e = (await entryOf(p, added[0]!.id))!;
    expect(e.state).toBe("record-complete");
    expect(e.reason).toEqual({ code: "switched-off", by: "settings" });
    const [sf, ...more] = await sourcesOf(p);
    expect(more).toEqual([]);
    expect(e.sourceId).toBe(sf!.source.id);
    expect(e.duplicateOf).toBeUndefined();
    expect(e.elsewhere).toBeUndefined();
    expect(sf!.assets).toEqual([]);
    const prov = sf!.source.provenance;
    expect(prov.captureMethod).toBe("reference_lookup");
    expect(prov.tool.name).toBe(FIND_TOOL);
    expect(prov.identification?.method).toBe("find-match");
    expect(prov.identification!.confidence).toBeGreaterThan(0.9);
    expect(prov.externalKeys?.[FIND_ENTRY_KEY]).toBe(e.id);
    expect(prov.fileHashes).toEqual({});
    expect(sf!.source.identifiers.doi).toBe(ZORBLATT.doi);
    expect(sf!.source.creators[0]?.family).toBe("Quillfeather");
    expect(sf!.source.issued).toBe("1999");
    expect(sf!.fieldEvidence.length).toBeGreaterThan(0);
    expect(sf!.fieldEvidence.every((f) => f.source.kind === "lookup" && f.source.provider === "crossref")).toBe(true);
    // The creation is audited as source.create; the queue changes as project.find.*; nothing typed in either.
    const audit = await auditText(p);
    expect(audit).toContain('"source.create"');
    expect(audit).toContain('"project.find.add"');
    expect(audit).toContain('"project.find.update"');
    expect(audit).not.toMatch(/Zorblatt|Quillfeather|Habitus/u);
    // One event for the record's line, one for the copy part's rest (each sent once its line is committed).
    await until(() => changes.filter((c) => c.entryId === e.id).length >= 3, "the copy part's event");
    expect(changes.filter((c) => c.entryId === e.id).map((c) => c.state)).toEqual(["looking-up", "record-complete", "record-complete"]);
  });

  it("the record of an article holds its volume, issue, pages and ISSN, sure or chosen, each with where it came from (FR-1038)", async () => {
    const where = { volume: "28", issue: "1", page: "167-195", ISSN: ["2378-0231", "2378-024X"], publisher: "Fixture University Press" };
    const article: Work = { ...ZORBLATT, more: where };
    const numbered: Work = { doi: "10.5555/ao.f4.zorblatt.2", title: "Zorblatt Grammar of Habitus Revisited", family: "Quillfeather", year: 2001, more: { volume: "8", "article-number": "2378023120", ISSN: ["2378-024X"] } };
    know(LINE, cr(article));
    know("Quillfeather, Zorblatt Grammar", cr(article, numbered));
    const [p, q] = [await project(), await project()];
    const r = runner();
    const sure = (await r.add(p.id, [LINE])).added[0]!;
    await settled(p, sure.id);
    const [made] = await sourcesOf(p);
    expect(made!.source).toMatchObject({ volume: "28", issue: "1", page: "167-195", publisher: "Fixture University Press", identifiers: { doi: article.doi, issn: "2378-0231" } });
    const from = (field: string, sf = made!) => sf.fieldEvidence.filter((f) => f.field === field).map((f) => [f.value, f.source.provider]);
    expect(from("/volume")).toEqual([["28", "crossref"]]);
    expect(from("/issue")).toEqual([["1", "crossref"]]);
    expect(from("/page")).toEqual([["167-195", "crossref"]]);
    expect(from("/identifiers/issn")).toEqual([["2378-0231", "crossref"]]);
    // Chosen from the list, which the queue has kept in its file meanwhile.
    const listed = (await r.add(q.id, ["Quillfeather, Zorblatt Grammar"])).added[0]!;
    await settled(q, listed.id);
    const e = (await entryOf(q, listed.id))!;
    expect(e.state).toBe("choose");
    await r.choose(q.id, e.id, e.candidates!.find((c) => c.identifiers.doi === numbered.doi)!.id);
    const [picked] = await sourcesOf(q);
    expect(picked!.source).toMatchObject({ volume: "8", page: "2378023120", identifiers: { doi: numbered.doi, issn: "2378-024X" } });
    expect(picked!.source.issue).toBeUndefined();
  });

  it("a chapter's record holds its book and the book's series; a whole book's holds its series and no container (FR-1038)", async () => {
    const two = ["Studies in Invented Life", "The Handbook of Invented Grammar"];
    know(LINE, cr({ ...ZORBLATT, type: "book-chapter", more: { "container-title": two } }));
    const [p, q] = [await project(), await project()];
    const r = runner();
    await settled(p, (await r.add(p.id, [LINE])).added[0]!.id);
    const [chapter] = await sourcesOf(p);
    expect(primary(chapter!.source.container!)).toBe(two[1]);
    expect(chapter!.source.collectionTitle).toBe(two[0]);
    expect(chapter!.fieldEvidence.filter((f) => f.field === "/collectionTitle").map((f) => [f.value, f.source.provider])).toEqual([[two[0], "crossref"]]);
    const line = "Quillfeather, Zorblatt Book of Habitus 1998";
    know(line, cr({ ...ZORBLATT, title: "Zorblatt Book of Habitus", doi: "10.5555/ao.f4.zorblatt.book", type: "monograph", more: { "container-title": [two[0]] } }));
    await settled(q, (await r.add(q.id, [line])).added[0]!.id);
    const [book] = await sourcesOf(q);
    expect(book!.source.type).toBe("book");
    expect(book!.source.container).toBeUndefined();
    expect(book!.source.collectionTitle).toBe(two[0]);
  });

  it("a title that comes with tags and coded signs is stored as plain text, and completes by itself (FR-1038)", async () => {
    const line = "Quillfeather, Race & Habitus in the Zorblatt Grammar 1998";
    know(line, cr({ ...ZORBLATT, title: "Race &amp;<i>Habitus</i>in the Zorblatt<b>Grammar</b>", more: { "container-title": ["Journal of Race &amp; Class"], publisher: "Harbour &amp; Sons" } }));
    const p = await project();
    const e = (await runner().add(p.id, [line])).added[0]!;
    await settled(p, e.id);
    const [sf] = await sourcesOf(p);
    expect(primary(sf!.source.title)).toBe("Race & Habitus in the Zorblatt Grammar");
    expect(primary(sf!.source.container!)).toBe("Journal of Race & Class");
    expect(sf!.source.publisher).toBe("Harbour & Sons");
  });

  it("identical normalised lines in one Add give one entry; a bad line or more than 50 lines are refused with nothing written", async () => {
    const p = await project();
    const r = runner();
    const { added, mergedLines } = await r.add(p.id, ["Quillfeather, Zorblatt", "quillfeather   zorblatt", "", "Other words here"]);
    expect(added).toHaveLength(2);
    expect(mergedLines).toBe(1);
    await expect(r.add(p.id, ["x"])).rejects.toBeInstanceOf(InvalidInputError);
    await expect(r.add(p.id, ["a".repeat(501)])).rejects.toBeInstanceOf(InvalidInputError);
    await expect(r.add(p.id, Array.from({ length: 51 }, (_, i) => `line number ${i} here`))).rejects.toBeInstanceOf(InvalidInputError);
    await expect(r.add(p.id, ["ok line", "y"])).rejects.toBeInstanceOf(InvalidInputError);
    expect((await queue(p)).size).toBe(2);
    // The error never echoes what was typed.
    const err = (await r.add(p.id, ["SECRETWORDqz", "y"]).catch((e: unknown) => e)) as Error;
    expect(String(err.message)).not.toContain("SECRETWORDqz");
  });

  it("a full queue: FindQueueFullError is passed on as it is", async () => {
    const p = await project();
    const r = runner();
    const many: FindEntry[] = Array.from({ length: FIND_QUEUE_MAX }, (_, i) => ({
      id: newId(),
      projectId: p.id,
      typed: `already here ${i}`,
      state: "not-found" as const,
      createdAt: new Date(NOW).toISOString(),
      updatedAt: new Date(NOW).toISOString(),
      attempts: 0,
    }));
    await appendFindEntries(coreOf(), p.id, many, "add");
    await expect(r.add(p.id, ["one more line"])).rejects.toBeInstanceOf(FindQueueFullError);
  });

  it("several works fit: Choose; the researcher's choice makes the record (find-chosen); None of these: Not found", async () => {
    const other: Work = { doi: "10.5555/ao.f4.zorblatt.2", title: "Zorblatt Grammar of Habitus Revisited", family: "Quillfeather", year: 2001 };
    know("Quillfeather, Zorblatt Grammar", cr(ZORBLATT, other));
    know("Quillfeather, Zorblatt", cr(ZORBLATT, other));
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, ["Quillfeather, Zorblatt Grammar", "Quillfeather, Zorblatt"]);
    for (const a of added) await settled(p, a.id);
    const [e1, e2] = [(await entryOf(p, added[0]!.id))!, (await entryOf(p, added[1]!.id))!];
    expect(e1.state).toBe("choose");
    expect(e1.candidates!.length).toBeGreaterThanOrEqual(2);
    expect(await sourcesOf(p)).toEqual([]);
    const pick = e1.candidates!.find((c) => c.identifiers.doi === other.doi)!;
    const done = await r.choose(p.id, e1.id, pick.id);
    expect(done.state).toBe("record-complete");
    expect(done.chosen).toBe(pick.id);
    const [sf] = await sourcesOf(p);
    expect(sf!.source.identifiers.doi).toBe(other.doi);
    expect(sf!.source.provenance.identification?.method).toBe("find-chosen");
    expect(done.sourceId).toBe(sf!.source.id);
    const none = await r.choose(p.id, e2.id, null);
    expect(none.state).toBe("not-found");
    expect(await sourcesOf(p)).toHaveLength(1);
    await expect(r.choose(p.id, e1.id, "w-not-a-candidate")).rejects.toBeInstanceOf(FindEntryStateError);
  });

  it("nothing scores, every service answered: Not found", async () => {
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, ["Weber, Nothing Anywhere"]);
    await settled(p, added[0]!.id);
    expect((await entryOf(p, added[0]!.id))!.state).toBe("not-found");
  });

  it("a likely duplicate asks; Not the same makes the record, The same says Already in your library", async () => {
    const p = await project();
    // The project already holds the work without a DOI: the same title, author and year.
    await repo.createSource(p.id, draftOf({ ...ZORBLATT, doi: undefined }), [], {
      provenance: { captureMethod: "manual_upload", capturedAt: new Date(NOW).toISOString(), tool: { name: "t", version: "0" }, fileHashes: {}, legal: { status: "unknown" }, identifiable: false },
    });
    const [existing] = await sourcesOf(p);
    know(LINE, cr(ZORBLATT));
    know(LINE_2, cr(ZORBLATT));
    const r = runner();
    const { added } = await r.add(p.id, [LINE, LINE_2]);
    for (const a of added) await settled(p, a.id);
    for (const a of added) {
      const e = (await entryOf(p, a.id))!;
      expect(e.state).toBe("maybe-duplicate");
      expect(e.duplicateOf).toBe(existing!.source.id);
    }
    const same = await r.confirmDuplicate(p.id, added[0]!.id, true);
    expect(same.state).toBe("already");
    expect(same.duplicateOf).toBe(existing!.source.id);
    const notSame = await r.confirmDuplicate(p.id, added[1]!.id, false);
    expect(notSame.state).toBe("record-complete");
    expect(await sourcesOf(p)).toHaveLength(2);
    await expect(r.confirmDuplicate(p.id, added[1]!.id, false)).rejects.toBeInstanceOf(FindEntryStateError);
  });

  it("a collection that is gone: the record is still made, and the entry no longer names it", async () => {
    know(LINE, cr(ZORBLATT));
    const p = await project();
    const c = await repo.createCollection(p.id, "Soon gone");
    const release = gated.hold(parseReference(LINE)!.text);
    const r = runner();
    const { added } = await r.add(p.id, [LINE], c.id);
    expect(added[0]!.collectionId).toBe(c.id);
    await until(() => gated.sent.length > 0, "the lookup to start");
    await repo.deleteCollection(p.id, c.id);
    release();
    await settled(p, added[0]!.id);
    const e = (await entryOf(p, added[0]!.id))!;
    expect(e.state).toBe("record-complete");
    expect(e.collectionId).toBeUndefined();
    const [sf] = await sourcesOf(p);
    expect(sf!.source.collectionIds).toEqual([]);
  });

  it("a collection that still exists: the record is put into it", async () => {
    know(LINE, cr(ZORBLATT));
    const p = await project();
    const c = await repo.createCollection(p.id, "Reading list");
    const r = runner();
    const { added } = await r.add(p.id, [LINE], c.id);
    await settled(p, added[0]!.id);
    const [sf] = await sourcesOf(p);
    expect(sf!.source.collectionIds).toEqual([c.id]);
    expect((await entryOf(p, added[0]!.id))!.collectionId).toBe(c.id);
  });

  it("remove keeps the source", async () => {
    know(LINE, cr(ZORBLATT));
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    await settled(p, added[0]!.id);
    const [sf] = await sourcesOf(p);
    await r.remove(p.id, added[0]!.id);
    expect((await queue(p)).has(added[0]!.id)).toBe(false);
    expect((await repo.getSource(p.id, sf!.source.id)).source.id).toBe(sf!.source.id);
    expect(await sourcesOf(p)).toHaveLength(1);
  });
});

describe("one work, one source: under every race", () => {
  it("two entries for one DOI, run together, create one source; the other says Already in your library", async () => {
    know(LINE, cr(ZORBLATT));
    know(LINE_2, cr(ZORBLATT));
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [LINE, LINE_2]);
    for (const a of added) await settled(p, a.id);
    const es = await Promise.all(added.map(async (a) => (await entryOf(p, a.id))!));
    const sources = await sourcesOf(p);
    expect(sources).toHaveLength(1);
    const made = es.find((e) => e.state === "record-complete")!;
    const already = es.find((e) => e.state === "already")!;
    expect(made.sourceId).toBe(sources[0]!.source.id);
    expect(already.duplicateOf).toBe(sources[0]!.source.id);
    expect(already.sourceId).toBeUndefined();
    expect(already.elsewhere).toBeUndefined();
  });

  it("the same line added twice in two quick calls: one source, the other entry Already", async () => {
    know(LINE, cr(ZORBLATT));
    const p = await project();
    const r = runner();
    const [a, b] = await Promise.all([r.add(p.id, [LINE]), r.add(p.id, [LINE])]);
    await settled(p, a.added[0]!.id);
    await settled(p, b.added[0]!.id);
    expect(await sourcesOf(p)).toHaveLength(1);
    const states = [(await entryOf(p, a.added[0]!.id))!.state, (await entryOf(p, b.added[0]!.id))!.state].sort();
    expect(states).toEqual(["already", "record-complete"]);
  });

  it("an import holding the store turn while the entry's answer comes: the import makes the source, the entry says Already (M6)", async () => {
    know(LINE, cr(ZORBLATT));
    const p = await project();
    let releaseImport!: () => void;
    const importHeld = new Promise<void>((res) => (releaseImport = res));
    let inTurn = false;
    // The import takes the turn first and holds it (as an import does while it copies a file).
    const imported = importLikeAttach(p, ZORBLATT, async () => {
      inTurn = true;
      await importHeld;
    });
    await until(() => inTurn, "the import to hold the turn");
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    await until(() => gated.sent.length >= 2, "the lookup");
    await new Promise((res) => setTimeout(res, 50)); // the entry's answer is in and its completion waits for the turn
    expect((await entryOf(p, added[0]!.id))!.state).toBe("looking-up");
    releaseImport();
    await imported;
    await settled(p, added[0]!.id);
    const sources = await sourcesOf(p);
    expect(sources).toHaveLength(1);
    expect(sources[0]!.source.provenance.captureMethod).toBe("manual_upload");
    expect((await entryOf(p, added[0]!.id))!).toMatchObject({ state: "already", duplicateOf: sources[0]!.source.id });
  });

  it("an import that starts while the entry is creating its record: the entry makes the source, the import sees it (M6)", async () => {
    know(LINE, cr(ZORBLATT));
    const p = await project();
    let creating!: () => void;
    const atCreation = new Promise<void>((res) => (creating = res));
    // Inside the runner's turn, just before the creation, the import of the same DOI starts (from outside that turn:
    // the store's queue is re-entrant for work started inside a turn).
    runnerSeams.beforeCreate = () => creating();
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    await atCreation;
    const imported = importLikeAttach(p, ZORBLATT);
    await imported;
    await settled(p, added[0]!.id);
    const sources = await sourcesOf(p);
    expect(sources).toHaveLength(1);
    expect(sources[0]!.source.provenance.captureMethod).toBe("reference_lookup");
    expect((await entryOf(p, added[0]!.id))!).toMatchObject({ state: "record-complete", sourceId: sources[0]!.source.id });
  });

  it("choose pressed twice: one source", async () => {
    const other: Work = { doi: "10.5555/ao.f4.zorblatt.2", title: "Zorblatt Grammar of Habitus Revisited", family: "Quillfeather", year: 2001 };
    know("Quillfeather, Zorblatt Grammar", cr(ZORBLATT, other));
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, ["Quillfeather, Zorblatt Grammar"]);
    await settled(p, added[0]!.id);
    const e = (await entryOf(p, added[0]!.id))!;
    const pick = e.candidates![0]!.id;
    const [x, y] = await Promise.all([r.choose(p.id, e.id, pick), r.choose(p.id, e.id, pick)]);
    expect(await sourcesOf(p)).toHaveLength(1);
    expect(x.state).toBe("record-complete");
    expect(y).toEqual(x);
  });

  it("choose racing remove: at most one source, and the queue says the truth", async () => {
    const other: Work = { doi: "10.5555/ao.f4.zorblatt.2", title: "Zorblatt Grammar of Habitus Revisited", family: "Quillfeather", year: 2001 };
    know("Quillfeather, Zorblatt Grammar", cr(ZORBLATT, other));
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, ["Quillfeather, Zorblatt Grammar"]);
    await settled(p, added[0]!.id);
    const e = (await entryOf(p, added[0]!.id))!;
    const results = await Promise.allSettled([r.choose(p.id, e.id, e.candidates![0]!.id), r.remove(p.id, e.id)]);
    expect(results[1].status).toBe("fulfilled");
    expect((await queue(p)).has(e.id)).toBe(false);
    const sources = await sourcesOf(p);
    if (results[0].status === "fulfilled") {
      expect(sources).toHaveLength(1);
      expect(results[0].value.sourceId).toBe(sources[0]!.source.id);
    } else expect(sources).toHaveLength(0);
  });

  it("retry racing the runner's own retry timer: one lookup's result, one source", async () => {
    know(LINE, "fail", "fail");
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    await until(async () => (await entryOf(p, added[0]!.id))?.attempts === 1, "the first failure");
    know(LINE, cr(ZORBLATT));
    await Promise.all([r.retry(p.id, added[0]!.id), Promise.resolve().then(() => timers.advance(FIND_RETRY_DELAYS_MS[0]!))]);
    await settled(p, added[0]!.id);
    await new Promise((res) => setTimeout(res, 50));
    expect(await sourcesOf(p)).toHaveLength(1);
    expect((await entryOf(p, added[0]!.id))!.state).toBe("record-complete");
  });

  it("add while the runner is mid-entry: each line keeps its own entry, one source per work", async () => {
    know(LINE, cr(ZORBLATT));
    know(LINE_2, cr(ZORBLATT));
    const p = await project();
    // OpenAlex holds the first line's answer (Crossref takes one request at a time, so it is not the one held).
    const release = gated.hold(parseReference(LINE)!.text, "openalex");
    const r = runner();
    const first = await r.add(p.id, [LINE]);
    await until(() => gated.sent.some((x) => x.service === "openalex"), "the first line's lookup");
    const second = await r.add(p.id, [LINE_2]);
    await settled(p, second.added[0]!.id);
    release();
    await settled(p, first.added[0]!.id);
    expect(await sourcesOf(p)).toHaveLength(1);
    const states = [(await entryOf(p, first.added[0]!.id))!.state, (await entryOf(p, second.added[0]!.id))!.state].sort();
    expect(states).toEqual(["already", "record-complete"]);
  });
});

describe("crashes are healed by adoption, never by a second source", () => {
  const reopen = async (p: Project, encrypted: boolean) => {
    for (const r of runners) await r.stopAll();
    runners = [];
    await endCacheWrites();
    handle.close();
    await lib.close();
    // The lookup cache goes too (a new process has a new client), so that "no lookup" below means no request was made.
    await rm(join(lib.root, ".cache"), { recursive: true, force: true });
    lib = await openLibrary(lib.root, mkDeps());
    await agent.close();
    mockServices();
    handle = new IndexHandle(lib.root);
    repo = await repoFor();
    if (encrypted) await repo.unlockProject(p.id, "pw");
  };

  it("FR-968: the lookup cache is cleared only once the old client's cache writes have ended", async () => {
    const p = await project();
    const writes = await holdCacheWrite(http);
    await reopen(p, false);
    expect(writes).toEqual({ begun: 1, ended: 1 });
    expect(await readdir(join(lib.root, ".cache", "lookups")).catch((err: NodeJS.ErrnoException) => err.code)).toBe("ENOENT");
  });

  for (const encrypted of [false, true]) {
    it(`a crash before the creation: no source; resume makes exactly one (${encrypted ? "sealed" : "plain"})`, async () => {
      know(LINE, cr(ZORBLATT));
      const p = await project({ encrypted });
      runnerSeams.beforeCreate = () => {
        seams.crashAt = "before-audit";
      };
      const r = runner();
      const { added } = await r.add(p.id, [LINE]);
      await until(() => notes.some((n) => n.includes("SimulatedCrash")), "the crash");
      runnerSeams.beforeCreate = undefined;
      expect(await txnMarkers()).toHaveLength(1);
      await reopen(p, encrypted);
      expect(await sourcesOf(p)).toEqual([]);
      expect((await entryOf(p, added[0]!.id))!.state).toBe("looking-up");
      runner().resume(p.id);
      await settled(p, added[0]!.id);
      const sources = await sourcesOf(p);
      expect(sources).toHaveLength(1);
      expect((await entryOf(p, added[0]!.id))!).toMatchObject({ state: "record-complete", sourceId: sources[0]!.source.id });
    });

    it(`a crash between the creation and the entry's line: resume adopts the source, without a lookup and never as Already (${encrypted ? "sealed" : "plain"})`, async () => {
      know(LINE, cr(ZORBLATT));
      const p = await project({ encrypted });
      runnerSeams.afterCreate = () => {
        throw new SimulatedCrash("simulated crash after the creation");
      };
      const r = runner();
      const { added } = await r.add(p.id, [LINE]);
      await until(() => notes.some((n) => n.includes("SimulatedCrash")), "the crash");
      runnerSeams.afterCreate = undefined;
      await reopen(p, encrypted);
      const made = await sourcesOf(p);
      expect(made).toHaveLength(1);
      expect(made[0]!.source.provenance.externalKeys?.[FIND_ENTRY_KEY]).toBe(added[0]!.id);
      expect((await entryOf(p, added[0]!.id))!.state).toBe("looking-up");
      const sentBefore = gated.sent.length;
      runner().resume(p.id);
      await settled(p, added[0]!.id);
      expect(gated.sent.length).toBe(sentBefore);
      expect(await sourcesOf(p)).toHaveLength(1);
      expect((await entryOf(p, added[0]!.id))!).toMatchObject({ state: "record-complete", sourceId: made[0]!.source.id });
    });

    it(`a crash after the entry's line: the record and the entry stand; resume does nothing (${encrypted ? "sealed" : "plain"})`, async () => {
      know(LINE, cr(ZORBLATT));
      const p = await project({ encrypted });
      runnerSeams.afterCreate = () => {
        seams.crashAt = "before-marker-delete";
      };
      const r = runner();
      const { added } = await r.add(p.id, [LINE]);
      await until(() => notes.some((n) => n.includes("SimulatedCrash")), "the crash");
      runnerSeams.afterCreate = undefined;
      await reopen(p, encrypted);
      const made = await sourcesOf(p);
      expect(made).toHaveLength(1);
      expect((await entryOf(p, added[0]!.id))!).toMatchObject({ state: "record-complete", sourceId: made[0]!.source.id });
      const sentBefore = gated.sent.length;
      runner().resume(p.id);
      await new Promise((res) => setTimeout(res, 100));
      expect(gated.sent.length).toBe(sentBefore);
      expect(await sourcesOf(p)).toHaveLength(1);
    });
  }

  it("a crash during looking-up resumes it at open", async () => {
    know(LINE, cr(ZORBLATT));
    const p = await project();
    const release = gated.hold(parseReference(LINE)!.text);
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    await reopen(p, false);
    release();
    expect((await entryOf(p, added[0]!.id))!.state).toBe("looking-up");
    runner().resume(p.id);
    await settled(p, added[0]!.id);
    expect((await entryOf(p, added[0]!.id))!.state).toBe("record-complete");
    expect(await sourcesOf(p)).toHaveLength(1);
  });
});

describe("Already in your library, in another project", () => {
  const SECRET_TITLE = "Hidden Fieldnotes Qxvbn";
  const SECRET_NAME = "Secretproj Pzzk";

  for (const here of [false, true]) {
    it(`a match in another unlocked project stores only elsewhere: true; the queue file and audit hold no id or title from it (this project ${here ? "encrypted" : "plain"})`, async () => {
      const other = await project({ encrypted: true, name: SECRET_NAME });
      await repo.createSource(other.id, draftOf(ZORBLATT, SECRET_TITLE), [], {
        provenance: { captureMethod: "manual_upload", capturedAt: new Date(NOW).toISOString(), tool: { name: "t", version: "0" }, fileHashes: {}, legal: { status: "unknown" }, identifiable: false },
      });
      const [theirs] = await sourcesOf(other);
      const p = await project({ encrypted: here });
      know(LINE, cr(ZORBLATT));
      everything = true;
      const r = runner();
      const { added } = await r.add(p.id, [LINE]);
      await settled(p, added[0]!.id);
      const e = (await entryOf(p, added[0]!.id))!;
      expect(e.state).toBe("already");
      expect(e.elsewhere).toBe(true);
      expect(e.duplicateOf).toBeUndefined();
      expect(e.sourceId).toBeUndefined();
      expect(await sourcesOf(p)).toEqual([]);
      const raw = await everythingUnder(join(lib.root, p.folder));
      for (const s of [theirs!.source.id, other.id, SECRET_TITLE, "Qxvbn", SECRET_NAME, "Pzzk", other.folder]) expect(raw).not.toContain(s);
      expect(JSON.stringify(e)).not.toContain(theirs!.source.id);
      expect(notes.join("\n")).not.toContain(theirs!.source.id);
      // Where it is is worked out again at request time, ids only.
      expect(await r.elsewhere(p.id, e.id)).toEqual({ projectId: other.id, sourceId: theirs!.source.id });
      expect(r.lockedNotChecked()).toBe(0);
      // "Add it to this project as well": this project's own record, from the candidate the entry holds.
      const here2 = await r.addHereAsWell(p.id, e.id);
      expect(here2.state).toBe("record-complete");
      const [mine] = await sourcesOf(p);
      expect(here2.sourceId).toBe(mine!.source.id);
      expect(mine!.source.title.variants[0]!.value).toBe(ZORBLATT.title);
      const raw2 = await everythingUnder(join(lib.root, p.folder));
      for (const s of [theirs!.source.id, other.id, SECRET_TITLE, SECRET_NAME]) expect(raw2).not.toContain(s);
      expect(await sourcesOf(other)).toHaveLength(1);
    });
  }

  it("off: only the entry's own project counts", async () => {
    const other = await project();
    await repo.createSource(other.id, draftOf(ZORBLATT), [], {
      provenance: { captureMethod: "manual_upload", capturedAt: new Date(NOW).toISOString(), tool: { name: "t", version: "0" }, fileHashes: {}, legal: { status: "unknown" }, identifiable: false },
    });
    const p = await project();
    know(LINE, cr(ZORBLATT));
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    await settled(p, added[0]!.id);
    expect((await entryOf(p, added[0]!.id))!.state).toBe("record-complete");
  });

  it("a locked project is not looked into and is counted", async () => {
    const other = await project({ encrypted: true, name: SECRET_NAME });
    await repo.createSource(other.id, draftOf(ZORBLATT, SECRET_TITLE), [], {
      provenance: { captureMethod: "manual_upload", capturedAt: new Date(NOW).toISOString(), tool: { name: "t", version: "0" }, fileHashes: {}, legal: { status: "unknown" }, identifiable: false },
    });
    expect(findSourceBy(handle.db, { doi: ZORBLATT.doi! }).map((s) => s.projectId)).toEqual([other.id]);
    repo.lockProject(other.id);
    // Locked: its record is not in the index (only manifest-level rows, R30).
    expect(findSourceBy(handle.db, { doi: ZORBLATT.doi! })).toEqual([]);
    const p = await project();
    know(LINE, cr(ZORBLATT));
    everything = true;
    const r = runner();
    expect(r.lockedNotChecked()).toBe(1);
    const { added } = await r.add(p.id, [LINE]);
    await settled(p, added[0]!.id);
    const e = (await entryOf(p, added[0]!.id))!;
    expect(e.state).toBe("record-complete");
    expect(e.elsewhere).toBeUndefined();
    expect(r.lockedNotChecked()).toBe(1);
    expect(await r.elsewhere(p.id, e.id)).toBeNull();
  });
});

describe("the rules decide, and fail closed; settings only narrow", () => {
  it("rules without reference_lookup: failed, by rules, nothing created", async () => {
    know(LINE, cr(ZORBLATT));
    const p = await project({ gov: GOV("acquireMethods: [free_copy]") });
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    await settled(p, added[0]!.id);
    expect((await entryOf(p, added[0]!.id))!).toMatchObject({ state: "failed", reason: { code: "not-allowed", by: "rules" } });
    expect(await sourcesOf(p)).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("rules that no longer allow it when the record is made: failed, by rules, the refusal audited, nothing created", async () => {
    know(LINE, cr(ZORBLATT));
    const p = await project();
    const release = gated.hold(parseReference(LINE)!.text);
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    await until(() => gated.sent.length >= 2, "the lookup to be sent");
    const { sha256 } = await repo.getGovernance(p.id);
    await repo.setGovernance(p.id, GOV("acquireMethods: [free_copy]"), { baseSha256: sha256 });
    release();
    await settled(p, added[0]!.id);
    expect((await entryOf(p, added[0]!.id))!).toMatchObject({ state: "failed", reason: { code: "not-allowed", by: "rules" } });
    expect(await sourcesOf(p)).toEqual([]);
    // The creation's own governed check refused it, and the refusal is audited (as the capture it would have been).
    const audit = await auditText(p);
    expect(audit).toMatch(/"action":"capture"[^\n]*"result":"deny"/u);
    expect(audit).not.toMatch(/Zorblatt|Quillfeather/u);
  });

  it("rules that cannot be read refuse: nothing is asked and nothing created", async () => {
    know(LINE, cr(ZORBLATT));
    const p = await project();
    const id = newId();
    await appendFindEntries(coreOf(), p.id, [{ id, projectId: p.id, typed: LINE, state: "looking-up", createdAt: new Date(NOW).toISOString(), updatedAt: new Date(NOW).toISOString(), attempts: 0 }], "add");
    const { writeFile } = await import("node:fs/promises");
    await writeFile(join(lib.root, p.folder, "governance.yaml"), "acquireMethods: [downloader]\n: : not yaml\n");
    const r = runner();
    r.resume(p.id);
    await until(() => r.stoppedFor(p.id) !== null, "the refusal");
    await new Promise((res) => setTimeout(res, 50));
    expect(gated.sent).toEqual([]);
    expect(await sourcesOf(p)).toEqual([]);
    expect((await entryOf(p, id))!.state).toBe("looking-up");
  });

  it("a lookup service the rules refuse is not asked", async () => {
    know(LINE, cr(ZORBLATT));
    const p = await project({ gov: GOV().replace("[crossref, openalex]", "[openalex]") });
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    await settled(p, added[0]!.id);
    // The line, and (it found nothing) the words that can be its title (FR-1040).
    expect(asked).toEqual([LINE, "Zorblatt Grammar of Habitus"].map((text) => ({ service: "openalex", text })));
  });

  it("no lookup service allowed by the rules: failed, by rules, nothing asked", async () => {
    const p = await project({ gov: GOV().replace("[crossref, openalex]", "[]") });
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    await settled(p, added[0]!.id);
    expect((await entryOf(p, added[0]!.id))!).toMatchObject({ state: "failed", reason: { code: "not-allowed", by: "rules" } });
    expect(asked).toEqual([]);
  });

  it("settings that switch every source off: failed, by settings", async () => {
    settings = { record: DEFAULT_SEARCH_SETTINGS.record.map((s) => ({ ...s, on: false })) };
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    await settled(p, added[0]!.id);
    expect((await entryOf(p, added[0]!.id))!).toMatchObject({ state: "failed", reason: { code: "switched-off", by: "settings" } });
    expect(asked).toEqual([]);
  });

  it("FR-709: every source switched off AND no lookup service allowed by the rules: failed, by rules (the rules first, as in the copy part)", async () => {
    settings = { record: DEFAULT_SEARCH_SETTINGS.record.map((s) => ({ ...s, on: false })) };
    const p = await project({ gov: GOV().replace("[crossref, openalex]", "[]") });
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    await settled(p, added[0]!.id);
    expect((await entryOf(p, added[0]!.id))!).toMatchObject({ state: "failed", reason: { code: "not-allowed", by: "rules" } });
    expect(asked).toEqual([]);
  });

  it("a source switched off in the settings is not asked", async () => {
    settings = { record: DEFAULT_SEARCH_SETTINGS.record.map((s) => (s.id === "openalex" ? { ...s, on: false } : s)) };
    know(LINE, cr(ZORBLATT));
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    await settled(p, added[0]!.id);
    expect(asked.map((a) => a.service)).toEqual(["crossref"]);
  });
});

// FR-796 (R767, R282 f): a save of the project's rules (the service then resumes the project's queue) wakes the record
// part's entries that rest as refused by the rules — as a save of Search sources wakes those resting "switched off".
describe("FR-796: a save of the rules wakes the entries the rules had refused", () => {
  const queueFile = (p: Project) => readFile(join(lib.root, p.folder, "find", "queue.jsonl"));
  /** The rules saved as the service saves them, then the queue resumed as the service resumes it (R282 f). */
  async function saveRules(r: FindRunner, p: Project, yaml: string): Promise<void> {
    const { sha256 } = await repo.getGovernance(p.id);
    await repo.setGovernance(p.id, yaml, { baseSha256: sha256, reason: "the rules mended" });
    await r.resume(p.id);
  }
  /** An entry refused by `gov`; `asking`: the refusal comes only after the services answered (the store refused). */
  async function refused(gov: string, asking = false): Promise<{ p: Project; r: FindRunner; id: string }> {
    know(LINE, cr(ZORBLATT));
    const p = await project({ gov });
    const r = runner();
    const id = (await r.add(p.id, [LINE])).added[0]!.id;
    await settled(p, id);
    // Its change is told a moment after its line is written: both are waited for.
    await until(() => changes.some((c) => c.entryId === id && c.state === "failed"), "the refusal to be told");
    expect((await entryOf(p, id))!).toMatchObject({ state: "failed", reason: { by: "rules" } });
    expect((await entryOf(p, id))!.sourceId).toBeUndefined();
    if (asking) {
      expect(asked.length).toBeGreaterThan(0);
      asked.length = 0;
      gated.sent.length = 0;
    }
    expect(asked).toEqual([]);
    expect(gated.sent).toEqual([]);
    return { p, r, id };
  }

  for (const [what, gov] of [
    ["reference_lookup not allowed", () => GOV("acquireMethods: [free_copy]")],
    ["no lookup service allowed", () => GOV().replace("[crossref, openalex]", "[]")],
    ["identifiable data and no legal basis (the store refused)", () => GDPR(false)],
  ] as const) {
    it(`refused by the rules (${what}), the rules mended: woken, looked up, its record made`, async () => {
      const asking = what.startsWith("identifiable");
      const { p, r, id } = await refused(gov(), asking);
      await saveRules(r, p, GOV());
      // The record is written first; the copy part then records that all copy services are off.
      await until(async () => {
        const entry = await entryOf(p, id);
        return entry?.state === "record-complete" && entry.reason !== undefined;
      }, "the copy part to rest");
      const entry = (await entryOf(p, id))!;
      expect(entry.state).toBe("record-complete");
      expect(entry.reason).toEqual({ code: "switched-off", by: "settings" });
      // Where the services had answered before the store was refused, their answers are kept by the client (its cache).
      if (!asking) expect(asked.length).toBeGreaterThan(0);
      expect((await sourcesOf(p)).length).toBe(1);
    });

    it(`refused by the rules (${what}), a save of rules that still refuse: the entry as it is, no request, no new line`, async () => {
      const { p, r, id } = await refused(gov(), what.startsWith("identifiable"));
      const sent = gated.sent.length;
      const before = await queueFile(p);
      const events = changes.length;
      // Rules that still refuse, saved (another part of them changed, so that the save is a real one).
      await saveRules(r, p, `${gov()}\n# saved again\n`);
      expect(await queueFile(p)).toEqual(before);
      expect(changes.length).toBe(events);
      expect(gated.sent.length).toBe(sent);
      expect((await entryOf(p, id))!).toMatchObject({ state: "failed", reason: { by: "rules" } });
    });
  }

  it("refused by both the settings and the rules (FR-709), the rules mended while the settings still forbid it: it rests as \"switched off\", nothing asked; switching a source on then wakes it", async () => {
    settings = { ...settings, record: DEFAULT_SEARCH_SETTINGS.record.map((s) => ({ ...s, on: false })) };
    const { p, r, id } = await refused(GOV().replace("[crossref, openalex]", "[]"));
    await saveRules(r, p, GOV());
    await until(async () => (await entryOf(p, id))?.reason?.by === "settings", "the settings' refusal");
    expect((await entryOf(p, id))!).toMatchObject({ state: "failed", reason: { code: "switched-off", by: "settings" } });
    expect(asked).toEqual([]);
    expect(gated.sent).toEqual([]);
    settings = { ...settings, record: DEFAULT_SEARCH_SETTINGS.record };
    await r.wakeSettings(p.id);
    await until(async () => (await entryOf(p, id))?.state === "record-complete", "the record");
    expect(asked.length).toBeGreaterThan(0);
  });

  it("a save of one project's rules leaves another project's refused entries as they are", async () => {
    const { p, r, id } = await refused(GOV().replace("[crossref, openalex]", "[]"));
    const other = await project({ gov: GOV().replace("[crossref, openalex]", "[]") });
    know(LINE_2, cr({ ...ZORBLATT, doi: `${ZORBLATT.doi}.2` }));
    const oid = (await r.add(other.id, [LINE_2])).added[0]!.id;
    await settled(other, oid);
    const before = await queueFile(other);
    await saveRules(r, p, GOV());
    await settled(p, id);
    expect((await entryOf(p, id))!.state).toBe("record-complete");
    expect(await queueFile(other)).toEqual(before);
    expect(asked.map((a) => a.text)).not.toContain(parseReference(LINE_2)!.text);
  });

  // FR-796 fix round (the review's I1): a row woken by a save of the rules starts its fresh attempt without what "Try
  // again" drops. The table is written from the base's `retry` (e793996, runner.ts :2578-2587), row by row: the reason,
  // the next try, `duplicateOf`, `elsewhere` and `match` always go; the candidates stay only for a work added from a
  // person's list, resting "failed", whose candidates hold its work; `chosen`, `people` and `morePeople` stay only when
  // `chosen` is one of the entry's people; everything else (the work added, its parent, a person's works) stays.
  const W = (id: string) => ({ id, title: "Zorblatt Grammar of Habitus", creators: [], type: "article-journal" as const, identifiers: {}, providers: ["openalex"] });
  const PEOPLE = [{ id: "A5001", name: "Ottoline Brackwater", worksCount: 3, subjects: [] }];
  const FIELDS = ["candidates", "people", "morePeople", "works", "moreWorks", "chosen", "match", "duplicateOf", "elsewhere", "nextTryAt", "reason", "work", "parentId"] as const;
  const FRESH: Array<{ what: string; fields: () => Partial<FindEntry>; keeps: ReadonlyArray<(typeof FIELDS)[number]> }> = [
    {
      what: "a line whose work was chosen and matched, its duplicate question and next try",
      fields: () => ({ candidates: [W("c-1"), W("c-2")], chosen: "c-1", match: { method: "find-chosen", confidence: 1 }, duplicateOf: newId(), elsewhere: true, nextTryAt: new Date(NOW + 60_000).toISOString() }),
      keeps: [],
    },
    { what: "a work added from a person's list, its line for choosing being its work", fields: () => ({ parentId: newId(), work: "W1000", candidates: [W("W1000")], match: { method: "find-match", confidence: 0.9 } }), keeps: ["candidates", "work", "parentId"] },
    { what: "a work added whose line for choosing is not its work", fields: () => ({ parentId: newId(), work: "W1000", candidates: [W("W2000")] }), keeps: ["work", "parentId"] },
    { what: "a work added known by its chosen id alone", fields: () => ({ parentId: newId(), chosen: "W1000", candidates: [W("W1000")] }), keeps: ["candidates", "parentId"] },
    // (`morePeople` goes all the same: the store's fitting of a line with a person chosen drops it, R271 M6.)
    { what: "a person chosen among the entry's people, with their works", fields: () => ({ chosen: "A5001", people: PEOPLE, morePeople: true, works: [W("W1000")], moreWorks: true }), keeps: ["chosen", "people", "works", "moreWorks"] },
    { what: "a person's id chosen that is not among the entry's people", fields: () => ({ chosen: "A5009", people: PEOPLE, morePeople: true }), keeps: [] },
  ];
  /** The first line of the entry going back to "looking-up", as the queue file holds it (before any lookup of it). */
  async function firstLookingUp(p: Project, id: string): Promise<FindEntry | undefined> {
    const lines = (await queueFile(p)).toString("utf8").split("\n").filter(Boolean);
    for (const l of lines) {
      let x: unknown;
      try {
        x = JSON.parse(l);
      } catch {
        continue;
      }
      const e = x as FindEntry;
      if (e?.id === id && e.state === "looking-up") return e;
    }
    return undefined;
  }
  for (const path of ["Try again", "a save of the rules", "a save of Search sources"] as const) {
    for (const c of FRESH) {
      it(`a fresh attempt by ${path} (FR-796 I1): ${c.what} — as the base's "Try again" leaves it`, async () => {
        const p = await project();
        const r = runner();
        const at = new Date(NOW).toISOString();
        const reason: FindEntry["reason"] = path === "a save of Search sources" ? { code: "switched-off", by: "settings" } : { code: "not-allowed", by: "rules" };
        const e: FindEntry = { id: newId(), projectId: p.id, typed: "Quillfeather, Zorblatt Grammar of Habitus", state: "failed", reason, createdAt: at, updatedAt: at, attempts: 2, ...c.fields() };
        await appendFindEntries(coreOf(), p.id, [e], "add");
        if (path === "Try again") await r.retry(p.id, e.id);
        else if (path === "a save of the rules") await saveRules(r, p, `${GOV()}\n# saved again\n`);
        else {
          await r.resume(p.id); // the project's queue running, as at an opening (it leaves an entry resting "switched off")
          await r.wakeSettings(p.id);
        }
        await until(async () => (await firstLookingUp(p, e.id)) !== undefined, "the fresh attempt's line");
        const fresh = (await firstLookingUp(p, e.id))!;
        expect(fresh).toMatchObject({ state: "looking-up", attempts: 0, typed: e.typed });
        for (const f of FIELDS) expect(fresh[f], f).toEqual(c.keeps.includes(f) ? e[f] : undefined);
        // Its lookup is let end before the test does (nothing of it left writing).
        await until(async () => (await entryOf(p, e.id))?.state !== "looking-up" && !r.atWork(p.id, e.id), "its lookup to end");
      });
    }
  }

  it("FR-796 (I1): a choice the store refused, the rules mended: the line is looked up afresh, with no earlier choice or match above it", async () => {
    const other: Work = { doi: "10.5555/ao.f4.zorblatt.2", title: "Zorblatt Grammar of Habitus Revisited", family: "Quillfeather", year: 2001 };
    const line = "Quillfeather, Zorblatt Grammar";
    know(line, cr(ZORBLATT, other));
    const p = await project({ gov: GDPR(false) });
    const r = runner();
    const id = (await r.add(p.id, [line])).added[0]!.id;
    await settled(p, id);
    const choose = (await entryOf(p, id))!;
    expect(choose.state).toBe("choose");
    const pick = choose.candidates!.find((x) => x.identifiers.doi === other.doi)!;
    await r.choose(p.id, id, pick.id).catch(() => undefined);
    await until(async () => (await entryOf(p, id))?.state === "failed", "the store's refusal");
    expect((await entryOf(p, id))!).toMatchObject({ state: "failed", reason: { by: "rules" }, chosen: pick.id, match: { method: "find-chosen" } });
    await saveRules(r, p, GDPR(true));
    await until(async () => (await entryOf(p, id))?.state === "choose", "the line to be looked up afresh");
    const again = (await entryOf(p, id))!;
    expect(again.chosen).toBeUndefined();
    expect(again.match).toBeUndefined();
    expect(again.reason).toBeUndefined();
    expect(again.candidates!.length).toBeGreaterThanOrEqual(2);
    expect(await sourcesOf(p)).toEqual([]);
  });

  it("FR-796 (Minor 1): the wake holds up nothing — with the settings not answering, the opening queues what it queued before (the resting rows judged, the copy part, the looking-up entries)", async () => {
    const p = await project();
    const at = new Date(NOW).toISOString();
    const recordOf = async (title: string) =>
      (
        await repo.createSource(p.id, draftOf(ZORBLATT, title), [], {
          provenance: { captureMethod: "reference_lookup", capturedAt: at, tool: { name: FIND_TOOL, version: "0" }, fileHashes: {}, legal: { status: "unknown" }, identifiable: false },
        })
      ).source.id;
    // A resting row whose record now has a file (judged "in your library" by the opening's pass, R503 g).
    const withFile = await recordOf("Zorblatt Grammar of Habitus, with its file");
    const pdf = join(tmp, "fr796-minor1.pdf");
    await writeFile(pdf, await buildPdf({ title: "Zorblatt", lines: ["Zorblatt"] }));
    await addCapturedOriginal(repo, p.id, withFile, { fromPath: pdf, kind: "pdf", ext: "pdf", mime: "application/pdf", label: "mine" }, "manual_upload");
    const resting: FindEntry = { id: newId(), projectId: p.id, typed: "Zorblatt resting", state: "no-open-copy", createdAt: at, updatedAt: at, attempts: 0, sourceId: withFile };
    // The copy part: a record without a file. The record part: a line looking up, and a row the rules had refused.
    const copy: FindEntry = { id: newId(), projectId: p.id, typed: "Zorblatt copy", state: "record-complete", createdAt: at, updatedAt: at, attempts: 0, sourceId: await recordOf("Zorblatt Grammar of Habitus, no file") };
    const looking: FindEntry = { id: newId(), projectId: p.id, typed: LINE, state: "looking-up", createdAt: at, updatedAt: at, attempts: 0 };
    const ruled: FindEntry = { id: newId(), projectId: p.id, typed: LINE_2, state: "failed", reason: { code: "not-allowed", by: "rules" }, createdAt: at, updatedAt: at, attempts: 0 };
    await appendFindEntries(coreOf(), p.id, [resting, copy, looking, ruled], "add");
    // The settings do not answer (held until the test ends).
    let answer!: (s: SearchSettings) => void;
    const held = new Promise<SearchSettings>((res) => (answer = res));
    onTestFinished(() => answer(settings));
    let calls = 0;
    settingsFn = () => (calls++, held);
    const r = runner();
    const opening = r.resume(p.id);
    await until(() => r.atWork(p.id, copy.id) && r.atWork(p.id, looking.id), "the copy part and the looking-up entry to be at work");
    await until(async () => (await entryOf(p, resting.id))?.state === "in-library", "the resting row to be judged");
    // The wake asked too, and waits; its row is as it was.
    expect(calls).toBeGreaterThanOrEqual(3);
    expect((await entryOf(p, ruled.id))!).toMatchObject({ state: "failed", reason: { by: "rules" } });
    // Its 5 seconds pass: the wake gives up (the row as it was) and the opening's pass ends.
    timers.advance(FIND_SETTINGS_TIMEOUT_MS);
    await opening;
    expect((await entryOf(p, ruled.id))!).toMatchObject({ state: "failed", reason: { code: "not-allowed", by: "rules" }, updatedAt: at });
  });

  it("FR-796 (Minor 2): rules whose evaluation allows the store but whose condition the project cannot honour (encryption required, a project not encrypted; a governance.yaml edited by hand) do not wake it — no request, no line, no audit entry at an opening", async () => {
    const { p, r, id } = await refused(GOV().replace("[crossref, openalex]", "[]"));
    const before = await queueFile(p);
    const audit = await auditText(p);
    const events = changes.length;
    // Edited by hand (the app refuses such rules for a project that is not encrypted): lookups allowed, encryption required.
    await writeFile(join(lib.root, p.folder, "governance.yaml"), GOV().replace("atRest: optional", "atRest: required"));
    await r.resume(p.id);
    expect(await queueFile(p)).toEqual(before);
    expect(changes.length).toBe(events);
    expect(asked).toEqual([]);
    expect(gated.sent).toEqual([]);
    expect(await auditText(p)).toBe(audit);
    expect((await entryOf(p, id))!).toMatchObject({ state: "failed", reason: { by: "rules" } });
  });
});

describe("failures are told truthfully and retried politely", () => {
  it("retries follow the delays with a fake clock and then fail as unreachable; Try again starts again", async () => {
    know(LINE, "fail", "fail");
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    const id = added[0]!.id;
    // The entry's line is visible a moment before its retry timer is set: wait for both.
    await until(async () => (await entryOf(p, id))?.attempts === 1 && timers.pending.size === 1, "the first failure");
    let e = (await entryOf(p, id))!;
    expect(e.state).toBe("looking-up");
    expect(e.nextTryAt).toBe(new Date(timers.now + FIND_RETRY_DELAYS_MS[0]!).toISOString());
    for (let i = 0; i < FIND_RETRY_DELAYS_MS.length; i++) {
      const before = asked.length;
      timers.advance(FIND_RETRY_DELAYS_MS[i]! - 1);
      await new Promise((res) => setTimeout(res, 30));
      expect(asked.length).toBe(before);
      timers.advance(1);
      const last = i === FIND_RETRY_DELAYS_MS.length - 1;
      await until(async () => (await entryOf(p, id))!.attempts === i + 2 && timers.pending.size === (last ? 0 : 1), `attempt ${i + 2}`);
    }
    e = (await entryOf(p, id))!;
    expect(e).toMatchObject({ state: "failed", reason: { code: "unreachable" } });
    expect(e.nextTryAt).toBeUndefined();
    expect(timers.pending.size).toBe(0);
    know(LINE, cr(ZORBLATT));
    const again = await r.retry(p.id, id);
    expect(again).toMatchObject({ state: "looking-up", attempts: 0 });
    expect(again.reason).toBeUndefined();
    await settled(p, id);
    expect((await entryOf(p, id))!.state).toBe("record-complete");
  });

  it("one service failing does not fail an entry that still got candidates, but a partial answer never completes a record by itself: Choose (M4)", async () => {
    know(LINE, cr(ZORBLATT), "fail");
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    await settled(p, added[0]!.id);
    const e = (await entryOf(p, added[0]!.id))!;
    expect(e.state).toBe("choose");
    expect(e.candidates!.map((c) => c.identifiers.doi)).toEqual([ZORBLATT.doi]);
    expect(e.reason).toBeUndefined();
    expect(await sourcesOf(p)).toEqual([]);
  });

  it("the only source the rules leave answered: the list is complete, and a sure match completes the record (M4)", async () => {
    know(LINE, cr(ZORBLATT), "fail");
    const p = await project({ gov: GOV().replace("[crossref, openalex]", "[crossref]") });
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    await settled(p, added[0]!.id);
    expect((await entryOf(p, added[0]!.id))!.state).toBe("record-complete");
  });

  it("the only source the settings leave answered: the list is complete (M4)", async () => {
    settings = { record: DEFAULT_SEARCH_SETTINGS.record.map((s) => (s.id === "openalex" ? { ...s, on: false } : s)) };
    know(LINE, cr(ZORBLATT), "fail");
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    await settled(p, added[0]!.id);
    expect((await entryOf(p, added[0]!.id))!.state).toBe("record-complete");
  });

  it("one service failing and the other finding nothing is not Not found: it is tried again", async () => {
    know(LINE, cr(), "fail");
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    await until(async () => (await entryOf(p, added[0]!.id))?.attempts === 1, "the first failure");
    expect((await entryOf(p, added[0]!.id))!.state).toBe("looking-up");
  });

  it(`at most ${FIND_CONCURRENCY} entries at once; one project's fifty lines do not starve another's one`, async () => {
    const a = await project();
    const b = await project();
    const lines = Array.from({ length: 50 }, (_, i) => `Villages of the upland number ${i} study`);
    const releases = lines.map((l) => gated.hold(parseReference(l)!.text));
    const r = runner();
    await r.add(a.id, lines);
    // The cap (M5): with fifty lines waiting, exactly two lines are being looked up.
    await until(() => new Set(gated.sent.filter((x) => x.service === "openalex").map((x) => x.text)).size >= 2, "two lookups");
    await new Promise((res) => setTimeout(res, 100));
    expect(new Set(gated.sent.map((x) => x.text)).size).toBe(FIND_CONCURRENCY);
    know("Lindqvist, Rivers of Memory", cr());
    await r.add(b.id, ["Lindqvist, Rivers of Memory"]);
    // B's line is asked as soon as a place frees, before A's third line.
    releases[0]!();
    releases[1]!();
    await until(() => asked.some((x) => x.text === "Lindqvist, Rivers of Memory"), "B's line to be asked");
    const crossrefTexts = asked.filter((x) => x.service === "crossref").map((x) => x.text);
    expect(crossrefTexts.indexOf("Lindqvist, Rivers of Memory")).toBeLessThanOrEqual(FIND_CONCURRENCY);
    for (const rel of releases) rel();
  });
});

describe("stopping is immediate and clean", () => {
  it("lock stops the runner; nothing is written while locked", async () => {
    know(LINE, cr(ZORBLATT));
    const p = await project({ encrypted: true });
    const release = gated.hold(parseReference(LINE)!.text);
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    await until(() => gated.sent.length >= 2, "the lookup to be sent");
    const queueBytes = await readFile(join(lib.root, p.folder, "find", "queue.jsonl"));
    const auditBefore = await auditText(p);
    r.stop(p.id);
    repo.lockProject(p.id);
    release();
    await new Promise((res) => setTimeout(res, 100));
    expect(await readFile(join(lib.root, p.folder, "find", "queue.jsonl"))).toEqual(queueBytes);
    expect(await auditText(p)).toBe(auditBefore);
    r.resume(p.id); // still locked: starts nothing
    await new Promise((res) => setTimeout(res, 50));
    expect(await readFile(join(lib.root, p.folder, "find", "queue.jsonl"))).toEqual(queueBytes);
    await repo.unlockProject(p.id, "pw");
    expect((await entryOf(p, added[0]!.id))!.state).toBe("looking-up");
    r.resume(p.id);
    await settled(p, added[0]!.id);
    expect((await entryOf(p, added[0]!.id))!.state).toBe("record-complete");
  });

  it("a lookup that answers after the stop writes nothing", async () => {
    know(LINE, cr(ZORBLATT));
    const p = await project();
    const release = gated.hold(parseReference(LINE)!.text);
    const r = runner();
    await r.add(p.id, [LINE]);
    await until(() => gated.sent.length >= 2, "the lookup to be sent");
    const queueBytes = await readFile(join(lib.root, p.folder, "find", "queue.jsonl"));
    r.stop(p.id);
    release();
    await until(() => asked.length >= 2, "the late answer");
    await new Promise((res) => setTimeout(res, 100));
    expect(await readFile(join(lib.root, p.folder, "find", "queue.jsonl"))).toEqual(queueBytes);
    expect(await sourcesOf(p)).toEqual([]);
  });

  it("stopAll settles at once with a lookup in flight, and leaves no timer behind", async () => {
    know(LINE, "fail", "fail");
    know(LINE_2, cr(ZORBLATT));
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    await until(async () => (await entryOf(p, added[0]!.id))?.attempts === 1 && timers.pending.size === 1, "a retry timer");
    const release = gated.hold(parseReference(LINE_2)!.text);
    await r.add(p.id, [LINE_2]);
    await until(() => gated.sent.some((x) => x.text === parseReference(LINE_2)!.text), "the second lookup to be sent");
    const t0 = Date.now();
    await r.stopAll();
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(timers.pending.size).toBe(0);
    release();
    await new Promise((res) => setTimeout(res, 50));
    expect(await sourcesOf(p)).toEqual([]);
  });

  it("a read-only library starts nothing", async () => {
    know(LINE, cr(ZORBLATT));
    const p = await project();
    await appendFindEntries(coreOf(), p.id, [
      { id: newId(), projectId: p.id, typed: LINE, state: "looking-up", createdAt: new Date(NOW).toISOString(), updatedAt: new Date(NOW).toISOString(), attempts: 0 },
    ], "add");
    const ro = await repoFor({ ...lib, mode: "read-only", readOnlyReason: "locked-by-other-device" });
    const r = runner({ repo: ro });
    r.resume(p.id);
    await new Promise((res) => setTimeout(res, 100));
    expect(asked).toEqual([]);
    await expect(r.add(p.id, [LINE_2])).rejects.toBeInstanceOf(ReadOnlyLibraryError);
  });

  it("an unreadable queue stops the runner for that project with nothing written", async () => {
    const p = await project();
    const { writeFile, mkdir } = await import("node:fs/promises");
    await mkdir(join(lib.root, p.folder, "find"), { recursive: true });
    await writeFile(join(lib.root, p.folder, "find", "queue.jsonl"), "not json at all\n");
    const r = runner();
    r.resume(p.id);
    await new Promise((res) => setTimeout(res, 50));
    expect(await readFile(join(lib.root, p.folder, "find", "queue.jsonl"), "utf8")).toBe("not json at all\n");
    expect(asked).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Fix round 1 (R237)

const GDPR = (basis: boolean) => `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: true
  defaultLegalBasis:
${basis ? "    refman-import: art6-1-e\n    reference-lookup: art6-1-e\n" : "    other-category: art6-1-a\n"}processing:
  metadata_lookup: [crossref, openalex]
`;
const BIB = `@article{quill1999,
  title = {Zorblatt Grammar of Habitus},
  author = {Quillfeather, Mirabel},
  year = {1999},
  journal = {Journal of Invented Studies}
}
`;

async function bibtexImport(p: Project): Promise<{ refused: boolean; sources: Awaited<ReturnType<typeof sourcesOf>> }> {
  const bib = join(tmp, `record-${p.id}.bib`);
  await writeFile(bib, BIB);
  const bulk = createBulkImport({ repo, http, index: handle });
  let refused = false;
  try {
    const h = await bulk.startBatch(p.id, bibtexAdapter(bib));
    const r = await h.done;
    refused = r.counts.failed > 0 || r.counts.created + r.counts.needsReview === 0;
  } catch {
    refused = true;
  }
  return { refused, sources: await sourcesOf(p) };
}
const plainProvenance = (captureMethod: "manual_upload" | "browser_capture" = "manual_upload") => ({
  captureMethod,
  capturedAt: new Date(NOW).toISOString(),
  tool: { name: "t", version: "0" },
  fileHashes: {},
  legal: { status: "unknown" as const },
  identifiable: false,
});

// FR-765: a run that is stopped (its project locked, the library moved or closed: `stop`, `stopAll`) hands nothing more
// to the network for its lookups — no retry, no redirect hop, no request — while the shared lookup client goes on
// serving the other projects.
describe("FR-765: nothing is asked for a stopped run's lookups", () => {
  /** A client on the same made-up services that tries again after a failure; every lookup it starts is kept. */
  function retryingClient(o: { sleep?: (ms: number) => Promise<void> } = {}): { client: HttpClient; calls: Array<{ url: string; p: Promise<unknown> }> } {
    const client = lookupClient({ libraryRoot: lib.root, dispatcher: gated, clock: () => timers.now, sleep: o.sleep ?? (async () => {}), env: {}, maxRetries: 2 });
    const calls: Array<{ url: string; p: Promise<unknown> }> = [];
    const getText = client.getText.bind(client);
    client.getText = ((url: string, opts: Parameters<HttpClient["getText"]>[1]) => {
      const p = getText(url, opts);
      calls.push({ url, p });
      return p;
    }) as HttpClient["getText"];
    return { client, calls };
  }
  const textOfLine = (line: string) => parseReference(line)!.text;
  const sentTo = (service: "crossref" | "openalex", text: string) => gated.sent.filter((x) => x.service === service && x.text === text).length;

  it("FR-968: the clean-up waits for the cache writes of such a client too", () => cleanUpWaitsFor(retryingClient().client));
  it("FR-968: and for those of a client that another was made after", () => {
    retryingClient();
    return cleanUpWaitsFor(http);
  });

  for (const how of ["stop", "stopAll"] as const) {
    it(`a lookup in the air when the run is stopped (${how === "stop" ? "the project locked" : "a move or a close"}): no request after the stop, no retry`, async () => {
      know(LINE, cr(ZORBLATT), "fail");
      const p = await project();
      const { client, calls } = retryingClient();
      const release = gated.hold(textOfLine(LINE), "openalex");
      onTestFinished(release);
      const r = runner({ http: client });
      await r.add(p.id, [LINE]);
      await until(() => sentTo("openalex", textOfLine(LINE)) === 1, "OpenAlex to be asked");
      if (how === "stop") r.stop(p.id);
      else await r.stopAll();
      release(); // the answer (a 503) lands after the stop
      await Promise.allSettled(calls.map((c) => c.p));
      expect(sentTo("openalex", textOfLine(LINE))).toBe(1);
    });
  }

  it("a lookup waiting to try again when the run is stopped: the wait ends at once and no retry is sent", async () => {
    know(LINE, cr(ZORBLATT), "fail");
    const p = await project();
    const waits: number[] = [];
    const parked: Array<() => void> = [];
    const releaseWaits = () => {
      for (const go of parked.splice(0)) go();
    };
    onTestFinished(releaseWaits);
    const { client, calls } = retryingClient({ sleep: (ms) => new Promise<void>((res) => (waits.push(ms), parked.push(res))) });
    const r = runner({ http: client });
    await r.add(p.id, [LINE]);
    await until(() => waits.length > 0, "the wait before asking OpenAlex again");
    r.stop(p.id);
    // The wait ends by the stop alone: nothing has released it. (Crossref answered before the stop: its call may still
    // be writing its answer to the cache, which asks nothing.)
    const waiting = calls.filter((c) => c.url === openAlexSearchUrl(textOfLine(LINE)));
    expect(waiting).toHaveLength(1);
    let ended = false;
    void waiting[0]!.p.then(
      () => (ended = true),
      () => (ended = true),
    );
    await new Promise((res) => setImmediate(res));
    expect(ended).toBe(true);
    releaseWaits();
    await Promise.allSettled(calls.map((c) => c.p));
    expect(sentTo("openalex", textOfLine(LINE))).toBe(1);
  });

  it("a redirect answered after the stop: the hop is not followed", async () => {
    know(LINE, cr(ZORBLATT), "moved");
    const p = await project();
    const { client, calls } = retryingClient();
    const release = gated.hold(textOfLine(LINE), "openalex");
    onTestFinished(release);
    const r = runner({ http: client });
    await r.add(p.id, [LINE]);
    await until(() => sentTo("openalex", textOfLine(LINE)) === 1, "OpenAlex to be asked");
    r.stop(p.id);
    release();
    await Promise.allSettled(calls.map((c) => c.p));
    expect(sentTo("openalex", `${textOfLine(LINE)} onward`)).toBe(0);
  });

  it("another project's lookup on the same client, in the air at the same time, completes untouched", async () => {
    const OTHER = "Brindlewick, Tidal Ledgers of the Fen, 2004";
    know(LINE, cr(ZORBLATT), "fail");
    know(OTHER, cr(), OA_EMPTY);
    const p1 = await project();
    const p2 = await project();
    const { client, calls } = retryingClient();
    const release1 = gated.hold(textOfLine(LINE), "openalex");
    const release2 = gated.hold(textOfLine(OTHER), "openalex");
    onTestFinished(() => (release1(), release2()));
    const r = runner({ http: client });
    await r.add(p1.id, [LINE]);
    const { added } = await r.add(p2.id, [OTHER]);
    await until(() => sentTo("openalex", textOfLine(LINE)) === 1 && sentTo("openalex", textOfLine(OTHER)) === 1, "both lookups to be in the air");
    r.stop(p1.id);
    release1();
    release2();
    await Promise.allSettled(calls.map((c) => c.p));
    const theirs = calls.filter((c) => c.url === openAlexSearchUrl(textOfLine(OTHER)));
    expect(theirs).toHaveLength(1);
    await expect(theirs[0]!.p).resolves.toBe(JSON.stringify(OA_EMPTY));
    await settled(p2, added[0]!.id);
    expect((await entryOf(p2, added[0]!.id))!.state).toBe("not-found");
    expect(sentTo("openalex", textOfLine(LINE))).toBe(1);
  });
});

describe("R237 (a): a record made by Find and acquire is stored under the project's own rules, like every other import", () => {
  it("a GDPR-style project with identifiable data: the find record gets what a record-only BibTeX import of the same work gets", async () => {
    know(LINE, cr(ZORBLATT));
    const viaBib = await project({ gov: GDPR(true) });
    const viaFind = await project({ gov: GDPR(true) });
    const bib = await bibtexImport(viaBib);
    expect(bib.refused).toBe(false);
    const r = runner();
    const { added } = await r.add(viaFind.id, [LINE]);
    await settled(viaFind, added[0]!.id);
    expect((await entryOf(viaFind, added[0]!.id))!.state).toBe("record-complete");
    const [a] = bib.sources;
    const [b] = await sourcesOf(viaFind);
    expect(b!.source.provenance.identifiable).toBe(a!.source.provenance.identifiable);
    expect(b!.source.provenance.identifiable).toBe(true);
    expect(b!.source.provenance.legal).toEqual(a!.source.provenance.legal);
    expect(b!.source.provenance.legal).toEqual({ status: "unknown", basis: "art6-1-e" });
  });

  it("where such an import is refused (identifiable data, no legal basis), the entry is failed by the rules and nothing is created", async () => {
    know(LINE, cr(ZORBLATT));
    const viaBib = await project({ gov: GDPR(false) });
    const viaFind = await project({ gov: GDPR(false) });
    const bib = await bibtexImport(viaBib);
    expect(bib.refused).toBe(true);
    expect(bib.sources).toEqual([]);
    const r = runner();
    const { added } = await r.add(viaFind.id, [LINE]);
    await settled(viaFind, added[0]!.id);
    // N1: said as what it is, a missing legal basis (not the general refusal).
    expect((await entryOf(viaFind, added[0]!.id))!).toMatchObject({ state: "failed", reason: { code: "no-legal-basis", by: "rules" } });
    expect(await sourcesOf(viaFind)).toEqual([]);
  });
});

describe("R237 (b): nothing the runner waits on can hold it for ever", () => {
  it("settings that never answer free their place after the time limit; the other place keeps working; stop and stopAll settle; the library can close", async () => {
    const lines = ["Okafor, Never answered one", "Okafor, Never answered two", "Okafor, Third line goes on"];
    let calls = 0;
    settingsFn = () => (++calls <= 2 ? new Promise<SearchSettings>(() => {}) : Promise.resolve(settings));
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, lines);
    await until(() => calls === 2, "both places to wait on the settings");
    await new Promise((res) => setTimeout(res, 50));
    expect(gated.sent).toEqual([]);
    expect((await entryOf(p, added[2]!.id))!.state).toBe("looking-up");
    timers.advance(FIND_SETTINGS_TIMEOUT_MS);
    // The third entry gets a place and goes on; the two that waited are tried again later.
    await settled(p, added[2]!.id);
    expect((await entryOf(p, added[2]!.id))!.state).toBe("not-found");
    for (const a of added.slice(0, 2)) {
      await until(async () => (await entryOf(p, a.id))!.attempts === 1, "the retry");
      const e = (await entryOf(p, a.id))!;
      expect(e.state).toBe("looking-up");
      expect(e.nextTryAt).toBeDefined();
    }
    // Settings that never answer again: stop and stopAll still settle at once.
    settingsFn = () => {
      calls++;
      return new Promise<SearchSettings>(() => {});
    };
    timers.advance(FIND_RETRY_DELAYS_MS[0]!);
    await until(() => calls >= 5, "the retries to wait on the settings");
    r.stop(p.id);
    const t0 = Date.now();
    await r.stopAll();
    expect(Date.now() - t0).toBeLessThan(1_000);
    expect(timers.pending.size).toBe(0);
    handle.close();
    await lib.close();
    lib = await openLibrary(lib.root, mkDeps());
    handle = new IndexHandle(lib.root);
  });

  it("a lookup that never answers frees its place after the time limit; the entry is retried; stopAll settles", async () => {
    know(LINE, cr(ZORBLATT));
    know("Lindqvist, Rivers of Memory", cr());
    const p = await project();
    gated.hold(parseReference(LINE)!.text, "openalex"); // never released
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    await until(() => gated.sent.some((x) => x.service === "openalex"), "the lookup");
    timers.advance(FIND_LOOKUP_TIMEOUT_MS);
    await until(async () => (await entryOf(p, added[0]!.id))!.attempts === 1, "the retry");
    expect((await entryOf(p, added[0]!.id))!).toMatchObject({ state: "looking-up" });
    expect(await sourcesOf(p)).toEqual([]);
    // The place is free: another line is looked up and settles.
    const other = await r.add(p.id, ["Lindqvist, Rivers of Memory"]);
    await settled(p, other.added[0]!.id);
    // Retried and never answered again: stopAll settles at once.
    const sentBefore = gated.sent.length;
    timers.advance(FIND_RETRY_DELAYS_MS[0]!);
    await until(() => gated.sent.length > sentBefore, "the retry's lookup");
    const t0 = Date.now();
    await r.stopAll();
    expect(Date.now() - t0).toBeLessThan(1_000);
  });

  it(`stopAll settles within its bound (${FIND_STOP_SETTLE_MS} ms), even with the store's turn held by an import`, async () => {
    know(LINE, cr(ZORBLATT));
    const p = await project();
    let releaseImport!: () => void;
    const held = new Promise<void>((res) => (releaseImport = res));
    let inTurn = false;
    const imported = importLikeAttach(p, { ...ZORBLATT, doi: "10.5555/ao.f4.other" }, async () => {
      inTurn = true;
      await held;
    });
    await until(() => inTurn, "the import to hold the turn");
    const r = runner();
    await r.add(p.id, [LINE]);
    await until(() => gated.sent.length >= 2, "the lookup");
    await new Promise((res) => setTimeout(res, 50));
    const t0 = Date.now();
    await r.stopAll();
    expect(Date.now() - t0).toBeLessThan(FIND_STOP_SETTLE_MS);
    releaseImport();
    await imported;
    await new Promise((res) => setTimeout(res, 50));
    expect((await sourcesOf(p)).map((s) => s.source.provenance.captureMethod)).toEqual(["manual_upload"]);
  });
});

describe("R237 (c): no entry is left saying Looking it up after the runner gave up on it", () => {
  it("settings() that reject: failed, unexpected; the error's text stays out of the entry; Try again starts afresh", async () => {
    settingsFn = () => Promise.reject(new Error("SECRET-DETAIL-xq7 broke"));
    know(LINE, cr(ZORBLATT));
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    await settled(p, added[0]!.id);
    const e = (await entryOf(p, added[0]!.id))!;
    expect(e).toMatchObject({ state: "failed", reason: { code: "unexpected" } });
    expect(JSON.stringify(e)).not.toContain("SECRET-DETAIL");
    expect(await readFile(join(lib.root, p.folder, "find", "queue.jsonl"), "utf8")).not.toContain("SECRET-DETAIL");
    expect(notes.join("\n")).toContain("unexpected");
    settingsFn = async () => settings;
    await r.retry(p.id, e.id);
    await settled(p, e.id);
    expect((await entryOf(p, e.id))!.state).toBe("record-complete");
  });

  it("a check that throws in the store turn (checkEverything): failed, unexpected, nothing created", async () => {
    everythingFn = () => {
      throw new Error("boom");
    };
    know(LINE, cr(ZORBLATT));
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    await settled(p, added[0]!.id);
    expect((await entryOf(p, added[0]!.id))!).toMatchObject({ state: "failed", reason: { code: "unexpected" } });
    expect(await sourcesOf(p)).toEqual([]);
  });
});

describe("R237 (d): when nothing can be written for a project, the runner says so itself", () => {
  it("rules that cannot be read: stoppedFor says rules-unreadable; nothing asked; resume after the rules are mended clears it", async () => {
    know(LINE, cr(ZORBLATT));
    const p = await project();
    const id = newId();
    await appendFindEntries(coreOf(), p.id, [{ id, projectId: p.id, typed: LINE, state: "looking-up", createdAt: new Date(NOW).toISOString(), updatedAt: new Date(NOW).toISOString(), attempts: 0 }], "add");
    const gov = await readFile(join(lib.root, p.folder, "governance.yaml"), "utf8");
    await writeFile(join(lib.root, p.folder, "governance.yaml"), ": : not yaml\n");
    const r = runner();
    expect(r.stoppedFor(p.id)).toBeNull();
    r.resume(p.id);
    await until(() => r.stoppedFor(p.id) !== null, "the runner to say so");
    expect(r.stoppedFor(p.id)).toEqual({ code: "rules-unreadable" });
    expect(gated.sent).toEqual([]);
    expect((await entryOf(p, id))!.state).toBe("looking-up");
    await writeFile(join(lib.root, p.folder, "governance.yaml"), gov);
    r.resume(p.id);
    expect(r.stoppedFor(p.id)).toBeNull();
    await settled(p, id);
    expect((await entryOf(p, id))!.state).toBe("record-complete");
  });

  it("a queue that cannot be read: queue-unreadable; a read-only library: read-only", async () => {
    const p = await project();
    await mkdir(join(lib.root, p.folder, "find"), { recursive: true });
    await writeFile(join(lib.root, p.folder, "find", "queue.jsonl"), "not json at all\n");
    const r = runner();
    r.resume(p.id);
    await until(() => r.stoppedFor(p.id) !== null, "the runner to say so");
    expect(r.stoppedFor(p.id)).toEqual({ code: "queue-unreadable" });
    const q = await project();
    const ro = await repoFor({ ...lib, mode: "read-only", readOnlyReason: "locked-by-other-device" });
    const r2 = runner({ repo: ro });
    r2.resume(q.id);
    expect(r2.stoppedFor(q.id)).toEqual({ code: "read-only" });
  });

  it("no answer from the drive about the library's lock (FR-1151): stopped as read-only, and it goes on by itself once the lock is good", async () => {
    know(LINE, cr(ZORBLATT));
    const p = await project();
    const release = gated.hold(parseReference(LINE)!.text);
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    await until(() => gated.sent.length > 0, "the search to be sent");
    // The next turn is refused without a reason: nobody took the library.
    const refusal = vi.spyOn(coreOf(), "serial").mockRejectedValueOnce(new ReadOnlyLibraryError());
    release();
    await until(() => r.stoppedFor(p.id) !== null, "the runner to say so");
    expect(r.stoppedFor(p.id)).toEqual({ code: "read-only" });
    refusal.mockRestore();
    timers.advance(5_000);
    await settled(p, added[0]!.id);
    expect((await entryOf(p, added[0]!.id))!.state).toBe("record-complete");
    expect(r.stoppedFor(p.id)).toBeNull();
  });

  it("the lock is still in doubt when it is asked for again (FR-1151): asked once more, until it is good", async () => {
    know(LINE, cr(ZORBLATT));
    const p = await project();
    const release = gated.hold(parseReference(LINE)!.text);
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    await until(() => gated.sent.length > 0, "the search to be sent");
    // Asleep for 61 seconds; then the lock file cannot be read (a folder stands there).
    const lock = join(lib.root, ".lock");
    const was = await readFile(lock, "utf8");
    slept = 61_000;
    await rm(lock);
    await mkdir(lock);
    release();
    await until(() => r.stoppedFor(p.id) !== null, "the runner to say so");
    timers.advance(5_000);
    await new Promise((f) => setTimeout(f, 300)); // this question ends without an answer
    expect([r.stoppedFor(p.id), lib.mode]).toEqual([{ code: "read-only" }, "read-write"]);
    await rm(lock, { recursive: true });
    await writeFile(lock, was);
    timers.advance(5_000);
    await settled(p, added[0]!.id);
    expect((await entryOf(p, added[0]!.id))!.state).toBe("record-complete");
    expect(r.stoppedFor(p.id)).toBeNull();
  });
});

describe("R237 (g): minors", () => {
  it("M1 (as changed by R245): after stop, an add is refused and writes nothing; after resume it writes and runs", async () => {
    know(LINE, cr(ZORBLATT));
    const p = await project();
    const r = runner();
    r.stop(p.id);
    await expect(r.add(p.id, [LINE])).rejects.toBeInstanceOf(FindProjectStoppedError);
    await new Promise((res) => setTimeout(res, 100));
    expect(gated.sent).toEqual([]);
    expect((await queue(p)).size).toBe(0);
    r.resume(p.id);
    const { added } = await r.add(p.id, [LINE]);
    await settled(p, added[0]!.id);
    expect((await entryOf(p, added[0]!.id))!.state).toBe("record-complete");
  });

  it("M2: a DOI of 250 characters is kept through Choose and on the record", async () => {
    const long = `10.5555/${"x".repeat(242)}`;
    const a: Work = { doi: long, title: "Zorblatt Grammar of Habitus", family: "Quillfeather", year: 1999 };
    const b: Work = { doi: `${long.slice(0, -1)}y`, title: "Zorblatt Grammar of Habitus Revisited", family: "Quillfeather", year: 2001 };
    know("Quillfeather, Zorblatt Grammar", cr(a, b));
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, ["Quillfeather, Zorblatt Grammar"]);
    await settled(p, added[0]!.id);
    const e = (await entryOf(p, added[0]!.id))!;
    expect(e.state).toBe("choose");
    const pick = e.candidates!.find((c) => c.identifiers.doi === long)!;
    expect(pick).toBeDefined();
    await r.choose(p.id, e.id, pick.id);
    const [sf] = await sourcesOf(p);
    expect(sf!.source.identifiers.doi).toBe(long);
  });

  it("M3: a sure match keeps find-match and its score when the researcher only answered a duplicate question or added it here as well", async () => {
    const p = await project();
    await repo.createSource(p.id, draftOf({ ...ZORBLATT, doi: undefined }), [], { provenance: plainProvenance() });
    know(LINE, cr(ZORBLATT));
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    await settled(p, added[0]!.id);
    expect((await entryOf(p, added[0]!.id))!.state).toBe("maybe-duplicate");
    const asked1 = (await entryOf(p, added[0]!.id))!;
    expect(asked1.match?.method).toBe("find-match");
    const done = await r.confirmDuplicate(p.id, added[0]!.id, false);
    const made = await repo.getSource(p.id, done.sourceId!);
    // The score is the rule's own (it can be exactly 1 for a full title, an author and a year), kept as it was.
    expect(made.source.provenance.identification).toEqual({ method: "find-match", confidence: asked1.match!.confidence });
    expect(made.source.provenance.identification!.confidence).toBe(scoreCandidate(parseReference(LINE)!, asked1.candidates![0]!).score);

    // Elsewhere, then "add it here as well".
    const other = await project();
    const q = await project();
    know(LINE_2, cr(ZORBLATT));
    await repo.createSource(other.id, draftOf(ZORBLATT), [], { provenance: plainProvenance() });
    everything = true;
    const second = await r.add(q.id, [LINE_2]);
    await settled(q, second.added[0]!.id);
    expect((await entryOf(q, second.added[0]!.id))!.elsewhere).toBe(true);
    const here = await r.addHereAsWell(q.id, second.added[0]!.id);
    const mine = await repo.getSource(q.id, here.sourceId!);
    expect(mine.source.provenance.identification!.method).toBe("find-match");
    expect(mine.source.provenance.identification!.confidence).toBe(scoreCandidate(parseReference(LINE_2)!, here.candidates![0]!).score);
  });

  it("M7: a likely duplicate made outside the store's turn (as a browser capture does) is seen by the next entry", async () => {
    know(LINE, cr(ZORBLATT));
    know("Okafor, Rivers of Memory", cr());
    const p = await project();
    const r = runner();
    const first = await r.add(p.id, ["Okafor, Rivers of Memory"]);
    await settled(p, first.added[0]!.id);
    // Made directly, not in a store turn (as a browser capture is): no DOI, the same title, author and year.
    await repo.createSource(p.id, draftOf({ ...ZORBLATT, doi: undefined }), [], { provenance: plainProvenance() });
    const { added } = await r.add(p.id, [LINE]);
    await settled(p, added[0]!.id);
    expect((await entryOf(p, added[0]!.id))!.state).toBe("maybe-duplicate");
  });

  it("M7: an edit that makes a source the same work is seen", async () => {
    know(LINE, cr(ZORBLATT));
    know("Okafor, Rivers of Memory", cr());
    const p = await project();
    await repo.createSource(p.id, draftOf({ ...ZORBLATT, doi: undefined }, "Something else entirely"), [], { provenance: plainProvenance() });
    const r = runner();
    const first = await r.add(p.id, ["Okafor, Rivers of Memory"]);
    await settled(p, first.added[0]!.id);
    const [s] = await sourcesOf(p);
    await repo.updateSource(p.id, s!.source.id, { title: { variants: [{ lang: "en", kind: "original", value: ZORBLATT.title }] } });
    const { added } = await r.add(p.id, [LINE]);
    await settled(p, added[0]!.id);
    expect((await entryOf(p, added[0]!.id))!).toMatchObject({ state: "maybe-duplicate", duplicateOf: s!.source.id });
  });

  it("M9: the defaults are frozen; lockedNotChecked is 0 while Check everything I have is off", async () => {
    expect(Object.isFrozen(DEFAULT_SEARCH_SETTINGS)).toBe(true);
    expect(Object.isFrozen(DEFAULT_SEARCH_SETTINGS.record)).toBe(true);
    expect(Object.isFrozen(DEFAULT_SEARCH_SETTINGS.record[0])).toBe(true);
    const other = await project({ encrypted: true });
    repo.lockProject(other.id);
    const r = runner();
    everything = false;
    expect(r.lockedNotChecked()).toBe(0);
    everything = true;
    expect(r.lockedNotChecked()).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The last round (after the second review: N1–N4, Q8)

describe("last round", () => {
  it("N1: a refusal for another rule stays not-allowed, even in a project that also lacks the legal basis (the engine refused the capture)", async () => {
    know(LINE, cr(ZORBLATT));
    const p = await project({ gov: GDPR(false) });
    const release = gated.hold(parseReference(LINE)!.text);
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    await until(() => gated.sent.length >= 2, "the lookup");
    // The way of acquiring is switched off after the lookup: the creation's capture is refused before its store.
    const { sha256 } = await repo.getGovernance(p.id);
    await repo.setGovernance(p.id, `${GDPR(false)}acquireMethods: [free_copy]\n`, { baseSha256: sha256 });
    release();
    await settled(p, added[0]!.id);
    expect((await entryOf(p, added[0]!.id))!).toMatchObject({ state: "failed", reason: { code: "not-allowed", by: "rules" } });
    expect(await sourcesOf(p)).toEqual([]);
  });

  it("N2: a project whose writes wait for the library to be reopened: stoppedFor says recovery-pending", async () => {
    const p = await project();
    const id = newId();
    await appendFindEntries(coreOf(), p.id, [{ id, projectId: p.id, typed: LINE, state: "looking-up", createdAt: new Date(NOW).toISOString(), updatedAt: new Date(NOW).toISOString(), attempts: 0 }], "add");
    // A change that fails and cannot be undone leaves the project refusing changes until the library is reopened.
    seams.failAuditAppendFor = p.id;
    seams.failUndo = "append";
    await expect(repo.createCollection(p.id, "Broken")).rejects.toThrow();
    seams.failAuditAppendFor = undefined;
    seams.failUndo = undefined;
    expect(recoveryPendingProjects(repo)).toContain(p.id);
    const r = runner();
    r.resume(p.id);
    await until(() => r.stoppedFor(p.id) !== null, "the runner to say so");
    expect(r.stoppedFor(p.id)).toEqual({ code: "recovery-pending" });
    expect(gated.sent).toEqual([]);
  });

  it("R528 M3: a project held until the library is opened again (an audit entry that failed at the opening): stoppedFor says reopen-pending", async () => {
    const p = await project();
    const id = newId();
    await appendFindEntries(coreOf(), p.id, [{ id, projectId: p.id, typed: LINE, state: "looking-up", createdAt: new Date(NOW).toISOString(), updatedAt: new Date(NOW).toISOString(), attempts: 0 }], "add");
    // As the opening leaves it when an audit append fails there (repo.ts), with no interrupted change.
    const st = coreOf().projects.get(p.id)!;
    st.recoveryPending = true;
    st.reopenToResume = true;
    const r = runner();
    r.resume(p.id);
    await until(() => r.stoppedFor(p.id) !== null, "the runner to say so");
    expect(r.stoppedFor(p.id)).toEqual({ code: "reopen-pending" });
    expect(FIND_STOPPED_TEXT["reopen-pending"]).toBe("This project takes no changes until the library is opened again. The warning on the library's main screen says why.");
    expect(gated.sent).toEqual([]);
  });

  it("N2: an unforeseen error while resuming: stoppedFor says unexpected; resume tries again", async () => {
    know(LINE, cr(ZORBLATT));
    const p = await project();
    const id = newId();
    await appendFindEntries(coreOf(), p.id, [{ id, projectId: p.id, typed: LINE, state: "looking-up", createdAt: new Date(NOW).toISOString(), updatedAt: new Date(NOW).toISOString(), attempts: 0 }], "add");
    // The project's list of sources fails once in a way nothing names (an I/O fault, say).
    const list = vi.spyOn(repo, "listSourceIds").mockImplementationOnce(() => {
      throw new Error("/secret/path EIO");
    });
    const r = runner();
    r.resume(p.id);
    await until(() => r.stoppedFor(p.id) !== null, "the runner to say so");
    expect(r.stoppedFor(p.id)).toEqual({ code: "unexpected" });
    expect(notes.join("\n")).not.toContain("/secret/path");
    expect(gated.sent).toEqual([]);
    list.mockRestore();
    r.resume(p.id);
    expect(r.stoppedFor(p.id)).toBeNull();
    await settled(p, id);
    expect((await entryOf(p, id))!.state).toBe("record-complete");
  });

  it("N3: OpenAlex paused for the day and Crossref finding nothing: not Not found; looking-up until the pause ends, reason budget; then asked again", async () => {
    know(LINE, cr(), "budget");
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    const id = added[0]!.id;
    await until(async () => (await entryOf(p, id))?.reason?.code === "budget" && timers.pending.size === 1, "the pause");
    const e = (await entryOf(p, id))!;
    expect(e.state).toBe("looking-up");
    expect(e.attempts).toBe(0);
    // The pause ends when OpenAlex said, past midnight UTC too (the fake clock is at 10:00).
    expect(e.nextTryAt).toBe("2026-11-14T00:27:00.000Z");
    // OpenAlex has its allowance back then: it is asked again, and only now, with every source answered,
    // may the entry say Not found (both find nothing).
    know(LINE, cr(), OA_EMPTY);
    const openAlexAsked = () => gated.sent.filter((x) => x.service === "openalex").length;
    const before = openAlexAsked();
    timers.advance(Date.parse("2026-11-14T00:27:00.000Z") - timers.now - 1);
    await new Promise((res) => setTimeout(res, 30));
    expect(openAlexAsked()).toBe(before);
    timers.advance(1);
    await settled(p, id);
    expect(openAlexAsked()).toBe(before + 2); // the line, then the words that can be its title (FR-1040)
    expect((await entryOf(p, id))!.state).toBe("not-found");
    expect((await entryOf(p, id))!.reason).toBeUndefined();
  });

  it("FR-1039: a new OpenAlex account's pace (429, wait 3 seconds) is no spent allowance: the entry is not put off till the day's reset", async () => {
    // The client gives up at once here (no retries of its own), so the entry goes the ordinary way: a minute, then again.
    know(LINE, cr(), "pace");
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    const id = added[0]!.id;
    await until(async () => !!(await entryOf(p, id))?.nextTryAt && timers.pending.size === 1, "the wait");
    const e = (await entryOf(p, id))!;
    expect(e).toMatchObject({ state: "looking-up", attempts: 1, nextTryAt: new Date(NOW + FIND_RETRY_DELAYS_MS[0]!).toISOString() });
    expect(e.reason?.code).not.toBe("budget");
    timers.advance(FIND_RETRY_DELAYS_MS[0]!);
    await settled(p, id);
    expect(gated.sent.filter((x) => x.service === "openalex")).toHaveLength(3); // refused; then the line, and the words that can be its title (FR-1040)
    expect((await entryOf(p, id))!.state).toBe("not-found");
  });

  it("N3: a source that failed and the rest finding nothing follows the ordinary retries", async () => {
    know(LINE, cr(), "fail");
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    await until(async () => (await entryOf(p, added[0]!.id))?.attempts === 1 && timers.pending.size === 1, "the retry");
    const e = (await entryOf(p, added[0]!.id))!;
    expect(e.state).toBe("looking-up");
    expect(e.nextTryAt).toBe(new Date(timers.now + FIND_RETRY_DELAYS_MS[0]!).toISOString());
  });

  it("N4: while the index cannot be trusted nothing starts and nothing is created; it goes on by itself once ready", async () => {
    know(LINE, cr(ZORBLATT));
    let ready = false;
    const p = await project();
    const r = runner({ indexReady: () => ready });
    const { added } = await r.add(p.id, [LINE]);
    await new Promise((res) => setTimeout(res, 100));
    expect(gated.sent).toEqual([]);
    expect(r.stoppedFor(p.id)).toEqual({ code: "index-not-ready" });
    ready = true;
    timers.advance(FIND_INDEX_WAIT_MS);
    await settled(p, added[0]!.id);
    expect(r.stoppedFor(p.id)).toBeNull();
    expect(await sourcesOf(p)).toHaveLength(1);
  });

  it("N4: a creation held back while the index is not ready, then made once", async () => {
    know(LINE, cr(ZORBLATT));
    let ready = true;
    const p = await project();
    const release = gated.hold(parseReference(LINE)!.text, "openalex");
    const r = runner({ indexReady: () => ready });
    const { added } = await r.add(p.id, [LINE]);
    await until(() => gated.sent.some((x) => x.service === "openalex"), "the lookup");
    ready = false;
    release();
    await new Promise((res) => setTimeout(res, 100));
    expect(await sourcesOf(p)).toEqual([]);
    expect((await entryOf(p, added[0]!.id))!.state).toBe("looking-up");
    await expect(r.choose(p.id, added[0]!.id, "w-anything")).rejects.toBeInstanceOf(FindIndexNotReadyError);
    ready = true;
    timers.advance(FIND_INDEX_WAIT_MS);
    await settled(p, added[0]!.id);
    await new Promise((res) => setTimeout(res, 50));
    expect(await sourcesOf(p)).toHaveLength(1);
    expect((await entryOf(p, added[0]!.id))!.state).toBe("record-complete");
  });

  it("Q8: at resume only source records made after the oldest waiting entry are read", async () => {
    const p = await project();
    // An older source (made now) and an entry made an hour later: the source cannot have been made for the entry.
    await repo.createSource(p.id, draftOf({ ...ZORBLATT, doi: undefined }), [], { provenance: plainProvenance() });
    const [older] = await sourcesOf(p);
    const later = new Date(Date.now() + 3_600_000).toISOString();
    await appendFindEntries(coreOf(), p.id, [{ id: newId(), projectId: p.id, typed: LINE, state: "looking-up", createdAt: later, updatedAt: later, attempts: 0 }], "add");
    const read = vi.spyOn(repo, "getSourceRecord");
    settings = { record: DEFAULT_SEARCH_SETTINGS.record.map((s) => ({ ...s, on: false })) };
    const r = runner();
    r.resume(p.id);
    await until(async () => [...(await queue(p)).values()][0]!.state === "failed", "the entry to be worked on");
    expect(read.mock.calls.map((c) => c[1])).not.toContain(older!.source.id);
    read.mockRestore();
  });
});

describe("last round (m1): the healing scan at resume reads only what it must", () => {
  it("old Not found, Failed and Already (not elsewhere) entries do not make resume read older source records", async () => {
    const p = await project();
    const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
    const stale = (state: FindState, extra: Partial<FindEntry> = {}): FindEntry => ({ id: newId(), projectId: p.id, typed: LINE, state, createdAt: hoursAgo(5), updatedAt: hoursAgo(4), attempts: 0, ...extra });
    await appendFindEntries(coreOf(), p.id, [stale("not-found"), stale("failed", { reason: { code: "unreachable" } }), stale("already", { duplicateOf: newId() })], "add");
    // A source made now, before the one waiting entry (made an hour from now): it cannot have been made for it.
    await repo.createSource(p.id, draftOf({ ...ZORBLATT, doi: undefined }), [], { provenance: plainProvenance() });
    const [older] = await sourcesOf(p);
    const later = new Date(Date.now() + 3_600_000).toISOString();
    await appendFindEntries(coreOf(), p.id, [{ id: newId(), projectId: p.id, typed: LINE, state: "looking-up", createdAt: later, updatedAt: later, attempts: 0 }], "add");
    const read = vi.spyOn(repo, "getSourceRecord");
    settings = { record: DEFAULT_SEARCH_SETTINGS.record.map((x) => ({ ...x, on: false })) };
    const r = runner();
    r.resume(p.id);
    await until(async () => [...(await queue(p)).values()].some((e) => e.state === "failed" && e.createdAt === later), "the waiting entry to be worked on");
    expect(read.mock.calls.map((c) => c[1])).not.toContain(older!.source.id);
    read.mockRestore();
  });
});

describe("R245: nothing of the runner writes after the library's lock is released", () => {
  const fileOf = (p: Project) => join(lib.root, p.folder, "find", "queue.jsonl");
  const bytesOf = (p: Project) => readFile(fileOf(p)).catch(() => Buffer.alloc(0));
  /** Holds the project's store turn (as an import would) until the returned function is called. */
  async function holdTurn(p: Project): Promise<{ free: () => void; done: Promise<void> }> {
    let free!: () => void;
    let inTurn = false;
    const done = serialStore(repo, p.id, async () => {
      inTurn = true;
      await new Promise<void>((res) => (free = res));
    });
    await until(() => inTurn, "the turn to be held");
    return { free, done };
  }
  /** An entry in "not-found" and one in "choose". */
  async function twoEntries(r: FindRunner, p: Project): Promise<{ none: FindEntry; choose: FindEntry }> {
    know("Zorblatt Variants of Habitus", cr({ ...ZORBLATT, doi: "10.5555/ao.f4.v1" }, { ...ZORBLATT, doi: "10.5555/ao.f4.v2", year: 2003 }));
    const { added } = await r.add(p.id, ["Nothing Matches Vorpalwick", "Zorblatt Variants of Habitus"]);
    await settled(p, added[0]!.id);
    await settled(p, added[1]!.id);
    const none = (await entryOf(p, added[0]!.id))!;
    const choose = (await entryOf(p, added[1]!.id))!;
    expect([none.state, choose.state]).toEqual(["not-found", "choose"]);
    return { none, choose };
  }

  it("acts held before their turn, stopAll called, released: nothing is written and every act is refused", async () => {
    const p = await project();
    const r = runner();
    const { none, choose } = await twoEntries(r, p);
    const before = await bytesOf(p);
    const turn = await holdTurn(p);
    const acts = [
      r.choose(p.id, choose.id, choose.candidates![0]!.id),
      r.retry(p.id, none.id),
      r.remove(p.id, none.id),
    ].map((a) => a.then(() => "done", (err: unknown) => err));
    await new Promise((res) => setTimeout(res, 30));
    const stopping = r.stopAll();
    turn.free();
    await turn.done;
    await stopping;
    for (const a of await Promise.all(acts)) expect(a).toBeInstanceOf(FindRunnerClosedError);
    // (R247 M4: an add takes no turn; after stopAll it is refused at once.)
    await expect(r.add(p.id, ["Another Line Entirely"])).rejects.toBeInstanceOf(FindRunnerClosedError);
    await new Promise((res) => setTimeout(res, 50));
    expect((await bytesOf(p)).equals(before)).toBe(true);
    expect(await sourcesOf(p)).toEqual([]);
  });

  it("acts held before their turn, stop(projectId) called, released: nothing is written and every act is refused", async () => {
    const p = await project();
    const r = runner();
    const { none, choose } = await twoEntries(r, p);
    const before = await bytesOf(p);
    const turn = await holdTurn(p);
    const acts = [
      r.choose(p.id, choose.id, null),
      r.confirmDuplicate(p.id, choose.id, true),
      r.addHereAsWell(p.id, choose.id),
      r.retry(p.id, none.id),
      r.remove(p.id, none.id),
    ].map((a) => a.then(() => "done", (err: unknown) => err));
    await new Promise((res) => setTimeout(res, 30));
    r.stop(p.id);
    turn.free();
    await turn.done;
    for (const a of await Promise.all(acts)) expect(a).toBeInstanceOf(FindProjectStoppedError);
    await expect(r.add(p.id, ["Another Line Entirely"])).rejects.toBeInstanceOf(FindProjectStoppedError);
    expect((await bytesOf(p)).equals(before)).toBe(true);
    // After resume the researcher can act again.
    r.resume(p.id);
    await r.retry(p.id, none.id);
  });

  it("an act inside its turn when stopAll is called: stopAll settles after it, within its bound", async () => {
    const p = await project();
    const order: string[] = [];
    let watched = "";
    // The act's own line, written inside its turn, is told by onChange (m3: the order is asserted).
    const r = runner({
      onChange: (e) => {
        changes.push(e);
        if (e.entryId === watched && e.state === "record-complete") order.push("act's line written");
      },
    });
    const { choose } = await twoEntries(r, p);
    watched = choose.id;
    let release!: () => void;
    let entered = false;
    runnerSeams.inAct = async () => {
      entered = true;
      await new Promise<void>((res) => (release = res));
    };
    const act = r.choose(p.id, choose.id, choose.candidates![0]!.id).then(
      () => order.push("act done"),
      () => order.push("act refused"),
    );
    await until(() => entered, "the act to be inside its turn");
    const t0 = Date.now();
    const stopping = r.stopAll().then(() => order.push("stopAll settled"));
    await new Promise((res) => setTimeout(res, 50));
    expect(order).toEqual([]);
    release();
    await Promise.all([act, stopping]);
    expect(Date.now() - t0).toBeLessThan(FIND_STOP_SETTLE_MS);
    // The act finished (its line written) before stopAll settled.
    expect(order.indexOf("act's line written")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("act's line written")).toBeLessThan(order.indexOf("stopAll settled"));
    expect(order).toContain("act done");
    // Whatever the act did, it did before stopAll settled: nothing changes afterwards.
    const after = await bytesOf(p);
    await new Promise((res) => setTimeout(res, 50));
    expect((await bytesOf(p)).equals(after)).toBe(true);
  });
});

describe("R247: a creation under way finishes before the lock goes; a half-made record is healed; adds never wait behind an import", () => {
  const held = () => {
    let release!: () => void;
    let entered = false;
    const gate = new Promise<void>((res) => (release = res));
    return {
      seam: async () => {
        entered = true;
        await gate;
      },
      entered: () => entered,
      release: () => release(),
    };
  };

  it(`(d) a creation held inside its turn when stopAll is called: stopAll waits past its bound (${FIND_STOP_SETTLE_MS} ms); the record and the entry's line are both there`, async () => {
    know(LINE, cr(ZORBLATT));
    const p = await project();
    const r = runner();
    const h = held();
    runnerSeams.inCreate = h.seam;
    const { added } = await r.add(p.id, [LINE]);
    await until(h.entered, "the creation to be under way");
    let settledAt = 0;
    const t0 = Date.now();
    const stopping = r.stopAll().then(() => (settledAt = Date.now()));
    await new Promise((res) => setTimeout(res, FIND_STOP_SETTLE_MS + 300));
    expect(settledAt).toBe(0);
    h.release();
    await stopping;
    expect(settledAt - t0).toBeGreaterThan(FIND_STOP_SETTLE_MS);
    const e = (await entryOf(p, added[0]!.id))!;
    const sources = await sourcesOf(p);
    expect(sources).toHaveLength(1);
    expect(e).toMatchObject({ state: "record-complete", sourceId: sources[0]!.source.id });
  }, 20_000);

  it("(d) an act held inside its turn when stopAll is called: stopAll waits past its bound; the act finishes", async () => {
    const p = await project();
    const r = runner();
    know("Zorblatt Variants of Habitus", cr({ ...ZORBLATT, doi: "10.5555/ao.f4.v1" }, { ...ZORBLATT, doi: "10.5555/ao.f4.v2", year: 2003 }));
    const { added } = await r.add(p.id, ["Zorblatt Variants of Habitus"]);
    await settled(p, added[0]!.id);
    const c = (await entryOf(p, added[0]!.id))!;
    expect(c.state).toBe("choose");
    const h = held();
    runnerSeams.inAct = h.seam;
    const act = r.choose(p.id, c.id, c.candidates![0]!.id);
    await until(h.entered, "the act to be inside its turn");
    let settledAt = 0;
    const stopping = r.stopAll().then(() => (settledAt = Date.now()));
    await new Promise((res) => setTimeout(res, FIND_STOP_SETTLE_MS + 300));
    expect(settledAt).toBe(0);
    h.release();
    expect((await act).state).toBe("record-complete");
    await stopping;
    expect(await sourcesOf(p)).toHaveLength(1);
  }, 20_000);

  for (const how of ["choose", "a duplicate answer"] as const) {
    it(`(e) M1: a lock between the record's creation and the entry's line, after ${how}, is healed at resume by a new runner`, async () => {
      const p = await project({ encrypted: true });
      let r = runner();
      let e: FindEntry;
      if (how === "choose") {
        know("Zorblatt Variants of Habitus", cr({ ...ZORBLATT, doi: "10.5555/ao.f4.v1" }, { ...ZORBLATT, doi: "10.5555/ao.f4.v2", year: 2003 }));
        const { added } = await r.add(p.id, ["Zorblatt Variants of Habitus"]);
        await settled(p, added[0]!.id);
        e = (await entryOf(p, added[0]!.id))!;
        expect(e.state).toBe("choose");
      } else {
        await repo.createSource(p.id, draftOf({ ...ZORBLATT, doi: undefined }), [], { provenance: plainProvenance() });
        know(LINE, cr(ZORBLATT));
        const { added } = await r.add(p.id, [LINE]);
        await settled(p, added[0]!.id);
        e = (await entryOf(p, added[0]!.id))!;
        expect(e.state).toBe("maybe-duplicate");
      }
      runnerSeams.afterCreate = () => {
        r.stop(p.id);
        repo.lockProject(p.id);
      };
      const press = how === "choose" ? r.choose(p.id, e.id, e.candidates![0]!.id) : r.confirmDuplicate(p.id, e.id, false);
      await expect(press).rejects.toBeTruthy();
      runnerSeams.afterCreate = undefined;
      await r.stopAll();
      await repo.unlockProject(p.id, "pw");
      const before = await sourcesOf(p);
      const made = before.filter((x) => x.source.provenance.captureMethod === "reference_lookup");
      expect(made).toHaveLength(1);
      expect((await entryOf(p, e.id))!.state).toBe(e.state);
      // A new runner (as after a close and reopen) heals it at resume.
      r = runner();
      r.resume(p.id);
      await until(async () => (await entryOf(p, e.id))!.state === "record-complete", "the entry to be healed");
      expect((await entryOf(p, e.id))!.sourceId).toBe(made[0]!.source.id);
      expect(await sourcesOf(p)).toHaveLength(before.length);
    });
  }

  it("(e) M2: a line the parser refuses is named by its number and its true cause, never by its text", async () => {
    const p = await project();
    const r = runner();
    const err = await r.add(p.id, ["Zorblatt Grammar of Habitus", "\u0000\u0007\u202e"]).catch((x: unknown) => x);
    expect(err).toBeInstanceOf(InvalidInputError);
    expect((err as Error).message).toContain("Line 2");
    expect((err as Error).message).toMatch(/cannot be shown/);
    expect((err as Error).message).not.toContain("Zorblatt");
    expect((await queue(p)).size).toBe(0);
  });

  it("(e) M4: an add while an import holds the project's store turn is written at once; stopAll waits for an add already writing", async () => {
    const p = await project();
    let releaseImport!: () => void;
    const importHeld = new Promise<void>((res) => (releaseImport = res));
    let inTurn = false;
    const imported = importLikeAttach(p, { ...ZORBLATT, doi: "10.5555/ao.f4.other" }, async () => {
      inTurn = true;
      await importHeld;
    });
    await until(() => inTurn, "the import to hold the turn");
    const r = runner();
    gated.hold(parseReference(LINE)!.text);
    const { added } = await r.add(p.id, [LINE]);
    expect((await entryOf(p, added[0]!.id))!.state).toBe("looking-up");
    releaseImport();
    await imported;
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Task F8 (R267): an author alone — the person, then their works. Made-up people and works.

describe("F8: an author alone — the person, then their works", () => {
  const NAME = "Ottoline Brackwater";
  const AFFIL = "University of Invented Studies";
  const oaPerson = (n: number, name: string, aff?: string) => ({ id: `https://openalex.org/A${n}`, display_name: name, works_count: 30, ...(aff ? { last_known_institutions: [{ display_name: aff }] } : {}) });
  const peopleOf = (list: unknown[], count = list.length) => ({ meta: { count, page: 1, per_page: 20 }, results: list });
  const oaWork = (n: number, title: string, date: string, doi?: string) => ({
    id: `https://openalex.org/W${n}`,
    title,
    display_name: title,
    publication_year: Number(date.slice(0, 4)),
    publication_date: date,
    type: "article",
    ...(doi ? { doi: `https://doi.org/${doi}` } : {}),
    primary_location: { source: { display_name: "Journal of Invented Studies", type: "journal" } },
    authorships: [{ author: { display_name: NAME } }],
  });
  /** A person's works, newest first: W1000 is the newest. */
  const worksFor = (n: number, title = (i: number) => `Tidal Ledger Number ${i}`) =>
    Array.from({ length: n }, (_, i) => oaWork(1000 + i, title(i), `${2025 - Math.floor(i / 12)}-${String(12 - (i % 12)).padStart(2, "0")}-01`, `10.5555/ao.f8.w${1000 + i}`));
  /** One person fits the name (the other does not cover "brackwater"), with `n` works. */
  function onePerson(n = 150): void {
    know(NAME, cr({ title: "Lanterns of the Estuary", family: "Brackwater", year: 2001, doi: "10.5555/ao.f8.lantern" }), OA_EMPTY);
    peopleAnswers.set(NAME, peopleOf([oaPerson(5001, NAME, AFFIL), oaPerson(5002, "Ottoline Brackwell")]));
    personWorks.set("A5001", worksFor(n));
  }
  /** Two people fit the name. */
  function twoPeople(): void {
    know(NAME, cr(), OA_EMPTY);
    peopleAnswers.set(NAME, peopleOf([oaPerson(5001, NAME, AFFIL), oaPerson(5003, "Ottoline M. Brackwater", "College of Made-up Things")]));
    personWorks.set("A5001", worksFor(20));
    personWorks.set("A5003", worksFor(5, (i) => `Harbour Accounts ${i}`));
  }
  /** The entry is in state `s`, and that change is committed (its event was sent: a read can show a line not yet committed, A2). */
  /** The works counted as added from an author's entry: those of the live entries made from it (R271 M5). */
  const addedFrom = async (p: Project, parentId: string) => [...(await queue(p)).values()].filter((e) => e.parentId === parentId).map((e) => e.work!);
  const stateIs = (p: Project, id: string, s: FindState) =>
    until(async () => changes.some((c) => c.entryId === id && c.state === s) && (await entryOf(p, id))?.state === s, `the entry to be ${s}`);
  /** The single-work answers for the works the mock knows: the list's title, and a second author only this answer carries (R273). */
  function singlesFor(id: string): void {
    for (const w of personWorks.get(id) ?? []) {
      const o = w as ReturnType<typeof oaWork>;
      singleWorks.set(o.id.slice("https://openalex.org/".length), { ...o, authorships: [...o.authorships, { author: { display_name: "Quentin Marsh" } }] });
    }
  }

  it("a line with a clear title makes no people request (with or without a year)", async () => {
    const p = await project();
    const CLEAR = "Quillfeather, Zorblatt Grammar of Habitus";
    know(CLEAR, cr(ZORBLATT), OA_EMPTY);
    know(LINE, cr(ZORBLATT), OA_EMPTY);
    const r = runner();
    const { added } = await r.add(p.id, [CLEAR]);
    await settled(p, added[0]!.id);
    const { added: a2 } = await r.add(p.id, [LINE]);
    await settled(p, a2[0]!.id);
    expect((await entryOf(p, added[0]!.id))!.state).toBe("record-complete");
    expect(askedPeople).toEqual([]);
    expect(sentF8).toEqual([]);
  });

  it("an author's name makes ONE people request; two fit: choose-person, nothing added", async () => {
    twoPeople();
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [NAME]);
    await stateIs(p, added[0]!.id, "choose-person");
    const e = (await entryOf(p, added[0]!.id))!;
    expect(askedPeople).toEqual([NAME]);
    expect(askedWorks).toEqual([]);
    expect(e.people!.map((x) => x.id)).toEqual(["A5001", "A5003"]);
    expect(e.people![0]).toEqual({ id: "A5001", name: NAME, affiliation: AFFIL, worksCount: 30, subjects: [] });
    expect(e.morePeople).toBeUndefined();
    expect(e.candidates).toBeUndefined();
    expect(repo.listSourceIds(p.id)).toEqual([]);
    expect((await queue(p)).size).toBe(1);
  });

  it("one person fits: straight to choose-works, newest first (one people request, two works pages)", async () => {
    onePerson(150);
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [NAME]);
    await stateIs(p, added[0]!.id, "choose-works");
    const e = (await entryOf(p, added[0]!.id))!;
    expect(askedPeople).toHaveLength(1);
    expect(askedWorks).toEqual([
      { id: "A5001", page: 1 },
      { id: "A5001", page: 2 },
    ]);
    expect(askedSingle).toEqual([]);
    expect(e.chosen).toBe("A5001");
    expect(e.people!.map((x) => x.id)).toEqual(["A5001"]);
    expect(e.works).toHaveLength(150);
    expect(e.works![0]!.id).toBe("W1000");
    const dates = e.works!.map((w) => w.issued!);
    expect([...dates].sort().reverse()).toEqual(dates);
    expect(e.moreWorks).toBeUndefined();
    expect(repo.listSourceIds(p.id)).toEqual([]);
  });

  it("FR-1040: two given names after the family name: a work called like them does not hide the person; with nobody of that name it is a choice", async () => {
    const p = await project();
    const r = runner();
    const typed = async (given: string, people: unknown[]) => {
      const line = `Brackwater, ${given}`;
      know(line, cr(), OA_EMPTY);
      know(given, cr(), { ...OA_EMPTY, results: [{ ...oaWork(900, given, "1990-01-01"), authorships: [{ author: { display_name: "Anna Brackwater" } }] }] });
      peopleAnswers.set(line, peopleOf(people));
      return (await r.add(p.id, [line])).added[0]!.id;
    };
    personWorks.set("A5001", worksFor(3));
    const known = await typed("Ottoline Maud", [oaPerson(5001, "Ottoline Maud Brackwater", AFFIL)]);
    await stateIs(p, known, "choose-works");
    expect((await entryOf(p, known))!.chosen).toBe("A5001");
    const nobody = await typed("Frame Ledgers", []);
    await stateIs(p, nobody, "choose");
    expect((await entryOf(p, nobody))!.candidates!.map((c) => c.title)).toEqual(["Frame Ledgers"]);
    expect(repo.listSourceIds(p.id)).toEqual([]);
  });

  it("FR-1040: the people search for two given names fails: the work called like them is offered at once, saying so", async () => {
    const p = await project();
    const line = "Brackwater, Frame Ledgers";
    know(line, cr(), OA_EMPTY);
    know("Frame Ledgers", cr(), { ...OA_EMPTY, results: [{ ...oaWork(900, "Frame Ledgers", "1990-01-01"), authorships: [{ author: { display_name: "Anna Brackwater" } }] }] });
    peopleAnswers.set(line, "fail");
    const id = (await runner().add(p.id, [line])).added[0]!.id;
    await stateIs(p, id, "choose");
    expect((await entryOf(p, id))!).toMatchObject({ reason: { code: "people-unavailable" }, attempts: 0 });
  });

  it("forty people: 20 listed, morePeople said, nothing added and no works asked", async () => {
    know("Smith", cr(), OA_EMPTY);
    peopleAnswers.set("Smith", peopleOf(Array.from({ length: 20 }, (_, i) => oaPerson(6000 + i, `${String.fromCharCode(65 + i)}. Smith`)), 40));
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, ["Smith"]);
    await stateIs(p, added[0]!.id, "choose-person");
    const e = (await entryOf(p, added[0]!.id))!;
    expect(e.people).toHaveLength(20);
    expect(e.morePeople).toBe(true);
    expect(askedWorks).toEqual([]);
    expect(repo.listSourceIds(p.id)).toEqual([]);
    expect((await queue(p)).size).toBe(1);
  });

  it("200 works with 1,000-character titles make a line the store accepts (fewer kept, moreWorks said)", async () => {
    know(NAME, cr(), OA_EMPTY);
    peopleAnswers.set(NAME, peopleOf([oaPerson(5001, NAME, "長".repeat(1000))]));
    personWorks.set("A5001", worksFor(230, (i) => `${i} ${"長".repeat(1000)}`));
    const p = await project({ encrypted: true });
    const r = runner();
    const { added } = await r.add(p.id, [NAME]);
    await stateIs(p, added[0]!.id, "choose-works");
    const e = (await entryOf(p, added[0]!.id))!;
    expect(e.works!.length).toBeGreaterThan(0);
    expect(e.works!.length).toBeLessThan(200);
    expect(e.moreWorks).toBe(true);
    expect(Buffer.byteLength(JSON.stringify({ ...e, added: e.works!.map((w) => w.id) }), "utf8")).toBeLessThanOrEqual(65_536);
  });

  it("choosePerson: only one of the entry's own people; the works are fetched and the entry is choose-works; a second press is refused in words", async () => {
    twoPeople();
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [NAME]);
    const id = added[0]!.id;
    await stateIs(p, id, "choose-person");
    const before = await readFile(join(lib.root, p.folder, "find", "queue.jsonl"));
    // A person id not among the entry's people (no request can make the app fetch an arbitrary author), or not an id.
    await expect(r.choosePerson(p.id, id, "A9999")).rejects.toBeInstanceOf(FindUnknownOptionError);
    await expect(r.choosePerson(p.id, id, "https://openalex.org/A5003")).rejects.toBeInstanceOf(InvalidInputError);
    expect(await readFile(join(lib.root, p.folder, "find", "queue.jsonl"))).toEqual(before);
    expect(askedWorks).toEqual([]);
    const pressed = await r.choosePerson(p.id, id, "A5003");
    expect(pressed).toMatchObject({ state: "looking-up", chosen: "A5003" });
    await expect(r.choosePerson(p.id, id, "A5003")).rejects.toBeInstanceOf(FindEntryStateError);
    await stateIs(p, id, "choose-works");
    const e = (await entryOf(p, id))!;
    expect(e.works!.map((w) => w.title)).toEqual(["Harbour Accounts 0", "Harbour Accounts 1", "Harbour Accounts 2", "Harbour Accounts 3", "Harbour Accounts 4"]);
    expect(e.people!.map((x) => x.id)).toEqual(["A5003"]);
    expect(askedPeople).toHaveLength(1);
    expect(askedWorks).toEqual([{ id: "A5003", page: 1 }]);
    // A press on an entry in another state is refused, and changes nothing.
    await expect(r.choosePerson(p.id, id, "A5003")).rejects.toBeInstanceOf(FindEntryStateError);
    expect(changes.filter((c) => c.entryId === id).map((c) => c.state)).toEqual(["looking-up", "choose-person", "looking-up", "choose-works"]);
  });

  it("ticking 3 works makes 3 entries, each checked for duplicates; each record comes from a fresh single-work request; the parent stays choose-works", async () => {
    onePerson(20);
    singlesFor("A5001");
    const p = await project();
    // One of the three is already in the project.
    await importLikeAttach(p, { doi: "10.5555/ao.f8.w1001", title: "Tidal Ledger Number 1", family: "Brackwater", year: 2025 });
    const r = runner();
    const { added } = await r.add(p.id, [NAME]);
    const pid = added[0]!.id;
    await stateIs(p, pid, "choose-works");
    const auditBefore = await auditText(p);
    const { added: kids, parent } = await r.chooseWorks(p.id, pid, ["W1000", "W1001", "W1002"]);
    expect(kids).toHaveLength(3);
    expect(parent).toMatchObject({ state: "choose-works" });
    expect(await addedFrom(p, pid)).toEqual(["W1000", "W1001", "W1002"]);
    for (const [i, k] of kids.entries()) {
      expect(k).toMatchObject({ parentId: pid, state: "looking-up", work: `W${1000 + i}`, typed: `Tidal Ledger Number ${i}, Brackwater`, candidates: [{ id: `W${1000 + i}`, title: `Tidal Ledger Number ${i}` }] });
    }
    // ONE governed write for the three entries and the parent's line.
    const newAudit = (await auditText(p)).slice(auditBefore.length).split("\n").filter((l) => l.includes("project.find."));
    expect(newAudit).toHaveLength(1);
    expect(newAudit[0]).toContain("project.find.add");
    for (const k of kids) await settled(p, k.id);
    const states = await Promise.all(kids.map(async (k) => (await entryOf(p, k.id))!.state));
    expect(states).toEqual(["record-complete", "already", "record-complete"]);
    expect(askedSingle.sort()).toEqual(["W1000", "W1001", "W1002"]);
    // No text search was made for them.
    expect(asked.filter((a) => a.text.includes("Tidal"))).toEqual([]);
    const made = await sourcesOf(p);
    expect(made).toHaveLength(3);
    const rec = made.find((s) => s.source.identifiers.doi === "10.5555/ao.f8.w1000")!.source;
    // The record comes from the fresh single-work answer (R267 c): it holds the second author only that answer carries.
    expect(rec.title.variants[0]!.value).toBe("Tidal Ledger Number 0");
    expect(rec.creators.map((c) => c.family)).toEqual(["Brackwater", "Marsh"]);
    expect(rec.provenance).toMatchObject({ captureMethod: "reference_lookup", identification: { method: "find-chosen", confidence: 1 } });
    expect((await entryOf(p, pid))!.state).toBe("choose-works");
  });

  for (const point of ["before-changes", "before-audit", "before-marker-delete"] as const) {
    it(`ticking 3 works makes 3 entries with the parent's line in one write: a crash at ${point} leaves all or none`, async () => {
      onePerson(10);
      const p = await project();
      const r = runner();
      const { added } = await r.add(p.id, [NAME]);
      const pid = added[0]!.id;
      await stateIs(p, pid, "choose-works");
      seams.crashAt = point;
      await expect(r.chooseWorks(p.id, pid, ["W1000", "W1001", "W1002"])).rejects.toBeInstanceOf(SimulatedCrash);
      for (const x of runners) await x.stopAll();
      runners = [];
      handle.close();
      await lib.close();
      lib = await openLibrary(lib.root, mkDeps());
      handle = new IndexHandle(lib.root);
      repo = await repoFor();
      const q = await queue(p);
      const kids = [...q.values()].filter((e) => e.parentId === pid);
      if (point === "before-marker-delete") {
        expect(kids).toHaveLength(3);
        expect(kids.map((k) => k.work)).toEqual(["W1000", "W1001", "W1002"]);
      } else {
        expect(kids).toHaveLength(0);
      }
    });
  }

  it("the parent stays choose-works and a second tick adds more; an id already added is refused by its position; a duplicate in one call counts once", async () => {
    onePerson(20);
    singlesFor("A5001");
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [NAME]);
    const pid = added[0]!.id;
    await stateIs(p, pid, "choose-works");
    await r.chooseWorks(p.id, pid, ["W1000", "W1001"]);
    const err = await r.chooseWorks(p.id, pid, ["W1005", "W1001"]).catch((x: unknown) => x);
    expect(err).toBeInstanceOf(FindAlreadyAddedError);
    expect((err as Error).message).toBe("Work 2 was already added from this entry. Nothing was added.");
    expect([...(await queue(p)).values()].filter((e) => e.parentId === pid)).toHaveLength(2);
    const second = await r.chooseWorks(p.id, pid, ["W1005", "W1006", "W1005"]);
    expect(second.added.map((k) => k.work)).toEqual(["W1005", "W1006"]);
    expect(second.parent).toMatchObject({ state: "choose-works" });
    expect(await addedFrom(p, pid)).toEqual(["W1000", "W1001", "W1005", "W1006"]);
  });

  it("51 ids are refused; so is none, an id that is not W-digits, and a works id not among the entry's works; and a press on another state", async () => {
    onePerson(60);
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [NAME]);
    const pid = added[0]!.id;
    await stateIs(p, pid, "choose-works");
    const before = await readFile(join(lib.root, p.folder, "find", "queue.jsonl"));
    const ids = Array.from({ length: 51 }, (_, i) => `W${1000 + i}`);
    await expect(r.chooseWorks(p.id, pid, ids)).rejects.toThrow("At most 50 works can be added at once. Nothing was added.");
    await expect(r.chooseWorks(p.id, pid, [])).rejects.toBeInstanceOf(InvalidInputError);
    await expect(r.chooseWorks(p.id, pid, ["W1000", "A5001"])).rejects.toBeInstanceOf(InvalidInputError);
    await expect(r.chooseWorks(p.id, pid, ["W1000", "W99999"])).rejects.toBeInstanceOf(FindUnknownOptionError);
    expect(await readFile(join(lib.root, p.folder, "find", "queue.jsonl"))).toEqual(before);
    // Exactly 50 is fine.
    const { added: kids } = await r.chooseWorks(p.id, pid, ids.slice(0, 50));
    expect(kids).toHaveLength(50);
    // An entry in another state (an added work's own entry) takes no tick.
    await expect(r.chooseWorks(p.id, kids[0]!.id, ["W1000"])).rejects.toBeInstanceOf(FindEntryStateError);
    await expect(r.choosePerson(p.id, pid, "A5001")).rejects.toBeInstanceOf(FindEntryStateError);
  });

  it("the queue full: a tick is refused whole with the plan's sentence, and nothing is written", async () => {
    onePerson(10);
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [NAME]);
    const pid = added[0]!.id;
    await stateIs(p, pid, "choose-works");
    const at = new Date(NOW).toISOString();
    const filler = Array.from({ length: FIND_QUEUE_MAX - 2 }, () => ({ id: newId(), projectId: p.id, typed: "filler line", state: "not-found" as const, createdAt: at, updatedAt: at, attempts: 0 }));
    await appendFindEntries(coreOf(), p.id, filler, "add");
    const before = await readFile(join(lib.root, p.folder, "find", "queue.jsonl"));
    const err = await r.chooseWorks(p.id, pid, ["W1000", "W1001"]).catch((x: unknown) => x);
    expect(err).toBeInstanceOf(FindQueueFullError);
    expect((err as Error).message).toBe("The queue holds 500 entries. Remove some finished ones first.");
    expect(await readFile(join(lib.root, p.folder, "find", "queue.jsonl"))).toEqual(before);
    expect((await r.chooseWorks(p.id, pid, ["W1000"])).added).toHaveLength(1);
  });

  it("the daily allowance used up in the middle (the second works page): the entry waits with budget, nothing half-stored, and resumes", async () => {
    onePerson(150);
    worksTrouble.set("A5001:2", "budget");
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [NAME]);
    const id = added[0]!.id;
    await until(async () => (await entryOf(p, id))?.reason?.code === "budget", "the entry to wait for the allowance");
    const e = (await entryOf(p, id))!;
    expect(e).toMatchObject({ state: "looking-up", chosen: "A5001", nextTryAt: "2026-11-14T00:27:00.000Z", attempts: 0 });
    expect(e.works).toBeUndefined();
    expect(e.people!.map((x) => x.id)).toEqual(["A5001"]);
    // Paused: nothing more is asked of OpenAlex's searches meanwhile.
    timers.advance(60 * 60_000);
    await new Promise((res) => setTimeout(res, 50));
    expect(askedWorks).toHaveLength(2);
    // At the time told the allowance is back: the works are asked again (not the people; page 1 is in the lookup
    // cache), and the entry is choose-works.
    worksTrouble.clear();
    timers.advance(Date.parse("2026-11-14T00:27:00.000Z") - timers.now + 1);
    await stateIs(p, id, "choose-works");
    expect(askedPeople).toHaveLength(1);
    expect(askedWorks.map((w) => w.page)).toEqual([1, 2, 2]);
    expect((await entryOf(p, id))!.works).toHaveLength(150);
  });

  it("the people search meeting the spent allowance with NO work candidate: the entry waits with budget (R283 a: as F8 ruled)", async () => {
    know(NAME, cr(), OA_EMPTY);
    peopleAnswers.set(NAME, "budget");
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [NAME]);
    await until(async () => (await entryOf(p, added[0]!.id))?.reason?.code === "budget", "the entry to wait");
    expect((await entryOf(p, added[0]!.id))!).toMatchObject({ state: "looking-up", nextTryAt: "2026-11-14T00:27:00.000Z" });
    expect((await entryOf(p, added[0]!.id))!.candidates).toBeUndefined();
  });

  it("a people search or a works page that fails goes the ordinary retry way", async () => {
    onePerson(150);
    worksTrouble.set("A5001:2", "fail");
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [NAME]);
    const id = added[0]!.id;
    await until(async () => (await entryOf(p, id))?.attempts === 1, "the first retry to be planned");
    expect((await entryOf(p, id))!).toMatchObject({ state: "looking-up", chosen: "A5001", nextTryAt: new Date(NOW + FIND_RETRY_DELAYS_MS[0]!).toISOString() });
    expect((await entryOf(p, id))!.works).toBeUndefined();
    worksTrouble.clear();
    await until(() => timers.pending.size > 0, "the retry's timer");
    timers.advance(FIND_RETRY_DELAYS_MS[0]!);
    await stateIs(p, id, "choose-works");
    expect(askedPeople).toHaveLength(1);
  });

  it("a child whose single-work request fails is retried by its id; Try again asks the same work again, never a text search", async () => {
    onePerson(5);
    singleWorks.set("W1000", "fail");
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [NAME]);
    await stateIs(p, added[0]!.id, "choose-works");
    const { added: kids } = await r.chooseWorks(p.id, added[0]!.id, ["W1000"]);
    const kid = kids[0]!.id;
    for (let i = 0; i < FIND_RETRY_DELAYS_MS.length; i++) {
      await until(async () => (await entryOf(p, kid))!.attempts === i + 1, "the retry");
      await until(() => timers.pending.size > 0, "the retry's timer");
      timers.advance(FIND_RETRY_DELAYS_MS[i]!);
    }
    await settled(p, kid);
    expect(askedSingle).toEqual(["W1000", "W1000", "W1000", "W1000"]);
    expect((await entryOf(p, kid))!).toMatchObject({ state: "failed", reason: { code: "unreachable" }, work: "W1000" });
    singlesFor("A5001");
    const again = await r.retry(p.id, kid);
    expect(again).toMatchObject({ state: "looking-up", work: "W1000", parentId: added[0]!.id });
    await settled(p, kid);
    expect((await entryOf(p, kid))!.state).toBe("record-complete");
    expect(asked.filter((a) => a.text.includes("Tidal"))).toEqual([]);
  });

  it("no name, title, affiliation or OpenAlex id in any audit entry, note or event", async () => {
    twoPeople();
    singlesFor("A5003");
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [NAME]);
    const id = added[0]!.id;
    await stateIs(p, id, "choose-person");
    await r.choosePerson(p.id, id, "A5003");
    await stateIs(p, id, "choose-works");
    const { added: kids } = await r.chooseWorks(p.id, id, ["W1000", "W1001"]);
    for (const k of kids) await settled(p, k.id);
    const audit = await auditText(p);
    const said = [audit, notes.join("\n"), JSON.stringify(changes)].join("\n");
    for (const w of ["Ottoline", "Brackwater", AFFIL, "Made-up Things", "Harbour Accounts", "A5003", "A5001", "W1000", "W1001", "Invented Studies"]) {
      expect(said.includes(w), `"${w}" was audited, noted or sent`).toBe(false);
    }
    for (const c of changes) expect(Object.keys(c).sort()).toEqual(["entryId", "projectId", "state"]);
    expect(audit).toContain("project.find.add");
  });

  // FR-709: a chosen person's works are OpenAlex's alone. With OpenAlex both switched off and forbidden by the rules,
  // the reason is the rules' (as in the copy part); with only one of the two, that one's, as before.
  for (const [forbidden, reason] of [
    ["both", { code: "not-allowed", by: "rules" }],
    ["rules", { code: "not-allowed", by: "rules" }],
    ["settings", { code: "switched-off", by: "settings" }],
  ] as const) {
    it(`FR-709: a person chosen, then OpenAlex forbidden by ${forbidden === "both" ? "the settings and the rules" : `the ${forbidden} alone`}: failed, by ${reason.by}; no works asked`, async () => {
      twoPeople();
      const p = await project();
      const r = runner();
      const { added } = await r.add(p.id, [NAME]);
      const id = added[0]!.id;
      await stateIs(p, id, "choose-person");
      if (forbidden !== "settings") await writeFile(join(lib.root, p.folder, "governance.yaml"), GOV().replace("[crossref, openalex]", "[crossref]"));
      if (forbidden !== "rules") settings = { record: [{ id: "crossref", on: true }, { id: "openalex", on: false }] };
      await r.choosePerson(p.id, id, "A5003");
      await stateIs(p, id, "failed");
      expect((await entryOf(p, id))!).toMatchObject({ state: "failed", reason });
      expect(askedWorks).toEqual([]);
    });
  }

  // R767 (Minor 3): the same for a work added from a person's list (OpenAlex's alone too).
  for (const [forbidden, reason] of [
    ["both", { code: "not-allowed", by: "rules" }],
    ["rules", { code: "not-allowed", by: "rules" }],
    ["settings", { code: "switched-off", by: "settings" }],
  ] as const) {
    it(`FR-709 (R767): a work added from a person's list, then OpenAlex forbidden by ${forbidden === "both" ? "the settings and the rules" : `the ${forbidden} alone`}: failed, by ${reason.by}; the work is not asked`, async () => {
      onePerson(5);
      singlesFor("A5001");
      const p = await project();
      const r = runner();
      const { added } = await r.add(p.id, [NAME]);
      await stateIs(p, added[0]!.id, "choose-works");
      if (forbidden !== "settings") await writeFile(join(lib.root, p.folder, "governance.yaml"), GOV().replace("[crossref, openalex]", "[crossref]"));
      if (forbidden !== "rules") settings = { record: [{ id: "crossref", on: true }, { id: "openalex", on: false }] };
      const { added: kids } = await r.chooseWorks(p.id, added[0]!.id, ["W1000"]);
      await stateIs(p, kids[0]!.id, "failed");
      expect((await entryOf(p, kids[0]!.id))!).toMatchObject({ state: "failed", reason });
      expect(askedSingle).toEqual([]);
    });
  }

  // R767 (Minor 4): Elicit the only source on and allowed, and no key saved — for a person chosen or a work added, the
  // rules forbidding OpenAlex are named before the missing key (the researcher is not sent to save a key first).
  for (const kind of ["person", "added"] as const) {
    for (const rules of ["forbid", "allow"] as const) {
      it(`FR-709 (R767): ${kind === "person" ? "a person chosen" : "a work added"}, Elicit the only source on, no key, the rules ${rules === "forbid" ? "forbidding OpenAlex: the rules are named" : "allowing OpenAlex: OpenAlex's switch is named, not the key (R782, FR-796)"}`, async () => {
        if (kind === "person") twoPeople();
        else {
          onePerson(5);
          singlesFor("A5001");
        }
        const p = await project();
        const r = runner();
        const { added } = await r.add(p.id, [NAME]);
        await stateIs(p, added[0]!.id, kind === "person" ? "choose-person" : "choose-works");
        const list = rules === "forbid" ? "[crossref, elicit]" : "[crossref, openalex, elicit]";
        await writeFile(join(lib.root, p.folder, "governance.yaml"), GOV("vendors:\n  - id: elicit\n").replace("[crossref, openalex]", list));
        settings = { record: DEFAULT_SEARCH_SETTINGS.record.map((s) => ({ ...s, on: s.id === "elicit" })) };
        const id = kind === "person" ? (await r.choosePerson(p.id, added[0]!.id, "A5003"), added[0]!.id) : (await r.chooseWorks(p.id, added[0]!.id, ["W1000"])).added[0]!.id;
        await stateIs(p, id, "failed");
        expect((await entryOf(p, id))!).toMatchObject({ state: "failed", reason: rules === "forbid" ? { code: "not-allowed", by: "rules" } : { code: "switched-off", by: "settings" } });
        if (kind === "person") expect(askedWorks).toEqual([]);
        expect(askedSingle).toEqual([]);
      });
    }
  }

  // R782 (FR-796): with OpenAlex switched off and no Elicit key, a person chosen or a work added names the switch; a key
  // saved then changes nothing (Try again comes back to the same reason, nothing asked); OpenAlex switched on wakes it.
  for (const kind of ["person", "added"] as const) {
    it(`R782 (FR-796): ${kind === "person" ? "a person chosen" : "a work added"}, OpenAlex switched off and no key: "switched off"; a key saved changes nothing; OpenAlex switched on wakes it and it is asked`, async () => {
      if (kind === "person") twoPeople();
      else {
        onePerson(5);
        singlesFor("A5001");
      }
      const p = await project({ gov: GOV("vendors:\n  - id: elicit\n").replace("[crossref, openalex]", "[crossref, openalex, elicit]") });
      let key: string | undefined;
      const r = runner({ elicitKey: async () => key });
      const { added } = await r.add(p.id, [NAME]);
      await stateIs(p, added[0]!.id, kind === "person" ? "choose-person" : "choose-works");
      settings = { ...settings, record: DEFAULT_SEARCH_SETTINGS.record.map((s) => ({ ...s, on: s.id === "elicit" })) };
      const id = kind === "person" ? (await r.choosePerson(p.id, added[0]!.id, "A5003"), added[0]!.id) : (await r.chooseWorks(p.id, added[0]!.id, ["W1000"])).added[0]!.id;
      await stateIs(p, id, "failed");
      expect((await entryOf(p, id))!).toMatchObject({ state: "failed", reason: { code: "switched-off", by: "settings" } });
      expect(FIND_REASON_TEXT["switched-off"]).toBe("Switched off in Search sources.");
      // What was asked before the choice (a work added: the person's list of works) is the measure.
      const [works, singles] = [askedWorks.length, askedSingle.length];
      if (kind === "person") expect(works).toBe(0);
      expect(singles).toBe(0);
      // The key is saved, and Try again: the same reason, nothing asked.
      key = "elk-RECOGNISABLE-7f20c1";
      const seen = changes.filter((c) => c.entryId === id).length;
      await r.retry(p.id, id);
      await until(() => changes.filter((c) => c.entryId === id).length >= seen + 2, "Try again to come back");
      await stateIs(p, id, "failed");
      expect((await entryOf(p, id))!).toMatchObject({ state: "failed", reason: { code: "switched-off", by: "settings" } });
      expect(askedWorks.length).toBe(works);
      expect(askedSingle.length).toBe(singles);
      // OpenAlex switched on (the key still saved, or not: OpenAlex needs none): the save of Search sources wakes it.
      key = undefined;
      settings = { ...settings, record: DEFAULT_SEARCH_SETTINGS.record.map((s) => ({ ...s, on: s.id === "elicit" || s.id === "openalex" })) };
      await r.wakeSettings(p.id);
      if (kind === "person") await until(() => askedWorks.length > works, "the person's works to be asked");
      else await until(() => askedSingle.length > 0, "the work to be asked");
      expect((await entryOf(p, id))!.reason?.code).not.toBe("needs-key");
    });
  }

  it("OpenAlex refused by the rules or switched off: no people request, the works search decides as before", async () => {
    know(NAME, cr(), OA_EMPTY);
    peopleAnswers.set(NAME, peopleOf([oaPerson(5001, NAME)]));
    const p = await project({ gov: GOV().replace("[crossref, openalex]", "[crossref]") });
    const r = runner();
    const { added } = await r.add(p.id, [NAME]);
    await settled(p, added[0]!.id);
    expect((await entryOf(p, added[0]!.id))!.state).toBe("not-found");
    settings = { record: [{ id: "crossref", on: true }, { id: "openalex", on: false }] };
    const q = await project();
    const { added: a2 } = await r.add(q.id, [NAME]);
    await settled(q, a2[0]!.id);
    expect(askedPeople).toEqual([]);
  });

  // -------------------------------------------------------------------------------------------------------------
  // Round 2 (R270 d, e; R271)

  it("I1: one person fits but OpenAlex reports more than twenty: choose-person with that one, morePeople, no works asked", async () => {
    know(NAME, cr(), OA_EMPTY);
    const others = Array.from({ length: 19 }, (_, i) => oaPerson(7000 + i, `${String.fromCharCode(65 + i)}. Quillon`));
    peopleAnswers.set(NAME, peopleOf([oaPerson(5001, NAME, AFFIL), ...others], 40));
    personWorks.set("A5001", worksFor(5));
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [NAME]);
    await stateIs(p, added[0]!.id, "choose-person");
    const e = (await entryOf(p, added[0]!.id))!;
    expect(e.people!.map((x) => x.id)).toEqual(["A5001"]);
    expect(e.morePeople).toBe(true);
    expect(askedWorks).toEqual([]);
  });

  it("R270 d: J. Smith against John Smith and Jane Smith: choose-person", async () => {
    know("J. Smith", cr(), OA_EMPTY);
    peopleAnswers.set("J. Smith", peopleOf([oaPerson(5101, "John Smith"), oaPerson(5102, "Jane Smith"), oaPerson(5103, "Adam Smith")]));
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, ["J. Smith"]);
    await stateIs(p, added[0]!.id, "choose-person");
    expect((await entryOf(p, added[0]!.id))!.people!.map((x) => x.id)).toEqual(["A5101", "A5102"]);
  });

  it("R270 d: P. Bourdieu with one Pierre Bourdieu: choose-person (not straight to works); Pierre Bourdieu: choose-works as before", async () => {
    for (const line of ["P. Bourdieu", "Pierre Bourdieu"]) {
      know(line, cr(), OA_EMPTY);
      peopleAnswers.set(line, peopleOf([oaPerson(5201, "Pierre Bourdieu"), oaPerson(5202, "Marie-Claire Bourdieu")]));
    }
    personWorks.set("A5201", worksFor(3));
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, ["P. Bourdieu"]);
    await stateIs(p, added[0]!.id, "choose-person");
    expect((await entryOf(p, added[0]!.id))!.people!.map((x) => x.id)).toEqual(["A5201"]);
    expect(askedWorks).toEqual([]);
    const { added: a2 } = await r.add(p.id, ["Pierre Bourdieu"]);
    await stateIs(p, a2[0]!.id, "choose-works");
    expect(askedWorks).toEqual([{ id: "A5201", page: 1 }]);
  });

  it("R270 e: each person carries up to three subject names from the same answer, never another request", async () => {
    twoPeople();
    peopleAnswers.set(NAME, peopleOf([{ ...oaPerson(5001, NAME, AFFIL), topics: [{ display_name: "Coastal Ledgers" }, { display_name: "Tidal Accounts" }] }, oaPerson(5003, "Ottoline M. Brackwater")]));
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [NAME]);
    await stateIs(p, added[0]!.id, "choose-person");
    const e = (await entryOf(p, added[0]!.id))!;
    expect(e.people!.map((x) => x.subjects)).toEqual([["Coastal Ledgers", "Tidal Accounts"], []]);
    expect(askedPeople).toHaveLength(1);
  });

  it("M3: a single-work answer for another id ends that entry not found at once (no retries); the allowance spent there is the budget wait", async () => {
    onePerson(5);
    singlesFor("A5001");
    const w1 = singleWorks.get("W1001") as Record<string, unknown>;
    singleWorks.set("W1000", { ...w1 });
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [NAME]);
    await stateIs(p, added[0]!.id, "choose-works");
    const { added: kids } = await r.chooseWorks(p.id, added[0]!.id, ["W1000"]);
    await settled(p, kids[0]!.id);
    expect((await entryOf(p, kids[0]!.id))!).toMatchObject({ state: "not-found", attempts: 0 });
    expect(askedSingle).toEqual(["W1000"]);
    expect(repo.listSourceIds(p.id)).toEqual([]);
    // A 429 that shows the allowance spent, on a single work.
    singleWorks.set("W1002", "budget");
    const { added: k2 } = await r.chooseWorks(p.id, added[0]!.id, ["W1002"]);
    await until(async () => (await entryOf(p, k2[0]!.id))?.reason?.code === "budget", "the child to wait for the allowance");
    expect((await entryOf(p, k2[0]!.id))!).toMatchObject({ state: "looking-up", attempts: 0, nextTryAt: "2026-11-14T00:27:00.000Z" });
  });

  for (const [what, change] of [
    ["another DOI", { doi: "https://doi.org/10.5555/something.else" }],
    ["another title", { title: "Something Else Entirely", display_name: "Something Else Entirely" }],
  ] as const) {
    it(`M4: the fresh record of a ticked work with the same id but ${what}: choose with that one fresh candidate, nothing created`, async () => {
      onePerson(5);
      singlesFor("A5001");
      singleWorks.set("W1000", { ...(singleWorks.get("W1000") as object), ...change });
      const p = await project();
      const r = runner();
      const { added } = await r.add(p.id, [NAME]);
      await stateIs(p, added[0]!.id, "choose-works");
      const { added: kids } = await r.chooseWorks(p.id, added[0]!.id, ["W1000"]);
      await settled(p, kids[0]!.id);
      const e = (await entryOf(p, kids[0]!.id))!;
      expect(e.state).toBe("choose");
      expect(e.candidates).toHaveLength(1);
      expect(e.candidates![0]!.id).toBe("W1000");
      if (what === "another DOI") expect(e.candidates![0]!.identifiers.doi).toBe("10.5555/something.else");
      else expect(e.candidates![0]!.title).toBe("Something Else Entirely");
      expect(repo.listSourceIds(p.id)).toEqual([]);
      // The researcher may take it: the record is made from that fresh candidate.
      const done = await r.choose(p.id, kids[0]!.id, "W1000");
      expect(done.state).toBe("record-complete");
    });
  }

  it("R273 I2: a ticked work with no DOI whose fresh title only begins with the kept one: choose, nothing created", async () => {
    onePerson(5);
    personWorks.set("A5001", [{ ...oaWork(1000, "The State", "2025-12-01"), doi: undefined }]);
    singleWorks.set("W1000", { ...oaWork(1000, "The Statesman's Yearbook", "2025-12-01"), doi: undefined });
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [NAME]);
    await stateIs(p, added[0]!.id, "choose-works");
    const { added: kids } = await r.chooseWorks(p.id, added[0]!.id, ["W1000"]);
    await settled(p, kids[0]!.id);
    const e = (await entryOf(p, kids[0]!.id))!;
    expect(e.state).toBe("choose");
    expect(e.candidates![0]!.title).toBe("The Statesman's Yearbook");
    expect(repo.listSourceIds(p.id)).toEqual([]);
  });

  it("M4: same id, same DOI and title: record complete as now", async () => {
    onePerson(5);
    singlesFor("A5001");
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [NAME]);
    await stateIs(p, added[0]!.id, "choose-works");
    const { added: kids } = await r.chooseWorks(p.id, added[0]!.id, ["W1000"]);
    await settled(p, kids[0]!.id);
    expect((await entryOf(p, kids[0]!.id))!.state).toBe("record-complete");
    const made = await sourcesOf(p);
    // The record comes from the fresh single-work answer: it holds the second author only that answer carries.
    expect(made[0]!.source.creators.map((c) => c.family)).toEqual(["Brackwater", "Marsh"]);
  });

  for (const [what, fresh, state] of [
    ["the same full title is the same work: record complete", (full: string) => full, "record-complete"],
    ["a full title differing in an early word is not: choose, no source", (full: string) => full.replace("Long", "Wide"), "choose"],
  ] as const) {
    it(`R273 I2: a list title longer than the limit is kept cut; ${what}`, async () => {
      const full = `Tidal Ledger Long${" commercialization of human feeling".repeat(20)}`;
      onePerson(5);
      personWorks.set("A5001", [oaWork(1000, full, "2025-12-01", "10.5555/ao.f8.w1000")]);
      singleWorks.set("W1000", oaWork(1000, fresh(full), "2025-12-01", "10.5555/ao.f8.w1000"));
      const p = await project();
      const r = runner();
      const { added } = await r.add(p.id, [NAME]);
      await stateIs(p, added[0]!.id, "choose-works");
      const { added: kids } = await r.chooseWorks(p.id, added[0]!.id, ["W1000"]);
      await settled(p, kids[0]!.id);
      expect((await entryOf(p, kids[0]!.id))!.state).toBe(state);
      expect(repo.listSourceIds(p.id)).toHaveLength(state === "choose" ? 0 : 1);
    });
  }

  it("M5: tick, remove the added entry, tick again: added again; two calls at once with the same id add it once", async () => {
    onePerson(10);
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [NAME]);
    const pid = added[0]!.id;
    await stateIs(p, pid, "choose-works");
    const { added: k1 } = await r.chooseWorks(p.id, pid, ["W1005"]);
    await expect(r.chooseWorks(p.id, pid, ["W1005"])).rejects.toBeInstanceOf(FindAlreadyAddedError);
    await r.remove(p.id, k1[0]!.id);
    expect(await addedFrom(p, pid)).toEqual([]);
    const { added: k2 } = await r.chooseWorks(p.id, pid, ["W1005"]);
    expect(k2[0]!.work).toBe("W1005");
    expect(await addedFrom(p, pid)).toEqual(["W1005"]);
    const both = await Promise.allSettled([r.chooseWorks(p.id, pid, ["W1006"]), r.chooseWorks(p.id, pid, ["W1006"])]);
    expect(both.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect((both.find((x) => x.status === "rejected") as PromiseRejectedResult).reason).toBeInstanceOf(FindAlreadyAddedError);
    expect(await addedFrom(p, pid)).toEqual(["W1005", "W1006"]);
  });

  it("M6: morePeople is dropped once a person is chosen", async () => {
    know("Smith", cr(), OA_EMPTY);
    peopleAnswers.set("Smith", peopleOf(Array.from({ length: 20 }, (_, i) => oaPerson(6000 + i, `${String.fromCharCode(65 + i)}. Smith`)), 40));
    personWorks.set("A6003", worksFor(4));
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, ["Smith"]);
    await stateIs(p, added[0]!.id, "choose-person");
    expect((await entryOf(p, added[0]!.id))!.morePeople).toBe(true);
    const pressed = await r.choosePerson(p.id, added[0]!.id, "A6003");
    expect(pressed.morePeople).toBeUndefined();
    await stateIs(p, added[0]!.id, "choose-works");
    expect((await entryOf(p, added[0]!.id))!.morePeople).toBeUndefined();
  });

  // -------------------------------------------------------------------------------------------------------------
  // Task F8b (R279): an author's name that is also a title — the app asks, and offers both.

  describe("F8b (R279): a name that is also a title", () => {
    /** A reference work's entry TITLED with the person's name (as Who's Who holds one), and another work of hers. */
    const ENTRY: Work = { title: NAME, family: "Editors", year: 2004, doi: "10.5555/ao.f8b.entry" };
    const LANTERN: Work = { title: "Lanterns of the Estuary", family: "Brackwater", year: 2001, doi: "10.5555/ao.f8.lantern" };
    const SHORT = "Lanterns of the Estuary";
    /** The works search finds the entry titled with the name; the people search finds `ppl`. */
    function titled(ppl: unknown[], count?: number, line = NAME, entry: Work = ENTRY): void {
      know(line, cr(entry, LANTERN), OA_EMPTY);
      peopleAnswers.set(line, peopleOf(ppl, count));
    }
    const TWO = () => [oaPerson(5001, NAME, AFFIL), oaPerson(5003, "Ottoline M. Brackwater", "College of Made-up Things")];
    const ONE = () => [oaPerson(5001, NAME, AFFIL), oaPerson(5002, "Ottoline Brackwell")];
    const queueFile = (p: Project) => readFile(join(lib.root, p.folder, "find", "queue.jsonl"));
    const reopen = async () => {
      for (const x of runners) await x.stopAll();
      runners = [];
      handle.close();
      await lib.close();
      lib = await openLibrary(lib.root, mkDeps());
      handle = new IndexHandle(lib.root);
      repo = await repoFor();
    };
    /** An entry in "choose" carrying an author offer (two people by default). */
    async function offered(ppl = TWO()): Promise<{ p: Project; r: FindRunner; id: string }> {
      titled(ppl);
      const p = await project();
      const r = runner();
      const { added } = await r.add(p.id, [NAME]);
      await stateIs(p, added[0]!.id, "choose");
      return { p, r, id: added[0]!.id };
    }

    // R283 a: a people search that cannot be made or fails does not hold back an entry that has work candidates.
    for (const trouble of ["budget", "fail"] as const) {
      it(`R283 a: the people search ${trouble === "budget" ? "refused by the spent allowance" : "failing"} and a short title with work candidates: choose at once with people-unavailable, no wait`, async () => {
        know(SHORT, cr(LANTERN), OA_EMPTY);
        peopleAnswers.set(SHORT, trouble);
        const p = await project();
        const r = runner();
        const { added } = await r.add(p.id, [SHORT]);
        await stateIs(p, added[0]!.id, "choose");
        const e = (await entryOf(p, added[0]!.id))!;
        expect(e).toMatchObject({ state: "choose", reason: { code: "people-unavailable" }, attempts: 0 });
        expect(e.nextTryAt).toBeUndefined();
        expect(e.people).toBeUndefined();
        expect(e.candidates!.map((c) => c.identifiers.doi)).toEqual([LANTERN.doi]);
        expect(askedPeople).toEqual([SHORT]);
        expect(timers.pending.size).toBe(0);
      });
    }

    it("R283 a: Try again on such an entry asks the works and the people again; a person now fits beside a covered title: choose with the author offer", async () => {
      titled(TWO());
      peopleAnswers.set(NAME, "fail");
      const p = await project();
      const r = runner();
      const { added } = await r.add(p.id, [NAME]);
      const id = added[0]!.id;
      await stateIs(p, id, "choose");
      expect((await entryOf(p, id))!).toMatchObject({ reason: { code: "people-unavailable" } });
      expect((await entryOf(p, id))!.people).toBeUndefined();
      // A refusal of other acts is unchanged: the offer is not there.
      await expect(r.asAuthor(p.id, id)).rejects.toBeInstanceOf(FindNoAuthorError);
      peopleAnswers.set(NAME, peopleOf(TWO()));
      // The lookup cache (on disk and in the client's memory) is cleared so that each request made is seen.
      await rm(join(lib.root, ".cache"), { recursive: true, force: true });
      (http as unknown as { memory: Map<string, unknown> }).memory.clear();
      const worksBefore = asked.filter((a) => a.text === NAME).length;
      const again = await r.retry(p.id, id);
      expect(again).toMatchObject({ state: "looking-up", attempts: 0 });
      expect(again.reason).toBeUndefined();
      expect(again.candidates).toBeUndefined();
      await until(async () => changes.filter((c) => c.entryId === id && c.state === "choose").length === 2, "the entry to ask again");
      const e = (await entryOf(p, id))!;
      expect(e.reason).toBeUndefined();
      expect(e.people!.map((x) => x.id)).toEqual(["A5001", "A5003"]);
      expect(askedPeople).toEqual([NAME, NAME]);
      // One works search again (Crossref and OpenAlex, one request each).
      expect(asked.filter((a) => a.text === NAME).length - worksBefore).toBe(2);
    });

    it("R283 a: Try again is refused on a choose entry without that reason, as before", async () => {
      const { p, r, id } = await offered();
      await expect(r.retry(p.id, id)).rejects.toBeInstanceOf(FindEntryStateError);
    });

    it("R283 b: a line the works rule is sure of is unchanged by a people search that would fail", async () => {
      const SURE = "Quillfeather, Zorblatt Grammar of Habitus";
      know(SURE, cr(ZORBLATT), OA_EMPTY);
      peopleAnswers.set(SURE, "budget");
      const p = await project();
      const r = runner();
      const { added } = await r.add(p.id, [SURE]);
      await settled(p, added[0]!.id);
      expect((await entryOf(p, added[0]!.id))!.state).toBe("record-complete");
      expect(askedPeople).toEqual([]);
    });

    it("R285 b: an offer that would leave no work candidate on the stored line is not made: offerLeavesAChoice", () => {
      const base: FindEntry = { id: newId(), projectId: newId(), typed: NAME, state: "choose", createdAt: new Date(NOW).toISOString(), updatedAt: new Date(NOW).toISOString(), attempts: 0, people: [{ id: "A5001", name: NAME, worksCount: 3, subjects: [] }] };
      const good = { id: "c1", title: NAME, creators: [{ family: "Editors", role: "author" as const }], type: "book" as const, identifiers: {}, providers: ["crossref"] };
      expect(offerLeavesAChoice({ ...base, candidates: [good] })).toBe(true);
      // A candidate the store would refuse (a creator's role it does not know): the fitted line keeps no candidate.
      const refused = { ...good, creators: [{ family: "Editors", role: "ghost-writer" as unknown as "author" }] };
      expect(offerLeavesAChoice({ ...base, candidates: [refused] })).toBe(false);
      expect(offerLeavesAChoice({ ...base, candidates: [] })).toBe(false);
    });

    it("an author's name whose works search returns an entry titled with the name: the people search is asked, and the entry is choose with an author offer", async () => {
      const { p, id } = await offered();
      const e = (await entryOf(p, id))!;
      expect(e.state).toBe("choose");
      // The works' outcome as built: the candidates, the entry titled with the name among them.
      expect(e.candidates!.map((c) => c.identifiers.doi)).toContain(ENTRY.doi);
      // And the author offer: the people found, stored with it.
      expect(e.people!.map((x) => x.id)).toEqual(["A5001", "A5003"]);
      expect(e.morePeople).toBeUndefined();
      expect(e.chosen).toBeUndefined();
      expect(askedPeople).toEqual([NAME]);
      expect(askedWorks).toEqual([]);
      expect(repo.listSourceIds(p.id)).toEqual([]);
    });

    it("the same name with no such work: the author's flow as before (one person: straight to choose-works)", async () => {
      onePerson(20);
      const p = await project();
      const r = runner();
      const { added } = await r.add(p.id, [NAME]);
      await stateIs(p, added[0]!.id, "choose-works");
      const e = (await entryOf(p, added[0]!.id))!;
      expect(e.candidates).toBeUndefined();
      expect(e).toMatchObject({ chosen: "A5001" });
      expect(askedPeople).toEqual([NAME]);
    });

    it("a short title that no person's name covers: one people request, the works' outcome as before", async () => {
      know(SHORT, cr(LANTERN), OA_EMPTY);
      peopleAnswers.set(SHORT, peopleOf([oaPerson(5401, "Lantern Estuaryson")]));
      const p = await project();
      const r = runner();
      const { added } = await r.add(p.id, [SHORT]);
      await settled(p, added[0]!.id);
      const e = (await entryOf(p, added[0]!.id))!;
      expect(e.state).toBe("choose");
      expect(e.candidates!.map((c) => c.identifiers.doi)).toEqual([LANTERN.doi]);
      expect(e.people).toBeUndefined();
      expect(askedPeople).toEqual([SHORT]);
      expect(askedWorks).toEqual([]);
    });

    it("a line with a year, a DOI, seven words, or one the works rule is sure of: no people request (requests counted per kind of line)", async () => {
      const SURE = "Quillfeather, Zorblatt Grammar of Habitus";
      know(SURE, cr(ZORBLATT), OA_EMPTY);
      const YEAR = `${NAME} 2004`;
      const DOI = "10.5555/ao.f8b.entry";
      const SEVEN = "Lanterns of the Estuary and the Tides";
      for (const line of [YEAR, DOI, SEVEN]) {
        know(line, cr(ENTRY, LANTERN), OA_EMPTY);
        peopleAnswers.set(line, peopleOf(TWO()));
      }
      titled(TWO());
      know(SHORT, cr(LANTERN), OA_EMPTY);
      const p = await project();
      const r = runner();
      const perLine = new Map<string, number>();
      for (const line of [YEAR, DOI, SEVEN, SURE, SHORT, NAME]) {
        const before = askedPeople.length;
        const { added } = await r.add(p.id, [line]);
        await settled(p, added[0]!.id);
        perLine.set(line, askedPeople.length - before);
      }
      expect(Object.fromEntries(perLine)).toEqual({ [YEAR]: 0, [DOI]: 0, [SEVEN]: 0, [SURE]: 0, [SHORT]: 1, [NAME]: 1 });
      expect(askedWorks).toEqual([]);
      // The sure line completed as before.
      expect((await sourcesOf(p)).map((s) => s.source.identifiers.doi)).toEqual([ZORBLATT.doi]);
    });

    it("asAuthor: more than one person → choose-person with the stored people, no new request; the work candidates go in that write", async () => {
      const { p, r, id } = await offered();
      const auditBefore = await auditText(p);
      const done = await r.asAuthor(p.id, id);
      expect(done).toMatchObject({ state: "choose-person" });
      expect(done.candidates).toBeUndefined();
      const e = (await entryOf(p, id))!;
      expect(e.state).toBe("choose-person");
      expect(e.people!.map((x) => x.id)).toEqual(["A5001", "A5003"]);
      expect(e.candidates).toBeUndefined();
      expect(askedPeople).toHaveLength(1);
      expect(askedWorks).toEqual([]);
      // One governed write, audited with the entry's id and counts only.
      const newAudit = (await auditText(p)).slice(auditBefore.length).split("\n").filter((l) => l.includes("project.find."));
      expect(newAudit).toHaveLength(1);
      expect(newAudit[0]).toContain("project.find.update");
      expect(newAudit[0]).toContain(id);
      // From here the author's flow as built.
      personWorks.set("A5003", worksFor(4));
      await r.choosePerson(p.id, id, "A5003");
      await stateIs(p, id, "choose-works");
      expect(askedWorks).toEqual([{ id: "A5003", page: 1 }]);
      expect(askedPeople).toHaveLength(1);
    });

    it("asAuthor: exactly one person → that person's works are fetched and the entry is choose-works", async () => {
      personWorks.set("A5001", worksFor(20));
      const { p, r, id } = await offered(ONE());
      expect((await entryOf(p, id))!.people!.map((x) => x.id)).toEqual(["A5001"]);
      const pressed = await r.asAuthor(p.id, id);
      expect(pressed).toMatchObject({ state: "looking-up", chosen: "A5001" });
      expect(pressed.candidates).toBeUndefined();
      await stateIs(p, id, "choose-works");
      const e = (await entryOf(p, id))!;
      expect(e.works).toHaveLength(20);
      expect(e.people!.map((x) => x.id)).toEqual(["A5001"]);
      expect(e.candidates).toBeUndefined();
      expect(askedPeople).toHaveLength(1);
      expect(askedWorks).toEqual([{ id: "A5001", page: 1 }]);
      expect(changes.filter((c) => c.entryId === id).map((c) => c.state)).toEqual(["looking-up", "choose", "looking-up", "choose-works"]);
    });

    it("asAuthor: an initial typed, or more people than are listed → choose-person, even with one person stored", async () => {
      personWorks.set("A5001", worksFor(3));
      const INITIAL = "O. Brackwater";
      titled([oaPerson(5001, NAME, AFFIL)], undefined, INITIAL, { ...ENTRY, title: "Brackwater" });
      titled([oaPerson(5001, NAME, AFFIL)], 40);
      const p = await project();
      const r = runner();
      const { added } = await r.add(p.id, [INITIAL, NAME]);
      for (const a of added) await stateIs(p, a.id, "choose");
      const [ini, many] = await Promise.all(added.map(async (a) => (await entryOf(p, a.id))!));
      expect(ini!.people!.map((x) => x.id)).toEqual(["A5001"]);
      expect(ini!.morePeople).toBeUndefined();
      expect(many!.people!.map((x) => x.id)).toEqual(["A5001"]);
      expect(many!.morePeople).toBe(true);
      for (const a of added) expect(await r.asAuthor(p.id, a.id)).toMatchObject({ state: "choose-person" });
      expect((await entryOf(p, added[1]!.id))!.morePeople).toBe(true);
      expect(askedWorks).toEqual([]);
      expect(askedPeople).toHaveLength(2);
    });

    it("asAuthor on an entry without the offer, twice, or after a work was chosen: refused in words, nothing changed", async () => {
      const { p, r, id } = await offered();
      know(SHORT, cr(LANTERN), OA_EMPTY);
      const { added } = await r.add(p.id, [SHORT]);
      await stateIs(p, added[0]!.id, "choose");
      // Without the offer.
      let before = await queueFile(p);
      const err = await r.asAuthor(p.id, added[0]!.id).catch((x: unknown) => x);
      expect(err).toBeInstanceOf(FindNoAuthorError);
      expect((err as Error).message).toBe("This entry has no author to show.");
      expect(await queueFile(p)).toEqual(before);
      // Twice.
      await r.asAuthor(p.id, id);
      before = await queueFile(p);
      await expect(r.asAuthor(p.id, id)).rejects.toBeInstanceOf(FindNoAuthorError);
      expect(await queueFile(p)).toEqual(before);
      // After a work was chosen: the people went in that write.
      titled(TWO());
      const q = await project();
      const { added: a2 } = await r.add(q.id, [NAME]);
      await stateIs(q, a2[0]!.id, "choose");
      const cand = (await entryOf(q, a2[0]!.id))!.candidates!.find((c) => c.identifiers.doi === LANTERN.doi)!;
      const made = await r.choose(q.id, a2[0]!.id, cand.id);
      expect(made.state).toBe("record-complete");
      expect(made.people).toBeUndefined();
      expect(made.morePeople).toBeUndefined();
      expect((await entryOf(q, a2[0]!.id))!.people).toBeUndefined();
      before = await queueFile(q);
      await expect(r.asAuthor(q.id, a2[0]!.id)).rejects.toBeInstanceOf(FindNoAuthorError);
      expect(await queueFile(q)).toEqual(before);
    });

    it("asAuthor is refused after stop and after stopAll, and writes nothing", async () => {
      const { p, r, id } = await offered();
      const before = await queueFile(p);
      r.stop(p.id);
      await expect(r.asAuthor(p.id, id)).rejects.toBeInstanceOf(FindProjectStoppedError);
      r.resume(p.id);
      await r.stopAll();
      await expect(r.asAuthor(p.id, id)).rejects.toBeInstanceOf(FindRunnerClosedError);
      expect(await queueFile(p)).toEqual(before);
    });

    it("None of these drops the stored people in its write; Try again then starts afresh", async () => {
      const { p, r, id } = await offered();
      const none = await r.choose(p.id, id, null);
      expect(none.state).toBe("not-found");
      expect(none.people).toBeUndefined();
      expect((await entryOf(p, id))!.people).toBeUndefined();
      const again = await r.retry(p.id, id);
      expect(again).toMatchObject({ state: "looking-up" });
      expect(again.people).toBeUndefined();
      expect(again.candidates).toBeUndefined();
      await until(async () => changes.filter((c) => c.entryId === id && c.state === "choose").length === 2, "the entry to ask again");
      // Afresh: the works search and the people search decide again (their answers come from the lookup cache), and the
      // offer is made again.
      expect((await entryOf(p, id))!.people!.map((x) => x.id)).toEqual(["A5001", "A5003"]);
    });

    for (const point of ["before-changes", "before-audit", "before-marker-delete"] as const) {
      it(`asAuthor drops the work candidates in its one write: a crash at ${point} leaves all or none`, async () => {
        const { p, r, id } = await offered();
        seams.crashAt = point;
        await expect(r.asAuthor(p.id, id)).rejects.toBeInstanceOf(SimulatedCrash);
        await reopen();
        const e = (await entryOf(p, id))!;
        if (point === "before-marker-delete") {
          expect(e.state).toBe("choose-person");
          expect(e.candidates).toBeUndefined();
        } else {
          expect(e.state).toBe("choose");
          expect(e.candidates!.length).toBeGreaterThan(0);
        }
        expect(e.people!.map((x) => x.id)).toEqual(["A5001", "A5003"]);
      });

      it(`choosing a work drops the stored people in its one write: a crash at ${point} leaves all or none, and resume heals it to one record without them`, async () => {
        const { p, r, id } = await offered();
        const cand = (await entryOf(p, id))!.candidates!.find((c) => c.identifiers.doi === LANTERN.doi)!;
        // The crash comes in the entry's own write, after the record was made.
        runnerSeams.afterCreate = () => {
          seams.crashAt = point;
        };
        await expect(r.choose(p.id, id, cand.id)).rejects.toBeInstanceOf(SimulatedCrash);
        runnerSeams.afterCreate = undefined;
        await reopen();
        const e = (await entryOf(p, id))!;
        if (point === "before-marker-delete") {
          expect(e).toMatchObject({ state: "record-complete" });
          expect(e.people).toBeUndefined();
        } else {
          expect(e.state).toBe("choose");
          expect(e.people!.map((x) => x.id)).toEqual(["A5001", "A5003"]);
          // The record stands; resume adopts it, and the people go in that write.
          runner().resume(p.id);
          await until(async () => (await entryOf(p, id))?.state === "record-complete", "the adoption");
          expect((await entryOf(p, id))!.people).toBeUndefined();
        }
        expect(repo.listSourceIds(p.id)).toHaveLength(1);
      });
    }

    it("10 candidates and 20 people make a line the store accepts (every string at its bound, a script of three bytes a character)", async () => {
      const big = (n: number) => "長".repeat(n);
      const authors = Array.from({ length: 100 }, () => ({ given: big(200), family: big(200) }));
      const crItems = Array.from({ length: 5 }, (_, i) => ({ DOI: `10.5555/ao.f8b.big${i}`, type: "book", title: [`${big(1000)}${i}`], author: authors, issued: { "date-parts": [[2000 + i]] }, "container-title": [big(1000)], publisher: big(1000) }));
      const oaItems = Array.from({ length: 5 }, (_, i) => ({ ...oaWork(9000 + i, `${big(1000)}${i}`, "2010-01-01", `10.5555/ao.f8b.oa${i}`), authorships: authors.map((a) => ({ author: { display_name: `${a.given} ${a.family}` } })) }));
      // The entry titled with the name is the likeliest; the others are as large as a service may make them.
      know(NAME, { status: "ok", "message-type": "work-list", message: { "total-results": 5, items: [crItem(ENTRY), ...crItems.slice(0, 4)] } }, { meta: { count: 5, page: 1, per_page: 5 }, results: oaItems });
      const ppl = Array.from({ length: 20 }, (_, i) => ({ ...oaPerson(8000 + i, `${NAME} ${big(180)}`, big(1000)), topics: [{ display_name: big(1000) }, { display_name: big(999) }, { display_name: big(998) }] }));
      peopleAnswers.set(NAME, peopleOf(ppl, 20));
      const p = await project({ encrypted: true });
      const r = runner();
      const { added } = await r.add(p.id, [NAME]);
      await stateIs(p, added[0]!.id, "choose");
      const e = (await entryOf(p, added[0]!.id))!;
      const size = Buffer.byteLength(JSON.stringify(e), "utf8");
      expect(size).toBeLessThanOrEqual(65_536);
      expect(e.candidates![0]!.identifiers.doi).toBe(ENTRY.doi);
      expect(e.people!.length).toBeGreaterThan(0);
      if (e.people!.length < 20) expect(e.morePeople).toBe(true);
      // Even with a reason and a time to try again, the line fits.
      expect(Buffer.byteLength(JSON.stringify({ ...e, reason: { code: "no-legal-basis", by: "settings" }, nextTryAt: "2026-11-14T00:00:00.000Z", morePeople: true }), "utf8")).toBeLessThanOrEqual(65_536);
      measured.push({ kind: "every string at its bound", candidates: e.candidates!.length, people: e.people!.length, bytes: size });
      // asAuthor from such an entry is a line the store accepts too.
      expect(await r.asAuthor(p.id, added[0]!.id)).toMatchObject({ state: "choose-person" });
    });

    it("10 ordinary candidates and 20 people at their bounds: every candidate is kept, the people in the room left", async () => {
      const big = (n: number) => "長".repeat(n);
      const works: Work[] = Array.from({ length: 4 }, (_, i) => ({ title: `Tidal Ledger of the Northern Coast, Volume ${i}`, family: "Brackwater", year: 2000 + i, doi: `10.5555/ao.f8b.ord${i}` }));
      const oaItems = Array.from({ length: 5 }, (_, i) => oaWork(9100 + i, `Harbour Accounts and Tidal Ledgers ${i}`, "2010-01-01", `10.5555/ao.f8b.oaord${i}`));
      know(NAME, cr(ENTRY, ...works), { meta: { count: 5, page: 1, per_page: 5 }, results: oaItems });
      const ppl = Array.from({ length: 20 }, (_, i) => ({ ...oaPerson(8100 + i, `${NAME} ${big(180)}`, big(200)), topics: [{ display_name: big(100) }, { display_name: big(99) }, { display_name: big(98) }] }));
      peopleAnswers.set(NAME, peopleOf(ppl, 20));
      const p = await project({ encrypted: true });
      const r = runner();
      const { added } = await r.add(p.id, [NAME]);
      await stateIs(p, added[0]!.id, "choose");
      const e = (await entryOf(p, added[0]!.id))!;
      const size = Buffer.byteLength(JSON.stringify(e), "utf8");
      expect(size).toBeLessThanOrEqual(65_536);
      expect(e.candidates).toHaveLength(10);
      expect(e.people!.length).toBeGreaterThan(0);
      if (e.people!.length < 20) expect(e.morePeople).toBe(true);
      measured.push({ kind: "ordinary candidates", candidates: e.candidates!.length, people: e.people!.length, bytes: size });
    });

    it("no name or title in any audit entry, note or event", async () => {
      personWorks.set("A5003", worksFor(3, (i) => `Harbour Accounts ${i}`));
      const { p, r, id } = await offered();
      await r.asAuthor(p.id, id);
      await r.choosePerson(p.id, id, "A5003");
      await stateIs(p, id, "choose-works");
      const said = [await auditText(p), notes.join("\n"), JSON.stringify(changes)].join("\n");
      for (const w of ["Ottoline", "Brackwater", AFFIL, "Made-up Things", "Lanterns", "Harbour Accounts", "A5003", "A5001", "Editors"]) {
        expect(said.includes(w), `"${w}" was audited, noted or sent`).toBe(false);
      }
      for (const c of changes) expect(Object.keys(c).sort()).toEqual(["entryId", "projectId", "state"]);
    });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Task F12 (R290 b, c, f): the settings read when an entry's work starts; Elicit as one more source.

describe("F12: Search sources and Elicit in the runner", () => {
  const ELICIT_KEY = "elk-RECOGNISABLE-55e1b0";
  const ELICIT_GOV = (list = "[crossref, openalex, elicit]") => GOV("vendors:\n  - id: elicit\n").replace("[crossref, openalex]", list);
  /** Every body sent to Elicit, and what it answers (default: nothing found). */
  let elicitBodies: string[];
  let elicitAnswer: { status: number; body: string };
  let keyReads: number;
  const elicitOn = (others = true): SearchSettings => ({
    record: DEFAULT_SEARCH_SETTINGS.record.map((s) => (s.id === "elicit" ? { ...s, on: true } : s.id === "crossref" || s.id === "openalex" ? { ...s, on: others } : s)),
  });
  const keyed = (key: string | null = ELICIT_KEY): Partial<FindRunnerDeps> => ({
    elicitKey: async () => {
      keyReads++;
      return key ?? undefined;
    },
  });
  const paper = (w: Work) => ({ title: w.title, authors: [`${w.given ?? "Mirabel"} ${w.family}`], year: w.year, ...(w.doi ? { doi: w.doi } : {}), venue: "Journal of Invented Studies" });

  beforeEach(async () => {
    const { _resetElicitForTests } = await import("./elicit.js");
    _resetElicitForTests();
    elicitBodies = [];
    elicitAnswer = { status: 200, body: JSON.stringify({ papers: [] }) };
    keyReads = 0;
    agent
      .get("https://elicit.com")
      .intercept({ path: "/api/v2/search/papers", method: "POST" })
      .reply((o) => {
        elicitBodies.push(String(o.body));
        return { statusCode: elicitAnswer.status, data: elicitAnswer.body, responseOptions: { headers: { "content-type": "application/json" } } };
      })
      .persist();
  });

  it("a save takes effect for the next entry; an entry already at work finishes under what it started with", async () => {
    know(LINE, cr(ZORBLATT));
    know(LINE_2, cr(ZORBLATT));
    const p = await project();
    const r = runner();
    const release = gated.hold(parseReference(LINE)!.text, "crossref");
    const first = (await r.add(p.id, [LINE])).added[0]!;
    await until(() => gated.sent.filter((x) => x.text === parseReference(LINE)!.text).length === 2, "the first entry's two searches");
    // Saved while the first entry is at work: OpenAlex off.
    settings = { record: DEFAULT_SEARCH_SETTINGS.record.map((s) => (s.id === "openalex" ? { ...s, on: false } : s)) };
    release();
    await settled(p, first.id);
    const second = (await r.add(p.id, [LINE_2])).added[0]!;
    await settled(p, second.id);
    expect(asked.filter((a) => a.text === parseReference(LINE)!.text).map((a) => a.service).sort()).toEqual(["crossref", "openalex"]);
    expect(asked.filter((a) => a.text === parseReference(LINE_2)!.text).map((a) => a.service)).toEqual(["crossref"]);
  });

  it("a source the rules forbid is not asked whatever the setting, and the reason says rules", async () => {
    // Elicit on with a key; the rules name only Crossref and OpenAlex, and the settings switch those two off.
    settings = elicitOn(false);
    const p = await project();
    const r = runner(keyed());
    const { added } = await r.add(p.id, [LINE]);
    await settled(p, added[0]!.id);
    expect((await entryOf(p, added[0]!.id))!).toMatchObject({ state: "failed", reason: { code: "not-allowed", by: "rules" } });
    expect(elicitBodies).toEqual([]);
    expect(asked).toEqual([]);
    // And no key was read for it.
    expect(keyReads).toBe(0);
  });

  it("every record source off: the entry says so (switched off, by settings), never Not found", async () => {
    settings = { record: DEFAULT_SEARCH_SETTINGS.record.map((s) => ({ ...s, on: false })) };
    const p = await project({ gov: ELICIT_GOV() });
    const r = runner(keyed());
    const { added } = await r.add(p.id, [LINE]);
    await settled(p, added[0]!.id);
    expect((await entryOf(p, added[0]!.id))!).toMatchObject({ state: "failed", reason: { code: "switched-off", by: "settings" } });
    expect(keyReads).toBe(0);
  });

  it("no key is read for a source that is off: Elicit off (the default), its key never asked for", async () => {
    know(LINE, cr(ZORBLATT));
    const p = await project({ gov: ELICIT_GOV() });
    const r = runner(keyed());
    const { added } = await r.add(p.id, [LINE]);
    await settled(p, added[0]!.id);
    expect((await entryOf(p, added[0]!.id))!.state).toBe("record-complete");
    expect(keyReads).toBe(0);
    expect(elicitBodies).toEqual([]);
  });

  it("Elicit on, a key stored, the rules allow it: asked with the typed words only; a candidate only Elicit gave is offered, never sure", async () => {
    settings = elicitOn();
    elicitAnswer = { status: 200, body: JSON.stringify({ papers: [paper(ZORBLATT)] }) };
    const p = await project({ gov: ELICIT_GOV() });
    const r = runner(keyed());
    const { added } = await r.add(p.id, [LINE]);
    await settled(p, added[0]!.id);
    expect(elicitBodies.map((b) => JSON.parse(b))).toEqual([{ query: parseReference(LINE)!.text, maxResults: 10 }]);
    expect(elicitBodies.join()).not.toContain(p.id);
    const e = (await entryOf(p, added[0]!.id))!;
    expect(e.state).toBe("choose");
    expect(e.candidates!.map((c) => c.providers)).toEqual([["elicit"]]);
    expect(await sourcesOf(p)).toEqual([]);
    expect(keyReads).toBe(1);
  });

  it("Elicit failing never fails or delays an entry: a 401, a 400, a 429 or a 5xx, and the others' sure answer completes the record", async () => {
    settings = elicitOn();
    know(LINE, cr(ZORBLATT));
    const r = runner(keyed());
    for (const status of [401, 400, 503, 429, 200]) {
      elicitAnswer = { status, body: status === 200 ? JSON.stringify({ papers: [paper(ZORBLATT)] }) : "no" };
      const p = await project({ gov: ELICIT_GOV() });
      const { added } = await r.add(p.id, [LINE]);
      await settled(p, added[0]!.id);
      // The record made, the copy part goes on and rests: every copy service is off in these settings (R312 c).
      await until(async () => (await entryOf(p, added[0]!.id))?.reason !== undefined, "the copy part to rest");
      const e = (await entryOf(p, added[0]!.id))!;
      expect(e.state, String(status)).toBe("record-complete");
      // Nothing of Elicit's failure: the one reason is the copy part's, no attempt counted, no later try.
      expect(e.reason).toEqual({ code: "switched-off", by: "settings" });
      expect(e.attempts).toBe(0);
      expect(e.nextTryAt).toBeUndefined();
    }
    // After the 429 Elicit is not asked again (five minutes, in this process): four bodies, not five.
    expect(elicitBodies.length).toBe(4);
  });

  it("Elicit on and allowed without a key: not asked, and the others decide", async () => {
    settings = elicitOn();
    know(LINE, cr(ZORBLATT));
    const p = await project({ gov: ELICIT_GOV() });
    const r = runner(keyed(null));
    const { added } = await r.add(p.id, [LINE]);
    await settled(p, added[0]!.id);
    expect((await entryOf(p, added[0]!.id))!.state).toBe("record-complete");
    expect(elicitBodies).toEqual([]);
  });

  it("only Elicit on: without a key the entry says the key is missing (R297 a); with a key that fails, the ordinary retries", async () => {
    settings = elicitOn(false);
    const p = await project({ gov: ELICIT_GOV() });
    const noKey = runner(keyed(null));
    const a = (await noKey.add(p.id, [LINE])).added[0]!;
    await settled(p, a.id);
    expect((await entryOf(p, a.id))!).toMatchObject({ state: "failed", reason: { code: "needs-key", by: "settings" } });
    await noKey.stopAll();
    elicitAnswer = { status: 503, body: "down" };
    const withKey = runner(keyed());
    const b = (await withKey.add(p.id, [LINE_2])).added[0]!;
    await until(async () => (await entryOf(p, b.id))?.attempts === 1, "the first failure");
    expect((await entryOf(p, b.id))!.state).toBe("looking-up");
    expect(asked).toEqual([]);
  });
});

describe("F12 round 2 (R297 a): the only source switched on needs a key that is not saved", () => {
  let elicitBodies: string[];
  let key: string | undefined;
  const ELICIT_GOV = () => GOV("vendors:\n  - id: elicit\n").replace("[crossref, openalex]", "[crossref, openalex, elicit]");
  const onlyElicit = (): SearchSettings => ({ record: DEFAULT_SEARCH_SETTINGS.record.map((s) => ({ ...s, on: s.id === "elicit" })) });
  beforeEach(async () => {
    const { _resetElicitForTests } = await import("./elicit.js");
    _resetElicitForTests();
    elicitBodies = [];
    key = undefined;
    agent
      .get("https://elicit.com")
      .intercept({ path: "/api/v2/search/papers", method: "POST" })
      .reply((o) => {
        elicitBodies.push(String(o.body));
        return { statusCode: 200, data: JSON.stringify({ papers: [] }), responseOptions: { headers: { "content-type": "application/json" } } };
      })
      .persist();
  });

  it("Elicit the only source on and allowed, no key: its own reason and sentence, nothing asked; a key saved later lets Try again go on", async () => {
    settings = onlyElicit();
    const p = await project({ gov: ELICIT_GOV() });
    const r = runner({ elicitKey: async () => key });
    const a = (await r.add(p.id, [LINE])).added[0]!;
    await settled(p, a.id);
    const e = (await entryOf(p, a.id))!;
    expect(e).toMatchObject({ state: "failed", reason: { code: "needs-key", by: "settings" } });
    expect(e.nextTryAt).toBeUndefined();
    expect(elicitBodies).toEqual([]);
    expect(asked).toEqual([]);
    // The key is saved: "Try again" is accepted (as for "switched off") and Elicit is asked.
    key = "elk-RECOGNISABLE-55e1b0";
    await r.retry(p.id, a.id);
    await until(() => elicitBodies.length === 1, "Elicit asked after the key was saved");
    await settled(p, a.id);
    expect((await entryOf(p, a.id))!.reason?.code).not.toBe("needs-key");
  });

  it("every source off is still \"switched off\", whatever the keys", async () => {
    settings = { record: DEFAULT_SEARCH_SETTINGS.record.map((s) => ({ ...s, on: false })) };
    const p = await project({ gov: ELICIT_GOV() });
    const r = runner({ elicitKey: async () => undefined });
    const a = (await r.add(p.id, [LINE])).added[0]!;
    await settled(p, a.id);
    expect((await entryOf(p, a.id))!).toMatchObject({ state: "failed", reason: { code: "switched-off", by: "settings" } });
    expect(elicitBodies).toEqual([]);
  });
});

/** The largest lines measured by F8b's tests (for the report). */
const measured: Array<{ kind: string; candidates: number; people: number; bytes: number }> = [];
afterAll(() => {
  if (measured.length && process.env.AO_F8B_MEASURE) console.info(JSON.stringify(measured));
});

// ---------------------------------------------------------------------------------------------------------------
// Task F11: the free copy — looked for, downloaded, checked against its record, attached or held for the researcher.

describe("F11: the free copy of a record the queue completed", () => {
  /** The free-copy answers of OpenAlex (`works/doi:<doi>`): the addresses of its locations, in order. */
  let oaCopies: Map<string, string[]>;
  /** What each file address answers: a PDF's bytes; absent: 404. */
  let files: Map<string, Buffer>;
  /** File addresses held until released (a download in flight). */
  let holdFiles: Set<string>;
  type Held = { key: string; aborted: boolean; respond(status: number, body: Buffer | null): void };
  let heldFiles: Held[];
  let fileRequests: string[];
  let copyRequests: string[];
  let fileAgent: MockAgent;
  let saved: Dispatcher;
  /** R282 e: OpenAlex's free-copy answers fail (503). */
  let oaDown: boolean;
  /** R411 b: OpenAlex's free-copy answers are this status and headers (a 429 or a 503 with a Retry-After). */
  let oaAnswer: { status: number; headers: Record<string, string> } | undefined;
  /** R379 (FR-A17): file addresses that answer with this status (and headers) instead of their file. */
  let fileStatus: Map<string, { status: number; headers?: Record<string, string> }>;

  const COPY_ONLY_OPENALEX = (): SearchSettings => ({ ...DEFAULT_SEARCH_SETTINGS, copies: DEFAULT_SEARCH_SETTINGS.copies!.map((c) => ({ ...c, on: c.id === "openalex" })) });
  /** Ordinary text of a first page, so that a made-up file has readable text (the file check asks for 200 characters, R282). */
  const PAGE = ["The study reads how people speak of their habits over many years, drawing on letters and", "interviews kept in family hands, and argues that the words they choose shape what they", "are able to remember of the places they have lived in and of the work they have done there."];
  const GOOD_LINES = ["Journal of Invented Studies 4 (1999)", ZORBLATT.title, "Mirabel Quillfeather", `doi:${ZORBLATT.doi}`, "Abstract. A grammar of habitus, invented for these tests, with enough words.", ...PAGE];
  const good = () => buildPdf({ title: ZORBLATT.title, author: "Mirabel Quillfeather", lines: GOOD_LINES });
  const other = (n: number) => buildPdf({ title: `Another Paper ${n}`, lines: [`doi:10.5555/ao.f11.other${n}`, `Another Paper ${n}`, "Someone Else", "Abstract. Nothing to do with the record at all, but long enough.", ...PAGE] });

  const interceptor: Dispatcher.DispatcherComposeInterceptor = (dispatch) => (opts, handler) => {
    const key = `${new URL(String(opts.origin)).origin}${opts.path}`;
    fileRequests.push(key);
    if (!holdFiles.has(key)) return dispatch(opts, handler);
    const h: Held = { key, aborted: false, respond: () => {} };
    const controller = {
      paused: false,
      aborted: false,
      reason: null,
      rawHeaders: null,
      rawTrailers: null,
      pause() {},
      resume() {},
      abort(reason: Error) {
        if (h.aborted) return;
        h.aborted = true;
        handler.onResponseError?.(controller as never, reason);
      },
    };
    handler.onRequestStart?.(controller as never, {});
    h.respond = (status, body) => {
      if (h.aborted) return;
      handler.onResponseStart?.(controller as never, status, {}, "OK");
      if (body) handler.onResponseData?.(controller as never, body);
      handler.onResponseEnd?.(controller as never, {});
    };
    heldFiles.push(h);
    return true;
  };

  function mockCopies(): void {
    agent
      .get("https://api.openalex.org")
      .intercept({ path: (p: string) => p.startsWith("/works/doi:"), method: "GET" })
      .reply((o) => {
        const doi = decodeURIComponent(String(o.path).slice("/works/doi:".length));
        copyRequests.push(String(o.path));
        if (oaDown) return { statusCode: 503, data: "unavailable" };
        if (oaAnswer) return { statusCode: oaAnswer.status, data: "wait", responseOptions: { headers: oaAnswer.headers } };
        const urls = oaCopies.get(doi) ?? [];
        const [best, ...rest] = urls;
        return {
          statusCode: 200,
          data: JSON.stringify({ id: "https://openalex.org/W1", ...(best ? { best_oa_location: { is_oa: true, pdf_url: best } } : {}), locations: rest.map((u) => ({ is_oa: true, pdf_url: u })) }),
          responseOptions: { headers: { "content-type": "application/json" } },
        };
      })
      .persist();
    fileAgent = new MockAgent();
    fileAgent.disableNetConnect();
    for (const origin of ["https://arxiv.org", "https://europepmc.org", "https://library.oapen.org"]) {
      fileAgent
        .get(origin)
        .intercept({ path: () => true, method: "GET" })
        .reply((o) => {
          const st = fileStatus.get(`${origin}${String(o.path)}`);
          if (st) return { statusCode: st.status, data: "", responseOptions: { headers: st.headers ?? {} } };
          const body = files.get(`${origin}${String(o.path)}`);
          return body ? { statusCode: 200, data: body } : { statusCode: 404, data: "" };
        })
        .persist();
    }
    saved = getGlobalDispatcher();
    setGlobalDispatcher(fileAgent.compose(interceptor));
  }

  beforeEach(() => {
    oaCopies = new Map();
    files = new Map();
    holdFiles = new Set();
    heldFiles = [];
    fileRequests = [];
    copyRequests = [];
    oaDown = false;
    fileStatus = new Map();
    oaAnswer = undefined;
    settings = COPY_ONLY_OPENALEX();
    mockCopies();
  });
  afterEach(async () => {
    // FR-757: the runners are stopped while the file mock is still the network, so no run still live can hand a
    // request to the guard. A held file needs no answer for this: the stop aborts its download (the interceptor's
    // abort). The file-wide afterEach's second stopAll() then finds nothing to wait for.
    for (const r of runners) await r.stopAll();
    for (const h of heldFiles) h.respond(500, null);
    setGlobalDispatcher(saved);
    await fileAgent.close();
  });

  const DONE: FindState[] = ["in-library", "no-open-copy", "needs-check", "failed"];
  /** The copy part is over: its last state written and said, its folder removed and given up. */
  const copyDone = async (p: Project, id: string, r: Repo = repo) => {
    await until(async () => DONE.includes((await entryOf(p, id, r))?.state ?? "looking-up"), "the free copy to be done");
    const state = (await entryOf(p, id, r))!.state;
    await until(() => changes.some((c) => c.entryId === id && c.state === state), "its event");
    await until(async () => !activeTemp.has(`find-${id}`) && !(await exists(folderOf(id))), "its folder to go");
  };
  /** A typed line made into a record (copies off), then the copy part started with `copies` on. */
  async function recordMade(o: { encrypted?: boolean; gov?: string } = {}): Promise<{ p: Project; r: FindRunner; eid: string; sid: string }> {
    know(LINE, cr(ZORBLATT));
    const p = await project(o);
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    await until(async () => !!(await entryOf(p, added[0]!.id))?.sourceId, "the record");
    return { p, r, eid: added[0]!.id, sid: (await entryOf(p, added[0]!.id))!.sourceId! };
  }
  const pendingReviews = async (p: Project) => (await readReviewEntries(coreOf(), coreOf().state(p.id))).filter((e) => e.status === "pending");
  const heldDirOf = (p: Project) => join(lib.root, p.folder, "find", "held");
  /** The entry's work folder, in the library's folder or (an encrypted project's) in the private one. */
  const folderOf = (eid: string) => [join(lib.root, ".tmp"), temp.copies()].map((place) => join(place, `find-${eid}`));
  const exists = async (path: string | string[]) => {
    for (const p of [path].flat()) if (await readdir(p).then(() => true, () => false)) return true;
    return false;
  };

  it("cleanAcquiredAddress removes the user name, password, query and fragment", () => {
    expect(cleanAcquiredAddress("https://user:secret@europepmc.org/articles/PMC1?pdf=render&token=abc#page=2")).toBe("https://europepmc.org/articles/PMC1");
    expect(cleanAcquiredAddress("https://arxiv.org/pdf/2101.00001")).toBe("https://arxiv.org/pdf/2101.00001");
    expect(cleanAcquiredAddress("not an address")).toBe("");
  });

  // FR-655 (WB4 M1): the address can be the researcher's own tab, so a session's key in its path is not kept either.
  it("cleanAcquiredAddress removes a session's key from the path, and keeps old DOIs and ids that only look like a key", () => {
    const rows: Array<[raw: string, kept: string]> = [
      ["https://pub.example.org/content/a;jsessionid=1c5xk.live-02/b.pdf?x=1", "https://pub.example.org/content/a/b.pdf"],
      ["https://repo.example.org/bitstream/1/2/b.pdf;jsessionid=MADEUP0SESSION", "https://repo.example.org/bitstream/1/2/b.pdf"],
      // ASP.NET's is a segment of its own: alone, with its other parts, with its parentheses escaped.
      ["https://pub.example.org/(S(madeup2session3value4of5))/b.pdf", "https://pub.example.org/b.pdf"],
      ["https://pub.example.org/app/(X(1)A(madeupticket)S(madeup2session3value4of5))/c/b.pdf", "https://pub.example.org/app/c/b.pdf"],
      ["https://pub.example.org/%28S%28madeup2session3value4of5%29%29/b.pdf", "https://pub.example.org/b.pdf"],
      // Both in one segment: the parameter goes first, or the segment would not be known as ASP.NET's.
      ["https://pub.example.org/(S(madeup2session3value4of5));jsessionid=MADEUP0SESSION/b.pdf", "https://pub.example.org/b.pdf"],
      // Kept: an old DOI's ";2-1", a parameter that names no secret, other parentheses, ids that only look like a key.
      ...[
        "https://pub.example.org/doi/pdf/10.5555/(SICI)1234-5678(199901)1:1%3C1::AID-AO1%3E3.0.CO;2-1",
        "https://pub.example.org/a;v=2/(draft)/b(S(1)).pdf",
        "https://repo.example.org/files/0123456789abcdef0123456789abcdef/aB3dE5gH7jK9mN1pQ3rS5t/b.pdf",
      ].map((same): [string, string] => [same, same]),
    ];
    expect(rows.map(([raw]) => cleanAcquiredAddress(raw))).toEqual(rows.map(([, kept]) => kept));
    // Still "" for what cannot be read as an address, though what stands before its ";" could be, and for an address
    // that is too long only with the key in it: a screen names the site of the same addresses as before.
    expect(cleanAcquiredAddress("https://pub.example.org;%zz/a")).toBe("");
    expect(cleanAcquiredAddress(`https://pub.example.org/${"a".repeat(1960)};jsessionid=MADEUP0SESSION`)).toBe("");
    const longest = "https://pub.example.org/".padEnd(2000, "a");
    expect([cleanAcquiredAddress(longest), cleanAcquiredAddress(`${longest}a`)]).toEqual([longest, ""]);
  });

  it("FR-709: every copy service switched off AND the rules not allowing free_copy: the rules' reason (the rules first, as in the record part)", async () => {
    settings = { ...DEFAULT_SEARCH_SETTINGS, copies: DEFAULT_SEARCH_SETTINGS.copies!.map((c) => ({ ...c, on: false })) };
    const { p, eid } = await recordMade({ gov: GOV("acquireMethods: [reference_lookup]") });
    await until(async () => (await entryOf(p, eid))?.reason !== undefined, "the copy part to rest");
    expect((await entryOf(p, eid))!).toMatchObject({ state: "record-complete", reason: { code: "copy-not-allowed", by: "rules" } });
    expect(copyRequests).toEqual([]);
  });

  it("nothing is asked and nothing downloaded when the rules do not allow free_copy, and the entry says so in words", async () => {
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
    files.set("https://arxiv.org/pdf/2101.00001", await good());
    const { p, eid } = await recordMade({ gov: GOV("acquireMethods: [reference_lookup]") });
    await until(async () => (await entryOf(p, eid))?.reason?.code === "copy-not-allowed", "the refusal");
    const e = (await entryOf(p, eid))!;
    expect(e).toMatchObject({ state: "record-complete", reason: { code: "copy-not-allowed", by: "rules" } });
    expect(copyRequests).toEqual([]);
    expect(fileRequests).toEqual([]);
    // Not tried again by itself: only the next open or unlock looks again.
    await new Promise((res) => setTimeout(res, 50));
    expect(copyRequests).toEqual([]);
  });

  // Task F14 (R317): the runner hands the lookup client's recorded file answers down to the download; with them, the
  // process's dispatcher (the "network" here) is never asked for a file — recorded or not.
  it("with the lookup client's recorded file answers, the runner downloads through them and never through the network", async () => {
    const fixtures = join(tmp, "recorded");
    await mkdir(fixtures);
    await writeFile(join(fixtures, "good-handbuilt.pdf"), await good());
    await writeFile(
      join(fixtures, "answers.json"),
      JSON.stringify({ v: 1, answers: {}, files: { "https://europepmc.org/articles/PMC77?pdf=render": { status: 302, location: "https://arxiv.org/pdf/2101.00009" }, "https://arxiv.org/pdf/2101.00009": { status: 200, file: "good-handbuilt.pdf" } } }),
    );
    const rec = recordedLookupsFromEnv({ NODE_ENV: "test", [LOOKUP_FIXTURES_ENV]: fixtures })!.files;
    vi.spyOn(http, "recordedFiles", "get").mockReturnValue(rec);
    // The "network" would answer both addresses with a file: only the recorded answers may be used.
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001", "https://europepmc.org/articles/PMC77?pdf=render"]);
    files.set("https://arxiv.org/pdf/2101.00001", await good());
    files.set("https://europepmc.org/articles/PMC77?pdf=render", await good());
    const { p, eid, sid } = await recordMade();
    await copyDone(p, eid);
    // The first offer has no recorded answer (404, the next is tried); the second is a recorded redirect to a file.
    expect((await entryOf(p, eid))!).toMatchObject({ state: "needs-check", reason: { code: "file-looks-right" } });
    expect((await repo.getSource(p.id, sid)).assets).toEqual([]);
    expect(fileRequests).toEqual([]);
  });

  it("an entry already in the library is never fetched for", async () => {
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
    files.set("https://arxiv.org/pdf/2101.00001", await good());
    know(LINE, cr(ZORBLATT));
    const p = await project();
    await importLikeAttach(p, ZORBLATT);
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    await settled(p, added[0]!.id);
    await new Promise((res) => setTimeout(res, 50));
    expect((await entryOf(p, added[0]!.id))!.state).toBe("already");
    expect(copyRequests).toEqual([]);
    expect(fileRequests).toEqual([]);
  });

  // R301: was "the first passing offer is attached …"; the same file is now held, and Use this file attaches it.
  it("the first passing offer is held (nothing attached), and Use this file attaches it; the provenance of the file says free_copy, the service and a clean address", async () => {
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001", "https://europepmc.org/articles/PMC77;jsessionid=MADEUPF11?pdf=render", "https://arxiv.org/pdf/2101.00003"]);
    files.set("https://arxiv.org/pdf/2101.00001", await other(1));
    files.set("https://europepmc.org/articles/PMC77;jsessionid=MADEUPF11?pdf=render", await good());
    files.set("https://arxiv.org/pdf/2101.00003", await good());
    const { p, r, eid, sid } = await recordMade();
    await copyDone(p, eid);
    expect((await entryOf(p, eid))!).toMatchObject({ state: "needs-check", reason: { code: "file-looks-right" } });
    expect((await repo.getSource(p.id, sid)).assets).toEqual([]);
    // The third offer was never asked for; the folder is gone.
    expect(fileRequests.filter((k) => k.includes("2101.00003"))).toEqual([]);
    expect(await exists(folderOf(eid))).toBe(false);
    expect(activeTemp.has(`find-${eid}`)).toBe(false);
    expect(changes.filter((c) => c.entryId === eid).map((c) => c.state)).toEqual(["looking-up", "record-complete", "looking-for-copy", "fetching", "needs-check"]);
    const [rev] = await pendingReviews(p);
    expect((await r.resolveHeld(p.id, rev!.id, "attach"))?.state).toBe("in-library");
    const sf = await repo.getSource(p.id, sid);
    expect(sf.assets).toHaveLength(1);
    expect(sf.assets[0]).toMatchObject({
      role: "original",
      kind: "pdf",
      mime: "application/pdf",
      acquired: { method: "free_copy", via: "service", service: "openalex", address: "https://europepmc.org/articles/PMC77", access: "public", tool: { name: FIND_TOOL }, check: { result: "match", by: "title" } },
    });
    // R292: a match is always by "title" (a DOI is never evidence). Nothing waits any more.
    expect(await pendingReviews(p)).toEqual([]);
    expect(await readdir(heldDirOf(p))).toEqual([]);
  });

  // R293 a: the record's container title reaches the check (clause 4: a line holding it may stand directly above the title).
  const journalAbove = () => buildPdf({ title: ZORBLATT.title, author: "Mirabel Quillfeather", lines: ["Journal of Invented Studies", ZORBLATT.title, "Mirabel Quillfeather", `doi:${ZORBLATT.doi}`, ...PAGE] });
  // R301: was "… is attached when the record names that journal"; it is now held with the advice that it looks right.
  it("R293 a: a file whose journal's name stands alone above the title looks right when the record names that journal (held, not attached)", async () => {
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
    files.set("https://arxiv.org/pdf/2101.00001", await journalAbove());
    const { p, eid, sid } = await recordMade();
    await copyDone(p, eid);
    expect((await entryOf(p, eid))!).toMatchObject({ state: "needs-check", reason: { code: "file-looks-right" } });
    expect((await repo.getSource(p.id, sid)).assets).toEqual([]);
  });
  it("R293 a: the same file is held when the record names no journal", async () => {
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
    files.set("https://arxiv.org/pdf/2101.00001", await journalAbove());
    know(LINE, cr({ ...ZORBLATT, noContainer: true }));
    const p = await project();
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    const eid = added[0]!.id;
    await until(async () => !!(await entryOf(p, eid))?.sourceId, "the record");
    await copyDone(p, eid);
    expect((await entryOf(p, eid))!).toMatchObject({ state: "needs-check", reason: { code: "file-other-kind" } });
  });

  it("no offer passes: the first failing file is held, one per entry, and the entry needs a check", async () => {
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001", "https://arxiv.org/pdf/2101.00002"]);
    const first = await other(1);
    files.set("https://arxiv.org/pdf/2101.00001", first);
    files.set("https://arxiv.org/pdf/2101.00002", await other(2));
    const { p, eid, sid } = await recordMade();
    await copyDone(p, eid);
    expect((await entryOf(p, eid))!).toMatchObject({ state: "needs-check", reason: { code: "file-other-doi" } });
    expect((await repo.getSource(p.id, sid)).assets).toEqual([]);
    expect(await readdir(heldDirOf(p))).toEqual([`${eid}.pdf`]);
    expect((await readFile(join(heldDirOf(p), `${eid}.pdf`))).equals(first)).toBe(true);
    const [rev, ...more] = await pendingReviews(p);
    expect(more).toEqual([]);
    expect(rev).toMatchObject({ sourceId: sid, cause: { kind: "acquired-file-mismatch", findEntryId: eid }, heldFile: { why: "other-doi", kind: "pdf", fileDoi: "10.5555/ao.f11.other1", acquired: { service: "openalex", address: "https://arxiv.org/pdf/2101.00001" } } });
    expect(await exists(folderOf(eid))).toBe(false);
  });

  it("Use this file attaches the held file and the entry is in the library; Not this file destroys the held copy", async () => {
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
    files.set("https://arxiv.org/pdf/2101.00001", await other(1));
    know(LINE_2, cr(ZORBLATT));
    const { p, r, eid, sid } = await recordMade();
    await copyDone(p, eid);
    const [rev] = await pendingReviews(p);
    const done = await r.resolveHeld(p.id, rev!.id, "attach");
    expect(done?.state).toBe("in-library");
    expect((await repo.getSource(p.id, sid)).assets[0]!.acquired).toMatchObject({ method: "free_copy", service: "openalex", check: { result: "accepted-after-mismatch", why: "other-doi" } });
    expect(await readdir(heldDirOf(p))).toEqual([]);
    expect(changes.at(-1)).toEqual({ projectId: p.id, entryId: eid, state: "in-library" });
  });

  it("Not this file: the held copy is destroyed and the entry has no open copy, saying why", async () => {
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
    files.set("https://arxiv.org/pdf/2101.00001", await other(1));
    const { p, r, eid } = await recordMade();
    await copyDone(p, eid);
    const [rev] = await pendingReviews(p);
    const done = await r.resolveHeld(p.id, rev!.id, "discard");
    expect(done).toMatchObject({ state: "no-open-copy", reason: { code: "not-this-file" } });
    expect(await readdir(heldDirOf(p))).toEqual([]);
    expect(await pendingReviews(p)).toEqual([]);
  });

  it("removing the entry discards its held file and closes its review entry", async () => {
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
    files.set("https://arxiv.org/pdf/2101.00001", await other(1));
    const { p, r, eid } = await recordMade();
    await copyDone(p, eid);
    await r.remove(p.id, eid);
    expect(await readdir(heldDirOf(p))).toEqual([]);
    expect(await pendingReviews(p)).toEqual([]);
    expect(await entryOf(p, eid)).toBeUndefined();
  });

  /** A record of another work in the project, for the files already waiting (held as the runner holds them). */
  async function otherRecord(p: Project): Promise<string> {
    const before = new Set(repo.listSourceIds(p.id));
    await importLikeAttach(p, { ...ZORBLATT, doi: "10.5555/ao.f11.someother", title: "Some Other Work Entirely" });
    return repo.listSourceIds(p.id).find((id) => !before.has(id))!;
  }
  /** `n` more files waiting for the researcher's check in the project, each for an entry of its own. */
  async function fillHeld(p: Project, otherSid: string, n: number): Promise<void> {
    const scratch = join(tmp, "x.pdf");
    await writeFile(scratch, await other(9));
    const at = new Date(NOW).toISOString();
    const waiting: FindEntry[] = Array.from({ length: n }, () => ({ id: newId(), projectId: p.id, typed: "x y", state: "fetching", createdAt: at, updatedAt: at, attempts: 0, sourceId: otherSid }));
    await appendFindEntries(coreOf(), p.id, waiting, "add");
    for (const w of waiting) {
      await holdMismatchedFile(coreOf(), p.id, {
        entry: { ...w, state: "needs-check" },
        sourceId: otherSid,
        fromPath: scratch,
        facts: { why: "title-absent", kind: "pdf", bytes: 1, acquired: { method: "free_copy", via: "service", address: "https://arxiv.org/pdf/1", at, tool: { name: FIND_TOOL, version: "0" }, access: "public" } },
      });
    }
  }

  // ------------------------------------------------------------------------------------------------------------
  // R296: nothing is attached by itself; every found file waits for the researcher, the check's answer as advice.

  it("R296 a, b, R301: a matching file is held, not attached; its review entry and queue entry carry the service's sentences", async () => {
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001", "https://europepmc.org/articles/PMC77;jsessionid=MADEUPF11?pdf=render", "https://arxiv.org/pdf/2101.00003"]);
    files.set("https://arxiv.org/pdf/2101.00001", await other(1));
    const right = await good();
    files.set("https://europepmc.org/articles/PMC77;jsessionid=MADEUPF11?pdf=render", right);
    files.set("https://arxiv.org/pdf/2101.00003", await good());
    const { p, eid, sid } = await recordMade();
    await copyDone(p, eid);
    expect((await entryOf(p, eid))!).toMatchObject({ state: "needs-check", reason: { code: "file-looks-right" } });
    expect(FIND_REASON_TEXT["file-looks-right"]).toBe("This looks like the right file. Check it, then use it.");
    expect((await repo.getSource(p.id, sid)).assets).toEqual([]);
    // The file that looks right is the one held, in the same place as any held file; the file before it that did not
    // match is dropped; the offer after it is never asked for.
    expect(await readdir(heldDirOf(p))).toEqual([`${eid}.pdf`]);
    expect((await readFile(join(heldDirOf(p), `${eid}.pdf`))).equals(right)).toBe(true);
    expect(fileRequests.filter((k) => k.includes("2101.00003"))).toEqual([]);
    const [rev, ...more] = await pendingReviews(p);
    expect(more).toEqual([]);
    expect(rev).toMatchObject({
      sourceId: sid,
      kind: "verification",
      reasons: [HELD_FILE_LOOKS_RIGHT_TEXT],
      cause: { kind: "acquired-file-mismatch", findEntryId: eid },
      heldFile: { why: "looks-right", by: "title", kind: "pdf", acquired: { service: "openalex", address: "https://europepmc.org/articles/PMC77" } },
    });
    expect(HELD_FILE_LOOKS_RIGHT_TEXT).toBe("A file was found for this record. It looks like the right file: its first page shows the record's title with the author directly below.");
    expect(await exists(folderOf(eid))).toBe(false);
    expect(activeTemp.has(`find-${eid}`)).toBe(false);
    expect(changes.filter((c) => c.entryId === eid).map((c) => c.state)).toEqual(["looking-up", "record-complete", "looking-for-copy", "fetching", "needs-check"]);
  });

  // R301 (a): the rule itself. Over the copy part's paths, nothing adds a file to the source but the researcher's
  // "Use this file": no asset and no `asset.add-original` change before it; after it, exactly one asset, made by the
  // held file's decision (`project.find.held-attach`).
  const noAssetUntilDecided = async (p: Project, r: FindRunner, eid: string, sid: string) => {
    await copyDone(p, eid);
    expect((await entryOf(p, eid))!.state).toBe("needs-check");
    expect((await repo.getSource(p.id, sid)).assets).toEqual([]);
    expect(await auditText(p)).not.toContain("asset.add-original");
    const [rev, ...more] = await pendingReviews(p);
    expect(more).toEqual([]);
    expect((await r.resolveHeld(p.id, rev!.id, "attach"))?.state).toBe("in-library");
    expect((await repo.getSource(p.id, sid)).assets).toHaveLength(1);
    const audit = await auditText(p);
    expect(audit).toContain("project.find.held-attach");
    expect(audit).not.toContain("asset.add-original");
  };
  const scenarios: Array<[string, () => Promise<{ p: Project; r: FindRunner; eid: string; sid: string }>]> = [
    [
      "a matching file that carries the record's DOI",
      async () => {
        oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
        files.set("https://arxiv.org/pdf/2101.00001", await good());
        return recordMade();
      },
    ],
    [
      "a file that does not match",
      async () => {
        oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
        files.set("https://arxiv.org/pdf/2101.00001", await other(1));
        return recordMade();
      },
    ],
    [
      "Try again after some services could not be reached",
      async () => {
        settings = { ...DEFAULT_SEARCH_SETTINGS, copies: DEFAULT_SEARCH_SETTINGS.copies!.map((c) => ({ ...c, on: c.id === "openalex" || c.id === "semanticscholar" })) };
        const m = await recordMade();
        await copyDone(m.p, m.eid);
        expect((await entryOf(m.p, m.eid))!.reason?.code).toBe("copy-some-unreachable");
        // Semantic Scholar answers now, with a copy (OpenAlex's "none" stays in the lookup cache).
        agent
          .get("https://api.semanticscholar.org")
          .intercept({ path: (q: string) => q.startsWith("/graph/v1/paper/DOI:"), method: "GET" })
          .reply(200, JSON.stringify({ openAccessPdf: { url: "https://arxiv.org/pdf/2101.00001" } }), { headers: { "content-type": "application/json" } });
        files.set("https://arxiv.org/pdf/2101.00001", await good());
        await m.r.retry(m.p.id, m.eid);
        return m;
      },
    ],
    [
      "a resume after the rules were saved",
      async () => {
        oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
        files.set("https://arxiv.org/pdf/2101.00001", await good());
        const m = await recordMade({ gov: GOV("acquireMethods: [reference_lookup]") });
        await until(async () => (await entryOf(m.p, m.eid))?.reason?.code === "copy-not-allowed", "the refusal");
        const { sha256 } = await repo.getGovernance(m.p.id);
        await repo.setGovernance(m.p.id, GOV("acquireMethods: [reference_lookup, free_copy]"), { baseSha256: sha256, reason: "free copies allowed" });
        m.r.resume(m.p.id);
        return m;
      },
    ],
    [
      "a new runner after the first was stopped in the middle of a download",
      async () => {
        oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
        holdFiles.add("https://arxiv.org/pdf/2101.00001");
        const m = await recordMade();
        await until(() => heldFiles.length === 1, "the download to start");
        await m.r.stopAll();
        holdFiles.clear();
        files.set("https://arxiv.org/pdf/2101.00001", await good());
        const r2 = runner();
        r2.resume(m.p.id);
        return { ...m, r: r2 };
      },
    ],
  ];
  for (const [what, make] of scenarios) {
    it(`R301: no path leads from a download to a file on the source without the researcher's decision — ${what}`, async () => {
      const { p, r, eid, sid } = await make();
      await noAssetUntilDecided(p, r, eid, sid);
    });
  }

  it("R296 b: Use this file on a looks-right file attaches it and records the check's result (and the review entry the researcher's decision)", async () => {
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
    files.set("https://arxiv.org/pdf/2101.00001", await good());
    const { p, r, eid, sid } = await recordMade();
    await copyDone(p, eid);
    const [rev] = await pendingReviews(p);
    const done = await r.resolveHeld(p.id, rev!.id, "attach");
    expect(done?.state).toBe("in-library");
    const [a, ...rest] = (await repo.getSource(p.id, sid)).assets;
    expect(rest).toEqual([]);
    expect(a!.acquired).toMatchObject({ method: "free_copy", service: "openalex", address: "https://arxiv.org/pdf/2101.00001", check: { result: "match", by: "title" } });
    expect(await readdir(heldDirOf(p))).toEqual([]);
    const all = await readReviewEntries(coreOf(), coreOf().state(p.id));
    expect(all.find((e) => e.id === rev!.id)).toMatchObject({ status: "resolved", decision: "file-attached" });
    expect(changes.at(-1)).toEqual({ projectId: p.id, entryId: eid, state: "in-library" });
  });

  it("R296 b: Not this file on a looks-right file destroys it and says so as built", async () => {
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
    files.set("https://arxiv.org/pdf/2101.00001", await good());
    const { p, r, eid, sid } = await recordMade();
    await copyDone(p, eid);
    const [rev] = await pendingReviews(p);
    const done = await r.resolveHeld(p.id, rev!.id, "discard");
    expect(done).toMatchObject({ state: "no-open-copy", reason: { code: "not-this-file" } });
    expect(await readdir(heldDirOf(p))).toEqual([]);
    expect(await pendingReviews(p)).toEqual([]);
    expect((await repo.getSource(p.id, sid)).assets).toEqual([]);
    expect((await entryOf(p, eid))!.state).toBe("no-open-copy");
  });

  it(`R296 d: at the limit (${FIND_HELD_MAX} files waiting) nothing is asked and nothing downloaded; the entry waits with its sentence; woken while still at it, it asks nothing; a decision on a waiting file wakes it`, async () => {
    expect(FIND_HELD_MAX).toBe(50);
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
    files.set("https://arxiv.org/pdf/2101.00001", await good());
    know(LINE, cr(ZORBLATT));
    const p = await project();
    await fillHeld(p, await otherRecord(p), FIND_HELD_MAX);
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    const eid = added[0]!.id;
    const waits = async () => {
      const e = await entryOf(p, eid);
      return e?.state === "record-complete" && e.reason?.code === "held-full";
    };
    await until(waits, "the wait");
    expect((await entryOf(p, eid))!).toMatchObject({ state: "record-complete", reason: { code: "held-full" } });
    expect((await entryOf(p, eid))!.nextTryAt).toBeUndefined();
    expect(FIND_REASON_TEXT["held-full"]).toBe("50 files are already waiting for your check. This one goes on by itself when you have decided on some of them.");
    expect(copyRequests).toEqual([]);
    expect(fileRequests).toEqual([]);
    // Woken while the limit is still reached (as at opening or unlocking): it goes back to waiting, having asked nothing.
    const lines = (await readFile(join(lib.root, p.folder, "find", "queue.jsonl"))).length;
    r.resume(p.id);
    await new Promise((res) => setTimeout(res, 100));
    expect(await waits()).toBe(true);
    expect((await readFile(join(lib.root, p.folder, "find", "queue.jsonl"))).length).toBe(lines);
    // Try again: judged again from "looking for a copy", and back to waiting, having asked nothing.
    expect((await r.retry(p.id, eid)).state).toBe("looking-for-copy");
    await until(waits, "the wait again");
    expect(copyRequests).toEqual([]);
    expect(fileRequests).toEqual([]);
    // R305 b: a decision on a waiting file ("Not this file") wakes it by itself: the entry goes on.
    const [first] = await pendingReviews(p);
    await r.resolveHeld(p.id, first!.id, "discard");
    await copyDone(p, eid);
    expect((await entryOf(p, eid))!).toMatchObject({ state: "needs-check", reason: { code: "file-looks-right" } });
    expect(copyRequests).toHaveLength(1);
    expect(await readdir(heldDirOf(p))).toHaveLength(FIND_HELD_MAX);
  });

  it("R305 b: decisions on waiting files wake only the entries waiting for the limit; a download under way is neither aborted nor requested again (fifty decisions in a row)", async () => {
    const QUORVANE: Work = { doi: "10.5555/ao.f11.quorvane", title: "Quorvane Ledger of Tides", family: "Pellucid", year: 2003 };
    const LINE_Q = "Pellucid, Quorvane Ledger of Tides, 2003";
    const A_URL = "https://arxiv.org/pdf/2101.00001";
    // Another host: downloads are one at a time per host (F10), and A holds arxiv.org's.
    const B_URL = "https://europepmc.org/articles/PMC88?pdf=render";
    oaCopies.set(ZORBLATT.doi!, [A_URL]);
    oaCopies.set(QUORVANE.doi!, [B_URL]);
    files.set(B_URL, await other(2));
    holdFiles.add(A_URL);
    know(LINE, cr(ZORBLATT));
    know(LINE_Q, cr(QUORVANE));
    const p = await project();
    const otherSid = await otherRecord(p);
    await fillHeld(p, otherSid, FIND_HELD_MAX - 1);
    const r = runner();
    // A: its download held open (one place was free when it looked).
    const a = (await r.add(p.id, [LINE])).added[0]!.id;
    await until(() => heldFiles.length === 1, "A's download to start");
    // The last place is taken; B then finds the limit reached and waits.
    await fillHeld(p, otherSid, 1);
    const b = (await r.add(p.id, [LINE_Q])).added[0]!.id;
    await until(async () => (await entryOf(p, b))?.reason?.code === "held-full", "B to wait");
    const fills = (await pendingReviews(p)).filter((e) => e.sourceId === otherSid);
    expect(fills).toHaveLength(FIND_HELD_MAX);
    for (const e of fills) await r.resolveHeld(p.id, e.id, "discard");
    // B went on by itself and its file waits; A's download was never aborted nor asked for again.
    await copyDone(p, b);
    expect((await entryOf(p, b))!.state).toBe("needs-check");
    expect(heldFiles[0]!.aborted).toBe(false);
    expect(fileRequests.filter((k) => k === A_URL)).toHaveLength(1);
    expect(copyRequests.filter((k) => k.includes("zorblatt"))).toHaveLength(1);
    expect((await entryOf(p, a))!.state).toBe("fetching");
  });

  it("R296 d: the hold's own refusal at the limit ends as a wait, the file dropped, nothing left in the temporary folder", async () => {
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
    holdFiles.add("https://arxiv.org/pdf/2101.00001");
    know(LINE, cr(ZORBLATT));
    const p = await project();
    const otherSid = await otherRecord(p);
    await fillHeld(p, otherSid, FIND_HELD_MAX - 1);
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    const eid = added[0]!.id;
    await until(() => heldFiles.length === 1, "the download to start");
    // The last place is taken while the file is downloaded (the limit was looked at before asking: one place was free).
    await fillHeld(p, otherSid, 1);
    heldFiles[0]!.respond(200, await good());
    await until(async () => (await entryOf(p, eid))?.reason?.code === "held-full", "the wait");
    expect((await entryOf(p, eid))!).toMatchObject({ state: "record-complete", reason: { code: "held-full" } });
    expect(await readdir(heldDirOf(p))).toHaveLength(FIND_HELD_MAX);
    expect((await readdir(heldDirOf(p))).some((n) => n.startsWith(eid))).toBe(false);
    expect((await pendingReviews(p)).some((e) => e.cause?.kind === "acquired-file-mismatch" && e.cause.findEntryId === eid)).toBe(false);
    await until(async () => !activeTemp.has(`find-${eid}`) && !(await exists(folderOf(eid))), "its folder to go");
    expect(await exists(folderOf(eid))).toBe(false);
  });

  it("R296 d: an entry stored as failed / held-full (by an earlier run) is accepted by Try again, and goes on", async () => {
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
    files.set("https://arxiv.org/pdf/2101.00001", await good());
    settings = { ...DEFAULT_SEARCH_SETTINGS, copies: DEFAULT_SEARCH_SETTINGS.copies!.map((c) => ({ ...c, on: false })) };
    const { p, r, eid } = await recordMade();
    // R312 c: with every copy service off the entry rests "record-complete / switched-off" (its second write).
    await until(async () => (await entryOf(p, eid))?.reason?.code === "switched-off" && changes.filter((c) => c.entryId === eid && c.state === "record-complete").length === 2, "the record");
    const cur = (await entryOf(p, eid))!;
    await appendFindEntries(coreOf(), p.id, [{ ...cur, state: "failed", reason: { code: "held-full" }, updatedAt: new Date(NOW + 1).toISOString() }], "update");
    settings = COPY_ONLY_OPENALEX();
    expect((await r.retry(p.id, eid)).state).toBe("looking-for-copy");
    await copyDone(p, eid);
    expect((await entryOf(p, eid))!).toMatchObject({ state: "needs-check", reason: { code: "file-looks-right" } });
  });

  /** R310: the project holds FIND_HELD_MAX waiting files and one entry (Zorblatt) waits for a place. */
  async function atTheLimit(): Promise<{ p: Project; r: FindRunner; eid: string }> {
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
    files.set("https://arxiv.org/pdf/2101.00001", await good());
    know(LINE, cr(ZORBLATT));
    const p = await project();
    await fillHeld(p, await otherRecord(p), FIND_HELD_MAX);
    const r = runner();
    const eid = (await r.add(p.id, [LINE])).added[0]!.id;
    await until(async () => (await entryOf(p, eid))?.reason?.code === "held-full", "the wait");
    expect(copyRequests).toEqual([]);
    return { p, r, eid };
  }

  it("R310 a (I1): removing an entry whose file was waiting frees its place and wakes the entry waiting for the limit; nothing else is asked again", async () => {
    const { p, r, eid } = await atTheLimit();
    const [first] = await pendingReviews(p);
    const gone = (first!.cause as { findEntryId: string }).findEntryId;
    await r.remove(p.id, gone);
    await copyDone(p, eid);
    expect((await entryOf(p, eid))!).toMatchObject({ state: "needs-check", reason: { code: "file-looks-right" } });
    expect(copyRequests).toHaveLength(1);
    expect(fileRequests).toEqual(["https://arxiv.org/pdf/2101.00001"]);
    expect(await readdir(heldDirOf(p))).toHaveLength(FIND_HELD_MAX);
    // The other waiting files' entries are as they were.
    expect(await pendingReviews(p)).toHaveLength(FIND_HELD_MAX);
  });

  it("R310 a: removing an entry that had no waiting file wakes nothing (zero requests)", async () => {
    const { p, r, eid } = await atTheLimit();
    // A place freed without the runner (the library's own decision), so that a wake WOULD make the entry go on.
    const [first] = await pendingReviews(p);
    await resolveHeldFile(coreOf(), p.id, first!.id, "discard");
    const at = new Date(NOW).toISOString();
    const plain: FindEntry = { id: newId(), projectId: p.id, typed: "q r", state: "not-found", createdAt: at, updatedAt: at, attempts: 0 };
    await appendFindEntries(coreOf(), p.id, [plain], "add");
    await r.remove(p.id, plain.id);
    await new Promise((res) => setTimeout(res, 200));
    expect((await entryOf(p, eid))!).toMatchObject({ state: "record-complete", reason: { code: "held-full" } });
    expect(copyRequests).toEqual([]);
    expect(fileRequests).toEqual([]);
    // The control: the same entry is one the wake moves.
    await r.wakeHeldFull(p.id);
    await copyDone(p, eid);
    expect((await entryOf(p, eid))!.state).toBe("needs-check");
  });

  /** R310 b: an entry with its record, stored "failed / held-full" (as builds before R296 d stored it). */
  async function storedFailedHeldFull(n: number): Promise<{ p: Project; r: FindRunner; eid: string }> {
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
    files.set("https://arxiv.org/pdf/2101.00001", await good());
    settings = { ...DEFAULT_SEARCH_SETTINGS, copies: DEFAULT_SEARCH_SETTINGS.copies!.map((c) => ({ ...c, on: false })) };
    const { p, r, eid } = await recordMade();
    await until(async () => (await entryOf(p, eid))?.state === "record-complete" && changes.some((c) => c.entryId === eid && c.state === "record-complete"), "the record");
    await fillHeld(p, await otherRecord(p), n);
    const cur = (await entryOf(p, eid))!;
    await appendFindEntries(coreOf(), p.id, [{ ...cur, state: "failed", attempts: 3, reason: { code: "held-full" }, updatedAt: new Date(NOW + 1).toISOString() }], "update");
    settings = COPY_ONLY_OPENALEX();
    return { p, r, eid };
  }

  it("R310 b (M3): an entry stored failed / held-full goes on by itself when a decision frees a place", async () => {
    const { p, r, eid } = await storedFailedHeldFull(FIND_HELD_MAX);
    const [first] = await pendingReviews(p);
    await r.resolveHeld(p.id, first!.id, "discard");
    await until(async () => (await entryOf(p, eid))?.state === "needs-check", "the entry to go on");
    await copyDone(p, eid);
    expect((await entryOf(p, eid))!).toMatchObject({ state: "needs-check", reason: { code: "file-looks-right" } });
    expect(copyRequests).toHaveLength(1);
  });

  it("R310 b (M3): an entry stored failed / held-full goes on at the project-wide resume", async () => {
    const { p, r, eid } = await storedFailedHeldFull(FIND_HELD_MAX - 1);
    r.resume(p.id);
    await until(async () => (await entryOf(p, eid))?.state === "needs-check", "the entry to go on");
    await copyDone(p, eid);
    expect((await entryOf(p, eid))!).toMatchObject({ state: "needs-check", reason: { code: "file-looks-right" } });
    expect(copyRequests).toHaveLength(1);
  });

  it("no offer: no open copy, with the 'elsewhere' links for Where to get it", async () => {
    oaCopies.set(ZORBLATT.doi!, ["https://repository.example.edu/bitstream/zorblatt.pdf"]);
    const { p, eid } = await recordMade();
    await copyDone(p, eid);
    expect((await entryOf(p, eid))!).toMatchObject({ state: "no-open-copy", offers: [{ label: "A free copy may be at", host: "repository.example.edu", url: "https://repository.example.edu/bitstream/zorblatt.pdf" }] });
    expect(fileRequests).toEqual([]);
  });

  it("the folder is held in use from before the first download until the file is stored, and removed when the entry is done", async () => {
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
    files.set("https://arxiv.org/pdf/2101.00001", await good());
    holdFiles.add("https://arxiv.org/pdf/2101.00001");
    const { p, eid } = await recordMade();
    await until(() => heldFiles.length === 1, "the download to start");
    expect(activeTemp.has(`find-${eid}`)).toBe(true);
    heldFiles[0]!.respond(200, await good());
    // Still held while the file is checked and stored (R301: held for the researcher); given up and removed once it is.
    await until(async () => (await readdir(heldDirOf(p)).catch(() => [] as string[])).includes(`${eid}.pdf`) || !activeTemp.has(`find-${eid}`), "the file to be stored");
    expect(await readdir(heldDirOf(p))).toEqual([`${eid}.pdf`]);
    await copyDone(p, eid);
    expect(activeTemp.has(`find-${eid}`)).toBe(false);
    expect(await exists(folderOf(eid))).toBe(false);
  });

  for (const how of ["lock", "close"] as const) {
    it(`a ${how} during a download: aborted, nothing left, nothing written after it`, async () => {
      oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
      holdFiles.add("https://arxiv.org/pdf/2101.00001");
      const { p, r, eid } = await recordMade({ encrypted: true });
      await until(() => heldFiles.length === 1, "the download to start");
      expect(await exists(folderOf(eid))).toBe(true);
      const queueBytes = await readFile(join(lib.root, p.folder, "find", "queue.jsonl"));
      const auditBefore = await auditText(p);
      if (how === "lock") {
        r.stop(p.id);
        repo.lockProject(p.id);
      } else await r.stopAll();
      await until(() => heldFiles[0]!.aborted, "the download to be aborted");
      await until(async () => !(await exists(folderOf(eid))), "the folder to go");
      expect(activeTemp.has(`find-${eid}`)).toBe(false);
      await new Promise((res) => setTimeout(res, 50));
      expect(await readFile(join(lib.root, p.folder, "find", "queue.jsonl"))).toEqual(queueBytes);
      expect(await auditText(p)).toBe(auditBefore);
      if (how === "lock") {
        // Unlocked, it resumes as looking for a copy, and goes on.
        await repo.unlockProject(p.id, "pw");
        holdFiles.clear();
        files.set("https://arxiv.org/pdf/2101.00001", await good());
        r.resume(p.id);
        await copyDone(p, eid);
        expect(changes.filter((c) => c.entryId === eid).map((c) => c.state).slice(-3)).toEqual(["looking-for-copy", "fetching", "needs-check"]);
      }
    });
  }

  // R301: the crash now comes in the change that HOLDS the file (there is no attach of the runner's own).
  it("a crash during fetching resumes as looking for a copy; nothing is half-held, and the file is then held for the researcher", async () => {
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
    files.set("https://arxiv.org/pdf/2101.00001", await good());
    know(LINE, cr(ZORBLATT));
    holdFiles.add("https://arxiv.org/pdf/2101.00001");
    const p = await project();
    // The crash comes in the change that holds the file: the marker is left, as if the process died there.
    const r = runner();
    const { added } = await r.add(p.id, [LINE]);
    const eid = added[0]!.id;
    await until(() => heldFiles.length === 1, "the download to start");
    seams.crashAt = "before-audit";
    heldFiles[0]!.respond(200, await good());
    await until(() => notes.some((n) => n.includes("SimulatedCrash")), "the crash");
    // A new process: the marker rolls the half change back (the held file, its review entry and the entry's line);
    // the entry resumes as looking for a copy.
    for (const x of runners) await x.stopAll();
    runners = [];
    handle.close();
    await lib.close();
    lib = await openLibrary(lib.root, mkDeps());
    handle = new IndexHandle(lib.root);
    repo = await repoFor();
    const sid = (await entryOf(p, eid))!.sourceId!;
    expect((await entryOf(p, eid))!.state).toBe("fetching");
    expect((await repo.getSource(p.id, sid)).assets).toEqual([]);
    expect(await readdir(heldDirOf(p)).catch(() => [])).toEqual([]);
    expect(await pendingReviews(p)).toEqual([]);
    holdFiles.clear();
    changes = [];
    runner().resume(p.id);
    await copyDone(p, eid);
    expect(changes.filter((c) => c.entryId === eid).map((c) => c.state)).toEqual(["looking-for-copy", "fetching", "needs-check"]);
    expect(await readdir(heldDirOf(p))).toEqual([`${eid}.pdf`]);
    expect((await repo.getSource(p.id, sid)).assets).toEqual([]);
  });

  // R301: was "a crash after the file is attached and before the entry's line" (the runner's own attach is gone); the
  // runner's answer to a source that has a file stays: the researcher's own file, the entry left "fetching".
  it("an entry left fetching beside a source that has the researcher's file: resumed, it is in the library, nothing downloaded or held", async () => {
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
    files.set("https://arxiv.org/pdf/2101.00001", await good());
    settings = { ...DEFAULT_SEARCH_SETTINGS, copies: DEFAULT_SEARCH_SETTINGS.copies!.map((c) => ({ ...c, on: false })) };
    const { p, eid, sid } = await recordMade();
    await until(() => changes.some((c) => c.entryId === eid && c.state === "record-complete"), "the record");
    const mine = join(tmp, "mine.pdf");
    await writeFile(mine, await good());
    await addCapturedOriginal(repo, p.id, sid, { fromPath: mine, kind: "pdf", ext: "pdf", mime: "application/pdf", label: "mine" }, "manual_upload");
    const cur = (await entryOf(p, eid))!;
    await appendFindEntries(coreOf(), p.id, [{ ...cur, state: "fetching", updatedAt: new Date(NOW + 1).toISOString() }], "update");
    settings = COPY_ONLY_OPENALEX();
    const n = fileRequests.length;
    runner().resume(p.id);
    await copyDone(p, eid);
    expect((await entryOf(p, eid))!.state).toBe("in-library");
    expect((await repo.getSource(p.id, sid)).assets).toHaveLength(1);
    expect(fileRequests.length).toBe(n);
    expect(copyRequests).toEqual([]);
    expect(await exists(heldDirOf(p))).toBe(false);
  });

  it("no title, address or file name in any audit entry, log line or event", async () => {
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001", "https://arxiv.org/pdf/2101.00002"]);
    files.set("https://arxiv.org/pdf/2101.00001", await other(1));
    files.set("https://arxiv.org/pdf/2101.00002", await other(2));
    const { p, r, eid } = await recordMade();
    await copyDone(p, eid);
    const [rev] = await pendingReviews(p);
    await r.resolveHeld(p.id, rev!.id, "attach");
    const audit = await auditText(p);
    const logs = notes.join("\n");
    for (const s of ["Zorblatt", "Habitus", "Quillfeather", "arxiv.org", "2101.0000", "Another Paper", "10.5555/ao.f11", ".pdf", "find/held"]) {
      expect(audit, s).not.toContain(s);
      expect(logs, s).not.toContain(s);
    }
    for (const c of changes) expect(Object.keys(c).sort()).toEqual(["entryId", "projectId", "state"]);
  });

  it("Unpaywall is not asked without an e-mail", async () => {
    settings = { ...DEFAULT_SEARCH_SETTINGS, copies: DEFAULT_SEARCH_SETTINGS.copies!.map((c) => ({ ...c, on: c.id === "unpaywall" || c.id === "openalex" })) };
    const unpaywall: string[] = [];
    agent
      .get("https://api.unpaywall.org")
      .intercept({ path: () => true, method: "GET" })
      .reply((o) => {
        unpaywall.push(String(o.path));
        return { statusCode: 200, data: "{}" };
      })
      .persist();
    const { p, eid } = await recordMade();
    await copyDone(p, eid);
    expect(unpaywall).toEqual([]);
    expect(copyRequests.length).toBe(1);
  });

  it("a download is bounded as a whole: past FIND_DOWNLOAD_TIMEOUT_MS (its wait for a place included) it is aborted and leaves nothing", async () => {
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
    holdFiles.add("https://arxiv.org/pdf/2101.00001");
    const { p, eid } = await recordMade();
    await until(() => heldFiles.length === 1, "the download to start");
    expect(FIND_DOWNLOAD_TIMEOUT_MS).toBe(240_000);
    timers.advance(FIND_DOWNLOAD_TIMEOUT_MS);
    await until(() => heldFiles[0]!.aborted, "the download to be aborted");
    // R379 (FR-A17): a copy was found but not fetched this time — not "no open copy": the entry waits to be tried again.
    await waitsToRetry(p, eid, 1);
    expect(await exists(folderOf(eid))).toBe(false);
  });

  /** The entry waits, its retry timer set and its download folder gone (R379: like an unreachable free-copy lookup). */
  const waitsToRetry = async (p: Project, eid: string, attempts: number, delay = FIND_RETRY_DELAYS_MS[attempts - 1]!) => {
    await until(async () => (await entryOf(p, eid))?.attempts === attempts && !!(await entryOf(p, eid))?.nextTryAt, `attempt ${attempts} waiting`);
    await until(async () => !activeTemp.has(`find-${eid}`) && !(await exists(folderOf(eid))), "its folder to go");
    await until(() => timers.pending.size > 0, "the retry's timer");
    const e = (await entryOf(p, eid))!;
    expect(e).toMatchObject({ state: "looking-for-copy", attempts });
    expect(e.reason).toBeUndefined();
    expect(e.nextTryAt).toBe(new Date(timers.now + delay).toISOString());
  };
  /** Every retry's delay waited out (`each` after each retry started), until the entry rests. */
  const retriesRunOut = async (p: Project, eid: string, each: (i: number) => Promise<void> = async () => {}) => {
    for (const [i, d] of FIND_RETRY_DELAYS_MS.entries()) {
      const before = fileRequests.length;
      timers.advance(d - 1);
      await new Promise((res) => setTimeout(res, 30));
      expect(fileRequests.length, "nothing downloaded before the delay").toBe(before);
      timers.advance(1);
      await until(() => fileRequests.length > before, `try ${i + 2}`);
      await each(i);
      if (i < FIND_RETRY_DELAYS_MS.length - 1) await waitsToRetry(p, eid, i + 2);
    }
    await copyDone(p, eid);
  };

  it("R379 (FR-A17): every download timed out: tried again like an unreachable lookup, then 'no open copy' saying a copy was found, with Try again; a later file is held for the researcher", async () => {
    const A = "https://arxiv.org/pdf/2101.00001";
    oaCopies.set(ZORBLATT.doi!, [A]);
    holdFiles.add(A);
    const { p, r, eid, sid } = await recordMade();
    await until(() => heldFiles.length === 1, "the download to start");
    timers.advance(FIND_DOWNLOAD_TIMEOUT_MS);
    await waitsToRetry(p, eid, 1);
    await retriesRunOut(p, eid, async (i) => {
      await until(() => heldFiles.length === i + 2, `download ${i + 2} to start`);
      timers.advance(FIND_DOWNLOAD_TIMEOUT_MS);
    });
    const e = (await entryOf(p, eid))!;
    expect(e).toMatchObject({ state: "no-open-copy", attempts: FIND_RETRY_DELAYS_MS.length + 1, reason: { code: "copy-not-downloaded" }, offers: [{ host: "arxiv.org" }] });
    expect(e.nextTryAt).toBeUndefined();
    expect(timers.pending.size).toBe(0);
    // Try again: the copy is looked for again; the file comes now and is HELD for the researcher's check, nothing attached.
    holdFiles.clear();
    files.set(A, await good());
    expect(await r.retry(p.id, eid)).toMatchObject({ state: "looking-for-copy", attempts: 0 });
    await copyDone(p, eid);
    expect((await entryOf(p, eid))!).toMatchObject({ state: "needs-check", reason: { code: "file-looks-right" } });
    expect(await pendingReviews(p)).toHaveLength(1);
    expect((await repo.getSource(p.id, sid)).assets).toHaveLength(0);
  });

  it("R379 (FR-A17): one offer 503 and another 404: a copy was found but not fetched (one may pass) — the same waits, then Try again", async () => {
    const A = "https://arxiv.org/pdf/2101.00001";
    const B = "https://arxiv.org/pdf/2101.00002";
    oaCopies.set(ZORBLATT.doi!, [A, B]);
    fileStatus.set(A, { status: 503 });
    const { p, r, eid } = await recordMade();
    await waitsToRetry(p, eid, 1);
    await retriesRunOut(p, eid);
    expect((await entryOf(p, eid))!).toMatchObject({ state: "no-open-copy", reason: { code: "copy-not-downloaded" }, offers: [{ host: "arxiv.org" }, { host: "arxiv.org" }] });
    expect(await r.retry(p.id, eid)).toMatchObject({ state: "looking-for-copy" });
  });

  it("FR-1039: Europe PMC's PDF address answers 404, as it does for days at a time: tried again on the same waits, not for ever, then Try again; the file is there later", async () => {
    const A = "https://europepmc.org/articles/PMC955550001?pdf=render";
    oaCopies.set(ZORBLATT.doi!, [A]);
    const { p, r, eid } = await recordMade();
    await waitsToRetry(p, eid, 1);
    await retriesRunOut(p, eid);
    const e = (await entryOf(p, eid))!;
    expect(e).toMatchObject({ state: "no-open-copy", attempts: FIND_RETRY_DELAYS_MS.length + 1, reason: { code: "copy-not-downloaded" }, offers: [{ host: "europepmc.org" }] });
    expect(e.nextTryAt).toBeUndefined();
    expect(timers.pending.size).toBe(0);
    files.set(A, await good());
    expect(await r.retry(p.id, eid)).toMatchObject({ state: "looking-for-copy", attempts: 0 });
    await copyDone(p, eid);
    expect((await entryOf(p, eid))!).toMatchObject({ state: "needs-check", reason: { code: "file-looks-right" } });
  });

  it("R379 (FR-A17): a second attempt that gets the file holds it for the researcher's check exactly as a first would", async () => {
    const A = "https://arxiv.org/pdf/2101.00001";
    oaCopies.set(ZORBLATT.doi!, [A]);
    fileStatus.set(A, { status: 502 });
    const { p, eid, sid } = await recordMade();
    await waitsToRetry(p, eid, 1);
    fileStatus.clear();
    files.set(A, await good());
    timers.advance(FIND_RETRY_DELAYS_MS[0]!);
    await copyDone(p, eid);
    expect((await entryOf(p, eid))!).toMatchObject({ state: "needs-check", reason: { code: "file-looks-right" } });
    const [rev] = await pendingReviews(p);
    expect(rev).toBeDefined();
    expect((await repo.getSource(p.id, sid)).assets).toHaveLength(0);
  });

  it("R379, R411 b (M6): a download's Retry-After shorter than the usual delay (5 s): the usual delay (60 s), nothing sooner", async () => {
    const A = "https://arxiv.org/pdf/2101.00001";
    oaCopies.set(ZORBLATT.doi!, [A]);
    fileStatus.set(A, { status: 429, headers: { "retry-after": "5" } });
    const { p, eid } = await recordMade();
    await waitsToRetry(p, eid, 1);
    const n = fileRequests.length;
    timers.advance(FIND_RETRY_DELAYS_MS[0]! - 1);
    await new Promise((res) => setTimeout(res, 30));
    expect(fileRequests.length).toBe(n);
  });

  const HOUR = 3_600_000;
  /** Nothing is requested before `ms` from now; at `ms`, the next try goes by itself. */
  const nothingBefore = async (ms: number) => {
    const n = fileRequests.length;
    const c = copyRequests.length;
    timers.advance(ms - 1);
    await new Promise((res) => setTimeout(res, 30));
    expect(fileRequests.length, "no file asked before the wait").toBe(n);
    expect(copyRequests.length, "no service asked before the wait").toBe(c);
    timers.advance(1);
    await until(() => fileRequests.length > n || copyRequests.length > c, "the next try at its time");
  };

  it("R411 b (M2): a download answered 429 with Retry-After 3600: the next try by itself an hour ahead, nothing requested before", async () => {
    const A = "https://arxiv.org/pdf/2101.00001";
    oaCopies.set(ZORBLATT.doi!, [A]);
    fileStatus.set(A, { status: 429, headers: { "retry-after": "3600" } });
    const { p, eid } = await recordMade();
    await waitsToRetry(p, eid, 1, HOUR);
    await nothingBefore(HOUR);
    // The number of tries is unchanged: the second waits the longer of its own delay and the hour again.
    await waitsToRetry(p, eid, 2, HOUR);
  });

  it("R411 b (M2): a Retry-After longer than an hour (7200) is cut to the hour", async () => {
    const A = "https://arxiv.org/pdf/2101.00001";
    oaCopies.set(ZORBLATT.doi!, [A]);
    fileStatus.set(A, { status: 429, headers: { "retry-after": "7200" } });
    const { p, eid } = await recordMade();
    await waitsToRetry(p, eid, 1, HOUR);
  });

  it("R411 b (M2): a Retry-After as an HTTP date, on a 503: honoured; several offers: the longest counts", async () => {
    const A = "https://arxiv.org/pdf/2101.00001";
    const B = "https://arxiv.org/pdf/2101.00002";
    oaCopies.set(ZORBLATT.doi!, [A, B]);
    fileStatus.set(A, { status: 503, headers: { "retry-after": new Date(timers.now + 1_800_000).toUTCString() } });
    fileStatus.set(B, { status: 429, headers: { "retry-after": "600" } });
    const { p, eid } = await recordMade();
    await waitsToRetry(p, eid, 1, 1_800_000);
    await nothingBefore(1_800_000);
  });

  // FR-757: the close comes while the next offer's download is on its way (its place given, its folder being made):
  // nothing is asked of that offer's host after the close began.
  it("FR-757: a close between two offers' downloads: the second offer's host is never asked", async () => {
    const A = "https://arxiv.org/pdf/2101.00001";
    const B = "https://arxiv.org/pdf/2101.00002";
    oaCopies.set(ZORBLATT.doi!, [A, B]);
    fileStatus.set(A, { status: 503 });
    files.set(B, await good());
    know(LINE, cr(ZORBLATT));
    const p = await project();
    let closing: Promise<void> | undefined;
    const r = runner({
      debug: (n) => {
        notes.push(n);
        // Offer A has just failed; the runner goes straight on to offer B. The close begins in the very next turn.
        if (!closing && n.startsWith("find: a free copy could not be downloaded")) queueMicrotask(() => (closing = r.stopAll()));
      },
    });
    await r.add(p.id, [LINE]);
    await until(() => closing !== undefined, "the close to begin");
    await closing;
    await new Promise((res) => setTimeout(res, 30));
    expect(fileRequests).toEqual([A]);
  });

  it("R411 b (M2): a download's unreadable Retry-After is ignored (the usual delay)", async () => {
    const A = "https://arxiv.org/pdf/2101.00001";
    oaCopies.set(ZORBLATT.doi!, [A]);
    fileStatus.set(A, { status: 503, headers: { "retry-after": "soon, please" } });
    const { p, eid } = await recordMade();
    await waitsToRetry(p, eid, 1);
  });

  it("R411 b (M2): a copy service answering 429 with Retry-After 3600 (every service asked): the wait honours it", async () => {
    oaAnswer = { status: 429, headers: { "retry-after": "3600" } };
    const { p, eid } = await recordMade();
    await waitsToRetry(p, eid, 1, HOUR);
    await nothingBefore(HOUR);
  });

  it("R411 b (M2): a copy service answering 503 with Retry-After 900: the wait honours it", async () => {
    oaAnswer = { status: 503, headers: { "retry-after": "900" } };
    const { p, eid } = await recordMade();
    await waitsToRetry(p, eid, 1, 900_000);
    await nothingBefore(900_000);
  });

  it("R411 b (M2): the researcher's Try again during an hour's wait goes at once", async () => {
    const A = "https://arxiv.org/pdf/2101.00001";
    oaCopies.set(ZORBLATT.doi!, [A]);
    fileStatus.set(A, { status: 429, headers: { "retry-after": "3600" } });
    const { p, r, eid, sid } = await recordMade();
    await waitsToRetry(p, eid, 1, HOUR);
    fileStatus.clear();
    files.set(A, await good());
    const n = fileRequests.length;
    expect(await r.retry(p.id, eid)).toMatchObject({ state: "looking-for-copy", attempts: 0 });
    await until(() => fileRequests.length > n, "the file asked at once");
    await copyDone(p, eid);
    expect((await entryOf(p, eid))!).toMatchObject({ state: "needs-check" });
    expect((await repo.getSource(p.id, sid)).assets).toHaveLength(0);
  });

  it("R411 c (M3): during the waits after failed downloads the entry keeps the links found, so the row can show them", async () => {
    const A = "https://arxiv.org/pdf/2101.00001";
    const B = "https://arxiv.org/pdf/2101.00002";
    oaCopies.set(ZORBLATT.doi!, [A, B]);
    fileStatus.set(A, { status: 503 });
    const { p, eid } = await recordMade();
    await waitsToRetry(p, eid, 1);
    expect((await entryOf(p, eid))!.offers?.map((o) => o.host)).toEqual(["arxiv.org", "arxiv.org"]);
    timers.advance(FIND_RETRY_DELAYS_MS[0]!);
    await waitsToRetry(p, eid, 2);
    expect((await entryOf(p, eid))!.offers?.map((o) => o.host)).toEqual(["arxiv.org", "arxiv.org"]);
  });

  it("R411 a (M1): a service unreachable and every offered file refused for good: 'no open copy' saying a copy may still exist, its links kept, Try again accepted", async () => {
    // Semantic Scholar has no answer in this world (the request fails); OpenAlex offers a link that answers 404.
    settings = { ...DEFAULT_SEARCH_SETTINGS, copies: DEFAULT_SEARCH_SETTINGS.copies!.map((c) => ({ ...c, on: c.id === "openalex" || c.id === "semanticscholar" })) };
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
    const { p, r, eid } = await recordMade();
    await copyDone(p, eid);
    const e = (await entryOf(p, eid))!;
    expect(e).toMatchObject({ state: "no-open-copy", reason: { code: "copy-some-unreachable" }, offers: [{ host: "arxiv.org" }] });
    expect(e.nextTryAt).toBeUndefined();
    expect(await r.retry(p.id, eid)).toMatchObject({ state: "looking-for-copy" });
  });

  it("R379 (FR-A17): every offer refused for good (404): no open copy as before, its links kept, nothing tried again", async () => {
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001", "https://arxiv.org/pdf/2101.00002"]);
    fileStatus.set("https://arxiv.org/pdf/2101.00002", { status: 410 });
    const { p, r, eid } = await recordMade();
    await copyDone(p, eid);
    const e = (await entryOf(p, eid))!;
    expect(e).toMatchObject({ state: "no-open-copy", offers: [{ host: "arxiv.org" }, { host: "arxiv.org" }] });
    expect(e.reason).toBeUndefined();
    expect(e.nextTryAt).toBeUndefined();
    expect(timers.pending.size).toBe(0);
    await expect(r.retry(p.id, eid)).rejects.toBeInstanceOf(FindEntryStateError);
  });

  // ------------------------------------------------------------------------------------------------------------
  // Round 2 (R282 d–g)

  it("R282 e: every free-copy service asked failing is not 'no open copy': the entry waits and is tried again like an unreachable lookup, then failed with Try again", async () => {
    oaDown = true;
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
    files.set("https://arxiv.org/pdf/2101.00001", await good());
    const { p, r, eid } = await recordMade();
    await until(async () => !!(await entryOf(p, eid))?.nextTryAt, "the wait");
    expect((await entryOf(p, eid))!).toMatchObject({ state: "looking-for-copy", attempts: 1 });
    for (const [i, d] of FIND_RETRY_DELAYS_MS.entries()) {
      const before = copyRequests.length;
      await until(() => timers.pending.size > 0, "the retry's timer");
      timers.advance(d);
      await until(() => copyRequests.length > before, `try ${i + 2}`);
      await until(async () => (await entryOf(p, eid))!.attempts === i + 2, `attempt ${i + 2} written`);
    }
    await copyDone(p, eid);
    expect((await entryOf(p, eid))!).toMatchObject({ state: "failed", reason: { code: "unreachable" } });
    // The services are back: Try again looks for a copy again.
    oaDown = false;
    expect((await r.retry(p.id, eid)).state).toBe("looking-for-copy");
    await copyDone(p, eid);
    expect((await entryOf(p, eid))!).toMatchObject({ state: "needs-check", reason: { code: "file-looks-right" } });
  });

  it("R282 e: some services failing and no offer: no open copy saying so, and Try again is accepted", async () => {
    // Semantic Scholar has no answer in this world (the request fails); OpenAlex answers that it knows no copy.
    settings = { ...DEFAULT_SEARCH_SETTINGS, copies: DEFAULT_SEARCH_SETTINGS.copies!.map((c) => ({ ...c, on: c.id === "openalex" || c.id === "semanticscholar" })) };
    const { p, r, eid } = await recordMade();
    await copyDone(p, eid);
    expect((await entryOf(p, eid))!).toMatchObject({ state: "no-open-copy", reason: { code: "copy-some-unreachable" } });
    // Semantic Scholar answers now, with a copy.
    agent
      .get("https://api.semanticscholar.org")
      .intercept({ path: (q: string) => q.startsWith("/graph/v1/paper/DOI:"), method: "GET" })
      .reply(200, JSON.stringify({ openAccessPdf: { url: "https://arxiv.org/pdf/2101.00001" } }), { headers: { "content-type": "application/json" } });
    files.set("https://arxiv.org/pdf/2101.00001", await good());
    expect((await r.retry(p.id, eid)).state).toBe("looking-for-copy");
    await copyDone(p, eid);
    expect((await entryOf(p, eid))!).toMatchObject({ state: "needs-check", reason: { code: "file-looks-right" } });
  });

  it("R282 e: a plain no open copy (every service answered) is not retried", async () => {
    const { p, r, eid } = await recordMade();
    await copyDone(p, eid);
    expect((await entryOf(p, eid))!.state).toBe("no-open-copy");
    expect((await entryOf(p, eid))!.reason).toBeUndefined();
    await expect(r.retry(p.id, eid)).rejects.toBeInstanceOf(FindEntryStateError);
  });

  it("R282 f: Try again on an entry the rules stopped evaluates the rules again: still refused, it says so; allowed, it goes on", async () => {
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
    files.set("https://arxiv.org/pdf/2101.00001", await good());
    const { p, r, eid } = await recordMade({ gov: GOV("acquireMethods: [reference_lookup]") });
    await until(async () => (await entryOf(p, eid))?.reason?.code === "copy-not-allowed", "the refusal");
    // Still refused: said again, nothing asked.
    await r.retry(p.id, eid);
    await until(async () => (await entryOf(p, eid))?.reason?.code === "copy-not-allowed", "the refusal again");
    expect(copyRequests).toEqual([]);
    const { sha256 } = await repo.getGovernance(p.id);
    await repo.setGovernance(p.id, GOV("acquireMethods: [reference_lookup, free_copy]"), { baseSha256: sha256, reason: "free copies allowed" });
    expect((await r.retry(p.id, eid)).state).toBe("looking-for-copy");
    await copyDone(p, eid);
    expect((await entryOf(p, eid))!).toMatchObject({ state: "needs-check", reason: { code: "file-looks-right" } });
  });

  it("R282 f: the rules saved to allow free copies, resume goes on with the entry they had stopped (no restart)", async () => {
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
    files.set("https://arxiv.org/pdf/2101.00001", await good());
    const { p, r, eid } = await recordMade({ gov: GOV("acquireMethods: [reference_lookup]") });
    await until(async () => (await entryOf(p, eid))?.reason?.code === "copy-not-allowed", "the refusal");
    const { sha256 } = await repo.getGovernance(p.id);
    await repo.setGovernance(p.id, GOV("acquireMethods: [reference_lookup, free_copy]"), { baseSha256: sha256, reason: "free copies allowed" });
    r.resume(p.id);
    await copyDone(p, eid);
    expect((await entryOf(p, eid))!).toMatchObject({ state: "needs-check", reason: { code: "file-looks-right" } });
  });

  it("R282 g (M1): the source deleted while its file is held: the held file and its review entry go, and the entry says the record was removed, in the deletion's change; only its removal is offered", async () => {
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
    files.set("https://arxiv.org/pdf/2101.00001", await other(1));
    const { p, r, eid, sid } = await recordMade();
    await copyDone(p, eid);
    expect((await entryOf(p, eid))!.state).toBe("needs-check");
    await repo.deleteSource(p.id, sid);
    expect((await entryOf(p, eid))!).toMatchObject({ state: "no-open-copy", reason: { code: "record-removed" } });
    expect(await readdir(heldDirOf(p))).toEqual([]);
    expect(await pendingReviews(p)).toEqual([]);
    await expect(r.retry(p.id, eid)).rejects.toBeInstanceOf(FindEntryStateError);
    await r.remove(p.id, eid);
    expect(await entryOf(p, eid)).toBeUndefined();
  });

  it("R282 g (M1): the source deleted during a download: the download is aborted and dropped, the entry says the record was removed, nothing is left", async () => {
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
    holdFiles.add("https://arxiv.org/pdf/2101.00001");
    const { p, eid, sid } = await recordMade();
    await until(() => heldFiles.length === 1, "the download to start");
    await repo.deleteSource(p.id, sid);
    timers.advance(FIND_SOURCE_WATCH_MS);
    await until(() => heldFiles[0]!.aborted, "the download to be aborted");
    await copyDone(p, eid);
    expect((await entryOf(p, eid))!).toMatchObject({ state: "no-open-copy", reason: { code: "record-removed" } });
    expect((await entryOf(p, eid))!.offers).toBeUndefined();
    expect(await exists(folderOf(eid))).toBe(false);
    expect(await exists(heldDirOf(p))).toBe(false);
  });

  for (const file of ["matching", "mismatched"] as const) {
    it(`R282 g (M1): the source deleted before a ${file} file is held (the watch not yet run): nothing is held; the record was removed`, async () => {
      oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
      holdFiles.add("https://arxiv.org/pdf/2101.00001");
      const { p, eid, sid } = await recordMade();
      await until(() => heldFiles.length === 1, "the download to start");
      await repo.deleteSource(p.id, sid);
      heldFiles[0]!.respond(200, file === "matching" ? await good() : await other(1));
      await copyDone(p, eid);
      expect((await entryOf(p, eid))!).toMatchObject({ state: "no-open-copy", reason: { code: "record-removed" } });
      expect(await exists(heldDirOf(p))).toBe(false);
      expect(await pendingReviews(p)).toEqual([]);
    });
  }

  it("R282 g (M2): removing an entry aborts its download; nothing is left", async () => {
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
    holdFiles.add("https://arxiv.org/pdf/2101.00001");
    const { p, r, eid } = await recordMade();
    await until(() => heldFiles.length === 1, "the download to start");
    await r.remove(p.id, eid);
    await until(() => heldFiles[0]!.aborted, "the download to be aborted");
    await until(async () => !activeTemp.has(`find-${eid}`) && !(await exists(folderOf(eid))), "its folder to go");
    expect(await entryOf(p, eid)).toBeUndefined();
  });

  // R305 c: there is nothing to ask the researcher about a record that has its file: no waiting file; in the library.
  it("R282 g (M5), R305 c: a source that gained a readable file meanwhile gets no waiting file; the entry is in the library", async () => {
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
    holdFiles.add("https://arxiv.org/pdf/2101.00001");
    const { p, eid, sid } = await recordMade();
    await until(() => heldFiles.length === 1, "the download to start");
    // The researcher attaches a file by hand meanwhile.
    const mine = join(tmp, "mine.pdf");
    await writeFile(mine, await good());
    await addCapturedOriginal(repo, p.id, sid, { fromPath: mine, kind: "pdf", ext: "pdf", mime: "application/pdf", label: "mine" }, "manual_upload");
    heldFiles[0]!.respond(200, await good());
    await copyDone(p, eid);
    expect((await entryOf(p, eid))!.state).toBe("in-library");
    expect((await entryOf(p, eid))!.reason).toBeUndefined();
    const assets = (await repo.getSource(p.id, sid)).assets;
    expect(assets).toHaveLength(1);
    expect(assets[0]!.acquired).toBeUndefined();
    expect(await exists(heldDirOf(p))).toBe(false);
    expect(await pendingReviews(p)).toEqual([]);
    expect(await exists(folderOf(eid))).toBe(false);
  });

  const IDENT = (basis: boolean) => `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: ${basis}
processing:
  metadata_lookup: [crossref, openalex]
`;

  it("R282 g (M8): the rules' store part refusing the file at its hold is said as such (a missing legal basis), not as the free-copy rule", async () => {
    oaCopies.set(ZORBLATT.doi!, ["https://arxiv.org/pdf/2101.00001"]);
    holdFiles.add("https://arxiv.org/pdf/2101.00001");
    const { p, eid, sid } = await recordMade({ gov: IDENT(false) });
    expect((await repo.getSourceRecord(p.id, sid)).provenance.identifiable).toBe(true);
    await until(() => heldFiles.length === 1, "the download to start");
    const { sha256 } = await repo.getGovernance(p.id);
    await repo.setGovernance(p.id, IDENT(true), { baseSha256: sha256 });
    heldFiles[0]!.respond(200, await good());
    await until(async () => (await entryOf(p, eid))?.reason?.code === "copy-no-legal-basis", "the store refusal");
    expect((await entryOf(p, eid))!).toMatchObject({ state: "record-complete", reason: { code: "copy-no-legal-basis", by: "rules" } });
    expect((await repo.getSource(p.id, sid)).assets).toEqual([]);
    expect(await exists(heldDirOf(p))).toBe(false);
    await until(async () => !(await exists(folderOf(eid))), "the folder to go");
  });

  it("R282 g (M8): rules whose store part refuses: nothing is asked; the entry says why", async () => {
    settings = { ...DEFAULT_SEARCH_SETTINGS, copies: DEFAULT_SEARCH_SETTINGS.copies!.map((c) => ({ ...c, on: false })) };
    const { p, r, eid } = await recordMade({ gov: IDENT(false) });
    await until(() => changes.some((c) => c.entryId === eid && c.state === "record-complete"), "the record");
    const { sha256 } = await repo.getGovernance(p.id);
    await repo.setGovernance(p.id, IDENT(true), { baseSha256: sha256 });
    settings = COPY_ONLY_OPENALEX();
    r.resume(p.id);
    await until(async () => (await entryOf(p, eid))?.reason?.code === "copy-no-legal-basis", "the store refusal");
    expect(copyRequests).toEqual([]);
    expect(fileRequests).toEqual([]);
  });

  // ------------------------------------------------------------------------------------------------------------
  // R312 c (plan A9 "Still to join"): the copy part reads `copies` and `unpaywallEmail` from F12's settings file
  // (`search-sources.json`, through the library's own reader and writer), read when an entry's work starts.
  describe("R312 c: the copy part obeys the researcher's Search sources file", () => {
    const COPY_HOSTS = ["https://api.unpaywall.org", "https://export.arxiv.org", "https://www.ebi.ac.uk", "https://api.semanticscholar.org", "https://directory.doabooks.org", "https://archive.org"];
    const EMAIL = "copy-join@example.invalid";
    /** Every request to a free-copy service other than OpenAlex: its origin and path (OpenAlex's are `copyRequests`). */
    let copyHits: Array<{ origin: string; path: string }>;
    const dir = () => join(tmp, "config");
    const fromFile = async () => (await readSearchSettings(dir())).settings;
    /** The settings file as F12's writer writes it: the copy services named in `on` switched on, every other off. */
    const save = (on: string[], unpaywallEmail?: string) =>
      writeSearchSettings(dir(), { record: DEFAULT_SEARCH_SETTINGS.record.map((x) => ({ ...x })), copies: DEFAULT_SEARCH_SETTINGS.copies!.map((c) => ({ id: c.id, on: on.includes(c.id) })), ...(unpaywallEmail ? { unpaywallEmail } : {}) }, new Date(NOW));
    const hostsAsked = () => new Set([...copyHits.map((h) => h.origin), ...(copyRequests.length ? ["https://api.openalex.org"] : [])]);
    let works = 0;
    /**
     * A typed line made into a record (a line and a work of its own DOI each time, so that no answer of an earlier entry
     * is reused from the client's cache), its copy part run under the FILE.
     */
    const LINES = [LINE, LINE_2, "Quillfeather 1999 Zorblatt Grammar of Habitus"];
    async function recordUnderFile(r?: FindRunner): Promise<{ p: Project; r: FindRunner; eid: string }> {
      // A line of its own too: the search's answer for a line is cached by the client as well.
      const line = LINES[works]!;
      know(line, cr({ ...ZORBLATT, doi: `${ZORBLATT.doi}.${++works}` }));
      const p = await project();
      const run = r ?? runner();
      const { added } = await run.add(p.id, [line]);
      return { p, r: run, eid: added[0]!.id };
    }

    beforeEach(async () => {
      copyHits = [];
      works = 0;
      for (const origin of COPY_HOSTS)
        agent
          .get(origin)
          .intercept({ path: () => true, method: "GET" })
          .reply((o) => {
            copyHits.push({ origin, path: String(o.path) });
            return { statusCode: 404, data: "{}" };
          })
          .persist();
      // The runner's settings are the file's, read anew for each entry (as the service gives them).
      settingsFn = fromFile;
    });

    it("a copy service switched off in the file is not asked; one switched on is (requests counted per host)", async () => {
      await save(["europepmc"]);
      const { p, eid } = await recordUnderFile();
      await copyDone(p, eid);
      expect(copyRequests).toEqual([]);
      expect(copyHits.filter((h) => h.origin === "https://www.ebi.ac.uk").length).toBeGreaterThan(0);
      expect([...hostsAsked()]).toEqual(["https://www.ebi.ac.uk"]);
      // The other way round: OpenAlex on, Europe PMC off.
      copyHits = [];
      await save(["openalex"]);
      const second = await recordUnderFile();
      await copyDone(second.p, second.eid);
      expect(copyRequests.length).toBe(1);
      expect(copyHits).toEqual([]);
    });

    it("every copy service off in the file: the entry rests with its record complete, 'switched off' by the settings, and nothing is asked", async () => {
      await save([]);
      const { p, eid } = await recordUnderFile();
      await until(async () => (await entryOf(p, eid))?.reason?.code === "switched-off", "the settings' refusal");
      expect((await entryOf(p, eid))!).toMatchObject({ state: "record-complete", reason: { code: "switched-off", by: "settings" } });
      expect((await entryOf(p, eid))!.sourceId).toBeTruthy();
      await new Promise((res) => setTimeout(res, 50));
      expect(copyRequests).toEqual([]);
      expect(copyHits).toEqual([]);
      expect(fileRequests).toEqual([]);
    });

    it("Unpaywall is asked only when it is on AND its e-mail is saved; the e-mail goes to Unpaywall and to no other host", async () => {
      // On, with its e-mail.
      await save(["unpaywall", "openalex", "europepmc"], EMAIL);
      const a = await recordUnderFile();
      await copyDone(a.p, a.eid);
      const toUnpaywall = copyHits.filter((h) => h.origin === "https://api.unpaywall.org");
      expect(toUnpaywall.length).toBe(1);
      expect(decodeURIComponent(toUnpaywall[0]!.path)).toContain(EMAIL);
      for (const h of copyHits.filter((x) => x.origin !== "https://api.unpaywall.org")) expect(decodeURIComponent(h.path)).not.toContain(EMAIL);
      // Every other request of the client (searches, OpenAlex's, the other services', files): the e-mail in none. (The
      // client's own list `sentF8` holds every request path but the searches, Unpaywall's own included: left out here.)
      const unpaywallPaths = new Set(toUnpaywall.map((h) => h.path));
      for (const x of [...copyRequests, ...sentF8.filter((x) => !unpaywallPaths.has(x)), ...fileRequests, ...gated.sent.map((g) => g.text)]) expect(decodeURIComponent(x)).not.toContain(EMAIL);
      // Off, with its e-mail still saved: not asked.
      copyHits = [];
      await save(["openalex", "europepmc"], EMAIL);
      const b = await recordUnderFile();
      await copyDone(b.p, b.eid);
      expect(copyHits.filter((h) => h.origin === "https://api.unpaywall.org")).toEqual([]);
      // On, with no e-mail (a file written by hand: the service refuses such a save): not asked.
      copyHits = [];
      await save(["unpaywall", "openalex"]);
      expect((await fromFile()).copies!.find((c) => c.id === "unpaywall")!.on).toBe(true);
      const c = await recordUnderFile();
      await copyDone(c.p, c.eid);
      expect(copyHits.filter((h) => h.origin === "https://api.unpaywall.org")).toEqual([]);
    });

    it("a save of the file takes effect for the next entry, with the same runner (no restart)", async () => {
      await save([]);
      const first = await recordUnderFile();
      await until(async () => (await entryOf(first.p, first.eid))?.reason?.code === "switched-off", "the settings' refusal");
      expect(copyRequests).toEqual([]);
      await save(["openalex"]);
      const second = await recordUnderFile(first.r);
      await copyDone(second.p, second.eid);
      expect(copyRequests.length).toBe(1);
      expect(copyHits).toEqual([]);
      // The first entry, which rested under the earlier settings, is not touched by the save itself.
      expect((await entryOf(first.p, first.eid))!).toMatchObject({ state: "record-complete", reason: { code: "switched-off", by: "settings" } });
    });

    it("no file: F12's defaults for copies — every free-copy service but Unpaywall is asked", async () => {
      expect(await readdir(dir()).catch(() => [] as string[])).not.toContain(SEARCH_SOURCES_FILE);
      expect((await fromFile()).copies).toEqual(DEFAULT_SEARCH_SETTINGS.copies!.map((c) => ({ ...c })));
      const { p, eid } = await recordUnderFile();
      await copyDone(p, eid);
      expect(copyRequests.length).toBe(1);
      expect(copyHits.filter((h) => h.origin === "https://api.unpaywall.org")).toEqual([]);
      // Every service the defaults switch on, and only those, could be asked; the DOI-based ones were.
      for (const h of copyHits) expect(COPY_HOSTS.filter((o) => o !== "https://api.unpaywall.org")).toContain(h.origin);
      for (const o of ["https://www.ebi.ac.uk", "https://api.semanticscholar.org"]) expect(copyHits.some((h) => h.origin === o), o).toBe(true);
    });

    // ----------------------------------------------------------------------------------------------------------
    // R326 (Task F11b): a save of Search sources wakes the entries that rest "switched off" by the settings.
    describe("R326: a save of Search sources wakes the entries it had stopped (wakeSettings)", () => {
      const queueOf = (p: Project) => readFile(join(lib.root, p.folder, "find", "queue.jsonl"));
      const saveRecord = (on: boolean) =>
        writeSearchSettings(dir(), { record: DEFAULT_SEARCH_SETTINGS.record.map((x) => ({ ...x, on })), copies: DEFAULT_SEARCH_SETTINGS.copies!.map((c) => ({ id: c.id, on: c.id === "openalex" })) }, new Date(NOW));
      /** An entry of the record part resting "switched off" (every record service off in the file). */
      async function recordStopped(): Promise<{ p: Project; r: FindRunner; eid: string }> {
        await saveRecord(false);
        know(LINE, cr(ZORBLATT));
        const p = await project();
        const r = runner();
        const eid = (await r.add(p.id, [LINE])).added[0]!.id;
        await until(async () => (await entryOf(p, eid))?.reason?.code === "switched-off", "the settings' refusal");
        expect((await entryOf(p, eid))!).toMatchObject({ state: "failed", reason: { code: "switched-off", by: "settings" } });
        expect((await entryOf(p, eid))!.sourceId).toBeUndefined();
        return { p, r, eid };
      }
      const quiet = () => new Promise((res) => setTimeout(res, 100));

      it("the copy part: a service switched on is asked at once, the entry looks for a copy, and finds what the transport offers", async () => {
        await save([]);
        const { p, r, eid } = await recordUnderFile();
        await until(async () => (await entryOf(p, eid))?.reason?.code === "switched-off", "the settings' refusal");
        expect(copyRequests).toEqual([]);
        await save(["openalex"]);
        await r.wakeSettings(p.id);
        await copyDone(p, eid);
        expect(copyRequests.length).toBe(1);
        expect((await entryOf(p, eid))!.reason?.code).not.toBe("switched-off");
        expect(changes.filter((c) => c.entryId === eid).map((c) => c.state)).toContain("looking-for-copy");
      });

      it("the copy part: settings that still stop it leave the entry as it is — no service asked, no new line in the queue", async () => {
        await save([]);
        const { p, r, eid } = await recordUnderFile();
        await until(async () => (await entryOf(p, eid))?.reason?.code === "switched-off", "the settings' refusal");
        const before = await queueOf(p);
        // The queue line can be visible before its event. The record and the stopped copy each report "record-complete".
        await until(() => changes.filter((c) => c.entryId === eid && c.state === "record-complete").length === 2, "the copy refusal's event");
        const events = changes.length;
        await save([]);
        await r.wakeSettings(p.id);
        await quiet();
        expect(await queueOf(p)).toEqual(before);
        expect(changes.length).toBe(events);
        expect(copyRequests).toEqual([]);
        expect(copyHits).toEqual([]);
        expect(fileRequests).toEqual([]);
      });

      it("a held-full entry and an entry the rules stopped are not touched (no request, no new line)", async () => {
        const { p, r, eid } = await atTheLimit();
        const q = await project({ gov: GOV("acquireMethods: [reference_lookup]") });
        know(LINE_2, cr({ ...ZORBLATT, doi: `${ZORBLATT.doi}.9` }));
        const ruled = (await r.add(q.id, [LINE_2])).added[0]!.id;
        await until(async () => (await entryOf(q, ruled))?.reason?.code === "copy-not-allowed", "the rules' refusal");
        const [pb, qb] = [await queueOf(p), await queueOf(q)];
        await save(["openalex", "europepmc"]);
        await r.wakeSettings(p.id);
        await r.wakeSettings(q.id);
        await quiet();
        expect((await entryOf(p, eid))!).toMatchObject({ state: "record-complete", reason: { code: "held-full" } });
        expect((await entryOf(q, ruled))!).toMatchObject({ state: "record-complete", reason: { code: "copy-not-allowed", by: "rules" } });
        expect(await queueOf(p)).toEqual(pb);
        expect(await queueOf(q)).toEqual(qb);
        expect(copyRequests).toEqual([]);
        expect(copyHits).toEqual([]);
      });

      it("an entry at work (a download in flight) is neither aborted nor asked again", async () => {
        oaCopies.set(`${ZORBLATT.doi!}.1`, ["https://arxiv.org/pdf/2101.00001"]);
        holdFiles.add("https://arxiv.org/pdf/2101.00001");
        await save(["openalex"]);
        const { p, r, eid } = await recordUnderFile();
        await until(() => heldFiles.length === 1, "the download to start");
        const asked = copyRequests.length;
        await r.wakeSettings(p.id);
        await quiet();
        expect(heldFiles[0]!.aborted).toBe(false);
        expect(heldFiles.length).toBe(1);
        expect(copyRequests.length).toBe(asked);
        expect((await entryOf(p, eid))!.state).toBe("fetching");
      });

      it("a locked project: nothing is done", async () => {
        await save([]);
        const p = await project({ encrypted: true });
        know(LINE, cr({ ...ZORBLATT, doi: `${ZORBLATT.doi}.7` }));
        const r = runner();
        const eid = (await r.add(p.id, [LINE])).added[0]!.id;
        await until(async () => (await entryOf(p, eid))?.reason?.code === "switched-off", "the settings' refusal");
        r.stop(p.id);
        repo.lockProject(p.id);
        await save(["openalex"]);
        await r.wakeSettings(p.id);
        await quiet();
        expect(copyRequests).toEqual([]);
        await repo.unlockProject(p.id, "pw");
        expect((await entryOf(p, eid))!).toMatchObject({ state: "record-complete", reason: { code: "switched-off" } });
        expect(copyRequests).toEqual([]);
      });

      it("the record part: a service switched on puts the entry back to work; it is asked and goes on", async () => {
        const { p, r, eid } = await recordStopped();
        expect(gated.sent).toEqual([]);
        await saveRecord(true);
        await r.wakeSettings(p.id);
        await until(async () => (await entryOf(p, eid))?.reason?.code !== "switched-off", "the entry to go on");
        // Its record made, the copy part goes on (OpenAlex on in the file, which offers nothing here) and rests.
        await until(async () => (await entryOf(p, eid))?.state === "no-open-copy", "the copy part to rest");
        expect(gated.sent.length).toBeGreaterThan(0);
        const e = (await entryOf(p, eid))!;
        expect(e.sourceId).toBeTruthy();
        expect(e.reason).toBeUndefined();
      });

      it("the record part: settings that still stop it leave the entry as it is — no service asked, no new line", async () => {
        const { p, r, eid } = await recordStopped();
        const before = await queueOf(p);
        await until(() => changes.some((c) => c.entryId === eid && c.state === "failed"), "the record refusal's event");
        const events = changes.length;
        await saveRecord(false);
        await r.wakeSettings(p.id);
        await quiet();
        expect(await queueOf(p)).toEqual(before);
        expect(changes.length).toBe(events);
        expect(gated.sent).toEqual([]);
        expect((await entryOf(p, eid))!).toMatchObject({ state: "failed", reason: { code: "switched-off", by: "settings" } });
      });

      it("Try again: accepted on a copy entry resting switched off — it looks for a copy, never for its record again", async () => {
        await save([]);
        const { p, r, eid } = await recordUnderFile();
        await until(async () => (await entryOf(p, eid))?.reason?.code === "switched-off", "the settings' refusal");
        await quiet();
        const seen = changes.length;
        // The settings still stop it: it goes back to resting, asking nothing.
        const again = await r.retry(p.id, eid);
        expect(again.state).toBe("looking-for-copy");
        await until(async () => (await entryOf(p, eid))?.state !== "looking-for-copy", "the copy part to rest");
        expect((await entryOf(p, eid))!).toMatchObject({ state: "record-complete", reason: { code: "switched-off", by: "settings" } });
        expect(copyRequests).toEqual([]);
        // Switched on: it goes on.
        await save(["openalex"]);
        await r.retry(p.id, eid);
        await copyDone(p, eid);
        expect(copyRequests.length).toBe(1);
        expect(changes.slice(seen).filter((c) => c.entryId === eid).map((c) => c.state)).not.toContain("looking-up");
      });

      it("Try again: accepted on a record entry resting switched off — it looks up its record again", async () => {
        const { p, r, eid } = await recordStopped();
        await saveRecord(true);
        const again = await r.retry(p.id, eid);
        expect(again.state).toBe("looking-up");
        // "record-complete" is only passed through: OpenAlex is on in the file, so the copy part goes on (it offers
        // nothing here) and the entry rests at "no-open-copy" (CI-278). The wait is for that rest, not the passing state.
        await until(async () => (await entryOf(p, eid))?.state === "no-open-copy", "the copy part to rest");
        expect(gated.sent.length).toBeGreaterThan(0);
        const e = (await entryOf(p, eid))!;
        expect(e.sourceId).toBeTruthy();
        expect(e.reason).toBeUndefined();
        expect(changes.filter((c) => c.entryId === eid).map((c) => c.state)).toContain("record-complete");
      });
    });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// R312 c with R297 c (plan A9 "Still to join"): a key added wakes the entries waiting for OpenAlex's allowance.
describe("R297 c: a key added wakes the entries waiting for OpenAlex's daily allowance (wakeAllowance)", () => {
  const KEY = "oakey-JOIN-RECOGNISABLE-41c7";
  let key: string | undefined;
  /** The Authorization header of every request to api.openalex.org, in order ("" for none). */
  let oaAuth: string[];
  /** A client like the world's, that sends `key` (when set) to OpenAlex, and records what OpenAlex was sent. */
  const keyedHttp = () => {
    const recorder: Dispatcher.DispatcherComposeInterceptor = (dispatch) => (opts, handler) => {
      if (String(opts.origin).includes("api.openalex.org")) {
        const h = opts.headers as Record<string, string> | string[] | undefined;
        const pairs: Array<[string, string]> = Array.isArray(h) ? h.flatMap((x, i) => (i % 2 ? [] : [[String(x), String(h[i + 1])] as [string, string]])) : Object.entries(h ?? {});
        oaAuth.push(pairs.find(([k]) => k.toLowerCase() === "authorization")?.[1] ?? "");
      }
      return dispatch(opts, handler);
    };
    return lookupClient({ libraryRoot: lib.root, dispatcher: gated.compose(recorder), clock: () => timers.now, sleep: async () => {}, env: {}, maxRetries: 0, keyFor: () => key });
  };
  beforeEach(() => {
    key = undefined;
    oaAuth = [];
  });

  it("FR-968: the clean-up waits for the cache writes of such a client too", () => cleanUpWaitsFor(keyedHttp()));

  /** An entry of `line` waiting for OpenAlex's allowance (Crossref finds nothing, OpenAlex's allowance is spent). */
  async function waitingForAllowance(r: FindRunner, p: Project, line: string): Promise<string> {
    know(line, cr(), "budget");
    const { added } = await r.add(p.id, [line]);
    const id = added[0]!.id;
    await until(async () => (await entryOf(p, id))?.reason?.code === "budget" && !!(await entryOf(p, id))?.nextTryAt, "the wait for the allowance");
    return id;
  }

  it("the entry waiting for the allowance goes on at once (asked with the key), without the clock moving; its timer is let go", async () => {
    const p = await project();
    const r = runner({ http: keyedHttp() });
    const id = await waitingForAllowance(r, p, LINE);
    expect((await entryOf(p, id))!).toMatchObject({ state: "looking-up", nextTryAt: "2026-11-14T00:27:00.000Z" });
    expect(oaAuth).toEqual([""]);
    // The key is saved; OpenAlex, asked with it, has an allowance.
    key = KEY;
    know(LINE, cr(), OA_EMPTY);
    const at = timers.now;
    await r.wakeAllowance(p.id);
    await settled(p, id);
    expect(timers.now).toBe(at);
    expect((await entryOf(p, id))!).toMatchObject({ state: "not-found" });
    expect((await entryOf(p, id))!.reason).toBeUndefined();
    expect(oaAuth).toEqual(["", `Bearer ${KEY}`, `Bearer ${KEY}`]); // the line, then the words that can be its title (FR-1040)
    expect(timers.pending.size).toBe(0);
  });

  it("an entry waiting for another reason is not touched, and a search in flight is neither aborted nor asked again", async () => {
    const p = await project();
    const r = runner({ http: keyedHttp() });
    // An entry waits for an ordinary retry (OpenAlex failed; Crossref found nothing) — before the allowance is spent.
    know(LINE_2, cr(), "fail");
    const other = (await r.add(p.id, [LINE_2])).added[0]!.id;
    await until(async () => (await entryOf(p, other))?.attempts === 1 && !!(await entryOf(p, other))?.nextTryAt, "the other's retry");
    const otherBefore = (await entryOf(p, other))!;
    const waiting = await waitingForAllowance(r, p, LINE);
    // A third entry's search is in flight (held) when the key comes.
    const third = "Quillfeather 1999 Zorblatt Grammar of Habitus";
    know(third, cr(ZORBLATT));
    const release = gated.hold(parseReference(third)!.text);
    const inFlight = (await r.add(p.id, [third])).added[0]!.id;
    // (OpenAlex is paused for the client's key in use, none: only Crossref is asked for it, and held.)
    const thirdAsked = () => gated.sent.filter((s) => s.text === parseReference(third)!.text).length;
    await until(() => thirdAsked() === 1, "the third's search");
    key = KEY;
    know(LINE, cr(), OA_EMPTY);
    await r.wakeAllowance(p.id);
    await settled(p, waiting);
    release();
    await settled(p, inFlight);
    expect(thirdAsked()).toBe(1);
    // Its one search answered as it was (Crossref alone: offered to choose), not started again by the wake.
    expect((await entryOf(p, inFlight))!.state).toBe("choose");
    expect(await entryOf(p, other)).toEqual(otherBefore);
    expect(gated.sent.filter((s) => s.text === parseReference(LINE_2)!.text).length).toBe(2);
  });

  it("nothing to wake: no write, no request (a stopped project, or none waiting)", async () => {
    const p = await project();
    const r = runner({ http: keyedHttp() });
    know(LINE, cr(), OA_EMPTY);
    const id = (await r.add(p.id, [LINE])).added[0]!.id;
    await settled(p, id);
    const before = await entryOf(p, id);
    const sent = gated.sent.length;
    await r.wakeAllowance(p.id);
    await new Promise((res) => setTimeout(res, 30));
    expect(await entryOf(p, id)).toEqual(before);
    expect(gated.sent.length).toBe(sent);
    // A stopped project: nothing at all.
    const q = await project();
    const w = await waitingForAllowance(r, q, LINE_2);
    const stopped = await entryOf(q, w);
    r.stop(q.id);
    await r.wakeAllowance(q.id);
    expect(await entryOf(q, w)).toEqual(stopped);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Task F15 (R324 a, b, c): "Get through my library" — who may start, the start, the five ways back, one ticket for the
// whole service, the pause after a hand-over (through F17's seam). Nothing here reaches any network: the runner never
// fetches from the library (the address and the ticket are only returned).

describe("F15: a fetch through the researcher's library", () => {
  const EZ: LibraryAccess = { kind: "ezproxy-login", base: "https://ezproxy.lib-f15.example.edu/login?url=" };
  const OU: LibraryAccess = { kind: "openurl", base: "https://resolver.lib-f15.example.edu/openurl" };
  const DOI = "10.5555/ao.f15.recognisable";
  type Rest = { state: FindState; reason?: FindEntry["reason"] };
  /** The resting states of the copy part a start is allowed from (R324 a). */
  const RESTING: Rest[] = [
    { state: "no-open-copy" },
    { state: "no-open-copy", reason: { code: "copy-some-unreachable" } },
    { state: "no-open-copy", reason: { code: "not-this-file" } },
    { state: "record-complete", reason: { code: "copy-not-allowed", by: "rules" } },
    { state: "record-complete", reason: { code: "switched-off", by: "settings" } },
  ];
  /** Rules under which a resting entry stays as it is at a resume (free copies not allowed: nothing is asked). */
  const NO_FREE = GOV("acquireMethods: [reference_lookup, library_access]");
  /**
   * Rules under which `rest` stays as it is when the copy part looks at the entry again (a way back wakes it: R324 b):
   * "switched off" by the settings only where the rules allow free copies (the rules are asked first, so under NO_FREE
   * the copy part says "copy-not-allowed" anew); every copy service is off in these tests' settings.
   */
  const stableFor = (rest: Rest) => (rest.reason?.code === "switched-off" ? GOV("acquireMethods: [reference_lookup, library_access, free_copy]") : NO_FREE);
  const draft = (o: { doi?: string | null; isbn?: string[]; type?: SourceDraft["type"] }): SourceDraft => ({
    ...draftOf(ZORBLATT),
    ...(o.type ? { type: o.type } : {}),
    identifiers: { ...(o.doi === null ? {} : { doi: o.doi ?? DOI }), ...(o.isbn ? { isbn: o.isbn } : {}) },
  });
  async function record(p: Project, o: { doi?: string | null; isbn?: string[]; identifiable?: boolean; type?: SourceDraft["type"] } = {}): Promise<string> {
    const sf = await repo.createSource(p.id, draft(o), [], {
      provenance: { captureMethod: "reference_lookup", capturedAt: new Date(NOW).toISOString(), tool: { name: FIND_TOOL, version: "0" }, fileHashes: {}, legal: { status: "unknown" }, identifiable: o.identifiable === true },
    });
    return sf.source.id;
  }
  async function resting(p: Project, rest: Rest, sid?: string): Promise<FindEntry> {
    const at = new Date(NOW).toISOString();
    const e: FindEntry = { id: newId(), projectId: p.id, typed: "Zorblatt Grammar F15", state: rest.state, ...(rest.reason ? { reason: rest.reason } : {}), createdAt: at, updatedAt: at, attempts: 0, sourceId: sid ?? (await record(p)) };
    await appendFindEntries(coreOf(), p.id, [e], "add");
    return e;
  }
  const refusal = async (p: Promise<unknown>): Promise<FindLibraryRefusedError> => {
    const err = await p.then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(FindLibraryRefusedError);
    return err as FindLibraryRefusedError;
  };
  async function fillHeld(p: Project, n: number): Promise<void> {
    const sid = await record(p, { doi: "10.5555/ao.f15.other" });
    const scratch = join(tmp, "f15-held.pdf");
    await writeFile(scratch, await buildPdf({ title: "Another Paper", lines: ["Another Paper"] }));
    const at = new Date(NOW).toISOString();
    const waiting: FindEntry[] = Array.from({ length: n }, () => ({ id: newId(), projectId: p.id, typed: "x y", state: "fetching", createdAt: at, updatedAt: at, attempts: 0, sourceId: sid }));
    await appendFindEntries(coreOf(), p.id, waiting, "add");
    for (const w of waiting) {
      await holdMismatchedFile(coreOf(), p.id, {
        entry: { ...w, state: "needs-check", reason: { code: "file-title-absent" } },
        sourceId: sid,
        fromPath: scratch,
        facts: { why: "title-absent", kind: "pdf", bytes: 1, acquired: { method: "free_copy", via: "service", address: "https://arxiv.org/pdf/1", at, tool: { name: FIND_TOOL, version: "0" }, access: "public" } },
      });
    }
  }
  const sameRest = (e: FindEntry | undefined, rest: Rest) => {
    expect(e!.state).toBe(rest.state);
    expect(e!.reason).toEqual(rest.reason);
    expect(e!.returnTo).toBeUndefined();
  };

  it("R324 a: the table — every resting state and reason of the copy part: whether a start is offered, and whether links are given", async () => {
    const p = await project();
    const rows: Array<{ rest: Rest; start: boolean; links: boolean }> = [
      ...RESTING.map((rest) => ({ rest, start: true, links: true })),
      { rest: { state: "no-open-copy", reason: { code: "library-unfinished" } }, start: true, links: true },
      { rest: { state: "no-open-copy", reason: { code: "record-removed" } }, start: false, links: false },
      { rest: { state: "record-complete" }, start: false, links: false },
      { rest: { state: "record-complete", reason: { code: "held-full" } }, start: false, links: false },
      { rest: { state: "record-complete", reason: { code: "copy-store-not-allowed", by: "rules" } }, start: false, links: false },
      { rest: { state: "record-complete", reason: { code: "copy-no-legal-basis", by: "rules" } }, start: false, links: false },
      { rest: { state: "failed", reason: { code: "unreachable" } }, start: false, links: false },
      { rest: { state: "failed", reason: { code: "held-full" } }, start: false, links: false },
      { rest: { state: "looking-for-copy" }, start: false, links: false },
      { rest: { state: "fetching" }, start: false, links: false },
      { rest: { state: "in-library" }, start: false, links: false },
      { rest: { state: "needs-check", reason: { code: "file-looks-right" } }, start: false, links: false },
      { rest: { state: "needs-check", reason: { code: "file-other-doi" } }, start: false, links: false },
      { rest: { state: "waiting-sign-in" }, start: false, links: false },
    ];
    const made = [];
    for (const row of rows) made.push({ ...row, e: await resting(p, row.rest) });
    const r = runner();
    const view = await libraryChancesOf(repo, p.id, (await queue(p)).values(), { access: EZ, atWork: (id) => r.atWork(p.id, id) });
    for (const m of made) {
      const v = view.get(m.e.id);
      expect(!!v, `links for ${JSON.stringify(m.rest)}`).toBe(m.links);
      expect(v?.chance === "yes", `start for ${JSON.stringify(m.rest)}`).toBe(m.start);
    }
    // No library set: the same entries say why (the researcher's to mend), no other.
    const unset = await libraryChancesOf(repo, p.id, (await queue(p)).values(), { access: null });
    for (const m of made) expect(unset.get(m.e.id)?.chance, JSON.stringify(m.rest)).toBe(m.start ? "no-library" : undefined);
  });

  it("R324 a: not offered for an entry whose record has a file, has a file waiting for the check, is at work, has no DOI or ISBN, or whose rules forbid it", async () => {
    const p = await project();
    const r = runner();
    const view = async (access: LibraryAccess | null = EZ, q: Project = p) => libraryChancesOf(repo, q.id, (await queue(q)).values(), { access, atWork: (id) => r.atWork(q.id, id) });
    // A file already in the record. R544 a: one whose record had its file at the queue's opening is moved to "in your
    // library" by the opening's pass (R503 g); one whose file comes AFTER the pass has ended stays resting, and is the
    // entry this test asks about. Each is read at a moment the pass cannot change.
    const mine = join(tmp, "f15-mine.pdf");
    await writeFile(mine, await buildPdf({ title: "Mine", lines: ["Mine"] }));
    const attach = (e: FindEntry) => addCapturedOriginal(repo, p.id, e.sourceId!, { fromPath: mine, kind: "pdf", ext: "pdf", mime: "application/pdf", label: "mine" }, "manual_upload");
    const atOpening = await resting(p, RESTING[0]!);
    await attach(atOpening);
    const withFile = await resting(p, RESTING[0]!);
    // A file waiting for the check: another entry of the same record holds one.
    const sid = await record(p);
    const waitingFor = await resting(p, RESTING[1]!, sid);
    await resting(p, { state: "needs-check", reason: { code: "file-title-absent" } }, sid);
    // At work: the runner has it queued (a resume puts a record-complete entry in the copy part's line).
    const atWork = await resting(p, RESTING[3]!);
    // Without a DOI or ISBN.
    const bare = await resting(p, RESTING[0]!, await record(p, { doi: null }));
    // An ISBN alone: an address through a resolver, none through EZproxy.
    const isbnOnly = await resting(p, RESTING[0]!, await record(p, { doi: null, isbn: ["9780674212770"], type: "book" }));
    const plain = await resting(p, RESTING[0]!);
    settingsFn = () => new Promise(() => {}); // the copy part waits on the settings: the entry stays at work
    await r.resume(p.id); // settled when the opening's pass has ended (R538)
    await until(() => r.atWork(p.id, atWork.id), "the entry to be at work");
    expect((await entryOf(p, atOpening.id))!.state).toBe("in-library");
    await attach(withFile);
    expect((await entryOf(p, withFile.id))!.state).toBe(withFile.state);
    const v = await view();
    // In your library: no start, and no links (R324 a's table: "in-library" is not a resting state of the library start).
    expect(v.get(atOpening.id)).toBeUndefined();
    expect(v.get(withFile.id)!.chance).toBeUndefined();
    expect(v.get(waitingFor.id)!.chance).toBeUndefined();
    expect(v.get(atWork.id)!.chance).toBeUndefined();
    expect(v.get(bare.id)!.chance).toBeUndefined();
    expect(v.get(isbnOnly.id)!.chance).toBeUndefined();
    expect((await view(OU)).get(isbnOnly.id)!.chance).toBe("yes");
    expect(v.get(plain.id)!.chance).toBe("yes");
    // Links are given all the same (R324 d: "where to get it" does not depend on a start).
    for (const e of [withFile, waitingFor, atWork, bare, isbnOnly]) expect(v.get(e.id)!.work.title).toBe(ZORBLATT.title);
    // The rules forbid library_access.
    const q = await project({ gov: GOV("acquireMethods: [reference_lookup, free_copy]") });
    const forbidden = await resting(q, RESTING[0]!);
    expect((await view(EZ, q)).get(forbidden.id)!.chance).toBeUndefined();
    await expect(r.libraryStart(q.id, forbidden.id, EZ)).rejects.toMatchObject({ code: "not-offered" });
  });

  it("R328 g: with no library set, \"no-library\" is said only for an entry with a DOI; an ISBN alone carries no such promise", async () => {
    const p = await project();
    runner();
    const withDoi = await resting(p, RESTING[0]!);
    const isbnOnly = await resting(p, RESTING[0]!, await record(p, { doi: null, isbn: ["9780674212770"], type: "book" }));
    const both = await resting(p, RESTING[0]!, await record(p, { isbn: ["9780674212770"], type: "book" }));
    const unset = await libraryChancesOf(repo, p.id, (await queue(p)).values(), { access: null });
    expect(unset.get(withDoi.id)!.chance).toBe("no-library");
    expect(unset.get(both.id)!.chance).toBe("no-library");
    expect(unset.get(isbnOnly.id)!.chance).toBeUndefined();
    // Its links are given all the same.
    expect(unset.get(isbnOnly.id)!.work.identifiers.isbn).toEqual(["9780674212770"]);
    // Once a resolver is set, the ISBN alone may start (as before); through EZproxy it may not.
    expect((await libraryChancesOf(repo, p.id, (await queue(p)).values(), { access: OU })).get(isbnOnly.id)!.chance).toBe("yes");
    expect((await libraryChancesOf(repo, p.id, (await queue(p)).values(), { access: EZ })).get(isbnOnly.id)!.chance).toBeUndefined();
  });

  it("R324 a: not offered when the rules would not let the file be kept (a missing legal basis)", async () => {
    const ident = (basis: boolean) => `identifiability:\n  containsIdentifiable: true\n  pseudonymizeFileNames: false\nencryption:\n  atRest: optional\nconsent:\n  requireLegalBasis: ${basis}\nprocessing:\n  metadata_lookup: [crossref, openalex]\n`;
    const p = await project({ gov: ident(false) });
    const e = await resting(p, RESTING[0]!, await record(p, { identifiable: true }));
    const r = runner();
    expect((await libraryChancesOf(repo, p.id, (await queue(p)).values(), { access: EZ })).get(e.id)!.chance).toBe("yes");
    const { sha256 } = await repo.getGovernance(p.id);
    await repo.setGovernance(p.id, ident(true), { baseSha256: sha256 });
    expect((await libraryChancesOf(repo, p.id, (await queue(p)).values(), { access: EZ })).get(e.id)!.chance).toBeUndefined();
    expect((await refusal(r.libraryStart(p.id, e.id, EZ))).code).toBe("not-offered");
    expect((await entryOf(p, e.id))!.state).toBe("no-open-copy");
  });

  it("the start: the entry waits in the sign-in window, keeps what it returns to, and the address and a ticket are returned (only)", async () => {
    const p = await project();
    const e = await resting(p, RESTING[3]!);
    const r = runner();
    const n = changes.length;
    const got = await r.libraryStart(p.id, e.id, EZ);
    expect(got.url).toBe(`${EZ.base}https://doi.org/${DOI}`);
    expect(got.ticket).toMatch(/^[0-9a-f]{32}$/u);
    const w = (await entryOf(p, e.id))!;
    expect(w.state).toBe("waiting-sign-in");
    expect(w.reason).toBeUndefined();
    expect(w.returnTo).toEqual({ state: "record-complete", reason: { code: "copy-not-allowed", by: "rules" } });
    expect(got.entry).toEqual(w);
    // The event: three fields, nothing of the address or the ticket.
    expect(changes.slice(n)).toEqual([{ projectId: p.id, entryId: e.id, state: "waiting-sign-in" }]);
    // The audit: a library fetch started for an entry of the project, with the method; nothing of the address.
    const audit = await auditText(p);
    expect(audit).toContain('"op":"project.find.library-start"');
    expect(audit).toContain('"method":"library_access"');
    expect(audit).toContain(e.id);
    for (const secret of [got.ticket, "ezproxy", "lib-f15", DOI, "doi.org"]) expect(audit).not.toContain(secret);
    // The queue file holds what it returns to, and nothing of the address or the ticket.
    const qfile = await readFile(join(lib.root, p.folder, "find", "queue.jsonl"), "utf8");
    for (const secret of [got.ticket, "ezproxy", "lib-f15"]) expect(qfile).not.toContain(secret);
    // The runner's notes hold nothing of it either.
    for (const secret of [got.ticket, "lib-f15", DOI]) expect(notes.join("\n")).not.toContain(secret);
    // A start is never made by the runner itself: a resume, a retry or a wake leaves it as it is.
    await expect(r.retry(p.id, e.id)).rejects.toBeInstanceOf(FindEntryStateError);
  });

  it("R324 b: the five ways back — cancel, the ticket running out, start-up, a lock, a close — from each resting state: exactly what it was, and the ticket gone", async () => {
    for (const rest of RESTING) {
      // 1. Cancel.
      {
        const p = await project({ gov: stableFor(rest) });
        const e = await resting(p, rest);
        const r = runner();
        const { ticket } = await r.libraryStart(p.id, e.id, EZ);
        const back = await r.libraryCancel(p.id, e.id);
        sameRest(back, rest);
        sameRest(await entryOf(p, e.id), rest);
        expect(r.libraryHandedOver(ticket, "window")).toBeNull();
        await r.stopAll();
      }
      // 2. The ticket runs out (30 minutes).
      {
        const p = await project({ gov: stableFor(rest) });
        const e = await resting(p, rest);
        const r = runner();
        const { ticket } = await r.libraryStart(p.id, e.id, EZ);
        timers.advance(LIBRARY_TICKET_MS - 1);
        expect((await entryOf(p, e.id))!.state).toBe("waiting-sign-in");
        timers.advance(1);
        await until(async () => (await entryOf(p, e.id))!.state !== "waiting-sign-in", "the entry to come back");
        sameRest(await entryOf(p, e.id), rest);
        expect(r.libraryHandedOver(ticket, "window")).toBeNull();
        await r.stopAll();
      }
      // 3. Start-up: a new runner (the ticket was in memory only) returns it at resume.
      {
        const p = await project({ gov: stableFor(rest) });
        const e = await resting(p, rest);
        const r = runner();
        const { ticket } = await r.libraryStart(p.id, e.id, EZ);
        // The process "died": nothing more of this runner (its ticket went with it).
        const r2 = runner();
        expect(r2.libraryHandedOver(ticket, "window")).toBeNull();
        r2.resume(p.id);
        await until(async () => (await entryOf(p, e.id))!.state !== "waiting-sign-in", "the entry to come back");
        sameRest(await entryOf(p, e.id), rest);
        await r.stopAll();
        await r2.stopAll();
      }
      // 4. The project locked (its key gone: nothing can be written), then unlocked.
      {
        const p = await project({ gov: stableFor(rest), encrypted: true });
        const e = await resting(p, rest);
        const r = runner();
        const { ticket } = await r.libraryStart(p.id, e.id, EZ);
        r.stop(p.id);
        repo.lockProject(p.id);
        expect(r.libraryHandedOver(ticket, "window")).toBeNull();
        await repo.unlockProject(p.id, "pw");
        r.resume(p.id);
        await until(async () => (await entryOf(p, e.id))!.state !== "waiting-sign-in", "the entry to come back");
        sameRest(await entryOf(p, e.id), rest);
        await r.stopAll();
      }
      // 5. The library closed (stopAll): the ticket ends at once; the entry comes back at the next open.
      {
        const p = await project({ gov: stableFor(rest) });
        const e = await resting(p, rest);
        const r = runner();
        const { ticket } = await r.libraryStart(p.id, e.id, EZ);
        await r.stopAll();
        expect(r.libraryHandedOver(ticket, "window")).toBeNull();
        const r2 = runner();
        r2.resume(p.id);
        await until(async () => (await entryOf(p, e.id))!.state !== "waiting-sign-in", "the entry to come back");
        sameRest(await entryOf(p, e.id), rest);
        await r2.stopAll();
      }
    }
  });

  it("R324 b: an entry found waiting at start-up with nothing kept to return to (an older build's line, or damaged) is no-open-copy, saying so honestly", async () => {
    const p = await project({ gov: NO_FREE });
    const e = await resting(p, { state: "waiting-sign-in" });
    expect((await entryOf(p, e.id))!.returnTo).toBeUndefined();
    const r = runner();
    r.resume(p.id);
    await until(async () => (await entryOf(p, e.id))!.state !== "waiting-sign-in", "the entry to come back");
    expect(await entryOf(p, e.id)).toMatchObject({ state: "no-open-copy", reason: { code: "library-unfinished" } });
    expect(FIND_REASON_TEXT["library-unfinished"]).toMatch(/^[A-Z].*\.$/u);
  });

  it("a resume while a ticket is open (the rules saved) leaves that entry waiting", async () => {
    const p = await project({ gov: NO_FREE });
    const e = await resting(p, RESTING[0]!);
    const r = runner();
    const { ticket } = await r.libraryStart(p.id, e.id, EZ);
    r.resume(p.id);
    await new Promise((res) => setTimeout(res, 100));
    expect((await entryOf(p, e.id))!.state).toBe("waiting-sign-in");
    expect(r.libraryHandedOver(ticket, "window")).toEqual({ projectId: p.id, entryId: e.id });
  });

  it("R324 c: one ticket at a time for the whole service — two starts at the same moment, in two projects, give exactly one", async () => {
    const p1 = await project();
    const p2 = await project();
    const e1 = await resting(p1, RESTING[0]!);
    const e2 = await resting(p2, RESTING[0]!);
    const r = runner();
    const both = await Promise.allSettled([r.libraryStart(p1.id, e1.id, EZ), r.libraryStart(p2.id, e2.id, EZ)]);
    expect(both.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    const no = both.find((x) => x.status === "rejected") as PromiseRejectedResult;
    expect(no.reason).toBeInstanceOf(FindLibraryRefusedError);
    expect(no.reason.code).toBe("busy");
    expect(no.reason.message).toBe(FIND_LIBRARY_TEXT.busy);
    // The refused one was not changed.
    const states = [(await entryOf(p1, e1.id))!.state, (await entryOf(p2, e2.id))!.state].sort();
    expect(states).toEqual(["no-open-copy", "waiting-sign-in"]);
  });

  it("R324 c: the pause after a hand-over, through F17's seam — refused with the seconds left, then allowed; two quick presses cannot skip it", async () => {
    const p = await project();
    const [a, b, c] = [await resting(p, RESTING[0]!), await resting(p, RESTING[0]!), await resting(p, RESTING[0]!)];
    const r = runner();
    const { ticket } = await r.libraryStart(p.id, a.id, EZ);
    // A wrong, a used and a malformed ticket are told apart from nothing: null.
    expect(r.libraryHandedOver("0".repeat(32), "window")).toBeNull();
    expect(r.libraryHandedOver(ticket.toUpperCase(), "window")).toBeNull();
    expect(r.libraryHandedOver(42, "window")).toBeNull();
    expect(r.libraryHandedOver(ticket, "window")).toEqual({ projectId: p.id, entryId: a.id });
    expect(r.libraryHandedOver(ticket, "window")).toBeNull();
    // The handed-over entry waits for the file's check (F17's): it is not returned by the seam.
    expect((await entryOf(p, a.id))!.state).toBe("waiting-sign-in");
    const first = await refusal(r.libraryStart(p.id, b.id, EZ));
    expect(first.code).toBe("pause");
    expect(first.message).toBe(libraryReadyIn(20));
    expect(first.message).toBe("Ready in 20 seconds.");
    timers.now += 19_001;
    const later = await refusal(r.libraryStart(p.id, b.id, EZ));
    expect(later.message).toBe("Ready in 1 second.");
    expect((await entryOf(p, b.id))!.state).toBe("no-open-copy");
    timers.now += 999;
    // Two quick presses after the pause: one ticket, the other refused as busy.
    const both = await Promise.allSettled([r.libraryStart(p.id, b.id, EZ), r.libraryStart(p.id, c.id, EZ)]);
    expect(both.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(((both.find((x) => x.status === "rejected") as PromiseRejectedResult).reason as FindLibraryRefusedError).code).toBe("busy");
    expect(LIBRARY_PAUSE_MS).toBe(20_000);
  });

  it("R328 f: the time of the last hand-over is the caller's (a runner made anew sees it); a clock stepped back never shows more than the pause", async () => {
    const p = await project();
    const [a, b] = [await resting(p, RESTING[0]!), await resting(p, RESTING[0]!)];
    let kept = Number.NEGATIVE_INFINITY;
    const handOver = { get: () => kept, set: (at: number) => void (kept = at) };
    const r1 = runner({ libraryHandOver: handOver });
    const { ticket } = await r1.libraryStart(p.id, a.id, EZ);
    expect(r1.libraryHandedOver(ticket, "window")).toEqual({ projectId: p.id, entryId: a.id });
    expect(kept).toBe(timers.now);
    await r1.stopAll();
    // The library closed and opened again: a new runner, the same pause.
    const r2 = runner({ libraryHandOver: handOver });
    timers.now += 5_000;
    expect((await refusal(r2.libraryStart(p.id, b.id, EZ))).message).toBe("Ready in 15 seconds.");
    // The clock stepped back an hour: at most the pause's own length, and the pause then really ends after it.
    timers.now -= 3_600_000;
    const back = await refusal(r2.libraryStart(p.id, b.id, EZ));
    expect(back.code).toBe("pause");
    expect(back.message).toBe("Ready in 20 seconds.");
    timers.now += 19_000;
    expect((await refusal(r2.libraryStart(p.id, b.id, EZ))).message).toBe("Ready in 1 second.");
    timers.now += 1_000;
    expect((await r2.libraryStart(p.id, b.id, EZ)).ticket).toMatch(/^[0-9a-f]{32}$/u);
  });

  describe("R328 e: the queue's view reads a record only when it changed", () => {
    /** How many records of `projectId` were read since the last call. */
    const reads = (projectId: string) => {
      const spy = vi.spyOn(repo, "getSource");
      return () => {
        const n = spy.mock.calls.filter(([pid]) => pid === projectId).length;
        spy.mockClear();
        return n;
      };
    };

    it("a second read with nothing changed reads no record; a changed DOI is read once and seen; a deleted record is gone", async () => {
      const p = await project({ gov: NO_FREE });
      const entries = [await resting(p, RESTING[0]!), await resting(p, RESTING[1]!), await resting(p, RESTING[3]!)];
      const r = runner();
      const count = reads(p.id);
      const first = await r.libraryChances(p.id, (await queue(p)).values(), EZ);
      expect(count()).toBe(3);
      for (const e of entries) expect(first.get(e.id)!.chance).toBe("yes");
      const second = await r.libraryChances(p.id, (await queue(p)).values(), EZ);
      expect(count()).toBe(0);
      expect([...second.entries()]).toEqual([...first.entries()]);
      // The DOI edited: that record (only) is read again, and its new DOI is in the view.
      await repo.updateSource(p.id, entries[0]!.sourceId!, { identifiers: { doi: "10.5555/ao.f15.changed" } });
      const third = await r.libraryChances(p.id, (await queue(p)).values(), EZ);
      expect(count()).toBe(1);
      expect(third.get(entries[0]!.id)!.work.identifiers.doi).toBe("10.5555/ao.f15.changed");
      // The DOI removed: no start (the address needs it).
      await repo.updateSource(p.id, entries[1]!.sourceId!, { identifiers: {} });
      const fourth = await r.libraryChances(p.id, (await queue(p)).values(), EZ);
      expect(count()).toBe(1);
      expect(fourth.get(entries[1]!.id)!.work.identifiers.doi).toBeUndefined();
      expect(fourth.get(entries[1]!.id)!.chance).toBeUndefined();
      // The record deleted: the entry has no view parts.
      await repo.deleteSource(p.id, entries[2]!.sourceId!);
      expect((await r.libraryChances(p.id, (await queue(p)).values(), EZ)).has(entries[2]!.id)).toBe(false);
      // A record changed outside the app (its file rewritten) is read again too.
      const before = await r.libraryChances(p.id, (await queue(p)).values(), EZ);
      count();
      const file = join(lib.root, (await repo.getSource(p.id, entries[0]!.sourceId!)).source.folder, "source.json");
      count();
      const text = await readFile(file, "utf8");
      await writeFile(file, text.replace("10.5555/ao.f15.changed", "10.5555/ao.f15.outside"));
      const after = await r.libraryChances(p.id, (await queue(p)).values(), EZ);
      expect(count()).toBe(1);
      expect(after.get(entries[0]!.id)!.work.identifiers.doi).toBe("10.5555/ao.f15.outside");
      expect(before.get(entries[0]!.id)!.work.identifiers.doi).toBe("10.5555/ao.f15.changed");
    });

    it("what is kept is what the view needs; never another project's record; nothing after a lock or a close", async () => {
      const p = await project({ gov: NO_FREE, encrypted: true });
      const q = await project({ gov: NO_FREE });
      const e = await resting(p, RESTING[0]!);
      const f = await resting(q, RESTING[0]!, e.sourceId); // the same id asked for in another project: never served from p's
      const r = runner();
      const countP = reads(p.id);
      const v = (await r.libraryChances(p.id, (await queue(p)).values(), EZ)).get(e.id)!;
      expect(Object.keys(v.work).sort()).toEqual(["creators", "id", "identifiers", "providers", "title", "type"]);
      expect(v.work.providers).toEqual([]);
      expect(v.work.creators).toEqual([{ role: "author", family: ZORBLATT.family }]);
      expect(countP()).toBe(1);
      expect((await r.libraryChances(q.id, (await queue(q)).values(), EZ)).has(f.id)).toBe(false);
      // Locked: nothing is given, from the cache or otherwise; at the unlock the record is read anew (it was dropped).
      r.stop(p.id);
      repo.lockProject(p.id);
      expect((await r.libraryChances(p.id, [e], EZ)).size).toBe(0);
      await repo.unlockProject(p.id, "pw");
      countP();
      expect((await r.libraryChances(p.id, (await queue(p)).values(), EZ)).get(e.id)!.chance).toBe("yes");
      expect(countP()).toBe(1);
      // Closed: nothing at all.
      await r.stopAll();
      await expect(r.libraryChances(p.id, (await queue(p)).values(), EZ)).rejects.toBeInstanceOf(FindRunnerClosedError);
      expect(countP()).toBe(0);
    });

    // FR-547 (F15's N3, R333): the cache's own drops, with nothing else standing behind them — no read of the view while
    // the project is locked, none after the close. What was read from an encrypted project's record must not stay in
    // memory once it is locked, nor anything read once the library is closed: the record's facts the view was given (the
    // very object the cache keeps) can be collected once the cache has let them go.
    const gc = (() => {
      setFlagsFromString("--expose-gc");
      return runInNewContext("gc") as () => void;
    })();
    /** Whether the object behind `ref` is collected (garbage collection forced a few times, between turns). */
    const collected = async (ref: WeakRef<object>): Promise<boolean> => {
      for (let i = 0; i < 10; i++) {
        await new Promise((res) => setImmediate(res));
        gc();
        if (ref.deref() === undefined) return true;
      }
      return false;
    };
    /** A weak reference to the record's facts the view gives for `e` (the cache keeps the same object). */
    const viewed = async (r: FindRunner, p: Project, e: FindEntry): Promise<WeakRef<object>> =>
      new WeakRef((await r.libraryChances(p.id, (await queue(p)).values(), EZ)).get(e.id)!.work);

    it("FR-547: at a lock the project's records' facts are let go at once (another project's are kept), and read anew at the unlock", async () => {
      const p = await project({ gov: NO_FREE, encrypted: true });
      const q = await project({ gov: NO_FREE });
      const e = await resting(p, RESTING[0]!);
      const f = await resting(q, RESTING[1]!);
      const r = runner();
      const refP = await viewed(r, p, e);
      const refQ = await viewed(r, q, f);
      // Kept while the project is open (the cache holds them: nothing else does).
      expect(await collected(refP)).toBe(false);
      // Locked, and nothing asks the view meanwhile: the project's facts are gone from memory; the other project's stay.
      r.stop(p.id);
      repo.lockProject(p.id);
      expect(await collected(refP)).toBe(true);
      expect(await collected(refQ)).toBe(false);
      // Unlocked: the record is read anew (not served from a cache that outlived the lock).
      await repo.unlockProject(p.id, "pw");
      const spy = vi.spyOn(repo, "getSource");
      try {
        expect((await r.libraryChances(p.id, (await queue(p)).values(), EZ)).get(e.id)!.chance).toBe("yes");
        expect(spy.mock.calls.filter(([pid]) => pid === p.id)).toHaveLength(1);
      } finally {
        spy.mockRestore();
      }
      await r.stopAll();
    });

    it("FR-547: at the close every project's records' facts are let go at once", async () => {
      const p = await project({ gov: NO_FREE, encrypted: true });
      const q = await project({ gov: NO_FREE });
      const e = await resting(p, RESTING[0]!);
      const f = await resting(q, RESTING[1]!);
      const r = runner();
      const refs = [await viewed(r, p, e), await viewed(r, q, f)];
      for (const ref of refs) expect(await collected(ref)).toBe(false);
      await r.stopAll();
      for (const ref of refs) expect(await collected(ref)).toBe(true);
      // The runner itself is still held here (its cache could still be reached through it): it is closed.
      await expect(r.libraryChances(q.id, (await queue(q)).values(), EZ)).rejects.toBeInstanceOf(FindRunnerClosedError);
    });
  });

  it("an expired ticket is not taken by the seam, and its entry comes back", async () => {
    const p = await project({ gov: NO_FREE });
    const e = await resting(p, RESTING[0]!);
    const r = runner();
    const { ticket } = await r.libraryStart(p.id, e.id, EZ);
    timers.now += LIBRARY_TICKET_MS; // the clock has passed the end, whether or not its timer has run yet
    expect(r.libraryHandedOver(ticket, "window")).toBeNull();
    await until(async () => (await entryOf(p, e.id))!.state === "no-open-copy", "the entry to come back");
  });

  it(`R324 a: refused while ${FIND_HELD_MAX} files wait for the check, with the plan's sentence; refused without a library; refused on a read-only library`, async () => {
    const p = await project();
    const e = await resting(p, RESTING[0]!);
    const r = runner();
    const none = await refusal(r.libraryStart(p.id, e.id, null));
    expect(none.code).toBe("no-library");
    expect(none.message).toBe(FIND_LIBRARY_TEXT.noLibrary);
    await fillHeld(p, FIND_HELD_MAX);
    const full = await refusal(r.libraryStart(p.id, e.id, EZ));
    expect(full.code).toBe("held-full");
    expect(full.message).toBe("50 files are already waiting for your check. Decide on some of them, then try again.");
    expect((await entryOf(p, e.id))!.state).toBe("no-open-copy");
    // A read-only library refuses before anything.
    const ro = await repoFor({ ...lib, mode: "read-only", readOnlyReason: "locked-by-other-device" });
    const r2 = runner({ repo: ro });
    await expect(r2.libraryStart(p.id, e.id, EZ)).rejects.toBeInstanceOf(ReadOnlyLibraryError);
  });

  it("removing a waiting entry ends its ticket; the queue's own rules are kept (one entry, waiting-sign-in)", async () => {
    const p = await project();
    const e = await resting(p, RESTING[0]!);
    const r = runner();
    const { ticket } = await r.libraryStart(p.id, e.id, EZ);
    await r.remove(p.id, e.id);
    expect(r.libraryHandedOver(ticket, "window")).toBeNull();
    const other = await resting(p, RESTING[0]!);
    await expect(appendFindEntries(coreOf(), p.id, [{ ...other, state: "no-open-copy" }], "library-start")).rejects.toBeInstanceOf(InvalidInputError);
  });

  // ------------------------------------------------------------------------------------------------------------
  // Task F17 (R329): the file handed over. The runner never touches the shell's inbox: it is given a `HandedFile`
  // (the service's, bound to the inbox) that copies the file into the runner's own temporary folder, or discards it.

  describe("F17 (R329): the file handed over waits for the researcher's check", () => {
    const FIRST_PAGE = [
      ZORBLATT.title,
      "Mirabel Quillfeather",
      "Abstract. A grammar of habitus, invented for these tests, with enough words to be read as text.",
      "The study reads how people speak of their habits over many years, drawing on letters and",
      "interviews kept in family hands, and argues that the words they choose shape what they",
      "are able to remember of the places they have lived in and of the work they have done there.",
    ];
    /** The address the runner built at the start, as it keeps it: without its query (so without the DOI). */
    const KEPT = "https://ezproxy.lib-f15.example.edu/login";
    const INBOX_PATH = "/inbox-of-the-shell/0123456789abcdef0123456789abcdef.pdf";
    type Log = { took: number; discarded: number; paths: string[] };
    /** A HandedFile over `bytes` (null: the service refuses with `why`); `gate` holds the take until released. */
    function handedFile(bytes: Buffer | null, o: { why?: "too-large" | "unreadable"; gate?: Promise<void> } = {}): { file: HandedFile; log: Log } {
      const log: Log = { took: 0, discarded: 0, paths: [] };
      const file: HandedFile = {
        async take(path, to, maxBytes) {
          log.took++;
          log.paths.push(path);
          expect(maxBytes).toBe(LIBRARY_FILE_MAX_BYTES);
          if (o.gate) await o.gate;
          if (!bytes) return { ok: false, why: o.why ?? "unreadable" };
          await writeFile(to, bytes, { flag: "wx", mode: 0o600 });
          return { ok: true, bytes: bytes.length };
        },
        async discard(path) {
          log.discarded++;
          log.paths.push(path);
        },
      };
      return { file, log };
    }
    const goodPdf = () => buildPdf({ title: ZORBLATT.title, author: "Mirabel Quillfeather", lines: FIRST_PAGE });
    /** A resting entry started through the library and handed over: the runner, the entry and the seam's answer. */
    async function handedOver(o: { gov?: string; rest?: Rest; encrypted?: boolean } = {}) {
      const p = await project({ gov: o.gov ?? NO_FREE, ...(o.encrypted ? { encrypted: true } : {}) });
      const e = await resting(p, o.rest ?? RESTING[0]!);
      const r = runner();
      const { ticket } = await r.libraryStart(p.id, e.id, EZ);
      const t = r.libraryHandedOver(ticket, "window");
      expect(t).toEqual({ projectId: p.id, entryId: e.id });
      return { p, e, r, ticket };
    }
    const tmpFolderOf = (eid: string) => [join(lib.root, ".tmp"), temp.copies()].map((place) => join(place, `find-${eid}`));
    const exists = async (path: string | string[]) => {
      for (const p of [path].flat()) if (await readdir(p).then(() => true, () => false)) return true;
      return false;
    };
    const reviewsOf = async (p: Project) => (await readReviewEntries(coreOf(), coreOf().state(p.id))).filter((x) => x.status === "pending");
    const deferred = () => {
      let open!: () => void;
      const gate = new Promise<void>((res) => (open = res));
      return { gate, open };
    };

    it("the seam keeps the starting address with the hand-over (without user name, password, query or fragment), and the entry is at work from then", async () => {
      const { p, e, r } = await handedOver();
      expect(r.libraryAddressOf(p.id, e.id)).toBe(KEPT);
      expect(r.atWork(p.id, e.id)).toBe(true);
      // An entry not handed over has none.
      expect(r.libraryAddressOf(p.id, newId())).toBeNull();
    });

    it("accepted: the file waits in the review queue as a found copy does — nothing attached, method library_access, via the sign-in window", async () => {
      const { p, e, r } = await handedOver();
      const { file, log } = handedFile(await goodPdf());
      await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", KEPT, file);
      const after = (await entryOf(p, e.id))!;
      expect(after).toMatchObject({ state: "needs-check", reason: { code: "file-looks-right" } });
      expect(after.returnTo).toBeUndefined();
      const [rev] = await reviewsOf(p);
      expect(rev).toMatchObject({ sourceId: e.sourceId, kind: "verification", cause: { kind: "acquired-file-mismatch", findEntryId: e.id }, reasons: [HELD_FILE_LOOKS_RIGHT_TEXT] });
      expect(rev!.heldFile).toMatchObject({ why: "looks-right", kind: "pdf", acquired: { method: "library_access", via: "sign-in-window", address: KEPT, access: "signed-in-session", tool: { name: FIND_TOOL } } });
      expect(rev!.heldFile!.acquired).not.toHaveProperty("service");
      // R301: nothing attached; the source has no file until the researcher's "Use this file".
      expect((await repo.getSource(p.id, e.sourceId!)).assets).toEqual([]);
      expect(log).toEqual({ took: 1, discarded: 0, paths: [INBOX_PATH] });
      expect(await exists(tmpFolderOf(e.id))).toBe(false);
      expect(r.atWork(p.id, e.id)).toBe(false);
      expect(changes.some((c) => c.entryId === e.id && c.state === "needs-check")).toBe(true);
      // "Use this file" then attaches it under the method it was got by.
      await r.resolveHeld(p.id, rev!.id, "attach");
      const a = (await repo.getSource(p.id, e.sourceId!)).assets.find((x) => x.role === "original")!;
      expect(a.acquired).toMatchObject({ method: "library_access", via: "sign-in-window", address: KEPT, access: "signed-in-session", check: { result: "match", by: "title" } });
      expect((await entryOf(p, e.id))!.state).toBe("in-library");
    });

    it("a file that does not clearly match waits too, with the check's reason", async () => {
      const { p, e, r } = await handedOver();
      const { file } = handedFile(await buildPdf({ title: "Another Paper", lines: ["Another Paper", "Someone Else", ...FIRST_PAGE.slice(2)] }));
      await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", KEPT, file);
      expect((await entryOf(p, e.id))!.state).toBe("needs-check");
      expect((await entryOf(p, e.id))!.reason!.code).not.toBe("file-looks-right");
      expect(await reviewsOf(p)).toHaveLength(1);
    });

    it("an encrypted project's waiting file is encrypted at rest", async () => {
      const { p, e, r } = await handedOver({ encrypted: true });
      const { file } = handedFile(await goodPdf());
      await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", KEPT, file);
      const [rev] = await reviewsOf(p);
      const raw = await readFile(join(lib.root, repo.getProject(p.id).folder, (rev!.cause as { held: string }).held));
      expect(raw.includes("%PDF-")).toBe(false);
    });

    it("without a hand-over through the seam (or with another address than the one kept) nothing is taken: the file is discarded", async () => {
      const p = await project({ gov: NO_FREE });
      const e = await resting(p, RESTING[0]!);
      const r = runner();
      const a = handedFile(await goodPdf());
      await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", KEPT, a.file);
      expect(a.log).toEqual({ took: 0, discarded: 1, paths: [INBOX_PATH] });
      expect((await entryOf(p, e.id))!.state).toBe("no-open-copy");
      const h = await handedOver();
      const b = handedFile(await goodPdf());
      await h.r.acceptLibraryFile(h.p.id, h.e.id, INBOX_PATH, "sign-in-window", "https://elsewhere.example.org/pdf", b.file);
      expect(b.log.took).toBe(0);
      expect(b.log.discarded).toBe(1);
      expect(await reviewsOf(h.p)).toEqual([]);
      // Refused like a file that could not be read: the entry is back where it was.
      expect((await entryOf(h.p, h.e.id))!.state).toBe("no-open-copy");
    });

    it("R329 c: while the file is taken the entry is at work — Cancel is refused and a resume (a save of the rules, an unlock) leaves it", async () => {
      const { p, e, r } = await handedOver();
      const d = deferred();
      const { file } = handedFile(await goodPdf(), { gate: d.gate });
      const done = r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", KEPT, file);
      await expect(r.libraryCancel(p.id, e.id)).rejects.toBeInstanceOf(FindEntryStateError);
      r.resume(p.id);
      await new Promise((res) => setTimeout(res, 100));
      expect((await entryOf(p, e.id))!.state).toBe("waiting-sign-in");
      d.open();
      await done;
      expect((await entryOf(p, e.id))!.state).toBe("needs-check");
    });

    it("R329 c: the entry removed while its file is taken: nothing is held, nothing written about it, the file dropped", async () => {
      const { p, e, r } = await handedOver();
      const d = deferred();
      const { file } = handedFile(await goodPdf(), { gate: d.gate });
      const done = r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", KEPT, file);
      await r.remove(p.id, e.id);
      d.open();
      await done;
      expect(await entryOf(p, e.id)).toBeUndefined();
      expect(await reviewsOf(p)).toEqual([]);
      expect(await exists(tmpFolderOf(e.id))).toBe(false);
      expect(await readdir(join(lib.root, repo.getProject(p.id).folder, "find", "held")).catch(() => [])).toEqual([]);
    });

    it("R329 c: the record deleted while its file is taken: nothing is held; the entry comes back as it was", async () => {
      const { p, e, r } = await handedOver();
      const d = deferred();
      const { file } = handedFile(await goodPdf(), { gate: d.gate });
      const done = r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", KEPT, file);
      await repo.deleteSource(p.id, e.sourceId!);
      d.open();
      await done;
      expect(await reviewsOf(p)).toEqual([]);
      expect((await entryOf(p, e.id))!.state).not.toBe("needs-check");
      expect(await exists(tmpFolderOf(e.id))).toBe(false);
    });

    it("R329 c: the project locked while the file is taken: the file is destroyed, nothing is written; the entry comes back at the unlock", async () => {
      const { p, e, r } = await handedOver();
      const d = deferred();
      const { file } = handedFile(await goodPdf(), { gate: d.gate });
      const done = r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", KEPT, file);
      r.stop(p.id);
      d.open();
      await done;
      expect((await entryOf(p, e.id))!.state).toBe("waiting-sign-in");
      expect(await reviewsOf(p)).toEqual([]);
      expect(await exists(tmpFolderOf(e.id))).toBe(false);
      r.resume(p.id);
      await until(async () => (await entryOf(p, e.id))!.state === "no-open-copy", "the entry to come back");
      sameRest(await entryOf(p, e.id), RESTING[0]!);
    });

    for (const rest of RESTING) {
      it(`R329 g: a file that is not a PDF or EPUB by its bytes is not kept; the entry is back exactly as it was (${rest.state}${rest.reason ? `, ${rest.reason.code}` : ""}) and its view says why`, async () => {
        const { p, e, r } = await handedOver({ rest });
        const { file } = handedFile(Buffer.from("<html><body>Sign in again</body></html>"));
        await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", KEPT, file);
        sameRest(await entryOf(p, e.id), rest);
        expect(await reviewsOf(p)).toEqual([]);
        expect(await exists(tmpFolderOf(e.id))).toBe(false);
        const v = (await r.libraryChances(p.id, (await queue(p)).values(), EZ)).get(e.id);
        expect(v?.lastFile).toBe("not-pdf");
      });
    }

    for (const why of ["too-large", "unreadable"] as const) {
      it(`R329 g: a file the service could not take (${why}) is not kept; the view says so`, async () => {
        const { p, e, r } = await handedOver();
        const { file, log } = handedFile(null, { why });
        await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", KEPT, file);
        sameRest(await entryOf(p, e.id), RESTING[0]!);
        expect(log.took).toBe(1);
        expect((await r.libraryChances(p.id, (await queue(p)).values(), EZ)).get(e.id)?.lastFile).toBe(why);
      });
    }

    it("R329 g: the view's outcome is dropped at the entry's next start (and is never written)", async () => {
      const { p, e, r } = await handedOver();
      await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", KEPT, handedFile(Buffer.from("not a pdf")).file);
      expect((await r.libraryChances(p.id, (await queue(p)).values(), EZ)).get(e.id)?.lastFile).toBe("not-pdf");
      expect(await readFile(join(lib.root, repo.getProject(p.id).folder, "find", "queue.jsonl"), "latin1")).not.toContain("not-pdf");
      timers.now += LIBRARY_PAUSE_MS;
      await r.libraryStart(p.id, e.id, EZ);
      await r.libraryCancel(p.id, e.id);
      expect((await r.libraryChances(p.id, (await queue(p)).values(), EZ)).get(e.id)?.lastFile).toBeUndefined();
    });

    it("R329 g: the rules no longer allow library_access when the file arrives: not kept, said in the view; free copies allowed does not help", async () => {
      const { p, e, r } = await handedOver({ gov: GOV() });
      const g = await repo.getGovernance(p.id);
      await repo.setGovernance(p.id, GOV("acquireMethods: [reference_lookup, free_copy]"), { baseSha256: g.sha256, reason: "test" });
      await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", KEPT, handedFile(await goodPdf()).file);
      expect(await reviewsOf(p)).toEqual([]);
      expect((await entryOf(p, e.id))!.state).not.toBe("needs-check");
      expect((await r.libraryChances(p.id, (await queue(p)).values(), EZ)).get(e.id)?.lastFile).toBe("rules-method");
    });

    it("R329 g: the record gained a file meanwhile: nothing held, the entry says In your library", async () => {
      const { p, e, r } = await handedOver();
      const mine = join(tmp, "f17-mine.pdf");
      await writeFile(mine, await buildPdf({ title: "Mine", lines: ["Mine"] }));
      await addCapturedOriginal(repo, p.id, e.sourceId!, { fromPath: mine, kind: "pdf", ext: "pdf", mime: "application/pdf", label: "mine" }, "manual_upload");
      await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", KEPT, handedFile(await goodPdf()).file);
      expect((await entryOf(p, e.id))!.state).toBe("in-library");
      expect((await entryOf(p, e.id))!.returnTo).toBeUndefined();
      expect(await reviewsOf(p)).toEqual([]);
    });

    it(`R329 f: ${FIND_HELD_MAX} files came to wait after the start: the handed-over file is held all the same (${FIND_HELD_MAX + 1})`, async () => {
      const { p, e, r } = await handedOver({ gov: GOV() });
      await fillHeld(p, FIND_HELD_MAX);
      await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", KEPT, handedFile(await goodPdf()).file);
      expect((await entryOf(p, e.id))!.state).toBe("needs-check");
      expect(await reviewsOf(p)).toHaveLength(FIND_HELD_MAX + 1);
    });

    it("nothing of the path or the address in the audit, the notes or the events", async () => {
      const { p, e, r } = await handedOver();
      await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", KEPT, handedFile(await goodPdf()).file);
      const h2 = await handedOver();
      await h2.r.acceptLibraryFile(h2.p.id, h2.e.id, INBOX_PATH, "sign-in-window", KEPT, handedFile(Buffer.from("no")).file);
      const seen = [await auditText(p), await auditText(h2.p), notes.join("\n"), JSON.stringify(changes)].join("\n");
      for (const s of ["inbox-of-the-shell", "0123456789abcdef0123456789abcdef", "ezproxy", DOI]) expect(seen).not.toContain(s);
      expect(await auditText(p)).toContain("library_access");
    });

    // ----------------------------------------------------------------------------------------------------------
    // R338 (the review's nine points, F17 round 2).

    describe("R338", () => {
      afterEach(() => {
        vi.mocked(checkFileAgainstRecord).mockReset();
      });
      const lastFileOf = async (p: Project, entries: Iterable<FindEntry>, r: FindRunner, id: string) => (await r.libraryChances(p.id, entries, EZ)).get(id);
      const settles = <T>(p: Promise<T>, ms = 5_000) => Promise.race([p.then(() => "settled" as const), new Promise<"stuck">((res) => setTimeout(() => res("stuck"), ms))]);

      it("R338 f: the first statement after the mark throws (the library's root): the mark is cleared, the handed file discarded, the entry not left at work", async () => {
        const { p, e, r } = await handedOver();
        const { file, log } = handedFile(await goodPdf());
        const L = repoLibrary(repo);
        const root = L.root;
        let thrown = 0;
        Object.defineProperty(L, "root", {
          configurable: true,
          get() {
            Object.defineProperty(L, "root", { value: root, writable: true, configurable: true, enumerable: true });
            thrown++;
            throw new Error("made-up failure");
          },
        });
        await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", KEPT, file);
        expect(thrown).toBe(1);
        expect(r.atWork(p.id, e.id)).toBe(false);
        expect(log).toEqual({ took: 0, discarded: 1, paths: [INBOX_PATH] });
        // Not "at work" for ever: the entry is back where it was, and says so (R338 g).
        sameRest(await entryOf(p, e.id), RESTING[0]!);
        expect((await lastFileOf(p, (await queue(p)).values(), r, e.id))?.lastFile).toBe("unreadable");
      });

      it("R338 f: a file handed over to a closed runner is discarded and its mark cleared", async () => {
        const { p, e, r } = await handedOver();
        await r.stopAll();
        const { file, log } = handedFile(await goodPdf());
        await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", KEPT, file);
        expect(log).toEqual({ took: 0, discarded: 1, paths: [INBOX_PATH] });
        expect(r.atWork(p.id, e.id)).toBe(false);
        expect(r.libraryAddressOf(p.id, e.id)).toBeNull();
      });

      it("R338 g: a rename that fails after the file was taken: not kept, and the view says it could not be read", async () => {
        const { p, e, r } = await handedOver();
        const { file } = handedFile(await goodPdf());
        const take = file.take.bind(file);
        // The place the file is renamed to is taken by a folder that is not empty: the rename fails.
        file.take = async (path, to, max) => {
          await mkdir(join(to, "..", "handed-over.pdf"), { recursive: true });
          await writeFile(join(to, "..", "handed-over.pdf", "x"), "x");
          return take(path, to, max);
        };
        await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", KEPT, file);
        sameRest(await entryOf(p, e.id), RESTING[0]!);
        expect(await reviewsOf(p)).toEqual([]);
        expect(r.atWork(p.id, e.id)).toBe(false);
        expect(await exists(tmpFolderOf(e.id))).toBe(false);
        expect((await lastFileOf(p, (await queue(p)).values(), r, e.id))?.lastFile).toBe("unreadable");
      });

      it("R338 g: the file check fails (an I/O error): not kept, and the view says it could not be read", async () => {
        const { p, e, r } = await handedOver();
        vi.mocked(checkFileAgainstRecord).mockRejectedValueOnce(Object.assign(new Error("made-up read error"), { code: "EIO" }));
        await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", KEPT, handedFile(await goodPdf()).file);
        sameRest(await entryOf(p, e.id), RESTING[0]!);
        expect(await reviewsOf(p)).toEqual([]);
        expect(r.atWork(p.id, e.id)).toBe(false);
        expect(await exists(tmpFolderOf(e.id))).toBe(false);
        expect((await lastFileOf(p, (await queue(p)).values(), r, e.id))?.lastFile).toBe("unreadable");
      });

      it("R338 h: a check that never ends is cut short by a lock: the temporary copy goes, nothing is held, the entry comes back at the unlock", async () => {
        const { p, e, r } = await handedOver();
        vi.mocked(checkFileAgainstRecord).mockImplementationOnce(() => new Promise(() => {}));
        const done = r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", KEPT, handedFile(await goodPdf()).file);
        await until(() => vi.mocked(checkFileAgainstRecord).mock.calls.length > 0, "the check to start");
        expect(await exists(tmpFolderOf(e.id))).toBe(true);
        r.stop(p.id);
        expect(await settles(done)).toBe("settled");
        expect(await exists(tmpFolderOf(e.id))).toBe(false);
        expect(await reviewsOf(p)).toEqual([]);
        expect((await entryOf(p, e.id))!.state).toBe("waiting-sign-in");
        r.resume(p.id);
        await until(async () => (await entryOf(p, e.id))!.state === "no-open-copy", "the entry to come back");
        sameRest(await entryOf(p, e.id), RESTING[0]!);
      });

      it("R338 h: a check that never ends is cut short by the library's close: the temporary copy goes before the lock is released", async () => {
        const { p, e, r } = await handedOver();
        vi.mocked(checkFileAgainstRecord).mockImplementationOnce(() => new Promise(() => {}));
        const done = r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", KEPT, handedFile(await goodPdf()).file);
        await until(() => vi.mocked(checkFileAgainstRecord).mock.calls.length > 0, "the check to start");
        const t0 = Date.now();
        await r.stopAll();
        expect(Date.now() - t0).toBeLessThan(FIND_STOP_SETTLE_MS);
        expect(await settles(done)).toBe("settled");
        expect(await exists(tmpFolderOf(e.id))).toBe(false);
        expect(await reviewsOf(p)).toEqual([]);
        expect((await entryOf(p, e.id))!.state).toBe("waiting-sign-in");
      });

      it("R338 i: the view's outcome is dropped when the entry is written again (it looks for a copy again)", async () => {
        const rest = RESTING[1]!; // no open copy, some services could not be reached: "Try again" looks again
        const { p, e, r } = await handedOver({ rest });
        await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", KEPT, handedFile(Buffer.from("not a pdf")).file);
        expect((await lastFileOf(p, (await queue(p)).values(), r, e.id))?.lastFile).toBe("not-pdf");
        await r.retry(p.id, e.id);
        await until(async () => !["looking-for-copy", "fetching"].includes((await entryOf(p, e.id))!.state), "the copy part to end");
        const v = await lastFileOf(p, (await queue(p)).values(), r, e.id);
        expect(v).toBeDefined();
        expect(v!.lastFile).toBeUndefined();
      });

      it("R338 i: a write that only puts the entry in another rest (the copy part, woken by the return, saying the rules' reason anew) keeps the outcome", async () => {
        // Returned as "switched off by the settings"; the rules allow no free copy, so the copy part rewrites its reason.
        const { p, e, r } = await handedOver({ rest: RESTING[4]! });
        await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", KEPT, handedFile(Buffer.from("not a pdf")).file);
        await until(async () => (await entryOf(p, e.id))!.reason?.code === "copy-not-allowed", "the copy part to say the rules' reason");
        expect((await entryOf(p, e.id))!.state).toBe("record-complete");
        expect((await lastFileOf(p, (await queue(p)).values(), r, e.id))?.lastFile).toBe("not-pdf");
      });

      it("R338 i: an outcome that comes after the entry's removal is not kept (observed through the view of the removed entry's last line)", async () => {
        const { p, e, r } = await handedOver();
        const d = deferred();
        const done = r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", KEPT, handedFile(null, { why: "unreadable", gate: d.gate }).file);
        await r.remove(p.id, e.id);
        d.open();
        await done;
        expect(await entryOf(p, e.id)).toBeUndefined();
        const v = await lastFileOf(p, [e], r, e.id);
        expect(v).toBeDefined();
        expect(v!.lastFile).toBeUndefined();
      });

      it("R338 e, i: the entry's removal drops its outcome", async () => {
        const { p, e, r } = await handedOver();
        await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", KEPT, handedFile(Buffer.from("not a pdf")).file);
        expect((await lastFileOf(p, [e], r, e.id))?.lastFile).toBe("not-pdf");
        await r.remove(p.id, e.id);
        const v = await lastFileOf(p, [e], r, e.id);
        expect(v).toBeDefined();
        expect(v!.lastFile).toBeUndefined();
      });

      it("R338 e: the entry written meanwhile (another version, still waiting): the file is not held", async () => {
        const { p, e, r } = await handedOver();
        const d = deferred();
        const h = handedFile(await goodPdf(), { gate: d.gate });
        const done = r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", KEPT, h.file);
        // Once the file is being taken the entry has been read (the version the outcome is checked against): it is
        // written anew, still waiting, by another writer of the queue.
        await until(() => h.log.took === 1, "the take to start");
        const cur = (await entryOf(p, e.id))!;
        expect(cur.state).toBe("waiting-sign-in");
        await appendFindEntries(coreOf(), p.id, [{ ...cur, attempts: cur.attempts + 1 }], "update");
        d.open();
        await done;
        expect(await reviewsOf(p)).toEqual([]);
        expect((await entryOf(p, e.id))!.state).not.toBe("needs-check");
      });

      it("R338 e: a second take of one hand-over is refused: nothing is read, its file discarded; the first is held once", async () => {
        const { p, e, r } = await handedOver();
        const d = deferred();
        const first = handedFile(await goodPdf(), { gate: d.gate });
        const done = r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", KEPT, first.file);
        const second = handedFile(await goodPdf());
        await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", KEPT, second.file);
        expect(second.log).toEqual({ took: 0, discarded: 1, paths: [INBOX_PATH] });
        d.open();
        await done;
        expect(first.log.took).toBe(1);
        expect(await reviewsOf(p)).toHaveLength(1);
        expect((await entryOf(p, e.id))!.state).toBe("needs-check");
      });
    });

    // ----------------------------------------------------------------------------------------------------------
    // Task F18c (R345): "Open it here and fetch the PDF" — one of the entry's own links opened in the sign-in window:
    // a second entry point into the same start, ticket, waiting state and hand-over.

    describe("F18c (R345): a link of the entry opened in the sign-in window", () => {
      /** A free copy's link on a repository the app does not fetch from by itself (with a session's key, a query and a fragment). */
      const REPO_LINK = "https://repository.zorblatt-f18c.example.edu/bitstream/1;jsessionid=MADEUPF18C/zorblatt.pdf?sequence=1&isAllowed=y#page=2";
      /** What the record of how the file was got keeps of it: no session's key, no query, no fragment. */
      const REPO_KEPT = "https://repository.zorblatt-f18c.example.edu/bitstream/1/zorblatt.pdf";
      const PUBLISHER = `https://doi.org/${DOI}`;
      const CATALOGUE = { catalogueSearch: "https://catalogue.zorblatt-f18c.example.edu/search?q={query}" };
      const FREE_ONLY = GOV("acquireMethods: [reference_lookup, free_copy]");
      const withLink = (rest: Rest = RESTING[0]!): Rest & { offers: NonNullable<FindEntry["offers"]> } => ({ ...rest, offers: [{ label: "A free copy may be at", url: REPO_LINK, host: "repository.zorblatt-f18c.example.edu" }] });
      async function restingWithLink(p: Project, rest: Rest = RESTING[0]!, sid?: string): Promise<FindEntry> {
        const at = new Date(NOW).toISOString();
        const e: FindEntry = { id: newId(), projectId: p.id, typed: "Zorblatt Grammar F18c", ...withLink(rest), createdAt: at, updatedAt: at, attempts: 0, sourceId: sid ?? (await record(p)) };
        await appendFindEntries(coreOf(), p.id, [e], "add");
        return e;
      }
      /** A resting entry started at its repository link and handed over: the runner, the entry and the start's answer. */
      async function linkHandedOver(o: { gov?: string } = {}) {
        const p = await project({ gov: o.gov ?? GOV() });
        const e = await restingWithLink(p);
        const r = runner();
        const got = await r.linkStart(p.id, e.id, REPO_LINK, null);
        expect(r.libraryHandedOver(got.ticket, "window")).toEqual({ projectId: p.id, entryId: e.id });
        return { p, e, r, got };
      }

      it("R345 b: the view says where a link start may be made — the resting states of a library start, with or without a library, and no other", async () => {
        const p = await project();
        const rows: Array<{ rest: Rest; link: boolean }> = [
          ...RESTING.map((rest) => ({ rest, link: true })),
          { rest: { state: "no-open-copy", reason: { code: "library-unfinished" } }, link: true },
          { rest: { state: "no-open-copy", reason: { code: "record-removed" } }, link: false },
          { rest: { state: "record-complete" }, link: false },
          { rest: { state: "record-complete", reason: { code: "held-full" } }, link: false },
          { rest: { state: "record-complete", reason: { code: "copy-store-not-allowed", by: "rules" } }, link: false },
          { rest: { state: "failed", reason: { code: "unreachable" } }, link: false },
          { rest: { state: "looking-for-copy" }, link: false },
          { rest: { state: "fetching" }, link: false },
          { rest: { state: "in-library" }, link: false },
          { rest: { state: "needs-check", reason: { code: "file-looks-right" } }, link: false },
          { rest: { state: "waiting-sign-in" }, link: false },
        ];
        const made = [];
        for (const row of rows) made.push({ ...row, e: await restingWithLink(p, row.rest, await record(p, { doi: `10.5555/ao.f18c.${made.length}` })) });
        const r = runner();
        for (const access of [null, EZ]) {
          const v = await libraryChancesOf(repo, p.id, (await queue(p)).values(), { access, atWork: (id) => r.atWork(p.id, id) });
          for (const m of made) expect(v.get(m.e.id)?.link === true, `link start for ${JSON.stringify(m.rest)} (library ${access ? "set" : "not set"})`).toBe(m.link);
        }
        // No DOI or ISBN (no library address could be made): a link start is still offered for its links.
        const bare = await restingWithLink(p, RESTING[0]!, await record(p, { doi: null }));
        const bv = (await libraryChancesOf(repo, p.id, (await queue(p)).values(), { access: EZ })).get(bare.id)!;
        expect(bv.chance).toBeUndefined();
        expect(bv.link).toBe(true);
      });

      it("R345 b: not offered for an entry with a file, with one waiting, at work, or whose rules forbid free copies or keeping the file; the library's own method is not needed", async () => {
        const p = await project();
        const r = runner();
        const view = async (q: Project = p) => libraryChancesOf(repo, q.id, (await queue(q)).values(), { access: null, atWork: (id) => r.atWork(q.id, id) });
        // R503 g (FR-728): a resting entry whose record had a file at the queue's opening is moved to "in your library"
        // by the opening's pass (its one write); it marks the pass's end.
        const mine = join(tmp, "f18c-mine.pdf");
        await writeFile(mine, await buildPdf({ title: "Mine", lines: ["Mine"] }));
        const attach = (e: FindEntry) => addCapturedOriginal(repo, p.id, e.sourceId!, { fromPath: mine, kind: "pdf", ext: "pdf", mime: "application/pdf", label: "mine" }, "manual_upload");
        const atOpening = await restingWithLink(p);
        await attach(atOpening);
        // R510 M5: one whose file is attached AFTER the opening (mid-session) stays resting — and is offered no link start.
        const withFile = await restingWithLink(p);
        const sid = await record(p);
        const waitingFor = await restingWithLink(p, RESTING[1]!, sid);
        await resting(p, { state: "needs-check", reason: { code: "file-title-absent" } }, sid);
        const atWork = await restingWithLink(p, RESTING[3]!);
        const plain = await restingWithLink(p);
        settingsFn = () => new Promise(() => {}); // the copy part waits on the settings: the entry stays at work
        r.resume(p.id);
        await until(() => r.atWork(p.id, atWork.id), "the entry to be at work");
        await until(async () => (await entryOf(p, atOpening.id))?.state === "in-library", "the opening's pass to end");
        await attach(withFile);
        expect((await entryOf(p, withFile.id))!.state).toBe(withFile.state);
        const v = await view();
        for (const e of [withFile, waitingFor, atWork]) expect(v.get(e.id)!.link, e.typed).toBeUndefined();
        expect(v.get(plain.id)!.link).toBe(true);
        // The rules forbid free copies: none (and the start is refused in its own words).
        const q = await project({ gov: NO_FREE });
        const nf = await restingWithLink(q);
        expect((await view(q)).get(nf.id)!.link).toBeUndefined();
        expect((await refusal(r.linkStart(q.id, nf.id, REPO_LINK, null))).code).toBe("link-not-offered");
        expect((await refusal(r.linkStart(q.id, nf.id, REPO_LINK, null))).message).toBe(FIND_LINK_TEXT.notOffered);
        expect((await entryOf(q, nf.id))!.state).toBe("no-open-copy");
        // Free copies allowed and the library's method forbidden: offered (the method asked is free_copy).
        const fo = await project({ gov: FREE_ONLY });
        const fe = await restingWithLink(fo);
        const fv = (await view(fo)).get(fe.id)!;
        expect([fv.chance, fv.link]).toEqual([undefined, true]);
        // The rules would not keep the file (a legal basis needed and none): none.
        const ident = (basis: boolean) => `identifiability:\n  containsIdentifiable: true\n  pseudonymizeFileNames: false\nencryption:\n  atRest: optional\nconsent:\n  requireLegalBasis: ${basis}\nprocessing:\n  metadata_lookup: [crossref, openalex]\n`;
        const lb = await project({ gov: ident(false) });
        const le = await restingWithLink(lb, RESTING[0]!, await record(lb, { identifiable: true }));
        expect((await view(lb)).get(le.id)!.link).toBe(true);
        const { sha256 } = await repo.getGovernance(lb.id);
        await repo.setGovernance(lb.id, ident(true), { baseSha256: sha256 });
        expect((await view(lb)).get(le.id)!.link).toBeUndefined();
        expect((await refusal(r.linkStart(lb.id, le.id, REPO_LINK, null))).code).toBe("link-not-offered");
      });

      it("the start: only one of THAT entry's own links as the service gives them now, compared as parsed addresses; the link returned as the service holds it, with a ticket", async () => {
        const p = await project();
        const e = await restingWithLink(p, RESTING[3]!);
        const other = await restingWithLink(p, RESTING[0]!, await record(p, { doi: "10.5555/ao.f18c.other" }));
        const r = runner();
        const n = changes.length;
        // Not one of its places: another entry's link, a made-up address, the same with another path, not https, a user
        // name, over the links' bound, not text; the catalogue's link while the settings give none. Nothing changes.
        for (const bad of [
          "https://doi.org/10.5555/ao.f18c.other",
          "https://repository.zorblatt-f18c.example.edu/bitstream/1/other.pdf",
          "https://evil.example.org/zorblatt.pdf",
          REPO_LINK.replace("https:", "http:"),
          REPO_LINK.replace("https://", "https://user:pw@"),
          `${REPO_KEPT}?${"a".repeat(2100)}`,
          "not an address",
          42,
          `https://catalogue.zorblatt-f18c.example.edu/search?q=${encodeURIComponent(`${ZORBLATT.title} ${ZORBLATT.family}`)}`,
        ]) {
          const err = await refusal(r.linkStart(p.id, e.id, bad as string, null));
          expect(err.code, String(bad)).toBe("not-a-place");
          expect(err.message).toBe(FIND_LINK_TEXT.notAPlace);
          expect(err.message).not.toContain("zorblatt");
        }
        expect((await entryOf(p, e.id))!.state).toBe("record-complete");
        expect(changes.length).toBe(n);
        // Its own link, written as another spelling of the same address: the service's own spelling comes back.
        const offered = new URL(REPO_LINK).href;
        const got = await r.linkStart(p.id, e.id, REPO_LINK.replace("repository.zorblatt-f18c", "REPOSITORY.Zorblatt-F18c"), null);
        expect(got.url).toBe(offered);
        expect(got.ticket).toMatch(/^[0-9a-f]{32}$/u);
        const w = (await entryOf(p, e.id))!;
        expect(w.state).toBe("waiting-sign-in");
        expect(w.returnTo).toEqual({ state: "record-complete", reason: { code: "copy-not-allowed", by: "rules" } });
        expect(w.offers).toEqual(e.offers);
        expect(got.entry).toEqual(w);
        expect(r.windowStartOf(p.id, e.id)).toBe("link");
        expect(r.windowStartOf(p.id, other.id)).toBeNull();
        expect(changes.slice(n)).toEqual([{ projectId: p.id, entryId: e.id, state: "waiting-sign-in" }]);
        // Audited as a start, with the method free_copy and nothing of the address; the notes hold none of it. The queue
        // holds the ticket nowhere (its line keeps the entry's stored links as before, and nothing of which was pressed).
        const audit = await auditText(p);
        expect(audit).toContain('"op":"project.find.library-start"');
        expect(audit).toContain('"method":"free_copy"');
        expect(audit).not.toContain('"method":"library_access"');
        const qfile = await readFile(join(lib.root, p.folder, "find", "queue.jsonl"), "utf8");
        expect(qfile).not.toContain(got.ticket);
        expect(qfile.split("\n").filter(Boolean).every((l) => !l.includes("waiting-sign-in") || Object.keys(JSON.parse(l) as object).every((k) => k !== "url" && k !== "ticket" && k !== "start"))).toBe(true);
        for (const secret of [got.ticket, "repository.zorblatt-f18c", "isAllowed", "doi.org"]) {
          expect(audit).not.toContain(secret);
          expect(notes.join("\n")).not.toContain(secret);
        }
        // The publisher's page and the catalogue's link (with the settings that give it) are its places too.
        await r.libraryCancel(p.id, e.id);
        expect(r.windowStartOf(p.id, e.id)).toBeNull();
        expect((await r.linkStart(p.id, e.id, PUBLISHER, null)).url).toBe(PUBLISHER);
        await r.libraryCancel(p.id, e.id);
        const cat = `https://catalogue.zorblatt-f18c.example.edu/search?q=${encodeURIComponent(`${ZORBLATT.title} ${ZORBLATT.family}`)}`;
        expect((await r.linkStart(p.id, e.id, cat, CATALOGUE)).url).toBe(cat);
        sameRest(await r.libraryCancel(p.id, e.id), RESTING[3]!);
      });

      it("refused like a library start: one ticket for both kinds, the pause, the limit of waiting files, an unknown entry, a read-only library", async () => {
        const p = await project();
        const a = await restingWithLink(p);
        const b = await restingWithLink(p, RESTING[0]!, await record(p, { doi: "10.5555/ao.f18c.b" }));
        const r = runner();
        // Two presses at once, one of each kind: one ticket.
        const both = await Promise.allSettled([r.libraryStart(p.id, b.id, EZ), r.linkStart(p.id, a.id, REPO_LINK, null)]);
        expect(both.map((x) => x.status).sort()).toEqual(["fulfilled", "rejected"]);
        expect(((both.find((x) => x.status === "rejected") as PromiseRejectedResult).reason as FindLibraryRefusedError).code).toBe("busy");
        const libFirst = both[0]!.status === "fulfilled";
        // While a link's ticket is open, a library start is busy too (and the other way round).
        const busy = await refusal(libFirst ? r.linkStart(p.id, a.id, REPO_LINK, null) : r.libraryStart(p.id, b.id, EZ));
        expect([busy.code, busy.message]).toEqual(["busy", FIND_LIBRARY_TEXT.busy]);
        const open = (both.find((x) => x.status === "fulfilled") as PromiseFulfilledResult<{ ticket: string }>).value;
        // The hand-over starts the pause for both kinds.
        expect(r.libraryHandedOver(open.ticket, "window")).not.toBeNull();
        const c = await restingWithLink(p, RESTING[0]!, await record(p, { doi: "10.5555/ao.f18c.c" }));
        const paused = await refusal(r.linkStart(p.id, c.id, REPO_LINK, null));
        expect([paused.code, paused.message]).toEqual(["pause", libraryReadyIn(20)]);
        timers.now += LIBRARY_PAUSE_MS;
        // An unknown entry.
        await expect(r.linkStart(p.id, newId(), REPO_LINK, null)).rejects.toBeInstanceOf(NotFoundError);
        // The limit of waiting files.
        const q = await project();
        const f = await restingWithLink(q);
        await fillHeld(q, FIND_HELD_MAX);
        const full = await refusal(r.linkStart(q.id, f.id, REPO_LINK, null));
        expect([full.code, full.message]).toEqual(["held-full", FIND_LIBRARY_TEXT.heldFull]);
        expect((await entryOf(q, f.id))!.state).toBe("no-open-copy");
      });

      it("the ways back: cancel, the ticket's end, a lock and a resume — as a library start's", async () => {
        const p = await project();
        const e = await restingWithLink(p, RESTING[2]!);
        const r = runner();
        await r.linkStart(p.id, e.id, REPO_LINK, null);
        sameRest(await r.libraryCancel(p.id, e.id), RESTING[2]!);
        const { ticket } = await r.linkStart(p.id, e.id, REPO_LINK, null);
        timers.advance(LIBRARY_TICKET_MS);
        await until(async () => (await entryOf(p, e.id))!.state !== "waiting-sign-in", "the entry to come back");
        sameRest(await entryOf(p, e.id), RESTING[2]!);
        expect(r.libraryHandedOver(ticket, "window")).toBeNull();
        expect(r.windowStartOf(p.id, e.id)).toBeNull();
        const second = await r.linkStart(p.id, e.id, REPO_LINK, null);
        r.stop(p.id);
        expect(r.libraryHandedOver(second.ticket, "window")).toBeNull();
        r.resume(p.id);
        await until(async () => (await entryOf(p, e.id))!.state !== "waiting-sign-in", "the entry to come back at the resume");
        sameRest(await entryOf(p, e.id), RESTING[2]!);
      });

      it("R345 c: the hand-over — the file waits; its record says free_copy, via the sign-in window, the link without query or fragment, a signed-in session, no service; \"Use this file\" keeps that; the rules are asked for free_copy", async () => {
        // The library's own method forbidden: only free_copy can let the hold and the attach pass.
        const { p, e, r } = await linkHandedOver({ gov: FREE_ONLY });
        expect(r.libraryAddressOf(p.id, e.id)).toBe(REPO_KEPT);
        expect(r.windowStartOf(p.id, e.id)).toBe("link");
        const { file, log } = handedFile(await goodPdf());
        await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", REPO_KEPT, file);
        expect(log.took).toBe(1);
        expect((await entryOf(p, e.id))!).toMatchObject({ state: "needs-check", reason: { code: "file-looks-right" } });
        expect(r.windowStartOf(p.id, e.id)).toBeNull();
        const [rev] = await reviewsOf(p);
        const acquired = rev!.heldFile!.acquired;
        expect(acquired).toEqual({ method: "free_copy", via: "sign-in-window", address: REPO_KEPT, at: expect.any(String), tool: { name: FIND_TOOL, version: expect.any(String) }, access: "signed-in-session" });
        expect(acquired).not.toHaveProperty("service");
        expect((await repo.getSource(p.id, e.sourceId!)).assets).toEqual([]);
        expect(await auditText(p)).toContain('"method":"free_copy"');
        await r.resolveHeld(p.id, rev!.id, "attach");
        const a = (await repo.getSource(p.id, e.sourceId!)).assets.find((x) => x.role === "original")!;
        expect(a.acquired).toMatchObject({ method: "free_copy", via: "sign-in-window", address: REPO_KEPT, access: "signed-in-session", check: { result: "match", by: "title" } });
        expect(a.acquired).not.toHaveProperty("service");
        expect((await entryOf(p, e.id))!.state).toBe("in-library");
        const audit = await auditText(p);
        expect(audit).not.toContain("library_access");
        expect(audit).not.toContain("repository.zorblatt-f18c");
      });

      it("R345 c: the rules changed between the start and the hand-over — not kept; the view says so for a link's file (and a library's file says nothing of a link)", async () => {
        const { p, e, r } = await linkHandedOver();
        const g = await repo.getGovernance(p.id);
        await repo.setGovernance(p.id, NO_FREE, { baseSha256: g.sha256, reason: "test" });
        await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", REPO_KEPT, handedFile(await goodPdf()).file);
        expect(await reviewsOf(p)).toEqual([]);
        expect((await entryOf(p, e.id))!.state).toBe("no-open-copy");
        const v = (await r.libraryChances(p.id, (await queue(p)).values(), EZ)).get(e.id)!;
        expect([v.lastFile, v.lastFileFrom]).toEqual(["rules-method", "link"]);
        // A file through the library carries no `lastFileFrom`.
        const h = await handedOver();
        await h.r.acceptLibraryFile(h.p.id, h.e.id, INBOX_PATH, "sign-in-window", KEPT, handedFile(Buffer.from("not a pdf")).file);
        const lv = (await h.r.libraryChances(h.p.id, (await queue(h.p)).values(), EZ)).get(h.e.id)!;
        expect(lv.lastFile).toBe("not-pdf");
        expect(lv).not.toHaveProperty("lastFileFrom");
        // A link's file that is not a PDF: said for the link; the entry back where it was.
        timers.now += LIBRARY_PAUSE_MS;
        const q = await project();
        const f = await restingWithLink(q);
        const got = await h.r.linkStart(q.id, f.id, REPO_LINK, null);
        expect(h.r.libraryHandedOver(got.ticket, "window")).not.toBeNull();
        await h.r.acceptLibraryFile(q.id, f.id, INBOX_PATH, "sign-in-window", REPO_KEPT, handedFile(Buffer.from("<html>sign in</html>")).file);
        sameRest(await entryOf(q, f.id), RESTING[0]!);
        const fv = (await h.r.libraryChances(q.id, (await queue(q)).values(), null)).get(f.id)!;
        expect([fv.lastFile, fv.lastFileFrom]).toEqual(["not-pdf", "link"]);
      });

      it("an address other than the link kept is refused at the hand-over; nothing of the link in the audit, notes or events", async () => {
        const { p, e, r, got } = await linkHandedOver();
        const b = handedFile(await goodPdf());
        await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", REPO_LINK, b.file);
        expect(b.log.took).toBe(0);
        expect(await reviewsOf(p)).toEqual([]);
        const seen = [await auditText(p), notes.join("\n"), JSON.stringify(changes)].join("\n");
        for (const s of ["repository.zorblatt-f18c", "isAllowed", got.ticket]) expect(seen).not.toContain(s);
      });
    });

    describe("F20a (R348): the library's start in the researcher's own browser", () => {
      /** The tab's address as the extension gives it: a query and a fragment the record must not keep. */
      const TAB = "https://pdfs.publisher-f20a.example.com/content/zorblatt.pdf?token=s3cr3t-f20a#page=3";
      const TAB_KEPT = "https://pdfs.publisher-f20a.example.com/content/zorblatt.pdf";
      /** A resting entry started in the browser and handed over through the seam as the browser's. */
      async function browserHandedOver(o: { gov?: string; rest?: Rest } = {}) {
        const p = await project({ gov: o.gov ?? NO_FREE });
        const e = await resting(p, o.rest ?? RESTING[0]!);
        const r = runner();
        const got = await r.browserStart(p.id, e.id, EZ);
        expect(r.libraryHandedOver(got.ticket, "browser")).toEqual({ projectId: p.id, entryId: e.id });
        return { p, e, r, got };
      }

      it("R348 b: a third entry point into the one start — the same waiting state, returnTo, governed change and audit; the library's address and a ticket kept as the browser's", async () => {
        const p = await project();
        const e = await resting(p, RESTING[3]!);
        const r = runner();
        const n = changes.length;
        const got = await r.browserStart(p.id, e.id, EZ);
        expect(got.url).toBe(`${EZ.base}https://doi.org/${DOI}`);
        expect(got.ticket).toMatch(/^[0-9a-f]{32}$/u);
        const w = (await entryOf(p, e.id))!;
        expect(w.state).toBe("waiting-sign-in");
        expect(w.reason).toBeUndefined();
        expect(w.returnTo).toEqual({ state: "record-complete", reason: { code: "copy-not-allowed", by: "rules" } });
        expect(got.entry).toEqual(w);
        expect(changes.slice(n)).toEqual([{ projectId: p.id, entryId: e.id, state: "waiting-sign-in" }]);
        // Where it waits (memory only): the browser. A browser start is a library start: windowStartOf says "library".
        expect(r.waitingIn(p.id, e.id)).toBe("browser");
        expect(r.windowStartOf(p.id, e.id)).toBe("library");
        expect(r.browserTicketWaits(got.ticket)).toBe(true);
        expect(r.browserWaiting()).toEqual({ ticket: got.ticket, projectId: p.id, entryId: e.id, title: ZORBLATT.title });
        const audit = await auditText(p);
        expect(audit).toContain('"op":"project.find.library-start"');
        expect(audit).toContain('"method":"library_access"');
        for (const secret of [got.ticket, "ezproxy", "lib-f15", DOI, "browser"]) expect(audit).not.toContain(secret);
        const qfile = await readFile(join(lib.root, p.folder, "find", "queue.jsonl"), "utf8");
        for (const secret of [got.ticket, "ezproxy", "browser"]) expect(qfile).not.toContain(secret);
        for (const secret of [got.ticket, "lib-f15", DOI]) expect(notes.join("\n")).not.toContain(secret);
        // A window's start says "window", and the browser's list is then empty.
        await r.libraryCancel(p.id, e.id);
        expect([r.waitingIn(p.id, e.id), r.browserWaiting(), r.browserTicketWaits(got.ticket)]).toEqual([null, null, false]);
        const win = await r.libraryStart(p.id, e.id, EZ);
        expect(r.waitingIn(p.id, e.id)).toBe("window");
        expect(r.browserWaiting()).toBeNull();
        expect(r.browserTicketWaits(win.ticket)).toBe(false);
        expect(r.waitingIn(p.id, newId())).toBeNull();
      });

      it("R348 b: refused exactly as the library's start — one ticket for every kind, the pause, the limit, not offered, no library, an unknown entry", async () => {
        const p = await project({ gov: NO_FREE });
        const a = await resting(p, RESTING[0]!);
        const b = await resting(p, RESTING[0]!, await record(p, { doi: "10.5555/ao.f20a.b" }));
        const r = runner();
        // Two presses at once, a browser's and a window's: one ticket, one "busy".
        const both = await Promise.allSettled([r.browserStart(p.id, a.id, EZ), r.libraryStart(p.id, b.id, EZ)]);
        expect(both.map((x) => x.status).sort()).toEqual(["fulfilled", "rejected"]);
        expect(((both.find((x) => x.status === "rejected") as PromiseRejectedResult).reason as FindLibraryRefusedError).code).toBe("busy");
        const browserFirst = both[0]!.status === "fulfilled";
        const busy = await refusal(browserFirst ? r.libraryStart(p.id, b.id, EZ) : r.browserStart(p.id, a.id, EZ));
        expect([busy.code, busy.message]).toEqual(["busy", FIND_LIBRARY_TEXT.busy]);
        expect(busy.message).toBe("Another work is waiting for its file, in the sign-in window or in your browser. Finish or cancel it first.");
        const open = (both.find((x) => x.status === "fulfilled") as PromiseFulfilledResult<{ ticket: string }>).value;
        // The hand-over (of either kind, at its own side) starts the pause for every kind.
        expect(r.libraryHandedOver(open.ticket, browserFirst ? "browser" : "window")).not.toBeNull();
        const c = await resting(p, RESTING[0]!, await record(p, { doi: "10.5555/ao.f20a.c" }));
        const paused = await refusal(r.browserStart(p.id, c.id, EZ));
        expect([paused.code, paused.message]).toEqual(["pause", libraryReadyIn(20)]);
        timers.now += LIBRARY_PAUSE_MS;
        await expect(r.browserStart(p.id, newId(), EZ)).rejects.toBeInstanceOf(NotFoundError);
        expect((await refusal(r.browserStart(p.id, c.id, null))).code).toBe("no-library");
        const bare = await resting(p, RESTING[0]!, await record(p, { doi: null }));
        expect((await refusal(r.browserStart(p.id, bare.id, EZ))).code).toBe("not-offered");
        const q = await project();
        const f = await resting(q, RESTING[0]!);
        await fillHeld(q, FIND_HELD_MAX);
        const full = await refusal(r.browserStart(q.id, f.id, EZ));
        expect([full.code, full.message]).toEqual(["held-full", FIND_LIBRARY_TEXT.heldFull]);
        for (const x of [c, bare]) expect((await entryOf(p, x.id))!.state).toBe("no-open-copy");
        expect((await entryOf(q, f.id))!.state).toBe("no-open-copy");
      });

      it("R348 c: a ticket serves only where it was opened for — the other side's is answered as a wrong ticket and STAYS open for its own side", async () => {
        const p = await project({ gov: NO_FREE });
        const e = await resting(p, RESTING[0]!);
        const r = runner();
        const got = await r.browserStart(p.id, e.id, EZ);
        // The shell's line with a browser's ticket: null, nothing ended, no pause, the entry not at work.
        expect(r.libraryHandedOver(got.ticket, "window")).toBeNull();
        expect(r.libraryHandedOver(got.ticket, "elsewhere" as never)).toBeNull();
        expect([r.browserTicketWaits(got.ticket), r.waitingIn(p.id, e.id), r.atWork(p.id, e.id)]).toEqual([true, "browser", false]);
        expect(r.libraryAddressOf(p.id, e.id)).toBeNull();
        // Its own side then takes it.
        expect(r.libraryHandedOver(got.ticket, "browser")).toEqual({ projectId: p.id, entryId: e.id });
        expect(r.browserTicketWaits(got.ticket)).toBe(false);
        expect(r.libraryHandedOver(got.ticket, "browser")).toBeNull();
        await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "browser-extension", TAB, handedFile(await goodPdf()).file);
        // The other way round: a window's ticket given to the extension's side.
        timers.now += LIBRARY_PAUSE_MS;
        const f = await resting(p, RESTING[0]!, await record(p, { doi: "10.5555/ao.f20a.w" }));
        const win = await r.libraryStart(p.id, f.id, EZ);
        expect(r.browserTicketWaits(win.ticket)).toBe(false);
        expect(r.libraryHandedOver(win.ticket, "browser")).toBeNull();
        expect(r.waitingIn(p.id, f.id)).toBe("window");
        expect(r.libraryHandedOver(win.ticket, "window")).toEqual({ projectId: p.id, entryId: f.id });
        // A wrong, malformed or used ticket: none waits.
        for (const t of ["0".repeat(32), got.ticket.toUpperCase(), 42, undefined, win.ticket]) expect(r.browserTicketWaits(t)).toBe(false);
      });

      it("R348 b: the ways back are the library start's — cancel, the ticket's end, a lock (nothing listed meanwhile) and its resume, a close", async () => {
        const p = await project({ gov: NO_FREE });
        const e = await resting(p, RESTING[2]!);
        const r = runner();
        await r.browserStart(p.id, e.id, EZ);
        sameRest(await r.libraryCancel(p.id, e.id), RESTING[2]!);
        expect(r.browserWaiting()).toBeNull();
        const { ticket } = await r.browserStart(p.id, e.id, EZ);
        timers.advance(LIBRARY_TICKET_MS);
        await until(async () => (await entryOf(p, e.id))!.state !== "waiting-sign-in", "the entry to come back");
        sameRest(await entryOf(p, e.id), RESTING[2]!);
        expect([r.browserTicketWaits(ticket), r.browserWaiting(), r.libraryHandedOver(ticket, "browser")]).toEqual([false, null, null]);
        // A lock ends the ticket at once: nothing is listed for the browser; the entry comes back at the unlock's resume.
        const second = await r.browserStart(p.id, e.id, EZ);
        r.stop(p.id);
        expect([r.browserWaiting(), r.browserTicketWaits(second.ticket), r.libraryHandedOver(second.ticket, "browser")]).toEqual([null, false, null]);
        r.resume(p.id);
        await until(async () => (await entryOf(p, e.id))!.state !== "waiting-sign-in", "the entry to come back at the resume");
        sameRest(await entryOf(p, e.id), RESTING[2]!);
        // A close ends it too.
        const third = await r.browserStart(p.id, e.id, EZ);
        await r.stopAll();
        expect([r.browserWaiting(), r.browserTicketWaits(third.ticket), r.libraryHandedOver(third.ticket, "browser")]).toEqual([null, false, null]);
      });

      it("R348 f v, g: the browser's file waits — via browser-extension, the TAB's address cleaned, a signed-in session, library_access; the path resolves \"held\"; only \"Use this file\" attaches it", async () => {
        const { p, e, r } = await browserHandedOver();
        expect(r.waitingIn(p.id, e.id)).toBe("browser");
        expect(r.atWork(p.id, e.id)).toBe(true);
        const { file, log } = handedFile(await goodPdf());
        const end = await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "browser-extension", TAB, file);
        expect(end).toEqual({ outcome: "held" });
        expect(log).toEqual({ took: 1, discarded: 0, paths: [INBOX_PATH] });
        expect((await entryOf(p, e.id))!).toMatchObject({ state: "needs-check", reason: { code: "file-looks-right" } });
        expect(r.waitingIn(p.id, e.id)).toBeNull();
        const [rev] = await reviewsOf(p);
        expect(rev!.heldFile!.acquired).toEqual({ method: "library_access", via: "browser-extension", address: TAB_KEPT, at: expect.any(String), tool: { name: FIND_TOOL, version: expect.any(String) }, access: "signed-in-session" });
        // R301: nothing attached before the researcher's decision.
        expect((await repo.getSource(p.id, e.sourceId!)).assets).toEqual([]);
        await r.resolveHeld(p.id, rev!.id, "attach");
        const a = (await repo.getSource(p.id, e.sourceId!)).assets.find((x) => x.role === "original")!;
        expect(a.acquired).toMatchObject({ method: "library_access", via: "browser-extension", address: TAB_KEPT, access: "signed-in-session" });
        const seen = [await auditText(p), notes.join("\n"), JSON.stringify(changes)].join("\n");
        for (const s of ["publisher-f20a", "s3cr3t-f20a", ZORBLATT.title]) expect(seen).not.toContain(s);
      });

      it("R348 f vi: a window's hand-over resolves with its outcome too (held), and its record is unchanged: the kept address, via the sign-in window", async () => {
        const { p, e, r } = await handedOver();
        expect(r.waitingIn(p.id, e.id)).toBe("window");
        const end = await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", KEPT, handedFile(await goodPdf()).file);
        expect(end).toEqual({ outcome: "held" });
        expect((await reviewsOf(p))[0]!.heldFile!.acquired).toMatchObject({ via: "sign-in-window", address: KEPT });
      });

      for (const c of [
        { what: "not a PDF or EPUB", bytes: Buffer.from("<html>sign in</html>"), why: "not-pdf" as const },
        { what: "too large", bytes: null, take: "too-large" as const, why: "too-large" as const },
        { what: "unreadable", bytes: null, take: "unreadable" as const, why: "unreadable" as const },
      ]) {
        it(`R348 f vi, g: a file ${c.what} — "not-kept" (${c.why}); the entry exactly as it was; the view says it came from the browser`, async () => {
          const { p, e, r } = await browserHandedOver();
          const end = await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "browser-extension", TAB, handedFile(c.bytes, c.take ? { why: c.take } : {}).file);
          expect(end).toEqual({ outcome: "not-kept", why: c.why });
          sameRest(await entryOf(p, e.id), RESTING[0]!);
          expect(await reviewsOf(p)).toEqual([]);
          const v = (await r.libraryChances(p.id, (await queue(p)).values(), EZ)).get(e.id)!;
          expect([v.lastFile, v.lastFileFrom]).toEqual([c.why, "browser"]);
        });
      }

      it("R348 g: the rules no longer allow library_access, or keeping the file — \"not-kept\" with the rules' cause", async () => {
        const { p, e, r } = await browserHandedOver({ gov: GOV() });
        const g = await repo.getGovernance(p.id);
        await repo.setGovernance(p.id, GOV("acquireMethods: [reference_lookup, free_copy]"), { baseSha256: g.sha256, reason: "test" });
        expect(await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "browser-extension", TAB, handedFile(await goodPdf()).file)).toEqual({ outcome: "not-kept", why: "rules-method" });
        expect((await r.libraryChances(p.id, (await queue(p)).values(), EZ)).get(e.id)!.lastFileFrom).toBe("browser");
      });

      it("R348 f vi: \"gone\" — the entry removed, its record deleted, the record gained a file, the project locked, the runner closed", async () => {
        {
          const { p, e, r } = await browserHandedOver();
          const d = deferred();
          const done = r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "browser-extension", TAB, handedFile(await goodPdf(), { gate: d.gate }).file);
          await r.remove(p.id, e.id);
          d.open();
          expect(await done).toEqual({ outcome: "gone" });
        }
        {
          const { p, e, r } = await browserHandedOver();
          const d = deferred();
          const done = r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "browser-extension", TAB, handedFile(await goodPdf(), { gate: d.gate }).file);
          await repo.deleteSource(p.id, e.sourceId!);
          d.open();
          expect(await done).toEqual({ outcome: "gone" });
        }
        {
          const { p, e, r } = await browserHandedOver();
          const mine = join(tmp, "f20a-mine.pdf");
          await writeFile(mine, await buildPdf({ title: "Mine", lines: ["Mine"] }));
          await addCapturedOriginal(repo, p.id, e.sourceId!, { fromPath: mine, kind: "pdf", ext: "pdf", mime: "application/pdf", label: "mine" }, "manual_upload");
          expect(await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "browser-extension", TAB, handedFile(await goodPdf()).file)).toEqual({ outcome: "gone" });
          expect((await entryOf(p, e.id))!.state).toBe("in-library");
        }
        {
          const { p, e, r } = await browserHandedOver();
          const d = deferred();
          const done = r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "browser-extension", TAB, handedFile(await goodPdf(), { gate: d.gate }).file);
          r.stop(p.id);
          d.open();
          expect(await done).toEqual({ outcome: "gone" });
          expect((await entryOf(p, e.id))!.state).toBe("waiting-sign-in");
        }
        {
          const { p, e, r } = await browserHandedOver();
          await r.stopAll();
          const { file, log } = handedFile(await goodPdf());
          expect(await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "browser-extension", TAB, file)).toEqual({ outcome: "gone" });
          expect(log).toEqual({ took: 0, discarded: 1, paths: [INBOX_PATH] });
        }
      });

      it("R353 d: endBrowserWait — a browser's wait returns exactly as by Cancel (its ticket ends, the label goes, the same change and audit); a window's wait and a file being taken are untouched", async () => {
        const opsOf = async (p: Project) => [...(await auditText(p)).matchAll(/"op":"([^"]+)"/gu)].map((m) => m[1]);
        const p = await project({ gov: NO_FREE });
        const e = await resting(p, RESTING[2]!);
        const r = runner();
        // Cancel, for comparison: what it writes, says and audits.
        await r.browserStart(p.id, e.id, EZ);
        let ops = (await opsOf(p)).length;
        let n = changes.length;
        sameRest(await r.libraryCancel(p.id, e.id), RESTING[2]!);
        const byCancel = { ops: (await opsOf(p)).slice(ops), changes: changes.slice(n) };
        // The same by endBrowserWait: the ticket ends at once (before anything is written), the entry back at its rest.
        const got = await r.browserStart(p.id, e.id, EZ);
        ops = (await opsOf(p)).length;
        n = changes.length;
        const ending = r.endBrowserWait();
        expect([r.browserWaiting(), r.browserTicketWaits(got.ticket), r.waitingIn(p.id, e.id)]).toEqual([null, false, null]);
        const back = await ending;
        sameRest(back!, RESTING[2]!);
        sameRest(await entryOf(p, e.id), RESTING[2]!);
        expect({ ops: (await opsOf(p)).slice(ops), changes: changes.slice(n) }).toEqual(byCancel);
        expect(r.libraryHandedOver(got.ticket, "browser")).toBeNull();
        // Nothing waiting in the browser: nothing happens.
        expect(await r.endBrowserWait()).toBeNull();
        // A window's wait is never touched.
        const win = await r.libraryStart(p.id, e.id, EZ);
        expect(await r.endBrowserWait()).toBeNull();
        expect([r.waitingIn(p.id, e.id), (await entryOf(p, e.id))!.state]).toEqual(["window", "waiting-sign-in"]);
        expect(r.libraryHandedOver(win.ticket, "window")).toEqual({ projectId: p.id, entryId: e.id });
        await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", KEPT, handedFile(await goodPdf()).file);
        // A browser's file already handed over (being taken): no ticket is open; its path goes on to its end.
        timers.now += LIBRARY_PAUSE_MS;
        const { p: q, e: f, r: r2 } = await browserHandedOver();
        expect(await r2.endBrowserWait()).toBeNull();
        expect(await r2.acceptLibraryFile(q.id, f.id, INBOX_PATH, "browser-extension", TAB, handedFile(await goodPdf()).file)).toEqual({ outcome: "held" });
      });

      it("R353 d: endBrowserWait when the entry cannot be written (its project stopped by a lock meanwhile): the ticket ends all the same; the entry comes back at the resume", async () => {
        const p = await project({ gov: NO_FREE });
        const e = await resting(p, RESTING[0]!);
        const r = runner();
        const got = await r.browserStart(p.id, e.id, EZ);
        const ending = r.endBrowserWait();
        // The lock lands before the write's turn: nothing is written, and the ending says so.
        r.stop(p.id);
        await expect(ending).rejects.toBeInstanceOf(FindProjectStoppedError);
        expect([r.browserWaiting(), r.browserTicketWaits(got.ticket), r.libraryHandedOver(got.ticket, "browser")]).toEqual([null, false, null]);
        expect((await entryOf(p, e.id))!.state).toBe("waiting-sign-in");
        r.resume(p.id);
        await until(async () => (await entryOf(p, e.id))!.state !== "waiting-sign-in", "the entry to come back at the resume");
        sameRest(await entryOf(p, e.id), RESTING[0]!);
      });

      it("the side and the address are checked again at the hand-over: a browser's hand-over as the window's (or the other way), or a tab address that is not https without user info, is not read (unreadable)", async () => {
        {
          const { p, e, r } = await browserHandedOver();
          const { file, log } = handedFile(await goodPdf());
          expect(await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "sign-in-window", KEPT, file)).toEqual({ outcome: "not-kept", why: "unreadable" });
          expect(log.took).toBe(0);
          expect(log.discarded).toBe(1);
        }
        {
          const { p, e, r } = await handedOver();
          const { file, log } = handedFile(await goodPdf());
          expect(await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "browser-extension", TAB, file)).toEqual({ outcome: "not-kept", why: "unreadable" });
          expect(log.took).toBe(0);
          // A window's file says nothing of the browser.
          expect((await r.libraryChances(p.id, (await queue(p)).values(), EZ)).get(e.id)!).not.toHaveProperty("lastFileFrom");
        }
        for (const bad of ["http://pdfs.publisher-f20a.example.com/a.pdf", "https://reader:pw@pdfs.publisher-f20a.example.com/a.pdf", "not an address", "", `https://pdfs.publisher-f20a.example.com/${"a".repeat(2100)}`]) {
          timers.now += LIBRARY_PAUSE_MS;
          const { p, e, r } = await browserHandedOver();
          const { file, log } = handedFile(await goodPdf());
          expect(await r.acceptLibraryFile(p.id, e.id, INBOX_PATH, "browser-extension", bad, file), bad.slice(0, 40)).toEqual({ outcome: "not-kept", why: "unreadable" });
          expect(log.took).toBe(0);
          expect(await reviewsOf(p)).toEqual([]);
        }
      });
    });
  });
});
