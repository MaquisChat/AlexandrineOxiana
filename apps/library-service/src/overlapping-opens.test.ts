/** FR-975: overlapping requests for one library folder, with the real settle time and a slow file check. */
import { existsSync } from "node:fs";
import { mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deviceDeps, openLibrary, type Deps } from "@ao/library";
import { buildPdf } from "../../../tests/fixtures/generate.mjs";
import { createService, type LibraryService, type ServiceOptions } from "./server.js";

/** Every file check of a reconnect takes `ms`; the next one also waits for `hold`, once (`reached` says it has begun). */
const slow = vi.hoisted(() => ({ ms: 0, hold: undefined as Promise<void> | undefined, reached: () => {} }));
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
  return { ...actual, reconnect };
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
async function post(url: string, body: unknown) {
  const res = await svc.app.inject({ method: "POST", url, headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, payload: JSON.stringify(body) });
  return { status: res.statusCode, body: res.body };
}
const lockThere = () => existsSync(join(path, ".lock"));

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-overlap-"));
  path = join(tmp, "Lib");
  slow.ms = 0;
  slow.hold = undefined;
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
  await start({ openLibrary: async (...a) => (await new Promise<void>((r) => wait.push(r)), openLibrary(...a)) });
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
