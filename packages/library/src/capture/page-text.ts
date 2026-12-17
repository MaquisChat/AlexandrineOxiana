/**
 * A saved page's text (stage 2, Task 2): Readability's article when the page has one of at least
 * PAGE_TEXT_MIN_ARTICLE_CHARS characters, else the whole page's text (extract/markup-text.mjs `markupToText`, the one
 * implementation that extract/names.ts re-exports); at most PAGE_TEXT_MAX_CHARS characters. Stored as a derived asset of
 * kind `page-text` of the page's `html-snapshot` original (repo/assets.ts `addDerivedText`), indexed as `ocr-text` and
 * `transcript` are (index/load.ts).
 *
 * Nothing of a saved page is ever executed or fetched, and nothing of it reaches a log: the text is made by jsdom and
 * Readability (page-text-dom.mjs: no scripts, no resources, a silent console) and markupToText in a worker thread that
 * is handed the page by message and answers by message, whose own output is drained and dropped. The pool has the page
 * cleaner's limits (R104 I2, R107): PAGE_TEXT_MAX_WORKERS at once, PAGE_TEXT_MAX_WAITING waiting, a heap cap of
 * PAGE_TEXT_HEAP_MB (a process-wide --max-old-space-size overrides that cap, as for the cleaner, FR-740).
 *
 * Ruling R847 (2): no text is ever made on the main thread. One job is at most two worker runs: (i) the article,
 * budget PAGE_TEXT_TIMEOUT_MS, and when there is none (or a shorter one) the whole page's text in that same run; (ii)
 * only when run (i) ran out of time or memory or failed, a run that makes ONLY the whole page's text, budget
 * PAGE_TEXT_WHOLE_TIMEOUT_MS. When that fails too, or the queue is full, the page gets no text now (`pageTextNeeded`
 * leaves it for the later press).
 *
 * Ruling R847 (1, 3): the text is made after the capture's answer, by a job that belongs to the open library
 * (`pageTextJob`, as the OCR queue, R562): none starts once the library is closed; at its close every waiting job is
 * dropped and every running worker ended at once, and the close does not wait for a worker; at an encrypted project's
 * lock (its `lockStopOf`) its jobs end the same way. `pageTextIdle` resolves when no job of the library waits or runs.
 *
 * FR-928 (R1101): a worker can never end the whole process. Guard A: a page longer than PAGE_TEXT_MAX_HTML_CHARS never
 * reaches a worker (it gets no text now, as when both runs run out of memory). Guard B: a worker is handed its page only
 * once it reports that it has loaded its modules, and a stop asked before that is carried out at that report (or after
 * PAGE_TEXT_LOAD_HOLD_MS); the job itself ends at once, as any stop.
 */
import { Worker } from "node:worker_threads";
import { closingSignal, isClosed, onClose, type Library } from "../library.js";
import { DERIVED_TEXT_MAX_CHARS } from "../repo/assets.js";
import { LibraryClosedError } from "../repo/errors.js";
import { repoLibrary, type Repo } from "../repo/repo.js";
import { pageTextWorkerUrl } from "../resources.js";

export { PAGE_TEXT_KIND, pageTextApplies, pageTextNeeded } from "./page-parent.js";
export const PAGE_TEXT_MIN_ARTICLE_CHARS = 500,
  /** The repository's limit for a derived text (Ruling R847 (5)): one constant. */
  PAGE_TEXT_MAX_CHARS = DERIVED_TEXT_MAX_CHARS,
  PAGE_TEXT_TIMEOUT_MS = 15_000;
/** Ruling R847 (2): the budget of the second run, which makes only the whole page's text. */
export const PAGE_TEXT_WHOLE_TIMEOUT_MS = 10_000;
/** Workers making a page's text at the same time; more wait their turn … */
export const PAGE_TEXT_MAX_WORKERS = 2;
/** … at most this many; beyond that the page gets no text now (Ruling R847 (2)). */
export const PAGE_TEXT_MAX_WAITING = 8;
/** Each worker's heap cap (MB). */
export const PAGE_TEXT_HEAP_MB = 256;
/**
 * FR-928 (R1101) Guard A: the longest (stripped) HTML handed to a worker, in characters. Node gives a worker at its heap
 * cap about 16 MB more while it stops it; a run still adding more than that at the cap (markupToText decoding a page
 * dense with character references, as the 5 MB page of U+00A0, stored as 31 million characters) ends the whole process
 * instead. Measured on the real worker (Node 22): at this length a page made of references needs at most about 150 MB
 * in either run, and the caps at which such a run can end the process lie at or below about 130 MB, against the worker's
 * 256 MB (512 MB under the app's heap setting); a page of U+00A0 reaches the 256 MB cap at about 7 million characters.
 * (Pages of other shapes may still reach the cap at this length: their runs end alone, R847 (2).)
 */
export const PAGE_TEXT_MAX_HTML_CHARS = 3 * 1024 * 1024;
/**
 * FR-928 (R1101) Guard B: the longest a stop waits for a still-loading worker's report before it ends the worker anyway.
 * The worker loads in about 0.4 s; a worker that has not reported 30 s after its stop is stuck, not loading, and an
 * unended worker would keep its memory for good.
 */
export const PAGE_TEXT_LOAD_HOLD_MS = 30_000;
/** Test seam: the time budgets in force (PAGE_TEXT_TIMEOUT_MS, PAGE_TEXT_WHOLE_TIMEOUT_MS, PAGE_TEXT_LOAD_HOLD_MS). */
export const pageTextTuning = { timeoutMs: PAGE_TEXT_TIMEOUT_MS, wholeTimeoutMs: PAGE_TEXT_WHOLE_TIMEOUT_MS, loadHoldMs: PAGE_TEXT_LOAD_HOLD_MS };

export interface PageText {
  text: string;
  method: "readability" | "whole-page" | "social-post";
}

let active = 0;
let peak = 0;
let started = 0;
/** Stops asked while their worker was still loading, not yet carried out (Guard B). */
let held = 0;
/** A job waiting for a worker: `take` hands it a slot, false when its stop came first (the slot goes to the next). */
interface Waiter {
  take: (release: () => void) => boolean;
}
const waiting: Waiter[] = [];

/**
 * Workers running now, the most seen at once, those waiting, workers started so far, and stops held until their worker
 * reports loaded (tests, diagnostics).
 */
export function pageTextStats(): { active: number; peak: number; queued: number; started: number; held: number } {
  return { active, peak, queued: waiting.length, started, held };
}

class Busy extends Error {}
class Stopped extends Error {}
const NEVER = new AbortController().signal;

/** A slot's release, once only: the slot is freed at once; the waiting jobs are served after the current task's stops. */
function releaser(): () => void {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    active--;
    // Served on a microtask: every job stopped by the same lock or close has left the queue by then.
    queueMicrotask(serve);
  };
}

/** Hands free slots to waiting jobs, in their order, skipping those whose stop came. */
function serve(): void {
  while (active < PAGE_TEXT_MAX_WORKERS && waiting.length) {
    const w = waiting.shift()!;
    active++;
    if (w.take(releaser())) peak = Math.max(peak, active);
    else active--;
  }
}

/**
 * A worker slot, taken synchronously when one is free and none waits; else the job waits (at most PAGE_TEXT_MAX_WAITING:
 * then Busy). A waiting job whose `signal` is aborted leaves the queue at once (Stopped).
 */
function slot(signal: AbortSignal): Promise<() => void> {
  if (signal.aborted) return Promise.reject(new Stopped());
  if (active < PAGE_TEXT_MAX_WORKERS && !waiting.length) {
    active++;
    peak = Math.max(peak, active);
    return Promise.resolve(releaser());
  }
  if (waiting.length >= PAGE_TEXT_MAX_WAITING) return Promise.reject(new Busy());
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      const i = waiting.indexOf(w);
      if (i >= 0) waiting.splice(i, 1);
      reject(new Stopped());
    };
    const w: Waiter = {
      take: (release) => {
        if (signal.aborted) return false;
        signal.removeEventListener("abort", onAbort);
        resolve(release);
        return true;
      },
    };
    signal.addEventListener("abort", onAbort, { once: true });
    waiting.push(w);
  });
}

type Answer = { text: string | null; method: PageText["method"] };

/**
 * One worker run: `mode` "article" (Readability, else the whole page's text in the same run) or "whole" (only the whole
 * page's text) or "social-post" (only the isolated caption). Rejects when the worker fails, runs out of time or memory,
 * answers nonsense, or `signal` is aborted.
 *
 * Guard B (FR-928, R1101): terminate() while a worker still instantiates the ES modules jsdom loads with require() ends
 * the whole process (CI #547). So the worker first reports that it has loaded ({ loaded: true }, posted after its
 * imports), and only then is it handed the page. A run that ends before that report (a time-out or a stop) settles at
 * once, as any; its worker, which has nothing of the page, is ended at the report, at its own exit, or after
 * `pageTextTuning.loadHoldMs`, whichever comes first. Once it has reported, a worker is ended at once.
 */
function inWorker(html: string, mode: "article" | "whole" | "social-post", timeoutMs: number, signal: AbortSignal, postId?: string): Promise<Answer> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Stopped());
    const worker = new Worker(pageTextWorkerUrl(), {
      resourceLimits: { maxOldGenerationSizeMb: PAGE_TEXT_HEAP_MB },
      // The worker's own output is never piped to the process's: drained and dropped.
      stdout: true,
      stderr: true,
    });
    started++;
    worker.stdout.resume();
    worker.stderr.resume();
    let state: "loading" | "loaded" | "exited" = "loading";
    /** The worker's end, held until its report (or exit, or the hold's limit) when the run ended while it loaded. */
    let heldEnd: (() => void) | undefined;
    const end = () => {
      if (state === "loaded") void worker.terminate().catch(() => {});
      if (state !== "loading") return;
      held++;
      const limit = setTimeout(() => heldEnd?.(), pageTextTuning.loadHoldMs);
      heldEnd = () => {
        heldEnd = undefined;
        clearTimeout(limit);
        held--;
        void worker.terminate().catch(() => {});
      };
    };
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      end();
      fn();
    };
    const onAbort = () => finish(() => reject(new Stopped()));
    const timer = setTimeout(() => finish(() => reject(new Error("timed out"))), timeoutMs);
    signal.addEventListener("abort", onAbort, { once: true });
    worker.on("message", (m: { loaded?: unknown; ok?: unknown; text?: unknown; method?: unknown }) => {
      if (state === "loading") {
        state = "loaded";
        if (settled) return heldEnd?.(); // the run ended while it loaded: ended now (if not yet), never handed the page
        if (m?.loaded !== true) return finish(() => reject(new Error("failed"))); // anything before its report is nonsense
        worker.postMessage({ html, mode, postId, minChars: PAGE_TEXT_MIN_ARTICLE_CHARS, maxChars: PAGE_TEXT_MAX_CHARS });
        return;
      }
      finish(() => {
        const method = m?.method;
        const text = m?.text;
        const methodOk = mode === "social-post"
          ? method === "social-post"
          : method === "whole-page" || (method === "readability" && mode === "article");
        const textOk = text === null ? method !== "readability" : typeof text === "string" && text.length > 0 && text.length <= PAGE_TEXT_MAX_CHARS;
        if (m?.ok === true && methodOk && textOk) resolve({ text: text as string | null, method: method as PageText["method"] });
        else reject(new Error("failed"));
      });
    });
    worker.once("error", () => finish(() => reject(new Error("failed"))));
    worker.once("exit", () => {
      state = "exited";
      heldEnd?.();
      finish(() => reject(new Error("ended")));
    });
  });
}

/**
 * The page's text from its (stripped) HTML, made in a worker (Ruling R847 (2): at most two runs, nothing on the main
 * thread); undefined when the page has no text, when both runs failed, when the queue is full, or when `signal` was
 * aborted (the job's lock or close: its worker is ended at once, and a waiting job leaves the queue).
 */
export async function pageTextOf(strippedHtml: string, signal: AbortSignal = NEVER): Promise<PageText | undefined> {
  return runExtraction(strippedHtml, signal, { mode: "article" });
}

/** R1040 A(b): the matching post alone, never an article or whole-page fallback. */
export function socialPostTextOf(html: string, postId: string, signal: AbortSignal): Promise<PageText | undefined> {
  return runExtraction(html, signal, { mode: "social-post", postId });
}

async function runExtraction(
  strippedHtml: string,
  signal: AbortSignal,
  request: { mode: "article" } | { mode: "social-post"; postId: string },
): Promise<PageText | undefined> {
  // Guard A (FR-928, R1101): never handed to a worker; no text now, as when both runs run out of memory (R847 (2)).
  if (strippedHtml.length > PAGE_TEXT_MAX_HTML_CHARS) return undefined;
  let release: () => void;
  try {
    release = await slot(signal);
  } catch {
    return undefined; // the queue is full, or the job was stopped while it waited
  }
  // The slot is given back the moment the job is stopped (inside the lock or close; the next job takes it just after).
  signal.addEventListener("abort", release, { once: true });
  try {
    let answer: Answer;
    try {
      answer = await inWorker(strippedHtml, request.mode, pageTextTuning.timeoutMs, signal,
        request.mode === "social-post" ? request.postId : undefined);
    } catch {
      if (signal.aborted || request.mode === "social-post") return undefined;
      try {
        answer = await inWorker(strippedHtml, "whole", pageTextTuning.wholeTimeoutMs, signal);
      } catch {
        return undefined;
      }
    }
    return answer.text === null ? undefined : { text: answer.text, method: answer.method };
  } finally {
    signal.removeEventListener("abort", release);
    release();
  }
}

// ------------------------------------------------------------------------------------------
// Ruling R847 (1, 3): the jobs of an open library.

interface LibraryJobs {
  /** Aborted at the library's close (or `disposePageText`): every job of the library stops. */
  stop: AbortController;
  running: Set<Promise<unknown>>;
}
const jobsOf = new WeakMap<Library, LibraryJobs>();

function jobsFor(lib: Library): LibraryJobs {
  let jobs = jobsOf.get(lib);
  if (!jobs) {
    const mine: LibraryJobs = { stop: new AbortController(), running: new Set() };
    jobs = mine;
    jobsOf.set(lib, mine);
    // At the close: every waiting job dropped, every running worker ended, at once; the close does not wait for them
    // (a job already inside its governed change is the repository's to finish, as any change).
    onClose(lib, {
      drain: () => {
        mine.stop.abort(new LibraryClosedError());
        return Promise.resolve();
      },
      holdsTurn: () => false,
    });
  }
  return jobs;
}

/**
 * Runs `run` in the background as a page-text job of `repo`'s library: never once the library is closed or the project's
 * `lockStop` is aborted. `run` gets the job's stop (the library's close, and `lockStop` for an encrypted project).
 * Never rejects; nothing of an error is logged.
 */
export function pageTextJob(repo: Repo, lockStop: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<void>): void {
  void runPageTextJob(repo, lockStop, run).catch(() => {
    // The page stays without its text; the press adds it later.
  });
}

/** The same lifetime for a foreground press, preserving the result and the reason for a stop. */
export async function runPageTextJob<T>(repo: Repo, lockStop: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const lib = repoLibrary(repo);
  if (isClosed(lib)) throw new LibraryClosedError();
  lockStop?.throwIfAborted();
  const jobs = jobsFor(lib);
  const closing = closingSignal(lib);
  const signal = AbortSignal.any([jobs.stop.signal, ...(lockStop ? [lockStop] : []), ...(closing ? [closing] : [])]);
  signal.throwIfAborted();
  const job = run(signal);
  jobs.running.add(job);
  try {
    return await job;
  } finally {
    jobs.running.delete(job);
  }
}

/** Resolves when no page-text job of `repo`'s library waits or runs (tests, the smoke script, the later press). */
export async function pageTextIdle(repo: Repo): Promise<void> {
  const jobs = jobsOf.get(repoLibrary(repo));
  while (jobs && jobs.running.size) await Promise.allSettled([...jobs.running]);
}

/**
 * Ends every page-text job of `repo`'s library at once (as at its close) and resolves when none runs: before a move's
 * copy (the service's quiesce, beside the OCR queue's disposal), so nothing is written into the folder being copied. A
 * job asked for afterwards starts afresh.
 */
export async function disposePageText(repo: Repo): Promise<void> {
  const lib = repoLibrary(repo);
  const jobs = jobsOf.get(lib);
  if (!jobs) return;
  jobsOf.delete(lib);
  jobs.stop.abort(new LibraryClosedError());
  while (jobs.running.size) await Promise.allSettled([...jobs.running]);
}
