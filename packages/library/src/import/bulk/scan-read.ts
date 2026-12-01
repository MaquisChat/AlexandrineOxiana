/**
 * FR-780 (R724 I1): a read of a source file or folder made by an import's SCAN (the folder walk, the reference-manager
 * exports, Calibre, the Zotero desktop library), before the run sees the item. It goes through `abandonable` with the
 * scan's own signal (the cancel and the project's lock): when that aborts while the read has not answered, the scan
 * stops at once, exactly as it stops between two entries (`signal.throwIfAborted()`): the error is the stop's own
 * reason (the cancel's AbortError, the lock's ProjectLockedError). The read itself goes on in its thread and is
 * registered as outstanding until it answers (`noteAbandonedRead`). A scan starts no read once its signal has aborted.
 *
 * Any other rejection of `op` is passed on unchanged (the caller's own handling of a missing or unreadable file).
 */
import { join } from "node:path";
import { SourceAbandonedError, abandonReason, abandonable, type AbandonHooks, type SourceStep } from "../../fs/source-stop.js";

export function scanRead<T>(signal: AbortSignal | undefined, step: SourceStep, path: string, op: () => Promise<T>, hooks?: AbandonHooks<T>): Promise<T> {
  return abandonable(signal, step, path, op, hooks).catch((err: unknown) => {
    throw err instanceof SourceAbandonedError ? abandonReason(err) : err;
  });
}

/**
 * The path under which the listing of `dir` (its `readdir`) is seen at the seam and registered when it is given up: an
 * entry IN the folder, so that the folder itself counts as having an outstanding read (`sourceFolderOutstanding`,
 * `sourceReadsOutstandingUnder` of the folder). Never opened.
 */
export const folderListing = (dir: string): string => join(dir, "*");
