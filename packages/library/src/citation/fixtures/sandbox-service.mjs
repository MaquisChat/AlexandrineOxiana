// A separate service process so that even a fatal V8 error fails only this test.
import { channel } from "node:diagnostics_channel";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getHeapStatistics } from "node:v8";
import { sourceResolver, useResolverForTests } from "../../resources.ts";
import { configureSandbox, renderInSandbox, sandboxStats, shutdownSandbox } from "../sandbox.ts";

const mode = process.argv[2];
const source = sourceResolver();
const worker = new URL("./sandbox-memory-worker.mjs", import.meta.url);
useResolverForTests({ ...source, sandboxWorkerUrl: () => worker });
configureSandbox({ maxWorkers: 1 });
const exits = [];
channel("child_process").subscribe(({ process: child }) => {
  child.once("exit", (code, signal) => exits.push({ pid: child.pid, code, signal }));
});
const run = (id, opts) => renderInSandbox({
  styleXml: "fixture", lang: "en-US", locales: {}, kind: "bibliography", format: "text",
  items: [{ id, type: "book" }],
}, opts);

const report = {
  service: process.pid,
  serviceHeapMb: getHeapStatistics().heap_size_limit / 2 ** 20,
  exits,
  inheritedHeap: /max[-_]old[-_]space[-_]size/.test(process.env.NODE_OPTIONS ?? ""),
};
report.limits = JSON.parse(await run("limits"));
if (mode === "idle") {
  // No explicit shutdown and no unrelated referenced handles.
} else if (mode === "shutdown") {
  await shutdownSandbox();
} else {
  let ticks = 0;
  const heartbeat = setInterval(() => ticks++, 5);
  try {
    await run(mode, { timeoutMs: 60_000 });
  } catch (e) {
    report.failure = { name: e.name, reason: e.reason };
  } finally {
    clearInterval(heartbeat);
  }
  report.ticks = ticks;
  // Admit only one child. Both the override and a genuine render need physical recovery.
  const overridden = JSON.parse(await run("limits", { maxHeapMb: 64 }));
  report.overridden = overridden;
  useResolverForTests(undefined);
  report.recovered = await renderInSandbox({
    styleXml: `<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0">
      <info><title>Test</title><id>synthetic</id><updated>2026-01-01T00:00:00Z</updated></info>
      <citation><layout><text variable="title"/></layout></citation>
      <bibliography><layout><text variable="title"/></layout></bibliography>
    </style>`,
    lang: "en-US",
    locales: { "en-US": readFileSync(join(source.cslBundleDir(), "locales", "locales-en-US.xml"), "utf8") },
    kind: "bibliography", format: "text", items: [{ id: "test", title: "Recovered", type: "book" }],
  });
  await shutdownSandbox();
}
report.stats = sandboxStats();
console.log(JSON.stringify(report));
