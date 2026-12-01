/**
 * How the service process ends itself (FR-780, R715 ruling 6).
 *
 * A read of a source file that stopped answering and was let go (`abandonedReadsOutstanding`) still holds one of
 * Node's file threads, and `process.exit` does not return while it does: libuv joins its file threads as the process
 * exits (measured: source-stops.test.ts, "probe"). The service would then stay until the desktop shell's forced stop.
 * So when such a read is outstanding the service ends itself by SIGKILL instead, once what it has written on its
 * standard output and error is out. The shell does not tell such an end apart from an exit: it waits for the process
 * to be gone and looks at no exit code or signal (apps/desktop/src-tauri/src/service.rs `stop`, lib.rs `watch_service`).
 * With no such read the service exits with `code`, as before.
 */
import { abandonedReadsOutstanding } from "@ao/library";

/**
 * Ends the process with `code`, or by SIGKILL when an abandoned read is outstanding. `now`: at the forced exit, with
 * nothing left to wait for (not even the output), the SIGKILL is sent at once.
 */
export function endService(code: number, opts: { now?: boolean } = {}): void {
  if (abandonedReadsOutstanding() === 0) {
    process.exit(code);
    return;
  }
  const kill = () => process.kill(process.pid, "SIGKILL");
  if (opts.now) {
    kill();
    return;
  }
  // An empty write's callback runs once everything written before it on that stream has been handed over (or the
  // stream failed); then nothing more is waited for. A stream that never drains is ended by the forced exit's SIGKILL.
  let waiting = 2;
  const drained = () => {
    if (--waiting === 0) kill();
  };
  for (const stream of [process.stdout, process.stderr]) {
    try {
      stream.on("error", () => {}); // a closed pipe (the shell gone) must not throw now: its callback still runs
      stream.write("", () => drained());
    } catch {
      drained();
    }
  }
}
