import { useCallback, useEffect, useRef, useState } from "react";
import { PAGE_TEXT_TEXT as words, type PageTextProgressEvent, type PageTextState } from "@ao/shared";
import { ApiClientError, SERVICE_UNREACHABLE, type ServiceEvent } from "../api/client";
import { readWithin } from "../api/firstRead";
import { errorText, isProjectLocked, type LibraryApi } from "../api/library";
import type { WorkLinesEvents } from "./WorkLines";
import { UserText } from "./UserText";

interface Props {
  api: LibraryApi;
  projectId: string;
  locked: boolean;
  events: WorkLinesEvents;
  reload: number;
  stateSeq: number;
  reconnects: number;
  firstReadMs: number;
  onLocked: (id: string) => void;
  onFinished: () => void;
}

function progress(event: ServiceEvent, projectId: string) {
  const d = event.data as Partial<PageTextProgressEvent> | null;
  if (event.type !== "job.progress" || d?.kind !== "page-text" || d.projectId !== projectId ||
      typeof d.jobId !== "string" || typeof d.done !== "number" || typeof d.total !== "number" || typeof d.finished !== "boolean") return;
  return d as PageTextProgressEvent;
}

// Keyed by library and selection. Across a lock only the generic stopped notice can survive.
// The lock button removes the unlocked control before the service sends the stopped event.
export function SavedPagesButton(props: Props) {
  const { locked, events, projectId, onLocked } = props;
  const [stopped, setStopped] = useState(false);
  useEffect(() => {
    if (locked) return events.subscribe(event => {
      if (progress(event, projectId)?.stopped === "locked") setStopped(true);
    }, () => {});
    setStopped(false);
  }, [locked, events, projectId]);
  const stop = useCallback(() => {
    setStopped(true);
    onLocked(projectId);
  }, [onLocked, projectId]);
  if (locked) return stopped ? <span role="status">{words.stopped}</span> : null;
  return <AvailablePages {...props} onStop={stop} />;
}

type View = PageTextState & { starting?: boolean; result?: string; error?: string };

function AvailablePages({ api, projectId, events, reload, stateSeq, reconnects, firstReadMs, onLocked, onFinished, onStop }: Props & { onStop: () => void }) {
  const [snapshot, setSnapshot] = useState<{ api: LibraryApi; view: View }>();
  const actions = useRef<{ start(): void; read(): void; scheduleRead(): void } | undefined>(undefined);
  useEffect(() => {
    let live = true;
    let current: View = { missing: 0, running: null };
    let request: AbortController | undefined;
    let ended: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let deferred = false;
    const clearTimer = () => {
      clearTimeout(timer);
      timer = undefined;
    };
    // A very short job can finish before the POST responds. Only its own events count.
    const early = new Map<string, PageTextProgressEvent>();
    const show = (next: View) => {
      current = next;
      setSnapshot({ api, view: next });
    };
    const read = async (checkStop = false) => {
      if (!live) return;
      clearTimer();
      // A reconnect can be our only chance to recover a dropped end while the POST is pending.
      if (current.starting) {
        deferred = true;
        return;
      }
      deferred = false;
      request?.abort();
      const ac = new AbortController();
      request = ac;
      try {
        const state = await readWithin(signal => api.sources.pageTextState(projectId, signal), firstReadMs, ac.signal);
        if (ac.signal.aborted || (state.running && state.running.jobId === ended)) return;
        if (state.running && current.running?.jobId === state.running.jobId && current.running.done > state.running.done) return;
        const missedEnd = state.running ? null : current.running;
        if (state.running) {
          show(current.error === words.running ? { ...state, error: words.running } : state);
        } else {
          show(current.error === words.running ? state : { ...current, ...state });
        }
        if (missedEnd) {
          ended = missedEnd.jobId;
          onFinished();
        }
      } catch (err) {
        if (ac.signal.aborted) return;
        if (isProjectLocked(err)) {
          if (checkStop) onStop();
          else onLocked(projectId);
        } else {
          const transient = err instanceof ApiClientError && (err.status === 0 || err.status >= 500)
            && err.code !== "LIBRARY_CLOSED" && err.code !== "LIBRARY_OFFLINE";
          show({ missing: 0, running: null, ...(transient && current.result && { result: current.result }) });
        }
      } finally {
        if (request === ac) request = undefined;
      }
    };
    const apply = (d: PageTextProgressEvent) => {
      if (d.jobId === ended || (current.running && current.running.jobId !== d.jobId)) return;
      request?.abort();
      if (!d.finished) {
        show({ missing: 0, running: d });
        return;
      }
      ended = d.jobId;
      if (d.stopped === "locked" && !current.running && !current.starting) {
        // A late stop may belong to the previous unlock. Hide counts immediately, but
        // only forget the newly unlocked project's data if the service confirms the lock.
        show({ missing: 0, running: null });
        void read(true);
        return;
      }
      if (d.stopped) {
        live = false;
        show({ missing: 0, running: null, result: words.stopped });
        if (d.stopped === "locked") onStop();
        return;
      }
      show({ missing: 0, running: null, result: words.finished(d.added ?? 0, d.failed) });
      onFinished(); // also asks for a fresh count through reload
    };
    const unsubscribe = events.subscribe(event => {
      const d = progress(event, projectId);
      if (!live || !d) return;
      if (current.starting) early.set(d.jobId, d);
      else apply(d);
    }, () => {});
    const start = async () => {
      if (!live || !current.missing || current.starting || current.running) return;
      request?.abort();
      clearTimer();
      show({ missing: current.missing, running: null, starting: true });
      try {
        const job = await api.sources.makePagesSearchable(projectId);
        if (!live) return;
        apply(early.get(job.jobId) ?? { ...job, kind: "page-text", projectId, done: 0, finished: false });
      } catch (err) {
        if (!live) return;
        if (isProjectLocked(err)) return onLocked(projectId);
        if (err instanceof ApiClientError && (err.code === "LIBRARY_CLOSED" || err.code === "LIBRARY_OFFLINE" || err.code === "READ_ONLY")) {
          show({ missing: 0, running: null });
          return;
        }
        const conflict = err instanceof ApiClientError && err.code === "PAGE_TEXT_RUNNING";
        show({
          missing: conflict ? 0 : current.missing, running: null,
          error: conflict ? words.running : words.error(errorText(err, SERVICE_UNREACHABLE)),
        });
        if (conflict) void read();
      } finally {
        early.clear();
        if (deferred && current.running) void read();
      }
    };
    // Keep the first deadline in a burst. A slow scan must also get to finish.
    const scheduleRead = () => {
      if (!live || timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        if (request && !request.signal.aborted) scheduleRead();
        else void read();
      }, 500);
    };
    actions.current = { start, read, scheduleRead };
    return () => {
      live = false;
      clearTimer();
      request?.abort();
      unsubscribe();
    };
  }, [api, projectId, events, firstReadMs, onLocked, onFinished, onStop]);

  useEffect(() => { actions.current?.read(); }, [api, projectId, reload, reconnects, events, firstReadMs, onLocked, onFinished, onStop]);
  // Coalesce a burst of library changes. Progress itself never requests a scan.
  const lastState = useRef(stateSeq);
  useEffect(() => {
    if (lastState.current === stateSeq) return;
    lastState.current = stateSeq;
    actions.current?.scheduleRead();
  }, [stateSeq]);

  if (snapshot?.api !== api) return null;
  const { running, starting, missing, result, error } = snapshot.view;
  const busy = !!running || !!starting;
  if (!busy && !missing && !result && !error) return null;
  return (
    <div>
      {!busy && missing > 0 && <div id="saved-pages-about"><span>{words.missing(missing)}</span> <span>{words.description}</span></div>}
      {(busy || missing > 0) && (
        <button type="button" disabled={busy} aria-describedby={busy ? "saved-pages-status" : "saved-pages-about"} onClick={() => actions.current?.start()}>
          {words.button}
        </button>
      )}
      {running && <progress aria-label={words.progress} max={Math.max(1, running.total)} value={running.done} />}
      <span id="saved-pages-status" role="status" className="ao-muted">{busy ? words.reading : result}</span>
      {error && <div role="alert" className="ao-error"><UserText>{error}</UserText></div>}
    </div>
  );
}
