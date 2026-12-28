/**
 * FR-1198 (part 1): a request may say, in the header `x-ao-library`, which library it was made for. One that names
 * another library than the open one is refused before its handler runs, so nothing of the open library is read or
 * written; one that names none is served as before (an older screen, the extension, the command line). The rows here
 * are Fieldwork's, the attention marks' and the audit logs'; the preflight offers the header to the desktop app only;
 * the desktop app's list of projects says whose it is.
 * Synthetic data: two libraries that hold the same project, as after its folder was copied between them outside the app.
 */
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import type { SourceDraft } from "@ao/core";
import { deviceDeps, watchLibraryFolder, type FolderWatchClock } from "@ao/library";
import { LIBRARY_CLOSED_TEXT, LIBRARY_HEADER } from "@ao/shared";
import { AnchorStore } from "../../../packages/library/src/repo/audit-store.js";
import { createService, type LibraryService, type ServiceOptions } from "./server.js";

const token = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const secret = "correct horse battery staple";
const rules = `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
processing:
  metadata_lookup: []
captureMethods: [manual_upload]
`;
const otherLibrary = { code: "LIBRARY_CLOSED", message: LIBRARY_CLOSED_TEXT, reason: "other-library" };
const SHELL = ["tauri://localhost", "http://tauri.localhost"];
const EXT = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";

let tmp: string, path: string, otherPath: string, svc: LibraryService;
/** The port the service listens on, once a test has asked for one: its host name is then checked against it. */
let port: number | undefined;

type Verb = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
/** `library`: the library the request names; undefined names none. */
function call(method: Verb, url: string, payload?: unknown, library?: string, on: LibraryService = svc) {
  return on.app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${token}`, ...(port !== undefined ? { host: `127.0.0.1:${port}` } : {}), ...(library !== undefined ? { [LIBRARY_HEADER]: library } : {}) },
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
}

/** The folder probe's seam (as library-gone.test.ts): a manual clock, and a `stat` that says the folder is gone when asked to. */
const probe = { gone: false, intervals: new Map<number, () => void>(), deferred: [] as Array<() => void>, n: 0, now: 0 };
const probeClock: FolderWatchClock = {
  setInterval(fn) {
    probe.intervals.set(++probe.n, fn);
    return probe.n;
  },
  clearInterval(h) {
    probe.intervals.delete(h as number);
  },
  now: () => probe.now,
  defer(fn) {
    probe.deferred.push(fn);
  },
};
const turns = async (n = 5) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};
async function tick(): Promise<void> {
  probe.now += 5_000;
  for (const f of [...probe.intervals.values()]) f();
  await turns();
  for (const d of probe.deferred.splice(0)) d();
  await turns();
}
const seam: Pick<ServiceOptions, "watchLibraryFolder" | "folderGone"> = {
  watchLibraryFolder: (root, onChange, opts = {}) =>
    watchLibraryFolder(root, onChange, {
      ...opts,
      stat: () => (probe.gone ? Promise.reject(Object.assign(new Error("ENOENT: no such thing"), { code: "ENOENT" })) : Promise.resolve({ isFile: () => true })),
      clock: probeClock,
    }),
  folderGone: { keysClock: probeClock },
};

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr1198-"));
  path = join(tmp, "Lib");
  otherPath = join(tmp, "Other");
  port = undefined;
  Object.assign(probe, { gone: false, intervals: new Map(), deferred: [], now: 0 });
  svc = await createService({ token, deps: { ...deviceDeps(join(tmp, "config")), settleMs: 0 }, worker: null, logLevel: "silent", pairing: { confirmPerMinute: 100 }, ...seam });
  expect((await call("POST", "/libraries", { path, name: "Lib" })).statusCode).toBe(200);
  await writeFile(join(tmp, "form.pdf"), "%PDF-1.7\ninvented signed consent\n%%EOF\n");
});
afterEach(async () => {
  vi.restoreAllMocks();
  await svc.close();
  await rm(tmp, { recursive: true, force: true });
});

const draft: SourceDraft = {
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

interface Made {
  pid: string;
  folder: string;
  libraryId: string;
  /** A participant with consents; one nothing links to; a session and a spare one; three consents (one with its form attached); a mark. */
  person: string;
  free: string;
  session: string;
  spare: string;
  consent: string;
  bare: string;
  withForm: string;
  mark: string;
}

/** A project with fieldwork records, a signed form, a recording and one attention mark, in the library open now. */
async function project(encrypted = false): Promise<Made> {
  const made = await call("POST", "/projects", { name: "Field", governanceYaml: rules, encryption: encrypted ? { enabled: true, passphrase: secret } : { enabled: false } });
  expect(made.statusCode, made.body).toBe(200);
  const pid: string = made.json().project.id;
  const { repo, lib } = svc.state.requireWritable();
  const audio = join(tmp, "talk.mp3");
  await writeFile(audio, "RAW invented interview audio");
  await repo.createSource(pid, draft, [{ path: audio, role: "original", handling: "copy" }], {
    provenance: { captureMethod: "manual_upload", capturedAt: new Date().toISOString(), tool: { name: "t", version: "0" }, fileHashes: {}, legal: { status: "consented" }, identifiable: true },
  });
  const post = async (at: string, body: unknown) => {
    const r = await call("POST", `/projects/${pid}/${at}`, body);
    expect(r.statusCode, `${at}: ${r.body}`).toBe(200);
    return r.json().id as string;
  };
  const person = await post("participants", { details: { name: "Invented Ana" } });
  const free = await post("participants", {});
  const session = await post("sessions", { date: "2026-03-14", place: "An invented quay" });
  const spare = await post("sessions", { date: "2026-03-20" });
  const consent = await post("consents", { participantId: person, scope: "audio", date: "2026-03-14" });
  const bare = await post("consents", { participantId: person, scope: "notes", date: "2026-03-15" });
  const withForm = await post("consents", { participantId: person, scope: "video", date: "2026-03-16" });
  const attached = await call("POST", `/projects/${pid}/consents/${withForm}/document`, { path: join(tmp, "form.pdf") });
  expect(attached.statusCode, attached.body).toBe(200);
  const folder = repo.getProject(pid).folder;
  // A damaged item among the marks: listed, and it can be set aside.
  await mkdir(join(path, folder, "attention"), { recursive: true });
  await writeFile(join(path, folder, "attention", "0123456789abcdef0123456789abcdef.json"), "{ damaged");
  const marks = await call("GET", `/projects/${pid}/attention`);
  expect(marks.statusCode, marks.body).toBe(200);
  const mark: string = marks.json().marks[0].id;
  await svc.state.idle();
  return { pid, folder, libraryId: lib.id, person, free, session, spare, consent, bare, withForm, mark };
}

/** Opens the library at `at`, and waits for what an opening does in the background. */
async function open(at: string, mode = "read-write") {
  const opened = await call("POST", "/libraries/open", { path: at });
  expect(opened.json(), opened.body).toMatchObject({ mode });
  await svc.state.idle();
  return svc.state.requireSession().repo;
}

/** The project in two libraries, the same records in both. The first is the one open when this returns. */
async function twoLibraries(encrypted = false) {
  const first = await project(encrypted);
  const made = await call("POST", "/libraries", { path: otherPath, name: "Other" });
  expect(made.statusCode, made.body).toBe(200);
  const otherId: string = made.json().libraryId;
  expect(otherId).not.toBe(first.libraryId);
  expect((await call("POST", "/libraries/close")).statusCode).toBe(200);
  await cp(join(path, first.folder), join(otherPath, first.folder), { recursive: true });
  // This computer's record of the copied log's head, so the copy opens without an integrity warning.
  const anchors = AnchorStore.forConfigDir(join(tmp, "config"));
  const heads = await anchors.readAll();
  heads[`${otherId}/${first.pid}`] = heads[`${first.libraryId}/${first.pid}`]!;
  await writeFile(anchors.path, JSON.stringify({ formatVersion: 1, anchors: heads }));
  await open(path);
  return { ...first, otherId };
}

/** Every file of a library (its lock and the search index aside), by its place in it, with the hash of its bytes. */
async function contents(root: string) {
  const out: Record<string, string> = {};
  for (const e of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const file = join(e.parentPath, e.name);
    const rel = relative(root, file).split(sep).join("/");
    // The lock (there while the library is open) and the search index's own files move when a library is opened and
    // closed, without any request.
    if (rel === ".lock" || rel.startsWith("library.sqlite")) continue;
    out[rel] = createHash("sha256").update(await readFile(file)).digest("hex");
  }
  return out;
}

interface Row {
  what: string;
  method: Verb;
  at: (m: Made) => string;
  body?: (m: Made) => Record<string, unknown>;
}
/** Every change of the Fieldwork page, and the audit log's "Set aside…". */
const changes: Row[] = [
  { what: "withdraw consent", method: "POST", at: (m) => `consents/${m.consent}/withdraw`, body: () => ({ reason: "An invented reason, typed for library A" }) },
  { what: "a signed consent form", method: "POST", at: (m) => `consents/${m.bare}/document`, body: () => ({ path: join(tmp, "second-form.pdf") }) },
  { what: "delete a participant", method: "DELETE", at: (m) => `participants/${m.free}` },
  { what: "delete a session", method: "DELETE", at: (m) => `sessions/${m.spare}` },
  { what: "create a participant", method: "POST", at: () => "participants", body: () => ({ details: { name: "Invented Bruno" } }) },
  { what: "change a participant", method: "PATCH", at: (m) => `participants/${m.person}`, body: () => ({ details: { name: "Invented Carla" } }) },
  { what: "create a session", method: "POST", at: () => "sessions", body: () => ({ date: "2026-04-01", place: "An invented market" }) },
  { what: "change a session", method: "PATCH", at: (m) => `sessions/${m.session}`, body: () => ({ notes: "Invented notes" }) },
  { what: "create a consent", method: "POST", at: () => "consents", body: (m) => ({ participantId: m.person, scope: "photographs", date: "2026-04-02" }) },
  { what: "change a consent", method: "PATCH", at: (m) => `consents/${m.bare}`, body: () => ({ scope: "notes and quotes" }) },
  { what: "detach a form", method: "PATCH", at: (m) => `consents/${m.withForm}`, body: () => ({ documentAssetId: null, detachReason: "An invented wrong form" }) },
  { what: "set a mark aside", method: "POST", at: (m) => `attention/${m.mark}/set-aside`, body: () => ({ reason: "An invented reason for setting aside" }) },
];
/** Every read of the two pages; `whole`: not under the project. */
const reads: Array<{ what: string; at: (m: Made) => string; whole?: true }> = [
  { what: "the participants", at: () => "participants" },
  { what: "the sessions", at: () => "sessions" },
  { what: "the consents", at: () => "consents" },
  { what: "one participant", at: (m) => `participants/${m.person}` },
  { what: "one session", at: (m) => `sessions/${m.session}` },
  { what: "one consent", at: (m) => `consents/${m.consent}` },
  { what: "the project's audit log", at: () => "audit" },
  { what: "the check of the project's audit log", at: () => "audit/verify" },
  { what: "the marks", at: () => "attention" },
  { what: "the library's audit log", at: () => "/libraries/audit", whole: true },
  { what: "the check of the library's audit log", at: () => "/libraries/audit/verify", whole: true },
];
const urlOf = (m: Made, r: { at: (m: Made) => string; whole?: true }) => (r.whole ? r.at(m) : `/projects/${m.pid}/${r.at(m)}`);
const send = (m: Made, c: Row, library?: string) => call(c.method, urlOf(m, c), c.body?.(m), library);

beforeEach(async () => {
  await writeFile(join(tmp, "second-form.pdf"), "%PDF-1.7\nanother invented signed consent\n%%EOF\n");
});

/** What a refusal may not have touched: every way these requests begin to read or change a library, watched. */
function watched(repo: Awaited<ReturnType<typeof open>>) {
  const spies = (
    ["listProjects", "getProject", "getGovernance", "getFieldwork", "readLibraryAuditPage", "verifyLibraryAudit", "attentionMarks", "setAsideMark", "withdrawConsent", "createParticipant", "updateParticipant", "deleteParticipant", "createSession", "updateSession", "deleteSession", "createConsent", "updateConsent", "createSource"] as const
  ).map((m) => vi.spyOn(repo, m));
  return () => {
    for (const s of spies) expect(s, s.getMockName()).not.toHaveBeenCalled();
    spies.forEach((s) => s.mockRestore());
  };
}

function refusedAsOther(r: Awaited<ReturnType<typeof call>>, what: string, ids: string[] = []) {
  expect(r.statusCode, `${what}: ${r.body}`).toBe(409);
  expect(r.json(), what).toEqual({ error: otherLibrary });
  for (const id of ids) expect(r.body, what).not.toContain(id);
}

it("every change of Fieldwork and a set-aside, made for one library while another is open: nothing there is read, written or told; the library it was made for takes it", async () => {
  const m = await twoLibraries();
  const there = await open(otherPath);
  const before = await contents(otherPath);
  const unread = watched(there);
  // A refusal says nothing of the open library to the other windows either.
  const events: string[] = [];
  const off = svc.state.events.subscribe((e: { type: string }) => events.push(e.type));
  for (const c of changes) refusedAsOther(await send(m, c, m.libraryId), c.what, [m.libraryId, m.otherId]);
  unread();
  await svc.state.idle();
  off();
  expect(events).toEqual([]);
  expect(await contents(otherPath)).toEqual(before);
  // The signed form: no file of it in the other library, and nothing left of a copy begun.
  expect(Object.keys(await contents(otherPath)).filter((f) => /(^|\/)\.tmp\//.test(f))).toEqual([]);
  await open(path);
  for (const c of changes) {
    const done = await send(m, c, m.libraryId);
    expect(done.statusCode, `${c.what}: ${done.body}`).toBe(200);
  }
  await svc.state.idle();
  expect(await contents(otherPath)).toEqual(before);
}, 120_000);

it("every read of the two pages, asked of one library while another is open: nothing there is read; the library it was asked of answers", async () => {
  const m = await twoLibraries();
  const there = await open(otherPath);
  const unread = watched(there);
  for (const r of reads) refusedAsOther(await call("GET", urlOf(m, r), undefined, m.libraryId), r.what, [m.libraryId, m.otherId]);
  unread();
  await open(path);
  for (const r of reads) {
    const named = await call("GET", urlOf(m, r), undefined, m.libraryId);
    expect(named.statusCode, `${r.what}: ${named.body}`).toBe(200);
    // Named for the open library, the answer is the one a request that names none gets.
    expect(named.json(), r.what).toEqual((await call("GET", urlOf(m, r))).json());
  }
}, 120_000);

it("another library's request is answered as such before no such project, no such record and the checks of its input", async () => {
  const m = await twoLibraries();
  const there = await open(otherPath);
  const before = await contents(otherPath);
  const unread = watched(there);
  const answers = [
    await call("POST", "/projects/no-such-project/participants", {}, m.libraryId),
    await call("GET", "/projects/no-such-project/consents", undefined, m.libraryId),
    await call("POST", `/projects/${m.pid}/consents/no-such-record/withdraw`, { reason: "x" }, m.libraryId),
    await call("POST", `/projects/${m.pid}/sessions`, { date: 7 }, m.libraryId),
    await call("POST", `/projects/${m.pid}/attention/nope.json/set-aside`, { reason: "x" }, m.libraryId),
    await call("GET", "/libraries/audit?limit=0", undefined, m.libraryId),
    await call("POST", `/projects/${m.pid}/participants`, [1], m.libraryId),
  ];
  unread();
  expect(await contents(otherPath)).toEqual(before);
  answers.forEach((a, i) => refusedAsOther(a, `answer ${i}`));
});

it("a library named in a malformed way never counts as none; the open library's name in another shape matches no library", async () => {
  const m = await project();
  await svc.state.idle();
  const before = await contents(path);
  // The id in capitals is another text than the id (FR-1209 (6)).
  expect(m.libraryId.toUpperCase()).not.toBe(m.libraryId);
  for (const c of changes) {
    for (const name of ["", "x".repeat(65)]) {
      const refused = await send(m, c, name);
      expect(refused.statusCode, `${c.what} ${name.length}: ${refused.body}`).toBe(400);
      expect(refused.json().error.code).toBe("VALIDATION");
    }
    refusedAsOther(await send(m, c, "y".repeat(64)), c.what);
    // What Node makes of a header sent twice: the two values joined by a comma. Never the library's own name: longer
    // than a name may be (an id of this length), or else no library's.
    const twice = await send(m, c, `${m.libraryId}, ${m.libraryId}`);
    expect(m.libraryId.length * 2 + 2).toBeGreaterThan(64);
    expect([twice.statusCode, twice.json().error.code], c.what).toEqual([400, "VALIDATION"]);
    refusedAsOther(await send(m, c, "a, a"), c.what);
    refusedAsOther(await send(m, c, ` ${m.libraryId}x`), c.what);
    refusedAsOther(await send(m, c, m.libraryId.toUpperCase()), c.what);
  }
  for (const r of reads) {
    expect((await call("GET", urlOf(m, r), undefined, "")).statusCode, r.what).toBe(400);
    expect((await call("GET", urlOf(m, r), undefined, `${m.libraryId}, ${m.libraryId}`)).statusCode, r.what).toBe(400);
    refusedAsOther(await call("GET", urlOf(m, r), undefined, "a, a"), r.what);
  }
  await svc.state.idle();
  expect(await contents(path)).toEqual(before);
}, 120_000);

it("a header really sent twice is refused", async () => {
  const m = await project();
  port = await svc.listen(0);
  const answer = await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path: `/projects/${m.pid}/participants`, method: "GET", headers: ["host", `127.0.0.1:${port}`, "authorization", `Bearer ${token}`, LIBRARY_HEADER, m.libraryId, LIBRARY_HEADER, m.libraryId] }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.end();
  });
  // The two values arrive joined by a comma: too long for a name here, so refused as malformed; nothing is read.
  expect(answer.status, answer.body).toBe(400);
  expect(JSON.parse(answer.body).error.code).toBe("VALIDATION");
  expect(answer.body).not.toContain(m.libraryId);
});

it.each([
  ["naming the open library", true],
  ["naming none, as an older screen's", false],
] as const)("requests %s are served as before", async (_what, named) => {
  const m = await project();
  const answers = [];
  for (const r of reads) answers.push((await call("GET", urlOf(m, r), undefined, named ? m.libraryId : undefined)).statusCode);
  for (const c of changes) answers.push((await send(m, c, named ? m.libraryId : undefined)).statusCode);
  expect(answers).toEqual(answers.map(() => 200));
  expect((await call("GET", `/projects/${m.pid}/consents/${m.consent}`)).json()).toMatchObject({ withdrawn: expect.anything() });
});

it("with no library open the answer is the offline one, and while the library is being moved a change waits for the move, whatever library is named", async () => {
  const m = await project();
  const names = [undefined, m.libraryId, "synthetic-other-library"];
  svc.state.moving = true;
  try {
    for (const c of changes) for (const name of names) expect((await send(m, c, name)).json().error.code, c.what).toBe("MOVE_IN_PROGRESS");
  } finally {
    svc.state.moving = false;
  }
  expect((await call("POST", "/libraries/close")).statusCode).toBe(200);
  const answers = [];
  for (const c of changes) for (const name of names) answers.push(await send(m, c, name));
  for (const r of reads) for (const name of [...names, ""]) answers.push(await call("GET", urlOf(m, r), undefined, name));
  for (const r of answers) {
    expect(r.statusCode, r.body).toBe(503);
    expect(r.json().error.code).toBe("LIBRARY_OFFLINE");
  }
}, 120_000);

it("another library's requests are answered as such when the open library is read-only", async () => {
  const m = await twoLibraries();
  expect((await call("POST", "/libraries/close")).statusCode).toBe(200);
  const file = join(otherPath, "library.json");
  await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), formatVersion: 99 }));
  await open(otherPath, "read-only");
  const before = await contents(otherPath);
  for (const c of changes) {
    refusedAsOther(await send(m, c, m.libraryId), c.what);
    // Named for the open library (or for none) it is that library's own refusal.
    const own = await send(m, c, m.otherId);
    expect(own.json().error, c.what).toMatchObject({ code: "READ_ONLY", reason: "newer-format" });
  }
  for (const r of reads) refusedAsOther(await call("GET", urlOf(m, r), undefined, m.libraryId), r.what);
  expect(await contents(otherPath)).toEqual(before);
}, 120_000);

it("an encrypted project locked in the open library: another library's requests are answered as such", async () => {
  const m = await twoLibraries(true);
  await open(otherPath);
  const before = await contents(otherPath);
  for (const c of changes) refusedAsOther(await send(m, c, m.libraryId), c.what);
  for (const r of reads) refusedAsOther(await call("GET", urlOf(m, r), undefined, m.libraryId), r.what);
  expect(await contents(otherPath)).toEqual(before);
  // Named for the open library the locked project answers as before.
  expect((await call("POST", `/projects/${m.pid}/consents/${m.consent}/withdraw`, { reason: "x" }, m.otherId)).statusCode).toBe(423);
}, 120_000);

it("a lock of an encrypted project, named, is answered as a lock while the library's folder is gone; named for another library it is refused", async () => {
  const made = await call("POST", "/projects", { name: "Sealed", governanceYaml: rules, encryption: { enabled: true, passphrase: secret } });
  expect(made.statusCode, made.body).toBe(200);
  const pid: string = made.json().project.id;
  const libraryId = svc.state.requireSession().lib.id;
  await svc.state.idle();
  probe.gone = true;
  await tick();
  await tick();
  await svc.state.folderGoneSettled();
  expect(svc.state.libraryState()).toMatchObject({ open: true, mode: "read-only", readOnlyReason: "offline", libraryFolder: { gone: true, projectsKept: true } });
  // Any other named request: the folder's own answer, as without a name.
  expect((await call("GET", "/projects", undefined, libraryId)).json().error).toMatchObject({ code: "LIBRARY_OFFLINE", reason: "offline" });
  refusedAsOther(await call("POST", `/projects/${pid}/lock`, undefined, "synthetic-other-library"), "a lock for another library");
  expect(svc.state.session!.repo.isUnlocked(pid)).toBe(true);
  const lock = await call("POST", `/projects/${pid}/lock`, undefined, libraryId);
  expect(lock.statusCode, lock.body).toBe(200);
  expect(lock.json()).toEqual({ unlocked: false });
  expect(svc.state.session!.repo.isUnlocked(pid)).toBe(false);
  probe.gone = false;
});

it("a library that changes while a request's body is still arriving: the name is compared when the handler starts", async () => {
  const m = await twoLibraries();
  port = await svc.listen(0);
  const body = JSON.stringify({ details: { name: "Invented Dora" } });
  const slow = httpRequest({
    host: "127.0.0.1",
    port,
    path: `/projects/${m.pid}/participants`,
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "content-length": Buffer.byteLength(body), [LIBRARY_HEADER]: m.libraryId },
  });
  const answered = new Promise<{ status: number; body: string }>((resolve, reject) => {
    slow.on("response", (res) => {
      let text = "";
      res.on("data", (c) => (text += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
    });
    slow.on("error", reject);
  });
  // Its headers arrive while its own library is open; the rest of it only after the other one was opened.
  answered.catch(() => {});
  onTestFinished(() => void slow.destroy());
  slow.write(body.slice(0, 5));
  await new Promise((r) => setTimeout(r, 100));
  const there = await open(otherPath);
  const before = await contents(otherPath);
  const unread = watched(there);
  slow.end(body.slice(5));
  const answer = await answered;
  unread();
  expect(answer.status, answer.body).toBe(409);
  expect(JSON.parse(answer.body)).toEqual({ error: otherLibrary });
  await svc.state.idle();
  expect(await contents(otherPath)).toEqual(before);
}, 60_000);

const preflight = (url: string, origin: string, method: string, headers?: string) =>
  svc.app.inject({ method: "OPTIONS", url, headers: { origin, "access-control-request-method": method, ...(headers !== undefined ? { "access-control-request-headers": headers } : {}) } });
const allowed = (r: Awaited<ReturnType<typeof preflight>>) => r.headers["access-control-allow-headers"];

it("the preflight offers the header to the desktop app when it asks for it, on every path, and to nothing else", async () => {
  const pid = "0190f0f0-0000-7000-8000-000000000001";
  const doc = `/projects/${pid}/sources/s/assets/a/document`;
  const held = `/projects/${pid}/review/r/held-file/document`;
  for (const origin of SHELL) {
    for (const [method, url] of [["POST", `/projects/${pid}/consents/c/withdraw`], ["DELETE", `/projects/${pid}/participants/p`], ["GET", "/libraries/audit"], ["GET", `/projects/${pid}/sources/s/assets/a/content`]] as const) {
      for (const asked of ["authorization,content-type,x-ao-library", "x-ao-library", "Authorization, X-AO-Library", " x-ao-library , content-type"]) {
        const pre = await preflight(url, origin, method, asked);
        expect(pre.statusCode, pre.body).toBe(204);
        expect(allowed(pre), `${url} ${asked}`).toBe("authorization, content-type, x-ao-library");
        expect([pre.headers["access-control-allow-origin"], pre.headers["access-control-allow-methods"], pre.headers["access-control-max-age"]]).toEqual([origin, "GET, POST, PUT, PATCH, DELETE", "600"]);
      }
      // Not asked for: exactly as before. A name that only contains it is another header.
      for (const asked of [undefined, "", "authorization,content-type", "x-ao-library-2", "ax-ao-library", "x-ao-library;q=1"]) expect(allowed(await preflight(url, origin, method, asked)), `${url} ${asked}`).toBe("authorization, content-type");
    }
    // The document routes: together with `range`.
    for (const url of [doc, held]) {
      expect(allowed(await preflight(url, origin, "GET", "authorization,range,x-ao-library"))).toBe("authorization, content-type, range, x-ao-library");
      expect(allowed(await preflight(url, origin, "GET", "authorization,range"))).toBe("authorization, content-type, range");
    }
  }
  // A paired extension is never offered it, on its own file route either; an unpaired one and a foreign page get nothing.
  const p = await call("POST", "/extension/pair");
  const c = await svc.app.inject({ method: "POST", url: "/extension/pair/confirm", headers: { origin: EXT, "content-type": "application/json" }, payload: JSON.stringify({ code: p.json().code }) });
  expect(c.statusCode, c.body).toBe(200);
  expect(allowed(await preflight("/projects", EXT, "GET", "authorization,x-ao-library"))).toBe("authorization, content-type");
  expect(allowed(await preflight(`/find/browser/file/${"0".repeat(32)}`, EXT, "POST", "authorization,content-type,x-ao-page,x-ao-library"))).toBe("authorization, content-type, x-ao-page");
  for (const origin of ["chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba", "https://evil.example"]) {
    const pre = await preflight("/projects", origin, "GET", "authorization,x-ao-library");
    expect(pre.statusCode).toBe(403);
    expect(allowed(pre)).toBeUndefined();
  }
});

it("the desktop app's list of projects names its library; the extension's has no new key", async () => {
  const m = await project();
  const list = await call("GET", "/projects");
  expect(list.statusCode, list.body).toBe(200);
  expect(Object.keys(list.json()).sort()).toEqual(["libraryId", "projects"]);
  expect(list.json().libraryId).toBe(m.libraryId);
  expect(list.json().projects.map((p: { id: string }) => p.id)).toEqual([m.pid]);
  const p = await call("POST", "/extension/pair");
  const c = await svc.app.inject({ method: "POST", url: "/extension/pair/confirm", headers: { origin: EXT, "content-type": "application/json" }, payload: JSON.stringify({ code: p.json().code }) });
  const ext = await svc.app.inject({ method: "GET", url: "/projects", headers: { authorization: `Bearer ${c.json().token as string}`, origin: EXT } });
  expect(ext.statusCode, ext.body).toBe(200);
  expect(Object.keys(ext.json())).toEqual(["projects"]);
  expect(ext.body).not.toContain(m.libraryId);
});
