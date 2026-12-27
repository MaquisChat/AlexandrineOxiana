/**
 * Names of work folders in use by this process (`capture-<id>`, `worker-<id>`, `batch-<id>`, `batch-dry-<id>`,
 * `find-<id>`), in `<Library>/.tmp` and, for the working copies of encrypted projects, in the private folder of this
 * computer (working-copies.ts, decision 38 b): no two folders in use have the same name. Sweeps (repository open, worker
 * client resume) remove other such folders as leftovers.
 */
import { lstatSync, rmSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

export const activeTemp = new Set<string>();

/**
 * FR-826 (decision 38 b): a work folder of this process is not there any more while its work still runs (the system
 * cleared the temporary place under a paused import, say). The work's own condition, never one item's: it stops as for
 * any file that was not found (`ENOENT`) and is taken up again in a new folder. Its words name no place.
 */
export class WorkFolderGoneError extends Error {
  override name = "WorkFolderGoneError";
  readonly code = "ENOENT";
  constructor() {
    // No words of its own: a run tells it by its code (the note of a file that was not found), and a trial scan never
    // lets it out (`goneInTrialScan`), so nothing here can be shown as it is.
    super("");
  }
}

/**
 * FR-826: a TRIAL scan (`dryRun`) whose work folder is not there any more answers as it did before the folder moved out
 * of the library: the source's own existing line in the summary (an archive that could not be read, a database that is
 * missing or damaged), an entry passed over; never this error, for which no place that shows a trial scan's failure has
 * words. Whether `err` is that case for the scan context `ctx`.
 */
export function goneInTrialScan(ctx: { dryRun?: boolean } | undefined, err: unknown): boolean {
  return ctx?.dryRun === true && err instanceof WorkFolderGoneError;
}

/**
 * FR-825 (R852): names of work folders a lock removed whose place an EMPTY FILE holds, because something may still write
 * there (a media worker job that has not said it stopped, an archive unpacking that has not answered). Process-wide, as
 * `activeTemp`: every sweep skips them, for every project, until whoever waits for that writer removes the empty file
 * and the name (`releasePlace`). When the process ends the set goes with it; the next start's sweep removes a leftover
 * empty file (it holds nothing).
 */
export const heldTemp = new Set<string>();

/**
 * A work folder left by interrupted work, never resumed from: link captures (`capture-*`), worker
 * jobs (`worker-*`), Bulk Import's unpacked archives (`batch-*`; a resumed batch unpacks again; `batch-dry-*` is the
 * dry scan's folder, whose place a lock holds as it holds a run's, FR-831) and free-copy downloads (`find-*`; Find and
 * acquire, F10: a download is never resumed). Never one in use, nor one whose place is held.
 */
export function isStaleWorkDir(name: string): boolean {
  return (name.startsWith("capture-") || name.startsWith("worker-") || name.startsWith("batch-") || name.startsWith("find-")) && !activeTemp.has(name) && !heldTemp.has(name);
}

/**
 * FR-825: at the lock (inside `lockProject`: the lock stop's abort runs its listeners synchronously), a work folder is
 * removed and an empty file takes its place, so that nothing a late writer still writes there (it may make the folders
 * again, `mkdir -p`) lands there, under the library's folder or, FR-826, in the app's private folder; its name is held (`heldTemp`). Synchronous on purpose: when
 * `lockProject` has returned, nothing of the folder is left in the clear.
 *
 * FR-1014: a file call of another thread of this process may put a file into the folder in the very moment of its removal,
 * which then fails on a folder that is no longer empty. While the place is still taken it is therefore tried again, a few
 * times and with no wait: such a call is a single one, and is over by the next try.
 */
export function holdPlace(path: string): void {
  heldTemp.add(basename(path));
  for (let tries = 0; tries < HOLD_TRIES; tries++) {
    try {
      rmSync(path, { recursive: true, force: true });
    } catch {
      // (on Windows a file a writer holds open cannot be removed: see the report of FR-825)
    }
    try {
      writeFileSync(path, "", { flag: "wx", mode: 0o600 });
      return;
    } catch (err) {
      // Another reason than a place still taken (there is no folder above it): nothing more can be done here.
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") return;
    }
  }
}
const HOLD_TRIES = 10;

/**
 * FR-825: the writer a held place waited for has stopped: the empty file is removed (a folder in its place, which only
 * a failed removal leaves, too) and the name is no longer held. A folder that work of this process holds again by now
 * (`activeTemp`: a resumed run under the same name) is left to it.
 */
export function releasePlace(path: string): void {
  const name = basename(path);
  if (!activeTemp.has(name)) {
    try {
      if (lstatSync(path, { throwIfNoEntry: false }) !== undefined) rmSync(path, { recursive: true, force: true });
    } catch {
      // left for the next sweep (the name is no longer held)
    }
  }
  heldTemp.delete(name);
}
