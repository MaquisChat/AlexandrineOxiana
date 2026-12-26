/** Standing project warning in library.state. The legal basis itself stays out of the frame. */
export const WEB_PAGE_BASIS_BORROWED_WARNING = "web-page-basis-borrowed";
export const WEB_PAGE_BASIS_BORROWED_TEXT = "Web pages use this project's social-media legal basis until you set one for web pages.";

export const WEB_PAGE_BASIS_CAPTURE_NOTE = "This page was saved under the project's legal basis for social media, because none is set for web pages yet. Set one on the project's Governance screen in the app.";
export const WEB_PAGE_BASIS_LABEL = "Default legal basis for web pages (saved with the browser extension or from a pasted address; recorded with each page that gives none)";
export const SOCIAL_MEDIA_BASIS_LABEL = "Default legal basis for social-media captures (recorded with each capture that gives none)";
/** FR-845: the field on the Governance screen and in the "New project" box. */
export const FILES_BASIS_LABEL = "Default legal basis for files you add yourself";
export const WEB_PAGE_BASIS_REASON_PREFIX = "Setting the default legal basis for web pages to “";
export const SOCIAL_MEDIA_BASIS_REASON_PREFIX = "Setting the default legal basis for social-media captures to “";
export const WEB_PAGE_BASIS_GOVERNANCE_WARNING = "Web pages saved with the browser extension are recorded under the social-media basis above, because no basis for web pages is set. The extension says so with each page. Set a basis for web pages to stop this.";

/**
 * Whether the policy engine can read a project's rules file (R379 FR-A18, R58). The policy engine
 * reads governance.yaml strictly: an unknown key, a wrong type or a bad value makes the file
 * unreadable, and then every capture, import, change and export in the project is refused
 * (governance fails closed). The rules' answers say so, so the screens can say it too.
 *
 * - `GET /projects/:id/governance` → `{ yaml, sha256, violations, timeZone, ...GovernanceReadability }` for
 *   the file as it is (`timeZone`: the project's, null when none is set; FR-808).
 * - `PUT /projects/:id/governance` → `{ violations, loosened, sha256, ...GovernanceReadability }` for
 *   the text just saved (a saved text is always readable; its warnings may not be empty).
 */
export interface GovernanceReadability {
  /** False when the policy engine cannot read the rules: every request in the project is then refused. */
  readable: boolean;
  /**
   * When not readable: one plain line per problem, each naming the key and what is wrong (no path). Empty otherwise.
   * At most twenty, then a last line "and N more."; each at most 300 characters, cut with "…" (R397 b).
   */
  issues: string[];
  /** Notes from reading readable rules (a key in an old spelling, an exception that waives nothing). Empty when none. Bounded as `issues`. */
  warnings: string[];
  /**
   * FR-672 (R397 g): what readable rules ask that this project cannot give, as the engine names it; empty when the rules
   * cannot be read or ask nothing it cannot give. Absent from an older service.
   */
  unmet?: GovernanceUnmet[];
  /**
   * FR-636: the `warnings` of readable rules as a code and the rules file's key each, one for one and in the same order;
   * empty when the rules cannot be read or have none. Absent from an older service. At most GOVERNANCE_NOTES_SHOWN,
   * as the warnings are bounded (R770); `notesMore` then says how many more there are.
   */
  notes?: GovernanceNote[];
  /** R770: how many notes there are beyond those in `notes`; absent when none were left out. */
  notesMore?: number;
}

/**
 * FR-636: a line of a project's rules file that the app does not use as written. `code` is one of
 * GOVERNANCE_NOTE_CODES or one a newer service knows; `key` is the rules file's key the line is at.
 */
export interface GovernanceNote {
  code: string;
  key: string;
}

/** FR-636: the notes the Governance screen can say in its own words (core's GovernanceWarning codes). */
export const GOVERNANCE_NOTE_CODES = ["legal-basis-old-name", "legal-basis-old-name-ignored", "exception-unknown-control"] as const;
export type GovernanceNoteCode = (typeof GOVERNANCE_NOTE_CODES)[number];

/**
 * FR-636: the Governance screen's sentence for each known note: what the rules file says, that the app does not use
 * it, and what it uses instead. "exception-unknown-control" is followed by the line's key.
 */
export const GOVERNANCE_NOTE_LINES: Record<GovernanceNoteCode, string> = {
  "legal-basis-old-name":
    "This project's rules file gives a legal basis under the old name “manual_upload”. The app does not use that name: it uses this legal basis for files you add yourself, under the name “manual-upload”. Rename the line to “manual-upload” in the rules file.",
  "legal-basis-old-name-ignored":
    "This project's rules file gives a legal basis under the old name “manual_upload” as well as under “manual-upload”. The app does not use the one under the old name: it uses the one under “manual-upload”.",
  "exception-unknown-control":
    "An exception in this project's rules file names a rule the app does not know. The app does not use it: it waives nothing, and every rule applies as if the exception were not there. The exception is at:",
};
/** FR-636: the sentence for a note the screen does not know, followed by its key. */
export const GOVERNANCE_NOTE_UNKNOWN_TEXT = "A line of this project's rules file is not used by this version of the app:";
/** FR-636: at most this many notes are sent and shown, then "and N more." (as the service bounds its warnings, R397 b). */
export const GOVERNANCE_NOTES_SHOWN = 20;
/** R397 b, R770: what follows a bounded list of lines (the rules' issues, warnings and notes), said once. */
export const andMoreText = (n: number): string => `and ${n} more.`;

/**
 * FR-672: the rules this project cannot meet, as the engine can tell them. "encryption": they require encryption at rest
 * and the project is not encrypted; "pseudonymize-names": the project holds identifiable data, they pseudonymise
 * its file names, and the project is not encrypted (the pseudonym map is kept only encrypted).
 */
export const GOVERNANCE_UNMET = ["encryption", "pseudonymize-names"] as const;
export type GovernanceUnmet = (typeof GOVERNANCE_UNMET)[number];

/** The refusal of a change when the rules require encryption at rest and the project is not encrypted. */
export const GOVERNANCE_NEEDS_ENCRYPTION_REASON = "Governance requires encryption at rest, but this project is not encrypted";
/** The refusal of an identifiable file when the rules pseudonymise names and the project is not encrypted. */
export const GOVERNANCE_NEEDS_PSEUDONYM_MAP_REASON = "Pseudonymized names need the encrypted pseudonym map, but this project is not encrypted";

/** FR-672: the Governance screen's note, in the place of the unreadable rules' alert, when readable rules cannot be met. */
export const GOVERNANCE_UNMET_TEXT = "This project cannot meet its own rules.";
/**
 * FR-672: under that note, one line for each rule it cannot meet: the refusals' own reason, what is refused, and what can
 * be done (R745 1). Rules that require encryption refuse a change to themselves too (the save is judged under them), so
 * the "encryption" line sends the person to a new project; "pseudonymize-names" is this line only when "encryption" is
 * met (its advice then works), else GOVERNANCE_UNMET_PSEUDONYM_WITH_ENCRYPTION_LINE.
 */
export const GOVERNANCE_UNMET_LINES: Record<GovernanceUnmet, string> = {
  encryption: `${GOVERNANCE_NEEDS_ENCRYPTION_REASON}. The app therefore refuses captures, imports, backups and most other changes in this project, and it refuses a change to these rules as well. A project cannot be encrypted after it is made: to go on, make a new project that is encrypted and keep your sources there.`,
  "pseudonymize-names": `${GOVERNANCE_NEEDS_PSEUDONYM_MAP_REASON}. Until that changes, the app refuses every file a capture or an import would add to this project. To go on, change “Pseudonymise file and folder names” below, or keep your sources in a new project that is encrypted.`,
};
/** FR-672 (R745 1): the "pseudonymize-names" line when "encryption" is unmet as well (no change below can be saved then). */
export const GOVERNANCE_UNMET_PSEUDONYM_WITH_ENCRYPTION_LINE = `${GOVERNANCE_NEEDS_PSEUDONYM_MAP_REASON}. The app therefore refuses every file a capture or an import would add to this project.`;

/** FR-672 (R745 1): the note's lines for these unmet rules, the "encryption" line first; kinds not known are left out. */
export function governanceUnmetLines(unmet: readonly string[]): string[] {
  const has = (u: GovernanceUnmet) => unmet.includes(u);
  return GOVERNANCE_UNMET.filter(has).map((u) => (u === "pseudonymize-names" && has("encryption") ? GOVERNANCE_UNMET_PSEUDONYM_WITH_ENCRYPTION_LINE : GOVERNANCE_UNMET_LINES[u]));
}

/** The Governance screen's alert when the rules cannot be read (R379 FR-A18). */
export const GOVERNANCE_UNREADABLE_TEXT = "The app cannot read this project's rules. Until they are corrected it refuses every capture, import, change and export in this project.";
/** The Governance screen's note above the warnings of readable rules. */
export const GOVERNANCE_WARNINGS_TEXT = "The rules were read, with these notes:";
/** The Capture screen's reason when the project's rules cannot be read. */
export const CAPTURE_RULES_UNREADABLE_TEXT = "This project's rules cannot be read, so nothing can be captured here. Correct them on the Governance screen.";
/** The Import screens' reason when the project's rules cannot be read. */
export const IMPORT_RULES_UNREADABLE_TEXT = "This project's rules cannot be read, so nothing can be imported here. Correct them on the Governance screen.";
