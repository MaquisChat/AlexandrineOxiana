// @vitest-environment node
/**
 * FR-655: the pairing and its token lie in storage.local, and by default a browser lets the extension's scripts inside web
 * pages read that store too. At every start the background asks the browser to keep it to the extension's own pages. That
 * the browser then does so is tested in the real one (e2e/extension.spec.ts). Here: that it is asked, and that a browser
 * which does not offer this (Firefox), or does not do it, is used as before.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Runtime } from "webextension-polyfill";

const ID = "abcdefghijklmnopabcdefghijklmnop";
const TOKEN = "A".repeat(43);
const POPUP = { id: ID, url: `chrome-extension://${ID}/popup.html` } as Runtime.MessageSender;

type Listener = (msg: unknown, sender: Runtime.MessageSender) => Promise<unknown>;
/** The browser's function as this test's browser has it; `this` is what it was called on. */
type SetAccessLevel = (this: unknown, options: unknown) => Promise<void>;

/** The tokens the app was asked with; the rejections nobody handled (a browser lists them as the extension's errors). */
let tokens: Array<string | null> = [];
let unhandled: unknown[] = [];
const note = (reason: unknown) => void unhandled.push(reason);

beforeEach(() => {
  tokens = [];
  unhandled = [];
  process.on("unhandledRejection", note);
  vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
    tokens.push(new Headers(init?.headers).get("authorization"));
    return Response.json({ waiting: [] });
  });
});
afterEach(() => {
  process.off("unhandledRejection", note);
  vi.unstubAllGlobals();
});

/** Starts the background anew in a browser whose storage.local holds a pairing and has this setAccessLevel, or none. */
async function start(setAccessLevel?: SetAccessLevel) {
  vi.resetModules();
  const pairing = { port: 4317, token: TOKEN, pairedAt: "2026-01-01T00:00:00.000Z" };
  const store = (data: Record<string, unknown>) => ({ get: async (key: string) => (key in data ? { [key]: data[key] } : {}), set: async () => undefined, remove: async () => undefined });
  const local = { ...store({ pairing }), ...(setAccessLevel ? { setAccessLevel } : {}) };
  let listener: Listener | undefined;
  vi.doMock("webextension-polyfill", () => ({
    default: {
      runtime: {
        id: ID,
        getURL: (path: string) => `chrome-extension://${ID}/${path}`,
        onMessage: { addListener: (f: Listener) => void (listener = f) },
        onConnect: { addListener: () => undefined },
      },
      storage: { local, session: store({}) },
      tabs: { onRemoved: { addListener: () => undefined } },
    },
  }));
  await import("./background.js");
  return { local, ask: (msg: unknown) => listener!(msg, POPUP) };
}

describe("the background keeps storage.local to the extension's own pages where the browser offers it (FR-655)", () => {
  it("asks for it once at every start, on the store itself", async () => {
    const asked: Array<{ on: unknown; options: unknown }> = [];
    const setAccessLevel: SetAccessLevel = async function (options) {
      asked.push({ on: this, options });
    };
    for (const starts of [1, 2]) {
      const { local } = await start(setAccessLevel);
      expect(asked).toHaveLength(starts);
      expect(asked.at(-1)!.on).toBe(local);
      expect(asked.at(-1)!.options).toEqual({ accessLevel: "TRUSTED_CONTEXTS" });
    }
  });

  it.each<[string, SetAccessLevel | undefined]>([
    ["does not have it", undefined],
    [
      "throws at once",
      () => {
        throw new Error("Not supported for this store.");
      },
    ],
    ["refuses it", () => Promise.reject(new Error("Not supported for this store."))],
    ["never answers", () => new Promise(() => undefined)],
  ])("a browser that %s: the background starts and answers the popup as before", async (_what, setAccessLevel) => {
    const { ask } = await start(setAccessLevel);
    expect(await ask({ type: "find-waiting" })).toEqual({ waiting: [] });
    expect(tokens).toEqual([`Bearer ${TOKEN}`]);
    await new Promise((r) => setTimeout(r, 0));
    expect(unhandled).toEqual([]);
  });
});
