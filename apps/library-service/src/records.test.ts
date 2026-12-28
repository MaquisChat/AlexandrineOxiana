/**
 * What the transcript and verification screens read (Task 34a c, d): transcript versions as
 * segments (machine and human-edited), and source records carrying each field's evidence and
 * verification in a shape the UI renders without knowing the library's internals, with no
 * absolute path in them (R132).
 */
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { CONFIRMABLE_IDENTIFIERS, deviceDeps, type Deps } from "@ao/library";
import { CONFIRMABLE_IDENTIFIER_KEYS, type FieldConfirmRequest, type FieldReview, type SourceRecordExtras, type TranscriptListResponse, type TranscriptResponse } from "@ao/shared";
import { buildPdf } from "../../../tests/fixtures/generate.mjs";
import { createService, type LibraryService } from "./server.js";
import { SOURCE_REACH_MS } from "./routes/sources.js";

/** R488 b: a stand-in for the Missing files rule's file-system call, set by a test (else the real one). */
const reach = vi.hoisted(() => ({ standIn: undefined as undefined | ((root: string, rel: string) => Promise<boolean>), calls: 0 }));
vi.mock("@ao/library", async (importOriginal) => {
  const real = await importOriginal<typeof import("@ao/library")>();
  return {
    ...real,
    missingAt: (root: string, rel: string) => {
      reach.calls++;
      return reach.standIn ? reach.standIn(root, rel) : real.missingAt(root, rel);
    },
  };
});

const TOKEN = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const auth = { authorization: `Bearer ${TOKEN}` };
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

async function call(r: { method?: "GET" | "POST" | "PATCH" | "PUT"; url: string; body?: unknown }) {
  const res = await svc.app.inject({
    method: r.method ?? "GET",
    url: r.url,
    headers: { ...auth, ...(r.body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(r.body !== undefined ? { payload: JSON.stringify(r.body) } : {}),
  });
  return { status: res.statusCode, json: res.json() as any, body: res.body };
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-records-"));
  deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
  svc = await createService({ token: TOKEN, deps, worker: null, logStream: new Writable({ write: (_c, _e, cb) => cb() }) });
  expect((await call({ method: "POST", url: "/libraries", body: { path: join(tmp, "Lib"), name: "Lib" } })).status).toBe(200);
});
afterEach(async () => {
  vi.useRealTimers();
  reach.standIn = undefined;
  reach.calls = 0;
  await svc.close();
  await rm(tmp, { recursive: true, force: true });
});

async function project(): Promise<string> {
  const r = await call({ method: "POST", url: "/projects", body: { name: "Study", governanceYaml: OPEN_GOV, encryption: { enabled: false } } });
  return r.json.project.id;
}

async function file(name: string, data: Buffer | string): Promise<string> {
  const dir = join(tmp, "in", Math.random().toString(36).slice(2));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, name), data);
  return join(dir, name);
}

describe("transcripts as segments (Task 34a c)", () => {
  it("a human-edited version: segments with start, end, language, text and flags null; the existing fields kept", async () => {
    const pid = await project();
    const repo = svc.state.session!.repo;
    const sf = await repo.createSource(
      pid,
      { projectIds: [pid], type: "audio", title: { variants: [{ lang: "en", kind: "original", value: "Talk" }] }, creators: [], identifiers: {}, caseAttributes: {}, availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [] },
      [{ path: await file("talk.mp3", Buffer.alloc(32, 1)), role: "original", handling: "copy" }],
      { provenance: { captureMethod: "manual_upload", capturedAt: new Date().toISOString(), tool: { name: "t", version: "1" }, fileHashes: {}, legal: { status: "public" }, identifiable: false } },
    );
    const sid = sf.source.id;
    const vtt = "WEBVTT\n\n00:00.000 --> 00:01.500\nOlá\n\n00:01.500 --> 00:03.000\nTudo bem?\n";
    const saved = await call({ method: "POST", url: `/projects/${pid}/sources/${sid}/transcripts`, body: { text: vtt, format: "vtt", lang: "pt" } });
    expect(saved.status, saved.body).toBe(200);
    const list = (await call({ url: `/projects/${pid}/sources/${sid}/transcripts` })).json as TranscriptListResponse;
    expect(list.versions).toHaveLength(1);
    expect(list.versions[0]).toMatchObject({ id: saved.json.id, origin: "human-edit", format: "vtt", tool: "researcher" });
    expect(list.versions[0]!.path.startsWith("/")).toBe(false);
    const t = (await call({ url: `/projects/${pid}/sources/${sid}/transcripts/${saved.json.id}` })).json as TranscriptResponse;
    expect(t).toMatchObject({ id: saved.json.id, text: vtt, format: "vtt", origin: "human-edit", timed: true, flagsStored: true });
    // Task 62: saved without a base, every segment is the person's own (not checked).
    expect(t.segments).toEqual([
      { start: 0, end: 1.5, lang: "pt", text: "Olá", flags: null, edit: "added" },
      { start: 1.5, end: 3, lang: "pt", text: "Tudo bem?", flags: null, edit: "added" },
    ]);
    const txt = await call({ method: "POST", url: `/projects/${pid}/sources/${sid}/transcripts`, body: { text: "Olá. Tudo bem?", format: "txt" } });
    expect((await call({ url: `/projects/${pid}/sources/${sid}/transcripts/${txt.json.id}` })).json).toMatchObject({ timed: false, segments: [], text: "Olá. Tudo bem?" });
    expect((await call({ url: `/projects/${pid}/sources/${sid}/transcripts/01ZZZZZZZZZZZZZZZZZZZZZZZZ` })).status).toBe(404);
  });
});

describe("FR-824: saving an edited transcript in a locked encrypted project", () => {
  it("is refused as locked (423 PROJECT_LOCKED), as it was; nothing of the text is written", async () => {
    const r = await call({ method: "POST", url: "/projects", body: { name: "Sealed", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "correct horse battery staple" } } });
    expect(r.status, r.body).toBe(200);
    const pid = r.json.project.id as string;
    const repo = svc.state.session!.repo;
    const sf = await repo.createSource(
      pid,
      { projectIds: [pid], type: "audio", title: { variants: [{ lang: "en", kind: "original", value: "Talk" }] }, creators: [], identifiers: {}, caseAttributes: {}, availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [] },
      [{ path: await file("talk.mp3", Buffer.alloc(32, 1)), role: "original", handling: "copy" }],
      { provenance: { captureMethod: "manual_upload", capturedAt: new Date().toISOString(), tool: { name: "t", version: "1" }, fileHashes: {}, legal: { status: "public" }, identifiable: false } },
    );
    expect((await call({ method: "POST", url: `/projects/${pid}/lock` })).status).toBe(200);
    const saved = await call({ method: "POST", url: `/projects/${pid}/sources/${sf.source.id}/transcripts`, body: { text: "WEBVTT\n\n00:00.000 --> 00:01.000\nFR824-route-words\n", format: "vtt" } });
    expect([saved.status, saved.json.error?.code]).toEqual([423, "PROJECT_LOCKED"]);
    expect(saved.json).toEqual({ error: { code: "PROJECT_LOCKED", message: "This project is locked. Its passphrase is needed." } });
    const lib = join(tmp, "Lib");
    const names = (await readdir(lib, { recursive: true, withFileTypes: true })).filter((d) => d.isFile());
    for (const d of names) expect((await readFile(join(d.parentPath, d.name))).includes("FR824-route-words")).toBe(false);
    expect(names.some((d) => d.parentPath.includes("worker-edit-"))).toBe(false);
  });
});

describe("evidence and verification on source records (Task 34a d)", () => {
  it("every field's status, checks and evidence in plain words; a user confirmation shows as the researcher's", async () => {
    const pid = await project();
    const pdf = await file("paper.pdf", await buildPdf({ title: "Coastal Fisheries and Kinship", author: "Ana Souza", lines: ["Coastal fisheries and kinship in the delta."] }));
    const att = await call({ method: "POST", url: `/projects/${pid}/attach`, body: { paths: [pdf] } });
    const sid = att.json.items[0].sourceId as string;
    const got = await call({ url: `/projects/${pid}/sources/${sid}` });
    expect(got.status).toBe(200);
    // The stored record's own keys are still there for the screens that use them.
    expect(got.json.source.id).toBe(sid);
    expect(Array.isArray(got.json.fieldEvidence)).toBe(true);
    const rec = got.json as SourceRecordExtras;
    const title = rec.fields.find((f: FieldReview) => f.field === "/title");
    expect(title).toBeDefined();
    expect(["verified", "single-source", "unverified", "conflict", "user-confirmed", "none"]).toContain(title!.status);
    expect(Array.isArray(title!.checks)).toBe(true);
    expect(title!.evidence.length).toBeGreaterThan(0);
    for (const e of title!.evidence) {
      expect(typeof e.from.label).toBe("string");
      expect(e.from.label.length).toBeGreaterThan(0);
      expect(typeof e.at).toBe("string");
      expect(Object.keys(e.from)).not.toContain("ref");
    }
    expect(rec.fields.map((f) => f.field)).toEqual([...rec.fields.map((f) => f.field)].sort());

    const confirmed = await call({ method: "PATCH", url: `/projects/${pid}/sources/${sid}/fields`, body: { field: "/issued", value: "2001" } });
    expect(confirmed.status, confirmed.body).toBe(200);
    const issued = (confirmed.json as SourceRecordExtras).fields.find((f) => f.field === "/issued")!;
    expect(issued.status).toBe("user-confirmed");
    expect(issued.evidence).toContainEqual(expect.objectContaining({ value: "2001", from: { kind: "user", label: "the researcher" } }));
    // PATCH of the source and recheck answer the same shape.
    const patched = await call({ method: "PATCH", url: `/projects/${pid}/sources/${sid}`, body: { publisher: "Delta Press" } });
    expect(Array.isArray(patched.json.fields)).toBe(true);
    const rechecked = await call({ method: "POST", url: `/projects/${pid}/sources/${sid}/recheck` });
    expect(Array.isArray(rechecked.json.fields)).toBe(true);
  });

  it("FR-807, decision 37 (c): the source record carries no time zone (a field's evidence is dated in UTC, saying so)", async () => {
    const pid = await project();
    const pdf = await file("zone.pdf", await buildPdf({ title: "Coastal Fisheries and Kinship", author: "Ana Souza", lines: ["x"] }));
    const sid = (await call({ method: "POST", url: `/projects/${pid}/attach`, body: { paths: [pdf] } })).json.items[0].sourceId as string;
    await call({ method: "PUT", url: `/projects/${pid}/time-zone`, body: { timeZone: "Pacific/Auckland" } });
    expect((await call({ url: `/projects/${pid}/sources/${sid}` })).json).not.toHaveProperty("timeZone");
    expect((await call({ method: "PATCH", url: `/projects/${pid}/sources/${sid}/fields`, body: { field: "/issued", value: "2001" } })).json).not.toHaveProperty("timeZone");
    expect((await call({ method: "PATCH", url: `/projects/${pid}/sources/${sid}`, body: { publisher: "Delta Press" } })).json).not.toHaveProperty("timeZone");
    expect((await call({ method: "POST", url: `/projects/${pid}/sources/${sid}/recheck` })).json).not.toHaveProperty("timeZone");
  });

  it("a linked file's absolute path never leaves the service (R132)", async () => {
    const pid = await project();
    const linked = await file("linked.pdf", await buildPdf({ title: "Linked Paper", author: "A B", lines: ["x"] }));
    const repo = svc.state.session!.repo;
    const sf = await repo.createSource(
      pid,
      { projectIds: [pid], type: "report", title: { variants: [{ lang: "en", kind: "original", value: "Linked" }] }, creators: [], identifiers: {}, caseAttributes: {}, availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [] },
      [{ path: linked, role: "original", handling: "link" }],
      { provenance: { captureMethod: "manual_upload", capturedAt: new Date().toISOString(), tool: { name: "t", version: "1" }, fileHashes: {}, legal: { status: "public" }, identifiable: false } },
    );
    expect(sf.assets[0]!.linked?.absolutePath).toBe(linked);
    for (const r of [
      await call({ url: `/projects/${pid}/sources/${sf.source.id}` }),
      await call({ method: "PATCH", url: `/projects/${pid}/sources/${sf.source.id}`, body: { publisher: "P" } }),
      await call({ method: "POST", url: `/projects/${pid}/sources/${sf.source.id}/recheck` }),
    ]) {
      expect(r.status, r.body).toBe(200);
      expect(r.body).not.toContain(tmp);
      expect(r.json.assets[0].linked).toEqual({ libraryRelativePath: sf.assets[0]!.linked!.libraryRelativePath });
    }
  });
});

describe("R480 e: the source record the reader reads says which linked file cannot be reached, per file, without a path", () => {
  it("GET of one source: a linked asset whose file is gone carries linked.missing; one that is there, and a stored one, do not", async () => {
    const pid = await project();
    const gone = await file("gone.pdf", await buildPdf({ title: "Gone", author: "A B", lines: ["x"] }));
    const there = await file("there.pdf", await buildPdf({ title: "There", author: "A B", lines: ["y"] }));
    const stored = await file("stored.pdf", await buildPdf({ title: "Stored", author: "A B", lines: ["z"] }));
    const repo = svc.state.session!.repo;
    const sf = await repo.createSource(
      pid,
      { projectIds: [pid], type: "report", title: { variants: [{ lang: "en", kind: "original", value: "Linked" }] }, creators: [], identifiers: {}, caseAttributes: {}, availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [] },
      [
        { path: gone, role: "original", handling: "link" },
        { path: there, role: "original", handling: "link" },
        { path: stored, role: "original", handling: "copy" },
      ],
      { provenance: { captureMethod: "manual_upload", capturedAt: new Date().toISOString(), tool: { name: "t", version: "1" }, fileHashes: {}, legal: { status: "public" }, identifiable: false } },
    );
    await rm(gone);
    const r = await call({ url: `/projects/${pid}/sources/${sf.source.id}` });
    expect(r.status, r.body).toBe(200);
    expect(r.body).not.toContain(tmp);
    const [a, b, c] = r.json.assets;
    expect(a.linked).toEqual({ libraryRelativePath: sf.assets[0]!.linked!.libraryRelativePath, missing: true });
    expect(b.linked).toEqual({ libraryRelativePath: sf.assets[1]!.linked!.libraryRelativePath });
    expect(c.linked).toBeUndefined();
    expect(c.missing).toBeUndefined();
  });
});

describe("FR-1198: one source's linked files are looked for under the library the record was read from", () => {
  it("GET of one source while another library takes the open one's place during the read: its linked file is asked about under its own library's folder only", async () => {
    const pid = await project();
    const there = await file("there.pdf", await buildPdf({ title: "There", author: "A B", lines: ["y"] }));
    const first = svc.state.requireSession();
    const repo = first.repo;
    const sf = await repo.createSource(
      pid,
      { projectIds: [pid], type: "report", title: { variants: [{ lang: "en", kind: "original", value: "Linked" }] }, creators: [], identifiers: {}, caseAttributes: {}, availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [] },
      [{ path: there, role: "original", handling: "link" }],
      { provenance: { captureMethod: "manual_upload", capturedAt: new Date().toISOString(), tool: { name: "t", version: "1" }, fileHashes: {}, legal: { status: "public" }, identifiable: false } },
    );
    await svc.state.idle();
    // The read is held after the record was read.
    let entered = false;
    let letGo!: () => void;
    const held = new Promise<void>((r) => (letGo = r));
    const read = repo.getSource.bind(repo);
    const spy = vi.spyOn(repo, "getSource").mockImplementation(async (...a) => {
      const got = await read(...a);
      entered = true;
      await held;
      return got;
    });
    onTestFinished(() => {
      letGo();
      spy.mockRestore();
    });
    const roots: string[] = [];
    reach.standIn = async (root) => {
      roots.push(root);
      // Missing under any folder but the first library's: a mark judged elsewhere shows on the answer too.
      return root !== first.lib.root;
    };
    const asked = call({ url: `/projects/${pid}/sources/${sf.source.id}` });
    await vi.waitFor(() => expect(entered).toBe(true));
    // Another library, at another depth, becomes the open one meanwhile.
    const other = await call({ method: "POST", url: "/libraries", body: { path: join(tmp, "deep", "Other"), name: "Other" } });
    expect(other.status, other.body).toBe(200);
    expect(svc.state.requireSession().lib.root).not.toBe(first.lib.root);
    letGo();
    const r = await asked;
    expect(r.status, r.body).toBe(200);
    expect(r.json.assets).toHaveLength(1);
    expect(r.json.assets[0].linked).toEqual({ libraryRelativePath: sf.assets[0]!.linked!.libraryRelativePath });
    expect(roots).toEqual([first.lib.root]);
  });
});

describe("R488 b: the reachability check of one source read is bounded", () => {
  async function linkedSource(pid: string) {
    const gone = await file("gone.pdf", await buildPdf({ title: "Gone", author: "A B", lines: ["x"] }));
    const repo = svc.state.session!.repo;
    const sf = await repo.createSource(
      pid,
      { projectIds: [pid], type: "report", title: { variants: [{ lang: "en", kind: "original", value: "Linked" }] }, creators: [], identifiers: {}, caseAttributes: {}, availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [] },
      [{ path: gone, role: "original", handling: "link" }],
      { provenance: { captureMethod: "manual_upload", capturedAt: new Date().toISOString(), tool: { name: "t", version: "1" }, fileHashes: {}, legal: { status: "public" }, identifiable: false } },
    );
    await rm(gone);
    return sf;
  }

  it(`a file system that never answers: after ${SOURCE_REACH_MS} ms the read answers as today, no file marked missing, and no timer is left`, async () => {
    expect(SOURCE_REACH_MS).toBe(2000);
    const pid = await project();
    const sf = await linkedSource(pid);
    let asked!: () => void;
    const seen = new Promise<void>((res) => (asked = res));
    reach.standIn = () => {
      asked();
      return new Promise<boolean>(() => {});
    };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let answered = false;
    const pending = call({ url: `/projects/${pid}/sources/${sf.source.id}` }).then((r) => {
      answered = true;
      return r;
    });
    await seen;
    await vi.advanceTimersByTimeAsync(SOURCE_REACH_MS - 1);
    expect(answered).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const r = await pending;
    expect(r.status, r.body).toBe(200);
    expect(r.json.assets[0].linked).toEqual({ libraryRelativePath: sf.assets[0]!.linked!.libraryRelativePath });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a check that answers in time leaves no timer behind", async () => {
    const pid = await project();
    const sf = await linkedSource(pid);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const r = await call({ url: `/projects/${pid}/sources/${sf.source.id}` });
    expect(r.status, r.body).toBe(200);
    expect(r.json.assets[0].linked.missing).toBe(true);
    expect(reach.calls).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("confirming an identifier through the field route (R149)", () => {
  async function source(pid: string) {
    const repo = svc.state.session!.repo;
    return repo.createSource(
      pid,
      { projectIds: [pid], type: "article-journal", title: { variants: [{ lang: "en", kind: "original", value: "A study" }] }, creators: [], identifiers: { doi: "10.1/old" }, caseAttributes: {}, availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [] },
      [],
      { provenance: { captureMethod: "manual_upload", capturedAt: new Date().toISOString(), tool: { name: "t", version: "1" }, fileHashes: {}, legal: { status: "public" }, identifiable: false } },
    );
  }

  it("PATCH …/fields with the badge's own key (/identifiers/doi) sets it and the record's field review says user-confirmed", async () => {
    const pid = await project();
    const sid = (await source(pid)).source.id;
    const body: FieldConfirmRequest = { field: "/identifiers/doi", value: "10.1/new" };
    const r = await call({ method: "PATCH", url: `/projects/${pid}/sources/${sid}/fields`, body });
    expect(r.status, r.body).toBe(200);
    expect(r.json.source.identifiers.doi).toBe("10.1/new");
    const doi = (r.json as SourceRecordExtras).fields.find((f) => f.field === "/identifiers/doi");
    expect(doi?.status).toBe("user-confirmed");
    expect(doi?.evidence.some((e) => e.from.kind === "user" && e.value === "10.1/new")).toBe(true);
  });

  it("an unknown field or identifier is refused with a plain 400, and nothing changes", async () => {
    const pid = await project();
    const sid = (await source(pid)).source.id;
    for (const field of ["/identifiers/platform", "/identifiers/whatever", "/identifiers/doi/extra", "/provenance", "/nonsense"]) {
      const r = await call({ method: "PATCH", url: `/projects/${pid}/sources/${sid}/fields`, body: { field, value: "x" } });
      expect(r.status, field).toBe(400);
      expect(r.json.error.code).toBe("VALIDATION");
      expect(r.json.error.message).toMatch(/not a field that can be set here/);
    }
    const r = await call({ method: "PATCH", url: `/projects/${pid}/sources/${sid}/fields`, body: { field: "/identifiers/doi", value: 7 } });
    expect(r.status).toBe(400);
    expect((await call({ url: `/projects/${pid}/sources/${sid}` })).json.source.identifiers.doi).toBe("10.1/old");
  });

  it("the shared list of confirmable identifiers is the library's", () => {
    expect([...CONFIRMABLE_IDENTIFIER_KEYS].sort()).toEqual([...CONFIRMABLE_IDENTIFIERS].sort());
  });
});
