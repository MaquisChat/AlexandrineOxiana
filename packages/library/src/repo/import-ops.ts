/**
 * Package-internal operations for Bulk Import (Task 23): a governed change whose body can read,
 * write and delete sources, copy files in as further originals, and update review entries, all in
 * one transaction (R26: txn marker, change log, audit). Nothing here is part of the public Repo API.
 */
import { isDeepStrictEqual } from "node:util";
import { Asset, SourceFile, derivedFileName, encName, newId, originalFileName, sanitizeSegment, withCollisionSuffix } from "@ao/core";
import { refuseUnknownTags } from "./collections.js";
import { NotFoundError } from "./errors.js";
import { decryptBytes, foldName, mimeFor, readMaybe, takenNames } from "./io.js";
import { runMutation, type MutateRequest, type RefuseHook, type Tx } from "./mutate.js";
import { readFullData, writeProjectData } from "./projects.js";
import { appendReviewEntry, appendReviewUpdate, queueUnlistedConflicts, readReviewEntries, resolveSettledCaptureEntries, type ReviewEntry, type ReviewInput } from "./review.js";
import { deleteSourceInTx, fileMode, readSourceFile, writeSourceFile } from "./sources.js";
import { flagIfWithdrawn } from "./withdrawn.js";
import { addDeletions, clearDeletions, releaseDeletions, resetDeletions } from "./tombstones.js";
import type { RepoCore } from "./state.js";

export interface ImportOps {
  readonly tx: Tx;
  /** The source as stored now (within this change: as last written by it). */
  readSource(id: string): Promise<SourceFile>;
  /** Writes the source file (recorded in the change log and indexed after commit). */
  writeSource(before: SourceFile | null, sf: SourceFile): Promise<void>;
  /** Deletes a source (a deletion record is kept for incrementally imported ones, R73; `undo`: none); returns the keys newly recorded. */
  deleteSource(id: string, opts?: { undo?: boolean; keepReview?: string; reviewEntries?: boolean }): Promise<{ sf: SourceFile; tombstoned: string[] }>;
  /** Clears the deletion records of these Zotero item keys (R73); returns those that were recorded, each with how many deletions had recorded it. */
  clearDeletions(zoteroKeys: string[]): Promise<Array<[key: string, times: number]>>;
  /** Records these Zotero item keys as deleted here (undo puts back what it cleared, R74 I3), as often as `times` says (absent: once); returns those newly recorded. */
  addDeletions(zoteroKeys: string[], times?: ReadonlyMap<string, number>): Promise<string[]>;
  /** Undo (R77): takes back one deletion each for these keys, except those a surviving source carries. */
  releaseDeletions(zoteroKeys: string[], keep: ReadonlySet<string>): Promise<void>;
  /** resetDeletedRecords (R74 I2): sets an unreadable record aside and clears the warning. */
  resetDeletions(): Promise<boolean>;
  /** Copies a file into the source's `original/` folder as a further original; returns the asset (not yet written to the source). */
  copyOriginal(sf: SourceFile, input: { fromPath: string; kind: string; ext: string; mime?: string; label: string; fromEncrypted?: boolean; noFollow?: boolean }): Promise<Asset>;
  /**
   * FR-1011: copies the derived file `from` of another source of this project into `sf`'s `derived/` folder, under a name
   * of this source and with the derivation given; returns the asset with the id given (not yet written to the source).
   */
  copyDerived(sf: SourceFile, from: Asset, as: { id: string; derivation?: Asset["derivation"] }): Promise<Asset>;
  /** FR-1011: those of these tags a source may be given now (by the rule every write of a source is held to). */
  assignableTags(ids: readonly string[]): Promise<string[]>;
  /** Trashes one asset's file (a copied file inside the source folder; never a linked original). */
  trashAssetFile(a: Asset): Promise<void>;
  reviewEntries(): Promise<ReviewEntry[]>;
  appendReview(input: ReviewInput): Promise<ReviewEntry>;
  updateReview(entry: ReviewEntry): Promise<void>;
  /** Removes project tags (and their use on the given sources), in one write of project.json. */
  deleteTags(tagIds: string[], sourceIds: Iterable<string>): Promise<string[]>;
  /** Reads a project file written by this repo (decrypted when the project is encrypted). */
  readText(rel: string): Promise<string | null>;
  /**
   * For a decision that leaves a source in place without writing it (a plain accept): every field of
   * its stored report in conflict is listed in a pending capture entry, in this change (R194).
   */
  keepConflictsListed(sourceId: string): Promise<void>;
}

export function runImportChange<T>(
  core: RepoCore,
  projectId: string,
  reqs: MutateRequest | MutateRequest[],
  fn: (ops: ImportOps) => Promise<T>,
  /** `auditDetails`: more details for the allow audit event (counts, kinds and ids only, R177; e.g. Z5's `marked`). */
  opts: { op: string; entity?: { type: "source" | "project" | "asset"; id: string }; refuse?: RefuseHook; auditDetails?: Record<string, unknown> },
): Promise<T> {
  core.assertWritable();
  /** Capture entries resolved by this change, because a write gave an existing source a new report (R176 1). */
  const resolved: string[] = [];
  /** Fields an existing source's new report put newly in conflict, queued by this change (R190 a). */
  const queued: Array<{ entry: string; fields: string[] }> = [];
  return runMutation(
    core,
    projectId,
    reqs,
    async (tx) => {
      const st = tx.state;
      const ops: ImportOps = {
        tx,
        readSource: (id) => readSourceFile(core, st, id),
        async writeSource(before, sf) {
          const parsed = SourceFile.parse(sf);
          // No import write (bulk run, merge, review edit) may add a workspace tag being deleted (41a N2).
          await refuseUnknownTags(core, st, before?.source.tagIds ?? [], parsed.source.tagIds);
          const written = await writeSourceFile(core, tx, parsed);
          tx.record("source", parsed.source.id, before?.source ?? null, parsed.source);
          // New links to a participant whose consent was withdrawn: queued for review (R117 I1).
          await flagIfWithdrawn(core, tx, st.data, parsed.source.id, parsed.source, before?.source);
          const old = new Map((before?.assets ?? []).map((a) => [a.id, a]));
          for (const a of parsed.assets) if (!old.has(a.id)) tx.record("asset", a.id, null, a);
          const now = new Set(parsed.assets.map((a) => a.id));
          for (const a of before?.assets ?? []) if (!now.has(a.id)) tx.record("asset", a.id, a, null);
          const oldAnn = new Set((before?.annotations ?? []).map((a) => a.id));
          const kept = new Set(written.annotations.map((a) => a.id)); // one the file already held under its key is not (FR-1005)
          for (const a of parsed.annotations) if (!oldAnn.has(a.id) && kept.has(a.id)) tx.record("annotation", a.id, null, a);
          const nowAnn = new Set(parsed.annotations.map((a) => a.id));
          for (const a of before?.annotations ?? []) if (!nowAnn.has(a.id)) tx.record("annotation", a.id, a, null);
          if (!st.sources.has(parsed.source.id)) tx.onCommit(() => st.sources.set(parsed.source.id, parsed.source.folder));
          // An existing source written with its report: every field in conflict is listed in a pending
          // capture entry, whether or not the report changed (R193 b, R194), and first, so an entry it
          // extends is not resolved under it. A new source has none yet (its creation queued its own).
          if (before) queued.push(...(await queueUnlistedConflicts(core, tx, parsed)));
          // Given a new report (a review decision's fields): its capture entries are re-examined (R176 1).
          if (before && !isDeepStrictEqual(before.verification, parsed.verification)) {
            resolved.push(...(await resolveSettledCaptureEntries(core, tx, parsed, "recheck")));
          }
          tx.index((sink) => sink.indexSource(written));
        },
        deleteSource: (id, o) => deleteSourceInTx(core, tx, id, o),
        clearDeletions: (keys) => clearDeletions(core, tx, keys),
        addDeletions: (keys, times) => addDeletions(core, tx, keys, times),
        releaseDeletions: (keys, keep) => releaseDeletions(core, tx, keys, keep),
        resetDeletions: () => resetDeletions(core, tx),
        async copyOriginal(sf, input) {
          const folder = sf.source.folder;
          const folderName = folder.slice(folder.lastIndexOf("/") + 1);
          const sourceName = folderName.replace(/\s*\[[^\]]*\](?: \(\d+\))?\s*$/, "");
          const ext = input.ext.replace(/^\.+/, "").toLowerCase();
          let name = originalFileName(`${sourceName} - ${input.label}`, ext);
          if (tx.encrypted) name = encName(name);
          const dir = `${folder}/original`;
          await tx.mkdir(dir);
          const taken = await takenNames(core.root, dir, sf.assets);
          name = withCollisionSuffix(name, (n) => taken.has(foldName(n)));
          const rel = `${dir}/${name}`;
          if (input.fromEncrypted && !tx.encrypted) throw new TypeError("an encrypted input file needs an encrypted project");
          const { sha256, bytes } = await tx.copyFile(input.fromPath, rel, {
            encrypt: tx.encrypted,
            mode: fileMode(core, st, sf.source.provenance.identifiable),
            ...(input.fromEncrypted ? { sourceEncrypted: true } : {}),
            ...(input.noFollow ? { noFollow: true } : {}),
          });
          return Asset.parse({
            id: newId(),
            sourceId: sf.source.id,
            role: "original",
            kind: input.kind,
            path: rel,
            encrypted: tx.encrypted,
            sha256,
            bytes,
            mime: input.mime ?? mimeFor(ext),
          });
        },
        async copyDerived(sf, from, as) {
          const folder = sf.source.folder;
          const folderName = folder.slice(folder.lastIndexOf("/") + 1);
          const oldName = from.path.slice(from.path.lastIndexOf("/") + 1).replace(/\.enc$/u, "");
          // The name's own part between the kind and the time (the language and the tool) is kept as it is.
          const kind = ` - ${sanitizeSegment(from.kind, 40)} - `;
          const at = oldName.lastIndexOf(kind);
          const end = oldName.lastIndexOf(" - modified ");
          const made = from.derivation ? new Date(from.derivation.at) : tx.now;
          let name = derivedFileName({
            sourceName: folderName.replace(/\s*\[[^\]]*\](?: \(\d+\))?\s*$/, ""),
            kind: from.kind,
            tool: at >= 0 && end > at + kind.length ? oldName.slice(at + kind.length, end) : (from.derivation?.provider ?? from.kind),
            modified: Number.isNaN(made.getTime()) ? tx.now : made,
            ext: oldName.includes(".") ? oldName.slice(oldName.lastIndexOf(".") + 1) : "bin",
            tz: core.zoneOf(st.project),
          });
          if (tx.encrypted) name = encName(name);
          const dir = `${folder}/derived`;
          await tx.mkdir(dir);
          const taken = await takenNames(core.root, dir, sf.assets);
          name = withCollisionSuffix(name, (n) => taken.has(foldName(n)));
          const rel = `${dir}/${name}`;
          const { sha256, bytes } = await tx.copyFile(core.abs(from.path), rel, {
            encrypt: tx.encrypted,
            mode: fileMode(core, st, sf.source.provenance.identifiable),
            ...(from.encrypted ? { sourceEncrypted: true } : {}),
          });
          const { derivation: _d, ...rest } = from;
          return Asset.parse({ ...rest, id: as.id, sourceId: sf.source.id, path: rel, encrypted: tx.encrypted, sha256, bytes, ...(as.derivation ? { derivation: as.derivation } : {}) });
        },
        async assignableTags(ids) {
          const out: string[] = [];
          for (const t of ids) {
            try {
              await refuseUnknownTags(core, st, [], [t]);
              out.push(t);
            } catch (err) {
              if (!(err instanceof NotFoundError)) throw err;
            }
          }
          return out;
        },
        async trashAssetFile(a) {
          if (a.linked) return; // a linked original is the user's own file: never touched
          if (await tx.exists(a.path)) await tx.trash(a.path);
        },
        reviewEntries: () => readReviewEntries(core, st),
        appendReview: (input) => appendReviewEntry(core, tx, input),
        updateReview: (entry) => appendReviewUpdate(core, tx, entry),
        async deleteTags(tagIds, sourceIds) {
          const data = await readFullData(core, st);
          const gone = data.tags.filter((t) => tagIds.includes(t.id));
          if (!gone.length) return [];
          const ids = new Set(gone.map((t) => t.id));
          for (const id of sourceIds) {
            if (!st.sources.has(id)) continue;
            const cur = await readSourceFile(core, st, id);
            if (!cur.source.tagIds.some((t) => ids.has(t))) continue;
            const sf: SourceFile = { ...cur, source: { ...cur.source, tagIds: cur.source.tagIds.filter((t) => !ids.has(t)), modifiedAt: tx.at, modifiedBy: tx.actor } };
            await ops.writeSource(cur, sf);
          }
          data.tags = data.tags.filter((t) => !ids.has(t.id));
          await writeProjectData(core, tx, data);
          for (const t of gone) tx.record("tag", t.id, t, null);
          return [...ids];
        },
        async readText(rel) {
          const raw = await readMaybe(core.abs(rel));
          if (!raw) return null;
          if (!tx.encrypted) return raw.toString("utf8");
          const { key, keyId } = tx.key();
          return (await decryptBytes((k) => (k === keyId ? key : undefined), raw)).toString("utf8");
        },
        async keepConflictsListed(sourceId) {
          queued.push(...(await queueUnlistedConflicts(core, tx, await readSourceFile(core, st, sourceId))));
        },
      };
      if (opts.entity) tx.entity(opts.entity.type, opts.entity.id);
      return fn(ops);
    },
    {
      op: opts.op,
      ...(opts.entity ? { entity: opts.entity } : {}),
      ...(opts.refuse ? { refuse: opts.refuse } : {}),
      auditDetails: () => ({ ...(opts.auditDetails ?? {}), ...(resolved.length ? { reviewResolved: { entries: [...resolved], by: "recheck" } } : {}), ...(queued.length ? { reviewQueued: [...queued] } : {}) }),
    },
  );
}

/** A source that is not in the project (any more). */
export function sourceGone(core: RepoCore, projectId: string, id: string): boolean {
  return !core.state(projectId).sources.has(id);
}

export { NotFoundError };
