import type { PolicyAction } from "@ao/core";
import { KeyWipedError } from "../crypto/format.js";

/** The library is open read-only; nothing was evaluated or written. */
export class ReadOnlyLibraryError extends Error {
  override name = "ReadOnlyLibraryError";
  constructor(readonly reason?: string) {
    super(`The library is open read-only${reason ? ` (${reason})` : ""}; changes are not allowed`);
  }
}

/**
 * FR-749 (R546 1): the library has been closed (or the session that asked is closing it), so nothing more is written
 * through it; nothing was evaluated or written, and nothing of this change is in the library's folder.
 */
export class LibraryClosedError extends Error {
  override name = "LibraryClosedError";
  constructor() {
    super("The library has been closed; nothing more can be changed through it");
  }
}

/**
 * R551 M2: a change asked its own library to close. The close would wait for that change for ever, so it is refused:
 * the library stays open and the change's turn ends as it would have.
 */
export class CloseInsideChangeError extends Error {
  override name = "CloseInsideChangeError";
  constructor() {
    super("A change cannot close its own library; the library was left open");
  }
}

/**
 * The governance engine denied the action. The deny decision has been audited. `missingDefaultBasis` (FR-845): a NEW file
 * was refused only because no default legal basis is set for its kind of import; the kind, by its key in
 * `consent.defaultLegalBasis`. A mark inside the program: no answer, audit entry or record holds it.
 */
export class PolicyDeniedError extends Error {
  override name = "PolicyDeniedError";
  constructor(
    readonly reason: string,
    readonly action: PolicyAction,
    readonly missingDefaultBasis?: string,
  ) {
    super(reason);
  }
}

/** An encrypted project's key is not in the key ring. */
export class ProjectLockedError extends Error {
  override name = "ProjectLockedError";
  constructor(readonly projectId: string) {
    super(`Project ${projectId} is locked; unlock it with its passphrase or recovery code`);
  }
}

/**
 * A refusal because the project is locked: `ProjectLockedError`, or `KeyWipedError` from an opening whose key a lock
 * wiped mid-read (R386 a). A reader that tolerates what it cannot read lets these through: a lock is "locked", never
 * "damaged", "not found" or a shorter result (R404). A file sealed under a key id that is not the project's (a
 * KeyNotAvailableError that is not a wiped key) stays damage.
 */
export function isLockedRefusal(err: unknown): boolean {
  return err instanceof ProjectLockedError || err instanceof KeyWipedError;
}

/** Provenance is immutable once captured (spec 3.2). */
export class ImmutableProvenanceError extends Error {
  override name = "ImmutableProvenanceError";
  constructor() {
    super("Provenance cannot be changed after capture");
  }
}

/** A project's governance settings cannot be honoured by its configuration (e.g. no encryption). */
export class GovernanceViolationError extends Error {
  override name = "GovernanceViolationError";
}

/**
 * The project refuses writes until an earlier problem is resolved: an interrupted change that
 * could not be undone or whose marker is unresolved, or an audit log that could not be repaired
 * or appended to when the library was opened. The library's integrity warnings say which.
 */
export type RecoveryPendingReason = "interrupted-change" | "reopen";

export class RecoveryPendingError extends Error {
  override name = "RecoveryPendingError";
  constructor(
    readonly projectId: string,
    /**
     * R528 M3: what holds the project: an interrupted change not resolved yet (`interrupted-change`), or a problem that
     * is recorded, and writes resume, only when the library is opened again (`reopen`: an audit append that failed at the
     * opening, or a change resolved past an audit log that does not match this computer's record of it, R131 d).
     */
    readonly reason: RecoveryPendingReason = "interrupted-change",
  ) {
    super(
      // FR-736: no advice to reopen, which cannot help while what holds the project stands; the warnings say what does.
      `Project ${projectId} refuses changes until an interrupted change is resolved or its audit log is repaired. ` +
        "The library's integrity warnings say which, and what to do.",
    );
  }
}

/**
 * An interrupted change cannot be resolved the way asked (R27): it is kept only when its marker
 * shows it committed, rolled back only when it is uncommitted and its marker is valid; an invalid
 * marker cannot be acted on at all. `allowed` lists the choices that are possible.
 */
export class PendingWriteChoiceError extends Error {
  override name = "PendingWriteChoiceError";
  constructor(
    readonly txn: string,
    readonly allowed: Array<"roll-back" | "keep">,
    message: string,
  ) {
    super(message);
  }
}

/**
 * The researcher's choice for an interrupted change was recorded but a step of it could not be
 * carried out yet (a file could not be overwritten or put back). The marker keeps the choice; it is
 * tried again by resolving again or on the next open (R131 c). The message is plain language.
 */
export class PendingWriteIncompleteError extends Error {
  override name = "PendingWriteIncompleteError";
  constructor(
    readonly txn: string,
    message: string,
    /** What kept each path from being undone, when known (R519): a cause and the library-relative path. */
    readonly causes: ReadonlyArray<{ kind: string; path: string }> = [],
  ) {
    super(message);
  }
}

/** A path resolves (through a symbolic link) outside the folder it must stay in. */
export class PathEscapeError extends Error {
  override name = "PathEscapeError";
  constructor(readonly path: string) {
    super(`Refusing to write ${path}: it resolves outside its project folder (symbolic link)`);
  }
}

/**
 * A file to append to does not end with a newline (a line cut off by a crash).
 * Such lines are trimmed when the library is opened read-write, except while
 * an interrupted change to the same project is still unresolved.
 */
export class TornFileError extends Error {
  override name = "TornFileError";
  constructor(readonly path: string) {
    super(`Refusing to append to ${path}: its last line is incomplete (interrupted write) and the file was left unchanged. ` +
        "Incomplete lines are trimmed when the library is opened read-write, unless an interrupted change to the project is still unresolved; " +
        "see the library's integrity warnings",
    );
  }
}

/**
 * FR-989: an audit entry could not be written and may have stayed, and the log read again afterwards does not verify, or
 * no longer holds the last entry this app knows of: where the next entry belongs cannot be told, and nothing is written
 * until the library is opened again (or the log is back).
 */
export class AuditLogUncertainError extends Error {
  override name = "AuditLogUncertainError";
  constructor() {
    super("A library record is damaged; see the library's integrity warnings.");
  }
}

/**
 * FR-1005: highlights or notes to add to a source whose earlier ones cannot be read now (its record counts them; their
 * file is missing). Written without them, the new list would take their place: nothing was written.
 */
export class AnnotationsUnreadableError extends Error {
  override name = "AnnotationsUnreadableError";
  constructor() {
    super("A library record is damaged; see the library's integrity warnings.");
  }
}

/**
 * The project's key file changed between reading it and writing (another new recovery code was issued
 * at the same time): nothing was written by this request (services answer 409 CONFLICT).
 */
export class KeyFileChangedError extends Error {
  override name = "KeyFileChangedError";
  constructor() {
    super("Another new recovery code was issued for this project at the same time, so this request changed nothing. Use the code that was shown, or ask for a new one again");
  }
}

/** A project, source, collection, tag, participant or session id does not exist. */
export class NotFoundError extends Error {
  override name = "NotFoundError";
  constructor(kind: string, id: string) {
    super(`${kind} ${id} not found`);
  }
}

/**
 * A viewing proxy was not recorded (R85): its pending entry is gone (already recorded: recording is
 * idempotent), its original no longer exists, or the project's location rule became stricter than
 * the one the proxy was checked against. Nothing was written.
 */
export class ProxyRecordRefusedError extends Error {
  override name = "ProxyRecordRefusedError";
  constructor(readonly code: "ALREADY_RECORDED" | "ORIGINAL_GONE" | "RULE_CHANGED") {
    super(`the viewing proxy was not recorded (${code})`);
  }
}

/**
 * Ruling R847 (5): a derived text made in memory (`addDerivedText`) that is empty, or longer than DERIVED_TEXT_MAX_CHARS
 * UTF-16 units (it is refused, never cut: the caller cuts). Nothing was written and nothing audited.
 */
export class DerivedTextRefusedError extends Error {
  override name = "DerivedTextRefusedError";
  constructor(readonly code: "EMPTY" | "TOO_LONG") {
    super(`the derived text was not stored (${code})`);
  }
}

/** A derived asset names a parent asset the source no longer has (R85 I1). */
export class MissingParentError extends Error {
  override name = "MissingParentError";
  constructor(readonly assetId: string) {
    super(`the parent asset ${assetId} no longer exists`);
  }
}

/** A derived file was asked for an original that was destroyed under the retention rule (R92 I4). */
export class DestroyedParentError extends Error {
  override name = "DestroyedParentError";
  constructor(readonly assetId: string) {
    super(`the parent asset ${assetId} was destroyed under the project's retention rule`);
  }
}

/**
 * FR-832 (R859): a destruction's plan no longer covers what goes with its originals — a derived file (or a viewing
 * proxy) was stored after the plan was made. The governed change wrote, destroyed and recorded nothing; the
 * destruction makes its plan again from the start (an internal error, not a sentence a person reads).
 */
export class DestroyPlanStaleError extends Error {
  override name = "DestroyPlanStaleError";
  constructor() {
    super("the destruction's plan is out of date: a file derived from a planned original was stored after the plan was made");
  }
}

/** A review entry was already decided (two decisions at once: the first one stands, R176). */
export class ReviewEntryDecidedError extends Error {
  override name = "ReviewEntryDecidedError";
  constructor() {
    super("This entry has already been reviewed.");
  }
}

/** A request's value is not acceptable (a plain message for the person; services answer 400 VALIDATION). */
export class InvalidInputError extends Error {
  override name = "InvalidInputError";
}

/** The data changed between the policy check and the change itself, or while a file was copied: nothing was written. */
export const CHANGED_MEANWHILE = "This record changed while it was being saved; nothing was changed. Try again";

/** A participant or session is still linked to (consent records, sessions, sources): nothing was deleted (R97). */
export class FieldworkInUseError extends Error {
  override name = "FieldworkInUseError";
  constructor(
    what: string,
    readonly links: string[],
  ) {
    super(`${what} cannot be deleted because these still refer to it: ${links.join("; ")}. Remove those links first`);
  }
}
