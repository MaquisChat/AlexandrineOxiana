import cp from "node:child_process";
import { addAbortListener } from "node:events";
import type { Request, Response } from "playwright-core";
import { PAGE_FETCH_PORTS } from "./address.js";
import type { BrowserStartFailure } from "./browser.js";
import type { BrowserFound } from "./locate.js";
import { OwnedBrowserError, startOwnedBrowser, type OwnedBrowser } from "./owned-browser.js";
import { startFetchProxy, type FetchProxy } from "./proxy.js";
import { renderPage, type RenderedPage, type RenderNote } from "./render.js";

const PAGE_NAV_TIMEOUT_MS = 30_000;
const PAGE_SETTLE_MS = 5_000;
const PAGE_CAPTURE_BUDGET_MS = 90_000;
const PAGE_MAX_BYTES = 100 * 1024 * 1024;
const PAGE_MAX_REQUESTS = 2_000;
const PAGE_MAX_RSS_BYTES = 1_536 * 1024 * 1024;

export type PageNote = RenderNote | "still-loading" | "data-limit" | "parts-refused" | "error-status";
export interface FetchedPage extends Omit<RenderedPage, "notes"> {
  requestedUrl: string;
  finalUrl: string;
  status: number;
  redirects: number;
  notes: PageNote[];
  browserVersion: string;
}
export type FetchEnd = "private-address" | "port" | "no-answer" | "budget" | "memory" |
  "download" | "crashed" | "start-failed" | "stopped" | "locked" | "closed";
export class PageFetchEnded extends Error {
  constructor(readonly end: FetchEnd, readonly detail?: BrowserStartFailure) {
    super(end);
    this.name = "PageFetchEnded";
  }
}

type End = (why: FetchEnd) => void;

function treeBytes(pid: number, listing: string): number {
  const children = new Map<number, number[]>();
  const rss = new Map<number, number>();
  for (const line of listing.trim().split("\n")) {
    const fields = line.trim().split(/\s+/);
    if (fields.length !== 3 || fields.some(field => !/^\d+$/.test(field))) throw Error();
    const [id, parent, kb] = fields.map(Number);
    if (id === undefined || parent === undefined || kb === undefined ||
        ![id, parent, kb].every(Number.isSafeInteger) || rss.has(id)) throw Error();
    rss.set(id, kb);
    const siblings = children.get(parent) ?? [];
    siblings.push(id);
    children.set(parent, siblings);
  }
  if (!rss.has(pid)) throw Error();
  let total = 0;
  const descendants = new Set([pid]);
  for (const id of descendants) {
    total += rss.get(id)! * 1024;
    for (const child of children.get(id) ?? []) descendants.add(child);
  }
  return total;
}

const PS_EVERY_MS = 1_000;
const PS_LIMIT_MS = 900;
const PS_STEP_MS = 300;

function watchMemory(pid: number, end: End) {
  let pending: cp.ChildProcess | undefined;
  let limit: NodeJS.Timeout | undefined;
  let due = false;
  let done = false;
  function read() {
    due = true;
    if (pending || done) return;
    due = false;
    let left = PS_LIMIT_MS;
    try {
      // Not execFile's own `timeout` (FR-904): at that limit Node closes the output unread. A ps that had
      // finished while this thread was held then came back empty, or cut short, and without an error.
      const ps = pending = cp.execFile("/bin/ps", ["-A", "-o", "pid=,ppid=,rss="], {
        killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024, encoding: "utf8",
      }, (error, listing) => {
        clearInterval(limit);
        pending = undefined;
        if (done) return;
        try {
          if (error) throw error;
          if (treeBytes(pid, listing) > PAGE_MAX_RSS_BYTES) end("memory");
        } catch { end("crashed"); }
        // A second that fell due while ps ran was skipped, so ask now.
        if (due) read();
      });
      // One hold of this thread costs one step at most. So a ps that only waits for its output to be read keeps
      // the rest of its time, and killing one that has already finished loses nothing it wrote.
      limit = setInterval(() => {
        left -= PS_STEP_MS;
        try {
          if (left === 0) ps.kill("SIGKILL");
          // No answer two steps after that: ps cannot be stopped, or something else keeps its output open.
          if (left === -2 * PS_STEP_MS) end("crashed");
        } catch { end("crashed"); }
      }, PS_STEP_MS);
    } catch { end("crashed"); }
  }
  const timer = setInterval(read, PS_EVERY_MS);
  return () => {
    done = true;
    clearInterval(timer);
    clearInterval(limit);
    pending?.kill("SIGKILL");
  };
}

function address(input: string): URL {
  const url = URL.parse(input);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new PageFetchEnded("no-answer");
  }
  return url;
}

function withoutFragment(input: string): string {
  const url = address(input);
  url.hash = "";
  return url.href;
}

function refusal(proxy: FetchProxy, url: string): PageFetchEnded | undefined {
  const reason = proxy.isMainRefused(url);
  if (reason) return new PageFetchEnded(reason === "port" || reason === "private-address" ? reason : "no-answer");
}

async function capture(requestedUrl: string, browser: OwnedBrowser, proxy: FetchProxy,
  stop: AbortSignal, end: End, closeProxy: () => void, fixturePort?: number): Promise<FetchedPage> {
  const { page } = browser;
  const notes = new Set<PageNote>();
  let requests = 0;
  let request: Request | undefined;
  let response: Response | undefined;
  let failed: PageFetchEnded | undefined;
  let committed = false;
  let redirects = 0;

  // A CONNECT is one request to the proxy but may carry many HTTP requests.
  // Cut existing tunnels too, including those shared by frames and workers.
  page.context().on("request", candidate => {
    if (stop.aborted) return;
    if (++requests === PAGE_MAX_REQUESTS + 1) {
      notes.add("data-limit");
      closeProxy();
    }
    if (!candidate.isNavigationRequest()) return;
    try {
      if (candidate.frame() !== page.mainFrame()) return;
      address(candidate.url());
      if (request) {
        if (committed || candidate.redirectedFrom() !== request) return end("no-answer");
        redirects++;
      }
      request = candidate;
      response = undefined;
    } catch { end("no-answer"); }
  });
  // Chromium blocks some ports before the proxy sees the request. Use
  // the same port list only to classify failures the browser reports.
  function blockedPort(input: string): boolean {
    const url = URL.parse(input);
    if (!url?.port || !["http:", "https:"].includes(url.protocol)) return false;
    const port = Number(url.port);
    return port !== fixturePort && !PAGE_FETCH_PORTS.includes(port);
  }
  page.on("requestfailed", candidate => {
    if (candidate !== request && blockedPort(candidate.url())) notes.add("parts-refused");
  });
  page.on("response", candidate => {
    if (candidate.request() !== request) return;
    response = candidate;
    // R855: only query a failed navigation or the proxy's plain HTTP
    // status. Check now, before later requests can change the record.
    if (candidate.url().startsWith("http:")) {
      if (candidate.status() === 403) failed = refusal(proxy, candidate.url());
      if (candidate.status() === 502 && proxy.isBadGateway?.(candidate.url())) failed = new PageFetchEnded("no-answer");
    }
  });
  // Unlike Playwright's framenavigated, CDP reports in-document history
  // changes separately. A second document is never part of this capture,
  // even when it has the same URL or made no network request.
  const session = await page.context().newCDPSession(page);
  session.on("Page.frameNavigated", ({ frame }) => {
    if (frame.parentId) return;
    if (committed) return end("no-answer");
    committed = true;
  });
  await session.send("Page.enable");
  page.on("framenavigated", frame => {
    if (frame !== page.mainFrame() || !response) return;
    try {
      if (withoutFragment(frame.url()) !== withoutFragment(response.url())) end("no-answer");
    } catch { end("no-answer"); }
  });
  page.on("crash", () => end("crashed"));
  page.on("close", () => end("crashed"));
  // Downloads stay disabled. A child download after the main document
  // commits does not turn the requested address into a download.
  page.on("download", () => { if (!committed) end("download"); });
  void browser.exited.then(() => end("crashed"));

  try {
    await page.goto(requestedUrl, { waitUntil: "load", timeout: PAGE_NAV_TIMEOUT_MS });
  } catch (error) {
    // Chromium can reject goto before Playwright delivers its download event.
    if (error instanceof Error && /^(?:page\.goto: )?Download is starting\b/.test(error.message)) {
      throw new PageFetchEnded("download");
    }
    if (page.isClosed()) throw new PageFetchEnded("crashed");
    if (!committed || !(error instanceof Error && error.name === "TimeoutError")) {
      const target = request?.url() ?? requestedUrl;
      const refused = failed ?? refusal(proxy, target);
      if (refused) throw refused;
      throw new PageFetchEnded(blockedPort(target) ? "port" : "no-answer");
    }
    notes.add("still-loading");
  }
  if (failed) throw failed;
  if (!committed || !response) throw new PageFetchEnded("no-answer");
  const source = withoutFragment(response.url());
  if (withoutFragment(page.url()) !== source) throw new PageFetchEnded("no-answer");
  const status = response.status();
  if (status >= 400) notes.add("error-status");
  if ([401, 403, 407, 429, 451].includes(status)) notes.add("looks-blocked");
  try {
    await page.waitForLoadState("networkidle", { timeout: PAGE_SETTLE_MS });
  } catch (error) {
    if (!(error instanceof Error && error.name === "TimeoutError")) throw error;
  }
  stop.throwIfAborted();
  const rendered = await renderPage(page, stop);
  if (page.isClosed()) throw new PageFetchEnded("crashed");
  const finalUrl = page.url();
  if (withoutFragment(finalUrl) !== source) throw new PageFetchEnded("no-answer");
  for (const { reason } of proxy.stats().refused) {
    if (reason === "too-many-requests" || reason === "too-much-data") notes.add("data-limit");
    if (reason === "private-address" || reason === "port") notes.add("parts-refused");
  }
  for (const note of rendered.notes) notes.add(note);
  return { ...rendered, requestedUrl, finalUrl, redirects, status, browserVersion: browser.version, notes: [...notes] };
}

/** The caller verifies found immediately beforehand. Only the owned launcher
 * can enable the test sandbox exception, using its own environment checks. */
export async function fetchPage(url: string, { found, workRoot, allowLoopback, stop }: {
  found: BrowserFound; workRoot: string; allowLoopback: boolean; stop: AbortSignal; noSandbox?: boolean;
}): Promise<FetchedPage> {
  const controller = new AbortController();
  const signal = controller.signal;
  let browser: OwnedBrowser | undefined;
  let proxy: FetchProxy | undefined;
  let stopWatching: (() => void) | undefined;
  let finished = false;
  let clean = true;
  let interrupted!: (failure: PageFetchEnded) => void;
  const interruption = new Promise<PageFetchEnded>(resolve => { interrupted = resolve; });
  const deadline = performance.now() + PAGE_CAPTURE_BUDGET_MS;
  const timer = setTimeout(() => end("budget"), PAGE_CAPTURE_BUDGET_MS);
  const listener = addAbortListener(stop, cancel);
  function cancel() {
    end(stop.reason === "locked" || stop.reason === "closed" ? stop.reason : "stopped");
  }
  function closeProxy() {
    const active = proxy;
    proxy = undefined;
    try { active?.close(); } catch { clean = false; }
  }
  function finish() {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    listener[Symbol.dispose]();
    try { stopWatching?.(); } catch { clean = false; }
    controller.abort();
    try { if (browser && !browser.finish()) clean = false; } catch { clean = false; }
    closeProxy();
  }
  function end(why: FetchEnd) {
    if (finished) return;
    interrupted(new PageFetchEnded(why));
    finish();
  }
  async function run() {
    const target = address(url);
    const loopback = allowLoopback === true && process.env.NODE_ENV === "test" && process.env.AO_TEST_PAGE_LOOPBACK === "1";
    const fixture = loopback && ["127.0.0.1", "[::1]", "localhost"].includes(target.hostname);
    const fixturePort = fixture && target.port ? Number(target.port) : undefined;
    proxy = await startFetchProxy({
      allowLoopback: loopback, maxRequests: PAGE_MAX_REQUESTS, maxBytes: PAGE_MAX_BYTES,
      ...(fixturePort !== undefined ? { testOnlyExtraPorts: [fixturePort] } : {}),
    });
    if (finished) { closeProxy(); throw new PageFetchEnded("stopped"); }
    browser = await startOwnedBrowser({
      found, workRoot, proxy, stop: signal,
      onSpawn(pid) { if (!finished) stopWatching = watchMemory(pid, end); },
    });
    if (finished) { browser.finish(); throw new PageFetchEnded("stopped"); }
    return capture(url, browser, proxy, signal, end, closeProxy, fixturePort);
  }
  try {
    if (stop.aborted) cancel();
    const result = finished ? await interruption : await Promise.race([interruption, run()]);
    if (result instanceof PageFetchEnded) throw result;
    finish();
    if (!clean) throw new PageFetchEnded("crashed");
    if (performance.now() >= deadline) throw new PageFetchEnded("budget");
    return result;
  } catch (error) {
    if (error instanceof PageFetchEnded) throw error;
    if (error instanceof OwnedBrowserError) throw new PageFetchEnded("start-failed", error.code);
    throw new PageFetchEnded("crashed");
  } finally {
    finish();
  }
}
