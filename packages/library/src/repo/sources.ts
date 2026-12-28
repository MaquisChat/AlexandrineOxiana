/** Sources: create (capture + store), read, update, delete; source.json / source.json.enc and manifest.json. */
import { createHash } from "node:crypto";
import { existsSync, statSync, type BigIntStats } from "node:fs";
import * as fsp from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import {
  LibraryRelativePath,
  LinkedRelativePath,
  Provenance,
  Source,
  SourceDraft,
  SourceFile,
  effectivePolicy,
  encName,
  eventDayForFolderName,
  newId,
  originalFileName,
  primary,
  pseudonymize,
  shortId,
  sourceFolderName,
  withCollisionSuffix,
  Annotation,
  type Asset,
  type Availability,
  type FieldEvidence,
  type FieldVerification,
  type PendingProxy,
} from "@ao/core";
import { AnnotationsUnreadableError, GovernanceViolationError, ImmutableProvenanceError, NotFoundError } from "./errors.js";
import { hashSource } from "../fs/atomic.js";
import { SET_ASIDE, joinAnnotations, setAsideFiles } from "./joined-annotations.js";
import { decryptBytes, deepEqual, foldName, kindFor, mimeFor, namesIn, readMaybe } from "./io.js";
import { runMutation, type RefuseHook, type InternalMutateOptions, type MutateRequest, type Tx } from "./mutate.js";
import { markableComments } from "../capture/comment-original.js";
import { legalBasisFor, pastedPageBasis, type LegalChoice } from "../capture/legal-basis.js";
import { fullDataInChange, readFullData, writeProjectData } from "./projects.js";
import { assignableWorkspaceTags, refuseUnknownTags } from "./collections.js";
import { assignCodes, loadPseudonyms, participantNames, savePseudonyms } from "./pseudonyms.js";
import { flagIfWithdrawn } from "./withdrawn.js";
import { appendReviewEntry, queueUnlistedConflicts, resolveCaptureEntriesAfterEdit, resolveEntriesOfRemovedSource, resolveSettledCaptureEntries, type QueuedConflicts, type ReexaminedBy, type ReviewInput } from "./review.js";
import { mendFindQueueTail } from "../find/queue-store.js";
import { recordDeletion } from "./tombstones.js";
import type { Manifest, ManifestEntry, ProjectState, RepoCore } from "./state.js";
import { isClosed } from "../library.js";
import { SOURCE_CHANGE_UNFINISHED, SOURCE_CHANGE_UNFINISHED_READ_ONLY } from "@ao/shared";


/** Only link capture sets this. A JSON file or an import's metadata cannot opt a thread in. */
export const freshComments = Symbol("freshComments");

/** Only the app's own captures supply file labels (a saved page's date, a subtitle track), never imported metadata. */
export const pageLabel = Symbol("pageLabel");

export interface SourceInputFile {
  [pageLabel]?: string;
  [freshComments]?: true;
  path: string;
  role: "original";
  handling: "copy" | "link";
  /** Asset kind (default: from the extension), e.g. "platform-metadata" or "thumbnail". */
  kind?: string;
  /** The file is already in this project's encrypted format (e.g. a media worker output). Copy only. */
  encrypted?: boolean;
  /** Stored file extension, e.g. from the sniffed type (default: the path's extension). */
  ext?: string;
  /** MIME type, e.g. the sniffed one (default: from the extension). */
  mime?: string;
  metadata?: Asset["metadata"];
  /** Copy without following a symbolic link at `path` (Bulk Import passes checked real paths, R70). */
  noFollow?: boolean;
}

/** Package-internal. Resolve defaults in the write queue. Only the extension may borrow a basis. */
export const browserCaptureDefaults = Symbol("browserCaptureDefaults");

export interface CreateSourceOptions {
  [browserCaptureDefaults]?: { stop: AbortSignal; borrowed?: boolean };
  provenance: Provenance;
  fieldEvidence?: FieldEvidence[];
  verification?: Record<string, FieldVerification>;
  availability?: Availability;
  /** A file being stored carries location data (e.g. GPS in a photo): location governance applies (R54a). */
  hasLocation?: boolean;
  /** FR-787: `hasLocation` only because the file's details could not be read (a refusal says so). */
  locationUnread?: boolean;
  /** Also queue the new source for review (written to `review/pending.jsonl` in the same change, R31). */
  reviewItem?: Omit<ReviewInput, "sourceId">;
  /**
   * Package-internal (Bulk Import, R72): annotations stored with the new source (in source.json,
   * sealed in encrypted projects), given its id, its stored assets (in the order of `files`) and the
   * actor (the author of annotations whose source names none).
   */
  annotations?: (sourceId: string, assets: Asset[], actor: string) => Annotation[];
  /**
   * Package-internal: when the citation key is generated (the draft has none), this turns it into
   * one not yet used in the project (e.g. by appending a, b, c …).
   */
  uniqueCitationKey?: (generated: string) => string;
  /**
   * Package-internal (device import, R83): pairs of `files` indexes stored as one Live Photo (the
   * still and the video): each asset's `metadata.pairedAssetId` names the other.
   */
  pairedFiles?: Array<[number, number]>;
  /**
   * Package-internal (R83): viewing proxies to queue for the stored originals, given those assets
   * (in the order of `files`); written to source.json in the same change (R31).
   */
  pendingProxies?: (assets: Asset[]) => PendingProxy[];
}

export type SourcePatch = Partial<Omit<Source, "id">>;

/** Package-internal: more writes in the same change, after the new source is written (e.g. an import journal line). */
export type CreateInTx = (tx: Tx, sf: SourceFile) => Promise<void>;

/** Types whose folder name starts with the full date rather than the year (spec 4.1 examples). */
const FULL_DATE_TYPES = new Set([
  "social-post", "video", "audio", "image", "webpage", "field-photo", "field-video", "field-recording", "interview",
]);

export const UNENCRYPTED_IDENTIFIABLE_MODE = 0o600;

/** POSIX mode for an unencrypted file belonging to an identifiable source (R19). */
export function fileMode(core: RepoCore, st: ProjectState, identifiable: boolean): number | undefined {
  return identifiable && !core.encrypted(st) ? UNENCRYPTED_IDENTIFIABLE_MODE : undefined;
}

/** The store request for writing data that belongs to a source. */
export function storeRequest(p: Provenance, hasLocation = false, locationUnread = false): MutateRequest {
  return {
    action: "store",
    store: { identifiable: p.identifiable, hasLocation, ...(hasLocation && locationUnread ? { locationUnread: true } : {}), ...(p.legal.basis ? { legalBasis: p.legal.basis } : {}) },
  };
}

export function sourceFolderOf(st: ProjectState, id: string): string {
  const folder = st.sources.get(id);
  if (!folder) throw new NotFoundError("Source", id);
  return folder;
}

/**
 * Provenance never changes after creation (R76), by any route: every write of a source file comes
 * through writeSourceFile, which compares the provenance with the one stored (as it is now, within
 * this change too) and refuses a difference with ImmutableProvenanceError. A new source has none
 * stored yet. Returns the source.json it compared with, as stored.
 */
async function assertProvenanceUnchanged(core: RepoCore, tx: Tx, sf: SourceFile): Promise<SourceFile | undefined> {
  const folder = sf.source.folder;
  const raw = await readMaybe(core.abs(tx.encrypted ? `${folder}/source.json.enc` : `${folder}/source.json`));
  if (!raw) return undefined;
  let text: string;
  if (tx.encrypted) {
    const { key, keyId } = tx.key();
    text = (await decryptBytes((k) => (k === keyId ? key : undefined), raw)).toString("utf8");
  } else text = raw.toString("utf8");
  const stored = SourceFile.parse(JSON.parse(text));
  if (stored.source.id !== sf.source.id) throw new TypeError("source folder belongs to another source");
  if (!deepEqual(stored.source.provenance, sf.source.provenance)) throw new ImmutableProvenanceError();
  return stored;
}

/** The annotations file of a source folder (R74 I4). */
const annotationsRel = (folder: string, encrypted: boolean) => `${folder}/${encrypted ? "annotations.json.enc" : "annotations.json"}`;

/** An annotation-file problem a read found, to be recorded once confirmed (R77). */
type AnnotationProblem = { file: string; kind: "annotations-unreadable" | "annotations-hash-mismatch"; detail: string };

export async function readSourceFile(core: RepoCore, st: ProjectState, id: string): Promise<SourceFile> {
  let read = await readSourcePair(core, st, id);
  // A source whose change did not finish and could not be undone (its folder named by a pending marker) is read as
  // it is, with the true thing said, never as changed outside the app; nothing there to confirm (R473 I1).
  if (unfinishedHere(core, st, sourceFolderOf(st, id))) return read.sf;
  if (!read.problem) return read.sf;
  // Inside a turn no write is in progress: the problem is recorded as found. A change goes on from what is read here,
  // so annotations that could not be read are asked for once more first (FR-1005).
  if (core.holdsTurn()) {
    if (read.problem.kind === "annotations-unreadable") read = await readSourcePair(core, st, id);
    if (read.problem) recordProblem(core, st, read.problem);
    return read.sf;
  }
  // A read outside the write queue can fall between the two files a write updates (the annotations
  // file, then source.json): a problem is confirmed in the queue's turn, after any write in progress,
  // and recorded only if it is still there (D21). The read waits for that turn at most CONFIRM_WAIT_MS
  // (FR-423, R469 c): a long write (a restore) holds the queue for its whole length. If the turn has
  // not come by then, the read answers without the warning (nothing unconfirmed is reported) and the
  // confirmation goes on in the queue, recording the warning when its turn comes.
  const confirmed = await withinConfirmWait(confirmProblem(core, st, id));
  return confirmed === undefined ? read.sf : confirmed.sf;
}

/** How long a read waits for the write queue's turn to confirm a problem it found (FR-423, R469 c). */
export const CONFIRM_WAIT_MS = 2_000;

/** Test seam (R47): `onRun` is called when a confirmation runs in its turn, only while NODE_ENV is "test". */
export const confirmationSeams: { onRun?: (sourceId: string) => void } = {};

/** The confirmations waiting for their turn, per repository, by project and source: one per source at a time. */
const confirmations = new WeakMap<RepoCore, Map<string, Promise<{ sf: SourceFile; problem?: AnnotationProblem } | undefined>>>();

/**
 * One confirmation of a source's annotation problem, in the write queue's turn: the pair read again there, and a
 * problem still there recorded there. It ends, recording nothing, when by its turn the library was closed (as a
 * move closes it), the project is no longer this one, or a lock was asked since it was made (the key may be gone:
 * reading then refuses, which also records nothing). A refusal reaches the readers still waiting for it, as before;
 * with none waiting it ends as `undefined`, and the confirmation always has a handler: never an unhandled rejection.
 */
function confirmProblem(core: RepoCore, st: ProjectState, id: string): Promise<{ sf: SourceFile; problem?: AnnotationProblem } | undefined> {
  let mine = confirmations.get(core);
  if (!mine) confirmations.set(core, (mine = new Map()));
  const key = `${st.project.id}\0${id}`;
  const waiting = mine.get(key);
  if (waiting) return waiting;
  const asks = core.lockAsks.get(st.project.id) ?? 0;
  const run = core
    .serial(async () => {
      if (confirmationSeams.onRun && process.env.NODE_ENV === "test") confirmationSeams.onRun(id);
      if (isClosed(core.library) || core.projects.get(st.project.id) !== st || (core.lockAsks.get(st.project.id) ?? 0) !== asks) return undefined;
      const again = await readSourcePair(core, st, id);
      if (!unfinishedHere(core, st, sourceFolderOf(st, id)) && again.problem) recordProblem(core, st, again.problem);
      return again;
    })
    .catch((err: unknown) => {
      // A lock (the key gone), or the source deleted meanwhile: nothing to record. A refusal while a reader still
      // waits reaches that reader, as before.
      if (waitingReaders.get(run) ?? 0) throw err;
      return undefined;
    })
    .finally(() => mine.delete(key));
  run.catch(() => {});
  mine.set(key, run);
  return run;
}

/** Readers still waiting for a confirmation (within their bound). */
const waitingReaders = new WeakMap<Promise<unknown>, number>();

/** The confirmation's outcome, or `undefined` when it has not come within CONFIRM_WAIT_MS. */
async function withinConfirmWait<T>(p: Promise<T>): Promise<T | undefined> {
  waitingReaders.set(p, (waitingReaders.get(p) ?? 0) + 1);
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([p, new Promise<undefined>((r) => (timer = setTimeout(() => r(undefined), CONFIRM_WAIT_MS)))]);
  } finally {
    clearTimeout(timer);
    waitingReaders.set(p, (waitingReaders.get(p) ?? 1) - 1);
  }
}

/** Records a confirmed problem of a source no pending marker names (those are said by `unfinishedHere`). */
function recordProblem(core: RepoCore, st: ProjectState, problem: AnnotationProblem): void {
  annotationWarning(core, st, problem.file, problem.kind, problem.detail);
}

/**
 * R473 I1 (replacing FR-425's project-wide silence): whether a marker of this project that is not finished or rolled
 * back yet names a path in this source folder. Those files may be the change's own leftovers, so they are not called
 * changed outside the app; instead the true thing is said, once per source, for as long as the roll-back waits: it
 * is done at the next open for changes (R26), which also records a file someone changed meanwhile. Every other
 * source of the project keeps its outside-change warning.
 */
function unfinishedHere(core: RepoCore, st: ProjectState, folder: string): boolean {
  if (![...(st.unfinished ?? [])].some((p) => p === folder || p.startsWith(`${folder}/`))) return false;
  const readOnly = core.library.mode !== "read-write" || core.noHeal;
  const kind = readOnly ? "source-change-unfinished-read-only" : "source-change-unfinished";
  if (!core.integrityWarnings.some((w) => w.kind === kind && w.file === folder)) {
    core.integrityWarnings.push({ projectId: st.project.id, kind, detail: readOnly ? SOURCE_CHANGE_UNFINISHED_READ_ONLY : SOURCE_CHANGE_UNFINISHED, file: folder });
  }
  return true;
}

/** Reads source.json and its annotations file; a problem with the pair is returned, not recorded. */
async function readSourcePair(core: RepoCore, st: ProjectState, id: string): Promise<{ sf: SourceFile; problem?: AnnotationProblem }> {
  const folder = sourceFolderOf(st, id);
  const encrypted = core.encrypted(st);
  const read = async (rel: string): Promise<string | null> => {
    const raw = await readMaybe(core.abs(rel));
    if (!raw) return null;
    if (!encrypted) return raw.toString("utf8");
    const { key, keyId } = core.key(st);
    return (await decryptBytes((k) => (k === keyId ? key : undefined), raw)).toString("utf8");
  };
  const text = await read(encrypted ? `${folder}/source.json.enc` : `${folder}/source.json`);
  if (text === null) throw new NotFoundError("Source", id);
  const sf = SourceFile.parse(JSON.parse(text));
  // Annotations in their own file; a source.json from before keeps them inline (moved on its next
  // write). A missing or damaged file never makes the source unreadable (R77): no annotations,
  // and an integrity warning; a file whose hash differs from the recorded one is read, with a warning.
  // FR-1005: the count stays in the source given, and the hash only when the annotations were read (see SourceFile).
  // Those the record holds beside the count (a list begun anew) are given too, joined with the file's once it is there.
  // A set-aside file says the same where the record has lost its count (earlier versions dropped it), or where every one
  // of the list begun anew was deleted again.
  let problem: AnnotationProblem | undefined;
  const inside = sf.annotations;
  const deleted = sf.deletedAnnotationKeys ?? [];
  const counted = !!sf.annotationCount;
  const aside = (!counted || (!inside.length && deleted.length > 0)) && (await setAsideFiles(core.abs(folder))).length > 0;
  if (counted || aside) {
    const rel = annotationsRel(folder, encrypted);
    let missing = false;
    try {
      const anns = await read(rel);
      missing = anns === null;
      if (anns === null) throw new Error("missing");
      const held = Annotation.array().parse(JSON.parse(anns));
      sf.annotations = inside.length || aside ? joinAnnotations(held, inside, inside, deleted, true) : held;
      if (!counted) sf.annotationCount = held.length;
      const sha = createHash("sha256").update(anns).digest("hex");
      if (sf.annotationsSha256 && sha !== sf.annotationsSha256) {
        problem = { file: rel, kind: "annotations-hash-mismatch", detail: "The annotations file of a source was changed outside the app; it was read as it is." };
      }
      sf.annotationsSha256 ??= sha;
    } catch {
      sf.annotations = inside;
      delete sf.annotationsSha256;
      if (!counted) sf.annotationCount = 0; // some, nobody knows how many (see SourceFile)
      if (counted || !missing) problem = { file: rel, kind: "annotations-unreadable", detail: "The annotations file of a source is missing or damaged; the source is shown without annotations." };
    }
  }
  return problem ? { sf, problem } : { sf };
}

/** Records an annotation-file integrity warning once per file (R77). */
function annotationWarning(core: RepoCore, st: ProjectState, file: string, kind: "annotations-unreadable" | "annotations-hash-mismatch", detail: string): void {
  if (core.integrityWarnings.some((w) => w.kind === kind && w.file === file)) return;
  core.integrityWarnings.push({ projectId: st.project.id, kind, detail, file });
}

/** The annotations file as it is on disk now: missing, unreadable (cannot be decrypted or parsed), or its hash and what it holds. */
async function annotationsOnDisk(core: RepoCore, tx: Tx, rel: string): Promise<{ status: "missing" | "unreadable" } | { status: "ok"; sha: string; held: Annotation[] }> {
  const raw = await readMaybe(core.abs(rel));
  if (!raw) return { status: "missing" };
  try {
    let text: string;
    if (tx.encrypted) {
      const { key, keyId } = tx.key();
      text = (await decryptBytes((k) => (k === keyId ? key : undefined), raw)).toString("utf8");
    } else text = raw.toString("utf8");
    const held = Annotation.array().parse(JSON.parse(text));
    return { status: "ok", sha: createHash("sha256").update(text).digest("hex"), held };
  } catch {
    return { status: "unreadable" };
  }
}

/** A readable annotations file is there again: those set aside stay kept, under a name that says they are earlier ones (FR-1005). */
async function noteEarlier(core: RepoCore, tx: Tx, folder: string, names: string[]): Promise<void> {
  for (const n of names) {
    const to = (i: number) => `${folder}/${n.replace(SET_ASIDE, `annotations.unreadable-$1.earlier${i > 1 ? `-${i}` : ""}.json$2`)}`;
    let i = 1;
    while (await tx.exists(to(i))) i++; // a synced folder can bring the first name back
    await tx.copyFile(core.abs(`${folder}/${n}`), to(i), { mode: 0o600 });
    await tx.trash(`${folder}/${n}`);
  }
}

/** Manifest edits made earlier in the same transaction (state is only updated on commit). */
const pendingManifest = new WeakMap<Tx, Manifest>();

async function putManifest(tx: Tx, edit: (m: Manifest) => void): Promise<void> {
  const st = tx.state;
  const next = structuredClone(pendingManifest.get(tx) ?? st.manifest);
  const before = JSON.stringify(next);
  edit(next);
  if (JSON.stringify(next) === before) return;
  pendingManifest.set(tx, next);
  await tx.writeFile(`${st.rel}/manifest.json`, JSON.stringify(next, null, 2));
  tx.onCommit(() => {
    st.manifest = next;
  });
}

function manifestEntry(sf: SourceFile): ManifestEntry {
  const e: ManifestEntry = { id: sf.source.id, type: sf.source.type, folder: sf.source.folder, files: sf.assets.filter((a) => a.status !== "destroyed").map((a) => a.path) };
  if (sf.source.issued) e.issuedYear = sf.source.issued.slice(0, 4);
  return e;
}

/** Test seam (R47): runs between a source's annotations file and its source.json being written. */
let betweenSourceFiles: ((folder: string) => Promise<void>) | undefined;

/**
 * Test seam (R47): `fn` runs in every source write after the annotations file is written (or
 * removed) and before source.json is, only while NODE_ENV is "test"; `undefined` removes it.
 */
export function pauseBetweenSourceFilesForTests(fn: ((folder: string) => Promise<void>) | undefined): void {
  if (process.env.NODE_ENV !== "test") throw new Error("pauseBetweenSourceFilesForTests is only available in tests (NODE_ENV=test).");
  betweenSourceFiles = fn;
}

/**
 * Writes source.json, or source.json.enc plus the manifest entry in encrypted projects. The
 * annotations go to annotations.json(.enc) — only when they changed since they were read (their
 * hash), so an edit of the source's fields never rewrites thousands of annotations (R74 I4);
 * source.json keeps their count and hash.
 *
 * FR-1005: only a caller that read the stored annotations (it hands their hash back, see SourceFile) removes or
 * replaces them. From any other, those the record counts stay counted and their file stays, there or not; what it adds
 * is put with what the file holds, or refused while that cannot be read (AnnotationsUnreadableError; nothing is
 * written). A record from before, with its annotations inside, was read with them: what the caller removed goes. Returns the source as written, as a read would give it.
 *
 * A DAMAGED file is set aside under its own name, and then a new list may be begun. It stands in the record itself,
 * beside the count and hash of the older ones: a good copy of the file that arrives later takes no place of it, and the
 * two are joined (joinAnnotations) by the next read and the next write. A file that is only MISSING begins none. Which of
 * the two it is, the set-aside file says: once a readable file is there again, the next write gives it the name of an
 * earlier one (noteEarlier), so a file that goes missing after that is missing.
 */
export async function writeSourceFile(core: RepoCore, tx: Tx, sf: SourceFile): Promise<SourceFile> {
  const full = SourceFile.parse(sf);
  const folder = full.source.folder;
  const stored = await assertProvenanceUnchanged(core, tx, full);
  const annRel = annotationsRel(folder, tx.encrypted);
  const { annotationCount: _c, annotationsSha256: _s, ...rest } = full;
  let meta: { annotationCount?: number; annotationsSha256?: string } = {};
  // Compared with the file as it is on disk now, never with a hash the caller brought (R77).
  let disk = await annotationsOnDisk(core, tx, annRel);
  const inside = stored?.annotations ?? []; // a record from before, or a list begun anew: the caller did read these
  const counted = stored?.annotationCount ?? 0;
  const older = counted ? { annotationCount: counted, ...(stored?.annotationsSha256 ? { annotationsSha256: stored.annotationsSha256 } : {}) } : {};
  const aside = disk.status !== "missing" || full.annotations.length || inside.length ? await setAsideFiles(core.abs(folder)) : [];
  const read = (counted > 0 || aside.length > 0) && full.annotationsSha256 !== undefined;
  // Begun while the file was set aside: beside the count of the older ones, or beside the set-aside file (whether or not
  // any is left in it, and where none were counted).
  const anew = aside.length > 0 || (inside.length > 0 && counted > 0);
  let annotations = full.annotations;
  let join = anew && disk.status === "ok";
  let begins = false;
  // FR-1180: a stored version in whose place the join puts another gets its lines in the change log, under the id that stays.
  const replaced = (went: Annotation, stands: Annotation): void => tx.record("annotation", stands.id, went, stands);
  if (!read && (annotations.length || inside.length || join)) {
    if (disk.status === "ok") {
      const held = disk.held;
      // Counted, but not seen by the caller: a new one under a key the file holds was made in ignorance of it.
      if (counted && !anew && annotations.some((a) => a.externalKey !== undefined && held.some((h) => h.externalKey === a.externalKey && h.id !== a.id))) throw new AnnotationsUnreadableError();
      annotations = joinAnnotations(held, annotations, inside, counted && !anew ? [] : (full.deletedAnnotationKeys ?? []), anew, replaced);
      join = true;
    } else if (anew || disk.status === "unreadable" || aside.length) begins = true;
    else if (counted) throw new AnnotationsUnreadableError();
  } else if (read && join && disk.status === "ok") {
    // The caller's read made the join (readSourceFile) and this write stores it: the same join again, only for its lines.
    joinAnnotations(disk.held, inside, inside, stored?.deletedAnnotationKeys ?? [], true, replaced);
  }
  if (disk.status === "ok") await noteEarlier(core, tx, folder, aside);
  if (disk.status === "unreadable") {
    // A damaged file is set aside, not overwritten or deleted: it may still be recoverable.
    const stamp = tx.at.replace(/[:.]/gu, "-");
    await tx.copyFile(core.abs(annRel), `${folder}/annotations.unreadable-${stamp}.json${tx.encrypted ? ".enc" : ""}`, { mode: 0o600 });
    await tx.trash(annRel);
    disk = { status: "missing" };
  }
  if (begins) {
    meta = older;
  } else if (annotations.length) {
    const annJson = JSON.stringify(annotations);
    const sha = createHash("sha256").update(annJson).digest("hex");
    if (disk.status !== "ok" || disk.sha !== sha) {
      await tx.writeFile(annRel, annJson, tx.encrypted ? { encrypt: true } : { mode: fileMode(core, tx.state, full.source.provenance.identifiable) });
    }
    meta = { annotationCount: annotations.length, annotationsSha256: sha };
  } else if (read || inside.length || join) {
    if (disk.status === "ok") await tx.trash(annRel);
  } else if (counted) {
    meta = older;
  }
  if (betweenSourceFiles && process.env.NODE_ENV === "test") await betweenSourceFiles(folder);
  const parsed: SourceFile = { ...rest, annotations: begins ? annotations : [], ...meta };
  const json = JSON.stringify(parsed, null, 2);
  if (core.encrypted(tx.state)) {
    await tx.writeFile(`${folder}/source.json.enc`, json, { encrypt: true });
    await putManifest(tx, (m) => {
      const i = m.sources.findIndex((x) => x.id === parsed.source.id);
      if (i >= 0) m.sources[i] = manifestEntry(parsed);
      else m.sources.push(manifestEntry(parsed));
    });
  } else {
    await tx.writeFile(`${folder}/source.json`, json, { mode: fileMode(core, tx.state, parsed.source.provenance.identifiable) });
  }
  const written: SourceFile = { ...parsed, annotations };
  if (begins || !annotations.length) delete written.annotationsSha256; // counted, not read
  // Some of them may be new to the index, also when the caller's change itself touches nothing it holds (FR-1005).
  if (join) tx.index((sink) => sink.indexSource(written));
  return written;
}

/** The folder's date: the issued date, else the bare UTC day of the capture (FR-807, decision 37 c: no word in a folder name). */
function folderDate(d: SourceDraft, p: Provenance): string {
  if (!d.issued) return eventDayForFolderName(p.capturedAt);
  return FULL_DATE_TYPES.has(d.type) ? d.issued : d.issued.slice(0, 4);
}

function shortTitle(d: SourceDraft): string {
  const t = primary(d.title).trim();
  const head = t.split(/:\s/)[0]?.trim();
  return head || t || "Untitled";
}

function creatorName(d: SourceDraft): string | undefined {
  const c = d.creators[0];
  return c ? c.family?.trim() || c.literal?.trim() || c.handle?.trim() || c.given?.trim() : undefined;
}

function citationKeyFor(name: string | undefined, d: SourceDraft): string {
  const clean = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const word = primary(d.title)
    .split(/\s+/)
    .map(clean)
    .find((w) => w && !["a", "an", "the"].includes(w));
  return `${clean(name ?? "") || "anon"}${d.issued?.slice(0, 4) ?? ""}${word ?? ""}`;
}

/** Per project's source map: the short ids its folder names use (kept current as sources are created). */
const shortIdCache = new WeakMap<Map<string, string>, Set<string>>();

/** Short ids already used by folder names in the project (`[xxxx]` suffix). */
function takenShortIds(st: ProjectState): Set<string> {
  let out = shortIdCache.get(st.sources);
  if (!out) {
    out = new Set<string>();
    for (const f of st.sources.values()) {
      const m = /\[([0-9a-z]+)\](?: \(\d+\))?$/.exec(f);
      if (m) out.add(m[1]!);
    }
    shortIdCache.set(st.sources, out);
  }
  return out;
}

/** Folded names in a folder, re-read only when the folder changed since (its mtime) — `Sources/` grows with every source. */
const namesCache = new Map<string, { mtimeMs: number; names: Set<string> }>();

async function folderNames(dir: string): Promise<Set<string>> {
  const st = await fsp.stat(dir).catch(() => null);
  if (!st) return new Set();
  const c = namesCache.get(dir);
  if (c && c.mtimeMs === st.mtimeMs) return c.names;
  const names = await namesIn(dir);
  namesCache.set(dir, { mtimeMs: st.mtimeMs, names });
  return names;
}

/** Records a folder this process just created in `dir`, keeping the cached listing current. */
async function noteFolder(dir: string, name: string): Promise<void> {
  const c = namesCache.get(dir);
  const st = await fsp.stat(dir).catch(() => null);
  if (!c || !st) return;
  c.names.add(foldName(name));
  c.mtimeMs = st.mtimeMs;
}

/** The SHA-256 and byte count of a file; with a stop, given up as `hashSource` says (FR-780). */
function sha256File(path: string, opts?: { stop?: AbortSignal; rule?: "at-once" | "when-stalled" }): Promise<{ sha256: string; bytes: number }> {
  return hashSource(path, opts);
}

/** The policy requests creating a source evaluates: its capture method (unless pre-authorized) and `store`. */
function createRequests(draft: SourceDraft, provenance: Provenance, opts: CreateSourceOptions, captureAuthorized: boolean): MutateRequest[] {
  return [
    ...(captureAuthorized
      ? []
      : [{ action: "capture" as const, capture: { method: provenance.captureMethod, ...(draft.identifiers.platform ? { platform: draft.identifiers.platform } : {}) } }]),
    storeRequest(provenance, opts.hasLocation === true, opts.locationUnread === true),
  ];
}

export async function createSource(
  core: RepoCore,
  projectId: string,
  draftIn: SourceDraft,
  files: SourceInputFile[],
  opts: CreateSourceOptions,
  /** Package-internal: the caller already evaluated and audited this capture (link capture), so only `store` is evaluated here. */
  internal: { captureAuthorized?: boolean; refuse?: RefuseHook; inTx?: CreateInTx } = {},
): Promise<SourceFile> {
  core.assertWritable();
  const draft = SourceDraft.parse(draftIn);
  const provenance = Provenance.parse(opts.provenance);
  const requests = createRequests(draft, provenance, opts, internal.captureAuthorized === true);
  const mutation: InternalMutateOptions = { op: "source.create", ...(internal.refuse ? { refuse: internal.refuse } : {}) };
  const browser = opts[browserCaptureDefaults];
  const pasted = provenance.captureMethod === "page_fetch";
  if (browser && (pasted || provenance.captureMethod === "browser_capture")) {
    if (pasted) mutation.pageCaptureStop = browser.stop;
    // A rules edit may be ahead of this capture in the write queue. Resolve the basis and identifiability
    // from the very policy that decides the store, and use the same values in the immutable provenance.
    let legalCategory: LegalChoice["category"];
    mutation.prepareBrowserCapture = (cfg) => {
      browser.stop.throwIfAborted();
      const policy = cfg && effectivePolicy(cfg).policy;
      const choice = pasted
        ? pastedPageBasis(policy, provenance.legal.basis)
        : legalBasisFor(policy, draft.type === "webpage" ? "web-page" : "social-media", provenance.legal.basis);
      provenance.identifiable = policy?.identifiability.containsIdentifiable ?? true;
      provenance.legal = { status: "unknown", ...(choice.basis ? { basis: choice.basis } : {}) };
      requests[requests.length - 1] = storeRequest(provenance, opts.hasLocation === true, opts.locationUnread === true);
      browser.borrowed = choice.category === "social-media-borrowed";
      legalCategory = choice.category;
      return legalCategory;
    };
    mutation.auditDetails = () => pasted ? { method: "page_fetch", legalCategory } : { legalCategory };
  }
  return runMutation(
    core,
    projectId,
    requests,
    (tx) => writeNewSource(core, tx, projectId, draft, provenance, files, opts, internal.inTx),
    mutation,
  );
}

export interface NewSourceInput {
  draft: SourceDraft;
  files: SourceInputFile[];
  opts: CreateSourceOptions;
  inTx?: CreateInTx;
}

/**
 * Package-internal (Bulk Import): creates several sources in ONE governed change. Every source's
 * capture and store requests are evaluated (right before anything is written, R42) and each allow
 * is audited as an event about its own source; a deny of any of them stores none and is NOT
 * audited here: the caller must then create them one by one (each refusal audited once there). Each source is written exactly as `createSource` writes it.
 */
export async function createSources(core: RepoCore, projectId: string, items: NewSourceInput[], refuse?: RefuseHook): Promise<SourceFile[]> {
  core.assertWritable();
  const parsed = items.map((it) => ({ ...it, draft: SourceDraft.parse(it.draft), provenance: Provenance.parse(it.opts.provenance) }));
  const reqs: MutateRequest[] = [];
  const owner: number[] = [];
  parsed.forEach((it, i) => {
    for (const r of createRequests(it.draft, it.provenance, it.opts, false)) {
      reqs.push(r);
      owner.push(i);
    }
  });
  const ids: string[] = [];
  return runMutation(
    core,
    projectId,
    reqs,
    async (tx) => {
      const out: SourceFile[] = [];
      for (const it of parsed) {
        const sf = await writeNewSource(core, tx, projectId, it.draft, it.provenance, it.files, it.opts, it.inTx);
        ids.push(sf.source.id);
        out.push(sf);
      }
      return out;
    },
    {
      op: "source.create",
      ...(refuse ? { refuse } : {}),
      entityFor: (i) => (ids[owner[i]!] ? { type: "source" as const, id: ids[owner[i]!]! } : undefined),
      // A refused group is retried source by source by the caller, which audits each refusal once.
      unauditedDeny: true,
    },
  );
}

/** Writes one new source inside a running change (the body of `createSource`). */
async function writeNewSource(
  core: RepoCore,
  tx: Tx,
  projectId: string,
  draft: SourceDraft,
  provenance: Provenance,
  files: SourceInputFile[],
  opts: CreateSourceOptions,
  inTx: CreateInTx | undefined,
): Promise<SourceFile> {
  const st = tx.state;
  // A new source may be given only tags that exist now: no workspace tag being deleted (41a N2).
  await refuseUnknownTags(core, st, [], draft.tagIds);
  const id = newId();
  tx.entity("source", id);
  const short = shortId(id, takenShortIds(st));

  // Names, pseudonymized when the decision requires it (spec 4.4).
  let creator = creatorName(draft);
  let title = shortTitle(draft);
  const participantIds = [...draft.participantIds];
  if (tx.pseudonymize) {
    const map = await loadPseudonyms(core, st);
    const data = await fullDataInChange(core, tx);
    const { codes, participantIds: ids, changed } = assignCodes(draft.creators, map, data, tx);
    for (const pid of ids) if (!participantIds.includes(pid)) participantIds.push(pid);
    if (changed) {
      await savePseudonyms(tx, map);
      await writeProjectData(core, tx, data);
    }
    creator = codes.find((c) => c !== undefined) ?? (draft.creators.length ? "Unknown" : undefined);
    // The project's participant names (the map, the participants' name details) and every name
    // form of each creator, the list citations use too (R387 d); pseudonymize() matches the longest first.
    const text = participantNames(map, data.participants, draft.creators.map((c, i) => ({ creator: c, code: codes[i] })));
    // R773 I2: a lone given or family name of the source's own participants takes their code first.
    title = pseudonymize(title, text, codes.filter((c): c is string => c !== undefined));
  }
  const folderBase = sourceFolderName({ dateOrYear: folderDate(draft, provenance), primaryCreator: creator, shortTitle: title, shortId: short });
  const sourcesDir = `${st.rel}/Sources`;
  // A cached listing is fine only if the folder did not change since (mtime); the name chosen
  // is checked on disk once more.
  const taken = await folderNames(core.abs(sourcesDir));
  const folderName = withCollisionSuffix(folderBase, (n) => taken.has(foldName(n)) || existsSync(core.abs(`${sourcesDir}/${n}`)), { isFile: false });
  const folder = `${sourcesDir}/${folderName}`;
  await tx.mkdir(`${folder}/original`);
  await noteFolder(core.abs(sourcesDir), folderName);
  takenShortIds(st).add(short);

  const mode = fileMode(core, st, provenance.identifiable);
  const used = new Set<string>();
  const assets: Asset[] = [];
  const hashes: Record<string, string> = {};
  for (const f of files) {
    const assetId = newId();
    const ext =
      f.ext?.replace(/^\.+/, "").toLowerCase() || extname(f.encrypted ? f.path.replace(/\.enc$/i, "") : f.path).slice(1).toLowerCase() || "bin";
    const label = f[pageLabel];
    let name = originalFileName(label ? `${folderBase.replace(/\s*\[[^\]]*\]$/, "")} - ${label}` : folderBase, ext);
    if (tx.encrypted) name = encName(name);
    name = withCollisionSuffix(name, (n) => used.has(foldName(n)));
    used.add(foldName(name));
    const rel = `${folder}/original/${name}`;
    let content: { sha256: string; bytes: number };
    let linked: Asset["linked"];
    if (f.handling === "link") {
      if (f.encrypted) throw new TypeError("an encrypted input file cannot be linked");
      if (tx.encrypted) {
        throw new GovernanceViolationError("This project is encrypted; linked files would stay unencrypted, so copy them instead");
      }
      // A linked file may be outside the library (R24): its path relative to the library root
      // may start with "..". It cannot be on another drive, nor in the library's work folder.
      const abs = resolve(f.path);
      const r = relative(resolve(core.root), abs);
      const rel = r.split(sep).join("/");
      if (isAbsolute(r) || !LinkedRelativePath.safeParse(rel).success) {
        throw new Error("This file cannot be linked from where it is (another drive than the library); copy it instead");
      }
      if (rel === ".tmp" || rel.startsWith(".tmp/")) throw new Error("Files in the library's work folder cannot be linked");
      // FR-780: a linked file is read inside the change: given up under a stop once it has given nothing for the limit.
      content = await sha256File(abs, { stop: tx.sourceStop(), rule: "when-stalled" });
      linked = { absolutePath: abs, libraryRelativePath: rel };
    } else {
      if (f.encrypted && !tx.encrypted) throw new TypeError("an encrypted input file needs an encrypted project");
      content = await tx.copyFile(f.path, rel, { encrypt: tx.encrypted, mode, ...(f.encrypted ? { sourceEncrypted: true } : {}), ...(f.noFollow ? { noFollow: true } : {}) });
    }
    const asset: Asset = {
      id: assetId,
      sourceId: id,
      role: "original",
      kind: f.kind ?? kindFor(ext),
      path: linked ? linked.libraryRelativePath : rel,
      encrypted: tx.encrypted && !linked,
      sha256: content.sha256,
      bytes: content.bytes,
      mime: f.mime ?? mimeFor(ext),
      ...(linked ? { linked } : {}),
      ...(f.metadata ? { metadata: f.metadata } : {}),
      ...(f[freshComments] && f.kind === "platform-comments" && !linked && provenance.captureMethod === "downloader"
        ? { commentsSearchable: true } : {}),
    };
    assets.push(asset);
    hashes[assetId] = content.sha256;
  }

  for (const [i, j] of opts.pairedFiles ?? []) {
    const a = assets[i];
    const b = assets[j];
    if (!a || !b || a === b) continue;
    assets[i] = { ...a, metadata: { ...(a.metadata ?? {}), pairedAssetId: b.id } };
    assets[j] = { ...b, metadata: { ...(b.metadata ?? {}), pairedAssetId: a.id } };
  }
  const pending = opts.pendingProxies?.(assets) ?? [];

  const name = tx.pseudonymize ? creator : creatorName(draft);
  const source = Source.parse({
    ...draft,
    id,
    projectIds: [projectId, ...draft.projectIds.filter((p) => p !== projectId)],
    participantIds,
    folder,
    citationKey: draft.citationKey ?? (opts.uniqueCitationKey ?? ((k: string) => k))(citationKeyFor(name, draft)),
    provenance: { ...provenance, fileHashes: { ...provenance.fileHashes, ...hashes } },
    availability: opts.availability ?? draft.availability,
    createdAt: tx.at,
    createdBy: tx.actor,
    modifiedAt: tx.at,
    modifiedBy: tx.actor,
  });
  const sf = SourceFile.parse({
    formatVersion: 1,
    source,
    assets,
    annotations: (opts.annotations?.(id, assets, tx.actor) ?? []).map((a) => Annotation.parse(a)),
    fieldEvidence: opts.fieldEvidence ?? [],
    verification: opts.verification ?? {},
    ...(pending.length ? { pendingProxies: pending } : {}),
  });
  await writeSourceFile(core, tx, sf);
  tx.record("source", id, null, source);
  for (const a of assets) tx.record("asset", a.id, null, a);
  for (const a of sf.annotations) tx.record("annotation", a.id, null, a);
  if (opts.reviewItem) await appendReviewEntry(core, tx, { sourceId: id, ...opts.reviewItem });
  // Linked to a participant whose consent was withdrawn: queued for review (R117 I1).
  await flagIfWithdrawn(core, tx, st.data, id, source);
  if (inTx) await inTx(tx, sf);
  tx.onCommit(() => st.sources.set(id, folder));
  tx.index((sink) => sink.indexSource(sf));
  return sf;
}

export async function getSource(core: RepoCore, projectId: string, id: string): Promise<SourceFile> {
  const st = core.state(projectId);
  core.assertUnlocked(st);
  return readSourceFile(core, st, id);
}

/**
 * A source's own record from `source.json(.enc)` ALONE (R186): it does not open the annotations
 * file, makes no cross-file check and records no integrity warning, so a list may read it for every
 * row while annotations are being written. For anything that needs the annotations, use getSource.
 */
export async function getSourceRecord(core: RepoCore, projectId: string, id: string): Promise<Source> {
  return (await getSourceRecordWithAssets(core, projectId, id)).source;
}

/**
 * The same light read (R186), keeping the assets that `source.json` holds and that the read already
 * parses: a list row can say what kind of files its source has without reading anything more (R222).
 */
export async function getSourceRecordWithAssets(core: RepoCore, projectId: string, id: string): Promise<{ source: Source; assets: Asset[] }> {
  const st = core.state(projectId);
  core.assertUnlocked(st);
  const folder = sourceFolderOf(st, id);
  const encrypted = core.encrypted(st);
  const raw = await readMaybe(core.abs(encrypted ? `${folder}/source.json.enc` : `${folder}/source.json`));
  if (!raw) throw new NotFoundError("Source", id);
  let text: string;
  if (encrypted) {
    const { key, keyId } = core.key(st);
    text = (await decryptBytes((k) => (k === keyId ? key : undefined), raw)).toString("utf8");
  } else text = raw.toString("utf8");
  const sf = SourceFile.parse(JSON.parse(text));
  return { source: sf.source, assets: sf.assets };
}

/**
 * Task F15 (R328 e): a stamp of a source's record file — its inode, size, and modification and change times — or null
 * when the record is not (or no longer) there. It reads nothing of the file (one `stat`), so a list may ask it for
 * every row to know whether what it read before still stands: a write by the app (atomic, so a new file) and a change
 * made outside the app both change it. Refused for a locked project, as a read is.
 */
export function sourceRecordStamp(core: RepoCore, projectId: string, id: string): string | null {
  const st = core.state(projectId);
  core.assertUnlocked(st);
  const folder = st.sources.get(id);
  if (!folder) return null;
  // Synchronous on purpose: one `stat` is a few microseconds, far less than a promise through the thread pool, and a
  // list asks it for every row.
  const s = statSync(core.abs(core.encrypted(st) ? `${folder}/source.json.enc` : `${folder}/source.json`), { bigint: true, throwIfNoEntry: false });
  return s ? `${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}` : null;
}

export function listSourceIds(core: RepoCore, projectId: string): string[] {
  return [...core.state(projectId).sources.keys()];
}

const FIXED_FIELDS = ["folder", "createdAt", "createdBy"] as const;

export async function updateSource(
  core: RepoCore,
  projectId: string,
  id: string,
  /**
   * The change, or (package-internal) a function that builds it from the source as read inside the
   * governed change, so a merge with the current value never works on a stale read (lost update).
   */
  patchOrBuild: SourcePatch | ((cur: Source) => SourcePatch),
  /** Package-internal: also replace the source file's field evidence and verification (a recheck after a machine change). */
  extra: {
    fieldEvidence?: (cur: SourceFile) => FieldEvidence[];
    verification?: (next: SourceFile) => Record<string, FieldVerification>;
    /**
     * A confirm (R149) or a recheck: the source's capture-conflict review entries left with no listed
     * field in conflict or unconfirmed are resolved in this same change, and the audit event says so (R176 1).
     */
    resolveReview?: "confirmation" | "recheck";
    /**
     * A confirmation (R191): the fields the researcher confirmed in this change, as the verification
     * report names them (`/title`, `/identifiers/doi`). The audit entry names each and whether the
     * recorded value was kept or another chosen; never the value.
     */
    confirmed?: readonly string[];
  } = {},
): Promise<SourceFile> {
  let resolved: string[] = [];
  let confirmed: FieldConfirmation[] = [];
  let by: ReexaminedBy | undefined;
  let queued: QueuedConflicts[] = [];
  core.assertWritable();
  const st = core.state(projectId);
  core.assertUnlocked(st);
  const build = (cur: SourceFile): SourcePatch => (typeof patchOrBuild === "function" ? patchOrBuild(cur.source) : patchOrBuild);
  const check = (cur: SourceFile, patch: SourcePatch) => {
    if ("provenance" in patch && !deepEqual(patch.provenance, cur.source.provenance)) throw new ImmutableProvenanceError();
    for (const f of FIXED_FIELDS) {
      if (f in patch && patch[f] !== cur.source[f]) throw new TypeError(`${f} cannot be changed`);
    }
  };
  const current = await readSourceFile(core, st, id);
  check(current, build(current));
  return runMutation(
    core,
    projectId,
    storeRequest(current.source.provenance),
    async (tx) => {
      const cur = await readSourceFile(core, st, id);
      const patch = build(cur);
      check(cur, patch);
      // Collections and tags set by the patch must exist (checked in this change, R99).
      if (patch.collectionIds || patch.tagIds) {
        const data = await readFullData(core, tx.state);
        for (const c of patch.collectionIds ?? []) if (!data.collections.some((x) => x.id === c)) throw new NotFoundError("Collection", c);
        const ws = patch.tagIds?.length ? await assignableWorkspaceTags(core) : [];
        for (const t of patch.tagIds ?? []) if (!data.tags.some((x) => x.id === t) && !ws.some((x) => x.id === t)) throw new NotFoundError("Tag", t);
      }
      // Fieldwork links set by the patch must exist (R119).
      const linksChange = "participantIds" in patch || "sessionId" in patch;
      if (linksChange) {
        for (const p of patch.participantIds ?? []) if (!tx.state.data.participants.some((x) => x.id === p)) throw new NotFoundError("Participant", p);
        if (patch.sessionId !== undefined && !tx.state.data.sessions.some((x) => x.id === patch.sessionId)) throw new NotFoundError("Session", patch.sessionId);
      }
      const source = Source.parse({
        ...cur.source,
        ...patch,
        id,
        provenance: cur.source.provenance,
        modifiedAt: tx.at,
        modifiedBy: tx.actor,
      });
      let sf: SourceFile = { ...cur, source, ...(extra.fieldEvidence ? { fieldEvidence: extra.fieldEvidence(cur) } : {}) };
      // The stored report is rewritten only by what recomputes it (a confirm, a recheck, a capture's new
      // evidence: `extra.verification`); an ordinary edit never touches it (fix round 2, I3).
      if (extra.verification) sf = { ...sf, verification: extra.verification(sf) };
      const written = await writeSourceFile(core, tx, sf);
      tx.record("source", id, cur.source, source);
      confirmed = (extra.confirmed ?? []).map((field) => ({ field, choice: deepEqual(atPointer(cur.source, field), atPointer(source, field)) ? "kept" : "changed" }));
      // New links to a participant whose consent was withdrawn: queued for review (R117 I1, R119).
      if (linksChange) await flagIfWithdrawn(core, tx, tx.state.data, id, source, cur.source);
      // Every field the recomputed report has in conflict is listed in a pending capture-conflict entry,
      // in this change (R193 b: new or left without one by D19), before the entries are re-examined, so
      // an entry it extends is not resolved under it.
      if (extra.verification) queued = await queueUnlistedConflicts(core, tx, sf);
      // The source's capture entries are re-examined in this change (R176 1): against the new report
      // when one was computed; after an ordinary edit, against the stored report and the source as edited.
      by = extra.resolveReview ?? (extra.verification ? "recheck" : "edit");
      resolved =
        by === "edit"
          ? await resolveCaptureEntriesAfterEdit(core, tx, cur as unknown as Parameters<typeof resolveCaptureEntriesAfterEdit>[2], sf as unknown as Parameters<typeof resolveCaptureEntriesAfterEdit>[3])
          : await resolveSettledCaptureEntries(core, tx, sf, by);
      tx.index((sink) => sink.indexSource(written));
      return sf;
    },
    {
      op: "source.update",
      entity: { type: "source", id },
      auditDetails: () => ({
        ...(confirmed.length ? { confirmed } : {}),
        ...(resolved.length ? { reviewResolved: { entries: resolved, by } } : {}),
        // One shape in every audit event that carries it: an array of { entry, fields } (here one element).
        ...(queued.length ? { reviewQueued: queued } : {}),
      }),
    },
  );
}

/**
 * One field a confirmation settled, as its audit entry records it (R191): the field as the
 * verification report names it, and whether the researcher kept the value recorded or chose
 * another. Never the value, an alternative or anything the researcher typed.
 */
export interface FieldConfirmation {
  field: string;
  choice: "kept" | "changed";
}

/** The value at a `/a/b` pointer of a source (undefined when absent). */
function atPointer(source: Source, pointer: string): unknown {
  let v: unknown = source;
  for (const part of pointer.split("/").slice(1)) v = v && typeof v === "object" ? (v as Record<string, unknown>)[part] : undefined;
  return v;
}

/** Rewrites one source inside a running mutation (membership, fieldwork links). */
export async function editSource(core: RepoCore, tx: Tx, id: string, edit: (s: Source) => Source): Promise<SourceFile> {
  const cur = await readSourceFile(core, tx.state, id);
  const source = Source.parse({ ...edit(structuredClone(cur.source)), modifiedAt: tx.at, modifiedBy: tx.actor });
  const sf: SourceFile = { ...cur, source };
  const written = await writeSourceFile(core, tx, sf);
  tx.record("source", id, cur.source, source);
  tx.index((sink) => sink.indexSource(written));
  return sf;
}

/**
 * Deletes one source inside a running mutation (its folder is trashed; linked originals are not
 * touched). Every path that deletes a source comes through here; a source imported incrementally
 * (Zotero) leaves a deletion record so a later run does not bring it back (R73), except when the
 * deletion is a batch undo (`undo`), which is not the user's. The source's pending review entries
 * are resolved in the same change (R176 4: "source-removed"; "undone" for an undo, coordinator's
 * ruling 3), except `keepReview`, the entry a review decision resolves itself. `reviewEntries: false`
 * says the caller knows the source has no pending entry (no caller uses it now: an undo reads the
 * queue inside each removal, fix round 2 N3).
 */
export async function deleteSourceInTx(core: RepoCore, tx: Tx, id: string, opts: { undo?: boolean; keepReview?: string; reviewEntries?: boolean } = {}): Promise<{ sf: SourceFile; tombstoned: string[] }> {
  const st = tx.state;
  const cur = await readSourceFile(core, st, id);
  const tombstoned = opts.undo ? [] : await recordDeletion(core, tx, cur);
  if (opts.reviewEntries !== false) {
    await resolveEntriesOfRemovedSource(core, tx, id, { ...(opts.keepReview ? { keep: opts.keepReview } : {}), decision: opts.undo ? "undone" : "source-removed" });
  }
  await tx.trash(cur.source.folder);
  if (tx.encrypted) await putManifest(tx, (m) => void (m.sources = m.sources.filter((x) => x.id !== id)));
  for (const a of cur.assets) tx.record("asset", a.id, a, null);
  for (const a of cur.annotations) tx.record("annotation", a.id, a, null);
  tx.record("source", id, cur.source, null);
  tx.onCommit(() => st.sources.delete(id));
  tx.index((sink) => sink.removeSource(id));
  return { sf: cur, tombstoned };
}

export async function deleteSource(core: RepoCore, projectId: string, id: string): Promise<void> {
  core.assertWritable();
  const st = core.state(projectId);
  core.assertUnlocked(st);
  sourceFolderOf(st, id);
  // The removal may write a queue entry's line (a file held for this source): a torn last line is cut first, by a
  // change of its own, so that line is always written (R503 a, R505 b).
  await mendFindQueueTail(core, projectId);
  await runMutation(
    core,
    projectId,
    { action: "delete" },
    async (tx) => {
      await deleteSourceInTx(core, tx, id);
    },
    { op: "source.delete", entity: { type: "source", id } },
  );
}

/**
 * Points a linked (not copied) asset at a new library-relative location (relinking a missing
 * linked file, spec 4.5). Governed and audited like any edit of the source; the file itself is not
 * touched. The new path must hold a file with the asset's recorded SHA-256 (checked by the caller).
 */
export class LinkedContentChangedError extends Error {
  override name = "LinkedContentChangedError";
  constructor(readonly path: string) {
    super(`The file at ${path} is not (or no longer) the linked asset's content; nothing was changed`);
  }
}

export async function relinkLinkedAsset(
  core: RepoCore,
  projectId: string,
  sourceId: string,
  assetId: string,
  libraryRelativePath: string,
): Promise<SourceFile> {
  LibraryRelativePath.parse(libraryRelativePath);
  core.assertWritable();
  const st = core.state(projectId);
  core.assertUnlocked(st);
  const current = await readSourceFile(core, st, sourceId);
  return runMutation(
    core,
    projectId,
    storeRequest(current.source.provenance),
    async (tx) => {
      const cur = await readSourceFile(core, st, sourceId);
      const before = cur.assets.find((a) => a.id === assetId);
      if (!before?.linked) throw new NotFoundError("Linked asset", assetId);
      // Re-check inside the mutation: the file may have changed since the caller matched it.
      const abs = core.abs(libraryRelativePath);
      const fst = await fsp.lstat(abs).catch(() => null);
      // FR-780 (R717): read inside the change, so given up under a stop once the file has given nothing for the limit.
      if (!fst?.isFile() || (await sha256File(abs, { stop: tx.sourceStop(), rule: "when-stalled" })).sha256 !== before.sha256) throw new LinkedContentChangedError(libraryRelativePath);
      const after: Asset = {
        ...before,
        path: libraryRelativePath,
        linked: { absolutePath: resolve(core.abs(libraryRelativePath)), libraryRelativePath },
      };
      const sf: SourceFile = {
        ...cur,
        source: { ...cur.source, modifiedAt: tx.at, modifiedBy: tx.actor },
        assets: cur.assets.map((a) => (a.id === assetId ? after : a)),
      };
      const written = await writeSourceFile(core, tx, sf);
      tx.entity("asset", assetId);
      tx.record("asset", assetId, before, after);
      tx.index((sink) => sink.indexSource(written));
      return sf;
    },
    { op: "asset.relink", entity: { type: "asset", id: assetId } },
  );
}

/**
 * FR-846 B: a hide asked for a file that is in the source but not destroyed (a live original, a transcript): only a
 * destroyed file's line may be hidden. Nothing was written.
 */
export class AssetNotDestroyedError extends Error {
  override name = "AssetNotDestroyedError";
  constructor(readonly assetId: string) {
    super(`Asset ${assetId} is not destroyed; nothing was changed`);
  }
}

/** Thrown inside a change that finds, once it has read the record again, that it has nothing to change: rolled back, not audited. */
class NothingToChange extends Error {
  override name = "NothingToChange";
}

/** The source's destroyed file `assetId` (NotFoundError when the source has no such file; AssetNotDestroyedError when it is not destroyed). */
function destroyedAssetIn(sf: SourceFile, assetId: string): Asset {
  const a = sf.assets.find((x) => x.id === assetId);
  if (!a) throw new NotFoundError("Asset", assetId);
  if (a.status !== "destroyed") throw new AssetNotDestroyedError(assetId);
  return a;
}

/** The destroyed files of a source whose line is hidden (FR-846 B). */
const hiddenDestroyed = (sf: SourceFile): Asset[] => sf.assets.filter((a) => a.status === "destroyed" && a.hiddenFromListAt !== undefined);

/**
 * FR-846 B: hides a destroyed file's line from its source's list of files, by ONE governed, audited change of that
 * file's record (R26; modelled on relinkLinkedAsset): `hiddenFromListAt` is set to the change's time. The record is
 * never deleted. Refused, writing nothing, for a read-only library, a locked project, a file the source does not have
 * (NotFoundError) and a file that is not destroyed (AssetNotDestroyedError); the project's rules are asked the store
 * request every change of a source's record asks (a refusal is audited). A line already hidden changes nothing (no
 * audit entry) and the record is the answer. Nothing the search index holds changes, so nothing is re-indexed (F4).
 */
export async function hideAssetRow(core: RepoCore, projectId: string, sourceId: string, assetId: string): Promise<SourceFile> {
  core.assertWritable();
  const st = core.state(projectId);
  core.assertUnlocked(st);
  const current = await readSourceFile(core, st, sourceId);
  if (destroyedAssetIn(current, assetId).hiddenFromListAt !== undefined) return current;
  try {
    return await runMutation(
      core,
      projectId,
      storeRequest(current.source.provenance),
      async (tx) => {
        const cur = await readSourceFile(core, st, sourceId);
        const before = destroyedAssetIn(cur, assetId);
        if (before.hiddenFromListAt !== undefined) throw new NothingToChange();
        const after: Asset = { ...before, hiddenFromListAt: tx.at };
        const sf: SourceFile = {
          ...cur,
          source: { ...cur.source, modifiedAt: tx.at, modifiedBy: tx.actor },
          assets: cur.assets.map((a) => (a.id === assetId ? after : a)),
        };
        await writeSourceFile(core, tx, sf);
        tx.entity("asset", assetId);
        tx.record("asset", assetId, before, after);
        return sf;
      },
      { op: "asset.hide-row", entity: { type: "asset", id: assetId } },
    );
  } catch (err) {
    if (err instanceof NothingToChange) return readSourceFile(core, st, sourceId);
    throw err;
  }
}

/**
 * FR-846 B ("List again"): lists again every hidden destroyed file of a source, by ONE governed, audited change that
 * clears `hiddenFromListAt` on each (each file's record before and after in the change log). Refused, writing nothing,
 * for a read-only library and a locked project; with nothing hidden it changes nothing (no audit entry) and the record
 * is the answer. Nothing is re-indexed.
 */
export async function showAssetRows(core: RepoCore, projectId: string, sourceId: string): Promise<SourceFile> {
  core.assertWritable();
  const st = core.state(projectId);
  core.assertUnlocked(st);
  const current = await readSourceFile(core, st, sourceId);
  if (!hiddenDestroyed(current).length) return current;
  try {
    return await runMutation(
      core,
      projectId,
      storeRequest(current.source.provenance),
      async (tx) => {
        const cur = await readSourceFile(core, st, sourceId);
        const hidden = new Set(hiddenDestroyed(cur).map((a) => a.id));
        if (!hidden.size) throw new NothingToChange();
        const assets = cur.assets.map((a) => {
          if (!hidden.has(a.id)) return a;
          const { hiddenFromListAt: _at, ...listed } = a;
          return listed as Asset;
        });
        const sf: SourceFile = { ...cur, source: { ...cur.source, modifiedAt: tx.at, modifiedBy: tx.actor }, assets };
        await writeSourceFile(core, tx, sf);
        tx.entity("source", sourceId);
        for (const [i, a] of cur.assets.entries()) if (hidden.has(a.id)) tx.record("asset", a.id, a, assets[i]!);
        return sf;
      },
      { op: "asset.show-row", entity: { type: "source", id: sourceId } },
    );
  } catch (err) {
    if (err instanceof NothingToChange) return readSourceFile(core, st, sourceId);
    throw err;
  }
}

/** What a verified read of a comments original saw (`readCommentsToMark`), and the stop of the work that asked. */
export interface CheckedComments {
  id: string;
  sha256: string;
  path: string;
  seen: Pick<BigIntStats, "dev" | "ino" | "ctimeNs" | "size">;
  signal: AbortSignal;
}

class CommentsGone extends Error {}
class CommentsChanged extends Error {}

/**
 * The comments original of `sf` that may be marked for search (`markableComments`). CommentsGone when the record names
 * none; CommentsChanged when the newest cannot be told.
 */
function commentsToMark(core: RepoCore, st: ProjectState, sf: SourceFile): Asset {
  let asset: Asset | undefined;
  try {
    asset = markableComments(sf, st.project.id, core.encrypted(st));
  } catch {
    throw new CommentsChanged();
  }
  if (!asset) throw new CommentsGone();
  return asset;
}

/** Highlights the record counts were not read now (see SourceFile): a change made for many sources at once leaves that folder alone. */
const highlightsUnread = (sf: SourceFile): boolean => sf.annotationCount !== undefined && sf.annotationsSha256 === undefined;

async function checkCommentsFile(core: RepoCore, checked: CheckedComments): Promise<void> {
  checked.signal.throwIfAborted();
  const now = await fsp.lstat(core.abs(checked.path), { bigint: true }).catch(() => undefined);
  checked.signal.throwIfAborted();
  if (!now?.isFile() || now.nlink !== 1n || now.dev !== checked.seen.dev || now.ino !== checked.seen.ino ||
      now.ctimeNs !== checked.seen.ctimeNs || now.size !== checked.seen.size) throw new CommentsChanged();
}

/**
 * The record's comments original that an opt-in would mark, read now. No write, no audit entry. It is the opt-in's first
 * step, so a library that may not be written refuses here, before any file is opened.
 */
export async function commentsEntryToMark(core: RepoCore, projectId: string, sourceId: string): Promise<Asset | "gone" | "unreadable"> {
  core.assertWritable();
  const st = core.state(projectId);
  core.assertUnlocked(st);
  try {
    return commentsToMark(core, st, await readSourceFile(core, st, sourceId));
  } catch (err) {
    if (err instanceof CommentsGone || err instanceof NotFoundError) return "gone";
    if (err instanceof CommentsChanged) return "unreadable";
    throw err;
  }
}

/**
 * Explicit opt-in for a video saved before comments were searchable: ONE governed, audited change (R26) sets
 * `commentsSearchable` on the newest comments original, and the record is indexed again. The file is never rewritten.
 * `checked` is what the caller's verified read saw. Inside the change the record's entry must still be that one
 * ("gone" when the record names no such original any more, or a newer one) and the file must carry the same stamps,
 * before and after the write ("unreadable"). Only the entry and its file are compared, so another edit made meanwhile
 * is kept. While highlights the record counts cannot be read, nothing is written either ("unreadable").
 * "already": marked meanwhile, nothing changed, no audit entry. The project's rules are asked the store
 * request every change of a source's record asks (a refusal is audited and thrown).
 */
export async function markCommentsSearchable(
  core: RepoCore, projectId: string, sourceId: string, checked: CheckedComments,
): Promise<"marked" | "already" | "gone" | "unreadable"> {
  core.assertWritable();
  const st = core.state(projectId);
  core.assertUnlocked(st);
  const { signal } = checked;
  signal.throwIfAborted();
  try {
    const current = await readSourceFile(core, st, sourceId);
    signal.throwIfAborted();
    if (commentsToMark(core, st, current).id !== checked.id) return "gone";
    const asked = storeRequest(current.source.provenance);
    await runMutation(
      core,
      projectId,
      asked,
      async (tx) => {
        const cur = await readSourceFile(core, st, sourceId);
        signal.throwIfAborted();
        const before = commentsToMark(core, st, cur);
        if (before.id !== checked.id) throw new CommentsGone();
        if (highlightsUnread(cur) || tx.state !== st || st.sources.get(sourceId) !== cur.source.folder || before.sha256 !== checked.sha256 ||
            before.path !== checked.path || !deepEqual(storeRequest(cur.source.provenance), asked)) throw new CommentsChanged();
        if (before.commentsSearchable) throw new NothingToChange();
        await checkCommentsFile(core, checked);
        const after: Asset = { ...before, commentsSearchable: true };
        const written = await writeSourceFile(core, tx, {
          ...cur,
          source: { ...cur.source, modifiedAt: tx.at, modifiedBy: tx.actor },
          assets: cur.assets.map((a) => (a === before ? after : a)),
        });
        // The file can be replaced while the record is written: fail inside this turn, so the mark rolls back with it.
        await checkCommentsFile(core, checked);
        signal.throwIfAborted();
        tx.entity("asset", before.id);
        tx.record("asset", before.id, before, after);
        tx.index((sink) => sink.indexSource(written));
      },
      { op: "asset.comments-searchable", entity: { type: "asset", id: checked.id } },
    );
    return "marked";
  } catch (err) {
    if (err instanceof NothingToChange) return "already";
    if (err instanceof CommentsGone || err instanceof NotFoundError) return "gone";
    if (err instanceof CommentsChanged) return "unreadable";
    throw err;
  }
}

/**
 * The index reads a marked record again, in a turn of its own: no change, no audit entry, and no stamp moves (the view
 * of a change, never finished, as a restore's). Nothing is asked of the index when the record names no marked original.
 * The index lies in the library's folder: a library that may not be written (opened so, or its lock lost meanwhile) refuses.
 */
export function reindexMarkedComments(core: RepoCore, projectId: string, sourceId: string, signal: AbortSignal): Promise<"read" | "gone" | "unreadable"> {
  return core.serial(async () => {
    core.assertWritable();
    const st = core.state(projectId);
    core.assertUnlocked(st);
    signal.throwIfAborted();
    try {
      const sf = await readSourceFile(core, st, sourceId);
      signal.throwIfAborted();
      if (!commentsToMark(core, st, sf).commentsSearchable) return "unreadable";
      try {
        await (core.index.forChange?.(projectId, () => undefined) ?? core.index).indexSource(sf);
      } catch (error) {
        core.indexErrors.push({ op: "asset.comments-searchable", error });
      }
      return "read";
    } catch (err) {
      if (err instanceof CommentsGone || err instanceof NotFoundError) return "gone";
      if (err instanceof CommentsChanged) return "unreadable";
      throw err;
    }
  });
}
