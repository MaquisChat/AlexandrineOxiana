/**
 * A saved page's text (stage 2, Task 2): Readability's article when the page has one of at least
 * PAGE_TEXT_MIN_ARTICLE_CHARS characters, else the whole page's text (extract/markup-text.mjs `markupToText`, the one
 * implementation that extract/names.ts re-exports); at most PAGE_TEXT_MAX_CHARS characters. Stored as a derived asset of
 * kind `page-text` of the page's `html-snapshot` original (repo/assets.ts `addDerivedText`), indexed as `ocr-text` and
 * `transcript` are (index/load.ts).
 *
 * Nothing of a saved page is ever executed or fetched, and nothing of it reaches a log: the text is made by jsdom and
 * Readability (page-text-dom.mjs: no scripts, no resources, a silent console) and markupToText in a process of its own
 * (page-text-pool.ts, FR-928), which may read its own code and packages only, gets the page and gives the text through
 * its pipes, and whose other output is dropped. PAGE_TEXT_MAX_WORKERS run at once and PAGE_TEXT_MAX_WAITING wait (R104
 * I2, R107), each with a heap cap of PAGE_TEXT_HEAP_MB that the service's own heap setting does not reach. A page that
 * runs out of memory, or is stopped at any moment, ends that process alone.
 *
 * Ruling R847 (2): no text is ever made on the main thread. One job is at most two runs: (i) the article, budget
 * PAGE_TEXT_TIMEOUT_MS, and when there is none (or a shorter one) the whole page's text in that same run; (ii) only when
 * run (i) ran out of time or memory or failed, a run that makes ONLY the whole page's text, budget
 * PAGE_TEXT_WHOLE_TIMEOUT_MS, once the first process has exited. When that fails too, or the queue is full, the page gets
 * no text now (`pageTextNeeded` leaves it for the later press).
 *
 * Ruling R847 (1, 3): the text is made after the capture's answer, by a job that belongs to the open library
 * (`pageTextJob`, as the OCR queue, R562): none starts once the library is closed; at its close every waiting job is
 * dropped and every running process ended at once, and the close does not wait for a process; at an encrypted project's
 * lock (its `lockStopOf`) its jobs end the same way. `pageTextIdle` resolves when no job of the library waits or runs. A
 * job's place is free for another page only once its process has exited.
 *
 * FR-928 (R1101) Guard A: a page longer than PAGE_TEXT_MAX_HTML_CHARS never reaches a process; it gets no text now, and a
 * later press gets none either while that limit stands.
 */
import { HelperBudget } from "../citation/sandbox-input.js";
import { closingSignal, isClosed, onClose, type Library } from "../library.js";
import { DERIVED_TEXT_MAX_CHARS } from "../repo/assets.js";
import { LibraryClosedError } from "../repo/errors.js";
import { repoLibrary, type Repo } from "../repo/repo.js";
import { type PageRequest, PageTextPool } from "./page-text-pool.js";

export { PAGE_TEXT_KIND, pageTextApplies, pageTextNeeded } from "./page-parent.js";
/** Processes making a page's text at the same time, and pages waiting beyond those (Ruling R847 (2)). */
export { PLACES as PAGE_TEXT_MAX_WORKERS, WAITING as PAGE_TEXT_MAX_WAITING } from "./page-text-pool.js";
export const PAGE_TEXT_MIN_ARTICLE_CHARS = 500,
  /** The repository's limit for a derived text (Ruling R847 (5)): one constant. */
  PAGE_TEXT_MAX_CHARS = DERIVED_TEXT_MAX_CHARS,
  PAGE_TEXT_TIMEOUT_MS = 15_000;
/** Ruling R847 (2): the budget of the second run, which makes only the whole page's text. */
export const PAGE_TEXT_WHOLE_TIMEOUT_MS = 10_000;
/** Each worker's heap cap (MB), in its own process (R1113). */
export const PAGE_TEXT_HEAP_MB = 512;
/**
 * FR-928 (R1101) Guard A: the longest stripped HTML whose text is made, in characters (its string length). Set while the
 * worker ran inside the service, where a run that asked for one large allocation at its heap cap ended the whole service
 * (CI #534, #542: the 5 MB page of U+00A0, stored as 31 million characters of "&nbsp;"). It stands until a longer one has
 * been measured (R1105, R1113). Its cost: ordinary pages of about 3.7 to 5.2 million characters, which once got their
 * text under the app's 512 MB heap setting, get none now.
 */
export const PAGE_TEXT_MAX_HTML_CHARS = 3 * 1024 * 1024;
/** Test seam: the limits in force (PAGE_TEXT_TIMEOUT_MS, PAGE_TEXT_WHOLE_TIMEOUT_MS, PAGE_TEXT_HEAP_MB). */
export const pageTextTuning = { timeoutMs: PAGE_TEXT_TIMEOUT_MS, wholeTimeoutMs: PAGE_TEXT_WHOLE_TIMEOUT_MS, heapMb: PAGE_TEXT_HEAP_MB };

export interface PageText {
  text: string;
  method: "readability" | "whole-page" | "social-post";
}

/** Shared by every library of the service. */
const pool = new PageTextPool(pageTextTuning);

/**
 * Jobs at work, places held (each until its process has exited; `peak`: the most at once), processes alive, jobs waiting
 * and processes started so far (tests, diagnostics).
 */
export function pageTextStats(): { active: number; occupied: number; peak: number; queued: number; started: number; alive: number } {
  return pool.stats();
}

/** What a job's texts count against the shared helper memory (FR-928), by the signal its `run` is given. */
interface JobCharge {
  /** Released at the job's end, when its text has been stored. */
  consumer: HelperBudget;
  /** Started by a capture, whose own charge for the page lasts until the job's end (browser-capture.ts `chargingHtml`). */
  captured: boolean;
}
const charges = new WeakMap<AbortSignal, JobCharge>();

/**
 * The page's text from its (stripped) HTML, made in a process of its own (Ruling R847 (2): at most two runs, nothing on
 * the main thread); undefined when the page has no text, when both runs failed, when the queue is full, or when `signal`
 * (the job's own) was aborted (the job's lock or close: its process is ended at once, and a waiting job leaves the
 * queue). A page that the shared helper memory has no room for waits, and is not refused.
 */
export async function pageTextOf(strippedHtml: string, signal?: AbortSignal): Promise<PageText | undefined> {
  return runExtraction({ html: strippedHtml, charged: signal && charges.get(signal)?.captured }, signal);
}

/** R1040 A(b): the matching post alone, never an article or whole-page fallback. Its page is always read from the store. */
export function socialPostTextOf(html: string, postId: string, signal: AbortSignal): Promise<PageText | undefined> {
  return runExtraction({ html, postId }, signal);
}

async function runExtraction(page: PageRequest, signal?: AbortSignal): Promise<PageText | undefined> {
  // Guard A (FR-928, R1101): no text now (its cost: PAGE_TEXT_MAX_HTML_CHARS); pageTextNeeded still names the page, and
  // a later press gets no text for it either while this limit stands.
  if (page.html.length > PAGE_TEXT_MAX_HTML_CHARS) return undefined;
  const job = signal && charges.get(signal);
  if (job) return pool.run(page, job.consumer, signal);
  const consumer = new HelperBudget();
  try {
    return await pool.run(page, consumer, signal);
  } finally {
    consumer.release();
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
    // At the close: every waiting job dropped, every running process ended, at once; the close does not wait for them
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
 * Resolves when this job finishes or cannot start. After a stop its process may still be exiting. Never rejects or logs
 * an error. For a page whose capture counts it against the shared helper memory until this job ends.
 */
export function pageTextJob(repo: Repo, lockStop: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<void>): Promise<void> {
  return runJob(repo, lockStop, run, true).catch(() => {
    // The page stays without its text; the press adds it later.
  });
}

/** The same lifetime for a foreground press, preserving the result and the reason for a stop. */
export function runPageTextJob<T>(repo: Repo, lockStop: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  return runJob(repo, lockStop, run, false);
}

async function runJob<T>(
  repo: Repo, lockStop: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>, captured: boolean,
): Promise<T> {
  const lib = repoLibrary(repo);
  if (isClosed(lib)) throw new LibraryClosedError();
  lockStop?.throwIfAborted();
  const jobs = jobsFor(lib);
  const closing = closingSignal(lib);
  const signal = AbortSignal.any([jobs.stop.signal, ...(lockStop ? [lockStop] : []), ...(closing ? [closing] : [])]);
  signal.throwIfAborted();
  const consumer = new HelperBudget();
  charges.set(signal, { consumer, captured });
  let job: Promise<T> | undefined;
  try {
    job = run(signal);
    jobs.running.add(job);
    return await job;
  } finally {
    if (job) jobs.running.delete(job);
    consumer.release();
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
