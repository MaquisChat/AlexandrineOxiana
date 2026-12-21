// Preload in the real main.ts process. No test hooks in the service's shutdown path.
import { once } from "node:events";
import { writeSync } from "node:fs";
import { renderInSandbox, sandboxStats, shutdownSandbox } from "@ao/library";
import { helperSeams, helpersStopped } from "../../../packages/library/src/helper-process.ts";
import { ServiceState } from "../src/state.ts";

const citation = {
  styleXml: `<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0">
    <info><title>Test</title><id>synthetic</id><updated>2026-01-01T00:00:00Z</updated></info>
    <citation><layout><text variable="title"/></layout></citation>
    <bibliography><layout><text variable="title"/></layout></bibliography>
  </style>`,
  locales: {}, lang: "en-US", kind: "bibliography", format: "text",
  items: [{ id: "1", type: "book", title: "Invented" }],
};
const run = (suffix = "") => renderInSandbox({ ...citation, styleXml: citation.styleXml + suffix })
  .catch((e) => ({ name: e.name, reason: e.reason }));
const report = {};

const startup = ServiceState.prototype.waitForStartup;
ServiceState.prototype.waitForStartup = async function () {
  await startup.call(this);
  // The parent closes stdin with GET /libraries still in flight. Its handler
  // can still use the pool until the response closes.
  process.stdout.write("in flight\n");
  await once(process.stdin, "end");
  report.closing = this.shuttingDown;
  report.during = await run();

  // Leave one real render blocked and another waiting for the same style.
  // Neither is owned by the HTTP response anymore once this method returns.
  helperSeams.beforeSend = (op, pid) => {
    if (op === "render") {
      report.pid = pid;
      return false;
    }
  };
  void run().then((result) => { report.active = result; });
  void run().then((result) => { report.queued = result; });
  delete helperSeams.beforeSend;
};

const shutdown = ServiceState.prototype.shutdown;
ServiceState.prototype.shutdown = async function () {
  report.stopped = helpersStopped();
  report.liveAtShutdown = sandboxStats().live;
  report.late = await run(" ");
  // Snapshot both outcomes before the test itself asks the pool to shut down.
  const state = { ...report };
  await shutdownSandbox();
  state.afterPoolShutdown = await run("\n");
  await shutdown.call(this);
  writeSync(1, "drained " + JSON.stringify({ ...state, ...sandboxStats() }) + "\n");
};
