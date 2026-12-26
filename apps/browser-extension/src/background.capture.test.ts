// @vitest-environment node
/**
 * FR-986 (the owner's answer A2 of 25 December 2026): the extension goes on listening for the app's answer to a capture
 * when its little window is closed — for ten minutes at most, and with no new word.
 *
 * The browser stops an extension's worker after 30 seconds without activity, and a request that waits for its answer is
 * no activity. So while a capture's POST waits, the worker calls the browser every 20 seconds (runtime.getPlatformInfo,
 * the call Find's sending makes), and no longer once the answer has come or ten minutes are over. A second press on that
 * page meanwhile reads "This tab is already being captured.", as it always did; another page of the same tab can be
 * captured as soon as the first has been read (FR-1104).
 *
 * Asked here of the worker's own code (background.ts) through the popup's message. The browser is a stand-in that has
 * exactly what a capture uses, the screenshot's drawing is replaced (there is no canvas here), and the app's answer is
 * the test's to give. Time is the test's own (fake timers), so the 20 seconds and the ten minutes are the real numbers.
 *
 * The last two cases ask the same call of Find's sending ("Send this tab's PDF"): the worker gives a sending and a
 * capture one function for it, and Find's own tests (find.test.ts) put a stand-in in its place.
 *
 * What no test of this kind can show is that the browser honours the call. That was seen in the browser itself (FR-986's
 * experiment: with the call the worker lived and the answer arrived; with a timer alone it was stopped), and the
 * end-to-end harness cannot see it either way (DevTools attached to a worker keeps it alive).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { unreachable } from "./api.js";
import rawSelectors from "./content/selectors.json";
import { FIND_TEXT } from "./find.js";
import type { BackgroundRequest } from "./types.js";

const h = vi.hoisted(() => {
  const EXT_ID = "abcdefghijklmnopabcdefghijklmnop";
  const PORT = 48123;
  /** A synthetic page. */
  const PAGE = "https://fieldnotes.example/post/1";
  /** The page's HTML as the content script gives it: the text itself, or a note in its place. */
  const HTML: { html?: string; htmlNote?: string } = { html: "<!DOCTYPE html><html><body><p>A synthetic page.</p></body></html>" };
  /** The stitched screenshot: four made-up bytes stand for the PNG. */
  const SHOT = { png: new Uint8Array([1, 2, 3, 4]), width: 1, height: 1, truncated: false, scaled: false };
  const answersPlatformInfo = (): Promise<unknown> => Promise.resolve({ os: "linux", arch: "x86-64" });
  const state = {
    /** The worker's listener for messages (runtime.onMessage). */
    onMessage: undefined as ((msg: unknown, sender: unknown) => unknown) | undefined,
    /** How often runtime.getPlatformInfo was called: the keep-alive. */
    keepAlives: 0,
    /** What that call answers. */
    platformInfo: answersPlatformInfo,
    /** Every setBadgeText, in order. */
    badges: [] as Array<{ tabId: number; text: string }>,
    /** The timers running in the worker at the moment the page was read in the tab. */
    timersWhenPageRead: undefined as number | undefined,
    /** Set: the browser refuses every script in the tab with this message (a page that cannot be scripted). */
    refusesScripts: undefined as string | undefined,
    /** Set: the tab takes Find's script only after so many milliseconds (a slow tab). */
    findScriptAfter: undefined as number | undefined,
    /** The address a tab shows where it is not PAGE. */
    shows: new Map<number, string>(),
    /** The canonical address a tab's page names, where it is not the tab's own. */
    canonical: new Map<number, string>(),
    /** Set: the browser answers a tab without its address. */
    withholdsAddress: false,
    /** Set: the browser refuses to say anything of a tab, with this message. */
    lookupFails: undefined as string | undefined,
    /** Every script run in a tab, in order: "7:content.js", "7:collect". */
    scripts: [] as string[],
    /** Set: the reading of a page waits for this before it answers. */
    readGate: undefined as Promise<void> | undefined,
    /** Called just before the page is read in the tab. */
    whenRead: undefined as ((tabId: number) => void) | undefined,
    /** Called once the page has been read, before the worker is told. */
    afterRead: undefined as ((tabId: number) => void) | undefined,
    /** Called while the page is photographed. */
    whilePhotographed: undefined as (() => void) | undefined,
    /** What the page holds as HTML, and its screenshot. */
    html: HTML,
    shot: SHOT,
  };
  const area = (items: Record<string, unknown>) => ({
    get: async (key: string) => (key in items ? { [key]: items[key] } : {}),
    set: async () => undefined,
    remove: async () => undefined,
  });
  /** What background.ts uses of the browser, and nothing else: a call that is not here fails the capture. */
  const browser = {
    runtime: {
      id: EXT_ID,
      getURL: (path: string) => `chrome-extension://${EXT_ID}/${path}`,
      getPlatformInfo: () => {
        state.keepAlives += 1;
        return state.platformInfo();
      },
      onMessage: { addListener: (f: (msg: unknown, sender: unknown) => unknown) => void (state.onMessage = f) },
      onConnect: { addListener: () => undefined },
    },
    storage: {
      local: area({ pairing: { port: PORT, token: "tok_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789-_", pairedAt: "2026-12-25T00:00:00.000Z" } }),
      session: area({}),
    },
    action: {
      setBadgeText: async (d: { tabId: number; text: string }) => void state.badges.push({ tabId: d.tabId, text: d.text }),
    },
    scripting: {
      executeScript: async (d: { target: { tabId: number }; files?: string[]; args?: unknown[] }) => {
        const { tabId } = d.target;
        state.scripts.push(`${tabId}:${d.files ? d.files.join() : String(d.args?.[0])}`);
        if (state.refusesScripts !== undefined) throw new Error(state.refusesScripts);
        // An injection: the content script's, or Find's tab script, which a slow tab takes late.
        if (d.files) {
          const after = d.files[0] === "find-tab.js" ? state.findScriptAfter : undefined;
          if (after !== undefined) await new Promise((taken) => setTimeout(taken, after));
          return [];
        }
        // The one step a capture runs in the tab once the screenshot's drawing is replaced: what the page holds.
        if (d.args?.[0] === "collect") {
          state.timersWhenPageRead = vi.getTimerCount();
          await state.readGate;
          state.whenRead?.(tabId);
          const url = state.shows.get(tabId) ?? PAGE;
          const value = { url, extracted: { platform: "web", kind: "page", canonicalUrl: state.canonical.get(tabId) ?? url, mediaUrls: [] }, ...state.html };
          state.afterRead?.(tabId);
          return [{ result: { ok: true, value } }];
        }
        throw new Error(`the stand-in runs no step ${String(d.args?.[0])} in the tab`);
      },
    },
    tabs: {
      get: async (tabId: number) => {
        if (state.lookupFails !== undefined) throw new Error(state.lookupFails);
        return { id: tabId, windowId: 1, active: true, ...(state.withholdsAddress ? {} : { url: state.shows.get(tabId) ?? PAGE }) };
      },
      onRemoved: { addListener: () => undefined },
    },
  };
  return { EXT_ID, PORT, PAGE, HTML, SHOT, state, answersPlatformInfo, browser };
});

vi.mock("webextension-polyfill", () => ({ default: h.browser }));
// The stitching draws on an OffscreenCanvas, which is not here: the stand-in's picture takes its place. The rest of the
// module is the real one.
vi.mock("./content/screenshot.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./content/screenshot.js")>()),
  captureFullPage: async () => {
    h.state.whilePhotographed?.();
    return h.state.shot;
  },
}));

/** A capture's POST as the stand-in for the app received it. Its answer is the test's to give. */
interface HeldPost {
  init: RequestInit;
  /** The timers running in the worker at the moment the request was handed to fetch. */
  timersWhenSent: number;
  answer(status: number, body: unknown): void;
  /** No connection: the fetch itself fails. */
  fail(): void;
}
let posts: HeldPost[];

/** The worker's fetch: the extension's own selectors.json, and the app's capture route, which holds its answer. */
const packageAndApp = ((input: RequestInfo | URL, init: RequestInit = {}) => {
  const url = String(input);
  if (url === `chrome-extension://${h.EXT_ID}/selectors.json`) return Promise.resolve({ json: async () => rawSelectors });
  if (url === `http://127.0.0.1:${h.PORT}/capture/browser` && init.method === "POST") {
    return new Promise((resolve, reject) => {
      posts.push({
        init,
        timersWhenSent: vi.getTimerCount(),
        answer: (status, body) => resolve({ ok: status >= 200 && status < 300, status, json: async () => body }),
        fail: () => reject(new TypeError("Failed to fetch")),
      });
    });
  }
  return Promise.reject(new Error(`the stand-in knows no ${init.method ?? "GET"} ${url}`));
}) as unknown as typeof fetch;

/**
 * "Capture this page" pressed in the popup that was opened on this tab, with "Also download media" ticked or (when
 * nothing is said) not; resolves with the worker's reply.
 */
let press: (tabId: number, alsoDownload?: boolean) => Promise<unknown>;
/** "Send this tab's PDF" pressed in that popup (Find and acquire); resolves with the worker's reply. */
let pressSend: (tabId: number) => Promise<unknown>;
/** A synthetic ticket: the work that waits for its PDF from this browser. */
const TICKET = "0123456789abcdef0123456789abcdef";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** Lets everything that waits for no timer run on: the capture reads the page, photographs it and sends its POST. */
const settle = () => vi.advanceTimersByTimeAsync(0);

/** The tab shows another address from now on. */
const go = (tabId: number, address: string) => void h.state.shows.set(tabId, address);
/** Every reading of a page waits from now on, until the function this returns is called. */
function holdReads(): () => void {
  let letGo = () => {};
  h.state.readGate = new Promise((resolve) => (letGo = resolve));
  return () => {
    h.state.readGate = undefined;
    letGo();
  };
}
/** The pages read so far, by tab. */
const reads = () => h.state.scripts.filter((s) => s.endsWith(":collect"));
/** What the app was sent. */
const sent = (i: number) => JSON.parse(String(posts[i]!.init.body)) as { url: string };
/** The reply to a press once everything has run that waits for no timer; a press that still waits says so at once. */
const replyNow = async (reply: Promise<unknown>): Promise<unknown> => {
  await settle();
  return Promise.race([reply, Promise.resolve("no reply yet")]);
};

const CREATED = { sourceId: "s1", status: "created" };
const SAVED = { ok: true, sourceId: "s1", message: "Captured: saved to your library." };
const ALREADY = { ok: false, message: "This tab is already being captured." };
/** The app's answer when the downloader saved the post: the page went to that source (the library's browser-capture.ts). */
const MERGED = { sourceId: "s1", status: "merged", download: { url: h.PAGE, status: "created", sourceId: "s1" } };
const ADDED = { ok: true, sourceId: "s1", message: "Captured: added to the downloaded source." };

beforeEach(async () => {
  posts = [];
  Object.assign(h.state, { onMessage: undefined, keepAlives: 0, platformInfo: h.answersPlatformInfo, badges: [], timersWhenPageRead: undefined, refusesScripts: undefined, findScriptAfter: undefined, shows: new Map(), canonical: new Map(), withholdsAddress: false, lookupFails: undefined, scripts: [], readGate: undefined, whenRead: undefined, afterRead: undefined, whilePhotographed: undefined, html: h.HTML, shot: h.SHOT });
  vi.stubGlobal("fetch", packageAndApp);
  // A worker of its own for each test: nothing is left of the one before.
  vi.resetModules();
  await import("./background.js");
  const listener = h.state.onMessage;
  if (!listener) throw new Error("the worker listens to no messages");
  const popup = { id: h.EXT_ID, url: `chrome-extension://${h.EXT_ID}/popup.html` };
  press = (tabId, alsoDownload = false) => Promise.resolve(listener({ type: "capture-page", tabId, projectId: "p1", alsoDownload } satisfies BackgroundRequest, popup));
  pressSend = (tabId) => Promise.resolve(listener({ type: "find-send", tabId, ticket: TICKET } satisfies BackgroundRequest, popup));
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a capture whose answer the app holds back (FR-986)", () => {
  it("while the answer is awaited the browser is called every 20 seconds, and no more once it has come", async () => {
    const reply = press(7);
    await settle();
    expect(posts).toHaveLength(1);
    expect(h.state.keepAlives).toBe(0);
    await vi.advanceTimersByTimeAsync(20 * SECOND - 1);
    expect(h.state.keepAlives).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.state.keepAlives).toBe(1);
    await vi.advanceTimersByTimeAsync(20 * SECOND - 1);
    expect(h.state.keepAlives).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.state.keepAlives).toBe(2);
    await vi.advanceTimersByTimeAsync(60 * SECOND);
    expect(h.state.keepAlives).toBe(5);
    // The "…" stands on the tab for the whole wait.
    expect(h.state.badges).toEqual([{ tabId: 7, text: "…" }]);

    posts[0]!.answer(200, CREATED);
    expect(await reply).toEqual(SAVED);
    expect(h.state.badges).toEqual([{ tabId: 7, text: "…" }, { tabId: 7, text: "" }]);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(h.state.keepAlives).toBe(5);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("the calls belong to the POST: not yet under way while the page is read, and under way before the POST is sent, so the first comes 20 seconds after it, inside the browser's 30", async () => {
    const reply = press(7);
    await settle();
    expect(posts).toHaveLength(1);
    expect(h.state.timersWhenPageRead).toBe(0);
    expect(posts[0]!.timersWhenSent).toBe(1);
    posts[0]!.answer(200, CREATED);
    expect(await reply).toEqual(SAVED);
  });

  it("ten minutes at most: then the calls end, the request is left alone, and an answer that still comes is taken", async () => {
    const reply = press(7);
    await settle();
    await vi.advanceTimersByTimeAsync(10 * MINUTE - 20 * SECOND);
    expect(h.state.keepAlives).toBe(29);
    await vi.advanceTimersByTimeAsync(20 * SECOND);
    // The ten minutes are over: no call at that moment, none later, and no timer left running for nothing.
    expect(h.state.keepAlives).toBe(29);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(h.state.keepAlives).toBe(29);

    // The request was not cut: it has no time limit of the extension's own, the tab still counts as being captured,
    // and the "…" stands. A second press starts no calls of its own.
    expect(posts).toHaveLength(1);
    expect(posts[0]!.init.signal).toBeUndefined();
    expect(await press(7)).toEqual(ALREADY);
    expect(vi.getTimerCount()).toBe(0);
    expect(h.state.badges).toEqual([{ tabId: 7, text: "…" }]);

    posts[0]!.answer(200, CREATED);
    expect(await reply).toEqual(SAVED);
    expect(h.state.badges).toEqual([{ tabId: 7, text: "…" }, { tabId: 7, text: "" }]);
  });

  it("with \"Also download media\" ticked, the capture whose answer takes minutes, the calls are the same: every 20 seconds, ten minutes at most", async () => {
    const reply = press(7, true);
    await settle();
    expect(posts).toHaveLength(1);
    expect(JSON.parse(String(posts[0]!.init.body))).toMatchObject({ projectId: "p1", alsoDownload: true });
    await vi.advanceTimersByTimeAsync(20 * SECOND - 1);
    expect(h.state.keepAlives).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.state.keepAlives).toBe(1);
    await vi.advanceTimersByTimeAsync(20 * SECOND);
    expect(h.state.keepAlives).toBe(2);
    // A second press with the box ticked reads the same sentence, sends nothing and starts no calls of its own.
    const again = press(7, true);
    await settle();
    expect(posts).toHaveLength(1);
    expect(await again).toEqual(ALREADY);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(10 * MINUTE - 60 * SECOND);
    expect(h.state.keepAlives).toBe(29); // the last one, 9 minutes 40 seconds after the POST
    await vi.advanceTimersByTimeAsync(20 * SECOND);
    expect(h.state.keepAlives).toBe(29);
    expect(vi.getTimerCount()).toBe(0);
    expect(h.state.badges).toEqual([{ tabId: 7, text: "…" }]);

    posts[0]!.answer(200, MERGED);
    expect(await reply).toEqual(ADDED);
    expect(h.state.badges).toEqual([{ tabId: 7, text: "…" }, { tabId: 7, text: "" }]);
  });

  it("a second press on that tab meanwhile reads \"This tab is already being captured.\" and sends nothing", async () => {
    const reply = press(7);
    await settle();
    await vi.advanceTimersByTimeAsync(45 * SECOND);
    expect(await press(7)).toEqual(ALREADY);
    await settle();
    // No second request, and the first capture's "…" is not touched.
    expect(posts).toHaveLength(1);
    expect(h.state.badges).toEqual([{ tabId: 7, text: "…" }]);

    posts[0]!.answer(200, CREATED);
    expect(await reply).toEqual(SAVED);
    // The tab is free again.
    const again = press(7);
    await settle();
    expect(posts).toHaveLength(2);
    posts[1]!.answer(200, CREATED);
    expect(await again).toEqual(SAVED);
  });

  it("each tab's capture keeps the worker awake, and its tab taken, until its own answer", async () => {
    const first = press(7);
    await settle();
    await vi.advanceTimersByTimeAsync(5 * SECOND);
    const second = press(8);
    await settle();
    expect(posts).toHaveLength(2);
    // While both wait, a second press on a tab is refused as it is when one waits alone.
    const again7 = press(7);
    await settle();
    expect(posts).toHaveLength(2);
    expect(await again7).toEqual(ALREADY);
    await vi.advanceTimersByTimeAsync(15 * SECOND);
    expect(h.state.keepAlives).toBe(1); // 20 s after the first POST
    await vi.advanceTimersByTimeAsync(5 * SECOND);
    expect(h.state.keepAlives).toBe(2); // 20 s after the second

    posts[0]!.answer(200, CREATED);
    expect(await first).toEqual(SAVED);
    // The first capture's end frees its own tab only: the other still waits.
    const again8 = press(8);
    await settle();
    expect(posts).toHaveLength(2);
    expect(await again8).toEqual(ALREADY);
    await vi.advanceTimersByTimeAsync(15 * SECOND);
    expect(h.state.keepAlives).toBe(2); // the first capture's calls have ended (40 s after its POST) …
    await vi.advanceTimersByTimeAsync(5 * SECOND);
    expect(h.state.keepAlives).toBe(3); // … and the second's go on (40 s after its own)

    posts[1]!.answer(200, CREATED);
    expect(await second).toEqual(SAVED);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(h.state.keepAlives).toBe(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("each capture has ten minutes of its own: one that begins nine minutes into another's wait is kept awake until its own ten minutes are over", async () => {
    const first = press(7);
    await settle();
    await vi.advanceTimersByTimeAsync(9 * MINUTE);
    expect(h.state.keepAlives).toBe(27);
    const second = press(8);
    await settle();
    expect(posts).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1 * MINUTE);
    // Tab 7: its 28th and 29th call, and none at its ten minutes. Tab 8: its first three.
    expect(h.state.keepAlives).toBe(27 + 2 + 3);
    await vi.advanceTimersByTimeAsync(9 * MINUTE - 20 * SECOND);
    // Tab 8's 29th and last: 9 minutes 40 seconds after its own POST.
    expect(h.state.keepAlives).toBe(29 + 29);
    await vi.advanceTimersByTimeAsync(20 * SECOND);
    expect(h.state.keepAlives).toBe(29 + 29);
    expect(vi.getTimerCount()).toBe(0);

    posts[1]!.answer(200, CREATED);
    expect(await second).toEqual(SAVED);
    posts[0]!.answer(200, CREATED);
    expect(await first).toEqual(SAVED);
  });

  it("an answer that refuses the capture ends the calls too, and reads as before", async () => {
    const reply = press(7);
    await settle();
    await vi.advanceTimersByTimeAsync(40 * SECOND);
    expect(h.state.keepAlives).toBe(2);
    posts[0]!.answer(403, { error: { code: "POLICY_DENIED", message: "This project's rules do not allow that.", reason: "browser capture is not among the project's capture methods" } });
    expect(await reply).toEqual({ ok: false, message: "This project's rules do not allow that. (browser capture is not among the project's capture methods)" });
    expect(h.state.badges).toEqual([{ tabId: 7, text: "…" }, { tabId: 7, text: "" }]);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(h.state.keepAlives).toBe(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a connection that is lost ends the calls too, and reads as before", async () => {
    const reply = press(7);
    await settle();
    await vi.advanceTimersByTimeAsync(40 * SECOND);
    expect(h.state.keepAlives).toBe(2);
    posts[0]!.fail();
    expect(await reply).toEqual({ ok: false, message: unreachable(h.PORT) });
    expect(h.state.badges).toEqual([{ tabId: 7, text: "…" }, { tabId: 7, text: "" }]);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(h.state.keepAlives).toBe(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a call that the browser refuses disturbs nothing: the calls go on, and the capture reads as before", async () => {
    const unhandled: unknown[] = [];
    const note = (e: unknown) => void unhandled.push(e);
    process.on("unhandledRejection", note);
    try {
      h.state.platformInfo = () => Promise.reject(new Error("The browser refused the call."));
      const reply = press(7);
      await settle();
      await vi.advanceTimersByTimeAsync(40 * SECOND);
      expect(h.state.keepAlives).toBe(2);
      posts[0]!.answer(200, CREATED);
      expect(await reply).toEqual(SAVED);
      await settle();
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", note);
    }
  });

  it("a capture that ends before its POST makes no call and leaves no timer", async () => {
    h.state.refusesScripts = "Cannot access contents of the page. Extension manifest must request permission to access the respective host.";
    expect(await press(7)).toEqual({ ok: false, message: "This page cannot be captured from here. Open the extension on the page itself and try again." });
    expect(posts).toHaveLength(0);
    expect(h.state.badges).toEqual([{ tabId: 7, text: "…" }, { tabId: 7, text: "" }]);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(h.state.keepAlives).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    { what: "HTML too large to keep", html: { htmlNote: "The page's HTML is larger than 5 MB, so only the screenshot was kept." }, shot: {}, says: "The page's HTML is larger than 5 MB, so only the screenshot was kept." },
    // 15 MB of HTML and 20 MB of screenshot as they are sent: more than the service's 32 MB.
    { what: "a capture too large with its HTML", html: { html: "\u6f22".repeat(5_000_000) }, shot: { png: new Uint8Array(15_000_000) }, says: "The page's HTML was left out to keep the capture within the desktop app's size limit." },
    { what: "a very long page", html: h.HTML, shot: { truncated: true }, says: "The page is very long: the screenshot stops after 30,000 pixels." },
    { what: "a screenshot made smaller", html: h.HTML, shot: { scaled: true }, says: "The screenshot was made smaller to fit in memory." },
    { what: "two notes from one reading", html: { htmlNote: "The page's HTML is larger than 5 MB, so only the screenshot was kept." }, shot: { truncated: true }, says: "The page's HTML is larger than 5 MB, so only the screenshot was kept. The page is very long: the screenshot stops after 30,000 pixels." },
  ])("what was noted while the page was read is said beside the result: $what", async ({ html, shot, says }) => {
    h.state.html = html;
    h.state.shot = { ...h.SHOT, ...shot };
    const reply = press(7);
    await settle();
    expect(posts).toHaveLength(1);
    posts[0]!.answer(200, CREATED);
    expect(await reply).toEqual({ ...SAVED, message: `${SAVED.message} ${says}` });
  });
});

describe("another page of the same tab while an answer is awaited (FR-986, the follow-up FR-1104)", () => {
  const A = h.PAGE;
  const B = "https://fieldnotes.example/post/2";
  const C = "https://fieldnotes.example/post/3";
  const MARKED = { tabId: 7, text: "…" };
  const CLEARED = { tabId: 7, text: "" };
  /** The two ways a capture's POST can fail. */
  const FAILURES = [
    { ended: "a refusal of the app", end: (p: HeldPost) => p.answer(403, { error: { code: "POLICY_DENIED", message: "This project's rules do not allow that." } }), says: "This project's rules do not allow that." },
    { ended: "a lost connection", end: (p: HeldPost) => p.fail(), says: unreachable(h.PORT) },
  ];
  const cleared = () => h.state.badges.filter((b) => b.text === "");
  const answer = (i: number) => posts[i]!.answer(200, CREATED);
  /** For whenRead, afterRead and whilePhotographed: the tab moves to that address, the first time only. */
  const movesOnceTo = (address: string) => {
    let moved = false;
    return () => {
      if (moved) return;
      moved = true;
      go(7, address);
    };
  };

  it("another page in the same tab is captured while the first page's answer is awaited", async () => {
    const first = press(7);
    await settle();
    await vi.advanceTimersByTimeAsync(40 * SECOND);
    go(7, B);
    const second = press(7);
    await settle();
    expect(posts).toHaveLength(2);
    expect(sent(0).url).toBe(A);
    expect(sent(1).url).toBe(B);
    answer(1);
    expect(await replyNow(second)).toEqual(SAVED);
    // The second page is free again as soon as its own answer has come.
    const third = press(7);
    await settle();
    expect(posts).toHaveLength(3);
    answer(0);
    expect(await replyNow(first)).toEqual(SAVED);
    answer(2);
    expect(await replyNow(third)).toEqual(SAVED);
    expect(cleared()).toEqual([CLEARED]);
    expect(h.state.badges.at(-1)).toEqual(CLEARED);
  });

  it("while a page is being read, a press on that tab reads the sentence whatever the tab shows, and nothing is read twice", async () => {
    const letGo = holdReads();
    const reply = press(7);
    await settle();
    expect(await replyNow(press(7))).toEqual(ALREADY);
    go(7, B);
    expect(await replyNow(press(7))).toEqual(ALREADY);
    expect(reads()).toEqual(["7:collect"]);
    expect(h.state.badges).toEqual([MARKED]);
    letGo();
    await settle();
    expect(posts).toHaveLength(1);
    answer(0);
    expect(await replyNow(reply)).toEqual(SAVED);
    expect(h.state.badges).toEqual([MARKED, CLEARED]);
  });

  it("while a page is being read in one tab, a press on another tab is taken", async () => {
    const letGo = holdReads();
    const first = press(7);
    await settle();
    const second = press(8);
    expect(await replyNow(second)).toBe("no reply yet");
    expect(reads()).toEqual(["7:collect", "8:collect"]);
    letGo();
    await settle();
    expect(posts).toHaveLength(2);
    answer(0);
    expect(await replyNow(first)).toEqual(SAVED);
    answer(1);
    expect(await replyNow(second)).toEqual(SAVED);
  });

  it("two presses in the same moment make one capture", async () => {
    const first = press(7);
    const second = press(7);
    expect(await replyNow(second)).toEqual(ALREADY);
    expect(reads()).toEqual(["7:collect"]);
    expect(posts).toHaveLength(1);
    answer(0);
    expect(await replyNow(first)).toEqual(SAVED);
  });

  it("a press refused during the wait does nothing in the page", async () => {
    const reply = press(7);
    await settle();
    const before = [...h.state.scripts];
    expect(await replyNow(press(7))).toEqual(ALREADY);
    expect(h.state.scripts).toEqual(before);
    expect(h.state.badges).toEqual([MARKED]);
    expect(posts).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(1);
    answer(0);
    expect(await replyNow(reply)).toEqual(SAVED);
  });

  it("a third press on the same page during one wait is refused as the second was: a refused press frees nothing", async () => {
    const reply = press(7);
    await settle();
    for (let again = 0; again < 3; again += 1) {
      await vi.advanceTimersByTimeAsync(5 * SECOND);
      expect(await replyNow(press(7))).toEqual(ALREADY);
      expect(posts).toHaveLength(1);
    }
    expect(h.state.badges).toEqual([MARKED]);
    answer(0);
    expect(await replyNow(reply)).toEqual(SAVED);
  });

  it.each(FAILURES)("after a capture that ended with $ended, a new press on the page is taken", async ({ end, says }) => {
    const reply = press(7);
    await settle();
    end(posts[0]!);
    expect(await replyNow(reply)).toEqual({ ok: false, message: says });
    const again = press(7);
    await settle();
    expect(posts).toHaveLength(2);
    expect(sent(1).url).toBe(A);
    answer(1);
    expect(await replyNow(again)).toEqual(SAVED);
    expect(h.state.badges).toEqual([MARKED, CLEARED, MARKED, CLEARED]);
  });

  it("each awaited page of the tab is refused, a third is captured, and a page is free again once it was answered", async () => {
    void press(7);
    await settle();
    go(7, B);
    const second = press(7);
    await settle();
    expect(posts).toHaveLength(2);
    expect(await replyNow(press(7))).toEqual(ALREADY);
    go(7, A);
    expect(await replyNow(press(7))).toEqual(ALREADY);
    go(7, C);
    void press(7);
    await settle();
    expect(posts).toHaveLength(3);
    expect(sent(2).url).toBe(C);
    answer(1);
    expect(await replyNow(second)).toEqual(SAVED);
    go(7, B);
    void press(7);
    await settle();
    expect(posts).toHaveLength(4);
    expect(sent(3).url).toBe(B);
  });

  it("the first page's answer leaves the tab held and the mark standing while the second page is being read", async () => {
    const first = press(7);
    await settle();
    go(7, B);
    const letGo = holdReads();
    const second = press(7);
    await settle();
    expect(reads()).toEqual(["7:collect", "7:collect"]);
    answer(0);
    expect(await replyNow(first)).toEqual(SAVED);
    expect(cleared()).toEqual([]);
    expect(await replyNow(press(7))).toEqual(ALREADY);
    expect(reads()).toHaveLength(2);
    letGo();
    await settle();
    expect(posts).toHaveLength(2);
    answer(1);
    expect(await replyNow(second)).toEqual(SAVED);
    expect(cleared()).toEqual([CLEARED]);
    expect(h.state.badges.at(-1)).toEqual(CLEARED);
  });

  it("the mark goes with the last capture of the tab, whichever is answered first", async () => {
    const first = press(7);
    await settle();
    go(7, B);
    const second = press(7);
    await settle();
    expect(posts).toHaveLength(2);
    answer(1);
    expect(await replyNow(second)).toEqual(SAVED);
    expect(cleared()).toEqual([]);
    answer(0);
    expect(await replyNow(first)).toEqual(SAVED);
    expect(h.state.badges).toEqual([MARKED, MARKED, CLEARED]);
  });

  it.each(FAILURES)("the first page's failure ($ended) disturbs nothing of the second, and frees the first page", async ({ end, says }) => {
    const first = press(7);
    await settle();
    await vi.advanceTimersByTimeAsync(5 * SECOND);
    go(7, B);
    const second = press(7);
    await settle();
    expect(posts).toHaveLength(2);
    end(posts[0]!);
    expect(await replyNow(first)).toEqual({ ok: false, message: says });
    expect(cleared()).toEqual([]);
    expect(await replyNow(press(7))).toEqual(ALREADY);
    await vi.advanceTimersByTimeAsync(20 * SECOND);
    expect(h.state.keepAlives).toBe(1); // the second page's, 20 s after its own POST; the first page's have ended
    go(7, A);
    const third = press(7);
    await settle();
    expect(posts).toHaveLength(3);
    answer(1);
    expect(await replyNow(second)).toEqual(SAVED);
    answer(2);
    expect(await replyNow(third)).toEqual(SAVED);
    expect(cleared()).toEqual([CLEARED]);
    expect(h.state.badges.at(-1)).toEqual(CLEARED);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("two captures of one tab keep the worker awake, each until its own answer", async () => {
    const first = press(7);
    await settle();
    await vi.advanceTimersByTimeAsync(5 * SECOND);
    go(7, B);
    const second = press(7);
    await settle();
    expect(posts).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(15 * SECOND);
    expect(h.state.keepAlives).toBe(1); // 20 s after the first POST
    await vi.advanceTimersByTimeAsync(5 * SECOND);
    expect(h.state.keepAlives).toBe(2); // 20 s after the second
    answer(0);
    expect(await replyNow(first)).toEqual(SAVED);
    await vi.advanceTimersByTimeAsync(15 * SECOND);
    expect(h.state.keepAlives).toBe(2);
    await vi.advanceTimersByTimeAsync(5 * SECOND);
    expect(h.state.keepAlives).toBe(3); // 40 s after the second
    answer(1);
    expect(await replyNow(second)).toEqual(SAVED);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(h.state.keepAlives).toBe(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("when the ten minutes are over the page is still awaited, and another page of the tab is captured", async () => {
    void press(7);
    await settle();
    await vi.advanceTimersByTimeAsync(11 * MINUTE);
    expect(await replyNow(press(7))).toEqual(ALREADY);
    expect(posts).toHaveLength(1);
    go(7, B);
    void press(7);
    await settle();
    expect(posts).toHaveLength(2);
    expect(sent(1).url).toBe(B);
  });

  it("a jump inside the page is the same page", async () => {
    const first = press(7);
    await settle();
    for (const place of ["#comments", "#", "#:~:text=tide", "#section/3", "#section!3"]) {
      go(7, A + place);
      expect(await replyNow(press(7)), place).toEqual(ALREADY);
    }
    expect(posts).toHaveLength(1);
    answer(0);
    expect(await replyNow(first)).toEqual(SAVED);
    // Captured at a place in the page: the address is sent as the page says it, and the whole page is awaited.
    go(7, `${A}#comments`);
    void press(7);
    await settle();
    expect(posts).toHaveLength(2);
    expect(sent(1).url).toBe(`${A}#comments`);
    expect(await replyNow(press(7))).toEqual(ALREADY);
    go(7, A);
    expect(await replyNow(press(7))).toEqual(ALREADY);
    expect(posts).toHaveLength(2);
  });

  it("a page that writes a place into its address while it is photographed is still the same page", async () => {
    h.state.whilePhotographed = () => go(7, `${A}#section-3`);
    void press(7);
    await settle();
    expect(sent(0).url).toBe(A);
    expect(await replyNow(press(7))).toEqual(ALREADY);
    expect(posts).toHaveLength(1);
  });

  it.each(["", "#comments"])("two addresses that differ only after \"?\" are two pages (behind it: \"%s\")", async (place) => {
    go(7, `${A}?page=1${place}`);
    void press(7);
    await settle();
    go(7, `${A}?page=2${place}`);
    void press(7);
    await settle();
    expect(posts).toHaveLength(2);
    expect(sent(0).url).toBe(`${A}?page=1${place}`);
    expect(sent(1).url).toBe(`${A}?page=2${place}`);
    expect(await replyNow(press(7))).toEqual(ALREADY);
    expect(posts).toHaveLength(2);
  });

  it("where the site holds its pages behind \"#/\" or \"#!\", each is a page", async () => {
    void press(7);
    await settle();
    let captured = 1;
    for (const page of ["#/letters/2", "#/letters/3", "#!letters/4", "#!letters/5", "#/about", "#!about"]) {
      go(7, A + page);
      void press(7);
      await settle();
      captured += 1;
      expect(posts, page).toHaveLength(captured);
      expect(sent(captured - 1).url).toBe(A + page);
      expect(await replyNow(press(7)), page).toEqual(ALREADY);
      expect(posts, page).toHaveLength(captured);
    }
  });

  it("a page whose address changes before it is read is awaited under the address that was sent", async () => {
    h.state.whenRead = movesOnceTo(B);
    void press(7);
    await settle();
    expect(sent(0).url).toBe(B);
    expect(await replyNow(press(7))).toEqual(ALREADY);
    go(7, A);
    void press(7);
    await settle();
    expect(posts).toHaveLength(2);
    expect(sent(1).url).toBe(A);
  });

  it.each(["afterRead", "whilePhotographed"] as const)("a tab that moves on after the page was read (%s): held is the page that was sent, and the new one is captured", async (moment) => {
    h.state[moment] = movesOnceTo(B);
    void press(7);
    await settle();
    expect(sent(0).url).toBe(A);
    void press(7);
    await settle();
    expect(posts).toHaveLength(2);
    expect(sent(1).url).toBe(B);
    go(7, A);
    expect(await replyNow(press(7))).toEqual(ALREADY);
    expect(posts).toHaveLength(2);
  });

  it.each([
    { how: "the tab moves to it by itself", page: A, setUp: () => { go(7, B); h.state.whenRead = movesOnceTo(A); } },
    { how: "the tab moves to a place in it by itself", page: A, setUp: () => { go(7, B); h.state.whenRead = movesOnceTo(`${A}#comments`); } },
    { how: "the browser did not give the address at the press", page: A, setUp: () => { h.state.withholdsAddress = true; } },
    { how: "the browser's address had a text mark behind \"#/\"", page: `${A}#/letters/2`, setUp: () => { go(7, `${A}#/letters/2:~:text=tide`); h.state.whenRead = movesOnceTo(`${A}#/letters/2`); } },
  ])("a page that turns out, once read, to be one this tab already awaits is not sent again: $how", async ({ page, setUp }) => {
    go(7, page);
    const first = press(7);
    await settle();
    expect(posts).toHaveLength(1);
    setUp();
    const second = await replyNow(press(7));
    expect({ posts: posts.length, second }).toEqual({ posts: 1, second: ALREADY });
    // It was read, unlike a press refused at once; and the capture that waits stays as it is, with its mark.
    expect(reads()).toHaveLength(2);
    expect(cleared()).toEqual([]);
    expect(vi.getTimerCount()).toBe(1);
    answer(0);
    expect(await replyNow(first)).toEqual(SAVED);
    expect(cleared()).toEqual([CLEARED]);
    expect(h.state.badges.at(-1)).toEqual(CLEARED);
  });

  it("an address the browser does not give is no address: the press goes on, and a page that cannot be read says so as before", async () => {
    const first = press(7);
    await settle();
    h.state.withholdsAddress = true;
    h.state.refusesScripts = "Cannot access contents of the page. Extension manifest must request permission to access the respective host.";
    expect(await replyNow(press(7))).toEqual({ ok: false, message: "This page cannot be captured from here. Open the extension on the page itself and try again." });
    expect(posts).toHaveLength(1);
    answer(0);
    expect(await replyNow(first)).toEqual(SAVED);
    expect(h.state.badges.at(-1)).toEqual(CLEARED);
  });

  it("a lookup that fails is no address either: the capture ends as it always did", async () => {
    h.state.lookupFails = "the lookup failed";
    h.state.refusesScripts = "the tab is gone";
    expect(await replyNow(press(7))).toEqual({ ok: false, message: "the tab is gone" });
    expect(h.state.badges).toEqual([MARKED, CLEARED]);
  });

  it("the same address in two tabs: two captures, each tab for itself", async () => {
    const first = press(7);
    await settle();
    void press(8);
    await settle();
    expect(posts).toHaveLength(2);
    expect(await replyNow(press(8))).toEqual(ALREADY);
    answer(0);
    expect(await replyNow(first)).toEqual(SAVED);
    expect(await replyNow(press(8))).toEqual(ALREADY);
    expect(h.state.badges).toEqual([MARKED, { tabId: 8, text: "…" }, CLEARED]);
    void press(7);
    await settle();
    expect(posts).toHaveLength(3);
  });
});

describe("Find's sending in the same worker (FR-986: one function makes the call for a capture and for a sending)", () => {
  /**
   * A sending that lasts longer than 20 seconds inside Find's own waits: the tab takes the script after 14 seconds (it
   * has 15), and the script then never connects (it has 10). So the sending ends 24 seconds after the press, with
   * Find's own sentence for a tab it could not read.
   */
  const SLOW_TAB = 14 * SECOND;

  it("a sending that lasts longer than 20 seconds calls the browser too, and no more once it has ended", async () => {
    h.state.findScriptAfter = SLOW_TAB;
    const reply = pressSend(7);
    await vi.advanceTimersByTimeAsync(20 * SECOND - 1);
    expect(h.state.keepAlives).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.state.keepAlives).toBe(1);
    await vi.advanceTimersByTimeAsync(4 * SECOND);
    expect(await reply).toEqual({ sentence: FIND_TEXT.notAllowed });
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(h.state.keepAlives).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a call that the browser refuses disturbs a sending as little as a capture", async () => {
    const unhandled: unknown[] = [];
    const note = (e: unknown) => void unhandled.push(e);
    process.on("unhandledRejection", note);
    try {
      h.state.platformInfo = () => Promise.reject(new Error("The browser refused the call."));
      h.state.findScriptAfter = SLOW_TAB;
      const reply = pressSend(7);
      await vi.advanceTimersByTimeAsync(24 * SECOND);
      expect(h.state.keepAlives).toBe(1);
      expect(await reply).toEqual({ sentence: FIND_TEXT.notAllowed });
      await settle();
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", note);
    }
  });
});

it("tells the app that the page moved inside itself, and is silent where it did not (FR-1082)", async () => {
  h.state.html = { ...h.HTML, movedInside: true } as typeof h.HTML;
  const moved = press(7);
  await settle();
  expect(sent(0)).toMatchObject({ movedInside: true });
  posts[0]!.answer(200, CREATED);
  expect(await moved).toEqual(SAVED);
  h.state.html = h.HTML;
  const plain = press(7);
  await settle();
  expect(sent(1)).not.toHaveProperty("movedInside");
  posts[1]!.answer(200, CREATED);
  expect(await plain).toEqual(SAVED);
});

describe("an address longer than the app accepts (FR-1087)", () => {
  const LONG = `https://catalogue.example/search?q=${"tide+".repeat(500)}`;

  it("sends the page's canonical address in its place, and knows the page by its own address while it waits", async () => {
    go(7, LONG);
    h.state.canonical.set(7, "https://catalogue.example/search");
    const reply = press(7);
    await settle();
    expect(sent(0).url).toBe("https://catalogue.example/search");
    // The tab still shows that page: a second press is refused as for any other page.
    expect(await replyNow(press(7))).toEqual(ALREADY);
    expect(posts).toHaveLength(1);
    posts[0]!.answer(200, CREATED);
    expect(await reply).toEqual(SAVED);
  });

  it("sends the tab's own address where the canonical one is too long as well, and wherever its own is short enough", async () => {
    go(7, LONG);
    h.state.canonical.set(7, `${LONG}more`);
    void press(7);
    await settle();
    expect(sent(0).url).toBe(LONG);
    const longest = `https://catalogue.example/${"a".repeat(2048 - 26)}`;
    go(8, longest);
    h.state.canonical.set(8, "https://catalogue.example/short");
    void press(8);
    await settle();
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(sent(1).url).toBe(longest);
    go(9, `${longest}a`);
    h.state.canonical.set(9, "https://catalogue.example/short");
    void press(9);
    await settle();
    expect(sent(2).url).toBe("https://catalogue.example/short");
  });
});
