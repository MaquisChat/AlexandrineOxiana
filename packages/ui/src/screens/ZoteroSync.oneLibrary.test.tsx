/**
 * FR-1209 (1): the Zotero screen names, on every request of the library, the library its event stream last stated. The
 * mocked service has two libraries with the same project and refuses a request named for the one that is not open, as
 * the real one does before the request's handler runs. A refusal takes the screen the way it already takes when the
 * stream states another library (read afresh), and the refusal's own sentence is never shown. Invented names only.
 */
import { LIBRARY_CLOSED_TEXT, zoteroSyncStatusLine, type ZoteroKeyCheckResponse, type ZoteroSyncSettingsRequest, type ZoteroSyncStateResponse } from "@ao/shared";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { OPEN_GOVERNANCE } from "../test/importService";
import { server, serviceError, testClient, url, useMockService } from "../test/service";
import { gate, LIB_A as A, LIB_B as B, liveEvents, twoLibraries, watchText } from "../test/twoLibraries";
import { ZoteroSync } from "./ZoteroSync";

useMockService();

const P1 = "019a6f00-0000-7000-8000-000000000001";
const P3 = "019a6f00-0000-7000-8000-000000000003";
const SETTINGS = "/zotero/sync/settings";
const A_ROW = "Zotero library user:42";
const B_ROW = "Zotero group 9";

const stateOf = (ref: string, more: Partial<ZoteroSyncStateResponse> = {}): ZoteroSyncStateResponse => ({
  readOnly: false,
  settingsNewer: false,
  keyStored: true,
  automatic: false,
  everyMinutes: 60,
  links: [{ ref, projectId: P1, structure: "collections", duplicates: "merge", fullDone: true, status: zoteroSyncStatusLine(undefined, new Date()) }],
  ...more,
});
const ACCESS: ZoteroKeyCheckResponse = {
  userId: "42",
  personal: { library: true, files: true, notes: true, write: false },
  groups: [{ ref: "group:7", name: "Invented reading group", write: false }],
  summary: "This key can read your library and 1 group library.",
};

/**
 * The service with library A open (a link of "user:42") and library B beside it (a link of "group:9", automatic on).
 * `changes` is what reached each library's own handlers; a refused request reaches none.
 */
function service(a: Partial<ZoteroSyncStateResponse> = {}) {
  const two = twoLibraries();
  const events = liveEvents();
  const states: Record<string, ZoteroSyncStateResponse> = { [A]: stateOf("user:42", a), [B]: stateOf("group:9", { automatic: true }) };
  const changes: Record<string, string[]> = { [A]: [], [B]: [] };
  let onRun: (() => Response) | undefined;
  const here = () => two.open() ?? A;
  server.use(
    two.door,
    events.handler,
    http.get(url("/zotero/sync"), () => HttpResponse.json(states[here()])),
    http.get(url("/zotero/sync/history"), () => HttpResponse.json({ runs: [] })),
    http.put(url(SETTINGS), async ({ request }) => {
      const body = (await request.json()) as ZoteroSyncSettingsRequest;
      changes[here()]!.push(`settings ${JSON.stringify(body)}`);
      states[here()] = { ...states[here()]!, automatic: body.automatic, everyMinutes: body.everyMinutes };
      return HttpResponse.json(states[here()]);
    }),
    http.post(url("/zotero/sync/run"), () => {
      if (onRun) return onRun();
      changes[here()]!.push("run");
      return HttpResponse.json({ started: true }, { status: 202 });
    }),
    http.post(url("/zotero/sync/stop"), () => {
      changes[here()]!.push("stop");
      return HttpResponse.json({ stopped: true });
    }),
    http.post(url("/zotero/key-check"), () => HttpResponse.json(ACCESS)),
    http.get(url("/projects/:id/review"), () => HttpResponse.json({ items: [], total: 0, offset: 0, limit: 0 })),
    http.get(url("/projects"), () =>
      HttpResponse.json({
        projects: [
          { id: P1, name: here() === A ? "Invented project of A" : "Invented project of B", encrypted: false, unlocked: true },
          { id: P3, name: "Invented notes", encrypted: false, unlocked: true },
        ],
      }),
    ),
    http.get(url("/projects/:id/governance"), () => HttpResponse.json({ yaml: OPEN_GOVERNANCE, sha256: "a".repeat(64), violations: [] })),
    http.get(url("/secrets/zotero-api-key"), () => HttpResponse.json({ stored: true })),
  );
  return {
    ...two,
    events,
    changes,
    answerRun: (f: () => Response) => {
      onRun = f;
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
const row = (name: string) => screen.queryByRole("region", { name });
const syncButton = () => screen.getByRole("button", { name: /^(Sync with Zotero now|Stop syncing)$/ });
const reads = (svc: Svc) => svc.of("GET", "/zotero/sync").length;

/** The screen on library A: read once before the stream said anything, then told of A. */
async function show(svc: Svc, known = true) {
  const view = render(<ZoteroSync client={testClient()} />);
  await waitFor(() => expect(svc.events.open()).toBe(true));
  await waitFor(() => expect(row(A_ROW)).toBeTruthy());
  await settle();
  if (known) await states(svc, A);
  return view;
}
/** The page shows library B's link and nothing of A's. */
const onB = async () => {
  await waitFor(() => expect(row(B_ROW)).toBeTruthy());
  expect(row(A_ROW)).toBeNull();
  await settle();
};
/** What the page shows once the stream itself has stated B: the text every refusal must end on. */
async function textWhenTheStreamStatesB(a: Partial<ZoteroSyncStateResponse> = {}): Promise<string> {
  const svc = service(a);
  await show(svc);
  svc.serve(B);
  await states(svc, B);
  await onB();
  const text = document.body.textContent ?? "";
  cleanup();
  return text;
}

describe("Zotero screen — each request names the library on screen (FR-1209)", () => {
  it("before the stream names a library nothing is named; after it, every request of the library names it, and the stream, the key and its check name none", async () => {
    const svc = service();
    const user = userEvent.setup();
    await show(svc, false);
    expect(svc.sent.length).toBeGreaterThanOrEqual(5);
    expect(svc.sent.map((s) => s.named)).toEqual(svc.sent.map(() => null));
    const from = svc.sent.length;
    await states(svc, A);
    // Learning the library's name reads nothing.
    expect(svc.since(from)).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Check the key" }));
    await waitFor(() => expect(row("Invented reading group")).toBeTruthy());
    await waitFor(() => expect(reads(svc)).toBe(2));
    await user.click(screen.getByRole("checkbox", { name: "Keep “Invented reading group” in step" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Into project for “Invented reading group”" }), P3);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(svc.changes[A]).toHaveLength(1));
    await waitFor(() => expect(reads(svc)).toBe(3));
    await user.click(syncButton());
    await waitFor(() => expect(svc.changes[A]).toEqual([expect.stringContaining("settings"), "run"]));
    await waitFor(() => expect(reads(svc)).toBe(4));
    await settle();

    const after = svc.sent.slice(from);
    const namedA = after.filter((s) => s.named === A).map((s) => `${s.method} ${s.path}`);
    const unnamed = after.filter((s) => s.named === null).map((s) => `${s.method} ${s.path}`);
    expect(new Set(unnamed)).toEqual(new Set(["POST /zotero/key-check"]));
    expect(new Set(namedA)).toEqual(new Set(["GET /zotero/sync", "GET /zotero/sync/history", `GET /projects/${P1}/review`, `GET /projects/${P3}/governance`, `PUT ${SETTINGS}`, "POST /zotero/sync/run"]));
    expect(after.filter((s) => s.refused)).toEqual([]);
    expect(svc.of("GET", "/events").map((s) => s.named)).toEqual([null]);
    expect(svc.of("GET", "/secrets/zotero-api-key").map((s) => s.named)).toEqual([null]);
  });

  const cases: Array<{ name: string; a?: Partial<ZoteroSyncStateResponse>; press: (user: ReturnType<typeof userEvent.setup>) => Promise<void>; refusedAs: string }> = [
    { name: "“Sync with Zotero now”", press: (user) => user.click(syncButton()), refusedAs: "POST /zotero/sync/run" },
    { name: "“Stop syncing”", a: { running: { ref: "user:42", done: 1, total: 10 } }, press: (user) => user.click(syncButton()), refusedAs: "POST /zotero/sync/stop" },
    {
      name: "“Save”",
      press: async (user) => {
        await user.click(screen.getByRole("checkbox", { name: "Sync automatically while the app is open" }));
        await user.click(screen.getByRole("button", { name: "Save" }));
      },
      refusedAs: `PUT ${SETTINGS}`,
    },
  ];
  for (const c of cases) {
    it(`${c.name}, pressed after library B took A's place unheard: named for A and refused; the screen reads afresh and shows B's, B is not changed, and the refusal's sentence is never shown`, async () => {
      const expected = await textWhenTheStreamStatesB(c.a);
      const svc = service(c.a);
      const user = userEvent.setup();
      await show(svc);
      const seen = watchText();
      svc.serve(B);
      const from = svc.sent.length;
      await c.press(user);
      await onB();
      // The one request, named for A and refused; then one set of fresh reads, none of them named for A.
      expect(svc.since(from)[0]).toBe(`${c.refusedAs} → ${A}`);
      expect(svc.sent.slice(from).filter((s) => s.refused)).toHaveLength(1);
      expect(svc.sent.slice(from + 1).filter((s) => s.named === A)).toEqual([]);
      expect(svc.since(from + 1).filter((l) => !l.includes("/review")).sort()).toEqual(["GET /projects → -", "GET /zotero/sync → -", "GET /zotero/sync/history → -"]);
      expect(svc.changes).toEqual({ [A]: [], [B]: [] });
      expect(seen.ever(LIBRARY_CLOSED_TEXT)).toBe(false);
      expect(document.body.textContent).toBe(expected);
      // The api objects stayed the same ones: the stream was not opened again and the first reads were not repeated.
      expect(svc.events.connections()).toBe(1);
      expect(reads(svc)).toBe(2);

      // The stream then states B: nothing is read a second time, and the next press is B's own.
      const then = svc.sent.length;
      await states(svc, B);
      expect(svc.since(then)).toEqual([]);
      // (The button takes a press this soon after its last act ended for the rest of a double click.)
      await new Promise((r) => setTimeout(r, 550));
      await user.click(syncButton());
      await waitFor(() => expect(svc.changes[B]).toEqual(["run"]));
      expect(svc.of("POST", "/zotero/sync/run").at(-1)).toMatchObject({ named: B, refused: false });
      expect(seen.ever(LIBRARY_CLOSED_TEXT)).toBe(false);
    });
  }

  it("a save that first asks for a project's rules: that read is refused, nothing is saved anywhere, no sentence", async () => {
    const svc = service();
    const user = userEvent.setup();
    await show(svc);
    const seen = watchText();
    await user.click(screen.getByRole("button", { name: "Check the key" }));
    await waitFor(() => expect(row("Invented reading group")).toBeTruthy());
    await waitFor(() => expect(reads(svc)).toBe(2));
    await user.click(screen.getByRole("checkbox", { name: "Keep “Invented reading group” in step" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Into project for “Invented reading group”" }), P3);
    svc.serve(B);
    const from = svc.sent.length;
    await user.click(screen.getByRole("button", { name: "Save" }));
    await onB();
    expect(svc.since(from)[0]).toBe(`GET /projects/${P3}/governance → ${A}`);
    expect(svc.of("PUT", SETTINGS)).toEqual([]);
    expect(svc.sent.slice(from + 1).filter((s) => s.named === A)).toEqual([]);
    expect(svc.changes).toEqual({ [A]: [], [B]: [] });
    expect(seen.ever(LIBRARY_CLOSED_TEXT)).toBe(false);
    // What was chosen went with the library, as it does when the stream states another one.
    expect(screen.queryByRole("checkbox", { name: "Keep “Invented reading group” in step" })).toBeNull();
  });

  it("four refusals together: one way out and one set of fresh reads", async () => {
    const svc = service();
    const user = userEvent.setup();
    await show(svc);
    const seen = watchText();
    const g = gate();
    svc.holdRefusals(g.held);
    svc.serve(B);
    const from = svc.sent.length;
    await user.click(screen.getByRole("checkbox", { name: "Sync automatically while the app is open" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await user.click(syncButton());
    // A run's end makes the screen read its state and history: two more requests named for A.
    await push(svc, "zotero.sync", { ref: "user:42", projectId: P1, state: "finished" });
    await waitFor(() => expect(svc.sent.slice(from).filter((s) => s.refused)).toHaveLength(4));
    expect(svc.sent.slice(from).every((s) => s.named === A)).toBe(true);
    const held = svc.sent.length;
    await act(async () => g.release());
    await onB();
    expect(svc.since(held).filter((l) => !l.includes("/review")).sort()).toEqual(["GET /projects → -", "GET /zotero/sync → -", "GET /zotero/sync/history → -"]);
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
    await user.click(syncButton());
    await waitFor(() => expect(svc.of("POST", "/zotero/sync/run")).toEqual([expect.objectContaining({ named: A, refused: true })]));
    await states(svc, B);
    await onB();
    const count = svc.sent.length;
    const text = document.body.textContent;
    await act(async () => g.release());
    await settle();
    expect(svc.since(count)).toEqual([]);
    expect(document.body.textContent).toBe(text);
    expect(seen.ever(LIBRARY_CLOSED_TEXT)).toBe(false);
    expect(svc.changes).toEqual({ [A]: [], [B]: [] });
  });

  it("a request that fails for another reason, and a closed library (no reason given), are said as before and the screen stays", async () => {
    const svc = service();
    const user = userEvent.setup();
    await show(svc);
    svc.answerRun(() => serviceError(409, "CONFLICT", "An invented refusal of the service."));
    await user.click(syncButton());
    expect((await screen.findByTestId("zotero-run-error")).textContent).toBe("An invented refusal of the service.");
    expect(row(A_ROW)).toBeTruthy();
    await settle();
    svc.answerRun(() => serviceError(409, "LIBRARY_CLOSED", LIBRARY_CLOSED_TEXT));
    await new Promise((r) => setTimeout(r, 550));
    const from = svc.sent.length;
    await user.click(syncButton());
    await waitFor(() => expect(screen.getByTestId("zotero-run-error").textContent).toBe(LIBRARY_CLOSED_TEXT));
    await settle();
    expect(row(A_ROW)).toBeTruthy();
    // The read that follows every press still names A: the screen did not let go of its library.
    expect(svc.since(from).sort()).toEqual([`GET /projects/${P1}/review → ${A}`, `GET /zotero/sync → ${A}`, `GET /zotero/sync/history → ${A}`, `POST /zotero/sync/run → ${A}`]);
  });

  it("after a refusal the stream says no library, then B: the “no library” view, then B's page read once more; no sentence", async () => {
    const svc = service();
    const user = userEvent.setup();
    await show(svc);
    const seen = watchText();
    svc.serve(B);
    await user.click(syncButton());
    await onB();
    expect(reads(svc)).toBe(2);
    await push(svc, "library.state", { open: false });
    expect(screen.getByRole("status").textContent).toBe("No library is open.");
    await states(svc, B);
    await onB();
    expect(reads(svc)).toBe(3);
    expect(svc.sent.filter((s) => s.refused)).toHaveLength(1);
    expect(seen.ever(LIBRARY_CLOSED_TEXT)).toBe(false);
  });

  it("a state of A that was still in the stream arrives after the refusal: the next press is refused once more and the screen ends on B, with no sentence and no loop", async () => {
    const svc = service();
    const user = userEvent.setup();
    await show(svc);
    const seen = watchText();
    svc.serve(B);
    await user.click(syncButton());
    await onB();
    const from = svc.sent.length;
    await states(svc, A);
    // Taking the id over reads nothing.
    expect(svc.since(from)).toEqual([]);
    await new Promise((r) => setTimeout(r, 550));
    await user.click(syncButton());
    await waitFor(() => expect(reads(svc)).toBe(3));
    await onB();
    expect(svc.since(from).filter((l) => !l.includes("/review")).sort()).toEqual(["GET /projects → -", "GET /zotero/sync → -", "GET /zotero/sync/history → -", `POST /zotero/sync/run → ${A}`]);
    await states(svc, B);
    await new Promise((r) => setTimeout(r, 550));
    await user.click(syncButton());
    await waitFor(() => expect(svc.changes).toEqual({ [A]: [], [B]: ["run"] }));
    expect(svc.sent.filter((s) => s.refused)).toHaveLength(2);
    expect(seen.ever(LIBRARY_CLOSED_TEXT)).toBe(false);
  });
});
