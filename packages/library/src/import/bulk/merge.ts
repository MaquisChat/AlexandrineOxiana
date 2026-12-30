/**
 * Merging an item into an existing source, and reverting exactly that merge (R61). A merge adds
 * originals, the item's tags the source lacks (R66), and fills only the fields the source lacks; it
 * records what it added (asset ids, tag ids, each filled field with its value before and after, the
 * evidence added) in the batch journal. Undo removes those assets and tags and puts back only the
 * fields that still hold the value the merge set: a field the user changed since is kept (and
 * reported), and other batches' files are never touched. Whether a tag the batch created is then
 * deleted is undo's tag rule (kept while a surviving source uses it, R61).
 */
import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import { BIBLIO_FIELDS, type Annotation, type Asset, type Availability, type FieldEvidence, type FieldVerification, type Source, type SourceDraft, type SourceFile } from "@ao/core";

/** Hash of an annotation's content (kind, text, colour, page label, anchors without their ids): what Annotation.externalHash records. */
export function annotationHash(a: Pick<Annotation, "kind" | "body" | "quote" | "color" | "pageLabel" | "anchors"> & { colorName?: string }): string {
  // The sort index is ordering, not content (R195): giving an annotation one, or a newer one, must not make it read as edited here.
  const anchors = a.anchors.map((x) => {
    const { id: _id, ...rest } = x;
    if ("sortIndex" in rest) delete (rest as { sortIndex?: string }).sortIndex;
    return rest;
  });
  // The colour chosen here is content, but appended only when present: every hash made before it existed stays as it was.
  const parts: unknown[] = [a.kind, a.body ?? null, a.quote ?? null, a.color ?? null, a.pageLabel ?? null, anchors];
  if (a.colorName) parts.push(a.colorName);
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** Whether an imported annotation is still as it was imported (nobody edited it here). */
export const unedited = (a: Annotation) => !a.externalHash || annotationHash(a) === a.externalHash;

/** FR-1011: parts of a source that more than one merge can stand on, by id. */
export interface SharedParts {
  assetIds: string[];
  annotationIds: string[];
  deletedKeys: string[];
  participantIds: string[];
  sessionIds: string[];
  tagIds: string[];
  jobIds: string[];
  reviewIds: string[];
  /** FR-1160 (absent in records written before). */
  collectionIds?: string[];
}

export interface FilledField {
  /** JSON pointer: /type, /creators, /issued, /container, /publisher or /identifiers/<key>. */
  path: string;
  /** The value before the merge (absent: the field was not set). */
  before?: unknown;
  after: unknown;
}

export interface MergeRecord {
  addedAssetIds: string[];
  filled: FilledField[];
  addedEvidence: FieldEvidence[];
  /** Tag ids the merge put on the source (absent in records written before R66). */
  addedTagIds?: string[];
  /** Annotations (and notes) the merge or update added (R72). */
  addedAnnotationIds?: string[];
  /**
   * FR-1011: of `addedAnnotationIds`, those a review merge carried over: the hash of each one's content as it was then
   * (one made or edited here before the merge is still the merge's; one changed after it is kept by the undo).
   */
  carriedAnnotations?: Record<string, string>;
  /** FR-1011: keys of deleted imported annotations a review merge added to the target's `deletedAnnotationKeys`. */
  addedDeletedKeys?: string[];
  /** FR-1011: participants a review merge linked the target to, and the session it put it in. */
  addedParticipantIds?: string[];
  addedSessionId?: string;
  /** FR-1011: waiting viewing copies and text recognition a review merge added, and the decision on a withdrawn consent it queued. */
  addedJobIds?: string[];
  addedReviewIds?: string[];
  /** FR-1011: what a review merge would have added but found on the target: undoing another import leaves it there. */
  found?: SharedParts;
  /**
   * FR-1011: written by the undo of this merge's import: what it left because merges of the batches `forBatches` stand on
   * it. The undo of the last of those takes it away (shareOut). `carried`: see carriedAnnotations.
   */
  left?: SharedParts & { forBatches: string[]; carried?: Record<string, string> };
  /** Imported annotations an update changed (R75): undo puts back `before` while the annotation is still `after`. */
  updatedAnnotations?: Array<{ before: Annotation; after: Annotation }>;
  /** Zotero item keys a merge added to the target's `mergedExternalKeys.zotero` (R74 M5; outside provenance, R76). */
  addedMergedKeys?: string[];
  /** Updates (R72): fields kept because they were changed after the last import (JSON pointers). */
  kept?: string[];
  /**
   * Task Z5: the source's availability as this change found it and as it left it (a mark "gone from Zotero", or
   * its removal when the item came back). Undo puts `before` back while the availability is still `after`.
   */
  availability?: MarkRecord;
  /**
   * Task Z6: fields an update put in conflict (changed in Zotero and here): each field's verification entry before
   * (absent: none) and after, and the evidence of Zotero's value it added. Undo puts `before` back and takes the
   * evidence off while the entry is still `after`; when the researcher has decided it since (or a later batch changed
   * it), both are kept and reported. The value here was never changed, so undo never touches it.
   */
  conflicts?: Array<{ path: string; before?: FieldVerification; after: FieldVerification; evidence: FieldEvidence[] }>;
  /**
   * Task Z6: collections an update put the source in (memberships new in Zotero), or a review merge (FR-1160: those of
   * the reviewed source); undo takes them off while still there.
   */
  addedCollectionIds?: string[];
  /** R236 a: fields Zotero cleared that were kept here, with the evidence that notes the clearing; undo takes it off. */
  clearedKept?: Array<{ path: string; evidence: FieldEvidence[] }>;
  /**
   * R236 d (R38): fields the update filled whose entry said `user-confirmed` for a value the researcher's own evidence
   * no longer matches: the entry before and the fresh one after (absent: none). Undo puts `before` back with the value.
   */
  reverified?: Array<{ path: string; before?: FieldVerification; after?: FieldVerification }>;
}

/**
 * Task Z5 (R224 b): what a mark (or the removal of one) changed, and what its undo needs without reading any other
 * batch's journal. `marks`: the "gone from Zotero" marks under `before` (oldest first, with the batch that made each);
 * `preMark`: the availability before any of them. Undo puts back the newest of `marks` whose batch still stands, or,
 * when every one of them is undone, `preMark`; so a mark whose own batch was undone never comes back. Records made
 * before R224 have neither: their undo puts back `before`.
 */
export interface MarkRecord {
  before: Availability;
  after: Availability;
  preMark?: Availability;
  marks?: Array<{ batchId: string; after: Availability }>;
}

/** What undoing a MarkRecord puts back, given which batches are undone (R224 b). */
export function markUndoTarget(a: MarkRecord, undone: (batchId: string) => boolean): Availability {
  if (!a.marks) return a.before;
  const live = [...a.marks].reverse().find((m) => !undone(m.batchId));
  return live ? live.after : (a.preMark ?? a.before);
}

type Src = SourceFile["source"];

export function getAt(s: Src, path: string): unknown {
  const [, a, b] = path.split("/");
  const v = (s as unknown as Record<string, unknown>)[a!];
  return b === undefined ? v : (v as Record<string, unknown> | undefined)?.[b];
}

export function setAt(s: Src, path: string, value: unknown): Src {
  const [, a, b] = path.split("/");
  const out = { ...s } as unknown as Record<string, unknown>;
  if (b === undefined) {
    if (value === undefined) delete out[a!];
    else out[a!] = value;
  } else {
    const inner = { ...((out[a!] as Record<string, unknown>) ?? {}) };
    if (value === undefined) delete inner[b];
    else inner[b] = value;
    out[a!] = inner;
  }
  return out as unknown as Src;
}

/** The fields a merge may fill: only those the existing source lacks (its title is never changed). */
export function missingFields(cur: SourceFile, d: SourceDraft): FilledField[] {
  const s: Source = cur.source;
  const out: FilledField[] = [];
  if (s.type === "other" && d.type !== "other") out.push({ path: "/type", before: s.type, after: d.type });
  if (s.creators.length === 0 && d.creators.length) out.push({ path: "/creators", before: s.creators, after: d.creators });
  if (!s.issued && d.issued) out.push({ path: "/issued", after: d.issued });
  if (!s.container && d.container) out.push({ path: "/container", after: d.container });
  if (!s.publisher && d.publisher) out.push({ path: "/publisher", after: d.publisher });
  for (const k of BIBLIO_FIELDS) if (!s[k] && d[k]) out.push({ path: `/${k}`, after: d[k] });
  for (const [k, v] of Object.entries(d.identifiers)) {
    if (v !== undefined && (s.identifiers as Record<string, unknown>)[k] === undefined) out.push({ path: `/identifiers/${k}`, after: v });
  }
  return out;
}

/** The merged source file and the record of what the merge added. */
export function applyMerge(
  cur: SourceFile,
  added: Asset[],
  fill: FilledField[],
  evidence: FieldEvidence[],
  at: string,
  actor: string,
  tagIds: string[] = [],
  /** Zotero item keys merged in (R74 M5): remembered in the target's `mergedExternalKeys` (never provenance, R76), so deleting it keeps them deleted. */
  mergedKeys: string[] = [],
): { next: SourceFile; record: MergeRecord } {
  let source: Src = { ...cur.source, modifiedAt: at, modifiedBy: actor };
  // Merged Zotero keys go on the source file, never into provenance (R76).
  const already = cur.mergedExternalKeys?.zotero ?? [];
  const have = new Set([source.provenance.externalKeys?.zoteroKey, ...already].filter(Boolean));
  const addedMergedKeys = [...new Set(mergedKeys)].filter((k) => !have.has(k));
  const mergedExternalKeys = addedMergedKeys.length ? { ...(cur.mergedExternalKeys ?? {}), zotero: [...already, ...addedMergedKeys] } : cur.mergedExternalKeys;
  for (const f of fill) source = setAt(source, f.path, f.after);
  const addedTagIds = [...new Set(tagIds)].filter((t) => !cur.source.tagIds.includes(t));
  if (addedTagIds.length) source = { ...source, tagIds: [...source.tagIds, ...addedTagIds] };
  const paths = new Set(fill.map((f) => f.path));
  const addedEvidence = evidence.filter((e) => paths.has(e.field));
  return {
    next: {
      ...cur,
      source,
      assets: [...cur.assets, ...added],
      fieldEvidence: [...cur.fieldEvidence, ...addedEvidence],
      ...(mergedExternalKeys ? { mergedExternalKeys } : {}),
    },
    record: {
      addedAssetIds: added.map((a) => a.id),
      filled: fill,
      addedEvidence,
      ...(addedTagIds.length ? { addedTagIds } : {}),
      ...(addedMergedKeys.length ? { addedMergedKeys } : {}),
    },
  };
}

export const partsAdded = (r: MergeRecord): Required<SharedParts> => ({
  assetIds: r.addedAssetIds,
  annotationIds: r.addedAnnotationIds ?? [],
  deletedKeys: r.addedDeletedKeys ?? [],
  participantIds: r.addedParticipantIds ?? [],
  sessionIds: r.addedSessionId !== undefined ? [r.addedSessionId] : [],
  tagIds: r.addedTagIds ?? [],
  jobIds: r.addedJobIds ?? [],
  reviewIds: r.addedReviewIds ?? [],
  collectionIds: r.addedCollectionIds ?? [],
});

/**
 * FR-1011: the record to revert when other imports were merged into the same source: without what a merge of an import
 * that stands found there (`left`, to be recorded), and with what an undone import left for this batch's merge. Work that
 * waits on `cur` for a file left there stays with the file (and goes with it).
 */
export function shareOut(rec: MergeRecord, batchId: string, others: ReadonlyArray<{ batchId: string; undone: boolean; merge: MergeRecord }>, cur?: Pick<SourceFile, "pendingProxies" | "pendingOcr">): { rec: MergeRecord; left?: NonNullable<MergeRecord["left"]> } {
  const mine = partsAdded(rec);
  const left = partsAdded({ addedAssetIds: [], filled: [], addedEvidence: [] });
  const forBatches = new Set<string>();
  let carried = rec.carriedAnnotations;
  for (const k of Object.keys(mine) as Array<keyof SharedParts>) {
    const all = new Set(mine[k]);
    for (const { undone, merge } of others) {
      if (!undone || !merge.left?.forBatches.includes(batchId)) continue;
      for (const id of merge.left[k] ?? []) if (rec.found?.[k]?.includes(id)) all.add(id);
      if (merge.left.carried) carried = { ...merge.left.carried, ...carried };
    }
    for (const o of others) {
      if (o.undone) continue;
      for (const id of o.merge.found?.[k] ?? []) {
        if (!all.delete(id)) continue;
        left[k].push(id);
        forBatches.add(o.batchId);
      }
    }
    // A part more than one standing import found is left for each of them.
    for (const o of others) if (!o.undone && o.merge.found?.[k]?.some((id) => left[k].includes(id))) forBatches.add(o.batchId);
    mine[k] = [...all];
  }
  const waiting = [...(cur?.pendingProxies ?? []), ...(cur?.pendingOcr ?? [])].filter((j) => left.assetIds.includes(j.assetId)).map((j) => j.id);
  mine.jobIds = mine.jobIds.filter((id) => !waiting.includes(id));
  const { addedSessionId: _s, ...rest } = rec;
  return {
    rec: {
      ...rest,
      addedAssetIds: mine.assetIds,
      addedAnnotationIds: mine.annotationIds,
      addedDeletedKeys: mine.deletedKeys,
      addedParticipantIds: mine.participantIds,
      addedTagIds: mine.tagIds,
      addedJobIds: mine.jobIds,
      addedReviewIds: mine.reviewIds,
      addedCollectionIds: mine.collectionIds,
      ...(mine.sessionIds[0] !== undefined ? { addedSessionId: mine.sessionIds[0] } : {}),
      ...(carried ? { carriedAnnotations: carried } : {}),
    },
    ...(forBatches.size ? { left: { ...left, forBatches: [...forBatches], ...(carried ? { carried } : {}) } } : {}),
  };
}

/** Reverts one merge on the source as it is now; returns the assets to remove and the fields kept (changed since). */
export function revertMerge(
  cur: SourceFile,
  rec: MergeRecord,
  at: string,
  actor: string,
  /** Z5 (R224 b): whether a batch is undone (a mark it made is then never put back). Default: none is. */
  undone: (batchId: string) => boolean = () => false,
  /** FR-1011: what the merge brought and another import that stands needs (`shareOut`): it stays, as an edit of it does. */
  left?: MergeRecord["left"],
): {
  next: SourceFile;
  removed: Asset[];
  kept: string[];
  keptAnnotations: string[];
  keptAvailability: boolean;
  /** Task Z6: conflicts taken off (their entries are to be resolved "undone"), and those the researcher decided since (kept). */
  conflictsReverted: string[];
  keptConflicts: string[];
  /** FR-1011: a text or note the merge brought stays, because the person changed it since: so do the links to its people. */
  carriedStays: boolean;
  changed: boolean;
} {
  const ids = new Set(rec.addedAssetIds);
  // FR-1011: a version edited from one the merge brought stays, with the versions it was edited from (a machine's with its
  // segments: the other file of the same run) — unless the file they were made from goes (below). Before anything
  // made from a file goes: an edit made after its recording was destroyed names the version edited as its parent (FR-842).
  const brought = new Set(rec.addedAssetIds);
  const keepBase = (a: Asset): void => {
    const base = cur.assets.find((b) => b.id === a.derivation?.params.basedOn && ids.has(b.id));
    if (!base) return;
    const run = (b: Asset) => JSON.stringify([b.kind, b.derivation?.operation, b.derivation?.at, b.derivation?.parents]);
    for (const b of cur.assets) if (b.id === base.id || (b.role === "derived" && brought.has(b.id) && run(b) === run(base))) ids.delete(b.id);
    keepBase(base);
  };
  for (const a of cur.assets) if (!brought.has(a.id)) keepBase(a);
  // Derived assets made from a removed file (its viewing proxy, R85 I1) go with it, the versions kept above too.
  for (const a of cur.assets) if (a.derivation?.parents.some((p) => ids.has(p))) ids.add(a.id);
  const carriedStays =
    cur.assets.some((a) => brought.has(a.id) && !ids.has(a.id)) ||
    cur.assets.some((a) => !ids.has(a.id) && typeof a.derivation?.params.basedOn === "string" && left?.assetIds.includes(a.derivation.params.basedOn) && !left.assetIds.includes(a.id)) ||
    cur.annotations.some((a) => (rec.addedAnnotationIds?.includes(a.id) || left?.annotationIds.includes(a.id)) && rec.carriedAnnotations?.[a.id] !== undefined && annotationHash(a) !== rec.carriedAnnotations[a.id]);
  const removed = cur.assets.filter((a) => ids.has(a.id));
  const jobsOff = new Set(rec.addedJobIds ?? []);
  const pendingLeft = (cur.pendingProxies ?? []).filter((j) => !ids.has(j.assetId) && !jobsOff.has(j.id));
  const ocrLeft = (cur.pendingOcr ?? []).filter((j) => !ids.has(j.assetId) && !jobsOff.has(j.id));
  let source: Src = cur.source;
  const kept: string[] = [];
  const reverted = new Set<string>();
  for (const f of rec.filled) {
    if (isDeepStrictEqual(getAt(source, f.path), f.after)) {
      source = setAt(source, f.path, f.before);
      reverted.add(f.path);
    } else kept.push(f.path);
  }
  const dropTags = new Set((rec.addedTagIds ?? []).filter((t) => source.tagIds.includes(t)));
  if (dropTags.size) source = { ...source, tagIds: source.tagIds.filter((t) => !dropTags.has(t)) };
  // Task Z6: memberships the update added (new in Zotero) come off while the source is still in them.
  const dropCollections = new Set((rec.addedCollectionIds ?? []).filter((c) => source.collectionIds.includes(c)));
  if (dropCollections.size) source = { ...source, collectionIds: source.collectionIds.filter((c) => !dropCollections.has(c)) };
  // FR-1011: the links to people and to a session a review merge added come off, while they are still there
  // and nothing the merge brought stays.
  const dropPeople = new Set((carriedStays ? [] : (rec.addedParticipantIds ?? [])).filter((p) => source.participantIds.includes(p)));
  if (dropPeople.size) source = { ...source, participantIds: source.participantIds.filter((p) => !dropPeople.has(p)) };
  const dropSession = !carriedStays && rec.addedSessionId !== undefined && source.sessionId === rec.addedSessionId;
  if (dropSession) {
    const { sessionId: _s, ...rest } = source;
    source = rest;
  }
  const drop = new Set(rec.addedEvidence.filter((e) => reverted.has(e.field)).map((e) => JSON.stringify(e)));
  // Task Z6: a conflict the update raised is taken off (the verification entry before it back, Zotero's value's
  // evidence off) while its entry is still the one written; one the researcher decided since is kept, with its evidence.
  let verification = cur.verification;
  const conflictsReverted: string[] = [];
  const keptConflicts: string[] = [];
  for (const c of rec.conflicts ?? []) {
    if (isDeepStrictEqual(verification[c.path], c.after)) {
      const { [c.path]: _off, ...rest } = verification;
      verification = c.before ? { ...rest, [c.path]: c.before } : rest;
      for (const e of c.evidence) drop.add(JSON.stringify(e));
      conflictsReverted.push(c.path);
    } else keptConflicts.push(c.path);
  }
  // R236 a: the note that Zotero cleared a field comes off (the value here was never touched).
  for (const c of rec.clearedKept ?? []) for (const e of c.evidence) drop.add(JSON.stringify(e));
  const clearedOff = (rec.clearedKept ?? []).some((c) => c.evidence.some((e) => cur.fieldEvidence.some((x) => JSON.stringify(x) === JSON.stringify(e))));
  // R236 d: a field whose value this undo put back gets back the entry it had (user-confirmed), while the entry is
  // still the one the update gave it.
  let reverifiedBack = false;
  for (const r of rec.reverified ?? []) {
    if (!reverted.has(r.path) || !isDeepStrictEqual(verification[r.path], r.after)) continue;
    const { [r.path]: _x, ...rest } = verification;
    verification = r.before ? { ...rest, [r.path]: r.before } : rest;
    reverifiedBack = true;
  }
  // Annotations: added ones go and updated ones are put back — unless edited here since (kept, R74 M3).
  const keptAnnotations: string[] = [];
  const annIds = new Set<string>();
  for (const a of cur.annotations) {
    if (!(rec.addedAnnotationIds ?? []).includes(a.id)) continue;
    const carried = rec.carriedAnnotations?.[a.id];
    if (carried === undefined ? unedited(a) : annotationHash(a) === carried) annIds.add(a.id);
    else keptAnnotations.push(a.id);
  }
  const restore = new Map<string, Annotation>();
  // Taking back only a back-filled sort index (R196; of a place in a PDF or in an EPUB, FR-1125) is not a modification of the source.
  let contentRestored = false;
  const withoutSortIndex = (a: Annotation) => ({ ...a, anchors: a.anchors.map((x) => (x.kind === "pdf" || x.kind === "epub-cfi" ? { ...x, sortIndex: undefined } : x)) });
  for (const u of rec.updatedAnnotations ?? []) {
    const now = cur.annotations.find((a) => a.id === u.after.id);
    if (!now) continue;
    if (isDeepStrictEqual(now, u.after)) {
      restore.set(now.id, u.before);
      if (!isDeepStrictEqual(withoutSortIndex(u.before), withoutSortIndex(u.after))) contentRestored = true;
    }
    else keptAnnotations.push(now.id);
  }
  // Merged Zotero keys the merge added come off again (R76: on the source file, not provenance).
  const dropKeys = new Set(rec.addedMergedKeys ?? []);
  let mergedExternalKeys = cur.mergedExternalKeys;
  if (dropKeys.size && mergedExternalKeys?.zotero) {
    const { zotero, ...others } = mergedExternalKeys;
    const left = zotero.filter((k) => !dropKeys.has(k));
    mergedExternalKeys = left.length ? { ...others, zotero: left } : Object.keys(others).length ? others : undefined;
  }
  const keysOff = new Set(rec.addedDeletedKeys ?? []);
  const deletedKeys = (cur.deletedAnnotationKeys ?? []).filter((k) => !keysOff.has(k));
  const linksOff = dropPeople.size > 0 || dropSession;
  // Task Z5: the availability this change wrote goes back to the one before, while it is still the one written
  // (a later batch or the researcher may have changed it since: then it is kept, and reported). Not a modification
  // of the source: the mark itself did not mark it modified.
  // R224: it goes back to the newest mark still standing (or to the availability before every mark); one that already
  // holds what this undo would put back (an undo run again, or a later batch that gave it back) is left, not reported.
  let availabilityRestored = false;
  let keptAvailability = false;
  if (rec.availability) {
    const target = markUndoTarget(rec.availability, undone);
    if (isDeepStrictEqual(source.availability, rec.availability.after)) {
      if (!isDeepStrictEqual(target, source.availability)) {
        source = { ...source, availability: target };
        availabilityRestored = true;
      }
    } else if (!isDeepStrictEqual(source.availability, target)) keptAvailability = true;
  }
  const droppedAnnotations = annIds.size > 0 || restore.size > 0;
  const droppedPending = pendingLeft.length !== (cur.pendingProxies ?? []).length || ocrLeft.length !== (cur.pendingOcr ?? []).length;
  const changed = removed.length > 0 || reverted.size > 0 || dropTags.size > 0 || dropCollections.size > 0 || droppedAnnotations || dropKeys.size > 0 || droppedPending || availabilityRestored || conflictsReverted.length > 0 || clearedOff || reverifiedBack || linksOff || deletedKeys.length !== (cur.deletedAnnotationKeys ?? []).length;
  const { mergedExternalKeys: _m, pendingProxies: _p, pendingOcr: _o, deletedAnnotationKeys: _k, ...base } = cur;
  return {
    next: {
      ...base,
      ...(mergedExternalKeys ? { mergedExternalKeys } : {}),
      ...(pendingLeft.length ? { pendingProxies: pendingLeft } : {}),
      ...(ocrLeft.length ? { pendingOcr: ocrLeft } : {}),
      ...(deletedKeys.length ? { deletedAnnotationKeys: deletedKeys } : {}),
      verification,
      // Taking a conflict off alone is not a modification of the source (raising it was not one either).
      source: changed && (contentRestored || removed.length > 0 || reverted.size > 0 || dropTags.size > 0 || dropCollections.size > 0 || annIds.size > 0 || dropKeys.size > 0 || droppedPending || linksOff) ? { ...source, modifiedAt: at, modifiedBy: actor } : source,
      assets: cur.assets.filter((a) => !ids.has(a.id)),
      // An annotation anchored in a removed asset goes with it.
      annotations: cur.annotations
        .filter((a) => !annIds.has(a.id))
        .map((a) => restore.get(a.id) ?? a)
        .map((a) => {
          const left = { ...a, anchors: a.anchors.filter((x) => !ids.has(x.assetId)) };
          // Nobody changed it here: it is still an import's, without that place.
          return left.anchors.length < a.anchors.length && a.externalHash && unedited(a) ? { ...left, externalHash: annotationHash(left) } : left;
        }),
      fieldEvidence: cur.fieldEvidence.filter((e) => !drop.has(JSON.stringify(e))),
    },
    removed,
    kept,
    keptAnnotations,
    keptAvailability,
    conflictsReverted,
    keptConflicts,
    carriedStays,
    changed,
  };
}
