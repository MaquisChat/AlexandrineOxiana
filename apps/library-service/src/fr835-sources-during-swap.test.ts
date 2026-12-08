/**
 * FR-835: the sources list in the moment a rebuilt index is put in place (its handle closed, then reopened) answers as it
 * does during a rebuild — no items, the index said to be rebuilding — never an error. With the index open the list is
 * as before; with the handle closed and no rebuild running the answer is as before.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deviceDeps, type Deps } from "@ao/library";
import { createService, type LibraryService } from "./server.js";

const TOKEN = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const OPEN_GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
processing:
  metadata_lookup: []
`;

let tmp: string;
let deps: Deps;
let svc: LibraryService;

async function call(method: "GET" | "POST", url: string, body?: unknown) {
  const res = await svc.app.inject({ method, url, headers: { authorization: `Bearer ${TOKEN}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { payload: JSON.stringify(body) } : {}) });
  return { status: res.statusCode, json: res.json() as any };
}

/** A project holding one source titled "Field notes". */
async function projectWithSource(): Promise<string> {
  const r = await call("POST", "/projects", { name: "Open", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  const pid = r.json.project.id as string;
  const file = join(tmp, "notes.txt");
  await writeFile(file, "notes");
  await svc.state.session!.repo.createSource(
    pid,
    { projectIds: [pid], type: "report", title: { variants: [{ lang: "en", kind: "original", value: "Field notes" }] }, creators: [], identifiers: {}, caseAttributes: {}, availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [] },
    [{ path: file, role: "original", handling: "copy" }],
    { provenance: { captureMethod: "manual_upload", capturedAt: new Date().toISOString(), tool: { name: "t", version: "1" }, fileHashes: {}, legal: { status: "public" }, identifiable: false } },
  );
  return pid;
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr835-"));
  deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
  svc = await createService({ token: TOKEN, deps, logStream: new Writable({ write: (_c, _e, cb) => cb() }), logLevel: "error", worker: null });
  expect((await call("POST", "/libraries", { path: join(tmp, "Lib"), name: "Lib" })).status).toBe(200);
});
afterEach(async () => {
  const s = svc?.state.session;
  if (s?.index && !s.index.isOpen) s.index.reopen();
  if (s) s.indexStatus = undefined;
  await svc?.close();
  await rm(tmp, { recursive: true, force: true });
});

describe("FR-835: a search in the moment a rebuilt index is put in place", () => {
  it("the index handle closed while a rebuild runs: the rebuilding answer, not an error", async () => {
    const pid = await projectWithSource();
    const s = svc.state.session!;
    s.indexStatus = { state: "rebuilding", done: 3, total: 9 };
    s.index!.close();
    const r = await call("GET", `/projects/${pid}/sources?limit=100&text=notes`);
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json).toEqual({ total: 0, items: [], index: { state: "rebuilding", done: 3, total: 9 } });
  });

  it("the index open: the list answers as before", async () => {
    const pid = await projectWithSource();
    const r = await call("GET", `/projects/${pid}/sources?limit=100`);
    expect(r.status).toBe(200);
    expect(r.json.total).toBe(1);
    expect(r.json.items.map((i: { title: string }) => i.title)).toEqual(["Field notes"]);
    expect("index" in r.json).toBe(false);
  });

  it("a rebuild running with the index handle open: the items are listed, with the rebuilding status", async () => {
    const pid = await projectWithSource();
    svc.state.session!.indexStatus = { state: "rebuilding", done: 3, total: 9 };
    const r = await call("GET", `/projects/${pid}/sources?limit=100`);
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json.total).toBe(1);
    expect(r.json.items.map((i: { title: string }) => i.title)).toEqual(["Field notes"]);
    expect(r.json.index).toEqual({ state: "rebuilding", done: 3, total: 9 });
  });

  it("the index handle closed and no rebuild running: the answer is as before (an error)", async () => {
    const pid = await projectWithSource();
    svc.state.session!.index!.close();
    const r = await call("GET", `/projects/${pid}/sources?limit=100`);
    expect(r.status).toBe(500);
  });
});
