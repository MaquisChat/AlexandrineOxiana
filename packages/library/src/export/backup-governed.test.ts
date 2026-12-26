/**
 * R125: a backup is evaluated by the policy engine and audited; its commit point; refusals and the
 * `backup-failed` warning; pruning audited by file name.
 */
import fs from "node:fs";
import fsp, { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import yazl from "yazl";
import type { AuditEvent, Project } from "@ao/core";
import { GOVERNANCE_NEEDS_ENCRYPTION_REASON } from "@ao/shared";
import type { LocationEnv } from "../location.js";
import { LibraryClosedError, PolicyDeniedError } from "../repo/errors.js";
import { projectWarnings } from "../repo/repo.js";
import { auditedDestructions } from "../destruction-record.js";
import { openLibrary } from "../library.js";
import { destroyRaw } from "../retention.js";
import { SimulatedCrash, openTestRepo, seams } from "../repo/testing.js";
import {
  BACKUPS_MANIFEST,
  BACKUPS_STATE,
  BackupNotRecordedError,
  PruneNotRecordedError,
  backupFailure,
  backupIfDue,
  backupProject,
  backupSeams,
  listBackups,
  mayBeBackupOf,
  pruneBackups,
  restoreBackup,
  unresolvedBackupsOf,
  type BackupCrashPoint,
} from "./backup.js";
import { OPEN_GOV, PSEUDO_GOV, addSource, auditEvents, makeKit, makeProject, scratchFile, type Kit } from "./test-kit.js";

let kit: Kit;
beforeEach(async () => {
  kit = await makeKit("ao-backup-gov-");
});
afterEach(async () => {
  backupSeams.crashAt = undefined;
  backupSeams.afterSnapshot = undefined;
  backupSeams.beforePruneAudit = undefined;
  backupSeams.beforeCommit = undefined;
  backupSeams.stateWrite = undefined;
  seams.failAuditAppendFor = undefined;
  await kit.close();
});

const backupsDir = () => join(kit.lib.root, "Backups");
/** Backup files and their temp files in Backups/ (not the manifest, state or anything else). */
const backupFiles = async () => (await readdir(backupsDir()).catch(() => [] as string[])).filter((n) => n.includes(" - backup - modified "));
const events = async (p: Project, action?: string) => (await auditEvents(kit, p)).filter((e) => action === undefined || e.action === action);
/** Where the library is, as the location classifier would see it. */
const onNetwork = (): LocationEnv => ({ homeDir: kit.tmp, platform: "linux", mounts: [{ path: kit.lib.root, removable: false, network: true }] });
const unknownPlace = (): LocationEnv => ({ homeDir: kit.tmp, platform: "linux", mounts: [], mountsKnown: false });

async function tighten(p: Project, yaml: string): Promise<void> {
  const g = await kit.repo.getGovernance(p.id);
  await kit.repo.setGovernance(p.id, yaml, { baseSha256: g.sha256 });
}

describe("R125: every backup is evaluated first and audited", () => {
  it("an allowed backup: the decision (with its conditions) is audited before the result, linked by a backup id; the result names the file, never a path", async () => {
    const p = await makeProject(kit, PSEUDO_GOV, true, "Sealed Study");
    await addSource(kit, p, { title: "x" });
    const r = await backupProject(kit.repo, p.id);
    const all = await events(p);
    const decision = all.filter((e) => e.action === "backup");
    const result = all.filter((e) => e.action === "backup.create");
    expect(decision).toHaveLength(1);
    expect(result).toHaveLength(1);
    expect(decision[0]!.decision).toEqual({ result: "allow_with_conditions", conditions: [{ type: "encrypt" }] });
    expect(decision[0]!.seq).toBeLessThan(result[0]!.seq);
    const backupId = (decision[0]!.details as { backupId?: string }).backupId;
    expect(backupId).toMatch(/^[0-9a-f-]{36}$/u);
    expect(result[0]!.details).toMatchObject({ backupId, file: "Sealed Study - backup - modified 2026-11-10 0930.zip.enc", sha256: r.sha256, bytes: r.bytes, encrypted: true });
    expect(JSON.stringify([decision[0], result[0]])).not.toContain(kit.lib.root);
  });

  it("an unencrypted project whose rules allow it: decision `allow`", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Open");
    await backupProject(kit.repo, p.id);
    expect((await events(p, "backup"))[0]!.decision).toEqual({ result: "allow" });
  });
});

describe("R125: a refused backup", () => {
  it("R745 6: the encryption refusal's reason lives once (the shared constant); the backup and the rules edit use it, word for word", async () => {
    expect(GOVERNANCE_NEEDS_ENCRYPTION_REASON).toBe("Governance requires encryption at rest, but this project is not encrypted");
    for (const file of ["./backup.ts", "../repo/governance-edit.ts", "../repo/mutate.ts"]) {
      const text = await readFile(new URL(file, import.meta.url), "utf8");
      expect(text.includes(GOVERNANCE_NEEDS_ENCRYPTION_REASON), file).toBe(false);
      expect(text, file).toContain("GOVERNANCE_NEEDS_ENCRYPTION_REASON");
    }
  });

  it("rules that require encryption on an unencrypted project (governance.yaml changed outside the app): nothing is created, the plain reason is given, the denial is audited", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Needs Seal");
    await addSource(kit, p, { title: "x" });
    // The app refuses this edit (GovernanceViolationError); a file edited by hand can still say it.
    await writeFile(join(kit.lib.root, p.folder, "governance.yaml"), OPEN_GOV.replace("atRest: optional", "atRest: required"));
    const err = await backupProject(kit.repo, p.id).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PolicyDeniedError);
    expect((err as PolicyDeniedError).reason).toBe("Governance requires encryption at rest, but this project is not encrypted");
    expect(await backupFiles()).toEqual([]);
    expect(await listBackups(kit.repo, p.id)).toEqual([]);
    const denied = await events(p, "backup");
    expect(denied).toHaveLength(1);
    expect(denied[0]!.decision).toEqual({ result: "deny", reason: "Governance requires encryption at rest, but this project is not encrypted" });
    expect(await events(p, "backup.create")).toEqual([]);
  });

  it("a library on storage the project's rules exclude (a network drive): refused with the engine's reason", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Net");
    await expect(backupProject(kit.repo, p.id, { locationEnv: onNetwork() })).rejects.toMatchObject({
      reason: "Backups are kept in the library's folder, which is on a network drive; this project's rules do not allow its data there",
    });
    expect(await backupFiles()).toEqual([]);
    expect((await events(p, "backup"))[0]!.decision).toMatchObject({ result: "deny" });
  });

  it("where the library is cannot be determined: refused when it may be storage the rules exclude (fail closed)", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Unknown");
    await expect(backupProject(kit.repo, p.id, { locationEnv: unknownPlace() })).rejects.toMatchObject({
      reason: "Where the library's folder is stored could not be determined (it may be a network drive), and this project's rules do not allow its data there. To make backups, move the library to storage the rules allow, or allow that kind of storage in the project's rules.",
    });
    expect(await backupFiles()).toEqual([]);
  });

  it("the device's own disk excluded by the rules: refused", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Removable Only");
    await tighten(p, `${OPEN_GOV}residency:\n  allowed: [removable]\n`);
    const env: LocationEnv = { homeDir: kit.tmp, platform: "linux", mounts: [{ path: "/", removable: false, network: false }] };
    await expect(backupProject(kit.repo, p.id, { locationEnv: env })).rejects.toMatchObject({
      reason: "Backups are kept in the library's folder, which is on this computer's disk; this project's rules do not allow its data there",
    });
  });

  it("a governance file that cannot be read: refused (fail closed)", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Broken Rules");
    await writeFile(join(kit.lib.root, p.folder, "governance.yaml"), "encryption: [not, a, mapping");
    await expect(backupProject(kit.repo, p.id)).rejects.toMatchObject({ reason: expect.stringMatching(/^Policy could not be evaluated/u) });
    expect(await backupFiles()).toEqual([]);
  });

  it("a refused SCHEDULED backup raises `backup-failed` with the reason; it is not retried (nor re-audited) within the day; a later backup clears it", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Daily Refused");
    await expect(backupIfDue(kit.repo, p.id, kit.clock.now, { locationEnv: onNetwork() })).rejects.toBeInstanceOf(PolicyDeniedError);
    expect(await projectWarnings(kit.repo, p.id)).toContain("backup-failed");
    expect(await backupFailure(kit.repo, p.id)).toMatchObject({
      refused: true,
      reason: "Backups are kept in the library's folder, which is on a network drive; this project's rules do not allow its data there",
    });
    // The hourly scheduler does not ask again the same day: one denial in the log, the warning stays.
    kit.clock.now = new Date("2026-11-10T15:00:00.000Z");
    expect(await backupIfDue(kit.repo, p.id, kit.clock.now, { locationEnv: onNetwork() })).toBeNull();
    expect(await events(p, "backup")).toHaveLength(1);
    expect(await projectWarnings(kit.repo, p.id)).toContain("backup-failed");
    // Survives a reopen.
    const again = await kit.reopen();
    expect(await projectWarnings(again, p.id)).toContain("backup-failed");
    // A day later, with the library where the rules allow it: made, and the warning clears.
    kit.clock.now = new Date("2026-11-11T09:31:00.000Z");
    expect((await backupIfDue(again, p.id, kit.clock.now))?.path).toBeDefined();
    expect(await projectWarnings(again, p.id)).not.toContain("backup-failed");
    expect(await backupFailure(again, p.id)).toBeUndefined();
  });

  it("a refused MANUAL backup does not wait a day: the next one is evaluated again at once", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Manual Again");
    await expect(backupProject(kit.repo, p.id, { locationEnv: onNetwork() })).rejects.toBeInstanceOf(PolicyDeniedError);
    expect((await backupProject(kit.repo, p.id)).path).toBeDefined();
    expect(await projectWarnings(kit.repo, p.id)).not.toContain("backup-failed");
  });
});

describe("R125: the commit point is the `backup.create` audit event", () => {
  const points: Array<[BackupCrashPoint, boolean]> = [
    ["after-decision", false],
    ["after-zip", false],
    ["before-commit", false],
    ["after-commit", true],
    ["before-manifest", true],
  ];
  it.each(points)("a crash %s, then a reopen: committed=%s", async (point, committed) => {
    const p = await makeProject(kit, OPEN_GOV, false, "Crash");
    await addSource(kit, p, { title: "x" });
    backupSeams.crashAt = point;
    await expect(backupProject(kit.repo, p.id)).rejects.toBeInstanceOf(SimulatedCrash);
    // Before anything else looks: no backup is presented as made. The manifest lists none; at
    // before-commit the archive already has its name (R138: placed before the commit, never listed
    // until it); earlier it has none.
    if (!committed) {
      const m = JSON.parse(await readFile(join(backupsDir(), BACKUPS_MANIFEST), "utf8").catch(() => '{"backups":[]}')) as { backups: unknown[] };
      expect(m.backups).toEqual([]);
      if (point !== "before-commit") expect((await backupFiles()).filter((n) => !n.includes(".tmp-"))).toEqual([]);
    }
    const again = await kit.reopen();
    const created = await events(p, "backup.create");
    if (committed) {
      expect(created).toHaveLength(1);
      const list = await listBackups(again, p.id);
      expect(list).toHaveLength(1);
      expect(list[0]!.sha256).toBe((created[0]!.details as { sha256: string }).sha256);
      expect(list[0]!.file).toBe((created[0]!.details as { file: string }).file);
      expect(await backupFiles()).toEqual([list[0]!.file]);
      const bytes = await readFile(join(backupsDir(), list[0]!.file));
      expect(bytes.length).toBe((created[0]!.details as { bytes: number }).bytes);
      expect(await projectWarnings(again, p.id)).not.toContain("backup-failed");
      // A real backup: it restores.
      const restored = await restoreBackup(again, join(backupsDir(), list[0]!.file));
      expect(again.listSourceIds(restored.projectId)).toHaveLength(1);
    } else {
      expect(created).toEqual([]);
      // The decision is in the log; the interrupted backup left nothing, and the project says so.
      expect(await events(p, "backup")).toHaveLength(1);
      expect(await backupFiles()).toEqual([]);
      expect(await listBackups(again, p.id)).toEqual([]);
      expect(await projectWarnings(again, p.id)).toContain("backup-failed");
      expect((await backupFailure(again, p.id))?.reason).toBe("The backup was interrupted before it was finished; nothing of it was kept.");
    }
    // The state file keeps nothing pending.
    const state = JSON.parse(await readFile(join(backupsDir(), BACKUPS_STATE), "utf8")) as { pending?: Record<string, unknown> };
    expect(Object.keys(state.pending ?? {})).toEqual([]);
    // The next backup works.
    kit.clock.now = new Date("2026-11-10T10:30:00.000Z");
    await backupProject(again, p.id);
    expect(await listBackups(again, p.id)).toHaveLength(committed ? 2 : 1);
  });

  it("an interrupted backup is settled by the next backup operation too (no reopen)", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "No Reopen");
    backupSeams.crashAt = "after-commit";
    await expect(backupProject(kit.repo, p.id)).rejects.toBeInstanceOf(SimulatedCrash);
    expect(await listBackups(kit.repo, p.id)).toHaveLength(1);
  });

  it("the commit event cannot be written: the backup is not kept, the error says so, and `backup-failed` is raised (R28, R82)", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "No Audit");
    // The decision is recorded; then the audit log stops taking events.
    backupSeams.afterSnapshot = async () => {
      seams.failAuditAppendFor = p.id;
    };
    await expect(backupProject(kit.repo, p.id)).rejects.toBeInstanceOf(BackupNotRecordedError);
    seams.failAuditAppendFor = undefined;
    expect(await backupFiles()).toEqual([]);
    expect(await listBackups(kit.repo, p.id)).toEqual([]);
    expect(await events(p, "backup.create")).toEqual([]);
    expect((await backupFailure(kit.repo, p.id))?.reason).toBe("The backup could not be recorded in the audit log, so it was not kept.");
  });

  it("the decision cannot be audited: nothing is made, and `backup-failed` is raised", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "No Decision");
    seams.failAuditAppendFor = p.id;
    await expect(backupProject(kit.repo, p.id)).rejects.toThrow();
    seams.failAuditAppendFor = undefined;
    expect(await backupFiles()).toEqual([]);
    expect(await projectWarnings(kit.repo, p.id)).toContain("backup-failed");
  });
});

describe("FR-1142: a backup is removed as unfinished only when that is certain", () => {
  /** A finished backup whose listing was cut short, and its project's folder and audit log. */
  async function finished() {
    const p = await makeProject(kit, OPEN_GOV, false, "Sure");
    backupSeams.crashAt = "before-manifest";
    await expect(backupProject(kit.repo, p.id)).rejects.toBeInstanceOf(SimulatedCrash);
    const files = await backupFiles();
    expect(files).toHaveLength(1);
    const folder = join(kit.lib.root, ...p.folder.split("/"));
    const audit = join(folder, "audit");
    return { p, files, folder, log: join(audit, (await readdir(audit)).sort().at(-1)!) };
  }

  it("a line of its project's audit log cannot be read: it stays, and is listed once the log can be read", async () => {
    const f = await finished();
    const whole = await readFile(f.log, "utf8");
    await writeFile(f.log, whole.replace(/^.*"action":"backup\.create".*$/mu, "{ damaged"));
    await kit.reopen();
    expect(await backupFiles()).toEqual(f.files);
    await writeFile(f.log, whole);
    expect((await listBackups(kit.repo, f.p.id)).map((b) => b.file)).toEqual(f.files);
  });

  it("its project's record cannot be read, so the project is not shown: it stays, and is listed once it can be", async () => {
    const f = await finished();
    const whole = await readFile(join(f.folder, "project.json"), "utf8");
    await writeFile(join(f.folder, "project.json"), "{ torn");
    await makeProject(kit, OPEN_GOV, false, "Other");
    const again = await kit.reopen();
    expect(again.listProjects().map((p) => p.name)).toEqual(["Other"]);
    expect(await backupFiles()).toEqual(f.files);
    await writeFile(join(f.folder, "project.json"), whole);
    expect((await listBackups(await kit.reopen(), f.p.id)).map((b) => b.file)).toEqual(f.files);
  });

  it("its project's folder is not in the library: it stays", async () => {
    const f = await finished();
    await makeProject(kit, OPEN_GOV, false, "Other");
    await rm(f.folder, { recursive: true });
    await kit.reopen();
    expect(await backupFiles()).toEqual(f.files);
  });

  const pending = async () => Object.values((JSON.parse(await readFile(join(backupsDir(), BACKUPS_STATE), "utf8")) as { pending: Record<string, { kind: string }> }).pending).map((op) => op.kind);
  /** A project whose backup stopped at `point`, and its log. */
  async function cut(point: BackupCrashPoint) {
    const p = await makeProject(kit, OPEN_GOV, false, "Sure");
    backupSeams.crashAt = point;
    await expect(backupProject(kit.repo, p.id)).rejects.toBeInstanceOf(SimulatedCrash);
    const folder = join(kit.lib.root, ...p.folder.split("/"));
    return { p, folder, log: join(folder, "audit", "0001.jsonl") };
  }
  /** Makes one line of a log unreadable: the first, or the last (the decision, where the backup had not been recorded as made). */
  async function damage(log: string, which: "first" | "last") {
    const lines = (await readFile(log, "utf8")).trimEnd().split("\n");
    lines[which === "first" ? 0 : lines.length - 1] = "{ damaged";
    await writeFile(log, `${lines.join("\n")}\n`);
  }

  it.each([
    ["after-zip", "last"], // never recorded as complete, so never made: no log is needed to tell
    ["before-commit", "first"], // its record says that its commit never began: no log is needed either
    ["before-commit", "last"],
  ] as const)("one that stopped %s is still cleared where the %s line of the log cannot be read, and the project says so", async (point, which) => {
    const c = await cut(point);
    await damage(c.log, which);
    const again = await kit.reopen();
    expect(await backupFiles()).toEqual([]);
    expect(await pending()).toEqual([]);
    expect(await projectWarnings(again, c.p.id)).toContain("backup-failed");
    expect((await backupFailure(again, c.p.id))?.reason).toBe("The backup was interrupted before it was finished; nothing of it was kept.");
  });

  it("its entry cannot be written and an older line of the log cannot be read: 'it was not kept' is true each time", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Sure");
    await damage(join(kit.lib.root, ...p.folder.split("/"), "audit", "0001.jsonl"), "first");
    backupSeams.afterSnapshot = async () => {
      seams.failAuditAppendFor = p.id;
    };
    for (let day = 11; day < 14; day++) {
      kit.clock.now = new Date(`2026-11-${day}T09:30:00.000Z`);
      await expect(backupProject(kit.repo, p.id)).rejects.toBeInstanceOf(BackupNotRecordedError);
      seams.failAuditAppendFor = undefined;
      expect(await backupFiles()).toEqual([]);
    }
  });

  it("its project's audit log is empty: it stays", async () => {
    const f = await finished();
    await writeFile(f.log, "");
    await kit.reopen();
    expect(await backupFiles()).toEqual(f.files);
  });

  it("only its temporary name is left and it cannot be told: it stays, under the backup's own name", async () => {
    const c = await cut("at-commit");
    const named = (await backupFiles()).filter((n) => !n.includes(".tmp-"));
    expect(named).toHaveLength(1);
    await rm(join(backupsDir(), named[0]!));
    await damage(c.log, "last");
    await kit.reopen();
    expect(await backupFiles()).toEqual(named);
    expect(await pending()).toEqual(["create"]);
  });

  it("it cannot be told and nothing is left of it: nothing is said until the log can be read, then that it is missing", async () => {
    const f = await finished();
    const whole = await readFile(f.log, "utf8");
    await writeFile(f.log, whole.replace(/^.*"action":"backup\.create".*$/mu, "{ damaged"));
    await rm(join(backupsDir(), f.files[0]!));
    expect(await backupFailure(await kit.reopen(), f.p.id)).toBeUndefined();
    expect(await pending()).toEqual(["create"]);
    await writeFile(f.log, whole);
    expect((await backupFailure(await kit.reopen(), f.p.id))?.reason).toBe("The finished backup is missing from the Backups folder; it was not listed.");
  });

  it.each([
    ["at-commit", true],
    ["at-commit", false],
    ["before-commit", true],
    ["before-commit", false],
  ] as const)("one that stopped %s, and the folder of its project was moved away; another folder that cannot be identified: %s", async (point, other) => {
    const c = await cut(point);
    await makeProject(kit, OPEN_GOV, false, "Shown");
    if (other) {
      const o = await makeProject(kit, OPEN_GOV, false, "Torn");
      await writeFile(join(kit.lib.root, ...o.folder.split("/"), "project.json"), "{ torn");
    }
    kit.clock.now = new Date(Date.now() + 60_000);
    await writeFile(join(c.folder, "MOVED.json"), JSON.stringify({ libraryId: kit.lib.id, movedAt: kit.clock.now.toISOString() }));
    expect((await kit.reopen()).listProjects().map((p) => p.name)).toEqual(["Shown"]);
    expect(await backupFiles()).toHaveLength(point === "at-commit" ? 1 : 0);
  });

  it.each(["the listing is refused", "the disk is full"] as const)("%s after its entry was written: the backup is made, stays, and is listed at the next opening", async (what) => {
    const p = await makeProject(kit, OPEN_GOV, false, "Sure");
    const manifest = join(backupsDir(), BACKUPS_MANIFEST);
    if (what === "the listing is refused") backupSeams.beforeCommit = async () => void (await mkdir(manifest));
    else {
      backupSeams.stateWrite = async () => {
        if ((await events(p, "backup.create")).length) throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
      };
    }
    const r = await backupProject(kit.repo, p.id);
    expect(await events(p, "backup.create")).toHaveLength(1);
    expect(await backupFiles()).toHaveLength(1);
    expect((await stat(r.path)).size).toBe(r.bytes);
    expect([r.pruned, r.warnings]).toEqual([[], []]);
    expect(await pending()).toEqual(["create"]);
    backupSeams.stateWrite = undefined;
    if (what === "the listing is refused") await rm(manifest, { recursive: true });
    const again = await kit.reopen();
    expect((await listBackups(again, p.id)).map((b) => b.sha256)).toEqual([r.sha256]);
    expect(await pending()).toEqual([]);
    expect(await projectWarnings(again, p.id)).not.toContain("backup-failed");
  });

  it("the library closes after its entry was written, and its listing is refused: the backup is made, stays, and is listed at the next opening", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Sure");
    let closing: Promise<void> | undefined;
    backupSeams.stateWrite = async () => {
      if (!(await events(p, "backup.create")).length) return;
      closing ??= kit.lib.close();
      throw new LibraryClosedError();
    };
    const r = await backupProject(kit.repo, p.id);
    backupSeams.stateWrite = undefined;
    expect(closing).toBeDefined();
    await closing;
    expect((await stat(r.path)).size).toBe(r.bytes);
    expect(await pending()).toEqual(["create"]);
    const lib = await openLibrary(kit.lib.root, {
      clock: () => kit.clock.now,
      deviceId: "dev-A",
      hostname: "host-A",
      pid: process.pid,
      isPidAlive: () => true,
      appConfigDir: join(kit.tmp, "config"),
      settleMs: 0,
      setInterval: () => ({}),
      clearInterval: () => {},
    });
    try {
      const again = await openTestRepo(lib, kit.ring, { clock: () => kit.clock.now });
      expect((await listBackups(again, p.id)).map((b) => b.sha256)).toEqual([r.sha256]);
      expect(await pending()).toEqual([]);
    } finally {
      await lib.close();
    }
  });

  it.each(["its last bytes", "its last line"] as const)("the log has lost %s, the entry of the backup: it stays, also where the opening cannot record the loss", async (lost) => {
    const f = await finished();
    const whole = await readFile(f.log, "utf8");
    expect(whole.trimEnd().split("\n").at(-1)).toContain('"action":"backup.create"');
    await writeFile(f.log, lost === "its last bytes" ? whole.slice(0, -20) : whole.replace(/[^\n]*\n$/u, ""));
    seams.failAuditAppendFor = f.p.id;
    const unrecorded = await kit.reopen();
    seams.failAuditAppendFor = undefined;
    expect(unrecorded.integrityWarnings.map((w) => w.kind)).toContain("truncated");
    expect(await events(f.p, "audit.anchor-mismatch")).toEqual([]);
    expect(await listBackups(unrecorded, f.p.id)).toEqual([]); // settles what is pending, as every backup operation does
    expect(await backupFiles()).toEqual(f.files);
    // Recorded at the next opening; at the one after it, nothing but that entry tells of it.
    for (let i = 0; i < 2; i++) {
      const again = await kit.reopen();
      expect(again.integrityWarnings.some((w) => w.kind === "truncated")).toBe(i === 0);
      expect(await events(f.p, "audit.anchor-mismatch")).toHaveLength(1);
      expect(await backupFiles()).toEqual(f.files);
      expect(await pending()).toEqual(["create"]);
    }
  });

  it.each(["", "also where the opening cannot record it"] as const)("the last line of the log, the entry of the backup, is cut off, and this computer has no record of the log's end: it stays%s", async (unrecorded) => {
    const f = await finished();
    await writeFile(f.log, (await readFile(f.log, "utf8")).slice(0, -20));
    await rm(join(kit.tmp, "config"), { recursive: true });
    if (unrecorded) seams.failAuditAppendFor = f.p.id;
    const first = await kit.reopen();
    seams.failAuditAppendFor = undefined;
    expect(first.integrityWarnings.map((w) => w.kind)).toContain("trimmed-incomplete-audit-line");
    expect(first.integrityWarnings.map((w) => w.kind)).not.toContain("truncated");
    await listBackups(first, f.p.id); // settles what is pending
    expect(await backupFiles()).toEqual(f.files);
    for (let i = 0; i < 2; i++) await kit.reopen(); // nothing in the log or in the warnings tells of it any more
    expect(await backupFiles()).toEqual(f.files);
    expect(await pending()).toEqual(["create"]);
  });

  it("the cut-off last line cannot be removed from the log: it stays", async () => {
    const f = await finished();
    await writeFile(f.log, (await readFile(f.log, "utf8")).slice(0, -20));
    await rm(join(kit.tmp, "config"), { recursive: true });
    const real = fsp.open;
    const spy = vi.spyOn(fsp, "open").mockImplementation((async (path: string, flags?: string, ...rest: unknown[]) => {
      if (String(path) === f.log && flags !== undefined && flags !== "r") throw Object.assign(new Error("read-only"), { code: "EROFS" });
      return (real as (...a: unknown[]) => unknown)(path, flags, ...rest);
    }) as never);
    syncBuiltinESMExports();
    const again = await kit.reopen().finally(() => {
      spy.mockRestore();
      syncBuiltinESMExports();
    });
    expect(again.integrityWarnings.map((w) => w.kind)).toContain("incomplete-audit-line-pending");
    expect(await backupFiles()).toEqual(f.files);
  });

  it.each(["as this build writes it", "as an earlier build wrote it"] as const)("the record %s says that the commit may have begun, and a whole log has no entry of it: it stays, at every opening", async (which) => {
    await cut("at-commit");
    if (which === "as an earlier build wrote it") {
      const path = join(backupsDir(), BACKUPS_STATE);
      const state = JSON.parse(await readFile(path, "utf8")) as { pending: Record<string, { commits?: boolean }> };
      for (const op of Object.values(state.pending)) {
        expect(op.commits).toBe(true);
        delete op.commits;
      }
      await writeFile(path, JSON.stringify(state));
    }
    const named = (await backupFiles()).filter((n) => !n.includes(".tmp-"));
    expect(named).toHaveLength(1);
    for (let i = 0; i < 2; i++) {
      await kit.reopen();
      expect(await backupFiles()).toEqual(named);
      expect(await pending()).toEqual(["create"]);
    }
  });

  it("the record cannot say that the commit begins: nothing is written to the log, and the backup is not kept", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Sure");
    let commits = false;
    backupSeams.beforeCommit = async () => void (commits = true);
    backupSeams.stateWrite = async () => {
      if (commits) {
        commits = false;
        throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
      }
    };
    await expect(backupProject(kit.repo, p.id)).rejects.toThrow("no space left on device");
    expect(await events(p, "backup.create")).toEqual([]);
    expect(await backupFiles()).toEqual([]);
    expect(await pending()).toEqual([]);
  });

  it("finished, and another file is in its place: that file stays, nothing is listed, and the project says once that the backup is missing", async () => {
    const f = await finished();
    const path = join(backupsDir(), f.files[0]!);
    await rm(path);
    await writeFile(path, "another file");
    let said: string | undefined;
    const reads = vi.spyOn(fs, "createReadStream");
    syncBuiltinESMExports();
    for (let i = 0; i < 2; i++) {
      reads.mockClear();
      const again = await kit.reopen();
      // Looked at whole once; again only when the file has changed.
      expect(reads.mock.calls.some(([x]) => String(x) === path)).toBe(i === 0);
      expect(await readFile(path, "utf8")).toBe("another file");
      expect(await listBackups(again, f.p.id)).toEqual([]);
      expect(await pending()).toEqual(["create"]);
      const failure = await backupFailure(again, f.p.id);
      expect(failure?.reason).toBe("The finished backup is missing from the Backups folder; it was not listed.");
      expect((said ??= failure!.at)).toBe(failure!.at);
      kit.clock.now = new Date(kit.clock.now.getTime() + 60_000);
    }
    reads.mockRestore();
    syncBuiltinESMExports();
    await rm(path);
    expect((await backupFailure(await kit.reopen(), f.p.id))?.at).toBe(said);
    expect(await pending()).toEqual([]);
  });

  it.each(["the log and the list tell of it", "only the log tells of it", "only the list tells of it"] as const)("a record from before the commit is put back over a finished backup (a synced folder's older copy; %s): it stays, listed", async (which) => {
    const p = await makeProject(kit, OPEN_GOV, false, "Sure");
    const state = join(backupsDir(), BACKUPS_STATE);
    let older = "";
    backupSeams.beforeCommit = async () => void (older = await readFile(state, "utf8"));
    const r = await backupProject(kit.repo, p.id);
    expect(older).toContain('"commits": false');
    await writeFile(state, older);
    const log = join(kit.lib.root, ...p.folder.split("/"), "audit", "0001.jsonl");
    if (which === "only the log tells of it") await rm(join(backupsDir(), BACKUPS_MANIFEST));
    if (which === "only the list tells of it") await writeFile(log, (await readFile(log, "utf8")).replace(/^.*"action":"backup\.create".*$/mu, "{ damaged"));
    for (let i = 0; i < 2; i++) {
      const again = await kit.reopen();
      expect((await listBackups(again, p.id)).map((b) => b.sha256)).toEqual([r.sha256]);
      expect((await stat(r.path)).size).toBe(r.bytes);
      expect(await pending()).toEqual([]);
      expect(await backupFailure(again, p.id)).toBeUndefined();
    }
  });

  it("finished, under another name, and that name cannot be written to the log: it is not listed yet, and is at the next opening", async () => {
    const f = await finished();
    // Its temporary name alone is left, and another file has its own name.
    const path = join(backupsDir(), f.files[0]!);
    const state = JSON.parse(await readFile(join(backupsDir(), BACKUPS_STATE), "utf8")) as { pending: Record<string, { tmp: string }> };
    await fsp.rename(path, join(backupsDir(), Object.values(state.pending)[0]!.tmp));
    await writeFile(path, "another file");
    seams.failAuditAppendFor = f.p.id;
    const first = await kit.reopen();
    expect(await listBackups(first, f.p.id)).toEqual([]);
    expect(await pending()).toEqual(["create"]);
    seams.failAuditAppendFor = undefined;
    const next = f.files[0]!.replace(/\.zip$/u, " (2).zip");
    expect((await listBackups(await kit.reopen(), f.p.id)).map((b) => b.file)).toEqual([next]);
    expect((await events(f.p, "backup.create")).map((e) => (e.details as { file: string }).file)).toEqual([f.files[0], next]);
  });

  it("a sealed file is told from another project's by its key", async () => {
    const a = await makeProject(kit, PSEUDO_GOV, true, "Sealed A");
    const b = await makeProject(kit, PSEUDO_GOV, true, "Sealed B");
    const [ra, rb] = [await backupProject(kit.repo, a.id), await backupProject(kit.repo, b.id)];
    const [entry] = await listBackups(kit.repo, a.id);
    expect(await mayBeBackupOf(ra.path, entry!)).toBe(true);
    expect(await mayBeBackupOf(rb.path, entry!)).toBe(false);
    await writeFile(rb.path, "torn");
    expect(await mayBeBackupOf(rb.path, entry!)).toBe(true); // cannot be read: it may be
  });

  it.each([true, false])("a destruction named it under the name it was given, before that name was in the log (made before under that name: %s): it is still to be removed only if it is that archive", async (earlier) => {
    const p = await makeProject(kit, OPEN_GOV, false, "Sure");
    const [base] = await events(p);
    const file = "Sure - backup - modified 2026-11-10 0930 (2).zip";
    const ev = (action: string, details: object) => ({ ...base!, action, details }) as AuditEvent;
    const { list } = auditedDestructions([
      ...(earlier ? [ev("backup.create", { file, sha256: "earlier" })] : []),
      ev("delete", { op: "retention.destroy", certificate: "destruction-2026-11-10 0930.json", certificateSha256: "c", backupsToRemove: [`Backups/${file}`], backupsUnreadable: [] }),
      ev("backup.create", { file, sha256: "this", recovered: true }),
    ]);
    expect([...list[0]!.reused]).toEqual(earlier ? [`Backups/${file}`] : []);
  });

  it("the cut-off line of another file of the project says nothing of its audit log: an unfinished backup is cleared", async () => {
    const c = await cut("before-commit");
    const changes = join(c.folder, "changes");
    await fsp.appendFile(join(changes, (await readdir(changes)).sort().at(-1)!), '{"cut change');
    expect((await kit.reopen()).integrityWarnings.map((w) => w.kind)).toContain("trimmed-incomplete-audit-line");
    expect(await backupFiles()).toEqual([]);
    expect(await pending()).toEqual([]);
  });

  it("a log cut short and then continued past its recorded end by another computer: it stays", async () => {
    const f = await finished();
    const whole = await readFile(f.log, "utf8");
    await writeFile(f.log, whole.replace(/[^\n]*\n$/u, "")); // the backup's own entry is gone
    // The other computer, with no record of its own of this log, writes past the end recorded here.
    const config = join(kit.tmp, "config");
    await fsp.rename(config, `${config}-here`);
    const state = join(backupsDir(), BACKUPS_STATE);
    const kept = await readFile(state, "utf8");
    const files = Object.fromEntries(await Promise.all(f.files.map(async (n) => [n, await readFile(join(backupsDir(), n))] as const)));
    await kit.reopen();
    for (const t of ["One", "Two"]) await addSource(kit, f.p, { title: t });
    // What that computer could not know of is put back: its opening settled the backup by the log it saw.
    await rm(config, { recursive: true, force: true });
    await fsp.rename(`${config}-here`, config);
    for (const [n, b] of Object.entries(files)) await writeFile(join(backupsDir(), n), b);
    await writeFile(state, kept);
    expect((await kit.reopen()).integrityWarnings.map((w) => w.kind)).toContain("head-mismatch");
    expect(await backupFiles()).toEqual(f.files);
    expect(await pending()).toEqual(["create"]);
  });

  it("the log of another project was cut short: an unfinished backup of this one is cleared at that same opening", async () => {
    const c = await cut("before-commit");
    const o = await makeProject(kit, OPEN_GOV, false, "Other");
    await addSource(kit, o, { title: "One" });
    const log = join(kit.lib.root, ...o.folder.split("/"), "audit", "0001.jsonl");
    await writeFile(log, (await readFile(log, "utf8")).replace(/[^\n]*\n$/u, ""));
    const again = await kit.reopen();
    expect(again.integrityWarnings.map((w) => [w.projectId, w.kind])).toContainEqual([o.id, "truncated"]);
    expect(await backupFiles()).toEqual([]);
    expect(await backupFailure(again, c.p.id)).toBeDefined();
  });

  it.each(["finished", "cannot be told"] as const)("another file took the name of a backup with only its temporary name left (%s): that file stays, and the backup gets the next free name", async (what) => {
    const p = await makeProject(kit, OPEN_GOV, false, "Sure");
    await backupProject(kit.repo, p.id, { prune: false });
    backupSeams.crashAt = what === "finished" ? "after-commit" : "at-commit";
    await expect(backupProject(kit.repo, p.id)).rejects.toBeInstanceOf(SimulatedCrash); // the same minute: "(2)"
    const second = "Sure - backup - modified 2026-11-10 0930 (2).zip";
    const third = "Sure - backup - modified 2026-11-10 0930 (3).zip";
    const archive = await readFile(join(backupsDir(), second));
    await rm(join(backupsDir(), second));
    await writeFile(join(backupsDir(), second), "another file");
    if (what !== "finished") await damage(join(kit.lib.root, ...p.folder.split("/"), "audit", "0001.jsonl"), "last");
    const again = await kit.reopen();
    expect(await readFile(join(backupsDir(), second), "utf8")).toBe("another file");
    expect((await readFile(join(backupsDir(), third))).equals(archive)).toBe(true);
    expect(await backupFiles()).toHaveLength(3);
    expect(await pending()).toEqual(what === "finished" ? [] : ["create"]);
    if (what === "finished") {
      const listed = await listBackups(again, p.id);
      expect(listed.map((b) => b.file)).toContain(third);
      // The log has every listed name, with its checksum: a destruction's list is held against it.
      const made = (await events(p, "backup.create")).map((e) => e.details as { file: string; sha256: string });
      expect(made).toHaveLength(3);
      for (const b of listed) expect(made.find((d) => d.file === b.file)?.sha256).toBe(b.sha256);
      expect(await projectWarnings(again, p.id)).not.toContain("backup-failed");
    }
  });

  it("one that was listed, but whose record a crash left behind, is not named to a destruction a second time", async () => {
    const f = await finished();
    const state = join(backupsDir(), BACKUPS_STATE);
    const kept = await readFile(state, "utf8");
    const whole = await readFile(f.log, "utf8");
    const again = await kit.reopen();
    expect((await listBackups(again, f.p.id)).map((b) => b.file)).toEqual(f.files);
    await writeFile(state, kept);
    await writeFile(f.log, whole.replace(/^.*"action":"backup\.create".*$/mu, "{ damaged"));
    expect(await unresolvedBackupsOf(again, f.p.id)).toEqual([]);
    expect(await pending()).toEqual([]); // the list is proof enough
    expect((await listBackups(again, f.p.id)).map((b) => b.file)).toEqual(f.files);
  });

  /** A finished backup, and what the Backups folder and the log held before its commit, right before it and now. */
  async function whole(sealed = false) {
    const p = await makeProject(kit, sealed ? PSEUDO_GOV : OPEN_GOV, sealed, "Sure");
    await backupProject(kit.repo, p.id);
    kit.clock.now = new Date("2026-11-10T10:30:00.000Z");
    const at = { state: join(backupsDir(), BACKUPS_STATE), list: join(backupsDir(), BACKUPS_MANIFEST), log: join(kit.lib.root, ...p.folder.split("/"), "audit", "0001.jsonl") };
    const before = { state: await readFile(at.state, "utf8"), list: await readFile(at.list, "utf8") };
    let bare = "";
    let begun = "";
    backupSeams.zipChunk = async () => void (bare ||= await readFile(at.state, "utf8"));
    backupSeams.beforeCommit = async () => void (begun = await readFile(at.state, "utf8"));
    const r = await backupProject(kit.repo, p.id, { prune: false });
    delete backupSeams.zipChunk;
    delete backupSeams.beforeCommit;
    const tmp = join(backupsDir(), Object.values((JSON.parse(begun) as { pending: Record<string, { tmp: string }> }).pending)[0]!.tmp);
    const log = await readFile(at.log, "utf8");
    const lines = log.trimEnd().split("\n");
    const made = lines.map((l) => l.includes('"action":"backup.create"')).lastIndexOf(true);
    lines[made] = "{ damaged";
    return { p, r, at, tmp, bytes: await readFile(r.path), file: r.path.slice(backupsDir().length + 1), before, bare, begun, logWithout: `${lines.join("\n")}\n` };
  }
  const archives = async (bytes: Buffer) => {
    const out: string[] = [];
    for (const n of await backupFiles()) if ((await readFile(join(backupsDir(), n))).equals(bytes)) out.push(n);
    return out;
  };

  describe.each([false, true])("an older record, and the bytes only under the temporary name (sealed and locked: %s)", (sealed) => {
    it.each([
      ["bare", "nothing"],
      ["begun", "nothing"],
      ["bare", "another file"],
      ["begun", "another file"],
    ] as const)("a list that names it proves that it was finished, also where the log cannot be read there (record: %s; under its name: %s)", async (record, there) => {
      const w = await whole(sealed);
      await fsp.rename(w.r.path, w.tmp);
      if (there === "another file") await writeFile(w.r.path, there);
      await writeFile(w.at.state, w[record]);
      await writeFile(w.at.log, w.logWithout);
      if (sealed) kit.ring.clear();
      const again = await kit.reopen();
      await listBackups(again, w.p.id);
      const next = w.file.replace(/\.zip/u, " (2).zip");
      expect(await archives(w.bytes)).toEqual([there === "nothing" ? w.file : next]);
      if (there !== "nothing") expect(await readFile(w.r.path, "utf8")).toBe(there);
      expect((await listBackups(again, w.p.id)).map((b) => b.file)[0]).toBe(there === "nothing" ? w.file : next);
      expect(await pending()).toEqual([]);
      expect(await backupFailure(again, w.p.id)).toBeUndefined();
    });
  });

  it("listed, and its temporary file is there with other bytes: it goes where the listed archive is whole or where it was cut off, and stays otherwise", async () => {
    const w = await whole();
    await writeFile(w.at.state, w.begun);
    await writeFile(w.tmp, "torn");
    await kit.reopen();
    expect(await backupFiles()).not.toContain(w.tmp.slice(backupsDir().length + 1));
    expect(await archives(w.bytes)).toEqual([w.file]);
    expect(JSON.parse(await readFile(w.at.state, "utf8"))).toMatchObject({ owners: { [w.file]: w.p.id }, pending: {} });

    await writeFile(w.at.state, w.begun);
    await rm(w.r.path);
    const whole2 = await readFile(join(backupsDir(), (await backupFiles())[0]!));
    await writeFile(w.tmp, whole2);
    await kit.reopen();
    expect(await readFile(w.tmp)).toEqual(whole2);
    expect(await pending()).toEqual(["create"]);
    await writeFile(w.tmp, "torn");
    await kit.reopen();
    expect(await backupFiles()).not.toContain(w.tmp.slice(backupsDir().length + 1));
    expect(await pending()).toEqual([]);
  });

  it("an entry of the list with other bytes, or of another project, proves nothing: an unfinished backup is cleared", async () => {
    const other = await makeProject(kit, OPEN_GOV, false, "Other");
    for (const wrong of ["bytes", "project"] as const) {
      const c = await cut("before-commit");
      const op = Object.values((JSON.parse(await readFile(join(backupsDir(), BACKUPS_STATE), "utf8")) as { pending: Record<string, { entry: { file: string; sha256: string; projectId: string } }> }).pending)[0]!;
      const entry = { ...op.entry, ...(wrong === "bytes" ? { sha256: "0".repeat(64) } : { projectId: other.id }) };
      await writeFile(join(backupsDir(), BACKUPS_MANIFEST), JSON.stringify({ formatVersion: 1, backups: [entry] }));
      await kit.reopen();
      expect(await backupFiles()).toEqual([]);
      expect((await backupFailure(kit.repo, c.p.id))?.reason).toContain("nothing of it was kept");
    }
  });

  it("a listed backup made after a failed one ends the warning, also where its record was left behind; a later failure stays", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Sure");
    seams.failAuditAppendFor = p.id;
    await expect(backupProject(kit.repo, p.id)).rejects.toThrow();
    seams.failAuditAppendFor = undefined;
    const failed = await backupFailure(kit.repo, p.id);
    expect(failed).toBeDefined();
    kit.clock.now = new Date("2026-11-10T10:30:00.000Z");
    const state = join(backupsDir(), BACKUPS_STATE);
    let begun = "";
    backupSeams.beforeCommit = async () => void (begun = await readFile(state, "utf8"));
    await backupProject(kit.repo, p.id);
    delete backupSeams.beforeCommit;
    await writeFile(state, begun);
    expect(await backupFailure(await kit.reopen(), p.id)).toBeUndefined();
    const later = JSON.parse(begun) as { failures: Record<string, { at: string }> };
    later.failures[p.id]!.at = "2026-11-10T11:00:00.000Z";
    await writeFile(state, JSON.stringify(later));
    expect((await backupFailure(await kit.reopen(), p.id))?.at).toBe("2026-11-10T11:00:00.000Z");
  });

  it.each([false, true])("a record from before the archive was complete, an older list and a whole log: it is listed, with what the archive says of itself (sealed: %s)", async (sealed) => {
    const w = await whole(sealed);
    const entry = (await listBackups(kit.repo, w.p.id)).find((b) => b.file === w.file);
    await writeFile(w.at.state, w.bare);
    await writeFile(w.at.list, w.before.list);
    const again = await kit.reopen();
    expect((await listBackups(again, w.p.id)).find((b) => b.file === w.file)).toEqual(entry);
    expect(await pending()).toEqual([]);
  });

  it("the file in its place is replaced by the right one, of the same size and time: it is listed", async () => {
    // One listed backup first, so that the list is there and is not made from the files again.
    const p = await makeProject(kit, OPEN_GOV, false, "Sure");
    const first = (await backupProject(kit.repo, p.id)).path.slice(backupsDir().length + 1);
    backupSeams.crashAt = "before-manifest";
    await expect(backupProject(kit.repo, p.id)).rejects.toBeInstanceOf(SimulatedCrash);
    const [second] = (await backupFiles()).filter((n) => n !== first);
    const path = join(backupsDir(), second!);
    const bytes = await readFile(path);
    const { mtime } = await stat(path);
    await rm(path);
    await writeFile(path, Buffer.alloc(bytes.length));
    await fsp.utimes(path, mtime, mtime);
    expect((await listBackups(await kit.reopen(), p.id)).map((b) => b.file)).toEqual([first]);
    await writeFile(path, bytes);
    await fsp.utimes(path, mtime, mtime);
    expect((await listBackups(await kit.reopen(), p.id)).map((b) => b.file).sort()).toEqual([first, second].sort());
  });

  describe("the record of a finished backup was lost, and its temporary name is still there", () => {
    const names = ["the state file is gone", "the state file is damaged", "the state file is older"] as const;
    async function lost(how: (typeof names)[number], both: boolean, list: "now" | "older") {
      const w = await whole();
      if (both) await fsp.link(w.r.path, w.tmp);
      else await fsp.rename(w.r.path, w.tmp);
      if (list === "older") await writeFile(w.at.list, w.before.list);
      if (how === "the state file is gone") await rm(w.at.state);
      else await writeFile(w.at.state, how === "the state file is damaged" ? "{ torn" : w.before.state);
      return w;
    }
    const next = async (p: Project) => {
      const again = await kit.reopen();
      kit.clock.now = new Date("2026-11-10T11:30:00.000Z");
      await backupProject(again, p.id, { prune: false });
      return again;
    };

    it.each(names.flatMap((how) => [true, false].flatMap((both) => (["now", "older"] as const).map((list) => [how, both, list] as const))))("%s (its own name there too: %s; the list: %s): the next backup destroys nothing of it, and it is listed", async (how, both, list) => {
      const w = await lost(how, both, list);
      const again = await next(w.p);
      expect(await archives(w.bytes)).toEqual([w.file]);
      expect((await listBackups(again, w.p.id)).map((b) => b.file)).toContain(w.file);
      expect(await pending()).toEqual([]);
    });

    it("only the list knows it: it is kept too", async () => {
      const w = await lost("the state file is gone", false, "now");
      await writeFile(w.at.log, w.logWithout);
      const again = await next(w.p);
      expect(await archives(w.bytes)).toEqual([w.file]);
      expect((await listBackups(again, w.p.id)).map((b) => b.file)).toContain(w.file);
    });

    it("a line of its project's log cannot be read and the list does not know it: it stays, and is not listed; nor does a log that lost its end say that it was never made", async () => {
      const w = await lost("the state file is gone", false, "older");
      const whole = await readFile(w.at.log, "utf8");
      await writeFile(w.at.log, w.logWithout);
      expect((await listBackups(await next(w.p), w.p.id)).map((b) => b.file)).not.toContain(w.file);
      expect(await archives(w.bytes)).toEqual([w.file]);
      // Another project's unreadable line says nothing of it.
      const o = await makeProject(kit, OPEN_GOV, false, "Other");
      await damage(join(kit.lib.root, ...o.folder.split("/"), "audit", "0001.jsonl"), "last");
      await writeFile(w.at.log, whole.replace(/^.*"action":"backup\.create".*\n/gmu, ""));
      await next(w.p);
      expect(await archives(w.bytes)).toEqual([w.file]);
    });

    it("nothing tells whether it was finished: it stays, is not listed, and is counted among those that no project's list resolves", async () => {
      const c = await cut("before-commit");
      const [tmp] = (await backupFiles()).filter((n) => n.includes(".tmp-"));
      const bytes = await readFile(join(backupsDir(), tmp!));
      await rm(join(backupsDir(), BACKUPS_STATE));
      await next(c.p);
      const [left, ...more] = await archives(bytes);
      expect(more).toEqual([]);
      expect((await listBackups(kit.repo, c.p.id)).map((b) => b.file)).not.toContain(left);
      expect(await unresolvedBackupsOf(kit.repo, c.p.id)).toContain(left);
    });

    it("a torn one is no backup, whatever the log lacks: it goes", async () => {
      const w = await lost("the state file is gone", true, "now");
      await writeFile(w.at.log, w.logWithout);
      const torn = join(backupsDir(), `${w.file}.tmp-0a1b2c`);
      await writeFile(torn, "torn");
      const o = await makeProject(kit, OPEN_GOV, false, "Other");
      await writeFile(join(kit.lib.root, ...o.folder.split("/"), "project.json"), "{ torn");
      await next(w.p);
      expect(await backupFiles()).not.toContain(`${w.file}.tmp-0a1b2c`);
    });

    it.each(["its backup was removed", "data of the project was destroyed"] as const)("%s after it was made: nothing of it is brought back", async (what) => {
      const w = await lost("the state file is gone", false, "older");
      const last = JSON.parse((await readFile(w.at.log, "utf8")).trimEnd().split("\n").at(-1)!) as AuditEvent;
      const ev = what === "its backup was removed" ? { action: "backup.prune", details: { files: [w.file] } } : { action: "delete", details: { op: "retention.destroy", backupsToRemove: [`Backups/${w.file}`] } };
      await fsp.appendFile(w.at.log, `${JSON.stringify({ ...last, ...ev })}\n`);
      await next(w.p);
      expect(await archives(w.bytes)).toEqual([]);
    });
  });

  describe("what else a record or a leftover file may say (the fourth review)", () => {
    const at = (time: string) => void (kit.clock.now = new Date(`2026-11-10T${time}:00.000Z`));
    const own = async (w: Awaited<ReturnType<typeof whole>>) => (await listBackups(kit.repo, w.p.id)).map((b) => b.file);
    const withRaw = async (p: Project) => addSource(kit, p, { title: "Later", files: [{ path: await scratchFile(kit, "i.mp3", "RAW interview"), role: "original", handling: "copy" }] });

    it.each([true, false])("the listed name has another file and the archive a later name (the record says which: %s): it is listed under that, and both files stay", async (says) => {
      const w = await whole();
      const second = w.file.replace(".zip", " (2).zip");
      await fsp.rename(w.r.path, join(backupsDir(), second));
      if (!says) await fsp.link(join(backupsDir(), second), w.tmp);
      await writeFile(w.r.path, "another file");
      const st = JSON.parse(w.begun) as { pending: Record<string, { file: string; entry: { file: string } }> };
      const op = Object.values(st.pending)[0]!;
      if (says) op.file = op.entry.file = second;
      await writeFile(w.at.state, JSON.stringify(st));
      await kit.reopen();
      expect(await archives(w.bytes)).toEqual([second]);
      expect(await readFile(w.r.path, "utf8")).toBe("another file");
      expect(await own(w)).toContain(second);
      expect(await own(w)).not.toContain(w.file);
      expect(await pending()).toEqual([]);
    });

    it.each([true, false])("raw data that a finished backup does not hold was destroyed since (its own name there too: %s): it stays, and is listed", async (both) => {
      const w = await whole();
      at("11:00");
      const sf = await withRaw(w.p);
      at("11:30");
      await backupProject(kit.repo, w.p.id, { prune: false });
      at("12:00");
      await destroyRaw(kit.repo, w.p.id, [sf.assets[0]!.id], "tester");
      if (both) await fsp.link(w.r.path, w.tmp);
      else await fsp.rename(w.r.path, w.tmp);
      await writeFile(w.at.state, w.begun);
      await writeFile(w.at.list, w.before.list);
      await kit.reopen();
      expect(await archives(w.bytes)).toEqual([w.file]);
      expect(await own(w)).toContain(w.file);
    });

    it("its temporary file holds raw data destroyed since: nothing of it is brought back", async () => {
      const p = await makeProject(kit, OPEN_GOV, false, "Sure");
      const sf = await withRaw(p);
      const r = await backupProject(kit.repo, p.id);
      const bytes = await readFile(r.path);
      at("11:00");
      await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester");
      await writeFile(`${r.path}.tmp-0123456789ab`, bytes);
      await rm(join(backupsDir(), BACKUPS_STATE));
      await kit.reopen();
      at("12:00");
      await backupProject(kit.repo, p.id, { prune: false });
      expect(await archives(bytes)).toEqual([]);
    });

    it("raw data that its own list calls absent was destroyed since: nothing of it is brought back (FR-1069)", async () => {
      const p = await makeProject(kit, OPEN_GOV, false, "Sure");
      const sf = await withRaw(p);
      const file = join(kit.lib.root, ...sf.assets[0]!.path.split("/"));
      await fsp.rename(file, `${file}.away`); // packed under another name, so its own is absent
      const r = await backupProject(kit.repo, p.id);
      expect((await listBackups(kit.repo, p.id))[0]!.absent).toEqual([sf.assets[0]!.id]);
      const bytes = await readFile(r.path);
      await fsp.rename(`${file}.away`, file);
      // Not here at the destruction, so the log does not name it as removed.
      await rm(r.path);
      await rm(join(backupsDir(), BACKUPS_MANIFEST));
      await kit.reopen();
      at("11:00");
      await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester");
      await writeFile(`${r.path}.tmp-0123456789ab`, bytes);
      await rm(join(backupsDir(), BACKUPS_STATE), { force: true });
      await kit.reopen();
      at("12:00");
      await backupProject(kit.repo, p.id, { prune: false });
      expect(await archives(bytes)).toEqual([]);
    });

    it("a restored copy of the project, whose log tells of the backup too: the backup stays the project's own", async () => {
      const w = await whole();
      await withRaw(w.p);
      at("11:00");
      const later = await backupProject(kit.repo, w.p.id, { prune: false });
      await restoreBackup(kit.repo, later.path);
      const copy = kit.repo.listProjects().find((x) => x.id !== w.p.id)!;
      await fsp.rename(w.r.path, w.tmp);
      await rm(w.at.state);
      // Read before the project's own folder.
      await fsp.rename(join(kit.lib.root, ...copy.folder.split("/")), join(kit.lib.root, "Projects", "Aaa copy"));
      await kit.reopen();
      at("12:00");
      await backupProject(kit.repo, w.p.id, { prune: false });
      expect(await archives(w.bytes)).toEqual([w.file]);
      expect(await own(w)).toContain(w.file);
      expect((await listBackups(kit.repo, copy.id)).map((b) => b.file)).not.toContain(w.file);
    });

    it.each(["now", "older"] as const)("the archive is whole under its name, and its temporary file is torn (the list: %s): it is listed, and the torn file goes", async (list) => {
      const w = await whole();
      await writeFile(w.tmp, "torn");
      await writeFile(w.at.state, w.begun);
      if (list === "older") await writeFile(w.at.list, w.before.list);
      await kit.reopen();
      expect(await archives(w.bytes)).toEqual([w.file]);
      expect(await backupFiles()).not.toContain(w.tmp.slice(backupsDir().length + 1));
      expect(await own(w)).toContain(w.file);
      expect(await pending()).toEqual([]);
    });

    it.each(["begun", "bare"] as const)("it was removed as one too many, and an older record of it returns (%s): no warning that it is missing", async (rec) => {
      const w = await whole();
      at("11:00");
      await backupProject(kit.repo, w.p.id, { keep: 1 });
      expect(await archives(w.bytes)).toEqual([]);
      await writeFile(w.at.state, w[rec]);
      const again = await kit.reopen();
      expect(await backupFailure(again, w.p.id)).toBeUndefined();
      expect(await pending()).toEqual([]);
    });

    it("the log cannot be opened at all, and the list does not know it: it stays", async () => {
      const w = await whole();
      await fsp.rename(w.r.path, w.tmp);
      await writeFile(w.at.state, w.begun);
      await writeFile(w.at.list, w.before.list);
      const kept = `${w.at.log}.kept`;
      await fsp.rename(w.at.log, kept);
      await mkdir(w.at.log);
      await expect(unresolvedBackupsOf(kit.repo, w.p.id)).rejects.toThrow("cannot be settled now"); // a destruction may not pass it over
      expect(await archives(w.bytes)).toHaveLength(1);
      expect(await pending()).toHaveLength(1);
      await rm(w.at.log, { recursive: true });
      await fsp.rename(kept, w.at.log);
      await kit.reopen();
      expect(await archives(w.bytes)).toEqual([w.file]);
      expect(await own(w)).toContain(w.file);
    });

    /** Makes the `k`-th call of `fsp.stat` for `path` fail once, as a disk that does not answer; says whether it came to that. */
    function statFailsOnce(path: string, k: number): () => boolean {
      const real = fsp.stat;
      let n = 0;
      (fsp as { stat: unknown }).stat = (...a: Parameters<typeof fsp.stat>) => (String(a[0]) === path && ++n === k ? Promise.reject(Object.assign(new Error("EIO: injected"), { code: "EIO", syscall: "stat" })) : real(...a));
      syncBuiltinESMExports();
      return () => {
        (fsp as { stat: unknown }).stat = real;
        syncBuiltinESMExports();
        return n >= k;
      };
    }

    it.each(["at-commit", "after-commit"].flatMap((point) => ["its name", "its temporary name"].flatMap((which) => ["record", "no record"].map((record) => [point, which, record] as const))))("stopped %s, one file with two names: one look at %s that the disk does not answer (%s) changes no byte, and the next opening is right", async (point, which, record) => {
      let k = 0;
      let calm: unknown; // what a first look without any failure comes to (call 1000 is never reached)
      for (let hit = true; hit || k <= 1; k++) {
        expect(k).toBeLessThan(20);
        await kit.close();
        kit = await makeKit("ao-backup-gov-"); // each open project looks once more
        const c = await makeProject(kit, OPEN_GOV, false, `Sure ${k}`);
        backupSeams.crashAt = point as BackupCrashPoint;
        await expect(backupProject(kit.repo, c.id)).rejects.toBeInstanceOf(SimulatedCrash);
        backupSeams.crashAt = undefined;
        const mine = (await backupFiles()).filter((n) => n.startsWith(`Sure ${k} - `));
        const name = join(backupsDir(), mine.find((n) => !n.includes(".tmp-"))!);
        const tmp = join(backupsDir(), mine.find((n) => n.includes(".tmp-"))!);
        const bytes = await readFile(name);
        if (record === "no record") await rm(join(backupsDir(), BACKUPS_STATE));
        const off = statFailsOnce(which === "its name" ? name : tmp, k || 1000);
        await kit.reopen();
        hit = off();
        // Never made and on record as such, it is taken away; else it is there, whole.
        const left = await archives(bytes);
        const there = (await backupFiles()).filter((n) => n.startsWith(`Sure ${k} - `));
        expect(left).toEqual(there);
        await kit.reopen();
        const end = { listed: (await listBackups(kit.repo, c.id)).length, files: (await backupFiles()).length, pending: await pending(), failed: (await backupFailure(kit.repo, c.id))?.reason };
        calm ??= end;
        expect(end, `look ${k}`).toEqual(calm);
        if (point === "after-commit") {
          expect(await archives(bytes)).toEqual([name.slice(backupsDir().length + 1)]);
          expect(await listBackups(kit.repo, c.id)).toHaveLength(1);
        }
      }
      expect(k).toBeGreaterThan(2);
    }, 120_000);

    it.each((["the project's folder", "the audit folder", "the log"] as const).flatMap((what) => (["begun", "bare"] as const).flatMap((record) => (["N", "T", "both", "copies"] as const).map((files) => [what, record, files] as const))))("%s has not arrived yet, the list and the record (%s) are older (its files: %s): it stays, and is listed once the log is here", async (what, record, files) => {
      await makeProject(kit, OPEN_GOV, false, "Other");
      const w = await whole();
      if (files === "T") await fsp.rename(w.r.path, w.tmp);
      if (files === "both") await fsp.link(w.r.path, w.tmp);
      if (files === "copies") await writeFile(w.tmp, w.bytes);
      await writeFile(w.at.state, w[record]);
      await writeFile(w.at.list, w.before.list);
      const away = what === "the log" ? w.at.log : what === "the audit folder" ? join(w.at.log, "..") : join(w.at.log, "..", "..");
      await fsp.rename(away, join(kit.tmp, "away"));
      await kit.reopen();
      expect((await archives(w.bytes)).length).toBeGreaterThan(0);
      await rm(away, { recursive: true, force: true });
      await fsp.rename(join(kit.tmp, "away"), away);
      await kit.reopen();
      expect(await archives(w.bytes)).toEqual([w.file]);
      expect(await own(w)).toContain(w.file);
    });

    it("the log, the list and the record are all older than the backup: it stays, and is listed once the log is here", async () => {
      const w = await whole();
      const log = await readFile(w.at.log, "utf8");
      const lines = log.split("\n");
      const id = Object.keys((JSON.parse(w.begun) as { pending: object }).pending)[0]!;
      await writeFile(w.at.log, `${lines.slice(0, lines.findIndex((l) => l.includes(id))).join("\n")}\n`);
      await writeFile(w.at.state, w.begun);
      await writeFile(w.at.list, w.before.list);
      await kit.reopen();
      expect(await archives(w.bytes)).toEqual([w.file]);
      expect(await unresolvedBackupsOf(kit.repo, w.p.id)).toEqual([w.file]);
      await writeFile(w.at.log, log);
      await kit.reopen();
      expect(await own(w)).toContain(w.file);
    });

    it.each((["begun", "gone", "done"] as const).flatMap((record) => (["N", "T", "both"] as const).map((files) => [record, files] as const)))("a backup that a destruction removed comes back (record: %s; its files: %s): it is not offered again", async (record, files) => {
      const p = await makeProject(kit, OPEN_GOV, false, "Sure");
      await backupProject(kit.repo, p.id);
      const [state, list] = [join(backupsDir(), BACKUPS_STATE), join(backupsDir(), BACKUPS_MANIFEST)];
      const older = await readFile(list, "utf8");
      const sf = await withRaw(p);
      at("10:30");
      let begun = "";
      backupSeams.beforeCommit = async () => void (begun = await readFile(state, "utf8"));
      const r = await backupProject(kit.repo, p.id, { prune: false });
      backupSeams.beforeCommit = undefined;
      const [done, bytes] = [await readFile(state, "utf8"), await readFile(r.path)];
      const tmp = join(backupsDir(), Object.values((JSON.parse(begun) as { pending: Record<string, { tmp: string }> }).pending)[0]!.tmp);
      at("11:00");
      await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester");
      expect(await archives(bytes)).toEqual([]);
      await writeFile(files === "T" ? tmp : r.path, bytes);
      if (files === "both") await fsp.link(r.path, tmp);
      if (record === "gone") await rm(state);
      else await writeFile(state, record === "begun" ? begun : done);
      await writeFile(list, older);
      for (const time of ["12:00", "12:30"]) {
        at(time);
        await kit.reopen();
        expect((await listBackups(kit.repo, p.id)).map((b) => b.sha256)).not.toContain(r.sha256);
      }
      const name = r.path.slice(backupsDir().length + 1);
      expect(await archives(bytes)).toEqual(files === "T" ? [] : [name]);
      // A destruction sees that it is there.
      expect((await unresolvedBackupsOf(kit.repo, p.id)).includes(name)).toBe(files !== "T");
      // It is marked as seen, so that no opening reads it again.
      if (record === "begun" && files !== "T") expect(Object.values((JSON.parse(await readFile(state, "utf8")) as { pending: Record<string, { changed?: string }> }).pending)[0]!.changed).toBeDefined();
    });

    it.each(["the state file names it", "only the log names it"] as const)("the list alone is older (%s): a destruction of data that the backup holds removes it", async (who) => {
      const p = await makeProject(kit, OPEN_GOV, false, "Sure");
      await backupProject(kit.repo, p.id);
      const [state, list] = [join(backupsDir(), BACKUPS_STATE), join(backupsDir(), BACKUPS_MANIFEST)];
      const older = [await readFile(state, "utf8"), await readFile(list, "utf8")];
      const sf = await withRaw(p);
      at("10:30");
      const r = await backupProject(kit.repo, p.id, { prune: false });
      const name = r.path.slice(backupsDir().length + 1);
      await writeFile(list, older[1]!);
      if (who === "only the log names it") await writeFile(state, older[0]!);
      else {
        // The state file alone tells it too: the log has lost the line.
        const log = join(kit.lib.root, ...p.folder.split("/"), "audit", "0001.jsonl");
        const text = await readFile(log, "utf8");
        await writeFile(log, text.split("\n").map((l) => (l.includes(name) ? "{ damaged" : l)).join("\n"));
        expect(await unresolvedBackupsOf(kit.repo, p.id)).toEqual([name]);
        await writeFile(log, text);
      }
      const other = await makeProject(kit, OPEN_GOV, false, "Other");
      await kit.reopen();
      at("12:00");
      expect(await unresolvedBackupsOf(kit.repo, p.id)).toEqual([name]);
      expect(await unresolvedBackupsOf(kit.repo, other.id)).toEqual([]);
      const d = await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester");
      expect(d.status).toBe("deleted"); // "none" before
      expect(await backupFiles()).not.toContain(name);
    });

    it("removed by hand, its name given to another backup, and that one removed as one too many: the first one, back, is not taken for the removed one", async () => {
      const w = await whole();
      await fsp.rename(w.r.path, join(kit.tmp, "moved out"));
      expect((await backupProject(kit.repo, w.p.id, { prune: false })).path).toBe(w.r.path);
      at("11:00");
      await backupProject(kit.repo, w.p.id, { keep: 1 });
      await fsp.rename(join(kit.tmp, "moved out"), w.tmp);
      await rm(w.at.state);
      at("12:00");
      await kit.reopen();
      await backupProject(kit.repo, w.p.id, { prune: false });
      expect(await archives(w.bytes)).toEqual([w.file]);
      expect(await own(w)).toContain(w.file);
    });

    it("a record that names no file, of a backup that the log does not know, is cleared: it had none", async () => {
      const w = await whole();
      const state = JSON.parse(await readFile(w.at.state, "utf8")) as { pending: object };
      await writeFile(w.at.state, JSON.stringify({ ...state, pending: { "0123456789ab": { kind: "create", projectId: w.p.id, at: "2026-11-10T10:45:00.000Z" } } }));
      await kit.reopen();
      expect(await pending()).toEqual([]);
      expect(await archives(w.bytes)).toEqual([w.file]);
    });

    it("a Backups folder that cannot be read is never 'no other backup is there'", async () => {
      const w = await whole();
      await listBackups(kit.repo, w.p.id);
      const real = fsp.readdir;
      (fsp as { readdir: unknown }).readdir = (...a: Parameters<typeof fsp.readdir>) => (String(a[0]) === backupsDir() ? Promise.reject(Object.assign(new Error("EIO: injected"), { code: "EIO" })) : real(...a));
      syncBuiltinESMExports();
      try {
        await expect(unresolvedBackupsOf(kit.repo, w.p.id)).rejects.toThrow();
      } finally {
        (fsp as { readdir: unknown }).readdir = real;
        syncBuiltinESMExports();
      }
    });

    it("a backup.json larger than 4 MiB (very many files) is read like any other", async () => {
      const w = await whole();
      const [entry] = (await listBackups(kit.repo, w.p.id)).filter((b) => b.file === w.file);
      const zip = new yazl.ZipFile();
      zip.addBuffer(Buffer.from(JSON.stringify({ projectId: "another", createdAt: "2026-11-10T10:30:00.000Z", files: 1, pad: "x".repeat(5 * 1024 * 1024) })), "backup.json");
      zip.end();
      const out = join(kit.tmp, "large.zip");
      await writeFile(out, zip.outputStream);
      expect(await mayBeBackupOf(out, entry!)).toBe(false); // unread, it would be "may be"
    });

    it("a sealed one whose entry is on no record is not read at the openings while its project is locked, and is listed once it is unlocked", async () => {
      const w = await whole(true);
      await writeFile(w.at.state, w.bare);
      await writeFile(w.at.list, w.before.list);
      kit.ring.clear();
      const real = fs.createReadStream;
      let reads = 0;
      (fs as { createReadStream: unknown }).createReadStream = (...a: Parameters<typeof fs.createReadStream>) => {
        if (String(a[0]) === w.r.path) reads++;
        return real(...a);
      };
      syncBuiltinESMExports();
      try {
        for (let i = 0; i < 2; i++) await listBackups(await kit.reopen(), w.p.id);
      } finally {
        (fs as { createReadStream: unknown }).createReadStream = real;
        syncBuiltinESMExports();
      }
      expect(reads).toBe(0);
      expect(await pending()).toEqual(["create"]);
    });

    it("its file was not here when data in it was destroyed, so nothing names it as removed; it arrives later: nothing of it is brought back", async () => {
      const p = await makeProject(kit, OPEN_GOV, false, "Sure");
      const sf = await withRaw(p);
      const r = await backupProject(kit.repo, p.id);
      const bytes = await readFile(r.path);
      await rm(r.path);
      await rm(join(backupsDir(), BACKUPS_MANIFEST));
      await kit.reopen();
      at("11:00");
      await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester");
      await writeFile(`${r.path}.tmp-0123456789ab`, bytes);
      await rm(join(backupsDir(), BACKUPS_STATE), { force: true });
      await kit.reopen();
      at("12:00");
      await backupProject(kit.repo, p.id, { prune: false });
      expect(await archives(bytes)).toEqual([]);
    });

    it("another backup was removed as one too many since: this one stays, and is listed", async () => {
      const w = await whole();
      await pruneBackups(kit.repo, w.p.id, 1);
      await fsp.rename(w.r.path, w.tmp);
      await writeFile(w.at.state, w.begun);
      await kit.reopen();
      expect(await archives(w.bytes)).toEqual([w.file]);
      expect(await own(w)).toEqual([w.file]);
      expect((await events(w.p, "backup.create")).filter((e) => (e.details as { file?: string }).file === w.file)).toHaveLength(1); // the log knew it: nothing more is written
    });

    it("removed under its first name, but given a later one after that: it stays, under the later one", async () => {
      const w = await whole();
      const second = w.file.replace(".zip", " (2).zip");
      const made = JSON.parse((await readFile(w.at.log, "utf8")).trimEnd().split("\n").filter((l) => l.includes('"action":"backup.create"')).at(-1)!) as AuditEvent;
      for (const ev of [{ action: "backup.prune", details: { files: [w.file] } }, { action: "backup.create", details: { ...(made.details as object), file: second, recovered: true } }]) {
        await fsp.appendFile(w.at.log, `${JSON.stringify({ ...made, ...ev })}\n`);
      }
      await fsp.rename(w.r.path, w.tmp);
      await rm(w.at.state);
      await writeFile(w.at.list, w.before.list);
      await kit.reopen();
      at("12:00");
      await backupProject(kit.repo, w.p.id, { prune: false });
      expect(await archives(w.bytes)).toEqual([second]);
      expect(await own(w)).toContain(second);
    });

    it("sealed, its record lost and its project locked: it stays under its temporary name until the project is unlocked", async () => {
      const w = await whole(true);
      const other = await makeProject(kit, OPEN_GOV, false, "Other");
      await fsp.rename(w.r.path, w.tmp);
      await rm(w.at.state);
      await writeFile(w.at.list, w.before.list);
      kit.ring.clear();
      await kit.reopen();
      at("12:00");
      await backupProject(kit.repo, other.id);
      expect(await archives(w.bytes)).toEqual([w.tmp.slice(backupsDir().length + 1)]);
    });

    it("an older record of an unfinished one returns after a later backup was made: no warning", async () => {
      const p = await makeProject(kit, OPEN_GOV, false, "Sure");
      backupSeams.crashAt = "before-commit";
      await expect(backupProject(kit.repo, p.id)).rejects.toBeInstanceOf(SimulatedCrash);
      const older = await readFile(join(backupsDir(), BACKUPS_STATE), "utf8");
      await kit.reopen();
      at("11:00");
      await backupProject(kit.repo, p.id);
      expect(await backupFailure(kit.repo, p.id)).toBeUndefined();
      await writeFile(join(backupsDir(), BACKUPS_STATE), older);
      expect(await backupFailure(await kit.reopen(), p.id)).toBeUndefined();
      expect(await pending()).toEqual([]);
    });

    it("a leftover that the disk does not give is not taken for a torn one: it stays", async () => {
      const w = await whole();
      const dir = `${w.r.path}.tmp-0123456789ab`;
      await mkdir(dir);
      await rm(w.at.state);
      await kit.reopen();
      at("12:00");
      await backupProject(kit.repo, w.p.id, { prune: false });
      expect((await fsp.stat(dir)).isDirectory()).toBe(true);
    });

    it("two leftovers with the same whole archive: one backup is listed, and no copy is left beside it", async () => {
      const w = await whole();
      await fsp.rename(w.r.path, w.tmp);
      await writeFile(`${w.r.path}.tmp-0123456789ab`, w.bytes);
      await rm(w.at.state);
      await kit.reopen();
      at("12:00");
      await backupProject(kit.repo, w.p.id, { prune: false });
      await kit.reopen();
      expect(await archives(w.bytes)).toEqual([w.file]);
      expect((await own(w)).filter((f) => f === w.file)).toHaveLength(1);
      expect(await pending()).toEqual([]);
    });
  });

  it("a log that had lost its end before the backup began: an unfinished one is still cleared", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Sure");
    const log = join(kit.lib.root, ...p.folder.split("/"), "audit", "0001.jsonl");
    for (let i = 0; i < 3; i++) await backupProject(kit.repo, p.id);
    // So many lines that the new backup begins below the end recorded before the loss.
    await writeFile(log, (await readFile(log, "utf8")).replace(/(?:[^\n]*\n){6}$/u, ""));
    await kit.reopen();
    expect(await events(p, "audit.anchor-mismatch")).toHaveLength(1);
    const before = await backupFiles();
    kit.clock.now = new Date("2026-11-11T09:30:00.000Z");
    backupSeams.crashAt = "before-commit";
    await expect(backupProject(kit.repo, p.id)).rejects.toBeInstanceOf(SimulatedCrash);
    await kit.reopen();
    expect(await backupFiles()).toEqual(before);
    expect(await pending()).toEqual([]);
  });

  it("a log found changed that still holds the end recorded for it: an unfinished backup is cleared, also with entries after its archive was made", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Sure");
    backupSeams.beforeCommit = async () => void (await addSource(kit, p, { title: "Meanwhile" }));
    backupSeams.crashAt = "before-commit";
    await expect(backupProject(kit.repo, p.id)).rejects.toBeInstanceOf(SimulatedCrash);
    const log = join(kit.lib.root, ...p.folder.split("/"), "audit", "0001.jsonl");
    await damage(log, "first");
    await kit.reopen();
    expect(await readFile(log, "utf8")).toContain('"action":"audit.anchor-mismatch"');
    expect(await backupFiles()).toEqual([]);
    expect(await pending()).toEqual([]);
  });

  it("its entry cannot be written, and a line written after its archive was made cannot be read: it is not kept, as is said", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Sure");
    backupSeams.beforeCommit = async () => {
      await damage(join(kit.lib.root, ...p.folder.split("/"), "audit", "0001.jsonl"), "last");
      seams.failAuditAppendFor = p.id;
    };
    await expect(backupProject(kit.repo, p.id)).rejects.toBeInstanceOf(BackupNotRecordedError);
    seams.failAuditAppendFor = undefined;
    expect(await backupFiles()).toEqual([]);
    expect(await pending()).toEqual([]);
  });

  it("its entry was written, the disk then fails and it cannot be taken back: the backup is made", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Sure");
    const log = join(kit.lib.root, ...p.folder.split("/"), "audit", "0001.jsonl");
    const eio = () => Object.assign(new Error("i/o error (simulated)"), { code: "EIO" });
    const sync = fs.fsyncSync;
    const truncate = fsp.truncate;
    let failed = 0;
    const spies = [
      vi.spyOn(fs, "fsyncSync").mockImplementation((fd) => {
        if (!failed && fs.readFileSync(log, "utf8").includes('"action":"backup.create"')) {
          failed++;
          throw eio();
        }
        sync(fd);
      }),
      vi.spyOn(fsp, "truncate").mockImplementation(async (path, len) => {
        if (String(path) === log) throw eio();
        await truncate(path, len);
      }),
    ];
    syncBuiltinESMExports();
    try {
      const r = await backupProject(kit.repo, p.id, { prune: false });
      expect(failed).toBe(1);
      expect((await listBackups(kit.repo, p.id)).map((b) => b.sha256)).toEqual([r.sha256]);
    } finally {
      for (const s of spies) s.mockRestore();
      syncBuiltinESMExports();
    }
  });

  it("another file took its name before it was finished: under its next name it is still on record after a crash, and is listed", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Sure");
    backupSeams.beforeCommit = async () => {
      await writeFile(join(backupsDir(), (await backupFiles())[0]!.replace(/\.tmp-.*$/u, "")), "another file");
    };
    backupSeams.crashAt = "before-manifest";
    await expect(backupProject(kit.repo, p.id)).rejects.toBeInstanceOf(SimulatedCrash);
    expect(await pending()).toEqual(["create"]);
    const again = await kit.reopen();
    expect((await listBackups(again, p.id)).map((b) => b.file)).toEqual(["Sure - backup - modified 2026-11-10 0930 (2).zip"]);
    expect(await pending()).toEqual([]);
  });
});

describe("R125: pruning is audited by file name; a plain delete (R91)", () => {
  async function three(p: Project): Promise<string[]> {
    const names: string[] = [];
    for (let i = 0; i < 3; i++) {
      kit.clock.now = new Date(Date.UTC(2026, 10, 10, 9, 30 + i));
      names.push((await backupProject(kit.repo, p.id, { prune: false })).path.slice(backupsDir().length + 1));
    }
    return names;
  }

  it("one `backup.prune` event per run, listing every file removed", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Prune Audit");
    const names = await three(p);
    expect(await pruneBackups(kit.repo, p.id, 1)).toEqual([names[1], names[0]]);
    const ev = await events(p, "backup.prune");
    expect(ev).toHaveLength(1);
    expect(ev[0]!.details).toMatchObject({ files: [names[1], names[0]], keep: 1 });
    expect(ev[0]!.decision).toEqual({ result: "allow" });
    // Nothing to remove: no event.
    expect(await pruneBackups(kit.repo, p.id, 1)).toEqual([]);
    expect(await events(p, "backup.prune")).toHaveLength(1);
    // The prune after a new backup is audited the same way.
    kit.clock.now = new Date(Date.UTC(2026, 10, 10, 10, 0));
    const r = await backupProject(kit.repo, p.id, { keep: 1 });
    expect(r.pruned).toEqual([names[2]]);
    expect((await events(p, "backup.prune")).at(-1)!.details).toMatchObject({ files: [names[2]], keep: 1 });
  });

  it("the prune event cannot be written: the files are gone (not undone), the error says so, `backup-audit-pending` stands until it is recorded", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Prune Fail");
    const names = await three(p);
    seams.failAuditAppendFor = p.id;
    await expect(pruneBackups(kit.repo, p.id, 2)).rejects.toBeInstanceOf(PruneNotRecordedError);
    seams.failAuditAppendFor = undefined;
    expect(await backupFiles()).not.toContain(names[0]);
    expect(await projectWarnings(kit.repo, p.id)).toContain("backup-audit-pending");
    const again = await kit.reopen();
    const ev = await events(p, "backup.prune");
    expect(ev).toHaveLength(1);
    expect(ev[0]!.details).toMatchObject({ files: [names[0]], recovered: true });
    expect(await projectWarnings(again, p.id)).not.toContain("backup-audit-pending");
  });

  it("a backup whose own prune cannot be recorded is still a backup; its result says so", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Prune Warn");
    await three(p);
    kit.clock.now = new Date(Date.UTC(2026, 10, 10, 11, 0));
    let n = 0;
    // Let the decision and the commit through; refuse the prune event.
    backupSeams.beforePruneAudit = async () => {
      n++;
      seams.failAuditAppendFor = p.id;
    };
    try {
      const r = await backupProject(kit.repo, p.id, { keep: 2 });
      expect(r.pruned).toHaveLength(2);
      expect(r.warnings).toContain("Old backups were removed, but their removal could not be recorded in the audit log yet; it is recorded at the next backup.");
    } finally {
      backupSeams.beforePruneAudit = undefined;
      seams.failAuditAppendFor = undefined;
    }
    expect(n).toBe(1);
    expect(await events(p, "backup.create")).toHaveLength(4);
  });

  it("a crash before the prune event: the next open records it", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Prune Crash");
    const names = await three(p);
    backupSeams.crashAt = "before-prune-audit";
    await expect(pruneBackups(kit.repo, p.id, 2)).rejects.toBeInstanceOf(SimulatedCrash);
    await kit.reopen();
    expect((await events(p, "backup.prune")).map((e: AuditEvent) => e.details)).toEqual([expect.objectContaining({ files: [names[0]], recovered: true })]);
  });

  it("still touches only manifest-listed files with a backup's name", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Only Mine");
    await writeFile(join(backupsDir(), "Only Mine - backup - modified 2001-01-01 0000.zip"), "not ours");
    await three(p);
    await pruneBackups(kit.repo, p.id, 1);
    expect(await readFile(join(backupsDir(), "Only Mine - backup - modified 2001-01-01 0000.zip"), "utf8")).toBe("not ours");
    const files = ((await events(p, "backup.prune"))[0]!.details as { files: string[] }).files;
    expect(files).not.toContain("Only Mine - backup - modified 2001-01-01 0000.zip");
    expect((await stat(join(backupsDir(), BACKUPS_MANIFEST))).isFile()).toBe(true);
  });
});

describe("FR-1142: a waiting entry about removed backups waits for its project", () => {
  it("a removal cut before anything was removed has nothing to say: its record does not wait for a project that cannot be read", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Waits");
    await makeProject(kit, OPEN_GOV, false, "Other");
    await backupProject(kit.repo, p.id);
    const path = join(backupsDir(), BACKUPS_STATE);
    const state = JSON.parse(await readFile(path, "utf8")) as { pending: Record<string, unknown> };
    state.pending["cut"] = { kind: "prune", projectId: p.id, at: kit.clock.now.toISOString(), files: await backupFiles(), keep: 1 };
    await writeFile(path, JSON.stringify(state));
    await writeFile(join(kit.lib.root, ...p.folder.split("/"), "project.json"), "{ torn");
    await kit.reopen();
    expect((JSON.parse(await readFile(path, "utf8")) as typeof state).pending).toEqual({});
  });

  it("the project's record cannot be read at one opening: the entry is written once it can be, once", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Waits");
    await makeProject(kit, OPEN_GOV, false, "Other");
    for (const h of [10, 11]) {
      kit.clock.now = new Date(`2026-11-10T${h}:30:00.000Z`);
      await backupProject(kit.repo, p.id);
    }
    seams.failAuditAppendFor = p.id;
    await expect(pruneBackups(kit.repo, p.id, 1)).rejects.toBeInstanceOf(PruneNotRecordedError);
    seams.failAuditAppendFor = undefined;
    const record = join(kit.lib.root, ...p.folder.split("/"), "project.json");
    const whole = await readFile(record, "utf8");
    await writeFile(record, "{ torn");
    expect((await kit.reopen()).listProjects().map((x) => x.name)).toEqual(["Other"]);
    await writeFile(record, whole);
    for (let i = 0; i < 2; i++) {
      await kit.reopen();
      expect((await events(p, "backup.prune")).map((e) => e.details)).toMatchObject([{ recovered: true, keep: 1 }]);
    }
  });
});
