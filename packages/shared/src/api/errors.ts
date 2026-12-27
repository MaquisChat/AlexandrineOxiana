/**
 * The service's error answers (R96): always exactly `{ error: { code, message, reason? } }`, with a
 * plain-language message and no file-system path. Declared once (Task 47): the service's own
 * `ErrorCode` and `ErrorBody` (apps/library-service/src/errors.ts) are these, and the interface's
 * client reads its codes from here.
 *
 * Which codes a given route can answer is not declared as a type: the request modules name, in
 * comments, the refusals a handler itself makes. Besides those, any route can answer 401
 * UNAUTHORIZED and 403 FORBIDDEN (token, host, origin), 400 VALIDATION (a malformed body), 413
 * PAYLOAD_TOO_LARGE, 503 UNAVAILABLE while the service shuts down, and 500 INTERNAL; a route that reads the open
 * library also 503 LIBRARY_OFFLINE; a request that changes the library (and some reads) also 409 LIBRARY_CLOSED when
 * the library it began with was closed before its change was made (R551 M5), as does a read or save of a project's
 * rules (R1088), a destruction of its raw files (FR-839), or another request of the Governance page (the time zone, the
 * approval documents, a backup, the certificates, the automatic transcription switch; FR-1013), that names a library
 * other than the open one (reason `other-library`), and any request that names another library in the header
 * LIBRARY_HEADER (FR-1198; the same answer, before its handler runs); and a request other than GET, HEAD or OPTIONS also 503
 * MOVE_IN_PROGRESS while the library is being moved.
 */

/** Every code the service answers with. */
export const SERVICE_ERROR_CODES = [
  "POLICY_DENIED",
  "READ_ONLY",
  "LIBRARY_OFFLINE",
  "LIBRARY_CLOSED",
  "WRONG_PASSPHRASE",
  "NOT_FOUND",
  "VALIDATION",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "PAYLOAD_TOO_LARGE",
  "RATE_LIMITED",
  "PROJECT_LOCKED",
  "PAGE_CAPTURE_RUNNING",
  "PAGE_TEXT_RUNNING",
  "COMMENT_TEXT_RUNNING",
  "NO_COMMENTS",
  "COMMENTS_UNREADABLE",
  "CONFLICT",
  "ACKNOWLEDGEMENT_REQUIRED",
  "WORKER_UNAVAILABLE",
  "UNAVAILABLE",
  "DISK_FULL",
  "MOVE_IN_PROGRESS",
  "OPEN_SUPERSEDED",
  "TOOL_NOT_INSTALLED",
  "TOOL_FAILED",
  // A scheduled profile check that cannot start now ("Check now" while held; its reason is the hold).
  "CHECK_HELD",
  "SCHEDULES_NEWER",
  "INTERNAL",
] as const;

export type ServiceErrorCode = (typeof SERVICE_ERROR_CODES)[number];

/** The body of every error answer. */
export interface ServiceErrorBody {
  error: { code: ServiceErrorCode; message: string; reason?: string };
}

/**
 * R551 M5 (word for word): a change that reached the library after that library was closed (409 LIBRARY_CLOSED).
 * True whether or not another library is open by then. Also the answer to a read or save of a project's rules (R1088),
 * a destruction of its raw files (FR-839), or another request of the Governance page (FR-1013), made for a library other
 * than the open one (reason `other-library`), to any request that names another library in its header (LIBRARY_HEADER,
 * FR-1198), and to some reads whose library closed under them. A request that finds no library open at all keeps 503 LIBRARY_OFFLINE
 * "No library is open.".
 */
export const LIBRARY_CLOSED_TEXT = "That library has been closed, so nothing was changed.";

/**
 * FR-1198: the request header that names the library a request was made for (the library's id). Optional. When it is
 * sent and another library is open, the service refuses the request before its handler runs (409 LIBRARY_CLOSED,
 * reason `other-library`); with no library open the handler answers as without it. Lower case, as Node gives header
 * names. The preflight offers it to the desktop app only.
 */
export const LIBRARY_HEADER = "x-ao-library";

/**
 * FR-798 (R801 ruling 31, word for word): an open, create or reconnect of a library that a later one superseded while it
 * was in hand (409 OPEN_SUPERSEDED); what it opened was closed again.
 */
export const OPEN_SUPERSEDED_TEXT = "Another library was opened in the meantime, so this one was not opened.";

/**
 * R551 M5 (word for word): a backup in flight when its library was closed, another library opened or the library
 * went offline: it was cancelled and nothing of it kept (409 LIBRARY_CLOSED with this sentence). The project's name is
 * the researcher's own text.
 */
export const BACKUP_CLOSED_TEXT = {
  before: "The library was closed or went offline before the backup of ",
  after: " was finished, so no backup was made. Back it up again when the library is open.",
} as const;

/** The one sentence for a backup of `projectName` that a close cancelled (BACKUP_CLOSED_TEXT around the name). */
export function backupClosedSentence(projectName: string): string {
  return `${BACKUP_CLOSED_TEXT.before}${projectName}${BACKUP_CLOSED_TEXT.after}`;
}

/**
 * R551 M6 (in the style of the ruled sentences): an export the library's close cut short: a read through the closed
 * library is refused, so nothing was exported and nothing is left in the chosen folder.
 */
export const EXPORT_CLOSED_TEXT = {
  before: "The library was closed or went offline before the export of ",
  after: " was finished, so no export was made. Export it again when the library is open.",
} as const;

/** The one sentence for an export of `projectName` that a close cancelled. */
export function exportClosedSentence(projectName: string): string {
  return `${EXPORT_CLOSED_TEXT.before}${projectName}${EXPORT_CLOSED_TEXT.after}`;
}
