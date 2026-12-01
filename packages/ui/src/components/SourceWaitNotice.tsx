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
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { STREAM_LISTEN_AGAIN_MS, STREAM_OPEN_TIMEOUT_MS, STREAM_QUIET_TIMEOUT_MS, type ApiClient, type ServiceEvent } from "../api/client";
import { errorText } from "../api/library";
import { sourceWaitApi, sourceWaitOf, type SourceWaitView } from "../api/sourceWait";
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
}: {
  client: ApiClient;
  loc: AppLocation;
  streamOpenMs?: number;
  streamQuietMs?: number;
  listenAgainMs?: number;
}) {
  const api = useMemo(() => sourceWaitApi(client), [client]);
  const [wait, setWait] = useState<SourceWaitView | undefined>();
  const waitRef = useRef<SourceWaitView | undefined>(undefined);
  /** The id of the wait this window asked to stop (its request sent, and not answered "not stopped"). */
  const [asked, setAsked] = useState<string | undefined>();
  const askedRef = useRef<string | undefined>(undefined);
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
    const onEvent = (e: ServiceEvent) => {
      if (!e.data || typeof e.data !== "object") return;
      if (e.type === "library.state") {
        const d = e.data as { open?: unknown; sourceWait?: unknown };
        show(d.open === false ? undefined : sourceWaitOf(d.sourceWait));
        return;
      }
      if (e.type !== "source.wait") return;
      const d = e.data as { wait?: unknown; ended?: unknown };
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
        try {
          for await (const e of client.events({ signal: ac.signal, openWithinMs: streamOpenMs, quietWithinMs: streamQuietMs })) onEvent(e);
        } catch {
          // Lost, not opened in time, or silent past the limit: opened again after the pause, as the screens do.
        }
        if (ac.signal.aborted) return;
        // What the lost stream said may no longer be true: nothing is said until a stream says it again.
        show(undefined);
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
  }, [client, streamOpenMs, streamQuietMs, listenAgainMs]);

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
  const filled = !!wait || stoppedOn === here;
  return (
    <div ref={regionRef} role="status" className={filled ? "ao-banner ao-banner--warn ao-source-wait" : undefined}>
      {wait ? (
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
