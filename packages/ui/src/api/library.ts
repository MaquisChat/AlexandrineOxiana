/**
 * Typed methods for the library, sources, collections, tags and citations (Task 33, R113), built on
 * the client's `request()` (and `ndjson()` for the streamed locate search). Shapes mirror
 * apps/library-service/src/routes/{libraries,projects,sources,citations,governance}.ts and the
 * library types they return (SourceRow, SourceFile, AttachOutcome, StyleEntry).
 *
 * Citations are always rendered by the service (participant codes and withheld sources are applied
 * there, R88/R90); the UI only shows and copies the string it returns.
 */
import type {
  DestructionOldCopiesState,
  DeviceNotice,
  DeviceNoticeDismissRequest,
  DeviceNoticeKind,
  IncompleteRollback,
  LibraryFolderRoomRequest,
  LibraryFolderRoomResponse,
  LibrarySuggestedFolderResponse,
  PageTextResponse,
  PageTextState,
  SavedCommentsResponse,
  ProjectReviewPage,
} from "@ao/shared";
import { LIBRARY_CLOSED_TEXT } from "@ao/shared";

import { ApiClientError, type ApiClient, type EventsOptions, type ServiceError, type ServiceEvent } from "./client";
import { isNoAnswerInTime } from "./firstRead";
import { verificationApi } from "./verification";
import { watchedFoldersApi } from "./watchedFolders";
import { zoteroSyncApi } from "./zoteroSync";

// ---------------------------------------------------------------------------------------------
// Shapes

export interface LibraryEntry {
  libraryId: string;
  name: string;
  lastKnownPaths: string[];
}

export type ReadOnlyReason = "locked-by-other-device" | "newer-format" | "offline" | "not-writable" | "moved" | "move-incomplete";

/**
 * The open library's search index when it is not ready (IndexStatus in the service's state.ts, D8):
 * being rebuilt from the files, failed to rebuild, or not writable (a read-only library). Absent when
 * the index is ready.
 */
export type IndexStatus =
  /** `partial`: the index holds only part of the library until the rebuild completes (C1): no list is shown. */
  | { state: "rebuilding"; done: number; total: number; partial?: true }
  | { state: "failed"; message: string; partial?: true }
  | { state: "unavailable"; reason: string };

/** The library the service has open (libraryView in routes/libraries.ts). */
export interface CurrentLibrary {
  libraryId: string;
  name: string;
  mode: "read-write" | "read-only";
  readOnlyReason?: ReadOnlyReason | (string & {});
  /** With "moved": the new place of this old copy's move when that move has not finished (FR-755, R578 (2)). */
  moveUnfinishedTo?: string;
  /** With `moveUnfinishedTo`: the record of that move at the new place is damaged, so the app cannot finish it (R590 N5). */
  moveCannotFinish?: true;
  /**
   * With "move-incomplete": this folder holds the copy of a move that stopped before its old copy was marked; the library
   * is still at this old place (FR-068, R607 c).
   */
  staleMoveOf?: string;
  /** With "locked-by-other-device": the name of the device holding the library (R118; never a user name). */
  lockedBy?: string;
  /** The index when it is not ready (D8). */
  index?: IndexStatus;
}

/** GET /libraries. */
export interface LibraryList {
  libraries: LibraryEntry[];
  current?: CurrentLibrary;
  /** The library open when the app last ran, which could not be reopened at start (D5). */
  notFound?: { libraryId: string; name: string };
  /** The library open when the app last ran, still being opened by the service (I1). */
  reopening?: { libraryId: string; name: string };
  /** This computer's own notices (Task 68): kind and time only. */
  notices?: DeviceNotice[];
}

export interface ReconnectResult extends CurrentLibrary {
  integrity: unknown;
  rebuilt: boolean;
  rebuildSkipped?: string;
  moveIncomplete?: boolean;
  warnings: string[];
}

export interface FoundLibrary {
  path: string;
  moved?: boolean;
  [k: string]: unknown;
}

/** An interrupted change recovery could not settle (R27; GET /libraries/pending-writes). */
export interface PendingWrite {
  txn: string;
  projectId: string;
  /** The project's name, or "library" when the record names none. */
  project: string;
  status: "invalid" | "committed" | "unverifiable" | "uncommitted";
  canKeep: boolean;
  canRollBack: boolean;
  steps: number;
  detail?: string;
  /** FR-736: its latest undo was not complete: the state, and what is in the way with its library-relative path. */
  rollback?: IncompleteRollback;
  /** `somethingThere` (R527, `kept-copy-gone` only): something stands at the place that the app cannot confirm is the file. */
  /** `copyUnread` (R533 (1), `could-not-look` only): what could not be read is the copy the app kept, not the place. */
  causes?: Array<{ kind: string; path: string; somethingThere?: boolean; copyUnread?: boolean }>;
  /** R509: it can be closed as it is (its undo can never complete); `lost`: what that leaves lost, and what is there now. */
  canClose?: boolean;
  lost?: Array<{ path: string; now: "nothing" | "a file" | "something else" | "could-not-look"; source?: string }>;
}

export type PendingWriteChoice = "roll-back" | "keep";

export interface IntegrityWarning {
  projectId: string;
  project: string;
  kind: string;
  detail: string;
  /** FR-736: an undo that is not complete, by its state (chooses the banner's sentence); R527: "unconfirmed" on a closed change. */
  state?: IncompleteRollback;
  /** FR-729: kept with the library until dismissed: its id there. */
  keptId?: string;
  /** R583 M5: for the opening's words about an unfinished move: how many files no longer match. */
  count?: number;
  /** R583: the old copy's place (the researcher's own path), for those words. */
  place?: string;
}

/** The `library.state` event (LibraryState.libraryState in the service). */
export interface LibraryState {
  open?: boolean;
  libraryId?: string;
  name?: string;
  mode?: CurrentLibrary["mode"];
  readOnlyReason?: CurrentLibrary["readOnlyReason"];
  moveUnfinishedTo?: CurrentLibrary["moveUnfinishedTo"];
  moveCannotFinish?: CurrentLibrary["moveCannotFinish"];
  staleMoveOf?: CurrentLibrary["staleMoveOf"];
  lockedBy?: CurrentLibrary["lockedBy"];
  index?: IndexStatus;
  integrityWarnings?: IntegrityWarning[];
  projectWarnings?: Record<string, string[]>;
  /** What stands behind `destruction-old-copies-pending`, per project (R409 d). */
  destructionOldCopiesPending?: Record<string, DestructionOldCopiesState>;
  /** This computer's own notices (Task 68): kind and time only. */
  notices?: DeviceNotice[];
}

/** FR-852 (5): a transcription the service holds as running or waiting (GET /jobs, `transcriptions`). */
export interface RunningTranscription {
  jobId: string;
  projectId: string;
  status: "queued" | "running";
  progress?: number;
  /** Its unencrypted copy lies in the private folder of this computer (`TranscriptionJob.privateCopy`). */
  privateCopy?: boolean;
}

export interface ProjectSummary {
  id: string;
  name: string;
  folder: string;
  encrypted: boolean;
  /** An encrypted project whose helper jobs keep their unencrypted copies in the private folder of this computer (decision 38 b). */
  privateCopies?: boolean;
  unlocked: boolean;
  backups?: unknown;
  acknowledgements?: string[];
  /** Compliance profiles named by the project's rules (sent by the service, R118). */
  profiles?: string[];
}

/**
 * The body of POST /projects (routes/projects.ts). `governanceYaml` is the rules file verbatim ("" is
 * the default rules, which require encryption). An encrypted project needs a non-empty passphrase.
 * `name` is at most 200 characters and must not be blank.
 */
export interface NewProjectRequest {
  name: string;
  governanceYaml: string;
  encryption: { enabled: false } | { enabled: true; passphrase: string };
  /** At most 20 language tags of at most 35 characters. */
  targetLanguages?: string[];
}

/**
 * The answer of POST /projects: the project as GET /projects lists it, and, for an encrypted project
 * only, its recovery code. The service returns the code this once and never stores or logs it.
 */
export interface NewProjectResult {
  project: ProjectSummary;
  recoveryCode?: string;
}

/**
 * The body of POST /projects/:id/recovery-code (routes/projects.ts, Task 61): the project's
 * passphrase again (at most 1024 characters). UI token only; never logged.
 */
export interface NewRecoveryCodeRequest {
  passphrase: string;
}

/**
 * Its answer: the project's new recovery code, returned this once and never stored or logged. The old
 * code stopped working; backups made before still open with the old code (ADR 0006).
 */
export interface NewRecoveryCodeResult {
  recoveryCode: string;
}

export interface Collection {
  id: string;
  projectId: string;
  name: string;
  parentId?: string;
}

export interface Tag {
  id: string;
  /** A project id, or "workspace". */
  scope: string;
  name: string;
  color?: string;
}

export type SourceTypeName = string;

/** SourceRow (packages/library/src/index/db.ts). */
export interface SourceRow {
  id: string;
  projectId: string;
  type: SourceTypeName;
  /** "" while the project is locked. */
  title: string;
  creatorsText: string;
  issuedYear?: string;
  folder: string;
  /** R137, R172: this source has a pending entry of any kind in the project's review queue (nothing else; not field verification). False for a locked row. */
  needsReview: boolean;
  locked: boolean;
  /** A text search needed annotations or saved comments to find this source. */
  matchedIn?: "annotation" | "comment";
  /** Only part of its annotations' text is searchable (R161 b). */
  annotationsPartial?: true;
  commentsPartial?: true;
  /** The record's availability (Task 69); absent for a locked row or a record that could not be read. */
  availability?: SourceAvailability;
  /** R222: the source has a PDF the reader can open (the service's rule); absent in an older answer: cannot tell. */
  hasReadablePdf?: boolean;
}

/**
 * A source's availability as the library records it (@ao/core Availability): "available",
 * "incomplete" (only part of it was saved), "unavailable-on-platform" (a later capture found it
 * gone from its platform); `firstNoticedAt` (ISO time) when recorded. Other values may come later.
 */
export interface SourceAvailability {
  status: string;
  firstNoticedAt?: string;
  /** Task Z5: with "unavailable-on-platform", the item was deleted in the researcher's Zotero library, or is in its bin. */
  zotero?: "deleted" | "bin";
}

/** A page of sources (GET /projects/:id/sources). */
export interface SourcePage {
  total: number;
  items: SourceRow[];
  /** The index awaits a rebuild: annotation text is not searchable yet (R161 a). */
  incomplete?: true;
  /** A read-only library: only titles were searched. */
  limited?: true;
  /** The index is being rebuilt, could not be rebuilt, or cannot be written (D8). */
  index?: IndexStatus;
}

export interface SourceQuery {
  text?: string;
  type?: string;
  collection?: string;
  tag?: string;
  limit?: number;
  offset?: number;
}

export interface TitleVariant {
  lang?: string;
  kind?: string;
  value: string;
  [k: string]: unknown;
}

export interface Creator {
  family?: string;
  given?: string;
  literal?: string;
  role?: string;
  [k: string]: unknown;
}

export interface Asset {
  id: string;
  sourceId: string;
  role: string;
  kind: string;
  path: string;
  encrypted: boolean;
  bytes?: number;
  mime?: string;
  [k: string]: unknown;
}

/** SourceFile (@ao/core) as far as the screens read it; everything else passes through untouched. */
export interface SourceFile {
  formatVersion: number;
  source: {
    id: string;
    type: SourceTypeName;
    title: { variants: TitleVariant[] };
    creators: Creator[];
    container?: unknown;
    publisher?: string;
    issued?: string;
    accessed?: string;
    identifiers?: Record<string, string>;
    citationKey?: string;
    collectionIds: string[];
    tagIds: string[];
    folder: string;
    availability?: SourceAvailability;
    [k: string]: unknown;
  };
  assets: Asset[];
  [k: string]: unknown;
}

export type SourcePatch = Partial<Pick<SourceFile["source"], "type" | "title" | "creators" | "publisher" | "issued" | "accessed" | "identifiers" | "collectionIds" | "tagIds">> & Record<string, unknown>;

/** `cancelled` (FR-749, R546): the library's closing cancelled the file's attach before anything of it was written. */
export type AttachStatus = "created" | "attached" | "duplicate" | "needs-review" | "failed" | "cancelled";
export interface AttachOutcome {
  path: string;
  outcome: AttachStatus;
  sourceId?: string;
  reason?: string;
  note?: string;
}

export interface StyleEntry {
  id: string;
  title: string;
  parent?: string | null;
  custom?: boolean;
}

export type CitationFormat = "text" | "html" | "rtf";

export const PROFILE_IDS = ["irb", "gdpr", "hipaa", "dmp"] as const;
export type ProfileId = (typeof PROFILE_IDS)[number];

/** Keeps only the profile ids the UI knows (badges are labels; the service decides what rules allow). */
export function knownProfiles(list: unknown): ProfileId[] {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter((p): p is ProfileId => typeof p === "string" && (PROFILE_IDS as readonly string[]).includes(p)))];
}

// ---------------------------------------------------------------------------------------------
// Methods

const seg = (s: string) => encodeURIComponent(s);
const proj = (id: string) => `/projects/${seg(id)}`;

export function libraryApi(client: ApiClient) {
  const r = client.request;
  return {
    /** The client itself, for the parts of the library screen that take one (the work lines, components/WorkLines.tsx). */
    client,
    events: (opts: EventsOptions = {}): AsyncGenerator<ServiceEvent, void, undefined> => client.events(opts),
    /** Interrupted changes recovery could not settle, resolved by the researcher's choice (R27). */
    pendingWrites: {
      list: async () => (await r<{ pendingWrites: PendingWrite[] }>("GET", "/libraries/pending-writes")).pendingWrites,
      resolve: (txn: string, choice: PendingWriteChoice) => r<{ txn: string; choice: PendingWriteChoice; projectId: string }>("POST", `/libraries/pending-writes/${seg(txn)}/resolve`, { body: { choice } }),
      /** R509: closes, as it is, a change whose undo can never complete; named with its project. */
      close: (txn: string, projectId: string) => r<{ txn: string; projectId: string }>("POST", `/libraries/pending-writes/${seg(txn)}/close`, { body: { projectId } }),
    },
    libraries: {
      list: (opts: { signal?: AbortSignal } = {}) => r<LibraryList>("GET", "/libraries", opts.signal ? { signal: opts.signal } : {}),
      /** The researcher's "Got it" for a device-level notice (Task 68): POST /settings/notices/dismiss. */
      /** FR-729: dismisses, for good, a warning kept with the library. */
      dismissWarning: (id: string) => r<{ dismissed: true }>("POST", `/libraries/recovery-warnings/${seg(id)}/dismiss`),
      dismissNotice: (kind: DeviceNoticeKind) => r<{ notices: DeviceNotice[] }>("POST", "/settings/notices/dismiss", { body: { kind } satisfies DeviceNoticeDismissRequest }),
      open: (path: string) => r<CurrentLibrary>("POST", "/libraries/open", { body: { path } }),
      create: (path: string, name: string) => r<CurrentLibrary>("POST", "/libraries", { body: { path, name } }),
      /** A folder to offer for a new library, if the service has one (R447 a); nothing is created. */
      suggestedFolder: () => r<LibrarySuggestedFolderResponse>("GET", "/libraries/suggested-folder"),
      /** The free room on the disk under a full path, sent in the body (R447 b, c); absent when it cannot be told. */
      folderRoom: (path: string) => r<LibraryFolderRoomResponse>("POST", "/libraries/folder-room", { body: { path } satisfies LibraryFolderRoomRequest }),
      close: () => r<{ closed: true }>("POST", "/libraries/close"),
      reconnect: (path: string, libraryId: string, opts: { signal?: AbortSignal } = {}) =>
        r<ReconnectResult>("POST", "/libraries/reconnect", { body: { path, libraryId }, ...(opts.signal ? { signal: opts.signal } : {}) }),
      /** Folders holding this library, streamed as the service finds them; an error line is thrown. */
      async *locate(libraryId: string, opts: { roots?: string[]; signal?: AbortSignal } = {}): AsyncGenerator<FoundLibrary, void, undefined> {
        const body = { libraryId, ...(opts.roots ? { roots: opts.roots } : {}) };
        for await (const line of client.ndjson<{ found?: FoundLibrary; done?: boolean; error?: ServiceError }>("POST", "/libraries/locate", { body, ...(opts.signal ? { signal: opts.signal } : {}) })) {
          if (line.error) throw new ApiClientError(200, line.error);
          if (line.found) yield line.found;
          if (line.done) return;
        }
        if (opts.signal?.aborted) return;
        // Ended without its closing line: the search was cut off.
        throw new ApiClientError(0, { code: "INTERNAL", message: "The search stopped before it finished." });
      },
      rebuildIndex: () => r<{ indexed: number; lockedProjects: number; errors: number }>("POST", "/libraries/rebuild-index"),
    },
    projects: {
      list: (opts: { signal?: AbortSignal } = {}) => r<{ projects: ProjectSummary[] }>("GET", "/projects", opts.signal ? { signal: opts.signal } : {}),
      /** Creates a project; the recovery code in the answer is a secret shown once (never kept). */
      create: (body: NewProjectRequest) => r<NewProjectResult>("POST", "/projects", { body }),
      unlock: (id: string, secret: string) => r<{ unlocked: true }>("POST", `${proj(id)}/unlock`, { body: { secret } }),
      lock: (id: string) => r<{ unlocked: false }>("POST", `${proj(id)}/lock`),
      /** Issues a new recovery code (the old one stops working); the code in the answer is a secret shown once. */
      newRecoveryCode: (id: string, body: NewRecoveryCodeRequest) => r<NewRecoveryCodeResult>("POST", `${proj(id)}/recovery-code`, { body }),
      governance: (id: string) => r<{ yaml: string; sha256: string; violations: unknown[] }>("GET", `${proj(id)}/governance`),
    },
    collections: {
      list: (pid: string, opts: { signal?: AbortSignal } = {}) => r<{ collections: Collection[] }>("GET", `${proj(pid)}/collections`, opts.signal ? { signal: opts.signal } : {}),
      create: (pid: string, name: string, parentId?: string) => r<Collection>("POST", `${proj(pid)}/collections`, { body: { name, ...(parentId ? { parentId } : {}) } }),
      update: (pid: string, cid: string, change: { name?: string; parentId?: string | null }) => r<Collection>("PATCH", `${proj(pid)}/collections/${seg(cid)}`, { body: change }),
      remove: (pid: string, cid: string) => r<{ deleted: true }>("DELETE", `${proj(pid)}/collections/${seg(cid)}`),
    },
    tags: {
      list: (pid: string, opts: { signal?: AbortSignal } = {}) => r<{ tags: Tag[]; workspaceTags: Tag[] }>("GET", `${proj(pid)}/tags`, opts.signal ? { signal: opts.signal } : {}),
      create: (pid: string, name: string, scope: "project" | "workspace" = "project") => r<Tag>("POST", `${proj(pid)}/tags`, { body: { name, scope } }),
      /** Project tags; workspace tags use renameWorkspace / removeWorkspace. */
      rename: (pid: string, tid: string, name: string) => r<Tag>("PATCH", `${proj(pid)}/tags/${seg(tid)}`, { body: { name } }),
      remove: (pid: string, tid: string) => r<{ deleted: true }>("DELETE", `${proj(pid)}/tags/${seg(tid)}`),
      /** A workspace tag's new name: governed and audited in every project (R118). */
      renameWorkspace: (tid: string, name: string) => r<Tag>("PATCH", `/workspace-tags/${seg(tid)}`, { body: { name } }),
      /** Deletes a workspace tag from every project's sources, then the workspace (R118). */
      removeWorkspace: (tid: string) => r<{ deleted: true }>("DELETE", `/workspace-tags/${seg(tid)}`),
    },
    sources: {
      comments: (pid: string, sid: string, signal: AbortSignal) => r<SavedCommentsResponse>("GET", `${proj(pid)}/sources/${seg(sid)}/comments`, { signal }),
      pageTextState: (pid: string, signal: AbortSignal) => r<PageTextState>("GET", `${proj(pid)}/page-text`, { signal }),
      makePagesSearchable: (pid: string) => r<PageTextResponse>("POST", `${proj(pid)}/page-text`),
      search: (pid: string, q: SourceQuery = {}, opts: { signal?: AbortSignal } = {}) =>
        r<SourcePage>("GET", `${proj(pid)}/sources`, {
          query: { text: q.text || undefined, type: q.type, collection: q.collection, tag: q.tag, limit: q.limit, offset: q.offset },
          ...(opts.signal ? { signal: opts.signal } : {}),
        }),
      get: (pid: string, sid: string, opts: { signal?: AbortSignal } = {}) => r<SourceFile>("GET", `${proj(pid)}/sources/${seg(sid)}`, opts.signal ? { signal: opts.signal } : {}),
      update: (pid: string, sid: string, patch: SourcePatch) => r<SourceFile>("PATCH", `${proj(pid)}/sources/${seg(sid)}`, { body: patch }),
      /** FR-846 B: hides a destroyed file's line from the source's list of files; the answer is the source's record. */
      hideRow: (pid: string, sid: string, aid: string) => r<SourceFile>("POST", `${proj(pid)}/sources/${seg(sid)}/assets/${seg(aid)}/hide-row`),
      /** FR-846 B ("List again"): lists again every hidden destroyed file of the source; the answer is its record. */
      showRows: (pid: string, sid: string) => r<SourceFile>("POST", `${proj(pid)}/sources/${seg(sid)}/show-rows`),
      /** `attachId` (FR-783): the page's own id for this attach, so that `stopAttach` can stop it. */
      attach: async (pid: string, paths: string[], toSourceId?: string, attachId?: string) =>
        (await r<{ items: AttachOutcome[] }>("POST", `${proj(pid)}/attach`, { body: { paths, ...(toSourceId ? { toSourceId } : {}), ...(attachId ? { attachId } : {}) } })).items,
      /**
       * FR-783 ("Stop attaching"): asks the attach with this id to stop. Its own request then answers file by file; a file
       * let go by the stop is `cancelled` with no reason. `stopped: false` when the service knows no running attach by it.
       */
      stopAttach: (pid: string, attachId: string) => r<{ stopped: boolean }>("POST", `${proj(pid)}/attach/stop`, { body: { attachId } }),
    },
    /** FR-852 (5): the transcriptions the service holds as running or waiting, of unlocked projects (GET /jobs). */
    runningTranscriptions: async () => {
      const list = (await r<{ transcriptions?: unknown }>("GET", "/jobs")).transcriptions;
      // R28 (second rulings, C1): an answer without a list is "not known", not "nothing runs": the call rejects
      if (!Array.isArray(list)) throw new TypeError("transcriptions");
      return list.filter((t): t is RunningTranscription => !!t && typeof (t as RunningTranscription).jobId === "string");
    },
    /** The project's whole review queue (Task 67): how many entries wait (only the total is asked for). */
    reviewQueue: {
      count: async (pid: string, opts: { signal?: AbortSignal } = {}) =>
        (await r<Pick<ProjectReviewPage, "total">>("GET", `${proj(pid)}/review`, { query: { limit: 0 }, ...(opts.signal ? { signal: opts.signal } : {}) })).total,
    },
    /** Field verification, recheck, pictures and retries (Task 34d, api/verification.ts). */
    verification: verificationApi(client),
    /** Where a source came from, and the two acts on it (Task W9, api/watchedFolders.ts). */
    watchedFolders: watchedFoldersApi(client),
    /** The Zotero sync's state, read for the lines under a project's header (Task Z12; only `state` is used here). */
    zotero: zoteroSyncApi(client),
    citations: {
      styles: async (q?: string, opts: { signal?: AbortSignal } = {}) =>
        (await r<{ styles: StyleEntry[] }>("GET", "/styles", { query: { q: q || undefined }, ...(opts.signal ? { signal: opts.signal } : {}) })).styles,
      cite: async (o: { projectId: string; sourceIds: string[]; style: string; format: CitationFormat; lang?: string }) =>
        (
          await r<{ text: string }>("POST", "/cite", {
            body: { projectId: o.projectId, refs: o.sourceIds.map((sourceId) => ({ sourceId })), style: o.style, format: o.format, ...(o.lang ? { lang: o.lang } : {}) },
          })
        ).text,
    },
  };
}

export type LibraryApi = ReturnType<typeof libraryApi>;

// ---------------------------------------------------------------------------------------------
// Errors in plain language (R114 I4)

const CODE_LEAD: Partial<Record<string, string>> = {
  POLICY_DENIED: "The project's rules don't allow this.",
  READ_ONLY: "This library is read-only, so nothing was changed.",
  LIBRARY_OFFLINE: "The library is offline, so nothing was changed. It reconnects when its drive returns.",
  // R551 M5: a change that reached a library after it was closed (not the offline case: no drive is coming back).
  LIBRARY_CLOSED: LIBRARY_CLOSED_TEXT,
  PROJECT_LOCKED: "This project is locked. Unlock it to continue.",
  UNAVAILABLE: "The library service could not be reached.",
  RATE_LIMITED: "Too many attempts. Wait a moment, then try again.",
  CONFLICT: "Something changed in the meantime.",
  WORKER_UNAVAILABLE: "The media helper is not running yet.",
};

/** R718: the service's message, a blank one counting as none. */
export const messageOf = (err: ApiClientError): string => (err.message.trim() ? err.message : "");

/**
 * FR-779: an UNAVAILABLE said in its own sentence alone, never led by "could not be reached": one the service answered
 * with a sentence of its own (an unreadable settings file, a missing resource: it WAS reached), and one given up at the
 * client's own time limit (R716: "did not answer in time" is all that is known). The lead stays for a failed
 * connection (status 0, `unreachable`) and for an answer with no message.
 */
export const unavailableInOwnWords = (err: ApiClientError): boolean =>
  err.code === "UNAVAILABLE" && !!messageOf(err) && (err.status !== 0 || isNoAnswerInTime(err));

/**
 * R718: the codes whose every reason is a sentence written for a researcher, so it is shown after the message: only a
 * project's rules — the policy engine's refusals (`packages/core/src/governance/engine.ts` deny(...),
 * `packages/library/src/repo/restore.ts`, `export/backup.ts`, `repo/repo.ts`, an import's `REASONS.linkEncrypted`) and a
 * library move's refusal (`packages/library/src/move.ts`, sent by `apps/library-service/src/errors.ts`). Every other
 * code's reason is a code word or an internal note and is never shown.
 */
export const REASON_SHOWN_FOR: readonly string[] = ["POLICY_DENIED"];

/** FR-779, R718: the error's reason when its code is on `REASON_SHOWN_FOR`; otherwise nothing. */
export const reasonForPeople = (err: ApiClientError): string | undefined =>
  err.reason?.trim() && REASON_SHOWN_FOR.includes(err.code) ? err.reason : undefined;

/** What to show for a failed call: plain words for the code, then the service's message and a reason meant for people. */
export function errorText(err: unknown, fallback: string): string {
  if (!(err instanceof ApiClientError)) return fallback;
  const parts: string[] = [];
  // A rate limit the service explains itself is said once, in its words.
  // So is a closed library's refusal: its own sentence (a cancelled backup's names the project), else the lead (R551 M5).
  // So is an unavailable service that answered in its own words, or did not answer in time (FR-779, R716).
  // So is a LIBRARY_OFFLINE with a message (FR-795, R759 ruling 6): the library's folder gone (S6), or "No library is
  // open.", neither of which the lead's "reconnects when its drive returns" fits.
  const message = messageOf(err);
  const lead =
    ((err.code === "RATE_LIMITED" || err.code === "LIBRARY_CLOSED" || err.code === "LIBRARY_OFFLINE") && message) || unavailableInOwnWords(err) ? undefined : CODE_LEAD[err.code];
  if (lead) parts.push(lead);
  if (message && !parts.includes(message) && !(err.code === "PROJECT_LOCKED" || err.code === "READ_ONLY")) parts.push(message);
  const reason = reasonForPeople(err);
  if (reason && !parts.some((p) => p.includes(reason))) parts.push(reason);
  return parts.join(" ") || fallback;
}

export const isProjectLocked = (err: unknown): boolean => err instanceof ApiClientError && err.code === "PROJECT_LOCKED";
