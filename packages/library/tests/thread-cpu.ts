/**
 * A clock for tests that hold a piece of work against a limit (FR-803, FR-931). TEST CODE ONLY.
 *
 * It counts the processor time of the calling thread alone, so that a busy machine does not turn such a test red.
 * Elapsed time also counts what the thread waits for (a free core, the disk), and `process.cpuUsage()` counts every
 * thread of the process (V8's clean-up of memory, a worker). It is for work that runs on the calling thread: what that
 * work hands to another thread or process is not counted. Linux moves this clock on in steps of a few milliseconds, so
 * it says little about work shorter than that.
 */

/** Starts the clock; the function it gives back says how many milliseconds of work (user and system) were done since. */
export function threadCpu(): () => number {
  const start = process.threadCpuUsage();
  return () => {
    const spent = process.threadCpuUsage(start);
    return (spent.user + spent.system) / 1000;
  };
}
