/**
 * FR-780 (R724 I1): a read of a source file or folder made by an import's SCAN (the folder walk, the reference-manager
 * exports, Calibre, the Zotero desktop library), before the run sees the item. It goes through `abandonable` with the
 * scan's own signal (the cancel and the project's lock): when that aborts while the read has not answered, the scan
 * stops at once, exactly as it stops between two entries (`signal.throwIfAborted()`): the error is the stop's own
 * reason (the cancel's AbortError, the lock's ProjectLockedError). The read itself goes on in its thread and is
 * registered as outstanding until it answers (`noteAbandonedRead`). A scan starts no read once its signal has aborted.
 *
 * Any other rejection of `op` is passed on unchanged (the caller's own handling of a missing or unreadable file).
 *
 * R729 N1: a read whose folder still has an abandoned read outstanding (`sourceFolderOutstanding`) is not issued: it is
 * refused with SourceFolderNotAnsweringError, which every caller passes on, so the run stops the batch with ruling 5's
 * sentence (resumable; never retried item by item). This covers a file linked from OUTSIDE the batch's own folders (a
 * reference manager's attachment anywhere on the Mac), which the run's check of its folders at the start cannot see.
 * A scan whose signal has already aborted is refused with the stop's own reason first.
 */
import { join } from "node:path";
import { SourceAbandonedError, SourceFolderNotAnsweringError, abandonReason, abandonable, sourceFolderOutstanding, type AbandonHooks, type SourceStep } from "../../fs/source-stop.js";

export function scanRead<T>(signal: AbortSignal | undefined, step: SourceStep, path: string, op: () => Promise<T>, hooks?: AbandonHooks<T>): Promise<T> {
  if (!signal?.aborted && sourceFolderOutstanding(path)) return Promise.reject(new SourceFolderNotAnsweringError());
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
