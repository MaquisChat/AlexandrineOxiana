import cp from "node:child_process";
import { addAbortListener } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import type { Frame, Request, Response } from "playwright-core";
import { socialAddress } from "../page-parent.js";
import { PAGE_FETCH_PORTS } from "./address.js";
import type { BrowserStartFailure } from "./browser.js";
import type { BrowserFound } from "./locate.js";
import { OwnedBrowserError, startOwnedBrowser, type OwnedBrowser } from "./owned-browser.js";
import { startFetchProxy, type FetchProxy } from "./proxy.js";
import { renderPage, type RenderedPage, type RenderNote } from "./render.js";

const PAGE_NAV_TIMEOUT_MS = 30_000;
const PAGE_SETTLE_MS = 5_000;
const PAGE_FURTHER_DOCUMENTS = 5;
const PAGE_REFRESH_MAX_S = 10;
const PAGE_REFRESH_GRACE_MS = 1_000;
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
  "download" | "crashed" | "start-failed" | "stopped" | "locked" | "closed" | "platform";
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

function sameAddress(a: string, b: string): boolean {
  try { return withoutFragment(a) === withoutFragment(b); }
  catch { return false; }
}

/** The seconds and the target of a meta refresh or a Refresh header, as browsers read them. */
function readRefresh(value: string, base: string): { seconds: number; target: string } | undefined {
  const found = /^\s*(\d+)[\d.]*(?:\s*[;,\s]\s*(?:url\s*=\s*)?(?:"([^"]*)"?|'([^']*)'?|(.*)))?/is.exec(value);
  if (!found) return undefined;
  const target = URL.parse((found[2] ?? found[3] ?? found[4] ?? "").trim(), base);
  return { seconds: Number(found[1]), target: target?.href ?? base };
}

/** One document of the main frame, from the request that asks for it (its redirects included). */
interface PageDocument {
  request: Request;
  redirects: number;
  response?: Response;
  /** The answered address, with the page's present fragment. */
  address: string;
  failed?: PageFetchEnded;
  /** How many requests the proxy had refused when this document was answered: those of the pages before it. */
  refusedBefore?: number;
  /** It opened a mail address, a file or the like, and stayed. */
  stayed?: boolean;
}

async function capture(requestedUrl: string, browser: OwnedBrowser, proxy: FetchProxy,
  stop: AbortSignal, end: End, closeProxy: () => void, fixturePort?: number): Promise<FetchedPage> {
  const { page } = browser;
  const notes = new Set<PageNote>();
  let requests = 0;
  // R1170: a page may rewrite its own address, and up to five further documents are followed until the picture
  // begins. The last one is saved. `started` is every document asked for, the newest first, `pending` the one not yet shown.
  const started: PageDocument[] = [];
  let pending: PageDocument | undefined;
  let shown: PageDocument | undefined;
  const answered: string[] = [];
  let committed = 0;
  let redirects = 0;
  let picture = false;
  let wake = () => {};
  const change = (ms: number) => Promise.race([
    new Promise<void>(resolve => { wake = resolve; }), delay(Math.max(1, ms), undefined, { signal: stop }),
  ]);

  // A CONNECT is one request to the proxy but may carry many HTTP requests.
  // Cut existing tunnels too, including those shared by frames and workers.
  page.context().on("request", candidate => {
    if (stop.aborted) return;
    if (++requests === PAGE_MAX_REQUESTS + 1) {
      notes.add("data-limit");
      closeProxy();
    }
    if (picture || !candidate.isNavigationRequest()) return;
    // FR-1182: a second window asks for its address before it has a page. That is no business of the page's own.
    let frame: Frame | undefined;
    try { frame = candidate.frame(); } catch { return; }
    try {
      if (frame !== page.mainFrame()) return;
      const before = candidate.redirectedFrom();
      // A mail address or another program's scheme leaves the page as it is, also when a further document leads there.
      if (started.length && !/^https?:/i.test(candidate.url())) {
        if (!before) return stays();
        const same = started.find(item => item.request === before);
        if (same) same.request = candidate;
        return;
      }
      address(candidate.url());
      if (before) {
        const same = started.find(item => item.request === before);
        if (!same) return;
        same.redirects++;
        same.request = candidate;
        delete same.response;
        delete same.failed;
        return;
      }
      // The pasted address was checked before this run; a further one is checked before it is opened.
      if (started.length && socialAddress(candidate.url())) return end("platform");
      pending = { request: candidate, redirects: 0, address: candidate.url() };
      started.unshift(pending);
      wake();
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
    const main = started.some(item => item.request === candidate);
    if (!main && blockedPort(candidate.url())) notes.add("parts-refused");
    // A download or an answer without a page leaves the shown document in place. Any other failure
    // shows the browser's own error page, which arrives below.
    if (pending?.request === candidate && candidate.failure()?.errorText === "net::ERR_ABORTED") dropPending();
  });
  function dropPending() {
    pending = undefined;
    stays();
  }
  function stays() {
    // The page's own news can come before that of its arrival.
    for (const item of [shown, pending]) if (item) item.stayed = true;
    wake();
  }
  page.on("response", candidate => {
    const item = started.find(one => one.request === candidate.request());
    if (!item) return;
    item.response = candidate;
    item.refusedBefore = proxy.stats().refused.length;
    // R855: only query a failed navigation or the proxy's plain HTTP
    // status. Check now, before later requests can change the record.
    if (candidate.url().startsWith("http:")) {
      if (candidate.status() === 403) item.failed = refusal(proxy, candidate.url());
      if (candidate.status() === 502 && proxy.isBadGateway?.(candidate.url())) item.failed = new PageFetchEnded("no-answer");
    }
  });
  function refused(item: PageDocument | undefined): PageFetchEnded {
    const target = item?.request.url() ?? requestedUrl;
    return item?.failed ?? refusal(proxy, target) ?? new PageFetchEnded(blockedPort(target) ? "port" : "no-answer");
  }
  // Unlike Playwright's framenavigated, CDP reports in-document history
  // changes separately.
  const session = await page.context().newCDPSession(page);
  const { frameTree: { frame: { id: mainFrame } } } = await session.send("Page.getFrameTree");
  session.on("Page.frameNavigated", ({ frame }) => {
    if (frame.parentId) return;
    // What was held back below never gets here. An empty document needs no request, so nothing can hold it.
    if (picture) return end("no-answer");
    const url = frame.unreachableUrl ?? frame.url;
    const item = started.find(one => frame.unreachableUrl
      ? sameAddress(one.request.url(), url) : one.response && sameAddress(one.response.url(), url));
    if (committed && frame.unreachableUrl) return end(refused(item ?? pending).end);
    if (shown) answered.push(shown.address);
    shown = item;
    if (!item || item === pending) pending = undefined;
    if (committed++ > PAGE_FURTHER_DOCUMENTS) return end("no-answer");
    if (committed > 1) {
      redirects++;
      // It spoke of the parts of the page before.
      notes.delete("parts-refused");
    }
    if (item) {
      redirects += item.redirects;
      item.address = url + (frame.urlFragment ?? "");
      if (socialAddress(url)) return end("platform");
      // The browser shows a picture, a film or a sound in a page of its own making. It is a file all the same.
      if (/^(?:image|video|audio)\//i.test(item.response?.headers()["content-type"] ?? "")) return end("download");
    }
    wake();
  });
  // The page's own script may write any address of its site. Only the answered one is kept.
  session.on("Page.navigatedWithinDocument", ({ frameId, url }) => {
    if (frameId !== mainFrame) return;
    if (socialAddress(url)) return end("platform");
    if (shown?.response && sameAddress(url, shown.response.url())) shown.address = url;
  });
  session.on("Fetch.requestPaused", ({ requestId, frameId }) => {
    void (picture && frameId === mainFrame
      ? session.send("Fetch.failRequest", { requestId, errorReason: "Aborted" })
      : session.send("Fetch.continueRequest", { requestId })).catch(() => {});
  });
  await session.send("Page.enable");
  page.on("crash", () => end("crashed"));
  page.on("close", () => end("crashed"));
  // Downloads stay disabled. A download after the main document
  // commits does not turn the requested address into a download.
  page.on("download", () => { if (!committed) end("download"); });
  void browser.exited.then(() => end("crashed"));

  /** The document on the screen, or the end for one that is no page. */
  function current(): PageDocument & { response: Response } {
    if (shown?.failed) throw shown.failed;
    if (!shown?.response) throw new PageFetchEnded("no-answer");
    return shown as PageDocument & { response: Response };
  }
  /** How long to wait for a refresh that the document itself announces, in milliseconds; 0 for none. */
  async function announced(item: PageDocument & { response: Response }): Promise<number> {
    const { executionContextId: contextId } = await session.send("Page.createIsolatedWorld", { frameId: mainFrame });
    const { result } = await session.send("Runtime.evaluate", {
      expression: `[...document.querySelectorAll('meta[http-equiv="refresh" i][content]')].map(meta => meta.getAttribute("content").slice(0, 9999))`,
      contextId, returnByValue: true,
    });
    if (committed > PAGE_FURTHER_DOCUMENTS) return 0;
    const header = item.response.headers().refresh;
    const written: unknown[] = Array.isArray(result.value) ? result.value : [];
    const waits = [...(header ? [header] : []), ...written].flatMap(value => {
      const refresh = readRefresh(String(value), item.response.url());
      // Pages that lead back to each other, or a page to itself, are not waited for again and again.
      return refresh && refresh.seconds <= PAGE_REFRESH_MAX_S &&
        [...answered, item.address].filter(url => sameAddress(url, refresh.target)).length < 2
        ? [refresh.seconds * 1000 + PAGE_REFRESH_GRACE_MS] : [];
    });
    return waits.length ? Math.min(...waits) : 0;
  }

  const loadUntil = performance.now() + PAGE_NAV_TIMEOUT_MS;
  /** Waits for the load event. A page that opened a mail address, a file or the like before it had loaded never gets
   * one from this browser. If its text was all there, it has loaded when nothing of it is on its way any more. If
   * not, the browser has stopped reading it, perhaps in the middle: it waits out the time and is told as unfinished. */
  async function loaded(event: Promise<unknown>) {
    const end = event.then(() => true);
    end.catch(() => {});
    while (!shown?.stayed || pending) {
      if (await Promise.race([end, change(loadUntil - performance.now()).then(() => false)])) return;
    }
    const left = () => ({ timeout: Math.max(1, loadUntil - performance.now()) });
    await Promise.race([end, page.waitForLoadState("domcontentloaded", left()).then(() => page.waitForLoadState("networkidle", left()))]);
  }
  try {
    await loaded(page.goto(requestedUrl, { waitUntil: "load", timeout: PAGE_NAV_TIMEOUT_MS }));
  } catch (error) {
    // Chromium can reject goto before Playwright delivers its download event.
    if (error instanceof Error && /^(?:page\.goto: )?Download is starting\b/.test(error.message)) {
      throw new PageFetchEnded("download");
    }
    if (page.isClosed()) throw new PageFetchEnded("crashed");
    if (!committed || !(error instanceof Error && error.name === "TimeoutError")) {
      throw refused(pending ?? shown ?? started[0]);
    }
    notes.add("still-loading");
  }
  let final = current();
  for (;;) {
    while (pending && performance.now() < loadUntil) await change(loadUntil - performance.now());
    if (pending) throw refused(pending);
    const item = final = current();
    const moved = () => !!pending || shown !== item;
    if (committed > 1) {
      // Playwright hears of a new document through a session of its own. This answer comes after both have.
      await session.send("Page.getFrameTree");
      try {
        await loaded(page.waitForLoadState("load", { timeout: Math.max(1, loadUntil - performance.now()) }));
      } catch (error) {
        if (!(error instanceof Error && error.name === "TimeoutError")) throw error;
        notes.add("still-loading");
      }
    }
    try {
      await page.waitForLoadState("networkidle", { timeout: PAGE_SETTLE_MS });
    } catch (error) {
      if (!(error instanceof Error && error.name === "TimeoutError")) throw error;
    }
    stop.throwIfAborted();
    if (moved()) continue;
    let wait: number;
    try { wait = await announced(item); }
    catch (error) {
      // The document can leave while it is asked.
      stop.throwIfAborted();
      await change(PAGE_REFRESH_GRACE_MS);
      if (moved()) continue;
      throw error;
    }
    if (wait) {
      const until = Math.min(performance.now() + wait, loadUntil);
      while (!moved() && performance.now() < until) await change(until - performance.now());
      if (moved()) continue;
      if (until === loadUntil) notes.add("still-loading");
    }
    // From here on a further document is held back: its request fails, and the page stays.
    await session.send("Fetch.enable", { patterns: [{ resourceType: "Document" }] });
    if (!moved()) break;
    await session.send("Fetch.disable");
  }
  picture = true;
  const status = final.response.status();
  if (status >= 400) notes.add("error-status");
  if ([401, 403, 407, 429, 451].includes(status)) notes.add("looks-blocked");
  stop.throwIfAborted();
  const rendered = await renderPage(page, stop);
  if (page.isClosed()) throw new PageFetchEnded("crashed");
  const finalUrl = final.address;
  for (const [i, { reason }] of proxy.stats().refused.entries()) {
    if (reason === "too-many-requests" || reason === "too-much-data") notes.add("data-limit");
    if (i >= (final.refusedBefore ?? 0) && (reason === "private-address" || reason === "port")) notes.add("parts-refused");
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
