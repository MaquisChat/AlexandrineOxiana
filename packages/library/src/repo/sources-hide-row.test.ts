/**
 * FR-846 B: "Hide from this list" for a destroyed file's line in its source's list, and "List again". The record is
 * never deleted: a hide is ONE governed, audited, crash-safe change (R26) that sets `hiddenFromListAt` on one destroyed
 * file's record (op `asset.hide-row`); "List again" is one such change that clears it on every hidden destroyed file of
 * the source (op `asset.show-row`). Neither re-indexes. Everything that reads the record (the backup's discard, the
 * restore's count, the export's count, a transcript's parent) still sees the destroyed file.
 */
import { existsSync } from "node:fs";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Asset, Project, Provenance, SourceDraft, SourceFile } from "@ao/core";
import { BackupDiscardedError, backupProject, backupSeams, listBackups, restoreBackup } from "../export/backup.js";
import { exportProjectOpenFormats } from "../export/project-export.js";
import { PASS, addSource, auditEvents, makeKit, makeProject, scratchFile, walk, type Kit } from "../export/test-kit.js";
import { destroyRaw, destroyRawHeld } from "../retention.js";
import { NotFoundError, PolicyDeniedError, ProjectLockedError, ReadOnlyLibraryError } from "./errors.js";
import type { IndexSink } from "./state.js";
import { AssetNotDestroyedError } from "./sources.js";
import { SimulatedCrash, openTestRepo, seams } from "./testing.js";

let kit: Kit;
beforeEach(async () => {
  kit = await makeKit("ao-hide-row-");
});
afterEach(async () => {
  seams.crashAt = undefined;
  backupSeams.afterSnapshot = undefined;
  backupSeams.beforeCommit = undefined;
  await kit.close();
});

/** Identifiable raw data with a retention date; exports may hold identifiable data (so the export's count is seen). */
const GOV = (encrypted = false) => `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
  deidentifiedExportsOnly: false
encryption:
  atRest: ${encrypted ? "required" : "optional"}
consent:
  requireLegalBasis: false
retention:
  rawDataDestroyAfter: 2026-12-01
captureMethods: [manual_upload]
`;

const RAW = "RAW-interview-bytes-Hq7Zp2";
const DESTROYED_AT = "2026-12-02T10:15:00.000Z";
const HIDDEN_AT = "2026-12-08T09:00:00.000Z";
const abs = (rel: string) => join(kit.lib.root, ...rel.split("/"));

interface Scene {
  p: Project;
  sid: string;
  /** The destroyed original. */
  gone: string;
  /** A second destroyed original. */
  gone2: string;
  /** A live original. */
  live: string;
  /** A live transcript made from the first original (kept after its destruction). */
  transcript: string;
}

async function scene(opts: { encrypted?: boolean; destroy?: boolean } = {}): Promise<Scene> {
  const p = await makeProject(kit, GOV(opts.encrypted), opts.encrypted === true);
  const a = await scratchFile(kit, "interview.mp3", `${RAW} one`);
  const b = await scratchFile(kit, "second.mp3", `${RAW} two`);
  const c = await scratchFile(kit, "consent.pdf", "%PDF-1.4 consent");
  const sf = await addSource(kit, p, {
    type: "interview",
    title: "Interview one",
    identifiable: true,
    files: [
      { path: a, role: "original", handling: "copy" },
      { path: b, role: "original", handling: "copy" },
      { path: c, role: "original", handling: "copy" },
    ],
  });
  const [gone, gone2, live] = sf.assets.map((x) => x.id) as [string, string, string];
  const t = await scratchFile(kit, "t.vtt", "WEBVTT\n\n00:00.000 --> 00:01.000\nhello\n");
  const transcript = await kit.repo.addDerivedAsset(p.id, sf.source.id, {
    fromPath: t,
    kind: "transcript",
    tool: "test",
    ext: "vtt",
    derivation: { parents: [gone], operation: "transcribe", provider: "test", ranAt: "local", params: {}, at: kit.clock.now.toISOString(), triggeredBy: "tester" },
  });
  if (opts.destroy !== false) {
    kit.clock.now = new Date(DESTROYED_AT);
    await destroyRaw(kit.repo, p.id, [gone, gone2], "tester");
  }
  kit.clock.now = new Date(HIDDEN_AT);
  return { p, sid: sf.source.id, gone, gone2, live, transcript: transcript.id };
}

/** The bytes of the source's record file. */
async function recordBytes(s: Scene): Promise<Buffer> {
  const sf = await kit.repo.getSource(s.p.id, s.sid);
  const name = kit.repo.getProject(s.p.id).encryption.enabled ? "source.json.enc" : "source.json";
  return readFile(abs(`${sf.source.folder}/${name}`));
}
const assetOf = (sf: SourceFile, id: string): Asset => sf.assets.find((a) => a.id === id)!;
const hiddenOf = (sf: SourceFile): string[] => sf.assets.filter((a) => a.hiddenFromListAt !== undefined).map((a) => a.id);
const without = <T extends object>(o: T, ...keys: string[]) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

/** The project's change-log lines that name `id`. */
async function changesOf(p: Project, id: string): Promise<Array<Record<string, unknown>>> {
  const dir = abs(`${kit.repo.getProject(p.id).folder}/changes`);
  const out: Array<Record<string, unknown>> = [];
  for (const f of (await readdir(dir)).sort()) {
    for (const line of (await readFile(join(dir, f), "utf8")).split("\n")) {
      if (!line.trim()) continue;
      const c = JSON.parse(line) as Record<string, unknown>;
      if (JSON.stringify(c.entity ?? c).includes(id)) out.push(c);
    }
  }
  return out;
}

describe("FR-846 B: hiding a destroyed file's line", () => {
  it("is one governed change to that file's record: the field is the change's time, audited as asset.hide-row with its txn, before/after in the change log; nothing else changes", async () => {
    const s = await scene();
    const before = await kit.repo.getSource(s.p.id, s.sid);
    const events = (await auditEvents(kit, s.p)).length;
    const back = await kit.repo.hideAssetRow(s.p.id, s.sid, s.gone);
    const after = await kit.repo.getSource(s.p.id, s.sid);
    expect(back).toEqual(after);
    expect(assetOf(after, s.gone)).toEqual({ ...assetOf(before, s.gone), hiddenFromListAt: HIDDEN_AT });
    // Every other file's record, the source's provenance and its other fields are as they were.
    for (const id of [s.gone2, s.live, s.transcript]) expect(assetOf(after, id)).toEqual(assetOf(before, id));
    expect(after.assets.map((a) => a.id)).toEqual(before.assets.map((a) => a.id));
    expect(without(after.source, "modifiedAt", "modifiedBy")).toEqual(without(before.source, "modifiedAt", "modifiedBy"));
    expect(after.source.provenance).toEqual(before.source.provenance);
    expect(after.annotations).toEqual(before.annotations);
    // One audit entry, the store request every change of a source's record asks.
    const ev = await auditEvents(kit, s.p);
    expect(ev).toHaveLength(events + 1);
    expect(ev.at(-1)).toMatchObject({ action: "store", decision: { result: "allow" }, entity: { type: "asset", id: s.gone }, details: { op: "asset.hide-row", txn: expect.any(String) } });
    expect((ev.at(-1)!.details as { changes: number }).changes).toBeGreaterThan(0);
    // The record's before/after is in the change log, under that file.
    const changes = await changesOf(s.p, s.gone);
    expect(JSON.stringify(changes)).toContain("hiddenFromListAt");
    expect(JSON.stringify(changes)).toContain(HIDDEN_AT);
  });

  it("a line already hidden: nothing changes and the record is the answer (no second audit entry, the record's bytes as they were)", async () => {
    const s = await scene();
    await kit.repo.hideAssetRow(s.p.id, s.sid, s.gone);
    const bytes = await recordBytes(s);
    const events = (await auditEvents(kit, s.p)).length;
    kit.clock.now = new Date("2026-12-09T09:00:00.000Z");
    const again = await kit.repo.hideAssetRow(s.p.id, s.sid, s.gone);
    expect(assetOf(again, s.gone).hiddenFromListAt).toBe(HIDDEN_AT);
    expect(await recordBytes(s)).toEqual(bytes);
    expect((await auditEvents(kit, s.p)).length).toBe(events);
  });

  it("the record is read again inside the change: two hides at once of two files both land; two of the same file make one change", async () => {
    const s = await scene();
    const hides = async () => (await auditEvents(kit, s.p)).filter((e) => (e.details as { op?: string })?.op === "asset.hide-row").length;
    await Promise.all([kit.repo.hideAssetRow(s.p.id, s.sid, s.gone), kit.repo.hideAssetRow(s.p.id, s.sid, s.gone2)]);
    let sf = await kit.repo.getSource(s.p.id, s.sid);
    expect(assetOf(sf, s.gone).hiddenFromListAt).toBe(HIDDEN_AT);
    expect(assetOf(sf, s.gone2).hiddenFromListAt).toBe(HIDDEN_AT);
    expect(await hides()).toBe(2);
    await kit.repo.showAssetRows(s.p.id, s.sid);
    const [a, b] = await Promise.all([kit.repo.hideAssetRow(s.p.id, s.sid, s.gone), kit.repo.hideAssetRow(s.p.id, s.sid, s.gone)]);
    sf = await kit.repo.getSource(s.p.id, s.sid);
    expect(a).toEqual(sf);
    expect(b).toEqual(sf);
    expect(await hides()).toBe(3);
    const shows = async () => (await auditEvents(kit, s.p)).filter((e) => (e.details as { op?: string })?.op === "asset.show-row").length;
    const before = await shows();
    await Promise.all([kit.repo.showAssetRows(s.p.id, s.sid), kit.repo.showAssetRows(s.p.id, s.sid)]);
    expect(await shows()).toBe(before + 1);
    expect(hiddenOf(await kit.repo.getSource(s.p.id, s.sid))).toEqual([]);
  });

  it("refuses, writing nothing and recording nothing: a file that is not destroyed, another source's file, a file that is not there, a source that is not there", async () => {
    const s = await scene();
    const other = await addSource(kit, s.p, { title: "Other", files: [{ path: await scratchFile(kit, "o.pdf", "%PDF other"), role: "original", handling: "copy" }] });
    kit.clock.now = new Date("2026-12-02T11:00:00.000Z");
    await destroyRaw(kit.repo, s.p.id, [other.assets[0]!.id], "tester").catch(() => undefined);
    kit.clock.now = new Date(HIDDEN_AT);
    const bytes = await recordBytes(s);
    const events = (await auditEvents(kit, s.p)).length;
    await expect(kit.repo.hideAssetRow(s.p.id, s.sid, s.live)).rejects.toBeInstanceOf(AssetNotDestroyedError);
    await expect(kit.repo.hideAssetRow(s.p.id, s.sid, s.transcript)).rejects.toBeInstanceOf(AssetNotDestroyedError);
    await expect(kit.repo.hideAssetRow(s.p.id, s.sid, other.assets[0]!.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(kit.repo.hideAssetRow(s.p.id, s.sid, "01JZZZZZZZZZZZZZZZZZZZZZZZ")).rejects.toBeInstanceOf(NotFoundError);
    await expect(kit.repo.hideAssetRow(s.p.id, "01JZZZZZZZZZZZZZZZZZZZZZZZ", s.gone)).rejects.toBeInstanceOf(NotFoundError);
    expect(await recordBytes(s)).toEqual(bytes);
    expect((await auditEvents(kit, s.p)).length).toBe(events);
    const live = assetOf(await kit.repo.getSource(s.p.id, s.sid), s.live);
    expect(live).not.toHaveProperty("hiddenFromListAt");
  });

  it("a locked project and a read-only library are refused, for a hide and for List again; nothing is written", async () => {
    const s = await scene({ encrypted: true });
    await kit.repo.hideAssetRow(s.p.id, s.sid, s.gone2);
    const bytes = await recordBytes(s);
    // The lock and the unlock are audited themselves: only this change's entries are counted.
    const rows = async () => (await auditEvents(kit, s.p)).filter((e) => /^asset\.(hide|show)-row$/u.test(String((e.details as { op?: string })?.op))).length;
    const events = await rows();
    await kit.repo.lockProject(s.p.id);
    await expect(kit.repo.hideAssetRow(s.p.id, s.sid, s.gone)).rejects.toBeInstanceOf(ProjectLockedError);
    await expect(kit.repo.showAssetRows(s.p.id, s.sid)).rejects.toBeInstanceOf(ProjectLockedError);
    await kit.repo.unlockProject(s.p.id, PASS);
    const ro = await openTestRepo({ ...kit.lib, mode: "read-only", readOnlyReason: "locked-by-other-device" }, kit.ring, { clock: () => kit.clock.now, tz: "UTC", actor: "tester", scryptN: 2 ** 10 });
    await ro.unlockProject(s.p.id, PASS).catch(() => undefined);
    await expect(ro.hideAssetRow(s.p.id, s.sid, s.gone)).rejects.toBeInstanceOf(ReadOnlyLibraryError);
    // Already hidden, still refused: a read-only library is told so first.
    await expect(ro.hideAssetRow(s.p.id, s.sid, s.gone2)).rejects.toBeInstanceOf(ReadOnlyLibraryError);
    await expect(ro.showAssetRows(s.p.id, s.sid)).rejects.toBeInstanceOf(ReadOnlyLibraryError);
    expect(await recordBytes(s)).toEqual(bytes);
    expect(await rows()).toBe(events);
  });

  it("the probe of ruling 6: legal basis made required after an identifiable source was stored without one refuses the hide with the rule's own sentence; the refusal is audited and nothing is written", async () => {
    const gov = GOV();
    const p = await makeProject(kit, gov);
    const f = await scratchFile(kit, "a.mp3", RAW);
    const draft: SourceDraft = {
      projectIds: [p.id], type: "interview", title: { variants: [{ lang: "en", kind: "original", value: "No basis" }] }, creators: [], identifiers: {}, caseAttributes: {},
      availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [],
    };
    const provenance: Provenance = { captureMethod: "manual_upload", capturedAt: kit.clock.now.toISOString(), tool: { name: "t", version: "1" }, fileHashes: {}, legal: { status: "consented" }, identifiable: true };
    const sf = await kit.repo.createSource(p.id, draft, [{ path: f, role: "original", handling: "copy" }], { provenance });
    kit.clock.now = new Date(DESTROYED_AT);
    await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester");
    const g = await kit.repo.getGovernance(p.id);
    await kit.repo.setGovernance(p.id, gov.replace("requireLegalBasis: false", "requireLegalBasis: true"), { baseSha256: g.sha256 });
    const before = await kit.repo.getSource(p.id, sf.source.id);
    const err = await kit.repo.hideAssetRow(p.id, sf.source.id, sf.assets[0]!.id).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PolicyDeniedError);
    expect((err as PolicyDeniedError).reason).toBe("Record a legal basis for identifiable data before storing it");
    expect(await kit.repo.getSource(p.id, sf.source.id)).toEqual(before);
    expect((await auditEvents(kit, p)).at(-1)).toMatchObject({ action: "store", decision: { result: "deny", reason: "Record a legal basis for identifiable data before storing it" }, details: { op: "asset.hide-row" } });
  });

  for (const [point, committed] of [["before-changes", false], ["before-audit", false], ["before-marker-delete", true]] as const) {
    it(`a crash at ${point}: on reopening the hide is ${committed ? "committed" : "rolled back"} (R26)`, async () => {
      const s = await scene();
      const events = (await auditEvents(kit, s.p)).filter((e) => (e.details as { op?: string })?.op === "asset.hide-row").length;
      seams.crashAt = point;
      await expect(kit.repo.hideAssetRow(s.p.id, s.sid, s.gone)).rejects.toBeInstanceOf(SimulatedCrash);
      await kit.reopen();
      const after = assetOf(await kit.repo.getSource(s.p.id, s.sid), s.gone);
      const hides = (await auditEvents(kit, s.p)).filter((e) => (e.details as { op?: string })?.op === "asset.hide-row").length;
      if (committed) {
        expect(after.hiddenFromListAt).toBe(HIDDEN_AT);
        expect(hides).toBe(events + 1);
      } else {
        expect(after).not.toHaveProperty("hiddenFromListAt");
        expect(hides).toBe(events);
      }
      expect(after.status).toBe("destroyed");
    });
  }

  it("neither a hide nor List again touches the search index (F4: nothing it holds changes)", async () => {
    const s = await scene();
    const calls: string[] = [];
    const sink: IndexSink = { indexSource: () => void calls.push("indexSource"), removeSource: () => void calls.push("removeSource"), indexProject: () => void calls.push("indexProject"), checkpointLog: async () => void calls.push("checkpointLog") };
    await kit.reopen({ index: sink });
    calls.length = 0;
    await kit.repo.hideAssetRow(s.p.id, s.sid, s.gone);
    await kit.repo.showAssetRows(s.p.id, s.sid);
    expect(calls).toEqual([]);
  });

  it("hiding a destroyed original leaves its transcript's record and its link to the original as they were (F11): nothing cascades", async () => {
    const s = await scene();
    const before = await kit.repo.getSource(s.p.id, s.sid);
    await kit.repo.hideAssetRow(s.p.id, s.sid, s.gone);
    const after = await kit.repo.getSource(s.p.id, s.sid);
    const t = assetOf(after, s.transcript);
    expect(t).toEqual(assetOf(before, s.transcript));
    expect(t.derivation?.parents).toEqual([s.gone]);
    expect(t).not.toHaveProperty("status");
    expect(t).not.toHaveProperty("hiddenFromListAt");
    expect(existsSync(abs(t.path))).toBe(true);
    expect(assetOf(after, s.gone2)).not.toHaveProperty("hiddenFromListAt");
  });
});

describe("FR-846 B: List again", () => {
  it("clears the field on every hidden destroyed file of the source in ONE audited change, each file's record before/after in the change log; the lines come back with the same record", async () => {
    const s = await scene();
    const original = await kit.repo.getSource(s.p.id, s.sid);
    await kit.repo.hideAssetRow(s.p.id, s.sid, s.gone);
    await kit.repo.hideAssetRow(s.p.id, s.sid, s.gone2);
    const events = (await auditEvents(kit, s.p)).length;
    const changedBefore = { gone: (await changesOf(s.p, s.gone)).length, gone2: (await changesOf(s.p, s.gone2)).length };
    kit.clock.now = new Date("2026-12-09T09:00:00.000Z");
    const back = await kit.repo.showAssetRows(s.p.id, s.sid);
    const after = await kit.repo.getSource(s.p.id, s.sid);
    expect(back).toEqual(after);
    for (const id of [s.gone, s.gone2, s.live, s.transcript]) expect(assetOf(after, id)).toEqual(assetOf(original, id));
    const ev = await auditEvents(kit, s.p);
    expect(ev).toHaveLength(events + 1);
    expect(ev.at(-1)).toMatchObject({ action: "store", decision: { result: "allow" }, entity: { type: "source", id: s.sid }, details: { op: "asset.show-row", txn: expect.any(String) } });
    expect((await changesOf(s.p, s.gone)).length).toBeGreaterThan(changedBefore.gone);
    expect((await changesOf(s.p, s.gone2)).length).toBeGreaterThan(changedBefore.gone2);
  });

  it("with nothing hidden it changes nothing and answers with the record (no audit entry, the record's bytes as they were)", async () => {
    const s = await scene();
    const bytes = await recordBytes(s);
    const events = (await auditEvents(kit, s.p)).length;
    const back = await kit.repo.showAssetRows(s.p.id, s.sid);
    expect(back).toEqual(await kit.repo.getSource(s.p.id, s.sid));
    expect(await recordBytes(s)).toEqual(bytes);
    expect((await auditEvents(kit, s.p)).length).toBe(events);
  });

  it("clears the field only on files that are destroyed: a live file's record that holds it (hand-edited) keeps it (R29-H H-4 a)", async () => {
    const s = await scene();
    await kit.repo.hideAssetRow(s.p.id, s.sid, s.gone);
    const sf = await kit.repo.getSource(s.p.id, s.sid);
    const file = abs(`${sf.source.folder}/source.json`);
    const raw = JSON.parse(await readFile(file, "utf8")) as SourceFile;
    raw.assets = raw.assets.map((a) => (a.id === s.live ? { ...a, hiddenFromListAt: HIDDEN_AT } : a));
    await writeFile(file, JSON.stringify(raw, null, 2));
    await kit.reopen();
    const back = await kit.repo.showAssetRows(s.p.id, s.sid);
    expect(assetOf(back, s.gone)).not.toHaveProperty("hiddenFromListAt");
    expect(assetOf(back, s.live).hiddenFromListAt).toBe(HIDDEN_AT);
    expect(assetOf(await kit.repo.getSource(s.p.id, s.sid), s.live).hiddenFromListAt).toBe(HIDDEN_AT);
  });

  it("a crash before its audit entry rolls it back: the lines stay hidden (R26)", async () => {
    const s = await scene();
    await kit.repo.hideAssetRow(s.p.id, s.sid, s.gone);
    seams.crashAt = "before-audit";
    await expect(kit.repo.showAssetRows(s.p.id, s.sid)).rejects.toBeInstanceOf(SimulatedCrash);
    await kit.reopen();
    expect(assetOf(await kit.repo.getSource(s.p.id, s.sid), s.gone).hiddenFromListAt).toBe(HIDDEN_AT);
  });
});

describe("FR-846 B: what reads the record still sees a hidden destroyed file", () => {
  it("a backup during which raw data is destroyed and its line hidden is still discarded (the discard reads the record)", async () => {
    const s = await scene({ destroy: false });
    backupSeams.beforeCommit = async (hold) => {
      backupSeams.beforeCommit = undefined;
      await destroyRawHeld(kit.repo, hold, s.p.id, [s.gone], "tester");
      await kit.repo.hideAssetRow(s.p.id, s.sid, s.gone);
    };
    kit.clock.now = new Date(DESTROYED_AT);
    const err = await backupProject(kit.repo, s.p.id).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BackupDiscardedError);
    expect((err as Error).message).toBe("Raw data was destroyed under the retention rule while this backup was being made; the backup was not kept.");
    expect(await listBackups(kit.repo, s.p.id)).toEqual([]);
  });

  it("a hide during a backup neither lets destroyed data into it nor throws a good backup away (F6); the restored copy keeps the field", async () => {
    const s = await scene();
    let during = 0;
    backupSeams.afterSnapshot = async () => {
      if (during++ === 0) await kit.repo.hideAssetRow(s.p.id, s.sid, s.gone);
    };
    const r = await backupProject(kit.repo, s.p.id);
    backupSeams.afterSnapshot = undefined;
    expect(r.warnings).toEqual([]);
    expect(await listBackups(kit.repo, s.p.id)).toHaveLength(1);
    expect((await auditEvents(kit, s.p)).filter((e) => e.action === "backup.discarded")).toEqual([]);
    const files = unzipSync(new Uint8Array(await readFile(r.path)));
    for (const [name, bytes] of Object.entries(files)) expect(Buffer.from(bytes).includes(RAW), name).toBe(false);
    const restored = await restoreBackup(kit.repo, r.path);
    const [nid] = kit.repo.listSourceIds(restored.projectId);
    const back = await kit.repo.getSource(restored.projectId, nid!);
    const hidden = back.assets.filter((a) => a.hiddenFromListAt);
    expect(hidden).toHaveLength(1);
    expect(hidden[0]).toMatchObject({ status: "destroyed", destroyedAt: DESTROYED_AT, hiddenFromListAt: HIDDEN_AT });
    expect(back.assets.filter((a) => a.status === "destroyed")).toHaveLength(2);
  });

  it("a backup made before the destruction, restored after the line was hidden, still leaves the file out and counts it", async () => {
    const s = await scene({ destroy: false });
    kit.clock.now = new Date("2026-12-02T09:59:00.000Z");
    // A copy kept outside the library: the destruction removes the library's own backups that hold the file.
    const offline = join(kit.tmp, "offline copy.zip");
    await writeFile(offline, await readFile((await backupProject(kit.repo, s.p.id)).path));
    kit.clock.now = new Date(DESTROYED_AT);
    await destroyRaw(kit.repo, s.p.id, [s.gone], "tester");
    kit.clock.now = new Date(HIDDEN_AT);
    await kit.repo.hideAssetRow(s.p.id, s.sid, s.gone);
    const r = await restoreBackup(kit.repo, offline);
    expect(r.notes[0]).toBe("1 file was destroyed earlier under a retention rule and was not restored.");
    expect(r.leftOut).toHaveLength(1);
  });

  it("the export still counts a hidden destroyed file as omitted, says so, and its record keeps the field", async () => {
    const s = await scene();
    await kit.repo.hideAssetRow(s.p.id, s.sid, s.gone);
    const out = await exportProjectOpenFormats(kit.repo, s.p.id, join(kit.tmp, "out"));
    expect(out.omittedFiles).toBe(2);
    expect(await readFile(join(out.path, "notes.txt"), "utf8")).toContain("2 files were destroyed under the project's retention rule and are not included.");
    const rel = (await walk(out.path)).find((f) => f.endsWith("source.json"))!;
    const exported = JSON.parse(await readFile(join(out.path, rel), "utf8")) as SourceFile;
    expect(exported.assets.find((a) => a.id === s.gone)).toMatchObject({ status: "destroyed", hiddenFromListAt: HIDDEN_AT });
    expect(exported.assets.find((a) => a.id === s.gone2)).not.toHaveProperty("hiddenFromListAt");
    for (const f of await walk(out.path)) {
      if (f.includes(".")) expect((await readFile(join(out.path, f)).catch(() => Buffer.alloc(0))).includes(RAW), f).toBe(false);
    }
  });
});
