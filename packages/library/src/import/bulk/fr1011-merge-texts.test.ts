/**
 * FR-1011: merging an item that waits for review into another source carries over everything that was made from its
 * files or written on them (texts with their versions, highlights and notes, tags, participants, a session), in the one
 * change the decision is; undoing the import takes back exactly that. Synthetic data only.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { newId, type Annotation, type Asset, type Project, type SourceDraft, type SourceFile } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { DEID_GOV, FAST, OPEN_GOV, PASS, makeKit, makeProject, plainOf, scratchFile, walk, type Kit } from "../../export/test-kit.js";
import { deletedHere, importChange, projectCollectionsAndTags, projectReviewEntries } from "../../repo/repo.js";
import { NotFoundError, ProjectLockedError } from "../../repo/errors.js";
import { openLibrary } from "../../library.js";
import { listMark, tombstoneHash } from "../../repo/tombstones.js";
import { SimulatedCrash, openTestRepo, seams, type CrashPoint } from "../../repo/testing.js";
import { destroyRaw } from "../../retention.js";
import { readAssetText, transcriptVersions } from "../../source-actions.js";
import { addTranscriptVersion, readTranscript } from "../../transcript-segments.js";
import { ocrQueueFor } from "../ocr.js";
import { proxyQueueFor } from "../proxies.js";
import { appendJournal, findBatch, readJournal } from "./batch.js";
import { annotationHash, shareOut, unedited, type SharedParts } from "./merge.js";
import { decideReview } from "./review.js";
import { undoBatch } from "./undo.js";
import { planAnnotations } from "./update.js";

let kit: Kit;
beforeEach(async () => {
  kit = await makeKit("ao-fr1011-");
});
afterEach(async () => {
  seams.crashAt = undefined;
  await kit.close();
});

const NOW = "2026-11-10T09:30:00.000Z";
const VTT = "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nWelcome to the market.\n";
const EDITED = "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nWelcome to the old market.\n";
const SEGMENTS = JSON.stringify([{ start: 0, end: 2, text: "Welcome to the market.", lang: "en", flags: [] }]);
const SCAN_TEXT = "The words of the scanned page.";
const SHARED_TEXT = "The words of the file both have.";

const draft = (title: string, extra: Partial<SourceDraft> = {}): SourceDraft => ({
  projectIds: [],
  type: "video",
  title: { variants: [{ lang: "en", kind: "original", value: title }] },
  creators: [],
  identifiers: {},
  caseAttributes: {},
  availability: { status: "available" },
  collectionIds: [],
  tagIds: [],
  participantIds: [],
  ...extra,
});
const provenance = (extra: Record<string, unknown> = {}) => ({
  captureMethod: "manual_upload" as const,
  capturedAt: NOW,
  tool: { name: "test", version: "1" },
  fileHashes: {},
  legal: { status: "public" as const, basis: "test basis" },
  identifiable: false,
  ...extra,
});
const file = async (name: string, data: string) => ({ path: await scratchFile(kit, name, data), role: "original" as const, handling: "copy" as const });

async function derive(p: Project, sourceId: string, parents: string[], kind: string, name: string, text: string, over: Partial<NonNullable<Asset["derivation"]>> = {}, tool = "test-tool"): Promise<Asset> {
  return kit.repo.addDerivedAsset(p.id, sourceId, {
    fromPath: await scratchFile(kit, name, text),
    kind,
    tool,
    ext: name.slice(name.lastIndexOf(".") + 1),
    derivation: { parents, operation: kind, provider: "test", ranAt: "local", params: {}, at: NOW, triggeredBy: "user", ...over },
  });
}
async function transcribed(p: Project, sourceId: string, media: string): Promise<Asset[]> {
  const over = { operation: "transcribe", params: { model: "small", detectedLanguages: ["en"] } };
  return [await derive(p, sourceId, [media], "transcript", "t.vtt", VTT, over, "whisper-small"), await derive(p, sourceId, [media], "transcript", "t.json", SEGMENTS, over, "whisper-small")];
}

/** An annotation as an import stores it: with its key and the hash of its content. */
function imported(key: string, sourceId: string, assetId: string, quote: string): Annotation {
  const a: Annotation = { id: newId(), sourceId, kind: "highlight", anchors: [{ kind: "pdf", id: newId(), assetId, page: 1, rects: [{ x: 1, y: 2, w: 3, h: 4 }], sortIndex: "00000|000010|00020" }], quote, color: "#ffd400", externalKey: key, createdAt: NOW };
  return { ...a, externalHash: annotationHash(a) };
}
const hand = (assetId: string, body: string) => ({ kind: "note" as const, assetId, anchors: [{ page: 1, rects: [{ x: 1, y: 1, w: 1, h: 1 }] }], body, colorName: "yellow" as const });

const BATCH = "01919999-0000-7000-8000-00000000b001";
const BATCH2 = "01919999-0000-7000-8000-00000000b002";
const BATCH3 = "01919999-0000-7000-8000-00000000b003";

/** A batch as an import leaves it, whose one item waits for review. */
async function batchOf(p: Project, sourceId: string, id = BATCH, more: Record<string, unknown> = {}): Promise<void> {
  const number = [BATCH, BATCH2, BATCH3].indexOf(id) + 1;
  await kit.repo.mutate(p.id, { action: "store", store: { identifiable: false, hasLocation: false } }, async (tx) => {
    const base = `${p.folder}/imports/batch-000${number}`;
    await tx.mkdir(base);
    const enc = tx.encrypted ? { encrypt: true } : {};
    const n = (s: string) => `${base}/${s}${tx.encrypted ? ".enc" : ""}`;
    await tx.writeFile(n("batch.json"), JSON.stringify({ id, projectId: p.id, number, source: { kind: "folder", location: "Papers" }, options: {}, notes: [], governance: [], startedAt: NOW, counts: { created: 0, merged: 0, skipped: 0, failed: 0, needsReview: 1 }, state: "finished", createdSourceIds: [sourceId], createdCollectionIds: [], createdTagIds: [], ...more }), enc);
    await appendJournal(tx, p.folder, `imports/batch-000${number}`, [{ key: "a.pdf", outcome: "needs-review", sourceId }]);
  });
}
const journalOf = async (p: Project, id = BATCH) => readJournal(kit.repo, p.id, `imports/batch-000${[BATCH, BATCH2, BATCH3].indexOf(id) + 1}`);

interface World {
  p: Project;
  reviewed: SourceFile;
  target: SourceFile;
  item: string;
  tags: { shared: string; onlyReviewed: string };
  people: { direct: string; bySession: string };
  session: string;
}

/** A source that waits for review, with everything a person can have made on it, and the source it is merged into. */
async function world(encrypted = false): Promise<World> {
  const p = await makeProject(kit, OPEN_GOV, encrypted);
  const shared = (await kit.repo.createTag(p.id, "both")).id;
  const onlyReviewed = (await kit.repo.createTag(p.id, "field")).id;
  const direct = (await kit.repo.createParticipant(p.id, {})).id;
  const bySession = (await kit.repo.createParticipant(p.id, {})).id;
  const session = (await kit.repo.createSession(p.id, { date: "2026-03-14", participantIds: [bySession], legalBasis: "consent" })).id;
  const target = await kit.repo.createSource(p.id, draft("The one that stays", { tagIds: [shared] }), [await file("same.pdf", "%PDF-1.4 same")], {
    provenance: provenance(),
    annotations: (id: string, assets: Asset[]) => [imported("zotero:BOTH0001", id, assets[0]!.id, "both have it")],
  });
  await derive(p, target.source.id, [target.assets[0]!.id], "ocr-text", "own.txt", SHARED_TEXT, { operation: "ocr" });
  const r = await kit.repo.createSource(
    p.id,
    draft("Waits for review", { tagIds: [shared, onlyReviewed], participantIds: [direct], sessionId: session }),
    [await file("talk.mp4", "film"), await file("scan.pdf", "%PDF-1.4 scan"), await file("same.pdf", "%PDF-1.4 same"), await file("photo.jpg", "photo")],
    {
      provenance: provenance({ importBatchId: BATCH }),
      reviewItem: { kind: "import", batchId: BATCH, fields: {}, reasons: ["It may be a duplicate."] },
      annotations: (id: string, assets: Asset[]) => [
        imported("zotero:BOTH0001", id, assets[2]!.id, "both have it"),
        imported("zotero:KEPT0001", id, assets[1]!.id, "kept"),
        imported("zotero:GONE0001", id, assets[1]!.id, "deleted by the person"),
        imported("zotero:EDIT0001", id, assets[2]!.id, "given a note"),
      ],
    },
  );
  const id = r.source.id;
  const [film, scan, same, photo] = r.assets as [Asset, Asset, Asset, Asset];
  const [vtt] = await transcribed(p, id, film.id);
  await addTranscriptVersion(kit.repo, p.id, id, { text: EDITED, format: "vtt", basedOn: vtt!.id });
  await derive(p, id, [film.id], "platform-captions", "c.vtt", `${VTT}\n`, { operation: "platform-captions" }, "platform");
  await derive(p, id, [scan.id], "ocr-text", "scan.txt", SCAN_TEXT, { operation: "ocr" });
  await derive(p, id, [same.id], "ocr-text", "same.txt", SHARED_TEXT, { operation: "ocr" });
  await derive(p, id, [same.id], "translation", "tr.txt", "In translation.");
  await derive(p, id, [photo.id], "proxy", "proxy.jpg", "small photo", { operation: "image.proxy", params: { location: "strip" } });
  const now = await kit.repo.getSource(p.id, id);
  const byKey = (k: string) => now.annotations.find((a) => a.externalKey === k)!.id;
  await kit.repo.deleteAnnotation(p.id, id, byKey("zotero:GONE0001"));
  await kit.repo.updateAnnotation(p.id, id, byKey("zotero:EDIT0001"), { body: "my own words" });
  await kit.repo.createAnnotation(p.id, id, hand(scan.id, "a note by hand"));
  await batchOf(p, id);
  const item = (await projectReviewEntries(kit.repo, p.id)).find((e) => e.kind === "import" && e.sourceId === id)!.id;
  return { p, reviewed: await kit.repo.getSource(p.id, id), target: await kit.repo.getSource(p.id, target.source.id), item, tags: { shared, onlyReviewed }, people: { direct, bySession }, session };
}

type Annotated = (id: string, assets: Asset[]) => Annotation[];
/** A source of an import that waits for review. */
async function waiting(p: Project, files: Array<[string, string]>, extra: Partial<SourceDraft> = {}, o: { batch?: string; annotations?: Annotated; zoteroKey?: string } = {}): Promise<SourceFile> {
  const batch = o.batch ?? BATCH;
  return kit.repo.createSource(p.id, draft("Waits too", extra), await Promise.all(files.map(([n, d]) => file(n, d))), {
    provenance: provenance({ importBatchId: batch, ...(o.zoteroKey ? { externalKeys: { zoteroKey: o.zoteroKey } } : {}) }),
    reviewItem: { kind: "import", batchId: batch, fields: {}, reasons: ["It may be a duplicate."] },
    ...(o.annotations ? { annotations: o.annotations } : {}),
  });
}
/** A source it can be merged into. */
const plain = async (p: Project, files: Array<[string, string]>, extra: Partial<SourceDraft> = {}, annotations?: Annotated) =>
  kit.repo.createSource(p.id, draft("Another one that stays", extra), await Promise.all(files.map(([n, d]) => file(n, d))), { provenance: provenance(), ...(annotations ? { annotations } : {}) });
async function mergeInto(p: Project, reviewed: string, target: string): Promise<SourceFile> {
  const item = (await projectReviewEntries(kit.repo, p.id)).find((e) => e.kind === "import" && e.sourceId === reviewed)!.id;
  await decideReview(kit.repo, p.id, item, { action: "merge", sourceId: target });
  return kit.repo.getSource(p.id, target);
}
const settled = (t: SourceFile) => ({ ...t, source: { ...t.source, modifiedAt: "", modifiedBy: "" } });
const withdrawals = async (p: Project, sourceId: string) =>
  (await projectReviewEntries(kit.repo, p.id)).filter((e) => e.sourceId === sourceId && e.cause?.kind === "consent-withdrawal").map((e) => [e.status, e.decision]);

const merge = (w: World) => decideReview(kit.repo, w.p.id, w.item, { action: "merge", sourceId: w.target.source.id });
const targetNow = (w: World) => kit.repo.getSource(w.p.id, w.target.source.id);
const textOf = async (w: World, a: Asset) => (await plainOf(kit, w.p, a.path)).toString("utf8");

describe("a review merge carries over what was made from the files (FR-1011)", () => {
  for (const encrypted of [false, true]) {
    const where = encrypted ? "an encrypted project" : "an open project";
    it(`${where}: the texts go along with their versions, their parents named by the new files; a viewing copy is made again`, async () => {
      const w = await world(encrypted);
      await merge(w);
      expect(kit.repo.listSourceIds(w.p.id)).toEqual([w.target.source.id]);
      const t = await targetNow(w);
      const original = (sha: string) => t.assets.filter((a) => a.role === "original" && a.sha256 === sha);
      const [film, scan, same, photo] = w.reviewed.assets.filter((a) => a.role === "original").map((a) => original(a.sha256)) as [Asset[], Asset[], Asset[], Asset[]];
      expect([film.length, scan.length, same.length, photo.length]).toEqual([1, 1, 1, 1]);
      expect(same[0]!.id).toBe(w.target.assets[0]!.id); // the target's own file

      const derived = t.assets.filter((a) => a.role === "derived");
      const of = (kind: string) => derived.filter((a) => a.kind === kind);
      expect(of("transcript").map((a) => a.derivation!.parents)).toEqual([[film[0]!.id], [film[0]!.id], [film[0]!.id]]);
      expect(of("platform-captions").map((a) => a.derivation!.parents)).toEqual([[film[0]!.id]]);
      expect(of("translation").map((a) => a.derivation!.parents)).toEqual([[same[0]!.id]]);
      // The text both had is there once.
      expect(of("ocr-text").map((a) => a.derivation!.parents)).toEqual([[same[0]!.id], [scan[0]!.id]]);
      expect(await readAssetText(kit.repo, w.p.id, t.source.id, of("ocr-text")[1]!.id)).toBe(SCAN_TEXT);

      // The chain of versions is whole: the edited one names the machine's, by its new id.
      const versions = transcriptVersions(t);
      const machine = versions.find((a) => a.derivation!.operation === "transcribe" && a.path.includes(".vtt"))!;
      const edit = versions.find((a) => a.derivation!.operation === "human-edit")!;
      expect(edit.derivation!.params.basedOn).toBe(machine.id);
      const read = await readTranscript(kit.repo, w.p.id, t.source.id, edit.id);
      expect(read.segments).toMatchObject([{ text: "Welcome to the old market.", lang: "en", edit: "edited" }]);
      expect((await readTranscript(kit.repo, w.p.id, t.source.id, machine.id)).segments).toMatchObject([{ text: "Welcome to the market.", lang: "en" }]);

      // Every file of the target is in its folder, named after it; sealed in an encrypted project.
      expect(new Set(t.assets.map((a) => a.id)).size).toBe(t.assets.length);
      for (const a of t.assets) {
        expect(a.sourceId).toBe(t.source.id);
        expect(a.path.startsWith(`${t.source.folder}/${a.role === "derived" ? "derived" : "original"}/`)).toBe(true);
        expect(a.encrypted).toBe(encrypted);
        expect(a.path.endsWith(".enc")).toBe(encrypted);
        const raw = await readFile(join(kit.lib.root, ...a.path.split("/")), "latin1");
        if (encrypted) expect(raw).not.toMatch(/market|scanned page|translation/u);
      }
      expect(edit.path).toMatch(/The one that stays - transcript - .*human-edit - modified /u);

      // The viewing copy is not copied: it waits to be made for the new original, under the rule it had.
      expect(of("proxy")).toEqual([]);
      expect(t.pendingProxies).toMatchObject([{ type: "image.proxy", assetId: photo[0]!.id, location: "strip" }]);
      expect((await kit.repo.verifyAudit(w.p.id)).ok).toBe(true);
    });

    it(`${where}: highlights and notes go along on the new files; none is doubled, a deleted one stays deleted`, async () => {
      const w = await world(encrypted);
      await merge(w);
      const t = await targetNow(w);
      const scanId = t.assets.find((a) => a.sha256 === w.reviewed.assets[1]!.sha256)!.id;
      const sameId = w.target.assets[0]!.id;
      expect(t.annotations.map((a) => [a.externalKey, a.body, a.anchors[0]!.assetId])).toEqual([
        ["zotero:BOTH0001", undefined, sameId],
        ["zotero:KEPT0001", undefined, scanId],
        ["zotero:EDIT0001", "my own words", sameId],
        [undefined, "a note by hand", scanId],
      ]);
      expect(t.annotations.every((a) => a.sourceId === t.source.id)).toBe(true);
      expect(new Set([...t.annotations, ...w.reviewed.annotations].map((a) => a.id)).size).toBe(8);
      expect(t.annotations[1]!.anchors[0]).toMatchObject({ sortIndex: "00000|000010|00020" });
      expect(t.deletedAnnotationKeys).toEqual(["zotero:GONE0001"]);
      // Still as imported, or still the person's: a later import updates the one and keeps the other.
      expect(t.annotations.slice(1, 3).map(unedited)).toEqual([true, false]);
      const plan = planAnnotations(
        t,
        ["zotero:BOTH0001", "zotero:KEPT0001", "zotero:GONE0001", "zotero:EDIT0001"].map((key) => ({ key, kind: "highlight" as const })),
        (s) => imported(s.key, t.source.id, scanId, s.key === "zotero:KEPT0001" ? "kept" : "changed at its source"),
      );
      expect(plan.added).toEqual([]);
      expect(plan.updated.map((u) => u.before.externalKey)).toEqual(["zotero:BOTH0001"]);
      expect(plan).toMatchObject({ kept: ["zotero:EDIT0001"], deletedHere: 1 });
    });
  }

  it("tags, participants and the session go along; a later withdrawal reaches the target", async () => {
    const w = await world();
    const consent = await kit.repo.createConsent(w.p.id, { participantId: w.people.direct, scope: "video", date: "2026-03-14" });
    await merge(w);
    const t = await targetNow(w);
    expect(t.source.tagIds).toEqual([w.tags.shared, w.tags.onlyReviewed]);
    expect(t.source.participantIds).toEqual([w.people.direct]);
    expect(t.source.sessionId).toBe(w.session);
    expect((await kit.repo.withdrawConsent(w.p.id, consent.id)).flaggedSourceIds).toEqual([t.source.id]);
  });

  it("a target with a session keeps it: the people of the other session are linked to it by themselves", async () => {
    const w = await world();
    const own = await kit.repo.createSession(w.p.id, { date: "2026-04-01", legalBasis: "consent" });
    await kit.repo.linkSourceToFieldwork(w.p.id, w.target.source.id, { sessionId: own.id });
    const consent = await kit.repo.createConsent(w.p.id, { participantId: w.people.bySession, scope: "video", date: "2026-03-14" });
    await merge(w);
    const t = await targetNow(w);
    expect(t.source.sessionId).toBe(own.id);
    expect(t.source.participantIds).toEqual([w.people.direct, w.people.bySession]);
    expect((await kit.repo.withdrawConsent(w.p.id, consent.id)).flaggedSourceIds).toEqual([t.source.id]);
  });

  it("a recording that was destroyed is not brought back: its record goes along as evidence, and the texts kept of it", async () => {
    const w = await world();
    const film = w.reviewed.assets[0]!;
    await destroyRaw(kit.repo, w.p.id, [film.id], "tester");
    const record = (await kit.repo.getSource(w.p.id, w.reviewed.source.id)).assets.find((a) => a.id === film.id)!;
    expect(record.status).toBe("destroyed");
    await merge(w);
    const t = await targetNow(w);
    expect(t.assets.filter((a) => a.sha256 === film.sha256)).toEqual([{ ...record, sourceId: t.source.id }]);
    expect(existsSync(join(kit.lib.root, ...film.path.split("/")))).toBe(false);
    expect(transcriptVersions(t).map((a) => a.derivation!.parents)).toEqual([[film.id], [film.id], [film.id]]);
    await undoBatch(kit.repo, w.p.id, BATCH);
    expect((await targetNow(w)).assets).toEqual(w.target.assets);
  });

  it("text recognition and viewing copies still waiting on the reviewed source wait on the target", async () => {
    const w = await world();
    const { editPendingOcr, editPendingProxies } = await import("../../repo/repo.js");
    const [film, scan] = w.reviewed.assets as [Asset, Asset];
    await editPendingOcr(kit.repo, w.p.id, w.reviewed.source.id, (l) => [...l, { id: newId(), assetId: scan.id, queuedAt: NOW }]);
    await editPendingProxies(kit.repo, w.p.id, w.reviewed.source.id, (l) => [...l, { id: newId(), type: "video.proxy", assetId: film.id, location: "coarsen", queuedAt: NOW }]);
    await merge(w);
    const t = await targetNow(w);
    const at = (sha: string) => t.assets.find((a) => a.sha256 === sha)!.id;
    expect(t.pendingOcr).toMatchObject([{ assetId: at(scan.sha256) }]);
    expect(t.pendingProxies?.map((j) => [j.type, j.assetId, j.location])).toEqual([
      ["video.proxy", at(film.sha256), "coarsen"],
      ["image.proxy", at(w.reviewed.assets[3]!.sha256), "strip"],
    ]);
    await undoBatch(kit.repo, w.p.id, BATCH);
    const back = await targetNow(w);
    expect([back.pendingOcr, back.pendingProxies]).toEqual([undefined, undefined]);
  });

  for (const point of ["before-changes", "before-audit", "between-audit", "before-marker-delete"] as CrashPoint[]) {
    it(`a crash at ${point} leaves both sources or the merged one, whole`, async () => {
      const w = await world(true);
      seams.crashAt = point;
      await expect(merge(w)).rejects.toBeInstanceOf(SimulatedCrash);
      await kit.reopen();
      if (!kit.repo.isUnlocked(w.p.id)) await kit.repo.unlockProject(w.p.id, PASS);
      const ids = kit.repo.listSourceIds(w.p.id);
      if (ids.length === 2) {
        expect(point).not.toBe("before-marker-delete");
        expect(await targetNow(w)).toEqual(w.target);
        expect(await kit.repo.getSource(w.p.id, w.reviewed.source.id)).toEqual(w.reviewed);
        for (const a of w.reviewed.assets) expect((await textOf(w, a)).length).toBeGreaterThan(0);
        await merge(w);
      }
      const t = await targetNow(w);
      expect(kit.repo.listSourceIds(w.p.id)).toEqual([t.source.id]);
      expect(t.assets).toHaveLength(2 + 3 + 6);
      expect(t.annotations).toHaveLength(4);
      const onDisk = (await walk(join(kit.lib.root, t.source.folder))).filter((f) => /^(original|derived)\/./u.test(f)).map((f) => `${t.source.folder}/${f}`);
      expect(onDisk.sort()).toEqual(t.assets.map((a) => a.path).sort());
      expect((await kit.repo.verifyAudit(w.p.id)).ok).toBe(true);
    });
  }

  it("undoing the import takes back exactly what the merge added", async () => {
    const w = await world();
    await merge(w);
    const u = await undoBatch(kit.repo, w.p.id, BATCH);
    expect(u).toMatchObject({ revertedMerges: 1, kept: [] });
    const t = await targetNow(w);
    expect({ ...t, source: { ...t.source, modifiedAt: "", modifiedBy: "" } }).toEqual({ ...w.target, source: { ...w.target.source, modifiedAt: "", modifiedBy: "" } });
    const files = (await walk(join(kit.lib.root, t.source.folder))).filter((f) => /^(original|derived)\/./u.test(f));
    expect(files).toHaveLength(2);
  });

  it("undo keeps what the person changed after the merge", async () => {
    const w = await world();
    await merge(w);
    const t = await targetNow(w);
    const note = t.annotations.find((a) => a.body === "a note by hand")!;
    await kit.repo.updateAnnotation(w.p.id, t.source.id, note.id, { body: "changed after the merge" });
    const u = await undoBatch(kit.repo, w.p.id, BATCH);
    expect(u.kept).toEqual([{ kind: "annotation", id: note.id, sourceId: t.source.id, reason: "edited after the import; kept" }]);
    const after = await targetNow(w);
    expect(after.annotations.map((a) => a.body)).toEqual([undefined, "changed after the merge"]);
    // The note may be about the person: the link stays, and with it a later withdrawal.
    expect(after.source).toMatchObject({ participantIds: [w.people.direct], sessionId: w.session });
  });

  it("the record of a merge an older build wrote is undone as before", async () => {
    const w = await world();
    await merge(w);
    const journal = join(kit.lib.root, w.p.folder, "imports", "batch-0001", "journal.jsonl");
    const { writeFile } = await import("node:fs/promises");
    const lines = (await readFile(journal, "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { merge?: Record<string, unknown> });
    const t = await targetNow(w);
    const originals = t.assets.filter((a) => a.role === "original").map((a) => a.id);
    for (const l of lines) if (l.merge) l.merge = { addedAssetIds: (l.merge.addedAssetIds as string[]).filter((x) => originals.includes(x)), filled: l.merge.filled, addedEvidence: l.merge.addedEvidence };
    await writeFile(journal, lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
    await undoBatch(kit.repo, w.p.id, BATCH);
    const after = await targetNow(w);
    // The files it copied go, with what was made from them; nothing it did not record is touched.
    expect(after.assets.map((a) => a.kind)).toEqual(["pdf", "ocr-text", "translation"]);
    expect(after.source.tagIds).toEqual([w.tags.shared, w.tags.onlyReviewed]);
    expect(after.source.participantIds).toEqual([w.people.direct]);
  });

  it("a file that cannot be read stops the merge: both sources stay", async () => {
    const w = await world();
    const { rm } = await import("node:fs/promises");
    await rm(join(kit.lib.root, ...w.reviewed.assets.find((a) => a.kind === "translation")!.path.split("/")));
    await expect(merge(w)).rejects.toThrow();
    expect(await targetNow(w)).toEqual(w.target);
    await expect(kit.repo.getSource(w.p.id, w.reviewed.source.id)).resolves.toEqual(w.reviewed);
    await expect(kit.repo.getSource(w.p.id, newId())).rejects.toBeInstanceOf(NotFoundError);
  });

  it("two imports merged into one source: undoing the first leaves what the second stands on, undoing both leaves nothing", async () => {
    const w = await world();
    const consent = await kit.repo.createConsent(w.p.id, { participantId: w.people.direct, scope: "video", date: "2026-03-14" });
    const r2 = await waiting(w.p, [["talk.mp4", "film"], ["scan.pdf", "%PDF-1.4 scan"]], { participantIds: [w.people.direct], sessionId: w.session, tagIds: [w.tags.onlyReviewed] }, {
      batch: BATCH2,
      annotations: (id, assets) => [imported("zotero:KEPT0001", id, assets[1]!.id, "kept")],
    });
    await derive(w.p, r2.source.id, [r2.assets[0]!.id], "transcript", "t.vtt", VTT, { operation: "transcribe" });
    await derive(w.p, r2.source.id, [r2.assets[0]!.id], "translation", "tr2.txt", "A second translation, by hand.");
    await batchOf(w.p, r2.source.id, BATCH2);
    await merge(w);
    await mergeInto(w.p, r2.source.id, w.target.source.id);

    await undoBatch(kit.repo, w.p.id, BATCH);
    const t = await targetNow(w);
    const film = t.assets.find((a) => a.sha256 === r2.assets[0]!.sha256)!;
    expect(t.assets.map((a) => a.kind)).toEqual(["pdf", "ocr-text", "video", "pdf", "transcript", "translation"]);
    expect(t.assets.slice(4).map((a) => a.derivation!.parents)).toEqual([[film.id], [film.id]]);
    for (const a of t.assets) expect((await textOf(w, a)).length).toBeGreaterThan(0);
    expect(t.annotations.map((a) => a.externalKey)).toEqual(["zotero:BOTH0001", "zotero:KEPT0001"]);
    expect(t.source).toMatchObject({ participantIds: [w.people.direct], sessionId: w.session, tagIds: [w.tags.shared, w.tags.onlyReviewed] });
    expect((await kit.repo.withdrawConsent(w.p.id, consent.id)).flaggedSourceIds).toEqual([t.source.id]);

    await undoBatch(kit.repo, w.p.id, BATCH2);
    expect(settled(await targetNow(w))).toEqual(settled(w.target));
    expect((await walk(join(kit.lib.root, t.source.folder))).filter((f) => /^(original|derived)\/./u.test(f))).toHaveLength(2);
    // The person is no longer linked: the decision is not asked for any more.
    expect(await withdrawals(w.p, t.source.id)).toEqual([["resolved", "undone"]]);
  });

  it("what the person linked by hand after undone imports is not taken by the undo of another", async () => {
    const w = await world();
    const t = w.target.source.id;
    const people = async () => (await targetNow(w)).source.participantIds;
    const r2 = await waiting(w.p, [["b.pdf", "%PDF-1.4 b"]], { participantIds: [w.people.direct] }, { batch: BATCH2 });
    const r3 = await waiting(w.p, [["c.pdf", "%PDF-1.4 c"]], { participantIds: [w.people.direct] }, { batch: BATCH3 });
    await batchOf(w.p, r2.source.id, BATCH2);
    await batchOf(w.p, r3.source.id, BATCH3);
    await merge(w);
    await mergeInto(w.p, r2.source.id, t);
    await undoBatch(kit.repo, w.p.id, BATCH);
    expect(await people()).toEqual([w.people.direct]); // the second import stands on it
    await undoBatch(kit.repo, w.p.id, BATCH2);
    expect(await people()).toEqual([]);
    await kit.repo.linkSourceToFieldwork(w.p.id, t, { participantIds: [w.people.direct] });
    await mergeInto(w.p, r3.source.id, t);
    await undoBatch(kit.repo, w.p.id, BATCH3);
    expect(await people()).toEqual([w.people.direct]);
  });

  it("undo keeps an edit of a carried transcript whole: the version it was made from, and the links to the people", async () => {
    const w = await world();
    const own = await plain(w.p, [["film.mp4", "film"]]);
    const t = await mergeInto(w.p, w.reviewed.source.id, own.source.id);
    const machine = transcriptVersions(t).find((a) => a.derivation!.operation === "transcribe" && a.path.includes(".vtt"))!;
    const edit = await addTranscriptVersion(kit.repo, w.p.id, own.source.id, { text: EDITED.replace("old", "new"), format: "vtt", basedOn: machine.id });
    await undoBatch(kit.repo, w.p.id, BATCH);
    const after = await kit.repo.getSource(w.p.id, own.source.id);
    expect(after.assets.map((a) => a.id).sort()).toEqual([own.assets[0]!.id, edit.id, ...transcriptVersions(t).filter((a) => a.derivation!.operation === "transcribe").map((a) => a.id)].sort());
    expect((await readTranscript(kit.repo, w.p.id, own.source.id, machine.id)).segments).toMatchObject([{ text: "Welcome to the market.", lang: "en" }]);
    expect(after.source).toMatchObject({ participantIds: [w.people.direct], sessionId: w.session });
  });

  it.each(["transcript", "note"] as const)("undo keeps the link to a person while an edited %s of the merge stays for another import", async (what) => {
    const p = await makeProject(kit, OPEN_GOV);
    const person = (await kit.repo.createParticipant(p.id, {})).id;
    const own = await plain(p, [["film.mp4", "film"]]);
    for (const [batch, participantIds] of [[BATCH, [person]], [BATCH2, []]] as Array<[string, string[]]>) {
      const r = await waiting(p, [["film.mp4", "film"]], { participantIds }, { batch, annotations: (id, assets) => [imported("zotero:BOTH0002", id, assets[0]!.id, "both imports have it")] });
      await transcribed(p, r.source.id, r.assets[0]!.id);
      await batchOf(p, r.source.id, batch);
      await mergeInto(p, r.source.id, own.source.id);
    }
    const t = await kit.repo.getSource(p.id, own.source.id);
    if (what === "transcript") await addTranscriptVersion(kit.repo, p.id, own.source.id, { text: EDITED, format: "vtt", basedOn: transcriptVersions(t).find((a) => a.path.includes(".vtt"))!.id });
    else await kit.repo.updateAnnotation(p.id, own.source.id, t.annotations[0]!.id, { body: "about this person" });
    await undoBatch(kit.repo, p.id, BATCH);
    expect((await kit.repo.getSource(p.id, own.source.id)).source.participantIds).toEqual([person]);
  });

  it("undo takes the link to a person off when nothing of the merge was changed, also while its texts stay for another import", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const person = (await kit.repo.createParticipant(p.id, {})).id;
    const own = await plain(p, [["film.mp4", "film"]]);
    for (const [batch, participantIds] of [[BATCH, [person]], [BATCH2, []]] as Array<[string, string[]]>) {
      const r = await waiting(p, [["film.mp4", "film"]], { participantIds }, { batch });
      const [vtt] = await transcribed(p, r.source.id, r.assets[0]!.id);
      await addTranscriptVersion(kit.repo, p.id, r.source.id, { text: EDITED, format: "vtt", basedOn: vtt!.id }); // both imports' own
      await batchOf(p, r.source.id, batch);
      await mergeInto(p, r.source.id, own.source.id);
    }
    await undoBatch(kit.repo, p.id, BATCH);
    expect((await kit.repo.getSource(p.id, own.source.id)).source.participantIds).toEqual([]);
  });

  it("undo keeps an edit of a carried edit with every version behind it", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const own = await plain(p, [["film.mp4", "film"]]);
    const r = await waiting(p, [["film.mp4", "film"]]);
    const [vtt] = await transcribed(p, r.source.id, r.assets[0]!.id);
    const carried = await addTranscriptVersion(kit.repo, p.id, r.source.id, { text: EDITED, format: "vtt", basedOn: vtt!.id });
    await batchOf(p, r.source.id);
    const t = await mergeInto(p, r.source.id, own.source.id);
    expect(t.assets).toHaveLength(4);
    const mine = await addTranscriptVersion(kit.repo, p.id, own.source.id, { text: EDITED.replace("old", "new"), format: "vtt", basedOn: t.assets.find((a) => a.sha256 === carried.sha256)!.id });
    await undoBatch(kit.repo, p.id, BATCH);
    expect((await kit.repo.getSource(p.id, own.source.id)).assets.map((a) => a.id)).toEqual([...t.assets.map((a) => a.id), mine.id]);
  });

  it("undo leaves another session the person chose since", async () => {
    const w = await world();
    await merge(w);
    const other = await kit.repo.createSession(w.p.id, { date: "2026-04-01", legalBasis: "consent" });
    await kit.repo.linkSourceToFieldwork(w.p.id, w.target.source.id, { sessionId: other.id });
    await undoBatch(kit.repo, w.p.id, BATCH);
    expect((await targetNow(w)).source.sessionId).toBe(other.id);
  });

  it("work that waits for a file the target has itself waits there, unless the target has the result or the job", async () => {
    const w = await world();
    const { editPendingOcr, editPendingProxies } = await import("../../repo/repo.js");
    const [film, scan, same] = w.reviewed.assets as [Asset, Asset, Asset];
    await editPendingOcr(kit.repo, w.p.id, w.reviewed.source.id, (l) => [...l, ...[scan, same].map((a) => ({ id: newId(), assetId: a.id, queuedAt: NOW }))]);
    await editPendingProxies(kit.repo, w.p.id, w.reviewed.source.id, (l) => [...l, { id: newId(), type: "video.proxy", assetId: film.id, location: "coarsen", queuedAt: NOW }]);
    const own = await plain(w.p, [["scan.pdf", "%PDF-1.4 scan"], ["same.pdf", "%PDF-1.4 same"], ["photo.jpg", "photo"], ["film.mp4", "film"]]);
    const [oScan, oSame, oPhoto, oFilm] = own.assets as [Asset, Asset, Asset, Asset];
    await derive(w.p, own.source.id, [oSame.id], "ocr-text", "o.txt", "Read here already.", { operation: "ocr" });
    await editPendingProxies(kit.repo, w.p.id, own.source.id, (l) => [...l, { id: newId(), type: "video.proxy", assetId: oFilm.id, location: "strip", queuedAt: NOW }]);
    const before = await kit.repo.getSource(w.p.id, own.source.id);
    const t = await mergeInto(w.p, w.reviewed.source.id, own.source.id);
    expect(t.pendingOcr?.map((j) => j.assetId)).toEqual([oScan.id]);
    expect(t.pendingProxies?.map((j) => [j.assetId, j.location])).toEqual([[oFilm.id, "strip"], [oPhoto.id, "strip"]]);
    await undoBatch(kit.repo, w.p.id, BATCH);
    expect(settled(await kit.repo.getSource(w.p.id, own.source.id))).toEqual(settled(before));
  });

  it("the waiting viewing copies and text recognition are started after the merge", async () => {
    const w = await world();
    const { editPendingOcr } = await import("../../repo/repo.js");
    await editPendingOcr(kit.repo, w.p.id, w.reviewed.source.id, (l) => [...l, { id: newId(), assetId: w.reviewed.assets[1]!.id, queuedAt: NOW }]);
    const copies = vi.spyOn(proxyQueueFor(kit.repo), "enqueue").mockReturnValue(undefined);
    const ocr = ocrQueueFor(kit.repo);
    vi.spyOn(ocr, "available", "get").mockReturnValue(true);
    const read = vi.spyOn(ocr, "resumePending").mockResolvedValue([]);
    await merge(w);
    expect(copies.mock.calls).toEqual([[w.p.id, w.target.source.id]]);
    expect(read.mock.calls).toEqual([[w.p.id]]);
  });

  it("a viewing copy keeps the rule it was made under; one whose rule is not recorded is made without the place", async () => {
    const w = await world();
    const r = await waiting(w.p, [["a.jpg", "photo a"], ["b.jpg", "photo b"]]);
    await derive(w.p, r.source.id, [r.assets[0]!.id], "proxy", "pa.jpg", "small a", { operation: "image.proxy" });
    await derive(w.p, r.source.id, [r.assets[1]!.id], "proxy", "pb.jpg", "small b", { operation: "image.proxy", params: { location: "coarsen" } });
    const t = await mergeInto(w.p, r.source.id, w.target.source.id);
    expect(t.pendingProxies?.map((j) => j.location)).toEqual(["strip", "coarsen"]);
  });

  it("an equal text of another kind, or made from another file, is not the same text", async () => {
    const w = await world();
    const own = await plain(w.p, [["other.mp4", "another film"], ["film.mp4", "film"]]);
    await derive(w.p, own.source.id, [own.assets[0]!.id], "transcript", "o.vtt", VTT, { operation: "transcribe" });
    await derive(w.p, own.source.id, [own.assets[1]!.id], "platform-captions", "c.vtt", VTT, { operation: "platform-captions" });
    const t = await mergeInto(w.p, w.reviewed.source.id, own.source.id);
    const machine = transcriptVersions(t).filter((a) => a.sha256 === w.reviewed.assets.find((x) => x.kind === "transcript")!.sha256);
    expect(machine.map((a) => a.derivation!.parents[0]).sort()).toEqual(own.assets.map((a) => a.id).sort());
    const edit = transcriptVersions(t).find((a) => a.derivation!.operation === "human-edit")!;
    expect(edit.derivation!.params.basedOn).toBe(machine.find((a) => a.derivation!.parents[0] === own.assets[1]!.id)!.id);
  });

  it("a highlight the person deleted in the target does not come back", async () => {
    const w = await world();
    const own = await plain(w.p, [["scan.pdf", "%PDF-1.4 scan"]], {}, (id, assets) => [imported("zotero:KEPT0001", id, assets[0]!.id, "kept")]);
    await kit.repo.deleteAnnotation(w.p.id, own.source.id, own.annotations[0]!.id);
    const t = await mergeInto(w.p, w.reviewed.source.id, own.source.id);
    expect(t.annotations.map((a) => a.externalKey)).toEqual(["zotero:BOTH0001", "zotero:EDIT0001", undefined]);
    expect(t.deletedAnnotationKeys).toEqual(["zotero:KEPT0001", "zotero:GONE0001"]);
  });

  it("a carried highlight with the person's note is still seen as unchanged at its source", async () => {
    const w = await world();
    await merge(w);
    const t = await targetNow(w);
    const plan = planAnnotations(t, [{ key: "zotero:EDIT0001", kind: "highlight" as const }], (s) => imported(s.key, t.source.id, w.target.assets[0]!.id, "given a note"));
    expect(plan).toMatchObject({ added: [], updated: [], kept: [] });
  });

  it("a text carried into an identifiable source is readable by its owner only", async () => {
    const p = await makeProject(kit, DEID_GOV);
    const own = await kit.repo.createSource(p.id, draft("Identifiable"), [await file("x.pdf", "%PDF-1.4 x")], { provenance: provenance({ identifiable: true }) });
    const r = await waiting(p, [["scan.pdf", "%PDF-1.4 scan"]]);
    await derive(p, r.source.id, [r.assets[0]!.id], "ocr-text", "s.txt", SCAN_TEXT, { operation: "ocr" });
    const t = await mergeInto(p, r.source.id, own.source.id);
    expect(t.assets).toHaveLength(3);
    for (const a of t.assets) expect((await stat(join(kit.lib.root, ...a.path.split("/")))).mode & 0o777).toBe(0o600);
  });

  it("a decision still open on a withdrawn consent stays open for what was merged, also when the target's own was settled", async () => {
    const w = await world();
    const own = await plain(w.p, [["o.pdf", "%PDF-1.4 o"]], { participantIds: [w.people.direct] });
    const consent = await kit.repo.createConsent(w.p.id, { participantId: w.people.direct, scope: "video", date: "2026-03-14" });
    await kit.repo.withdrawConsent(w.p.id, consent.id);
    const entry = (await projectReviewEntries(kit.repo, w.p.id)).find((e) => e.sourceId === own.source.id)!;
    await kit.repo.reviewedAfterWithdrawal(w.p.id, entry.id, "Looked at: it may stay.");
    await mergeInto(w.p, w.reviewed.source.id, own.source.id);
    expect(await withdrawals(w.p, own.source.id)).toEqual([["resolved", "reviewed-after-withdrawal"], ["pending", undefined]]);
    await undoBatch(kit.repo, w.p.id, BATCH);
    expect(await withdrawals(w.p, own.source.id)).toEqual([["resolved", "reviewed-after-withdrawal"], ["resolved", "undone"]]);
  });

  it("undo takes back the question about a withdrawn consent with the link that raised it", async () => {
    const w = await world();
    const consent = await kit.repo.createConsent(w.p.id, { participantId: w.people.direct, scope: "video", date: "2026-03-14" });
    await kit.repo.withdrawConsent(w.p.id, consent.id);
    await merge(w);
    expect(await withdrawals(w.p, w.target.source.id)).toEqual([["pending", undefined]]);
    await undoBatch(kit.repo, w.p.id, BATCH);
    expect(await withdrawals(w.p, w.target.source.id)).toEqual([["resolved", "undone"]]);
  });

  for (const encrypted of [false, true]) {
    for (const order of [[1, 2, 3], [3, 1, 2]]) {
      it(`three imports merged into one source of ${encrypted ? "an encrypted" : "an open"} project, undone in the order ${order.join(", ")}: what they share stays to the last`, async () => {
        const w = await world(encrypted);
        const batches = [BATCH, BATCH2, BATCH3];
        const items = [w.reviewed.source.id];
        for (const batch of [BATCH2, BATCH3]) {
          const r = await waiting(w.p, [["talk.mp4", "film"]], { participantIds: [w.people.direct] }, { batch });
          await batchOf(w.p, r.source.id, batch);
          items.push(r.source.id);
        }
        for (const id of items) await mergeInto(w.p, id, w.target.source.id);
        const film = (await targetNow(w)).assets.find((a) => a.sha256 === w.reviewed.assets[0]!.sha256)!;
        for (const [i, n] of order.entries()) {
          expect(await undoBatch(kit.repo, w.p.id, batches[n - 1]!)).toMatchObject({ kept: [] });
          const t = await targetNow(w);
          if (i === 2) continue;
          expect(t.assets.map((a) => a.id)).toContain(film.id);
          expect(await textOf(w, film)).toBe("film");
          expect(t.source.participantIds).toEqual([w.people.direct]);
        }
        expect(settled(await targetNow(w))).toEqual(settled(w.target));
        expect((await kit.repo.verifyAudit(w.p.id)).ok).toBe(true);
      });
    }
  }

  it("a part that several standing imports found is left for each of them", () => {
    const parts = (over: Partial<SharedParts>): SharedParts => ({ assetIds: [], annotationIds: [], deletedKeys: [], participantIds: [], sessionIds: [], tagIds: [], jobIds: [], reviewIds: [], ...over });
    const standing = (batchId: string) => ({ batchId, undone: false, merge: { addedAssetIds: [], filled: [], addedEvidence: [], found: parts({ assetIds: ["film"] }) } });
    const out = shareOut({ addedAssetIds: ["film", "scan"], filled: [], addedEvidence: [] }, BATCH, [standing(BATCH2), standing(BATCH3)]);
    expect(out.rec.addedAssetIds).toEqual(["scan"]);
    expect(out.left).toMatchObject({ assetIds: ["film"], forBatches: [BATCH2, BATCH3] });
  });

  it("two imports with one file, the first of which found nothing on the target: undoing both takes it away", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const own = await plain(p, [["o.pdf", "%PDF-1.4 o"]]);
    for (const batch of [BATCH, BATCH2]) {
      const r = await waiting(p, [["talk.mp4", "film"]], {}, { batch });
      await batchOf(p, r.source.id, batch);
      await mergeInto(p, r.source.id, own.source.id);
    }
    await undoBatch(kit.repo, p.id, BATCH);
    expect((await kit.repo.getSource(p.id, own.source.id)).assets).toHaveLength(2);
    await undoBatch(kit.repo, p.id, BATCH2);
    expect(settled(await kit.repo.getSource(p.id, own.source.id))).toEqual(settled(own));
  });

  it("an undo cut short after a merge and run again takes each merge back once", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const own = await plain(p, [["o.pdf", "%PDF-1.4 o"]]);
    // The person deleted the item once by hand; the merge records its deletion a second time.
    const byHand = await kit.repo.createSource(p.id, draft("Deleted by hand"), [await file("h.pdf", "%PDF-1.4 h")], { provenance: provenance({ externalKeys: { zoteroKey: "K1" } }) });
    const r = await waiting(p, [["talk.mp4", "film"]], {}, { zoteroKey: "K1", annotations: (id, assets) => [{ id: newId(), sourceId: id, kind: "note", anchors: [{ kind: "pdf", id: newId(), assetId: assets[0]!.id, page: 1, rects: [{ x: 1, y: 1, w: 1, h: 1 }] }], body: "a note", createdAt: NOW }] });
    const r2 = await waiting(p, [["talk.mp4", "film"]], {}, { batch: BATCH2 });
    await kit.repo.deleteSource(p.id, byHand.source.id);
    await batchOf(p, r.source.id);
    await batchOf(p, r2.source.id, BATCH2);
    const t = await mergeInto(p, r.source.id, own.source.id);
    await mergeInto(p, r2.source.id, own.source.id);
    await kit.repo.updateAnnotation(p.id, own.source.id, t.annotations[0]!.id, { body: "changed after the merge" });
    for (let i = 0; i < 2; i++) {
      seams.crashAt = "before-marker-delete";
      await expect(undoBatch(kit.repo, p.id, BATCH)).rejects.toBeInstanceOf(SimulatedCrash);
      seams.crashAt = undefined;
      await kit.reopen();
    }
    const u = await undoBatch(kit.repo, p.id, BATCH);
    expect(u.kept.map((k) => k.id)).toEqual([t.annotations[0]!.id]);
    expect(u).toMatchObject({ revertedMerges: 1, reverted: { merged: 1 } });
    expect((await deletedHere(kit.repo, p.id))!("K1")).toBe(true);
    const lines = (await journalOf(p)).filter((e) => e.outcome === "merged");
    expect(lines.map((e) => [e.tombstoned, !!e.merge?.left])).toEqual([[["K1"], false], [undefined, true]]);
    await undoBatch(kit.repo, p.id, BATCH2);
    const after = await kit.repo.getSource(p.id, own.source.id);
    expect(after.assets).toEqual(own.assets);
  });

  it("undo keeps an edit of a carried transcript also when the target's recording was destroyed", async () => {
    const w = await world();
    const own = await plain(w.p, [["film.mp4", "film"]]);
    await destroyRaw(kit.repo, w.p.id, [own.assets[0]!.id], "tester");
    const t = await mergeInto(w.p, w.reviewed.source.id, own.source.id);
    const machine = transcriptVersions(t).filter((a) => a.derivation!.operation === "transcribe");
    const edit = await addTranscriptVersion(kit.repo, w.p.id, own.source.id, { text: EDITED.replace("old", "new"), format: "vtt", basedOn: machine.find((a) => a.path.includes(".vtt"))!.id });
    // An edit of the edit names the same kept version as its parent.
    const again = await addTranscriptVersion(kit.repo, w.p.id, own.source.id, { text: EDITED.replace("old", "newer"), format: "vtt", basedOn: edit.id });
    await undoBatch(kit.repo, w.p.id, BATCH);
    const after = await kit.repo.getSource(w.p.id, own.source.id);
    expect(after.assets.map((a) => a.id).sort()).toEqual([own.assets[0]!.id, ...machine.map((a) => a.id), edit.id, again.id].sort());
    expect((await readTranscript(kit.repo, w.p.id, own.source.id, again.id)).segments).toMatchObject([{ text: "Welcome to the newer market." }]);
  });

  it("an edit of a transcript whose recording the undo takes away goes with it, also when that recording was destroyed", async () => {
    for (const destroyed of [false, true]) {
      const p = await makeProject(kit, OPEN_GOV);
      const own = await plain(p, [["o.pdf", "%PDF-1.4 o"]]);
      const r = await waiting(p, [["talk.mp4", "film"]]);
      const [vtt] = await transcribed(p, r.source.id, r.assets[0]!.id);
      if (destroyed) await destroyRaw(kit.repo, p.id, [r.assets[0]!.id], "tester");
      await batchOf(p, r.source.id);
      const t = await mergeInto(p, r.source.id, own.source.id);
      const machine = transcriptVersions(t).find((a) => a.sha256 === vtt!.sha256)!;
      await addTranscriptVersion(kit.repo, p.id, own.source.id, { text: EDITED, format: "vtt", basedOn: machine.id });
      await undoBatch(kit.repo, p.id, BATCH);
      expect(settled(await kit.repo.getSource(p.id, own.source.id))).toEqual(settled(own));
    }
  });

  it("what was made from a carried transcript stays while that transcript stays", async () => {
    const w = await world();
    const own = await plain(w.p, [["film.mp4", "film"]]);
    const t = await mergeInto(w.p, w.reviewed.source.id, own.source.id);
    const machine = transcriptVersions(t).find((a) => a.derivation!.operation === "transcribe" && a.path.includes(".vtt"))!;
    const made = await derive(w.p, own.source.id, [machine.id], "translation", "mine.txt", "Made after the merge.");
    await addTranscriptVersion(kit.repo, w.p.id, own.source.id, { text: EDITED.replace("old", "new"), format: "vtt", basedOn: machine.id });
    await undoBatch(kit.repo, w.p.id, BATCH);
    expect((await kit.repo.getSource(w.p.id, own.source.id)).assets.map((a) => a.id)).toContain(made.id);
    expect(await readAssetText(kit.repo, w.p.id, own.source.id, made.id)).toBe("Made after the merge.");
  });

  it("a viewing copy still waiting stays with its file, and goes with it", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const own = await plain(p, [["o.pdf", "%PDF-1.4 o"]]);
    const r = await waiting(p, [["b.jpg", "photo"]]);
    await derive(p, r.source.id, [r.assets[0]!.id], "proxy", "x.jpg", "small", { operation: "image.proxy", params: { location: "strip" } });
    const r2 = await waiting(p, [["b.jpg", "photo"]], {}, { batch: BATCH2 });
    await batchOf(p, r.source.id);
    await batchOf(p, r2.source.id, BATCH2);
    await mergeInto(p, r.source.id, own.source.id);
    const t = await mergeInto(p, r2.source.id, own.source.id);
    expect(t.pendingProxies).toHaveLength(1);
    await undoBatch(kit.repo, p.id, BATCH);
    expect((await kit.repo.getSource(p.id, own.source.id)).pendingProxies).toEqual(t.pendingProxies);
    await undoBatch(kit.repo, p.id, BATCH2);
    expect(settled(await kit.repo.getSource(p.id, own.source.id))).toEqual(settled(own));
  });

  it("text recognition that waits for a file left to another import is left too", () => {
    const parts = { assetIds: [], annotationIds: [], deletedKeys: [], participantIds: [], sessionIds: [], tagIds: [], jobIds: [], reviewIds: [] };
    const rec = { addedAssetIds: ["scan", "mine"], filled: [], addedEvidence: [], addedJobIds: ["ocr-scan", "ocr-mine", "proxy-scan"] };
    const job = (id: string, assetId: string) => ({ id, assetId }) as never;
    const r = shareOut(rec, BATCH, [{ batchId: BATCH2, undone: false, merge: { addedAssetIds: [], filled: [], addedEvidence: [], found: { ...parts, assetIds: ["scan"] } } }], {
      pendingOcr: [job("ocr-scan", "scan"), job("ocr-mine", "mine")],
      pendingProxies: [job("proxy-scan", "scan")],
    });
    expect(r.rec).toMatchObject({ addedAssetIds: ["mine"], addedJobIds: ["ocr-mine"] });
    expect(r.left).toMatchObject({ assetIds: ["scan"], forBatches: [BATCH2] });
  });

  it("an undo cut short, and an import merged before it runs again: what is left is noted for that import too", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const own = await plain(p, [["o.pdf", "%PDF-1.4 o"]]);
    const add = async (batch: string) => {
      const r = await waiting(p, [["talk.mp4", "film"]], {}, { batch });
      await batchOf(p, r.source.id, batch);
      await mergeInto(p, r.source.id, own.source.id);
    };
    await add(BATCH);
    await add(BATCH2);
    seams.crashAt = "before-marker-delete";
    await expect(undoBatch(kit.repo, p.id, BATCH)).rejects.toBeInstanceOf(SimulatedCrash);
    seams.crashAt = undefined;
    await kit.reopen();
    await add(BATCH3);
    await undoBatch(kit.repo, p.id, BATCH);
    expect((await journalOf(p)).filter((e) => e.merge?.left).at(-1)!.merge!.left!.forBatches.sort()).toEqual([BATCH2, BATCH3]);
    await undoBatch(kit.repo, p.id, BATCH2);
    expect((await kit.repo.getSource(p.id, own.source.id)).assets).toHaveLength(2);
    await undoBatch(kit.repo, p.id, BATCH3);
    expect((await kit.repo.getSource(p.id, own.source.id)).assets).toEqual(own.assets);
  });

  it("a viewing copy two imports wait for, of a file the target has itself, waits until both are undone", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const own = await plain(p, [["b.jpg", "photo"]]);
    for (const batch of [BATCH, BATCH2]) {
      const r = await waiting(p, [["b.jpg", "photo"]], {}, { batch });
      await derive(p, r.source.id, [r.assets[0]!.id], "proxy", "x.jpg", "small", { operation: "image.proxy", params: { location: "strip" } });
      await batchOf(p, r.source.id, batch);
      await mergeInto(p, r.source.id, own.source.id);
    }
    const jobs = async () => (await kit.repo.getSource(p.id, own.source.id)).pendingProxies?.map((j) => j.assetId);
    expect(await jobs()).toEqual([own.assets[0]!.id]);
    await undoBatch(kit.repo, p.id, BATCH);
    expect(await jobs()).toEqual([own.assets[0]!.id]);
    await undoBatch(kit.repo, p.id, BATCH2);
    expect(await jobs()).toBeUndefined();
  });

  it("a carried highlight whose colour the person changed is still seen as unchanged at its source", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const own = await plain(p, [["scan.pdf", "%PDF-1.4 scan"]]);
    const r = await waiting(p, [["scan.pdf", "%PDF-1.4 scan"]], {}, { annotations: (id, assets) => ["COL00001", "COL00002"].map((k) => imported(`zotero:${k}`, id, assets[0]!.id, "marked")) });
    await kit.repo.updateAnnotation(p.id, r.source.id, r.annotations[0]!.id, { colorName: "green" });
    await kit.repo.updateAnnotation(p.id, r.source.id, r.annotations[1]!.id, { colorName: "green", body: "my own words" });
    const t = await mergeInto(p, r.source.id, own.source.id);
    expect(t.annotations.map((a) => [a.colorName, a.body])).toEqual([["green", undefined], ["green", "my own words"]]);
    const plan = planAnnotations(t, ["COL00001", "COL00002"].map((k) => ({ key: `zotero:${k}`, kind: "highlight" as const })), (s) => imported(s.key, t.source.id, own.assets[0]!.id, "marked"));
    expect(plan).toMatchObject({ added: [], updated: [], kept: [] });
  });

  it("a question about a withdrawn consent stays open while an edited text of the merge stays", async () => {
    const w = await world();
    const own = await plain(w.p, [["film.mp4", "film"]], { participantIds: [w.people.direct] });
    const consent = await kit.repo.createConsent(w.p.id, { participantId: w.people.direct, scope: "video", date: "2026-03-14" });
    await kit.repo.withdrawConsent(w.p.id, consent.id);
    const entry = (await projectReviewEntries(kit.repo, w.p.id)).find((e) => e.sourceId === own.source.id)!;
    await kit.repo.reviewedAfterWithdrawal(w.p.id, entry.id, "Looked at: it may stay.");
    const t = await mergeInto(w.p, w.reviewed.source.id, own.source.id);
    const machine = transcriptVersions(t).find((a) => a.derivation!.operation === "transcribe" && a.path.includes(".vtt"))!;
    await addTranscriptVersion(kit.repo, w.p.id, own.source.id, { text: EDITED.replace("old", "new"), format: "vtt", basedOn: machine.id });
    await undoBatch(kit.repo, w.p.id, BATCH);
    expect(await withdrawals(w.p, own.source.id)).toEqual([["resolved", "reviewed-after-withdrawal"], ["pending", undefined]]);
  });
});

/** Two imports merged into one source, which found the same film: a part of the first that the second stands on. */
async function twoOnOne(p: Project): Promise<SourceFile> {
  const own = await plain(p, [["o.pdf", "%PDF-1.4 o"]]);
  for (const batch of [BATCH, BATCH2]) {
    const r = await waiting(p, [["talk.mp4", "film"]], {}, { batch });
    await batchOf(p, r.source.id, batch);
    await mergeInto(p, r.source.id, own.source.id);
  }
  return own;
}

describe("the collections of the reviewed source go along (FR-1160)", () => {
  const PAGE: Array<[string, string]> = [["o.pdf", "%PDF-1.4 o"]];
  const collection = async (p: Project, name: string) => (await kit.repo.createCollection(p.id, name)).id;
  const inNow = async (p: Project, id: string) => (await kit.repo.getSource(p.id, id)).source.collectionIds;
  /** An import with one item in `collectionIds`, merged into `target`. */
  async function mergedFrom(p: Project, batch: string, target: string, collectionIds: string[], more: Record<string, unknown> = {}): Promise<void> {
    const r = await waiting(p, PAGE, { collectionIds }, { batch });
    await batchOf(p, r.source.id, batch, more);
    await mergeInto(p, r.source.id, target);
  }
  /** Changes the merges written in an import's journal. */
  async function rewrite(p: Project, batch: string, change: (m: Record<string, unknown>) => void): Promise<void> {
    const path = join(kit.lib.root, p.folder, "imports", `batch-000${[BATCH, BATCH2, BATCH3].indexOf(batch) + 1}`, "journal.jsonl");
    const lines = (await readFile(path, "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { merge?: Record<string, unknown> });
    for (const l of lines) if (l.merge) change(l.merge);
    await writeFile(path, lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
  }
  /** As an older build wrote it: nothing of collections in what the merge found, or left for others. */
  const older = (m: Record<string, unknown>) => {
    for (const k of ["found", "left"]) if (m[k]) delete (m[k] as Record<string, unknown>).collectionIds;
  };

  it.each([false, true])("after its own, the target is in those it was not in; the undo takes off exactly these (encrypted: %s)", async (encrypted) => {
    const p = await makeProject(kit, OPEN_GOV, encrypted);
    const [a, b, c] = [await collection(p, "A"), await collection(p, "B"), await collection(p, "C")];
    const own = await plain(p, PAGE, { collectionIds: [b, c] });
    await mergedFrom(p, BATCH, own.source.id, [a, b]);
    expect(await inNow(p, own.source.id)).toEqual([b, c, a]);
    // The record tells what the merge added from what it found: neither lists the other's.
    expect((await journalOf(p)).find((e) => e.decision === "merge")!.merge).toMatchObject({ addedCollectionIds: [a], found: { collectionIds: [b] } });
    expect(await undoBatch(kit.repo, p.id, BATCH)).toMatchObject({ revertedMerges: 1, kept: [] });
    expect(settled(await kit.repo.getSource(p.id, own.source.id))).toEqual(settled(own));
    expect((await kit.repo.verifyAudit(p.id)).ok).toBe(true);
  });

  it.each([[[BATCH, BATCH2]], [[BATCH2, BATCH]]])("a collection of two imports merged into one source stays until both are undone, in the order %j", async (order) => {
    const p = await makeProject(kit, OPEN_GOV);
    const a = await collection(p, "A");
    const own = await plain(p, PAGE);
    for (const batch of [BATCH, BATCH2]) await mergedFrom(p, batch, own.source.id, [a]);
    expect(await inNow(p, own.source.id)).toEqual([a]);
    await undoBatch(kit.repo, p.id, order[0]!);
    expect(await inNow(p, own.source.id)).toEqual([a]);
    await undoBatch(kit.repo, p.id, order[1]!);
    expect(settled(await kit.repo.getSource(p.id, own.source.id))).toEqual(settled(own));
  });

  it("a collection the target was in before stays after both undos", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const a = await collection(p, "A");
    const own = await plain(p, PAGE, { collectionIds: [a] });
    for (const batch of [BATCH, BATCH2]) await mergedFrom(p, batch, own.source.id, [a]);
    for (const batch of [BATCH, BATCH2]) await undoBatch(kit.repo, p.id, batch);
    expect(await inNow(p, own.source.id)).toEqual([a]);
  });

  it("a collection the import made, with only the merged item in it, is still removed by the undo", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const made = await collection(p, "Made by the import");
    const own = await plain(p, PAGE);
    await mergedFrom(p, BATCH, own.source.id, [made], { createdCollectionIds: [made] });
    expect(await inNow(p, own.source.id)).toEqual([made]);
    expect((await undoBatch(kit.repo, p.id, BATCH)).kept).toEqual([]);
    expect(await inNow(p, own.source.id)).toEqual([]);
    expect((await projectCollectionsAndTags(kit.repo, p.id)).collections).toEqual([]);
  });

  it("a collection that is no longer in the project is not written on the target", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const [a, gone] = [await collection(p, "A"), newId()];
    const own = await plain(p, PAGE);
    const r = await waiting(p, PAGE);
    await batchOf(p, r.source.id);
    await importChange(kit.repo, p.id, { action: "store", store: { identifiable: false, hasLocation: false } }, async (ops) => {
      const now = await ops.readSource(r.source.id);
      await ops.writeSource(now, { ...now, source: { ...now.source, collectionIds: [gone, a, a] } });
    }, { op: "source.update", entity: { type: "source", id: r.source.id } });
    await mergeInto(p, r.source.id, own.source.id);
    expect(await inNow(p, own.source.id)).toEqual([a]);
  });

  it.each([[[BATCH, BATCH2]], [[BATCH2, BATCH]]])("the records of two merges an older build wrote are undone as before, in the order %j", async (order) => {
    const p = await makeProject(kit, OPEN_GOV);
    const [a, tag] = [await collection(p, "A"), (await kit.repo.createTag(p.id, "field")).id];
    const own = await plain(p, PAGE, { collectionIds: [a] });
    for (const batch of [BATCH, BATCH2]) {
      const r = await waiting(p, PAGE, { collectionIds: [a], tagIds: [tag] }, { batch });
      await batchOf(p, r.source.id, batch);
      await mergeInto(p, r.source.id, own.source.id);
    }
    const tags = async () => (await kit.repo.getSource(p.id, own.source.id)).source.tagIds;
    for (const batch of [BATCH, BATCH2]) await rewrite(p, batch, older);
    await undoBatch(kit.repo, p.id, order[0]!);
    expect(await tags()).toEqual([tag]);
    await rewrite(p, order[0]!, older);
    await undoBatch(kit.repo, p.id, order[1]!);
    expect(settled(await kit.repo.getSource(p.id, own.source.id))).toEqual(settled(own));
  });

  it("a kind of part that only a later build records does not stop the undo of a merge that moved on", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const own = await plain(p, PAGE);
    const middle = await waiting(p, PAGE, {}, { batch: BATCH2 });
    await batchOf(p, middle.source.id, BATCH2);
    await mergedFrom(p, BATCH, middle.source.id, [await collection(p, "A")]);
    await mergeInto(p, middle.source.id, own.source.id);
    await rewrite(p, BATCH2, (m) => { m.found = { ...(m.found as object), partsOfALaterBuild: ["x"] }; });
    expect((await undoBatch(kit.repo, p.id, BATCH)).kept).toMatchObject([{ sourceId: own.source.id }]);
    expect((await undoBatch(kit.repo, p.id, BATCH2)).kept).toEqual([]);
    expect(settled(await kit.repo.getSource(p.id, own.source.id))).toEqual(settled(own));
  });

  it("what an older build found or left, without collections, is shared out with a record that has them", () => {
    const parts = { assetIds: [], annotationIds: [], deletedKeys: [], participantIds: [], sessionIds: [], tagIds: ["t"], jobIds: [], reviewIds: [] };
    const none = { addedAssetIds: [], filled: [], addedEvidence: [] };
    const others = [
      { batchId: BATCH2, undone: true, merge: { ...none, addedTagIds: ["t"], left: { ...parts, forBatches: [BATCH] } } },
      { batchId: BATCH3, undone: false, merge: { ...none, found: parts } },
    ];
    // An update of Zotero's: its own membership is handed back to be taken off.
    const r = shareOut({ ...none, addedCollectionIds: ["a"], found: parts }, BATCH, others);
    expect(r.rec).toMatchObject({ addedCollectionIds: ["a"], addedTagIds: [] });
    expect(r.left).toMatchObject({ tagIds: ["t"], collectionIds: [], forBatches: [BATCH3] });
    expect(shareOut({ ...none, addedCollectionIds: ["a", "b"] }, BATCH, [{ batchId: BATCH3, undone: false, merge: { ...none, found: { ...parts, collectionIds: ["b"] } } }])).toMatchObject({
      rec: { addedCollectionIds: ["a"] },
      left: { collectionIds: ["b"], forBatches: [BATCH3] },
    });
    // Left by an import undone here, for a merge an older build wrote, which does not say that it found it.
    const leftHere = { batchId: BATCH2, undone: true, merge: { ...none, left: { ...parts, collectionIds: ["c"], forBatches: [BATCH] } } };
    expect(shareOut({ ...none, found: parts }, BATCH, [leftHere]).rec).toMatchObject({ addedCollectionIds: [], addedTagIds: ["t"] });
  });
});

describe("a deletion that an undo left recorded because another source still has the item (FR-1185)", () => {
  const STORE = { action: "store" as const, store: { identifiable: false, hasLocation: false } };
  /** How often the item is recorded as deleted here. */
  async function counted(p: Project, key: string): Promise<number> {
    const f = join(kit.lib.root, p.folder, "imports", p.encryption.enabled ? "deleted-items.json.enc" : "deleted-items.json");
    if (!existsSync(f)) return 0;
    const t = JSON.parse((await plainOf(kit, p, `${p.folder}/imports/${p.encryption.enabled ? "deleted-items.json.enc" : "deleted-items.json"}`)).toString("utf8")) as { secret: string; zotero: string[]; counts?: Record<string, number> };
    const h = tombstoneHash(t.secret, key);
    return t.zotero.includes(h) ? (t.counts?.[h] ?? 1) : 0;
  }
  const held = async (p: Project, id: string) => (await findBatch(kit.repo, p.id, id))!.heldDeletions;

  /** Two imports: the first's item merged into the second's, that one into a source of the person's own. */
  async function chain(encrypted = false): Promise<{ p: Project; own: SourceFile }> {
    const p = await makeProject(kit, OPEN_GOV, encrypted);
    const own = await plain(p, [["o.pdf", "%PDF-1.4 o"]]);
    const first = await waiting(p, [["a.pdf", "%PDF-1.4 a"]], {}, { zoteroKey: "K1KEPT11" });
    const middle = await waiting(p, [["b.pdf", "%PDF-1.4 b"]], {}, { zoteroKey: "K2KEPT22", batch: BATCH2 });
    await batchOf(p, first.source.id);
    await batchOf(p, middle.source.id, BATCH2);
    await mergeInto(p, first.source.id, middle.source.id);
    await mergeInto(p, middle.source.id, own.source.id);
    expect([await counted(p, "K1KEPT11"), await counted(p, "K2KEPT22")]).toEqual([2, 1]);
    return { p, own };
  }
  /** An import that skipped its item, which another import's source has too. */
  async function skipped(): Promise<{ p: Project; carrier: SourceFile }> {
    const p = await makeProject(kit, OPEN_GOV);
    const r = await waiting(p, [["a.pdf", "%PDF-1.4 a"]], {}, { zoteroKey: "K1" });
    await batchOf(p, r.source.id);
    await decideReview(kit.repo, p.id, (await projectReviewEntries(kit.repo, p.id)).find((e) => e.sourceId === r.source.id)!.id, { action: "skip" });
    const carrier = await waiting(p, [["b.pdf", "%PDF-1.4 b"]], {}, { zoteroKey: "K1", batch: BATCH2 });
    await batchOf(p, carrier.source.id, BATCH2);
    expect(await counted(p, "K1")).toBe(1);
    return { p, carrier };
  }
  const byHand = async (p: Project, key: string) => {
    const s = await kit.repo.createSource(p.id, draft("Deleted by hand"), [await file("h.pdf", "%PDF-1.4 h")], { provenance: provenance({ externalKeys: { zoteroKey: key } }) });
    await kit.repo.deleteSource(p.id, s.source.id);
  };

  /** An import of what was deleted here, as it leaves the project: the item's records cleared and noted with it (`old`: as before their number was). */
  async function clearing(p: Project, key: string, id: string, old = false): Promise<void> {
    const r = await waiting(p, [[`${id}.pdf`, `%PDF-1.4 ${id}`]], {}, { zoteroKey: key, batch: id });
    let cleared: Array<[string, number]> = [];
    await importChange(kit.repo, p.id, STORE, async (ops) => void (cleared = await ops.clearDeletions([key])), { op: "import.clear-deleted" });
    await batchOf(p, r.source.id, id, { clearedDeletions: cleared.map(([k]) => k), ...(old ? {} : { clearedCounts: cleared }) });
    expect(await counted(p, key)).toBe(0);
  }
  /** An import with one item, skipped in the review. */
  async function skippedOnly(p: Project, key: string, id = BATCH): Promise<void> {
    const r = await waiting(p, [["a.pdf", `%PDF-1.4 a${id}`]], {}, { zoteroKey: key, batch: id });
    await batchOf(p, r.source.id, id);
    await decideReview(kit.repo, p.id, (await projectReviewEntries(kit.repo, p.id)).find((e) => e.sourceId === r.source.id)!.id, { action: "skip" });
  }

  it.each([false, true])("a deletion by hand before a later import cleared both stays, with that import undone last (number not known: %s)", async (old) => {
    const { p, carrier } = await skipped();
    await undoBatch(kit.repo, p.id, BATCH);
    await kit.repo.deleteSource(p.id, carrier.source.id); // the person's own
    expect(await counted(p, "K1")).toBe(2);
    await clearing(p, "K1", BATCH3, old);
    await undoBatch(kit.repo, p.id, BATCH3);
    expect(await counted(p, "K1")).toBe(1);
    expect((await deletedHere(kit.repo, p.id))!("K1")).toBe(true);
    expect(await held(p, BATCH)).toBeUndefined();
  });

  it.each([[[BATCH, BATCH2]], [[BATCH2, BATCH]]])("the same when both imports are undone after it, in the order %j", async (order) => {
    const p = await makeProject(kit, OPEN_GOV);
    await skippedOnly(p, "K1");
    await byHand(p, "K1");
    await clearing(p, "K1", BATCH2);
    for (const id of order) await undoBatch(kit.repo, p.id, id);
    expect(await counted(p, "K1")).toBe(1);
  });

  it.each([[[BATCH, BATCH2]], [[BATCH2, BATCH]]])("without a deletion by hand nothing stays recorded, in the order %j", async (order) => {
    const p = await makeProject(kit, OPEN_GOV);
    await skippedOnly(p, "K1");
    await clearing(p, "K1", BATCH2);
    for (const id of order) await undoBatch(kit.repo, p.id, id);
    expect(await counted(p, "K1")).toBe(0);
    expect(await held(p, BATCH)).toBeUndefined();
  });

  it("what an earlier import had cleared does not keep a later one's own from being taken back", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    await byHand(p, "K1");
    await clearing(p, "K1", BATCH);
    await skippedOnly(p, "K1", BATCH2);
    expect(await counted(p, "K1")).toBe(1);
    await undoBatch(kit.repo, p.id, BATCH2);
    // The first import's source has it still.
    expect(await held(p, BATCH2)).toEqual([["K1"]]);
    await kit.repo.deleteSource(p.id, kit.repo.listSourceIds(p.id)[0]!); // the person's
    await skippedOnly(p, "K9", BATCH3);
    await undoBatch(kit.repo, p.id, BATCH3);
    expect(await held(p, BATCH2)).toBeUndefined();
    expect(await counted(p, "K1")).toBe(1);
  });

  it("of two that wait for two imports, each is taken back when its own source goes", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    await skippedOnly(p, "K1");
    const other = await waiting(p, [["b.pdf", "%PDF-1.4 b"]], {}, { zoteroKey: "K2" });
    await kit.repo.mutate(p.id, STORE, (tx) => appendJournal(tx, p.folder, "imports/batch-0001", [{ key: "b.pdf", outcome: "needs-review", sourceId: other.source.id }]));
    await decideReview(kit.repo, p.id, (await projectReviewEntries(kit.repo, p.id)).find((e) => e.sourceId === other.source.id)!.id, { action: "skip" });
    for (const [key, id] of [["K1", BATCH2], ["K2", BATCH3]] as const) {
      const r = await waiting(p, [["c.pdf", `%PDF-1.4 ${key}`]], {}, { zoteroKey: key, batch: id });
      await batchOf(p, r.source.id, id);
    }
    await undoBatch(kit.repo, p.id, BATCH);
    expect(await held(p, BATCH)).toEqual([["K1"], ["K2"]]);
    await undoBatch(kit.repo, p.id, BATCH2);
    expect(await held(p, BATCH)).toEqual([["K2"]]);
    expect([await counted(p, "K1"), await counted(p, "K2")]).toEqual([0, 1]);
    await undoBatch(kit.repo, p.id, BATCH3);
    expect(await held(p, BATCH)).toBeUndefined();
    expect([await counted(p, "K1"), await counted(p, "K2")]).toEqual([0, 0]);
  });

  it("another import's record that could not be written again does not stop this one's undo", async () => {
    const { p } = await skipped();
    await undoBatch(kit.repo, p.id, BATCH);
    const f = join(kit.lib.root, p.folder, "imports/batch-0001/batch.json");
    const { counts: _c, ...rest } = JSON.parse(await readFile(f, "utf8")) as Record<string, unknown>;
    await writeFile(f, JSON.stringify(rest));
    await undoBatch(kit.repo, p.id, BATCH2);
    expect((await findBatch(kit.repo, p.id, BATCH2))!.state).toBe("undone");
    expect(JSON.parse(await readFile(f, "utf8"))).toEqual(rest);
    expect(await counted(p, "K1")).toBe(1);
  });

  it("one from a list begun anew since is not taken back from the person's own", async () => {
    const { p, carrier } = await skipped();
    await undoBatch(kit.repo, p.id, BATCH);
    await writeFile(join(kit.lib.root, p.folder, "imports/deleted-items.json"), "{ torn");
    await importChange(kit.repo, p.id, STORE, (ops) => ops.resetDeletions(), { op: "import.reset-deleted-records" });
    await kit.repo.deleteSource(p.id, carrier.source.id);
    expect(await counted(p, "K1")).toBe(1);
    await undoBatch(kit.repo, p.id, BATCH2);
    expect(await counted(p, "K1")).toBe(1);
  });

  for (const encrypted of [false, true])
    it.each([[[BATCH, BATCH2]], [[BATCH2, BATCH]]])(`${encrypted ? "encrypted" : "open"}: a chain undone in the order %j: each is taken back, after the second undo`, async (order) => {
      const { p } = await chain(encrypted);
      await undoBatch(kit.repo, p.id, order[0]!);
      expect(await counted(p, "K1KEPT11")).toBeGreaterThan(0);
      await undoBatch(kit.repo, p.id, order[1]!);
      expect([await counted(p, "K1KEPT11"), await counted(p, "K2KEPT22")]).toEqual([0, 0]);
      expect([await held(p, BATCH), await held(p, BATCH2)]).toEqual([undefined, undefined]);
    });

  it.each([[[BATCH, BATCH2]], [[BATCH2, BATCH]]])("two imports that have the same item, undone in the order %j: taken back once, the person's own deletion stays", async (order) => {
    const { p } = await skipped();
    await byHand(p, "K1");
    expect(await counted(p, "K1")).toBe(2);
    await undoBatch(kit.repo, p.id, order[0]!);
    expect(await counted(p, "K1")).toBe(2);
    await undoBatch(kit.repo, p.id, order[1]!);
    expect(await counted(p, "K1")).toBe(1);
    // A third undo finds nothing more to take back.
    const r = await waiting(p, [["c.pdf", "%PDF-1.4 c"]], {}, { batch: BATCH3 });
    await batchOf(p, r.source.id, BATCH3);
    await undoBatch(kit.repo, p.id, BATCH3);
    expect(await counted(p, "K1")).toBe(1);
  });

  it("a deletion stays recorded while any source has the item, also over a third undo", async () => {
    const { p, own } = await chain();
    await undoBatch(kit.repo, p.id, BATCH);
    const other = await waiting(p, [["c.pdf", "%PDF-1.4 c"]], {}, { batch: BATCH3 });
    await batchOf(p, other.source.id, BATCH3);
    await undoBatch(kit.repo, p.id, BATCH3);
    expect(await held(p, BATCH)).toEqual([["K1KEPT11"]]);
    expect(await counted(p, "K1KEPT11")).toBe(2);
    expect((await kit.repo.getSource(p.id, own.source.id)).mergedExternalKeys?.zotero).toEqual(expect.arrayContaining(["K1KEPT11"]));
  });

  it("while a source cannot be read nothing is taken back, and it is once every source can be", async () => {
    const { p, carrier } = await skipped();
    const third = await waiting(p, [["c.pdf", "%PDF-1.4 c"]], {}, { batch: BATCH3 });
    await batchOf(p, third.source.id, BATCH3);
    const f = join(kit.lib.root, carrier.source.folder, "source.json");
    const whole = await readFile(f);
    await writeFile(f, "{ torn");
    await undoBatch(kit.repo, p.id, BATCH);
    expect(await counted(p, "K1")).toBe(1);
    expect(await held(p, BATCH)).toEqual([["K1"]]);
    await undoBatch(kit.repo, p.id, BATCH3);
    expect(await counted(p, "K1")).toBe(1);
    expect(await held(p, BATCH)).toEqual([["K1"]]);
    await writeFile(f, whole);
    await undoBatch(kit.repo, p.id, BATCH2);
    expect(await counted(p, "K1")).toBe(0);
  });

  it("nor while a folder among the sources is not known as one", async () => {
    const { p } = await skipped();
    const away = join(kit.lib.root, p.folder, "Sources", "Not here yet [0a1b2c3d]");
    await mkdir(away);
    await undoBatch(kit.repo, p.id, BATCH2);
    await undoBatch(kit.repo, p.id, BATCH);
    expect(await counted(p, "K1")).toBe(1);
    expect(await held(p, BATCH)).toEqual([["K1"]]);
  });

  it("an undo stopped at its end and repeated takes back once what an earlier undo had left", async () => {
    const { p } = await skipped();
    await byHand(p, "K1");
    await undoBatch(kit.repo, p.id, BATCH);
    // Stopped at the change after the deletion records: the one that says the import is undone.
    const now = kit.clock.now;
    const ended = () => !readdirSync(join(kit.lib.root, ".tmp")).some((f) => f.startsWith("txn-"));
    const batch1 = () => readFileSync(join(kit.lib.root, p.folder, "imports/batch-0001/batch.json"), "utf8");
    Object.defineProperty(kit.clock, "now", { configurable: true, get: () => (ended() && !batch1().includes("heldDeletions") && (seams.crashAt = "before-changes"), now) });
    await expect(undoBatch(kit.repo, p.id, BATCH2)).rejects.toBeInstanceOf(SimulatedCrash);
    Object.defineProperty(kit.clock, "now", { configurable: true, writable: true, value: now });
    seams.crashAt = undefined;
    await kit.reopen();
    expect(await counted(p, "K1")).toBe(1);
    await undoBatch(kit.repo, p.id, BATCH2);
    expect(await counted(p, "K1")).toBe(1);
  });

  it("an undo stopped after it left one recorded, and repeated when nothing has the item any more, takes it back", async () => {
    const { p, carrier } = await skipped();
    const now = kit.clock.now;
    const ended = () => !readdirSync(join(kit.lib.root, ".tmp")).some((f) => f.startsWith("txn-"));
    const batch1 = () => readFileSync(join(kit.lib.root, p.folder, "imports/batch-0001/batch.json"), "utf8");
    Object.defineProperty(kit.clock, "now", { configurable: true, get: () => (ended() && batch1().includes("releasedDeletions") && (seams.crashAt = "before-changes"), now) });
    await expect(undoBatch(kit.repo, p.id, BATCH)).rejects.toBeInstanceOf(SimulatedCrash);
    Object.defineProperty(kit.clock, "now", { configurable: true, writable: true, value: now });
    seams.crashAt = undefined;
    await kit.reopen();
    expect(await held(p, BATCH)).toEqual([["K1"]]);
    await kit.repo.deleteSource(p.id, carrier.source.id); // recorded once more: the person's
    await undoBatch(kit.repo, p.id, BATCH);
    expect(await counted(p, "K1")).toBe(1);
    expect(await held(p, BATCH)).toBeUndefined();
  });

  it("one that a later import cleared is not taken back a second time from the person's own", async () => {
    const { p, carrier } = await skipped();
    await undoBatch(kit.repo, p.id, BATCH);
    // As an import of what was deleted here leaves it: the record cleared, and noted with the import.
    await clearing(p, "K1", BATCH3);
    await kit.repo.deleteSource(p.id, carrier.source.id); // the person's own
    await undoBatch(kit.repo, p.id, BATCH2);
    expect(await counted(p, "K1")).toBe(1);
    // That import undone as well: the cleared one is back, and is then the one to take back.
    await undoBatch(kit.repo, p.id, BATCH3);
    expect(await counted(p, "K1")).toBe(1);
    expect(await held(p, BATCH)).toBeUndefined();
  });

  it("a record without the list, or with something else in its place, is read as before", async () => {
    for (const more of [{}, { heldDeletions: "K1" }, { heldDeletions: [["K1", 7], "K1", null] }, { heldDeletions: [["K1"]] }]) {
      const p = await makeProject(kit, OPEN_GOV);
      await byHand(p, "K1");
      const r = await waiting(p, [["a.pdf", "%PDF-1.4 a"]]);
      // The last one stands without the mark of its list; the others have it.
      const { secret } = JSON.parse(await readFile(join(kit.lib.root, p.folder, "imports/deleted-items.json"), "utf8")) as { secret: string };
      const marked = JSON.stringify(more) === JSON.stringify({ heldDeletions: [["K1"]] }) ? {} : { heldFrom: listMark(secret) };
      await batchOf(p, r.source.id, BATCH, { state: "undone", releasedDeletions: 1, ...more, ...marked });
      const s = await waiting(p, [["b.pdf", "%PDF-1.4 b"]], {}, { batch: BATCH2 });
      await batchOf(p, s.source.id, BATCH2);
      await undoBatch(kit.repo, p.id, BATCH2);
      expect(await counted(p, "K1")).toBe(1);
    }
  });

  it("in an encrypted project no item's key stands in plain text anywhere, nor in the audit log", async () => {
    const { p } = await chain(true);
    await undoBatch(kit.repo, p.id, BATCH);
    expect(await held(p, BATCH)).toEqual([["K1KEPT11"]]);
    const clean = async () => {
      for (const f of await walk(join(kit.lib.root, p.folder))) {
        const at = join(kit.lib.root, p.folder, f);
        if ((await stat(at)).isFile()) expect((await readFile(at)).includes("KEPT"), f).toBe(false);
      }
    };
    await clean();
    await undoBatch(kit.repo, p.id, BATCH2);
    await clean();
  });
});

describe("undos of merges in one project run one after the other (FR-1169)", () => {
  /** Nothing stays held when a test fails: the batches' ids are the same in every test. */
  let letGo = () => {};
  afterEach(() => letGo());

  /** Holds the first undo asked, before it has changed anything, until it is let go (with a failure, when given). */
  function holdFirst(): { reached: Promise<void>; release: (failure?: Error) => void } {
    const get = kit.repo.getSource.bind(kit.repo);
    let release!: (failure?: Error) => void;
    let here!: () => void;
    const reached = new Promise<void>((r) => (here = r));
    const gate = new Promise<Error | undefined>((r) => (release = r));
    letGo = release;
    let first = true;
    vi.spyOn(kit.repo, "getSource").mockImplementation(async (...a) => {
      if (first) {
        first = false;
        here();
        const failure = await gate;
        if (failure) throw failure;
      }
      return get(...a);
    });
    return { reached, release };
  }

  it.each([[[BATCH, BATCH2]], [[BATCH2, BATCH]]])("two undos asked at once, in the order %j, leave nothing for each other", async (order) => {
    const p = await makeProject(kit, OPEN_GOV);
    const own = await twoOnOne(p);
    await Promise.all(order.map((b) => undoBatch(kit.repo, p.id, b)));
    expect(settled(await kit.repo.getSource(p.id, own.source.id))).toEqual(settled(own));
  });

  it("an undo begins only when the one before it has ended, also when that one failed; another project's does not wait", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const other = await makeProject(kit, OPEN_GOV);
    const own = await twoOnOne(p);
    const elsewhere = await plain(other, [["o.pdf", "%PDF-1.4 o"]]);
    const r = await waiting(other, [["talk.mp4", "film"]], {}, { batch: BATCH3 });
    await batchOf(other, r.source.id, BATCH3);
    await mergeInto(other, r.source.id, elsewhere.source.id);
    const held = holdFirst();
    const first = undoBatch(kit.repo, p.id, BATCH);
    await held.reached;
    const second = undoBatch(kit.repo, p.id, BATCH2);
    await undoBatch(kit.repo, other.id, BATCH3);
    expect(settled(await kit.repo.getSource(other.id, elsewhere.source.id))).toEqual(settled(elsewhere));
    // The second has not looked at a source yet.
    expect(vi.mocked(kit.repo.getSource).mock.calls.filter(([id]) => id === p.id)).toHaveLength(1);
    held.release(new Error("synthetic read failure"));
    await expect(first).rejects.toThrow("synthetic read failure");
    await second;
    await undoBatch(kit.repo, p.id, BATCH);
    expect(settled(await kit.repo.getSource(p.id, own.source.id))).toEqual(settled(own));
  });

  it.each(["lock", "close"] as const)("a %s ends the wait of an undo at once, nothing of it done; both can be asked again", async (what) => {
    const p = await makeProject(kit, OPEN_GOV, true);
    const own = await twoOnOne(p);
    const held = holdFirst();
    const first = undoBatch(kit.repo, p.id, BATCH).catch(() => undefined);
    await held.reached;
    const second = undoBatch(kit.repo, p.id, BATCH2);
    const refused = expect(second).rejects.toMatchObject({ name: what === "lock" ? "ProjectLockedError" : "LibraryClosedError" });
    const third = undoBatch(kit.repo, p.id, BATCH3).catch((e: Error) => e.name);
    if (what === "lock") await kit.repo.lockProject(p.id);
    else await kit.lib.close();
    await refused; // while the first is still held
    expect(await third).toBe(what === "lock" ? "ProjectLockedError" : "LibraryClosedError");
    held.release();
    await first;
    if (what === "close") {
      const again = await openLibrary(kit.lib.root, { clock: () => kit.clock.now, deviceId: "dev-A", hostname: "host-A", pid: process.pid, isPidAlive: () => true, appConfigDir: join(kit.tmp, "config"), settleMs: 0, setInterval: () => ({}), clearInterval: () => {} });
      onTestFinished(() => again.close());
      kit.repo = await openTestRepo(again, kit.ring, { clock: () => kit.clock.now, tz: "UTC", actor: "tester", scryptN: FAST });
    }
    if (!kit.repo.isUnlocked(p.id)) await kit.repo.unlockProject(p.id, PASS);
    for (const b of [BATCH, BATCH2]) await undoBatch(kit.repo, p.id, b);
    expect(settled(await kit.repo.getSource(p.id, own.source.id))).toEqual(settled(own));
  });

  it("an undo asked while the first still runs waits for it, also behind one that gave up its wait", async () => {
    const p = await makeProject(kit, OPEN_GOV, true);
    const other = await makeProject(kit, OPEN_GOV);
    const own = await twoOnOne(p);
    const elsewhere = await plain(other, [["o.pdf", "%PDF-1.4 o"]]);
    const r = await waiting(other, [["talk.mp4", "film"]], {}, { batch: BATCH3 });
    await batchOf(other, r.source.id, BATCH3);
    await mergeInto(other, r.source.id, elsewhere.source.id);
    const held = holdFirst();
    const first = undoBatch(kit.repo, p.id, BATCH).catch(() => undefined);
    await held.reached;
    const second = expect(undoBatch(kit.repo, p.id, BATCH2)).rejects.toMatchObject({ name: "ProjectLockedError" });
    await kit.repo.lockProject(p.id);
    await second;
    await kit.repo.unlockProject(p.id, PASS);
    const reads = () => vi.mocked(kit.repo.getSource).mock.calls.filter(([id]) => id === p.id).length;
    const before = reads();
    const third = undoBatch(kit.repo, p.id, BATCH2);
    await undoBatch(kit.repo, other.id, BATCH3);
    expect(reads()).toBe(before);
    held.release(new Error("synthetic read failure"));
    await first;
    await third;
    await undoBatch(kit.repo, p.id, BATCH);
    expect(settled(await kit.repo.getSource(p.id, own.source.id))).toEqual(settled(own));
  });
});

describe("undoing a merge into a source that was itself merged into another (FR-1169)", () => {
  /** An import merged into a source of `via` that waits for review; that one merged into a third. */
  async function chain(via = BATCH2): Promise<{ p: Project; own: SourceFile; merged: SourceFile }> {
    const p = await makeProject(kit, OPEN_GOV);
    const own = await plain(p, [["o.pdf", "%PDF-1.4 o"]]);
    const first = await waiting(p, [["talk.mp4", "film"]]);
    const middle = await waiting(p, [["scan.pdf", "%PDF-1.4 scan"]], {}, { batch: via });
    await batchOf(p, first.source.id);
    if (via === BATCH) {
      await kit.repo.mutate(p.id, { action: "store", store: { identifiable: false, hasLocation: false } }, (tx) => appendJournal(tx, p.folder, "imports/batch-0001", [{ key: "b.pdf", outcome: "needs-review", sourceId: middle.source.id }]));
    } else await batchOf(p, middle.source.id, via);
    await mergeInto(p, first.source.id, middle.source.id);
    const merged = await mergeInto(p, middle.source.id, own.source.id);
    expect(merged.assets).toHaveLength(3);
    return { p, own, merged };
  }

  it("it leaves everything where it is now and says that it was kept; the other import's undo takes it away", async () => {
    const { p, own, merged } = await chain();
    const u = await undoBatch(kit.repo, p.id, BATCH);
    expect(u).toMatchObject({ revertedMerges: 0, kept: [{ kind: "field", id: "", sourceId: own.source.id, reason: "changed after the import; kept" }] });
    expect(u.kept).toHaveLength(1);
    expect(await kit.repo.getSource(p.id, own.source.id)).toEqual(merged);
    expect((await undoBatch(kit.repo, p.id, BATCH2)).kept).toEqual([]);
    expect(settled(await kit.repo.getSource(p.id, own.source.id))).toEqual(settled(own));
  });

  it("nothing is said to be kept when nothing is: the other import undone before, the last source deleted, or both merges of one import", async () => {
    const a = await chain();
    await undoBatch(kit.repo, a.p.id, BATCH2);
    expect((await undoBatch(kit.repo, a.p.id, BATCH)).kept).toEqual([]);
    const b = await chain();
    await kit.repo.deleteSource(b.p.id, b.own.source.id);
    expect((await undoBatch(kit.repo, b.p.id, BATCH)).kept).toEqual([]);
    const c = await chain(BATCH);
    expect(await undoBatch(kit.repo, c.p.id, BATCH)).toMatchObject({ revertedMerges: 1, kept: [] });
    expect(settled(await kit.repo.getSource(c.p.id, c.own.source.id))).toEqual(settled(c.own));
  });

  it("nothing is said of a merge of which the next one carried nothing on", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const own = await plain(p, [["talk.mp4", "film"]]);
    const first = await waiting(p, [["talk.mp4", "film"]]);
    const middle = await waiting(p, [["talk.mp4", "film"]], {}, { batch: BATCH2 });
    await batchOf(p, first.source.id);
    await batchOf(p, middle.source.id, BATCH2);
    await mergeInto(p, first.source.id, middle.source.id);
    await mergeInto(p, middle.source.id, own.source.id);
    expect((await undoBatch(kit.repo, p.id, BATCH)).kept).toEqual([]);
  });

  /** What an undo says of the parts that `at` holds now. */
  const keptIn = (at: SourceFile) => [{ kind: "field", id: "", sourceId: at.source.id, reason: "changed after the import; kept" }];
  const PAGE: Array<[string, string]> = [["o.pdf", "%PDF-1.4 o"]];

  /** Three imports, each merged into the next one's source, the last into the project's own; only the first brings something. */
  async function longChain(): Promise<{ p: Project; own: SourceFile }> {
    const p = await makeProject(kit, OPEN_GOV);
    const own = await plain(p, PAGE);
    const first = await waiting(p, [["talk.mp4", "film"]]);
    const second = await waiting(p, PAGE, {}, { batch: BATCH2 });
    const third = await waiting(p, PAGE, {}, { batch: BATCH3 });
    await batchOf(p, first.source.id);
    await batchOf(p, second.source.id, BATCH2);
    await batchOf(p, third.source.id, BATCH3);
    await mergeInto(p, first.source.id, second.source.id);
    await mergeInto(p, second.source.id, third.source.id);
    await mergeInto(p, third.source.id, own.source.id);
    return { p, own };
  }

  it.each([[[BATCH, BATCH2]], [[BATCH2, BATCH]]])("over three merges, in the order %j, each undo names the last source, until the last merge's undo empties it", async (order) => {
    const { p, own } = await longChain();
    for (const b of order) expect((await undoBatch(kit.repo, p.id, b)).kept, b).toEqual(keptIn(own));
    expect((await undoBatch(kit.repo, p.id, BATCH3)).kept).toEqual([]);
    expect(settled(await kit.repo.getSource(p.id, own.source.id))).toEqual(settled(own));
  });

  it("over three merges, once the last or the middle one was truly taken back, nothing is said to be kept", async () => {
    const { p, own } = await longChain();
    await undoBatch(kit.repo, p.id, BATCH3);
    expect(settled(await kit.repo.getSource(p.id, own.source.id))).toEqual(settled(own));
    expect((await undoBatch(kit.repo, p.id, BATCH2)).kept).toEqual([]);
    expect((await undoBatch(kit.repo, p.id, BATCH)).kept).toEqual([]);
  });

  it.each([true, false])("an import that merged two of its own on: its undo moved on too (%s) or took them back, and the first import's says so", async (further) => {
    const p = await makeProject(kit, OPEN_GOV);
    const own = await plain(p, PAGE);
    const first = await waiting(p, [["talk.mp4", "film"]]);
    const [b, c] = [await waiting(p, PAGE, {}, { batch: BATCH2 }), await waiting(p, PAGE, {}, { batch: BATCH2 })];
    const d = await waiting(p, PAGE, {}, { batch: BATCH3 });
    await batchOf(p, first.source.id);
    await batchOf(p, b.source.id, BATCH2);
    await kit.repo.mutate(p.id, { action: "store", store: { identifiable: false, hasLocation: false } }, (tx) => appendJournal(tx, p.folder, "imports/batch-0002", [{ key: "b.pdf", outcome: "needs-review", sourceId: c.source.id }]));
    await batchOf(p, d.source.id, BATCH3);
    await mergeInto(p, first.source.id, b.source.id);
    await mergeInto(p, b.source.id, c.source.id);
    await mergeInto(p, c.source.id, d.source.id);
    if (further) await mergeInto(p, d.source.id, own.source.id);
    const says = further ? keptIn(own) : [];
    expect((await undoBatch(kit.repo, p.id, BATCH2)).kept).toEqual(says);
    expect((await undoBatch(kit.repo, p.id, BATCH)).kept).toEqual(says);
  });

  it.each(["highlight", "deleted highlight", "tag", "collection", "person", "session", "person of a session", "field", "Zotero key"] as const)("it says so also when only a %s was carried on", async (what) => {
    const p = await makeProject(kit, OPEN_GOV);
    const person = (await kit.repo.createParticipant(p.id, {})).id;
    const session = async (participantIds: string[]) => (await kit.repo.createSession(p.id, { date: "2026-03-14", participantIds, legalBasis: "consent" })).id;
    const own = await plain(p, PAGE, what === "person of a session" ? { sessionId: await session([]) } : {});
    const extra: Partial<SourceDraft> =
      what === "tag" ? { tagIds: [(await kit.repo.createTag(p.id, "field")).id] }
      : what === "collection" ? { collectionIds: [(await kit.repo.createCollection(p.id, "Markets")).id] }
      : what === "person" ? { participantIds: [person] }
      : what === "session" || what === "person of a session" ? { sessionId: await session(what === "session" ? [] : [person]) }
      : what === "field" ? { publisher: "Market Press" }
      : {};
    const first = await waiting(p, PAGE, extra, {
      ...(what === "Zotero key" ? { zoteroKey: "K1" } : {}),
      ...(what.endsWith("highlight") ? { annotations: (id: string, assets: Asset[]) => [imported("zotero:ONLY0001", id, assets[0]!.id, "marked")] } : {}),
    });
    if (what === "deleted highlight") await kit.repo.deleteAnnotation(p.id, first.source.id, first.annotations[0]!.id);
    const middle = await waiting(p, PAGE, {}, { batch: BATCH2 });
    await batchOf(p, first.source.id);
    await batchOf(p, middle.source.id, BATCH2);
    await mergeInto(p, first.source.id, middle.source.id);
    const merged = await mergeInto(p, middle.source.id, own.source.id);
    expect(settled(merged)).not.toEqual(settled(own));
    expect((await undoBatch(kit.repo, p.id, BATCH)).kept).toEqual(keptIn(own));
    expect(settled(await kit.repo.getSource(p.id, own.source.id))).toEqual(settled(merged));
    await undoBatch(kit.repo, p.id, BATCH2);
    expect(settled(await kit.repo.getSource(p.id, own.source.id))).toEqual(settled(own));
  });

  it.each(["before", "after"] as const)("a film two imports brought: the second's undo says that it is kept too, the first undone %s it moved on", async (when) => {
    const p = await makeProject(kit, OPEN_GOV);
    const own = await plain(p, PAGE);
    const middle = await waiting(p, PAGE, {}, { batch: BATCH2 });
    await batchOf(p, middle.source.id, BATCH2);
    for (const batch of [BATCH, BATCH3]) {
      const r = await waiting(p, [["talk.mp4", "film"]], {}, { batch });
      await batchOf(p, r.source.id, batch);
      await mergeInto(p, r.source.id, middle.source.id);
    }
    if (when === "before") expect((await undoBatch(kit.repo, p.id, BATCH)).kept).toEqual([]);
    const merged = await mergeInto(p, middle.source.id, own.source.id);
    expect(merged.assets).toHaveLength(2);
    if (when === "after") expect((await undoBatch(kit.repo, p.id, BATCH)).kept).toEqual(keptIn(own));
    expect((await undoBatch(kit.repo, p.id, BATCH3)).kept).toEqual(keptIn(own));
    await undoBatch(kit.repo, p.id, BATCH2);
    expect(settled(await kit.repo.getSource(p.id, own.source.id))).toEqual(settled(own));
  });

  it.each([true, false])("over three merges, the last of which carried on only what the middle import brought itself: nothing is said, unless the last source got the tag too (%s)", async (lacks) => {
    const p = await makeProject(kit, OPEN_GOV);
    const tagIds = [(await kit.repo.createTag(p.id, "field")).id];
    const own = await plain(p, PAGE, lacks ? {} : { tagIds });
    const first = await waiting(p, PAGE, { tagIds });
    const second = await waiting(p, PAGE, {}, { batch: BATCH3 });
    const third = await waiting(p, [["talk.mp4", "film"]], {}, { batch: BATCH2 });
    await batchOf(p, first.source.id);
    await batchOf(p, third.source.id, BATCH2);
    await batchOf(p, second.source.id, BATCH3);
    await mergeInto(p, first.source.id, second.source.id);
    await mergeInto(p, second.source.id, third.source.id);
    await mergeInto(p, third.source.id, own.source.id);
    expect((await undoBatch(kit.repo, p.id, BATCH)).kept).toEqual(lacks ? keptIn(own) : []);
  });

  it("a film left by an import undone before is still seen as the other's after two more merges", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const own = await plain(p, PAGE);
    const [b, c] = [await waiting(p, PAGE, {}, { batch: BATCH2 }), await waiting(p, PAGE, {}, { batch: BATCH2 })];
    await batchOf(p, b.source.id, BATCH2);
    await kit.repo.mutate(p.id, { action: "store", store: { identifiable: false, hasLocation: false } }, (tx) => appendJournal(tx, p.folder, "imports/batch-0002", [{ key: "b.pdf", outcome: "needs-review", sourceId: c.source.id }]));
    for (const batch of [BATCH, BATCH3]) {
      const r = await waiting(p, [["talk.mp4", "film"]], {}, { batch });
      await batchOf(p, r.source.id, batch);
      await mergeInto(p, r.source.id, b.source.id);
    }
    expect((await undoBatch(kit.repo, p.id, BATCH)).kept).toEqual([]);
    await mergeInto(p, b.source.id, c.source.id);
    expect((await mergeInto(p, c.source.id, own.source.id)).assets).toHaveLength(2);
    expect((await undoBatch(kit.repo, p.id, BATCH3)).kept).toEqual(keptIn(own));
  });

  /** Another item of the import in `dir` waits for review as `sourceId`. */
  const alsoWaits = (p: Project, dir: string, sourceId: string) =>
    kit.repo.mutate(p.id, { action: "store", store: { identifiable: false, hasLocation: false } }, (tx) => appendJournal(tx, p.folder, dir, [{ key: "b.pdf", outcome: "needs-review", sourceId }]));

  it.each([true, false])("a film found at a later merge's target, brought there by an import undone since (%s): only then was it left for this one", async (undone) => {
    const p = await makeProject(kit, OPEN_GOV);
    const own = await plain(p, PAGE);
    const [a, e] = [await waiting(p, [["talk.mp4", "film"]]), await waiting(p, [["talk.mp4", "film"]], {}, { batch: BATCH3 })];
    const [c, b] = [await waiting(p, PAGE, {}, { batch: BATCH2 }), await waiting(p, PAGE, {}, { batch: BATCH2 })];
    await batchOf(p, a.source.id);
    await batchOf(p, e.source.id, BATCH3);
    await batchOf(p, c.source.id, BATCH2);
    await alsoWaits(p, "imports/batch-0002", b.source.id);
    await mergeInto(p, a.source.id, c.source.id);
    await mergeInto(p, e.source.id, b.source.id);
    await mergeInto(p, c.source.id, b.source.id);
    if (undone) expect((await undoBatch(kit.repo, p.id, BATCH3)).kept).toEqual([]);
    expect((await mergeInto(p, b.source.id, own.source.id)).assets).toHaveLength(2);
    expect((await undoBatch(kit.repo, p.id, BATCH)).kept).toEqual(undone ? keptIn(own) : []);
  });

  /**
   * FR-1203: `own` got a part (a collection or a tag) from the import BATCH3; a source of BATCH, with the same part, went
   * into one of BATCH2, and that one into `own`, where it found the part. No source brings a file of its own.
   */
  async function foundAtTheLast(what: "collection" | "tag"): Promise<{ p: Project; own: SourceFile; key: "collectionIds" | "tagIds"; id: string }> {
    const p = await makeProject(kit, OPEN_GOV);
    const [key, id] = what === "tag" ? (["tagIds", (await kit.repo.createTag(p.id, "field")).id] as const) : (["collectionIds", (await kit.repo.createCollection(p.id, "Markets")).id] as const);
    const own = await plain(p, PAGE);
    const e = await waiting(p, PAGE, { [key]: [id] }, { batch: BATCH3 });
    const a = await waiting(p, PAGE, { [key]: [id] });
    const c = await waiting(p, PAGE, {}, { batch: BATCH2 });
    await batchOf(p, e.source.id, BATCH3);
    await batchOf(p, a.source.id);
    await batchOf(p, c.source.id, BATCH2);
    expect((await mergeInto(p, e.source.id, own.source.id)).source[key]).toEqual([id]);
    expect((await mergeInto(p, a.source.id, c.source.id)).source[key]).toEqual([id]);
    await mergeInto(p, c.source.id, own.source.id);
    // The last merge added nothing of it: it found the part there, and its record says so.
    const last = (await journalOf(p, BATCH2)).find((x) => x.decision === "merge")!.merge!;
    expect(last.found?.[key]).toEqual([id]);
    expect((what === "tag" ? last.addedTagIds : last.addedCollectionIds) ?? []).toEqual([]);
    expect(last.addedAssetIds).toEqual([]);
    return { p, own, key, id };
  }
  const partsNow = async (p: Project, own: SourceFile, key: "collectionIds" | "tagIds") => (await kit.repo.getSource(p.id, own.source.id)).source[key];

  it.each(["collection", "tag"] as const)("a %s left to a later merge by an import undone earlier is taken back by that merge's undo, and only then", async (what) => {
    const { p, own, key, id } = await foundAtTheLast(what);
    expect((await undoBatch(kit.repo, p.id, BATCH3)).kept).toEqual([]);
    expect(await partsNow(p, own, key)).toEqual([id]);
    expect((await undoBatch(kit.repo, p.id, BATCH)).kept).toEqual(keptIn(own));
    expect(await partsNow(p, own, key)).toEqual([id]);
    expect((await undoBatch(kit.repo, p.id, BATCH2)).kept).toEqual([]);
    expect(settled(await kit.repo.getSource(p.id, own.source.id))).toEqual(settled(own));
  });

  it.each(["collection", "tag"] as const)("...but not when the researcher took the source out of that %s in between", async (what) => {
    const { p, own, key, id } = await foundAtTheLast(what);
    expect((await undoBatch(kit.repo, p.id, BATCH3)).kept).toEqual([]);
    expect(await partsNow(p, own, key)).toEqual([id]);
    await kit.repo.updateSource(p.id, own.source.id, { [key]: [] });
    expect(await partsNow(p, own, key)).toEqual([]);
    expect((await undoBatch(kit.repo, p.id, BATCH)).kept).toEqual([]);
    // Not put back by the undo in between either.
    expect(await partsNow(p, own, key)).toEqual([]);
    expect((await undoBatch(kit.repo, p.id, BATCH2)).kept).toEqual([]);
    expect(settled(await kit.repo.getSource(p.id, own.source.id))).toEqual(settled(own));
  });

  it("a field kept in a source and a film that came to it on another way are both said", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const own = await plain(p, PAGE);
    const [a, b] = [await waiting(p, PAGE, { publisher: "Press" }), await waiting(p, [["talk.mp4", "film"]])];
    const c = await waiting(p, PAGE, {}, { batch: BATCH2 });
    await batchOf(p, a.source.id);
    await alsoWaits(p, "imports/batch-0001", b.source.id);
    await batchOf(p, c.source.id, BATCH2);
    await mergeInto(p, b.source.id, c.source.id);
    await mergeInto(p, a.source.id, own.source.id);
    await mergeInto(p, c.source.id, own.source.id);
    await kit.repo.updateSource(p.id, own.source.id, { publisher: "Mine" });
    expect((await undoBatch(kit.repo, p.id, BATCH)).kept.map((k) => k.id).sort()).toEqual(["", "/publisher"]);
  });

  it.each(["tag", "collection", "person", "session", "field", "author", "highlight", "film"] as const)("nothing is said of a %s that the last source no longer has", async (what) => {
    const p = await makeProject(kit, OPEN_GOV);
    const own = await plain(p, PAGE);
    const extra: Partial<SourceDraft> =
      what === "tag" ? { tagIds: [(await kit.repo.createTag(p.id, "field")).id] }
      : what === "collection" ? { collectionIds: [(await kit.repo.createCollection(p.id, "Markets")).id] }
      : what === "person" ? { participantIds: [(await kit.repo.createParticipant(p.id, {})).id] }
      : what === "session" ? { sessionId: (await kit.repo.createSession(p.id, { date: "2026-03-14", participantIds: [], legalBasis: "consent" })).id }
      : what === "field" ? { publisher: "Market Press" }
      : what === "author" ? { creators: [{ role: "author", family: "Ito" }] }
      : {};
    const first = await waiting(p, what === "film" ? [["talk.mp4", "film"]] : PAGE, extra, what === "highlight" ? { annotations: (id: string, assets: Asset[]) => [imported("zotero:ONLY0001", id, assets[0]!.id, "marked")] } : {});
    const middle = await waiting(p, PAGE, {}, { batch: BATCH2 });
    await batchOf(p, first.source.id);
    await batchOf(p, middle.source.id, BATCH2);
    await mergeInto(p, first.source.id, middle.source.id);
    const merged = await mergeInto(p, middle.source.id, own.source.id);
    if (what === "highlight") await kit.repo.deleteAnnotation(p.id, own.source.id, merged.annotations[0]!.id);
    else {
      await importChange(kit.repo, p.id, { action: "store", store: { identifiable: false, hasLocation: false } }, async (ops) => {
        const now = await ops.readSource(own.source.id);
        const { publisher: _p, sessionId: _s, ...source } = now.source;
        await ops.writeSource(now, { ...now, source: { ...source, tagIds: [], collectionIds: [], participantIds: [], creators: [] }, assets: now.assets.filter((x) => own.assets.some((o) => o.id === x.id)) });
      }, { op: "source.update", entity: { type: "source", id: own.source.id } });
    }
    expect((await undoBatch(kit.repo, p.id, BATCH)).kept).toEqual([]);
  });

  it.each(["a field changed since", "a highlight whose list cannot be read"] as const)("what may still be of the import is named: %s", async (what) => {
    const p = await makeProject(kit, OPEN_GOV);
    const own = await plain(p, PAGE);
    const field = what === "a field changed since";
    const first = await waiting(p, PAGE, field ? { publisher: "Market Press" } : {}, field ? {} : { annotations: (id: string, assets: Asset[]) => [imported("zotero:ONLY0001", id, assets[0]!.id, "marked")] });
    const middle = await waiting(p, PAGE, {}, { batch: BATCH2 });
    await batchOf(p, first.source.id);
    await batchOf(p, middle.source.id, BATCH2);
    await mergeInto(p, first.source.id, middle.source.id);
    await mergeInto(p, middle.source.id, own.source.id);
    if (field) await kit.repo.updateSource(p.id, own.source.id, { publisher: "Mine" });
    else await writeFile(join(kit.lib.root, own.source.folder, "annotations.json"), "{ torn");
    expect((await undoBatch(kit.repo, p.id, BATCH)).kept).toEqual(keptIn(own));
  });

  it("two items of one import that ended in the same source are said once", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const own = await plain(p, PAGE);
    const [a, b] = [await waiting(p, [["talk.mp4", "film"]]), await waiting(p, [["scan.pdf", "%PDF-1.4 scan"]])];
    const middle = await waiting(p, PAGE, {}, { batch: BATCH2 });
    await batchOf(p, a.source.id);
    await kit.repo.mutate(p.id, { action: "store", store: { identifiable: false, hasLocation: false } }, (tx) => appendJournal(tx, p.folder, "imports/batch-0001", [{ key: "b.pdf", outcome: "needs-review", sourceId: b.source.id }]));
    await batchOf(p, middle.source.id, BATCH2);
    await mergeInto(p, a.source.id, middle.source.id);
    await mergeInto(p, b.source.id, middle.source.id);
    expect((await mergeInto(p, middle.source.id, own.source.id)).assets).toHaveLength(3);
    expect((await undoBatch(kit.repo, p.id, BATCH)).kept).toEqual(keptIn(own));
  });

  it("another import's damaged record does not stop the undo: what moved on is still named", async () => {
    const { p, own } = await chain();
    await writeFile(join(kit.lib.root, p.folder, "imports", "batch-0002", "batch.json"), "{ torn");
    expect((await undoBatch(kit.repo, p.id, BATCH)).kept).toEqual(keptIn(own));
    await expect(undoBatch(kit.repo, p.id, BATCH)).rejects.toThrow("already been undone");
  });

  it("nothing is said of a last source that this undo itself deletes", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const last = await waiting(p, PAGE);
    const first = await waiting(p, [["talk.mp4", "film"]]);
    const middle = await waiting(p, PAGE, {}, { batch: BATCH2 });
    await batchOf(p, first.source.id);
    await batchOf(p, middle.source.id, BATCH2);
    await mergeInto(p, first.source.id, middle.source.id);
    await mergeInto(p, middle.source.id, last.source.id);
    expect(await undoBatch(kit.repo, p.id, BATCH)).toMatchObject({ removedSources: 1, kept: [] });
    expect(kit.repo.listSourceIds(p.id)).toEqual([]);
  });

  it("a last source whose record is damaged does not stop the undo: it is named, and the rest is taken back", async () => {
    const { p, own } = await chain();
    const rest = await waiting(p, [["r.pdf", "%PDF-1.4 r"]]);
    await writeFile(join(kit.lib.root, own.source.folder, "source.json"), "{ torn");
    expect(await undoBatch(kit.repo, p.id, BATCH)).toMatchObject({ removedSources: 1, kept: keptIn(own) });
    expect(kit.repo.listSourceIds(p.id)).not.toContain(rest.source.id);
    await expect(undoBatch(kit.repo, p.id, BATCH)).rejects.toThrow("already been undone");
  });

  it("a lock while the last source is read is still refused as one", async () => {
    const { p, own } = await chain();
    const get = kit.repo.getSource.bind(kit.repo);
    const removal = vi.spyOn(kit.repo, "listSourceIds");
    const spy = vi.spyOn(kit.repo, "getSource").mockImplementation(async (...a) => {
      if (a[1] === own.source.id) throw new ProjectLockedError(p.id);
      return get(...a);
    });
    await expect(undoBatch(kit.repo, p.id, BATCH)).rejects.toMatchObject({ name: "ProjectLockedError" });
    expect(removal).not.toHaveBeenCalled(); // nothing after it was begun
    spy.mockRestore();
    expect((await undoBatch(kit.repo, p.id, BATCH)).kept).toEqual(keptIn(own));
  });
});

describe("an undo that stopped after the deletion records and is run again (FR-1169)", () => {
  /** How many deletions the project's record counts (open project, at most one key). */
  const counted = (p: Project): number => {
    const f = join(kit.lib.root, p.folder, "imports", "deleted-items.json");
    if (!existsSync(f)) return 0;
    const t = JSON.parse(readFileSync(f, "utf8")) as { zotero: string[]; counts?: Record<string, number> };
    return t.zotero.reduce((n, h) => n + (t.counts?.[h] ?? 1), 0);
  };
  /** Cuts the undo at the first change that begins once the record counts `n`, then opens the library again. */
  async function cutOnce(p: Project, n: number): Promise<void> {
    const now = kit.clock.now;
    // The clock is also read within a change, for the lock (FR-1151): a change that has not ended does not count.
    const ended = () => !readdirSync(join(kit.lib.root, ".tmp")).some((f) => f.startsWith("txn-"));
    Object.defineProperty(kit.clock, "now", { configurable: true, get: () => (ended() && counted(p) === n && (seams.crashAt = "before-changes"), now) });
    await expect(undoBatch(kit.repo, p.id, BATCH)).rejects.toBeInstanceOf(SimulatedCrash);
    Object.defineProperty(kit.clock, "now", { configurable: true, writable: true, value: now });
    seams.crashAt = undefined;
    await kit.reopen();
    expect(counted(p)).toBe(n);
  }

  it("takes back the deletion its review decision recorded once: the person's own deletion stays", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const own = await plain(p, [["o.pdf", "%PDF-1.4 o"]]);
    const byHand = await kit.repo.createSource(p.id, draft("Deleted by hand"), [await file("h.pdf", "%PDF-1.4 h")], { provenance: provenance({ externalKeys: { zoteroKey: "K1" } }) });
    await kit.repo.deleteSource(p.id, byHand.source.id);
    const r = await waiting(p, [["talk.mp4", "film"]], {}, { zoteroKey: "K1" });
    await batchOf(p, r.source.id);
    await mergeInto(p, r.source.id, own.source.id);
    expect(counted(p)).toBe(2);
    await cutOnce(p, 1);
    await undoBatch(kit.repo, p.id, BATCH);
    expect(counted(p)).toBe(1);
    expect((await deletedHere(kit.repo, p.id))!("K1")).toBe(true);
  });

  it("takes back also what the same import decided after the undo was cut", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const own = await plain(p, [["o.pdf", "%PDF-1.4 o"]]);
    const r = await waiting(p, [["talk.mp4", "film"]], {}, { zoteroKey: "K1" });
    await batchOf(p, r.source.id);
    await mergeInto(p, r.source.id, own.source.id);
    await cutOnce(p, 0);
    // As the import leaves it when it goes on: one more item, which the person skips.
    const more = await waiting(p, [["m.pdf", "%PDF-1.4 m"]], {}, { zoteroKey: "K2" });
    await kit.repo.mutate(p.id, { action: "store", store: { identifiable: false, hasLocation: false } }, (tx) => appendJournal(tx, p.folder, "imports/batch-0001", [{ key: "b.pdf", outcome: "needs-review", sourceId: more.source.id }]));
    const item = (await projectReviewEntries(kit.repo, p.id)).find((e) => e.kind === "import" && e.sourceId === more.source.id)!.id;
    await decideReview(kit.repo, p.id, item, { action: "skip" });
    expect(counted(p)).toBe(1);
    await undoBatch(kit.repo, p.id, BATCH);
    expect(counted(p)).toBe(0);
  });

  it("cut twice, with a decision between: the third run takes back neither deletion again", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const own = await plain(p, [["o.pdf", "%PDF-1.4 o"]]);
    const r = await waiting(p, [["talk.mp4", "film"]], {}, { zoteroKey: "K1" });
    await batchOf(p, r.source.id);
    await mergeInto(p, r.source.id, own.source.id);
    await cutOnce(p, 0);
    const more = await waiting(p, [["m.pdf", "%PDF-1.4 m"]], {}, { zoteroKey: "K2" });
    await kit.repo.mutate(p.id, { action: "store", store: { identifiable: false, hasLocation: false } }, (tx) => appendJournal(tx, p.folder, "imports/batch-0001", [{ key: "b.pdf", outcome: "needs-review", sourceId: more.source.id }]));
    const item = (await projectReviewEntries(kit.repo, p.id)).find((e) => e.kind === "import" && e.sourceId === more.source.id)!.id;
    await decideReview(kit.repo, p.id, item, { action: "skip" });
    expect(counted(p)).toBe(1);
    await cutOnce(p, 0);
    const byHand = await kit.repo.createSource(p.id, draft("Deleted by hand"), [await file("h.pdf", "%PDF-1.4 h")], { provenance: provenance({ externalKeys: { zoteroKey: "K2" } }) });
    await kit.repo.deleteSource(p.id, byHand.source.id);
    expect(counted(p)).toBe(1);
    await undoBatch(kit.repo, p.id, BATCH);
    expect(counted(p)).toBe(1);
    expect((await deletedHere(kit.repo, p.id))!("K2")).toBe(true);
  });

  it("puts back a record the import had cleared once", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const r = await waiting(p, [["talk.mp4", "film"]]);
    await batchOf(p, r.source.id, BATCH, { clearedDeletions: ["K1"] });
    await cutOnce(p, 1);
    await undoBatch(kit.repo, p.id, BATCH);
    expect(counted(p)).toBe(1);
  });
});
