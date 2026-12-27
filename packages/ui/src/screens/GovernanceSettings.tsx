/**
 * Governance settings (spec 6.2–6.3; mockup screen 3): profile toggles, one card per control (9)
 * with its value and which selected profile requires it, and the raw governance.yaml behind
 * "View governance.yaml". Turning a profile on raises its controls to what it requires. Loosening
 * a control (below a profile's requirement, or looser than the saved rules) first asks for a
 * reason; below a profile it is also written as an exception (control, value, reason, approver,
 * time). Saving sends the version the edit was made from (R99); a 409 means the file changed
 * elsewhere: the edits stay and the person can reload. Violations the service reports are shown on
 * the card of their control. Also: protocol approval documents and the retention list.
 *
 * The cards are read with a lenient reader (so a broken file can still be corrected here); whether
 * the policy engine can read the rules is the service's to say (R379 FR-A18, R58): when it cannot,
 * an alert says that every capture, import, change and export is refused and lists the problems;
 * readable rules with notes show them. Both are re-read after a save.
 *
 * Whole channels (Task 9): the section "Automatic transcription" holds the project's switch "Transcribe captured audio
 * and video automatically" (GET/PUT /projects/:id/automation, saved at once and apart from governance.yaml), off with
 * the screen's reason on a locked project or a read-only library. On a locked project the section is not shown and nothing
 * is read for it (R686: a box drawn without its value could show a wrong one); unlocked, it appears and reads as usual.
 */
import { captureBasis } from "@ao/core/blank";
import { dateRuleZone, dayIn } from "@ao/core/dates";
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { isAlias, isMap, isScalar, isSeq, type Document } from "yaml";
import {
  AUTOMATION_TEXT,
  CERTIFICATE_READING_TEXT,
  FILES_BASIS_LABEL,
  GOVERNANCE_NOTE_CODES,
  GOVERNANCE_NOTE_LINES,
  GOVERNANCE_NOTE_UNKNOWN_TEXT,
  GOVERNANCE_NOTES_SHOWN,
  GOVERNANCE_UNMET,
  GOVERNANCE_UNMET_TEXT,
  GOVERNANCE_UNREADABLE_TEXT,
  SOCIAL_MEDIA_BASIS_LABEL,
  SOCIAL_MEDIA_BASIS_REASON_PREFIX,
  WEB_PAGE_BASIS_GOVERNANCE_WARNING,
  WEB_PAGE_BASIS_LABEL,
  WEB_PAGE_BASIS_REASON_PREFIX,
  backupsReading,
  certificateReadingText,
  certificateStanding,
  destroyedParts,
  governanceUnmetLines,
  GOVERNANCE_WARNINGS_TEXT,
  andMoreText,
  type CertificateForReading,
  type GovernanceNote,
  type GovernanceNoteCode,
  type GovernanceReadability,
} from "@ao/shared";
import type { BackgroundApi } from "../api/background";
import { ApiClientError } from "../api/client";
import { FIRST_READ_TIMEOUT_MS, isUnreachable, readWithin } from "../api/firstRead";
import { errorText } from "../api/library";
import { PictureCommentsConflict, type DestroyAnswer, type GovernanceApi, type GovernanceFile, type PictureCommentsEdit, type Profile, type ProtocolDocument, type ProtocolDocumentResult, type RetentionDue, type Violation } from "../api/governance";
import { FileDrop } from "../components/FileDrop";
import { SavedSwitch } from "../components/SavedSwitch";
import { useLatestRead } from "../components/leaveSignals";
import { usePageRead } from "../components/PageReads";
import { READABLE_SCOPE_TEXT, useReadableNote } from "../components/ReadableNameNote";
import { TryAgain } from "../components/TryAgain";
import { ConfirmDialog, ReasonDialog } from "../components/ReasonDialog";
import { UserText } from "../components/UserText";
import { WorkingCopyNotice } from "../components/WorkingCopyNotice";
import { PictureCommentsReason, PictureCommentsSetting } from "./PictureCommentsSetting";
import {
  ACQUIRE_LABEL,
  ACQUIRE_METHODS,
  type AcquireMethod,
  CAPTURE_LABEL,
  CAPTURE_METHODS,
  WEB_CAPTURE_METHODS,
  WEB_LEGAL_CATEGORY,
  PAGE_LEGAL_CATEGORY,
  FILES_BASIS_HINT,
  FILES_BASIS_PATH,
  PASTED_PAGE_NEED,
  pageBasisBorrowed,
  captureNeeds,
  removeIn,
  type CaptureMethod,
  ENCRYPTION_LEVELS,
  HELPER_OPS,
  LOCATION_LEVELS,
  PROCESSING_LABEL,
  PROCESSING_OPS,
  PROFILE_LABEL,
  PROFILE_RESIDENCY_RULES,
  PROFILE_VENDOR_RULES,
  PROFILES,
  RESIDENCY_KINDS,
  RESIDENCY_LABEL,
  addException,
  belowProfile,
  editPictureComments,
  forProfile,
  getPath,
  hasException,
  isLooser,
  listText,
  listTyped,
  nowUtc,
  opened,
  ownLine,
  profileOnEntries,
  readForProfile,
  readRules,
  requiredBy,
  setIn,
  setLine,
  setManyIn,
  writeFilesBasis,
  type Config,
} from "./governanceModel";
import "./GovernanceScreens.css";

interface Pending {
  message: ReactNode;
  /** The edit records an exception: its reason and the approver's name are written into governance.yaml. */
  exception?: boolean;
  /** The edit to make once a reason is recorded (returns the new text). */
  apply?: (reason: string, by: string) => string;
  /** The service refused the save for want of a reason: save again with it. */
  resave?: boolean;
}

type Status = { kind: "saved" } | { kind: "conflict" | "error" | "recheck"; message: string } | null;

/** A revision of the rules, with the library its answer named (an older service names none). */
type Revision = Pick<GovernanceFile, "yaml" | "sha256" | "readable" | "pictureCommentsApproved" | "libraryId">;
type PictureDraft = { yaml: string; approval: Extract<PictureCommentsEdit, { action: "enable" }> | null };
const recheck = { kind: "recheck", message: "The rules could not be saved." } as const;
const loadFailed = "The rules could not be loaded.";

const describe = (v: unknown) => JSON.stringify(v);
/**
 * The service refused because another library is open (its marker `reason: "other-library"`). A closed library's refusal
 * without it (an older service, or a library closing during a save) starts no recovery: the library.state event tells the
 * route, and a read of the libraries here would be a second one for one change (R468 M1).
 */
const otherLibraryOpen = (err: unknown) => err instanceof ApiClientError && err.code === "LIBRARY_CLOSED" && err.reason === "other-library";

/** FR-1013: the library a part's requests name (undefined: an older service's rules, none), and whom it tells of a refusal because another is open. */
interface OfLibrary {
  libraryId?: string | undefined;
  onOtherLibrary?: (() => void) | undefined;
}

/**
 * FR-1013: tells the route of a refusal because another library is open, once for each refused request and only while the
 * part that asked is still shown. The function given back never changes, so a read that uses it is not made again when the
 * page renders with a new callback.
 */
function useOtherLibrary(onOtherLibrary: (() => void) | undefined): (err: unknown) => void {
  const tell = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => {
    tell.current = onOtherLibrary;
    return () => void (tell.current = undefined);
  }, [onOtherLibrary]);
  return useCallback((err: unknown) => {
    if (otherLibraryOpen(err)) tell.current?.();
  }, []);
}

export interface GovernanceSettingsProps {
  api: GovernanceApi;
  projectId: string;
  /** The route is waiting for a project list read after the open library identified itself. */
  libraryIdentityPending?: boolean | undefined;
  requireIdentifiedProjects?: (() => void) | undefined;
  /** The library the route holds open now, read at the moment of each request (undefined: not known yet; null: none). */
  currentLibraryId?: (() => string | null | undefined) | undefined;
  /**
   * Told when a rules read or save, a destruction (FR-839) or another request of the page (FR-1013) was refused because
   * another library is open, so the route can find out which. Its promise says, once the route's read of the libraries has ended, whether that read left the library
   * as it was (the same library open, or the read failed): FR-919.
   */
  libraryRefused?: (() => Promise<boolean>) | undefined;
  /**
   * Why these rules cannot be changed now (a locked project, a read-only library), in plain words;
   * the rules are then shown but every control is off, with this reason.
   */
  readOnlyReason?: string | undefined;
  /** The project is encrypted (from the project list): its governance.yaml is still readable without the passphrase. */
  encrypted?: boolean | undefined;
  /** The unencrypted copies of its helper jobs lie in the private folder of this computer (from the project list; decision 38 b). */
  privateCopies?: boolean | undefined;
  /** FR-756 (R579): how long the rules are waited for before the read is given up (smaller in tests). */
  firstReadMs?: number;
  /** Whole channels (Task 9): the project's automatic transcription switch is read and saved through it; left out, the section is not shown. */
  background?: Pick<BackgroundApi, "automation" | "setAutomation"> | undefined;
  /** The project is locked (encrypted and not unlocked): the automatic transcription section is not shown or read (R686). */
  projectLocked?: boolean | undefined;
}

/**
 * R369 a: an exception's reason and its approver's name are written into governance.yaml, which an encrypted project
 * does not seal (sealing them is the owner's decision); the "Record a reason" dialog says so, tied to its fields.
 */
export const EXCEPTION_READABLE_NOTE =
  "In an encrypted project this reason and the approver's name are kept in the project's rules file, which can be read without the passphrase. Do not put a participant's name in them.";

/**
 * Today, YYYY-MM-DD, in the zone the policy engine reads the protocol's dates in (FR-808, R160 as amended,
 * `dateRuleZone`): the project's time zone when one is set (`projectZone`), else this computer's.
 */
const protocolToday = (projectZone: string | null) => dayIn(new Date(), dateRuleZone({ timeZone: projectZone ?? undefined }, "protocol", undefined));

export function GovernanceSettings(props: GovernanceSettingsProps) {
  // A different project must start without the previous project's drafts, dialogs or approval.
  return <ProjectRules key={props.projectId} {...props} />;
}

function ProjectRules({ api, projectId, libraryIdentityPending = false, requireIdentifiedProjects, currentLibraryId, libraryRefused, readOnlyReason, encrypted, privateCopies, firstReadMs = FIRST_READ_TIMEOUT_MS, background, projectLocked = false }: GovernanceSettingsProps) {
  const [saved, setSaved] = useState<Revision | null>(null);
  // Kept in refs: a new function on each render must not read the rules again (`load` keeps its identity).
  const routeLibrary = useRef(currentLibraryId);
  const refused = useRef(libraryRefused);
  useLayoutEffect(() => {
    routeLibrary.current = currentLibraryId;
    refused.current = libraryRefused;
  });
  /** The route's library now, as a text, or undefined. */
  const libraryNow = useCallback((): string | undefined => {
    const id = routeLibrary.current?.();
    return typeof id === "string" && id !== "" ? id : undefined;
  }, []);
  // Keep this edit apart from both the ordinary draft and its list of reasons. Unticking
  // discards it without round-tripping the original bytes through the YAML writer.
  const [picture, setPicture] = useState<PictureDraft | null>(null);
  const [text, setTextNow] = useState("");
  /**
   * FR-808: the project's time zone, as the rules' own read gave it (review I1: the card never has rules without the zone
   * they are read in), or as the Retention part last saved it; the capture card reads "today" in it.
   */
  const [projectZone, setProjectZone] = useState<string | null>(null);
  // What the cards show is parsed from `parseText`: at once for form edits, 300 ms after the last
  // keystroke in the raw editor (R117 I7: no full parse per keystroke of a large file).
  const [parseText, setParseText] = useState("");
  const rawTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const setText = useCallback((next: string | ((t: string) => string)) => {
    clearTimeout(rawTimer.current);
    setTextNow((t) => {
      const v = typeof next === "function" ? next(t) : next;
      setParseText(v);
      return v;
    });
  }, []);
  const typeRaw = (v: string) => {
    if (editingDisabled) return;
    setStatus(null);
    setTextNow(v);
    clearTimeout(rawTimer.current);
    rawTimer.current = setTimeout(() => setParseText(v), 300);
  };
  useEffect(() => () => clearTimeout(rawTimer.current), []);
  const [violations, setViolations] = useState<Violation[]>([]);
  /** Whether the policy engine can read the saved rules, with its problems or notes (R379 FR-A18). */
  const [readability, setReadability] = useState<GovernanceReadability | null>(null);
  const [reasons, setReasons] = useState<string[]>([]);
  const [pending, setPending] = useState<Pending | null>(null);
  const [status, setStatus] = useState<Status>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  /**
   * "Try again" is offered for the rules' last read: it got no answer, or none in time (FR-756); or a closed library
   * refused it without naming another library (R1088, the owner's decision of 16 December 2026), as when the same
   * library is still open. A refusal naming another library is the route's to recover from: no "Try again" while the
   * route reads which library is open, and none if it finds another or none; once that read ends with the library as it
   * was (the same one open, or the read failed), "Try again" (FR-919, the owner's decision, R1096).
   */
  const [loadAgain, setLoadAgain] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [rawOpen, setRawOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const saving = useRef<AbortController | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  /**
   * FR-937: the read that confirms the rules once the route has confirmed its library is out. Unlike other reads it turns
   * no control off (a click or a keystroke made then would be lost); only the decisions on picture comments wait for it.
   */
  const [confirmingRead, setConfirmingRead] = useState(false);
  /** What the person has done, as of the last commit: the confirming read's answer is judged by it, not by the state it left in. */
  const person = useRef<{ text: string; reasons: string[]; pending: Pending | null; picture: PictureDraft | null }>({ text: "", reasons: [], pending: null, picture: null });
  useLayoutEffect(() => {
    person.current = { text, reasons, pending, picture };
  });
  const access = projectLocked ? "locked" : readOnlyReason ? "readOnly" : "editable";
  const blocked = access !== "editable";
  /** Counts the successful saves: the retention card reads what is due again after each (FR-843). */
  const [savedCount, setSavedCount] = useState(0);
  /** Counts cancelled reason dialogs: a field holding the cancelled value is reset from the rules. */
  const [cancelled, setCancelled] = useState(0);
  const cancelReason = useCallback(() => {
    setPending(null);
    setCancelled((n) => n + 1);
  }, []);
  const rawId = useId();
  /**
   * "Reload", offered with the recheck: focus goes there when the recheck closes the person's dialog or turns off the
   * control of this screen they are in (R641 C2, R647 (iii)).
   */
  const reloadRef = useRef<HTMLButtonElement>(null);
  /** The form (focus in it may be handed to "Reload"; focus elsewhere never is). */
  const formRef = useRef<HTMLElement>(null);
  /** Text typed in a list or legal-basis field and not yet committed goes back to the rules (it never moves to others). */
  const resetFields = useCallback(() => setCancelled((n) => n + 1), []);

  /** R605 M3: one read at a time (a newer one replaces it), cancelled when the screen is left. */
  const reads = useLatestRead();
  /**
   * `confirming` (FR-937): the read confirming `draftBase`, the revision shown, once the route has confirmed its library.
   * It turns nothing off. When it ends, what the person has done since it left decides: nothing (no edit, reason, open
   * dialog or picture draft), and it is taken as a fresh read; something, and it keeps all of it when it answers the same
   * revision of the same library, else (other rules, another library's, or no answer) the recheck stands, with the dialog
   * closed and the picture draft dropped, so nothing done on these rules is applied to or saved into others. Either way,
   * text typed in a list or legal-basis field and not yet left goes when it answers other rules, and when it fails (the
   * field is turned off then, and would show the text as if it had been taken: FR-956). It changes the status only to set
   * the recheck: "Saved." or the error of a save made while it was out stays.
   *
   * Its answer is judged and rendered in one step (`flushSync`): its controls stay on while it is out, so an input handled
   * between the judgement and React's render of it would run on the handlers of the render before (the rules shown before,
   * with the controls on), and its changes would be applied after the judgement's. Every other read turns the controls off
   * while it is out, so an input handled before its answer is rendered reaches handlers that do nothing.
   */
  const load = useCallback(async (draftBase?: Revision, confirming = false) => {
    const outer = reads.begin();
    setConfirmingRead(confirming);
    if (!confirming) setRefreshing(true);
    const acted = () =>
      !!draftBase && (person.current.text !== draftBase.yaml || person.current.reasons.length > 0 || person.current.pending !== null || person.current.picture !== null);
    /** The confirming read set the recheck, and closed a dialog of the person's in doing so. */
    let rechecked = false;
    let dialogClosed = false;
    /**
     * A confirming read's end after the person acted, with the recheck: their dialog and picture draft go with the
     * revision they were made on.
     */
    const dropDecisions = () => {
      rechecked = true;
      dialogClosed = person.current.pending !== null || (person.current.picture !== null && !person.current.picture.approval);
      if (person.current.pending) cancelReason();
      setPicture(null);
    };
    /**
     * Judges the read's end and makes its changes; a confirming read's are rendered before anything else is handled. When
     * that sets the recheck, focus goes to "Reload" if the person's dialog was closed or the control of this screen they
     * were in is turned off (a browser drops focus from it to the page). Focus anywhere else stays.
     */
    const end = (judge: () => void) => {
      if (!confirming) return judge();
      const focused = document.activeElement;
      const inForm = focused instanceof HTMLElement && !!formRef.current?.contains(focused) ? focused : null;
      flushSync(judge);
      const now = document.activeElement;
      const turnedOff = !!inForm && inForm.matches(":disabled") && (now === inForm || now === document.body || now === null);
      if (rechecked && (dialogClosed || turnedOff)) reloadRef.current?.focus();
    };
    try {
      // FR-756: a read that never settles is given up after `firstReadMs` (its request cancelled).
      // The route's library as it is when the read leaves (none before it is known).
      const g = await readWithin((signal) => {
        const libraryId = libraryNow();
        return api.getGovernance(projectId, libraryId ? { signal, libraryId } : { signal });
      }, firstReadMs, outer);
      if (!reads.settled(outer)) return;
      end(() => {
        setRefreshing(false);
        setConfirmingRead(false);
        const kept = confirming && acted();
        // Not the revision the read was made for: other rules, or another library's with the same bytes.
        const other = !!draftBase && (g.sha256 !== draftBase.sha256 || g.yaml !== draftBase.yaml || g.libraryId !== draftBase.libraryId);
        if (confirming && other) resetFields();
        const base = confirming && !kept ? undefined : draftBase;
        if (base && other) {
          // Never rebase the user's edits onto a revision they haven't seen, or onto another library's rules with the same bytes.
          if (kept) dropDecisions();
          setStatus(recheck);
          return;
        }
        setSaved(g);
        setProjectZone(g.timeZone ?? null); // an answer without the field (an older service) counts as none set
        if (!base) {
          setText(g.yaml);
          setReasons([]);
        }
        setViolations(g.violations);
        setReadability(readabilityOf(g));
        if (!kept) {
          setPicture(null);
          setPending(null);
        }
        if (!confirming) setStatus(null);
        setLoadError(null);
      });
    } catch (err) {
      if (!reads.settled(outer)) return;
      end(() => {
        setRefreshing(false);
        setConfirmingRead(false);
        if (confirming) resetFields();
        const kept = confirming && acted();
        const base = confirming && !kept ? undefined : draftBase;
        // Another library is open: the route finds out which. Its sentence speaks of a change nobody made, so a read says its own.
        const closed = err instanceof ApiClientError && err.code === "LIBRARY_CLOSED";
        const elsewhere = otherLibraryOpen(err);
        if (elsewhere) {
          const routeRead = refused.current?.();
          // A refusal shown already offers no "Try again" once another library has answered (a reread keeping a draft), and
          // says the screen's own sentence: a no-answer one is no longer the page's (FR-920).
          setLoadAgain(false);
          setLoadError((shown) => (shown === null ? null : loadFailed));
          // FR-919: the page's "Try again" again once the route's read leaves the library as it was, if this read is still
          // the screen's latest (a newer read, or leaving the screen, aborts `outer`). Never while that read is out. Never
          // after it found another library or none: the promise then says false (and the route drops this screen until the
          // projects are read again). `loadAgain` shows only on the error page, and each read that puts that page up sets
          // it: after a draft's reread refused with no error page, it changes nothing.
          void routeRead?.then((unchanged) => unchanged && !outer.aborted && setLoadAgain(true));
        }
        if (base) {
          if (kept) dropDecisions();
          setStatus(recheck);
          return;
        }
        setLoadError(closed ? loadFailed : err instanceof Error ? err.message : loadFailed);
        setLoadAgain(isUnreachable(err) || (closed && !elsewhere));
      });
    }
  }, [api, projectId, setText, firstReadMs, reads, libraryNow, cancelReason, resetFields]);

  useEffect(() => {
    void load();
  }, [load]);

  // Rules read before the library identified itself may belong to another library with the
  // same project id and YAML. Recheck approval once, by a confirming read (FR-937) that turns nothing off and keeps what
  // the person does while it is out when it answers the same revision of the same library.
  // A service that names its library (even when the client set aside its approval on unreadable rules) is checked the
  // same way; an older service names none and is never waited for.
  const newService = saved?.libraryId !== undefined || saved?.pictureCommentsApproved !== undefined;
  const [needsIdentityCheck, setNeedsIdentityCheck] = useState(libraryIdentityPending);
  useEffect(() => {
    if (libraryIdentityPending && newService) requireIdentifiedProjects?.();
  }, [libraryIdentityPending, newService, requireIdentifiedProjects]);
  useLayoutEffect(() => {
    if (!needsIdentityCheck || libraryIdentityPending || !saved || refreshing || busy || pending) return;
    setNeedsIdentityCheck(false);
    if (newService) void load(saved, true);
  }, [needsIdentityCheck, libraryIdentityPending, saved, newService, refreshing, busy, pending, load]);

  const lastAccess = useRef(access);
  // Leave the editor or lose access while hashing: stop dispatch and ignore late answers.
  useLayoutEffect(() => () => {
    saving.current?.abort();
    saving.current = null;
  }, [access]);
  // Invalidate in-flight saves before a changed access mode is painted.
  useLayoutEffect(() => {
    const previous = lastAccess.current;
    if (access === previous) return;
    lastAccess.current = access;
    if (access !== "editable") {
      setBusy(false);
      setPicture(null);
      if (pending) cancelReason();
      // FR-956, FR-1004: text typed and not yet left goes too, for good, whenever the lock or the read-only mode comes
      // (before the confirming read, with it, during it or after it): the field is turned off, and would show the text
      // as if it had been taken, and again once the rules can be changed.
      else resetFields();
      setStatus((current) => current?.kind === "recheck" ? current : null);
    }
    if (access === "editable" || previous === "locked") {
      // Approval can change without any change to the saved YAML (e.g. on unlock).
      void load(saved && text !== saved.yaml ? saved : undefined);
    }
  }, [access, load, saved, text, pending, cancelReason, resetFields]);
  // R605 I2: one sentence and one "Try again" for the page (with the route's list of projects). A refused read's sentence
  // (R1088) yields to the route's while the list is unanswered, as an unanswered read's does.
  const { yields, retryAll, handFocus } = usePageRead("rules", {
    sentence: loadError !== null && loadAgain ? loadError : undefined,
    out: () => !saved && reads.out(),
    retry: () => {
      // Read afresh, as a first read (the loading words meanwhile): nothing of the revision shown before the refusal comes
      // back while the read is out (its recheck, its "Reload" or a draft that "Reload" discarded).
      setLoadError(null);
      setLoadAgain(false);
      setStatus(null);
      setSaved(null);
      void load();
    },
  });
  /** R641 C2, R647 (iii): the screen's "Try again" gave way to the page's (the screen yields now): focus goes there. */
  const yieldsRef = useRef(yields);
  yieldsRef.current = yields;

  const parsed = useMemo((): { cfg: Config | null; error: string | null } => {
    try {
      return { cfg: readRules(parseText), error: null };
    } catch (err) {
      return { cfg: null, error: err instanceof Error ? err.message : "governance.yaml cannot be read" };
    }
  }, [parseText]);
  const savedCfg = useMemo(() => {
    try {
      return saved ? readRules(saved.yaml) : null;
    } catch {
      return null;
    }
  }, [saved]);

  const cfg = parsed.cfg;
  const unavailable = blocked || refreshing || busy || status?.kind === "recheck";
  const editingDisabled = unavailable || !!picture;
  const verified = saved?.readable === true && saved.pictureCommentsApproved === true && savedCfg?.consent?.instagramPictureComments === true;
  const revisionLibrary = typeof saved?.libraryId === "string" && saved.libraryId !== "" ? saved.libraryId : undefined;
  /**
   * FR-1013: what the page's other requests name and tell: the library the shown rules were read from (never the one the
   * route believes is open now), and the route, of a refusal because another is open. As the key, the library makes each of
   * those parts anew when another library's rules are taken up: nothing typed, listed or reported for the one before stays,
   * an answer still on its way is dropped, and the lists are read again.
   */
  const libraryKey = revisionLibrary ?? "";
  const ofLibrary = { libraryId: revisionLibrary, onOtherLibrary: () => void refused.current?.() };
  /** The rules were read from the library the route has confirmed, as it is now (R1084: a decision waits for that). */
  const confirmedHere = () => revisionLibrary !== undefined && revisionLibrary === libraryNow() && !libraryIdentityPending;
  const unconfirmed = newService && !confirmedHere();
  // Never turn a carry into an ordinary save while waiting for proof (the confirming read included).
  const waitForApproval = (needsIdentityCheck || unconfirmed || confirmingRead) && saved?.pictureCommentsApproved !== undefined && savedCfg?.consent?.instagramPictureComments === true;
  // R1060: only a new opt-in needs the project list to tell us whether to show the copy notice.
  const waitForEncryption = typeof encrypted !== "boolean" && !savedCfg?.captureMethods?.includes("page_fetch");
  const pageOptInPending = waitForEncryption && cfg?.captureMethods?.includes("page_fetch");

  /**
   * FR-1170: whether the text can take this edit. One it has no place for (a section that holds a text or a list) changes
   * nothing: the screen says so, as for picture comments, and the field goes back to the rules.
   */
  const takes = (make: (text: string) => string) => {
    try {
      make(text);
      return true;
    } catch {
      setStatus({ kind: "error", message: recheck.message });
      resetFields();
      return false;
    }
  };

  /**
   * One control changed through the form; `said` names the change in plain words for the reason dialog. `write`, when
   * given, makes the edit to the text in place of setting `control` to `value` (the Elicit box: the same value, written
   * so that everything else in the file stays as it is); the reason is asked exactly as for any other control.
   */
  const change = (control: string, value: unknown, said?: ReactNode, write?: (text: string) => string) => {
    if (!cfg || editingDisabled) return;
    setStatus(null);
    const profile = belowProfile(cfg, control, value);
    const needsException = profile !== null && !hasException(cfg, control, value);
    const looser = savedCfg ? isLooser(control, getPath(savedCfg, control), value) : true;
    const edit = write ?? ((t: string) => setIn(t, control, value));
    const apply = (reason: string, by: string) => {
      const next = edit(text);
      return needsException ? addException(next, { control, value, reason, by, at: nowUtc() }) : next;
    };
    if (!takes(() => apply("", ""))) return;
    if (!needsException && !looser) {
      setText(edit);
      return;
    }
    setPending({
      exception: needsException,
      message: needsException
        ? `${PROFILE_LABEL[profile!]} requires ${describe(requiredBy(cfg, control).find((r) => r.profile === profile)?.req.value ?? "a value")} for ${control}. Setting it to ${describe(value)} is recorded as an exception with your reason.`
        : said
          ? (
            <>
              {said} loosens the project&apos;s rules, so it needs a reason.
            </>
          )
          : `Setting ${control} to ${describe(value)} loosens the project's rules, so it needs a reason.`,
      apply,
    });
  };

  const toggleProfile = (profile: Profile, on: boolean) => {
    if (!cfg || editingDisabled) return;
    // FR-156: the text as it is now, parsed once here (R119), not the rules parsed 300 ms after the last raw keystroke,
    // so that a profiles list or a control just typed in the editor is neither overwritten nor missed.
    let now: Config;
    try {
      now = readForProfile(text);
    } catch {
      return;
    }
    setStatus(null);
    const profiles = on ? [...new Set([...now.profiles, profile])] : now.profiles.filter((p) => p !== profile);
    if (on) {
      // Every requirement of the profile, worked out from the current text, applied in one edit (R119).
      const edit = (t: string) => setManyIn(t, profileOnEntries(now, profile));
      if (takes(edit)) setText(edit(text));
      return;
    }
    if (!takes((t) => setIn(t, "profiles", profiles))) return;
    setPending({
      message: `Turning off the ${PROFILE_LABEL[profile]} profile removes its requirements, so it needs a reason.`,
      apply: () => setIn(text, "profiles", profiles),
    });
  };

  /** A save in flight: one request per action, however fast the clicks or key repeats (R113). */
  const save = async (extraReason?: string) => {
    if (!saved || saving.current || unavailable || waitForApproval || pageOptInPending || (picture && !picture.approval)) return;
    const yaml = picture?.yaml ?? text;
    // As with profile changes, a save from the raw editor can precede its delayed parse.
    let submitted: Config | null;
    try {
      submitted = yaml === parseText ? cfg : readRules(yaml);
    } catch {
      return;
    }
    if (!submitted || (waitForEncryption && submitted.captureMethods.includes("page_fetch"))) return;
    const carry = verified && submitted.consent?.instagramPictureComments === true;
    const intent: PictureCommentsEdit | undefined = picture?.approval ?? (carry ? { action: "carry" } : undefined);
    // The route's library can change without a render: checked again now. Nothing is sent, and never as an ordinary save.
    if (intent && !confirmedHere()) return;
    const all = extraReason ? [...reasons, extraReason] : reasons;
    const reason = !picture && all.length ? all.join("; ") : undefined;
    if (confirmingRead) {
      // FR-937: the save goes now, naming the library its rules were read from; the confirming read is cancelled (a newer
      // read replaces it, and none is made), so its answer, made for the rules before the save, changes nothing. The check
      // is made again once the save has settled.
      reads.settled(reads.begin());
      setConfirmingRead(false);
      setNeedsIdentityCheck(true);
    }
    const request = new AbortController();
    saving.current = request;
    setBusy(true);
    try {
      // The library the rules were read from, never the one the route believes is open; an older service's: none.
      const r = intent
        ? await api.putGovernance(projectId, yaml, saved.sha256, reason, intent, request.signal, revisionLibrary)
        : revisionLibrary
          ? await api.putGovernance(projectId, yaml, saved.sha256, reason, undefined, undefined, revisionLibrary)
          : await api.putGovernance(projectId, yaml, saved.sha256, reason);
      if (saving.current !== request) return;
      if (intent ? r.pictureCommentsApproved !== true || r.readable !== true : verified && r.pictureCommentsApproved !== false) {
        setPicture(null);
        setStatus(recheck);
        return;
      }
      setSaved({ ...r, yaml });
      setText(yaml);
      setPicture(null);
      setViolations(r.violations);
      setReadability(readabilityOf(r));
      setReasons([]);
      setStatus({ kind: "saved" });
      setSavedCount((n) => n + 1);
    } catch (err) {
      if (saving.current !== request) return;
      if (otherLibraryOpen(err)) void refused.current?.();
      const validation = err instanceof ApiClientError && err.code === "VALIDATION";
      // A 400 validation refusal leaves a carry draft editable. Other approval failures may
      // follow a commit. Never retry an enable as an ordinary edit or echo its private reason.
      if (picture || err instanceof PictureCommentsConflict || (carry && !(validation && err.status === 400))) {
        setPicture(null);
        setStatus(recheck);
        return;
      }
      // R555 3: a 409 is "changed elsewhere" only when it says so; the closed library's refusal says its own sentence.
      if (err instanceof ApiClientError && err.status === 409 && err.code !== "LIBRARY_CLOSED") {
        setStatus({ kind: "conflict", message: "These rules were changed elsewhere — reload to see them. Your edits are still here." });
      } else if (validation && /needs a reason/i.test(err.message)) {
        setReasons(all);
        setPending({ message: err.message, resave: true });
      } else {
        setStatus({ kind: "error", message: err instanceof Error ? err.message : "The rules could not be saved." });
      }
    } finally {
      if (saving.current === request) {
        saving.current = null;
        setBusy(false);
      }
    }
  };

  const confirmReason = (reason: string, by: string) => {
    const p = pending;
    setPending(null);
    if (!p) return;
    const line = `${reason} (${by})`;
    if (p.apply) {
      setText(p.apply(reason, by));
      setReasons((r) => [...r, line]);
    }
    if (p.resave) void save(line);
  };

  if (loadError) {
    return (
      <main className="ao-screen">
        <h1 ref={headingRef} tabIndex={-1}>
          Governance
        </h1>
        {!(loadAgain && yields) && (
          <p role="alert" className="ao-warning">
            {loadError}
          </p>
        )}
        {loadAgain && !yields && <TryAgain focusTo={headingRef} onPress={retryAll} onGoneWithFocus={() => yieldsRef.current && handFocus?.()} />}
      </main>
    );
  }
  if (!saved) {
    return (
      <main className="ao-screen">
        <h1 ref={headingRef} tabIndex={-1}>
          Governance
        </h1>
        <p role="status">Loading the project's rules…</p>
      </main>
    );
  }

  const off = !cfg || editingDisabled;
  const staged = !!picture?.approval;
  // While typing, keep showing the last parsed value like the other cards, but do not
  // allow toggling based on it. Save always decides carry from the submitted bytes.
  const checked = !needsIdentityCheck && !unconfirmed && !confirmingRead && !projectLocked && !refreshing && status?.kind !== "recheck" &&
    (staged || (verified && cfg?.consent?.instagramPictureComments === true));
  const requested = savedCfg?.consent?.instagramPictureComments;
  const canEnable = saved.pictureCommentsApproved === false && savedCfg && (requested === undefined || requested === false) && text === saved.yaml;
  const pictureDisabled = needsIdentityCheck || unconfirmed || confirmingRead || unavailable || !!pending || !cfg || text !== parseText || saved.readable !== true || (!checked && !canEnable);
  const togglePicture = (on: boolean) => {
    if (pictureDisabled) return;
    setStatus(null);
    if (staged) {
      setPicture(null);
      return;
    }
    const next = editPictureComments(text, on);
    if (next === null) {
      setStatus({ kind: "error", message: recheck.message });
    } else if (on) {
      setPicture({ yaml: next, approval: null });
    } else {
      setText(next);
    }
  };

  return (
    <main ref={formRef} className="ao-screen">
      <h1 ref={headingRef} tabIndex={-1}>
        Governance
      </h1>
      <RulesReadability readability={readability} locked={projectLocked} />
      <p className="ao-hint">These rules are checked on every capture, import, change and export in this project. You may make any rule stricter; making one looser asks for a reason, which is kept in the audit log.</p>
      {readOnlyReason ? (
        <p id={`${rawId}-why`} className="ao-warning">
          {readOnlyReason}
        </p>
      ) : null}

      <fieldset className="ao-fieldset">
        <legend>Compliance profiles</legend>
        {PROFILES.map((p) => (
          <label key={p.id} className="ao-choice">
            <input type="checkbox" disabled={off} checked={cfg?.profiles.includes(p.id) ?? false} onChange={(e) => toggleProfile(p.id, e.target.checked)} />
            {p.label}
          </label>
        ))}
      </fieldset>

      {parsed.error ? (
        <p role="alert" className="ao-warning">
          governance.yaml cannot be read: {parsed.error}. Fix it in the text below.
        </p>
      ) : null}

      <div className="ao-cards">
        <ControlCard violations={violations} title="Data residency" controls={["residency"]}>
          <fieldset className="ao-fieldset">
            <legend>Where the library may be stored</legend>
            {RESIDENCY_KINDS.map((k) => (
              <label key={k} className="ao-choice">
                <input
                  type="checkbox"
                  disabled={off}
                  checked={cfg?.residency.allowed.includes(k) ?? false}
                  onChange={(e) => cfg && change("residency.allowed", e.target.checked ? [...cfg.residency.allowed, k] : cfg.residency.allowed.filter((x) => x !== k))}
                />
                {RESIDENCY_LABEL[k]}
              </label>
            ))}
          </fieldset>
          <Required cfg={cfg} control="residency.allowed" />
          <ProfileNotes cfg={cfg} rules={PROFILE_RESIDENCY_RULES} />
        </ControlCard>

        <ControlCard violations={violations} title="Processing location" controls={["processing", "vendors"]}>
          <p className="ao-hint">Per operation: "local" (on this computer) or named vendors, separated by commas.</p>
          {privateCopies && <WorkingCopyNotice id={`${rawId}-copies`} className="ao-hint" />}
          {PROCESSING_OPS.map((op) => (
            <ListInput key={op} reset={cancelled} label={PROCESSING_LABEL[op]} disabled={off} value={cfg?.processing[op] ?? []} onCommit={(v) => change(`processing.${op}`, v)} {...(privateCopies && HELPER_OPS.has(op) ? { describedBy: `${rawId}-copies` } : {})} />
          ))}
          <ProfileNotes cfg={cfg} rules={PROFILE_VENDOR_RULES} />
        </ControlCard>

        <ControlCard violations={violations} title="Identifiability" controls={["identifiability.containsIdentifiable", "identifiability.pseudonymizeFileNames"]}>
          <CheckControl cfg={cfg} disabled={off} onChange={change} control="identifiability.containsIdentifiable" label="This project holds identifiable data" />
          <CheckControl cfg={cfg} disabled={off} onChange={change} control="identifiability.pseudonymizeFileNames" label="Pseudonymise file and folder names" />
        </ControlCard>

        <ControlCard violations={violations} title="Consent and provenance" controls={["consent"]}>
          <CheckControl cfg={cfg} disabled={off} onChange={change} control="consent.requireStatus" label="Every source records its consent status" />
          <CheckControl cfg={cfg} disabled={off} onChange={change} control="consent.requireLegalBasis" label="Every identifiable source records its legal basis" />
          <PictureCommentsSetting checked={checked} disabled={pictureDisabled} onChange={togglePicture} whyId={readOnlyReason ? `${rawId}-why` : undefined} />
        </ControlCard>

        <ControlCard violations={violations} title="Capture methods" controls={["captureMethods", "consent.defaultLegalBasis"]}>
          <CaptureMethods
            cfg={cfg}
            disabled={off}
            encrypted={encrypted}
            {...(readOnlyReason ? { whyId: `${rawId}-why` } : {})}
            cancelled={cancelled}
            projectZone={projectZone}
            onChange={change}
            onClearDefault={(path, write) => {
              setStatus(null);
              const edit = write ?? ((t: string) => removeIn(t, path));
              if (takes(edit)) setText(edit);
            }}
          />
        </ControlCard>

        <ControlCard violations={violations} title="How Find and acquire may get works" controls={["acquireMethods", `consent.defaultLegalBasis.${FIND_LEGAL_CATEGORY}`, "processing.metadata_lookup"]}>
          <FindAcquireWays
            cfg={cfg}
            savedVendors={savedCfg ? getPath(savedCfg, "vendors") : undefined}
            violations={violations}
            unsaved={text !== saved.yaml}
            disabled={off}
            {...(readOnlyReason ? { whyId: `${rawId}-why` } : {})}
            cancelled={cancelled}
            onChange={change}
            onClearDefault={(path) => {
              setStatus(null);
              const edit = (t: string) => removeIn(t, path);
              if (takes(edit)) setText(edit);
            }}
          />
        </ControlCard>

        <ControlCard violations={violations} title="Retention and destruction" controls={["retention"]}>
          <div className="ao-field">
            <label htmlFor={`${rawId}-ret`}>Destroy raw data after</label>
            <input
              id={`${rawId}-ret`}
              type="date"
              disabled={off}
              value={cfg?.retention.rawDataDestroyAfter ?? ""}
              onChange={(e) => change("retention.rawDataDestroyAfter", e.target.value || null)}
            />
            <Required cfg={cfg} control="retention.rawDataDestroyAfter" />
          </div>
          <Retention key={libraryKey} api={api} projectId={projectId} reloadKey={savedCount} locked={projectLocked} onZone={setProjectZone} {...ofLibrary} {...(readOnlyReason ? { whyId: `${rawId}-why` } : {})} />
        </ControlCard>

        <ControlCard violations={violations} title="Audit log" controls={["audit"]}>
          <CheckControl cfg={cfg} disabled={off} onChange={change} control="audit.enabled" label="Keep an append-only, hash-chained audit log" />
        </ControlCard>

        <ControlCard violations={violations} title="Encryption" controls={["encryption"]}>
          <div className="ao-field">
            <label htmlFor={`${rawId}-enc`}>Encryption at rest</label>
            <select id={`${rawId}-enc`} disabled={off} value={cfg?.encryption.atRest ?? "required"} onChange={(e) => change("encryption.atRest", e.target.value)}>
              {ENCRYPTION_LEVELS.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
            <Required cfg={cfg} control="encryption.atRest" />
          </div>
        </ControlCard>

        <ControlCard violations={violations} title="Sharing and export" controls={["sharing", "identifiability.deidentifiedExportsOnly"]}>
          <div className="ao-field">
            <label htmlFor={`${rawId}-loc`}>Location metadata in shared copies</label>
            <select id={`${rawId}-loc`} disabled={off} value={cfg?.sharing.locationMetadata ?? "coarsen"} onChange={(e) => change("sharing.locationMetadata", e.target.value)}>
              {LOCATION_LEVELS.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
            <Required cfg={cfg} control="sharing.locationMetadata" />
          </div>
          <CheckControl cfg={cfg} disabled={off} onChange={change} control="identifiability.deidentifiedExportsOnly" label="Export de-identified copies only" />
        </ControlCard>

        <ControlCard violations={violations} title="Protocol record" controls={["protocol"]}>
          <TextField label="Protocol number" disabled={off} value={cfg?.protocol.number ?? ""} onChange={(v) => change("protocol.number", v || null)} />
          <TextField type="date" label="Approved from" disabled={off} value={cfg?.protocol.approvedFrom ?? ""} onChange={(v) => change("protocol.approvedFrom", v || null)} />
          <TextField type="date" label="Approval expires" disabled={off} value={cfg?.protocol.expires ?? ""} onChange={(v) => change("protocol.expires", v || null)} />
          <p className="ao-hint">Approved scope, separated by commas (empty: not restricted).</p>
          <ListInput reset={cancelled} label="Platforms" disabled={off} value={cfg?.protocol.platforms ?? []} onCommit={(v) => change("protocol.platforms", v)} />
          <ListInput reset={cancelled} label="Populations" disabled={off} value={cfg?.protocol.populations ?? []} onCommit={(v) => change("protocol.populations", v)} />
          <ListInput reset={cancelled} label="Languages" disabled={off} value={cfg?.protocol.languages ?? []} onCommit={(v) => change("protocol.languages", v)} />
          <CheckControl cfg={cfg} disabled={off} onChange={change} control="protocol.requireBeforeCapture" label="A protocol record is required before capture" />
          <ProtocolDocuments key={libraryKey} api={api} projectId={projectId} {...ofLibrary} {...(readOnlyReason ? { whyId: `${rawId}-why` } : {})} />
        </ControlCard>

        <ControlCard violations={violations} title="Data management plan" controls={["dmp"]}>
          <p className="ao-hint">What the funder's data management plan promises: where the data will be deposited, and in which formats.</p>
          <div className="ao-field">
            <TextField label="Repository" disabled={off} value={cfg?.dmp.repository ?? ""} onChange={(v) => change("dmp.repository", v || null)} />
            <Required cfg={cfg} control="dmp.repository" />
          </div>
          <div className="ao-field">
            <ListInput reset={cancelled} label="Formats" disabled={off} value={cfg?.dmp.formats ?? []} onCommit={(v) => change("dmp.formats", v)} />
            <Required cfg={cfg} control="dmp.formats" />
          </div>
          <TextField label="Metadata standard" disabled={off} value={cfg?.dmp.metadataStandard ?? ""} onChange={(v) => change("dmp.metadataStandard", v || null)} />
          <TextField type="date" label="Embargo until" disabled={off} value={cfg?.dmp.embargoUntil ?? ""} onChange={(v) => change("dmp.embargoUntil", v || null)} />
        </ControlCard>
      </div>

      {background && !projectLocked ? (
        <AutomaticTranscription key={`switch-${libraryKey}`} {...ofLibrary} background={background} projectId={projectId} firstReadMs={firstReadMs} {...(readOnlyReason ? { whyId: `${rawId}-why` } : {})} />
      ) : null}

      <BackUpNow key={`backup-${libraryKey}`} api={api} projectId={projectId} {...ofLibrary} {...(readOnlyReason ? { whyId: `${rawId}-why` } : {})} />

      <div className="ao-actions">
        <button type="button" onClick={() => void save()} disabled={unavailable || waitForApproval || (!staged && (text === saved.yaml || off)) || pageOptInPending}>
          Save changes
        </button>
        <button type="button" aria-expanded={rawOpen} aria-controls={`${rawId}-raw`} onClick={() => setRawOpen((o) => !o)}>
          View governance.yaml
        </button>
        {status?.kind === "saved" ? <span role="status">Saved.</span> : null}
      </div>
      {status && status.kind !== "saved" ? (
        <div role="alert" className="ao-warning">
          {status.message}{" "}
          {status.kind === "conflict" || status.kind === "recheck" ? (
            <button
              ref={reloadRef}
              type="button"
              disabled={refreshing || busy}
              onClick={() => {
                // Nothing typed and not yet committed on the rules before stays for the rules read again.
                resetFields();
                void load();
              }}
            >
              Reload
            </button>
          ) : null}
        </div>
      ) : null}
      {rawOpen ? (
        <div id={`${rawId}-raw`} className="ao-raw">
          <label htmlFor={`${rawId}-text`}>governance.yaml</label>
          <textarea id={`${rawId}-text`} className="ao-code" rows={18} spellCheck={false} readOnly={editingDisabled} value={staged ? picture.yaml : text} onChange={(e) => typeRaw(e.target.value)} />
        </div>
      ) : null}
      {picture && !picture.approval && !blocked ? (
        <PictureCommentsReason
          onCancel={() => setPicture(null)}
          onConfirm={(reason, by) => setPicture({ ...picture, approval: { action: "enable", reason, by } })}
        />
      ) : null}
      {pending ? (
        <ReasonDialog
          message={pending.message}
          {...(encrypted && pending.exception ? { fieldNote: EXCEPTION_READABLE_NOTE } : {})}
          onConfirm={confirmReason}
          onCancel={cancelReason}
        />
      ) : null}
    </main>
  );
}

/**
 * Whole channels (Task 9): the project's switch, saved at once (Task 7's route; governed and audited by the library).
 * Its first read has the screen's first-read limit. Not rendered while the project is locked (R686).
 */
function AutomaticTranscription({
  background,
  projectId,
  whyId,
  firstReadMs,
  libraryId,
  onOtherLibrary,
}: {
  background: Pick<BackgroundApi, "automation" | "setAutomation">;
  projectId: string;
  whyId?: string;
  firstReadMs: number;
} & OfLibrary) {
  const tellRoute = useOtherLibrary(onOtherLibrary);
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const read = useCallback(
    async (signal: AbortSignal) => {
      try {
        return (await background.automation(projectId, { signal, libraryId })).transcribeNewMedia === true;
      } catch (err) {
        if (!signal.aborted) tellRoute(err); // the switch says its own sentence of a failed read
        throw err;
      }
    },
    [background, projectId, libraryId, tellRoute],
  );
  const save = useCallback(
    async (on: boolean) => {
      try {
        return (await background.setAutomation(projectId, { transcribeNewMedia: on }, libraryId)).transcribeNewMedia === true;
      } catch (err) {
        tellRoute(err);
        throw err;
      }
    },
    [background, projectId, libraryId, tellRoute],
  );
  return (
    <section className="ao-card" aria-labelledby={id}>
      <h2 id={id} ref={heading} tabIndex={-1}>
        {AUTOMATION_TEXT.heading}
      </h2>
      <SavedSwitch label={AUTOMATION_TEXT.label} hint={AUTOMATION_TEXT.hint} read={read} save={save} whyId={whyId} focusTo={heading} firstReadMs={firstReadMs} />
    </section>
  );
}

/**
 * FR-754 (R641 C3): "Back up now" asks the service for a backup of the project (the route is governed and audited, R125).
 * While it runs the button reads "Backing up…" and a press sends nothing (aria-disabled, so focus stays on it); a
 * success says so; a failure shows the route's own sentence (a backup cut by the library's closing included, R551).
 * `whyId`: as for ProtocolDocuments (a locked project, a read-only library): the button is then off, as the screen's
 * other changing controls are; the route's refusal still answers anything that slips through.
 */
function BackUpNow({ api, projectId, whyId, libraryId, onOtherLibrary }: { api: GovernanceApi; projectId: string; whyId?: string } & OfLibrary) {
  const tellRoute = useOtherLibrary(onOtherLibrary);
  const [running, setRunning] = useState(false);
  const [outcome, setOutcome] = useState<{ made: true; warnings: string[] } | { error: string } | null>(null);
  // A ref, not state: a double click fires before the button re-renders (N8, R113).
  const sending = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);
  const backUp = async () => {
    if (sending.current || whyId) return;
    sending.current = true;
    setRunning(true);
    setOutcome(null);
    try {
      const { backup } = await api.backUpNow(projectId, libraryId);
      if (alive.current) setOutcome({ made: true, warnings: backup.warnings ?? [] });
    } catch (err) {
      if (alive.current) setOutcome({ error: errorText(err, "That could not be done. Try again.") });
      tellRoute(err);
    } finally {
      sending.current = false;
      if (alive.current) setRunning(false);
    }
  };
  return (
    <div className="ao-actions">
      <button type="button" disabled={!!whyId} aria-describedby={whyId} aria-disabled={running || undefined} onClick={() => void backUp()}>
        {running ? "Backing up…" : "Back up now"}
      </button>
      {/* Review I1, review 2 M1: what the backup itself warns of, below the success line and announced with it (inside its
          status region), in the route's own words. */}
      <div role="status">
        {outcome && "made" in outcome ? "A backup of this project was made." : null}
        {outcome && "made" in outcome
          ? outcome.warnings.map((w, i) => (
              <p key={i} className="ao-warning">
                <UserText>{w}</UserText>
              </p>
            ))
          : null}
      </div>
      {outcome && "error" in outcome ? (
        <p role="alert" className="ao-warning">
          <UserText>{outcome.error}</UserText>
        </p>
      ) : null}
    </div>
  );
}

/** The service's readability answer, as given (lists default to empty). */
function readabilityOf(g: Partial<GovernanceReadability>): GovernanceReadability {
  // FR-672: only the kinds this screen can name (an older or newer service may send none, or others).
  const unmet = (g.unmet ?? []).filter((u) => (GOVERNANCE_UNMET as readonly string[]).includes(u));
  // FR-636: an older service sends no `notes` (its raw warnings are shown then).
  // R770: how many notes the service left out (a whole number, else none).
  const notesMore = typeof g.notesMore === "number" && Number.isSafeInteger(g.notesMore) && g.notesMore > 0 ? g.notesMore : 0;
  return {
    readable: g.readable !== false,
    issues: g.issues ?? [],
    warnings: g.warnings ?? [],
    unmet,
    // R770: only notes whose code and key are text (an element of a malformed or newer answer shows nothing).
    ...(Array.isArray(g.notes) ? { notes: (g.notes as unknown[]).filter(isNote) } : {}),
    ...(notesMore ? { notesMore } : {}),
  };
}

/** R770: a note the screen can say: an object whose `code` and `key` are text. */
function isNote(n: unknown): n is GovernanceNote {
  return typeof n === "object" && n !== null && typeof (n as GovernanceNote).code === "string" && typeof (n as GovernanceNote).key === "string";
}

/** FR-636: one note in plain words; a key the sentence names, and a note this screen does not know, show the key as text. */
function NoteLine({ note }: { note: GovernanceNote }) {
  const known = (GOVERNANCE_NOTE_CODES as readonly string[]).includes(note.code) ? (note.code as GovernanceNoteCode) : null;
  if (known && known !== "exception-unknown-control") return <>{GOVERNANCE_NOTE_LINES[known]}</>;
  return (
    <>
      {known ? GOVERNANCE_NOTE_LINES[known] : GOVERNANCE_NOTE_UNKNOWN_TEXT} <UserText>{note.key}</UserText>.
    </>
  );
}

/**
 * Rules the policy engine cannot read (an alert: every request in the project is refused), or the
 * notes from reading readable ones (R379 FR-A18, R58). The alert does not move focus.
 */
function RulesReadability({ readability, locked }: { readability: GovernanceReadability | null; locked: boolean }) {
  if (!readability) return null;
  if (!readability.readable) {
    return (
      <div role="alert" className="ao-warning">
        <p>{GOVERNANCE_UNREADABLE_TEXT}</p>
        {readability.issues.length ? (
          <ul className="ao-list">
            {readability.issues.map((issue, i) => (
              <li key={i}>
                <UserText>{issue}</UserText>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    );
  }
  const unmet = readability.unmet ?? [];
  // FR-672 (R397 g): readable rules this project cannot meet, said once in the same place, with the refusals' reason.
  const unmetNote = unmet.length ? (
    <div role="alert" className="ao-warning">
      <p>{GOVERNANCE_UNMET_TEXT}</p>
      <ul className="ao-list">
        {governanceUnmetLines(unmet).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  ) : null;
  // FR-636: the lines of the rules file the app does not use as written, in plain sentences (raw lines from an older
  // service); a locked project shows nothing of them.
  const notes = readability.notes;
  if (locked || !(notes ? notes.length : readability.warnings.length)) return unmetNote;
  // R770: the notes beyond those shown, with those the service left out.
  const more = notes ? Math.max(0, notes.length - GOVERNANCE_NOTES_SHOWN) + (readability.notesMore ?? 0) : 0;
  return (
    <>
      {unmetNote}
      <div className="ao-hint">
        <p>{GOVERNANCE_WARNINGS_TEXT}</p>
        <ul className="ao-list">
          {notes ? (
            <>
              {notes.slice(0, GOVERNANCE_NOTES_SHOWN).map((n, i) => (
                <li key={i}>
                  <NoteLine note={n} />
                </li>
              ))}
              {more > 0 ? <li>{andMoreText(more)}</li> : null}
            </>
          ) : (
            readability.warnings.map((w, i) => (
              <li key={i}>
                <UserText>{w}</UserText>
              </li>
            ))
          )}
        </ul>
      </div>
    </>
  );
}

function Required({ cfg, control }: { cfg: Config | null; control: string }) {
  const by = cfg ? requiredBy(cfg, control) : [];
  if (!by.length) return null;
  return <span className="ao-gov-req">Required by {by.map((b) => PROFILE_LABEL[b.profile]).join(", ")}</span>;
}

/** Profile rules that are not a single value (vendor agreements, cloud folders), for the selected profiles. */
function ProfileNotes({ cfg, rules }: { cfg: Config | null; rules: Partial<Record<Profile, string>> }) {
  const list = (cfg?.profiles ?? []).filter((p) => forProfile(rules, p));
  if (!list.length) return null;
  return (
    <ul className="ao-list">
      {list.map((p) => (
        <li key={p}>
          <span className="ao-gov-req">Required by {PROFILE_LABEL[p]}</span> {PROFILE_LABEL[p]}: {rules[p]}
        </li>
      ))}
    </ul>
  );
}

function ControlCard({ title, controls, children, violations }: { title: string; controls: string[]; children: ReactNode; violations: Violation[] }) {
  const id = useId();
  const list = violations.filter((v) => controls.some((c) => v.control === c || v.control.startsWith(`${c}.`)));
  return (
    <section className="ao-card" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {children}
      {list.length ? (
        <ul className="ao-violations">
          {list.map((v, i) => (
            <li key={i} className="ao-warning">
              {v.control}: {PROFILE_LABEL[v.profile]} requires {describe(v.required)} (this asks for {describe(v.actual)})
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/**
 * The project's capture methods (D11): every method the rules know, in plain words, written to
 * `captureMethods` through the same governed change as the other controls. Next to the methods that
 * capture from the web it says what else a capture needs before it will run (R41), and offers the
 * default legal bases those captures use when none is given with them. Under the methods for files and other programs it
 * offers the default for files a person adds themselves (FR-845).
 */
function CaptureMethods({
  cfg,
  disabled,
  encrypted,
  whyId,
  cancelled,
  onChange,
  onClearDefault,
  projectZone,
}: {
  cfg: Config | null;
  disabled: boolean;
  encrypted: boolean | undefined;
  /** The project's time zone as last read (null: none set, or not read yet): "today" is read in it (FR-808). */
  projectZone: string | null;
  /** The element saying why the rules cannot be changed now. */
  whyId?: string;
  /** Changes when a reason dialog is cancelled: the default legal basis field is reset from the rules. */
  cancelled: number;
  onChange: (control: string, value: unknown, said?: ReactNode, write?: (text: string) => string) => void;
  /** `write`, when given, makes the edit in place of taking `path` out. */
  onClearDefault: (path: string, write?: (text: string) => string) => void;
}) {
  const id = useId();
  const readable = useReadableNote(encrypted, READABLE_SCOPE_TEXT);
  const filesBasis = getPath(cfg, FILES_BASIS_PATH);
  const on = new Set(cfg?.captureMethods ?? []);
  const allNeeds = cfg ? captureNeeds(cfg, protocolToday(projectZone)) : [];
  // The extension guidance points down to the defaults. Pasted addresses point back up to them.
  const needs = allNeeds.filter((need) => need !== PASTED_PAGE_NEED);
  const needsPage = allNeeds.includes(PASTED_PAGE_NEED);
  const showGeneral = needs.length > 0 || !needsPage;
  const toggle = (m: CaptureMethod, checked: boolean) => {
    if (!cfg) return;
    const next = CAPTURE_METHODS.filter((x) => (x === m ? checked : on.has(x)));
    // Methods the rules file names that this version does not know are kept as written.
    const unknown = cfg.captureMethods.filter((x) => !(CAPTURE_METHODS as readonly string[]).includes(x));
    onChange("captureMethods", [...next, ...unknown], `${checked ? "Allowing" : "Not allowing"} “${CAPTURE_LABEL[m]}”`);
  };
  const box = (m: CaptureMethod, describedBy?: string) => (
    <label key={m} className="ao-choice">
      <input type="checkbox" disabled={disabled || (m === "page_fetch" && !on.has(m) && typeof encrypted !== "boolean")} checked={on.has(m)} aria-describedby={describedBy} onChange={(e) => toggle(m, e.target.checked)} />
      {CAPTURE_LABEL[m]}
    </label>
  );
  return (
    <>
      <p className="ao-hint">How sources may come into this project. A method that is not ticked is refused, whoever asks: the Capture screen, the browser extension or an import.</p>
      <fieldset className="ao-fieldset" aria-describedby={whyId}>
        <legend>How sources may come in from the web</legend>
        {WEB_CAPTURE_METHODS.map((m) => {
          const descriptions = [];
          const copyNoticeId = encrypted && m === "page_fetch" ? `${id}-page-copy` : undefined;
          if (showGeneral) descriptions.push(`${id}-needs`);
          if (needsPage && m === "page_fetch") descriptions.push(`${id}-page-need`);
          if (copyNoticeId) descriptions.push(copyNoticeId);
          return (
            <Fragment key={m}>
              {box(m, descriptions.join(" ") || undefined)}
              {copyNoticeId && <WorkingCopyNotice id={copyNoticeId} className="ao-hint" />}
            </Fragment>
          );
        })}
        {showGeneral && (
          <div id={`${id}-needs`} role="note" aria-labelledby={`${id}-needs-h`} className="ao-hint">
            <p id={`${id}-needs-h`}>What a capture from the web also needs before it will run:</p>
            {needs.length ? (
              <ul className="ao-list">
                {needs.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            ) : (
              <p>Nothing else under these rules.</p>
            )}
          </div>
        )}
        {[WEB_LEGAL_CATEGORY, PAGE_LEGAL_CATEGORY].map((category) => {
          const path = `consent.defaultLegalBasis.${category}`;
          const page = category === PAGE_LEGAL_CATEGORY;
          return (
            <CommitInput
              key={category}
              reset={cancelled}
              label={page ? WEB_PAGE_BASIS_LABEL : SOCIAL_MEDIA_BASIS_LABEL}
              hint="For example: Public task, GDPR Art. 6(1)(e). Setting or changing it loosens the rules, so it asks for a reason."
              disabled={disabled}
              value={cfg?.consent.defaultLegalBasis?.[category] ?? ""}
              onCommit={(v) => {
                if (!captureBasis(v)) return onClearDefault(path);
                onChange(path, v, page
                  ? <>{WEB_PAGE_BASIS_REASON_PREFIX}<UserText>{v}</UserText>”</>
                  : <>{SOCIAL_MEDIA_BASIS_REASON_PREFIX}<UserText>{v}</UserText>”</>);
              }}
            />
          );
        })}
        {needsPage && <p id={`${id}-page-need`} role="alert" className="ao-warning">{PASTED_PAGE_NEED}</p>}
        {cfg && pageBasisBorrowed(cfg) && (
          <p role="alert" className="ao-warning">
            {WEB_PAGE_BASIS_GOVERNANCE_WARNING}
          </p>
        )}
      </fieldset>
      <fieldset className="ao-fieldset" aria-describedby={whyId}>
        <legend>How sources may come in from files and other programs</legend>
        {CAPTURE_METHODS.filter((m) => !WEB_CAPTURE_METHODS.includes(m)).map((m) => box(m))}
        <CommitInput
          reset={cancelled}
          label={FILES_BASIS_LABEL}
          hint={FILES_BASIS_HINT}
          {...readable}
          disabled={disabled}
          value={typeof filesBasis === "string" ? filesBasis : ""}
          onCommit={(v) => {
            if (!captureBasis(v)) return onClearDefault(FILES_BASIS_PATH, (t) => writeFilesBasis(t, null));
            // The words of the general line, with the text typed through UserText.
            onChange(FILES_BASIS_PATH, v, <>Setting {FILES_BASIS_PATH} to <UserText>{describe(v)}</UserText></>, (t) => writeFilesBasis(t, v));
          }}
        />
      </fieldset>
    </>
  );
}

/** The data category of records made from typed references (the library's FIND_LEGAL_CATEGORY; plan Amendment A3). */
const FIND_LEGAL_CATEGORY = "reference-lookup";
/** The provider name a project's rules give Elicit under metadata lookups, with a vendor of that id (F12's report; R302 b). */
const ELICIT = "elicit";
const ELICIT_LABEL = "Elicit (a commercial service; it receives the words you type and nothing about this project)";
/** What the profiles' vendor rules mean for Elicit (core merge.ts: a vendor without the agreement is dropped). */
const ELICIT_PROFILE_NOTE: Partial<Record<Profile, string>> = {
  gdpr: "Under GDPR, Elicit is used only once its entry under vendors in governance.yaml records a data processing agreement (dpa: true).",
  hipaa: "Under HIPAA, Elicit is used only once its entry under vendors in governance.yaml records a business associate agreement (baa: true).",
};

/** Edits the YAML text in place with one parse, keeping comments and layout elsewhere. */
function editYaml(text: string, fn: (doc: Document) => void): string {
  const doc = opened(text);
  fn(doc);
  return String(doc);
}

/**
 * Elicit added to or taken out of `processing.metadata_lookup`: in the list as written when there is one (its other
 * entries untouched), else the list in force (`current`) written with or without it. Added, a vendor `elicit` is
 * declared unless one is already (an existing declaration, with its agreements, is kept as it is). Taken out, nothing
 * else changes: the vendors stay byte for byte (a declared vendor that no operation names allows nothing).
 */
/** Exactly the entry the Elicit box writes: `- id: elicit`, no other key, no comment or anchor anywhere on it. */
function isBoxEntry(v: unknown): boolean {
  if (!isMap(v) || v.items.length !== 1 || v.get("id") !== ELICIT) return false;
  const pair = v.items[0]!;
  const nodes = [v, pair.key, pair.value] as { comment?: string | null; commentBefore?: string | null; anchor?: string }[];
  return nodes.every((n) => !n || (!n.comment && !n.commentBefore && !n.anchor));
}

function writeElicit(text: string, on: boolean, current: string[], savedVendors: unknown): string {
  return editYaml(text, (doc) => {
    const path = ["processing", "metadata_lookup"];
    const list = ownLine(doc, path, on ? "add" : "set");
    const isElicit = (n: unknown) => {
      const node = isAlias(n) ? n.resolve(doc) : n;
      return isScalar(node) && node.value === ELICIT;
    };
    if (isSeq(list)) {
      if (on && !list.items.some(isElicit)) list.add(doc.createNode(ELICIT));
      if (!on) list.items = list.items.filter((n) => !isElicit(n));
    } else {
      const rest = current.filter((x) => x !== ELICIT);
      setLine(doc, path, on ? [...rest, ELICIT] : rest);
    }
    if (!on) {
      const vendors = doc.getIn(["vendors"], true);
      // R314 e: a vendor entry for Elicit that this draft added (the saved file had none) goes with the tick.
      if (vendorDeclared(savedVendors) || !isSeq(vendors)) return;
      // R316 c: only an entry that is exactly what the box writes (the id alone, no comment) goes; anything typed stays.
      const all = savedVendors === undefined && vendors.items.every(isBoxEntry);
      if (!all && !vendors.items.some(isBoxEntry)) return;
      ownLine(doc, ["vendors"], all ? "remove" : "add"); // FR-1170: a line that repeats the vendors keeps them
      if (all) doc.deleteIn(["vendors"]);
      else vendors.items = vendors.items.filter((v) => !isBoxEntry(v));
      return;
    }
    // FR-1170: Elicit is declared already, however the line is written: nothing there changes.
    if (vendorDeclared((doc.toJS() as { vendors?: unknown } | null)?.vendors)) return;
    const vendors = ownLine(doc, ["vendors"], "add");
    if (isSeq(vendors)) {
      vendors.add(doc.createNode({ id: ELICIT }));
    } else if (vendors === undefined || vendors === null || (isScalar(vendors) && vendors.value === null)) {
      setLine(doc, ["vendors"], [{ id: ELICIT }]);
    } else throw new Error("vendors is not a list"); // FR-1187: the lookup is not written without its vendor
  });
}

/** Whether a vendors list (as read) declares Elicit. */
const vendorDeclared = (vendors: unknown): boolean =>
  Array.isArray(vendors) && vendors.some((v) => typeof v === "object" && v !== null && (v as { id?: unknown }).id === ELICIT);

/**
 * Why the rules in force do not allow Elicit, from the service's own evaluation (R314 a): a violation of the saved rules
 * for `processing.metadata_lookup` whose file names Elicit and whose effective list drops it. The service gives the
 * profile that dropped it (core merge.ts: a vendor without the agreement the profile requires); its reason in words is
 * R314's. Empty when the service reports no such violation.
 */
const ELICIT_DROPPED_BY: Partial<Record<Profile, string>> = {
  gdpr: "under GDPR, a data processing agreement must be recorded for Elicit under vendors (dpa: true).",
  hipaa: "under HIPAA, a business associate agreement must be recorded for Elicit under vendors (baa: true).",
};
function elicitRefusals(violations: Violation[]): string[] {
  return violations
    .filter((v) => v.control === "processing.metadata_lookup" && Array.isArray(v.actual) && v.actual.includes(ELICIT) && Array.isArray(v.required) && !v.required.includes(ELICIT))
    .map((v) => ELICIT_DROPPED_BY[v.profile] ?? "");
}

/**
 * How Find and acquire may get works (Find and acquire Task F13; R225 2, R301, R302 b): the three ways, written to
 * `acquireMethods` through the same governed change as every other control (adding one is a loosening: a reason is
 * asked); Elicit, allowed per project by one box that writes what the "Metadata lookups" field of "Processing location"
 * writes (the provider `elicit`, with its vendor declared), so the two always agree; and the default legal basis for
 * records made from typed references.
 */
function FindAcquireWays({
  cfg,
  savedVendors,
  violations,
  unsaved,
  disabled,
  whyId,
  cancelled,
  onChange,
  onClearDefault,
}: {
  cfg: Config | null;
  /** The vendors of the saved rules (R314 e). */
  savedVendors: unknown;
  /** The service's violations of the saved rules (R314 a). */
  violations: Violation[];
  /** The form holds changes not yet saved: the service's verdict is about the saved rules only. */
  unsaved: boolean;
  disabled: boolean;
  whyId?: string;
  cancelled: number;
  onChange: (control: string, value: unknown, said?: ReactNode, write?: (text: string) => string) => void;
  onClearDefault: (path: string) => void;
}) {
  const id = useId();
  const listed = cfg?.acquireMethods ?? [];
  const on = new Set(listed);
  const toggle = (m: AcquireMethod, checked: boolean) => {
    if (!cfg) return;
    const next = ACQUIRE_METHODS.filter((x) => (x === m ? checked : on.has(x)));
    // Ways the rules file names that this version does not know are kept as written.
    const unknown = listed.filter((x) => !(ACQUIRE_METHODS as readonly string[]).includes(x));
    onChange("acquireMethods", [...next, ...unknown], `${checked ? "Allowing" : "Not allowing"} “${ACQUIRE_LABEL[m]}”`);
  };
  const lookups = cfg?.processing.metadata_lookup ?? [];
  const elicitOn = lookups.includes(ELICIT);
  const vendors = cfg ? getPath(cfg, "vendors") : undefined;
  const declared = vendorDeclared(vendors);
  const toggleElicit = (checked: boolean) => {
    if (!cfg) return;
    const next = checked ? [...lookups.filter((x) => x !== ELICIT), ELICIT] : lookups.filter((x) => x !== ELICIT);
    onChange("processing.metadata_lookup", next, `${checked ? "Allowing" : "Not allowing"} Elicit`, (t) => writeElicit(t, checked, lookups, savedVendors));
  };
  // The general note on GDPR and HIPAA is said only while the box is unticked: once ticked, the verdict below says it.
  const profileNotes = elicitOn ? [] : (cfg?.profiles ?? []).flatMap((p) => forProfile(ELICIT_PROFILE_NOTE, p) ?? []);
  const refusals = elicitRefusals(violations);
  const reasons = refusals.filter(Boolean).join(" ");
  const verdict: ReactNode = !elicitOn ? null : unsaved ? (
    "What this project's rules allow for Elicit is said here once the changes are saved."
  ) : refusals.length ? (
    reasons ? (
      <>
        <strong>Named, but NOT allowed:</strong> {reasons}
      </>
    ) : (
      // R316 a: no words for the profile (or none given): no reason is invented.
      <strong>Named, but NOT allowed by the rules in force.</strong>
    )
  ) : !on.has("reference_lookup") ? (
    // R316 b: Find and acquire does not ask Elicit where it may not look references up (the card's first box, above).
    "Named, but Find and acquire may not look references up in this project, so Elicit is not asked."
  ) : (
    "Allowed by this project's rules."
  );
  const basisPath = `consent.defaultLegalBasis.${FIND_LEGAL_CATEGORY}`;
  const basis = cfg?.consent.defaultLegalBasis?.[FIND_LEGAL_CATEGORY] ?? "";
  return (
    <>
      <fieldset className="ao-fieldset" aria-describedby={whyId}>
        <legend>Ways allowed in this project</legend>
        {ACQUIRE_METHODS.map((m) => (
          <label key={m} className="ao-choice">
            <input type="checkbox" disabled={disabled || !cfg} checked={on.has(m)} onChange={(e) => toggle(m, e.target.checked)} />
            {ACQUIRE_LABEL[m]}
          </label>
        ))}
      </fieldset>
      <p className="ao-hint">A file found for a record is never added without your confirmation.</p>
      <fieldset className="ao-fieldset" aria-describedby={whyId}>
        <legend>Search services that need this project's permission</legend>
        <label className="ao-choice">
          <input
            type="checkbox"
            disabled={disabled || !cfg}
            checked={elicitOn}
            aria-describedby={[verdict ? `${id}-elicit-verdict` : "", `${id}-elicit`, profileNotes.length ? `${id}-elicit-profiles` : "", elicitOn && !declared ? `${id}-elicit-undeclared` : ""].filter(Boolean).join(" ")}
            onChange={(e) => toggleElicit(e.target.checked)}
          />
          {ELICIT_LABEL}
        </label>
        {verdict ? (
          <p id={`${id}-elicit-verdict`} className={refusals.length && !unsaved ? "ao-warning" : "ao-hint"}>
            {verdict}
          </p>
        ) : null}
        <p id={`${id}-elicit`} className="ao-hint">
          The same setting as “elicit” in Metadata lookups under Processing location. Elicit is asked only when it is also switched on in Search sources and its key is saved there.
        </p>
        {elicitOn && !declared ? (
          <p id={`${id}-elicit-undeclared`} className="ao-warning">
            Elicit is named under Metadata lookups but not declared under vendors in governance.yaml, so these rules cannot be saved as they are. Untick the box and tick it again to declare it.
          </p>
        ) : null}
        {profileNotes.length ? (
          <ul id={`${id}-elicit-profiles`} className="ao-list">
            {profileNotes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        ) : null}
      </fieldset>
      <CommitInput
        reset={cancelled}
        label="Default legal basis for records made from typed references (recorded with each such record)"
        hint="For records made from references you type into Find and acquire. For example: Legitimate interest, GDPR Art. 6(1)(f). Setting or changing it loosens the rules, so it asks for a reason."
        disabled={disabled}
        value={basis}
        onCommit={(v) =>
          v
            ? onChange(
                basisPath,
                v,
                <>
                  Setting the default legal basis for records made from typed references to “<UserText>{v}</UserText>”
                </>,
              )
            : onClearDefault(basisPath)
        }
      />
    </>
  );
}

/**
 * One line of text, committed when the field loses focus or on Enter (a loosening asks for a reason once, not per
 * keystroke). `note` stands under the hint and is read out after it by its id, `describedBy` (useReadableNote).
 */
function CommitInput({ label, hint, describedBy, note, value, onCommit, disabled, reset }: { label: string; hint: string; describedBy?: string | undefined; note?: ReactNode; value: string; onCommit: (v: string) => void; disabled?: boolean; reset: number }) {
  const id = useId();
  const [draft, setDraft] = useState(value);
  // `reset` (the count of cancelled reason dialogs, and of resets when other rules are shown): the draft goes back to the
  // rules in place, not by a remount, so focus stays on the field (R468). In the commit that changed them (a layout
  // effect), so a field left just after it never commits the text typed on the rules before (FR-937).
  useLayoutEffect(() => setDraft(value), [value, reset]);
  const commit = () => {
    const next = draft.trim();
    if (next !== value.trim()) onCommit(next);
  };
  return (
    <div className="ao-field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="text"
        dir="auto"
        maxLength={2000}
        disabled={disabled}
        aria-describedby={describedBy ? `${id}-hint ${describedBy}` : `${id}-hint`}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
        }}
      />
      <p id={`${id}-hint`} className="ao-hint">
        {hint}
      </p>
      {note}
    </div>
  );
}

function CheckControl({ cfg, control, label, onChange, disabled }: { cfg: Config | null; control: string; label: string; onChange: (control: string, value: unknown) => void; disabled?: boolean }) {
  return (
    <div className="ao-field">
      <label className="ao-choice">
        <input type="checkbox" disabled={!cfg || disabled} checked={cfg ? getPath(cfg, control) === true : false} onChange={(e) => onChange(control, e.target.checked)} />
        {label}
      </label>
      <Required cfg={cfg} control={control} />
    </div>
  );
}

function TextField({ label, value, onChange, disabled, type = "text" }: { label: string; value: string; onChange: (v: string) => void; disabled?: boolean; type?: "text" | "date" }) {
  const id = useId();
  return (
    <div className="ao-field">
      <label htmlFor={id}>{label}</label>
      <input id={id} type={type} disabled={disabled} value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

/**
 * A comma-separated list, committed when the field loses focus or on Enter. `reset` is the count of
 * cancelled reason dialogs (and of resets when other rules are shown, FR-937): when it changes the draft goes back to the
 * rules as they are, so a list whose loosening was not recorded is not left showing it (FR-390). The field is not
 * remounted for this, so focus stays where it was (R468); the draft goes back in the commit that changed it (a layout
 * effect), as in `CommitInput`. What the field cannot show (a mapping, an empty entry) stays in the list (FR-1187, `listTyped`).
 */
function ListInput({ label, value, onCommit, disabled, reset, describedBy }: { label: string; value: unknown[]; onCommit: (v: unknown[]) => void; disabled?: boolean; reset: number; describedBy?: string }) {
  const id = useId();
  const joined = listText(value);
  const [draft, setDraft] = useState(joined);
  useLayoutEffect(() => setDraft(joined), [joined, reset]);
  const commit = () => {
    const next = listTyped(value, draft);
    if (next) onCommit(next);
  };
  return (
    <div className="ao-field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="text"
        disabled={disabled}
        aria-describedby={describedBy}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
        }}
      />
    </div>
  );
}

const size = (n: number) => (n < 1024 ? `${n} bytes` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** `whyId`: the element saying why nothing may be changed now (a locked project, a read-only library): adding is then off. */
function ProtocolDocuments({ api, projectId, whyId, libraryId, onOtherLibrary }: { api: GovernanceApi; projectId: string; whyId?: string } & OfLibrary) {
  const tellRoute = useOtherLibrary(onOtherLibrary);
  const [docs, setDocs] = useState<ProtocolDocument[]>([]);
  const [results, setResults] = useState<ProtocolDocumentResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.protocolDocuments(projectId, { libraryId }).then(
      (r) => setDocs(r.documents),
      (err: unknown) => {
        // Its own sentence, never the refusal's "…so nothing was changed.": a read changes nothing (R1088).
        setError("The approval documents could not be listed.");
        tellRoute(err);
      },
    );
  }, [api, projectId, libraryId, tellRoute]);
  const add = async (paths: string[]) => {
    if (whyId) return;
    try {
      const r = await api.addProtocolDocuments(projectId, paths, libraryId);
      setDocs(r.documents);
      setResults(r.results);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The documents could not be added.");
      tellRoute(err);
    }
  };
  return (
    <div className="ao-subsection">
      <h3>Approval documents</h3>
      {docs.length ? (
        <ul className="ao-list">
          {docs.map((d) => (
            <li key={d.name}>
              <UserText>{d.name}</UserText> <span className="ao-hint">{`${size(d.bytes)}${d.encrypted ? ", encrypted" : ""}`}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="ao-hint">No approval documents yet.</p>
      )}
      <FileDrop prompt="Drop approval documents here (PDF, Word, OpenDocument, plain text or images, up to 100 MB each; kept in the project's protocol folder)." fieldLabel="Or add a document by its full path" disabled={!!whyId} onPaths={(p) => void add(p)} />
      {results ? (
        <ul className="ao-list" aria-label="Results of the last drop">
          {results.map((r, i) => (
            <li key={i} className={r.outcome === "failed" ? "ao-deny" : undefined}>
              <UserText>{r.file}</UserText>
              {r.outcome === "added" ? ": added" : `: not added — ${r.reason ?? ""}`}
            </li>
          ))}
        </ul>
      ) : null}
      {error ? (
        <p role="alert" className="ao-warning">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/**
 * `whyId`: as for ProtocolDocuments; the time zone and destruction are then shown but off. `locked`: the project is
 * locked; its destruction certificates are then neither read nor shown, and nothing of them is kept (FR-770, R705).
 * `onOtherLibrary`: told when a destruction (FR-839), a save of the time zone or a read of the certificates (FR-1013) was
 * refused because another library is open, as the route is told of a refused save of the rules (R1088). `libraryId`: the
 * library the time zone and the certificates name, that of the rules shown; a destruction names its list's.
 */
function Retention({ api, projectId, whyId, locked = false, onZone, libraryId, onOtherLibrary, reloadKey = 0 }: { api: GovernanceApi; projectId: string; whyId?: string; locked?: boolean; reloadKey?: number; onZone?: (zone: string | null) => void } & OfLibrary) {
  const tellRoute = useOtherLibrary(onOtherLibrary);
  const [due, setDue] = useState<RetentionDue | null>(null);
  /** A failed destruction's sentence, and a failed list's: apart, so the list read after a refusal cannot hide the refusal. */
  const [error, setError] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  /**
   * The confirmation window, with the library whose list it was opened on (undefined: an older service's list) and that
   * list's files: the press names those, so a list read meanwhile and answered by another library never turns it to that
   * library or to its files (FR-839).
   */
  const [confirming, setConfirming] = useState<{ libraryId: string | undefined; assetIds: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  /**
   * The certificates made by "Destroy permanently" in this visit, for their project, oldest first: each shown in the list
   * at once and until a list answer holds it (FR-770, R705; review 2 Minor 1). Cleared at a lock.
   */
  const [made, setMade] = useState<{ projectId: string; answers: DestroyAnswer[] } | null>(null);
  useEffect(() => {
    if (locked) setMade(null);
  }, [locked]);
  // Another project: nothing of this one's certificates is kept.
  useEffect(() => setMade(null), [projectId]);
  /** Whether the project is locked now: an answer that arrives while it is, is dropped (R706 I1). */
  const lockedNow = useRef(locked);
  lockedNow.current = locked;
  const tzId = useId();
  // The project's time zone (R93): the retention date is read in it; null is UTC.
  const [zone, setZone] = useState<{ saved: string | null; input: string } | null>(null);
  // Another project: a zone typed for the last one is not carried over (the read below then takes the new answer).
  useEffect(() => setZone(null), [projectId]);
  const [tzBusy, setTzBusy] = useState(false);
  const [tzSaved, setTzSaved] = useState(false);
  const [tzError, setTzError] = useState<string | null>(null);
  const tzSending = useRef(false);
  const current = useRef({ projectId, live: true });
  current.current.projectId = projectId;
  useEffect(() => {
    current.current.live = true;
    return () => {
      current.current.live = false;
    };
  }, []);
  /** Only the latest read of the list is used, answered or failed: an older one says nothing of how it stands now (FR-655). */
  const reads = useLatestRead();
  const load = useCallback(() => {
    const read = reads.begin();
    api.retention(projectId).then(
      (r) => {
        if (!current.current.live || current.current.projectId !== projectId || !reads.settled(read)) return;
        setDue(r);
        setListError(null); // it was read, so an earlier failure to read it is over (FR-655)
        // A zone typed and not saved is kept (FR-843); the first read and the read after "Save time zone" take the answer's.
        setZone((z) => ({ saved: r.timeZone ?? null, input: z && z.input !== (z.saved ?? "") ? z.input : (r.timeZone ?? "") }));
      },
      (err: unknown) => {
        if (reads.settled(read)) setListError(err instanceof Error ? err.message : "What is due could not be listed.");
      },
    );
  }, [api, projectId, reads]);
  const saveZone = async () => {
    if (!zone || tzSending.current || whyId) return; // one request per click, however fast the clicks; none while nothing may change
    tzSending.current = true;
    const pid = projectId;
    const wanted = zone.input.trim() || null;
    setTzBusy(true);
    setTzSaved(false);
    setTzError(null);
    try {
      // Never the library of the list of what is due: that list may since have been answered by another one, while the zone
      // typed for this one is kept in the field.
      const r = await api.setTimeZone(pid, wanted, libraryId);
      if (!current.current.live || current.current.projectId !== pid) return; // a stale answer
      setZone({ saved: r.timeZone, input: r.timeZone ?? "" });
      onZone?.(r.timeZone); // FR-808: the capture card follows a zone saved here at once (its read is not the card's source)
      setTzSaved(true);
      load();
    } catch (err) {
      if (!current.current.live || current.current.projectId !== pid) return;
      setTzError(err instanceof Error ? err.message : "The time zone could not be saved.");
      tellRoute(err); // the list is not read again: the open library's would come under what was typed for this one
    } finally {
      tzSending.current = false;
      if (current.current.live) setTzBusy(false);
    }
  };
  // A successful "Save changes" in the parent changes `reloadKey`, and the list is read again (FR-843).
  useEffect(load, [load, reloadKey]);
  const assetIds = due?.due.flatMap((d) => d.assetIds) ?? [];
  const destroy = async () => {
    if (whyId || !confirming) return;
    setBusy(true);
    try {
      const pid = projectId;
      const answer = await api.destroyRaw(pid, confirming.assetIds, confirming.libraryId);
      // R706 I1: nothing of a locked project is kept; after the unlock the certificate comes through the list.
      if (current.current.live && current.current.projectId === pid && !lockedNow.current) setMade((m) => ({ projectId: pid, answers: [...(m?.projectId === pid ? m.answers : []), answer] }));
      setError(null); // FR-655: no earlier failure beside the new certificate
      setConfirming(null);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The raw data could not be destroyed.");
      setConfirming(null);
      // FR-839: another library is open, so nothing was changed, and the list shown is not the open library's. The route
      // finds out which one is open, as after a refused save of the rules (R1088), and the list is read again.
      if (otherLibraryOpen(err) && current.current.live) {
        onOtherLibrary?.();
        load();
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="ao-subsection">
      {zone ? (
        <div className="ao-field">
          <label htmlFor={`${tzId}-tz`}>The project's time zone (protocol and retention dates)</label>
          <input
            id={`${tzId}-tz`}
            type="text"
            maxLength={64}
            autoComplete="off"
            spellCheck={false}
            disabled={!!whyId}
            aria-describedby={[`${tzId}-tz-hint`, tzError ? `${tzId}-tz-error` : "", whyId ?? ""].filter(Boolean).join(" ")}
            {...(tzError ? { "aria-invalid": true } : {})}
            value={zone.input}
            onChange={(e) => {
              const input = e.target.value;
              setZone((z) => (z ? { ...z, input } : z));
              setTzSaved(false);
              setTzError(null);
            }}
          />
          <p id={`${tzId}-tz-hint`} className="ao-hint">
            A time zone name such as Europe/Berlin or America/New_York. When set, the protocol's dates and the retention date are both read in it. Empty: protocol dates follow this computer's
            time zone, and the retention date is read in UTC. Changing the time zone moves the moment the retention date takes effect, by up to a day either way.
          </p>
          <button type="button" disabled={tzBusy || !!whyId} aria-describedby={whyId} onClick={() => void saveZone()}>
            Save time zone
          </button>
          <p role="status" className="ao-hint">
            {tzSaved ? "Saved. " : ""}
            {zone.saved ? (
              <>
                The project's dates are read in <UserText>{zone.saved}</UserText>.
              </>
            ) : (
              "No time zone is set: protocol dates in this computer's time zone, the retention date in UTC."
            )}
          </p>
          {tzError ? (
            <p role="alert" id={`${tzId}-tz-error`} className="ao-warning">
              {tzError}
            </p>
          ) : null}
        </div>
      ) : null}
      <h3>Due for destruction</h3>
      {due === null ? (
        <p role="status">Checking…</p>
      ) : due.due.length === 0 ? (
        <p className="ao-hint">Nothing is due for destruction.</p>
      ) : (
        <ul className="ao-list">
          {due.due.map((d) => (
            <li key={d.sourceId}>
              <UserText>{d.title}</UserText> <span className="ao-hint">({d.assetIds.length === 1 ? "1 file" : `${d.assetIds.length} files`})</span>
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="ao-danger" disabled={!assetIds.length || !!whyId} aria-describedby={whyId} onClick={() => setConfirming({ libraryId: due?.libraryId, assetIds })}>
        Destroy raw data
      </button>
      {error ? (
        <p role="alert" className="ao-warning">
          {error}
        </p>
      ) : null}
      {listError ? (
        <p role="alert" className="ao-warning">
          {listError}
        </p>
      ) : null}
      {confirming ? (
        <ConfirmDialog title="Destroy raw data" word="destroy" action="Destroy permanently" busy={busy} onConfirm={() => void destroy()} onCancel={() => setConfirming(null)}>
          <p>
            {confirming.assetIds.length === 1 ? "1 raw original" : `${confirming.assetIds.length} raw originals`} will be overwritten and deleted, with the copies in this app's backups. This cannot be undone. Transcripts and other text made from them are kept.
          </p>
        </ConfirmDialog>
      ) : null}
      {locked ? null : <Certificates key={projectId} api={api} projectId={projectId} libraryId={libraryId} onOtherLibrary={onOtherLibrary} made={made?.projectId === projectId ? made.answers : NONE_MADE} />}
    </div>
  );
}

const NONE_MADE: readonly DestroyAnswer[] = [];

/** One certificate as the list draws it: the route's record, or the answer of a destruction just made. */
type CertificateEntry = CertificateForReading & { certificate?: Record<string, unknown>; original?: Record<string, unknown> };

/**
 * The certificate a destruction just answered with: no `verified` (R709: its standing is said only from the route's
 * verification, once the list read again after the destruction holds it; the route's record then replaces it).
 */
const entryOfAnswer = (a: DestroyAnswer): CertificateEntry => ({
  certificateFile: a.certificateFile,
  certificate: a.certificate,
  ...(a.original ? { original: a.original } : {}),
  amendments: a.amendments ?? [],
});

/** Newest first: by the time of the destruction, then by the file's name (a second certificate of one minute is " (2)"). */
const whenOf = (e: CertificateEntry) => {
  const at = (e.original ?? e.certificate)?.at;
  return typeof at === "string" ? at : "";
};
const newestFirst = (a: CertificateEntry, b: CertificateEntry) => whenOf(b).localeCompare(whenOf(a)) || b.certificateFile.localeCompare(a.certificateFile);
const fileName = (rel: string) => rel.slice(rel.lastIndexOf("/") + 1);

/**
 * FR-770 (R705 a): the project's destruction certificates (GET …/retention/certificates), newest first, each drawn by
 * CertificateReading. `made`: the certificates destructions of this visit answered with, oldest first; each is shown at
 * once and only once, until a list answer holds its file (the route's record then takes its place); a failed read hides
 * none. Not rendered while the project is locked: nothing of it is kept then.
 */
function Certificates({ api, projectId, made, libraryId, onOtherLibrary }: { api: GovernanceApi; projectId: string; made: readonly DestroyAnswer[] } & OfLibrary) {
  const tellRoute = useOtherLibrary(onOtherLibrary);
  const [listed, setListed] = useState<CertificateEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  /** A read of the list is on its way (R709: the just-made certificate's standing waits for it). */
  const [checking, setChecking] = useState(false);
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const reads = useLatestRead();
  /** `keep`: the list already shown stays while it is read again (after a destruction, R709). */
  const load = useCallback(
    async (keep = false) => {
      const signal = reads.begin();
      setFailed(false);
      setChecking(true);
      if (!keep) setListed(null);
      try {
        const r = await api.certificates(projectId, { signal, libraryId });
        if (!reads.settled(signal)) return;
        setListed(r.certificates.map((c) => ({ ...c })));
        setChecking(false);
      } catch (err) {
        if (!reads.settled(signal)) return;
        setFailed(true);
        setChecking(false);
        tellRoute(err);
      }
    },
    [api, projectId, reads, libraryId, tellRoute],
  );
  useEffect(() => {
    void load();
  }, [load]);
  // R709: after each destruction's answer, the list is read once more, so the route says how the new certificate stands.
  // A lock or a project change unmounts this list, which cancels the read (useLatestRead).
  const newest = made.at(-1);
  const reread = useRef(newest);
  useEffect(() => {
    if (!newest || newest === reread.current) return;
    reread.current = newest;
    void load(true);
  }, [newest, load]);
  const fresh = made.map(entryOfAnswer).filter((f, i, all) => !listed?.some((e) => e.certificateFile === f.certificateFile) && all.findIndex((x) => x.certificateFile === f.certificateFile) === i);
  const focusFile = newest?.certificateFile;
  const shown = [...fresh, ...(listed ?? [])].sort(newestFirst);
  return (
    <section aria-labelledby={headingId}>
      <h3 id={headingId} ref={heading} tabIndex={-1}>
        {CERTIFICATE_READING_TEXT.heading}
      </h3>
      {failed ? (
        <>
          <p role="alert" className="ao-warning">
            {CERTIFICATE_READING_TEXT.readFailed}
          </p>
          <TryAgain focusTo={heading} onPress={() => (reads.out() ? undefined : void load(listed !== null))} />
        </>
      ) : listed === null ? (
        <p role="status">Checking…</p>
      ) : null}
      {shown.map((e) => (
        <CertificateReading key={e.certificateFile} entry={e} focus={focusFile === e.certificateFile} checking={checking && listed !== null} />
      ))}
      {listed !== null && shown.length === 0 ? <p className="ao-hint">{CERTIFICATE_READING_TEXT.none}</p> : null}
    </section>
  );
}

/**
 * One destruction certificate as a person reads it (FR-770, R704 3, R705): what was destroyed and when, how its backups
 * stood at the destruction and each later change (backupsReading), the files' disagreement with the audit log, the
 * notice and the file; "Copy the reading" copies the same as plain text (certificateReadingText). `focus`: just made
 * by "Destroy permanently": its heading takes the focus (R467 I2). `checking`: the list is being read (R709: a
 * certificate with no verification yet says "Checking…" where its standing will be).
 */
function CertificateReading({ entry, focus, checking }: { entry: CertificateEntry; focus: boolean; checking: boolean }) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [copied, setCopied] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (focus) heading.current?.focus();
  }, [focus]);
  const c = entry.certificate ?? entry.original;
  const destroyed = destroyedParts(c);
  const notice = c?.notice;
  const standing = certificateStanding(entry);
  const copy = async () => {
    let said = CERTIFICATE_READING_TEXT.copied;
    try {
      if (!navigator.clipboard?.writeText) throw new Error("no clipboard");
      await navigator.clipboard.writeText(certificateReadingText(entry));
    } catch {
      said = CERTIFICATE_READING_TEXT.copyFailed;
    }
    setCopied(said);
  };
  return (
    <section className="ao-certificate" aria-labelledby={`${id}-title`}>
      <h4 id={`${id}-title`} ref={heading} tabIndex={-1}>
        {CERTIFICATE_READING_TEXT.certificate} <UserText>{fileName(entry.certificateFile)}</UserText>
      </h4>
      {destroyed ? (
        <p>
          <UserText>{destroyed.before}</UserText>
          <UserText>{destroyed.actor}</UserText>
          {destroyed.after}
        </p>
      ) : null}
      {entry.inheritedFrom ? <p className="ao-hint">{CERTIFICATE_READING_TEXT.inherited}</p> : null}
      {/* FR-770 (R704 3): how the backups stood at the destruction, then each later change, from the codes in the files. */}
      <ol className="ao-list">
        {backupsReading(entry.original ?? entry.certificate, entry.amendments).map((line, i) => (
          <li key={i}>
            {line.at ? (
              <>
                <time dateTime={line.at}>
                  <UserText>{line.at}</UserText>
                </time>{" "}
                —{" "}
              </>
            ) : null}
            <span>{line.text}</span>
            {line.unknownCode ? (
              <>
                {" "}
                (
                <code>
                  <UserText>{line.unknownCode}</UserText>
                </code>
                )
              </>
            ) : null}
          </li>
        ))}
      </ol>
      {/* R706 I2: one line on its standing: the route's problem; else confirmed, or not confirmed (a notice, not an alert).
          R709: none before the route's verification has answered; "Checking…" in its place while the list is read. One
          status element throughout, so that the outcome replacing "Checking…" is announced (review 2 Minor 2). */}
      <p role="status" {...(standing?.kind === "problem" ? { className: "ao-warning" } : standing?.kind === "unconfirmed" ? { className: "ao-hint" } : {})}>
        {!standing ? (checking ? "Checking…" : "") : standing.kind === "problem" ? <UserText>{standing.text}</UserText> : standing.text}
      </p>
      {typeof notice === "string" ? (
        <UserText as="p" className="ao-hint">
          {notice}
        </UserText>
      ) : null}
      <p>
        {CERTIFICATE_READING_TEXT.savedAs}{" "}
        <code>
          <UserText>{entry.certificateFile}</UserText>
        </code>
      </p>
      <button type="button" id={`${id}-copy`} aria-labelledby={`${id}-copy ${id}-title`} onClick={() => void copy()}>
        {CERTIFICATE_READING_TEXT.copy}
      </button>
      <p role="status">{copied ?? ""}</p>
    </section>
  );
}
