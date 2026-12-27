/**
 * Typed service calls for Task 36 (R113: this task's own module, built on the shared client's
 * `request()` and `ndjson()`): governance rules, protocol documents, retention, the audit log,
 * fieldwork records, moving the library and relinking missing files.
 *
 * Governance edits always name the version they were made from (`baseSha256`, the sha256 GET
 * returned; R99): the service answers 409 CONFLICT when the file changed elsewhere meanwhile.
 */
import type { AttentionMarksResponse, AuditReasonView, GovernanceReadability, LibraryAuditCheck, LibraryAuditPage, SetAsideResponse } from "@ao/shared";
import { ApiClientError, type ApiClient, type ServiceError } from "./client";

/**
 * The client's error for a stream that ended unexpectedly: cut off in the middle of a line, or the
 * connection lost while reading (status 0). The work may still be running on the service. Before
 * the stream `started` (no line read yet), an unreachable service means the work never started
 * (R119), so that is not a cut-off.
 */
export function isStreamCutOff(err: unknown, started: boolean): boolean {
  if (!(err instanceof ApiClientError) || err.status !== 0) return false;
  if (err.code === "INTERNAL") return true;
  return err.code === "UNAVAILABLE" && started;
}

/**
 * A folder path compared the way the service resolves it (path.resolve semantics): separators
 * unified, "." and ".." resolved, trailing separators dropped; Windows paths (drive letter, UNC or
 * backslashes) compared without regard to case.
 */
export function normaliseRoot(p: string): string {
  const windows = /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("\\\\") || p.includes("\\");
  const s = p.trim().replace(/\\/g, "/");
  const prefix = /^[A-Za-z]:\//.test(s) ? s.slice(0, 3) : s.startsWith("//") ? "//" : s.startsWith("/") ? "/" : "";
  const parts: string[] = [];
  for (const seg of s.slice(prefix.length).split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  const out = prefix + parts.join("/");
  return windows ? out.toLowerCase() : out;
}

export type Profile = "irb" | "gdpr" | "hipaa" | "dmp";

export interface Violation {
  control: string;
  required: unknown;
  actual: unknown;
  profile: Profile;
}

/** The rules as written, and whether the policy engine can read them (R379 FR-A18). */
export interface GovernanceFile extends GovernanceReadability {
  yaml: string;
  sha256: string;
  violations: Violation[];
  /** FR-808: the project's time zone (null: none set), in which the protocol's dates are read; absent from an older service. */
  timeZone?: string | null;
  /** Effective repository approval. An older service omits this field, so approval is off. */
  pictureCommentsApproved?: boolean;
  /** The library that was read. An older service omits it. */
  libraryId?: string;
}

/** The answer to a save; its readability is that of the text just saved (R379 FR-A18). */
export interface GovernanceSaved extends GovernanceReadability {
  violations: Violation[];
  loosened: string[];
  sha256: string;
  /** Effective repository approval of the saved rules. An older service omits this field. */
  pictureCommentsApproved?: boolean;
  /** The library that was written. An older service omits it. */
  libraryId?: string;
}

export type PictureCommentsEdit = { action: "enable"; reason: string; by: string } | { action: "carry" };

export interface ProtocolDocument {
  name: string;
  bytes: number;
  encrypted: boolean;
}

export interface ProtocolDocumentResult {
  file: string;
  outcome: "added" | "failed";
  document?: ProtocolDocument;
  reason?: string;
}

export interface RetentionDue {
  destroyAfter: string | null;
  /** The project's time zone the date is read in (R93); null or absent: UTC. */
  timeZone?: string | null;
  due: Array<{ sourceId: string; title: string; assetIds: string[] }>;
  /** The library that was read: a destruction of what is listed names it (FR-839). An older service omits it. */
  libraryId?: string;
}

export interface DestructionCertificate {
  kind: "destruction-certificate";
  at: string;
  actor: string;
  assets: Array<{ assetId: string; sourceId: string; path: string; sha256: string; bytes: number }>;
  backups: { status: string; containing: string[]; deleted: string[] };
  notice: string;
  [k: string]: unknown;
}

/** What a destruction answers (the service's route): the certificate as presented, and as written with what was recorded beside it (R147). */
export interface DestroyAnswer {
  /** As presented: its `backups` brought up to date. */
  certificate: DestructionCertificate;
  certificateFile: string;
  /** The certificate as written at the destruction (never rewritten). */
  original?: Record<string, unknown>;
  /** What was recorded beside it since, oldest first (`content`: the amendment's file as written). */
  amendments?: Array<{ file: string; sha256: string; verified: boolean; content?: Record<string, unknown> }>;
}

/** One destruction as `GET …/retention/certificates` lists it (the library's DestructionRecord; R147). */
export interface DestructionRecordView {
  /** Library-relative path of the certificate file. */
  certificateFile: string;
  certificateSha256?: string;
  verified: boolean;
  /** As written at the destruction; absent when the file is missing or cannot be read. */
  original?: Record<string, unknown>;
  amendments: Array<{ file: string; sha256: string; verified: boolean; content?: Record<string, unknown> }>;
  /** As presented (its backups brought up to date). */
  certificate?: Record<string, unknown>;
  status: string;
  outstanding: string[];
  /** Where the files disagree with the audit log (plain words, no path). */
  problem?: string;
  inheritedFrom?: string;
}

export interface AuditEvent {
  seq: number;
  at: string;
  actor: string;
  device: string;
  action: string;
  entity?: { type: string; id: string };
  decision?: { result: "allow" | "deny" | "allow_with_conditions"; reason?: string };
  details?: Record<string, unknown>;
  /** The reason the researcher typed, as the service reads it (R362 b): sealed reasons of an encrypted project included. */
  reasonShown?: AuditReasonView;
}

export type { AttentionMarkView, AttentionMarksResponse, LibraryAuditCheck, LibraryAuditPage, SetAsideResponse } from "@ao/shared";

export interface AuditPage {
  events: AuditEvent[];
  total: number;
}

export interface AuditCheck {
  ok: boolean;
  events: number;
  anchored: boolean;
  alteredAt: string[];
  problem?: { kind: string; detail: string };
}

export interface Participant {
  id: string;
  code: string;
  details?: Record<string, string>;
  consentIds: string[];
}

/** FR-677: two participants whose names fold alike, as their two codes and nothing else (R773, I3; said, nothing is merged). */
export type LikelyPair = [string, string];

export interface Session {
  id: string;
  date: string;
  place?: string;
  participantIds: string[];
  notes?: string;
}

export interface ConsentRecord {
  id: string;
  participantId: string;
  documentAssetId?: string;
  detachedAssetIds?: string[];
  scope: string;
  date: string;
  expires?: string;
  withdrawn?: { at: string; reason?: string };
}

export interface PolicyDecision {
  result: "allow" | "deny" | "allow_with_conditions";
  reason?: string;
  warnings?: string[];
}

export interface MovePlan {
  destination: { kind: string; [k: string]: unknown };
  perProject: Array<{ projectId: string; name: string; folder: string; decision: PolicyDecision }>;
  projectsMovedAway: string[];
  totalBytes: number;
  fileCount: number;
}

export interface MoveProgress {
  phase: "plan" | "copy" | "verify" | "switch";
  filesDone: number;
  fileCount: number;
  bytesDone: number;
  totalBytes: number;
}

export interface MoveResult {
  newRoot: string;
  confirmToken: string;
  expiresAt: string;
  fileCount: number;
  totalBytes: number;
  filesCopied: number;
  warnings: string[];
}

/** One line of the move's NDJSON stream. */
export type MoveLine = { progress: MoveProgress } | { done: true; result: MoveResult } | { error: { code: string; message: string; reason?: string } };

export interface PendingMove {
  oldRoot: string;
  newRoot: string;
  confirmToken: string;
  expiresAt: string;
  /** The finished move's own warnings (R379, I2); absent from an older service. */
  warnings?: string[];
}

/**
 * GET /libraries/move/status (R379): whether a move runs now; the last finished move (its token);
 * the last move that stopped with an error, under the `attempt` id its screen sent.
 */
export interface MoveStatus {
  pending: PendingMove | null;
  running?: boolean;
  failed?: { newRoot: string; attempt: string | null; error: { code: string; message: string; reason?: string } } | null;
}

export interface RelinkResult {
  relinked: number;
  stillMissing: number;
  relinkedPaths: string[];
  skipped: Array<{ path: string; reason: string }>;
  placeholderCandidates: string[];
  warnings: string[];
}

export interface IntegrityEntry {
  assetId: string | null;
  path: string;
}

export interface IntegrityAnswer {
  report: { checked: number; missing: IntegrityEntry[]; mismatched: IntegrityEntry[]; placeholders: IntegrityEntry[] };
  integrityWarnings: unknown[];
  projectWarnings: unknown;
}

export interface ProjectSummary {
  id: string;
  name: string;
  encrypted?: boolean;
  /** An encrypted project whose helper jobs keep their unencrypted copies in the private folder of this computer (decision 38 b). */
  privateCopies?: boolean;
  /** An encrypted project that is not unlocked cannot be changed (PROJECT_LOCKED). */
  unlocked?: boolean;
}

const p = (projectId: string) => `/projects/${encodeURIComponent(projectId)}`;

function withPictureCommentsStatus<T extends GovernanceFile | GovernanceSaved>(response: T): T {
  const status = response?.pictureCommentsApproved;
  if (status === undefined || status === false || (status === true && response.readable === true)) return response;
  const safe = { ...response };
  delete safe.pictureCommentsApproved;
  return safe;
}

/** A library ID worth sending: a non-empty text. Anything else means none, and the key is left out. */
const libraryOf = (id: unknown): string | undefined => (typeof id === "string" && id !== "" ? id : undefined);

/** The library of a request, as its body's or query's key; nothing when there is none to name. */
export const inLibrary = (id: unknown): { libraryId?: string } => {
  const libraryId = libraryOf(id);
  return libraryId ? { libraryId } : {};
};

/** A read's options with its library as the query, which is left out when there is none to name. */
export function forLibrary(o: { signal?: AbortSignal; libraryId?: string | undefined }): { signal?: AbortSignal; query?: { libraryId: string } } {
  const libraryId = libraryOf(o.libraryId);
  return { ...(o.signal ? { signal: o.signal } : {}), ...(libraryId ? { query: { libraryId } } : {}) };
}

/**
 * An answer that reports approval (true or false) must name its library, and no answer may name another library than the
 * one the request named: the service holds one library open at a time, and two libraries can hold the same project with
 * the same rules. An answer without the approval field (an older service) is used as before; a malformed library on it
 * is dropped.
 */
function checkLibrary<T extends GovernanceFile | GovernanceSaved>(answer: T, named: string | undefined, method: "GET" | "PUT"): T {
  const id = libraryOf(answer?.libraryId);
  if ((typeof answer?.pictureCommentsApproved === "boolean" && id === undefined) || (named !== undefined && id !== undefined && id !== named)) {
    throw new PictureCommentsConflict(method);
  }
  if (id !== undefined || typeof answer !== "object" || answer === null || !("libraryId" in answer)) return answer;
  const safe = { ...answer };
  delete safe.libraryId;
  return safe;
}

/** An unverifiable reply may follow a commit. The screen must reread before another edit. */
export class PictureCommentsConflict extends ApiClientError {
  constructor(method: "GET" | "PUT" = "PUT") {
    super(409, { code: "CONFLICT", message: method === "GET" ? "The rules could not be loaded." : "The rules could not be saved." });
  }
}

async function rulesSha256(yaml: string, method: "GET" | "PUT"): Promise<string> {
  try {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(yaml));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  } catch {
    throw new PictureCommentsConflict(method);
  }
}

export function governanceApi(client: ApiClient) {
  const r = client.request;
  return {
    /** `libraryId` (FR-1198): the library the list is of; an older service says none. */
    projects: (o: { signal?: AbortSignal } = {}) => r<{ projects: ProjectSummary[]; libraryId?: string }>("GET", "/projects", o),
    /** Whether the open library may be changed here (its mode), for screens that say so before a change is refused. */
    libraryMode: async () => (await r<{ current?: { mode?: string } }>("GET", "/libraries")).current?.mode,

    /** `libraryId`: the library the read is for; sent only when it is a non-empty text. */
    getGovernance: async (projectId: string, o: { signal?: AbortSignal; libraryId?: string | null | undefined } = {}) => {
      const { libraryId, ...opts } = o;
      const named = libraryOf(libraryId);
      const file = checkLibrary(await r<GovernanceFile>("GET", `${p(projectId)}/governance`, named ? { ...opts, query: { libraryId: named } } : opts), named, "GET");
      // An enable also needs the exact base. Unreadable rules may have placeholder text for repair.
      const verifyRevision = file?.pictureCommentsApproved === true || (file?.pictureCommentsApproved === false && file.readable === true);
      if (verifyRevision && (typeof file.yaml !== "string" || file.sha256 !== await rulesSha256(file.yaml, "GET"))) {
        throw new PictureCommentsConflict("GET");
      }
      return withPictureCommentsStatus(file);
    },
    /**
     * Always sends the version the edit was made from (R99), and the library it was read from (`libraryId`) when it is a
     * non-empty text. An approval decision is never sent without a library.
     */
    putGovernance: async (projectId: string, yaml: string, baseSha256: string, reason?: string, pictureComments?: PictureCommentsEdit, signal?: AbortSignal, libraryId?: string) => {
      const path = `${p(projectId)}/governance`;
      const named = libraryOf(libraryId);
      const body = { yaml, baseSha256, ...(reason ? { reason } : {}), ...(named ? { libraryId: named } : {}) };
      if (pictureComments === undefined) {
        const saved = checkLibrary(await r<GovernanceSaved>("PUT", path, { body }), named, "PUT");
        // Ordinary writes clear approval. Older services omit the field and don't require Web Crypto.
        if (saved?.pictureCommentsApproved === true ||
          (saved?.pictureCommentsApproved !== undefined && saved.sha256 !== await rulesSha256(yaml, "PUT"))) {
          throw new PictureCommentsConflict();
        }
        return withPictureCommentsStatus(saved);
      }

      let approval: PictureCommentsEdit;
      switch (pictureComments?.action) {
        case "enable":
          if (reason !== undefined) throw new PictureCommentsConflict();
          approval = { action: "enable", reason: pictureComments.reason, by: pictureComments.by };
          break;
        case "carry":
          approval = { action: "carry" };
          break;
        default:
          throw new PictureCommentsConflict();
      }
      if (!named) throw new PictureCommentsConflict();
      const sha256 = await rulesSha256(yaml, "PUT");
      // The project may have locked or the editor closed while hashing.
      signal?.throwIfAborted();
      const saved = await r<GovernanceSaved>("PUT", path, { body: { ...body, pictureComments: approval } });
      if (saved?.pictureCommentsApproved !== true || saved.sha256 !== sha256 || saved.readable !== true || libraryOf(saved.libraryId) !== named) throw new PictureCommentsConflict();
      return saved;
    },

    // FR-1013: `libraryId` below is the library whose rules the page shows; sent only when it is a non-empty text, and the
    // service then refuses the request if another library is open. Without it each request is as it was before.
    protocolDocuments: (projectId: string, o: { signal?: AbortSignal; libraryId?: string | undefined } = {}) =>
      r<{ documents: ProtocolDocument[] }>("GET", `${p(projectId)}/protocol/documents`, forLibrary(o)),
    /** One result per file (R117 I6) and the documents now held. */
    addProtocolDocuments: (projectId: string, paths: string[], libraryId?: string) =>
      r<{ results: ProtocolDocumentResult[]; documents: ProtocolDocument[] }>("POST", `${p(projectId)}/protocol/documents`, { body: { paths, ...inLibrary(libraryId) } }),

    /** FR-754 (R641 C3): a backup of the project now (governed and audited by the service; R125, R551). `warnings`: the backup's own sentences (review I1). */
    backUpNow: (projectId: string, libraryId?: string) =>
      r<{ backup: { file: string; sha256: string; bytes: number; warnings?: string[] } }>("POST", `${p(projectId)}/backups`, libraryOf(libraryId) ? { body: inLibrary(libraryId) } : {}),

    retention: (projectId: string) => r<RetentionDue>("GET", `${p(projectId)}/retention`),
    /** Sets (an IANA zone name) or clears (null: UTC) the time zone the project's dates are read in (R93). */
    setTimeZone: (projectId: string, timeZone: string | null, libraryId?: string) =>
      r<{ timeZone: string | null }>("PUT", `${p(projectId)}/time-zone`, { body: { timeZone, ...inLibrary(libraryId) } }),
    /** FR-770 (R705): the project's destruction certificates, oldest first, each with its amendments and the files' agreement with the audit log. */
    certificates: (projectId: string, o: { signal?: AbortSignal; libraryId?: string | undefined } = {}) =>
      r<{ certificates: DestructionRecordView[] }>("GET", `${p(projectId)}/retention/certificates`, forLibrary(o)),
    /** `libraryId`: the library whose list the files come from (FR-839); sent only when it is a non-empty text. */
    destroyRaw: (projectId: string, assetIds: string[], libraryId?: string) => {
      const named = libraryOf(libraryId);
      return r<DestroyAnswer>("POST", `${p(projectId)}/retention/destroy`, { body: { assetIds, confirm: true, ...(named ? { libraryId: named } : {}) } });
    },

    audit: (projectId: string, opts: { limit?: number; before?: number; signal?: AbortSignal } = {}) =>
      r<AuditPage>("GET", `${p(projectId)}/audit`, { query: { limit: opts.limit, before: opts.before }, ...(opts.signal ? { signal: opts.signal } : {}) }),
    verifyAudit: (projectId: string) => r<AuditCheck>("GET", `${p(projectId)}/audit/verify`),

    /** The project's attention marks (Task 50, R154 b). */
    attention: (projectId: string) => r<AttentionMarksResponse>("GET", `${p(projectId)}/attention`),
    /** Sets a mark aside with a reason (decided and audited, R154 d). */
    setAsideMark: (projectId: string, markId: string, reason: string) =>
      r<SetAsideResponse>("POST", `${p(projectId)}/attention/${encodeURIComponent(markId)}/set-aside`, { body: { reason } }),
    /** The library's own audit log (refused project creations, set-asides; R154 a, b). */
    libraryAudit: (opts: { limit?: number; before?: number } = {}) => r<LibraryAuditPage>("GET", "/libraries/audit", { query: { limit: opts.limit, before: opts.before } }),
    verifyLibraryAudit: () => r<LibraryAuditCheck>("GET", "/libraries/audit/verify"),

    participants: (projectId: string, o: { signal?: AbortSignal } = {}) => r<{ participants: Participant[]; complete: boolean; likelyPairs?: LikelyPair[] }>("GET", `${p(projectId)}/participants`, o),
    sessions: (projectId: string, o: { signal?: AbortSignal } = {}) => r<{ sessions: Session[]; complete: boolean }>("GET", `${p(projectId)}/sessions`, o),
    consents: (projectId: string, o: { signal?: AbortSignal } = {}) => r<{ consents: ConsentRecord[]; complete: boolean }>("GET", `${p(projectId)}/consents`, o),
    /** Without a code the service gives the next `P-NNN`. */
    createParticipant: (projectId: string, body: { code?: string; details?: Record<string, string>; legalBasis?: string }) =>
      r<Participant>("POST", `${p(projectId)}/participants`, { body }),
    /** Details only: participant codes never change (R117 C1). */
    updateParticipant: (projectId: string, id: string, body: { details?: Record<string, string> | null; legalBasis?: string }) =>
      r<Participant>("PATCH", `${p(projectId)}/participants/${encodeURIComponent(id)}`, { body }),
    deleteParticipant: (projectId: string, id: string) => r<{ deleted: true }>("DELETE", `${p(projectId)}/participants/${encodeURIComponent(id)}`),
    createSession: (projectId: string, body: { date: string; place?: string; participantIds?: string[]; notes?: string; legalBasis?: string }) =>
      r<Session>("POST", `${p(projectId)}/sessions`, { body }),
    updateSession: (projectId: string, id: string, body: { date?: string; place?: string | null; participantIds?: string[]; notes?: string | null; legalBasis?: string }) =>
      r<Session>("PATCH", `${p(projectId)}/sessions/${encodeURIComponent(id)}`, { body }),
    deleteSession: (projectId: string, id: string) => r<{ deleted: true }>("DELETE", `${p(projectId)}/sessions/${encodeURIComponent(id)}`),
    createConsent: (projectId: string, body: { participantId: string; scope: string; date: string; expires?: string }) =>
      r<ConsentRecord>("POST", `${p(projectId)}/consents`, { body }),
    /** The document is set only by attachConsentDocument; detaching needs a reason (R117 I3). */
    updateConsent: (projectId: string, id: string, body: { scope?: string; date?: string; expires?: string | null; documentAssetId?: null; detachReason?: string }) =>
      r<ConsentRecord>("PATCH", `${p(projectId)}/consents/${encodeURIComponent(id)}`, { body }),
    withdrawConsent: (projectId: string, id: string, reason?: string) =>
      r<{ consent: ConsentRecord; flaggedSourceIds: string[] }>("POST", `${p(projectId)}/consents/${encodeURIComponent(id)}/withdraw`, { body: reason ? { reason } : {} }),
    /** `reattach`: link a form that was detached from this record before (explicit, audited; R119). */
    attachConsentDocument: (projectId: string, id: string, path: string, reattach?: boolean) =>
      r<{ consent: ConsentRecord; sourceId: string; assetId: string; note?: string }>("POST", `${p(projectId)}/consents/${encodeURIComponent(id)}/document`, { body: { path, ...(reattach ? { reattach: true } : {}) } }),

    movePlan: (dest: string) => r<MovePlan>("POST", "/libraries/move/plan", { body: { dest } }),
    /** Streams the move's progress; ends with `done` (verified and switched) or `error`. */
    /** `onOpen`: the service accepted the move (its answer's headers arrived); from then on a broken stream is not "not started". */
    /** `attempt`: the screen's own id for this request; a failure is kept under it in move/status (R379). */
    move: (dest: string, excludeProjectIds: string[], signal?: AbortSignal, onOpen?: () => void, attempt?: string) =>
      client.ndjson<MoveLine>("POST", "/libraries/move", { body: { dest, excludeProjectIds, ...(attempt ? { attempt } : {}) }, ...(signal ? { signal } : {}), ...(onOpen ? { onOpen } : {}) }),
    moveStatus: () => r<MoveStatus>("GET", "/libraries/move/status"),
    deleteOldCopy: (token: string) => r<{ warnings: string[]; [k: string]: unknown }>("POST", "/libraries/move/delete-old", { body: { token } }),

    integrity: () => r<IntegrityAnswer>("GET", "/libraries/integrity"),
    /**
     * R641 D3: the same check, saying how far it is: `onProgress(checked, total)` for each progress line, then the
     * answer. An abort of `signal` stops it (the service aborts the check) and the promise rejects as an abort. An error
     * line is thrown in the service's words.
     */
    integrityProgress: async (o: { signal: AbortSignal; onProgress: (checked: number, total: number) => void }): Promise<IntegrityAnswer> => {
      type Line = { progress?: { checked: number; total: number }; result?: IntegrityAnswer; error?: ServiceError };
      for await (const line of client.ndjson<Line>("GET", "/libraries/integrity", { signal: o.signal })) {
        if (line.error) throw new ApiClientError(200, line.error);
        if (line.progress) o.onProgress(line.progress.checked, line.progress.total);
        if (line.result) return line.result;
      }
      if (o.signal.aborted) throw new DOMException("The check was stopped.", "AbortError");
      throw new ApiClientError(0, { code: "INTERNAL", message: "The library could not be checked." });
    },
    relink: (searchDir: string) => r<RelinkResult>("POST", "/libraries/relink", { body: { searchDir } }),
    /** "Rebuild library from folder" (spec 4.3, D8). */
    rebuildIndex: () => r<{ indexed: number; lockedProjects: number; errors: number }>("POST", "/libraries/rebuild-index"),
  };
}

export type GovernanceApi = ReturnType<typeof governanceApi>;
