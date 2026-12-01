/**
 * Plays one audio or video asset through a media ticket (R135, R140).
 *
 * The ticket is asked for when the player opens and set as the element's `src` (a media element
 * cannot send the token). It is revoked when the player closes or the asset changes. A ticket ends
 * on its own (10 minutes without bytes sent, 8 hours, project locked, library closed or moved): the
 * element then fails its next read, and the player asks for a new ticket and resumes where it was,
 * playing or paused. If that is refused (locked project, closed library) it says so in plain words.
 *
 * Renewal is not a loop (R143): a recording is renewed at most twice without real progress — the
 * position moving RENEWAL_PROGRESS_S beyond where it failed; loading alone does not count — and a
 * place that fails a third time (within SAME_PLACE_S) ends it however much was played in between.
 * Then the player stops, says so, and offers "Try the recording again". Every ticket is revoked
 * once it is replaced or given up. A failure of a ticket older than the idle lifetime the service
 * gave it may be that ticket ending on its own: it is renewed and counts toward none of these. This
 * is told from the ticket's own age, never from the researcher's last press, so a long pause followed
 * by play or a seek and then the failure is a renewal (FR-260, R467 I1). A ticket that fails while
 * younger than that counts, so renewal cannot go on for ever.
 * Before a renewal the ended ticket is revoked, and its answer says whether the service found the
 * stored file no longer as the app stored it (FILE_CHANGED): then the player stops at once and says so,
 * instead of retrying into "may be damaged" (FR-218, FR-219).
 *
 * The position is kept by the player, not read back from the element while a new `src` loads: a
 * browser reports 0 then, and a resume seeks to the kept position before any report counts.
 *
 * A recording never starts by itself (R362 f): what the researcher does while a ticket is renewed is
 * kept. A pause pressed then ends the renewal paused; a play pressed then plays when it lands; a seek
 * made then is where it resumes. Until the new `src` is set every pause, play and seek the element
 * reports is the researcher's; after it, a pause is the browser's own (the source changed) unless the
 * researcher pressed play since.
 *
 * A load that neither becomes ready nor fails (FR-782: WebKit's loader was seen to start, read once, report `stalled`
 * and then nothing, with no `error`) would leave the player with no words and no button. So every load — the first, a
 * renewal, and each one after "Try the recording again" — has a limit, MEDIA_LOAD_QUIET_MS, counted from its last sign
 * of life (`progress`, or more of the recording buffered than at the last look): a slow load that is moving is not cut.
 * It ends when the element has the recording's metadata (`loadedmetadata`, `loadeddata` or `canplay`). A load that
 * passes it is treated exactly as an error of that attempt: renewed, then given up with "Try the recording again".
 * A `progress` restarts the limit and takes what is buffered as the mark, so a load is given up exactly the limit
 * after its last sign of life, whichever kind (R716 M4, review N1). Until the load is ready the attempt's words stay on screen ("Opening
 * the recording…", or "Reconnecting the recording…" for a renewal), so a load is never silent (R716 M1). The ticket
 * request itself has the app's limit for a first read (R716 I1): one that never answers is cancelled at
 * FIRST_READ_TIMEOUT_MS and goes down the path of a refused ticket ("…did not answer in time." and the button).
 *
 * The ticket address is a secret (R135 5): it goes to the element only — never shown as text,
 * logged, stored, or put in the page address. No `crossorigin` attribute: the service expects the
 * element's plain (no-cors) range reads.
 */
import { MEDIA_FILE_CHANGED, MEDIA_FILE_DESTROYED, MEDIA_TICKET_IDLE_MS, MEDIA_TICKET_LIFETIME_MS, type MediaTicketResponse } from "@ao/shared";
import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { ApiClientError, SERVICE_NO_ANSWER } from "../api/client";
import { FIRST_READ_TIMEOUT_MS, isNoAnswerInTime, readWithin } from "../api/firstRead";
import { errorText, isProjectLocked } from "../api/library";
import type { TranscriptApi } from "../api/transcripts";

export interface PlayerControl {
  /** Moves playback to `seconds` (playing stays playing, paused stays paused). */
  seek(seconds: number): void;
}

export interface MediaTicketPlayerProps {
  api: Pick<TranscriptApi, "ticket" | "revokeTicket" | "mediaUrl">;
  projectId: string;
  sourceId: string;
  /** `kind` ("audio" / "video") chooses the element when the recorded type is missing. */
  asset: { id: string; mime: string; kind?: string };
  /** Accessible name of the player. */
  label: string;
  /** The playback position, as the element reports it. */
  onTime?: (seconds: number) => void;
  /** The service said the project is locked. */
  onLocked?: () => void;
  control?: MutableRefObject<PlayerControl | null>;
}

/** Renewals allowed in a row without real progress. */
export const MAX_RENEWALS_WITHOUT_PROGRESS = 2;
/** How far (seconds) playback must move beyond the failure for it to count as progress. */
export const RENEWAL_PROGRESS_S = 3;
/**
 * Failures this close (seconds) count as the same place: a place that fails this many times
 * (MAX_RENEWALS_WITHOUT_PROGRESS) ends in the plain message, however much was played elsewhere.
 */
export const SAME_PLACE_S = 2;
/** A reported time this close to a resume target means the resume seek has landed. */
const SEEK_TOLERANCE_S = 1;

/**
 * A resume in progress: where to seek, whether to play, whether its seek was issued, whether the new
 * `src` was set (R362 f: before it, the element's events are the researcher's), and whether the
 * researcher pressed play after it (a pause after that is theirs too).
 */
interface Pending {
  at: number;
  play: boolean;
  seekIssued: boolean;
  srcSet: boolean;
  playedSince: boolean;
}

type Phase = { kind: "loading" } | { kind: "ready" } | { kind: "renewing" } | { kind: "failed"; message: string; retry: boolean };

const isVideo = (asset: { mime: string; kind?: string }) => /^video\//i.test(asset.mime) || (!/^audio\//i.test(asset.mime) && asset.kind === "video");

/**
 * What the app says of a source whose recording was destroyed (the transcript viewer shows it when
 * it opens one): the player says it too when the app destroys the recording while it plays (R467 M3).
 */
export const NO_RECORDING_SENTENCE = "This source has no recording to play. Its transcript is shown below.";

/** How long a renewal waits for the ended ticket's revoke to answer before it goes on without its code (R467 M4). */
export const REVOKE_WAIT_MS = 10_000;

const RETRY = "Try the recording again";

/**
 * FR-782: how long a load may go without a sign of life before it is treated as failed. The app's own limit for the
 * service on this machine not answering in time (FIRST_READ_TIMEOUT_MS, FR-750): the recording is read from the same
 * service, and the limit runs from the last sign of life, not from the start, so a long recording from a slow disk
 * still loads.
 */
export const MEDIA_LOAD_QUIET_MS = FIRST_READ_TIMEOUT_MS;
/** HTMLMediaElement.HAVE_METADATA: the element knows the recording's length and can be played or sought. */
const HAVE_METADATA = 1;
/** The element's reports that a load is ready: its limit ends. */
const READY_EVENTS = ["loadedmetadata", "loadeddata", "canplay"] as const;

/** How far the element has buffered (the end of its last buffered range), 0 when it has nothing or cannot say. */
function bufferedEnd(el: HTMLMediaElement): number {
  try {
    const b = el.buffered;
    return b && b.length > 0 ? b.end(b.length - 1) : 0;
  } catch {
    return 0;
  }
}

/**
 * How long the service lets this ticket go unused before it ends (R135 2), from its answer:
 * `expiresAt` is its issue time plus MEDIA_TICKET_LIFETIME_MS, `idleExpiresAt` its first idle end.
 * The shared constant when the answer does not say, or says less than it (R481 c): a shorter one would
 * make young failures look like expiries and renewal would never end; a longer one is more cautious.
 */
function idleLifetime(t: Partial<MediaTicketResponse>): number {
  const ms = Date.parse(t.idleExpiresAt ?? "") - (Date.parse(t.expiresAt ?? "") - MEDIA_TICKET_LIFETIME_MS);
  return Number.isFinite(ms) && ms >= MEDIA_TICKET_IDLE_MS ? ms : MEDIA_TICKET_IDLE_MS;
}
/**
 * The service found the file not as the app stored it (FR-218, FR-219): it cannot tell who or what
 * changed it, so the sentence asserts no one's act (R462 a). The player's one sentence for it.
 */
export const MEDIA_FILE_CHANGED_SENTENCE =
  "The recording stopped: its file is no longer as the app stored it — it was changed outside the app, or it is damaged — so it cannot be played from here. Check the verification report.";

function refusal(err: unknown, renewing: boolean): string {
  if (isProjectLocked(err)) return renewing ? "The project was locked, so the recording stopped. Unlock the project to play it again." : "The recording cannot be played while the project is locked.";
  if (err instanceof ApiClientError && err.code === "RATE_LIMITED") {
    return `${renewing ? "The recording stopped" : "The recording could not be opened"}: too many recordings are open at once. Close another recording, then choose ${RETRY}.`;
  }
  // R716 I1: a ticket request given up at its limit says that alone, never "could not be reached" before it (R586 M5).
  if (isNoAnswerInTime(err)) return `${renewing ? "The recording stopped and could not be started again." : "The recording could not be opened."} ${SERVICE_NO_ANSWER}`;
  return renewing
    ? `The recording stopped and could not be started again. ${errorText(err, "The library service did not answer.")}`
    : `The recording could not be opened. ${errorText(err, "The library service did not answer.")}`;
}

/**
 * The given-up sentence. In a narrow window at a large text size it may scroll inside its paragraph, which a WebKit
 * keyboard cannot reach: while it does (and only then) it is a tab stop, as the reader's page scroller is (FR-782,
 * R716 M3). Measured when shown and whenever its box or the player's words change size.
 */
function GivenUpSentence({ children }: { children: string }) {
  const ref = useRef<HTMLParagraphElement | null>(null);
  const [scrolls, setScrolls] = useState(false);
  useEffect(() => {
    const p = ref.current;
    if (!p) return;
    const measure = () => setScrolls(p.scrollHeight > p.clientHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(p);
    if (p.parentElement) ro.observe(p.parentElement);
    return () => ro.disconnect();
  }, [children]);
  return (
    <p ref={ref} className="ao-error" role="alert" {...(scrolls ? { tabIndex: 0 } : {})}>
      {children}
    </p>
  );
}

export function MediaTicketPlayer({ api, projectId, sourceId, asset, label, onTime, onLocked, control }: MediaTicketPlayerProps) {
  const elRef = useRef<HTMLMediaElement | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const apiRef = useRef(api);
  apiRef.current = api;
  const timeRef = useRef(onTime);
  timeRef.current = onTime;
  const lockedRef = useRef(onLocked);
  lockedRef.current = onLocked;
  const retryRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    const api = apiRef.current;
    let live = true;
    /** The ticket address in use (a secret: kept here only, to revoke it). */
    let ticket: string | null = null;
    /**
     * The position the researcher is at, kept apart from what the element reports: when a new
     * `src` is set (or the element is emptied) a browser resets its position to 0 and fires
     * `timeupdate` before any seek. That 0 is never taken as the position (R143, review I1b).
     */
    let position = 0;
    let wantPlay = false;
    /**
     * A resume in progress after a new `src`: where to seek and whether to play. Until the seek has
     * completed (`seeked`, or a reported time at the target), the element's reported time is ignored.
     */
    let pending: Pending | null = null;
    /** Given up (or refused): the element's reports are ignored until Try again. */
    let halted = false;
    let stopped = { at: 0, play: false };
    /** Renewals since playback last made real progress, and where the last failure happened. */
    let renewals = 0;
    let failedAt = 0;
    /** Every failure position since the player opened (or Try again): a damaged place is bounded. */
    let failures: number[] = [];
    /**
     * When the ticket in use was received, and how long the service lets it go unused (FR-260, R467
     * I1). A failure of a ticket at least that old may be the ticket ending on its own: renewed
     * without counting as a strike. A new ticket is young, so this cannot loop.
     */
    let ticketAt = 0;
    let ticketIdleMs = MEDIA_TICKET_IDLE_MS;
    /** FR-782: the limit of the load in hand (none once it is ready, failed or let go), and how far it had buffered. */
    let quiet: ReturnType<typeof setTimeout> | undefined;
    let buffered = 0;
    /** R716 I1: cancels the ticket request still waited for (on close or a change of source). */
    const asking = new AbortController();

    const revoke = (path: string) => {
      void api.revokeTicket(path).catch(() => {});
    };

    const unwatch = () => {
      clearTimeout(quiet);
      quiet = undefined;
    };
    /**
     * FR-782: (re)starts the load's limit. When it passes, a load that has buffered more since the last look is still
     * alive and gets another; one that has its metadata is ready; any other has failed, as if the element said so.
     */
    const watch = () => {
      unwatch();
      quiet = setTimeout(() => {
        quiet = undefined;
        if (!live || halted || !ticket) return;
        if (el.readyState >= HAVE_METADATA) {
          onReady();
          return;
        }
        const now = bufferedEnd(el);
        if (now > buffered) {
          buffered = now;
          watch();
          return;
        }
        onError();
      }, MEDIA_LOAD_QUIET_MS);
    };
    /** The load in hand is ready: its limit ends and its words go (R716 M1). */
    const onReady = () => {
      unwatch();
      if (!live || halted || !ticket) return;
      setPhase((p) => (p.kind === "loading" || p.kind === "renewing" ? { kind: "ready" } : p));
    };
    /** A sign of life of the load in hand: its limit starts again. */
    const onLoading = () => {
      if (quiet === undefined) return;
      // What it buffered is counted now, so the limit runs from this sign of life and not one limit later (second look, N1).
      buffered = Math.max(buffered, bufferedEnd(el));
      watch();
    };

    /** Lets go of the ticket and stops the element reading. */
    const release = () => {
      unwatch();
      if (ticket) revoke(ticket);
      ticket = null;
      el.removeAttribute("src");
      try {
        el.load();
      } catch {
        /* nothing to stop */
      }
    };

    const halt = (phase: Phase) => {
      stopped = pending ? { at: pending.at, play: pending.play } : { at: position, play: wantPlay };
      pending = null;
      halted = true;
      release();
      setPhase(phase);
    };

    const attach = async (renewing: boolean) => {
      let answer: MediaTicketResponse;
      try {
        answer = await readWithin((signal) => api.ticket(projectId, sourceId, asset.id, { signal }), FIRST_READ_TIMEOUT_MS, asking.signal);
      } catch (err) {
        if (!live) return;
        if (isProjectLocked(err)) lockedRef.current?.();
        halt({ kind: "failed", message: refusal(err, renewing), retry: !isProjectLocked(err) });
        return;
      }
      const path = answer.path;
      if (!live || halted) {
        revoke(path);
        return;
      }
      let address: string;
      try {
        address = api.mediaUrl(path);
      } catch {
        revoke(path);
        halt({ kind: "failed", message: "The library service gave an address the player cannot use.", retry: true });
        return;
      }
      const old = ticket;
      ticket = path;
      if (old && old !== path) revoke(old);
      el.src = address;
      buffered = 0;
      watch();
      ticketAt = Date.now();
      ticketIdleMs = idleLifetime(answer);
      if (pending) pending.srcSet = true;
    };

    const onError = () => {
      if (!ticket || !live || halted) return;
      unwatch();
      const at = pending ? pending.at : position;
      const play = pending ? pending.play : wantPlay;
      const idleExpiry = Date.now() - ticketAt >= ticketIdleMs;
      if (idleExpiry) renewals = 0;
      const samePlace = idleExpiry ? 0 : failures.filter((f) => Math.abs(f - at) <= SAME_PLACE_S).length;
      if (!idleExpiry) failures.push(at);
      if (renewals >= MAX_RENEWALS_WITHOUT_PROGRESS || samePlace >= MAX_RENEWALS_WITHOUT_PROGRESS) {
        pending = { at, play, seekIssued: false, srcSet: false, playedSince: false };
        halt({ kind: "failed", message: `The recording could not be played: it stopped at the same place again. Its file may be damaged or in a format this app cannot play. You can choose ${RETRY}.`, retry: true });
        return;
      }
      renewals++;
      failedAt = at;
      position = at;
      pending = { at, play, seekIssued: false, srcSet: false, playedSince: false };
      setPhase({ kind: "renewing" });
      void renew();
    };
    /**
     * The ended ticket is let go first: its answer says whether the service found the file changed
     * outside the app (a code, FR-219). Then that is said at once; otherwise a new ticket is asked for.
     */
    const renew = async () => {
      const old = ticket;
      ticket = null;
      let ended: string | undefined;
      if (old) {
        // R467 M4: waited for no longer than REVOKE_WAIT_MS; no answer by then is no code.
        let timer: ReturnType<typeof setTimeout> | undefined;
        const limit = new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), REVOKE_WAIT_MS);
        });
        try {
          ended = (await Promise.race([api.revokeTicket(old), limit]))?.ended;
        } catch {
          /* not known: renewed as before */
        } finally {
          clearTimeout(timer);
        }
      }
      if (!live || halted) return;
      // R467 M5: trying again cannot help a changed or destroyed file, so no "Try again" is offered.
      if (ended === MEDIA_FILE_CHANGED) halt({ kind: "failed", message: MEDIA_FILE_CHANGED_SENTENCE, retry: false });
      else if (ended === MEDIA_FILE_DESTROYED) halt({ kind: "failed", message: NO_RECORDING_SENTENCE, retry: false });
      else await attach(true);
    };
    const onTimeUpdate = (e: Event) => {
      if (halted) return;
      if (pending) {
        // FR-259: `playing` after the resume seek was issued also ends the wait, so a seek that never
        // reports landing does not leave the player ignoring the element's time for good.
        const done = pending.seekIssued && (e.type === "seeked" || e.type === "playing" || Math.abs(el.currentTime - pending.at) < SEEK_TOLERANCE_S);
        if (!done) return;
        // R371 b: a pause or a play pressed after the metadata, before the seek landed, is what the next renewal resumes with.
        wantPlay = pending.play;
        pending = null;
      }
      position = el.currentTime;
      if (renewals > 0 && position >= failedAt + RENEWAL_PROGRESS_S) renewals = 0;
      timeRef.current?.(position);
    };
    const onPlay = () => {
      if (halted) return;
      if (!pending) wantPlay = true;
      else {
        // R362 f: a play pressed during a renewal still plays when it lands.
        pending.play = true;
        if (pending.srcSet) pending.playedSince = true;
      }
    };
    const onPause = () => {
      if (halted) return;
      if (!pending) wantPlay = false;
      // R362 f: a pause pressed during a renewal is kept: it ends paused. A browser pauses an element whose source
      // changes: after the new `src` that pause is not the researcher's, unless they pressed play since.
      else if (!pending.srcSet || pending.playedSince) pending.play = false;
    };
    const onSeeking = () => {
      if (halted) return;
      // R371 c: a seek's target is recorded when it is asked, so a ticket that ends before it lands resumes there.
      if (!pending) {
        position = el.currentTime;
        return;
      }
      // R362 f: a seek by the researcher while the new ticket is asked for: the renewal resumes there.
      if (pending.srcSet) return;
      pending.at = el.currentTime;
      position = pending.at;
      timeRef.current?.(position);
    };
    const onMetadata = () => {
      if (!pending || pending.seekIssued || !ticket || halted) return;
      pending.seekIssued = true;
      el.currentTime = pending.at;
      wantPlay = pending.play;
      if (pending.play) {
        const p = el.play() as Promise<void> | undefined;
        if (p && typeof p.catch === "function") p.catch(() => {});
      } else if (!el.paused) el.pause();
    };
    el.addEventListener("error", onError);
    el.addEventListener("timeupdate", onTimeUpdate);
    el.addEventListener("seeked", onTimeUpdate);
    el.addEventListener("playing", onTimeUpdate);
    el.addEventListener("play", onPlay);
    el.addEventListener("pause", onPause);
    el.addEventListener("seeking", onSeeking);
    el.addEventListener("loadedmetadata", onMetadata);
    el.addEventListener("progress", onLoading);
    for (const ready of READY_EVENTS) el.addEventListener(ready, onReady);
    setPhase({ kind: "loading" });
    void attach(false);

    retryRef.current = () => {
      if (!live) return;
      halted = false;
      renewals = 0;
      failures = [];
      position = stopped.at;
      pending = { at: stopped.at, play: stopped.play, seekIssued: false, srcSet: false, playedSince: false };
      setPhase({ kind: "loading" });
      void attach(false);
    };

    if (control) {
      control.current = {
        seek: (sec) => {
          position = sec;
          if (halted) stopped = { ...stopped, at: sec };
          else if (pending) {
            pending.at = sec;
            if (pending.seekIssued) el.currentTime = sec;
          } else el.currentTime = sec;
          timeRef.current?.(sec);
        },
      };
    }

    return () => {
      live = false;
      asking.abort();
      retryRef.current = null;
      el.removeEventListener("error", onError);
      el.removeEventListener("timeupdate", onTimeUpdate);
      el.removeEventListener("seeked", onTimeUpdate);
      el.removeEventListener("playing", onTimeUpdate);
      el.removeEventListener("play", onPlay);
      el.removeEventListener("pause", onPause);
      el.removeEventListener("seeking", onSeeking);
      el.removeEventListener("loadedmetadata", onMetadata);
      el.removeEventListener("progress", onLoading);
      for (const ready of READY_EVENTS) el.removeEventListener(ready, onReady);
      if (control) control.current = null;
      release();
    };
  }, [projectId, sourceId, asset.id, control]);

  const Element = isVideo(asset) ? "video" : "audio";
  // FR-775 (R696): the player takes the same room in every phase, so nothing below it moves while it opens, renews or
  // gives up. A video keeps a fixed shape and its words are laid over its top; an audio player keeps a strip below it
  // as tall as the longest of its words needs (TranscriptViewer.css).
  return (
    <div className={`ao-tx__player ao-tx__player--${Element}`}>
      <Element key={asset.id} ref={elRef as never} controls preload="metadata" aria-label={label} className="ao-tx__media" />
      <div className="ao-tx__player-note">
        {phase.kind === "loading" && (
          <p className="ao-muted" role="status">
            Opening the recording…
          </p>
        )}
        {phase.kind === "renewing" && (
          <p className="ao-muted" role="status">
            Reconnecting the recording…
          </p>
        )}
        {phase.kind === "failed" && (
          <div className="ao-row">
            <GivenUpSentence>{phase.message}</GivenUpSentence>
            {phase.retry && (
              <button type="button" onClick={() => retryRef.current?.()}>
                {RETRY}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
