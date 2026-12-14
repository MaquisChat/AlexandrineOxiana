// Exercise the real tool client and service routes. No worker, browser or network.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkerToolsClient, checkBrowserBeforeStart, deviceDeps, type WorkerClient } from "@ao/library";
import { createService, type LibraryService } from "./server.js";

vi.mock("@ao/library", async original => ({
  ...await original<typeof import("@ao/library")>(),
  checkBrowserBeforeStart: vi.fn(async () => ({ ok: false, code: "not-installed" })),
}));

const token = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const headers = { authorization: "Bearer " + token, origin: "tauri://localhost" };
const transport = vi.fn<typeof fetch>();
const accepted = () => Response.json({ id: "w1" }, { status: 202 });
const terminal = (status: string) => Response.json({ id: "w1", type: "tool.update", status });
const refused = (status: number, code: string) => Response.json({ error: { code, message: "fixture" } }, { status });
function brokenBody() {
  const response = new Response();
  response.text = async () => { throw new TypeError("connection lost"); };
  return response;
}
let tmp: string, service: LibraryService;

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", transport.mockReset());
  tmp = await mkdtemp(join(tmpdir(), "ao-change-"));
  vi.stubEnv("AO_TOOLS_DIR", join(tmp, "tools"));
  service = await createService({
    token, deps: { ...deviceDeps(join(tmp, "config")), settleMs: 0 }, logLevel: "silent", autoStartWorker: false,
    worker: { start: async () => ({
      clientFor: () => ({ resumePending: async () => [] }) as unknown as WorkerClient,
      versions: async () => ({}),
      updateTools: async () => { throw new Error("no updates"); },
      tools: new WorkerToolsClient({ baseUrl: "https://worker.invalid", token: "fixture" }, { pollMs: 1 }),
      stop: async () => {},
    }) },
  });
});

afterEach(async () => {
  await service.close();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(tmp, { recursive: true, force: true });
});

function post(url: string, payload: Record<string, unknown> = {}) {
  return service.app.inject({ method: "POST", url, headers, payload });
}

async function update(tool = "page-browser") {
  const res = await post("/tools/" + tool + "/update");
  expect(res.statusCode).toBe(202);
  const url = "/tools/jobs/" + res.json().job.jobId;
  return vi.waitFor(async () => {
    const { job } = (await service.app.inject({ url, headers })).json();
    expect(job.status).not.toBe("running");
    return job.status;
  });
}

it.each([
  ["lost POST body", brokenBody, undefined],
  ["empty POST", () => new Response(""), undefined],
  ["bad job id", () => Response.json({ id: "../job" }), undefined],
  ["ambiguous POST failure", () => refused(500, "INTERNAL"), undefined],
  ["lost poll body", accepted, brokenBody],
  ["empty poll", accepted, () => new Response("")],
  ["failed poll", accepted, () => new Response("", { status: 503 })],
  ["poll error claiming cancellation", accepted, () => refused(404, "CANCELLED")],
  ["another job", accepted, () => Response.json({ id: "w2", type: "tool.update", status: "done" })],
  ["another action", accepted, () => Response.json({ id: "w1", type: "tool.remove", status: "cancelled" })],
] as const)("blocks capture, trial and another browser change after %s", async (_label, submit, poll) => {
  expect((await post("/libraries", { path: join(tmp, "Lib"), name: "Lib" })).statusCode).toBe(200);
  const project = await post("/projects", {
    name: "Plain", encryption: { enabled: false },
    governanceYaml: `identifiability: { containsIdentifiable: false }
encryption: { atRest: optional }
consent: { requireLegalBasis: false }
captureMethods: [page_fetch]
processing: { metadata_lookup: [] }
residency: { allowed: [device, removable, network] }
`,
  });
  expect(project.statusCode, project.body).toBe(200);
  transport.mockResolvedValueOnce(submit()).mockResolvedValueOnce(poll?.() ?? terminal("done"));
  const status = await update();
  const save = await post("/projects/" + project.json().project.id + "/page-capture", { url: "https://example.invalid/" });
  expect(save.json().error.code).toBe("CONFLICT");
  expect(save.statusCode).toBe(409);
  expect((await post("/tools/page-browser/trial")).statusCode).toBe(409);
  expect((await post("/tools/page-browser/remove")).statusCode).toBe(409);
  expect(checkBrowserBeforeStart).not.toHaveBeenCalled();
  expect(status).toBe("failed");
  expect(transport).toHaveBeenCalledTimes(poll ? 2 : 1);
});

it.each([
  ["invalid request", () => refused(400, "INVALID_REQUEST"), "failed"],
  ["unauthorized", () => refused(401, "UNAUTHORIZED"), "failed"],
  ["unknown tool", () => refused(404, "UNKNOWN_TOOL"), "failed"],
  ["terminal failure", accepted, "failed"],
  ["confirmed cancellation", accepted, "cancelled"],
  ["completion", accepted, "done"],
] as const)("allows another change after %s", async (_label, submit, status) => {
  transport.mockResolvedValueOnce(submit());
  if (submit === accepted) transport.mockResolvedValueOnce(terminal(status));
  expect(await update()).toBe(status);
  transport.mockResolvedValueOnce(accepted()).mockResolvedValueOnce(terminal("done"));
  expect(await update()).toBe("done");
});

it("does not block the browser after another tool loses contact", async () => {
  transport.mockResolvedValueOnce(accepted()).mockResolvedValueOnce(brokenBody());
  expect(await update("ffmpeg")).toBe("failed");
  transport.mockResolvedValueOnce(accepted()).mockResolvedValueOnce(terminal("done"));
  expect(await update()).toBe("done");
});
