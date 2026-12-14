import { blank, captureBasis } from "@ao/core/blank";
import { classifyUrl, isWebAddress } from "@ao/core/capture/platforms";
import {
  PAGE_CAPTURE_TEXT as t, PAGE_TRIAL_ERRORS, type PageCaptureProgressEvent,
  type PageCaptureRequest, type PageCaptureStatus,
} from "@ao/shared";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { ApiClientError, SERVICE_NO_ANSWER, SERVICE_UNREACHABLE, type ApiClient } from "../api/client";
import { FIRST_READ_TIMEOUT_MS, isNoAnswerInTime, isUnreachable, readWithin } from "../api/firstRead";
import { pageCaptureApi } from "../api/pageCapture";
import { PageBrowserOffer } from "./PageBrowserOffer";
import { PAGE_READ_TEXT, PageCaptureOutcomeView } from "./PageCaptureOutcome";
import { usePageRead } from "./PageReads";
import { TryAgain } from "./TryAgain";
import { UserText } from "./UserText";

interface Props {
  client: ApiClient;
  projectId: string;
  allowed: boolean;
  needsBasis: boolean;
  encrypted: boolean;
  progress?: PageCaptureProgressEvent;
  reconnect: number;
  firstReadMs?: number;
  onLock?: () => void;
}

const notice = "While this job runs, the app keeps a temporary, unencrypted copy in a private folder on this computer. It removes the copy when the job ends or you lock the project.";
const restart = "The app could not confirm whether the browser change finished. Quit and reopen the app, then check Optional tools.";
const waiting = "This tool is being changed already. Wait until that has finished.";

function addressError(url: string) {
  if (blank(url)) return t.address;
  // Keep line breaks until validation. A text input silently joins pasted lines.
  if (!isWebAddress(url) || /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]|\shttps?:\/\//iu.test(url)) return t.invalid;
  const parsed = new URL(url);
  if (parsed.username || parsed.password) return t.credentials;
  parsed.hostname = parsed.hostname.replace(/\.$/u, "");
  if (classifyUrl(parsed.href).platform !== "other") return t.platform;
}

function AddressForm({ needsBasis, disabled, start }: {
  needsBasis: boolean; disabled: boolean; start: (body: PageCaptureRequest) => void;
}) {
  const id = useId();
  const address = useRef<HTMLTextAreaElement>(null);
  const basis = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string>();
  const badAddress = !!error && error !== t.legalRequired;
  const badBasis = error === t.legalRequired;

  function submit() {
    if (disabled || !address.current) return;
    const url = address.current.value.trim();
    const problem = addressError(url);
    if (problem) {
      setError(problem);
      address.current.focus();
      return;
    }
    const legalBasis = needsBasis ? captureBasis(basis.current?.value) : undefined;
    if (needsBasis && (!legalBasis || legalBasis.length > 2000)) {
      setError(t.legalRequired);
      basis.current?.focus();
      return;
    }
    // No address preview, saved draft, or automatic continuation after installing a tool.
    address.current.value = "";
    if (basis.current) basis.current.value = "";
    start(legalBasis ? { url, legalBasis } : { url });
  }

  return (
    <form noValidate autoComplete="off" onSubmit={event => { event.preventDefault(); submit(); }}>
      <p>{t.description}</p>
      <label className="ao-capture__field" htmlFor={id}>{t.label}</label>
      <textarea id={id} ref={address} rows={1} dir="auto" inputMode="url" spellCheck={false} autoComplete="off"
        autoCapitalize="none" autoCorrect="off" aria-required aria-invalid={badAddress || undefined}
        aria-describedby={id + "-hint" + (badAddress ? " " + id + "-error" : "")} onChange={() => setError(undefined)} />
      <span className="ao-capture__hint" id={id + "-hint"}>{t.hint}</span>
      {needsBasis && (
        <div className="ao-capture__legal">
          <label className="ao-capture__field" htmlFor={id + "-basis"}>{t.legalBasis}</label>
          <input id={id + "-basis"} type="text" dir="auto" autoComplete="off" spellCheck={false} ref={basis}
            maxLength={2000} aria-required aria-invalid={badBasis || undefined} onChange={() => setError(undefined)}
            aria-describedby={id + "-legal-hint" + (badBasis ? " " + id + "-error" : "")} />
          <span className="ao-capture__hint" id={id + "-legal-hint"}>{t.legalHint}</span>
        </div>
      )}
      {error && <span className="ao-capture__field-error" role="alert" id={id + "-error"}>{error}</span>}
      <div className="ao-capture__actions">
        <button className="ao-capture__primary" type="submit" disabled={disabled}>{t.save}</button>
      </div>
    </form>
  );
}

/** Only known service sentences can be shown. A policy or browser failure can carry private details. */
function refusal(err: unknown): string | undefined {
  if (!(err instanceof ApiClientError)) return;
  const { code, reason, message } = err;
  if (err.status === 403 && code === "POLICY_DENIED") {
    if (reason === "Record a legal basis for identifiable data before storing it") return t.legalRequired;
    if (reason === "Capture method page_fetch is not enabled for this project") return t.off;
    if (reason === "An approved protocol number is required before capture" ||
        reason === "Platform other is outside approved protocol scope" ||
        (reason && /^Protocol (approval starts|expired) on \d{4}-\d{2}-\d{2}$/.test(reason))) {
      return t.denied.replace("{reason}", reason);
    }
    return "The project's rules don't allow this.";
  }
  if (err.status === 400) return [t.address, t.invalid, t.credentials, t.platform].find(text => text === message);
  if (err.status !== 409) return;
  if (code === "PAGE_CAPTURE_RUNNING") return t.busy;
  if (code === "CONFLICT" && reason === "browser-restart-required") return restart;
  if (code === "CONFLICT" && message === waiting) return waiting;
  if (code === "TOOL_FAILED" && reason === "changed") return PAGE_TRIAL_ERRORS.changed;
  if (code === "TOOL_FAILED" && reason === "outdated") {
    return ["105 MB", "132 MB"].map(size => PAGE_TRIAL_ERRORS.outdated.replace("{size}", size)).find(text => text === message);
  }
}

interface View extends PageCaptureStatus {
  reading?: boolean;
  readError?: string;
  error?: string;
  starting?: boolean;
  stopping?: boolean;
  locked?: boolean;
}

// Reset the whole session, including the uncontrolled inputs, before a different client can use it.
export function PastePage(props: Props) {
  const [owner, setOwner] = useState({ client: props.client, version: 0 });
  if (props.client !== owner.client) {
    setOwner({ client: props.client, version: owner.version + 1 });
    return null;
  }
  return <Session key={owner.version + "/" + props.projectId} {...props} />;
}

function Session({ client, projectId, allowed, needsBasis, encrypted, progress, reconnect, firstReadMs = FIRST_READ_TIMEOUT_MS, onLock }: Props) {
  const api = pageCaptureApi(client, projectId);
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [view, setView] = useState<View>({ reading: true });
  const [offer, setOffer] = useState(0);
  const [restartRequired, setRestartRequired] = useState(false);
  const current = useRef(view);
  // A lock applies to this entire session, even when the request reporting it is no longer current.
  const session = useRef<AbortController | undefined>(undefined);
  const read = useRef<{ again: boolean } | undefined>(undefined);
  // A refusal can hide the previous result while the service still reports it.
  const lastCaptureId = useRef<string | undefined>(undefined);
  const attempt = useRef<{ previous?: string; observed?: string } | undefined>(undefined);
  const expected = useRef<string | undefined>(undefined);

  function show(next: View) {
    // Handlers and the stream can run again before React has painted.
    current.current = next;
    setView(next);
  }

  function cancel() {
    session.current?.abort();
    read.current = undefined;
  }

  function locked(err: unknown) {
    if (!(err instanceof ApiClientError) || (err.status !== 423 && err.code !== "PROJECT_LOCKED")) return false;
    cancel();
    show({ locked: true });
    onLock?.();
    return true;
  }

  async function refresh() {
    if (!session.current || current.current.locked) return;
    // Coalesce follow-ups. A reconnect may be about to tell us the project is locked.
    if (read.current) {
      read.current.again = true;
      return;
    }
    const pending = { again: false };
    read.current = pending;
    const { signal } = session.current;
    show({ ...current.current, reading: true, readError: undefined });
    try {
      const { running, last } = await readWithin(s => api.status(s), firstReadMs, signal);
      if (signal.aborted) return;
      const { starting, stopping, error, running: known, last: finished } = current.current;
      const overtookRead = running && finished?.captureId === running.captureId;
      const latest = overtookRead ? finished : last;
      if (latest) lastCaptureId.current = latest.captureId;
      if (pending.again) {
        // Preserve the confirmed id even if a finish has already requested the next snapshot.
        if (running && !expected.current && (starting || error === PAGE_READ_TEXT.unknown)) {
          expected.current = running.captureId;
          show({ reading: true });
        }
        return;
      }
      if (overtookRead) {
        // A matching finish overtook this snapshot. The successful read confirms access.
        expected.current = undefined;
        show({ last: finished });
      } else if (running) {
        if (expected.current && expected.current !== running.captureId && last?.captureId !== expected.current) {
          // Only a matching last result can account for the previous run.
          show({ readError: PAGE_READ_TEXT.unknown });
          return;
        }
        expected.current = running.captureId;
        // A confirmed run can be stopped even if the start response never arrives.
        const same = known?.captureId === running.captureId;
        show({ running: same && known.phase === "saving" ? known : running, stopping: same && stopping });
      } else if (!expected.current && last && last.captureId === attempt.current?.observed &&
          (starting || error === PAGE_READ_TEXT.unknown)) {
        // The whole run fit between reads. Only the service's matching result can answer for it.
        attempt.current = undefined;
        show({ last });
      } else if (starting) {
        show({ starting });
      } else if (expected.current && last?.captureId !== expected.current) {
        // The service retains the previous result during preflight. It cannot answer for this job.
        show({ error: PAGE_READ_TEXT.unknown });
      } else {
        show({ last, error: expected.current ? undefined : error });
        expected.current = undefined;
      }
    } catch (err) {
      if (signal.aborted || locked(err) || pending.again) return;
      const readError = isNoAnswerInTime(err) ? SERVICE_NO_ANSWER : isUnreachable(err) ? SERVICE_UNREACHABLE : PAGE_READ_TEXT.unknown;
      show({ starting: current.current.starting, error: current.current.error, readError });
    } finally {
      if (read.current === pending) {
        read.current = undefined;
        if (pending.again) void refresh();
      }
    }
  }

  useLayoutEffect(() => {
    session.current = new AbortController();
    return cancel;
  }, []);
  useLayoutEffect(() => { void refresh(); }, [reconnect]);

  useLayoutEffect(() => {
    const state = current.current;
    if (!progress || progress.projectId !== projectId || state.locked) return;
    if (!state.running) {
      // A progress id seen after Save is a candidate, never proof. Ignore a replay of the
      // preceding result, and check again even if an earlier read already saw this id.
      const pending = attempt.current;
      if (pending && !expected.current && (state.starting || state.error === PAGE_READ_TEXT.unknown) &&
          progress.captureId !== pending.previous) {
        pending.observed ??= progress.captureId;
        void refresh();
      } else if (state.last?.captureId !== progress.captureId) {
        void refresh();
      }
      return;
    }
    if (state.running.captureId !== progress.captureId) return;
    if (progress.finished) {
      lastCaptureId.current = progress.captureId;
      if (state.reading || state.stopping) {
        // Keep the source and form hidden until the access check returns.
        show({ ...state, last: progress });
        if (!state.reading) void refresh();
      } else {
        expected.current = undefined;
        show({ last: progress });
      }
    } else if (progress.phase === "saving") {
      show({ ...state, running: { captureId: progress.captureId, phase: progress.phase } });
    }
  }, [progress, projectId]);

  function focusBeforeAction() {
    // Save and Stop can disappear. Move focus now, before the user can move elsewhere.
    if (heading.current?.parentElement?.contains(document.activeElement)) heading.current.focus();
  }

  async function start(body: PageCaptureRequest) {
    const state = current.current;
    if (!session.current || !allowed || state.locked || state.reading || state.readError || state.starting || state.running || restartRequired) return;
    const { signal } = session.current;
    const submitted = { previous: lastCaptureId.current };
    attempt.current = submitted;
    focusBeforeAction();
    expected.current = undefined;
    show({ starting: true });
    try {
      const { captureId } = await api.start(body, signal);
      if (signal.aborted || submitted !== attempt.current || !current.current.starting) return;
      expected.current = captureId;
      show({ reading: true });
      // Catch even a finished event lost before the POST returned.
      void refresh();
    } catch (err) {
      if (signal.aborted || locked(err) || submitted !== attempt.current || !current.current.starting) return;
      const reading = !!read.current;
      if (err instanceof ApiClientError && err.code === "TOOL_NOT_INSTALLED" && err.reason === "page-browser") {
        setOffer(n => n + 1);
        show({ reading });
        return;
      }
      const error = refusal(err);
      if (error === restart) setRestartRequired(true);
      show({ reading, error: error ?? PAGE_READ_TEXT.unknown });
      if (!error || error === t.busy) void refresh();
    }
  }

  async function stop() {
    const { running, reading, stopping } = current.current;
    if (!session.current || !running || reading || stopping) return;
    const { signal } = session.current;
    focusBeforeAction();
    show({ running, stopping: true });
    try {
      await api.stop(running.captureId, signal);
    } catch (err) {
      if (signal.aborted || locked(err)) return;
    }
    if (signal.aborted || current.current.running?.captureId !== running.captureId || current.current.last) return;
    // Even a successful Stop may have arrived after commit.
    show({ running: current.current.running, reading: true });
    void refresh();
  }

  const { readError, running, error } = view;
  const page = usePageRead(id, {
    sentence: readError === PAGE_READ_TEXT.unknown ? undefined : readError,
    out: () => !!current.current.reading || !!current.current.readError,
    retry: () => { if (current.current.reading || current.current.readError) void refresh(); },
  });
  if (view.locked) return <p role="alert">This project is locked. Unlock it to continue.</p>;
  return (
    <section className="ao-capture__section" aria-labelledby={id}>
      <h2 ref={heading} tabIndex={-1} id={id}>{t.heading}</h2>
      {!allowed && <p>{t.off}</p>}
      {allowed && !running && !restartRequired && (
        <PageBrowserOffer key={offer} client={client} firstReadMs={firstReadMs}>
          <AddressForm key={String(needsBasis)} needsBasis={needsBasis} disabled={!!view.reading || !!readError || !!view.starting} start={start} />
        </PageBrowserOffer>
      )}
      <div role="status">
        {running && <p>{running.phase === "saving" ? t.saving : t.opening}</p>}
        {running && encrypted && <p className="ao-capture__note">{notice}</p>}
      </div>
      {running && (
        <button type="button" disabled={view.reading || view.stopping} onClick={() => void stop()}>{t.stop}</button>
      )}
      {view.last && !view.reading && !error && <PageCaptureOutcomeView outcome={view.last} projectId={projectId} />}
      {((error && !readError) || restartRequired) && <div role="alert" className="ao-capture__error"><UserText>{restartRequired ? restart : error}</UserText></div>}
      {readError && !page.yields && (
        <div role="alert" className="ao-capture__error">
          <p>{readError}</p>
          <TryAgain focusTo={heading} onPress={page.retryAll} onGoneWithFocus={page.handFocus} />
        </div>
      )}
    </section>
  );
}
