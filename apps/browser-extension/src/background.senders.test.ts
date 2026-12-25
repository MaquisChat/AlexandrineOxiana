// @vitest-environment node
/**
 * FR-655: who may give the background an order. The popup's messages are taken from the extension's own popup only; the
 * overlay's Finish and Cancel from the extension's own script in a tab's top frame only, and they act on that tab alone.
 * Everybody else gets no answer and nothing is done: no script is put into a tab, no request is sent, no store is read or
 * changed. Every message refused here is also sent rightly and answered, so that a refusal is the check's work.
 *
 * The background exports none of this: the browser's stand-in keeps the listener the background gives it, and the tests
 * call that with the senders they choose. The port of the tab's own script has its tests in find.test.ts.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Runtime } from "webextension-polyfill";
import { FIND_TEXT } from "./find.js";
import type { BackgroundRequest } from "./types.js";

const ID = "abcdefghijklmnopabcdefghijklmnop";
const OTHER_ID = "ponmlkjihgfedcbaponmlkjihgfedcba";
const POPUP_URL = `chrome-extension://${ID}/popup.html`;
const PAGE = "https://www.instagram.com/fieldnotes.example/";
const LINK = "https://www.instagram.com/p/C0FAKEPOST1/";
const TICKET = "0123456789abcdef0123456789abcdef";
const WAITING = { waiting: [{ ticket: TICKET, label: "Quillbrook Ledger of Habits" }] };
const KEPT = { sentence: "Sent.", at: 1, work: "a".repeat(64) };

// ---- the browser, the page's script and the app: what the background asks of them is written down in `did` --------------

let did: string[] = [];
let sent: Array<{ path: string; body: unknown }> = [];
const stores: Record<"local" | "session", Record<string, unknown>> = { local: {}, session: {} };
const area = (name: "local" | "session") => ({
  get: async (key: string) => {
    did.push(`${name}: read ${key}`);
    return key in stores[name] ? { [key]: structuredClone(stores[name][key]) } : {};
  },
  set: async (items: Record<string, unknown>) => {
    did.push(`${name}: write ${Object.keys(items).join(", ")}`);
    Object.assign(stores[name], structuredClone(items));
  },
  remove: async (key: string) => {
    did.push(`${name}: remove ${key}`);
    delete stores[name][key];
  },
});

type Listener = (msg: unknown, sender: Runtime.MessageSender) => Promise<unknown>;
let listener: Listener | undefined;
interface Injection {
  target: { tabId: number };
  files?: string[];
  func?: (...args: unknown[]) => unknown;
  args?: unknown[];
}
const browser = {
  runtime: {
    id: ID,
    getURL: (path: string) => `chrome-extension://${ID}/${path}`,
    getPlatformInfo: async () => ({}),
    onMessage: { addListener: (f: Listener) => void (listener = f) },
    onConnect: { addListener: () => undefined },
  },
  storage: { local: area("local"), session: area("session") },
  action: { setBadgeText: async (o: { tabId: number }) => void did.push(`tab ${o.tabId}: badge`) },
  tabs: {
    onRemoved: { addListener: () => undefined },
    get: async (tabId: number) => {
      did.push(`tab ${tabId}: its address`);
      return { id: tabId, url: "https://pdfs.publisher.example/article.pdf" };
    },
  },
  scripting: {
    async executeScript({ target, files, func, args = [] }: Injection) {
      did.push(`tab ${target.tabId}: script ${files ? files.join(", ") : String(args[0])}`);
      // The sending of a PDF ends here: this tab lets no script in.
      if (files?.includes("find-tab.js")) throw new Error("Cannot access contents of the page.");
      return [{ result: await func?.(...args) }];
    },
  },
};
vi.doMock("webextension-polyfill", () => ({ default: browser }));

// The content script as the page has it. It has no "collect", so a capture ends after its first step.
vi.stubGlobal("__aoCapture", { profileStart: () => ({ active: true, count: 6 }), profileStatus: () => ({ active: true, count: 6 }), profileStop: () => [LINK] });

const SELECTORS = readFileSync(join(process.env.AO_EXTENSION_ROOT!, "src/content/selectors.json"), "utf8");
const APP: Record<string, unknown> = {
  "/projects": { projects: [{ id: "p1", name: "Estuary", captureMethods: ["browser_capture", "downloader"] }] },
  "/capture/browser/links": { queueId: "q1" },
  "/find/browser/waiting": WAITING,
};
vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
  if (url === browser.runtime.getURL("selectors.json")) return new Response(SELECTORS);
  const path = new URL(url).pathname;
  did.push(`app: ${path}`);
  sent.push({ path, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
  return Response.json(APP[path]);
});

await import("./background.js");

/** Sends the background a message as this sender; the answer is what the sender gets (undefined: none). */
const say = (msg: unknown, sender: object): Promise<unknown> => listener!(msg, sender as Runtime.MessageSender);

beforeEach(() => {
  did = [];
  sent = [];
  stores.local = { pairing: { port: 4317, token: "A".repeat(43), pairedAt: "2026-01-01T00:00:00.000Z" } };
  // "Profile as I scroll" runs on two tabs, for two projects; the first project has links not sent yet.
  stores.session = { "profile:7": { projectId: "p1" }, "profile:8": { projectId: "p2" }, pendingLinks: { p1: { urls: [LINK], reason: "" } }, findResult: KEPT };
});

// ---- the messages and their senders -------------------------------------------------------------------------------------

type OverlayType = "overlay-finish" | "overlay-cancel";
type PopupType = Exclude<BackgroundRequest["type"], OverlayType>;
/** Every message the popup sends (a new one needs its row here to compile), its answer, and what the background does for it. */
const ORDERS: { [T in PopupType]: { msg: Extract<BackgroundRequest, { type: T }>; answer: unknown; does: string[] } } = {
  "capture-page": { msg: { type: "capture-page", tabId: 7, projectId: "p1", alsoDownload: false }, answer: { ok: false, message: "Unknown step collect." }, does: ["tab 7: script content.js", "tab 7: script collect"] },
  "profile-start": { msg: { type: "profile-start", tabId: 7, projectId: "p1" }, answer: { active: true, count: 6, projectId: "p1" }, does: ["app: /projects", "tab 7: script content.js", "tab 7: script profileStart"] },
  "profile-status": { msg: { type: "profile-status", tabId: 7 }, answer: { active: true, count: 6, projectId: "p1" }, does: ["tab 7: script profileStatus"] },
  "profile-finish": { msg: { type: "profile-finish", tabId: 7 }, answer: { ok: true, message: "Sent 1 link to the desktop app's capture queue." }, does: ["tab 7: script profileStop", "app: /capture/browser/links"] },
  "profile-cancel": { msg: { type: "profile-cancel", tabId: 7 }, answer: { active: false, count: 0 }, does: ["session: remove profile:7", "tab 7: script profileStop"] },
  "pending-retry": { msg: { type: "pending-retry", projectId: "p1" }, answer: { ok: true, message: "Sent 1 link to the desktop app's capture queue." }, does: ["app: /capture/browser/links"] },
  "pending-discard": { msg: { type: "pending-discard", projectId: "p1" }, answer: { ok: true, message: "Discarded." }, does: ["session: remove pendingLinks"] },
  "find-waiting": { msg: { type: "find-waiting" }, answer: WAITING, does: ["app: /find/browser/waiting"] },
  "find-status": { msg: { type: "find-status" }, answer: { sending: null }, does: [] },
  "find-result": { msg: { type: "find-result" }, answer: KEPT, does: ["session: read findResult"] },
  "find-result-forget": { msg: { type: "find-result-forget", work: KEPT.work, at: KEPT.at }, answer: true, does: ["session: remove findResult"] },
  "find-send": { msg: { type: "find-send", tabId: 7, ticket: TICKET }, answer: { sentence: FIND_TEXT.notAllowed }, does: ["tab 7: script find-tab.js"] },
};
const FINISH = { type: "overlay-finish", urls: [LINK] };
const CANCEL = { type: "overlay-cancel" };

// As the browser describes them. Nearly every sender refused below is one of these with one thing wrong, so that no check
// hides another.
const POPUP = { id: ID, url: POPUP_URL };
const OWN_SCRIPT = { id: ID, url: PAGE, tab: { id: 7 }, frameId: 0 };

/** Sends each message as `sender`: the types of those that got an answer. */
async function answered(msgs: Array<{ type: string; [field: string]: unknown }>, sender: object): Promise<string[]> {
  const out: string[] = [];
  for (const msg of msgs) if ((await say(msg, sender)) !== undefined) out.push(msg.type);
  return out;
}

describe("the popup's messages are taken from the extension's own popup only", () => {
  const all = Object.values(ORDERS).map((o) => o.msg);

  it.each(Object.values(ORDERS))("$msg.type from the popup is answered", async ({ msg, answer, does }) => {
    expect(await say(msg, POPUP)).toEqual(answer);
    expect(did).toEqual(expect.arrayContaining(does));
  });

  it("the popup opened as a tab of its own is the popup too", async () => {
    const inTab = { ...POPUP, tab: { id: 9 }, frameId: 0 };
    expect(await answered(all, inTab)).toEqual(Object.keys(ORDERS));
  });

  it.each([
    ["the extension's own script in a web page", OWN_SCRIPT],
    ["another extension that shows the popup's address", { ...POPUP, id: OTHER_ID }],
    ["a page that holds the popup's address in its own", { ...POPUP, url: `https://www.instagram.com/?${POPUP_URL}` }],
    ["another page of the extension", { ...POPUP, url: `chrome-extension://${ID}/other.html` }],
    ["a sender whose address is not known", { id: ID }],
  ])("%s gets no answer to any of them, and nothing is done", async (_who, sender) => {
    expect(await answered(all, sender)).toEqual([]);
    expect(did).toEqual([]);
  });
});

describe("the overlay's Finish and Cancel are taken from the extension's own script in a tab's top frame only", () => {
  it("Finish sends the links the overlay noted, for the sender's own tab whatever tab the message names", async () => {
    expect(await say({ ...FINISH, tabId: 8 }, OWN_SCRIPT)).toEqual({ ok: true, message: "Sent 1 link to the desktop app's capture queue." });
    expect(sent).toEqual([{ path: "/capture/browser/links", body: { projectId: "p1", urls: [LINK] } }]);
    expect(Object.keys(stores.session)).not.toContain("profile:7");
    expect(stores.session["profile:8"]).toEqual({ projectId: "p2" });
    expect(did.filter((d) => d.startsWith("tab "))).toEqual([]);
  });

  it("Cancel ends it for the sender's own tab whatever tab the message names, and sends nothing", async () => {
    expect(await say({ ...CANCEL, tabId: 8 }, OWN_SCRIPT)).toEqual({ active: false, count: 0 });
    expect(did).toEqual(["session: remove profile:7"]);
    expect(stores.session["profile:8"]).toEqual({ projectId: "p2" });
  });

  it.each([
    ["the popup", POPUP],
    ["the own script in a frame inside the tab", { ...OWN_SCRIPT, frameId: 3 }],
    ["another extension's script", { ...OWN_SCRIPT, id: OTHER_ID }],
    ["a sender without a tab", { id: ID, url: PAGE, frameId: 0 }],
    ["a sender whose tab has no number", { ...OWN_SCRIPT, tab: {} }],
    ["a sender whose frame is not known", { id: ID, url: PAGE, tab: { id: 7 } }],
  ])("%s gets no answer to either, and nothing is done", async (_who, sender) => {
    expect(await answered([FINISH, CANCEL], sender)).toEqual([]);
    expect(did).toEqual([]);
  });
});

describe("a tab, a project or a work that cannot be one is refused from the popup too", () => {
  const { "find-send": findSend, "find-result-forget": forget } = ORDERS;
  const withTab = Object.values(ORDERS).map((o) => o.msg).filter((m) => "tabId" in m);
  const withProject = Object.values(ORDERS).map((o) => o.msg).filter((m) => "projectId" in m);
  const tabTypes = ["capture-page", "profile-start", "profile-status", "profile-finish", "profile-cancel", "find-send"];
  const projectTypes = ["capture-page", "profile-start", "pending-retry", "pending-discard"];

  it.each([-1, 1.5, "7", undefined])("tab %j: no answer, and nothing is done", async (tabId) => {
    expect(await answered(withTab.map((m) => ({ ...m, tabId })), POPUP)).toEqual([]);
    expect(did).toEqual([]);
  });

  it.each([
    ["an empty project id", ""],
    ["a project id of 65 characters", "p".repeat(65)],
    ["a list as the project id", ["p1"]],
    ["no project id", undefined],
  ])("%s: no answer, and nothing is done", async (_what, projectId) => {
    expect(await answered(withProject.map((m) => ({ ...m, projectId })), POPUP)).toEqual([]);
    expect(did).toEqual([]);
  });

  it("a work's ticket or hash of another shape: no answer, and nothing is done", async () => {
    expect(await answered([{ ...findSend.msg, ticket: "p1" }, { ...forget.msg, work: "p1" }], POPUP)).toEqual([]);
    expect(did).toEqual([]);
  });

  it("tab 0 and a project id of 64 characters are taken: the limits, not more", async () => {
    expect(await answered(withTab.map((m) => ({ ...m, tabId: 0 })), POPUP)).toEqual(tabTypes);
    expect(await answered(withProject.map((m) => ({ ...m, projectId: "p".repeat(64) })), POPUP)).toEqual(projectTypes);
  });
});

it.each([undefined, null, "capture-page", 7, {}, { type: "something-else" }])("%j from the popup is no message: no answer, and nothing is done", async (msg) => {
  expect(await say(msg, POPUP)).toBeUndefined();
  expect(did).toEqual([]);
});
