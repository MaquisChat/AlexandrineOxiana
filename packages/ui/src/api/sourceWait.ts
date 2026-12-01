/**
 * FR-783 (R735): "Stop waiting" for a file whose folder has not answered, built on the client's `request()`:
 *
 *   POST /libraries/source-wait/stop { id } → { stopped: boolean }
 *
 * `stopped` is false when `id` is no longer the wait of the change in hand (it ended meanwhile): nothing was stopped.
 * The wait itself comes as `source.wait` events and `library.state`'s `sourceWait` on GET /events (SourceWaitView).
 */
import type { LibraryFolderView, SourceWaitView } from "@ao/shared";
import type { ApiClient } from "./client";

export type { LibraryFolderView, SourceWaitView };

export interface SourceWaitApi {
  stop(id: string): Promise<{ stopped: boolean }>;
}

export function sourceWaitApi(client: ApiClient): SourceWaitApi {
  return {
    stop: (id) => client.request<{ stopped: boolean }>("POST", "/libraries/source-wait/stop", { body: { id } }),
  };
}

/** The view as the service sends it, checked field by field; anything else is no wait. */
export function sourceWaitOf(data: unknown): SourceWaitView | undefined {
  if (!data || typeof data !== "object") return undefined;
  const d = data as Record<string, unknown>;
  if (typeof d.id !== "string" || typeof d.projectId !== "string" || typeof d.project !== "string" || typeof d.stopping !== "boolean") return undefined;
  if (d.folder !== undefined && typeof d.folder !== "string") return undefined;
  return { id: d.id, projectId: d.projectId, project: d.project, ...(typeof d.folder === "string" && d.folder !== "" ? { folder: d.folder } : {}), stopping: d.stopping };
}

/**
 * FR-786: the library folder's state as the service sends it (`{ lockWaiting: boolean }`); anything else is null.
 * FR-795: with its optional keys `gone`, `otherLibrary`, `projectsKept` (R796), `projectsLocked`, `downloadsStopped`,
 * each kept only when it is exactly true.
 */
export function libraryFolderOf(data: unknown): LibraryFolderView | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (typeof d.lockWaiting !== "boolean") return null;
  return {
    lockWaiting: d.lockWaiting,
    ...(d.gone === true ? { gone: true as const } : {}),
    ...(d.otherLibrary === true ? { otherLibrary: true as const } : {}),
    ...(d.projectsKept === true ? { projectsKept: true as const } : {}),
    ...(d.projectsLocked === true ? { projectsLocked: true as const } : {}),
    ...(d.downloadsStopped === true ? { downloadsStopped: true as const } : {}),
  };
}
