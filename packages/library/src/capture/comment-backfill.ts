/** One video saved before comments were searchable: the explicit opt-in that lets the search read its saved comments. */
import { sourceClock } from "../fs/source-stop.js";
import { commentsIndexed, type IndexHandle } from "../index/db.js";
import { isLockedRefusal } from "../repo/errors.js";
import type { Asset, Source } from "@ao/core";
import { commentsToMarkOf, pageFolders, projectDataKey, projectEncrypted, repoLibrary, rereadMarkedComments, type Repo } from "../repo/repo.js";
import { COMMENTS_MAX_BYTES, markableComments, readCommentsToMark, videoDownloaderOwn } from "./comment-original.js";
import { runPageTextJob } from "./page-text.js";
import { recordOnce, type RecordReads } from "./page-text-backfill.js";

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

/** The earlier videos of a project: those a press can make searchable, and those no press can help. Source ids. */
export interface EarlierComments {
  pending: string[];
  beyondHelp: string[];
}

/** An empty list as the downloader writes it. */
const EMPTY_LIST_BYTES = 2;

/**
 * Where one source belongs in the list, from its record alone; undefined when it is no such video or needs nothing.
 * A comments file is opened only for a marked one whose words the index lacks, and only when `indexSettled`.
 */
export async function earlierCommentsOf(
  repo: Repo, index: IndexHandle | undefined, projectId: string, sourceId: string, indexSettled: boolean | (() => boolean), signal: AbortSignal,
  record: () => Promise<{ source: Source; assets: Asset[] }>,
): Promise<keyof EarlierComments | undefined> {
  let sf: { source: Source; assets: Asset[] };
  try {
    sf = await record();
  } catch (err) {
    signal.throwIfAborted();
    if (isLockedRefusal(err)) throw err;
    return;
  }
  signal.throwIfAborted();
  let entry: Asset | undefined;
  try {
    entry = markableComments(sf, projectId, projectEncrypted(repo, projectId));
  } catch {
    // Two comments files of one capture time: no reader takes either.
    return videoDownloaderOwn(sf.source, projectId) ? "beyondHelp" : undefined;
  }
  if (!entry) return;
  if (entry.bytes > COMMENTS_MAX_BYTES) return "beyondHelp";
  if (entry.bytes <= EMPTY_LIST_BYTES) return;
  if (!entry.commentsSearchable) return "pending";
  // Asked for each video, before and after the index answers: a rebuild or a load that began during the walk makes
  // "no words" say nothing.
  const settled = () => (typeof indexSettled === "function" ? indexSettled() : indexSettled);
  if (!index || !settled()) return;
  // A marked video whose words the index lost. Whether the index cannot be asked is not for a press to mend.
  const held = await index.withLiveDb((db) => commentsIndexed(db, sourceId)).catch(() => true);
  signal.throwIfAborted();
  if (held || !settled()) return;
  const read = await checkedRead(repo, projectId, sourceId, signal);
  signal.throwIfAborted();
  if (read?.hasText && read.asset.id === entry.id && read.asset.sha256 === entry.sha256 && read.asset.path === entry.path) return "pending";
}

/** Package-internal. The list from what one walk of the project found, in the order of the sources' folders. */
export function earlierCommentsList(found: Array<{ id: string; folder: string; group: keyof EarlierComments }>): EarlierComments {
  const out: EarlierComments = { pending: [], beyondHelp: [] };
  for (const f of [...found].sort((a, b) => a.folder.localeCompare(b.folder))) out[f.group].push(f.id);
  return out;
}

/**
 * Which videos of the project were saved before comments were searchable and still wait for the opt-in (`pending`), and
 * which no opt-in can help (`beyondHelp`: a file over the size limit, or two files of one capture time). It writes
 * nothing. `indexSettled`: the index is not being rebuilt, does not wait for a rebuild and is not being filled after an
 * unlock; only then, and with an index (a read-only library has none), do a marked video's missing words count. A
 * function is asked again for every marked video, so a rebuild that begins during a long walk is seen.
 * A lock ends it as locked. Shares the saved-page job lifetime. `records`: shared with the saved pages' count made at
 * the same time, so that each record is read once.
 */
export function earlierComments(
  repo: Repo, index: IndexHandle | undefined, projectId: string, indexSettled: boolean | (() => boolean), stop?: AbortSignal, records?: RecordReads,
): Promise<EarlierComments> {
  const lock = repo.lockStopOf(projectId);
  return runPageTextJob(repo, stop ? AbortSignal.any([lock, stop]) : lock, async (signal) => {
    const found: Array<{ id: string; folder: string; group: keyof EarlierComments }> = [];
    for (const id of repo.listSourceIds(projectId)) {
      const group = await earlierCommentsOf(repo, index, projectId, id, indexSettled, signal, () => recordOnce(repo, projectId, id, records));
      signal.throwIfAborted();
      const folder = pageFolders(repo, projectId, id)?.folder;
      if (group && folder) found.push({ id, folder, group });
    }
    return earlierCommentsList(found);
  });
}
