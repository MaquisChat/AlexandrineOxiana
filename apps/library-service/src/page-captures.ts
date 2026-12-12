import { randomUUID } from "node:crypto";
import { addAbortListener } from "node:events";
import { isClosed, LibraryClosedError, ProjectLockedError } from "@ao/library";
import { ApiError, toApiError } from "./errors.js";
import type { ServiceState, Session } from "./state.js";

interface Capture {
  captureId: string;
  projectId: string;
  end(reason: "stopped" | "locked" | "closed"): void;
}

/** One browser per service. Never put the browser promise on a work queue a move or close drains. */
export class PageCaptures {
  private current?: Capture;

  constructor(private readonly state: ServiceState) {}

  /**
   * Start before any asynchronous checks. The run must pass stop through to the browser and check it
   * before storing. Return the outcome (including expected failures) for synchronous publication here.
   */
  start<T>(s: Session, projectId: string, run: (stop: AbortSignal, captureId: string) => Promise<T>, publish?: (result: T, captureId: string) => void): string {
    const closing = s.closing.signal;
    const closed = () => this.state.session !== s || closing.aborted || this.state.shuttingDown || isClosed(s.lib);
    if (closed()) throw toApiError(new LibraryClosedError());
    const lock = s.repo.lockStopOf(projectId);
    if (lock.aborted) throw toApiError(new ProjectLockedError(projectId));
    this.state.requireWritable();
    if (this.current) throw new ApiError(409, "PAGE_CAPTURE_RUNNING", "Another page is being saved. Wait until it has finished, then try again.");

    const captureId = randomUUID();
    const controller = new AbortController();
    const release = () => {
      onLock[Symbol.dispose]();
      onClose[Symbol.dispose]();
      if (this.current === capture) this.current = undefined;
    };
    const capture: Capture = {
      captureId, projectId,
      end(reason) {
        if (controller.signal.aborted) return;
        // Keep the slot until all synchronous cleanup (including the browser's) has run.
        controller.abort(reason);
        release();
      },
    };
    this.current = capture;
    // Another subscriber to either shared signal can call stopImmediatePropagation().
    const onLock = addAbortListener(lock, () => capture.end("locked"));
    const onClose = addAbortListener(closing, () => capture.end("closed"));
    try {
      void run(controller.signal, captureId).then((result) => {
        if (this.current === capture && !closed() && !lock.aborted && !this.state.startsHeld && s.lib.mode === "read-write") {
          publish?.(result, captureId);
        }
        release();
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

  running(): { captureId: string; projectId: string } | undefined {
    if (!this.current) return undefined;
    const { captureId, projectId } = this.current;
    return { captureId, projectId };
  }

  stop(captureId: string): void {
    if (this.current?.captureId === captureId) this.current.end("stopped");
  }

  endAll(_why: "close" | "quit"): void {
    this.current?.end("closed");
  }
}
