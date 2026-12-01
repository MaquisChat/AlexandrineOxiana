/**
 * FR-783 (R735): the notice on every screen while a change waits on a file whose folder has not answered for more than
 * 30 seconds. The service's side (the event `source.wait`, `library.state.sourceWait`, the stop route) is mocked here in
 * the shapes the plan's T2 produces.
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { SourceWaitView } from "@ao/shared";
import { ApiClientError, SERVICE_UNREACHABLE, STREAM_LISTEN_AGAIN_MS, type ApiClient } from "../api/client";
import { errorText } from "../api/library";
import { server, serviceError, testClient, url, useMockService } from "../test/service";
import { N3_TEXT, n1Text, n2Text, SourceWaitNotice, STOP_FAILED_FALLBACK, STOP_WAITING, stopWaitingName, STOPPING } from "./SourceWaitNotice";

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
