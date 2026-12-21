// Run the real host and prepare normally. For render, drive the Worker's
// event interface directly so neither order depends on thread scheduling.
const order = process.argv.splice(2, 1)[0];
process.once("worker", (worker) => {
  const post = worker.postMessage.bind(worker);
  worker.postMessage = (request) => {
    if (request.type === "prepare") return post(request);
    if (request.id !== 3) process.exit(2);
    const error = new Error("private");
    if (order.startsWith("memory")) error.code = "ERR_WORKER_OUT_OF_MEMORY";
    const answer = () => worker.emit("message", { id: request.id, op: "out", out: "中".repeat(150000) });
    const exit = () => worker.emit("exit", 1);
    if (order === "answer-first") answer();
    worker.emit("error", error);
    if (order !== "answer-first" && order !== "memory-only") answer();
    if (order === "error-before-next") {
      // Give the host the next command after the full answer, before exit.
      process.stdin.once("data", () => queueMicrotask(exit));
    } else queueMicrotask(exit);
  };
});
await import("../../src/helper-host.mjs");
