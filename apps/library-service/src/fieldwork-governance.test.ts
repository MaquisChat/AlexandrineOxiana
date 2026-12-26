/**
 * Task 36 routes: fieldwork update, consent withdrawal and guarded delete (R97), consent and
 * protocol documents, and the retention list / raw-data destruction.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SourceDraft } from "@ao/core";
import { KeyRing, deviceDeps, openLibrary, openRepo, type Deps } from "@ao/library";
import { createService, type LibraryService } from "./server.js";
import { DESTROY_PLAN_RETRIES, retentionSeams } from "../../../packages/library/src/retention.js";

const TOKEN = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const auth = { authorization: `Bearer ${TOKEN}` };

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

let tmp: string;
let deps: Deps;
let svc: LibraryService;
let pid: string;
let pdf: string;

type Inject = { method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; url: string; body?: unknown };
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
    title: { variants: [{ lang: "en", kind: "original", value: "Interview with the harbour master" }] },
    creators: [],
    identifiers: {},
    caseAttributes: {},
    availability: { status: "available" },
    collectionIds: [],
    tagIds: [],
    participantIds: [],
  };
}

async function newSource(): Promise<{ sourceId: string; assetId: string }> {
  const repo = svc.state.session!.repo;
  const sf = await repo.createSource(pid, draft(), [{ path: pdf, role: "original", handling: "copy" }], {
    provenance: { captureMethod: "manual_upload", capturedAt: new Date().toISOString(), tool: { name: "t", version: "0" }, fileHashes: {}, legal: { status: "consented" }, identifiable: true },
  });
  return { sourceId: sf.source.id, assetId: sf.assets[0]!.id };
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-service-t36-"));
  deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
  const logStream = new Writable({ write: (_c, _e, cb) => cb() });
  svc = await createService({ token: TOKEN, deps, logStream, worker: null });
  expect((await call({ method: "POST", url: "/libraries", body: { path: join(tmp, "Lib"), name: "Lib" } })).status).toBe(200);
  const r = await call({ method: "POST", url: "/projects", body: { name: "Field", governanceYaml: FIELD_GOV, encryption: { enabled: false } } });
  expect(r.status, r.body).toBe(200);
  pid = r.json.project.id;
  pdf = join(tmp, "form.pdf");
  await writeFile(pdf, "%PDF-1.7\nsigned consent\n%%EOF\n");
});
afterEach(async () => {
  await svc?.close();
  await rm(tmp, { recursive: true, force: true });
});

describe("fieldwork PATCH / DELETE (R97)", () => {
  it("updates a participant, a session and a consent record", async () => {
    const p = (await call({ method: "POST", url: `/projects/${pid}/participants`, body: {} })).json;
    expect(p.code).toBe("P-001");
    const renamed = await call({ method: "PATCH", url: `/projects/${pid}/participants/${p.id}`, body: { code: "P-100" } });
    expect(renamed.status).toBe(400);
    expect(renamed.json.error.message).toMatch(/cannot be changed/);
    const up = await call({ method: "PATCH", url: `/projects/${pid}/participants/${p.id}`, body: { details: { name: "Rosa" } } });
    expect(up.status, up.body).toBe(200);
    expect(up.json).toMatchObject({ code: "P-001", details: { name: "Rosa" } });
    expect((await call({ method: "PATCH", url: `/projects/${pid}/participants/${p.id}`, body: { details: null } })).json.details).toBeUndefined();

    const s = (await call({ method: "POST", url: `/projects/${pid}/sessions`, body: { date: "2026-03-14", place: "Lima" } })).json;
    const su = await call({ method: "PATCH", url: `/projects/${pid}/sessions/${s.id}`, body: { place: null, participantIds: [p.id] } });
    expect(su.status, su.body).toBe(200);
    expect(su.json.place).toBeUndefined();
    expect(su.json.participantIds).toEqual([p.id]);

    const c = (await call({ method: "POST", url: `/projects/${pid}/consents`, body: { participantId: p.id, scope: "audio", date: "2026-03-14" } })).json;
    const cu = await call({ method: "PATCH", url: `/projects/${pid}/consents/${c.id}`, body: { scope: "audio and video", expires: "2027-03-14" } });
    expect(cu.status, cu.body).toBe(200);
    expect(cu.json).toMatchObject({ scope: "audio and video", expires: "2027-03-14" });
    expect((await call({ method: "PATCH", url: `/projects/${pid}/consents/${c.id}`, body: { scope: 7 } })).status).toBe(400);
    // The document is set only by attaching the signed form (R117 I3).
    expect((await call({ method: "PATCH", url: `/projects/${pid}/consents/${c.id}`, body: { documentAssetId: "0190f0f0-0000-7000-8000-0000000000aa" } })).status).toBe(400);
    expect((await call({ method: "PATCH", url: `/projects/${pid}/participants/0190f0f0-0000-7000-8000-000000000000`, body: { details: null } })).status).toBe(404);
  });

  it("withdraws a consent: the record is kept, linked sources are flagged for review, nothing is deleted", async () => {
    const p = (await call({ method: "POST", url: `/projects/${pid}/participants`, body: {} })).json;
    const c = (await call({ method: "POST", url: `/projects/${pid}/consents`, body: { participantId: p.id, scope: "audio", date: "2026-03-14" } })).json;
    const { sourceId } = await newSource();
    await svc.state.session!.repo.linkSourceToFieldwork(pid, sourceId, { participantIds: [p.id] });
    const w = await call({ method: "POST", url: `/projects/${pid}/consents/${c.id}/withdraw`, body: { reason: "phoned" } });
    expect(w.status, w.body).toBe(200);
    expect(w.json.flaggedSourceIds).toEqual([sourceId]);
    expect(w.json.consent.withdrawn.at).toEqual(expect.any(String));
    expect((await call({ url: `/projects/${pid}/sources/${sourceId}` })).status).toBe(200);
    expect((await call({ method: "POST", url: `/projects/${pid}/consents/${c.id}/withdraw`, body: {} })).status).toBe(400);
    expect((await call({ method: "DELETE", url: `/projects/${pid}/consents/${c.id}` })).status).toBe(405);
  });

  it("deletes a participant or session only when nothing links to it (409 otherwise)", async () => {
    const p = (await call({ method: "POST", url: `/projects/${pid}/participants`, body: {} })).json;
    await call({ method: "POST", url: `/projects/${pid}/consents`, body: { participantId: p.id, scope: "audio", date: "2026-03-14" } });
    const busy = await call({ method: "DELETE", url: `/projects/${pid}/participants/${p.id}` });
    expect(busy.status).toBe(409);
    // Mapped in one place (R117): the service's error mapping knows FieldworkInUseError.
    const { toApiError } = await import("./errors.js");
    const { FieldworkInUseError } = await import("@ao/library");
    expect(toApiError(new FieldworkInUseError("X", ["1 source"])).status).toBe(409);
    expect(busy.json.error.code).toBe("CONFLICT");
    expect(busy.json.error.message).toMatch(/consent record/);
    const free = (await call({ method: "POST", url: `/projects/${pid}/participants`, body: {} })).json;
    expect((await call({ method: "DELETE", url: `/projects/${pid}/participants/${free.id}` })).status).toBe(200);
    const s = (await call({ method: "POST", url: `/projects/${pid}/sessions`, body: { date: "2026-03-14" } })).json;
    const { sourceId } = await newSource();
    await svc.state.session!.repo.linkSourceToFieldwork(pid, sourceId, { sessionId: s.id });
    expect((await call({ method: "DELETE", url: `/projects/${pid}/sessions/${s.id}` })).status).toBe(409);
  });

  it("attaches a dropped consent document to a consent record", async () => {
    const p = (await call({ method: "POST", url: `/projects/${pid}/participants`, body: {} })).json;
    const c = (await call({ method: "POST", url: `/projects/${pid}/consents`, body: { participantId: p.id, scope: "audio", date: "2026-03-14" } })).json;
    const r = await call({ method: "POST", url: `/projects/${pid}/consents/${c.id}/document`, body: { path: pdf } });
    expect(r.status, r.body).toBe(200);
    expect(r.json.consent.documentAssetId).toBe(r.json.assetId);
    expect((await call({ method: "POST", url: `/projects/${pid}/consents/${c.id}/document`, body: { path: "relative.pdf" } })).status).toBe(400);
    expect((await call({ method: "PATCH", url: `/projects/${pid}/consents/${c.id}`, body: { documentAssetId: null } })).status).toBe(400);
    const off = await call({ method: "PATCH", url: `/projects/${pid}/consents/${c.id}`, body: { documentAssetId: null, detachReason: "wrong form" } });
    expect(off.status, off.body).toBe(200);
    expect(off.json.documentAssetId).toBeUndefined();
    // A detached form comes back only by an explicit re-attach (R119).
    const refused = await call({ method: "POST", url: `/projects/${pid}/consents/${c.id}/document`, body: { path: pdf } });
    expect(refused.status).toBe(400);
    // The UI tells this refusal apart by its reason, to offer an explicit re-attach.
    expect(refused.json.error.reason).toBe("detached-form");
    const back = await call({ method: "POST", url: `/projects/${pid}/consents/${c.id}/document`, body: { path: pdf, reattach: true } });
    expect(back.status, back.body).toBe(200);
    expect(back.json.consent.documentAssetId).toBe(r.json.assetId);
  });
});

describe("protocol documents (spec 6.3(9))", () => {
  it("adds dropped approval documents under <Project>/protocol/ and lists them", async () => {
    expect((await call({ url: `/projects/${pid}/protocol/documents` })).json.documents).toEqual([]);
    const r = await call({ method: "POST", url: `/projects/${pid}/protocol/documents`, body: { paths: [pdf, tmp] } });
    expect(r.status, r.body).toBe(200);
    expect(r.json.documents).toEqual([{ name: "form.pdf", bytes: expect.any(Number), encrypted: false }]);
    expect(r.json.results.map((x: { outcome: string }) => x.outcome)).toEqual(["added", "failed"]);
    expect(JSON.stringify(r.json.results)).not.toContain(tmp);
    const folder = svc.state.session!.repo.getProject(pid).folder;
    expect(await readFile(join(tmp, "Lib", folder, "protocol", "form.pdf"), "utf8")).toContain("signed consent");
    expect((await call({ url: `/projects/${pid}/protocol/documents` })).json.documents).toHaveLength(1);
    expect((await call({ method: "POST", url: `/projects/${pid}/protocol/documents`, body: { paths: ["form.pdf"] } })).status).toBe(400);
  });
});

describe("retention (spec 6.3(5))", () => {
  it("lists raw originals due for destruction and destroys them only with confirmation, returning the certificate", async () => {
    const { sourceId, assetId } = await newSource();
    const due = await call({ url: `/projects/${pid}/retention` });
    expect(due.status, due.body).toBe(200);
    expect(due.json).toMatchObject({ destroyAfter: "2020-01-01", due: [{ sourceId, assetIds: [assetId], title: "Interview with the harbour master" }] });
    expect((await call({ method: "POST", url: `/projects/${pid}/retention/destroy`, body: { assetIds: [assetId] } })).status).toBe(400);
    expect((await call({ method: "POST", url: `/projects/${pid}/retention/destroy`, body: { assetIds: ["0190f0f0-0000-7000-8000-000000000000"], confirm: true } })).status).toBe(400);
    const r = await call({ method: "POST", url: `/projects/${pid}/retention/destroy`, body: { assetIds: [assetId], confirm: true, by: "Somebody Else" } });
    expect(r.status, r.body).toBe(200);
    expect(r.json.certificate).toMatchObject({ kind: "destruction-certificate" });
    // Who destroyed it is the researcher this service runs as, never text the client sent (R117).
    expect(r.json.certificate.actor).not.toBe("Somebody Else");
    expect(r.json.certificateFile).toMatch(/^Projects\/.+\/retention\/destruction-.+\.json$/);
    expect(JSON.stringify(r.json)).not.toContain(tmp);
    expect((await call({ url: `/projects/${pid}/retention` })).json.due).toEqual([]);
  });

  it("FR-1065: another computer saved a later day and the older rules file came back: the later day is answered, and nothing is due", async () => {
    const { assetId } = await newSource();
    const root = join(tmp, "Lib");
    const rules = join(root, svc.state.session!.repo.getProject(pid).folder, "governance.yaml");
    const older = await readFile(rules, "utf8");
    expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
    const lib = await openLibrary(root, { ...deps, deviceId: "dev-B", appConfigDir: join(tmp, "config-B") });
    const repo = await openRepo(lib, new KeyRing(), {});
    const { sha256 } = await repo.getGovernance(pid);
    await repo.setGovernance(pid, older.replace("2020-01-01", "2999-01-01"), { baseSha256: sha256, reason: "agreed with the board" });
    await lib.close();
    await writeFile(rules, older);
    expect((await call({ method: "POST", url: "/libraries/open", body: { path: root } })).status).toBe(200);
    expect((await call({ url: `/projects/${pid}/retention` })).json).toMatchObject({ destroyAfter: "2999-01-01", due: [] });
    const r = await call({ method: "POST", url: `/projects/${pid}/retention/destroy`, body: { assetIds: [assetId], confirm: true } });
    expect(r.status, r.body).toBe(400);
  });

  it("FR-832: a plan made stale on every attempt (a derived file stored each time) answers the generic 500 and destroys nothing", async () => {
    const { sourceId, assetId } = await newSource();
    const repo = svc.state.session!.repo;
    const text = join(tmp, "late.txt");
    await writeFile(text, "late words");
    let attempts = 0;
    retentionSeams.betweenPlanAndChange = async () => {
      attempts++;
      await repo.addDerivedAssets(pid, sourceId, [
        { fromPath: text, kind: "ocr-text", tool: "t", ext: "txt", derivation: { parents: [assetId], operation: "ocr", provider: "t", ranAt: "local", params: {}, at: new Date().toISOString(), triggeredBy: "t" } },
      ]);
    };
    let r;
    try {
      r = await call({ method: "POST", url: `/projects/${pid}/retention/destroy`, body: { assetIds: [assetId], confirm: true, includeDerived: true } });
    } finally {
      retentionSeams.betweenPlanAndChange = undefined;
    }
    expect(attempts).toBe(DESTROY_PLAN_RETRIES + 1);
    expect(r.status, r.body).toBe(500);
    expect(r.json.error).toEqual({ code: "INTERNAL", message: "Something went wrong. Nothing was changed by this request unless it says otherwise." });
    expect((await call({ url: `/projects/${pid}/retention` })).json.due).toMatchObject([{ sourceId, assetIds: [assetId] }]);
    expect((await call({ url: `/projects/${pid}/retention/certificates` })).json.certificates).toEqual([]);
  });

  it("R147: the certificate is shown as written, with its amendments and the resulting status, at the destruction and afterwards", async () => {
    const { assetId } = await newSource();
    const b = await call({ method: "POST", url: `/projects/${pid}/backups` });
    expect(b.status, b.body).toBe(200);
    const held = `Backups/${b.json.backup.file as string}`;
    const r = await call({ method: "POST", url: `/projects/${pid}/retention/destroy`, body: { assetIds: [assetId], confirm: true } });
    expect(r.status, r.body).toBe(200);
    // As written at the destruction (and never rewritten): the backup that held the file, still to be removed.
    expect(r.json.original.backups).toEqual({ status: "pending", containing: [held], deleted: [] });
    // What happened then is an amendment beside it; the certificate is presented with the result.
    expect(r.json.status).toBe("deleted");
    expect(r.json.certificate.backups).toMatchObject({ status: "deleted", containing: [held], deleted: [held] });
    expect(r.json.amendments).toEqual([
      {
        file: expect.stringMatching(/^Projects\/.+\/retention\/destruction-.+\.amendment-1\.json$/),
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
        verified: true,
        content: expect.objectContaining({ kind: "destruction-certificate-amendment", number: 1 }),
      },
    ]);
    expect(JSON.parse(await readFile(join(tmp, "Lib", r.json.certificateFile), "utf8"))).toEqual(r.json.original);
    const list = await call({ url: `/projects/${pid}/retention/certificates` });
    expect(list.status, list.body).toBe(200);
    expect(list.json.certificates).toEqual([
      { certificateFile: r.json.certificateFile, certificateSha256: expect.stringMatching(/^[0-9a-f]{64}$/), verified: true, original: r.json.original, certificate: r.json.certificate, amendments: r.json.amendments, status: "deleted", outstanding: [] },
    ]);
    expect(list.body).not.toContain(tmp);
  });

  it("FR-833: after a destruction with derived files, the search route no longer finds the source by the destroyed text's words", async () => {
    const { sourceId, assetId } = await newSource();
    const ocr = join(tmp, "ocr.txt");
    await writeFile(ocr, "the gravelmoth ledger of the harbour");
    await svc.state.session!.repo.addDerivedAsset(pid, sourceId, {
      fromPath: ocr, kind: "ocr-text", tool: "t", ext: "txt",
      derivation: { parents: [assetId], operation: "ocr", provider: "local", ranAt: "local", params: {}, at: new Date().toISOString(), triggeredBy: "tester" },
    });
    const before = await call({ url: `/projects/${pid}/sources?text=gravelmoth` });
    expect(before.status, before.body).toBe(200);
    expect(before.json.items.map((i: { id: string }) => i.id)).toEqual([sourceId]);
    const r = await call({ method: "POST", url: `/projects/${pid}/retention/destroy`, body: { assetIds: [assetId], confirm: true, includeDerived: true } });
    expect(r.status, r.body).toBe(200);
    const after = await call({ url: `/projects/${pid}/sources?text=gravelmoth` });
    expect(after.status, after.body).toBe(200);
    expect(after.json).toMatchObject({ total: 0, items: [] });
    // The source itself is still there, found by its title.
    expect((await call({ url: `/projects/${pid}/sources?text=harbour%20master` })).json.items.map((i: { id: string }) => i.id)).toEqual([sourceId]);
  });

  it("the project's time zone (R93): GET retention shows it (null: UTC); PUT /time-zone sets a real zone or clears it", async () => {
    expect((await call({ url: `/projects/${pid}/retention` })).json.timeZone).toBeNull();
    const r = await call({ method: "PUT", url: `/projects/${pid}/time-zone`, body: { timeZone: "asia/tokyo" } });
    expect(r.status, r.body).toBe(200);
    expect(r.json).toEqual({ timeZone: "Asia/Tokyo" });
    expect((await call({ url: `/projects/${pid}/retention` })).json.timeZone).toBe("Asia/Tokyo");
    expect(svc.state.session!.repo.getProject(pid).timeZone).toBe("Asia/Tokyo");
    for (const timeZone of ["Mars/Olympus", "+05:00", "", 7, ["UTC"], "x".repeat(300)]) {
      const bad = await call({ method: "PUT", url: `/projects/${pid}/time-zone`, body: { timeZone } });
      expect(bad.status, JSON.stringify(timeZone)).toBe(400);
      expect(bad.json.error.code).toBe("VALIDATION");
    }
    expect((await call({ method: "PUT", url: `/projects/${pid}/time-zone`, body: {} })).status).toBe(400);
    expect(svc.state.session!.repo.getProject(pid).timeZone).toBe("Asia/Tokyo");
    const cleared = await call({ method: "PUT", url: `/projects/${pid}/time-zone`, body: { timeZone: null } });
    expect(cleared.json).toEqual({ timeZone: null });
    expect((await call({ url: `/projects/${pid}/retention` })).json.timeZone).toBeNull();
  });

  it("FR-807, decision 37 (c): the consents' read carries no time zone (a withdrawal is dated in UTC, saying so)", async () => {
    await call({ method: "PUT", url: `/projects/${pid}/time-zone`, body: { timeZone: "Pacific/Auckland" } });
    expect((await call({ url: `/projects/${pid}/consents` })).json).toEqual({ consents: [], complete: true });
    expect((await call({ url: `/projects/${pid}/sessions` })).json).toEqual({ sessions: [], complete: true });
  });

  it("FR-808: the rules' read says the project's time zone (null: none), so the capture card reads today in it", async () => {
    const before = (await call({ url: `/projects/${pid}/governance` })).json;
    expect(before.timeZone).toBeNull();
    await call({ method: "PUT", url: `/projects/${pid}/time-zone`, body: { timeZone: "Pacific/Auckland" } });
    const after = (await call({ url: `/projects/${pid}/governance` })).json;
    expect(after.timeZone).toBe("Pacific/Auckland");
    // The rest of the answer is as it was.
    const { timeZone: _a, ...restBefore } = before;
    const { timeZone: _b, ...restAfter } = after;
    expect(restAfter).toEqual(restBefore);
    expect(Object.keys(restAfter).sort()).toEqual(["issues", "libraryId", "notes", "pictureCommentsApproved", "readable", "sha256", "unmet", "violations", "warnings", "yaml"]);
  });
});

describe("researcher name (device setting, R84/R117 carry-over)", () => {
  it("GET/PUT /settings/researcher keeps a display name on this device; invalid names are refused", async () => {
    expect((await call({ url: "/settings/researcher" })).json).toEqual({ name: null });
    for (const name of ["", "   ", "a".repeat(201), "Ana‮Souza", "Ana\nSouza", 7, "\ud800", "Ana\udc00"]) {
      expect((await call({ method: "PUT", url: "/settings/researcher", body: { name } })).status, JSON.stringify(name)).toBe(400);
    }
    const put = await call({ method: "PUT", url: "/settings/researcher", body: { name: "  Ana Souza " } });
    expect(put.status, put.body).toBe(200);
    expect(put.json).toEqual({ name: "Ana Souza" });
    expect((await call({ url: "/settings/researcher" })).json).toEqual({ name: "Ana Souza" });
    expect(JSON.parse(await readFile(join(tmp, "config", "researcher.json"), "utf8"))).toEqual({ name: "Ana Souza" });
    expect((await call({ method: "PUT", url: "/settings/researcher", body: { name: null } })).json).toEqual({ name: null });
  });

  it("the destruction certificate names the researcher from the setting (still never from the request)", async () => {
    await call({ method: "PUT", url: "/settings/researcher", body: { name: "Ana Souza" } });
    const { assetId } = await newSource();
    const r = await call({ method: "POST", url: `/projects/${pid}/retention/destroy`, body: { assetIds: [assetId], confirm: true, by: "Somebody Else" } });
    expect(r.status, r.body).toBe(200);
    expect(r.json.certificate.actor).toBe("Ana Souza");
    expect(JSON.stringify(r.json.certificate)).not.toContain("Somebody Else");
  });

  it("a device import without a researcher name in its options uses the setting as the photographer", async () => {
    const { mkdir } = await import("node:fs/promises");
    await call({ method: "PUT", url: "/settings/researcher", body: { name: "Ana Souza" } });
    const dir = join(tmp, "DCIM");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "note.txt"), "x");
    const dev = await call({ method: "POST", url: "/projects", body: { name: "Device", governanceYaml: FIELD_GOV.replace("captureMethods: [manual_upload]", "captureMethods: [manual_upload, device_import]"), encryption: { enabled: false } } });
    expect(dev.status, dev.body).toBe(200);
    const devPid = dev.json.project.id as string;
    const r = await call({ method: "POST", url: `/projects/${devPid}/device-import`, body: { dir } });
    expect(r.status, r.body).toBe(200);
    await svc.state.idle();
    const folder = svc.state.session!.repo.getProject(devPid).folder;
    const { readdir } = await import("node:fs/promises");
    const batches = (await readdir(join(tmp, "Lib", folder, "imports"))).sort();
    const rec = JSON.parse(await readFile(join(tmp, "Lib", folder, "imports", batches.at(-1)!, "batch.json"), "utf8"));
    expect(rec.adapterOptions).toEqual({ researcherName: "Ana Souza" });
  });

  it("41a M6: a researcher name given for one device import is checked like the setting (400, nothing imported)", async () => {
    const { mkdir } = await import("node:fs/promises");
    const dir = join(tmp, "DCIM2");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "note.txt"), "x");
    const dev = await call({ method: "POST", url: "/projects", body: { name: "Device2", governanceYaml: FIELD_GOV.replace("captureMethods: [manual_upload]", "captureMethods: [manual_upload, device_import]"), encryption: { enabled: false } } });
    const devPid = dev.json.project.id as string;
    for (const researcherName of ["Ana‮Souza", "Ana\nSouza", "\ud800", "a".repeat(201)]) {
      const r = await call({ method: "POST", url: `/projects/${devPid}/device-import`, body: { dir, options: { researcherName } } });
      expect(r.status, JSON.stringify(researcherName)).toBe(400);
    }
  });
});

describe("Task 46b fix round 1 (R172): consent withdrawal and the library row's needsReview", () => {
  const badge = async (sid: string) => ((await call({ url: `/projects/${pid}/sources?limit=500` })).json.items as Array<{ id: string; needsReview: boolean }>).find((r) => r.id === sid)?.needsReview;
  const pending = (sid: string) =>
    svc.state.session!.index!.db.prepare("SELECT id, kind FROM review_items WHERE project_id = ? AND source_id = ? AND status = 'pending' ORDER BY kind").all(pid, sid) as Array<{ id: string; kind: string }>;
  const withdrawFor = async (sourceId: string) => {
    const p = (await call({ method: "POST", url: `/projects/${pid}/participants`, body: {} })).json;
    const c = (await call({ method: "POST", url: `/projects/${pid}/consents`, body: { participantId: p.id, scope: "audio", date: "2026-03-14" } })).json;
    await svc.state.session!.repo.linkSourceToFieldwork(pid, sourceId, { participantIds: [p.id] });
    const w = await call({ method: "POST", url: `/projects/${pid}/consents/${c.id}/withdraw`, body: { reason: "phoned" } });
    expect(w.status, w.body).toBe(200);
    expect(w.json.flaggedSourceIds).toEqual([sourceId]);
  };

  it("a source flagged by a consent withdrawal carries the badge", async () => {
    const { sourceId } = await newSource();
    expect(await badge(sourceId)).toBe(false);
    await withdrawFor(sourceId);
    expect(pending(sourceId).map((e) => e.kind)).toEqual(["verification"]);
    expect(await badge(sourceId)).toBe(true);
  });

  it("a source with two pending entries keeps the badge until both are decided: deciding its import entry leaves the withdrawal's", async () => {
    const att = await call({ method: "POST", url: `/projects/${pid}/attach`, body: { paths: [pdf] } });
    expect(att.status, att.body).toBe(200);
    expect(att.json.items[0].outcome).toBe("needs-review");
    const sourceId = att.json.items[0].sourceId as string;
    await withdrawFor(sourceId);
    const two = pending(sourceId);
    expect(two.map((e) => e.kind)).toEqual(["import", "verification"]);
    expect(await badge(sourceId)).toBe(true);
    const d = await call({ method: "POST", url: `/review/${two[0]!.id}/decide`, body: { projectId: pid, decision: { action: "accept" } } });
    expect(d.status, d.body).toBe(200);
    expect(pending(sourceId).map((e) => e.kind)).toEqual(["verification"]);
    expect(await badge(sourceId)).toBe(true);
  });
});

describe("attach takes only absolute paths (R379, WB5 M3)", () => {
  it("a relative path or one holding a NUL is refused before anything is read; an absolute path works as before", async () => {
    const sources = async () => JSON.stringify((await call({ url: `/projects/${pid}/sources` })).json);
    const before = await sources();
    // "package.json" exists in the folder the tests run from: read relative to it, it would be attached or sniffed.
    for (const paths of [["package.json"], ["../../etc/hosts"], [`${pdf}\0.pdf`], [pdf, "form.pdf"]]) {
      const r = await call({ method: "POST", url: `/projects/${pid}/attach`, body: { paths } });
      expect(r.status, JSON.stringify(paths)).toBe(400);
      expect(r.json.error).toMatchObject({ code: expect.any(String), message: '"paths" must be absolute paths.' });
      expect(r.json.items).toBeUndefined();
    }
    expect(await sources()).toBe(before);
    const ok = await call({ method: "POST", url: `/projects/${pid}/attach`, body: { paths: [pdf] } });
    expect(ok.status, ok.body).toBe(200);
    expect(ok.json.items).toHaveLength(1);
  });
});

describe("every route that takes a path takes only an absolute path of this computer, without a NUL (R391 g, review M7)", () => {
  // On macOS and Linux a Windows drive path or a network path is a relative name, read from the service's folder.
  const FOREIGN = ["C:\\Windows\\win.ini", "c:/x.pdf", "\\\\server\\share\\package.json", "package.json", "/tmp/x\0.pdf"];
  // R415 f (review 2 M5): these requests run from the test's temporary folder, never the repository's,
  // so that a missing guard fails here without writing anything into the repository. Each foreign name
  // exists there as a file, so that without the guard it would be read (and the test would fail).
  let here: string;
  beforeEach(async () => {
    here = process.cwd();
    process.chdir(tmp);
    for (const p of FOREIGN.slice(0, 4)) {
      await mkdir(dirname(join(tmp, p)), { recursive: true });
      await writeFile(join(tmp, p), "{}");
    }
  });
  afterEach(() => {
    process.chdir(here);
  });
  const refused = async (method: "POST", url: string, body: (p: string) => unknown, message: string) => {
    for (const p of FOREIGN) {
      const r = await call({ method, url, body: body(p) });
      expect(r.status, `${url} ${JSON.stringify(p)}: ${r.body}`).toBe(400);
      expect(r.json.error.message, url).toBe(message);
    }
  };

  it("the review's probe: attach refuses a Windows drive path and a network path", async () => {
    const sources = async () => JSON.stringify((await call({ url: `/projects/${pid}/sources` })).json);
    const before = await sources();
    await refused("POST", `/projects/${pid}/attach`, (p) => ({ paths: [p] }), '"paths" must be absolute paths.');
    expect(await sources()).toBe(before);
  });
  it("protocol documents", async () => {
    await refused("POST", `/projects/${pid}/protocol/documents`, (p) => ({ paths: [p] }), '"paths" must be absolute paths.');
  });
  it("a consent form's document", async () => {
    await refused("POST", `/projects/${pid}/consents/nope/document`, (p) => ({ path: p }), '"path" must be an absolute path.');
  });
  it("an import's dry run and import: the source's path, Zotero's data folder and the approved outside folders and files", async () => {
    for (const url of [`/projects/${pid}/import/dry-run`, `/projects/${pid}/import`]) {
      await refused("POST", url, (p) => ({ adapter: { kind: "folder", path: p } }), "The import path must be absolute.");
      await refused("POST", url, (p) => ({ adapter: { kind: "zotero-local", dataDir: p } }), "The import path must be absolute.");
    }
    const dry = `/projects/${pid}/import/dry-run`;
    await refused("POST", dry, (p) => ({ adapter: { kind: "folder", path: tmp }, approveOutside: { folders: [p] } }), '"approveOutside" must hold absolute paths.');
    await refused("POST", dry, (p) => ({ adapter: { kind: "folder", path: tmp }, approveOutside: { files: [p] } }), '"approveOutside" must hold absolute paths.');
    for (const k of ["folders", "files", "rememberFolders"]) {
      await refused("POST", `/projects/${pid}/import`, (p) => ({ adapter: { kind: "folder", path: tmp }, options: { approveOutside: { [k]: [p] } } }), '"approveOutside" must hold absolute paths.');
    }
  });
  it("a device import", async () => {
    await refused("POST", `/projects/${pid}/device-import`, (p) => ({ dir: p }), '"dir" must be an absolute path.');
  });
  it("a bibliography and a reference-manager export written to a file", async () => {
    await refused("POST", "/bibliography", (p) => ({ projectId: pid, selection: { sourceIds: [] }, style: "apa", format: "text", dest: p }), '"dest" must be an absolute path.');
    await refused("POST", "/export/refman", (p) => ({ projectId: pid, format: "ris", outputPath: p }), '"outputPath" must be an absolute path.');
  });
  it("a font file", async () => {
    await refused("POST", "/settings/fonts", (p) => ({ path: p }), "The font file's path must be absolute.");
  });
  it("the library's own routes: create, open, reconnect, locate, move", async () => {
    await refused("POST", "/libraries/locate", (p) => ({ libraryId: "01a1e8a5-0d25-7e36-b73e-746115174e82", roots: [p] }), '"roots" must be absolute paths.');
    await refused("POST", "/libraries/move/plan", (p) => ({ dest: p }), '"dest" must be an absolute path.');
    await refused("POST", "/libraries/move", (p) => ({ dest: p }), '"dest" must be an absolute path.');
    await refused("POST", "/libraries/reconnect", (p) => ({ path: p }), '"path" must be an absolute path.');
    await refused("POST", "/libraries/open", (p) => ({ path: p }), '"path" must be an absolute path.');
    await refused("POST", "/libraries", (p) => ({ path: p, name: "x" }), '"path" must be an absolute path.');
  });
});

describe("R773 (FR-689): the formatted bibliography and 'copy as citation' say the true reason", () => {
  it("no name recorded in the project: its own sentence; a participant truly without a code: the existing one", async () => {
    const { toApiError } = await import("./errors.js");
    const { ParticipantCodeMissingError } = await import("@ao/core");
    const noNames = toApiError(new ParticipantCodeMissingError("no-names"));
    expect([noNames.status, noNames.code, noNames.message]).toEqual([
      409,
      "CONFLICT",
      "A participant in these sources has no name recorded in this project yet, so the app cannot tell which names to replace, and they cannot be cited.",
    ]);
    for (const err of [new ParticipantCodeMissingError("no-code"), new ParticipantCodeMissingError()]) {
      const e = toApiError(err);
      expect([e.status, e.code, e.message]).toEqual([409, "CONFLICT", "A participant in these sources has no participant code yet, so they cannot be cited."]);
    }
  });

  it("FR-804: a project that is not encrypted keeps no list of names: its own sentence, for the bibliography and the copy alike", async () => {
    const { toApiError } = await import("./errors.js");
    const { ParticipantCodeMissingError } = await import("@ao/core");
    const noList = toApiError(new ParticipantCodeMissingError("no-list"));
    expect([noList.status, noList.code, noList.message]).toEqual([
      409,
      "CONFLICT",
      "These sources involve a participant, and this project keeps no list of participants' names, so the app cannot tell which names to replace, and they cannot be cited.",
    ]);
  });

  it("FR-804: through the routes, an unencrypted project's bibliography and copy say there is no list; an encrypted one with no name recorded keeps its sentence", async () => {
    const NO_LIST = "These sources involve a participant, and this project keeps no list of participants' names, so the app cannot tell which names to replace, and they cannot be cited.";
    const NO_NAMES = "A participant in these sources has no name recorded in this project yet, so the app cannot tell which names to replace, and they cannot be cited.";
    const linked = async (projectId: string) => {
      const part = (await call({ method: "POST", url: `/projects/${projectId}/participants`, body: {} })).json;
      const repo = svc.state.session!.repo;
      const sf = await repo.createSource(projectId, { ...draft(), creators: [{ family: "Doe", given: "Ira", role: "interviewer" }] }, [], {
        provenance: { captureMethod: "manual_upload", capturedAt: new Date().toISOString(), tool: { name: "t", version: "0" }, fileHashes: {}, legal: { status: "consented" }, identifiable: false },
      });
      await repo.linkSourceToFieldwork(projectId, sf.source.id, { participantIds: [part.id] });
      return sf.source.id;
    };
    const refusals = async (projectId: string, sourceId: string) =>
      Promise.all([
        call({ method: "POST", url: "/bibliography", body: { projectId, selection: { sourceIds: [sourceId] }, style: "apa", format: "text" } }),
        call({ method: "POST", url: "/cite", body: { projectId, refs: [{ sourceId }], style: "apa", format: "text" } }),
      ]).then((rs) => rs.map((r) => (r.status === 200 ? [r.status, r.body] : [r.status, r.json?.error?.code, r.json?.error?.message])));
    // The project made in beforeEach is not encrypted: it keeps no list of names.
    expect(await refusals(pid, await linked(pid))).toEqual([
      [409, "CONFLICT", NO_LIST],
      [409, "CONFLICT", NO_LIST],
    ]);
    const enc = await call({ method: "POST", url: "/projects", body: { name: "Sealed", governanceYaml: FIELD_GOV, encryption: { enabled: true, passphrase: "correct horse battery" } } });
    expect(enc.status, enc.body).toBe(200);
    const eid = enc.json.project.id as string;
    expect(await refusals(eid, await linked(eid))).toEqual([
      [409, "CONFLICT", NO_NAMES],
      [409, "CONFLICT", NO_NAMES],
    ]);
  });
});

describe("FR-677: the participants' list says the likely pairs; nothing is merged", () => {
  it("two participants whose names differ only in accents are a pair, with both codes and names; one who merely shares a first name is not", async () => {
    const a = (await call({ method: "POST", url: `/projects/${pid}/participants`, body: { details: { fullName: "Lucía Fernández" } } })).json;
    const b = (await call({ method: "POST", url: `/projects/${pid}/participants`, body: { details: { fullName: "Lucia Fernandez" } } })).json;
    await call({ method: "POST", url: `/projects/${pid}/participants`, body: { details: { fullName: "Lucía Gómez" } } });
    const r = await call({ url: `/projects/${pid}/participants` });
    expect(r.status, r.body).toBe(200);
    // R773 (I3): each pair is two codes and nothing else (no name, no key of the pseudonym map).
    expect(r.json.likelyPairs).toEqual([[a.code, b.code]]);
    expect(JSON.stringify(r.json.likelyPairs)).not.toContain("Luc");
    expect(r.json.participants).toHaveLength(3);
    // Sessions and consents carry no such field.
    expect((await call({ url: `/projects/${pid}/sessions` })).json.likelyPairs).toBeUndefined();
  });

  it("an encrypted project, locked: no pair is said (nothing identifying is handed out)", async () => {
    // R773 (Minor 1): the participants are made through sources, so the pseudonym map holds their names and the pairs
    // come from it: computing them while locked (without the route's guard) would read the map and fail this test.
    const gov = FIELD_GOV.replace("pseudonymizeFileNames: false", "pseudonymizeFileNames: true");
    const enc = await call({ method: "POST", url: "/projects", body: { name: "Enc", governanceYaml: gov, encryption: { enabled: true, passphrase: "correct horse battery staple" } } });
    expect(enc.status, enc.body).toBe(200);
    const eid = enc.json.project.id as string;
    const repo = svc.state.session!.repo;
    for (const [given, family] of [["Lucía", "Fernández"], ["Lucia", "Fernandez"]] as const) {
      await repo.createSource(eid, { ...draft(), creators: [{ role: "interviewee", given, family }] }, [], {
        provenance: { captureMethod: "manual_upload", capturedAt: new Date().toISOString(), tool: { name: "t", version: "0" }, fileHashes: {}, legal: { status: "consented" }, identifiable: true },
      });
    }
    const open = (await call({ url: `/projects/${eid}/participants` })).json;
    expect(open.participants.map((x: { code: string }) => x.code)).toEqual(["P-001", "P-002"]);
    expect(open.participants.every((x: { details?: Record<string, string> }) => Object.keys(x.details ?? {}).length === 0)).toBe(true);
    expect(open.likelyPairs).toEqual([["P-001", "P-002"]]);
    expect((await call({ method: "POST", url: `/projects/${eid}/lock`, body: {} })).status).toBe(200);
    const locked = await call({ url: `/projects/${eid}/participants` });
    expect(locked.status, locked.body).toBe(200);
    expect(locked.json.complete).toBe(false);
    expect(locked.json.likelyPairs).toEqual([]);
    expect(locked.body).not.toContain("Fern");
  });
});
