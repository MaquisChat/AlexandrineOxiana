/**
 * FR-786 (R758), T2: the service says when the library's OWN folder stops answering.
 * - One probe (`watchLibraryFolder`) per opened library, started when it is adopted, stopped only once that library's
 *   `close()` has returned (and on an adoption that fails): a close stuck on the folder keeps the notice true.
 * - `source.wait` frames of their own: `{ libraryFolder: { lockWaiting } }` once the folder has not answered for 30 s,
 *   `{ libraryFolder: null }` when it answers or its library's close has returned. Round 20's frames stay byte for byte.
 * - `library.state` (open, and the closed form) carries `libraryFolder` only while it is not null.
 * - `GET /events` does not wait for the project warnings while the folder is silent (R758 7).
 * - Nothing identifying: no path and no name in a frame, in the state or in a log line (R758 12).
 *
 * The probe is injected through the test seam `watchLibraryFolder` with a held `stat` and a manual clock; the source
 * reads are held by `sourceTest.before`, the silence of a source runs on a virtual `sourceTest.waitClock`, the stall
 * limit on a manual `sourceTest.clock`. Every hold is let go in `onTestFinished` and at the start of `afterEach`,
 * before the service is closed (R706); every stream is aborted likewise.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { closeSync, constants as fsConstants, openSync, writeSync } from "node:fs";
import { spawn, execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AsyncResource } from "node:async_hooks";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { deviceDeps, watchLibraryFolder, type Deps, type FolderWatchClock } from "@ao/library";
import { Dispatcher, MockAgent, getGlobalDispatcher, setGlobalDispatcher } from "../../../packages/library/node_modules/undici/index.js";
import { SOURCE_STALL_MS, sourceReadsOutstandingUnder, sourceTest, type SourceClock, type SourceStep, type WaitClock } from "../../../packages/library/src/fs/source-stop.js";
import { buildPdf } from "../../../tests/fixtures/generate.mjs";
import type { ServiceEvent } from "./events.js";
import { createService, type LibraryService } from "./server.js";

const TOKEN = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const auth = { authorization: `Bearer ${TOKEN}` };
const GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
captureMethods: [manual_upload]
processing:
  metadata_lookup: []
`;
const PASS = "correct horse battery";
/** The library's folder and its name: neither may appear in a frame of the folder's, its state or a log line. */
const LIB_FOLDER = "Ana fieldwork shelf";
const LIB_NAME = "Ana Souza papers";
const FOLDER = "Fieldwork audio";
const FILE = "interview-ana.pdf";
const PROJECT = "Health study";
const PROBE_EVERY = 5_000;

let tmp: string;
let deps: Deps;
let svc: LibraryService | undefined;
let agent: MockAgent;
let previous: Dispatcher;
let wclock: ReturnType<typeof virtualWaitClock>;
let logs: string;
/** Every event the service published, in order. */
let events: ServiceEvent[];
/** Holds and streams let go before `afterEach` closes anything (R706). */
const letGoBeforeClose: Array<() => void> = [];
/** step + "\0" + path → the gate a read of that file at that step waits on. */
const holds = new Map<string, { reach: () => void; gate: Promise<void> }>();

/** A clock whose armed timers run only when fired (never here): the stall limit of a copy asked to end. */
function manualClock(): SourceClock {
  let n = 0;
  return {
    setTimeout: () => ++n,
    clearTimeout: () => {},
  };
}

/** A wait clock with virtual time (as in source-wait.test.ts): `advance(ms)` runs every timer whose time has come. */
function virtualWaitClock(): WaitClock & { advance(ms: number): void } {
  let now = 0;
  let n = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    setTimeout(fn, ms) {
      timers.set(++n, { at: now + ms, fn: AsyncResource.bind(fn) });
      return n;
    },
    clearTimeout(h) {
      timers.delete(h as number);
    },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = Math.max(now, due[1].at);
        due[1].fn();
      }
      now = end;
    },
  };
}

const turns = async (n = 5) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

/**
 * The probe's seam: a manual clock (its intervals fire on `advance`, the deferred checks run after the waiting answers)
 * and a `stat` that answers at once unless `hold` is set; every held probe is let go by `release()`.
 */
const probe = {
  /** true: every probe is held; a library's root: only that library's probes are held. */
  hold: false as boolean | string,
  held: [] as Array<() => void>,
  roots: [] as string[],
  stats: 0,
  now: 0,
  intervals: new Map<number, () => void>(),
  deferred: [] as Array<() => void>,
  n: 0,
  reset() {
    this.hold = false;
    this.held = [];
    this.roots = [];
    this.stats = 0;
    this.now = 0;
    this.intervals = new Map();
    this.deferred = [];
  },
  release() {
    this.hold = false;
    for (const r of this.held.splice(0)) r();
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
const heldStat = (path: string): Promise<unknown> => {
  probe.stats++;
  if (!probe.hold || (typeof probe.hold === "string" && dirname(path) !== probe.hold)) return Promise.resolve({});
  return new Promise<unknown>((r) => probe.held.push(() => r({})));
};
/** Moves the probe's time by `ms` in steps of the interval, firing each tick, then the answers, then the deferred checks. */
async function advanceProbe(ms: number): Promise<void> {
  const end = probe.now + ms;
  while (probe.now < end) {
    probe.now = Math.min(end, probe.now + PROBE_EVERY);
    for (const f of [...probe.intervals.values()]) f();
    await turns();
    for (const d of probe.deferred.splice(0)) d();
    await turns();
  }
}
/** Holds the next probe (of `root` only, when given) and lets 35 s pass: its first tick starts it, the one 30 s later finds it silent. */
async function silence(root?: string): Promise<void> {
  probe.hold = root ?? true;
  await advanceProbe(PROBE_EVERY + SOURCE_STALL_MS);
}

async function start(extra: { watch?: boolean } = {}): Promise<LibraryService> {
  const s = await createService({
    token: TOKEN,
    deps,
    worker: null,
    logLevel: "trace",
    logStream: new Writable({ write: (c, _e, cb) => ((logs += c.toString()), cb()) }),
    ...(extra.watch === false
      ? {}
      : {
          watchLibraryFolder: (root: string, onChange: (silent: boolean) => void) => {
            probe.roots.push(root);
            return watchLibraryFolder(root, onChange, { stat: heldStat, clock: probeClock });
          },
        }),
  });
  s.state.events.subscribe((e) => events.push(e));
  return s;
}

beforeEach(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "ao-library-folder-")));
  deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
  agent = new MockAgent();
  agent.disableNetConnect();
  previous = getGlobalDispatcher();
  setGlobalDispatcher(agent);
  wclock = virtualWaitClock();
  holds.clear();
  logs = "";
  events = [];
  probe.reset();
  letGoBeforeClose.push(() => probe.release());
  sourceTest.clock = manualClock();
  sourceTest.waitClock = wclock;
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
  await sourceReadsOutstandingUnder(tmp);
  await svc?.close();
  svc = undefined;
  ports.clear();
  probe.release();
  sourceTest.before = undefined;
  sourceTest.clock = undefined;
  sourceTest.waitClock = undefined;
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

async function newProject(name = PROJECT, encrypted = false): Promise<string> {
  const r = await call({
    method: "POST",
    url: "/projects",
    body: { name, governanceYaml: GOV, encryption: encrypted ? { enabled: true, passphrase: PASS } : { enabled: false } },
  });
  expect(r.status, r.body).toBe(200);
  return r.json.project.id as string;
}

async function pdf(name: string, title: string): Promise<string> {
  const p = join(tmp, "Drive", FOLDER, name);
  await mkdir(dirname(p), { recursive: true });
  await writeFile(p, await buildPdf({ title, author: "Ana Souza", lines: [`${title}.`] }));
  return p;
}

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

/** The `source.wait` events published so far. */
const waits = () => events.filter((e) => e.type === "source.wait").map((e) => e.data as Record<string, unknown>);
const folderFrames = () => waits().filter((w) => "libraryFolder" in w);
const stateFolder = () => (svc!.state.libraryState() as { libraryFolder?: unknown }).libraryFolder;

function localRequest(port: number, method: "GET" | "POST", path: string, signal: AbortSignal): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, method, path, signal, headers: auth }, resolve);
    req.on("error", reject);
    req.end();
  });
}

/** An event stream on a real port, opened in the background: `head` once its head arrived; `next` reads frames. */
async function startStream(on: LibraryService = svc!) {
  const port = await listen(on);
  const ac = new AbortController();
  onTestFinished(() => ac.abort());
  letGoBeforeClose.push(() => ac.abort());
  const head = localRequest(port, "GET", "/events", ac.signal);
  head.catch(() => {});
  const decoder = new TextDecoder();
  let buf = "";
  let reader: AsyncIterator<Buffer> | undefined;
  const next = async (type: string): Promise<{ raw: string; data: any }> => {
    const res = await head;
    expect(res.statusCode).toBe(200);
    reader ??= res[Symbol.asyncIterator]();
    for (;;) {
      const at = buf.indexOf("\n\n");
      if (at >= 0) {
        const raw = buf.slice(0, at + 2);
        buf = buf.slice(at + 2);
        if (raw.startsWith(`event: ${type}\n`)) return { raw, data: JSON.parse(/\ndata: (.*)\n/.exec(raw)![1]!) };
        continue;
      }
      const { value, done } = (await reader.next()) as { value: Buffer; done?: boolean };
      if (done) throw new Error("the stream ended");
      buf += decoder.decode(value, { stream: true });
    }
  };
  return { head, next: (type: string) => within(next(type), 20_000, `a ${type} frame`) };
}
async function openStream(on: LibraryService = svc!) {
  const s = await startStream(on);
  await within(s.head, 20_000, "the stream to open");
  return s;
}

/** `projectWarnings` held until the test lets it go (released before the service is closed). */
function holdProjectWarnings(on: LibraryService = svc!) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const original = on.state.projectWarnings.bind(on.state);
  /** How many held reads of the warnings have ended (each only once the test let it go). */
  let ended = 0;
  const spy = vi.spyOn(on.state, "projectWarnings").mockImplementation(async (s) => {
    await gate;
    try {
      return await original(s);
    } finally {
      ended++;
    }
  });
  const letGo = () => {
    release();
    spy.mockRestore();
  };
  onTestFinished(letGo);
  letGoBeforeClose.push(letGo);
  return { spy, release: letGo, ended: () => ended };
}

describe("the service says when the library's own folder stops answering (FR-786, R758)", () => {
  it("GET /events opens with no libraryFolder; a probe held for 30 s sends source.wait { libraryFolder: { lockWaiting: false } }; released, { libraryFolder: null }", async () => {
    await newLibrary();
    expect(probe.roots).toHaveLength(1);
    const stream = await openStream();
    const first = await stream.next("library.state");
    expect(first.data.open).toBe(true);
    expect(first.data).not.toHaveProperty("libraryFolder");
    expect(stateFolder()).toBeUndefined();
    // 29 s of a held probe: nothing is said.
    probe.hold = true;
    await advanceProbe(PROBE_EVERY + SOURCE_STALL_MS - PROBE_EVERY);
    expect(folderFrames()).toEqual([]);
    await advanceProbe(PROBE_EVERY);
    const frame = await stream.next("source.wait");
    expect(frame.data).toEqual({ libraryFolder: { lockWaiting: false } });
    expect(stateFolder()).toEqual({ lockWaiting: false });
    expect(svc!.state.libraryFolderSilent()).toBe(true);
    // The folder answers: said once, and the state no longer carries the key.
    probe.release();
    await turns();
    const after = await stream.next("source.wait");
    expect(after.data).toEqual({ libraryFolder: null });
    expect(stateFolder()).toBeUndefined();
    expect(svc!.state.libraryFolderSilent()).toBe(false);
    expect(folderFrames()).toEqual([{ libraryFolder: { lockWaiting: false } }, { libraryFolder: null }]);
  }, 60_000);

  it("round 20's frames are unchanged: a source wait reported meanwhile still arrives as { wait: … }, with no libraryFolder key", async () => {
    await newLibrary();
    const pid = await newProject();
    const file = await pdf(FILE, "An interview in the field");
    const stream = await openStream();
    await stream.next("library.state");
    await silence();
    expect((await stream.next("source.wait")).data).toEqual({ libraryFolder: { lockWaiting: false } });
    const hold = holdAt("copy", file);
    const attaching = call({ method: "POST", url: `/projects/${pid}/attach`, body: { paths: [file] } });
    await within(hold.reached, 30_000, "the copy to reach the seam");
    wclock.advance(SOURCE_STALL_MS);
    const frame = await stream.next("source.wait");
    const id = svc!.state.session!.repo.sourceWait()!.id;
    expect(frame.data).toEqual({ wait: { id, projectId: pid, project: PROJECT, folder: FOLDER, stopping: false } });
    expect(frame.raw).not.toContain("libraryFolder");
    // The state carries both, each in its own key.
    expect(svc!.state.libraryState()).toMatchObject({ sourceWait: { id }, libraryFolder: { lockWaiting: false } });
    hold.release();
    expect((await stream.next("source.wait")).data).toEqual({ wait: null });
    await within(attaching, 30_000, "the attach");
    // The two kinds never share a frame.
    for (const w of waits()) expect(("wait" in w) !== ("libraryFolder" in w)).toBe(true);
    expect(svc!.state.libraryFolderSilent()).toBe(true);
  }, 60_000);

  it("while the folder is silent, a new GET /events opens at once with libraryFolder set", async () => {
    await newLibrary();
    await silence();
    const held = holdProjectWarnings();
    const stream = await startStream();
    const first = await stream.next("library.state");
    expect(first.data).toMatchObject({ open: true, libraryFolder: { lockWaiting: false } });
    expect(held.spy).not.toHaveBeenCalled();
  }, 60_000);

  it("while the folder answers, GET /events still awaits the project warnings", async () => {
    await newLibrary();
    const held = holdProjectWarnings();
    const stream = await startStream();
    // Exact (Minor 6): when the stream's head arrives, the held read of the warnings has already ended; it could end
    // only once released, so the route waited for it.
    let endedAtOpen: number | undefined;
    void stream.head.then(() => (endedAtOpen = held.ended()), () => {});
    await until(() => held.spy.mock.calls.length > 0, 20_000, "the project warnings to be asked");
    expect(held.ended()).toBe(0);
    held.release();
    const first = await stream.next("library.state");
    expect(endedAtOpen).toBe(1);
    expect(first.data.open).toBe(true);
    expect(first.data).not.toHaveProperty("libraryFolder");
  }, 60_000);

  it("an encrypted project locked while a change holds the queue and the folder is silent: lockWaiting true; once the change ends, false", async () => {
    await newLibrary();
    const pid = await newProject("Sealed study", true);
    const file = await pdf(FILE, "A sealed interview");
    const hold = holdAt("copy", file);
    const attaching = call({ method: "POST", url: `/projects/${pid}/attach`, body: { paths: [file] } });
    await within(hold.reached, 30_000, "the copy to reach the seam");
    await silence();
    expect(folderFrames()).toEqual([{ libraryFolder: { lockWaiting: false } }]);
    const lock = await call({ method: "POST", url: `/projects/${pid}/lock` });
    expect(lock.status, lock.body).toBe(200);
    expect(folderFrames().at(-1)).toEqual({ libraryFolder: { lockWaiting: true } });
    expect(stateFolder()).toEqual({ lockWaiting: true });
    // The change ends (the copy's source answers): the key goes, and the lock no longer waits.
    hold.release();
    await within(attaching, 30_000, "the attach");
    await until(() => JSON.stringify(folderFrames().at(-1)) === JSON.stringify({ libraryFolder: { lockWaiting: false } }), 20_000, "lockWaiting false");
    expect(stateFolder()).toEqual({ lockWaiting: false });
    expect(svc!.state.session!.repo.lockPending(pid)).toBe(false);
    // No frame of the source's kind was published: its read never fell silent on the wait clock.
    expect(waits().filter((w) => "wait" in w)).toEqual([]);
    probe.release();
    await until(() => folderFrames().at(-1)?.libraryFolder === null, 20_000, "the folder's answer");
  }, 60_000);

  it("a lock while the folder answers publishes no frame of the folder's", async () => {
    await newLibrary();
    const pid = await newProject("Sealed study", true);
    const lock = await call({ method: "POST", url: `/projects/${pid}/lock` });
    expect(lock.status, lock.body).toBe(200);
    await turns(10);
    expect(folderFrames()).toEqual([]);
    expect(stateFolder()).toBeUndefined();
  }, 60_000);

  it("Minor 8: under silence, a lock that changes nothing sends no second identical frame; a real change of lockWaiting still sends one", async () => {
    await newLibrary();
    const plain = await newProject("Open study");
    await silence();
    expect(folderFrames()).toEqual([{ libraryFolder: { lockWaiting: false } }]);
    const lock = await call({ method: "POST", url: `/projects/${plain}/lock` });
    expect(lock.status, lock.body).toBe(200);
    await turns(10);
    expect(folderFrames()).toEqual([{ libraryFolder: { lockWaiting: false } }]);
    // An encrypted project's lock that waits on a held change: said, and said again once it has ended.
    const pid = await newProject("Sealed study", true);
    const file = await pdf(FILE, "A sealed interview");
    const hold = holdAt("copy", file);
    const attaching = call({ method: "POST", url: `/projects/${pid}/attach`, body: { paths: [file] } });
    await within(hold.reached, 30_000, "the copy to reach the seam");
    expect((await call({ method: "POST", url: `/projects/${pid}/lock` })).status).toBe(200);
    expect(folderFrames()).toEqual([{ libraryFolder: { lockWaiting: false } }, { libraryFolder: { lockWaiting: true } }]);
    hold.release();
    await within(attaching, 30_000, "the attach");
    await until(() => folderFrames().length === 3, 20_000, "lockWaiting false");
    await turns(10);
    expect(folderFrames()).toEqual([{ libraryFolder: { lockWaiting: false } }, { libraryFolder: { lockWaiting: true } }, { libraryFolder: { lockWaiting: false } }]);
  }, 60_000);

  it("the library's close while the folder is silent: the closed library.state carries libraryFolder until the close has returned; afterwards null and no further frame", async () => {
    await newLibrary();
    await silence();
    const lib = svc!.state.session!.lib;
    let letClose!: () => void;
    const gate = new Promise<void>((r) => (letClose = r));
    onTestFinished(() => letClose());
    letGoBeforeClose.push(() => letClose());
    const original = lib.close.bind(lib);
    vi.spyOn(lib, "close").mockImplementation(async (o) => {
      await gate;
      return original(o);
    });
    const closing = call({ method: "POST", url: "/libraries/close" });
    await until(() => svc!.state.session === undefined && (lib.close as unknown as { mock: { calls: unknown[] } }).mock.calls.length > 0, 20_000, "the close to reach the library's close");
    expect(svc!.state.libraryState()).toEqual({ open: false, libraryFolder: { lockWaiting: false } });
    // A stream opened now learns it.
    const stream = await openStream();
    expect((await stream.next("library.state")).data).toEqual({ open: false, libraryFolder: { lockWaiting: false } });
    // The probe still runs while the close waits.
    expect(probe.intervals.size).toBe(1);
    const framesBefore = folderFrames().length;
    letClose();
    expect((await within(closing, 30_000, "the close")).status).toBe(200);
    expect(folderFrames().slice(framesBefore)).toEqual([{ libraryFolder: null }]);
    expect((await stream.next("source.wait")).data).toEqual({ libraryFolder: null });
    const closed = await stream.next("library.state");
    expect(closed.data).toEqual({ open: false });
    expect(svc!.state.libraryState()).toEqual({ open: false });
    // The watch is gone: no tick, no further stat, and the held probe's late answer says nothing.
    expect(probe.intervals.size).toBe(0);
    const stats = probe.stats;
    await advanceProbe(SOURCE_STALL_MS * 2);
    probe.release();
    await turns(10);
    expect(probe.stats).toBe(stats);
    expect(folderFrames().slice(framesBefore)).toEqual([{ libraryFolder: null }]);
  }, 60_000);

  it("a second library opened after a switch gets its own watch, one watch is left running, and its silence is said (the close order: the I1 test)", async () => {
    const first = await newLibrary();
    expect(probe.intervals.size).toBe(1);
    const second = await newLibrary("Second shelf", "Second");
    expect(probe.roots).toEqual([first, second]);
    expect(probe.intervals.size).toBe(1);
    await silence();
    expect(folderFrames()).toEqual([{ libraryFolder: { lockWaiting: false } }]);
    expect(stateFolder()).toEqual({ lockWaiting: false });
  }, 60_000);

  it("I1: library A's close held on A's silent folder, library B opened: B's state and B's streams never speak of A's folder; A's watch stops silently once A's close returns; B's own silence is said", async () => {
    const rootA = await newLibrary();
    await silence(rootA);
    expect(folderFrames()).toEqual([{ libraryFolder: { lockWaiting: false } }]);
    const libA = svc!.state.session!.lib;
    let letClose!: () => void;
    const gate = new Promise<void>((r) => (letClose = r));
    onTestFinished(() => letClose());
    letGoBeforeClose.push(() => letClose());
    const original = libA.close.bind(libA);
    const closeSpy = vi.spyOn(libA, "close").mockImplementation(async (o) => {
      await gate;
      return original(o);
    });
    const closing = call({ method: "POST", url: "/libraries/close" });
    await until(() => svc!.state.session === undefined && closeSpy.mock.calls.length > 0, 20_000, "A's close to reach the library's close");
    // The chooser: no session, A's close waits on A's folder, and the closed state says so.
    expect(svc!.state.libraryState()).toEqual({ open: false, libraryFolder: { lockWaiting: false } });
    // B is created and opened while A's close still waits.
    const rootB = await newLibrary("Second shelf", "Second");
    expect(svc!.state.session!.lib.root).toBe(rootB);
    expect(probe.intervals.size).toBe(2);
    expect(stateFolder()).toBeUndefined();
    expect(svc!.state.libraryFolderSilent()).toBe(false);
    // The frame that said A's folder was silent is taken back at B's adoption.
    expect(folderFrames()).toEqual([{ libraryFolder: { lockWaiting: false } }, { libraryFolder: null }]);
    // B's new stream awaits B's project warnings.
    const held = holdProjectWarnings();
    const stream = await startStream();
    let endedAtOpen: number | undefined;
    void stream.head.then(() => (endedAtOpen = held.ended()), () => {});
    await until(() => held.spy.mock.calls.length > 0, 20_000, "B's project warnings to be asked");
    held.release();
    const first = await stream.next("library.state");
    expect(endedAtOpen).toBe(1);
    expect(first.data).toMatchObject({ open: true });
    expect(first.data).not.toHaveProperty("libraryFolder");
    // Ticks of A's still-silent watch say nothing of A.
    await advanceProbe(PROBE_EVERY * 3);
    expect(folderFrames()).toHaveLength(2);
    // A's close returns: A's watch stops, and nothing is published.
    letClose();
    expect((await within(closing, 30_000, "A's close")).status).toBe(200);
    expect(probe.intervals.size).toBe(1);
    expect(folderFrames()).toHaveLength(2);
    expect(svc!.state.session!.lib.root).toBe(rootB);
    // B's own folder falling silent IS said.
    probe.release();
    await silence(rootB);
    expect(folderFrames().at(-1)).toEqual({ libraryFolder: { lockWaiting: false } });
    expect(folderFrames()).toHaveLength(3);
    expect(stateFolder()).toEqual({ lockWaiting: false });
  }, 60_000);

  it("an adoption that fails (superseded part-way) stops its watch once the library's close has returned", async () => {
    const root = await newLibrary();
    expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
    expect(probe.intervals.size).toBe(0);
    const lib = await svc!.state.openLibrary(root);
    let asked = 0;
    // The first check passes, the second (once the index and the repository are open) finds it no longer wanted.
    await expect(svc!.state.adopt(lib, { stillWanted: () => asked++ < 1 })).rejects.toThrow("superseded");
    expect(probe.roots).toEqual([root, root]);
    expect(probe.intervals.size).toBe(0);
    expect(svc!.state.session).toBeUndefined();
    expect(svc!.state.libraryFolderSilent()).toBe(false);
  }, 60_000);

  it("nothing waits between the last look at whether an opening is still wanted and its session (FR-1148)", async () => {
    const root = await newLibrary();
    expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
    const lib = await svc!.state.openLibrary(root);
    // At each look a microtask is queued. It runs as soon as the code after the look first waits (or returns): if that
    // is before the session is set, something waited in between, and an opening could be superseded there unseen.
    // Held for an opening with no session open before it (a library open before is closed early in the adoption, so
    // by the last look there is none): a wait that happens only when one is still open there is not seen by this.
    const sessionAtFirstWait: boolean[] = [];
    const stillWanted = () => {
      const at = sessionAtFirstWait.push(false) - 1;
      queueMicrotask(() => { sessionAtFirstWait[at] = svc!.state.session?.lib === lib; });
      return true;
    };
    const s = await svc!.state.adopt(lib, { stillWanted });
    expect(s.lib).toBe(lib);
    // Two looks: one before anything is opened (no session then), one at the end.
    expect(sessionAtFirstWait).toEqual([false, true]);
    expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
  }, 60_000);

  it("a publish that throws does not throw into the probe; the watch goes on and the state still says it", async () => {
    await newLibrary();
    const strays: unknown[] = [];
    const onStray = (e: unknown) => strays.push(e);
    process.on("uncaughtException", onStray);
    process.on("unhandledRejection", onStray);
    onTestFinished(() => {
      process.off("uncaughtException", onStray);
      process.off("unhandledRejection", onStray);
    });
    const real = svc!.state.events.publish.bind(svc!.state.events);
    const spy = vi.spyOn(svc!.state.events, "publish").mockImplementation((type, data) => {
      if (type === "source.wait") throw new Error("publish fault");
      return real(type, data);
    });
    onTestFinished(() => spy.mockRestore());
    await silence();
    expect(spy.mock.calls.some(([t]) => t === "source.wait")).toBe(true);
    expect(stateFolder()).toEqual({ lockWaiting: false });
    probe.release();
    await turns(10);
    expect(stateFolder()).toBeUndefined();
    await advanceProbe(PROBE_EVERY);
    expect(probe.intervals.size).toBe(1);
    expect(strays).toEqual([]);
  }, 60_000);

  it("the raw frames and the service's log lines contain neither the library's path nor its folder's name", async () => {
    const root = await newLibrary();
    const before = logs.length;
    const stream = await openStream();
    await stream.next("library.state");
    await silence();
    const silentFrame = await stream.next("source.wait");
    const late = await openStream();
    const lateState = await late.next("library.state");
    probe.release();
    const answered = await stream.next("source.wait");
    for (const raw of [silentFrame.raw, answered.raw]) {
      expect(raw).not.toContain(root);
      expect(raw).not.toContain(LIB_FOLDER);
      expect(raw).not.toContain(LIB_NAME);
      expect(raw).not.toContain(tmp);
    }
    expect(JSON.stringify(lateState.data.libraryFolder)).toBe(JSON.stringify({ lockWaiting: false }));
    for (const f of folderFrames()) {
      const text = JSON.stringify(f);
      expect(text).not.toContain(LIB_FOLDER);
      expect(text).not.toContain(LIB_NAME);
    }
    const lines = logs.slice(before);
    expect(lines).not.toContain(root);
    expect(lines).not.toContain(LIB_FOLDER);
    expect(lines).not.toContain(LIB_NAME);
    expect(lines).not.toMatch(/libraryFolder|library\.json/);
  }, 60_000);

  it("without the seam, a library opened in the test's service probes its real folder and is never said silent", async () => {
    // The test's own service is closed first: one service per configuration folder.
    await svc!.close();
    svc = undefined;
    const own = await start({ watch: false });
    try {
      const path = join(tmp, "Real shelf");
      const r = await own.app.inject({ method: "POST", url: "/libraries", headers: { ...auth, "content-type": "application/json" }, payload: JSON.stringify({ path, name: "Real" }) });
      expect(r.statusCode, r.body).toBe(200);
      expect(probe.roots).toEqual([]);
      expect(own.state.libraryFolderSilent()).toBe(false);
      expect(own.state.libraryState()).not.toHaveProperty("libraryFolder");
    } finally {
      await own.close();
    }
  }, 60_000);

  it.skipIf(process.platform === "win32")(
    "probe (FIFO; skipped on win32): a child Node process whose main thread is held in a synchronous open of a FIFO answers no HTTP request and fires no timer until the FIFO is opened",
    async () => {
      const fifo = join(tmp, "held.fifo");
      execFileSync("mkfifo", [fifo]);
      const script = `
        const http = require("node:http");
        const fs = require("node:fs");
        const srv = http.createServer((q, r) => r.end("answered"));
        srv.listen(0, "127.0.0.1", () => {
          process.stdout.write("port " + srv.address().port + "\\n");
          setInterval(() => process.stdout.write("tick\\n"), 20);
          setTimeout(() => {
            process.stdout.write("blocking\\n");
            fs.openSync(process.argv[1], "r");
            process.stdout.write("unblocked\\n");
          }, 100);
        });
      `;
      const child = spawn(process.execPath, ["-e", script, fifo], { stdio: ["ignore", "pipe", "inherit"] });
      onTestFinished(() => {
        child.kill("SIGKILL");
      });
      let out = "";
      child.stdout.on("data", (c: Buffer) => (out += c.toString()));
      await until(() => out.includes("blocking\n"), 20_000, "the child to block");
      const port = Number(/port (\d+)/.exec(out)![1]);
      const ticksAt = (s: string) => s.split("\n").filter((l) => l === "tick").length;
      // Let the write that announced the block reach us, then count.
      await new Promise((r) => setTimeout(r, 100));
      const ticksHeld = ticksAt(out);
      let answer: string | undefined;
      const req = httpRequest({ host: "127.0.0.1", port, path: "/" }, (res) => {
        let b = "";
        res.on("data", (c: Buffer) => (b += c.toString()));
        res.on("end", () => (answer = b));
      });
      req.on("error", () => {});
      req.end();
      await new Promise((r) => setTimeout(r, 500));
      expect(answer).toBeUndefined();
      expect(ticksAt(out)).toBe(ticksHeld);
      expect(out).not.toContain("unblocked");
      // The FIFO is opened (non-blocking: its reader waits): the thread runs again, the request is answered, timers fire.
      const fd = openSync(fifo, fsConstants.O_WRONLY | fsConstants.O_NONBLOCK);
      writeSync(fd, "x");
      closeSync(fd);
      await until(() => answer === "answered", 20_000, "the held request to be answered");
      await until(() => ticksAt(out) > ticksHeld, 20_000, "a timer to fire again");
      expect(out).toContain("unblocked");
      child.kill("SIGKILL");
    },
    60_000,
  );
});
