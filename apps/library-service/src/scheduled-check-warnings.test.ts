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
async function project(encrypted: boolean, governanceYaml = OPEN_GOV) {
  const r = await post("/projects", { name: "Study", governanceYaml, encryption: encrypted ? { enabled: true, passphrase: PASS } : { enabled: false } });
  expect(r.statusCode, r.body).toBe(200);
  await svc.state.idle();
  return r.json().project.id as string;
}
const flags = (frame: Record<string, unknown>, id: string) => (frame.projectWarnings as Record<string, string[]> | undefined)?.[id] ?? [];
const pageWarning = "web-page-basis-borrowed";
const rules = (social = "private-social-reason", page?: string, browser = true) => OPEN_GOV
  .replace("  requireLegalBasis: false", `  requireLegalBasis: false\n  defaultLegalBasis: { social-media: "${social}"${page ? `, web-page: "${page}"` : ""} }`)
  .replace("downloader]", browser ? "downloader, browser_capture]" : "downloader]");

it("publishes only the borrowed-basis flag when Governance changes, including invisible defaults and browser capture being off", async () => {
  const id = await project(false);
  const url = `/projects/${id}/governance`;
  const frames: Record<string, unknown>[] = [];
  svc.state.events.subscribe((e) => { if (e.type === "library.state") frames.push(structuredClone(e.data)); });
  const save = async (yaml: string, shown: boolean) => {
    const read = await svc.app.inject({ method: "GET", url, headers });
    frames.length = 0;
    const response = await svc.app.inject({ method: "PUT", url, headers, payload: { yaml, baseSha256: read.json().sha256, reason: "Approved" } });
    expect(response.statusCode, response.body).toBe(200);
    await svc.state.idle();
    expect(frames.length).toBeGreaterThan(0);
    expect(flags(frames.at(-1)!, id).includes(pageWarning)).toBe(shown);
    expect(JSON.stringify(frames)).not.toMatch(/private-(social|web)-reason/);
  };
  await save(rules(), true);
  await save(rules(undefined, "private-web-reason"), false);
  await save(rules(undefined, "\u200b"), true);
  await save(rules("\u200b"), false);
  await save(rules(undefined, undefined, false), false);
});

it("drops a borrowed-basis warning at lock and reads it again on unlock", async () => {
  const id = await project(true, rules());
  const state = svc.state;
  expect(flags(state.libraryState(), id)).toContain(pageWarning);
  const locked = state.lockEncryptedNow(state.requireSession(), id, "lock");
  expect(flags(state.libraryState(), id)).not.toContain(pageWarning);
  await locked;
  expect((await state.projectWarnings(state.requireSession()))[id]).not.toContain(pageWarning);
  expect((await post(`/projects/${id}/unlock`, { secret: PASS })).statusCode).toBe(200);
  await state.idle();
  expect(flags(state.libraryState(), id)).toContain(pageWarning);
});

it("does not carry a page warning while the library folder is gone, even for a plain project", async () => {
  const id = await project(false, rules());
  const state = svc.state;
  const session = state.requireSession();
  expect(flags(state.libraryState(), id)).toContain(pageWarning);
  state.onFolderAnswer(session, { kind: "gone", code: "ENOENT" });
  state.onFolderAnswer(session, { kind: "gone", code: "ENOENT" });
  expect(flags(state.libraryState(), id)).not.toContain(pageWarning);
  expect((await state.projectWarnings(session))[id]).not.toContain(pageWarning);
  await state.folderGoneSettled();
});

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
  const id = await project(true, rules());
  const state = svc.state;
  const s = state.requireSession();
  const sch = await library.setSchedule(s.repo, id, input);
  await library.recordScheduleOutcome(s.repo, id, sch.id, { kind: "failed", at: sch.setAt, code: "FAILED" });
  await state.projectWarnings(s);
  expect(flags(state.libraryState(), id)).toContain(warning);
  expect(flags(state.libraryState(), id)).toContain(pageWarning);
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
  release([warning, pageWarning]);
  const answer = (await late)[id] ?? [];
  expect(answer).not.toContain(warning);
  expect(answer).not.toContain(pageWarning);
  expect(flags(state.libraryState(), id)).not.toContain(warning);
  expect(flags(state.libraryState(), id)).not.toContain(pageWarning);
  await state.idle();
  expect(frames.some((frame) => flags(frame, id).includes(warning))).toBe(false);
  expect(frames.some((frame) => flags(frame, id).includes(pageWarning))).toBe(false);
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
  const failed = [warning, pageWarning, "permissions-not-set"];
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
