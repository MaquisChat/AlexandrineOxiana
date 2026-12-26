/** Fieldwork entities (spec 3.6): participants, sessions, consent records, source links. */
import { ConsentRecord, Participant, Session, newId, type Change, type SourceFile } from "@ao/core";
import { FieldworkInUseError, InvalidInputError, NotFoundError, PolicyDeniedError, ProjectLockedError } from "./errors.js";
import { runMutation, type MutateRequest } from "./mutate.js";
import { FIND_HELD_OPS, WITHDRAWAL_REVIEWED_OP, appendReviewEntry, readReviewEntries, reviewCauseOf, type ReviewEntry } from "./review.js";
import { isUnlocked, readFullData, writeProjectData } from "./projects.js";
import { decryptBytes, openLine, readMaybe } from "./io.js";
import { loadPseudonyms, nextParticipantCode } from "./pseudonyms.js";
import { flagIfWithdrawn, linkedParticipants } from "./withdrawn.js";
import { createHash } from "node:crypto";
import * as fsp from "node:fs/promises";
import { join } from "node:path";
import { AuditStore } from "./audit-store.js";
import { KeyNotAvailableError } from "../crypto/format.js";
import { encName, eventDay, type AuditEvent } from "@ao/core";
import type { ProjectJson } from "./state.js";
import { editSource, readSourceFile, storeRequest } from "./sources.js";
import type { ProjectState, RepoCore } from "./state.js";
import { auditedReasonIn } from "./audit-reasons.js";
import { PURPOSE_IMPORT_JOURNAL } from "./sealed-purposes.js";

export interface ParticipantInput {
  /** Defaults to the next `P-NNN` code. */
  code?: string;
  /** Identifying details (governed). Stored encrypted in encrypted projects. */
  details?: Record<string, string>;
  /** Legal basis for holding the details (required by most profiles when details are given). */
  legalBasis?: string;
}

export async function createParticipant(core: RepoCore, projectId: string, input: ParticipantInput): Promise<Participant> {
  core.assertWritable();
  const identifiable = !!input.details && Object.keys(input.details).length > 0;
  return runMutation(
    core,
    projectId,
    { action: "store", store: { identifiable, hasLocation: false, ...(input.legalBasis ? { legalBasis: input.legalBasis } : {}) } },
    async (tx) => {
      const data = await readFullData(core, tx.state);
      const taken = await takenCodes(core, tx.state, data);
      const code = input.code ?? nextParticipantCode(data.participants, taken.all);
      assertCodeFree(taken, code);
      const p = Participant.parse({ id: newId(), projectId, code, consentIds: [], ...(identifiable ? { details: input.details } : {}) });
      tx.entity("participant", p.id);
      data.participants.push(p);
      await writeProjectData(core, tx, data);
      tx.record("participant", p.id, null, p);
      return p;
    },
    { op: "participant.create" },
  );
}

export interface SessionInput {
  date: string;
  /** A place name (not coordinates); stored encrypted in encrypted projects. */
  place?: string;
  participantIds?: string[];
  notes?: string;
  /** Legal basis for holding place/notes (required by most profiles when they are given). */
  legalBasis?: string;
}

export async function createSession(core: RepoCore, projectId: string, input: SessionInput): Promise<Session> {
  core.assertWritable();
  // Where fieldwork happened and what was noted there can identify people.
  const identifiable = !!input.place?.trim() || !!input.notes?.trim();
  return runMutation(
    core,
    projectId,
    { action: "store", store: { identifiable, hasLocation: false, ...(input.legalBasis ? { legalBasis: input.legalBasis } : {}) } },
    async (tx) => {
      const data = await readFullData(core, tx.state);
      for (const id of input.participantIds ?? []) {
        if (!data.participants.some((p) => p.id === id)) throw new NotFoundError("Participant", id);
      }
      const s = Session.parse({
        id: newId(),
        projectId,
        date: input.date,
        participantIds: input.participantIds ?? [],
        ...(input.place !== undefined ? { place: input.place } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
      });
      tx.entity("session", s.id);
      data.sessions.push(s);
      await writeProjectData(core, tx, data);
      tx.record("session", s.id, null, s);
      return s;
    },
    { op: "session.create" },
  );
}

export interface ConsentInput {
  participantId: string;
  scope: string;
  date: string;
  expires?: string;
  documentAssetId?: string;
}

export async function createConsent(core: RepoCore, projectId: string, input: ConsentInput): Promise<ConsentRecord> {
  core.assertWritable();
  return runMutation(
    core,
    projectId,
    { action: "store", store: { identifiable: false, hasLocation: false } },
    async (tx) => {
      const data = await readFullData(core, tx.state);
      const p = data.participants.find((x) => x.id === input.participantId);
      if (!p) throw new NotFoundError("Participant", input.participantId);
      const c = ConsentRecord.parse({ id: newId(), projectId, ...input });
      tx.entity("consent", c.id);
      data.consents.push(c);
      const before = structuredClone(p);
      p.consentIds = [...p.consentIds, c.id];
      await writeProjectData(core, tx, data);
      tx.record("consent", c.id, null, c);
      tx.record("participant", p.id, before, p);
      return c;
    },
    { op: "consent.create" },
  );
}

/** Adds participants and/or sets the session of a source. */
export async function linkSourceToFieldwork(
  core: RepoCore,
  projectId: string,
  sourceId: string,
  link: { participantIds?: string[]; sessionId?: string },
): Promise<SourceFile> {
  core.assertWritable();
  const st = core.state(projectId);
  core.assertUnlocked(st);
  const current = await readSourceFile(core, st, sourceId);
  return runMutation(
    core,
    projectId,
    storeRequest(current.source.provenance),
    async (tx) => {
      const data = await readFullData(core, tx.state);
      for (const id of link.participantIds ?? []) {
        if (!data.participants.some((p) => p.id === id)) throw new NotFoundError("Participant", id);
      }
      if (link.sessionId !== undefined && !data.sessions.some((s) => s.id === link.sessionId)) {
        throw new NotFoundError("Session", link.sessionId);
      }
      const before = (await readSourceFile(core, tx.state, sourceId)).source;
      const sf = await editSource(core, tx, sourceId, (s) => ({
        ...s,
        participantIds: [...new Set([...s.participantIds, ...(link.participantIds ?? [])])],
        ...(link.sessionId !== undefined ? { sessionId: link.sessionId } : {}),
      }));
      await flagIfWithdrawn(core, tx, data, sourceId, sf.source, before);
      return sf;
    },
    { op: "source.fieldwork", entity: { type: "source", id: sourceId } },
  );
}

/** Fieldwork records. Identifying fields of a locked encrypted project are left out. */
export async function getFieldwork(
  core: RepoCore,
  projectId: string,
): Promise<{ participants: Participant[]; sessions: Session[]; consents: ConsentRecord[]; complete: boolean }> {
  const st = core.state(projectId);
  const was = isUnlocked(core, projectId);
  const data = await readFullData(core, st, true);
  const complete = isUnlocked(core, projectId);
  // Locked (or being locked) while the identifying fields were read: refused as locked, never those fields handed
  // out after the lock under "incomplete" (R435 e).
  if (was && !complete) throw new ProjectLockedError(projectId);
  return { participants: data.participants, sessions: data.sessions, consents: data.consents, complete };
}

/** Every code given in this project: participants', retired ones, and the pseudonym map's (R117 C1). */
async function takenCodes(core: RepoCore, st: ProjectState, data: ProjectJson): Promise<{ all: string[]; retired: Set<string>; mapped: Set<string> }> {
  const mapped = new Set<string>();
  if (core.encrypted(st)) for (const code of (await loadPseudonyms(core, st)).values()) mapped.add(code.toLowerCase());
  const retired = new Set((data.retiredParticipantCodes ?? []).map((c) => c.toLowerCase()));
  return { all: [...data.participants.map((p) => p.code), ...(data.retiredParticipantCodes ?? []), ...mapped], retired, mapped: new Set([...mapped, ...data.participants.map((p) => p.code.toLowerCase())]) };
}

function assertCodeFree(taken: { retired: Set<string>; mapped: Set<string> }, code: string): void {
  if (!code.trim()) throw new InvalidInputError("A participant code cannot be empty");
  const k = code.toLowerCase();
  if (taken.retired.has(k)) throw new InvalidInputError(`Participant code ${code} was retired when its participant was deleted, and is never given again`);
  if (taken.mapped.has(k)) throw new InvalidInputError(`Participant code ${code} is already in use`);
}

const NOT_IDENTIFYING: MutateRequest = { action: "store", store: { identifiable: false, hasLocation: false } };

function storeOf(identifiable: boolean, legalBasis: string | undefined): MutateRequest {
  return { action: "store", store: { identifiable, hasLocation: false, ...(legalBasis ? { legalBasis } : {}) } };
}

/** The data changed between the policy check and the change itself: nothing was written. */
const CHANGED_MEANWHILE = "This record changed while it was being saved; nothing was changed. Try again";

/** Changes to a participant: `null` clears the identifying details. The code never changes (R117 C1). */
export interface ParticipantPatch {
  /** Accepted only when it is the participant's current code: codes are immutable. */
  code?: string;
  details?: Record<string, string> | null;
  legalBasis?: string;
}

/** Governed update of a participant's details (R97). Its code is immutable (R117 C1). */
export async function updateParticipant(core: RepoCore, projectId: string, id: string, patch: ParticipantPatch): Promise<Participant> {
  core.assertWritable();
  // The policy request is decided from what the change will hold; re-checked inside the change.
  const willHold = (current: Participant | undefined) => {
    const details = patch.details === undefined ? current?.details : patch.details;
    return !!details && Object.keys(details).length > 0;
  };
  const identifiable = willHold((await readFullData(core, core.state(projectId), true)).participants.find((p) => p.id === id));
  return runMutation(
    core,
    projectId,
    storeOf(identifiable, patch.legalBasis),
    async (tx) => {
      const data = await readFullData(core, tx.state);
      const p = data.participants.find((x) => x.id === id);
      if (!p) throw new NotFoundError("Participant", id);
      if (willHold(p) && !identifiable) throw new InvalidInputError(CHANGED_MEANWHILE);
      const before = structuredClone(p);
      if (patch.code !== undefined && patch.code !== p.code) {
        throw new InvalidInputError(`Participant codes cannot be changed once given (${p.code}): sources, citations and the pseudonym map refer to it`);
      }
      if (patch.details !== undefined) {
        if (patch.details && Object.keys(patch.details).length > 0) p.details = patch.details;
        else delete p.details;
      }
      Participant.parse(p);
      await writeProjectData(core, tx, data);
      tx.record("participant", id, before, p);
      return p;
    },
    { op: "participant.update", entity: { type: "participant", id } },
  );
}

/** Changes to a session: `null` clears place or notes. */
export interface SessionPatch {
  date?: string;
  place?: string | null;
  participantIds?: string[];
  notes?: string | null;
  legalBasis?: string;
}

/** Governed update of a session (R97); the participants named must exist. */
export async function updateSession(core: RepoCore, projectId: string, id: string, patch: SessionPatch): Promise<Session> {
  core.assertWritable();
  const willHold = (current: Session | undefined) => {
    const place = patch.place === undefined ? current?.place : patch.place;
    const notes = patch.notes === undefined ? current?.notes : patch.notes;
    return !!place?.trim() || !!notes?.trim();
  };
  const identifiable = willHold((await readFullData(core, core.state(projectId), true)).sessions.find((s) => s.id === id));
  return runMutation(
    core,
    projectId,
    storeOf(identifiable, patch.legalBasis),
    async (tx) => {
      const data = await readFullData(core, tx.state);
      const s = data.sessions.find((x) => x.id === id);
      if (!s) throw new NotFoundError("Session", id);
      if (willHold(s) && !identifiable) throw new InvalidInputError(CHANGED_MEANWHILE);
      const before = structuredClone(s);
      for (const pid of patch.participantIds ?? []) {
        if (!data.participants.some((p) => p.id === pid)) throw new NotFoundError("Participant", pid);
      }
      if (patch.date !== undefined) s.date = patch.date;
      if (patch.participantIds !== undefined) s.participantIds = [...new Set(patch.participantIds)];
      for (const key of ["place", "notes"] as const) {
        const v = patch[key];
        if (v === undefined) continue;
        if (v === null || v === "") delete s[key];
        else s[key] = v;
      }
      Session.parse(s);
      await writeProjectData(core, tx, data);
      tx.record("session", id, before, s);
      // A participant added to the session reaches the session's sources (R117 I1).
      if (patch.participantIds !== undefined) {
        const beforeData = { ...data, sessions: data.sessions.map((x) => (x.id === id ? before : x)) };
        for (const sid of tx.state.sources.keys()) {
          const src = (await readSourceFile(core, tx.state, sid)).source;
          if (src.sessionId !== id) continue;
          const had = linkedParticipants(beforeData, src);
          await flagIfWithdrawn(core, tx, data, sid, src, { participantIds: [...had] });
        }
      }
      return s;
    },
    { op: "session.update", entity: { type: "session", id } },
  );
}

/**
 * Changes to a consent record: `null` clears the expiry. The document is set only by attaching a
 * form (attachConsentDocument); it can be detached (`documentAssetId: null`) with a reason (R117 I3).
 */
export interface ConsentPatch {
  scope?: string;
  date?: string;
  expires?: string | null;
  documentAssetId?: null;
  /** Required when detaching the document; recorded on the audit event. */
  detachReason?: string;
}

/** Governed update of a consent record (R97); a withdrawn record cannot be changed. */
export async function updateConsent(core: RepoCore, projectId: string, id: string, patch: ConsentPatch): Promise<ConsentRecord> {
  core.assertWritable();
  const docPatch = (patch as { documentAssetId?: unknown }).documentAssetId;
  if (docPatch !== undefined && docPatch !== null) {
    throw new InvalidInputError("A consent record's document is set by attaching the signed form, not by editing the record");
  }
  const detaching = docPatch === null;
  if (detaching && !patch.detachReason?.trim()) throw new InvalidInputError("Detaching the signed form from a consent record needs a reason");
  return runMutation(
    core,
    projectId,
    NOT_IDENTIFYING,
    async (tx) => {
      const data = await readFullData(core, tx.state);
      const c = data.consents.find((x) => x.id === id);
      if (!c) throw new NotFoundError("Consent record", id);
      if (c.withdrawn) throw new InvalidInputError("This consent was withdrawn; the record is kept as it was and cannot be changed");
      // R463 M2: a form already gone (detached from another window) is not "detached" again: nothing written or audited.
      if (detaching && !c.documentAssetId) throw new InvalidInputError(NOTHING_TO_DETACH);
      const before = structuredClone(c);
      if (patch.scope !== undefined) c.scope = patch.scope;
      if (patch.date !== undefined) c.date = patch.date;
      if (patch.expires !== undefined) {
        if (patch.expires === null || patch.expires === "") delete c.expires;
        else c.expires = patch.expires;
      }
      if (detaching && c.documentAssetId) {
        c.detachedAssetIds = [...new Set([...(c.detachedAssetIds ?? []), c.documentAssetId])];
        delete c.documentAssetId;
      }
      const parsed = ConsentRecord.safeParse(c);
      if (!parsed.success) throw new InvalidInputError("The consent record is not valid (check the dates)");
      await writeProjectData(core, tx, data);
      tx.record("consent", id, before, c);
      return c;
    },
    {
      op: detaching ? "consent.document-detach" : "consent.update",
      entity: { type: "consent", id },
      // R362 b: in an encrypted project the audit entry holds the reason's keyed digest (R369 b), its text is sealed in this change.
      ...(detaching
        ? {
            auditDetails: () => auditedReasonIn(core, core.state(projectId), patch.detachReason!.trim()),
            sealedReason: patch.detachReason!.trim(),
          }
        : {}),
    },
  );
}

/** A detach asked of a consent record with no signed form attached (R463 M2). */
export const NOTHING_TO_DETACH = "That form was no longer attached. Nothing was changed.";

/** The consent already holds a different form (R119 I-b). */
export const DETACH_FIRST = "This consent record already has a signed form. Detach the current form first, and give a reason";
/** The form was deliberately detached (R119 I-a). */
export const DETACHED_FORM = "This form was detached from the consent record; re-attach it explicitly if it belongs there";

/**
 * Package-internal (attachConsentDocument, the reconciler): records the signed form's asset on the
 * consent. Refused when another form is attached (detach it first), or when this asset was detached
 * and `reattach` is not set; a re-attach is audited as `consent.document-reattach` (R119).
 */
export async function setConsentDocument(core: RepoCore, projectId: string, id: string, assetId: string, opts: { reattach?: boolean } = {}): Promise<ConsentRecord> {
  core.assertWritable();
  let reattached = false;
  return runMutation(
    core,
    projectId,
    NOT_IDENTIFYING,
    async (tx) => {
      const data = await readFullData(core, tx.state);
      const c = data.consents.find((x) => x.id === id);
      if (!c) throw new NotFoundError("Consent record", id);
      if (c.withdrawn) throw new InvalidInputError("This consent was withdrawn; the record is kept as it was and cannot be changed");
      if (c.documentAssetId === assetId) return c;
      if (c.documentAssetId) throw new InvalidInputError(DETACH_FIRST);
      const detached = c.detachedAssetIds?.includes(assetId) ?? false;
      if (detached && !opts.reattach) throw new InvalidInputError(DETACHED_FORM);
      reattached = detached;
      const before = structuredClone(c);
      c.documentAssetId = assetId;
      if (detached) {
        c.detachedAssetIds = c.detachedAssetIds!.filter((x) => x !== assetId);
        if (!c.detachedAssetIds.length) delete c.detachedAssetIds;
      }
      ConsentRecord.parse(c);
      await writeProjectData(core, tx, data);
      tx.record("consent", id, before, c);
      return c;
    },
    { op: "consent.document", entity: { type: "consent", id }, auditDetails: () => (reattached ? { op: "consent.document-reattach" } : {}) },
  );
}

/** Sources linked to `participantId`: directly, or through a session that includes them (R117 I1). */
async function sourcesOfParticipant(core: RepoCore, st: ProjectState, data: ProjectJson, participantId: string): Promise<string[]> {
  const out: string[] = [];
  for (const sid of st.sources.keys()) {
    const sf = await readSourceFile(core, st, sid);
    if (linkedParticipants(data, sf.source).has(participantId)) out.push(sid);
  }
  return out;
}

/**
 * Withdraws a consent (R97): the record is marked withdrawn (kept as evidence, with the reason —
 * sealed in encrypted projects), and every source linked to the participant (directly or through a
 * session) is queued for review. Nothing is deleted; the researcher decides what happens to each
 * source. Sources linked to the participant later are queued when they are linked (R117 I1).
 * Audited as `consent.withdraw` with the number of sources flagged (no names).
 */
export async function withdrawConsent(
  core: RepoCore,
  projectId: string,
  id: string,
  opts: { reason?: string } = {},
): Promise<{ consent: ConsentRecord; flaggedSourceIds: string[] }> {
  core.assertWritable();
  let flagged = 0;
  return runMutation(
    core,
    projectId,
    NOT_IDENTIFYING,
    async (tx) => {
      const data = await readFullData(core, tx.state);
      const c = data.consents.find((x) => x.id === id);
      if (!c) throw new NotFoundError("Consent record", id);
      if (c.withdrawn) throw new InvalidInputError("This consent was already withdrawn");
      const p = data.participants.find((x) => x.id === c.participantId);
      const before = structuredClone(c);
      const reason = opts.reason?.trim();
      c.withdrawn = { at: tx.at, ...(reason ? { reason } : {}) };
      await writeProjectData(core, tx, data);
      tx.record("consent", id, before, c);
      const sourceIds = await sourcesOfParticipant(core, tx.state, data, c.participantId);
      for (const sourceId of sourceIds) {
        await appendReviewEntry(core, tx, {
          sourceId,
          kind: "verification",
          cause: { kind: "consent-withdrawal", consentIds: [c.id] },
          fields: {},
          reasons: [withdrawalReason(p?.code, c, tx.at)],
        });
      }
      flagged = sourceIds.length;
      return { consent: c, flaggedSourceIds: sourceIds };
    },
    { op: "consent.withdraw", entity: { type: "consent", id }, auditDetails: () => ({ flaggedSources: flagged }) },
  );
}

/** What the review entry of a withdrawal (made at `at`) says. */
function withdrawalReason(code: string | undefined, c: ConsentRecord, at: string): string {
  const why = c.withdrawn?.reason ? ` (${c.withdrawn.reason})` : "";
  return (
    `Consent from participant ${code ?? "(unknown)"} (scope: ${c.scope}) was withdrawn on ${eventDay(at)}${why}. ` +
    "Decide whether this source may still be kept or used; nothing has been deleted."
  );
}

/** Whether a review entry, open or decided, is of consent `c`'s withdrawal (one from before causes were recorded, R176 3: any withdrawal made by then). */
function isOfWithdrawal(e: ReviewEntry, c: ConsentRecord): boolean {
  const cause = reviewCauseOf(e);
  if (cause?.kind !== "consent-withdrawal" || !c.withdrawn) return false;
  return cause.consentIds.length ? cause.consentIds.includes(c.id) : c.withdrawn.at <= e.createdAt;
}

/** The same id on every computer for the late entry of a source and a consent, so that two of them never count as two entries. */
function lateEntryId(projectId: string, sourceId: string, consentId: string): string {
  const h = createHash("sha256").update(["late-withdrawal", projectId, sourceId, consentId].join("\n")).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * What the project's change log says of links made after a withdrawal (each put the source up for review in the same change):
 * the consents whose withdrawal the log names, and for each such link the sources of which at least one must be on the
 * review list for that consent. (Usually one; several when a person was added to a session: the log names the session's
 * sources, but one of them may not have been here then.)
 */
async function linkedAfterWithdrawal(core: RepoCore, st: ProjectState, consents: readonly ConsentRecord[]): Promise<{ named: Set<string>; put: Array<{ consentId: string; anyOf: string[] }> }> {
  const dir = core.abs(`${st.rel}/changes`);
  const key = core.encrypted(st) ? core.key(st).key : null;
  const months = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
  const changes: Change[] = [];
  for (const m of months.filter((e) => e.isFile() && e.name.endsWith(".jsonl")).map((e) => e.name).sort()) {
    for (const line of (await fsp.readFile(join(dir, m), "utf8")).split("\n")) {
      if (!line.trim()) continue;
      try {
        const c = JSON.parse(key ? openLine(key, st.project.id, line) : line) as Change;
        if (["source", "session", "consent"].includes(c.entity.type)) changes.push(c);
      } catch (err) {
        if (err instanceof KeyNotAvailableError) throw err; // locked meanwhile: nothing is known
        // a line cut off or damaged: left out
      }
    }
  }
  type Links = { participantIds?: string[]; sessionId?: string };
  const sources = new Map<string, Links>();
  const sessions = new Map<string, Links>();
  const people = (s: Links | undefined) => new Set([...(s?.participantIds ?? []), ...((s?.sessionId && sessions.get(s.sessionId)?.participantIds) || [])]);
  const named = new Set<string>();
  const put: Array<{ consentId: string; anyOf: string[] }> = [];
  for (let i = 0; i < changes.length; ) {
    const { entity, at } = changes[i]!;
    // The lines of one change of one record together: a person may move from the source's own links to its session's.
    const lines: Change[] = [];
    while (i < changes.length && changes[i]!.entity.type === entity.type && changes[i]!.entity.id === entity.id && changes[i]!.at === at) lines.push(changes[i++]!);
    if (entity.type === "consent") {
      if (lines.some((c) => c.field === "/withdrawn" && !c.removed)) named.add(entity.id);
      continue;
    }
    const all = entity.type === "source" ? sources : sessions;
    const reached = entity.type === "source" ? [entity.id] : [...sources].filter(([, s]) => s.sessionId === entity.id).map(([id]) => id);
    const before = reached.map((id) => people(sources.get(id)));
    for (const c of lines) {
      if (c.op === "delete") all.delete(entity.id);
      else if (c.op === "create") all.set(entity.id, c.value as Links);
      else if (c.field === "/participantIds" || c.field === "/sessionId") all.set(entity.id, { ...all.get(entity.id), [c.field.slice(1)]: c.value });
    }
    for (const c of consents) {
      if (!named.has(c.id)) continue;
      const anyOf = reached.filter((id, n) => people(sources.get(id)).has(c.participantId) && !before[n]!.has(c.participantId));
      if (anyOf.length) put.push({ consentId: c.id, anyOf });
    }
  }
  return { named, put };
}

/** Whether an entry of the project's log says that something was on the review list. */
function saysListed(e: AuditEvent): boolean {
  const d = e.details;
  if (!d || e.decision?.result === "deny") return false;
  return (typeof d.op === "string" && (d.op.startsWith("review.") || d.op === FIND_HELD_OPS.hold)) || Number(d.flaggedSources ?? 0) > 0 || d.reviewQueued !== undefined || d.reviewResolved !== undefined;
}

/**
 * Whether the journal of an import names a source that it put up for review as it made it (the audit log does not say so),
 * and the review list has no entry for it, open or decided. A source is made by one import only, so an entry is that
 * import's by its source; its batch is not compared, since a profile's capture journals here too and its entries are a
 * capture's, without a batch. The entries of a withdrawal and of a file held for a check say nothing of the import's.
 * No entry ever leaves the list: one that was decided, merged into another source or undone with its import is still on
 * it; but one whose line is damaged for good counts as missing, so that nothing late is put up in that project (the safe
 * side, as for the entries that the log names). A restored copy gives a source the same new id in both files (one that was removed keeps its old id in both).
 */
async function importNamesUnlisted(core: RepoCore, st: ProjectState, entries: readonly ReviewEntry[]): Promise<boolean> {
  const listed = new Set(entries.filter((e) => e.kind === "import" || reviewCauseOf(e)?.kind === "capture-conflict").map((e) => e.sourceId));
  const dir = core.abs(`${st.rel}/imports`);
  const key = core.encrypted(st) ? core.key(st).key : null;
  for (const n of await fsp.readdir(dir).catch(() => [] as string[])) {
    if (!/^batch-\d+$/.test(n)) continue;
    for (const line of ((await readMaybe(join(dir, n, "journal.jsonl")))?.toString("utf8") ?? "").split("\n")) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(key ? openLine(key, st.project.id, line, PURPOSE_IMPORT_JOURNAL) : line) as { outcome?: unknown; sourceId?: string };
        // A line that names no source can only say that there was a list.
        if (e.outcome === "needs-review" && (e.sourceId ? !listed.has(e.sourceId) : !entries.length)) return true;
      } catch (err) {
        if (err instanceof KeyNotAvailableError) throw err; // locked meanwhile: nothing is known
        // a line cut off or damaged: left out
      }
    }
  }
  return false;
}

/**
 * Whether the review list is older than the project's log: the log names an entry that is not on it, or a decision that it
 * does not show. An import item's decision is logged with its source only. What was logged before a restore counts for
 * nothing: the copy's entries have new ids, and its log keeps the old ones.
 */
export function reviewListIsOlder(entries: readonly ReviewEntry[], events: readonly AuditEvent[]): boolean {
  const named = new Set<unknown>();
  const decided = new Set<unknown>();
  const decidedItems = new Set<string>();
  for (const e of events) {
    if (e.action === "project.restored") for (const s of [named, decided, decidedItems]) s.clear();
    const d = e.details;
    if (!d || e.decision?.result === "deny") continue;
    if (d.reviewEntry !== undefined) (d.op === WITHDRAWAL_REVIEWED_OP || d.op === FIND_HELD_OPS.attach || d.op === FIND_HELD_OPS.discard ? decided : named).add(d.reviewEntry);
    for (const q of [d.reviewQueued ?? []].flat() as Array<string | { entry: string }>) named.add(typeof q === "string" ? q : q.entry);
    const r = (d.reviewResolved ?? []) as string[] | { entries?: string[] };
    for (const id of Array.isArray(r) ? r : (r.entries ?? [])) decided.add(id);
    if (d.op === "review.decide" && e.entity) decidedItems.add(e.entity.id);
  }
  const resolved = entries.filter((e) => e.status === "resolved");
  for (const e of entries) named.delete(e.id);
  for (const e of resolved) {
    decided.delete(e.id);
    if (e.kind === "import" && e.sourceId) decidedItems.delete(e.sourceId);
  }
  return named.size + decided.size + decidedItems.size > 0;
}

/** Thrown inside a change that finds nothing left to do: nothing of it is kept or recorded. */
class NothingLate extends Error {}

/**
 * FR-1067: in a folder that a sync program fills, a source can arrive after the consent of its participant was withdrawn on
 * this computer, which put only the sources it knew up for review. At each opening and unlock every source that is linked
 * to a withdrawn consent and has no entry for it, open or decided, is put up with the words of the withdrawal: one
 * governed change for each consent, audited as the withdrawal is (`flaggedSources`; `late: true`).
 *
 * Left for a later opening while the project's own files are not all here: both logs must name the withdrawal, and the
 * review list must hold as many entries for it as the audit log says were made, and an entry for each link that the change
 * log says was made after a withdrawal, every other entry and decision that the audit log names, and an entry for each
 * source that an import's journal names as waiting for review. A list that is missing is begun only when neither the audit
 * log, nor the journal of an import, nor a source with a field in conflict (always listed, R193 b) says that there was one.
 * Otherwise this would begin a new list over one that is still on its way, and ask again what was decided there. A list
 * that is not empty is not compared with the fields in conflict: a source from before R193 can hold a conflict that was
 * never listed, and would hold its project back for ever; so an older list that lacks only the entry of such a conflict,
 * named nowhere else, is still written into. A source that cannot be read is left out. Rules that refuse the change leave
 * it for a later opening too, without an entry in the log: nobody asked for it.
 */
export async function flagLateLinkedSources(core: RepoCore, projectId: string): Promise<void> {
  const st = core.state(projectId);
  if (core.library.mode !== "read-write" || st.recoveryPending || !isUnlocked(core, projectId)) return;
  const withdrawn = st.data.consents.filter((c) => c.withdrawn);
  if (!withdrawn.length) return;
  const entries = await readReviewEntries(core, st);
  let inConflict = false;
  const seen = new Map(withdrawn.map((c) => [c.id, new Set(entries.filter((e) => isOfWithdrawal(e, c)).map((e) => e.sourceId))]));
  /** The source's participants, from its record alone (this runs at each opening, for every source); undefined when it cannot be read. */
  const linked = async (data: ProjectJson, id: string): Promise<Set<string> | undefined> => {
    const folder = st.sources.get(id);
    if (folder === undefined) return undefined;
    const k = core.encrypted(st) ? core.key(st) : null;
    try {
      const raw = await readMaybe(core.abs(`${folder}/${k ? "source.json.enc" : "source.json"}`));
      if (!raw) return undefined;
      const text = k ? await decryptBytes((keyId) => (keyId === k.keyId ? k.key : undefined), raw) : raw;
      const { source, verification } = JSON.parse(text.toString("utf8")) as { source: { participantIds?: string[]; sessionId?: string }; verification?: Record<string, { status?: string }> };
      if (Object.values(verification ?? {}).some((v) => v?.status === "conflict")) inConflict = true;
      return linkedParticipants(data, { participantIds: source.participantIds ?? [], sessionId: source.sessionId });
    } catch {
      return undefined;
    }
  };
  const late = new Map<string, string[]>();
  for (const id of st.sources.keys()) {
    const due = withdrawn.filter((c) => !seen.get(c.id)!.has(id));
    if (!due.length) continue;
    const people = await linked(st.data, id);
    for (const c of due) if (people?.has(c.participantId)) late.set(c.id, [...(late.get(c.id) ?? []), id]);
  }
  if (!late.size) return;
  const made = new Map<string, number>();
  const { events } = await AuditStore.readMatching(st.audit.dir, ["consent.withdraw", '"review.', '"reviewQueued"', '"reviewResolved"', '"reviewEntry"', '"project.restored"', FIND_HELD_OPS.hold]);
  if (!entries.length && (inConflict || events.some(saysListed))) return;
  if (reviewListIsOlder(entries, events) || (await importNamesUnlisted(core, st, entries))) return;
  const { named, put } = await linkedAfterWithdrawal(core, st, withdrawn);
  if (put.some((x) => !x.anyOf.some((id) => seen.get(x.consentId)!.has(id)))) return;
  for (const e of events) {
    if (e.details?.op !== "consent.withdraw" || e.decision?.result === "deny" || !e.entity) continue;
    made.set(e.entity.id, (made.get(e.entity.id) ?? 0) + Number(e.details.flaggedSources ?? 0));
  }
  for (const [consentId, sourceIds] of late) {
    if (!named.has(consentId) || !(seen.get(consentId)!.size >= (made.get(consentId) ?? Infinity))) continue;
    let flagged = 0;
    await runMutation(
      core,
      projectId,
      NOT_IDENTIFYING,
      async (tx) => {
        // Looked at again inside the change: it may have been put up, decided or unlinked meanwhile.
        const data = await readFullData(core, tx.state);
        const c = data.consents.find((x) => x.id === consentId);
        if (!c?.withdrawn) throw new NothingLate();
        const now = await readReviewEntries(core, tx.state);
        const code = data.participants.find((p) => p.id === c.participantId)?.code;
        for (const sourceId of sourceIds) {
          if (now.some((e) => e.sourceId === sourceId && isOfWithdrawal(e, c)) || !(await linked(data, sourceId))?.has(c.participantId)) continue;
          await appendReviewEntry(core, tx, {
            id: lateEntryId(projectId, sourceId, consentId),
            sourceId,
            kind: "verification",
            cause: { kind: "consent-withdrawal", consentIds: [consentId] },
            fields: {},
            reasons: [withdrawalReason(code, c, c.withdrawn.at)],
          });
          flagged++;
        }
        if (!flagged) throw new NothingLate();
      },
      { op: "consent.withdraw", entity: { type: "consent", id: consentId }, auditDetails: () => ({ flaggedSources: flagged, late: true }), unauditedDeny: true },
    ).catch((err: unknown) => {
      if (!(err instanceof NothingLate || err instanceof PolicyDeniedError)) throw err;
    });
  }
}

/**
 * Sessions and participants that an unfinished import (running, paused, cancelled, failed: all
 * resumable) will link new sources to (R117 I2). A batch record that cannot be read counts as
 * referencing everything (fail closed).
 */
async function unfinishedBatchLinks(core: RepoCore, st: ProjectState): Promise<{ sessionIds: Set<string>; participantIds: Set<string>; unreadable: boolean }> {
  const out = { sessionIds: new Set<string>(), participantIds: new Set<string>(), unreadable: false };
  let names: string[];
  try {
    names = await fsp.readdir(core.abs(`${st.rel}/imports`));
  } catch {
    return out;
  }
  const encrypted = core.encrypted(st);
  for (const n of names) {
    if (!/^batch-\d+$/.test(n)) continue;
    const rel = `${st.rel}/imports/${n}/batch.json`;
    try {
      const raw = await readMaybe(core.abs(encrypted ? encName(rel) : rel));
      if (!raw) continue;
      let text: string;
      if (encrypted) {
        const { key, keyId } = core.key(st);
        text = (await decryptBytes((k) => (k === keyId ? key : undefined), raw)).toString("utf8");
      } else text = raw.toString("utf8");
      const rec = JSON.parse(text) as { state?: string; fieldwork?: { sessionId?: string; participantIds?: string[] } };
      const state = rec.state ?? "finished";
      if (state === "finished" || state === "undone" || !rec.fieldwork) continue;
      if (rec.fieldwork.sessionId) out.sessionIds.add(rec.fieldwork.sessionId);
      for (const p of rec.fieldwork.participantIds ?? []) out.participantIds.add(p);
    } catch {
      out.unreadable = true;
    }
  }
  return out;
}

/**
 * Deletes a participant only when nothing links to it (R97, R117): no consent record, session,
 * source or unfinished import, and the pseudonym map does not name it (such a participant is a
 * real person sources were attributed to: withdraw the consent instead). The code is retired.
 */
export async function deleteParticipant(core: RepoCore, projectId: string, id: string): Promise<void> {
  core.assertWritable();
  await runMutation(
    core,
    projectId,
    { action: "delete" },
    async (tx) => {
      const data = await readFullData(core, tx.state);
      const p = data.participants.find((x) => x.id === id);
      if (!p) throw new NotFoundError("Participant", id);
      const links: string[] = [];
      const consents = data.consents.filter((c) => c.participantId === id).length;
      const sessions = data.sessions.filter((s) => s.participantIds.includes(id)).length;
      const sources = (await sourcesOfParticipant(core, tx.state, data, id)).length;
      const batches = await unfinishedBatchLinks(core, tx.state);
      if (consents) links.push(plural(consents, "consent record"));
      if (sessions) links.push(plural(sessions, "session"));
      if (sources) links.push(plural(sources, "source"));
      if (batches.participantIds.has(id)) links.push("an unfinished import");
      else if (batches.unreadable) links.push("possibly an import whose record cannot be read");
      if (core.encrypted(tx.state) && [...(await loadPseudonyms(core, tx.state)).values()].some((c) => c.toLowerCase() === p.code.toLowerCase())) {
        links.push("the pseudonym map (a person named in sources; withdraw their consent instead)");
      }
      if (links.length) throw new FieldworkInUseError(`Participant ${p.code}`, links);
      data.participants = data.participants.filter((x) => x.id !== id);
      data.retiredParticipantCodes = [...new Set([...(data.retiredParticipantCodes ?? []), p.code])];
      await writeProjectData(core, tx, data, { participant: id });
      tx.record("participant", id, p, null);
    },
    { op: "participant.delete", entity: { type: "participant", id } },
  );
}

/** Deletes a session only when no source or unfinished import links to it (R97, R117 I2). */
export async function deleteSession(core: RepoCore, projectId: string, id: string): Promise<void> {
  core.assertWritable();
  await runMutation(
    core,
    projectId,
    { action: "delete" },
    async (tx) => {
      const data = await readFullData(core, tx.state);
      const s = data.sessions.find((x) => x.id === id);
      if (!s) throw new NotFoundError("Session", id);
      let sources = 0;
      for (const sid of tx.state.sources.keys()) {
        if ((await readSourceFile(core, tx.state, sid)).source.sessionId === id) sources++;
      }
      const links = sources ? [plural(sources, "source")] : [];
      const batches = await unfinishedBatchLinks(core, tx.state);
      if (batches.sessionIds.has(id)) links.push("an unfinished import");
      else if (batches.unreadable) links.push("possibly an import whose record cannot be read");
      if (links.length) throw new FieldworkInUseError(`The session of ${s.date}`, links);
      data.sessions = data.sessions.filter((x) => x.id !== id);
      await writeProjectData(core, tx, data, { session: id });
      tx.record("session", id, s, null);
    },
    { op: "session.delete", entity: { type: "session", id } },
  );
}

const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
