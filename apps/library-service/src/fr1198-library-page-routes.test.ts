/**
 * FR-1198 (part 3): the Library page's requests name the library whose project is on screen. Here: every route of that
 * page and of the parts it shows, named for one library while another is open, answers `other-library` and touches
 * nothing of the open one. Worst first: a new recovery code, the deleting of a collection, a tag and a workspace tag,
 * the acts on a watched folder's file, an interrupted change's "Keep" and "Roll back", dropped files.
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
const TXN = "019a7000-0000-7000-8000-0000000000c1";
const ASSET = "019a7000-0000-7000-8000-0000000000a1";

let tmp: string, path: string, otherPath: string, svc: LibraryService;

type Verb = "GET" | "POST" | "PATCH" | "DELETE";
/** `library`: the library the request names; undefined names none. */
function call(method: Verb, url: string, payload?: unknown, library?: string) {
  return svc.app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${token}`, ...(library !== undefined ? { [LIBRARY_HEADER]: library } : {}) },
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr1198-page-"));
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
/** Every change the Library page, the source's details and the page's dialogs can ask for. */
const changes: Row[] = [
  { what: "a new recovery code", method: "POST", route: "/projects/:id/recovery-code", at: () => "recovery-code", body: () => ({ passphrase: secret }) },
  { what: "delete a collection", method: "DELETE", route: "/projects/:id/collections/:cid", at: (m) => `collections/${m.collection}` },
  { what: "delete a tag", method: "DELETE", route: "/projects/:id/tags/:tid", at: (m) => `tags/${m.tag}` },
  { what: "delete a workspace tag", method: "DELETE", route: "/workspace-tags/:tid", at: (m) => `/workspace-tags/${m.workspaceTag}` },
  { what: "rename a collection", method: "PATCH", route: "/projects/:id/collections/:cid", at: (m) => `collections/${m.collection}`, body: () => ({ name: "Renamed for library A" }) },
  { what: "rename a tag", method: "PATCH", route: "/projects/:id/tags/:tid", at: (m) => `tags/${m.tag}`, body: () => ({ name: "renamed for library A" }) },
  { what: "rename a workspace tag", method: "PATCH", route: "/workspace-tags/:tid", at: (m) => `/workspace-tags/${m.workspaceTag}`, body: () => ({ name: "renamed for library A" }) },
  { what: "an act on a watched folder's file", method: "POST", route: "/projects/:id/sources/:sid/watch-origin/action", at: (m) => `sources/${m.sid}/watch-origin/action`, body: () => ({ watchId: "an-invented-watch", action: "bring-in-new-version" }) },
  { what: "keep or roll back an interrupted change", method: "POST", route: "/libraries/pending-writes/:txn/resolve", at: () => `/libraries/pending-writes/${TXN}/resolve`, body: () => ({ choice: "roll-back" }) },
  { what: "close an interrupted change", method: "POST", route: "/libraries/pending-writes/:txn/close", at: () => `/libraries/pending-writes/${TXN}/close`, body: (m) => ({ projectId: m.pid }) },
  { what: "dismiss a kept warning", method: "POST", route: "/libraries/recovery-warnings/:id/dismiss", at: () => "/libraries/recovery-warnings/an-invented-warning/dismiss" },
  { what: "dropped files", method: "POST", route: "/projects/:id/attach", at: () => "attach", body: () => ({ paths: [join(tmp, "dropped.pdf")] }) },
  { what: "stop attaching", method: "POST", route: "/projects/:id/attach/stop", at: () => "attach/stop", body: () => ({ attachId: "0123456789abcdef0123456789abcdef" }) },
  { what: "a source's changed fields", method: "PATCH", route: "/projects/:id/sources/:sid", at: (m) => `sources/${m.sid}`, body: () => ({ publisher: "An invented publisher of library A" }) },
  { what: "a confirmed field", method: "PATCH", route: "/projects/:id/sources/:sid/fields", at: (m) => `sources/${m.sid}/fields`, body: () => ({ field: "publisher", value: "An invented publisher of library A" }) },
  { what: "recheck a source", method: "POST", route: "/projects/:id/sources/:sid/recheck", at: (m) => `sources/${m.sid}/recheck` },
  { what: "recheck the project", method: "POST", route: "/projects/:id/recheck", at: () => "recheck" },
  { what: "hide a destroyed file's row", method: "POST", route: "/projects/:id/sources/:sid/assets/:aid/hide-row", at: (m) => `sources/${m.sid}/assets/${ASSET}/hide-row` },
  { what: "list the hidden rows again", method: "POST", route: "/projects/:id/sources/:sid/show-rows", at: (m) => `sources/${m.sid}/show-rows` },
  { what: "transcribe", method: "POST", route: "/projects/:id/sources/:sid/transcribe", at: (m) => `sources/${m.sid}/transcribe`, body: () => ({}) },
  { what: "transcribe everything", method: "POST", route: "/projects/:id/transcription-list", at: () => "transcription-list", body: () => ({}) },
  { what: "run failed jobs again", method: "POST", route: "/jobs/retry", at: () => "/jobs/retry", body: (m) => ({ projectId: m.pid, sourceId: m.sid }) },
  { what: "make saved pages searchable", method: "POST", route: "/projects/:id/page-text", at: () => "page-text" },
  { what: "create a collection", method: "POST", route: "/projects/:id/collections", at: () => "collections", body: () => ({ name: "A collection for library A" }) },
  { what: "create a tag", method: "POST", route: "/projects/:id/tags", at: () => "tags", body: () => ({ name: "a tag for library A", scope: "project" }) },
  { what: "a new project", method: "POST", route: "/projects", at: () => "/projects", body: () => ({ name: "A project for library A", governanceYaml: rules, encryption: { enabled: true, passphrase: secret } }) },
  { what: "an unlock", method: "POST", route: "/projects/:id/unlock", at: () => "unlock", body: () => ({ secret }) },
  { what: "a lock", method: "POST", route: "/projects/:id/lock", at: () => "lock" },
  { what: "a citation", method: "POST", route: "/cite", at: () => "/cite", body: (m) => ({ projectId: m.pid, refs: [{ sourceId: m.sid }], style: "apa", format: "text" }) },
];
/** Every read of the page and of the parts it shows. */
const reads: Array<Pick<Row, "what" | "route" | "at">> = [
  { what: "the projects", route: "/projects", at: () => "/projects" },
  { what: "the collections", route: "/projects/:id/collections", at: () => "collections" },
  { what: "the tags", route: "/projects/:id/tags", at: () => "tags" },
  { what: "the sources", route: "/projects/:id/sources", at: () => "sources" },
  { what: "one source", route: "/projects/:id/sources/:sid", at: (m) => `sources/${m.sid}` },
  { what: "a source's saved comments", route: "/projects/:id/sources/:sid/comments", at: (m) => `sources/${m.sid}/comments` },
  { what: "a picture", route: "/projects/:id/sources/:sid/assets/:aid/content", at: (m) => `sources/${m.sid}/assets/${ASSET}/content` },
  { what: "where a source came from", route: "/projects/:id/sources/:sid/watch-origin", at: (m) => `sources/${m.sid}/watch-origin` },
  { what: "a source's transcription", route: "/projects/:id/sources/:sid/transcription", at: (m) => `sources/${m.sid}/transcription` },
  { what: "the review queue's count", route: "/projects/:id/review", at: () => "review?limit=0" },
  { what: "the project's recheck", route: "/projects/:id/recheck", at: () => "recheck" },
  { what: "the saved pages' state", route: "/projects/:id/page-text", at: () => "page-text" },
  { what: "the downloads", route: "/projects/:id/downloads", at: () => "downloads" },
  { what: "the transcription list", route: "/projects/:id/transcription-list", at: () => "transcription-list" },
  { what: "what has no transcript", route: "/projects/:id/untranscribed", at: () => "untranscribed" },
  { what: "the interrupted changes", route: "/libraries/pending-writes", at: () => "/libraries/pending-writes" },
  { what: "the running work", route: "/jobs", at: () => "/jobs" },
  { what: "the Zotero sync's state", route: "/zotero/sync", at: () => "/zotero/sync" },
];
const urlOf = (m: Made, r: Pick<Row, "at">) => (r.at(m).startsWith("/") ? r.at(m) : `/projects/${m.pid}/${r.at(m)}`);
const send = (m: Made, c: Row, library?: string) => call(c.method, urlOf(m, c), c.body?.(m), library);

function refusedAsOther(r: Awaited<ReturnType<typeof call>>, what: string) {
  expect(r.statusCode, `${what}: ${r.body}`).toBe(409);
  expect(r.json(), what).toEqual({ error: otherLibrary });
}

it("every change of the Library page, made for one library while another is open: refused as another library's; nothing there is written or told", async () => {
  const m = await twoLibraries();
  // Each row is a route of the service (a path the service does not know would be refused the same way, proving nothing).
  for (const c of changes) expect(svc.app.hasRoute({ method: c.method, url: c.route }), c.what).toBe(true);
  await open(otherPath);
  expect(svc.state.requireSession().lib.id).toBe(m.otherId);
  // The other library does hold the collection, the tags and the source these requests name.
  expect((await call("GET", `/projects/${m.pid}/collections`)).json().collections.map((c: { id: string }) => c.id)).toEqual([m.collection]);
  const tags = (await call("GET", `/projects/${m.pid}/tags`)).json();
  expect(tags.tags.map((t: { id: string }) => t.id)).toEqual([m.tag]);
  expect(tags.workspaceTags.map((t: { id: string }) => t.id)).toEqual([m.workspaceTag]);
  expect((await call("GET", `/projects/${m.pid}/sources/${m.sid}`)).statusCode).toBe(200);
  await svc.state.idle();
  const before = await contents(otherPath);
  const events: string[] = [];
  const off = svc.state.events.subscribe((e: { type: string }) => events.push(e.type));
  for (const c of changes) refusedAsOther(await send(m, c, m.libraryId), c.what);
  await svc.state.idle();
  off();
  expect(events).toEqual([]);
  expect(await contents(otherPath)).toEqual(before);
  expect((await call("GET", "/projects")).json().projects.map((p: { id: string }) => p.id)).toEqual([m.pid]);
  expect((await call("GET", "/jobs")).json().transcriptions).toEqual([]);
  // Named for the library that is open, such a request reaches its handler.
  const renamed = await call("PATCH", `/projects/${m.pid}/collections/${m.collection}`, { name: "Renamed in the open library" }, m.otherId);
  expect(renamed.statusCode, renamed.body).toBe(200);
  const gone = await call("DELETE", `/workspace-tags/${m.workspaceTag}`, undefined, m.otherId);
  expect(gone.statusCode, gone.body).toBe(200);
}, 120_000);

it("every read of the Library page, asked of one library while another is open: refused as another library's; the library it was asked of answers", async () => {
  const m = await twoLibraries();
  for (const r of reads) expect(svc.app.hasRoute({ method: "GET", url: r.route }), r.what).toBe(true);
  await open(otherPath);
  for (const r of reads) {
    const res = await call("GET", urlOf(m, r), undefined, m.libraryId);
    refusedAsOther(res, r.what);
    // Nothing of the open library's project is in the refusal.
    expect(res.body, r.what).not.toContain("invented");
  }
  await open(path);
  for (const r of reads.filter((x) => x.what !== "a picture" && x.what !== "a source's saved comments")) {
    const named = await call("GET", urlOf(m, r), undefined, m.libraryId);
    expect(named.statusCode, `${r.what}: ${named.body}`).toBe(200);
  }
}, 120_000);

it("an encrypted project: a new recovery code and an unlock, asked for one library while another is open, leave the other's code working and its project locked", async () => {
  const m = await twoLibraries(true);
  expect(m.recoveryCode).toBeTruthy();
  // In A the project is unlocked (it was just made); its copy in B is locked when B opens.
  await open(otherPath);
  const there = svc.state.requireSession();
  expect(there.lib.id).toBe(m.otherId);
  expect(there.repo.isUnlocked(m.pid)).toBe(false);
  const locked = await contents(otherPath);
  refusedAsOther(await call("POST", `/projects/${m.pid}/unlock`, { secret }, m.libraryId), "an unlock");
  expect(there.repo.isUnlocked(m.pid)).toBe(false);
  refusedAsOther(await call("POST", `/projects/${m.pid}/recovery-code`, { passphrase: secret }, m.libraryId), "a new recovery code, the project locked");
  await svc.state.idle();
  expect(await contents(otherPath)).toEqual(locked);
  // The same with the project unlocked there (as when both windows had it open).
  expect((await call("POST", `/projects/${m.pid}/unlock`, { secret }, m.otherId)).statusCode).toBe(200);
  await svc.state.idle();
  const before = await contents(otherPath);
  const res = await call("POST", `/projects/${m.pid}/recovery-code`, { passphrase: secret }, m.libraryId);
  refusedAsOther(res, "a new recovery code");
  expect(res.body).not.toContain("recoveryCode");
  await svc.state.idle();
  expect(await contents(otherPath)).toEqual(before);
  // The code the other library's project was made with still opens it.
  expect((await call("POST", `/projects/${m.pid}/lock`, undefined, m.otherId)).statusCode).toBe(200);
  expect(there.repo.isUnlocked(m.pid)).toBe(false);
  const opened = await call("POST", `/projects/${m.pid}/unlock`, { secret: m.recoveryCode }, m.otherId);
  expect(opened.statusCode, opened.body).toBe(200);
  expect(there.repo.isUnlocked(m.pid)).toBe(true);
}, 120_000);
