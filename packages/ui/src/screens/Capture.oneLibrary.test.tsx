/**
 * FR-1198 (part 2): every request of the Capture screen that is not a GET names the library whose project and rules are
 * on screen. The mocked service refuses a request that names another library than the one it has open, as the real one
 * does before the request's handler runs (409 LIBRARY_CLOSED, reason `other-library`); the screen then opens its event
 * stream again and so finds its way to the open library. Invented links, names and legal bases throughout.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { LIBRARY_CLOSED_TEXT, LIBRARY_HEADER, PAGE_CAPTURE_TEXT, RUN_BUTTONS, SCHEDULED_CHECK_TEXT, type CaptureQueueDetail, type ScheduledCheckView } from "@ao/shared";
import { ANON_RULES, BASE, errorResponse, mockCapture, OPEN_RULES, P1, server, STRICT_RULES, type CaptureSetup } from "../test/captureService";
import { exampleRun } from "../test/backgroundService";
import { catalogue } from "../test/msw-tools";
import { Capture } from "./Capture";

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());

const A = "lib-1";
const B = "lib-2";
const A_LINK = "https://www.youtube.com/watch?v=library-a-video";
const B_LINK = "https://www.youtube.com/watch?v=library-b-video";
const A_BASIS = "Consent, recorded for library A";
const A_PROFILE = "https://www.youtube.com/@library-a-channel";
const A_PROJECT = "Library A's project";
const B_PROJECT = "Library B's project";
const A_PAGE = "https://example.test/a-page-for-library-a";
const LINKS = `/projects/${P1}/capture`;
const PAGE_RULES = OPEN_RULES.replace("[downloader]", "[downloader, page_fetch]");
const pageBrowser = { ...catalogue()[0]!, id: "page-browser", group: "capture", installed: true, managed: true, usable: true, components: [] };
const RUN = exampleRun({ projectId: P1, state: "paused" });
const CUT_ACK = `/projects/${P1}/captures/cut-by-lock/acknowledge`;
const CHECK: ScheduledCheckView = { id: "019a6f00-0000-7000-8000-000000000011", url: A_PROFILE, platform: "youtube", title: "An invented channel", every: "weekly", paused: false, running: false, nextDueAt: "2027-12-06T23:30:00Z" };

const links = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Links, one per line" });
const legalBasis = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Legal basis" });
const captureLinks = () => screen.getByRole<HTMLButtonElement>("button", { name: "Capture links" });
const profileBox = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Profile, channel or playlist link" });

interface Sent {
  method: string;
  path: string;
  /** The library the request named, or null. */
  named: string | null;
  refused: boolean;
}

/**
 * The screen on project P1 of library A, with A stated by the stream. `serve(B)` puts library B behind the service
 * without a word on the stream: its project has the same id, another name and its own rules. `sent` is every request as
 * the service received it; a refused one never reaches the mock's own handlers (`m.calls`, `m.bodies`). `holdRefusals`
 * keeps the refusals from then on unanswered until the promise settles.
 */
async function setup(more: CaptureSetup = {}, rules: { a: string; b: string } = { a: STRICT_RULES, b: STRICT_RULES }) {
  let open = A;
  let holding: Promise<void> | undefined;
  const sent: Sent[] = [];
  const governance = { [P1]: rules.a };
  const door = http.all(`${BASE}/*`, async ({ request }) => {
    const named = request.headers.get(LIBRARY_HEADER);
    const refused = named !== null && named !== open;
    sent.push({ method: request.method, path: new URL(request.url).pathname, named, refused });
    if (!refused) return undefined;
    await holding;
    return errorResponse(409, "LIBRARY_CLOSED", LIBRARY_CLOSED_TEXT, "other-library");
  });
  const projects = http.get(`${BASE}/projects`, () => HttpResponse.json({ projects: [{ id: P1, name: open === A ? A_PROJECT : B_PROJECT, encrypted: false, unlocked: true }] }));
  const m = mockCapture({ ...more, governance, extra: [door, projects, ...(more.extra ?? [])] });
  const user = userEvent.setup();
  render(<Capture client={m.client} projectId={P1} />);
  await screen.findByText(A_PROJECT);
  await waitFor(() => expect(m.streams()).toBe(1));
  await waitFor(() => expect(m.queueReads()).toBe(1));
  await waitFor(() => expect(captureLinks().disabled).toBe(false));
  const opened = () => sent.filter((s) => s.path === "/events").length;
  const of = (method: string, path: string) => sent.filter((s) => s.method === method && s.path === path);
  /** The stream was opened again; the service then states its library, as the real one does at every opening. */
  const reopened = async (after: number) => {
    await waitFor(() => expect(opened()).toBeGreaterThan(after));
    await waitFor(() => expect(m.streams()).toBe(1));
    const projectReads = m.settled("GET /projects");
    await act(async () => m.emit("library.state", { open: true, libraryId: open }));
    await waitFor(() => expect(m.settled("GET /projects")).toBeGreaterThan(projectReads));
    await screen.findByText(open === A ? A_PROJECT : B_PROJECT);
    await waitFor(() => expect(captureLinks().disabled).toBe(false));
  };
  const serve = (library: string) => {
    open = library;
    governance[P1] = library === A ? rules.a : rules.b;
  };
  // The first state of the stream: library A.
  await act(async () => m.emit("library.state", { open: true, libraryId: A }));
  await waitFor(() => expect(m.settled("GET /projects")).toBeGreaterThanOrEqual(2));
  await waitFor(() => expect(m.settled(`GET /projects/${P1}/governance`)).toBeGreaterThanOrEqual(2));
  await act(async () => {});
  const holdRefusals = (until: Promise<void>) => {
    holding = until;
  };
  return { m, user, sent, serve, opened, of, reopened, holdRefusals };
}

async function paste(user: ReturnType<typeof userEvent.setup>, link: string) {
  await user.click(links());
  await user.paste(link);
}

/** A held answer, released by the test (or at its end). */
function gate() {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  onTestFinished(release);
  return { held, release };
}

describe("Capture screen — a request names the library on screen (FR-1198)", () => {
  it("Capture links, pressed after another library took the open one's place unheard: named for the library on screen, refused, nothing queued; the stream is opened again and what was typed is gone", async () => {
    const { m, user, serve, opened, of, reopened } = await setup();
    await paste(user, A_LINK);
    await user.type(legalBasis(), A_BASIS);
    serve(B);
    const streams = opened();
    // Opening the stream again is not a lost stream: its notice is never shown, not even for a moment.
    let lostShown = false;
    const watch = new MutationObserver(() => {
      if (document.body.textContent?.includes("Progress updates are not available right now")) lostShown = true;
    });
    watch.observe(document.body, { childList: true, subtree: true, characterData: true });
    onTestFinished(() => watch.disconnect());
    await user.click(captureLinks());
    await waitFor(() => expect(of("POST", LINKS)).toEqual([{ method: "POST", path: LINKS, named: A, refused: true }]));
    expect(m.bodies(`POST ${LINKS}`)).toEqual([]);
    // Said with the sentence this screen already has for a library that closed under a request; it goes with the draft.
    expect((await screen.findAllByRole("alert")).map((a) => a.textContent)).toEqual([LIBRARY_CLOSED_TEXT]);
    await reopened(streams);
    expect(lostShown).toBe(false);
    expect(screen.queryByText(LIBRARY_CLOSED_TEXT)).toBeNull();
    expect(links().value).toBe("");
    expect(legalBasis().value).toBe("");
    // Nothing of the earlier library is sent by a second press either.
    await user.click(captureLinks());
    await waitFor(() => expect(captureLinks().disabled).toBe(false));
    expect(of("POST", LINKS)).toHaveLength(1);
    expect(m.bodies(`POST ${LINKS}`)).toEqual([]);
  });

  /** Each further request of the screen that is not a GET: how the screen is brought to send it, and its path. */
  const others: Array<{ what: string; more?: CaptureSetup; rules?: string; path: string; press: (user: ReturnType<typeof userEvent.setup>, serve: (library: string) => void) => Promise<void> }> = [
    {
      what: "Capture profile (the estimate)",
      path: `/projects/${P1}/capture-estimate`,
      press: async (user, serve) => {
        await user.type(profileBox(), A_PROFILE);
        await user.type(legalBasis(), A_BASIS);
        serve(B);
        await user.click(screen.getByRole("button", { name: "Capture profile" }));
      },
    },
    {
      what: "Start",
      path: `/projects/${P1}/capture-profile`,
      press: async (user, serve) => {
        await user.type(profileBox(), A_PROFILE);
        await user.type(legalBasis(), A_BASIS);
        await user.click(screen.getByRole("button", { name: "Capture profile" }));
        const start = await screen.findByRole("button", { name: "Start" });
        serve(B);
        await user.click(start);
      },
    },
    {
      what: "the acknowledgement for Use my browser session",
      rules: ANON_RULES,
      path: `/projects/${P1}/acknowledge`,
      press: async (user, serve) => {
        await user.click(screen.getByRole("checkbox", { name: "Use my browser session" }));
        const dialog = await screen.findByRole("dialog", { name: "Use your browser session?" });
        serve(B);
        await user.click(within(dialog).getByRole("button", { name: "I understand, use my browser session" }));
      },
    },
    {
      what: "Got it",
      more: { cutByLock: { [P1]: 2 } },
      path: `/projects/${P1}/captures/cut-by-lock/acknowledge`,
      press: async (user, serve) => {
        const got = await screen.findByRole("button", { name: "Got it" });
        serve(B);
        await user.click(got);
      },
    },
    {
      what: "the web page form",
      rules: PAGE_RULES,
      more: { tools: [pageBrowser], pageStatus: () => ({}), pageStart: () => ({ captureId: "934ad13d-97e7-4b41-b5d1-833ebefd1bda" }) },
      path: `/projects/${P1}/page-capture`,
      press: async (_user, serve) => {
        fireEvent.change(await screen.findByLabelText(PAGE_CAPTURE_TEXT.label), { target: { value: A_PAGE } });
        fireEvent.change(screen.getByLabelText(PAGE_CAPTURE_TEXT.legalBasis), { target: { value: A_BASIS } });
        const save = screen.getByRole<HTMLButtonElement>("button", { name: PAGE_CAPTURE_TEXT.save });
        await waitFor(() => expect(save.disabled).toBe(false));
        serve(B);
        fireEvent.click(save);
      },
    },
    {
      what: "removing a scheduled check",
      more: { scheduled: { [P1]: { checks: [CHECK], candidates: [] } } },
      path: `/projects/${P1}/scheduled-checks/${CHECK.id}/remove`,
      press: async (user, serve) => {
        await screen.findByRole("table");
        const remove = screen.getByRole("button", { name: (n) => n.includes(SCHEDULED_CHECK_TEXT.actions.remove) && n.includes(CHECK.title!) });
        serve(B);
        await user.click(remove);
      },
    },
    {
      what: "discarding a download run",
      more: { extra: [http.get(`${BASE}/projects/${P1}/downloads`, () => HttpResponse.json({ runs: [RUN] }))] },
      path: `/projects/${P1}/downloads/${RUN.runId}/discard`,
      press: async (user, serve) => {
        const discard = await screen.findByRole("button", { name: (n) => n.startsWith(RUN_BUTTONS.discard) && n.includes(RUN.title!) });
        serve(B);
        await user.click(discard);
      },
    },
  ];
  it.each(others)("$what, after another library took the open one's place unheard: named for the library on screen, refused, and the stream is opened again", async ({ more, rules, path, press }) => {
    const { m, user, serve, opened, of, reopened } = await setup(more, { a: rules ?? STRICT_RULES, b: rules ?? STRICT_RULES });
    const streams = opened();
    await press(user, serve);
    await waitFor(() => expect(of("POST", path)).toEqual([{ method: "POST", path, named: A, refused: true }]));
    // The open library's service never took it.
    expect(m.calls.filter((c) => c.method === "POST" && c.path === path)).toEqual([]);
    await reopened(streams);
    expect(of("POST", path)).toHaveLength(1);
  });

  it("Start answered by the library on screen, which another then replaces unheard: the schedule's request names the library on screen and is refused; none is set in the other", async () => {
    const hold = gate();
    const { m, user, serve, opened, of, reopened } = await setup({ profileHold: hold.held, scheduled: { [P1]: { checks: [], candidates: [] } } });
    const SCHEDULE = `/projects/${P1}/scheduled-checks`;
    await user.type(profileBox(), A_PROFILE);
    await user.type(legalBasis(), A_BASIS);
    await user.selectOptions(screen.getByLabelText(SCHEDULED_CHECK_TEXT.checkAgain), "weekly");
    await user.click(screen.getByRole("button", { name: "Capture profile" }));
    await user.click(await screen.findByRole("button", { name: "Start" }));
    await waitFor(() => expect(m.bodies(`POST /projects/${P1}/capture-profile`)).toHaveLength(1));
    expect(of("POST", `/projects/${P1}/capture-profile`)).toMatchObject([{ named: A, refused: false }]);
    serve(B);
    const streams = opened();
    hold.release();
    await waitFor(() => expect(of("POST", SCHEDULE)).toEqual([{ method: "POST", path: SCHEDULE, named: A, refused: true }]));
    expect(m.bodies(`POST ${SCHEDULE}`)).toEqual([]);
    await reopened(streams);
    expect(m.bodies(`POST ${SCHEDULE}`)).toEqual([]);
  });

  it("a closing seen on the stream does not take the name away: Got it, pressed after it with another library opened unheard, still names the library on screen and is refused", async () => {
    const { m, user, serve, of } = await setup({ cutByLock: { [P1]: 2 } });
    const got = await screen.findByRole("button", { name: "Got it" });
    // The library closes, and this window hears it; that another is then opened it does not hear.
    await act(async () => m.emit("library.state", { open: false }));
    await waitFor(() => expect(captureLinks().disabled).toBe(true));
    serve(B);
    await user.click(got);
    await waitFor(() => expect(of("POST", CUT_ACK)).toEqual([{ method: "POST", path: CUT_ACK, named: A, refused: true }]));
    expect(m.calls.filter((c) => c.method === "POST" && c.path === CUT_ACK)).toEqual([]);
  });

  it("the stream's word of another library, and a press before the screen has shown it: the press still names the library whose links are on screen", async () => {
    const { m, user, sent, serve, of } = await setup();
    await paste(user, A_LINK);
    await user.type(legalBasis(), A_BASIS);
    serve(B);
    const marker = `/projects/${P1}/captures/a-queue-not-known`;
    // Nothing is rendered until this step ends: the frame is handled, then the button of the earlier render is pressed.
    await act(async () => {
      m.emit("library.state", { open: true, libraryId: B });
      // An event after the frame that the screen answers with a read at once: once that read is seen, the frame was handled.
      m.emit("capture.progress", { queueId: "a-queue-not-known", projectId: P1, done: 0, total: 1, finished: false });
      for (let i = 0; i < 400 && !sent.some((s) => s.path === marker); i++) await new Promise((r) => setTimeout(r, 5));
      expect(sent.some((s) => s.path === marker)).toBe(true);
      expect(links().value).toBe(A_LINK);
      fireEvent.click(captureLinks());
    });
    await waitFor(() => expect(of("POST", LINKS)).toHaveLength(1));
    expect(of("POST", LINKS)).toEqual([{ method: "POST", path: LINKS, named: A, refused: true }]);
    expect(m.bodies(`POST ${LINKS}`)).toEqual([]);
    await screen.findByText(B_PROJECT);
    await waitFor(() => expect(links().value).toBe(""));
  });

  it("once the other library is on screen, a press names that one and is sent once", async () => {
    const { m, user, serve, of } = await setup({}, { a: STRICT_RULES, b: ANON_RULES });
    serve(B);
    await act(async () => m.emit("library.state", { open: true, libraryId: B }));
    await screen.findByText(B_PROJECT);
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Legal basis" })).toBeNull());
    await waitFor(() => expect(captureLinks().disabled).toBe(false));
    await paste(user, B_LINK);
    await user.click(captureLinks());
    await waitFor(() => expect(m.bodies(`POST ${LINKS}`)).toHaveLength(1));
    await waitFor(() => expect(captureLinks().disabled).toBe(false));
    expect(of("POST", LINKS)).toEqual([{ method: "POST", path: LINKS, named: B, refused: false }]);
    expect(m.bodies(`POST ${LINKS}`)).toEqual([{ urls: [B_LINK], options: { transcribeModel: "medium" } }]);
  });

  it("the service back on the library on screen before the stream is open again: what was typed stays, and a second press is sent", async () => {
    const { m, user, serve, opened, of, reopened } = await setup();
    await paste(user, A_LINK);
    await user.type(legalBasis(), A_BASIS);
    serve(B);
    const streams = opened();
    await user.click(captureLinks());
    await waitFor(() => expect(of("POST", LINKS)).toMatchObject([{ named: A, refused: true }]));
    serve(A);
    await reopened(streams);
    expect(links().value).toBe(A_LINK);
    expect(legalBasis().value).toBe(A_BASIS);
    await user.click(captureLinks());
    await waitFor(() => expect(m.bodies(`POST ${LINKS}`)).toHaveLength(1));
    expect(m.bodies(`POST ${LINKS}`)).toEqual([{ urls: [A_LINK], options: { transcribeModel: "medium", legalBasis: A_BASIS } }]);
    expect(of("POST", LINKS).map((s) => [s.named, s.refused])).toEqual([[A, true], [A, false]]);
  });

  it("two refusals at once open the stream again without end to it: a bounded number of streams, one open, and the screen arrives at the open library", async () => {
    const { user, serve, opened, of, reopened } = await setup({ cutByLock: { [P1]: 2 } });
    const got = await screen.findByRole("button", { name: "Got it" });
    await paste(user, A_LINK);
    await user.type(legalBasis(), A_BASIS);
    serve(B);
    const streams = opened();
    await act(async () => {
      fireEvent.click(captureLinks());
      fireEvent.click(got);
    });
    await waitFor(() => expect(of("POST", LINKS)).toHaveLength(1));
    await waitFor(() => expect(of("POST", `/projects/${P1}/captures/cut-by-lock/acknowledge`)).toHaveLength(1));
    await reopened(streams);
    // Past the time a lost stream is tried again after: no further opening follows.
    await new Promise((r) => setTimeout(r, 700));
    expect(opened()).toBeGreaterThan(streams);
    expect(opened()).toBeLessThanOrEqual(streams + 2);
    expect(links().value).toBe("");
  });

  it("a refusal that arrives when the other library is already on screen opens no further stream", async () => {
    const hold = gate();
    const { m, user, serve, opened, of, holdRefusals } = await setup();
    await paste(user, A_LINK);
    await user.type(legalBasis(), A_BASIS);
    serve(B);
    holdRefusals(hold.held);
    await user.click(captureLinks());
    await waitFor(() => expect(of("POST", LINKS)).toEqual([{ method: "POST", path: LINKS, named: A, refused: true }]));
    // The stream tells of the other library before the refusal is answered.
    await act(async () => m.emit("library.state", { open: true, libraryId: B }));
    await screen.findByText(B_PROJECT);
    await waitFor(() => expect(links().value).toBe(""));
    const streams = opened();
    hold.release();
    await new Promise((r) => setTimeout(r, 400));
    expect(opened()).toBe(streams);
    expect(m.streams()).toBe(1);
    expect(screen.queryByText(LIBRARY_CLOSED_TEXT)).toBeNull();
  });

  it("the client that names the library stays one and the same when the library on screen changes: the stream is not opened again for it", async () => {
    const { m, serve, opened } = await setup();
    // Through the first state of the stream (library A) there was one opening.
    expect(opened()).toBe(1);
    serve(B);
    await act(async () => m.emit("library.state", { open: true, libraryId: B }));
    await screen.findByText(B_PROJECT);
    await waitFor(() => expect(captureLinks().disabled).toBe(false));
    await new Promise((r) => setTimeout(r, 200));
    expect(opened()).toBe(1);
    expect(m.streams()).toBe(1);
  });

  it("Got it refused for a library that went: once the open library's project is on screen with its own reminder, the refusal's sentence is not beside it", async () => {
    const { user, serve, opened, of, reopened } = await setup({ cutByLock: { [P1]: 2 } });
    const got = await screen.findByRole("button", { name: "Got it" });
    serve(B);
    const streams = opened();
    await user.click(got);
    await waitFor(() => expect(of("POST", CUT_ACK)).toEqual([{ method: "POST", path: CUT_ACK, named: A, refused: true }]));
    await reopened(streams);
    // The mock tells the same count for the open library: its reminder and its button are there.
    await screen.findByRole("button", { name: "Got it" });
    expect(screen.queryByText(LIBRARY_CLOSED_TEXT)).toBeNull();
    expect(screen.queryAllByRole("alert").map((a) => a.textContent)).toEqual([]);
  });

  it("Got it refused because the library closed under it (no other library named): the sentence stays beside the reminder when a library is opened afterwards, as before", async () => {
    const { m, user, serve, of } = await setup({ cutByLock: { [P1]: 2 }, cutAckAnswer: () => errorResponse(409, "LIBRARY_CLOSED", LIBRARY_CLOSED_TEXT) });
    await user.click(await screen.findByRole("button", { name: "Got it" }));
    await waitFor(() => expect(of("POST", CUT_ACK)).toEqual([{ method: "POST", path: CUT_ACK, named: A, refused: false }]));
    expect((await screen.findAllByRole("alert")).map((a) => a.textContent)).toEqual([LIBRARY_CLOSED_TEXT]);
    serve(B);
    await act(async () => m.emit("library.state", { open: false }));
    await act(async () => m.emit("library.state", { open: true, libraryId: B }));
    await screen.findByText(B_PROJECT);
    await screen.findByRole("button", { name: "Got it" });
    await waitFor(() => expect(captureLinks().disabled).toBe(false));
    expect(screen.queryAllByRole("alert").map((a) => a.textContent)).toEqual([LIBRARY_CLOSED_TEXT]);
  });

  it("no read carries a library's name; after a lost stream comes back on another library, that library's queues are listed", async () => {
    const queue: CaptureQueueDetail = { queueId: "in-b", projectId: P1, kind: "links", startedBy: "extension", done: 0, total: 1, finished: false, startedAt: "2026-11-12T10:00:00.000Z", urls: [B_LINK], items: [] };
    const { m, user, sent, serve, opened, reopened } = await setup({ cutByLock: { [P1]: 1 }, scheduled: { [P1]: { checks: [CHECK], candidates: [] } } });
    await screen.findByRole("table");
    // A change the library on screen takes: named, and answered.
    await user.click(await screen.findByRole("button", { name: "Got it" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Got it" })).toBeNull());
    expect(sent.filter((s) => s.method === "POST")).toEqual([{ method: "POST", path: `/projects/${P1}/captures/cut-by-lock/acknowledge`, named: A, refused: false }]);
    // The stream is lost; the service has library B open when it comes back.
    serve(B);
    m.setQueues([queue]);
    const streams = opened();
    const reads = m.queueReads();
    m.closeStreams();
    await waitFor(() => expect(opened()).toBeGreaterThan(streams), { timeout: 3000 });
    await waitFor(() => expect(m.queueReads()).toBeGreaterThan(reads));
    // Read at the opening, before the stream's first state: B's queue is listed.
    const list = await screen.findByRole("region", { name: "Capture queue" });
    await waitFor(() => expect(within(list).getAllByRole("region")).toHaveLength(1));
    await reopened(streams);
    const gets = sent.filter((s) => s.method === "GET");
    expect(gets.length).toBeGreaterThan(8);
    expect(gets.filter((s) => s.named !== null || s.refused)).toEqual([]);
  });
});
