import { link, readFile, readdir, rename, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OPEN_GOV, makeKit, makeProject, type Kit } from "../export/test-kit.js";
import { GovernanceViolationError, PathEscapeError } from "./errors.js";
import { GovernanceConflictError } from "./governance-edit.js";
import { runMutation, type InternalMutateOptions, type MutateRequest } from "./mutate.js";
import type { RepoCore } from "./state.js";
import { SimulatedCrash, seams } from "./testing.js";
import { TxnLog } from "./txn.js";

let kit: Kit;
let id: string;
const core = () => (kit.repo as unknown as { core: RepoCore }).core;
const key = () => core().anchorKey(id);
const anchor = async () => (await core().anchors.readAll())[key()]!;
const head = () => core().state(id).audit.head!;
const request = { action: "store", store: { identifiable: false, hasLocation: false } } as const;
const stamp = { v: 1, action: "enable", beforeSha256: "1".repeat(64), afterSha256: "2".repeat(64) };
const carry = { ...stamp, action: "carry", beforeSha256: stamp.afterSha256, afterSha256: "3".repeat(64) };

// Exercise the transaction's handoff to the anchor independently of the rules editor.
async function save(pictureComments?: unknown, overrides?: InternalMutateOptions, requests: MutateRequest | MutateRequest[] = request) {
  const isCarry = pictureComments === carry;
  const prior = isCarry ? await anchor() : undefined;
  return runMutation(core(), id, requests, async () => undefined, {
    op: "project.governance",
    entity: { type: "project", id },
    governanceEdit: {
      baseSha256: isCarry ? carry.beforeSha256 : stamp.beforeSha256,
      carry: isCarry,
      conflict: () => new GovernanceConflictError(),
      ...(prior?.pictureComments ? { prior: { head: prior, pin: prior.pictureComments } } : {}),
    },
    auditDetails: pictureComments === undefined ? {} : { pictureComments },
    ...overrides,
  });
}

beforeEach(async () => {
  kit = await makeKit("ao-picture-anchor-");
  id = (await makeProject(kit)).id;
});

afterEach(async () => {
  vi.restoreAllMocks();
  seams.crashAt = undefined;
  seams.failAuditAppendFor = undefined;
  await kit.close();
});

it("pins just the committed event's sequence and hash, advances on carry and clears on an unstamped save", async () => {
  expect(await anchor()).not.toHaveProperty("pictureComments");
  const auditDetails = vi.fn(() => ({ pictureComments: stamp, reason: "Synthetic approval" }));
  await save(stamp, { auditDetails });
  expect(auditDetails).toHaveBeenCalledTimes(1);
  const enabled = head();
  const file = JSON.parse(await readFile(core().anchors.path, "utf8"));
  expect(file.formatVersion).toBe(1);
  expect(file.anchors[key()]).toEqual({ ...enabled, at: kit.clock.now.toISOString(), pictureComments: enabled });
  await save(stamp, { op: "other" });
  expect(await anchor()).toEqual({ ...head(), at: kit.clock.now.toISOString(), pictureComments: enabled });
  await save(carry);
  expect((await anchor()).pictureComments).toEqual(head());
  await save();
  expect(await anchor()).toEqual({ ...head(), at: kit.clock.now.toISOString() });
});

it("does not promote a stale pin or rebuild a missing pin when opening a later log", async () => {
  const path = core().anchors.path;
  const original = await readFile(path);
  await save(stamp);
  const earlier = await readFile(path);
  const first = head();
  await save(carry);
  const latest = head();
  await writeFile(path, earlier);
  await kit.reopen();
  expect(await anchor()).toMatchObject({ ...latest, pictureComments: first });
  for (const contents of [original, JSON.stringify({ formatVersion: 1, anchors: {} })]) {
    await writeFile(path, contents);
    await kit.reopen();
    expect(await anchor()).toMatchObject(head());
    expect(await anchor()).not.toHaveProperty("pictureComments");
  }
});

it("leaves the prior pin alone on append failure and on recovery of an interrupted carry", async () => {
  await save(stamp);
  const first = head();
  seams.failAuditAppendFor = id;
  await expect(save(carry)).rejects.toThrow("simulated audit append failure");
  seams.failAuditAppendFor = undefined;
  expect(await anchor()).toMatchObject({ ...first, pictureComments: first });
  seams.crashAt = "before-marker-delete";
  await expect(save(carry)).rejects.toThrow(SimulatedCrash);
  await kit.reopen();
  expect(head().seq).toBeGreaterThan(first.seq);
  expect(await anchor()).toMatchObject({ ...head(), pictureComments: first });
});

it("ignores a malformed pin without breaking ordinary audit checks or another project's entry", async () => {
  const other = (await makeProject(kit)).id;
  const path = core().anchors.path;
  const file = JSON.parse(await readFile(path, "utf8"));
  for (const bad of [null, "text", { ...head(), seq: 0 }, { ...head(), seq: head().seq + 1 }, { ...head(), hash: "bad" }, { ...head(), reason: "text" }]) {
    file.anchors[key()].pictureComments = bad;
    await writeFile(path, JSON.stringify(file));
    expect(await anchor()).not.toHaveProperty("pictureComments");
    expect((await kit.repo.verifyAudit(id)).ok).toBe(true);
  }
  await save(stamp);
  expect((await core().anchors.readAll())[core().anchorKey(other)]).toEqual(file.anchors[core().anchorKey(other)]);
});

it("requires a single project store decision and a well-formed stamp", async () => {
  for (const invalid of [{ v: 2 }, { action: "other" }, { beforeSha256: "bad" }, { afterSha256: 1 }, { afterSha256: stamp.beforeSha256 }, { extra: 1 }]) {
    await save(stamp);
    expect((await anchor()).pictureComments).toEqual(head());
    await save({ ...stamp, ...invalid });
    expect(await anchor()).not.toHaveProperty("pictureComments");
  }
  await save(stamp, { entity: { type: "project", id: "different" } });
  expect(await anchor()).not.toHaveProperty("pictureComments");
  await save(stamp, undefined, { action: "view" });
  expect(await anchor()).not.toHaveProperty("pictureComments");
  await save(stamp, undefined, [request, request]);
  expect(await anchor()).not.toHaveProperty("pictureComments");
});

const on = OPEN_GOV.replace("consent:", "consent:\n  instagramPictureComments: true");
const rules = () => `${core().state(id).rel}/governance.yaml`;

async function enable() {
  const { sha256 } = await kit.repo.getGovernance(id);
  const enabled = await kit.repo.setGovernance(id, on, {
    baseSha256: sha256, pictureComments: { action: "enable", reason: "Approved study", by: "Ada" },
  });
  expect(await kit.repo.hasPictureCommentApproval(id)).toBe(true);
  return enabled.sha256;
}

const carryEdit = (baseSha256: string) => kit.repo.setGovernance(id, on + "# revision\n", {
  baseSha256, pictureComments: { action: "carry" },
});

it.each(["missing anchor", "different head", "different pin"])("does not carry after a last-minute anchor change (%s)", async (change) => {
  const base = await enable();
  const prior = await anchor();
  await kit.repo.mutate(id, request, async () => undefined);
  const store = core().anchors;
  const set = store.set.bind(store);
  vi.spyOn(store, "set").mockImplementationOnce(async (...args) => {
    const file = JSON.parse(await readFile(store.path, "utf8"));
    if (change === "missing anchor") delete file.anchors[key()];
    if (change === "different head") file.anchors[key()] = prior;
    if (change === "different pin") file.anchors[key()].pictureComments = head();
    await writeFile(store.path, JSON.stringify(file));
    await set(...args);
  });
  await carryEdit(base);
  expect(await kit.repo.hasPictureCommentApproval(id)).toBe(false);
  expect(await anchor()).not.toHaveProperty("pictureComments");
  expect((await kit.repo.verifyAudit(id)).ok).toBe(true);
  await kit.reopen();
  expect(await kit.repo.hasPictureCommentApproval(id)).toBe(false);
});

it.each(["changed", "missing"])("refuses a carry if the file is %s when the transaction backs it up", async (change) => {
  const base = await enable();
  const prior = await anchor();
  const replace = TxnLog.prototype.replaced;
  vi.spyOn(TxnLog.prototype, "replaced").mockImplementationOnce(async function (this: TxnLog, ...args) {
    if (change === "changed") await writeFile(args[0], OPEN_GOV);
    else await rename(args[0], args[0] + ".aside");
    return replace.apply(this, args);
  });
  await expect(carryEdit(base)).rejects.toBeInstanceOf(GovernanceConflictError);
  expect(await anchor()).toEqual(prior);
  expect((await kit.repo.getGovernance(id)).yaml).toBe(change === "changed" ? OPEN_GOV : "");
  expect((await readdir(join(kit.lib.root, ".tmp"))).filter((file) => file.startsWith("txn-"))).toEqual([]);
  await kit.reopen();
  expect(await kit.repo.hasPictureCommentApproval(id)).toBe(false);
  expect(core().state(id).recoveryPending).toBeFalsy();
});

it.each(["write", "append", "trash", "destroy", "copy", "alias", "hard link"])("reserves the rules file for Governance (%s)", async (method) => {
  const base = await enable();
  const folder = core().state(id).rel;
  const path = rules();
  if (method === "alias") await symlink(core().abs(folder), core().abs(`${folder}/alias`), "junction");
  if (method === "hard link") await link(core().abs(path), core().abs(`${folder}/Sources/other`));
  // Appending at the project root already fails the parent containment check.
  const refusal = method === "append" ? PathEscapeError : GovernanceViolationError;
  await expect(kit.repo.mutate(id, request, async (tx) => {
    if (method === "write") return tx.writeFile(`${folder}/./governance.yaml`, OPEN_GOV);
    if (method === "append") return tx.appendLine(path, "# edit");
    if (method === "trash") return tx.trash(path);
    if (method === "destroy") return tx.destroy(path);
    if (method === "copy") return tx.copyFile(core().abs(path), path);
    if (method === "alias") return tx.writeFile(`${folder}/alias/governance.yaml`, OPEN_GOV);
    return tx.appendLine(`${folder}/Sources/other`, "# edit");
  }, { op: "project.governance", entity: { type: "project", id } })).rejects.toBeInstanceOf(refusal);
  expect((await kit.repo.getGovernance(id)).yaml).toBe(on);
  await carryEdit(base);
  expect(await kit.repo.hasPictureCommentApproval(id)).toBe(true);
  await kit.repo.setGovernance(id, OPEN_GOV, { baseSha256: (await kit.repo.getGovernance(id)).sha256 });
  expect(await kit.repo.hasPictureCommentApproval(id)).toBe(false);
});
