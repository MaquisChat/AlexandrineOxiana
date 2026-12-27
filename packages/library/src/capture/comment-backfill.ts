/** One video saved before comments were searchable: the explicit opt-in that lets the search read its saved comments. */
import { sourceClock } from "../fs/source-stop.js";
import { commentsIndexed, type IndexHandle } from "../index/db.js";
import { isLockedRefusal } from "../repo/errors.js";
import { commentsToMarkOf, pageFolders, projectDataKey, repoLibrary, rereadMarkedComments, type Repo } from "../repo/repo.js";
import { readCommentsToMark } from "./comment-original.js";
import { runPageTextJob } from "./page-text.js";

/** "searchable": the index holds its words, or the file has none. "gone": the record names no such comments any more. */
export type CommentsBackfillOne = "searchable" | "not-searchable" | "gone";

/** How long the checked read of one comments file may take before it is given up. */
export const COMMENTS_READ_MS = 60_000;

/** The viewer's own verified read, whatever the marker says, given up after COMMENTS_READ_MS. Anything wrong: undefined. */
async function checkedRead(repo: Repo, projectId: string, sourceId: string, signal: AbortSignal) {
  const folders = pageFolders(repo, projectId, sourceId);
  if (!folders) return;
  const limit = new AbortController();
  const clock = sourceClock();
  const timer = clock.setTimeout(() => limit.abort(), COMMENTS_READ_MS);
  try {
    return await readCommentsToMark({
      ...folders, root: repoLibrary(repo).root, projectId, sourceId, key: projectDataKey(repo, projectId),
      signal: AbortSignal.any([signal, limit.signal]),
    });
  } catch (err) {
    signal.throwIfAborted();
    if (isLockedRefusal(err)) throw err;
    return undefined;
  } finally {
    clock.clearTimeout(timer);
  }
}

async function one(repo: Repo, index: IndexHandle, projectId: string, sourceId: string, signal: AbortSignal): Promise<CommentsBackfillOne> {
  // The record decides first whether this is such a video at all, before any file is opened.
  const entry = await commentsToMarkOf(repo, projectId, sourceId);
  signal.throwIfAborted();
  if (entry === "gone") return "gone";
  if (entry === "unreadable") return "not-searchable";
  const read = await checkedRead(repo, projectId, sourceId, signal);
  signal.throwIfAborted();
  if (!read || read.asset.id !== entry.id || read.asset.sha256 !== entry.sha256 || read.asset.path !== entry.path) return "not-searchable";
  const done = entry.commentsSearchable
    ? await rereadMarkedComments(repo, projectId, sourceId, signal)
    : await repo.markCommentsSearchable(projectId, sourceId, { id: entry.id, sha256: entry.sha256, path: entry.path, seen: read.seen, signal });
  // A lock that came while the index read the record: the call ends as locked, not as a video the search cannot take.
  signal.throwIfAborted();
  if (done === "gone") return "gone";
  if (done === "unreadable") return "not-searchable";
  if (!read.hasText) return "searchable";
  // The index's own reading of the file gives up after 15 seconds and keeps its errors to itself: only its answer counts.
  const held = await index.withLiveDb((db) => commentsIndexed(db, sourceId)).catch(() => false);
  return held ? "searchable" : "not-searchable";
}

/**
 * Makes the saved comments of one earlier video searchable: a verified read of the comments file, one governed and
 * audited change of the video's record (none when it is marked already: the index then reads it again), and the
 * index's answer whether it holds the words. The file is never rewritten. A refusal by the project's rules and a lock
 * are thrown as they are. Shares the saved-page job lifetime, so a close or a move of the library ends it.
 */
export function makeCommentsSearchable(repo: Repo, index: IndexHandle, projectId: string, sourceId: string, stop?: AbortSignal): Promise<CommentsBackfillOne> {
  const lock = repo.lockStopOf(projectId);
  return runPageTextJob(repo, stop ? AbortSignal.any([lock, stop]) : lock, (signal) => one(repo, index, projectId, sourceId, signal));
}
