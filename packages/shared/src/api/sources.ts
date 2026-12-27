/** Source records as the service sends them to the UI (Task 34a d). */

export type VerificationStatus = "verified" | "single-source" | "unverified" | "conflict" | "user-confirmed";

/** Where a piece of evidence came from, in words the UI can show as is. */
export interface EvidenceOrigin {
  /** embedded, lookup, platform-json, page-dom, filename, ai, zotero, refman, ocr, user. */
  kind: string;
  /** Plain words, e.g. "an online lookup (crossref)", "the web page", "the researcher". */
  label: string;
  provider?: string;
}

export interface FieldEvidenceEntry {
  value: unknown;
  from: EvidenceOrigin;
  /** The passage the value was read from, when one was recorded (AI evidence). */
  quote?: string;
  /** When it was recorded (ISO time). */
  at: string;
}

/** One field's verification and the evidence behind it. */
export interface FieldReview {
  /** JSON pointer into the source, e.g. "/title", "/issued". */
  field: string;
  /** "none": evidence exists but the field has not been checked. */
  status: VerificationStatus | "none";
  /** Names of the checks that ran. */
  checks: string[];
  /** Why it has this status, in plain words. */
  reason?: string;
  /** The record's value when it was checked. */
  current?: unknown;
  /** The differing values, for a conflict. */
  values?: Array<{ value: unknown; from: EvidenceOrigin }>;
  evidence: FieldEvidenceEntry[];
}

/**
 * `PATCH /projects/:id/sources/:sid/fields`: the researcher's value for one field, recorded as their
 * own evidence (the field becomes "user-confirmed" when it agrees). `field` is a top-level field
 * ("/title", "/issued" …) or one identifier under the verification report's own key
 * ("/identifiers/doi", R149), so a FieldReview's `field` can be posted back unchanged. Anything else
 * is refused (400 VALIDATION). An ISBN may be one string or a list.
 */
export interface FieldConfirmRequest {
  field: string;
  value: unknown;
}

/** The identifiers that can be confirmed one at a time (`/identifiers/<key>`, R149); the library's CONFIRMABLE_IDENTIFIERS. */
export const CONFIRMABLE_IDENTIFIER_KEYS: readonly string[] = ["doi", "isbn", "issn", "url", "platformPostId", "arxiv"];

/**
 * A linked file of a source record as the service sends it: its library-relative path only (R132). R480 e: in the
 * answer of `GET /projects/:id/sources/:sid` (the one source the reader reads; never a list route), `missing: true`
 * when the file cannot be found now by the Missing files rule (R503 f, R510: nothing at its path, any symbolic link at
 * its path — whether or not it leads to a file — or a folder there; a file the app cannot read through). Absent: there, or not judged (other
 * routes, an older service). The reader opens the first PDF that is not missing.
 */
export interface LinkedFileView {
  libraryRelativePath: string;
  missing?: true;
}

/**
 * Added to every source record the service sends (`GET`/`PATCH /projects/:id/sources/:sid`,
 * `PATCH …/fields`, `POST …/recheck`), next to the stored record's own keys. In those records a
 * linked file's absolute path is left out (R132): `assets[].linked` keeps only `libraryRelativePath`.
 */
export interface SourceRecordExtras {
  /** Every field that has a verification or evidence, sorted by field. */
  fields: FieldReview[];
}

// ---- verification and background work of a source (Task 47) ----
//
// - `PATCH /projects/:id/sources/:sid/fields` FieldConfirmRequest → the source record (+ SourceRecordExtras)
// - `POST /projects/:id/sources/:sid/recheck` (no body)           → the source record (+ SourceRecordExtras)
// - `POST /projects/:id/recheck` (no body)                        → ProjectRecheckResponse; then
//   `job.progress` events of kind "recheck" (RecheckProgressEvent, R99)
// - `GET /projects/:id/recheck`                                  → ProjectRecheckState (FR-717)
// - `POST /jobs/retry` JobsRetryRequest                           → JobsRetryResponse (R84)

/** `POST /projects/:id/recheck`: the job runs in the background. */
export interface ProjectRecheckResponse {
  jobId: string;
  /** Sources to recheck. */
  total: number;
}

/**
 * `GET /projects/:id/recheck` (FR-717): the project's recheck running now, with its progress as of its last event, or
 * null. A screen that comes back to the library asks it, so a running recheck is shown (and not started twice) before
 * its next event.
 */
export interface ProjectRecheckState {
  running: { jobId: string; done: number; total: number } | null;
}

/** A `job.progress` event of a project recheck: after each source, and once more when finished (with the tallies). */
export interface RecheckProgressEvent {
  kind: "recheck";
  jobId: string;
  projectId: string;
  done: number;
  total: number;
  finished: boolean;
  /** On the last event: sources whose record changed, and those that could not be rechecked. */
  changed?: number;
  failed?: number;
}

/** `POST /jobs/retry`: run a project's failed viewing-copy and OCR jobs again (R84), of one source when named. */
export interface JobsRetryRequest {
  projectId: string;
  sourceId?: string;
}

export interface JobsRetryResponse {
  retrying: true;
}

// Refusals confirming a field and rechecking a source name: the project's rules (403 POLICY_DENIED),
// a locked project (423).

/**
 * R362 c (defect D27): a file or folder inside the open library's own folder (by real path, links followed) is never
 * attached or imported, as watched folders already refuse such a folder (R310 h). The file's sentence is the attach
 * route's outcome for that file (and an import's note for a file of an item that leads into the library); the folder's
 * is the folder import's refusal (dry run, start and resume). A found file waiting for the researcher's check lives
 * there too, so it comes in only through "Use this file" in the review queue. The import file's sentence (R368 a) is the
 * refusal of an import whose OWN file (a ZIP, a BibTeX, RIS, CSL-JSON or Zotero RDF export) lies inside the library —
 * a backup above all, which holds the held files too (a backup is brought back by the restore, not by an import).
 */
/**
 * FR-749 (R546 2; R551 M5, word for word): an attach (or a watched folder's bringing-in) that a close of the library,
 * the opening of another library or the library going offline cancelled before anything of the file was written — it
 * was still looking the file's record up. The attach route answers the file with outcome `cancelled` and this
 * sentence; the page says it with the file's name shown as the researcher's own text.
 */
export const ATTACH_CLOSED_TEXT = {
  before: "The library was closed or went offline before ",
  after: " was attached, so nothing was changed. Attach it again when the library is open.",
} as const;

/**
 * A6, FR-780 (R715; R722 M5: one home): a folder that did not answer — the service's answer to a watched folder's call
 * that did not answer, and attach's reason (`ATTACH_REASONS.notAnswering`) for a file whose read (or another read of its
 * folder) was let go before it answered.
 */
export const FOLDER_NOT_ANSWERING_TEXT = "The folder did not answer. Try again when it is reachable.";

/**
 * R551 M5 (word for word): a watched folder's act ("Bring in the new version…", "Keep the library's copy as it is")
 * cut by a close, another library's opening or the library going offline; nothing was changed.
 */
export const WATCH_ACT_CLOSED_TEXT = "The library was closed or went offline before this could be done, so nothing was changed. Try again when the library is open.";

/**
 * Decision 31 (b), R556 (2) iii — the owner's words: the reason of a file an attach or a watched folder brought in at once,
 * as "needs review", because a metadata service it would have asked had asked to wait (it was left out, not waited for).
 * The attach route's outcome reason ("Stored; it needs review: …") and the first reason of its entry in the review queue.
 */
export const LOOKUP_WAITING_TEXT = "Waiting for lookup service response.";

/**
 * Decision 31 (c), "Look up again" — R577 (4), word for word. `found`, `fromFile`, `nothing`, `notAllowed` and the given-up
 * sentence (`lookUpGaveUpText`) take the place of LOOKUP_WAITING_TEXT in an entry's reasons once its state changes;
 * `notLookedUpYet` and `notLookedUpFailed` are said under the entry's matches; `looking` only on the screen while a look-up
 * runs; `act` is the button, `lookUpAgainAfter` the button before the service's named time. A lookup that failed
 * outright keeps the entry's own reason (today's sentence).
 */
export const LOOK_UP_AGAIN_TEXT = {
  notLookedUpYet: "Not looked up yet: the lookup service asked to wait.",
  looking: "Looking this up again…",
  found: "The lookup service has now answered. Its matches are shown below; nothing changes until you accept one.",
  fromFile: "The match was found from an identifier in the file, which may belong to a work the file cites. Check it against the document first.",
  nothing: "The lookup service has now answered, but it found no match for this item.",
  notAllowed: "This project's rules no longer allow this lookup, so it was not looked up again.",
  gaveUp: "The lookup service asked to wait each time it was tried ({n} tries), so the app has stopped trying by itself. You can still use Look up again.",
  act: "Look up again",
  after: "Look up again (after {time})",
  notLookedUpFailed: "Not looked up: a lookup service could not be reached. You can use Look up again.",
} as const;

/** R577 (4): the given-up sentence with its number of tries. */
export function lookUpGaveUpText(n: number): string {
  return LOOK_UP_AGAIN_TEXT.gaveUp.replace("{n}", String(n));
}

/** R577 (4): the button before the service's named time, with that time as the screen writes it. */
export function lookUpAgainAfter(time: string): string {
  return LOOK_UP_AGAIN_TEXT.after.replace("{time}", time);
}

/** The one sentence for a file whose attach the library's closing cancelled (ATTACH_CLOSED_TEXT around its name). */
export function attachClosedSentence(fileName: string): string {
  return `${ATTACH_CLOSED_TEXT.before}${fileName}${ATTACH_CLOSED_TEXT.after}`;
}

export const IN_LIBRARY_TEXT = {
  file: "That file is inside this library's own folder. Files already in the library cannot be attached again.",
  folder: "That folder is inside this library's own folder, or holds it. Choose a folder outside the library.",
  importFile: "That file is inside this library's own folder. Choose a file outside the library.",
  /** R379 (FR-A14): a reference export's destination (BibTeX, RIS, CSL-JSON) is never written inside the library. */
  exportFile: "That place is inside this library's own folder. Choose a place outside the library.",
} as const;

/**
 * FR-783 (R735): a change that waits on a file whose folder has not answered for more than 30 seconds, as the service
 * says it — the event `source.wait` (`{ wait: SourceWaitView | null, ended?: "given-up" }`) and `library.state`'s
 * `sourceWait` (the same view, or null). `project` is the project's name; `folder` is the last name of the file's folder
 * only (never a path, never the file's name), absent while the project is encrypted and locked (or its lock is pending)
 * and for a file inside the library's own folder. `stopping`: the change has been asked to end (a stop, a lock with a
 * key, the library's close). The stop: `POST /libraries/source-wait/stop { id }` → `{ stopped: boolean }`.
 */
export interface SourceWaitView {
  id: string;
  projectId: string;
  project: string;
  folder?: string;
  stopping: boolean;
}

/**
 * FR-786 (R758): the library's own folder has not answered the service's probe for more than 30 seconds, as the
 * service says it — `source.wait` frames of their own, `{ libraryFolder: LibraryFolderView | null }` (null: it answered,
 * or its library's close has returned), and `library.state`'s `libraryFolder` (open and closed forms), present only
 * while not null. `lockWaiting`: an encrypted project of that library was locked and its key waits on the folder. It
 * carries no name and no path.
 *
 * FR-795 (R759): the optional keys, each present only when true. `gone`: two probe answers in a row found the folder
 * gone (the library is read-only, reason "offline", until it is opened again). `otherLibrary`: a different library is
 * at the place, and it was not opened. `downloadsStopped`: download runs were cut when it went.
 *
 * R796 (rulings 13 to 22 of the plan's section 7, replacing R759's ruling 4): `projectsKept`: encrypted projects that
 * were unlocked when the folder went are still unlocked in the service's memory, for `GONE_KEYS_KEPT_MINUTES` from the
 * going. `projectsLocked`: that time ran out with the folder still gone, and they were locked. Never both.
 */
export interface LibraryFolderView {
  lockWaiting: boolean;
  gone?: true;
  otherLibrary?: true;
  projectsKept?: true;
  projectsLocked?: true;
  downloadsStopped?: true;
}

/**
 * R796 (ruling 13): how long the keys of the projects that were unlocked are kept in memory after the library's folder
 * went, in minutes. The service counts it and the notice names it. 0 locks at once (R759's ruling 4, as first built);
 * Infinity never locks for a lost folder.
 */
export const GONE_KEYS_KEPT_MINUTES = 10;

/**
 * FR-795 (R759 ruling 6, S6, word for word): the message of the 503 LIBRARY_OFFLINE that answers every request needing
 * the library while its folder is gone. The interface says it in these words alone.
 */
export const LIBRARY_FOLDER_GONE_TEXT = "The library's folder cannot be found, so this could not be done. The library opens again by itself when its folder is back.";

/** POST /projects/:id/page-text */
export interface PageTextResponse {
  jobId: string;
  total: number;
}

/** GET /projects/:id/page-text */
export interface PageTextState {
  missing: number;
  running: (PageTextResponse & { done: number }) | null;
}

/** job.progress carries counts only, even when reading a page fails. */
export interface PageTextProgressEvent extends PageTextResponse {
  kind: "page-text";
  projectId: string;
  done: number;
  finished: boolean;
  added?: number;
  failed?: number;
  stopped?: "locked" | "closed";
}

/** POST /projects/:id/comment-text */
export interface CommentTextResponse {
  jobId: string;
  total: number;
}

/** GET /projects/:id/comment-text: the videos saved before comments were searchable, and those no press can help. */
export interface CommentTextState {
  missing: number;
  beyondHelp: number;
  running: (CommentTextResponse & { done: number }) | null;
}

/** job.progress carries counts only, even when a video's comments cannot be made searchable. */
export interface CommentTextProgressEvent extends CommentTextResponse {
  kind: "comment-text";
  projectId: string;
  done: number;
  finished: boolean;
  made?: number;
  failed?: number;
  /** The project's rules refused the first video in hand: the work ended there. */
  refused?: true;
  stopped?: "locked" | "closed";
}

export const PAGE_TEXT_TEXT = {
  missing: (n: number) => n === 1
    ? "1 page saved with the browser extension is not searchable yet."
    : `${n} pages saved with the browser extension are not searchable yet.`,
  description: "The app makes the text of saved pages searchable. It also records any title, author, date and site the pages provide. Your edits are kept.",
  button: "Make saved pages searchable",
  progress: "Saved pages progress",
  reading: "Reading the saved pages' text.",
  finished: (added: number, failed = 0) =>
    `Finished: ${added} ${added === 1 ? "page" : "pages"} made searchable${failed ? `, ${failed} could not be read.` : "."}`,
  stopped: "Stopped before the end, because the project was locked or the library closed. Press “Make saved pages searchable” again to go on with the pages left.",
  error: (error: string) => `The saved pages could not be made searchable. ${error}`,
  running: "The saved pages of this project are already being read.",
} as const;

export type CommentAuthor =
  | { kind: "name"; text: string }
  | { kind: "number"; n: number }
  | { kind: "uploader" }
  | { kind: "unknown" };

export interface SavedCommentView {
  /** IDs link replies only within this answer. */
  id: string;
  parentId?: string;
  author: CommentAuthor;
  text: string;
  at?: string;
}

/** GET /projects/:id/sources/:sid/comments. Counts include comments beyond the display limit. */
export interface SavedCommentsResponse {
  capturedAt: string;
  timeZone?: string;
  total: number;
  replies: number;
  pseudonymized: boolean;
  comments: SavedCommentView[];
}

export const COMMENTS_TEXT = {
  heading: "Saved comments",
  shortNotice: "Comments are other people's words and names.",
  notice: (date: string) => `Comments are other people's words and names. They were saved with this post on ${date} and are shown as they were saved.`,
  show: "Show the comments",
  hide: "Hide the comments",
  count: (n: number, r: number) => n === 1 ? "1 comment" : r ? `${n} comments, ${r} of them replies` : `${n} comments`,
  replyTo: (author: string) => `In reply to ${author}`,
  partial: (n: number) => `The first 2,000 of ${n} comments are shown.`,
  commenter: (n: number) => `Commenter ${n}`,
  uploader: "The account that posted",
  unknown: "Unknown commenter",
  pseudonymized: "This project's rules pseudonymize names, so commenters are shown by number.",
  unreadable: "The saved comments could not be read. The file is kept as it was.",
  loading: "Reading the saved comments…",
  hit: "Found in a saved comment",
  searchPartial: "(Only part of its saved comments is searchable)",
} as const;
