import { existsSync } from "node:fs";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bundleAvailable, shutdownSandbox } from "@ao/library";
import * as styles from "../../../packages/library/src/citation/custom-styles.js";
import { helperUsage, reserveHelperBytes } from "../../../packages/library/src/citation/sandbox-input.js";
import { auditEvents, makeKit, makeProject, type Kit } from "../../../packages/library/src/export/test-kit.js";
import * as atomic from "../../../packages/library/src/fs/atomic.js";
import { toApiError } from "./errors.js";
import { registerCitations } from "./routes/citations.js";
import type { RouteContext } from "./server.js";

const xml = `<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0">
  <info><id>https://example.invalid/http-import</id><title>${"a".repeat(100_000)}</title></info>
  <citation><layout><text variable="title"/></layout></citation>
</style>`;
const extra = { notes: "x".repeat(1_550_000), ids: Array<string>(50_000).fill("xy") };
// Lower bound from the original strings and array entries, excluding keys and containers.
const original = 2 * (xml.length + extra.notes.length) + extra.ids.length * (16 + 24 + 4);

describe.skipIf(!bundleAvailable())("POST /styles request lifetime", () => {
  let kit: Kit, app: FastifyInstance, projectId: string;
  beforeEach(async () => {
    kit = await makeKit("ao-style-http-");
    projectId = (await makeProject(kit)).id;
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
    await shutdownSandbox();
    await kit.close();
    expect(helperUsage()).toBe(0);
  });

  const post = async (style = xml) => app.inject({ method: "POST", url: "/styles", payload: { projectId, xml: style, extra } });
  const events = async () => (await auditEvents(kit, kit.repo.getProject(projectId))).filter(e => e.action === "style.add");

  it("charges the original body alongside the detached XML while queued, even after disconnect", async () => {
    let resume!: () => void, entered!: () => void, disconnect!: () => void;
    const wait = new Promise<void>(resolve => { resume = resolve; });
    const held = new Promise<void>(resolve => { entered = resolve; });
    let atWrite = 0;
    const write = atomic.writeSmallFileAtomic;
    vi.spyOn(atomic, "writeSmallFileAtomic").mockImplementation(async (...args) => {
      if (args[0].endsWith("hold-import.csl")) {
        entered();
        await wait;
      }
      if (args[0].endsWith("http-import.csl")) atWrite = helperUsage();
      return write(...args);
    });
    app.addHook("preHandler", async (_req, reply) => { disconnect = () => reply.raw.destroy(); });
    const first = styles.addCustomStyle(kit.repo, projectId, xml.replace("http-import", "hold-import"));
    await Promise.race([held, first.then(() => { throw new Error("Expected a blocked write"); })]);
    const active = helperUsage();
    const work = vi.spyOn(styles, "addCustomStyle");
    let queued = 0;
    try {
      const request = post();
      await vi.waitFor(() => expect(work).toHaveBeenCalledOnce());
      disconnect();
      await expect(request).rejects.toMatchObject({ code: "LIGHT_ECONNRESET" });
      queued = helperUsage() - active;
    } finally {
      resume();
    }
    expect(await first).toBe("hold-import");
    expect(await work.mock.results[0]!.value).toBe("http-import");
    expect(await events()).toHaveLength(2);
    expect(queued).toBeGreaterThanOrEqual(original + 2 * xml.length);
    expect(atWrite).toBeGreaterThanOrEqual(original + 2 * xml.length);
  });

  it("keeps the original body until Fastify finishes sending the style id", async () => {
    let held = 0;
    app.addHook("onSend", async (_req, _reply, out) => {
      await new Promise<void>(done => setImmediate(done));
      held = helperUsage();
      return out;
    });
    const reply = await post();
    expect(reply.statusCode).toBe(200);
    expect(reply.json()).toEqual({ id: "http-import" });
    expect(held).toBeGreaterThanOrEqual(original);
    expect(helperUsage()).toBe(0);
  });

  it("validates XML before refusing an unaffordable body without a file or success audit", async () => {
    const other = 380 * 1024 * 1024;
    const release = reserveHelperBytes(other);
    try {
      const invalid = await post("<broken");
      expect(invalid.statusCode).toBe(400);
      expect(invalid.json()).toEqual({ code: "VALIDATION", message: "This file is not well-formed XML, so it is not a CSL style." });
      const refused = await post();
      expect(refused.statusCode).toBe(400);
      expect(refused.json()).toEqual({ code: "VALIDATION", message: "This CSL style took too long or needed too much memory to render, so it cannot be used." });
      expect(existsSync(join(kit.lib.root, "styles", "http-import.csl"))).toBe(false);
      expect(await events()).toHaveLength(0);
      expect(helperUsage()).toBe(other);
    } finally {
      release();
    }
  });
});
