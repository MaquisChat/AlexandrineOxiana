// Only the page route imports this facade. Preserve the library's error
// identities, preflight, storage, and the signal and folder supplied by the service.
import { createRequire } from "node:module";
import { checkFixture, trace } from "./pasted-bridge.mjs";
import * as library from "../packages/library/src/index.ts";
export * from "../packages/library/src/index.ts";

export async function checkBrowserBeforeStart(toolsDir) {
  // Resolve from the E2E runner's pinned Playwright, not the capture library's
  // CDP client. Never accept an executable override from the environment.
  const runner = createRequire(import.meta.resolve("@playwright/test"));
  const playwright = createRequire(runner.resolve("playwright"));
  const { registry } = playwright("playwright-core/lib/coreBundle");
  const shell = registry.registry.findExecutable("chromium-headless-shell");
  const check = await library.checkBrowserBeforeStart(toolsDir, { AO_PAGE_BROWSER_BIN: shell.executablePathOrDie("javascript") });
  if (!check.ok) return check;
  return { ok: true, found: { ...check.found, source: "managed", version: shell.browserVersion } };
}

export async function fetchPage(url, options) {
  checkFixture(url);
  return trace.capture(() => library.fetchPage(url, { ...options, allowLoopback: true }));
}
