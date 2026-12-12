import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deviceDeps, indexSource } from "@ao/library";
import { createService, type LibraryService } from "./server.js";

const token = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const secret = "correct horse battery staple";
const title = "Private recording";
let tmp: string, svc: LibraryService, project: string, list: string;
function call(method: "GET" | "POST", url: string, payload?: Record<string, unknown>) {
  return svc.app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload });
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-comment-search-"));
  svc = await createService({ token, deps: { ...deviceDeps(join(tmp, "config")), settleMs: 0 }, worker: null, logLevel: "silent" });
  expect((await call("POST", "/libraries", { path: join(tmp, "Lib"), name: "Lib" })).statusCode).toBe(200);
  const result = await call("POST", "/projects", {
    name: "Study", encryption: { enabled: true, passphrase: secret },
    governanceYaml: `identifiability:
  containsIdentifiable: false
  pseudonymizeFileNames: true
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
processing:
  metadata_lookup: []
captureMethods: [downloader]
residency: { allowed: [device, removable, network] }
`,
  });
  expect(result.statusCode, result.body).toBe(200);
  const pid: string = result.json().project.id;
  project = `/projects/${pid}`;
  list = `${project}/sources`;
  const { repo, index } = svc.state.requireWritable();
  const sf = await repo.createSource(pid, {
    projectIds: [pid], type: "video", issued: "2024", title: { variants: [{ lang: "en", kind: "original", value: title }] },
    creators: [], identifiers: {}, caseAttributes: {}, availability: { status: "available" },
    collectionIds: [], tagIds: [], participantIds: [],
  }, [], { provenance: {
    captureMethod: "downloader", capturedAt: "2026-10-02T00:00:00Z", tool: { name: "yt-dlp", version: "1" },
    fileHashes: {}, legal: { status: "public" }, identifiable: true,
  } });
  indexSource(index.db, {
    ...sf, source: { ...sf.source, tagIds: ["tag1"], collectionIds: ["collection1"] },
  }, undefined, { protected: true, commentText: "pangolin" });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await svc.close();
  await rm(tmp, { recursive: true, force: true });
});

// Lock still succeeds if purging the TEMP index fails. Leave the unlocked rows
// in place, including their comment hits and membership, for the next request.
async function lockWithoutPurge() {
  const { db } = svc.state.requireWritable().index;
  db.exec(`CREATE TEMP TRIGGER fail_purge BEFORE DELETE ON t_sources
    BEGIN SELECT RAISE(ABORT, 'failed purge'); END`);
  expect((await call("POST", `${project}/lock`)).statusCode).toBe(200);
  db.exec("DROP TRIGGER temp.fail_purge");
  expect(db.prepare("SELECT title FROM temp.t_sources").get()).toEqual({ title });
  return vi.spyOn(db, "prepare");
}

it("returns no filtered hits or totals past the last page after a failed purge", async () => {
  const filters = ["text=pangolin", "text=private+pangolin", "tag=tag1", "collection=collection1"];
  for (const filter of filters) expect((await call("GET", `${list}?${filter}`)).json().total).toBe(1);
  const prepare = await lockWithoutPurge();
  for (const filter of filters) {
    for (const offset of [1, 0]) {
      const response = await call("GET", `${list}?${filter}&offset=${offset}`);
      expect(response.json(), response.body).toMatchObject({ total: 0, items: [] });
    }
  }
  expect(prepare.mock.calls.flat().join(" ")).not.toMatch(/temp\.|\bv_source|\bMATCH\b|review_items/i);
});

it("pages only manifest fields by type after a failed purge", async () => {
  const [{ id, projectId, folder }] = (await call("GET", list)).json().items;
  const prepare = await lockWithoutPurge();
  const page = await call("GET", `${list}?type=video&limit=1`);
  expect(page.json().items, page.body).toEqual([{
    id, projectId, folder, type: "video", issuedYear: "2024",
    title: "", creatorsText: "", locked: true, needsReview: false,
  }]);
  expect(page.json().total).toBe(1);
  expect((await call("GET", `${list}?offset=1`)).json()).toMatchObject({ total: 1, items: [] });
  expect((await call("GET", `${list}?type=book`)).json()).toMatchObject({ total: 0, items: [] });
  expect(prepare.mock.calls.flat().join(" ")).not.toMatch(/temp\.|\bv_source|\bMATCH\b|review_items/i);
});

// Pause after the record has been decrypted, while the route is still waiting for it.
async function duringRead(url: string, change: () => Promise<void>) {
  const { repo } = svc.state.requireSession();
  const read = repo.getSourceRecordWithAssets.bind(repo);
  let changed: Promise<void> | undefined;
  vi.spyOn(repo, "getSourceRecordWithAssets").mockImplementationOnce(async (...args) => {
    const record = await read(...args);
    changed = change();
    await changed;
    return record;
  });
  const response = await call("GET", url);
  expect(changed).toBeDefined();
  await changed; // The route itself swallows record read errors.
  return response;
}

it.each(["lock", "lock and unlock", "switch"])("drops an in-flight comment hit on %s", async (action) => {
  const url = `${list}?text=pangolin`;
  expect((await call("GET", url)).json()).toMatchObject({ total: 1, items: [{ title, matchedIn: "comment" }] });
  const response = await duringRead(url, async () => {
    if (action === "switch") {
      expect((await call("POST", "/libraries/close")).statusCode).toBe(200);
      expect((await call("POST", "/libraries", { path: join(tmp, "Other"), name: "Other" })).statusCode).toBe(200);
      return;
    }
    expect((await call("POST", `${project}/lock`)).statusCode).toBe(200);
    const manifest = await call("GET", list);
    expect(manifest.json()).toMatchObject({ total: 1, items: [{ locked: true, title: "", needsReview: false }] });
    expect((await call("GET", url)).json()).toMatchObject({ total: 0, items: [] });
    if (action === "lock and unlock") expect((await call("POST", `${project}/unlock`, { secret })).statusCode).toBe(200);
  });
  expect(response.statusCode, response.body).toBe(action === "switch" ? 409 : 423);
  expect(response.body).not.toMatch(/Private recording|matchedIn|total|items/);
});

it("drops titles from the read-only fallback across a lock", async () => {
  const session = svc.state.requireSession();
  const index = session.index;
  session.index = undefined;
  try {
    expect((await call("GET", list)).json()).toMatchObject({ limited: true, items: [{ title }] });
    const response = await duringRead(list, async () => {
      expect((await call("POST", `${project}/lock`)).statusCode).toBe(200);
    });
    expect(response.statusCode, response.body).toBe(423);
    expect(response.body).not.toContain(title);
  } finally {
    session.index = index;
  }
});
