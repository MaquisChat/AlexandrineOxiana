/**
 * The clock of thread-cpu.ts (FR-803, FR-931): the calling thread's own work counts; the time it waits, and the work
 * another thread does meanwhile, do not. Nothing here depends on how fast or how busy the machine is.
 */
import { Worker } from "node:worker_threads";
import { describe, expect, it } from "vitest";
import { threadCpu } from "./thread-cpu.js";

describe("threadCpu: the calling thread's own processor time", () => {
  it("counts neither the time the thread waits nor another thread's work meanwhile", async () => {
    // The other thread works for 700 ms of its own processor time while this one only sleeps until it is done.
    const turn = new Int32Array(new SharedArrayBuffer(4));
    const other = new Worker(
      `const { workerData: turn } = require("node:worker_threads");
       Atomics.wait(turn, 0, 0); // until the test's clocks have started
       const from = process.threadCpuUsage();
       const worked = () => { const d = process.threadCpuUsage(from); return (d.user + d.system) / 1000; };
       while (worked() < 700) { /* work */ }
       Atomics.store(turn, 0, 2);
       Atomics.notify(turn, 0);`,
      { eval: true, workerData: turn },
    );
    try {
      const started = performance.now();
      const everyThread = process.cpuUsage();
      const own = threadCpu();
      Atomics.store(turn, 0, 1);
      Atomics.notify(turn, 0);
      const woken = Atomics.wait(turn, 0, 1, 60_000);
      const ownMs = own();
      const all = process.cpuUsage(everyThread);
      const elapsed = performance.now() - started;
      expect(woken, "the other thread ended its work").not.toBe("timed-out");
      // The two clocks the tests used before both count those 700 ms: over limits of 300 and 600 ms with no work done here.
      expect(elapsed).toBeGreaterThanOrEqual(650);
      expect((all.user + all.system) / 1000).toBeGreaterThanOrEqual(650);
      expect(ownMs).toBeLessThan(100);
    } finally {
      await other.terminate();
    }
  }, 90_000);

  it("counts the thread's own work, in milliseconds", () => {
    const own = threadCpu();
    const from = process.threadCpuUsage();
    let d = process.threadCpuUsage(from);
    while (d.user + d.system < 200_000) d = process.threadCpuUsage(from); // 200 ms of work, whatever else runs
    const ownMs = own();
    expect(ownMs).toBeGreaterThanOrEqual(200);
    expect(ownMs).toBeLessThan(1_000);
  });
});
