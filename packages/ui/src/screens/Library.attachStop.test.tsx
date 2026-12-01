/**
 * FR-783 T4 (R735 rulings 5 and 7): the drop's "Stop attaching". The page makes an attach id per drop
 * (crypto.getRandomValues, 16 bytes as hex), sends it with the attach, and "Stop attaching" sends it to
 * POST /projects/:id/attach/stop (the service's side is T2's; these handlers follow its shapes).
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it, onTestFinished } from "vitest";
import { ATTACH_CLOSED_TEXT, FOLDER_NOT_ANSWERING_TEXT, attachClosedSentence } from "@ao/shared";
import type { AttachOutcome } from "../api/library";
import { CURRENT_RW, libraryHandlers, server, serviceError, testApi, url, useMockService } from "../test/service";
import { Library } from "./Library";

useMockService();

/** The route's pattern for an attach id (the plan's T2 "Produces"). */
const ROUTE_ID = /^[A-Za-z0-9-]{8,64}$/;
const N4 = "Attaching was stopped before this file was added.";

function drop(zone: HTMLElement, paths: string[]) {
  const uriList = paths.map((p) => `file://${p.split("/").map(encodeURIComponent).join("/")}`).join("\r\n");
  fireEvent.drop(zone, { dataTransfer: { types: ["text/uri-list"], getData: (t: string) => (t === "text/uri-list" ? uriList : ""), files: [] } });
}

/** An attach the test answers when it chooses; let go at the latest when the test ends. */
function heldAttach(opts: { stop?: (body: { attachId?: unknown }) => Response | Promise<Response> } = {}) {
  const attaches: Array<{ pid: string; body: { paths?: unknown; attachId?: unknown } }> = [];
  const stops: Array<{ pid: string; body: { attachId?: unknown } }> = [];
  let answer: (items: AttachOutcome[]) => void = () => {};
  let answered: Promise<AttachOutcome[]> = new Promise((r) => (answer = r));
  const releaseAll = () => answer([]);
  onTestFinished(releaseAll);
  server.use(
    ...libraryHandlers(),
    // The Zotero lines' read (no link): answered, so that it is not an unhandled request.
    http.get(url("/zotero/sync"), () => HttpResponse.json({ readOnly: false, settingsNewer: false, keyStored: false, automatic: false, everyMinutes: 60, links: [] })),
    http.post(url("/projects/:id/attach"), async ({ request, params }) => {
      attaches.push({ pid: String(params.id), body: (await request.json()) as never });
      const items = await answered;
      return HttpResponse.json({ items });
    }),
    http.post(url("/projects/:id/attach/stop"), async ({ request, params }) => {
      const body = (await request.json()) as { attachId?: unknown };
      stops.push({ pid: String(params.id), body });
      return opts.stop ? opts.stop(body) : HttpResponse.json({ stopped: true });
    }),
  );
  return {
    attaches,
    stops,
    /** Answers the attach in hand; a later attach is held again. */
    answer: (items: AttachOutcome[]) => {
      const done = answer;
      answered = new Promise((r) => (answer = r));
      done(items);
    },
  };
}

async function openScreen() {
  const view = render(<Library api={testApi()} current={CURRENT_RW as never} />);
  await screen.findByText("Ethnography at Work");
  return { view, zone: screen.getByRole("region", { name: /attach files/i }) };
}

async function itemTexts() {
  const list = await screen.findByRole("list", { name: "Attached files" });
  return within(list).getAllByRole("listitem");
}

describe("Library: the drop's Stop attaching (FR-783 T4)", () => {
  it("while attaching, Stop attaching sits beside Attaching…; pressed (twice), one POST /attach/stop with the attach's attachId; Stopping…, disabled", async () => {
    const svc = heldAttach();
    const { zone } = await openScreen();
    expect(screen.queryByRole("button", { name: "Stop attaching" })).toBeNull();
    drop(zone, ["/home/r/paper.pdf", "/home/r/notes.pdf"]);
    const stop = await screen.findByRole("button", { name: "Stop attaching" });
    expect(zone.textContent).toContain("Attaching…");
    expect(zone.getAttribute("aria-disabled")).toBe("true");
    // Beside the drop zone: right after it in reading order.
    expect(zone.compareDocumentPosition(stop) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await waitFor(() => expect(svc.attaches).toHaveLength(1));
    const id = svc.attaches[0]!.body.attachId;
    expect(typeof id).toBe("string");
    expect(id).toMatch(/^[0-9a-f]{32}$/); // 16 random bytes as hex (R735 ruling 5)
    expect(id).toMatch(ROUTE_ID);
    expect(svc.attaches[0]!.body.paths).toEqual(["/home/r/paper.pdf", "/home/r/notes.pdf"]);

    // Two presses in one act: one request.
    act(() => {
      stop.click();
      stop.click();
    });
    await waitFor(() => expect(svc.stops).toHaveLength(1));
    expect(svc.stops[0]).toEqual({ pid: "p1", body: { attachId: id } });
    expect(stop.textContent).toBe("Stopping…");
    expect(stop.getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(stop);
    await new Promise((r) => setTimeout(r, 50));
    expect(svc.stops).toHaveLength(1);

    svc.answer([
      { path: "/home/r/paper.pdf", outcome: "created", sourceId: "s9" },
      { path: "/home/r/notes.pdf", outcome: "cancelled" },
    ]);
    const items = await itemTexts();
    expect(items.map((i) => i.textContent)).toEqual(["paper.pdf — Added as a new source", `notes.pdf — Not added: ${N4}`]);
    expect(screen.queryByRole("button", { name: /Stop attaching|Stopping…/ })).toBeNull();
    expect(zone.getAttribute("aria-disabled")).toBeNull();
  });

  it("each drop sends a new attach id", async () => {
    const svc = heldAttach();
    const { zone } = await openScreen();
    drop(zone, ["/home/r/a.pdf"]);
    await waitFor(() => expect(svc.attaches).toHaveLength(1));
    svc.answer([{ path: "/home/r/a.pdf", outcome: "created", sourceId: "s9" }]);
    await itemTexts();
    await waitFor(() => expect(zone.getAttribute("aria-disabled")).toBeNull());
    drop(zone, ["/home/r/b.pdf"]);
    await waitFor(() => expect(svc.attaches).toHaveLength(2));
    expect(svc.attaches[1]!.body.attachId).toMatch(/^[0-9a-f]{32}$/);
    expect(svc.attaches[1]!.body.attachId).not.toBe(svc.attaches[0]!.body.attachId);
  });

  it("a cancelled outcome with no reason reads 'paper.pdf — Not added: Attaching was stopped before this file was added.'", async () => {
    const svc = heldAttach();
    const { zone } = await openScreen();
    drop(zone, ["/home/r/paper.pdf"]);
    await waitFor(() => expect(svc.attaches).toHaveLength(1));
    svc.answer([{ path: "/home/r/paper.pdf", outcome: "cancelled" }]);
    const [item] = await itemTexts();
    expect(item!.textContent).toBe("paper.pdf — Not added: Attaching was stopped before this file was added.");
    // The name is the researcher's own text; the line is marked as not added.
    expect([...item!.querySelectorAll('[dir="auto"]')].map((e) => e.textContent)).toEqual(["paper.pdf"]);
    expect(item!.className).toBe("ao-outcome--failed");
  });

  it("a cancelled outcome with the closing reason still reads ATTACH_CLOSED_TEXT", async () => {
    const svc = heldAttach();
    const { zone } = await openScreen();
    drop(zone, ["/home/r/paper.pdf"]);
    await waitFor(() => expect(svc.attaches).toHaveLength(1));
    svc.answer([{ path: "/home/r/paper.pdf", outcome: "cancelled", reason: attachClosedSentence("paper.pdf") }]);
    const [item] = await itemTexts();
    expect(item!.textContent).toBe(`${ATTACH_CLOSED_TEXT.before}paper.pdf${ATTACH_CLOSED_TEXT.after}`);
    expect(item!.textContent).not.toContain(N4);
  });

  it("a failed outcome with the folder sentence reads 'paper.pdf — Not added: The folder did not answer. Try again when it is reachable.'", async () => {
    const svc = heldAttach();
    const { zone } = await openScreen();
    drop(zone, ["/home/r/paper.pdf"]);
    await waitFor(() => expect(svc.attaches).toHaveLength(1));
    svc.answer([{ path: "/home/r/paper.pdf", outcome: "failed", reason: FOLDER_NOT_ANSWERING_TEXT }]);
    const [item] = await itemTexts();
    expect(item!.textContent).toBe("paper.pdf — Not added: The folder did not answer. Try again when it is reachable.");
  });

  it("{ stopped: false } changes nothing; the attach's own answer is shown", async () => {
    const svc = heldAttach({ stop: () => HttpResponse.json({ stopped: false }) });
    const { zone } = await openScreen();
    drop(zone, ["/home/r/paper.pdf"]);
    const stop = await screen.findByRole("button", { name: "Stop attaching" });
    await waitFor(() => expect(svc.attaches).toHaveLength(1));
    await userEvent.click(stop);
    await waitFor(() => expect(svc.stops).toHaveLength(1));
    // Nothing was stopped: the button is offered again, no sentence is added, and the attach goes on.
    await waitFor(() => expect(stop.textContent).toBe("Stop attaching"));
    expect(stop.getAttribute("aria-disabled")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(zone.textContent).toContain("Attaching…");
    svc.answer([{ path: "/home/r/paper.pdf", outcome: "created", sourceId: "s9" }]);
    const items = await itemTexts();
    expect(items.map((i) => i.textContent)).toEqual(["paper.pdf — Added as a new source"]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a stop the service refuses is said, and Stop attaching is offered again", async () => {
    const svc = heldAttach({ stop: () => serviceError(503, "UNAVAILABLE", "The library service could not be reached.") });
    const { zone } = await openScreen();
    drop(zone, ["/home/r/paper.pdf"]);
    const stop = await screen.findByRole("button", { name: "Stop attaching" });
    await waitFor(() => expect(svc.attaches).toHaveLength(1));
    await userEvent.click(stop);
    expect((await screen.findByRole("alert")).textContent).toMatch(/Attaching could not be stopped\.|could not be reached/);
    await waitFor(() => expect(stop.textContent).toBe("Stop attaching"));
    expect(zone.textContent).toContain("Attaching…");
  });

  it("an answer to the stop that comes after the attach ended is dropped", async () => {
    let answerStop: (r: Response) => void = () => {};
    const stopAnswer = new Promise<Response>((r) => (answerStop = r));
    onTestFinished(() => answerStop(HttpResponse.json({ stopped: false })));
    const svc = heldAttach({ stop: () => stopAnswer });
    const { zone } = await openScreen();
    drop(zone, ["/home/r/paper.pdf"]);
    const stop = await screen.findByRole("button", { name: "Stop attaching" });
    await waitFor(() => expect(svc.attaches).toHaveLength(1));
    await userEvent.click(stop);
    await waitFor(() => expect(svc.stops).toHaveLength(1));
    svc.answer([{ path: "/home/r/paper.pdf", outcome: "cancelled" }]);
    await itemTexts();
    answerStop(serviceError(503, "UNAVAILABLE", "The library service could not be reached."));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: /Stop attaching|Stopping…/ })).toBeNull();
    expect(zone.getAttribute("aria-disabled")).toBeNull();
  });

  it("leaving the screen while attaching sends no stop", async () => {
    const svc = heldAttach();
    const { view, zone } = await openScreen();
    drop(zone, ["/home/r/paper.pdf"]);
    await screen.findByRole("button", { name: "Stop attaching" });
    await waitFor(() => expect(svc.attaches).toHaveLength(1));
    view.unmount();
    svc.answer([{ path: "/home/r/paper.pdf", outcome: "created", sourceId: "s9" }]);
    await new Promise((r) => setTimeout(r, 50));
    expect(svc.stops).toHaveLength(0);
  });

  it("a second drop while the first attach runs: the drop zone is disabled, says Attaching…, and nothing more is sent", async () => {
    const svc = heldAttach();
    const { zone } = await openScreen();
    drop(zone, ["/home/r/paper.pdf"]);
    await screen.findByRole("button", { name: "Stop attaching" });
    await waitFor(() => expect(svc.attaches).toHaveLength(1));
    drop(zone, ["/home/r/second.pdf"]);
    await new Promise((r) => setTimeout(r, 50));
    expect(svc.attaches).toHaveLength(1);
    expect(zone.getAttribute("aria-disabled")).toBe("true");
    expect(zone.textContent).toContain("Attaching…");
    expect((within(zone).getByRole("button", { name: "Attach files…" }) as HTMLButtonElement).disabled).toBe(true);
    // One Stop attaching, for the attach in hand.
    expect(screen.getAllByRole("button", { name: "Stop attaching" })).toHaveLength(1);
    svc.answer([{ path: "/home/r/paper.pdf", outcome: "created", sourceId: "s9" }]);
    const items = await itemTexts();
    expect(items.map((i) => i.textContent)).toEqual(["paper.pdf — Added as a new source"]);
  });

  it("by keyboard: paths typed and attached put focus on Stop attaching; focus stays on it as it reads Stopping…, and goes to the outcomes when the attach ends", async () => {
    const svc = heldAttach();
    const user = userEvent.setup();
    const { zone } = await openScreen();
    within(zone).getByRole("button", { name: "Attach files…" }).focus();
    await user.keyboard("{Enter}");
    await user.click(within(zone).getByLabelText("File paths, one per line"));
    await user.keyboard("/home/r/paper.pdf");
    await user.tab(); // to "Attach"
    expect(document.activeElement?.textContent).toBe("Attach");
    await user.keyboard("{Enter}");
    const stop = await screen.findByRole("button", { name: "Stop attaching" });
    await waitFor(() => expect(document.activeElement).toBe(stop));
    await waitFor(() => expect(svc.attaches).toHaveLength(1));
    // Reachable by Tab while the drop zone is disabled: away and back.
    await user.tab({ shift: true });
    expect(document.activeElement).not.toBe(stop);
    await user.tab();
    expect(document.activeElement).toBe(stop);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(svc.stops).toHaveLength(1));
    expect(stop.textContent).toBe("Stopping…");
    expect(document.activeElement).toBe(stop);
    svc.answer([{ path: "/home/r/paper.pdf", outcome: "cancelled" }]);
    const list = await screen.findByRole("list", { name: "Attached files" });
    await waitFor(() => expect(document.activeElement).toBe(list));
    expect(document.activeElement).not.toBe(document.body);
  });

  it("an attach that fails while focus is on Stop attaching: focus goes to the drop zone's Attach files…, not to the page's body", async () => {
    server.use(
      ...libraryHandlers(),
      http.get(url("/zotero/sync"), () => HttpResponse.json({ readOnly: false, settingsNewer: false, keyStored: false, automatic: false, everyMinutes: 60, links: [] })),
    );
    let fail: () => void = () => {};
    const failed = new Promise<void>((r) => (fail = r));
    onTestFinished(() => fail());
    server.use(
      http.post(url("/projects/:id/attach"), async () => {
        await failed;
        return serviceError(503, "UNAVAILABLE", "The library service could not be reached.");
      }),
    );
    const { zone } = await openScreen();
    drop(zone, ["/home/r/paper.pdf"]);
    const stop = await screen.findByRole("button", { name: "Stop attaching" });
    stop.focus();
    fail();
    await screen.findByRole("alert");
    const attachFiles = within(zone).getByRole("button", { name: "Attach files…" });
    await waitFor(() => expect(document.activeElement).toBe(attachFiles));
  });

  it("focus elsewhere is not taken when the attach ends", async () => {
    const svc = heldAttach();
    const user = userEvent.setup();
    const { zone } = await openScreen();
    drop(zone, ["/home/r/paper.pdf"]);
    await screen.findByRole("button", { name: "Stop attaching" });
    await waitFor(() => expect(svc.attaches).toHaveLength(1));
    const search = screen.getByRole("searchbox", { name: "Search sources" });
    await user.click(search);
    expect(document.activeElement).toBe(search);
    svc.answer([{ path: "/home/r/paper.pdf", outcome: "created", sourceId: "s9" }]);
    await itemTexts();
    expect(document.activeElement).toBe(search);
  });
});
