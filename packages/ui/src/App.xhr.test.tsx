/**
 * FR-1071: the page's one client asks its plain requests by XMLHttpRequest on a Mac, and only there (the Mac's web view
 * gives up a `fetch` that receives nothing for a minute). What the option does is in api/client.xhr.test.ts.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import * as clientModule from "./api/client";
import { DEFAULT_APPEARANCE } from "./theme/appearance";
import { BASE, libraryHandlers, server, TOKEN, url, useMockService } from "./test/service";

vi.mock("./api/client", async (original) => {
  const actual = await original<typeof import("./api/client")>();
  return { ...actual, createClient: vi.fn(actual.createClient) };
});

useMockService();

const service = { baseUrl: BASE, token: TOKEN };
const appearance = () => [
  http.get(url("/settings/appearance"), () => HttpResponse.json(DEFAULT_APPEARANCE)),
  http.get(url("/settings/researcher"), () => HttpResponse.json({ name: null })),
  http.get(url("/tools"), () => HttpResponse.json({ error: { code: "FORBIDDEN", message: "The tools are managed from the desktop app." } }, { status: 403 })),
];

/** The browser's own platform, as `onAMac` reads it. */
function onPlatform(platform: string, userAgentData?: { platform: string }): void {
  vi.spyOn(window.navigator, "platform", "get").mockReturnValue(platform);
  if (userAgentData) Object.defineProperty(window.navigator, "userAgentData", { value: userAgentData, configurable: true });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (window.navigator as { userAgentData?: unknown }).userAgentData;
  vi.mocked(clientModule.createClient).mockClear();
  window.history.replaceState(null, "", "/");
});

/** The options the page made its client with. */
async function clientOptions(): Promise<clientModule.ClientOptions | undefined> {
  server.use(...appearance(), ...libraryHandlers());
  render(<App service={service} />);
  expect(await screen.findByRole("navigation", { name: "Projects" })).toBeTruthy();
  const calls = vi.mocked(clientModule.createClient).mock.calls;
  expect(calls).toHaveLength(1);
  expect(calls[0]![0]).toBe(BASE);
  expect(calls[0]![1]).toBe(TOKEN);
  return calls[0]![2];
}

describe("FR-1071: which way the page asks its plain requests", () => {
  it("on a Mac (the web view's platform): by XMLHttpRequest, and the library still opens", async () => {
    onPlatform("MacIntel");
    expect((await clientOptions())?.plainByXhr).toBe(true);
  });

  it("on a Mac as a browser with userAgentData names it: by XMLHttpRequest", async () => {
    onPlatform("", { platform: "macOS" });
    expect((await clientOptions())?.plainByXhr).toBe(true);
  });

  it.each(["Win32", "Linux x86_64", ""])("on %j: as before, by fetch, with no option at all", async (platform) => {
    onPlatform(platform);
    const o = await clientOptions();
    expect(o?.plainByXhr).toBeUndefined();
    expect(o?.fetch).toBeUndefined();
  });
});
