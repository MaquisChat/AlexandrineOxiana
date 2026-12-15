import { copyFile, open, readFile, rename, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Project } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OPEN_GOV, PASS, auditEvents, makeKit, makeProject, type Kit } from "../export/test-kit.js";
import { AUDIT_REASONS_FILE, readProjectReasons, reasonKey, reasonMac, sealedReasonLine } from "./audit-reasons.js";
import { AnchorStore } from "./audit-store.js";
import { GovernanceConflictError } from "./governance-edit.js";
import { projectDataKey } from "./repo.js";
import { seams } from "./testing.js";

const ON = OPEN_GOV.replace("consent:", "consent:\n  instagramPictureComments: true");
const REVISED = ON + "# Revised study rules\n";
const REASON = "Amendment (Ana)";
let kit: Kit;
let anchors: AnchorStore;

beforeEach(async () => {
  kit = await makeKit("ao-picture-comment-evidence-");
  anchors = AnchorStore.forConfigDir(kit.lib.appConfigDir);
});
afterEach(async () => {
  vi.restoreAllMocks();
  seams.failAuditAppendFor = undefined;
  await kit.close();
});

const file = (p: Project, path: string) => join(kit.lib.root, p.folder, path);
const approved = (p: Project) => kit.repo.hasPictureCommentApproval(p.id);

async function enable(p: Project) {
  const { sha256 } = await kit.repo.getGovernance(p.id);
  return kit.repo.setGovernance(p.id, ON, {
    baseSha256: sha256,
    pictureComments: { action: "enable", reason: "Amendment", by: "Ana" },
  });
}

async function grant(encrypted = false) {
  const p = await makeProject(kit, OPEN_GOV, encrypted);
  const edit = await enable(p);
  expect(await approved(p)).toBe(true);
  return { p, edit };
}

async function linkRules(p: Project) {
  const path = file(p, "governance.yaml");
  const saved = file(p, "saved-rules.yaml");
  await rename(path, saved);
  await symlink(saved, path);
}

describe("evidence for Instagram picture comments", () => {
  it("checks the requested rules revision when a status read waits behind a carry", async () => {
    const { p, edit } = await grant();
    expect(await kit.repo.hasPictureCommentApproval(p.id, edit.sha256)).toBe(true);
    // Queue the read from outside the carry's turn while it verifies the prior approval.
    let checking!: () => void;
    const started = new Promise<void>((resolve) => { checking = resolve; });
    const read = AnchorStore.prototype.readAll;
    vi.spyOn(AnchorStore.prototype, "readAll").mockImplementationOnce(async function (this: AnchorStore) {
      checking();
      return read.call(this);
    });
    const saving = kit.repo.setGovernance(p.id, REVISED, { baseSha256: edit.sha256, pictureComments: { action: "carry" } });
    await started;
    const queued = kit.repo.hasPictureCommentApproval(p.id, edit.sha256);
    const next = await saving;
    expect(await queued).toBe(false);
    expect(await kit.repo.hasPictureCommentApproval(p.id, next.sha256)).toBe(true);
    expect(await kit.repo.hasPictureCommentApproval(p.id, edit.sha256)).toBe(false);
  });

  it("refuses malformed revisions without normalizing or coercing them", async () => {
    const { p, edit: { sha256 } } = await grant();
    const malformed = ["", sha256.toUpperCase(), sha256 + "\n", null, [sha256]];
    const results = await Promise.all(malformed.map((value) => kit.repo.hasPictureCommentApproval(p.id, value as string)));
    expect(results).toEqual(malformed.map(() => false));
  });

  it("keeps the reason sealed and makes approval unavailable while locked", async () => {
    const { p, edit } = await grant(true);
    const events = await auditEvents(kit, p);
    const event = events.find((e) => e.details?.op === "project.governance")!;
    const { key } = projectDataKey(kit.repo, p.id)!;
    const mac = reasonMac(key, REASON);
    expect(event.details).toMatchObject({ reasonGiven: true, reasonMac: mac });
    expect(event.details).not.toHaveProperty("reasonSha256");
    const path = file(p, AUDIT_REASONS_FILE);
    const reasons = await readProjectReasons(path, key, p.id);
    expect(reasons.get(reasonKey(event.seq, event.hash))).toMatchObject({ reasonMac: mac, text: REASON });
    expect(await readFile(path, "utf8")).not.toContain("Amendment");
    expect(JSON.stringify([edit, events, await kit.repo.getGovernance(p.id)])).not.toContain("Amendment");

    await kit.repo.lockProject(p.id);
    expect(await approved(p)).toBe(false);
    expect(await kit.repo.hasPictureCommentApproval(p.id, edit.sha256)).toBe(false);
    await kit.repo.unlockProject(p.id, PASS);
    expect(await approved(p)).toBe(true);
  });

  it.each(["missing", "unreadable", "sequence", "hash", "digest", "text"])(
    "checks the original sealed reason even after carrying approval (damaged field: %s)",
    async (damage) => {
      const { p, edit } = await grant(true);
      await kit.repo.setGovernance(p.id, REVISED, { baseSha256: edit.sha256, pictureComments: { action: "carry" } });
      expect(await approved(p)).toBe(true);
      const path = file(p, AUDIT_REASONS_FILE);
      if (damage === "missing") await rename(path, path + ".missing");
      else if (damage === "unreadable") await writeFile(path, "damaged\n");
      else {
        // Keep a valid seal. Only the specified field disagrees with the grant.
        const { key, keyId } = projectDataKey(kit.repo, p.id)!;
        const reasons = await readProjectReasons(path, key, p.id);
        expect(reasons.size).toBe(1);
        const r = [...reasons.values()][0]!;
        if (damage === "sequence") r.seq++;
        if (damage === "hash") r.hash = "0".repeat(64);
        if (damage === "digest") r.reasonMac = reasonMac(key, "Other reason");
        if (damage === "text") r.text = "Other reason";
        await writeFile(path, sealedReasonLine(key, keyId, p.id, r) + "\n");
      }
      expect(await approved(p)).toBe(false);
    },
  );

  it.each([false, true])("keeps linked rules off even when a public write restores approved bytes (encrypted: %s)", async (encrypted) => {
    const { p, edit } = await grant(encrypted);
    await linkRules(p);
    const request = { action: "store", store: { identifiable: false, hasLocation: false } } as const;
    const replaceTarget = (yaml: string) => kit.repo.mutate(p.id, request, (tx) => tx.writeFile(`${p.folder}/saved-rules.yaml`, yaml));
    const linked = await approved(p);
    await replaceTarget(OPEN_GOV);
    expect(await kit.repo.getGovernanceText(p.id)).toBe(OPEN_GOV);
    await replaceTarget(ON);
    expect(await kit.repo.getGovernanceText(p.id)).toBe(ON);
    expect([linked, await approved(p)]).toEqual([false, false]);
    await expect(kit.repo.setGovernance(p.id, REVISED, {
      baseSha256: edit.sha256, pictureComments: { action: "carry" },
    })).rejects.toBeInstanceOf(GovernanceConflictError);
  });

  it("refuses to enable from a link to ordinary off rules", async () => {
    const p = await makeProject(kit);
    await linkRules(p);
    await expect(enable(p)).rejects.toBeInstanceOf(GovernanceConflictError);
    expect(await kit.repo.getGovernanceText(p.id)).toBe(OPEN_GOV);
  });

  it.each(["read", "carry"])("rejects a link substituted while checking approval (%s)", async (action) => {
    const { p, edit } = await grant();
    const read = AnchorStore.prototype.readAll;
    vi.spyOn(AnchorStore.prototype, "readAll").mockImplementationOnce(async function (this: AnchorStore) {
      await linkRules(p);
      return read.call(this);
    });
    if (action === "read") expect(await approved(p)).toBe(false);
    else await expect(kit.repo.setGovernance(p.id, REVISED, {
      baseSha256: edit.sha256, pictureComments: { action: "carry" },
    })).rejects.toBeInstanceOf(GovernanceConflictError);
    expect(await readFile(file(p, "saved-rules.yaml"), "utf8")).toBe(ON);
  });

  it("rejects a different regular file substituted during the final rules read", async () => {
    const { p } = await grant();
    const path = file(p, "governance.yaml");
    const probe = await open(path, "r");
    const proto = Object.getPrototypeOf(probe) as { readFile(): Promise<Buffer> };
    await probe.close();
    const read = proto.readFile;
    let rulesReads = 0;
    vi.spyOn(proto, "readFile").mockImplementation(async function (this: typeof proto, ...args) {
      const raw = await read.apply(this, args);
      if (raw.toString("utf8") === ON && ++rulesReads === 2) {
        await rename(path, path + ".saved");
        await writeFile(path, OPEN_GOV);
      }
      return raw;
    });
    const result = await approved(p);
    expect(await readFile(path, "utf8")).toBe(OPEN_GOV);
    expect(result).toBe(false);
  });

  it("rejects a carry from a directly edited file even back to the formerly approved bytes", async () => {
    const { p } = await grant();
    await writeFile(file(p, "governance.yaml"), REVISED);
    expect(await approved(p)).toBe(false);
    const { sha256 } = await kit.repo.getGovernance(p.id);
    await expect(kit.repo.setGovernance(p.id, ON, {
      baseSha256: sha256, pictureComments: { action: "carry" },
    })).rejects.toBeInstanceOf(GovernanceConflictError);
    expect(await kit.repo.getGovernanceText(p.id)).toBe(REVISED);
    expect(await approved(p)).toBe(false);
  });

  it("revokes approval on a legacy save even with identical rules and an ordinary reason", async () => {
    const { p, edit } = await grant();
    await kit.repo.setGovernance(p.id, ON, { baseSha256: edit.sha256, reason: REASON });
    expect(await approved(p)).toBe(false);
    expect(await kit.repo.hasPictureCommentApproval(p.id, edit.sha256)).toBe(false);
    await kit.reopen();
    expect(await approved(p)).toBe(false);
  });

  it("requires the entire audit chain even when the grant and anchored head are unchanged", async () => {
    const { p } = await grant();
    const path = file(p, "audit/0001.jsonl");
    const log = await readFile(path, "utf8");
    await writeFile(path, log.replace('"actor":"tester"', '"actor":"changed"'));
    expect(await kit.repo.verifyAudit(p.id)).toMatchObject({ problem: { kind: "chain-broken" } });
    expect(await approved(p)).toBe(false);
  });

  it("does not recover approval by automatically anchoring a log whose anchor went missing", async () => {
    const { p } = await grant();
    await rename(anchors.path, anchors.path + ".missing");
    expect(await approved(p)).toBe(false);
    await kit.reopen();
    expect(await approved(p)).toBe(false);
  });

  it("requires the exact audit head even if an earlier anchor includes the approval", async () => {
    const { p } = await grant();
    const earlier = await readFile(anchors.path);
    await kit.repo.createCollection(p.id, "After approval");
    expect(await approved(p)).toBe(true);
    await writeFile(anchors.path, earlier);
    // Ordinary chain verification accepts a valid prefix from an earlier write.
    expect(await kit.repo.verifyAudit(p.id)).toMatchObject({ ok: true, anchored: true });
    expect(await approved(p)).toBe(false);
  });

  it("does not recreate evidence on reopen when the external anchor predates approval", async () => {
    const p = await makeProject(kit);
    await kit.repo.createCollection(p.id, "Before approval");
    const earlier = await readFile(anchors.path);
    await enable(p);
    expect(await approved(p)).toBe(true);
    await writeFile(anchors.path, earlier);
    expect(await approved(p)).toBe(false);
    await kit.reopen();
    expect(await approved(p)).toBe(false);
  });

  it("does not transfer approval with another project's rules, verified log and matching anchor", async () => {
    const { p } = await grant();
    const other = await makeProject(kit);
    for (const path of ["governance.yaml", "audit/0001.jsonl"]) await copyFile(file(p, path), file(other, path));
    const entries = await anchors.readAll();
    entries[`${kit.lib.id}/${other.id}`] = entries[`${kit.lib.id}/${p.id}`]!;
    await writeFile(anchors.path, JSON.stringify({ formatVersion: 1, anchors: entries }));
    await kit.reopen();
    expect(await kit.repo.verifyAudit(other.id)).toMatchObject({ ok: true, anchored: true });
    expect(await approved(other)).toBe(false);
    expect(await approved(p)).toBe(true);
  });

  it("rolls back rules and sealed evidence on audit failure and permits a clean retry", async () => {
    const p = await makeProject(kit, OPEN_GOV, true);
    const before = await auditEvents(kit, p);
    seams.failAuditAppendFor = p.id;
    await expect(enable(p)).rejects.toThrow("simulated audit append failure");
    seams.failAuditAppendFor = undefined;
    expect(await kit.repo.getGovernanceText(p.id)).toBe(OPEN_GOV);
    expect(await auditEvents(kit, p)).toEqual(before);
    const { key } = projectDataKey(kit.repo, p.id)!;
    expect((await readProjectReasons(file(p, AUDIT_REASONS_FILE), key, p.id)).size).toBe(0);
    expect(await approved(p)).toBe(false);
    await enable(p);
    expect(await approved(p)).toBe(true);
  });
});
