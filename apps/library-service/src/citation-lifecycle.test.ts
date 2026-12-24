/** FR-928, R1113. A lock leaves an admitted custom render alone. The original
 * library still owns the response, the export (if any) and the audit decision. */
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "@ao/core";
import { addCustomStyle, bundleAvailable, deviceDeps, isClosed, LibraryClosedError, listCustomStyles, shutdownSandbox } from "@ao/library";
import { LIBRARY_CLOSED_TEXT } from "@ao/shared";
import { helperUsage } from "../../../packages/library/src/citation/sandbox-input.js";
import * as engine from "../../../packages/library/src/export/bibliography.js";
import { addSource, auditEvents, makeKit, makeProject, OPEN_GOV, PASS, type Kit } from "../../../packages/library/src/export/test-kit.js";
import * as frames from "../../../packages/library/src/helper-frames.mjs";
import { helperSeams } from "../../../packages/library/src/helper-process.js";
import { pendingMarkers } from "../../../packages/library/src/repo/txn.js";
import { createService, type LibraryService } from "./server.js";

const token = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const headers = { authorization: "Bearer " + token, origin: "tauri://localhost" };
const title = "Periwinkle weather journal";
const otherTitle = "Kingfisher migration notes";
const style = "ao-lifecycle";
const xml = `<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0">
  <info><id>https://example.invalid/${style}</id><title>Lifecycle fixture</title></info>
  <citation><layout><text variable="title"/></layout></citation>
  <bibliography><layout><text variable="title"/></layout></bibliography>
</style>`;
const governance = OPEN_GOV + "residency: { allowed: [device, removable, network] }\n";
let kit: Kit, service: LibraryService, logs: string;

function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

/** The real child is ready, and the pool and transport both own the request.
 * Hold just this write, then send the original frame unchanged. */
function holdRender() {
  const entered = gate(), resume = gate();
  const write = frames.writeFrame;
  helperSeams.beforeSend = (op, pid) => {
    if (op !== "render") return;
    helperSeams.beforeSend = undefined;
    vi.spyOn(frames, "writeFrame").mockImplementationOnce(async (...args) => {
      expect(pid).toBeGreaterThan(0);
      entered.release();
      await resume.promise;
      await write(...args);
    });
  };
  return { held: entered.promise, release: resume.release };
}

async function post(url: string, payload: Record<string, unknown> = {}) {
  return service.app.inject({ method: "POST", url, headers, payload });
}

async function startHeld(start: () => ReturnType<typeof post>) {
  const { held, release } = holdRender();
  const request = start();
  await Promise.race([held, request.then(r => { throw new Error("Request ended before render: " + r.statusCode); })]);
  return { request, release };
}

async function setup(encrypted = false) {
  const project = await makeProject(kit, governance, encrypted, "Study");
  const projectId = project.id;
  const sourceId = (await addSource(kit, project, { title })).source.id;
  expect(await addCustomStyle(kit.repo, projectId, xml)).toBe(style);
  // Finish the listing probe before arming the hold on the actual request.
  expect(await listCustomStyles(kit.lib)).toHaveLength(1);
  const other = await makeProject(kit, governance, false, "Second");
  const second = (await addSource(kit, other, { title: otherTitle })).source.id;
  await kit.lib.close();
  kit.ring.clear();
  expect((await post("/libraries/open", { path: kit.lib.root })).statusCode).toBe(200);
  const unlock = async () => expect((await post(`/projects/${projectId}/unlock`, { secret: PASS })).json()).toEqual({ unlocked: true });
  if (encrypted) await unlock();
  const cite = () => post("/cite", { projectId, style, refs: [{ sourceId }] });
  const bibliography = () => post("/bibliography", { projectId, style, selection: { sourceIds: [sourceId] } });
  const citeOther = () => post("/cite", { projectId: other.id, style, refs: [{ sourceId: second }] });
  return { project, other, projectId, unlock, cite, bibliography, citeOther };
}

const verdict = (action: string) => ({
  action, details: { style, format: "text", exported: 1, withheld: 0 },
});
/** FR-966: a saved bibliography's two entries, joined by one id. */
const savedEntries = ["export.bibliography-started", "export.bibliography"].map(action => ({
  action, details: { ...verdict(action).details, saveId: expect.stringMatching(/^[0-9a-f]{32}$/u) },
}));
async function exportsOf(project: Project) {
  return (await auditEvents(kit, project))
    .filter(e => e.action.startsWith("export."))
    .map(({ action, details }) => ({ action, details }));
}

async function checkFile(root: string) {
  const dir = join(root, "Exports");
  const files = await readdir(dir);
  expect(files).toHaveLength(1);
  const content = await readFile(join(dir, files[0]!), "utf8");
  expect(content.trim()).toBe(title);
  return { path: join("Exports", files[0]!), content, withheld: 0, notes: [] };
}

/** Fastify drops the move counter on raw close. Observe the real export's
 * own promise separately, since there may be no response to serialize. */
function watchBibliography() {
  let disconnect!: () => void;
  service.app.addHook("preHandler", async (req, reply) => {
    if (req.url === "/bibliography") disconnect = () => reply.raw.destroy();
  });
  const work = vi.spyOn(engine, "exportBibliography");
  return {
    disconnect: () => disconnect(),
    result() {
      expect(work).toHaveBeenCalledOnce();
      return work.mock.results[0]!.value;
    },
  };
}

async function holdDisconnectedBibliography() {
  const handler = watchBibliography();
  const { project, bibliography } = await setup();
  const { request, release } = await startHeld(bibliography);
  try {
    expect(service.state.inFlightMutating()).toBe(1);
    handler.disconnect();
    await expect(request).rejects.toMatchObject({ code: "LIGHT_ECONNRESET" });
    expect(service.state.inFlightMutating()).toBe(0);
    return { project, release, result: handler.result() };
  } catch (err) {
    release();
    throw err;
  }
}

async function checkNoMovedExport(project: Project, dest: string) {
  const { lib, repo } = service.state.requireSession();
  expect(lib.root).toBe(dest);
  const { events } = await repo.readAudit(project.id);
  expect.soft(events.filter(e => e.action.startsWith("export."))).toEqual([]);
  expect.soft((await repo.verifyAudit(project.id)).ok).toBe(true);
  expect.soft(await exportsOf(project)).toEqual([]);
  for (const [copy, root] of [["source", kit.lib.root], ["destination", dest]] as const) {
    expect.soft(await pendingMarkers(root), copy).toBe(0);
    expect.soft(await readdir(join(root, "Exports")), copy).toEqual([]);
  }
}

describe.skipIf(!bundleAvailable())("imported citations across project and library changes", () => {
  beforeEach(async () => {
    kit = await makeKit("ao-citation-lifecycle-");
    logs = "";
    const logStream = new PassThrough();
    logStream.on("data", chunk => { logs += chunk; });
    service = await createService({
      token, deps: { ...deviceDeps(join(kit.tmp, "config")), settleMs: 0 }, worker: null, logStream,
    });
  });

  afterEach(async () => {
    helperSeams.beforeSend = undefined;
    vi.restoreAllMocks();
    expect.soft(helperUsage()).toBe(0);
    await service.close();
    await shutdownSandbox();
    await kit.close();
    expect(logs).not.toContain(title);
    expect(logs).not.toContain(otherTitle);
    expect(logs).not.toContain(PASS);
  });

  it.each([
    { operation: "cite", unlockFirst: false },
    { operation: "cite", unlockFirst: true },
    { operation: "bibliography", unlockFirst: false },
  ] as const)("an admitted $operation finishes across lock (unlock before reply: $unlockFirst)", async ({ operation, unlockFirst }) => {
    const fixture = await setup(true);
    const { project, other, projectId, unlock, citeOther } = fixture;
    const { repo } = service.state.requireSession();
    const { request, release } = await startHeld(fixture[operation]);
    try {
      expect((await post(`/projects/${projectId}/lock`)).json()).toEqual({ unlocked: false });
      expect(repo.isUnlocked(projectId)).toBe(false);
      const denied = await fixture[operation]();
      expect(denied.statusCode).toBe(423);
      expect(denied.json()).toEqual({ error: { code: "PROJECT_LOCKED", message: "This project is locked. Its passphrase is needed." } });
      if (unlockFirst) await unlock();
      expect(helperUsage()).toBeGreaterThan(0);
      expect(await exportsOf(project)).toEqual([]);
      expect(await readdir(join(kit.lib.root, "Exports"))).toEqual([]);
    } finally {
      release();
    }
    const reply = await request;
    expect(reply.statusCode, reply.body).toBe(200);
    expect(repo.isUnlocked(projectId)).toBe(unlockFirst);
    if (operation === "cite") {
      expect(reply.json()).toEqual({ text: title });
      expect(await readdir(join(kit.lib.root, "Exports"))).toEqual([]);
    } else {
      expect(reply.json()).toEqual(await checkFile(kit.lib.root));
    }
    // The other project can use the very same style even while this one is locked.
    expect((await citeOther()).json()).toEqual({ text: otherTitle });
    expect(await exportsOf(project)).toEqual(operation === "cite" ? [verdict("export.citation")] : savedEntries);
    expect(await exportsOf(other)).toEqual([verdict("export.citation")]);
    expect(await pendingMarkers(kit.lib.root)).toBe(0);
  });

  it.each([
    { operation: "cite", action: "close" },
    { operation: "cite", action: "switch" },
    { operation: "bibliography", action: "close" },
    { operation: "bibliography", action: "switch" },
  ] as const)("a held $operation returns no title and leaves no export after $action", async ({ operation, action }) => {
    const fixture = await setup();
    const { project } = fixture;
    const { request, release } = await startHeld(fixture[operation]);
    const dest = join(kit.tmp, "Replacement");
    try {
      const change = action === "close" ? await post("/libraries/close") : await post("/libraries", { path: dest, name: "Replacement" });
      expect(change.statusCode, change.body).toBe(200);
      expect(service.state.session?.lib.root).toBe(action === "close" ? undefined : dest);
      expect(helperUsage()).toBeGreaterThan(0);
    } finally {
      release();
    }
    const reply = await request;
    expect(reply.statusCode).toBe(409);
    expect(reply.json()).toEqual({ error: { code: "LIBRARY_CLOSED", message: LIBRARY_CLOSED_TEXT } });
    expect(await exportsOf(project)).toEqual([]);
    expect(await pendingMarkers(kit.lib.root)).toBe(0);
    if (action === "switch") {
      expect(service.state.requireSession().repo.listProjects()).toEqual([]);
      expect(await readdir(join(dest, "Exports"))).toEqual([]);
    }
    expect(await readdir(join(kit.lib.root, "Exports"))).toEqual([]);
  });

  it("a connected bibliography finishes before the move copies its file and audit", async () => {
    const { project, projectId, bibliography } = await setup();
    const { state } = service;
    const dest = join(kit.tmp, "Moved");
    const { request, release } = await startHeld(bibliography);
    const draining = gate();
    const count = state.inFlightMutating;
    vi.spyOn(state, "inFlightMutating").mockImplementation(() => {
      const n = count();
      if (state.moving && n === 2) draining.release();
      return n;
    });
    const move = post("/libraries/move", { dest });
    try {
      await Promise.race([draining.promise, move.then(() => { throw new Error("Move skipped the pending export"); })]);
      expect(helperUsage()).toBeGreaterThan(0);
      expect(await exportsOf(project)).toEqual([]);
    } finally {
      release();
    }
    const reply = await request;
    expect(reply.statusCode, reply.body).toBe(200);
    expect((await move).body).toContain('"done":true');
    const { lib, repo } = state.requireSession();
    expect(lib.root).toBe(dest);
    expect(reply.json()).toEqual(await checkFile(kit.lib.root));
    expect(reply.json()).toEqual(await checkFile(dest));
    expect(await exportsOf(project)).toEqual(savedEntries);
    const { events } = await repo.readAudit(projectId);
    expect(events.filter(e => e.action.startsWith("export."))).toMatchObject([...savedEntries].reverse());
    expect((await repo.verifyAudit(projectId)).ok).toBe(true);
    expect(await pendingMarkers(dest)).toBe(0);
  });

  it.each([false, true])("a disconnected bibliography writes only to an open library (move accepted: %s)", async accepted => {
    const { project, release, result } = await holdDisconnectedBibliography();
    const root = kit.lib.root;
    const dest = accepted ? join(kit.tmp, "Moved") : root;
    try {
      const move = await post("/libraries/move", { dest });
      if (accepted) expect(move.body).toContain('"done":true');
      else expect(move.json().error.code).toBe("POLICY_DENIED");
      expect(service.state.requireSession().lib.root).toBe(dest);
      expect(helperUsage()).toBeGreaterThan(0);
      expect(await exportsOf(project)).toEqual([]);
      expect(await readdir(join(root, "Exports"))).toEqual([]);
    } finally {
      release();
    }
    if (accepted) {
      await expect(result).rejects.toBeInstanceOf(LibraryClosedError);
      await checkNoMovedExport(project, dest);
      return;
    }
    const saved = await result;
    expect(await pendingMarkers(root)).toBe(0);
    expect(await exportsOf(project)).toEqual(savedEntries);
    const file = await checkFile(root);
    expect(saved).toEqual({ ...file, path: join(root, file.path) });
  });

  it("a disconnected bibliography cannot save between move verification and source close", async () => {
    const { project, release, result } = await holdDisconnectedBibliography();
    const { state } = service;
    const { lib } = state.requireSession();
    const dest = join(kit.tmp, "Moved");
    // The move has drained the write queue and verified the copy. Delay the
    // actual close so checking the original handle alone would still pass.
    const closing = gate(), resume = gate();
    const close = lib.close.bind(lib);
    vi.spyOn(lib, "close").mockImplementationOnce(async (...args) => {
      closing.release();
      await resume.promise;
      return close(...args);
    });
    const move = post("/libraries/move", { dest });
    try {
      await Promise.race([closing.promise, move.then(() => { throw new Error("Move ended before source close"); })]);
      expect(state.startsHeld).toBe(true);
      expect(state.requireSession().lib).toBe(lib);
      expect(lib.mode).toBe("read-write");
      expect(isClosed(lib)).toBe(false);
      expect(helperUsage()).toBeGreaterThan(0);
      release();
      const [outcome] = await Promise.allSettled([result]);
      expect.soft(outcome).toMatchObject({ status: "rejected", reason: expect.any(LibraryClosedError) });
    } finally {
      release();
      resume.release();
      await move;
    }
    expect((await move).body).toContain('"done":true');
    await checkNoMovedExport(project, dest);
  });
});
