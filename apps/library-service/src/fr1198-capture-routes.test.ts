/**
 * FR-1198 (part 2): the Capture screen's requests name the library whose project and rules are on screen. Here: every
 * capture route, named for one library while another is open, answers `other-library` and touches nothing of the open
 * one; and a list of links belongs to the library it was accepted in, also when another library is opened while the
 * request, or its queue, still waits.
 * Synthetic data: two libraries that hold the same project, as after its folder was copied between them outside the app.
 */
import { createHash } from "node:crypto";
import { cp, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { WorkerToolError, deviceDeps, type JobResult, type WorkerClient, type WorkerJob } from "@ao/library";
import { LIBRARY_CLOSED_TEXT, LIBRARY_HEADER } from "@ao/shared";
import { AnchorStore } from "../../../packages/library/src/repo/audit-store.js";
import { createService, type LibraryService, type ServiceOptions, type WorkerProvider } from "./server.js";

// The library as it is; only the rules' decision before a capture can be held by a test (it is otherwise the real one).
const decision = vi.hoisted(() => ({ then: undefined as undefined | (() => Promise<void>) }));
vi.mock("@ao/library", async (original) => {
  const library = await original<typeof import("@ao/library")>();
  const checkCaptureAllowed: typeof library.checkCaptureAllowed = async (...a) => {
    await library.checkCaptureAllowed(...a);
    const then = decision.then;
    decision.then = undefined;
    await then?.();
  };
  return { ...library, checkCaptureAllowed };
});

const token = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const EXT = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
const SHELL = "tauri://localhost";
const rules = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
processing:
  metadata_lookup: []
captureMethods: [manual_upload, downloader, browser_capture, page_fetch]
`;
// Invented addresses; nothing is asked of them (the stand-in helper only notes what it was handed).
const YT = "https://www.youtube.com/watch?v=aoTest00001";
const YT2 = "https://www.youtube.com/watch?v=aoTest00002";
const PROFILE = "https://www.instagram.com/some.invented.researcher/";
const PAGE = "https://example.invalid/an-invented-page";
const RUN = "019a6f00-0000-7000-8000-00000000abcd";
const otherLibrary = { code: "LIBRARY_CLOSED", message: LIBRARY_CLOSED_TEXT, reason: "other-library" };
const closed = { code: "LIBRARY_CLOSED", message: LIBRARY_CLOSED_TEXT };

let tmp: string, path: string, otherPath: string, svc: LibraryService;
/** Every gate opened after each test, so a failing test never leaves a request or a queue waiting. */
const gates: Array<() => void> = [];

function gate() {
  let open!: () => void;
  const held = new Promise<void>((r) => (open = r));
  gates.push(open);
  return { held, open };
}

/**
 * A stand-in media helper. Its start can be held (`holdStart`), and each download waits until `release()`, then fails
 * because the video downloader is not installed. `starts`: how often the helper was started; `calls`: every job it was
 * handed (each names the address it would have contacted).
 * `succeeds` (FR-1246 (2), off unless asked): the download then comes back with an invented post instead, its details
 * and a small recording written into the job's folder as the helper leaves them; `wrote` names those files.
 */
function standIn(o: { holdStart?: boolean; succeeds?: boolean } = {}) {
  const calls: WorkerJob[] = [];
  const wrote: string[] = [];
  const starting = gate();
  const downloading = gate();
  if (!o.holdStart) starting.open();
  const w = {
    calls,
    wrote,
    starts: 0,
    letStart: starting.open,
    release: downloading.open,
    async start() {
      w.starts++;
      await starting.held;
      const client = {
        async submit(_pid: string, job: WorkerJob): Promise<JobResult> {
          calls.push(job);
          await downloading.held;
          if (o.succeeds) {
            const id = /v=(\w+)$/.exec(job.input)![1]!;
            const info = join(job.output, `${id}.info.json`);
            const video = join(job.output, `${id}.mp4`);
            await writeFile(info, JSON.stringify({ id, title: `Post ${id}`, description: "An invented post.", timestamp: 1767312000, webpage_url: job.input, language: "en", availability: "public", channel: "Harbour Channel", uploader: "Harbour Channel", uploader_id: "@harbour_channel" }));
            await writeFile(video, "an invented video");
            wrote.push(info, video);
            return { id: `job-${calls.length}`, type: job.type, output: job.output, files: [info, video], meta: { files: [video], infoJson: [info], comments: [], tool: "yt-dlp", toolVersion: "2026.10.22", partial: false }, encrypted: false };
          }
          throw new WorkerToolError("TOOL_NOT_INSTALLED", "yt-dlp is not installed", "video-downloader");
        },
        async resumePending() {
          return [];
        },
      } as unknown as WorkerClient;
      return { clientFor: () => client, versions: async () => ({}), updateTools: async () => ({ ytDlp: { old: null, new: null, managed: false }, galleryDl: { version: null, pinned: true } }), stop: async () => {} };
    },
  };
  return w as typeof w & WorkerProvider;
}

type Verb = "GET" | "POST";
/** `library`: the library the request names; undefined names none. */
function call(method: Verb, url: string, payload?: unknown, library?: string, more: Record<string, string> = {}) {
  return svc.app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${token}`, ...(library !== undefined ? { [LIBRARY_HEADER]: library } : {}), ...more },
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
}

async function start(worker: WorkerProvider, more: Partial<ServiceOptions> = {}): Promise<void> {
  svc = await createService({ token, deps: { ...deviceDeps(join(tmp, "config")), settleMs: 0 }, worker, autoStartWorker: false, logLevel: "silent", pairing: { confirmPerMinute: 100 }, ...more });
  expect((await call("POST", "/libraries", { path, name: "Lib" })).statusCode).toBe(200);
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr1198-capture-"));
  path = join(tmp, "Lib");
  otherPath = join(tmp, "Other");
});
afterEach(async () => {
  decision.then = undefined;
  vi.restoreAllMocks();
  for (const g of gates.splice(0)) g();
  await svc?.close();
  await rm(tmp, { recursive: true, force: true });
});

/** Opens the library at `at`, and waits for what an opening does in the background. */
async function open(at: string) {
  const opened = await call("POST", "/libraries/open", { path: at });
  expect(opened.json(), opened.body).toMatchObject({ mode: "read-write" });
  await svc.state.idle();
}

/** A project in two libraries (A at `path`, B at `otherPath`), the same files in both; A is open when this returns. */
async function twoLibraries(before?: (pid: string) => Promise<void>) {
  const made = await call("POST", "/projects", { name: "Study", governanceYaml: rules, encryption: { enabled: false } });
  expect(made.statusCode, made.body).toBe(200);
  const pid: string = made.json().project.id;
  await before?.(pid);
  await svc.state.idle();
  const { repo, lib } = svc.state.requireWritable();
  const folder = repo.getProject(pid).folder;
  const other = await call("POST", "/libraries", { path: otherPath, name: "Other" });
  expect(other.statusCode, other.body).toBe(200);
  const otherId: string = other.json().libraryId;
  expect(otherId).not.toBe(lib.id);
  expect((await call("POST", "/libraries/close")).statusCode).toBe(200);
  await cp(join(path, folder), join(otherPath, folder), { recursive: true });
  // This computer's record of the copied log's head, so the copy opens without an integrity warning.
  const anchors = AnchorStore.forConfigDir(join(tmp, "config"));
  const heads = await anchors.readAll();
  heads[`${otherId}/${pid}`] = heads[`${lib.id}/${pid}`]!;
  await writeFile(anchors.path, JSON.stringify({ formatVersion: 1, anchors: heads }));
  await open(path);
  return { pid, folder, libraryId: lib.id, otherId };
}

/** Every file of a library (its lock and the search index aside), by its place in it, with the hash of its bytes. */
async function contents(root: string) {
  const out: Record<string, string> = {};
  for (const e of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const file = join(e.parentPath, e.name);
    const rel = relative(root, file).split(sep).join("/");
    if (rel === ".lock" || rel.startsWith("library.sqlite")) continue;
    out[rel] = createHash("sha256").update(await readFile(file)).digest("hex");
  }
  return out;
}

/** Waits until `fn` holds (a hang detector, not a budget). */
async function until(fn: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("condition not reached");
}

interface Row {
  what: string;
  /** The route as the service registers it. */
  route: string;
  at: (sid: string) => string;
  body?: Record<string, unknown>;
  /** The desktop app's page: its routes ask for the app's origin before anything else. */
  shell?: true;
}
/** Every request of the Capture screen that is not a GET. */
const rows: Row[] = [
  { what: "links", route: "/projects/:id/capture", at: () => "capture", body: { urls: [YT] } },
  { what: "a profile", route: "/projects/:id/capture-profile", at: () => "capture-profile", body: { url: PROFILE } },
  { what: "the estimate", route: "/projects/:id/capture-estimate", at: () => "capture-estimate", body: { url: PROFILE } },
  { what: "the browser session's acknowledgement", route: "/projects/:id/acknowledge", at: () => "acknowledge", body: { kind: "cookies" } },
  { what: "Got it for links a lock cut", route: "/projects/:id/captures/cut-by-lock/acknowledge", at: () => "captures/cut-by-lock/acknowledge" },
  { what: "set a scheduled check", route: "/projects/:id/scheduled-checks", at: () => "scheduled-checks", body: { url: "https://www.youtube.com/@another-invented-channel", every: "weekly" } },
  { what: "pause a scheduled check", route: "/projects/:id/scheduled-checks/:sid/pause", at: (sid) => `scheduled-checks/${sid}/pause` },
  { what: "resume a scheduled check", route: "/projects/:id/scheduled-checks/:sid/resume", at: (sid) => `scheduled-checks/${sid}/resume` },
  { what: "check now", route: "/projects/:id/scheduled-checks/:sid/check-now", at: (sid) => `scheduled-checks/${sid}/check-now` },
  { what: "remove a scheduled check", route: "/projects/:id/scheduled-checks/:sid/remove", at: (sid) => `scheduled-checks/${sid}/remove` },
  { what: "pause a run", route: "/projects/:id/downloads/:runId/pause", at: () => `downloads/${RUN}/pause` },
  { what: "stop a run", route: "/projects/:id/downloads/:runId/stop", at: () => `downloads/${RUN}/stop` },
  { what: "resume a run", route: "/projects/:id/downloads/:runId/resume", at: () => `downloads/${RUN}/resume` },
  { what: "discard a run", route: "/projects/:id/downloads/:runId/discard", at: () => `downloads/${RUN}/discard` },
  { what: "save a web page", route: "/projects/:id/page-capture", at: () => "page-capture", body: { url: PAGE }, shell: true },
  { what: "stop a web page", route: "/projects/:id/page-capture/:cid/stop", at: () => `page-capture/${RUN}/stop`, body: {}, shell: true },
];

it("every change of the Capture screen, made for one library while another is open: refused as another library's, nothing there is written, told or started", async () => {
  const worker = standIn();
  await start(worker);
  let sid = "";
  const m = await twoLibraries(async (pid) => {
    // A scheduled check both libraries hold: a pause, a resume or a removal that got through would change the open one.
    const set = await call("POST", `/projects/${pid}/scheduled-checks`, { url: PROFILE, every: "weekly" });
    expect(set.statusCode, set.body).toBe(200);
    sid = set.json().check.id;
  });
  // Each row is a route of the service (a path the service does not know would be refused the same way, proving nothing).
  for (const r of rows) expect(svc.app.hasRoute({ method: "POST", url: r.route }), r.what).toBe(true);
  await open(otherPath);
  const there = svc.state.requireSession();
  expect(there.lib.id).toBe(m.otherId);
  expect((await call("GET", `/projects/${m.pid}/scheduled-checks`)).json().checks.map((c: { id: string }) => c.id)).toEqual([sid]);
  const before = await contents(otherPath);
  const events: string[] = [];
  const off = svc.state.events.subscribe((e: { type: string }) => events.push(e.type));
  const browser = vi.spyOn(svc.state.pageCaptures, "beginPage");
  const starts = worker.starts;
  for (const r of rows) {
    const res = await call("POST", `/projects/${m.pid}/${r.at(sid)}`, r.body, m.libraryId, r.shell ? { origin: SHELL } : {});
    expect(res.statusCode, `${r.what}: ${res.body}`).toBe(409);
    expect(res.json(), r.what).toEqual({ error: otherLibrary });
  }
  await svc.state.idle();
  off();
  expect(events).toEqual([]);
  expect(await contents(otherPath)).toEqual(before);
  // No helper was started and none was handed an address; no page was begun; no queue is listed.
  expect(worker.starts).toBe(starts);
  expect(worker.calls).toEqual([]);
  expect(browser).not.toHaveBeenCalled();
  expect((await call("GET", `/projects/${m.pid}/captures`)).json()).toEqual({ queues: [] });
  expect((await call("GET", `/projects/${m.pid}/scheduled-checks`)).json().checks).toMatchObject([{ id: sid, paused: false }]);
  // Named for the library that is open, the same requests reach their handlers.
  const paused = await call("POST", `/projects/${m.pid}/scheduled-checks/${sid}/pause`, undefined, m.otherId);
  expect(paused.statusCode, paused.body).toBe(200);
  const queued = await call("POST", `/projects/${m.pid}/capture`, { urls: [YT] }, m.otherId);
  expect(queued.statusCode, queued.body).toBe(200);
  worker.release();
  await svc.state.idle();
}, 120_000);

it("a web page asked for a library that is not open, where the open one does not hold the project or holds it locked: that route's own answer, and nothing is saved", async () => {
  const worker = standIn();
  await start(worker);
  const made = await call("POST", "/projects", { name: "Study", governanceYaml: rules, encryption: { enabled: false } });
  const pid: string = made.json().project.id;
  const libraryId = svc.state.requireSession().lib.id;
  expect((await call("POST", "/libraries", { path: otherPath, name: "Other" })).statusCode).toBe(200);
  await svc.state.idle();
  const before = await contents(otherPath);
  const browser = vi.spyOn(svc.state.pageCaptures, "beginPage");
  const res = await call("POST", `/projects/${pid}/page-capture`, { url: PAGE }, libraryId, { origin: SHELL });
  expect(res.statusCode, res.body).toBe(404);
  expect(browser).not.toHaveBeenCalled();
  expect(await contents(otherPath)).toEqual(before);
});

it("Capture links accepted for one library, whose rules' decision is still out when another library is opened: refused, nothing is queued or captured in the other", async () => {
  const worker = standIn();
  await start(worker);
  const m = await twoLibraries();
  // The real decision, by A's rules; its answer is held back.
  const hold = gate();
  let deciding = false;
  decision.then = async () => {
    deciding = true;
    await hold.held;
  };
  const asked = call("POST", `/projects/${m.pid}/capture`, { urls: [YT] });
  await until(() => deciding);
  await open(otherPath);
  expect(svc.state.requireSession().lib.id).toBe(m.otherId);
  const before = await contents(otherPath);
  const events: string[] = [];
  const off = svc.state.events.subscribe((e: { type: string }) => events.push(e.type));
  hold.open();
  const res = await asked;
  expect(res.statusCode, res.body).toBe(409);
  expect(res.json()).toEqual({ error: closed });
  worker.release();
  await svc.state.idle();
  off();
  expect(events.filter((t) => t === "capture.progress")).toEqual([]);
  expect((await call("GET", `/projects/${m.pid}/captures`)).json()).toEqual({ queues: [] });
  expect(worker.calls).toEqual([]);
  expect(await contents(otherPath)).toEqual(before);
}, 60_000);

/** One library with a project, and "Capture links" asked of it with the rules' decision held back. */
async function heldAtTheDecision() {
  const made = await call("POST", "/projects", { name: "Study", governanceYaml: rules, encryption: { enabled: false } });
  expect(made.statusCode, made.body).toBe(200);
  const pid: string = made.json().project.id;
  await svc.state.idle();
  const session = svc.state.requireSession();
  const hold = gate();
  let deciding = false;
  decision.then = async () => {
    deciding = true;
    await hold.held;
  };
  const asked = call("POST", `/projects/${pid}/capture`, { urls: [YT] }, session.lib.id);
  await until(() => deciding);
  return { pid, session, asked, letDecide: hold.open };
}

it("Capture links whose rules' decision is still out when its library is closed and opened again at its place: the same library, so the links are accepted and captured there", async () => {
  const worker = standIn();
  await start(worker);
  const { pid, session, asked, letDecide } = await heldAtTheDecision();
  expect((await call("POST", "/libraries/close")).statusCode).toBe(200);
  await open(path);
  // Another session of the same library.
  expect(svc.state.requireSession()).not.toBe(session);
  expect(svc.state.requireSession().lib.id).toBe(session.lib.id);
  letDecide();
  const res = await asked;
  expect(res.statusCode, res.body).toBe(200);
  const queueId: string = res.json().queueId;
  await until(() => worker.calls.length === 1);
  worker.release();
  await svc.state.idle();
  expect(worker.calls.map((j) => JSON.stringify(j)).filter((j) => j.includes("aoTest00001"))).toHaveLength(1);
  const d = (await call("GET", `/projects/${pid}/captures/${queueId}`)).json();
  expect(d).toMatchObject({ finished: true, done: 1 });
  expect(d.items).toMatchObject([{ status: "failed", errorCode: "TOOL_NOT_INSTALLED" }]);
}, 60_000);

it("Capture links whose rules' decision is still out when its library is closed and none is opened: refused as before (no library is open), and nothing is queued", async () => {
  const worker = standIn();
  await start(worker);
  const { asked, letDecide } = await heldAtTheDecision();
  expect((await call("POST", "/libraries/close")).statusCode).toBe(200);
  expect(svc.state.session).toBeUndefined();
  const events: string[] = [];
  const off = svc.state.events.subscribe((e: { type: string }) => events.push(e.type));
  onTestFinished(off);
  letDecide();
  const res = await asked;
  expect(res.statusCode, res.body).toBe(503);
  expect(res.json().error.code).toBe("LIBRARY_OFFLINE");
  await svc.state.idle();
  expect(events.filter((t) => t === "capture.progress")).toEqual([]);
  expect(worker.calls).toEqual([]);
}, 60_000);

it("Capture links still waiting for the media helper to start when another library is opened: refused as before (the library it began with has no helper), nothing is queued or captured in the other", async () => {
  const worker = standIn({ holdStart: true });
  await start(worker);
  const m = await twoLibraries();
  const asked = call("POST", `/projects/${m.pid}/capture`, { urls: [YT] });
  await until(() => worker.starts === 1);
  await open(otherPath);
  const before = await contents(otherPath);
  worker.letStart();
  const res = await asked;
  expect(res.statusCode, res.body).toBe(503);
  expect(res.json().error.code).toBe("WORKER_UNAVAILABLE");
  worker.release();
  await svc.state.idle();
  expect((await call("GET", `/projects/${m.pid}/captures`)).json()).toEqual({ queues: [] });
  expect(worker.calls).toEqual([]);
  expect(await contents(otherPath)).toEqual(before);
}, 60_000);

async function extensionToken(): Promise<string> {
  const code = await call("POST", "/extension/pair");
  const c = await svc.app.inject({ method: "POST", url: "/extension/pair/confirm", headers: { origin: EXT, "content-type": "application/json" }, payload: JSON.stringify({ code: code.json().code }) });
  return c.json().token as string;
}
/** A list of links from the paired extension (it names no library). */
const fromExtension = (ext: string, pid: string, urls: string[]) =>
  svc.app.inject({ method: "POST", url: "/capture/browser/links", headers: { authorization: `Bearer ${ext}`, origin: EXT }, payload: { projectId: pid, urls } });

it("the extension's second list, waiting for its first, when another library is opened meanwhile: it ends as a failed queue and nothing of it is captured in the other", async () => {
  const worker = standIn();
  // A close gives running work this long, then goes on: the first list's download outlasts it, as a long one does.
  await start(worker, { closeGraceMs: 50 });
  const m = await twoLibraries();
  const ext = await extensionToken();
  const first = await fromExtension(ext, m.pid, [YT]);
  expect(first.statusCode, first.body).toBe(200);
  const second = await fromExtension(ext, m.pid, [YT2]);
  expect(second.statusCode, second.body).toBe(200);
  const waiting: string = second.json().queueId;
  await until(() => worker.calls.length === 1);
  const events: Array<{ type: string; data: any }> = [];
  const off = svc.state.events.subscribe((e: { type: string; data: unknown }) => events.push(e));
  onTestFinished(off);
  // The other library takes the first one's place while the first list's download is still out.
  const opened = call("POST", "/libraries/open", { path: otherPath });
  await until(() => svc.state.session?.lib.id === m.otherId);
  expect((await opened).statusCode).toBe(200);
  // What an opening does in the background has ended: only the two lists are left (the first one's download is held).
  await until(() => svc.state.workKinds().every((k) => k === "capture"));
  await new Promise((r) => setTimeout(r, 100));
  const before = await contents(otherPath);
  worker.release();
  await until(() => events.some((e) => e.type === "capture.progress" && e.data.queueId === waiting && e.data.finished));
  await svc.state.idle();
  const end = events.filter((e) => e.type === "capture.progress" && e.data.queueId === waiting);
  expect(end).toHaveLength(1);
  expect(end[0]!.data.error).toMatch(/^LibraryClosedError/);
  expect(end[0]!.data.outcome).toBeUndefined();
  // The helper was handed the first list's address only.
  expect(worker.calls.map((j) => JSON.stringify(j)).filter((j) => j.includes("aoTest00002"))).toEqual([]);
  expect(await contents(otherPath)).toEqual(before);
}, 60_000);

it("the extension's second list, waiting for its first, when another library is put at its library's place and opened meanwhile: it ends as a failed queue and nothing of it is captured there", async () => {
  const worker = standIn();
  // A close gives running work this long, then goes on: the first list's download outlasts it, as a long one does.
  await start(worker, { closeGraceMs: 50 });
  const m = await twoLibraries();
  const ext = await extensionToken();
  const first = await fromExtension(ext, m.pid, [YT]);
  expect(first.statusCode, first.body).toBe(200);
  const second = await fromExtension(ext, m.pid, [YT2]);
  expect(second.statusCode, second.body).toBe(200);
  const waiting: string = second.json().queueId;
  await until(() => worker.calls.length === 1);
  const events: Array<{ type: string; data: any }> = [];
  const off = svc.state.events.subscribe((e: { type: string; data: unknown }) => events.push(e));
  onTestFinished(off);
  // The library is closed, its folder is put aside and the other library's folder is put in its place (as when
  // folders are renamed outside the app), and that one is opened: the same folder, another library.
  expect((await call("POST", "/libraries/close")).statusCode).toBe(200);
  await rename(path, join(tmp, "Away"));
  await rename(otherPath, path);
  const opened = await call("POST", "/libraries/open", { path });
  expect(opened.json(), opened.body).toMatchObject({ mode: "read-write" });
  expect(svc.state.requireSession().lib.id).toBe(m.otherId);
  expect(svc.state.requireSession().lib.root).toBe(path);
  // What an opening does in the background has ended: only the two lists are left (the first one's download is held).
  await until(() => svc.state.workKinds().every((k) => k === "capture"));
  await new Promise((r) => setTimeout(r, 100));
  const before = await contents(path);
  worker.release();
  await until(() => events.some((e) => e.type === "capture.progress" && e.data.queueId === waiting && e.data.finished));
  await svc.state.idle();
  const end = events.filter((e) => e.type === "capture.progress" && e.data.queueId === waiting);
  expect(end).toHaveLength(1);
  expect(end[0]!.data.error).toMatch(/^LibraryClosedError/);
  expect(end[0]!.data.outcome).toBeUndefined();
  // The helper was handed the first list's address only.
  expect(worker.calls.map((j) => JSON.stringify(j)).filter((j) => j.includes("aoTest00002"))).toEqual([]);
  expect(await contents(path)).toEqual(before);
}, 60_000);

it("the extension's second list, waiting for its first, when its library is closed and opened again at its place meanwhile: the same library, so it is captured there", async () => {
  const worker = standIn();
  // A close gives running work this long, then goes on: the first list's download outlasts it, as a long one does.
  await start(worker, { closeGraceMs: 50 });
  const made = await call("POST", "/projects", { name: "Study", governanceYaml: rules, encryption: { enabled: false } });
  expect(made.statusCode, made.body).toBe(200);
  const pid: string = made.json().project.id;
  await svc.state.idle();
  const session = svc.state.requireSession();
  const ext = await extensionToken();
  const first = await fromExtension(ext, pid, [YT]);
  expect(first.statusCode, first.body).toBe(200);
  const second = await fromExtension(ext, pid, [YT2]);
  expect(second.statusCode, second.body).toBe(200);
  const waiting: string = second.json().queueId;
  await until(() => worker.calls.length === 1);
  const events: Array<{ type: string; data: any }> = [];
  const off = svc.state.events.subscribe((e: { type: string; data: unknown }) => events.push(e));
  onTestFinished(off);
  // The library is closed and opened again while the first list's download is still out.
  expect((await call("POST", "/libraries/close")).statusCode).toBe(200);
  const opened = await call("POST", "/libraries/open", { path });
  expect(opened.json(), opened.body).toMatchObject({ mode: "read-write" });
  // Another session of the same library.
  expect(svc.state.requireSession()).not.toBe(session);
  expect(svc.state.requireSession().lib.id).toBe(session.lib.id);
  // What an opening does in the background has ended: only the two lists are left (the first one's download is held).
  await until(() => svc.state.workKinds().every((k) => k === "capture"));
  worker.release();
  await until(() => events.some((e) => e.type === "capture.progress" && e.data.queueId === waiting && e.data.finished));
  await svc.state.idle();
  // The helper was handed the second list's address once, and the list did not end as one whose library was closed.
  expect(worker.calls.map((j) => JSON.stringify(j)).filter((j) => j.includes("aoTest00002"))).toHaveLength(1);
  const end = events.filter((e) => e.type === "capture.progress" && e.data.queueId === waiting && e.data.finished);
  expect(end).toHaveLength(1);
  expect(end[0]!.data.error).toBeUndefined();
  expect(end[0]!.data.outcome).toMatchObject({ status: "failed", errorCode: "TOOL_NOT_INSTALLED" });
}, 60_000);

// ---- FR-1246 (2): did the first list, accepted before the close, write into the library opened again? ----

type Entry = { seq: number; action: string };
/** The project's audit log and the library's own, read as the audit screens read them (oldest first), and the library's files. */
async function seen(pid: string) {
  const read = async (url: string) => {
    const res = await call("GET", url);
    expect(res.statusCode, res.body).toBe(200);
    const page: { events: Entry[]; total: number } = res.json();
    // The whole log, not a page of it.
    expect(page.events).toHaveLength(page.total);
    return page.events.slice().reverse();
  };
  return { project: await read(`/projects/${pid}/audit?limit=1000`), library: await read("/libraries/audit?limit=1000"), files: await contents(path) };
}
/** The run's own work folders under the library's `.tmp` (each a `capture-<id>` folder, removed when its link has ended). */
const workFolders = async () => (await readdir(join(path, ".tmp")).catch(() => [] as string[])).filter((n) => n.startsWith("capture-"));
/**
 * What one list writes into its project's log when it is accepted and its one link is begun: one entry, the capture
 * decision before the download. (The check at the accepting and the store decision, both allowed, write none.) Measured
 * in the first-list cases, used for the two lists.
 */
const ONE_LIST = [{ action: "capture", decision: { result: "allow" }, details: { op: "capture.link", platform: "youtube", cookies: false } }];

/**
 * One list from the extension, its first link's download held; the library is closed and opened again at its place;
 * then the download is let go and the list ends. Returns what the logs and the files were before the download came back
 * and after the list's end, how the list ended (`end`) and how each of its links ended, in order (`outcomes`).
 * With more than one address the following links begin only after the reopening.
 */
async function firstListAcrossAReopening(worker: ReturnType<typeof standIn>, urls: string[] = [YT]) {
  // A close gives running work this long, then goes on: the list's download outlasts it, as a long one does.
  await start(worker, { closeGraceMs: 50 });
  const made = await call("POST", "/projects", { name: "Study", governanceYaml: rules, encryption: { enabled: false } });
  expect(made.statusCode, made.body).toBe(200);
  const pid: string = made.json().project.id;
  await svc.state.idle();
  const session = svc.state.requireSession();
  const fresh = await seen(pid);
  const ext = await extensionToken();
  const first = await fromExtension(ext, pid, urls);
  expect(first.statusCode, first.body).toBe(200);
  const queueId: string = first.json().queueId;
  await until(() => worker.calls.length === 1);
  // In the session that accepted it: the list's entries, all of them, before its download.
  const accepted = await seen(pid);
  expect(accepted.project.slice(0, fresh.project.length)).toEqual(fresh.project);
  expect(accepted.project.slice(fresh.project.length)).toMatchObject(ONE_LIST);
  expect(accepted.project).toHaveLength(fresh.project.length + ONE_LIST.length);
  expect(await workFolders()).toHaveLength(1);
  const events: Array<{ type: string; data: any }> = [];
  const off = svc.state.events.subscribe((e: { type: string; data: unknown }) => events.push(e));
  onTestFinished(off);
  expect((await call("POST", "/libraries/close")).statusCode).toBe(200);
  const opened = await call("POST", "/libraries/open", { path });
  expect(opened.json(), opened.body).toMatchObject({ mode: "read-write" });
  // Another session of the same library.
  expect(svc.state.requireSession()).not.toBe(session);
  expect(svc.state.requireSession().lib.id).toBe(session.lib.id);
  // What an opening does in the background has ended: only the list is left (its download is held).
  await until(() => svc.state.workKinds().every((k) => k === "capture"));
  await new Promise((r) => setTimeout(r, 100));
  const before = await seen(pid);
  // What came into the project's log between the accepting and here is the opening's own: the backup that was due
  // (its decision and its record). Nothing of a capture.
  expect(before.project.slice(0, accepted.project.length)).toEqual(accepted.project);
  expect(before.project.slice(accepted.project.length).map((e) => e.action)).toEqual(["backup", "backup.create"]);
  worker.release();
  await until(() => events.some((e) => e.type === "capture.progress" && e.data.queueId === queueId && e.data.finished));
  await svc.state.idle();
  const after = await seen(pid);
  const end = events.filter((e) => e.type === "capture.progress" && e.data.queueId === queueId && e.data.finished);
  expect(end).toHaveLength(1);
  const outcomes = events.filter((e) => e.type === "capture.progress" && e.data.queueId === queueId).map((e) => e.data.outcome);
  return { pid, before, after, end: end[0]!.data, outcomes };
}

it("FR-1246 (2): a list whose download fails after its library was closed and opened again at its place writes nothing into the library opened again", async () => {
  const worker = standIn();
  const { before, after, end } = await firstListAcrossAReopening(worker);
  expect(worker.calls).toHaveLength(1);
  expect(after.project).toEqual(before.project);
  expect(after.library).toEqual(before.library);
  expect(after.files).toEqual(before.files);
  expect(await workFolders()).toEqual([]);
  // As the list ends today (the row it leaves in the library opened again is another question, not judged here).
  expect(end.error).toBeUndefined();
  expect(end.outcome).toMatchObject({ status: "failed", errorCode: "TOOL_NOT_INSTALLED" });
}, 60_000);

it("FR-1246 (2): a list whose download succeeds after its library was closed and opened again at its place stores no source and writes no audit entry there; only its own work folder is removed", async () => {
  const worker = standIn({ succeeds: true });
  const { pid, before, after, end } = await firstListAcrossAReopening(worker);
  // The stand-in did hand a whole post back (into the run's work folder, which lies in the library opened again).
  expect(worker.calls).toHaveLength(1);
  expect(worker.wrote).toHaveLength(2);
  // No source, no audit entry, no file: the session that accepted the list has ended, and its repository begins no change.
  // (The list of sources alone proves nothing here: with the refusals taken out it stayed empty while an entry came into
  // the log. The logs, the files and the verifying below carry the case.)
  expect(svc.state.requireSession().repo.listSourceIds(pid)).toEqual([]);
  expect(after.project).toEqual(before.project);
  expect(after.library).toEqual(before.library);
  expect(after.files).toEqual(before.files);
  expect((await call("GET", `/projects/${pid}/audit/verify`)).json()).toMatchObject({ ok: true });
  expect((await call("GET", "/libraries/audit/verify")).json()).toMatchObject({ ok: true });
  // The one file step of the old run in the library opened again: its own work folder goes, with the helper's files in it.
  expect(await workFolders()).toEqual([]);
  for (const f of worker.wrote) await expect(stat(f)).rejects.toMatchObject({ code: "ENOENT" });
  // As the list ends today (the row it leaves in the library opened again is another question, not judged here).
  expect(end.error).toBeUndefined();
  expect(end.outcome).toMatchObject({ status: "failed", errorCode: "CAPTURE_FAILED" });
}, 60_000);

it("FR-1246 (2): a list of two links, the first one's download out while its library is closed and opened again at its place: the second link begins only after the reopening and it, too, writes nothing there", async () => {
  const worker = standIn({ succeeds: true });
  const { pid, before, after, end, outcomes } = await firstListAcrossAReopening(worker, [YT, YT2]);
  // The second link's capture decision is asked of the repository of the session that has ended, and is refused there:
  // the helper is never handed its address, and no decision of it is written.
  expect(worker.calls.map((j) => j.input)).toEqual([YT]);
  expect(worker.wrote).toHaveLength(2);
  expect(after.project).toEqual(before.project);
  expect(after.library).toEqual(before.library);
  expect(after.files).toEqual(before.files);
  expect((await call("GET", `/projects/${pid}/audit/verify`)).json()).toMatchObject({ ok: true });
  expect((await call("GET", "/libraries/audit/verify")).json()).toMatchObject({ ok: true });
  expect(await workFolders()).toEqual([]);
  for (const f of worker.wrote) await expect(stat(f)).rejects.toMatchObject({ code: "ENOENT" });
  // As the list ends today, link by link (the row it leaves in the library opened again is another question, not judged here).
  expect(end.error).toBeUndefined();
  expect(outcomes).toMatchObject([
    { url: YT, status: "failed", errorCode: "CAPTURE_FAILED" },
    { url: YT2, status: "failed", errorCode: "CAPTURE_FAILED" },
  ]);
}, 60_000);

it("FR-1246 (2): of two lists across a closing and reopening of their library, the entries that come into the project's log after the reopening are those of one list, the second, which ran there", async () => {
  const worker = standIn();
  await start(worker, { closeGraceMs: 50 });
  const made = await call("POST", "/projects", { name: "Study", governanceYaml: rules, encryption: { enabled: false } });
  expect(made.statusCode, made.body).toBe(200);
  const pid: string = made.json().project.id;
  await svc.state.idle();
  const ext = await extensionToken();
  expect((await fromExtension(ext, pid, [YT])).statusCode).toBe(200);
  const second = await fromExtension(ext, pid, [YT2]);
  expect(second.statusCode, second.body).toBe(200);
  const waiting: string = second.json().queueId;
  await until(() => worker.calls.length === 1);
  const events: Array<{ type: string; data: any }> = [];
  const off = svc.state.events.subscribe((e: { type: string; data: unknown }) => events.push(e));
  onTestFinished(off);
  expect((await call("POST", "/libraries/close")).statusCode).toBe(200);
  const opened = await call("POST", "/libraries/open", { path });
  expect(opened.json(), opened.body).toMatchObject({ mode: "read-write" });
  await until(() => svc.state.workKinds().every((k) => k === "capture"));
  await new Promise((r) => setTimeout(r, 100));
  const before = await seen(pid);
  worker.release();
  await until(() => events.some((e) => e.type === "capture.progress" && e.data.queueId === waiting && e.data.finished));
  await svc.state.idle();
  const after = await seen(pid);
  // Nothing that was there is changed; what is new stands after it.
  expect(after.project.slice(0, before.project.length)).toEqual(before.project);
  const added = after.project.slice(before.project.length);
  const last = before.project.at(-1)!.seq;
  expect(added.map((e) => e.seq)).toEqual(added.map((_, i) => last + 1 + i));
  // Before: the first list's one entry, written in the session that accepted it. New: what one list writes, once. The
  // entries name no address, so they cannot be told apart by what they hold: the first list, alone, adds nothing after
  // the reopening (the two cases above), so this one is the second list's, which ran there.
  expect(before.project.filter((e) => e.action === "capture")).toMatchObject(ONE_LIST);
  expect(added).toMatchObject(ONE_LIST);
  expect(added).toHaveLength(ONE_LIST.length);
  expect(after.library).toEqual(before.library);
  expect(after.files).not.toEqual(before.files);
  expect((await call("GET", `/projects/${pid}/audit/verify`)).json()).toMatchObject({ ok: true });
}, 60_000);

it("the extension's second list, waiting for its first, when the library is moved meanwhile: it is captured in the moved library, as before", async () => {
  const worker = standIn();
  await start(worker);
  const made = await call("POST", "/projects", { name: "Study", governanceYaml: rules, encryption: { enabled: false } });
  const pid: string = made.json().project.id;
  const ext = await extensionToken();
  expect((await fromExtension(ext, pid, [YT])).statusCode).toBe(200);
  const second = await fromExtension(ext, pid, [YT2]);
  expect(second.statusCode, second.body).toBe(200);
  const waiting: string = second.json().queueId;
  await until(() => worker.calls.length === 1);
  // The move stops running work before it copies; the held download is let go only then.
  const drain = svc.state.drainWork.bind(svc.state);
  let let_go = false;
  const spy = vi.spyOn(svc.state, "drainWork").mockImplementation((ms, which) => {
    const drained = drain(ms, which);
    if (!let_go) {
      let_go = true;
      worker.release();
    }
    return drained;
  });
  onTestFinished(() => spy.mockRestore());
  const moved = await call("POST", "/libraries/move", { dest: join(tmp, "Moved") });
  expect(moved.body).toContain('"done":true');
  await svc.state.idle();
  expect(svc.state.requireSession().lib.root).toBe(join(tmp, "Moved"));
  expect(worker.calls.map((j) => JSON.stringify(j)).filter((j) => j.includes("aoTest00002"))).toHaveLength(1);
  const d = (await call("GET", `/projects/${pid}/captures/${waiting}`)).json();
  expect(d).toMatchObject({ finished: true, done: 1 });
  expect(d.items).toMatchObject([{ status: "failed", errorCode: "TOOL_NOT_INSTALLED" }]);
}, 60_000);
