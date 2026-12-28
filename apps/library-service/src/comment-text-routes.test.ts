/**
 * Decision D (b), R1044 (4), R1167 (4): the service's two requests for the videos saved before comments were
 * searchable. GET counts them; POST makes them searchable one after the other. No screen sends either yet.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SourceFile } from "@ao/core";
import { deviceDeps, PolicyDeniedError, ProjectLockedError, search } from "@ao/library";
import { COMMENTS_TEXT, SERVICE_ERROR_CODES, type CommentTextProgressEvent, type PageTextProgressEvent } from "@ao/shared";
import { createService, type LibraryService } from "./server.js";

const engine = vi.hoisted(() => ({
  earlierComments: vi.fn<typeof import("@ao/library").earlierComments>(),
  makeCommentsSearchable: vi.fn<typeof import("@ao/library").makeCommentsSearchable>(),
  pagesWithoutText: vi.fn<typeof import("@ao/library").pagesWithoutText>(),
  addPageText: vi.fn<typeof import("@ao/library").addPageText>(),
}));
vi.mock("@ao/library", async (original) => ({ ...await original<typeof import("@ao/library")>(), ...engine }));

/** A wait is given up after 20 seconds, not one: on a loaded machine real work of the engine takes longer than a second. */
const SLOW = { timeout: 20_000 };
const token = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const secret = "correct horse battery staple";
const governanceYaml = `identifiability:
  containsIdentifiable: true
  deidentifiedExportsOnly: true
  pseudonymizeFileNames: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
processing:
  metadata_lookup: []
captureMethods: [browser_capture, manual_upload, downloader]
residency: { allowed: [device, removable, network] }
`;
const at = "2026-10-02T00:00:00Z";
const ROWS = [{ text: "Oldwordqz", author: "Nevernameqz", author_id: "Neveridqz", id: "Neverkeyqz" }, { text: "Replywordqz" }];
const PRIVATE = /Oldwordqz|Replywordqz|Nevernameqz|Neveridqz|Neverkeyqz|Reeltitleqz|Sources\/|comments\.json/;

let tmp: string, svc: LibraryService, pid: string, path: string, pagePath: string;
let progress: CommentTextProgressEvent[];
let pageProgress: PageTextProgressEvent[];
let everything: string[];
const releases: (() => void)[] = [];

function hold() {
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  releases.push(release);
  return { waiting, release };
}

async function call(method: "GET" | "POST", url = path, payload?: Record<string, unknown>) {
  return svc.app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload });
}

async function project(enabled = false) {
  const res = await call("POST", "/projects", { name: "Study", governanceYaml, encryption: enabled ? { enabled, passphrase: secret } : { enabled } });
  expect(res.statusCode, res.body).toBe(200);
  pid = res.json().project.id;
  path = `/projects/${pid}/comment-text`;
  pagePath = `/projects/${pid}/page-text`;
}

const lists = (pending: string[], beyondHelp: string[] = []) => ({ pending, beyondHelp });

async function real() {
  const actual = await vi.importActual<typeof import("@ao/library")>("@ao/library");
  engine.earlierComments.mockImplementation(actual.earlierComments);
  engine.makeCommentsSearchable.mockImplementation(actual.makeCommentsSearchable);
  engine.pagesWithoutText.mockImplementation(actual.pagesWithoutText);
  return actual;
}

let made = 0;
/** A reel as the video downloader saved it before comments were searchable; `files` comments files of one capture time. */
async function reel(files = 1, rows: unknown = ROWS): Promise<SourceFile> {
  const { repo } = svc.state.requireSession();
  const inputs = [];
  for (let i = 0; i < files; i++) {
    const file = join(tmp, `comments-${made++}.json`);
    await writeFile(file, JSON.stringify(rows));
    inputs.push({ path: file, role: "original" as const, handling: "copy" as const, kind: "platform-comments" as const, metadata: { capturedAt: at } });
  }
  return repo.createSource(pid, {
    projectIds: [pid], type: "video", title: { variants: [{ lang: "en", kind: "original", value: `Reeltitleqz ${made}` }] },
    creators: [], identifiers: { platform: "instagram" }, caseAttributes: {}, availability: { status: "available" },
    collectionIds: [], tagIds: [], participantIds: [],
  }, inputs, { provenance: {
    captureMethod: "downloader", capturedAt: at, tool: { name: "yt-dlp", version: "1" }, fileHashes: {},
    legal: { status: "consented", basis: "test" }, identifiable: true,
  } });
}
const found = (text: string) => search(svc.state.requireSession().index!.db, { text, projectId: pid }).items.map((i) => i.id);
const audit = async () => (await svc.state.requireSession().repo.readAudit(pid, { limit: 1000 })).events;
const finished = () => vi.waitFor(() => expect(progress.at(-1)).toMatchObject({ finished: true }), SLOW);

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-comment-text-"));
  svc = await createService({ token, deps: { ...deviceDeps(join(tmp, "config")), settleMs: 0 }, worker: null, logLevel: "silent" });
  expect((await call("POST", "/libraries", { path: join(tmp, "Lib"), name: "Lib" })).statusCode).toBe(200);
  progress = [];
  pageProgress = [];
  everything = [];
  svc.state.events.subscribe((e) => {
    everything.push(JSON.stringify(e));
    if (e.type === "job.progress" && e.data.kind === "comment-text") progress.push(e.data as unknown as CommentTextProgressEvent);
    if (e.type === "job.progress" && e.data.kind === "page-text") pageProgress.push(e.data as unknown as PageTextProgressEvent);
  });
  engine.earlierComments.mockReset().mockResolvedValue(lists(["a", "b"], ["x"]));
  engine.makeCommentsSearchable.mockReset().mockResolvedValue("searchable");
  engine.pagesWithoutText.mockReset().mockResolvedValue([]);
  engine.addPageText.mockReset().mockResolvedValue("added");
});

afterEach(async () => {
  for (const release of releases.splice(0)) release();
  await svc.close();
  await rm(tmp, { recursive: true, force: true });
});

it("allows only the desktop app, checks the project and requires write access for a press", async () => {
  await project();
  const origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
  const { code } = (await call("POST", "/extension/pair")).json();
  const paired = await svc.app.inject({ method: "POST", url: "/extension/pair/confirm", headers: { origin }, payload: { code } });
  expect(paired.statusCode).toBe(200);
  for (const method of ["GET", "POST"] as const) {
    const asked = await svc.app.inject({ method, url: path, headers: { origin, authorization: `Bearer ${paired.json().token}` } });
    const page = await svc.app.inject({ method, url: pagePath, headers: { origin, authorization: `Bearer ${paired.json().token}` } });
    expect(asked.statusCode).toBe(403);
    expect(asked.json()).toEqual(page.json());
    expect((await svc.app.inject({ method, url: path })).statusCode).toBe(401);
    expect((await call(method, "/projects/01234567-89ab-7def-8123-456789abcdef/comment-text")).statusCode).toBe(404);
  }
  const s = svc.state.requireSession();
  const bulk = s.bulk;
  s.bulk = undefined;
  try {
    const refused = await call("POST");
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.code).toBe("READ_ONLY");
    expect(refused.json()).toEqual((await call("POST", pagePath)).json());
  } finally {
    s.bulk = bulk;
  }
  expect(engine.earlierComments).not.toHaveBeenCalled();
  expect(engine.makeCommentsSearchable).not.toHaveBeenCalled();
});

it("reserves one job even while the list is made, reports both numbers and live counts, and keeps reasons private", async () => {
  await project();
  expect((await call("GET")).json()).toEqual({ missing: 2, beyondHelp: 1, running: null });
  const s = svc.state.requireSession();
  // A count shares the records of its walk; a press reads its own.
  expect(engine.earlierComments).toHaveBeenLastCalledWith(s.repo, s.index, pid, expect.any(Function), s.closing.signal, expect.any(Map));
  const scan = hold(), video = hold();
  engine.earlierComments.mockImplementationOnce(async () => { await scan.waiting; return lists(["a", "b"], ["x"]); });
  engine.makeCommentsSearchable.mockRejectedValueOnce(new Error("private reel Oldwordqz")).mockImplementationOnce(async () => { await video.waiting; return "searchable"; });
  const starting = call("POST");
  await vi.waitFor(() => expect(engine.earlierComments).toHaveBeenCalledTimes(2), SLOW);
  const conflict = await call("POST");
  expect(conflict.statusCode).toBe(409);
  expect(SERVICE_ERROR_CODES).toContain("COMMENT_TEXT_RUNNING");
  expect(conflict.json()).toEqual({ error: { code: "COMMENT_TEXT_RUNNING", message: COMMENTS_TEXT.loading } });
  scan.release();
  const started = await starting;
  expect(started.statusCode).toBe(200);
  const { jobId } = started.json();
  expect(started.json()).toEqual({ jobId: expect.any(String), total: 2 });
  expect(svc.state.workKinds()).toContain("comment-text");
  expect(engine.earlierComments.mock.calls[1]).toEqual([s.repo, s.index, pid, expect.any(Function), s.closing.signal]);
  expect(engine.makeCommentsSearchable).toHaveBeenNthCalledWith(1, s.repo, s.index, pid, "a", s.closing.signal);
  expect((await call("GET")).json()).toEqual({ missing: 2, beyondHelp: 1, running: { jobId, total: 2, done: 1 } });
  expect((await call("POST")).statusCode).toBe(409);
  video.release();
  await vi.waitFor(() => expect(progress).toHaveLength(3), SLOW);
  const base = { kind: "comment-text", projectId: pid, jobId, total: 2 };
  expect(progress).toEqual([
    { ...base, done: 1, finished: false },
    { ...base, done: 2, finished: false },
    { ...base, done: 2, made: 1, failed: 1, finished: true },
  ]);
  expect(engine.makeCommentsSearchable).toHaveBeenNthCalledWith(2, s.repo, s.index, pid, "b", s.closing.signal);
  expect(everything.join("\n")).not.toMatch(PRIVATE);
  expect((await call("GET")).json().running).toBeNull();
  expect(svc.state.workKinds()).not.toContain("comment-text");

  // After it has ended a press does only what is left.
  engine.earlierComments.mockResolvedValue(lists(["b"], ["x"]));
  expect((await call("POST")).json().total).toBe(1);
  await vi.waitFor(() => expect(progress).toHaveLength(5), SLOW);
  expect(progress.at(-1)).toMatchObject({ finished: true, made: 1, failed: 0, done: 1, total: 1 });
  expect(engine.makeCommentsSearchable).toHaveBeenCalledTimes(3);
});

it("a video that cannot be made searchable is counted as failed, one that is gone in neither count", async () => {
  await project();
  engine.earlierComments.mockResolvedValue(lists(["a", "b", "c"]));
  engine.makeCommentsSearchable.mockResolvedValueOnce("not-searchable").mockResolvedValueOnce("gone").mockResolvedValueOnce("searchable");
  expect((await call("POST")).statusCode).toBe(200);
  await finished();
  expect(progress.at(-1)).toEqual({ kind: "comment-text", projectId: pid, jobId: expect.any(String), total: 3, done: 3, made: 1, failed: 1, finished: true });
});

it("the list says whether the index is settled: not while it waits for a rebuild or an unlocked project is loaded into it", async () => {
  await project();
  const s = svc.state.requireSession();
  const settled = () => (engine.earlierComments.mock.calls.at(-1)![3] as () => boolean)();
  await call("GET");
  expect(settled()).toBe(true);
  const loaded = s.index!.announceLoad();
  await call("GET");
  expect(settled()).toBe(false);
  loaded();
  await call("GET");
  expect(settled()).toBe(true);
  s.indexFollowUp = { timer: setTimeout(() => {}, 0), writes: 0 };
  await call("GET");
  expect(settled()).toBe(false);
  s.indexFollowUp = undefined;
  s.indexStatus = { state: "rebuilding", done: 0, total: 0 };
  await call("GET");
  expect(settled()).toBe(false);
  s.indexStatus = { state: "failed", message: "x", partial: true };
  await call("GET");
  expect(settled()).toBe(false);
  s.indexStatus = undefined;
  expect((await call("POST")).statusCode).toBe(200);
  expect(settled()).toBe(true);
  await finished();
});

it("a lock hides the numbers and ends the job even when unlocked before the video returns", async () => {
  await project(true);
  const video = hold();
  engine.makeCommentsSearchable.mockImplementationOnce(async () => { await video.waiting; return "searchable"; });
  expect((await call("POST")).statusCode).toBe(200);
  expect((await call("POST", `/projects/${pid}/lock`)).statusCode).toBe(200);
  for (const method of ["GET", "POST"] as const) {
    const response = await call(method);
    expect(response.statusCode).toBe(423);
    expect(response.json()).toEqual({ error: { code: "PROJECT_LOCKED", message: "This project is locked. Its passphrase is needed." } });
  }
  expect(engine.earlierComments).toHaveBeenCalledTimes(1);
  expect((await call("POST", `/projects/${pid}/unlock`, { secret })).statusCode).toBe(200);
  expect((await call("GET")).json().running).toBeNull();
  video.release();
  await vi.waitFor(() => expect(progress).toEqual([{ kind: "comment-text", projectId: pid, jobId: expect.any(String), done: 0, total: 0, finished: true, stopped: "locked" }]), SLOW);
  expect(engine.makeCommentsSearchable).toHaveBeenCalledTimes(1);
  expect((await call("GET")).json().running).toBeNull();
  // The new unlock's job is its own.
  engine.earlierComments.mockResolvedValue(lists(["b"]));
  expect((await call("POST")).json().total).toBe(1);
  await vi.waitFor(() => expect(progress.at(-1)).toMatchObject({ finished: true, made: 1 }), SLOW);
});

it("a failed list releases its reservation and a lock exception stops before the next video", async () => {
  await project();
  engine.earlierComments.mockRejectedValueOnce(new Error("private reel Oldwordqz"));
  const failed = await call("POST");
  expect(failed.statusCode).toBe(500);
  expect(failed.body).not.toMatch(PRIVATE);
  engine.makeCommentsSearchable.mockRejectedValueOnce(new ProjectLockedError(pid));
  expect((await call("POST")).statusCode).toBe(200);
  await vi.waitFor(() => expect(progress).toMatchObject([{ done: 0, total: 0, finished: true, stopped: "locked" }]), SLOW);
  expect(engine.makeCommentsSearchable).toHaveBeenCalledTimes(1);
});

it("does not carry a job into a reopened library", async () => {
  await project();
  const video = hold();
  engine.makeCommentsSearchable.mockImplementationOnce(async () => { await video.waiting; return "searchable"; });
  expect((await call("POST")).statusCode).toBe(200);
  const closing = call("POST", "/libraries/close");
  await vi.waitFor(() => expect(svc.state.session).toBeUndefined(), SLOW);
  video.release();
  expect((await closing).statusCode).toBe(200);
  expect(progress).toMatchObject([{ done: 0, total: 0, finished: true, stopped: "closed" }]);
  expect((await call("POST", "/libraries/open", { path: join(tmp, "Lib") })).statusCode).toBe(200);
  expect((await call("GET")).json().running).toBeNull();
  expect(engine.makeCommentsSearchable).toHaveBeenCalledTimes(1);
  expect(svc.state.stoppedWorkCount()).toBe(0);
});

it("continues on the moved handle between videos, and nothing more in the old place", async () => {
  await project();
  const old = svc.state.requireSession();
  const video = hold();
  engine.makeCommentsSearchable.mockImplementationOnce(async () => { await video.waiting; return "searchable"; });
  expect((await call("POST")).statusCode).toBe(200);
  const drain = svc.state.drainWork.bind(svc.state);
  vi.spyOn(svc.state, "drainWork").mockImplementation((...args) => {
    const draining = drain(...args);
    video.release();
    return draining;
  });
  const response = await call("POST", "/libraries/move", { dest: join(tmp, "Moved") });
  expect(response.body).toContain('"done":true');
  expect(response.statusCode, response.body).toBe(200);
  const current = svc.state.requireSession();
  expect(current.repo).not.toBe(old.repo);
  await finished();
  expect(engine.makeCommentsSearchable).toHaveBeenCalledTimes(2);
  expect(engine.makeCommentsSearchable).toHaveBeenNthCalledWith(1, old.repo, old.index, pid, "a", old.closing.signal);
  expect(engine.makeCommentsSearchable).toHaveBeenNthCalledWith(2, current.repo, current.index, pid, "b", current.closing.signal);
  expect(progress.at(-1)).toMatchObject({ finished: true, made: 2, failed: 0, done: 2, total: 2 });
});

it("a job whose video returns when another library is open publishes nothing there", async () => {
  await project();
  const video = hold();
  engine.makeCommentsSearchable.mockImplementationOnce(async () => { await video.waiting; return "searchable"; });
  expect((await call("POST")).statusCode).toBe(200);
  const closing = call("POST", "/libraries/close");
  await vi.waitFor(() => expect(svc.state.session).toBeUndefined(), SLOW);
  const opening = call("POST", "/libraries", { path: join(tmp, "Second"), name: "Second" });
  await vi.waitFor(() => expect(svc.state.session).toBeDefined(), SLOW);
  video.release();
  expect((await closing).statusCode).toBe(200);
  expect((await opening).statusCode).toBe(200);
  await vi.waitFor(() => expect(svc.state.workKinds()).not.toContain("comment-text"), SLOW);
  // Neither an end with the first library's project in the second library's feed, nor any count.
  expect(progress).toEqual([]);
  expect(everything.filter((e) => e.includes(pid))).toEqual([]);
  expect(engine.makeCommentsSearchable).toHaveBeenCalledTimes(1);
});

it("a job stopped for a move is not handed over when the moved library already has a job of the project", async () => {
  await project();
  const video = hold(), list = hold();
  engine.makeCommentsSearchable.mockImplementationOnce(async () => { await video.waiting; return "searchable"; });
  const first = (await call("POST")).json();
  const drain = svc.state.drainWork.bind(svc.state);
  vi.spyOn(svc.state, "drainWork").mockImplementation((...args) => {
    const draining = drain(...args);
    video.release();
    return draining;
  });
  // The stopped work is handed over only when the test says so.
  const restart = svc.state.restartStoppedWork.bind(svc.state);
  vi.spyOn(svc.state, "restartStoppedWork").mockImplementation(() => {});
  const response = await call("POST", "/libraries/move", { dest: join(tmp, "Moved") });
  expect(response.statusCode, response.body).toBe(200);
  expect(svc.state.stoppedWorkCount()).toBe(1);
  // A press in the moved library, still making its list.
  engine.earlierComments.mockImplementationOnce(async () => { await list.waiting; return lists(["c"]); });
  const pressed = call("POST");
  await vi.waitFor(() => expect(engine.earlierComments).toHaveBeenCalledTimes(2), SLOW);
  restart();
  expect(svc.state.stoppedWorkCount()).toBe(0);
  expect((await call("POST")).json().error.code).toBe("COMMENT_TEXT_RUNNING");
  list.release();
  const second = (await pressed).json();
  expect(second).toEqual({ jobId: expect.any(String), total: 1 });
  expect(second.jobId).not.toBe(first.jobId);
  await finished();
  await vi.waitFor(() => expect(svc.state.workKinds()).not.toContain("comment-text"), SLOW);
  // The first job's second video is never taken, and it says nothing more.
  expect(engine.makeCommentsSearchable.mock.calls.map((c) => c[3])).toEqual(["a", "c"]);
  expect(progress).toEqual([
    { kind: "comment-text", projectId: pid, jobId: first.jobId, total: 2, done: 1, finished: false },
    { kind: "comment-text", projectId: pid, jobId: second.jobId, total: 1, done: 1, finished: false },
    { kind: "comment-text", projectId: pid, jobId: second.jobId, total: 1, done: 1, made: 1, failed: 0, finished: true },
  ]);
  expect((await call("GET")).json().running).toBeNull();
});

it("a job stopped for a move is not handed over when the project was locked while it waited", async () => {
  await project(true);
  const old = svc.state.requireSession();
  const video = hold();
  engine.makeCommentsSearchable.mockImplementationOnce(async () => { await video.waiting; return "searchable"; });
  expect((await call("POST")).statusCode).toBe(200);
  const drain = svc.state.drainWork.bind(svc.state);
  vi.spyOn(svc.state, "drainWork").mockImplementation(async (...args) => {
    const draining = drain(...args);
    video.release();
    const ok = await draining;
    // The job has stopped between two videos and waits for the moved library: the lock comes now.
    if (svc.state.stoppedWorkCount() === 1 && !old.repo.lockStopOf(pid).aborted) await old.repo.lockProject(pid);
    return ok;
  });
  const response = await call("POST", "/libraries/move", { dest: join(tmp, "Moved") });
  expect(response.statusCode, response.body).toBe(200);
  expect(svc.state.requireSession().repo).not.toBe(old.repo);
  expect(svc.state.stoppedWorkCount()).toBe(0);
  await vi.waitFor(() => expect(svc.state.workKinds()).not.toContain("comment-text"), SLOW);
  const unlocked = await call("POST", `/projects/${pid}/unlock`, { secret });
  expect([200, 409]).toContain(unlocked.statusCode);
  expect((await call("GET")).json().running).toBeNull();
  expect(engine.makeCommentsSearchable).toHaveBeenCalledTimes(1);
  expect(progress).toEqual([{ kind: "comment-text", projectId: pid, jobId: expect.any(String), total: 2, done: 1, finished: false }]);
});

it("coalesces concurrent reads and rejects every old list after a lock and unlock", async () => {
  await project(true);
  const scan = hold();
  engine.earlierComments.mockImplementation(async () => { await scan.waiting; return lists(["private-id"], ["private-other"]); });
  const calls = [call("GET"), call("GET"), call("POST")];
  await vi.waitFor(() => expect(engine.earlierComments).toHaveBeenCalledTimes(2), SLOW);
  expect((await call("POST", `/projects/${pid}/lock`)).statusCode).toBe(200);
  expect((await call("POST", `/projects/${pid}/unlock`, { secret })).statusCode).toBe(200);
  scan.release();
  for (const res of await Promise.all(calls)) {
    expect(res.statusCode).toBe(423);
    expect(res.body).not.toMatch(/private-|missing|beyondHelp/);
  }
  expect(engine.makeCommentsSearchable).not.toHaveBeenCalled();
  expect(progress).toEqual([]);
});

it("drops the result of a list if another library opened while it was read", async () => {
  await project();
  const scan = hold();
  engine.earlierComments.mockImplementationOnce(async () => { await scan.waiting; return lists(["private-id"]); });
  const old = call("GET");
  await vi.waitFor(() => expect(engine.earlierComments).toHaveBeenCalledOnce(), SLOW);
  expect((await call("POST", "/libraries", { path: join(tmp, "Second"), name: "Second" })).statusCode).toBe(200);
  scan.release();
  const response = await old;
  expect(response.statusCode).toBe(409);
  expect(response.json().error.code).toBe("LIBRARY_CLOSED");
  expect(response.body).not.toMatch(/missing|private-id/);
  expect(progress).toEqual([]);
});

it("a count requested after completion does not join a stale list, and one after progress sees what is left", async () => {
  await project();
  const video = hold(), pending = hold(), fresh = hold();
  engine.earlierComments.mockResolvedValueOnce(lists(["a"])).mockImplementationOnce(async () => {
    await pending.waiting;
    return lists(["a"]);
  }).mockImplementation(async () => { await fresh.waiting; return lists([]); });
  engine.makeCommentsSearchable.mockImplementationOnce(async () => { await video.waiting; return "searchable"; });
  expect((await call("POST")).statusCode).toBe(200);
  const during = call("GET");
  await vi.waitFor(() => expect(engine.earlierComments).toHaveBeenCalledTimes(2), SLOW);
  video.release();
  await vi.waitFor(() => expect(progress.at(-1)).toMatchObject({ finished: true, made: 1 }), SLOW);
  const after = call("GET");
  await vi.waitFor(() => expect(engine.earlierComments).toHaveBeenCalledTimes(3), SLOW);
  pending.release();
  await new Promise<void>((resolve) => setImmediate(resolve));
  fresh.release();
  for (const res of await Promise.all([after, during])) {
    expect(res.json()).toEqual({ missing: 0, beyondHelp: 0, running: null });
  }
  expect(engine.earlierComments).toHaveBeenCalledTimes(3);
});

it("a pages job and a comments job of one project run at the same time and end with their own counts", async () => {
  await project();
  engine.pagesWithoutText.mockResolvedValue(["p1", "p2", "p3"]);
  const page = hold(), video = hold();
  engine.addPageText.mockImplementationOnce(async () => { await page.waiting; return "added"; }).mockResolvedValueOnce("unreadable").mockResolvedValueOnce("added");
  engine.makeCommentsSearchable.mockImplementationOnce(async () => { await video.waiting; return "searchable"; }).mockResolvedValueOnce("not-searchable");
  const pages = (await call("POST", pagePath)).json();
  const comments = (await call("POST")).json();
  expect(pages).toEqual({ jobId: expect.any(String), total: 3 });
  expect(comments).toEqual({ jobId: expect.any(String), total: 2 });
  expect(comments.jobId).not.toBe(pages.jobId);
  expect(svc.state.workKinds().sort()).toEqual(["comment-text", "page-text"]);
  // Each request refuses only its own kind.
  expect((await call("POST")).json().error.code).toBe("COMMENT_TEXT_RUNNING");
  expect((await call("POST", pagePath)).json().error.code).toBe("PAGE_TEXT_RUNNING");
  expect((await call("GET")).json()).toEqual({ missing: 2, beyondHelp: 1, running: { jobId: comments.jobId, total: 2, done: 0 } });
  expect((await call("GET", pagePath)).json()).toEqual({ missing: 3, running: { jobId: pages.jobId, total: 3, done: 0 } });
  video.release();
  await finished();
  expect(pageProgress).toEqual([]);
  expect((await call("GET", pagePath)).json().running).toEqual({ jobId: pages.jobId, total: 3, done: 0 });
  page.release();
  await vi.waitFor(() => expect(pageProgress.at(-1)).toMatchObject({ finished: true }), SLOW);
  expect(progress.at(-1)).toEqual({ kind: "comment-text", projectId: pid, jobId: comments.jobId, total: 2, done: 2, made: 1, failed: 1, finished: true });
  expect(pageProgress.at(-1)).toEqual({ kind: "page-text", projectId: pid, jobId: pages.jobId, total: 3, done: 3, added: 2, failed: 1, finished: true });
});

it("a refusal by the project's rules ends the work at the first video: one denied entry, and the end says refused", async () => {
  await real();
  await project();
  const a = await reel(), b = await reel();
  const s = svc.state.requireSession();
  const project_ = s.repo.listProjects().find((p) => p.id === pid)!;
  await writeFile(join(s.lib.root, project_.folder, "governance.yaml"), governanceYaml.replace("atRest: optional", "atRest: required"));
  const before = (await audit()).length;
  expect((await call("POST")).json().total).toBe(2);
  await finished();
  expect(progress).toEqual([{ kind: "comment-text", projectId: pid, jobId: expect.any(String), total: 2, done: 0, made: 0, failed: 0, finished: true, refused: true }]);
  expect(engine.makeCommentsSearchable).toHaveBeenCalledTimes(1);
  expect(await engine.makeCommentsSearchable.mock.results[0]!.value.catch((e: unknown) => e)).toBeInstanceOf(PolicyDeniedError);
  const added = (await audit()).slice(0, -before || undefined).filter((e) => e.details?.op === "asset.comments-searchable");
  expect(added.map((e) => e.decision?.result)).toEqual(["deny"]);
  expect((await audit()).length).toBe(before + 1);
  for (const sf of [a, b]) expect((await s.repo.getSource(pid, sf.source.id)).assets.at(-1)!.commentsSearchable).toBeUndefined();
  expect(found("Oldwordqz")).toEqual([]);
  expect(everything.join("\n")).not.toMatch(PRIVATE);
  expect((await call("GET")).json()).toEqual({ missing: 2, beyondHelp: 0, running: null });
});

it.each([false, true])("the earlier videos stay out of the search until the press; then each is searchable, with one audit entry (encrypted %s)", async (encrypted) => {
  await real();
  await project(encrypted);
  const s = svc.state.requireSession();
  const one = await reel(), two = await reel();
  await reel(2);
  await reel(1, []);
  const want = [one, two].sort((x, y) => x.source.folder.localeCompare(y.source.folder)).map((sf) => sf.source.id);
  const stamps = async () => {
    const out: string[] = [];
    for (const sf of [one, two]) out.push(await readFile(join(s.lib.root, sf.source.folder, encrypted ? "source.json.enc" : "source.json"), "base64"));
    return out;
  };
  const records = await stamps();
  const before = (await audit()).length;

  expect((await call("GET")).json()).toEqual({ missing: 2, beyondHelp: 1, running: null });
  expect(found("Oldwordqz")).toEqual([]);
  expect((await audit()).length).toBe(before);
  expect(await stamps()).toEqual(records);
  expect(engine.makeCommentsSearchable).not.toHaveBeenCalled();

  const started = (await call("POST")).json();
  expect(started).toEqual({ jobId: expect.any(String), total: 2 });
  await finished();
  const base = { kind: "comment-text", projectId: pid, jobId: started.jobId, total: 2 };
  expect(progress).toEqual([
    { ...base, done: 1, finished: false },
    { ...base, done: 2, finished: false },
    { ...base, done: 2, made: 2, failed: 0, finished: true },
  ]);
  expect(engine.makeCommentsSearchable.mock.calls.map((c) => c[3])).toEqual(want);
  expect(found("Oldwordqz").sort()).toEqual([...want].sort());
  expect(found("Nevernameqz")).toEqual([]);
  const entries = (await audit()).filter((e) => e.details?.op === "asset.comments-searchable");
  expect(entries.map((e) => e.entity?.id).sort()).toEqual([one, two].map((sf) => sf.assets.at(-1)!.id).sort());
  expect((await audit()).length).toBe(before + 2);
  expect((await s.repo.verifyAudit(pid)).ok).toBe(true);
  expect(everything.join("\n")).not.toMatch(PRIVATE);
  expect((await call("GET")).json()).toEqual({ missing: 0, beyondHelp: 1, running: null });

  // A second press has nothing left to do and writes nothing.
  expect((await call("POST")).json().total).toBe(0);
  await vi.waitFor(() => expect(progress).toHaveLength(4), SLOW);
  expect(progress.at(-1)).toMatchObject({ total: 0, done: 0, made: 0, failed: 0, finished: true });
  expect((await audit()).length).toBe(before + 2);
  expect(s.repo.indexErrors).toEqual([]);
});

it("the two counts asked for at the same moment read each record once; the saved pages' number is what it is alone", async () => {
  const actual = await real();
  await project();
  const s = svc.state.requireSession();
  const html = join(tmp, "older.html");
  await writeFile(html, "<html><body><p>Pagewordqz</p></body></html>");
  const page = await s.repo.createSource(pid, {
    projectIds: [pid], type: "webpage", title: { variants: [{ lang: "und", kind: "original", value: "Pagetitleqz" }] },
    creators: [], identifiers: { url: "https://example.invalid/older" }, caseAttributes: {},
    availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [],
  }, [{ path: html, role: "original", handling: "copy", kind: "html-snapshot", ext: "html", mime: "text/html" }], {
    provenance: { captureMethod: "browser_capture", capturedAt: at, tool: { name: "test", version: "1" }, fileHashes: {}, legal: { status: "public" }, identifiable: true },
  });
  await reel();
  await reel(2);
  const alone = await actual.pagesWithoutText(s.repo, pid);
  expect(alone).toEqual([page.source.id]);
  const read = vi.spyOn(s.repo, "getSourceRecordWithAssets");

  const [pages, comments] = await Promise.all([call("GET", pagePath), call("GET")]);
  expect(pages.json()).toEqual({ missing: alone.length, running: null });
  expect(comments.json()).toEqual({ missing: 1, beyondHelp: 1, running: null });
  expect(read).toHaveBeenCalledTimes(3);
  expect(engine.pagesWithoutText).toHaveBeenCalledTimes(1);
  expect(engine.earlierComments).toHaveBeenCalledTimes(1);

  // Asked one after the other, each reads the records as they are then.
  expect((await call("GET")).json()).toEqual(comments.json());
  expect(read).toHaveBeenCalledTimes(6);
  expect((await call("GET", pagePath)).json()).toEqual(pages.json());
  expect(read).toHaveBeenCalledTimes(9);

  // A press never takes records a count has read, and a count after it reads them anew, even while the walk that
  // read them before the press is still under way.
  read.mockClear();
  const walk = hold();
  engine.pagesWithoutText.mockImplementationOnce(async (...args) => {
    const ids = await actual.pagesWithoutText(...args);
    await walk.waiting;
    return ids;
  });
  const slow = call("GET", pagePath);
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(3), SLOW);
  const started = await call("POST");
  expect(started.json().total).toBe(1);
  expect(read).toHaveBeenCalledTimes(6);
  await finished();
  expect(progress.at(-1)).toMatchObject({ made: 1, failed: 0 });
  read.mockClear();
  expect((await call("GET")).json()).toEqual({ missing: 0, beyondHelp: 1, running: null });
  expect(read).toHaveBeenCalledTimes(3);
  walk.release();
  expect((await slow).json()).toEqual(pages.json());
  read.mockClear();
  const [after, pagesAfter] = await Promise.all([call("GET"), call("GET", pagePath)]);
  expect(after.json()).toEqual({ missing: 0, beyondHelp: 1, running: null });
  expect(pagesAfter.json()).toEqual(pages.json());
  expect(read).toHaveBeenCalledTimes(3);
});

it("a lock during the shared walk gives neither number", async () => {
  await real();
  await project(true);
  const s = svc.state.requireSession();
  await reel();
  await reel();
  const read = s.repo.getSourceRecordWithAssets.bind(s.repo);
  let reads = 0, locking: Promise<unknown> | undefined;
  vi.spyOn(s.repo, "getSourceRecordWithAssets").mockImplementation(async (projectId, id) => {
    const sf = await read(projectId, id);
    if (++reads === 1) await (locking = call("POST", `/projects/${pid}/lock`));
    return sf;
  });
  const both = await Promise.all([call("GET", pagePath), call("GET")]);
  await locking;
  for (const res of both) {
    expect(res.statusCode).toBe(423);
    expect(res.body).not.toMatch(/missing|beyondHelp/);
  }
  expect(reads).toBe(1);
});

it("a count asked for while the job runs, or at its end, never takes records a walk read before the job changed them", async () => {
  const actual = await real();
  await project();
  const s = svc.state.requireSession();
  await reel();
  await reel();
  const walk = hold(), second = hold();
  // A saved pages' count whose walk has read every record and stays under way.
  engine.pagesWithoutText.mockImplementationOnce(async (...args) => {
    const ids = await actual.pagesWithoutText(...args);
    await walk.waiting;
    return ids;
  });
  const read = vi.spyOn(s.repo, "getSourceRecordWithAssets");
  const slow = call("GET", pagePath);
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2), SLOW);
  engine.makeCommentsSearchable.mockImplementationOnce(actual.makeCommentsSearchable).mockImplementationOnce(async (...args) => {
    await second.waiting;
    return actual.makeCommentsSearchable(...args);
  });
  const { jobId } = (await call("POST")).json();
  await vi.waitFor(() => expect(progress).toHaveLength(1), SLOW);
  // After the first video: one is left, by the records as they are now.
  expect((await call("GET")).json()).toEqual({ missing: 1, beyondHelp: 0, running: { jobId, total: 2, done: 1 } });
  second.release();
  await finished();
  expect((await call("GET")).json()).toEqual({ missing: 0, beyondHelp: 0, running: null });
  walk.release();
  expect((await slow).json()).toEqual({ missing: 0, running: null });
});

it("a saved pages' count after the pages job never takes records the comments' walk read before it", async () => {
  const actual = await real();
  engine.addPageText.mockImplementation(actual.addPageText);
  await project();
  const s = svc.state.requireSession();
  const html = join(tmp, "older.html");
  await writeFile(html, "<html><body><p>Pagewordqz</p></body></html>");
  await s.repo.createSource(pid, {
    projectIds: [pid], type: "webpage", title: { variants: [{ lang: "und", kind: "original", value: "Pagetitleqz" }] },
    creators: [], identifiers: { url: "https://example.invalid/older" }, caseAttributes: {},
    availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [],
  }, [{ path: html, role: "original", handling: "copy", kind: "html-snapshot", ext: "html", mime: "text/html" }], {
    provenance: { captureMethod: "browser_capture", capturedAt: at, tool: { name: "test", version: "1" }, fileHashes: {}, legal: { status: "public" }, identifiable: true },
  });
  const walk = hold();
  engine.earlierComments.mockImplementationOnce(async (...args) => {
    const found = await actual.earlierComments(...args);
    await walk.waiting;
    return found;
  });
  const read = vi.spyOn(s.repo, "getSourceRecordWithAssets");
  const slow = call("GET");
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1), SLOW);
  expect((await call("POST", pagePath)).json().total).toBe(1);
  await vi.waitFor(() => expect(pageProgress.at(-1)).toMatchObject({ finished: true, added: 1, failed: 0 }), SLOW);
  expect((await call("GET", pagePath)).json()).toEqual({ missing: 0, running: null });
  walk.release();
  expect((await slow).json()).toEqual({ missing: 0, beyondHelp: 0, running: null });
});
