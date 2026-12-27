/**
 * Error responses of the service: always exactly `{ error: { code, message, reason? } }` (R96), with
 * absolute paths scrubbed from `message` and `reason`. Library errors are mapped to codes here, in
 * one place.
 */
import { basename, dirname, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { CslBundleMissingError, CustomStyleSandboxError, GovernanceParseError, ParticipantCodeMissingError, UnknownStyleError } from "@ao/core";
import { FOLDER_NOT_ANSWERING_TEXT, LIBRARY_CLOSED_TEXT, RECOVERY_PENDING_REOPEN_TEXT, RECOVERY_PENDING_TEXT, type ResettableSetting, type ServiceErrorBody, type ServiceErrorCode } from "@ao/shared";
import {
  AnnotationLimitError,
  AppSettingReadableError,
  AssetNotDestroyedError,
  AppSettingUnreadableError,
  AcknowledgementRequiredError,
  PendingWriteChoiceError,
  PendingWriteIncompleteError,
  AnchorsUnreadableError,
  AnnotationsUnreadableError,
  AuditChainInvalidError,
  BackupNotRecordedError,
  DecryptionError,
  DestroyedParentError,
  EncryptionFormatError,
  ExportDestinationError,
  ExportFailedError,
  ExportCancelledError,
  FieldworkInUseError,
  ReviewEntryDecidedError,
  GovernanceConflictError,
  InvalidInputError,
  KeyFileChangedError,
  KeyNotAvailableError,
  LinkedContentChangedError,
  LockNotWritableError,
  MissingParentError,
  MoveVerificationError,
  OldCopiesUnreadableError,
  WatchedFoldersUnreadableError,
  WatchFileNotLocalError,
  FolderNotAnsweringError,
  SourceFolderNotAnsweringError,
  WatchStoppedError,
  ApprovedFoldersUnreadableError,
  PathEscapeError,
  ProxyRecordRefusedError,
  RestoreError,
  SandboxError,
  SecretStoreUnavailableError,
  TornFileError,
  AuditLogUncertainError,
  UnsafeFileError,
  AlreadyALibraryError,
  BatchRefusedError,
  CorruptLibraryError,
  CustomStyleError,
  FolderNotEmptyError,
  GovernanceLooseningError,
  GovernanceViolationError,
  ImmutableProvenanceError,
  InvalidConfirmTokenError,
  InvalidRecoveryCodeError,
  LibraryClosedError,
  BackupCancelledError,
  DestructionInProgressError,
  LibraryMovedError,
  LibraryNotWritableError,
  MoveNotAllowedError,
  NoMediaError,
  NotALibraryError,
  NotFoundError,
  PolicyDeniedError,
  ProjectLockedError,
  ReadOnlyLibraryError,
  RecoveryPendingError,
  isDiskFull,
  ResourceMissingError,
  WorkerJobError,
  WorkerToolError,
  WorkerUnavailableError,
  WrongLibraryError,
  WrongPassphraseError,
  errorName,
  scrubPaths,
} from "@ao/library";

/** The codes the service answers with: one list, shared with the interface (@ao/shared api/errors.ts, Task 47). */
export type ErrorCode = ServiceErrorCode;

export class ApiError extends Error {
  override name = "ApiError";
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly reason?: string,
  ) {
    super(message);
  }
}

export const badRequest = (message: string): ApiError => new ApiError(400, "VALIDATION", message);
export const notFound = (what = "That item"): ApiError => new ApiError(404, "NOT_FOUND", `${what} was not found.`);

/** The body of every error answer: the shared declaration (Task 47). */
export type ErrorBody = ServiceErrorBody;

/** The settings files a refusal can name (Task 68), with how to say them and their `reason`. */
export const SETTINGS_FILES: Record<string, { reason?: ResettableSetting; what: string; it: string }> = {
  "extension-pairings.json": { reason: "extension-pairings", what: "The list of paired browsers", it: "it was" },
  "fonts.json": { reason: "fonts", what: "The list of added fonts", it: "it was" },
  "appearance.json": { reason: "appearance", what: "The appearance settings", it: "they were" },
  "background.json": { reason: "background", what: "The setting for keeping this Mac awake", it: "it was" },
  "notices.json": { what: "The app's list of notices on this computer", it: "it was" },
};

/** A missing optional tool, in general words (409 TOOL_NOT_INSTALLED; its id, when known, is the reason). */
export const TOOL_NOT_INSTALLED_TEXT = "A tool this needs is not installed on this computer. The Optional tools screen shows how to get it.";

/** Library error → status, code, plain message. Unknown errors are INTERNAL with a generic message. */
export function toApiError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  if (err instanceof PolicyDeniedError) return new ApiError(403, "POLICY_DENIED", "This project's rules do not allow that.", err.reason);
  if (err instanceof PendingWriteChoiceError) return new ApiError(409, "CONFLICT", err.message, err.allowed.length ? `allowed: ${err.allowed.join(", ")}` : "allowed: none");
  // A recorded choice whose step could not be carried out yet: the plain reason is kept (R131 c).
  // FR-736: marked, so that the list says the library's sentence of the undo's state, not "something changed meanwhile".
  if (err instanceof PendingWriteIncompleteError) return new ApiError(409, "CONFLICT", err.message, "rollback-incomplete");
  if (err instanceof BatchRefusedError) {
    if (err.denied) return new ApiError(403, "POLICY_DENIED", "This project's rules do not allow that.", err.reason);
    // Running (being paused or undone) or already finished: a state conflict (R102, by kind — R106).
    if (err.kind === "running" || err.kind === "finished") return new ApiError(409, "CONFLICT", err.reason);
    if (err.kind === "locked") return new ApiError(423, "PROJECT_LOCKED", "This project is locked. Its passphrase is needed.", err.reason);
    return new ApiError(400, "VALIDATION", err.reason);
  }
  // A source's annotations at a cap (R74 I4): nothing was written (Task R4).
  if (err instanceof AnnotationLimitError) return err.kind === "count" ? new ApiError(409, "CONFLICT", err.message) : new ApiError(413, "PAYLOAD_TOO_LARGE", err.message);
  if (err instanceof ReadOnlyLibraryError) return new ApiError(409, "READ_ONLY", "This library is open read-only, so nothing can be changed.");
  // FR-749 (R546; R551 M5): the change reached the engine after its library was closed; nothing was written. A code of
  // its own (not the offline one, whose words speak of a drive coming back), true whether or not another library is
  // open by now. A request that finds no library open at all keeps 503 LIBRARY_OFFLINE (requireSession). The rules'
  // read and save (R1088), a destruction of raw files (FR-839) and the Governance page's other requests (FR-1013) answer
  // it too, with reason `other-library`, for a request naming another library (`refuseOtherLibrary`, routes/util.ts),
  // as does any request that names another library in the header LIBRARY_HEADER (FR-1198; server.ts).
  if (err instanceof LibraryClosedError) return new ApiError(409, "LIBRARY_CLOSED", LIBRARY_CLOSED_TEXT);
  // R551 I2: a backup the close cancelled: nothing kept, nothing recorded; its own sentence names the project.
  if (err instanceof BackupCancelledError) return new ApiError(409, "LIBRARY_CLOSED", err.message);
  if (err instanceof WrongPassphraseError) return new ApiError(401, "WRONG_PASSPHRASE", "That passphrase is not correct.");
  if (err instanceof InvalidRecoveryCodeError) return new ApiError(401, "WRONG_PASSPHRASE", "That recovery code is not valid.");
  if (err instanceof ProjectLockedError) return new ApiError(423, "PROJECT_LOCKED", "This project is locked. Its passphrase is needed.");
  if (err instanceof NotFoundError) return new ApiError(404, "NOT_FOUND", err.message);
  if (err instanceof NotALibraryError) return new ApiError(404, "NOT_FOUND", "That folder is not a library.");
  if (err instanceof GovernanceLooseningError) return new ApiError(400, "VALIDATION", err.message);
  if (err instanceof GovernanceConflictError) return new ApiError(409, "CONFLICT", err.message);
  if (err instanceof InvalidInputError) return new ApiError(400, "VALIDATION", err.message);
  if (err instanceof KeyFileChangedError) return new ApiError(409, "CONFLICT", err.message);
  if (err instanceof FieldworkInUseError) return new ApiError(409, "CONFLICT", err.message);
  if (err instanceof ReviewEntryDecidedError) return new ApiError(409, "CONFLICT", err.message);
  if (err instanceof UnknownStyleError) return new ApiError(404, "NOT_FOUND", "That citation style is not available.");
  if (err instanceof CslBundleMissingError) return new ApiError(503, "UNAVAILABLE", "The citation styles are not installed.");
  // A settings file of this computer that cannot be read: nothing was written over it; `reason`
  // names it, so the desktop app can offer its reset (Task 66 I1, Task 68).
  if (err instanceof AppSettingUnreadableError) {
    const which = SETTINGS_FILES[err.fileName];
    return new ApiError(503, "UNAVAILABLE", which ? `${which.what} could not be read, so ${which.it} not changed.` : "A settings file of this app could not be read, so it was not changed.", which?.reason);
  }
  if (err instanceof AppSettingReadableError) {
    const which = SETTINGS_FILES[err.fileName];
    const what = which ? which.what : "That settings file";
    if (err.missing) return new ApiError(409, "CONFLICT", `${what} ${which?.it === "they were" ? "are" : "is"} not there, so there is nothing to reset.`);
    return new ApiError(409, "CONFLICT", `${what} can be read, so nothing was reset.`);
  }
  // A file of the app itself is missing (a damaged installation); its message names what, never where.
  if (err instanceof ResourceMissingError) return new ApiError(503, "UNAVAILABLE", err.message);
  if (err instanceof CustomStyleSandboxError || err instanceof SandboxError) return new ApiError(400, "VALIDATION", "That citation style could not be used (it is too complex or took too long).");
  // R773 (FR-689): no name recorded to replace is told apart from a participant truly without a code.
  if (err instanceof ParticipantCodeMissingError && err.reason === "no-names") {
    return new ApiError(409, "CONFLICT", "A participant in these sources has no name recorded in this project yet, so the app cannot tell which names to replace, and they cannot be cited.");
  }
  // FR-804: a project that is not encrypted keeps no list of names at all (as the reference export says it).
  if (err instanceof ParticipantCodeMissingError && err.reason === "no-list") {
    return new ApiError(
      409,
      "CONFLICT",
      "These sources involve a participant, and this project keeps no list of participants' names, so the app cannot tell which names to replace, and they cannot be cited.",
    );
  }
  if (err instanceof ParticipantCodeMissingError) return new ApiError(409, "CONFLICT", "A participant in these sources has no participant code yet, so they cannot be cited.");
  if (err instanceof ExportDestinationError) return new ApiError(400, "VALIDATION", err.message);
  if (err instanceof ExportCancelledError) return new ApiError(409, "LIBRARY_CLOSED", err.message); // R551 M6
  if (err instanceof ExportFailedError) return new ApiError(500, "INTERNAL", "The export could not be finished; nothing was left half-written.");
  if (err instanceof BackupNotRecordedError) return new ApiError(500, "INTERNAL", err.message);
  if (err instanceof DestroyedParentError || err instanceof MissingParentError) return new ApiError(409, "CONFLICT", "The file this would be made from is no longer there.");
  if (err instanceof KeyNotAvailableError) return new ApiError(423, "PROJECT_LOCKED", "This project is locked. Its passphrase is needed.");
  if (err instanceof DecryptionError || err instanceof EncryptionFormatError) return new ApiError(409, "CONFLICT", "An encrypted file could not be read (damaged, or made with another key).");
  if (err instanceof PathEscapeError) return new ApiError(400, "VALIDATION", "That path is not allowed.");
  if (err instanceof RestoreError) return new ApiError(400, "VALIDATION", err.message);
  if (err instanceof AuditChainInvalidError) return new ApiError(409, "CONFLICT", "The audit log does not verify, so this cannot be done.");
  if (err instanceof AnchorsUnreadableError || err instanceof TornFileError || err instanceof AuditLogUncertainError || err instanceof AnnotationsUnreadableError) return new ApiError(409, "CONFLICT", "A library record is damaged; see the library's integrity warnings.");
  if (err instanceof UnsafeFileError) return new ApiError(400, "VALIDATION", "This file could not be opened safely.");
  if (err instanceof LinkedContentChangedError) return new ApiError(409, "CONFLICT", "A linked file changed on disk.");
  // FR-846 B: only a destroyed file's line can be hidden; the screen offers it on no other line, so a request for a file
  // that is not destroyed was made on a view that no longer holds: the lead the screen already says for a conflict.
  if (err instanceof AssetNotDestroyedError) return new ApiError(409, "CONFLICT", "Something changed in the meantime.");
  if (err instanceof ProxyRecordRefusedError) return new ApiError(409, "CONFLICT", "That viewing copy was not recorded.", err.code);
  if (err instanceof SecretStoreUnavailableError) return new ApiError(503, "UNAVAILABLE", "This computer's keyring is not available.");
  // This computer's list of old library copies could not be read: nothing written (Task 68, ruling 1).
  if (err instanceof OldCopiesUnreadableError) return new ApiError(503, "UNAVAILABLE", err.message);
  if (err instanceof WatchedFoldersUnreadableError) return new ApiError(503, "UNAVAILABLE", err.message);
  // A watched folder's file the researcher acted on is not on this computer, or is changing: nothing was read (W7).
  if (err instanceof WatchFileNotLocalError) return new ApiError(409, "CONFLICT", err.message);
  // A watched folder that did not answer (A6).
  // FR-741 (R503 m): the watch stopped between the act's request and its turn; nothing was done, and a new try runs
  // without the watch.
  if (err instanceof WatchStoppedError) return new ApiError(409, "CONFLICT", "Watching of this folder stopped before this could be done, so nothing was changed. Try again.");
  // FR-780 (R715): a file not read because an earlier read in its folder was let go and has not answered yet (a drop,
  // a consent form): the same answer as a watched folder that did not answer, checked first.
  if (err instanceof SourceFolderNotAnsweringError) return new ApiError(503, "UNAVAILABLE", FOLDER_NOT_ANSWERING_TEXT);
  if (err instanceof FolderNotAnsweringError) return new ApiError(503, "UNAVAILABLE", FOLDER_NOT_ANSWERING_TEXT);
  if (err instanceof ApprovedFoldersUnreadableError) return new ApiError(503, "UNAVAILABLE", err.message);
  if (err instanceof MoveVerificationError) return new ApiError(409, "CONFLICT", "The copied library did not verify; the old copy is kept and nothing was switched.");
  if (err instanceof LockNotWritableError) return new ApiError(409, "READ_ONLY", "The library's lock file cannot be written.");
  if (err instanceof GovernanceParseError) return new ApiError(400, "VALIDATION", err.message);
  if (err instanceof GovernanceViolationError) return new ApiError(400, "VALIDATION", err.message);
  if (err instanceof ImmutableProvenanceError) return new ApiError(400, "VALIDATION", "A source's provenance cannot be changed.");
  if (err instanceof CustomStyleError) return new ApiError(400, "VALIDATION", err.message);
  if (err instanceof NoMediaError) return new ApiError(400, "VALIDATION", err.message);
  if (err instanceof AcknowledgementRequiredError) return new ApiError(409, "ACKNOWLEDGEMENT_REQUIRED", err.explanation);
  if (err instanceof RecoveryPendingError) return new ApiError(409, "CONFLICT", err.reason === "reopen" ? RECOVERY_PENDING_REOPEN_TEXT : RECOVERY_PENDING_TEXT);
  if (err instanceof FolderNotEmptyError || err instanceof AlreadyALibraryError) return new ApiError(409, "CONFLICT", err.message);
  if (err instanceof WrongLibraryError || err instanceof LibraryMovedError || err instanceof CorruptLibraryError) return new ApiError(409, "CONFLICT", err.message);
  if (err instanceof LibraryNotWritableError) return new ApiError(409, "READ_ONLY", err.message);
  if (err instanceof MoveNotAllowedError) {
    // Changes still being written are a passing conflict, not a rule (R106).
    if (err.code === "pending-writes") return new ApiError(409, "CONFLICT", "Some changes are still being written. Try the move again in a moment.");
    // FR-1188: another computer opened the old copy while it was being deleted: part of it is gone, so not a refusal.
    if (err.code === "old-copy-taken") return new ApiError(409, "CONFLICT", "Something changed in the meantime.");
    if (err.code === "move-unfinished") return new ApiError(409, "CONFLICT", err.message);
    return new ApiError(403, "POLICY_DENIED", "The library cannot be moved there.", err.message);
  }
  if (err instanceof InvalidConfirmTokenError) return new ApiError(400, "VALIDATION", "That confirmation is not valid (it is single use and expires).");
  // FR-834: a job asked for on a file a destruction is destroying now: the words of a file that is no longer there.
  if (err instanceof DestructionInProgressError) return new ApiError(409, "CONFLICT", "The file this would be made from is no longer there.");
  // FR-793: no reason: the error's text (the helper's start-up output) never reaches an answer or an event.
  if (err instanceof WorkerUnavailableError) return new ApiError(503, "WORKER_UNAVAILABLE", "The media helper is not running.");
  // An optional tool (Task 48a, R126): a missing one is named (reason = its tool id) so the interface
  // can offer the Optional tools screen; a failed install or update keeps the worker's code (reason).
  if (err instanceof WorkerToolError && err.code === "TOOL_NOT_INSTALLED") return new ApiError(409, "TOOL_NOT_INSTALLED", TOOL_NOT_INSTALLED_TEXT, err.tool);
  if (err instanceof WorkerJobError && err.code.startsWith("TOOL_")) return new ApiError(502, "TOOL_FAILED", "The tool could not be installed or updated. Nothing was left half-installed; try again later.", err.code);
  if (err instanceof WorkerJobError) return new ApiError(502, "INTERNAL", "The media helper could not finish the job.", err.code);
  // R439 (1): a full disk (or a quota), by its code or one it wraps, in plain words on every route: a condition the
  // researcher can mend and then retry (503, as the file's other "not available now" answers), no path or system text.
  if (isDiskFull(err)) return new ApiError(503, "DISK_FULL", "The disk is full. Free some space and try again.");
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ENOENT" || code === "ENOTDIR") return new ApiError(404, "NOT_FOUND", "That file or folder could not be found.");
  if (code === "EACCES" || code === "EPERM") return new ApiError(409, "READ_ONLY", "That file or folder cannot be written to.");
  if (code === "FST_ERR_CTP_BODY_TOO_LARGE") return new ApiError(413, "PAYLOAD_TOO_LARGE", "The request is too large.");
  if (typeof code === "string" && code.startsWith("FST_ERR_CTP")) return new ApiError(400, "VALIDATION", "The request body is not valid JSON.");
  if (code === "FST_ERR_VALIDATION") return new ApiError(400, "VALIDATION", (err as Error).message);
  // A TypeError is a bug or an unchecked value: never echo its message (it may hold data).
  if ((err as { name?: string } | undefined)?.name === "ZodError") return new ApiError(400, "VALIDATION", "Some values are not valid.");
  return new ApiError(500, "INTERNAL", "Something went wrong. Nothing was changed by this request unless it says otherwise.");
}

/**
 * A failure as a live event tells it (FR-652, R96): what a route answers for the same failure, its code and a
 * sentence a person can read (an unknown error: the general sentence), never the error's name, message or stack.
 */
export function eventError(err: unknown, roots: Iterable<string>): ErrorBody["error"] {
  return errorBody(toApiError(err), roots).error;
}

/**
 * The app's own folder, which each logged frame's path is made relative to: the repository (the service runs from
 * `apps/library-service/src`), or the built service's folder (its bundle stands at the folder's top).
 */
const APP_ROOT = ((here: string) => (basename(here) === "src" ? resolvePath(here, "..", "..", "..") : here))(dirname(fileURLToPath(import.meta.url)));

/** What a log line about a failure carries (FR-794, R755). */
export interface ErrorLogFields {
  /** The kind of the error: its class name (`errorName`). */
  err: string;
  /** The app's own code of the error, where its class has one (`err.code` is blanked by the logger's redaction). */
  errCode?: string;
  /** The system's code (`ENOENT`, `EACCES` …). */
  errno?: string;
  /** The program's stack frames, without the stack's first line (which repeats the message), relative to the app. */
  at?: string[];
}

/** A system error's code. */
const SYSTEM_CODE = /^E[A-Z0-9]{2,31}$/u;
/** An app's code: one word of letters, digits, `_`, `-` or `.` (`CONFLICT`, `TOOL_FAILED`, `move-unfinished`). */
const APP_CODE = /^[A-Za-z][\w.-]{0,63}$/u;
/** A frame of the stack as V8 writes it. */
const FRAME = /^\s+at \S/u;
const MAX_FRAMES = 20;

/**
 * A failure as a log line carries it (FR-794, R755): the KIND of the error and its codes, never its message — which may
 * hold a path inside the library, a file's name, a title, a person's name or an address with its key. The frames are
 * the stack's lines after its message (a message's own lines are never taken for frames), each path in them made
 * relative to the app as `scrubPaths` does (any other absolute path becomes `<path>`).
 */
export function errorLogFields(err: unknown): ErrorLogFields {
  // Only an Error has a kind: anything else thrown (a string's first word may be a name) is "Error".
  if (!(err instanceof Error)) return { err: "Error" };
  const out: ErrorLogFields = { err: errorName(err) };
  const code = (err as { code?: unknown }).code;
  if (typeof code === "string" && SYSTEM_CODE.test(code)) out.errno = code;
  else if (typeof code === "string" && APP_CODE.test(code)) out.errCode = code;
  const msg = typeof err.message === "string" ? err.message : "";
  const at = msg ? (typeof err.stack === "string" ? err.stack.indexOf(msg) : -1) : 0;
  // R775 (Minor 1): a message not found in the stack (changed after the stack was read) leaves no way to tell its
  // own lines from the frames, so no frames are logged.
  if (typeof err.stack === "string" && at >= 0) {
    // The stack begins with the message as it was when the error was made: everything up to its end is left out (an
    // empty message: the stack's first line, which is the error's name).
    const rest = msg ? err.stack.slice(at + msg.length) : err.stack.slice(err.stack.indexOf("\n") + 1 || err.stack.length);
    const frames = rest
      .split("\n")
      .filter((l) => FRAME.test(l))
      .slice(0, MAX_FRAMES)
      .map((l) => scrubPaths(l.trim().replace(/file:\/\//gu, ""), [APP_ROOT]));
    if (frames.length) out.at = frames;
  }
  return out;
}

/**
 * A note another part of the app hands one of the service's sinks, as a log line may carry it (R775): kept only when it
 * begins with one of `known` (the sink's own notes, or the app's own fixed sentences, which name kinds and codes only),
 * and at most `max` characters (an empty beginning matches nothing); any other note (an error's text, which can hold
 * a title or an address) is undefined.
 */
export function kindNote(note: unknown, known: readonly string[], max = 2000): string | undefined {
  // R786: an empty beginning would keep any text, so it keeps nothing.
  if (typeof note !== "string" || !known.some((k) => k !== "" && note.startsWith(k))) return undefined;
  return note.slice(0, max);
}

/** The response body for an error, scrubbed of absolute paths (library-relative inside `roots`). */
export function errorBody(e: ApiError, roots: Iterable<string>): ErrorBody {
  const rs = [...roots];
  return {
    error: {
      code: e.code,
      message: scrubPaths(e.message, rs),
      ...(e.reason !== undefined ? { reason: scrubPaths(e.reason, rs) } : {}),
    },
  };
}
