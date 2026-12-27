/**
 * FR-1011: what a review merge carries from the item's source (deleted in the same change) to the source it is merged
 * into, beside the fields and tags of merge.ts:
 *
 *   - its originals the target has not (by SHA-256), as ever; the record of a destroyed one goes along as evidence (R90),
 *     under its own id, which the destruction's certificate names: its file is never brought back;
 *   - every derived file but viewing copies, with its derivation: parents and the version it was edited from are named by
 *     their ids in the target. A text the target has already (same SHA-256 and kind, made from the same file) is not
 *     doubled; an equal text of another file is that file's own;
 *   - a viewing copy, made or waiting, as a job for the new original (R83); text recognition still waiting, the same. For
 *     a file the target has itself, only where it has neither the result nor a job;
 *   - highlights and notes, on the new files, and the keys of imported ones deleted here (R192 c);
 *   - the links to participants, and the session when the target has none. Where the target has another session, the
 *     people of the reviewed one are linked by themselves, so a withdrawn consent still reaches the files (R117 I1);
 *   - the collections it was in, after the target's own (FR-1160);
 *   - a decision still open on a withdrawn consent, for the target too, also when that person was linked to it before.
 *
 * Runs inside the merge's one change; the record is what undo takes back (revertMerge), with what the merge would have
 * added but found on the target (`found`): undoing another import does not take that away.
 */
import { newId, type Annotation, type Asset, type PendingOcr, type PendingProxy, type SourceFile } from "@ao/core";
import type { ImportOps } from "../../repo/import-ops.js";
import { reviewCauseOf } from "../../repo/review.js";
import { linkedParticipants, withdrawnAmong, withdrawnReason } from "../../repo/withdrawn.js";
import { proxyTypeFor } from "../proxies.js";
import { annotationHash, unedited, type MergeRecord, type SharedParts } from "./merge.js";

const LOCATIONS = ["keep", "coarsen", "strip"] as const;

export interface Carried {
  /** The assets the target gains. */
  added: Asset[];
  /** The target with everything else carried over. */
  apply(next: SourceFile): SourceFile;
  /** What was added, for undo (beside applyMerge's record). */
  record: Pick<MergeRecord, "addedAnnotationIds" | "carriedAnnotations" | "addedDeletedKeys" | "addedParticipantIds" | "addedSessionId" | "addedJobIds" | "addedReviewIds" | "addedCollectionIds" | "found">;
}

/** The hash of an imported annotation's content as it was imported, with the anchors given; undefined when what was changed here (its note, its colour) hides it. */
function importedHash(a: Annotation, anchors: Annotation["anchors"]): string | undefined {
  const { body: _b, ...noBody } = a;
  const { colorName: _c, ...noColour } = a;
  const { colorName: _d, ...neither } = noBody;
  const first = [a, noBody, noColour, neither].find((x) => annotationHash(x) === a.externalHash);
  return first && annotationHash({ ...first, anchors });
}

export async function carryOver(ops: ImportOps, cur: SourceFile, tgt: SourceFile, copyOriginal: (a: Asset) => Promise<Asset>): Promise<Carried> {
  const sourceId = tgt.source.id;
  const added: Asset[] = [];
  /** A file of the reviewed source → the target's file that takes its place. */
  const ids = new Map<string, string>();

  /** The target's own files that stand for one of the reviewed source. */
  const foundAssets = new Set<string>();

  // The target's own files by content (an original: as ever, whatever the target holds it as), and its texts by content,
  // kind and the files they were made from; a stored one before a destroyed one.
  const have = new Map<string, string>();
  const texts = new Map<string, string>();
  const textKey = (a: Asset, parents: string[]) => JSON.stringify([a.sha256, a.kind, [...parents].sort()]);
  for (const a of [...tgt.assets].sort((x, y) => Number(x.status === "destroyed") - Number(y.status === "destroyed"))) {
    if (!have.has(a.sha256)) have.set(a.sha256, a.id);
    const key = textKey(a, a.derivation?.parents ?? []);
    if (a.role === "derived" && !texts.has(key)) texts.set(key, a.id);
  }
  const copied = new Map<string, Asset>();
  for (const a of cur.assets.filter((x) => x.role === "original")) {
    const own = have.get(a.sha256);
    if (own !== undefined && !added.some((x) => x.id === own)) foundAssets.add(own);
    if (a.status === "destroyed") {
      added.push({ ...a, sourceId });
      ids.set(a.id, own ?? a.id);
      continue;
    }
    if (own !== undefined) {
      ids.set(a.id, own);
      continue;
    }
    const next = a.linked ? { ...a, id: newId(), sourceId } : await copyOriginal(a);
    have.set(a.sha256, next.id);
    copied.set(a.id, next);
    ids.set(a.id, next.id);
    added.push(next);
  }

  // Every derived file gets its place first: one may name another as its parent, or as the version it was edited from.
  const derived = cur.assets.filter((a) => a.role === "derived");
  const carry: Asset[] = [];
  const of = (id: string) => ids.get(id) ?? id;
  const place = (a: Asset): void => {
    if (ids.has(a.id)) return;
    ids.set(a.id, a.status === "destroyed" ? a.id : newId());
    if (a.status !== "destroyed") {
      const parents = a.derivation?.parents ?? [];
      for (const p of derived) if (parents.includes(p.id)) place(p);
      if (a.kind === "proxy") {
        ids.set(a.id, ids.get(parents[0] ?? "") ?? a.id);
        return;
      }
      const own = texts.get(textKey(a, parents.map(of)));
      if (own !== undefined) {
        ids.set(a.id, own);
        foundAssets.add(own);
        return;
      }
    }
    carry.push(a);
  };
  derived.forEach(place);
  for (const a of carry) {
    const d = a.derivation;
    const basedOn = d?.params.basedOn;
    const derivation = d && { ...d, parents: d.parents.map(of), params: typeof basedOn === "string" ? { ...d.params, basedOn: of(basedOn) } : d.params };
    if (a.status === "destroyed" || a.linked) added.push({ ...a, id: of(a.id), sourceId, ...(derivation ? { derivation } : {}) });
    else added.push(await ops.copyDerived(tgt, a, { id: of(a.id), ...(derivation ? { derivation } : {}) }));
  }

  // Viewing copies are made again for the files just copied, under the rule they had or waited under (a stricter one of
  // the project is applied when the job runs, R85 C1); so is text recognition that still waits. A file the target has
  // itself gets the job when the target has neither the result nor a job for it.
  const toDo = (assetId: string, kind: string, waiting: ReadonlyArray<{ id: string; assetId: string }> | undefined): Asset | undefined => {
    const copy = copied.get(assetId);
    if (copy) return copy;
    const own = tgt.assets.find((a) => a.id === ids.get(assetId) && a.role === "original" && a.status !== "destroyed");
    if (!own) return undefined;
    const job = waiting?.find((j) => j.assetId === own.id);
    if (job) foundJobs.add(job.id);
    return job || tgt.assets.some((a) => a.kind === kind && a.status !== "destroyed" && a.derivation?.parents.includes(own.id)) ? undefined : own;
  };
  const foundJobs = new Set<string>();
  const proxies: PendingProxy[] = [];
  for (const j of cur.pendingProxies ?? []) {
    const to = toDo(j.assetId, "proxy", tgt.pendingProxies);
    if (to) proxies.push({ ...j, id: newId(), assetId: to.id });
  }
  for (const a of derived) {
    if (a.kind !== "proxy" || a.status === "destroyed") continue;
    const to = a.derivation?.parents.map((p) => toDo(p, "proxy", tgt.pendingProxies)).find((x) => x);
    const type = to && proxyTypeFor(to.mime);
    if (!to || !type || proxies.some((j) => j.assetId === to.id)) continue;
    proxies.push({ id: newId(), type, assetId: to.id, location: LOCATIONS.find((l) => l === a.derivation?.params.location) ?? "strip", queuedAt: ops.tx.at });
  }
  const ocr: PendingOcr[] = [];
  for (const j of cur.pendingOcr ?? []) {
    const to = toDo(j.assetId, "ocr-text", tgt.pendingOcr);
    if (to) ocr.push({ ...j, id: newId(), assetId: to.id });
  }

  // Highlights and notes. One the target has, or whose key was deleted there, is not added a second time — unless the
  // person changed it here: then it goes along as their own, without its key.
  const taken = new Map(tgt.annotations.flatMap((a) => (a.externalKey !== undefined ? [[a.externalKey, a.id] as const] : [])));
  const foundAnnotations: string[] = [];
  const deletedThere = new Set(tgt.deletedAnnotationKeys ?? []);
  const anchorIds = new Map(cur.annotations.flatMap((a) => a.anchors.map((x) => [x.id, newId()] as const)));
  const annotations: Annotation[] = [];
  for (const a of cur.annotations) {
    const twin = a.externalKey !== undefined && (taken.has(a.externalKey) || deletedThere.has(a.externalKey));
    const asImported = unedited(a);
    if (twin && asImported) {
      const own = taken.get(a.externalKey!);
      if (own !== undefined) foundAnnotations.push(own);
      continue;
    }
    const anchors = a.anchors.map((x) => ({
      ...x,
      id: anchorIds.get(x.id)!,
      assetId: of(x.assetId),
      ...(x.originalAnchorId ? { originalAnchorId: anchorIds.get(x.originalAnchorId) ?? x.originalAnchorId } : {}),
    }));
    const { externalKey, externalHash, ...rest } = a;
    const next: Annotation = { ...rest, id: newId(), sourceId, anchors };
    if (!twin && externalKey !== undefined) next.externalKey = externalKey;
    // The hash covers the file the anchor is in: made again, of the content as it was imported, so one edited here stays
    // "edited here" and is still seen as unchanged at its source.
    if (!twin && externalHash !== undefined) next.externalHash = importedHash(a, anchors) ?? externalHash;
    annotations.push(next);
  }
  const live = new Set([...taken.keys(), ...annotations.flatMap((a) => a.externalKey ?? [])]);
  const deletedKeys = (cur.deletedAnnotationKeys ?? []).filter((k) => !live.has(k) && !deletedThere.has(k));

  // People and session.
  const data = ops.tx.state.data;
  const sessionId = tgt.source.sessionId === undefined ? cur.source.sessionId : undefined;
  const session = tgt.source.sessionId ?? sessionId;
  const reached = linkedParticipants(data, { participantIds: tgt.source.participantIds, ...(session !== undefined ? { sessionId: session } : {}) });
  const people = [...linkedParticipants(data, cur.source)].filter((p) => (cur.source.participantIds.includes(p) ? !tgt.source.participantIds.includes(p) : !reached.has(p)));

  // Collections: one deleted since is not written.
  const collections = [...new Set(cur.source.collectionIds)].filter((id) => !tgt.source.collectionIds.includes(id) && data.collections.some((c) => c.id === id));

  // A person already linked to the target, whose withdrawal still waits for a decision on the reviewed source: with what
  // was carried over the target gets that decision to make, unless one waits there. (A new link is flagged as it is
  // written, by flagIfWithdrawn.)
  const open = (id: string) => entries.filter((e) => e.status === "pending" && e.sourceId === id && reviewCauseOf(e)?.kind === "consent-withdrawal");
  const entries = await ops.reviewEntries();
  const linkedBefore = linkedParticipants(data, tgt.source);
  const linkedHere = linkedParticipants(data, cur.source);
  const named = (list: typeof entries) => {
    const consents = list.flatMap((e) => (e.cause?.kind === "consent-withdrawal" ? e.cause.consentIds : []));
    // An entry queued before causes were recorded names no consent: it stands for every one withdrawn.
    return data.consents.filter((c) => c.withdrawn && linkedBefore.has(c.participantId) && linkedHere.has(c.participantId) && (consents.includes(c.id) || list.some((e) => !e.cause)));
  };
  const waits = named(open(cur.source.id));
  const waitsThere = named(open(sourceId));
  const unasked = added.length || annotations.length ? waits.filter((c) => !waitsThere.includes(c)) : [];
  const asked = unasked.length
    ? await ops.appendReview({
        sourceId,
        kind: "verification",
        cause: { kind: "consent-withdrawal", consentIds: unasked.map((c) => c.id) },
        fields: {},
        reasons: [withdrawnReason(withdrawnAmong(data, new Set(unasked.map((c) => c.participantId))))],
      })
    : undefined;

  const hasSession = tgt.source.sessionId;
  const found: SharedParts = {
    assetIds: [...foundAssets],
    annotationIds: foundAnnotations,
    deletedKeys: (cur.deletedAnnotationKeys ?? []).filter((k) => deletedThere.has(k)),
    participantIds: [...linkedHere].filter((p) => tgt.source.participantIds.includes(p)),
    // The target's session, when it is the reviewed one's, or when a person is reached through it alone.
    sessionIds: hasSession !== undefined && (cur.source.sessionId === hasSession || [...linkedHere].some((p) => !tgt.source.participantIds.includes(p) && !people.includes(p))) ? [hasSession] : [],
    tagIds: cur.source.tagIds.filter((t) => tgt.source.tagIds.includes(t)),
    jobIds: [...foundJobs],
    reviewIds: open(sourceId).filter((e) => e.id !== asked?.id && named([e]).some((c) => waits.includes(c))).map((e) => e.id),
    collectionIds: cur.source.collectionIds.filter((c) => tgt.source.collectionIds.includes(c)),
  };
  const jobIds = [...proxies, ...ocr].map((j) => j.id);

  return {
    added,
    apply: (next) => ({
      ...next,
      source: {
        ...next.source,
        ...(people.length ? { participantIds: [...next.source.participantIds, ...people] } : {}),
        ...(sessionId !== undefined ? { sessionId } : {}),
        ...(collections.length ? { collectionIds: [...next.source.collectionIds, ...collections] } : {}),
      },
      ...(annotations.length ? { annotations: [...next.annotations, ...annotations] } : {}),
      ...(deletedKeys.length ? { deletedAnnotationKeys: [...(next.deletedAnnotationKeys ?? []), ...deletedKeys].slice(-10_000) } : {}),
      ...(proxies.length ? { pendingProxies: [...(next.pendingProxies ?? []), ...proxies] } : {}),
      ...(ocr.length ? { pendingOcr: [...(next.pendingOcr ?? []), ...ocr] } : {}),
    }),
    record: {
      ...(annotations.length ? { addedAnnotationIds: annotations.map((a) => a.id), carriedAnnotations: Object.fromEntries(annotations.map((a) => [a.id, annotationHash(a)])) } : {}),
      ...(deletedKeys.length ? { addedDeletedKeys: deletedKeys } : {}),
      ...(people.length ? { addedParticipantIds: people } : {}),
      ...(sessionId !== undefined ? { addedSessionId: sessionId } : {}),
      ...(jobIds.length ? { addedJobIds: jobIds } : {}),
      ...(asked ? { addedReviewIds: [asked.id] } : {}),
      ...(collections.length ? { addedCollectionIds: collections } : {}),
      ...(Object.values(found).some((x) => x.length) ? { found } : {}),
    },
  };
}
