/**
 * FR-717 (R503 n): the service says which project rechecks are running (`GET /projects/:id/recheck`), so a screen that
 * comes back to the library while one runs shows it at once (and keeps its button off), not only from the job's next
 * event. A recheck is held part-way by holding one source's recheck.
 */
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { deviceDeps } from "@ao/library";
import { AnchorStore } from "../../../packages/library/src/repo/audit-store.js";
import { buildPdf } from "../../../tests/fixtures/generate.mjs";
import { createService, type LibraryService } from "./server.js";

const TOKEN = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const OPEN_GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
processing:
  metadata_lookup: []
`;

let tmp: string;
let svc: LibraryService;

async function call(method: "GET" | "POST", url: string, body?: unknown) {
  const res = await svc.app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${TOKEN}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
  return { status: res.statusCode, json: res.json() as any, body: res.body };
}

function nextEvent(pred: (e: { type: string; data: any }) => boolean): Promise<{ type: string; data: any }> {
  return new Promise((resolve) => {
    const off = svc.state.events.subscribe((e) => {
      if (pred(e)) {
        off();
        resolve(e);
      }
    });
  });
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-recheck-"));
  svc = await createService({ token: TOKEN, deps: { ...deviceDeps(join(tmp, "config")), settleMs: 0 }, worker: null });
});
afterEach(async () => {
  await svc?.close();
  await rm(tmp, { recursive: true, force: true });
});

async function projectWithTwoSources(n = 2): Promise<string> {
  expect((await call("POST", "/libraries", { path: join(tmp, "Lib"), name: "Lib" })).status).toBe(200);
  const p = await call("POST", "/projects", { name: "Study", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
  expect(p.status, p.body).toBe(200);
  const pid = p.json.project.id as string;
  await mkdir(join(tmp, "in"), { recursive: true });
  const paths: string[] = [];
  for (let i = 1; i <= n; i++) {
    const f = join(tmp, "in", `p${i}.pdf`);
    await writeFile(f, await buildPdf({ title: `Fieldwork Report ${i}`, author: "Ana Souza", lines: [`Report ${i}.`] }));
    paths.push(f);
  }
  expect((await call("POST", `/projects/${pid}/attach`, { paths })).status).toBe(200);
  return pid;
}

/**
 * Holds the n-th source rechecks (1-based) until each is released; every hold is released when the test ends. The
 * rechecks held are those of `target`: the open library's by default, or every library's when it is what they share.
 */
function holdRechecks(which: number[], target: any = svc.state.session!.repo) {
  const real = target.recheckSource as (...a: unknown[]) => Promise<unknown>;
  const gates = new Map<number, { release: () => void; held: Promise<void>; entered: Promise<void>; enter: () => void }>();
  for (const n of which) {
    let release!: () => void;
    let enter!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const entered = new Promise<void>((r) => (enter = r));
    onTestFinished(() => release());
    gates.set(n, { release, held, entered, enter });
  }
  let calls = 0;
  const spy = vi.spyOn(target, "recheckSource").mockImplementation(async function (this: unknown, ...a: unknown[]) {
    const g = gates.get(++calls);
    if (g) {
      g.enter();
      await g.held;
    }
    return real.apply(this, a);
  });
  onTestFinished(() => spy.mockRestore());
  return (n: number) => gates.get(n)!;
}

describe("FR-717: the rechecks that are running", () => {
  it("names a running recheck with its progress, and none once it has finished", async () => {
    const pid = await projectWithTwoSources();
    expect(await call("GET", `/projects/${pid}/recheck`)).toMatchObject({ status: 200, json: { running: null } });

    // The second source's recheck is held: the job has done one of two.
    const repo = svc.state.session!.repo;
    const real = repo.recheckSource.bind(repo);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    onTestFinished(() => release());
    let calls = 0;
    vi.spyOn(repo, "recheckSource").mockImplementation(async (...a: Parameters<typeof real>) => {
      if (++calls === 2) await held;
      return real(...a);
    });
    const first = nextEvent((e) => e.type === "job.progress" && e.data.kind === "recheck" && e.data.done === 1);
    const started = await call("POST", `/projects/${pid}/recheck`);
    expect(started.status).toBe(200);
    await first;

    expect(await call("GET", `/projects/${pid}/recheck`)).toMatchObject({ status: 200, json: { running: { jobId: started.json.jobId, done: 1, total: 2 } } });

    const finished = nextEvent((e) => e.type === "job.progress" && e.data.kind === "recheck" && e.data.finished === true);
    release();
    await finished;
    expect(await call("GET", `/projects/${pid}/recheck`)).toMatchObject({ status: 200, json: { running: null } });
  });

  it("a locked project is answered as every other read of a locked project: 423, and nothing about its recheck (R508 M4)", async () => {
    expect((await call("POST", "/libraries", { path: join(tmp, "Lib"), name: "Lib" })).status).toBe(200);
    const p = await call("POST", "/projects", { name: "Sealed", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "correct horse battery staple" } });
    expect(p.status, p.body).toBe(200);
    const pid = p.json.project.id as string;
    expect((await call("POST", `/projects/${pid}/lock`)).status).toBe(200);
    const r = await call("GET", `/projects/${pid}/recheck`);
    expect([r.status, r.json]).toEqual([423, { error: { code: "PROJECT_LOCKED", message: "This project is locked. Its passphrase is needed." } }]);
  });

  it("an unknown project is 404", async () => {
    await projectWithTwoSources();
    expect((await call("GET", "/projects/01234567-89ab-7def-8123-456789abcdef/recheck")).status).toBe(404);
  });

  it("a recheck stopped for a move gives up its entry, and its continuation takes it up again when it runs (R508 M5 a)", async () => {
    const pid = await projectWithTwoSources();
    const gate = holdRechecks([1, 2]);
    const started = await call("POST", `/projects/${pid}/recheck`);
    expect(started.status).toBe(200);
    await gate(1).entered;
    // The move stops it between sources (as quiesce does), and the copy it continues on is never opened.
    const drained = svc.state.drainWork(30_000);
    gate(1).release();
    expect(await drained).toBe(true);
    expect(await call("GET", `/projects/${pid}/recheck`)).toMatchObject({ status: 200, json: { running: null } });
    // Its continuation runs (here in the same library): it is shown running again, and gone at its end.
    svc.state.restartStoppedWork();
    await gate(2).entered;
    expect(await call("GET", `/projects/${pid}/recheck`)).toMatchObject({ status: 200, json: { running: { jobId: started.json.jobId, done: 1, total: 2 } } });
    const finished = nextEvent((e) => e.type === "job.progress" && e.data.kind === "recheck" && e.data.finished === true);
    gate(2).release();
    await finished;
    expect(await call("GET", `/projects/${pid}/recheck`)).toMatchObject({ status: 200, json: { running: null } });
  });

  it("a recheck that finds the library closed gives up its entry: reopened, nothing is running (R508 M5 b)", async () => {
    const pid = await projectWithTwoSources(3);
    const gate = holdRechecks([2]);
    const first = nextEvent((e) => e.type === "job.progress" && e.data.kind === "recheck" && e.data.done === 1);
    expect((await call("POST", `/projects/${pid}/recheck`)).status).toBe(200);
    await first;
    await gate(2).entered;
    const closing = call("POST", "/libraries/close");
    while (svc.state.session) await new Promise((r) => setTimeout(r, 10)); // the close has begun: no library open
    gate(2).release();
    expect((await closing).status).toBe(200);
    expect((await call("POST", "/libraries/open", { path: join(tmp, "Lib") })).status).toBe(200);
    expect(await call("GET", `/projects/${pid}/recheck`)).toMatchObject({ status: 200, json: { running: null } });
  });
});

const recheckEvent = (e: { type: string; data: any }) => e.type === "job.progress" && e.data?.kind === "recheck";

async function until(cond: () => boolean, ms = 20_000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("waited too long");
    await new Promise((r) => setTimeout(r, 10));
  }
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

describe("FR-1209 (4): a project's recheck belongs to the library it was started in", () => {
  // A close gives running work this long, then goes on: the held source's read outlasts it, as one on a slow disk does.
  beforeEach(async () => {
    await svc.close();
    svc = await createService({ token: TOKEN, deps: { ...deviceDeps(join(tmp, "config")), settleMs: 0 }, worker: null, closeGraceMs: 50 });
  });

  /** A recheck of three sources in the library at `Lib`, the second one's read held; the first is done. */
  async function heldAtTheSecond() {
    const pid = await projectWithTwoSources(3);
    const { repo, lib } = svc.state.requireWritable();
    const folder = repo.getProject(pid).folder;
    const gate = holdRechecks([2]);
    const first = nextEvent((e) => recheckEvent(e) && e.data.done === 1);
    const started = await call("POST", `/projects/${pid}/recheck`);
    expect(started.status).toBe(200);
    await first;
    await gate(2).entered;
    const events: Array<{ type: string; data: any }> = [];
    onTestFinished(svc.state.events.subscribe((e: { type: string; data: any }) => void events.push(e)));
    return { pid, folder, libraryId: lib.id, root: lib.root, jobId: started.json.jobId as string, release: gate(2).release, events };
  }

  /** The open library's reads and rechecks of sources, watched (they still run). */
  function watched() {
    const repo = svc.state.session!.repo;
    return { get: vi.spyOn(repo, "getSource"), recheck: vi.spyOn(repo, "recheckSource") };
  }

  /** What an opening does in the background has ended: only the held recheck is left. */
  const opened = async () => {
    await until(() => svc.state.workKinds().every((k) => k === "recheck"));
    await new Promise((r) => setTimeout(r, 100));
  };

  const settled = async () => {
    await until(() => !svc.state.workKinds().includes("recheck"));
    await new Promise((r) => setTimeout(r, 50));
  };

  it("another library opened while one source is still being read: nothing of the recheck is asked of it, and it hears nothing of it", async () => {
    const m = await heldAtTheSecond();
    expect((await call("POST", "/libraries/close")).status).toBe(200);
    expect(svc.state.workKinds()).toContain("recheck"); // the close went on past the held source
    const other = await call("POST", "/libraries", { path: join(tmp, "Other"), name: "Other" });
    expect(other.status, other.body).toBe(200);
    expect(other.json.libraryId).not.toBe(m.libraryId);
    const p = await call("POST", "/projects", { name: "Elsewhere", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    expect(p.status, p.body).toBe(200);
    const w = watched();
    m.events.length = 0;
    m.release();
    await settled();
    expect(w.get.mock.calls.filter((c) => c[0] === m.pid)).toEqual([]);
    expect(w.recheck.mock.calls.filter((c) => c[0] === m.pid)).toEqual([]);
    expect(m.events.filter(recheckEvent).map((e) => e.data)).toEqual([]);
    // The job that ended this way left nothing behind: the first library, opened again, shows none and takes a new one.
    expect((await call("POST", "/libraries/close")).status).toBe(200);
    expect((await call("POST", "/libraries/open", { path: m.root })).json).toMatchObject({ mode: "read-write" });
    expect(await call("GET", `/projects/${m.pid}/recheck`)).toMatchObject({ status: 200, json: { running: null } });
    const finished = nextEvent((e) => recheckEvent(e) && e.data.finished === true);
    const again = await call("POST", `/projects/${m.pid}/recheck`);
    expect(again.status, again.body).toBe(200);
    expect((await finished).data).toEqual({ kind: "recheck", jobId: again.json.jobId, projectId: m.pid, done: 3, total: 3, changed: 0, failed: 0, finished: true });
    expect(await call("GET", `/projects/${m.pid}/recheck`)).toMatchObject({ status: 200, json: { running: null } });
  }, 60_000);

  it("no library open when the held source's read ends: its one progress event goes out, and no last one, as before", async () => {
    const m = await heldAtTheSecond();
    expect((await call("POST", "/libraries/close")).status).toBe(200);
    expect(svc.state.session).toBeUndefined();
    expect(svc.state.workKinds()).toContain("recheck");
    m.events.length = 0;
    m.release();
    await settled();
    expect(m.events.filter(recheckEvent).map((e) => e.data)).toEqual([{ kind: "recheck", jobId: m.jobId, projectId: m.pid, done: 2, total: 3, finished: false }]);
    expect((await call("POST", "/libraries/open", { path: m.root })).json).toMatchObject({ mode: "read-write" });
    expect(await call("GET", `/projects/${m.pid}/recheck`)).toMatchObject({ status: 200, json: { running: null } });
  }, 60_000);

  it("the first library's folder taken away and another library made at the very same place: the recheck does not go on in it", async () => {
    const m = await heldAtTheSecond();
    expect((await call("POST", "/libraries/close")).status).toBe(200);
    await rename(m.root, join(tmp, "Away"));
    const other = await call("POST", "/libraries", { path: m.root, name: "Other" });
    expect(other.status, other.body).toBe(200);
    expect(other.json.libraryId).not.toBe(m.libraryId);
    expect(svc.state.session!.lib.root).toBe(m.root);
    await opened();
    expect(svc.state.workKinds()).toContain("recheck");
    const w = watched();
    m.events.length = 0;
    m.release();
    await settled();
    expect(w.get.mock.calls).toEqual([]);
    expect(w.recheck.mock.calls).toEqual([]);
    expect(m.events.filter(recheckEvent).map((e) => e.data)).toEqual([]);
  }, 60_000);

  it("the other library holds a project of the same id: it is not shown as rechecking, none of its sources is rechecked, nothing of it changes", async () => {
    const m = await heldAtTheSecond();
    expect((await call("POST", "/libraries/close")).status).toBe(200);
    const otherPath = join(tmp, "Other");
    const other = await call("POST", "/libraries", { path: otherPath, name: "Other" });
    expect(other.status, other.body).toBe(200);
    const otherId = other.json.libraryId as string;
    expect(otherId).not.toBe(m.libraryId);
    expect((await call("POST", "/libraries/close")).status).toBe(200);
    // The project's folder copied into the other library outside the app, with this computer's record of its log's head.
    await cp(join(m.root, m.folder), join(otherPath, m.folder), { recursive: true });
    const anchors = AnchorStore.forConfigDir(join(tmp, "config"));
    const heads = await anchors.readAll();
    heads[`${otherId}/${m.pid}`] = heads[`${m.libraryId}/${m.pid}`]!;
    await writeFile(anchors.path, JSON.stringify({ formatVersion: 1, anchors: heads }));
    expect((await call("POST", "/libraries/open", { path: otherPath })).json).toMatchObject({ mode: "read-write" });
    await opened();
    expect(svc.state.session!.repo.listSourceIds(m.pid)).toHaveLength(3);
    expect(svc.state.workKinds()).toContain("recheck");

    expect(await call("GET", `/projects/${m.pid}/recheck`)).toMatchObject({ status: 200, json: { running: null } });
    const w = watched();
    const before = await contents(otherPath);
    m.events.length = 0;
    m.release();
    await settled();
    expect(w.recheck.mock.calls).toEqual([]);
    expect(w.get.mock.calls).toEqual([]);
    expect(m.events.filter(recheckEvent).map((e) => e.data)).toEqual([]);
    expect(await contents(otherPath)).toEqual(before);
    expect(await call("GET", `/projects/${m.pid}/recheck`)).toMatchObject({ status: 200, json: { running: null } });
  }, 60_000);

  it("a copy of the whole library (the same library id) opened at another place: the recheck does not go on in the copy", async () => {
    const m = await heldAtTheSecond();
    expect((await call("POST", "/libraries/close")).status).toBe(200);
    const copy = join(tmp, "Copy");
    await cp(m.root, copy, { recursive: true, filter: (src) => !src.endsWith(`${sep}.lock`) });
    const o = await call("POST", "/libraries/open", { path: copy });
    expect(o.json, o.body).toMatchObject({ mode: "read-write" });
    await opened();
    expect(svc.state.session!.lib.id).toBe(m.libraryId);
    expect(svc.state.session!.lib.root).not.toBe(m.root);
    expect(svc.state.workKinds()).toContain("recheck");

    expect(await call("GET", `/projects/${m.pid}/recheck`)).toMatchObject({ status: 200, json: { running: null } });
    const w = watched();
    m.events.length = 0;
    m.release();
    await settled();
    expect(w.recheck.mock.calls).toEqual([]);
    expect(m.events.filter(recheckEvent).map((e) => e.data)).toEqual([]);
    expect(await call("GET", `/projects/${m.pid}/recheck`)).toMatchObject({ status: 200, json: { running: null } });
  }, 60_000);

  it("the same library closed and opened again at the same place during one held source: the recheck goes on to its last event, as before", async () => {
    const m = await heldAtTheSecond();
    expect((await call("POST", "/libraries/close")).status).toBe(200);
    expect((await call("POST", "/libraries/open", { path: m.root })).json).toMatchObject({ mode: "read-write" });
    await opened();
    expect(svc.state.workKinds()).toContain("recheck");
    expect(await call("GET", `/projects/${m.pid}/recheck`)).toMatchObject({ status: 200, json: { running: { jobId: m.jobId, done: 1, total: 3 } } });
    // The held source is still read through the closed library's own handle; its files are there, so it does not fail.
    const finished = nextEvent((e) => recheckEvent(e) && e.data.finished === true);
    m.events.length = 0;
    m.release();
    const last = await finished;
    expect(m.events.filter(recheckEvent).map((e) => e.data)).toEqual([
      { kind: "recheck", jobId: m.jobId, projectId: m.pid, done: 2, total: 3, finished: false },
      { kind: "recheck", jobId: m.jobId, projectId: m.pid, done: 3, total: 3, finished: false },
      last.data,
    ]);
    expect(last.data).toEqual({ kind: "recheck", jobId: m.jobId, projectId: m.pid, done: 3, total: 3, changed: 0, failed: 0, finished: true });
    expect(await call("GET", `/projects/${m.pid}/recheck`)).toMatchObject({ status: 200, json: { running: null } });
  }, 60_000);

  // FR-1221 (6), as today: what the code does, recorded here; nobody has judged it (as the plain reopening above). The
  // job's rule is the library's id and place, not the session, so a library open in between changes nothing for it.
  // It guards no line of its own: a fault that stops the job here stops it in the test above too, and shows in both as
  // the 60 s limit of the test (the last event never comes), not as a failed comparison.
  it("the first library opened again while its source is still held, another library open in between: the recheck goes on to its last event, as today", async () => {
    const m = await heldAtTheSecond();
    expect((await call("POST", "/libraries/close")).status).toBe(200);
    const otherPath = join(tmp, "Other");
    const other = await call("POST", "/libraries", { path: otherPath, name: "Other" });
    expect(other.status, other.body).toBe(200);
    expect(other.json.libraryId).not.toBe(m.libraryId);
    await opened();
    expect(svc.state.workKinds()).toContain("recheck"); // still held while the other library was open
    expect((await call("POST", "/libraries/close")).status).toBe(200);
    expect((await call("POST", "/libraries/open", { path: m.root })).json).toMatchObject({ mode: "read-write" });
    await opened();
    expect(svc.state.session!.lib.id).toBe(m.libraryId);
    expect(svc.state.workKinds()).toContain("recheck");
    expect(await call("GET", `/projects/${m.pid}/recheck`)).toMatchObject({ status: 200, json: { running: { jobId: m.jobId, done: 1, total: 3 } } });
    const before = await contents(otherPath);
    const finished = nextEvent((e) => recheckEvent(e) && e.data.finished === true);
    m.events.length = 0;
    m.release();
    const last = await finished;
    expect(m.events.filter(recheckEvent).map((e) => e.data)).toEqual([
      { kind: "recheck", jobId: m.jobId, projectId: m.pid, done: 2, total: 3, finished: false },
      { kind: "recheck", jobId: m.jobId, projectId: m.pid, done: 3, total: 3, finished: false },
      last.data,
    ]);
    expect(last.data).toEqual({ kind: "recheck", jobId: m.jobId, projectId: m.pid, done: 3, total: 3, changed: 0, failed: 0, finished: true });
    expect(await call("GET", `/projects/${m.pid}/recheck`)).toMatchObject({ status: 200, json: { running: null } });
    // Nothing of the recheck reached the library that was open in between.
    expect(await contents(otherPath)).toEqual(before);
  }, 60_000);

  it("a recheck stopped for a move goes on in the moved library, at its new place, to its last event", async () => {
    const pid = await projectWithTwoSources();
    const s = svc.state.requireWritable();
    const oldRoot = s.lib.root;
    const gate = holdRechecks([1, 2], Object.getPrototypeOf(s.repo)); // also the rechecks of the library opened next
    const started = await call("POST", `/projects/${pid}/recheck`);
    expect(started.status).toBe(200);
    await gate(1).entered;
    const drained = svc.state.drainWork(30_000);
    gate(1).release();
    expect(await drained).toBe(true);
    expect(svc.state.stoppedWorkCount()).toBe(1);
    // The library is moved: its folder is at a new place, and the stopped work belongs there.
    expect((await call("POST", "/libraries/close")).status).toBe(200);
    const newRoot = join(dirname(oldRoot), "Moved");
    await rename(oldRoot, newRoot);
    svc.state.resumeWhenOpened(newRoot, [], oldRoot);
    const events: Array<{ type: string; data: any }> = [];
    onTestFinished(svc.state.events.subscribe((e: { type: string; data: any }) => void events.push(e)));
    expect((await call("POST", "/libraries/open", { path: newRoot })).json).toMatchObject({ mode: "read-write" });
    expect(svc.state.session!.lib.root).toBe(newRoot);
    expect(svc.state.stoppedWorkCount()).toBe(0);
    await gate(2).entered;
    expect(await call("GET", `/projects/${pid}/recheck`)).toMatchObject({ status: 200, json: { running: { jobId: started.json.jobId, done: 1, total: 2 } } });
    const finished = nextEvent((e) => recheckEvent(e) && e.data.finished === true);
    gate(2).release();
    expect((await finished).data).toEqual({ kind: "recheck", jobId: started.json.jobId, projectId: pid, done: 2, total: 2, changed: 0, failed: 0, finished: true });
    expect(await call("GET", `/projects/${pid}/recheck`)).toMatchObject({ status: 200, json: { running: null } });
  }, 60_000);

  it("the move itself (POST /libraries/move) with a recheck at its first source: stopped there, it goes on in the moved library to its last event", async () => {
    const pid = await projectWithTwoSources(3);
    const s = svc.state.requireWritable();
    const gate = holdRechecks([1], Object.getPrototypeOf(s.repo)); // also the rechecks of the moved library
    const started = await call("POST", `/projects/${pid}/recheck`);
    expect(started.status).toBe(200);
    await gate(1).entered;
    // The held source ends once the move has asked the work to stop.
    const drain = svc.state.drainWork.bind(svc.state);
    const spy = vi.spyOn(svc.state, "drainWork").mockImplementation((...a: Parameters<typeof drain>) => {
      const drained = drain(...a);
      gate(1).release();
      return drained;
    });
    onTestFinished(() => spy.mockRestore());
    const events: Array<{ type: string; data: any }> = [];
    onTestFinished(svc.state.events.subscribe((e: { type: string; data: any }) => void events.push(e)));
    const dest = join(tmp, "Moved");
    // The move answers with a stream of lines, not one JSON value.
    const moved = await svc.app.inject({ method: "POST", url: "/libraries/move", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, payload: JSON.stringify({ dest }) });
    expect(moved.body).toContain('"done":true');
    expect(svc.state.session!.lib.root).toBe(dest);
    await settled();
    const mine = events.filter(recheckEvent).map((e) => e.data);
    expect(mine.map((d) => d.done)).toEqual([1, 2, 3, 3]);
    expect(mine.at(-1)).toEqual({ kind: "recheck", jobId: started.json.jobId, projectId: pid, done: 3, total: 3, changed: 0, failed: 0, finished: true });
    expect(await call("GET", `/projects/${pid}/recheck`)).toMatchObject({ status: 200, json: { running: null } });
  }, 60_000);
});
