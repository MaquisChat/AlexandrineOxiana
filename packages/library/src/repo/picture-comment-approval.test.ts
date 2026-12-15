import { link, mkdir, readFile, rename, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { makeKit, makeProject, OPEN_GOV, type Kit } from "../export/test-kit.js";
import { AUDIT_REASONS_FILE, readProjectReasons, reasonKey, reasonMac, reasonSha256, sealedReasonLine, type SealedReason } from "./audit-reasons.js";
import type { AuditInput, Head } from "./audit-store.js";
import { verifyPictureCommentApproval } from "./picture-comment-approval.js";
import { loadProjectFolder, RepoCore } from "./state.js";

const A = "a".repeat(64), B = "b".repeat(64), C = "c".repeat(64);
const control = "consent.instagramPictureComments";
const why = "Study amendment 𐐀 (second stage)";
const by = "Reviewer (PI)";
const text = `${why} (${by})`;
const fields = (reason: string, approver: string) => JSON.stringify(["pictureComments.v1", reason, approver]);
const plain = reasonSha256(fields(why, by));
const stamp = { v: 1, action: "enable", beforeSha256: A, afterSha256: B };
const enable = { pictureComments: stamp, pictureCommentFields: plain, loosened: [control], reason: text };
const carry = (beforeSha256 = B, afterSha256 = C) => ({
  pictureComments: { v: 1, action: "carry", beforeSha256, afterSha256 },
  changes: beforeSha256 === afterSha256 ? 0 : 1,
});

let kit: Kit;
afterEach(async () => { await kit.close(); });

// Use the real segment, anchor and sealing formats. Synthetic events let each
// malformed claim be tested with an otherwise intact, anchored chain.
async function fixture(encrypted = false) {
  kit = await makeKit("ao-picture-approval-");
  const project = await makeProject(kit, OPEN_GOV, encrypted);
  const core = new RepoCore(kit.lib, kit.ring, {});
  const { st } = (await loadProjectFolder(core, basename(project.folder)))!;
  const base = core.auditBase(st, kit.clock.now.toISOString());
  let pin: Head | undefined;
  const anchor = async (head: Head, pictureComments?: Head) => {
    const value = { seq: head.seq, hash: head.hash, at: base.at, pictureComments };
    await writeFile(core.anchors.path, JSON.stringify({ formatVersion: 1, anchors: { [core.anchorKey(project.id)]: value } }));
  };
  const record = async (details: Record<string, unknown>, overrides: Partial<AuditInput> = {}) => {
    const { event } = await st.audit.append({
      ...base, action: "store", entity: { type: "project", id: project.id }, decision: { result: "allow" },
      details: { op: "project.governance", txn: `txn-${st.audit.head!.seq}`, changes: 1, ...details }, ...overrides,
    });
    if (details.pictureComments) pin = { seq: event.seq, hash: event.hash };
    await anchor(event, pin);
    return event;
  };
  const check = (sha = B, onVerified?: (head: Head, pin: Head) => void) =>
    core.serial(() => verifyPictureCommentApproval(core, st, sha, onVerified));
  return { core, st, record, check, anchor, segment: join(st.audit.dir, "0001.jsonl") };
}

it("follows each carry back to its enable across unrelated events and identical saves", async () => {
  const { check, record } = await fixture();
  expect(await check()).toBe(false);
  await record(enable, { decision: { result: "allow_with_conditions", conditions: [] } });
  expect(await check()).toBe(true);
  await record({ op: "tag.create" });
  await record(carry(B, B));
  await record({ ...carry(), loosened: ["captureMethods"], reason: "Other reason" });
  expect(await check(C)).toBe(true);
  expect(await check()).toBe(false);
  await record(carry(A, C));
  expect(await check(C)).toBe(false);
});

it.each([
  ["different project", { projectId: "other" }],
  ["different entity", { entity: { type: "project", id: "other" } }],
  ["wrong action", { action: "project.acknowledge" }],
  ["denied", { decision: { result: "deny" } }],
] as const)("rejects a claim on a %s event", async (_, override) => {
  const { record, check } = await fixture();
  await record(enable, override);
  expect(await check()).toBe(false);
});

it.each([
  ["other operation", { op: "attention.set-aside" }],
  ["blank transaction", { txn: " " }],
  ["no changes", { changes: 0 }],
  ["other control", { loosened: ["captureMethods"] }],
  ["pooled reason", { loosened: ["captureMethods", control] }],
  ["new violation", { violations: [{ control: "captureMethods" }] }],
  ["repair", { repairedUnreadable: true }],
  ["invisible text", { reason: "\u0301\u3164\0\u200b" }],
  ["non-text reason", { reason: [text] }],
  ["missing field digest", { pictureCommentFields: undefined }],
  ["wrong field digest", { pictureCommentFields: A }],
  ["mixed reason formats", { reasonGiven: true, reasonMac: A }],
  ["unknown version", { pictureComments: { ...stamp, v: 2 } }],
  ["unchanged rules", { pictureComments: { ...stamp, beforeSha256: B }, changes: 0 }],
  ["malformed hash", { pictureComments: { ...stamp, beforeSha256: "x" } }],
] as const)("rejects an invalid enable with %s", async (_, changes) => {
  const { record, check } = await fixture();
  await record({ ...enable, ...changes });
  expect(await check()).toBe(false);
});

it.each([
  ["older save", { changes: 0 }, "store"],
  ["disable", { pictureComments: { ...stamp, action: "disable" } }, "store"],
  ["restore", { op: "project.restore" }, "project.restored"],
  ...["audit.anchor-missing", "audit.anchor-mismatch", "audit.trimmed-incomplete-line", "txn.resolve"]
    .map((action) => [action, { op: action }, action] as const),
] as const)("does not carry an old approval across %s", async (_, details, action) => {
  const { record, check } = await fixture();
  await record(enable);
  await record(details, { action });
  await record(carry());
  expect(await check(C)).toBe(false);
});

it("does not grant from a carry alone, even with an unrelated reason", async () => {
  const { record, check } = await fixture();
  await record({ ...carry(), loosened: ["captureMethods"], reason: "other" });
  expect(await check(C)).toBe(false);
});

it("rejects replay of an earlier transaction after disable, accepts a fresh one", async () => {
  const { record, check } = await fixture();
  const first = await record(enable);
  await record({});
  await record(first.details!);
  expect(await check()).toBe(false);
  await record(enable);
  expect(await check()).toBe(true);
});

it("checks the entire raw log and refuses even a partial trailing record", async () => {
  const { record, check, segment } = await fixture();
  await record(enable);
  const raw = await readFile(segment, "utf8");
  await writeFile(segment, raw.replace("project.create", "project.other"));
  expect(await check()).toBe(false);
  await writeFile(segment, raw + "bad line\n");
  expect(await check()).toBe(false);
  await writeFile(segment, raw + "{");
  expect(await check()).toBe(false);
});

it("requires the exact held and external heads even when a prefix still verifies", async () => {
  const { core, st, record, check, anchor } = await fixture();
  const { seq, hash } = await record(enable);
  const first = { seq, hash };
  await record({ op: "tag.create" });
  const head = st.audit.head!;
  for (const wrong of [first, { ...head, hash: A }, { ...head, seq: 42 }]) {
    st.audit.head = wrong;
    expect(await check()).toBe(false);
    st.audit.head = head;
    await anchor(wrong, first);
    expect(await check()).toBe(false);
    await anchor(head, first);
    expect(await check()).toBe(true);
  }
  for (const wrong of [undefined, head, { seq: first.seq, hash: A }, { seq: 42, hash: first.hash }]) {
    await anchor(head, wrong);
    expect(await check()).toBe(false);
  }
  for (const raw of ['{"anchors":{}}', "{"]) {
    await writeFile(core.anchors.path, raw);
    expect(await check()).toBe(false);
  }
});

it("fails closed while the project is held for recovery or the log is unverified", async () => {
  const { st, record, check } = await fixture();
  await record(enable);
  st.recoveryPending = true;
  expect(await check()).toBe(false);
  st.recoveryPending = false;
  st.auditUnverified = true;
  expect(await check()).toBe(false);
});

it("requires the unlocked project's sealed text, sequence, hash and keyed digest of the original enable", async () => {
  const { core, st, record, check } = await fixture(true);
  const { key, keyId } = core.key(st);
  await record(enable);
  expect(await check()).toBe(false);
  const path = core.abs(`${st.rel}/${AUDIT_REASONS_FILE}`);
  await mkdir(dirname(path), { recursive: true });
  const mac = reasonMac(key, text);
  for (const reason of [
    { text, reasonSha256: reasonSha256(text) },
    { text, reasonMac: reasonMac(key, "other") },
    { text: "\u2800", reasonMac: reasonMac(key, "\u2800") },
    { text, reasonMac: mac, reason: text },
    { text, reasonMac: mac, reasonGiven: false },
  ]) {
    const { text: value, ...details } = reason;
    const { seq, hash } = await record({ pictureComments: stamp, pictureCommentFields: reasonMac(key, fields(why, by)), loosened: [control], reasonGiven: true, ...details });
    const line = sealedReasonLine(key, keyId, st.project.id, { seq, hash, text: value, ...details });
    await writeFile(path, line + "\n");
    expect(await check()).toBe(false);
  }
  const { seq, hash } = await record({ pictureComments: stamp, pictureCommentFields: reasonMac(key, fields(why, by)), loosened: [control], reasonGiven: true, reasonMac: mac });
  await record(carry());
  expect(await check(C)).toBe(false);
  const seal = (overrides: Partial<SealedReason>) =>
    writeFile(path, sealedReasonLine(key, keyId, st.project.id, { seq, hash, text, reasonMac: mac, ...overrides }) + "\n");
  for (const wrong of [{ seq: seq + 1 }, { hash: A }, { text: "another reason" }, { reasonMac: B }, { reasonMac: undefined, reasonSha256: reasonSha256(text) }]) {
    await seal(wrong);
    expect(await check(C)).toBe(false);
  }
  await seal({});
  expect(await check(C)).toBe(true);
  kit.ring.markLocking(keyId, () => true);
  expect(await check(C)).toBe(false);
  kit.ring.clear();
  expect(await check(C)).toBe(false);
});

it("requires exactly one sealed reason for the enable even when the last copy matches", async () => {
  const { core, st, record, check } = await fixture(true);
  const { key, keyId } = core.key(st);
  const mac = reasonMac(key, text);
  const { seq, hash } = await record({ pictureComments: stamp, pictureCommentFields: reasonMac(key, fields(why, by)), loosened: [control], reasonGiven: true, reasonMac: mac });
  const path = core.abs(`${st.rel}/${AUDIT_REASONS_FILE}`);
  await mkdir(dirname(path), { recursive: true });
  const line = (overrides: Partial<SealedReason>) =>
    sealedReasonLine(key, keyId, st.project.id, { seq, hash, text, reasonMac: mac, ...overrides }) + "\n";
  const other = line({ seq: seq + 1 });
  const good = line({});
  await writeFile(path, other + good + other);
  expect(await check()).toBe(true);
  await writeFile(path, line({ text: "mismatch" }) + other + good);
  expect((await readProjectReasons(path, key, st.project.id)).get(reasonKey(seq, hash))?.text).toBe(text);
  expect(await check()).toBe(false);
  await writeFile(path, good.repeat(3));
  expect(await check()).toBe(false);
});

it.each([false, true])("binds two visible trimmed fields even with nested punctuation (encrypted: %s)", async (encrypted) => {
  const { core, st, record, check } = await fixture(encrypted);
  const projectKey = encrypted ? core.key(st) : undefined;
  const path = core.abs(`${st.rel}/${AUDIT_REASONS_FILE}`);
  if (encrypted) await mkdir(dirname(path), { recursive: true });
  for (const [reason, approver, combined, expected] of [
    [why, by, text, true],
    ["", "Reviewer", " (Reviewer)", false],
    ["no approver", "", "no approver", false],
    ["Reason", "\u200b", "Reason (\u200b)", false],
    ["\0", "Reviewer", "\0 (Reviewer)", false],
    [" Why", "Reviewer", " Why (Reviewer)", false],
    ["Why", "Reviewer ", "Why (Reviewer )", false],
    [why, "Other", text, false],
  ] as const) {
    const pair = fields(reason, approver);
    const pictureCommentFields = projectKey ? reasonMac(projectKey.key, pair) : reasonSha256(pair);
    if (projectKey) {
      const { key, keyId } = projectKey;
      const mac = reasonMac(key, combined);
      const { seq, hash } = await record({ pictureComments: stamp, pictureCommentFields, loosened: [control], reasonGiven: true, reasonMac: mac });
      await writeFile(path, sealedReasonLine(key, keyId, st.project.id, { seq, hash, text: combined, reasonMac: mac }) + "\n");
    } else await record({ ...enable, pictureCommentFields, reason: combined });
    expect.soft(await check()).toBe(expected);
  }
});

it("rejects field evidence on a carry", async () => {
  const { record, check } = await fixture();
  await record(enable);
  await record({ ...carry(), pictureCommentFields: plain });
  expect(await check(C)).toBe(false);
});

it("requires a final newline between two nonempty valid audit segments", async () => {
  const { record, check, segment } = await fixture();
  const first = await readFile(segment);
  await record(enable);
  const second = (await readFile(segment)).subarray(first.length);
  await writeFile(segment, first);
  await writeFile(join(dirname(segment), "0002.jsonl"), second);
  expect(await check()).toBe(true);
  await writeFile(segment, first.subarray(0, -1));
  expect(await check()).toBe(false);
});

it("checks the final newline of every segment, including one before an empty segment", async () => {
  const { record, check, segment } = await fixture();
  await record(enable);
  const raw = await readFile(segment);
  await writeFile(segment, raw.subarray(0, -1));
  await writeFile(join(dirname(segment), "0002.jsonl"), "");
  expect(await check()).toBe(false);
});

it.each(["audit", "reasons"])("rejects linked %s evidence and directories, including complete files", async (source) => {
  const { core, st, record, check, segment } = await fixture(source === "reasons");
  let path = segment;
  if (source === "audit") await record(enable);
  else {
    const { key, keyId } = core.key(st);
    const mac = reasonMac(key, text);
    const { seq, hash } = await record({ pictureComments: stamp, pictureCommentFields: reasonMac(key, fields(why, by)), loosened: [control], reasonGiven: true, reasonMac: mac });
    path = core.abs(`${st.rel}/${AUDIT_REASONS_FILE}`);
    await mkdir(dirname(path), { recursive: true });
    const line = sealedReasonLine(key, keyId, st.project.id, { seq, hash, text, reasonMac: mac });
    await writeFile(path, line);
    expect(await check()).toBe(false);
    await writeFile(path, line + "\n");
  }
  expect(await check()).toBe(true);
  const dir = dirname(path);
  await rename(dir, dir + "-saved");
  await symlink(dir + "-saved", dir, "dir");
  expect.soft(await check()).toBe(false);
  await rename(dir, dir + "-link");
  await rename(dir + "-saved", dir);
  await rename(path, path + "-saved");
  await symlink(path + "-saved", path);
  expect.soft(await check()).toBe(false);
  await rename(path, path + "-link");
  await link(path + "-saved", path);
  expect.soft(await check()).toBe(false);
});

it("returns the exact verified head and proof pin only for a successful check", async () => {
  const { record, check } = await fixture();
  const { seq, hash } = await record(enable);
  const last = await record({ op: "tag.create" });
  const results: Head[][] = [];
  const receive = (head: Head, pin: Head) => results.push([head, pin]);
  expect(await check(C, receive)).toBe(false);
  expect(results).toEqual([]);
  expect(await check(B, receive)).toBe(true);
  expect(results).toEqual([[{ seq: last.seq, hash: last.hash }, { seq, hash }]]);
});
