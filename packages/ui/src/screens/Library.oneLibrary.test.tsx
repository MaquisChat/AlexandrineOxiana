/**
 * FR-1198 (part 3): the Library page names, on every library request, the library it shows. The mocked service refuses
 * a request that names another library than the one it has open, as the real one does before the request's handler
 * runs (409 LIBRARY_CLOSED, reason `other-library`); the page then leaves its library the way it does when the service
 * says it closed, and the route shows the library that is open. A state of the event stream that names another library
 * has the same effect at once. Invented names throughout.
 */
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse, type RequestHandler } from "msw";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { LIBRARY_CLOSED_TEXT, LIBRARY_HEADER } from "@ao/shared";
import { LibraryRoutes } from "../routes/library";
import { BASE, LIBRARIES, libraryHandlers, server, serviceError, SOURCE_FILE, testApi, testClient, url, useMockService } from "../test/service";
import { clearPendingFind, hasPendingFind, setPendingFind } from "../reader/readerHandoff";
import { Library } from "./Library";
import { clearLostCreates, useLostCreates } from "./lostCreates";

useMockService();
// The open library asks for the tools catalogue (the first-use question); outside the desktop app it is refused.
beforeEach(() => server.use(http.get(url("/tools"), () => serviceError(403, "FORBIDDEN", "The tools are managed from the desktop app."))));
afterEach(() => {
  clearLostCreates();
  window.history.replaceState(null, "", "/");
});

const A = { libraryId: "lib-1", name: "Thesis library", mode: "read-write" };
const B = { libraryId: "lib-2", name: "Grant 2025", mode: "read-write" };
/** What each library holds: the same ids, other names. */
const IN_A = { project: "Tide-line study in A", sealed: "Sealed study in A", collection: "Shoreline notes of A", tag: "tide tag of A", workspaceTag: "method tag of A", source: "A report held by A" };
const IN_B = { project: "Tide-line study in B", sealed: "Sealed study in B", collection: "Shoreline notes of B", tag: "tide tag of B", workspaceTag: "method tag of B", source: "A report held by B" };
const CODE = "ABCD-EFGH-JKLM-NPQR-STUV-WXYZ-2345-6789";
const PASS = "correct horse battery";

type User = ReturnType<typeof userEvent.setup>;
interface Sent {
  method: string;
  path: string;
  /** The library the request named, or null. */
  named: string | null;
  refused: boolean;
}

/**
 * The service with library A open. `serve(B)` puts library B behind it without a word on the streams already open (a
 * stream opened afterwards states the library open then, as the real service does at every opening). `sent`: every
 * request as the service received it; `reached`: the changes that got to a handler (a refused one never does).
 * `firstSealed`: the encrypted project comes first (and is unlocked), for "New recovery code…".
 */
function service(o: { firstSealed?: boolean; extra?: RequestHandler[] } = {}) {
  let open: string | undefined = A.libraryId;
  const sent: Sent[] = [];
  const reached: string[] = [];
  const enc = new TextEncoder();
  const streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const ctl = { projectsFail: false, afterProjects: undefined as undefined | (() => void), holdRefusals: undefined as undefined | Promise<void> };
  const lib = () => (open === B.libraryId ? B : A);
  const holds = () => (lib() === B ? IN_B : IN_A);
  const stateOf = (l: typeof A) => ({ open: true, ...l, integrityWarnings: [], projectWarnings: {} });
  const frame = (type: string, data: unknown) => enc.encode(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  const say = (type: string, data: unknown) => {
    for (const c of streams) {
      try {
        c.enqueue(frame(type, data));
      } catch {
        streams.delete(c);
      }
    }
  };
  const change = (what: string) => () => {
    reached.push(what);
    return HttpResponse.json({});
  };
  const door = http.all(`${BASE}/*`, async ({ request }) => {
    const named = request.headers.get(LIBRARY_HEADER);
    const refused = named !== null && named !== open;
    sent.push({ method: request.method, path: new URL(request.url).pathname, named, refused });
    if (!refused) return undefined;
    await ctl.holdRefusals;
    return HttpResponse.json({ error: { code: "LIBRARY_CLOSED", message: LIBRARY_CLOSED_TEXT, reason: "other-library" } }, { status: 409 });
  });
  const projects = () => {
    const plain = { id: "p1", name: holds().project, folder: "Tide-line study", encrypted: false, unlocked: true, profiles: [] };
    const sealed = { id: "p2", name: holds().sealed, folder: "Sealed study", encrypted: true, unlocked: o.firstSealed === true, profiles: [] };
    return o.firstSealed ? [sealed, plain] : [plain, sealed];
  };
  server.use(
    door,
    ...(o.extra ?? []),
    http.get(url("/libraries"), () => HttpResponse.json({ ...LIBRARIES, ...(open ? { current: lib() } : {}) })),
    http.post(url("/libraries/close"), () => {
      open = undefined;
      return HttpResponse.json({ closed: true });
    }),
    http.get(url("/projects"), () => {
      if (ctl.projectsFail) return HttpResponse.error();
      const answer = HttpResponse.json({ projects: projects() });
      ctl.afterProjects?.();
      return answer;
    }),
    http.get(url("/projects/:id/collections"), () => HttpResponse.json({ collections: [{ id: "c1", projectId: "p1", name: holds().collection }] })),
    http.get(url("/projects/:id/tags"), () => HttpResponse.json({ tags: [{ id: "t1", scope: "p1", name: holds().tag }], workspaceTags: [{ id: "w1", scope: "workspace", name: holds().workspaceTag }] })),
    http.get(url("/projects/:id/sources"), () =>
      HttpResponse.json({ total: 1, items: [{ id: "s1", projectId: "p1", type: "report", title: holds().source, creatorsText: "", folder: "Tide-line study/Sources/s1", needsReview: false, locked: false }] }),
    ),
    http.get(url("/projects/:id/sources/:sid"), () =>
      HttpResponse.json({ ...SOURCE_FILE, source: { ...SOURCE_FILE.source, title: { variants: [{ lang: "en", kind: "original", value: holds().source }] } } }),
    ),
    http.get(url("/projects/:id/sources/:sid/watch-origin"), () => HttpResponse.json({ origins: [] })),
    http.get(url("/zotero/sync"), () => HttpResponse.json({ links: [] })),
    http.delete(url("/projects/:id/collections/:cid"), change("delete a collection")),
    http.delete(url("/projects/:id/tags/:tid"), change("delete a tag")),
    http.delete(url("/workspace-tags/:tid"), change("delete a workspace tag")),
    http.post(url("/projects/:id/attach"), () => {
      reached.push("attach");
      return HttpResponse.json({ items: [] });
    }),
    http.post(url("/projects/:id/unlock"), change("unlock")),
    http.patch(url("/projects/:id/sources/:sid"), () => {
      reached.push("a changed field");
      return HttpResponse.json(SOURCE_FILE);
    }),
    http.post(url("/projects"), change("a new project")),
    http.post(url("/projects/:id/recovery-code"), () => {
      reached.push("a new recovery code");
      return HttpResponse.json({ recoveryCode: CODE });
    }),
    http.get(url("/events"), ({ request }) => {
      let mine: ReadableStreamDefaultController<Uint8Array>;
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          mine = c;
          streams.add(c);
          if (open) c.enqueue(frame("library.state", stateOf(lib())));
        },
        cancel() {
          streams.delete(mine);
        },
      });
      request.signal.addEventListener("abort", () => streams.delete(mine));
      return new HttpResponse(stream, { headers: { "content-type": "text/event-stream" } });
    }),
    ...libraryHandlers(),
  );
  return {
    sent,
    reached,
    ctl,
    serve: (l: typeof A) => {
      open = l.libraryId;
    },
    say: (type: string, data: unknown) => act(() => say(type, data)),
    stateOf,
    /** Ends every open stream; the page opens its own again by itself. */
    drop: () => {
      for (const c of [...streams]) {
        streams.delete(c);
        try {
          c.close();
        } catch {
          // already closed
        }
      }
    },
    of: (method: string, path: string) => sent.filter((s) => s.method === method && s.path === path),
    looks: () => sent.filter((s) => s.method === "GET" && s.path === "/libraries").length,
  };
}

/** Library A's page, its lists read. */
async function shown(o: Parameters<typeof service>[0] = {}) {
  // The address of an earlier test's page (its selected project) is not this one's.
  window.history.replaceState(null, "", "/");
  const svc = service(o);
  const user = userEvent.setup();
  render(<LibraryRoutes client={testClient()} />);
  await screen.findByRole("heading", { level: 1, name: A.name });
  await screen.findByRole("button", { name: IN_A.project });
  if (!o.firstSealed) await screen.findByRole("button", { name: IN_A.source });
  // The stream's first state (library A) has arrived.
  await waitFor(() => expect(svc.of("GET", "/events").length).toBeGreaterThan(0));
  await act(async () => {});
  return { svc, user };
}

/** Library B's page is shown and nothing of library A is left on screen. */
async function onlyB() {
  await screen.findByRole("heading", { level: 1, name: B.name });
  await screen.findByRole("button", { name: IN_B.project });
  const text = document.body.textContent ?? "";
  for (const word of [A.name, ...Object.values(IN_A)]) expect(text).not.toContain(word);
}

function drop(zone: HTMLElement, paths: string[]) {
  const uriList = paths.map((p) => `file://${p.split("/").map(encodeURIComponent).join("/")}`).join("\r\n");
  fireEvent.drop(zone, { dataTransfer: { types: ["text/uri-list"], getData: (t: string) => (t === "text/uri-list" ? uriList : ""), files: [] } });
}

describe("Library page — a request names the library on screen (FR-1198)", () => {
  it("deleting a collection after another library took the open one's place unheard: named for the library on screen, refused, nothing deleted there; the libraries are asked once and the open one's page is shown", async () => {
    const { svc, user } = await shown();
    await user.click(await screen.findByRole("treeitem", { name: IN_A.collection }));
    await user.click(screen.getByRole("button", { name: `Delete collection ${IN_A.collection}` }));
    svc.serve(B);
    const looks = svc.looks();
    await user.click(within(screen.getByRole("group", { name: `Delete collection ${IN_A.collection}?` })).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(svc.of("DELETE", "/projects/p1/collections/c1")).toEqual([{ method: "DELETE", path: "/projects/p1/collections/c1", named: A.libraryId, refused: true }]));
    await onlyB();
    expect(await screen.findByRole("treeitem", { name: IN_B.collection })).toBeTruthy();
    expect(svc.reached).toEqual([]);
    expect(svc.looks()).toBe(looks + 1);
    // The open library's page names its own library.
    await waitFor(() => expect(svc.of("GET", "/projects/p1/collections").at(-1)).toEqual({ method: "GET", path: "/projects/p1/collections", named: B.libraryId, refused: false }));
  });

  const presses: Array<{ what: string; method: string; path: string; firstSealed?: true; press: (user: User, serve: () => void) => Promise<void> }> = [
    {
      what: "deleting a tag",
      method: "DELETE",
      path: "/projects/p1/tags/t1",
      press: async (user, serve) => {
        await user.click(await screen.findByRole("button", { name: `Delete tag ${IN_A.tag}` }));
        serve();
        await user.click(within(screen.getByRole("group", { name: `Delete tag ${IN_A.tag}?` })).getByRole("button", { name: "Delete" }));
      },
    },
    {
      what: "deleting a workspace tag",
      method: "DELETE",
      path: "/workspace-tags/w1",
      press: async (user, serve) => {
        await user.click(await screen.findByRole("button", { name: `Delete workspace tag ${IN_A.workspaceTag}` }));
        serve();
        await user.click(within(screen.getByRole("group", { name: `Delete workspace tag ${IN_A.workspaceTag}?` })).getByRole("button", { name: "Delete" }));
      },
    },
    {
      what: "dropped files",
      method: "POST",
      path: "/projects/p1/attach",
      press: async (_user, serve) => {
        const zone = await screen.findByLabelText(`Attach files to ${IN_A.project}`);
        serve();
        drop(zone, ["/home/r/an invented private file.pdf"]);
      },
    },
    {
      what: "an unlock",
      method: "POST",
      path: "/projects/p2/unlock",
      press: async (user, serve) => {
        await user.click(await screen.findByRole("button", { name: new RegExp(IN_A.sealed) }));
        await user.type(await screen.findByLabelText("Passphrase or recovery code"), PASS);
        serve();
        await user.click(screen.getByRole("button", { name: "Unlock" }));
      },
    },
    {
      what: "a source's changed field",
      method: "PATCH",
      path: "/projects/p1/sources/s1",
      press: async (user, serve) => {
        await user.click(await screen.findByRole("button", { name: IN_A.source }));
        await user.click(await screen.findByRole("button", { name: "Edit details" }));
        const publisher = screen.getByLabelText("Publisher");
        await user.clear(publisher);
        await user.type(publisher, "An invented publisher");
        serve();
        await user.click(screen.getByRole("button", { name: "Save" }));
      },
    },
  ];
  it.each(presses)("$what, pressed after the change of library: named for the library on screen and refused; the open library's page is shown", async (p) => {
    const { svc, user } = await shown();
    const looks = svc.looks();
    await p.press(user, () => svc.serve(B));
    await waitFor(() => expect(svc.of(p.method, p.path)).toEqual([{ method: p.method, path: p.path, named: A.libraryId, refused: true }]));
    await onlyB();
    expect(svc.reached).toEqual([]);
    expect(svc.looks()).toBe(looks + 1);
  });

  it("the event stream, opened again after the change, states the other library: the page changes over at once, before any press", async () => {
    const { svc } = await shown();
    const looks = svc.looks();
    const streams = svc.of("GET", "/events").length;
    svc.serve(B);
    svc.drop();
    await waitFor(() => expect(svc.of("GET", "/events").length).toBeGreaterThan(streams), { timeout: 10_000 });
    await onlyB();
    expect(svc.looks()).toBe(looks + 1);
    // What the earlier page asked as the stream opened again was asked in its own library's name, and refused.
    expect(svc.sent.filter((s) => s.named === A.libraryId && s.method !== "GET")).toEqual([]);
    expect(svc.reached).toEqual([]);
  }, 20_000);

  it("a state of the other library on the open stream: the page takes over nothing of it and changes over", async () => {
    const { svc } = await shown();
    const looks = svc.looks();
    svc.serve(B);
    svc.say("library.state", { ...svc.stateOf(B), mode: "read-only", readOnlyReason: "locked", lockedBy: "an-invented-host" });
    await onlyB();
    expect(svc.looks()).toBe(looks + 1);
    expect(svc.sent.filter((s) => s.refused)).toEqual([]);
  });

  it("three reads refused together: the page leaves once and the libraries are asked once", async () => {
    const { svc } = await shown();
    const looks = svc.looks();
    svc.serve(B);
    // A finished index rebuild makes the page read its collections, tags, sources and the queue's count again.
    svc.say("job.progress", { kind: "index", done: 1, total: 1 });
    await onlyB();
    expect(svc.sent.filter((s) => s.refused).length).toBeGreaterThanOrEqual(3);
    expect(svc.sent.filter((s) => s.refused).every((s) => s.named === A.libraryId)).toBe(true);
    // Late refusals of the earlier page change nothing more.
    await new Promise((r) => setTimeout(r, 300));
    expect(svc.looks()).toBe(looks + 1);
    await onlyB();
  });

  it("a state without a library's id, and one with this library's id: the page stays, with what was typed", async () => {
    const { svc, user } = await shown();
    const looks = svc.looks();
    await user.click(await screen.findByRole("button", { name: IN_A.source }));
    await user.click(await screen.findByRole("button", { name: "Edit details" }));
    const publisher = () => screen.getByLabelText("Publisher") as HTMLInputElement;
    await user.clear(publisher());
    await user.type(publisher(), "Typed and not saved");
    // An older service's state names no library: used as before (here it brings the lock's holder).
    await svc.say("library.state", { open: true, name: A.name, mode: "read-write", integrityWarnings: [], projectWarnings: {} });
    await svc.say("library.state", svc.stateOf(A));
    // The stream lost and opened again on the same library.
    const streams = svc.of("GET", "/events").length;
    svc.drop();
    await waitFor(() => expect(svc.of("GET", "/events").length).toBeGreaterThan(streams), { timeout: 10_000 });
    await act(async () => {});
    expect(publisher().value).toBe("Typed and not saved");
    expect(screen.getByRole("heading", { level: 1, name: A.name })).toBeTruthy();
    expect(svc.looks()).toBe(looks);
    expect(svc.sent.filter((s) => s.refused)).toEqual([]);
  }, 20_000);

  it("a recovery code on screen is never taken away: after a refusal, and then the other library's state, it stays; the page leaves once it is confirmed", async () => {
    const { svc, user } = await shown({ firstSealed: true });
    await user.click(await screen.findByRole("button", { name: "New recovery code…" }));
    const dialog = await screen.findByRole("dialog", { name: "New recovery code" });
    await user.type(within(dialog).getByLabelText("Passphrase"), PASS);
    await user.click(within(dialog).getByRole("button", { name: "Issue new recovery code" }));
    const step = await screen.findByRole("dialog", { name: "Save the recovery code" });
    expect(svc.of("POST", "/projects/p2/recovery-code")).toEqual([{ method: "POST", path: "/projects/p2/recovery-code", named: A.libraryId, refused: false }]);
    const looks = svc.looks();
    svc.serve(B);
    svc.say("job.progress", { kind: "index", done: 1, total: 1 });
    await waitFor(() => expect(svc.sent.some((s) => s.refused)).toBe(true));
    // What the dialog says today when the library closes under it.
    expect(await within(step).findByText("The library was closed while this was open. The new recovery code was issued; once you have saved it, you return to choosing a library.")).toBeTruthy();
    expect(within(step).getByText(CODE)).toBeTruthy();
    svc.say("library.state", svc.stateOf(B));
    await new Promise((r) => setTimeout(r, 200));
    expect(within(step).getByText(CODE)).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: A.name, hidden: true })).toBeTruthy();
    expect(svc.looks()).toBe(looks);
    await user.click(within(step).getByRole("checkbox", { name: "I have saved the recovery code" }));
    await user.click(within(step).getByRole("button", { name: "Done" }));
    await screen.findByRole("heading", { level: 1, name: B.name });
    expect(screen.queryByText(CODE)).toBeNull();
    expect(svc.looks()).toBe(looks + 1);
    // One recovery code was asked for, of library A; none of library B.
    expect(svc.reached).toEqual(["a new recovery code"]);
  });

  it("a refusal that arrives after its page was left by “Switch library” changes nothing: the chooser stays and the libraries are not asked again", async () => {
    const { svc, user } = await shown();
    await user.click(await screen.findByRole("treeitem", { name: IN_A.collection }));
    await user.click(screen.getByRole("button", { name: `Delete collection ${IN_A.collection}` }));
    let release!: () => void;
    svc.ctl.holdRefusals = new Promise<void>((r) => (release = r));
    onTestFinished(() => release());
    svc.serve(B);
    await user.click(within(screen.getByRole("group", { name: `Delete collection ${IN_A.collection}?` })).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(svc.of("DELETE", "/projects/p1/collections/c1")).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: "Switch library" }));
    const chooser = await screen.findByRole("heading", { name: "Choose a library" });
    await screen.findByRole("button", { name: `Open ${B.name}` });
    const looks = svc.looks();
    release();
    await new Promise((r) => setTimeout(r, 300));
    expect(svc.looks()).toBe(looks);
    expect(screen.getByRole("heading", { name: "Choose a library" })).toBe(chooser);
    expect(svc.reached).toEqual([]);
  });

  it("a page that stays (nothing takes it away) is asked to leave once for each time its library went: again after its own library was stated again", async () => {
    window.history.replaceState(null, "", "/");
    const svc = service();
    const onClosed = vi.fn();
    render(<Library api={testApi()} current={A as never} onClosed={onClosed} />);
    await screen.findByRole("button", { name: IN_A.source });
    await waitFor(() => expect(svc.of("GET", "/events").length).toBeGreaterThan(0));
    await act(async () => {});
    svc.say("library.state", svc.stateOf(B));
    await waitFor(() => expect(onClosed).toHaveBeenCalledTimes(1));
    // Said again, and a close on top of it: the leaving was asked already.
    svc.say("library.state", svc.stateOf(B));
    svc.say("library.state", { open: false });
    await act(async () => {});
    expect(onClosed).toHaveBeenCalledTimes(1);
    // Nothing of the other library's state was taken over.
    expect(screen.getByRole("heading", { level: 1, name: A.name })).toBeTruthy();
    svc.say("library.state", svc.stateOf(A));
    await act(async () => {});
    expect(onClosed).toHaveBeenCalledTimes(1);
    svc.say("library.state", { open: false });
    await waitFor(() => expect(onClosed).toHaveBeenCalledTimes(2));
  });

  it("while another library's state is the last one heard, nothing else the stream says is shown on this page", async () => {
    window.history.replaceState(null, "", "/");
    const svc = service();
    render(<Library api={testApi()} current={A as never} />);
    await screen.findByRole("button", { name: IN_A.source });
    await waitFor(() => expect(svc.of("GET", "/events").length).toBeGreaterThan(0));
    await act(async () => {});
    svc.say("library.state", svc.stateOf(B));
    svc.say("job.progress", { kind: "transcription", jobId: "an-invented-job", done: 10, total: 100 });
    await act(async () => {});
    expect(screen.queryByText(/Transcribing recordings/)).toBeNull();
    // Its own library stated again: the stream is about this page once more.
    svc.say("library.state", svc.stateOf(A));
    svc.say("job.progress", { kind: "transcription", jobId: "an-invented-job", done: 10, total: 100 });
    expect(await screen.findByText(/Transcribing recordings/)).toBeTruthy();
  });

  it("a page that stays drops its notice about a project's web pages when another library is stated", async () => {
    window.history.replaceState(null, "", "/");
    const svc = service();
    render(<Library api={testApi()} current={A as never} />);
    await screen.findByRole("button", { name: IN_A.source });
    await waitFor(() => expect(svc.of("GET", "/events").length).toBeGreaterThan(0));
    await act(async () => {});
    const sentence = "Web pages use this project's social-media legal basis until you set one for web pages.";
    svc.say("library.state", { ...svc.stateOf(A), projectWarnings: { p1: ["web-page-basis-borrowed"] } });
    expect(await screen.findByText(sentence)).toBeTruthy();
    svc.say("library.state", { ...svc.stateOf(B), projectWarnings: { p1: ["web-page-basis-borrowed"] } });
    await waitFor(() => expect(screen.queryByText(sentence)).toBeNull());
  });

  it("words of a search waiting for the reader are dropped when the page is told to leave: at a refusal, and at another library's state", async () => {
    const { svc } = await shown();
    onTestFinished(() => clearPendingFind());
    setPendingFind("p1", "s1", "tide");
    svc.serve(B);
    svc.say("job.progress", { kind: "index", done: 1, total: 1 });
    await waitFor(() => expect(svc.sent.some((s) => s.refused)).toBe(true));
    await waitFor(() => expect(hasPendingFind()).toBe(false));
    await onlyB();
    cleanup();
    // A page that stays: the other library's state alone drops them.
    window.history.replaceState(null, "", "/");
    svc.serve(A);
    render(<Library api={testApi()} current={A as never} />);
    await screen.findByRole("button", { name: IN_A.source });
    await act(async () => {});
    setPendingFind("p1", "s1", "tide");
    svc.say("library.state", svc.stateOf(B));
    await waitFor(() => expect(hasPendingFind()).toBe(false));
  });

  it("a page that stays drops words of a search set after it was told to leave, each time it is told again: at another library's state, and at a state with none open", async () => {
    window.history.replaceState(null, "", "/");
    const svc = service();
    onTestFinished(() => clearPendingFind());
    render(<Library api={testApi()} current={A as never} />);
    await screen.findByRole("button", { name: IN_A.source });
    await waitFor(() => expect(svc.of("GET", "/events").length).toBeGreaterThan(0));
    await act(async () => {});
    setPendingFind("p1", "s1", "tide");
    svc.say("library.state", svc.stateOf(B));
    await waitFor(() => expect(hasPendingFind()).toBe(false));
    // The leaving was asked; the page is still there. Told again, it drops what was set since.
    setPendingFind("p1", "s1", "tide");
    svc.say("library.state", svc.stateOf(B));
    await waitFor(() => expect(hasPendingFind()).toBe(false));
    setPendingFind("p1", "s1", "tide");
    svc.say("library.state", { open: false });
    await waitFor(() => expect(hasPendingFind()).toBe(false));
  });

  it("a state that names no library, heard after the leaving was asked, counts as this page's own: a later close leaves again", async () => {
    window.history.replaceState(null, "", "/");
    const svc = service();
    const onClosed = vi.fn();
    render(<Library api={testApi()} current={A as never} onClosed={onClosed} />);
    await screen.findByRole("button", { name: IN_A.source });
    await waitFor(() => expect(svc.of("GET", "/events").length).toBeGreaterThan(0));
    await act(async () => {});
    svc.say("library.state", svc.stateOf(B));
    await waitFor(() => expect(onClosed).toHaveBeenCalledTimes(1));
    const { libraryId: _id, ...unnamed } = svc.stateOf(A);
    svc.say("library.state", unnamed);
    await act(async () => {});
    expect(onClosed).toHaveBeenCalledTimes(1);
    svc.say("library.state", { open: false });
    await waitFor(() => expect(onClosed).toHaveBeenCalledTimes(2));
  });

  const lostNotices = () => screen.queryAllByRole("status").filter((el) => /could not tell whether it was made/.test(el.textContent ?? ""));
  async function fillNewProject(user: User, name: string) {
    await user.click(await screen.findByRole("button", { name: "New project" }));
    const dialog = await screen.findByRole("dialog", { name: "New project" });
    await user.type(within(dialog).getByRole("textbox", { name: "Project name" }), name);
    // Without encryption, so no passphrase is asked for.
    await user.click(within(dialog).getByRole("checkbox", { name: /holds identifiable information/ }));
    await user.click(within(dialog).getByRole("checkbox", { name: "Encrypt this project" }));
    return dialog;
  }

  it("a new project asked for after the change of library: nothing is sent to the open library, and it is not left as one the app cannot tell about", async () => {
    const { svc, user } = await shown();
    const dialog = await fillNewProject(user, "Harbour interviews");
    svc.serve(B);
    await user.click(within(dialog).getByRole("button", { name: "Create project" }));
    // The dialog reads the projects first: that read names library A and is refused, so the create is never sent.
    await waitFor(() => expect(svc.sent.filter((s) => s.refused).map((s) => s.named)).toContain(A.libraryId));
    await onlyB();
    expect(svc.of("POST", "/projects").filter((s) => !s.refused)).toEqual([]);
    expect(svc.reached).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Switch library" }));
    await screen.findByRole("heading", { name: "Choose a library" });
    expect(lostNotices()).toHaveLength(0);
  });

  it("a new project whose create itself is refused as another library's (the change came after the dialog's own read): told as refused, not as one the app cannot tell about", async () => {
    const { svc, user } = await shown();
    const dialog = await fillNewProject(user, "Harbour interviews");
    // The library changes right after the list the dialog reads before it creates.
    svc.ctl.afterProjects = () => {
      svc.ctl.afterProjects = undefined;
      svc.serve(B);
    };
    await user.click(within(dialog).getByRole("button", { name: "Create project" }));
    await waitFor(() => expect(svc.of("POST", "/projects")).toEqual([{ method: "POST", path: "/projects", named: A.libraryId, refused: true }]));
    await onlyB();
    expect(svc.reached).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Switch library" }));
    await screen.findByRole("heading", { name: "Choose a library" });
    expect(lostNotices()).toHaveLength(0);
  });

  it("a new project whose answer was lost before the change of library is still noted for the chooser, under the library it was asked of (FR-194)", async () => {
    const { svc, user } = await shown({
      extra: [
        http.post(url("/projects"), () => {
          // The service stops answering just after the create: the list read to check it fails.
          svc.ctl.projectsFail = true;
          return HttpResponse.error();
        }),
      ],
    });
    const dialog = await fillNewProject(user, "Harbour interviews");
    await user.click(within(dialog).getByRole("button", { name: "Create project" }));
    await within(dialog).findByRole("button", { name: "Check again" });
    svc.ctl.projectsFail = false;
    svc.serve(B);
    svc.say("library.state", svc.stateOf(B));
    await onlyB();
    await user.click(screen.getByRole("button", { name: "Switch library" }));
    await screen.findByRole("heading", { name: "Choose a library" });
    await waitFor(() => expect(lostNotices()).toHaveLength(1));
    expect(lostNotices()[0]!.textContent).toContain(`When “Harbour interviews” was being created in “${A.name}”`);
  });

  it("a page that stays notes a new project whose answer was lost after it was told to leave, when it is told again (FR-194)", async () => {
    window.history.replaceState(null, "", "/");
    let letGo!: () => void;
    const held = new Promise<void>((r) => (letGo = r));
    onTestFinished(() => letGo());
    const svc = service({
      extra: [
        http.post(url("/projects"), async () => {
          await held;
          // The service stops answering just after the create: the list read to check it fails.
          svc.ctl.projectsFail = true;
          return HttpResponse.error();
        }),
      ],
    });
    const user = userEvent.setup();
    const lost = renderHook(() => useLostCreates());
    render(<Library api={testApi()} current={A as never} />);
    await screen.findByRole("button", { name: IN_A.source });
    await waitFor(() => expect(svc.of("GET", "/events").length).toBeGreaterThan(0));
    await act(async () => {});
    const dialog = await fillNewProject(user, "Harbour interviews");
    await user.click(within(dialog).getByRole("button", { name: "Create project" }));
    await waitFor(() => expect(svc.of("POST", "/projects")).toHaveLength(1));
    // Told to leave while the create is still out: its outcome is not unknown yet, nothing is noted.
    svc.say("library.state", svc.stateOf(B));
    await act(async () => {});
    expect(lost.result.current).toEqual([]);
    letGo();
    await within(dialog).findByRole("button", { name: "Check again" });
    expect(lost.result.current).toEqual([]);
    // The leaving was asked; the page is still there. Told again, it notes what became unknown since.
    svc.say("library.state", svc.stateOf(B));
    await waitFor(() => expect(lost.result.current.map((l) => [l.project, l.library])).toEqual([["Harbour interviews", A.name]]));
  });
});
