/**
 * FR-842 (decision 40 a, R935 7), through the service: after "Destroy raw data" a kept transcript can still be edited and
 * saved as a new version (`POST …/sources/:sid/transcripts`), in a plain project and in an encrypted one. The new version
 * names the version edited as its parent, never the destroyed recording. Locked, the save is refused as before; an edit
 * of a version that was itself destroyed is refused as before.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SourceDraft } from "@ao/core";
import { deviceDeps, type Deps } from "@ao/library";
import { createService, type LibraryService } from "./server.js";

const TOKEN = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const auth = { authorization: `Bearer ${TOKEN}` };
const PASS = "correct horse battery staple";
const MARK = "Fr842kestrelwords";

// The rules of fieldwork-governance.test.ts: identifiable sources, a retention date long past.
const FIELD_GOV = `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
processing:
  metadata_lookup: []
captureMethods: [manual_upload]
retention:
  rawDataDestroyAfter: 2020-01-01
`;
const MACHINE_VTT = "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nWelcome to the harbour.\n";
const EDIT = `WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nWelcome to the harbour, ${MARK}.\n`;

let tmp: string;
let deps: Deps;
let svc: LibraryService;

type Inject = { method?: "GET" | "POST"; url: string; body?: unknown };
async function call(r: Inject) {
  const res = await svc.app.inject({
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

function draft(): SourceDraft {
  return {
    projectIds: [],
    type: "interview",
    title: { variants: [{ lang: "en", kind: "original", value: "Interview at the quay" }] },
    creators: [],
    identifiers: {},
    caseAttributes: {},
    availability: { status: "available" },
    collectionIds: [],
    tagIds: [],
    participantIds: [],
  };
}

/**
 * A project (encryption on: created with a passphrase, as fieldwork-governance.test.ts:554 and fr825-service-lock.test.ts:255
 * do; a new project is open), with an identifiable source holding a recording and its machine transcript (WebVTT and
 * segments file), stored before anything is destroyed.
 */
async function setUp(encrypted: boolean) {
  const r = await call({ method: "POST", url: "/projects", body: { name: encrypted ? "Sealed" : "Field", governanceYaml: FIELD_GOV, encryption: encrypted ? { enabled: true, passphrase: PASS } : { enabled: false } } });
  expect(r.status, r.body).toBe(200);
  const pid = r.json.project.id as string;
  const repo = svc.state.session!.repo;
  const audio = join(tmp, `talk-${Math.random().toString(36).slice(2)}.mp3`);
  await writeFile(audio, "RAW invented interview audio");
  const sf = await repo.createSource(pid, draft(), [{ path: audio, role: "original", handling: "copy" }], {
    provenance: { captureMethod: "manual_upload", capturedAt: new Date().toISOString(), tool: { name: "t", version: "0" }, fileHashes: {}, legal: { status: "consented" }, identifiable: true },
  });
  const R = sf.assets[0]!.id;
  const vtt = join(tmp, `transcript-${Math.random().toString(36).slice(2)}.vtt`);
  const json = join(tmp, `segments-${Math.random().toString(36).slice(2)}.json`);
  await writeFile(vtt, MACHINE_VTT);
  await writeFile(json, JSON.stringify([{ start: 0, end: 2, text: "Welcome to the harbour.", lang: "en", flags: [] }]));
  const derivation = { parents: [R], operation: "transcribe", provider: "faster-whisper", model: "small", ranAt: "local", params: { model: "small", detectedLanguages: ["en"] }, at: new Date().toISOString(), triggeredBy: "user" };
  const [M, J] = await repo.addDerivedAssets(pid, sf.source.id, [
    { fromPath: vtt, kind: "transcript", lang: "en", tool: "whisper-small", ext: "vtt", derivation },
    { fromPath: json, kind: "transcript", lang: "en", tool: "whisper-small", ext: "json", derivation },
  ]);
  return { pid, sid: sf.source.id, R, M: M!.id, J: J!.id, base: `/projects/${pid}/sources/${sf.source.id}/transcripts` };
}

const destroy = (pid: string, R: string, includeDerived = false) =>
  call({ method: "POST", url: `/projects/${pid}/retention/destroy`, body: { assetIds: [R], confirm: true, ...(includeDerived ? { includeDerived: true } : {}) } });

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-service-fr842-"));
  deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
  const logStream = new Writable({ write: (_c, _e, cb) => cb() });
  svc = await createService({ token: TOKEN, deps, logStream, worker: null });
  expect((await call({ method: "POST", url: "/libraries", body: { path: join(tmp, "Lib"), name: "Lib" } })).status).toBe(200);
});
afterEach(async () => {
  await svc?.close();
  await rm(tmp, { recursive: true, force: true });
});

describe("FR-842: saving an edit of a kept transcript after its recording was destroyed", () => {
  it("S1. after 'Destroy raw data', saving an edit of the kept transcript answers 200, the version is listed as edited by a person, and a second save on top of it answers 200", async () => {
    const s = await setUp(false);
    const d = await destroy(s.pid, s.R);
    expect(d.status, d.body).toBe(200);
    const saved = await call({ method: "POST", url: s.base, body: { format: "vtt", text: EDIT, basedOn: s.M } });
    expect(saved.status, saved.body).toBe(200);
    expect(saved.json.derivation).toMatchObject({ parents: [s.M], operation: "human-edit" });
    expect(saved.json.derivation.parents).toEqual([s.M]);
    const list = await call({ url: s.base });
    expect(list.json.versions.find((v: { id: string }) => v.id === saved.json.id)).toMatchObject({ origin: "human-edit" });
    const read = await call({ url: `${s.base}/${saved.json.id}` });
    expect(read.status, read.body).toBe(200);
    expect(read.json).toMatchObject({ origin: "human-edit", basedOn: s.M });
    expect(read.json.text).toContain(MARK);
    const found = await call({ url: `/projects/${s.pid}/sources?text=${MARK}` });
    expect(found.json.items.map((i: { id: string }) => i.id)).toEqual([s.sid]);
    const again = await call({ method: "POST", url: s.base, body: { format: "txt", text: `Again: ${MARK}`, basedOn: saved.json.id } });
    expect(again.status, again.body).toBe(200);
    expect(again.json.derivation.parents).toEqual([s.M]);
  });

  it("S2. the same save in an encrypted project answers 200 and is stored sealed", async () => {
    const s = await setUp(true);
    const d = await destroy(s.pid, s.R);
    expect(d.status, d.body).toBe(200);
    const saved = await call({ method: "POST", url: s.base, body: { format: "vtt", text: EDIT, basedOn: s.M } });
    expect(saved.status, saved.body).toBe(200);
    expect(saved.json.path).toMatch(/\.vtt\.enc$/);
    expect(saved.json.derivation.parents).toEqual([s.M]);
    expect((await call({ url: `${s.base}/${saved.json.id}` })).json.text).toContain(MARK);
  });

  it("S3. locked, the save answers 423 and stores nothing", async () => {
    const s = await setUp(true);
    expect((await destroy(s.pid, s.R)).status).toBe(200);
    expect((await call({ method: "POST", url: `/projects/${s.pid}/lock`, body: {} })).status).toBe(200);
    const saved = await call({ method: "POST", url: s.base, body: { format: "vtt", text: EDIT, basedOn: s.M } });
    expect(saved.status, saved.body).toBe(423);
    expect(saved.json.error.code).toBe("PROJECT_LOCKED");
    expect((await call({ method: "POST", url: `/projects/${s.pid}/unlock`, body: { secret: PASS } })).status).toBe(200);
    expect((await call({ url: s.base })).json.versions.map((v: { id: string }) => v.id).sort()).toEqual([s.M, s.J].sort());
  });

  it("S4. the texts destroyed too: saving an edit of the destroyed version answers 404 and stores nothing", async () => {
    const s = await setUp(false);
    const d = await destroy(s.pid, s.R, true);
    expect(d.status, d.body).toBe(200);
    for (const format of ["vtt", "txt"] as const) {
      const saved = await call({ method: "POST", url: s.base, body: { format, text: format === "vtt" ? EDIT : `Words ${MARK}`, basedOn: s.M } });
      expect(saved.status, saved.body).toBe(404);
      expect(saved.json.error.code).toBe("NOT_FOUND");
    }
    expect((await call({ url: s.base })).json.versions).toEqual([]);
  });

  it("S5. a crafted save that names the machine run's segments file after the destruction is stored as a person's edit of that file and names it", async () => {
    const s = await setUp(false);
    expect((await destroy(s.pid, s.R)).status).toBe(200);
    const saved = await call({ method: "POST", url: s.base, body: { format: "txt", text: `Words ${MARK}`, basedOn: s.J } });
    expect(saved.status, saved.body).toBe(200);
    expect(saved.json.derivation).toMatchObject({ parents: [s.J], operation: "human-edit", params: { basedOn: s.J } });
    expect(JSON.stringify(saved.json.derivation)).not.toContain(s.R);
  });
});
