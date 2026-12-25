/** FR-969. A paired browser's request may outlive its connection. Hold the
 * cleaner before it processes the page, then let the real capture run. */
import { writeFileSync } from "node:fs";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { deviceDeps, htmlStripStats, isClosed, pageTextIdle } from "@ao/library";
import { LIBRARY_CLOSED_TEXT } from "@ao/shared";
import * as actions from "../../../packages/library/src/source-actions.js";
import * as resources from "../../../packages/library/src/resources.js";
import { stripInputBody } from "../../../packages/library/src/helper-frames.mjs";
import * as helpers from "../../../packages/library/src/helper-process.js";
import { helperSeams, startHelper } from "../../../packages/library/src/helper-process.js";
import * as browser from "../../../packages/library/src/capture/browser-capture.js";
import { pauseBetweenSourceFilesForTests } from "../../../packages/library/src/repo/sources.js";
import { auditEvents, makeKit, makeProject, OPEN_GOV, PASS, type Kit } from "../../../packages/library/src/export/test-kit.js";
import { createService, type LibraryService, type ServiceOptions } from "./server.js";

const token = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
const unconfirmed = "The app could not confirm whether the page was saved. Check the library before trying again.";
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

let service: LibraryService, kit: Kit, host: string;
function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

async function post(url: string, payload: Record<string, unknown> = {}) {
  const headers = { host, authorization: "Bearer " + token, origin: "tauri://localhost" };
  return service.app.inject({ method: "POST", url, headers, payload });
}

async function setup(opts: Partial<ServiceOptions> = {}, encrypted = false, allowDownload = true) {
  kit = await makeKit("ao-browser-session-");
  const project = await makeProject(kit, OPEN_GOV.replace("downloader]", allowDownload ? "downloader, browser_capture]" : "browser_capture]") +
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

async function holdCleaner(timeoutMs = 9000) {
  // BroadcastChannel cannot reach a Worker in a different process. Only
  // the parent writes the release marker. Never grant the helper kit.tmp.
  const entered = gate();
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ao-held-cleaner-")));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const marker = join(dir, "release");
  const path = join(dir, "held-cleaner.mjs");
  await writeFile(path, `
    import { existsSync } from "node:fs";
    import { setTimeout as delay } from "node:timers/promises";
    const deadline = performance.now() + ${timeoutMs};
    while (!existsSync(${JSON.stringify(marker)})) {
      if (performance.now() >= deadline) throw new Error("Cleaner was not released");
      await delay(5);
    }
    await import(${JSON.stringify(resources.htmlStripWorkerUrl().href)});
  `);
  const roots = resources.helperReadRoots;
  vi.spyOn(resources, "helperReadRoots").mockImplementation(kind =>
    kind === "strip" ? [...roots(kind), dir] : roots(kind));
  vi.spyOn(resources, "htmlStripWorkerUrl").mockImplementationOnce(() => {
    entered.release(); // The request selected the held cleaner, even if it has yet to start.
    return pathToFileURL(path);
  });
  return { entered: entered.promise, release: () => writeFileSync(marker, "") };
}

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await service?.close();
  await kit?.close();
  staged.length = 0;
});

async function expectSavedPage(projectId: string, expectedId?: string) {
  const { repo, lib } = service.state.requireSession();
  const ids = repo.listSourceIds(projectId);
  expect(ids).toHaveLength(1);
  if (expectedId !== undefined) expect(ids[0]).toBe(expectedId);
  const source = await repo.getSource(projectId, ids[0]!);
  const snapshot = source.assets.find(a => a.kind === "html-snapshot")!;
  expect(await readFile(join(lib.root, snapshot.path), "utf8")).toContain("Oxiana test article");
  expect((await repo.readAudit(projectId)).events.filter(e => e.action === "capture")).toHaveLength(1);
  expect((await repo.verifyAudit(projectId)).ok).toBe(true);
}

/** Whether the process still exists. */
function running(pid: number) {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    expect(error).toMatchObject({ code: "ESRCH" });
    return false;
  }
}

/** The real cleaner processes started from here on, in the order they were started. */
function watchCleaners() {
  const cleaners: ReturnType<typeof startHelper>[] = [];
  const launch = helpers.startHelper;
  vi.spyOn(helpers, "startHelper").mockImplementation((heap, kind) => {
    const helper = launch(heap, kind);
    if (kind === "strip") cleaners.push(helper);
    return helper;
  });
  return cleaners;
}

it("cannot clean a page in the real strip helper when the marker is withheld", async () => {
  await holdCleaner(10);
  const helper = startHelper(512, "strip");
  try {
    expect(helper.pid).toBeGreaterThan(1);
    await expect(helper.request("clean", stripInputBody("<p>Oxiana test article</p>")))
      .rejects.toMatchObject({ name: "HelperError", reason: "error" });
    await helper.exited;
    expect(helper.dead).toBe(true);
  } finally {
    helper.kill();
    await helper.exited;
  }
});

it("holds the real strip helper until release, then cleans the page and exits", async () => {
  const cleaner = await holdCleaner();
  const helper = startHelper(512, "strip");
  const admitted = gate();
  const previous = helperSeams.beforeSend;
  try {
    expect(helper.pid).toBeGreaterThan(1);
    expect(helper.pid).not.toBe(process.pid);
    helperSeams.beforeSend = (op, pid) => {
      if (op === "clean" && pid === helper.pid) admitted.release();
    };
    const reply = helper.request("clean", stripInputBody("<p>Oxiana test article</p><script>discard()</script>"));
    await Promise.race([
      Promise.all([cleaner.entered, admitted.promise]),
      reply.then(() => { throw new Error("Cleaner answered before release"); }),
    ]);
    expect(helper.dead).toBe(false);
    cleaner.release();
    const answer = await reply;
    expect(answer).toMatchObject({ op: "html", id: 1 });
    expect(answer.body).toContain("<p>Oxiana test article</p>");
    expect(answer.body).not.toContain("discard()");
    await helper.exited;
    expect(helper.dead).toBe(true);
  } finally {
    helperSeams.beforeSend = previous;
    helper.kill();
    await helper.exited;
  }
});

it("cleans each captured page in a fresh process, which has exited after the request", async () => {
  const h = await setup();
  const cleaners: ReturnType<typeof startHelper>[] = [];
  const launch = helpers.startHelper;
  vi.spyOn(helpers, "startHelper").mockImplementation((heap, kind) => {
    const helper = launch(heap, kind);
    if (kind === "strip") cleaners.push(helper);
    return helper;
  });
  const cleaner = await holdCleaner();
  const request = h.send();
  await cleaner.entered;
  expect(cleaners).toHaveLength(1);
  const pid = cleaners[0]!.pid!;
  expect(pid).toBeGreaterThan(1);
  expect(pid).not.toBe(process.pid);
  expect(running(pid)).toBe(true);
  expect(htmlStripStats()).toMatchObject({ active: 1, alive: 1 });
  cleaner.release();
  expect((await request).statusCode).toBe(200);
  await cleaners[0]!.exited;
  expect(running(pid)).toBe(false);
  await expectSavedPage(h.project.id);
  expect((await h.send()).statusCode).toBe(200);
  expect(cleaners).toHaveLength(2);
  await cleaners[1]!.exited;
  expect(cleaners[1]!.pid).not.toBe(pid);
  expect(running(cleaners[1]!.pid!)).toBe(false);
  expect(htmlStripStats()).toMatchObject({ active: 0, alive: 0, queued: 0 });
  await pageTextIdle(h.session.repo);
});

it.each(["move", "refusal"])("waits before planning a %s even after the paired browser disconnects", async outcome => {
  const checked = gate(), planning = gate(), allowPlan = gate();
  const plan = vi.fn(async () => { checked.release(); planning.release(); await allowPlan.promise; });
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
    await Promise.race([planning.promise, moving]);
    expect(plan).toHaveBeenCalledOnce();
    expect(h.session.browserSaves.pending).toBe(0);
    expect(h.events()).toMatchObject([{ status: "created", finished: true, sourceId: expect.any(String) }]);
    await pageTextIdle(h.session.repo);
  } finally {
    allowPlan.release();
    await moving;
  }
  if (outcome === "refusal") {
    expect(state.failedMove()).toBeDefined();
    expect(state.session).toBe(h.session);
  } else {
    expect(state.requireSession().lib.root).toBe(dest);
  }
  await expectSavedPage(h.project.id, h.events()[0]!.sourceId as string);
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
    expect.soft(response.json()).toEqual({ error: { code: "LIBRARY_CLOSED", message: unconfirmed } });
    expect.soft(staged).toEqual([]);
    expect.soft(h.events()).toEqual([]);
    expect((await auditEvents(kit, h.project)).filter(e => e.action === "capture")).toEqual([]);
  } finally {
    finish.release();
    await closing;
  }
});

it("ends a running cleaning when its encrypted project is locked, and answers as for a locked project (FR-987)", async () => {
  const h = await setup({}, true);
  const cleaners = watchCleaners();
  const cleaner = await holdCleaner(); // Not released before the checks: only the lock may end the cleaning.
  const request = h.send();
  try {
    await cleaner.entered;
    expect(cleaners).toHaveLength(1);
    const pid = cleaners[0]!.pid!;
    expect(running(pid)).toBe(true);
    expect(cleaners[0]!.dead).toBe(false);
    expect(htmlStripStats()).toMatchObject({ active: 1, alive: 1 });
    expect((await post(`/projects/${h.project.id}/lock`)).statusCode).toBe(200);
    expect(cleaners[0]!.dead).toBe(true); // The lock has ended it: nothing here let the held cleaner go.
    const response = await request;
    expect(response.statusCode).toBe(423);
    expect(response.json()).toMatchObject({ error: { code: "PROJECT_LOCKED", message: "This project is locked. Its passphrase is needed." } });
    await cleaners[0]!.exited;
    expect(running(pid)).toBe(false);
    expect(htmlStripStats()).toMatchObject({ active: 0, alive: 0, queued: 0 });
    expect(staged).toEqual([]);
    expect(h.events()).toEqual([]);
    expect((await h.unlock()).statusCode).toBe(200);
    expect(service.state.requireSession().repo.listSourceIds(h.project.id)).toEqual([]);
  } finally {
    cleaner.release(); // Harmless once the process has gone; it ends a run that failed before the kill.
  }
});

it.each(["close", "switch"])("ends a running cleaning when its session is removed by a %s (FR-987)", async action => {
  const h = await setup();
  const cleaners = watchCleaners();
  const cleaner = await holdCleaner(); // Not released before the checks.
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
    expect(cleaners).toHaveLength(1);
    expect(cleaners[0]!.dead).toBe(true); // The removal has ended it: nothing here let the held cleaner go.
    const response = await request;
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: { code: "LIBRARY_CLOSED", message: unconfirmed } });
    await cleaners[0]!.exited;
    expect(htmlStripStats()).toMatchObject({ active: 0, alive: 0, queued: 0 });
    expect(staged).toEqual([]);
    expect(h.events()).toEqual([]);
    expect((await auditEvents(kit, h.project)).filter(e => e.action === "capture")).toEqual([]);
  } finally {
    cleaner.release();
    finish.release();
    await closing;
  }
});

it("does not claim nothing changed when close lets a browser save finish its store turn", async () => {
  const h = await setup();
  const writing = gate(), resume = gate();
  pauseBetweenSourceFilesForTests(async () => {
    writing.release();
    await resume.promise;
  });
  const request = h.send();
  const removed = gate();
  h.session.browserSaves.stop.signal.addEventListener("abort", removed.release, { once: true });
  let closing;
  try {
    await Promise.race([writing.promise, request.then(() => { throw new Error("Capture answered before the store turn"); })]);
    closing = post("/libraries/close");
    await Promise.race([removed.promise, closing.then(() => { throw new Error("Close answered during the store turn"); })]);
  } finally {
    pauseBetweenSourceFilesForTests(undefined);
    resume.release();
  }
  expect((await closing).statusCode).toBe(200);
  const response = await request;
  expect(response.statusCode).toBe(409);
  expect.soft(response.json()).toEqual({ error: { code: "LIBRARY_CLOSED", message: unconfirmed } });
  expect(h.events()).toEqual([]);
  expect(h.session.browserSaves.pending).toBe(0);
  expect((await post("/libraries/open", { path: kit.lib.root })).statusCode).toBe(200);
  await expectSavedPage(h.project.id);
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

for (const step of ["permission", "worker"]) {
  it.each(["lock", "lock-close", "close", "unchanged"])(`checks the original session after ${step} rejection during %s`, async action => {
    const h = await setup({}, action.includes("lock"), step === "worker");
    const entered = gate(), resume = gate();
    const holdError = async (err: unknown): Promise<never> => {
      entered.release();
      await resume.promise;
      throw err;
    };
    if (step === "permission") {
      const check = actions.checkCaptureAllowed;
      vi.spyOn(actions, "checkCaptureAllowed").mockImplementationOnce((...args) => check(...args).catch(holdError));
    } else {
      const worker = service.state.workerClient.bind(service.state);
      vi.spyOn(service.state, "workerClient").mockImplementationOnce(() => worker().catch(holdError));
    }
    const request = h.send(true);
    await Promise.race([entered.promise, request.then(() => { throw new Error("Capture answered before rejection"); })]);
    try {
      if (action.includes("lock")) {
        expect((await post(`/projects/${h.project.id}/lock`)).statusCode).toBe(200);
        expect((await h.unlock()).statusCode).toBe(200);
      }
      if (action.includes("close")) expect((await post("/libraries/close")).statusCode).toBe(200);
    } finally {
      resume.release();
    }
    const response = await request;
    expect(h.session.browserSaves.pending).toBe(0);
    expect(h.events()).toEqual([]);
    expect(staged).toEqual([]);
    if (action.includes("lock")) {
      expect(response.json().error.code).toBe("PROJECT_LOCKED");
      expect(response.statusCode).toBe(423);
    } else if (action === "close") {
      expect(response.json()).toEqual({ error: { code: "LIBRARY_CLOSED", message: LIBRARY_CLOSED_TEXT } });
      expect(response.statusCode).toBe(409);
    } else {
      expect(response.json().error.code).toBe(step === "permission" ? "POLICY_DENIED" : "WORKER_UNAVAILABLE");
      expect(response.statusCode).toBe(step === "permission" ? 403 : 503);
    }
  });
}
