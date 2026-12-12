import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deviceDeps } from "@ao/library";
import { SERVICE_ERROR_CODES } from "@ao/shared";
import { ApiError, toApiError } from "./errors.js";
import { createService, type LibraryService } from "./server.js";
import type { Session } from "./state.js";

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
residency: { allowed: [device, removable, network] }
`;
let tmp: string, svc: LibraryService, s: Session;
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

function post(url: string, payload: Record<string, unknown>) {
  return svc.app.inject({ method: "POST", url, headers: { authorization: `Bearer ${token}` }, payload });
}

async function project(enabled = false): Promise<string> {
  const res = await post("/projects", { name: enabled ? "Sealed" : "Plain", governanceYaml, encryption: enabled ? { enabled, passphrase: secret } : { enabled } });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().project.id;
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-page-captures-"));
  svc = await createService({ token, deps: { ...deviceDeps(join(tmp, "config")), settleMs: 0 }, worker: null, logLevel: "silent" });
  expect((await post("/libraries", { path: join(tmp, "Lib"), name: "Lib" })).statusCode).toBe(200);
  s = svc.state.requireSession();
});

afterEach(async () => {
  await svc.close();
  await rm(tmp, { recursive: true, force: true });
});

// A synthetic browser: its abort listener must finish synchronously even if the promise never answers.
function browser() {
  const finish = vi.fn();
  const publish = vi.fn();
  let release!: (answer: string) => void;
  const pending = new Promise<string>((resolve) => { release = resolve; });
  const run = vi.fn((stop: AbortSignal) => {
    stop.addEventListener("abort", () => finish(stop.reason));
    return pending;
  });
  return { run, finish, publish, release };
}

it("reserves the one slot before invoking run, rejects a competing project and publishes once on success", async () => {
  const a = await project(), b = await project(true);
  const slot = svc.state.pageCaptures;
  const first = browser(), second = browser();
  let refused: unknown;
  const id = slot.start(s, a, (stop) => {
    try { slot.start(s, b, second.run); } catch (err) { refused = err; }
    return first.run(stop);
  }, first.publish);
  expect(refused).toMatchObject({ status: 409, code: "PAGE_CAPTURE_RUNNING", message: "Another page is being saved. Wait until it has finished, then try again." });
  expect(SERVICE_ERROR_CODES).toContain("PAGE_CAPTURE_RUNNING");
  expect(second.run).not.toHaveBeenCalled();
  expect(slot.running()).toEqual({ captureId: id, projectId: a });
  first.release("done");
  await turn();
  expect(first.publish.mock.calls).toEqual([["done", id]]);
  expect(slot.running()).toBeUndefined();
});

it("only Stop for the exact id cuts the run and an old answer cannot publish or release the replacement", async () => {
  const p = await project(), slot = svc.state.pageCaptures;
  const old = browser(), next = browser();
  const id = slot.start(s, p, old.run, old.publish);
  slot.stop(id + "x");
  expect(old.finish).not.toHaveBeenCalled();
  slot.stop(id);
  expect(old.finish.mock.calls).toEqual([["stopped"]]);
  const replacement = slot.start(s, p, next.run);
  expect(replacement).not.toBe(id);
  slot.stop(id);
  old.release("late");
  await turn();
  expect(old.publish).not.toHaveBeenCalled();
  expect(next.finish).not.toHaveBeenCalled();
  expect(slot.running()?.captureId).toBe(replacement);
});

it("a direct encrypted lock cuts before lockProject returns and an unlock cannot restore the old answer", async () => {
  const p = await project(true), slot = svc.state.pageCaptures;
  const old = browser(), next = browser();
  slot.start(s, p, old.run, old.publish);
  const locking = s.repo.lockProject(p);
  expect(old.finish.mock.calls).toEqual([["locked"]]);
  expect(() => slot.start(s, p, next.run)).toThrow(expect.objectContaining({ status: 423, code: "PROJECT_LOCKED" }));
  expect(next.run).not.toHaveBeenCalled();
  await locking;
  await s.repo.unlockProject(p, secret);
  const id = slot.start(s, p, next.run);
  old.release("private");
  await turn();
  expect(old.publish).not.toHaveBeenCalled();
  expect(slot.running()?.captureId).toBe(id);
});

it("locking another project or a plain project leaves the plain capture alone", async () => {
  const plain = await project(), sealed = await project(true), page = browser();
  svc.state.pageCaptures.start(s, plain, page.run);
  await s.repo.lockProject(sealed);
  await s.repo.lockProject(plain);
  expect(page.finish).not.toHaveBeenCalled();
});

it("close releases a hung run at once and reopening the same library refuses the old session", async () => {
  const p = await project(), slot = svc.state.pageCaptures, page = browser();
  slot.start(s, p, page.run, page.publish);
  const closing = svc.state.closeLibrary();
  expect(page.finish.mock.calls).toEqual([["closed"]]);
  await closing;
  expect((await post("/libraries/open", { path: join(tmp, "Lib") })).statusCode).toBe(200);
  expect(() => slot.start(s, p, page.run)).toThrow(expect.objectContaining({ code: "LIBRARY_CLOSED" }));
  page.release("late");
  await turn();
  expect(page.publish).not.toHaveBeenCalled();
});

it("folder loss ends a running capture even when its project's key is kept", async () => {
  const p = await project(true), page = browser();
  svc.state.pageCaptures.start(s, p, page.run);
  for (let i = 0; i < 2; i++) svc.state.onFolderAnswer(s, { kind: "gone", code: "ENOENT" });
  expect(s.repo.isUnlocked(p)).toBe(true);
  expect(page.finish.mock.calls).toEqual([["closed"]]);
  expect(() => svc.state.pageCaptures.start(s, p, page.run)).toThrow();
});

it("a refused move leaves the run alone, an accepted move cuts it before draining work", async () => {
  const p = await project(), page = browser();
  svc.state.pageCaptures.start(s, p, page.run);
  const refused = await post("/libraries/move", { dest: tmp });
  expect(refused.body).toContain('"error"');
  expect(page.finish).not.toHaveBeenCalled();
  const drain = svc.state.drainWork.bind(svc.state);
  const atDrain = vi.fn();
  vi.spyOn(svc.state, "drainWork").mockImplementation((...args) => {
    atDrain(page.finish.mock.calls.length);
    return drain(...args);
  });
  const moved = await post("/libraries/move", { dest: join(tmp, "Moved") });
  expect(moved.body).toContain('"done":true');
  expect(atDrain.mock.calls[0]).toEqual([1]);
  expect(page.finish.mock.calls).toEqual([["closed"]]);
});

it("quit cuts a hung run before waiting for the service to close", async () => {
  const p = await project(), page = browser();
  svc.state.pageCaptures.start(s, p, page.run);
  const closing = svc.close();
  expect(page.finish.mock.calls).toEqual([["closed"]]);
  expect(() => svc.state.pageCaptures.start(s, p, page.run)).toThrow();
  await closing;
});

it.each(["throw", "reject"])("a run that fails by %s cleans up before release and hides the address", async (failure) => {
  const p = await project(), slot = svc.state.pageCaptures, publish = vi.fn();
  const warn = vi.spyOn(svc.state.opts.log, "warn");
  const cleanup = vi.fn();
  const run = (stop: AbortSignal, id: string): Promise<never> => {
    stop.addEventListener("abort", () => cleanup(slot.running()?.captureId === id));
    const err = new ApiError(409, "PAGE_CAPTURE_RUNNING", "https://private.invalid/");
    if (failure === "throw") throw err;
    return Promise.reject(err);
  };
  if (failure === "throw") {
    const { status, code, message } = toApiError(new Error());
    expect.soft(() => slot.start(s, p, run, publish)).toThrow(expect.objectContaining({ status, code, message }));
  } else {
    slot.start(s, p, run, publish);
    await turn();
  }
  expect(cleanup.mock.calls).toEqual([[true]]);
  expect(slot.running()).toBeUndefined();
  expect(publish).not.toHaveBeenCalled();
  expect(warn.mock.calls).toEqual(failure === "throw" ? [] : [[{}, "page capture failed"]]);
});

it("a stopped run rejecting late cannot log or release the replacement", async () => {
  const p = await project(), slot = svc.state.pageCaptures, next = browser();
  const warn = vi.spyOn(svc.state.opts.log, "warn");
  let reject!: (err: Error) => void;
  const id = slot.start(s, p, () => new Promise((_, fail) => { reject = fail; }));
  slot.stop(id);
  const replacement = slot.start(s, p, next.run);
  reject(new Error("https://private.invalid/"));
  await turn();
  expect(warn).not.toHaveBeenCalled();
  expect(slot.running()?.captureId).toBe(replacement);
  expect(next.finish).not.toHaveBeenCalled();
});

it.each(["locked", "closed"])("an earlier listener cannot suppress cleanup when %s", async (reason) => {
  const p = await project(true), slot = svc.state.pageCaptures, page = browser();
  const signal = reason === "locked" ? s.repo.lockStopOf(p) : s.closing.signal;
  signal.addEventListener("abort", (event) => event.stopImmediatePropagation(), { once: true });
  slot.start(s, p, page.run);
  const ending = reason === "locked" ? s.repo.lockProject(p) : s.closing.abort();
  expect.soft(page.finish.mock.calls).toEqual([[reason]]);
  expect.soft(slot.running()).toBeUndefined();
  await ending;
});
