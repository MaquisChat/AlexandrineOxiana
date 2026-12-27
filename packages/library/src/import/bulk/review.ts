/**
 * The import review queue (spec 5.4 step 4; R31): items a batch created below the confidence
 * threshold, or that may duplicate an existing source, wait in `review/pending.jsonl` with the
 * batch id. Each decision and each bulk edit is one governed change (R26: txn, change log, audit;
 * ops `review.decide` / `review.bulk-edit`), and a decided entry gets a later `resolved` line.
 *
 *   accept            keep the source; with `draft`, its fields replace the source's (user evidence)
 *   accept-candidate  take the fields of candidate `index` (a lookup result) for the source
 *   merge             move the item's files, what was made from them (carry.ts, FR-1011) and missing fields into
 *                     `sourceId` (snapshotted first, journaled in the batch so undo restores it) and remove the item's source
 *   skip              remove the item's source (its files were copies; linked originals are kept)
 *   keep-both         keep the source as it is
 */
import { join } from "node:path";
import { BIBLIO_FIELDS, biblioOf, eventStamp, primary, recheckSourceFile, type FieldEvidence, type LookupEvidence, type SourceDraft, type SourceFile, type SourceType } from "@ao/core";
import { NotFoundError, isLockedRefusal } from "../../repo/errors.js";
import type { ReviewEntry } from "../../repo/review.js";
import { storeRequest } from "../../repo/sources.js";
import { importChange, mendFindQueue, projectCollectionsAndTags, projectReviewEntries, repoLibrary, type Repo } from "../../repo/repo.js";
import type { LookupResult } from "../../lookup/index.js";
import { PRIVATE_MODE, appendJournal, fileName, findBatch, readJournal, runListeners, type JournalEntry } from "./batch.js";
import { zoteroKeysOf } from "../../repo/tombstones.js";
import { applyMerge, missingFields } from "./merge.js";
import { carryOver } from "./carry.js";
import { ocrQueueFor } from "../ocr.js";
import { proxyQueueFor } from "../proxies.js";
import { BatchRefusedError } from "./run.js";

export type ReviewDecision =
  | { action: "accept"; draft?: SourceDraft }
  | { action: "accept-candidate"; index: number }
  | { action: "merge"; sourceId: string }
  | { action: "skip" }
  | { action: "keep-both" };

export interface ReviewPatch {
  type?: SourceType;
  tagIds?: string[];
  collectionId?: string;
}

/** Pending review entries of one batch. */
/** A pending review item as listed: the entry plus its source's current title (R118), when it has a source that can be read. */
export type ListedReviewEntry = ReviewEntry & { title?: string };

export async function listReview(repo: Repo, projectId: string, batchId: string): Promise<ListedReviewEntry[]> {
  const entries = (await projectReviewEntries(repo, projectId)).filter((e) => e.batchId === batchId && e.status === "pending");
  return withTitles(repo, projectId, entries);
}

/** Which part of the project's queue to list (listProjectReview). */
export interface ProjectReviewQuery {
  offset?: number;
  /** Entries to return (0: only the total). Default: all. */
  limit?: number;
  /** Only the entries of this source. */
  sourceId?: string;
}

/**
 * The project's whole review queue (R172): every pending entry of every kind — import batch items,
 * items queued by a drag-and-drop attach (no batch), verification entries queued by captures and by
 * consent withdrawals — oldest first. An entry whose source is no longer in the project is left out
 * (nothing is left to decide). `total` counts every entry the query matches; titles are read for the
 * page returned only. Refused while the project is locked (its queue is sealed).
 */
export async function listProjectReview(repo: Repo, projectId: string, q: ProjectReviewQuery = {}): Promise<{ total: number; items: ListedReviewEntry[] }> {
  const present = new Set(repo.listSourceIds(projectId));
  const entries = (await projectReviewEntries(repo, projectId))
    .filter((e) => e.status === "pending" && !!e.sourceId && present.has(e.sourceId) && (q.sourceId === undefined || e.sourceId === q.sourceId))
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const offset = Math.max(0, q.offset ?? 0);
  const page = entries.slice(offset, q.limit === undefined ? undefined : offset + Math.max(0, q.limit));
  return { total: entries.length, items: await withTitles(repo, projectId, page) };
}

/** The entries with their sources' current titles, read now (a decision or edit may have changed them), a few at a time. */
async function withTitles(repo: Repo, projectId: string, entries: ReviewEntry[]): Promise<ListedReviewEntry[]> {
  const out: ListedReviewEntry[] = entries.map((e) => ({ ...e }));
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < out.length; i = next++) {
      const e = out[i]!;
      if (!e.sourceId) continue;
      try {
        const title = primary((await repo.getSource(projectId, e.sourceId)).source.title);
        if (title) e.title = title;
      } catch (err) {
        if (isLockedRefusal(err)) throw err; // locked, not a list without titles (R404)
        // a source that cannot be read is listed without its title
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, out.length) }, worker));
  return out;
}

/** The project's review entries by their ids, from one reading of the queue. */
const entriesById = async (repo: Repo, projectId: string): Promise<Map<string, ReviewEntry>> => new Map((await projectReviewEntries(repo, projectId)).map((e) => [e.id, e]));

/** The entry `itemId`, if it can be decided or edited here. */
function pendingIn(byId: ReadonlyMap<string, ReviewEntry>, itemId: string): ReviewEntry & { sourceId: string } {
  const e = byId.get(itemId);
  if (!e || !e.sourceId) throw new NotFoundError("Review item", itemId);
  if (e.kind !== "import") throw new BatchRefusedError("This review entry is not an import item; it is reviewed with the source's verification.");
  if (e.status !== "pending") throw new BatchRefusedError("This item has already been reviewed.", false, "finished");
  return e as ReviewEntry & { sourceId: string };
}

const DRAFT_FIELDS = ["type", "title", "creators", "container", "publisher", ...BIBLIO_FIELDS, "issued", "identifiers"] as const;

/** Applies field values to a source, with evidence of `source` kind, and rechecks its verification. */
function applyFields(cur: SourceFile, fields: Partial<SourceDraft>, evidence: FieldEvidence["source"], at: string, actor: string, lookups: LookupEvidence[] = []): SourceFile {
  const patch: Record<string, unknown> = {};
  const ev: FieldEvidence[] = [];
  for (const k of DRAFT_FIELDS) {
    const v = fields[k];
    if (v === undefined) continue;
    patch[k] = v;
    if (k === "identifiers") {
      for (const [ik, iv] of Object.entries(v as Record<string, unknown>)) if (iv !== undefined) ev.push({ field: `/identifiers/${ik}`, value: iv, source: evidence, at });
    } else ev.push({ field: `/${k}`, value: k === "title" || k === "container" ? (v as { variants: Array<{ value: string }> }).variants[0]?.value : v, source: evidence, at });
  }
  const next: SourceFile = {
    ...cur,
    source: { ...cur.source, ...patch, modifiedAt: at, modifiedBy: actor },
    fieldEvidence: [...cur.fieldEvidence, ...ev],
  };
  return recheckSourceFile(next, { lookups });
}

function fromCandidate(c: LookupResult): Partial<SourceDraft> {
  const mt = (value: string) => ({ variants: [{ lang: "und", kind: "original" as const, value }] });
  return {
    ...(c.type !== "other" ? { type: c.type } : {}),
    title: mt(c.title),
    ...(c.creators.length ? { creators: c.creators } : {}),
    ...(c.issued ? { issued: c.issued } : {}),
    ...(c.container ? { container: mt(c.container) } : {}),
    ...(c.publisher ? { publisher: c.publisher } : {}),
    ...biblioOf(c),
    identifiers: { ...(c.identifiers.doi ? { doi: c.identifiers.doi } : {}), ...(c.identifiers.isbn?.length ? { isbn: c.identifiers.isbn } : {}), ...(c.identifiers.issn ? { issn: c.identifiers.issn } : {}) },
  };
}

export async function decideReview(repo: Repo, projectId: string, itemId: string, d: ReviewDecision): Promise<void> {
  const entry = pendingIn(await entriesById(repo, projectId), itemId);
  const item = await repo.getSource(projectId, entry.sourceId);
  const reqs = [storeRequest(item.source.provenance)];
  let target: SourceFile | undefined;
  let batchDir: string | undefined;
  if (d.action === "merge") {
    if (d.sourceId === entry.sourceId) throw new BatchRefusedError("An item cannot be merged into itself.");
    target = await repo.getSource(projectId, d.sourceId);
    reqs.push(storeRequest(target.source.provenance));
  }
  batchDir = entry.batchId ? (await findBatch(repo, projectId, entry.batchId))?.dir : undefined;
  // The item's journal key, so the decision's line supersedes the run's outcome (counts stay in step).
  const itemKey = batchDir ? [...(await readJournal(repo, projectId, batchDir))].reverse().find((e) => e.sourceId === entry.sourceId && e.outcome === "needs-review")?.key : undefined;
  if (d.action === "accept-candidate") {
    const c = entry.candidates?.[d.index];
    if (!c) throw new BatchRefusedError("That candidate does not exist.");
  }
  const projectRel = repo.getProject(projectId).folder;
  const root = repoLibrary(repo).root;
  let journaled: JournalEntry | undefined;
  /** FR-1011: the target as merged (its waiting viewing copies and text recognition are started after the change). */
  let mergedInto: SourceFile | undefined;
  // "merge" and "skip" remove the item's source, which may write a queue entry's line: a torn last line of the
  // queue is cut first, by a change of its own (R503 a, R505 b).
  if (d.action === "merge" || d.action === "skip") await mendFindQueue(repo, projectId);
  await importChange(
    repo,
    projectId,
    reqs,
    async (ops) => {
      const { tx } = ops;
      const cur = await ops.readSource(entry.sourceId);
      let line: Omit<JournalEntry, "key"> = { outcome: "created", sourceId: cur.source.id };
      if (d.action === "accept" && d.draft) {
        await ops.writeSource(cur, applyFields(cur, d.draft, { kind: "user" }, tx.at, tx.actor));
      } else if ((d.action === "accept" && !d.draft) || d.action === "keep-both") {
        // The source stays as it is, unwritten: its conflicts are listed in a capture entry all the same (R194).
        await ops.keepConflictsListed(cur.source.id);
      } else if (d.action === "accept-candidate") {
        const c = entry.candidates![d.index] as LookupResult;
        const lookups: LookupEvidence[] = [{ provider: c.provider, title: c.title, ...(c.creators.length ? { creators: c.creators } : {}), ...(c.issued ? { issued: c.issued } : {}) }];
        await ops.writeSource(cur, applyFields(cur, fromCandidate(c), { kind: "lookup", provider: c.provider }, tx.at, tx.actor, lookups));
      } else if (d.action === "merge") {
        const tgt = await ops.readSource(d.sourceId);
        let snapshot: string | undefined;
        if (batchDir) {
          // The target as it was (kept with the batch for the record; undo reverts the merge record).
          snapshot = `${batchDir}/snapshots/${tgt.source.id}-${Date.now()}-review.json`;
          await tx.mkdir(`${projectRel}/${batchDir}/snapshots`);
          const name = fileName(snapshot.slice(snapshot.lastIndexOf("/") + 1), tx.encrypted);
          await tx.writeFile(`${projectRel}/${batchDir}/snapshots/${name}`, JSON.stringify(tgt), { encrypt: tx.encrypted, ...(tx.encrypted ? {} : { mode: PRIVATE_MODE }) });
        }
        const label = eventStamp(tx.at); // in UTC, saying so (FR-807, decision 37 c)
        // The files, and what was made from them or written on them (FR-1011).
        const carried = await carryOver(ops, cur, tgt, (a) => {
          const ext = a.path.replace(/\.enc$/u, "").split(".").pop() ?? "bin";
          return ops.copyOriginal(tgt, { fromPath: join(root, ...a.path.split("/")), kind: a.kind, ext, mime: a.mime, label: `${a.kind} added ${label}`, ...(a.encrypted ? { fromEncrypted: true } : {}) });
        });
        // The Zotero items the reviewed source stands for are remembered on the target (R74 M5).
        const merged = applyMerge(tgt, carried.added, missingFields(tgt, cur.source as unknown as SourceDraft), cur.fieldEvidence, tx.at, tx.actor, await ops.assignableTags(cur.source.tagIds), zoteroKeysOf(cur));
        mergedInto = carried.apply(merged.next);
        await ops.writeSource(tgt, mergedInto);
        const { tombstoned } = await ops.deleteSource(cur.source.id, { keepReview: entry.id });
        line = { outcome: "merged", sourceId: tgt.source.id, mergedInto: tgt.source.id, ...(snapshot ? { snapshot } : {}), merge: { ...merged.record, ...carried.record }, ...(tombstoned.length ? { tombstoned } : {}) };
      } else if (d.action === "skip") {
        // A skip is the user's deletion: recorded (R73), and journaled so undo takes it back (R74 I3).
        const { tombstoned } = await ops.deleteSource(cur.source.id, { keepReview: entry.id });
        line = { outcome: "skipped", sourceId: cur.source.id, ...(tombstoned.length ? { tombstoned } : {}) };
      }
      if (batchDir && itemKey) {
        journaled = { key: itemKey, ...line, decision: d.action };
        await appendJournal(tx, projectRel, batchDir, [journaled]);
      }
      await ops.updateReview({ ...entry, status: "resolved", resolvedAt: tx.at, decision: d.action });
    },
    { op: "review.decide", entity: { type: "source", id: entry.sourceId } },
  );
  // What waits on the target now is started, as a merge inside a run starts it (it stays pending without a worker).
  if (mergedInto?.pendingProxies?.length) proxyQueueFor(repo).enqueue(projectId, mergedInto.source.id);
  if (mergedInto?.pendingOcr?.length && ocrQueueFor(repo).available) ocrQueueFor(repo).resumePending(projectId).catch(() => {});
  // A run of this batch in progress: its counts follow the decision (the line is already journaled).
  if (journaled && entry.batchId) runListeners.get(entry.batchId)?.(journaled);
}

export async function bulkEditReview(repo: Repo, projectId: string, itemIds: string[], p: ReviewPatch): Promise<void> {
  // FR-1102: every entry is looked up in one reading of the queue, before anything is written.
  const byId = await entriesById(repo, projectId);
  const entries = itemIds.map((id) => pendingIn(byId, id));
  const { collections, tags } = await projectCollectionsAndTags(repo, projectId);
  if (p.collectionId && !collections.some((c) => c.id === p.collectionId)) throw new NotFoundError("Collection", p.collectionId);
  const ws = await repo.listWorkspaceTags();
  for (const t of p.tagIds ?? []) if (!tags.some((x) => x.id === t) && !ws.some((x) => x.id === t)) throw new NotFoundError("Tag", t);
  for (const e of entries) {
    const sf = await repo.getSource(projectId, e.sourceId);
    await importChange(
      repo,
      projectId,
      storeRequest(sf.source.provenance),
      async (ops) => {
        const cur = await ops.readSource(e.sourceId);
        const s = cur.source;
        await ops.writeSource(cur, {
          ...cur,
          source: {
            ...s,
            ...(p.type ? { type: p.type } : {}),
            ...(p.tagIds ? { tagIds: [...new Set([...s.tagIds, ...p.tagIds])] } : {}),
            ...(p.collectionId ? { collectionIds: [...new Set([...s.collectionIds, p.collectionId])] } : {}),
            modifiedAt: ops.tx.at,
            modifiedBy: ops.tx.actor,
          },
        });
      },
      { op: "review.bulk-edit", entity: { type: "source", id: e.sourceId } },
    );
  }
}
