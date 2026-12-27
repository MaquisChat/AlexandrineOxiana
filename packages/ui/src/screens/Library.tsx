/**
 * The library (mockup screens 1 and 5): projects with their profile badges on the side, then the
 * selected project's collections and tags; the main pane has search, the drop zone, the sources and
 * the open source's details. The service's `library.state` and `job.progress` events drive the
 * status banners (read-only, offline, index rebuilding, integrity and project warnings) and the
 * jobs indicator. While the library is read-only the drop zone and every edit button are off. A
 * locked encrypted project shows UnlockProject in place of its sources. "New project" opens the
 * new-project dialog (Task 60); the project it creates is selected through the address, like any
 * other selection. "New recovery code…" (an unlocked encrypted project) opens the new-recovery-code
 * dialog (Task 61).
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import type { AttachOutcome, Collection, CurrentLibrary, LibraryApi, LibraryState, ProfileId, IndexStatus, ProjectSummary, SourcePage, Tag } from "../api/library";
import { errorText, isProjectLocked, knownProfiles } from "../api/library";
import { ApiClientError, SERVICE_NO_ANSWER, STREAM_LISTEN_AGAIN_MS, STREAM_OPEN_TIMEOUT_MS, STREAM_QUIET_TIMEOUT_MS } from "../api/client";
import { FIRST_READ_TIMEOUT_MS, isUnreachable, readWithin } from "../api/firstRead";
import { CollectionTree } from "../components/CollectionTree";
import { DropZone } from "../components/DropZone";
import { JobsIndicator, type Job } from "../components/JobsIndicator";
import { PageReads, usePageHost } from "../components/PageReads";
import { ProjectNav } from "../components/ProjectNav";
import { RecheckProjectButton, useProjectRecheck } from "../components/RecheckProject";
import { SavedPagesButton } from "../components/SavedPagesButton";
import { TranscribeAll } from "../components/TranscribeAll";
import { useEventFeed, WorkLines } from "../components/WorkLines";
import { SearchBox } from "../components/SearchBox";
import { SourceTable } from "../components/SourceTable";
import { PendingWritesDialog } from "../components/PendingWritesDialog";
import { StatusBanner, bannersFor, useNoticeDismiss } from "../components/StatusBanner";
import { TagList } from "../components/TagList";
import { UserText } from "../components/UserText";
import { WorkingCopyNotice } from "../components/WorkingCopyNotice";
import { ATTACH_CLOSED_TEXT, WEB_PAGE_BASIS_BORROWED_WARNING } from "@ao/shared";
import { findHref } from "../api/find";
import { libraryFolderOf } from "../api/sourceWait";
import { zoteroSyncEventOf } from "../api/zoteroSync";
import { watchedFoldersHref } from "../api/watchedFolders";
import "../components/library.css";
import { navigate as goTo, PATHS } from "../navigation";
import { clearPendingFind, guardPendingFind, setPendingFind } from "../reader/readerHandoff";
import { readerHref } from "../routes/reader";
import { listInWords, madeSince, NewProject, SameNamedProjects, stillToFillIn, type UnresolvedCreate } from "./NewProject";
import { NewRecoveryCode } from "./NewRecoveryCode";
import { useCommentAccess } from "../components/SavedComments";
import { SourceDetail } from "./SourceDetail";
import { UnlockProject } from "./UnlockProject";
import { LibraryZotero, type ZoteroEvents } from "./LibraryZotero";
import { noteLostCreate } from "./lostCreates";

/** Where "needs review" outcomes send the researcher (the import review queue, Task 35). */
export const REVIEW_QUEUE_PATH = PATHS.reviewQueue;
const governanceHref = (projectId: string) => `${PATHS.governance}?project=${encodeURIComponent(projectId)}`;
const importHref = (projectId: string) => `${PATHS.importWizard}?project=${encodeURIComponent(projectId)}`;
const captureHref = (projectId: string) => `${PATHS.capture}?project=${encodeURIComponent(projectId)}`;
/** The project's whole review queue (Task 67), or that source's entries in it. */
export const reviewQueueHref = (projectId: string, sourceId?: string) =>
  `${REVIEW_QUEUE_PATH}?project=${encodeURIComponent(projectId)}${sourceId ? `&source=${encodeURIComponent(sourceId)}` : ""}`;

const reviewQueueLabel = (total: number) =>
  total > 0 ? <>Review queue <span>({total} waiting)</span></> : "Review queue";

export interface LibraryProps {
  api: LibraryApi;
  current: CurrentLibrary;
  onSwitchLibrary?: () => void;
  /** In-app navigation for links (falls back to ordinary links). */
  navigate?: (path: string) => void;
  /**
   * The service reports no library open any more (library.state open:false), or that another library than `current` is
   * open (FR-1198: a state that names another library, or a request of this page refused as another library's).
   */
  onClosed?: () => void;
  /**
   * FR-1198: filled in by this page while it is shown, emptied when it goes. Whoever made `api` calls it when the
   * service refused a request of this page because another library is open: the page then leaves as at a close.
   */
  leave?: { current: (() => void) | null };
  /**
   * The project named in the address (`?project=<id>`). It is selected whenever it changes; an id
   * that is not one of the library's selects nothing and says so. Without one, the first project.
   */
  projectFromAddress?: string | undefined;
  /** A saved page to show once, only in the project named alongside it. */
  sourceFromAddress?: string | undefined;
  /** The selected project changed (the route keeps it in the address). */
  onProjectSelected?: (id: string) => void;
  /**
   * The first-use tools question's banner (Task 48c, R164), shown under the status banners; `hidden`
   * while a locked project's unlock screen is shown (it stays mounted, so it is not asked anew).
   */
  firstUse?: (hidden: boolean) => ReactNode;
  /**
   * FR-756 B: how long each of the screen's reads of what it shows (the projects, the collections and tags, the sources)
   * is waited for before it is given up as a read that got no answer (FIRST_READ_TIMEOUT_MS; smaller in tests).
   */
  firstReadMs?: number;
  /**
   * FR-756 C (R586 M2): how long the event stream is waited for to open before it is closed and tried afresh, after the
   * screen's usual pause (STREAM_OPEN_TIMEOUT_MS; smaller in tests). A stream that has opened is never ended by it.
   */
  streamOpenMs?: number;
  /**
   * R641 D2: how long an open event stream may deliver nothing (not even the service's keep-alive) before it is taken
   * as lost, closed and, after the same pause, opened afresh (STREAM_QUIET_TIMEOUT_MS; smaller in tests).
   */
  streamQuietMs?: number;
}

const message = (err: unknown, fallback: string) => errorText(err, fallback);
/**
 * FR-756 B (R586 M5): a read that got no answer says its own sentence — "did not answer in time" where the limit ended
 * it, "could not be reached" where it failed — never both run together.
 */
const noAnswerText = (err: unknown) => (err as ApiClientError).message;

/** FR-756 B: the screen's reads that "Try again" (and a new opening of the event stream) can make again. */
type FirstRead = "projects" | "collections" | "sources";

/** Something the screen learned of the projects' locks: of one project, or (no id) that every encrypted one was locked. */
type LockLearned = { id: string; unlocked: boolean } | { id?: undefined; unlocked: false };
/**
 * FR-1149: applies one such thing to a project of a list asked for before it was learned. `held`: the project as the
 * screen holds it (a project once found locked is an encrypted one, whatever the list says).
 */
const applyLearned = (held: ProjectSummary | undefined) => (p: ProjectSummary, l: LockLearned): ProjectSummary => {
  if (l.id === undefined) return p.encrypted || held?.encrypted ? { ...p, encrypted: true, unlocked: false } : p;
  if (l.id !== p.id) return p;
  return l.unlocked ? { ...p, unlocked: true } : { ...p, encrypted: true, unlocked: false };
};

/** Sources asked for per page; "Load more" asks for the next page by offset. */
export const SOURCE_PAGE_SIZE = 100;
/** The most sources the service gives in one answer (its `limit` is 1 to 500): a reload of more rows asks in parts. */
const SOURCE_READ_MOST = 500;
const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).at(-1) ?? p;

/** FR-783 (R735 ruling 7, word for word): a file let go by "Stop attaching" (outcome `cancelled` with no reason). */
export const ATTACH_STOPPED_TEXT = "Attaching was stopped before this file was added.";

/** The attach in hand: its project, the page's id for it (FR-783), and whether its stop was asked. */
interface AttachRun {
  projectId: string;
  attachId: string;
  stopAsked: boolean;
}

/**
 * The page's id for one attach (R735 ruling 5): 16 random bytes as hex, from `crypto.getRandomValues` (not
 * `crypto.randomUUID`, which needs a secure context the shell's address may not be). Fits the route's /^[A-Za-z0-9-]{8,64}$/.
 */
const newAttachId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");

const OUTCOME_TEXT: Record<AttachOutcome["outcome"], string> = {
  created: "Added as a new source",
  attached: "Added to an existing source",
  duplicate: "Already in the library",
  "needs-review": "Stored; it",
  failed: "Not added",
  // With a reason (the library's closing): said in its own sentence (ATTACH_CLOSED_TEXT, below). With none (FR-783, the
  // person's "Stop attaching"): "Not added: " and ATTACH_STOPPED_TEXT.
  cancelled: "Not added",
};

const JOB_LABELS: Record<string, string> = { recheck: "Rechecking sources", ocr: "Recognising text", proxy: "Making viewing copies", import: "Importing", transcription: "Transcribing recordings" };

export function Library({ api, current, onSwitchLibrary, navigate, onClosed, leave, projectFromAddress, sourceFromAddress, onProjectSelected, firstUse, firstReadMs = FIRST_READ_TIMEOUT_MS, streamOpenMs = STREAM_OPEN_TIMEOUT_MS, streamQuietMs = STREAM_QUIET_TIMEOUT_MS }: LibraryProps) {
  const [state, setState] = useState<LibraryState>({
    mode: current.mode,
    ...(current.readOnlyReason ? { readOnlyReason: current.readOnlyReason } : {}),
    ...(current.lockedBy ? { lockedBy: current.lockedBy } : {}),
    ...(current.index ? { index: current.index } : {}),
  });
  const [index, setIndex] = useState<{ done: number; total: number } | undefined>();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [projects, setProjects] = useState<ProjectSummary[] | undefined>();
  // A different window may have unlocked or created a project since navigation loaded. Resolve the
  // names for this live set of page notices without changing the selection or loading project data.
  const [pageNotices, setPageNotices] = useState<{
    api: LibraryApi; libraryId: string; ids: string[]; projects?: ProjectSummary[];
  }>();
  useEffect(() => {
    if (!pageNotices || pageNotices.projects || pageNotices.api !== api || pageNotices.libraryId !== current.libraryId) return;
    const ac = new AbortController();
    const resolve = (list: ProjectSummary[]) => {
      if (ac.signal.aborted) return;
      const projects = list.filter(p => pageNotices.ids.includes(p.id) && p.unlocked === true);
      setPageNotices(before => before === pageNotices ? { ...before, projects } : before);
    };
    void readWithin(signal => api.projects.list({ signal }), firstReadMs, ac.signal)
      .then(({ projects }) => resolve(projects), () => resolve([]));
    return () => ac.abort();
  }, [api, current.libraryId, firstReadMs, pageNotices]);
  const [profiles, setProfiles] = useState<Record<string, ProfileId[]>>({});
  const [projectId, setProjectId] = useState<string | undefined>();
  const [collections, setCollections] = useState<Collection[]>([]);
  const [tags, setTags] = useState<{ tags: Tag[]; workspaceTags: Tag[] }>({ tags: [], workspaceTags: [] });
  const [filter, setFilter] = useState<{ text: string; collection?: string | undefined; tag?: string | undefined }>({ text: "" });
  const [sources, setSources] = useState<SourcePage | undefined>();
  // Keep the reason for opening with that selection. A later search cannot open the thread.
  const [selection, setSelection] = useState<{ id: string; openComments: boolean; titleClicks: number; addressOpens?: number }>();
  const openSource = selection?.id;
  const [outcomes, setOutcomes] = useState<AttachOutcome[] | undefined>();
  /** "Resolve…" (R27) is open; focus goes back to the button that opened it. */
  const [resolving, setResolving] = useState<{ from: HTMLElement | null } | null>(null);
  const [attaching, setAttaching] = useState(false);
  /** FR-783: "Stop attaching" was pressed for the attach in hand (it reads "Stopping…"). */
  const [stopping, setStopping] = useState(false);
  /**
   * R738 M3: a failed stop's sentence, kept apart from the screen's `error` and shown only while that attach is in hand, so
   * that it goes with its attach and can never clear a sentence that came from anything else.
   */
  const [stopError, setStopError] = useState<string | undefined>();
  /** R738 M4: focus was on a control of the drop zone (which the attach disables or removes) when the attach began. */
  const focusToStop = useRef(false);
  const attachRun = useRef<AttachRun | undefined>(undefined);
  const stopAttachButton = useRef<HTMLButtonElement>(null);
  const attachedList = useRef<HTMLUListElement>(null);
  /** Where focus goes when the attach ends, if it was on "Stop attaching": its outcomes, or (after a failure) the drop zone. */
  const focusAfterAttach = useRef<"outcomes" | "drop" | undefined>(undefined);
  const [error, setError] = useState<string | undefined>();
  const [sourcesError, setSourcesError] = useState<string | undefined>();
  const [loadingMore, setLoadingMore] = useState(false);
  /**
   * The list on screen answers the current search: false from a new search (or reload) until its
   * first page arrives, so "Load more" never asks at the old list's offset (FR-152).
   */
  const [listCurrent, setListCurrent] = useState(false);
  const [reload, setReload] = useState(0);
  /** The address named a project this library does not have (41b2 I1). */
  const [unknownProject, setUnknownProject] = useState(false);
  /** The new-project dialog is open. */
  const [creating, setCreating] = useState(false);
  const newProjectButton = useRef<HTMLButtonElement>(null);
  /** The new-recovery-code dialog is open, for this project. */
  const [recovering, setRecovering] = useState<ProjectSummary | null>(null);
  const recoveryButton = useRef<HTMLButtonElement>(null);
  // This computer's notices (Task 68): "Got it" asks once per notice; focus stays in the library.
  const bannersRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const [noticeGone, setNoticeGone] = useState(0);
  useEffect(() => {
    if (noticeGone > 0) (bannersRef.current ?? mainRef.current)?.focus();
  }, [noticeGone]);
  const { onDismiss: dismissNotice, error: noticeError } = useNoticeDismiss(
    (kind) => api.libraries.dismissNotice(kind),
    (kind) => {
      setState((s) => ({ ...s, notices: (s.notices ?? []).filter((n) => n.kind !== kind) }));
      setNoticeGone((n) => n + 1);
    },
  );
  // FR-729: a warning kept with the library, dismissed for good: one request each; the banner goes, focus stays in the banners.
  const dismissing = useRef(new Set<string>());
  const [warningError, setWarningError] = useState<string | null>(null);
  const dismissWarning = (id: string) => {
    if (dismissing.current.has(id)) return;
    dismissing.current.add(id);
    setWarningError(null);
    api.libraries.dismissWarning(id).then(
      () => {
        dismissing.current.delete(id);
        setState((s) => ({ ...s, integrityWarnings: (s.integrityWarnings ?? []).filter((w) => w.keptId !== id) }));
        setNoticeGone((n) => n + 1);
      },
      (err: unknown) => {
        dismissing.current.delete(id);
        setWarningError(errorText(err, "The warning could not be dismissed."));
      },
    );
  };
  /** A dialog shows a recovery code not yet confirmed: a library close waits for it. */
  const holdClose = useRef(false);
  /** The library closed while that code was on screen. */
  const [closedUnder, setClosedUnder] = useState(false);
  /** A create whose answer was lost and could not be checked when the dialog closed (fix round 2). */
  const [unresolved, setUnresolved] = useState<{ create: UnresolvedCreate; state: "unknown" | "still-unknown" | "checking" | "not-created" | { found: ProjectSummary } | { many: ProjectSummary[] } } | null>(null);
  /** FR-187, FR-188: a project just made whose rules ask for what only the researcher can give: a hint, until dismissed. */
  const [toFillIn, setToFillIn] = useState<{ project: ProjectSummary; words: string[] } | null>(null);
  /** Counts library.state events: an open "Resolve…" dialog reads its list again on each. */
  const [stateSeq, setStateSeq] = useState(0);
  /** What the Zotero sync's events said (Task Z12: the lines under the header read again after a finished one), and whether the library is still open. */
  const [zoteroEvents, setZoteroEvents] = useState<ZoteroEvents>({ n: 0, finished: 0 });
  const comments = useCommentAccess();
  const [libraryOpen, setLibraryOpen] = useState(true);
  const [folderGone, setFolderGone] = useState(false);
  /**
   * FR-756 B: the reads that got no answer (none at all, or none in time), with what is said for each; "Try again" is
   * offered while there is one. `tries` moves each read on: a press, or a new opening of the event stream.
   */
  const [unanswered, setUnanswered] = useState<Partial<Record<FirstRead, string>>>({});
  const [tries, setTries] = useState<Record<FirstRead, number>>({ projects: 0, collections: 0, sources: 0 });
  /** The reads out now (begun and not settled): a new opening of the stream makes them again, as they may never settle. */
  const out = useRef(new Set<FirstRead>());
  const answered = useCallback((r: FirstRead) => {
    out.current.delete(r);
    setUnanswered((u) => {
      if (!(r in u)) return u;
      const { [r]: _gone, ...rest } = u;
      return rest;
    });
  }, []);
  const noAnswer = useCallback((r: FirstRead, err: unknown) => {
    out.current.delete(r);
    setUnanswered((u) => ({ ...u, [r]: noAnswerText(err) }));
  }, []);
  const unansweredRef = useRef(unanswered);
  unansweredRef.current = unanswered;
  const projectsRef = useRef(projects);
  projectsRef.current = projects;
  /**
   * FR-756 B: what has not been read is read again — a read that got no answer, one still out (it may never settle),
   * and the projects whenever they have not been read. Once per press, once per new opening of the event stream.
   */
  const readAgain = useCallback(() => {
    const again = (r: FirstRead) => r in unansweredRef.current || out.current.has(r) || (r === "projects" && !projectsRef.current);
    const which = (["projects", "collections", "sources"] as const).filter(again);
    if (which.length) setTries((t) => ({ ...t, ...Object.fromEntries(which.map((r) => [r, t[r] + 1])) }));
  }, []);
  const readAgainRef = useRef(readAgain);
  readAgainRef.current = readAgain;
  /** "Try again" was pressed: once nothing is left unanswered, focus goes to the main pane if it was lost. */
  const triedAgain = useRef(false);
  const showTryAgain = Object.keys(unanswered).length > 0;
  /**
   * R602 M1: one sentence at a time. A read that could not be made at all explains one that got no answer in time, so
   * "could not be reached" is said alone where any read failed so; "did not answer in time" where every one was given up.
   */
  const unansweredText = showTryAgain ? (Object.values(unanswered).find((t) => t !== SERVICE_NO_ANSWER) ?? SERVICE_NO_ANSWER) : undefined;
  /**
   * FR-756's remainder: the source's detail, opened beside the list, is part of this page. While the screen says its
   * one sentence, the panel says none of its own, the sentence covers the panel's read too (R602 M1), and the one
   * "Try again" reads it again as well (R605 I2). The panel is a side panel: once the screen's own read is unanswered the
   * screen says the page's sentence in its own place, even where the panel said it first (R641 C2 i).
   */
  const { page, sentence: pageSentence, retryAll, tryAgainRef } = usePageHost({
    sentence: unansweredText,
    out: () => out.current.size > 0 || !projectsRef.current,
    retry: () => {
      triedAgain.current = true;
      readAgain();
    },
  }, { panelsOnly: true });
  useEffect(() => {
    if (showTryAgain || !triedAgain.current) return;
    triedAgain.current = false;
    const now = document.activeElement;
    if (!now || now === document.body || !now.isConnected) mainRef.current?.focus();
  }, [showTryAgain]);

  const readOnly = state.mode !== "read-write";
  const project = projects?.find((p) => p.id === projectId);
  const locked = !!project && project.encrypted && !project.unlocked;
  const refresh = useCallback(() => setReload((n) => n + 1), []);

  /**
   * The current list of sources' generation: a new search, a reload, another project, a lock or
   * unmounting moves it on, and a "Load more" answer for an older generation is dropped (41b1 I1).
   */
  const pageGen = useRef(0);
  /**
   * FR-1202: how many rows are wanted for the search on screen: one page, and one more from each press on "Load more
   * sources". A reload of the same search (`searchRead`: its project and filter) asks for as many, so the list does not
   * fall back to its first page; another search or project, and a lock, begin at one page again.
   */
  const rowsWanted = useRef(SOURCE_PAGE_SIZE);
  const searchRead = useRef<{ projectId: string; filter: object } | undefined>(undefined);
  const morePage = useRef<AbortController | undefined>(undefined);
  const staleMore = useCallback(() => {
    pageGen.current++;
    morePage.current?.abort();
    morePage.current = undefined;
    setLoadingMore(false);
  }, []);
  useEffect(() => staleMore, [staleMore]);

  const closedRef = useRef(onClosed);
  closedRef.current = onClosed;
  /** The new-project dialog's create whose outcome is being checked or cannot be told (FR-194). */
  const dialogUncertain = useRef<UnresolvedCreate | null>(null);
  const libraryNameRef = useRef(current.name);
  /**
   * FR-194 (R461 b): as the library closes, each create whose outcome is not known (in the dialog, or this screen's
   * notice) is left for the chooser, which asks the researcher to look for it when the library is open again.
   */
  const noteUnknownCreates = useCallback(() => {
    const u = unresolvedRef.current;
    const creates = [u && (u.state === "unknown" || u.state === "still-unknown" || u.state === "checking") ? u.create : null, dialogUncertain.current];
    for (const c of creates) if (c) noteLostCreate(current.libraryId, libraryNameRef.current, c.name);
  }, [current.libraryId]);

  /** FR-1198: the leaving below was asked and no state of this page's own library was seen since. */
  const leftAsked = useRef(false);
  /**
   * This page's library is not the open one any more: the service says none is open, or (FR-1198) that another is. The
   * library is marked not open and what waited on it is noted or dropped, each time. The leaving itself is asked once,
   * until a state of this library is seen again: `onClosed`, or, while a recovery code not yet confirmed is on screen
   * (never taken away, R134 I2), the dialog is told and the page is left once the code is confirmed.
   */
  const leaveLibrary = useCallback(() => {
    setLibraryOpen(false);
    noteUnknownCreates();
    clearPendingFind();
    if (leftAsked.current) return;
    leftAsked.current = true;
    if (holdClose.current) setClosedUnder(true);
    else closedRef.current?.();
  }, [noteUnknownCreates]);
  // A layout effect: set before any request of this page can be answered, and gone with the page.
  useLayoutEffect(() => {
    if (!leave) return;
    leave.current = leaveLibrary;
    return () => {
      leave.current = null;
    };
  }, [leave, leaveLibrary]);

  /**
   * Forgets everything read from a project that is now locked (R114): its collections, tags,
   * sources, open source and attach outcomes; UnlockProject shows in their place.
   */
  const forgetDecrypted = useCallback(() => {
    // A search's words waiting for the reader are not kept past a lock (Task R12).
    clearPendingFind();
    staleMore();
    setCollections([]);
    setTags({ tags: [], workspaceTags: [] });
    setSources(undefined);
    setSelection(undefined);
    setOutcomes(undefined);
  }, [staleMore]);
  // FR-1204 (R114): however the selected project came to be shown locked (a list of projects says so: it was locked in
  // another window), what was read from it is forgotten, so that none of it is shown again after the next unlock.
  useEffect(() => {
    if (locked) forgetDecrypted();
  }, [locked, projectId, forgetDecrypted]);
  /**
   * FR-884, FR-1149: what this screen learned of the projects' locks, in order (no id: every encrypted project was locked
   * at once). A list of projects asked for before something was learned may still say otherwise: `showProjects`.
   */
  const locksLearned = useRef<LockLearned[]>([]);
  /** FR-1149: the number of the last project list asked for, and of the newest one shown. */
  const listsAsked = useRef(0);
  const listShown = useRef(0);
  const markLocked = useCallback(
    (id: string) => {
      locksLearned.current.push({ id, unlocked: false });
      setPageNotices(before => {
        if (!before?.ids.includes(id)) return before;
        const ids = before.ids.filter(pid => pid !== id);
        return ids.length ? { ...before, ids, ...(before.projects && { projects: before.projects.filter(p => p.id !== id) }) } : undefined;
      });
      // The service says it is locked, so it is an encrypted project, whatever the list said.
      setProjects((list) => list?.map((p) => (p.id === id ? { ...p, encrypted: true, unlocked: false } : p)));
      forgetDecrypted();
    },
    [forgetDecrypted],
  );
  /**
   * FR-795 (fix round): a frame says the projects kept unlocked while the library's folder was gone are now locked
   * (`projectsLocked`): every encrypted project is marked locked, so "Lock project" is no longer offered for one, and what
   * was read from the one selected is forgotten (R114).
   */
  const markGoneLocked = useCallback(() => {
    const selected = projectsRef.current?.find((p) => p.id === projectIdRef.current);
    locksLearned.current.push({ unlocked: false });
    setProjects((list) => list?.map((p) => (p.encrypted && p.unlocked ? { ...p, unlocked: false } : p)));
    if (selected?.encrypted) forgetDecrypted();
  }, [forgetDecrypted]);
  const markGoneLockedRef = useRef(markGoneLocked);
  markGoneLockedRef.current = markGoneLocked;
  /** A failure: PROJECT_LOCKED returns to UnlockProject; anything else is shown in plain words. */
  const fail = useCallback(
    (err: unknown, fallback: string, show: (m: string) => void = setError) => {
      if (isProjectLocked(err) && projectIdRef.current) {
        markLocked(projectIdRef.current);
        setError(undefined);
        return;
      }
      show(message(err, fallback));
    },
    [markLocked],
  );
  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;

  /** "Recheck project" (Task 34d, R99): its job's events come from the stream below; when it finishes, the open source's badges are read again. */
  const [badgesVersion, setBadgesVersion] = useState(0);
  const recheck = useProjectRecheck(api, {
    onFinished: () => {
      setBadgesVersion((n) => n + 1);
      refresh();
    },
    onLocked: markLocked,
    firstReadMs,
  });
  const recheckEvent = useRef(recheck.onEvent);
  recheckEvent.current = recheck.onEvent;
  /** How many times the event stream below has connected again after dropping (R515 N2: the recheck asks again). */
  const [reconnects, setReconnects] = useState(0);

  /** The work lines follow this screen's own event stream (R679 A2). */
  const feed = useEventFeed();

  /** FR-852 (5): per transcription line, the number of the last event about it; and how many such events have come. */
  const jobEvents = useRef(new Map<string, number>());
  const jobEventCount = useRef(0);
  /**
   * R28 (finding 2, second rulings): each read of the running transcriptions takes a number; `applied` is the number of
   * the newest read whose answer was used, and an answer of a lower number is dropped. `lockEpoch` goes up each time
   * "Lock project" is pressed (FR-828 point 4: at the press, before the answer); an answer to a read sent before that is
   * dropped too.
   */
  const readSeq = useRef(0);
  const applied = useRef(0);
  const lockEpoch = useRef(0);
  /**
   * FR-852 (5), FR-847 (4): the transcriptions the service holds as running or waiting seed the line (with the progress
   * the service knows) and prune it (a transcription it no longer lists); a line an event spoke of meanwhile is left to
   * the events. Read when the screen opens, right after a lock succeeds and when the event stream opens again; only
   * transcriptions, never another kind of job.
   */
  const readTranscriptions = useCallback(() => {
    const from = jobEventCount.current;
    const touched = (key: string) => (jobEvents.current.get(key) ?? 0) > from;
    const n = ++readSeq.current;
    const epoch = lockEpoch.current;
    api.runningTranscriptions().then(
      (list) => {
        // a newer read's answer was used, or a lock was pressed since this read was sent: it neither seeds nor prunes
        if (n < applied.current || epoch !== lockEpoch.current) return;
        applied.current = n;
        const listed = new Map(list.map((t) => [`transcription:${t.jobId}`, t]));
        setJobs((jobs) => {
          const kept = jobs.filter((j) => !j.key.startsWith("transcription:") || listed.has(j.key) || touched(j.key));
          const added = [...listed]
            .filter(([key]) => !touched(key) && !kept.some((j) => j.key === key))
            .map(([key, t]): Job => ({ key, label: JOB_LABELS.transcription!, done: Math.round(Math.min(1, Math.max(0, t.progress ?? 0)) * 100), total: 100, privateCopy: t.privateCopy === true }));
          return added.length || kept.length !== jobs.length ? [...kept, ...added] : jobs;
        });
      },
      () => {
        // no answer: the line goes on following the events
      },
    );
  }, [api]);
  const readTranscriptionsRef = useRef(readTranscriptions);
  readTranscriptionsRef.current = readTranscriptions;
  useEffect(() => readTranscriptions(), [readTranscriptions]);

  // ---- service events: library state, index progress, background jobs ----
  useEffect(() => {
    const ac = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    let streams = 0;
    const listen = async () => {
      const again = streams++ > 0;
      let first = true;
      /** FR-1198: the last state on this stream named another library than this page's. */
      let other = false;
      // FR-756 B: at an opening after the stream was lost, without waiting for an event on it, what has not been read is
      // read again (as FR-750's screens do). The first opening, with the first reads still out, reads nothing more.
      const onOpen = () => {
        feed.opened();
        if (again) {
          readAgainRef.current();
          readTranscriptionsRef.current();
        }
      };
      try {
        for await (const e of api.events({ signal: ac.signal, onOpen, openWithinMs: streamOpenMs, quietWithinMs: streamQuietMs })) {
          if (ac.signal.aborted) return;
          // FR-1198: a state that names another library. Nothing of it is taken over (this page's lists are of its own
          // library); the page leaves as at a close. Until this library is stated again, nothing the stream says is
          // about it, so nothing more is taken from the stream. A state that names no library is used as before.
          if (e.type === "library.state" && e.data && typeof e.data === "object") {
            const said = e.data as LibraryState;
            other = said.open === true && typeof said.libraryId === "string" && said.libraryId !== current.libraryId;
            if (other) {
              leaveLibrary();
              // A notice that names this library's projects is not kept under another library's state (as before FR-1198).
              setPageNotices(undefined);
            }
          }
          if (other) continue;
          comments.frame(e);
          feed.event(e);
          const folder = libraryFolderOf((e.data as { libraryFolder?: unknown } | null)?.libraryFolder);
          if (e.type === "library.state" || e.type === "source.wait") {
            if (folder?.projectsLocked) markGoneLockedRef.current();
            if (folder || e.type === "library.state") setFolderGone(!!folder?.gone || !!folder?.otherLibrary);
            if (folder?.gone || folder?.projectsLocked) setPageNotices(undefined);
          }
          // A stream after a drop is open once its first event (the fresh state) arrives: what was missed is asked for.
          if (first) {
            first = false;
            if (again) setReconnects((n) => n + 1);
          }
          if (e.type === "library.state" && e.data && typeof e.data === "object") {
            const d = e.data as LibraryState;
            const ids = d.open && d.libraryId === current.libraryId && !folder?.gone && !folder?.projectsLocked
              ? Object.keys(d.projectWarnings ?? {}).filter(id => d.projectWarnings?.[id]?.includes(WEB_PAGE_BASIS_BORROWED_WARNING)).sort()
              : [];
            setPageNotices(before => {
              if (!ids.length) return undefined;
              // Keep a pending or complete answer. Only a new frame retries missing or inaccessible names.
              if (before?.api === api && before.libraryId === current.libraryId && before.ids.length === ids.length
                && ids.every((id, i) => before.ids[i] === id) && (!before.projects || before.projects.length === ids.length)) return before;
              return { api, libraryId: current.libraryId, ids };
            });
            if (d.open === false) {
              leaveLibrary();
              continue;
            }
            // The page has stayed (nothing took it away): a later close leaves again.
            leftAsked.current = false;
            setLibraryOpen(true);
            // Each event is the whole state: a reason, lock holder or index state it no longer names is gone.
            setState(({ readOnlyReason: _r, lockedBy: _l, index: _i, projectWarnings: _w, ...s }) => ({ ...s, ...d }));
            setStateSeq((n) => n + 1);
          }
          const zotero = zoteroSyncEventOf(e);
          if (zotero) {
            const done = zotero.state === "finished";
            setZoteroEvents((z) => ({ n: z.n + 1, finished: z.finished + (done ? 1 : 0), ...(done ? {} : { run: { ref: zotero.ref, done: zotero.done ?? 0, total: zotero.total ?? 0 } }) }));
          }
          if (e.type === "job.progress" && e.data && typeof e.data === "object") {
            const d = e.data as { kind?: string; jobId?: string; done?: number; total?: number; finished?: boolean; job?: { privateCopy?: unknown } };
            if (typeof d.done !== "number" || typeof d.total !== "number") continue;
            // Only the selected project follows a saved-pages job, through the feed. Earlier comments have no line either.
            if (d.kind === "page-text" || d.kind === "comment-text") continue;
            // A project recheck shows its own progress by its button (announced at start and end only, R113).
            if (d.kind === "recheck") recheckEvent.current(e.data);
            else if (d.kind === "index") {
              setIndex({ done: d.done, total: d.total });
              // A finished rebuild: read the sources again, so a "needs rebuilding" note goes at once (N3).
              if (d.done >= d.total) refresh();
            }
            else {
              const key = `${d.kind ?? "job"}:${d.jobId ?? ""}`;
              if (d.kind === "transcription") jobEvents.current.set(key, ++jobEventCount.current);
              const finished = d.finished === true || d.done >= d.total;
              const job: Job = { key, label: JOB_LABELS[d.kind ?? ""] ?? "Working", done: d.done, total: d.total, privateCopy: d.job?.privateCopy === true };
              setJobs((list) => (finished ? list.filter((j) => j.key !== key) : [...list.filter((j) => j.key !== key), job]));
            }
          }
        }
      } catch {
        // the stream dropped, did not open in time (FR-756 C) or fell silent (R641 D2): listen again shortly (a fresh state arrives first)
      }
      if (!ac.signal.aborted) {
        comments.frame();
        setPageNotices(undefined);
        retry = setTimeout(() => void listen(), STREAM_LISTEN_AGAIN_MS);
      }
    };
    void listen();
    return () => {
      ac.abort();
      clearTimeout(retry);
      setPageNotices(undefined);
    };
  }, [api, current.libraryId, leaveLibrary, streamOpenMs, streamQuietMs, feed]);

  // ---- projects and their profile badges ----
  /** Called as a project list is asked for: its number, and how much of `locksLearned` is known by then. */
  const askingList = useCallback(() => ({ n: ++listsAsked.current, learned: locksLearned.current.length }), []);
  /**
   * `asked` (FR-884, FR-1149): what `askingList` gave for this list. What was learned of the locks since is applied to the
   * list in its order, also to a project that only this list names. A list asked for before the one last shown changes no
   * lock of a project the screen holds: the newer list told of it. All else is as the list says.
   */
  const showProjects = useCallback((list: ProjectSummary[], asked: ReturnType<typeof askingList>) => {
    const since = locksLearned.current.slice(asked.learned);
    const older = asked.n < listShown.current;
    if (!older) listShown.current = asked.n;
    setProjects((now) =>
      list.map((p) => {
        const held = now?.find((x) => x.id === p.id);
        return older && held ? { ...p, encrypted: held.encrypted, unlocked: held.unlocked } : since.reduce(applyLearned(held), p);
      }),
    );
    // The badges are the profiles the service reads from each project's rules (R118).
    setProfiles(Object.fromEntries(list.map((p) => [p.id, knownProfiles(p.profiles)])));
  }, []);
  useEffect(() => {
    const ac = new AbortController();
    out.current.add("projects");
    const asked = askingList();
    readWithin((signal) => api.projects.list({ signal }), firstReadMs, ac.signal)
      .then(({ projects: list }) => {
        if (ac.signal.aborted) return;
        answered("projects");
        showProjects(list, asked);
      })
      .catch((err: unknown) => {
        if (ac.signal.aborted) return;
        if (isUnreachable(err)) return noAnswer("projects", err);
        // An answer, though a refusal: the give-up it followed is no longer true (R602 I2).
        answered("projects");
        setError(message(err, "The projects could not be read."));
      });
    return () => {
      ac.abort();
      out.current.delete("projects");
    };
  }, [api, askingList, showProjects, firstReadMs, tries.projects, answered, noAnswer]);
  const mounted = useRef(true);
  // Set again at mount: under strict mode (mount, clean-up, mount) the screen otherwise reads nothing after (FR-762).
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  /** Reads the project list again (after the new-project dialog closes, whatever the reason). */
  const reloadProjects = useCallback(async (keep?: ProjectSummary) => {
    const asked = askingList();
    const { projects: read } = await api.projects.list();
    // The project just created stays listed even if a read made before it was answered says otherwise.
    const list = keep && !read.some((p) => p.id === keep.id) ? [...read, keep] : read;
    if (mounted.current) showProjects(list, asked);
    return list;
  }, [api, askingList, showProjects]);

  /**
   * Settles a create whose answer was lost (fix round 2): a successful read of the list says whether
   * the project was made; until then the notice stays. `auto`: the read made as the dialog closed.
   */
  /** A check is in flight: an automatic one does not start another (R463 M8). */
  const checkingNow = useRef(false);
  const checkUnresolved = useCallback(
    async (create: UnresolvedCreate, auto = false, quiet = false) => {
      // R463 M8: an automatic re-check (`quiet`) changes nothing on screen unless it settles the outcome, so the alert
      // that says the app cannot tell is not taken down and announced again at each one.
      if (quiet && checkingNow.current) return;
      checkingNow.current = true;
      if (!quiet) setUnresolved({ create, state: "checking" });
      try {
        const fresh = madeSince(await reloadProjects(), create);
        // FR-204, FR-205: more than one new project with that name is said, and none is taken for the one made then.
        if (mounted.current) setUnresolved((u) => (quiet && u?.create !== create ? u : { create, state: fresh.length > 1 ? { many: fresh } : fresh.length ? { found: fresh[0]! } : "not-created" }));
      } catch {
        if (mounted.current && !quiet) setUnresolved({ create, state: auto ? "unknown" : "still-unknown" });
      } finally {
        checkingNow.current = false;
      }
    },
    [reloadProjects],
  );
  // FR-182: a notice that cannot tell yet checks again by itself each time the service reports the library's state (it
  // is answering again); a check that fails leaves the notice as it was, and "Check again" stays.
  const unresolvedRef = useRef(unresolved);
  unresolvedRef.current = unresolved;
  useEffect(() => {
    const u = unresolvedRef.current;
    if (stateSeq && u && (u.state === "unknown" || u.state === "still-unknown")) void checkUnresolved(u.create, u.state === "unknown", true);
  }, [stateSeq, checkUnresolved]);
  const dialogClosed = (unresolvedCreate?: UnresolvedCreate, made?: ProjectSummary) => {
    setCreating(false);
    if (unresolvedCreate) void checkUnresolved(unresolvedCreate, true);
    else void reloadProjects(made).catch(() => {});
  };

  // ---- the selected project's collections and tags ----
  useEffect(() => {
    if (!projectId || locked) return answered("collections");
    let live = true;
    const ac = new AbortController();
    out.current.add("collections");
    readWithin((signal) => Promise.all([api.collections.list(projectId, { signal }), api.tags.list(projectId, { signal })]), firstReadMs, ac.signal)
      .then(([c, t]) => {
        if (!live) return;
        answered("collections");
        setCollections(c.collections);
        setTags({ tags: t.tags, workspaceTags: t.workspaceTags });
      })
      .catch((err: unknown) => {
        if (!live) return;
        if (isUnreachable(err)) return noAnswer("collections", err);
        // An answer, though a refusal: the give-up it followed is no longer true (R602 I2).
        answered("collections");
        fail(err, "The collections and tags could not be read.");
      });
    return () => {
      live = false;
      ac.abort();
      out.current.delete("collections");
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, projectId, locked, reload, firstReadMs, tries.collections]);

  // ---- the sources for the current search and filters ----
  useEffect(() => {
    staleMore();
    setListCurrent(false);
    if (!projectId || locked) {
      rowsWanted.current = SOURCE_PAGE_SIZE;
      searchRead.current = undefined;
      return answered("sources");
    }
    if (searchRead.current?.projectId !== projectId || searchRead.current.filter !== filter) {
      rowsWanted.current = SOURCE_PAGE_SIZE;
      searchRead.current = { projectId, filter };
    }
    const wanted = rowsWanted.current;
    const ac = new AbortController();
    const asked = filter.text;
    out.current.add("sources");
    /**
     * FR-1202: all the rows wanted, in parts of at most what the service gives at once, one request after the other,
     * until as many have been asked for or the list has ended. The parts are joined by id; the rest is as the last
     * answer says. Nothing is shown before every part is here, and one part that fails fails the whole read.
     */
    const readWanted = async () => {
      let list: SourcePage | undefined;
      for (let offset = 0; offset < wanted; offset += SOURCE_READ_MOST) {
        const limit = Math.min(SOURCE_READ_MOST, wanted - offset);
        const part = await readWithin((signal) => api.sources.search(projectId, { ...query(), limit, ...(offset ? { offset } : {}) }, { signal }), firstReadMs, ac.signal);
        if (ac.signal.aborted) return undefined;
        const have = new Set(list?.items.map((x) => x.id));
        list = list ? { ...part, items: [...list.items, ...part.items.filter((x) => !have.has(x.id))] } : part;
        if (offset + limit >= part.total) break;
      }
      return list;
    };
    readWanted()
      .then((r) => {
        if (ac.signal.aborted || !r) return;
        answered("sources");
        setSources(r);
        setListCurrent(true);
        setSearched(asked);
        setSourcesError(undefined); // only the sources' own error: other errors stay until dismissed or replaced
      })
      .catch((err: unknown) => {
        if (ac.signal.aborted) return;
        if (isUnreachable(err)) return noAnswer("sources", err);
        // An answer, though a refusal: the give-up it followed is no longer true (R602 I2).
        answered("sources");
        fail(err, "The sources could not be read.", setSourcesError);
      });
    return () => {
      ac.abort();
      out.current.delete("sources");
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, projectId, locked, filter, reload, firstReadMs, tries.sources]);

  const searchInput = useRef<HTMLInputElement>(null);
  function openFromTable(id: string) {
    const row = sources?.items.find(item => item.id === id);
    if (!row || row.locked) return;
    // During the typing pause the previous results are still current for the last submitted query.
    const openComments = listCurrent && row.matchedIn === "comment" && searchInput.current?.value.trim() === searched;
    // FR-853: another click on this title requests a fresh read, including the opening intent.
    setSelection(before => ({
      id, openComments,
      titleClicks: before?.id === id ? before.titleClicks + 1 : before?.titleClicks ?? 0,
    }));
  }

  // ---- Task R12: "Show in the reader" for a hit in an annotation (no request per row: a row does not say whether it has a PDF) ----
  /** The text of the search whose answer is shown (what the reader is handed). */
  const [searched, setSearched] = useState("");
  /** "Show in the reader": the words searched for go to the reader in memory; the address carries ids only. */
  const showInReader = (sourceId: string) => {
    if (!projectId) return;
    setPendingFind(projectId, sourceId, searched);
    // Watched while the reader opens: a lock, a close or a switch on the way drops them.
    guardPendingFind((o) => api.events(o));
    (navigate ?? goTo)(readerHref(projectId, sourceId));
  };

  // ---- how many entries wait in the project's review queue (Task 67): read with the list, never for a locked project ----
  const [waiting, setWaiting] = useState<{ projectId: string; total: number } | undefined>();
  useEffect(() => {
    setWaiting(undefined);
    if (!projectId || locked) return;
    const ac = new AbortController();
    // FR-756 M4 (R602): given up silently at the limit, as when it fails.
    readWithin((signal) => api.reviewQueue.count(projectId, { signal }), firstReadMs, ac.signal)
      .then((total) => {
        if (!ac.signal.aborted) setWaiting({ projectId, total });
      })
      // Without the count (a read-only library, a lock meanwhile) the link is not offered; the list says why.
      .catch(() => {});
    return () => ac.abort();
  }, [api, projectId, locked, reload, firstReadMs]);

  // ---- the index (D8): when a rebuild ends, the sources are read again ----
  const indexState = state.index?.state;
  const wasRebuilding = useRef(indexState === "rebuilding");
  useEffect(() => {
    const before = wasRebuilding.current;
    wasRebuilding.current = indexState === "rebuilding";
    if (before && indexState !== "rebuilding") {
      setIndex(undefined);
      refresh();
    }
  }, [indexState, refresh]);
  // A list read while the index was being rebuilt is read again shortly (its end may have been missed).
  const listRebuilding = sources?.index?.state === "rebuilding";
  // A partial index (missing or unreadable, no rebuild completed since) holds only what was written
  // meanwhile: its list is never shown as the library's content (C1).
  const listIndex = sources?.index ?? state.index;
  const listPartial = !!listIndex && "partial" in listIndex && listIndex.partial === true;
  useEffect(() => {
    if (!listRebuilding) return;
    // FR-1202: the service reads one record for each row, so more rows are read again less often: 100 rows in two seconds.
    // An answer of no sources (a finished index is being put in place) shows no row, whatever an earlier part brought.
    const shown = sources?.total === 0 ? 0 : (sources?.items.length ?? 0);
    const t = setTimeout(refresh, 2000 * Math.max(1, Math.ceil(shown / SOURCE_PAGE_SIZE)));
    return () => clearTimeout(t);
  }, [listRebuilding, sources, refresh]);

  const query = () => ({ text: filter.text, ...(filter.collection ? { collection: filter.collection } : {}), ...(filter.tag ? { tag: filter.tag } : {}) });

  const loadMore = async () => {
    if (!projectId || !sources || !listCurrent) return;
    // FR-1202: wanted from the press on, so that a reload that overtakes this page brings its rows too.
    rowsWanted.current = sources.items.length + SOURCE_PAGE_SIZE;
    const pid = projectId;
    const gen = pageGen.current;
    const ac = new AbortController();
    morePage.current?.abort();
    morePage.current = ac;
    const stale = () => gen !== pageGen.current || ac.signal.aborted || projectIdRef.current !== pid;
    setLoadingMore(true);
    try {
      const r = await api.sources.search(pid, { ...query(), limit: SOURCE_PAGE_SIZE, offset: sources.items.length }, { signal: ac.signal });
      if (stale()) return;
      // A late page is only ever added to the list it continues, never used as a whole list.
      setSources((cur) => (cur ? { ...r, items: [...cur.items, ...r.items.filter((x) => !cur.items.some((y) => y.id === x.id))] } : cur));
    } catch (err) {
      if (!stale()) fail(err, "More sources could not be read.", setSourcesError);
    } finally {
      if (!stale()) setLoadingMore(false);
      if (morePage.current === ac) morePage.current = undefined;
    }
  };

  const selectedRef = useRef(onProjectSelected);
  selectedRef.current = onProjectSelected;
  /**
   * The project this screen last wrote into the address, until the address shows it: a render with
   * an older address (a selection made just before) must not undo the selection.
   */
  const written = useRef<string | undefined>(undefined);
  const selectProject = useCallback(
    (id: string | undefined) => {
      setUnknownProject(false);
      if (id && selectedRef.current) {
        // FR-151: reselecting the current address does not write a new project to wait for.
        written.current = id === projectFromAddress ? undefined : id;
        selectedRef.current(id);
      }
      if (id === projectIdRef.current) return;
      projectIdRef.current = id;
      clearPendingFind();
      staleMore();
      // R602 I2: what the project left got no answer for is not said of the next one.
      setUnanswered(({ projects }) => (projects ? { projects } : {}));
      setProjectId(id);
      setCollections([]);
      setTags({ tags: [], workspaceTags: [] });
      setSources(undefined);
      setSelection(undefined);
      setOutcomes(undefined);
      setFilter((f) => ({ text: f.text }));
    },
    [projectFromAddress, staleMore],
  );

  // ---- the project named in the address (41b2 I1): honoured on every way into the library ----
  useEffect(() => {
    if (!projects) return;
    if (written.current !== undefined) {
      if (projectFromAddress !== written.current) return; // the address has not caught up yet
      written.current = undefined;
    }
    if (!projectFromAddress) {
      // No project named: keep the one selected, else the first; either way the address names it.
      selectProject(projectIdRef.current ?? projects[0]?.id);
      return;
    }
    const addressed = projects.find((p) => p.id === projectFromAddress);
    if (addressed) {
      selectProject(projectFromAddress);
      // The service checks membership on the detail read, including pages outside the first results.
      if (sourceFromAddress && addressed.unlocked === true) {
        setSelection((before) => ({
          id: sourceFromAddress, openComments: false, titleClicks: before?.titleClicks ?? 0,
          addressOpens: (before?.addressOpens ?? 0) + 1,
        }));
      }
      return;
    }
    // Not one of this library's projects: select none, so nothing is dropped into the wrong one.
    selectProject(undefined);
    setUnknownProject(true);
    // Keep the unknown project in the address, consuming only its one-time source request.
    if (sourceFromAddress) selectedRef.current?.(projectFromAddress);
  }, [projects, projectFromAddress, sourceFromAddress, selectProject]);


  // Edits: each goes through the service; a failure is shown, success reloads.
  const edit = (what: string, run: () => Promise<unknown>) => {
    setError(undefined);
    run()
      .then(refresh)
      .catch((err: unknown) => fail(err, `${what} could not be done.`));
  };

  /**
   * A workspace tag's change (R118): it can be refused because some other project is locked (a 409
   * whose words say so, shown after what could not be done rather than under "Something changed"),
   * and an interrupted one may have changed some projects, so the tags and sources are read again
   * whether it worked or not (FR-165).
   */
  const editWorkspace = (what: string, run: () => Promise<unknown>) => {
    setError(undefined);
    run()
      .then(refresh)
      .catch((err: unknown) => {
        refresh();
        if (err instanceof ApiClientError && err.code === "CONFLICT" && err.message) setError(`${what} could not be done. ${err.message}`);
        else fail(err, `${what} could not be done.`);
      });
  };

  const attach = async (paths: string[]) => {
    // One attach at a time: the drop zone is disabled while one runs; this also holds between a drop and that render.
    if (!projectId || readOnly || locked || attachRun.current) return;
    const run: AttachRun = { projectId, attachId: newAttachId(), stopAsked: false };
    attachRun.current = run;
    // Read now, before the render that disables the drop zone (or closes its typed paths' form) loses that focus.
    focusToStop.current = !!document.activeElement?.closest(".ao-drop");
    setStopping(false);
    setStopError(undefined);
    setAttaching(true);
    setError(undefined);
    let answered = false;
    try {
      const items = await api.sources.attach(projectId, paths, undefined, run.attachId);
      // R738 M1: nothing is set once the screen has been left (the attach itself goes on in the service).
      if (mounted.current) {
        setOutcomes(items);
        answered = true;
        refresh();
      }
    } catch (err) {
      if (mounted.current) fail(err, "The files could not be attached.");
    } finally {
      attachRun.current = undefined;
      if (mounted.current) {
        // Focus on "Stop attaching" (gone with the attach) goes to what the attach answered, not to the page's body.
        const onStop = !!stopAttachButton.current && document.activeElement === stopAttachButton.current;
        focusAfterAttach.current = onStop ? (answered ? "outcomes" : "drop") : undefined;
        setStopping(false);
        setStopError(undefined);
        setAttaching(false);
      }
    }
  };

  /**
   * FR-783 "Stop attaching" (R735 ruling 4 a): asks the service to stop the attach in hand; its own request then answers
   * file by file. One request however often it is pressed; an answer that comes after the attach ended is dropped. Leaving
   * the screen does not stop the attach (as before).
   */
  const stopAttach = () => {
    const run = attachRun.current;
    if (!run || run.stopAsked) return;
    run.stopAsked = true;
    setStopping(true);
    api.sources
      .stopAttach(run.projectId, run.attachId)
      .then(({ stopped }) => {
        if (!mounted.current || attachRun.current !== run || stopped) return;
        // The service knew no running attach by this id: nothing was stopped, so the button is offered again.
        run.stopAsked = false;
        setStopping(false);
      })
      .catch((err: unknown) => {
        if (!mounted.current || attachRun.current !== run) return;
        run.stopAsked = false;
        setStopping(false);
        fail(err, "Attaching could not be stopped.", setStopError);
      });
  };

  useEffect(() => {
    if (attaching) {
      // R738 M4: only focus that was on a drop zone control (the typed paths' form closed, its buttons disabled) goes to
      // "Stop attaching"; from the page's body or any other control it does not move (a key pressed next would stop it).
      if (focusToStop.current) stopAttachButton.current?.focus();
      focusToStop.current = false;
      return;
    }
    const target = focusAfterAttach.current;
    if (!target) return;
    focusAfterAttach.current = undefined;
    const main = mainRef.current;
    const list = target === "outcomes" ? attachedList.current : null;
    (list ?? main?.querySelector<HTMLElement>(".ao-drop button:not([disabled])") ?? main)?.focus();
  }, [attaching]);

  const follow = (e: MouseEvent, path: string) => {
    if (!navigate) return;
    e.preventDefault();
    navigate(path);
  };

  const projectNames = useMemo(() => Object.fromEntries((projects ?? []).map((p) => [p.id, p.name])), [projects]);
  libraryNameRef.current = state.name ?? current.name;
  const accessibleProjects = pageNotices?.api === api && pageNotices.libraryId === current.libraryId ? pageNotices.projects ?? [] : [];
  const banners = bannersFor(state, { projectNames, accessibleProjects, index, ...(state.lockedBy ? { hostname: state.lockedBy } : {}) });
  // FR-795 (R776): while the library's folder is gone nothing waits to be attached, and a renamed folder is never "back"
  // by itself; the notice on every screen says the rest.
  const readOnlyReason = state.readOnlyReason === "offline" ? "Nothing can be attached until the library's folder is back." : "This library is read-only.";

  return (
    <PageReads value={page}>
    <div className="ao-library">
      <header className="ao-library__header">
        <UserText as="h1">{state.name ?? current.name}</UserText>
        <div className="ao-library__jobs">
          <JobsIndicator jobs={jobs} />
          {jobs.some((j) => j.privateCopy) && <WorkingCopyNotice />}
        </div>
        <div className="ao-row">
          {project?.encrypted && !locked && (
            <button
              type="button"
              disabled={!project}
              onClick={() => {
                edit("Locking the project", async () => {
                  // FR-828 point 4: the service counts the project locked at once but answers only once its work has
                  // stopped (up to 2 s), so the screen counts it locked at the press (the button is gone then); an unlock
                  // made while the answer is out is not undone when it comes, and every press locks. After a failed lock
                  // the screen follows the service's list (below).
                  markLocked(project.id);
                  lockEpoch.current += 1;
                  const pressed = lockEpoch.current;
                  try {
                    await api.projects.lock(project.id);
                  } catch (err) {
                    // A lock that failed: the screen shows what the service holds (the project list read again; its
                    // answer is dropped when a lock was pressed since, and a failure of the read changes nothing). The
                    // failure line follows, as before.
                    const asked = askingList();
                    api.projects.list().then(
                      ({ projects: list }) => {
                        if (pressed === lockEpoch.current && mounted.current) showProjects(list, asked);
                      },
                      () => {},
                    );
                    throw err;
                  }
                  readTranscriptions();
                });
              }}
            >
              Lock project
            </button>
          )}
          {project?.encrypted && !locked && (
            <button type="button" ref={recoveryButton} disabled={readOnly} onClick={() => setRecovering(project)}>
              New recovery code…
            </button>
          )}
          {project && !locked && <RecheckProjectButton control={recheck} projectId={project.id} readOnly={readOnly} reconnects={reconnects} />}
          {project && !readOnly && libraryOpen && !closedUnder && !folderGone && (!state.libraryId || state.libraryId === current.libraryId) && (
            <SavedPagesButton key={JSON.stringify([current.libraryId, project.id])} api={api} projectId={project.id} locked={locked}
              events={feed.events} reload={reload} stateSeq={stateSeq} reconnects={reconnects} firstReadMs={firstReadMs}
              onLocked={markLocked} onFinished={refresh} />
          )}
          {!locked && !readOnly && project && (
            <a href={importHref(project.id)} onClick={(e) => follow(e, importHref(project.id))}>
              Import
            </a>
          )}
          {/* Capture is the other way a project takes in sources (from the web), so it sits beside Import, under the same conditions (D10). */}
          {!locked && !readOnly && project && (
            <a href={captureHref(project.id)} onClick={(e) => follow(e, captureHref(project.id))}>
              Capture from the web
            </a>
          )}
          {!locked && !readOnly && project && (
            <a href={findHref(project.id)} onClick={(e) => follow(e, findHref(project.id))}>
              Find and acquire
            </a>
          )}
          {/* What the ways in left for the researcher to decide (Task 67): after Import and Capture. */}
          {project && !locked && (
            <span className="ao-library__review">
              {/* FR-929: keep the next link still through reads and refreshes. Allow ten digits
                  (the queue's array length) plus room for differences between digit widths. */}
              <span aria-hidden="true">{reviewQueueLabel(10_000_000_000)}</span>
              {waiting?.projectId === project.id && (
                <a href={reviewQueueHref(project.id)} onClick={(e) => follow(e, reviewQueueHref(project.id))}>
                  {reviewQueueLabel(waiting.total)}
                </a>
              )}
            </span>
          )}
          {project && (
            <a href={governanceHref(project.id)} onClick={(e) => follow(e, governanceHref(project.id))}>
              Governance and records
            </a>
          )}
          <a href={PATHS.appearance} onClick={(e) => follow(e, PATHS.appearance)}>
            Appearance
          </a>
          <a href={PATHS.zotero} onClick={(e) => follow(e, PATHS.zotero)}>Zotero</a>
          <a href={PATHS.searchSources} onClick={(e) => follow(e, PATHS.searchSources)}>Search sources</a>
          <a href={PATHS.yourLibrary} onClick={(e) => follow(e, PATHS.yourLibrary)}>Your library</a>
          <a href={PATHS.extension} onClick={(e) => follow(e, PATHS.extension)}>
            Browser extension
          </a>
          <a href={PATHS.tools} onClick={(e) => follow(e, PATHS.tools)}>
            Optional tools
          </a>
          {project && <a href={watchedFoldersHref(project.id)} onClick={(e) => follow(e, watchedFoldersHref(project.id))}>Watched folders</a>}
          <a href={PATHS.about} onClick={(e) => follow(e, PATHS.about)}>About and third-party notices</a>
          {onSwitchLibrary && (
            <button
              type="button"
              onClick={() => {
                noteUnknownCreates();
                onSwitchLibrary();
              }}
            >
              Switch library
            </button>
          )}
        </div>
      </header>
      <LibraryZotero api={api} projectId={project?.id} open={libraryOpen && !closedUnder} events={zoteroEvents} firstReadMs={firstReadMs} />
      {recovering && (
        <NewRecoveryCode
          api={api}
          project={recovering}
          returnFocusTo={() => {
            // The opener, unless it is gone or off meanwhile: then the project list.
            const b = recoveryButton.current;
            if (b && !b.disabled) return b;
            return document.querySelector<HTMLElement>(".ao-projects button[aria-current='true'], .ao-projects button");
          }}
          onRecoveryPending={(pending) => {
            holdClose.current = pending;
          }}
          libraryClosed={closedUnder}
          onLocked={() => markLocked(recovering.id)}
          onClose={() => {
            setRecovering(null);
            // The library went away while the recovery code was on screen: now leave it.
            if (closedUnder) closedRef.current?.();
          }}
        />
      )}
      {resolving && (
        <PendingWritesDialog
          api={api}
          readOnly={readOnly}
          changed={stateSeq}
          onClose={() => {
            const from = resolving.from;
            setResolving(null);
            // After the dialog is gone and the page is no longer inert.
            setTimeout(() => from?.focus());
          }}
          onResolved={refresh}
        />
      )}
      {banners.length > 0 && (
        <div className="ao-library__banners" ref={bannersRef} tabIndex={-1} role="region" aria-label="Library status">
          {banners.map((b, i) => (
            <StatusBanner
              key={b.kind === "notice" ? `notice-${b.notice}` : `${b.kind}-${i}`}
              variant={b}
              onResolve={() => setResolving({ from: document.activeElement instanceof HTMLElement ? document.activeElement : null })}
              onDismiss={dismissNotice}
              {...(readOnly ? {} : { onDismissWarning: dismissWarning })}
            />
          ))}
          {noticeError && (
            <p role="alert" className="ao-warning">
              {noticeError}
            </p>
          )}
          {warningError && (
            <p role="alert" className="ao-warning">
              {warningError}
            </p>
          )}
        </div>
      )}
      {firstUse?.(locked)}
      <aside className="ao-library__side">
        {projects === undefined ? (
          !unanswered.projects && <p aria-live="polite">Loading projects…</p>
        ) : (
          <ProjectNav projects={projects} profiles={profiles} selectedId={projectId} onSelect={selectProject} />
        )}
        <button type="button" ref={newProjectButton} className="ao-new-project" disabled={readOnly || projects === undefined} onClick={() => setCreating(true)}>
          New project
        </button>
        {creating && (
          <NewProject
            api={api}
            firstReadMs={firstReadMs}
            returnFocusTo={() => {
              // The opener, unless it was disabled meanwhile (the library turned read-only): then the project list.
              const b = newProjectButton.current;
              if (b && !b.disabled) return b;
              return document.querySelector<HTMLElement>(".ao-projects button[aria-current='true'], .ao-projects button");
            }}
            onRecoveryPending={(pending) => {
              holdClose.current = pending;
            }}
            libraryClosed={closedUnder}
            onUncertain={(c) => {
              dialogUncertain.current = c;
            }}
            onCancel={(u) => {
              if (closedUnder) {
                // The library went away while a held panel was on screen (FR-194): now leave it.
                setCreating(false);
                closedRef.current?.();
                return;
              }
              dialogClosed(u);
            }}
            onCreated={(made) => {
              // FR-180: a project this dialog made is known, so a notice still unsettled never takes it for the lost create.
              setUnresolved((u) => (u ? { ...u, create: { ...u.create, before: new Set([...u.create.before, made.id]) } } : u));
              if (closedUnder) {
                // The library went away while the recovery code was on screen: now leave it.
                setCreating(false);
                closedRef.current?.();
                return;
              }
              dialogClosed(undefined, made);
              const words = stillToFillIn(made.profiles);
              setToFillIn(words.length ? { project: made, words } : null);
              setProjects((list) => [...(list ?? []).filter((p) => p.id !== made.id), made]);
              setProfiles((all) => ({ ...all, [made.id]: knownProfiles(made.profiles) }));
              // Selected like any other project: the address names it (41b2 I1).
              selectProject(made.id);
            }}
          />
        )}
        {toFillIn && (
          <section aria-label="What the new project still needs" className="ao-newproject-notice">
            <p role="status">
              “<UserText>{toFillIn.project.name}</UserText>” follows rules that ask for what only you can give: {listInWords(toFillIn.words)}. Fill them in under Governance; until then, Governance lists them as not met.
            </p>
            <div className="ao-row">
              <a href={governanceHref(toFillIn.project.id)} onClick={(e) => follow(e, governanceHref(toFillIn.project.id))}>
                Open Governance
              </a>
              <button type="button" onClick={() => setToFillIn(null)}>
                Dismiss
              </button>
            </div>
          </section>
        )}
        {unresolved && (
          <section aria-label="A project that may have been created" className="ao-newproject-notice">
            {typeof unresolved.state === "object" && "many" in unresolved.state ? (
              <>
                <p role="status">
                  {unresolved.state.many.length} projects named “<UserText>{unresolved.create.name}</UserText>” were found that were not there before, so the app cannot tell which one was made then.
                  {unresolved.create.encrypted &&
                    " The one made then opens with the passphrase you chose; its recovery code was not shown and cannot be shown again. Once it is unlocked, choose “New recovery code…” to get a recovery code you can save."}
                </p>
                <SameNamedProjects
                  projects={unresolved.state.many}
                  onOpen={(p) => {
                    setUnresolved(null);
                    selectProject(p.id);
                  }}
                />
              </>
            ) : typeof unresolved.state === "object" ? (
              <p role="status">
                “<UserText>{unresolved.create.name}</UserText>” was created.
                {unresolved.create.encrypted &&
                  " Its recovery code was not shown and cannot be shown again; it opens with the passphrase you chose. Once it is unlocked, choose “New recovery code…” to get a recovery code you can save."}
              </p>
            ) : unresolved.state === "not-created" ? (
              <p role="status">
                “<UserText>{unresolved.create.name}</UserText>” was not created. Nothing was changed; you can create it again.
              </p>
            ) : (
              <p role="alert">
                “<UserText>{unresolved.create.name}</UserText>” may have been created: the library service did not answer, so the app cannot tell yet.
                {unresolved.create.encrypted && " If it was, its recovery code was not shown and cannot be shown again; it opens with the passphrase you chose, and “New recovery code…” gives it a new one."}
                {" "}Do not create it again until this is settled.
                {unresolved.state === "still-unknown" && " The app still cannot tell: the service did not answer. Try again in a moment."}
              </p>
            )}
            <div className="ao-row">
              {typeof unresolved.state === "object" && "found" in unresolved.state ? (
                <button
                  type="button"
                  onClick={() => {
                    const p = (unresolved.state as { found: ProjectSummary }).found;
                    setUnresolved(null);
                    selectProject(p.id);
                  }}
                >
                  Open the project
                </button>
              ) : unresolved.state === "not-created" || typeof unresolved.state === "object" ? (
                <button type="button" onClick={() => setUnresolved(null)}>
                  Dismiss
                </button>
              ) : (
                <button type="button" disabled={unresolved.state === "checking"} onClick={() => void checkUnresolved(unresolved.create)}>
                  Check again
                </button>
              )}
            </div>
          </section>
        )}
        {project && !locked && (
          <>
            <CollectionTree
              collections={collections}
              selectedId={filter.collection}
              readOnly={readOnly}
              onSelect={(collection) => setFilter((f) => ({ ...f, collection }))}
              encrypted={project.encrypted}
              onCreate={(name, parentId) => edit("Creating the collection", () => api.collections.create(project.id, name, parentId))}
              onRename={(cid, name) => edit("Renaming the collection", () => api.collections.update(project.id, cid, { name }))}
              onDelete={(cid) =>
                edit("Deleting the collection", async () => {
                  await api.collections.remove(project.id, cid);
                  setFilter((f) => (f.collection === cid ? { ...f, collection: undefined } : f));
                })
              }
            />
            <TagList
              tags={tags.tags}
              workspaceTags={tags.workspaceTags}
              selectedId={filter.tag}
              readOnly={readOnly}
              onSelect={(tag) => setFilter((f) => ({ ...f, tag }))}
              encrypted={project.encrypted}
              onCreate={(name, scope) => edit("Creating the tag", () => api.tags.create(project.id, name, scope))}
              onRename={(tid, name) => edit("Renaming the tag", () => api.tags.rename(project.id, tid, name))}
              onRenameWorkspace={(tid, name) => editWorkspace("Renaming the workspace tag", () => api.tags.renameWorkspace(tid, name))}
              onDeleteWorkspace={(tid) =>
                editWorkspace("Deleting the workspace tag", async () => {
                  await api.tags.removeWorkspace(tid);
                  setFilter((f) => (f.tag === tid ? { ...f, tag: undefined } : f));
                })
              }
              onDelete={(tid) =>
                edit("Deleting the tag", async () => {
                  await api.tags.remove(project.id, tid);
                  setFilter((f) => (f.tag === tid ? { ...f, tag: undefined } : f));
                })
              }
            />
          </>
        )}
      </aside>
      <main className="ao-library__main" ref={mainRef} tabIndex={-1}>
        {error && (
          <p role="alert" className="ao-error">
            {error}
          </p>
        )}
        {/* FR-756 B: a read that got no answer says so (each sentence once) and is offered again. */}
        {pageSentence && (
          <p role="alert" className="ao-error">
            {pageSentence}
          </p>
        )}
        {pageSentence !== undefined && (
          <p>
            <button type="button" ref={tryAgainRef} onClick={retryAll}>
              Try again
            </button>
          </p>
        )}
        {unknownProject && (
          <p role="alert" className="ao-error">
            The project named in the address is not in this library. Choose a project from the list.
          </p>
        )}
        {project && locked && (
          <UnlockProject
            api={api}
            project={project}
            onUnlocked={() => {
              locksLearned.current.push({ id: project.id, unlocked: true });
              setProjects((list) => list?.map((p) => (p.id === project.id ? { ...p, unlocked: true } : p)));
              refresh();
            }}
          />
        )}
        {project && !locked && (
          <>
            <WorkLines client={api.client} projectId={project.id} events={feed.events} />
            <SearchBox label="Search sources" inputRef={searchInput} onSearch={(text) => setFilter((f) => (f.text === text ? f : { ...f, text }))} />
            <DropZone onPaths={(paths) => void attach(paths)} disabled={readOnly || attaching} disabledReason={attaching ? "Attaching…" : readOnlyReason} target={project.name} />
            {attaching && (
              <>
                <div className="ao-row">
                  {/* FR-783: aria-disabled, not disabled, once pressed, so that focus stays on it as its words change. */}
                  <button type="button" ref={stopAttachButton} aria-disabled={stopping || undefined} onClick={stopAttach}>
                    {stopping ? "Stopping…" : "Stop attaching"}
                  </button>
                </div>
                {stopError && (
                  <p role="alert" className="ao-error">
                    {stopError}
                  </p>
                )}
              </>
            )}
            {outcomes && (
              <ul aria-label="Attached files" className="ao-plain-list ao-outcomes" ref={attachedList} tabIndex={-1}>
                {outcomes.map((o, i) => (
                  <li key={`${o.path}-${i}`} className={o.outcome === "failed" || o.outcome === "cancelled" ? "ao-outcome--failed" : undefined}>
                    {o.outcome === "cancelled" && !o.reason ? (
                      // FR-783 (R735 ruling 7): let go by "Stop attaching" — the person's stop, not the library's closing.
                      <>
                        <UserText>{baseName(o.path)}</UserText> — {OUTCOME_TEXT.cancelled}: {ATTACH_STOPPED_TEXT}
                      </>
                    ) : o.outcome === "cancelled" ? (
                      // FR-749 (R546): one sentence, the service's and the page's (ATTACH_CLOSED_TEXT), the name as the researcher's own text.
                      <>
                        {ATTACH_CLOSED_TEXT.before}
                        <UserText>{baseName(o.path)}</UserText>
                        {ATTACH_CLOSED_TEXT.after}
                      </>
                    ) : (
                      <>
                        <UserText>{baseName(o.path)}</UserText> — {OUTCOME_TEXT[o.outcome] ?? o.outcome}
                      </>
                    )}
                    {o.outcome === "needs-review" && (
                      <>
                        {" "}
                        <a href={reviewQueueHref(project.id, o.sourceId)} onClick={(e) => follow(e, reviewQueueHref(project.id, o.sourceId))}>
                          needs review
                        </a>
                      </>
                    )}
                    {o.reason && o.outcome !== "cancelled" && (
                      <>
                        : <UserText>{o.reason}</UserText>
                      </>
                    )}
                    {o.note && (
                      <>
                        {" "}
                        <span className="ao-muted">
                          (<UserText>{o.note}</UserText>)
                        </span>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <TranscribeAll client={api.client} projectId={project.id} readOnly={readOnly} />
            {sourcesError && (
              <p role="alert" className="ao-error">
                {sourcesError}
              </p>
            )}
            {(sources?.index ?? state.index)?.state === "unavailable" && (
              <p className="ao-muted">This library is open read-only, so its search index cannot be built here: sources are listed from the library's files, and search looks at titles only.</p>
            )}
            {sources === undefined ? (
              !sourcesError && !unanswered.sources && <p aria-live="polite">Loading sources…</p>
            ) : (sources.total === 0 || listPartial) && (listRebuilding || indexState === "rebuilding") ? (
              // An index being rebuilt is never passed off as an empty library (D8).
              <p role="status">The library's search index is being rebuilt from its files. The sources appear here as soon as it has finished; nothing in the library has been lost.</p>
            ) : (sources.total === 0 || listPartial) && listIndex?.state === "failed" ? (
              <p role="status">
                The sources cannot be listed: the library's search index could not be rebuilt. Your sources are safe in the library folder;{" "}
                <a href={PATHS.missingFiles} onClick={(e) => follow(e, PATHS.missingFiles)}>
                  rebuild the library from its folder
                </a>{" "}
                to list them again.
              </p>
            ) : (
              <>
                <SourceTable
                  items={sources.items}
                  total={sources.total}
                  onOpen={openFromTable}
                  selectedId={openSource}
                  incomplete={sources.incomplete}
                  limited={sources.limited}
                  rebuilding={!!index && index.done < index.total}
                  reviewHref={readOnly ? undefined : (sid) => reviewQueueHref(project.id, sid)}
                  onFollow={follow}
                  onShowInReader={showInReader}
                />
                {sources.items.length < sources.total && (
                  <button type="button" disabled={loadingMore || !listCurrent} onClick={() => void loadMore()}>
                    Load more sources
                  </button>
                )}
              </>
            )}
            {selection && (
              <div className="ao-library__detail">
                <SourceDetail key={project.id} api={api} focusOnOpen={selection.addressOpens ?? 0}
                  commentAccess={comments.access !== null && libraryOpen && !closedUnder && !folderGone && state.libraryId === current.libraryId
                    ? JSON.stringify([current.libraryId, comments.access, reload]) : null}
                  openComments={selection.openComments}
                  projectId={project.id} sourceId={selection.id} readOnly={readOnly} privateCopies={project.privateCopies === true} onClose={() => setSelection(undefined)} onChanged={refresh} onLocked={() => markLocked(project.id)} refreshKey={badgesVersion} readAgain={selection.titleClicks} firstReadMs={firstReadMs} />
              </div>
            )}
          </>
        )}
      </main>
    </div>
    </PageReads>
  );
}
