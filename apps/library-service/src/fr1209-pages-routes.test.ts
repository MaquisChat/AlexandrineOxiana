/**
 * FR-1209 (1): the Reader, Watched folders, the Zotero sync and Find name the library on screen in each request. Here:
 * the routes of those four pages, named for one library while another is open, answer `other-library` before their
 * handler runs, and nothing of the open library is written or told. No route was changed for this: the service's one
 * check stands before every route (server.ts).
 * Synthetic data: two libraries that hold the same project, as after its folder was copied between them outside the app.
 */
import { createHash } from "node:crypto";
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { SourceDraft } from "@ao/core";
import { deviceDeps } from "@ao/library";
import { LIBRARY_CLOSED_TEXT, LIBRARY_HEADER } from "@ao/shared";
import { AnchorStore } from "../../../packages/library/src/repo/audit-store.js";
import { createService, type LibraryService } from "./server.js";

const token = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const secret = "correct horse battery staple";
const rules = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
processing:
  metadata_lookup: []
captureMethods: [manual_upload]
`;
const otherLibrary = { code: "LIBRARY_CLOSED", message: LIBRARY_CLOSED_TEXT, reason: "other-library" };
const NOTE = "019a7000-0000-7000-8000-0000000000d1";
const WATCH = "019a7000-0000-7000-8000-0000000000e1";
const ENTRY = "019a7000-0000-7000-8000-0000000000f1";
const GRANT = "0123456789abcdef0123456789abcdef";

let tmp: string, path: string, otherPath: string, svc: LibraryService;

type Verb = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
/** `library`: the library the request names; undefined names none. */
function call(method: Verb, url: string, payload?: unknown, library?: string, more: Record<string, string> = {}) {
  return svc.app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${token}`, ...(library !== undefined ? { [LIBRARY_HEADER]: library } : {}), ...more },
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr1209-pages-"));
  path = join(tmp, "Lib");
  otherPath = join(tmp, "Other");
  svc = await createService({ token, deps: { ...deviceDeps(join(tmp, "config")), settleMs: 0 }, worker: null, logLevel: "silent", pairing: { confirmPerMinute: 100 } });
  expect((await call("POST", "/libraries", { path, name: "Lib" })).statusCode).toBe(200);
  await writeFile(join(tmp, "dropped.pdf"), "%PDF-1.7\nan invented private file of library A\n%%EOF\n");
});
afterEach(async () => {
  await svc.close();
  await rm(tmp, { recursive: true, force: true });
});

const draft: SourceDraft = {
  projectIds: [],
  type: "report",
  title: { variants: [{ lang: "en", kind: "original", value: "An invented report" }] },
  creators: [],
  identifiers: {},
  caseAttributes: {},
  availability: { status: "available" },
  collectionIds: [],
  tagIds: [],
  participantIds: [],
};

interface Made {
  pid: string;
  folder: string;
  libraryId: string;
  otherId: string;
  sid: string;
  collection: string;
  tag: string;
  workspaceTag: string;
  /** The recovery code shown when the project was made (an encrypted one). */
  recoveryCode?: string;
}

/** Opens the library at `at`, and waits for what an opening does in the background. */
async function open(at: string) {
  const opened = await call("POST", "/libraries/open", { path: at });
  expect(opened.json(), opened.body).toMatchObject({ mode: "read-write" });
  await svc.state.idle();
}

/**
 * A project with a source, a collection, a tag and a workspace tag, in two libraries (A at `path`, B at `otherPath`),
 * the same files in both. A is the one open when this returns.
 */
async function twoLibraries(encrypted = false): Promise<Made> {
  const made = await call("POST", "/projects", { name: "Study", governanceYaml: rules, encryption: encrypted ? { enabled: true, passphrase: secret } : { enabled: false } });
  expect(made.statusCode, made.body).toBe(200);
  const pid: string = made.json().project.id;
  const recoveryCode: string | undefined = made.json().recoveryCode;
  const post = async (at: string, body: unknown) => {
    const r = await call("POST", `/projects/${pid}/${at}`, body);
    expect(r.statusCode, `${at}: ${r.body}`).toBe(200);
    return r.json().id as string;
  };
  const collection = await post("collections", { name: "An invented collection" });
  const tag = await post("tags", { name: "an invented tag", scope: "project" });
  const workspaceTag = await post("tags", { name: "an invented workspace tag", scope: "workspace" });
  const { repo, lib } = svc.state.requireWritable();
  const file = join(tmp, "report.pdf");
  await writeFile(file, "%PDF-1.7\nan invented report\n%%EOF\n");
  const sf = await repo.createSource(pid, { ...draft, collectionIds: [collection], tagIds: [tag, workspaceTag] }, [{ path: file, role: "original", handling: "copy" }], {
    provenance: { captureMethod: "manual_upload", capturedAt: new Date().toISOString(), tool: { name: "t", version: "0" }, fileHashes: {}, legal: { status: "public" }, identifiable: false },
  });
  await svc.state.idle();
  const folder = repo.getProject(pid).folder;
  const other = await call("POST", "/libraries", { path: otherPath, name: "Other" });
  expect(other.statusCode, other.body).toBe(200);
  const otherId: string = other.json().libraryId;
  expect(otherId).not.toBe(lib.id);
  expect((await call("POST", "/libraries/close")).statusCode).toBe(200);
  await cp(join(path, folder), join(otherPath, folder), { recursive: true });
  // The workspace's own tags lie beside the projects: the copy holds them too.
  for (const e of await readdir(path, { withFileTypes: true })) {
    if (e.isFile() && e.name !== ".lock" && e.name !== "library.json" && !e.name.startsWith("library.sqlite")) await cp(join(path, e.name), join(otherPath, e.name));
  }
  // This computer's record of the copied log's head, so the copy opens without an integrity warning.
  const anchors = AnchorStore.forConfigDir(join(tmp, "config"));
  const heads = await anchors.readAll();
  heads[`${otherId}/${pid}`] = heads[`${lib.id}/${pid}`]!;
  await writeFile(anchors.path, JSON.stringify({ formatVersion: 1, anchors: heads }));
  await open(path);
  return { pid, folder, libraryId: lib.id, otherId, sid: sf.source.id, collection, tag, workspaceTag, ...(recoveryCode ? { recoveryCode } : {}) };
}

/** Every file of a library (its lock and the search index aside), by its place in it, with the hash of its bytes. */
async function contents(root: string) {
  const out: Record<string, string> = {};
  for (const e of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const file = join(e.parentPath, e.name);
    const rel = relative(root, file).split(sep).join("/");
    if (rel === ".lock" || rel.startsWith("library.sqlite")) continue;
    out[rel] = createHash("sha256").update(await readFile(file)).digest("hex");
  }
  return out;
}

interface Row {
  what: string;
  method: Verb;
  /** The route as the service registers it. */
  route: string;
  /** The address asked; one that begins with "/" is not under the project. */
  at: (m: Made) => string;
  body?: (m: Made) => Record<string, unknown>;
}
const note = { kind: "note", page: 1, note: "An invented note for library A" };
/** Every change the four pages can ask for. */
const changes: Row[] = [
  // Reader
  { what: "a new highlight or note", method: "POST", route: "/projects/:id/sources/:sid/annotations", at: (m) => `sources/${m.sid}/annotations`, body: () => note },
  { what: "a changed note", method: "PATCH", route: "/projects/:id/sources/:sid/annotations/:anid", at: (m) => `sources/${m.sid}/annotations/${NOTE}`, body: () => ({ note: "A changed note for library A" }) },
  { what: "a deleted highlight", method: "DELETE", route: "/projects/:id/sources/:sid/annotations/:anid", at: (m) => `sources/${m.sid}/annotations/${NOTE}` },
  // Watched folders
  { what: "a new watched folder", method: "POST", route: "/projects/:id/watched-folders", at: () => "watched-folders", body: () => ({ grantId: GRANT, recursive: false }) },
  { what: "this computer's folder for a watch", method: "PUT", route: "/projects/:id/watched-folders/:wid/folder", at: () => `watched-folders/${WATCH}/folder`, body: () => ({ grantId: GRANT }) },
  { what: "a watched folder paused", method: "PATCH", route: "/projects/:id/watched-folders/:wid", at: () => `watched-folders/${WATCH}`, body: () => ({ paused: true }) },
  { what: "an agreed download", method: "PATCH", route: "/projects/:id/watched-folders/:wid", at: () => `watched-folders/${WATCH}`, body: () => ({ notDownloaded: "download", confirmBytes: 1000 }) },
  { what: "a watched folder tried again", method: "POST", route: "/projects/:id/watched-folders/:wid/retry", at: () => `watched-folders/${WATCH}/retry` },
  { what: "a watched folder removed", method: "DELETE", route: "/projects/:id/watched-folders/:wid", at: () => `watched-folders/${WATCH}` },
  // Zotero sync
  { what: "the sync's links and settings", method: "PUT", route: "/zotero/sync/settings", at: () => "/zotero/sync/settings", body: (m) => ({ automatic: true, everyMinutes: 30, links: [{ ref: "user:42", projectId: m.pid, structure: "collections", duplicates: "merge" }] }) },
  { what: "a sync started", method: "POST", route: "/zotero/sync/run", at: () => "/zotero/sync/run" },
  { what: "a sync stopped", method: "POST", route: "/zotero/sync/stop", at: () => "/zotero/sync/stop" },
  // Find
  { what: "references added to the queue", method: "POST", route: "/projects/:id/find", at: () => "find", body: (m) => ({ lines: ["An invented reference for library A"], collectionId: m.collection }) },
  { what: "a candidate chosen", method: "POST", route: "/projects/:id/find/:eid/choose", at: () => `find/${ENTRY}/choose`, body: () => ({ candidateId: "c1" }) },
  { what: "the duplicate question answered", method: "POST", route: "/projects/:id/find/:eid/duplicate", at: () => `find/${ENTRY}/duplicate`, body: () => ({ same: true }) },
  { what: "a work added here", method: "POST", route: "/projects/:id/find/:eid/add-here", at: () => `find/${ENTRY}/add-here` },
  { what: "an entry tried again", method: "POST", route: "/projects/:id/find/:eid/retry", at: () => `find/${ENTRY}/retry` },
  { what: "a copy fetched", method: "POST", route: "/projects/:id/find/:eid/get-copy", at: () => `find/${ENTRY}/get-copy` },
  { what: "an entry removed", method: "DELETE", route: "/projects/:id/find/:eid", at: () => `find/${ENTRY}` },
  { what: "a person chosen", method: "POST", route: "/projects/:id/find/:eid/person", at: () => `find/${ENTRY}/person`, body: () => ({ personId: "p1" }) },
  { what: "an author's works added", method: "POST", route: "/projects/:id/find/:eid/works", at: () => `find/${ENTRY}/works`, body: () => ({ workIds: ["w1"] }) },
  { what: "an author looked up", method: "POST", route: "/projects/:id/find/:eid/author", at: () => `find/${ENTRY}/author` },
  { what: "a start through the researcher's library", method: "POST", route: "/projects/:id/find/:eid/library/start", at: () => `find/${ENTRY}/library/start` },
  { what: "a start from a link", method: "POST", route: "/projects/:id/find/:eid/link/start", at: () => `find/${ENTRY}/link/start`, body: () => ({ url: "https://library.invented.example/paper" }) },
  { what: "a start in the browser", method: "POST", route: "/projects/:id/find/:eid/browser/start", at: () => `find/${ENTRY}/browser/start` },
  { what: "a start cancelled", method: "POST", route: "/projects/:id/find/:eid/library/cancel", at: () => `find/${ENTRY}/library/cancel` },
];
/** Every read of the four pages (the part of a document is asked with `Range`, below). */
const reads: Array<Pick<Row, "what" | "route" | "at">> = [
  { what: "a source's highlights and notes", route: "/projects/:id/sources/:sid/annotations", at: (m) => `sources/${m.sid}/annotations` },
  { what: "the source", route: "/projects/:id/sources/:sid", at: (m) => `sources/${m.sid}` },
  { what: "the projects", route: "/projects", at: () => "/projects" },
  { what: "the watched folders", route: "/projects/:id/watched-folders", at: () => "watched-folders" },
  { what: "a watched folder's files", route: "/projects/:id/watched-folders/:wid/files", at: () => `watched-folders/${WATCH}/files?offset=0&limit=200` },
  { what: "the collections", route: "/projects/:id/collections", at: () => "collections" },
  { what: "the Zotero sync's state", route: "/zotero/sync", at: () => "/zotero/sync" },
  { what: "the Zotero sync's history", route: "/zotero/sync/history", at: () => "/zotero/sync/history" },
  { what: "a project's rules", route: "/projects/:id/governance", at: () => "governance" },
  { what: "the review queue's count", route: "/projects/:id/review", at: () => "review?limit=0" },
  { what: "Find's queue", route: "/projects/:id/find", at: () => "find" },
  { what: "where an entry's work is", route: "/projects/:id/find/:eid/elsewhere", at: () => `find/${ENTRY}/elsewhere` },
  { what: "an entry's people", route: "/projects/:id/find/:eid/options", at: () => `find/${ENTRY}/options` },
];
const urlOf = (m: Made, r: Pick<Row, "at">) => (r.at(m).startsWith("/") ? r.at(m) : `/projects/${m.pid}/${r.at(m)}`);
const send = (m: Made, c: Row, library?: string) => call(c.method, urlOf(m, c), c.body?.(m), library);

function refusedAsOther(r: Awaited<ReturnType<typeof call>>, what: string) {
  expect(r.statusCode, `${what}: ${r.body}`).toBe(409);
  expect(r.json(), what).toEqual({ error: otherLibrary });
}

it("every change of the Reader, Watched folders, the Zotero sync and Find, made for one library while another is open: refused as another library's; nothing there is written or told", async () => {
  const m = await twoLibraries();
  // Each row is a route of the service (a path the service does not know would be refused the same way, proving nothing).
  for (const c of changes) expect(svc.app.hasRoute({ method: c.method, url: c.route }), c.what).toBe(true);
  await open(otherPath);
  expect(svc.state.requireSession().lib.id).toBe(m.otherId);
  // The other library does hold the project, the collection and the source these requests name.
  expect((await call("GET", `/projects/${m.pid}/collections`)).json().collections.map((c: { id: string }) => c.id)).toEqual([m.collection]);
  expect((await call("GET", `/projects/${m.pid}/sources/${m.sid}`)).statusCode).toBe(200);
  await svc.state.idle();
  const before = await contents(otherPath);
  const device = await contents(join(tmp, "config"));
  const events: string[] = [];
  const off = svc.state.events.subscribe((e: { type: string }) => events.push(e.type));
  for (const c of changes) refusedAsOther(await send(m, c, m.libraryId), c.what);
  await svc.state.idle();
  off();
  expect(events).toEqual([]);
  expect(await contents(otherPath)).toEqual(before);
  // Nor this computer's own files (the sync's links and settings are kept there, by library).
  expect(await contents(join(tmp, "config"))).toEqual(device);
  expect((await call("GET", `/projects/${m.pid}/sources/${m.sid}/annotations`)).json().annotations).toEqual([]);
  expect((await call("GET", `/projects/${m.pid}/find`)).json().entries).toEqual([]);
  expect((await call("GET", `/projects/${m.pid}/watched-folders`)).json().folders).toEqual([]);
  expect((await call("GET", "/zotero/sync")).json()).toMatchObject({ automatic: false, links: [] });
  // Named for the library that is open, such a request reaches its handler.
  const added = await call("POST", `/projects/${m.pid}/find`, { lines: ["An invented reference for the open library"] }, m.otherId);
  expect(added.statusCode, added.body).toBe(200);
  expect((await call("GET", `/projects/${m.pid}/find`, undefined, m.otherId)).json().entries).toHaveLength(1);
}, 120_000);

it("every read of the four pages, and a part of a document, asked of one library while another is open: refused as another library's; the library it was asked of answers", async () => {
  const m = await twoLibraries();
  for (const r of reads) expect(svc.app.hasRoute({ method: "GET", url: r.route }), r.what).toBe(true);
  expect(svc.app.hasRoute({ method: "GET", url: "/projects/:id/sources/:sid/assets/:aid/document" })).toBe(true);
  const asset: string = (await call("GET", `/projects/${m.pid}/sources/${m.sid}`)).json().assets[0].id;
  const doc = `/projects/${m.pid}/sources/${m.sid}/assets/${asset}/document`;
  await open(otherPath);
  // The other library holds the same file: unnamed, its bytes are what a reader of library A would be shown.
  const theirs = await call("GET", doc, undefined, undefined, { range: "bytes=0-7" });
  expect(theirs.statusCode, theirs.body).toBe(206);
  expect(theirs.body).toBe("%PDF-1.7");
  for (const r of reads) {
    const res = await call("GET", urlOf(m, r), undefined, m.libraryId);
    refusedAsOther(res, r.what);
    // Nothing of the open library's project is in the refusal.
    expect(res.body, r.what).not.toContain("invented");
  }
  const part = await call("GET", doc, undefined, m.libraryId, { range: "bytes=0-7" });
  refusedAsOther(part, "a part of a document");
  expect(part.headers["content-range"]).toBeUndefined();
  expect(part.body).not.toContain("%PDF");
  await open(path);
  for (const r of reads.filter((x) => !x.what.startsWith("a watched folder's files") && !x.at(m).includes(ENTRY))) {
    const named = await call("GET", urlOf(m, r), undefined, m.libraryId);
    expect(named.statusCode, `${r.what}: ${named.body}`).toBe(200);
  }
  const mine = await call("GET", doc, undefined, m.libraryId, { range: "bytes=0-7" });
  expect(mine.statusCode, mine.body).toBe(206);
  expect(mine.headers["content-range"]).toMatch(/^bytes 0-7\//);
  expect(mine.body).toBe("%PDF-1.7");
}, 120_000);
