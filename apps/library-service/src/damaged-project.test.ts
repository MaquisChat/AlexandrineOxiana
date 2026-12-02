/**
 * FR-803 (R796): a library in which one project's record file (project.json) is damaged opens through the service; the
 * other project is listed, and the answer for the Library screen (the library's state) and for "Check library" carries
 * the warning `project-record-damaged` with the folder's name as its place (the researcher's own text, for the screen
 * only): never in the detail, never in a log line.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deviceDeps, type Deps } from "@ao/library";
import { createService, type LibraryService } from "./server.js";

const TOKEN = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const auth = { authorization: `Bearer ${TOKEN}`, origin: "http://tauri.localhost" };
const OPEN_GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
`;

let tmp: string;
let deps: Deps;
let svc: LibraryService | undefined;
const logged: string[] = [];

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-svc-damaged-project-"));
  deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
  logged.length = 0;
});
afterEach(async () => {
  await svc?.close();
  svc = undefined;
  await rm(tmp, { recursive: true, force: true });
});

async function call(r: { method?: "GET" | "POST"; url: string; body?: unknown }) {
  const res = await svc!.app.inject({ method: r.method ?? "GET", url: r.url, headers: { ...auth, ...(r.body !== undefined ? { "content-type": "application/json" } : {}) }, ...(r.body !== undefined ? { payload: JSON.stringify(r.body) } : {}) });
  let json: any;
  try {
    json = res.json();
  } catch {
    json = undefined;
  }
  return { status: res.statusCode, json, body: res.body };
}

describe("FR-803: a project whose project.json is damaged, as the service says it", () => {
  it("the library opens; the other project is listed; the Library screen's state and Check library's answer carry the warning with the folder's name as its place; the name is never in a detail or a log line", async () => {
    svc = await createService({ token: TOKEN, deps, worker: null, logStream: new Writable({ write: (c, _e, cb) => (logged.push(String(c)), cb()) }) });
    const path = join(tmp, "Lib");
    expect((await call({ method: "POST", url: "/libraries", body: { path, name: "Lib" } })).status).toBe(200);
    const good = await call({ method: "POST", url: "/projects", body: { name: "Good", governanceYaml: OPEN_GOV, encryption: { enabled: false } } });
    expect(good.status, good.body).toBe(200);
    const bad = await call({ method: "POST", url: "/projects", body: { name: "Ledger Ward 7", governanceYaml: OPEN_GOV, encryption: { enabled: false } } });
    expect(bad.status, bad.body).toBe(200);
    expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
    const record = join(path, "Projects", "Ledger Ward 7", "project.json");
    const raw = await readFile(record);
    await writeFile(record, raw.subarray(0, Math.floor(raw.length / 2)));

    const opened = await call({ method: "POST", url: "/libraries/open", body: { path } });
    expect(opened.status, opened.body).toBe(200);
    expect((await call({ url: "/projects" })).json.projects.map((p: { id: string }) => p.id)).toEqual([good.json.project.id]);

    const expected = { projectId: "*", kind: "project-record-damaged", place: "Ledger Ward 7" };
    const state = svc.state.libraryState() as { integrityWarnings: Array<Record<string, unknown>> };
    expect(state.integrityWarnings).toEqual([expect.objectContaining(expected)]);
    expect(String(state.integrityWarnings[0]!.detail)).not.toContain("Ledger");
    const check = await call({ url: "/libraries/integrity?sample=full" });
    expect(check.status, check.body).toBe(200);
    expect(check.json.integrityWarnings).toEqual([expect.objectContaining(expected)]);
    expect(check.json.report.errors).toEqual([]);
    expect(logged.join("")).not.toContain("Ledger");
  });
});
