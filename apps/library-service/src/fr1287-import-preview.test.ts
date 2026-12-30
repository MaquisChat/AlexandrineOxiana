/**
 * FR-1287: the route of an import's preview, for a Zotero Web source in a project that is not encrypted and whose rules
 * require encryption at rest (a rules file changed outside the app). The preview is refused as the start is, 403
 * POLICY_DENIED with the same reason, and Zotero's server is asked nothing by either.
 *
 * Zotero is the in-memory stand-in (packages/library/tests/zotero/fake-zotero.ts). Nothing reaches the network.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
// The service has no undici of its own: the library's (the one its requests use) sets the global dispatcher.
import { getGlobalDispatcher, setGlobalDispatcher, type Dispatcher } from "../../../packages/library/node_modules/undici/index.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { deviceDeps, type Deps } from "@ao/library";
import { useMemorySecrets } from "../../../packages/library/src/secrets-testing.js";
import { setSecret } from "../../../packages/library/src/secrets.js";
import { FakeZotero, guardNetwork } from "../../../packages/library/tests/zotero/fake-zotero.js";
import { createService, type LibraryService } from "./server.js";

const TOKEN = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const auth = { authorization: `Bearer ${TOKEN}` };
const GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
captureMethods: [zotero_import]
processing:
  metadata_lookup: []
`;
const ZOTERO = { kind: "zotero-web", libraryType: "user", libraryId: "42" };
const NEEDS_ENCRYPTION = "Governance requires encryption at rest, but this project is not encrypted";

let tmp: string;
let deps: Deps;
let svc: LibraryService | undefined;
let z: FakeZotero;
let secrets: { restore(): void };
let previous: Dispatcher;
let unguard: () => void;

beforeAll(() => {
  unguard = guardNetwork();
});
afterAll(() => unguard());

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr1287-svc-"));
  deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
  z = new FakeZotero();
  z.addItem("user:42", { itemType: "journalArticle", title: "One" });
  secrets = useMemorySecrets();
  // The start asks for the key before the rules; with none saved its answer would be the key's sentence.
  await setSecret("zotero-api-key", z.key);
  previous = getGlobalDispatcher();
  setGlobalDispatcher(z.agent);
  svc = await createService({ token: TOKEN, deps, logStream: new Writable({ write: (_c, _e, cb) => cb() }), worker: null });
});
afterEach(async () => {
  await svc?.close();
  svc = undefined;
  setGlobalDispatcher(previous);
  secrets.restore();
  await z.agent.close();
  await rm(tmp, { recursive: true, force: true });
});

async function call(r: { method?: "GET" | "POST"; url: string; body?: unknown }) {
  const res = await svc!.app.inject({
    method: r.method ?? "GET",
    url: r.url,
    headers: { ...auth, ...(r.body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(r.body !== undefined ? { payload: JSON.stringify(r.body) } : {}),
  });
  let json: any;
  try {
    json = res.json();
  } catch {
    json = undefined;
  }
  return { status: res.statusCode, json, body: res.body };
}

async function project(name: string): Promise<{ id: string; folder: string }> {
  const p = await call({ method: "POST", url: "/projects", body: { name, governanceYaml: GOV } });
  expect(p.status, p.body).toBe(200);
  return { id: p.json.project.id as string, folder: p.json.project.folder as string };
}

describe("FR-1287: the preview route of a Zotero Web import and rules the project cannot meet", () => {
  it("the preview answers what the start answers, 403 POLICY_DENIED with the reason; Zotero is asked nothing", async () => {
    expect((await call({ method: "POST", url: "/libraries", body: { path: join(tmp, "Lib"), name: "Lib" } })).status).toBe(200);
    const p = await project("Req");
    await writeFile(join(tmp, "Lib", p.folder, "governance.yaml"), GOV.replace("atRest: optional", "atRest: required"));

    const dry = await call({ method: "POST", url: `/projects/${p.id}/import/dry-run`, body: { adapter: ZOTERO } });
    expect(z.requests).toEqual([]);
    const start = await call({ method: "POST", url: `/projects/${p.id}/import`, body: { adapter: ZOTERO, options: {} } });
    expect(z.requests).toEqual([]);

    expect(start.status, start.body).toBe(403);
    expect(start.json.error).toEqual({ code: "POLICY_DENIED", message: "This project's rules do not allow that.", reason: NEEDS_ENCRYPTION });
    expect([dry.status, dry.json]).toEqual([start.status, start.json]);
    expect((await call({ url: `/projects/${p.id}/imports` })).json).toEqual({ batches: [] });
  });

  it("an allowing project is previewed as before: a summary, and Zotero was asked", async () => {
    expect((await call({ method: "POST", url: "/libraries", body: { path: join(tmp, "Lib"), name: "Lib" } })).status).toBe(200);
    const p = await project("Open");
    const dry = await call({ method: "POST", url: `/projects/${p.id}/import/dry-run`, body: { adapter: ZOTERO } });
    expect(dry.status, dry.body).toBe(200);
    expect(dry.json.items).toBe(1);
    expect(z.requests.length).toBeGreaterThan(0);
  });
});
