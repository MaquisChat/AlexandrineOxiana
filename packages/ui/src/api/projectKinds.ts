/**
 * FR-795 (third fix round, R802): what the page already knows of its projects' kinds, for the shell's gate on
 * `projectsLocked` (App.tsx). It holds project ids and the `encrypted` flag only, in this page's memory, filled from
 * every answer of the project list (GET /projects) that passes through the app's client: it sends no request of its own.
 * It is emptied when the library closes or another library is opened (a `library.state` saying so, or the app's own
 * open, create, reconnect or close).
 */
import type { ApiClient } from "./client";

const records = new WeakMap<ApiClient, { libraryId?: string; kinds: Map<string, boolean | null> }>();
const LIBRARY_CHANGES = new Set(["/libraries", "/libraries/open", "/libraries/reconnect", "/libraries/close"]);

/** The app's client, with every project list it is answered noted in its record. */
export function withProjectKinds(client: ApiClient): ApiClient {
  const noted: ApiClient = {
    ...client,
    // Not async: a bad path still throws before anything is sent, as the client's own request does.
    request: <T>(...args: Parameters<ApiClient["request"]>): Promise<T> =>
      client.request<T>(...args).then((answer) => {
        const [method, path] = args;
        if (method === "POST" && LIBRARY_CHANGES.has(path)) records.delete(noted);
        const list = method === "GET" && path === "/projects" ? (answer as { projects?: unknown } | null)?.projects : undefined;
        if (Array.isArray(list)) {
          // A project whose flag is not said is listed as not known (null).
          const kinds = new Map<string, boolean | null>();
          for (const p of list as Array<{ id?: unknown; encrypted?: unknown } | null>) if (typeof p?.id === "string") kinds.set(p.id, typeof p.encrypted === "boolean" ? p.encrypted : null);
          records.set(noted, { ...records.get(noted), kinds });
        }
        return answer;
      }),
  };
  return noted;
}

/** A `library.state` frame: `open: false`, or another library than the one the record was filled in, empties it. */
export function noteLibraryState(client: ApiClient, state: { open?: unknown; libraryId?: unknown }): void {
  if (state.open === false) return void records.delete(client);
  if (typeof state.libraryId !== "string") return;
  const r = records.get(client);
  const same = r !== undefined && (r.libraryId ?? state.libraryId) === state.libraryId;
  records.set(client, { libraryId: state.libraryId, kinds: same ? r.kinds : new Map() });
}

/**
 * May this project be encrypted? Its own kind when known; else (not known, or no project named) true unless every
 * project in the record is known to be plain.
 */
export function mayBeEncrypted(client: ApiClient, projectId: string | undefined): boolean {
  const kinds = records.get(client)?.kinds;
  const own = projectId !== undefined ? kinds?.get(projectId) : undefined;
  if (typeof own === "boolean") return own;
  return !kinds || kinds.size === 0 || [...kinds.values()].some((k) => k !== false);
}
