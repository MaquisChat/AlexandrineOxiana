/**
 * FR-652 (R96): a live event never carries an error's raw name, message or stack. A failure is told as the routes
 * tell it: a code and a sentence a person can read (an unknown error: the service's general sentence), or, for a
 * capture queue, the kind of error its own record keeps. Here a TypeError whose message holds a path (a project's
 * title and a person's name) ends a capture queue and an import batch; no event's payload carries any of it.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deviceDeps, errorName, type BatchHandle, type Deps, type JobResult, type WorkerClient } from "@ao/library";
import { eventError } from "./errors.js";
import type { ServiceEvent } from "./events.js";
import { createService, type LibraryService, type WorkerProvider } from "./server.js";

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

async function until(fn: () => boolean): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("condition not reached");
}

/** Nothing of the raw error in any payload: not its name, not its message, not the path or the names in it. */
function expectClean(events: ServiceEvent[]): void {
  const all = JSON.stringify(events.map((e) => e.data));
  for (const bad of ["TypeError", "Cannot read properties", "Maria Okafor", "Interviews with", "consent.pdf", "/Users/ana", "original/"]) expect(all, bad).not.toContain(bad);
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-event-errors-"));
  deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
});
async function start(): Promise<void> {
  svc = await createService({ token: TOKEN, deps, worker: throwingWorker(), autoStartWorker: false, logStream: new Writable({ write: (_c, _e, cb) => cb() }) });
  expect((await call({ method: "POST", url: "/libraries", body: { path: join(tmp, "Lib"), name: "Lib" } })).status).toBe(200);
}
afterEach(async () => {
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
    const q = await call({ method: "POST", url: `/projects/${pid}/capture`, body: { urls: ["https://www.youtube.com/watch?v=dQw4w9WgXcQ"] } });
    expect(q.status, q.body).toBeLessThan(300);
    await until(() => events.some((e) => e.type === "capture.progress" && e.data.finished === true));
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
    svc.state.followBatch(svc.state.requireSession(), pid, handle);
    await until(() => events.some((e) => e.type === "import.progress" && e.data.state === "failed"));
    const failed = events.find((e) => e.type === "import.progress" && e.data.state === "failed")!;
    expect(failed.data.error).toEqual({ code: "INTERNAL", message: GENERAL });
    expectClean(events);
  });
});
