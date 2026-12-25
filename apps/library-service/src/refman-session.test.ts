/** FR-983. A reference export follows the bibliography's rule (FR-962). Once its session is removed or a move is
 * accepted, it begins no further write turn in the library it started with; a move waits for it while its caller is
 * connected. An empty selection needs no rules decision, but still writes its entry, and with a path its file. */
import { access, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { deviceDeps, isClosed, LibraryClosedError } from "@ao/library";
import { LIBRARY_CLOSED_TEXT } from "@ao/shared";
import * as engine from "../../../packages/library/src/export/refman-export.js";
import { addSource, auditEvents, makeKit, makeProject, OPEN_GOV, type Kit } from "../../../packages/library/src/export/test-kit.js";
import { createService, type LibraryService, type ServiceOptions } from "./server.js";

const token = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const headers = { authorization: "Bearer " + token, origin: "tauri://localhost" };
let kit: Kit, service: LibraryService;

/** The text handed out without a file, or a file written to `outputPath`. */
type Kind = "text" | "file";
const KINDS: Kind[] = ["text", "file"];

function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

async function post(url: string, payload: Record<string, unknown> = {}) {
  return service.app.inject({ method: "POST", url, headers, payload });
}

/** Holds the export just before the engine's own function runs, in the scope the route gave it. */
async function heldExport(kind: Kind, opts: Partial<ServiceOptions> = {}, withSource = false) {
  kit = await makeKit("ao-refman-session-");
  const project = await makeProject(kit, OPEN_GOV + "residency: { allowed: [device, removable, network] }\n");
  const sourceIds = withSource ? [(await addSource(kit, project, { title: "Paper" })).source.id] : [];
  await kit.lib.close();
  service = await createService({
    token, deps: { ...deviceDeps(join(kit.tmp, "config")), settleMs: 0 }, worker: null, logLevel: "silent", ...opts,
  });
  let dropExport!: () => void, dropMove!: () => void;
  const serialized = vi.fn();
  service.app.addHook("preSerialization", async (req, _reply, data) => {
    if (req.url === "/export/refman") serialized();
    return data;
  });
  service.app.addHook("preHandler", async (req, reply) => {
    if (req.url === "/export/refman") dropExport = () => reply.raw.destroy();
    if (req.url === "/libraries/move") dropMove = () => reply.raw.destroy();
  });
  expect((await post("/libraries/open", { path: kit.lib.root })).statusCode).toBe(200);
  const session = service.state.requireSession();
  const entered = gate(), resume = gate();
  const hold = async <T>(run: () => Promise<T>) => {
    entered.release();
    await resume.promise;
    return run();
  };
  const text = engine.exportRefman, file = engine.writeRefmanExport;
  const work = kind === "text"
    ? vi.spyOn(engine, "exportRefman").mockImplementationOnce((...args) => hold(() => text(...args)))
    : vi.spyOn(engine, "writeRefmanExport").mockImplementationOnce((...args) => hold(() => file(...args)));
  const outputPath = join(kit.lib.root, "Exports", "refs.ris");
  const submit = () => post("/export/refman", { projectId: project.id, format: "ris", sourceIds, ...(kind === "file" ? { outputPath } : {}) });
  const request = submit();
  await Promise.race([entered.promise, request.then(() => { throw new Error("Export did not start"); })]);
  const events = async () => (await auditEvents(kit, project)).filter(e => e.action.startsWith("export"));
  const dest = join(kit.tmp, "Moved");
  return {
    session, project, events, submit, dest, request, serialized, release: resume.release,
    written: () => access(outputPath).then(() => true, () => false),
    move: () => post("/libraries/move", { dest }), disconnectMove: () => dropMove(),
    async disconnect() {
      dropExport();
      await expect(request).rejects.toMatchObject({ code: "LIGHT_ECONNRESET" });
      expect(service.state.inFlightMutating()).toBe(0);
      return { result: work.mock.results[0]!.value as Promise<unknown> };
    },
  };
}

/** What a finished export leaves in the audit log. */
const entries = (kind: Kind) => kind === "file" ? [{ action: "export.refman-started" }, { action: "export.refman" }] : [{ action: "export.refman" }];

afterEach(async () => {
  vi.restoreAllMocks();
  await service.close();
  await kit.close();
});

it.each(KINDS)("a disconnected reference export (%s) cannot write between the move's check and the old library's close", async kind => {
  const h = await heldExport(kind);
  const { result } = await h.disconnect();
  const { state } = service;
  const { lib } = state.requireSession();
  // The move has drained the write queue, verified the copy and marked the old one. Delay the
  // actual close so checking the original handle alone would still pass.
  const closing = gate(), resume = gate();
  const close = lib.close.bind(lib);
  vi.spyOn(lib, "close").mockImplementationOnce(async (...args) => {
    closing.release();
    await resume.promise;
    return close(...args);
  });
  const move = h.move();
  try {
    await Promise.race([closing.promise, move.then(() => { throw new Error("Move ended before source close"); })]);
    expect(state.requireSession().lib).toBe(lib);
    expect(isClosed(lib)).toBe(false);
    h.release();
    const [outcome] = await Promise.allSettled([result]);
    expect.soft(outcome).toMatchObject({ status: "rejected", reason: expect.any(LibraryClosedError) });
  } finally {
    h.release();
    resume.release();
    await move;
  }
  expect((await move).body).toContain('"done":true');
  const moved = state.requireSession();
  expect(moved.lib.root).toBe(h.dest);
  const { events } = await moved.repo.readAudit(h.project.id);
  expect.soft(events.filter(e => e.action.startsWith("export"))).toEqual([]);
  expect.soft((await moved.repo.verifyAudit(h.project.id)).ok).toBe(true);
  expect.soft(await h.events()).toEqual([]);
  for (const [copy, root] of [["source", kit.lib.root], ["destination", h.dest]] as const) {
    expect.soft(await readdir(join(root, "Exports")), copy).toEqual([]);
  }
});

it.each(["acceptance", "rollback"].flatMap(stage => KINDS.map(kind => ({ stage, kind }))))(
  "an earlier disconnected reference export ($kind) cannot write at move $stage", async ({ stage, kind }) => {
    const accepted = gate(), resume = gate();
    const stopCopy = vi.fn(async () => { throw new Error("Stop before copying"); });
    const h = await heldExport(kind, {
      afterMovePlan: async () => { accepted.release(); await resume.promise; },
      beforeExecuteMove: stopCopy,
    });
    const { result } = await h.disconnect();
    const move = h.move();
    try {
      await Promise.race([accepted.promise, move.then(() => { throw new Error("Plan refused"); })]);
      if (stage === "rollback") {
        resume.release();
        await move;
      }
      h.release();
      const [outcome] = await Promise.allSettled([result]);
      expect.soft(outcome).toMatchObject({ status: "rejected", reason: expect.any(LibraryClosedError) });
      expect.soft(await h.events()).toEqual([]);
      expect.soft(await h.written()).toBe(false);
    } finally {
      h.release();
      resume.release();
      await move;
    }
    expect(stopCopy).toHaveBeenCalledOnce();
    expect(service.state.session).toBe(h.session);
    expect(h.session.bibliographies?.connected).toBe(0);
    // The move did not happen: a fresh request works again, in the library that stayed.
    expect((await h.submit()).statusCode).toBe(200);
    expect(await h.events()).toMatchObject(entries(kind));
  },
);

it("an earlier disconnected reference export cannot write a denial at move acceptance", async () => {
  const accepted = gate(), resume = gate();
  const stopCopy = vi.fn(async () => { throw new Error("Stop before copying"); });
  const h = await heldExport("text", {
    afterMovePlan: async () => { accepted.release(); await resume.promise; },
    beforeExecuteMove: stopCopy,
  }, true);
  const { result } = await h.disconnect();
  const move = h.move();
  const rules = join(kit.lib.root, h.project.folder, "governance.yaml");
  const original = await readFile(rules);
  try {
    await Promise.race([accepted.promise, move.then(() => { throw new Error("Plan refused"); })]);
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
});

it.each(KINDS)("the move still waits for a connected reference export (%s) when the move client disconnects", async kind => {
  const draining = gate(), checked = gate(), allowPlan = gate(), done = gate();
  const plan = vi.fn(async () => { checked.release(); await allowPlan.promise; });
  const h = await heldExport(kind, { beforeMovePlan: plan });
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
  // `readAudit` gives the newest entry first.
  const exported = (await repo.readAudit(h.project.id)).events.filter(e => e.action.startsWith("export")).reverse();
  expect(exported).toMatchObject(entries(kind));
  expect(await readdir(join(h.dest, "Exports"))).toEqual(kind === "file" ? ["refs.ris"] : []);
  expect((await repo.verifyAudit(h.project.id)).ok).toBe(true);
  expect(h.session.bibliographies?.connected).toBe(0);
});

it.each(KINDS)("session removal refuses the pending reference export (%s) before the library handle closes", async kind => {
  const h = await heldExport(kind);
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

it("a connected reference export still has the service shutdown grace period", async () => {
  const h = await heldExport("file");
  const closing = service.close();
  try {
    expect(h.session.closing.signal.aborted).toBe(true);
    expect(service.state.session).toBe(h.session);
  } finally {
    h.release();
    await closing;
  }
  expect((await h.request).statusCode).toBe(200);
  expect(await h.events()).toMatchObject(entries("file"));
  expect(await h.written()).toBe(true);
});

it.each(KINDS)("no answer is built for a reference export (%s) whose caller has gone", async kind => {
  const h = await heldExport(kind);
  const { result } = await h.disconnect();
  h.release();
  await result;
  await new Promise(resolve => setImmediate(resolve)); // the route goes on after the engine's own function
  expect(h.serialized).not.toHaveBeenCalled();
  expect(await h.events()).toMatchObject(entries(kind));
  // The same request with its caller still there is answered: the check above does see an answer being built.
  expect((await h.submit()).statusCode).toBe(200);
  expect(h.serialized).toHaveBeenCalledOnce();
});

it("a refused plan leaves a disconnected reference export alone", async () => {
  const h = await heldExport("text");
  const { result } = await h.disconnect();
  try {
    // The library's own folder: the plan refuses it, so no move is accepted.
    const move = await post("/libraries/move", { dest: kit.lib.root });
    expect(move.json().error.code).toBe("POLICY_DENIED");
    expect(service.state.session).toBe(h.session);
    expect(await h.events()).toEqual([]);
  } finally {
    h.release();
  }
  expect(await result).toMatchObject({ exported: 0, excluded: [], notes: [] });
  expect(await h.events()).toMatchObject(entries("text"));
});
