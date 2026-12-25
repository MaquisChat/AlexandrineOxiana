// FR-904: only the driver (fetch.ts) imports this, in place of its launcher, and only while the trace is on
// (pasted-bridge-hooks.mjs). The launcher itself, its error class and its arguments are the product's own.
import { trace } from "./pasted-bridge.mjs";
import { startOwnedBrowser as start } from "../packages/library/src/capture/page-fetch/owned-browser.ts";
export * from "../packages/library/src/capture/page-fetch/owned-browser.ts";

export function startOwnedBrowser(options) {
  return trace.launch(() => start(options), options);
}
