// A service stand-in. The native launcher and helper host are the production
// ones. All observation stays in this process, with only phase names and PIDs.
import { ChildProcess } from "node:child_process";
import { writeSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { helpersStopped, startHelper } from "../../../src/helper-process.ts";
import { sourceResolver, useResolverForTests } from "../../../src/resources.ts";

const phase = process.argv[2];
const service = phase === "clean" || phase === "forced";
const end = service ? await import("../../../../../apps/library-service/src/end-process.ts") : undefined;
const source = sourceResolver();
useResolverForTests({
  ...source,
  sandboxWorkerUrl: () => new URL("./worker.mjs", import.meta.url),
  helperReadRoots: () => [...source.helperReadRoots("cite"), import.meta.dirname],
});

function record(event) {
  writeSync(1, event + "\n");
}

const spawn = ChildProcess.prototype.spawn;
let child;
ChildProcess.prototype.spawn = function (options) {
  child = this;
  return spawn.call(this, options);
};
const kill = ChildProcess.prototype.kill;
const children = new Set();
let injected = false;
ChildProcess.prototype.kill = function (signal) {
  if (children.has(this)) {
    record("kill " + this.pid);
    if (service && !injected) {
      injected = true;
      throw new Error("simulated kill failure");
    }
  }
  return kill.call(this, signal);
};
process.once("exit", () => {
  if (helpersStopped()) {
    try { startHelper(64); } catch { record("admission closed"); }
  }
});

function body(value) {
  const bytes = Buffer.from(JSON.stringify(value));
  return {
    encoding: "json", length: bytes.length,
    *chunks() {
      for (let at = 0; at < bytes.length; at += 65536) yield bytes.subarray(at, at + 65536);
    },
  };
}

async function start() {
  const helper = startHelper(64);
  if (!helper.pid || child.pid !== helper.pid) throw new Error();
  record("PID " + helper.pid);
  children.add(child);
  if (phase === "startup") return helper;
  await helper.request("style", { encoding: "l1", length: phase.length, chunks: () => [Buffer.from(phase)] });
  if (phase !== "input") await helper.request("prepare", body({ lang: "en", locales: {} }));
  return helper;
}

const helper = await start();
if (phase === "input") {
  // Freeze the reader so that the parent's writing end really is full.
  process.kill(helper.pid, "SIGSTOP");
  void helper.request("prepare", body({ lang: "en", locales: { en: "s".repeat(8 * 1024 * 1024) } }));
  while (!child.stdin.writableNeedDrain) await sleep(5);
  await sleep(50);
  if (!child.stdin.writableNeedDrain || helper.dead) throw new Error();
} else if (phase === "output") {
  // A single readable event could mean only a header. Wait for body bytes,
  // then stop reading well short of what it would take to drain this answer.
  let bytes = 0;
  const waiting = new Promise((resolve) => {
    child.stdout.on("data", (chunk) => {
      bytes += chunk.length;
      if (bytes >= 65536) {
        child.stdout.pause();
        resolve();
      }
    });
  });
  void helper.request("render", body({ kind: "bibliography", lang: "en", format: "text", items: [] }));
  await waiting;
  await sleep(50);
  if (bytes >= 8 * 1024 * 1024 || helper.dead || !child.stdout.isPaused()) throw new Error();
} else if (phase !== "startup") {
  helper.unref();
}
if (service) await start();
record("reached " + phase);
if (service) end.endService(0, { forced: phase === "forced" });
else if (phase !== "natural") process.kill(process.pid, "SIGKILL");
