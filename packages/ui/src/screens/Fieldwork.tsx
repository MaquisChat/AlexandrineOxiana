/**
 * Fieldwork (spec 3.6, 5.3; R97, R117): participants (pseudonymous codes given automatically and
 * never changed), sessions and consent records, whose other details can be edited. A signed
 * consent form is attached by dropping it on its record (one at a time). Withdrawing a consent
 * keeps the record (marked withdrawn), is audited, and flags the participant's sources for review —
 * nothing is deleted. A participant or session can be deleted only when nothing links to it (asked
 * first); otherwise the service says what still does.
 */
import { eventDay } from "@ao/core/dates";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import type { ConsentRecord, GovernanceApi, LikelyPair, Participant, Session } from "../api/governance";
import { ApiClientError } from "../api/client";
import { allOrCancel, FIRST_READ_TIMEOUT_MS, isUnreachable, readWithin } from "../api/firstRead";
import { FileDrop } from "../components/FileDrop";
import { useLatestRead } from "../components/leaveSignals";
import { usePageRead } from "../components/PageReads";
import { TryAgain } from "../components/TryAgain";
import { READABLE_SCOPE_TEXT, useReadableNote } from "../components/ReadableNameNote";
import { ChoiceDialog, ReasonOptionalDialog } from "../components/ReasonDialog";
import { UserText } from "../components/UserText";
import { inAppLink, PATHS } from "../navigation";
import "./GovernanceScreens.css";

/** `headingRef`: the heading can take focus (tabIndex -1), e.g. after what had it was deleted. */
function Section({ title, children, headingRef }: { title: string; children: ReactNode; headingRef?: RefObject<HTMLHeadingElement | null> }) {
  const id = useId();
  return (
    <section className="ao-card" aria-labelledby={id}>
      <h2 id={id} ref={headingRef} tabIndex={headingRef ? -1 : undefined}>
        {title}
      </h2>
      {children}
    </section>
  );
}

function Field({ label, value, onChange, type = "text", required, describedBy }: { label: string; value: string; onChange: (v: string) => void; type?: "text" | "date"; required?: boolean; describedBy?: string | undefined }) {
  const id = useId();
  return (
    <>
      <label htmlFor={id}>{label}</label>
      <input id={id} type={type} required={required} value={value} aria-describedby={describedBy} onChange={(e) => onChange(e.target.value)} />
    </>
  );
}

function SessionEditor({ s, onSave, onCancel, busy }: { s: Session; onSave: (patch: { date?: string; place?: string | null; notes?: string | null }) => void; onCancel: () => void; busy: boolean }) {
  const [v, setV] = useState({ date: s.date, place: s.place ?? "", notes: s.notes ?? "" });
  /** FR-1070: what the form was filled with when it was opened. A place or notes that could not be shown are empty in it. */
  const filled = useRef(v);
  return (
    <form
      className="ao-field"
      onSubmit={(e) => {
        e.preventDefault();
        // Only what the person changed is sent (as FR-997), so that places and notes that were never shown stay. One that
        // the form showed and the person emptied is sent as none, and deleted.
        const changed = (field: keyof typeof v) => v[field] !== filled.current[field] && v[field].trim() !== filled.current[field];
        const patch = {
          ...(changed("date") ? { date: v.date } : {}),
          ...(changed("place") ? { place: v.place.trim() || null } : {}),
          ...(changed("notes") ? { notes: v.notes.trim() || null } : {}),
        };
        if (Object.keys(patch).length) onSave(patch);
        else onCancel();
      }}
    >
      <Field type="date" label="Date of this session" required value={v.date} onChange={(date) => setV({ ...v, date })} />
      <Field label="Place of this session" value={v.place} onChange={(place) => setV({ ...v, place })} />
      <Field label="Notes on this session" value={v.notes} onChange={(notes) => setV({ ...v, notes })} />
      <button type="submit" disabled={busy || !v.date}>
        Save session
      </button>
      <button type="button" onClick={onCancel}>
        Cancel
      </button>
    </form>
  );
}

function ConsentEditor({ c, onSave, onCancel, encrypted, busy }: { c: ConsentRecord; onSave: (patch: { scope: string; date: string; expires: string | null }) => void; onCancel: () => void; encrypted?: boolean | undefined; busy: boolean }) {
  const [v, setV] = useState({ scope: c.scope, date: c.date, expires: c.expires ?? "" });
  // R362 h: in an encrypted project the scope is kept where it can be read without the passphrase.
  const readable = useReadableNote(encrypted, READABLE_SCOPE_TEXT);
  return (
    <form
      className="ao-field"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({ scope: v.scope.trim(), date: v.date, expires: v.expires || null });
      }}
    >
      <Field label="Scope of this consent" required value={v.scope} describedBy={readable.describedBy} onChange={(scope) => setV({ ...v, scope })} />
      {readable.note}
      <Field type="date" label="Date of this consent" required value={v.date} onChange={(date) => setV({ ...v, date })} />
      <Field type="date" label="Expiry of this consent" value={v.expires} onChange={(expires) => setV({ ...v, expires })} />
      <button type="submit" disabled={busy || !v.scope.trim() || !v.date}>
        Save consent
      </button>
      <button type="button" onClick={onCancel}>
        Cancel
      </button>
    </form>
  );
}

/** `encrypted`: the project is encrypted (R362 h: a consent's scope typed here says it can be read without the passphrase). */
/** The last part of a dropped file's path: its name, never the folders it is in (FR-168). */
const fileName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

/** R463 M4: why a signed form cannot be detached here. */
export const DETACH_READ_ONLY = "This library is open read-only here, so a signed form cannot be detached.";

/** R773 (I3): at most this many likely-pair notes are shown; beyond them one line says how many more. */
export const MAX_PAIR_NOTES = 20;

/**
 * `readOnly`: the library is open read-only here; the detach is then not offered (R463 M4). `firstReadMs` (FR-756,
 * R579): how long the records are waited for before the read is given up (smaller in tests). `projectLocked`: the
 * route's word that the project is locked (encrypted, not unlocked), followed while the screen is open (R773, I3, as the
 * Governance form follows it): at a lock the pairs and the participants' details are cleared at once and the records are
 * read again; at an unlock they are read again.
 */
export function Fieldwork({
  api,
  projectId,
  encrypted,
  readOnly,
  firstReadMs = FIRST_READ_TIMEOUT_MS,
  projectLocked = false,
}: {
  api: GovernanceApi;
  projectId: string;
  encrypted?: boolean | undefined;
  readOnly?: boolean;
  firstReadMs?: number;
  projectLocked?: boolean | undefined;
}) {
  const readableScope = useReadableNote(encrypted, READABLE_SCOPE_TEXT);
  const [participants, setParticipants] = useState<Participant[] | null>(null);
  /** FR-677: the likely pairs the service says (only while the project is unlocked); nothing is merged. */
  const [pairs, setPairs] = useState<LikelyPair[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [consents, setConsents] = useState<ConsentRecord[]>([]);
  const [complete, setComplete] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /**
   * FR-756: the records' last read got no answer (none in time, or the service could not be reached): its sentence, with
   * "Try again". Kept apart from `error` (R605 M5): a re-read after an act, given up, never replaces the act's message.
   */
  const [unanswered, setUnanswered] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [result, setResult] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Participant | null>(null);
  /** The session whose deletion is asked about (R379, I4: never deleted at one press). */
  const [deletingSession, setDeletingSession] = useState<Session | null>(null);
  const sessionsHeading = useRef<HTMLHeadingElement>(null);
  /** Bumped after a session was deleted: focus goes to the Sessions heading (its button is gone). */
  const [sessionGone, setSessionGone] = useState(0);
  useEffect(() => {
    if (sessionGone) sessionsHeading.current?.focus();
  }, [sessionGone]);
  /** The same after a participant was deleted, and after a consent was withdrawn (its button goes) (R467 I2). */
  const participantsHeading = useRef<HTMLHeadingElement>(null);
  const [participantGone, setParticipantGone] = useState(0);
  useEffect(() => {
    if (participantGone) participantsHeading.current?.focus();
  }, [participantGone]);
  const consentsHeading = useRef<HTMLHeadingElement>(null);
  const [consentWithdrawn, setConsentWithdrawn] = useState(0);
  useEffect(() => {
    if (consentWithdrawn) consentsHeading.current?.focus();
  }, [consentWithdrawn]);
  const [busy, setBusy] = useState(false);
  const [withdrawing, setWithdrawing] = useState<ConsentRecord | null>(null);
  /** FR-160: the consent record whose signed form the researcher asked to detach (asked in a dialog, with a reason). */
  const [detaching, setDetaching] = useState<ConsentRecord | null>(null);
  /** R463 M3: the record whose form was just detached: once its drop zone is back, focus goes to the control that attaches a form. */
  const [detachedFrom, setDetachedFrom] = useState<string | null>(null);
  const attachAreas = useRef(new Map<string, HTMLDivElement>());
  /** A dropped form the service refused because it was detached from this record before (R119): offered for an explicit re-attach. */
  const [reattach, setReattach] = useState<{ consentId: string; path: string } | null>(null);
  /** FR-168: the re-attach offer takes focus when it appears, so that it is not missed (a screen reader reads it). */
  const reattachOffer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (reattach) reattachOffer.current?.focus();
  }, [reattach]);
  const [session, setSession] = useState({ date: "", place: "", notes: "", participantIds: [] as string[] });
  const [consent, setConsent] = useState({ participantId: "", scope: "", date: "", expires: "" });
  const ids = useId();

  /** The last change put sources in the review queue: the result links to it (Task 67). */
  const [flagged, setFlagged] = useState(false);
  /** R605 M3: one read at a time (a newer one replaces it), cancelled when the screen is left. */
  const reads = useLatestRead();
  const load = useCallback(async () => {
    const outer = reads.begin();
    try {
      // FR-756: the three reads are given up together after `firstReadMs` when they have not all settled; the failure of
      // one cancels the others at once (R605 M6).
      const [p, s, c] = await readWithin(
        (signal) => allOrCancel(signal, [(sg) => api.participants(projectId, { signal: sg }), (sg) => api.sessions(projectId, { signal: sg }), (sg) => api.consents(projectId, { signal: sg })]),
        firstReadMs,
        outer,
      );
      if (!reads.settled(outer)) return;
      setParticipants(p.participants);
      setPairs(p.likelyPairs ?? []);
      setSessions(s.sessions);
      setConsents(c.consents);
      setComplete(p.complete && s.complete && c.complete);
      setUnanswered(null);
    } catch (err) {
      if (!reads.settled(outer)) return;
      // A pending focus target must never fire later, by surprise (n2).
      setDetachedFrom(null);
      if (isUnreachable(err)) setUnanswered((err as Error).message);
      else {
        setUnanswered(null);
        setError(err instanceof Error ? err.message : "The fieldwork records could not be loaded.");
      }
    }
  }, [api, projectId, firstReadMs, reads]);
  useEffect(() => {
    void load();
  }, [load]);
  // R773 (I3): a lock (or an unlock) from another window, as the route follows it. At a lock nothing identifying is
  // kept: the pairs and the participants' details are cleared before the locked records are read again.
  const lockSeen = useRef(projectLocked);
  useEffect(() => {
    if (lockSeen.current === projectLocked) return;
    lockSeen.current = projectLocked;
    if (projectLocked) {
      setPairs([]);
      setParticipants((ps) => ps && ps.map(({ details: _details, ...p }) => p));
      setComplete(false);
    }
    void load();
  }, [projectLocked, load]);
  // R605 I2: one sentence and one "Try again" for the page (with the route's list of projects).
  const { yields, retryAll, handFocus } = usePageRead("fieldwork", {
    sentence: unanswered ?? undefined,
    out: reads.out,
    retry: () => {
      setUnanswered(null);
      void load();
    },
  });

  /** A request of this screen is running (R379, I3): a second press, a doubled submit or a held key is not taken. */
  const busyRef = useRef(false);
  /** Where focus was when the request started: it goes back there once the controls are enabled again. */
  const focusBack = useRef<HTMLElement | null>(null);

  /**
   * Runs a change, shows its error (if any) and reloads the records — one at a time (R379, I3): a
   * call while one runs is ignored (a consent record can never be deleted, a participant's code is
   * used up for good), and every control that starts a request is disabled meanwhile.
   */
  const run = async (fn: () => Promise<string | void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    focusBack.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    setError(null);
    setUnanswered(null);
    setResult(null);
    setFlagged(false);
    setBusy(true);
    try {
      const msg = await fn();
      if (msg) setResult(msg);
    } catch (err) {
      setError(err instanceof Error ? err.message : "That could not be done.");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
    await load();
  };

  // The request ended and the controls are back: focus returns to where it was (disabling a focused
  // button drops focus in the browsers). A control still disabled (an emptied form) hands it to its
  // form's first field; one that is gone (a dialog closed meanwhile) is left to the dialog.
  useEffect(() => {
    if (busy) return;
    const el = focusBack.current;
    focusBack.current = null;
    if (!el || !el.isConnected) return;
    const lost = document.activeElement === null || document.activeElement === document.body || document.activeElement === el;
    if (!lost) return;
    if (!(el as HTMLButtonElement).disabled) {
      if (document.activeElement !== el) el.focus();
      return;
    }
    const first = el.closest("form")?.querySelector<HTMLElement>("input:not([disabled]), select:not([disabled]), textarea:not([disabled])");
    first?.focus();
  }, [busy]);

  useEffect(() => {
    if (!detachedFrom || busy) return;
    const area = attachAreas.current.get(detachedFrom);
    if (!area) return;
    setDetachedFrom(null);
    area.querySelector<HTMLElement>("button:not(:disabled), input:not(:disabled)")?.focus();
  }, [detachedFrom, busy, consents]);

  const codeOf = (id: string) => participants?.find((p) => p.id === id)?.code ?? "(removed participant)";

  if (!participants) {
    return (
      <main className="ao-screen">
        <h1 ref={headingRef} tabIndex={-1}>
          Fieldwork
        </h1>
        {error ? (
          <p role="alert" className="ao-warning">
            {error}
          </p>
        ) : null}
        {unanswered && !yields ? (
          <p role="alert" className="ao-warning">
            {unanswered}
          </p>
        ) : null}
        {!error && !unanswered && <p role="status">Loading…</p>}
        {unanswered && !yields && <TryAgain focusTo={headingRef} onPress={retryAll} onGoneWithFocus={handFocus} />}
      </main>
    );
  }

  return (
    <main className="ao-screen">
      <h1 ref={headingRef} tabIndex={-1}>
        Fieldwork
      </h1>
      {!complete ? <p className="ao-hint">This project is locked: identifying details, places and notes are hidden until it is unlocked.</p> : null}
      {error ? (
        <p role="alert" className="ao-warning">
          {error}
        </p>
      ) : null}
      {unanswered && !yields ? (
        <p role="alert" className="ao-warning">
          {unanswered}
        </p>
      ) : null}
      {unanswered && !yields && <TryAgain focusTo={headingRef} onPress={retryAll} onGoneWithFocus={handFocus} />}
      {result ? (
        <p role="status" aria-label="Fieldwork result" className="ao-ok">
          {result}
        </p>
      ) : null}
      {result && flagged ? (
        <p>
          <a href={`${PATHS.reviewQueue}?project=${encodeURIComponent(projectId)}`} onClick={inAppLink}>
            Open the review queue
          </a>
        </p>
      ) : null}

      <Section title="Participants" headingRef={participantsHeading}>
        <ul className="ao-list">
          {participants.map((p) => (
            <li key={p.id} className="ao-field">
              <UserText>{p.code}</UserText>
              <span className="ao-hint">{p.consentIds.length === 1 ? "1 consent record" : `${p.consentIds.length} consent records`}</span>
              <button type="button" aria-label={`Delete ${p.code}`} disabled={busy} onClick={() => setDeleting(p)}>
                Delete
              </button>
            </li>
          ))}
        </ul>
        <button type="button" disabled={busy} onClick={() => void run(async () => void (await api.createParticipant(projectId, {})))}>
          Add participant
        </button>
        <p className="ao-hint">Each participant gets the next code (P-001, P-002, …). A code is never changed or given to anyone else; identifying details stay out of citations and file names.</p>
        {pairs.slice(0, MAX_PAIR_NOTES).map(([a, b]) => (
          <p key={`${a} ${b}`} role="note" className="ao-hint">
            <UserText>{a}</UserText> and <UserText>{b}</UserText> may be the same person: their names are the same or differ only in capitals, accents, marks, spacing or
            punctuation, or as a handle and a name. They are kept as two participants, each with its own code, sources and consent records; nothing has been merged, and
            this screen cannot merge them.
          </p>
        ))}
        {pairs.length > MAX_PAIR_NOTES ? <p className="ao-hint">{pairs.length - MAX_PAIR_NOTES === 1 ? "and 1 more pair." : `and ${pairs.length - MAX_PAIR_NOTES} more pairs.`}</p> : null}
        {/* FR-699 (b), FR-702: the stated limits of the name matching, as what to check in an export. */}
        <p className="ao-hint">
          Names are replaced by codes in citations, exports and file names, but not every way of writing a name is found. When you check an export, look for:
        </p>
        <ul className="ao-hint" aria-label="What to check in an export">
          <li>a first name alone inside another author&apos;s or organisation&apos;s name (“Friends of Rosa”): it is kept as written;</li>
          <li>a name of three letters or fewer, alone or in a pair (“Li”, or “Li Na” out of “Wang Li Na”): it may be left as written;</li>
          <li>
            a Korean name written with a space between every syllable (“<span lang="ko">김 민 수</span>”): it is not replaced;
          </li>
          <li>a first name or a family name alone, when two participants&apos; names differ only in accents: it is given the code of the participant the source belongs to;</li>
          <li>the interviewer&apos;s own name: it is replaced by a code when it contains a participant&apos;s whole name;</li>
          <li>a word with an invisible (soft) hyphen in it: its parts are read as separate words, so a participant&apos;s name inside it may be replaced.</li>
        </ul>
      </Section>

      <Section title="Sessions" headingRef={sessionsHeading}>
        <ul className="ao-list">
          {sessions.map((s) =>
            editing === s.id ? (
              <li key={s.id}>
                <SessionEditor
                  s={s}
                  busy={busy}
                  onCancel={() => setEditing(null)}
                  onSave={(patch) => {
                    setEditing(null);
                    void run(async () => void (await api.updateSession(projectId, s.id, patch)));
                  }}
                />
              </li>
            ) : (
              <li key={s.id} className="ao-field">
                <UserText>{s.date}</UserText>
                {s.place ? <UserText>{s.place}</UserText> : null}
                <span className="ao-hint">
                  {s.participantIds.map((pid) => (
                    <UserText key={pid}>{codeOf(pid)} </UserText>
                  ))}
                </span>
                <button type="button" aria-label={`Edit the session of ${s.date}`} onClick={() => setEditing(s.id)}>
                  Edit
                </button>
                <button type="button" aria-label={`Delete the session of ${s.date}`} disabled={busy} onClick={() => setDeletingSession(s)}>
                  Delete
                </button>
              </li>
            ),
          )}
        </ul>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const body = {
              date: session.date,
              ...(session.place.trim() ? { place: session.place.trim() } : {}),
              ...(session.notes.trim() ? { notes: session.notes.trim() } : {}),
              participantIds: session.participantIds,
            };
            void run(async () => {
              await api.createSession(projectId, body);
              setSession({ date: "", place: "", notes: "", participantIds: [] });
            });
          }}
        >
          <div className="ao-field">
            <label htmlFor={`${ids}-sdate`}>Date</label>
            <input id={`${ids}-sdate`} type="date" required value={session.date} onChange={(e) => setSession({ ...session, date: e.target.value })} />
            <label htmlFor={`${ids}-splace`}>Place</label>
            <input id={`${ids}-splace`} type="text" value={session.place} onChange={(e) => setSession({ ...session, place: e.target.value })} />
          </div>
          {participants.length ? (
            <fieldset className="ao-fieldset">
              <legend>Participants in this session</legend>
              {participants.map((p) => (
                <label key={p.id} className="ao-choice">
                  <input
                    type="checkbox"
                    checked={session.participantIds.includes(p.id)}
                    onChange={(e) =>
                      setSession({ ...session, participantIds: e.target.checked ? [...session.participantIds, p.id] : session.participantIds.filter((x) => x !== p.id) })
                    }
                  />
                  <UserText>{p.code}</UserText>
                </label>
              ))}
            </fieldset>
          ) : null}
          <label className="ao-stack">
            Notes
            <textarea rows={2} value={session.notes} onChange={(e) => setSession({ ...session, notes: e.target.value })} />
          </label>
          <button type="submit" disabled={busy || !session.date}>
            Add session
          </button>
        </form>
      </Section>

      <Section title="Consent records" headingRef={consentsHeading}>
        <ul className="ao-list">
          {consents.map((c) => (
            <li key={c.id}>
              {editing === c.id ? (
                <ConsentEditor
                  busy={busy}
                  encrypted={encrypted}
                  c={c}
                  onCancel={() => setEditing(null)}
                  onSave={(patch) => {
                    setEditing(null);
                    void run(async () => void (await api.updateConsent(projectId, c.id, patch)));
                  }}
                />
              ) : (
                <div className="ao-field">
                  <UserText>{codeOf(c.participantId)}</UserText>
                  <UserText>{c.scope}</UserText>
                  <UserText>{c.date}</UserText>
                  {c.expires ? (
                    <span>
                      expires <UserText>{c.expires}</UserText>
                    </span>
                  ) : null}
                  {c.withdrawn ? (
                    <strong className="ao-deny">
                      Withdrawn on <UserText>{eventDay(c.withdrawn.at)}</UserText>
                    </strong>
                  ) : (
                    <>
                      <button type="button" aria-label={`Edit consent of ${codeOf(c.participantId)}`} onClick={() => setEditing(c.id)}>
                        Edit
                      </button>
                      <button type="button" className="ao-danger" aria-label={`Withdraw consent of ${codeOf(c.participantId)}`} disabled={busy} onClick={() => setWithdrawing(c)}>
                        Withdraw
                      </button>
                    </>
                  )}
                </div>
              )}
              {c.documentAssetId ? (
                <p className="ao-hint">
                  Signed form attached.
                  {!c.withdrawn && readOnly ? (
                    <>
                      {" "}
                      <span>{DETACH_READ_ONLY}</span>
                    </>
                  ) : !c.withdrawn ? (
                    <>
                      {" "}
                      <button type="button" aria-label={`Detach the signed form of ${codeOf(c.participantId)}…`} disabled={busy} onClick={() => setDetaching(c)}>
                        Detach the form…
                      </button>
                    </>
                  ) : null}
                </p>
              ) : !c.withdrawn ? (
                <div
                  ref={(el) => {
                    if (el) attachAreas.current.set(c.id, el);
                    else attachAreas.current.delete(c.id);
                  }}
                >
                  <FileDrop
                    prompt="Drop the signed consent form here (a PDF or an image, up to 100 MB)."
                    fieldLabel="Or add the form by its full path"
                    single={{ message: "Drop one signed form at a time: each consent record holds one form. Nothing was added." }}
                    disabled={busy}
                    onPaths={(paths) =>
                      void run(async () => {
                        setReattach(null);
                        try {
                          const r = await api.attachConsentDocument(projectId, c.id, paths[0]!);
                          return r.note ? `Signed form attached. ${r.note}` : undefined;
                        } catch (err) {
                          if (err instanceof ApiClientError && err.reason === "detached-form") {
                            setReattach({ consentId: c.id, path: paths[0]! });
                            return;
                          }
                          throw err;
                        }
                      })
                    }
                  />
                </div>
              ) : null}
              {reattach?.consentId === c.id && !c.documentAssetId && (
                <div ref={reattachOffer} tabIndex={-1} role="group" aria-label={`Re-attach the signed form of ${codeOf(c.participantId)}?`} className="ao-field">
                  <span>
                    “<UserText>{fileName(reattach.path)}</UserText>” was detached from this consent record before. Re-attach it? Re-attaching is recorded in the project&apos;s audit log.
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      const { path } = reattach;
                      void run(async () => {
                        const r = await api.attachConsentDocument(projectId, c.id, path, true);
                        setReattach(null);
                        return r.note ? `Signed form attached. ${r.note}` : undefined;
                      });
                    }}
                  >
                    Re-attach the form
                  </button>
                  <button type="button" disabled={busy} onClick={() => setReattach(null)}>
                    Cancel
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const body = { participantId: consent.participantId, scope: consent.scope.trim(), date: consent.date, ...(consent.expires ? { expires: consent.expires } : {}) };
            void run(async () => {
              await api.createConsent(projectId, body);
              setConsent({ participantId: "", scope: "", date: "", expires: "" });
            });
          }}
        >
          <div className="ao-field">
            <label htmlFor={`${ids}-cp`}>Participant</label>
            <select id={`${ids}-cp`} required value={consent.participantId} onChange={(e) => setConsent({ ...consent, participantId: e.target.value })}>
              <option value="">Choose…</option>
              {participants.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code}
                </option>
              ))}
            </select>
            <label htmlFor={`${ids}-cs`}>Scope</label>
            <input id={`${ids}-cs`} type="text" required value={consent.scope} aria-describedby={readableScope.describedBy} onChange={(e) => setConsent({ ...consent, scope: e.target.value })} />
            {readableScope.note}
          </div>
          <div className="ao-field">
            <label htmlFor={`${ids}-cd`}>Consent date</label>
            <input id={`${ids}-cd`} type="date" required value={consent.date} onChange={(e) => setConsent({ ...consent, date: e.target.value })} />
            <label htmlFor={`${ids}-ce`}>Expires</label>
            <input id={`${ids}-ce`} type="date" value={consent.expires} onChange={(e) => setConsent({ ...consent, expires: e.target.value })} />
          </div>
          <button type="submit" disabled={busy || !consent.participantId || !consent.scope.trim() || !consent.date}>
            Add consent record
          </button>
        </form>
      </Section>

      {deleting ? (
        <ChoiceDialog
          title={`Delete participant ${deleting.code}`}
          action="Delete"
          busy={busy}
          onCancel={() => setDeleting(null)}
          onConfirm={() => {
            const p = deleting;
            let gone = false;
            void run(async () => {
              await api.deleteParticipant(projectId, p.id);
              gone = true;
            }).finally(() => {
              setDeleting(null);
              if (gone) setParticipantGone((n) => n + 1);
            });
          }}
        >
          <p>
            <UserText>{deleting.code}</UserText> will be deleted. Its code is retired and never given to anyone else. A participant that consent records, sessions, sources or the
            pseudonym map refer to cannot be deleted; withdraw their consent instead.
          </p>
        </ChoiceDialog>
      ) : null}

      {deletingSession ? (
        <ChoiceDialog
          title={
            // The place is the researcher's text: isolated, so that its direction marks cannot reorder the heading (R399 e).
            <>
              Delete the session of {deletingSession.date}
              {deletingSession.place ? (
                <>
                  , <UserText>{deletingSession.place}</UserText>
                </>
              ) : null}
            </>
          }
          action="Delete session"
          busy={busy}
          onCancel={() => setDeletingSession(null)}
          onConfirm={() => {
            const s = deletingSession;
            let gone = false;
            void run(async () => {
              await api.deleteSession(projectId, s.id);
              gone = true;
            }).finally(() => {
              setDeletingSession(null);
              if (gone) setSessionGone((n) => n + 1);
            });
          }}
        >
          <p>
            The session of <UserText>{deletingSession.date}</UserText>
            {deletingSession.place ? (
              <>
                {" "}
                in <UserText>{deletingSession.place}</UserText>
              </>
            ) : null}{" "}
            will be deleted, with its date, place and notes. A session that sources refer to cannot be deleted.
          </p>
        </ChoiceDialog>
      ) : null}

      {detaching ? (
        <ReasonOptionalDialog
          title="Detach the signed form"
          label="Reason (kept in the project's audit log, sealed in encrypted projects)"
          action="Detach the form"
          required
          onCancel={() => setDetaching(null)}
          onConfirm={(reason) => {
            const c = detaching;
            setDetaching(null);
            // A governed, audited change in the library (updateConsent: `consent.document-detach`, R117 I3); the form stays a source of the project.
            void run(async () => {
              try {
                await api.updateConsent(projectId, c.id, { documentAssetId: null, detachReason: reason });
              } catch (err) {
                // n1: the form was already detached elsewhere: the reload shows the attach control, so focus goes there too.
                if (err instanceof Error && /no longer attached/.test(err.message)) setDetachedFrom(c.id);
                throw err;
              }
              setDetachedFrom(c.id);
              return "The signed form was detached. It stays in the project; you can now attach the right form to this consent record.";
            });
          }}
        >
          <p>
            The signed form attached to the consent record of <UserText>{codeOf(detaching.participantId)}</UserText> (“<UserText>{detaching.scope}</UserText>”, <UserText>{detaching.date}</UserText>) will be detached
            from it. The form itself stays in the project; only its link to this record is removed. Detaching it needs a reason.
          </p>
        </ReasonOptionalDialog>
      ) : null}

      {withdrawing ? (
        <ReasonOptionalDialog
          title="Withdraw consent"
          label="Reason (optional; kept with the record, sealed in encrypted projects)"
          action="Withdraw consent"
          onCancel={() => setWithdrawing(null)}
          onConfirm={(reason) => {
            const c = withdrawing;
            setWithdrawing(null);
            let done = false;
            void run(async () => {
              const r = await api.withdrawConsent(projectId, c.id, reason || undefined);
              const n = r.flaggedSourceIds.length;
              setFlagged(n > 0);
              done = true;
              return `Consent withdrawn. ${n === 1 ? "1 source was" : `${n} sources were`} flagged for review; nothing was deleted.`;
            }).finally(() => {
              if (done) setConsentWithdrawn((n) => n + 1);
            });
          }}
        >
          <p>
            The consent of <UserText>{codeOf(withdrawing.participantId)}</UserText> will be marked withdrawn. The record is kept, and every source linked to this participant (directly or
            through a session) is put in the review queue for you to decide what happens to it. Nothing is deleted.
          </p>
        </ReasonOptionalDialog>
      ) : null}
    </main>
  );
}
