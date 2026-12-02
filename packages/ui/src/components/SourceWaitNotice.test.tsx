/**
 * FR-783 (R735): the notice on every screen while a change waits on a file whose folder has not answered for more than
 * 30 seconds. The service's side (the event `source.wait`, `library.state.sourceWait`, the stop route) is mocked here in
 * the shapes the plan's T2 produces.
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { GONE_KEYS_KEPT_MINUTES, LIBRARY_FOLDER_GONE_TEXT, type SourceWaitView } from "@ao/shared";
import { ApiClientError, SERVICE_UNREACHABLE, STREAM_LISTEN_AGAIN_MS, type ApiClient } from "../api/client";
import { errorText } from "../api/library";
import { server, serviceError, testClient, url, useMockService } from "../test/service";
import { noAnswerInTime, STREAM_QUIET_TIMEOUT_MS, unreachable, type EventsOptions, type ServiceEvent } from "../api/client";
import {
  L1_LOCK_TEXT,
  L1_TEXT,
  L2_AFTER_MS,
  L2_TEXT,
  N3_TEXT,
  n1Text,
  n2Text,
  S1_TEXT,
  S2_TEXT,
  S3A_TEXT,
  S3B_TEXT,
  s3aText,
  s3bText,
  S4_TEXT,
  S5_TEXT,
  S6_TEXT,
  SourceWaitNotice,
  STOP_FAILED_FALLBACK,
  STOP_WAITING,
  stopWaitingName,
  STOPPING,
} from "./SourceWaitNotice";

useMockService();

const WAIT: SourceWaitView = { id: "w-1", projectId: "p2", project: "Clinic interviews", folder: "Fieldwork audio", stopping: false };
const OPEN = { open: true, libraryId: "lib-1", name: "Thesis library", mode: "read-write", integrityWarnings: [], projectWarnings: {} };
const enc = new TextEncoder();
const frame = (type: string, data: unknown) => enc.encode(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);

/**
 * GET /events as the service answers it: each opening starts with `library.state` holding the wait as it is now (or
 * `opening(n)` when given); `push` sends an event on every open stream, `drop` ends them (the page opens again by itself).
 */
function eventsService(opts: { wait?: SourceWaitView | null; state?: Record<string, unknown>; endAtOnce?: boolean } = {}) {
  let wait: SourceWaitView | null = opts.wait ?? null;
  let n = 0;
  const open = new Set<ReadableStreamDefaultController<Uint8Array>>();
  return {
    handler: http.get(url("/events"), ({ request }) => {
      n++;
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(frame("library.state", opts.state ?? { ...OPEN, sourceWait: wait }));
          if (opts.endAtOnce) return c.close();
          open.add(c);
          request.signal.addEventListener("abort", () => open.delete(c), { once: true });
        },
        cancel() {
          // the page let it go
        },
      });
      return new HttpResponse(body, { headers: { "content-type": "text/event-stream" } });
    }),
    attempts: () => n,
    openNow: () => open.size,
    /** The service's wait changes: `source.wait` on every open stream, and the next opening's state holds it. */
    say(next: SourceWaitView | null, ended?: "given-up") {
      wait = next;
      for (const c of open) c.enqueue(frame("source.wait", { wait: next, ...(ended ? { ended } : {}) }));
    },
    push(type: string, data: unknown) {
      for (const c of open) c.enqueue(frame(type, data));
    },
    drop() {
      for (const c of open) {
        try {
          c.close();
        } catch {
          // cancelled already
        }
      }
      open.clear();
    },
  };
}

/** POST /libraries/source-wait/stop, counted, each body kept. */
function stopRoute(answer: () => { stopped: boolean } = () => ({ stopped: true })) {
  const bodies: unknown[] = [];
  return {
    handler: http.post(url("/libraries/source-wait/stop"), async ({ request }) => {
      bodies.push(await request.json());
      return HttpResponse.json(answer());
    }),
    bodies,
  };
}

const region = () => screen.getByRole("status");
/** The notice's sentence (the region also holds the button). */
const said = () => region().firstElementChild?.textContent ?? "";
const ABOUT = { pathname: "/about", search: "" };

describe("the notice that saving waits on a silent file (FR-783)", () => {
  it("no wait: an empty status region and no button", async () => {
    const ev = eventsService();
    server.use(ev.handler);
    render(<SourceWaitNotice client={testClient()} loc={ABOUT} />);
    await waitFor(() => expect(ev.openNow()).toBe(1));
    // A wait said after the opening would show; none was: the region is there, empty, with no button.
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(region().textContent).toBe("");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("a wait shown on another project's screen: N1 with the project's name as user text, no folder; document.activeElement is unchanged", async () => {
    const ev = eventsService();
    server.use(ev.handler);
    render(
      <>
        <button type="button">Elsewhere</button>
        <SourceWaitNotice client={testClient()} loc={{ pathname: "/governance", search: "?project=p1" }} />
      </>,
    );
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    elsewhere.focus();
    await waitFor(() => expect(ev.openNow()).toBe(1));
    act(() => ev.say({ ...WAIT, project: "دراسة العيادة" }));
    await waitFor(() => expect(said()).toBe(n1Text("دراسة العيادة")));
    expect(n1Text("X")).toBe(
      "The app is waiting for a file that is being brought into “X”. Its folder has not answered for more than 30 seconds, and until it does, nothing can be saved in any project. A file on a network or cloud drive may still be on its way.",
    );
    expect(region().textContent).not.toContain("Fieldwork audio");
    // The project's name is the person's own text, with its own direction.
    const name = [...region().querySelectorAll('[dir="auto"]')].map((e) => e.textContent);
    expect(name).toEqual(["دراسة العيادة"]);
    expect(region().className).toContain("ao-banner--warn");
    const stop = screen.getByRole("button", { name: stopWaitingName("دراسة العيادة") });
    expect(stopWaitingName("X")).toBe("Stop waiting for the file being brought into X");
    expect(stop.textContent).toBe(STOP_WAITING);
    expect(STOP_WAITING).toBe("Stop waiting");
    expect(document.activeElement).toBe(elsewhere);
  });

  it("on that project's own screen (?project=): N2 with the folder", async () => {
    const ev = eventsService({ wait: WAIT });
    server.use(ev.handler);
    render(<SourceWaitNotice client={testClient()} loc={{ pathname: "/", search: "?project=p2" }} />);
    await waitFor(() => expect(said()).toBe(n2Text("Fieldwork audio", "Clinic interviews")));
    expect(n2Text("F", "P")).toBe(
      "The app is waiting for a file from the folder “F” that is being brought into “P”. The folder has not answered for more than 30 seconds, and until it does, nothing can be saved in any project. A file on a network or cloud drive may still be on its way.",
    );
    expect([...region().querySelectorAll('[dir="auto"]')].map((e) => e.textContent)).toEqual(["Fieldwork audio", "Clinic interviews"]);
    // Without a folder (a locked encrypted project, a file in the library's own folder): N1, on its own screen too.
    act(() => {
      const { folder: _f, ...noFolder } = WAIT;
      ev.say(noFolder);
    });
    await waitFor(() => expect(said()).toBe(n1Text("Clinic interviews")));
  });

  it("Stop waiting: one POST with the id on a double click; the button reads Stopping… and is disabled", async () => {
    const ev = eventsService({ wait: WAIT });
    const stop = stopRoute();
    server.use(ev.handler, stop.handler);
    const user = userEvent.setup();
    render(<SourceWaitNotice client={testClient()} loc={ABOUT} />);
    const button = await screen.findByRole("button", { name: stopWaitingName("Clinic interviews") });
    await user.dblClick(button);
    await waitFor(() => expect(stop.bodies).toEqual([{ id: "w-1" }]));
    expect(button.textContent).toBe(STOPPING);
    expect(STOPPING).toBe("Stopping…");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    // Pressed again while stopping: still one request; focus stays on the button.
    await user.click(button);
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(stop.bodies).toHaveLength(1);
    expect(document.activeElement).toBe(button);
  });

  it("{ stopped: false } (the wait had ended meanwhile): the button is offered again", async () => {
    const ev = eventsService({ wait: WAIT });
    const stop = stopRoute(() => ({ stopped: false }));
    server.use(ev.handler, stop.handler);
    const user = userEvent.setup();
    render(<SourceWaitNotice client={testClient()} loc={ABOUT} />);
    const button = await screen.findByRole("button", { name: stopWaitingName("Clinic interviews") });
    await user.click(button);
    await waitFor(() => expect(button.textContent).toBe(STOP_WAITING));
    expect(button.getAttribute("aria-disabled")).toBeNull();
    expect(stop.bodies).toHaveLength(1);
  });

  it("stopping true from the service: Stopping… with no request", async () => {
    const ev = eventsService({ wait: { ...WAIT, stopping: true } });
    const stop = stopRoute();
    server.use(ev.handler, stop.handler);
    const user = userEvent.setup();
    render(<SourceWaitNotice client={testClient()} loc={ABOUT} />);
    await waitFor(() => expect(region().textContent).toContain(STOPPING));
    const button = screen.getByRole("button", { name: STOPPING });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    await user.click(button);
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(stop.bodies).toEqual([]);
  });

  it("wait null with no 'ended': the notice goes with no sentence", async () => {
    const ev = eventsService({ wait: WAIT });
    server.use(ev.handler);
    render(<SourceWaitNotice client={testClient()} loc={ABOUT} />);
    await waitFor(() => expect(said()).toBe(n1Text("Clinic interviews")));
    act(() => ev.say(null));
    await waitFor(() => expect(region().textContent).toBe(""));
    expect(screen.queryByRole("button")).toBeNull();
    expect(region().className).not.toContain("ao-banner");
  });

  it("a give-up this window did not ask for (a lock, the close): the notice goes with no sentence", async () => {
    const ev = eventsService({ wait: { ...WAIT, stopping: true } });
    server.use(ev.handler);
    render(<SourceWaitNotice client={testClient()} loc={ABOUT} />);
    await waitFor(() => expect(region().textContent).toContain(STOPPING));
    act(() => ev.say(null, "given-up"));
    await waitFor(() => expect(region().textContent).toBe(""));
  });

  it("after this window's stop, ended 'given-up': N3; gone after a navigation", async () => {
    const ev = eventsService({ wait: WAIT });
    const stop = stopRoute();
    server.use(ev.handler, stop.handler);
    const user = userEvent.setup();
    const client = testClient();
    const view = render(<SourceWaitNotice client={client} loc={ABOUT} />);
    await user.click(await screen.findByRole("button", { name: stopWaitingName("Clinic interviews") }));
    await waitFor(() => expect(stop.bodies).toHaveLength(1));
    act(() => ev.say({ ...WAIT, stopping: true }));
    act(() => ev.say(null, "given-up"));
    await waitFor(() => expect(said()).toBe(N3_TEXT));
    expect(N3_TEXT).toBe("The app has stopped waiting for that file. Nothing of it was saved.");
    expect(screen.queryByRole("button")).toBeNull();
    // Still there after a re-render on the same screen…
    view.rerender(<SourceWaitNotice client={client} loc={{ ...ABOUT }} />);
    expect(said()).toBe(N3_TEXT);
    // …and gone once the person leaves it; the stream was not opened again for it.
    view.rerender(<SourceWaitNotice client={client} loc={{ pathname: "/settings/appearance", search: "" }} />);
    expect(region().textContent).toBe("");
    view.rerender(<SourceWaitNotice client={client} loc={ABOUT} />);
    expect(region().textContent).toBe("");
    expect(ev.attempts()).toBe(1);
  });

  it("a lost stream clears the notice; the reopened stream's library.state brings it back", async () => {
    const ev = eventsService({ wait: WAIT });
    server.use(ev.handler);
    render(<SourceWaitNotice client={testClient()} loc={ABOUT} listenAgainMs={200} />);
    await waitFor(() => expect(said()).toBe(n1Text("Clinic interviews")));
    act(() => ev.drop());
    await waitFor(() => expect(region().textContent).toBe(""));
    expect(ev.attempts()).toBe(1);
    await waitFor(() => expect(ev.attempts()).toBe(2));
    await waitFor(() => expect(said()).toBe(n1Text("Clinic interviews")));
  });

  it("library.state open: false clears it", async () => {
    const ev = eventsService({ wait: WAIT });
    server.use(ev.handler);
    render(<SourceWaitNotice client={testClient()} loc={ABOUT} />);
    await waitFor(() => expect(said()).toBe(n1Text("Clinic interviews")));
    act(() => ev.push("library.state", { open: false }));
    await waitFor(() => expect(region().textContent).toBe(""));
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("a stale stop answer, after the wait it named was replaced, changes nothing of the new wait", async () => {
    const ev = eventsService({ wait: WAIT });
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    server.use(
      ev.handler,
      http.post(url("/libraries/source-wait/stop"), async () => {
        await held;
        return HttpResponse.json({ stopped: false });
      }),
    );
    const user = userEvent.setup();
    render(<SourceWaitNotice client={testClient()} loc={ABOUT} />);
    try {
      await user.click(await screen.findByRole("button", { name: stopWaitingName("Clinic interviews") }));
      act(() => ev.say({ ...WAIT, id: "w-2", project: "Dissertation", projectId: "p1" }));
      const next = await screen.findByRole("button", { name: stopWaitingName("Dissertation") });
      expect(next.textContent).toBe(STOP_WAITING);
    } finally {
      release();
    }
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(screen.getByRole("button", { name: stopWaitingName("Dissertation") }).textContent).toBe(STOP_WAITING);
  });
});

describe("no library open (the chooser)", () => {
  // The service answers GET /events with 200 and `library.state` { open: false } when no library is open
  // (apps/library-service/src/routes/libraries.ts, state.ts libraryState), then keeps the stream open with its keep-alive.
  it("the stream stays open: no sentence, and no second opening", async () => {
    const ev = eventsService({ state: { open: false } });
    server.use(ev.handler);
    render(<SourceWaitNotice client={testClient()} loc={{ pathname: "/", search: "" }} />);
    await waitFor(() => expect(ev.openNow()).toBe(1));
    await act(() => new Promise((r) => setTimeout(r, 300)));
    expect(region().textContent).toBe("");
    expect(ev.attempts()).toBe(1);
  });

  it("a stream that ends at once is opened again no faster than the screens' own pause", async () => {
    const ev = eventsService({ state: { open: false }, endAtOnce: true });
    server.use(ev.handler);
    const start = performance.now();
    const seen: number[] = [];
    render(<SourceWaitNotice client={testClient()} loc={{ pathname: "/", search: "" }} />);
    await waitFor(() => expect(ev.attempts()).toBe(1));
    seen.push(performance.now() - start);
    await waitFor(() => expect(ev.attempts()).toBe(2), { timeout: STREAM_LISTEN_AGAIN_MS * 3 });
    seen.push(performance.now() - start);
    expect(seen[1]! - seen[0]!).toBeGreaterThanOrEqual(STREAM_LISTEN_AGAIN_MS - 100);
    expect(STREAM_LISTEN_AGAIN_MS).toBe(2_000);
    expect(region().textContent).toBe("");
  });
});

/** POST /libraries/source-wait/stop held per request until the test answers it (each answer given in order). */
function heldStops() {
  const asks: Array<{ id: string; answer: (r: Response) => void }> = [];
  const pending = new Set<() => void>();
  onTestFinishedRelease(pending);
  return {
    handler: http.post(url("/libraries/source-wait/stop"), async ({ request }) => {
      const { id } = (await request.json()) as { id: string };
      return new Promise<Response>((resolve) => {
        const answer = (r: Response) => {
          pending.delete(fallback);
          resolve(r);
        };
        const fallback = () => resolve(HttpResponse.json({ stopped: false }));
        pending.add(fallback);
        asks.push({ id, answer });
      });
    }),
    asks,
  };
}
function onTestFinishedRelease(pending: Set<() => void>) {
  onTestFinished(() => {
    for (const f of pending) f();
  });
}

const tick = (ms = 30) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

describe("focus when the button leaves (R744 I1)", () => {
  type Way = "N3" | "answered" | "closed" | "lost";
  const leave = async (way: Way, ev: ReturnType<typeof eventsService>) => {
    if (way === "N3") {
      act(() => ev.say({ ...WAIT, stopping: true }));
      act(() => ev.say(null, "given-up"));
      await waitFor(() => expect(said()).toBe(N3_TEXT));
    } else {
      if (way === "answered") act(() => ev.say(null));
      if (way === "closed") act(() => ev.push("library.state", { open: false }));
      if (way === "lost") act(() => ev.drop());
      await waitFor(() => expect(region().textContent).toBe(""));
    }
  };
  const ways: Way[] = ["N3", "answered", "closed", "lost"];
  const cases = ways.flatMap((way) => (["the button", "another control", "the body"] as const).map((on) => [way, on] as const));

  it.each(cases)("%s, with focus on %s", async (way, on) => {
    const ev = eventsService({ wait: WAIT });
    const stop = stopRoute();
    server.use(ev.handler, stop.handler);
    const user = userEvent.setup();
    render(
      <>
        <button type="button">Elsewhere</button>
        <SourceWaitNotice client={testClient()} loc={ABOUT} listenAgainMs={60_000} />
        <nav aria-label="Library">
          <a href="/">Back to library</a>
        </nav>
      </>,
    );
    const button = await screen.findByRole("button", { name: stopWaitingName("Clinic interviews") });
    await user.click(button);
    await waitFor(() => expect(stop.bodies).toHaveLength(1));
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    if (on === "another control") elsewhere.focus();
    if (on === "the body") (document.activeElement as HTMLElement).blur();
    const before = document.activeElement;
    expect(before).toBe(on === "the button" ? button : on === "another control" ? elsewhere : document.body);
    await leave(way, ev);
    if (on === "the button") expect(document.activeElement).toBe(screen.getByRole("link", { name: "Back to library" }));
    else expect(document.activeElement).toBe(before);
    expect(region().contains(document.activeElement)).toBe(false);
  });

  it("an element after the notice that does not take focus is passed over, and nothing is scrolled", async () => {
    const ev = eventsService({ wait: WAIT });
    server.use(ev.handler);
    render(
      <>
        <SourceWaitNotice client={testClient()} loc={ABOUT} />
        <a href="/">Not focusable here</a>
        <button type="button">Next</button>
      </>,
    );
    const button = await screen.findByRole("button", { name: stopWaitingName("Clinic interviews") });
    const refuses = screen.getByRole("link", { name: "Not focusable here" });
    const refused = vi.spyOn(refuses, "focus").mockImplementation(() => {}); // as a browser does for a hidden or inert element
    const next = screen.getByRole("button", { name: "Next" });
    const taken = vi.spyOn(next, "focus");
    button.focus();
    act(() => ev.say(null));
    await waitFor(() => expect(region().textContent).toBe(""));
    expect(refused).toHaveBeenCalledWith({ preventScroll: true });
    expect(taken).toHaveBeenCalledWith({ preventScroll: true });
    expect(document.activeElement).toBe(next);
  });

  it("with nothing focusable after the notice, focus goes to the screen's main heading, made focusable", async () => {
    const ev = eventsService({ wait: WAIT });
    server.use(ev.handler);
    render(
      <>
        <SourceWaitNotice client={testClient()} loc={ABOUT} />
        <main>
          <h1>About</h1>
          <p>Words only.</p>
        </main>
      </>,
    );
    const button = await screen.findByRole("button", { name: stopWaitingName("Clinic interviews") });
    button.focus();
    act(() => ev.say(null));
    await waitFor(() => expect(region().textContent).toBe(""));
    const heading = screen.getByRole("heading", { name: "About" });
    expect(document.activeElement).toBe(heading);
    expect(heading.getAttribute("tabindex")).toBe("-1");
  });
});

describe("a stop that fails is said (R744 I2)", () => {
  const failedText = () => region().querySelector(".ao-source-wait__failed")?.textContent ?? "";

  it("the service's own sentence, through errorText; the button is offered again", async () => {
    const ev = eventsService({ wait: WAIT });
    server.use(ev.handler, http.post(url("/libraries/source-wait/stop"), () => serviceError(503, "UNAVAILABLE", "The service is busy.")));
    const user = userEvent.setup();
    render(<SourceWaitNotice client={testClient()} loc={ABOUT} />);
    const button = await screen.findByRole("button", { name: stopWaitingName("Clinic interviews") });
    await user.click(button);
    const expected = errorText(new ApiClientError(503, { code: "UNAVAILABLE", message: "The service is busy." }), STOP_FAILED_FALLBACK);
    await waitFor(() => expect(failedText()).toBe(expected));
    expect(expected).toContain("The service is busy.");
    expect(region().querySelector(".ao-source-wait__failed [dir='auto']")?.textContent).toBe(expected);
    expect(button.textContent).toBe(STOP_WAITING);
    // After the button, inside the notice.
    expect(button.compareDocumentPosition(region().querySelector(".ao-source-wait__failed")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("not reached: 'The library service could not be reached.'", async () => {
    const ev = eventsService({ wait: WAIT });
    server.use(ev.handler, http.post(url("/libraries/source-wait/stop"), () => HttpResponse.error()));
    const user = userEvent.setup();
    render(<SourceWaitNotice client={testClient()} loc={ABOUT} />);
    await user.click(await screen.findByRole("button", { name: stopWaitingName("Clinic interviews") }));
    await waitFor(() => expect(failedText()).toBe(SERVICE_UNREACHABLE));
  });

  it("any other failure: the fallback 'Waiting could not be stopped.'", async () => {
    const ev = eventsService({ wait: WAIT });
    server.use(ev.handler);
    const base = testClient();
    const client: ApiClient = { ...base, request: () => Promise.reject(new Error("broken")) };
    const user = userEvent.setup();
    render(<SourceWaitNotice client={client} loc={ABOUT} />);
    await user.click(await screen.findByRole("button", { name: stopWaitingName("Clinic interviews") }));
    await waitFor(() => expect(failedText()).toBe(STOP_FAILED_FALLBACK));
    expect(STOP_FAILED_FALLBACK).toBe("Waiting could not be stopped.");
  });

  type Clear = "another wait" | "stopping changes" | "the wait ends" | "the stream is lost" | "pressed again";
  it.each<Clear>(["another wait", "stopping changes", "the wait ends", "the stream is lost", "pressed again"])("cleared when %s", async (how) => {
    const ev = eventsService({ wait: WAIT });
    let n = 0;
    server.use(
      ev.handler,
      http.post(url("/libraries/source-wait/stop"), () => (++n === 1 ? serviceError(503, "UNAVAILABLE", "The service is busy.") : HttpResponse.json({ stopped: true }))),
    );
    const user = userEvent.setup();
    render(<SourceWaitNotice client={testClient()} loc={ABOUT} listenAgainMs={200} />);
    const button = await screen.findByRole("button", { name: stopWaitingName("Clinic interviews") });
    await user.click(button);
    await waitFor(() => expect(failedText()).toContain("The service is busy."));
    if (how === "another wait") act(() => ev.say({ ...WAIT, id: "w-2" }));
    if (how === "stopping changes") act(() => ev.say({ ...WAIT, stopping: true }));
    if (how === "the wait ends") act(() => ev.say(null));
    if (how === "the stream is lost") act(() => ev.drop());
    if (how === "pressed again") {
      // The second press is answered { stopped: true }, which says nothing: only the press can have cleared it.
      await user.click(button);
      await waitFor(() => expect(n).toBe(2));
    }
    await waitFor(() => expect(failedText()).toBe(""));
    if (how === "the stream is lost") {
      // The reopened stream brings the wait back, without the old failure.
      await waitFor(() => expect(said()).toBe(n1Text("Clinic interviews")));
      expect(failedText()).toBe("");
    }
  });

  it("a late failure of wait A shows nothing over wait B", async () => {
    const ev = eventsService({ wait: WAIT });
    const stops = heldStops();
    server.use(ev.handler, stops.handler);
    const user = userEvent.setup();
    render(<SourceWaitNotice client={testClient()} loc={ABOUT} />);
    await user.click(await screen.findByRole("button", { name: stopWaitingName("Clinic interviews") }));
    await waitFor(() => expect(stops.asks).toHaveLength(1));
    act(() => ev.say({ ...WAIT, id: "w-2", project: "Dissertation", projectId: "p1" }));
    await screen.findByRole("button", { name: stopWaitingName("Dissertation") });
    stops.asks[0]!.answer(serviceError(503, "UNAVAILABLE", "The service is busy."));
    await tick(50);
    expect(failedText()).toBe("");
    expect(screen.getByRole("button", { name: stopWaitingName("Dissertation") }).textContent).toBe(STOP_WAITING);
  });
});

describe("answers that come late (R744 M2)", () => {
  it.each(["a failure", "{ stopped: false }"])("A pressed, replaced by B, B pressed; A's late %s leaves B Stopping… and sends no second request for B", async (late) => {
    const ev = eventsService({ wait: WAIT });
    const stops = heldStops();
    server.use(ev.handler, stops.handler);
    const user = userEvent.setup();
    render(<SourceWaitNotice client={testClient()} loc={ABOUT} />);
    await user.click(await screen.findByRole("button", { name: stopWaitingName("Clinic interviews") }));
    await waitFor(() => expect(stops.asks).toHaveLength(1));
    act(() => ev.say({ ...WAIT, id: "w-2", project: "Dissertation", projectId: "p1" }));
    const b = await screen.findByRole("button", { name: stopWaitingName("Dissertation") });
    await user.click(b);
    await waitFor(() => expect(stops.asks.map((a) => a.id)).toEqual(["w-1", "w-2"]));
    expect(b.textContent).toBe(STOPPING);
    stops.asks[0]!.answer(late === "a failure" ? serviceError(503, "UNAVAILABLE", "The service is busy.") : HttpResponse.json({ stopped: false }));
    await tick(50);
    expect(b.textContent).toBe(STOPPING);
    expect(b.getAttribute("aria-disabled")).toBe("true");
    await user.click(b);
    await tick(50);
    expect(stops.asks.map((a) => a.id)).toEqual(["w-1", "w-2"]);
    expect(failedText2()).toBe("");
  });
  const failedText2 = () => region().querySelector(".ao-source-wait__failed")?.textContent ?? "";
});

describe("the quiet limit (R744 M3)", () => {
  it("a stream open and silent past the limit is given up: the notice cleared, the stream opened again after the pause, the wait back", async () => {
    const ev = eventsService({ wait: WAIT });
    server.use(ev.handler);
    render(<SourceWaitNotice client={testClient()} loc={ABOUT} streamQuietMs={300} listenAgainMs={400} />);
    await waitFor(() => expect(said()).toBe(n1Text("Clinic interviews")));
    const shown = performance.now();
    await waitFor(() => expect(region().textContent).toBe(""), { timeout: 3000 });
    const cleared = performance.now();
    expect(cleared - shown).toBeGreaterThanOrEqual(250);
    expect(ev.attempts()).toBe(1);
    await waitFor(() => expect(ev.attempts()).toBe(2), { timeout: 3000 });
    expect(performance.now() - cleared).toBeGreaterThanOrEqual(300);
    await waitFor(() => expect(said()).toBe(n1Text("Clinic interviews")));
  });
});

/**
 * FR-786 (R758): the library's own folder not answering (L1, said by the service as `libraryFolder`), and the service
 * itself not answering (L2, seen by the notice's own stream: two no-answers in a row, ruling 4).
 */
const FOLDER = { lockWaiting: false };

/** Every text the region held, in order, from now on (a sentence shown between two checks is not missed). */
function regionHistory() {
  const seen: string[] = [region().textContent ?? ""];
  const mo = new MutationObserver(() => {
    const t = region().textContent ?? "";
    if (seen[seen.length - 1] !== t) seen.push(t);
  });
  mo.observe(region(), { subtree: true, childList: true, characterData: true });
  onTestFinished(() => mo.disconnect());
  return seen;
}

/**
 * GET /events, each attempt (n from 1) answered by `attempt(n)`: "hang" (never opens until the test ends), "fail" (a
 * network error: could not be reached), "end" (opens and ends with no frame), or the frames of a stream left open.
 */
function attemptsService(attempt: (n: number) => "hang" | "fail" | "end" | Array<{ type: string; data: unknown }>) {
  let n = 0;
  const open = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const held = new Set<() => void>();
  onTestFinished(() => {
    for (const f of held) f();
  });
  return {
    handler: http.get(url("/events"), async ({ request }) => {
      const a = attempt(++n);
      if (a === "hang") {
        await new Promise<void>((r) => {
          const done = () => (held.delete(done), r());
          held.add(done);
          request.signal.addEventListener("abort", done, { once: true });
        });
        return HttpResponse.error();
      }
      if (a === "fail") return HttpResponse.error();
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          if (a === "end") return c.close();
          for (const e of a) c.enqueue(frame(e.type, e.data));
          open.add(c);
          request.signal.addEventListener("abort", () => open.delete(c), { once: true });
        },
      });
      return new HttpResponse(body, { headers: { "content-type": "text/event-stream" } });
    }),
    attempts: () => n,
    push(type: string, data: unknown) {
      for (const c of open) c.enqueue(frame(type, data));
    },
  };
}

describe("the library's folder not answering (FR-786, L1)", () => {
  it("the sentences, word for word (R758 ruling 5)", () => {
    expect(L1_TEXT).toBe(
      "The folder your library is kept in has not answered for more than 30 seconds. Until it answers, nothing can be saved in any project, and some screens may not load. If the library is on a network drive or an external disk, check that it is connected and can be reached; the app goes on by itself when the folder answers.",
    );
    expect(L1_LOCK_TEXT).toBe("A project you locked is shown as locked, but its key stays in the app's memory until the folder answers or you quit the app.");
    expect(L2_TEXT).toBe(
      "The app's library service has not answered for more than a minute. This can happen when the folder your library is kept in stops answering, for example on a network drive or an external disk that is no longer connected. Check that it is connected and can be reached; the app goes on by itself when it answers. If it does not, quit the app: quitting can then take up to a minute and a half, and a change that could not be finished is undone the next time the library is opened.",
    );
    expect(L2_AFTER_MS).toBe(STREAM_QUIET_TIMEOUT_MS);
  });

  it.each([ABOUT, { pathname: "/", search: "?project=p2" }, { pathname: "/governance", search: "?project=p1" }])(
    "the library's folder not answering (library.state): L1 on any screen, no button; document.activeElement unchanged (%o)",
    async (loc) => {
      const ev = eventsService({ state: { ...OPEN, sourceWait: null, libraryFolder: FOLDER } });
      server.use(ev.handler);
      render(
        <>
          <button type="button">Elsewhere</button>
          <SourceWaitNotice client={testClient()} loc={loc} />
        </>,
      );
      const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
      elsewhere.focus();
      await waitFor(() => expect(region().textContent).toBe(L1_TEXT));
      expect(region().className).toContain("ao-banner--warn");
      expect(region().querySelector("button")).toBeNull();
      expect(document.activeElement).toBe(elsewhere);
    },
  );

  it("lockWaiting: L1 and then the lock sentence", async () => {
    const ev = eventsService({ state: { ...OPEN, sourceWait: null, libraryFolder: { lockWaiting: true } } });
    server.use(ev.handler);
    render(<SourceWaitNotice client={testClient()} loc={ABOUT} />);
    await waitFor(() => expect(region().textContent).toBe(`${L1_TEXT} ${L1_LOCK_TEXT}`));
    expect(said()).toBe(L1_TEXT);
    // The lock sentence goes when no lock waits any more; L1 stays.
    act(() => ev.push("source.wait", { libraryFolder: FOLDER }));
    await waitFor(() => expect(region().textContent).toBe(L1_TEXT));
    expect(region().querySelector("button")).toBeNull();
  });

  it("L1 and a source wait together: L1 only, no Stop waiting; the folder answers: N1 back with its button", async () => {
    const ev = eventsService({ state: { ...OPEN, sourceWait: WAIT, libraryFolder: FOLDER } });
    server.use(ev.handler);
    render(<SourceWaitNotice client={testClient()} loc={ABOUT} />);
    await waitFor(() => expect(region().textContent).toBe(L1_TEXT));
    expect(screen.queryByRole("button")).toBeNull();
    act(() => ev.push("source.wait", { libraryFolder: null }));
    await waitFor(() => expect(said()).toBe(n1Text("Clinic interviews")));
    expect(screen.getByRole("button", { name: stopWaitingName("Clinic interviews") }).textContent).toBe(STOP_WAITING);
  });

  it("a source.wait frame with only libraryFolder leaves the source wait as it was, and one with only wait leaves the folder as it was", async () => {
    const ev = eventsService({ wait: WAIT });
    server.use(ev.handler);
    render(<SourceWaitNotice client={testClient()} loc={ABOUT} />);
    await waitFor(() => expect(said()).toBe(n1Text("Clinic interviews")));
    act(() => ev.push("source.wait", { libraryFolder: FOLDER }));
    await waitFor(() => expect(region().textContent).toBe(L1_TEXT));
    act(() => ev.push("source.wait", { libraryFolder: null }));
    // The wait was kept under L1.
    await waitFor(() => expect(said()).toBe(n1Text("Clinic interviews")));
    act(() => ev.push("source.wait", { libraryFolder: FOLDER }));
    await waitFor(() => expect(region().textContent).toBe(L1_TEXT));
    // A frame with only `wait` (the wait ends): the folder is as it was.
    act(() => ev.say(null));
    await tick(50);
    expect(region().textContent).toBe(L1_TEXT);
    act(() => ev.push("source.wait", { libraryFolder: null }));
    await waitFor(() => expect(region().textContent).toBe(""));
  });

  it("library.state open: false with libraryFolder: L1 stays; without it: cleared", async () => {
    const ev = eventsService({ state: { ...OPEN, sourceWait: WAIT, libraryFolder: FOLDER } });
    server.use(ev.handler);
    render(<SourceWaitNotice client={testClient()} loc={ABOUT} />);
    await waitFor(() => expect(region().textContent).toBe(L1_TEXT));
    // The library's close has not returned: L1 stays; the source wait is cleared.
    act(() => ev.push("library.state", { open: false, libraryFolder: FOLDER }));
    await tick(50);
    expect(region().textContent).toBe(L1_TEXT);
    act(() => ev.push("library.state", { open: false }));
    await waitFor(() => expect(region().textContent).toBe(""));
    expect(screen.queryByRole("button")).toBeNull();
  });
});

/**
 * The notice's own stream, scripted attempt by attempt (no timer of the client's runs): each `events()` call is an
 * attempt that waits for the test to `open()` it, send a `frame`, give it up for no answer (`noAnswer()`, what the
 * client throws at its opening or quiet limit), `refuse()` it (could not be reached) or `end()` it.
 */
function scriptedEvents() {
  type Step = { kind: "frame"; e: ServiceEvent } | { kind: "throw"; err: unknown } | { kind: "end" };
  const attempts: Array<{ open(): void; frame(type: string, data: unknown): void; noAnswer(): void; refuse(): void; end(): void }> = [];
  async function* events(o: EventsOptions = {}): AsyncGenerator<ServiceEvent, void, undefined> {
    const queue: Step[] = [];
    let wake: (() => void) | undefined;
    const put = (x: Step) => {
      queue.push(x);
      wake?.();
    };
    attempts.push({
      open: () => o.onOpen?.(),
      frame: (type, data) => put({ kind: "frame", e: { type, data } }),
      noAnswer: () => put({ kind: "throw", err: noAnswerInTime() }),
      refuse: () => put({ kind: "throw", err: unreachable() }),
      end: () => put({ kind: "end" }),
    });
    o.signal?.addEventListener("abort", () => put({ kind: "end" }), { once: true });
    for (;;) {
      while (queue.length === 0) await new Promise<void>((r) => (wake = r));
      const x = queue.shift()!;
      if (x.kind === "end") return;
      if (x.kind === "throw") throw x.err;
      yield x.e;
    }
  }
  return {
    client: { ...testClient(), events } as ApiClient,
    attempts: () => attempts.length,
    at: (n: number) => attempts[n - 1]!,
  };
}

describe("the service not answering (FR-786, L2; R758 ruling 4: two no-answers in a row)", () => {
  it.each(["with L1", "with N1 only"] as const)(
    "the quiet limit (R744 M3), amended (%s): after one no-answer no L2 (L1 stays, the source notice is cleared); the next attempt not opened within its limit: L2; the stream opened again takes it away",
    async (start) => {
      let clock = 1_000;
      const s = scriptedEvents();
      const first = { ...OPEN, sourceWait: WAIT, ...(start === "with L1" ? { libraryFolder: FOLDER } : {}) };
      render(<SourceWaitNotice client={s.client} loc={ABOUT} streamQuietMs={60_000} listenAgainMs={1} now={() => clock} />);
      await waitFor(() => expect(s.attempts()).toBe(1));
      act(() => {
        s.at(1).open();
        s.at(1).frame("library.state", first);
      });
      const shown = start === "with L1" ? L1_TEXT : n1Text("Clinic interviews");
      await waitFor(() => expect(region().textContent?.startsWith(shown)).toBe(true));
      const seen = regionHistory();
      // The first stream given up at its quiet limit, a minute after the last piece heard.
      clock += 60_000;
      act(() => s.at(1).noAnswer());
      await waitFor(() => expect(s.attempts()).toBe(2));
      expect(region().textContent).toBe(start === "with L1" ? L1_TEXT : "");
      expect(screen.queryByRole("button")).toBeNull();
      // The second attempt not opened within its limit (the pause and 20 s later): L2, alone.
      clock += 22_000;
      act(() => s.at(2).noAnswer());
      await waitFor(() => expect(s.attempts()).toBe(3));
      expect(region().textContent).toBe(L2_TEXT);
      expect(region().className).toContain("ao-banner--warn");
      expect(screen.queryByRole("button")).toBeNull();
      expect(seen).toEqual(start === "with L1" ? [L1_TEXT, L2_TEXT] : [seen[0], "", L2_TEXT]);
      // The third attempt opens: its library.state takes L2 away and says what holds.
      act(() => {
        s.at(3).open();
        s.at(3).frame("library.state", { ...OPEN, sourceWait: WAIT });
      });
      await waitFor(() => expect(said()).toBe(n1Text("Clinic interviews")));
      expect(s.attempts()).toBe(3);
      expect(screen.getByRole("button", { name: stopWaitingName("Clinic interviews") })).toBeTruthy();
    },
  );

  it("a stream not opened within its limit: L2 only once nothing has been heard for streamQuietMs; before that nothing is said", async () => {
    let clock = 1_000;
    let opens = false;
    const ev = attemptsService(() => (opens ? [{ type: "library.state", data: { ...OPEN, sourceWait: null } }] : "hang"));
    server.use(ev.handler);
    render(<SourceWaitNotice client={testClient()} loc={ABOUT} streamOpenMs={100} listenAgainMs={100} streamQuietMs={60_000} now={() => clock} />);
    const seen = regionHistory();
    // Three attempts given up for no answer (two in a row and more), but nothing has been silent for a minute yet.
    await waitFor(() => expect(ev.attempts()).toBeGreaterThanOrEqual(4), { timeout: 5000 });
    expect(seen).toEqual([""]);
    // A minute with nothing heard, by the component's clock: the next no-answer says L2.
    clock += 60_000;
    await waitFor(() => expect(region().textContent).toBe(L2_TEXT), { timeout: 3000 });
    expect(screen.queryByRole("button")).toBeNull();
    // The next opened stream's first frame takes L2 away.
    opens = true;
    await waitFor(() => expect(region().textContent).toBe(""), { timeout: 3000 });
    expect(seen).toEqual(["", L2_TEXT, ""]);
  });

  it.each(["refused", "ended"] as const)("a stream %s clears everything as before, and starts the count again: no L2", async (how) => {
    let clock = 1_000;
    const s = scriptedEvents();
    render(<SourceWaitNotice client={s.client} loc={ABOUT} streamQuietMs={60_000} listenAgainMs={1} now={() => clock} />);
    await waitFor(() => expect(s.attempts()).toBe(1));
    act(() => {
      s.at(1).open();
      s.at(1).frame("library.state", { ...OPEN, sourceWait: WAIT, libraryFolder: FOLDER });
    });
    await waitFor(() => expect(region().textContent).toBe(L1_TEXT));
    const seen = regionHistory();
    // 1: given up at its quiet limit (one no-answer; L1 stays).
    clock += 60_000;
    act(() => s.at(1).noAnswer());
    await waitFor(() => expect(s.attempts()).toBe(2));
    expect(region().textContent).toBe(L1_TEXT);
    // 2: refused, or opened and ended: everything is cleared.
    act(() => {
      if (how === "refused") s.at(2).refuse();
      else {
        s.at(2).open();
        s.at(2).end();
      }
    });
    await waitFor(() => expect(s.attempts()).toBe(3));
    expect(region().textContent).toBe("");
    // 3: not opened within its limit, long after anything was heard. Had the count not started again, this would be
    // the second no-answer in a row, past the minute: L2. It is the first: nothing is said.
    clock += 600_000;
    act(() => s.at(3).noAnswer());
    await waitFor(() => expect(s.attempts()).toBe(4));
    expect(region().textContent).toBe("");
    expect(seen).toEqual([L1_TEXT, ""]);
    // 4: also unanswered: now two in a row, past the minute: L2 (the count was running again).
    act(() => s.at(4).noAnswer());
    await waitFor(() => expect(s.attempts()).toBe(5));
    expect(region().textContent).toBe(L2_TEXT);
  });
});

/**
 * FR-795 (R759): the library's folder is gone (`libraryFolder.gone`, two probe answers in a row): S1 and S2, then S3, S4,
 * S5 by the frame's keys. Order of what is said: L2 over S over L1 over round 20's notices.
 */
const GONE = { lockWaiting: false, gone: true };
const S12 = () => `${S1_TEXT} ${S2_TEXT}`;

describe("the library's folder gone (FR-795, S1 to S5)", () => {
  it("the sentences, word for word (R759 ruling 6)", () => {
    expect(S1_TEXT).toBe(
      "The folder your library is kept in cannot be found. If it is on an external disk, check that the disk is plugged in and switched on; if it is on a network drive, check that you are connected to it. Until the folder is back, nothing can be saved, and screens cannot load anything from the library. The app opens the library again by itself when the folder is back in its place.",
    );
    expect(S2_TEXT).toBe("If you renamed or moved the folder, or the disk now has a different name, use \u201cSwitch library\u201d on the Library screen and open the library from where it is now.");
    // R796 ruling 19: S3 is replaced by S3a (`projectsKept`) and S3b (`projectsLocked`), the number from the constant.
    expect(GONE_KEYS_KEPT_MINUTES).toBe(10);
    // The second fix round: `projectsLocked` is a lock on every screen, so S3a says that text being typed is lost at the
    // lock, and S3b no longer asks to copy text that is no longer on any screen.
    expect(S3A_TEXT).toBe(
      "The projects you had unlocked stay unlocked for 10 minutes. If the folder is not back by then, they are locked and you will need their passphrases again. Text you are typing in them cannot be saved until the folder is back, and it is lost when they are locked: copy it somewhere else if the folder may be away for longer. To lock them sooner, use \u201cLock project\u201d on the Library screen or quit the app.",
    );
    expect(S3B_TEXT).toBe("The projects you had unlocked were locked, because the folder was gone for more than 10 minutes; you will need their passphrases again.");
    // The number is never typed into the sentence: another constant gives another number, and nothing else changes.
    expect(s3aText(25)).toBe(S3A_TEXT.replace("10 minutes", "25 minutes"));
    expect(s3bText(25)).toBe(S3B_TEXT.replace("10 minutes", "25 minutes"));
    expect(s3aText(GONE_KEYS_KEPT_MINUTES)).toBe(S3A_TEXT);
    expect(s3bText(GONE_KEYS_KEPT_MINUTES)).toBe(S3B_TEXT);
    // R776 (amends R759 ruling 6): S4 names the button a cut run offers after the reopen.
    expect(S4_TEXT).toBe("Downloads that were running stopped when the folder went; once the library is open, press \u201cResume downloads\u201d to start them again.");
    expect(S5_TEXT).toBe("A different library is now in that place, so the app has not opened it. It goes on waiting for this library's folder.");
    expect(S6_TEXT).toBe("The library's folder cannot be found, so this could not be done. The library opens again by itself when its folder is back.");
    // The service answers with the same sentence (T5).
    expect(LIBRARY_FOLDER_GONE_TEXT).toBe(S6_TEXT);
  });

  it.each([ABOUT, { pathname: "/", search: "?project=p2" }, { pathname: "/governance", search: "?project=p1" }])(
    "gone: S1 and S2 on any screen, no button, focus unchanged (%o)",
    async (loc) => {
      const ev = eventsService({ state: { ...OPEN, mode: "read-only", readOnlyReason: "offline", sourceWait: null, libraryFolder: GONE } });
      server.use(ev.handler);
      render(
        <>
          <button type="button">Elsewhere</button>
          <SourceWaitNotice client={testClient()} loc={loc} />
        </>,
      );
      const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
      elsewhere.focus();
      await waitFor(() => expect(region().textContent).toBe(S12()));
      expect(said()).toBe(S1_TEXT);
      expect(region().className).toContain("ao-banner--warn");
      expect(region().querySelector("button")).toBeNull();
      // It names no folder and no disk: nothing of the person's own text is in it.
      expect(region().querySelector('[dir="auto"]')).toBeNull();
      expect(document.activeElement).toBe(elsewhere);
    },
  );

  it.each([
    [{ projectsLocked: true }, () => [S3B_TEXT]],
    [{ projectsKept: true }, () => [S3A_TEXT]],
    [{ downloadsStopped: true }, () => [S4_TEXT]],
    [{ otherLibrary: true }, () => [S5_TEXT]],
    [{ projectsLocked: true, downloadsStopped: true, otherLibrary: true }, () => [S3B_TEXT, S4_TEXT, S5_TEXT]],
    [{ projectsKept: true, downloadsStopped: true, otherLibrary: true }, () => [S3A_TEXT, S4_TEXT, S5_TEXT]],
    [{ otherLibrary: true, projectsLocked: true }, () => [S3B_TEXT, S5_TEXT]],
    [{ otherLibrary: true, projectsKept: true }, () => [S3A_TEXT, S5_TEXT]],
    // Never both (R796 ruling 19): a frame that says both says the later state, locked.
    [{ projectsKept: true, projectsLocked: true, downloadsStopped: true }, () => [S3B_TEXT, S4_TEXT]],
  ] as const)("projectsKept or projectsLocked / downloadsStopped / otherLibrary add S3a or S3b / S4 / S5, in that order (%o)", async (keys, more) => {
    const ev = eventsService({ state: { ...OPEN, sourceWait: null, libraryFolder: GONE } });
    server.use(ev.handler);
    render(<SourceWaitNotice client={testClient()} loc={ABOUT} />);
    await waitFor(() => expect(region().textContent).toBe(S12()));
    // A frame of its own (T5 publishes them so) adds the keys; one without them takes their sentences away.
    act(() => ev.push("source.wait", { libraryFolder: { ...GONE, ...keys } }));
    await waitFor(() => expect(region().textContent).toBe([S1_TEXT, S2_TEXT, ...more()].join(" ")));
    expect([...region().children].map((e) => e.textContent)).toEqual([S1_TEXT, S2_TEXT, ...more()]);
    expect(region().querySelector("button")).toBeNull();
    act(() => ev.push("source.wait", { libraryFolder: GONE }));
    await waitFor(() => expect(region().textContent).toBe(S12()));
  });

  // R776 point 3: only an exact `true` counts, for `gone` too. A frame whose `gone` is not exactly true is the folder
  // not answering (L1), not gone; one whose other keys are not exactly true says no more than S1 and S2.
  it.each([
    [{ lockWaiting: false, gone: "yes" }, L1_TEXT],
    [{ lockWaiting: false, gone: 1 }, L1_TEXT],
    [{ lockWaiting: false, gone: "true", projectsLocked: true }, L1_TEXT],
    [{ lockWaiting: false, gone: true, projectsLocked: 1, downloadsStopped: "true", otherLibrary: "yes" }, S12()],
    [{ lockWaiting: false, gone: true, projectsKept: "yes" }, S12()],
    [{ lockWaiting: false, gone: "yes", projectsKept: true }, L1_TEXT],
    [{ lockWaiting: false, gone: true, foldersGone: true, unknown: "x" }, S12()],
  ] as const)("only an exact true counts: %o", async (libraryFolder, text) => {
    const ev = eventsService({ state: { ...OPEN, sourceWait: null, libraryFolder } });
    server.use(ev.handler);
    render(<SourceWaitNotice client={testClient()} loc={ABOUT} />);
    await waitFor(() => expect(region().textContent).toBe(text));
  });

  it("a key that is not exactly true adds nothing", async () => {
    const ev = eventsService({ state: { ...OPEN, sourceWait: null, libraryFolder: { ...GONE, projectsLocked: "yes", projectsKept: 1, downloadsStopped: 1, otherLibrary: false } } });
    server.use(ev.handler);
    render(<SourceWaitNotice client={testClient()} loc={ABOUT} />);
    await waitFor(() => expect(region().textContent).toBe(S12()));
  });

  // R796 ruling 19: the time runs out with the folder still gone. The service sends one frame in which `projectsKept`
  // goes and `projectsLocked` comes; S3a becomes S3b in place, in the same live region, heard once.
  it("projectsKept then projectsLocked: S3a becomes S3b in place, one change in the same live region", async () => {
    const ev = eventsService({ state: { ...OPEN, mode: "read-only", readOnlyReason: "offline", sourceWait: null, libraryFolder: { ...GONE, projectsKept: true, downloadsStopped: true } } });
    server.use(ev.handler);
    render(
      <>
        <button type="button">Elsewhere</button>
        <SourceWaitNotice client={testClient()} loc={ABOUT} />
      </>,
    );
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    elsewhere.focus();
    await waitFor(() => expect(region().textContent).toBe(`${S12()} ${S3A_TEXT} ${S4_TEXT}`));
    const live = region();
    expect(live.getAttribute("role")).toBe("status");
    const seen = regionHistory();
    act(() => ev.push("source.wait", { libraryFolder: { ...GONE, projectsLocked: true, downloadsStopped: true } }));
    await waitFor(() => expect(region().textContent).toBe(`${S12()} ${S3B_TEXT} ${S4_TEXT}`));
    // The same region (T7's, unchanged), the sentence changed where S3a was, and one change heard.
    expect(region()).toBe(live);
    expect([...region().children].map((e) => e.textContent)).toEqual([S1_TEXT, S2_TEXT, S3B_TEXT, S4_TEXT]);
    expect(seen).toEqual([`${S12()} ${S3A_TEXT} ${S4_TEXT}`, `${S12()} ${S3B_TEXT} ${S4_TEXT}`]);
    // The same frame again changes nothing, so nothing is heard again (a later, different frame marks where they ended).
    act(() => ev.push("source.wait", { libraryFolder: { ...GONE, projectsLocked: true, downloadsStopped: true } }));
    act(() => ev.push("source.wait", { libraryFolder: { ...GONE, projectsLocked: true, downloadsStopped: true } }));
    act(() => ev.push("source.wait", { libraryFolder: { ...GONE, projectsLocked: true } }));
    await waitFor(() => expect(region().textContent).toBe(`${S12()} ${S3B_TEXT}`));
    expect(seen).toEqual([`${S12()} ${S3A_TEXT} ${S4_TEXT}`, `${S12()} ${S3B_TEXT} ${S4_TEXT}`, `${S12()} ${S3B_TEXT}`]);
    expect(region().querySelector("button")).toBeNull();
    expect(document.activeElement).toBe(elsewhere);
  });

  it("S over L1; L2 over S; while S shows, round 20's N1 and its button are not shown", async () => {
    let clock = 1_000;
    const s = scriptedEvents();
    render(<SourceWaitNotice client={s.client} loc={ABOUT} streamQuietMs={60_000} listenAgainMs={1} now={() => clock} />);
    await waitFor(() => expect(s.attempts()).toBe(1));
    act(() => {
      s.at(1).open();
      s.at(1).frame("library.state", { ...OPEN, sourceWait: WAIT, libraryFolder: { lockWaiting: true } });
    });
    await waitFor(() => expect(region().textContent).toBe(`${L1_TEXT} ${L1_LOCK_TEXT}`));
    const seen = regionHistory();
    // Gone: S alone, over L1 and its lock sentence, and over N1 and its button.
    act(() => s.at(1).frame("source.wait", { libraryFolder: { lockWaiting: true, gone: true, projectsLocked: true } }));
    await waitFor(() => expect(region().textContent).toBe(`${S12()} ${S3B_TEXT}`));
    expect(region().textContent).not.toContain(L1_TEXT);
    expect(region().textContent).not.toContain(L1_LOCK_TEXT);
    expect(screen.queryByRole("button")).toBeNull();
    // One no-answer: S stays (still true), no L2.
    clock += 60_000;
    act(() => s.at(1).noAnswer());
    await waitFor(() => expect(s.attempts()).toBe(2));
    expect(region().textContent).toBe(`${S12()} ${S3B_TEXT}`);
    // The second in a row, past the minute: L2 over S.
    clock += 22_000;
    act(() => s.at(2).noAnswer());
    await waitFor(() => expect(s.attempts()).toBe(3));
    expect(region().textContent).toBe(L2_TEXT);
    // The stream opens again, still gone, with the source wait: S, and still no N1 and no button.
    act(() => {
      s.at(3).open();
      s.at(3).frame("library.state", { ...OPEN, sourceWait: WAIT, libraryFolder: GONE });
    });
    await waitFor(() => expect(region().textContent).toBe(S12()));
    expect(screen.queryByRole("button")).toBeNull();
    // The folder answers but slowly (L1 again): L1, still no N1.
    act(() => s.at(3).frame("source.wait", { libraryFolder: FOLDER }));
    await waitFor(() => expect(region().textContent).toBe(L1_TEXT));
    // The folder is back: round 20's notice comes back with its button.
    act(() => s.at(3).frame("source.wait", { libraryFolder: null }));
    await waitFor(() => expect(said()).toBe(n1Text("Clinic interviews")));
    expect(screen.getByRole("button", { name: stopWaitingName("Clinic interviews") }).textContent).toBe(STOP_WAITING);
    expect(seen.filter((t) => t.includes(n1Text("Clinic interviews")))).toHaveLength(1);
    expect(seen.slice(0, 4)).toEqual([`${L1_TEXT} ${L1_LOCK_TEXT}`, `${S12()} ${S3B_TEXT}`, L2_TEXT, S12()]);
  });

  // R776 point 4: a closed library has no folder to miss. (L1 is not changed: it stays through open: false while
  // libraryFolder says the folder is silent; see "library.state open: false with libraryFolder".)
  it("library.state open: false carrying libraryFolder gone shows no S; L1 still stays through open: false", async () => {
    const s = scriptedEvents();
    render(<SourceWaitNotice client={s.client} loc={ABOUT} listenAgainMs={1} />);
    await waitFor(() => expect(s.attempts()).toBe(1));
    act(() => {
      s.at(1).open();
      s.at(1).frame("library.state", { ...OPEN, mode: "read-only", readOnlyReason: "offline", sourceWait: WAIT, libraryFolder: GONE });
    });
    await waitFor(() => expect(region().textContent).toBe(S12()));
    const seen = regionHistory();
    act(() => s.at(1).frame("library.state", { open: false, libraryFolder: GONE }));
    await waitFor(() => expect(region().textContent).toBe(""));
    // A frame of its own saying gone while the library is closed says nothing either.
    act(() => s.at(1).frame("source.wait", { libraryFolder: { ...GONE, projectsLocked: true } }));
    act(() => s.at(1).frame("library.state", { open: false, libraryFolder: GONE }));
    await waitFor(() => expect(seen).toEqual([S12(), ""]));
    expect(region().textContent).toBe("");
    expect(screen.queryByRole("button")).toBeNull();
    // L1 through open: false, as before.
    act(() => s.at(1).frame("library.state", { open: false, libraryFolder: FOLDER }));
    await waitFor(() => expect(region().textContent).toBe(L1_TEXT));
    // The library open again and still gone: S again.
    act(() => s.at(1).frame("library.state", { ...OPEN, sourceWait: null, libraryFolder: GONE }));
    await waitFor(() => expect(region().textContent).toBe(S12()));
    expect(seen).toEqual([S12(), "", L1_TEXT, S12()]);
  });

  it("a frame with libraryFolder null takes S away with no sentence", async () => {
    const s = scriptedEvents();
    render(<SourceWaitNotice client={s.client} loc={ABOUT} listenAgainMs={1} />);
    await waitFor(() => expect(s.attempts()).toBe(1));
    act(() => {
      s.at(1).open();
      s.at(1).frame("library.state", { ...OPEN, mode: "read-only", readOnlyReason: "offline", sourceWait: null, libraryFolder: { ...GONE, downloadsStopped: true } });
    });
    await waitFor(() => expect(region().textContent).toBe(`${S12()} ${S4_TEXT}`));
    const seen = regionHistory();
    // The reopened library's state carries no libraryFolder (T6); a source.wait frame with null says the same.
    act(() => s.at(1).frame("library.state", { ...OPEN, sourceWait: null }));
    await waitFor(() => expect(region().textContent).toBe(""));
    expect(seen).toEqual([`${S12()} ${S4_TEXT}`, ""]);
    act(() => s.at(1).frame("source.wait", { libraryFolder: GONE }));
    await waitFor(() => expect(region().textContent).toBe(S12()));
    act(() => s.at(1).frame("source.wait", { libraryFolder: null }));
    await waitFor(() => expect(region().textContent).toBe(""));
    expect(seen).toEqual([`${S12()} ${S4_TEXT}`, "", S12(), ""]);
    expect(region().className).toBe("");
    expect(screen.queryByRole("button")).toBeNull();
  });
});
