// Loaded with --import only in the explicit pastedPagePort service child.
// Keep scripts/dev.mjs, the token pipe, service entry and product code unchanged.
import { register } from "node:module";
import { connect } from "node:net";
import { startTrace } from "./pasted-bridge-trace.mjs";

const port = Number(process.env.AO_TEST_PAGE_PORT);
function checkMode() {
  if (process.env.NODE_ENV !== "test" || process.env.AO_TEST_PAGE_LOOPBACK !== "1" ||
      !Number.isInteger(port) || port < 1024 || port > 65535 || String(port) !== process.env.AO_TEST_PAGE_PORT) {
    throw new Error("Invalid pasted page fixture");
  }
}
checkMode();

// FR-904: only the end-to-end harness sets this (fixtures.ts pastedService). With it the service says on its
// error stream how each capture ended; without it nothing is watched (pasted-bridge-trace.mjs).
const tracing = process.env.AO_TEST_PAGE_TRACE === "1";

// Node runs module.register hooks on a loader thread. Read both links
// synchronously before allowing capture, even on Node 22 before registerHooks.
// The third link is the driver's launcher import, made only for the trace.
const links = new Uint8Array(new SharedArrayBuffer(3));
register("./pasted-bridge-hooks.mjs", import.meta.url, { data: { links, tracing } });

export function launcherLinked() {
  return Atomics.load(links, 2) === 1;
}
export const trace = startTrace({ on: tracing, linked: launcherLinked });

export function checkFixture(url) {
  checkMode();
  if (!Atomics.load(links, 0) || !Atomics.load(links, 1)) throw new Error("Pasted page fixture not linked");
  const origin = "http://127.0.0.1:" + port;
  if (!url.startsWith(origin + "/") || URL.parse(url)?.origin !== origin) throw new Error("Invalid pasted page address");
}

// Loopback mode alone also permits ordinary public requests. Keep the real
// proxy's limits and private-address rules, forbid DNS and pin its last dial.
export function proxyOptions({ maxBytes, maxRequests }, dial = connect) {
  checkMode();
  return {
    maxBytes, maxRequests,
    allowLoopback: false,
    testOnlyPublicLoopbackPorts: [port],
    resolve: async () => [],
    testOnlyConnect(ip, targetPort) {
      if (ip !== "127.0.0.1" || targetPort !== port) throw new Error("Outside pasted page fixture");
      return dial(port, "127.0.0.1");
    },
  };
}

export async function startFetchProxy(options) {
  const real = await import("../packages/library/src/capture/page-fetch/proxy.ts");
  return trace.proxy(() => real.startFetchProxy(proxyOptions(options)));
}
