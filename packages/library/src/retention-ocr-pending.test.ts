/**
 * FR-832 (Ruling R864 6, R863 2b): a destruction drops the pending OCR entries of the originals it destroys, in its own
 * governed change, as it drops their pending viewing proxies: entries not yet run and entries marked failed alike. An
 * entry of another original that is not destroyed stays. The certificate and the destruction's audit entry are as
 * they were.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { newId, type AuditEvent, type PendingOcr, type Project, type SourceFile } from "@ao/core";
import { addSource, auditEvents, makeKit, makeProject, scratchFile, type Kit } from "./export/test-kit.js";
import { OcrQueue } from "./import/ocr.js";
import { InvalidInputError } from "./repo/errors.js";
import { editPendingOcr } from "./repo/repo.js";
import { destroyRaw } from "./retention.js";
import type { WorkerClient, WorkerJob } from "./worker-client.js";

let kit: Kit;
beforeEach(async () => {
  kit = await makeKit("ao-retention-ocr-");
});
afterEach(async () => {
  await kit.close();
});

const GOV = `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
  deidentifiedExportsOnly: true
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
retention:
  rawDataDestroyAfter: 2026-12-01
captureMethods: [manual_upload]
`;

/** One identifiable source with three scanned PDF originals. */
async function scans(p: Project): Promise<SourceFile> {
  const files = [];
  for (const n of ["a", "b", "c"]) files.push({ path: await scratchFile(kit, `scan-${n}.pdf`, `%PDF-1.4 scanned page ${n}`), role: "original" as const, handling: "copy" as const });
  return addSource(kit, p, { type: "interview", title: "Scanned notes", identifiable: true, files });
}

const job = (assetId: string, failed = false): PendingOcr => ({
  id: newId(),
  assetId,
  queuedAt: "2026-11-10T09:30:00.000Z",
  ...(failed ? { failed: { code: "TOOL_FAILED", at: "2026-11-10T09:31:00.000Z", attempts: 3 } } : {}),
});

/** A media worker stand-in that records every job it is given. */
function recordingWorker(): { worker: WorkerClient; calls: WorkerJob[] } {
  const calls: WorkerJob[] = [];
  const worker = {
    async submit(_projectId: string, j: WorkerJob) {
      calls.push(j);
      throw new Error("no job should reach the worker");
    },
  } as unknown as WorkerClient;
  return { worker, calls };
}

const ocrPendingEvents = (events: AuditEvent[]) => events.filter((e) => (e.details as { op?: string } | undefined)?.op === "asset.ocr-pending");
const destroyEvents = (events: AuditEvent[]) => events.filter((e) => e.action === "delete" && (e.details as { op?: string }).op === "retention.destroy");

/** A source whose originals a (pending), b (failed) and c (failed) have OCR entries. */
async function withEntries(p: Project) {
  const sf = await scans(p);
  const [a, b, c] = sf.assets;
  const entries = { a: job(a!.id), b: job(b!.id, true), c: job(c!.id, true) };
  await editPendingOcr(kit.repo, p.id, sf.source.id, () => [entries.a, entries.b, entries.c]);
  return { sf, a: a!, b: b!, c: c!, entries };
}

describe("FR-832 (R864 6): a destruction drops its files' pending OCR entries", () => {
  it("the entries of the destroyed originals, pending and failed, are gone from source.json; another original's entry stays", async () => {
    const p = await makeProject(kit, GOV);
    const { sf, a, b, entries } = await withEntries(p);
    const q = new OcrQueue({ repo: kit.repo });
    expect((await q.failures(p.id)).map((f) => f.jobId).sort()).toEqual([entries.b.id, entries.c.id].sort());
    kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    await destroyRaw(kit.repo, p.id, [a.id, b.id], "tester", { includeDerived: true });
    const after = await kit.repo.getSource(p.id, sf.source.id);
    expect(after.pendingOcr).toEqual([entries.c]);
    // The researcher's list of OCR failures no longer names the destroyed file.
    expect(await q.failures(p.id)).toEqual([expect.objectContaining({ sourceId: sf.source.id, jobId: entries.c.id })]);
  });

  it("dropped in the destruction's own change: no separate change, and the destruction's audit entry is as it was", async () => {
    const p = await makeProject(kit, GOV);
    const { a, b } = await withEntries(p);
    const before = (await auditEvents(kit, p)).length;
    kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    const r = await destroyRaw(kit.repo, p.id, [a.id, b.id], "tester");
    const since = (await auditEvents(kit, p)).slice(before);
    expect(ocrPendingEvents(since)).toEqual([]);
    expect(since.map((e) => e.action)).toEqual(["delete", "retention.destroyed"]);
    const ev = destroyEvents(since)[0]!;
    expect(Object.keys(ev.details as object)).toEqual(["op", "certificate", "certificateSha256", "backupsToRemove", "backupsUnreadable", "destroyedAssets", "txn", "changes"]);
    expect(ev.details).toMatchObject({ destroyedAssets: [a.id, b.id], changes: 4 });
    expect((r.original.assets as Array<{ assetId: string }>).map((x) => x.assetId)).toEqual([a.id, b.id]);
  });

  it("a resumePending afterwards starts no job, writes no change and reports nothing for the destroyed files", async () => {
    const p = await makeProject(kit, GOV);
    const { sf, a, b, entries } = await withEntries(p);
    kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    await destroyRaw(kit.repo, p.id, [a.id, b.id], "tester");
    const before = (await auditEvents(kit, p)).length;
    const { worker, calls } = recordingWorker();
    const q = new OcrQueue({ repo: kit.repo, worker, sleep: async () => {} });
    const seen: unknown[] = [];
    q.onResult((res) => seen.push(res));
    expect(await q.resumePending(p.id)).toEqual([]);
    expect(seen).toEqual([]);
    expect(calls).toEqual([]);
    expect((await auditEvents(kit, p)).length).toBe(before);
    expect((await kit.repo.getSource(p.id, sf.source.id)).pendingOcr).toEqual([entries.c]);
  });

  it("a destruction that is refused (not due) drops nothing", async () => {
    const p = await makeProject(kit, GOV);
    const { sf, a, b, entries } = await withEntries(p);
    const before = (await auditEvents(kit, p)).length;
    kit.clock.now = new Date("2026-11-20T10:15:00.000Z");
    await expect(destroyRaw(kit.repo, p.id, [a.id, b.id], "tester", { onlyDue: kit.clock.now })).rejects.toBeInstanceOf(InvalidInputError);
    expect((await kit.repo.getSource(p.id, sf.source.id)).pendingOcr).toEqual([entries.a, entries.b, entries.c]);
    expect((await auditEvents(kit, p)).length).toBe(before);
  });

  it("a source whose only entries are dropped keeps no empty list; a source with none is written as before", async () => {
    const p = await makeProject(kit, GOV);
    const one = await scans(p);
    const two = await scans(p);
    await editPendingOcr(kit.repo, p.id, one.source.id, () => [job(one.assets[0]!.id), job(one.assets[0]!.id, true)]);
    kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    await destroyRaw(kit.repo, p.id, [one.assets[0]!.id, two.assets[0]!.id], "tester");
    const a1 = await kit.repo.getSource(p.id, one.source.id);
    expect(a1.pendingOcr).toBeUndefined();
    expect(Object.keys(a1)).not.toContain("pendingOcr");
    expect(Object.keys(await kit.repo.getSource(p.id, two.source.id))).not.toContain("pendingOcr");
  });
});

describe("FR-832 (last point): a failed entry of an original an earlier build destroyed is not listed among the OCR failures", () => {
  it("left out of failures() (the count follows), without a change to the stored entries; a failed entry of a live original is still listed", async () => {
    const p = await makeProject(kit, GOV);
    const { sf, a, entries } = await withEntries(p);
    kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    await destroyRaw(kit.repo, p.id, [a.id], "tester");
    // As an earlier build left it: the destroyed original's failed entry is still in source.json.
    const stale = job(a.id, true);
    await editPendingOcr(kit.repo, p.id, sf.source.id, (list) => [...list, stale]);
    const stored = (await kit.repo.getSource(p.id, sf.source.id)).pendingOcr;
    expect(stored).toEqual([entries.b, entries.c, stale]);
    const q = new OcrQueue({ repo: kit.repo });
    const listed = await q.failures(p.id);
    expect(listed.map((f) => f.jobId).sort()).toEqual([entries.b.id, entries.c.id].sort());
    expect(listed).toHaveLength(2);
    expect((await kit.repo.getSource(p.id, sf.source.id)).pendingOcr).toEqual(stored);
  });
});
