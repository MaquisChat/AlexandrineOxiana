/**
 * FR-903: what "Capture links" sends after the open library changes while the Capture screen stays mounted and the next
 * library has a project with the same id. Each test states the behaviour wanted: nothing typed for the earlier library
 * is sent to the next one.
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ANON_RULES, BASE, mockCapture, P1, server, STRICT_RULES } from "../test/captureService";
import { Capture } from "./Capture";

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());

// Invented links: no such videos.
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
