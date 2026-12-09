/**
 * FR-846 B, through the service: "Hide from this list" for a destroyed file's line
 * (`POST /projects/:id/sources/:sid/assets/:aid/hide-row`) and "List again"
 * (`POST /projects/:id/sources/:sid/show-rows`). Each answers with the source's record, as the other changes of a
 * source do. A file that is not destroyed is refused with 409 and words the screen already has; a file or source that
 * is not there with 404; a read-only library, a locked project and the project's rules as every other change is.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { newId, type Provenance } from "@ao/core";
import { deviceDeps, destroyRaw, type Deps } from "@ao/library";
import { createService, type LibraryService } from "./server.js";

const TOKEN = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const auth = { authorization: `Bearer ${TOKEN}` };
const PASS = "correct horse battery staple";
const GOV = `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
  deidentifiedExportsOnly: true
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
retention:
  rawDataDestroyAfter: 2020-01-01
captureMethods: [manual_upload]
`;

let tmp: string;
let deps: Deps;
let svc: LibraryService;

const start = () => createService({ token: TOKEN, deps, worker: null, pairing: { confirmPerMinute: 100 }, logStream: new Writable({ write: (_c, _e, cb) => cb() }) });

async function call(r: { method?: "GET" | "POST"; url: string }) {
  const res = await svc.app.inject({ method: r.method ?? "GET", url: r.url, headers: auth });
  let json: any;
  try {
    json = res.json();
  } catch {
    json = undefined;
  }
  return { status: res.statusCode, json, body: res.body };
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr846-routes-"));
  deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
  svc = await start();
});
afterEach(async () => {
  await svc?.close();
  await rm(tmp, { recursive: true, force: true });
});

interface Fx {
  pid: string;
  sid: string;
  gone: string;
  live: string;
  base: string;
}

/** A source with a destroyed recording and a live consent form. */
async function fixture(opts: { encrypted?: boolean; basis?: boolean; gov?: string } = {}): Promise<Fx> {
  const lib = await svc.app.inject({ method: "POST", url: "/libraries", headers: { ...auth, "content-type": "application/json" }, payload: JSON.stringify({ path: join(tmp, "Lib"), name: "Lib" }) });
  expect(lib.statusCode, lib.body).toBe(200);
  const pr = await svc.app.inject({
    method: "POST",
    url: "/projects",
    headers: { ...auth, "content-type": "application/json" },
    payload: JSON.stringify({ name: "Study", governanceYaml: opts.gov ?? GOV, encryption: opts.encrypted ? { enabled: true, passphrase: PASS } : { enabled: false } }),
  });
  expect(pr.statusCode, pr.body).toBe(200);
  const pid = (pr.json() as { project: { id: string } }).project.id;
  const repo = svc.state.session!.repo;
  const dir = join(tmp, "in", newId());
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "talk.m4a"), "RAW recording bytes");
  await writeFile(join(dir, "consent.pdf"), "%PDF-1.4 consent");
  const provenance: Provenance = {
    captureMethod: "manual_upload",
    capturedAt: new Date().toISOString(),
    tool: { name: "t", version: "1" },
    fileHashes: {},
    legal: { status: "consented", ...(opts.basis === false ? {} : { basis: "test basis" }) },
    identifiable: true,
  };
  const sf = await repo.createSource(
    pid,
    { projectIds: [pid], type: "interview", title: { variants: [{ lang: "en", kind: "original", value: "Interview" }] }, creators: [], identifiers: {}, caseAttributes: {}, availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [] },
    [
      { path: join(dir, "talk.m4a"), role: "original", handling: "copy" },
      { path: join(dir, "consent.pdf"), role: "original", handling: "copy" },
    ],
    { provenance },
  );
  const [gone, live] = sf.assets.map((a) => a.id) as [string, string];
  await destroyRaw(repo, pid, [gone], "tester");
  return { pid, sid: sf.source.id, gone, live, base: `/projects/${pid}/sources/${sf.source.id}` };
}

const assetIn = (rec: { assets: Array<Record<string, unknown>> }, id: string) => rec.assets.find((a) => a.id === id)!;

describe("FR-846 B: the hide and List again routes", () => {
  it("a hide answers with the source's record, the line's file marked hidden; again, the same record; List again answers with it listed", async () => {
    const f = await fixture();
    const r = await call({ method: "POST", url: `${f.base}/assets/${f.gone}/hide-row` });
    expect(r.status, r.body).toBe(200);
    expect(assetIn(r.json, f.gone)).toMatchObject({ status: "destroyed", hiddenFromListAt: expect.any(String) });
    expect(assetIn(r.json, f.live)).not.toHaveProperty("hiddenFromListAt");
    expect(Array.isArray(r.json.fields)).toBe(true);
    const read = await call({ url: f.base });
    expect(assetIn(read.json, f.gone)).toEqual(assetIn(r.json, f.gone));
    const again = await call({ method: "POST", url: `${f.base}/assets/${f.gone}/hide-row` });
    expect(again.status).toBe(200);
    expect(again.json).toEqual(r.json);
    const shown = await call({ method: "POST", url: `${f.base}/show-rows` });
    expect(shown.status, shown.body).toBe(200);
    expect(assetIn(shown.json, f.gone)).not.toHaveProperty("hiddenFromListAt");
    expect(assetIn(shown.json, f.gone)).toMatchObject({ status: "destroyed" });
    expect(assetIn((await call({ url: f.base })).json, f.gone)).not.toHaveProperty("hiddenFromListAt");
    // Nothing hidden: List again answers with the record and changes nothing.
    const none = await call({ method: "POST", url: `${f.base}/show-rows` });
    expect(none.status).toBe(200);
    expect(none.json).toEqual(shown.json);
  });

  it("a file that is not destroyed is refused with 409 and words the screen already has; nothing is written", async () => {
    const f = await fixture();
    const before = (await call({ url: f.base })).json;
    const r = await call({ method: "POST", url: `${f.base}/assets/${f.live}/hide-row` });
    expect(r.status).toBe(409);
    expect(r.json).toEqual({ error: { code: "CONFLICT", message: "Something changed in the meantime." } });
    expect((await call({ url: f.base })).json).toEqual(before);
  });

  it("a file or a source that is not there: 404", async () => {
    const f = await fixture();
    const nf = await call({ method: "POST", url: `${f.base}/assets/01JZZZZZZZZZZZZZZZZZZZZZZZ/hide-row` });
    expect(nf.status).toBe(404);
    expect(nf.json.error.code).toBe("NOT_FOUND");
    for (const url of [`/projects/${f.pid}/sources/01JZZZZZZZZZZZZZZZZZZZZZZZ/assets/${f.gone}/hide-row`, `/projects/${f.pid}/sources/01JZZZZZZZZZZZZZZZZZZZZZZZ/show-rows`]) {
      const r = await call({ method: "POST", url });
      expect(r.status, url).toBe(404);
      expect(r.json.error).toEqual({ code: "NOT_FOUND", message: "That source was not found." });
    }
  });

  it("the project's rules refuse it as every other change of the source's record: 403 with the rule's own sentence", async () => {
    const f = await fixture({ basis: false });
    const repo = svc.state.session!.repo;
    const g = await repo.getGovernance(f.pid);
    await repo.setGovernance(f.pid, GOV.replace("requireLegalBasis: false", "requireLegalBasis: true"), { baseSha256: g.sha256 });
    const r = await call({ method: "POST", url: `${f.base}/assets/${f.gone}/hide-row` });
    expect(r.status).toBe(403);
    expect(r.json.error).toEqual({ code: "POLICY_DENIED", message: "This project's rules do not allow that.", reason: "Record a legal basis for identifiable data before storing it" });
    expect(assetIn((await call({ url: f.base })).json, f.gone)).not.toHaveProperty("hiddenFromListAt");
  });

  it("a locked project answers 423 for both", async () => {
    const f = await fixture({ encrypted: true });
    expect((await call({ method: "POST", url: `/projects/${f.pid}/lock` })).status).toBe(200);
    for (const url of [`${f.base}/assets/${f.gone}/hide-row`, `${f.base}/show-rows`]) {
      const r = await call({ method: "POST", url });
      expect(r.status, url).toBe(423);
      expect(r.json.error.code).toBe("PROJECT_LOCKED");
    }
  });

  it("a read-only library answers READ_ONLY for both, in its plain words; nothing is written", async () => {
    const f = await fixture();
    await svc.close();
    const metaPath = join(tmp, "Lib", "library.json");
    await writeFile(metaPath, JSON.stringify({ ...JSON.parse(await readFile(metaPath, "utf8")), formatVersion: 99 }));
    svc = await start();
    const open = await svc.app.inject({ method: "POST", url: "/libraries/open", headers: { ...auth, "content-type": "application/json" }, payload: JSON.stringify({ path: join(tmp, "Lib") }) });
    expect(open.json()).toMatchObject({ mode: "read-only" });
    const before = (await call({ url: f.base })).json;
    for (const url of [`${f.base}/assets/${f.gone}/hide-row`, `${f.base}/show-rows`]) {
      const r = await call({ method: "POST", url });
      expect(r.status, url).toBe(409);
      expect(r.json.error).toMatchObject({ code: "READ_ONLY", message: "This library is open read-only, so nothing can be changed." });
    }
    expect((await call({ url: f.base })).json).toEqual(before);
  });
});
