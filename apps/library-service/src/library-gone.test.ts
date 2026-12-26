/**
 * FR-795 (R759), T5: the service notices that the library's folder is gone, refuses, stops work, locks keys and says it.
 * - Two "gone" answers in a row from the folder probe (FR-786's `watchLibraryFolder`, its `onAnswer`) and the library is
 *   marked offline: every write refused, the heartbeat stopped; every request that needs the session is answered 503
 *   LIBRARY_OFFLINE with S6 (`LIBRARY_FOLDER_GONE_TEXT`).
 * - Every unlocked encrypted project is locked through the lock route's own steps; the session's work stops as a close
 *   stops it (one factored method the close itself calls); paused imports are kept for the reopen (`pendingResume`).
 * - `source.wait { libraryFolder: { lockWaiting: false, gone: true, projectsLocked?, downloadsStopped?, otherLibrary? } }`.
 * - A "there" answer while gone only reads `library.json`: a different library's id says `otherLibrary` (T6 reopens).
 * - Nothing identifying in a frame of the folder's or a log line.
 *
 * The probe is injected through the seam `watchLibraryFolder` with a manual clock and a `stat` that answers what the test
 * says (or asks the real file system, for a folder really renamed away). No real timer drives a product wait.
 */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat as fsStat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { HEARTBEAT_MS, WorkerClient, deviceDeps, watchLibraryFolder, type Deps, type FolderWatchClock } from "@ao/library";
import { GONE_KEYS_KEPT_MINUTES, LIBRARY_FOLDER_GONE_TEXT } from "@ao/shared";
import { Dispatcher, MockAgent, getGlobalDispatcher, setGlobalDispatcher } from "../../../packages/library/node_modules/undici/index.js";
import { FAKE_TOOLS_DIR, startToolWorker, type SubmittedJob, type ToolWorker } from "../../../packages/library/src/capture/testing.js";
import { sourceTest } from "../../../packages/library/src/fs/source-stop.js";
import { buildPdf } from "../../../tests/fixtures/generate.mjs";
import type { ServiceEvent } from "./events.js";
import { createService, type LibraryService, type ServiceOptions, type WorkerProvider } from "./server.js";

const TOKEN = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const auth = { authorization: `Bearer ${TOKEN}` };
const GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
captureMethods: [manual_upload, downloader]
processing:
  metadata_lookup: []
`;
/** Lookups allowed (Bulk Import asks OpenAlex for each file's title). */
const LOOKUP_GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
`;
const PASS = "correct horse battery";
/** The library's folder, its name and a project's name: none may appear in a frame of the folder's or a log line. */
const LIB_FOLDER = "Ana fieldwork shelf";
const LIB_NAME = "Ana Souza papers";
const PROJECT = "Health study";
const SEALED = "Sealed study";
const S6 = "The library's folder cannot be found, so this could not be done. The library opens again by itself when its folder is back.";

let tmp: string;
let deps: Deps;
let svc: LibraryService | undefined;
let agent: MockAgent;
let previous: Dispatcher;
let logs: string;
let events: ServiceEvent[];
/** Holds and streams let go before `afterEach` closes anything (R706). */
const letGoBeforeClose: Array<() => void> = [];

const turns = async (n = 5) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

type Answer = "there" | "real" | { code: string };
/** The probe's seam: a manual clock, and a `stat` that answers `probe.answer` (or the real file system: "real"). */
const probe = {
  answer: "there" as Answer,
  inflight: 0,
  roots: [] as string[],
  stats: 0,
  now: 0,
  intervals: new Map<number, () => void>(),
  deferred: [] as Array<() => void>,
  n: 0,
  reset() {
    this.answer = "there";
    this.inflight = 0;
    this.roots = [];
    this.stats = 0;
    this.now = 0;
    this.intervals = new Map();
    this.deferred = [];
  },
};
const probeClock: FolderWatchClock = {
  setInterval(fn) {
    probe.intervals.set(++probe.n, fn);
    return probe.n;
  },
  clearInterval(h) {
    probe.intervals.delete(h as number);
  },
  now: () => probe.now,
  defer(fn) {
    probe.deferred.push(fn);
  },
};
const answeringStat = (path: string): Promise<unknown> => {
  probe.stats++;
  const a = probe.answer;
  if (a === "real") {
    // The real file system answers in its own time: `tick` waits until it has.
    probe.inflight++;
    return fsStat(path).finally(() => probe.inflight--);
  }
  if (a === "there") return Promise.resolve({ isFile: () => true });
  return Promise.reject(Object.assign(new Error(`${a.code}: no such thing`), { code: a.code }));
};
/** One tick of every probe (5 s of its clock): each starts a probe, which settles with `probe.answer`. */
async function tick(): Promise<void> {
  probe.now += 5_000;
  for (const f of [...probe.intervals.values()]) f();
  await turns();
  await until(() => probe.inflight === 0, 20_000, "the real file system's answer");
  await turns();
  for (const d of probe.deferred.splice(0)) d();
  await turns();
}
/** `n` answers of `a` in a row. */
async function answers(a: Answer, n: number): Promise<void> {
  probe.answer = a;
  for (let i = 0; i < n; i++) await tick();
}
const ENOENT = { code: "ENOENT" };

function seam(): Pick<ServiceOptions, "watchLibraryFolder"> {
  return {
    watchLibraryFolder: (root, onChange, opts = {}) => {
      probe.roots.push(root);
      return watchLibraryFolder(root, onChange, { ...opts, stat: answeringStat, clock: probeClock });
    },
  };
}

/** Options every `start` of a describe adds (R796: the constant overridden for the cases of R759's ruling 4). */
let startExtra: Partial<ServiceOptions> = {};
/** The service's wall clock (`now`), moved by a test: the time the keys are kept is counted on it (R796 ruling 13). */
let wall = Date.now();
const KEPT_MS = GONE_KEYS_KEPT_MINUTES * 60_000;
const zeroed = (b: Uint8Array) => b.length > 0 && b.every((x) => x === 0);

async function start(extra: Partial<ServiceOptions> = {}): Promise<LibraryService> {
  const s = await createService({
    token: TOKEN,
    deps,
    worker: null,
    logLevel: "trace",
    logStream: new Writable({ write: (c, _e, cb) => ((logs += c.toString()), cb()) }),
    ...seam(),
    now: () => new Date(wall),
    ...startExtra,
    ...extra,
    // R796: the time the keys are kept ticks on the probe's manual clock (no real timer in a test).
    folderGone: { keysClock: probeClock, ...startExtra.folderGone, ...extra.folderGone },
  });
  s.state.events.subscribe((e) => events.push(e));
  return s;
}

beforeEach(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "ao-library-gone-")));
  deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
  agent = new MockAgent();
  agent.disableNetConnect();
  previous = getGlobalDispatcher();
  setGlobalDispatcher(agent);
  logs = "";
  events = [];
  probe.reset();
  wall = Date.now();
  svc = await start();
});
afterEach(async () => {
  for (const r of letGoBeforeClose.splice(0)) r();
  vi.restoreAllMocks();
  await svc?.close();
  svc = undefined;
  startExtra = {};
  sourceTest.before = undefined;
  ports.clear();
  setGlobalDispatcher(previous);
  await agent.close();
  await rm(tmp, { recursive: true, force: true });
});

const ports = new Map<LibraryService, number>();
async function listen(on: LibraryService): Promise<number> {
  const port = ports.get(on) ?? (await on.listen(0));
  ports.set(on, port);
  return port;
}

type Inject = { method?: "GET" | "POST"; url: string; body?: unknown };
async function call(r: Inject, on: LibraryService = svc!) {
  const port = ports.get(on);
  const res = await on.app.inject({
    method: r.method ?? "GET",
    url: r.url,
    headers: { ...auth, ...(port !== undefined ? { host: `127.0.0.1:${port}` } : {}), ...(r.body !== undefined ? { "content-type": "application/json" } : {}) },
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

async function newLibrary(folder = LIB_FOLDER, name = LIB_NAME): Promise<string> {
  const path = join(tmp, folder);
  const r = await call({ method: "POST", url: "/libraries", body: { path, name } });
  expect(r.status, r.body).toBe(200);
  return path;
}

async function newProject(name = PROJECT, encrypted = false, gov = GOV): Promise<string> {
  const r = await call({
    method: "POST",
    url: "/projects",
    body: { name, governanceYaml: gov, encryption: encrypted ? { enabled: true, passphrase: PASS } : { enabled: false } },
  });
  expect(r.status, r.body).toBe(200);
  return r.json.project.id as string;
}

async function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([p, new Promise<never>((_, rej) => (t = setTimeout(() => rej(new Error(`${what} did not happen within ${ms} ms`)), ms)))]);
  } finally {
    clearTimeout(t);
  }
}

async function until(ok: () => boolean, ms: number, what: string): Promise<void> {
  const deadline = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > deadline) throw new Error(`${what} did not happen within ${ms} ms`);
    await new Promise((r) => setTimeout(r, 20));
  }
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

const waits = () => events.filter((e) => e.type === "source.wait").map((e) => e.data as Record<string, unknown>);
const folderFrames = () => waits().filter((w) => "libraryFolder" in w);
const stateOf = () => svc!.state.libraryState() as { open: boolean; mode?: string; readOnlyReason?: string; libraryFolder?: unknown; libraryId?: string };
/** What the service keeps to resume once this library is opened again (private: read for the test only). */
const pendingResume = () => (svc!.state as unknown as { pendingResume?: { root: string; batches: Array<{ projectId: string; batchId: string }> } }).pendingResume;
/** The stop the folder's going started has ended. */
const goneSettled = () => within(svc!.state.folderGoneSettled(), 60_000, "the stop of the session's work");

function localRequest(port: number, path: string, signal: AbortSignal): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, method: "GET", path, signal, headers: auth }, resolve);
    req.on("error", reject);
    req.end();
  });
}

/** An event stream on a real port; `next(type)` reads the next frame of that type, `raw` included. */
async function openStream(on: LibraryService = svc!) {
  const port = await listen(on);
  const ac = new AbortController();
  onTestFinished(() => ac.abort());
  letGoBeforeClose.push(() => ac.abort());
  const res = await within(localRequest(port, "/events", ac.signal), 20_000, "the stream to open");
  expect(res.statusCode).toBe(200);
  const decoder = new TextDecoder();
  let buf = "";
  const reader = res[Symbol.asyncIterator]();
  const all: string[] = [];
  const next = async (type: string): Promise<{ raw: string; data: any }> => {
    for (;;) {
      const at = buf.indexOf("\n\n");
      if (at >= 0) {
        const raw = buf.slice(0, at + 2);
        buf = buf.slice(at + 2);
        all.push(raw);
        if (raw.startsWith(`event: ${type}\n`)) return { raw, data: JSON.parse(/\ndata: (.*)\n/.exec(raw)![1]!) };
        continue;
      }
      const { value, done } = (await reader.next()) as { value: Buffer; done?: boolean };
      if (done) throw new Error("the stream ended");
      buf += decoder.decode(value, { stream: true });
    }
  };
  return { next: (type: string) => within(next(type), 20_000, `a ${type} frame`), raw: () => all };
}

describe("a library whose folder is gone is noticed, refused and said (FR-795, R759)", () => {
  it("one gone answer changes nothing; two in a row: library.state read-only offline, frame { libraryFolder: { lockWaiting: false, gone: true } }", async () => {
    await newLibrary();
    const stream = await openStream();
    expect((await stream.next("library.state")).data).toMatchObject({ open: true, mode: "read-write" });
    await answers(ENOENT, 1);
    expect(stateOf()).toMatchObject({ open: true, mode: "read-write" });
    expect(stateOf()).not.toHaveProperty("libraryFolder");
    expect(folderFrames()).toEqual([]);
    await answers(ENOENT, 1);
    expect(stateOf()).toMatchObject({ open: true, mode: "read-only", readOnlyReason: "offline", libraryFolder: { lockWaiting: false, gone: true } });
    expect((stateOf() as { libraryFolder: unknown }).libraryFolder).toEqual({ lockWaiting: false, gone: true });
    expect((await stream.next("source.wait")).data).toEqual({ libraryFolder: { lockWaiting: false, gone: true } });
    await goneSettled();
    // More gone answers say nothing more and stop nothing twice.
    await answers(ENOENT, 3);
    expect(folderFrames()).toEqual([{ libraryFolder: { lockWaiting: false, gone: true } }]);
    // The screens are told the library is read-only (offline) as for any read-only library.
    expect((await stream.next("library.state")).data).toMatchObject({ open: true, mode: "read-only", readOnlyReason: "offline", libraryFolder: { gone: true } });
  }, 60_000);

  it("a no-verdict between two gone answers resets the count (so does a there)", async () => {
    await newLibrary();
    await answers(ENOENT, 1);
    await answers({ code: "EMFILE" }, 1);
    await answers(ENOENT, 1);
    await answers("there", 1);
    await answers({ code: "EIO" }, 1);
    expect(stateOf()).toMatchObject({ mode: "read-write" });
    expect(folderFrames()).toEqual([]);
    await answers({ code: "EIO" }, 1);
    expect(stateOf()).toMatchObject({ mode: "read-only", readOnlyReason: "offline" });
    expect(folderFrames()).toEqual([{ libraryFolder: { lockWaiting: false, gone: true } }]);
  }, 60_000);

  it("while gone: GET /projects and POST of a note answer 503 LIBRARY_OFFLINE with S6; nothing is written into the folder renamed away", async () => {
    expect(LIBRARY_FOLDER_GONE_TEXT).toBe(S6);
    const path = await newLibrary();
    const pid = await newProject();
    const away = join(tmp, "Renamed in the Finder");
    await rename(path, away);
    const before = await snapshot(away);
    await answers("real", 2);
    expect(stateOf()).toMatchObject({ mode: "read-only", readOnlyReason: "offline", libraryFolder: { gone: true } });
    await goneSettled();
    const list = await call({ url: "/projects" });
    expect(list.status).toBe(503);
    expect(list.json.error).toEqual({ code: "LIBRARY_OFFLINE", message: S6, reason: "offline" });
    const note = await call({ method: "POST", url: `/projects/${pid}/sources/src-1/annotations`, body: { kind: "note", body: "A thought typed while it was gone", anchors: [] } });
    expect(note.status).toBe(503);
    expect(note.json.error).toEqual({ code: "LIBRARY_OFFLINE", message: S6, reason: "offline" });
    const lock = await call({ method: "POST", url: `/projects/${pid}/lock` });
    expect(lock.status).toBe(503);
    expect(lock.json.error.message).toBe(S6);
    // More probes, more heartbeats' worth of time: nothing written at the new place, nothing made at the old one.
    await answers("real", 4);
    await svc!.state.idle();
    expect(await snapshot(away)).toEqual(before);
    await expect(fsStat(path)).rejects.toMatchObject({ code: "ENOENT" });
    // Put back for the close.
    await rename(away, path);
  }, 60_000);

  it("R796 (ruling 13): an unlocked encrypted project STAYS unlocked when it goes: projectsKept true; its key is still in the ring; a locked one is locked again; a project that is not encrypted is untouched", async () => {
    await newLibrary();
    const plain = await newProject();
    const sealed = await newProject(SEALED, true);
    const shut = await newProject("Closed study", true);
    expect((await call({ method: "POST", url: `/projects/${shut}/lock` })).status).toBe(200);
    await svc!.state.idle();
    const s = svc!.state.session!;
    const keyId = s.repo.getProject(sealed).encryption.keyId!;
    expect(s.repo.isUnlocked(sealed)).toBe(true);
    const key = s.ring.get(keyId)!;
    const copy = Buffer.from(key);
    const asks = { sealed: s.repo.lockAsksOf(sealed), shut: s.repo.lockAsksOf(shut) };
    const revoked: string[] = [];
    const revoke = svc!.state.media.revokeProject.bind(svc!.state.media);
    vi.spyOn(svc!.state.media, "revokeProject").mockImplementation((id) => (revoked.push(id), revoke(id)));
    await answers(ENOENT, 2);
    // ONE frame at the moment it is found gone, with every key that applies.
    expect(folderFrames()).toEqual([{ libraryFolder: { lockWaiting: false, gone: true, projectsKept: true } }]);
    expect(stateOf()).toMatchObject({ libraryFolder: { lockWaiting: false, gone: true, projectsKept: true } });
    await goneSettled();
    // Kept: unlocked, the same buffer in the ring, unchanged; no lock was asked for it.
    expect(s.repo.isUnlocked(sealed)).toBe(true);
    expect(s.ring.get(keyId)).toBe(key);
    expect(Buffer.from(key).equals(copy)).toBe(true);
    expect(s.repo.lockAsksOf(sealed)).toBe(asks.sealed);
    // The project that was locked is locked again through the lock's own steps (an unlock in flight is overtaken: R435 a).
    expect(s.repo.lockAsksOf(shut)).toBe(asks.shut + 1);
    expect(revoked).toEqual([shut]);
    expect(s.repo.isUnlocked(plain)).toBe(true);
    expect(s.repo.lockPending(plain)).toBe(false);
    expect(folderFrames()).toHaveLength(1);
  }, 60_000);

  it("no encrypted project unlocked: projectsLocked is not said", async () => {
    await newLibrary();
    const sealed = await newProject(SEALED, true);
    expect((await call({ method: "POST", url: `/projects/${sealed}/lock` })).status).toBe(200);
    await svc!.state.idle();
    await answers(ENOENT, 2);
    await goneSettled();
    expect(folderFrames()).toEqual([{ libraryFolder: { lockWaiting: false, gone: true } }]);
  }, 60_000);

  it("R789 I1: an unlock in flight when it goes is overtaken: answered as a lock overtakes it (423), no key in the ring, locked; projectsLocked not said", async () => {
    await newLibrary();
    const sealed = await newProject(SEALED, true);
    expect((await call({ method: "POST", url: `/projects/${sealed}/lock` })).status).toBe(200);
    await svc!.state.idle();
    const s = svc!.state.session!;
    const keyId = s.repo.getProject(sealed).encryption.keyId!;
    expect(s.repo.isUnlocked(sealed)).toBe(false);
    expect(s.ring.has(keyId)).toBe(false);
    // The unlock is held in flight: past `requireSession`, its count of locks noted as it arrived (R443 a), its key not
    // yet derived. Released once the folder has been found gone.
    const realUnlock = s.repo.unlockProject.bind(s.repo);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let reach!: () => void;
    const reached = new Promise<void>((r) => (reach = r));
    letGoBeforeClose.push(() => release());
    onTestFinished(() => release());
    vi.spyOn(s.repo, "unlockProject").mockImplementation(async (id, secret, asks) => {
      reach();
      await gate;
      return realUnlock(id, secret, asks);
    });
    const unlocking = call({ method: "POST", url: `/projects/${sealed}/unlock`, body: { secret: PASS } });
    await within(reached, 20_000, "the unlock in flight");
    await answers(ENOENT, 2);
    expect(stateOf()).toMatchObject({ mode: "read-only", readOnlyReason: "offline" });
    release();
    const r = await within(unlocking, 60_000, "the unlock's answer");
    expect(r.status, r.body).toBe(423);
    expect(r.json.error.code).toBe("PROJECT_LOCKED");
    await goneSettled();
    expect(s.ring.has(keyId)).toBe(false);
    expect(s.repo.isUnlocked(sealed)).toBe(false);
    // No project was unlocked when it went: projectsLocked is not said.
    expect(folderFrames()).toEqual([{ libraryFolder: { lockWaiting: false, gone: true } }]);
  }, 90_000);

  it("R789 I1: an unlock asked while it is gone answers 503 LIBRARY_OFFLINE with S6; no key in the ring", async () => {
    await newLibrary();
    const sealed = await newProject(SEALED, true);
    expect((await call({ method: "POST", url: `/projects/${sealed}/lock` })).status).toBe(200);
    await svc!.state.idle();
    const s = svc!.state.session!;
    const keyId = s.repo.getProject(sealed).encryption.keyId!;
    await answers(ENOENT, 2);
    await goneSettled();
    const r = await call({ method: "POST", url: `/projects/${sealed}/unlock`, body: { secret: PASS } });
    expect(r.status, r.body).toBe(503);
    expect(r.json.error).toEqual({ code: "LIBRARY_OFFLINE", message: S6, reason: "offline" });
    expect(s.ring.has(keyId)).toBe(false);
    expect(s.repo.isUnlocked(sealed)).toBe(false);
  }, 60_000);

  it("a Bulk Import batch running when it goes is paused and kept in pendingResume for that root", async () => {
    const path = await newLibrary();
    const pid = await newProject(PROJECT, false, LOOKUP_GOV);
    const src = join(tmp, "Papers");
    await mkdir(src, { recursive: true });
    for (const [name, title] of [
      ["alpha.pdf", "Harbour ledgers of the northern coast"],
      ["beta.pdf", "Salt works and their keepers"],
    ] as const) await writeFile(join(src, name), await buildPdf({ title, author: "Ana Souza", lines: [`${title}.`] }));
    // OpenAlex says "slow down": the batch waits on it, a lookup in the air.
    let asked!: () => void;
    const askedP = new Promise<void>((r) => (asked = r));
    agent
      .get("https://api.openalex.org")
      .intercept({ path: () => true, method: "GET" })
      .reply(() => (asked(), { statusCode: 429, data: "slow down", responseOptions: { headers: { "retry-after": "60" } } }))
      .persist();
    const started = await call({ method: "POST", url: `/projects/${pid}/import`, body: { adapter: { kind: "folder", path: src } } });
    expect(started.status, started.body).toBe(200);
    const batchId = started.json.batchId as string;
    await within(askedP, 30_000, "the batch's lookup");
    expect(svc!.state.session!.batches.has(batchId)).toBe(true);
    await answers(ENOENT, 2);
    await goneSettled();
    expect(svc!.state.session!.batches.has(batchId)).toBe(false);
    expect(pendingResume()).toEqual({ root: path, batches: [{ projectId: pid, batchId }] });
  }, 60_000);

  it("the heartbeat does not demote the library to locked-by-other-device over 150 s of being gone", async () => {
    await svc!.close();
    // The engine's heartbeat on a clock the test moves.
    let offset = 0;
    const beats = new Map<number, () => unknown>();
    let n = 0;
    deps = {
      ...deps,
      clock: () => new Date(Date.now() + offset),
      setInterval: (fn, ms) => {
        if (ms !== HEARTBEAT_MS) throw new Error(`unexpected interval ${ms}`);
        beats.set(++n, fn);
        return n;
      },
      clearInterval: (h) => void beats.delete(h as number),
    };
    svc = await start();
    const path = await newLibrary();
    expect(beats.size).toBe(1);
    await rename(path, join(tmp, "Away"));
    await answers("real", 2);
    await goneSettled();
    for (let i = 0; i < 5; i++) {
      offset += HEARTBEAT_MS;
      await Promise.all([...beats.values()].map((f) => f()));
      await turns();
    }
    expect(stateOf()).toMatchObject({ mode: "read-only", readOnlyReason: "offline" });
    expect(stateOf()).not.toHaveProperty("lockedBy");
    expect(svc!.state.session!.lib.readOnlyReason).toBe("offline");
    await rename(join(tmp, "Away"), path);
  }, 60_000);

  it("a different library's library.json at the place: otherLibrary true; not opened (the same library back: opened again, T6)", async () => {
    const path = await newLibrary();
    const first = svc!.state.session!.lib;
    const id = first.id;
    const away = join(tmp, "Away");
    await rename(path, away);
    await answers("real", 2);
    await goneSettled();
    // T6: the same library back is opened again (library-back.test.ts says how).
    await rename(away, path);
    await answers("real", 1);
    await until(() => svc!.state.session !== undefined && svc!.state.session.lib !== first && !svc!.state.folderBackRunning(), 20_000, "the reopen");
    expect(stateOf()).toMatchObject({ libraryId: id, mode: "read-write" });
    expect(folderFrames()).toEqual([{ libraryFolder: { lockWaiting: false, gone: true } }, { libraryFolder: null }]);
    // Gone again, then another library at the place.
    await rename(path, away);
    await answers("real", 2);
    await goneSettled();
    await mkdir(path);
    const meta = JSON.parse(await readFile(join(away, "library.json"), "utf8")) as Record<string, unknown>;
    await writeFile(join(path, "library.json"), JSON.stringify({ ...meta, libraryId: "another-library-0001", name: "Someone else's" }));
    const otherBefore = await snapshot(path);
    await answers("real", 1);
    await until(() => folderFrames().length === 4, 20_000, "otherLibrary to be said");
    expect(folderFrames()[3]).toEqual({ libraryFolder: { lockWaiting: false, gone: true, otherLibrary: true } });
    expect(stateOf()).toMatchObject({ libraryId: id, mode: "read-only", readOnlyReason: "offline", libraryFolder: { otherLibrary: true } });
    await answers("real", 2);
    expect(folderFrames()).toHaveLength(4);
    // Not opened: nothing written there (no lock taken), the open library is still this one.
    expect(await snapshot(path)).toEqual(otherBefore);
    expect(svc!.state.session!.lib.id).toBe(id);
    // The other library goes too: otherLibrary is no longer true.
    await rm(path, { recursive: true, force: true });
    await answers("real", 1);
    expect(folderFrames().at(-1)).toEqual({ libraryFolder: { lockWaiting: false, gone: true } });
    await rename(away, path);
  }, 60_000);

  it("close while gone answers promptly, the probe is stopped after it, the closed state never carries gone; quit (svc.close) resolves", async () => {
    await newLibrary();
    const sealed = await newProject(SEALED, true);
    const key = svc!.state.session!.ring.get(svc!.state.session!.repo.getProject(sealed).encryption.keyId!)!;
    const stream = await openStream();
    await stream.next("library.state");
    await answers(ENOENT, 2);
    // R796 (ruling 13): kept, not locked, when it goes.
    expect((await stream.next("source.wait")).data).toEqual({ libraryFolder: { lockWaiting: false, gone: true, projectsKept: true } });
    await goneSettled();
    expect(zeroed(key)).toBe(false);
    // Addition 2: while the engine's close is held, the closed state says nothing of the folder's going.
    const lib = svc!.state.session!.lib;
    const realClose = lib.close.bind(lib);
    let letClose!: () => void;
    const closeGate = new Promise<void>((r) => (letClose = r));
    let inClose!: () => void;
    const closeReached = new Promise<void>((r) => (inClose = r));
    letGoBeforeClose.push(() => letClose());
    onTestFinished(() => letClose());
    vi.spyOn(lib, "close").mockImplementation(async (o) => {
      inClose();
      await closeGate;
      return realClose(o);
    });
    const closing = call({ method: "POST", url: "/libraries/close" });
    await within(closeReached, 20_000, "the engine's close");
    expect(stateOf()).toEqual({ open: false });
    expect(folderFrames().at(-1)).toEqual({ libraryFolder: null });
    letClose();
    const closed = await within(closing, 20_000, "the close");
    expect(closed.status, closed.body).toBe(200);
    // R796 (ruling 18): the kept key is wiped as a close wipes keys; the time's timer is gone with the probe.
    expect(zeroed(key)).toBe(true);
    expect(probe.intervals.size).toBe(0);
    expect(folderFrames().at(-1)).toEqual({ libraryFolder: null });
    expect(stateOf()).toEqual({ open: false });
    let closedState = await stream.next("library.state");
    while (closedState.data.open !== false) closedState = await stream.next("library.state");
    expect(closedState.raw).not.toContain("gone");
    const stats = probe.stats;
    await tick();
    expect(probe.stats).toBe(stats);
    await within(svc!.close(), 20_000, "the quit");
    svc = undefined;
  }, 60_000);

  it("quit while gone resolves", async () => {
    await newLibrary();
    await answers(ENOENT, 2);
    await within(svc!.close(), 20_000, "the quit");
    svc = undefined;
  }, 60_000);

  it("GET /libraries after a restart with the folder absent names it in notFound", async () => {
    const path = await newLibrary();
    const id = svc!.state.session!.lib.id;
    await answers(ENOENT, 2);
    await svc!.close();
    await rename(path, join(tmp, "Away"));
    svc = await start();
    await svc.state.reopenLast(); // as main.ts does at a start
    const r = await call({ url: "/libraries" });
    expect(r.status).toBe(200);
    expect(r.json.notFound).toEqual({ libraryId: id, name: LIB_NAME });
    expect(r.json).not.toHaveProperty("current");
  }, 60_000);

  it("raw frames and log lines name neither the folder's path nor its name", async () => {
    const path = await newLibrary();
    await newProject(PROJECT);
    await newProject(SEALED, true);
    const stream = await openStream();
    await stream.next("library.state");
    const before = logs.length;
    await rename(path, join(tmp, "Away"));
    await answers("real", 2);
    await stream.next("source.wait");
    await goneSettled();
    await answers("real", 2);
    for (const raw of stream.raw().filter((r) => r.includes("libraryFolder"))) {
      const frame = JSON.parse(/\ndata: (.*)\n/.exec(raw)![1]!) as Record<string, unknown>;
      const text = JSON.stringify(raw.startsWith("event: source.wait") ? frame : frame.libraryFolder);
      for (const bad of [path, tmp, LIB_FOLDER, LIB_NAME, PROJECT, SEALED]) expect(text).not.toContain(bad);
    }
    for (const f of folderFrames()) for (const bad of [path, LIB_FOLDER, LIB_NAME, PROJECT, SEALED]) expect(JSON.stringify(f)).not.toContain(bad);
    const lines = logs.slice(before);
    for (const bad of [path, tmp, LIB_FOLDER, LIB_NAME, PROJECT, SEALED]) expect(lines).not.toContain(bad);
    await rename(join(tmp, "Away"), path);
  }, 60_000);

  it("closeLibrary stops the work through the one factored method; the folder's going calls the same one with 'gone'", async () => {
    await newLibrary();
    const spy = vi.spyOn(svc!.state, "stopSessionWork");
    await answers(ENOENT, 2);
    await goneSettled();
    expect(spy.mock.calls.map((c) => c[1])).toEqual(["gone"]);
    expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
    expect(spy.mock.calls.map((c) => c[1])).toEqual(["gone", "close"]);
  }, 60_000);

  it("R801 (general review Minor 6): a media worker that becomes ready after the going leaves no worker client that nothing closes", async () => {
    await svc!.close();
    let ready!: () => void;
    const started = new Promise<void>((r) => (ready = r));
    letGoBeforeClose.push(() => ready());
    onTestFinished(() => ready());
    const clients: Array<{ closed: number }> = [];
    const provider: WorkerProvider = {
      start: async () => {
        await started;
        return {
          clientFor: () => {
            const c = { closed: 0 };
            clients.push(c);
            return { close: async () => void c.closed++, resumePending: async () => {} } as unknown as WorkerClient;
          },
          versions: async () => ({}),
          updateTools: async () => ({}) as never,
          stop: async () => {},
        };
      },
    };
    svc = await start({ worker: provider, autoStartWorker: false });
    await newLibrary();
    const starting = svc.state.ensureWorker();
    await answers(ENOENT, 2);
    await goneSettled();
    // The worker becomes ready only now, with the library's folder gone.
    ready();
    await within(starting, 20_000, "the worker to be ready");
    await turns();
    expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
    await svc.state.idle();
    // Every client made for the library was closed (or none was made for the gone session).
    expect(clients.filter((c) => c.closed === 0)).toEqual([]);
  }, 60_000);

  it("R789 Minor 1: a close after the folder went runs the stop's steps once and answers promptly (work still stuck is not waited for again)", async () => {
    await svc!.close();
    // A grace far longer than the test's limit on the close: waiting on it a second time could not pass.
    svc = await start({ closeGraceMs: 600_000 });
    await newLibrary();
    const st = svc!.state as unknown as { beginClosing: (s: unknown) => Promise<void> };
    const beginClosing = vi.spyOn(st, "beginClosing");
    const stopScheduler = vi.spyOn(svc!.state.zoteroSync, "stopScheduler");
    await answers(ENOENT, 2);
    await goneSettled();
    expect(beginClosing).toHaveBeenCalledTimes(1);
    expect(stopScheduler).toHaveBeenCalledTimes(1);
    // Work that is stuck after the stop has run (its grace is over): a close must not wait the grace for it again.
    let unstick!: () => void;
    svc!.state.track(new Promise<void>((r) => (unstick = r)), "stuck work");
    letGoBeforeClose.push(() => unstick());
    onTestFinished(() => unstick());
    const closed = await within(call({ method: "POST", url: "/libraries/close" }), 20_000, "the close");
    expect(closed.status, closed.body).toBe(200);
    expect(beginClosing).toHaveBeenCalledTimes(1);
    expect(stopScheduler).toHaveBeenCalledTimes(1);
    unstick();
  }, 60_000);

  it("R789 Minor 2: the folder goes during a move that is then not made: activate starts none of the stopped work again; the state is still published", async () => {
    await svc!.close();
    let entered!: () => void;
    const inMove = new Promise<void>((r) => (entered = r));
    let fail!: () => void;
    const gate = new Promise<void>((r) => (fail = r));
    letGoBeforeClose.push(() => fail());
    onTestFinished(() => fail());
    svc = await start({
      beforeExecuteMove: async () => {
        entered();
        await gate;
        throw new Error("the destination went away");
      },
    });
    await newLibrary();
    const moving = call({ method: "POST", url: "/libraries/move", body: { dest: join(tmp, "Moved here"), attempt: "a1" } });
    await within(inMove, 20_000, "the move to start copying");
    await answers(ENOENT, 2);
    await goneSettled();
    const s = svc!.state.session!;
    const st = svc!.state as unknown as Record<string, (...a: unknown[]) => unknown>;
    const started = [
      vi.spyOn(st, "startBackupScheduler" as never),
      vi.spyOn(st, "startLookUpAgainTimer" as never),
      vi.spyOn(st, "startFind" as never),
      vi.spyOn(svc!.state.zoteroSync, "startScheduler"),
      vi.spyOn(s.http, "setDiskCache"),
    ];
    const statesBefore = events.filter((e) => e.type === "library.state").length;
    fail();
    const lines = (await within(moving, 30_000, "the move's answer")).body;
    expect(lines).toContain("error");
    expect(svc!.state.session).toBe(s);
    for (const spy of started) expect(spy).not.toHaveBeenCalled();
    expect(stateOf()).toMatchObject({ open: true, mode: "read-only", readOnlyReason: "offline", libraryFolder: { gone: true } });
    // Published (in the background, as every `publishState`).
    await until(() => events.filter((e) => e.type === "library.state").length > statesBefore, 20_000, "the state to be published");
    for (const spy of started) expect(spy).not.toHaveBeenCalled();
  }, 60_000);

  it("R796 (T5's second look): the folder goes during a move that is then not made: the move's paused imports and stopped work are not started on the gone session; they wait for the reopen at this place", async () => {
    await svc!.close();
    let entered!: () => void;
    const inMove = new Promise<void>((r) => (entered = r));
    let fail!: () => void;
    const gate = new Promise<void>((r) => (fail = r));
    letGoBeforeClose.push(() => fail());
    onTestFinished(() => fail());
    svc = await start({
      beforeExecuteMove: async () => {
        entered();
        await gate;
        throw new Error("the destination went away");
      },
    });
    const path = await newLibrary();
    const moving = call({ method: "POST", url: "/libraries/move", body: { dest: join(tmp, "Moved here"), attempt: "a1" } });
    await within(inMove, 20_000, "the move to start copying");
    await answers(ENOENT, 2);
    await goneSettled();
    const resumed = vi.spyOn(svc!.state, "resumeBatches");
    const restarted = vi.spyOn(svc!.state, "restartStoppedWork");
    fail();
    const lines = (await within(moving, 30_000, "the move's answer")).body;
    expect(lines).toContain("error");
    expect(resumed).not.toHaveBeenCalled();
    expect(restarted).not.toHaveBeenCalled();
    // Kept for the library opened again at this place (where `activate` resumes them and restarts the stopped work).
    expect(pendingResume()).toEqual({ root: path, batches: [] });
  }, 60_000);
});

describe("R796 (ruling 13): with GONE_KEYS_KEPT_MINUTES at 0, exactly R759's ruling 4 (today's cases of the lock at the going, unchanged)", () => {
  beforeEach(async () => {
    await svc!.close();
    startExtra = { folderGone: { keysKeptMinutes: 0 } };
    svc = await start();
  });

  it("an unlocked encrypted project is locked when it goes: projectsLocked true; its key is no longer in the ring; a project that is not encrypted is untouched", async () => {
    await newLibrary();
    const plain = await newProject();
    const sealed = await newProject(SEALED, true);
    const s = svc!.state.session!;
    const keyId = s.repo.getProject(sealed).encryption.keyId!;
    expect(s.repo.isUnlocked(sealed)).toBe(true);
    expect(s.ring.has(keyId)).toBe(true);
    const revoked: string[] = [];
    const revoke = svc!.state.media.revokeProject.bind(svc!.state.media);
    vi.spyOn(svc!.state.media, "revokeProject").mockImplementation((id) => (revoked.push(id), revoke(id)));
    await answers(ENOENT, 2);
    // Addition 1: ONE frame at the moment it is found gone, with every key that applies.
    expect(folderFrames()).toEqual([{ libraryFolder: { lockWaiting: false, gone: true, projectsLocked: true } }]);
    expect(stateOf()).toMatchObject({ libraryFolder: { lockWaiting: false, gone: true, projectsLocked: true } });
    expect(s.repo.isUnlocked(sealed)).toBe(false);
    await goneSettled();
    await until(() => !s.ring.has(keyId), 20_000, "the key to be wiped");
    expect(s.ring.has(keyId)).toBe(false);
    // Through the lock route's own steps: its media tickets ended; the plain project's were not touched by a lock.
    expect(revoked).toEqual([sealed]);
    expect(s.repo.isUnlocked(plain)).toBe(true);
    expect(s.repo.lockPending(plain)).toBe(false);
    expect(folderFrames().at(-1)).toEqual({ libraryFolder: { lockWaiting: false, gone: true, projectsLocked: true } });
  }, 60_000);

  it("close while gone answers promptly, the probe is stopped after it, the closed state never carries gone; quit (svc.close) resolves", async () => {
    await newLibrary();
    await newProject(SEALED, true);
    const stream = await openStream();
    await stream.next("library.state");
    await answers(ENOENT, 2);
    expect((await stream.next("source.wait")).data).toEqual({ libraryFolder: { lockWaiting: false, gone: true, projectsLocked: true } });
    await goneSettled();
    // Addition 2: while the engine's close is held, the closed state says nothing of the folder's going.
    const lib = svc!.state.session!.lib;
    const realClose = lib.close.bind(lib);
    let letClose!: () => void;
    const closeGate = new Promise<void>((r) => (letClose = r));
    let inClose!: () => void;
    const closeReached = new Promise<void>((r) => (inClose = r));
    letGoBeforeClose.push(() => letClose());
    onTestFinished(() => letClose());
    vi.spyOn(lib, "close").mockImplementation(async (o) => {
      inClose();
      await closeGate;
      return realClose(o);
    });
    const closing = call({ method: "POST", url: "/libraries/close" });
    await within(closeReached, 20_000, "the engine's close");
    expect(stateOf()).toEqual({ open: false });
    expect(folderFrames().at(-1)).toEqual({ libraryFolder: null });
    letClose();
    const closed = await within(closing, 20_000, "the close");
    expect(closed.status, closed.body).toBe(200);
    expect(probe.intervals.size).toBe(0);
    expect(folderFrames().at(-1)).toEqual({ libraryFolder: null });
    expect(stateOf()).toEqual({ open: false });
    let closedState = await stream.next("library.state");
    while (closedState.data.open !== false) closedState = await stream.next("library.state");
    expect(closedState.raw).not.toContain("gone");
    const stats = probe.stats;
    await tick();
    expect(probe.stats).toBe(stats);
    await within(svc!.close(), 20_000, "the quit");
    svc = undefined;
  }, 60_000);
});

describe("R796 (rulings 13 to 15, 18): the keys of the projects unlocked when the folder went are kept for a limited time", () => {
  /** An unlocked sealed project: its id, its key's buffer in the ring (kept by reference, to see it zeroed), and a copy. */
  async function sealedProject(name = SEALED) {
    const id = await newProject(name, true);
    const s = svc!.state.session!;
    const keyId = s.repo.getProject(id).encryption.keyId!;
    const key = s.ring.get(keyId)!;
    return { id, keyId, key, copy: Buffer.from(key) };
  }
  const lockedFrame = { libraryFolder: { lockWaiting: false, gone: true, projectsLocked: true } };
  const keptFrame = { libraryFolder: { lockWaiting: false, gone: true, projectsKept: true } };

  it("the time runs out with the folder still gone: every kept key is wiped through the lock's own steps ('gone'); ONE frame with projectsLocked and no projectsKept", async () => {
    await newLibrary();
    const a = await sealedProject();
    const b = await sealedProject("Second sealed study");
    const s = svc!.state.session!;
    await answers(ENOENT, 2);
    await goneSettled();
    expect(folderFrames()).toEqual([keptFrame]);
    const locks = vi.spyOn(svc!.state, "lockEncryptedNow");
    // Counted from the going on the service's wall clock: one millisecond short, nothing.
    wall += KEPT_MS - 1;
    await answers(ENOENT, 1);
    expect(locks).not.toHaveBeenCalled();
    expect(s.repo.isUnlocked(a.id)).toBe(true);
    expect(folderFrames()).toEqual([keptFrame]);
    wall += 1;
    await answers(ENOENT, 1);
    expect(locks.mock.calls.map((c) => [c[1], c[2]]).sort()).toEqual([[a.id, "gone"], [b.id, "gone"]].sort());
    expect(folderFrames()).toEqual([keptFrame, lockedFrame]);
    expect(stateOf()).toMatchObject({ libraryFolder: lockedFrame.libraryFolder });
    expect((stateOf() as { libraryFolder: unknown }).libraryFolder).toEqual(lockedFrame.libraryFolder);
    await until(() => zeroed(a.key) && zeroed(b.key), 20_000, "the keys to be wiped");
    expect(s.repo.isUnlocked(a.id)).toBe(false);
    expect(s.repo.isUnlocked(b.id)).toBe(false);
    // Once: later ticks change nothing, and the timer is gone (only the probe's interval is left).
    wall += KEPT_MS;
    await answers(ENOENT, 2);
    expect(folderFrames()).toEqual([keptFrame, lockedFrame]);
    expect(probe.intervals.size).toBe(1);
  }, 60_000);

  it("by wall time: a machine that slept through the time locks them on its first tick after waking", async () => {
    await newLibrary();
    const a = await sealedProject();
    await answers(ENOENT, 2);
    await goneSettled();
    // Asleep for an hour: the probe's clock did not move, the wall clock did. The first tick after waking locks.
    wall += 60 * 60_000;
    await tick();
    expect(folderFrames()).toEqual([keptFrame, lockedFrame]);
    await until(() => zeroed(a.key), 20_000, "the key to be wiped");
  }, 60_000);

  it("R801 (ruling 30): a wall clock set back one hour after the going: the kept keys are wiped at the next tick", async () => {
    await newLibrary();
    const a = await sealedProject();
    await answers(ENOENT, 2);
    await goneSettled();
    expect(folderFrames()).toEqual([keptFrame]);
    wall -= 60 * 60_000;
    await tick();
    expect(folderFrames()).toEqual([keptFrame, lockedFrame]);
    await until(() => zeroed(a.key), 20_000, "the key to be wiped");
  }, 60_000);

  it("R801 (keys review M5): a wall clock corrected backward by 1 ms, then by 5 s in all (as time synchronisation does): the keys are kept and the frame still says projectsKept", async () => {
    await newLibrary();
    const a = await sealedProject();
    const s = svc!.state.session!;
    await answers(ENOENT, 2);
    await goneSettled();
    expect(folderFrames()).toEqual([keptFrame]);
    wall -= 1;
    await tick();
    expect(folderFrames()).toEqual([keptFrame]);
    expect(zeroed(a.key)).toBe(false);
    wall -= 5_000 - 1;
    await tick();
    expect(folderFrames()).toEqual([keptFrame]);
    expect(stateOf()).toMatchObject({ libraryFolder: keptFrame.libraryFolder });
    expect(zeroed(a.key)).toBe(false);
    expect(s.repo.isUnlocked(a.id)).toBe(true);
  }, 60_000);

  it("R801 (keys review M5): a wall clock set back 5 s and 1 ms after the going: the kept keys are wiped at the next tick", async () => {
    await newLibrary();
    const a = await sealedProject();
    await answers(ENOENT, 2);
    await goneSettled();
    expect(folderFrames()).toEqual([keptFrame]);
    wall -= 5_000 + 1;
    await tick();
    expect(folderFrames()).toEqual([keptFrame, lockedFrame]);
    await until(() => zeroed(a.key), 20_000, "the key to be wiped");
  }, 60_000);

  it("R801 (ruling 30): the wall clock standing still while the monotonic clock says the minutes have passed: wiped at the next tick", async () => {
    await newLibrary();
    const a = await sealedProject();
    await answers(ENOENT, 2);
    await goneSettled();
    // One millisecond short on the monotonic clock (the tick itself adds its 5 s): nothing.
    probe.now += KEPT_MS - 5_000 - 1;
    await tick();
    expect(folderFrames()).toEqual([keptFrame]);
    expect(zeroed(a.key)).toBe(false);
    probe.now += 1 - 5_000;
    await tick();
    expect(folderFrames()).toEqual([keptFrame, lockedFrame]);
    await until(() => zeroed(a.key), 20_000, "the key to be wiped");
  }, 60_000);

  it("a lock asked while it is gone for a kept key: wiped at once, nothing written, answered as a lock; the last one takes projectsKept away (one frame); a lock of a locked project answers as today; a lock of a plain project, and an unlock, answer S6", async () => {
    const path = await newLibrary();
    const plain = await newProject();
    const a = await sealedProject();
    const b = await sealedProject("Second sealed study");
    const s = svc!.state.session!;
    const away = join(tmp, "Away");
    await rename(path, away);
    await answers("real", 2);
    await goneSettled();
    await svc!.state.idle();
    const before = await snapshot(away);
    expect(folderFrames()).toEqual([keptFrame]);
    const first = await call({ method: "POST", url: `/projects/${a.id}/lock` });
    expect(first.status, first.body).toBe(200);
    expect(first.json).toEqual({ unlocked: false });
    expect(zeroed(a.key)).toBe(true);
    expect(s.repo.isUnlocked(a.id)).toBe(false);
    expect(s.repo.isUnlocked(b.id)).toBe(true);
    expect(folderFrames()).toEqual([keptFrame]);
    // An unlock while gone stays refused (S6), for a kept project too.
    for (const id of [a.id, b.id]) {
      const r = await call({ method: "POST", url: `/projects/${id}/unlock`, body: { secret: PASS } });
      expect(r.status, r.body).toBe(503);
      expect(r.json.error).toEqual({ code: "LIBRARY_OFFLINE", message: S6, reason: "offline" });
    }
    // A lock of a project already locked (the screen may still offer it) answers as a lock of a locked project answers
    // today; one of a project that is not encrypted (nothing to lock) is S6, as every other request while gone.
    const again = await call({ method: "POST", url: `/projects/${a.id}/lock` });
    expect(again.status, again.body).toBe(200);
    expect(again.json).toEqual({ unlocked: false });
    expect(s.repo.isUnlocked(b.id)).toBe(true);
    expect(folderFrames()).toEqual([keptFrame]);
    const plainLock = await call({ method: "POST", url: `/projects/${plain}/lock` });
    expect(plainLock.status, plainLock.body).toBe(503);
    expect(plainLock.json.error.message).toBe(S6);
    const last = await call({ method: "POST", url: `/projects/${b.id}/lock` });
    expect(last.status, last.body).toBe(200);
    expect(last.json).toEqual({ unlocked: false });
    expect(zeroed(b.key)).toBe(true);
    expect(folderFrames()).toEqual([keptFrame, { libraryFolder: { lockWaiting: false, gone: true } }]);
    // The time's end then does nothing more; the timer is gone.
    wall += KEPT_MS;
    await answers("real", 2);
    expect(folderFrames()).toHaveLength(2);
    expect(probe.intervals.size).toBe(1);
    // Nothing written in the folder that went.
    await svc!.state.idle();
    expect(await snapshot(away)).toEqual(before);
    await rename(away, path);
  }, 60_000);

  it("a different library at the place: the kept keys stay until the time runs out, then wiped (ruling 18)", async () => {
    const path = await newLibrary();
    const a = await sealedProject();
    const away = join(tmp, "Away");
    await rename(path, away);
    await answers("real", 2);
    await goneSettled();
    await mkdir(path);
    const meta = JSON.parse(await readFile(join(away, "library.json"), "utf8")) as Record<string, unknown>;
    await writeFile(join(path, "library.json"), JSON.stringify({ ...meta, libraryId: "another-library-0001", name: "Someone else's" }));
    await answers("real", 1);
    await until(() => folderFrames().length === 2, 20_000, "otherLibrary to be said");
    expect(folderFrames()[1]).toEqual({ libraryFolder: { lockWaiting: false, gone: true, otherLibrary: true, projectsKept: true } });
    expect(zeroed(a.key)).toBe(false);
    expect(svc!.state.session!.repo.isUnlocked(a.id)).toBe(true);
    wall += KEPT_MS;
    await answers("real", 1);
    expect(folderFrames().at(-1)).toEqual({ libraryFolder: { lockWaiting: false, gone: true, otherLibrary: true, projectsLocked: true } });
    await until(() => zeroed(a.key), 20_000, "the key to be wiped");
    await rm(path, { recursive: true, force: true });
    await rename(away, path);
  }, 60_000);

  it("R379: at the time's end, a key under a change that is stuck is wiped only once that change returns", async () => {
    const path = await newLibrary();
    const a = await sealedProject();
    const s = svc!.state.session!;
    const folder = s.repo.getProject(a.id).folder;
    const src = join(tmp, "held.bin");
    await writeFile(src, "bytes of a held copy");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let reach!: () => void;
    const reached = new Promise<void>((r) => (reach = r));
    letGoBeforeClose.push(() => release());
    onTestFinished(() => release());
    sourceTest.before = async (_step, p) => {
      if (p !== src) return;
      reach();
      await gate;
    };
    const change = s.repo
      .mutate(a.id, { action: "store", store: { identifiable: false, hasLocation: false } }, async (tx) => {
        await tx.copyFile(src, `${folder}/held.bin`);
      })
      .then(
        () => "done",
        (e: unknown) => e,
      );
    await within(reached, 30_000, "the change to be stuck");
    await rename(path, join(tmp, "Away"));
    await answers("real", 2);
    await goneSettled();
    expect(folderFrames()).toEqual([keptFrame]);
    wall += KEPT_MS;
    await answers("real", 1);
    // Locked for everyone at once (R386 b), the frame said; the key itself is not wiped under the change (R379).
    expect(folderFrames()).toEqual([keptFrame, lockedFrame]);
    expect(s.repo.isUnlocked(a.id)).toBe(false);
    await svc!.state.idle();
    expect(zeroed(a.key)).toBe(false);
    expect(Buffer.from(a.key).equals(a.copy)).toBe(true);
    release();
    await within(change, 30_000, "the stuck change");
    await until(() => zeroed(a.key), 20_000, "the key to be wiped once the change returned");
    await rename(join(tmp, "Away"), path);
  }, 60_000);

  it("quit, and another library opened, while it is gone: the kept keys are wiped as a close wipes them (ruling 18)", async () => {
    await newLibrary();
    const a = await sealedProject();
    await answers(ENOENT, 2);
    await goneSettled();
    const opened = await call({ method: "POST", url: "/libraries", body: { path: join(tmp, "Second shelf"), name: "Second" } });
    expect(opened.status, opened.body).toBe(200);
    expect(zeroed(a.key)).toBe(true);
    const c = await sealedProject("Study on the second shelf");
    await answers(ENOENT, 2);
    await goneSettled();
    expect(zeroed(c.key)).toBe(false);
    await within(svc!.close(), 20_000, "the quit");
    svc = undefined;
    expect(zeroed(c.key)).toBe(true);
    expect(probe.intervals.size).toBe(0);
  }, 60_000);

  it("R801 (keys review I1): a close while it is gone locks the kept keys as its FIRST step: with the engine's close held, the key is already zeroed", async () => {
    await newLibrary();
    const a = await sealedProject();
    const s = svc!.state.session!;
    await answers(ENOENT, 2);
    await goneSettled();
    expect(folderFrames()).toEqual([keptFrame]);
    // The engine's close does not return (a lost network share).
    const realClose = s.lib.close.bind(s.lib);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let reach!: () => void;
    const reached = new Promise<void>((r) => (reach = r));
    letGoBeforeClose.push(() => release());
    onTestFinished(() => release());
    vi.spyOn(s.lib, "close").mockImplementation(async (o) => {
      reach();
      await gate;
      return realClose(o);
    });
    const locks = vi.spyOn(svc!.state, "lockEncryptedNow");
    const closing = call({ method: "POST", url: "/libraries/close" });
    await within(reached, 20_000, "the engine's close");
    // Locked through the lock's own steps (R379, R386 b), and wiped while the close is still held.
    expect(locks.mock.calls.map((c) => [c[1], c[2]])).toEqual([[a.id, "gone"]]);
    await until(() => zeroed(a.key), 20_000, "the kept key to be wiped while the engine's close is held");
    expect(s.ring.size).toBe(0);
    release();
    expect((await within(closing, 20_000, "the close")).status).toBe(200);
    expect(stateOf()).toEqual({ open: false });
  }, 60_000);

  it("with GONE_KEYS_KEPT_MINUTES at Infinity no lock comes from a lost folder (and no timer runs)", async () => {
    await svc!.close();
    svc = await start({ folderGone: { keysKeptMinutes: Number.POSITIVE_INFINITY } });
    await newLibrary();
    const a = await sealedProject();
    await answers(ENOENT, 2);
    await goneSettled();
    expect(folderFrames()).toEqual([keptFrame]);
    expect(probe.intervals.size).toBe(1);
    wall += 1000 * KEPT_MS;
    await answers(ENOENT, 2);
    expect(folderFrames()).toEqual([keptFrame]);
    expect(zeroed(a.key)).toBe(false);
  }, 60_000);
});

// ---- a download run cut when the folder goes (the media worker's in-process stand-in, as downloads-routes.test.ts) ----

const DANCER = "https://www.tiktok.com/@fake.dancer";
const T0 = 1767312000;
const idA = (n: number) => `71000000000000000${String(n).padStart(2, "0")}`;

describe("a download run when the folder goes (FR-795, R759 5; R668)", () => {
  let tw: ToolWorker;
  const savedEnv = { PATH: process.env.PATH, FAKE_PROFILE_FILE: process.env.FAKE_PROFILE_FILE, FAKE_TOOL_MODE: process.env.FAKE_TOOL_MODE };
  let gates: Array<{ pred: (j: SubmittedJob) => boolean; used: boolean; reach: () => void; gate: Promise<void> }>;

  beforeEach(async () => {
    const profileFile = join(tmp, "profile.json");
    writeFileSync(
      profileFile,
      JSON.stringify({
        platform: "tiktok",
        handle: "fake.dancer",
        displayName: "Fake Dancer",
        bio: "Synthetic test profile. Nothing here is real.",
        links: [],
        avatar: "https://p16.example/avatar.jpeg",
        followers: 1200,
        following: 34,
        items: Array.from({ length: 3 }, (_, i) => ({ id: idA(3 - i), caption: `Dance number ${3 - i}`, timestamp: T0 + (3 - i) * 86400 })),
      }),
    );
    process.env.PATH = `${FAKE_TOOLS_DIR}${delimiter}${savedEnv.PATH ?? ""}`;
    process.env.FAKE_PROFILE_FILE = profileFile;
    delete process.env.FAKE_TOOL_MODE;
    gates = [];
    tw = await startToolWorker({
      beforeCapture: async (job) => {
        for (const g of gates) {
          if (g.used || !g.pred(job)) continue;
          g.used = true;
          g.reach();
          await g.gate;
        }
      },
    });
  });
  afterEach(async () => {
    for (const g of gates) g.used = true;
    await svc?.close();
    svc = undefined;
    await tw?.close();
    process.env.PATH = savedEnv.PATH;
    if (savedEnv.FAKE_PROFILE_FILE === undefined) delete process.env.FAKE_PROFILE_FILE;
    else process.env.FAKE_PROFILE_FILE = savedEnv.FAKE_PROFILE_FILE;
    if (savedEnv.FAKE_TOOL_MODE === undefined) delete process.env.FAKE_TOOL_MODE;
    else process.env.FAKE_TOOL_MODE = savedEnv.FAKE_TOOL_MODE;
  });

  function provider(): WorkerProvider {
    return {
      async start() {
        return {
          clientFor: (repo, index) => new WorkerClient({ repo, worker: { baseUrl: tw.baseUrl, token: tw.token }, pollMs: 5, ...(index ? { index } : {}) }),
          versions: async () => ({}),
          updateTools: async () => ({ ytDlp: { old: null, new: null, managed: false }, galleryDl: { version: null, pinned: true } }),
          stop: async () => {},
        };
      },
    };
  }

  it("a download run is cut: downloadsStopped true; the run's handle is forgotten", async () => {
    // The worker stand-in answers on this machine; nothing else reaches the network.
    agent.enableNetConnect(new URL(tw.baseUrl).host);
    await svc!.close();
    svc = await start({ worker: provider(), autoStartWorker: false, closeGraceMs: 2_000, downloadSleep: async () => {}, downloadFreeBytes: async () => null });
    await newLibrary();
    const pid = await newProject();
    await newProject(SEALED, true);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let reach!: () => void;
    const reached = new Promise<void>((r) => (reach = r));
    gates.push({ pred: (j) => j.input.includes(`/video/${idA(2)}`), used: false, reach, gate });
    letGoBeforeClose.push(() => release());
    onTestFinished(() => release());
    const run = await call({ method: "POST", url: `/projects/${pid}/capture-profile`, body: { url: DANCER } });
    expect(run.status, run.body).toBe(200);
    const runId = run.json.queueId as string;
    await within(reached, 30_000, "the second download");
    expect(svc!.state.downloads.held(runId)).toBe(true);
    await answers(ENOENT, 2);
    // Addition 1: one frame, every key that applies (R796 ruling 13: the unlocked project's key is kept).
    expect(folderFrames()).toEqual([{ libraryFolder: { lockWaiting: false, gone: true, projectsKept: true, downloadsStopped: true } }]);
    expect(svc!.state.downloads.held(runId)).toBe(false);
    expect(svc!.state.downloads.memory()).toEqual([]);
    release();
    await goneSettled();
    expect(svc!.state.downloads.memory()).toEqual([]);
    expect(folderFrames()).toEqual([{ libraryFolder: { lockWaiting: false, gone: true, projectsKept: true, downloadsStopped: true } }]);
  }, 90_000);

  // R796 (ruling 13): the constant at 0 gives exactly R759's ruling 4: today's case, unchanged.
  describe("with GONE_KEYS_KEPT_MINUTES at 0 (R759 ruling 4, as first built)", () => {
    beforeEach(() => {
      startExtra = { folderGone: { keysKeptMinutes: 0 } };
    });

    it("a download run is cut: downloadsStopped true; the run's handle is forgotten", async () => {
      // The worker stand-in answers on this machine; nothing else reaches the network.
      agent.enableNetConnect(new URL(tw.baseUrl).host);
      await svc!.close();
      svc = await start({ worker: provider(), autoStartWorker: false, closeGraceMs: 2_000, downloadSleep: async () => {}, downloadFreeBytes: async () => null });
      await newLibrary();
      const pid = await newProject();
      await newProject(SEALED, true);
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let reach!: () => void;
      const reached = new Promise<void>((r) => (reach = r));
      gates.push({ pred: (j) => j.input.includes(`/video/${idA(2)}`), used: false, reach, gate });
      letGoBeforeClose.push(() => release());
      onTestFinished(() => release());
      const run = await call({ method: "POST", url: `/projects/${pid}/capture-profile`, body: { url: DANCER } });
      expect(run.status, run.body).toBe(200);
      const runId = run.json.queueId as string;
      await within(reached, 30_000, "the second download");
      expect(svc!.state.downloads.held(runId)).toBe(true);
      await answers(ENOENT, 2);
      // Addition 1: one frame, every key that applies.
      expect(folderFrames()).toEqual([{ libraryFolder: { lockWaiting: false, gone: true, projectsLocked: true, downloadsStopped: true } }]);
      expect(svc!.state.downloads.held(runId)).toBe(false);
      expect(svc!.state.downloads.memory()).toEqual([]);
      release();
      await goneSettled();
      expect(svc!.state.downloads.memory()).toEqual([]);
      expect(folderFrames()).toEqual([{ libraryFolder: { lockWaiting: false, gone: true, projectsLocked: true, downloadsStopped: true } }]);
    }, 90_000);
  });
});

/** FR-795 (7): before the probe has noticed, a new project must not make the library's folder again at its old place. */
describe("FR-795 (7): the library's folder is renamed and the app has not noticed yet", () => {
  it("a new project is refused as a folder that is not there; nothing is made at the old place, and the folder renamed back is the library again", async () => {
    const root = await newLibrary();
    await newProject();
    const aside = join(tmp, "Renamed shelf");
    await rename(root, aside);
    const r = await call({ method: "POST", url: "/projects", body: { name: "Second", governanceYaml: GOV, encryption: { enabled: false } } });
    expect([r.status, r.json.error]).toEqual([404, { code: "NOT_FOUND", message: "That file or folder could not be found." }]);
    await expect(fsStat(root)).rejects.toMatchObject({ code: "ENOENT" });
    await rename(aside, root);
    await newProject("Third");
  });
});
