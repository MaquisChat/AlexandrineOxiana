// Loaded with --import only in the explicit pastedPagePort service child.
// Keep scripts/dev.mjs, the token pipe, service entry and product code unchanged.
import { registerHooks } from "node:module";
import { connect } from "node:net";

const port = Number(process.env.AO_TEST_PAGE_PORT);
function checkMode() {
  if (process.env.NODE_ENV !== "test" || process.env.AO_TEST_PAGE_LOOPBACK !== "1" ||
      !Number.isInteger(port) || port < 1024 || port > 65535 || String(port) !== process.env.AO_TEST_PAGE_PORT) {
    throw new Error("Invalid pasted page fixture");
  }
}
checkMode();

const route = new URL("../apps/library-service/src/routes/page-capture.ts", import.meta.url).href;
const driver = new URL("../packages/library/src/capture/page-fetch/fetch.ts", import.meta.url).href;
const proxy = new URL("../packages/library/src/capture/page-fetch/proxy.ts", import.meta.url).href;
let linkedRoute = false;
let linkedProxy = false;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === route && specifier === "@ao/library") {
      linkedRoute = true;
      return { url: new URL("./pasted-bridge-library.mjs", import.meta.url).href, shortCircuit: true };
    }
    const resolved = nextResolve(specifier, context);
    if (context.parentURL === driver && resolved.url === proxy) {
      linkedProxy = true;
      return { url: import.meta.url, shortCircuit: true };
    }
    return resolved;
  },
});

export function checkFixture(url) {
  checkMode();
  if (!linkedRoute || !linkedProxy) throw new Error("Pasted page fixture not linked");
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
  return real.startFetchProxy(proxyOptions(options));
}
