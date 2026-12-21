import { afterEach, expect, it, vi } from "vitest";
import * as helpers from "../helper-process.js";
import { bundleAvailable, bundledCslLoader } from "./custom-styles.js";
import { HelperBudget, helperUsage } from "./sandbox-input.js";
import { renderForConsumer, renderInSandbox, sandboxStats, shutdownSandbox, type SandboxRequest } from "./sandbox.js";

const withBundle = it.skipIf(!bundleAvailable() && process.env.CI !== "true");

function request(count: number): SandboxRequest {
  return {
    styleXml: `<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0">
      <info><title>Titles</title><id>synthetic-titles</id></info>
      <citation><layout><text variable="title"/></layout></citation>
      <bibliography><layout><text variable="title"/></layout></bibliography>
    </style>`,
    lang: "en-US", locales: { "en-US": bundledCslLoader().localeXml("en-US")! },
    kind: "bibliography", format: "text",
    items: Array.from({ length: count }, (_, i) => ({ id: `x${i}`, type: "book", title: `Book ${i}` })),
  };
}

afterEach(async () => {
  helpers.helperSeams.beforeSend = undefined;
  vi.restoreAllMocks();
  await shutdownSandbox();
  expect(helperUsage()).toBe(0);
});

withBundle("reuses a helper after 10,000 entries and replaces it before the call queued behind 10,001 (FR-965)", async () => {
  const renders: number[] = [];
  helpers.helperSeams.beforeSend = (op, pid) => { if (op === "render") renders.push(pid); };
  const before = sandboxStats().spawned;
  // All three calls share the caller's mutable array. Only their admitted snapshots differ.
  const req = request(10_000);
  const atLimit = renderInSandbox(req);
  req.items.push({ id: "extra", type: "book", title: "Extra" });
  const overLimit = renderInSandbox(req);
  req.items.length = 2;
  const queued = renderInSandbox(req);
  const [first, second, last] = await Promise.all([atLimit, overLimit, queued]);
  expect(first.split("\n")).toHaveLength(10_000);
  expect(second).toBe(first + "\nExtra");
  expect(last).toBe("Book 0\nBook 1");
  expect(renders).toHaveLength(3);
  expect(renders[1]).toBe(renders[0]);
  expect(renders[2]).not.toBe(renders[1]);
  expect(sandboxStats()).toEqual({ spawned: before + 2, peakWorkers: 1, live: 1 });
});

withBundle("retires even without a waiter while the consumer still holds the answer", async () => {
  const start = vi.spyOn(helpers, "startHelper");
  const req = request(10_001);
  req.kind = "citation";
  req.cites = [{ id: "x0" }];
  const consumer = new HelperBudget();
  const bytes = 1024 * 1024;
  consumer.grow(bytes);
  try {
    const out = await renderForConsumer(req, consumer);
    expect(out).toBe("Book 0");
    expect(helperUsage()).toBe(bytes + 2 * out.length);
    expect(start.mock.results[0]?.value.dead).toBe(true);
  } finally {
    consumer.release();
  }
});
