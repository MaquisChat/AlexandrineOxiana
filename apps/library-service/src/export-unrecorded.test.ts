/**
 * FR-990. When only the "finished" audit entry of an export fails, the export stands and the person reads the approved
 * sentence. The service's log then holds one line with the failure's kind and the action, so that the cause can be
 * found later: never the error's message, a path, a name or an id. Nothing in the answer changes.
 */
import { access, readdir } from "node:fs/promises";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deviceDeps } from "@ao/library";
import type { Project } from "@ao/core";
import { publishRecorded } from "../../../packages/library/src/repo/repo.js";
import { addSource, auditEvents, makeKit, makeProject, OPEN_GOV, type Kit } from "../../../packages/library/src/export/test-kit.js";
import { createService, type LibraryService } from "./server.js";

const token = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const headers = { authorization: "Bearer " + token, origin: "tauri://localhost" };
const NAME = "Zanzibar Orchard";
const TITLE = "Harbour ledgers of Lamu";
const MESSAGE = "an export's finished entry could not be written";
/** A failure as the disk gives it: its message names a person's folder. */
const fullDisk = () => Object.assign(new Error("ENOSPC: no space left on device, write '/Users/ana/Fieldwork 2024/audit/000001.jsonl'"), { code: "ENOSPC" });

let kit: Kit, service: LibraryService, project: Project, sourceId: string, logs: string;

beforeEach(async () => {
  kit = await makeKit("ao-export-unrecorded-");
  project = await makeProject(kit, OPEN_GOV + "residency: { allowed: [device, removable, network] }\n", false, NAME);
  sourceId = (await addSource(kit, project, { title: TITLE })).source.id;
  await kit.lib.close();
  logs = "";
  const logStream = new Writable({
    write(chunk, _enc, cb) {
      logs += chunk.toString();
      cb();
    },
  });
  service = await createService({ token, deps: { ...deviceDeps(join(kit.tmp, "config")), settleMs: 0 }, worker: null, logStream, logLevel: "warn" });
  expect((await post("/libraries/open", { path: kit.lib.root })).statusCode).toBe(200);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await service.close();
  await kit.close();
});

async function post(url: string, payload: Record<string, unknown> = {}) {
  return service.app.inject({ method: "POST", url, headers, payload });
}

/** The append of the entry named `action` fails with `error`; every other entry is written as ever. */
function failEntry(action: string, error: Error) {
  const core = service.state.requireSession().repo["core"];
  const append = core.auditNow.bind(core);
  return vi.spyOn(core, "auditNow").mockImplementation((st, input) => (input.action === action ? Promise.reject(error) : append(st, input)));
}

const lines = () => logs.split("\n").filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>);
const unrecorded = () => lines().filter(l => l.msg === MESSAGE);
const exportEntries = async () => (await auditEvents(kit, project)).filter(e => e.action.startsWith("export")).map(e => e.action);

/** Nothing of the person's is in the log: not the failure's own words, a path, a name or an id. */
function expectNothingPrivate(...more: string[]) {
  for (const secret of ["Fieldwork", "/Users/ana", "no space left", "000001.jsonl", NAME, TITLE, kit.lib.root, kit.tmp, project.id, sourceId, project.folder, ...more]) {
    expect(logs, secret).not.toContain(secret);
  }
}

it("a reference export whose finished entry fails is answered as ever, and the log has one line with the failure's kind and the action", async () => {
  const outputPath = join(kit.lib.root, "Exports", "Quiet Lagoon.ris");
  failEntry("export.refman", fullDisk());
  const res = await post("/export/refman", { projectId: project.id, format: "ris", sourceIds: [sourceId], outputPath });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({
    exported: 1,
    excluded: [],
    notes: ["The references were exported, but the audit log shows only that the export was started."],
    path: outputPath,
  });
  await expect(access(outputPath)).resolves.toBeUndefined();
  expect(await exportEntries()).toEqual(["export.refman-started"]);

  const told = unrecorded();
  expect(told).toHaveLength(1);
  expect(told[0]).toMatchObject({ level: 40, err: "Error", errno: "ENOSPC", action: "export.refman" });
  // The line holds the kind, the code, the app's own frames and the action, and nothing else of the failure.
  expect(Object.keys(told[0]!).filter(k => !["level", "time", "pid", "hostname", "msg", "name"].includes(k)).sort()).toEqual(["action", "at", "err", "errno"]);
  expectNothingPrivate(outputPath, "Quiet Lagoon");
});

it("a saved bibliography whose finished entry fails is answered as ever, and the log has one line with the failure's kind and the action", async () => {
  failEntry("export.bibliography", fullDisk());
  const res = await post("/bibliography", { projectId: project.id, style: "apa", selection: { sourceIds: [] } });
  expect(res.statusCode).toBe(200);
  const body = res.json() as { notes: string[]; path: string };
  expect(body.notes).toEqual(["The bibliography was saved, but the audit log shows only that the save was started."]);
  const saved = await readdir(join(kit.lib.root, "Exports"));
  expect(saved).toHaveLength(1);
  expect(body.path).toBe(join("Exports", saved[0]!));
  expect(await exportEntries()).toEqual(["export.bibliography-started"]);

  const told = unrecorded();
  expect(told).toHaveLength(1);
  expect(told[0]).toMatchObject({ level: 40, err: "Error", errno: "ENOSPC", action: "export.bibliography" });
  expectNothingPrivate(saved[0]!);
});

it("a project export whose finished entry fails is logged under its own action (it has no route yet: the session's repository is asked directly)", async () => {
  failEntry("export.project", fullDisk());
  const answer = await publishRecorded(service.state.requireSession().repo, project.id, "export.project", { exported: 1 }, async (_clock, _tz, started) => {
    await started();
    return "put";
  });
  expect(answer).toMatchObject({ result: "put", finished: false });
  expect(await exportEntries()).toEqual(["export.project-started"]);

  const told = unrecorded();
  expect(told).toHaveLength(1);
  expect(told[0]).toMatchObject({ level: 40, err: "Error", errno: "ENOSPC", action: "export.project" });
  expect(Object.keys(told[0]!).filter(k => !["level", "time", "pid", "hostname", "msg", "name"].includes(k)).sort()).toEqual(["action", "at", "err", "errno"]);
  expectNothingPrivate();
});

it("whole exports write no such line", async () => {
  const outputPath = join(kit.lib.root, "Exports", "Quiet Lagoon.ris");
  const refs = await post("/export/refman", { projectId: project.id, format: "ris", sourceIds: [sourceId], outputPath });
  expect(refs.json()).toMatchObject({ exported: 1, notes: [] });
  const bib = await post("/bibliography", { projectId: project.id, style: "apa", selection: { sourceIds: [] } });
  expect(bib.json()).toMatchObject({ notes: [] });
  expect(await exportEntries()).toEqual(["export.refman-started", "export.refman", "export.bibliography-started", "export.bibliography"]);
  expect(unrecorded()).toEqual([]);
});

it("a failed started entry is the request's own error, as ever, and writes no such line", async () => {
  const outputPath = join(kit.lib.root, "Exports", "Quiet Lagoon.ris");
  failEntry("export.refman-started", fullDisk());
  const res = await post("/export/refman", { projectId: project.id, format: "ris", sourceIds: [sourceId], outputPath });
  expect(res.statusCode).toBeGreaterThanOrEqual(400);
  await expect(access(outputPath)).rejects.toMatchObject({ code: "ENOENT" });
  expect(unrecorded()).toEqual([]);
});
