// @vitest-environment node
/**
 * FR-986 (the owner's answer A2 of 25 December 2026): the extension goes on listening for the app's answer to a capture
 * when its little window is closed — for ten minutes at most, and with no new word.
 *
 * The browser stops an extension's worker after 30 seconds without activity, and a request that waits for its answer is
 * no activity. So while a capture's POST waits, the worker calls the browser every 20 seconds (runtime.getPlatformInfo,
 * the call Find's sending makes), and no longer once the answer has come or ten minutes are over. A second press on that
 * tab meanwhile reads "This tab is already being captured.", as it always did.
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
      executeScript: async (d: { files?: string[]; args?: unknown[] }) => {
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
          const value = { url: PAGE, extracted: { platform: "web", kind: "page", canonicalUrl: PAGE, mediaUrls: [] }, html: "<!DOCTYPE html><html><body><p>A synthetic page.</p></body></html>" };
          return [{ result: { ok: true, value } }];
        }
        throw new Error(`the stand-in runs no step ${String(d.args?.[0])} in the tab`);
      },
    },
    tabs: {
      get: async (tabId: number) => ({ id: tabId, windowId: 1, active: true, url: PAGE }),
      onRemoved: { addListener: () => undefined },
    },
  };
  return { EXT_ID, PORT, PAGE, state, answersPlatformInfo, browser };
});

vi.mock("webextension-polyfill", () => ({ default: h.browser }));
// The stitching draws on an OffscreenCanvas, which is not here: four made-up bytes stand for the PNG. The rest of the
// module is the real one.
vi.mock("./content/screenshot.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./content/screenshot.js")>()),
  captureFullPage: async () => ({ png: new Uint8Array([1, 2, 3, 4]), width: 1, height: 1, truncated: false, scaled: false }),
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

const CREATED = { sourceId: "s1", status: "created" };
const SAVED = { ok: true, sourceId: "s1", message: "Captured: saved to your library." };
const ALREADY = { ok: false, message: "This tab is already being captured." };
/** The app's answer when the downloader saved the post: the page went to that source (the library's browser-capture.ts). */
const MERGED = { sourceId: "s1", status: "merged", download: { url: h.PAGE, status: "created", sourceId: "s1" } };
const ADDED = { ok: true, sourceId: "s1", message: "Captured: added to the downloaded source." };

beforeEach(async () => {
  posts = [];
  Object.assign(h.state, { onMessage: undefined, keepAlives: 0, platformInfo: h.answersPlatformInfo, badges: [], timersWhenPageRead: undefined, refusesScripts: undefined, findScriptAfter: undefined });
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
    expect(JSON.parse(String(posts[0]!.init.body))).toMatchObject({ alsoDownload: true });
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
