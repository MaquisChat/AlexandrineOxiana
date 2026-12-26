/**
 * Decision 31 (c), "Look up again" (R566 3, 4, 5, 8; R577 4): the service's automatic pass and the researcher's route.
 *  - The pass runs once after an opening, at an unlock and on a quiet timer; it takes the due entries one after another
 *    (never in parallel), at most LOOK_UP_AGAIN_PASS_MAX per pass, leaves a service alone once it asks to wait again,
 *    never takes a lookup that failed outright, and sends and writes nothing once the library begins to close.
 *  - `POST /review/:itemId/look-up-again` asks at once when it may, says "not yet" (sending nothing) before the service's
 *    named time, and is refused as the other review routes refuse.
 *  - The queue's entry carries `lookUp` (state, tries, whether the act may send now, its time) with no title and no
 *    identifier in it.
 * Every request is answered by a MockAgent that refuses the network; the service's clock is the test's.
 */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { LIBRARY_CLOSED_TEXT, LOOKUP_WAITING_TEXT, LOOK_UP_AGAIN_TEXT } from "@ao/shared";
import { HttpClient, LOOK_SEND_OP, LOOK_UP_AGAIN_OP, deviceDeps, lookUpAgain as engineLookUpAgain, type Deps } from "@ao/library";
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher, type Dispatcher } from "../../../packages/library/node_modules/undici/index.js";
// Package-internal: an entry's lookup written as an earlier build would have (a lookup that failed outright).
import { importChange, projectReviewEntries } from "../../../packages/library/src/repo/repo.js";
import { storeRequest } from "../../../packages/library/src/repo/sources.js";
import type { ReviewEntry } from "../../../packages/library/src/repo/review.js";
import { FIXTURE_DOI, buildDoiPdf, buildPdf } from "../../../tests/fixtures/generate.mjs";
import { FolderGrants } from "./folder-grants.js";
import { createService, type LibraryService, type ServiceOptions } from "./server.js";
import { LOOK_UP_AGAIN_PASS_MAX } from "./state.js";

const TOKEN = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const auth = { authorization: `Bearer ${TOKEN}` };
const EXT = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
const PASS = "correct horse battery staple";
/** Lookups allowed: the file's title is searched at OpenAlex. */
const LOOKUP_GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
`;
const NO_LOOKUP_GOV = `${LOOKUP_GOV}processing:
  metadata_lookup: []
`;
const SEARCH = readFileSync(join(import.meta.dirname, "../../../packages/library/tests/fixtures/lookup/openalex-search.json"), "utf8");
const MIN = 60_000;

type Answer = { statusCode: number; data?: string; headers?: Record<string, string> };
const WAIT_60: Answer = { statusCode: 429, data: "slow down", headers: { "retry-after": "60" } };
/**
 * Asked to wait again, for an hour. The lookup client keeps its own (real) clock, while the service's clock here runs
 * minutes ahead of it: an hour's wait is still ahead of the service's "now".
 */
const WAIT_HOUR: Answer = { statusCode: 429, data: "slow down", headers: { "retry-after": "3600" } };
const NO_RESULTS: Answer = { statusCode: 200, data: JSON.stringify({ results: [] }) };
const FOUND: Answer = { statusCode: 200, data: SEARCH };

let tmp: string;
let deps: Deps;
let svc: LibraryService | undefined;
let agent: MockAgent;
let previous: Dispatcher;
/** The service's clock (the entries' times and the pass's "now"); the lookup client keeps its own (real) clock. */
let clock: number;
/** Every request sent, as `host search-or-path`, in order. */
let sent: string[];
/** What every host answers now. */
let answer: (host: string, path: string) => Answer;

async function start(over: Partial<ServiceOptions> = {}): Promise<LibraryService> {
  svc = await createService({ token: TOKEN, deps, worker: null, logLevel: "silent", now: () => new Date(clock), ...over });
  return svc;
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-look-again-svc-"));
  deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
  clock = Date.now();
  sent = [];
  answer = () => WAIT_60;
  agent = new MockAgent();
  agent.disableNetConnect();
  for (const origin of ["https://api.openalex.org", "https://api.crossref.org", "https://openlibrary.org"]) {
    const host = new URL(origin).hostname;
    agent
      .get(origin)
      .intercept({ path: () => true, method: "GET" })
      .reply((req) => {
        const search = new URLSearchParams(req.path.split("?")[1] ?? "").get("search");
        sent.push(`${host} ${search ?? req.path}`);
        const a = answer(host, req.path);
        return { statusCode: a.statusCode, data: a.data ?? "", responseOptions: { headers: { "content-type": "application/json", ...(a.headers ?? {}) } } };
      })
      .persist();
  }
  previous = getGlobalDispatcher();
  setGlobalDispatcher(agent);
});
afterEach(async () => {
  await svc?.close();
  svc = undefined;
  setGlobalDispatcher(previous);
  await agent.close();
  await rm(tmp, { recursive: true, force: true });
});

type Inject = { method?: "GET" | "POST" | "PUT"; url: string; body?: unknown; headers?: Record<string, string> };
async function call(r: Inject) {
  const res = await svc!.app.inject({
    method: r.method ?? "GET",
    url: r.url,
    headers: { ...(r.headers ?? auth), ...(r.body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(r.body !== undefined ? { payload: JSON.stringify(r.body) } : {}),
  });
  let json: any;
  try {
    json = res.json();
  } catch {
    json = undefined;
  }
  return { status: res.statusCode, json, body: res.body };
}

const titleOf = (i: number) => `Harbour ledger number ${String(i).padStart(2, "0")}`;

async function pdf(name: string, data: Buffer | Promise<Buffer>): Promise<string> {
  const p = join(tmp, "Desktop", name);
  await mkdir(dirname(p), { recursive: true });
  await writeFile(p, await data);
  return p;
}

interface Lib {
  path: string;
  pid: string;
  folder: string;
  /** The waiting entries' sources, oldest first. */
  sources: string[];
}

/**
 * A library whose project holds `n` files attached while OpenAlex asked to wait (decision 31 b): each a review entry
 * reading "Waiting for lookup service response.". One request is sent (the first; the client then holds the service).
 * Each attach a second apart on the service's clock, so their order is known.
 */
async function libraryWithWaiting(n: number, o: { gov?: string; encrypted?: boolean; files?: Array<() => Promise<Buffer>> } = {}): Promise<Lib> {
  const path = join(tmp, "Lib");
  expect((await call({ method: "POST", url: "/libraries", body: { path, name: "Lib" } })).status).toBe(200);
  const p = await call({ method: "POST", url: "/projects", body: { name: "Study", governanceYaml: o.gov ?? LOOKUP_GOV, encryption: o.encrypted ? { enabled: true, passphrase: PASS } : { enabled: false } } });
  expect(p.status, p.body).toBe(200);
  const pid = p.json.project.id as string;
  answer = () => WAIT_60;
  const sources: string[] = [];
  const files = o.files ?? Array.from({ length: n }, (_, i) => () => buildPdf({ title: titleOf(i + 1), author: "Ana Souza", lines: [`${titleOf(i + 1)}.`] }));
  for (const [i, f] of files.entries()) {
    clock += 1000;
    const att = await call({ method: "POST", url: `/projects/${pid}/attach`, body: { paths: [await pdf(`f${i}.pdf`, f())] } });
    expect(att.status, att.body).toBe(200);
    expect(att.json.items[0]).toMatchObject({ outcome: "needs-review", reason: LOOKUP_WAITING_TEXT });
    sources.push(att.json.items[0].sourceId as string);
  }
  await svc!.state.idle();
  sent = [];
  return { path, pid, folder: p.json.project.folder as string, sources };
}

/** Closes and opens the library again (a fresh lookup client: nothing held in memory), the clock moved on by `ms`. */
async function reopen(lib: Lib, ms: number) {
  expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
  clock += ms;
  const r = await call({ method: "POST", url: "/libraries/open", body: { path: lib.path } });
  expect(r.status, r.body).toBe(200);
  return r;
}

async function queue(pid: string): Promise<any[]> {
  const q = await call({ url: `/projects/${pid}/review` });
  expect(q.status, q.body).toBe(200);
  return q.json.items as any[];
}
const bySource = (items: any[], sid: string) => items.find((e) => e.sourceId === sid);

async function storedEntries(pid: string): Promise<ReviewEntry[]> {
  return projectReviewEntries(svc!.state.session!.repo, pid);
}

/** Rewrites an entry as an earlier change would have written it (a governed change of the test's own). */
async function patchEntry(pid: string, sourceId: string, f: (e: ReviewEntry) => Partial<ReviewEntry>): Promise<void> {
  const repo = svc!.state.session!.repo;
  const e = (await storedEntries(pid)).find((x) => x.sourceId === sourceId && x.status === "pending")!;
  const sf = await repo.getSource(pid, sourceId);
  await importChange(repo, pid, storeRequest(sf.source.provenance), async (ops) => ops.updateReview({ ...e, ...f(e) }), { op: "test.patch" });
}

/**
 * The look-up ops of the project's audit log, in order, with the entry each names. Consecutive lines of the same op for
 * the same entry are one step: the send may be audited as one line per service asked (R585 M8).
 */
async function lookUpAudit(pid: string): Promise<Array<{ op: string; entry: string; by: string }>> {
  const { events } = await svc!.state.session!.repo.readAudit(pid);
  const steps = [...events]
    .sort((a, b) => a.seq - b.seq)
    .filter((e) => e.details?.op === LOOK_SEND_OP || e.details?.op === LOOK_UP_AGAIN_OP)
    .map((e) => ({ op: e.details!.op as string, entry: e.details!.reviewEntry as string, by: e.details!.by as string }));
  return steps.filter((x, i) => i === 0 || x.op !== steps[i - 1]!.op || x.entry !== steps[i - 1]!.entry);
}

/** Every file under `root` with its bytes' digest: equal snapshots mean nothing was written in between. */
async function snapshot(root: string, base = ""): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(join(root, base), { withFileTypes: true })) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(`${rel}/`, ...(await snapshot(root, rel)));
    else out.push(`${rel} ${createHash("sha256").update(await readFile(join(root, rel))).digest("hex")}`);
  }
  return out.sort();
}
const reviewFile = (lib: Lib) => readFile(join(lib.path, lib.folder, "review", "pending.jsonl"));

const lookUpAgain = (pid: string, itemId: string, headers?: Record<string, string>) =>
  call({ method: "POST", url: `/review/${itemId}/look-up-again`, body: { projectId: pid }, ...(headers ? { headers } : {}) });

// ---- the automatic pass ----------------------------------------------------------------

describe("the automatic pass (R566 3, R577 i)", () => {
  it("runs once after an opening, without delaying its answer: the due entries are looked up oldest first, one after another", async () => {
    await start();
    const lib = await libraryWithWaiting(3);
    answer = () => NO_RESULTS;
    await reopen(lib, 16 * MIN);
    await svc!.state.idle();
    // One request per entry, in the order the files came in.
    expect(sent).toEqual([1, 2, 3].map((i) => `api.openalex.org ${titleOf(i)} Souza`));
    // Strictly one after another: each entry's send is audited, then its result written, before the next is sent.
    const entries = await storedEntries(lib.pid);
    const ids = lib.sources.map((sid) => entries.find((e) => e.sourceId === sid)!.id);
    expect(await lookUpAudit(lib.pid)).toEqual(ids.flatMap((id) => [{ op: LOOK_SEND_OP, entry: id, by: "automatic" }, { op: LOOK_UP_AGAIN_OP, entry: id, by: "automatic" }]));
    // Nothing of the record changed: what was found is only the entry's (here nothing, said in its reasons).
    for (const sid of lib.sources) {
      const e = bySource(await queue(lib.pid), sid);
      expect(e.reasons[0]).toBe(LOOK_UP_AGAIN_TEXT.nothing);
      expect(e.lookUp).toEqual({ state: "nothing", tries: 1, canLookUpNow: false });
    }
  });

  it("idle() waits for the pass", async () => {
    await start();
    const lib = await libraryWithWaiting(1);
    answer = () => NO_RESULTS;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let reached!: () => void;
    const atGate = new Promise<void>((r) => (reached = r));
    const orig = HttpClient.prototype.getJson;
    HttpClient.prototype.getJson = async function (this: HttpClient, ...a: Parameters<HttpClient["getJson"]>) {
      reached();
      await gate;
      return orig.apply(this, a);
    } as HttpClient["getJson"];
    try {
      await reopen(lib, 16 * MIN);
      await atGate;
      let idle = false;
      const waiting = svc!.state.idle().then(() => (idle = true));
      for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
      expect(idle).toBe(false);
      expect(svc!.state.workKinds()).toContain("lookup-again");
      release();
      await waiting;
      expect(sent).toHaveLength(1);
      expect(svc!.state.workKinds()).not.toContain("lookup-again");
    } finally {
      HttpClient.prototype.getJson = orig;
      release();
    }
  });

  it(`takes at most ${LOOK_UP_AGAIN_PASS_MAX} entries in one pass; the next pass takes the rest`, async () => {
    expect(LOOK_UP_AGAIN_PASS_MAX).toBe(20);
    await start();
    const lib = await libraryWithWaiting(LOOK_UP_AGAIN_PASS_MAX + 2);
    answer = () => NO_RESULTS;
    await reopen(lib, 16 * MIN);
    await svc!.state.idle();
    expect(sent).toEqual(Array.from({ length: LOOK_UP_AGAIN_PASS_MAX }, (_, i) => `api.openalex.org ${titleOf(i + 1)} Souza`));
    await svc!.state.runLookUpAgain();
    expect(sent.slice(LOOK_UP_AGAIN_PASS_MAX)).toEqual([`api.openalex.org ${titleOf(LOOK_UP_AGAIN_PASS_MAX + 1)} Souza`, `api.openalex.org ${titleOf(LOOK_UP_AGAIN_PASS_MAX + 2)} Souza`]);
  });

  it("a service that asks to wait again is left alone for the rest of the pass (R566 5, R411)", async () => {
    await start();
    const lib = await libraryWithWaiting(3);
    answer = () => WAIT_HOUR;
    await reopen(lib, 16 * MIN);
    await svc!.state.idle();
    expect(sent).toEqual([`api.openalex.org ${titleOf(1)} Souza`]);
    const items = await queue(lib.pid);
    // The first was tried (one try, still waiting); the others were not asked and are as they were.
    expect(bySource(items, lib.sources[0]!).lookUp).toMatchObject({ state: "waiting", tries: 1, canLookUpNow: false, notBefore: expect.any(String) });
    for (const sid of lib.sources.slice(1)) expect(bySource(items, sid).lookUp).toMatchObject({ state: "waiting", tries: 0 });
    expect((await lookUpAudit(lib.pid)).filter((a) => a.op === LOOK_SEND_OP)).toHaveLength(1);
  });

  it("a lookup that failed outright is not taken by the pass (R577 iv)", async () => {
    await start();
    const lib = await libraryWithWaiting(1);
    await patchEntry(lib.pid, lib.sources[0]!, (e) => ({ leftOut: e.leftOut!.map(({ notBefore: _n, ...l }) => ({ ...l, why: "failed" as const })) }));
    answer = () => FOUND;
    await reopen(lib, 16 * MIN);
    await svc!.state.idle();
    await svc!.state.runLookUpAgain();
    expect(sent).toEqual([]);
    expect(bySource(await queue(lib.pid), lib.sources[0]!).lookUp).toEqual({ state: "failed", tries: 0, canLookUpNow: true, failed: true });
  });

  it("runs when a locked project is unlocked; nothing is asked while it is locked (R566 4)", async () => {
    await start();
    const lib = await libraryWithWaiting(2, { encrypted: true });
    answer = () => NO_RESULTS;
    await reopen(lib, 16 * MIN);
    await svc!.state.idle();
    expect(sent).toEqual([]);
    const u = await call({ method: "POST", url: `/projects/${lib.pid}/unlock`, body: { secret: PASS } });
    expect(u.status, u.body).toBe(200);
    await svc!.state.idle();
    expect(sent).toEqual([1, 2].map((i) => `api.openalex.org ${titleOf(i)} Souza`));
  });

  it("a read-only library: nothing is asked", async () => {
    await start();
    const lib = await libraryWithWaiting(1);
    expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
    const now = new Date().toISOString();
    await writeFile(join(lib.path, ".lock"), JSON.stringify({ deviceId: "dev-other", hostname: "field-laptop", pid: 4242, openedAt: now, heartbeatAt: now }));
    clock += 16 * MIN;
    answer = () => FOUND;
    const opened = await call({ method: "POST", url: "/libraries/open", body: { path: lib.path } });
    expect(opened.json.mode).toBe("read-only");
    await svc!.state.idle();
    await svc!.state.runLookUpAgain();
    expect(sent).toEqual([]);
    expect(svc!.state.workKinds()).not.toContain("lookup-again");
  });

  it("a project whose rules now allow no lookup: nothing is asked; the entry says so", async () => {
    await start();
    const lib = await libraryWithWaiting(1);
    const g = await call({ url: `/projects/${lib.pid}/governance` });
    const put = await call({ method: "PUT", url: `/projects/${lib.pid}/governance`, body: { yaml: NO_LOOKUP_GOV, baseSha256: g.json.sha256 } });
    expect(put.status, put.body).toBe(200);
    answer = () => FOUND;
    await reopen(lib, 16 * MIN);
    await svc!.state.idle();
    expect(sent).toEqual([]);
    const e = bySource(await queue(lib.pid), lib.sources[0]!);
    expect(e.reasons[0]).toBe(LOOK_UP_AGAIN_TEXT.notAllowed);
    expect(e.lookUp).toMatchObject({ state: "not-allowed", canLookUpNow: true });
  });

  it("on a quiet timer every ten minutes while the library is open; stopped when it closes", async () => {
    await start();
    const lib = await libraryWithWaiting(2);
    answer = () => NO_RESULTS;
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      // Opened a minute later: nothing is due yet (the first wait is fifteen minutes).
      await reopen(lib, MIN);
      await svc!.state.idle();
      expect(sent).toEqual([]);
      clock += 16 * MIN;
      vi.advanceTimersByTime(10 * MIN - 1);
      await svc!.state.idle();
      expect(sent).toEqual([]);
      vi.advanceTimersByTime(1);
      await svc!.state.idle();
      expect(sent).toEqual([1, 2].map((i) => `api.openalex.org ${titleOf(i)} Souza`));
      // Closed: the timer is gone.
      expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      await svc?.close();
      svc = undefined;
      vi.useRealTimers();
    }
  });

  it("the timer's interval is the service's option (lookUpAgainCheckMs)", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      await start({ lookUpAgainCheckMs: 5 * MIN });
      const lib = await libraryWithWaiting(1);
      answer = () => NO_RESULTS;
      // A fresh client (nothing held), a minute on: nothing due at the opening.
      await reopen(lib, MIN);
      await svc!.state.idle();
      expect(sent).toEqual([]);
      clock += 16 * MIN;
      vi.advanceTimersByTime(5 * MIN - 1);
      await svc!.state.idle();
      expect(sent).toEqual([]);
      vi.advanceTimersByTime(1);
      await svc!.state.idle();
      expect(sent).toEqual([`api.openalex.org ${titleOf(1)} Souza`]);
    } finally {
      await svc?.close();
      svc = undefined;
      vi.useRealTimers();
    }
  });

  it("a move holds it back: nothing is asked while the move holds work, and a quiesce stops the timer", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      await start();
      const lib = await libraryWithWaiting(1);
      answer = () => NO_RESULTS;
      clock += 16 * MIN;
      svc!.state.moving = true;
      await svc!.state.runLookUpAgain();
      expect(sent).toEqual([]);
      svc!.state.moving = false;
      await svc!.state.quiesce(svc!.state.session!);
      vi.advanceTimersByTime(60 * MIN);
      await svc!.state.idle();
      expect(sent).toEqual([]);
      void lib;
    } finally {
      await svc?.close();
      svc = undefined;
      vi.useRealTimers();
    }
  });
});

describe("the pass and a close (R546, R247 c)", () => {
  it("once beginClosing has run, nothing is sent or written: 0 requests, the folder byte-identical after close() resolved", async () => {
    await start();
    const lib = await libraryWithWaiting(2);
    answer = () => FOUND;
    // Opened a minute later (nothing due at the opening), then due.
    await reopen(lib, MIN);
    await svc!.state.idle();
    clock += 16 * MIN;
    const s = svc!.state.session!;
    await svc!.state.beginClosing(s);
    const before = await snapshot(lib.path);
    await svc!.state.runLookUpAgain();
    const r = await lookUpAgain(lib.pid, (await storedEntries(lib.pid))[0]!.id);
    expect([r.status, r.json.error]).toEqual([409, { code: "LIBRARY_CLOSED", message: LIBRARY_CLOSED_TEXT }]);
    expect(sent).toEqual([]);
    expect(await snapshot(lib.path)).toEqual(before);
    expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
    const afterClose = await snapshot(lib.path);
    await svc!.state.idle();
    expect(await snapshot(lib.path)).toEqual(afterClose);
    expect(sent).toEqual([]);
  });

  it("a pass under way when the library closes ends without an error and without a half-written entry", async () => {
    await start();
    const lib = await libraryWithWaiting(2);
    const reviewBefore = await reviewFile(lib);
    // The first request stays in the air (its answer is ten minutes away); the close cuts it.
    let arrived!: () => void;
    const asked = new Promise<void>((r) => (arrived = r));
    let n = 0;
    await agent.close();
    agent = new MockAgent();
    agent.disableNetConnect();
    setGlobalDispatcher(agent);
    agent
      .get("https://api.openalex.org")
      .intercept({ path: () => true, method: "GET" })
      .reply(() => {
        n++;
        arrived();
        return { statusCode: 200, data: SEARCH, responseOptions: { headers: { "content-type": "application/json" } } };
      })
      .delay(600_000)
      .persist();
    const warned: string[] = [];
    const log = svc!.app.log;
    const origWarn = log.warn.bind(log);
    (log as unknown as { warn: (...a: unknown[]) => void }).warn = (...a: unknown[]) => {
      warned.push(String(a[1] ?? a[0]));
      origWarn(...(a as [object]));
    };
    await reopen(lib, 16 * MIN);
    await asked;
    const closed = await call({ method: "POST", url: "/libraries/close" });
    expect(closed.status, closed.body).toBe(200);
    const afterClose = await snapshot(lib.path);
    await svc!.state.idle();
    expect(await snapshot(lib.path)).toEqual(afterClose);
    expect(n).toBe(1);
    // The entries are as they were: nothing of the look-up was written (its send's audit line stands alone).
    expect(await reviewFile(lib)).toEqual(reviewBefore);
    expect(warned.filter((w) => /lookup-again/.test(w))).toEqual([]);
  });
});

// ---- the route ----------------------------------------------------------------------------

describe("POST /review/:itemId/look-up-again (R577 iii)", () => {
  it("asks at once when the service's time has passed: the new matches are appended and the entry is answered", async () => {
    await start();
    const lib = await libraryWithWaiting(1);
    // A fresh client, two minutes on: the service's time has passed; the automatic pass's first wait has not.
    await reopen(lib, 2 * MIN);
    await svc!.state.idle();
    expect(sent).toEqual([]);
    const id = bySource(await queue(lib.pid), lib.sources[0]!).id as string;
    answer = () => FOUND;
    const r = await lookUpAgain(lib.pid, id);
    expect(r.status, r.body).toBe(200);
    expect(sent).toEqual([`api.openalex.org ${titleOf(1)} Souza`]);
    expect(r.json.outcome).toEqual({ kind: "found", found: 2 });
    expect(r.json.entry).toMatchObject({ id, sourceId: lib.sources[0], kind: "import", group: "attach" });
    expect(r.json.entry.reasons[0]).toBe(LOOK_UP_AGAIN_TEXT.found);
    expect(r.json.entry.candidates.map((c: { title: string }) => c.title)).toEqual(["Rivers and Memory in Upland Villages", expect.any(String)]);
    // R585 M3 (R592): a researcher's press is never counted as a try.
    expect(r.json.entry.lookUp).toEqual({ state: "found", tries: 0, canLookUpNow: false });
    // The queue lists the same entry, the matches in the same order (accepted by position).
    expect(bySource(await queue(lib.pid), lib.sources[0]!)).toEqual(r.json.entry);
    expect(await lookUpAudit(lib.pid)).toEqual([
      { op: LOOK_SEND_OP, entry: id, by: "researcher" },
      { op: LOOK_UP_AGAIN_OP, entry: id, by: "researcher" },
    ]);
  });

  it('before the service\'s named time: "not yet" with that time, 200, and nothing is sent', async () => {
    await start();
    const lib = await libraryWithWaiting(1);
    const e = bySource(await queue(lib.pid), lib.sources[0]!);
    expect(e.lookUp).toEqual({ state: "waiting", tries: 0, canLookUpNow: false, notBefore: expect.any(String) });
    const r = await lookUpAgain(lib.pid, e.id);
    expect(r.status, r.body).toBe(200);
    expect(r.json.outcome).toEqual({ kind: "not-yet", notBefore: expect.any(String) });
    expect(Date.parse(r.json.outcome.notBefore)).toBeGreaterThan(clock);
    expect(r.json.entry.lookUp).toEqual({ state: "waiting", tries: 0, canLookUpNow: false, notBefore: r.json.outcome.notBefore });
    expect(r.json.entry.reasons[0]).toBe(LOOKUP_WAITING_TEXT);
    expect(sent).toEqual([]);
    expect(await lookUpAudit(lib.pid)).toEqual([]);
  });

  it("nothing found; asked to wait again; not allowed: each said, with the entry", async () => {
    await start();
    const lib = await libraryWithWaiting(2);
    await reopen(lib, 2 * MIN);
    const items = await queue(lib.pid);
    const [a, b] = lib.sources.map((sid) => bySource(items, sid).id as string);
    answer = () => NO_RESULTS;
    const nothing = await lookUpAgain(lib.pid, a!);
    expect([nothing.status, nothing.json.outcome]).toEqual([200, { kind: "nothing" }]);
    expect(nothing.json.entry.reasons[0]).toBe(LOOK_UP_AGAIN_TEXT.nothing);
    answer = () => WAIT_HOUR;
    const wait = await lookUpAgain(lib.pid, b!);
    expect([wait.status, wait.json.outcome]).toEqual([200, { kind: "asked-to-wait", notBefore: expect.any(String) }]);
    // R585 M3 (R592): a researcher's press is never counted as a try.
    expect(wait.json.entry.lookUp).toEqual({ state: "waiting", tries: 0, canLookUpNow: false, notBefore: wait.json.outcome.notBefore });
    expect(sent).toHaveLength(2);
    // A third press at once: the service's time has not come, nothing is sent.
    const again = await lookUpAgain(lib.pid, b!);
    expect([again.status, again.json.outcome.kind]).toEqual([200, "not-yet"]);
    expect(sent).toHaveLength(2);
    // Every lookup of the first has its answer.
    const done = await lookUpAgain(lib.pid, a!);
    expect([done.status, done.json.outcome]).toEqual([200, { kind: "nothing-to-look-up" }]);
    expect(sent).toHaveLength(2);
  });

  it("the rules no longer allow it: not allowed, nothing sent", async () => {
    await start();
    const lib = await libraryWithWaiting(1);
    const g = await call({ url: `/projects/${lib.pid}/governance` });
    expect((await call({ method: "PUT", url: `/projects/${lib.pid}/governance`, body: { yaml: NO_LOOKUP_GOV, baseSha256: g.json.sha256 } })).status).toBe(200);
    await reopen(lib, 2 * MIN);
    const id = bySource(await queue(lib.pid), lib.sources[0]!).id as string;
    const r = await lookUpAgain(lib.pid, id);
    expect([r.status, r.json.outcome]).toEqual([200, { kind: "not-allowed" }]);
    expect(r.json.entry.reasons[0]).toBe(LOOK_UP_AGAIN_TEXT.notAllowed);
    expect(sent).toEqual([]);
  });

  it("a press on a lookup that failed outright asks at once (R577 iv)", async () => {
    await start();
    const lib = await libraryWithWaiting(1);
    await patchEntry(lib.pid, lib.sources[0]!, (e) => ({ leftOut: e.leftOut!.map(({ notBefore: _n, ...l }) => ({ ...l, why: "failed" as const })) }));
    // A fresh client at the same moment: nothing held; the failed lookup has no time to wait for.
    await reopen(lib, 0);
    await svc!.state.idle();
    const e = bySource(await queue(lib.pid), lib.sources[0]!);
    expect(e.lookUp).toEqual({ state: "failed", tries: 0, canLookUpNow: true, failed: true });
    answer = () => FOUND;
    const r = await lookUpAgain(lib.pid, e.id);
    expect([r.status, r.json.outcome]).toEqual([200, { kind: "found", found: 2 }]);
    expect(sent).toEqual([`api.openalex.org ${titleOf(1)} Souza`]);
  });

  it('R585 (3), R592: the library\'s "under-way" (a look-up of this entry is already under way) answers the entry as it stands, not an error', async () => {
    await start();
    const lib = await libraryWithWaiting(1);
    const e = bySource(await queue(lib.pid), lib.sources[0]!);
    // The library's own refusal (R585 3), by its name; the route's switch over it is exhaustive.
    svc!.state.lookUpAgainByHand = async () => ({ done: false, why: "under-way" }) as Awaited<ReturnType<LibraryService["state"]["lookUpAgainByHand"]>>;
    const r = await lookUpAgain(lib.pid, e.id);
    expect(r.status, r.body).toBe(200);
    expect(r.json).toEqual({ outcome: { kind: "under-way" }, entry: e });
    expect(sent).toEqual([]);
  });

  it("refused as the other review routes refuse: missing, decided, locked, read-only; the extension's token", async () => {
    await start();
    const code = await svc!.app.inject({ method: "POST", url: "/extension/pair", headers: auth });
    const confirmed = await svc!.app.inject({ method: "POST", url: "/extension/pair/confirm", headers: { origin: EXT, "content-type": "application/json" }, payload: JSON.stringify({ code: code.json().code }) });
    const extToken = confirmed.json().token as string;
    const lib = await libraryWithWaiting(2, { encrypted: true });
    await reopen(lib, 2 * MIN);
    // Locked (after the reopen): 423, before anything is read.
    const anyId = "019a7000-0000-7000-8000-0000000000aa";
    const locked = await lookUpAgain(lib.pid, anyId);
    expect([locked.status, locked.json.error.code]).toEqual([423, "PROJECT_LOCKED"]);
    expect((await call({ method: "POST", url: `/projects/${lib.pid}/unlock`, body: { secret: PASS } })).status).toBe(200);
    await svc!.state.idle();
    const items = await queue(lib.pid);
    const [a, b] = lib.sources.map((sid) => bySource(items, sid).id as string);
    // The extension's token: refused by the service's own check.
    const ext = await lookUpAgain(lib.pid, a!, { authorization: `Bearer ${extToken}`, origin: EXT });
    expect([ext.status, ext.json]).toEqual([403, { error: { code: "FORBIDDEN", message: "The browser extension cannot use this." } }]);
    // Not in the queue: the decide route's own not-found.
    const missing = await lookUpAgain(lib.pid, anyId);
    expect([missing.status, missing.json.error.code]).toEqual([404, "NOT_FOUND"]);
    // Decided: the decide route's own conflict.
    expect((await call({ method: "POST", url: `/review/${b}/decide`, body: { projectId: lib.pid, decision: { action: "skip" } } })).status).toBe(200);
    const decided = await lookUpAgain(lib.pid, b!);
    expect([decided.status, decided.json.error]).toEqual([409, { code: "CONFLICT", message: "This item has already been reviewed." }]);
    // A project not in the library: as the other review routes.
    const other = await call({ method: "POST", url: `/review/${a}/look-up-again`, body: { projectId: anyId } });
    expect(other.status).toBe(400);
    expect(sent).toEqual([]);
    // Read-only: the library's read-only answer.
    expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
    const now = new Date().toISOString();
    await writeFile(join(lib.path, ".lock"), JSON.stringify({ deviceId: "dev-other", hostname: "field-laptop", pid: 4242, openedAt: now, heartbeatAt: now }));
    expect((await call({ method: "POST", url: "/libraries/open", body: { path: lib.path } })).json.mode).toBe("read-only");
    const ro = await lookUpAgain(lib.pid, a!);
    expect([ro.status, ro.json.error.code]).toEqual([409, "READ_ONLY"]);
    expect(sent).toEqual([]);
  });
});

// ---- the queue's field ----------------------------------------------------------------------

describe("the queue's entry carries `lookUp` (R566 8)", () => {
  it("state, tries, whether the act may send now and its time — no title and no identifier in it; absent with nothing left out", async () => {
    await start();
    const lib = await libraryWithWaiting(1, { files: [() => buildDoiPdf() as Promise<Buffer>] });
    const items = await queue(lib.pid);
    const e = bySource(items, lib.sources[0]!);
    expect(e.reasons[0]).toBe(LOOKUP_WAITING_TEXT);
    // The identifier is the entry's hint (shown as before), never in the look-up field.
    expect(e.hints).toContain(`doi:${FIXTURE_DOI}`);
    expect(Object.keys(e.lookUp).sort()).toEqual(["canLookUpNow", "notBefore", "state", "tries"]);
    const bytes = JSON.stringify(e.lookUp);
    expect(bytes).not.toContain(FIXTURE_DOI);
    expect(bytes.toLowerCase()).not.toContain("doi");
    expect(bytes).not.toContain(e.title);
    expect(bytes).not.toMatch(/upland|rivers|memory/i);
    // An entry with nothing left out has no field (a file attached while lookups were not allowed).
    const p = await call({ method: "POST", url: "/projects", body: { name: "Plain", governanceYaml: NO_LOOKUP_GOV, encryption: { enabled: false } } });
    const pid = p.json.project.id as string;
    const att = await call({ method: "POST", url: `/projects/${pid}/attach`, body: { paths: [await pdf("plain.pdf", buildPdf({ title: "Salt marsh survey", author: "Ana Souza", lines: ["Salt marsh survey."] }))] } });
    expect(att.status, att.body).toBe(200);
    for (const x of await queue(pid)) expect(x).not.toHaveProperty("lookUp");
  });
});

/** Holds the lookup client's FIRST request until released (released at the test's end whatever its end). */
function holdFirstRequest() {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let reached!: () => void;
  const atGate = new Promise<void>((r) => (reached = r));
  const orig = HttpClient.prototype.getJson;
  let n = 0;
  HttpClient.prototype.getJson = async function (this: HttpClient, ...a: Parameters<HttpClient["getJson"]>) {
    if (++n === 1) {
      reached();
      await gate;
    }
    return orig.apply(this, a);
  } as HttpClient["getJson"];
  onTestFinished(() => {
    HttpClient.prototype.getJson = orig;
    release();
  });
  return { atGate, release: () => release() };
}

describe("joined to the fixed engine (R592)", () => {
  it("point 2 (R585 point 5): a kept time only a wrong clock could have written (years ahead) is offered NOW, and the press sends", async () => {
    await start();
    const lib = await libraryWithWaiting(1);
    const far = new Date(clock + 10 * 365 * 24 * 60 * MIN).toISOString();
    await patchEntry(lib.pid, lib.sources[0]!, (e) => ({ leftOut: e.leftOut!.map((l) => ({ ...l, notBefore: far })) }));
    // A fresh client at the same moment: nothing held in memory; the automatic pass's first wait has not passed.
    await reopen(lib, 0);
    await svc!.state.idle();
    expect(sent).toEqual([]);
    const e = bySource(await queue(lib.pid), lib.sources[0]!);
    // The engine's `lookUpNow`: the wrong-clock time counts as passed, and is never passed on as the button's time.
    expect(e.lookUp).toEqual({ state: "waiting", tries: 0, canLookUpNow: true });
    expect(JSON.stringify(e)).not.toContain(far);
    answer = () => FOUND;
    const r = await lookUpAgain(lib.pid, e.id);
    expect([r.status, r.json.outcome]).toEqual([200, { kind: "found", found: 2 }]);
    expect(sent).toEqual([`api.openalex.org ${titleOf(1)} Souza`]);
  });

  it('point 3: a lookup the rules denied at send time, with another service answering nothing, is answered "not allowed" (the entry\'s state), not "nothing"', async () => {
    await start();
    const lib = await libraryWithWaiting(1);
    const e = bySource(await queue(lib.pid), lib.sources[0]!);
    // The engine's answer for it (R592 ruled 3): one lookup asked (a service said nothing), the other service denied at send.
    svc!.state.lookUpAgainByHand = async () =>
      ({ done: true, entryId: e.id, sourceId: lib.sources[0]!, asked: 1, services: ["crossref"], sent: 1, notAllowed: 1, found: 0, state: { state: "not-allowed", tries: 0, fromFile: false } }) as Awaited<
        ReturnType<LibraryService["state"]["lookUpAgainByHand"]>
      >;
    const r = await lookUpAgain(lib.pid, e.id);
    expect([r.status, r.json.outcome]).toEqual([200, { kind: "not-allowed" }]);
    // `sent` is not passed on: the page has no use for the number.
    expect(JSON.stringify(r.json)).not.toContain('"sent"');
  });

  it("point 4 (R585 M3): every true state reaches the page — one lookup answered with matches and another still waiting: `also`, and both sentences in the reasons", async () => {
    await start();
    const lib = await libraryWithWaiting(1);
    // Two lookups of the entry, both waiting (as an attach that left out two lookups writes them); two searches, so
    // the lookup client's cache cannot answer the second from the first.
    await patchEntry(lib.pid, lib.sources[0]!, (e) => ({ leftOut: [e.leftOut![0]!, { ...e.leftOut![0]!, title: "Second harbour ledger" }] }));
    await reopen(lib, 2 * MIN);
    await svc!.state.idle();
    const id = bySource(await queue(lib.pid), lib.sources[0]!).id as string;
    answer = (_h, path) => (path.includes("Second") ? WAIT_HOUR : FOUND);
    const r = await lookUpAgain(lib.pid, id);
    expect(r.status, r.body).toBe(200);
    expect(sent).toHaveLength(2);
    expect(r.json.entry.lookUp).toEqual({ state: "waiting", tries: 0, canLookUpNow: false, notBefore: expect.any(String), also: ["found"] });
    expect(r.json.entry.reasons.slice(0, 2)).toEqual([LOOK_UP_AGAIN_TEXT.found, LOOKUP_WAITING_TEXT]);
    expect(bySource(await queue(lib.pid), lib.sources[0]!)).toEqual(r.json.entry);
  });

  it("point 4: a mix with \"gave up\" carries the given-up lookups' own tries (`gaveUpTries`); one \"gave up\" and one \"not allowed\" carries both states", async () => {
    await start();
    const lib = await libraryWithWaiting(2);
    const [a, b] = lib.sources;
    await patchEntry(lib.pid, a!, (e) => ({ leftOut: [e.leftOut![0]!, { ...e.leftOut![0]!, tries: 5, outcome: "gave-up" as const }] }));
    await patchEntry(lib.pid, b!, (e) => ({ leftOut: [{ ...e.leftOut![0]!, tries: 5, outcome: "gave-up" as const }, { ...e.leftOut![0]!, outcome: "not-allowed" as const }] }));
    const items = await queue(lib.pid);
    expect(bySource(items, a!).lookUp).toEqual({ state: "waiting", tries: 0, canLookUpNow: false, notBefore: expect.any(String), also: ["gave-up"], gaveUpTries: 5 });
    expect(bySource(items, b!).lookUp).toEqual({ state: "gave-up", tries: 5, canLookUpNow: false, notBefore: expect.any(String), also: ["not-allowed"] });
  });

  it("point 5: a press during the automatic pass's request for the same entry answers \"under way\" at once and sends nothing more", { timeout: 20_000 }, async () => {
    await start();
    const lib = await libraryWithWaiting(2);
    answer = () => NO_RESULTS;
    const held = holdFirstRequest();
    // Opened past the first wait: the pass takes the first entry, and its request is held.
    await reopen(lib, 16 * MIN);
    await held.atGate;
    const first = bySource(await queue(lib.pid), lib.sources[0]!);
    const r = await lookUpAgain(lib.pid, first.id);
    expect(r.status, r.body).toBe(200);
    expect(r.json).toEqual({ outcome: { kind: "under-way" }, entry: first });
    expect(sent).toEqual([]);
    held.release();
    await svc!.state.idle();
    // Only the pass's own requests: one per entry; nothing of the researcher's press was sent or audited.
    expect(sent).toEqual([1, 2].map((i) => `api.openalex.org ${titleOf(i)} Souza`));
    expect((await lookUpAudit(lib.pid)).filter((a) => a.by === "researcher")).toEqual([]);
  });

  it("point 5: the pass skips an entry whose look-up is under way without counting it, and goes on to the next", { timeout: 20_000 }, async () => {
    await start();
    const lib = await libraryWithWaiting(2);
    answer = () => NO_RESULTS;
    // Opened before the first wait has passed (the opening's pass takes nothing), then the time comes.
    await reopen(lib, MIN);
    await svc!.state.idle();
    clock += 16 * MIN;
    const s = svc!.state.session!;
    const [a] = (await storedEntries(lib.pid)).filter((e) => e.sourceId === lib.sources[0]);
    const held = holdFirstRequest();
    // A look-up of the first entry under way on the same library handle (its request held).
    const other = engineLookUpAgain(s.repo, s.http, lib.pid, a!.id, { by: "automatic", closing: s.closing.signal, now: new Date(clock) });
    await held.atGate;
    expect(await svc!.state.runLookUpAgain()).toBe(1);
    expect(sent).toEqual([`api.openalex.org ${titleOf(2)} Souza`]);
    held.release();
    expect(await other).toMatchObject({ done: true, sent: 1 });
    expect(sent).toHaveLength(2);
  });
});

describe("fix round (R600)", () => {
  it("I1 (probe A1): a service's hold is carried over a reopening — 0 requests; the queue lists the held entry as not ready, with the hold's time; a press says \"not yet\" and sends nothing", async () => {
    await start();
    const lib = await libraryWithWaiting(3);
    answer = () => WAIT_HOUR;
    await reopen(lib, 16 * MIN);
    await svc!.state.idle();
    expect(sent).toEqual([`api.openalex.org ${titleOf(1)} Souza`]);
    // A minute later, a fresh client: the time OpenAlex named (an hour) is kept on entry 1 only.
    await reopen(lib, MIN);
    await svc!.state.idle();
    expect(sent).toHaveLength(1);
    const items = await queue(lib.pid);
    const held = bySource(items, lib.sources[0]!).lookUp.notBefore as string;
    expect(Date.parse(held)).toBeGreaterThan(clock);
    const third = bySource(items, lib.sources[2]!);
    expect(third.lookUp).toEqual({ state: "waiting", tries: 0, canLookUpNow: false, notBefore: held });
    const r = await lookUpAgain(lib.pid, third.id);
    expect([r.status, r.json.outcome]).toEqual([200, { kind: "not-yet", notBefore: held }]);
    expect(sent).toHaveLength(1);
    // An attach of a new file now leaves OpenAlex out (decision 31 b): nothing is sent.
    const att = await call({ method: "POST", url: `/projects/${lib.pid}/attach`, body: { paths: [await pdf("new.pdf", buildPdf({ title: "Salt marsh survey", author: "Ana Souza", lines: ["Salt marsh survey."] }))] } });
    expect(att.status, att.body).toBe(200);
    expect(att.json.items[0]).toMatchObject({ outcome: "needs-review", reason: LOOKUP_WAITING_TEXT });
    expect(sent).toHaveLength(1);
  });

  it("I1: the same across a lock and an unlock of an encrypted project — the unlock carries the hold before its pass", async () => {
    await start();
    const lib = await libraryWithWaiting(3, { encrypted: true });
    answer = () => WAIT_HOUR;
    await reopen(lib, 16 * MIN);
    expect((await call({ method: "POST", url: `/projects/${lib.pid}/unlock`, body: { secret: PASS } })).status).toBe(200);
    await svc!.state.idle();
    expect(sent).toEqual([`api.openalex.org ${titleOf(1)} Souza`]);
    // Reopened a minute later: the project is locked (nothing of it is read), then unlocked.
    await reopen(lib, MIN);
    await svc!.state.idle();
    expect((await call({ method: "POST", url: `/projects/${lib.pid}/unlock`, body: { secret: PASS } })).status).toBe(200);
    await svc!.state.idle();
    expect(sent).toHaveLength(1);
    const third = bySource(await queue(lib.pid), lib.sources[2]!);
    expect(third.lookUp).toMatchObject({ canLookUpNow: false, notBefore: expect.any(String) });
  });

  it("I2 (probe A3): a project locked while its look-up's request is in the air keeps no sensitive answer in memory", { timeout: 30_000 }, async () => {
    await start();
    const lib = await libraryWithWaiting(2, { encrypted: true });
    answer = () => NO_RESULTS;
    await reopen(lib, 16 * MIN);
    const held = holdFirstRequest();
    expect((await call({ method: "POST", url: `/projects/${lib.pid}/unlock`, body: { secret: PASS } })).status).toBe(200);
    await held.atGate;
    expect((await call({ method: "POST", url: `/projects/${lib.pid}/lock` })).status).toBe(200);
    held.release();
    await svc!.state.idle();
    // FR-769 (R641 A1): the request held before it left is not sent after the lock (before, it went out).
    expect(sent).toEqual([]);
    const memory = (svc!.state.session!.http as unknown as { memory: Map<string, { sensitive: boolean }> }).memory;
    expect([...memory.values()].filter((e) => e.sensitive)).toHaveLength(0);
  });

  it("I3 (R595): a lookup that failed outright is always said — `failed: true` before and after a look-up in which the other lookup found nothing and it failed again", { timeout: 60_000 }, async () => {
    await start();
    const lib = await libraryWithWaiting(1);
    // A: asked to wait (the title search); B: failed outright (another title).
    await patchEntry(lib.pid, lib.sources[0]!, (e) => {
      const { notBefore: _n, ...a } = e.leftOut![0]!;
      return { leftOut: [e.leftOut![0]!, { ...a, title: "Second harbour ledger", why: "failed" as const }] };
    });
    await reopen(lib, 2 * MIN);
    await svc!.state.idle();
    const e = bySource(await queue(lib.pid), lib.sources[0]!);
    expect(e.lookUp).toEqual({ state: "waiting", tries: 0, canLookUpNow: true, failed: true });
    answer = (_h, path) => (path.includes("Second") ? { statusCode: 500, data: "down" } : NO_RESULTS);
    const r = await lookUpAgain(lib.pid, e.id);
    expect([r.status, r.json.outcome]).toEqual([200, { kind: "nothing" }]);
    expect(r.json.entry.lookUp).toEqual({ state: "nothing", tries: 0, canLookUpNow: true, failed: true });
  });

  it("m1: a second press queued behind a busy turn is \"under way\" from the moment it is queued — one set of requests", { timeout: 60_000 }, async () => {
    await start();
    const lib = await libraryWithWaiting(2);
    // Entry 2's lookup failed outright (another title), so each press of it is sent (and fails again).
    await patchEntry(lib.pid, lib.sources[1]!, (e) => {
      const { notBefore: _n, ...a } = e.leftOut![0]!;
      return { leftOut: [{ ...a, title: "Second harbour ledger", why: "failed" as const }] };
    });
    answer = (_h, path) => (path.includes("Second") ? { statusCode: 500, data: "down" } : NO_RESULTS);
    const held = holdFirstRequest();
    // The pass holds the turn on entry 1.
    await reopen(lib, 16 * MIN);
    await held.atGate;
    const second = bySource(await queue(lib.pid), lib.sources[1]!).id as string;
    const one = lookUpAgain(lib.pid, second);
    await new Promise((r) => setTimeout(r, 50));
    const two = lookUpAgain(lib.pid, second);
    expect((await two).json.outcome).toEqual({ kind: "under-way" });
    held.release();
    expect((await one).json.outcome).toEqual({ kind: "failed" });
    await svc!.state.idle();
    const asks = sent.filter((x) => x.includes("Second"));
    // One press's requests (its attempts at the one service), not two presses'.
    const once = asks.length;
    expect(once).toBeGreaterThan(0);
    expect(once).toBeLessThanOrEqual(4);
    expect((await lookUpAudit(lib.pid)).filter((a) => a.by === "researcher" && a.op === LOOK_SEND_OP)).toHaveLength(1);
  });

  it("m2: a researcher's press goes before the pass's next entry (a pass of three; a press during the first)", { timeout: 30_000 }, async () => {
    await start();
    const lib = await libraryWithWaiting(3);
    answer = () => NO_RESULTS;
    const held = holdFirstRequest();
    await reopen(lib, 16 * MIN);
    await held.atGate;
    const third = bySource(await queue(lib.pid), lib.sources[2]!).id as string;
    const press = lookUpAgain(lib.pid, third);
    await new Promise((r) => setTimeout(r, 50));
    held.release();
    expect((await press).json.outcome).toEqual({ kind: "nothing" });
    await svc!.state.idle();
    expect(sent).toEqual([1, 3, 2].map((i) => `api.openalex.org ${titleOf(i)} Souza`));
  });

  it("m4: a \"not yet\" (or a refusal) reads only its own entry — the queue is read for the entry's source, not whole", async () => {
    await start();
    const lib = await libraryWithWaiting(2);
    const e = bySource(await queue(lib.pid), lib.sources[0]!);
    const bulk = svc!.state.session!.bulk!;
    const queries: unknown[] = [];
    const orig = bulk.listProjectReview;
    bulk.listProjectReview = (p, q) => (queries.push(q ?? {}), orig(p, q));
    onTestFinished(() => void (bulk.listProjectReview = orig));
    const r = await call({ method: "POST", url: `/review/${e.id}/look-up-again`, body: { projectId: lib.pid, sourceId: lib.sources[0] } });
    expect([r.status, r.json.outcome.kind]).toEqual([200, "not-yet"]);
    expect(r.json.entry.id).toBe(e.id);
    expect(queries).toEqual([{ sourceId: lib.sources[0] }]);
    // A source that is not the entry's: the entry is still found (the whole queue is read then).
    const wrong = await call({ method: "POST", url: `/review/${e.id}/look-up-again`, body: { projectId: lib.pid, sourceId: lib.sources[1] } });
    expect([wrong.status, wrong.json.entry.id]).toEqual([200, e.id]);
  });

  it(`m6: the pass's bound of ${LOOK_UP_AGAIN_PASS_MAX} counts only entries for which a request left`, { timeout: 120_000 }, async () => {
    await start();
    const lib = await libraryWithWaiting(LOOK_UP_AGAIN_PASS_MAX + 2);
    // The 20 oldest look a DOI up at Crossref only; the client holds Crossref (nothing can leave for them).
    for (const [i, sid] of lib.sources.slice(0, LOOK_UP_AGAIN_PASS_MAX).entries()) {
      await patchEntry(lib.pid, sid, (e) => ({ leftOut: [{ ...e.leftOut![0]!, identifier: `doi:10.5555/held.${i}`, services: ["crossref"] }] }));
    }
    answer = () => NO_RESULTS;
    await reopen(lib, MIN);
    await svc!.state.idle();
    svc!.state.session!.http.holdUntil("api.crossref.org", Date.now() + 30 * MIN);
    clock += 16 * MIN;
    expect(await svc!.state.runLookUpAgain()).toBe(2);
    expect(sent).toEqual([LOOK_UP_AGAIN_PASS_MAX + 1, LOOK_UP_AGAIN_PASS_MAX + 2].map((i) => `api.openalex.org ${titleOf(i)} Souza`));
  });

  it("m6, m7: a timer tick during a pass is dropped; an unlock during a pass is followed by a pass of that project only", { timeout: 30_000 }, async () => {
    await start();
    const lib = await libraryWithWaiting(2);
    const enc = await call({ method: "POST", url: "/projects", body: { name: "Sealed", governanceYaml: LOOKUP_GOV, encryption: { enabled: true, passphrase: PASS } } });
    expect(enc.status, enc.body).toBe(200);
    const sealed = enc.json.project.id as string;
    answer = () => NO_RESULTS;
    const passes: Array<readonly string[] | undefined> = [];
    const orig = svc!.state.runLookUpAgain.bind(svc!.state);
    svc!.state.runLookUpAgain = (ctl, projects) => (passes.push(projects), orig(ctl, projects));
    const held = holdFirstRequest();
    await reopen(lib, 16 * MIN);
    await held.atGate;
    // The timer ticks, and the sealed project is unlocked, while the pass's first request is held.
    svc!.state.startLookUpAgain();
    expect((await call({ method: "POST", url: `/projects/${sealed}/unlock`, body: { secret: PASS } })).status).toBe(200);
    held.release();
    await svc!.state.idle();
    expect(passes).toEqual([undefined, [sealed]]);
    expect(sent).toEqual([1, 2].map((i) => `api.openalex.org ${titleOf(i)} Souza`));
  });

  it("m7: an old session's pass, when the library is closed and opened again, sends and writes nothing more; the new session's pass takes the entries once", { timeout: 30_000 }, async () => {
    await start();
    const lib = await libraryWithWaiting(2);
    answer = () => NO_RESULTS;
    const held = holdFirstRequest();
    await reopen(lib, 16 * MIN);
    await held.atGate;
    const closing = call({ method: "POST", url: "/libraries/close" });
    held.release();
    expect((await closing).status).toBe(200);
    await svc!.state.idle();
    expect(sent).toEqual([]);
    const r = await call({ method: "POST", url: "/libraries/open", body: { path: lib.path } });
    expect(r.status, r.body).toBe(200);
    await svc!.state.idle();
    expect(sent).toEqual([1, 2].map((i) => `api.openalex.org ${titleOf(i)} Souza`));
    const entries = await storedEntries(lib.pid);
    const ids = lib.sources.map((sid) => entries.find((e) => e.sourceId === sid)!.id);
    // One outcome per entry, each the new session's (the old one's send was cut before its request left).
    expect((await lookUpAudit(lib.pid)).filter((a) => a.op === LOOK_UP_AGAIN_OP).map((a) => a.entry)).toEqual(ids);
  });
});

describe("second look (R608)", () => {
  it("n1: `failed` only for a lookup that failed outright and has no outcome — after the rules refuse it, the entry no longer says it could not be reached", { timeout: 60_000 }, async () => {
    await start();
    const lib = await libraryWithWaiting(1);
    // The reviewer's sequence (R595 continued): A asked to wait (the title search); B failed outright (another title).
    await patchEntry(lib.pid, lib.sources[0]!, (e) => {
      const { notBefore: _n, ...a } = e.leftOut![0]!;
      return { leftOut: [e.leftOut![0]!, { ...a, title: "Second harbour ledger", why: "failed" as const }] };
    });
    await reopen(lib, 2 * MIN);
    await svc!.state.idle();
    const id = bySource(await queue(lib.pid), lib.sources[0]!).id as string;
    // 1. A answers nothing; B fails again.
    answer = (_h, path) => (path.includes("Second") ? { statusCode: 500, data: "down" } : NO_RESULTS);
    const first = await lookUpAgain(lib.pid, id);
    expect([first.status, first.json.outcome]).toEqual([200, { kind: "nothing" }]);
    expect(first.json.entry.lookUp.failed).toBe(true);
    // 2. The project's rules now allow no lookup. 3. A press: B is refused by the rules.
    const g = await call({ url: `/projects/${lib.pid}/governance` });
    expect((await call({ method: "PUT", url: `/projects/${lib.pid}/governance`, body: { yaml: NO_LOOKUP_GOV, baseSha256: g.json.sha256 } })).status).toBe(200);
    const before = sent.length;
    const r = await lookUpAgain(lib.pid, id);
    expect([r.status, r.json.outcome]).toEqual([200, { kind: "not-allowed" }]);
    expect(sent).toHaveLength(before);
    expect(r.json.entry.lookUp).not.toHaveProperty("failed");
    expect(bySource(await queue(lib.pid), lib.sources[0]!).lookUp).not.toHaveProperty("failed");
  });

  it("n2: a watched folder's bring-in at an opening waits until the holds are carried — a file waiting there sends nothing to the held service and comes in waiting", { timeout: 60_000 }, async () => {
    const grants = new FolderGrants();
    await start({ watchStabilityMs: 50, folderGrants: grants });
    const lib = await libraryWithWaiting(1);
    // OpenAlex asks to wait for an hour: the time is kept on the entry (as in I1).
    answer = () => WAIT_HOUR;
    await reopen(lib, 16 * MIN);
    await svc!.state.idle();
    expect(sent).toEqual([`api.openalex.org ${titleOf(1)} Souza`]);
    const dir = join(tmp, "drive", "Inbox");
    await mkdir(dir, { recursive: true });
    const grantId = randomBytes(16).toString("hex");
    grants.add(grantId, dir);
    expect((await call({ method: "POST", url: `/projects/${lib.pid}/watched-folders`, body: { grantId } })).status).toBe(201);
    // Closed; a file is put in the watched folder; opened again a minute later (within the hour), with the carrying of
    // the holds held back by the test. A request now would be answered (and counted).
    expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
    await writeFile(join(dir, "waiting.pdf"), await buildPdf({ title: "Salt marsh survey", author: "Ana Souza", lines: ["Salt marsh survey."] }));
    answer = () => NO_RESULTS;
    sent = [];
    const state = svc!.state;
    let carried = false;
    /** Whether the holds had been carried each time a watch was about to start (its bring-in can ask from then on). */
    const carriedAtWatchStart: boolean[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    // The verdict is read from `carriedAtWatchStart`, not from timing: a watch that starts while the carrying is held back
    // records false and releases it (so the run goes on). The fallback below only lets a correct start proceed.
    const fallback = setTimeout(() => release(), 500);
    onTestFinished(() => {
      clearTimeout(fallback);
      release();
    });
    const carry = state.carryLookUpHolds.bind(state);
    state.carryLookUpHolds = async (s, p) => {
      await gate;
      await carry(s, p);
      carried = true;
    };
    const deps = state.watchDeps.bind(state);
    state.watchDeps = (s, pid) => {
      carriedAtWatchStart.push(carried);
      release();
      return deps(s, pid);
    };
    clock += MIN;
    const r = await call({ method: "POST", url: "/libraries/open", body: { path: lib.path } });
    expect(r.status, r.body).toBe(200);
    const repo = state.session!.repo;
    for (let i = 0; repo.listSourceIds(lib.pid).length < 2; i++) {
      if (i > 400) throw new Error("the waiting file did not come in");
      await new Promise((res) => setTimeout(res, 50));
    }
    await state.idle();
    expect(carriedAtWatchStart).toEqual([true]);
    expect(sent).toEqual([]);
    const sid = repo.listSourceIds(lib.pid).find((x) => !lib.sources.includes(x))!;
    expect(bySource(await queue(lib.pid), sid).reasons[0]).toBe(LOOKUP_WAITING_TEXT);
  });

  it("n3: the pass skips, unread and uncounted, an entry whose every due lookup's every service is held; an entry with an un-held service is still taken", { timeout: 180_000 }, async () => {
    await start();
    const lib = await libraryWithWaiting(51);
    // The last entry has a second lookup, of a DOI at Crossref (not held).
    const last = lib.sources[50]!;
    await patchEntry(lib.pid, last, (e) => ({ leftOut: [e.leftOut![0]!, { ...e.leftOut![0]!, identifier: "doi:10.5555/free.1", services: ["crossref"] }] }));
    answer = () => NO_RESULTS;
    // Opened a minute later: nothing is due yet; then OpenAlex is held for an hour and the entries come due.
    await reopen(lib, MIN);
    await svc!.state.idle();
    expect(sent).toEqual([]);
    svc!.state.session!.http.holdUntil("api.openalex.org", Date.now() + 60 * MIN);
    clock += 16 * MIN;
    // Every entry the pass takes goes through its turn (and the engine's `lookUpAgain`, which reads the whole queue).
    const state = svc!.state as unknown as { lookUpInTurn: (p: string, e: string, fn: () => Promise<unknown>) => Promise<unknown> };
    const taken: string[] = [];
    const orig = state.lookUpInTurn.bind(svc!.state);
    state.lookUpInTurn = (p, e, fn) => (taken.push(e), orig(p, e, fn));
    onTestFinished(() => void (state.lookUpInTurn = orig));
    // What the timer does on its tick.
    svc!.state.startLookUpAgain();
    await svc!.state.idle();
    const lastId = bySource(await queue(lib.pid), last).id as string;
    expect(taken).toEqual([lastId]);
    expect(sent.filter((x) => x.startsWith("api.openalex.org"))).toEqual([]);
    expect(sent.filter((x) => x.startsWith("api.crossref.org"))).toHaveLength(1);
  });

  it("FR-1039: while OpenAlex's free allowance of the day is spent, a title is not offered and the pass does not take it, also after the client's hour; the time shown is OpenAlex's own", { timeout: 60_000 }, async () => {
    const { daily } = JSON.parse(readFileSync(join(import.meta.dirname, "../../../packages/library/tests/fixtures/find/openalex-429s-handbuilt.json"), "utf8")) as { daily: { headers: Record<string, string>; body: unknown } };
    await start();
    const lib = await libraryWithWaiting(2);
    answer = () => ({ statusCode: 429, data: JSON.stringify(daily.body), headers: daily.headers });
    await reopen(lib, 16 * MIN);
    await svc!.state.idle();
    expect(sent).toHaveLength(1);
    const end = new Date(clock + 52_020_000).toISOString();
    const offered = async () => (await queue(lib.pid)).map((e) => [e.lookUp.canLookUpNow, e.lookUp.notBefore]);
    expect(await offered()).toEqual([[false, end], [false, end]]);
    // An hour later the client's own hold of the service has ended (the client keeps the real clock: ended here by hand).
    clock += 76 * MIN;
    const { http } = svc!.state.session!;
    (http as unknown as { notBefore: Map<string, number> }).notBefore.clear();
    expect(http.heldUntil("api.openalex.org")).toBeUndefined();
    expect(await offered()).toEqual([[false, end], [false, end]]);
    const state = svc!.state as unknown as { lookUpInTurn: (p: string, e: string, fn: () => Promise<unknown>) => Promise<unknown> };
    const taken: string[] = [];
    const orig = state.lookUpInTurn.bind(svc!.state);
    state.lookUpInTurn = (p, e, fn) => (taken.push(e), orig(p, e, fn));
    svc!.state.startLookUpAgain();
    await svc!.state.idle();
    state.lookUpInTurn = orig;
    expect(taken).toEqual([]);
    const id = bySource(await queue(lib.pid), lib.sources[0]!).id as string;
    const r = await lookUpAgain(lib.pid, id);
    expect([r.status, r.json.outcome, r.json.entry.lookUp.notBefore]).toEqual([200, { kind: "not-yet", notBefore: end }, end]);
    expect(sent).toHaveLength(1);
    // Once the allowance is back both are offered and asked.
    clock = Date.parse(end);
    answer = () => FOUND;
    expect((await offered()).map(([now]) => now)).toEqual([true, true]);
    svc!.state.startLookUpAgain();
    await svc!.state.idle();
    expect(sent).toHaveLength(3);
  });

  it("FR-1039: while the allowance is spent, a DOI left out for OpenAlex is offered and taken by the pass; an entry with several lookups is offered at the EARLIEST of their times", { timeout: 60_000 }, async () => {
    const { daily } = JSON.parse(readFileSync(join(import.meta.dirname, "../../../packages/library/tests/fixtures/find/openalex-429s-handbuilt.json"), "utf8")) as { daily: { headers: Record<string, string>; body: unknown } };
    await start();
    const lib = await libraryWithWaiting(3);
    answer = () => ({ statusCode: 429, data: JSON.stringify(daily.body), headers: daily.headers });
    await reopen(lib, 16 * MIN);
    await svc!.state.idle();
    expect(sent).toHaveLength(1);
    const end = new Date(clock + 52_020_000).toISOString();
    // The first entry keeps its title; the second has a DOI at OpenAlex; the third its title and a DOI at Crossref.
    const doi = (service: string) => ({ identifier: "doi:10.5555/free.1", services: [service], why: "asked-to-wait" as const });
    await patchEntry(lib.pid, lib.sources[1]!, () => ({ leftOut: [doi("openalex")] }));
    await patchEntry(lib.pid, lib.sources[2]!, (e) => ({ leftOut: [e.leftOut![0]!, doi("crossref")] }));
    // The client's own hold of OpenAlex has ended (ended here by hand); the pause for titles has not.
    const { http } = svc!.state.session!;
    (http as unknown as { notBefore: Map<string, number> }).notBefore.clear();
    const offered = async () => {
      const items = await queue(lib.pid);
      return lib.sources.map((sid) => bySource(items, sid).lookUp).map((l) => [l.canLookUpNow, l.notBefore]);
    };
    expect(await offered()).toEqual([[false, end], [true, undefined], [true, undefined]]);
    // Crossref held for ten minutes: the third waits for Crossref's time, not for OpenAlex's.
    const ten = clock + 10 * MIN;
    http.holdUntil("api.crossref.org", ten);
    expect(await offered()).toEqual([[false, end], [true, undefined], [false, new Date(ten).toISOString()]]);
    answer = () => ({ statusCode: 404 });
    svc!.state.startLookUpAgain();
    await svc!.state.idle();
    expect(sent).toHaveLength(2);
    expect(decodeURIComponent(sent[1]!)).toMatch(/^api\.openalex\.org .*10\.5555\/free\.1/);
    expect(bySource(await queue(lib.pid), lib.sources[1]!).lookUp.state).toBe("nothing");
  });
});
