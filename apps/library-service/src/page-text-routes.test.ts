import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deviceDeps, ProjectLockedError } from "@ao/library";
import { PAGE_TEXT_TEXT, type PageTextProgressEvent } from "@ao/shared";
import { createService, type LibraryService } from "./server.js";

const engine = vi.hoisted(() => ({
  pagesWithoutText: vi.fn<typeof import("@ao/library").pagesWithoutText>(),
  addPageText: vi.fn<typeof import("@ao/library").addPageText>(),
}));
vi.mock("@ao/library", async (original) => ({ ...await original<typeof import("@ao/library")>(), ...engine }));

const token = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const secret = "correct horse battery staple";
const governanceYaml = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
processing:
  metadata_lookup: []
captureMethods: [browser_capture, manual_upload]
residency: { allowed: [device, removable, network] }
`;

let tmp: string, svc: LibraryService, pid: string, path: string;
let progress: PageTextProgressEvent[];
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
  path = `/projects/${pid}/page-text`;
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-page-text-"));
  svc = await createService({ token, deps: { ...deviceDeps(join(tmp, "config")), settleMs: 0 }, worker: null, logLevel: "silent" });
  expect((await call("POST", "/libraries", { path: join(tmp, "Lib"), name: "Lib" })).statusCode).toBe(200);
  progress = [];
  svc.state.events.subscribe((e) => {
    if (e.type === "job.progress" && e.data.kind === "page-text") progress.push(e.data as unknown as PageTextProgressEvent);
  });
  engine.pagesWithoutText.mockReset().mockResolvedValue(["a", "b"]);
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
    expect((await svc.app.inject({ method, url: path, headers: { origin, authorization: `Bearer ${paired.json().token}` } })).statusCode).toBe(403);
    expect((await call(method, "/projects/01234567-89ab-7def-8123-456789abcdef/page-text")).statusCode).toBe(404);
  }
  const s = svc.state.requireSession();
  const bulk = s.bulk;
  s.bulk = undefined;
  try {
    expect((await call("POST")).json().error.code).toBe("READ_ONLY");
  } finally {
    s.bulk = bulk;
  }
  expect(engine.pagesWithoutText).not.toHaveBeenCalled();
});

it("reserves one job even during enumeration, reports live counts and keeps errors private", async () => {
  await project();
  expect((await call("GET")).json()).toEqual({ missing: 2, running: null });
  const scan = hold(), page = hold();
  engine.pagesWithoutText.mockImplementationOnce(async () => { await scan.waiting; return ["a", "b"]; });
  engine.addPageText.mockRejectedValueOnce(new Error("private article")).mockImplementationOnce(async () => { await page.waiting; return "added"; });
  const starting = call("POST");
  await vi.waitFor(() => expect(engine.pagesWithoutText).toHaveBeenCalledTimes(2));
  const conflict = await call("POST");
  expect(conflict.statusCode).toBe(409);
  expect(conflict.json()).toEqual({ error: { code: "PAGE_TEXT_RUNNING", message: PAGE_TEXT_TEXT.running } });
  scan.release();
  const started = await starting;
  expect(started.statusCode).toBe(200);
  const { jobId } = started.json();
  expect(started.json()).toEqual({ jobId: expect.any(String), total: 2 });
  expect(svc.state.workKinds()).toContain("page-text");
  expect((await call("GET")).json()).toEqual({ missing: 2, running: { jobId, total: 2, done: 1 } });
  expect((await call("POST")).statusCode).toBe(409);
  page.release();
  await vi.waitFor(() => expect(progress).toHaveLength(3));
  const base = { kind: "page-text", projectId: pid, jobId, total: 2 };
  expect(progress).toEqual([
    { ...base, done: 1, finished: false },
    { ...base, done: 2, finished: false },
    { ...base, done: 2, added: 1, failed: 1, finished: true },
  ]);
  expect((await call("GET")).json().running).toBeNull();
});

it("a lock hides counts and ends the job even when unlocked before the page returns", async () => {
  await project(true);
  const page = hold();
  engine.addPageText.mockImplementationOnce(async () => { await page.waiting; return "added"; });
  expect((await call("POST")).statusCode).toBe(200);
  expect((await call("POST", `/projects/${pid}/lock`)).statusCode).toBe(200);
  for (const method of ["GET", "POST"] as const) {
    const response = await call(method);
    expect(response.statusCode).toBe(423);
    expect(response.json()).toEqual({ error: { code: "PROJECT_LOCKED", message: "This project is locked. Its passphrase is needed." } });
  }
  expect(engine.pagesWithoutText).toHaveBeenCalledTimes(1);
  expect((await call("POST", `/projects/${pid}/unlock`, { secret })).statusCode).toBe(200);
  expect((await call("GET")).json().running).toBeNull();
  page.release();
  await vi.waitFor(() => expect(progress).toMatchObject([{ done: 0, total: 0, finished: true, stopped: "locked" }]));
  expect(engine.addPageText).toHaveBeenCalledTimes(1);
  expect((await call("GET")).json().running).toBeNull();
  engine.pagesWithoutText.mockResolvedValue(["b"]);
  expect((await call("POST")).json().total).toBe(1);
  await vi.waitFor(() => expect(progress.at(-1)).toMatchObject({ finished: true, added: 1 }));
});

it("a failed scan releases its reservation and a lock exception stops before the next page", async () => {
  await project();
  engine.pagesWithoutText.mockRejectedValueOnce(new Error("private article"));
  const failed = await call("POST");
  expect(failed.statusCode).toBe(500);
  expect(failed.body).not.toContain("private article");
  engine.addPageText.mockRejectedValueOnce(new ProjectLockedError(pid));
  expect((await call("POST")).statusCode).toBe(200);
  expect(progress).toMatchObject([{ done: 0, total: 0, finished: true, stopped: "locked" }]);
  expect(engine.addPageText).toHaveBeenCalledTimes(1);
});

it("does not carry a job into a reopened library", async () => {
  await project();
  const page = hold();
  engine.addPageText.mockImplementationOnce(async () => { await page.waiting; return "added"; });
  expect((await call("POST")).statusCode).toBe(200);
  const closing = call("POST", "/libraries/close");
  await vi.waitFor(() => expect(svc.state.session).toBeUndefined());
  page.release();
  expect((await closing).statusCode).toBe(200);
  expect(progress).toMatchObject([{ done: 0, total: 0, finished: true, stopped: "closed" }]);
  expect((await call("POST", "/libraries/open", { path: join(tmp, "Lib") })).statusCode).toBe(200);
  expect((await call("GET")).json().running).toBeNull();
  expect(engine.addPageText).toHaveBeenCalledTimes(1);
});

it("continues on the moved handle between pages", async () => {
  await project();
  const old = svc.state.requireSession().repo;
  const page = hold();
  engine.addPageText.mockImplementationOnce(async () => { await page.waiting; return "added"; });
  expect((await call("POST")).statusCode).toBe(200);
  const drain = svc.state.drainWork.bind(svc.state);
  vi.spyOn(svc.state, "drainWork").mockImplementation((...args) => {
    const draining = drain(...args);
    page.release();
    return draining;
  });
  const response = await call("POST", "/libraries/move", { dest: join(tmp, "Moved") });
  expect(response.body).toContain('"done":true');
  expect(response.statusCode, response.body).toBe(200);
  const current = svc.state.requireSession().repo;
  expect(current).not.toBe(old);
  expect(engine.addPageText).toHaveBeenNthCalledWith(2, current, pid, "b", expect.any(AbortSignal));
  expect(progress.at(-1)).toMatchObject({ finished: true, added: 2, failed: 0 });
});

it("coalesces concurrent reads and rejects every old scan after a lock and unlock", async () => {
  await project(true);
  const scan = hold();
  engine.pagesWithoutText.mockImplementation(async () => { await scan.waiting; return ["private-id"]; });
  const calls = [call("GET"), call("GET"), call("POST")];
  await vi.waitFor(() => expect(engine.pagesWithoutText).toHaveBeenCalledTimes(2));
  expect((await call("POST", `/projects/${pid}/lock`)).statusCode).toBe(200);
  expect((await call("POST", `/projects/${pid}/unlock`, { secret })).statusCode).toBe(200);
  scan.release();
  for (const res of await Promise.all(calls)) {
    expect(res.statusCode).toBe(423);
    expect(res.body).not.toContain("private-id");
  }
  expect(engine.addPageText).not.toHaveBeenCalled();
  expect(progress).toEqual([]);
});

it("counts unreadable and empty pages as failures and skips removed pages", async () => {
  await project();
  engine.pagesWithoutText.mockResolvedValue(["a", "b", "c"]);
  engine.addPageText.mockResolvedValueOnce("unreadable").mockResolvedValueOnce("gone").mockResolvedValueOnce("no-text");
  expect((await call("POST")).statusCode).toBe(200);
  expect(progress.at(-1)).toMatchObject({ finished: true, added: 0, failed: 2, done: 3 });
});

it("reads a legacy snapshot once and shows declarations and verification for previously empty fields", async () => {
  const actual = await vi.importActual<typeof import("@ao/library")>("@ao/library");
  engine.pagesWithoutText.mockImplementation(actual.pagesWithoutText);
  engine.addPageText.mockImplementation(actual.addPageText);
  await project(true);
  const { repo } = svc.state.requireSession();
  const html = join(tmp, "legacy.html");
  await writeFile(html, `<html><head><meta name="citation_title" content="Printed title">
    <meta name="citation_author" content="Lima, Ana"><meta name="citation_publication_date" content="2019/03/04">
    <meta property="og:site_name" content="Private site"></head><body><p>unlistedpageword</p></body></html>`);
  const saved = await repo.createSource(pid, {
    projectIds: [pid], type: "webpage", title: { variants: [{ lang: "und", kind: "original", value: "Original" }] },
    creators: [], identifiers: { url: "https://example.invalid/legacy" }, caseAttributes: {},
    availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [],
  }, [{ path: html, role: "original", handling: "copy", kind: "html-snapshot", ext: "html", mime: "text/html" }], {
    provenance: { captureMethod: "browser_capture", capturedAt: new Date().toISOString(), tool: { name: "test", version: "1" },
      fileHashes: {}, legal: { status: "public" }, identifiable: true },
  });
  const id = saved.source.id;
  const title = { variants: [{ lang: "und", kind: "original" as const, value: "Edited title" }] };
  await actual.confirmField(repo, pid, id, "/title", title);
  expect((await call("GET")).json()).toEqual({ missing: 1, running: null });
  const finished = new Promise<void>((resolve) => {
    const off = svc.state.events.subscribe((e) => {
      if (e.type === "job.progress" && e.data.kind === "page-text" && e.data.finished) {
        off();
        resolve();
      }
    });
  });
  expect((await call("POST")).json().total).toBe(1);
  await finished;
  expect(progress.at(-1)).toMatchObject({ added: 1, failed: 0 });
  expect(JSON.stringify(progress)).not.toMatch(/Printed title|Lima|Private site|unlistedpageword/);
  expect((await call("GET")).json()).toEqual({ missing: 0, running: null });
  const record = (await call("GET", `/projects/${pid}/sources/${id}`)).json();
  expect(record.source.title).toEqual(title);
  expect(record.verification["/title"].status).toBe("user-confirmed");
  for (const [field, quote] of Object.entries({ "/title": "Printed title", "/creators": "Lima, Ana", "/issued": "2019/03/04", "/container": "Private site" })) {
    expect(record.fieldEvidence).toContainEqual(expect.objectContaining({ field, quote, source: expect.objectContaining({ provider: "page-declared" }) }));
    expect(record.verification[field]).toBeDefined();
  }
  expect(record.assets).toHaveLength(2);
  expect(record.assets[1].derivation.parents).toEqual([saved.assets[0]!.id]);
});

it("drops the result of a scan if another library opened while it was reading", async () => {
  await project();
  const scan = hold();
  engine.pagesWithoutText.mockImplementationOnce(async () => { await scan.waiting; return ["private-id"]; });
  const old = call("GET");
  await vi.waitFor(() => expect(engine.pagesWithoutText).toHaveBeenCalledOnce());
  expect((await call("POST", "/libraries", { path: join(tmp, "Second"), name: "Second" })).statusCode).toBe(200);
  scan.release();
  const response = await old;
  expect(response.statusCode).toBe(409);
  expect(response.json().error.code).toBe("LIBRARY_CLOSED");
  expect(response.body).not.toMatch(/missing|private-id/);
  expect(progress).toEqual([]);
});

it("a count requested after completion does not join a stale scan", async () => {
  await project();
  const page = hold(), pending = hold(), fresh = hold();
  engine.pagesWithoutText.mockResolvedValueOnce(["a"]).mockImplementationOnce(async () => {
    await pending.waiting;
    return ["a"];
  }).mockImplementation(async () => { await fresh.waiting; return []; });
  engine.addPageText.mockImplementationOnce(async () => { await page.waiting; return "added"; });
  expect((await call("POST")).statusCode).toBe(200);
  const during = call("GET");
  await vi.waitFor(() => expect(engine.pagesWithoutText).toHaveBeenCalledTimes(2));
  page.release();
  await vi.waitFor(() => expect(progress.at(-1)).toMatchObject({ finished: true, added: 1 }));
  const after = call("GET");
  await vi.waitFor(() => expect(engine.pagesWithoutText).toHaveBeenCalledTimes(3));
  pending.release();
  await new Promise<void>((resolve) => setImmediate(resolve));
  fresh.release();
  for (const res of await Promise.all([after, during])) {
    expect(res.json()).toEqual({ missing: 0, running: null });
  }
  expect(engine.pagesWithoutText).toHaveBeenCalledTimes(3);
});

it("a new count after progress sees the remaining pages while the job runs", async () => {
  await project();
  const first = hold(), second = hold(), pending = hold();
  engine.pagesWithoutText.mockResolvedValueOnce(["a", "b"]).mockImplementationOnce(async () => {
    await pending.waiting;
    return ["a", "b"];
  }).mockResolvedValue(["b"]);
  engine.addPageText.mockImplementationOnce(async () => { await first.waiting; return "added"; })
    .mockImplementationOnce(async () => { await second.waiting; return "added"; });
  const { jobId } = (await call("POST")).json();
  const before = call("GET");
  await vi.waitFor(() => expect(engine.pagesWithoutText).toHaveBeenCalledTimes(2));
  first.release();
  await vi.waitFor(() => expect(progress.at(-1)).toMatchObject({ done: 1, finished: false }));
  const after = call("GET");
  await new Promise<void>((resolve) => setImmediate(resolve));
  pending.release();
  await before;
  expect((await after).json()).toEqual({ missing: 1, running: { jobId, total: 2, done: 1 } });
  second.release();
  await vi.waitFor(() => expect(progress.at(-1)).toMatchObject({ finished: true, added: 2 }));
});
