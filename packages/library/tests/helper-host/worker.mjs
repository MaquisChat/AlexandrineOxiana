// Synthetic worker for the host's inner message boundary only.
import { parentPort, resourceLimits, workerData } from "node:worker_threads";

const send = (reply) => parentPort.postMessage(reply);
parentPort.on("message", ({ id, type, items }) => {
  if (type === "prepare") {
    send({ id, op: "prepared" });
    return;
  }
  switch (workerData.styleXml) {
    case "limits":
      return send({ id, op: "out", out: JSON.stringify(resourceLimits) });
    case "missing":
      return send({ id, op: "out" });
    case "extra":
      return send({ id, op: "refused", text: "private" });
    case "stale":
      return send({ id: id - 1, op: "out", out: "private" });
    case "wrong":
      return send({ id, op: "prepared" });
    case "limit":
      return send({ id, op: "out", out: "中".repeat(18 * 1024 * 1024) });
    case "large":
      return send({ id, op: "out", out: "中".repeat(18 * 1024 * 1024 + 1) });
    case "blocked":
      return send({ id, op: "out", out: "z".repeat(8 * 1024 * 1024) });
    case "exit":
      return process.exit(1);
    case "error":
      throw new Error("private");
    case "answer-then-error":
      send({ id, op: "out", out: "中".repeat(150000) });
      throw new Error("private");
    case "noisy":
      process.stdout.write("private".repeat(50000));
      process.stderr.write("private".repeat(50000));
      return send({ id, op: "refused" });
    case "duplicate":
      send({ id, op: "out", out: "" });
      return send({ id, op: "out", out: "private" });
    default:
      return send({ id, op: "out", out: items[0]?.title ?? "" });
  }
});
