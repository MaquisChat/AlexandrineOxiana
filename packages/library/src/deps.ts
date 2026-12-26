export interface Deps {
  clock: () => Date;
  deviceId: string;
  hostname: string;
  pid: number;
  isPidAlive: (pid: number) => boolean;
  appConfigDir: string;
  /** Heartbeat timer; defaults to the global setInterval (unref'd). */
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
  /** Wait after writing a lock before re-reading it (default 1500 ms). */
  settleMs?: number;
  /** A clock that only goes forward, in ms (default `performance.now`); FR-1151. */
  monotonic?: () => number;
  /** FR-1151: how long a whole check of the lock waits for the drive's answers (default 30 s). */
  lockAnswerMs?: number;
}
