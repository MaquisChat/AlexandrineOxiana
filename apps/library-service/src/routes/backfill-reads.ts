/** The count a screen asks for while a project is open: one read in flight per project and unlock, never an outdated answer when idle. */
import { recordReads, type RecordReads } from "@ao/library";

// The records the walk under way has read, by the project's stop (one project until its lock).
const walks = new WeakMap<AbortSignal, RecordReads>();

/**
 * Runs a count's walk over a project's records. A second count of the same project (the saved pages' beside the
 * earlier comments') that begins while the first walk is under way reads no record again. The records are shared
 * only as long as the walk that began them runs, so no count is older than one walk.
 */
export async function sharedWalk<T>(lock: AbortSignal, walk: (records: RecordReads) => Promise<T>): Promise<T> {
  const under = walks.get(lock);
  if (under) return walk(under);
  const records = recordReads();
  walks.set(lock, records);
  try {
    return await walk(records);
  } finally {
    if (walks.get(lock) === records) walks.delete(lock);
  }
}

/** A record of the project has been changed by a job: the next count reads every record anew. */
export function recordsChanged(lock: AbortSignal): void {
  walks.delete(lock);
}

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
