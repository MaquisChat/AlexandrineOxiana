/**
 * FR-1013, as R1088 for the rules and FR-839 for a destruction: the other requests of the Governance page (the time zone,
 * the approval documents, "Back up now", the certificates, the automatic transcription switch) name the library whose
 * rules the page shows. One that names another library than the open one is refused before anything of the open one is
 * read or written; one that names none is served as before (an older screen).
 * Synthetic data: two libraries that hold the same project, as after its folder was copied between them outside the app.
 */
import { createHash } from "node:crypto";
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SourceDraft } from "@ao/core";
import { deviceDeps } from "@ao/library";
import { LIBRARY_CLOSED_TEXT } from "@ao/shared";
import { AnchorStore } from "../../../packages/library/src/repo/audit-store.js";
import { createService, type LibraryService } from "./server.js";

const token = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const secret = "correct horse battery staple";
/** Identifiable sources, and a retention date long past: the recording is due at once. */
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
retention:
  rawDataDestroyAfter: 2020-01-01
`;
const otherLibrary = { code: "LIBRARY_CLOSED", message: LIBRARY_CLOSED_TEXT, reason: "other-library" };

let tmp: string, path: string, otherPath: string, svc: LibraryService;

function call(method: "GET" | "POST" | "PUT", url: string, payload?: unknown) {
  return svc.app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload !== undefined ? { payload: payload as object } : {}) });
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr1013-"));
  path = join(tmp, "Lib");
  otherPath = join(tmp, "Other");
  svc = await createService({ token, deps: { ...deviceDeps(join(tmp, "config")), settleMs: 0 }, worker: null, logLevel: "silent" });
  expect((await call("POST", "/libraries", { path, name: "Lib" })).statusCode).toBe(200);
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

/** A project with one identifiable source and its recording, in the library open now. */
async function project(encrypted = false) {
  const made = await call("POST", "/projects", { name: "Field", governanceYaml: rules, encryption: encrypted ? { enabled: true, passphrase: secret } : { enabled: false } });
  expect(made.statusCode, made.body).toBe(200);
  const pid: string = made.json().project.id;
  const { repo, lib } = svc.state.requireWritable();
  const audio = join(tmp, "talk.mp3");
  await writeFile(audio, "RAW invented interview audio");
  await repo.createSource(pid, draft, [{ path: audio, role: "original", handling: "copy" }], {
    provenance: { captureMethod: "manual_upload", capturedAt: new Date().toISOString(), tool: { name: "t", version: "0" }, fileHashes: {}, legal: { status: "consented" }, identifiable: true },
  });
  return { pid, folder: repo.getProject(pid).folder, libraryId: lib.id };
}

/** Opens the library at `at`, and waits for what an opening does in the background. */
async function open(at: string, mode = "read-write") {
  const opened = await call("POST", "/libraries/open", { path: at });
  expect(opened.json(), opened.body).toMatchObject({ mode });
  await svc.state.idle();
  return svc.state.requireSession().repo;
}

/** The project in two libraries, the same recording in both. The first is the one open when this returns. */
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

/** Every file of a library's projects and backups, by its place in the library, with the hash of its bytes. */
async function contents(root: string) {
  const out: Record<string, string> = {};
  for (const top of ["Projects", "Backups"]) {
    for (const e of await readdir(join(root, top), { recursive: true, withFileTypes: true }).catch(() => [])) {
      if (!e.isFile()) continue;
      const file = join(e.parentPath, e.name);
      out[relative(root, file).split(sep).join("/")] = createHash("sha256").update(await readFile(file)).digest("hex");
    }
  }
  return out;
}

/** The changes of the Governance page: what each sends (without a library), and what it answers when it was made. */
interface Change {
  what: string;
  method: "POST" | "PUT";
  at: string;
  /** Undefined: no body at all. */
  body: () => Record<string, unknown> | undefined;
  made: Record<string, unknown>;
  /** Bodies its own checks refuse (400). */
  wrong: () => Array<Record<string, unknown>>;
}
const changes: Change[] = [
  {
    what: "the time zone",
    method: "PUT",
    at: "time-zone",
    body: () => ({ timeZone: "Europe/Berlin" }),
    made: { timeZone: "Europe/Berlin" },
    wrong: () => [{}, { timeZone: "Nowhere/Invented" }, { timeZone: 7 }],
  },
  {
    what: "approval documents",
    method: "POST",
    at: "protocol/documents",
    body: () => ({ paths: [join(tmp, "approval.txt")] }),
    made: { results: [{ outcome: "added" }], documents: [{ name: "approval.txt" }] },
    wrong: () => [{}, { paths: ["approval.txt"] }, { paths: "approval.txt" }],
  },
  { what: "a backup", method: "POST", at: "backups", body: () => undefined, made: { backup: { warnings: [] } }, wrong: () => [] },
  {
    what: "the automatic transcription switch",
    method: "PUT",
    at: "automation",
    body: () => ({ transcribeNewMedia: true }),
    made: { transcribeNewMedia: true },
    wrong: () => [{}, { transcribeNewMedia: "yes" }],
  },
];
/** The lists and values it reads, each with the key its answer has. */
const reads = [
  ["the approval documents", "protocol/documents", "documents"],
  ["the certificates", "retention/certificates", "certificates"],
  ["the automatic transcription switch", "automation", "transcribeNewMedia"],
] as const;

const send = (pid: string, c: Change, named: Record<string, unknown> = {}) => {
  const body = c.body();
  return call(c.method, `/projects/${pid}/${c.at}`, body || Object.keys(named).length ? { ...body, ...named } : undefined);
};
const read = (pid: string, at: string, query = "") => call("GET", `/projects/${pid}/${at}${query}`);

beforeEach(async () => {
  await writeFile(join(tmp, "approval.txt"), "Invented approval of the ethics board\n");
});

/** What a refusal may not have touched: every way these requests begin to read a library, watched. */
function watched(repo: Awaited<ReturnType<typeof open>>) {
  const spies = (["listProjects", "getProject", "getGovernance", "listSourceIds", "getSource"] as const).map((m) => vi.spyOn(repo, m));
  return () => {
    for (const s of spies) expect(s, s.getMockName()).not.toHaveBeenCalled();
    spies.forEach((s) => s.mockRestore());
  };
}

function refusedAsOther(r: Awaited<ReturnType<typeof call>>, ids: string[] = []) {
  expect(r.statusCode, r.body).toBe(409);
  expect(r.json()).toEqual({ error: otherLibrary });
  for (const id of ids) expect(r.body).not.toContain(id);
}

it.each(changes)("$what: made for one library while another is open, nothing there is read or written; the library it was made for takes it", async (c) => {
  const { pid, otherId, libraryId } = await twoLibraries();
  const there = await open(otherPath);
  const before = await contents(otherPath);
  const unread = watched(there);
  // A refusal says nothing of the open library to the other windows either.
  const published = vi.spyOn(svc.state, "publishState");
  const refused = await send(pid, c, { libraryId });
  unread();
  expect(published).not.toHaveBeenCalled();
  published.mockRestore();
  await svc.state.idle();
  expect(await contents(otherPath)).toEqual(before);
  refusedAsOther(refused, [libraryId, otherId]);
  await open(path);
  const done = await send(pid, c, { libraryId });
  expect(done.statusCode, done.body).toBe(200);
  expect(done.json()).toMatchObject(c.made);
  await svc.state.idle();
  expect(await contents(otherPath)).toEqual(before);
});

it.each(reads)("%s: asked of one library while another is open, nothing there is read", async (_what, at, key) => {
  const { pid, otherId, libraryId } = await twoLibraries();
  const there = await open(otherPath);
  const unread = watched(there);
  const refused = await read(pid, at, `?libraryId=${libraryId}`);
  unread();
  refusedAsOther(refused, [libraryId, otherId]);
  await open(path);
  const answered = await read(pid, at, `?libraryId=${libraryId}`);
  expect(answered.statusCode, answered.body).toBe(200);
  expect(Object.keys(answered.json())).toContain(key);
});

it.each(changes)("$what: another library's request is answered as such before no such project and the checks of its input", async (c) => {
  const { pid, libraryId } = await twoLibraries();
  const there = await open(otherPath);
  const before = await contents(otherPath);
  const unread = watched(there);
  const answers = [await send("no-such-project", c, { libraryId })];
  for (const body of c.wrong()) answers.push(await call(c.method, `/projects/${pid}/${c.at}`, { ...body, libraryId }));
  unread();
  expect(await contents(otherPath)).toEqual(before);
  for (const a of answers) refusedAsOther(a);
});

it.each(reads)("%s: another library's request is answered as such before no such project", async (_what, at) => {
  const { libraryId } = await twoLibraries();
  await open(otherPath);
  refusedAsOther(await read("no-such-project", at, `?libraryId=${libraryId}`));
});

it("another library's requests are answered as such when the open library is read-only", async () => {
  const { pid, libraryId } = await twoLibraries();
  expect((await call("POST", "/libraries/close")).statusCode).toBe(200);
  const file = join(otherPath, "library.json");
  await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), formatVersion: 99 }));
  await open(otherPath, "read-only");
  const before = await contents(otherPath);
  for (const c of changes) {
    refusedAsOther(await send(pid, c, { libraryId }));
    // The request's own refusal, which says why the library is read-only; the engine's later one gives no reason.
    const refused = await send(pid, c);
    expect(refused.statusCode, `${c.what}: ${refused.body}`).toBe(409);
    expect(refused.json().error, c.what).toMatchObject({ code: "READ_ONLY", reason: "newer-format" });
  }
  for (const [, at] of reads) refusedAsOther(await read(pid, at, `?libraryId=${libraryId}`));
  expect(await contents(otherPath)).toEqual(before);
});

it("an encrypted project locked in the open library: another library's requests are answered as such", async () => {
  const { pid, libraryId } = await twoLibraries(true);
  await open(otherPath);
  const before = await contents(otherPath);
  for (const c of changes) refusedAsOther(await send(pid, c, { libraryId }));
  for (const [, at] of reads) refusedAsOther(await read(pid, at, `?libraryId=${libraryId}`));
  expect(await contents(otherPath)).toEqual(before);
  // Without a library's name the switch of the locked project answers as before.
  expect((await read(pid, "automation")).statusCode).toBe(423);
});

it("a library named in a malformed way never counts as none: refused, nothing changed", async () => {
  const { pid, libraryId } = await project();
  await svc.state.idle();
  const before = await contents(path);
  for (const c of changes) {
    for (const name of [null, "", 7, true, {}, [], [libraryId], { id: libraryId }, "x".repeat(65)]) {
      const refused = await send(pid, c, { libraryId: name });
      expect(refused.statusCode, `${c.what} ${JSON.stringify(name)}: ${refused.body}`).toBe(400);
      expect(refused.json().error.code).toBe("VALIDATION");
    }
    refusedAsOther(await send(pid, c, { libraryId: "y".repeat(64) }));
  }
  for (const [what, at] of reads) {
    for (const query of ["?libraryId=", "?libraryId", `?libraryId=${libraryId}&libraryId=${libraryId}`, `?libraryId=${"x".repeat(65)}`]) {
      const refused = await read(pid, at, query);
      expect(refused.statusCode, `${what} ${query}: ${refused.body}`).toBe(400);
      expect(refused.json().error.code).toBe("VALIDATION");
    }
  }
  await svc.state.idle();
  expect(await contents(path)).toEqual(before);
});

it.each([
  ["naming the open library", true],
  ["naming none, as an older screen's", false],
] as const)("requests %s are served as before", async (_what, named) => {
  const { pid, libraryId } = await project();
  for (const c of changes) {
    const done = await send(pid, c, named ? { libraryId } : {});
    expect(done.statusCode, `${c.what}: ${done.body}`).toBe(200);
    expect(done.json(), c.what).toMatchObject(c.made);
  }
  const answers = await Promise.all(reads.map(([, at]) => read(pid, at, named ? `?libraryId=${libraryId}` : "")));
  expect(answers.map((a) => a.json())).toMatchObject([{ documents: [{ name: "approval.txt" }] }, { certificates: [] }, { transcribeNewMedia: true }]);
});

it("a body that is not an object names no library: refused for what it is, as before", async () => {
  const { pid } = await project();
  for (const c of changes.filter((x) => x.at !== "backups")) {
    const r = await call(c.method, `/projects/${pid}/${c.at}`, [1]);
    expect(r.statusCode, `${c.what}: ${r.body}`).toBe(400);
    expect(r.json().error.message).toBe("The request body must be a JSON object.");
  }
});

it("with no library open, and while the library is being moved, requests are answered as before, whatever library they name", async () => {
  const { pid, libraryId } = await project();
  const names = [undefined, libraryId, "synthetic-other-library", null];
  svc.state.moving = true;
  try {
    for (const c of changes) for (const name of names) expect((await send(pid, c, name === undefined ? {} : { libraryId: name })).json().error.code).toBe("MOVE_IN_PROGRESS");
  } finally {
    svc.state.moving = false;
  }
  expect((await call("POST", "/libraries/close")).statusCode).toBe(200);
  const answers = [];
  for (const c of changes) for (const name of names) answers.push(await send(pid, c, name === undefined ? {} : { libraryId: name }));
  for (const [, at] of reads) for (const query of ["", `?libraryId=${libraryId}`, "?libraryId="]) answers.push(await read(pid, at, query));
  for (const r of answers) {
    expect(r.statusCode, r.body).toBe(503);
    expect(r.json().error.code).toBe("LIBRARY_OFFLINE");
  }
});
