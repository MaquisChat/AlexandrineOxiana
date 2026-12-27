/**
 * Undo a whole import batch (spec 5.4 step 7, 3.8; R44, R45):
 *
 *   1. merges are reverted, newest first, from what each merge recorded (R61): the originals it
 *      added are removed and the fields it filled are cleared, unless the user changed them since
 *      (kept, and reported). Another batch's files are never touched, nor what its merges into the same
 *      source found there and stand on (FR-1011, shareOut); the pre-merge snapshot in
 *      the batch folder is kept as a record only;
 *   2. every source the batch created is deleted. They are found by their provenance
 *      `importBatchId` as well as by the batch record's `createdSourceIds` and the journal (R45),
 *      so a source created just before a crash is found too. Before that, a profile-capture batch's post ids whose
 *      sources go are taken out of the profile's `profile.json` (`knownPostIds`, `knownPosts`) and `archive.txt`
 *      (R44, FR-1190); a post whose source the user had already deleted stays known, so it is not captured again;
 *   3. the collections and tags the batch created are deleted (deepest collections first), unless a
 *      surviving source uses them or (collections) the user added a folder inside: those are kept
 *      and reported;
 *   4. the deletion records its review decisions wrote are taken back, each once, and those an undo before this one
 *      had to leave because a source still had the item (FR-1185); the ones the batch cleared are put back;
 *   5. the batch's pending review entries are resolved, the record is marked `undone` and the
 *      undo is audited (`import.undo`).
 *
 * Every change is governed and audited. Only files inside the library are ever removed: source
 * folders (trashed through the repository) and the copies a merge added. Linked originals and the
 * user's files outside the library are never touched.
 */
import { appendLibraryEvent, clearZoteroWebVersion, deletionsMark, hasSource, holdsUnknownSource, importChange, mendFindQueue, projectCollectionsAndTags, projectReviewEntries, repoLibrary, type Repo } from "../../repo/repo.js";
import { AnnotationsUnreadableError, LibraryClosedError, NotFoundError, isLockedRefusal } from "../../repo/errors.js";
import { onClose } from "../../library.js";
import { ImportBatch, encName, type Change, type SourceFile } from "@ao/core";
import { decryptBytes, openLine, readMaybe } from "../../repo/io.js";
import { projectDataKey } from "../../repo/repo.js";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { zoteroKeysOf } from "../../repo/tombstones.js";
import type { ImportOps } from "../../repo/import-ops.js";
import { reviewCauseOf } from "../../repo/review.js";
import { linkedParticipants } from "../../repo/withdrawn.js";
import { BOOKKEEPING, PRIVATE_MODE, activeBatches, appendJournal, batchDirs, clearedTimes, findBatch, mergesOfOthers, readBatchAt, readJournal, undoneBatchIds, unsavedStops, writeBatchRecord, type BatchRecord } from "./batch.js";
import { getAt, partsAdded, revertMerge, shareOut, type MergeRecord, type SharedParts } from "./merge.js";
import { asEvidence } from "./update.js";
import { isDeepStrictEqual } from "node:util";
import { BatchRefusedError } from "./run.js";

const CREATED = new Set(["created", "needs-review", "incomplete"]);

async function readProjectRel(repo: Repo, projectId: string, rel: string): Promise<string | undefined> {
  const k = projectDataKey(repo, projectId);
  const raw = await readMaybe(join(repoLibrary(repo).root, ...(k ? encName(rel) : rel).split("/")));
  if (!raw) return undefined;
  if (!k) return raw.toString("utf8");
  return (await decryptBytes((id) => (id === k.keyId ? k.key : undefined), raw)).toString("utf8");
}

export interface UndoKept {
  /** `availability` (Z5): a source's availability changed after the batch marked it (or took its mark away); kept. */
  kind: "tag" | "collection" | "field" | "annotation" | "availability";
  /** The tag or collection id, or the field's JSON pointer ("", the whole source: a merge's parts that moved on with another merge, FR-1169). */
  id: string;
  /** For fields: the source. */
  sourceId?: string;
  reason: string;
}

export interface UndoResult {
  removedSources: number;
  revertedMerges: number;
  /**
   * Of `revertedMerges`, by what the batch had done (Z5, R224): merges restored, updates reverted (a back that also
   * updated the item among them), "gone from Zotero" marks taken off, and marks put back (a bare back undone).
   * Other changes taken back (a sort index filled in) are in `revertedMerges` only.
   */
  reverted: {
    merged: number;
    updated: number;
    unmarked: number;
    remarked: number;
    /**
     * Task Z6 (present only when not 0): sources whose conflict (a field changed in Zotero and here) this undo took off,
     * its review entry resolved "undone"; the researcher's value was never changed. An updated source that also had one
     * is counted in `updated` too.
     */
    conflicts?: number;
    /**
     * FR-467 (present only when not 0): sources whose "gone from Zotero" mark this undo replaced with the mark they had
     * before it (a deletion over a bin mark undone: the bin mark is back). Not counted in `unmarked`.
     */
    restoredMarks?: number;
  };
  /** What undo left in place because it is in use or was changed since (R61). */
  kept: UndoKept[];
  /** Z5: the Zotero library version this batch recorded was forgotten, so the next Web import is a full one. */
  libraryVersionReset?: true;
}

const UNSETTLED = new Set(["conflict", "unverified"]);

/**
 * Task Z6 (R177 c, R194): inside the undo's change of a source, the pending capture-conflict entries that list a field
 * whose conflict the undo took off, and none of whose listed fields is still in conflict or unverified in `verification`
 * (the report as the undo leaves it), are resolved "undone". No entry is left for a conflict that no longer exists.
 */
async function resolveUndoneConflicts(ops: ImportOps, sourceId: string, paths: string[], verification: Record<string, { status: string }>): Promise<void> {
  for (const en of await ops.reviewEntries()) {
    if (en.status !== "pending" || en.sourceId !== sourceId || reviewCauseOf(en)?.kind !== "capture-conflict") continue;
    const listed = Object.keys(en.fields ?? {});
    if (!listed.some((f) => paths.includes(f))) continue;
    if (listed.some((f) => UNSETTLED.has(verification[f]?.status ?? ""))) {
      // M2: an entry that still waits for another field no longer lists the one this undo took off (its reasons, which
      // name no field, are left as they are).
      const off = listed.filter((f) => paths.includes(f) && !UNSETTLED.has(verification[f]?.status ?? ""));
      if (off.length) await ops.updateReview({ ...en, fields: Object.fromEntries(Object.entries(en.fields).filter(([f]) => !off.includes(f))) });
      continue;
    }
    await ops.updateReview({ ...en, status: "resolved", resolvedAt: ops.tx.at, decision: "undone" });
  }
}


/**
 * FR-1011: inside the undo's change of a source, the pending entries about a withdrawn consent that this undo makes
 * untrue are resolved "undone": the ones the merge queued (`queued`), and those of people the source is no longer linked
 * to.
 */
async function resolveUndoneWithdrawals(ops: ImportOps, before: SourceFile, after: SourceFile, queued: string[]): Promise<void> {
  const data = ops.tx.state.data;
  const linked = linkedParticipants(data, after.source);
  const off = new Set([...linkedParticipants(data, before.source)].filter((p) => !linked.has(p)));
  if (!off.size && !queued.length) return;
  for (const en of await ops.reviewEntries()) {
    if (en.status !== "pending" || en.sourceId !== after.source.id || en.cause?.kind !== "consent-withdrawal") continue;
    const consents = en.cause.consentIds;
    const people = data.consents.filter((c) => consents.includes(c.id)).map((c) => c.participantId);
    if (!queued.includes(en.id) && !(people.some((p) => off.has(p)) && !people.some((p) => linked.has(p)))) continue;
    await ops.updateReview({ ...en, status: "resolved", resolvedAt: ops.tx.at, decision: "undone" });
  }
}

/** FR-1169: per repository, the last undo asked of each project (settled once it and every one before it have ended), and what the library's close aborts. */
const undoTurns = new WeakMap<Repo, { closed: AbortController; last: Map<string, Promise<void>> }>();

/**
 * FR-1169: the undos of one project run one after the other, each whole: of two at once, one could leave a part for the
 * other's import, which had passed it already. An undo that waits has done nothing yet: a lock of the project or the
 * library's close ends its wait at once (it is refused, as its first change would be), and it can be asked for again.
 */
async function inUndoTurn<T>(repo: Repo, projectId: string, undo: () => Promise<T>): Promise<T> {
  let turns = undoTurns.get(repo);
  if (!turns) {
    const closed = new AbortController();
    turns = { closed, last: new Map() };
    undoTurns.set(repo, turns);
    onClose(repoLibrary(repo), { drain: async () => closed.abort(new LibraryClosedError()), holdsTurn: () => false });
  }
  const { closed, last } = turns;
  const before = last.get(projectId);
  let ended!: () => void;
  const mine = new Promise<void>((r) => (ended = r));
  // Behind this one the next waits for those before it too: this one may give up its wait.
  const all = Promise.all([before, mine]).then(() => {
    if (last.get(projectId) === all) last.delete(projectId);
  });
  last.set(projectId, all);
  try {
    if (before) {
      const stop = AbortSignal.any([closed.signal, repo.lockStopOf(projectId)]);
      await new Promise<void>((go, refuse) => {
        const stopped = () => refuse(stop.reason);
        if (stop.aborted) return stopped();
        stop.addEventListener("abort", stopped, { once: true });
        void before.then(() => {
          stop.removeEventListener("abort", stopped);
          go();
        });
      });
    }
    return await undo();
  } finally {
    ended();
  }
}

export async function undoBatch(repo: Repo, projectId: string, batchId: string): Promise<UndoResult> {
  // The batch's slot is taken before anything is awaited (R63): no resume, start or second undo meanwhile.
  if (activeBatches.has(batchId)) throw new BatchRefusedError("This import is running or being undone; try again when it has stopped.", false, "running");
  activeBatches.add(batchId);
  try {
    return await inUndoTurn(repo, projectId, () => undoHeld(repo, projectId, batchId));
  } finally {
    activeBatches.delete(batchId);
  }
}

/** Which of these annotations the project's change log says were deleted (a line that cannot be read says nothing). */
async function deletedHere(repo: Repo, projectId: string, ids: string[]): Promise<Set<string>> {
  const dir = join(repoLibrary(repo).root, repo.getProject(projectId).folder, "changes");
  const k = projectDataKey(repo, projectId);
  const deleted = new Set<string>();
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (!e.isFile() || !e.name.endsWith(".jsonl")) continue;
    for (const line of (await readFile(join(dir, e.name), "utf8")).split("\n")) {
      try {
        const c = JSON.parse(k ? openLine(k.key, projectId, line) : line) as Partial<Change>;
        if (c.entity?.type === "annotation" && c.op === "delete" && ids.includes(c.entity.id)) deleted.add(c.entity.id);
      } catch {
        // empty, torn or unreadable
      }
    }
  }
  return deleted;
}

/**
 * FR-1005: highlights or notes this merge added or changed cannot be taken back while the source's cannot be read (counted,
 * without their hash, see SourceFile). The undo is refused, so that it can be asked for again: left out, they would stay for good.
 * Those in a list begun anew meanwhile can be taken back, and one deleted here is not among the unread.
 */
async function refuseUnread(repo: Repo, projectId: string, m: MergeRecord, sf: SourceFile): Promise<void> {
  if (sf.annotationCount === undefined || sf.annotationsSha256) return;
  const here = new Set(sf.annotations.map((a) => a.id));
  const away = [...(m.addedAnnotationIds ?? []), ...(m.updatedAnnotations ?? []).map((u) => u.after.id)].filter((id) => !here.has(id));
  if (!away.length) return;
  const deleted = await deletedHere(repo, projectId, away);
  if (away.some((id) => !deleted.has(id))) throw new AnnotationsUnreadableError();
}

/**
 * FR-1169: a reviewed source that was merged into another: where to, what that merge brought, and whether it was taken
 * back (`own`: by this undo). The undo of an import whose merge had itself moved on (`passedOn`) took nothing back.
 */
interface MovedOn {
  to: string;
  merge: MergeRecord;
  own: boolean;
  undone: boolean;
}

interface Moves {
  /** By the reviewed source that is gone. */
  on: Map<string, MovedOn>;
  /** Every merge of an import that was undone, with the source it went into: what is left of it there stands for others. */
  undone: Array<{ to: string; merge: MergeRecord }>;
  /** The people of each session. */
  people: Map<string, string[]>;
}

/** FR-1169: every reviewed source of the project that a decision merged into another, from the imports' journals (`dir`: the import being undone). */
async function movedOn(repo: Repo, projectId: string, dir: string): Promise<Moves> {
  const moved: Moves = { on: new Map(), undone: [], people: new Map((await repo.getFieldwork(projectId)).sessions.map((s) => [s.id, s.participantIds])) };
  for (const d of await batchDirs(repo, projectId)) {
    const rec = await readBatchAt(repo, projectId, d.name).catch((err: unknown) => {
      if (isLockedRefusal(err)) throw err;
      return undefined;
    });
    /** The source each item waited for review as: a decision's line has the item's key, and names only the source it went into. */
    const waited = new Map<string, string>();
    for (const e of await readJournal(repo, projectId, `imports/${d.name}`)) {
      if (e.outcome === "needs-review" && e.sourceId) waited.set(e.key, e.sourceId);
      if (rec?.state === "undone" && e.mergedInto && e.merge && !e.merge.left) moved.undone.push({ to: e.mergedInto, merge: e.merge });
      const from = waited.get(e.key);
      if (e.decision === "merge" && e.mergedInto && e.merge && !e.merge.left && from) {
        moved.on.set(from, { to: e.mergedInto, merge: e.merge, own: `imports/${d.name}` === dir, undone: rec?.state === "undone" && !rec.passedOn?.includes(e.mergedInto) });
      }
    }
  }
  return moved;
}

/** FR-1169: what the merge `rec` brought into `to`, and what it found there of an import undone since, which left it for this one. */
function brought(rec: MergeRecord, to: string, moved: Moves): Required<SharedParts> {
  const parts = { ...partsAdded(rec) };
  for (const o of moved.undone) {
    if (o.to !== to) continue;
    const theirs = partsAdded(o.merge);
    for (const k of Object.keys(parts) as Array<keyof SharedParts>) parts[k] = [...parts[k], ...(rec.found?.[k] ?? []).filter((id) => theirs[k].includes(id))];
  }
  return parts;
}

/** FR-1169: whether the merge `m`, of the source `to` that `rec` went into or of a later one, brought along what may be of `rec`. */
function broughtAlong(rec: MergeRecord, to: string, m: MovedOn, moved: Moves): boolean {
  const next = m.merge;
  const had = brought(rec, to, moved);
  const has = brought(next, m.to, moved);
  const both = (a: string[] | undefined, b: string[] | undefined) => !!a?.some((x) => b?.includes(x));
  return (
    // Files, highlights and notes get new ids on the way: which of them were this merge's is not recorded.
    (had.assetIds.length > 0 && has.assetIds.length > 0) ||
    (had.annotationIds.length + (rec.updatedAnnotations?.length ?? 0) > 0 && has.annotationIds.length > 0) ||
    both(had.deletedKeys, has.deletedKeys) ||
    both(had.tagIds, has.tagIds) ||
    both(had.collectionIds, has.collectionIds) ||
    // The people of a session are linked one by one to a source that has a session of its own.
    both([...had.participantIds, ...had.sessionIds.flatMap((s) => moved.people.get(s) ?? [])], has.participantIds) ||
    both(had.sessionIds, has.sessionIds) ||
    both(rec.addedMergedKeys, next.addedMergedKeys) ||
    rec.filled.some((f) => next.filled.some((n) => n.path === f.path && isDeepStrictEqual(n.after, f.after)))
  );
}

/** FR-1169: the merge `m` without what the source it went into no longer has: taken off there by hand, or by an undo cut short. */
function stillThere(m: MergeRecord, sf: SourceFile): MergeRecord {
  const { source } = sf;
  const unread = sf.annotationCount !== undefined && !sf.annotationsSha256; // which highlights are left cannot be told
  const has: Record<keyof SharedParts, (id: string) => boolean> = {
    assetIds: (id) => sf.assets.some((a) => a.id === id),
    annotationIds: (id) => unread || sf.annotations.some((a) => a.id === id),
    deletedKeys: (k) => !!sf.deletedAnnotationKeys?.includes(k),
    participantIds: (id) => source.participantIds.includes(id),
    sessionIds: (id) => source.sessionId === id,
    tagIds: (id) => source.tagIds.includes(id),
    jobIds: () => true,
    reviewIds: () => true,
    collectionIds: (id) => source.collectionIds.includes(id),
  };
  // A kind of part that only a later build records is not known here, and nothing here asks for it.
  const found = m.found && (Object.fromEntries(Object.entries(m.found).filter(([k]) => k in has).map(([k, ids]) => [k, ids.filter(has[k as keyof SharedParts])])) as unknown as SharedParts);
  const { addedSessionId, ...rest } = m;
  return {
    ...rest,
    addedAssetIds: m.addedAssetIds.filter(has.assetIds),
    addedAnnotationIds: (m.addedAnnotationIds ?? []).filter(has.annotationIds),
    addedDeletedKeys: (m.addedDeletedKeys ?? []).filter(has.deletedKeys),
    addedParticipantIds: (m.addedParticipantIds ?? []).filter(has.participantIds),
    addedTagIds: (m.addedTagIds ?? []).filter(has.tagIds),
    addedCollectionIds: (m.addedCollectionIds ?? []).filter(has.collectionIds),
    ...(addedSessionId !== undefined && has.sessionIds(addedSessionId) ? { addedSessionId } : {}),
    addedMergedKeys: (m.addedMergedKeys ?? []).filter((k) => sf.mergedExternalKeys?.zotero?.includes(k)),
    filled: m.filled.filter((f) => {
      const now = getAt(source, f.path);
      return now !== undefined && !(Array.isArray(now) && !now.length); // authors taken off leave an empty list
    }),
    ...(found ? { found } : {}),
  };
}

/**
 * FR-1169: the source that holds now what the merge `rec` brought into `sourceId`, which is no longer there: followed
 * from merge to merge, each measured by `rec` itself: what the sources between had of their own is not of it.
 * Undefined when nothing of it is anywhere (the last source is asked what it still has, if it can be read), when the merge that took it on is taken back (its own undo takes away
 * all it brought), or when no journal says where it went.
 */
async function holderNow(repo: Repo, projectId: string, sourceId: string, rec: MergeRecord, moved: Moves): Promise<string | undefined> {
  let at = sourceId;
  const seen = new Set<string>();
  while (!hasSource(repo, projectId, at)) {
    const m = seen.has(at) ? undefined : moved.on.get(at);
    if (!m || m.own || m.undone) return undefined;
    const last = !hasSource(repo, projectId, m.to) ? undefined : await repo.getSource(projectId, m.to).catch((err: unknown) => {
      if (isLockedRefusal(err)) throw err;
      return undefined;
    });
    if (!broughtAlong(rec, sourceId, last ? { ...m, merge: stillThere(m.merge, last) } : m, moved)) return undefined;
    seen.add(at);
    at = m.to;
  }
  return at;
}

/**
 * FR-1185: the deletions an undo of this import could not take back yet (anything else in the record's place for them
 * counts as none), if they are in the list with this mark: one begun anew since has only later deletions.
 */
function heldOf(rec: BatchRecord, mark: string | undefined): string[][] {
  if (mark === undefined || rec.heldFrom !== mark) return [];
  const lists: unknown = rec.heldDeletions;
  return Array.isArray(lists) ? lists.filter((l): l is string[] => Array.isArray(l) && l.length > 0 && l.every((k) => typeof k === "string")) : [];
}

function withHeld(rec: BatchRecord, held: string[][], mark: string | undefined): BatchRecord {
  const { heldDeletions: _h, heldFrom: _f, ...rest } = rec;
  return held.length && mark !== undefined ? { ...rest, heldDeletions: held, heldFrom: mark } : rest;
}

/**
 * FR-1185: the undone imports that left deletions behind, and the keys that imports after a given one cleared and have
 * not put back (by the batches' numbers): what an earlier import's decision had recorded of those is gone already, and a
 * record there now is someone else's deletion. A record that cannot be read, or not be written again as it is, is left.
 */
async function deletionsOfOthers(repo: Repo, projectId: string, rec: BatchRecord, mark: string | undefined): Promise<{ left: BatchRecord[]; clearedAfter: (number: number) => Set<string> }> {
  const left: BatchRecord[] = [];
  const cleared: Array<{ number: number; keys: string[] }> = [];
  for (const d of await batchDirs(repo, projectId)) {
    const r = await readBatchAt(repo, projectId, d.name).catch((err: unknown) => {
      if (isLockedRefusal(err)) throw err;
      return undefined;
    });
    if (!r || r.id === rec.id) continue;
    if (r.state === "undone" && heldOf(r, mark).length && ImportBatch.safeParse(r).success) left.push(r);
    if (r.clearedDeletions?.length) cleared.push({ number: r.number, keys: r.clearedDeletions });
  }
  return { left, clearedAfter: (number) => new Set(cleared.flatMap((c) => (c.number > number ? c.keys : []))) };
}

/** The Zotero keys the project's sources stand for; undefined when it cannot be told: a source cannot be read, or is not here in full (FR-1067). */
async function carriedKeys(repo: Repo, projectId: string): Promise<Set<string> | undefined> {
  if (await holdsUnknownSource(repo, projectId)) return undefined;
  const carried = new Set<string>();
  for (const id of repo.listSourceIds(projectId)) {
    try {
      for (const k of zoteroKeysOf(await repo.getSource(projectId, id))) carried.add(k);
    } catch (err) {
      if (isLockedRefusal(err)) throw err;
      return undefined;
    }
  }
  return carried;
}

/** A profile's record without these posts; undefined when there is none, or it is damaged. */
function profileWithout(text: string | undefined, keys: ReadonlySet<string>): string | undefined {
  if (!text) return undefined;
  try {
    const p = JSON.parse(text) as { knownPostIds?: string[]; knownPosts?: Record<string, unknown> };
    p.knownPostIds = (p.knownPostIds ?? []).filter((id) => !keys.has(id));
    if (p.knownPosts) p.knownPosts = Object.fromEntries(Object.entries(p.knownPosts).filter(([id]) => !keys.has(id)));
    return JSON.stringify(p, null, 2);
  } catch {
    return undefined;
  }
}

async function undoHeld(repo: Repo, projectId: string, batchId: string): Promise<UndoResult> {
  const found = await findBatch(repo, projectId, batchId);
  if (!found) throw new NotFoundError("Import batch", batchId);
  let rec: BatchRecord = found;
  if (rec.state === "undone") throw new BatchRefusedError("This import has already been undone.", false, "finished");
  const projectRel = repo.getProject(projectId).folder;
  const lines = await readJournal(repo, projectId, rec.dir);
  // FR-1011: a line that notes what an undo cut short left for other imports repeats the merge's line: it is no other merge.
  const journal = lines.filter((e) => !e.merge?.left);
  const notes = lines.filter((e) => e.merge?.left);
  const kept: UndoKept[] = [];
  // What the batch created (see 2): deleted whole, with all its highlights, so their file need not be read (FR-1005).
  const created = new Set<string>(rec.createdSourceIds);
  for (const e of journal) if (e.sourceId && CREATED.has(e.outcome) && !e.mergedInto) created.add(e.sourceId);
  const goes = (sf: SourceFile): boolean => created.has(sf.source.id) || sf.source.provenance.importBatchId === batchId;

  // Before anything is taken back.
  for (const e of journal) {
    if (!e.mergedInto || !(e.merge?.addedAnnotationIds?.length || e.merge?.updatedAnnotations?.length) || !hasSource(repo, projectId, e.mergedInto)) continue;
    const sf = await repo.getSource(projectId, e.mergedInto);
    if (!goes(sf)) await refuseUnread(repo, projectId, e.merge, sf);
  }

  // 1. Merges, newest first, exactly what each one added. Z5 (R224 b): a "gone from Zotero" mark whose own batch is
  //    undone is never put back; which batches are undone is read from their records (never their journals).
  const undone = journal.some((e) => e.merge?.availability?.marks?.length) ? await undoneBatchIds(repo, projectId) : new Set<string>();
  const others = mergesOfOthers(repo, projectId, rec.dir);
  let revertedMerges = 0;
  let moved: Moves | undefined;
  const reverted: UndoResult["reverted"] = { merged: 0, updated: 0, unmarked: 0, remarked: 0 };
  for (const e of [...journal].reverse()) {
    if (!e.mergedInto || !e.merge) continue;
    // FR-1201: a line that only notes what an update found on the source brought nothing to it.
    const noteOnly = e.outcome === "unchanged" && !e.snapshot;
    if (noteOnly && !hasSource(repo, projectId, e.mergedInto)) continue; // merged into another since: nothing of this line went along
    if (!hasSource(repo, projectId, e.mergedInto)) {
      // FR-1169: merged into another source since. Which of that one's parts were this merge's cannot be told, so it is
      // left as it is, and said; undoing the import of the merge that took them there takes them away.
      moved ??= await movedOn(repo, projectId, rec.dir);
      // For the undo of an import whose merge went into this one's: this undo took nothing back there.
      if (moved.on.has(e.mergedInto) && !rec.passedOn?.includes(e.mergedInto)) rec.passedOn = [...(rec.passedOn ?? []), e.mergedInto];
      const at = await holderNow(repo, projectId, e.mergedInto, e.merge, moved);
      if (at === undefined || kept.some((k) => k.kind === "field" && k.id === "" && k.sourceId === at)) continue;
      const deleted = await repo.getSource(projectId, at).then(goes, (err: unknown) => {
        if (isLockedRefusal(err)) throw err;
        return created.has(at); // unreadable: otherwise not provably this batch's (see 2), so it stays
      });
      if (deleted) continue;
      kept.push({ kind: "field", id: "", sourceId: at, reason: "changed after the import; kept" });
      continue;
    }
    if (noteOnly) {
      // Nothing an undone import left for it, to take off or to leave for a later one: no change is opened.
      const shared = shareOut(e.merge, batchId, await others(e.mergedInto));
      if (!shared.left && Object.values(partsAdded(shared.rec)).every((ids) => ids.length === 0)) continue;
    }
    const cur = await repo.getSource(projectId, e.mergedInto);
    const p = cur.source.provenance;
    let conflictsOff = false;
    let markLeft = false;
    const changed = await importChange(
      repo,
      projectId,
      { action: "store", store: { identifiable: p.identifiable, hasLocation: false, ...(p.legal.basis ? { legalBasis: p.legal.basis } : {}) } },
      async (ops) => {
        const now = await ops.readSource(e.mergedInto!);
        if (!goes(now)) await refuseUnread(repo, projectId, e.merge!, now);
        // FR-1011: read inside the change, so a merge decided while this undo runs is seen.
        const shared = shareOut(e.merge!, batchId, await others(e.mergedInto!), now);
        const r = revertMerge(now, shared.rec, ops.tx.at, ops.tx.actor, (id) => undone.has(id), shared.left);
        for (const a of r.removed) await ops.trashAssetFile(a);
        for (const path of r.kept) kept.push({ kind: "field", id: path, sourceId: e.mergedInto!, reason: "changed after the import; kept" });
        // Z6 (R177 c): a conflict this batch raised and the undo took off: its pending capture entry is resolved
        // "undone" in this same change, once none of the fields it lists is left in conflict or unverified (an entry
        // that also lists another open field stays pending for that one). Resolved BEFORE the source is written, so
        // the write's own re-examination finds it decided and does not call it "rechecked".
        if (r.conflictsReverted.length) await resolveUndoneConflicts(ops, e.mergedInto!, r.conflictsReverted, r.next.verification);
        // One the researcher decided after the import is theirs: kept, with its evidence, and said.
        // I1 (R236 b): what they decided is said as it is — their own value kept, or Zotero's taken — by comparing the
        // field's value now with the Zotero value this batch asked about.
        for (const path of r.keptConflicts) {
          const decided = r.next.verification[path]?.status === "user-confirmed";
          const asked = e.merge!.conflicts?.find((c) => c.path === path)?.after.values?.[0]?.value;
          const tookZotero = asked !== undefined && isDeepStrictEqual(asEvidence(path, getAt(r.next.source, path)), asked);
          const reason = !decided
            ? "changed after the import; kept"
            : tookZotero
              ? "you chose Zotero's value after this import; your decision was kept"
              : "you kept your own value after this import; your decision was kept";
          kept.push({ kind: "field", id: path, sourceId: e.mergedInto!, reason });
        }
        conflictsOff = r.conflictsReverted.length > 0;
        for (const id of r.keptAnnotations) kept.push({ kind: "annotation", id, sourceId: e.mergedInto!, reason: "edited after the import; kept" });
        // Z5: an availability changed since this batch wrote it (a later batch, or the researcher) is left as it is.
        if (r.keptAvailability) kept.push({ kind: "availability", id: "/availability", sourceId: e.mergedInto!, reason: "its availability was changed after this import, so it was left as it is" });
        markLeft = r.next.source.availability.zotero !== undefined;
        if (r.changed) {
          await ops.writeSource(now, r.next);
          await resolveUndoneWithdrawals(ops, now, r.next, r.carriedStays ? [] : (shared.rec.addedReviewIds ?? []));
        }
        if (shared.left && !notes.some((n) => n.key === e.key && n.mergedInto === e.mergedInto && isDeepStrictEqual(n.merge!.left, shared.left))) {
          const { tombstoned: _t, ...line } = e;
          await appendJournal(ops.tx, projectRel, rec.dir, [{ ...line, merge: { ...e.merge!, left: shared.left } }]);
        }
        return r.changed;
      },
      { op: "import.undo.merge", entity: { type: "source", id: e.mergedInto } },
    );
    if (changed) {
      revertedMerges++;
      if (e.outcome === "merged") reverted.merged++;
      else if (e.outcome === "updated" || (e.outcome === "zotero-back" && e.contentUpdated)) reverted.updated++;
      else if (e.outcome === "zotero-gone" && markLeft) reverted.restoredMarks = (reverted.restoredMarks ?? 0) + 1;
      else if (e.outcome === "zotero-gone") reverted.unmarked++;
      else if (e.outcome === "zotero-back") reverted.remarked++;
      if (conflictsOff) reverted.conflicts = (reverted.conflicts ?? 0) + 1;
    }
  }

  // 2. Sources the batch created: by provenance, the record and the journal (R45).
  const ids = new Set<string>(created);
  for (const id of repo.listSourceIds(projectId)) {
    if (ids.has(id)) continue;
    try {
      if ((await repo.getSource(projectId, id)).source.provenance.importBatchId === batchId) ids.add(id);
    } catch {
      // unreadable: not provably this batch's
    }
  }
  const leaving = new Set([...ids].filter((id) => hasSource(repo, projectId, id)));

  // 2b. Profile capture: the posts whose sources this undo is about to delete are forgotten (R44). Before the deletions:
  //     an undo that stops after them no longer finds these sources, and their posts would count as known for good
  //     (FR-1190). One that stops in between loses nothing: a post whose source still stands is found again as there.
  if (rec.source.kind === "profile-capture") {
    const keys = new Set(journal.filter((e) => e.sourceId && leaving.has(e.sourceId)).map((e) => e.key));
    const dir = `${projectRel}/${rec.source.location.replace(/^\/+|\/+$/gu, "")}`;
    if (keys.size && rec.source.location.startsWith("profiles/") && !rec.source.location.includes("..")) {
      // A damaged file is left as it is: it must not keep the import from being undone.
      const read = (name: string) =>
        readProjectRel(repo, projectId, `${dir}/${name}`).catch((err: unknown) => {
          if (isLockedRefusal(err) || typeof (err as NodeJS.ErrnoException).errno === "number") throw err;
          return undefined;
        });
      const profile = profileWithout(await read("profile.json"), keys);
      const archiveText = await read("archive.txt");
      await repo.mutate(
        projectId,
        BOOKKEEPING,
        async (tx) => {
          const o = { encrypt: tx.encrypted, ...(tx.encrypted ? {} : { mode: PRIVATE_MODE }) };
          const name = (n: string) => `${dir}/${tx.encrypted ? encName(n) : n}`;
          if (profile !== undefined) await tx.writeFile(name("profile.json"), profile, o);
          if (archiveText !== undefined) {
            const lines = archiveText.split("\n").filter((l) => l.trim() && !keys.has(l.trim().split(/\s+/u).pop()!));
            await tx.writeFile(name("archive.txt"), lines.map((l) => `${l}\n`).join(""), o);
          }
        },
        { op: "import.undo.profile" },
      );
    }
  }

  const removed = new Set<string>();
  for (const id of leaving) {
    if (!hasSource(repo, projectId, id)) continue;
    // Not the user's deletion: no deletion record, so a later run imports the item again (R73). Its
    // pending review entries are read and resolved ("undone") inside this same change (coordinator's
    // ruling 3; fix round 2, N3: an entry queued while the undo runs is not missed).
    // The removal may write a queue entry's line: a torn last line of the queue is cut first (R503 a, R505 b).
    await mendFindQueue(repo, projectId);
    await importChange(repo, projectId, { action: "delete" }, (ops) => ops.deleteSource(id, { undo: true }), { op: "source.delete", entity: { type: "source", id } });
    removed.add(id);
  }
  const removedSources = removed.size;

  // 3. Collections (deepest first: they were created parents first) and tags, unless still in use.
  if (rec.createdCollectionIds.length || rec.createdTagIds.length) {
    const usedCollections = new Set<string>();
    const usedTags = new Set<string>();
    /** Nothing the import made is known to be free: a source that may use it cannot be read, or is not here in full. */
    const keepAll = () => {
      rec.createdCollectionIds.forEach((c) => usedCollections.add(c));
      rec.createdTagIds.forEach((t) => usedTags.add(t));
    };
    for (const id of repo.listSourceIds(projectId)) {
      try {
        const s = (await repo.getSource(projectId, id)).source;
        s.collectionIds.forEach((c) => usedCollections.add(c));
        s.tagIds.forEach((t) => usedTags.add(t));
      } catch {
        // unreadable: cannot tell, so nothing it might use is removed below
        keepAll();
      }
    }
    // FR-1067: nor when Sources/ holds a folder the project does not know as a source (its record damaged, or not here yet
    // in a folder that a sync program fills).
    if (await holdsUnknownSource(repo, projectId)) keepAll();
    for (const id of [...rec.createdCollectionIds].reverse()) {
      const { collections } = await projectCollectionsAndTags(repo, projectId);
      if (!collections.some((c) => c.id === id)) continue;
      if (usedCollections.has(id)) {
        kept.push({ kind: "collection", id, reason: "a source outside the import is in it; kept" });
        continue;
      }
      const children = collections.filter((c) => c.parentId === id);
      if (children.length) {
        const ours = children.every((c) => rec.createdCollectionIds.includes(c.id));
        kept.push({ kind: "collection", id, reason: ours ? "contains a collection that is still in use; kept" : "it holds a collection added after the import; kept" });
        continue;
      }
      await repo.deleteCollection(projectId, id);
    }
    const tagsToDelete: string[] = [];
    for (const t of rec.createdTagIds) {
      if (usedTags.has(t)) kept.push({ kind: "tag", id: t, reason: "a source outside the import has it; kept" });
      else tagsToDelete.push(t);
    }
    if (tagsToDelete.length) {
      await importChange(repo, projectId, BOOKKEEPING, async (ops) => {
        await ops.deleteTags(tagsToDelete, []);
      }, { op: "import.undo.tags" });
    }
  }

  // 3b. Deletion records (R74 I3): those the batch's review decisions wrote come off; those its
  //     includeDeleted run cleared go back.
  //     Each review deletion is taken back once (another deletion that recorded the same key keeps
  //     it, R77), and never for a key a surviving source still carries (zoteroKey or merged keys): that one
  //     stays noted in the record (`heldDeletions`), and the undo that removes the last source with it takes it
  //     back, whichever import's that is (FR-1185).
  //     Once: the same change notes it in the records, so an undo that stops after it and is run again takes back
  //     only what decisions recorded since (FR-1169).
  const decided = journal.flatMap((e) => (e.tombstoned?.length ? [e.tombstoned] : []));
  const mark = await deletionsMark(repo, projectId);
  const written = [...heldOf(rec, mark), ...decided.slice(rec.releasedDeletions ?? 0)];
  const cleared = rec.clearedDeletions ?? [];
  const times = clearedTimes(rec);
  const elsewhere = await deletionsOfOthers(repo, projectId, rec, mark);
  if (written.length || cleared.length || elsewhere.left.length) {
    const carried = await carriedKeys(repo, projectId);
    /** What can be taken back now of an import's deletions, and what must wait (`since`: cleared by a later import: nothing is there to take back). */
    const share = (lists: string[][], since: ReadonlySet<string>) => {
      const waits = (k: string) => !carried || carried.has(k) || since.has(k);
      return { go: lists.map((l) => l.filter((k) => !waits(k))), stay: lists.map((l) => l.filter(waits)).filter((l) => l.length) };
    };
    const own = share(written, elsewhere.clearedAfter(rec.number));
    // Of a key cleared before its number was kept only one deletion goes back, and it may be the person's own: what
    // earlier imports still hold of it is let go without taking it back.
    const unsure = new Set(cleared.filter((k) => !times.has(k)));
    const left = elsewhere.left.flatMap((r) => {
      const held = heldOf(r, mark);
      const sure = r.number < rec.number ? held.map((l) => l.filter((k) => !unsure.has(k))) : held;
      const o = { rec: r, ...share(sure, elsewhere.clearedAfter(r.number)) };
      return o.go.some((l) => l.length) || !isDeepStrictEqual(sure, held) ? [o] : [];
    });
    if (written.length || cleared.length || left.length) {
      const { clearedDeletions: _c, clearedCounts: _n, ...noted } = withHeld({ ...rec, releasedDeletions: decided.length }, own.stay, mark);
      await importChange(
        repo,
        projectId,
        BOOKKEEPING,
        async (ops) => {
          for (const keys of own.go) await ops.releaseDeletions(keys, new Set());
          if (cleared.length) await ops.addDeletions(cleared, times);
          for (const o of left) {
            for (const keys of o.go) await ops.releaseDeletions(keys, new Set());
            await writeBatchRecord(ops.tx, projectRel, withHeld(o.rec, o.stay, mark));
          }
          await writeBatchRecord(ops.tx, projectRel, noted);
        },
        { op: "import.undo.deleted-records" },
      );
      rec = noted;
    }
  }

  // 4. Zotero Web (Z5, R206 4): a batch that recorded the library's version had it forgotten, so the next run is a
  //    full one and brings back what this undo took away. Before the record says undone: an undo that stops in
  //    between is done again, and forgetting twice changes nothing.
  let libraryVersionReset = false;
  if (rec.source.kind === "zotero-web" && rec.recordedLibraryVersion !== undefined && /^(user|group):\d{1,12}$/u.test(rec.source.location)) {
    await clearZoteroWebVersion(repo, projectId, rec.source.location);
    libraryVersionReset = true;
  }

  // 5. Review entries, the record, the audit log.
  const pending = (await projectReviewEntries(repo, projectId)).filter((e) => e.status === "pending" && (e.batchId === batchId || (e.sourceId && removed.has(e.sourceId))));
  rec.state = "undone";
  await importChange(
    repo,
    projectId,
    BOOKKEEPING,
    async (ops) => {
      for (const e of pending) await ops.updateReview({ ...e, status: "resolved", resolvedAt: ops.tx.at, decision: "undone" });
      await writeBatchRecord(ops.tx, projectRel, rec);
    },
    { op: "import.undo.record" },
  );
  // FR-701 (iii): the record is saved (undone): a stopping note kept because it once could not be is no longer the news.
  unsavedStops.delete(batchId);
  await appendLibraryEvent(repo, projectId, "import.undo", {
    batchId,
    number: rec.number,
    kind: rec.source.kind,
    removedSources,
    revertedMerges,
    kept: kept.length,
    ...(libraryVersionReset ? { libraryVersionReset } : {}),
  });
  return { removedSources, revertedMerges, reverted, kept, ...(libraryVersionReset ? { libraryVersionReset: true as const } : {}) };
}
