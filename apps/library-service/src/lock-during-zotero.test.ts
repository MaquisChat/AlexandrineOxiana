/**
 * FR-771 (R650; as FR-769 for lookups, R641 A1): an encrypted project locked while a Zotero Web import, or a Zotero
 * sync, is fetching for it — its OWN requests to Zotero (the item listings and the files), not lookups. At the lock the
 * request in the air is cut (its signal aborted), nothing more is asked of Zotero for that project, nothing more of it
 * is stored, and what was stored before the lock stays, the batch left resumable.
 * Another project's import going on at the same time, and a project that is not encrypted (nothing to lock), go on.
 *
 * Zotero is the in-memory stand-in (packages/library/tests/zotero/fake-zotero.ts); the metadata services are made up on
 * the same agent. Nothing reaches the network.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
// The service has no undici of its own: the library's (the one its requests use) sets the global dispatcher.
import { Dispatcher, getGlobalDispatcher, setGlobalDispatcher } from "../../../packages/library/node_modules/undici/index.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { deviceDeps, type Deps } from "@ao/library";
import { buildPdf } from "../../../tests/fixtures/generate.mjs";
import { useMemorySecrets } from "../../../packages/library/src/secrets-testing.js";
import { setSecret } from "../../../packages/library/src/secrets.js";
import { FakeZotero, guardNetwork } from "../../../packages/library/tests/zotero/fake-zotero.js";
import { createService, type LibraryService } from "./server.js";

const TOKEN = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const auth = { authorization: `Bearer ${TOKEN}` };
const PASS = "correct horse battery staple";
const GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
`;
const U = "user:42";
const ZOTERO_API = "https://api.zotero.org";
const STORAGE = "https://zoterofilestorage.s3.amazonaws.com";
/** The engine stores the items of a run in groups of this many (bulk/run.ts GROUP). */
const GROUP = 32;

/** Holds the first request that `pred` picks, until released; every request is logged, in order, as origin + path. */
class Held extends Dispatcher {
  private pred: ((origin: string, path: string) => boolean) | undefined;
  private gate!: Promise<void>;
  release!: () => void;
  private arrived!: () => void;
  atGate!: Promise<void>;
  /** The held request as it was handed to the dispatcher (its `signal` is the caller's, kept to be read at the asserts). */
  heldRequest: (Dispatcher.DispatchOptions & { signal?: AbortSignal }) | undefined;
  readonly sent: string[] = [];
  constructor(private readonly inner: Dispatcher) {
    super();
  }
  arm(pred: (origin: string, path: string) => boolean): void {
    this.pred = pred;
    this.gate = new Promise<void>((r) => (this.release = r));
    this.atGate = new Promise<void>((r) => (this.arrived = r));
  }
  override dispatch(opts: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandler): boolean {
    const origin = String(opts.origin);
    this.sent.push(`${origin}${opts.path}`);
    if (!this.pred || !this.pred(origin, String(opts.path))) return this.inner.dispatch(opts, handler);
    this.pred = undefined; // the first one only
    this.heldRequest = opts;
    this.arrived();
    void this.gate.then(() => this.inner.dispatch(opts, handler));
    return true;
  }
  override close(): Promise<void> {
    return this.inner.close();
  }
  override destroy(): Promise<void> {
    return this.inner.destroy();
  }
}

let tmp: string;
let deps: Deps;
let svc: LibraryService | undefined;
let z: FakeZotero;
let held: Held;
let secrets: { restore(): void };
let previous: Dispatcher;
let unguard: () => void;

beforeAll(() => {
  unguard = guardNetwork();
});
afterAll(() => unguard());

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-lock-zotero-"));
  deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
  z = new FakeZotero();
  secrets = useMemorySecrets();
  await setSecret("zotero-api-key", z.key);
  // The made-up metadata services find nothing.
  z.agent
    .get("https://api.crossref.org")
    .intercept({ path: (p: string) => p.startsWith("/works"), method: "GET" })
    .reply(404, "")
    .persist();
  z.agent
    .get("https://api.openalex.org")
    .intercept({ path: (p: string) => p.startsWith("/works"), method: "GET" })
    .reply((o: { path: string }) =>
      o.path.startsWith("/works?") ? { statusCode: 200, data: JSON.stringify({ meta: { count: 0 }, results: [] }), responseOptions: { headers: { "content-type": "application/json" } } } : { statusCode: 404, data: "" },
    )
    .persist();
  held = new Held(z.agent);
  previous = getGlobalDispatcher();
  setGlobalDispatcher(held);
  svc = await createService({ token: TOKEN, deps, logStream: new Writable({ write: (_c, _e, cb) => cb() }), worker: null });
});
afterEach(async () => {
  held.release?.();
  await svc?.close();
  svc = undefined;
  setGlobalDispatcher(previous);
  secrets.restore();
  await z.agent.close();
  await rm(tmp, { recursive: true, force: true });
});

async function call(r: { method?: "GET" | "POST" | "PUT"; url: string; body?: unknown }) {
  const res = await svc!.app.inject({
    method: r.method ?? "GET",
    url: r.url,
    headers: { ...auth, ...(r.body !== undefined ? { "content-type": "application/json" } : {}) },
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

async function library(): Promise<void> {
  expect((await call({ method: "POST", url: "/libraries", body: { path: join(tmp, "Lib"), name: "Lib" } })).status).toBe(200);
}

async function project(name: string, encrypted: boolean): Promise<string> {
  const p = await call({ method: "POST", url: "/projects", body: { name, governanceYaml: GOV, ...(encrypted ? { encryption: { enabled: true, passphrase: PASS } } : {}) } });
  expect(p.status, p.body).toBe(200);
  return p.json.project.id as string;
}

async function sourceCount(pid: string): Promise<number> {
  const r = await call({ url: `/projects/${pid}/sources?limit=500` });
  expect(r.status, r.body).toBe(200);
  return (r.json.items as unknown[]).length;
}

function nextEvent(pred: (e: { type: string; data: any }) => boolean): Promise<{ type: string; data: any }> {
  return new Promise((resolve) => {
    const off = svc!.state.events.subscribe((e) => {
      if (pred(e as { type: string; data: any })) {
        off();
        resolve(e as { type: string; data: any });
      }
    });
  });
}
/** The batch's last word: its first `import.progress` event that is not "running". */
const batchEnd = (batchId: () => string | undefined) => nextEvent((e) => e.type === "import.progress" && e.data.batchId === batchId() && e.data.state !== "running");

/**
 * The Zotero library: GROUP items with a title and no file (stored by the engine as one group), then one item whose
 * PDF is in Zotero's storage, listed after them. Returns that PDF attachment's key.
 */
async function zoteroLibrary(): Promise<string> {
  // Zotero lists the newest first: the item with the file is added first, so that it comes last.
  const p = z.addItem(U, { itemType: "journalArticle", title: "Harbour interview with a file" });
  const att = z.addItem(U, { itemType: "attachment", contentType: "application/pdf", filename: "f.pdf" }, { parent: p, file: { bytes: await buildPdf({ title: "Harbour interview with a file" }) } });
  for (let i = 1; i <= GROUP; i++) z.addItem(U, { itemType: "journalArticle", title: `Harbour interview ${i}` });
  return att;
}

const toZotero = (sent: string[]) => sent.filter((u) => u.startsWith(ZOTERO_API) || u.startsWith(STORAGE));
const isFile = (att: string) => (origin: string, path: string) => origin.startsWith(ZOTERO_API) && path.startsWith(`/users/42/items/${att}/file`);
const isListing = (origin: string, path: string) => origin.startsWith(ZOTERO_API) && /^\/users\/42\/items(\/top)?\?/u.test(path) && path.includes("format=json");
const ZOTERO = { kind: "zotero-web", libraryType: "user", libraryId: "42" };

/**
 * The batch's report (once unlocked). A batch of an encrypted project cut by its lock cannot save its end (the record is
 * sealed with the key): it is left "running" on disk, shown as interrupted and resumable, as at any lock today; its
 * counts are read from its journal, so they say what was stored before the lock.
 */
async function reportOf(batchId: string): Promise<any> {
  const r = await call({ url: `/imports/${batchId}/report` });
  expect(r.status, r.body).toBe(200);
  return r.json;
}

describe("FR-771: at a project's lock, a Zotero Web import's own requests to Zotero stop", () => {
  it("a file download in the air is cut at the lock; nothing more is asked of Zotero or stored; the batch is left resumable", async () => {
    await library();
    const pid = await project("Sealed", true);
    const att = await zoteroLibrary();
    held.arm(isFile(att));
    onTestFinished(() => held.release());
    let batchId: string | undefined;
    const ended = batchEnd(() => batchId);
    const r = await call({ method: "POST", url: `/projects/${pid}/import`, body: { adapter: ZOTERO } });
    expect(r.status, r.body).toBe(200);
    batchId = r.json.batchId as string;
    await held.atGate;
    // The first group is stored before the file is asked for.
    expect(await sourceCount(pid)).toBe(GROUP);
    const signal = held.heldRequest!.signal;
    expect(signal).toBeDefined();
    expect(signal!.aborted).toBe(false);
    const before = held.sent.length;
    expect((await call({ method: "POST", url: `/projects/${pid}/lock` })).status).toBe(200);
    // (a) cut at the lock, before its answer
    expect(signal!.aborted).toBe(true);
    held.release();
    const end = await ended;
    await svc!.state.idle();
    // (b) nothing more asked of Zotero (the storage redirect included) after the lock
    expect(toZotero(held.sent.slice(before))).toEqual([]);
    expect(end.data.state).toBe("failed");
    expect(end.data.counts?.failed ?? 0).toBe(0);
    // (c), (d) once unlocked: what was stored before the lock is there, nothing after it; the batch says the lock stopped it
    expect((await call({ method: "POST", url: `/projects/${pid}/unlock`, body: { secret: PASS } })).status).toBe(200);
    expect(await sourceCount(pid)).toBe(GROUP);
    const b = await reportOf(batchId);
    expect(b.state).toBe("interrupted");
    expect(b.counts.items).toBe(GROUP);
    expect(b.counts.failed).toBe(0);
    // It stays resumable and finishes (a fresh stop after the unlock).
    const resumedEnd = batchEnd(() => batchId);
    expect((await call({ method: "POST", url: `/imports/${batchId}/resume` })).status).toBe(200);
    expect((await resumedEnd).data.state).toBe("finished");
    expect(await sourceCount(pid)).toBe(GROUP + 1);
  });

  it("the item listing in the air is cut at the lock; nothing more is asked of Zotero or stored", async () => {
    await library();
    const pid = await project("Sealed", true);
    await zoteroLibrary();
    held.arm(isListing);
    onTestFinished(() => held.release());
    let batchId: string | undefined;
    const ended = batchEnd(() => batchId);
    const r = await call({ method: "POST", url: `/projects/${pid}/import`, body: { adapter: ZOTERO } });
    expect(r.status, r.body).toBe(200);
    batchId = r.json.batchId as string;
    await held.atGate;
    const signal = held.heldRequest!.signal!;
    const before = held.sent.length;
    expect((await call({ method: "POST", url: `/projects/${pid}/lock` })).status).toBe(200);
    expect(signal.aborted).toBe(true);
    held.release();
    const end = await ended;
    await svc!.state.idle();
    expect(toZotero(held.sent.slice(before))).toEqual([]);
    expect(end.data.state).toBe("failed");
    expect((await call({ method: "POST", url: `/projects/${pid}/unlock`, body: { secret: PASS } })).status).toBe(200);
    expect(await sourceCount(pid)).toBe(0);
    const b = await reportOf(batchId);
    expect(b.state).toBe("interrupted");
    expect(b.counts.items).toBe(0);
  });

  it("another project's Zotero Web import at the same time is not stopped by this project's lock", async () => {
    await library();
    const pid = await project("Sealed", true);
    const oid = await project("Other", true);
    const att = await zoteroLibrary();
    held.arm(isFile(att));
    onTestFinished(() => held.release());
    let batchId: string | undefined;
    const ended = batchEnd(() => batchId);
    const r = await call({ method: "POST", url: `/projects/${oid}/import`, body: { adapter: ZOTERO } });
    expect(r.status, r.body).toBe(200);
    batchId = r.json.batchId as string;
    await held.atGate;
    const signal = held.heldRequest!.signal!;
    expect((await call({ method: "POST", url: `/projects/${pid}/lock` })).status).toBe(200);
    expect(signal.aborted).toBe(false);
    held.release();
    expect((await ended).data.state).toBe("finished");
    expect(await sourceCount(oid)).toBe(GROUP + 1);
  });

  it("a project that is not encrypted has nothing to lock: its import goes on", async () => {
    await library();
    const pid = await project("Open", false);
    const att = await zoteroLibrary();
    held.arm(isFile(att));
    onTestFinished(() => held.release());
    let batchId: string | undefined;
    const ended = batchEnd(() => batchId);
    const r = await call({ method: "POST", url: `/projects/${pid}/import`, body: { adapter: ZOTERO } });
    expect(r.status, r.body).toBe(200);
    batchId = r.json.batchId as string;
    await held.atGate;
    const signal = held.heldRequest!.signal!;
    await call({ method: "POST", url: `/projects/${pid}/lock` });
    expect(signal.aborted).toBe(false);
    held.release();
    expect((await ended).data.state).toBe("finished");
    expect(await sourceCount(pid)).toBe(GROUP + 1);
  });
});

describe("FR-771: at a project's lock, a Zotero sync's own requests to Zotero stop", () => {
  async function linkAndRun(pid: string): Promise<void> {
    const saved = await call({ method: "PUT", url: "/zotero/sync/settings", body: { automatic: false, everyMinutes: 60, links: [{ ref: U, projectId: pid, structure: "collections", duplicates: "merge" }] } });
    expect(saved.status, saved.body).toBe(200);
    const r = await call({ method: "POST", url: "/zotero/sync/run", body: {} });
    expect(r.status, r.body).toBe(202);
  }

  it("a file download in the air is cut at the lock; nothing more is asked of Zotero or stored; the sync says the lock stopped it", async () => {
    await library();
    const pid = await project("Sealed", true);
    const att = await zoteroLibrary();
    held.arm(isFile(att));
    onTestFinished(() => held.release());
    await linkAndRun(pid);
    await held.atGate;
    expect(await sourceCount(pid)).toBe(GROUP);
    const signal = held.heldRequest!.signal!;
    const before = held.sent.length;
    expect((await call({ method: "POST", url: `/projects/${pid}/lock` })).status).toBe(200);
    expect(signal.aborted).toBe(true);
    held.release();
    await svc!.state.zoteroSync.idle();
    await svc!.state.idle();
    expect(toZotero(held.sent.slice(before))).toEqual([]);
    const runs = (await call({ url: "/zotero/sync/history" })).json.runs as Array<{ outcome: string; reason?: string; batchId?: string }>;
    expect(runs[0]).toMatchObject({ outcome: "stopped", reason: "project-locked" });
    expect((await call({ method: "POST", url: `/projects/${pid}/unlock`, body: { secret: PASS } })).status).toBe(200);
    expect(await sourceCount(pid)).toBe(GROUP);
    const b = await reportOf(runs[0]!.batchId!);
    expect(b.state).toBe("interrupted");
    expect(b.counts.items).toBe(GROUP);
    expect(b.counts.failed).toBe(0);
  });

  it("the sync's question to Zotero about its key, in the air at the lock, is cut; nothing more is asked of Zotero", async () => {
    await library();
    const pid = await project("Sealed", true);
    await zoteroLibrary();
    held.arm((origin, path) => origin.startsWith(ZOTERO_API) && path.startsWith("/keys/"));
    onTestFinished(() => held.release());
    await linkAndRun(pid);
    await held.atGate;
    const signal = held.heldRequest!.signal!;
    const before = held.sent.length;
    expect((await call({ method: "POST", url: `/projects/${pid}/lock` })).status).toBe(200);
    expect(signal.aborted).toBe(true);
    held.release();
    await svc!.state.zoteroSync.idle();
    await svc!.state.idle();
    expect(toZotero(held.sent.slice(before))).toEqual([]);
    const runs = (await call({ url: "/zotero/sync/history" })).json.runs as Array<{ outcome: string; reason?: string }>;
    // As a lock before its batch: failed, project-locked, and no batch.
    expect(runs[0]).toMatchObject({ outcome: "failed", reason: "project-locked" });
    expect((runs[0] as { batchId?: string }).batchId).toBeUndefined();
    expect((await call({ method: "POST", url: `/projects/${pid}/unlock`, body: { secret: PASS } })).status).toBe(200);
    expect(await sourceCount(pid)).toBe(0);
  });
});
