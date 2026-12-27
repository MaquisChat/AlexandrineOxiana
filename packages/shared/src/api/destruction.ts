/**
 * A destruction under the retention rule and the old copies of the library a move left behind
 * (R379, FR-A16; R409 d). An old copy this computer still lists that holds files destroyed in a
 * project is named in the destruction certificate as not destroyed, and the project carries this
 * warning until every such copy is gone. The sentences are the ones the researcher reads for it,
 * wherever the project's warnings are shown: the one that fits what can be done (oldCopiesPendingText).
 */
export const DESTRUCTION_OLD_COPIES_PENDING_WARNING = "destruction-old-copies-pending";

/** The app can still delete every such old copy (its offer has not expired and the service holds its token). */
export const OLD_COPIES_DELETE_IN_APP_TEXT =
  "Old copies of this library, left by a move, still hold data that was destroyed here. Delete them on the Move library screen to complete the destruction.";

/** The usual case: the app can no longer delete it; its place is named below the sentence. */
export const OLD_COPIES_DELETE_BY_HAND_TEXT =
  "Old copies of this library, left by a move, still hold data that was destroyed here. Delete the folder named below by hand to complete the destruction; the app will notice when it is gone.";

/** This computer's list of old copies could not be read (at the destruction, or now). */
export const OLD_COPIES_UNCHECKED_TEXT =
  "This computer's list of old copies of this library left by a move could not be read, so whether such a copy still holds the destroyed data could not be checked. Any that does was not destroyed.";

/** This computer has no record of where the old copy is (`dates`: the dates of the moves, YYYY-MM-DD; empty when not known). */
export function oldCopiesNoRecordText(dates: readonly string[]): string {
  const when = dates.length ? `the move of ${[...new Set(dates)].join(", ")}` : "a move (date unknown)";
  return `An old copy of this library, left by ${when}, may still hold data that was destroyed here. This computer has no record of where it is: open the library on the computer that moved it.`;
}

/** What stands behind the warning for one destruction (no path: each old copy by the time of the move that left it). */
export interface DestructionOldCopiesPending {
  /** Library-relative path of the destruction certificate. */
  certificateFile: string;
  /** The old copies still holding the destroyed files, by the time of the move that left each (ISO 8601). */
  oldCopies: Array<{ movedAt: string }>;
  /** The list of old copies could not be read, so whether one holds the files could not be checked yet. */
  unchecked?: true;
}

/** One old copy behind the warning, as the researcher's own screen is told of it (R409 d). */
export interface DestructionOldCopy {
  /** The date of the move that left it (YYYY-MM-DD, in the project's zone); absent when not known. */
  movedOn?: string;
  /**
   * Where it is, from this computer's list of old copies: for the researcher's own screen only (never
   * stored in the library, a certificate, an audit entry or an export). Absent when this computer has
   * no record of it.
   */
  place?: string;
  /** The app can still delete it: its offer has not expired and the service still holds its token. */
  canDelete: boolean;
}

/** `destructionOldCopiesPending[projectId]` in the library's state. */
export interface DestructionOldCopiesState {
  /** The sentence that fits (oldCopiesPendingText). */
  message: string;
  destructions: DestructionOldCopiesPending[];
  oldCopies: DestructionOldCopy[];
  /** This computer's list could not be checked (at a destruction, or now). */
  unchecked?: true;
}

/**
 * Every sentence that applies (R409 d, R429 f), in this order: the list could not be checked; else
 * (only when it could) this computer has no record of an old copy; and, for the old copies whose
 * place is known or which the app can still delete (FR-1152: also with no place to name), what to do:
 * delete them on the Move library screen when the app can still delete every one, else the folders
 * named below by hand. With no copy known at all (and the list
 * checked), the by-hand sentence.
 */
export function oldCopiesPendingText(s: Pick<DestructionOldCopiesState, "oldCopies" | "unchecked">): string {
  const out: string[] = [];
  if (s.unchecked) out.push(OLD_COPIES_UNCHECKED_TEXT);
  const unknown = s.oldCopies.filter((c) => c.place === undefined && !c.canDelete);
  // A list that could not be read does not say "no record": its own sentence covers those copies.
  if (!s.unchecked && unknown.length) out.push(oldCopiesNoRecordText(unknown.flatMap((c) => (c.movedOn ? [c.movedOn] : []))));
  const known = s.oldCopies.filter((c) => c.place !== undefined || c.canDelete);
  if (known.length) out.push(known.every((c) => c.canDelete) ? OLD_COPIES_DELETE_IN_APP_TEXT : OLD_COPIES_DELETE_BY_HAND_TEXT);
  return out.length ? out.join(" ") : OLD_COPIES_DELETE_BY_HAND_TEXT;
}

/**
 * FR-751 (R641 B4): the sentence for a destruction's backups step, by its status, from each status's definition in the
 * library (`BackupsStepStatus`, retention.ts): what the app can prove, never the raw code. A status this build does not
 * know is said as such.
 */
const BACKUPS_STATUS_TEXT: Readonly<Record<string, string>> = {
  none: "Backups holding them: no listed backup held these files.",
  pending: "Backups holding them: at least one listed backup is still to be removed; the app will try again.",
  "unknown-pending": "Backups holding them: at least one listed backup that may still hold them is still there.",
  deleted: "Backups holding them: none is left that holds them; the app removed each one that did.",
  "no-longer-present": "Backups holding them: none is left. At least one listed backup is no longer there, and the app has no record of removing it.",
};

export function backupsStatusText(status: string): string {
  return Object.hasOwn(BACKUPS_STATUS_TEXT, status) ? BACKUPS_STATUS_TEXT[status]! : "Backups holding them: the app cannot tell how they stand.";
}

/** One line of a certificate's backups as a person reads it (FR-770). */
export interface BackupsReadingLine {
  /** When: the certificate's `at` for the first line, each amendment's own `at` after it (as the file gives it); absent when the file gives none. */
  at?: string;
  /** The sentence for the status (backupsStatusText). */
  text: string;
  /** The status code itself, when this version does not know it (a newer build's): shown beside the sentence, never dropped (R704 6). */
  unknownCode?: string;
}

const objectOf = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** How long a value shown in place of a status may be (R706 Minor 3): longer, it is cut and ends with "…". */
const SHOWN_VALUE_MAX = 60;

/**
 * What the file holds where its status should be, as text (R704 6, R706 Minor 3): a string as itself; a value that is
 * not a string as its JSON text; with no status at all, the `backups` it gives, else the whole file (an amendment that is
 * not about backups). Kept short. Never dropped, never guessed.
 */
function shownValue(file: Record<string, unknown>): string {
  const backups = objectOf(file.backups);
  const v = Object.hasOwn(backups, "status") ? backups.status : file.backups !== undefined ? file.backups : file;
  const text = typeof v === "string" && v !== "" ? v : (JSON.stringify(v) ?? String(v));
  const chars = [...text];
  return chars.length > SHOWN_VALUE_MAX ? `${chars.slice(0, SHOWN_VALUE_MAX).join("")}…` : text;
}

function lineOf(file: Record<string, unknown>): BackupsReadingLine {
  const status = objectOf(file.backups).status;
  const code = typeof status === "string" ? status : "";
  return {
    ...(typeof file.at === "string" ? { at: file.at } : {}),
    text: backupsStatusText(code),
    ...(!Object.hasOwn(BACKUPS_STATUS_TEXT, code) ? { unknownCode: shownValue(file) } : {}),
  };
}

/**
 * FR-770 (R704 3): a destruction certificate's line on backups and its amendments, in the sentences of
 * `backupsStatusText`, each with its date, in the order they happened: how the backups stood at the destruction (the
 * certificate as written), then each later change (the amendments, oldest first, as the record lists them). Made from
 * the codes at the time of reading, so it holds for certificates of older builds too; the files are not changed. Only
 * an amendment the record marks verified, and whose file could be read, has a line (R706 I2: as the library's
 * `present()` does); what an unverified one says is never read out as a dated fact.
 */
export function backupsReading(original: unknown, amendments: ReadonlyArray<{ verified: boolean; content?: unknown }>): BackupsReadingLine[] {
  if (!original || typeof original !== "object") return [];
  return [lineOf(objectOf(original)), ...amendments.flatMap((a) => (a.verified === true && a.content && typeof a.content === "object" ? [lineOf(objectOf(a.content))] : []))];
}

/** FR-770 (R705): the words of the Governance screen's destruction certificates and of the reading copied from one. */
export const CERTIFICATE_READING_TEXT = {
  heading: "Destruction certificates",
  /** The heading of one certificate (its file name follows it). */
  certificate: "Destruction certificate",
  none: "No destruction certificate has been written for this project.",
  readFailed: "The destruction certificates could not be read.",
  savedAs: "Saved as",
  copy: "Copy the reading",
  copied: "The reading was copied.",
  copyFailed: "The reading could not be copied. Select it and copy it by hand.",
  notTheCertificate: "This is a reading of the certificate, not the certificate itself.",
  /** R706 I2: the certificate's standing, when the audit log records it and the files agree. */
  verified: "This certificate matches the project's audit log.",
  /** R706 I2: when the audit log does not record it (and the route names no problem). */
  unconfirmed:
    "This certificate is not confirmed by the project's audit log. It may come from an older version of the app, or the file may have been put in the folder by hand.",
  /** R706 Minor 6: a certificate that came with a project restored from a backup. */
  inherited: "This certificate comes from the project this one was restored from.",
};

/**
 * What was destroyed and when, as the screen says it ("2 files destroyed on {at} by {actor}."), in parts around the
 * researcher's name (shown apart, as outside text). Undefined when the certificate does not give its time, its actor
 * and its list of files. `stamp` writes the time as a person reads it (FR-807 (1): `eventInstant` of @ao/core, which
 * says "UTC" after it; this package depends on nothing, so the caller gives it, and must).
 */
export function destroyedParts(certificate: unknown, stamp: (at: string) => string): { before: string; actor: string; after: string } | undefined {
  const c = objectOf(certificate);
  if (typeof c.at !== "string" || typeof c.actor !== "string" || !Array.isArray(c.assets)) return undefined;
  const n = c.assets.length;
  return { before: `${n === 1 ? "1 file destroyed" : `${n} files destroyed`} on ${stamp(c.at)} by `, actor: c.actor, after: "." };
}

/**
 * One line of `backupsReading` as plain text: "{at} — {sentence}", and " ({code})" for a code this version does not
 * know. `stamp` writes the time, as for `destroyedParts`.
 */
export function backupsLineText(line: BackupsReadingLine, stamp: (at: string) => string): string {
  return `${line.at ? `${stamp(line.at)} — ` : ""}${line.text}${line.unknownCode ? ` (${line.unknownCode})` : ""}`;
}

/** One certificate as the list of the project's certificates gives it (`GET …/retention/certificates`), or as a destruction answers. */
export interface CertificateForReading {
  /** Library-relative path of the certificate file. */
  certificateFile: string;
  /** As presented (its backups brought up to date). */
  certificate?: unknown;
  /** As written at the destruction. */
  original?: unknown;
  /**
   * Whether the certificate file is the one the audit log records: the route's `verified`, and only that (R709). Absent
   * while no verification has answered (a certificate just made, before the list is read again): no standing line then.
   */
  verified?: boolean;
  amendments: ReadonlyArray<{ verified: boolean; content?: unknown }>;
  /** Where the files disagree with the audit log (the service's plain words). */
  problem?: string;
  /** The project it came from, when it came with a project restored from a backup (never shown: only that it did). */
  inheritedFrom?: string;
}

/**
 * R706 I2: the one line on a certificate's standing, on the screen and in the copied reading: the route's `problem`
 * when it names one; else whether the route's verification confirms the certificate. None while no verification has
 * answered (R709: the line says a check was made, so it is never inferred).
 */
export function certificateStanding(c: Pick<CertificateForReading, "verified" | "problem">): { kind: "verified" | "unconfirmed" | "problem"; text: string } | undefined {
  if (c.problem) return { kind: "problem", text: c.problem };
  if (c.verified === undefined) return undefined;
  return c.verified ? { kind: "verified", text: CERTIFICATE_READING_TEXT.verified } : { kind: "unconfirmed", text: CERTIFICATE_READING_TEXT.unconfirmed };
}

/**
 * FR-770 (R705 b, R706): the plain-text reading of a certificate that "Copy the reading" copies: what was destroyed and
 * when; that it came with a restored project, when it did; the backups sentences with their dates, in order; the file as
 * the screen shows it; its standing (certificateStanding), when a verification has answered; and, last, that this is a reading and not the certificate.
 * `stamp` writes each time, as on the screen (FR-807 (1)).
 */
export function certificateReadingText(c: CertificateForReading, stamp: (at: string) => string): string {
  const d = destroyedParts(c.certificate ?? c.original, stamp);
  return [
    ...(d ? [`${d.before}${d.actor}${d.after}`] : []),
    ...(c.inheritedFrom ? [CERTIFICATE_READING_TEXT.inherited] : []),
    ...backupsReading(c.original ?? c.certificate, c.amendments).map((line) => backupsLineText(line, stamp)),
    `${CERTIFICATE_READING_TEXT.savedAs} ${c.certificateFile}`,
    ...(certificateStanding(c) ? [certificateStanding(c)!.text] : []),
    CERTIFICATE_READING_TEXT.notTheCertificate,
  ].join("\n");
}
