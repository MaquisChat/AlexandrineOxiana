/**
 * FR-795 (third fix round, R802): `projectsLocked` is a lock on the five screens that cannot follow it themselves (the
 * Transcript viewer, the Review queue, the Import wizard, the Audit log, Capture). One gate at the app's shell shows the
 * Reader's "locked" view in place of such a screen while the notice's stream says `projectsLocked`, for a project known
 * to be encrypted or whose kind is not known; a plain project's screen is not touched. The kinds come only from the
 * project lists the app already reads: the gate and its record send no request.
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse, type JsonBodyType } from "msw";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { SCHEDULED_CHECK_FAILED_WARNING, SCHEDULED_CHECK_TEXT } from "@ao/shared";
import { App } from "./App";
import { navigate } from "./navigation";
import { READER_STATES } from "./screens/Reader";
import { DEFAULT_APPEARANCE } from "./theme/appearance";
import { transcriptService } from "./test/msw-transcripts";
import { BASE, CURRENT_RW, LIBRARIES, libraryHandlers, server, TOKEN, url, useMockService } from "./test/service";

useMockService();

const PLAIN = "019a6f00-0000-7000-8000-000000000001";
const SEALED = "019a6f00-0000-7000-8000-000000000002";
/** A project whose kind the app never learned. */
const STRANGER = "019a6f00-0000-7000-8000-000000000003";
const BATCH = "019a7000-0000-7000-8000-0000000000b1";
const HARBOUR_LINK = "https://video.example.org/harbour-master-letters";

const project = (id: string, name: string, encrypted: boolean) => ({ id, name, folder: name, encrypted, unlocked: true, profiles: [] });
const LIST = { projects: [project(PLAIN, "Thesis", false), project(SEALED, "Clinic interviews", true)] };
const ALL_PLAIN = { projects: [project(PLAIN, "Thesis", false)] };
/** The list as an older service could send it: the second project's kind is not said, so it is never learned. */
const KIND_UNSAID = { projects: [project(PLAIN, "Thesis", false), (({ encrypted: _e, ...p }) => p)(project(STRANGER, "Harbour", true))] };

const OPEN_STATE = { open: true, ...CURRENT_RW, integrityWarnings: [], projectWarnings: {} };
const GONE_LOCKED = { lockWaiting: false, gone: true, projectsLocked: true };
const frames = {
  "library.state": { type: "library.state", data: { ...OPEN_STATE, mode: "read-only", readOnlyReason: "offline", libraryFolder: GONE_LOCKED } },
  "source.wait": { type: "source.wait", data: { libraryFolder: GONE_LOCKED } },
} as const;

const enc = new TextEncoder();
const frame = (type: string, data: unknown) => enc.encode(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);

/** GET /events: every stream opens with the library's state and stays open; `emit` pushes a frame on each. */
/** `firstState`: false for none; a function for the state each stream begins with (the library open then). */
function eventStreams(o: { firstState?: boolean | (() => unknown) } = {}) {
  const open = new Set<ReadableStreamDefaultController<Uint8Array>>();
  // Kept: Node's Request passes the caller's abort on through a weak reference.
  const held: Request[] = [];
  onTestFinished(() => {
    for (const c of open) {
      try {
        c.close();
      } catch {
        // already closed
      }
    }
    open.clear();
  });
  return {
    handler: http.get(url("/events"), ({ request }) => {
      held.push(request);
      let ctl!: ReadableStreamDefaultController<Uint8Array>;
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          ctl = c;
          open.add(c);
          if (o.firstState !== false) c.enqueue(frame("library.state", typeof o.firstState === "function" ? o.firstState() : OPEN_STATE));
        },
        cancel() {
          open.delete(ctl);
        },
      });
      request.signal.addEventListener("abort", () => open.delete(ctl));
      return new HttpResponse(body, { headers: { "content-type": "text/event-stream" } });
    }),
    emit(type: string, data: unknown) {
      for (const c of [...open]) {
        try {
          c.enqueue(frame(type, data));
        } catch {
          open.delete(c);
        }
      }
    },
    active: () => open.size,
  };
}

type User = ReturnType<typeof userEvent.setup>;
interface Case {
  name: string;
  /** The screen's own main heading, without anything of the project (the locked view's h1, Minor 5). */
  h1: string;
  href: (projectId: string) => string;
  handlers: () => Parameters<typeof server.use>;
  /** Waits for the screen's content and returns the text that shows it. */
  ready: () => Promise<string>;
  /** Types into one of the screen's fields (or ticks one) and returns the field's value as typed. */
  type: (user: User) => Promise<{ field: () => HTMLElement | null; value: string | boolean }>;
  /** Its own picker changes the project without changing the address: the gate never takes the address's project as known. */
  inPlacePicker?: true;
}

const valueOf = (el: HTMLElement | null): string | boolean | undefined =>
  el instanceof HTMLInputElement && el.type === "checkbox" ? el.checked : el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el.value : undefined;

const CASES: Case[] = [
  {
    name: "the Transcript viewer",
    h1: "Transcript",
    href: (p) => `/transcript?project=${p}&source=s1`,
    handlers: () => transcriptService().handlers,
    ready: async () => (await screen.findByText("Hello and welcome.")).textContent ?? "",
    type: async (user) => {
      await user.click(screen.getByRole("button", { name: "Edit segment at 0:00" }));
      await user.type(screen.getByLabelText("Text of the segment at 0:00"), " Again.");
      return { field: () => screen.queryByLabelText("Text of the segment at 0:00"), value: "Hello and welcome. Again." };
    },
  },
  {
    name: "the Review queue",
    h1: "Review queue",
    inPlacePicker: true,
    href: (p) => `/import/review?project=${p}`,
    handlers: () => [
      http.get(url("/projects/:id/review"), ({ params }) =>
        HttpResponse.json({
          items: [{ id: "r1", projectId: params.id, sourceId: "s1", kind: "import", group: "import", status: "pending", createdAt: "2026-11-11T10:00:00.000Z", fields: {}, reasons: ["Low confidence"], title: "Ethnography at Work", batchId: BATCH }],
          total: 1,
          offset: 0,
          limit: 500,
        }),
      ),
    ],
    // The entry's title is its source's own (GET …/sources/s1).
    ready: async () => {
      await screen.findByRole("checkbox", { name: "Select Ethnography at Work" });
      return "Ethnography at Work";
    },
    type: async (user) => {
      await user.click(screen.getByRole("checkbox", { name: "Select Ethnography at Work" }));
      return { field: () => screen.queryByRole("checkbox", { name: "Select Ethnography at Work" }), value: true };
    },
  },
  {
    name: "the Import wizard",
    h1: "Bulk import",
    inPlacePicker: true,
    href: (p) => `/import?project=${p}`,
    handlers: () => [
      http.get(url("/projects/:id/imports"), () =>
        HttpResponse.json({ batches: [{ batchId: BATCH, number: 7, kind: "Harbour letters folder", state: "finished", startedAt: "2026-11-10T09:00:00.000Z", counts: { created: 3, merged: 0, skipped: 0, failed: 0, needsReview: 0 } }] }),
      ),
    ],
    ready: async () => (await screen.findByText("Harbour letters folder")).textContent ?? "",
    type: async (user) => {
      await user.click(screen.getByRole("radio", { name: "Folder" }));
      await user.type(screen.getByRole("textbox", { name: "Folder path" }), "/data/harbour");
      return { field: () => screen.queryByRole("textbox", { name: "Folder path" }), value: "/data/harbour" };
    },
  },
  {
    name: "the Audit log",
    h1: "Audit log",
    href: (p) => `/audit?project=${p}`,
    handlers: () => [
      http.get(url("/projects/:id/attention"), () => HttpResponse.json({ marks: [] })),
      http.get(url("/projects/:id/audit"), () =>
        HttpResponse.json({ events: [{ seq: 1, at: "2026-11-02T10:00:00.000Z", actor: "ana", device: "dev-A", action: "store", entity: { type: "source", id: "s1" }, decision: { result: "deny", reason: "Harbour master's letters are sealed" }, prevHash: "x", hash: "y" }], total: 1 }),
      ),
    ],
    ready: async () => (await screen.findByText(/Harbour master's letters are sealed/)).textContent ?? "",
    // The Audit log has no field of its own until a dialog is opened: its content stands for what is typed.
    type: async () => ({ field: () => screen.queryByText(/Harbour master's letters are sealed/), value: "" }),
  },
  {
    name: "Capture",
    h1: "Capture",
    href: (p) => `/capture?project=${p}`,
    // Fourth fix round, Minor 4: one capture in the queue, with a recognisable address, stands for the project's content.
    handlers: () => {
      const summary = { queueId: "q1", kind: "links", startedBy: "desktop", done: 1, total: 1, finished: true, startedAt: "2026-11-12T10:00:00.000Z", finishedAt: "2026-11-12T10:01:00.000Z" };
      return [
        http.get(url("/projects/:id/captures"), ({ params }) => HttpResponse.json({ queues: [{ ...summary, projectId: params.id }] })),
        http.get(url("/projects/:id/captures/:qid"), ({ params }) =>
          HttpResponse.json({ ...summary, projectId: params.id, urls: [HARBOUR_LINK], items: [{ url: HARBOUR_LINK, status: "created", sourceId: "s1" }] }),
        ),
      ];
    },
    ready: async () => {
      await screen.findByRole("textbox", { name: "Links, one per line" });
      return (await screen.findByText(HARBOUR_LINK)).textContent ?? "";
    },
    type: async (user) => {
      await user.type(screen.getByRole("textbox", { name: "Links, one per line" }), "https://example.org/harbour");
      return { field: () => screen.queryByRole("textbox", { name: "Links, one per line" }), value: "https://example.org/harbour" };
    },
  },
];

const appearance = () => [
  http.get(url("/settings/appearance"), () => HttpResponse.json(DEFAULT_APPEARANCE)),
  http.get(url("/settings/researcher"), () => HttpResponse.json({ name: null })),
  http.get(url("/tools"), () => HttpResponse.json({ error: { code: "FORBIDDEN", message: "The tools are managed from the desktop app." } }, { status: 403 })),
];

/** Every request the page sends, as "METHOD path". */
function requestLog() {
  const log: string[] = [];
  const listener = ({ request }: { request: Request }) => {
    log.push(`${request.method} ${new URL(request.url).pathname}`);
  };
  server.events.on("request:start", listener);
  onTestFinished(() => server.events.removeListener("request:start", listener));
  return log;
}

/**
 * The app opened on the Library screen (which reads the project list, as it does for a person), then the screen of
 * `c` for `projectId`. Requests the screens send that no handler here answers are refused (404).
 */
async function openOn(c: Case, projectId: string, list: JsonBodyType = LIST, firstState = true) {
  const events = eventStreams({ firstState });
  server.use(
    events.handler,
    http.get(url("/projects"), () => HttpResponse.json(list)),
    ...c.handlers(),
    ...appearance(),
    ...libraryHandlers(),
    http.all(`${BASE}/*`, () => HttpResponse.json({ error: { code: "NOT_FOUND", message: "Not here." } }, { status: 404 })),
  );
  const user = userEvent.setup();
  render(<App service={{ baseUrl: BASE, token: TOKEN }} />);
  await screen.findByRole("navigation", { name: "Projects" });
  act(() => navigate(c.href(projectId)));
  const content = await c.ready();
  return { events, user, content };
}

const lockedView = () => screen.queryByRole("heading", { name: READER_STATES.locked.heading });

/** Nothing of the screen is left: its text, its fields' values, any media element. */
function nothingLeft(content: string, typed: string | boolean) {
  expect(document.body.textContent).not.toContain(content);
  if (typeof typed === "string" && typed) {
    expect(document.body.textContent).not.toContain(typed);
    for (const f of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")) expect(f.value).not.toContain(typed);
  }
  expect(document.querySelectorAll("audio, video")).toHaveLength(0);
}

beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

const pageCode = "web-page-basis-borrowed";
const pageSentence = "Web pages use this project's social-media legal basis until you set one for web pages.";
const pageState = { ...OPEN_STATE, projectWarnings: { [SEALED]: [pageCode] } };

it("Library names projects unlocked or added in another window without changing the selection", async () => {
  const events = eventStreams();
  const name = "Clinic interviews";
  let projects = [project(PLAIN, "Thesis", false), { ...project(SEALED, name, true), unlocked: false }];
  const list = vi.fn(() => HttpResponse.json({ projects }));
  server.use(
    events.handler, http.get(url("/projects"), list), ...appearance(), ...libraryHandlers(),
    http.get(url("/zotero/sync"), () => new HttpResponse(null, { status: 404 })),
  );
  window.history.replaceState(null, "", "/");
  render(<App service={{ baseUrl: BASE, token: TOKEN }} />);
  const nav = await screen.findByRole("navigation", { name: "Projects" });
  await waitFor(() => expect(nav.querySelector('[aria-current="true"]')?.textContent).toBe("Thesis"));
  await waitFor(() => expect(events.active()).toBeGreaterThan(1));

  projects = [project(SEALED, name, true), project(STRANGER, "مقابلات <b>Harbour</b>", false), project(PLAIN, "Thesis", false)];
  const both = { ...OPEN_STATE, projectWarnings: { [SEALED]: [pageCode, SCHEDULED_CHECK_FAILED_WARNING], [STRANGER]: [pageCode, pageCode] } };
  act(() => events.emit("library.state", both));
  const notices = () => screen.queryAllByText(pageSentence).map(node => node.closest('[role="status"]')!);
  await waitFor(() => expect(notices().map(node => node.querySelector('[dir="auto"]')?.textContent)).toEqual([name, "مقابلات <b>Harbour</b>"]));
  expect(notices()[1]!.querySelector("b")).toBeNull();
  expect(screen.getAllByRole("status").filter(node => node.textContent === SCHEDULED_CHECK_TEXT.failureWarning(name))).toHaveLength(1);
  expect(nav.querySelector('[aria-current="true"]')?.textContent).toBe("Thesis");
  act(() => events.emit("library.state", { ...both, name: "Same library" }));
  await screen.findByRole("heading", { name: "Same library" });
  expect(notices()).toHaveLength(2);
  expect(list).toHaveBeenCalledTimes(2);

  act(() => events.emit("library.state", { ...both, libraryId: "lib-2" }));
  await waitFor(() => expect(notices()).toHaveLength(0));
  projects = [{ ...project(SEALED, name, true), unlocked: false }, project(PLAIN, "Thesis", false)];
  act(() => events.emit("library.state", both));
  await waitFor(() => expect(list).toHaveBeenCalledTimes(3));
  expect(notices()).toHaveLength(0);
});

it("Library drops a late notice list across library changes and hides the notice at the lock press", async () => {
  // FR-1198: the service has one library open at a time, and says the same one on the stream and to GET /libraries (a
  // state of another library makes the page leave and the route look at the libraries again).
  const second = { ...pageState, libraryId: "lib-2", name: "Second library" };
  let openNow: typeof pageState = pageState;
  const events = eventStreams({ firstState: () => openNow });
  const user = userEvent.setup();
  let release!: () => void;
  const held = new Promise<void>(done => { release = done; });
  const list = vi.fn(async () => HttpResponse.json({ projects: [project(SEALED, "Current name", true)] }))
    .mockImplementationOnce(async () => HttpResponse.json({ projects: [project(SEALED, "Clinic interviews", true)] }))
    .mockImplementationOnce(async () => { await held; return HttpResponse.json({ projects: [project(SEALED, "Old name", true)] }); });
  server.use(
    events.handler, http.get(url("/projects"), list), ...appearance(),
    http.get(url("/libraries"), () => HttpResponse.json({ ...LIBRARIES, current: { libraryId: openNow.libraryId, name: openNow.name, mode: openNow.mode } })),
    ...libraryHandlers(),
    http.post(url("/projects/:id/lock"), () => HttpResponse.json({ unlocked: false })),
    http.get(url("/zotero/sync"), () => new HttpResponse(null, { status: 404 })),
  );
  window.history.replaceState(null, "", "/");
  render(<App service={{ baseUrl: BASE, token: TOKEN }} />);
  await screen.findByRole("button", { name: "Lock project" });
  await waitFor(() => expect(events.active()).toBeGreaterThan(1));
  act(() => events.emit("library.state", pageState));
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  openNow = second;
  act(() => events.emit("library.state", second));
  await screen.findByRole("heading", { name: "Second library" });
  openNow = pageState;
  act(() => events.emit("library.state", pageState));
  await screen.findByRole("heading", { name: pageState.name });
  await screen.findByText("Current name");
  await act(async () => release());
  await waitFor(() => expect(screen.getByText(pageSentence).closest('[role="status"]')?.querySelector('[dir="auto"]')?.textContent).toBe("Current name"));
  expect(screen.queryByText("Old name")).toBeNull();
  // The page was made anew for the library that came back, so the button is that page's.
  await user.click(screen.getByRole("button", { name: "Lock project" }));
  expect(screen.queryByText(pageSentence)).toBeNull();
});

it("shows the page notice once per accessible project on every screen and updates warning kinds for the same project", async () => {
  const name = "مقابلات <b>Fieldwork</b>";
  const events = eventStreams();
  const both = { ...OPEN_STATE, projectWarnings: { [SEALED]: [pageCode, SCHEDULED_CHECK_FAILED_WARNING] } };
  const scheduled = () => screen.queryAllByRole("status").filter(status => status.textContent === SCHEDULED_CHECK_TEXT.failureWarning(name));
  server.use(
    events.handler,
    http.get(url("/projects"), () => HttpResponse.json({ projects: [project(SEALED, name, true), project(PLAIN, "Thesis", false)] })),
    ...appearance(), ...libraryHandlers(),
    http.get(url("/zotero/sync"), () => new HttpResponse(null, { status: 404 })),
  );
  window.history.replaceState(null, "", "/about");
  render(<App service={{ baseUrl: BASE, token: TOKEN }} />);
  await waitFor(() => expect(events.active()).toBe(1));
  act(() => events.emit("library.state", both));
  const notice = (await screen.findByText(pageSentence)).closest('[role="status"]')!;
  expect(notice.querySelector('[dir="auto"]')?.textContent).toBe(name);
  expect(notice.querySelector("b")).toBeNull();
  expect(scheduled()).toHaveLength(1);
  act(() => events.emit("library.state", { ...OPEN_STATE, projectWarnings: { [SEALED]: [SCHEDULED_CHECK_FAILED_WARNING] } }));
  await waitFor(() => expect(screen.queryByText(pageSentence)).toBeNull());
  await waitFor(() => expect(scheduled()).toHaveLength(1));
  act(() => events.emit("library.state", { ...OPEN_STATE, projectWarnings: { [SEALED]: [pageCode], [PLAIN]: [pageCode] } }));
  await waitFor(() => expect(screen.getAllByText(pageSentence)).toHaveLength(2));
  expect(scheduled()).toHaveLength(0);
  act(() => events.emit("source.wait", frames["source.wait"].data));
  await waitFor(() => expect(screen.queryAllByText(pageSentence)).toHaveLength(0));

  act(() => navigate("/"));
  await screen.findByRole("navigation", { name: "Projects" });
  await waitFor(() => expect(events.active()).toBeGreaterThan(1));
  act(() => events.emit("library.state", both));
  await waitFor(() => expect(screen.getAllByText(pageSentence)).toHaveLength(1));
  expect(screen.getByText(pageSentence).closest('[aria-label="Library status"]')).toBeTruthy();
  expect(scheduled()).toHaveLength(1);
  act(() => events.emit("source.wait", frames["source.wait"].data));
  await waitFor(() => expect(screen.queryByText(pageSentence)).toBeNull());
});

it("a late project list after a library change cannot restore a page notice or name an inaccessible project", async () => {
  const events = eventStreams();
  let release!: () => void;
  const held = new Promise<void>(done => { release = done; });
  const list = vi.fn(async () => HttpResponse.json({ projects: [{ ...project(SEALED, "Locked", true), unlocked: false }, project(PLAIN, "Public", false)] }))
    .mockImplementationOnce(async () => { await held; return HttpResponse.json(LIST); });
  server.use(events.handler, http.get(url("/projects"), list), ...appearance());
  window.history.replaceState(null, "", "/about");
  render(<App service={{ baseUrl: BASE, token: TOKEN }} />);
  await waitFor(() => expect(events.active()).toBe(1));
  act(() => events.emit("library.state", pageState));
  await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
  act(() => events.emit("library.state", { ...OPEN_STATE, libraryId: "lib-2", projectWarnings: { [SEALED]: [pageCode], [STRANGER]: [pageCode], [PLAIN]: [pageCode] } }));
  await screen.findByText("Public");
  await act(async () => release());
  expect(screen.getAllByText(pageSentence)).toHaveLength(1);
  expect(screen.queryByText("Locked")).toBeNull();
  expect(screen.queryByText("Clinic interviews")).toBeNull();
  act(() => events.emit("library.state", { open: false }));
  await waitFor(() => expect(screen.queryByText(pageSentence)).toBeNull());
});

it("shows the scheduled-check warning on About, replaces it on live state, and shows it once on Library", async () => {
  const name = "مقابلات <b>Fieldwork</b>";
  let projects = { projects: [project(SEALED, name, true)] };
  const events = eventStreams();
  const withWarning = { ...OPEN_STATE, projectWarnings: { [SEALED]: [SCHEDULED_CHECK_FAILED_WARNING] } };
  const banners = (projectName = name) => screen.queryAllByRole("status")
    .filter(status => status.textContent === SCHEDULED_CHECK_TEXT.failureWarning(projectName));
  server.use(
    events.handler,
    http.get(url("/projects"), () => HttpResponse.json(projects)),
    ...appearance(),
    ...libraryHandlers(),
    http.get(url("/zotero/sync"), () => new HttpResponse(null, { status: 404 })),
  );
  window.history.replaceState(null, "", "/about");
  render(<App service={{ baseUrl: BASE, token: TOKEN }} />);
  await screen.findByRole("heading", { name: /About/ });
  await waitFor(() => expect(events.active()).toBe(1));

  act(() => events.emit("library.state", withWarning));
  await waitFor(() => expect(banners()).toHaveLength(1));
  const notice = banners()[0]!;
  expect(notice.querySelector('[dir="auto"]')?.textContent).toBe(name);
  expect(notice.querySelector("b")).toBeNull();

  act(() => events.emit("library.state", OPEN_STATE));
  await waitFor(() => expect(banners()).toHaveLength(0));
  act(() => events.emit("library.state", withWarning));
  await waitFor(() => expect(banners()).toHaveLength(1));
  act(() => events.emit("source.wait", frames["source.wait"].data));
  await waitFor(() => expect(banners()).toHaveLength(0));
  act(() => events.emit("library.state", withWarning));
  await waitFor(() => expect(banners()).toHaveLength(1));
  act(() => events.emit("library.state", { open: false }));
  await waitFor(() => expect(banners()).toHaveLength(0));

  act(() => events.emit("library.state", withWarning));
  await waitFor(() => expect(banners()).toHaveLength(1));
  const otherProject = "Second library’s project";
  projects = { projects: [project(SEALED, otherProject, true)] };
  act(() => events.emit("library.state", { ...withWarning, libraryId: "lib-2" }));
  await waitFor(() => expect(banners(otherProject)).toHaveLength(1));
  expect(banners()).toHaveLength(0);

  projects = { projects: [project(SEALED, name, true)] };
  act(() => navigate("/"));
  await screen.findByRole("navigation", { name: "Projects" });
  await waitFor(() => expect(events.active()).toBeGreaterThan(1));
  act(() => events.emit("library.state", withWarning));
  await waitFor(() => expect(banners()).toHaveLength(1));
  expect(banners()[0]?.closest('[aria-label="Library status"]')).toBeTruthy();
});

it("retries the failed scheduled-check project name read on the next warning frame", async () => {
  const name = "Fieldwork";
  const events = eventStreams();
  const withWarning = { ...OPEN_STATE, projectWarnings: { [SEALED]: [SCHEDULED_CHECK_FAILED_WARNING] } };
  const readProjects = vi.fn((): Response => HttpResponse.json({ projects: [project(SEALED, name, true)] }))
    .mockImplementationOnce(() => new HttpResponse(null, { status: 503 }));
  const banners = (projectName: string) => screen.queryAllByRole("status")
    .filter(status => status.textContent === SCHEDULED_CHECK_TEXT.failureWarning(projectName));
  server.use(events.handler, http.get(url("/projects"), readProjects), ...appearance());
  window.history.replaceState(null, "", "/about");
  render(<App service={{ baseUrl: BASE, token: TOKEN }} />);
  await waitFor(() => expect(events.active()).toBe(1));

  act(() => events.emit("library.state", withWarning));
  await waitFor(() => expect(banners("a project")).toHaveLength(1));
  expect(readProjects).toHaveBeenCalledTimes(1);

  act(() => events.emit("library.state", withWarning));
  await waitFor(() => expect(banners(name)).toHaveLength(1));
  expect(banners("a project")).toHaveLength(0);
  expect(readProjects).toHaveBeenCalledTimes(2);
});

describe.each(CASES)("FR-795: projectsLocked on $name", (c) => {
  it.each(["library.state", "source.wait"] as const)("an encrypted project: a projectsLocked frame in %s replaces the screen by the locked view, and nothing of it is left", async (kind) => {
    const { events, user, content } = await openOn(c, SEALED);
    const { value } = await c.type(user);
    act(() => events.emit(frames[kind].type, frames[kind].data));
    const heading = await screen.findByRole("heading", { level: 2, name: READER_STATES.locked.heading });
    // Fourth fix round, Minor 5: an h1 above it, as in the Reader's ended view (heading levels do not skip).
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(c.h1);
    expect(screen.getByRole("main", { name: c.h1 })).toBeTruthy();
    expect(screen.getByText(READER_STATES.locked.sentence)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Go to the library" }).getAttribute("href")).toBe(`/?project=${SEALED}`);
    await waitFor(() => expect(document.activeElement).toBe(heading));
    nothingLeft(content, value);
  });

  // Third fix round, ruling 1: on the two screens whose picker changes the project in place, this holds only in a library
  // where every project is known plain (changed from "a plain project": the address's project is never taken as known).
  it("a plain project in a library whose projects are all plain: projectsLocked changes nothing, and what was typed stays", async () => {
    const { events, user } = await openOn(c, PLAIN, c.inPlacePicker ? ALL_PLAIN : LIST);
    const { field, value } = await c.type(user);
    act(() => events.emit(frames["library.state"].type, frames["library.state"].data));
    await screen.findAllByText(/were locked, because the folder was gone/);
    expect(lockedView()).toBeNull();
    const el = field();
    expect(el).toBeTruthy();
    if (value !== "") expect(valueOf(el)).toBe(value);
  });

  it(c.inPlacePicker
    ? "the address names a plain project and an encrypted one is in the library: closed, since the screen's own picker may have changed the project"
    : "the address names a plain project and an encrypted one is in the library: the plain project's screen is not touched", async () => {
    const { events, user, content } = await openOn(c, PLAIN, LIST);
    const { field, value } = await c.type(user);
    act(() => events.emit(frames["library.state"].type, frames["library.state"].data));
    await screen.findAllByText(/were locked, because the folder was gone/);
    if (c.inPlacePicker) {
      expect(await screen.findByRole("heading", { name: READER_STATES.locked.heading })).toBeTruthy();
      nothingLeft(content, value);
    } else {
      expect(lockedView()).toBeNull();
      expect(field()).toBeTruthy();
      if (value !== "") expect(valueOf(field())).toBe(value);
    }
  });

  it("a project whose kind was never learned: the gate closes it", async () => {
    const { events, content } = await openOn(c, STRANGER, KIND_UNSAID);
    act(() => events.emit(frames["source.wait"].type, frames["source.wait"].data));
    expect(await screen.findByRole("heading", { name: READER_STATES.locked.heading })).toBeTruthy();
    nothingLeft(content, "");
  });

  it("the gate lifts when the library's state no longer says projectsLocked: the screen is shown again, freshly mounted", async () => {
    const { events, user, content } = await openOn(c, SEALED);
    const { value } = await c.type(user);
    act(() => events.emit(frames["library.state"].type, frames["library.state"].data));
    await screen.findByRole("heading", { name: READER_STATES.locked.heading });
    act(() => events.emit("library.state", OPEN_STATE));
    await waitFor(() => expect(lockedView()).toBeNull());
    expect(await c.ready()).toBe(content);
    if (typeof value === "string" && value) for (const f of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")) expect(f.value).not.toContain(value);
  });
});

describe("FR-795: the gate's own reach", () => {
  it("a screen whose address names no project: closed while a project may be encrypted, its way back to the library naming none", async () => {
    const audit = CASES.find((c) => c.name === "the Audit log")!;
    const noProject: Case = { ...audit, href: () => "/audit" };
    const first = await openOn(noProject, "", LIST);
    act(() => first.events.emit(frames["source.wait"].type, frames["source.wait"].data));
    expect(await screen.findByRole("heading", { name: READER_STATES.locked.heading })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Go to the library" }).getAttribute("href")).toBe("/");
  });

  it("every project known plain and no project in the address: the screen is not touched", async () => {
    const audit = CASES.find((c) => c.name === "the Audit log")!;
    const { events } = await openOn({ ...audit, href: () => "/audit" }, "", ALL_PLAIN);
    act(() => events.emit(frames["source.wait"].type, frames["source.wait"].data));
    await screen.findAllByText(/were locked, because the folder was gone/);
    expect(lockedView()).toBeNull();
    expect(screen.getByText(/Harbour master's letters are sealed/)).toBeTruthy();
  });

  it("a screen that is not one of the five is not touched (Find and acquire mends itself)", async () => {
    const about: Case = { ...CASES[0]!, href: () => `/about?project=${SEALED}`, ready: async () => (await screen.findByRole("heading", { name: /About/ })).textContent ?? "" };
    const { events } = await openOn(about, SEALED);
    act(() => events.emit(frames["library.state"].type, frames["library.state"].data));
    await screen.findAllByText(/were locked, because the folder was gone/);
    expect(lockedView()).toBeNull();
  });

  // Fourth fix round, Minor 1: the kinds learned in one library are not taken for another's.
  it("kinds learned before any state let no gated screen of the library then said through", async () => {
    const transcript = CASES.find((c) => c.name === "the Transcript viewer")!;
    // No state on the streams yet: the Library screen's list is answered first, then another library's state comes.
    const { events, content } = await openOn(transcript, PLAIN, ALL_PLAIN, false);
    act(() => events.emit("library.state", { ...frames["library.state"].data, libraryId: "lib-2", name: "Grant 2025" }));
    expect(await screen.findByRole("heading", { name: READER_STATES.locked.heading })).toBeTruthy();
    nothingLeft(content, "");
  });

  it("the gate and its record send no request: a plain project's screen at the frame, and an encrypted one's in its place", async () => {
    const log = requestLog();
    const c = CASES.find((x) => x.name === "the Audit log")!;
    const { events } = await openOn(c, PLAIN);
    await waitFor(() => expect(log.filter((r) => r === `GET /projects/${PLAIN}/audit`)).toHaveLength(1));
    const before = [...log];
    act(() => events.emit(frames["library.state"].type, frames["library.state"].data));
    await screen.findAllByText(/were locked, because the folder was gone/);
    expect(lockedView()).toBeNull();
    expect(log).toEqual(before);
    // The encrypted project's screen is never mounted while it holds: nothing of it is read.
    act(() => navigate(c.href(SEALED)));
    expect(await screen.findByRole("heading", { name: READER_STATES.locked.heading })).toBeTruthy();
    expect(log).toEqual(before);
  });
});
