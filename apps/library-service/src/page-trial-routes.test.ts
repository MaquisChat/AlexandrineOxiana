// Trial endpoints with an in-memory browser and tool worker. No downloads or browser starts.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TrialError, WorkerJobError, checkBrowserBeforeStart, deviceDeps, runTrial, sweepPageWork, type WorkerToolsClient } from "@ao/library";
import { PAGE_TRIAL_ERRORS, type TrialResult } from "@ao/shared";
import { createService, type LibraryService } from "./server.js";

vi.mock("@ao/library", async (original) => ({
  ...await original<typeof import("@ao/library")>(),
  checkBrowserBeforeStart: vi.fn(),
  runTrial: vi.fn(),
  sweepPageWork: vi.fn(),
}));

const token = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const auth = { authorization: "Bearer " + token };
const url = "/tools/page-browser/trial";
const result: TrialResult = { version: "1", pictureBase64: "AA==", pdfBytes: 500, pdfPages: 1, pictureWidth: 1280, pictureHeight: 800, seconds: 1, signature: "not checked", quarantined: false };
const tool = vi.fn<() => Promise<Record<string, unknown>>>();
let tmp: string;
let svc: LibraryService;

beforeEach(async () => {
  vi.resetAllMocks();
  tmp = await mkdtemp(join(tmpdir(), "ao-trial-"));
  vi.stubEnv("AO_TOOLS_DIR", join(tmp, "tools"));
  vi.stubEnv("AO_PAGE_BROWSER_BIN", undefined);
  vi.mocked(checkBrowserBeforeStart).mockResolvedValue({
    ok: true, found: { version: "1", executable: join(tmp, "browser"), folder: tmp, source: "managed" },
  });
  vi.mocked(runTrial).mockResolvedValue(result);
  svc = await createService({
    token, deps: deviceDeps(join(tmp, "settings")), logLevel: "silent", autoStartWorker: false,
    worker: { start: async () => ({
      clientFor() { throw new Error("no library"); },
      versions: async () => ({}),
      updateTools: async () => { throw new Error("no updates"); },
      tools: { run: tool } as unknown as WorkerToolsClient,
      stop: async () => {},
    }) },
  });
});
afterEach(async () => {
  await svc.close();
  vi.unstubAllEnvs();
  await rm(tmp, { recursive: true, force: true });
});

const get = () => svc.app.inject({ url, headers: auth });
const post = (path = url, payload = {}) => svc.app.inject({ method: "POST", url: path, headers: auth, payload });

it("sweeps at startup, stays idle until an explicit trial and keeps one uncached result", async () => {
  const root = join(tmp, "settings", "page-work");
  expect(sweepPageWork).toHaveBeenCalledWith(root);
  expect((await get()).json()).toEqual({ running: false });
  expect(checkBrowserBeforeStart).not.toHaveBeenCalled();
  const start = await post();
  expect(start.statusCode).toBe(202);
  expect(start.headers["cache-control"]).toBe("no-store");
  expect(start.json()).toEqual({ trialId: expect.any(String) });
  expect(checkBrowserBeforeStart).toHaveBeenCalledWith(join(tmp, "tools"), expect.any(Object));
  expect(runTrial).toHaveBeenCalledWith(expect.objectContaining({ executable: join(tmp, "browser") }), root, expect.any(AbortSignal));
  const status = await get();
  expect(status.headers["cache-control"]).toBe("no-store");
  expect(status.json()).toEqual({ ...start.json(), running: false, result });
  expect(tool).not.toHaveBeenCalled();
});

it("rejects paired extension tokens and extension origins even with UI credentials", async () => {
  const origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
  const { code } = (await post("/extension/pair")).json();
  const pair = await svc.app.inject({ method: "POST", url: "/extension/pair/confirm", headers: { origin }, payload: { code } });
  for (const authorization of [auth.authorization, "Bearer " + pair.json().token]) {
    for (const method of ["GET", "POST"] as const) {
      const res = await svc.app.inject({ method, url, headers: { origin, authorization }, ...(method === "POST" ? { payload: {} } : {}) });
      expect(res.statusCode).toBe(403);
    }
  }
  expect(checkBrowserBeforeStart).not.toHaveBeenCalled();
});

it("rejects caller URLs, paths, query strings and missing bodies", async () => {
  for (const payload of [{ url: "https://invalid.invalid" }, { path: tmp }, []]) expect((await post(url, payload)).statusCode).toBe(400);
  expect((await post(url + "?url=test")).statusCode).toBe(400);
  expect((await svc.app.inject({ method: "POST", url, headers: auth })).statusCode).toBe(400);
  expect(checkBrowserBeforeStart).not.toHaveBeenCalled();
});

it("does not fall back to the working directory or cache", async () => {
  for (const path of [undefined, "relative"]) {
    vi.stubEnv("AO_TOOLS_DIR", path);
    expect((await post()).statusCode).toBe(202);
    expect((await get()).json().error.code).toBe("not-installed");
  }
  expect(runTrial).not.toHaveBeenCalled();
});

it("checks every start and discards previous results on a failed check", async () => {
  await post();
  for (const code of ["not-installed", "changed", "outdated"] as const) {
    vi.mocked(checkBrowserBeforeStart).mockResolvedValueOnce({ ok: false, code });
    const start = await post();
    const message = PAGE_TRIAL_ERRORS[code].replace("{size}", process.platform === "darwin" ? "105 MB" : "132 MB");
    expect((await get()).json()).toEqual({ ...start.json(), running: false, error: { code, message } });
  }
  expect(checkBrowserBeforeStart).toHaveBeenCalledTimes(4);
  expect(runTrial).toHaveBeenCalledTimes(1);
});

it("only sends approved sentences, never diagnostics", async () => {
  for (const code of ["quarantined", "killed", "wrong-arch", "not-executable", "no-answer", "page-not-loaded", "no-pdf", "no-picture", "crashed"] as const) {
    vi.mocked(runTrial).mockRejectedValueOnce(new TrialError(code));
    expect((await post()).statusCode).toBe(202);
    expect((await get()).json().error).toEqual({ code, message: PAGE_TRIAL_ERRORS[code] });
  }
  vi.mocked(runTrial).mockRejectedValueOnce(new Error(tmp));
  await post();
  expect((await get()).json().error).toEqual({ code: "crashed", message: PAGE_TRIAL_ERRORS.crashed });
});

it("blocks changes and duplicate starts during a trial, and stops the browser at shutdown", async () => {
  let stopped = false;
  vi.mocked(runTrial).mockImplementationOnce((_found, _root, signal) => new Promise((_resolve, reject) => {
    signal!.addEventListener("abort", () => { stopped = true; reject(new Error(tmp)); });
  }));
  const start = await post();
  expect((await get()).json()).toEqual({ ...start.json(), running: true });
  for (const action of ["trial", "install", "remove", "update"]) expect((await post("/tools/page-browser/" + action)).statusCode).toBe(409);
  expect(runTrial).toHaveBeenCalledTimes(1);
  expect(tool).not.toHaveBeenCalled();
  await svc.close();
  expect(stopped).toBe(true);
});

it("waits for any browser change to finish before allowing a trial", async () => {
  let finish!: (value: Record<string, unknown>) => void;
  tool.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  expect((await post("/tools/page-browser/remove")).statusCode).toBe(202);
  expect((await post()).statusCode).toBe(409);
  expect(runTrial).not.toHaveBeenCalled();
  finish({});
});

it("maps installation failures to P8–P11", async () => {
  for (const [code, key] of [["BROWSER_QUARANTINED", "quarantined"], ["BROWSER_KILLED", "killed"], ["BROWSER_WRONG_ARCH", "wrong-arch"], ["BROWSER_NOT_EXECUTABLE", "not-executable"]] as const) {
    tool.mockRejectedValueOnce(new WorkerJobError(code, tmp));
    const { job } = (await post("/tools/page-browser/install")).json();
    const status = await svc.app.inject({ url: "/tools/jobs/" + job.jobId, headers: auth });
    expect(status.json().job.error).toEqual({ code, message: PAGE_TRIAL_ERRORS[key] });
  }
});

it.each(["GET", "POST"] as const)("rejects a __proto__ query key on %s", async (method) => {
  const path = url + "?__proto__=placeholder";
  const res = method === "POST" ? await post(path) : await svc.app.inject({ url: path, headers: auth });
  expect(res.statusCode).toBe(400);
  expect(checkBrowserBeforeStart).not.toHaveBeenCalled();
});
