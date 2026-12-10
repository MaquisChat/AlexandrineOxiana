import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import type { AuditEvent } from "@ao/core";
import * as library from "@ao/library";
import { SCHEDULED_CHECK_TEXT as T } from "@ao/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OPEN_GOV, PASS } from "../../../packages/library/src/export/test-kit.js";
import { createService, type LibraryService } from "./server.js";

const token = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const auth = { authorization: `Bearer ${token}` };
const profile = "https://www.instagram.com/researcher/";
const input = { url: profile, every: "weekly", title: "Profile title", legalBasis: "Research", options: { since: "2026-01-02", quality: "audio" } };
let svc: LibraryService;
let tmp: string;
beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-schedule-routes-"));
  svc = await createService({ token, deps: { ...library.deviceDeps(join(tmp, "config")), settleMs: 0 }, worker: null, logStream: new Writable({ write: (_c, _e, cb) => cb() }) });
  const r = await call("POST", "/libraries", { path: join(tmp, "lib"), name: "Library" });
  expect(r.statusCode, r.body).toBe(200);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await svc?.close();
  await rm(tmp, { recursive: true, force: true });
});

function call(method: "GET" | "POST", url: string, payload?: object, headers: Record<string, string> = auth) {
  return svc.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
}
async function project(governanceYaml = OPEN_GOV, encrypted = false) {
  const r = await call("POST", "/projects", { name: "Study", governanceYaml, encryption: encrypted ? { enabled: true, passphrase: PASS } : { enabled: false } });
  expect(r.statusCode, r.body).toBe(200);
  return r.json().project.id as string;
}
const path = (id: string) => `/projects/${id}/scheduled-checks`;
const session = () => svc.state.requireSession();
const folder = (id: string) => join(session().lib.root, session().repo.getProject(id).folder);
async function audit(id: string): Promise<AuditEvent[]> {
  const dir = join(folder(id), "audit");
  const events: AuditEvent[] = [];
  for (const file of (await readdir(dir)).sort()) {
    for (const line of (await readFile(join(dir, file), "utf8")).trim().split("\n")) if (line) events.push(JSON.parse(line));
  }
  return events;
}
function routes(id: string, sid = "sample") {
  const base = path(id);
  return [["GET", base], ["POST", base], ...["pause", "resume", "check-now", "remove"].map((a) => ["POST", `${base}/${sid}/${a}`])] as Array<["GET" | "POST", string]>;
}

it("GET lists the checks with nextDueAt and held, current candidates, the project's accepted zone and a failed reason", async () => {
  const id = await project();
  const repo = session().repo;
  const check = await library.setSchedule(repo, id, input as library.ScheduleInput);
  expect((await call("GET", path(id))).json()).not.toHaveProperty("timeZone");
  await library.setProjectTimeZone(repo, id, "Pacific/Auckland");
  await library.recordScheduleOutcome(repo, id, check.id, { kind: "failed", at: check.setAt, code: "TOOL_FAILED" }, { trigger: "now" });
  const record = await library.createRun(repo, id, "prior-run", { url: profile, title: "Journal title", options: { quality: "audio", maxItems: 2 }, platform: "instagram", startedBy: "desktop" });
  const r = await call("GET", path(id));
  expect(r.statusCode, r.body).toBe(200);
  expect(r.json()).toEqual({
    timeZone: "Pacific/Auckland",
    checks: [{ id: check.id, url: profile, platform: "instagram", title: input.title, every: "weekly", paused: false, since: input.options.since, lastAttemptAt: check.setAt,
      running: false, held: "run-waiting", nextDueAt: new Date(Date.parse(check.setAt) + 7 * 86_400_000).toISOString(),
      lastOutcome: { kind: "failed", at: check.setAt, code: "TOOL_FAILED", reason: library.plainReason("TOOL_FAILED") } }],
    candidates: [{ url: profile, platform: "instagram", title: "Journal title", lastCapturedAt: record.record.createdAt, options: { quality: "audio" } }],
  });
});

it("POST sets a schedule after the capture decision; a refused one answers 403 with the engine's reason and writes nothing", async () => {
  const id = await project(OPEN_GOV.replace("manual_upload, refman_import, downloader", "manual_upload"));
  const before = (await audit(id)).length;
  const r = await call("POST", path(id), input);
  expect(r.statusCode).toBe(403);
  const events = (await audit(id)).slice(before);
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ action: "capture", decision: { result: "deny" }, details: { op: "capture.preflight" } });
  expect(r.json().error).toMatchObject({ code: "POLICY_DENIED", reason: events[0]!.decision!.reason });
  expect(await library.listSchedules(session().repo, id)).toEqual([]);
  expect(await library.readRuns(session().repo, id)).toEqual([]);
});

it("set, pause, resume and remove use the governed changes and return the current view; check-now delegates to the holder", async () => {
  const id = await project();
  const url = path(id);
  const changed = vi.spyOn(svc.state.profileChecks, "itemsChanged");
  const r = await call("POST", url, input);
  expect(r.statusCode, r.body).toBe(200);
  const { check } = r.json();
  expect(check).toMatchObject({ url: profile, since: input.options.since, nextDueAt: expect.any(String) });
  expect(await library.listSchedules(session().repo, id)).toMatchObject([{ legalBasis: input.legalBasis, options: input.options }]);
  const action = (name: string) => call("POST", `${url}/${check.id}/${name}`);
  expect((await action("pause")).json().check).toMatchObject({ id: check.id, paused: true });
  expect((await call("GET", url)).json().checks[0]).not.toHaveProperty("nextDueAt");
  expect((await action("resume")).json().check).toMatchObject({ id: check.id, paused: false, nextDueAt: expect.any(String) });
  const now = vi.spyOn(svc.state.profileChecks, "checkNow").mockResolvedValueOnce({ runId: "run123" });
  expect((await action("check-now")).json()).toEqual({ runId: "run123" });
  expect(now).toHaveBeenCalledWith(svc.state, session(), id, check.id);
  expect((await action("remove")).json()).toEqual({ removed: true });
  expect((await call("GET", url)).json().checks).toEqual([]);
  expect(changed.mock.calls).toEqual(Array(4).fill([id, check.id]));
  expect((await audit(id)).filter((e) => e.entity?.type === "schedule").map((e) => e.details?.op)).toEqual(["schedule.set", "schedule.pause", "schedule.resume", "schedule.remove"]);
});

it("check-now while held returns the holder's message and writes nothing", async () => {
  const id = await project();
  const sch = await library.setSchedule(session().repo, id, input as library.ScheduleInput);
  vi.spyOn(svc.state.downloads, "heldIn").mockReturnValue(true);
  const before = await audit(id);
  const r = await call("POST", `${path(id)}/${sch.id}/check-now`);
  expect(r.statusCode).toBe(409);
  expect(r.json().error).toEqual({ code: "CHECK_HELD", reason: "busy", message: T.held.busy });
  expect(await audit(id)).toEqual(before);
  expect(await library.listSchedules(session().repo, id)).toEqual([sch]);
});

it.each([[2, 409, "SCHEDULES_NEWER", T.newer], [0, 500, "INTERNAL", T.unreadable]] as const)("refuses schedules file version %s with the right reason on every route, without changing it", async (version, status, code, message) => {
  const id = await project();
  const file = join(folder(id), "schedules.json");
  const body = JSON.stringify({ formatVersion: version, schedules: [] });
  await writeFile(file, body);
  for (const [method, url] of routes(id)) {
    const r = await call(method, url, method === "POST" ? input : undefined);
    expect(r.statusCode, url).toBe(status);
    expect(r.json().error).toMatchObject({ code, message });
    expect(await readFile(file, "utf8")).toBe(body);
  }
});

it("refuses invalid domains, intervals and capture limits", async () => {
  const id = await project();
  for (const values of [{ url: "https://music.example/@person" }, { url: "https://www.instagram.com/p/abc/" }, { every: "monthly" }, { options: { until: "2026-12-31" } }, { options: { maxItems: 2 } }]) {
    expect((await call("POST", path(id), { ...input, ...values })).statusCode).toBe(400);
  }
  expect(await library.listSchedules(session().repo, id)).toEqual([]);
});

it("an extension token reaches none of these routes", async () => {
  const id = await project();
  const origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
  const { code } = (await call("POST", "/extension/pair")).json();
  const confirm = await call("POST", "/extension/pair/confirm", { code }, { origin });
  expect(confirm.statusCode).toBe(200);
  const headers = { authorization: `Bearer ${confirm.json().token}`, origin };
  for (const [method, url] of routes(id)) {
    const r = await call(method, url, method === "POST" ? input : undefined, headers);
    expect(r.statusCode, url).toBe(403);
  }
});

it("423 for a locked project and a pending lock before any read or decision", async () => {
  const id = await project(OPEN_GOV, true);
  const repo = session().repo;
  const reader = vi.spyOn(library, "listSchedules");
  const preflight = vi.spyOn(library, "checkCaptureAllowed");
  const now = vi.spyOn(svc.state.profileChecks, "checkNow");
  const pending = vi.spyOn(repo, "lockPending").mockReturnValue(true);
  for (const state of ["pending", "locked"]) {
    if (state === "locked") {
      pending.mockRestore();
      await repo.lockProject(id);
    }
    for (const [method, url] of routes(id)) {
      const r = await call(method, url, method === "POST" ? input : undefined);
      expect(r.statusCode, url).toBe(423);
      expect(r.body).not.toContain(id);
      expect(r.body).not.toContain(profile);
    }
  }
  expect(reader).not.toHaveBeenCalled();
  expect(preflight).not.toHaveBeenCalled();
  expect(now).not.toHaveBeenCalled();
});

it.each(["lock", "close"] as const)("suppresses a private result when a %s intervenes during a read", async (why) => {
  const id = await project(OPEN_GOV, true);
  const s = session();
  await library.setSchedule(s.repo, id, input as library.ScheduleInput);
  vi.spyOn(svc.state.profileChecks, "holdOf").mockImplementationOnce(async () => {
    if (why === "close") s.closing.abort();
    else {
      await s.repo.lockProject(id);
      await s.repo.unlockProject(id, PASS);
    }
    return undefined;
  });
  const r = await call("GET", path(id));
  expect(r.statusCode).toBe(why === "lock" ? 423 : 409);
  expect(r.body).not.toContain(input.title);
  expect(r.body).not.toContain(profile);
});
