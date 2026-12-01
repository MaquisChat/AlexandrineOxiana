/**
 * "Recheck project" (Task 34d, R99): every source of the project is rechecked by the service as a
 * background job (`POST /projects/:id/recheck` → `{ jobId, total }`), which reports through the
 * `job.progress` events (kind "recheck"). The library screen feeds those events to the hook; the
 * button is off while its project's job runs, so a second click starts nothing, and `onFinished`
 * lets the screen read the badges again. Events that arrive before the start is answered are kept
 * by job id, so a job that finished at once is not left showing progress.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { errorText, isProjectLocked, type LibraryApi } from "../api/library";
import type { RecheckProgress } from "../api/verification";
import { readWithin } from "../api/firstRead";
import { useLeaveSignal } from "./leaveSignals";

export type ProjectRecheck =
  | { state: "starting" }
  | { state: "running"; jobId: string; done: number; total: number }
  | { state: "finished"; total: number; changed?: number; failed?: number }
  /** FR-717: found over at a reconnect, its end event lost — how it ended (finished, or stopped for a move) is not known. */
  | { state: "ended" }
  | { state: "failed"; error: string };

const isRecheck = (d: unknown): d is RecheckProgress => {
  const x = d as Partial<RecheckProgress> | null;
  return !!x && x.kind === "recheck" && typeof x.jobId === "string" && typeof x.projectId === "string" && typeof x.done === "number" && typeof x.total === "number";
};

/** `opts.firstReadMs` (FR-756 M4, R602): a question about the running recheck is given up silently after that long. */
export function useProjectRecheck(api: Pick<LibraryApi, "verification">, opts: { onFinished: (projectId: string) => void; onLocked: (projectId: string) => void; firstReadMs?: number }) {
  const [jobs, setJobs] = useState<Record<string, ProjectRecheck>>({});
  const jobsRef = useRef(jobs);
  jobsRef.current = jobs;
  /** The last event of each job id, kept for a job whose start has not been answered yet. */
  const seen = useRef(new Map<string, RecheckProgress>());
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const starting = useRef(new Set<string>());
  /** FR-756's remainder (R609 N3): the reads of the recheck's state are cancelled when the screen is left. */
  const leaving = useLeaveSignal();

  const apply = useCallback((projectId: string, e: RecheckProgress) => {
    if (e.finished) {
      const finished: ProjectRecheck = { state: "finished", total: e.total, ...(e.changed !== undefined ? { changed: e.changed } : {}), ...(e.failed !== undefined ? { failed: e.failed } : {}) };
      // R767 (FR-717): the ref at once, so that a reconnect's "none running" handled before the next render finds the
      // finish (with its tallies) and does not replace it by "no longer running".
      jobsRef.current = { ...jobsRef.current, [projectId]: finished };
      setJobs((all) => ({ ...all, [projectId]: finished }));
      optsRef.current.onFinished(projectId);
    } else {
      setJobs((all) => ({ ...all, [projectId]: { state: "running", jobId: e.jobId, done: e.done, total: e.total } }));
    }
  }, []);

  /** A `job.progress` event's data (anything else is ignored). */
  const onEvent = useCallback(
    (data: unknown) => {
      if (!isRecheck(data)) return;
      seen.current.set(data.jobId, data);
      if (seen.current.size > 50) seen.current.delete(seen.current.keys().next().value!);
      const cur = jobsRef.current[data.projectId];
      if (cur?.state === "running" && cur.jobId === data.jobId) apply(data.projectId, data);
      // FR-348: a recheck of a project this screen is not following (started before the researcher left the library and
      // came back, so its start is not known here) is taken up from its event, so its progress and end are shown again
      // and the button stays off while it runs. A start being answered keeps its own job (its early events are kept above).
      else if (!cur || cur.state === "finished" || cur.state === "ended" || cur.state === "failed") {
        if (!data.finished) jobsRef.current = { ...jobsRef.current, [data.projectId]: { state: "running", jobId: data.jobId, done: data.done, total: data.total } };
        apply(data.projectId, data);
      }
    },
    [apply],
  );

  const start = useCallback(
    async (projectId: string) => {
      const cur = jobsRef.current[projectId];
      if (starting.current.has(projectId) || cur?.state === "starting" || cur?.state === "running") return;
      starting.current.add(projectId);
      setJobs((all) => ({ ...all, [projectId]: { state: "starting" } }));
      try {
        const { jobId, total } = await api.verification.recheckProject(projectId);
        const early = seen.current.get(jobId);
        const running: ProjectRecheck = { state: "running", jobId, done: 0, total };
        jobsRef.current = { ...jobsRef.current, [projectId]: running };
        setJobs((all) => ({ ...all, [projectId]: running }));
        if (early) apply(projectId, early);
      } catch (err) {
        if (isProjectLocked(err)) optsRef.current.onLocked(projectId);
        setJobs((all) => ({ ...all, [projectId]: { state: "failed", error: errorText(err, "The library service did not answer.") } }));
      } finally {
        starting.current.delete(projectId);
      }
    },
    [api, apply],
  );

  /**
   * FR-717: asks the service whether the project's recheck is running (a recheck started before the researcher left the
   * library and came back), so it is shown, and its button kept off, before its next event. The screen's own state wins:
   * a start being answered or a job followed is kept, and an answer about a job whose event has already arrived here is
   * older than that event and is dropped. A failed read leaves things as they are (the job's next event still shows it).
   *
   * R515 N2: asked `again` when the screen's event stream has reconnected, events of the job shown as running may have
   * been lost meanwhile. If the service then says it runs no recheck, that job has ended (its entry goes only at its end,
   * or when it stops for a move): it is no longer shown running, the button is free, and the badges are read again; the
   * status line says it is no longer running (FR-717: how it ended is not known here, so no tallies are said). If
   * it still runs, its progress is brought up to date. Only for the job shown when the question was asked.
   */
  const ask = useCallback(async (projectId: string, live: () => boolean, o: { again?: boolean } = {}) => {
    const before = jobsRef.current[projectId];
    let running: { jobId: string; done: number; total: number } | null;
    try {
      const ms = optsRef.current.firstReadMs;
      const left = leaving();
      ({ running } = ms === undefined ? await api.verification.recheckState(projectId, { signal: left }) : await readWithin((signal) => api.verification.recheckState(projectId, { signal }), ms, left));
    } catch {
      return;
    }
    if (!live() || starting.current.has(projectId)) return;
    const cur = jobsRef.current[projectId];
    if (o.again && before?.state === "running" && cur?.state === "running" && cur.jobId === before.jobId) {
      if (!running) {
        const ended: ProjectRecheck = { state: "ended" };
        jobsRef.current = { ...jobsRef.current, [projectId]: ended };
        setJobs((all) => ({ ...all, [projectId]: ended }));
        optsRef.current.onFinished(projectId);
      } else if (running.jobId === cur.jobId && running.done > cur.done) {
        const shown: ProjectRecheck = { state: "running", jobId: running.jobId, done: running.done, total: running.total };
        jobsRef.current = { ...jobsRef.current, [projectId]: shown };
        setJobs((all) => ({ ...all, [projectId]: shown }));
      }
      return;
    }
    if (!running || seen.current.has(running.jobId)) return;
    if (cur?.state === "starting" || cur?.state === "running") return;
    const shown: ProjectRecheck = { state: "running", jobId: running.jobId, done: running.done, total: running.total };
    jobsRef.current = { ...jobsRef.current, [projectId]: shown };
    setJobs((all) => ({ ...all, [projectId]: shown }));
  }, [api, leaving]);

  return { jobs, start, onEvent, ask };
}

export type ProjectRecheckControl = ReturnType<typeof useProjectRecheck>;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The button and its progress for one project (in the library's project menu). Only the start and
 * the end are announced (the live region's text changes twice, R113); the counter and the bar move
 * outside it, where a screen reader finds them when asked.
 */
export function RecheckProjectButton({ control, projectId, readOnly, reconnects = 0 }: { control: ProjectRecheckControl; projectId: string; readOnly: boolean; reconnects?: number }) {
  const job = control.jobs[projectId];
  const { ask } = control;
  // FR-717: a recheck already running is shown from the service's answer, not only from its next event.
  useEffect(() => {
    let live = true;
    void ask(projectId, () => live);
    return () => {
      live = false;
    };
  }, [ask, projectId]);
  // R515 N2: asked again each time the screen's event stream reconnects (`reconnects` counts them), as events may be lost.
  const projectRef = useRef(projectId);
  projectRef.current = projectId;
  useEffect(() => {
    if (reconnects === 0) return;
    let live = true;
    void ask(projectRef.current, () => live, { again: true });
    return () => {
      live = false;
    };
  }, [ask, reconnects]);
  const busy = job?.state === "starting" || job?.state === "running";
  return (
    <>
      <button type="button" disabled={readOnly || busy} aria-describedby={`recheck-${projectId}`} onClick={() => void control.start(projectId)}>
        Recheck project
      </button>
      {job?.state === "running" && (
        <span className="ao-muted">
          <span>
            {job.done} of {job.total}
          </span>{" "}
          <progress max={Math.max(job.total, 1)} value={Math.min(job.done, job.total)} aria-label="Project recheck progress" />
        </span>
      )}
      <span id={`recheck-${projectId}`} role="status" aria-label="Project recheck" className="ao-muted">
        {busy && "Rechecking the project's sources."}
        {job?.state === "finished" &&
          `Recheck finished: ${plural(job.changed ?? 0, "source changed", "sources changed")}${job.failed ? `, ${plural(job.failed, "source", "sources")} could not be checked` : ""}.`}
        {job?.state === "ended" && "The project recheck is no longer running."}
      </span>
      {job?.state === "failed" && (
        <span role="alert" className="ao-error">
          The project recheck did not start. {job.error}
        </span>
      )}
    </>
  );
}
