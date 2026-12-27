/**
 * FR-1198 (part 3): what the library route hands the Library page. The page here is a stand-in that keeps what it was
 * given, so each request of the page's `api` (and of the parts that take its client) can be made by itself: every one
 * that belongs to the open library names the library shown; the ones of this computer, and the ways a library changes,
 * name none. A refusal for another library reaches the page that made the request, and only that one.
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { useLayoutEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LIBRARY_CLOSED_TEXT, LIBRARY_HEADER } from "@ao/shared";
import { backgroundApi } from "../api/background";
import { ApiClientError } from "../api/client";
import type { LibraryApi } from "../api/library";
import { navigate } from "../navigation";
import type { LibraryProps } from "../screens/Library";
import { BASE, LIBRARIES, server, serviceError, testClient, url, useMockService } from "../test/service";
import { LibraryRoutes } from "./library";

/** What the route gave the page shown now, and how often each page was asked to leave. */
const page = vi.hoisted(() => ({ props: undefined as unknown, apis: [] as unknown[], left: [] as string[], mounts: 0 }));
vi.mock("../screens/Library", () => ({
  Library: (props: LibraryProps & { leave?: { current: (() => void) | null } }) => {
    page.props = props;
    if (!page.apis.includes(props.api)) page.apis.push(props.api);
    useLayoutEffect(() => {
      page.mounts++;
      const leave = props.leave;
      if (!leave) return;
      leave.current = () => {
        page.left.push(props.current.libraryId);
        props.onClosed?.();
      };
      return () => {
        leave.current = null;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return <h1>{props.current.name}</h1>;
  },
}));

useMockService();
afterEach(() => window.history.replaceState(null, "", "/"));

const A = { libraryId: "lib-1", name: "Thesis library", mode: "read-write" };
const B = { libraryId: "lib-2", name: "Grant 2025", mode: "read-write" };
interface Sent {
  method: string;
  path: string;
  named: string | null;
}
let open: typeof A | undefined;
let sent: Sent[];
/** Every request is answered `{}`, or refused when it names another library than the open one. */
beforeEach(() => {
  open = A;
  sent = [];
  Object.assign(page, { props: undefined, apis: [], left: [], mounts: 0 });
  server.use(
    http.get(url("/tools"), () => serviceError(403, "FORBIDDEN", "The tools are managed from the desktop app.")),
    http.get(url("/libraries"), ({ request }) => {
      sent.push({ method: "GET", path: "/libraries", named: request.headers.get(LIBRARY_HEADER) });
      return HttpResponse.json({ ...LIBRARIES, ...(open ? { current: open } : {}) });
    }),
    http.all(`${BASE}/*`, ({ request }) => {
      const path = new URL(request.url).pathname;
      if (path === "/events") return undefined;
      const named = request.headers.get(LIBRARY_HEADER);
      sent.push({ method: request.method, path, named });
      if (named !== null && named !== open?.libraryId) return HttpResponse.json({ error: { code: "LIBRARY_CLOSED", message: LIBRARY_CLOSED_TEXT, reason: "other-library" } }, { status: 409 });
      if (path === "/libraries/locate") return new HttpResponse('{"done":true}\n', { headers: { "content-type": "application/x-ndjson" } });
      return HttpResponse.json({ pendingWrites: [], transcriptions: [], styles: [], items: [], text: "", total: 0 });
    }),
  );
});

const props = () => page.props as LibraryProps;
async function shown(name = A.name) {
  await screen.findByRole("heading", { level: 1, name });
  return props().api;
}
const quiet = (p: Promise<unknown>) => p.then(() => undefined, () => undefined);
const namedOf = (method: string, path: string) => sent.filter((s) => s.method === method && s.path === path).map((s) => s.named);

describe("the library route's api for the page shown (FR-1198)", () => {
  it("every request of the open library names the library shown; this computer's, and the ways a library changes, name none", async () => {
    render(<LibraryRoutes client={testClient()} />);
    const api = await shown();
    const signal = new AbortController().signal;
    const drain = async (lines: AsyncGenerator<unknown>) => {
      for await (const _ of lines) void _;
    };
    const bg = backgroundApi(api.client);
    /** The request, and whether it names the library. */
    const asks: Array<[string, string, boolean, () => Promise<unknown>]> = [
      ["GET", "/libraries/pending-writes", true, () => api.pendingWrites.list()],
      ["POST", "/libraries/pending-writes/t1/resolve", true, () => api.pendingWrites.resolve("t1", "keep")],
      ["POST", "/libraries/pending-writes/t1/close", true, () => api.pendingWrites.close("t1", "p1")],
      ["POST", "/libraries/recovery-warnings/w1/dismiss", true, () => api.libraries.dismissWarning("w1")],
      ["POST", "/libraries/rebuild-index", true, () => api.libraries.rebuildIndex()],
      ["GET", "/projects", true, () => api.projects.list()],
      ["POST", "/projects", true, () => api.projects.create({ name: "An invented project" } as never)],
      ["POST", "/projects/p1/unlock", true, () => api.projects.unlock("p1", "an invented passphrase")],
      ["POST", "/projects/p1/lock", true, () => api.projects.lock("p1")],
      ["POST", "/projects/p1/recovery-code", true, () => api.projects.newRecoveryCode("p1", { passphrase: "an invented passphrase" } as never)],
      ["GET", "/projects/p1/governance", true, () => api.projects.governance("p1")],
      ["GET", "/projects/p1/collections", true, () => api.collections.list("p1")],
      ["POST", "/projects/p1/collections", true, () => api.collections.create("p1", "An invented collection")],
      ["PATCH", "/projects/p1/collections/c1", true, () => api.collections.update("p1", "c1", { name: "Renamed" })],
      ["DELETE", "/projects/p1/collections/c1", true, () => api.collections.remove("p1", "c1")],
      ["GET", "/projects/p1/tags", true, () => api.tags.list("p1")],
      ["POST", "/projects/p1/tags", true, () => api.tags.create("p1", "an invented tag")],
      ["PATCH", "/projects/p1/tags/t1", true, () => api.tags.rename("p1", "t1", "renamed")],
      ["DELETE", "/projects/p1/tags/t1", true, () => api.tags.remove("p1", "t1")],
      ["PATCH", "/workspace-tags/w1", true, () => api.tags.renameWorkspace("w1", "renamed")],
      ["DELETE", "/workspace-tags/w1", true, () => api.tags.removeWorkspace("w1")],
      ["GET", "/projects/p1/sources/s1/comments", true, () => api.sources.comments("p1", "s1", signal)],
      ["GET", "/projects/p1/page-text", true, () => api.sources.pageTextState("p1", signal)],
      ["POST", "/projects/p1/page-text", true, () => api.sources.makePagesSearchable("p1")],
      ["GET", "/projects/p1/sources", true, () => api.sources.search("p1")],
      ["GET", "/projects/p1/sources/s1", true, () => api.sources.get("p1", "s1")],
      ["PATCH", "/projects/p1/sources/s1", true, () => api.sources.update("p1", "s1", {} as never)],
      ["POST", "/projects/p1/sources/s1/assets/a1/hide-row", true, () => api.sources.hideRow("p1", "s1", "a1")],
      ["POST", "/projects/p1/sources/s1/show-rows", true, () => api.sources.showRows("p1", "s1")],
      ["POST", "/projects/p1/attach", true, () => api.sources.attach("p1", ["/home/r/an invented file.pdf"])],
      ["POST", "/projects/p1/attach/stop", true, () => api.sources.stopAttach("p1", "0123456789abcdef")],
      ["GET", "/jobs", true, () => api.runningTranscriptions()],
      ["GET", "/projects/p1/review", true, () => api.reviewQueue.count("p1")],
      ["PATCH", "/projects/p1/sources/s1/fields", true, () => api.verification.confirmField("p1", "s1", "publisher", "An invented publisher")],
      ["POST", "/projects/p1/sources/s1/recheck", true, () => api.verification.recheckSource("p1", "s1")],
      ["POST", "/projects/p1/recheck", true, () => api.verification.recheckProject("p1")],
      ["GET", "/projects/p1/recheck", true, () => api.verification.recheckState("p1")],
      ["POST", "/jobs/retry", true, () => api.verification.retryJobs("p1", "s1")],
      ["GET", "/projects/p1/sources/s1/assets/a1/content", true, () => api.verification.picture("p1", "s1", "a1")],
      ["GET", "/projects/p1/sources/s1/watch-origin", true, () => api.watchedFolders.origin("p1", "s1")],
      ["POST", "/projects/p1/sources/s1/watch-origin/action", true, () => api.watchedFolders.act("p1", "s1", { watchId: "w", action: "keep-as-it-is" })],
      ["GET", "/zotero/sync", true, () => api.zotero.state()],
      ["POST", "/cite", true, () => api.citations.cite({ projectId: "p1", sourceIds: ["s1"], style: "apa", format: "text" })],
      // The parts that take the page's client (the work lines, "Transcribe everything without a transcript").
      ["GET", "/projects/p1/downloads", true, () => bg.downloads("p1")],
      ["GET", "/projects/p1/untranscribed", true, () => bg.untranscribed("p1")],
      // A stream of lines and a file read through the page's client.
      ["POST", "/projects/p1/an-invented-stream", true, () => drain(api.client.ndjson("POST", "/projects/p1/an-invented-stream"))],
      ["GET", "/projects/p1/an-invented-file", true, () => api.client.bytes("/projects/p1/an-invented-file")],
      // Of this computer, or how the library changes: never named.
      ["GET", "/libraries", false, () => api.libraries.list()],
      ["POST", "/settings/notices/dismiss", false, () => api.libraries.dismissNotice("an-invented-notice" as never)],
      ["POST", "/libraries/open", false, () => api.libraries.open("/an/invented/folder")],
      ["POST", "/libraries", false, () => api.libraries.create("/an/invented/folder", "An invented library")],
      ["GET", "/libraries/suggested-folder", false, () => api.libraries.suggestedFolder()],
      ["POST", "/libraries/folder-room", false, () => api.libraries.folderRoom("/an/invented/folder")],
      ["POST", "/libraries/close", false, () => api.libraries.close()],
      ["POST", "/libraries/reconnect", false, () => api.libraries.reconnect("/an/invented/folder", A.libraryId)],
      ["POST", "/libraries/locate", false, () => drain(api.libraries.locate(A.libraryId))],
      ["GET", "/styles", false, () => api.citations.styles()],
      ["GET", "/settings/background", false, () => bg.settings()],
    ];
    for (const [method, path, named, ask] of asks) {
      sent = [];
      await quiet(ask());
      expect(namedOf(method, path), `${method} ${path}`).toEqual([named ? A.libraryId : null]);
    }
    // Every method of the page's own api (44; the three shared parts aside) has its row above: a new one must be given one.
    const count = (o: object): number => Object.values(o).reduce((n: number, v) => n + (typeof v === "function" ? 1 : v && typeof v === "object" ? count(v as object) : 0), 0);
    const { client: _client, events: _events, verification: _v, watchedFolders: _w, zotero: _z, ...own } = api;
    expect(count(own)).toBe(44);
    // None of them was refused, so the page was never asked to leave.
    expect(page.left).toEqual([]);
  });

  it("the page's api is the same one while one library is shown, whatever else changes; the chooser and the route's own looks name no library", async () => {
    render(<LibraryRoutes client={testClient()} />);
    const api = await shown();
    act(() => navigate("/library?project=p1"));
    act(() => navigate("/library?project=p2"));
    await act(async () => {});
    expect(props().api).toBe(api);
    expect(page.apis).toHaveLength(1);
    expect(page.mounts).toBe(1);
    // "Switch library": its close and the chooser's list are not named.
    open = undefined;
    sent = [];
    act(() => props().onSwitchLibrary?.());
    await screen.findByRole("heading", { name: "Choose a library" });
    await waitFor(() => expect(namedOf("GET", "/libraries").length).toBeGreaterThan(0));
    expect(namedOf("POST", "/libraries/close")).toEqual([null]);
    expect(sent.filter((s) => s.named !== null)).toEqual([]);
  });

  it("a refusal for another library asks the page that made the request to leave; the route looks at the libraries again and shows the open one, whose api names it", async () => {
    render(<LibraryRoutes client={testClient()} />);
    const api: LibraryApi = await shown();
    open = B;
    sent = [];
    const err = await api.collections.remove("p1", "c1").then(() => undefined, (e: unknown) => e);
    expect(err).toBeInstanceOf(ApiClientError);
    expect(err).toMatchObject({ code: "LIBRARY_CLOSED", reason: "other-library" });
    expect(page.left).toEqual([A.libraryId]);
    const apiB = await shown(B.name);
    expect(apiB).not.toBe(api);
    expect(namedOf("GET", "/libraries")).toEqual([null]);
    sent = [];
    await apiB.collections.list("p1");
    expect(namedOf("GET", "/projects/p1/collections")).toEqual([B.libraryId]);
    // A late refusal of the earlier page's request does not make the page shown now leave.
    await quiet(api.tags.remove("p1", "t1"));
    expect(namedOf("DELETE", "/projects/p1/tags/t1")).toEqual([A.libraryId]);
    await act(async () => {});
    expect(page.left).toEqual([A.libraryId]);
    expect(screen.getByRole("heading", { level: 1, name: B.name })).toBeTruthy();
    expect(namedOf("GET", "/libraries")).toEqual([]);
  });

  it("a request that fails for any other reason, or names the open library, asks nobody to leave", async () => {
    server.use(http.delete(url("/projects/:id/collections/:cid"), () => HttpResponse.json({ error: { code: "LIBRARY_CLOSED", message: LIBRARY_CLOSED_TEXT } }, { status: 409 })));
    render(<LibraryRoutes client={testClient()} />);
    const api = await shown();
    const err = await api.collections.remove("p1", "c1").then(() => undefined, (e: unknown) => e);
    expect(err).toMatchObject({ code: "LIBRARY_CLOSED" });
    await act(async () => {});
    expect(page.left).toEqual([]);
    expect(screen.getByRole("heading", { level: 1, name: A.name })).toBeTruthy();
  });
});
