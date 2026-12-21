import { afterEach, expect, it } from "vitest";
import { bundleAvailable, bundledCslLoader } from "./custom-styles.js";
import { helperUsage, reserveInput } from "./sandbox-input.js";
import { renderInSandbox, sandboxStats, shutdownSandbox, type SandboxRequest } from "./sandbox.js";

const withBundle = it.skipIf(!bundleAvailable() && process.env.CI !== "true");

function request(locales: Record<string, string>, lang = "en-US"): SandboxRequest {
  return {
    styleXml: `<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0">
      <info><title>Locale</title><id>synthetic-locale</id></info>
      <citation><layout><text term="and"/></layout></citation>
      <bibliography><layout><text term="and"/></layout></bibliography>
    </style>`,
    lang, locales, kind: "bibliography", format: "text", items: [{ id: "x", type: "book" }],
  };
}

function locale(term: string): string {
  return bundledCslLoader().localeXml("en-US")!.replace(">and</term>", `>${term}</term>`);
}

afterEach(async () => {
  await shutdownSandbox();
  expect(helperUsage()).toBe(0);
});

withBundle("uses the supplied term even after equal-length edits while the call is queued (FR-964)", async () => {
  const locales = { "en-US": locale("one") };
  const first = renderInSandbox(request(locales));
  locales["en-US"] = locale("two");
  const next = renderInSandbox(request(locales));
  locales["en-US"] = locale("six");
  expect(await Promise.all([first, next])).toEqual(["One", "Two"]);
  expect(await renderInSandbox(request(locales))).toBe("Six");
});

withBundle("keeps a warm style across languages and updated items, then refreshes a changed fallback", async () => {
  const before = sandboxStats().spawned;
  const english = request({ "en-US": locale("one") });
  const fallback = request({ "en-US": locale("two") }, "fr-FR");
  expect(await renderInSandbox(english)).toBe("One");
  expect(await renderInSandbox(fallback)).toBe("Two");
  english.items[0]!.title = "Edited";
  expect(await renderInSandbox(english)).toBe("One");
  expect(await renderInSandbox(fallback)).toBe("Two");
  expect(sandboxStats().spawned - before).toBe(1);
  fallback.locales["en-US"] = locale("six");
  expect(await renderInSandbox(fallback)).toBe("Six");
  expect(sandboxStats().spawned - before).toBe(2);
});

it("distinguishes locale boundaries, arbitrary tags and lone surrogates beyond a chunk", () => {
  function key(locales: Record<string, string>) {
    const input = reserveInput(request(locales));
    try {
      return input.localeKey;
    } finally {
      input.release();
    }
  }
  const prefix = "a".repeat(32768);
  expect(key({ a: "bc" })).not.toBe(key({ ab: "c" }));
  expect(key({ ["__proto__"]: "x" })).not.toBe(key({}));
  expect(key({ [prefix + "\ud800"]: "x" })).not.toBe(key({ [prefix + "\ud801"]: "x" }));
  expect(key({ x: prefix + "\ud800" })).not.toBe(key({ x: prefix + "\ud801" }));
});
