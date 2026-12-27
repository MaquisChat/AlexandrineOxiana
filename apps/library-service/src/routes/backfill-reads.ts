/** The count a screen asks for while a project is open: one read in flight per project and unlock, never an outdated answer when idle. */

export interface CountReads<T> {
  /**
   * The current list, and the job `running` names when the read has ended. Concurrent screens share only an in-flight
   * read. `check` runs after every read (a lock or a close meanwhile throws there).
   */
  current<R>(lock: AbortSignal, scan: () => Promise<T>, check: () => void, running: () => R | null): Promise<{ list: T; running: R | null }>;
  /** Something the list is made of has changed: no later request joins a read begun before. */
  changed(lock: AbortSignal): void;
}

export function countReads<T>(): CountReads<T> {
  // The same stop belongs to one project until lock. A new unlock gets a different stop.
  const reads = new WeakMap<AbortSignal, { scan?: Promise<T> }>();
  return {
    async current(lock, scan, check, running) {
      for (;;) {
        let revision = reads.get(lock);
        if (!revision) {
          revision = {};
          reads.set(lock, revision);
        }
        revision.scan ??= scan();
        const reading = revision.scan;
        let list: T;
        try {
          list = await reading;
        } finally {
          if (revision.scan === reading) delete revision.scan;
          check();
        }
        const job = running();
        // Progress takes precedence while busy. Only retry an outdated count when
        // idle, so a long scan doesn't restart for every item the job processes.
        if (!job && reads.get(lock) !== revision) continue;
        return { list, running: job };
      }
    },
    changed(lock) {
      reads.delete(lock);
    },
  };
}
