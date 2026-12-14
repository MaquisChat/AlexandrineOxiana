const route = new URL("../apps/library-service/src/routes/page-capture.ts", import.meta.url).href;
const driver = new URL("../packages/library/src/capture/page-fetch/fetch.ts", import.meta.url).href;

let links;
export function initialize(flags) {
  links = flags;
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
  return nextResolve(specifier, context);
}
