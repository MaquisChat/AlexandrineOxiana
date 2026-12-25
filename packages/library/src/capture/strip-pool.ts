import { createHash } from "node:crypto";
import { HelperBudget, helperUsage, onHelperRelease } from "../citation/sandbox-input.js";
import {
  type Body, type BoundedStripFrame, STRIP_OUTPUT_LIMIT, STRIP_SLICE_LIMIT, STRIP_STRING_LIMIT, stripInputBody,
} from "../helper-frames.mjs";
import { type Helper, helpersStopped, startHelper } from "../helper-process.js";
import { ResourceMissingError } from "../resources.js";

/** Cleaner processes at once, through each one's exit (R104 I2) … */
export const PLACES = 2;
/** … and pages waiting beyond those (R107), for a place or for memory. After that a page is refused at once. */
export const WAITING = 8;
/** A page that ran out of time is refused at once if sent again within this long (R107). */
export const RETRY_MS = 10 * 60_000;
/**
 * The time one page has, from the moment it has a place (R107), unless the pool is given another. The one number for
 * it: the captures' HTML_STRIP_TIMEOUT_MS is this (FR-985: 20 s, where it was 10 s).
 */
export const TIMEOUT_MS = 20_000;
const ENTRY_BYTES = 4096;
const CHUNK = 64 * 1024;
// An input of up to 1 Mi units is copied, so that a small part of a large string never keeps the whole of it alive
// uncharged (R1145). JavaScript cannot tell such a part from a string of its own, so length alone decides. A longer
// input is read from the caller's own string. The copy is a buffer, as the service's heap may have no room for another
// copy of each of ten pages. No capture hands over a part: its page is a whole string of its own from JSON.parse (the
// request's body, or the browser's answer), which the capture holds until the pool has settled.
const COPY_UNITS = 1024 * 1024;
// FR-928 trial allowances for one active place, in bytes. V8 strings and wire
// bodies take at most two bytes a unit. No citation-specific limits or browser cap.
const PIPE_SCRATCH = 1024 * 1024; // Pipe chunks and input encoding.
// One maximum slice of a bounded reply. A place needs no more of the V8 heap than this: the wire buffer is external,
// and Node keeps a decoded string longer than about 1 MB outside the heap too (strip-pool-real.test.ts checks).
// That is too little to refuse a page for, or to make it wait, when the heap is short: pages count against the shared
// allowance alone.
const SLICE_SCRATCH = 2 * STRIP_SLICE_LIMIT;
const BOUNDED_REPLY = STRIP_OUTPUT_LIMIT; // Above the threshold only the wire buffer is held.
const DECODED_REPLY = 2 * (2 * STRIP_STRING_LIMIT); // Otherwise the wire buffer and its string briefly coexist.
const ACTIVE_BYTES = PIPE_SCRATCH + SLICE_SCRATCH + Math.max(BOUNDED_REPLY, DECODED_REPLY);

export class StripPoolError extends Error {
  constructor(readonly reason: "busy" | "recent" | "timeout" | "failed") {
    super();
    this.name = "StripPoolError";
  }
}

interface Job {
  body: Body;
  hash: string;
  budget: HelperBudget;
  consumer: HelperBudget;
  /** Stops listening for the end of the page's capture, once the page has settled. */
  unlisten?(): void;
  /** Set once the page has a place: ends it with its capture's reason. The place goes when its process has gone. */
  end?(reason: unknown): void;
  resolve(frame: BoundedStripFrame): void;
  reject(error: Error): void;
}

// Charge the input at two bytes a unit until its process has exited, whether or not it is copied: the pool may outlive
// the caller's use of it. Hash its UTF-16 units through one small buffer. The body only encodes them, or hands out the
// copy, as the helper pulls bytes.
function snapshot(html: string, budget: HelperBudget) {
  const bytes = 2 * html.length;
  const scratch = Math.min(CHUNK, bytes);
  budget.charge(ENTRY_BYTES + bytes + scratch);
  const buffer = Buffer.allocUnsafe(scratch);
  const hash = createHash("sha256");
  for (let i = 0; i < html.length; i += CHUNK / 2) {
    hash.update(buffer.subarray(0, buffer.write(html.slice(i, i + CHUNK / 2), "utf16le")));
  }
  const input = stripInputBody(html);
  const body = html.length > COPY_UNITS ? input : copy(html, input);
  budget.shrink(scratch);
  return { body, hash: hash.digest("hex") };
}

/** The bytes of `text` in one buffer of their own, outside the V8 heap. */
function copy(text: string, { encoding, length }: Body): Body {
  const bytes = Buffer.allocUnsafeSlow(length);
  bytes.write(text, encoding === "u16" ? "utf16le" : "latin1");
  return {
    encoding,
    length,
    *chunks() {
      for (let i = 0; i < length; i += CHUNK) yield bytes.subarray(i, i + CHUNK);
    },
  };
}

/**
 * Internal trial. The storage caller owns the charge for the reply, as a string or bytes, until done.
 * With a bounded reply it also takes over the place's allowance for one slice, so it may keep one live at a time.
 *
 * Pages start in the order they came, each once a place is free and the shared allowance has room for it. A page whose
 * memory does not fit stays first in the queue while any charge is held that does not belong to the queue itself, and
 * is tried again whenever one is given back. So it always ends: it starts, the service stops helper work, or nothing
 * is left that could give memory back and it is refused as busy. This counts on one pool a service.
 *
 * When `stop` ends a page's capture, the page ends at once with the signal's own reason (FR-987). One still in the
 * queue leaves it. A running one's process is ended, and its place is free once that process has gone.
 */
export class StripPool {
  readonly #limits: { heapMb?: number; timeoutMs?: number };
  readonly #timeouts = new Map<string, number>();
  readonly #waiting: Job[] = [];
  #active = 0;
  #peak = 0;
  #alive = 0;
  #started = 0;

  /** The limits are read as each page starts. */
  constructor(limits: { heapMb?: number; timeoutMs?: number } = {}) {
    this.#limits = limits;
  }

  stats() {
    return {
      active: this.#active, alive: this.#alive, queued: this.#waiting.length,
      started: this.#started, peak: this.#peak,
    };
  }

  run(html: string, consumer: HelperBudget, stop?: AbortSignal): Promise<BoundedStripFrame> {
    return new Promise((resolve, reject) => {
      if (helpersStopped() || typeof html !== "string") throw new StripPoolError("failed");
      stop?.throwIfAborted();
      const now = performance.now();
      const budget = new HelperBudget();
      let input;
      try {
        input = snapshot(html, budget);
      } catch {
        budget.release();
        throw new StripPoolError("busy");
      }
      for (const [key, until] of this.#timeouts) if (now >= until) this.#timeouts.delete(key);
      const recent = this.#timeouts.has(input.hash);
      if (recent || this.#active + this.#waiting.length >= PLACES + WAITING) {
        budget.release();
        throw new StripPoolError(recent ? "recent" : "busy");
      }
      const job: Job = { ...input, budget, consumer, resolve, reject };
      if (stop) this.#endOn(stop, job);
      this.#waiting.push(job);
      this.#next();
    });
  }

  /**
   * Ends a page with its capture, waiting or running. A method of its own, so that its listener does not keep the
   * caller's string. The listener runs inside whatever ends the capture (a lock, a close or a stop), so it must never
   * throw.
   */
  #endOn(stop: AbortSignal, job: Job) {
    const end = () => {
      if (job.end) return job.end(stop.reason); // It has a place: #start ends it.
      this.#waiting.splice(this.#waiting.indexOf(job), 1);
      // Also wakes the queue, if this page was the one that waited for memory.
      job.budget.release();
      job.reject(stop.reason as Error);
    };
    stop.addEventListener("abort", end, { once: true });
    job.unlisten = () => stop.removeEventListener("abort", end);
  }

  /** The oldest page leaves the queue refused: its capture's end is no longer listened for. */
  #shift() {
    this.#waiting.shift()!.unlisten?.();
  }

  #release(budget: HelperBudget) {
    budget.release();
    --this.#active;
    // No await, so an arrival never finds the place free before the oldest waiter has had it.
    this.#next();
  }

  /** Starts waiting pages, oldest first, while there are places and memory for them. */
  readonly #next = () => {
    while (this.#active < PLACES && this.#waiting.length) {
      const job = this.#waiting[0]!;
      if (!helpersStopped()) { // Otherwise #start refuses the page.
        try {
          job.budget.charge(ACTIVE_BYTES);
        } catch {
          // The queue's own charges stay until each page's turn, so only the others can make room.
          const queued = this.#waiting.reduce((n, { budget }) => n + budget.charged, 0);
          if (helperUsage() > queued) return onHelperRelease(this.#next);
          this.#shift();
          job.budget.release();
          job.reject(new StripPoolError("busy"));
          continue;
        }
      }
      this.#waiting.shift(); // Still listening: its capture's end also ends it while it runs.
      ++this.#active;
      this.#peak = Math.max(this.#peak, this.#active);
      this.#start(job);
    }
  };

  #start(job: Job) {
    const { heapMb = 512, timeoutMs = TIMEOUT_MS } = this.#limits;
    const deadline = performance.now() + timeoutMs;
    let helper: Helper<BoundedStripFrame> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    let bytes = 0;
    let ended: { reason: unknown } | undefined;
    const finish = (error?: unknown, frame?: BoundedStripFrame) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      job.unlisten?.();
      const now = performance.now();
      if (now >= deadline) {
        this.#timeouts.set(job.hash, now + RETRY_MS);
        job.reject(new StripPoolError("timeout"));
      } else if (ended) {
        // Its capture ended first: the same reason as for a page that still waited. It did not run out of time.
        job.reject(ended.reason as Error);
      } else if (frame) {
        try {
          // Within the place's reservation, so nothing can refuse the reply here.
          if (frame.op === "html") job.budget.transferTo(job.consumer, bytes + (typeof frame.body === "string" ? 0 : SLICE_SCRATCH));
          job.resolve(frame);
        } catch {
          job.reject(new StripPoolError("failed"));
        }
      } else {
        job.reject(error instanceof ResourceMissingError || error instanceof StripPoolError
          ? error : new StripPoolError("failed"));
      }
      // The exit callback keeps the job. Its settlers would keep the promise, and
      // with it a reply that the consumer may stop charging before the helper exits.
      job.resolve = job.reject = () => {};
      if (!helper) return this.#release(job.budget); // no process launched
      try {
        helper.kill();
      } catch {
        // The caller is settled. Only exited can release this place.
      }
    };
    job.end = (reason) => {
      ended = { reason };
      finish();
    };
    const watch = () => {
      const remaining = deadline - performance.now();
      if (remaining <= 0) finish();
      else timer = setTimeout(watch, Math.ceil(remaining));
    };
    const allowed = () => !settled && !helpersStopped() && performance.now() < deadline;
    if (!allowed()) return finish();
    try {
      helper = startHelper(heapMb, "strip");
      const launched = helper.pid !== undefined;
      if (launched) {
        ++this.#alive;
        ++this.#started;
      }
      // Includes a pending write after a complete answer, and asynchronous
      // launch errors without a PID. Never free capacity merely on kill().
      void helper.exited.then(() => {
        if (launched) --this.#alive;
        this.#release(job.budget);
      });
      if (!allowed()) return finish();
      watch();
      if (settled) return;
      void helper.request("clean", job.body, allowed, (wireBytes) => {
        // The codec validates encoding and size before this call. The caller
        // keeps either exactly these bytes or their string, which takes at
        // most as many in V8. The rest of the reservation ends with the helper.
        if (!allowed()) throw new StripPoolError("failed");
        bytes = wireBytes;
      }).then((frame) => {
        if (!allowed()) return finish();
        finish(undefined, frame);
      }, finish);
    } catch (error) {
      finish(error);
    }
  }
}
