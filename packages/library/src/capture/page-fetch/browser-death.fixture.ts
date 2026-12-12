import { once } from "node:events";
import { createServer } from "node:http";
import { PAGE_BROWSER_VERSION } from "./locate.js";
import { startOwnedBrowser } from "./owned-browser.js";
import { startFetchProxy } from "./proxy.js";
import { checkBrowserBeforeStart } from "./verify.js";
import { pageWorkRoot } from "./work.js";

// This process alone owns the browser pipes. The test kills it after the page loads.
const dir = process.argv[2];
if (!dir || !process.send || process.env.NODE_ENV !== "test" || process.env.AO_TEST_PAGE_LOOPBACK !== "1") {
  throw Error("Expected a forked test fixture");
}
const controller = new AbortController();
function stop() {
  controller.abort();
  process.exit(1);
}
process.once("disconnect", stop);
setTimeout(stop, 15_000);

const site = createServer((_, res) => res.end("<title>Crash fixture</title>"));
site.listen(0, "127.0.0.1");
await once(site, "listening");
const address = site.address();
if (!address || typeof address === "string") throw Error();
const proxy = await startFetchProxy({
  allowLoopback: false, resolve: async () => [], testOnlyPublicLoopbackPorts: [address.port],
  maxRequests: 10, maxBytes: 100_000,
});
const check = await checkBrowserBeforeStart(dir, process.env);
if (!check.ok) throw Error(check.code);
const run = await startOwnedBrowser({
  found: check.found, workRoot: pageWorkRoot(dir), proxy, stop: controller.signal,
});
const response = await run.page.goto("http://127.0.0.1:" + address.port);
if (run.version !== PAGE_BROWSER_VERSION || response?.status() !== 200 ||
    await run.page.title() !== "Crash fixture" || !proxy.stats().requests) stop();
process.send(run.pid);
