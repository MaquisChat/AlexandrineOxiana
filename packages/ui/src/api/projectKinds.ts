/**
 * FR-795 (third fix round, R802): what the page already knows of its projects' kinds, for the shell's gate on
 * `projectsLocked` (App.tsx). It holds project ids and the `encrypted` flag only, in this page's memory, filled from
 * every answer of the project list (GET /projects) that passes through the app's client: it sends no request of its own.
 * It is emptied when the library closes or another library is opened (a `library.state` saying so, or the app's own
 * open, create, reconnect or close).
 */
import type { ApiClient } from "./client";

/**
 * Per client: the library the record belongs to (the last one whose state was heard), a generation moved on at every
 * change of library, and the kinds (absent: none learned in this library).
 */
interface KindsRecord {
  libraryId?: string;
  generation: number;
  kinds?: Map<string, boolean | null>;
}
const records = new WeakMap<ApiClient, KindsRecord>();
const LIBRARY_CHANGES = new Set(["/libraries", "/libraries/open", "/libraries/reconnect", "/libraries/close"]);

const recordOf = (client: ApiClient): KindsRecord => {
  let r = records.get(client);
  if (!r) records.set(client, (r = { generation: 0 }));
  return r;
};
/** Another library (or none): what was learned goes, and answers to requests sent before now are dropped. */
const changed = (r: KindsRecord, libraryId?: string): void => {
  r.generation++;
  delete r.kinds;
  if (libraryId === undefined) delete r.libraryId;
  else r.libraryId = libraryId;
};

/** The app's client, with every project list it is answered noted in its record. */
export function withProjectKinds(client: ApiClient): ApiClient {
  const noted: ApiClient = {
    ...client,
    // Not async: a bad path still throws before anything is sent, as the client's own request does.
    request: <T>(...args: Parameters<ApiClient["request"]>): Promise<T> => {
      const sentIn = recordOf(noted).generation;
      return client.request<T>(...args).then((answer) => {
        const [method, path] = args;
        const r = recordOf(noted);
        if (method === "POST" && LIBRARY_CHANGES.has(path)) changed(r);
        const list = method === "GET" && path === "/projects" ? (answer as { projects?: unknown } | null)?.projects : undefined;
        // A list asked for before the library last changed may be of the old one: dropped.
        if (Array.isArray(list) && sentIn === r.generation) {
          // A project whose flag is not said is listed as not known (null).
          const kinds = new Map<string, boolean | null>();
          for (const p of list as Array<{ id?: unknown; encrypted?: unknown } | null>) if (typeof p?.id === "string") kinds.set(p.id, typeof p.encrypted === "boolean" ? p.encrypted : null);
          r.kinds = kinds;
        }
        return answer;
      });
    },
  };
  return noted;
}

/**
 * A `library.state` frame: `open: false` empties the record; a library other than the one it belongs to (a record that
 * belongs to none, too: kinds learned before any state are not known to be of this library) starts it afresh.
 */
export function noteLibraryState(client: ApiClient, state: { open?: unknown; libraryId?: unknown }): void {
  const r = recordOf(client);
  if (state.open === false) changed(r);
  else if (typeof state.libraryId !== "string" || r.libraryId === state.libraryId) return;
  else if (r.libraryId !== undefined) changed(r, state.libraryId);
  else {
    // The first library heard of since none was: what was learned before goes. A list still out was asked for in this
    // page's library as it is now (no change of library was heard since): it is kept when it comes.
    delete r.kinds;
    r.libraryId = state.libraryId;
  }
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
