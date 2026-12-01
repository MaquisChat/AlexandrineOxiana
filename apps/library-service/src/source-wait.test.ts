/**
 * FR-783 (R735), T2: the service says when a change waits on a silent source file, and takes the stop.
 * - `source.wait` events (`{ wait: SourceWaitView | null, ended?: "given-up" }`) and `library.state`'s `sourceWait`
 *   (the same view, or null): the project's name and the last name of the file's folder only — never the path, never the
 *   file's name; no folder while the project is encrypted and locked (or its lock is pending), nor for a file inside the
 *   library's own folder. Nothing of the wait is written to a log.
 * - `POST /libraries/source-wait/stop { id }` → `{ stopped }`: open to any window of the session, no audit line, false
 *   for an id the service does not know.
 * - A drop that can be stopped: `POST /projects/:id/attach` takes an optional `attachId`, and
 *   `POST /projects/:id/attach/stop { attachId }` → `{ stopped }`; the files let go are `cancelled` with no reason; the
 *   request's own closing does not stop the attach; the attach's stop is gone once it has answered.
 *
 * Reads are held by the seam `sourceTest.before`; the silence runs on a virtual `sourceTest.waitClock`, the stall limit
 * on a manual `sourceTest.clock`. Every hold is let go in `onTestFinished` and at the start of `afterEach`, before the
 * service is closed (R706); every stream is aborted likewise.
 */
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AsyncResource } from "node:async_hooks";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { FOLDER_NOT_ANSWERING_TEXT, attachClosedSentence, type SourceWaitView } from "@ao/shared";
import { deviceDeps, type Deps } from "@ao/library";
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
const LOCKED = "The project is locked. Unlock it, then try again.";
/** The folder a dropped file lies in (its last name is what the screen may show) and the file's own name. */
const FOLDER = "Fieldwork audio";
const FILE = "interview-ana.pdf";
const PROJECT = "Health study";

let tmp: string;
let deps: Deps;
let svc: LibraryService | undefined;
let agent: MockAgent;
let previous: Dispatcher;
let clock: ReturnType<typeof manualClock>;
let wclock: ReturnType<typeof virtualWaitClock>;
let logs: string;
/** Every event the service published, in order. */
let events: ServiceEvent[];
/** Holds and streams let go before `afterEach` closes anything (R706). */
const letGoBeforeClose: Array<() => void> = [];
/** step + "\0" + path → the gate a read of that file at that step waits on. */
const holds = new Map<string, { reach: () => void; gate: Promise<void> }>();
/** Other services a test started, closed after the holds are let go. */
const others: LibraryService[] = [];

/** A clock whose armed timers run only on `fire()`; `lastMs` is the time the latest timer was armed for. */
function manualClock(): SourceClock & { fire(): void; armed(): number; lastMs(): number | undefined } {
  const timers = new Map<number, () => void>();
  let n = 0;
  let last: number | undefined;
  return {
    setTimeout(fn, ms) {
      timers.set(++n, fn);
      last = ms;
      return n;
    },
    clearTimeout(h) {
      timers.delete(h as number);
    },
    fire() {
      const fns = [...timers.values()];
      timers.clear();
      for (const f of fns) f();
    },
    armed: () => timers.size,
    lastMs: () => last,
  };
}

/**
 * A wait clock with virtual time: `advance(ms)` moves `now()` and runs every timer whose time has come, in order, each in
 * the async context it was armed in (as a real timer: inside a change's turn, the key of a project whose lock is pending
 * is still visible there, R752 I1).
 */
function virtualWaitClock(): WaitClock & { advance(ms: number): void } {
  let now = 0;
  let n = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    setTimeout(fn, ms) {
      // As a real timer does, the callback runs in the async context it was armed in (the change's turn, R752 I1).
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

async function start(): Promise<LibraryService> {
  const s = await createService({
    token: TOKEN,
    deps,
    worker: null,
    // Every level: no line of the service, at any level, may carry the wait's folder or file.
    logLevel: "trace",
    logStream: new Writable({ write: (c, _e, cb) => ((logs += c.toString()), cb()) }),
  });
  s.state.events.subscribe((e) => events.push(e));
  return s;
}

beforeEach(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "ao-source-wait-")));
  deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
  agent = new MockAgent();
  agent.disableNetConnect();
  previous = getGlobalDispatcher();
  setGlobalDispatcher(agent);
  clock = manualClock();
  wclock = virtualWaitClock();
  holds.clear();
  logs = "";
  events = [];
  sourceTest.clock = clock;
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
  for (const o of others.splice(0)) await o.close();
  ports.clear();
  sourceTest.before = undefined;
  sourceTest.clock = undefined;
  sourceTest.waitClock = undefined;
  setGlobalDispatcher(previous);
  await agent.close();
  await rm(tmp, { recursive: true, force: true });
});

/** The port each service listens on, once it does: its Host check then wants that host. */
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

async function newLibrary(on: LibraryService = svc!): Promise<string> {
  const path = join(tmp, "Lib");
  const r = await call({ method: "POST", url: "/libraries", body: { path, name: "Lib" } }, on);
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

async function pdf(name: string, title: string, folder = FOLDER, base = join(tmp, "Drive")): Promise<string> {
  const p = join(base, folder, name);
  await mkdir(dirname(p), { recursive: true });
  await writeFile(p, await buildPdf({ title, author: "Ana Souza", lines: [`${title}.`] }));
  return p;
}

/** Holds the read of `path` at `step`: `reached` once it waits there; `release` lets it go (also at the test's end). */
function holdAt(step: SourceStep, path: string): { reached: Promise<void>; release: () => void; released: () => boolean } {
  let release!: () => void;
  let wasReleased = false;
  const gate = new Promise<void>((r) => (release = () => ((wasReleased = true), r())));
  let reach!: () => void;
  const reached = new Promise<void>((r) => (reach = r));
  holds.set(`${step}\0${path}`, { reach, gate });
  onTestFinished(() => release());
  letGoBeforeClose.push(() => release());
  return { reached, release: () => release(), released: () => wasReleased };
}

/** Rejects (a failure bound only) if `p` does not settle within `ms`. */
async function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([p, new Promise<never>((_, rej) => (t = setTimeout(() => rej(new Error(`${what} did not happen within ${ms} ms`)), ms)))]);
  } finally {
    clearTimeout(t);
  }
}

/** Polls `ok` (a failure bound only). */
async function until(ok: () => boolean | Promise<boolean>, ms: number, what: string): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > deadline) throw new Error(`${what} did not happen within ${ms} ms`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

const turns = async (n = 5) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};
const settledFlag = (p: Promise<unknown>) => {
  const s = { settled: false };
  p.then(
    () => (s.settled = true),
    () => (s.settled = true),
  );
  return s;
};

/** The `source.wait` events published so far. */
const waits = () => events.filter((e) => e.type === "source.wait").map((e) => e.data as { wait: SourceWaitView | null; ended?: string });
const lastWait = () => waits().at(-1);
const stateWait = (on: LibraryService = svc!) => (on.state.libraryState() as { sourceWait?: SourceWaitView | null }).sourceWait;

/**
 * A request to the service on its real port, by node:http (the test's MockAgent refuses every connection made through
 * undici, so `fetch` cannot reach 127.0.0.1); resolves with the response once its head has arrived.
 */
function localRequest(port: number, method: "GET" | "POST", path: string, signal: AbortSignal, body?: unknown): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, method, path, signal, headers: { ...auth, ...(body !== undefined ? { "content-type": "application/json" } : {}) } }, resolve);
    req.on("error", reject);
    req.end(body !== undefined ? JSON.stringify(body) : undefined);
  });
}

/** An event stream on a real port: each frame as sent (raw) and parsed; aborted at the test's end. */
async function openStream(on: LibraryService = svc!) {
  const port = await listen(on);
  const ac = new AbortController();
  onTestFinished(() => ac.abort());
  letGoBeforeClose.push(() => ac.abort());
  const res = await localRequest(port, "GET", "/events", ac.signal);
  expect(res.statusCode).toBe(200);
  const reader = res[Symbol.asyncIterator]();
  const decoder = new TextDecoder();
  let buf = "";
  /** The next frame of `type` (frames of other types are skipped), with its raw text. */
  const next = async (type: string): Promise<{ raw: string; data: any }> => {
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
  return { next: (type: string) => within(next(type), 20_000, `a ${type} frame`), close: () => ac.abort() };
}

/** A drop of `files` through the route, its copy of `held` held at the seam; resolves once the copy waits there. */
async function dropHeldAtCopy(pid: string, files: string[], held: string, extra: Record<string, unknown> = {}) {
  const hold = holdAt("copy", held);
  const attaching = call({ method: "POST", url: `/projects/${pid}/attach`, body: { paths: files, ...extra } });
  await within(hold.reached, 30_000, "the copy to reach the seam");
  return { hold, attaching };
}

/** The project's audit lines (an unencrypted project's are plain JSON). */
async function auditCount(on: LibraryService, pid: string): Promise<number> {
  const s = on.state.session!;
  const dir = join(s.lib.root, s.repo.getProject(pid).folder, "audit");
  let n = 0;
  for (const f of await readdir(dir)) n += (await readFile(join(dir, f), "utf8")).split("\n").filter((l) => l.trim()).length;
  return n;
}

describe("the service says a change waits on a silent file (FR-783, R735)", () => {
  it("GET /events opens with library.state sourceWait: null; after 30 s of silence of a dropped file's copy, source.wait carries { id, projectId, project, folder, stopping: false }", async () => {
    await newLibrary();
    const pid = await newProject();
    const file = await pdf(FILE, "An interview in the field");
    const stream = await openStream();
    const first = await stream.next("library.state");
    expect(first.data).toMatchObject({ open: true, sourceWait: null });
    const { hold, attaching } = await dropHeldAtCopy(pid, [file], file);
    wclock.advance(SOURCE_STALL_MS - 1);
    expect(waits()).toEqual([]);
    expect(stateWait()).toBeNull();
    wclock.advance(1);
    const frame = await stream.next("source.wait");
    const id = svc!.state.session!.repo.sourceWait()!.id;
    expect(frame.data).toEqual({ wait: { id, projectId: pid, project: PROJECT, folder: FOLDER, stopping: false } });
    expect(frame.raw).not.toContain(FILE);
    expect(frame.raw).not.toContain(dirname(file));
    expect(frame.raw).not.toContain(tmp);
    expect(stateWait()).toEqual({ id, projectId: pid, project: PROJECT, folder: FOLDER, stopping: false });
    expect(JSON.stringify(svc!.state.libraryState())).not.toContain(FILE);
    expect(clock.armed()).toBe(0); // saying it arms nothing (R715: no limit without a stop)
    // The file answers: the wait ends with no "ended", and the file comes in.
    hold.release();
    const after = await stream.next("source.wait");
    expect(after.data).toEqual({ wait: null });
    const att = await within(attaching, 30_000, "the attach to answer");
    expect(att.status, att.body).toBe(200);
    expect(["created", "needs-review"]).toContain(att.json.items[0].outcome);
    expect(stateWait()).toBeNull();
  }, 60_000);

  it("POST /libraries/source-wait/stop {id}: { stopped: true }; the attach answers failed with FOLDER_NOT_ANSWERING_TEXT; source.wait { wait: null, ended: 'given-up' } follows", async () => {
    await newLibrary();
    const pid = await newProject();
    const file = await pdf(FILE, "An interview in the field");
    const audit = await auditCount(svc!, pid);
    const { hold, attaching } = await dropHeldAtCopy(pid, [file], file);
    const s = settledFlag(attaching);
    wclock.advance(SOURCE_STALL_MS);
    const view = lastWait()!.wait!;
    expect(view).toMatchObject({ projectId: pid, stopping: false });
    const r = await call({ method: "POST", url: "/libraries/source-wait/stop", body: { id: view.id } });
    expect(r.status, r.body).toBe(200);
    expect(r.json).toEqual({ stopped: true });
    // Asked to end: said at once; the limit counted from the last answer (R735 1 a) lets the file go at once.
    expect(lastWait()).toEqual({ wait: { ...view, stopping: true } });
    expect(stateWait()).toEqual({ ...view, stopping: true });
    expect(clock.armed()).toBe(1);
    expect(clock.lastMs()).toBe(0);
    await turns();
    expect(s.settled).toBe(false);
    clock.fire();
    const att = await within(attaching, 20_000, "the attach to answer");
    expect(att.status, att.body).toBe(200);
    expect(att.json.items).toEqual([{ path: file, outcome: "failed", reason: FOLDER_NOT_ANSWERING_TEXT }]);
    expect(lastWait()).toEqual({ wait: null, ended: "given-up" });
    expect(stateWait()).toBeNull();
    expect(hold.released()).toBe(false);
    expect(await auditCount(svc!, pid)).toBe(audit); // "Stop waiting" writes no audit line (R735 10)
  }, 60_000);

  it("a stale id: { stopped: false }; an id the service never knew: { stopped: false }; a missing id is refused in plain words; no library: 503", async () => {
    await newLibrary();
    const pid = await newProject();
    const first = await pdf(FILE, "The first interview");
    const second = await pdf("second.pdf", "The second interview");
    const one = await dropHeldAtCopy(pid, [first], first);
    wclock.advance(SOURCE_STALL_MS);
    const stale = lastWait()!.wait!.id;
    one.hold.release();
    await within(one.attaching, 30_000, "the first attach");
    // The next change waits on its own silent copy: the first id stops nothing.
    const two = await dropHeldAtCopy(pid, [second], second);
    wclock.advance(SOURCE_STALL_MS);
    const own = lastWait()!.wait!;
    expect(own.id).not.toBe(stale);
    for (const id of [stale, "no-such-wait"]) {
      const r = await call({ method: "POST", url: "/libraries/source-wait/stop", body: { id } });
      expect(r.status, r.body).toBe(200);
      expect(r.json).toEqual({ stopped: false });
    }
    expect(clock.armed()).toBe(0);
    expect(stateWait()).toEqual(own);
    const missing = await call({ method: "POST", url: "/libraries/source-wait/stop", body: {} });
    expect(missing.status).toBe(400);
    expect(missing.json.error.message).toMatch(/"id"/);
    const long = await call({ method: "POST", url: "/libraries/source-wait/stop", body: { id: "x".repeat(65) } });
    expect(long.status).toBe(400);
    two.hold.release();
    await within(two.attaching, 30_000, "the second attach");
    expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
    const none = await call({ method: "POST", url: "/libraries/source-wait/stop", body: { id: own.id } });
    expect(none.status).toBe(503);
    expect(none.json.error).toMatchObject({ code: "LIBRARY_OFFLINE", message: "No library is open." });
  }, 60_000);

  it("an encrypted project: folder present while unlocked; after POST /projects/:id/lock the next source.wait has no folder; the wait ends once the stall clock fires", async () => {
    await newLibrary();
    const pid = await newProject("Sealed study", true);
    const file = await pdf(FILE, "A sealed interview");
    const { hold, attaching } = await dropHeldAtCopy(pid, [file], file);
    wclock.advance(SOURCE_STALL_MS);
    const view = lastWait()!.wait!;
    expect(view).toEqual({ id: view.id, projectId: pid, project: "Sealed study", folder: FOLDER, stopping: false });
    const lock = await call({ method: "POST", url: `/projects/${pid}/lock` });
    expect(lock.status, lock.body).toBe(200);
    const locking = lastWait()!.wait!;
    expect(locking).toEqual({ id: view.id, projectId: pid, project: "Sealed study", stopping: true });
    expect(locking).not.toHaveProperty("folder");
    expect(stateWait()).toEqual(locking);
    expect(JSON.stringify(svc!.state.libraryState())).not.toContain(FOLDER);
    clock.fire();
    const att = await within(attaching, 20_000, "the attach to answer");
    expect(att.json.items).toEqual([{ path: file, outcome: "failed", reason: LOCKED }]);
    expect(lastWait()).toEqual({ wait: null, ended: "given-up" });
    expect(stateWait()).toBeNull();
    // Every source.wait after the lock was asked carries no folder.
    const at = waits().findIndex((w) => w.wait?.stopping);
    for (const w of waits().slice(at)) expect(JSON.stringify(w)).not.toContain(FOLDER);
    expect(hold.released()).toBe(false);
  }, 60_000);

  it("R752 I1: a lock asked before the silence: the wait begins with no folder", async () => {
    await newLibrary();
    const pid = await newProject("Sealed study", true);
    const file = await pdf(FILE, "A sealed interview");
    const early = await openStream();
    expect((await early.next("library.state")).data).toMatchObject({ sourceWait: null });
    const { hold, attaching } = await dropHeldAtCopy(pid, [file], file);
    wclock.advance(1_000);
    const lock = await call({ method: "POST", url: `/projects/${pid}/lock` });
    expect(lock.status, lock.body).toBe(200);
    expect(waits()).toEqual([]); // nothing silent yet
    // The limit counts from the last answer (R735 1 a): 29 s remain; the wait clock reaches 30 s of silence first.
    expect(clock.lastMs()).toBe(SOURCE_STALL_MS - 1_000);
    wclock.advance(SOURCE_STALL_MS);
    const view = lastWait()!.wait!;
    expect(view).toEqual({ id: view.id, projectId: pid, project: "Sealed study", stopping: true });
    const frame = await early.next("source.wait");
    expect(frame.data).toEqual({ wait: view });
    expect(frame.raw).not.toContain(FOLDER);
    expect(stateWait()).toEqual(view);
    // A stream opened now learns it, with no folder either.
    const late = await openStream();
    const first = await late.next("library.state");
    expect(first.data.sourceWait).toEqual(view);
    expect(first.raw).not.toContain(FOLDER);
    for (const w of waits()) expect(JSON.stringify(w)).not.toContain(FOLDER);
    clock.fire();
    const att = await within(attaching, 20_000, "the attach to answer");
    expect(att.json.items).toEqual([{ path: file, outcome: "failed", reason: LOCKED }]);
    expect(lastWait()).toEqual({ wait: null, ended: "given-up" });
    expect(hold.released()).toBe(false);
  }, 60_000);

  it("R752 M5: a wait whose project can no longer be found is not said at all (no made-up name)", async () => {
    await newLibrary();
    const pid = await newProject();
    const file = await pdf(FILE, "An interview whose project went");
    const { hold, attaching } = await dropHeldAtCopy(pid, [file], file);
    const repo = svc!.state.session!.repo;
    // The smallest seam: the project list no longer has it (as if it vanished mid-wait).
    const gone = vi.spyOn(repo, "listProjects").mockReturnValue([]);
    onTestFinished(() => gone.mockRestore());
    wclock.advance(SOURCE_STALL_MS);
    expect(repo.sourceWait()).toBeDefined();
    expect(waits()).toEqual([{ wait: null }]);
    expect(stateWait()).toBeNull();
    expect(JSON.stringify(waits())).not.toContain("a project");
    gone.mockRestore();
    expect(stateWait()).toMatchObject({ projectId: pid, project: PROJECT });
    hold.release();
    await within(attaching, 30_000, "the attach");
  }, 60_000);

  it("a file inside the library's folder is reported with no folder", async () => {
    const root = await newLibrary();
    const pid = await newProject();
    const inside = await pdf("held.pdf", "A file of the library's own", "Own copies", root);
    const repo = svc!.state.session!.repo;
    const hold = holdAt("copy", inside);
    const change = repo
      .mutate(pid, { action: "store", store: { identifiable: false, hasLocation: false } }, (tx) => tx.copyFile(inside, `${repo.getProject(pid).folder}/held.bin`))
      .then(
        () => "done",
        (e: unknown) => e,
      );
    await within(hold.reached, 30_000, "the copy to reach the seam");
    wclock.advance(SOURCE_STALL_MS);
    const view = lastWait()!.wait!;
    expect(view).toEqual({ id: view.id, projectId: pid, project: PROJECT, stopping: false });
    expect(stateWait()).toEqual(view);
    hold.release();
    expect(await within(change, 30_000, "the change")).toBe("done");
    expect(lastWait()).toEqual({ wait: null });
  }, 60_000);

  it("the service's log lines during and after the wait contain neither the folder's name nor the file's name", async () => {
    await newLibrary();
    const pid = await newProject();
    const file = await pdf(FILE, "An interview in the field");
    const before = logs.length;
    const { attaching } = await dropHeldAtCopy(pid, [file], file);
    wclock.advance(SOURCE_STALL_MS);
    const id = lastWait()!.wait!.id;
    expect((await call({ method: "POST", url: "/libraries/source-wait/stop", body: { id } })).json).toEqual({ stopped: true });
    clock.fire();
    await within(attaching, 20_000, "the attach to answer");
    expect((await call({ url: "/libraries/integrity" })).status).toBe(200);
    await svc!.state.idle();
    const during = logs.slice(before);
    expect(during.length).toBeGreaterThan(0); // the routes were logged
    for (const text of [during, logs]) {
      expect(text).not.toContain(FOLDER);
      expect(text).not.toContain(FILE);
      expect(text).not.toContain(dirname(file));
    }
  }, 60_000);
});

describe("a drop that can be stopped (FR-783, R735 5)", () => {
  it("POST /projects/:id/attach/stop while file 1's hash is held: { stopped: true }; the attach answers at once: file 1 and file 2 cancelled with no reason", async () => {
    await newLibrary();
    const pid = await newProject();
    const f1 = await pdf("one.pdf", "The first paper", "Desk");
    const f2 = await pdf("two.pdf", "The second paper", "Desk");
    const attachId = "0123456789abcdef0123456789abcdef";
    const hold = holdAt("hash", f1);
    const attaching = call({ method: "POST", url: `/projects/${pid}/attach`, body: { paths: [f1, f2], attachId } });
    await within(hold.reached, 30_000, "file 1's hash to reach the seam");
    const r = await call({ method: "POST", url: `/projects/${pid}/attach/stop`, body: { attachId } });
    expect(r.status, r.body).toBe(200);
    expect(r.json).toEqual({ stopped: true });
    const att = await within(attaching, 10_000, "the attach to answer");
    expect(att.status, att.body).toBe(200);
    expect(att.json.items).toEqual([
      { path: f1, outcome: "cancelled" },
      { path: f2, outcome: "cancelled" },
    ]);
    expect(hold.released()).toBe(false);
    expect(clock.armed()).toBe(0); // a read before the change is let go at once
    expect(svc!.state.session!.repo.listSourceIds(pid)).toEqual([]);
    // The attach has answered: its stop is gone.
    const again = await call({ method: "POST", url: `/projects/${pid}/attach/stop`, body: { attachId } });
    expect(again.json).toEqual({ stopped: false });
  }, 60_000);

  it("attach/stop with an unknown id: { stopped: false }; an attach without attachId behaves as before; a malformed attachId is refused", async () => {
    await newLibrary();
    const pid = await newProject();
    const unknown = await call({ method: "POST", url: `/projects/${pid}/attach/stop`, body: { attachId: "ffffffffffffffffffffffffffffffff" } });
    expect(unknown.status, unknown.body).toBe(200);
    expect(unknown.json).toEqual({ stopped: false });
    const otherProject = await call({ method: "POST", url: `/projects/no-such-project/attach/stop`, body: { attachId: "ffffffffffffffffffffffffffffffff" } });
    expect(otherProject.json).toEqual({ stopped: false });
    const file = await pdf("plain.pdf", "A plain paper", "Desk");
    const att = await call({ method: "POST", url: `/projects/${pid}/attach`, body: { paths: [file] } });
    expect(att.status, att.body).toBe(200);
    expect(att.json.items).toHaveLength(1);
    expect(["created", "needs-review"]).toContain(att.json.items[0].outcome);
    for (const attachId of ["short", "has space in it", "x".repeat(65), 42]) {
      const bad = await call({ method: "POST", url: `/projects/${pid}/attach`, body: { paths: [file], attachId } });
      expect(bad.status, String(attachId)).toBe(400);
      expect(bad.json.error.message).toMatch(/"attachId"/);
    }
    const missing = await call({ method: "POST", url: `/projects/${pid}/attach/stop`, body: {} });
    expect(missing.status).toBe(400);
  }, 60_000);

  it("the same attachId twice at once: the second attach is refused (409, nothing read) and the first is still stopped by it", async () => {
    await newLibrary();
    const pid = await newProject();
    const f1 = await pdf("one.pdf", "The first paper", "Desk");
    const f2 = await pdf("two.pdf", "The second paper", "Desk");
    const attachId = "abcdefabcdefabcdefabcdefabcdefab";
    const hold = holdAt("hash", f1);
    const attaching = call({ method: "POST", url: `/projects/${pid}/attach`, body: { paths: [f1], attachId } });
    await within(hold.reached, 30_000, "file 1's hash to reach the seam");
    const twice = await call({ method: "POST", url: `/projects/${pid}/attach`, body: { paths: [f2], attachId } });
    expect(twice.status, twice.body).toBe(409);
    expect(twice.json.error).toMatchObject({ code: "CONFLICT", message: "These files are already being attached." });
    expect(twice.body).not.toContain(f2);
    // The refusal took nothing away from the first attach: its stop still reaches it.
    expect((await call({ method: "POST", url: `/projects/${pid}/attach/stop`, body: { attachId } })).json).toEqual({ stopped: true });
    const att = await within(attaching, 10_000, "the first attach to answer");
    expect(att.json.items).toEqual([{ path: f1, outcome: "cancelled" }]);
    expect(svc!.state.session!.repo.listSourceIds(pid)).toEqual([]);
  }, 60_000);

  it("R752 M3: both stop routes answer during a move as at any other time (they write nothing)", async () => {
    await newLibrary();
    const pid = await newProject();
    const file = await pdf(FILE, "An interview during a move");
    const attachId = "0a1b2c3d4e5f60718293a4b5c6d7e8f9";
    const { attaching } = await dropHeldAtCopy(pid, [file], file, { attachId });
    wclock.advance(SOURCE_STALL_MS);
    const id = lastWait()!.wait!.id;
    svc!.state.moving = true; // as the move sets it while it waits for the changes in flight
    try {
      for (const [url, body] of [
        ["/libraries/source-wait/stop", { id: "no-such-wait" }],
        [`/projects/${pid}/attach/stop`, { attachId: "ffffffffffffffffffffffffffffffff" }],
      ] as const) {
        const r = await call({ method: "POST", url, body });
        expect(r.status, r.body).toBe(200);
        expect(r.json).toEqual({ stopped: false });
      }
      const wait = await call({ method: "POST", url: "/libraries/source-wait/stop", body: { id } });
      expect(wait.status, wait.body).toBe(200);
      expect(wait.json).toEqual({ stopped: true });
      const drop = await call({ method: "POST", url: `/projects/${pid}/attach/stop`, body: { attachId } });
      expect(drop.status, drop.body).toBe(200);
      expect(drop.json).toEqual({ stopped: true });
    } finally {
      svc!.state.moving = false;
    }
    clock.fire();
    const att = await within(attaching, 20_000, "the attach to answer");
    expect(att.json.items).toEqual([{ path: file, outcome: "failed", reason: FOLDER_NOT_ANSWERING_TEXT }]);
  }, 60_000);

  it("R752 M2: the library's close while file 1's hash is held, WITH an attachId: both files cancelled with the close's sentence, never without a reason", async () => {
    await newLibrary();
    const pid = await newProject();
    const f1 = await pdf("one.pdf", "The first paper", "Desk");
    const f2 = await pdf("two.pdf", "The second paper", "Desk");
    const attachId = "1234567890abcdef1234567890abcdef";
    const hold = holdAt("hash", f1);
    const attaching = call({ method: "POST", url: `/projects/${pid}/attach`, body: { paths: [f1, f2], attachId } });
    await within(hold.reached, 30_000, "file 1's hash to reach the seam");
    expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
    const att = await within(attaching, 20_000, "the attach to answer");
    expect(att.json.items).toEqual([
      { path: f1, outcome: "cancelled", reason: attachClosedSentence("one.pdf") },
      { path: f2, outcome: "cancelled", reason: attachClosedSentence("two.pdf") },
    ]);
    expect(hold.released()).toBe(false);
  }, 60_000);

  it("aborting the attach request does not stop the attach: its file is created", async () => {
    await newLibrary();
    const pid = await newProject();
    const file = await pdf("kept.pdf", "A paper that is kept", "Desk");
    const attachId = "00112233445566778899aabbccddeeff";
    const hold = holdAt("hash", file);
    const port = await listen(svc!);
    const ac = new AbortController();
    onTestFinished(() => ac.abort());
    const req = localRequest(port, "POST", `/projects/${pid}/attach`, ac.signal, { paths: [file], attachId }).catch((e: unknown) => e);
    await within(hold.reached, 30_000, "the hash to reach the seam");
    ac.abort();
    expect(await req).toMatchObject({ name: "AbortError" });
    await turns();
    hold.release();
    await until(() => svc!.state.session!.repo.listSourceIds(pid).length === 1, 30_000, "the file to come in");
    // Once the attach has ended, its stop is gone.
    await until(async () => (await call({ method: "POST", url: `/projects/${pid}/attach/stop`, body: { attachId } })).json.stopped === false, 10_000, "the attach's stop to go");
  }, 60_000);
});

describe("nothing of a wait is left behind (FR-783)", () => {
  it("the library's close while a wait is shown: source.wait { wait: null } before library.state { open: false }; a reopened library's state has sourceWait null and no attach's stop", async () => {
    const path = await newLibrary();
    const pid = await newProject();
    const file = await pdf(FILE, "An interview at the close");
    const attachId = "fedcba9876543210fedcba9876543210";
    const { attaching } = await dropHeldAtCopy(pid, [file], file, { attachId });
    wclock.advance(SOURCE_STALL_MS);
    expect(lastWait()!.wait).toMatchObject({ projectId: pid });
    const closing = call({ method: "POST", url: "/libraries/close" });
    await until(() => clock.armed() === 1, 10_000, "the close to arm the copy's limit");
    clock.fire();
    expect((await within(closing, 30_000, "the close")).status).toBe(200);
    const att = await within(attaching, 20_000, "the attach to answer");
    expect(att.json.items).toEqual([{ path: file, outcome: "cancelled", reason: attachClosedSentence(FILE) }]);
    const cleared = events.findIndex((e) => e.type === "source.wait" && (e.data as { wait: unknown }).wait === null);
    const closed = events.findIndex((e) => e.type === "library.state" && (e.data as { open: boolean }).open === false);
    expect(cleared).toBeGreaterThanOrEqual(0);
    expect(closed).toBeGreaterThan(cleared);
    // After the close, nothing of the wait is said again.
    expect(events.slice(cleared + 1).filter((e) => e.type === "source.wait")).toEqual([]);
    expect(svc!.state.libraryState()).toEqual({ open: false });
    expect((await call({ method: "POST", url: "/libraries/open", body: { path } })).status).toBe(200);
    expect(stateWait()).toBeNull();
    expect((await call({ method: "POST", url: `/projects/${pid}/attach/stop`, body: { attachId } })).json).toEqual({ stopped: false });
  }, 60_000);

  it("the service's close while a wait is shown: it is cleared, and a new service's stream opens with sourceWait null", async () => {
    const path = await newLibrary();
    const pid = await newProject();
    const file = await pdf(FILE, "An interview at the end");
    const { attaching } = await dropHeldAtCopy(pid, [file], file);
    wclock.advance(SOURCE_STALL_MS);
    expect(stateWait()).toMatchObject({ projectId: pid });
    const closing = svc!.close();
    await until(() => clock.armed() === 1, 10_000, "the close to arm the copy's limit");
    clock.fire();
    await within(closing, 30_000, "the service's close");
    const old = svc!;
    svc = undefined;
    await attaching.catch(() => undefined);
    expect(old.state.session).toBeUndefined();
    // Given up at the service's closing, or cleared by the library's close: either way the last word is "no wait".
    expect(lastWait()!.wait).toBeNull();
    expect(old.state.libraryState()).toEqual({ open: false });
    const next = await start();
    others.push(next);
    expect((await call({ method: "POST", url: "/libraries/open", body: { path } }, next)).status).toBe(200);
    const stream = await openStream(next);
    const first = await stream.next("library.state");
    expect(first.data).toMatchObject({ open: true, sourceWait: null });
    stream.close();
  }, 60_000);
});
