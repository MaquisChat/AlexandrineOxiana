const route = new URL("../apps/library-service/src/routes/page-capture.ts", import.meta.url).href;
const driver = new URL("../packages/library/src/capture/page-fetch/fetch.ts", import.meta.url).href;

let links;
let tracing = false;
export function initialize(data) {
  ({ links, tracing } = data);
}

export async function resolve(specifier, context, nextResolve) {
  if (context.parentURL === route && specifier === "@ao/library") {
    Atomics.store(links, 0, 1);
    return { url: new URL("./pasted-bridge-library.mjs", import.meta.url).href, shortCircuit: true };
  }
  // tsx may already have remapped the driver's .js import to .ts.
  if (context.parentURL === driver && (specifier === "./proxy.js" || specifier === "./proxy.ts")) {
    Atomics.store(links, 1, 1);
    return { url: new URL("./pasted-bridge.mjs", import.meta.url).href, shortCircuit: true };
  }
  // FR-904: with the trace on, the driver's launcher import goes through a stand-in that watches it.
  if (tracing && context.parentURL === driver && (specifier === "./owned-browser.js" || specifier === "./owned-browser.ts")) {
    Atomics.store(links, 2, 1);
    return { url: new URL("./pasted-bridge-launcher.mjs", import.meta.url).href, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
