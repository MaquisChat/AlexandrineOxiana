import { getEventListeners } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newId } from "@ao/core";
import { deviceDeps } from "@ao/library";
import type { PageCaptureResult } from "@ao/shared";
import { OPEN_GOV, PASS } from "../../../packages/library/src/export/test-kit.js";
import { ApiError } from "./errors.js";
import { createService, type LibraryService } from "./server.js";
import type { Session } from "./state.js";

const token = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
const prepare = async () => "prepared";
const saved: PageCaptureResult = { sourceId: newId(), status: 200, parts: ["pdf"], notes: [] };
let tmp: string, svc: LibraryService, s: Session, p: string;
let slot: LibraryService["state"]["pageCaptures"];
let events: Record<string, unknown>[];

function pending<T>() {
  let finish!: (value: T) => void;
  const promise = new Promise<T>((resolve) => { finish = resolve; });
  return { promise, finish };
}

function post(url: string, payload: Record<string, unknown>) {
  return svc.app.inject({ method: "POST", url, headers: { authorization: "Bearer " + token }, payload });
}

async function project(enabled = false) {
  const { project } = await s.repo.createProject({
    name: enabled ? "Sealed" : "Plain",
    governanceYaml: OPEN_GOV + "residency: { allowed: [device, removable, network] }\n",
    encryption: enabled ? { enabled, passphrase: PASS } : { enabled },
  });
  return project.id;
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-page-status-"));
  svc = await createService({ token, deps: { ...deviceDeps(join(tmp, "config")), settleMs: 0 }, worker: null, logLevel: "silent" });
  expect((await post("/libraries", { path: join(tmp, "Lib"), name: "Lib" })).statusCode).toBe(200);
  s = svc.state.requireSession();
  p = await project();
  slot = svc.state.pageCaptures;
  events = [];
  svc.state.events.subscribe(({ type, data }) => { if (type === "capture.progress") events.push(data); });
});

afterEach(async () => {
  await svc.close();
  await rm(tmp, { recursive: true, force: true });
});

it("reserves the service slot during preflight, surfaces its rejection and emits nothing until accepted", async () => {
  const other = await project(true);
  const failed = new ApiError(403, "POLICY_DENIED", "Denied");
  const gate = pending<void>();
  const run = vi.fn(async () => saved);
  const start = slot.beginPage(s, p, async () => { await gate.promise; throw failed; }, run);
  expect(() => slot.start(s, other, run)).toThrow(expect.objectContaining({ code: "PAGE_CAPTURE_RUNNING" }));
  expect(slot.status(s, p)).toEqual({});
  const competing = vi.fn(prepare);
  await expect(slot.beginPage(s, other, competing, run)).rejects.toMatchObject({ status: 409, code: "PAGE_CAPTURE_RUNNING" });
  expect(competing).not.toHaveBeenCalled();
  gate.finish();
  await expect(start).rejects.toBe(failed);
  expect(slot.running()).toBeUndefined();
  expect(events).toEqual([]);
  expect(run).not.toHaveBeenCalled();
  const id = slot.start(s, p, () => pending<void>().promise);
  await expect(slot.beginPage(s, p, prepare, run)).rejects.toMatchObject({ code: "PAGE_CAPTURE_RUNNING" });
  slot.stopPage(s, p, id);
  expect(slot.running()?.captureId).toBe(id);
});

it("reports opening and saving once and exposes only the saved parts in independent status and event copies", async () => {
  const other = await project(true);
  const result = pending<PageCaptureResult>();
  let saving!: () => void;
  const run = vi.fn((prepared: string, signal: AbortSignal, store: () => void) => {
    saving = store;
    return result.promise;
  });
  const { captureId } = await slot.beginPage(s, p, prepare, run);
  expect(run).toHaveBeenCalledWith("prepared", expect.any(AbortSignal), expect.any(Function));
  const base = { kind: "page", projectId: p, captureId };
  expect(slot.status(s, p)).toEqual({ running: { captureId, phase: "opening" } });
  expect(slot.status(s, other)).toEqual({});
  saving();
  saving();
  expect(slot.status(s, p)).toEqual({ running: { captureId, phase: "saving" } });
  const value = { ...structuredClone(saved), url: "https://private.invalid/", legalBasis: "private", captureId: "fake" };
  result.finish(value);
  await turn();
  saving();
  expect(events).toEqual([
    { ...base, phase: "opening", finished: false },
    { ...base, phase: "saving", finished: false },
    { ...base, phase: "saving", finished: true, ...saved },
  ]);
  const last = slot.status(s, p).last!;
  if ("parts" in last) last.parts.length = 0;
  if ("parts" in value) value.parts.length = 0;
  (events[2]!.parts as string[]).length = 0;
  expect(slot.status(s, p)).toEqual({ last: { ...saved, captureId } });
  expect(slot.status(s, other)).toEqual({});
  expect(slot.running()).toBeUndefined();
});

it.each(["committed", "stopped"] as const)("Stop targets only this session, project and id and awaits the %s result", async (outcome) => {
  const other = await project(true), result = pending<PageCaptureResult>();
  const abort = vi.fn();
  let saving!: () => void;
  const { captureId } = await slot.beginPage(s, p, prepare, (_, signal, store) => {
    saving = store;
    signal.addEventListener("abort", () => abort(signal.reason));
    return result.promise;
  });
  slot.stopPage({ ...s }, p, captureId);
  slot.stopPage(s, other, captureId);
  slot.stopPage(s, p, captureId + "x");
  expect(abort).not.toHaveBeenCalled();
  if (outcome === "committed") saving();
  const phase = outcome === "committed" ? "saving" : "opening";
  slot.stopPage(s, p, captureId);
  slot.stopPage(s, p, captureId);
  saving();
  await turn();
  expect(abort.mock.calls).toEqual([["stopped"]]);
  expect(slot.status(s, p)).toEqual({ running: { captureId, phase } });
  expect(events.filter((e) => e.finished)).toEqual([]);
  await expect(slot.beginPage(s, p, prepare, async () => saved)).rejects.toMatchObject({ code: "PAGE_CAPTURE_RUNNING" });
  const answer: PageCaptureResult = outcome === "committed" ? saved : { end: "stopped" };
  result.finish(answer);
  await turn();
  slot.stopPage(s, p, captureId);
  expect(slot.status(s, p)).toEqual({ last: { captureId, ...answer } });
  expect(events.filter((e) => e.finished)).toEqual([{ kind: "page", projectId: p, captureId, phase, finished: true, ...answer }]);
});

it.each(["throw", "reject", "invalid"])("a run failure (%s) returns only a safe terminal result and frees the slot", async (kind) => {
  const warn = vi.spyOn(svc.state.opts.log, "warn");
  const privateText = "https://private.invalid/";
  const { captureId } = await slot.beginPage(s, p, prepare, () => {
    if (kind === "invalid") return Promise.resolve({ ...saved, parts: [], message: privateText });
    const error = new ApiError(409, "CONFLICT", privateText);
    if (kind === "throw") throw error;
    return Promise.reject(error);
  });
  await turn();
  expect(slot.running()).toBeUndefined();
  expect(slot.status(s, p)).toEqual({ last: { captureId, end: "failed" } });
  expect(events[1]).toEqual({ kind: "page", projectId: p, captureId, phase: "opening", finished: true, end: "failed" });
  expect(JSON.stringify(warn.mock.calls)).not.toContain(privateText);
});

it("lock interrupts pending preflight even before its answer and a late answer cannot run after unlock", async () => {
  const id = await project(true), gate = pending<void>(), run = vi.fn(async () => saved);
  const start = slot.beginPage(s, id, () => gate.promise, run);
  const rejected = expect(start).rejects.toMatchObject({ code: "PROJECT_LOCKED" });
  await s.repo.lockProject(id);
  expect(slot.running()).toBeUndefined();
  await rejected;
  await s.repo.unlockProject(id, PASS);
  gate.finish();
  await turn();
  expect(run).not.toHaveBeenCalled();
  expect(events).toEqual([]);
});

it("lock clears only this project's last result and invalidates even a stopping run across unlock", async () => {
  const id = await project(true), result = pending<PageCaptureResult>();
  s.repo.lockStopOf(id).addEventListener("abort", (e) => e.stopImmediatePropagation());
  const first = await slot.beginPage(s, p, prepare, async () => saved);
  await turn();
  const sealed = await slot.beginPage(s, id, prepare, async () => saved);
  await turn();
  expect(slot.status(s, id)).toEqual({ last: { ...sealed, ...saved } });
  let saving!: () => void;
  const held = await slot.beginPage(s, id, prepare, (_, signal, store) => { saving = store; return result.promise; });
  slot.stopPage(s, id, held.captureId);
  const locking = s.repo.lockProject(id);
  expect(slot.running()).toBeUndefined();
  await locking;
  await s.repo.unlockProject(id, PASS);
  expect(slot.status(s, id)).toEqual({});
  const current = await slot.beginPage(s, id, prepare, () => pending<PageCaptureResult>().promise);
  const count = events.length;
  saving();
  result.finish(saved);
  await turn();
  expect(events).toHaveLength(count);
  expect(slot.status(s, id)).toEqual({ running: { ...current, phase: "opening" } });
  expect(slot.status(s, p)).toEqual({ last: { ...first, ...saved } });
});

it.each(["close", "move", "gone", "quit", "signal"])("%s clears history and releases a hung run without draining it", async (how) => {
  const result = pending<PageCaptureResult>();
  s.closing.signal.addEventListener("abort", (e) => e.stopImmediatePropagation());
  const first = await slot.beginPage(s, p, prepare, async () => saved);
  await turn();
  expect(slot.status(s, p)).toEqual({ last: { ...first, ...saved } });
  let stop!: AbortSignal;
  await slot.beginPage(s, p, prepare, (_, signal) => { stop = signal; return result.promise; });
  if (how === "move") {
    expect((await post("/libraries/move", { dest: join(tmp, "Moved") })).body).toContain('"done":true');
  } else if (how === "gone") {
    for (let i = 0; i < 2; i++) svc.state.onFolderAnswer(s, { kind: "gone", code: "ENOENT" });
  } else if (how === "signal") s.closing.abort();
  else if (how === "quit") await svc.close();
  else {
    await svc.state.closeLibrary();
    expect((await post("/libraries/open", { path: join(tmp, "Lib") })).statusCode).toBe(200);
  }
  expect(stop.reason).toBe("closed");
  expect(slot.running()).toBeUndefined();
  expect(slot.status(s, p)).toEqual({});
  result.finish(saved);
  await turn();
  expect(events).toHaveLength(3);
  if (how === "move" || how === "close") {
    const next = svc.state.requireSession();
    expect(slot.status(next, p)).toEqual({});
    await expect(slot.beginPage(s, p, prepare, async () => saved)).rejects.toMatchObject({ code: "LIBRARY_CLOSED" });
    await slot.beginPage(next, p, prepare, async () => saved);
    await turn();
    expect(slot.status(s, p)).toEqual({});
  }
});

it("replaces earlier outcomes without accumulating abort listeners and disposes history on move acceptance", async () => {
  const lock = s.repo.lockStopOf(p), close = s.closing.signal;
  const counts = () => [lock, close].map((signal) => getEventListeners(signal, "abort").length);
  const initial = counts();
  for (let n = 0; n < 12; n++) {
    const start = await slot.beginPage(s, p, prepare, async () => ({ end: "no-answer" }));
    await turn();
    expect(slot.status(s, p)).toEqual({ last: { ...start, end: "no-answer" } });
  }
  expect(counts()).toEqual(initial.map((n) => n + 1));
  slot.endAll("close");
  expect(counts()).toEqual(initial);
  expect(slot.status(s, p)).toEqual({});
});

it("a move drains the post-fetch save before disposing page text, without waiting on a browser", async () => {
  const state = svc.state;
  const result = pending<PageCaptureResult>();
  let saving!: () => void;
  await slot.beginPage(s, p, prepare, (_, signal, store) => {
    saving = store;
    return result.promise;
  });
  expect(state.workKinds()).not.toContain("page-save");
  saving();
  saving();
  const drain = state.drainWork.bind(state);
  const atDrain = vi.fn();
  vi.spyOn(state, "drainWork").mockImplementation((...args) => {
    atDrain(state.workKinds().filter((kind) => kind === "page-save").length);
    const ended = drain(...args);
    result.finish(saved);
    return ended;
  });
  expect((await post("/libraries/move", { dest: join(tmp, "Moved") })).body).toContain('"done":true');
  expect(atDrain.mock.calls[0]).toEqual([1]);
  expect(state.workKinds()).not.toContain("page-save");
  expect(events.filter((e) => e.finished)).toEqual([]);
});

it("a heartbeat demotion to read-only cannot strand a running page beyond the reach of Stop", async () => {
  const result = pending<PageCaptureResult>();
  let stop!: AbortSignal;
  const start = await slot.beginPage(s, p, prepare, (_, signal) => { stop = signal; return result.promise; });
  const mode = vi.spyOn(s.lib, "mode", "get").mockReturnValue("read-only");
  try {
    expect.soft(slot.status(s, p)).toEqual({ running: { ...start, phase: "opening" } });
    slot.stopPage(s, p, start.captureId);
    expect.soft(stop.reason).toBe("stopped");
    result.finish({ end: "stopped" });
    await turn();
    expect(slot.status(s, p)).toEqual({ last: { ...start, end: "stopped" } });
  } finally {
    mode.mockRestore();
  }
});
