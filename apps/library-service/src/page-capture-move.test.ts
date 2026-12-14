import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { checkBrowserBeforeStart, deviceDeps, fetchPage } from "@ao/library";
import { OPEN_GOV } from "../../../packages/library/src/export/test-kit.js";
import { AuditStore } from "../../../packages/library/src/repo/audit-store.js";
import { createService, type LibraryService } from "./server.js";

vi.mock("@ao/library", async original => ({
  ...await original<typeof import("@ao/library")>(),
  checkBrowserBeforeStart: vi.fn(),
  fetchPage: vi.fn(),
}));

const token = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const headers = { authorization: "Bearer " + token, origin: "tauri://localhost" };
const url = "https://example.invalid/fixture";
const verified = { ok: true, found: { executable: "/fixture/browser", version: "1", folder: "/fixture", source: "managed" } } as const;
const denied = OPEN_GOV + "residency: { allowed: [device, removable, network] }\n";
const allowed = denied.replace("downloader]", "downloader, page_fetch]");
let tmp: string, service: LibraryService, dest: string;

function barrier() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

async function post(route: string, payload: Record<string, unknown>) {
  return service.app.inject({ method: "POST", url: route, headers, payload });
}

async function project(governanceYaml: string) {
  const { project } = await service.state.requireSession().repo.createProject({
    name: "Plain", governanceYaml, encryption: { enabled: false },
  });
  return project.id;
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-page-move-"));
  dest = join(tmp, "Moved");
  vi.stubEnv("AO_TOOLS_DIR", join(tmp, "tools"));
  vi.mocked(checkBrowserBeforeStart).mockReset().mockResolvedValue(verified);
  vi.mocked(fetchPage).mockReset();
  service = await createService({
    token, deps: { ...deviceDeps(join(tmp, "config")), settleMs: 0 }, worker: null, logLevel: "silent",
  });
  expect((await post("/libraries", { path: join(tmp, "Lib"), name: "Lib" })).statusCode).toBe(200);
});

afterEach(async () => {
  await service.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(tmp, { recursive: true, force: true });
});

it.each(["first", "second"])("a move copies the %s preflight's refusal even after the POST ends", async which => {
  const { state } = service;
  const { repo, lib } = state.requireSession();
  const id = await project(which === "first" ? denied : allowed);
  if (which === "second") {
    vi.mocked(checkBrowserBeforeStart).mockImplementationOnce(async () => {
      const { sha256 } = await repo.getGovernance(id);
      await repo.setGovernance(id, denied, { baseSha256: sha256, reason: "Disable during verification" });
      return verified;
    });
  }

  const writing = barrier(), resume = barrier();
  const append = AuditStore.prototype.append;
  vi.spyOn(AuditStore.prototype, "append").mockImplementation(async function (this: AuditStore, input, plan) {
    if (input.details?.op === "capture.preflight") {
      writing.release();
      await resume.promise;
    }
    return append.call(this, input, plan);
  });
  // Release at the drain that includes the write. If it was omitted, release at the
  // old library's close, when the copy has already missed the refusal.
  const drain = state.drainWork.bind(state);
  vi.spyOn(state, "drainWork").mockImplementation((...args) => {
    const done = drain(...args);
    if (state.workKinds().includes("page-preflight")) resume.release();
    return done;
  });
  const close = lib.close.bind(lib);
  vi.spyOn(lib, "close").mockImplementation((...args) => {
    resume.release();
    return close(...args);
  });
  try {
    const start = post("/projects/" + id + "/page-capture", { url });
    await writing.promise;
    if (which === "first") {
      // Aborting preparation ends the request while its actual check is still writing.
      state.pageCaptures.stop(state.pageCaptures.running()!.captureId);
      expect((await start).json().error.code).toBe("LIBRARY_CLOSED");
    } else {
      expect((await start).statusCode).toBe(202);
    }
    expect((await post("/libraries/move", { dest })).body).toContain('"done":true');
    const moved = state.requireSession();
    expect(moved.lib.root).toBe(dest);
    const { events } = await moved.repo.readAudit(id);
    expect.soft(events.filter(e => e.details?.op === "capture.preflight")).toHaveLength(1);
    expect(events.map(e => e.action)).not.toContain("audit.anchor-mismatch");
    expect(fetchPage).not.toHaveBeenCalled();
  } finally {
    resume.release();
  }
});

it.each(["verification", "fetch"])("only an accepted move cancels a pending %s and never waits for it", async stage => {
  const { state } = service;
  const id = await project(allowed);
  const entered = barrier(), resume = barrier();
  if (stage === "verification") {
    vi.mocked(checkBrowserBeforeStart).mockImplementationOnce(async () => {
      entered.release();
      await resume.promise;
      return verified;
    });
  } else {
    vi.mocked(fetchPage).mockImplementationOnce(async () => {
      entered.release();
      await resume.promise;
      throw new Error("fixture stopped");
    });
  }
  const start = post("/projects/" + id + "/page-capture", { url });
  try {
    await entered.promise;
    if (stage === "fetch") expect((await start).statusCode).toBe(202);
    const reservation = state.pageCaptures.running();
    expect(reservation).toBeDefined();
    expect(state.inFlightMutating()).toBe(0);
    expect((await post("/libraries/move", { dest: join(tmp, "Lib") })).body).toContain('"error"');
    expect(state.pageCaptures.running()).toEqual(reservation);
    expect((await post("/libraries/move", { dest })).body).toContain('"done":true');
    expect(state.pageCaptures.running()).toBeUndefined();
    if (stage === "verification") {
      expect((await start).json().error.code).toBe("LIBRARY_CLOSED");
      expect(fetchPage).not.toHaveBeenCalled();
    } else {
      expect(vi.mocked(fetchPage).mock.calls[0]![1].stop.aborted).toBe(true);
    }
  } finally {
    resume.release();
    await start;
  }
});
