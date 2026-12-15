import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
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
