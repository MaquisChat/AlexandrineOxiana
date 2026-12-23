/** FR-969. A paired browser's request may outlive its connection. Hold the
 * cleaner before it processes the page, then let the real capture run. */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { BroadcastChannel } from "node:worker_threads";
import { afterEach, expect, it, vi } from "vitest";
import { deviceDeps, isClosed, pageTextIdle } from "@ao/library";
import { LIBRARY_CLOSED_TEXT } from "@ao/shared";
import * as actions from "../../../packages/library/src/source-actions.js";
import * as resources from "../../../packages/library/src/resources.js";
import * as browser from "../../../packages/library/src/capture/browser-capture.js";
import { auditEvents, makeKit, makeProject, OPEN_GOV, PASS, type Kit } from "../../../packages/library/src/export/test-kit.js";
import { createService, type LibraryService, type ServiceOptions } from "./server.js";

const token = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
const staged: string[] = [];
vi.mock("node:fs/promises", async orig => {
  const real = await orig<typeof import("node:fs/promises")>();
  const writeFile = (...args: Parameters<typeof real.writeFile>) => {
    const path = String(args[0]);
    if (path.endsWith("page.html")) staged.push(path);
    return real.writeFile(...args);
  };
  return { ...real, writeFile };
});

let service: LibraryService, kit: Kit, host: string, channel: BroadcastChannel;
function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

async function post(url: string, payload: Record<string, unknown> = {}) {
  const headers = { host, authorization: "Bearer " + token, origin: "tauri://localhost" };
  return service.app.inject({ method: "POST", url, headers, payload });
}

async function setup(opts: Partial<ServiceOptions> = {}, encrypted = false) {
  kit = await makeKit("ao-browser-session-");
  const project = await makeProject(kit, OPEN_GOV.replace("downloader]", "downloader, browser_capture]") +
    "residency: { allowed: [device, removable, network] }\n", encrypted);
  await kit.lib.close();
  kit.ring.clear();
  service = await createService({
    token, deps: { ...deviceDeps(join(kit.tmp, "config")), settleMs: 0 }, worker: null, logLevel: "silent", ...opts,
  });
  host = "127.0.0.1:" + await service.listen();
  expect((await post("/libraries/open", { path: kit.lib.root })).statusCode).toBe(200);
  const unlock = () => post(`/projects/${project.id}/unlock`, { secret: PASS });
  if (encrypted) expect((await unlock()).statusCode).toBe(200);
  const code = (await post("/extension/pair")).json().code;
  const paired = await service.app.inject({ method: "POST", url: "/extension/pair/confirm", headers: { host, origin }, payload: { code } });
  expect(paired.statusCode).toBe(200);
  const headers = { authorization: "Bearer " + paired.json().token, origin, "content-type": "application/json" };
  const payload = { projectId: project.id, url: "https://example.org/article", html: "<p>Oxiana test article</p>" };
  const url = "/capture/browser";
  const session = service.state.requireSession();
  const sent = vi.spyOn(service.state.events, "publish");
  const dest = join(kit.tmp, "Moved");
  return {
    project, session, dest, unlock,
    send: async (alsoDownload = false) => service.app.inject({ method: "POST", url, headers: { ...headers, host }, payload: { ...payload, alsoDownload } }),
    async disconnect(entered: Promise<void>, alsoDownload = false) {
      const controller = new AbortController();
      const response = fetch("http://" + host + url, { method: "POST", headers, body: JSON.stringify({ ...payload, alsoDownload }), signal: controller.signal });
      await Promise.race([entered, response.then(r => { throw new Error("Capture answered early: " + r.status); })]);
      expect(service.state.inFlightMutating()).toBe(1);
      controller.abort();
      await expect(response).rejects.toMatchObject({ name: "AbortError" });
      await vi.waitFor(() => expect(service.state.inFlightMutating()).toBe(0));
    },
    events: () => sent.mock.calls.filter(([type, data]) => type === "capture.progress" && data.kind === "browser").map(([, data]) => data),
  };
}

async function holdCleaner() {
  const entered = gate();
  channel = new BroadcastChannel(kit.tmp);
  channel.onmessage = entered.release;
  const path = join(kit.tmp, "held-cleaner.mjs");
  await writeFile(path, `
    import { BroadcastChannel } from "node:worker_threads";
    const ch = new BroadcastChannel(${JSON.stringify(kit.tmp)});
    await new Promise(resolve => { ch.onmessage = resolve; ch.postMessage("ready"); });
    ch.close();
    await import(${JSON.stringify(resources.htmlStripWorkerUrl().href)});
  `);
  vi.spyOn(resources, "htmlStripWorkerUrl").mockReturnValueOnce(pathToFileURL(path));
  return { entered: entered.promise, release: () => channel.postMessage("go") };
}

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  channel?.close();
  await service?.close();
  await kit?.close();
  staged.length = 0;
});

it.each(["move", "refusal"])("waits before planning a %s even after the paired browser disconnects", async outcome => {
  const checked = gate(), allowPlan = gate();
  const plan = vi.fn(async () => { checked.release(); await allowPlan.promise; });
  const h = await setup({ beforeMovePlan: plan });
  const dest = outcome === "move" ? h.dest : kit.tmp; // nonempty
  const cleaner = await holdCleaner();
  await h.disconnect(cleaner.entered);
  const { state } = service;
  const count = state.inFlightMutating;
  let polls = 0;
  vi.spyOn(state, "inFlightMutating").mockImplementation(() => {
    if (++polls === 2) checked.release(); // a second poll proves the first kept waiting
    return count();
  });
  const moving = post("/libraries/move", { dest });
  try {
    await checked.promise;
    expect.soft(plan).not.toHaveBeenCalled();
    cleaner.release();
    await vi.waitFor(() => expect(h.events()).toMatchObject([{ status: "created", finished: true }]));
    await pageTextIdle(h.session.repo);
  } finally {
    allowPlan.release();
    await moving;
  }
  expect(plan).toHaveBeenCalledOnce();
  const { repo, lib } = state.requireSession();
  if (outcome === "refusal") {
    expect(state.failedMove()).toBeDefined();
    expect(state.session).toBe(h.session);
  } else {
    expect(lib.root).toBe(dest);
  }
  const id = h.events()[0]!.sourceId as string;
  expect(repo.listSourceIds(h.project.id)).toEqual([id]);
  const source = await repo.getSource(h.project.id, id);
  const snapshot = source.assets.find(a => a.kind === "html-snapshot")!;
  expect(await readFile(join(lib.root, snapshot.path), "utf8")).toContain("Oxiana test article");
  expect((await repo.readAudit(h.project.id)).events.filter(e => e.action === "capture")).toHaveLength(1);
  expect((await repo.verifyAudit(h.project.id)).ok).toBe(true);
});

it.each(["close", "switch"])("does not stage or publish after session removal during a %s", async action => {
  const h = await setup();
  const cleaner = await holdCleaner();
  const request = h.send();
  await cleaner.entered;
  const { state } = service;
  const removed = gate(), finish = gate();
  const stop = state.stopSessionWork.bind(state);
  vi.spyOn(state, "stopSessionWork").mockImplementationOnce(async (...args) => {
    removed.release();
    if (action === "close") await finish.promise;
    return stop(...args);
  });
  const closing = action === "close" ? post("/libraries/close") : post("/libraries", { path: h.dest, name: "Other" });
  try {
    if (action === "close") await removed.promise;
    else expect((await closing).statusCode).toBe(200);
    expect(state.session).not.toBe(h.session);
    expect(isClosed(h.session.lib)).toBe(action === "switch");
    cleaner.release();
    const response = await request;
    expect.soft(response.statusCode).toBe(409);
    expect.soft(response.json()).toEqual({ error: { code: "LIBRARY_CLOSED", message: LIBRARY_CLOSED_TEXT } });
    expect.soft(staged).toEqual([]);
    expect.soft(h.events()).toEqual([]);
    expect((await auditEvents(kit, h.project)).filter(e => e.action === "capture")).toEqual([]);
  } finally {
    finish.release();
    await closing;
  }
});

it("keeps a completed save but never announces it in a replacement session", async () => {
  const h = await setup();
  const saved = gate(), resume = gate();
  const save = browser.captureBrowserPage;
  vi.spyOn(browser, "captureBrowserPage").mockImplementationOnce(async (...args) => {
    const result = await save(...args);
    saved.release();
    await resume.promise;
    return result;
  });
  const request = h.send();
  await saved.promise;
  try {
    expect((await post("/libraries", { path: h.dest, name: "Other" })).statusCode).toBe(200);
  } finally {
    resume.release();
  }
  const response = await request;
  expect(response.statusCode).toBe(200);
  expect.soft(h.events()).toEqual([]);
  expect((await post("/libraries/open", { path: kit.lib.root })).statusCode).toBe(200);
  const { repo } = service.state.requireSession();
  expect(repo.listSourceIds(h.project.id)).toEqual([response.json().sourceId]);
  expect((await repo.verifyAudit(h.project.id)).ok).toBe(true);
});

it("preserves the connected browser's request grace at shutdown", async () => {
  const h = await setup();
  const cleaner = await holdCleaner();
  const request = h.send();
  await cleaner.entered;
  const closing = service.close();
  expect(h.session.closing.signal.aborted).toBe(true);
  cleaner.release();
  expect((await request).statusCode).toBe(200);
  await closing;
  expect(h.events()).toMatchObject([{ status: "created" }]);
});

it("refuses new staging after shutdown's request grace expires", async () => {
  const h = await setup({ inFlightWaitMs: 1 });
  const cleaner = await holdCleaner();
  const request = h.send();
  await cleaner.entered;
  await service.close();
  expect(isClosed(h.session.lib)).toBe(true);
  cleaner.release();
  expect((await request).statusCode).toBe(409);
  expect(staged).toEqual([]);
  expect(h.events()).toEqual([]);
});

function holdPreflight() {
  const entered = gate(), resume = gate();
  const check = actions.checkCaptureAllowed;
  vi.spyOn(actions, "checkCaptureAllowed").mockImplementationOnce(async (...args) => {
    await check(...args);
    entered.release();
    await resume.promise;
  });
  return { entered: entered.promise, release: resume.release };
}

it("counts the optional download preflight in the same 60-second wait, then refuses only the move", async () => {
  const plan = vi.fn(async () => { throw new Error("Unexpected move plan"); });
  const h = await setup({ beforeMovePlan: plan });
  const preflight = holdPreflight();
  const worker = vi.spyOn(service.state, "workerClient"); // no helper installed in this service
  await h.disconnect(preflight.entered, true);
  const firstPoll = gate();
  const count = service.state.inFlightMutating;
  vi.spyOn(service.state, "inFlightMutating").mockImplementation(() => { firstPoll.release(); return count(); });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const moving = post("/libraries/move", { dest: h.dest });
    await firstPoll.promise;
    await vi.advanceTimersByTimeAsync(59_999);
    expect.soft(service.state.moving).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    const response = await moving;
    expect.soft(response.statusCode).toBe(409);
    expect.soft(plan).not.toHaveBeenCalled();
    expect(service.state.session).toBe(h.session);
    expect(service.state.moving).toBe(false);
  } finally {
    vi.useRealTimers();
    preflight.release();
  }
  await vi.waitFor(() => expect(worker).toHaveBeenCalledOnce());
  expect((await h.send()).statusCode).toBe(200);
});

it("remembers a project lock and unlock during optional download preflight", async () => {
  const h = await setup({}, true);
  const preflight = holdPreflight();
  const worker = vi.spyOn(service.state, "workerClient");
  const request = h.send(true);
  await preflight.entered;
  try {
    expect((await post(`/projects/${h.project.id}/lock`)).statusCode).toBe(200);
    expect((await h.unlock()).statusCode).toBe(200);
  } finally {
    preflight.release();
  }
  const response = await request;
  expect.soft(response.statusCode).toBe(423);
  expect.soft(response.json().error.code).toBe("PROJECT_LOCKED");
  expect(worker).not.toHaveBeenCalled();
  expect(h.events()).toEqual([]);
});
