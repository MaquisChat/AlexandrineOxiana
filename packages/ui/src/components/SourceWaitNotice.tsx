/**
 * FR-783 (R735): the notice on every screen while a change waits on a file whose folder has not answered for more than
 * 30 seconds. Such a change holds every project's saving, so the notice sits at the top of every screen (App.tsx's
 * `routeFor`, above "Back to library") and offers "Stop waiting".
 *
 * It has its own event stream (R735 ruling 4: one App-level stream), kept by the same rules as the screens' own
 * (R659 as amended by R707, R641 D1/D2): opened within STREAM_OPEN_TIMEOUT_MS, given up when silent past
 * STREAM_QUIET_TIMEOUT_MS, and, lost, ended or given up, opened again after STREAM_LISTEN_AGAIN_MS. It shows nothing of
 * the stream itself: a lost stream only clears the notice (what it said may no longer be true), and the reopened
 * stream's `library.state` brings it back if the wait still lasts.
 *
 * - `library.state` sets the wait from `sourceWait`; `open: false` (no library, or it closed) clears it.
 * - `source.wait` sets it; `{ wait: null, ended: "given-up" }` after THIS window asked for the stop says N3 until the
 *   person leaves the screen; any other end says nothing.
 * - The live region is always rendered (empty when nothing waits), so it is announced when it fills; focus never moves.
 * - The project's name and the folder's last name are the person's own text (`UserText`); the folder only on that
 *   project's own screens (`?project=`), and only when the service gave it.
 *
 * FR-786 (R758): two more things are said here, in this order, over the above.
 * - L2: the service itself has not answered. Only this notice can see it (its own stream): a stream given up for no
 *   answer (the quiet limit, or not opened within its limit) is a no-answer; L2 shows when TWO come in a row and nothing
 *   has been heard for `streamQuietMs` (ruling 4). After one, round 20's wait is cleared as before and L1 stays. A stream
 *   refused or ended clears everything and starts the count again; the next stream's first frame takes L2 away.
 * - L1: the library's own folder has not answered (`libraryFolder` in `library.state` and in `source.wait` frames of its
 *   own), with the lock sentence while a lock waits on it. No button: every way out writes to that folder. While it
 *   shows, round 20's notice is kept underneath, not shown. A frame without one key leaves that key's state as it was;
 *   `library.state` sets both (an absent `libraryFolder` is null), and its `open: false` clears the source wait only.
 *
 * FR-795 (R759): S, the library's folder is gone (`libraryFolder.gone`): S1 and S2, then S3, S4, S5 by the keys
 * `projectsKept` or `projectsLocked` (S3a or S3b, R796; never both), `downloadsStopped`, `otherLibrary`, in that order. No button ("Switch library" is on the Library
 * screen), and no folder or disk is named. Order: L2 over S over L1 over round 20's notices; round 20's wait is kept
 * underneath, as under L1. A refusal while it is gone (503 LIBRARY_OFFLINE) is said in the service's words, S6. S is not
 * said after a `library.state` with `open: false` (a closed library has no folder to miss, R776); L1 still is.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { GONE_KEYS_KEPT_MINUTES, LIBRARY_FOLDER_GONE_TEXT } from "@ao/shared";
import {
  ApiClientError,
  SERVICE_NO_ANSWER,
  STREAM_LISTEN_AGAIN_MS,
  STREAM_OPEN_TIMEOUT_MS,
  STREAM_QUIET_TIMEOUT_MS,
  type ApiClient,
  type ServiceEvent,
} from "../api/client";
import { errorText, type LibraryState } from "../api/library";
import { noteLibraryState } from "../api/projectKinds";
import { libraryFolderOf, sourceWaitApi, sourceWaitOf, type LibraryFolderView, type SourceWaitView } from "../api/sourceWait";
import { projectInQuery, type AppLocation } from "../navigation";
import { UserText } from "./UserText";
import "./library.css";
import "./SourceWaitNotice.css";

/** R735 ruling 7, N1 (any screen that is not of that project), around the project's name. */
export const N1_PARTS = {
  before: "The app is waiting for a file that is being brought into “",
  after: "”. Its folder has not answered for more than 30 seconds, and until it does, nothing can be saved in any project. A file on a network or cloud drive may still be on its way.",
} as const;
/** R735 ruling 7, N2 (that project's own screens, when the folder may be shown), around the folder's and the project's names. */
export const N2_PARTS = {
  before: "The app is waiting for a file from the folder “",
  middle: "” that is being brought into “",
  after: "”. The folder has not answered for more than 30 seconds, and until it does, nothing can be saved in any project. A file on a network or cloud drive may still be on its way.",
} as const;
/** R735 ruling 7, N3: in the window that pressed, after the give-up, until the person leaves the screen. */
export const N3_TEXT = "The app has stopped waiting for that file. Nothing of it was saved.";
export const STOP_WAITING = "Stop waiting";
export const STOPPING = "Stopping…";
/** R744 I2: said after the button when the stop request failed and neither the service's own words nor "could not be reached" apply. */
export const STOP_FAILED_FALLBACK = "Waiting could not be stopped.";

/** FR-786 (R758 ruling 5), L1: the library's own folder has not answered the service's probe for more than 30 seconds. */
export const L1_TEXT =
  "The folder your library is kept in has not answered for more than 30 seconds. Until it answers, nothing can be saved in any project, and some screens may not load. If the library is on a network drive or an external disk, check that it is connected and can be reached; the app goes on by itself when the folder answers.";
/** FR-786 (R758 ruling 5): after L1, while a lock of an encrypted project waits on the folder. */
export const L1_LOCK_TEXT = "A project you locked is shown as locked, but its key stays in the app's memory until the folder answers or you quit the app.";
/** FR-786 (R758 ruling 5), L2: the service itself has not answered (two no-answers in a row, ruling 4). */
export const L2_TEXT =
  "The app's library service has not answered for more than a minute. This can happen when the folder your library is kept in stops answering, for example on a network drive or an external disk that is no longer connected. Check that it is connected and can be reached; the app goes on by itself when it answers. If it does not, quit the app: quitting can then take up to a minute and a half, and a change that could not be finished is undone the next time the library is opened.";
/** FR-795 (R759 ruling 6), S1: the library's folder is gone (always). */
export const S1_TEXT =
  "The folder your library is kept in cannot be found. If it is on an external disk, check that the disk is plugged in and switched on; if it is on a network drive, check that you are connected to it. Until the folder is back, nothing can be saved, and screens cannot load anything from the library. The app opens the library again by itself when the folder is back in its place.";
/** FR-795, S2: always, after S1. */
export const S2_TEXT =
  "If you renamed or moved the folder, or the disk now has a different name, use “Switch library” on the Library screen and open the library from where it is now.";
/**
 * R796 ruling 19, S3a (`projectsKept`): the projects that were unlocked stay unlocked for a time after the folder went.
 * The number comes from the constant the service counts with (`GONE_KEYS_KEPT_MINUTES`), never typed into the sentence.
 * The fix round: its last sentence names "Lock project", which locks such a project while the folder is gone. The
 * second fix round: `projectsLocked` is a lock on every screen (nothing of such a project stays), so S3a says that text
 * being typed is lost at the lock.
 */
export const s3aText = (minutes: number): string =>
  `The projects you had unlocked stay unlocked for ${minutes} minutes. If the folder is not back by then, they are locked and you will need their passphrases again. Text you are typing in them cannot be saved until the folder is back, and it is lost when they are locked: copy it somewhere else if the folder may be away for longer. To lock them sooner, use “Lock project” on the Library screen or quit the app.`;
/** R796 ruling 19, S3b (`projectsLocked`): that time ran out with the folder still gone, and they were locked (second fix round: nothing to copy is left). */
export const s3bText = (minutes: number): string => `The projects you had unlocked were locked, because the folder was gone for more than ${minutes} minutes; you will need their passphrases again.`;
export const S3A_TEXT = s3aText(GONE_KEYS_KEPT_MINUTES);
export const S3B_TEXT = s3bText(GONE_KEYS_KEPT_MINUTES);
/** FR-795, S4: when a download run was cut as the folder went (`downloadsStopped`); it names the run's button (R776). */
export const S4_TEXT = "Downloads that were running stopped when the folder went; once the library is open, press “Resume downloads” to start them again.";
/** FR-795, S5: when a different library is at the place (`otherLibrary`). */
export const S5_TEXT = "A different library is now in that place, so the app has not opened it. It goes on waiting for this library's folder.";
/** FR-795, S6: the service's refusal while the folder is gone (503 LIBRARY_OFFLINE), said in its own words by `errorText`. */
export const S6_TEXT = LIBRARY_FOLDER_GONE_TEXT;

/** FR-786: how long nothing must have been heard from the service before L2 is said. */
export const L2_AFTER_MS = STREAM_QUIET_TIMEOUT_MS;

/** A stream given up at its opening or quiet limit ("did not answer in time"), as against refused or ended. */
const isNoAnswer = (err: unknown): boolean => err instanceof ApiClientError && err.status === 0 && err.message === SERVICE_NO_ANSWER;
const monotonic = (): number => performance.now();

export const n1Text = (project: string): string => `${N1_PARTS.before}${project}${N1_PARTS.after}`;
export const n2Text = (folder: string, project: string): string => `${N2_PARTS.before}${folder}${N2_PARTS.middle}${project}${N2_PARTS.after}`;
/** The button's accessible name (R735 ruling 7). */
export const stopWaitingName = (project: string): string => `Stop waiting for the file being brought into ${project}`;

/** What can take focus (R744 I1): links, enabled form controls, and anything in the tab order. */
const FOCUSABLE = "a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])";

/**
 * R744 I1: the button that held focus has gone. Focus goes to the first focusable element after the notice's region in
 * the document (on most screens "Back to library", else the screen's first control); with none, to the screen's main
 * heading (or its main landmark), made focusable from script; never into the live region itself.
 */
function focusAfter(region: HTMLElement | null): void {
  if (!region) return;
  const after = (el: Element) => !region.contains(el) && !!(region.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
  // The first element after the notice that TAKES focus: one a browser will not focus (hidden, inert, in a closed
  // dialog) is passed over, so focus cannot fall to the page that way. Nothing is scrolled.
  const took = (el: HTMLElement): boolean => {
    el.focus({ preventScroll: true });
    return document.activeElement === el;
  };
  for (const el of document.querySelectorAll<HTMLElement>(FOCUSABLE)) if (after(el) && took(el)) return;
  const first = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].find(after);
  const home = first("h1") ?? first("main, [role='main']");
  if (!home) return;
  if (!home.hasAttribute("tabindex")) home.setAttribute("tabindex", "-1");
  took(home);
}

/** The screen, as far as "until the person leaves the screen" goes: its path and its query. */
const screenOf = (loc: AppLocation): string => `${loc.pathname}${loc.search}`;

export function SourceWaitNotice({
  client,
  loc,
  streamOpenMs = STREAM_OPEN_TIMEOUT_MS,
  streamQuietMs = STREAM_QUIET_TIMEOUT_MS,
  listenAgainMs = STREAM_LISTEN_AGAIN_MS,
  now = monotonic,
  onProjectsLocked,
  onLibraryState,
}: {
  client: ApiClient;
  loc: AppLocation;
  streamOpenMs?: number;
  streamQuietMs?: number;
  listenAgainMs?: number;
  /** The clock "last heard" is kept on (monotonic; a test's own). */
  now?: () => number;
  /** FR-795 (third fix round): told whether S3b (`projectsLocked`) is said, for the shell's gate (App.tsx). */
  onProjectsLocked?: (locked: boolean) => void;
  /** The shell's current state frame, cleared when the stream or an offline lock invalidates it. */
  onLibraryState?: (state: LibraryState | undefined) => void;
}) {
  const api = useMemo(() => sourceWaitApi(client), [client]);
  const [wait, setWait] = useState<SourceWaitView | undefined>();
  const waitRef = useRef<SourceWaitView | undefined>(undefined);
  /** The id of the wait this window asked to stop (its request sent, and not answered "not stopped"). */
  const [asked, setAsked] = useState<string | undefined>();
  const askedRef = useRef<string | undefined>(undefined);
  /** FR-786, L1: the library's own folder has not answered (null: it has, or nothing was said). */
  const [folder, setFolder] = useState<LibraryFolderView | null>(null);
  /** FR-795 (R776 point 4): the last `library.state` said `open: false`; a closed library has no folder to miss, so S is not said. */
  const [closed, setClosed] = useState(false);
  /** FR-786, L2: the service itself has not answered (R758 ruling 4). */
  const [silent, setSilent] = useState(false);
  /** N3, on the screen it was said on. */
  const [stoppedOn, setStoppedOn] = useState<string | undefined>();
  /** R744 I2: the stop request for wait `id` failed; `text` says why. */
  const [failed, setFailed] = useState<{ id: string; text: string } | undefined>();
  const regionRef = useRef<HTMLDivElement>(null);
  /** R744 I1: the button was taken away while it held focus; the layout effect below gives focus its home. */
  const lostFocus = useRef(false);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const button = useCallback((el: HTMLButtonElement | null) => {
    // Called with null while the button is still in the document, before it is removed.
    if (!el && buttonRef.current && document.activeElement === buttonRef.current) lostFocus.current = true;
    buttonRef.current = el;
  }, []);
  useLayoutEffect(() => {
    if (!lostFocus.current) return;
    lostFocus.current = false;
    focusAfter(regionRef.current);
  });
  // Read through a ref: a new clock function on a re-render does not open the stream again.
  const nowRef = useRef(now);
  nowRef.current = now;
  const here = screenOf(loc);
  const hereRef = useRef(here);
  hereRef.current = here;

  // Leaving the screen takes N3 away.
  useEffect(() => {
    setStoppedOn((s) => (s !== undefined && s !== here ? undefined : s));
  }, [here]);

  useEffect(() => {
    const ac = new AbortController();
    const show = (next: SourceWaitView | undefined) => {
      const before = waitRef.current;
      // A failure is said only while the wait it was for is as it was (same id, same `stopping`).
      if (!next || !before || next.id !== before.id || next.stopping !== before.stopping) setFailed(undefined);
      waitRef.current = next;
      setWait(next);
      if (next) setStoppedOn(undefined);
    };
    // FR-786: when the service was last heard (a frame, or a stream opened), and how many streams in a row were given up
    // for no answer.
    const clock = () => nowRef.current();
    let lastHeard = clock();
    let noAnswers = 0;
    const heard = () => {
      lastHeard = clock();
    };
    const onEvent = (e: ServiceEvent) => {
      if (ac.signal.aborted) return;
      heard();
      noAnswers = 0;
      setSilent(false);
      if (!e.data || typeof e.data !== "object") return;
      if (e.type === "library.state") {
        const d = e.data as LibraryState & { sourceWait?: unknown; libraryFolder?: unknown };
        const folder = libraryFolderOf(d.libraryFolder);
        noteLibraryState(client, d);
        setFolder(folder);
        onLibraryState?.(folder?.gone || folder?.projectsLocked ? undefined : d);
        setClosed(d.open === false);
        show(d.open === false ? undefined : sourceWaitOf(d.sourceWait));
        return;
      }
      if (e.type !== "source.wait") return;
      const d = e.data as { wait?: unknown; ended?: unknown; libraryFolder?: unknown };
      // Each kind comes in frames of its own: a frame without a key leaves that key's state as it was.
      if ("libraryFolder" in d) {
        const folder = libraryFolderOf(d.libraryFolder);
        setFolder(folder);
        if (folder?.gone || folder?.projectsLocked) onLibraryState?.(undefined);
      }
      if (!("wait" in d)) return;
      const next = sourceWaitOf(d.wait);
      const before = waitRef.current;
      // N3 only where this window asked for the stop of the wait that was given up.
      if (!next && d.ended === "given-up" && before && askedRef.current === before.id) {
        show(undefined);
        setStoppedOn(hereRef.current);
        return;
      }
      show(next);
    };
    void (async () => {
      while (!ac.signal.aborted) {
        let noAnswer = false;
        const onOpen = heard;
        try {
          for await (const e of client.events({ signal: ac.signal, onOpen, openWithinMs: streamOpenMs, quietWithinMs: streamQuietMs })) onEvent(e);
        } catch (err) {
          // Lost, not opened in time, or silent past the limit: opened again after the pause, as the screens do.
          noAnswer = isNoAnswer(err);
        }
        if (ac.signal.aborted) return;
        // What the lost stream said may no longer be true: nothing is said until a stream says it again.
        show(undefined);
        onLibraryState?.(undefined);
        if (noAnswer) {
          // FR-786 (R758 ruling 4): no answer. L1 stays (still true); L2 only at the second no-answer in a row, and only
          // once nothing has been heard for `streamQuietMs`. Keep-alives are not handed to us, so `lastHeard` may be
          // older than the last piece heard; that never matters: an open stream given up at its quiet limit heard its
          // last piece `streamQuietMs` ago, so at that give-up and at every later one the silence is past the limit
          // either way.
          noAnswers++;
          if (noAnswers >= 2 && clock() - lastHeard >= streamQuietMs) setSilent(true);
        } else {
          // Refused or ended: a service gone, which the shell says itself. Everything is cleared, the count too.
          noAnswers = 0;
          setFolder(null);
          setSilent(false);
        }
        await new Promise<void>((r) => {
          const stop = () => (clearTimeout(t), r());
          const t = setTimeout(() => {
            ac.signal.removeEventListener("abort", stop);
            r();
          }, listenAgainMs);
          ac.signal.addEventListener("abort", stop, { once: true });
        });
      }
    })();
    return () => ac.abort();
  }, [client, streamOpenMs, streamQuietMs, listenAgainMs, onLibraryState]);

  const stopping = !!wait && (wait.stopping || asked === wait.id);
  const press = () => {
    const w = waitRef.current;
    // A double click, or a press while stopping, sends nothing more.
    if (!w || w.stopping || askedRef.current === w.id) return;
    setFailed(undefined);
    askedRef.current = w.id;
    setAsked(w.id);
    const offerAgain = () => {
      // Only for the wait it was asked for (a later wait's button is its own).
      if (askedRef.current !== w.id) return;
      askedRef.current = undefined;
      setAsked(undefined);
    };
    api.stop(w.id).then(
      (r) => {
        if (!r.stopped) offerAgain();
      },
      // Not sent, or refused: nothing was stopped. Said after the button (R744 I2), in the screens' words (errorText), and
      // only for the wait still shown; the button is offered again.
      (err: unknown) => {
        if (askedRef.current === w.id && waitRef.current?.id === w.id) setFailed({ id: w.id, text: errorText(err, STOP_FAILED_FALLBACK) });
        offerAgain();
      },
    );
  };

  const own = !!wait && projectInQuery(loc.search) === wait.projectId && wait.folder !== undefined;
  // S only while a library is open (R776 point 4); L1 stays through `open: false`, as before.
  const shownFolder = folder?.gone && closed ? null : folder;
  const filled = silent || !!shownFolder || !!wait || stoppedOn === here;
  const projectsLocked = shownFolder?.projectsLocked === true;
  useEffect(() => onProjectsLocked?.(projectsLocked), [onProjectsLocked, projectsLocked]);
  return (
    <div ref={regionRef} role="status" className={filled ? "ao-banner ao-banner--warn ao-source-wait" : undefined}>
      {silent ? (
        <span>{L2_TEXT}</span>
      ) : shownFolder?.gone ? (
        <>
          <span>{S1_TEXT}</span> <span>{S2_TEXT}</span>
          {/* Never both (R796 ruling 19): locked is the later state. */}
          {(shownFolder.projectsLocked || shownFolder.projectsKept) && (
            <>
              {" "}
              <span>{shownFolder.projectsLocked ? S3B_TEXT : S3A_TEXT}</span>
            </>
          )}
          {shownFolder.downloadsStopped && (
            <>
              {" "}
              <span>{S4_TEXT}</span>
            </>
          )}
          {shownFolder.otherLibrary && (
            <>
              {" "}
              <span>{S5_TEXT}</span>
            </>
          )}
        </>
      ) : shownFolder ? (
        <>
          <span>{L1_TEXT}</span>
          {shownFolder.lockWaiting && (
            <>
              {" "}
              <span>{L1_LOCK_TEXT}</span>
            </>
          )}
        </>
      ) : wait ? (
        <>
          {own ? (
            <span>
              {N2_PARTS.before}
              <UserText>{wait.folder}</UserText>
              {N2_PARTS.middle}
              <UserText>{wait.project}</UserText>
              {N2_PARTS.after}
            </span>
          ) : (
            <span>
              {N1_PARTS.before}
              <UserText>{wait.project}</UserText>
              {N1_PARTS.after}
            </span>
          )}{" "}
          <button
            ref={button}
            type="button"
            className="ao-small"
            // Disabled while stopping without leaving the button, so focus stays where the person put it.
            aria-disabled={stopping || undefined}
            {...(stopping ? {} : { "aria-label": stopWaitingName(wait.project) })}
            onClick={press}
          >
            {stopping ? STOPPING : STOP_WAITING}
          </button>
          {failed?.id === wait.id && (
            <>
              {" "}
              <span className="ao-source-wait__failed">
                <UserText>{failed.text}</UserText>
              </span>
            </>
          )}
        </>
      ) : stoppedOn === here ? (
        <span>{N3_TEXT}</span>
      ) : null}
    </div>
  );
}
