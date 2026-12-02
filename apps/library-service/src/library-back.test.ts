/**
 * FR-795 (R759 1, 7), T6: the same library back in its place is opened again by itself.
 * - A "there" answer while the folder is gone, and `library.json` at the place has the same library id: a quiet close (no
 *   `open: false` published; every request answered with S6, `LIBRARY_FOLDER_GONE_TEXT`), then the ordinary open and
 *   adoption — the lock taken again, an interrupted change rolled back and said once, the index checked — one reopen at
 *   a time. The open state then arrives with the same library id and no `libraryFolder`.
 * - A different library at the place is not opened (`otherLibrary`); the app goes on waiting.
 * - A reopen that fails gives `open: false` and `notFound` (the "Library not found" screen).
 * - A close during the reopen supersedes it: nothing is adopted after it, and the lock is released.
 *
 * The folder is really renamed away and back under the test's temp root; the probe is injected through the seam
 * `watchLibraryFolder` with a manual clock and a `stat` that asks the real file system (or answers what the test says).
 * No real timer drives a product wait; every hold is let go in `onTestFinished` and before `afterEach` closes anything.
 */
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat as fsStat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { KeyRing, Repo, deviceDeps, openLibrary, watchLibraryFolder, type Deps, type FolderWatchClock, type Library } from "@ao/library";
import { GONE_KEYS_KEPT_MINUTES, LIBRARY_FOLDER_GONE_TEXT } from "@ao/shared";
import { Dispatcher, MockAgent, getGlobalDispatcher, setGlobalDispatcher } from "../../../packages/library/node_modules/undici/index.js";
import { sourceTest, type SourceStep } from "../../../packages/library/src/fs/source-stop.js";
import { buildPdf } from "../../../tests/fixtures/generate.mjs";
import type { ServiceEvent } from "./events.js";
import { createService, type LibraryService, type ServiceOptions } from "./server.js";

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
const LIB_FOLDER = "Ana fieldwork shelf";
const LIB_NAME = "Ana Souza papers";
const PROJECT = "Health study";
const S6 = "The library's folder cannot be found, so this could not be done. The library opens again by itself when its folder is back.";
const GONE = { libraryFolder: { lockWaiting: false, gone: true } };

let tmp: string;
let deps: Deps;
let svc: LibraryService | undefined;
let agent: MockAgent;
let previous: Dispatcher;
let logs: string;
let events: ServiceEvent[];
/** Holds and streams let go before `afterEach` closes anything (R706). */
const letGoBeforeClose: Array<() => void> = [];
/** Source reads held at a step (FR-783's seam `sourceTest.before`). */
const holds = new Map<string, { reach: () => void; gate: Promise<void> }>();

const turns = async (n = 5) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

type Answer = "there" | "real" | { code: string };
/** The probe's seam: a manual clock, and a `stat` that answers `probe.answer` (or the real file system: "real"). */
const probe = {
  answer: "real" as Answer,
  inflight: 0,
  now: 0,
  intervals: new Map<number, () => void>(),
  deferred: [] as Array<() => void>,
  n: 0,
  reset() {
    this.answer = "real";
    this.inflight = 0;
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
  const a = probe.answer;
  if (a === "real") {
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

function seam(): Pick<ServiceOptions, "watchLibraryFolder"> {
  return { watchLibraryFolder: (root, onChange, opts = {}) => watchLibraryFolder(root, onChange, { ...opts, stat: answeringStat, clock: probeClock }) };
}

/** The service's wall clock (`now`), moved by a test: the time the keys are kept is counted on it (R796 ruling 13). */
let wall = Date.now();
const KEPT_MS = GONE_KEYS_KEPT_MINUTES * 60_000;
const zeroed = (b: Uint8Array) => b.length > 0 && b.every((x) => x === 0);
/** The key buffers the reopen carried (R796 ruling 17: seen zeroed by the test). */
let carriedKeys: Uint8Array[][] = [];

async function start(extra: Partial<ServiceOptions> = {}): Promise<LibraryService> {
  const s = await createService({
    token: TOKEN,
    deps,
    worker: null,
    logLevel: "trace",
    logStream: new Writable({ write: (c, _e, cb) => ((logs += c.toString()), cb()) }),
    ...seam(),
    now: () => new Date(wall),
    ...extra,
    // R796: the time the keys are kept ticks on the probe's manual clock (no real timer in a test).
    folderGone: { keysClock: probeClock, onKeysCarried: (keys) => void carriedKeys.push([...keys]), ...extra.folderGone },
  });
  s.state.events.subscribe((e) => events.push(e));
  return s;
}

beforeEach(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "ao-library-back-")));
  deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
  agent = new MockAgent();
  agent.disableNetConnect();
  previous = getGlobalDispatcher();
  setGlobalDispatcher(agent);
  logs = "";
  events = [];
  probe.reset();
  wall = Date.now();
  carriedKeys = [];
  holds.clear();
  sourceTest.before = async (step, path) => {
    const h = holds.get(`${step}\0${path}`);
    if (!h) return;
    h.reach();
    await h.gate;
  };
  svc = await start();
});
afterEach(async () => {
  for (const r of letGoBeforeClose.splice(0)) r();
  vi.restoreAllMocks();
  await svc?.close();
  svc = undefined;
  ports.clear();
  sourceTest.before = undefined;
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

async function newProject(name = PROJECT, gov = GOV): Promise<string> {
  const r = await call({ method: "POST", url: "/projects", body: { name, governanceYaml: gov, encryption: { enabled: false } } });
  expect(r.status, r.body).toBe(200);
  return r.json.project.id as string;
}

async function pdf(name: string, title: string): Promise<string> {
  const p = join(tmp, "Desktop", name);
  await mkdir(join(tmp, "Desktop"), { recursive: true });
  await writeFile(p, await buildPdf({ title, author: "Ana Souza", lines: [`${title}.`] }));
  return p;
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

/** Holds the read of `path` at `step`: `reached` once it waits there; `release` lets it go (also at the test's end). */
function holdAt(step: SourceStep, path: string): { reached: Promise<void>; release: () => void } {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let reach!: () => void;
  const reached = new Promise<void>((r) => (reach = r));
  holds.set(`${step}\0${path}`, { reach, gate });
  onTestFinished(() => release());
  letGoBeforeClose.push(() => release());
  return { reached, release: () => release() };
}

/** A gate a seam waits at: `reached` once something waits; `open` lets it go (also at the test's end). */
function gateOf(): { wait: () => Promise<void>; reached: Promise<void>; open: () => void } {
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  let reach!: () => void;
  const reached = new Promise<void>((r) => (reach = r));
  onTestFinished(() => open());
  letGoBeforeClose.push(() => open());
  return {
    wait: () => {
      reach();
      return gate;
    },
    reached,
    open: () => open(),
  };
}

const waits = () => events.filter((e) => e.type === "source.wait").map((e) => e.data as Record<string, unknown>);
const folderFrames = () => waits().filter((w) => "libraryFolder" in w);
const states = () => events.filter((e) => e.type === "library.state").map((e) => e.data as Record<string, unknown>);
const stateOf = () => svc!.state.libraryState() as { open: boolean; mode?: string; readOnlyReason?: string; libraryFolder?: unknown; libraryId?: string; integrityWarnings?: Array<{ kind: string; projectId: string }> };
const pendingResume = () => (svc!.state as unknown as { pendingResume?: unknown }).pendingResume;
const goneSettled = () => within(svc!.state.folderGoneSettled(), 60_000, "the stop of the session's work");
/** The reopen begun by a folder back in its place has ended (opened, failed or superseded). */
const backSettled = () => within(svc!.state.folderBackSettled(), 60_000, "the reopen");

/** The folder goes (really renamed away) and is found gone; resolves once the going's stop has ended. */
async function goAway(path: string, away = join(tmp, "Away")): Promise<string> {
  await rename(path, away);
  await answers("real", 2);
  expect(stateOf()).toMatchObject({ mode: "read-only", readOnlyReason: "offline", libraryFolder: { gone: true } });
  await goneSettled();
  await svc!.state.idle();
  return away;
}

/** The folder is put back, and one probe sees it: the reopen begins (and, unless held, ends). */
async function comeBack(away: string, path: string, old: Library): Promise<void> {
  await rename(away, path);
  await answers("real", 1);
  await until(() => svc!.state.session?.lib !== old || svc!.state.folderBackRunning(), 20_000, "the reopen to begin");
}

function localRequest(port: number, path: string, signal: AbortSignal): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, method: "GET", path, signal, headers: auth }, resolve);
    req.on("error", reject);
    req.end();
  });
}

/** An event stream on a real port; `next(type)` reads the next frame of that type; `all()` the frames read so far. */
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
  return { next: (type: string) => within(next(type), 20_000, `a ${type} frame`), all: () => all };
}

describe("the same library back in its place is opened again (FR-795, R759 1, 7)", () => {
  it("renamed away and back: opened again by itself; library.state open, same libraryId, no libraryFolder; a new note is then saved", async () => {
    const path = await newLibrary();
    const pid = await newProject();
    const att = await call({ method: "POST", url: `/projects/${pid}/attach`, body: { paths: [await pdf("tide.pdf", "Notes from the tide-line interviews")] } });
    expect(att.status, att.body).toBe(200);
    const sid = att.json.items[0].sourceId as string;
    const assetId = (await svc!.state.session!.repo.getSourceRecordWithAssets(pid, sid)).assets[0]!.id;
    const old = svc!.state.session!.lib;
    const id = old.id;
    const stream = await openStream();
    expect((await stream.next("library.state")).data).toMatchObject({ open: true, libraryId: id });
    const away = await goAway(path);
    const statesBefore = states().length;
    await comeBack(away, path, old);
    await backSettled();
    // Opened again: a new handle at the same place, read-write, the same library; the notice goes, with no sentence.
    const s = svc!.state.session!;
    expect(s.lib).not.toBe(old);
    expect(s.lib.root).toBe(path);
    expect(stateOf()).toMatchObject({ open: true, libraryId: id, mode: "read-write" });
    expect(stateOf()).not.toHaveProperty("libraryFolder");
    expect(stateOf()).not.toHaveProperty("readOnlyReason");
    // ONE frame per change of what is so: gone, then nothing waited on.
    expect(folderFrames()).toEqual([GONE, { libraryFolder: null }]);
    // No closed state was said in between: the screens stay where they were.
    await svc!.state.idle();
    const after = states().slice(statesBefore);
    expect(after.length).toBeGreaterThan(0);
    for (const st of after) expect(st).toMatchObject({ open: true, libraryId: id });
    expect(after.at(-1)).not.toHaveProperty("libraryFolder");
    let last = await stream.next("library.state");
    while (last.data.mode !== "read-write" || "libraryFolder" in last.data) {
      expect(last.data).toMatchObject({ open: true, libraryId: id });
      last = await stream.next("library.state");
    }
    // The probe watches the new handle (one probe, not two).
    expect(probe.intervals.size).toBe(1);
    // A note is saved again.
    const note = await call({ method: "POST", url: `/projects/${pid}/sources/${sid}/annotations`, body: { kind: "note", assetId, colorName: "yellow", anchors: [{ page: 1, rects: [{ x: 72, y: 700, w: 200, h: 12 }] }], body: "A thought typed while it was gone" } });
    expect(note.status, note.body).toBe(201);
    expect((await call({ url: `/projects/${pid}/sources/${sid}/annotations` })).json).toMatchObject({ annotations: [expect.objectContaining({ body: "A thought typed while it was gone" })] });
    // A second probe that sees the folder changes nothing more.
    await answers("real", 2);
    expect(folderFrames()).toHaveLength(2);
    expect(svc!.state.session!.lib).toBe(s.lib);
  }, 90_000);

  it("a change cut when it went (held at a seam, folder renamed, released): at the reopen its marker is rolled back and said once; its half-written file is gone", async () => {
    const path = await newLibrary();
    const pid = await newProject();
    const s = svc!.state.session!;
    const folder = s.repo.getProject(pid).folder;
    const src = await pdf("held.pdf", "A held copy");
    const hold = holdAt("copy", src);
    const change = s.repo
      .mutate(pid, { action: "store", store: { identifiable: false, hasLocation: false } }, async (tx) => {
        await tx.writeFile(`${folder}/half-written.txt`, "the first half");
        await tx.copyFile(src, `${folder}/held.bin`);
      })
      .then(
        () => "done",
        (e: unknown) => e,
      );
    await within(hold.reached, 30_000, "the copy to reach the seam");
    const away = join(tmp, "Away");
    await rename(path, away);
    await answers("real", 2);
    expect(stateOf()).toMatchObject({ readOnlyReason: "offline", libraryFolder: { gone: true } });
    hold.release();
    expect(await within(change, 30_000, "the cut change")).not.toBe("done");
    await goneSettled();
    // What the cut left in the folder that went: its marker, and the half-written file.
    const markers = async (root: string) => (await readdir(join(root, ".tmp")).catch(() => [] as string[])).filter((n) => n.startsWith("txn-"));
    expect(await markers(away)).toHaveLength(1);
    expect(await readFile(join(away, folder, "half-written.txt"), "utf8")).toBe("the first half");
    await comeBack(away, path, s.lib);
    await backSettled();
    expect(stateOf()).toMatchObject({ open: true, mode: "read-write" });
    expect(await markers(path)).toEqual([]);
    await expect(fsStat(join(path, folder, "half-written.txt"))).rejects.toMatchObject({ code: "ENOENT" });
    const rolled = () => (stateOf().integrityWarnings ?? []).filter((w) => w.kind === "rolled-back-incomplete-write" && w.projectId === pid);
    expect(rolled()).toHaveLength(1);
    // Said once: a further probe and a new state say it no more than once.
    await answers("real", 2);
    svc!.state.publishState();
    await svc!.state.idle();
    expect(rolled()).toHaveLength(1);
    // Writable again: the project is not held by a pending marker.
    expect((await call({ method: "POST", url: `/projects/${pid}/attach`, body: { paths: [await pdf("after.pdf", "After the reopen")] } })).status).toBe(200);
  }, 90_000);

  it("a batch paused when it went resumes at the reopen", async () => {
    const path = await newLibrary();
    const pid = await newProject(PROJECT, LOOKUP_GOV);
    const src = join(tmp, "Papers");
    await mkdir(src, { recursive: true });
    for (const [name, title] of [
      ["alpha.pdf", "Harbour ledgers of the northern coast"],
      ["beta.pdf", "Salt works and their keepers"],
    ] as const) await writeFile(join(src, name), await buildPdf({ title, author: "Ana Souza", lines: [`${title}.`] }));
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
    const old = svc!.state.session!.lib;
    const away = await goAway(path);
    expect(pendingResume()).toEqual({ root: path, batches: [{ projectId: pid, batchId }] });
    const resumed = vi.spyOn(svc!.state, "resumeBatches").mockImplementation(() => {});
    await comeBack(away, path, old);
    await backSettled();
    expect(stateOf()).toMatchObject({ open: true, mode: "read-write" });
    expect(resumed.mock.calls).toEqual([[[{ projectId: pid, batchId }]]]);
    expect(pendingResume()).toBeUndefined();
  }, 90_000);

  it("another device's lock at the place: reopened read-only locked-by-other-device", async () => {
    const path = await newLibrary();
    const old = svc!.state.session!.lib;
    const id = old.id;
    const away = await goAway(path);
    const now = new Date().toISOString();
    await writeFile(join(away, ".lock"), JSON.stringify({ deviceId: "dev-other", hostname: "field-laptop", pid: 4242, openedAt: now, heartbeatAt: now }));
    await comeBack(away, path, old);
    await backSettled();
    expect(stateOf()).toMatchObject({ open: true, libraryId: id, mode: "read-only", readOnlyReason: "locked-by-other-device" });
    expect(stateOf()).not.toHaveProperty("libraryFolder");
    expect(folderFrames()).toEqual([GONE, { libraryFolder: null }]);
    // The other device's lock is left as it is.
    expect(JSON.parse(await readFile(join(path, ".lock"), "utf8"))).toMatchObject({ deviceId: "dev-other" });
  }, 90_000);

  it("a different library at the place, then the right one back: the first not opened, the second opened", async () => {
    const path = await newLibrary();
    const old = svc!.state.session!.lib;
    const id = old.id;
    const away = await goAway(path);
    await mkdir(path);
    const meta = JSON.parse(await readFile(join(away, "library.json"), "utf8")) as Record<string, unknown>;
    await writeFile(join(path, "library.json"), JSON.stringify({ ...meta, libraryId: "another-library-0001", name: "Someone else's" }));
    await answers("real", 1);
    await until(() => folderFrames().length === 2, 20_000, "otherLibrary to be said");
    expect(folderFrames()[1]).toEqual({ libraryFolder: { lockWaiting: false, gone: true, otherLibrary: true } });
    await answers("real", 2);
    await backSettled();
    // Not opened: no lock taken there, the session is still the first library's, offline, and it goes on waiting.
    expect(await readdir(path)).toEqual(["library.json"]);
    expect(svc!.state.session!.lib).toBe(old);
    expect(stateOf()).toMatchObject({ open: true, libraryId: id, mode: "read-only", readOnlyReason: "offline", libraryFolder: { gone: true, otherLibrary: true } });
    expect(folderFrames()).toHaveLength(2);
    // The other library taken away, this one put back: opened.
    await rm(path, { recursive: true, force: true });
    await comeBack(away, path, old);
    await backSettled();
    expect(svc!.state.session!.lib).not.toBe(old);
    expect(stateOf()).toMatchObject({ open: true, libraryId: id, mode: "read-write" });
    expect(stateOf()).not.toHaveProperty("libraryFolder");
    expect(folderFrames().at(-1)).toEqual({ libraryFolder: null });
  }, 90_000);

  it("the reopen's open fails (seam throws): open:false, and GET /libraries names it in notFound", async () => {
    await svc!.close();
    let failOpen = false;
    svc = await start({
      openLibrary: async (root, d, o) => {
        if (failOpen) throw new Error("the folder could not be opened");
        return openLibrary(root, d, o);
      },
    });
    const path = await newLibrary();
    const old = svc.state.session!.lib;
    const id = old.id;
    const away = await goAway(path);
    failOpen = true;
    const statesBefore = states().length;
    await comeBack(away, path, old);
    await backSettled();
    expect(svc.state.session).toBeUndefined();
    expect(stateOf()).toEqual({ open: false });
    // Said: nothing waited on any more, and closed; a closed state never carries gone.
    expect(folderFrames().at(-1)).toEqual({ libraryFolder: null });
    expect(states().slice(statesBefore)).toEqual([{ open: false }]);
    const r = await call({ url: "/libraries" });
    expect(r.status).toBe(200);
    expect(r.json.notFound).toEqual({ libraryId: id, name: LIB_NAME });
    expect(r.json).not.toHaveProperty("current");
    // From here a request is told no library is open, as after any close.
    const list = await call({ url: "/projects" });
    expect(list.json.error).toMatchObject({ code: "LIBRARY_OFFLINE", message: "No library is open." });
    // The probe of the folder stopped with the close.
    expect(probe.intervals.size).toBe(0);
    // The log names neither the path nor the library.
    for (const bad of [path, LIB_FOLDER, LIB_NAME]) expect(logs).not.toContain(bad);
  }, 90_000);

  it("a request during the quiet close answers S6, never 'No library is open.'", async () => {
    expect(LIBRARY_FOLDER_GONE_TEXT).toBe(S6);
    const path = await newLibrary();
    const pid = await newProject();
    const old = svc!.state.session!.lib;
    const id = old.id;
    const away = await goAway(path);
    // The quiet close is held in the engine's close.
    const realClose = old.close.bind(old);
    const g = gateOf();
    vi.spyOn(old, "close").mockImplementation(async (o) => {
      await g.wait();
      return realClose(o);
    });
    const statesBefore = states().length;
    await comeBack(away, path, old);
    await within(g.reached, 20_000, "the quiet close");
    expect(svc!.state.session).toBeUndefined();
    for (const r of [{ url: "/projects" }, { method: "POST" as const, url: `/projects/${pid}/sources/src-1/annotations`, body: { kind: "note", body: "typed meanwhile", anchors: [] } }, { method: "POST" as const, url: `/projects/${pid}/lock` }]) {
      const res = await call(r);
      expect(res.status, res.body).toBe(503);
      expect(res.json.error).toEqual({ code: "LIBRARY_OFFLINE", message: S6, reason: "offline" });
    }
    // The state still says the library open (offline, gone): a stream opened now is not told it closed.
    expect(stateOf()).toMatchObject({ open: true, libraryId: id, mode: "read-only", readOnlyReason: "offline", libraryFolder: GONE.libraryFolder });
    const stream = await openStream();
    expect((await stream.next("library.state")).data).toMatchObject({ open: true, libraryId: id, libraryFolder: { gone: true } });
    expect(folderFrames()).toEqual([GONE]);
    for (const st of states().slice(statesBefore)) expect(st).toMatchObject({ open: true });
    g.open();
    await backSettled();
    expect(stateOf()).toMatchObject({ open: true, libraryId: id, mode: "read-write" });
    expect(folderFrames()).toEqual([GONE, { libraryFolder: null }]);
    for (const st of states().slice(statesBefore)) expect(st).toMatchObject({ open: true, libraryId: id });
    expect((await call({ url: "/projects" })).status).toBe(200);
  }, 90_000);

  it("a close during the reopen: nothing is adopted after it; the lock is released", async () => {
    await svc!.close();
    let held: (() => Promise<void>) | undefined;
    svc = await start({
      openLibrary: async (root, d, o) => {
        const lib = await openLibrary(root, d, o);
        await held?.();
        return lib;
      },
    });
    const path = await newLibrary();
    const old = svc.state.session!.lib;
    const away = await goAway(path);
    const g = gateOf();
    held = g.wait;
    await comeBack(away, path, old);
    await within(g.reached, 20_000, "the reopen's open");
    // The lock is taken again by the open that is held.
    expect(JSON.parse(await readFile(join(path, ".lock"), "utf8"))).toMatchObject({ deviceId: deps.deviceId });
    const closed = await within(call({ method: "POST", url: "/libraries/close" }), 20_000, "the close");
    expect(closed.status, closed.body).toBe(200);
    expect(stateOf()).toEqual({ open: false });
    expect(folderFrames().at(-1)).toEqual({ libraryFolder: null });
    g.open();
    await backSettled();
    await svc.state.idle();
    // Nothing adopted; the lock the held open took is released; the next start shows the chooser.
    expect(svc.state.session).toBeUndefined();
    expect(stateOf()).toEqual({ open: false });
    await expect(fsStat(join(path, ".lock"))).rejects.toMatchObject({ code: "ENOENT" });
    const r = await call({ url: "/libraries" });
    expect(r.json).not.toHaveProperty("current");
    expect(r.json).not.toHaveProperty("notFound");
    expect(probe.intervals.size).toBe(0);
    // A closed state never carries gone.
    for (const st of states().filter((x) => x.open === false)) expect(st).toEqual({ open: false });
  }, 90_000);

  it("a close during the quiet close waits for it; nothing is adopted after it; another library opened then stays open", async () => {
    const path = await newLibrary();
    const old = svc!.state.session!.lib;
    const away = await goAway(path);
    const realClose = old.close.bind(old);
    const g = gateOf();
    vi.spyOn(old, "close").mockImplementation(async (o) => {
      await g.wait();
      return realClose(o);
    });
    await comeBack(away, path, old);
    await within(g.reached, 20_000, "the quiet close");
    // "Switch library": another library is opened (its route closes first).
    const other = join(tmp, "Second shelf");
    let settled = false;
    const opening = call({ method: "POST", url: "/libraries", body: { path: other, name: "Second" } }).finally(() => (settled = true));
    await turns(20);
    expect(settled).toBe(false); // the close waits for the quiet close it takes over
    g.open();
    const opened = await within(opening, 30_000, "the other library's opening");
    expect(opened.status, opened.body).toBe(200);
    await backSettled();
    await svc!.state.idle();
    expect(svc!.state.session!.lib.root).toBe(other);
    expect(stateOf()).not.toHaveProperty("libraryFolder");
    // The first library was not opened again: no lock of this computer's is left in its folder.
    await expect(fsStat(join(path, ".lock"))).rejects.toMatchObject({ code: "ENOENT" });
  }, 90_000);
});

describe("what T6's review found, mended (R796 ruling 20)", () => {
  it("I2: GET /libraries during the quiet close names the library as current, read-only and offline; Minor 5: a switch asked then has not answered after a request served later", async () => {
    const path = await newLibrary();
    const old = svc!.state.session!.lib;
    const id = old.id;
    const away = await goAway(path);
    const realClose = old.close.bind(old);
    const g = gateOf();
    vi.spyOn(old, "close").mockImplementation(async (o) => {
      await g.wait();
      return realClose(o);
    });
    await comeBack(away, path, old);
    await within(g.reached, 20_000, "the quiet close");
    expect(svc!.state.session).toBeUndefined();
    const r = await call({ url: "/libraries" });
    expect(r.status, r.body).toBe(200);
    expect(r.json.current).toEqual({ libraryId: id, name: LIB_NAME, mode: "read-only", readOnlyReason: "offline" });
    expect(r.json).not.toHaveProperty("notFound");
    expect(r.json).not.toHaveProperty("reopening");
    // "Switch library" during the quiet close: its close waits for the quiet close it takes over.
    const closes = vi.spyOn(svc!.state, "closeLibrary");
    let settled = false;
    const opening = call({ method: "POST", url: "/libraries", body: { path: join(tmp, "Second shelf"), name: "Second" } }).finally(() => (settled = true));
    await until(() => closes.mock.calls.some((c) => c[0] === undefined || c[0]?.quiet !== true), 20_000, "the switch's close");
    // A request asked after the switch's close began has been served, and the switch has still not answered.
    expect((await call({ url: "/libraries" })).status).toBe(200);
    expect(settled).toBe(false);
    g.open();
    expect((await within(opening, 30_000, "the switch")).status).toBe(200);
    await backSettled();
    expect(svc!.state.session!.lib.root).toBe(join(tmp, "Second shelf"));
  }, 90_000);

  it("Minor 2: the read of library.json when the folder answers again is bounded at 10 s; a read that does not answer is no verdict, and a later answer reads again", async () => {
    await svc!.close();
    const reads: string[] = [];
    const timers: Array<{ fire: () => void; ms: number; cancelled: boolean }> = [];
    let hang = true;
    let unhang!: () => void;
    const hung = new Promise<never>((_, rej) => (unhang = () => rej(new Error("let go at the test's end"))));
    hung.catch(() => {});
    onTestFinished(() => unhang());
    letGoBeforeClose.push(() => unhang());
    svc = await start({
      folderGone: {
        readLibraryJson: (p) => {
          reads.push(p);
          return hang ? hung : readFile(p, "utf8");
        },
        readTimer: (fire, ms) => {
          const t = { fire, ms, cancelled: false };
          timers.push(t);
          return () => void (t.cancelled = true);
        },
      },
    });
    const path = await newLibrary();
    const old = svc.state.session!.lib;
    const away = await goAway(path);
    await rename(away, path);
    await answers("real", 1);
    await until(() => reads.length === 1, 20_000, "the read of library.json");
    expect(timers.map((t) => t.ms)).toEqual([10_000]);
    // While it hangs, further answers do not read again, and nothing is reopened.
    await answers("real", 2);
    expect(reads).toHaveLength(1);
    expect(svc.state.folderBackRunning()).toBe(false);
    expect(svc.state.session!.lib).toBe(old);
    // The bound: no verdict; the next answer reads again (now answering), and the library is opened again.
    hang = false;
    timers[0]!.fire();
    await turns();
    await answers("real", 1);
    await until(() => svc!.state.session?.lib !== old || svc!.state.folderBackRunning(), 20_000, "the reopen to begin");
    await backSettled();
    expect(reads).toHaveLength(2);
    expect(stateOf()).toMatchObject({ open: true, mode: "read-write" });
    // A read that answered in time cancels its bound.
    expect(timers.at(-1)!.cancelled).toBe(true);
  }, 90_000);

  it("Minor 3: the quiet close publishes no library.state, to its end: none from the going until the adoption", async () => {
    await svc!.close();
    let held: (() => Promise<void>) | undefined;
    svc = await start({
      openLibrary: async (root, d, o) => {
        const lib = await openLibrary(root, d, o);
        await held?.();
        return lib;
      },
    });
    const path = await newLibrary();
    const old = svc.state.session!.lib;
    const away = await goAway(path);
    await svc.state.idle();
    const g = gateOf();
    held = g.wait;
    const statesBefore = states().length;
    await comeBack(away, path, old);
    // The quiet close has ended (the reopen's open is held after it): it said nothing.
    await within(g.reached, 20_000, "the reopen's open");
    expect(svc.state.session).toBeUndefined();
    expect((await call({ url: "/libraries" })).status).toBe(200);
    expect(states().slice(statesBefore)).toEqual([]);
    g.open();
    await backSettled();
    await svc.state.idle();
    // From the adoption on: the open state, read-write.
    for (const st of states().slice(statesBefore)) expect(st).toMatchObject({ open: true, mode: "read-write" });
  }, 90_000);

  it("Minor 4: two 'there' answers during a reopen whose open is held begin ONE reopen (the session's change is the guard)", async () => {
    await svc!.close();
    let held: (() => Promise<void>) | undefined;
    let opens = 0;
    svc = await start({
      openLibrary: async (root, d, o) => {
        opens++;
        const lib = await openLibrary(root, d, o);
        await held?.();
        return lib;
      },
    });
    const path = await newLibrary();
    const old = svc.state.session!.lib;
    const away = await goAway(path);
    const g = gateOf();
    held = g.wait;
    const before = opens;
    await comeBack(away, path, old);
    await within(g.reached, 20_000, "the reopen's open");
    await answers("real", 2);
    expect(opens - before).toBe(1);
    g.open();
    await backSettled();
    expect(opens - before).toBe(1);
    expect(stateOf()).toMatchObject({ open: true, mode: "read-write" });
  }, 90_000);

  it("an older copy of the same library put back in its place: opened again, and the anchors check says its log is shorter", async () => {
    const path = await newLibrary();
    const pid = await newProject();
    const old = svc!.state.session!.lib;
    const id = old.id;
    await svc!.state.idle();
    const older = join(tmp, "Older copy");
    await cp(path, older, { recursive: true });
    // A change after the copy was made: the copy's audit log is shorter than the library's anchor.
    const att = await call({ method: "POST", url: `/projects/${pid}/attach`, body: { paths: [await pdf("later.pdf", "Written after the copy")] } });
    expect(att.status, att.body).toBe(200);
    await svc!.state.idle();
    await goAway(path, join(tmp, "Away"));
    await comeBack(older, path, old);
    await backSettled();
    expect(svc!.state.session!.lib).not.toBe(old);
    expect(stateOf()).toMatchObject({ open: true, libraryId: id, mode: "read-write" });
    expect((stateOf().integrityWarnings ?? []).map((w) => w.kind)).toContain("truncated");
  }, 90_000);
});

describe("the keys kept while the folder was gone are carried over the reopen (R796 rulings 16, 17, 26)", () => {
  const PASS = "correct horse battery";
  const SEALED = "Sealed study";
  /** An unlocked sealed project with one source: its ids, and its key's buffer in the ring (by reference). */
  async function sealedProject(name = SEALED, title = "Interviews kept under lock") {
    const r = await call({ method: "POST", url: "/projects", body: { name, governanceYaml: GOV, encryption: { enabled: true, passphrase: PASS } } });
    expect(r.status, r.body).toBe(200);
    const id = r.json.project.id as string;
    const att = await call({ method: "POST", url: `/projects/${id}/attach`, body: { paths: [await pdf(`${id}.pdf`, title)] } });
    expect(att.status, att.body).toBe(200);
    const sid = att.json.items[0].sourceId as string;
    const s = svc!.state.session!;
    const keyId = s.repo.getProject(id).encryption.keyId!;
    return { id, sid, keyId, key: s.ring.get(keyId)!, title };
  }
  const unlockedOf = async (id: string) => ((await call({ url: "/projects" })).json.projects as Array<{ id: string; unlocked: boolean }>).find((p) => p.id === id)?.unlocked;

  it("the same library back in time: unlocked after the reopen without a passphrase, before anything of the adoption is seen or answered (ruling 26); its sources read; what an unlock starts has started; every other copy zeroed", async () => {
    const path = await newLibrary();
    const a = await sealedProject();
    const old = svc!.state.session!.lib;
    await svc!.state.idle();
    const away = await goAway(path);
    expect(folderFrames()).toEqual([{ libraryFolder: { lockWaiting: false, gone: true, projectsKept: true } }]);
    const looked = vi.spyOn(svc!.state, "startLookUpAgain");
    const kicked = vi.spyOn(svc!.state.transcriptionList, "kick");
    const found = vi.spyOn(svc!.state, "resumeFind");
    // Ruling 26 (widened): at the FIRST frame of any kind the new session publishes (adopt's `source.wait
    // { libraryFolder: null }`, then its `library.state`), the project is already unlocked, and the first requests the new
    // session answers say so; the adoption's library.state too.
    const atFirstState: Array<{ type: string; unlocked: boolean; answers: Promise<[unknown, unknown]> }> = [];
    const atFirstOpenState: boolean[] = [];
    const off = svc!.state.events.subscribe((e) => {
      const now = svc!.state.session;
      if (!now || now.lib === old) return;
      if (!atFirstState.length) {
        atFirstState.push({
          type: e.type,
          unlocked: now.repo.isUnlocked(a.id),
          answers: Promise.all([unlockedOf(a.id), call({ url: `/projects/${a.id}/sources/${a.sid}` })]),
        });
      }
      if (e.type === "library.state" && !atFirstOpenState.length) atFirstOpenState.push(now.repo.isUnlocked(a.id));
    });
    onTestFinished(() => off());
    await comeBack(away, path, old);
    await backSettled();
    await svc!.state.idle();
    const s = svc!.state.session!;
    expect(s.lib).not.toBe(old);
    expect(atFirstState).toHaveLength(1);
    expect(atFirstState[0]!.type).toBe("source.wait");
    expect(atFirstState[0]!.unlocked).toBe(true);
    expect(atFirstOpenState).toEqual([true]);
    const [unlocked, read] = (await atFirstState[0]!.answers) as [boolean, { status: number; body: string }];
    expect(unlocked).toBe(true);
    expect(read.status, read.body).toBe(200);
    expect(read.body).toContain(a.title);
    // Unlocked in the new session, with a buffer of its own; the old ring's and the carried copy are zeroed.
    expect(s.repo.isUnlocked(a.id)).toBe(true);
    const now = s.ring.get(a.keyId)!;
    expect(now).not.toBe(a.key);
    expect(zeroed(now)).toBe(false);
    expect(zeroed(a.key)).toBe(true);
    expect(carriedKeys).toHaveLength(1);
    expect(carriedKeys[0]).toHaveLength(1);
    expect(zeroed(carriedKeys[0]![0]!)).toBe(true);
    // What an unlock starts has started (R801: by the adoption's `activate`, which covers every unlocked project, and,
    // with no worker, the transcription list's loop as the unlock route starts it).
    expect(looked.mock.calls.some((c) => c[0] === undefined || c[0].includes(a.id))).toBe(true);
    expect(kicked.mock.calls.some((c) => c[1] === a.id)).toBe(true);
    expect(found.mock.calls.some((c) => c[0] === s && (c[1] === undefined || c[1] === a.id))).toBe(true);
    expect(folderFrames().at(-1)).toEqual({ libraryFolder: null });
    // The time's end, later, does nothing: its timer went when the reopen began.
    wall += KEPT_MS;
    await answers("real", 2);
    expect(s.repo.isUnlocked(a.id)).toBe(true);
    expect(probe.intervals.size).toBe(1);
  }, 90_000);

  it("R801 (general review Minor 3, keys review M4): the hand-over starts nothing twice: one backup pass, one look-up-again pass and one Find resumption cover a handed-over project", async () => {
    const path = await newLibrary();
    const a = await sealedProject();
    const old = svc!.state.session!.lib;
    await svc!.state.idle();
    const away = await goAway(path);
    const backups = vi.spyOn(svc!.state, "runScheduledBackups");
    const looked = vi.spyOn(svc!.state, "startLookUpAgain");
    const found = vi.spyOn(svc!.state, "resumeFind");
    const holds = vi.spyOn(svc!.state, "carryLookUpHolds");
    await comeBack(away, path, old);
    await backSettled();
    await svc!.state.idle();
    const s = svc!.state.session!;
    expect(s.lib).not.toBe(old);
    expect(s.repo.isUnlocked(a.id)).toBe(true);
    const covers = (arg: unknown) => arg === undefined || arg === a.id || (Array.isArray(arg) && arg.includes(a.id));
    expect(backups.mock.calls.filter((c) => covers(c[0]))).toHaveLength(1);
    expect(looked.mock.calls.filter((c) => covers(c[0]))).toHaveLength(1);
    expect(found.mock.calls.filter((c) => c[0] === s && covers(c[1]))).toHaveLength(1);
    expect(holds.mock.calls.filter((c) => c[0] === s && covers(c[1]))).toHaveLength(1);
  }, 90_000);

  it("back after the time: the project is locked, and nothing was carried", async () => {
    const path = await newLibrary();
    const a = await sealedProject();
    const old = svc!.state.session!.lib;
    const away = await goAway(path);
    wall += KEPT_MS;
    await answers("real", 1);
    await until(() => zeroed(a.key), 20_000, "the key to be wiped at the time's end");
    await comeBack(away, path, old);
    await backSettled();
    expect(svc!.state.session!.lib).not.toBe(old);
    expect(svc!.state.session!.repo.isUnlocked(a.id)).toBe(false);
    expect(svc!.state.session!.ring.size).toBe(0);
    expect(carriedKeys.flat()).toEqual([]);
    expect(await unlockedOf(a.id)).toBe(false);
  }, 90_000);

  it("a key that no longer fits the project on disk: that project stays locked, the others are unlocked, nothing is thrown or said", async () => {
    const path = await newLibrary();
    const a = await sealedProject();
    const b = await sealedProject("Second sealed study", "Another locked set");
    const old = svc!.state.session!.lib;
    const folderB = svc!.state.session!.repo.getProject(b.id).folder;
    const folderA = svc!.state.session!.repo.getProject(a.id).folder;
    const away = await goAway(path);
    // While it is away, b's key file is replaced (as by another copy of the library): its key no longer fits.
    await writeFile(join(away, folderB, "keys", "project-key.json"), await readFile(join(away, folderA, "keys", "project-key.json")));
    const logsBefore = logs.length;
    await comeBack(away, path, old);
    await backSettled();
    const s = svc!.state.session!;
    expect(s.lib).not.toBe(old);
    expect(stateOf()).toMatchObject({ open: true, mode: "read-write" });
    expect(s.repo.isUnlocked(a.id)).toBe(true);
    expect(s.repo.isUnlocked(b.id)).toBe(false);
    expect(s.ring.has(b.keyId)).toBe(false);
    expect(carriedKeys[0]!.every(zeroed)).toBe(true);
    expect(zeroed(a.key) && zeroed(b.key)).toBe(true);
    expect(folderFrames().at(-1)).toEqual({ libraryFolder: null });
    expect(logs.slice(logsBefore)).not.toContain("CarriedKey");
  }, 90_000);

  it("R801 (ruling 30, changing ruling 17): a reopen whose open is held past the time: every carried copy is zeroed while it is held, and the frame says projectsLocked; let go, the reopen goes on and the project comes back locked", async () => {
    await svc!.close();
    let held: (() => Promise<void>) | undefined;
    svc = await start({
      openLibrary: async (root, d, o) => {
        const lib = await openLibrary(root, d, o);
        await held?.();
        return lib;
      },
    });
    const path = await newLibrary();
    const a = await sealedProject();
    const old = svc.state.session!.lib;
    const away = await goAway(path);
    const g = gateOf();
    held = g.wait;
    await comeBack(away, path, old);
    await within(g.reached, 20_000, "the reopen's open");
    const carried = carriedKeys[0]!;
    expect(carried).toHaveLength(1);
    expect(zeroed(carried[0]!)).toBe(false);
    expect(folderFrames()).toEqual([{ libraryFolder: { lockWaiting: false, gone: true, projectsKept: true } }]);
    // One millisecond short: nothing.
    wall += KEPT_MS - 1;
    await answers("real", 1);
    expect(zeroed(carried[0]!)).toBe(false);
    // The time counted from the going runs out while the open is still held: the copy is zeroed, the frame says so.
    wall += 1;
    await answers("real", 1);
    expect(carried.every(zeroed)).toBe(true);
    expect(folderFrames()).toEqual([
      { libraryFolder: { lockWaiting: false, gone: true, projectsKept: true } },
      { libraryFolder: { lockWaiting: false, gone: true, projectsLocked: true } },
    ]);
    g.open();
    await backSettled();
    await svc.state.idle();
    // The reopen went on and handed nothing over.
    expect(stateOf()).toMatchObject({ open: true, mode: "read-write" });
    expect(svc.state.session!.lib).not.toBe(old);
    expect(svc.state.session!.repo.isUnlocked(a.id)).toBe(false);
    expect(svc.state.session!.ring.size).toBe(0);
    expect(await unlockedOf(a.id)).toBe(false);
    expect(folderFrames().at(-1)).toEqual({ libraryFolder: null });
    // No keys timer is left (only the new library's probe).
    expect(probe.intervals.size).toBe(1);
  }, 90_000);

  it("a lock asked during the reopen for a carried key: wiped, answered as a lock, not handed over", async () => {
    await svc!.close();
    let held: (() => Promise<void>) | undefined;
    svc = await start({
      openLibrary: async (root, d, o) => {
        const lib = await openLibrary(root, d, o);
        await held?.();
        return lib;
      },
    });
    const path = await newLibrary();
    const a = await sealedProject();
    const old = svc.state.session!.lib;
    const away = await goAway(path);
    const g = gateOf();
    held = g.wait;
    await comeBack(away, path, old);
    await within(g.reached, 20_000, "the reopen's open");
    const r = await call({ method: "POST", url: `/projects/${a.id}/lock` });
    expect(r.status, r.body).toBe(200);
    expect(r.json).toEqual({ unlocked: false });
    expect(carriedKeys[0]!.every(zeroed)).toBe(true);
    g.open();
    await backSettled();
    expect(svc.state.session!.repo.isUnlocked(a.id)).toBe(false);
    expect(svc.state.session!.ring.size).toBe(0);
  }, 90_000);

  it("R801 (general review Minor 2): during the reopen, a lock of the last carried key takes projectsKept out of the frame at once (one frame)", async () => {
    await svc!.close();
    let held: (() => Promise<void>) | undefined;
    svc = await start({
      openLibrary: async (root, d, o) => {
        const lib = await openLibrary(root, d, o);
        await held?.();
        return lib;
      },
    });
    const path = await newLibrary();
    const a = await sealedProject();
    const b = await sealedProject("Second sealed study", "Another locked set");
    const old = svc.state.session!.lib;
    const away = await goAway(path);
    const g = gateOf();
    held = g.wait;
    await comeBack(away, path, old);
    await within(g.reached, 20_000, "the reopen's open");
    const kept = { libraryFolder: { lockWaiting: false, gone: true, projectsKept: true } };
    expect(folderFrames()).toEqual([kept]);
    expect((await call({ method: "POST", url: `/projects/${a.id}/lock` })).status).toBe(200);
    // One carried key is left: still said kept.
    expect(folderFrames()).toEqual([kept]);
    expect((await call({ method: "POST", url: `/projects/${b.id}/lock` })).status).toBe(200);
    expect(folderFrames()).toEqual([kept, { libraryFolder: { lockWaiting: false, gone: true } }]);
    expect(svc.state.libraryFolderView()).toEqual({ lockWaiting: false, gone: true });
    expect(carriedKeys[0]!.every(zeroed)).toBe(true);
    g.open();
    await backSettled();
    expect(svc.state.session!.repo.isUnlocked(a.id)).toBe(false);
    expect(svc.state.session!.repo.isUnlocked(b.id)).toBe(false);
    expect(folderFrames().at(-1)).toEqual({ libraryFolder: null });
  }, 90_000);

  it.each(["fails", "close", "another library created", "another library opened", "quit"] as const)(
    "the reopen %s while its open is held: no key is left anywhere (the old ring's and the carried buffers zeroed, nothing adopted)",
    async (how) => {
      await svc!.close();
      let held: (() => Promise<void>) | undefined;
      let fail = false;
      svc = await start({
        openLibrary: async (root, d, o) => {
          const lib = await openLibrary(root, d, o);
          await held?.();
          if (fail) {
            await lib.close();
            throw new Error("the folder could not be opened");
          }
          return lib;
        },
      });
      const other = join(tmp, "Second shelf");
      if (how === "another library opened") {
        await newLibrary("Second shelf", "Second");
        expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
      }
      const path = await newLibrary();
      const a = await sealedProject();
      const old = svc.state.session!.lib;
      const away = await goAway(path);
      const g = gateOf();
      held = g.wait;
      await comeBack(away, path, old);
      await within(g.reached, 20_000, "the reopen's open");
      expect(carriedKeys).toHaveLength(1);
      const carried = carriedKeys[0]!;
      expect(carried).toHaveLength(1);
      expect(zeroed(a.key)).toBe(true); // the quiet close cleared the old ring
      // R801 (ruling 30): a reopen that is superseded zeroes its carried copies AT ONCE, while its open is still held.
      const zeroedWhileHeld = () => within(until(() => carried.every(zeroed), 20_000, "the carried copies zeroed while the open is held"), 30_000, "the check");
      if (how === "fails") {
        fail = true;
        g.open();
      } else if (how === "close") {
        expect((await within(call({ method: "POST", url: "/libraries/close" }), 20_000, "the close")).status).toBe(200);
        await zeroedWhileHeld();
        g.open();
      } else if (how === "another library created") {
        const opening = call({ method: "POST", url: "/libraries", body: { path: join(tmp, "Third shelf"), name: "Third" } });
        await zeroedWhileHeld();
        g.open();
        expect((await within(opening, 30_000, "the other library")).status).toBe(200);
      } else if (how === "another library opened") {
        held = undefined;
        const opening = call({ method: "POST", url: "/libraries/open", body: { path: other } });
        await zeroedWhileHeld();
        g.open();
        expect((await within(opening, 30_000, "the other library")).status).toBe(200);
      } else {
        const quitting = svc.close();
        await zeroedWhileHeld();
        g.open();
        await within(quitting, 30_000, "the quit");
      }
      await backSettled();
      expect(carried.every(zeroed)).toBe(true);
      if (how === "quit") {
        svc = undefined;
        return;
      }
      await svc.state.idle();
      const s = svc.state.session;
      if (s) {
        expect(s.lib.root).not.toBe(path);
        expect(s.ring.size).toBe(0);
      }
    },
    90_000,
  );

  it.each(["close", "another library opened"] as const)(
    "R801 (keys review I3): a reopen superseded (%s) DURING the hand-over, the second carried unlock held: the key already handed over to the new, not-yet-adopted ring is wiped at once, while the unlock is held; let go, every project is locked and no key is anywhere",
    async (how) => {
      const other = join(tmp, "Second shelf");
      if (how === "another library opened") {
        await newLibrary("Second shelf", "Second");
        expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
      }
      const path = await newLibrary();
      const sealed = [await sealedProject(), await sealedProject("Second sealed study", "Another locked set"), await sealedProject("Third sealed study", "A third locked set")];
      const old = svc!.state.session!.lib;
      await svc!.state.idle();
      const away = await goAway(path);
      // The new ring (the adoption's) is seen through its own `add`; the new repository through its unlock by key, whose
      // SECOND call is held in flight: its request is noted before the gate (as one waiting on a disk), let go after it.
      const added = vi.spyOn(KeyRing.prototype, "add");
      const unlockWithKey = Repo.prototype.unlockProjectWithKey;
      const g = gateOf();
      const handedOver: string[] = [];
      let repo: Repo | undefined;
      vi.spyOn(Repo.prototype, "unlockProjectWithKey").mockImplementation(async function (this: Repo, id: string, keyId: string, key: Uint8Array, asked?: number) {
        repo = this;
        handedOver.push(id);
        if (handedOver.length !== 2) return unlockWithKey.call(this, id, keyId, key, asked);
        const at = asked ?? this.lockAsksOf(id);
        await g.wait();
        return unlockWithKey.call(this, id, keyId, key, at);
      });
      try {
        await comeBack(away, path, old);
        await within(g.reached, 20_000, "the second carried unlock");
        const first = sealed.find((p) => p.id === handedOver[0])!;
        const ring = added.mock.contexts.find((r) => (r as KeyRing).has(first.keyId)) as KeyRing;
        const buf = ring.get(first.keyId)!;
        expect(zeroed(buf)).toBe(false);
        expect(repo!.isUnlocked(first.id)).toBe(true);
        if (how === "close") {
          expect((await within(call({ method: "POST", url: "/libraries/close" }), 20_000, "the close")).status).toBe(200);
        } else {
          expect((await within(call({ method: "POST", url: "/libraries/open", body: { path: other } }), 30_000, "the other library")).status).toBe(200);
        }
        // WHILE THE UNLOCK IS STILL HELD: the handed-over buffer is zeroed, the new ring holds no key, nothing is unlocked.
        await until(() => zeroed(buf) && ring.size === 0, 5_000, "the handed-over key wiped while the unlock is held");
        for (const p of sealed) {
          expect(ring.has(p.keyId)).toBe(false);
          expect(repo!.isUnlocked(p.id)).toBe(false);
        }
        expect(carriedKeys[0]!.every(zeroed)).toBe(true);
        expect(handedOver).toHaveLength(2);
        g.open();
        await backSettled();
        await svc!.state.idle();
        expect(ring.size).toBe(0);
        for (const p of sealed) {
          expect(repo!.isUnlocked(p.id)).toBe(false);
          expect(zeroed(p.key)).toBe(true);
        }
        expect(carriedKeys).toHaveLength(1);
        expect(carriedKeys[0]!.every(zeroed)).toBe(true);
        const s = svc!.state.session;
        if (how === "close") expect(s).toBeUndefined();
        else {
          expect(s!.lib.root).not.toBe(path);
          expect(s!.ring.size).toBe(0);
        }
      } finally {
        g.open();
      }
    },
    90_000,
  );
});

describe("FR-798 (R801 ruling 31): a later open, create or reconnect supersedes the one in hand", () => {
  const SUPERSEDED = { code: "OPEN_SUPERSEDED", message: "Another library was opened in the meantime, so this one was not opened." };
  /** Two libraries made and closed, then a service whose engine open of each waits at its own gate. */
  async function twoLibraries(opts: { sealedInA?: boolean } = {}) {
    const a = await newLibrary("Shelf A", "Library A");
    if (opts.sealedInA) expect((await call({ method: "POST", url: "/projects", body: { name: "Sealed", governanceYaml: GOV, encryption: { enabled: true, passphrase: "correct horse battery" } } })).status).toBe(200);
    expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
    const b = await newLibrary("Shelf B", "Library B");
    expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
    await svc!.close();
    const gates = new Map<string, ReturnType<typeof gateOf>>();
    svc = await start({
      openLibrary: async (root, d, o) => {
        const lib = await openLibrary(root, d, o);
        await gates.get(root)?.wait();
        return lib;
      },
    });
    return { a, b, gates };
  }
  /** What the library that lost left: no lock file of ours, and only the open library's probe. */
  async function closedInFull(root: string): Promise<void> {
    await expect(fsStat(join(root, ".lock"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(probe.intervals.size).toBe(svc!.state.session ? 1 : 0);
  }

  it("P1: an open stuck on a drive that does not answer, then a close, then an open of another library: the later open answers 200 at once; the stuck one, let go, is closed in full and answered 409", async () => {
    const { a, b, gates } = await twoLibraries();
    gates.set(a, gateOf());
    const first = call({ method: "POST", url: "/libraries/open", body: { path: a } });
    await within(gates.get(a)!.reached, 20_000, "the first open");
    // A close during it answers and frees nothing it did not free before FR-798 (the open in hand goes on).
    expect((await within(call({ method: "POST", url: "/libraries/close" }), 20_000, "the close")).status).toBe(200);
    const second = await within(call({ method: "POST", url: "/libraries/open", body: { path: b } }), 30_000, "the later open");
    expect(second.status, second.body).toBe(200);
    expect(svc!.state.session!.lib.root).toBe(b);
    // The stuck open returns at last: what it opened is closed in full and never becomes the session.
    gates.get(a)!.open();
    const r1 = await within(first, 30_000, "the stuck open's answer");
    expect(r1.status, r1.body).toBe(409);
    expect(r1.json.error).toEqual(SUPERSEDED);
    await svc!.state.idle();
    expect(svc!.state.session!.lib.root).toBe(b);
    await closedInFull(a);
    expect(JSON.parse(await readFile(join(b, ".lock"), "utf8"))).toMatchObject({ deviceId: deps.deviceId });
  }, 90_000);

  it("P2: a create behind an open stuck on a drive: the create answers 200 at once; the stuck open is answered 409", async () => {
    const { a, gates } = await twoLibraries();
    gates.set(a, gateOf());
    const first = call({ method: "POST", url: "/libraries/open", body: { path: a } });
    await within(gates.get(a)!.reached, 20_000, "the first open");
    const third = join(tmp, "Shelf C");
    const created = await within(call({ method: "POST", url: "/libraries", body: { path: third, name: "Library C" } }), 30_000, "the create");
    expect(created.status, created.body).toBe(200);
    expect(svc!.state.session!.lib.root).toBe(third);
    gates.get(a)!.open();
    const r1 = await within(first, 30_000, "the stuck open's answer");
    expect(r1.status, r1.body).toBe(409);
    expect(r1.json.error).toEqual(SUPERSEDED);
    await svc!.state.idle();
    expect(svc!.state.session!.lib.root).toBe(third);
    await closedInFull(a);
  }, 90_000);

  it("two opens at the same instant (the original FR-798): exactly one session, the later one; the earlier is closed in full and answered 409", async () => {
    const { a, b, gates } = await twoLibraries();
    gates.set(a, gateOf());
    gates.set(b, gateOf());
    const adopted: string[] = [];
    const off = svc!.state.events.subscribe(() => {
      const s = svc!.state.session;
      if (s && !adopted.includes(s.lib.root)) adopted.push(s.lib.root);
    });
    onTestFinished(() => off());
    const first = call({ method: "POST", url: "/libraries/open", body: { path: a } });
    await within(gates.get(a)!.reached, 20_000, "the first open");
    const second = call({ method: "POST", url: "/libraries/open", body: { path: b } });
    await within(gates.get(b)!.reached, 20_000, "the second open");
    // Both let go at the same instant.
    gates.get(a)!.open();
    gates.get(b)!.open();
    const [r1, r2] = await within(Promise.all([first, second]), 60_000, "the two opens");
    expect(r1.status, r1.body).toBe(409);
    expect(r1.json.error).toEqual(SUPERSEDED);
    expect(r2.status, r2.body).toBe(200);
    await svc!.state.idle();
    expect(adopted).toEqual([b]);
    expect(svc!.state.session!.lib.root).toBe(b);
    expect(stateOf()).toMatchObject({ open: true, mode: "read-write" });
    await closedInFull(a);
  }, 90_000);

  it("the earlier open already the session with a project UNLOCKED, and a later open of another library while it is still in hand: the earlier is closed in full (its key zeroed, its lock file, its probe) and answered 409", async () => {
    const { a, b } = await twoLibraries({ sealedInA: true });
    // The earlier open is held after its adoption has made it the session (at the carrying of the look-up holds).
    const g = gateOf();
    const real = svc!.state.carryLookUpHolds.bind(svc!.state);
    vi.spyOn(svc!.state, "carryLookUpHolds").mockImplementationOnce(async (s, ids) => {
      await g.wait();
      return real(s, ids);
    });
    const first = call({ method: "POST", url: "/libraries/open", body: { path: a } });
    await within(g.reached, 20_000, "the earlier open's adoption");
    const sa = svc!.state.session!;
    expect(sa.lib.root).toBe(a);
    const pid = sa.repo.listProjects().find((p) => p.encryption.enabled)!.id;
    const unlocked = await call({ method: "POST", url: `/projects/${pid}/unlock`, body: { secret: "correct horse battery" } });
    expect(unlocked.status, unlocked.body).toBe(200);
    const key = sa.ring.get(sa.repo.getProject(pid).encryption.keyId!)!;
    expect(zeroed(key)).toBe(false);
    const closes = vi.spyOn(svc!.state, "closeLibrary");
    const second = call({ method: "POST", url: "/libraries/open", body: { path: b } });
    await until(() => closes.mock.calls.length > 0, 20_000, "the later open's close");
    g.open();
    const [r1, r2] = await within(Promise.all([first, second]), 60_000, "the two opens");
    expect(r1.status, r1.body).toBe(409);
    expect(r1.json.error).toEqual(SUPERSEDED);
    expect(r2.status, r2.body).toBe(200);
    await svc!.state.idle();
    expect(svc!.state.session!.lib.root).toBe(b);
    expect(zeroed(key)).toBe(true);
    expect(sa.ring.size).toBe(0);
    await closedInFull(a);
  }, 90_000);

  it("a create racing an open: the later (the create) is the session; the open is closed in full and answered 409", async () => {
    const { a, gates } = await twoLibraries();
    gates.set(a, gateOf());
    const first = call({ method: "POST", url: "/libraries/open", body: { path: a } });
    await within(gates.get(a)!.reached, 20_000, "the open");
    const third = join(tmp, "Shelf C");
    const created = call({ method: "POST", url: "/libraries", body: { path: third, name: "Library C" } });
    gates.get(a)!.open();
    const [r1, r2] = await within(Promise.all([first, created]), 60_000, "the open and the create");
    expect(r1.status, r1.body).toBe(409);
    expect(r1.json.error).toEqual(SUPERSEDED);
    expect(r2.status, r2.body).toBe(200);
    await svc!.state.idle();
    expect(svc!.state.session!.lib.root).toBe(third);
    await closedInFull(a);
  }, 90_000);

  it("a reconnect supersedes an open stuck on a drive: the reconnect answers 200; the stuck open is answered 409", async () => {
    const { a, b, gates } = await twoLibraries();
    const libraryId = JSON.parse(await readFile(join(b, "library.json"), "utf8")).libraryId as string;
    gates.set(a, gateOf());
    const first = call({ method: "POST", url: "/libraries/open", body: { path: a } });
    await within(gates.get(a)!.reached, 20_000, "the open");
    const r2 = await within(call({ method: "POST", url: "/libraries/reconnect", body: { path: b, libraryId } }), 30_000, "the reconnect");
    expect(r2.status, r2.body).toBe(200);
    gates.get(a)!.open();
    const r1 = await within(first, 30_000, "the stuck open's answer");
    expect(r1.status, r1.body).toBe(409);
    await svc!.state.idle();
    expect(svc!.state.session!.lib.root).toBe(b);
    await closedInFull(a);
  }, 90_000);
});
