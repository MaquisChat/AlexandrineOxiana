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
  if (!isWebAddress(url) || /[\p{Cc}\p{Cs}]/u.test(url)) return t.invalid;
  const parsed = new URL(url);
  if (parsed.username || parsed.password) return t.credentials;
  parsed.hostname = parsed.hostname.replace(/\.$/u, "");
  if (classifyUrl(parsed.href).platform !== "other") return t.platform;
}

function AddressForm({ needsBasis, disabled, start }: {
  needsBasis: boolean; disabled: boolean; start: (body: PageCaptureRequest) => void;
}) {
  const id = useId();
  const address = useRef<HTMLInputElement>(null);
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
      <input id={id} ref={address} type="text" dir="auto" inputMode="url" spellCheck={false} autoComplete="off"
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
  const read = useRef<AbortController | undefined>(undefined);
  const action = useRef<AbortController | undefined>(undefined);
  const expected = useRef<string | undefined>(undefined);

  function show(next: View) {
    // Handlers and the stream can run again before React has painted.
    current.current = next;
    setView(next);
  }

  function cancel() {
    read.current?.abort();
    action.current?.abort();
  }

  function locked(err: unknown) {
    if (!(err instanceof ApiClientError) || (err.status !== 423 && err.code !== "PROJECT_LOCKED")) return false;
    cancel();
    show({ locked: true });
    onLock?.();
    return true;
  }

  async function refresh() {
    if (current.current.locked) return;
    read.current?.abort();
    const ac = read.current = new AbortController();
    show({ ...current.current, reading: true, readError: undefined });
    try {
      const { running, last } = await readWithin(signal => api.status(signal), firstReadMs, ac.signal);
      if (ac.signal.aborted) return;
      const { starting, stopping, error, running: known } = current.current;
      if (running) {
        if (expected.current && expected.current !== running.captureId) {
          // Never offer Stop for a different job based on a mismatched reply.
          show({ readError: PAGE_READ_TEXT.unknown, starting });
          return;
        }
        expected.current = running.captureId;
        // A progress event can advance the phase while this read is in flight.
        show({ running: known?.phase === "saving" ? known : running, starting, stopping });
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
      if (ac.signal.aborted || locked(err)) return;
      const readError = isNoAnswerInTime(err) ? SERVICE_NO_ANSWER : isUnreachable(err) ? SERVICE_UNREACHABLE : PAGE_READ_TEXT.unknown;
      show({ starting: current.current.starting, readError });
    }
  }

  useLayoutEffect(() => cancel, []);
  useLayoutEffect(() => { void refresh(); }, [reconnect]);

  useLayoutEffect(() => {
    const state = current.current;
    if (!progress || progress.projectId !== projectId || state.locked) return;
    if (!state.running) {
      // A new or unusually fast job must first be confirmed by the current session.
      if (state.last?.captureId !== progress.captureId) void refresh();
      return;
    }
    if (state.running.captureId !== progress.captureId) return;
    if (progress.finished) {
      read.current?.abort();
      expected.current = undefined;
      show({ last: progress, starting: state.starting });
    } else if (progress.phase === "saving") {
      show({ ...state, running: { captureId: progress.captureId, phase: progress.phase } });
    }
  }, [progress, projectId]);

  async function start(body: PageCaptureRequest) {
    const state = current.current;
    if (!allowed || state.locked || state.reading || state.readError || state.starting || state.running || restartRequired) return;
    action.current?.abort();
    const ac = action.current = new AbortController();
    expected.current = undefined;
    show({ starting: true });
    try {
      const { captureId } = await api.start(body, ac.signal);
      if (ac.signal.aborted) return;
      read.current?.abort();
      if (current.current.last?.captureId === captureId) {
        show({ last: current.current.last });
        return;
      }
      expected.current = captureId;
      const known = current.current.running;
      show({ running: known?.captureId === captureId ? known : undefined });
      // Catch even a finished event lost before the POST returned.
      void refresh();
    } catch (err) {
      if (ac.signal.aborted || locked(err)) return;
      read.current?.abort();
      if (err instanceof ApiClientError && err.code === "TOOL_NOT_INSTALLED" && err.reason === "page-browser") {
        setOffer(n => n + 1);
        show({});
        return;
      }
      const error = refusal(err);
      if (error === restart) setRestartRequired(true);
      show({ error: error ?? PAGE_READ_TEXT.unknown });
      if (!error || error === t.busy) void refresh();
    }
  }

  async function stop() {
    const { running, reading, starting, stopping } = current.current;
    if (!running || reading || starting || stopping) return;
    const ac = action.current = new AbortController();
    show({ running, stopping: true });
    try {
      await api.stop(running.captureId, ac.signal);
    } catch (err) {
      if (ac.signal.aborted || locked(err)) return;
    }
    if (ac.signal.aborted || current.current.running?.captureId !== running.captureId) return;
    // Even a successful Stop may have arrived after commit.
    show({ running: current.current.running });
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
        <button type="button" disabled={view.reading || view.starting || view.stopping} onClick={() => void stop()}>{t.stop}</button>
      )}
      {view.last && !view.reading && !error && <PageCaptureOutcomeView outcome={view.last} projectId={projectId} />}
      {(error || restartRequired) && <div role="alert" className="ao-capture__error"><UserText>{restartRequired ? restart : error}</UserText></div>}
      {readError && !page.yields && (
        <div role="alert" className="ao-capture__error">
          <p>{readError}</p>
          <TryAgain focusTo={heading} onPress={page.retryAll} onGoneWithFocus={page.handFocus} />
        </div>
      )}
    </section>
  );
}
