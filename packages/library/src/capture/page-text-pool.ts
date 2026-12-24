import { HelperBudget, onHelperRelease } from "../citation/sandbox-input.js";
import { type Body, type Frame, PAGE_INPUT_UNITS, PAGE_OUTPUT_UNITS, pageInputBody, pagePostBody } from "../helper-frames.mjs";
import { type Helper, helpersStopped, startHelper } from "../helper-process.js";
import type { PageText } from "./page-text.js";

/** Page text processes at once, through each one's exit … */
export const PLACES = 2;
/**
 * … and pages waiting beyond those. With PLACES + WAITING jobs unsettled, all of which may wait for memory or for a
 * process to exit, a page gets no text now (R847 (2)).
 */
export const WAITING = 8;
// FR-928 trial allowance for one place, in bytes: pipe chunks and encoding, then the text's wire buffer and its string,
// which briefly coexist, at two bytes a unit each.
const ACTIVE_BYTES = 1024 * 1024 + 2 * (2 * PAGE_OUTPUT_UNITS);

/** The answers to each request that carry a text. */
const METHODS: Record<"article" | "whole" | "social", PageText["method"][]> = {
  article: ["readability", "whole-page"],
  whole: ["whole-page"],
  social: ["social-post"],
};

export interface PageRequest {
  html: string;
  /** Makes only this social post's own text, in one attempt (R1040 A(b)). */
  postId?: string;
  /** The caller's own budget already counts `html` until the text has settled, so it is not counted again. */
  charged?: boolean;
}

export interface PageLimits {
  heapMb?: number;
  timeoutMs?: number;
  /** For the second attempt. */
  wholeTimeoutMs?: number;
}

interface Job {
  /** Both are dropped as the job settles: its place may outlive it, and must not keep the page. */
  page?: PageRequest;
  resolve?(text?: PageText): void;
  budget: HelperBudget;
  consumer: HelperBudget;
  placed: boolean;
  /** Ends the current attempt at once. */
  end?(): void;
  unlisten?(): void;
}

/**
 * Makes saved pages' text, each attempt in a process of its own. Resolves with the text, or with undefined when there is
 * none, when it cannot be made, when too many pages wait, or at once when `stop` ends the job. Never rejects.
 *
 * Attempt 1 makes the article, or else the whole page's text. When it fails in any way but a stop, attempt 2 makes only
 * the whole page's text, once the first process has exited (R847 (2)). A social post has no attempt 2.
 *
 * Pages start in the order they came, each once a place is free and the shared allowance has room for it. A place, with
 * its allowance, serves both attempts and is given back only when the last process has exited, however early its job
 * has settled. A page is never refused for want of memory: it waits until some is given back. The queue itself holds
 * no charge, so it never keeps other work waiting. The time limits count from each attempt's start.
 */
export class PageTextPool {
  readonly #limits: PageLimits;
  readonly #waiting: Job[] = [];
  #active = 0;
  #occupied = 0;
  #peak = 0;
  #alive = 0;
  #started = 0;

  /** The limits are read as each attempt starts. */
  constructor(limits: PageLimits = {}) {
    this.#limits = limits;
  }

  /** `active` counts jobs, `occupied` the places held (`peak`: the most at once), `alive` and `started` processes. */
  stats() {
    return {
      active: this.#active, occupied: this.#occupied, alive: this.#alive, queued: this.#waiting.length,
      started: this.#started, peak: this.#peak,
    };
  }

  /** The charge for the text passes to `consumer`, which the caller releases when done with it. */
  run(page: PageRequest, consumer: HelperBudget, stop?: AbortSignal): Promise<PageText | undefined> {
    return new Promise((resolve) => {
      if (stop?.aborted || helpersStopped() || page.html.length > PAGE_INPUT_UNITS ||
          // By jobs, not places: a settled job whose process has yet to exit turns no page away.
          this.#active + this.#waiting.length >= PLACES + WAITING) return resolve(undefined);
      const job: Job = { page, resolve, consumer, budget: new HelperBudget(), placed: false };
      if (stop) this.#endOn(stop, job);
      this.#waiting.push(job);
      this.#next();
    });
  }

  /** A method of its own, so that its listener does not keep the caller's string. */
  #endOn(stop: AbortSignal, job: Job) {
    const abort = () => {
      job.end?.();
      this.#settle(job);
      // It may have been the one that waited for memory. In a turn of its own, as jobs are often stopped together.
      queueMicrotask(this.#next);
    };
    stop.addEventListener("abort", abort, { once: true });
    job.unlisten = () => stop.removeEventListener("abort", abort);
  }

  #settle(job: Job, text?: PageText) {
    const { resolve } = job;
    if (!resolve) return;
    if (text) {
      // Within the place's allowance, so no charge can refuse the text here. A consumer already released counts nothing.
      try {
        job.budget.transferTo(job.consumer, 2 * text.text.length);
      } catch {
        // The place still counts it until its process has exited.
      }
    }
    job.unlisten?.();
    job.page = job.resolve = job.end = job.unlisten = undefined;
    if (job.placed) --this.#active;
    else this.#waiting.splice(this.#waiting.indexOf(job), 1);
    resolve(text);
  }

  /** Starts waiting pages, oldest first, while there are places and memory for them. */
  readonly #next = () => {
    while (this.#waiting.length) {
      const job = this.#waiting[0]!;
      if (helpersStopped()) {
        this.#settle(job);
        continue;
      }
      if (this.#occupied >= PLACES) return;
      const { html, charged } = job.page!;
      try {
        job.budget.charge(ACTIVE_BYTES + (charged ? 0 : 2 * html.length));
      } catch {
        return onHelperRelease(this.#next);
      }
      this.#waiting.shift();
      job.placed = true;
      ++this.#active;
      ++this.#occupied;
      this.#peak = Math.max(this.#peak, this.#occupied);
      this.#attempt(job, false);
    }
  };

  #attempt(job: Job, whole: boolean): void {
    const { heapMb = 512, timeoutMs = 15_000, wholeTimeoutMs = 10_000 } = this.#limits;
    const final = whole || job.page!.postId !== undefined;
    let helper: Helper | undefined;
    let over = false;
    const end = () => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      try {
        helper?.kill();
      } catch {
        // Only its exit frees the place.
      }
    };
    const fail = () => {
      if (over) return;
      end();
      if (final) this.#settle(job);
    };
    const exited = (): void => {
      fail();
      if (job.resolve && !helpersStopped()) return this.#attempt(job, true);
      this.#settle(job);
      job.budget.release();
      --this.#occupied;
      queueMicrotask(this.#next);
    };
    const allowed = () => !over && !helpersStopped();
    // Each answer goes straight to its callback, so that one read just before the exit is seen before `exited` runs.
    const ask = (op: Parameters<Helper["request"]>[0], body: Body | undefined, answered: (frame: Frame) => void) => {
      helper!.request(op, body, allowed).then((frame) => {
        if (over) return;
        try {
          answered(frame);
        } catch {
          fail();
        }
      }, fail);
    };
    const expect = ({ op }: Frame, wanted: string) => {
      if (op !== wanted) throw new Error();
    };
    const send = () => {
      const op = whole ? "whole" : final ? "social" : "article";
      ask(op, pageInputBody(job.page!.html), (frame) => {
        const method = METHODS[op].find((m) => m === frame.op);
        const text = method && frame.body ? { text: frame.body, method } : undefined;
        if (!text) expect(frame, final && !whole ? "null-social" : "null-whole");
        end();
        this.#settle(job, text);
      });
    };
    const timer = setTimeout(fail, whole ? wholeTimeoutMs : timeoutMs); // Also counts the launch and the loading.
    job.end = end;
    try {
      helper = startHelper(heapMb, "page");
    } catch {
      return exited(); // No process.
    }
    const launched = helper.pid !== undefined;
    if (launched) {
      ++this.#alive;
      ++this.#started;
    }
    void helper.exited.then(() => {
      if (launched) --this.#alive;
      exited();
    });
    ask("start", undefined, (loaded) => {
      expect(loaded, "loaded");
      const { postId } = job.page!;
      if (postId === undefined) return send();
      ask("post", pagePostBody(postId), (ready) => {
        expect(ready, "ready");
        send();
      });
    });
  }
}
