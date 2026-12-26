/**
 * FR-839, as R1088 does for the rules: a press that destroys raw files reaches only the library whose list it was made on.
 * The list of what is due names the library it was read from. A request that names another library than the open one is
 * refused before anything of the open one is read or written; one that names none is served as before (an older screen).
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

function call(method: "GET" | "POST", url: string, payload?: unknown) {
  return svc.app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload !== undefined ? { payload: payload as object } : {}) });
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr839-library-"));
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
  const sf = await repo.createSource(pid, draft, [{ path: audio, role: "original", handling: "copy" }], {
    provenance: { captureMethod: "manual_upload", capturedAt: new Date().toISOString(), tool: { name: "t", version: "0" }, fileHashes: {}, legal: { status: "consented" }, identifiable: true },
  });
  return { pid, sid: sf.source.id, recording: sf.assets[0]!, folder: repo.getProject(pid).folder, libraryId: lib.id, url: `/projects/${pid}/retention` };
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

/** What a refusal may not have touched: every way the destruction reads the library, watched. */
function watched(repo: Awaited<ReturnType<typeof open>>) {
  const spies = (["listProjects", "getProject", "getGovernance", "listSourceIds", "getSource"] as const).map((m) => vi.spyOn(repo, m));
  return () => {
    for (const s of spies) expect(s, s.getMockName()).not.toHaveBeenCalled();
    spies.forEach((s) => s.mockRestore());
  };
}

it("the list of what is due names the library it was read from", async () => {
  const { url, otherId, libraryId, recording } = await twoLibraries();
  const here = await call("GET", url);
  expect(here.json(), here.body).toMatchObject({ libraryId, due: [{ assetIds: [recording.id] }] });
  await open(otherPath);
  const there = await call("GET", url);
  expect(there.json(), there.body).toMatchObject({ libraryId: otherId, due: [{ assetIds: [recording.id] }] });
});

it("the list names the library that was read, not the one open when the answer leaves", async () => {
  const { url, libraryId, recording } = await twoLibraries();
  const here = svc.state.requireSession().repo;
  const read = here.getSource.bind(here);
  let reads = 0;
  vi.spyOn(here, "getSource").mockImplementation(async (...args) => {
    const sf = await read(...args);
    // The list's last read of a file: another window opens the other library while it is out.
    if (++reads === 2) await open(otherPath);
    return sf;
  });
  const list = await call("GET", url);
  expect(reads).toBe(2);
  expect(svc.state.requireSession().lib.id).not.toBe(libraryId);
  expect(list.json(), list.body).toMatchObject({ libraryId, due: [{ assetIds: [recording.id] }] });
});

it("a press made on one library's list destroys nothing in another that was opened meanwhile: refused before anything there is read or written", async () => {
  const { url, recording, otherId, libraryId } = await twoLibraries();
  const list = (await call("GET", url)).json() as { libraryId?: string; due: Array<{ assetIds: string[] }> };
  const press = { assetIds: list.due.flatMap((d) => d.assetIds), confirm: true, libraryId };
  // The other library has a backup that holds the recording: a destruction there would remove it too.
  const there = await open(otherPath);
  expect((await call("POST", `${url.replace(/retention$/, "backups")}`)).statusCode).toBe(200);
  await svc.state.idle();
  const before = await contents(otherPath);
  expect(Object.keys(before).some((f) => f.startsWith("Backups/") && f.endsWith(".zip"))).toBe(true);
  const unread = watched(there);
  const refused = await call("POST", `${url}/destroy`, press);
  unread();
  expect(await contents(otherPath)).toEqual(before);
  expect(refused.statusCode, refused.body).toBe(409);
  expect(refused.json()).toEqual({ error: otherLibrary });
  for (const id of [libraryId, otherId]) expect(refused.body).not.toContain(id);
  // Read again, the list is the open library's, and what it lists is still there.
  expect((await call("GET", url)).json()).toMatchObject({ libraryId: otherId, due: [{ assetIds: [recording.id] }] });
  // The library the press was made for, open again, takes it.
  await open(path);
  const done = await call("POST", `${url}/destroy`, press);
  expect(done.statusCode, done.body).toBe(200);
  expect((await call("GET", url)).json()).toMatchObject({ libraryId, due: [] });
  expect(await contents(otherPath)).toMatchObject({ [recording.path]: before[recording.path] });
});

it("another library's press is answered as such before any other refusal: no such project, no confirmation, a wrong list, a wrong option", async () => {
  const { url, recording, libraryId } = await twoLibraries();
  const there = await open(otherPath);
  const before = await contents(otherPath);
  const unread = watched(there);
  const answers = [
    await call("POST", "/projects/no-such-project/retention/destroy", { assetIds: [recording.id], confirm: true, libraryId }),
    await call("POST", `${url}/destroy`, { assetIds: [recording.id], libraryId }),
    await call("POST", `${url}/destroy`, { assetIds: "all", confirm: true, libraryId }),
    await call("POST", `${url}/destroy`, { assetIds: ["0190f0f0-0000-7000-8000-000000000000"], confirm: true, libraryId }),
    await call("POST", `${url}/destroy`, { assetIds: [recording.id], confirm: true, includeDerived: "yes", libraryId }),
  ];
  unread();
  expect(await contents(otherPath)).toEqual(before);
  for (const a of answers) {
    expect(a.statusCode, a.body).toBe(409);
    expect(a.json()).toEqual({ error: otherLibrary });
  }
});

it("another library's press is answered as such when the open library is read-only", async () => {
  const { url, recording, libraryId } = await twoLibraries();
  expect((await call("POST", "/libraries/close")).statusCode).toBe(200);
  const file = join(otherPath, "library.json");
  await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), formatVersion: 99 }));
  await open(otherPath, "read-only");
  const before = await contents(otherPath);
  const refused = await call("POST", `${url}/destroy`, { assetIds: [recording.id], confirm: true, libraryId });
  expect(await contents(otherPath)).toEqual(before);
  expect(refused.statusCode, refused.body).toBe(409);
  expect(refused.json()).toEqual({ error: otherLibrary });
});

it("an encrypted project: another library's press is answered as such, locked or unlocked there", async () => {
  const { pid, url, recording, libraryId } = await twoLibraries(true);
  await open(otherPath);
  for (const state of ["locked", "unlocked"] as const) {
    if (state === "unlocked") expect((await call("POST", `/projects/${pid}/unlock`, { secret })).statusCode).toBe(200);
    // The unlock is audited, and so is the backup it starts.
    await svc.state.idle();
    const before = await contents(otherPath);
    const refused = await call("POST", `${url}/destroy`, { assetIds: [recording.id], confirm: true, libraryId });
    expect(await contents(otherPath), state).toEqual(before);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json(), state).toEqual({ error: otherLibrary });
  }
});

it("a library named in a malformed way never counts as none: refused, nothing destroyed", async () => {
  const { url, recording, libraryId } = await project();
  await svc.state.idle();
  const before = await contents(path);
  for (const name of [null, "", 7, true, {}, [], [libraryId], { id: libraryId }, "x".repeat(65)]) {
    const refused = await call("POST", `${url}/destroy`, { assetIds: [recording.id], confirm: true, libraryId: name });
    expect(refused.statusCode, `${JSON.stringify(name)}: ${refused.body}`).toBe(400);
    expect(refused.json().error.code).toBe("VALIDATION");
  }
  expect(await contents(path)).toEqual(before);
  const longest = await call("POST", `${url}/destroy`, { assetIds: [recording.id], confirm: true, libraryId: "y".repeat(64) });
  expect(longest.json(), longest.body).toEqual({ error: otherLibrary });
  expect(await contents(path)).toEqual(before);
});

it.each([
  ["naming the open library", true],
  ["naming none, as an older screen's", false],
] as const)("a press %s is served as before", async (_what, named) => {
  const { url, recording, libraryId } = await project();
  const done = await call("POST", `${url}/destroy`, { assetIds: [recording.id], confirm: true, ...(named ? { libraryId } : {}) });
  expect(done.statusCode, done.body).toBe(200);
  expect(done.json().certificate).toMatchObject({ kind: "destruction-certificate", includeDerived: false, assets: [{ assetId: recording.id }] });
  expect((await call("GET", url)).json().due).toEqual([]);
});

it("with no library open, and while the library is being moved, a press is answered as before, whatever library it names", async () => {
  const { url, recording, libraryId } = await project();
  const press = (name?: unknown) => call("POST", `${url}/destroy`, { assetIds: [recording.id], confirm: true, ...(name !== undefined ? { libraryId: name } : {}) });
  svc.state.moving = true;
  try {
    for (const name of [undefined, libraryId, "synthetic-other-library", null]) expect((await press(name)).json().error.code).toBe("MOVE_IN_PROGRESS");
  } finally {
    svc.state.moving = false;
  }
  expect((await call("POST", "/libraries/close")).statusCode).toBe(200);
  for (const name of [undefined, libraryId, "synthetic-other-library", null]) {
    const r = await press(name);
    expect(r.statusCode, r.body).toBe(503);
    expect(r.json().error.code).toBe("LIBRARY_OFFLINE");
  }
});
