/**
 * The background (service worker in Chrome/Edge, event page in Firefox). It does the work a capture
 * needs after the user clicked a button in the popup, so closing the popup does not stop it:
 *  - injects the content script into that tab (activeTab; never on its own),
 *  - collects the page's fields and HTML, takes the stitched screenshot, and posts them to
 *    POST /capture/browser with the paired token;
 *  - runs "profile as I scroll" (start / status / finish / cancel) and sends the noted links;
 *  - sends the active tab's PDF for a work waiting in this browser (Find and acquire, R348 i; find.ts).
 * It listens only to the extension's own popup, to its own content script, and to the port of its own tab script.
 */
import browser, { type Runtime } from "webextension-polyfill";
import { ApiError, captureMessage, createApi } from "./api.js";
import { fitCaptureBody } from "./body-size.js";
import type { ContentApi } from "./content/index.js";
import { bytesToBase64, captureFullPage, createCaptureLimiter } from "./content/screenshot.js";
import { validateSelectors, type SelectorsConfig } from "./content/selectors-schema.js";
import { FIND_WAITS, createFinder, createResultStore, parseFindSend, parseResultForget, readWaitingWith, type WaitingRead } from "./find.js";
import type { PortLike } from "./find-protocol.js";
import { withKeepAlive } from "./keep-alive.js";
import { afterSend, parsePending, removePending, sendInChunks } from "./pending.js";
import type { BackgroundRequest, BrowserCaptureBody, CaptureReply, ProfileStatus } from "./types.js";

const api = createApi({ fetch: (input, init) => fetch(input, init), storage: browser.storage.local });

/**
 * A cheap call to the browser, for a worker that waits: it starts afresh the 30 seconds after which the browser stops
 * an idle worker. A request that waits for its answer does not, and a timer alone does not either (FR-986). Find's
 * sending and a capture's POST both make it.
 */
const keepAlive = (): void => void browser.runtime.getPlatformInfo().catch(() => undefined);

/**
 * The pairing and its token lie in storage.local. By default the browser lets the extension's scripts inside web pages read
 * that store too; only this background and the popup need it. So at every start the browser is asked to keep it to the
 * extension's own pages (FR-655). Nothing waits for the answer, and where the browser does not offer this (Firefox) or
 * refuses it, everything goes on as before.
 */
async function keepStoreToOwnPages(): Promise<void> {
  // The polyfill's types do not know the function; it passes it through where the browser has it.
  const store: typeof browser.storage.local & { setAccessLevel?(o: { accessLevel: "TRUSTED_CONTEXTS" }): Promise<void> } = browser.storage.local;
  try {
    if (typeof store.setAccessLevel === "function") await store.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  } catch {
    /* refused: as before */
  }
}
void keepStoreToOwnPages();

// ---- Find and acquire: a tab's PDF for the work waiting in this browser (R348 i; find.ts) ----

/**
 * The list of works waiting for a PDF from this browser; a failure — or an answer not understood — is said only as what
 * it was, never as an empty list (R357 c; never shown at the opening).
 */
const readWaiting = (): Promise<WaitingRead> => readWaitingWith(() => api.findWaiting({ signal: AbortSignal.timeout(FIND_WAITS.list) }));

/** The last sending's result for the popup's next opening: its sentence, its time and its ticket's hash (R357 a, b). */
const results = createResultStore(browser.storage.session);

const finder = createFinder({
  extensionId: browser.runtime.id,
  // Under activeTab (the researcher's click on the toolbar button) the browser gives this tab's address.
  tabUrl: async (tabId) => (await browser.tabs.get(tabId)).url,
  // The top frame only, the default isolated world.
  inject: async (tabId) => void (await browser.scripting.executeScript({ target: { tabId }, files: ["find-tab.js"] })),
  post: (ticket, page, body, signal) => api.sendFindPdf(ticket, page, body, { signal }),
  waiting: readWaiting,
  // For the popup's next opening, if it was closed meanwhile: the sentence, its time and its ticket's hash, nothing else.
  saveResult: (result) => results.save(result),
  // A call to the browser resets the idle worker's timer while a sending runs.
  keepAlive,
});

/** captureVisibleTab allows two calls a second for the whole extension: one limiter for all captures. */
const captureSlot = createCaptureLimiter();
/** The service takes at most 500 links per request. */
const MAX_LINKS = 500;

// ---- selectors.json: loaded from the package and checked against its schema ----
let selectors: Promise<SelectorsConfig> | undefined;
function loadSelectors(): Promise<SelectorsConfig> {
  selectors ??= fetch(browser.runtime.getURL("selectors.json"))
    .then((r) => r.json())
    .then(validateSelectors)
    .catch((e: unknown) => {
      selectors = undefined;
      throw new Error(`The extension's selectors.json could not be used (${e instanceof Error ? e.message : String(e)}).`);
    });
  return selectors;
}

// ---- running steps in the tab ----
type Step = { ok: true; value: unknown } | { ok: false; error: string };
type StepName = keyof ContentApi;

/** Calls one step of the content script (globalThis.__aoCapture) in the tab and returns its result. */
async function inTab<K extends StepName>(tabId: number, step: K, ...args: Parameters<ContentApi[K]>): Promise<Awaited<ReturnType<ContentApi[K]>>> {
  const results = await browser.scripting.executeScript({
    target: { tabId },
    // Serialised into the page's isolated world: everything it needs is passed in as arguments.
    func: async (name: string, stepArgs: unknown[]): Promise<Step> => {
      try {
        const capture = globalThis.__aoCapture as unknown as Record<string, (...a: unknown[]) => unknown> | undefined;
        if (!capture) return { ok: false, error: "The capture script is not loaded in this page." };
        const fn = capture[name];
        if (typeof fn !== "function") return { ok: false, error: `Unknown step ${name}.` };
        return { ok: true, value: await fn(...stepArgs) };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    },
    args: [step, args],
  });
  const r = results[0]?.result as Step | undefined;
  if (!r) throw new Error("The page did not answer (it may have been closed or reloaded).");
  if (!r.ok) throw new Error(r.error);
  return r.value as Awaited<ReturnType<ContentApi[K]>>;
}

async function injectContent(tabId: number): Promise<void> {
  await browser.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
}

export function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 401) return "The desktop app no longer knows this extension. Pair it again.";
    // FR-847: a refused capture also says what is missing; only POLICY_DENIED's reason is written for people (the others are code words).
    if (e.code === "POLICY_DENIED" && e.reason?.trim()) return `${e.message} (${e.reason})`;
    return e.message;
  }
  const m = e instanceof Error ? e.message : String(e);
  if (/activeTab|all_urls|Cannot access|cannot be scripted|Missing host permission/i.test(m)) return "This page cannot be captured from here. Open the extension on the page itself and try again.";
  return m;
}

// ---- capture this page ----
/**
 * A capture under way. From the press until its page has been read in the tab it holds the whole tab (`awaits` not set):
 * nothing else may read or scroll that tab. Once only the app's answer is awaited it holds its own page alone, which is
 * this tab under the address `awaits` (see pageAddress): another page in the same tab can be captured. In the worker's
 * memory only.
 */
interface UnderWay {
  tabId: number;
  /** The address of the page that was sent. Set at the moment the POST begins. */
  awaits?: string;
}
const underWay = new Set<UnderWay>();
const ALREADY_CAPTURED = "This tab is already being captured.";
/**
 * How long at most the worker keeps itself awake for the app's answer to one capture: ten minutes (FR-986; the owner's
 * answer of 25 December 2026, R1170). The app may answer late — after a download, for one — and the popup is usually
 * closed by then. When this time is over the calls end, the request is left alone, and the browser does what it did
 * before: it stops the worker once it has been idle for 30 seconds, and an answer that comes after that is lost.
 */
const CAPTURE_ANSWER_LONGEST = 10 * 60_000;

/**
 * The address a page is known by while its answer is awaited: without what follows "#", which is a place in the page (an
 * entry of its table of contents, a footnote), and which a page may write into its address itself while it is scrolled
 * for the screenshots. "#/" and "#!" are kept: there the site holds its pages behind the "#".
 */
function pageAddress(address: string): string {
  const at = address.indexOf("#");
  return at < 0 || /^#[/!]/.test(address.slice(at)) ? address : address.slice(0, at);
}

/** A page as it was read in its tab: what goes to the app, and what is said beside the result. */
interface PageRead {
  body: BrowserCaptureBody;
  /** The tab's own address, which is not always the one that is sent (sentAddress). */
  address: string;
  notes: string[];
}

/** The service takes a page's address up to this length. */
const MAX_ADDRESS = 2048;

/**
 * The address the app gets: the tab's own. Where that is longer than the app accepts, as library searches, sign-in links
 * and shared maps have it, the page's canonical address goes instead if it is short enough (FR-1087). The extractors
 * give a canonical address of the page's own site only.
 */
function sentAddress(url: string, canonical: string): string {
  return url.length > MAX_ADDRESS && canonical.length <= MAX_ADDRESS ? canonical : url;
}

/**
 * Reads the page in the tab: its fields and HTML and the stitched screenshot, fitted to the service's limit. A function
 * of its own, so that what it used, the screenshot's bytes above all, is let go when it returns, before the wait for the
 * app's answer begins. Only the body that is sent stays.
 */
async function readPage(tabId: number, projectId: string, alsoDownload: boolean): Promise<PageRead> {
  const sel = await loadSelectors();
  await injectContent(tabId);
  const collected = await inTab(tabId, "collect", sel);
  const tab = await browser.tabs.get(tabId);
  const shot = await captureFullPage({
    page: {
      metrics: () => inTab(tabId, "screenshotStart"),
      scrollTo: (y) => inTab(tabId, "screenshotScroll", y),
      hideFixed: () => inTab(tabId, "screenshotHideFixed"),
      restore: () => inTab(tabId, "screenshotRestore").catch(() => {}),
    },
    captureVisible: async () => {
      const now = await browser.tabs.get(tabId);
      if (!now.active || now.windowId !== tab.windowId) throw new Error("The capture stopped because another tab was brought to the front. Try again and stay on the page until it finishes.");
      return browser.tabs.captureVisibleTab(tab.windowId, { format: "png" });
    },
    slot: captureSlot,
    deviceMemoryGb: (navigator as Navigator & { deviceMemory?: number }).deviceMemory,
  });
  const notes: string[] = [];
  if (collected.htmlNote) notes.push(collected.htmlNote);
  // Within the service's 32 MB, in bytes: HTML, then media links are dropped, else refused here.
  const fitted = fitCaptureBody({
    projectId,
    url: sentAddress(collected.url, collected.extracted.canonicalUrl),
    extracted: collected.extracted,
    screenshotPng: bytesToBase64(shot.png),
    ...(collected.html ? { html: collected.html } : {}),
    ...(collected.movedInside ? { movedInside: true as const } : {}),
    alsoDownload,
  });
  notes.push(...fitted.notes);
  if (shot.truncated) notes.push("The page is very long: the screenshot stops after 30,000 pixels.");
  else if (shot.scaled) notes.push("The screenshot was made smaller to fit in memory.");
  return { body: fitted.body, address: collected.url, notes };
}

async function capturePage(tabId: number, projectId: string, alsoDownload: boolean): Promise<CaptureReply> {
  const held = (which: (c: UnderWay) => boolean): boolean => [...underWay].some((c) => c.tabId === tabId && which(c));
  // While a page of this tab is being read, the tab is held, whatever it shows now.
  if (held((c) => c.awaits === undefined)) return { ok: false, message: ALREADY_CAPTURED };
  const mine: UnderWay = { tabId };
  underWay.add(mine);
  try {
    // The page the tab shows now, asked of the browser before anything is done in the tab: is its answer still awaited?
    // An address that is not given, or a lookup that fails, is no address: the capture goes on and ends as it always did.
    const shown = await browser.tabs.get(tabId).then((t) => t.url, () => undefined);
    if (shown && held((c) => c.awaits === pageAddress(shown))) return { ok: false, message: ALREADY_CAPTURED };
    await browser.action.setBadgeText({ tabId, text: "…" }).catch(() => {});
    const page = await readPage(tabId, projectId, alsoDownload);
    // Asked once more, now of the page that was read: the tab may have moved to an awaited page since the press, or the
    // browser gave no address then, or another than the page's own. Nothing is sent; the capture that waits stays.
    if (held((c) => c.awaits === pageAddress(page.address))) return { ok: false, message: ALREADY_CAPTURED };
    // From here on only the answer is awaited: the tab is free for another page. Held is the page that is sent, whatever
    // the tab has moved on to since it was read.
    mine.awaits = pageAddress(page.address);
    // Kept awake for the answer, the popup open or not (keep-alive.ts): the calls are under way before the POST is sent.
    const r = await withKeepAlive(() => api.captureBrowser(page.body), keepAlive, { every: FIND_WAITS.keepAlive, longest: CAPTURE_ANSWER_LONGEST });
    return { ok: true, sourceId: r.sourceId, message: captureMessage(r, page.notes) };
  } catch (e) {
    return { ok: false, message: errorText(e) };
  } finally {
    underWay.delete(mine);
    // The tab's mark goes with the last capture of the tab: another page's may still be read or awaited.
    if (!held(() => true)) await browser.action.setBadgeText({ tabId, text: "" }).catch(() => {});
  }
}

// ---- profile as I scroll ----
const profileKey = (tabId: number) => `profile:${tabId}`;
const PENDING = "pendingLinks";

async function profileRecord(tabId: number): Promise<{ projectId: string } | undefined> {
  const v = (await browser.storage.session.get(profileKey(tabId)))[profileKey(tabId)] as { projectId?: unknown } | undefined;
  return typeof v?.projectId === "string" ? { projectId: v.projectId } : undefined;
}

function cleanLinks(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out = new Set<string>();
  for (const u of v) {
    if (out.size >= MAX_LINKS) break;
    if (typeof u !== "string" || u.length > 2048) continue;
    try {
      const p = new URL(u);
      if (p.protocol === "https:" || p.protocol === "http:") out.add(p.href);
    } catch {
      /* not a link */
    }
  }
  return [...out];
}

// Links not sent, per project, in storage.session; every change goes through one queue so two
// finishing runs cannot overwrite each other's lists.
let pendingQueue: Promise<unknown> = Promise.resolve();
function updatePending(change: (p: ReturnType<typeof parsePending>) => ReturnType<typeof parsePending>): Promise<void> {
  const run = pendingQueue.then(async () => {
    const next = change(parsePending((await browser.storage.session.get(PENDING))[PENDING]));
    if (Object.keys(next).length) await browser.storage.session.set({ [PENDING]: next });
    else await browser.storage.session.remove(PENDING);
  });
  pendingQueue = run.catch(() => {});
  return run;
}

/** Why the service did not take a list, in words for the user (R112: by error code). */
function refusalReason(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "FORBIDDEN") return "the desktop app needs updating (this version does not take link lists from the extension)";
    if (e.code === "RATE_LIMITED") return "the desktop app is still capturing the links sent before; try again when it has finished";
    if (e.code === "POLICY_DENIED") return `the project's rules do not allow it: ${e.reason ?? e.message}`;
  }
  return errorText(e);
}

const links = (n: number) => `${n} link${n === 1 ? "" : "s"}`;

/** Sends `urls` (in pieces of 500) to POST /capture/browser/links; what is not taken is kept for the project. */
async function sendLinks(projectId: string, urls: string[]): Promise<CaptureReply> {
  if (!urls.length) return { ok: false, message: "No post links were noted. Scroll the profile, then press Finish." };
  const r = await sendInChunks(urls, MAX_LINKS, async (part) => {
    await api.queueLinks(projectId, part);
  });
  const sent = r.sent.length;
  // What was taken leaves the pending list even when a later piece failed, so a retry does not send it again (R116).
  const reason = r.error === undefined ? "" : refusalReason(r.error);
  await updatePending((p) => afterSend(p, projectId, r.sent, r.rest, reason));
  if (r.error !== undefined) {
    return { ok: false, message: `${sent ? `Sent ${links(sent)}; ` : ""}${links(r.rest.length)} not sent: ${reason}. They are kept until the browser closes; open the extension to try again or copy them.` };
  }
  return { ok: true, message: `Sent ${links(sent)} to the desktop app's capture queue.` };
}

async function profileStart(tabId: number, projectId: string): Promise<ProfileStatus> {
  // Profile capture queues the links for the downloader: the project must allow both (R112).
  const project = (await api.listProjects()).find((p) => p.id === projectId);
  if (!project?.captureMethods.includes("browser_capture") || !project.captureMethods.includes("downloader")) {
    throw new Error("Profile capture needs a project whose rules allow both browser capture and the downloader.");
  }
  const sel = await loadSelectors();
  await injectContent(tabId);
  const s = await inTab(tabId, "profileStart", sel);
  await browser.storage.session.set({ [profileKey(tabId)]: { projectId } });
  return { ...s, projectId };
}

async function profileStatus(tabId: number): Promise<ProfileStatus> {
  const rec = await profileRecord(tabId);
  if (!rec) return { active: false, count: 0 };
  try {
    const s = await inTab(tabId, "profileStatus");
    if (!s.active) await browser.storage.session.remove(profileKey(tabId));
    return { ...s, projectId: rec.projectId };
  } catch {
    // The page was left or reloaded: nothing is listening any more.
    await browser.storage.session.remove(profileKey(tabId));
    return { active: false, count: 0 };
  }
}

async function profileFinish(tabId: number, fromPage?: unknown): Promise<CaptureReply> {
  const rec = await profileRecord(tabId);
  if (!rec) return { ok: false, message: "Profile capture is not running on this tab." };
  await browser.storage.session.remove(profileKey(tabId));
  const urls = cleanLinks(fromPage !== undefined ? fromPage : await inTab(tabId, "profileStop").catch(() => []));
  return sendLinks(rec.projectId, urls);
}

async function profileCancel(tabId: number, inPage: boolean): Promise<ProfileStatus> {
  await browser.storage.session.remove(profileKey(tabId));
  if (inPage) await inTab(tabId, "profileStop").catch(() => []);
  return { active: false, count: 0 };
}

// ---- messages ----
// The popup (also when opened as a tab); a content script's sender.url is the web page, never this.
const isPopup = (sender: Runtime.MessageSender) => sender.id === browser.runtime.id && typeof sender.url === "string" && sender.url.startsWith(browser.runtime.getURL("popup.html"));
const isOwnContentScript = (sender: Runtime.MessageSender) => sender.id === browser.runtime.id && typeof sender.tab?.id === "number" && sender.frameId === 0;
const validTab = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
const validId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 64;

async function handle(msg: BackgroundRequest, sender: Runtime.MessageSender): Promise<unknown> {
  if (typeof msg !== "object" || msg === null) return undefined;
  if (msg.type === "overlay-finish" || msg.type === "overlay-cancel") {
    if (!isOwnContentScript(sender)) return undefined;
    const tabId = sender.tab!.id!;
    return msg.type === "overlay-finish" ? profileFinish(tabId, msg.urls) : profileCancel(tabId, false);
  }
  if (!isPopup(sender)) return undefined;
  switch (msg.type) {
    case "capture-page":
      if (!validTab(msg.tabId) || !validId(msg.projectId)) return undefined;
      return capturePage(msg.tabId, msg.projectId, msg.alsoDownload === true);
    case "profile-start":
      if (!validTab(msg.tabId) || !validId(msg.projectId)) return undefined;
      return profileStart(msg.tabId, msg.projectId).catch((e: unknown) => ({ active: false, count: 0, error: errorText(e) }));
    case "profile-status":
      return validTab(msg.tabId) ? profileStatus(msg.tabId) : undefined;
    case "profile-finish":
      return validTab(msg.tabId) ? profileFinish(msg.tabId) : undefined;
    case "profile-cancel":
      return validTab(msg.tabId) ? profileCancel(msg.tabId, true) : undefined;
    case "pending-retry": {
      if (!validId(msg.projectId)) return undefined;
      const entry = parsePending((await browser.storage.session.get(PENDING))[PENDING])[msg.projectId];
      return entry ? sendLinks(msg.projectId, entry.urls) : { ok: false, message: "Nothing is waiting to be sent." };
    }
    case "pending-discard":
      if (!validId(msg.projectId)) return undefined;
      await updatePending((p) => removePending(p, msg.projectId));
      return { ok: true, message: "Discarded." };
    case "find-waiting":
      return readWaiting();
    case "find-status":
      return { sending: finder.sending() ?? null };
    case "find-result":
      // Looked at, not taken: the popup removes it when it shows it or drops it (find-result-forget).
      return (await results.peek()) ?? null;
    case "find-result-forget": {
      const r = parseResultForget(msg);
      return r ? results.forget(r) : undefined;
    }
    case "find-send": {
      const r = parseFindSend(msg);
      return r ? finder.send(r.tabId, r.ticket) : undefined;
    }
    default:
      return undefined;
  }
}

browser.runtime.onMessage.addListener((msg: unknown, sender: Runtime.MessageSender) => handle(msg as BackgroundRequest, sender));

// The tab script's port: find.ts accepts it only for the sending under way, from this extension, the injected tab's
// top frame, once; any other is disconnected unread.
browser.runtime.onConnect.addListener((port: Runtime.Port) => finder.connect(port as unknown as PortLike));

browser.tabs.onRemoved.addListener((tabId: number) => {
  void browser.storage.session.remove(profileKey(tabId));
});
