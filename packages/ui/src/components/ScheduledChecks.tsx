import { useCallback, useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";
import {
  checkChangeLine, PROFILE_CHECK_EVERY, platformName, SCHEDULED_CHECK_TEXT as t,
  type ProfileCandidateView, type ProfileCheckEvery, type ScheduledChecksResponse, type ScheduledCheckView,
} from "@ao/shared";
import type { CapturePolicy } from "../api/capture";
import { ApiClientError, type ApiClient } from "../api/client";
import { readWithin } from "../api/firstRead";
import { scheduledChecksApi, scheduledDate, scheduleWriteReason } from "../api/scheduledChecks";
import { CaptureLegalBasis } from "./CaptureLegalBasis";
import type { WorkLinesEvents } from "./WorkLines";
import { UserText, isolated } from "./UserText";
import "./ScheduledChecks.css";

/** A check refused before a download starts has no capture event. Refresh it while the screen stays open, too. */
export function useScheduledChecks(client: ApiClient, projectId: string, enabled: boolean, firstReadMs: number, queueState: string, events: WorkLinesEvents, lockGeneration: RefObject<number>) {
  const api = useMemo(() => scheduledChecksApi(client, projectId), [client, projectId]);
  const [data, setData] = useState<ScheduledChecksResponse>();
  const [error, setError] = useState<string>();
  const [locked, setLocked] = useState(false);
  const current = useRef<AbortController | undefined>(undefined);
  const confirmLock = useCallback(() => {
    lockGeneration.current++;
    current.current?.abort();
    setData(undefined);
    setError(undefined);
    setLocked(true);
  }, [lockGeneration]);
  const refresh = useCallback(async () => {
    if (!enabled) return;
    current.current?.abort();
    const ac = new AbortController();
    current.current = ac;
    try {
      const list = await readWithin(api.list, firstReadMs, ac.signal);
      if (ac.signal.aborted) return;
      setLocked(false);
      setData(list);
      setError(undefined);
      return list;
    } catch (err) {
      if (ac.signal.aborted) return;
      setData(undefined);
      const projectLocked = err instanceof ApiClientError && err.status === 423;
      if (projectLocked) {
        confirmLock();
      } else if (err instanceof ApiClientError && err.code === "SCHEDULES_NEWER") {
        setError(t.newer);
      } else {
        // The service distinguishes an unreadable file (S35) from e.g. a connection that was lost.
        setError(err instanceof ApiClientError ? err.message : t.unreadable);
      }
    }
  }, [api, enabled, firstReadMs, confirmLock]);
  useEffect(() => {
    if (!enabled) {
      setData(undefined);
      setError(undefined);
      return;
    }
    void refresh();
    // A project lock or unlock publishes library.state. Discard the previous view on a 423.
    const unsubscribe = events.subscribe(e => { if (e.type === "library.state") void refresh(); }, refresh);
    const timer = window.setInterval(() => void refresh(), 60_000);
    window.addEventListener("focus", refresh);
    return () => {
      current.current?.abort();
      unsubscribe();
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [enabled, refresh, queueState, events]);
  return { api, data, error, locked, refresh, confirmLock, lockGeneration };
}

function lastCheck(check: ScheduledCheckView, timeZone?: string): string {
  if (check.paused) return t.paused;
  if (check.running) return t.checking;
  const { lastOutcome: outcome, lastAttemptAt: attempt } = check;
  if (attempt && (!outcome || Date.parse(attempt) > Date.parse(outcome.at))) return t.unfinished(scheduledDate(attempt, timeZone));
  if (!outcome) return t.notChecked;
  const date = scheduledDate(outcome.at, timeZone);
  switch (outcome.kind) {
    case "completed": return t.completed(date, checkChangeLine(outcome, check.platform));
    case "paused": return t.unfinished(date);
    case "stopped": return t.stopped(date);
    case "failed": return t.failed(date, outcome.reason);
    case "refused": return t.refused(date, outcome.reason);
  }
}

function nextCheck(check: ScheduledCheckView, timeZone?: string): string {
  if (check.paused) return t.pausedNextCheck;
  if (check.held && !(check.running && check.held === "busy")) return t.held[check.held];
  if (!check.nextDueAt) return t.pausedNextCheck;
  return Date.parse(check.nextDueAt) <= Date.now() ? t.dueNow : scheduledDate(check.nextDueAt, timeZone);
}

type Schedules = ReturnType<typeof useScheduledChecks>;
type Action = "pause" | "resume" | "checkNow" | "remove";

function CheckRow({ check, timeZone, busy, act }: {
  check: ScheduledCheckView;
  timeZone?: string;
  busy: boolean;
  act: (action: Action, check: ScheduledCheckView) => void;
}) {
  const id = useId();
  const actions: Action[] = check.paused ? ["resume", "remove"] : ["checkNow", "pause", "remove"];
  return (
    <tr>
      <th scope="row">
        <span id={id}>{t.candidate(platformName(check.platform), "")}<UserText>{check.title || check.url}</UserText></span>
        {check.title && <UserText as="div" className="ao-capture__url">{check.url}</UserText>}
      </th>
      <td>{t.frequency[check.every]}</td>
      <td><UserText>{lastCheck(check, timeZone)}</UserText></td>
      <td>{nextCheck(check, timeZone)}</td>
      <td>
        <div className="ao-scheduled__actions">
          {actions.map(action => {
            const disabled = busy || (action === "checkNow" && check.running);
            const buttonId = `${id}-${action}`;
            return (
              <button
                type="button"
                key={action === "resume" ? "pause" : action}
                id={buttonId}
                aria-labelledby={`${buttonId} ${id}`}
                aria-disabled={disabled || undefined}
                onClick={() => { if (!disabled) act(action, check); }}
              >
                {t.actions[action]}
              </button>
            );
          })}
        </div>
      </td>
    </tr>
  );
}

function AddProfile({ candidates, checks, policy, busy, onAdd, onCancel }: {
  candidates: ProfileCandidateView[];
  checks: ScheduledCheckView[];
  policy: CapturePolicy;
  busy: boolean;
  onAdd: (candidate: ProfileCandidateView, every: ProfileCheckEvery, basis: string) => void; onCancel: () => void;
}) {
  const id = useId();
  const [url, setUrl] = useState(candidates[0]?.url);
  const candidate = candidates.find(c => c.url === url);
  const frequencyOf = (selected: string | undefined) => checks.find(c => c.url === selected)?.every ?? "weekly";
  const [every, setEvery] = useState<ProfileCheckEvery>(() => frequencyOf(candidate?.url));
  const [basis, setBasis] = useState(policy.defaultLegalBasis ?? "");
  const [basisError, setBasisError] = useState(false);
  const legal = useRef<HTMLInputElement>(null);
  const profile = useRef<HTMLSelectElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const needsBasis = policy.legalBasisRequired || !!candidate?.options.includeComments;
  const selectCandidate = (value: string) => {
    setUrl(value);
    setEvery(frequencyOf(value));
    setBasis(policy.defaultLegalBasis ?? "");
    setBasisError(false);
  };
  useEffect(() => { (profile.current ?? cancel.current)?.focus(); }, []);
  useEffect(() => {
    if (url && !candidate) {
      setUrl(undefined);
      setBasis("");
      setBasisError(false);
      (profile.current ?? cancel.current)?.focus();
    }
  }, [url, candidate]);
  return (
    <form aria-labelledby={`${id}-heading`} onSubmit={e => {
      e.preventDefault();
      if (!candidate || busy) return;
      if (needsBasis && !basis.trim()) {
        setBasisError(true);
        legal.current?.focus();
        return;
      }
      onAdd(candidate, every, needsBasis ? basis.trim() : "");
    }}>
      <h3 id={`${id}-heading`}>{t.actions.addProfile}</h3>
      {candidates.length > 0 ? <>
        <p id={`${id}-hint`}>{t.addProfileHint}</p>
        <label htmlFor={`${id}-profile`}>{t.columns.profile}</label>
        <select ref={profile} id={`${id}-profile`} value={candidate?.url ?? ""} disabled={busy} aria-describedby={`${id}-hint`} onChange={e => selectCandidate(e.target.value)}>
          {!candidate && <option value="" disabled>{t.columns.profile}</option>}
          {candidates.map(c => <option key={c.url} value={c.url} dir="auto">{t.candidate(platformName(c.platform), isolated(c.title || c.url))}</option>)}
        </select>
        <label htmlFor={`${id}-every`}>{t.columns.frequency}</label>
        <select id={`${id}-every`} value={every} disabled={busy} onChange={e => setEvery(e.target.value as ProfileCheckEvery)}>
          {PROFILE_CHECK_EVERY.map(v => <option key={v} value={v}>{t.frequency[v]}</option>)}
        </select>
        {candidate && needsBasis && <CaptureLegalBasis id={`${id}-basis`} inputRef={legal} value={basis} required error={basisError ? t.legalBasisHint : null}
          onChange={value => { setBasis(value); setBasisError(false); }}>{t.legalBasisHint}</CaptureLegalBasis>}
      </> : <p>{t.noCandidates}</p>}
      <div className="ao-capture__actions">
        {candidates.length > 0 && <button type="submit" disabled={busy || !candidate}>{t.actions.add}</button>}
        <button type="button" ref={cancel} disabled={busy} onClick={onCancel}>{t.actions.cancel}</button>
      </div>
    </form>
  );
}

export function ScheduledChecks({ schedules, policy, checkNow }: {
  schedules: Schedules; policy: CapturePolicy; checkNow: (check: ScheduledCheckView) => Promise<void>;
}) {
  const { api, data, error, refresh } = schedules;
  const id = useId();
  const [adding, setAdding] = useState(false);
  const [message, setMessage] = useState("");
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const live = useRef(true);
  const opener = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const close = () => {
    setAdding(false);
    opener.current?.focus();
  };
  const change = async (work: () => Promise<string | undefined>, after?: () => void) => {
    if (working.current) return;
    const generation = schedules.lockGeneration.current;
    const current = () => live.current && generation === schedules.lockGeneration.current;
    working.current = true;
    setBusy(true);
    setMessage("");
    setActionError("");
    let said: string | undefined;
    let failed: string | undefined;
    try {
      said = await work();
    } catch (err) {
      if (current() && err instanceof ApiClientError && err.status === 423) schedules.confirmLock();
      failed = scheduleWriteReason(err);
    }
    // Check now also records a refusal. Read again after either answer.
    if (current()) await refresh();
    working.current = false;
    if (!live.current) return;
    setBusy(false);
    if (!current()) return;
    if (failed) {
      setActionError(failed);
    } else {
      setMessage(said ?? "");
      after?.();
    }
  };
  const scheduled = (c: ScheduledCheckView) => c.nextDueAt ? t.scheduled(c.every, scheduledDate(c.nextDueAt, data?.timeZone)) : undefined;
  const action = (kind: Action, check: ScheduledCheckView) => change(async () => {
    switch (kind) {
      case "checkNow":
        await checkNow(check);
        return t.checkStarted;
      case "remove":
        await api.remove(check.id);
        return t.removed;
      case "pause":
        await api.pause(check.id);
        return t.paused;
      case "resume":
        return scheduled((await api.resume(check.id)).check);
    }
  }, () => { if (kind === "remove") heading.current?.focus(); });

  const add = (candidate: ProfileCandidateView, every: ProfileCheckEvery, legalBasis: string) => change(async () => {
    const { url, title, options } = candidate;
    const { check } = await api.set({ url, title, options, every, ...(legalBasis && { legalBasis }) });
    return scheduled(check);
  }, close);

  return (
    <section className="ao-capture__section ao-scheduled" aria-labelledby={id}>
      <h2 id={id} ref={heading} tabIndex={-1}>{t.heading}</h2>
      <p>{t.intro}</p>
      {error && <p role="alert"><UserText>{error}</UserText></p>}
      {data && <>
        {data.checks.length ? (
          <div className="ao-scheduled__scroll">
            <table aria-labelledby={id}>
              <thead>
                <tr>{Object.values(t.columns).map(label => <th key={label} scope="col">{label}</th>)}<td /></tr>
              </thead>
              <tbody>
                {data.checks.map(check => (
                  <CheckRow key={check.id} check={check} {...(data.timeZone && { timeZone: data.timeZone })} busy={busy} act={action} />
                ))}
              </tbody>
            </table>
          </div>
        ) : <p>{t.empty}</p>}
        <p role="status">{message && <UserText>{message}</UserText>}</p>
        {actionError && <p role="alert"><UserText>{actionError}</UserText></p>}
        <button type="button" ref={opener} aria-expanded={adding} aria-disabled={busy || undefined}
          onClick={() => {
            if (busy) return;
            setActionError("");
            setMessage("");
            setAdding(!adding);
            if (!adding) void refresh();
          }}>{t.actions.addProfile}</button>
        {adding && (
          <AddProfile
            candidates={data.candidates}
            checks={data.checks}
            policy={policy}
            busy={busy}
            onCancel={close}
            onAdd={add}
          />
        )}
      </>}
    </section>
  );
}
