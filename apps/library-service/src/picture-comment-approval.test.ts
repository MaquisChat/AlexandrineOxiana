import { cp, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { GovernanceConflictError, deviceDeps } from "@ao/library";
import { LIBRARY_CLOSED_TEXT } from "@ao/shared";
import { AUDIT_REASONS_FILE } from "../../../packages/library/src/repo/audit-reasons.js";
import { AnchorStore } from "../../../packages/library/src/repo/audit-store.js";
import { createService, type LibraryService } from "./server.js";

const token = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const secret = "correct horse battery staple";
const off = `identifiability: { containsIdentifiable: false }
encryption: { atRest: optional }
processing: { metadata_lookup: [] }
`;
const on = off + "consent: { instagramPictureComments: true }\n";
const revised = on + "# Edited rules\n";
const enable = { action: "enable", reason: "Synthetic private amendment 3748", by: "Private reviewer 9753" } as const;
const carry = { action: "carry" } as const;
let tmp: string, path: string, svc: LibraryService;
/** What the service logged since the last `start(true)`. */
let logs = "";

function call(method: "GET" | "POST" | "PUT", url: string, payload?: Record<string, unknown>) {
  return svc.app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload });
}

function start(logged = false) {
  logs = "";
  const logStream = new Writable({
    write(chunk, _enc, cb) {
      logs += chunk.toString();
      cb();
    },
  });
  return createService({ token, deps: { ...deviceDeps(join(tmp, "config")), settleMs: 0 }, worker: null, ...(logged ? { logStream } : { logLevel: "silent" }) });
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-picture-approval-"));
  path = join(tmp, "Lib");
  svc = await start();
  expect((await call("POST", "/libraries", { path, name: "Lib" })).statusCode).toBe(200);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await svc.close();
  await rm(tmp, { recursive: true, force: true });
});

async function project(encrypted = false) {
  const result = await call("POST", "/projects", {
    name: "Study", governanceYaml: off, encryption: encrypted ? { enabled: true, passphrase: secret } : { enabled: false },
  });
  expect(result.statusCode, result.body).toBe(200);
  const id: string = result.json().project.id;
  const { repo, lib } = svc.state.requireWritable();
  const libraryId = lib.id;
  const base = (await repo.getGovernance(id)).sha256;
  const url = `/projects/${id}/governance`;
  const get = () => call("GET", url);
  // A decision names the library it was made for.
  const put = (yaml: string, baseSha256: string, pictureComments: typeof enable | typeof carry) =>
    call("PUT", url, { yaml, baseSha256, pictureComments, libraryId });
  const approve = async () => {
    const saved = await repo.setGovernance(id, on, { baseSha256: base, pictureComments: enable });
    expect(await repo.hasPictureCommentApproval(id)).toBe(true);
    return saved.sha256;
  };
  return { id, repo, base, url, libraryId, get, put, approve };
}

function noPrivateText(text: string) {
  expect(text).not.toContain(enable.reason);
  expect(text).not.toContain(enable.by);
}

/** The two refusals of a request made for another library, or for none, in the existing words of their codes. */
const otherLibrary = { code: "LIBRARY_CLOSED", message: LIBRARY_CLOSED_TEXT, reason: "other-library" };
const libraryUnnamed = { code: "CONFLICT", message: new GovernanceConflictError().message, reason: "library-unnamed" };

/** A refusal names no library: neither the open one nor the one the request named. */
function namesNoLibrary(text: string, ...ids: string[]) {
  expect(ids.length).toBeGreaterThan(0);
  for (const id of ids) expect(text).not.toContain(id);
}

it("returns only status for encrypted proof and turns it off if the sealed reason goes missing", async () => {
  const { id, repo, base, get, put } = await project(true);
  const saved = await put(on, base, enable);
  expect(saved.statusCode, saved.body).toBe(200);
  expect(saved.json().pictureCommentsApproved).toBe(true);
  const read = await get();
  expect(read.json()).toMatchObject({ yaml: on, sha256: saved.json().sha256, pictureCommentsApproved: true });
  for (const response of [saved, read]) {
    noPrivateText(response.body);
    expect(response.body).not.toMatch(/"(?:pictureComments|pictureCommentFields|reasonMac|reasonGiven)"/);
  }
  const folder = join(path, repo.getProject(id).folder);
  const audit = await readFile(join(folder, "audit", "0001.jsonl"), "utf8");
  expect(audit).toContain('"reasonGiven":true');
  noPrivateText(audit);
  const sealed = join(folder, AUDIT_REASONS_FILE);
  noPrivateText(await readFile(sealed, "utf8"));
  await rename(sealed, sealed + ".held");
  expect((await get()).json()).toMatchObject({ yaml: on, pictureCommentsApproved: false });
  const refused = await put(revised, saved.json().sha256, carry);
  expect(refused.statusCode).toBe(409);
  expect(refused.json().error.code).toBe("CONFLICT");
  noPrivateText(refused.body);
});

it("shows approval as off while locked, refuses a carry and rechecks the original proof on unlock", async () => {
  const { id, get, put, approve } = await project(true);
  const sha256 = await approve();
  expect((await call("POST", `/projects/${id}/lock`)).statusCode).toBe(200);
  const locked = await get();
  expect(locked.statusCode).toBe(200);
  expect(locked.json()).toMatchObject({ yaml: on, sha256, pictureCommentsApproved: false });
  const refused = await put(revised, sha256, carry);
  expect(refused.statusCode).toBe(423);
  expect(refused.json().error.code).toBe("PROJECT_LOCKED");
  expect((await call("POST", `/projects/${id}/unlock`, { secret })).statusCode).toBe(200);
  expect((await get()).json()).toMatchObject({ yaml: on, sha256, pictureCommentsApproved: true });
});

it("refuses an enable after reopening the library read-only", async () => {
  const { get, put, base } = await project();
  expect((await call("POST", "/libraries/close")).statusCode).toBe(200);
  const file = join(path, "library.json");
  const meta = JSON.parse(await readFile(file, "utf8"));
  await writeFile(file, JSON.stringify({ ...meta, formatVersion: 99 }));
  expect((await call("POST", "/libraries/open", { path })).json()).toMatchObject({ mode: "read-only" });
  const refused = await put(on, base, enable);
  expect(refused.statusCode).toBe(409);
  expect(refused.json().error.code).toBe("READ_ONLY");
  noPrivateText(refused.body);
  expect((await get()).json()).toMatchObject({ yaml: off, sha256: base, pictureCommentsApproved: false });
});

it.each([enable, carry])("refuses an explicit $action if closing begins before its write turn", async (intent) => {
  const { repo, base, get, put, approve } = await project();
  const before = intent.action === "enable" ? base : await approve();
  const save = repo.setGovernance.bind(repo);
  let closing: Promise<void> | undefined;
  vi.spyOn(repo, "setGovernance").mockImplementationOnce((...args) => {
    const pending = save(...args);
    // The repository is still reading the original rules, before entering its write turn.
    closing = svc.close();
    return pending;
  });
  const result = await put(revised, before, intent);
  expect(closing).toBeDefined();
  await closing;
  expect(result.statusCode, result.body).toBe(409);
  noPrivateText(result.body);

  svc = await start();
  expect((await call("POST", "/libraries/open", { path })).statusCode).toBe(200);
  expect((await get()).json()).toMatchObject({
    yaml: intent.action === "enable" ? off : on,
    sha256: before,
    pictureCommentsApproved: intent.action === "carry",
  });
  expect(result.json().error.code).toBe("LIBRARY_CLOSED");
});

it("keeps raw true unapproved after a generic acknowledgement and refuses a carry", async () => {
  const { id, get, put, base, url } = await project();
  const raw = await call("PUT", url, { yaml: on, baseSha256: base, reason: enable.reason });
  expect(raw.statusCode, raw.body).toBe(200);
  const ack = await call("POST", `/projects/${id}/acknowledge`, { kind: "cookies" });
  expect(ack.json().acknowledgements).toContain("cookies");
  expect(raw.json().pictureCommentsApproved).toBe(false);
  const sha256 = raw.json().sha256;
  expect((await get()).json()).toMatchObject({ yaml: on, sha256, pictureCommentsApproved: false });
  const refused = await put(revised, sha256, carry);
  expect(refused.statusCode).toBe(409);
  expect(refused.json().error.code).toBe("CONFLICT");
  expect((await get()).json()).toMatchObject({ yaml: on, sha256, pictureCommentsApproved: false });
});

it.each([enable, carry])("reports a conflict when anchoring fails after committing an explicit $action", async (intent) => {
  const { id, repo, base, get, put, approve } = await project();
  const before = intent.action === "enable" ? base : await approve();
  const anchor = vi.spyOn(AnchorStore.prototype, "set").mockRejectedValueOnce(new Error("Synthetic anchor unavailable"));
  const response = await put(revised, before, intent);
  expect(response.statusCode, response.body).toBe(409);
  expect(response.json().error.code).toBe("CONFLICT");
  noPrivateText(response.body);
  expect(anchor).toHaveBeenCalled();
  const committed = await repo.getGovernance(id);
  expect(committed.yaml).toBe(revised);
  expect(committed.sha256).not.toBe(before);
  expect(await repo.hasPictureCommentApproval(id)).toBe(false);
  expect((await get()).json()).toMatchObject({ yaml: revised, sha256: committed.sha256, pictureCommentsApproved: false });
});

it.each(["GET", "PUT"])("does not borrow a newer revision's approval while verifying %s", async (method) => {
  const { id, repo, get, put, approve } = await project();
  const sha256 = await approve();
  const latest = on + "# Concurrent edit\n";
  const verify = repo.hasPictureCommentApproval.bind(repo);
  // The other edit commits after the route reads or writes its bytes but before the proof check.
  vi.spyOn(repo, "hasPictureCommentApproval").mockImplementationOnce(async (...args) => {
    const current = await repo.getGovernance(id);
    await repo.setGovernance(id, latest, { baseSha256: current.sha256, pictureComments: carry });
    return verify(...args);
  });
  const response = method === "GET" ? await get() : await put(revised, sha256, carry);
  expect((await repo.getGovernance(id)).yaml).toBe(latest);
  expect(await verify(id)).toBe(true);
  if (method === "GET") {
    expect(response.json()).toMatchObject({ yaml: on, sha256, pictureCommentsApproved: false });
  } else {
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe("CONFLICT");
  }
  expect((await get()).json()).toMatchObject({ yaml: latest, pictureCommentsApproved: true });
});

it.each(["GET", "PUT"])("drops a positive proof if a lock and unlock interrupt %s", async (method) => {
  const { id, repo, get, put, approve } = await project(true);
  const sha256 = await approve();
  const verify = repo.hasPictureCommentApproval.bind(repo);
  let interrupted = false;
  vi.spyOn(repo, "hasPictureCommentApproval").mockImplementationOnce(async (...args) => {
    const approved = await verify(...args);
    const lock = await call("POST", `/projects/${id}/lock`);
    const unlock = await call("POST", `/projects/${id}/unlock`, { secret });
    interrupted = approved && lock.statusCode === 200 && unlock.statusCode === 200;
    return approved;
  });
  const response = method === "GET" ? await get() : await put(revised, sha256, carry);
  expect(interrupted).toBe(true);
  if (method === "GET") {
    expect(response.json()).toMatchObject({ yaml: on, sha256, pictureCommentsApproved: false });
  } else {
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe("CONFLICT");
  }
  expect((await get()).json()).toMatchObject({ yaml: method === "GET" ? on : revised, pictureCommentsApproved: true });
});

const second = { action: "enable", reason: "Synthetic second-library amendment 6021", by: "Synthetic reviewer 4186" } as const;
type Rules = "off" | "raw" | "approved";

/** Neither library's reason or approver. */
function noDecisionText(text: string) {
  noPrivateText(text);
  expect(text).not.toContain(second.reason);
  expect(text).not.toContain(second.by);
}

/**
 * Two libraries holding the same project id with byte-identical rules, as after a project folder was
 * copied between libraries outside the app. The first library is the open one when this returns.
 * Each opening starts without keys, so an encrypted project is locked in both.
 */
async function twoLibraries(first: Rules, other: Rules, encrypted = false) {
  const { id, repo, base, url } = await project(encrypted);
  const firstId = svc.state.requireSession().lib.id;
  const folder = repo.getProject(id).folder;
  const otherPath = join(tmp, "Other");
  // Creating the second library closes the first.
  const made = await call("POST", "/libraries", { path: otherPath, name: "Other" });
  expect(made.statusCode, made.body).toBe(200);
  const otherId: string = made.json().libraryId;
  expect(otherId).not.toBe(firstId);
  expect((await call("POST", "/libraries/close")).statusCode).toBe(200);
  await cp(join(path, folder), join(otherPath, folder), { recursive: true });
  // This computer's record of the copied log's head, so the copy opens without an integrity warning.
  const anchors = AnchorStore.forConfigDir(join(tmp, "config"));
  const heads = await anchors.readAll();
  heads[`${otherId}/${id}`] = heads[`${firstId}/${id}`]!;
  await writeFile(anchors.path, JSON.stringify({ formatVersion: 1, anchors: heads }));

  const open = async (at: string) => {
    const opened = await call("POST", "/libraries/open", { path: at });
    expect(opened.json(), opened.body).toMatchObject({ libraryId: at === path ? firstId : otherId, mode: "read-write" });
    // An opening backs an unlocked project up in the background when that is due, and audits it. Wait, so the log is still.
    await svc.state.idle();
    const opening = svc.state.requireWritable().repo;
    expect(opening.integrityWarnings).toEqual([]);
    return opening;
  };
  const bring = async (at: string, to: Rules, decision: typeof enable | typeof second) => {
    const r = await open(at);
    if (to === "raw") await r.setGovernance(id, on, { baseSha256: base, reason: "Synthetic general reason 7350" });
    if (to === "approved") await r.setGovernance(id, on, { baseSha256: base, pictureComments: decision });
    expect(await r.hasPictureCommentApproval(id)).toBe(to === "approved");
    return (await r.getGovernance(id)).sha256;
  };
  const otherSha256 = await bring(otherPath, other, second);
  const sha256 = await bring(path, first, enable);
  expect(otherSha256).toBe(sha256);
  return { id, url, folder, firstId, otherId, otherPath, sha256, open };
}

it("approves a project copied into another library when the decision is made there", async () => {
  const { id, url, otherId, otherPath, sha256, open } = await twoLibraries("off", "off");
  const there = await open(otherPath);
  const saved = await call("PUT", url, { yaml: on, baseSha256: sha256, pictureComments: second, libraryId: otherId });
  expect(saved.statusCode, saved.body).toBe(200);
  expect(saved.json().pictureCommentsApproved).toBe(true);
  expect(await there.hasPictureCommentApproval(id)).toBe(true);
  const here = await open(path);
  expect(await here.getGovernance(id)).toMatchObject({ yaml: off, sha256 });
  expect(await here.hasPictureCommentApproval(id)).toBe(false);
});

it.each([
  ["without naming a library", false],
  ["naming the first library", true],
] as const)("does not approve another library's project when the library changed before an enable arrived (%s)", async (_run, named) => {
  const { id, url, folder, firstId, otherId, otherPath, sha256, open } = await twoLibraries("off", "off");
  expect((await call("GET", url)).json()).toMatchObject({ yaml: off, sha256, pictureCommentsApproved: false });
  // The enable was prepared from that read. No event is read here, so its sender has not seen the switch.
  const there = await open(otherPath);
  const log = join(otherPath, folder, "audit", "0001.jsonl");
  const before = await readFile(log, "utf8");
  const result = await call("PUT", url, { yaml: on, baseSha256: sha256, pictureComments: enable, ...(named ? { libraryId: firstId } : {}) });
  noDecisionText(result.body);
  namesNoLibrary(result.body, firstId, otherId);
  expect(await there.hasPictureCommentApproval(id)).toBe(false);
  expect(await there.getGovernance(id)).toMatchObject({ yaml: off, sha256 });
  expect(await readFile(log, "utf8")).toBe(before);
  expect(result.statusCode).toBe(409);
  expect(result.json().error).toMatchObject(named ? otherLibrary : libraryUnnamed);
});

it.each([
  ["approved", "without naming a library", false],
  ["approved", "naming the first library", true],
  ["raw", "without naming a library", false],
  ["raw", "naming the first library", true],
] as const)("does not carry approval into another library whose own rules are %s (%s)", async (other, _run, named) => {
  const { id, url, folder, firstId, otherId, otherPath, sha256, open } = await twoLibraries("approved", other);
  const there = await open(otherPath);
  const log = join(otherPath, folder, "audit", "0001.jsonl");
  const before = await readFile(log, "utf8");
  const result = await call("PUT", url, { yaml: revised, baseSha256: sha256, pictureComments: carry, ...(named ? { libraryId: firstId } : {}) });
  noDecisionText(result.body);
  namesNoLibrary(result.body, firstId, otherId);
  expect(await there.getGovernance(id)).toMatchObject({ yaml: on, sha256 });
  expect(await there.hasPictureCommentApproval(id)).toBe(other === "approved");
  expect(await readFile(log, "utf8")).toBe(before);
  const here = await open(path);
  expect(await here.getGovernance(id)).toMatchObject({ yaml: on, sha256 });
  expect(await here.hasPictureCommentApproval(id)).toBe(true);
  expect(result.statusCode).toBe(409);
  expect(result.json().error).toMatchObject(named ? otherLibrary : libraryUnnamed);
});

it("does not turn approval off in another library when the library changed before the save arrived", async () => {
  const { id, url, folder, firstId, otherId, otherPath, sha256, open } = await twoLibraries("approved", "approved");
  const there = await open(otherPath);
  const log = join(otherPath, folder, "audit", "0001.jsonl");
  const before = await readFile(log, "utf8");
  const result = await call("PUT", url, { yaml: off, baseSha256: sha256, libraryId: firstId });
  noDecisionText(result.body);
  namesNoLibrary(result.body, firstId, otherId);
  expect(await there.getGovernance(id)).toMatchObject({ yaml: on, sha256 });
  expect(await there.hasPictureCommentApproval(id)).toBe(true);
  expect(await readFile(log, "utf8")).toBe(before);
  const here = await open(path);
  expect(await here.getGovernance(id)).toMatchObject({ yaml: on, sha256 });
  expect(await here.hasPictureCommentApproval(id)).toBe(true);
  expect(result.statusCode).toBe(409);
  expect(result.json().error).toMatchObject(otherLibrary);
});

it("keeps accepting an ordinary save that names no library (documented limit for older screens)", async () => {
  const { id, url, otherId, otherPath, sha256, open } = await twoLibraries("approved", "approved");
  const there = await open(otherPath);
  const result = await call("PUT", url, { yaml: off, baseSha256: sha256 });
  expect(result.statusCode, result.body).toBe(200);
  expect(result.json().pictureCommentsApproved).toBe(false);
  expect(result.json().libraryId).toBe(otherId);
  // Nothing in such a save says which library it was made for, so it lands in the open one.
  expect(await there.getGovernance(id)).toMatchObject({ yaml: off });
  expect(await there.hasPictureCommentApproval(id)).toBe(false);
  const here = await open(path);
  expect(await here.getGovernance(id)).toMatchObject({ yaml: on, sha256 });
  expect(await here.hasPictureCommentApproval(id)).toBe(true);
});

it.each([
  ["first raw, other approved", "raw", "approved"],
  ["first approved, other raw", "approved", "raw"],
] as const)("says which library a status belongs to when the library changed before the read (%s)", async (_run, first, other) => {
  const { id, url, folder, firstId, otherId, otherPath, sha256, open } = await twoLibraries(first, other);
  expect((await call("GET", url)).json()).toMatchObject({ yaml: on, sha256, pictureCommentsApproved: first === "approved" });
  const there = await open(otherPath);
  const log = join(otherPath, folder, "audit", "0001.jsonl");
  const before = await readFile(log, "utf8");
  const refused = await call("GET", `${url}?libraryId=${firstId}`);
  const read = await call("GET", url);
  for (const response of [refused, read]) noDecisionText(response.body);
  expect(refused.body).not.toContain("pictureCommentsApproved");
  namesNoLibrary(refused.body, firstId, otherId);
  expect(await there.hasPictureCommentApproval(id)).toBe(other === "approved");
  expect(await there.getGovernance(id)).toMatchObject({ yaml: on, sha256 });
  expect(await readFile(log, "utf8")).toBe(before);
  expect(read.statusCode, read.body).toBe(200);
  expect(read.json()).toMatchObject({ libraryId: otherId, sha256, pictureCommentsApproved: other === "approved" });
  expect(refused.statusCode).toBe(409);
  expect(refused.json().error).toMatchObject(otherLibrary);
});

it("does not approve another library's encrypted project when the library changed before an enable arrived, locked or unlocked there", async () => {
  const { id, url, folder, firstId, otherId, otherPath, sha256, open } = await twoLibraries("off", "off", true);
  expect((await call("GET", url)).json()).toMatchObject({ yaml: off, sha256, pictureCommentsApproved: false });
  const there = await open(otherPath);
  const log = join(otherPath, folder, "audit", "0001.jsonl");
  const send = () => call("PUT", url, { yaml: on, baseSha256: sha256, pictureComments: enable });
  let before = await readFile(log, "utf8");
  // The new opening holds no key. A locked project answers as locked before the edit is judged, as it does today.
  const locked = await send();
  noDecisionText(locked.body);
  expect(await there.hasPictureCommentApproval(id)).toBe(false);
  expect(await there.getGovernance(id)).toMatchObject({ yaml: off, sha256 });
  expect(await readFile(log, "utf8")).toBe(before);
  expect(locked.statusCode).toBe(423);
  expect(locked.json().error.code).toBe("PROJECT_LOCKED");

  // The copied folder carries its own wrapped key, so the same passphrase opens it here.
  expect((await call("POST", `/projects/${id}/unlock`, { secret })).statusCode).toBe(200);
  // The unlock is audited, and so is the backup it starts. Wait for that, then read the log again.
  await svc.state.idle();
  before = await readFile(log, "utf8");
  const result = await send();
  noDecisionText(result.body);
  namesNoLibrary(result.body, firstId, otherId);
  expect(await there.hasPictureCommentApproval(id)).toBe(false);
  expect(await there.getGovernance(id)).toMatchObject({ yaml: off, sha256 });
  expect(await readFile(log, "utf8")).toBe(before);
  expect(result.statusCode).toBe(409);
  expect(result.json().error).toMatchObject(libraryUnnamed);
});

/** The library-level facts a refused request must leave as they were: the rules file and the project's log. */
async function untouched(root: string, folder: string) {
  const rules = join(root, folder, "governance.yaml");
  const log = join(root, folder, "audit", "0001.jsonl");
  const before = [await readFile(rules, "utf8"), await readFile(log, "utf8")];
  return async () => expect([await readFile(rules, "utf8"), await readFile(log, "utf8")]).toEqual(before);
}

it("refuses a rules read that names its library in a malformed way, reading nothing", async () => {
  const { repo, url, libraryId } = await project();
  const read = vi.spyOn(repo, "getGovernance");
  const verify = vi.spyOn(repo, "hasPictureCommentApproval");
  // An empty value is not "absent", and a repeated value is not its first copy, even when both copies are right.
  const queries = ["libraryId=", "libraryId", `libraryId=${libraryId}&libraryId=${libraryId}`, `libraryId=${"x".repeat(65)}`];
  const responses = [];
  for (const query of queries) responses.push(await call("GET", `${url}?${query}`));
  expect(read).not.toHaveBeenCalled();
  expect(verify).not.toHaveBeenCalled();
  for (const response of responses) {
    expect(response.headers.etag).toBeUndefined();
    expect(response.body).not.toMatch(/"(?:yaml|sha256|pictureCommentsApproved)"/);
  }
  for (const response of responses) {
    expect(response.statusCode, response.body).toBe(400);
    expect(response.json().error.code).toBe("VALIDATION");
  }
});

it("refuses a rules save that names its library in a malformed way, writing nothing", async () => {
  const { id, repo, base, url, libraryId } = await project();
  const unchanged = await untouched(path, repo.getProject(id).folder);
  const write = vi.spyOn(repo, "setGovernance");
  const read = vi.spyOn(repo, "getGovernance");
  const verify = vi.spyOn(repo, "hasPictureCommentApproval");
  const values = [null, "", 7, true, {}, [], [libraryId], { id: libraryId }, "x".repeat(65)];
  const responses = [];
  for (const value of values) {
    responses.push(await call("PUT", url, { yaml: off + "# Edited rules\n", baseSha256: base, libraryId: value }));
    responses.push(await call("PUT", url, { yaml: on, baseSha256: base, pictureComments: enable, libraryId: value }));
  }
  expect(write).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
  expect(verify).not.toHaveBeenCalled();
  await unchanged();
  for (const response of responses) {
    noPrivateText(response.body);
    expect(response.statusCode, response.body).toBe(400);
    expect(response.json().error.code).toBe("VALIDATION");
  }
});

it("counts a library named only in the address of a save, or inside the decision, as naming none", async () => {
  const { id, repo, base, url, libraryId } = await project();
  const unchanged = await untouched(path, repo.getProject(id).folder);
  // A save reads its body only: the address names the open library here, and the decision is still refused.
  const decision = await call("PUT", `${url}?libraryId=${libraryId}`, { yaml: on, baseSha256: base, pictureComments: enable });
  const inside = await call("PUT", url, { yaml: on, baseSha256: base, pictureComments: { ...enable, libraryId } });
  for (const response of [decision, inside]) noPrivateText(response.body);
  expect(await repo.hasPictureCommentApproval(id)).toBe(false);
  await unchanged();
  // An ordinary save is accepted, here even with another library in its address.
  const ordinary = await call("PUT", `${url}?libraryId=synthetic-other-library`, { yaml: off + "# Edited rules\n", baseSha256: base });
  expect(ordinary.json()).toMatchObject({ libraryId, pictureCommentsApproved: false });
  expect(ordinary.statusCode, ordinary.body).toBe(200);
  expect(inside.statusCode).toBe(400);
  expect(inside.json().error.code).toBe("VALIDATION");
  expect(decision.statusCode).toBe(409);
  expect(decision.json().error).toMatchObject(libraryUnnamed);
});

it("takes a name of 64 characters as a well-formed name of another library", async () => {
  const { id, repo, base, url, libraryId } = await project();
  const unchanged = await untouched(path, repo.getProject(id).folder);
  const name = "y".repeat(64);
  const read = await call("GET", `${url}?libraryId=${name}`);
  const save = await call("PUT", url, { yaml: on, baseSha256: base, pictureComments: enable, libraryId: name });
  noPrivateText(save.body);
  for (const response of [read, save]) namesNoLibrary(response.body, name, libraryId);
  expect(await repo.hasPictureCommentApproval(id)).toBe(false);
  await unchanged();
  for (const response of [read, save]) {
    expect(response.statusCode, response.body).toBe(409);
    expect(response.json().error).toMatchObject(otherLibrary);
  }
});

it("answers a save for another library as such before the open library's read-only refusal", async () => {
  const { folder, firstId, otherId, otherPath, sha256, url } = await twoLibraries("off", "off");
  expect((await call("POST", "/libraries/close")).statusCode).toBe(200);
  const file = join(otherPath, "library.json");
  const meta = JSON.parse(await readFile(file, "utf8"));
  await writeFile(file, JSON.stringify({ ...meta, formatVersion: 99 }));
  expect((await call("POST", "/libraries/open", { path: otherPath })).json()).toMatchObject({ mode: "read-only" });
  const unchanged = await untouched(otherPath, folder);
  const ordinary = await call("PUT", url, { yaml: off + "# Edited rules\n", baseSha256: sha256, libraryId: firstId });
  const decision = await call("PUT", url, { yaml: on, baseSha256: sha256, pictureComments: enable, libraryId: firstId });
  for (const response of [ordinary, decision]) noDecisionText(response.body);
  for (const response of [ordinary, decision]) namesNoLibrary(response.body, firstId, otherId);
  await unchanged();
  for (const response of [ordinary, decision]) {
    expect(response.statusCode, response.body).toBe(409);
    expect(response.json().error).toMatchObject(otherLibrary);
  }
});

it("answers a read or save for another library as such when the open library lacks the project", async () => {
  const { url, base, libraryId } = await project();
  expect((await call("POST", "/libraries", { path: join(tmp, "Third"), name: "Third" })).statusCode).toBe(200);
  const read = await call("GET", `${url}?libraryId=${libraryId}`);
  const save = await call("PUT", url, { yaml: on, baseSha256: base, pictureComments: enable, libraryId });
  noPrivateText(save.body);
  for (const response of [read, save]) namesNoLibrary(response.body, libraryId, svc.state.requireSession().lib.id);
  expect(svc.state.requireSession().repo.listProjects()).toEqual([]);
  for (const response of [read, save]) {
    expect(response.statusCode, response.body).toBe(409);
    expect(response.json().error).toMatchObject(otherLibrary);
  }
});

it("answers a decision for another library as such when the project is locked in the open one", async () => {
  const { id, url, folder, firstId, otherPath, sha256, open } = await twoLibraries("off", "off", true);
  const there = await open(otherPath);
  const unchanged = await untouched(otherPath, folder);
  const read = await call("GET", `${url}?libraryId=${firstId}`);
  const decision = await call("PUT", url, { yaml: on, baseSha256: sha256, pictureComments: enable, libraryId: firstId });
  const ordinary = await call("PUT", url, { yaml: off + "# Edited rules\n", baseSha256: sha256, libraryId: firstId });
  for (const response of [read, decision, ordinary]) noDecisionText(response.body);
  for (const response of [read, decision, ordinary]) namesNoLibrary(response.body, firstId, svc.state.requireSession().lib.id);
  expect(await there.hasPictureCommentApproval(id)).toBe(false);
  await unchanged();
  for (const response of [read, decision, ordinary]) {
    expect(response.statusCode, response.body).toBe(409);
    expect(response.json().error).toMatchObject(otherLibrary);
  }
});

it("answers a save for another library as such before judging a malformed decision or a missing version", async () => {
  const { id, url, folder, firstId, otherPath, sha256, open } = await twoLibraries("off", "off");
  const there = await open(otherPath);
  const unchanged = await untouched(otherPath, folder);
  const malformed = await call("PUT", url, { yaml: on, baseSha256: sha256, pictureComments: { action: "approve" }, libraryId: firstId });
  const unreasoned = await call("PUT", url, { yaml: on, baseSha256: sha256, pictureComments: { ...enable, reason: "" }, libraryId: firstId });
  const versionless = await call("PUT", url, { yaml: on, pictureComments: enable, libraryId: firstId });
  const ordinaryVersionless = await call("PUT", url, { yaml: off + "# Edited rules\n", libraryId: firstId });
  const all = [malformed, unreasoned, versionless, ordinaryVersionless];
  for (const response of all) noDecisionText(response.body);
  for (const response of all) namesNoLibrary(response.body, firstId, svc.state.requireSession().lib.id);
  expect(await there.hasPictureCommentApproval(id)).toBe(false);
  await unchanged();
  for (const response of all) {
    expect(response.statusCode, response.body).toBe(409);
    expect(response.json().error).toMatchObject(otherLibrary);
  }
});

it("answers a save for another library as such before judging its rules text or its reason", async () => {
  const { id, url, folder, firstId, otherPath, sha256, open } = await twoLibraries("off", "off");
  const there = await open(otherPath);
  const unchanged = await untouched(otherPath, folder);
  const textless = await call("PUT", url, { baseSha256: sha256, libraryId: firstId });
  const overlong = await call("PUT", url, { yaml: off + "# Edited rules\n", baseSha256: sha256, reason: "r".repeat(2001), libraryId: firstId });
  const all = [textless, overlong];
  for (const response of all) namesNoLibrary(response.body, firstId, svc.state.requireSession().lib.id);
  expect(await there.hasPictureCommentApproval(id)).toBe(false);
  await unchanged();
  for (const response of all) {
    expect(response.statusCode, response.body).toBe(409);
    expect(response.json().error).toMatchObject(otherLibrary);
  }
});

/** A save whose body is a JSON list: it names no library, so it keeps today's order of refusals. */
const sendList = (at: string) => svc.app.inject({ method: "PUT", url: at, payload: [], headers: { authorization: `Bearer ${token}` } });

it("keeps today's answer for a save whose body is not an object and whose project is missing", async () => {
  await project();
  const missing = await sendList("/projects/no-such-project/governance");
  expect(missing.statusCode, missing.body).toBe(404);
  expect(missing.json().error.code).toBe("NOT_FOUND");
});

it("keeps today's answer for a save whose body is not an object in a read-only library", async () => {
  const { url } = await project();
  expect((await call("POST", "/libraries/close")).statusCode).toBe(200);
  const file = join(path, "library.json");
  const meta = JSON.parse(await readFile(file, "utf8"));
  await writeFile(file, JSON.stringify({ ...meta, formatVersion: 99 }));
  expect((await call("POST", "/libraries/open", { path })).json()).toMatchObject({ mode: "read-only" });
  for (const response of [await sendList(url), await sendList("/projects/no-such-project/governance")]) {
    expect(response.statusCode, response.body).toBe(409);
    expect(response.json().error.code).toBe("READ_ONLY");
  }
});

it("reads nothing of the open library and lets nothing of it leave when a request names another library", async () => {
  const { url, folder, firstId, otherId, otherPath, sha256, open } = await twoLibraries("approved", "approved");
  const there = await open(otherPath);
  const unchanged = await untouched(otherPath, folder);
  const read = vi.spyOn(there, "getGovernance");
  const verify = vi.spyOn(there, "hasPictureCommentApproval");
  const write = vi.spyOn(there, "setGovernance");
  const refusedRead = await call("GET", `${url}?libraryId=${firstId}`);
  const body = { yaml: revised, pictureComments: carry, libraryId: firstId };
  const single = await call("PUT", url, { ...body, baseSha256: sha256 });
  // Several If-Match tags make the save read the current version before anything else today.
  const listed = await svc.app.inject({
    method: "PUT", url, payload: body,
    headers: { authorization: `Bearer ${token}`, "if-match": `"${"0".repeat(64)}", "${sha256}"` },
  });
  const all = [refusedRead, single, listed];
  expect(read).not.toHaveBeenCalled();
  expect(verify).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  await unchanged();
  for (const response of all) {
    expect(response.headers.etag).toBeUndefined();
    expect(response.body).not.toContain(sha256);
    expect(response.body).not.toMatch(/"(?:yaml|sha256|pictureCommentsApproved)"/);
    noDecisionText(response.body);
    namesNoLibrary(response.body, firstId, otherId);
  }
  for (const response of all) {
    expect(response.statusCode, response.body).toBe(409);
    expect(response.json().error).toMatchObject(otherLibrary);
  }
});

it("names the library in every answer of the rules read and save", async () => {
  const { url, base, libraryId, put } = await project();
  const unnamedRead = await call("GET", url);
  const namedRead = await call("GET", `${url}?libraryId=${libraryId}`);
  const ordinary = await call("PUT", url, { yaml: off + "# Edited rules\n", baseSha256: base, libraryId });
  const approval = await put(on, ordinary.json().sha256, enable);
  const carried = await put(revised, approval.json().sha256, carry);
  const all = [unnamedRead, namedRead, ordinary, approval, carried];
  for (const response of all) expect(response.json().libraryId, response.body).toBe(libraryId);
  expect(carried.json().pictureCommentsApproved).toBe(true);
  for (const response of all) expect(response.statusCode, response.body).toBe(200);
});

it("names the library that was read, not the one open when the answer leaves", async () => {
  const { url, firstId, otherPath, sha256, open } = await twoLibraries("approved", "approved");
  const here = svc.state.requireWritable().repo;
  const verify = here.hasPictureCommentApproval.bind(here);
  let switched = false;
  vi.spyOn(here, "hasPictureCommentApproval").mockImplementationOnce(async (...args) => {
    const approved = await verify(...args);
    await open(otherPath);
    switched = true;
    return approved;
  });
  const read = await call("GET", url);
  expect(switched).toBe(true);
  expect(svc.state.requireSession().lib.id).not.toBe(firstId);
  expect(read.json()).toMatchObject({ libraryId: firstId, sha256, pictureCommentsApproved: false });
  expect(read.statusCode, read.body).toBe(200);
});

// FR-1109 (2): a save of the rules while another library is opened. Each save names the first library.
const savesDuringSwitch = [
  ["an ordinary save", "approved", off, undefined],
  ["a carry", "approved", revised, carry],
  ["an enable", "off", on, enable],
] as const;

/** The rules saves a project's log gained since this was called. The log only grows: what was there stays, byte for byte. */
async function savesAudited(root: string, folder: string) {
  const log = join(root, folder, "audit", "0001.jsonl");
  const before = await readFile(log, "utf8");
  return async () => {
    const now = await readFile(log, "utf8");
    expect(now.startsWith(before)).toBe(true);
    const added = now.slice(before.length).split("\n").filter(Boolean).map((line) => JSON.parse(line) as { projectId?: string; details?: Record<string, unknown> });
    return added.filter((event) => event.details?.op === "project.governance");
  };
}

it.each(savesDuringSwitch)("writes nothing anywhere when the library changes before the write of %s", async (_run, rules, yaml, decision) => {
  const { id, url, folder, firstId, otherId, otherPath, sha256, open } = await twoLibraries(rules, rules);
  const before = { yaml: rules === "approved" ? on : off, sha256 };
  const otherUntouched = await untouched(otherPath, folder);
  const here = svc.state.requireWritable().repo;
  const read = here.getGovernance.bind(here);
  const write = vi.spyOn(here, "setGovernance");
  let switched = false;
  // Several If-Match tags make the save read the current version: the only wait before its write.
  vi.spyOn(here, "getGovernance").mockImplementationOnce(async (...args) => {
    const current = await read(...args);
    await open(otherPath);
    switched = true;
    return current;
  });
  const result = await svc.app.inject({
    method: "PUT", url, payload: { yaml, libraryId: firstId, ...(decision ? { pictureComments: decision } : {}) },
    headers: { authorization: `Bearer ${token}`, "if-match": `"${"0".repeat(64)}", "${sha256}"` },
  });
  expect(switched).toBe(true);
  expect(svc.state.requireSession().lib.id).toBe(otherId);
  // The library open at the moment of the write is not the one the save was made for.
  const there = svc.state.requireWritable().repo;
  expect(await there.getGovernance(id)).toMatchObject(before);
  expect(await there.hasPictureCommentApproval(id)).toBe(rules === "approved");
  await otherUntouched();
  noDecisionText(result.body);
  namesNoLibrary(result.body, firstId, otherId);
  const back = await open(path);
  expect(await back.getGovernance(id)).toMatchObject(before);
  expect(await back.hasPictureCommentApproval(id)).toBe(rules === "approved");
  expect(result.statusCode, result.body).toBe(409);
  expect(result.json().error.reason).toBeUndefined();
  if (decision) {
    // A decision is stopped by the check that its session is still the open one, before any write is tried.
    expect(write).not.toHaveBeenCalled();
    expect(result.json().error.code).toBe("CONFLICT");
    expect(result.json().error.message).toBe(new GovernanceConflictError().message);
  } else {
    expect(result.json().error.code).toBe("LIBRARY_CLOSED");
    expect(result.json().error.message).toBe(LIBRARY_CLOSED_TEXT);
  }
});

it.each(savesDuringSwitch)("keeps %s in the library it was written to when the library changes before the answer leaves", async (_run, rules, yaml, decision) => {
  const { id, url, folder, firstId, otherId, otherPath, sha256, open } = await twoLibraries(rules, rules);
  const otherUntouched = await untouched(otherPath, folder);
  const audited = await savesAudited(path, folder);
  const here = svc.state.requireWritable().repo;
  const save = here.setGovernance.bind(here);
  let switched = false;
  vi.spyOn(here, "setGovernance").mockImplementationOnce(async (...args) => {
    const saved = await save(...args);
    await open(otherPath);
    switched = true;
    return saved;
  });
  const result = await call("PUT", url, { yaml, baseSha256: sha256, libraryId: firstId, ...(decision ? { pictureComments: decision } : {}) });
  expect(switched).toBe(true);
  expect(svc.state.requireSession().lib.id).toBe(otherId);
  const there = svc.state.requireWritable().repo;
  expect(await there.getGovernance(id)).toMatchObject({ yaml: rules === "approved" ? on : off, sha256 });
  expect(await there.hasPictureCommentApproval(id)).toBe(rules === "approved");
  await otherUntouched();
  noDecisionText(result.body);
  const back = await open(path);
  // The save is audited once, in the library it was made for, as the kind of save it was.
  const saves = await audited();
  expect(saves).toHaveLength(1);
  expect(saves[0]).toMatchObject({ projectId: id });
  expect(saves[0]!.details!.pictureComments).toEqual(decision && { v: 1, action: decision.action, beforeSha256: sha256, afterSha256: (await back.getGovernance(id)).sha256 });
  expect((await back.getGovernance(id)).yaml).toBe(yaml);
  expect(await back.hasPictureCommentApproval(id)).toBe(decision !== undefined);
  if (decision) {
    // Today's answer for a decision whose session is gone when its proof is checked: the decision is written,
    // approved and audited in its own library and still answered as a conflict. Recorded here, not judged right.
    expect(result.statusCode, result.body).toBe(409);
    namesNoLibrary(result.body, firstId, otherId);
    expect(result.json().error.code).toBe("CONFLICT");
    expect(result.json().error.reason).toBeUndefined();
  } else {
    expect(result.statusCode, result.body).toBe(200);
    // The answer names the library that was written, not the one open as the answer leaves.
    expect(result.json()).toMatchObject({ libraryId: firstId, pictureCommentsApproved: false });
  }
});

it.each(savesDuringSwitch.slice(1))("drops the proof of %s when the library changes while it is checked", async (_run, rules, yaml, decision) => {
  const { id, url, folder, firstId, otherId, otherPath, sha256, open } = await twoLibraries(rules, rules);
  const otherUntouched = await untouched(otherPath, folder);
  const audited = await savesAudited(path, folder);
  const here = svc.state.requireWritable().repo;
  const verify = here.hasPictureCommentApproval.bind(here);
  let proven: boolean | undefined;
  vi.spyOn(here, "hasPictureCommentApproval").mockImplementationOnce(async (...args) => {
    const approved = await verify(...args);
    await open(otherPath);
    proven = approved;
    return approved;
  });
  const result = await call("PUT", url, { yaml, baseSha256: sha256, libraryId: firstId, pictureComments: decision });
  // The proof itself held: only the change of library stands between it and the answer.
  expect(proven).toBe(true);
  // The status before the texts: an answer that kept the proof fails here, by its own name.
  expect(result.statusCode, result.body).toBe(409);
  expect(svc.state.requireSession().lib.id).toBe(otherId);
  const there = svc.state.requireWritable().repo;
  expect(await there.getGovernance(id)).toMatchObject({ yaml: rules === "approved" ? on : off, sha256 });
  expect(await there.hasPictureCommentApproval(id)).toBe(rules === "approved");
  await otherUntouched();
  noDecisionText(result.body);
  namesNoLibrary(result.body, firstId, otherId);
  const back = await open(path);
  // The decision is audited once, in the library it was made for.
  const saves = await audited();
  expect(saves).toHaveLength(1);
  expect(saves[0]).toMatchObject({ projectId: id });
  expect(saves[0]!.details!.pictureComments).toEqual({ v: 1, action: decision!.action, beforeSha256: sha256, afterSha256: (await back.getGovernance(id)).sha256 });
  expect((await back.getGovernance(id)).yaml).toBe(yaml);
  expect(await back.hasPictureCommentApproval(id)).toBe(true);
  expect(result.json().error.code).toBe("CONFLICT");
  expect(result.json().error.reason).toBeUndefined();
});

it("refuses a decision that names no library with a refusal of its own, after the input checks", async () => {
  const { id, repo, base, url, libraryId, approve } = await project();
  const unnamedEnable = await call("PUT", url, { yaml: on, baseSha256: base, pictureComments: enable });
  expect(await repo.hasPictureCommentApproval(id)).toBe(false);
  const sha256 = await approve();
  const unnamedCarry = await call("PUT", url, { yaml: revised, baseSha256: sha256, pictureComments: carry });
  expect((await repo.getGovernance(id)).yaml).toBe(on);
  // The neighbouring refusals, each for a request that names the open library, keep their own answers.
  const looser = revised.replace("consent: { instagramPictureComments: true }", "consent: { instagramPictureComments: true, requireStatus: false }");
  const malformed = await call("PUT", url, { yaml: on, baseSha256: sha256, pictureComments: { action: "approve" }, libraryId });
  const versionless = await call("PUT", url, { yaml: revised, pictureComments: carry, libraryId });
  const unreasoned = await call("PUT", url, { yaml: looser, baseSha256: sha256, pictureComments: carry, libraryId });
  // And unnamed, each input fault still answers what it answers today.
  const malformedUnnamed = await call("PUT", url, { yaml: on, baseSha256: sha256, pictureComments: { action: "approve" } });
  const versionlessUnnamed = await call("PUT", url, { yaml: revised, pictureComments: carry });
  const neighbours = [malformed, versionless, unreasoned, malformedUnnamed, versionlessUnnamed];
  for (const response of [unnamedEnable, unnamedCarry, ...neighbours]) noPrivateText(response.body);
  for (const response of [unnamedEnable, unnamedCarry]) namesNoLibrary(response.body, libraryId);
  expect((await repo.getGovernance(id)).yaml).toBe(on);
  expect(await repo.hasPictureCommentApproval(id)).toBe(true);
  for (const response of neighbours) {
    expect(response.json().error.reason).toBeUndefined();
    expect(response.statusCode, response.body).toBe(400);
    expect(response.json().error.code).toBe("VALIDATION");
  }
  for (const response of [unnamedEnable, unnamedCarry]) {
    expect(response.statusCode, response.body).toBe(409);
    expect(response.json().error).toMatchObject(libraryUnnamed);
  }
});

it("places the refusal of an unnamed decision before the check that the session is still the open one", async () => {
  const { id, url, libraryId, approve } = await project();
  const sha256 = await approve();
  let reopens = 0;
  // Several If-Match tags make the save read the current version; the library is closed and opened again meanwhile.
  const reopenDuringRead = () => {
    const { repo } = svc.state.requireWritable();
    const read = repo.getGovernance.bind(repo);
    vi.spyOn(repo, "getGovernance").mockImplementationOnce(async (...args) => {
      const current = await read(...args);
      expect((await call("POST", "/libraries/close")).statusCode).toBe(200);
      expect((await call("POST", "/libraries/open", { path })).statusCode).toBe(200);
      reopens++;
      return current;
    });
  };
  const send = (named: boolean) => svc.app.inject({
    method: "PUT", url, payload: { yaml: revised, pictureComments: carry, ...(named ? { libraryId } : {}) },
    headers: { authorization: `Bearer ${token}`, "if-match": `"${"0".repeat(64)}", "${sha256}"` },
  });
  reopenDuringRead();
  const named = await send(true);
  reopenDuringRead();
  const unnamed = await send(false);
  expect(reopens).toBe(2);
  namesNoLibrary(unnamed.body, libraryId);
  const reopened = svc.state.requireWritable().repo;
  expect((await reopened.getGovernance(id)).yaml).toBe(on);
  expect(await reopened.hasPictureCommentApproval(id)).toBe(true);
  expect(named.statusCode, named.body).toBe(409);
  expect(named.json().error.code).toBe("CONFLICT");
  expect(named.json().error.reason).toBeUndefined();
  expect(unnamed.statusCode, unnamed.body).toBe(409);
  expect(unnamed.json().error).toMatchObject(libraryUnnamed);
});

/**
 * FR-1221 (2): another session object stands in the open one's place, with the same library, repository and closing
 * signal unless `over` says otherwise; the returned function puts the true session back. The product never makes this
 * state: every replacement of the session closes the old library first, so the guard's other clauses answer for it
 * too. It exists only so that the clause "the session is still the open one" is held by itself.
 */
function standIn(over: Partial<NonNullable<LibraryService["state"]["session"]>> = {}) {
  const s = svc.state.session!;
  svc.state.session = { ...s, ...over };
  const back = () => {
    svc.state.session = s;
  };
  onTestFinished(back); // a second net only: each test puts the session back itself, before the service is closed
  return back;
}

it("answers a carry as a conflict when the session is no longer the open one once its proof is checked, the library neither closed nor closing", async () => {
  const { id, repo, get, put, approve } = await project();
  const sha256 = await approve();
  const verify = repo.hasPictureCommentApproval.bind(repo);
  let proof: boolean | undefined;
  let back = () => {};
  vi.spyOn(repo, "hasPictureCommentApproval").mockImplementationOnce(async (...args) => {
    proof = await verify(...args);
    back = standIn();
    return proof;
  });
  let response: Awaited<ReturnType<typeof put>>;
  try {
    response = await put(revised, sha256, carry);
  } finally {
    back();
  }
  expect(proof).toBe(true);
  // Today's answer for a decision whose session is gone when its proof is checked: the decision is written and
  // approved in its own library and still answered as a conflict. Recorded here, not judged right.
  expect(response.statusCode, response.body).toBe(409);
  expect(response.json().error.code).toBe("CONFLICT");
  expect(response.json().error.message).toBe(new GovernanceConflictError().message);
  expect(response.json().error.reason).toBeUndefined();
  expect((await repo.getGovernance(id)).yaml).toBe(revised);
  expect(await repo.hasPictureCommentApproval(id)).toBe(true);
  expect((await get()).json()).toMatchObject({ yaml: revised, pictureCommentsApproved: true });
});

it("shows approval as off when the session is no longer the open one once the proof of a read is checked, and as on again for the open one", async () => {
  const { repo, get, approve } = await project();
  const sha256 = await approve();
  const verify = repo.hasPictureCommentApproval.bind(repo);
  let proof: boolean | undefined;
  let back = () => {};
  vi.spyOn(repo, "hasPictureCommentApproval").mockImplementationOnce(async (...args) => {
    proof = await verify(...args);
    back = standIn();
    return proof;
  });
  let response: Awaited<ReturnType<typeof get>>;
  try {
    response = await get();
  } finally {
    back();
  }
  expect(proof).toBe(true);
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json()).toMatchObject({ yaml: on, sha256, pictureCommentsApproved: false });
  expect((await get()).json()).toMatchObject({ yaml: on, sha256, pictureCommentsApproved: true });
});

it("writes nothing for a decision when the session is no longer the open one before its write, the library neither closed nor closing", async () => {
  const { id, url, repo, libraryId, get, approve } = await project();
  const sha256 = await approve();
  const read = repo.getGovernance.bind(repo);
  const write = vi.spyOn(repo, "setGovernance");
  let replaced = false;
  let back = () => {};
  // Several If-Match tags make the save read the current version: the only wait before its write.
  vi.spyOn(repo, "getGovernance").mockImplementationOnce(async (...args) => {
    const current = await read(...args);
    back = standIn();
    replaced = true;
    return current;
  });
  let response: Awaited<ReturnType<typeof get>>;
  try {
    response = await svc.app.inject({
      method: "PUT", url, payload: { yaml: revised, libraryId, pictureComments: carry },
      headers: { authorization: `Bearer ${token}`, "if-match": `"${"0".repeat(64)}", "${sha256}"` },
    });
  } finally {
    back();
  }
  expect(replaced).toBe(true);
  expect(response.statusCode, response.body).toBe(409);
  expect(response.json().error.code).toBe("CONFLICT");
  expect(response.json().error.message).toBe(new GovernanceConflictError().message);
  expect(response.json().error.reason).toBeUndefined();
  expect(write).not.toHaveBeenCalled();
  expect(await repo.getGovernance(id)).toMatchObject({ yaml: on, sha256 });
  expect(await repo.hasPictureCommentApproval(id)).toBe(true);
  expect((await get()).json()).toMatchObject({ yaml: on, sha256, pictureCommentsApproved: true });
});

// A save that is written never has unmet rules to name: rules that a project which is not encrypted cannot meet are
// refused before the write, and an encrypted project has none. So what the answer's list is asked of shows only in who
// is asked: the stand-in's repository has this one method, which refuses, and anything else asked of it would throw.
it("asks the unmet rules of a save's answer of the library the save was written to, not of the session open when the answer leaves", async () => {
  const { id, repo, base, url, libraryId } = await project();
  const edited = off + "# Edited rules\n";
  const save = repo.setGovernance.bind(repo);
  const asked = vi.spyOn(repo, "getProject");
  const askedOfTheStandIn = vi.fn((pid: string): never => {
    throw new Error(`the stand-in session was asked for project ${pid}`);
  });
  let askedBeforeTheWrite = -1;
  let back = () => {};
  vi.spyOn(repo, "setGovernance").mockImplementationOnce(async (...args) => {
    const saved = await save(...args);
    askedBeforeTheWrite = asked.mock.calls.length;
    back = standIn({ repo: { getProject: askedOfTheStandIn } as never });
    return saved;
  });
  let response: Awaited<ReturnType<typeof call>>;
  try {
    response = await call("PUT", url, { yaml: edited, baseSha256: base, libraryId, reason: "Synthetic change 5120" });
  } finally {
    back();
  }
  expect(askedBeforeTheWrite).toBeGreaterThanOrEqual(0);
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json()).toMatchObject({ unmet: [], pictureCommentsApproved: false, libraryId });
  expect(askedOfTheStandIn).not.toHaveBeenCalled();
  expect(asked.mock.calls.slice(askedBeforeTheWrite)).toContainEqual([id]);
  expect((await repo.getGovernance(id)).yaml).toBe(edited);
});

it("answers a named read or save between a close and the next open as no library open", async () => {
  const { url, base, libraryId } = await project();
  expect((await call("POST", "/libraries/close")).statusCode).toBe(200);
  const read = await call("GET", `${url}?libraryId=${libraryId}`);
  const save = await call("PUT", url, { yaml: on, baseSha256: base, pictureComments: enable, libraryId });
  const other = await call("PUT", url, { yaml: on, baseSha256: base, pictureComments: enable, libraryId: "synthetic-other-library" });
  // Even a malformed name: with no library open there is nothing to compare it with.
  const malformedRead = await call("GET", `${url}?libraryId=`);
  const malformedSave = await call("PUT", url, { yaml: on, baseSha256: base, pictureComments: enable, libraryId: null });
  for (const response of [save, other, malformedSave]) noPrivateText(response.body);
  for (const response of [read, save, other, malformedRead, malformedSave]) {
    expect(response.statusCode, response.body).toBe(503);
    expect(response.json().error.code).toBe("LIBRARY_OFFLINE");
  }
});

it("accepted limit: a decision for a library that was closed and opened again is accepted", async () => {
  const { id, base, libraryId, put } = await project();
  expect((await call("POST", "/libraries/close")).statusCode).toBe(200);
  expect((await call("POST", "/libraries/open", { path })).statusCode).toBe(200);
  const saved = await put(on, base, enable);
  expect(await svc.state.requireWritable().repo.hasPictureCommentApproval(id)).toBe(true);
  expect(saved.json()).toMatchObject({ libraryId, pictureCommentsApproved: true });
  expect(saved.statusCode, saved.body).toBe(200);
});

it("accepted limit: a copy of a library that keeps its library id cannot be told apart from the original", async () => {
  const { id, base, url, libraryId } = await project();
  expect((await call("POST", "/libraries/close")).statusCode).toBe(200);
  const copy = join(tmp, "Copy");
  await cp(path, copy, { recursive: true });
  const opened = await call("POST", "/libraries/open", { path: copy });
  expect(opened.json()).toMatchObject({ libraryId });
  await svc.state.idle();
  // Prepared for the original; the copy answers to the same library id.
  const saved = await call("PUT", url, { yaml: on, baseSha256: base, pictureComments: enable, libraryId });
  expect(await svc.state.requireWritable().repo.hasPictureCommentApproval(id)).toBe(true);
  expect(saved.json()).toMatchObject({ libraryId, pictureCommentsApproved: true });
  expect(saved.statusCode, saved.body).toBe(200);
});

it("keeps a refused decision's reason and approver out of the answer and the log", async () => {
  await svc.close();
  svc = await start(true);
  expect((await call("POST", "/libraries/open", { path })).statusCode).toBe(200);
  const { url, base, libraryId } = await project();
  const other = await call("PUT", url, { yaml: on, baseSha256: base, pictureComments: enable, libraryId: "synthetic-other-library" });
  const unnamed = await call("PUT", url, { yaml: on, baseSha256: base, pictureComments: enable });
  for (const response of [other, unnamed]) noPrivateText(response.body);
  namesNoLibrary(other.body, "synthetic-other-library", libraryId);
  namesNoLibrary(unnamed.body, libraryId);
  expect(logs).not.toBe("");
  noPrivateText(logs);
  expect(other.statusCode, other.body).toBe(409);
  expect(other.json().error).toMatchObject(otherLibrary);
  expect(unnamed.statusCode, unnamed.body).toBe(409);
  expect(unnamed.json().error).toMatchObject(libraryUnnamed);
});
