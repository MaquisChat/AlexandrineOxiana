/** FR-962. Hold an empty selection just before its real export decision. It
 * needs no renderer, but can still write a refusal or a file and success. */
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { deviceDeps, isClosed, LibraryClosedError, markOffline } from "@ao/library";
import { LIBRARY_CLOSED_TEXT } from "@ao/shared";
import * as engine from "../../../packages/library/src/export/bibliography.js";
import * as folders from "../../../packages/library/src/fs/inside-library.js";
import * as copies from "../../../packages/library/src/old-copies.js";
import { auditEvents, makeKit, makeProject, OPEN_GOV, type Kit } from "../../../packages/library/src/export/test-kit.js";
import { createService, type LibraryService, type ServiceOptions } from "./server.js";

const token = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const headers = { authorization: "Bearer " + token, origin: "tauri://localhost" };
let kit: Kit, service: LibraryService;

function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

async function post(url: string, payload: Record<string, unknown> = {}) {
  return service.app.inject({ method: "POST", url, headers, payload });
}

async function heldExport(opts: Partial<ServiceOptions> = {}) {
  kit = await makeKit("ao-bibliography-session-");
  const project = await makeProject(kit, OPEN_GOV + "residency: { allowed: [device, removable, network] }\n");
  await kit.lib.close();
  service = await createService({
    token, deps: { ...deviceDeps(join(kit.tmp, "config")), settleMs: 0 }, worker: null, logLevel: "silent", ...opts,
  });
  let dropExport!: () => void, dropMove!: () => void;
  service.app.addHook("preHandler", async (req, reply) => {
    if (req.url === "/bibliography") dropExport = () => reply.raw.destroy();
    if (req.url === "/libraries/move") dropMove = () => reply.raw.destroy();
  });
  expect((await post("/libraries/open", { path: kit.lib.root })).statusCode).toBe(200);
  const session = service.state.requireSession();
  const entered = gate(), resume = gate();
  const save = engine.exportBibliography;
  const work = vi.spyOn(engine, "exportBibliography").mockImplementationOnce(async (...args) => {
    entered.release();
    await resume.promise;
    return save(...args);
  });
  const submit = () => post("/bibliography", { projectId: project.id, style: "apa", selection: { sourceIds: [] } });
  const request = submit();
  await Promise.race([entered.promise, request.then(() => { throw new Error("Export did not start"); })]);
  const events = async () => (await auditEvents(kit, project)).filter(e => e.action.startsWith("export"));
  const dest = join(kit.tmp, "Moved");
  return {
    session, project, events, submit, dest, request, release: resume.release,
    move: () => post("/libraries/move", { dest }), disconnectMove: () => dropMove(),
    async disconnect() {
      dropExport();
      await expect(request).rejects.toMatchObject({ code: "LIGHT_ECONNRESET" });
      expect(service.state.inFlightMutating()).toBe(0);
      return { result: work.mock.results[0]!.value as ReturnType<typeof save> };
    },
  };
}

afterEach(async () => {
  vi.restoreAllMocks();
  await service.close();
  await kit.close();
});

it("session removal refuses the pending export before the library handle closes", async () => {
  const h = await heldExport();
  const removed = gate(), finish = gate();
  const { state } = service;
  const stop = state.stopSessionWork.bind(state);
  vi.spyOn(state, "stopSessionWork").mockImplementationOnce(async (...args) => {
    removed.release();
    await finish.promise;
    return stop(...args);
  });
  const close = post("/libraries/close");
  try {
    await removed.promise;
    expect(state.session).toBeUndefined();
    expect(isClosed(h.session.lib)).toBe(false);
    h.release();
    const response = await h.request;
    expect.soft(response.statusCode).toBe(409);
    expect.soft(response.json()).toEqual({ error: { code: "LIBRARY_CLOSED", message: LIBRARY_CLOSED_TEXT } });
    expect.soft(await h.events()).toEqual([]);
    expect(await readdir(join(kit.lib.root, "Exports"))).toEqual([]);
  } finally {
    h.release();
    finish.release();
    await close;
  }
});

it("a saved file whose finished entry fails is answered as saved, with its place and the one sentence", async () => {
  const h = await heldExport();
  const core = h.session.repo["core"];
  const append = core.auditNow.bind(core);
  vi.spyOn(core, "auditNow").mockImplementation(async (st, input) => {
    if (input.action === "export.bibliography") throw new Error("the disk said no: " + kit.lib.root);
    return append(st, input);
  });
  h.release();
  const response = await h.request;
  expect(response.statusCode).toBe(200);
  const [name, ...others] = await readdir(join(kit.lib.root, "Exports"));
  expect(others).toEqual([]);
  expect(response.json()).toEqual({
    content: await readFile(join(kit.lib.root, "Exports", name!), "utf8"),
    path: join("Exports", name!),
    withheld: 0,
    notes: ["The bibliography was saved, but the audit log shows only that the save was started."],
  });
  expect(await h.events()).toMatchObject([{ action: "export.bibliography-started" }]);
});

// FR-979. The save is held at a look at its folder made inside its own write turn: after the turn's check of the
// library, before the started entry.
it("a save in its turn whose library is then read-only is answered as read-only, with no entry and no file", async () => {
  const h = await heldExport();
  const core = h.session.repo["core"];
  const realId = folders.folderId;
  const held = gate(), resume = gate();
  let once = false;
  vi.spyOn(folders, "folderId").mockImplementation(async (...args) => {
    if (!once && core.holdsTurn()) {
      once = true;
      held.release();
      await resume.promise;
    }
    return realId(...args);
  });
  h.release();
  try {
    await Promise.race([held.promise, h.request.then(() => { throw new Error("The save ended before it was held in its turn"); })]);
    await markOffline(h.session.lib);
  } finally {
    resume.release();
  }
  const response = await h.request;
  expect.soft(response.statusCode).toBe(409);
  expect.soft(response.json()).toEqual({ error: { code: "READ_ONLY", message: "This library is open read-only, so nothing can be changed." } });
  expect.soft(await h.events()).toEqual([]);
  expect(await readdir(join(kit.lib.root, "Exports"))).toEqual([]);
});

it("a connected export still has the service shutdown grace period", async () => {
  const h = await heldExport();
  const closing = service.close();
  try {
    expect(h.session.closing.signal.aborted).toBe(true);
    expect(service.state.session).toBe(h.session);
  } finally {
    h.release();
    await closing;
  }
  expect((await h.request).statusCode).toBe(200);
  expect(await h.events()).toMatchObject([{ action: "export.bibliography-started" }, { action: "export.bibliography" }]);
});

it.each(["acceptance", "rollback"])("an earlier disconnected export cannot write a denial at move %s", async stage => {
  const accepted = gate(), resume = gate();
  const stopCopy = vi.fn(async () => { throw new Error("Stop before copying"); });
  const h = await heldExport({
    afterMovePlan: async () => { accepted.release(); await resume.promise; },
    beforeExecuteMove: stopCopy,
  });
  const { result } = await h.disconnect();
  const move = h.move();
  const rules = join(kit.lib.root, h.project.folder, "governance.yaml");
  const original = await readFile(rules);
  try {
    await Promise.race([accepted.promise, move.then(() => { throw new Error("Plan refused"); })]);
    if (stage === "rollback") {
      resume.release();
      await move;
    }
    // Unreadable rules would normally require a refusal audit in the original library.
    await writeFile(rules, "identifiability: [not, a, mapping]\n");
    h.release();
    const [outcome] = await Promise.allSettled([result]);
    expect.soft(outcome).toMatchObject({ status: "rejected", reason: expect.any(LibraryClosedError) });
    expect.soft(await h.events()).toEqual([]);
  } finally {
    h.release();
    await writeFile(rules, original);
    resume.release();
    await move;
  }
  expect(stopCopy).toHaveBeenCalledOnce();
  expect(service.state.session).toBe(h.session);
  expect((await h.submit()).statusCode).toBe(200);
  expect(await h.events()).toMatchObject([{ action: "export.bibliography-started" }, { action: "export.bibliography" }]);
});

it("the move still waits for a connected export when the move client disconnects", async () => {
  const draining = gate(), checked = gate(), allowPlan = gate(), done = gate();
  const plan = vi.fn(async () => { checked.release(); await allowPlan.promise; });
  const h = await heldExport({ beforeMovePlan: plan });
  const { state } = service;
  const count = state.inFlightMutating;
  let polls = 0;
  vi.spyOn(state, "inFlightMutating").mockImplementation(() => {
    const n = count();
    if (n === 2) draining.release();
    // One poll sees the move has disconnected. A second proves we kept waiting.
    if (n === 1 && ++polls === 2) checked.release();
    return n;
  });
  const after = state.transcriptionList.afterMove.bind(state.transcriptionList);
  vi.spyOn(state.transcriptionList, "afterMove").mockImplementation(() => { after(); done.release(); });
  const move = h.move();
  try {
    await draining.promise;
    h.disconnectMove();
    await expect(move).rejects.toMatchObject({ code: "LIGHT_ECONNRESET" });
    await checked.promise;
    expect(count()).toBe(1);
    expect.soft(plan).not.toHaveBeenCalled();
    h.release();
    expect((await h.request).statusCode).toBe(200);
  } finally {
    h.release();
    allowPlan.release();
    await done.promise;
  }
  const { repo, lib } = state.requireSession();
  expect(lib.root).toBe(h.dest);
  expect(await readdir(join(h.dest, "Exports"))).toHaveLength(1);
  expect((await repo.readAudit(h.project.id)).events.filter(e => e.action === "export.bibliography")).toHaveLength(1);
  expect((await repo.verifyAudit(h.project.id)).ok).toBe(true);
});

it.each(["planning", "accepted"])("finishing an earlier rollback cannot admit an export while the second move is %s", async stage => {
  const reporting = gate(), finish = gate(), held = gate(), resume = gate();
  const hold = async () => { held.release(); await resume.promise; };
  const stopCopy = vi.fn(async () => { throw new Error("Stop before copying"); });
  let attempts = 0;
  const h = await heldExport({
    beforeMovePlan: async () => { if (++attempts === 2 && stage === "planning") await hold(); },
    afterMovePlan: async () => { if (attempts === 2 && stage === "accepted") await hold(); },
    beforeExecuteMove: stopCopy,
  });
  h.release();
  expect((await h.request).statusCode).toBe(200);
  // The first move has restored the session. Delay reporting its failure
  // until the second move has drained connected requests or accepted its plan.
  const stale = copies.staleMoveCopyAt;
  vi.spyOn(copies, "staleMoveCopyAt").mockImplementationOnce(async (...args) => {
    reporting.release();
    await finish.promise;
    return stale(...args);
  });
  const { state } = service;
  const afterMove = vi.spyOn(state.transcriptionList, "afterMove");
  const first = h.move();
  await Promise.race([reporting.promise, first.then(() => { throw new Error("First move ended early"); })]);
  h.disconnectMove();
  await expect(first).rejects.toMatchObject({ code: "LIGHT_ECONNRESET" });
  const second = h.move();
  try {
    await Promise.race([held.promise, second.then(() => { throw new Error("Second move ended early"); })]);
    expect(state.movesAsked).toBe(2);
    finish.release();
    // The disconnected handler loses its mark only after its finally has run.
    await vi.waitFor(() => expect(state.movesAsked).toBe(1));
    const response = await h.submit();
    expect.soft(response.statusCode).toBe(503);
    expect.soft(response.json()).toMatchObject({ error: { code: "MOVE_IN_PROGRESS" } });
    if (stage === "planning") expect.soft(state.planningMove).toBe(true);
    expect.soft(afterMove).not.toHaveBeenCalled();
    expect.soft(await h.events()).toHaveLength(2);
    expect.soft(await readdir(join(kit.lib.root, "Exports"))).toHaveLength(1);
  } finally {
    finish.release();
    resume.release();
    await second;
  }
  expect(stopCopy).toHaveBeenCalledTimes(2);
  expect(afterMove).toHaveBeenCalledOnce();
  expect((await h.submit()).statusCode).toBe(200);
});
