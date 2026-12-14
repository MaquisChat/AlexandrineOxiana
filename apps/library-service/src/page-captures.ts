import { randomUUID } from "node:crypto";
import { addAbortListener } from "node:events";
import { isClosed, LibraryClosedError, ProjectLockedError } from "@ao/library";
import {
  cleanPageCaptureResult,
  type PageCaptureOutcome, type PageCapturePhase, type PageCaptureProgressEvent,
  type PageCaptureResult, type PageCaptureStatus,
} from "@ao/shared";
import { ApiError, toApiError } from "./errors.js";
import type { ServiceState, Session } from "./state.js";

interface Capture {
  captureId: string;
  projectId: string;
  session: Session;
  lock: AbortSignal;
  controller: AbortController;
  phase?: PageCapturePhase;
  live(): boolean;
  end(reason: "stopped" | "locked" | "closed"): void;
  release(): void;
}

interface History {
  session: Session;
  onClose: Disposable;
  last: Map<string, { outcome: PageCaptureOutcome; lock: AbortSignal; onLock: Disposable }>;
}

/** One browser per service. Never put the browser promise on a work queue a move or close drains. */
export class PageCaptures {
  private current?: Capture;
  private history?: History;

  constructor(private readonly state: ServiceState) {}

  private closed(s: Session): boolean {
    return this.state.session !== s || s.closing.signal.aborted || this.state.shuttingDown || isClosed(s.lib);
  }

  private reserve(s: Session, projectId: string): Capture {
    if (this.closed(s)) throw toApiError(new LibraryClosedError());
    const lock = s.repo.lockStopOf(projectId);
    if (lock.aborted) throw toApiError(new ProjectLockedError(projectId));
    this.state.requireWritable();
    if (this.current) throw new ApiError(409, "PAGE_CAPTURE_RUNNING", "Another page is being saved. Wait until it has finished, then try again.");

    const controller = new AbortController();
    const capture: Capture = {
      captureId: randomUUID(), projectId, session: s, controller, lock,
      live: () => this.current === capture && !this.closed(s) && !lock.aborted && !this.state.startsHeld,
      release: () => {
        onLock[Symbol.dispose]();
        onClose[Symbol.dispose]();
        if (this.current === capture) this.current = undefined;
      },
      end(reason) {
        // Keep the slot through synchronous cleanup. A page Stop may race a commit, so keep
        // listening for lock and close until the storage call gives its authoritative answer.
        if (reason === "stopped" && controller.signal.aborted) return;
        controller.abort(reason);
        if (reason !== "stopped" || !capture.phase) capture.release();
      },
    };
    this.current = capture;
    // Another subscriber to either shared signal can call stopImmediatePropagation().
    const onLock = addAbortListener(lock, () => capture.end("locked"));
    const onClose = addAbortListener(s.closing.signal, () => capture.end("closed"));
    return capture;
  }

  /**
   * Start before any asynchronous checks. The run must pass stop through to the browser and check it
   * before storing. Return the outcome (including expected failures) for synchronous publication here.
   */
  start<T>(s: Session, projectId: string, run: (stop: AbortSignal, captureId: string) => Promise<T>, publish?: (result: T, captureId: string) => void): string {
    const capture = this.reserve(s, projectId);
    const { controller, captureId } = capture;
    try {
      void run(controller.signal, captureId).then((result) => {
        if (capture.live() && s.lib.mode === "read-write") publish?.(result, captureId);
        capture.release();
      }).catch(() => {
        if (controller.signal.aborted) return;
        capture.end("stopped");
        // A browser error may contain the address or page text. Do not retain it or log it.
        this.state.opts.log.warn({}, "page capture failed");
      });
    } catch {
      capture.end("stopped");
      throw toApiError(new Error());
    }
    return captureId;
  }

  /** Reserve before the route's asynchronous checks. Only an accepted request becomes a public run. */
  async beginPage<T>(
    s: Session, projectId: string,
    prepare: (signal: AbortSignal) => Promise<T>,
    run: (prepared: T, signal: AbortSignal, saving: () => void) => Promise<PageCaptureResult>,
  ): Promise<{ captureId: string }> {
    const capture = this.reserve(s, projectId);
    const { captureId, controller: { signal } } = capture;
    let prepared: T;
    try {
      // A lock or close must also release the POST if an outstanding check never answers.
      const check = prepare(signal);
      let onStop!: Disposable;
      const stopped = new Promise<never>((_, reject) => {
        onStop = addAbortListener(signal, () => reject(new LibraryClosedError()));
      });
      try {
        prepared = await Promise.race([check, stopped]);
      } finally {
        onStop[Symbol.dispose]();
      }
      if (!capture.live() || signal.aborted) throw new LibraryClosedError();
      if (s.lib.mode !== "read-write") this.state.requireWritable();
    } catch (error) {
      const stale = !capture.live() || signal.aborted;
      capture.end("stopped");
      if (stale) throw toApiError(capture.lock.aborted ? new ProjectLockedError(projectId) : new LibraryClosedError());
      throw error;
    }

    void this.runPage(capture, (saving) => run(prepared, signal, saving));
    return { captureId };
  }

  private async runPage(capture: Capture, run: (saving: () => void) => Promise<PageCaptureResult>): Promise<void> {
    const { projectId, captureId, controller: { signal } } = capture;
    const base = { kind: "page" as const, projectId, captureId };
    let saved: (() => void) | undefined;
    const progress = (phase: PageCapturePhase) => {
      if (signal.aborted || !capture.live() || capture.phase === phase) return;
      if (phase === "saving") {
        // The route tracks preflights separately. A move must not dispose page text until a committed
        // save has finished rechecking the source and starting its background text work.
        void this.state.startWork("page-save", () => new Promise<void>((resolve) => { saved = resolve; }));
      }
      capture.phase = phase;
      this.state.events.publish("capture.progress", { ...base, phase, finished: false } satisfies PageCaptureProgressEvent);
    };
    try {
      progress("opening");
      let result: PageCaptureResult;
      try {
        result = signal.aborted ? { end: "stopped" } : cleanPageCaptureResult(await run(() => progress("saving")));
      } catch {
        // Never retain the browser exception, its message, or private input.
        capture.end("stopped");
        result = { end: "failed" };
      }
      if (!capture.live() || !capture.phase) return;
      this.remember(capture, { ...result, captureId });
      this.state.events.publish("capture.progress", {
        ...base, phase: capture.phase, finished: true, ...result,
      } satisfies PageCaptureProgressEvent);
    } finally {
      saved?.();
      capture.release();
    }
  }

  private remember({ session, projectId, lock }: Capture, outcome: PageCaptureOutcome): void {
    if (!this.history || this.history.session !== session) {
      this.clearHistory();
      this.history = {
        session, last: new Map(),
        onClose: addAbortListener(session.closing.signal, () => this.clearHistory()),
      };
    }
    const { last } = this.history;
    last.get(projectId)?.onLock[Symbol.dispose]();
    const onLock = addAbortListener(lock, () => last.delete(projectId));
    last.set(projectId, { outcome: structuredClone(outcome), lock, onLock });
  }

  private clearHistory(): void {
    if (!this.history) return;
    this.history.onClose[Symbol.dispose]();
    for (const entry of this.history.last.values()) entry.onLock[Symbol.dispose]();
    this.history = undefined;
  }

  status(s: Session, projectId: string): PageCaptureStatus {
    if (this.closed(s) || this.state.startsHeld) return {};
    const status: PageCaptureStatus = {};
    const active = this.current;
    if (active?.phase && active.session === s && active.projectId === projectId && active.live()) {
      status.running = { captureId: active.captureId, phase: active.phase };
    }
    const entry = this.history?.session === s && this.history.last.get(projectId);
    if (entry && !entry.lock.aborted) status.last = structuredClone(entry.outcome);
    return status;
  }

  stopPage(s: Session, projectId: string, captureId: string): void {
    const active = this.current;
    if (active?.phase && active.session === s && active.projectId === projectId && active.captureId === captureId && active.live()) {
      active.end("stopped");
    }
  }

  running(): { captureId: string; projectId: string } | undefined {
    if (!this.current) return undefined;
    const { captureId, projectId } = this.current;
    return { captureId, projectId };
  }

  stop(captureId: string): void {
    if (this.current?.captureId === captureId) this.current.end("stopped");
  }

  endAll(_why: "close" | "quit"): void {
    this.clearHistory();
    this.current?.end("closed");
  }
}
