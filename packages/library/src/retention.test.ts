import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { newId, verifyChain, type Project, type SourceFile } from "@ao/core";
import { BACKUPS_MANIFEST, BackupDiscardedError, backupProject, listBackups, restoreBackup } from "./export/backup.js";
import { addSource, auditEvents, makeKit, makeProject, plainOf, scratchFile, walk, type Kit } from "./export/test-kit.js";
import { SimulatedCrash, seams } from "./repo/testing.js";
import { findSourceBy, indexSource, openIndex } from "./index/db.js";
import { shredSeams } from "./fs/shred.js";
import { backupSeams } from "./export/backup.js";
import { DESTRUCTION_NOTICE, destroyRaw, destroyRawHeld, readDestruction, resumeDestruction, retentionDay, retentionDue } from "./retention.js";
import { editPendingProxies, setProjectTimeZone } from "./repo/repo.js";
import type { AuditInput } from "./repo/audit-store.js";
import type { RepoCore } from "./repo/state.js";

let kit: Kit;
beforeEach(async () => {
  kit = await makeKit("ao-retention-");
});
afterEach(async () => {
  seams.crashAt = undefined;
  await kit.close();
});

const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");

const GOV = (encrypted: boolean) => `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
  deidentifiedExportsOnly: true
encryption:
  atRest: ${encrypted ? "required" : "optional"}
consent:
  requireLegalBasis: false
retention:
  rawDataDestroyAfter: 2026-12-01
captureMethods: [manual_upload]
`;

const abs = (rel: string) => join(kit.lib.root, ...rel.split("/"));

async function rawSource(p: Project, content = "RAW interview audio bytes"): Promise<SourceFile> {
  const f = await scratchFile(kit, "interview.mp3", content);
  return addSource(kit, p, { type: "interview", title: "Interview one", identifiable: true, files: [{ path: f, role: "original", handling: "copy" }] });
}

async function derived(p: Project, sf: SourceFile, kind: string, ext: string, body: string) {
  const f = await scratchFile(kit, `d.${ext}`, body);
  return kit.repo.addDerivedAsset(p.id, sf.source.id, {
    fromPath: f,
    kind,
    tool: "test",
    ext,
    derivation: { parents: [sf.assets[0]!.id], operation: kind, provider: "test", ranAt: "local", params: {}, at: kit.clock.now.toISOString(), triggeredBy: "tester" },
  });
}

describe("project time zone (Task 58, R93)", () => {
  it("is set through a governed, audited change; the retention date is then read in it; cleared, it is UTC again", async () => {
    const p = await makeProject(kit, GOV(false));
    await rawSource(p);
    const evening = new Date("2026-11-30T20:00:00Z"); // already 1 December at UTC+14
    expect(kit.repo.getProject(p.id).timeZone).toBeUndefined();
    expect(await retentionDue(kit.repo, p.id, evening)).toEqual([]);

    const set = await setProjectTimeZone(kit.repo, p.id, "pacific/kiritimati");
    expect(set.timeZone).toBe("Pacific/Kiritimati");
    expect(kit.repo.getProject(p.id).timeZone).toBe("Pacific/Kiritimati");
    expect(JSON.parse(await readFile(abs(`${p.folder}/project.json`), "utf8")).project.timeZone).toBe("Pacific/Kiritimati");
    expect(await retentionDue(kit.repo, p.id, evening)).toHaveLength(1);
    const ev = (await auditEvents(kit, p)).filter((e) => e.details?.op === "project.time-zone");
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ action: "store", decision: { result: "allow" }, entity: { type: "project", id: p.id }, details: { from: null, to: "Pacific/Kiritimati" } });

    // Setting the same zone again changes and records nothing (M2).
    const events = (await auditEvents(kit, p)).length;
    await setProjectTimeZone(kit.repo, p.id, "Pacific/Kiritimati");
    expect((await auditEvents(kit, p)).length).toBe(events);

    // It survives reopening the library.
    await kit.reopen();
    expect(kit.repo.getProject(p.id).timeZone).toBe("Pacific/Kiritimati");

    await setProjectTimeZone(kit.repo, p.id, null);
    expect((await auditEvents(kit, p)).filter((e) => e.details?.op === "project.time-zone").at(-1)?.details).toMatchObject({ from: "Pacific/Kiritimati", to: null });
    expect(kit.repo.getProject(p.id).timeZone).toBeUndefined();
    expect(JSON.parse(await readFile(abs(`${p.folder}/project.json`), "utf8")).project).not.toHaveProperty("timeZone");
    expect(await retentionDue(kit.repo, p.id, evening)).toEqual([]);
  });

  it("refuses a name that is not a time zone and writes nothing", async () => {
    const p = await makeProject(kit, GOV(false));
    const before = await readFile(abs(`${p.folder}/project.json`), "utf8");
    const events = (await auditEvents(kit, p)).length;
    for (const bad of ["Mars/Olympus", "+05:00", "", " UTC", "x".repeat(65)]) {
      await expect(setProjectTimeZone(kit.repo, p.id, bad), bad).rejects.toThrow(/not a time zone/);
    }
    await expect(setProjectTimeZone(kit.repo, p.id, 5 as unknown as string)).rejects.toThrow(/not a time zone/);
    expect(await readFile(abs(`${p.folder}/project.json`), "utf8")).toBe(before);
    expect((await auditEvents(kit, p)).length).toBe(events);
  });

  it("an encrypted project keeps its time zone readable while locked (project.json is plaintext)", async () => {
    const p = await makeProject(kit, GOV(true), true);
    await setProjectTimeZone(kit.repo, p.id, "Asia/Tokyo");
    kit.repo.lockProject(p.id);
    expect(kit.repo.getProject(p.id).timeZone).toBe("Asia/Tokyo");
  });
});

describe("retentionDue", () => {
  it("lists the raw originals of identifiable sources once rawDataDestroyAfter has passed", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    await addSource(kit, p, { title: "Published", files: [{ path: await scratchFile(kit, "p.pdf", "%PDF"), role: "original", handling: "copy" }] });
    expect(await retentionDue(kit.repo, p.id, new Date("2026-11-30T23:59:00Z"))).toEqual([]);
    expect(await retentionDue(kit.repo, p.id, new Date("2026-12-01T00:00:00Z"))).toEqual([{ sourceId: sf.source.id, assetIds: [sf.assets[0]!.id] }]);
  });

  it("nothing is due without a retention date", async () => {
    const p = await makeProject(kit, GOV(false).replace("  rawDataDestroyAfter: 2026-12-01\n", "  rawDataDestroyAfter: null\n"));
    await rawSource(p);
    expect(await retentionDue(kit.repo, p.id, new Date("2099-01-01T00:00:00Z"))).toEqual([]);
  });
});

describe("FR-1065 (fault 22): an older rules file that comes back after a later day was saved", () => {
  const OLD = GOV(false);
  const LATER = OLD.replace("2026-12-01", "2030-01-01");
  const DAY = new Date("2026-12-02T00:00:00.000Z");
  const setup = async () => {
    const p = await makeProject(kit, OLD);
    return { p, asset: (await rawSource(p)).assets[0]!.id, rules: abs(`${p.folder}/governance.yaml`) };
  };
  /** The library is opened on that computer, an hour later. */
  const as = (device: string) => {
    kit.clock.now = new Date(kit.clock.now.getTime() + 3_600_000);
    return kit.reopen({ device });
  };
  const save = async (p: Project, yaml: string) => {
    await kit.repo.setGovernance(p.id, yaml, { baseSha256: (await kit.repo.getGovernance(p.id)).sha256, reason: "agreed with the board" });
  };
  const stated = async (p: Project) => (await auditEvents(kit, p)).filter((e) => e.details?.op === "project.governance").map((e) => e.details!.destroyAfter);
  const refuses = async (p: Project, asset: string, now: Date) => {
    kit.clock.now = now;
    expect(await retentionDue(kit.repo, p.id, now)).toEqual([]);
    await expect(destroyRaw(kit.repo, p.id, [asset], "tester", { onlyDue: now })).rejects.toThrow("These files are not due for destruction under the project's retention rule now; nothing was destroyed");
  };
  /** An entry as an older version of the app writes it, without the day. */
  const olderEntry = async (p: Project, over: Partial<AuditInput> = {}) => {
    const { core } = kit.repo as unknown as { core: RepoCore };
    await core.auditNow(core.state(p.id), { ...core.auditBase(core.state(p.id), kit.clock.now.toISOString()), action: "store", entity: { type: "project", id: p.id }, decision: { result: "allow" }, details: { op: "project.governance" }, ...over });
  };

  it("a save records the day the rules name, or that they name none", async () => {
    const { p } = await setup();
    await save(p, LATER);
    await save(p, OLD.replace("2026-12-01", "null"));
    expect(await stated(p)).toEqual(["2030-01-01", null]);
    expect((await kit.repo.verifyAudit(p.id)).ok).toBe(true);
  });

  it("another computer saved a later day: nothing is due by the older file, also a month later; by the later day it is", async () => {
    const { p, asset, rules } = await setup();
    await as("dev-B");
    await save(p, LATER);
    await as("dev-A");
    await writeFile(rules, OLD);
    await refuses(p, asset, DAY);
    await refuses(p, asset, new Date("2027-02-01T00:00:00.000Z"));
    expect(await retentionDay(kit.repo, p.id, DAY)).toBe("2030-01-01");
    expect(await retentionDue(kit.repo, p.id, new Date("2030-01-01T00:00:00.000Z"))).toHaveLength(1);
  });

  it("both days have passed: due, and the later one is the day that is answered and stands on the certificate", async () => {
    const { p, asset, rules } = await setup();
    await as("dev-B");
    await save(p, OLD.replace("2026-12-01", "2027-01-01"));
    await as("dev-A");
    await writeFile(rules, OLD);
    const now = new Date("2027-02-01T00:00:00.000Z");
    kit.clock.now = now;
    expect(await retentionDay(kit.repo, p.id, now)).toBe("2027-01-01");
    expect(await retentionDue(kit.repo, p.id, now)).toHaveLength(1);
    const r = await destroyRaw(kit.repo, p.id, [asset], "tester", { onlyDue: now });
    expect((await readDestruction(kit.repo, p.id, r.certificatePath)).certificate).toMatchObject({ rule: { rawDataDestroyAfter: "2027-01-01" } });
  });

  it("a destruction that is not asked for as due: the certificate names the day in the rules file, as before", async () => {
    const { p, asset, rules } = await setup();
    await as("dev-B");
    await save(p, LATER.replace("2030", "2027"));
    await as("dev-A");
    await writeFile(rules, OLD);
    kit.clock.now = new Date("2027-02-01T00:00:00.000Z");
    expect(await retentionDay(kit.repo, p.id, kit.clock.now)).toBe("2027-01-01");
    const r = await destroyRaw(kit.repo, p.id, [asset], "tester");
    expect((await readDestruction(kit.repo, p.id, r.certificatePath)).certificate).toMatchObject({ rule: { rawDataDestroyAfter: "2026-12-01" } });
  });

  it("the other computer's entry arrives while the library is open here: nothing is due by the older file", async () => {
    const { p, asset } = await setup();
    await olderEntry(p, { device: "dev-B", details: { op: "project.governance", destroyAfter: "2030-01-01" } });
    await refuses(p, asset, DAY);
  });

  it("this computer saved last, and the other computer's older file is laid over it: nothing is due", async () => {
    const { p, asset, rules } = await setup();
    await as("dev-B");
    await kit.repo.createTag(p.id, "harbour");
    await as("dev-A");
    await save(p, LATER);
    await writeFile(rules, OLD);
    await refuses(p, asset, DAY);
  });

  it("the rules saved last name no day: nothing is due by a file that names one", async () => {
    const { p, asset, rules } = await setup();
    await as("dev-B");
    await save(p, OLD.replace("2026-12-01", "null"));
    await as("dev-A");
    await writeFile(rules, OLD);
    await refuses(p, asset, DAY);
    expect(await retentionDay(kit.repo, p.id, DAY)).toBeNull();
  });

  it("the last save was by an older version of the app: nothing is due until the rules are saved here", async () => {
    const { p, asset } = await setup();
    await as("dev-B");
    await save(p, OLD.replace("2026-12-01", "2026-11-20"));
    await olderEntry(p);
    await as("dev-A");
    await refuses(p, asset, DAY);
    await save(p, OLD);
    expect(await retentionDue(kit.repo, p.id, DAY)).toHaveLength(1);
    await destroyRaw(kit.repo, p.id, [asset], "tester", { onlyDue: DAY });
  });

  it("a save that was refused says nothing, and a restore begins anew", async () => {
    const { p } = await setup();
    await as("dev-B");
    await olderEntry(p, { decision: { result: "deny" }, details: { op: "project.governance", destroyAfter: "2030-01-01" } });
    await as("dev-A");
    expect(await retentionDue(kit.repo, p.id, DAY)).toHaveLength(1);
    await save(p, LATER);
    await olderEntry(p, { action: "project.restored", details: {} });
    await writeFile(abs(`${p.folder}/governance.yaml`), OLD);
    expect(await retentionDue(kit.repo, p.id, DAY)).toHaveLength(1);
  });

  it("no entry names a day: as before", async () => {
    const { p } = await setup();
    await as("dev-B");
    await olderEntry(p);
    await as("dev-A");
    expect(await retentionDue(kit.repo, p.id, DAY)).toHaveLength(1);
  });

  it("one computer: a day changed by hand in the file counts, as before", async () => {
    const { p, asset, rules } = await setup();
    await save(p, LATER);
    await writeFile(rules, OLD);
    kit.clock.now = DAY;
    expect(await retentionDue(kit.repo, p.id, DAY)).toHaveLength(1);
    expect(await retentionDay(kit.repo, p.id, DAY)).toBe("2026-12-01");
    await destroyRaw(kit.repo, p.id, [asset], "tester", { onlyDue: DAY });
  });
});

describe("destroyRaw", () => {
  it.each([false, true])("FR-1069: a backup made while the original lay under another name is on the certificate's list and goes (manifest lost: %s)", async (lost) => {
    const p = await makeProject(kit, GOV(false));
    const asset = (await rawSource(p)).assets[0]!;
    kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    const other = asset.path.replace(/([^/]+)$/u, "my $1");
    await rename(abs(asset.path), abs(other));
    await kit.reopen();
    const file = basename((await backupProject(kit.repo, p.id)).path);
    expect((await listBackups(kit.repo, p.id))[0]).toMatchObject({ assets: [], absent: [asset.id] });
    // Read back from the backup itself.
    if (lost) await rm(abs(`Backups/${BACKUPS_MANIFEST}`));
    await rename(abs(other), abs(asset.path));
    const r = await destroyRaw(kit.repo, p.id, [asset.id], "tester");
    expect(r.status).toBe("deleted");
    expect(JSON.stringify(r.certificate.backups)).toContain(file);
    expect(existsSync(abs(`Backups/${file}`))).toBe(false);
  });

  it("FR-1069: the original, under another name at the snapshot, is named back and destroyed before the backup is committed: that backup is not kept", async () => {
    const p = await makeProject(kit, GOV(false));
    const asset = (await rawSource(p)).assets[0]!;
    kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    const other = asset.path.replace(/([^/]+)$/u, "my $1");
    await rename(abs(asset.path), abs(other));
    await kit.reopen();
    backupSeams.beforeCommit = async (hold) => {
      backupSeams.beforeCommit = undefined;
      await rename(abs(other), abs(asset.path));
      await destroyRawHeld(kit.repo, hold, p.id, [asset.id], "tester");
    };
    try {
      await expect(backupProject(kit.repo, p.id)).rejects.toBeInstanceOf(BackupDiscardedError);
    } finally {
      backupSeams.beforeCommit = undefined;
    }
    expect(await listBackups(kit.repo, p.id)).toEqual([]);
    expect((await readdir(abs("Backups"))).filter((n) => n.includes(" - backup - "))).toEqual([]);
  });

  it("FR-1069: a backup made while the original lay under another name, unreadable at the destruction: removed once it can be read", async () => {
    const p = await makeProject(kit, GOV(false));
    const asset = (await rawSource(p)).assets[0]!;
    kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    const other = asset.path.replace(/([^/]+)$/u, "my $1");
    await rename(abs(asset.path), abs(other));
    await kit.reopen();
    const made = (await backupProject(kit.repo, p.id)).path;
    const bytes = await readFile(made);
    await writeFile(made, "not here in full");
    await writeFile(abs(`Backups/${BACKUPS_MANIFEST}`), "garbage");
    await rename(abs(other), abs(asset.path));
    kit.clock.now = new Date("2026-12-02T10:20:00.000Z");
    const r = await destroyRaw(kit.repo, p.id, [asset.id], "tester");
    expect(r.certificate.backups).toMatchObject({ status: "unknown-pending", containing: [`Backups/${basename(made)}`] });
    expect(existsSync(made)).toBe(true);
    await writeFile(made, bytes);
    kit.clock.now = new Date("2026-12-04T10:20:00.000Z");
    const [path] = await resumeDestruction(kit.repo, p.id);
    expect(existsSync(made)).toBe(false);
    expect((await readDestruction(kit.repo, p.id, path!)).certificate?.backups).toMatchObject({ status: "deleted" });
  });

  it("overwrites then removes the file, marks the asset destroyed, writes a certificate (library-relative path, sha256, time, actor, notice); audited; the chain verifies", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const asset = sf.assets[0]!;
    kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    expect(await retentionDue(kit.repo, p.id, kit.clock.now)).toHaveLength(1);
    const r = await destroyRaw(kit.repo, p.id, [asset.id], "Dr. Ana Ruiz");
    expect(existsSync(abs(asset.path))).toBe(false);
    expect(r.certificatePath).toBe(abs(`${p.folder}/retention/destruction-2026-12-02 1015.json`));
    const cert = JSON.parse(await readFile(r.certificatePath, "utf8"));
    expect(cert).toMatchObject({
      projectId: p.id,
      at: "2026-12-02T10:15:00.000Z",
      actor: "Dr. Ana Ruiz",
      assets: [{ assetId: asset.id, sourceId: sf.source.id, path: asset.path, sha256: asset.sha256, role: "original" }],
      notice: DESTRUCTION_NOTICE,
    });
    expect(DESTRUCTION_NOTICE).toMatch(/SSD/u);
    expect(DESTRUCTION_NOTICE).toMatch(/copy-on-write/u);
    expect(DESTRUCTION_NOTICE).toMatch(/cloud sync/u);
    expect(JSON.stringify(cert)).not.toContain(kit.lib.root);
    const after = await kit.repo.getSource(p.id, sf.source.id);
    expect(after.assets[0]).toMatchObject({ id: asset.id, status: "destroyed", destroyedAt: "2026-12-02T10:15:00.000Z" });
    expect(await retentionDue(kit.repo, p.id, kit.clock.now)).toEqual([]);
    const events = await auditEvents(kit, p);
    expect(verifyChain(events).ok).toBe(true);
    const ev = events.filter((e) => e.action === "retention.destroyed");
    expect(ev).toHaveLength(1);
    expect(ev[0]!.details).toMatchObject({ assets: 1, certificateSha256: sha(await readFile(r.certificatePath)) });
    expect(events.some((e) => e.action === "delete" && (e.details as { op?: string }).op === "retention.destroy")).toBe(true);
    expect((await kit.repo.verifyAudit(p.id)).ok).toBe(true);
    // Nothing left in the scratch space.
    expect((await readdir(join(kit.lib.root, ".tmp"))).filter((n) => n.startsWith("trash-") || n.startsWith("txn-"))).toEqual([]);
    // Destroying it again is refused.
    await expect(destroyRaw(kit.repo, p.id, [asset.id], "x")).rejects.toThrow(/already destroyed/u);
  });

  it("also destroys its media proxies, trashed copies and the backups that hold it (after a fresh backup); text derivatives are kept; the certificate lists them all", async () => {
    const p = await makeProject(kit, GOV(true), true);
    const sf = await rawSource(p);
    const proxy = await derived(p, sf, "proxy", "jpg", "PROXY bytes");
    const ocr = await derived(p, sf, "ocr-text", "txt", "transcript text");
    const original = sf.assets[0]!;
    // A trashed copy left behind by an interrupted change.
    const trash = join(kit.lib.root, ".tmp", "trash-00000000-0000-4000-8000-000000000000-abcd");
    await mkdir(trash, { recursive: true });
    const base = original.path.slice(original.path.lastIndexOf("/") + 1);
    await writeFile(join(trash, base), "stale copy");
    const old = await backupProject(kit.repo, p.id);
    kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    const r = await destroyRaw(kit.repo, p.id, [original.id], "tester");
    for (const a of [original, proxy]) expect(existsSync(abs(a.path))).toBe(false);
    expect(existsSync(abs(ocr.path))).toBe(true);
    expect(existsSync(join(trash, base))).toBe(false);
    expect(existsSync(old.path)).toBe(false);
    const backups = await listBackups(kit.repo, p.id);
    expect(backups).toHaveLength(1);
    expect(existsSync(join(kit.lib.root, "Backups", backups[0]!.file))).toBe(true);
    // Sealed in an encrypted project (readable when unlocked).
    expect(r.certificatePath.endsWith(".json.enc")).toBe(true);
    expect((await readFile(r.certificatePath)).includes(Buffer.from(original.sha256))).toBe(false);
    // R147: the file is the certificate as written at the destruction, never replaced; what became
    // of the backups is read with its amendments (this test compared the replaced file before).
    const written = JSON.parse((await plainOf(kit, p, r.certificatePath.slice(kit.lib.root.length + 1).split("\\").join("/"))).toString("utf8"));
    expect(written).toEqual(r.original);
    expect(written.backups).toEqual({ status: "pending", containing: [`Backups/${old.path.slice(old.path.lastIndexOf("/") + 1)}`], deleted: [] });
    const cert = (await readDestruction(kit.repo, p.id, r.certificatePath)).certificate as typeof written;
    expect(cert).toEqual(r.certificate);
    expect(cert.assets.map((a: { assetId: string }) => a.assetId).sort()).toEqual([original.id, proxy.id].sort());
    expect(cert.trashedCopies).toEqual([`.tmp/trash-00000000-0000-4000-8000-000000000000-abcd/${base}`]);
    expect(cert.backups).toMatchObject({ status: "deleted", deleted: [`Backups/${old.path.slice(old.path.lastIndexOf("/") + 1)}`], freshBackup: `Backups/${backups[0]!.file}` });
    const after = await kit.repo.getSource(p.id, sf.source.id);
    expect(after.assets.find((a) => a.id === proxy.id)?.status).toBe("destroyed");
    expect(after.assets.find((a) => a.id === ocr.id)?.status).toBeUndefined();
    expect(verifyChain(await auditEvents(kit, p)).ok).toBe(true);
  });

  it("includeDerived destroys text derivatives too", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const ocr = await derived(p, sf, "ocr-text", "txt", "transcript text");
    await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester", { includeDerived: true });
    expect(existsSync(abs(ocr.path))).toBe(false);
    expect((await kit.repo.getSource(p.id, sf.source.id)).assets.find((a) => a.id === ocr.id)?.status).toBe("destroyed");
  });

  it("onlyDue (R117): re-checks inside the change that the files are due; nothing is destroyed otherwise", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const pub = await addSource(kit, p, { title: "Published", files: [{ path: await scratchFile(kit, "p.pdf", "%PDF"), role: "original", handling: "copy" }] });
    await expect(destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "x", { onlyDue: new Date("2026-11-30T12:00:00Z") })).rejects.toThrow(/not due/u);
    await expect(destroyRaw(kit.repo, p.id, [pub.assets[0]!.id], "x", { onlyDue: new Date("2026-12-02T12:00:00Z") })).rejects.toThrow(/not due/u);
    expect((await kit.repo.getSource(p.id, sf.source.id)).assets[0]!.status).not.toBe("destroyed");
    await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "x", { onlyDue: new Date("2026-12-02T12:00:00Z") });
    expect((await kit.repo.getSource(p.id, sf.source.id)).assets[0]!.status).toBe("destroyed");
  });

  it("refuses an asset that is not an original of this project", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const ocr = await derived(p, sf, "ocr-text", "txt", "t");
    await expect(destroyRaw(kit.repo, p.id, [ocr.id], "x")).rejects.toThrow(/original/u);
    await expect(destroyRaw(kit.repo, p.id, ["99999999-9999-4999-8999-999999999999"], "x")).rejects.toThrow(/not found|unknown/iu);
  });

  it("a crash before the commit rolls back completely (file, source, certificate); it can then be done", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const asset = sf.assets[0]!;
    const before = await readFile(abs(asset.path));
    seams.crashAt = "before-audit";
    await expect(destroyRaw(kit.repo, p.id, [asset.id], "tester")).rejects.toBeInstanceOf(SimulatedCrash);
    const again = await kit.reopen();
    expect(again.integrityWarnings.map((w) => w.kind)).toContain("rolled-back-incomplete-write");
    expect(await readFile(abs(asset.path))).toEqual(before);
    expect((await again.getSource(p.id, sf.source.id)).assets[0]!.status).toBeUndefined();
    expect(await walk(abs(`${p.folder}/retention`))).toEqual([]);
    expect(verifyChain(await auditEvents(kit, p)).ok).toBe(true);
    await destroyRaw(again, p.id, [asset.id], "tester");
    expect(existsSync(abs(asset.path))).toBe(false);
  });

  it("a crash after the commit completes cleanly on the next open: the trashed file is overwritten and removed; pending backup deletion resumes", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p, "SENSITIVE-RAW-CONTENT");
    const asset = sf.assets[0]!;
    const old = await backupProject(kit.repo, p.id);
    kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    seams.crashAt = "before-marker-delete";
    await expect(destroyRaw(kit.repo, p.id, [asset.id], "tester")).rejects.toBeInstanceOf(SimulatedCrash);
    // The "dead" process left the file in the trash.
    const trashed = (await readdir(join(kit.lib.root, ".tmp"))).filter((n) => n.startsWith("trash-"));
    expect(trashed.length).toBeGreaterThan(0);
    const again = await kit.reopen();
    expect((await readdir(join(kit.lib.root, ".tmp"))).filter((n) => n.startsWith("trash-") || n.startsWith("txn-"))).toEqual([]);
    expect(existsSync(abs(asset.path))).toBe(false);
    expect((await again.getSource(p.id, sf.source.id)).assets[0]!.status).toBe("destroyed");
    expect(verifyChain(await auditEvents(kit, p)).ok).toBe(true);
    // The old backup still holds the asset until the destruction is resumed.
    expect(existsSync(old.path)).toBe(true);
    kit.clock.now = new Date("2026-12-02T10:20:00.000Z");
    const done = await resumeDestruction(again, p.id);
    expect(done).toHaveLength(1);
    expect(existsSync(old.path)).toBe(false);
    // R147: the status is read with the amendments; the certificate file still says what it said at the destruction.
    expect(JSON.parse(await readFile(done[0]!, "utf8")).backups.status).toBe("pending");
    const cert = (await readDestruction(again, p.id, done[0]!)).certificate as { backups: { status: string } };
    expect(cert.backups.status).toBe("deleted");
  });
});

describe("R92", () => {
  it("I3, as R138 e changed it: a failed fresh backup no longer keeps the holding backups; they are removed and the certificate says no new backup could be made", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const old = await backupProject(kit.repo, p.id);
    kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    backupSeams.failBackup = true;
    let r;
    try {
      r = await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester");
    } finally {
      backupSeams.failBackup = false;
    }
    expect(r.certificate.backups).toMatchObject({
      status: "deleted",
      deleted: [`Backups/${old.path.slice(old.path.lastIndexOf("/") + 1)}`],
      freshBackupFailed: "The backup could not be made (simulated backup failure).",
    });
    expect(existsSync(old.path)).toBe(false);
    expect((r.certificate.backups as { lastError?: string }).lastError).toBeUndefined();
    expect(await resumeDestruction(kit.repo, p.id)).toEqual([]);
  });

  it("I3: a partly failed backup deletion reports exactly what was deleted, the manifest follows each deletion, and a retry finishes", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const a = await backupProject(kit.repo, p.id);
    kit.clock.now = new Date("2026-11-10T09:31:00.000Z");
    const b = await backupProject(kit.repo, p.id);
    const nameOf = (x: { path: string }) => x.path.slice(x.path.lastIndexOf("/") + 1);
    kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    shredSeams.failFor = (path) => path.endsWith(nameOf(b));
    let r;
    try {
      r = await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester");
    } finally {
      shredSeams.failFor = undefined;
    }
    const bk = r.certificate.backups as { status: string; deleted: string[]; lastError?: string };
    expect(bk.status).toBe("pending");
    expect(bk.deleted).toEqual([`Backups/${nameOf(a)}`]);
    expect(bk.lastError).toEqual(expect.any(String));
    expect((await listBackups(kit.repo, p.id)).map((x) => x.file)).not.toContain(nameOf(a));
    kit.clock.now = new Date("2026-12-02T10:20:00.000Z");
    const [path] = await resumeDestruction(kit.repo, p.id);
    // R147: read with its amendments (the certificate file is not replaced any more).
    const cert = (await readDestruction(kit.repo, p.id, path!)).certificate as { backups: { status: string; deleted: string[] } };
    expect(cert.backups.status).toBe("deleted");
    expect(cert.backups.deleted.sort()).toEqual([`Backups/${nameOf(a)}`, `Backups/${nameOf(b)}`].sort());
    expect(existsSync(b.path)).toBe(false);
  });

  it("I2: with a corrupt manifest, a project-named file that cannot be read counts as holding the data (unknown-pending, kept)", async () => {
    const p = await makeProject(kit, GOV(false), false, "Corrupt");
    const sf = await rawSource(p);
    await backupProject(kit.repo, p.id);
    const garbage = join(kit.lib.root, "Backups", "Corrupt - backup - modified 2026-01-01 0000.zip");
    await writeFile(garbage, "not a zip at all");
    await writeFile(join(kit.lib.root, "Backups", "backups-manifest.json"), "garbage");
    kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    const r = await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester");
    const bk = r.certificate.backups as { status: string; containing: string[] };
    expect(bk.status).toBe("unknown-pending");
    expect(bk.containing).toContain("Backups/Corrupt - backup - modified 2026-01-01 0000.zip");
    expect(existsSync(garbage)).toBe(true);
  });

  it("a manifest entry without asset ids counts as holding the data", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const old = await backupProject(kit.repo, p.id);
    const mpath = join(kit.lib.root, "Backups", "backups-manifest.json");
    const m = JSON.parse(await readFile(mpath, "utf8"));
    delete m.backups[0].assets;
    await writeFile(mpath, JSON.stringify(m));
    kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester");
    expect(existsSync(old.path)).toBe(false);
  });

  it("I4: a derived file cannot be added to a destroyed original", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester");
    await expect(derived(p, sf, "ocr-text", "txt", "late")).rejects.toThrow(/destroyed/u);
  });

  it("recovery keeps the marker when overwriting fails, and finishes on a later open", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    seams.crashAt = "before-marker-delete";
    await expect(destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester")).rejects.toBeInstanceOf(SimulatedCrash);
    shredSeams.failFor = () => true;
    let stuck;
    try {
      stuck = await kit.reopen();
    } finally {
      shredSeams.failFor = undefined;
    }
    // R94: said plainly, not only kept quietly.
    const w = stuck.integrityWarnings.find((x) => x.kind === "destroy-incomplete");
    expect(w?.detail).toMatch(/could not be overwritten/u);
    expect(w?.detail).not.toContain(kit.lib.root);
    // Not a reason to refuse changes to the project.
    await addSource(kit, p, { title: "still writable" });
    const tmpNames = await readdir(join(kit.lib.root, ".tmp"));
    expect(tmpNames.some((n) => n.startsWith("txn-"))).toBe(true);
    expect(tmpNames.some((n) => n.startsWith("trash-"))).toBe(true);
    await kit.reopen();
    expect((await readdir(join(kit.lib.root, ".tmp"))).filter((n) => n.startsWith("txn-") || n.startsWith("trash-"))).toEqual([]);
  });

  it("isDue reads dates in UTC unless the project sets a time zone; a time without an offset is UTC", async () => {
    const p = await makeProject(kit, GOV(false));
    await rawSource(p);
    const far = await kit.reopen({ tz: "Pacific/Kiritimati" }); // UTC+14: already 1 December there
    expect(await retentionDue(far, p.id, new Date("2026-11-30T20:00:00Z"))).toEqual([]);
    expect(await retentionDue(far, p.id, new Date("2026-12-01T00:00:00Z"))).toHaveLength(1);
    const q = await makeProject(kit, GOV(false).replace("rawDataDestroyAfter: 2026-12-01", "rawDataDestroyAfter: 2026-12-01T10:00"));
    await rawSource(q);
    expect(await retentionDue(far, q.id, new Date("2026-12-01T09:59:00Z"))).toEqual([]);
    expect(await retentionDue(far, q.id, new Date("2026-12-01T10:00:00Z"))).toHaveLength(1);
  });

  it("destroyed files leave the index's duplicate keys", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester");
    const after = await kit.repo.getSource(p.id, sf.source.id);
    const db = openIndex(join(kit.tmp));
    try {
      indexSource(db, after);
      expect(findSourceBy(db, { sha256: sf.assets[0]!.sha256 })).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe("R94", () => {
  const PASS = "correct horse battery staple";

  it("P5b: a sealed backup unresolved by a locked rebuild is resolved on unlock and destroyed with the data", async () => {
    const p = await makeProject(kit, GOV(true), true);
    const sf = await rawSource(p);
    const old = await backupProject(kit.repo, p.id);
    const mpath = join(kit.lib.root, "Backups", "backups-manifest.json");
    await writeFile(mpath, "{ damaged");
    kit.repo.lockProject(p.id);
    expect(await listBackups(kit.repo, p.id)).toEqual([]);
    expect(JSON.parse(await readFile(mpath, "utf8")).unresolved).toContain(old.path.slice(old.path.lastIndexOf("/") + 1));
    await kit.repo.unlockProject(p.id, PASS);
    // Resolved on unlock.
    const m = JSON.parse(await readFile(mpath, "utf8"));
    expect(m.unresolved ?? []).toEqual([]);
    expect(m.backups.map((b: { projectId: string }) => b.projectId)).toEqual([p.id]);
    kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    const r = await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester");
    expect(existsSync(old.path)).toBe(false);
    expect((r.certificate.backups as { status: string }).status).toBe("deleted");
  });

  it("P5b (renamed): an unreadable sealed backup under another project name still counts for this project (by its key, not its name)", async () => {
    const p = await makeProject(kit, GOV(true), true);
    const sf = await rawSource(p);
    const old = await backupProject(kit.repo, p.id);
    const renamed = join(kit.lib.root, "Backups", "Old Name - backup - modified 2026-11-10 0930.zip.enc");
    const bytes = await readFile(old.path);
    bytes[bytes.length - 40] = bytes[bytes.length - 40]! ^ 0xff; // unreadable even with the key
    await writeFile(renamed, bytes);
    await rm(old.path);
    await writeFile(join(kit.lib.root, "Backups", "backups-manifest.json"), "{ damaged");
    kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    const r = await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester");
    const bk = r.certificate.backups as { status: string; containing: string[] };
    expect(bk.status).toBe("unknown-pending");
    expect(bk.containing).toContain("Backups/Old Name - backup - modified 2026-11-10 0930.zip.enc");
    expect(existsSync(renamed)).toBe(true);
  });

  it("restore leaves out files a destruction certificate names, regenerates manifest.json, and warns retention-due", async () => {
    const p = await makeProject(kit, GOV(true), true, "Gone");
    const sf = await rawSource(p);
    const b = await backupProject(kit.repo, p.id);
    const copy = join(kit.tmp, "offline copy.zip.enc");
    await writeFile(copy, await readFile(b.path));
    kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester");
    const restored = await restoreBackup(kit.repo, copy);
    expect(restored.warnings).toContain("retention-due");
    expect(restored.notes.join(" ")).toMatch(/destroyed earlier/u);
    const [sid] = kit.repo.listSourceIds(restored.projectId);
    const back = await kit.repo.getSource(restored.projectId, sid!);
    expect(back.assets[0]!.status).toBe("destroyed");
    expect(existsSync(abs(back.assets[0]!.path))).toBe(false);
    const manifest = JSON.parse(await readFile(join(kit.lib.root, restored.folder, "manifest.json"), "utf8"));
    expect(manifest.sources[0].files).not.toContain(back.assets[0]!.path);
  });
});

describe("FR-832's test gap (design FR837R892 G3): a destruction's pending viewing copies", () => {
  it("only the destroyed file's pending viewing copy goes; when none is left the list itself goes", async () => {
    const p = await makeProject(kit, GOV(false));
    const a = await scratchFile(kit, "photo-a.jpg", "RAW photo A");
    const b = await scratchFile(kit, "photo-b.jpg", "RAW photo B");
    const sf = await addSource(kit, p, {
      type: "interview",
      title: "Two photos",
      identifiable: true,
      files: [
        { path: a, role: "original", handling: "copy" },
        { path: b, role: "original", handling: "copy" },
      ],
    });
    const [A, B] = sf.assets;
    const entry = (assetId: string) => ({ id: newId(), type: "image.proxy" as const, assetId, location: "keep" as const, queuedAt: "2026-11-10T09:30:00.000Z" });
    const forA = entry(A!.id);
    const forB = entry(B!.id);
    await editPendingProxies(kit.repo, p.id, sf.source.id, () => [forA, forB]);
    kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    await destroyRaw(kit.repo, p.id, [A!.id], "tester");
    expect((await kit.repo.getSource(p.id, sf.source.id)).pendingProxies).toEqual([forB]);
    await destroyRaw(kit.repo, p.id, [B!.id], "tester");
    expect(Object.keys(await kit.repo.getSource(p.id, sf.source.id))).not.toContain("pendingProxies");
  });
});

describe("FR-1142: a backup of which the log cannot tell whether it was finished", () => {
  it.each(["at-commit", "before-manifest"] as const)("(%s) is named by a destruction as one that may hold the data, and is removed as one that does", async (point) => {
    const p = await makeProject(kit, GOV(false), false, "Unsure");
    const sf = await rawSource(p);
    backupSeams.crashAt = point;
    await expect(backupProject(kit.repo, p.id)).rejects.toBeInstanceOf(SimulatedCrash);
    const log = abs(`${p.folder}/audit/0001.jsonl`);
    const lines = (await readFile(log, "utf8")).trimEnd().split("\n");
    lines[lines.length - 1] = "{ damaged"; // before-manifest: the backup's own entry; else the line it would follow
    await writeFile(log, `${lines.join("\n")}\n`);
    const again = await kit.reopen();
    const left = (await readdir(abs("Backups"))).filter((n) => n.includes(" - backup - modified "));
    expect(left).toHaveLength(1);
    expect(left[0]).not.toContain(".tmp-");
    kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    const r = await destroyRaw(again, p.id, [sf.assets[0]!.id], "tester");
    expect(r.original.backups).toMatchObject({ status: "unknown-pending", containing: [`Backups/${left[0]}`] });
    expect(r.certificate.backups).toMatchObject({ status: "deleted", deleted: [`Backups/${left[0]}`] });
    expect(existsSync(abs(`Backups/${left[0]}`))).toBe(false);
  });

  const backupsNow = async () => (await readdir(abs("Backups"))).filter((n) => n.includes(" - backup - modified ")).sort();
  /** A project with one listed backup from before its recording, and a second one, with it, that stopped at `point` and cannot be told. */
  async function undecided(point: "at-commit" | "before-manifest", before: (name: string) => Promise<void> = async () => {}) {
    const p = await makeProject(kit, GOV(false), false, "Unsure");
    await backupProject(kit.repo, p.id);
    const listed = await backupsNow();
    kit.clock.now = new Date(kit.clock.now.getTime() + 3_600_000);
    const sf = await rawSource(p);
    backupSeams.crashAt = point;
    await expect(backupProject(kit.repo, p.id)).rejects.toBeInstanceOf(SimulatedCrash);
    const name = (await backupsNow()).find((n) => !n.includes(".tmp-") && !listed.includes(n))!;
    const digest = sha(await readFile(abs(`Backups/${name}`)));
    await before(name);
    const log = abs(`${p.folder}/audit/0001.jsonl`);
    const lines = (await readFile(log, "utf8")).trimEnd().split("\n");
    lines[lines.length - 1] = "{ damaged";
    await writeFile(log, `${lines.join("\n")}\n`);
    return { p, sf, listed, name, digest, again: await kit.reopen() };
  }

  it("another file has its name: it is given the next one, and a destruction names and removes it there", async () => {
    const u = await undecided("at-commit", async (name) => {
      await rm(abs(`Backups/${name}`));
      await writeFile(abs(`Backups/${name}`), "another file");
    });
    const next = u.name.replace(/\.zip$/u, " (2).zip");
    expect(await backupsNow()).toEqual([...u.listed, u.name, next].sort());
    expect(sha(await readFile(abs(`Backups/${next}`)))).toBe(u.digest);
    // And at a later opening it is where it was.
    const again = await kit.reopen();
    expect(await backupsNow()).toEqual([...u.listed, u.name, next].sort());
    kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    const r = await destroyRaw(again, u.p.id, [u.sf.assets[0]!.id], "tester");
    expect(r.original.backups).toMatchObject({ status: "unknown-pending", containing: [`Backups/${next}`] });
    expect(r.certificate.backups).toMatchObject({ status: "deleted", deleted: [`Backups/${next}`] });
    expect(existsSync(abs(`Backups/${next}`))).toBe(false);
    expect(await readFile(abs(`Backups/${u.name}`), "utf8")).toBe("another file");
  });

  it("its bytes are not the recorded ones: a destruction names it all the same", async () => {
    const u = await undecided("before-manifest", async (name) => {
      await writeFile(abs(`Backups/${name}`), Buffer.concat([await readFile(abs(`Backups/${name}`)), Buffer.from("x")]));
    });
    expect(await backupsNow()).toEqual([...u.listed, u.name].sort());
    kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    const r = await destroyRaw(u.again, u.p.id, [u.sf.assets[0]!.id], "tester");
    expect(r.original.backups).toMatchObject({ status: "unknown-pending", containing: [`Backups/${u.name}`] });
  });

  it("a backup of another project under its name is not named, and stays", async () => {
    const other = await makeProject(kit, GOV(false), false, "Other");
    await backupProject(kit.repo, other.id);
    const theirs = (await backupsNow())[0]!;
    const digest = sha(await readFile(abs(`Backups/${theirs}`)));
    const u = await undecided("before-manifest", async (name) => {
      await rm(abs(`Backups/${name}`));
      await rename(abs(`Backups/${theirs}`), abs(`Backups/${name}`));
    });
    kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    const r = await destroyRaw(u.again, u.p.id, [u.sf.assets[0]!.id], "tester");
    expect(r.original.backups).toMatchObject({ containing: [] });
    expect(sha(await readFile(abs(`Backups/${u.name}`)))).toBe(digest);
  });

  it("a destruction in another project does not name it", async () => {
    const u = await undecided("before-manifest");
    const other = await makeProject(kit, GOV(false), false, "Other");
    const sf = await rawSource(other);
    kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    const r = await destroyRaw(u.again, other.id, [sf.assets[0]!.id], "tester");
    expect(r.original.backups).toMatchObject({ status: "none", containing: [] });
    expect(await backupsNow()).toContain(u.name);
  });
});
