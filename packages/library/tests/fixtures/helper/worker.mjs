// Synthetic processor for parent-loss tests. The first acknowledgement proves
// the module was entered. In the loading case evaluation never completes.
import { once } from "node:events";
import { parentPort, workerData } from "node:worker_threads";

if (workerData.styleXml === "loading") {
  const [request] = await once(parentPort, "message");
  parentPort.postMessage({ id: request.id, op: "prepared" });
  await new Promise(() => setInterval(() => {}, 1000));
}
parentPort.on("message", ({ id, type }) => {
  if (type === "prepare") parentPort.postMessage({ id, op: "prepared" });
  if (type === "render") parentPort.postMessage({ id, op: "out", out: "y".repeat(8 * 1024 * 1024) });
});
