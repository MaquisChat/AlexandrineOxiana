import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { addPageText, isClosed, LibraryClosedError, pagesWithoutText, ProjectLockedError } from "@ao/library";
import { PAGE_TEXT_TEXT, type PageTextProgressEvent, type PageTextResponse, type PageTextState } from "@ao/shared";
import { ApiError } from "../errors.js";
import type { Session } from "../state.js";
import { projectParam, type Ctx } from "./util.js";

interface Reservation {
  lock: AbortSignal;
  running: PageTextState["running"];
}

/** Desktop routes only (server.ts extension allowlist). The reservation covers the initial scan too. */
export function registerPageText(app: FastifyInstance, ctx: Ctx): void {
  const { state } = ctx;
  const jobs = new WeakMap<Session, Map<string, Reservation>>();
  function registry(s: Session) {
    let entries = jobs.get(s);
    if (!entries) {
      entries = new Map();
      jobs.set(s, entries);
    }
    return entries;
  }

  // The same stop belongs to one project until lock. A new unlock gets a different stop.
  function check(s: Session, projectId: string, lock: AbortSignal) {
    if (state.session !== s || s.closing.signal.aborted || isClosed(s.lib)) throw new LibraryClosedError();
    if (lock.aborted) throw new ProjectLockedError(projectId);
  }

  // Concurrent screens share only an in-flight read. A press always takes a fresh list.
  const reads = new WeakMap<AbortSignal, { scan?: Promise<string[]> }>();
  app.get("/projects/:id/page-text", async (req): Promise<PageTextState> => {
    const projectId = projectParam(ctx, req);
    const s = state.requireSession();
    const lock = s.repo.lockStopOf(projectId);
    check(s, projectId, lock);
    for (;;) {
      let revision = reads.get(lock);
      if (!revision) {
        revision = {};
        reads.set(lock, revision);
      }
      revision.scan ??= pagesWithoutText(s.repo, projectId, s.closing.signal);
      const scan = revision.scan;
      let ids: string[];
      try {
        ids = await scan;
      } finally {
        if (revision.scan === scan) delete revision.scan;
        check(s, projectId, lock);
      }
      const job = registry(s).get(projectId);
      const running = job?.lock === lock ? job.running : null;
      // Progress takes precedence while busy. Only retry an outdated count when
      // idle, so a long scan doesn't restart for every page the job processes.
      if (!running && reads.get(lock) !== revision) continue;
      return { missing: ids.length, running: running ? { ...running } : null };
    }
  });

  app.post("/projects/:id/page-text", async (req): Promise<PageTextResponse> => {
    const projectId = projectParam(ctx, req);
    const s = state.requireSession();
    const lock = s.repo.lockStopOf(projectId);
    check(s, projectId, lock);
    state.requireWritable();
    const entries = registry(s);
    if (entries.has(projectId)) throw new ApiError(409, "PAGE_TEXT_RUNNING", PAGE_TEXT_TEXT.running);
    entries.set(projectId, { lock, running: null });
    let ids: string[];
    try {
      ids = await pagesWithoutText(s.repo, projectId, s.closing.signal);
      check(s, projectId, lock);
    } catch (err) {
      entries.delete(projectId);
      check(s, projectId, lock);
      throw err;
    }

    const jobId = randomUUID();
    const total = ids.length;
    const entry = { jobId, total, done: 0 };
    let added = 0, failed = 0;
    const base = { kind: "page-text", jobId, projectId } as const;
    function run(current: Session, currentLock: AbortSignal) {
      const active = registry(current);
      active.set(projectId, { lock: currentLock, running: entry });
      void state.startWork("page-text", async (ctl) => {
        try {
          check(current, projectId, currentLock);
          while (entry.done < total) {
            if (ctl.stopping) {
              // The move registry supplies the new handle, or the same one after a rollback.
              return (next: Session) => {
                if (currentLock.aborted || registry(next).has(projectId) || !next.repo.listProjects().some((p) => p.id === projectId)) return;
                run(next, next.repo.lockStopOf(projectId));
              };
            }
            try {
              const result = await addPageText(current.repo, projectId, ids[entry.done]!, current.closing.signal);
              if (result === "added") added++;
              else if (result !== "gone") failed++;
            } catch (err) {
              if (err instanceof ProjectLockedError || err instanceof LibraryClosedError) throw err;
              failed++;
            }
            check(current, projectId, currentLock);
            entry.done++;
            reads.delete(currentLock);
            state.events.publish("job.progress", { ...base, total, done: entry.done, finished: false } satisfies PageTextProgressEvent);
          }
          state.events.publish("job.progress", { ...base, total, done: entry.done, added, failed, finished: true } satisfies PageTextProgressEvent);
        } catch (err) {
          // No counts after a lock or close, and no events in a different library.
          if (!state.session || state.session === current) {
            const stopped = err instanceof ProjectLockedError ? "locked" : "closed";
            state.events.publish("job.progress", { ...base, done: 0, total: 0, finished: true, stopped } satisfies PageTextProgressEvent);
          }
        } finally {
          reads.delete(currentLock);
          active.delete(projectId);
        }
      });
    }
    run(s, lock);
    return { jobId, total };
  });
}
