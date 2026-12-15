import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OPEN_GOV, PASS, auditEvents, makeKit, makeProject, type Kit } from "../export/test-kit.js";
import { AUDIT_REASONS_FILE, readProjectReasons, reasonKey, reasonMac, reasonSha256 } from "./audit-reasons.js";
import { AnchorStore } from "./audit-store.js";
import { GovernanceViolationError, InvalidInputError, ProjectLockedError, ReadOnlyLibraryError } from "./errors.js";
import { GovernanceConflictError, GovernanceLooseningError } from "./governance-edit.js";
import { projectDataKey } from "./repo.js";
import { openTestRepo } from "./testing.js";
import { TxnLog } from "./txn.js";

const CONTROL = "consent.instagramPictureComments";
const ON = OPEN_GOV.replace("consent:", "consent:\n  instagramPictureComments: true");
const OFF = ON.replace("instagramPictureComments: true", "instagramPictureComments: false");
const NEEDS_REASON = "This change loosens the project's rules, so it needs a reason.";
const REASON = "Study amendment 𐐀\nIncludes replies";

let kit: Kit;
beforeEach(async () => {
  kit = await makeKit("ao-picture-comment-governance-");
});
afterEach(async () => {
  vi.restoreAllMocks();
  await kit.close();
});

describe("Instagram picture comments in project rules", () => {
  it("uses the governance text supplied before creation waits in the write queue", async () => {
    const input = { name: "Study", governanceYaml: OFF, encryption: { enabled: false } };
    const creating = kit.repo.createProject(input);
    input.governanceYaml = ON;
    const { project } = await creating;
    expect(await kit.repo.getGovernanceText(project.id)).toBe(OFF);
  });

  it("writes the exact text checked at creation even if a second read would enable comments", async () => {
    let reads = 0;
    const { project } = await kit.repo.createProject({
      name: "Study",
      encryption: { enabled: false },
      get governanceYaml() {
        return ++reads === 1 ? OFF : ON;
      },
    });
    expect(await kit.repo.getGovernanceText(project.id)).toBe(OFF);
  });

  it.each([false, true])("audits a refusal to start enabled (encrypted: %s)", async (encrypted) => {
    const name = "Study";
    await expect(makeProject(kit, ON, encrypted, name)).rejects.toThrow(new GovernanceViolationError(NEEDS_REASON));
    expect(kit.repo.listProjects()).toEqual([]);
    expect(await readdir(join(kit.lib.root, "Projects"))).toEqual([]);
    const { events, verify } = await kit.repo.libraryAudit();
    expect(verify.ok).toBe(true);
    expect(events).toMatchObject([{
      action: "store",
      decision: { result: "deny", reason: NEEDS_REASON },
      details: { op: "project.create", name, encrypted },
    }]);
  });

  it.each([
    ["missing", undefined],
    ["whitespace", " \t\n"],
    ["invisible", "\u200b\u2060\u00ad"],
    ["fillers and combining marks", "\u2800\u3164\u0301"],
    ["control characters", "\0\u0007\u0085\u200b"],
    ["lone high surrogate", "\ud800"],
    ["lone low surrogate", "\udc00"],
    ["malformed text", "Study\ud800"],
  ] as const)("refuses raw YAML without changing the rules or audit (reason: %s)", async (_, reason) => {
    const p = await makeProject(kit, OFF);
    const base = await kit.repo.getGovernance(p.id);
    const events = await auditEvents(kit, p);
    await expect(kit.repo.setGovernance(p.id, ON, { baseSha256: base.sha256, reason })).rejects.toMatchObject({
      name: "GovernanceLooseningError",
      message: NEEDS_REASON,
      loosened: [CONTROL],
    });
    expect(await kit.repo.getGovernance(p.id)).toEqual(base);
    expect(await auditEvents(kit, p)).toEqual(events);
  });

  it("refuses an ill-formed encrypted reason before recording a digest", async () => {
    const p = await makeProject(kit, OPEN_GOV, true);
    const base = await kit.repo.getGovernance(p.id);
    const events = await auditEvents(kit, p);
    await expect(kit.repo.setGovernance(p.id, ON, { baseSha256: base.sha256, reason: "\ud800" })).rejects.toThrow(GovernanceLooseningError);
    expect(await kit.repo.getGovernance(p.id)).toEqual(base);
    expect(await auditEvents(kit, p)).toEqual(events);
  });

  it("keeps the other details of a mixed edit and hides the new path even for an exception", async () => {
    const p = await makeProject(kit);
    const base = await kit.repo.getGovernance(p.id);
    const mixed = ON.replace("downloader]", "downloader, browser_capture]") +
      `exceptions:\n  - { control: ${CONTROL}, value: true, reason: reviewed, by: pi, at: 2026-01-01T09:30:00Z }\n`;
    await expect(kit.repo.setGovernance(p.id, mixed, { baseSha256: base.sha256 })).rejects.toMatchObject({
      message: new GovernanceLooseningError(["captureMethods"], []).message,
      loosened: ["captureMethods", CONTROL, `exceptions.${CONTROL}`],
    });
  });

  it.each([false, true])("records a legacy reason without granting approval and needs none to switch off (encrypted: %s)", async (encrypted) => {
    const p = await makeProject(kit, OPEN_GOV, encrypted);
    const base = await kit.repo.getGovernance(p.id);
    const edit = await kit.repo.setGovernance(p.id, ON, { baseSha256: base.sha256, reason: REASON });
    expect(edit.loosened).toEqual([CONTROL]);
    expect(JSON.stringify(edit)).not.toContain("Study amendment");
    expect(await kit.repo.getGovernance(p.id)).toEqual({ yaml: ON, sha256: edit.sha256, file: "present" });
    const events = (await auditEvents(kit, p)).filter((e) => e.details?.op === "project.governance");
    expect(events).toMatchObject([{ projectId: p.id, action: "store", details: { loosened: [CONTROL] } }]);
    const e = events[0]!;
    expect(e.details).not.toHaveProperty("pictureComments");
    expect(await kit.repo.hasPictureCommentApproval(p.id)).toBe(false);
    if (encrypted) {
      expect(JSON.stringify(e)).not.toContain("Study amendment");
      const { key } = projectDataKey(kit.repo, p.id)!;
      const mac = reasonMac(key, REASON);
      expect(e.details).toMatchObject({ reasonGiven: true, reasonMac: mac });
      const sealed = await readProjectReasons(join(kit.lib.root, p.folder, AUDIT_REASONS_FILE), key, p.id);
      expect(sealed.get(reasonKey(e.seq, e.hash))).toMatchObject({ text: REASON, reasonMac: mac });
    } else {
      expect(e.details?.reason).toBe(REASON);
    }

    const disabled = await kit.repo.setGovernance(p.id, OPEN_GOV, { baseSha256: edit.sha256 });
    expect(disabled.loosened).toEqual([]);
    expect(await kit.repo.getGovernanceText(p.id)).toBe(OPEN_GOV);
  });

  it("audits the original reason even if a second read would supply different text", async () => {
    const p = await makeProject(kit, OFF);
    const { sha256 } = await kit.repo.getGovernance(p.id);
    let reads = 0;
    await kit.repo.setGovernance(p.id, ON, {
      baseSha256: sha256,
      get reason() {
        return ++reads === 1 ? REASON : "Replacement";
      },
    });
    const edits = (await auditEvents(kit, p)).filter((e) => e.details?.op === "project.governance");
    expect(edits).toMatchObject([{ details: { reason: REASON } }]);
  });

  it("refuses a stale edit even if the caller replaces its version after submission", async () => {
    const p = await makeProject(kit);
    const { sha256 } = await kit.repo.getGovernance(p.id);
    const current = await kit.repo.setGovernance(p.id, OFF, { baseSha256: sha256 });
    const events = await auditEvents(kit, p);
    const opts = { baseSha256: sha256, reason: REASON };
    const editing = kit.repo.setGovernance(p.id, ON, opts);
    opts.baseSha256 = current.sha256;
    await expect(editing).rejects.toBeInstanceOf(GovernanceConflictError);
    expect(await kit.repo.getGovernanceText(p.id)).toBe(OFF);
    expect(await auditEvents(kit, p)).toEqual(events);
  });

  it("records only one of two concurrent requests made from the same version", async () => {
    const p = await makeProject(kit);
    const { sha256 } = await kit.repo.getGovernance(p.id);
    const enable = (reason: string) => kit.repo.setGovernance(p.id, ON, { baseSha256: sha256, reason });
    const results = await Promise.allSettled([enable("first"), enable("second")]);
    const winner = results.findIndex((result) => result.status === "fulfilled");
    expect(winner).toBeGreaterThanOrEqual(0);
    expect(results[1 - winner]).toMatchObject({ status: "rejected", reason: expect.any(GovernanceConflictError) });
    const edits = (await auditEvents(kit, p)).filter((e) => e.details?.op === "project.governance");
    expect(edits).toMatchObject([{ details: { reason: winner === 0 ? "first" : "second", loosened: [CONTROL] } }]);
  });

  it("refuses the edit in a read-only library", async () => {
    const p = await makeProject(kit);
    const repo = await openTestRepo({ ...kit.lib, mode: "read-only", readOnlyReason: "locked-by-other-device" }, kit.ring, {});
    const { sha256 } = await repo.getGovernance(p.id);
    await expect(repo.setGovernance(p.id, ON, { baseSha256: sha256, reason: REASON })).rejects.toBeInstanceOf(ReadOnlyLibraryError);
    expect(await repo.getGovernanceText(p.id)).toBe(OPEN_GOV);
  });

  it("requires the encrypted project to be unlocked for an edit with a reason", async () => {
    const p = await makeProject(kit, OPEN_GOV, true);
    const { sha256 } = await kit.repo.getGovernance(p.id);
    await kit.repo.lockProject(p.id);
    await expect(kit.repo.setGovernance(p.id, ON, { baseSha256: sha256, reason: REASON })).rejects.toBeInstanceOf(ProjectLockedError);
    expect(await kit.repo.getGovernanceText(p.id)).toBe(OPEN_GOV);
  });
});

describe("verified picture-comment approval", () => {
  const enable = { action: "enable", reason: REASON, by: "Reviewer" } as const;
  const carry = { action: "carry" } as const;
  const adjusted = ON.replace(", downloader", "");

  it.each([false, true])("binds explicit approval to both versions and preserves it only by verified carry (encrypted: %s)", async (encrypted) => {
    const p = await makeProject(kit, encrypted ? OFF : OPEN_GOV, encrypted);
    const { sha256 } = await kit.repo.getGovernance(p.id);
    expect(await kit.repo.hasPictureCommentApproval(p.id)).toBe(false);
    const why = `${REASON} (scope (notes))`;
    const by = "Reviewer (board (chair))";
    const pictureComments = { ...enable, reason: ` ${why}  `, by: ` ${by} ` };
    const saving = kit.repo.setGovernance(p.id, ON, { baseSha256: sha256, pictureComments });
    pictureComments.reason = "Replacement";
    pictureComments.by = "Replacement";
    const edit = await saving;
    const event = (await auditEvents(kit, p)).at(-1)!;
    expect(event.details?.pictureComments).toEqual({ v: 1, action: "enable", beforeSha256: sha256, afterSha256: edit.sha256 });
    const reason = `${why} (${by})`;
    const fields = JSON.stringify(["pictureComments.v1", why, by]);
    expect(await kit.repo.getGovernanceText(p.id)).toBe(ON);
    const response = JSON.stringify([edit, await kit.repo.getGovernance(p.id)]);
    expect(response).not.toContain("Study amendment");
    expect(response).not.toContain("Reviewer");
    if (encrypted) {
      expect(JSON.stringify(event)).not.toContain("Study amendment");
      expect(JSON.stringify(event)).not.toContain("Reviewer");
      const { key } = projectDataKey(kit.repo, p.id)!;
      expect(event.details?.pictureCommentFields).toBe(reasonMac(key, fields));
      const mac = reasonMac(key, reason);
      expect(event.details).toMatchObject({ reasonGiven: true, reasonMac: mac });
      const sealed = await readProjectReasons(join(kit.lib.root, p.folder, AUDIT_REASONS_FILE), key, p.id);
      expect(sealed.get(reasonKey(event.seq, event.hash))).toMatchObject({ text: reason, reasonMac: mac });
    } else {
      expect(event.details?.pictureCommentFields).toBe(reasonSha256(fields));
      expect(event.details?.reason).toBe(reason);
    }
    expect(await kit.repo.hasPictureCommentApproval(p.id)).toBe(true);

    const next = await kit.repo.setGovernance(p.id, adjusted, { baseSha256: edit.sha256, pictureComments: carry });
    const carried = (await auditEvents(kit, p)).at(-1)!;
    expect(carried.details?.pictureComments).toEqual({ v: 1, action: "carry", beforeSha256: edit.sha256, afterSha256: next.sha256 });
    expect(carried.details).not.toHaveProperty("pictureCommentFields");
    expect(carried.details).not.toHaveProperty("reason");
    expect(carried.details).not.toHaveProperty("reasonMac");
    await kit.reopen();
    expect(await kit.repo.hasPictureCommentApproval(p.id)).toBe(true);
    if (encrypted) {
      await kit.repo.lockProject(p.id);
      expect(await kit.repo.hasPictureCommentApproval(p.id)).toBe(false);
      await expect(kit.repo.setGovernance(p.id, adjusted, { baseSha256: next.sha256, pictureComments: carry })).rejects.toBeInstanceOf(ProjectLockedError);
      await kit.repo.unlockProject(p.id, PASS);
      expect(await kit.repo.hasPictureCommentApproval(p.id)).toBe(true);
    }
    await kit.repo.setGovernance(p.id, adjusted.replace("Comments: true", "Comments: false"), { baseSha256: next.sha256 });
    expect((await auditEvents(kit, p)).at(-1)!.details).not.toHaveProperty("pictureComments");
    expect(await kit.repo.hasPictureCommentApproval(p.id)).toBe(false);
    await writeFile(join(kit.lib.root, p.folder, "governance.yaml"), adjusted);
    expect(await kit.repo.hasPictureCommentApproval(p.id)).toBe(false);
  });

  it("does not treat a byline containing a reason separator as an approval reason", async () => {
    const p = await makeProject(kit);
    const { sha256: baseSha256 } = await kit.repo.getGovernance(p.id);
    const by = "Reviewer (board (chair))";
    const pictureComments = { ...enable, reason: "\u2800", by };
    await expect(kit.repo.setGovernance(p.id, ON, { baseSha256, pictureComments })).rejects.toThrow(GovernanceLooseningError);
    const legacy = await kit.repo.setGovernance(p.id, ON, { baseSha256, reason: `(${by})` });
    const event = (await auditEvents(kit, p)).at(-1)!;
    expect(event.details).not.toHaveProperty("pictureCommentFields");
    expect(await kit.repo.hasPictureCommentApproval(p.id)).toBe(false);
    const off = await kit.repo.setGovernance(p.id, OFF, { baseSha256: legacy.sha256 });
    await kit.repo.setGovernance(p.id, ON, { baseSha256: off.sha256, pictureComments: { ...enable, by } });
    const approval = (await auditEvents(kit, p)).at(-1)!;
    expect(approval.details?.pictureCommentFields).toBe(reasonSha256(JSON.stringify(["pictureComments.v1", REASON, by])));
    expect(await kit.repo.hasPictureCommentApproval(p.id)).toBe(true);
  });

  it.each(["reason", "by"] as const)("checks %s independently before joining the fields", async (field) => {
    const p = await makeProject(kit);
    const base = await kit.repo.getGovernance(p.id);
    const events = await auditEvents(kit, p);
    for (const value of ["", " \0\u2800\u200b\u0301", "invalid\ud800", undefined, 123]) {
      const pictureComments = { ...enable, [field]: value };
      await expect(kit.repo.setGovernance(p.id, ON, { baseSha256: base.sha256, pictureComments })).rejects.toThrow(GovernanceLooseningError);
    }
    const tooLong = { ...enable, [field]: "x".repeat(2000) };
    await expect(kit.repo.setGovernance(p.id, ON, { baseSha256: base.sha256, pictureComments: tooLong })).rejects.toThrow(InvalidInputError);
    expect(await kit.repo.getGovernance(p.id)).toEqual(base);
    expect(await auditEvents(kit, p)).toEqual(events);
  });

  it("refuses pooled reasons, other loosenings, repair and carrying a new request", async () => {
    const p = await makeProject(kit);
    const { sha256: baseSha256 } = await kit.repo.getGovernance(p.id);
    const opts = { baseSha256, pictureComments: enable };
    const mixed = ON.replace("downloader]", "downloader, browser_capture]");
    await expect(kit.repo.setGovernance(p.id, ON, { ...opts, reason: REASON })).rejects.toThrow(GovernanceLooseningError);
    await expect(kit.repo.setGovernance(p.id, mixed, opts)).rejects.toThrow(GovernanceLooseningError);
    await expect(kit.repo.setGovernance(p.id, ON, { baseSha256, reason: REASON, pictureComments: carry })).rejects.toThrow(GovernanceConflictError);
    await writeFile(join(kit.lib.root, p.folder, "governance.yaml"), "broken: [");
    const broken = await kit.repo.getGovernance(p.id);
    await expect(kit.repo.setGovernance(p.id, ON, { ...opts, baseSha256: broken.sha256 })).rejects.toThrow(GovernanceLooseningError);
    expect(await kit.repo.hasPictureCommentApproval(p.id)).toBe(false);
    expect(await kit.repo.getGovernance(p.id)).toEqual(broken);
  });

  it("a generic save breaks continuity even at the same hash, and an unverified true cannot be carried or enabled in place", async () => {
    const p = await makeProject(kit);
    const base = await kit.repo.getGovernance(p.id);
    const { sha256: baseSha256 } = await kit.repo.setGovernance(p.id, ON, { baseSha256: base.sha256, pictureComments: enable });
    expect(await kit.repo.hasPictureCommentApproval(p.id)).toBe(true);
    await expect(kit.repo.setGovernance(p.id, adjusted, { baseSha256: base.sha256, pictureComments: carry })).rejects.toThrow(GovernanceConflictError);
    await kit.repo.setGovernance(p.id, ON, { baseSha256 });
    expect(await kit.repo.hasPictureCommentApproval(p.id)).toBe(false);
    for (const pictureComments of [carry, enable]) {
      await expect(kit.repo.setGovernance(p.id, adjusted, { baseSha256, pictureComments })).rejects.toThrow(GovernanceConflictError);
    }
    expect(await kit.repo.getGovernanceText(p.id)).toBe(ON);
  });

  it("rechecks the version after verification on reads and carries", async () => {
    const p = await makeProject(kit);
    const { sha256 } = await kit.repo.getGovernance(p.id);
    const edit = await kit.repo.setGovernance(p.id, ON, { baseSha256: sha256, pictureComments: enable });
    const path = join(kit.lib.root, p.folder, "governance.yaml");
    const read = AnchorStore.prototype.readAll;
    const changeDuringRead = () => vi.spyOn(AnchorStore.prototype, "readAll").mockImplementationOnce(async function (this: AnchorStore) {
      await writeFile(path, OFF);
      return read.call(this);
    });
    changeDuringRead();
    expect(await kit.repo.hasPictureCommentApproval(p.id)).toBe(false);
    expect(await kit.repo.getGovernanceText(p.id)).toBe(OFF);
    await writeFile(path, ON);
    changeDuringRead();
    await expect(kit.repo.setGovernance(p.id, adjusted, { baseSha256: edit.sha256, pictureComments: carry })).rejects.toThrow(GovernanceConflictError);
    expect(await kit.repo.getGovernanceText(p.id)).toBe(OFF);
  });

  it("keeps an external disable made just as the transaction backs up the rules for a carry", async () => {
    const p = await makeProject(kit);
    const { sha256 } = await kit.repo.getGovernance(p.id);
    const edit = await kit.repo.setGovernance(p.id, ON, { baseSha256: sha256, pictureComments: enable });
    const events = await auditEvents(kit, p);
    const path = join(kit.lib.root, p.folder, "governance.yaml");
    const replaced = TxnLog.prototype.replaced;
    vi.spyOn(TxnLog.prototype, "replaced").mockImplementationOnce(async function (this: TxnLog, ...args: Parameters<typeof replaced>) {
      expect(args[0]).toBe(path);
      await writeFile(path, OFF);
      return replaced.apply(this, args);
    });
    await expect(kit.repo.setGovernance(p.id, adjusted, { baseSha256: edit.sha256, pictureComments: carry })).rejects.toThrow(GovernanceConflictError);
    expect(await kit.repo.getGovernanceText(p.id)).toBe(OFF);
    expect(await auditEvents(kit, p)).toEqual(events);
    expect(await kit.repo.hasPictureCommentApproval(p.id)).toBe(false);
  });

  it("refuses approval when a shared key is being locked but remains available to a running turn", async () => {
    const p = await makeProject(kit, OFF, true);
    const { sha256 } = await kit.repo.getGovernance(p.id);
    // A different project's lock can restrict the key without a pending lock for this project.
    kit.ring.markLocking(p.encryption.keyId!, () => true);
    expect(kit.repo.isUnlocked(p.id)).toBe(true);
    expect(kit.repo.lockPending(p.id)).toBe(false);
    await expect(kit.repo.setGovernance(p.id, ON, { baseSha256: sha256, pictureComments: enable })).rejects.toThrow(ProjectLockedError);
    expect(await kit.repo.getGovernanceText(p.id)).toBe(OFF);
    expect(await kit.repo.hasPictureCommentApproval(p.id)).toBe(false);
  });

  it("returns off when a lock is requested during verification", async () => {
    const p = await makeProject(kit, OFF, true);
    const { sha256 } = await kit.repo.getGovernance(p.id);
    await kit.repo.setGovernance(p.id, ON, { baseSha256: sha256, pictureComments: enable });
    const read = AnchorStore.prototype.readAll;
    let locking: Promise<void> | undefined;
    vi.spyOn(AnchorStore.prototype, "readAll").mockImplementationOnce(async function (this: AnchorStore) {
      locking = kit.repo.lockProject(p.id);
      return read.call(this);
    });
    expect(await kit.repo.hasPictureCommentApproval(p.id)).toBe(false);
    expect(locking).toBeDefined();
    await locking;
  });
});
