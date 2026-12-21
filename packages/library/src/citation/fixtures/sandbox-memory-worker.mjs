// Selected only by the isolated service stand-in. Keep the same inner message boundary.
import { getHeapStatistics } from "node:v8";
import { parentPort, resourceLimits } from "node:worker_threads";

parentPort.on("message", ({ type, id, items }) => {
  if (type === "prepare") return parentPort.postMessage({ id, op: "prepared" });
  if (items[0]?.id === "limits") {
    const out = JSON.stringify({ pid: process.pid, ...resourceLimits, heapMb: getHeapStatistics().heap_size_limit / 2 ** 20 });
    return parentPort.postMessage({ id, op: "out", out });
  }
  // Node can stop the inner worker after small steps. One allocation larger than the
  // headroom V8 gives a dying isolate can instead abort the entire host (FR-928).
  const step = items[0].id === "large" ? 48 : 8;
  const kept = [];
  for (let i = 0; ; i++) kept.push(String(i % 10).repeat(step << 20).toUpperCase());
});
