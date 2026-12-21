import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { addCustomStyle, bundleAvailable } from "@ao/library";
import { helperUsage, reserveHelperBytes, type HelperBudget } from "../../../packages/library/src/citation/sandbox-input.js";
import { addSource, auditEvents, makeKit, makeProject, type Kit } from "../../../packages/library/src/export/test-kit.js";
import * as atomic from "../../../packages/library/src/fs/atomic.js";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { registerCitations } from "./routes/citations.js";
import { toApiError } from "./errors.js";
import type { RouteContext } from "./server.js";

const body = 'a'.repeat(16383) + '🫐\ud800\n\u0000\r\b\\\t"字'.repeat(48_000);
let atRender = 0;
vi.mock("../../../packages/library/src/citation/sandbox.js", async (original) => {
  const render = async ({ kind }: { kind: string }, consumer?: HelperBudget) => {
    if (kind === "probe") return "probe";
    atRender = helperUsage();
    consumer?.grow(2 * body.length);
    return body;
  };
  return { ...(await original<typeof import("../../../packages/library/src/citation/sandbox.js")>()), renderInSandbox: render, renderForConsumer: render };
});

let kit: Kit;
let app: FastifyInstance;
let payload: { projectId: string; style: string; selection: { sourceIds: string[] }; refs: { sourceId: string }[] };

beforeEach(async () => {
  kit = await makeKit("ao-citation-http-");
  const p = await makeProject(kit);
  const a = await addSource(kit, p, { title: "Paper" });
  const style = await addCustomStyle(kit.repo, p.id, `<style xmlns="http://purl.org/net/xbiblio/csl" version="1.0">
    <info><title>HTTP</title><id>http://example.org/fixture-http</id></info>
    <citation><layout><text variable="title"/></layout></citation></style>`);
  payload = { projectId: p.id, style, selection: { sourceIds: [a.source.id] }, refs: [{ sourceId: a.source.id }] };
  app = Fastify();
  app.setErrorHandler((err, _req, reply) => {
    const e = toApiError(err);
    void reply.code(e.status).send({ code: e.code, message: e.message });
  });
  registerCitations(app, { state: { requireSession: () => kit, requireWritable: () => kit } } as unknown as RouteContext);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await app.close();
  await kit.close();
  expect(helperUsage()).toBe(0);
});

async function chargeFor(url: string, json: string) {
  atRender = 0;
  const res = await app.inject({ method: "POST", url, headers: { "content-type": "application/json" }, payload: json });
  expect(res.statusCode).toBe(200);
  expect(atRender).toBeGreaterThan(0);
  expect(helperUsage()).toBe(0);
  return atRender;
}

it.skipIf(!bundleAvailable())("charges the original bibliography ID array before deduplication", async () => {
  const single = await chargeFor("/bibliography", JSON.stringify(payload));
  const id = payload.selection.sourceIds[0]!;
  const sourceIds = Array<string>(25_000).fill(id);
  const many = await chargeFor("/bibliography", JSON.stringify({ ...payload, selection: { sourceIds } }));
  expect(many - single).toBeGreaterThanOrEqual((sourceIds.length - 1) * (2 * id.length + 16));
});

it.skipIf(!bundleAvailable())("charges even an anchor quote that supplies no locator", async () => {
  const simple = await chargeFor("/cite", JSON.stringify(payload));
  const sourceId = payload.refs[0]!.sourceId;
  const anchor = { kind: "text-range", id: sourceId, assetId: sourceId, start: 0, end: 1, quote: "q".repeat(800_000) };
  const quoted = await chargeFor("/cite", JSON.stringify({ ...payload, refs: [{ sourceId, anchor }] }));
  expect(quoted - simple).toBeGreaterThanOrEqual(2 * anchor.quote.length);
});

it.skipIf(!bundleAvailable())("counts extra fields in the parsed request without recursing through arbitrary JSON", async () => {
  const original = JSON.stringify(payload);
  const simple = await chargeFor("/cite", original);
  const depth = 15_000;
  const extra = `${original.slice(0, -1)},"extra":${"[".repeat(depth)}0${"]".repeat(depth)}}`;
  const nested = await chargeFor("/cite", extra);
  expect(nested - simple).toBeGreaterThanOrEqual(depth * 64);
});

it.skipIf(!bundleAvailable()).each(["/cite", "/bibliography"])("%s retains the escaped HTTP copy until Fastify finishes", async (url) => {
  let held = 0;
  app.addHook("onSend", async (_req, _reply, out) => {
    await new Promise<void>((done) => setImmediate(done));
    held = helperUsage();
    return out;
  });
  const res = await app.inject({ method: "POST", url, payload });
  expect(res.statusCode).toBe(200);
  expect(res.headers["content-type"]).toBe("application/json; charset=utf-8");
  const json = res.json();
  expect(json.text ?? json.content).toBe(url === "/cite" ? body : body + "\n");
  expect(res.payload).toBe(JSON.stringify(json));
  expect(held).toBeGreaterThanOrEqual(2 * body.length + Buffer.byteLength(res.payload));
  expect(helperUsage()).toBe(0);
});

it.skipIf(!bundleAvailable()).each(["before rendering", "during the write"])("response close %s leaves the bibliography charge intact until the write ends", async (when) => {
  let disconnect!: () => void;
  let serialized = false;
  app.addHook("preSerialization", async (_req, _reply, data) => {
    serialized = true;
    return data;
  });
  app.addHook("preHandler", async (_req, reply) => {
    disconnect = () => reply.raw.emit("close");
  });
  const early = when === "before rendering";
  if (early) {
    const get = kit.repo.getSource.bind(kit.repo);
    vi.spyOn(kit.repo, "getSource").mockImplementationOnce(async (...args) => {
      disconnect();
      return get(...args);
    });
  }
  let held = 0;
  const write = atomic.writeFileAtomic;
  vi.spyOn(atomic, "writeFileAtomic").mockImplementation(async (...args) => {
    if (args[0].includes("bibliography - ")) {
      if (!early) disconnect();
      await new Promise<void>((done) => setImmediate(done));
      held = helperUsage();
    }
    return write(...args);
  });
  // The file fits in 4 MiB. The escaped JSON response would not.
  const other = early ? 380 * 1024 * 1024 : 0;
  const release = reserveHelperBytes(other);
  try {
    await expect(app.inject({ method: "POST", url: "/bibliography", payload })).rejects.toThrow("response destroyed");
    await vi.waitFor(async () => {
      const events = await auditEvents(kit, kit.repo.getProject(payload.projectId));
      expect(events.some((e) => e.action === "export.bibliography")).toBe(true);
      expect(helperUsage()).toBe(other);
    });
  } finally {
    release();
  }
  expect(held).toBeGreaterThanOrEqual(other + 4 * body.length + Buffer.byteLength(body));
  expect(serialized).toBe(false);
  expect(await readdir(join(kit.lib.root, "Exports"))).toHaveLength(1);
});

it.skipIf(!bundleAvailable())("refuses an unaffordable HTTP copy before writing or auditing a successful export", async () => {
  const release = reserveHelperBytes(380 * 1024 * 1024);
  try {
    const res = await app.inject({ method: "POST", url: "/bibliography", payload });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ code: "VALIDATION", message: "This CSL style took too long or needed too much memory to render, so it cannot be used." });
    expect(await readdir(join(kit.lib.root, "Exports"))).toHaveLength(0);
    const project = kit.repo.getProject(payload.projectId);
    expect((await auditEvents(kit, project)).some((e) => e.action === "export.bibliography")).toBe(false);
  } finally {
    release();
  }
});
