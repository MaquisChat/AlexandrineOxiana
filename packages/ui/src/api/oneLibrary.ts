/**
 * FR-1198: a client for one screen that names, on each request that belongs to the open library, the library the screen
 * was opened for (the header LIBRARY_HEADER, api/client.ts). The service refuses such a request when another library is
 * open, before anything of that one is read or written, so a screen that has not yet heard of a change of library can
 * neither show nor change the other library's project of the same id.
 */
import { ApiClientError, libraryToName, type ApiClient } from "./client";

/**
 * The requests of the open library, by their first path parts. `/jobs/retry` takes a project id and starts work in it.
 * Never `/libraries` itself, an open, close or reconnect, the settings, the tools, the styles or the event stream: they
 * are of this computer, or are how the library changes.
 */
const OF_THE_LIBRARY = ["/projects", "/workspace-tags", "/cite", "/jobs", "/zotero/sync", "/libraries/audit", "/libraries/pending-writes", "/libraries/recovery-warnings", "/libraries/rebuild-index"];
const ofTheLibrary = (path: unknown): boolean => typeof path === "string" && OF_THE_LIBRARY.some((p) => path === p || path.startsWith(`${p}/`));

/** The service's refusal of a request named for another library than the open one. */
const otherLibrary = (err: unknown): boolean => err instanceof ApiClientError && err.code === "LIBRARY_CLOSED" && err.reason === "other-library";

export interface NamingOptions {
  /** The library to name, asked at the moment of each request; undefined (or a text that cannot be sent): none is named. */
  library: () => string | undefined;
  /**
   * Called once for each named request the service refuses because another library is open, with the library that
   * request named; the error is then thrown on unchanged.
   */
  refused?: (named: string) => void;
  /** False: GET requests (file reads included) are left unnamed. */
  reads?: boolean;
}

/**
 * `client` with `request`, `ndjson`, `bytes` and `byteRange` naming the library; everything else of it untouched. They are plain
 * closures (the api modules take them off the client) and call the client they were given, so a wrapper below (the
 * app's note of the projects' kinds, api/projectKinds.ts) still sees every answer. A bad path still throws before
 * anything is sent.
 */
export function namingLibrary(client: ApiClient, o: NamingOptions): ApiClient {
  /** The library this request names, or undefined. */
  const nameFor = (method: string, path: string, given: unknown): string | undefined => {
    if (given !== undefined || !ofTheLibrary(path) || (o.reads === false && method === "GET")) return undefined;
    return libraryToName(o.library());
  };
  const told = (named: string) => (err: unknown): never => {
    if (otherLibrary(err)) o.refused?.(named);
    throw err;
  };
  return {
    ...client,
    // Not async: the client's own synchronous refusal of a bad path passes through.
    request: <T>(...[method, path, opts]: Parameters<ApiClient["request"]>): Promise<T> => {
      const named = nameFor(method, path, opts?.library);
      if (named === undefined) return client.request<T>(method, path, opts);
      return client.request<T>(method, path, { ...opts, library: named }).catch(told(named));
    },
    ndjson: <T>(...[method, path, opts]: Parameters<ApiClient["ndjson"]>): AsyncGenerator<T, void, undefined> => {
      const named = nameFor(method, path, opts?.library);
      if (named === undefined) return client.ndjson<T>(method, path, opts);
      const lines = client.ndjson<T>(method, path, { ...opts, library: named });
      return (async function* () {
        try {
          yield* lines;
        } catch (err) {
          told(named)(err);
        }
      })();
    },
    bytes: (...[path, opts]: Parameters<ApiClient["bytes"]>): Promise<Blob> => {
      const named = nameFor("GET", path, opts?.library);
      if (named === undefined) return client.bytes(path, opts);
      return client.bytes(path, { ...opts, library: named }).catch(told(named));
    },
    // FR-1209: a part of a stored file (the reader's PDF). The client's byteRange is async: a bad path rejects.
    byteRange: (...[path, start, end, opts]: Parameters<ApiClient["byteRange"]>): ReturnType<ApiClient["byteRange"]> => {
      const named = nameFor("GET", path, opts?.library);
      if (named === undefined) return client.byteRange(path, start, end, opts);
      return client.byteRange(path, start, end, { ...opts, library: named }).catch(told(named));
    },
  };
}
