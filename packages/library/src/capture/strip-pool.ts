import { createHash } from "node:crypto";
import { compact, HelperBudget } from "../citation/sandbox-input.js";
import {
  type Body, type BoundedStripFrame, STRIP_OUTPUT_LIMIT, STRIP_SLICE_LIMIT, STRIP_STRING_LIMIT, stripInputBody,
} from "../helper-frames.mjs";
import { type Helper, helpersStopped, startHelper } from "../helper-process.js";
import { ResourceMissingError } from "../resources.js";

/** Cleaner processes at once, through each one's exit (R104 I2) … */
export const PLACES = 2;
/** … and pages waiting for a place (R107). Beyond that a page is refused at once. */
export const WAITING = 8;
/** A page that ran out of time is refused at once if sent again within this long (R107). */
export const RETRY_MS = 10 * 60_000;
const ENTRY_BYTES = 4096;
const CHUNK = 64 * 1024;
// An input of up to 1 Mi units is copied, so that a small part of a large string never keeps the whole of it alive
// uncharged (R1145). JavaScript cannot tell such a part from a string of its own, so length alone decides. A longer
// input is read from the caller's own string, as the service's heap has no room for another copy of each of ten large
// pages. No capture hands over a part: its page is a whole string of its own from JSON.parse (the request's body, or
// the browser's answer), which the capture holds until the pool has settled.
const COPY_UNITS = 1024 * 1024;
const CHUNK_OVERHEAD = 128; // String header, concatenation node and alignment.
// FR-928 trial allowances for one active place, in bytes. V8 strings and wire
// bodies take at most two bytes a unit. No citation-specific limits or browser cap.
const PIPE_SCRATCH = 1024 * 1024; // Pipe chunks and input encoding.
const SLICE_SCRATCH = 2 * STRIP_SLICE_LIMIT; // One maximum slice of a bounded reply.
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
  resolve(frame: BoundedStripFrame): void;
  reject(error: Error): void;
}

// Charge the input at two bytes a unit until its process has exited, whether or not it is copied: the pool may outlive
// the caller's use of it. The check for that much free heap also leaves V8 room to flatten a string built of parts.
// Hash its UTF-16 units through one small buffer. The body only encodes them as the helper pulls bytes.
function snapshot(html: string, budget: HelperBudget) {
  const bytes = 2 * html.length;
  const copied = html.length <= COPY_UNITS;
  const scratch = Math.min(CHUNK, bytes) + (copied ? bytes : 0); // The copy's own flattening too.
  budget.grow(ENTRY_BYTES + bytes + (copied ? Math.ceil(bytes / CHUNK) * CHUNK_OVERHEAD : 0) + scratch);
  const buffer = Buffer.allocUnsafe(Math.min(CHUNK, bytes));
  const hash = createHash("sha256");
  for (let i = 0; i < html.length; i += CHUNK / 2) {
    hash.update(buffer.subarray(0, buffer.write(html.slice(i, i + CHUNK / 2), "utf16le")));
  }
  const body = stripInputBody(copied ? compact(html, buffer) : html);
  budget.shrink(scratch);
  return { body, hash: hash.digest("hex") };
}

/**
 * Internal trial. The storage caller owns the charge for the reply, as a string or bytes, until done.
 * From delivery onward it must also charge its own slice scratch: 2 * STRIP_SLICE_LIMIT for each live
 * slice of a bounded reply. The place's allowance for one slice ends with the helper.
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

  run(html: string, consumer: HelperBudget): Promise<BoundedStripFrame> {
    return new Promise((resolve, reject) => {
      if (helpersStopped() || typeof html !== "string") throw new StripPoolError("failed");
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
      if (recent || this.#waiting.length >= WAITING) {
        budget.release();
        throw new StripPoolError(recent ? "recent" : "busy");
      }
      const job = { ...input, budget, consumer, resolve, reject };
      if (this.#active === PLACES) {
        this.#waiting.push(job);
        return;
      }
      ++this.#active;
      this.#peak = Math.max(this.#peak, this.#active);
      this.#start(job, now);
    });
  }

  #release(budget: HelperBudget) {
    budget.release();
    const next = this.#waiting.shift();
    // The waiter already owns the place. No await and no decrement/increment gap.
    if (next) this.#start(next, performance.now());
    else --this.#active;
  }

  #start(job: Job, admitted: number) {
    const { heapMb = 512, timeoutMs = 10_000 } = this.#limits;
    const deadline = admitted + timeoutMs;
    let helper: Helper<BoundedStripFrame> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    let bytes = 0;
    const finish = (error?: unknown, frame?: BoundedStripFrame) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const now = performance.now();
      if (now >= deadline) {
        this.#timeouts.set(job.hash, now + RETRY_MS);
        job.reject(new StripPoolError("timeout"));
      } else if (frame) {
        try {
          if (frame.op === "html") job.budget.transferTo(job.consumer, bytes);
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
    const watch = () => {
      const remaining = deadline - performance.now();
      if (remaining <= 0) finish();
      else timer = setTimeout(watch, Math.ceil(remaining));
    };
    const allowed = () => !settled && !helpersStopped() && performance.now() < deadline;
    if (!allowed()) return finish();
    try {
      job.budget.grow(ACTIVE_BYTES);
    } catch {
      return finish(new StripPoolError("busy"));
    }
    try {
      if (!allowed()) return finish();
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
