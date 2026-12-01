/**
 * FR-652 (R96): a live event never carries an error's raw name, message or stack. A failure is told as the routes
 * tell it: a code and a sentence a person can read (an unknown error: the service's general sentence), or, for a
 * capture queue, the kind of error its own record keeps. Here a TypeError whose message holds a path (a project's
 * title and a person's name) ends a links queue, a profile run's queue, an import batch, a backup and an index
 * rebuild; no event's payload carries any of it. Each test waits for the event itself.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InvalidInputError, deviceDeps, errorName, rebuildIndexIfNeeded, type BatchHandle, type Deps, type JobResult, type WorkerClient } from "@ao/library";
import { eventError } from "./errors.js";
import type { ServiceEvent } from "./events.js";
import { createService, type LibraryService, type WorkerProvider } from "./server.js";

/** What the next backup or index rebuild throws (nothing: the library's own). */
const fail = vi.hoisted(() => ({ backup: undefined as unknown, rebuild: undefined as unknown }));
vi.mock("@ao/library", async (importOriginal) => {
  const real = await importOriginal<typeof import("@ao/library")>();
  return {
    ...real,
    backupIfDue: async (...a: Parameters<typeof real.backupIfDue>) => {
      if (fail.backup !== undefined) throw fail.backup;
      return real.backupIfDue(...a);
    },
  };
});

const TOKEN = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
processing:
  metadata_lookup: []
captureMethods: [manual_upload, downloader]
`;
const SECRET_PATH = "/Users/ana/Library Root/Projects/Interviews with Maria Okafor/original/consent.pdf";
const RAW = new TypeError(`Cannot read properties of undefined (reading 'files') at ${SECRET_PATH}`);
const GENERAL = "Something went wrong. Nothing was changed by this request unless it says otherwise.";

let tmp: string;
let deps: Deps;
let svc: LibraryService;

/** A worker whose every download throws the TypeError above (a bug, not a failure the worker reports). */
function throwingWorker(): WorkerProvider {
  return {
    async start() {
      const client = {
        async submit(): Promise<JobResult> {
          throw RAW;
        },
        async resumePending() {
          return [];
        },
      } as unknown as WorkerClient;
      return { clientFor: () => client, versions: async () => ({}), updateTools: async () => ({ ytDlp: { old: null, new: null, managed: false }, galleryDl: { version: null, pinned: true } }), stop: async () => {} };
    },
  };
}

async function call(r: { method?: "GET" | "POST"; url: string; body?: unknown }) {
  const res = await svc.app.inject({
    method: r.method ?? "GET",
    url: r.url,
    headers: { authorization: `Bearer ${TOKEN}`, ...(r.body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(r.body !== undefined ? { payload: JSON.stringify(r.body) } : {}),
  });
  return { status: res.statusCode, json: res.json() as any, body: res.body };
}

/** The first event `pred` matches from now on: a promise the stream resolves (no polling). */
function nextEvent(pred: (e: ServiceEvent) => boolean): Promise<ServiceEvent> {
  return new Promise((resolve) => {
    const off = svc.state.events.subscribe((e) => {
      if (!pred(e)) return;
      off();
      resolve(e);
    });
  });
}

/** The service's work client: the route's own check gets it; every later call throws the TypeError. */
function workerFailsAfterTheRoute(): void {
  const real = svc.state.workerClient.bind(svc.state);
  let calls = 0;
  vi.spyOn(svc.state, "workerClient").mockImplementation(async () => {
    if (calls++ === 0) return real();
    throw RAW;
  });
}

/** Nothing of the raw error in any payload: not its name, not its message, not the path or the names in it. */
function expectClean(events: ServiceEvent[]): void {
  const all = JSON.stringify(events.map((e) => e.data));
  for (const bad of ["TypeError", "Cannot read properties", "Maria Okafor", "Interviews with", "consent.pdf", "/Users/ana", "original/"]) expect(all, bad).not.toContain(bad);
}

let logs: string;
/** As expectClean, for a capture queue's end: the kind of error ("TypeError") is what it carries; nothing of the message. */
function expectMessageClean(events: ServiceEvent[]): void {
  const all = JSON.stringify(events.map((e) => e.data));
  for (const bad of ["Cannot read properties", "Maria Okafor", "Interviews with", "consent.pdf", "/Users/ana", "original/", "TypeError:"]) expect(all, bad).not.toContain(bad);
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-event-errors-"));
  deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
  logs = "";
  fail.backup = undefined;
  fail.rebuild = undefined;
});
async function start(): Promise<void> {
  svc = await createService({
    token: TOKEN,
    deps,
    worker: throwingWorker(),
    autoStartWorker: false,
    logStream: new Writable({ write: (c, _e, cb) => ((logs += c.toString()), cb()) }),
    rebuildIndexIfNeeded: async (...a: Parameters<typeof rebuildIndexIfNeeded>) => {
      if (fail.rebuild !== undefined) throw fail.rebuild;
      return rebuildIndexIfNeeded(...a);
    },
  });
  expect((await call({ method: "POST", url: "/libraries", body: { path: join(tmp, "Lib"), name: "Lib" } })).status).toBe(200);
}
afterEach(async () => {
  vi.restoreAllMocks();
  await svc?.close();
  await rm(tmp, { recursive: true, force: true });
});

async function project(): Promise<string> {
  const r = await call({ method: "POST", url: "/projects", body: { name: "Study", governanceYaml: GOV, encryption: { enabled: false } } });
  expect(r.status, r.body).toBe(200);
  return r.json.project.id;
}

describe("what an event says of a failure (FR-652)", () => {
  it("a capture queue's end: the kind of error only, as its record keeps it", () => {
    expect(errorName(RAW)).toBe("TypeError");
    expect(JSON.stringify(errorName(RAW))).not.toContain("Maria");
  });
  it("an unknown error: the general sentence under INTERNAL, nothing of the error itself", () => {
    expect(eventError(RAW, [])).toEqual({ code: "INTERNAL", message: GENERAL });
  });
  it("a known failure: the route's code and sentence", () => {
    expect(eventError(Object.assign(new Error(`ENOSPC: no space left on device, write '${SECRET_PATH}'`), { code: "ENOSPC" }), [])).toEqual({ code: "DISK_FULL", message: "The disk is full. Free some space and try again." });
  });
});

describe("live events carry no raw error (FR-652, R96)", () => {
  it("a capture queue whose download throws a TypeError: nothing of it in any event", async () => {
    await start();
    const pid = await project();
    const events: ServiceEvent[] = [];
    svc.state.events.subscribe((e) => events.push(e));
    const ended = nextEvent((e) => e.type === "capture.progress" && e.data.finished === true);
    const q = await call({ method: "POST", url: `/projects/${pid}/capture`, body: { urls: ["https://www.youtube.com/watch?v=dQw4w9WgXcQ"] } });
    expect(q.status, q.body).toBeLessThan(300);
    await ended;
    await svc.state.idle();
    const end = events.filter((e) => e.type === "capture.progress" && e.data.finished === true);
    expect(end).toHaveLength(1);
    expectClean(events);
  });

  it("an import batch that fails with a TypeError: its end carries the code and the general sentence", async () => {
    await start();
    const pid = await project();
    const events: ServiceEvent[] = [];
    svc.state.events.subscribe((e) => events.push(e));
    const done = Promise.reject(RAW);
    done.catch(() => {});
    const handle = { batchId: "0190a5d2-0000-7000-8000-000000000001", progress: (async function* () {})(), done, cancel() {} } as unknown as BatchHandle;
    const ended = nextEvent((e) => e.type === "import.progress" && e.data.state === "failed");
    svc.state.followBatch(svc.state.requireSession(), pid, handle);
    const failed = await ended;
    expect(failed.data.error).toEqual({ code: "INTERNAL", message: GENERAL });
    expectClean(events);
  });

  it.each([
    ["without a system code", undefined, { code: "INTERNAL", message: GENERAL }],
    ["with a system code (EACCES)", "EACCES", undefined],
  ] as const)("an import batch's failure is written to the log by its kind only, %s: no message, so no path, file name, title or address of a project", async (_name, sysCode, event) => {
    await start();
    const pid = await project();
    const root = svc.state.requireSession().lib.root;
    // What no scrub recognises (R755): a library-relative path, a file's name, a quoted title, an address with its key.
    const inLibrary = new TypeError(
      `Cannot read “Maria Okafor, second interview” in Projects/Interviews with Maria Okafor/original/consent.pdf (also ${root}/Projects/Interviews with Maria Okafor) from https://example.org/item?key=aB3dE5fG7hJ9kL1mN3pQ5rS7tU9`,
    );
    if (sysCode !== undefined) Object.assign(inLibrary, { code: sysCode });
    const done = Promise.reject(inLibrary);
    done.catch(() => {});
    const handle = { batchId: "0190a5d2-0000-7000-8000-000000000002", progress: (async function* () {})(), done, cancel() {} } as unknown as BatchHandle;
    const ended = nextEvent((e) => e.type === "import.progress" && e.data.state === "failed");
    svc.state.followBatch(svc.state.requireSession(), pid, handle);
    const said = (await ended).data.error;
    if (event) expect(said).toEqual(event);
    await svc.state.idle();
    const line = logs.split("\n").find((l) => l.includes("import batch failed"));
    expect(line, logs.slice(-500)).toBeDefined();
    const logged = JSON.parse(line!) as { err?: unknown; errno?: unknown };
    expect(logged.err).toBe("TypeError");
    expect(logged.errno).toBe(sysCode);
    for (const bad of ["Maria Okafor", "Interviews with", "consent.pdf", "Projects/", root, "Cannot read", "example.org", "aB3dE5fG7hJ9kL1mN3pQ5rS7tU9"]) {
      expect(line, bad).not.toContain(bad);
      expect(JSON.stringify(said), bad).not.toContain(bad);
    }
  });

  it("a links queue ended by a TypeError (its work client throws): its end carries the kind of error only", async () => {
    await start();
    const pid = await project();
    workerFailsAfterTheRoute();
    const events: ServiceEvent[] = [];
    svc.state.events.subscribe((e) => events.push(e));
    const ended = nextEvent((e) => e.type === "capture.progress" && e.data.finished === true);
    const q = await call({ method: "POST", url: `/projects/${pid}/capture`, body: { urls: ["https://www.youtube.com/watch?v=dQw4w9WgXcQ"] } });
    expect(q.status, q.body).toBe(200);
    const end = await ended;
    expect(end.data).toEqual({ queueId: q.json.queueId, projectId: pid, finished: true, error: "TypeError" });
    await svc.state.idle();
    expectMessageClean(events);
    expect((await call({ url: `/projects/${pid}/captures/${q.json.queueId}` })).json).toMatchObject({ finished: true, error: "TypeError" });
  });

  it("a profile run's queue ended by a TypeError (its work client throws): its end carries the kind of error only", async () => {
    await start();
    const pid = await project();
    workerFailsAfterTheRoute();
    const events: ServiceEvent[] = [];
    svc.state.events.subscribe((e) => events.push(e));
    const ended = nextEvent((e) => e.type === "capture.progress" && e.data.finished === true);
    const r = await call({ method: "POST", url: `/projects/${pid}/capture-profile`, body: { url: "https://www.tiktok.com/@fake.dancer" } });
    // The run failed before it answered: the route answers as for any failure it does not know.
    expect(r.json.error).toEqual({ code: "INTERNAL", message: GENERAL });
    const end = await ended;
    expect(end.data).toMatchObject({ projectId: pid, finished: true, error: "TypeError" });
    await svc.state.idle();
    expectMessageClean(events);
  });

  it("a backup that fails with a TypeError: its job.progress carries the code and the general sentence", async () => {
    await start();
    const pid = await project();
    const events: ServiceEvent[] = [];
    svc.state.events.subscribe((e) => events.push(e));
    fail.backup = RAW;
    const ended = nextEvent((e) => e.type === "job.progress" && e.data.kind === "backup" && e.data.ok === false);
    await svc.state.runScheduledBackups(pid);
    const end = await ended;
    expect(end.data).toEqual({ kind: "backup", projectId: pid, ok: false, error: { code: "INTERNAL", message: GENERAL } });
    expectClean(events);
  });

  it("an index rebuild that fails with a TypeError: its job.progress and the library's state carry a fixed sentence", async () => {
    await start();
    await svc.state.idle();
    const events: ServiceEvent[] = [];
    svc.state.events.subscribe((e) => events.push(e));
    fail.rebuild = RAW;
    const ended = nextEvent((e) => e.type === "job.progress" && e.data.kind === "index" && e.data.ok === false);
    await expect(svc.state.rebuildIndex(svc.state.requireSession(), true)).rejects.toBe(RAW);
    const end = await ended;
    const sentence = `The library's search index could not be rebuilt. Your sources are safe in the library folder; try "Rebuild library from folder" again.`;
    expect(end.data).toEqual({ kind: "index", ok: false, error: sentence });
    expect(svc.state.requireSession().indexStatus).toMatchObject({ state: "failed", message: sentence });
    expectClean(events);
  });

  it("Minor 7: an index rebuild that fails with a known error: its sentence goes through the same scrub as every event", async () => {
    await start();
    await svc.state.idle();
    fail.rebuild = new InvalidInputError(`The folder ${SECRET_PATH} could not be read.`);
    const ended = nextEvent((e) => e.type === "job.progress" && e.data.kind === "index" && e.data.ok === false);
    await expect(svc.state.rebuildIndex(svc.state.requireSession(), true)).rejects.toBe(fail.rebuild);
    const end = await ended;
    expect(end.data.error).toBe(`The library's search index could not be rebuilt. The folder <path> could not be read. Your sources are safe in the library folder; try "Rebuild library from folder" again.`);
  });
});
