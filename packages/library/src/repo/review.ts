/**
 * The review queue's file record (R31): `<Project>/review/pending.jsonl`, one entry per line,
 * append-only. A later line with the same id supersedes an earlier one (e.g. `status: resolved`).
 * In encrypted projects every line is sealed with the project key (like the change log), so field
 * reasons, which quote titles and names, never sit in plaintext. The index's `review_items` table
 * is a cache of this file; for encrypted projects it holds only the entry's `fields` (today field names and
 * statuses; passed on unchecked), the confidence, the method (unchecked too) and the id of a source it may duplicate
 * (FR-1264), not the reasons, candidates or hints.
 */
import { auditedReasonIn } from "./audit-reasons.js";
import { REQUIRED_FIELDS, eventDay, newId, type AcquiredFrom, type Asset } from "@ao/core";
import { FIND_HELD_MAX as SHARED_FIND_HELD_MAX, FIND_REASON_TEXT, HELD_FILE_REVIEW_TEXT, heldFileReviewText } from "@ao/shared";
import { appendFindLinesInTx, findStateCounts, mendFindQueueTail, readFindQueue } from "../find/queue-store.js";
import { FIND_QUEUE_OPS, type FindEntry } from "../find/types.js";
import { addOriginalInTx } from "./assets.js";
import { originalsReach } from "./linked-file.js";
import { kindFor, mimeFor, openLine, readMaybe, sealLine } from "./io.js";
import { InvalidInputError, NotFoundError, ReviewEntryDecidedError } from "./errors.js";
import { CHANGE_LOG_MODE, runMutation, type Tx } from "./mutate.js";
import { readSourceFile, storeRequest } from "./sources.js";
import type { ProjectState, RepoCore } from "./state.js";
import { KeyNotAvailableError } from "../crypto/format.js";

export const REVIEW_FILE = "review/pending.jsonl";
const PURPOSE = "ao-review";

/**
 * What queued a verification entry (R176 3): a capture whose fields conflict, or a consent
 * withdrawal (the withdrawn consent records it reaches). Import entries need none: their kind says it.
 */
export type ReviewCause =
  /** `foundBy: "later-check"`: the conflict arose when a later check added data to an existing source (R190). */
  | { kind: "capture-conflict"; foundBy?: "later-check" }
  | { kind: "consent-withdrawal"; consentIds: string[] }
  /**
   * Find and acquire (F11, R277): a file found for the source's record did not clearly match it; it is held in the
   * project (`held`, project-relative: `find/held/<findEntryId>.<pdf|epub>`) for the researcher's decision.
   */
  | HeldFileCause;

export type HeldFileCause = { kind: "acquired-file-mismatch"; findEntryId: string; held: string };

/**
 * What the file check (`find/file-check.ts`) said of a held file: why it did not clearly match its record, or (R296 b)
 * "looks-right" — it matched; advice only, since every found file waits for the researcher.
 */
export type HeldFileWhy = "other-doi" | "title-absent" | "no-text" | "other-version" | "other-kind" | "looks-right";

/**
 * What the check found about a held file (R277 d), for the researcher to judge by: outside text, bounded by the check
 * (at most 300 characters each), shown only through UserText; and how the file was got, to record if it is accepted.
 * Kept in the review line only (sealed in an encrypted project), never in the index or an audit entry.
 */
export interface HeldFileFacts {
  why: HeldFileWhy;
  /** With "looks-right": what the check matched by (recorded in the asset's `acquired.check` if the file is used). */
  by?: "doi" | "title";
  kind: "pdf" | "epub";
  bytes: number;
  fileDoi?: string;
  embeddedTitle?: string;
  textStart?: string;
  /** How the file was got (its address already cleaned); `check` is set when it is attached. */
  acquired: Omit<AcquiredFrom, "check">;
}

export interface ReviewEntry {
  id: string;
  projectId: string;
  sourceId?: string;
  kind: "verification" | "import";
  status: "pending" | "resolved";
  createdAt: string;
  /** JSON pointer → verification status of each field that needs review. */
  fields: Record<string, string>;
  /** Plain-language reasons (may quote titles and names). */
  reasons: string[];
  /** Import items: the identification confidence the resolution reached. */
  confidence?: number;
  /** Import items: the identification method (`Evidence.method`). */
  method?: string;
  /** Import items: up to 3 candidate matches from lookups (may quote titles and names). */
  candidates?: unknown[];
  /** Import items: an existing source this one may duplicate. */
  duplicateOf?: { sourceId: string; reason: string };
  /** Import items: identifiers found in the file that no lookup confirmed (e.g. "doi:10.1/x"). */
  hints?: string[];
  /** Import items: the import batch that queued it (Bulk Import). */
  batchId?: string;
  /** Verification entries queued since R176: what queued it (older entries: see reviewCauseOf). */
  cause?: ReviewCause;
  /**
   * Resolved entries: when, and the decision taken: an import decision ("accept", "skip", "merge",
   * …, "undone"), "confirmed" or "rechecked" (a capture's conflict, R176 1),
   * "reviewed-after-withdrawal" (R176 2), "source-removed" (R176 4).
   */
  resolvedAt?: string;
  decision?: string;
  /** "reviewed-after-withdrawal": the researcher's reason, as typed. */
  reason?: string;
  /** Cause "acquired-file-mismatch" (F11): what the check found about the held file. */
  heldFile?: HeldFileFacts;
  /**
   * Import items (decision 31 b, R556 2 iv): lookups left out because their services asked to wait — which services, and
   * for which identifier (a hint, R55) or title search — for a later "look up again". An optional field of an entry of
   * the existing kind "import": a build that does not know it reads the entry as before and keeps it when it rewrites it.
   */
  leftOut?: LeftOutLookup[];
}

/**
 * A lookup left out (decision 31 b): see `ReviewEntry.leftOut`. Decision 31 (c), "Look up again" (R566 7, R577 4): its
 * state lives in OPTIONAL fields only, so an entry written by (b) — which has none — reads as before and the build at
 * 2d12ab1 keeps them when it rewrites the entry (it spreads the entry; it does not know `leftOut` at all).
 */
export interface LeftOutLookup {
  /** The services still to be asked for this lookup (one that answered is taken out). */
  services: string[];
  identifier?: string;
  title?: string;
  creator?: string;
  /**
   * ISO 8601: those services are not to be asked again before it (R411). Always set for a lookup whose service asked to
   * wait; absent for one that failed outright (there is no time to wait for).
   */
  notBefore?: string;
  /** Why it was left out: absent means "asked-to-wait" (every entry written by decision 31 b). R577 iv: "failed" is a lookup that failed outright (no network, a 500), looked up again only by the researcher's act. */
  why?: "asked-to-wait" | "failed";
  /**
   * How many times the app's own AUTOMATIC pass asked it with a request that left (R585 M2, M3): toward giving up. A
   * researcher's press is not counted.
   */
  tries?: number;
  /** ISO 8601: when "Look up again" (automatic or by hand) last sent a request for it. */
  lastTriedAt?: string;
  /** What the last look-up gave; absent while it is still to be asked. */
  outcome?: "found" | "nothing" | "not-allowed" | "gave-up";
}

/**
 * The cause of a verification entry (R176 3), the one place it is inferred: a recorded cause wins;
 * an entry queued before causes were recorded is a capture's when it lists fields (captures queue
 * their conflicting or unverified fields) and a consent withdrawal's when it lists none (withdrawals
 * queue no fields; which consent is then unknown). Import entries have no cause.
 */
export function reviewCauseOf(e: Pick<ReviewEntry, "kind" | "fields" | "cause">): ReviewCause | undefined {
  if (e.kind !== "verification") return undefined;
  if (e.cause) return e.cause;
  return Object.keys(e.fields ?? {}).length > 0 ? { kind: "capture-conflict" } : { kind: "consent-withdrawal", consentIds: [] };
}

/**
 * A field a capture's entry lists holds it open only while the present report has it in conflict or
 * unverified (coordinator's ruling 1, fix round 1): a field that has left the report (the type
 * changed, the field was removed, a recheck no longer reports it) is settled.
 */
const UNSETTLED = new Set(["conflict", "unverified"]);

type Reported = { source: { id: string }; verification: Record<string, { status: string }> };

/** Whether `e` is a pending capture entry of `sf` none of whose listed fields is left unsettled in `sf`'s report. */
function settledBy(e: ReviewEntry, sf: Reported): boolean {
  if (e.status !== "pending" || e.sourceId !== sf.source.id || reviewCauseOf(e)?.kind !== "capture-conflict") return false;
  return Object.keys(e.fields ?? {}).every((f) => !UNSETTLED.has(sf.verification[f]?.status ?? ""));
}

/** What re-examined a source's capture entries, and the decision a resolved entry records. */
export type ReexaminedBy = "confirmation" | "recheck" | "edit";
const DECISION: Record<ReexaminedBy, string> = { confirmation: "confirmed", recheck: "rechecked", edit: "edited" };

/**
 * Inside a running mutation that has just written `sf` with a new report (a confirm, a recheck, an
 * edit that recomputed the report, an import decision that rewrote it; R176 1): every pending
 * capture-conflict entry of the source none of whose listed fields is left in conflict or unverified
 * gets its `resolved` line in the same change. Returns the ids resolved.
 */
export async function resolveSettledCaptureEntries(core: RepoCore, tx: Tx, sf: Reported, by: ReexaminedBy): Promise<string[]> {
  const done: string[] = [];
  for (const e of await readReviewEntries(core, tx.state)) {
    if (!settledBy(e, sf)) continue;
    await writeReviewLine(core, tx, { ...e, status: "resolved", resolvedAt: tx.at, decision: DECISION[by] });
    done.push(e.id);
  }
  return done;
}

type Rechecked = { source: { id: string }; verification: Record<string, { status: string; reason?: string }> };

/** What one change queued in one entry: the audit's `reviewQueued` items. */
export type QueuedConflicts = { entry: string; fields: string[] };

/** The pending capture-conflict entries of a source (only these hold a conflicting field open, R193 a). */
const pendingCaptureEntries = (entries: ReviewEntry[], sourceId: string) =>
  entries.filter((e) => e.status === "pending" && e.sourceId === sourceId && reviewCauseOf(e)?.kind === "capture-conflict");

/** The fields of `sf` in conflict that no pending capture-conflict entry lists as in conflict. */
function unlistedConflicts(entries: ReviewEntry[], sf: Rechecked): string[] {
  const listed = new Set(
    pendingCaptureEntries(entries, sf.source.id).flatMap((e) =>
      Object.entries(e.fields ?? {})
        .filter(([, st]) => st === "conflict")
        .map(([f]) => f),
    ),
  );
  return Object.keys(sf.verification).filter((f) => sf.verification[f]!.status === "conflict" && !listed.has(f));
}

/** FR-1102: a source with no field in conflict has none to list, so the queue need not be read for it. */
const hasConflict = (sf: Rechecked): boolean => Object.values(sf.verification).some((v) => v.status === "conflict");

/** Without writing: whether a recheck must queue a conflict (R193 b), so a recheck that changes no verification still runs. */
export async function hasUnlistedConflicts(core: RepoCore, st: ProjectState, sf: Rechecked): Promise<boolean> {
  return hasConflict(sf) && unlistedConflicts(await readReviewEntries(core, st), sf).length > 0;
}

/**
 * The invariant of R193 (b), inside a running mutation that has just written `after` with its
 * verification report: every field of the source in conflict is listed, as in conflict, in a pending
 * capture-conflict entry of the source. (A field the researcher confirmed is user-confirmed, never in
 * conflict, so it raises nothing.) Only capture-conflict entries count (R193 a): an import entry that
 * lists the field is settled by its decision, which says nothing about the conflict. A field a
 * capture entry lists with another status ("unverified") is relisted as in conflict in that entry
 * (review M1); any other goes into the source's pending capture-conflict entry (one per source), or,
 * when there is none, into a new entry whose cause is recorded as a later check. This holds whether
 * the conflict is new or was already there with no entry (a source D19 left behind). Returns what was
 * written, per entry; empty when everything was already listed.
 */
export async function queueUnlistedConflicts(core: RepoCore, tx: Tx, after: Rechecked): Promise<QueuedConflicts[]> {
  if (!hasConflict(after)) return [];
  const entries = await readReviewEntries(core, tx.state);
  const fields = unlistedConflicts(entries, after);
  if (fields.length === 0) return [];
  const reasonOf = (f: string) => after.verification[f]!.reason?.trim() || `A later check found conflicting values for ${f}.`;
  const captures = pendingCaptureEntries(entries, after.source.id);
  const byEntry = new Map<ReviewEntry, string[]>();
  const fresh: string[] = [];
  for (const f of fields) {
    const home = captures.find((e) => f in (e.fields ?? {})) ?? captures[0];
    if (home) byEntry.set(home, [...(byEntry.get(home) ?? []), f]);
    else fresh.push(f);
  }
  const out: QueuedConflicts[] = [];
  for (const [e, fs] of byEntry) {
    await writeReviewLine(core, tx, { ...e, fields: { ...e.fields, ...Object.fromEntries(fs.map((f) => [f, "conflict"])) }, reasons: [...e.reasons, ...fs.map(reasonOf)] });
    out.push({ entry: e.id, fields: fs });
  }
  if (fresh.length) {
    const e = await appendReviewEntry(core, tx, { sourceId: after.source.id, fields: Object.fromEntries(fresh.map((f) => [f, "conflict"])), reasons: fresh.map(reasonOf), cause: { kind: "capture-conflict", foundBy: "later-check" } });
    out.push({ entry: e.id, fields: fresh });
  }
  return out;
}

/** The value a JSON pointer names ("/identifiers/doi"). */
function valueAt(root: unknown, pointer: string): unknown {
  let cur: unknown = root;
  for (const part of pointer.split("/").slice(1)) {
    if (!cur || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part.replace(/~1/g, "/").replace(/~0/g, "~")];
  }
  return cur;
}

const blank = (v: unknown): boolean => v === undefined || v === null || (typeof v === "string" && v.trim() === "") || (Array.isArray(v) && v.length === 0);

type Edited = { source: { id: string; type: string } & Record<string, unknown>; verification: Record<string, { status: string }> };

/**
 * After an ordinary edit (fix round 2, coordinator's ruling on I3): the edit NEVER rewrites the
 * stored report; it only re-examines the source's pending capture entries, in its own change. A
 * listed field counts as settled when
 *  - it is no longer a field of the source as edited: the edit emptied it (it had a value and now
 *    has none), or the type changed and the field has no value and is not one of the new type's
 *    fields (`REQUIRED_FIELDS[type]`, the verification's own list of a type's fields); or
 *  - the STORED report does not have it, or has it neither in conflict nor unverified.
 * A listed field still there and still in conflict or unverified in the stored report keeps the entry pending.
 */
export async function resolveCaptureEntriesAfterEdit(core: RepoCore, tx: Tx, before: Edited, after: Edited): Promise<string[]> {
  const typeChanged = before.source.type !== after.source.type;
  const fieldsOfType = new Set(REQUIRED_FIELDS[after.source.type as keyof typeof REQUIRED_FIELDS] ?? REQUIRED_FIELDS.other);
  const gone = (f: string) => {
    const now = valueAt(after.source, f);
    if (!blank(now)) return false;
    if (!blank(valueAt(before.source, f))) return true; // the edit emptied it
    return typeChanged && !fieldsOfType.has(f);
  };
  const done: string[] = [];
  for (const e of await readReviewEntries(core, tx.state)) {
    if (e.status !== "pending" || e.sourceId !== after.source.id || reviewCauseOf(e)?.kind !== "capture-conflict") continue;
    const open = Object.keys(e.fields ?? {}).some((f) => UNSETTLED.has(after.verification[f]?.status ?? "") && !gone(f));
    if (open) continue;
    await writeReviewLine(core, tx, { ...e, status: "resolved", resolvedAt: tx.at, decision: DECISION.edit });
    done.push(e.id);
  }
  return done;
}

/** Without writing: whether a recheck would resolve any of the source's capture entries (so a recheck that changes no verification still runs). */
export async function hasSettledCaptureEntries(core: RepoCore, st: ProjectState, sf: Reported): Promise<boolean> {
  return (await readReviewEntries(core, st)).some((e) => settledBy(e, sf));
}

/** The policy operation and audit op of "Reviewed after the withdrawal" (R176 2). */
export const WITHDRAWAL_REVIEWED_OP = "review.withdrawal-reviewed";
const REASON_MAX = 2000;

/**
 * "Reviewed after the withdrawal" (R176 2): the researcher's explicit decision on an entry a consent
 * withdrawal queued, with a reason in their own words (stored as typed). Its own policy operation
 * (`review-withdrawal`, allowed in every profile; the engine refuses a blank reason, and the refusal
 * is audited); one governed, audited, crash-safe change that writes only the entry's `resolved`
 * line — nothing else about the source changes. A locked project is refused before anything is read.
 */
export async function reviewedAfterWithdrawal(core: RepoCore, projectId: string, entryId: string, reason: string): Promise<ReviewEntry> {
  core.assertWritable();
  const st = core.state(projectId);
  core.assertUnlocked(st);
  if (typeof reason !== "string") throw new InvalidInputError("Give a reason, in your own words.");
  if (reason.length > REASON_MAX) throw new InvalidInputError(`Give a reason of up to ${REASON_MAX} characters.`);
  const find = async (s: ProjectState) => {
    const e = (await readReviewEntries(core, s)).find((x) => x.id === entryId);
    if (!e || !e.sourceId) throw new NotFoundError("Review entry", entryId);
    if (reviewCauseOf(e)?.kind !== "consent-withdrawal") throw new InvalidInputError("This is not an entry flagged by a consent withdrawal.");
    if (e.status !== "pending") throw new ReviewEntryDecidedError();
    return e;
  };
  const first = await find(st);
  return runMutation(
    core,
    projectId,
    { action: "review-withdrawal", reviewWithdrawal: { reason } },
    async (tx) => {
      // Read again inside the change: of two decisions at once, the second finds it decided.
      const e = await find(tx.state);
      const resolved: ReviewEntry = { ...e, status: "resolved", resolvedAt: tx.at, decision: "reviewed-after-withdrawal", reason };
      await writeReviewLine(core, tx, resolved);
      return resolved;
    },
    {
      op: WITHDRAWAL_REVIEWED_OP,
      entity: { type: "source", id: first.sourceId! },
      // In an encrypted project the reason's text stays in the sealed review line only: the audit log
      // (plain lines) records that a reason was given and its keyed digest (R177 b; the one form, R362 b; keyed, R369 b).
      auditDetails: () => ({ reviewEntry: entryId, ...auditedReasonIn(core, st, reason) }),
    },
  );
}

/** The pending entries read once per change (a change that removes many sources reads the queue once). */
const pendingByTx = new WeakMap<Tx, ReviewEntry[]>();

/**
 * Inside the change that removes a source (R176 4): its pending entries are resolved
 * ("source-removed"), except `keep`, an entry the caller resolves itself in this change.
 */
export async function resolveEntriesOfRemovedSource(core: RepoCore, tx: Tx, sourceId: string, opts: { keep?: string; decision?: "source-removed" | "undone" } = {}): Promise<string[]> {
  let pending = pendingByTx.get(tx);
  if (!pending) {
    pending = (await readReviewEntries(core, tx.state)).filter((e) => e.status === "pending");
    pendingByTx.set(tx, pending);
  }
  const done: string[] = [];
  for (const e of pending) {
    if (e.sourceId !== sourceId || e.id === opts.keep) continue;
    // A file held for this source's check goes with the source, in the same change: nothing is left orphaned (F11).
    // Its queue entry says, in the same change, that the record was removed: it offers only its removal (R282 g).
    if (e.cause?.kind === "acquired-file-mismatch") {
      await destroyHeld(tx, e.cause.held);
      await recordRemovedLine(core, tx, e.cause.findEntryId);
    }
    await writeReviewLine(core, tx, { ...e, status: "resolved", resolvedAt: tx.at, decision: opts.decision ?? "source-removed" });
    done.push(e.id);
  }
  pendingByTx.set(
    tx,
    pending.filter((e) => !done.includes(e.id)),
  );
  return done;
}

/**
 * R282 g (M1): inside the change that removes a source, the line of the queue entry a file was held for: "no-open-copy",
 * reason "record-removed". A queue that cannot be read never stops the source's removal (its line then stays). A torn
 * last line was cut before this change began, by a change of its own (R503 a, R505 b: every caller that removes a
 * source mends the queue first), so the line is always written; a queue still torn here refuses the removal.
 */
async function recordRemovedLine(core: RepoCore, tx: Tx, entryId: string): Promise<void> {
  let next: FindEntry | null;
  try {
    next = await entryLine(core, tx.projectId, entryId, { state: "no-open-copy", reason: { code: "record-removed" } }, ["nextTryAt", "offers"], tx.at);
  } catch {
    return;
  }
  if (!next || next.removed) return;
  await appendFindLinesInTx(core, tx, "update", [next]);
}

/** What a caller queues; the entry's id, project, status and time are filled in. */
export interface ReviewInput {
  /** Only for an entry that must have the same id wherever it is made (FR-1067, a late withdrawal's); else a new one. */
  id?: string;
  sourceId?: string;
  kind?: ReviewEntry["kind"];
  fields: Record<string, string>;
  reasons: string[];
  confidence?: number;
  method?: string;
  candidates?: unknown[];
  duplicateOf?: { sourceId: string; reason: string };
  hints?: string[];
  batchId?: string;
  cause?: ReviewCause;
  heldFile?: HeldFileFacts;
  leftOut?: LeftOutLookup[];
}

/** A `review_items` row; `payload` is what the persistent index may hold (when `encrypted`: no reasons, candidates or hints, and of a duplicate its id alone). */
export interface ReviewItemRow {
  id: string;
  projectId: string;
  sourceId?: string;
  batchId?: string;
  kind: ReviewEntry["kind"];
  status: ReviewEntry["status"];
  payload: Record<string, unknown>;
  createdAt: string;
}

export function reviewRow(e: ReviewEntry, encrypted: boolean): ReviewItemRow {
  // FR-1264: the reason given for a duplicate is a text of any content (a line of the file may come from a hand or
  // another program), so an encrypted project's row holds the duplicate's id alone, and no duplicate at all when
  // that id is not a text. The file's sealed line keeps the whole of it; a plain project's row is as it was.
  const dupId: unknown = e.duplicateOf?.sourceId;
  const dup = !e.duplicateOf ? {} : !encrypted ? { duplicateOf: e.duplicateOf } : typeof dupId === "string" ? { duplicateOf: { sourceId: dupId } } : {};
  const safe = {
    fields: e.fields,
    ...(e.confidence !== undefined ? { confidence: e.confidence } : {}),
    ...(e.method ? { method: e.method } : {}),
    ...dup,
  };
  return {
    id: e.id,
    projectId: e.projectId,
    ...(e.sourceId ? { sourceId: e.sourceId } : {}),
    ...(e.batchId ? { batchId: e.batchId } : {}),
    kind: e.kind,
    status: e.status,
    payload: encrypted ? safe : { ...safe, reasons: e.reasons, ...(e.candidates ? { candidates: e.candidates } : {}), ...(e.hints ? { hints: e.hints } : {}) },
    createdAt: e.createdAt,
  };
}

/** Appends a new pending entry inside a running mutation and indexes it after commit. */
export async function appendReviewEntry(
  core: RepoCore,
  tx: Tx,
  input: ReviewInput,
): Promise<ReviewEntry> {
  const st = tx.state;
  const entry: ReviewEntry = {
    id: input.id ?? newId(),
    projectId: st.project.id,
    ...(input.sourceId ? { sourceId: input.sourceId } : {}),
    kind: input.kind ?? "verification",
    status: "pending",
    createdAt: tx.at,
    fields: input.fields,
    reasons: input.reasons,
    ...(input.confidence !== undefined ? { confidence: input.confidence } : {}),
    ...(input.method ? { method: input.method } : {}),
    ...(input.candidates?.length ? { candidates: input.candidates } : {}),
    ...(input.duplicateOf ? { duplicateOf: input.duplicateOf } : {}),
    ...(input.hints?.length ? { hints: input.hints } : {}),
    ...(input.batchId ? { batchId: input.batchId } : {}),
    ...(input.cause ? { cause: input.cause } : {}),
    ...(input.heldFile ? { heldFile: input.heldFile } : {}),
    ...(input.leftOut?.length ? { leftOut: input.leftOut } : {}),
  };
  await writeReviewLine(core, tx, entry);
  return entry;
}

/**
 * Appends a later version of an entry (same id) inside a running mutation, e.g. marking it
 * resolved with the decision taken; the newest line per id wins when the file is read.
 */
export async function appendReviewUpdate(core: RepoCore, tx: Tx, entry: ReviewEntry): Promise<void> {
  await writeReviewLine(core, tx, entry);
}

/** Every review entry of a project (newest version per id); sealed lines need the unlocked key. */
export async function readReviewEntries(core: RepoCore, st: ProjectState): Promise<ReviewEntry[]> {
  const raw = await readMaybe(core.abs(`${st.rel}/${REVIEW_FILE}`));
  if (!raw) return [];
  return parseReviewFile(raw.toString("utf8"), st.project.id, core.encrypted(st) ? core.key(st).key : null).entries;
}

async function writeReviewLine(core: RepoCore, tx: Tx, entry: ReviewEntry): Promise<void> {
  const st = tx.state;
  const json = JSON.stringify(entry);
  const encrypted = core.encrypted(st);
  if (encrypted) {
    const { key, keyId } = core.key(st);
    await tx.appendLine(`${st.rel}/${REVIEW_FILE}`, sealLine(key, keyId, st.project.id, json, PURPOSE));
  } else {
    await tx.appendLine(`${st.rel}/${REVIEW_FILE}`, json, { mode: CHANGE_LOG_MODE });
  }
  const row = reviewRow(entry, encrypted);
  tx.index((sink) => sink.indexReviewItem?.(row));
}

const KINDS: ReadonlySet<unknown> = new Set<ReviewEntry["kind"]>(["verification", "import"]);
const STATUSES: ReadonlySet<unknown> = new Set<ReviewEntry["status"]>(["pending", "resolved"]);
/** An id the entry may lack (absent, null, empty); when it has one, it is a text. */
const textOrNone = (v: unknown): boolean => !v || typeof v === "string";

/**
 * Whether a line of this project's file is a review entry: what the index's table demands of its row (FR-1263;
 * `index/migrations/0001.sql`, `review_items`: a kind and a status of the known words, a date), and ids that can be
 * written there (`reviewRow` passes `sourceId` and `batchId` on as they are). A line without these would stop every
 * rebuild of the index, and would be listed half. The date must be a text although the table would take a number: the
 * type says so, and it is read as a date text (`import/look-again.ts`). Nothing else is asked: entries older builds
 * wrote and fields newer builds add are read as they are.
 */
function isReviewEntry(e: ReviewEntry): boolean {
  return KINDS.has(e.kind) && STATUSES.has(e.status) && typeof e.createdAt === "string" && textOrNone(e.sourceId) && textOrNone(e.batchId);
}

/**
 * Reads a review file's text: the newest entry per id. `key` opens sealed lines (encrypted
 * projects); unreadable lines (not JSON, no id, another project's) are skipped and counted in `skipped`.
 * A readable line of this project that is no review entry (`isReviewEntry`, FR-1263) is left out too and counted apart,
 * in `notEntries`: it stays in the file, no reader sees it, and it does not replace an entry of the same id. It is not
 * added to `skipped`, which a rebuild reports as a folder that could not be read.
 */
export function parseReviewFile(text: string, projectId: string, key: Uint8Array | null): { entries: ReviewEntry[]; skipped: number; notEntries: number } {
  const byId = new Map<string, ReviewEntry>();
  let skipped = 0;
  let notEntries = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const json = key ? openLine(key, projectId, line, PURPOSE) : line;
      const e = JSON.parse(json) as ReviewEntry;
      if (typeof e?.id !== "string" || e.projectId !== projectId) throw new Error("not a review entry of this project");
      if (!isReviewEntry(e)) {
        notEntries++;
        continue;
      }
      byId.set(e.id, e);
    } catch (err) {
      if (err instanceof KeyNotAvailableError) throw err; // a wiped key: locked, not a skipped line (R386 a)
      skipped++;
    }
  }
  return { entries: [...byId.values()], skipped, notEntries };
}

// ---------------------------------------------------------------------------------------------------------------
// Find and acquire (Task F11, R277): a file that did not clearly match its record, held for the researcher.

/** At most this many held files wait in one project (R296 d: 50; declared once in the shared module with its sentence). */
export const FIND_HELD_MAX: number = SHARED_FIND_HELD_MAX;
/** Where held files are kept, in the project's folder. */
export const FIND_HELD_DIR = "find/held";
/** The audit ops of the held file's changes (ids and counts only, R177). */
export const FIND_HELD_OPS = { hold: "project.find.hold", attach: "project.find.held-attach", discard: "project.find.held-discard" } as const;
/** The review entry's own sentence for a file the check did not match (R277 d), declared in the shared module. */
export const HELD_FILE_REASON = HELD_FILE_REVIEW_TEXT;

/**
 * FIND_HELD_MAX files already wait for the researcher's check: the file was not kept. Nothing was written. Its message is
 * the queue's sentence for an entry that waits for a place (R296 d).
 */
export class HeldFileLimitError extends Error {
  override name = "HeldFileLimitError";
  constructor() {
    super(FIND_REASON_TEXT["held-full"]);
  }
}

/** The entry the held file was for is no longer in the queue: nothing was written. */
export class HeldFileEntryGoneError extends Error {
  override name = "HeldFileEntryGoneError";
  constructor() {
    super("That entry is no longer in the queue.");
  }
}

/**
 * Whether a record has a file (R305 c, R310 c): an original that is not destroyed. The ONE predicate for it, used by the
 * hold (inside its change) and by Find and acquire's runner (before it looks for a copy). A linked original whose file
 * is missing still counts: the researcher linked it, and its absence is said where files are shown.
 */
export function sourceHasFile(sf: { assets: readonly Asset[] }): boolean {
  return sf.assets.some((a) => a.role === "original" && a.status !== "destroyed");
}

/**
 * R305 c: the record already has a readable file (the researcher's own, added while the copy was downloaded): there is
 * nothing to ask the researcher about, so nothing is held. Checked inside the hold's change; nothing was written.
 */
export class HeldFileSourceHasFileError extends Error {
  override name = "HeldFileSourceHasFileError";
  constructor() {
    super("This record already has a file. Nothing was changed.");
  }
}

/** The record the held file was found for is no longer in the library: it cannot be attached. Nothing was changed. */
export class HeldFileSourceGoneError extends Error {
  override name = "HeldFileSourceGoneError";
  constructor() {
    super("The record this file was found for is no longer in the library, so the file cannot be added to it. Choose “Not this file” to remove it. Nothing was changed.");
  }
}

/** `find/held/<entryId>.<pdf|epub>`, with `.enc` in an encrypted project (as every encrypted file of a project). */
const heldPath = (entryId: string, kind: "pdf" | "epub", encrypted: boolean) => `${FIND_HELD_DIR}/${entryId}.${kind}${encrypted ? ".enc" : ""}`;
const HELD_RE = /^find\/held\/[0-9a-f-]{36}\.(?:pdf|epub)(?:\.enc)?$/u;
const isHeldEntry = (e: ReviewEntry): e is ReviewEntry & { cause: HeldFileCause } => e.cause?.kind === "acquired-file-mismatch" && HELD_RE.test(e.cause.held);

/** Destroys a held file inside the change (overwritten, then removed, when the change commits); one already gone is passed by. */
async function destroyHeld(tx: Tx, held: string): Promise<void> {
  if (!HELD_RE.test(held)) return;
  const rel = `${tx.state.rel}/${held}`;
  if (await tx.exists(rel)) await tx.destroy(rel);
}

/** The pending held-file entries of a project (inside a change: as the change sees them). */
async function pendingHeld(core: RepoCore, st: ProjectState): Promise<Array<ReviewEntry & { cause: HeldFileCause }>> {
  return (await readReviewEntries(core, st)).filter((e): e is ReviewEntry & { cause: HeldFileCause } => e.status === "pending" && isHeldEntry(e));
}

/**
 * R296 d: how many files wait for the researcher's check in the project now — one read of its review file, outside any
 * change (the runner looks at it before any free-copy service is asked; the hold itself counts again inside its change).
 */
export async function heldWaitingCount(core: RepoCore, projectId: string): Promise<number> {
  const st = core.state(projectId);
  core.assertUnlocked(st);
  return (await pendingHeld(core, st)).length;
}

export interface HoldInput {
  /** The queue entry's new line ("needs-check"): written in the same change. */
  entry: FindEntry;
  /** The source made for the entry (the record the file was checked against). */
  sourceId: string;
  /** The downloaded file (in the work's `find-<entryId>/` folder: in the library's `.tmp`, or in the private folder of this computer). */
  fromPath: string;
  facts: HeldFileFacts;
  /**
   * Task F17 (R329 f): the file was handed over after a start the limit allowed (a fetch through the researcher's
   * library, or later the extension): FIND_HELD_MAX does not refuse it — the start was refused while that many waited,
   * and the file got since is held all the same (the copy part's own count includes it).
   */
  handedOver?: true;
}

/**
 * Task F17 (R329 e): the acquiring method a held file was got by — the one the rules are asked about at its hold and
 * again at "Use this file", and the one the audit names. Only a method a found or handed-over file can have; anything
 * else in a held file's record refuses (fail closed: no other method is ever evaluated in its place).
 */
function heldMethodOf(h: HeldFileFacts): "free_copy" | "library_access" {
  const m = (h.acquired as { method?: unknown } | undefined)?.method;
  if (m === "free_copy" || m === "library_access") return m;
  throw new InvalidInputError("The app does not know how this file was got, so it cannot be kept or used.");
}

/**
 * Holds a file found for a record (R277 b, c; R296 a: every found file, whatever the check said — `facts.why` is
 * "looks-right" for a file the check matched, else why it did not clearly match): the file copied to `find/held/<entryId>.<ext>`
 * (`tx.copyFile`: encrypted in an encrypted project, 0600), its review entry (cause "acquired-file-mismatch", with
 * what the check found) and the queue entry's new line, in ONE governed change (capture of the file's own method —
 * `free_copy`, or `library_access` for a file the library gave (R329 e) — and `store` evaluated and audited, `project.find.hold` with ids and counts only): a crash leaves all of it or none.
 * Refuses, writing nothing: FIND_HELD_MAX files already waiting (HeldFileLimitError); the source already has a
 * readable original (HeldFileSourceHasFileError, R305 c; R470 a: a stored one, or a linked one whose file is there —
 * a source whose only originals are linked files that cannot be found is held for); the entry no longer in the
 * queue (HeldFileEntryGoneError); the entry already holding a file (InvalidInputError: one per entry).
 */
export async function holdMismatchedFile(core: RepoCore, projectId: string, input: HoldInput): Promise<{ reviewId: string; held: string }> {
  core.assertWritable();
  const st = core.state(projectId);
  core.assertUnlocked(st);
  const sf = await readSourceFile(core, st, input.sourceId);
  const eid = input.entry.id;
  const method = heldMethodOf(input.facts);
  const held = heldPath(eid, input.facts.kind, core.encrypted(st));
  let reviewId = "";
  let written: FindEntry[] = [];
  // The queue's line is appended in this change: a torn last line is cut first, by a change of its own (R503 a).
  await mendFindQueueTail(core, projectId);
  await runMutation(
    core,
    projectId,
    [{ action: "capture", capture: { method } }, storeRequest(sf.source.provenance)],
    async (tx) => {
      const pending = await pendingHeld(core, tx.state);
      if (pending.some((e) => e.cause.findEntryId === eid)) throw new InvalidInputError("This entry already holds a file for your check.");
      if (pending.length >= FIND_HELD_MAX && input.handedOver !== true) throw new HeldFileLimitError();
      // R305 c: a source that has a readable original (as this change sees it, so a file added at the same moment is
      // either before it — refused here — or after it) gets no waiting file. R470 a: a source whose only originals are
      // linked files that cannot be found now (the Missing files rule) has none that can be read: its copy is held.
      if ((await originalsReach(core.root, await readSourceFile(core, tx.state, input.sourceId))) === "reachable") throw new HeldFileSourceHasFileError();
      const rel = `${tx.state.rel}/${held}`;
      await tx.mkdir(`${tx.state.rel}/${FIND_HELD_DIR}`);
      await tx.copyFile(input.fromPath, rel, { encrypt: tx.encrypted, mode: CHANGE_LOG_MODE });
      const e = await appendReviewEntry(core, tx, {
        sourceId: input.sourceId,
        kind: "verification",
        fields: {},
        // R296 b: the check's answer as advice, in the shared module's words.
        reasons: [heldFileReviewText(input.facts.why)],
        cause: { kind: "acquired-file-mismatch", findEntryId: eid, held },
        heldFile: input.facts,
      });
      reviewId = e.id;
      written = await appendFindLinesInTx(core, tx, "update", [input.entry]);
      // The entry was removed meanwhile: nothing of this change may stay (no orphaned file or review entry).
      if (!written.length) throw new HeldFileEntryGoneError();
    },
    {
      op: FIND_HELD_OPS.hold,
      entity: { type: "source", id: input.sourceId },
      auditDetails: () => ({ entries: written.map((x) => x.id), count: written.length, states: findStateCounts(written), reviewQueued: [reviewId], held: 1, method }),
    },
  );
  return { reviewId, held };
}

type HeldReview = ReviewEntry & { cause: HeldFileCause; sourceId: string; heldFile: HeldFileFacts };

/**
 * What the asset's provenance records of the check when the researcher uses a held file: the check's own answer —
 * "match" (R296 b, a file that looked right; `@ao/core`'s model has no field for who decided: the review entry's
 * decision "file-attached" and the audit's `project.find.held-attach` say the researcher did), or
 * "accepted-after-mismatch" with why it did not clearly match. R305 a: since R301 only the researcher's decision writes
 * this record, so it always means "the researcher used this file; this is what the app's check had said".
 */
function checkOf(h: HeldFileFacts): NonNullable<AcquiredFrom["check"]> {
  return h.why === "looks-right" ? { result: "match", by: h.by ?? "title" } : { result: "accepted-after-mismatch", why: h.why };
}

/** The pending held-file entry `reviewId` of the project (NotFoundError, ReviewEntryDecidedError, InvalidInputError). */
async function heldEntry(core: RepoCore, st: ProjectState, reviewId: string): Promise<HeldReview> {
  const e = (await readReviewEntries(core, st)).find((x) => x.id === reviewId);
  if (!e || !e.sourceId) throw new NotFoundError("Review entry", reviewId);
  if (!isHeldEntry(e) || !e.heldFile) throw new InvalidInputError("This is not an entry for a file found for its record.");
  if (e.status !== "pending") throw new ReviewEntryDecidedError();
  return e as HeldReview;
}

/**
 * R470 b (FR-490): where the file held for pending entry `reviewId` of the project is, so that the researcher can LOOK at
 * it before deciding: its library-relative place, its kind and whether it is sealed. One read of the review file, no
 * change: nothing is written, nothing audited. A locked project is refused (ProjectLockedError) before the file is read.
 * Whatever else — an unknown entry (another project's included), one that holds no file, one already decided — is the
 * same NotFoundError, naming nothing but the id asked for.
 */
export async function heldFileToLook(core: RepoCore, projectId: string, reviewId: string): Promise<{ rel: string; kind: "pdf" | "epub"; encrypted: boolean }> {
  const st = core.state(projectId);
  core.assertUnlocked(st);
  const e = (await readReviewEntries(core, st)).find((x) => x.id === reviewId);
  if (!e || e.status !== "pending" || !isHeldEntry(e) || !e.heldFile) throw new NotFoundError("Held file", reviewId);
  const kind = /\.epub(?:\.enc)?$/u.test(e.cause.held) ? "epub" : "pdf";
  return { rel: `${st.rel}/${e.cause.held}`, kind, encrypted: e.cause.held.endsWith(".enc") };
}

/** The find entry `entryId` with `patch` (or null when it is no longer in the queue). */
async function entryLine(core: RepoCore, projectId: string, entryId: string, patch: Partial<FindEntry>, drop: Array<keyof FindEntry>, at: string): Promise<FindEntry | null> {
  const cur = (await readFindQueue(core, projectId)).get(entryId);
  if (!cur) return null;
  const out: Record<string, unknown> = { ...cur };
  for (const k of drop) delete out[k];
  Object.assign(out, patch, { updatedAt: at });
  return out as unknown as FindEntry;
}

/**
 * The researcher's decision on a held file (R277; review queue "Use this file" / "Not this file"), ONE governed change
 * each, audited with ids and counts only:
 *  - "attach" (R301: the ONLY way a found file becomes a source's file): the held file becomes an original (its own method,
 *    `free_copy` or `library_access` (R329 e);
 *    its `acquired` record), with the check's answer (`checkOf`: "match" for a file that looked right, R296 b, else
 *    `{ result: "accepted-after-mismatch", why }` — the researcher accepted it after the check failed); the held copy goes; the review entry is resolved ("file-attached"); the queue
 *    entry is "in-library". Capture of that method and `store` are evaluated as for any added original. A source that is
 *    no longer there refuses (HeldFileSourceGoneError) and nothing changes.
 *  - "discard": the held copy is destroyed (overwritten, then removed); the review entry is resolved
 *    ("file-discarded"); the queue entry is "no-open-copy" with the reason that the researcher said the file was not
 *    this work ("not-this-file").
 * A locked project is refused before anything is read; a second decision is ReviewEntryDecidedError.
 */
export async function resolveHeldFile(core: RepoCore, projectId: string, reviewId: string, decision: "attach" | "discard"): Promise<{ entry: FindEntry | null; asset?: Asset }> {
  core.assertWritable();
  if (decision !== "attach" && decision !== "discard") throw new InvalidInputError("The decision is to use the file or not.");
  const st = core.state(projectId);
  core.assertUnlocked(st);
  const first = await heldEntry(core, st, reviewId);
  let line: FindEntry | null = null;
  let asset: Asset | undefined;
  if (decision === "attach") {
    if (!st.sources.has(first.sourceId)) throw new HeldFileSourceGoneError();
    // R329 e: the rules are asked about the method the held file itself records (a library's file: library_access).
    const method = heldMethodOf(first.heldFile);
    const sf = await readSourceFile(core, st, first.sourceId);
    // The queue's line is appended in the change below: a torn last line is cut first, by a change of its own (R503 a).
    await mendFindQueueTail(core, projectId);
    await runMutation(
      core,
      projectId,
      [{ action: "capture", capture: { method } }, storeRequest(sf.source.provenance)],
      async (tx) => {
        const e = await heldEntry(core, tx.state, reviewId);
        if (!tx.state.sources.has(e.sourceId)) throw new HeldFileSourceGoneError();
        // The entry as this change sees it must name the method the rules were just asked about.
        if (heldMethodOf(e.heldFile) !== method) throw new InvalidInputError("The app does not know how this file was got, so it cannot be kept or used.");
        const rel = `${tx.state.rel}/${e.cause.held}`;
        if (!(await tx.exists(rel))) throw new NotFoundError("Held file", reviewId);
        const kind = e.heldFile.kind;
        asset = await addOriginalInTx(core, tx, e.sourceId, {
          fromPath: core.abs(rel),
          ...(tx.encrypted ? { fromEncrypted: true } : {}),
          kind: kindFor(kind),
          ext: kind,
          mime: mimeFor(kind),
          // R347 c: a free copy fetched in the app's own window is a "fetched copy" (no service gave it).
          label: `${method === "library_access" ? "library copy" : e.heldFile.acquired.via === "sign-in-window" ? "fetched copy" : "free copy"} ${eventDay(tx.at)}`,
          acquired: { ...e.heldFile.acquired, check: checkOf(e.heldFile) },
        });
        await tx.trash(rel);
        await writeReviewLine(core, tx, { ...e, status: "resolved", resolvedAt: tx.at, decision: "file-attached" });
        // R470 a: in the library now, the researcher's "Get a copy for this source" is not kept.
        const next = await entryLine(core, projectId, e.cause.findEntryId, { state: "in-library" }, ["reason", "nextTryAt", "copyDespiteLink"], tx.at);
        line = next ? ((await appendFindLinesInTx(core, tx, "update", [next]))[0] ?? null) : null;
      },
      {
        op: FIND_HELD_OPS.attach,
        entity: { type: "source", id: first.sourceId },
        auditDetails: () => ({ reviewEntry: reviewId, entries: [first.cause.findEntryId], count: line ? 1 : 0, ...(asset ? { asset: asset.id } : {}), method }),
      },
    );
    return { entry: line, ...(asset ? { asset } : {}) };
  }
  await mendFindQueueTail(core, projectId);
  await runMutation(
    core,
    projectId,
    { action: "store", store: { identifiable: false, hasLocation: false } },
    async (tx) => {
      const e = await heldEntry(core, tx.state, reviewId);
      await destroyHeld(tx, e.cause.held);
      await writeReviewLine(core, tx, { ...e, status: "resolved", resolvedAt: tx.at, decision: "file-discarded" });
      // R483 c: after "Not this file" the researcher's "Get a copy for this source" is not kept either.
      const next = await entryLine(core, projectId, e.cause.findEntryId, { state: "no-open-copy", reason: { code: "not-this-file" } }, ["nextTryAt", "copyDespiteLink"], tx.at);
      line = next ? ((await appendFindLinesInTx(core, tx, "update", [next]))[0] ?? null) : null;
    },
    { op: FIND_HELD_OPS.discard, entity: { type: "source", id: first.sourceId }, auditDetails: () => ({ reviewEntry: reviewId, entries: [first.cause.findEntryId], count: line ? 1 : 0 }) },
  );
  return { entry: line };
}

/**
 * Removes an entry from the queue and, in the SAME change (R277 c), destroys the file held for it and resolves its
 * review entry ("entry-removed"): nothing is ever left orphaned. Audited as `project.find.remove` with ids and
 * counts only. An entry not in the queue (or already removed) writes nothing.
 */
export async function removeFindEntryWithHeld(core: RepoCore, projectId: string, entry: FindEntry): Promise<void> {
  core.assertWritable();
  const st = core.state(projectId);
  core.assertUnlocked(st);
  let written: FindEntry[] = [];
  let resolved: string[] = [];
  // The queue's line is appended in the change below: a torn last line is cut first, by a change of its own (R503 a).
  await mendFindQueueTail(core, projectId);
  try {
    await runMutation(
      core,
      projectId,
      { action: "store", store: { identifiable: false, hasLocation: false } },
      async (tx) => {
        written = await appendFindLinesInTx(core, tx, "remove", [{ ...entry, updatedAt: tx.at }]);
        if (!written.length) throw new NothingRemoved();
        resolved = [];
        for (const e of await pendingHeld(core, tx.state)) {
          if (e.cause.findEntryId !== entry.id) continue;
          await destroyHeld(tx, e.cause.held);
          await writeReviewLine(core, tx, { ...e, status: "resolved", resolvedAt: tx.at, decision: "entry-removed" });
          resolved.push(e.id);
        }
      },
      {
        op: FIND_QUEUE_OPS.remove,
        entity: { type: "project", id: projectId },
        auditDetails: () => ({ entries: written.map((x) => x.id), count: written.length, states: findStateCounts(written), ...(resolved.length ? { reviewResolved: resolved, heldDiscarded: resolved.length } : {}) }),
      },
    );
  } catch (err) {
    if (err instanceof NothingRemoved) return;
    throw err;
  }
}
class NothingRemoved extends Error {}
