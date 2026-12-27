/**
 * FR-1209 (1): the Watched folders screen names, on every request of the library, the library it holds (from the list
 * of libraries at load, then from the event stream). The mocked service has two libraries with the same project and
 * the same folder id and refuses a request named for the one that is not open, as the real one does before the
 * request's handler runs. A refusal takes the screen the way it already takes when the stream states another library
 * (read afresh), and the refusal's own sentence is never shown. Invented names only.
 */
import { LIBRARY_CLOSED_TEXT, type WatchedFolderFilesResponse, type WatchedFolderSummary } from "@ao/shared";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeShell, type FakeShell } from "../test/desktopShell";
import { server, serviceError, testClient, url, useMockService } from "../test/service";
import { gate, LIB_A as A, LIB_B as B, liveEvents, twoLibraries, watchText } from "../test/twoLibraries";
import { WatchedFoldersRoute } from "./WatchedFolders";

const fake = vi.hoisted(() => ({ shell: undefined as FakeShell | undefined }));
vi.mock("../desktopShell", () => ({ desktopShell: () => fake.shell, inDesktopShell: () => !!fake.shell }));

useMockService();
beforeEach(() => {
  fake.shell = fakeShell();
  fake.shell.pickWatchFolder.mockResolvedValue({ grantId: "a".repeat(32), name: "Invented folder" });
});
afterEach(() => {
  fake.shell = undefined;
});

const FOLDERS = "/projects/p1/watched-folders";
const ZERO = { cameIn: 0, alreadyInLibrary: 0, notDownloaded: 0, notDownloadedBytes: 0, waiting: 0, didNotComeIn: 0, changed: 0, gone: 0 };
let seq = 0;
const folder = (o: Partial<WatchedFolderSummary>): WatchedFolderSummary => ({
  seq: ++seq,
  id: "w1",
  label: "Invented scans",
  recursive: false,
  place: { provider: "google-drive", providerName: "Google Drive", display: "Google Drive/Invented/Scans" },
  state: "watching",
  scanning: false,
  choices: { paused: false, notDownloaded: "leave" },
  counts: ZERO,
  ...o,
});
const A_SCANS = "Scans of library A";
const A_LETTERS = "Letters of library A";
const B_SCANS = "Scans of library B";
const A_ELSEWHERE = "Elsewhere of library A";
const B_ELSEWHERE = "Elsewhere of library B";

/**
 * Library A (two folders: one with files not downloaded, one out of reach) is open; library B has the same project and
 * a folder of the same id. `changes` is what reached each library's own handlers; a refused request reaches none.
 */
function service(o: { libraries?: () => Promise<void>; lockedInA?: boolean; notSetUp?: boolean } = {}) {
  seq = 0;
  const two = twoLibraries();
  const events = liveEvents();
  const lists: Record<string, WatchedFolderSummary[]> = {
    [A]: [folder({ label: A_SCANS, counts: { ...ZERO, notDownloaded: 3, notDownloadedBytes: 2_500_000, didNotComeIn: 1 } }), folder({ id: "w2", label: A_LETTERS, state: "unreachable" })],
    [B]: [folder({ label: B_SCANS })],
  };
  // A folder of the same id in both libraries that is not set up on this computer: each offers the chooser.
  if (o.notSetUp) for (const [lib, label] of [[A, A_ELSEWHERE], [B, B_ELSEWHERE]] as const) lists[lib]!.push(folder({ id: "w3", label, state: "not-set-up", place: null }));
  const changes: Record<string, string[]> = { [A]: [], [B]: [] };
  let onPatch: (() => Response) | undefined;
  const here = () => two.open() ?? A;
  const changed = (what: string, answer: () => Response) => () => {
    changes[here()]!.push(what);
    return answer();
  };
  server.use(
    two.door,
    events.handler,
    http.get(url("/libraries"), async () => {
      const current = { libraryId: here(), name: "An invented library", mode: "read-write" };
      await o.libraries?.();
      return HttpResponse.json({ libraries: [], current });
    }),
    http.get(url("/projects"), () => HttpResponse.json({ projects: [{ id: "p1", name: "An invented project", encrypted: false, unlocked: true }] })),
    http.get(url("/projects/p1/collections"), () => HttpResponse.json({ collections: [{ id: "c1", projectId: "p1", name: here() === A ? "Collection of A" : "Collection of B" }] })),
    http.get(url(FOLDERS), () => (o.lockedInA && here() === A ? serviceError(423, "PROJECT_LOCKED", "The project is locked.") : HttpResponse.json({ seq: ++seq, folders: lists[here()] }))),
    http.post(url("/projects/p1/unlock"), changed("unlock", () => HttpResponse.json({ unlocked: true }))),
    http.post(url(FOLDERS), changed("add", () => HttpResponse.json(folder({ id: "w9", label: "Added" }), { status: 201 }))),
    http.patch(url(`${FOLDERS}/:wid`), () => {
      if (onPatch) return onPatch();
      changes[here()]!.push("patch");
      return HttpResponse.json({ ...lists[here()]![0]!, seq: ++seq, state: "paused", choices: { paused: true, notDownloaded: "leave" } });
    }),
    http.put(url(`${FOLDERS}/:wid/folder`), changed("folder", () => HttpResponse.json(folder({ id: "w3", label: "Chosen" })))),
    http.post(url(`${FOLDERS}/:wid/retry`), changed("retry", () => HttpResponse.json(folder({ id: "w2", label: A_LETTERS })))),
    http.delete(url(`${FOLDERS}/:wid`), changed("remove", () => HttpResponse.json({ removed: true }))),
    http.get(url(`${FOLDERS}/:wid/files`), () =>
      HttpResponse.json({ total: 1, items: [{ file: "invented.pdf", kind: "changed", reason: "The file in the folder has changed since it was brought in. The library's copy is unchanged.", bytes: 2000, sourceId: "s1" }] } satisfies WatchedFolderFilesResponse),
    ),
  );
  return {
    ...two,
    events,
    changes,
    answerPatch: (f: () => Response) => {
      onPatch = f;
    },
  };
}
type Svc = ReturnType<typeof service>;

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 40))));
const push = async (svc: Svc, type: string, data: unknown) => {
  await act(async () => svc.events.push(type, data));
  await settle();
};
const states = (svc: Svc, library: string) => push(svc, "library.state", { open: true, libraryId: library, mode: "read-write" });
const card = (name: string) => screen.queryByRole("region", { name });
const lists = (svc: Svc) => svc.of("GET", FOLDERS).length;

/** The screen on library A: read once, then told of A by the stream too. */
async function show(svc: Svc, told = true) {
  const view = render(<WatchedFoldersRoute client={testClient()} loc={{ pathname: "/settings/watched-folders", search: "?project=p1" }} />);
  await waitFor(() => expect(svc.events.open()).toBe(true));
  await waitFor(() => expect(card(A_SCANS)).toBeTruthy());
  await settle();
  if (told) await states(svc, A);
  return view;
}
const onB = async () => {
  await waitFor(() => expect(card(B_SCANS)).toBeTruthy());
  expect(card(A_SCANS)).toBeNull();
  expect(card(A_LETTERS)).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  await settle();
};
/** What the page shows once the stream itself has stated B: the text every refusal must end on. */
async function textWhenTheStreamStatesB(): Promise<string> {
  const svc = service();
  await show(svc);
  svc.serve(B);
  await states(svc, B);
  await onB();
  const text = document.body.textContent ?? "";
  cleanup();
  return text;
}
const FRESH = [`GET ${FOLDERS} → -`, "GET /projects/p1/collections → -"];

type User = ReturnType<typeof userEvent.setup>;
const button = (name: string, within_: HTMLElement = document.body) => within(within_).getByRole("button", { name });
/** Each act of the screen, up to the press that sends its request. `before`: what is done while A is still open. */
const acts: Array<{ name: string; before?: (user: User) => Promise<void>; press: (user: User) => Promise<void>; refusedAs: string }> = [
  {
    name: "“Start watching” in the dialog of a new folder",
    before: async (user) => {
      await user.click(button("Add a folder…"));
      const dialog = await screen.findByRole("dialog", { name: "Add a watched folder" });
      await user.type(within(dialog).getByLabelText("Name shown here (optional)"), "An invented label");
    },
    press: (user) => user.click(button("Start watching", screen.getByRole("dialog"))),
    refusedAs: `POST ${FOLDERS}`,
  },
  { name: "“Pause”", press: (user) => user.click(button(`Pause watching “${A_SCANS}”`)), refusedAs: `PATCH ${FOLDERS}/w1` },
  { name: "“Try again”", press: (user) => user.click(button(`Try again for “${A_LETTERS}”`)), refusedAs: `POST ${FOLDERS}/w2/retry` },
  {
    name: "“Stop watching” in the dialog",
    before: async (user) => {
      await user.click(button(`Remove “${A_SCANS}”…`));
      await screen.findByRole("dialog");
    },
    press: (user) => user.click(button("Stop watching", screen.getByRole("dialog"))),
    refusedAs: `DELETE ${FOLDERS}/w1`,
  },
  {
    name: "“Download and import” in the dialog",
    before: async (user) => {
      await user.click(within(card(A_SCANS)!).getByRole("radio", { name: "Download and import them" }));
      await screen.findByRole("dialog");
    },
    press: (user) => user.click(button("Download and import", screen.getByRole("dialog"))),
    refusedAs: `PATCH ${FOLDERS}/w1`,
  },
  { name: "“Show files that did not come in”", press: (user) => user.click(button(`Show files that did not come in for “${A_SCANS}”`)), refusedAs: `GET ${FOLDERS}/w1/files` },
];

describe("Watched folders — each request names the library on screen (FR-1209)", () => {
  it("the first reads name nothing; once the library is known every request of it names it, and the stream and the list of libraries name none", async () => {
    const svc = service();
    const user = userEvent.setup();
    await show(svc, false);
    expect(svc.sent.length).toBeGreaterThanOrEqual(5);
    expect(svc.sent.map((s) => s.named)).toEqual(svc.sent.map(() => null));
    const from = svc.sent.length;
    await states(svc, A);
    // The stream stating the library the list of libraries named reads nothing.
    expect(svc.since(from)).toEqual([]);
    await user.click(button(`Show files that did not come in for “${A_SCANS}”`));
    await screen.findByText("invented.pdf");
    await user.click(button(`Try again for “${A_LETTERS}”`));
    await waitFor(() => expect(svc.changes[A]).toEqual(["retry"]));
    await user.click(button("Add a folder…"));
    await user.click(button("Start watching", await screen.findByRole("dialog")));
    await waitFor(() => expect(svc.changes[A]).toEqual(["retry", "add"]));
    await user.click(button(`Pause watching “${A_SCANS}”`));
    await waitFor(() => expect(svc.changes[A]).toEqual(["retry", "add", "patch"]));
    await user.click(button(`Remove “${A_SCANS}”…`));
    await user.click(button("Stop watching", await screen.findByRole("dialog")));
    await waitFor(() => expect(svc.changes[A]).toEqual(["retry", "add", "patch", "remove"]));
    await settle();
    expect(svc.since(from)).toEqual([
      `GET ${FOLDERS}/w1/files → ${A}`,
      `POST ${FOLDERS}/w2/retry → ${A}`,
      // The dialog of a new folder reads the collections again.
      `GET /projects/p1/collections → ${A}`,
      `POST ${FOLDERS} → ${A}`,
      `PATCH ${FOLDERS}/w1 → ${A}`,
      `DELETE ${FOLDERS}/w1 → ${A}`,
    ]);
    expect(svc.sent.filter((s) => s.refused)).toEqual([]);
    expect(svc.of("GET", "/events").map((s) => s.named)).toEqual([null]);
    expect(svc.of("GET", "/libraries").map((s) => s.named)).toEqual([null]);
  });

  for (const c of acts) {
    it(`${c.name}, pressed after library B took A's place unheard: named for A and refused; the screen reads afresh and shows B's, B is not changed, and the refusal's sentence is never shown`, async () => {
      const expected = await textWhenTheStreamStatesB();
      const svc = service();
      const user = userEvent.setup();
      await show(svc);
      const seen = watchText();
      await c.before?.(user);
      svc.serve(B);
      const from = svc.sent.length;
      await c.press(user);
      await onB();
      expect(svc.since(from)[0]).toBe(`${c.refusedAs} → ${A}`);
      // One refusal, then one set of fresh reads that name no library.
      expect(svc.sent.slice(from).filter((s) => s.refused)).toHaveLength(1);
      expect(svc.since(from + 1).sort()).toEqual([...FRESH].sort());
      expect(svc.changes).toEqual({ [A]: [], [B]: [] });
      expect(seen.ever(LIBRARY_CLOSED_TEXT)).toBe(false);
      expect(document.body.textContent).toBe(expected);
      // The api objects stayed the same ones: the stream was not opened again, the first reads were not repeated.
      expect(svc.events.connections()).toBe(1);
      expect(lists(svc)).toBe(2);
      expect(svc.of("GET", "/libraries")).toHaveLength(1);
      expect(svc.of("GET", "/projects")).toHaveLength(1);

      // The stream then states B: nothing is read a second time, and the next press is B's own.
      const then = svc.sent.length;
      await states(svc, B);
      expect(svc.since(then)).toEqual([]);
      await user.click(button(`Pause watching “${B_SCANS}”`));
      await waitFor(() => expect(svc.changes).toEqual({ [A]: [], [B]: ["patch"] }));
      expect(svc.since(then)).toEqual([`PATCH ${FOLDERS}/w1 → ${B}`]);
      expect(seen.ever(LIBRARY_CLOSED_TEXT)).toBe(false);
    });
  }

  it("the record panel's reads name the library too: opened after B took A's place, they are refused, the panel goes with the way out and no sentence shows", async () => {
    const expected = await textWhenTheStreamStatesB();
    const svc = service();
    const user = userEvent.setup();
    await show(svc);
    const seen = watchText();
    await user.click(button(`Show files that did not come in for “${A_SCANS}”`));
    await screen.findByText("invented.pdf");
    svc.serve(B);
    const from = svc.sent.length;
    await user.click(screen.getByRole("button", { name: /Open the source/ }));
    await onB();
    const panel = svc.sent.slice(from).filter((s) => s.path.startsWith("/projects/p1/sources/s1"));
    expect(panel.length).toBeGreaterThan(0);
    expect(panel.every((s) => s.named === A && s.refused)).toBe(true);
    expect(svc.since(from).filter((l) => l.endsWith("→ -")).sort()).toEqual([...FRESH].sort());
    expect(screen.queryByRole("region", { name: "Source" })).toBeNull();
    expect(seen.ever(LIBRARY_CLOSED_TEXT)).toBe(false);
    expect(document.body.textContent).toBe(expected);
  });

  it("the unlock form's request names the library too: sent after B took A's place, it is refused, nothing is unlocked in B, the form goes with the way out and no sentence shows", async () => {
    const shown = async (svc: Svc) => {
      render(<WatchedFoldersRoute client={testClient()} loc={{ pathname: "/settings/watched-folders", search: "?project=p1" }} />);
      await waitFor(() => expect(svc.events.open()).toBe(true));
      await screen.findByLabelText("Passphrase or recovery code");
      await settle();
      await states(svc, A);
    };
    // What the stream's own way to B shows.
    const first = service({ lockedInA: true });
    await shown(first);
    first.serve(B);
    await states(first, B);
    await onB();
    const expected = document.body.textContent;
    cleanup();

    const svc = service({ lockedInA: true });
    const user = userEvent.setup();
    await shown(svc);
    const seen = watchText();
    await user.type(screen.getByLabelText("Passphrase or recovery code"), "an invented passphrase");
    svc.serve(B);
    const from = svc.sent.length;
    await user.click(button("Unlock"));
    await onB();
    expect(svc.since(from)[0]).toBe(`POST /projects/p1/unlock → ${A}`);
    expect(svc.sent.slice(from).filter((s) => s.refused)).toHaveLength(1);
    expect(svc.since(from + 1).sort()).toEqual([...FRESH].sort());
    expect(svc.changes).toEqual({ [A]: [], [B]: [] });
    expect(screen.queryByLabelText("Passphrase or recovery code")).toBeNull();
    expect(seen.ever(LIBRARY_CLOSED_TEXT)).toBe(false);
    expect(document.body.textContent).toBe(expected);
  });

  it("three refusals together: one way out and one set of fresh reads", async () => {
    const svc = service();
    const user = userEvent.setup();
    await show(svc);
    const seen = watchText();
    const g = gate();
    svc.holdRefusals(g.held);
    svc.serve(B);
    const from = svc.sent.length;
    await user.click(button(`Pause watching “${A_SCANS}”`));
    await user.click(button(`Try again for “${A_LETTERS}”`));
    await user.click(button(`Show files that did not come in for “${A_SCANS}”`));
    await waitFor(() => expect(svc.sent.slice(from).filter((s) => s.refused && s.named === A)).toHaveLength(3));
    const held = svc.sent.length;
    await act(async () => g.release());
    await onB();
    expect(svc.since(held).sort()).toEqual([...FRESH].sort());
    expect(svc.changes).toEqual({ [A]: [], [B]: [] });
    expect(seen.ever(LIBRARY_CLOSED_TEXT)).toBe(false);
  });

  it("a refusal for A that arrives after the stream moved the screen to B changes nothing and reads nothing", async () => {
    const svc = service();
    const user = userEvent.setup();
    await show(svc);
    const seen = watchText();
    const g = gate();
    svc.holdRefusals(g.held);
    svc.serve(B);
    await user.click(button(`Pause watching “${A_SCANS}”`));
    await waitFor(() => expect(svc.of("PATCH", `${FOLDERS}/w1`)).toEqual([expect.objectContaining({ named: A, refused: true })]));
    await states(svc, B);
    await onB();
    const count = svc.sent.length;
    const text = document.body.textContent;
    await act(async () => g.release());
    await settle();
    expect(svc.since(count)).toEqual([]);
    expect(document.body.textContent).toBe(text);
    expect(seen.ever(LIBRARY_CLOSED_TEXT)).toBe(false);
    // The screen still holds B.
    await user.click(button(`Pause watching “${B_SCANS}”`));
    await waitFor(() => expect(svc.changes).toEqual({ [A]: [], [B]: ["patch"] }));
    expect(svc.of("PATCH", `${FOLDERS}/w1`).at(-1)).toMatchObject({ named: B, refused: false });
  });

  it("a request that fails for another reason, and a closed library (no reason given), are said as before and the screen stays", async () => {
    const svc = service();
    const user = userEvent.setup();
    await show(svc);
    svc.answerPatch(() => serviceError(400, "VALIDATION", "An invented refusal of the service."));
    await user.click(button(`Pause watching “${A_SCANS}”`));
    expect((await within(card(A_SCANS)!).findByRole("alert")).textContent).toBe("An invented refusal of the service.");
    svc.answerPatch(() => serviceError(409, "LIBRARY_CLOSED", LIBRARY_CLOSED_TEXT));
    const from = svc.sent.length;
    await user.click(button(`Pause watching “${A_SCANS}”`));
    await waitFor(() => expect(within(card(A_SCANS)!).getByRole("alert").textContent).toBe(LIBRARY_CLOSED_TEXT));
    await settle();
    expect(card(A_LETTERS)).toBeTruthy();
    // A 409 reads the list again, as before, and still for A: the screen did not let go of its library.
    expect(svc.since(from)).toEqual([`PATCH ${FOLDERS}/w1 → ${A}`, `GET ${FOLDERS} → ${A}`]);
  });

  it("after a refusal the stream says no library, then B: the “no library” view, then B's page read once more; no sentence", async () => {
    const svc = service();
    const user = userEvent.setup();
    await show(svc);
    const seen = watchText();
    svc.serve(B);
    await user.click(button(`Pause watching “${A_SCANS}”`));
    await onB();
    expect(lists(svc)).toBe(2);
    await push(svc, "library.state", { open: false });
    expect(screen.getByRole("status").textContent).toBe("No library is open. Open one from the library to see its watched folders.");
    await states(svc, B);
    await onB();
    expect(lists(svc)).toBe(3);
    expect(svc.sent.filter((s) => s.refused)).toHaveLength(1);
    expect(seen.ever(LIBRARY_CLOSED_TEXT)).toBe(false);
  });

  it("a state of A that was still in the stream arrives after the refusal: the next press is refused once more and the screen ends on B, with no sentence and no loop", async () => {
    const svc = service();
    const user = userEvent.setup();
    await show(svc);
    const seen = watchText();
    svc.serve(B);
    await user.click(button(`Pause watching “${A_SCANS}”`));
    await onB();
    const from = svc.sent.length;
    await states(svc, A);
    expect(svc.since(from)).toEqual([]);
    await user.click(button(`Pause watching “${B_SCANS}”`));
    await waitFor(() => expect(lists(svc)).toBe(3));
    await onB();
    expect(svc.since(from).sort()).toEqual([...FRESH, `PATCH ${FOLDERS}/w1 → ${A}`].sort());
    await states(svc, B);
    await user.click(button(`Pause watching “${B_SCANS}”`));
    await waitFor(() => expect(svc.changes).toEqual({ [A]: [], [B]: ["patch"] }));
    expect(svc.sent.filter((s) => s.refused)).toHaveLength(2);
    expect(seen.ever(LIBRARY_CLOSED_TEXT)).toBe(false);
  });

  it("the list of libraries, asked at load and answered only after a refusal emptied the library: its answer does not put the library that went back", async () => {
    const late = gate();
    const svc = service({ libraries: () => late.held });
    const user = userEvent.setup();
    // The stream names A; the list of libraries (which would say A too) is still out.
    await show(svc);
    const seen = watchText();
    svc.serve(B);
    await user.click(button(`Pause watching “${A_SCANS}”`));
    await onB();
    await act(async () => late.release());
    await settle();
    const from = svc.sent.length;
    await user.click(button(`Pause watching “${B_SCANS}”`));
    await waitFor(() => expect(svc.changes).toEqual({ [A]: [], [B]: ["patch"] }));
    // No library is held until the stream names one: the press names none (as every press did before), never A.
    expect(svc.since(from)).toEqual([`PATCH ${FOLDERS}/w1 → -`]);
    expect(svc.sent.filter((s) => s.refused)).toHaveLength(1);
    expect(seen.ever(LIBRARY_CLOSED_TEXT)).toBe(false);
  });

  /**
   * The chooser of the desktop shell is open while the screen leaves library A. What it answers afterwards was chosen
   * for A: it opens no dialog on B's page and sends nothing.
   */
  const waysOut: Array<{ name: string; leave: (svc: Svc, user: User) => Promise<void> }> = [
    { name: "a refused request", leave: async (_svc, user) => user.click(button(`Pause watching “${A_SCANS}”`)) },
    { name: "the stream stating B", leave: (svc) => states(svc, B) },
  ];
  for (const w of waysOut) {
    it(`“Add a folder…”: the chooser is open while the screen leaves A by ${w.name}; its answer opens no dialog on B's page and nothing is added to B`, async () => {
      const svc = service();
      const user = userEvent.setup();
      await show(svc);
      const seen = watchText();
      let answer!: (picked: { grantId: string; name: string }) => void;
      fake.shell!.pickWatchFolder.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
      await user.click(button("Add a folder…"));
      await waitFor(() => expect(fake.shell!.pickWatchFolder).toHaveBeenCalledTimes(1));
      svc.serve(B);
      await w.leave(svc, user);
      await onB();
      const text = document.body.textContent;
      const from = svc.sent.length;
      await act(async () => answer({ grantId: "c".repeat(32), name: "Chosen under A" }));
      await settle();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(svc.since(from)).toEqual([]);
      expect(document.body.textContent).toBe(text);
      expect(seen.ever("Chosen under A")).toBe(false);
      // The button is free again: the next press is B's own chooser and dialog.
      await user.click(button("Add a folder…"));
      const dialog = await screen.findByRole("dialog", { name: "Add a watched folder" });
      expect(dialog.textContent).toContain("Invented folder");
      await user.click(button("Start watching", dialog));
      await waitFor(() => expect(svc.changes).toEqual({ [A]: [], [B]: ["add"] }));
      expect(seen.ever(LIBRARY_CLOSED_TEXT)).toBe(false);
    });

    it(`“Choose the folder on this Mac…”: the chooser is open while the screen leaves A by ${w.name}; its answer sends nothing, and B's folder of the same id keeps its place`, async () => {
      const svc = service({ notSetUp: true });
      const user = userEvent.setup();
      await show(svc);
      const seen = watchText();
      let answer!: (picked: { grantId: string; name: string }) => void;
      fake.shell!.pickWatchFolder.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
      await user.click(button(`Choose the folder on this Mac… for “${A_ELSEWHERE}”`));
      await waitFor(() => expect(fake.shell!.pickWatchFolder).toHaveBeenCalledTimes(1));
      svc.serve(B);
      await w.leave(svc, user);
      await onB();
      const text = document.body.textContent;
      const from = svc.sent.length;
      await act(async () => answer({ grantId: "c".repeat(32), name: "Chosen under A" }));
      await settle();
      expect(svc.since(from)).toEqual([]);
      expect(svc.changes).toEqual({ [A]: [], [B]: [] });
      expect(document.body.textContent).toBe(text);
      // B's folder is free for its own choice.
      await user.click(button(`Choose the folder on this Mac… for “${B_ELSEWHERE}”`));
      await waitFor(() => expect(svc.changes).toEqual({ [A]: [], [B]: ["folder"] }));
      expect(seen.ever(LIBRARY_CLOSED_TEXT)).toBe(false);
    });
  }
});
