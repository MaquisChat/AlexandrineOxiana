/**
 * FR-1011: what a review merge carries from the item's source (deleted in the same change) to the source it is merged
 * into, beside the fields and tags of merge.ts:
 *
 *   - its originals the target has not (by SHA-256), as ever; the record of a destroyed one goes along as evidence (R90),
 *     under its own id, which the destruction's certificate names: its file is never brought back;
 *   - every derived file but viewing copies, with its derivation: parents and the version it was edited from are named by
 *     their ids in the target. A text the target has already (same SHA-256 and kind) is not doubled;
 *   - a viewing copy, made or waiting, as a job for the new original (R83); text recognition still waiting, the same;
 *   - highlights and notes, on the new files, and the keys of imported ones deleted here (R192 c);
 *   - the links to participants, and the session when the target has none. Where the target has another session, the
 *     people of the reviewed one are linked by themselves, so a withdrawn consent still reaches the files (R117 I1).
 *
 * Runs inside the merge's one change; the record is what undo takes back (revertMerge).
 */
import { newId, type Annotation, type Asset, type PendingOcr, type PendingProxy, type SourceFile } from "@ao/core";
import type { ImportOps } from "../../repo/import-ops.js";
import { linkedParticipants } from "../../repo/withdrawn.js";
import { proxyTypeFor } from "../proxies.js";
import { annotationHash, unedited, type MergeRecord } from "./merge.js";

const LOCATIONS = ["keep", "coarsen", "strip"] as const;

export interface Carried {
  /** The assets the target gains. */
  added: Asset[];
  /** The target with everything else carried over. */
  apply(next: SourceFile): SourceFile;
  /** What was added, for undo (beside applyMerge's record). */
  record: Pick<MergeRecord, "addedAnnotationIds" | "carriedAnnotations" | "addedDeletedKeys" | "addedParticipantIds" | "addedSessionId">;
}

export async function carryOver(ops: ImportOps, cur: SourceFile, tgt: SourceFile, copyOriginal: (a: Asset) => Promise<Asset>): Promise<Carried> {
  const sourceId = tgt.source.id;
  const added: Asset[] = [];
  /** A file of the reviewed source → the target's file that takes its place. */
  const ids = new Map<string, string>();

  // The target's own files by content; a stored one before a destroyed one.
  const have = new Map<string, string>();
  for (const a of [...tgt.assets].sort((x, y) => Number(x.status === "destroyed") - Number(y.status === "destroyed"))) {
    // By content alone for an original (as ever, whatever the target holds it as); by content and kind for a derived one.
    for (const key of [a.sha256, ...(a.role === "derived" ? [`${a.sha256} ${a.kind}`] : [])]) if (!have.has(key)) have.set(key, a.id);
  }
  const copied = new Map<string, Asset>();
  for (const a of cur.assets.filter((x) => x.role === "original")) {
    const own = have.get(a.sha256);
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
  for (const a of derived) {
    if (a.status === "destroyed") ids.set(a.id, a.id);
    else if (a.kind === "proxy") ids.set(a.id, ids.get(a.derivation?.parents[0] ?? "") ?? a.id);
    else {
      const own = have.get(`${a.sha256} ${a.kind}`);
      ids.set(a.id, own ?? newId());
      if (own !== undefined) continue;
    }
    if (a.status === "destroyed" || a.kind !== "proxy") carry.push(a);
  }
  const of = (id: string) => ids.get(id) ?? id;
  for (const a of carry) {
    const d = a.derivation;
    const basedOn = d?.params.basedOn;
    const derivation = d && { ...d, parents: d.parents.map(of), params: typeof basedOn === "string" ? { ...d.params, basedOn: of(basedOn) } : d.params };
    if (a.status === "destroyed" || a.linked) added.push({ ...a, id: of(a.id), sourceId, ...(derivation ? { derivation } : {}) });
    else added.push(await ops.copyDerived(tgt, a, { id: of(a.id), ...(derivation ? { derivation } : {}) }));
  }

  // Viewing copies are made again for the files just copied, under the rule they had or waited under (a stricter one of
  // the project is applied when the job runs, R85 C1); so is text recognition that still waits.
  const proxies: PendingProxy[] = [];
  for (const j of cur.pendingProxies ?? []) {
    const to = copied.get(j.assetId);
    if (to) proxies.push({ ...j, id: newId(), assetId: to.id });
  }
  for (const a of derived) {
    if (a.kind !== "proxy" || a.status === "destroyed") continue;
    const to = a.derivation?.parents.map((p) => copied.get(p)).find((x) => x);
    const type = to && proxyTypeFor(to.mime);
    if (!to || !type || proxies.some((j) => j.assetId === to.id)) continue;
    proxies.push({ id: newId(), type, assetId: to.id, location: LOCATIONS.find((l) => l === a.derivation?.params.location) ?? "strip", queuedAt: ops.tx.at });
  }
  const ocr: PendingOcr[] = [];
  for (const j of cur.pendingOcr ?? []) {
    const to = copied.get(j.assetId);
    if (to) ocr.push({ ...j, id: newId(), assetId: to.id });
  }

  // Highlights and notes. One the target has, or whose key was deleted there, is not added a second time — unless the
  // person changed it here: then it goes along as their own, without its key.
  const taken = new Set(tgt.annotations.flatMap((a) => a.externalKey ?? []));
  const deletedThere = new Set(tgt.deletedAnnotationKeys ?? []);
  const anchorIds = new Map(cur.annotations.flatMap((a) => a.anchors.map((x) => [x.id, newId()] as const)));
  const annotations: Annotation[] = [];
  for (const a of cur.annotations) {
    const twin = a.externalKey !== undefined && (taken.has(a.externalKey) || deletedThere.has(a.externalKey));
    const asImported = unedited(a);
    if (twin && asImported) continue;
    const anchors = a.anchors.map((x) => ({
      ...x,
      id: anchorIds.get(x.id)!,
      assetId: of(x.assetId),
      ...(x.originalAnchorId ? { originalAnchorId: anchorIds.get(x.originalAnchorId) ?? x.originalAnchorId } : {}),
    }));
    const { externalKey, externalHash, ...rest } = a;
    const next: Annotation = { ...rest, id: newId(), sourceId, anchors };
    if (!twin && externalKey !== undefined) next.externalKey = externalKey;
    // The hash covers the file the anchor is in: made again for one still as imported; any other stays "edited here".
    if (!twin && externalHash !== undefined) next.externalHash = asImported ? annotationHash(next) : externalHash;
    annotations.push(next);
  }
  const live = new Set([...taken, ...annotations.flatMap((a) => a.externalKey ?? [])]);
  const deletedKeys = (cur.deletedAnnotationKeys ?? []).filter((k) => !live.has(k) && !deletedThere.has(k));

  // People and session.
  const data = ops.tx.state.data;
  const sessionId = tgt.source.sessionId === undefined ? cur.source.sessionId : undefined;
  const session = tgt.source.sessionId ?? sessionId;
  const reached = linkedParticipants(data, { participantIds: tgt.source.participantIds, ...(session !== undefined ? { sessionId: session } : {}) });
  const people = [...linkedParticipants(data, cur.source)].filter((p) => (cur.source.participantIds.includes(p) ? !tgt.source.participantIds.includes(p) : !reached.has(p)));

  return {
    added,
    apply: (next) => ({
      ...next,
      source: {
        ...next.source,
        ...(people.length ? { participantIds: [...next.source.participantIds, ...people] } : {}),
        ...(sessionId !== undefined ? { sessionId } : {}),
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
    },
  };
}
