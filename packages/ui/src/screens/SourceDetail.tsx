/**
 * One source: its details, files and a citation panel. "Edit details" changes the title, date and
 * publisher through the governed PATCH route (other title variants are kept); it is off while the
 * library is read-only. Archived HTML snapshots are never rendered here: captured HTML is shown
 * only through SnapshotFrame (R101).
 *
 * Task 34d: a verification badge beside each checked field (its evidence and Confirm in a popover;
 * R37–R40), **Recheck** for the source, the source's pictures (screenshots, image viewing copies)
 * read with the token and shown as blob URLs that are revoked when no longer shown (R135 1), its
 * viewing copies and text recognition that failed or are still waiting, with their plain reasons
 * and a retry (R84), and Task 34c's link to the transcript viewer (a transcript or a recording). Badges come only
 * from the record's field checks: a cleared review item does not make them say "confirmed by you"
 * (R137). Every answer is dropped when the source changed, the screen closed or the project locked
 * in the meantime.
 *
 * Task F18b (R340 e, R330 b): a file got by Find and acquire says, under its line, how it was got — where from (a free
 * copy and the service that found it, as the Search sources screen names it; or through the researcher's library), when
 * it was fetched ("Fetched on <date>.", R342 g: the record's time is the fetch's, not when the file was used), and what
 * the app's check had said when the researcher used it — from the file's own `acquired` record. The host is parsed
 * from the recorded address (never taken as given); every part from the record is shown through UserText. A file
 * without such a record shows nothing new.
 */
import { HELD_FILE_WHY_TEXT } from "@ao/shared";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { FIRST_READ_TIMEOUT_MS, isUnreachable, readWithin } from "../api/firstRead";
import { errorText, isProjectLocked, type Asset, type Creator, type LibraryApi, type SourcePatch } from "../api/library";
import { isShowablePicture, type FieldReview, type PendingJob, type VerifiedSource } from "../api/verification";
import { AvailabilityMark, availabilityText } from "../components/AvailabilityMark";
import { CitePanel } from "../components/CitePanel";
import { SourceToolNotice } from "../components/MissingToolNotice";
import { typeLabel } from "../components/SourceTable";
import { SavedComments } from "../components/SavedComments";
import { ReaderLink } from "../components/ReaderLink";
import { WatchOrigin } from "../components/WatchOrigin";
import { TranscriptLink } from "../components/TranscriptLink";
import { usePageRead } from "../components/PageReads";
import { TryAgain } from "../components/TryAgain";
import { UserText } from "../components/UserText";
import { WorkingCopyNotice } from "../components/WorkingCopyNotice";
import { FieldCheck } from "../components/VerificationBadge";
import { valueText } from "../components/FieldEvidencePopover";
import "../components/library.css";
import "../components/verification.css";
import { COPY_NAME } from "./SearchSources";

export interface SourceDetailProps {
  api: Pick<LibraryApi, "sources" | "citations" | "verification" | "watchedFolders">;
  projectId: string;
  sourceId: string;
  readOnly: boolean;
  /** The project's helper jobs keep their unencrypted copies in the private folder of this computer (decision 38 b). */
  privateCopies?: boolean;
  onClose: () => void;
  onChanged?: () => void;
  /** The service said the project is locked (R114 I4): the shell shows UnlockProject. */
  onLocked?: () => void;
  /** Changing it reads the source again (a project-wide recheck finished, R99). */
  refreshKey?: number;
  openComments?: boolean;
  /** Changes for each explicit visit through a saved link, even when this source is already open. */
  focusOnOpen?: number;
  /** Changes on each library state frame. Null while the host cannot attest access. */
  commentAccess?: string | number | null;
  /** FR-853: changing it (the person clicked this source's title again) reads the source again, unless "Edit details" is open. */
  readAgain?: number;
  /** How long to wait between reads of the record after "Try again" (tests shorten it). */
  retryPollMs?: number;
  /** FR-756: how long a read of the record is waited for before it is given up (smaller in tests). */
  firstReadMs?: number;
}

const IDENTIFIER_LABELS: Record<string, string> = { doi: "DOI", isbn: "ISBN", issn: "ISSN", pmid: "PubMed ID", pmcid: "PubMed Central ID", arxiv: "arXiv", url: "Web address" };

export function creatorName(c: Creator): string {
  if (typeof c.literal === "string" && c.literal) return c.literal;
  return [c.family, c.given].filter((x): x is string => typeof x === "string" && x !== "").join(", ");
}

const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).at(-1) ?? p;
const message = (err: unknown, fallback: string) => errorText(err, fallback);
/** The field names the verification report uses (packages/core/src/verify/checks.ts FIELD_LABELS), copied so no checking code reaches the bundle. */
export const FIELD_LABELS: Record<string, string> = {
  "/title": "Title",
  "/creators": "Creators",
  "/issued": "Publication date",
  "/container": "Container (journal or site name)",
  "/publisher": "Publisher",
  "/volume": "Volume",
  "/issue": "Issue",
  "/page": "Pages",
  "/edition": "Edition",
  "/numberOfPages": "Number of pages",
  "/publisherPlace": "Place of publication",
  "/collectionTitle": "Series",
  "/collectionNumber": "Number in series",
  "/genre": "Genre",
  "/medium": "Medium",
  "/number": "Number",
  "/identifiers/platformPostId": "Post ID",
  "/identifiers/url": "Link",
  "/identifiers/doi": "DOI",
  "/identifiers/isbn": "ISBN",
};
const fieldLabel = (pointer: string) => FIELD_LABELS[pointer] ?? pointer.replace(/^\//, "").replace(/\//g, " ");

/** The date form this screen already uses (the availability mark's): "Nov 14, 2026". */
const ACQUIRED_DATE = new Intl.DateTimeFormat("en", { dateStyle: "medium" });
/** The check's doubts a record may name (`AcquiredFrom.check.why`): each in the review queue's own words. */
const DOUBTS: ReadonlySet<string> = new Set(["other-doi", "title-absent", "no-text", "other-version", "other-kind"]);

/** Words with the parts that come from the record marked: those are shown through UserText. */
type AcquiredWords = Array<string | { user: string }>;

/**
 * How a file was got, in words (R340 e), from its `acquired` record read defensively; undefined for a file without one.
 * `<host>` is parsed from the recorded address, never taken from anything else in the record. A free copy fetched in
 * the app's own window (`via` "sign-in-window", R347 c) says where the window was opened, never "A free copy from". A
 * file got through the library in the researcher's own browser (`library_access` with `via` "browser-extension", R348 g)
 * says so, with the host of the tab it was sent from.
 */
export function acquiredWords(a: Asset): AcquiredWords | undefined {
  const r: unknown = a.acquired;
  if (!r || typeof r !== "object" || Array.isArray(r)) return undefined;
  const { method, via, service, address, at, check } = r as Record<string, unknown>;
  let host: string | undefined;
  try {
    const u = new URL(typeof address === "string" ? address : "");
    if ((u.protocol === "https:" || u.protocol === "http:") && u.host) host = u.host;
  } catch {
    host = undefined;
  }
  const out: AcquiredWords = [];
  if (method === "free_copy" && via === "sign-in-window") {
    // R347 c: a link opened in the app's own window — the host it was opened at, which need not have served the file.
    out.push(...(host ? ["Fetched in the app's own window, opened at ", { user: host }, "."] : ["Fetched in the app's own window."]));
  } else if (method === "free_copy") {
    const svc = typeof service === "string" && Object.hasOwn(COPY_NAME, service) ? COPY_NAME[service as keyof typeof COPY_NAME] : undefined;
    out.push("A free copy");
    if (host) out.push(" from ", { user: host });
    if (svc) out.push(", found through ", svc);
    out.push(".");
  } else if (method === "library_access" && via === "browser-extension") {
    // R348 g: sent by the paired extension from the researcher's own browser — the host is the tab's, as recorded.
    out.push(...(host ? ["Got through your library in your own browser, sent from ", { user: host }, "."] : ["Got through your library in your own browser."]));
  } else if (method === "library_access") {
    out.push(...(host ? ["Fetched through your library (", { user: host }, ")."] : ["Fetched through your library."]));
  } else out.push("Got through Find and acquire.");
  const when = typeof at === "string" ? new Date(at) : undefined;
  if (when && !Number.isNaN(when.getTime())) out.push(" Fetched on ", { user: ACQUIRED_DATE.format(when) }, ".");
  const c = check && typeof check === "object" ? (check as Record<string, unknown>) : undefined;
  if (c?.result === "match") out.push(" The app's check had said it looked like the right file.");
  else if (c?.result === "accepted-after-mismatch" && typeof c.why === "string" && DOUBTS.has(c.why))
    out.push(` You used it although the app's check had a doubt: ${HELD_FILE_WHY_TEXT[c.why as keyof typeof HELD_FILE_WHY_TEXT]}`);
  return out;
}

function AcquiredLine({ asset }: { asset: Asset }) {
  const words = acquiredWords(asset);
  if (!words) return null;
  return (
    <p className="ao-muted ao-source__acquired">
      {words.map((w, i) => (typeof w === "string" ? <span key={i}>{w}</span> : <UserText key={i}>{w.user}</UserText>))}
    </p>
  );
}

// FR-846 A: a file whose raw data was destroyed keeps its record; its line says so, without the size of a file that is gone.
function destroyedWords(asset: Asset): string | undefined {
  const { status, destroyedAt } = asset as { status?: unknown; destroyedAt?: unknown };
  if (status !== "destroyed") return undefined;
  const when = typeof destroyedAt === "string" ? new Date(destroyedAt) : undefined;
  const valid = when && !Number.isNaN(when.getTime());
  return `${asset.kind} · destroyed${valid ? ` on ${ACQUIRED_DATE.format(when)}` : ""}`;
}

/**
 * FR-846 C: a line is left out of the "Files" list only when its record says the file was destroyed AND holds
 * `hiddenFromListAt` (the researcher hid it). A file that still exists is always listed, whatever its record holds.
 */
function isHiddenLine(asset: Asset): boolean {
  const { status, hiddenFromListAt } = asset as { status?: unknown; hiddenFromListAt?: unknown };
  return status === "destroyed" && hiddenFromListAt !== undefined;
}

/**
 * FR-846 C: the file is drawn as a destroyed, listed line (the only line a right click opens the menu on). The list
 * draws the menu by it, and a record shown closes the menu by it (R29-H M1), so the two cannot drift apart.
 */
function isListedDestroyedLine(asset: Asset | undefined): boolean {
  return asset !== undefined && (asset as { status?: unknown }).status === "destroyed" && !isHiddenLine(asset);
}

/** The destroyed file whose menu is open, where the focus was before the right click, and where on the line the click was. */
type LineMenu = { assetId: string; back: HTMLElement | null; at: { x: number; y: number } };

/** The focus is lost: no element has it, the page's body has it, its element has left the page, or it is a disabled control. */
function focusIsLost(): boolean {
  const el = document.activeElement;
  return !el || el === document.body || !el.isConnected || el.matches(":disabled");
}

/**
 * R29-H M4: gives the focus back to `back` (where it was at the right click); when that cannot take it (there is none,
 * it has left the page, or it is disabled), to the "Files" heading, never to the page's body.
 */
function giveFocusBack(back: HTMLElement | null, heading: HTMLElement | null) {
  const takes = back !== null && back !== document.body && back.isConnected && !back.matches(":disabled");
  if (takes) back.focus();
  if (!takes || document.activeElement !== back) heading?.focus();
}

/** The one muted line under the list while destroyed files' lines are hidden (the owner's words). */
const notListedWords = (n: number) => (n === 1 ? "1 destroyed file is not listed." : `${n} destroyed files are not listed.`);

/**
 * FR-846 C: the small menu a right click opens on a destroyed file's line, built like the annotation colour menu. Its
 * name is the file's name on the line (`labelledBy`); its one item hides the line. It takes the focus when it opens (its
 * item, or itself when the item is disabled in a read-only library); Escape or Tab, or a press outside, closes it and
 * gives the focus back to where it was (`onClose`). It opens where the click was (`at`, from the line's left and top
 * edges), moved left where it would pass the line's right edge (FR-883 b).
 */
function FileLineMenu({ id, labelledBy, disabled, at, onHide, onClose }: { id: string; labelledBy: string; disabled: boolean; at: LineMenu["at"]; onHide(): void; onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [left, setLeft] = useState(at.x);
  useLayoutEffect(() => {
    const menu = ref.current;
    const line = menu?.parentElement;
    if (!menu || !line) return;
    setLeft(Math.max(0, Math.min(at.x, line.getBoundingClientRect().width - menu.getBoundingClientRect().width)));
  }, [at]);
  useEffect(() => {
    const item = ref.current?.querySelector<HTMLButtonElement>('[role="menuitem"]');
    if (item && !item.disabled) item.focus();
    else ref.current?.focus();
    // Only when it opens.
  }, []);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onDown = (ev: MouseEvent) => {
      if (!(ev.target instanceof Node) || ref.current?.contains(ev.target)) return;
      // A press on something that takes the focus keeps it there; anywhere else the focus goes back where it was. A part
      // that only the app puts the focus on (tabindex -1, as the screen's main part) counts as anywhere else (FR-883 a), but
      // not a row of the collection tree, of which only the current one has tabindex 0.
      const takesFocus = ev.target instanceof Element && ev.target.closest('button, a[href], input, select, textarea, [role="treeitem"], [tabindex]:not([tabindex="-1"])');
      if (!takesFocus) ev.preventDefault();
      close.current();
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);
  const onKey = (ev: KeyboardEvent<HTMLDivElement>) => {
    if (ev.key === "Escape" || ev.key === "Tab") {
      ev.preventDefault();
      ev.stopPropagation();
      onClose();
    } else if (ev.key === "Enter" || ev.key === " ") ev.stopPropagation();
  };
  return (
    <div ref={ref} id={id} role="menu" aria-labelledby={labelledBy} tabIndex={-1} className="ao-file-menu" style={{ left, top: at.y }} onKeyDown={onKey}>
      <button type="button" role="menuitem" tabIndex={-1} disabled={disabled} onClick={onHide}>
        Hide from this list
      </button>
    </div>
  );
}

function formatBytes(n: number | undefined): string {
  if (n === undefined) return "";
  if (n < 1024) return `${n} bytes`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** The value a JSON pointer names in the source ("/identifiers/doi"). */
function valueAt(src: Record<string, unknown>, pointer: string): unknown {
  let cur: unknown = src;
  for (const part of pointer.split("/").slice(1)) {
    if (!cur || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part.replace(/~1/g, "/").replace(/~0/g, "~")];
  }
  return cur;
}

const PICTURE_LABELS: Record<string, string> = { proxy: "Viewing copy", screenshot: "Page screenshot", thumbnail: "Thumbnail" };

/**
 * The pictures to show: stored raster pictures a browser can display (R135 1), except an original
 * that has a viewing copy (the copy is what may be shown under the project's location rule).
 */
function picturesOf(assets: Asset[]): Asset[] {
  const live = assets.filter((a) => a.status !== "destroyed");
  const copied = new Set(
    live.filter((a) => a.role === "derived" && isShowablePicture(a.mime)).flatMap((a) => ((a.derivation as { parents?: unknown } | undefined)?.parents as string[] | undefined) ?? []),
  );
  return live.filter((a) => isShowablePicture(a.mime) && !(a.role === "original" && copied.has(a.id)));
}

/** What a failed job's code means, in plain words (packages/library/src/import/proxies.ts and the media worker). */
const JOB_REASONS: Record<string, string> = {
  LOCATION_MISMATCH: "it still carried a location the project's rules do not allow, so it was discarded",
  POLICY_DENIED: "the project's rules did not allow it to be stored",
  NOT_DECRYPTABLE: "the stored file could not be decrypted to make it",
  INPUT_NOT_DECRYPTABLE: "the stored file could not be decrypted to make it",
  ENCRYPTION_REQUIRED: "the project requires encryption and the copy could not be encrypted",
  ORIGINAL_GONE: "the original file is no longer there",
  NO_OUTPUT: "the media helper produced no file",
  FFMPEG_FAILED: "the video tool could not convert the file",
  INPUT_NOT_FOUND: "the media helper could not find the stored file",
  CANCELLED: "it was cancelled",
  NO_TEXT: "the file has no text that could be recognised",
  FAILED: "the media helper could not finish it",
  RULE_CHANGED: "the project's location rule changed, so it is made again under the new rule",
};
const jobReason = (code: string) => JOB_REASONS[code] ?? "the media helper could not finish it";

type Picture = { url: string } | { error: string };

type RetryState = { state: "idle"; error?: string } | { state: "running" } | { state: "started"; before: Record<string, string>; reads: number };
/** Reads of the record after "Try again" before the screen stops following the work. */
const RETRY_READS = 60;

export function SourceDetail({ api, openComments, focusOnOpen, commentAccess = 0, projectId, sourceId, readOnly, privateCopies = false, onClose, onChanged, onLocked, refreshKey = 0, readAgain = 0, retryPollMs = 2000, firstReadMs = FIRST_READ_TIMEOUT_MS }: SourceDetailProps) {
  const [file, setFile] = useState<VerifiedSource | undefined>();
  const [error, setError] = useState<string | undefined>();
  /** FR-756: the record's last read got no answer (none in time, or none at all): its sentence, with "Try again". */
  const [unanswered, setUnanswered] = useState<string | undefined>();
  /** "Try again" moves it on; `recordOut`: a read of the record is in the air (it may never settle). */
  const [tries, setTries] = useState(0);
  const recordOut = useRef(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focusOnOpen) closeRef.current?.focus();
  }, [focusOnOpen, sourceId]);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ title: "", issued: "", publisher: "" });
  /** FR-997: what the form was filled with when it was opened (the record on screen may change under the open form). */
  const filled = useRef<Partial<typeof draft>>(draft);
  const [saving, setSaving] = useState(false);
  const [rechecking, setRechecking] = useState(false);
  const [recheckNote, setRecheckNote] = useState<string | undefined>();
  const [pictures, setPictures] = useState<Record<string, Picture>>({});
  const [retry, setRetry] = useState<RetryState>({ state: "idle" });
  /** Bumped when a file was added to this source from its watched folder: the record is read again (R239 a). */
  const [reloads, setReloads] = useState(0);
  // During a refresh the old record can still be on screen. Its comments must be
  // gone immediately, even if the next record never arrives.
  const requestedRecord = useMemo(() => ({}), [projectId, sourceId, refreshKey, reloads, tries, firstReadMs]);
  const [confirmedRecord, setConfirmedRecord] = useState<object>();
  const [recordVersion, setRecordVersion] = useState(0);
  const id = useId();
  /** FR-853: a click on the title of the open source reads it again, but never while the form holds typed words. */
  const editingRef = useRef(editing);
  editingRef.current = editing;
  // Hide belongs to this selection. The comments panel itself unmounts while
  // the record refreshes or access is unknown, so it cannot remember dismissal.
  const commentSelection = JSON.stringify([projectId, sourceId, readAgain, !!openComments]);
  const [dismissedHit, setDismissedHit] = useState<string>();
  if (dismissedHit !== undefined && dismissedHit !== commentSelection) setDismissedHit(undefined);

  const readAgainSeen = useRef(readAgain);
  useEffect(() => {
    if (readAgainSeen.current === readAgain) return;
    readAgainSeen.current = readAgain;
    if (!editingRef.current) setReloads((n) => n + 1);
  }, [readAgain]);

  // Read again only when the source changes (not when the parent re-renders with a new api object).
  const apiRef = useRef(api);
  apiRef.current = api;
  const lockedRef = useRef(onLocked);
  lockedRef.current = () => {
    setConfirmedRecord(undefined);
    onLocked?.();
  };
  const changedRef = useRef(onChanged);
  changedRef.current = onChanged;

  /** Moves on whenever the source shown changes or the screen closes: older answers are dropped. */
  const gen = useRef(0);
  const shown = useRef("");
  /** The project and source the record in `file` was read for. */
  const fileFor = useRef("");
  const showFile = (f: VerifiedSource) => {
    fileFor.current = shown.current;
    setFile(f);
    setRecordVersion(n => n + 1);
    // R29-H M1: every path that shows a record passes here.
    menuFollowsRecord(f);
  };
  /**
   * FR-873: the answer of a change outranks every read asked before it: such a read may hold the record from before the
   * change, however late it answers. `changes` counts the changes' answers shown; a read notes it when it is sent, and
   * is not drawn once it has moved on.
   */
  const changes = useRef(0);
  /**
   * FR-1149 (2): the page's read and the "Try again" follow-up's can be out together. Each read of the record takes a
   * number when it is sent; the answer of one sent before the read last drawn is not drawn.
   */
  const readsSent = useRef(0);
  const readDrawn = useRef(0);
  const showRead = (n: number, f: VerifiedSource) => {
    if (n < readDrawn.current) return;
    readDrawn.current = n;
    showFile(f);
  };
  /**
   * FR-1149 (3): two changes can be out together ("Recheck" and a confirmed field), and each answers with the whole
   * record. Each change takes a number when it is sent. An answer that comes after the answer of a change sent later is
   * not drawn: which of the two the service made last cannot be told from here, so the record is read again instead.
   */
  const changesSent = useRef(0);
  const changeDrawn = useRef(0);
  /**
   * Shows a change's answer (`n`: its number, taken as it was sent). A read of the page still out is replaced by a new
   * one (the saved comments wait for it). An answer overtaken by a later change's still outranks the reads sent before it.
   */
  const showChange = (n: number, f: VerifiedSource) => {
    changes.current++;
    if (n < changeDrawn.current) return setReloads((r) => r + 1);
    changeDrawn.current = n;
    showFile(f);
    if (recordOut.current) setReloads((n) => n + 1);
  };
  useEffect(
    () => () => {
      gen.current++;
    },
    [],
  );

  /** A failure: PROJECT_LOCKED returns to unlocking; the plain-words message otherwise. */
  const failed = useCallback((err: unknown, fallback: string): string => {
    if (isProjectLocked(err)) lockedRef.current?.();
    return message(err, fallback);
  }, []);

  useEffect(() => {
    const api = apiRef.current;
    const key = `${projectId}\n${sourceId}`;
    if (shown.current !== key) {
      shown.current = key;
      gen.current++;
      setFile(undefined);
      setError(undefined);
      setUnanswered(undefined);
      setEditing(false);
      setRechecking(false);
      setRecheckNote(undefined);
      setRetry({ state: "idle" });
      // R29-H H-1: a hide or List again still out belongs to the source before; its end (dropped by `gen`) clears nothing.
      setRowsBusy(false);
      // R29-H H-2: a line's menu belongs to the source it was opened on.
      putLineMenu(undefined);
    }
    const g = gen.current;
    const c = changes.current;
    const n = ++readsSent.current;
    let live = true;
    // FR-756: given up after `firstReadMs` (its request cancelled), and cancelled when the panel is closed.
    const ac = new AbortController();
    recordOut.current = true;
    readWithin((signal) => api.sources.get(projectId, sourceId, { signal }), firstReadMs, ac.signal)
      .then((f) => {
        if (!live || g !== gen.current || c !== changes.current) return;
        recordOut.current = false;
        setUnanswered(undefined);
        setConfirmedRecord(requestedRecord);
        showRead(n, f as VerifiedSource);
      })
      .catch((err: unknown) => {
        if (!live || g !== gen.current || c !== changes.current) return;
        recordOut.current = false;
        // No answer: its own sentence alone, with "Try again"; an answer the panel handles as before. R623 (Minor 1): the
        // alert of the read before (a refusal) is replaced when this read settles, as a failure replaced it before.
        if (isUnreachable(err)) {
          setError(undefined);
          setUnanswered((err as Error).message);
          return;
        }
        setUnanswered(undefined);
        setError(failed(err, "This source could not be read."));
      });
    return () => {
      live = false;
      recordOut.current = false;
      ac.abort();
    };
  }, [requestedRecord, failed]);
  // R605 I2: inside a page that says one sentence (the library screen), the panel yields its own.
  const { yields, retryAll, handFocus } = usePageRead("source", {
    sentence: unanswered,
    out: () => recordOut.current,
    retry: () => {
      setUnanswered(undefined);
      setTries((n) => n + 1);
    },
  });

  const src = file?.source;
  const variants = src?.title?.variants ?? [];
  const title = variants[0]?.value ?? "";

  // ---- pictures: fetched with the token, shown as blob URLs, revoked when no longer shown (R135 1) ----
  const pics = useMemo(() => {
    if (!file) return [];
    const pictures = picturesOf(file.assets);
    const { provenance } = file.source;
    if (provenance && typeof provenance === "object" && "captureMethod" in provenance && provenance.captureMethod === "page_fetch") {
      pictures.sort((a, b) => Number(b.kind === "screenshot") - Number(a.kind === "screenshot"));
    }
    return pictures;
  }, [file]);
  const picKey = pics.map((a) => a.id).join("\n");
  // The source the record on screen belongs to: just after a source change the old record is still
  // shown for a moment, and its pictures must not be asked for under the new source (review F6).
  const loadedFor = file ? fileFor.current : "";
  const current = `${projectId}\n${sourceId}`;
  useEffect(() => {
    setPictures({});
    if (!picKey || loadedFor !== current) return;
    const api = apiRef.current;
    const ac = new AbortController();
    const urls: string[] = [];
    let live = true;
    let lockedSaid = false;
    for (const aid of picKey.split("\n")) {
      api.verification
        .picture(projectId, sourceId, aid, { signal: ac.signal })
        .then((blob) => {
          if (!live) return;
          const u = URL.createObjectURL(blob);
          urls.push(u);
          setPictures((p) => ({ ...p, [aid]: { url: u } }));
        })
        .catch((err: unknown) => {
          if (!live) return;
          // A locked project is reported once, not once per picture (review F8).
          if (isProjectLocked(err) && !lockedSaid) {
            lockedSaid = true;
            lockedRef.current?.();
          }
          const text = message(err, "The library service did not send it.");
          setPictures((p) => ({ ...p, [aid]: { error: text } }));
        });
    }
    return () => {
      live = false;
      ac.abort();
      for (const u of urls) URL.revokeObjectURL(u);
    };
    // projectId and sourceId are in `current`, which must equal `loadedFor` for anything to be read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedFor, current, picKey]);

  // ---- verification ----
  // The field just confirmed: its badge may move to another row and mount anew (a missing field
  // gets its own row), so focus is put on it by field once the new record is on screen (R145, re-review N1).
  const refocus = useRef<string | undefined>(undefined);
  const confirm = async (field: string, value: unknown) => {
    const g = gen.current;
    const n = ++changesSent.current;
    try {
      const f = await api.verification.confirmField(projectId, sourceId, field, value);
      if (g !== gen.current) return;
      refocus.current = field;
      showChange(n, f as VerifiedSource);
      onChanged?.();
    } catch (err) {
      throw new Error(failed(err, "The library service did not answer."));
    }
  };

  useEffect(() => {
    const field = refocus.current;
    if (!field) return;
    refocus.current = undefined;
    const target = [...document.querySelectorAll<HTMLElement>("button.ao-verify[data-field]")].find((b) => b.dataset.field === field);
    if (target && document.activeElement !== target) target.focus();
  }, [file]);

  const recheck = async () => {
    if (rechecking || readOnly) return;
    const g = gen.current;
    const n = ++changesSent.current;
    setRechecking(true);
    setRecheckNote(undefined);
    setError(undefined);
    try {
      const f = await api.verification.recheckSource(projectId, sourceId);
      if (g !== gen.current) return;
      showChange(n, f as VerifiedSource);
      setRecheckNote("Rechecked. The badges show the result.");
      onChanged?.();
    } catch (err) {
      if (g !== gen.current) return;
      setError(failed(err, "The source could not be rechecked."));
    } finally {
      if (g === gen.current) setRechecking(false);
    }
  };

  // ---- background work: failed or waiting viewing copies and text recognition (R84) ----
  const jobs = useMemo(() => {
    const name = (aid: string) => {
      const a = file?.assets.find((x) => x.id === aid);
      return a ? baseName(a.path) : "a file";
    };
    return [
      ...(file?.pendingProxies ?? []).map((j) => ({ job: j, what: "viewing copy" as const, name: name(j.assetId) })),
      ...(file?.pendingOcr ?? []).map((j) => ({ job: j, what: "text recognition" as const, name: name(j.assetId) })),
    ];
  }, [file]);
  const anyFailed = jobs.some((j) => j.job.failed);

  /**
   * "Try again": the service answers before it has cleared the failures (`/jobs/retry` runs in the
   * background), so the record is read again until every retried job has settled — gone (done),
   * or failed anew (a different failure time) — or the reads run out. Answers for another source
   * are dropped (gen).
   */
  const retryJobs = async () => {
    const g = gen.current;
    const before: Record<string, string> = {};
    for (const { job } of jobs) if (job.failed) before[job.id] = job.failed.at;
    setRetry({ state: "running" });
    try {
      await api.verification.retryJobs(projectId, sourceId);
      if (g !== gen.current) return;
      setRetry({ state: "started", before, reads: 0 });
    } catch (err) {
      if (g !== gen.current) return;
      setRetry({ state: "idle", error: failed(err, "The work could not be started again.") });
    }
  };

  const unsettled = retry.state === "started" && jobs.some(({ job }) => job.id in retry.before && (!job.failed || job.failed.at === retry.before[job.id]));
  useEffect(() => {
    if (retry.state !== "started") return;
    if (!unsettled || retry.reads >= RETRY_READS) {
      setRetry({ state: "idle" });
      return;
    }
    const g = gen.current;
    const t = setTimeout(
      () => {
        const c = changes.current;
        const n = ++readsSent.current;
        apiRef.current.sources
          .get(projectId, sourceId)
          .then((f) => {
            if (g !== gen.current) return;
            // FR-873: a change answered since: not drawn, but counted as a read, so that the follow-up goes on.
            if (c === changes.current) showRead(n, f as VerifiedSource);
            setRetry((r) => (r.state === "started" ? { ...r, reads: r.reads + 1 } : r));
          })
          .catch((err: unknown) => {
            if (g !== gen.current) return;
            // A locked project ends the follow-up and goes to unlock (re-review N4); other failures count as a read.
            if (isProjectLocked(err)) {
              setRetry({ state: "idle" });
              lockedRef.current?.();
              return;
            }
            setRetry((r) => (r.state === "started" ? { ...r, reads: r.reads + 1 } : r));
          });
      },
      retry.reads === 0 ? 0 : retryPollMs,
    );
    return () => clearTimeout(t);
  }, [retry, unsettled, projectId, sourceId, retryPollMs]);

  // ---- editing ----
  const startEdit = () => {
    const now = { title, issued: typeof src?.issued === "string" ? src.issued : "", publisher: typeof src?.publisher === "string" ? src.publisher : "" };
    filled.current = now;
    setDraft(now);
    setEditing(true);
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!src || readOnly) return;
    const patch: SourcePatch = {};
    // FR-997: the text the person gave a field; undefined where that is still what the form was filled with (the record
    // may hold a newer value by now, which stays), or what the record says already.
    const given = (field: keyof typeof draft, recorded: unknown): string | undefined => {
      const text = draft[field].trim();
      const before = filled.current[field];
      return draft[field] === before || text === before || text === recorded ? undefined : text;
    };
    const t = given("title", title);
    if (t) {
      const first = variants[0] ?? { kind: "original", value: "" };
      patch.title = { variants: [{ ...first, value: t }, ...variants.slice(1)] };
    }
    const issued = given("issued", src.issued ?? "");
    if (issued !== undefined) patch.issued = issued;
    const publisher = given("publisher", src.publisher ?? "");
    if (publisher !== undefined) patch.publisher = publisher;
    if (!Object.keys(patch).length) return setEditing(false);
    // A field once sent is the person's own from here on: should the answer be lost, the record may hold what was sent,
    // and the first text typed back is then a change like any other.
    filled.current = Object.fromEntries(Object.entries(filled.current).filter(([field]) => !(field in patch)));
    const g = gen.current;
    const n = ++changesSent.current;
    setSaving(true);
    setError(undefined);
    try {
      const f = await api.sources.update(projectId, sourceId, patch);
      if (g !== gen.current) return;
      showChange(n, f as VerifiedSource);
      setEditing(false);
      onChanged?.();
    } catch (err) {
      if (g !== gen.current) return;
      setError(failed(err, "The change could not be saved."));
    } finally {
      setSaving(false);
    }
  };

  // ---- FR-846 C: hiding a destroyed file's line (right click only), and "List again" ----
  /** The destroyed file whose menu is open, and where the focus was before the right click. */
  const [lineMenu, setLineMenu] = useState<LineMenu | undefined>();
  /** The menu as last put, read at once by a path that shows a record (R29-H M1), whichever render it started from. */
  const lineMenuNow = useRef<LineMenu | undefined>(undefined);
  const putLineMenu = (m: LineMenu | undefined) => {
    lineMenuNow.current = m;
    setLineMenu(m);
  };
  const [rowsBusy, setRowsBusy] = useState(false);
  const filesHeading = useRef<HTMLHeadingElement>(null);
  const menuId = `${id}-file-menu`;
  /**
   * Focus work that waits until the screen is redrawn (`drawn` moves on in the same update): `menuBack`, where a menu
   * that a record closed while it held the focus gives it back (R29-H M4); `headingIfLost`, the end of the panel's own
   * hide or List again, which puts the focus on the "Files" heading only if it is lost by then (R29-H F1).
   */
  const afterDraw = useRef<{ menuBack?: { back: HTMLElement | null }; headingIfLost?: boolean }>({});
  const [drawn, setDrawn] = useState(0);
  useEffect(() => {
    const todo = afterDraw.current;
    afterDraw.current = {};
    if (todo.menuBack && focusIsLost()) giveFocusBack(todo.menuBack.back, filesHeading.current);
    if (todo.headingIfLost && focusIsLost()) filesHeading.current?.focus();
  }, [drawn]);
  const headingIfLost = () => {
    afterDraw.current.headingIfLost = true;
    setDrawn((n) => n + 1);
  };
  /**
   * R29-H M1 to M4: a record shown keeps the menu while its file is still drawn as a destroyed, listed line (the same
   * element stays, with the focus), and closes it otherwise, so the line coming back later shows no menu. A menu that
   * held the focus gives it back as Escape does, once the screen is redrawn without it.
   */
  const menuFollowsRecord = (f: VerifiedSource) => {
    const m = lineMenuNow.current;
    if (!m || isListedDestroyedLine(f.assets.find((a) => a.id === m.assetId))) return;
    if (document.getElementById(menuId)?.contains(document.activeElement)) {
      afterDraw.current.menuBack = { back: m.back };
      setDrawn((n) => n + 1);
    }
    putLineMenu(undefined);
  };
  const openLineMenu = (ev: ReactMouseEvent<HTMLElement>, assetId: string) => {
    ev.preventDefault();
    // A right click on the open menu itself comes up to its line: the menu stays as it is.
    if (ev.target instanceof Node && document.getElementById(menuId)?.contains(ev.target)) return;
    const open = lineMenuNow.current;
    const back = open ? open.back : document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const line = ev.currentTarget.getBoundingClientRect();
    putLineMenu({ assetId, back, at: { x: ev.clientX - line.left, y: ev.clientY - line.top } });
  };
  /**
   * FR-883 (a): the press of a right click (or of a Mac's Control-click) on such a line moves no focus, so that the menu
   * still finds it where the person had it. The browser would put it on the nearest part that can hold it (the screen's
   * main part). The right click itself comes all the same.
   */
  const holdFocus = (ev: ReactMouseEvent<HTMLElement>) => {
    if (ev.button === 2 || (ev.button === 0 && ev.ctrlKey)) ev.preventDefault();
  };
  const closeLineMenu = () => {
    const back = lineMenuNow.current?.back ?? null;
    putLineMenu(undefined);
    giveFocusBack(back, filesHeading.current);
  };
  /**
   * A change of the lines (a hide, List again): the answer is the record; a refusal reads it again and says why. At
   * its end the focus goes to the "Files" heading only if it is lost once the screen is redrawn (the menu's item that
   * asked is gone, or List again left with the last hidden line); a field or control the person moved to keeps it
   * (R29-H F1). An older request's end (another source shown since) moves nothing.
   */
  const changeLines = async (call: () => Promise<unknown>) => {
    if (readOnly || rowsBusy) return;
    const g = gen.current;
    const n = ++changesSent.current;
    setRowsBusy(true);
    setError(undefined);
    try {
      const f = await call();
      if (g !== gen.current) return;
      showChange(n, f as VerifiedSource);
      headingIfLost();
      onChanged?.();
    } catch (err) {
      if (g !== gen.current) return;
      setError(failed(err, "The change could not be saved."));
      setReloads((n) => n + 1);
      headingIfLost();
    } finally {
      if (g === gen.current) setRowsBusy(false);
    }
  };
  const hideLine = (assetId: string) => {
    putLineMenu(undefined);
    void changeLines(() => api.sources.hideRow(projectId, sourceId, assetId));
  };
  const listAgain = () => void changeLines(() => api.sources.showRows(projectId, sourceId));

  // ---- badges ----
  const reviews = new Map<string, FieldReview>((Array.isArray(file?.fields) ? file.fields : []).map((r) => [r.field, r]));
  const placed = new Set<string>();
  const badge = (pointer: string, label = fieldLabel(pointer)): ReactNode => {
    const review = reviews.get(pointer);
    if (!review || !src) return null;
    placed.add(pointer);
    return <FieldCheck key={`check-${pointer}`} review={review} label={label} value={valueAt(src, pointer)} readOnly={readOnly} onConfirm={confirm} />;
  };

  return (
    <section aria-label="Source details" className="ao-detail">
      <div className="ao-row">
        <button type="button" ref={closeRef} onClick={onClose}>
          Close
        </button>
        <button type="button" disabled={readOnly || !src} onClick={startEdit} aria-expanded={editing}>
          Edit details
        </button>
        <button type="button" disabled={readOnly || !src || rechecking} onClick={() => void recheck()}>
          {rechecking ? "Rechecking…" : "Recheck"}
        </button>
        {file && src && <TranscriptLink projectId={projectId} assets={file.assets} sourceId={sourceId} />}
        {file && src && <ReaderLink projectId={projectId} sourceId={sourceId} assets={file.assets} />}
      </div>
      {file && src && <WatchOrigin api={api.watchedFolders} projectId={projectId} sourceId={sourceId} readOnly={readOnly} onChanged={() => { setReloads((n) => n + 1); changedRef.current?.(); }} />}
      {error && (
        <p role="alert" className="ao-error">
          {error}
        </p>
      )}
      <p role="status" className="ao-muted">
        {recheckNote}
      </p>
      {unanswered && !yields && (
        <>
          <p role="alert" className="ao-error">
            {unanswered}
          </p>
          <TryAgain focusTo={closeRef} onPress={retryAll} onGoneWithFocus={handFocus} />
        </>
      )}
      {!src && !error && !unanswered && <p aria-live="polite">Loading…</p>}
      {src && (
        <>
          <div className="ao-row">
            <UserText as="h2" lang={variants[0]?.lang}>
              {title || "Untitled"}
            </UserText>
            {badge("/title")}
          </div>
          {availabilityText(src.availability) && (
            <p>
              <AvailabilityMark availability={src.availability} />
            </p>
          )}
          {variants.slice(1).map((v, i) => (
            <p key={i} className="ao-muted">
              <UserText lang={v.lang}>{v.value}</UserText>
            </p>
          ))}
          {editing && (
            <form onSubmit={(e) => void save(e)} className="ao-card">
              <div className="ao-cite__field">
                <label htmlFor={`${id}-title`}>Title</label>
                <input id={`${id}-title`} dir="auto" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
              </div>
              <div className="ao-cite__field">
                <label htmlFor={`${id}-issued`}>Date</label>
                <input id={`${id}-issued`} value={draft.issued} onChange={(e) => setDraft({ ...draft, issued: e.target.value })} />
              </div>
              <div className="ao-cite__field">
                <label htmlFor={`${id}-publisher`}>Publisher</label>
                <input id={`${id}-publisher`} dir="auto" value={draft.publisher} onChange={(e) => setDraft({ ...draft, publisher: e.target.value })} />
              </div>
              <div className="ao-row">
                <button type="submit" disabled={saving || readOnly}>
                  Save
                </button>
                <button type="button" onClick={() => setEditing(false)}>
                  Cancel
                </button>
              </div>
            </form>
          )}
          <dl>
            <dt>Type</dt>
            <dd>
              {typeLabel(src.type)}
              {badge("/type", "Type")}
            </dd>
            {src.creators.length > 0 && (
              <>
                <dt>Creators</dt>
                <dd>
                  <ul className="ao-plain-list">
                    {src.creators.map((c, i) => (
                      <li key={i}>
                        <UserText>{creatorName(c)}</UserText>
                      </li>
                    ))}
                  </ul>
                  {badge("/creators")}
                </dd>
              </>
            )}
            {src.issued && (
              <>
                <dt>Date</dt>
                <dd>
                  <UserText>{src.issued}</UserText>
                  {badge("/issued")}
                </dd>
              </>
            )}
            {src.publisher && (
              <>
                <dt>Publisher</dt>
                <dd>
                  <UserText>{src.publisher}</UserText>
                  {badge("/publisher")}
                </dd>
              </>
            )}
            {Object.entries(src.identifiers ?? {}).map(([k, v]) => (
              <IdentifierRow key={k} label={IDENTIFIER_LABELS[k] ?? k.toUpperCase()} value={String(v)} check={badge(`/identifiers/${k}`, IDENTIFIER_LABELS[k] ?? fieldLabel(`/identifiers/${k}`))} />
            ))}
            {src.citationKey && (
              <>
                <dt>Citation key</dt>
                <dd>
                  <code>
                    <UserText>{src.citationKey}</UserText>
                  </code>
                </dd>
              </>
            )}
            {/* Checked fields not listed above (a container, a series, a missing required field…). */}
            {[...reviews.keys()]
              .filter((p) => !placed.has(p))
              .map((p) => {
                const v = valueAt(src, p);
                const empty = v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);
                return (
                  <ExtraRow key={p} label={fieldLabel(p)} check={badge(p)}>
                    {empty ? <span className="ao-muted">Not recorded</span> : <UserText>{valueText(v)}</UserText>}
                  </ExtraRow>
                );
              })}
          </dl>
          {pics.length > 0 && (
            <>
              <h3 className="ao-pane-subtitle">Pictures</h3>
              <div className="ao-pictures">
                {pics.map((a) => {
                  const p = pictures[a.id];
                  const label = `${PICTURE_LABELS[a.kind] ?? "Picture"}: ${baseName(a.path)}`;
                  return (
                    <figure key={a.id} className="ao-picture">
                      {p && "url" in p ? (
                        <img src={p.url} alt={label} />
                      ) : p && "error" in p ? (
                        <p className="ao-error">
                          <UserText>{baseName(a.path)}</UserText> could not be shown. {p.error}
                        </p>
                      ) : (
                        <p className="ao-muted" aria-live="polite">
                          Loading <UserText>{baseName(a.path)}</UserText>…
                        </p>
                      )}
                      {p && "url" in p && (
                        <figcaption>
                          <UserText>{label}</UserText>
                        </figcaption>
                      )}
                    </figure>
                  );
                })}
              </div>
            </>
          )}
          {commentAccess !== null && (editing || readAgainSeen.current === readAgain) &&
            confirmedRecord === requestedRecord && loadedFor === current && file.assets.some(a =>
            a.role === "original" && a.kind === "platform-comments" && a.status === undefined
          ) && (
            <SavedComments
              key={commentSelection + recordVersion}
              access={commentAccess}
              sources={api.sources} projectId={projectId} sourceId={sourceId}
              initiallyOpen={!!openComments && dismissedHit !== commentSelection}
              onDismiss={() => setDismissedHit(commentSelection)} onLocked={onLocked}
            />
          )}
          {jobs.length > 0 && (
            <section aria-label="Viewing copies and text recognition">
              <h3 className="ao-pane-subtitle">Viewing copies and text recognition</h3>
              <ul className="ao-plain-list">
                {jobs.map(({ job, what, name }) => (
                  <JobRow key={job.id} job={job} what={what} name={name} />
                ))}
              </ul>
              {/* A job that waits cannot be told here from one that runs: said for both. */}
              {privateCopies && jobs.some(({ job }) => !job.failed) && <WorkingCopyNotice />}
              {anyFailed && (
                <button type="button" disabled={readOnly || retry.state === "running"} onClick={() => void retryJobs()}>
                  Try again
                </button>
              )}
              {retry.state === "idle" && retry.error && (
                <p role="alert" className="ao-error">
                  {retry.error}
                </p>
              )}
              <p role="status" className="ao-muted">
                {retry.state === "started" ? "Trying again. This list follows the work as it finishes." : ""}
              </p>
            </section>
          )}
          <h3 className="ao-pane-subtitle" ref={filesHeading} tabIndex={-1}>
            Files
          </h3>
          {file.assets.length === 0 ? (
            <p className="ao-muted">No files attached.</p>
          ) : (
            file.assets.some((a) => !isHiddenLine(a)) && (
              <ul className="ao-plain-list">
                {file.assets
                  .filter((a) => !isHiddenLine(a))
                  .map((a) => {
                    const destroyed = (a as { status?: unknown }).status === "destroyed";
                    const nameId = `${id}-file-${a.id}`;
                    return (
                      // FR-846 C: only a destroyed file's line answers a right click (no button, no focus, no key: the owner's choice).
                      <li
                        key={a.id}
                        className={destroyed ? "ao-file-line--destroyed" : undefined}
                        onMouseDown={isListedDestroyedLine(a) ? holdFocus : undefined}
                        onContextMenu={isListedDestroyedLine(a) ? (ev) => openLineMenu(ev, a.id) : undefined}
                      >
                        <span id={nameId}>
                          <UserText>{baseName(a.path)}</UserText>
                        </span>{" "}
                        <span className="ao-muted">{destroyedWords(a) ?? [a.kind, formatBytes(a.bytes), a.encrypted ? "encrypted" : ""].filter(Boolean).join(" · ")}</span>
                        <AcquiredLine asset={a} />
                        {isListedDestroyedLine(a) && lineMenu?.assetId === a.id && <FileLineMenu id={menuId} labelledBy={nameId} disabled={readOnly || rowsBusy} at={lineMenu.at} onHide={() => hideLine(a.id)} onClose={closeLineMenu} />}
                      </li>
                    );
                  })}
              </ul>
            )
          )}
          {file.assets.some(isHiddenLine) && (
            <p className="ao-muted ao-files-hidden">
              <span className="ao-files-hidden__count">{notListedWords(file.assets.filter(isHiddenLine).length)}</span>{" "}
              <button type="button" disabled={readOnly || rowsBusy} onClick={listAgain}>
                List again
              </button>
            </p>
          )}
          <SourceToolNotice file={file} />
          <CitePanel api={api} projectId={projectId} sourceIds={[sourceId]} />
        </>
      )}
    </section>
  );
}

function JobRow({ job, what, name }: { job: PendingJob; what: "viewing copy" | "text recognition"; name: string }) {
  const f = job.failed;
  const attempts = f?.attempts ?? 1;
  const tries = `(${attempts} ${attempts === 1 ? "attempt" : "attempts"})`;
  if (what === "text recognition") {
    return (
      <li>
        {f ? (
          <>
            Text recognition of <UserText>{name}</UserText> did not finish: {jobReason(f.code)} {tries}.
          </>
        ) : (
          <>
            Text recognition of <UserText>{name}</UserText> has not run yet. It runs in the background; if the media helper is not running, it waits until it is running.
          </>
        )}
      </li>
    );
  }
  return (
    <li>
      {f ? (
        <>
          The viewing copy of <UserText>{name}</UserText> could not be made: {jobReason(f.code)} {tries}.
        </>
      ) : (
        <>
          The viewing copy of <UserText>{name}</UserText> has not been made yet. It is made in the background; if the media helper is not running, it waits until it is running.
        </>
      )}
    </li>
  );
}

function IdentifierRow({ label, value, check }: { label: string; value: string; check?: ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>
        <UserText>{value}</UserText>
        {check}
      </dd>
    </>
  );
}

function ExtraRow({ label, check, children }: { label: string; check: ReactNode; children: ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>
        {children}
        {check}
      </dd>
    </>
  );
}
