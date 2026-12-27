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
 * holds every later read of the project list or of the rules until it settles. As the service does
 * (`projectView` in apps/library-service/src/routes/projects.ts), the project list names the browser-session
 * acknowledgement once the mock's own POST has recorded it, in the library that recorded it: the later library's
 * project does not name it. `lock(on)` locks or unlocks the project as the service publishes it.
 */
async function setupWith(earlierRules: string, laterRules: string, more: CaptureSetup = {}) {
  const governance = { [P1]: earlierRules };
  let name = EARLIER_PROJECT;
  let unlocked = true;
  /** Acknowledgements recorded before the later library was put in place (none of them its own). */
  let acknowledgedBefore = 0;
  const holds: { projects?: Promise<void>; rules?: Promise<void> } = {};
  const projectsHandler = http.get(`${BASE}/projects`, async () => {
    if (holds.projects) await holds.projects;
    const acknowledged = m.bodies(ACKNOWLEDGE).length > acknowledgedBefore;
    return HttpResponse.json({ projects: [{ id: P1, name, encrypted: false, unlocked, ...(acknowledged ? { acknowledgements: ["cookies"] } : {}) }] });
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
    acknowledgedBefore = m.bodies(ACKNOWLEDGE).length;
  };
  /** The project locked or unlocked: the service publishes a plain state of the same library, and the project is read again. */
  const lock = async (on: boolean) => {
    unlocked = !on;
    const projects = m.settled("GET /projects");
    await act(async () => m.emit("library.state", { open: true, libraryId: "lib-1" }));
    await waitFor(() => expect(m.settled("GET /projects")).toBeGreaterThan(projects));
    if (on) await screen.findByText(/This project is locked\./);
    else await waitFor(() => expect(screen.queryByText(/This project is locked\./)).toBeNull());
  };
  return { m, user, later, holds, lock };
}

/** The screen on P1 with its project and rules read and its stream open, before the stream's first library state. */
async function mountBeforeFirstState(rules: string) {
  const m = mockCapture({
    governance: { [P1]: rules },
    extra: [http.get(`${BASE}/projects`, () => HttpResponse.json({ projects: [{ id: P1, name: EARLIER_PROJECT, encrypted: false, unlocked: true }] }))],
  });
  const user = userEvent.setup();
  render(<Capture client={m.client} projectId={P1} />);
  await screen.findByText(EARLIER_PROJECT);
  await waitFor(() => expect(m.streams()).toBe(1));
  await waitFor(() => expect(m.queueReads()).toBe(1));
  await waitFor(() => expect(captureLinks().disabled).toBe(false));
  return { m, user };
}

/** The library's own folder gone, as the service says it (`LibraryFolderView`, packages/shared/src/api/sources.ts). */
const FOLDER_GONE = { lockWaiting: false, gone: true };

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
    // Without the `gone` the service sends beside it, so that this key is seen to count by itself.
    ["its folder holding another library", { lockWaiting: false, otherLibrary: true }],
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

  it("the same library's folder said gone only by source.wait, and the library then open again, clears the draft", async () => {
    const { m, user } = await setupWith(STRICT_RULES, STRICT_RULES);
    await paste(user, EARLIER_LINK);
    await user.type(legalBasis(), EARLIER_BASIS);
    // The folder's own frame (`publishLibraryFolder` in apps/library-service/src/state.ts), with no library.state of its own.
    await act(async () => m.emit("source.wait", { libraryFolder: FOLDER_GONE }));
    await libraryState(m, { open: true, libraryId: "lib-1" });
    expect(links()).toHaveProperty("value", "");
    expect(legalBasis()).toHaveProperty("value", "");
    await pressCaptureLinks(user);
    expect(m.bodies(POST)).toEqual([]);
  });

  // Rewritten for the owner's decision (16 Dec 2026); it pinned the opposite before (the draft kept, because no library
  // had been seen open). A closing seen first, then an open state, clears the draft, whichever library opens: the screen
  // cannot tell whether the library that opens is the one its project and rules were read from.
  it("a closed state before any library was open, then the first open, clears a draft typed meanwhile", async () => {
    const { m, user } = await mountBeforeFirstState(STRICT_RULES);
    await libraryState(m, { open: false });
    await paste(user, EARLIER_LINK);
    await user.type(legalBasis(), EARLIER_BASIS);
    await libraryState(m, { open: true, libraryId: "lib-1" });
    expect(links()).toHaveProperty("value", "");
    expect(legalBasis()).toHaveProperty("value", "");
    await pressCaptureLinks(user);
    expect(m.bodies(POST)).toEqual([]);
  });

  // Owner decision (16 Dec 2026): a closing seen at any time clears the draft at the next open state, whichever library
  // opens, the first state of the stream included.
  it.each([
    { closing: "closed", first: { open: false }, opened: "lib-2", which: "another library" },
    { closing: "closed", first: { open: false }, opened: "lib-1", which: "the same library" },
    { closing: "open with its folder gone", first: { open: true, libraryId: "lib-1", libraryFolder: FOLDER_GONE }, opened: "lib-2", which: "another library" },
    { closing: "open with its folder gone", first: { open: true, libraryId: "lib-1", libraryFolder: FOLDER_GONE }, opened: "lib-1", which: "the same library" },
  ])("a draft typed before the stream's first library state, which says the library is $closing, is cleared when $which opens", async ({ first, opened }) => {
    const { m, user } = await mountBeforeFirstState(STRICT_RULES);
    await paste(user, EARLIER_LINK);
    await user.type(legalBasis(), EARLIER_BASIS);
    await act(async () => m.emit("library.state", first));
    await libraryState(m, { open: true, libraryId: opened });
    expect(links()).toHaveProperty("value", "");
    expect(legalBasis()).toHaveProperty("value", "");
    await pressCaptureLinks(user);
    expect(m.bodies(POST)).toEqual([]);
  });

  // The service names a recorded acknowledgement with its project (`projectView` in
  // apps/library-service/src/routes/projects.ts), and so does `setupWith`'s project list: once the reopened library's
  // project is read, ticking the box needs no dialog, by design. What the reopen clears (`clearDraft`) is the tick and the
  // acknowledgement held from before it, so until that read answers the box asks again.
  it("Use my browser session ticked before the same library closed is unticked when it opens again, and asks again until the project is read", async () => {
    const { held, release } = gate();
    const { m, user, holds } = await setupWith(ANON_RULES, ANON_RULES);
    await user.click(sessionBox());
    const dialog = await screen.findByRole("dialog", { name: "Use your browser session?" });
    await user.click(within(dialog).getByRole("button", { name: "I understand, use my browser session" }));
    await waitFor(() => expect(sessionBox().checked).toBe(true));
    await libraryState(m, { open: false });
    holds.projects = held;
    const rules = m.settled(`GET /projects/${P1}/governance`);
    await act(async () => m.emit("library.state", { open: true, libraryId: "lib-1" }));
    await waitFor(() => expect(m.settled(`GET /projects/${P1}/governance`)).toBeGreaterThan(rules));
    expect(sessionBox().checked).toBe(false);
    // The project is still being read: the acknowledgement held from before the closing is not used.
    await user.click(sessionBox());
    const again = await screen.findByRole("dialog", { name: "Use your browser session?" });
    expect(sessionBox().checked).toBe(false);
    await user.click(within(again).getByRole("button", { name: "Cancel" }));
    const projects = m.settled("GET /projects");
    release();
    await waitFor(() => expect(m.settled("GET /projects")).toBeGreaterThan(projects));
    await waitFor(() => expect(captureLinks().disabled).toBe(false));
    // Read again, the project names the acknowledgement it recorded: the box is ticked with no dialog.
    await user.click(sessionBox());
    expect(screen.queryByRole("dialog", { name: "Use your browser session?" })).toBeNull();
    expect(sessionBox().checked).toBe(true);
    expect(m.bodies(ACKNOWLEDGE)).toHaveLength(1);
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

  // With the STRICT rules above, the reopen hides the legal-basis field until the rules are read again, so the estimate
  // closes as "settings changed" even without the clearing. Here no field of the form changes at the reopen, so a
  // missing clearing leaves Start on screen.
  it("an estimate with no legal basis shown before the same library closed has no Start after it opens again", async () => {
    const { m, user } = await setupWith(ANON_RULES, ANON_RULES);
    await user.type(profileBox(), EARLIER_PROFILE);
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

  it("a links capture sent before the same library closed and answered after it opened again leaves a link typed since", async () => {
    const { held, release } = gate();
    // Holds the answer; the mock's own handler then records and answers it.
    const heldCapture = http.post(`${BASE}/projects/:id/capture`, async () => {
      await held;
    });
    const { m, user } = await setupWith(ANON_RULES, ANON_RULES, { extra: [heldCapture] });
    await paste(user, EARLIER_LINK);
    await user.click(captureLinks());
    await screen.findByText("Starting…");
    await libraryState(m, { open: false });
    const projects = m.settled("GET /projects");
    await act(async () => m.emit("library.state", { open: true, libraryId: "lib-1" }));
    await waitFor(() => expect(m.settled("GET /projects")).toBeGreaterThan(projects));
    await act(async () => {});
    expect(links()).toHaveProperty("value", "");
    await paste(user, LATER_LINK);
    release();
    await waitFor(() => expect(m.settled(POST)).toBe(1));
    await act(async () => {});
    // The answer belongs to the library as it was before the closing: it is dropped, as after a lock.
    expect(links()).toHaveProperty("value", LATER_LINK);
    expect(screen.queryByRole("region", { name: "Capture queue" })).toBeNull();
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

/** A capture of this project refused for want of a legal basis, as the service reports it on the event stream. */
const legalRefusal = (queueId: string, url: string) => ({
  queueId, projectId: P1, done: 1, total: 1, finished: true, outcome: { url, status: "failed", errorCode: "LEGAL_BASIS_REQUIRED" },
});
/** The queue row's own account of that refusal (the queue view's words), seen once the event is applied. */
const ROW_REFUSAL = /need a legal basis for social-media data that can identify people, and none was given/;
async function refusalShownInQueue() {
  const queue = within(screen.getByRole("region", { name: "Capture queue" }));
  expect((await queue.findAllByText(ROW_REFUSAL)).length).toBeGreaterThan(0);
}

describe("Capture screen — a late refusal of a capture started in a library that has gone (FR-914)", () => {
  it("a refusal of the earlier library's links capture that arrives after another library takes its place does not show the legal-basis field", async () => {
    const { m, user, later } = await setupWith(ANON_RULES, ANON_RULES);
    await paste(user, EARLIER_LINK);
    await pressCaptureLinks(user);
    await screen.findByRole("region", { name: "Capture queue" });
    later();
    await act(async () => m.emit("library.state", { open: true, libraryId: "lib-2" }));
    await readyInLaterLibrary();
    await act(async () => m.emit("capture.progress", legalRefusal("q1", EARLIER_LINK)));
    await refusalShownInQueue();
    expect(screen.queryByRole("textbox", { name: "Legal basis" })).toBeNull();
  });

  it("a refusal of a links capture started before the same library closed, arriving after it opens again, does not show the field", async () => {
    const { m, user } = await setupWith(ANON_RULES, ANON_RULES);
    await paste(user, EARLIER_LINK);
    await pressCaptureLinks(user);
    await screen.findByRole("region", { name: "Capture queue" });
    await libraryState(m, { open: false });
    await libraryState(m, { open: true, libraryId: "lib-1" });
    await act(async () => m.emit("capture.progress", legalRefusal("q1", EARLIER_LINK)));
    await refusalShownInQueue();
    expect(screen.queryByRole("textbox", { name: "Legal basis" })).toBeNull();
  });

  it("a refused profile run of the earlier library, reported after another library takes its place, does not show the field", async () => {
    const { m, user, later } = await setupWith(ANON_RULES, ANON_RULES);
    await user.type(profileBox(), EARLIER_PROFILE);
    await user.click(await estimateShown(user));
    await waitFor(() => expect(m.settled(PROFILE_START)).toBe(1));
    await screen.findByRole("region", { name: "Capture queue" });
    later();
    await act(async () => m.emit("library.state", { open: true, libraryId: "lib-2" }));
    await readyInLaterLibrary();
    await act(async () => m.emit("capture.progress", { queueId: "qp1", projectId: P1, finished: true, report: { status: "failed", errorCode: "LEGAL_BASIS_REQUIRED" } }));
    await refusalShownInQueue();
    expect(screen.queryByRole("textbox", { name: "Legal basis" })).toBeNull();
  });

  // Guards: the field is still opened by the refusal of a capture started here when no library has gone since.
  it("a refusal arriving after a plain state of the same library still shows the field", async () => {
    const { m, user } = await setupWith(ANON_RULES, ANON_RULES);
    await paste(user, EARLIER_LINK);
    await pressCaptureLinks(user);
    await screen.findByRole("region", { name: "Capture queue" });
    await libraryState(m, { open: true, libraryId: "lib-1" });
    await act(async () => m.emit("capture.progress", legalRefusal("q1", EARLIER_LINK)));
    expect(await screen.findByRole("textbox", { name: "Legal basis" })).toBeTruthy();
  });

  it("a refusal arriving after the stream is lost and reopened on the same library still shows the field", async () => {
    const { m, user } = await setupWith(ANON_RULES, ANON_RULES);
    await paste(user, EARLIER_LINK);
    await pressCaptureLinks(user);
    await screen.findByRole("region", { name: "Capture queue" });
    const reads = m.queueReads();
    act(() => m.closeStreams());
    await waitFor(() => expect(m.streams()).toBe(1), { timeout: 5000 });
    await waitFor(() => expect(m.queueReads()).toBeGreaterThan(reads));
    await libraryState(m, { open: true, libraryId: "lib-1" });
    await act(async () => m.emit("capture.progress", legalRefusal("q1", EARLIER_LINK)));
    expect(await screen.findByRole("textbox", { name: "Legal basis" })).toBeTruthy();
  });

  it("a refusal of a links capture started in the later library shows the field", async () => {
    const { m, user, later } = await setupWith(ANON_RULES, ANON_RULES);
    later();
    await act(async () => m.emit("library.state", { open: true, libraryId: "lib-2" }));
    await readyInLaterLibrary();
    await paste(user, LATER_LINK);
    await pressCaptureLinks(user);
    await screen.findByRole("region", { name: "Capture queue" });
    await act(async () => m.emit("capture.progress", legalRefusal("q1", LATER_LINK)));
    expect(await screen.findByRole("textbox", { name: "Legal basis" })).toBeTruthy();
  });
});

describe("Capture screen — a Confirm answered after the same project is locked (FR-915)", () => {
  const CONFIRM = "I understand, use my browser session";
  /** The acknowledgement answered by `answer` once `held` settles (the mock's own handler then records nothing). */
  const heldAck = (held: Promise<void>, answer: () => Response) =>
    http.post(`${BASE}/projects/:id/acknowledge`, async () => {
      await held;
      return answer();
    });
  const recorded = () => HttpResponse.json({ acknowledgements: ["cookies"] });

  it("an acknowledgement recorded and answered after the lock closes the dialog and ticks nothing", async () => {
    const { held, release } = gate();
    const { m, user, lock } = await setupWith(ANON_RULES, ANON_RULES, { extra: [heldAck(held, recorded)] });
    await user.click(sessionBox());
    const dialog = await screen.findByRole("dialog", { name: "Use your browser session?" });
    await user.click(within(dialog).getByRole("button", { name: CONFIRM }));
    await lock(true);
    release();
    await waitFor(() => expect(m.settled(ACKNOWLEDGE)).toBe(1));
    await act(async () => {});
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sessionBox().checked).toBe(false);
  });

  it("an acknowledgement refused as locked after the lock closes the dialog with no error", async () => {
    const { held, release } = gate();
    const { m, user, lock } = await setupWith(ANON_RULES, ANON_RULES, {
      extra: [heldAck(held, () => errorResponse(423, "PROJECT_LOCKED", "Invented: the project is locked."))],
    });
    await user.click(sessionBox());
    const dialog = await screen.findByRole("dialog", { name: "Use your browser session?" });
    await user.click(within(dialog).getByRole("button", { name: CONFIRM }));
    await lock(true);
    release();
    await waitFor(() => expect(m.settled(ACKNOWLEDGE)).toBe(1));
    await act(async () => {});
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Invented: the project is locked.")).toBeNull();
  });

  it("a lock and an unlock both before the answer: the dialog closes and Use my browser session stays unticked", async () => {
    const { held, release } = gate();
    const { m, user, lock } = await setupWith(ANON_RULES, ANON_RULES, { extra: [heldAck(held, recorded)] });
    await user.click(sessionBox());
    const dialog = await screen.findByRole("dialog", { name: "Use your browser session?" });
    await user.click(within(dialog).getByRole("button", { name: CONFIRM }));
    await lock(true);
    await lock(false);
    release();
    await waitFor(() => expect(m.settled(ACKNOWLEDGE)).toBe(1));
    await act(async () => {});
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sessionBox().checked).toBe(false);
  });

  // Guard: only the dialog the Confirm came from closes; one opened since, for the later library, stays.
  it("the earlier library's Confirm answered after the replacement leaves the later library's dialog open", async () => {
    const { held, release } = gate();
    const { m, user, later } = await setupWith(ANON_RULES, ANON_RULES, { extra: [heldAck(held, recorded)] });
    await user.click(sessionBox());
    const earlier = await screen.findByRole("dialog", { name: "Use your browser session?" });
    await user.click(within(earlier).getByRole("button", { name: CONFIRM }));
    later();
    await act(async () => m.emit("library.state", { open: true, libraryId: "lib-2" }));
    await readyInLaterLibrary();
    await user.click(sessionBox());
    const dialog = await screen.findByRole("dialog", { name: "Use your browser session?" });
    release();
    await waitFor(() => expect(m.settled(ACKNOWLEDGE)).toBe(1));
    await act(async () => {});
    expect(screen.getByRole("dialog", { name: "Use your browser session?" })).toBe(dialog);
    expect(sessionBox().checked).toBe(false);
  });
});

describe("Capture screen — a Confirm still unanswered when another library takes its place (FR-927)", () => {
  const DIALOG = { name: "Use your browser session?" };
  const CONFIRM = "I understand, use my browser session";
  const confirm = () => screen.getByRole<HTMLButtonElement>("button", { name: CONFIRM });
  const cancel = () => within(screen.getByRole("dialog", DIALOG)).getByRole<HTMLButtonElement>("button", { name: "Cancel" });

  /** The earlier library's Confirm is out, another library has taken its place and its dialog is open. Each Confirm waits at a gate of its own. */
  async function laterDialog() {
    const gates = [gate(), gate()];
    let asked = 0;
    const ack = http.post(`${BASE}/projects/:id/acknowledge`, async () => {
      await gates[asked++]!.held;
      return HttpResponse.json({ acknowledgements: ["cookies"] });
    });
    const { m, user, later } = await setupWith(ANON_RULES, ANON_RULES, { extra: [ack] });
    await user.click(sessionBox());
    await screen.findByRole("dialog", DIALOG);
    await user.click(confirm());
    await waitFor(() => expect(asked).toBe(1));
    expect(confirm().disabled).toBe(true);
    later();
    await act(async () => m.emit("library.state", { open: true, libraryId: "lib-2" }));
    await readyInLaterLibrary();
    await user.click(sessionBox());
    await screen.findByRole("dialog", DIALOG);
    return { m, user, gates, asked: () => asked };
  }

  it("the later library's dialog can be used: both buttons are on, and Escape and Cancel close it", async () => {
    const { user, asked } = await laterDialog();
    expect(confirm().disabled).toBe(false);
    expect(cancel().disabled).toBe(false);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(sessionBox());
    await user.click(cancel());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sessionBox().checked).toBe(false);
    expect(asked()).toBe(1);
  });

  it("its Confirm sends a request of its own; the older one, answered meanwhile, ticks nothing and leaves the dialog waiting for its own answer", async () => {
    const { m, user, gates, asked } = await laterDialog();
    await user.click(confirm());
    await waitFor(() => expect(asked()).toBe(2));
    expect(confirm().disabled).toBe(true);
    gates[0]!.release();
    await waitFor(() => expect(m.settled(ACKNOWLEDGE)).toBe(1));
    await act(async () => {});
    expect(screen.getByRole("dialog", DIALOG)).toBeTruthy();
    expect(confirm().disabled).toBe(true);
    expect(cancel().disabled).toBe(true);
    expect(sessionBox().checked).toBe(false);
    // One request per press: the button pressed again sends nothing.
    fireEvent.click(confirm());
    expect(asked()).toBe(2);
    gates[1]!.release();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sessionBox().checked).toBe(true);
  });
});

describe("Capture screen — nothing is sent while the library is closed (FR-917)", () => {
  /** Long enough for a press to reach the mock service, had it been sent. */
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 50)); });

  // Every form of closing the screen's closing branch takes (`client.events` loop in Capture.tsx).
  it.each([
    ["closed", "library.state", { open: false }],
    ["its folder said gone only by source.wait", "source.wait", { libraryFolder: FOLDER_GONE }],
    ["open with its folder gone", "library.state", { open: true, libraryId: "lib-1", libraryFolder: { lockWaiting: false, gone: true } }],
    ["open with its projects locked", "library.state", { open: true, libraryId: "lib-1", libraryFolder: { lockWaiting: false, projectsLocked: true } }],
    ["open with its folder holding another library", "library.state", { open: true, libraryId: "lib-1", libraryFolder: { lockWaiting: false, otherLibrary: true } }],
  ])("Capture links is not offered while the library is reported %s", async (_, type, state) => {
    const { m, user } = await setupWith(STRICT_RULES, STRICT_RULES);
    await paste(user, EARLIER_LINK);
    await user.type(legalBasis(), EARLIER_BASIS);
    await act(async () => m.emit(type, state));
    await act(async () => {});
    expect(captureLinks().disabled).toBe(true);
  });

  it("a press while the screen knows the library is closed sends nothing, even to a service that has already opened one again", async () => {
    const { m, user, later } = await setupWith(STRICT_RULES, STRICT_RULES);
    await paste(user, EARLIER_LINK);
    await user.type(legalBasis(), EARLIER_BASIS);
    await libraryState(m, { open: false });
    // The service opens a library (the mock answers as an open one would) before the screen hears of it.
    later();
    await user.click(captureLinks());
    await settle();
    expect(m.bodies(POST)).toEqual([]);
  });

  it("Capture profile is not offered while the library is closed, and a press asks for no estimate", async () => {
    const { m, user } = await setupWith(STRICT_RULES, STRICT_RULES);
    await user.type(profileBox(), EARLIER_PROFILE);
    await user.type(legalBasis(), EARLIER_BASIS);
    await libraryState(m, { open: false });
    await act(async () => {});
    const captureProfile = screen.getByRole<HTMLButtonElement>("button", { name: "Capture profile" });
    expect(captureProfile.disabled).toBe(true);
    await user.click(captureProfile);
    await settle();
    expect(m.bodies(ESTIMATE)).toEqual([]);
  });

  it("an estimate's Start is not offered while the library is closed and a press starts nothing; its Cancel stays usable", async () => {
    const { m, user } = await setupWith(STRICT_RULES, STRICT_RULES);
    await user.type(profileBox(), EARLIER_PROFILE);
    await user.type(legalBasis(), EARLIER_BASIS);
    const start = (await estimateShown(user)) as HTMLButtonElement;
    const estimate = within(start.closest("section")!);
    await libraryState(m, { open: false });
    await act(async () => {});
    expect(start.disabled).toBe(true);
    const cancel = estimate.getByRole<HTMLButtonElement>("button", { name: "Cancel" });
    expect(cancel.disabled).toBe(false);
    await user.click(start);
    await settle();
    expect(m.bodies(PROFILE_START)).toEqual([]);
    await user.click(cancel);
    expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
    expect(m.bodies(ESTIMATE)).toHaveLength(1);
    expect(m.bodies(PROFILE_START)).toEqual([]);
  });

  // A Start sent before the closing and answered while the screen knows of it: the run the service started is listed, as
  // today, but its "Check again" schedule is not set, silently, as after a replacement.
  it("a profile Start answered while the screen knows the library is closed sets no schedule, even with a service that has already opened one again", async () => {
    const { held, release } = gate();
    const { m, user, later } = await setupWith(STRICT_RULES, STRICT_RULES, { profileHold: held });
    await user.type(profileBox(), EARLIER_PROFILE);
    await user.type(legalBasis(), EARLIER_BASIS);
    await user.selectOptions(screen.getByLabelText(SCHEDULED_CHECK_TEXT.checkAgain), "weekly");
    await user.click(await estimateShown(user));
    await waitFor(() => expect(m.bodies(PROFILE_START)).toHaveLength(1));
    await libraryState(m, { open: false });
    // The service opens a library (the mock answers as an open one would) before the screen hears of it.
    later();
    release();
    await waitFor(() => expect(m.settled(PROFILE_START)).toBe(1));
    await settle();
    expect(m.bodies(SCHEDULE)).toEqual([]);
    expect(screen.queryByText(/^The capture has started\./)).toBeNull();
    expect(screen.getByRole("region", { name: "Capture queue" })).toBeTruthy();
  });

  /**
   * The screen on P1 of an open library with rules that need a legal basis, whose event stream lets a test press a button
   * in the moment after the screen has handled a closing and before React has rendered it: `at.press` names the button,
   * and `at.enabled` says whether it was still enabled when pressed.
   */
  async function setupPressAtClosing(more: CaptureSetup = {}) {
    const m = mockCapture({
      ...more,
      governance: { [P1]: STRICT_RULES },
      extra: [http.get(`${BASE}/projects`, () => HttpResponse.json({ projects: [{ id: P1, name: EARLIER_PROJECT, encrypted: false, unlocked: true }] }))],
    });
    const at: { press?: string; enabled?: boolean } = {};
    const client: typeof m.client = {
      ...m.client,
      async *events(opts) {
        for await (const ev of m.client.events(opts)) {
          yield ev;
          // The screen has asked for the next event, so it has handled this one; React has not rendered it yet.
          if (at.press && ev.type === "library.state" && (ev.data as { open?: boolean } | null)?.open === false) {
            const button = screen.getByRole<HTMLButtonElement>("button", { name: at.press });
            at.press = undefined;
            at.enabled = !button.disabled;
            button.click();
          }
        }
      },
    };
    const user = userEvent.setup();
    render(<Capture client={client} projectId={P1} />);
    await screen.findByText(EARLIER_PROJECT);
    await waitFor(() => expect(m.streams()).toBe(1));
    await waitFor(() => expect(m.queueReads()).toBe(1));
    await waitFor(() => expect(captureLinks().disabled).toBe(false));
    await libraryState(m, { open: true, libraryId: "lib-1" });
    return { m, user, at };
  }

  it.each(["Capture links", "Capture profile", "Start"])(
    "%s pressed after the screen has handled a closing, before the button is shown disabled, sends nothing and changes nothing",
    async (press) => {
      const { m, user, at } = await setupPressAtClosing();
      await paste(user, EARLIER_LINK);
      await user.type(legalBasis(), EARLIER_BASIS);
      await user.type(profileBox(), EARLIER_PROFILE);
      if (press === "Start") await estimateShown(user);
      const sent = () => [POST, ESTIMATE, PROFILE_START].map((key) => m.bodies(key).length);
      const before = sent();
      at.press = press;
      m.emit("library.state", { open: false });
      await settle();
      expect(at.enabled).toBe(true);
      expect(sent()).toEqual(before);
      expect(links()).toHaveProperty("value", EARLIER_LINK);
      expect(profileBox().value).toBe(EARLIER_PROFILE);
      expect(screen.getByRole<HTMLButtonElement>("button", { name: press }).disabled).toBe(true);
    },
  );

  // A stream lost and opened again keeps `closed` as it was: the new stream's first state decides.
  it("a closing, then the stream lost and opened again with no state yet: nothing is offered or sent, and the next open state clears the draft", async () => {
    const { m, user } = await setupWith(STRICT_RULES, STRICT_RULES);
    await paste(user, EARLIER_LINK);
    await user.type(legalBasis(), EARLIER_BASIS);
    await libraryState(m, { open: false });
    await act(async () => {});
    expect(captureLinks().disabled).toBe(true);
    const reads = m.queueReads();
    act(() => m.closeStreams());
    // While the stream is down.
    await settle();
    expect(captureLinks().disabled).toBe(true);
    // The stream is open again, its first read of the queues made, before any state arrives.
    await waitFor(() => expect(m.streams()).toBe(1), { timeout: 5000 });
    await waitFor(() => expect(m.queueReads()).toBeGreaterThan(reads));
    await settle();
    expect(captureLinks().disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Capture profile" }).disabled).toBe(true);
    await user.click(captureLinks());
    await settle();
    expect(m.bodies(POST)).toEqual([]);
    // The new stream's first state opens the library: the draft is gone, and Capture links is offered again.
    await libraryState(m, { open: true, libraryId: "lib-1" });
    expect(links()).toHaveProperty("value", "");
    expect(legalBasis()).toHaveProperty("value", "");
  });

  it("a closing as the stream's first state offers neither Capture links nor Capture profile until an open state, which clears the draft", async () => {
    const { m, user } = await mountBeforeFirstState(STRICT_RULES);
    await paste(user, EARLIER_LINK);
    await user.type(legalBasis(), EARLIER_BASIS);
    await act(async () => m.emit("library.state", { open: false }));
    await act(async () => {});
    expect(captureLinks().disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Capture profile" }).disabled).toBe(true);
    await user.click(captureLinks());
    await settle();
    expect(m.bodies(POST)).toEqual([]);
    await libraryState(m, { open: true, libraryId: "lib-1" });
    expect(links()).toHaveProperty("value", "");
    expect(legalBasis()).toHaveProperty("value", "");
  });

  // The closing is cleared at the next open state: what is typed then is sent.
  it("after a closing and the library open again, a link typed then is sent, and so is a profile's estimate and its Start", async () => {
    const { m, user } = await setupWith(STRICT_RULES, STRICT_RULES);
    await libraryState(m, { open: false });
    await libraryState(m, { open: true, libraryId: "lib-1" });
    await paste(user, LATER_LINK);
    await user.type(legalBasis(), EARLIER_BASIS);
    await pressCaptureLinks(user);
    expect(m.bodies(POST)).toEqual([{ urls: [LATER_LINK], options: { transcribeModel: "medium", legalBasis: EARLIER_BASIS } }]);
    await user.type(profileBox(), EARLIER_PROFILE);
    await user.click(await estimateShown(user));
    await waitFor(() => expect(m.bodies(PROFILE_START)).toHaveLength(1));
    await act(() => new Promise<void>((resolve) => setImmediate(resolve)));
  });

  // A press handled in the closing window leaves no form held: neither busy flag stays set.
  it.each(["Capture links", "Capture profile", "Start"])(
    "%s pressed after the screen has handled a closing, then the library open again: a new links capture and a new estimate are both sent",
    async (press) => {
      const { m, user, at } = await setupPressAtClosing();
      await paste(user, EARLIER_LINK);
      await user.type(legalBasis(), EARLIER_BASIS);
      await user.type(profileBox(), EARLIER_PROFILE);
      if (press === "Start") await estimateShown(user);
      at.press = press;
      m.emit("library.state", { open: false });
      await settle();
      expect(at.enabled).toBe(true);
      await libraryState(m, { open: true, libraryId: "lib-1" });
      await paste(user, LATER_LINK);
      await user.type(legalBasis(), EARLIER_BASIS);
      await pressCaptureLinks(user);
      expect(m.bodies(POST)).toEqual([{ urls: [LATER_LINK], options: { transcribeModel: "medium", legalBasis: EARLIER_BASIS } }]);
      const estimates = m.bodies(ESTIMATE).length;
      await user.type(profileBox(), EARLIER_PROFILE);
      await estimateShown(user);
      expect(m.bodies(ESTIMATE)).toHaveLength(estimates + 1);
    },
  );

  // A refusal shown before the closing stays as it was: the press is not handled at all, not handled and then undone.
  it.each(["Capture links", "Capture profile", "Start"])(
    "%s pressed after the screen has handled a closing leaves a refusal shown before it in place and shows no busy wording",
    async (press) => {
      const { m, user, at } = await setupPressAtClosing({ captureAnswer: (n) => (n === 1 ? errorResponse(409, "CONFLICT", EARLIER_REFUSAL, "CAPTURE_STOPPING") : undefined) });
      await user.type(legalBasis(), EARLIER_BASIS);
      await user.type(profileBox(), EARLIER_PROFILE);
      if (press === "Start") await estimateShown(user);
      // The links capture is refused, and its refusal is shown (an estimate shown before it stays).
      await paste(user, EARLIER_LINK);
      await pressCaptureLinks(user);
      expect(await screen.findByText(EARLIER_REFUSAL)).toBeTruthy();
      await act(() => new Promise<void>((resolve) => setImmediate(resolve)));
      at.press = press;
      m.emit("library.state", { open: false });
      await settle();
      expect(at.enabled).toBe(true);
      expect(screen.getByText(EARLIER_REFUSAL)).toBeTruthy();
      expect(screen.queryByText("Starting…")).toBeNull();
      expect(screen.getByRole("button", { name: press })).toBeTruthy();
    },
  );

  // Guards.
  it("a lost stream with no closing seen leaves Capture links offered", async () => {
    const { m, user } = await setupWith(STRICT_RULES, STRICT_RULES);
    await paste(user, EARLIER_LINK);
    await user.type(legalBasis(), EARLIER_BASIS);
    act(() => m.closeStreams());
    await settle();
    expect(captureLinks().disabled).toBe(false);
  });

  it("after the closing, the library open again clears the draft before Capture links is offered again", async () => {
    const { m, user } = await setupWith(STRICT_RULES, STRICT_RULES);
    await paste(user, EARLIER_LINK);
    await user.type(legalBasis(), EARLIER_BASIS);
    await libraryState(m, { open: false });
    await libraryState(m, { open: true, libraryId: "lib-1" });
    expect(links()).toHaveProperty("value", "");
    expect(legalBasis()).toHaveProperty("value", "");
    await pressCaptureLinks(user);
    expect(m.bodies(POST)).toEqual([]);
  });
});
