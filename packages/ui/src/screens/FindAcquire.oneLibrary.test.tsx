/**
 * FR-1209 (1): Find and acquire names, on every request of the library, the library its event stream last stated. The
 * mocked service has two libraries with the same project, collection and entry ids and refuses a request named for the
 * one that is not open, as the real one does before the request's handler runs. A refusal takes the screen the way it
 * already takes when the stream states another library (everything starts afresh), and the refusal's own sentence is
 * never shown. The remembered settings (`/find/screen`) are of this computer and name none. Invented names only.
 */
import { LIBRARY_CLOSED_TEXT, type FindEntryView, type FindQueueResponse, type FindScreenSettings } from "@ao/shared";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeShell, type FakeShell } from "../test/desktopShell";
import { server, serviceError, testClient, url, useMockService } from "../test/service";
import { gate, LIB_A as A, LIB_B as B, liveEvents, twoLibraries, watchText } from "../test/twoLibraries";
import { FindAcquire } from "./FindAcquire";

useMockService();

const fake = vi.hoisted(() => ({ shell: undefined as FakeShell | undefined }));
vi.mock("../desktopShell", async (original) => ({ ...(await original<typeof import("../desktopShell")>()), desktopShell: () => fake.shell, inDesktopShell: () => !!fake.shell }));
beforeEach(() => {
  fake.shell = fakeShell();
  window.history.replaceState(null, "", "/find");
});
afterEach(() => {
  fake.shell = undefined;
});

const PID = "0190a000-0000-7000-8000-0000000000a1";
const CID = "0190a000-0000-7000-8000-0000000000c1";
const SID = "0190a000-0000-7000-8000-0000000000b1";
const FIND = `/projects/${PID}/find`;
const eid = (n: number) => `0190a000-0000-7000-8000-${String(n).padStart(12, "0")}`;
const entry = (n: number, typed: string, o: Partial<FindEntryView> = {}): FindEntryView => ({
  id: eid(n),
  projectId: PID,
  typed,
  state: "not-found",
  createdAt: `2026-11-13T10:00:0${n}.000Z`,
  updatedAt: `2026-11-13T10:00:0${n}.000Z`,
  attempts: 0,
  ...o,
});
const queue = (entries: FindEntryView[]): FindQueueResponse => ({ entries, checkEverything: false, lockedProjectsNotChecked: 0, readOnly: false, unreadableLines: 0 });
const candidate = { id: "c1", title: "An invented work", creators: [{ family: "Invented", given: "Ada", role: "author" as const }], issued: "1984", type: "book" as const, identifiers: {}, providers: ["crossref" as const] };
const held_ = { sourceId: SID, chosen: "c1", candidates: [candidate] };

/**
 * Library A is open (two entries not found, one that can go through the researcher's library, one waiting in the
 * sign-in window); library B holds the same project and one entry with the first one's id. `changes` is what reached
 * each library's own handlers; a refused request reaches none.
 */
function service() {
  const two = twoLibraries();
  const events = liveEvents();
  let settings: FindScreenSettings = { checkEverything: false };
  const queues: Record<string, FindEntryView[]> = {
    [A]: [
      entry(1, "first of A"),
      entry(2, "second of A"),
      entry(3, "through A", { ...held_, state: "no-open-copy", library: { canStart: true } } as Partial<FindEntryView>),
      entry(4, "waiting in A", { ...held_, state: "waiting-sign-in" } as Partial<FindEntryView>),
    ],
    [B]: [entry(1, "only of B")],
  };
  const changes: Record<string, string[]> = { [A]: [], [B]: [] };
  let onRetry: (() => Response) | undefined;
  const here = () => two.open() ?? A;
  const changed = (what: string, answer: () => Response) => async ({ request }: { request: Request }) => {
    const body = await request.text();
    changes[here()]!.push(body ? `${what} ${body}` : what);
    return answer();
  };
  server.use(
    two.door,
    events.handler,
    http.get(url("/libraries"), () => HttpResponse.json({ libraries: [], current: { libraryId: here(), name: "An invented library", mode: "read-write" } })),
    http.get(url("/projects"), () => HttpResponse.json({ projects: [{ id: PID, name: here() === A ? "Invented study of A" : "Invented study of B", folder: "Invented study", encrypted: false, unlocked: true }] })),
    http.get(url("/projects/:id/collections"), () => HttpResponse.json({ collections: [{ id: CID, projectId: PID, name: here() === A ? "Chapter of A" : "Chapter of B" }] })),
    http.get(url("/find/screen"), () => HttpResponse.json(settings)),
    http.put(url("/find/screen"), async ({ request }) => {
      settings = (await request.json()) as FindScreenSettings;
      return HttpResponse.json(settings);
    }),
    http.get(url(FIND), () => HttpResponse.json(queue(queues[here()]!))),
    http.post(url(FIND), changed("add", () => HttpResponse.json({ added: [entry(9, "An invented reference")], mergedLines: 0 }))),
    http.delete(url(`${FIND}/:eid`), changed("remove", () => HttpResponse.json({ removed: true }))),
    http.post(url(`${FIND}/:eid/retry`), (info) => (onRetry ? onRetry() : changed("retry", () => HttpResponse.json({ ...queues[here()]![0]!, state: "looking-up", updatedAt: "2026-11-13T11:00:00.000Z" }))(info))),
    http.post(url(`${FIND}/:eid/library/start`), changed("start", () => HttpResponse.json({ url: "https://library.invented.example/login", ticket: "0123456789abcdef0123456789abcdef" }))),
    http.post(url(`${FIND}/:eid/library/cancel`), changed("cancel", () => HttpResponse.json({ ...queues[here()]![3]!, state: "no-open-copy", updatedAt: "2026-11-13T11:00:00.000Z" }))),
  );
  return {
    ...two,
    events,
    changes,
    answerRetry: (f: () => Response) => {
      onRetry = f;
    },
  };
}
type Svc = ReturnType<typeof service>;

const settle = (ms = 60) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const push = async (svc: Svc, type: string, data: unknown) => {
  await act(async () => svc.events.push(type, data));
  await settle();
};
const states = (svc: Svc, library: string) => push(svc, "library.state", { open: true, libraryId: library, mode: "read-write" });
const rowTexts = () => [...document.querySelectorAll<HTMLElement>("[data-entry-text]")].map((e) => e.textContent);
const box = () => screen.getByRole("textbox", { name: "References" }) as HTMLTextAreaElement;
const rowButton = (typed: string, name: string) => screen.getByRole("button", { name: `${name}: “${typed}”` });
const queueReads = (svc: Svc) => svc.of("GET", FIND).length;
/** The requests as "METHOD path", sorted. */
const kinds = (sent: Array<{ method: string; path: string }>) => sent.map((s) => `${s.method} ${s.path}`).sort();

/** The screen on library A: read once before the stream said anything, then told of A. */
async function show(svc: Svc, known = true) {
  const client = testClient();
  const at = { pathname: "/find", search: `?project=${PID}` };
  const view = render(<FindAcquire client={client} loc={at} />);
  await waitFor(() => expect(svc.events.open()).toBe(true));
  await waitFor(() => expect(rowTexts()).toEqual(["first of A", "second of A", "through A", "waiting in A"]));
  await within(screen.getByRole("combobox", { name: "Collection" })).findByRole("option", { name: "Chapter of A" });
  await settle();
  if (known) await states(svc, A);
  await settle(700);
  /** The same screen with another limit for its event stream: the stream is opened anew. */
  const again = (streamOpenMs: number) => view.rerender(<FindAcquire client={client} loc={at} streamOpenMs={streamOpenMs} />);
  return { ...view, again };
}
const onB = async () => {
  await waitFor(() => expect(rowTexts()).toEqual(["only of B"]));
  await within(screen.getByRole("combobox", { name: "Collection" })).findByRole("option", { name: "Chapter of B" });
  expect(screen.queryByRole("dialog")).toBeNull();
  await settle(700);
};
type User = ReturnType<typeof userEvent.setup>;
/** What the stream's own way to B shows and reads: the text and the reads every refusal must end on. */
async function whenTheStreamStatesB(before?: (user: User) => Promise<void>): Promise<{ text: string; reads: string[] }> {
  const svc = service();
  await show(svc);
  // What the person did on A's page before the library changed (a chosen collection, typed references) is done here too.
  await before?.(userEvent.setup());
  svc.serve(B);
  const from = svc.sent.length;
  await states(svc, B);
  await onB();
  const got = { text: document.body.textContent ?? "", reads: kinds(svc.sent.slice(from)) };
  cleanup();
  window.history.replaceState(null, "", "/find");
  return got;
}

const acts: Array<{ name: string; before?: (user: User) => Promise<void>; press: (user: User, svc: Svc) => Promise<void>; refusedAs: string[]; after?: () => void }> = [
  {
    name: "“Add”, with a collection chosen",
    before: async (user) => {
      await user.selectOptions(screen.getByRole("combobox", { name: "Collection" }), CID);
      await user.click(box());
      await user.type(box(), "An invented reference");
      await settle();
    },
    press: (user) => user.click(screen.getByRole("button", { name: "Add" })),
    refusedAs: [`POST ${FIND}`],
    // What was typed in the box is the screen's own and stays, as it does when the stream states another library.
    after: () => expect(box().value).toBe("An invented reference"),
  },
  { name: "“Remove from the queue”", press: (user) => user.click(rowButton("first of A", "Remove from the queue")), refusedAs: [`DELETE ${FIND}/${eid(1)}`] },
  { name: "“Try again”", press: (user) => user.click(rowButton("first of A", "Try again")), refusedAs: [`POST ${FIND}/${eid(1)}/retry`] },
  { name: "“Get through my library”", press: (user) => user.click(rowButton("through A", "Get through my library")), refusedAs: [`POST ${FIND}/${eid(3)}/library/start`] },
  { name: "“Cancel” of a wait in the sign-in window", press: (user) => user.click(rowButton("waiting in A", "Cancel")), refusedAs: [`POST ${FIND}/${eid(4)}/library/cancel`] },
  // The same library stated again makes the screen read its projects at once (and its queue a moment later: by then
  // the screen has started afresh, and that read is not sent).
  { name: "the read of the projects after a state of the stream", press: (_user, svc) => states(svc, A), refusedAs: ["GET /projects"] },
  // An event of the queue makes it read itself.
  { name: "the queue's read after one of its events", press: (_user, svc) => push(svc, "find.progress", { projectId: PID, entryId: eid(1), state: "looking-up" }), refusedAs: [`GET ${FIND}`] },
];

describe("Find and acquire — each request names the library on screen (FR-1209)", () => {
  it("before the stream names a library nothing is named; after it, every request of the library names it, and the stream and the remembered settings name none", async () => {
    const svc = service();
    const user = userEvent.setup();
    await show(svc, false);
    expect(svc.sent.length).toBeGreaterThanOrEqual(5);
    expect(svc.sent.map((s) => s.named)).toEqual(svc.sent.map(() => null));
    const from = svc.sent.length;
    await states(svc, A);
    await settle(700);
    // Learning the library's name reads nothing.
    expect(svc.since(from)).toEqual([]);
    await user.selectOptions(screen.getByRole("combobox", { name: "Collection" }), CID);
    await user.click(box());
    await user.type(box(), "An invented reference");
    await user.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(svc.changes[A]).toHaveLength(1));
    await user.click(rowButton("second of A", "Try again"));
    await waitFor(() => expect(svc.changes[A]).toHaveLength(2));
    await user.click(rowButton("second of A", "Remove from the queue"));
    await waitFor(() => expect(svc.changes[A]).toHaveLength(3));
    await user.click(rowButton("waiting in A", "Cancel"));
    await waitFor(() => expect(svc.changes[A]).toHaveLength(4));
    await settle(900);
    expect(svc.changes[A]).toEqual([`add ${JSON.stringify({ lines: ["An invented reference"], collectionId: CID })}`, "retry", "remove", "cancel"]);
    const after = svc.sent.slice(from);
    expect(after.filter((s) => s.refused)).toEqual([]);
    expect(new Set(after.filter((s) => s.named === null).map((s) => `${s.method} ${s.path}`))).toEqual(new Set(["PUT /find/screen"]));
    const namedA = new Set(after.filter((s) => s.named === A).map((s) => `${s.method} ${s.path}`));
    for (const k of [`POST ${FIND}`, `POST ${FIND}/${eid(2)}/retry`, `DELETE ${FIND}/${eid(2)}`, `POST ${FIND}/${eid(4)}/library/cancel`, `GET ${FIND}`]) expect(namedA, k).toContain(k);
    expect(after.filter((s) => s.named !== null && s.named !== A)).toEqual([]);
    expect(svc.of("GET", "/events").map((s) => s.named)).toEqual([null]);
    expect(svc.of("GET", "/find/screen").map((s) => s.named)).toEqual([null]);
  });

  for (const c of acts) {
    it(`${c.name}, after library B took A's place unheard: named for A and refused; the screen starts afresh and shows B's, B is not changed, and the refusal's sentence is never shown`, async () => {
      const expected = await whenTheStreamStatesB(c.before);
      const svc = service();
      const user = userEvent.setup();
      await show(svc);
      const seen = watchText();
      await c.before?.(user);
      svc.serve(B);
      const from = svc.sent.length;
      await c.press(user, svc);
      await onB();
      const sent = svc.sent.slice(from);
      // The refused requests, each named for A; then exactly the reads of the stream's own way to B, none named for A.
      expect(kinds(sent.filter((s) => s.refused))).toEqual([...c.refusedAs].sort());
      expect(sent.filter((s) => s.refused).every((s) => s.named === A)).toBe(true);
      const rest = sent.filter((s) => !s.refused);
      expect(rest.filter((s) => s.named !== null)).toEqual([]);
      expect(kinds(rest)).toEqual(expected.reads);
      expect(svc.changes).toEqual({ [A]: [], [B]: [] });
      expect(seen.ever(LIBRARY_CLOSED_TEXT)).toBe(false);
      expect(document.body.textContent).toBe(expected.text);
      c.after?.();
      // The api objects stayed the same ones: the stream was not opened again.
      expect(svc.events.connections()).toBe(1);

      // The stream then states B: nothing is read a second time, and the next press is B's own.
      const then = svc.sent.length;
      await states(svc, B);
      await settle(700);
      expect(svc.since(then)).toEqual([]);
      await user.click(rowButton("only of B", "Remove from the queue"));
      await waitFor(() => expect(svc.changes).toEqual({ [A]: [], [B]: ["remove"] }));
      expect(svc.of("DELETE", `${FIND}/${eid(1)}`).at(-1)).toMatchObject({ named: B, refused: false });
      expect(seen.ever(LIBRARY_CLOSED_TEXT)).toBe(false);
    });
  }

  it("the event stream opened anew by the screen itself, on the same library: its first state reads nothing, as before, and the requests after it name the library", async () => {
    const svc = service();
    const user = userEvent.setup();
    const view = await show(svc);
    const from = svc.sent.length;
    view.again(45_000);
    await waitFor(() => expect(svc.events.connections()).toBe(2));
    await settle();
    await states(svc, A);
    await settle(900);
    // Everything was read already: the first state of a fresh stream only names the library.
    expect(svc.since(from)).toEqual(["GET /events → -"]);
    await user.click(rowButton("first of A", "Remove from the queue"));
    await waitFor(() => expect(svc.changes[A]).toEqual(["remove"]));
    expect(svc.of("DELETE", `${FIND}/${eid(1)}`)).toEqual([expect.objectContaining({ named: A, refused: false })]);
  });

  it("three refusals together: one way out and one set of fresh reads", async () => {
    const expected = await whenTheStreamStatesB();
    const svc = service();
    const user = userEvent.setup();
    await show(svc);
    const seen = watchText();
    const g = gate();
    svc.holdRefusals(g.held);
    svc.serve(B);
    const from = svc.sent.length;
    await user.click(rowButton("first of A", "Remove from the queue"));
    await user.click(rowButton("second of A", "Try again"));
    await user.click(rowButton("waiting in A", "Cancel"));
    await waitFor(() => expect(svc.sent.slice(from).filter((s) => s.refused && s.named === A)).toHaveLength(3));
    const held = svc.sent.length;
    await act(async () => g.release());
    await onB();
    expect(kinds(svc.sent.slice(held))).toEqual(expected.reads);
    expect(svc.sent.slice(held).filter((s) => s.named !== null)).toEqual([]);
    expect(svc.changes).toEqual({ [A]: [], [B]: [] });
    expect(seen.ever(LIBRARY_CLOSED_TEXT)).toBe(false);
    expect(document.body.textContent).toBe(expected.text);
  });

  it("a refusal for A that arrives after the stream moved the screen to B changes nothing and reads nothing", async () => {
    const svc = service();
    const user = userEvent.setup();
    await show(svc);
    const seen = watchText();
    const g = gate();
    svc.holdRefusals(g.held);
    svc.serve(B);
    await user.click(rowButton("first of A", "Remove from the queue"));
    await waitFor(() => expect(svc.of("DELETE", `${FIND}/${eid(1)}`)).toEqual([expect.objectContaining({ named: A, refused: true })]));
    await states(svc, B);
    await onB();
    const count = svc.sent.length;
    const text = document.body.textContent;
    await act(async () => g.release());
    await settle(700);
    expect(svc.since(count)).toEqual([]);
    expect(document.body.textContent).toBe(text);
    expect(seen.ever(LIBRARY_CLOSED_TEXT)).toBe(false);
    await user.click(rowButton("only of B", "Remove from the queue"));
    await waitFor(() => expect(svc.changes).toEqual({ [A]: [], [B]: ["remove"] }));
    expect(svc.of("DELETE", `${FIND}/${eid(1)}`).at(-1)).toMatchObject({ named: B, refused: false });
  });

  it("a request that fails for another reason, and a closed library (no reason given), are said as before and the screen stays", async () => {
    const svc = service();
    const user = userEvent.setup();
    await show(svc);
    svc.answerRetry(() => serviceError(400, "VALIDATION", "An invented refusal of the service."));
    await user.click(rowButton("first of A", "Try again"));
    await screen.findByText("An invented refusal of the service.");
    svc.answerRetry(() => serviceError(409, "LIBRARY_CLOSED", LIBRARY_CLOSED_TEXT));
    const from = svc.sent.length;
    await user.click(rowButton("first of A", "Try again"));
    await screen.findByText(LIBRARY_CLOSED_TEXT);
    await settle(900);
    expect(rowTexts()).toEqual(["first of A", "second of A", "through A", "waiting in A"]);
    // A 409 reads the queue again, as before, and still for A: the screen did not let go of its library.
    expect(svc.since(from)).toEqual([`POST ${FIND}/${eid(1)}/retry → ${A}`, `GET ${FIND} → ${A}`]);
  });

  it("after a refusal the stream says no library, then B: the “no library” view, then B's page; no sentence", async () => {
    const svc = service();
    const user = userEvent.setup();
    await show(svc);
    const seen = watchText();
    svc.serve(B);
    await user.click(rowButton("first of A", "Remove from the queue"));
    await onB();
    await push(svc, "library.state", { open: false });
    await screen.findByText("No library is open. Open one from the library to use Find and acquire.");
    await states(svc, B);
    await onB();
    expect(svc.sent.filter((s) => s.refused)).toHaveLength(1);
    expect(svc.sent.filter((s) => s.named === A && !s.refused)).toEqual([]);
    expect(seen.ever(LIBRARY_CLOSED_TEXT)).toBe(false);
  });

  it("a state of A that was still in the stream arrives after the refusal: the next press is refused once more and the screen ends on B, with no sentence and no loop", async () => {
    const svc = service();
    const user = userEvent.setup();
    await show(svc);
    const seen = watchText();
    svc.serve(B);
    await user.click(rowButton("first of A", "Remove from the queue"));
    await onB();
    const from = svc.sent.length;
    const before = queueReads(svc);
    await states(svc, A);
    await settle(700);
    // Taking the id over reads nothing.
    expect(svc.since(from)).toEqual([]);
    await user.click(rowButton("only of B", "Remove from the queue"));
    await waitFor(() => expect(queueReads(svc)).toBe(before + 1));
    await onB();
    expect(svc.sent.slice(from).filter((s) => s.refused).map((s) => `${s.method} ${s.path} → ${s.named}`)).toEqual([`DELETE ${FIND}/${eid(1)} → ${A}`]);
    await states(svc, B);
    await settle(700);
    await user.click(rowButton("only of B", "Remove from the queue"));
    await waitFor(() => expect(svc.changes).toEqual({ [A]: [], [B]: ["remove"] }));
    expect(svc.sent.filter((s) => s.refused)).toHaveLength(2);
    expect(queueReads(svc)).toBeLessThanOrEqual(before + 2);
    expect(seen.ever(LIBRARY_CLOSED_TEXT)).toBe(false);
  });
});
