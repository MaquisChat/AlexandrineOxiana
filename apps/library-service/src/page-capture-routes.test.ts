// Only the browser, verifier and tool installer are synthetic. The library, decisions, writes and shell gate are real.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PageFetchEnded, WorkerJobError, checkBrowserBeforeStart, deviceDeps, fetchPage, sweepPageWork, type FetchedPage, type WorkerClient, type WorkerToolsClient } from "@ao/library";
import { PAGE_TRIAL_ERRORS } from "@ao/shared";
import * as helpers from "../../../packages/library/src/helper-process.js";
import { createService, type LibraryService } from "./server.js";

vi.mock("@ao/library", async original => {
  const library = await original<typeof import("@ao/library")>();
  return {
    ...library,
    checkBrowserBeforeStart: vi.fn(),
    fetchPage: vi.fn(),
    sweepPageWork: vi.fn(library.sweepPageWork),
  };
});

const token = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const authorization = "Bearer " + token;
const headers = { authorization, origin: "tauri://localhost" };
const url = "https://example.invalid/private-marker?token=private-key";
const found = { executable: "/fixture/browser", version: "1", folder: "/fixture", source: "managed" as const };
const verified = { ok: true as const, found };
const rules = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
  defaultLegalBasis: { web-page: private-original }
captureMethods: [page_fetch]
processing:
  metadata_lookup: []
residency: { allowed: [device, removable, network] }
`;
const verify = vi.mocked(checkBrowserBeforeStart);
const fetch = vi.mocked(fetchPage);
let tmp: string, service: LibraryService, logs: string, path: string, id: string;
let events: Record<string, unknown>[];
const startWorker = vi.fn<() => Promise<void>>();
const install = vi.fn<WorkerToolsClient["run"]>();
let duringUpload: (() => Promise<void>) | undefined;
// Every wait here ends as soon as the thing has happened. The bound is for a busy machine only, and it is below the
// 60 s of a test, so that a wait that runs out can still show its own assertion.
// The accepted cost: a real failure inside one of these waits takes 30 s to show, where it took one second.
const WAIT = { timeout: 30_000 };

function post(route: string, payload?: Record<string, unknown>) {
  return service.app.inject({ method: "POST", url: route, headers, payload });
}
function get(route = path) {
  return service.app.inject({ url: route, headers });
}
async function project(governanceYaml = rules, encrypted = false) {
  const res = await post("/projects", {
    name: encrypted ? "Sealed" : "Plain",
    encryption: encrypted ? { enabled: true, passphrase: "a synthetic test passphrase" } : { enabled: false },
    governanceYaml,
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().project.id as string;
}
function page(): FetchedPage {
  return {
    requestedUrl: url, finalUrl: url, status: 404, redirects: 0, notes: ["error-status"],
    title: "private-title", browserVersion: "1", pdf: Buffer.from("%PDF-1.7\nfixture"),
  };
}
async function start(payload = { url }) {
  const res = await post(path, payload);
  expect(res.statusCode, res.body).toBe(202);
  expect(res.headers["cache-control"]).toBe("no-store");
  expect(res.json()).toEqual({ captureId: expect.any(String) });
  return res.json().captureId as string;
}
// What this waits for is a real save through the library. Run alone, it can be the first save of the process, and on
// a busy machine that takes longer than the one second for which a wait without a bound lasts.
async function last(captureId: string) {
  return vi.waitFor(async () => {
    const status = await get();
    expect(status.statusCode).toBe(200);
    expect(status.headers["cache-control"]).toBe("no-store");
    expect(status.json().last?.captureId).toBe(captureId);
    expect(status.json().running).toBeUndefined();
    return status.json().last;
  }, WAIT);
}

beforeEach(async () => {
  vi.resetAllMocks();
  tmp = await mkdtemp(join(tmpdir(), "ao-page-route-"));
  vi.stubEnv("AO_TOOLS_DIR", join(tmp, "tools"));
  vi.stubEnv("AO_PAGE_BROWSER_BIN", "/fixture/untrusted");
  verify.mockResolvedValue(verified);
  fetch.mockImplementation(async () => page());
  logs = "";
  const logStream = new PassThrough();
  logStream.on("data", chunk => { logs += chunk; });
  service = await createService({
    token, deps: { ...deviceDeps(join(tmp, "config")), settleMs: 0 }, logStream, autoStartWorker: false,
    worker: {
      async start() {
        await startWorker();
        return {
          clientFor: () => ({ resumePending: async () => [] }) as unknown as WorkerClient,
          versions: async () => ({}),
          updateTools: async () => { throw new Error("no updates"); },
          tools: { run: install } as unknown as WorkerToolsClient,
          stop: async () => {},
        };
      },
    },
  });
  duringUpload = undefined;
  service.app.addHook("preParsing", async (_req, _reply, payload) => {
    await duringUpload?.();
    return payload;
  });
  expect((await post("/libraries", { path: join(tmp, "Lib"), name: "Lib" })).statusCode).toBe(200);
  id = await project();
  path = "/projects/" + id + "/page-capture";
  events = [];
  service.state.events.subscribe(e => { if (e.type === "capture.progress") events.push(e.data); });
});

afterEach(async () => {
  await service.close();
  vi.unstubAllEnvs();
  await rm(tmp, { recursive: true, force: true });
  expect(logs + JSON.stringify(events)).not.toMatch(/private-|example\.invalid/);
});

it.each(["GET", "POST"] as const)("returns 404 for an authorized %s on the retired fixed-page trial", async method => {
  const route = "/tools/page-browser/trial";
  const res = method === "GET" ? await get(route) : await post(route, {});
  expect(res.statusCode).toBe(404);
  expect(res.json().error.code).toBe("NOT_FOUND");
  expect(verify).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(install).not.toHaveBeenCalled();
});

it("sweeps page work at startup and leaves the browser idle until capture", async () => {
  expect(sweepPageWork).toHaveBeenCalledWith(join(tmp, "config", "page-work"));
  expect((await get()).json()).toEqual({});
  expect(verify).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(install).not.toHaveBeenCalled();
});

it("maps installation failures to P8–P11 without disclosing diagnostics", async () => {
  for (const [code, key] of [["BROWSER_QUARANTINED", "quarantined"], ["BROWSER_KILLED", "killed"], ["BROWSER_WRONG_ARCH", "wrong-arch"], ["BROWSER_NOT_EXECUTABLE", "not-executable"]] as const) {
    install.mockRejectedValueOnce(new WorkerJobError(code, "private-diagnostic"));
    const response = await post("/tools/page-browser/install");
    expect(response.statusCode).toBe(202);
    const status = await get("/tools/jobs/" + response.json().job.jobId);
    expect(status.json().job.error).toEqual({ code, message: PAGE_TRIAL_ERRORS[key] });
  }
});

it("requires both a shell origin and the UI token on every route, before the body or project", async () => {
  const origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
  const { code } = (await post("/extension/pair")).json();
  const pair = await service.app.inject({ method: "POST", url: "/extension/pair/confirm", headers: { origin }, payload: { code } });
  const extension = "Bearer " + pair.json().token;
  for (const caller of [{ authorization }, { origin, authorization }, { origin, authorization: extension }, { ...headers, authorization: extension }]) {
    for (const [method, route] of [["GET", path], ["POST", path], ["POST", path + "/old/stop"]] as const) {
      const res = await service.app.inject({ method, url: route, headers: caller });
      expect(res.statusCode).toBe(403);
      expect(res.headers["cache-control"]).toBe("no-store");
    }
  }
  expect((await service.app.inject({ url: path, headers: { ...headers, origin: "http://tauri.localhost" } })).json()).toEqual({});
  expect(verify).not.toHaveBeenCalled();
});

it("refuses a locked project before query, JSON parsing, size, validation or browser checks", async () => {
  const sealed = await project(rules, true);
  await service.state.requireSession().repo.lockProject(sealed);
  const route = "/projects/" + sealed + "/page-capture";
  for (const res of [
    await get(route + "?url=private-query"), await post(route + "/old/stop", { extra: true }),
    await post(route, { url: "x".repeat(100_000) }), await post(route, { url: "file:invalid" }),
    await service.app.inject({ method: "POST", url: route, headers: { ...headers, "content-type": "application/json" }, payload: "{" }),
  ]) {
    expect(res.statusCode).toBe(423);
    expect(res.json().error.code).toBe("PROJECT_LOCKED");
    expect(res.headers["cache-control"]).toBe("no-store");
  }
  expect(verify).not.toHaveBeenCalled();
});

it("checks the web address, credentials and platform in order, including DNS root dots", async () => {
  for (const [values, message] of [
    [["", "  ", undefined], "Paste the address of a web page."],
    [["file:///example", "https://", "https://example.invalid/" + "a".repeat(2048)], "This is not a web address. It must start with https:// or http://."],
    [["https://user@youtube.com", "http://:secret@example.invalid"], "This link contains a user name or password. Remove it from the link (the part before @), then capture."],
    [["https://www.youtube.com/watch?v=x", "https://youtu.be./x", "https://instagram.com./p/test", "https://vm.tiktok.com./"],
      "This is a YouTube, Instagram or TikTok address. Capture it under “Capture links” or “Capture profile” above, which save the post with its details."],
  ] as const) {
    for (const value of values) {
      const res = await post(path, { url: value });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toEqual({ code: "VALIDATION", message });
    }
  }
  expect(verify).not.toHaveBeenCalled();
});

it("rejects queries, unsupported fields, invalid legal basis values and oversized bodies", async () => {
  for (const extra of [{ allowLoopback: true }, { workRoot: tmp }, { found }, { legalBasis: null }, { legalBasis: "   " }, { legalBasis: "\ud800" }, { legalBasis: 1 }, { legalBasis: "x".repeat(2001) }]) {
    expect((await post(path, { url, ...extra })).statusCode).toBe(400);
  }
  expect((await post(path, { url: "x".repeat(100_000) })).statusCode).toBe(413);
  expect((await post(path + "/old/stop", { url })).statusCode).toBe(400);
  expect((await get(path + "?__proto__=private-query")).statusCode).toBe(400);
  for (const route of [path, path + "/old/stop"]) expect((await post(route + "?x=private-query", {})).statusCode).toBe(400);
  expect(verify).not.toHaveBeenCalled();
});

it("preflights the project before looking for a browser and respects the move gate", async () => {
  const off = await project(rules.replace("[page_fetch]", "[]"), true);
  const res = await post("/projects/" + off + "/page-capture", { url });
  expect(res.statusCode).toBe(403);
  expect(res.json().error).toMatchObject({ code: "POLICY_DENIED", reason: "Capture method page_fetch is not enabled for this project" });
  service.state.moving = true;
  try {
    expect((await post(path, { url })).json().error.code).toBe("MOVE_IN_PROGRESS");
  } finally {
    service.state.moving = false;
  }
  expect(verify).not.toHaveBeenCalled();
});

it("rejects absent, changed, outdated or unmanaged browsers before acceptance and suppresses verifier errors", async () => {
  for (const root of [undefined, "relative"]) {
    vi.stubEnv("AO_TOOLS_DIR", root);
    const res = await post(path, { url });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatchObject({ code: "TOOL_NOT_INSTALLED", reason: "page-browser" });
  }
  expect(verify).not.toHaveBeenCalled();
  vi.stubEnv("AO_TOOLS_DIR", join(tmp, "tools"));
  for (const code of ["changed", "outdated", "not-installed"] as const) {
    verify.mockResolvedValueOnce({ ok: false, code });
    const res = await post(path, { url });
    expect(res.statusCode).toBe(409);
    if (code === "not-installed") expect(res.json().error).toEqual({ code: "TOOL_NOT_INSTALLED", reason: "page-browser", message: PAGE_TRIAL_ERRORS[code] });
    else expect(res.json().error.message).toBe(PAGE_TRIAL_ERRORS[code].replace("{size}", process.platform === "darwin" ? "105 MB" : "132 MB"));
  }
  verify.mockResolvedValueOnce({ ok: true, found: { ...found, source: "override" } });
  expect((await post(path, { url })).statusCode).toBe(409);
  verify.mockRejectedValueOnce(new Error("private-verifier"));
  const failed = await post(path, { url });
  expect(failed.statusCode).toBe(409);
  expect(failed.body).not.toContain("private-");
  expect(fetch).not.toHaveBeenCalled();
  expect((await get()).json()).toEqual({});
});

it("excludes duplicate starts and browser changes throughout verification and capture", async () => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  verify.mockImplementationOnce(async () => { await held; return verified; });
  let finish!: () => void;
  const busy = new Promise<void>(resolve => { finish = resolve; });
  fetch.mockImplementationOnce(async () => { await busy; return page(); });
  async function checkReserved() {
    expect((await post(path, { url })).json().error.code).toBe("PAGE_CAPTURE_RUNNING");
    for (const action of ["install", "update", "remove"]) {
      const response = await post("/tools/page-browser/" + action, {});
      expect(response.statusCode).toBe(409);
      expect(response.json().error).toEqual({ code: "CONFLICT", message: "This tool is being changed already. Wait until that has finished." });
    }
    expect(install).not.toHaveBeenCalled();
  }
  const request = start();
  try {
    await vi.waitFor(() => expect(verify).toHaveBeenCalledTimes(1), WAIT);
    await checkReserved();
  } finally {
    release();
  }
  const captureId = await request;
  try {
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1), WAIT);
    await checkReserved();
  } finally {
    finish();
  }
  expect(await last(captureId)).toMatchObject({ parts: ["pdf"] });
});

it("aborts a running browser on shutdown", async () => {
  fetch.mockImplementationOnce((_url, { stop }) => new Promise((_resolve, reject) => {
    stop.addEventListener("abort", () => reject(new PageFetchEnded("stopped")));
  }));
  await start();
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1), WAIT);
  const signal = fetch.mock.calls[0]![1].stop;
  expect(signal.aborted).toBe(false);
  await service.close();
  expect(signal.aborted).toBe(true);
});

it.each([undefined, "private-supplied"])("saves through the real library with basis %s and exposes only the committed outcome", async legalBasis => {
  const { repo } = service.state.requireSession();
  const { sha256 } = await repo.getGovernance(id);
  fetch.mockImplementationOnce(async () => {
    await repo.setGovernance(id, rules.replace("private-original", "private-new"), { baseSha256: sha256, reason: "Change default" });
    return page();
  });
  const captureId = await start({ url, ...(legalBasis ? { legalBasis } : {}) });
  const result = await last(captureId);
  expect(verify).toHaveBeenCalledWith(join(tmp, "tools"), {});
  expect(fetch).toHaveBeenCalledWith(url, { found, workRoot: join(tmp, "config", "page-work"), allowLoopback: false, stop: expect.any(AbortSignal) });
  expect(result).toEqual({ captureId, sourceId: expect.any(String), status: 404, notes: ["error-status"], parts: ["pdf"] });
  expect((await get()).json()).toEqual({ last: result });
  expect(events.map(e => e.phase)).toEqual(["opening", "saving", "saving"]);
  expect(events.at(-1)).toMatchObject({ kind: "page", projectId: id, finished: true, ...result });
  const sf = await repo.getSource(id, result.sourceId);
  expect(sf.source.provenance.legal.basis).toBe(legalBasis ?? "private-new");
});

it("only the matching stop aborts the browser and reports stopped without a source", async () => {
  fetch.mockImplementationOnce((_url, { stop }) => new Promise((_resolve, reject) => {
    stop.addEventListener("abort", () => reject(new PageFetchEnded("stopped")));
  }));
  const captureId = await start();
  await vi.waitFor(() => expect(fetch).toHaveBeenCalled(), WAIT);
  const signal = fetch.mock.calls[0]![1].stop;
  expect((await get()).json()).toEqual({ running: { captureId, phase: "opening" } });
  expect((await post(path + "/old/stop")).statusCode).toBe(204);
  expect(signal.aborted).toBe(false);
  service.state.moving = service.state.planningMove = true;
  try {
    expect((await post(path + "/" + captureId + "/stop", {})).statusCode).toBe(204);
  } finally {
    service.state.moving = service.state.planningMove = false;
  }
  expect(signal.aborted).toBe(true);
  expect(await last(captureId)).toEqual({ captureId, end: "stopped" });
  expect(events.at(-1)).toMatchObject({ finished: true, captureId, end: "stopped" });
  expect(service.state.requireSession().repo.listSourceIds(id)).toEqual([]);
});

it("ends the cleaning of a page that the person stops, and takes the next page (FR-987)", async () => {
  // Stands in for the cleaner's process: it never answers, it exits when it is killed, and its request fails then.
  let exit!: () => void;
  const exited = new Promise<void>(resolve => { exit = resolve; });
  const kill = vi.fn(() => exit());
  const standIn = {
    pid: 1, exited, dead: false, kill, ref() {}, unref() {},
    request: () => exited.then(() => { throw new Error("ended"); }),
  } as unknown as ReturnType<typeof helpers.startHelper>;
  const real = helpers.startHelper;
  const launch = vi.spyOn(helpers, "startHelper").mockImplementation((heap, kind) => kind === "strip" ? standIn : real(heap, kind));
  fetch.mockImplementationOnce(async () => ({ ...page(), html: "<p>fixture</p>" }));
  try {
    const captureId = await start();
    await vi.waitFor(() => expect(launch).toHaveBeenCalledWith(expect.anything(), "strip"), WAIT);
    expect((await get()).json()).toEqual({ running: { captureId, phase: "saving" } });
    expect(kill).not.toHaveBeenCalled();
    expect((await post(path + "/" + captureId + "/stop", {})).statusCode).toBe(204);
    expect(kill).toHaveBeenCalledOnce(); // The stop has ended it: nothing here let the cleaning go on to an end of its own.
    expect(await last(captureId)).toEqual({ captureId, end: "stopped" });
    expect(events.at(-1)).toMatchObject({ finished: true, captureId, end: "stopped" });
    expect(service.state.requireSession().repo.listSourceIds(id)).toEqual([]);
    // The one page slot is free again: the next page is taken, and saved.
    const next = await start();
    expect(await last(next)).toMatchObject({ sourceId: expect.any(String) });
  } finally {
    exit(); // Ends a run that failed before the kill.
    launch.mockRestore(); // This file resets its mocks before each test, but does not restore spies.
  }
});

it("returns typed endings only, without retaining browser exceptions, redirect targets or empty captures", async () => {
  for (const [error, outcome] of [
    [new PageFetchEnded("budget"), { end: "budget" }],
    ...(["quarantined", "killed", "wrong-arch", "not-executable", "no-answer", "crashed"] as const)
      .map(detail => [new PageFetchEnded("start-failed", detail), { end: "start-failed", detail }] as const),
    [new Error("private-failure"), { end: "failed" }],
  ] as const) {
    fetch.mockRejectedValueOnce(error);
    const captureId = await start();
    expect(await last(captureId)).toEqual({ captureId, ...outcome });
  }
  expect(events.some(e => e.phase === "saving")).toBe(false);
  fetch.mockResolvedValueOnce({ ...page(), finalUrl: "https://instagram.com./" });
  const redirected = await start();
  expect(await last(redirected)).toEqual({ captureId: redirected, end: "platform" });
  fetch.mockResolvedValueOnce({ ...page(), pdf: undefined });
  const empty = await start();
  expect(await last(empty)).toEqual({ captureId: empty, end: "no-parts" });
  expect(service.state.requireSession().repo.listSourceIds(id)).toEqual([]);
});

it("drops a request overtaken by a lock and unlock while reading the body", async () => {
  const sealed = await project(rules, true);
  const { repo } = service.state.requireSession();
  duringUpload = async () => {
    await repo.lockProject(sealed);
    await repo.unlockProject(sealed, "a synthetic test passphrase");
  };
  const res = await post("/projects/" + sealed + "/page-capture", { url });
  expect(res.statusCode).toBe(423);
  expect(verify).not.toHaveBeenCalled();
});

it("lets a lock overtake even a failed browser verification without disclosing the failure", async () => {
  const sealed = await project(rules, true);
  const { repo } = service.state.requireSession();
  verify.mockImplementationOnce(async () => {
    await repo.lockProject(sealed);
    throw new Error("private-verifier");
  });
  const res = await post("/projects/" + sealed + "/page-capture", { url });
  expect(res.statusCode).toBe(423);
  expect(res.body).not.toContain("private-");
  expect(fetch).not.toHaveBeenCalled();
});

it("maps a policy change during fetch to a denial, without storing the page or retaining the reason", async () => {
  const { repo } = service.state.requireSession();
  const { sha256 } = await repo.getGovernance(id);
  fetch.mockImplementationOnce(async () => {
    await repo.setGovernance(id, rules.replace("[page_fetch]", "[]"), { baseSha256: sha256, reason: "Disable" });
    return page();
  });
  const captureId = await start();
  expect(await last(captureId)).toEqual({ captureId, end: "denied" });
  expect(repo.listSourceIds(id)).toEqual([]);
});

it("limits just page events to desktop-origin streams, including when a paired extension knows the UI token", async () => {
  const origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
  const { code } = (await post("/extension/pair")).json();
  const pair = await service.app.inject({ method: "POST", url: "/extension/pair/confirm", headers: { origin }, payload: { code } });
  expect(pair.statusCode).toBe(200);
  const port = await service.listen();
  for (const caller of [{ authorization }, { authorization, origin }, headers]) {
    const controller = new AbortController();
    try {
      const res = await globalThis.fetch(`http://127.0.0.1:${port}/events`, { headers: caller, signal: controller.signal });
      expect(res.status).toBe(200);
      const reader = res.body!.getReader();
      service.state.events.publish("capture.progress", { kind: "page", captureId: "page-only" });
      service.state.events.publish("capture.progress", { kind: "link", captureId: "always-visible" });
      let data = "";
      while (!data.includes("always-visible")) {
        const chunk = await reader.read();
        expect(chunk.done).toBe(false);
        data += Buffer.from(chunk.value!).toString();
      }
      expect(data.includes("page-only")).toBe(caller === headers);
    } finally {
      controller.abort();
    }
  }
});

it("checks again after the installer starts, before it can change a reserved browser", async () => {
  let resume!: () => void;
  startWorker.mockImplementationOnce(() => new Promise(resolve => { resume = resolve; }));
  const pending = post("/tools/page-browser/remove").then(res => res);
  await vi.waitFor(() => expect(startWorker).toHaveBeenCalled(), WAIT);
  fetch.mockImplementationOnce((_url, { stop }) => new Promise((_resolve, reject) => {
    stop.addEventListener("abort", () => reject(new PageFetchEnded("stopped")));
  }));
  const captureId = await start();
  resume();
  expect((await pending).statusCode).toBe(409);
  expect(install).not.toHaveBeenCalled();
  await post(path + "/" + captureId + "/stop");
});

it("does not launch during a browser change or after the installer loses confirmation of its cancellation", async () => {
  install.mockImplementationOnce((_action, _id, opts) => new Promise((_resolve, reject) => {
    opts!.signal!.addEventListener("abort", () => reject(new WorkerJobError("CANCEL_UNCONFIRMED", "unconfirmed")));
  }));
  const change = await post("/tools/page-browser/update");
  expect(change.statusCode).toBe(202);
  const busy = await post(path, { url });
  expect(busy.statusCode).toBe(409);
  expect(busy.json().error).toEqual({ code: "CONFLICT", message: "This tool is being changed already. Wait until that has finished." });
  const job = "/tools/jobs/" + change.json().job.jobId;
  expect((await post(job + "/cancel")).statusCode).toBe(200);
  await vi.waitFor(async () => expect((await get(job)).json().job.error?.code).toBe("CANCEL_UNCONFIRMED"), WAIT);
  expect((await post(path, { url })).statusCode).toBe(409);
  for (const action of ["install", "update", "remove"]) {
    const response = await post("/tools/page-browser/" + action);
    expect(response.statusCode).toBe(409);
    expect(response.json().error.reason).toBe("browser-restart-required");
  }
  expect(install).toHaveBeenCalledTimes(1);
  expect(verify).not.toHaveBeenCalled();
});

it("keeps pasted data out of path logs even when a client puts an address in the stop id", async () => {
  expect((await post(path + "/" + encodeURIComponent(url) + "/stop")).statusCode).toBe(204);
});
