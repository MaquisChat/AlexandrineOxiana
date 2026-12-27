/**
 * FR-1198: Fieldwork and the Audit log name, on every request, the library whose list of projects they were opened from.
 * When the service has another library open by then (a change this page has not heard of), the request is refused there
 * and the page starts again on the open library's own list and records: nothing typed, chosen or open is carried over.
 * The model service below holds two libraries with the same project and record ids, and refuses a named request as the
 * real one does: by the library it has open, the same one its list of projects names.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import { createClient } from "../api/client";
import { navigate, useLocation } from "../navigation";
import { BASE, TOKEN, server, url, useMsw } from "../test/msw-governance";
import { GovernanceRoutes } from "./governance";

useMsw();
afterEach(() => window.history.replaceState(null, "", "/"));

const closedText = "That library has been closed, so nothing was changed.";
const closed = () => HttpResponse.json({ error: { code: "LIBRARY_CLOSED", message: closedText, reason: "other-library" } }, { status: 409 });
const settle = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms));
const MARK = `u-${"0".repeat(32)}`;

/** What each of the two libraries holds of the project `p1`: the same ids, other words. */
const HOLDS = {
  "lib-a": { project: "Harbour study in A", code: "A-001", actor: "Ana of library A", item: "item-of-a.json", libraryActor: "Clerk of library A" },
  "lib-b": { project: "Harbour study in B", code: "B-001", actor: "Bo of library B", item: "item-of-b.json", libraryActor: "Clerk of library B" },
} as const;
type Library = keyof typeof HOLDS;

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

interface Options {
  at: string;
  /** An older service: its list names no library, and it refuses nothing by name. */
  older?: boolean;
  /** Holds each read of the list of projects, by its number, until released. */
  lists?: Record<number, Promise<void>>;
  /** Called as each read of the list is answered, with its number. */
  afterList?: (n: number) => void;
  /** Holds the withdrawal until released. */
  withdrawal?: Promise<void>;
  /** The reads of the list, by their number, that are answered without the library's name (as an older service answers). */
  unnamedLists?: number[];
}

function openPage(o: Options) {
  const svc = {
    open: "lib-a" as Library,
    /** Every request of the open library received, with the library it named (null: none). */
    sent: [] as Array<{ method: string; path: string; library: string | null; query: string }>,
    listReads: 0,
    withdrawn: [] as Array<{ library: string | null; body: unknown }>,
    setAside: [] as Array<{ library: string | null; body: unknown }>,
  };
  let push!: (state: Record<string, unknown>) => void;
  const events = () =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        push = (state) => controller.enqueue(new TextEncoder().encode(`event: library.state\ndata: ${JSON.stringify(state)}\n\n`));
      },
    });
  /** Notes the request, and refuses it when it names another library than the open one (before anything else, as the service does). */
  const taken = (request: Request) => {
    const at = new URL(request.url);
    const library = request.headers.get("x-ao-library");
    svc.sent.push({ method: request.method, path: at.pathname, library, query: at.search });
    return !o.older && library !== null && library !== svc.open ? closed() : undefined;
  };
  const read = (path: string, answer: (h: (typeof HOLDS)[Library], request: Request) => unknown) => http.get(url(path), ({ request }) => taken(request) ?? HttpResponse.json(answer(HOLDS[svc.open], request) as never));
  server.use(
    http.get(url("/events"), () => new HttpResponse(events(), { headers: { "content-type": "text/event-stream" } })),
    http.get(url("/libraries"), () => HttpResponse.json({ libraries: [], current: { libraryId: svc.open, name: "Synthetic library", mode: "read-write" } })),
    http.get(url("/projects"), async ({ request }) => {
      const n = ++svc.listReads;
      if (o.lists?.[n]) await o.lists[n];
      const refused = taken(request);
      if (refused) return refused;
      // The list and the refusals follow the same library, as in the service (one session answers both).
      const from = svc.open;
      const answer = HttpResponse.json({ projects: [{ id: "p1", name: HOLDS[from].project, encrypted: false, unlocked: true }], ...(o.older || o.unnamedLists?.includes(n) ? {} : { libraryId: from }) });
      o.afterList?.(n);
      return answer;
    }),
    read("/projects/p1/participants", (h) => ({ participants: [{ id: "pa", code: h.code, consentIds: ["c1"] }], complete: true, likelyPairs: [] })),
    read("/projects/p1/sessions", () => ({ sessions: [], complete: true })),
    read("/projects/p1/consents", () => ({ consents: [{ id: "c1", participantId: "pa", scope: "audio", date: "2026-03-14" }], complete: true })),
    read("/projects/p1/audit", (h) => ({ events: [{ seq: 5, at: "2026-10-01T08:00:00.000Z", actor: h.actor, action: "source.add", decision: { result: "allow" } }], total: 5 })),
    read("/projects/p1/audit/verify", () => ({ ok: true, events: 5, alteredAt: [], anchored: true })),
    read("/projects/p1/attention", (h) => ({ marks: [{ id: MARK, kind: "unrecognised", name: h.item, canSetAside: true }] })),
    read("/libraries/audit", (h) => ({ events: [{ seq: 1, at: "2026-10-01T08:00:00.000Z", actor: h.libraryActor, action: "project.create", decision: { result: "deny", reason: "synthetic" } }], total: 1 })),
    read("/libraries/audit/verify", () => ({ ok: true, events: 1, alteredAt: [], anchored: true })),
    // The Governance screen's reads (it names its library in its own way, which this model does not judge).
    http.get(url("/projects/p1/governance"), () => HttpResponse.json({ readable: true, issues: [], warnings: [], violations: [], yaml: "# synthetic rules\n", sha256: "a".repeat(64) })),
    http.get(url("/projects/p1/protocol/documents"), () => HttpResponse.json({ documents: [] })),
    http.get(url("/projects/p1/retention"), () => HttpResponse.json({ destroyAfter: null, due: [] })),
    http.post(url("/projects/p1/consents/c1/withdraw"), async ({ request }) => {
      const body = await request.json();
      svc.withdrawn.push({ library: request.headers.get("x-ao-library"), body });
      if (o.withdrawal) await o.withdrawal;
      return taken(request) ?? HttpResponse.json({ consent: { id: "c1" }, flaggedSourceIds: [] });
    }),
    http.post(url(`/projects/p1/attention/${MARK}/set-aside`), async ({ request }) => {
      svc.setAside.push({ library: request.headers.get("x-ao-library"), body: await request.json() });
      return taken(request) ?? HttpResponse.json({ recordedIn: "project" });
    }),
  );
  const client = createClient(BASE, TOKEN);
  function Host() {
    return <GovernanceRoutes client={client} loc={useLocation()} />;
  }
  window.history.replaceState(null, "", o.at);
  render(<Host />);
  const named = (path: string, method = "GET") => svc.sent.filter((s) => s.path === path && s.method === method).map((s) => s.library);
  return { svc, named, push: (state: Record<string, unknown>) => push(state) };
}

const picker = () => screen.getByRole("combobox", { name: "Project" }) as HTMLSelectElement;
/** The projects the picker offers (their names are shown isolated, as user text). */
const pickerNames = () => [...picker().options].map((o) => (o.textContent ?? "").replace(/[\u2068\u2069]/g, ""));
/** The page is library B's: its list, its records, and nothing of A's. */
async function showsB(what: "fieldwork" | "audit") {
  await waitFor(() => expect(pickerNames()).toEqual([HOLDS["lib-b"].project]));
  if (what === "fieldwork") {
    await screen.findByRole("button", { name: `Withdraw consent of ${HOLDS["lib-b"].code}` });
    expect(screen.queryByText(HOLDS["lib-a"].code)).toBeNull();
  } else {
    await screen.findByText(HOLDS["lib-b"].actor);
    await screen.findByText(HOLDS["lib-b"].item);
    expect(screen.queryByText(HOLDS["lib-a"].actor)).toBeNull();
    expect(screen.queryByText(HOLDS["lib-a"].item)).toBeNull();
  }
  expect(screen.queryByRole("dialog")).toBeNull();
}
const withdrawButton = (library: Library) => screen.findByRole("button", { name: `Withdraw consent of ${HOLDS[library].code}` });
async function askToWithdraw(reason: string) {
  fireEvent.click(await withdrawButton("lib-a"));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: reason } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Withdraw consent" }));
}

describe("Fieldwork names the library its list of projects came from (FR-1198)", () => {
  it("once the list has answered, every request of the screen names its library, and nothing changes while that library is open", async () => {
    const { svc, named } = openPage({ at: "/fieldwork" });
    await withdrawButton("lib-a");
    expect([named("/projects/p1/participants"), named("/projects/p1/sessions"), named("/projects/p1/consents")]).toEqual([["lib-a"], ["lib-a"], ["lib-a"]]);
    // The list itself, the libraries and the event stream name none.
    expect(named("/projects")).toEqual([null]);
    await askToWithdraw("An invented reason");
    expect(await screen.findByRole("status", { name: "Fieldwork result" })).toBeTruthy();
    expect(svc.withdrawn).toEqual([{ library: "lib-a", body: { reason: "An invented reason" } }]);
    expect(svc.listReads).toBe(1);
  });

  it("the service has another library open and no event said so: “Withdraw consent” names the screen's library, is refused, and the page then shows the open library's list and records", async () => {
    const { svc, named } = openPage({ at: "/fieldwork?project=p1" });
    await withdrawButton("lib-a");
    fireEvent.change(screen.getByLabelText("Place"), { target: { value: "A place typed for library A" } });
    svc.open = "lib-b";
    await askToWithdraw("A reason typed for library A");
    await showsB("fieldwork");
    // Exactly one withdrawal was sent, for A; nothing typed for A is on B's page.
    expect(svc.withdrawn).toEqual([{ library: "lib-a", body: { reason: "A reason typed for library A" } }]);
    expect((screen.getByLabelText("Place") as HTMLInputElement).value).toBe("");
    expect(screen.queryByDisplayValue("A reason typed for library A")).toBeNull();
    await settle();
    expect(svc.listReads).toBe(2);
    expect(named("/projects/p1/participants").at(-1)).toBe("lib-b");
    expect(svc.withdrawn).toHaveLength(1);
    // The new screen works in the open library.
    fireEvent.click(await withdrawButton("lib-b"));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Withdraw consent" }));
    await waitFor(() => expect(svc.withdrawn.map((w) => w.library)).toEqual(["lib-a", "lib-b"]));
    expect(await screen.findByRole("status", { name: "Fieldwork result" })).toBeTruthy();
  });

  it("the list came from one library and the service has another open when the screen makes its first reads: they are refused together, the list is read once more, and the page ends on the open library (no loop)", async () => {
    const page = openPage({
      at: "/fieldwork",
      afterList: (n) => {
        if (n === 1) page.svc.open = "lib-b";
      },
    });
    const { svc, named } = page;
    await showsB("fieldwork");
    await settle(300);
    // Never the other library's records under this library's list: the first reads named the list's library.
    expect([named("/projects/p1/participants"), named("/projects/p1/sessions"), named("/projects/p1/consents")]).toEqual([
      ["lib-a", "lib-b"],
      ["lib-a", "lib-b"],
      ["lib-a", "lib-b"],
    ]);
    expect(svc.listReads).toBe(2);
    expect(screen.queryByText(closedText)).toBeNull();
  });

  it("a screen opened from the address before the list answered makes each first read once, unnamed, and keeps what was typed when the list arrives; its later requests name the list's library", async () => {
    const list = gate();
    const { svc, named } = openPage({ at: "/fieldwork?project=p1", lists: { 1: list.promise } });
    await withdrawButton("lib-a");
    fireEvent.change(screen.getByLabelText("Place"), { target: { value: "A place typed before the list" } });
    list.release();
    await waitFor(() => expect(pickerNames()).toEqual([HOLDS["lib-a"].project]));
    await settle();
    expect((screen.getByLabelText("Place") as HTMLInputElement).value).toBe("A place typed before the list");
    expect([named("/projects/p1/participants"), named("/projects/p1/sessions"), named("/projects/p1/consents")]).toEqual([[null], [null], [null]]);
    await askToWithdraw("");
    await waitFor(() => expect(svc.withdrawn.map((w) => w.library)).toEqual(["lib-a"]));
    await waitFor(() => expect(named("/projects/p1/participants")).toEqual([null, "lib-a"]));
  });

  it("the stream names another library while a request of the old screen is still to be sent: that request names the old screen's library, and the new page is left alone", async () => {
    const held = gate();
    const { svc, named, push } = openPage({ at: "/fieldwork?project=p1", withdrawal: held.promise });
    await withdrawButton("lib-a");
    await waitFor(() => expect(named("/projects")).toEqual([null]));
    await askToWithdraw("An invented reason");
    await waitFor(() => expect(svc.withdrawn).toHaveLength(1));
    svc.open = "lib-b";
    push({ open: true, libraryId: "lib-b", mode: "read-write" });
    await showsB("fieldwork");
    const lists = svc.listReads;
    const before = named("/projects/p1/participants").length;
    // The old screen's change ends now; it reads its records again, as it does after each act.
    held.release();
    await waitFor(() => expect(named("/projects/p1/participants").length).toBe(before + 1));
    expect(named("/projects/p1/participants").at(-1)).toBe("lib-a");
    await settle();
    expect(svc.listReads).toBe(lists);
    await showsB("fieldwork");
    expect(screen.queryByText(closedText)).toBeNull();
  });

  it("after a refusal has put the page on the open library, the stream's late word of that library takes nothing typed away and reads no record again", async () => {
    const { svc, named, push } = openPage({ at: "/fieldwork?project=p1" });
    await withdrawButton("lib-a");
    svc.open = "lib-b";
    await askToWithdraw("A reason typed for library A");
    await showsB("fieldwork");
    fireEvent.change(screen.getByLabelText("Place"), { target: { value: "A place typed for library B" } });
    fireEvent.click(await withdrawButton("lib-b"));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "A reason typed for library B" } });
    const reads = named("/projects/p1/participants").length;
    // The stream only now says what the page already shows.
    push({ open: true, libraryId: "lib-b", mode: "read-write" });
    await settle(300);
    expect((screen.getByLabelText("Place") as HTMLInputElement).value).toBe("A place typed for library B");
    expect(within(screen.getByRole("dialog")).getByRole("textbox")).toBe(within(dialog).getByRole("textbox"));
    expect((within(dialog).getByRole("textbox") as HTMLTextAreaElement).value).toBe("A reason typed for library B");
    expect(named("/projects/p1/participants")).toHaveLength(reads);
    expect(pickerNames()).toEqual([HOLDS["lib-b"].project]);
    // The screen goes on working in the open library, and a later change of library is still followed.
    fireEvent.click(within(dialog).getByRole("button", { name: "Withdraw consent" }));
    await waitFor(() => expect(svc.withdrawn.map((w) => w.library)).toEqual(["lib-a", "lib-b"]));
    svc.open = "lib-a";
    push({ open: true, libraryId: "lib-a", mode: "read-write" });
    await waitFor(() => expect(pickerNames()).toEqual([HOLDS["lib-a"].project]));
    await withdrawButton("lib-a");
    expect((screen.getByLabelText("Place") as HTMLInputElement).value).toBe("");
    expect(named("/projects/p1/participants").at(-1)).toBe("lib-a");
  });

  it("a list read again while the screen stays (no refusal, no word of a change) that comes from another library gives a fresh screen that names that library", async () => {
    const { svc, named, push } = openPage({ at: "/fieldwork?project=p1" });
    await withdrawButton("lib-a");
    await waitFor(() => expect(named("/projects")).toEqual([null]));
    fireEvent.change(screen.getByLabelText("Place"), { target: { value: "A place typed for library A" } });
    svc.open = "lib-b";
    // The stream's opening state, then a state of the same library (as when its mode is told again): the list is read again.
    push({ open: true, libraryId: "lib-a", mode: "read-write" });
    push({ open: true, libraryId: "lib-a", mode: "read-write" });
    await showsB("fieldwork");
    expect((screen.getByLabelText("Place") as HTMLInputElement).value).toBe("");
    await settle();
    expect(svc.listReads).toBe(2);
    expect(named("/projects/p1/participants").at(-1)).toBe("lib-b");
    expect(screen.queryByText(closedText)).toBeNull();
  });

  it("a list that names no library, after one that did, leaves the screen and its library as they are", async () => {
    const { svc, named, push } = openPage({ at: "/fieldwork?project=p1", unnamedLists: [2] });
    await withdrawButton("lib-a");
    await waitFor(() => expect(named("/projects")).toEqual([null]));
    fireEvent.change(screen.getByLabelText("Place"), { target: { value: "A place typed for library A" } });
    const reads = named("/projects/p1/participants").length;
    push({ open: true, libraryId: "lib-a", mode: "read-write" });
    push({ open: true, libraryId: "lib-a", mode: "read-write" });
    await waitFor(() => expect(svc.listReads).toBe(2));
    await settle();
    expect((screen.getByLabelText("Place") as HTMLInputElement).value).toBe("A place typed for library A");
    expect(named("/projects/p1/participants")).toHaveLength(reads);
    await askToWithdraw("An invented reason");
    await waitFor(() => expect(svc.withdrawn.map((w) => w.library)).toEqual(["lib-a"]));
    // The page still knows whose list it shows: a refusal for that library starts it again.
    svc.open = "lib-b";
    fireEvent.click(await withdrawButton("lib-a"));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Withdraw consent" }));
    await showsB("fieldwork");
  });

  it("the page was changed to Governance before the refusal came: that screen is not reset", async () => {
    const held = gate();
    const { svc } = openPage({ at: "/fieldwork?project=p1", withdrawal: held.promise });
    await withdrawButton("lib-a");
    svc.open = "lib-b";
    await askToWithdraw("An invented reason");
    await waitFor(() => expect(svc.withdrawn).toHaveLength(1));
    navigate("/governance?project=p1");
    const save = await screen.findByRole("button", { name: "Save changes" });
    const lists = svc.listReads;
    held.release();
    await settle(300);
    expect(svc.listReads).toBe(lists);
    expect(screen.getByRole("button", { name: "Save changes" })).toBe(save);
    expect(pickerNames()).toEqual([HOLDS["lib-a"].project]);
  });

  it("the Governance form is still made anew by the stream's word of another library, also when the list shown already came from it", async () => {
    const { svc, push } = openPage({ at: "/governance?project=p1" });
    const save = await screen.findByRole("button", { name: "Save changes" });
    svc.open = "lib-b";
    push({ open: true, libraryId: "lib-a", mode: "read-write" });
    push({ open: true, libraryId: "lib-a", mode: "read-write" });
    // The list read again is the other library's; the form is not made anew by a list.
    await waitFor(() => expect(pickerNames()).toEqual([HOLDS["lib-b"].project]));
    expect(screen.getByRole("button", { name: "Save changes" })).toBe(save);
    const lists = svc.listReads;
    push({ open: true, libraryId: "lib-b", mode: "read-write" });
    await waitFor(() => expect(svc.listReads).toBeGreaterThan(lists));
    await waitFor(() => expect(screen.getByRole("button", { name: "Save changes" })).not.toBe(save));
  });

  it("an older service, whose list names no library: no request names one, and everything is as before", async () => {
    const { svc, named } = openPage({ at: "/fieldwork", older: true });
    await withdrawButton("lib-a");
    await askToWithdraw("An invented reason");
    expect(await screen.findByRole("status", { name: "Fieldwork result" })).toBeTruthy();
    await settle();
    expect(svc.withdrawn).toEqual([{ library: null, body: { reason: "An invented reason" } }]);
    expect(svc.sent.map((s) => s.library)).toEqual(svc.sent.map(() => null));
    expect(named("/projects/p1/participants")).toHaveLength(2);
    expect(svc.listReads).toBe(1);
  });
});

describe("the Audit log names the library its list of projects came from (FR-1198)", () => {
  it("every read and “Set aside” name the screen's library while it is open", async () => {
    const { svc, named } = openPage({ at: "/audit" });
    await screen.findByText(HOLDS["lib-a"].actor);
    fireEvent.click(screen.getByRole("button", { name: "Verify integrity" }));
    fireEvent.click(screen.getByRole("button", { name: "Show the library's audit log" }));
    fireEvent.click(screen.getByRole("button", { name: "Verify the library's audit log" }));
    await screen.findByText(HOLDS["lib-a"].libraryActor);
    await waitFor(() => expect([named("/projects/p1/audit"), named("/projects/p1/attention"), named("/projects/p1/audit/verify"), named("/libraries/audit"), named("/libraries/audit/verify")]).toEqual([["lib-a"], ["lib-a"], ["lib-a"], ["lib-a"], ["lib-a"]]));
    fireEvent.click(await screen.findByRole("button", { name: "Set aside…" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "An invented reason" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Set aside" }));
    await waitFor(() => expect(svc.setAside).toEqual([{ library: "lib-a", body: { reason: "An invented reason" } }]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(svc.listReads).toBe(1);
  });

  it("the service has another library open (this page follows no event stream): “Set aside” names the screen's library, is refused, and the page shows the open library's log and marks", async () => {
    const { svc } = openPage({ at: "/audit?project=p1" });
    await screen.findByText(HOLDS["lib-a"].item);
    svc.open = "lib-b";
    fireEvent.click(await screen.findByRole("button", { name: "Set aside…" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "A reason typed for library A" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Set aside" }));
    await showsB("audit");
    expect(svc.setAside).toEqual([{ library: "lib-a", body: { reason: "A reason typed for library A" } }]);
    expect(screen.queryByDisplayValue("A reason typed for library A")).toBeNull();
    await settle();
    expect(svc.listReads).toBe(2);
    expect(svc.setAside).toHaveLength(1);
  });

  it.each([
    ["an older page of the log", "Older events", "/projects/p1/audit"],
    ["the check of the log", "Verify integrity", "/projects/p1/audit/verify"],
    ["the library's own log", "Show the library's audit log", "/libraries/audit"],
    ["the check of the library's own log", "Verify the library's audit log", "/libraries/audit/verify"],
  ])("%s, asked after the service opened another library: refused, and the page shows the open library's", async (_what, button, path) => {
    const { svc, named } = openPage({ at: "/audit?project=p1" });
    await screen.findByText(HOLDS["lib-a"].actor);
    await waitFor(() => expect(named("/projects")).toEqual([null]));
    svc.open = "lib-b";
    fireEvent.click(screen.getByRole("button", { name: button }));
    await showsB("audit");
    expect(named(path).filter((l) => l === "lib-a").length).toBeGreaterThanOrEqual(1);
    // Nothing of the other library was shown under this one's list: every answer given to A's screen was A's or a refusal.
    expect(screen.queryByText(HOLDS["lib-a"].libraryActor)).toBeNull();
    await settle();
    expect(svc.listReads).toBe(2);
  });
});
