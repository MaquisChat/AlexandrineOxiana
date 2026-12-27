import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { earlierComments, isClosed, LibraryClosedError, makeCommentsSearchable, PolicyDeniedError, ProjectLockedError, type EarlierComments, type RecordReads } from "@ao/library";
import { COMMENTS_TEXT, type CommentTextProgressEvent, type CommentTextResponse, type CommentTextState } from "@ao/shared";
import { ApiError } from "../errors.js";
import type { Session } from "../state.js";
import { countReads, recordsChanged, sharedWalk } from "./backfill-reads.js";
import { projectParam, type Ctx } from "./util.js";

interface Reservation {
  lock: AbortSignal;
  running: CommentTextState["running"];
}

/**
 * The videos saved before comments were searchable: how many there are, and the work that makes them searchable one
 * after the other. Desktop routes only (server.ts extension allowlist). The reservation covers the initial list too.
 */
export function registerCommentText(app: FastifyInstance, ctx: Ctx): void {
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

  const list = (s: Session, projectId: string, records?: RecordReads) =>
    earlierComments(s.repo, s.index, projectId, state.indexSettled(s), s.closing.signal, ...(records ? [records] : []));

  // Concurrent screens share only an in-flight read, and its records with the saved pages' count. A press always takes a fresh list.
  const reads = countReads<EarlierComments>();
  app.get("/projects/:id/comment-text", async (req): Promise<CommentTextState> => {
    const projectId = projectParam(ctx, req);
    const s = state.requireSession();
    const lock = s.repo.lockStopOf(projectId);
    check(s, projectId, lock);
    const { list: found, running } = await reads.current(lock, () => sharedWalk(lock, (records) => list(s, projectId, records)), () => check(s, projectId, lock), () => {
      const job = registry(s).get(projectId);
      return job?.lock === lock ? job.running : null;
    });
    return { missing: found.pending.length, beyondHelp: found.beyondHelp.length, running: running ? { ...running } : null };
  });

  app.post("/projects/:id/comment-text", async (req): Promise<CommentTextResponse> => {
    const projectId = projectParam(ctx, req);
    const s = state.requireSession();
    const lock = s.repo.lockStopOf(projectId);
    check(s, projectId, lock);
    state.requireWritable();
    const entries = registry(s);
    // The one sentence about saved comments that exists; no screen sends this request yet.
    if (entries.has(projectId)) throw new ApiError(409, "COMMENT_TEXT_RUNNING", COMMENTS_TEXT.loading);
    entries.set(projectId, { lock, running: null });
    let ids: string[];
    try {
      ids = (await list(s, projectId)).pending;
      check(s, projectId, lock);
    } catch (err) {
      entries.delete(projectId);
      check(s, projectId, lock);
      throw err;
    }

    const jobId = randomUUID();
    const total = ids.length;
    const entry = { jobId, total, done: 0 };
    let made = 0, failed = 0;
    const base = { kind: "comment-text", jobId, projectId } as const;
    function run(current: Session, currentLock: AbortSignal) {
      const active = registry(current);
      active.set(projectId, { lock: currentLock, running: entry });
      void state.startWork("comment-text", async (ctl) => {
        try {
          check(current, projectId, currentLock);
          let refused = false;
          while (entry.done < total && !refused) {
            if (ctl.stopping) {
              // The move registry supplies the new handle, or the same one after a rollback.
              return (next: Session) => {
                if (currentLock.aborted || registry(next).has(projectId) || !next.repo.listProjects().some((p) => p.id === projectId)) return;
                run(next, next.repo.lockStopOf(projectId));
              };
            }
            try {
              // A library that may be written has an index; without one nothing can be made searchable.
              if (!current.index) throw new LibraryClosedError();
              const result = await makeCommentsSearchable(current.repo, current.index, projectId, ids[entry.done]!, current.closing.signal);
              if (result === "searchable") made++;
              else if (result !== "gone") failed++;
            } catch (err) {
              if (err instanceof ProjectLockedError || err instanceof LibraryClosedError) throw err;
              // The next video would get the same answer from the project's rules, and one more denied entry each.
              if (err instanceof PolicyDeniedError) refused = true;
              else failed++;
            }
            check(current, projectId, currentLock);
            reads.changed(currentLock);
            recordsChanged(currentLock);
            if (refused) break;
            entry.done++;
            state.events.publish("job.progress", { ...base, total, done: entry.done, finished: false } satisfies CommentTextProgressEvent);
          }
          state.events.publish("job.progress", {
            ...base, total, done: entry.done, made, failed, finished: true, ...(refused ? { refused: true as const } : {}),
          } satisfies CommentTextProgressEvent);
        } catch (err) {
          // No counts after a lock or close, and no events in a different library.
          if (!state.session || state.session === current) {
            const stopped = err instanceof ProjectLockedError ? "locked" : "closed";
            state.events.publish("job.progress", { ...base, done: 0, total: 0, finished: true, stopped } satisfies CommentTextProgressEvent);
          }
        } finally {
          reads.changed(currentLock);
          recordsChanged(currentLock);
          active.delete(projectId);
        }
      });
    }
    run(s, lock);
    return { jobId, total };
  });
}
