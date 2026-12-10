import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import * as library from "@ao/library";
import { SCHEDULED_CHECK_FAILED_WARNING as warning } from "@ao/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OPEN_GOV, PASS } from "../../../packages/library/src/export/test-kit.js";
import { createService, type LibraryService } from "./server.js";

const token = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const input = { every: "daily", options: { cookiesFromBrowser: "firefox" }, url: "https://www.youtube.com/@private-channel", title: "Private channel title" } as const;
let tmp: string;
let svc: LibraryService;
const headers = { authorization: `Bearer ${token}` };
function post(url: string, payload?: object) {
  return svc.app.inject({ method: "POST", url, headers, ...(payload ? { payload } : {}) });
}
beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-check-warnings-"));
  svc = await createService({ token, deps: { ...library.deviceDeps(join(tmp, "config")), settleMs: 0 }, worker: null,
    logStream: new Writable({ write: (_c, _e, cb) => cb() }) });
  expect((await post("/libraries", { path: join(tmp, "lib"), name: "Library" })).statusCode).toBe(200);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await svc.close();
  await rm(tmp, { recursive: true, force: true });
});
async function project(encrypted: boolean) {
  const r = await post("/projects", { name: "Study", governanceYaml: OPEN_GOV, encryption: encrypted ? { enabled: true, passphrase: PASS } : { enabled: false } });
  expect(r.statusCode, r.body).toBe(200);
  await svc.state.idle();
  return r.json().project.id as string;
}
const flags = (frame: Record<string, unknown>, id: string) => (frame.projectWarnings as Record<string, string[]> | undefined)?.[id] ?? [];

it("publishes the latest failure notice on a recorded refusal and after set, pause, resume and remove", async () => {
  const id = await project(false);
  const base = `/projects/${id}/scheduled-checks`;
  const frames: Record<string, unknown>[] = [];
  svc.state.events.subscribe((e) => { if (e.type === "library.state") frames.push(structuredClone(e.data)); });
  const sch = await post(base, input);
  expect(sch.statusCode, sch.body).toBe(200);
  const action = (verb: string) => post(`${base}/${sch.json().check.id}/${verb}`);
  const assertFrame = async (shown: boolean) => {
    await svc.state.idle();
    expect(frames.length).toBeGreaterThan(0);
    expect(flags(frames.at(-1)!, id).includes(warning)).toBe(shown);
    expect(JSON.stringify(frames)).not.toContain(input.url);
    expect(JSON.stringify(frames)).not.toContain(input.title);
    frames.length = 0;
  };
  await assertFrame(false);
  expect((await action("check-now")).json().error.code).toBe("ACKNOWLEDGEMENT_REQUIRED");
  await assertFrame(true);
  expect((await action("pause")).statusCode).toBe(200);
  await assertFrame(false);
  expect((await action("resume")).statusCode).toBe(200);
  await assertFrame(true);
  expect((await action("remove")).statusCode).toBe(200);
  await assertFrame(false);
});

it.each(["lock", "unlock", "close", "switch"] as const)("an in-flight warning read cannot republish a private warning after %s", async (end) => {
  const id = await project(true);
  const state = svc.state;
  const s = state.requireSession();
  const sch = await library.setSchedule(s.repo, id, input);
  await library.recordScheduleOutcome(s.repo, id, sch.id, { kind: "failed", at: sch.setAt, code: "FAILED" });
  await state.projectWarnings(s);
  expect(flags(state.libraryState(), id)).toContain(warning);
  let release!: (v: string[]) => void;
  vi.spyOn(library, "projectWarnings").mockImplementationOnce(() => new Promise<string[]>((done) => { release = done; }));
  const late = state.projectWarnings(s);
  expect(release).toBeTypeOf("function");
  const frames: Record<string, unknown>[] = [];
  state.events.subscribe((e) => { if (e.type === "library.state") frames.push(structuredClone(e.data)); });
  if (end === "lock" || end === "unlock") {
    const locked = state.lockEncryptedNow(s, id, "lock");
    expect(flags(state.libraryState(), id)).not.toContain(warning);
    await locked;
    if (end === "unlock") {
      await s.repo.unlockProject(id, PASS);
      await library.pauseSchedule(s.repo, id, sch.id);
    }
  } else if (end === "close") {
    await state.closeLibrary();
  } else {
    expect((await post("/libraries", { path: join(tmp, "other"), name: "Other" })).statusCode).toBe(200);
  }
  release([warning]);
  expect((await late)[id] ?? []).not.toContain(warning);
  expect(flags(state.libraryState(), id)).not.toContain(warning);
  await state.idle();
  expect(frames.some((frame) => flags(frame, id).includes(warning))).toBe(false);
});

it.each(["publisher first", "request first"] as const)("publishes the newest completed warning read when a request overlaps a publisher: %s", async (order) => {
  const id = await project(false);
  const state = svc.state;
  const s = state.requireSession();
  const reads: Array<(kinds: string[]) => void> = [];
  vi.spyOn(library, "projectWarnings").mockImplementation(() => new Promise<string[]>((done) => reads.push(done)));
  const frames: string[][] = [];
  state.events.subscribe((e) => { if (e.type === "library.state") frames.push([...flags(e.data, id)]); });

  state.publishState();
  // The independent read performed on opening an event stream or checking integrity.
  const request = state.projectWarnings(s);
  expect(reads).toHaveLength(2);
  const failed = [warning, "permissions-not-set"];
  const cleared = ["permissions-not-set"];
  if (order === "publisher first") {
    reads[0]!(failed);
    await state.idle();
    expect(frames).toEqual([failed]);
    reads[1]!(failed);
    expect((await request)[id]).toEqual(failed);
  } else {
    reads[1]!(cleared);
    expect((await request)[id]).toEqual(cleared);
    reads[0]!(failed);
    await state.idle();
    expect(frames).toEqual([cleared]);
    expect(flags(state.libraryState(), id)).toEqual(cleared);
  }
});
