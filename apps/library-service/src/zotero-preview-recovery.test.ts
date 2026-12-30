/**
 * FR-1314 (2): the route of an import's preview, for a Zotero Web source in a project that takes no change until an
 * interrupted change is settled. Today the preview answers a summary there (Zotero is asked with the saved key; with no
 * usable key nothing is sent and the summary carries the key's note), and the start is refused. Refusing the preview as
 * the start is refused would put the recovery's sentence where the summary and the key's note stand, which is the
 * owner's to decide (open decisions, G26 point 3); it is not built. The first group holds today's answers; the tests
 * marked as expected failures say what the repair would have to do. A folder's preview in the same project answers a
 * summary (nothing leaves the computer there).
 *
 * Zotero is the in-memory stand-in (packages/library/tests/zotero/fake-zotero.ts). Nothing reaches the network.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
// The service has no undici of its own: the library's (the one its requests use) sets the global dispatcher.
import { getGlobalDispatcher, setGlobalDispatcher, type Dispatcher } from "../../../packages/library/node_modules/undici/index.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { deviceDeps, type Deps } from "@ao/library";
import { useMemorySecrets, useNoSecretStore } from "../../../packages/library/src/secrets-testing.js";
import { setSecret } from "../../../packages/library/src/secrets.js";
import { FakeZotero, guardNetwork } from "../../../packages/library/tests/zotero/fake-zotero.js";
import { createService, type LibraryService } from "./server.js";

const TOKEN = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const auth = { authorization: `Bearer ${TOKEN}` };
const GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
captureMethods: [zotero_import, manual_upload]
processing:
  metadata_lookup: []
`;
const ZOTERO = { kind: "zotero-web", libraryType: "user", libraryId: "42" };
const HELD = "This project takes no changes until an interrupted change is resolved. The warning on the library's main screen says what to do.";
const NO_STORE =
  "No secure key store (the system keychain or credential manager) is available on this computer, so the Zotero API key cannot be read and nothing was imported from Zotero online.";
const NO_KEY = "No Zotero API key is saved on this computer, so nothing was imported from Zotero online. Save your key first.";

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
  tmp = await mkdtemp(join(tmpdir(), "ao-zpr-svc-"));
  deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
  z = new FakeZotero();
  z.addItem("user:42", { itemType: "journalArticle", title: "One" });
  secrets = useMemorySecrets();
  // The start asks for the key before anything of the project; with none saved its answer is the key's sentence.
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

/**
 * A library with one project that is held: a change that trashed an original and stopped before its audit entry, and the
 * copy the app kept of it is gone (as server.test.ts, FR-736). The marker is found when the library is opened again.
 */
async function heldProject(): Promise<{ id: string; folder: string }> {
  const path = join(tmp, "Lib");
  expect((await call({ method: "POST", url: "/libraries", body: { path, name: "Lib" } })).status).toBe(200);
  const p = await project("Held");
  const txn = "019a7000-0000-7000-8000-0000000000d1";
  const auditLines = (await readFile(join(path, p.folder, "audit", "0001.jsonl"), "utf8")).trim().split("\n").length;
  await mkdir(join(path, ".tmp"), { recursive: true });
  await writeFile(
    join(path, ".tmp", `txn-${txn}.json`),
    JSON.stringify({ formatVersion: 1, txn, projectId: p.id, projectFolder: p.folder, auditEvents: 1, auditSeqBefore: auditLines, entries: [{ kind: "trashed", from: `${p.folder}/kept.txt`, to: `.tmp/trash-${txn}-0`, ino: "1", birthtimeNs: "1" }] }),
  );
  expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
  expect((await call({ method: "POST", url: "/libraries/open", body: { path } })).status).toBe(200);
  // Held: a change of the project is refused with the sentence.
  const write = await call({ method: "POST", url: `/projects/${p.id}/collections`, body: { name: "Chapter" } });
  expect([write.status, write.json.error]).toEqual([409, { code: "CONFLICT", message: HELD }]);
  return p;
}

/** How many items a preview counted, and the notes of those it could not read. */
const notesOf = (summary: any): unknown => [summary.items, (summary.unreadable as { reason: string }[]).map((u) => u.reason)];

const auditOf = async (p: { folder: string }) => readFile(join(tmp, "Lib", p.folder, "audit", "0001.jsonl"), "utf8");

describe("FR-1314 (2): today, until the owner has answered G26 (3): a held project's Zotero Web preview answers a summary", () => {
  // When the repair is built these turn red and are looked at again: the first is taken out; the other two say what
  // a person with no usable key would no longer be told at the preview, which belongs in the owner's question.
  it("with a saved key the preview answers 200 after asking Zotero; the start answers 409 with the recovery's sentence", async () => {
    const p = await heldProject();
    const audit = await auditOf(p);
    const dry = await call({ method: "POST", url: `/projects/${p.id}/import/dry-run`, body: { adapter: ZOTERO } });
    expect(dry.status, dry.body).toBe(200);
    expect(dry.json.items).toBe(1);
    expect(z.requests.length).toBe(3);
    const start = await call({ method: "POST", url: `/projects/${p.id}/import`, body: { adapter: ZOTERO, options: {} } });
    expect([start.status, start.json.error]).toEqual([409, { code: "CONFLICT", message: HELD }]);
    expect(z.requests.length).toBe(3);
    expect(await auditOf(p)).toBe(audit);
  });

  it("with no key saved the preview answers 200 with the key's note and sends nothing; the start says the key's sentence", async () => {
    const p = await heldProject();
    secrets.restore();
    secrets = useMemorySecrets();
    const dry = await call({ method: "POST", url: `/projects/${p.id}/import/dry-run`, body: { adapter: ZOTERO } });
    expect(dry.status, dry.body).toBe(200);
    expect(notesOf(dry.json)).toEqual([1, [NO_KEY]]);
    const start = await call({ method: "POST", url: `/projects/${p.id}/import`, body: { adapter: ZOTERO, options: {} } });
    expect([start.status, start.json.error], start.body).toEqual([400, { code: "VALIDATION", message: NO_KEY }]);
    expect(z.requests).toEqual([]);
  });

  it("with no password store on this computer the preview answers 200 with the store's note and sends nothing; the start says the same", async () => {
    const p = await heldProject();
    secrets.restore();
    secrets = useNoSecretStore();
    const dry = await call({ method: "POST", url: `/projects/${p.id}/import/dry-run`, body: { adapter: ZOTERO } });
    expect(dry.status, dry.body).toBe(200);
    expect(notesOf(dry.json)).toEqual([1, [NO_STORE]]);
    const start = await call({ method: "POST", url: `/projects/${p.id}/import`, body: { adapter: ZOTERO, options: {} } });
    expect([start.status, start.json.error], start.body).toEqual([400, { code: "VALIDATION", message: NO_STORE }]);
    expect(z.requests).toEqual([]);
  });
});

describe("FR-1314 (2): the preview route of a Zotero Web import in a project with an unfinished recovery", () => {
  // Waits for the repair of FR-1314 (2): today the preview is not refused (Zotero is asked, a summary is shown).
  it.fails("the preview answers what the start answers, 409 CONFLICT with the recovery's sentence; Zotero is asked nothing", async () => {
    const p = await heldProject();
    const audit = await auditOf(p);

    const dry = await call({ method: "POST", url: `/projects/${p.id}/import/dry-run`, body: { adapter: ZOTERO } });
    expect(z.requests).toEqual([]);
    const start = await call({ method: "POST", url: `/projects/${p.id}/import`, body: { adapter: ZOTERO, options: {} } });
    expect(z.requests).toEqual([]);

    expect(start.status, start.body).toBe(409);
    expect(start.json.error).toEqual({ code: "CONFLICT", message: HELD });
    expect([dry.status, dry.json]).toEqual([start.status, start.json]);
    expect(await auditOf(p)).toBe(audit);
    expect((await call({ url: `/projects/${p.id}/imports` })).json).toEqual({ batches: [] });
  });

  // Waits for the repair of FR-1314 (2): today the preview is not refused (Zotero is asked, a summary is shown).
  it.fails("with no key saved the preview says the recovery's sentence and the start the key's; nothing is sent", async () => {
    const p = await heldProject();
    secrets.restore();
    secrets = useMemorySecrets();

    const dry = await call({ method: "POST", url: `/projects/${p.id}/import/dry-run`, body: { adapter: ZOTERO } });
    expect([dry.status, dry.json.error]).toEqual([409, { code: "CONFLICT", message: HELD }]);
    const start = await call({ method: "POST", url: `/projects/${p.id}/import`, body: { adapter: ZOTERO, options: {} } });
    expect([start.status, start.json.error], start.body).toEqual([400, { code: "VALIDATION", message: NO_KEY }]);
    expect(z.requests).toEqual([]);
  });

  it("the limit of the repair: a folder's preview in the same project answers a summary as before", async () => {
    const p = await heldProject();
    const folder = join(tmp, "Papers");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "note.txt"), "a note");
    const dry = await call({ method: "POST", url: `/projects/${p.id}/import/dry-run`, body: { adapter: { kind: "folder", path: folder } } });
    expect(dry.status, dry.body).toBe(200);
    expect(dry.json.items).toBe(1);
    const start = await call({ method: "POST", url: `/projects/${p.id}/import`, body: { adapter: { kind: "folder", path: folder }, options: {} } });
    expect([start.status, start.json.error]).toEqual([409, { code: "CONFLICT", message: HELD }]);
    expect(z.requests).toEqual([]);
  });

  it("a project that is not held is previewed as before: a summary, and Zotero was asked", async () => {
    expect((await call({ method: "POST", url: "/libraries", body: { path: join(tmp, "Lib"), name: "Lib" } })).status).toBe(200);
    const p = await project("Open");
    const dry = await call({ method: "POST", url: `/projects/${p.id}/import/dry-run`, body: { adapter: ZOTERO } });
    expect(dry.status, dry.body).toBe(200);
    expect(dry.json.items).toBe(1);
    expect(z.requests.length).toBe(3);
  });
});
