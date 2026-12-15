import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OPEN_GOV, auditEvents, makeKit, makeProject, type Kit } from "../export/test-kit.js";
import { AUDIT_REASONS_FILE, readProjectReasons, reasonKey, reasonMac } from "./audit-reasons.js";
import { GovernanceViolationError, ProjectLockedError, ReadOnlyLibraryError } from "./errors.js";
import { GovernanceConflictError, GovernanceLooseningError } from "./governance-edit.js";
import { projectDataKey } from "./repo.js";
import { openTestRepo } from "./testing.js";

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

  it.each([false, true])("records the reason for enabling and needs none to switch off (encrypted: %s)", async (encrypted) => {
    const p = await makeProject(kit, OPEN_GOV, encrypted);
    const base = await kit.repo.getGovernance(p.id);
    const edit = await kit.repo.setGovernance(p.id, ON, { baseSha256: base.sha256, reason: REASON });
    expect(edit.loosened).toEqual([CONTROL]);
    expect(JSON.stringify(edit)).not.toContain("Study amendment");
    expect(await kit.repo.getGovernance(p.id)).toEqual({ yaml: ON, sha256: edit.sha256, file: "present" });
    const events = (await auditEvents(kit, p)).filter((e) => e.details?.op === "project.governance");
    expect(events).toMatchObject([{ projectId: p.id, action: "store", details: { loosened: [CONTROL] } }]);
    const e = events[0]!;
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
