/**
 * FR-665 (R389 a): a capture whose address held a user name, a password or a secret parameter, which the stored address
 * does not keep, says so when its fetch fails — in the queue's live event, in the queue read again and in a profile
 * run's end — and the removed text is nowhere: not in the library's files (the job journal), an event, an answer or
 * the log. A job whose address held nothing secret, or that succeeds, never says it.
 */
import { readdir, readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HELD_SECRET_NOTE } from "@ao/core";
import { WorkerJobError, deviceDeps, plainReason, type Deps, type JobResult, type WorkerClient } from "@ao/library";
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
const SECRET = "SeCrEtVaLuE0123456789abcdefXYZ";
const PASSWORD = "hunter2pass";
const LOGIN = plainReason("LOGIN_REQUIRED");

let tmp: string;
let deps: Deps;
let svc: LibraryService;
let logs: string;
const answers: string[] = [];

/** A worker whose every download is refused by the platform (a sign-in is needed). */
function refusingWorker(): WorkerProvider {
  return {
    async start() {
      const client = {
        async submit(): Promise<JobResult> {
          throw new WorkerJobError("LOGIN_REQUIRED", "login required");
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
  answers.push(res.body);
  return { status: res.statusCode, json: res.json() as any, body: res.body };
}

function nextEvent(pred: (e: ServiceEvent) => boolean): Promise<ServiceEvent> {
  return new Promise((resolve) => {
    const off = svc.state.events.subscribe((e) => {
      if (!pred(e)) return;
      off();
      resolve(e);
    });
  });
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-held-secret-"));
  deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
  logs = "";
  answers.length = 0;
  svc = await createService({ token: TOKEN, deps, worker: refusingWorker(), autoStartWorker: false, logStream: new Writable({ write: (c, _e, cb) => ((logs += c.toString()), cb()) }) });
  expect((await call({ method: "POST", url: "/libraries", body: { path: join(tmp, "Lib"), name: "Lib" } })).status).toBe(200);
});
afterEach(async () => {
  await svc?.close();
  await rm(tmp, { recursive: true, force: true });
});

async function project(): Promise<string> {
  const r = await call({ method: "POST", url: "/projects", body: { name: "Study", governanceYaml: GOV, encryption: { enabled: false } } });
  expect(r.status, r.body).toBe(200);
  return r.json.project.id;
}

/** The removed text in no file under the library or the app's settings, no event, no answer and no log line. */
async function expectNowhere(events: ServiceEvent[]): Promise<void> {
  const places: Array<[string, string]> = [["events", JSON.stringify(events)], ["answers", answers.join("\n")], ["log", logs]];
  for (const e of await readdir(tmp, { recursive: true, withFileTypes: true })) {
    if (e.isFile()) places.push([join(e.parentPath, e.name), await readFile(join(e.parentPath, e.name), "latin1")]);
  }
  for (const [where, text] of places) for (const bad of [SECRET, PASSWORD]) expect(text.includes(bad), `${where}: ${bad}`).toBe(false);
}

describe("a capture whose address held a secret (FR-665)", () => {
  it("a links queue: the failed link says so in its event and when the queue is read again; another link does not", async () => {
    const pid = await project();
    const events: ServiceEvent[] = [];
    svc.state.events.subscribe((e) => events.push(e));
    const held = `https://ana:${PASSWORD}@www.youtube.com/watch?v=dQw4w9WgXcQ&access_token=${SECRET}`;
    const plain = "https://www.youtube.com/watch?v=aoTest00002";
    const ended = nextEvent((e) => e.type === "capture.progress" && e.data.finished === true);
    const q = await call({ method: "POST", url: `/projects/${pid}/capture`, body: { urls: [held, plain] } });
    expect(q.status, q.body).toBe(200);
    await ended;
    await svc.state.idle();
    const outcomes = events.filter((e) => e.type === "capture.progress" && e.data.outcome).map((e) => e.data.outcome);
    expect(outcomes).toEqual([
      expect.objectContaining({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", status: "failed", errorCode: "LOGIN_REQUIRED", heldSecret: true, reason: `${LOGIN} ${HELD_SECRET_NOTE}` }),
      expect.objectContaining({ url: plain, status: "failed", errorCode: "LOGIN_REQUIRED", reason: LOGIN }),
    ]);
    expect(outcomes[1]).not.toHaveProperty("heldSecret");
    const read = (await call({ url: `/projects/${pid}/captures/${q.json.queueId}` })).json;
    expect(read.items[0]).toMatchObject({ heldSecret: true, reason: `${LOGIN} ${HELD_SECRET_NOTE}` });
    expect(read.items[1]).not.toHaveProperty("heldSecret");
    await expectNowhere(events);
  });

  it("a profile run: its end says so, in the event, the queue read again and the run's own summary", async () => {
    const pid = await project();
    const events: ServiceEvent[] = [];
    svc.state.events.subscribe((e) => events.push(e));
    const ended = nextEvent((e) => e.type === "capture.progress" && e.data.finished === true);
    const r = await call({ method: "POST", url: `/projects/${pid}/capture-profile`, body: { url: `https://www.tiktok.com/@fake.dancer?access_token=${SECRET}` } });
    expect(r.status, r.body).toBe(200);
    const end = await ended;
    expect(end.data.report).toMatchObject({ status: "failed", errorCode: "LOGIN_REQUIRED", heldSecret: true, reason: `${LOGIN} ${HELD_SECRET_NOTE}` });
    await svc.state.idle();
    expect((await call({ url: `/projects/${pid}/captures/${r.json.queueId}` })).json.report).toMatchObject({ heldSecret: true, reason: `${LOGIN} ${HELD_SECRET_NOTE}` });
    const runs = (await call({ url: `/projects/${pid}/downloads` })).json;
    expect(JSON.stringify(runs)).toContain(HELD_SECRET_NOTE);
    await expectNowhere(events);
  });
});
