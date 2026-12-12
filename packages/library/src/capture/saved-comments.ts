import { isClosed } from "../library.js";
import { pageFolders, projectDataKey, repoLibrary, type Repo } from "../repo/repo.js";
import { readCommentOriginal } from "./comment-original.js";
import { runPageTextJob } from "./page-text.js";

export { COMMENT_MAX_CHARS, parseSavedComments, type SavedComment } from "./comment-original.js";
export const COMMENTS_MAX_SHOWN = 2_000;

type Result = Awaited<ReturnType<typeof readCommentOriginal>> | { unreadable: true };

/** Local originals only. Share the saved-page job lifetime so library close and move cut reads short. */
export async function readSavedComments(repo: Repo, projectId: string, sourceId: string, stop?: AbortSignal): Promise<Result> {
  try {
    const lock = repo.lockStopOf(projectId);
    const lifetime = stop ? AbortSignal.any([stop, lock]) : lock;
    const answer = await runPageTextJob(repo, lifetime, async (signal) => {
      const folders = pageFolders(repo, projectId, sourceId);
      if (!folders) return;
      const original = await readCommentOriginal({
        ...folders, root: repoLibrary(repo).root, projectId, sourceId, key: projectDataKey(repo, projectId), signal,
      });
      if (pageFolders(repo, projectId, sourceId)?.folder !== folders.folder) return;
      return original;
    });
    lifetime.throwIfAborted();
    if (isClosed(repoLibrary(repo)) || !repo.isUnlocked(projectId)) throw Error();
    return answer;
  } catch {
    return { unreadable: true };
  }
}
