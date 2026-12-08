/**
 * FR-832 (Ruling R859): a destruction "with derived files" must not miss a derived file that background work (the OCR
 * queue, a page's text job) stored between the destruction's plan and its governed change. The change checks the plan
 * against the source files as they are then; a stale plan writes nothing and is made again from the start (at most
 * DESTROY_PLAN_RETRIES further attempts). The test seam `retentionSeams.betweenPlanAndChange` acts after the whole plan
 * (files, stray copies, backups, old copies) and before the change.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { verifyChain, type Asset, type AuditEvent, type Project, type SourceFile } from "@ao/core";
import { backupProject, backupProjectHeld, type BackupResult } from "./export/backup.js";
import { addSource, auditEvents, makeKit, makeProject, plainOf, scratchFile, walk, type Kit } from "./export/test-kit.js";
import { IndexHandle, createIndexSink, search } from "./index/index.js";
import { rebuildIndex } from "./index/rebuild.js";
import { DestroyPlanStaleError } from "./repo/errors.js";
import { SimulatedCrash, seams } from "./repo/testing.js";
import { DESTROY_PLAN_RETRIES, destroyRaw, retentionSeams } from "./retention.js";

let kit: Kit;
let handle: IndexHandle;
beforeEach(async () => {
  kit = await makeKit("ao-retention-stale-");
  handle = new IndexHandle(kit.lib.root);
  await kit.reopen({ index: createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring }) });
});
afterEach(async () => {
  retentionSeams.betweenPlanAndChange = undefined;
  seams.crashAt = undefined;
  seams.failUndo = undefined;
  seams.beforeMkdir = undefined;
  handle.close();
  await kit.close();
});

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
/** Every line of the project's change logs, in order (plain project). */
async function changeLines(p: Project): Promise<Array<Record<string, unknown>>> {
  const dir = abs(`${kit.repo.getProject(p.id).folder}/changes`);
  const out: Array<Record<string, unknown>> = [];
  for (const f of (await readdir(dir).catch(() => [] as string[])).sort()) for (const l of (await readFile(join(dir, f), "utf8")).split("\n")) if (l.trim()) out.push(JSON.parse(l) as Record<string, unknown>);
  return out;
}
const baseName = (rel: string) => rel.slice(rel.lastIndexOf("/") + 1);

async function rawSource(p: Project, extra = 0): Promise<SourceFile> {
  const files = [{ path: await scratchFile(kit, "interview.mp3", "RAW interview audio bytes"), role: "original" as const, handling: "copy" as const }];
  for (let i = 0; i < extra; i++) files.push({ path: await scratchFile(kit, `second-${i}.mp3`, `RAW second recording ${i}`), role: "original", handling: "copy" });
  return addSource(kit, p, { type: "interview", title: "Interview one", identifiable: true, files });
}

/** A derived file of `parent`, stored through the engine's own path for derived files (as the OCR queue does). */
async function deriveFrom(p: Project, sourceId: string, parent: string, kind: string, ext: string, body: string): Promise<Asset> {
  const f = await scratchFile(kit, `d.${ext}`, body);
  const [a] = await kit.repo.addDerivedAssets(p.id, sourceId, [
    {
      fromPath: f,
      kind,
      tool: "test",
      ext,
      derivation: { parents: [parent], operation: kind, provider: "test", ranAt: "local", params: {}, at: kit.clock.now.toISOString(), triggeredBy: "tester" },
    },
  ]);
  return a!;
}

const found = (p: Project, text: string) => search(handle.db, { projectId: p.id, text }).total;
/**
 * Found by a search over an index built again from what the library holds. (The live index forgets a destroyed
 * derived text too, since FR-833: see the test below.)
 */
async function foundFromLibrary(p: Project, text: string): Promise<number> {
  expect(await rebuildIndex(handle, kit.ring, kit.lib)).toMatchObject({ errors: [] });
  return found(p, text);
}
const destroyEvents = (events: AuditEvent[]) => events.filter((e) => e.action === "delete" && (e.details as { op?: string }).op === "retention.destroy");
const destroyedReports = (events: AuditEvent[]) => events.filter((e) => e.action === "retention.destroyed");
const statusOf = async (p: Project, sid: string, id: string) => (await kit.repo.getSource(p.id, sid)).assets.find((a) => a.id === id)?.status;
type Cert = { assets: Array<{ assetId: string }>; backups: { containing: string[] } };
async function certOf(p: Project, path: string): Promise<Cert> {
  return JSON.parse((await plainOf(kit, p, path.slice(kit.lib.root.length + 1).split("\\").join("/"))).toString("utf8")) as Cert;
}

/** Every file of the library whose bytes contain `needle`. */
async function filesHolding(needle: string): Promise<string[]> {
  const out: string[] = [];
  for (const rel of await walk(kit.lib.root)) {
    const p = join(kit.lib.root, ...rel.split("/"));
    const b = await readFile(p).catch(() => null);
    if (b && b.includes(Buffer.from(needle))) out.push(rel);
  }
  return out;
}

describe("FR-832: a derived file stored between the plan and the change", () => {
  it("with derived files: the late text is destroyed too (status, file, search), the certificate lists it, the chain verifies, one destruction recorded", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const early = await deriveFrom(p, sf.source.id, original.id, "ocr-text", "txt", "early transcript text");
    let late: Asset | undefined;
    const attempts: number[] = [];
    retentionSeams.betweenPlanAndChange = async ({ attempt }) => {
      attempts.push(attempt);
      if (attempt === 0) {
        late = await deriveFrom(p, sf.source.id, original.id, "ocr-text", "txt", "zanzibarite quillwort late words");
        expect(found(p, "zanzibarite")).toBe(1);
      }
    };
    kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    const r = await destroyRaw(kit.repo, p.id, [original.id], "tester", { includeDerived: true });
    expect(attempts).toEqual([0, 1]);
    for (const a of [original, early, late!]) {
      expect(await statusOf(p, sf.source.id, a.id), a.kind).toBe("destroyed");
      expect(existsSync(abs(a.path))).toBe(false);
    }
    expect(await foundFromLibrary(p, "zanzibarite")).toBe(0);
    expect(r.original.assets as Array<{ assetId: string }>).toContainEqual(expect.objectContaining({ assetId: late!.id }));
    expect((await certOf(p, r.certificatePath)).assets.map((a) => a.assetId).sort()).toEqual([original.id, early.id, late!.id].sort());
    const events = await auditEvents(kit, p);
    expect(verifyChain(events).ok).toBe(true);
    expect((await kit.repo.verifyAudit(p.id)).ok).toBe(true);
    expect(destroyEvents(events)).toHaveLength(1);
    expect(destroyedReports(events)).toHaveLength(1);
    expect((destroyEvents(events)[0]!.details as { destroyedAssets: string[] }).destroyedAssets.sort()).toEqual([original.id, early.id, late!.id].sort());
    expect((await readdir(abs(`${p.folder}/retention`))).filter((n) => n.startsWith("destruction-"))).toHaveLength(1);
    expect((await readdir(join(kit.lib.root, ".tmp"))).filter((n) => n.startsWith("trash-") || n.startsWith("txn-"))).toEqual([]);
  });

  it("in an encrypted project nothing of the late file stays on disk, sealed or plain", async () => {
    const p = await makeProject(kit, GOV(true), true);
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    let late: Asset | undefined;
    retentionSeams.betweenPlanAndChange = async ({ attempt }) => {
      if (attempt === 0) {
        late = await deriveFrom(p, sf.source.id, original.id, "ocr-text", "txt", "zanzibarite sealed late words");
        expect(late.path.endsWith(".enc")).toBe(true);
        expect(existsSync(abs(late.path))).toBe(true);
        expect(found(p, "zanzibarite")).toBe(1);
      }
    };
    kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    const r = await destroyRaw(kit.repo, p.id, [original.id], "tester", { includeDerived: true });
    expect(await statusOf(p, sf.source.id, late!.id)).toBe("destroyed");
    expect(existsSync(abs(late!.path))).toBe(false);
    expect((await walk(kit.lib.root)).filter((rel) => rel.endsWith(baseName(late!.path)))).toEqual([]);
    expect(await filesHolding("zanzibarite")).toEqual([]);
    expect(await foundFromLibrary(p, "zanzibarite")).toBe(0);
    expect((await certOf(p, r.certificatePath)).assets.map((a) => a.assetId)).toContain(late!.id);
    const events = await auditEvents(kit, p);
    expect(verifyChain(events).ok).toBe(true);
    expect(destroyEvents(events)).toHaveLength(1);
  });

  it("on the due path (onlyDue, R117): the same check and the same re-plan", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    let late: Asset | undefined;
    const attempts: number[] = [];
    retentionSeams.betweenPlanAndChange = async ({ attempt }) => {
      attempts.push(attempt);
      if (attempt === 0) late = await deriveFrom(p, sf.source.id, original.id, "ocr-text", "txt", "zanzibarite due late words");
    };
    kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    const r = await destroyRaw(kit.repo, p.id, [original.id], "tester", { includeDerived: true, onlyDue: kit.clock.now });
    expect(attempts).toEqual([0, 1]);
    expect(await statusOf(p, sf.source.id, late!.id)).toBe("destroyed");
    expect(existsSync(abs(late!.path))).toBe(false);
    expect(await foundFromLibrary(p, "zanzibarite")).toBe(0);
    expect((await certOf(p, r.certificatePath)).assets.map((a) => a.assetId)).toContain(late!.id);
    expect(destroyEvents(await auditEvents(kit, p))).toHaveLength(1);
  });

  it("without derived files: a late derived text is left alone and the plan is not stale (one attempt)", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    let late: Asset | undefined;
    const attempts: number[] = [];
    retentionSeams.betweenPlanAndChange = async ({ attempt }) => {
      attempts.push(attempt);
      if (attempt === 0) late = await deriveFrom(p, sf.source.id, original.id, "ocr-text", "txt", "zanzibarite kept words");
    };
    const r = await destroyRaw(kit.repo, p.id, [original.id], "tester");
    expect(attempts).toEqual([0]);
    expect(await statusOf(p, sf.source.id, original.id)).toBe("destroyed");
    expect(await statusOf(p, sf.source.id, late!.id)).toBeUndefined();
    expect(existsSync(abs(late!.path))).toBe(true);
    expect(found(p, "zanzibarite")).toBe(1);
    expect((await certOf(p, r.certificatePath)).assets.map((a) => a.assetId)).toEqual([original.id]);
  });

  it("without derived files: a late viewing proxy makes the plan stale and is destroyed by the next attempt", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    let proxy: Asset | undefined;
    const attempts: number[] = [];
    retentionSeams.betweenPlanAndChange = async ({ attempt }) => {
      attempts.push(attempt);
      if (attempt === 0) proxy = await deriveFrom(p, sf.source.id, original.id, "proxy", "jpg", "PROXY bytes");
    };
    const r = await destroyRaw(kit.repo, p.id, [original.id], "tester");
    expect(attempts).toEqual([0, 1]);
    expect(await statusOf(p, sf.source.id, proxy!.id)).toBe("destroyed");
    expect(existsSync(abs(proxy!.path))).toBe(false);
    expect((await certOf(p, r.certificatePath)).assets.map((a) => a.assetId).sort()).toEqual([original.id, proxy!.id].sort());
    expect(destroyEvents(await auditEvents(kit, p))).toHaveLength(1);
  });

  it("a derived file of the late derived file (two levels) is taken too", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    let late: Asset | undefined;
    let second: Asset | undefined;
    retentionSeams.betweenPlanAndChange = async ({ attempt }) => {
      if (attempt !== 0) return;
      late = await deriveFrom(p, sf.source.id, original.id, "transcript", "txt", "late transcript");
      second = await deriveFrom(p, sf.source.id, late.id, "translation", "txt", "zanzibarite translated words");
    };
    const r = await destroyRaw(kit.repo, p.id, [original.id], "tester", { includeDerived: true });
    for (const a of [late!, second!]) {
      expect(await statusOf(p, sf.source.id, a.id), a.kind).toBe("destroyed");
      expect(existsSync(abs(a.path))).toBe(false);
    }
    expect((await certOf(p, r.certificatePath)).assets.map((a) => a.assetId).sort()).toEqual([original.id, late!.id, second!.id].sort());
  });

  it("a late derived file of another original of the same source, not being destroyed, is left alone and does not make the plan stale", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p, 1);
    const [a, b] = sf.assets;
    let other: Asset | undefined;
    const attempts: number[] = [];
    retentionSeams.betweenPlanAndChange = async ({ attempt }) => {
      attempts.push(attempt);
      if (attempt === 0) other = await deriveFrom(p, sf.source.id, b!.id, "ocr-text", "txt", "zanzibarite other words");
    };
    const r = await destroyRaw(kit.repo, p.id, [a!.id], "tester", { includeDerived: true });
    expect(attempts).toEqual([0]);
    expect(await statusOf(p, sf.source.id, a!.id)).toBe("destroyed");
    expect(await statusOf(p, sf.source.id, b!.id)).toBeUndefined();
    expect(await statusOf(p, sf.source.id, other!.id)).toBeUndefined();
    expect(existsSync(abs(other!.path))).toBe(true);
    expect((await certOf(p, r.certificatePath)).assets.map((x) => x.assetId)).toEqual([a!.id]);
  });

  it("a plan made stale on every attempt: after DESTROY_PLAN_RETRIES + 1 attempts the error goes out, and nothing was destroyed, written or recorded", async () => {
    expect(DESTROY_PLAN_RETRIES).toBe(3);
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    // A stray copy in the scratch space: shredded only by a destruction that goes through.
    const trash = join(kit.lib.root, ".tmp", "trash-00000000-0000-4000-8000-000000000000-abcd");
    await mkdir(trash, { recursive: true });
    await writeFile(join(trash, baseName(original.path)), "stale copy");
    const before = (await auditEvents(kit, p)).length;
    const lates: Asset[] = [];
    const attempts: number[] = [];
    retentionSeams.betweenPlanAndChange = async ({ attempt }) => {
      attempts.push(attempt);
      lates.push(await deriveFrom(p, sf.source.id, original.id, "ocr-text", "txt", `late words ${attempt}`));
    };
    // A stale attempt touches nothing before it stops: a roll-back that could not put a moved file back finds none to put back.
    seams.failUndo = "trashed";
    const err = await destroyRaw(kit.repo, p.id, [original.id], "tester", { includeDerived: true }).catch((e: unknown) => e);
    seams.failUndo = undefined;
    expect(err).toBeInstanceOf(DestroyPlanStaleError);
    expect(kit.repo.integrityWarnings.map((w) => w.kind)).not.toContain("rolled-back-incomplete-write");
    expect(attempts).toEqual([0, 1, 2, 3]);
    expect(attempts).toHaveLength(DESTROY_PLAN_RETRIES + 1);
    for (const a of [original, ...lates]) {
      expect(await statusOf(p, sf.source.id, a.id)).toBeUndefined();
      expect(existsSync(abs(a.path))).toBe(true);
    }
    expect(existsSync(join(trash, baseName(original.path)))).toBe(true);
    expect(await walk(abs(`${p.folder}/retention`))).toEqual([]);
    const events = await auditEvents(kit, p);
    expect(destroyEvents(events)).toEqual([]);
    expect(destroyedReports(events)).toEqual([]);
    // Only the stored derived files were recorded since.
    expect(events.length - before).toBe(lates.length);
    expect(verifyChain(events).ok).toBe(true);
    expect((await readdir(join(kit.lib.root, ".tmp"))).filter((n) => n.startsWith("txn-"))).toEqual([]);
  });

  it("the backups are read again on the next attempt: a backup made between the attempts that holds the late file is named in the audit entry", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const old = await backupProject(kit.repo, p.id);
    let late: Asset | undefined;
    let between: BackupResult | undefined;
    retentionSeams.betweenPlanAndChange = async ({ attempt, hold }) => {
      if (attempt !== 0) return;
      late = await deriveFrom(p, sf.source.id, original.id, "ocr-text", "txt", "late words");
      kit.clock.now = new Date("2026-11-20T08:00:00.000Z");
      between = await backupProjectHeld(kit.repo, hold, p.id);
    };
    kit.clock.now = new Date("2026-11-11T09:30:00.000Z");
    const r = await destroyRaw(kit.repo, p.id, [original.id], "tester", { includeDerived: true });
    const names = [old, between!].map((b) => `Backups/${baseName(b.path)}`).sort();
    expect(names[0]).not.toBe(names[1]);
    const ev = destroyEvents(await auditEvents(kit, p));
    expect(ev).toHaveLength(1);
    expect([...(ev[0]!.details as { backupsToRemove: string[] }).backupsToRemove].sort()).toEqual(names);
    expect([...(await certOf(p, r.certificatePath)).backups.containing].sort()).toEqual(names);
    expect(await statusOf(p, sf.source.id, late!.id)).toBe("destroyed");
    expect(existsSync(between!.path)).toBe(false);
  });

  it("a crash between the stale attempt and the next leaves nothing half done; the destruction can then be done and takes the late file", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    let late: Asset | undefined;
    const attempts: number[] = [];
    retentionSeams.betweenPlanAndChange = async ({ attempt }) => {
      attempts.push(attempt);
      if (attempt === 0) late = await deriveFrom(p, sf.source.id, original.id, "ocr-text", "txt", "late words");
      else throw new SimulatedCrash("the process died between the attempts");
    };
    await expect(destroyRaw(kit.repo, p.id, [original.id], "tester", { includeDerived: true })).rejects.toBeInstanceOf(SimulatedCrash);
    // Only the stale plan is tried again; any other failure goes out as it is.
    expect(attempts).toEqual([0, 1]);
    retentionSeams.betweenPlanAndChange = undefined;
    // The stale attempt rolled back and removed its marker before the next one began.
    expect((await readdir(join(kit.lib.root, ".tmp"))).filter((n) => n.startsWith("txn-") || n.startsWith("trash-"))).toEqual([]);
    const again = await kit.reopen({ index: createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring }) });
    expect(again.integrityWarnings.map((w) => w.kind)).not.toContain("rolled-back-incomplete-write");
    for (const a of [original, late!]) {
      expect((await again.getSource(p.id, sf.source.id)).assets.find((x) => x.id === a.id)?.status).toBeUndefined();
      expect(existsSync(abs(a.path))).toBe(true);
    }
    expect(await walk(abs(`${p.folder}/retention`))).toEqual([]);
    expect(destroyEvents(await auditEvents(kit, p))).toEqual([]);
    expect(verifyChain(await auditEvents(kit, p)).ok).toBe(true);
    const r = await destroyRaw(again, p.id, [original.id], "tester", { includeDerived: true });
    expect((await certOf(p, r.certificatePath)).assets.map((a) => a.assetId).sort()).toEqual([original.id, late!.id].sort());
  });

  it("a crash inside the change of the attempt after a stale one rolls back completely on the next open (R26)", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    let late: Asset | undefined;
    retentionSeams.betweenPlanAndChange = async ({ attempt }) => {
      if (attempt === 0) late = await deriveFrom(p, sf.source.id, original.id, "ocr-text", "txt", "late words");
      else seams.crashAt = "before-audit";
    };
    await expect(destroyRaw(kit.repo, p.id, [original.id], "tester", { includeDerived: true })).rejects.toBeInstanceOf(SimulatedCrash);
    retentionSeams.betweenPlanAndChange = undefined;
    const again = await kit.reopen({ index: createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring }) });
    expect(again.integrityWarnings.map((w) => w.kind)).toContain("rolled-back-incomplete-write");
    for (const a of [original, late!]) {
      expect((await again.getSource(p.id, sf.source.id)).assets.find((x) => x.id === a.id)?.status).toBeUndefined();
      expect(existsSync(abs(a.path))).toBe(true);
    }
    expect(await walk(abs(`${p.folder}/retention`))).toEqual([]);
    expect(destroyEvents(await auditEvents(kit, p))).toEqual([]);
    expect(verifyChain(await auditEvents(kit, p)).ok).toBe(true);
  });
});

describe("FR-832, found on the way and mended by FR-833", () => {
  // Before FR-833 the live index went on finding the words of a destroyed derived text until it was built again
  // (index/db.ts putSource kept a source's earlier text when the new one was undefined). The destruction's re-index
  // now carries an explicit text (R863 3).
  it("after a destruction with derived files, the live index no longer finds the destroyed text's words", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    await deriveFrom(p, sf.source.id, sf.assets[0]!.id, "ocr-text", "txt", "zanzibarite words");
    expect(found(p, "zanzibarite")).toBe(1);
    await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester", { includeDerived: true });
    expect(found(p, "zanzibarite")).toBe(0);
  });
});

describe("FR-832: a destruction whose plan is not stale is as it was", () => {
  it("the certificate's content and key order, and the change's audit entry, are as before", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const proxy = await deriveFrom(p, sf.source.id, original.id, "proxy", "jpg", "PROXY bytes");
    const ocr = await deriveFrom(p, sf.source.id, original.id, "ocr-text", "txt", "kept text");
    const old = await backupProject(kit.repo, p.id);
    kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    const markers: string[] = [];
    seams.beforeMkdir = async () => {
      for (const n of await readdir(join(kit.lib.root, ".tmp"))) if (/^txn-.+\.json$/u.test(n)) markers.push((JSON.parse(await readFile(join(kit.lib.root, ".tmp", n), "utf8")) as { txn: string }).txn);
    };
    const changesBefore = await changeLines(p);
    const r = await destroyRaw(kit.repo, p.id, [original.id], "Dr. Ana Ruiz");
    seams.beforeMkdir = undefined;
    const changesAfter = await changeLines(p);
    const newChanges = () => changesAfter.slice(changesBefore.length);
    const text = await readFile(r.certificatePath, "utf8");
    expect(text).toBe(`${JSON.stringify(r.original, null, 2)}\n`);
    expect(Object.keys(r.original)).toEqual(["formatVersion", "kind", "projectId", "at", "actor", "rule", "method", "includeDerived", "assets", "trashedCopies", "backups", "oldCopies", "notice"]);
    const row = (a: Asset) => ({ assetId: a.id, sourceId: sf.source.id, role: a.role, kind: a.kind, path: a.path, sha256: a.sha256, bytes: a.bytes, encrypted: a.encrypted });
    expect(r.original).toEqual({
      formatVersion: 1,
      kind: "destruction-certificate",
      projectId: p.id,
      at: "2026-12-02T10:15:00.000Z",
      actor: "Dr. Ana Ruiz",
      rule: { rawDataDestroyAfter: "2026-12-01" },
      method: "overwrite-then-unlink",
      includeDerived: false,
      assets: [row(original), row(proxy)],
      trashedCopies: [],
      backups: { status: "pending", containing: [`Backups/${baseName(old.path)}`], deleted: [] },
      oldCopies: { status: "none", notDestroyed: [], note: "Old copies of the library left by a move: none known to this computer." },
      notice:
        "Each file was overwritten with zeros and then deleted. This is a best effort: on solid-state drives (SSD), on copy-on-write file systems (such as APFS, Btrfs or ZFS) and in file system snapshots, and wherever cloud sync or backup software outside this app copied the library, earlier copies of the data may still exist. This certificate covers the copies this app manages.",
    });
    expect(Object.keys(r.original.assets as object[])).toHaveLength(2);
    expect(await statusOf(p, sf.source.id, ocr.id)).toBeUndefined();
    const ev = destroyEvents(await auditEvents(kit, p));
    expect(ev).toHaveLength(1);
    expect(Object.keys(ev[0]!.details as object)).toEqual(["op", "certificate", "certificateSha256", "backupsToRemove", "backupsUnreadable", "destroyedAssets", "txn", "changes"]);
    expect((ev[0]!.details as { destroyedAssets: string[] }).destroyedAssets).toEqual([original.id, proxy.id]);
    // FR-832's test gap (design FR837R892 G2): the entry, value by value (repo/destroy.ts `recorded`, repo/mutate.ts's details).
    expect(new Set(markers).size).toBe(1);
    expect(ev[0]).toMatchObject({ action: "delete", entity: { type: "project", id: p.id }, actor: "tester" });
    expect(ev[0]!.details).toEqual({
      op: "retention.destroy",
      certificate: basename(r.certificatePath),
      certificateSha256: createHash("sha256").update(text).digest("hex"),
      backupsToRemove: [`Backups/${baseName(old.path)}`],
      backupsUnreadable: [],
      destroyedAssets: [original.id, proxy.id],
      // The id of this change's transaction, as its marker in `.tmp` carried it while the change ran.
      txn: markers[0],
      // Four changes: the original's /destroyedAt and /status, then the viewing copy's /destroyedAt and /status.
      changes: 4,
    });
    expect(newChanges().map((c) => [(c.entity as { id: string }).id, c.field])).toEqual([
      [original.id, "/destroyedAt"],
      [original.id, "/status"],
      [proxy.id, "/destroyedAt"],
      [proxy.id, "/status"],
    ]);
  });
});

describe("FR-832: the seam is a test seam (R47)", () => {
  it("retentionSeams.betweenPlanAndChange is called under test, never under production", async () => {
    const p = await makeProject(kit, GOV(false));
    const a = await rawSource(p);
    const b = await rawSource(p);
    const calls: number[] = [];
    retentionSeams.betweenPlanAndChange = async ({ attempt }) => void calls.push(attempt);
    const env = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      await destroyRaw(kit.repo, p.id, [a.assets[0]!.id], "tester");
    } finally {
      process.env.NODE_ENV = env;
    }
    expect(calls).toEqual([]);
    await destroyRaw(kit.repo, p.id, [b.assets[0]!.id], "tester");
    expect(calls).toEqual([0]);
  });
});
