/**
 * A saved page's text (stage 2, Task 2): Readability's article when the page has one of at least
 * PAGE_TEXT_MIN_ARTICLE_CHARS characters, else the whole page's text (extract/names.ts `markupToText`); at most
 * PAGE_TEXT_MAX_CHARS characters. Stored as a derived asset of kind `page-text` of the page's `html-snapshot` original
 * (repo/assets.ts `addDerivedText`), indexed as `ocr-text` and `transcript` are (index/load.ts).
 *
 * Nothing of a saved page is ever executed or fetched, and nothing of it reaches a log: the article is made by jsdom and
 * Readability (page-text-dom.mjs: no scripts, no resources, a silent console) in a worker thread that is handed the
 * page by message and answers by message, whose own output is drained and dropped. The pool has the page cleaner's
 * limits (R104 I2, R107): PAGE_TEXT_MAX_WORKERS at once, PAGE_TEXT_MAX_WAITING waiting, PAGE_TEXT_TIMEOUT_MS each and
 * a heap cap of PAGE_TEXT_HEAP_MB (a process-wide --max-old-space-size overrides that cap, as for the cleaner, FR-740).
 * A worker that fails, runs out of time or memory, or a full queue, ends in the whole page's text on the main thread
 * (markupToText is linear in its input).
 */
import { Worker } from "node:worker_threads";
import type { Asset, SourceFile } from "@ao/core";
import { markupToText } from "../extract/names.js";
import { DERIVED_TEXT_MAX_CHARS } from "../repo/assets.js";
import { pageTextWorkerUrl } from "../resources.js";

export const PAGE_TEXT_KIND = "page-text",
  PAGE_TEXT_MIN_ARTICLE_CHARS = 500,
  /** The repository's limit for a derived text (Ruling R847 (5)): one constant. */
  PAGE_TEXT_MAX_CHARS = DERIVED_TEXT_MAX_CHARS,
  PAGE_TEXT_TIMEOUT_MS = 15_000;
/** Workers making a page's text at the same time; more wait their turn … */
export const PAGE_TEXT_MAX_WORKERS = 2;
/** … at most this many; beyond that the whole page's text is made without a worker. */
export const PAGE_TEXT_MAX_WAITING = 8;
/** Each worker's heap cap (MB). */
export const PAGE_TEXT_HEAP_MB = 256;
/** Test seam: the time budget in force (PAGE_TEXT_TIMEOUT_MS). */
export const pageTextTuning = { timeoutMs: PAGE_TEXT_TIMEOUT_MS };

export interface PageText {
  text: string;
  method: "readability" | "whole-page";
}

/**
 * Which sources get a page text: Open point A, answer (a) — a web page (type `webpage`) saved with the browser
 * extension (`browser_capture`). A social post saved with the extension gets none. Answer (b) would be a change of this
 * function alone (and its test).
 */
export function pageTextApplies(sf: SourceFile): boolean {
  return sf.source.type === "webpage" && sf.source.provenance.captureMethod === "browser_capture";
}

/** The webpage's browser_capture `html-snapshot` original that has no `page-text` child yet; undefined when none. */
export function pageTextNeeded(sf: SourceFile): Asset | undefined {
  if (!pageTextApplies(sf)) return undefined;
  const live = sf.assets.filter((a) => a.status !== "destroyed");
  return live.find((a) => a.role === "original" && a.kind === "html-snapshot" && !live.some((c) => c.kind === PAGE_TEXT_KIND && (c.derivation?.parents ?? []).includes(a.id)));
}

let active = 0;
let peak = 0;
let started = 0;
const waiting: Array<() => void> = [];

/** Workers running now, the most seen at once, those waiting, and workers started so far (tests, diagnostics). */
export function pageTextStats(): { active: number; peak: number; queued: number; started: number } {
  return { active, peak, queued: waiting.length, started };
}

class Busy extends Error {}

async function slot(): Promise<() => void> {
  if (active >= PAGE_TEXT_MAX_WORKERS) {
    if (waiting.length >= PAGE_TEXT_MAX_WAITING) throw new Busy();
    await new Promise<void>((r) => waiting.push(r));
  }
  active++;
  peak = Math.max(peak, active);
  return () => {
    active--;
    waiting.shift()?.();
  };
}

/** The article's text from a worker, or null when the page has none; rejects when the worker fails or runs out of time. */
function inWorker(html: string): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(pageTextWorkerUrl(), {
      resourceLimits: { maxOldGenerationSizeMb: PAGE_TEXT_HEAP_MB },
      // The worker's own output is never piped to the process's: drained and dropped.
      stdout: true,
      stderr: true,
    });
    started++;
    worker.stdout.resume();
    worker.stderr.resume();
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate().catch(() => {});
      fn();
    };
    const timer = setTimeout(() => finish(() => reject(new Error("timed out"))), pageTextTuning.timeoutMs);
    worker.once("message", (m: { ok?: unknown; text?: unknown }) =>
      finish(() => (m?.ok === true && (typeof m.text === "string" || m.text === null) ? resolve(m.text as string | null) : reject(new Error("failed")))),
    );
    worker.once("error", () => finish(() => reject(new Error("failed"))));
    worker.once("exit", () => finish(() => reject(new Error("ended"))));
    worker.postMessage({ html, minChars: PAGE_TEXT_MIN_ARTICLE_CHARS, maxChars: PAGE_TEXT_MAX_CHARS });
  });
}

/** `s` cut at `max` UTF-16 units, one less where the cut would split a surrogate pair (as page-text-dom.mjs `cut`). */
function cut(s: string, max: number): string {
  if (s.length <= max) return s;
  const code = s.charCodeAt(max - 1);
  return s.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max);
}

/** The page's text from its (stripped) HTML; undefined when the page has no text at all. */
export async function pageTextOf(strippedHtml: string): Promise<PageText | undefined> {
  let article: string | null = null;
  try {
    const release = await slot();
    try {
      article = await inWorker(strippedHtml);
    } finally {
      release();
    }
  } catch {
    // Busy, failed, out of time or memory, or no worker script: the whole page's text below.
    article = null;
  }
  if (article !== null) {
    const text = cut(article, PAGE_TEXT_MAX_CHARS);
    if (text.length >= PAGE_TEXT_MIN_ARTICLE_CHARS) return { text, method: "readability" };
  }
  const whole = cut(markupToText(strippedHtml, PAGE_TEXT_MAX_CHARS), PAGE_TEXT_MAX_CHARS);
  return whole ? { text: whole, method: "whole-page" } : undefined;
}
