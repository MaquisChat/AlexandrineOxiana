/**
 * FR-903: what "Capture links" sends after the open library changes while the Capture screen stays mounted and the later
 * library has a project with the same id. Each test states the behaviour wanted: nothing typed for the earlier library
 * is sent to the later one.
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ANON_RULES, BASE, mockCapture, P1, server, STRICT_RULES } from "../test/captureService";
import { Capture } from "./Capture";

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());

// Invented for these tests.
const EARLIER_LINK = "https://www.youtube.com/watch?v=earlier-library-video";
const LATER_LINK = "https://www.youtube.com/watch?v=later-library-video";
const EARLIER_BASIS = "Consent, recorded for the earlier library";
const EARLIER_PROJECT = "Earlier library's project";
const LATER_PROJECT = "Later library's project";
const POST = `POST /projects/${P1}/capture`;

const links = () => screen.getByRole("textbox", { name: "Links, one per line" });
const legalBasis = () => screen.getByRole("textbox", { name: "Legal basis" });
const captureLinks = () => screen.getByRole<HTMLButtonElement>("button", { name: "Capture links" });

/**
 * The screen on project P1 of the earlier library, whose rules are `earlierRules`. `later()` puts another library behind
 * the service: its one project has the same id, another name and the rules `laterRules`.
 */
async function setup(earlierRules: string, laterRules: string) {
  const governance = { [P1]: earlierRules };
  let name = EARLIER_PROJECT;
  const m = mockCapture({
    governance,
    extra: [http.get(`${BASE}/projects`, () => HttpResponse.json({ projects: [{ id: P1, name, encrypted: false, unlocked: true }] }))],
  });
  const user = userEvent.setup();
  render(<Capture client={m.client} projectId={P1} />);
  // Ready on both sides, as in Capture.test.tsx: the rules are read, the stream is open and its first read of the queues is made.
  await screen.findByText(EARLIER_PROJECT);
  await waitFor(() => expect(m.streams()).toBe(1));
  await waitFor(() => expect(m.queueReads()).toBe(1));
  await waitFor(() => expect(captureLinks().disabled).toBe(false));
  // The service says which library is open at the opening of every stream (GET /events in
  // apps/library-service/src/routes/libraries.ts); the mock leaves that to the test. The screen then reads the project
  // and its rules again.
  await act(async () => m.emit("library.state", { open: true, libraryId: "lib-1" }));
  await waitFor(() => expect(m.settled("GET /projects")).toBeGreaterThanOrEqual(2));
  await waitFor(() => expect(m.settled(`GET /projects/${P1}/governance`)).toBeGreaterThanOrEqual(2));
  await act(async () => {});
  const later = () => {
    name = LATER_PROJECT;
    governance[P1] = laterRules;
  };
  return { m, user, later };
}

/** The later library's project and rules are read, and "Capture links" is offered again. */
async function readyInLaterLibrary() {
  await screen.findByText(LATER_PROJECT);
  await waitFor(() => expect(captureLinks().disabled).toBe(false));
}

/**
 * Presses "Capture links" and waits until the screen has dealt with the press. The button is disabled from the press
 * until the request it made, if any, has been answered, so afterwards the mock has recorded whatever was sent.
 */
async function pressCaptureLinks(user: ReturnType<typeof userEvent.setup>) {
  await user.click(captureLinks());
  await waitFor(() => expect(captureLinks().disabled).toBe(false));
}

async function paste(user: ReturnType<typeof userEvent.setup>, link: string) {
  await user.click(links());
  await user.paste(link);
}

describe("Capture screen — a change of library under the same project id (FR-903)", () => {
  it("sends nothing typed for the earlier library after another library takes its place", async () => {
    const { m, user, later } = await setup(STRICT_RULES, STRICT_RULES);
    await paste(user, EARLIER_LINK);
    await user.type(legalBasis(), EARLIER_BASIS);
    later();
    await act(async () => m.emit("library.state", { open: true, libraryId: "lib-2" }));
    await readyInLaterLibrary();
    await pressCaptureLinks(user);
    expect(m.bodies(POST)).toEqual([]);
  });

  it("sends nothing typed for the earlier library after the library is closed and another is opened", async () => {
    const { m, user, later } = await setup(STRICT_RULES, STRICT_RULES);
    await paste(user, EARLIER_LINK);
    await user.type(legalBasis(), EARLIER_BASIS);
    await act(async () => m.emit("library.state", { open: false }));
    later();
    await act(async () => m.emit("library.state", { open: true, libraryId: "lib-2" }));
    await readyInLaterLibrary();
    await pressCaptureLinks(user);
    expect(m.bodies(POST)).toEqual([]);
  });

  it("sends a link typed for the later library without the legal basis typed for the earlier one, whose field the later library's rules hide", async () => {
    const { m, user, later } = await setup(STRICT_RULES, ANON_RULES);
    await user.type(legalBasis(), EARLIER_BASIS);
    later();
    await act(async () => m.emit("library.state", { open: true, libraryId: "lib-2" }));
    await readyInLaterLibrary();
    // The later library's rules ask for no legal basis: the field is not shown, so what it held cannot be seen or removed.
    expect(screen.queryByRole("textbox", { name: "Legal basis" })).toBeNull();
    await paste(user, LATER_LINK);
    await pressCaptureLinks(user);
    expect(m.bodies(POST)).toEqual([{ urls: [LATER_LINK], options: { transcribeModel: "medium" } }]);
  });
});

// The probe's lines above stay as they were; what the repair's tests need besides is imported here.
import { fireEvent, within } from "@testing-library/react";
import { onTestFinished } from "vitest";
import { estimateText, SCHEDULED_CHECK_TEXT } from "@ao/shared";
import { errorResponse, type CaptureSetup } from "../test/captureService";

// Invented for these tests.
const EARLIER_PROFILE = "https://www.youtube.com/@earlier-library-channel";
// Shown as the service words it (a capture still finishing its download), so the test needs no sentence of its own.
const EARLIER_REFUSAL = "Invented refusal for the earlier library.";
const ESTIMATE = `POST /projects/${P1}/capture-estimate`;
const PROFILE_START = `POST /projects/${P1}/capture-profile`;
const SCHEDULE = `POST /projects/${P1}/scheduled-checks`;
const ACKNOWLEDGE = `POST /projects/${P1}/acknowledge`;

const profileBox = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Profile, channel or playlist link" });
const sessionBox = () => screen.getByRole<HTMLInputElement>("checkbox", { name: "Use my browser session" });
const includeComments = () => screen.getByRole<HTMLInputElement>("checkbox", { name: "Include comments" });

/**
 * As `setup`, with more of the mock's options; the later library is put in place the same way. A promise put in `holds`
 * holds every later read of the project list or of the rules until it settles.
 */
async function setupWith(earlierRules: string, laterRules: string, more: CaptureSetup = {}) {
  const governance = { [P1]: earlierRules };
  let name = EARLIER_PROJECT;
  const holds: { projects?: Promise<void>; rules?: Promise<void> } = {};
  const projectsHandler = http.get(`${BASE}/projects`, async () => {
    if (holds.projects) await holds.projects;
    return HttpResponse.json({ projects: [{ id: P1, name, encrypted: false, unlocked: true }] });
  });
  // Answers nothing itself, so the mock's own handler gives the rules once the hold is released.
  const rulesHandler = http.get(`${BASE}/projects/${P1}/governance`, async () => {
    if (holds.rules) await holds.rules;
  });
  const m = mockCapture({ ...more, governance, extra: [projectsHandler, rulesHandler, ...(more.extra ?? [])] });
  const user = userEvent.setup();
  render(<Capture client={m.client} projectId={P1} />);
  await screen.findByText(EARLIER_PROJECT);
  await waitFor(() => expect(m.streams()).toBe(1));
  await waitFor(() => expect(m.queueReads()).toBe(1));
  await waitFor(() => expect(captureLinks().disabled).toBe(false));
  await act(async () => m.emit("library.state", { open: true, libraryId: "lib-1" }));
  await waitFor(() => expect(m.settled("GET /projects")).toBeGreaterThanOrEqual(2));
  await waitFor(() => expect(m.settled(`GET /projects/${P1}/governance`)).toBeGreaterThanOrEqual(2));
  await act(async () => {});
  const later = () => {
    name = LATER_PROJECT;
    governance[P1] = laterRules;
  };
  return { m, user, later, holds };
}

/** A state of the open library, and its project and rules read again after it. */
async function libraryState(m: ReturnType<typeof mockCapture>, state: { open: boolean; libraryId?: string }) {
  const projects = m.settled("GET /projects");
  const rules = m.settled(`GET /projects/${P1}/governance`);
  await act(async () => m.emit("library.state", state));
  if (!state.open) return;
  await waitFor(() => expect(m.settled("GET /projects")).toBeGreaterThan(projects));
  await waitFor(() => expect(m.settled(`GET /projects/${P1}/governance`)).toBeGreaterThan(rules));
  await waitFor(() => expect(captureLinks().disabled).toBe(false));
}

/** "Capture profile", and the estimate shown with its "Start". */
async function estimateShown(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Capture profile" }));
  return screen.findByRole("button", { name: "Start" });
}

/** A held answer, released by the test (or at its end). */
function gate() {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  onTestFinished(release);
  return { held, release };
}

describe("Capture screen — what a replaced library leaves behind (FR-903 repair)", () => {
  it("a legal basis typed and then hidden by unticking Include comments is not sent with a link", async () => {
    const { m, user } = await setupWith(ANON_RULES, ANON_RULES);
    await user.click(includeComments());
    await user.type(legalBasis(), EARLIER_BASIS);
    await user.click(includeComments());
    expect(screen.queryByRole("textbox", { name: "Legal basis" })).toBeNull();
    await paste(user, EARLIER_LINK);
    await pressCaptureLinks(user);
    expect(m.bodies(POST)).toEqual([{ urls: [EARLIER_LINK], options: { transcribeModel: "medium" } }]);
  });

  it("the basis comes back and is sent when Include comments is ticked again", async () => {
    const { m, user } = await setupWith(ANON_RULES, ANON_RULES);
    await user.click(includeComments());
    await user.type(legalBasis(), EARLIER_BASIS);
    await user.click(includeComments());
    await user.click(includeComments());
    expect(legalBasis()).toHaveProperty("value", EARLIER_BASIS);
    await paste(user, EARLIER_LINK);
    await pressCaptureLinks(user);
    expect(m.bodies(POST)).toEqual([{ urls: [EARLIER_LINK], options: { transcribeModel: "medium", legalBasis: EARLIER_BASIS } }]);
  });

  it("a profile address typed for the earlier library is gone after another library takes its place", async () => {
    const { m, user, later } = await setupWith(STRICT_RULES, STRICT_RULES);
    await user.type(profileBox(), EARLIER_PROFILE);
    await user.type(legalBasis(), EARLIER_BASIS);
    later();
    await act(async () => m.emit("library.state", { open: true, libraryId: "lib-2" }));
    await readyInLaterLibrary();
    expect(profileBox().value).toBe("");
    await user.click(screen.getByRole("button", { name: "Capture profile" }));
    expect(m.bodies(ESTIMATE)).toEqual([]);
  });

  it("an estimate shown for the earlier library closes when another library takes its place", async () => {
    const { m, user, later } = await setupWith(STRICT_RULES, STRICT_RULES);
    await user.type(profileBox(), EARLIER_PROFILE);
    await user.type(legalBasis(), EARLIER_BASIS);
    await estimateShown(user);
    later();
    await act(async () => m.emit("library.state", { open: true, libraryId: "lib-2" }));
    await readyInLaterLibrary();
    expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
    // Closed without a word: nothing was changed in the form by the person.
    expect(screen.queryByText(estimateText.settingsChanged)).toBeNull();
    expect(m.bodies(PROFILE_START)).toEqual([]);
  });

  it("a profile Start answered after the library is replaced sets no schedule", async () => {
    const { held, release } = gate();
    const { m, user, later } = await setupWith(STRICT_RULES, STRICT_RULES, { profileHold: held });
    await user.type(profileBox(), EARLIER_PROFILE);
    await user.type(legalBasis(), EARLIER_BASIS);
    await user.selectOptions(screen.getByLabelText(SCHEDULED_CHECK_TEXT.checkAgain), "weekly");
    await user.click(await estimateShown(user));
    await waitFor(() => expect(m.bodies(PROFILE_START)).toHaveLength(1));
    later();
    await act(async () => m.emit("library.state", { open: true, libraryId: "lib-2" }));
    await readyInLaterLibrary();
    release();
    await waitFor(() => expect(m.settled(PROFILE_START)).toBe(1));
    await act(async () => {});
    expect(m.bodies(SCHEDULE)).toEqual([]);
    expect(screen.queryByRole("region", { name: "Capture queue" })).toBeNull();
  });

  it("a plain state of the same library keeps the links and legal basis", async () => {
    const { m, user } = await setupWith(STRICT_RULES, STRICT_RULES);
    await paste(user, EARLIER_LINK);
    await user.type(legalBasis(), EARLIER_BASIS);
    await libraryState(m, { open: true, libraryId: "lib-1" });
    await pressCaptureLinks(user);
    expect(m.bodies(POST)).toEqual([{ urls: [EARLIER_LINK], options: { transcribeModel: "medium", legalBasis: EARLIER_BASIS } }]);
  });

  it("a lost stream that reopens on the same library keeps the draft", async () => {
    const { m, user } = await setupWith(STRICT_RULES, STRICT_RULES);
    await paste(user, EARLIER_LINK);
    await user.type(legalBasis(), EARLIER_BASIS);
    const reads = m.queueReads();
    act(() => m.closeStreams());
    await waitFor(() => expect(m.streams()).toBe(1), { timeout: 5000 });
    await waitFor(() => expect(m.queueReads()).toBeGreaterThan(reads));
    await libraryState(m, { open: true, libraryId: "lib-1" });
    await pressCaptureLinks(user);
    expect(m.bodies(POST)).toEqual([{ urls: [EARLIER_LINK], options: { transcribeModel: "medium", legalBasis: EARLIER_BASIS } }]);
  });

  // Owner decision (16 Dec 2026): a closing clears the draft, whichever library is opened after it.
  it("the same library closed and opened again clears the draft", async () => {
    const { m, user } = await setupWith(STRICT_RULES, STRICT_RULES);
    await paste(user, EARLIER_LINK);
    await user.type(legalBasis(), EARLIER_BASIS);
    await user.type(profileBox(), EARLIER_PROFILE);
    await libraryState(m, { open: false });
    await libraryState(m, { open: true, libraryId: "lib-1" });
    expect(links()).toHaveProperty("value", "");
    expect(legalBasis()).toHaveProperty("value", "");
    expect(profileBox().value).toBe("");
    await pressCaptureLinks(user);
    expect(m.bodies(POST)).toEqual([]);
  });

  it.each([
    ["its projects locked", { lockWaiting: false, projectsLocked: true }],
    ["its folder gone", { lockWaiting: false, gone: true }],
  ])("the same library reported with %s and then open again clears the draft", async (_, libraryFolder) => {
    const { m, user } = await setupWith(STRICT_RULES, STRICT_RULES);
    await paste(user, EARLIER_LINK);
    await user.type(legalBasis(), EARLIER_BASIS);
    await act(async () => m.emit("library.state", { open: true, libraryId: "lib-1", libraryFolder }));
    await libraryState(m, { open: true, libraryId: "lib-1" });
    expect(links()).toHaveProperty("value", "");
    expect(legalBasis()).toHaveProperty("value", "");
    await pressCaptureLinks(user);
    expect(m.bodies(POST)).toEqual([]);
  });

  it("a closed state before any library was open, then the first open, keeps a draft typed meanwhile", async () => {
    const m = mockCapture({
      governance: { [P1]: STRICT_RULES },
      extra: [http.get(`${BASE}/projects`, () => HttpResponse.json({ projects: [{ id: P1, name: EARLIER_PROJECT, encrypted: false, unlocked: true }] }))],
    });
    const user = userEvent.setup();
    render(<Capture client={m.client} projectId={P1} />);
    await screen.findByText(EARLIER_PROJECT);
    await waitFor(() => expect(m.streams()).toBe(1));
    await waitFor(() => expect(captureLinks().disabled).toBe(false));
    await libraryState(m, { open: false });
    await paste(user, EARLIER_LINK);
    await user.type(legalBasis(), EARLIER_BASIS);
    await libraryState(m, { open: true, libraryId: "lib-1" });
    await pressCaptureLinks(user);
    expect(m.bodies(POST)).toEqual([{ urls: [EARLIER_LINK], options: { transcribeModel: "medium", legalBasis: EARLIER_BASIS } }]);
  });

  it("an acknowledgement given before the same library closed is asked again after it opens again", async () => {
    const { m, user } = await setupWith(ANON_RULES, ANON_RULES);
    await user.click(sessionBox());
    const dialog = await screen.findByRole("dialog", { name: "Use your browser session?" });
    await user.click(within(dialog).getByRole("button", { name: "I understand, use my browser session" }));
    await waitFor(() => expect(sessionBox().checked).toBe(true));
    await libraryState(m, { open: false });
    await libraryState(m, { open: true, libraryId: "lib-1" });
    expect(sessionBox().checked).toBe(false);
    await user.click(sessionBox());
    expect(screen.queryByRole("dialog", { name: "Use your browser session?" })).not.toBeNull();
    expect(sessionBox().checked).toBe(false);
  });

  it("an estimate shown before the same library closed is gone after it opens again, and nothing is started", async () => {
    const { m, user } = await setupWith(STRICT_RULES, STRICT_RULES);
    await user.type(profileBox(), EARLIER_PROFILE);
    await user.type(legalBasis(), EARLIER_BASIS);
    await estimateShown(user);
    await libraryState(m, { open: false });
    await libraryState(m, { open: true, libraryId: "lib-1" });
    expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
    expect(screen.queryByText(estimateText.settingsChanged)).toBeNull();
    expect(profileBox().value).toBe("");
    expect(m.bodies(PROFILE_START)).toEqual([]);
  });

  it("an estimate opened with a legal basis closes when a rules reread on the same library hides the field; Start posts nothing", async () => {
    const { m, user, later } = await setupWith(STRICT_RULES, ANON_RULES);
    await user.type(profileBox(), EARLIER_PROFILE);
    await user.type(legalBasis(), EARLIER_BASIS);
    await estimateShown(user);
    later();
    await libraryState(m, { open: true, libraryId: "lib-1" });
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Legal basis" })).toBeNull());
    expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
    expect(screen.getByText(estimateText.settingsChanged)).toBeTruthy();
    expect(m.bodies(PROFILE_START)).toEqual([]);
  });

  it("an acknowledgement dialog opened for the earlier library closes when another library takes its place, and nothing is acknowledged", async () => {
    const { m, user, later } = await setupWith(ANON_RULES, ANON_RULES);
    await user.click(sessionBox());
    await screen.findByRole("dialog", { name: "Use your browser session?" });
    later();
    await act(async () => m.emit("library.state", { open: true, libraryId: "lib-2" }));
    await readyInLaterLibrary();
    expect(screen.queryByRole("dialog", { name: "Use your browser session?" })).toBeNull();
    expect(m.bodies(ACKNOWLEDGE)).toEqual([]);
  });

  it("a Confirm answered after the replacement does not tick Use my browser session", async () => {
    const { held, release } = gate();
    const heldAck = http.post(`${BASE}/projects/:id/acknowledge`, async () => {
      await held;
      return HttpResponse.json({ acknowledgements: ["cookies"] });
    });
    const { m, user, later } = await setupWith(ANON_RULES, ANON_RULES, { extra: [heldAck] });
    await user.click(sessionBox());
    const dialog = await screen.findByRole("dialog", { name: "Use your browser session?" });
    await user.click(within(dialog).getByRole("button", { name: "I understand, use my browser session" }));
    later();
    await act(async () => m.emit("library.state", { open: true, libraryId: "lib-2" }));
    await readyInLaterLibrary();
    release();
    await waitFor(() => expect(m.settled(ACKNOWLEDGE)).toBe(1));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sessionBox().checked).toBe(false);
    await paste(user, LATER_LINK);
    await pressCaptureLinks(user);
    expect(m.bodies(POST)).toEqual([{ urls: [LATER_LINK], options: { transcribeModel: "medium" } }]);
  });

  it("after another library takes its place every capture control is back to its first value", async () => {
    const { m, user, later } = await setupWith(STRICT_RULES, ANON_RULES);
    await user.click(sessionBox());
    const dialog = await screen.findByRole("dialog", { name: "Use your browser session?" });
    await user.click(within(dialog).getByRole("button", { name: "I understand, use my browser session" }));
    await waitFor(() => expect(sessionBox().checked).toBe(true));
    expect(m.bodies(ACKNOWLEDGE)).toHaveLength(1);
    await user.selectOptions(screen.getByRole("combobox", { name: "Browser" }), "firefox");
    await user.click(screen.getByRole("radio", { name: "Transcribe" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Transcription model" }), "small");
    await user.click(screen.getByRole("checkbox", { name: "Refresh existing" }));
    await user.type(legalBasis(), EARLIER_BASIS);
    await paste(user, EARLIER_LINK);
    await user.type(profileBox(), EARLIER_PROFILE);
    fireEvent.change(screen.getByLabelText("Posts from"), { target: { value: "2026-01-01" } });
    fireEvent.change(screen.getByLabelText("Posts until"), { target: { value: "2026-02-01" } });
    await user.type(screen.getByLabelText("Maximum number of items"), "3");
    await user.click(screen.getByRole("checkbox", { name: "Videos" }));
    await user.click(screen.getByRole("checkbox", { name: "Metadata only" }));
    await user.click(includeComments());
    await user.selectOptions(screen.getByLabelText(SCHEDULED_CHECK_TEXT.checkAgain), "weekly");
    later();
    await act(async () => m.emit("library.state", { open: true, libraryId: "lib-2" }));
    await readyInLaterLibrary();
    expect(sessionBox().checked).toBe(false);
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Browser" }).value).toBe("chrome");
    expect(screen.getByRole<HTMLInputElement>("radio", { name: "Use the project's setting" }).checked).toBe(true);
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Transcription model" }).value).toBe("medium");
    expect(screen.getByRole<HTMLInputElement>("checkbox", { name: "Refresh existing" }).checked).toBe(false);
    expect(links()).toHaveProperty("value", "");
    expect(profileBox().value).toBe("");
    expect(screen.getByLabelText<HTMLInputElement>("Posts from").value).toBe("");
    expect(screen.getByLabelText<HTMLInputElement>("Posts until").value).toBe("");
    expect(screen.getByLabelText<HTMLInputElement>("Maximum number of items").value).toBe("");
    for (const type of ["Posts", "Reels", "Videos", "Shorts", "Story highlights"]) {
      expect(screen.getByRole<HTMLInputElement>("checkbox", { name: type }).checked).toBe(false);
    }
    expect(screen.getByRole<HTMLInputElement>("checkbox", { name: "Metadata only" }).checked).toBe(false);
    expect(includeComments().checked).toBe(false);
    expect(screen.getByLabelText<HTMLSelectElement>(SCHEDULED_CHECK_TEXT.checkAgain).value).toBe("never");
    // The later library's rules ask for no legal basis, and nothing ticked for the earlier one shows the field.
    expect(screen.queryByRole("textbox", { name: "Legal basis" })).toBeNull();
  });

  it("a legal basis typed for the earlier library is not offered or sent in the later one", async () => {
    const { m, user, later } = await setupWith(STRICT_RULES, STRICT_RULES);
    await user.type(legalBasis(), EARLIER_BASIS);
    later();
    await act(async () => m.emit("library.state", { open: true, libraryId: "lib-2" }));
    await readyInLaterLibrary();
    expect(legalBasis()).toHaveProperty("value", "");
    await paste(user, LATER_LINK);
    await pressCaptureLinks(user);
    expect(m.bodies(POST)).toEqual([]);
  });

  it("the missing-basis error shown for the earlier library goes when another library takes its place", async () => {
    const { m, user, later } = await setupWith(STRICT_RULES, STRICT_RULES);
    await paste(user, EARLIER_LINK);
    await pressCaptureLinks(user);
    expect(await screen.findByText(/Enter the legal basis for this capture/)).toBeTruthy();
    later();
    await act(async () => m.emit("library.state", { open: true, libraryId: "lib-2" }));
    await readyInLaterLibrary();
    expect(legalBasis()).toBeTruthy();
    expect(screen.queryByText(/Enter the legal basis for this capture/)).toBeNull();
  });

  it("a legal-basis field opened by a refusal in the earlier library is not shown in the later one", async () => {
    const { m, user, later } = await setupWith(ANON_RULES, ANON_RULES);
    await paste(user, EARLIER_LINK);
    await pressCaptureLinks(user);
    await screen.findByRole("region", { name: "Capture queue" });
    await act(async () => m.emit("capture.progress", { queueId: "q1", projectId: P1, done: 1, total: 1, finished: true, outcome: { url: EARLIER_LINK, status: "failed", errorCode: "LEGAL_BASIS_REQUIRED" } }));
    await screen.findByRole("textbox", { name: "Legal basis" });
    later();
    await act(async () => m.emit("library.state", { open: true, libraryId: "lib-2" }));
    await readyInLaterLibrary();
    expect(screen.queryByRole("textbox", { name: "Legal basis" })).toBeNull();
  });

  it("a refusal shown for the earlier library goes when another library takes its place", async () => {
    const { m, user, later } = await setupWith(ANON_RULES, ANON_RULES, { captureAnswer: () => errorResponse(409, "CONFLICT", EARLIER_REFUSAL, "CAPTURE_STOPPING") });
    await paste(user, EARLIER_LINK);
    await pressCaptureLinks(user);
    expect(await screen.findByText(EARLIER_REFUSAL)).toBeTruthy();
    later();
    await act(async () => m.emit("library.state", { open: true, libraryId: "lib-2" }));
    await readyInLaterLibrary();
    expect(screen.queryByText(EARLIER_REFUSAL)).toBeNull();
  });
});

describe("Capture screen — what the same library keeps, and what it still withdraws (FR-903 repair)", () => {
  it("the same library closed and opened again with other rules offers no capture until they are read, and sends nothing under the earlier ones", async () => {
    const { held, release } = gate();
    const { m, user, later, holds } = await setupWith(STRICT_RULES, ANON_RULES);
    await paste(user, EARLIER_LINK);
    await user.type(legalBasis(), EARLIER_BASIS);
    await libraryState(m, { open: false });
    later();
    holds.rules = held;
    const projects = m.settled("GET /projects");
    await act(async () => m.emit("library.state", { open: true, libraryId: "lib-1" }));
    await waitFor(() => expect(m.settled("GET /projects")).toBeGreaterThan(projects));
    await act(async () => {});
    // The project is read again; the rules are not yet, so the earlier ones are not offered.
    expect(captureLinks().disabled).toBe(true);
    await user.click(captureLinks());
    expect(m.bodies(POST)).toEqual([]);
    release();
    await waitFor(() => expect(captureLinks().disabled).toBe(false));
    // The closing cleared the draft (owner decision, 16 Dec 2026): nothing typed earlier is sent.
    expect(links()).toHaveProperty("value", "");
    await pressCaptureLinks(user);
    expect(m.bodies(POST)).toEqual([]);
  });

  it("a links capture answered after a plain state of the same library is listed and empties the box", async () => {
    const { held, release } = gate();
    // Holds the answer; the mock's own handler then records and answers it.
    const heldCapture = http.post(`${BASE}/projects/:id/capture`, async () => {
      await held;
    });
    const { m, user } = await setupWith(ANON_RULES, ANON_RULES, { extra: [heldCapture] });
    await paste(user, EARLIER_LINK);
    await user.click(captureLinks());
    await screen.findByText("Starting…");
    const projects = m.settled("GET /projects");
    await act(async () => m.emit("library.state", { open: true, libraryId: "lib-1" }));
    await waitFor(() => expect(m.settled("GET /projects")).toBeGreaterThan(projects));
    release();
    await waitFor(() => expect(m.settled(POST)).toBe(1));
    await screen.findByRole("region", { name: "Capture queue" });
    expect(links()).toHaveProperty("value", "");
    expect(m.bodies(POST)).toEqual([{ urls: [EARLIER_LINK], options: { transcribeModel: "medium" } }]);
  });

  it("an acknowledgement given in the earlier library is asked again before Use my browser session is ticked in the later one", async () => {
    const { held, release } = gate();
    const { m, user, later, holds } = await setupWith(ANON_RULES, ANON_RULES);
    await user.click(sessionBox());
    const dialog = await screen.findByRole("dialog", { name: "Use your browser session?" });
    await user.click(within(dialog).getByRole("button", { name: "I understand, use my browser session" }));
    await waitFor(() => expect(sessionBox().checked).toBe(true));
    later();
    holds.projects = held;
    await act(async () => m.emit("library.state", { open: true, libraryId: "lib-2" }));
    expect(sessionBox().checked).toBe(false);
    // The later library's project is still being read when the box is ticked.
    await user.click(sessionBox());
    expect(screen.queryByRole("dialog", { name: "Use your browser session?" })).not.toBeNull();
    expect(sessionBox().checked).toBe(false);
    release();
    await readyInLaterLibrary();
    expect(sessionBox().checked).toBe(false);
  });

  it("a draft typed before the stream's first library state is kept by that state", async () => {
    const m = mockCapture({
      governance: { [P1]: STRICT_RULES },
      extra: [http.get(`${BASE}/projects`, () => HttpResponse.json({ projects: [{ id: P1, name: EARLIER_PROJECT, encrypted: false, unlocked: true }] }))],
    });
    const user = userEvent.setup();
    render(<Capture client={m.client} projectId={P1} />);
    await screen.findByText(EARLIER_PROJECT);
    await waitFor(() => expect(m.streams()).toBe(1));
    await waitFor(() => expect(captureLinks().disabled).toBe(false));
    await paste(user, EARLIER_LINK);
    await user.type(legalBasis(), EARLIER_BASIS);
    await libraryState(m, { open: true, libraryId: "lib-1" });
    await pressCaptureLinks(user);
    expect(m.bodies(POST)).toEqual([{ urls: [EARLIER_LINK], options: { transcribeModel: "medium", legalBasis: EARLIER_BASIS } }]);
  });

  it("after another library takes its place, a plain state of that library keeps what was typed for it", async () => {
    const { m, user, later } = await setupWith(STRICT_RULES, STRICT_RULES);
    later();
    await act(async () => m.emit("library.state", { open: true, libraryId: "lib-2" }));
    await readyInLaterLibrary();
    await paste(user, LATER_LINK);
    await user.type(legalBasis(), EARLIER_BASIS);
    await libraryState(m, { open: true, libraryId: "lib-2" });
    await pressCaptureLinks(user);
    expect(m.bodies(POST)).toEqual([{ urls: [LATER_LINK], options: { transcribeModel: "medium", legalBasis: EARLIER_BASIS } }]);
  });

  it("an acknowledgement refused after another library takes its place shows no error in the later library's dialog", async () => {
    const { held, release } = gate();
    const heldAck = http.post(`${BASE}/projects/:id/acknowledge`, async () => {
      await held;
      return errorResponse(500, "INTERNAL", "Invented failure.");
    });
    const { m, user, later } = await setupWith(ANON_RULES, ANON_RULES, { extra: [heldAck] });
    await user.click(sessionBox());
    const earlier = await screen.findByRole("dialog", { name: "Use your browser session?" });
    await user.click(within(earlier).getByRole("button", { name: "I understand, use my browser session" }));
    later();
    await act(async () => m.emit("library.state", { open: true, libraryId: "lib-2" }));
    await readyInLaterLibrary();
    await user.click(sessionBox());
    const dialog = await screen.findByRole("dialog", { name: "Use your browser session?" });
    release();
    await waitFor(() => expect(m.settled(ACKNOWLEDGE)).toBe(1));
    await act(async () => {});
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });

  it("a legal basis is sent without the spaces around it", async () => {
    const { m, user } = await setupWith(STRICT_RULES, STRICT_RULES);
    await paste(user, EARLIER_LINK);
    await user.type(legalBasis(), `  ${EARLIER_BASIS}  `);
    await pressCaptureLinks(user);
    expect(m.bodies(POST)).toEqual([{ urls: [EARLIER_LINK], options: { transcribeModel: "medium", legalBasis: EARLIER_BASIS } }]);
  });

  it("an estimate still being read when another library takes its place is cancelled and leaves nothing on screen", async () => {
    const { held, release } = gate();
    const { m, user, later } = await setupWith(STRICT_RULES, STRICT_RULES, { estimateHold: held });
    await user.type(profileBox(), EARLIER_PROFILE);
    await user.type(legalBasis(), EARLIER_BASIS);
    await user.click(screen.getByRole("button", { name: "Capture profile" }));
    await waitFor(() => expect(m.estimateRequests()).toHaveLength(1));
    later();
    await act(async () => m.emit("library.state", { open: true, libraryId: "lib-2" }));
    await readyInLaterLibrary();
    expect(m.estimateRequests()[0]!.signal.aborted).toBe(true);
    release();
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
    expect(screen.queryByText(estimateText.settingsChanged)).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });
});
