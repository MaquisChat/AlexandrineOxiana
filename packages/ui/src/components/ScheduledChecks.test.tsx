import { act, render, screen, within, waitFor } from "@testing-library/react";
import { HttpResponse } from "msw";
import userEvent from "@testing-library/user-event";
import { afterAll, beforeAll, describe, expect, it, vi, afterEach, onTestFinished } from "vitest";
import { checkChangeLine, SCHEDULED_CHECK_TEXT as t, type ScheduledCheckView, type ScheduledChecksResponse, type ProfileCandidateView } from "@ao/shared";
import { scheduledDate } from "../api/scheduledChecks";
import { SERVICE_UNREACHABLE } from "../api/client";
import { Capture } from "../screens/Capture";
import { ANON_RULES, errorResponse, mockCapture, P1, P2, server, STRICT_RULES } from "../test/captureService";

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());
afterEach(() => vi.useRealTimers());

const url = "https://www.youtube.com/@example";
const title = "قناة <b>channel</b>";
const at = "2026-12-06T23:30:00Z";
const next = "2027-12-06T23:30:00Z";
const reason = "<img src=x> protocol expired";
const check = (more: Partial<ScheduledCheckView> = {}): ScheduledCheckView => ({
  id: "019a6f00-0000-7000-8000-000000000011", url, platform: "youtube", title, every: "weekly", paused: false, running: false, nextDueAt: next, ...more,
});
const candidate: ProfileCandidateView = { url, platform: "youtube", title, lastCapturedAt: at, options: { includeComments: true, quality: "audio" } };
function setup(checks: ScheduledCheckView[], candidates: ProfileCandidateView[] = []) {
  vi.setSystemTime(new Date("2026-12-10T12:00:00Z"));
  const list: ScheduledChecksResponse = { checks, candidates, timeZone: "Pacific/Auckland" };
  const mock = mockCapture({ scheduled: { [P1]: list }, governance: { [P1]: STRICT_RULES } });
  const user = userEvent.setup();
  const view = render(<Capture key={P1} client={mock.client} projectId={P1} />);
  return { mock, user, view };
}

describe("Scheduled checks", () => {
  it("the list shows profile, how often, last check and next check as in the design's sketch", async () => {
    setup([check({ lastOutcome: { kind: "refused", at, reason } })]);
    const table = await screen.findByRole("table", { name: t.heading });
    const row = within(table);
    for (const label of Object.values(t.columns)) expect(row.getByRole("columnheader", { name: label })).toBeTruthy();
    expect(row.getByText(t.frequency.weekly)).toBeTruthy();
    expect(row.getByText("7 Dec 2027")).toBeTruthy();
    const refused = row.getByText(t.refused("7 Dec", reason));
    expect(refused.closest("[dir=auto]")).toBeTruthy();
    for (const text of [url, title]) expect(row.getByText(text).closest("[dir=auto]")).toBeTruthy();
    expect(table.querySelector("img,b,a")).toBeNull();
    for (const action of [t.actions.checkNow, t.actions.pause, t.actions.remove])
      expect(row.getByRole("button", { name: (name) => name.includes(action) && name.includes(title) })).toBeTruthy();
  });

  it("the list says why a check waits and shows a paused check", async () => {
    const held = Object.keys(t.held) as Array<keyof typeof t.held>;
    setup([...held.map((hold, i) => check({ id: String(i), held: hold })), check({ paused: true })]);
    await screen.findByRole("table");
    for (const hold of held) expect(screen.getByText(t.held[hold])).toBeTruthy();
    const paused = within(screen.getByText(t.paused).closest("tr")!);
    expect(paused.getByText(t.pausedNextCheck)).toBeTruthy();
    expect(paused.queryByRole("button", { name: new RegExp(t.actions.checkNow) })).toBeNull();
  });

  it("uses the last attempt when its outcome is missing or older, and the service's words for failures", async () => {
    const old = "2026-10-01T00:00:00Z";
    setup([
      check({ id: "1", lastAttemptAt: at, lastOutcome: { kind: "stopped", at: old, runId: "a" } }),
      check({ id: "2", lastOutcome: { kind: "failed", at, code: "UNKNOWN", reason } }),
      check({ id: "3", lastOutcome: { kind: "paused", at: old, runId: "a" } }),
      check({ id: "5", lastOutcome: { kind: "stopped", at, runId: "b" } }),
      check({ id: "6", running: true }), check({ id: "7", nextDueAt: old }),
    ]);
    await screen.findByRole("table");
    for (const text of [t.unfinished("7 Dec"), t.failed("7 Dec", reason), t.stopped("7 Dec"), t.unfinished("1 Oct"), t.notChecked, t.dueNow, t.checking])
      expect(screen.getAllByText(text).length).toBeGreaterThan(0);
  });

  it("a completed check shows its dated counts and profile changes or the empty change line", async () => {
    const unchanged = { kind: "completed" as const, at, runId: "a", created: 0, removed: 0, back: 0, edited: 0, notSaved: 0 };
    const changed = { ...unchanged, runId: "b", created: 3, removed: 1, profile: { bio: true as const } };
    setup([
      check({ lastOutcome: changed }),
      check({ id: "2", platform: "instagram", lastOutcome: unchanged }),
    ]);
    const table = within(await screen.findByRole("table", { name: t.heading }));
    for (const line of [checkChangeLine(changed, "youtube"), checkChangeLine(unchanged, "instagram")]) {
      expect(table.getByText(t.completed("7 Dec", line)).closest("td")).toBeTruthy();
    }
  });

  it("Add a profile offers the candidates, needs the legal basis where the rules do, and says S14 after adding", async () => {
    const { mock, user } = setup([], [candidate]);
    await screen.findByText(t.empty);
    const section = within(screen.getByRole("region", { name: t.heading }));
    const open = section.getByRole("button", { name: t.actions.addProfile });
    await user.click(open);
    const profile = section.getByRole("combobox", { name: t.columns.profile });
    expect(document.activeElement).toBe(profile);
    expect((profile as HTMLSelectElement).selectedOptions[0]?.textContent).toContain(title);
    expect(section.getByText(t.legalBasisHint)).toBeTruthy();
    const basis = section.getByRole("textbox", { name: "Legal basis" });
    await user.selectOptions(section.getByRole("combobox", { name: t.columns.frequency }), "daily");
    await user.click(section.getByRole("button", { name: t.actions.add }));
    expect(mock.bodies(`POST /projects/${P1}/scheduled-checks`)).toHaveLength(0);
    await user.type(basis, "Public task");
    await user.click(section.getByRole("button", { name: t.actions.add }));
    await section.findByText(t.scheduled("daily", "7 Dec 2027"));
    expect(mock.bodies(`POST /projects/${P1}/scheduled-checks`)).toEqual([{ url, every: "daily", title, options: candidate.options, legalBasis: "Public task" }]);
    expect(mock.bodies(`POST /projects/${P1}/capture-profile`)).toEqual([]);
    expect(document.activeElement).toBe(open);
  });

  it("can change the interval of an earlier captured, already scheduled profile without recapturing it", async () => {
    const { mock, user } = setup([check()], [candidate]);
    await screen.findByRole("table");
    await user.click(screen.getByRole("button", { name: t.actions.addProfile }));
    const form = within(screen.getByRole("form", { name: t.actions.addProfile }));
    await user.selectOptions(form.getByLabelText(t.columns.frequency), "daily");
    await user.type(form.getByRole("textbox", { name: "Legal basis" }), "Public task");
    await user.click(form.getByRole("button", { name: t.actions.add }));
    await screen.findByText(t.scheduled("daily", "7 Dec 2027"));
    const rows = within(screen.getByRole("table")).getAllByRole("row");
    expect(rows).toHaveLength(2);
    expect(within(rows[1]!).getByText(t.frequency.daily)).toBeTruthy();
    expect(mock.bodies(`POST /projects/${P1}/capture-profile`)).toEqual([]);
  });

  it("Check now shows the still-listing scheduled capture before any progress event arrives", async () => {
    const { mock, user } = setup([check()]);
    await screen.findByRole("table");
    await user.click(screen.getByRole("button", { name: new RegExp(t.actions.checkNow) }));
    await screen.findByText(t.checkStarted);
    const queue = within(screen.getByRole("region", { name: "Capture queue" }));
    expect(queue.getByText(t.queueStarted)).toBeTruthy();
    expect(queue.getByText("Listing the profile…")).toBeTruthy();
    expect(queue.getByText(url)).toBeTruthy();
    act(() => mock.emit("capture.progress", { projectId: P1, queueId: "run-1", done: 1, total: 2, finished: false }));
    await waitFor(() => expect(queue.getByRole("progressbar").getAttribute("value")).toBe("1"));
  });

  it("a Check now response held across a confirmed lock and unlock adds neither queue nor success message", async () => {
    let locked = false;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    onTestFinished(release);
    const c = check();
    const m = mockCapture({
      scheduled: { [P1]: { checks: [c], candidates: [] } },
      checkNowHold: gate,
      scheduleReadError: () => locked ? errorResponse(423, "PROJECT_LOCKED", "Project locked.") : undefined,
    });
    render(<Capture client={m.client} projectId={P1} />);
    await screen.findByRole("table");
    await userEvent.click(screen.getByRole("button", { name: new RegExp(t.actions.checkNow) }));
    const action = `POST /projects/${P1}/scheduled-checks/${c.id}/check-now`;
    await waitFor(() => expect(m.bodies(action)).toHaveLength(1));
    locked = true;
    act(() => m.emit("library.state", { open: true }));
    await waitFor(() => expect(screen.queryByRole("region", { name: t.heading })).toBeNull());
    locked = false;
    act(() => m.emit("library.state", { open: true }));
    await screen.findByRole("table");
    release();
    await waitFor(() => expect(m.settled(action)).toBe(1));
    expect(screen.queryByText(t.checkStarted)).toBeNull();
    expect(screen.queryByRole("region", { name: "Capture queue" })).toBeNull();
  });

  it("shows the next due date of a running row and the busy hold of the other row", async () => {
    setup([check({ running: true, held: "busy" }), check({ id: "other", title: "Other profile", held: "busy" })]);
    const table = await screen.findByRole("table");
    const runningRow = within(within(table).getByText(title).closest("tr")!);
    expect(runningRow.getByText("7 Dec 2027")).toBeTruthy();
    expect(runningRow.queryByText(t.held.busy)).toBeNull();
    expect(within(screen.getByText("Other profile").closest("tr")!).getByText(t.held.busy)).toBeTruthy();
  });

  it("refreshes the next check when a manual profile capture finishes", async () => {
    vi.setSystemTime(new Date("2026-12-10T12:00:00Z"));
    const queueId = "manual-run";
    const nextDueAt = "2026-12-17T09:00:00Z";
    let busy = true;
    const m = mockCapture({
      queues: [{ kind: "profile", url, queueId, projectId: P1, done: 0, total: 1, finished: false, startedAt: at, startedBy: "desktop", items: [] }],
      scheduleReadError: () => HttpResponse.json({
        checks: [check(busy ? { held: "busy", nextDueAt } : { nextDueAt })], candidates: [], timeZone: "Pacific/Auckland",
      }),
    });
    render(<Capture client={m.client} projectId={P1} />);
    const table = within(await screen.findByRole("table", { name: t.heading }));
    await table.findByText(t.held.busy);
    const queue = within(await screen.findByRole("region", { name: "Capture queue" }));
    expect(queue.getByRole("progressbar").getAttribute("value")).toBe("0");

    busy = false;
    act(() => m.emit("capture.progress", { projectId: P1, queueId, done: 1, total: 1, finished: true,
      report: { status: "completed", listComplete: true, created: 1, duplicates: 0, incomplete: 0, failed: 0, newlyUnavailable: 0, reappeared: 0, edited: 0 },
    }));
    expect((await queue.findByRole("status")).textContent).toBe("The profile capture finished.");
    expect(await table.findByText("17 Dec")).toBeTruthy();
    expect(table.queryByText(t.held.busy)).toBeNull();
  });

  it("requires an explicit choice when the selected candidate disappears on refresh", async () => {
    const other = { ...candidate, url: "https://www.youtube.com/@other", title: "Other profile" };
    let candidates = [candidate, other];
    const m = mockCapture({
      governance: { [P1]: STRICT_RULES },
      scheduleReadError: () => HttpResponse.json({ checks: [], candidates }),
    });
    render(<Capture client={m.client} projectId={P1} />);
    await screen.findByText(t.empty);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: t.actions.addProfile }));
    const form = within(screen.getByRole("form", { name: t.actions.addProfile }));
    await user.type(form.getByRole("textbox", { name: "Legal basis" }), "First profile only");
    candidates = [other];
    act(() => m.emit("library.state", { open: true }));
    await waitFor(() => expect(form.queryByRole("option", { name: new RegExp("channel") })).toBeNull());
    expect((form.getByLabelText(t.columns.profile) as HTMLSelectElement).value).toBe("");
    await user.click(form.getByRole("button", { name: t.actions.add }));
    expect(m.bodies(`POST /projects/${P1}/scheduled-checks`)).toEqual([]);
    await user.selectOptions(form.getByLabelText(t.columns.profile), other.url);
    expect((form.getByRole("textbox", { name: "Legal basis" }) as HTMLInputElement).value).toBe("");
  });

  it("changing candidate clears a manually entered basis and never sends a hidden basis", async () => {
    const other = { ...candidate, url: "https://www.youtube.com/@other", title: "Other profile", options: {} };
    const m = mockCapture({ governance: { [P1]: ANON_RULES }, scheduled: { [P1]: { checks: [], candidates: [candidate, other] } } });
    render(<Capture client={m.client} projectId={P1} />);
    await screen.findByText(t.empty);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: t.actions.addProfile }));
    const form = within(screen.getByRole("form", { name: t.actions.addProfile }));
    await user.type(form.getByRole("textbox", { name: "Legal basis" }), "First profile only");
    const choice = form.getByLabelText(t.columns.profile);
    await user.selectOptions(choice, other.url);
    expect(form.queryByRole("textbox", { name: "Legal basis" })).toBeNull();
    await user.selectOptions(choice, candidate.url);
    expect((form.getByRole("textbox", { name: "Legal basis" }) as HTMLInputElement).value).toBe("");
    await user.type(form.getByRole("textbox", { name: "Legal basis" }), "Comments of first profile");
    await user.selectOptions(choice, other.url);
    await user.click(form.getByRole("button", { name: t.actions.add }));
    await waitFor(() => expect(m.bodies(`POST /projects/${P1}/scheduled-checks`)).toHaveLength(1));
    expect(m.bodies(`POST /projects/${P1}/scheduled-checks`)[0]).toEqual({ url: other.url, title: other.title, options: {}, every: "weekly" });
  });

  it("an invisible project default is not sent as a legal basis the person confirmed", async () => {
    const rules = ANON_RULES + "consent:\n  defaultLegalBasis:\n    social-media: Project default\n";
    const c = { ...candidate, options: {} };
    const m = mockCapture({ governance: { [P1]: rules }, scheduled: { [P1]: { checks: [], candidates: [c] } } });
    render(<Capture client={m.client} projectId={P1} />);
    await screen.findByText(t.empty);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: t.actions.addProfile }));
    const form = within(screen.getByRole("form", { name: t.actions.addProfile }));
    expect(form.queryByRole("textbox", { name: "Legal basis" })).toBeNull();
    await user.click(form.getByRole("button", { name: t.actions.add }));
    await waitFor(() => expect(m.bodies(`POST /projects/${P1}/scheduled-checks`)).toHaveLength(1));
    expect(m.bodies(`POST /projects/${P1}/scheduled-checks`)[0]).not.toHaveProperty("legalBasis");
  });

  it("refreshes the row after pause, resume, check now and remove, and announces their results", async () => {
    const { mock, user } = setup([check()]);
    await screen.findByRole("table");
    const press = (name: string) => user.click(screen.getByRole("button", { name: (n) => n.includes(name) && n.includes(title) }));
    await press(t.actions.pause);
    await within(screen.getByRole("table")).findByText(t.paused);
    await press(t.actions.resume);
    await screen.findByText(t.scheduled("weekly", "7 Dec 2027"));
    await press(t.actions.checkNow);
    await screen.findByText(t.checkStarted);
    await press(t.actions.remove);
    await screen.findByText(t.removed);
    expect(screen.getByText(t.empty)).toBeTruthy();
    expect(mock.calls.filter(c => c.method === "POST").map(c => c.path.split("/").pop())).toEqual(["pause", "resume", "check-now", "remove"]);
  });

  it("clears the old project's names and action messages on changing projects", async () => {
    const { mock, view, user } = setup([check()]);
    await screen.findByRole("table");
    await user.click(screen.getByRole("button", { name: new RegExp(t.actions.checkNow) }));
    await screen.findByText(t.checkStarted);
    view.rerender(<Capture key={P2} client={mock.client} projectId={P2} />);
    await screen.findByText(t.empty);
    expect(screen.queryByText(title)).toBeNull();
    expect(screen.queryByText(t.checkStarted)).toBeNull();
    await user.click(screen.getByRole("button", { name: t.actions.addProfile }));
    expect(screen.getByText(t.noCandidates)).toBeTruthy();
  });

  it("dates are in the project's time zone, including the current year on the other side of midnight", () => {
    vi.setSystemTime(new Date("2026-12-31T23:30:00Z"));
    expect(scheduledDate("2026-12-06T23:30:00Z", "Pacific/Auckland")).toBe("7 Dec 2026");
    expect(scheduledDate("2027-01-04T00:30:00Z", "Pacific/Auckland")).toBe("4 Jan");
    const local = new Date(2026, 11, 31, 10);
    vi.setSystemTime(local);
    expect(scheduledDate(local.toISOString())).toBe("31 Dec");
  });

  it("a lock reported on the open screen discards its list and an open candidate form", async () => {
    let locked = false;
    const m = mockCapture({
      scheduled: { [P1]: { checks: [check()], candidates: [] } },
      queues: [{ kind: "profile", url, queueId: "scheduled-run", projectId: P1, done: 0, total: null, finished: false, startedAt: at, startedBy: "schedule", items: [] }],
      scheduleReadError: () => locked ? errorResponse(423, "PROJECT_LOCKED", "Project locked.") : undefined,
    });
    render(<Capture client={m.client} projectId={P1} />);
    await screen.findByRole("table");
    await userEvent.click(screen.getByRole("button", {name: t.actions.addProfile}));
    await screen.findByText(t.noCandidates);
    expect(await screen.findByText(t.queueStarted)).toBeTruthy();
    locked = true;
    m.setQueues([]);
    act(() => m.emit("library.state", { open: true }));
    await waitFor(() => expect(screen.queryByRole("table")).toBeNull());
    expect(screen.queryByRole("region", { name: t.heading })).toBeNull();
    expect(screen.queryByText(t.queueStarted)).toBeNull();
    locked = false;
    act(() => m.emit("library.state", { open: true }));
    await screen.findByRole("table");
    expect(screen.queryByText(t.noCandidates)).toBeNull();
    expect(screen.queryByText(t.queueStarted)).toBeNull();
  });

  it("a service that cannot be reached does not say that the project's saved schedules are unreadable", async () => {
    const m = mockCapture({ scheduleReadError: () => Response.error() });
    render(<Capture client={m.client} projectId={P1} />);
    expect(await screen.findByText(SERVICE_UNREACHABLE)).toBeTruthy();
    expect(screen.queryByText(t.unreadable)).toBeNull();
  });

  it("a rejected change shows the save failure without removing the row", async () => {
    const m = mockCapture({ scheduled: { [P1]: { checks: [check()], candidates: [] } }, scheduleWriteError: () => errorResponse(500, "INTERNAL", "Internal failure.") });
    render(<Capture client={m.client} projectId={P1} />);
    await screen.findByRole("table");
    await userEvent.click(screen.getByRole("button", { name: new RegExp(t.actions.remove) }));
    expect(await screen.findByText(t.saveFailed)).toBeTruthy();
    expect(screen.getByRole("table")).toBeTruthy();
    expect(screen.queryByText(t.removed)).toBeNull();
  });

  it.each([["SCHEDULES_NEWER", "newer"], ["INTERNAL", "unreadable"]] as const)("explains an unreadable list (%s) without offering changes", async (code, key) => {
    const m = mockCapture({ scheduleReadError: () => errorResponse(code === "INTERNAL" ? 500 : 409, code, t[key]) });
    render(<Capture client={m.client} projectId={P1} />);
    expect(await screen.findByText(t[key])).toBeTruthy();
    expect(screen.queryByRole("button", { name: t.actions.addProfile })).toBeNull();
  });
});
