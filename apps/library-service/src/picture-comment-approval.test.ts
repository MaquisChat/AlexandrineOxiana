import { cp, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deviceDeps } from "@ao/library";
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

function call(method: "GET" | "POST" | "PUT", url: string, payload?: Record<string, unknown>) {
  return svc.app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload });
}

function start() {
  return createService({ token, deps: { ...deviceDeps(join(tmp, "config")), settleMs: 0 }, worker: null, logLevel: "silent" });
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
  const { repo } = svc.state.requireWritable();
  const base = (await repo.getGovernance(id)).sha256;
  const url = `/projects/${id}/governance`;
  const get = () => call("GET", url);
  const put = (yaml: string, baseSha256: string, pictureComments: typeof enable | typeof carry) =>
    call("PUT", url, { yaml, baseSha256, pictureComments });
  const approve = async () => {
    const saved = await repo.setGovernance(id, on, { baseSha256: base, pictureComments: enable });
    expect(await repo.hasPictureCommentApproval(id)).toBe(true);
    return saved.sha256;
  };
  return { id, repo, base, url, get, put, approve };
}

function noPrivateText(text: string) {
  expect(text).not.toContain(enable.reason);
  expect(text).not.toContain(enable.by);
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
  const { id, url, folder, firstId, otherPath, sha256, open } = await twoLibraries("off", "off");
  expect((await call("GET", url)).json()).toMatchObject({ yaml: off, sha256, pictureCommentsApproved: false });
  // The enable was prepared from that read. No event is read here, so its sender has not seen the switch.
  const there = await open(otherPath);
  const log = join(otherPath, folder, "audit", "0001.jsonl");
  const before = await readFile(log, "utf8");
  const result = await call("PUT", url, { yaml: on, baseSha256: sha256, pictureComments: enable, ...(named ? { libraryId: firstId } : {}) });
  noDecisionText(result.body);
  expect(await there.hasPictureCommentApproval(id)).toBe(false);
  expect(await there.getGovernance(id)).toMatchObject({ yaml: off, sha256 });
  expect(await readFile(log, "utf8")).toBe(before);
  expect(result.statusCode).toBe(named ? 409 : 400);
  expect(result.json().error.code).toBe(named ? "LIBRARY_CLOSED" : "VALIDATION");
});

it.each([
  ["approved", "without naming a library", false],
  ["approved", "naming the first library", true],
  ["raw", "without naming a library", false],
  ["raw", "naming the first library", true],
] as const)("does not carry approval into another library whose own rules are %s (%s)", async (other, _run, named) => {
  const { id, url, folder, firstId, otherPath, sha256, open } = await twoLibraries("approved", other);
  const there = await open(otherPath);
  const log = join(otherPath, folder, "audit", "0001.jsonl");
  const before = await readFile(log, "utf8");
  const result = await call("PUT", url, { yaml: revised, baseSha256: sha256, pictureComments: carry, ...(named ? { libraryId: firstId } : {}) });
  noDecisionText(result.body);
  expect(await there.getGovernance(id)).toMatchObject({ yaml: on, sha256 });
  expect(await there.hasPictureCommentApproval(id)).toBe(other === "approved");
  expect(await readFile(log, "utf8")).toBe(before);
  const here = await open(path);
  expect(await here.getGovernance(id)).toMatchObject({ yaml: on, sha256 });
  expect(await here.hasPictureCommentApproval(id)).toBe(true);
  expect(result.statusCode).toBe(named ? 409 : 400);
  expect(result.json().error.code).toBe(named ? "LIBRARY_CLOSED" : "VALIDATION");
});

it("does not turn approval off in another library when the library changed before the save arrived", async () => {
  const { id, url, folder, firstId, otherPath, sha256, open } = await twoLibraries("approved", "approved");
  const there = await open(otherPath);
  const log = join(otherPath, folder, "audit", "0001.jsonl");
  const before = await readFile(log, "utf8");
  const result = await call("PUT", url, { yaml: off, baseSha256: sha256, libraryId: firstId });
  noDecisionText(result.body);
  expect(await there.getGovernance(id)).toMatchObject({ yaml: on, sha256 });
  expect(await there.hasPictureCommentApproval(id)).toBe(true);
  expect(await readFile(log, "utf8")).toBe(before);
  const here = await open(path);
  expect(await here.getGovernance(id)).toMatchObject({ yaml: on, sha256 });
  expect(await here.hasPictureCommentApproval(id)).toBe(true);
  expect(result.statusCode).toBe(409);
  expect(result.json().error.code).toBe("LIBRARY_CLOSED");
});

it("keeps accepting an ordinary save that names no library (documented limit for older screens)", async () => {
  const { id, url, otherPath, sha256, open } = await twoLibraries("approved", "approved");
  const there = await open(otherPath);
  const result = await call("PUT", url, { yaml: off, baseSha256: sha256 });
  expect(result.statusCode, result.body).toBe(200);
  expect(result.json().pictureCommentsApproved).toBe(false);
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
  expect(await there.hasPictureCommentApproval(id)).toBe(other === "approved");
  expect(await there.getGovernance(id)).toMatchObject({ yaml: on, sha256 });
  expect(await readFile(log, "utf8")).toBe(before);
  expect(read.statusCode, read.body).toBe(200);
  expect(read.json()).toMatchObject({ libraryId: otherId, sha256, pictureCommentsApproved: other === "approved" });
  expect(refused.statusCode).toBe(409);
  expect(refused.json().error.code).toBe("LIBRARY_CLOSED");
});

it("does not approve another library's encrypted project when the library changed before an enable arrived, locked or unlocked there", async () => {
  const { id, url, folder, otherPath, sha256, open } = await twoLibraries("off", "off", true);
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
  expect(await there.hasPictureCommentApproval(id)).toBe(false);
  expect(await there.getGovernance(id)).toMatchObject({ yaml: off, sha256 });
  expect(await readFile(log, "utf8")).toBe(before);
  expect(result.statusCode).toBe(400);
  expect(result.json().error.code).toBe("VALIDATION");
});
