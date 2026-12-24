/** FR-975: overlapping requests for one library folder, with the real settle time and a slow file check. */
import { existsSync } from "node:fs";
import { mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLibrary, deviceDeps, openLibrary, type Deps, type FolderAnswer } from "@ao/library";
import { buildPdf } from "../../../tests/fixtures/generate.mjs";
import { createService, type LibraryService, type ServiceOptions } from "./server.js";

/**
 * Every file check of a reconnect takes `ms`; the next one also waits for `hold`, once (`reached` says it has begun).
 * `create`: the next library made waits for it, once, between its folder made and its opening.
 */
const slow = vi.hoisted(() => ({ ms: 0, hold: undefined as Promise<void> | undefined, create: undefined as Promise<void> | undefined, reached: () => {} }));
vi.mock("@ao/library", async (orig) => {
  const actual = await orig<typeof import("@ao/library")>();
  const slowStat = async (f: string) => {
    const { hold } = slow;
    slow.hold = undefined;
    if (hold) slow.reached();
    await hold;
    await new Promise((r) => setTimeout(r, slow.ms));
    return stat(f);
  };
  const reconnect: typeof actual.reconnect = (p, id, d, o) => actual.reconnect(p, id, d, { ...o, sample: "full", integrity: { stat: slowStat } });
  const createLibrary: typeof actual.createLibrary = async (p, name, d, o) => {
    const { create } = slow;
    slow.create = undefined;
    if (!create) return actual.createLibrary(p, name, d, o);
    await (await actual.createLibrary(p, name, { ...d, settleMs: 0 })).close();
    slow.reached();
    await create;
    return actual.openLibrary(p, d, o);
  };
  return { ...actual, reconnect, createLibrary };
});

const TOKEN = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const GOV = "identifiability:\n  containsIdentifiable: false\nencryption:\n  atRest: optional\n";
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let tmp: string;
let path: string;
let id: string;
let deps: Deps;
let svc: LibraryService;
let letGo: () => void;

const start = async (over: Partial<ServiceOptions> = {}) => (svc = await createService({ token: TOKEN, deps, worker: null, logLevel: "silent", ...over }));
/** `start`'s seam: every opening waits its turn; `wait[n]` lets the one asked for n-th go. */
const inTurn = (wait: Array<() => void>): Partial<ServiceOptions> => ({ openLibrary: async (...a) => (await new Promise<void>((r) => wait.push(r)), openLibrary(...a)) });
async function post(url: string, body: unknown) {
  const res = await svc.app.inject({ method: "POST", url, headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, payload: JSON.stringify(body) });
  return { status: res.statusCode, body: res.body };
}
const soon = (seen: () => void) => vi.waitFor(seen, 20_000);
const lockThere = () => existsSync(join(path, ".lock"));

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-overlap-"));
  path = join(tmp, "Lib");
  slow.ms = 0;
  slow.hold = undefined;
  slow.create = undefined;
  letGo = () => {};
  deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
  await start();
  expect((await post("/libraries", { path, name: "Lib" })).status).toBe(200);
  id = svc.state.session!.lib.id;
  for (const name of ["P", "Q", "R", "S"]) expect((await post("/projects", { name, governanceYaml: GOV, encryption: { enabled: false } })).status).toBe(200);
  await writeFile(join(tmp, "a.pdf"), await buildPdf({ title: "A", author: "B", lines: ["A."] }));
  for (const p of svc.state.session!.repo.listProjects()) expect((await post(`/projects/${p.id}/attach`, { paths: [join(tmp, "a.pdf")] })).status).toBe(200);
  await svc.close(); // the library stays remembered as the last one open
  delete deps.settleMs;
});
afterEach(async () => {
  letGo();
  await svc.close().catch(() => {});
  await rm(tmp, { recursive: true, force: true });
});

async function logsWhole(projects: number): Promise<void> {
  const { repo } = svc.state.session!;
  expect(repo.listProjects()).toHaveLength(projects);
  for (const p of repo.listProjects()) expect(await repo.verifyAudit(p.id), p.name).toMatchObject({ ok: true });
}

/** The later choice is open and writable, holds the lock, and no audit chain has forked. */
async function survivor(): Promise<void> {
  const s = svc.state.session!;
  expect(s.lib.mode).toBe("read-write");
  expect(lockThere()).toBe(true);
  expect((await post("/projects", { name: "Later", governanceYaml: GOV, encryption: { enabled: false } })).status).toBe(200);
  await logsWhole(5);
  const other = await openLibrary(path, { ...deps, pid: process.ppid });
  expect(other.mode).toBe("read-only");
  await other.close();
}

describe.each([0, 600, 1200])("two requests %i ms apart", (gap) => {
  it.each(["open", "reconnect"])("%s: the later is open and writable, the earlier answered 409", async (what) => {
    slow.ms = 400;
    await start();
    const ask = () => post(`/libraries/${what}`, { path, libraryId: id });
    const first = ask();
    await sleep(gap);
    const [a, b] = await Promise.all([first, ask()]);
    expect(a.status, a.body).toBe(409);
    expect(a.body).toContain("OPEN_SUPERSEDED");
    expect(b.status, b.body).toBe(200);
    await survivor();
  }, 40_000);
});

it("the second request through a symbolic link", async () => {
  const link = join(tmp, "Link");
  await symlink(path, link, "junction");
  await start();
  const first = post("/libraries/reconnect", { path, libraryId: id });
  await sleep(300);
  expect((await post("/libraries/reconnect", { path: link, libraryId: id })).status).toBe(200);
  expect((await first).status).toBe(409);
  await survivor();
}, 40_000);

it.each(["reopen first", "open first"])("the slow reopen at start and one Open of the same library, both let go at once (%s)", async (order) => {
  const wait: Array<() => void> = [];
  await start(inTurn(wait));
  const reopening = svc.state.reopenLast();
  await vi.waitFor(() => expect(wait).toHaveLength(1));
  const opened = post("/libraries/open", { path });
  await vi.waitFor(() => expect(wait).toHaveLength(2));
  for (const go of order === "reopen first" ? wait : wait.reverse()) go();
  expect((await opened).status).toBe(200);
  await reopening;
  await survivor();
}, 40_000);

it("the reopen at start stuck for ever: Open is answered and writable; let go, it changes nothing", async () => {
  let n = 0;
  const gate = new Promise<void>((r) => (letGo = r));
  await start({ openLibrary: async (...a) => (n++ === 0 && (await gate), openLibrary(...a)) });
  const reopening = svc.state.reopenLast();
  await vi.waitFor(() => expect(n).toBe(1));
  expect((await post("/libraries/open", { path })).status).toBe(200);
  await survivor();
  letGo();
  await reopening;
  expect(svc.state.session!.lib.mode).toBe("read-write");
  expect(lockThere()).toBe(true);
}, 40_000);

// A request already superseded that is let go only while the later one waits for the lock.
it("of two Opens of one library, the earlier, let go while the later waits for the lock, takes no write access from it", async () => {
  const wait: Array<() => void> = [];
  await start(inTurn(wait));
  const first = post("/libraries/open", { path });
  await soon(() => expect(wait).toHaveLength(1));
  const second = post("/libraries/open", { path });
  await soon(() => expect(wait).toHaveLength(2));
  wait[1]!();
  await soon(() => expect(lockThere()).toBe(true));
  wait[0]!();
  expect((await first).status).toBe(409);
  expect((await second).status).toBe(200);
  await survivor();
}, 40_000);

it("the same of a new library being made and an Open of it", async () => {
  await start();
  const fresh = join(tmp, "New");
  slow.create = new Promise<void>((r) => (letGo = r));
  const reached = new Promise<void>((r) => (slow.reached = r));
  const first = post("/libraries", { path: fresh, name: "New" });
  await reached;
  const second = post("/libraries/open", { path: fresh });
  await soon(() => expect(existsSync(join(fresh, ".lock"))).toBe(true));
  letGo();
  expect((await first).status).toBe(409);
  expect((await second).status).toBe(200);
  expect(svc.state.session!.lib).toMatchObject({ name: "New", mode: "read-write" });
  expect(existsSync(join(fresh, ".lock"))).toBe(true);
}, 40_000);

it("the same of the opening again of a library whose folder is back, and an Open of it", async () => {
  const wait: Array<() => void> = [];
  let answer!: (a: FolderAnswer) => void;
  await start({ ...inTurn(wait), watchLibraryFolder: (_root, _changed, o) => ((answer = o!.onAnswer!), { stop: () => {}, silent: () => false }) });
  const opened = post("/libraries/open", { path });
  await soon(() => expect(wait).toHaveLength(1));
  wait[0]!();
  expect((await opened).status).toBe(200);
  for (let i = 0; i < 2; i++) answer({ kind: "gone", code: "ENOENT" });
  answer({ kind: "there" });
  await soon(() => expect(wait).toHaveLength(2));
  const back = svc.state.folderBackSettled();
  const second = post("/libraries/open", { path });
  await soon(() => expect(wait).toHaveLength(3));
  expect(lockThere()).toBe(false);
  wait[2]!();
  await soon(() => expect(lockThere()).toBe(true));
  wait[1]!();
  await back;
  expect((await second).status).toBe(200);
  await survivor();
}, 40_000);

it("a reconnect replaced during its file check by an Open of another library records nothing in the first one's logs", async () => {
  await start();
  const other = join(tmp, "Other");
  await (await createLibrary(other, "Other", { ...deps, settleMs: 0 })).close();
  slow.hold = new Promise<void>((r) => (letGo = r));
  const reached = new Promise<void>((r) => (slow.reached = r));
  const first = post("/libraries/reconnect", { path, libraryId: id });
  await reached;
  expect((await post("/libraries/open", { path: other })).status).toBe(200);
  letGo();
  expect((await first).status).toBe(409);
  expect(svc.state.session!.lib).toMatchObject({ name: "Other", mode: "read-write" });
  expect(lockThere()).toBe(false);
  expect((await post("/libraries/open", { path })).status).toBe(200);
  const { repo } = svc.state.session!;
  expect(repo.listProjects()).toHaveLength(4);
  for (const p of repo.listProjects()) expect((await repo.readAudit(p.id)).events.map((e) => e.action), p.name).not.toContain("library.reconnect");
}, 40_000);

/** The library is open here read-only, as when another program has it, and no audit log is damaged. */
async function readOnlyHere(): Promise<void> {
  const { lib } = svc.state.session!;
  expect(lib).toMatchObject({ mode: "read-only", readOnlyReason: "locked-by-other-device", lockedBy: deps.hostname });
  await logsWhole(4);
}

// The two read-only gaps the owner left as they are (R1154): no log is damaged, and opening again works.
it("gap: a request after the earlier one has write access opens read-only; opened again once that one has ended, it is writable", async () => {
  await start();
  slow.hold = new Promise<void>((r) => (letGo = r));
  const reached = new Promise<void>((r) => (slow.reached = r));
  const first = post("/libraries/reconnect", { path, libraryId: id });
  await reached; // its file check: the lock is taken and settled
  const second = await post("/libraries/reconnect", { path, libraryId: id });
  expect(second.status, second.body).toBe(200);
  await readOnlyHere();
  letGo();
  expect((await first).status).toBe(409);
  await readOnlyHere();
  expect(lockThere()).toBe(false);
  expect((await post("/libraries/open", { path })).status).toBe(200);
  await survivor();
}, 40_000);

it.each(["open", "close"])("gap: %s, then open, while the open library is still closing: read-only, with no lock file; opened again, it is writable", async (what) => {
  await start();
  expect((await post("/libraries/open", { path })).status).toBe(200);
  // The close waits for a lookup cache write in progress before it gives the lock back (FR-971).
  const gate = new Promise<void>((r) => (letGo = r));
  const settled = vi.spyOn(svc.state.session!.http, "cacheWritesSettled").mockReturnValue(gate);
  const first = post(`/libraries/${what}`, { path });
  await vi.waitFor(() => expect(settled).toHaveBeenCalled());
  const second = await post("/libraries/open", { path });
  expect(second.status, second.body).toBe(200);
  await readOnlyHere();
  expect(lockThere()).toBe(true); // still the closing one's
  letGo();
  expect((await first).status).toBe(what === "open" ? 409 : 200);
  await readOnlyHere();
  expect(lockThere()).toBe(false);
  expect((await post("/libraries/open", { path })).status).toBe(200);
  await survivor();
}, 40_000);
