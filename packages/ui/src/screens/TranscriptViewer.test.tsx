import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { MEDIA_TICKET_IDLE_MS } from "@ao/shared";
import { MEDIA_FILE_CHANGED_SENTENCE, NO_RECORDING_SENTENCE, REVOKE_WAIT_MS } from "../components/MediaTicketPlayer";
import { transcriptApi } from "../api/transcripts";
import { FIRST_READ_TIMEOUT_MS } from "../api/firstRead";
import { setMedia } from "../test/media";
import { navigate } from "../navigation";
import { BASE, server, testClient, url, useMockService } from "../test/service";
import { humanTranscript, humanVersion, job, machineTranscript, sourceFile, machineVersion, MACHINE_VERSIONS, SEGMENTS, serviceErrorBody, storedHumanTranscript, transcriptService } from "../test/msw-transcripts";
import type { ToolsApi } from "../api/tools";
import { TranscriptViewer } from "./TranscriptViewer";

useMockService();

const api = () => transcriptApi(testClient());
const media = () => document.querySelector("video, audio") as HTMLMediaElement | null;
const segmentList = () => screen.getByRole("list", { name: "Transcript segments" });
const segmentItems = () => within(segmentList()).getAllByRole("listitem");

let scrolled: Element[] = [];
let played = 0;

beforeEach(() => {
  scrolled = [];
  played = 0;
  window.history.replaceState(null, "", "/transcript?project=p1&source=s1");
  // jsdom has no media playback and no scrolling: the tests drive the element's events and properties.
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function () {
    played++;
    return Promise.resolve();
  });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this);
  };
});

afterEach(async () => {
  // Close the viewer while the mocked service still answers: closing revokes the ticket.
  cleanup();
  await new Promise((r) => setTimeout(r, 20));
  vi.restoreAllMocks();
});

let windowScrolls = 0;

/**
 * Gives the segment list a layout (jsdom has none): 150 px visible, each segment 100 px high, and
 * counts any scrolling of the window.
 */
function layOut(): HTMLElement {
  const list = segmentList();
  Object.defineProperty(list, "clientHeight", { configurable: true, value: 150 });
  segmentItems().forEach((li, i) => {
    Object.defineProperty(li, "offsetTop", { configurable: true, value: i * 100 });
    Object.defineProperty(li, "offsetHeight", { configurable: true, value: 100 });
  });
  windowScrolls = 0;
  window.scrollTo = (() => {
    windowScrolls++;
  }) as typeof window.scrollTo;
  window.scrollBy = (() => {
    windowScrolls++;
  }) as typeof window.scrollBy;
  return list;
}

/**
 * What a browser does when an element's source changes or it is emptied (the media element load
 * algorithm): the position goes back to 0 and `timeupdate` fires, before any seek. jsdom does not.
 */
function browserReset(el: HTMLMediaElement) {
  el.currentTime = 0;
  fireEvent(el, new Event("timeupdate"));
}

/**
 * Makes the element's read fail and waits for where the player then rests: the next ticket asked
 * for and put in the element ("renewed"), or the alert that it stopped ("stopped").
 */
async function failAndRest(el: HTMLMediaElement, tickets: Array<{ path: string }>): Promise<"renewed" | "stopped"> {
  const before = tickets.length;
  fireEvent(el, new Event("error"));
  return waitFor(() => {
    if (screen.queryByText(/The recording could not be played/)) return "stopped" as const;
    expect(tickets.length).toBe(before + 1);
    expect(el.getAttribute("src")).toBe(`${BASE}${tickets.at(-1)!.path}`);
    return "renewed" as const;
  });
}

/** Moves the player to `t` seconds as a browser would report it. */
function playTo(el: HTMLMediaElement, t: number) {
  el.currentTime = t;
  fireEvent(el, new Event("timeupdate"));
}

async function open(opts: Parameters<typeof transcriptService>[0] = {}, props: { sourceId?: string; onLocked?: () => void; waitFor?: string; select?: string } = {}) {
  const svc = transcriptService(opts);
  server.use(...svc.handlers);
  const view = render(<TranscriptViewer api={api()} projectId="p1" sourceId={props.sourceId ?? "s1"} {...(props.onLocked ? { onLocked: props.onLocked } : {})} />);
  if (props.select) {
    const picker = (await screen.findByLabelText("Version")) as HTMLSelectElement;
    await waitFor(() => expect([...picker.options].some((o) => o.value === props.select)).toBe(true));
    await userEvent.setup().selectOptions(picker, props.select);
  }
  await screen.findByText(props.waitFor ?? "Hello and welcome.");
  return { svc, view };
}

describe("TranscriptViewer — segments and flags", () => {
  it("lists each segment with its time, language and text (dir=auto)", async () => {
    await open();
    const items = segmentItems();
    expect(items).toHaveLength(3);
    expect(within(items[0]!).getByRole("button", { name: "Play from 0:00" })).toBeTruthy();
    expect(within(items[0]!).getByText("English")).toBeTruthy();
    const arabic = within(items[2]!).getByText("مرحبا بكم");
    expect(arabic.closest("[dir=auto]")).toBeTruthy();
    expect(arabic.closest("[lang]")?.getAttribute("lang")).toBe("ar");
  });

  it("highlights a flagged segment with its flags in words, not by colour alone", async () => {
    await open();
    const items = segmentItems();
    expect(within(items[1]!).getByText(/Possibly invented text over silence/)).toBeTruthy();
    expect(within(items[1]!).getByText(/known to invent over silence/)).toBeTruthy();
    expect(within(items[2]!).getByText(/Repeated text/)).toBeTruthy();
    expect(within(items[0]!).queryByText(/Flagged/)).toBeNull();
    expect(items[1]!.className).toMatch(/flagged/);
  });

  it("an unknown flag gets a safe generic label and its raw name is not shown", async () => {
    await open({ transcripts: { v1: machineTranscript("v1", [{ start: 0, end: 2, lang: "en", text: "Hello and welcome.", flags: ["<img src=x>"] }]) } });
    const item = segmentItems()[0]!;
    expect(item.textContent).toMatch(/Flagged for review: Another check flagged this segment/);
    expect(item.textContent).not.toContain("<img");
    expect(item.querySelector("img")).toBeNull();
  });

  it("a person's edit shows the flags the service stored: unchanged segments keep the machine flags, edited and added ones are not checked (Task 62)", async () => {
    const segments = [
      { ...SEGMENTS[0]!, text: "Hello, and welcome.", flags: null, edit: "edited" as const },
      { ...SEGMENTS[1]!, edit: "unchanged" as const },
      { start: 9, end: 10, lang: "en", text: "A line the person heard.", flags: null, edit: "added" as const },
    ];
    const { svc } = await open({ versions: [...MACHINE_VERSIONS, humanVersion("h0")], transcripts: { h0: storedHumanTranscript("h0", segments) } }, { waitFor: "Hello, and welcome." });
    expect(segmentItems()[1]!.textContent).toMatch(/Flagged for review: Possibly invented text over silence/);
    expect(segmentItems()[1]!.textContent).not.toMatch(/not checked/);
    expect(segmentItems()[0]!.textContent).toMatch(/Edited by a person — not checked/);
    expect(segmentItems()[0]!.textContent).not.toMatch(/Flagged/);
    expect(segmentItems()[2]!.textContent).toMatch(/Added by a person — not checked/);
    expect(screen.getByText(/edited by a person/i, { selector: "p.ao-tx__note" }).textContent).toMatch(/left unchanged show the flags/);
    // No second version is read to work the flags out: they come with the edit.
    expect(svc.log.reads).toEqual(["h0"]);
  });

  it("an edit saved before flags were stored shows every segment as not checked, never as clean (Task 62)", async () => {
    await open({ versions: [...MACHINE_VERSIONS, humanVersion("h0")], transcripts: { h0: humanTranscript("h0") } });
    for (const item of segmentItems()) {
      expect(item.textContent).toMatch(/Not checked/);
      expect(item.textContent).not.toMatch(/Flagged/);
    }
    expect(screen.getByText(/edited by a person/i, { selector: "p.ao-tx__note" }).textContent).toMatch(/before the app recorded/);
  });
});

describe("TranscriptViewer — the player and its media ticket", () => {
  it("asks for a ticket when it opens, plays it, and revokes it when it closes; the address is never shown", async () => {
    const { svc, view } = await open();
    await waitFor(() => expect(svc.log.tickets).toHaveLength(1));
    expect(svc.log.tickets[0]).toMatchObject({ sid: "s1", aid: "m-s1" });
    const el = media()!;
    await waitFor(() => expect(el.getAttribute("src")).toBe(`${BASE}${svc.log.tickets[0]!.path}`));
    expect(el.tagName).toBe("VIDEO");
    expect(el.getAttribute("crossorigin")).toBeNull();
    expect(document.body.textContent).not.toContain(svc.log.tickets[0]!.path.slice(7));
    expect(window.location.href).not.toContain("/media/");
    view.unmount();
    await waitFor(() => expect(svc.log.revoked).toEqual([svc.log.tickets[0]!.path]));
  });

  it("revokes the ticket and asks for a new one when the source changes", async () => {
    const { svc, view } = await open();
    await waitFor(() => expect(svc.log.tickets).toHaveLength(1));
    view.rerender(<TranscriptViewer api={api()} projectId="p1" sourceId="s2" />);
    await waitFor(() => expect(svc.log.tickets).toHaveLength(2));
    expect(svc.log.tickets[1]).toMatchObject({ sid: "s2", aid: "m-s2" });
    await waitFor(() => expect(svc.log.revoked).toContain(svc.log.tickets[0]!.path));
    await waitFor(() => expect(media()!.getAttribute("src")).toBe(`${BASE}${svc.log.tickets[1]!.path}`));
  });

  it("a ticket that ends mid-playback is renewed and playback resumes at the same position", async () => {
    const { svc } = await open();
    await waitFor(() => expect(media()?.getAttribute("src")).toBeTruthy());
    const el = media()!;
    fireEvent(el, new Event("play"));
    playTo(el, 4.25);
    // The ticket ended (idle or revoked): the element's next range read fails.
    fireEvent(el, new Event("error"));
    await waitFor(() => expect(svc.log.tickets).toHaveLength(2));
    await waitFor(() => expect(el.getAttribute("src")).toBe(`${BASE}${svc.log.tickets[1]!.path}`));
    expect(svc.log.revoked).toContain(svc.log.tickets[0]!.path);
    const before = played;
    el.currentTime = 0; // a new source starts at the beginning
    fireEvent(el, new Event("loadedmetadata"));
    expect(el.currentTime).toBe(4.25);
    expect(played).toBe(before + 1);
  });

  it("a paused recording whose ticket ended resumes paused at the same position", async () => {
    const { svc } = await open();
    await waitFor(() => expect(media()?.getAttribute("src")).toBeTruthy());
    const el = media()!;
    playTo(el, 3);
    fireEvent(el, new Event("error"));
    await waitFor(() => expect(svc.log.tickets).toHaveLength(2));
    const before = played;
    fireEvent(el, new Event("loadedmetadata"));
    expect(el.currentTime).toBe(3);
    expect(played).toBe(before);
  });

  // R362 f: a recording never starts by itself. What the researcher does while a ticket is being renewed is kept.
  it("R362 f: playing, the ticket ends, the researcher pauses during the renewal: the renewal lands at the same place, PAUSED, and play() is not called", async () => {
    const { svc } = await open();
    await waitFor(() => expect(media()?.getAttribute("src")).toBeTruthy());
    const el = media()!;
    fireEvent(el, new Event("play"));
    playTo(el, 4.25);
    fireEvent(el, new Event("error"));
    // The researcher presses pause while the new ticket is asked for.
    fireEvent(el, new Event("pause"));
    await waitFor(() => expect(svc.log.tickets).toHaveLength(2));
    await waitFor(() => expect(el.getAttribute("src")).toBe(`${BASE}${svc.log.tickets[1]!.path}`));
    // The browser's own pause as the source changes.
    fireEvent(el, new Event("pause"));
    const before = played;
    el.currentTime = 0;
    fireEvent(el, new Event("loadedmetadata"));
    expect(el.currentTime).toBe(4.25);
    expect(played).toBe(before);
  });

  it("R362 f: paused, the ticket ends, the researcher presses play during the renewal: it plays when the renewal lands", async () => {
    const { svc } = await open();
    await waitFor(() => expect(media()?.getAttribute("src")).toBeTruthy());
    const el = media()!;
    playTo(el, 3);
    fireEvent(el, new Event("error"));
    fireEvent(el, new Event("play"));
    await waitFor(() => expect(svc.log.tickets).toHaveLength(2));
    await waitFor(() => expect(el.getAttribute("src")).toBe(`${BASE}${svc.log.tickets[1]!.path}`));
    const before = played;
    el.currentTime = 0;
    fireEvent(el, new Event("loadedmetadata"));
    expect(el.currentTime).toBe(3);
    expect(played).toBe(before + 1);
  });

  it("R362 f: a seek by the researcher during the renewal keeps the place asked", async () => {
    const { svc } = await open();
    await waitFor(() => expect(media()?.getAttribute("src")).toBeTruthy());
    const el = media()!;
    fireEvent(el, new Event("play"));
    playTo(el, 4.25);
    fireEvent(el, new Event("error"));
    // The researcher drags the element's own position control while the new ticket is asked for.
    el.currentTime = 30;
    fireEvent(el, new Event("seeking"));
    await waitFor(() => expect(svc.log.tickets).toHaveLength(2));
    await waitFor(() => expect(el.getAttribute("src")).toBe(`${BASE}${svc.log.tickets[1]!.path}`));
    const before = played;
    el.currentTime = 0;
    fireEvent(el, new Event("loadedmetadata"));
    expect(el.currentTime).toBe(30);
    expect(played).toBe(before + 1);
  });

  // R371 b: what the researcher does between a renewal's metadata and its seek's landing is what the NEXT renewal resumes with.
  it("R371 b: a pause pressed after the renewal's metadata and before its seek lands holds for the next renewal: play() is not called again", async () => {
    const { svc } = await open();
    await waitFor(() => expect(media()?.getAttribute("src")).toBeTruthy());
    const el = media()!;
    fireEvent(el, new Event("play"));
    playTo(el, 4.25);
    fireEvent(el, new Event("error"));
    await waitFor(() => expect(svc.log.tickets).toHaveLength(2));
    await waitFor(() => expect(el.getAttribute("src")).toBe(`${BASE}${svc.log.tickets[1]!.path}`));
    fireEvent(el, new Event("pause")); // the browser's own, as the source changes
    el.currentTime = 0;
    fireEvent(el, new Event("loadedmetadata"));
    fireEvent(el, new Event("play")); // the player's own play()
    fireEvent(el, new Event("pause")); // the researcher's, before the seek lands
    fireEvent(el, new Event("seeked"));
    expect(el.currentTime).toBe(4.25);
    // The next ticket ends while paused.
    fireEvent(el, new Event("error"));
    await waitFor(() => expect(svc.log.tickets).toHaveLength(3));
    await waitFor(() => expect(el.getAttribute("src")).toBe(`${BASE}${svc.log.tickets[2]!.path}`));
    fireEvent(el, new Event("pause"));
    const before = played;
    el.currentTime = 0;
    fireEvent(el, new Event("loadedmetadata"));
    expect(el.currentTime).toBe(4.25);
    expect(played).toBe(before);
  });

  it("R371 b: the mirror — paused, a play pressed in that window holds for the next renewal: it plays", async () => {
    const { svc } = await open();
    await waitFor(() => expect(media()?.getAttribute("src")).toBeTruthy());
    const el = media()!;
    playTo(el, 3);
    fireEvent(el, new Event("error"));
    await waitFor(() => expect(svc.log.tickets).toHaveLength(2));
    await waitFor(() => expect(el.getAttribute("src")).toBe(`${BASE}${svc.log.tickets[1]!.path}`));
    fireEvent(el, new Event("pause"));
    const first = played;
    el.currentTime = 0;
    fireEvent(el, new Event("loadedmetadata"));
    expect(played).toBe(first); // it lands paused, as it was
    fireEvent(el, new Event("play")); // the researcher's, before the seek lands
    fireEvent(el, new Event("seeked"));
    fireEvent(el, new Event("error"));
    await waitFor(() => expect(svc.log.tickets).toHaveLength(3));
    await waitFor(() => expect(el.getAttribute("src")).toBe(`${BASE}${svc.log.tickets[2]!.path}`));
    fireEvent(el, new Event("pause"));
    const before = played;
    el.currentTime = 0;
    fireEvent(el, new Event("loadedmetadata"));
    expect(el.currentTime).toBe(3);
    expect(played).toBe(before + 1);
  });

  it("R371 c: a seek made while playing, whose own read meets the expired ticket, resumes at the place asked", async () => {
    const { svc } = await open();
    await waitFor(() => expect(media()?.getAttribute("src")).toBeTruthy());
    const el = media()!;
    fireEvent(el, new Event("play"));
    playTo(el, 4.25);
    // The researcher seeks to 30; the seek's range read fails: the ticket had ended.
    el.currentTime = 30;
    fireEvent(el, new Event("seeking"));
    fireEvent(el, new Event("error"));
    await waitFor(() => expect(svc.log.tickets).toHaveLength(2));
    await waitFor(() => expect(el.getAttribute("src")).toBe(`${BASE}${svc.log.tickets[1]!.path}`));
    fireEvent(el, new Event("pause"));
    const before = played;
    el.currentTime = 0;
    fireEvent(el, new Event("loadedmetadata"));
    expect(el.currentTime).toBe(30);
    expect(played).toBe(before + 1);
  });

  it("a project locked during playback: renewal is refused, the transcript is hidden, and Try again brings it back after unlocking", async () => {
    const onLocked = vi.fn();
    const { svc } = await open({}, { onLocked });
    await waitFor(() => expect(media()?.getAttribute("src")).toBeTruthy());
    server.use(http.post(url("/projects/:id/sources/:sid/assets/:aid/media-ticket"), () => serviceErrorBody(423, "PROJECT_LOCKED", "This project is locked.")));
    fireEvent(media()!, new Event("error"));
    expect(await screen.findByText(/This project is locked, so its transcript and recording are not shown/)).toBeTruthy();
    expect(onLocked).toHaveBeenCalled();
    expect(svc.log.tickets).toHaveLength(1);
    expect(screen.queryByText("Hello and welcome.")).toBeNull();
    expect(media()).toBeNull();
    // Unlocked elsewhere: Try again reads everything again and plays with a new ticket.
    server.use(...svc.handlers);
    await userEvent.setup().click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Hello and welcome.")).toBeTruthy();
    await waitFor(() => expect(svc.log.tickets).toHaveLength(2));
  });

  it("a save refused because the project was locked keeps the edits for after unlocking", async () => {
    const { svc } = await open();
    const user = userEvent.setup();
    await user.click(within(segmentItems()[0]!).getByRole("button", { name: "Edit segment at 0:00" }));
    await user.type(screen.getByLabelText("Text of the segment at 0:00"), " Again.");
    server.use(http.post(url("/projects/:id/sources/:sid/transcripts"), () => serviceErrorBody(423, "PROJECT_LOCKED", "This project is locked.")));
    await user.click(screen.getByRole("button", { name: "Save edits as a new version" }));
    expect(await screen.findByText(/This project is locked/)).toBeTruthy();
    expect(screen.getByText(/edits that are not saved are kept here/)).toBeTruthy();
    server.use(...svc.handlers);
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(((await screen.findByLabelText("Text of the segment at 0:00")) as HTMLTextAreaElement).value).toBe("Hello and welcome. Again.");
  });

  it("the library closed: the recording stops with the service's reason", async () => {
    await open();
    await waitFor(() => expect(media()?.getAttribute("src")).toBeTruthy());
    server.use(http.post(url("/projects/:id/sources/:sid/assets/:aid/media-ticket"), () => serviceErrorBody(409, "LIBRARY_OFFLINE", "No library is open.")));
    fireEvent(media()!, new Event("error"));
    expect(await screen.findByText(/The recording stopped and could not be started again/)).toBeTruthy();
  });

  it("a recording that keeps failing at the same place is renewed at most twice, then says so and offers Try again (review I1)", async () => {
    const { svc } = await open();
    await waitFor(() => expect(media()?.getAttribute("src")).toBeTruthy());
    const el = media()!;
    fireEvent(el, new Event("play"));
    playTo(el, 4);
    // The reviewer's probe: each renewed ticket loads (metadata and first data) and fails again at the same place.
    for (let cycle = 0; cycle < 6; cycle++) {
      fireEvent(el, new Event("error"));
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
      fireEvent(el, new Event("loadedmetadata"));
      fireEvent(el, new Event("loadeddata"));
      playTo(el, 4.5);
    }
    expect(await screen.findByText(/The recording could not be played/)).toBeTruthy();
    expect(svc.log.tickets).toHaveLength(3);
    // Every ticket asked for is revoked once it is replaced or given up.
    await waitFor(() => expect([...svc.log.revoked].sort()).toEqual(svc.log.tickets.map((t) => t.path).sort()));
    expect(el.getAttribute("src")).toBeNull();
    // The researcher chooses to try again: a new ticket, resumed where it stopped.
    await userEvent.setup().click(screen.getByRole("button", { name: "Try the recording again" }));
    await waitFor(() => expect(svc.log.tickets).toHaveLength(4));
    await waitFor(() => expect(el.getAttribute("src")).toBe(`${BASE}${svc.log.tickets[3]!.path}`));
    fireEvent(el, new Event("loadedmetadata"));
    expect(el.currentTime).toBe(4.5);
    expect(screen.queryByText(/The recording could not be played/)).toBeNull();
  });

  it("a recording damaged at the resume point: the browser's reset to 0 is ignored, every resume is at the kept position, and it ends in the plain message (review I1b, M13)", async () => {
    const { svc } = await open();
    await waitFor(() => expect(media()?.getAttribute("src")).toBeTruthy());
    const el = media()!;
    const list = layOut();
    fireEvent(el, new Event("play"));
    playTo(el, 6);
    await waitFor(() => expect(list.scrollTop).toBe(150));
    const renewed = async (n: number) => {
      await waitFor(() => expect(svc.log.tickets).toHaveLength(n));
      await waitFor(() => expect(el.getAttribute("src")).toBe(`${BASE}${svc.log.tickets[n - 1]!.path}`));
    };
    // The first failure at 6 s: a new ticket; the browser reports 0 as the new source loads.
    fireEvent(el, new Event("error"));
    await renewed(2);
    browserReset(el);
    // That 0 is not taken as the position: segment 1 is not marked and the list does not jump (M13).
    expect(segmentItems()[0]!.getAttribute("aria-current")).toBeNull();
    expect(segmentItems()[2]!.getAttribute("aria-current")).toBe("true");
    expect(list.scrollTop).toBe(150);
    // Damaged right at the resume point: it fails again before the resume seek.
    fireEvent(el, new Event("error"));
    await renewed(3);
    browserReset(el);
    fireEvent(el, new Event("loadedmetadata"));
    expect(el.currentTime).toBe(6);
    fireEvent(el, new Event("seeked"));
    // Playback runs on a little, reaches the damage again: the third failure there ends it.
    playTo(el, 6.4);
    fireEvent(el, new Event("error"));
    expect(screen.getByText(/The recording could not be played/)).toBeTruthy();
    expect(svc.log.tickets).toHaveLength(3);
    // The first segment was never marked as playing and the list never jumped to the top.
    expect(segmentItems()[0]!.getAttribute("aria-current")).toBeNull();
    expect(list.scrollTop).toBe(150);
  });

  it("a failure at the same place counts against the limit however much was played elsewhere in between (review I1b)", async () => {
    const { svc } = await open();
    await waitFor(() => expect(media()?.getAttribute("src")).toBeTruthy());
    const el = media()!;
    for (let cycle = 0; cycle < 5 && !screen.queryByText(/The recording could not be played/); cycle++) {
      playTo(el, 40);
      const before = svc.log.tickets.length;
      fireEvent(el, new Event("error"));
      if (screen.queryByText(/The recording could not be played/)) break;
      await waitFor(() => expect(svc.log.tickets.length).toBe(before + 1));
      await waitFor(() => expect(el.getAttribute("src")).toBe(`${BASE}${svc.log.tickets.at(-1)!.path}`));
      browserReset(el);
      fireEvent(el, new Event("loadedmetadata"));
      fireEvent(el, new Event("seeked"));
      // A long stretch played well past the damage, then the researcher goes back to it.
      playTo(el, 41);
      playTo(el, 90);
    }
    expect(screen.getByText(/The recording could not be played/)).toBeTruthy();
    expect(svc.log.tickets).toHaveLength(3);
  });

  it("Try the recording again resumes at the kept position, not at the 0 the browser reports after giving up (review I1b)", async () => {
    const { svc } = await open();
    await waitFor(() => expect(media()?.getAttribute("src")).toBeTruthy());
    const el = media()!;
    playTo(el, 40);
    for (let i = 0; i < 3; i++) {
      const before = svc.log.tickets.length;
      fireEvent(el, new Event("error"));
      if (i < 2) {
        await waitFor(() => expect(svc.log.tickets.length).toBe(before + 1));
        await waitFor(() => expect(el.getAttribute("src")).toBe(`${BASE}${svc.log.tickets.at(-1)!.path}`));
        browserReset(el);
      }
    }
    expect(await screen.findByText(/The recording could not be played/)).toBeTruthy();
    // Giving up empties the element: the browser reports 0 again.
    browserReset(el);
    await userEvent.setup().click(screen.getByRole("button", { name: "Try the recording again" }));
    await waitFor(() => expect(svc.log.tickets).toHaveLength(4));
    await waitFor(() => expect(el.getAttribute("src")).toBe(`${BASE}${svc.log.tickets[3]!.path}`));
    browserReset(el);
    fireEvent(el, new Event("loadedmetadata"));
    expect(el.currentTime).toBe(40);
  });

  it("a recording that plays on after a renewal still gets renewals later", async () => {
    const { svc } = await open();
    await waitFor(() => expect(media()?.getAttribute("src")).toBeTruthy());
    const el = media()!;
    for (let cycle = 0; cycle < 4; cycle++) {
      const at = 10 + cycle * 60;
      playTo(el, at);
      fireEvent(el, new Event("error"));
      await waitFor(() => expect(svc.log.tickets).toHaveLength(cycle + 2));
      await waitFor(() => expect(el.getAttribute("src")).toBe(`${BASE}${svc.log.tickets[cycle + 1]!.path}`));
      browserReset(el);
      fireEvent(el, new Event("loadedmetadata"));
      expect(el.currentTime).toBe(at);
      fireEvent(el, new Event("seeked"));
      // Real progress: the position moves well past where it failed.
      playTo(el, at + 30);
    }
    expect(svc.log.tickets).toHaveLength(5);
    expect(screen.queryByText(/The recording could not be played/)).toBeNull();
  });

  it("a resume seek that never lands: once the element is playing again its time is taken, so the playing segment follows (FR-259)", async () => {
    const { svc } = await open();
    await waitFor(() => expect(media()?.getAttribute("src")).toBeTruthy());
    const el = media()!;
    fireEvent(el, new Event("play"));
    playTo(el, 1);
    fireEvent(el, new Event("error"));
    await waitFor(() => expect(svc.log.tickets).toHaveLength(2));
    await waitFor(() => expect(el.getAttribute("src")).toBe(`${BASE}${svc.log.tickets[1]!.path}`));
    browserReset(el);
    fireEvent(el, new Event("loadedmetadata"));
    expect(el.currentTime).toBe(1);
    // No `seeked` ever comes, and the element plays on from elsewhere.
    fireEvent(el, new Event("playing"));
    playTo(el, 5.2);
    playTo(el, 6);
    expect(segmentItems()[2]!.getAttribute("aria-current")).toBe("true");
    expect(segmentItems()[0]!.getAttribute("aria-current")).toBeNull();
  });

  it("three ticket expiries after long pauses near one spot are renewals, never 'may be damaged' (FR-260)", async () => {
    const realNow = Date.now.bind(Date);
    let skipped = 0;
    vi.spyOn(Date, "now").mockImplementation(() => realNow() + skipped);
    const { svc } = await open();
    await waitFor(() => expect(media()?.getAttribute("src")).toBeTruthy());
    const el = media()!;
    for (const [i, at] of [50, 50.8, 51.5, 50.2].entries()) {
      playTo(el, at);
      // Paused here longer than a ticket lives without reads: the ticket ended on its own.
      skipped += MEDIA_TICKET_IDLE_MS + 60_000;
      fireEvent(el, new Event("error"));
      await waitFor(() => expect(svc.log.tickets).toHaveLength(i + 2));
      await waitFor(() => expect(el.getAttribute("src")).toBe(`${BASE}${svc.log.tickets[i + 1]!.path}`));
      browserReset(el);
      fireEvent(el, new Event("loadedmetadata"));
      expect(el.currentTime).toBe(at);
      fireEvent(el, new Event("seeked"));
    }
    expect(screen.queryByText(/The recording could not be played/)).toBeNull();
    expect(svc.log.tickets).toHaveLength(5);
  });

  it("after a long pause the researcher presses play (or seeks) and only then the expired ticket fails: a renewal, never 'may be damaged'; a young ticket's failure still counts (FR-260, R467 I1)", async () => {
    const realNow = Date.now.bind(Date);
    let skipped = 0;
    vi.spyOn(Date, "now").mockImplementation(() => realNow() + skipped);
    const { svc } = await open();
    await waitFor(() => expect(media()?.getAttribute("src")).toBeTruthy());
    const el = media()!;
    // The reviewer's probe: pause, 11 minutes, play (or a seek), then the element's read fails.
    for (const [i, at] of [50, 50.8, 51.5].entries()) {
      playTo(el, at);
      fireEvent(el, new Event("pause"));
      skipped += MEDIA_TICKET_IDLE_MS + 60_000;
      if (i === 1) {
        el.currentTime = at;
        fireEvent(el, new Event("seeking"));
      } else fireEvent(el, new Event("play"));
      fireEvent(el, new Event("error"));
      await waitFor(() => expect(svc.log.tickets).toHaveLength(i + 2));
      await waitFor(() => expect(el.getAttribute("src")).toBe(`${BASE}${svc.log.tickets[i + 1]!.path}`));
      browserReset(el);
      fireEvent(el, new Event("loadedmetadata"));
      expect(el.currentTime).toBe(at);
      fireEvent(el, new Event("seeked"));
    }
    expect(screen.queryByText(/The recording could not be played/)).toBeNull();
    // A ticket that fails while young counts: it cannot renew for ever. Each failure is followed to
    // where the player rests: a new ticket in the element, or the alert.
    let cycles = 0;
    while (cycles < 4 && !screen.queryByText(/The recording could not be played/)) {
      cycles++;
      const outcome = await failAndRest(el, svc.log.tickets);
      if (outcome === "stopped") break;
      browserReset(el);
      fireEvent(el, new Event("loadedmetadata"));
      fireEvent(el, new Event("seeked"));
      playTo(el, 51.6);
    }
    expect(screen.getByText(/The recording could not be played/)).toBeTruthy();
    // Four tickets for the three pauses, one renewal of a young ticket, then it stops at the second.
    expect(cycles).toBe(2);
    expect(svc.log.tickets).toHaveLength(5);
  });

  it("a ticket answer whose idle end is far shorter than the shared ten minutes cannot make every failure an expiry: the player still stops after its strikes (FR-260, R481 c)", async () => {
    const realNow = Date.now.bind(Date);
    let skipped = 0;
    vi.spyOn(Date, "now").mockImplementation(() => realNow() + skipped);
    // The reviewer's probe B: every ticket's idle end is 1 s after its issue.
    const { svc } = await open({ ticketIdleExpiresAt: "2026-11-11T10:00:01.000Z" });
    await waitFor(() => expect(media()?.getAttribute("src")).toBeTruthy());
    const el = media()!;
    fireEvent(el, new Event("play"));
    playTo(el, 50);
    let cycles = 0;
    while (cycles < 12) {
      cycles++;
      // Failures 2 s apart, at one place: older than the answer's 1 s, younger than MEDIA_TICKET_IDLE_MS.
      skipped += 2_000;
      const outcome = await failAndRest(el, svc.log.tickets);
      if (outcome === "stopped") break;
      browserReset(el);
      fireEvent(el, new Event("loadedmetadata"));
      fireEvent(el, new Event("seeked"));
    }
    expect(screen.getByRole("alert").textContent).toMatch(/^The recording could not be played: it stopped at the same place again\. Its file may be damaged/);
    // The lifetime is taken as MEDIA_TICKET_IDLE_MS: two young failures renew (MAX_RENEWALS_WITHOUT_PROGRESS), the third stops.
    expect(cycles).toBe(3);
    expect(svc.log.tickets).toHaveLength(3);
  });

  it("a recording whose file the service found changed outside the app says so at once, never 'may be damaged' after retries (FR-218, FR-219)", async () => {
    const { svc } = await open();
    await waitFor(() => expect(media()?.getAttribute("src")).toBeTruthy());
    const el = media()!;
    fireEvent(el, new Event("play"));
    playTo(el, 4);
    // The stream was cut where the service found the file changed.
    svc.state.fileChanged = true;
    fireEvent(el, new Event("error"));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(MEDIA_FILE_CHANGED_SENTENCE);
    // R462 a: the ruled sentence, word for word.
    expect(MEDIA_FILE_CHANGED_SENTENCE).toBe("The recording stopped: its file is no longer as the app stored it — it was changed outside the app, or it is damaged — so it cannot be played from here. Check the verification report.");
    expect(alert.textContent).not.toMatch(/may be damaged|\//);
    // No new ticket was asked for, and the ended one was let go.
    expect(svc.log.tickets).toHaveLength(1);
    expect(svc.log.revoked).toEqual([svc.log.tickets[0]!.path]);
    expect(el.getAttribute("src")).toBeNull();
    // R467 M5: a retry cannot help, so none is offered: the sentence and the controls agree.
    expect(screen.queryByRole("button", { name: "Try the recording again" })).toBeNull();
  });

  it("a recording whose raw data the app destroyed while it played says what the app says of a destroyed recording, not 'changed outside the app', and offers no Try again (R467 M3)", async () => {
    const { svc } = await open();
    await waitFor(() => expect(media()?.getAttribute("src")).toBeTruthy());
    const el = media()!;
    fireEvent(el, new Event("play"));
    playTo(el, 4);
    svc.state.fileDestroyed = true;
    fireEvent(el, new Event("error"));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(NO_RECORDING_SENTENCE);
    expect(NO_RECORDING_SENTENCE).toBe("This source has no recording to play. Its transcript is shown below.");
    expect(svc.log.tickets).toHaveLength(1);
    expect(el.getAttribute("src")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try the recording again" })).toBeNull();
  });

  it("a revoke that never answers is waited for no longer than REVOKE_WAIT_MS; then the player renews as if no code came, never 'Reconnecting' for ever (R467 M4)", async () => {
    const realSetTimeout = globalThis.setTimeout;
    const limits: Array<() => void> = [];
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
      if (ms === REVOKE_WAIT_MS) {
        limits.push(fn);
        return 0 as unknown as ReturnType<typeof setTimeout>;
      }
      return realSetTimeout(fn, ms, ...(rest as []));
    }) as typeof setTimeout);
    const { svc } = await open();
    let hang = true;
    server.use(http.post(url("/media-tickets/revoke"), async () => (hang ? new Promise<Response>(() => {}) : HttpResponse.json({ revoked: true }))));
    await waitFor(() => expect(media()?.getAttribute("src")).toBeTruthy());
    const el = media()!;
    fireEvent(el, new Event("play"));
    playTo(el, 4);
    fireEvent(el, new Event("error"));
    expect(await screen.findByText("Reconnecting the recording…")).toBeTruthy();
    await waitFor(() => expect(limits).toHaveLength(1));
    expect(svc.log.tickets).toHaveLength(1);
    hang = false;
    act(() => limits[0]!());
    await waitFor(() => expect(svc.log.tickets).toHaveLength(2));
    await waitFor(() => expect(el.getAttribute("src")).toBe(`${BASE}${svc.log.tickets[1]!.path}`));
    // R716 M1: the words stay until the new load is ready.
    expect(screen.getByText("Reconnecting the recording…")).toBeTruthy();
    fireEvent(el, new Event("loadedmetadata"));
    expect(screen.queryByText("Reconnecting the recording…")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("too many recordings open at once is said in one plain sentence (review M3)", async () => {
    const svc = transcriptService();
    server.use(http.post(url("/projects/:id/sources/:sid/assets/:aid/media-ticket"), () => serviceErrorBody(429, "RATE_LIMITED", "Too many recordings are open at once. Close one, then try again.")), ...svc.handlers);
    render(<TranscriptViewer api={api()} projectId="p1" sourceId="s1" />);
    const msg = await screen.findByText(/recording could not be opened/);
    expect(msg.textContent).toBe("The recording could not be opened: too many recordings are open at once. Close another recording, then choose Try the recording again.");
  });

  it("a source with no recording still shows its transcript and asks for no ticket", async () => {
    const { svc } = await open({ media: "none" });
    expect(screen.getByText(/no recording to play/i)).toBeTruthy();
    expect(media()).toBeNull();
    expect(svc.log.tickets).toHaveLength(0);
    expect(segmentItems()).toHaveLength(3);
  });

  it("a recording known only by its kind (no recorded type) still plays; a destroyed one is not offered (review M8)", async () => {
    const svc = transcriptService();
    let destroyed = false;
    server.use(
      http.get(url("/projects/:id/sources/:sid"), () => {
        const f = sourceFile("s1");
        const rec = f.assets[0]! as Record<string, unknown>;
        delete rec.mime;
        if (destroyed) rec.status = "destroyed";
        return HttpResponse.json(f);
      }),
      ...svc.handlers,
    );
    const view = render(<TranscriptViewer api={api()} projectId="p1" sourceId="s1" />);
    await screen.findByText("Hello and welcome.");
    await waitFor(() => expect(media()?.tagName).toBe("VIDEO"));
    await waitFor(() => expect(svc.log.tickets).toHaveLength(1));
    view.unmount();
    destroyed = true;
    render(<TranscriptViewer api={api()} projectId="p1" sourceId="s1" />);
    expect(await screen.findByText(/no recording to play/i)).toBeTruthy();
    expect(media()).toBeNull();
  });

  it("an audio recording plays in an audio element", async () => {
    await open({ media: "audio" });
    await waitFor(() => expect(media()?.tagName).toBe("AUDIO"));
  });
});

/**
 * FR-782: a load that neither becomes ready nor fails (WebKit's loader in round 18: `loadstart`, one `progress`,
 * `stalled`, then nothing) has a time limit, counted from its last sign of life; when it passes, the load is treated
 * as an error of that attempt. The limit is the app's own for "no answer in time" from the service on this machine.
 */
describe("TranscriptViewer — a load that only stalls (FR-782)", () => {
  const LIMIT = FIRST_READ_TIMEOUT_MS;
  afterEach(() => void vi.useRealTimers());
  /**
   * Opens the viewer with real timers (the testing library's own waits need them), holding the first ticket's answer;
   * then the clock is faked and the ticket let through, so the first load's limit runs on the fake clock.
   */
  const openFaked = async () => {
    const svc = transcriptService();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    onTestFinished(() => release());
    server.use(
      http.post(url("/projects/:id/sources/:sid/assets/:aid/media-ticket"), async () => {
        await gate;
      }),
      ...svc.handlers,
    );
    const view = render(<TranscriptViewer api={api()} projectId="p1" sourceId="s1" />);
    await screen.findByText("Hello and welcome.");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    release();
    return { svc, view };
  };
  const note = () => document.querySelector<HTMLElement>(".ao-tx__player-note")!;
  /** What the Recording region shows the person in words: the alert with its button, a status line, or nothing. */
  const shown = (): "given up" | "words" | "nothing" => {
    if (within(note()).queryByRole("alert") && within(note()).queryByRole("button", { name: "Try the recording again" })) return "given up";
    if (within(note()).queryByRole("status")) return "words";
    return "nothing";
  };
  const OPENING = "Opening the recording…";
  const RECONNECTING = "Reconnecting the recording…";
  /** The player's status words, if it shows any. */
  const words = () => within(note()).queryByRole("status")?.textContent ?? null;
  /** What WebKit's loader reported for the load after "Try the recording again" in round 18, and then nothing more. */
  const stall = (el: HTMLMediaElement) => {
    fireEvent(el, new Event("loadstart"));
    fireEvent(el, new Event("progress"));
    fireEvent(el, new Event("stalled"));
  };
  /**
   * Waits for `check` to pass without moving the fake clock (vitest's own waitFor advances it while fake timers are on,
   * which would move each limit): it lets the service's answers and React's work run between tries.
   */
  const until = async (check: () => void, tries = 500) => {
    for (let i = 0; ; i++) {
      try {
        check();
        return;
      } catch (err) {
        if (i >= tries) throw err;
      }
      await act(async () => void (await new Promise((r) => setImmediate(r))));
    }
  };
  const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  /** The `n`-th ticket was asked for and is in the element. */
  const loaded = async (svc: ReturnType<typeof transcriptService>, n: number) => {
    await until(() => expect(svc.log.tickets).toHaveLength(n));
    await until(() => expect(media()!.getAttribute("src")).toBe(`${BASE}${svc.log.tickets[n - 1]!.path}`));
  };
  /**
   * Each of `count` loads only stalls: until its limit nothing is decided and the person sees words or the load is
   * still within its limit; at the limit it fails like an error. The third failure in a row gives up with the alert.
   * Returns what was shown once each limit had passed.
   */
  const stallThrough = async (svc: ReturnType<typeof transcriptService>, first: number, count: number) => {
    const after: string[] = [];
    for (let i = 0; i < count; i++) {
      const n = first + i;
      // R716 M1: the attempt's own words stay on screen until the load is ready: "Opening…" for the first load (and
      // after "Try the recording again"), "Reconnecting…" for a renewal.
      const said = i === 0 ? OPENING : RECONNECTING;
      await loaded(svc, n);
      expect(words()).toBe(said);
      stall(media()!);
      expect(words()).toBe(said);
      await advance(LIMIT - 1);
      expect(svc.log.tickets).toHaveLength(n);
      expect(words()).toBe(said);
      await advance(1);
      if (i < count - 1) await until(() => expect(svc.log.tickets).toHaveLength(n + 1));
      else await until(() => expect(shown()).not.toBe("nothing"));
      after.push(shown());
    }
    return after;
  };

  it("a first load that fires nothing more after it stalls fails at the limit: renewed twice like an error, then the alert and its button", async () => {
    const { svc } = await openFaked();
    const after = await stallThrough(svc, 1, 3);
    expect(after.at(-1)).toBe("given up");
    expect(within(note()).getByRole("alert").textContent).toMatch(/^The recording could not be played: it stopped at the same place again\./);
    expect(svc.log.tickets).toHaveLength(3);
    expect(media()!.getAttribute("src")).toBeNull();
    await until(() => expect([...svc.log.revoked].sort()).toEqual(svc.log.tickets.map((t) => t.path).sort()));
  });

  it("after “Try the recording again” a load that only stalls is never a dead end: at every step words or the alert are shown, and the alert and its button come back by themselves", async () => {
    const { svc } = await openFaked();
    await loaded(svc, 1);
    const el = media()!;
    // Given up the first time by errors (as Chromium reports them).
    for (let n = 1; n <= 3; n++) {
      fireEvent(el, new Event("error"));
      if (n < 3) await loaded(svc, n + 1);
    }
    await until(() => expect(shown()).toBe("given up"));
    fireEvent.click(within(note()).getByRole("button", { name: "Try the recording again" }));
    // The round-18 dead end: every load after the press only stalls. Each passes its limit and counts as a failure.
    const after = await stallThrough(svc, 4, 3);
    expect(after.at(-1)).toBe("given up");
    expect(svc.log.tickets).toHaveLength(6);
    // And it is no dead end after the second press either.
    fireEvent.click(within(note()).getByRole("button", { name: "Try the recording again" }));
    expect((await stallThrough(svc, 7, 3)).at(-1)).toBe("given up");
    // Long after, it still rests there: the button is in the region and nothing else was asked for.
    await advance(10 * LIMIT);
    expect(shown()).toBe("given up");
    expect(svc.log.tickets).toHaveLength(9);
  });

  it("a slow load that keeps showing signs of life is not cut: the limit runs from the last `progress` or growth of what is buffered", async () => {
    const { svc } = await openFaked();
    await loaded(svc, 1);
    const el = media()!;
    fireEvent(el, new Event("loadstart"));
    // A large recording from a slow disk: a `progress` now and then, each within the limit, for five limits in all.
    for (let i = 0; i < 6; i++) {
      await advance(LIMIT - 1_000);
      fireEvent(el, new Event("progress"));
    }
    expect(svc.log.tickets).toHaveLength(1);
    expect(words()).toBe(OPENING);
    // Then only what is buffered grows, with no event: still alive at each limit.
    let end = 0;
    Object.defineProperty(el, "buffered", { configurable: true, get: () => ({ length: end > 0 ? 1 : 0, start: () => 0, end: () => end }) });
    for (let i = 0; i < 3; i++) {
      end += 0.5;
      await advance(LIMIT);
      expect(svc.log.tickets).toHaveLength(1);
    }
    // Nothing more grows: one limit later it is treated as failed and renewed.
    await advance(LIMIT - 1);
    expect(svc.log.tickets).toHaveLength(1);
    await advance(1);
    await loaded(svc, 2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a load that fires `progress` with more buffered and then nothing is given up exactly the limit after that `progress`, not a limit later", async () => {
    const { svc } = await openFaked();
    await loaded(svc, 1);
    const el = media()!;
    let end = 0;
    Object.defineProperty(el, "buffered", { configurable: true, get: () => ({ length: end > 0 ? 1 : 0, start: () => 0, end: () => end }) });
    fireEvent(el, new Event("loadstart"));
    await advance(5_000);
    end = 0.5;
    fireEvent(el, new Event("progress"));
    fireEvent(el, new Event("stalled"));
    await advance(LIMIT - 1);
    expect(svc.log.tickets).toHaveLength(1);
    await advance(1);
    await loaded(svc, 2);
    expect(words()).toBe(RECONNECTING);
  });

  it.each(["loadedmetadata", "loadeddata", "canplay"])("a load that becomes ready (%s) just before the limit is not cut, and its limit is cleared", async (ready) => {
    const { svc } = await openFaked();
    await loaded(svc, 1);
    const el = media()!;
    stall(el);
    await advance(LIMIT - 1);
    expect(words()).toBe(OPENING);
    const running = vi.getTimerCount();
    fireEvent(el, new Event(ready));
    expect(vi.getTimerCount()).toBe(running - 1);
    // Ready: the words go, as they did when the ticket came; only the element's own controls are left.
    expect(shown()).toBe("nothing");
    await advance(10 * LIMIT);
    expect(svc.log.tickets).toHaveLength(1);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(media()!.getAttribute("src")).toBe(`${BASE}${svc.log.tickets[0]!.path}`);
  });

  it("a change of source while the limit runs: the old limit changes nothing; the new recording's load has its own", async () => {
    const { svc, view } = await openFaked();
    await loaded(svc, 1);
    stall(media()!);
    await advance(LIMIT / 2);
    view.rerender(<TranscriptViewer api={api()} projectId="p1" sourceId="s2" />);
    await loaded(svc, 2);
    expect(svc.log.tickets[1]).toMatchObject({ sid: "s2" });
    stall(media()!);
    // The first source's limit would have passed here.
    await advance(LIMIT / 2);
    expect(svc.log.tickets).toHaveLength(2);
    expect(media()!.getAttribute("src")).toBe(`${BASE}${svc.log.tickets[1]!.path}`);
    expect(screen.queryByRole("alert")).toBeNull();
    // The second source's own limit, from its own last sign of life.
    await advance(LIMIT / 2 - 1);
    expect(svc.log.tickets).toHaveLength(2);
    await advance(1);
    await loaded(svc, 3);
    expect(svc.log.tickets[2]).toMatchObject({ sid: "s2" });
  });

  it("closing the player while the limit runs leaves no timer and changes nothing", async () => {
    const { svc, view } = await openFaked();
    await loaded(svc, 1);
    stall(media()!);
    await advance(LIMIT);
    await loaded(svc, 2);
    stall(media()!);
    await advance(LIMIT / 2);
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
    await advance(10 * LIMIT);
    expect(svc.log.tickets).toHaveLength(2);
    await until(() => expect([...svc.log.revoked].sort()).toEqual(svc.log.tickets.map((t) => t.path).sort()));
  });

  it("the given-up sentence is a tab stop only while it scrolls in its paragraph, so a keyboard can scroll it (FR-782, Minor 1 of round 18; R716 M3)", async () => {
    // jsdom has no layout and no ResizeObserver: the sentence's two heights and the observer are the test's.
    let overflow = false;
    const observed: Array<() => void> = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private fn: () => void) {}
        observe() {
          observed.push(this.fn);
        }
        disconnect() {}
        unobserve() {}
      },
    );
    onTestFinished(() => void vi.unstubAllGlobals());
    const proto = HTMLParagraphElement.prototype;
    Object.defineProperty(proto, "scrollHeight", { configurable: true, get: () => (overflow ? 120 : 40) });
    Object.defineProperty(proto, "clientHeight", { configurable: true, get: () => 40 });
    onTestFinished(() => {
      delete (proto as unknown as Record<string, unknown>).scrollHeight;
      delete (proto as unknown as Record<string, unknown>).clientHeight;
    });
    const { svc } = await openFaked();
    expect((await stallThrough(svc, 1, 3)).at(-1)).toBe("given up");
    const sentence = within(note()).getByRole("alert");
    // It fits: no extra stop before the button.
    expect(sentence.hasAttribute("tabindex")).toBe(false);
    // The window narrows or the text grows: it scrolls, and takes focus.
    overflow = true;
    act(() => observed.forEach((f) => f()));
    expect(sentence.tabIndex).toBe(0);
    overflow = false;
    act(() => observed.forEach((f) => f()));
    expect(sentence.hasAttribute("tabindex")).toBe(false);
  });

  it("R716 M2: a load whose element has its metadata when the limit passes, with no ready event seen, is ready: not cut, and its words go", async () => {
    const { svc } = await openFaked();
    await loaded(svc, 1);
    const el = media()!;
    stall(el);
    Object.defineProperty(el, "readyState", { configurable: true, get: () => 1 });
    await advance(LIMIT);
    await advance(10 * LIMIT);
    expect(svc.log.tickets).toHaveLength(1);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(shown()).toBe("nothing");
    expect(el.getAttribute("src")).toBe(`${BASE}${svc.log.tickets[0]!.path}`);
  });

  /**
   * R716 I1: the ticket request has the app's limit too. Each request is kept (to read its signal); while `hold` is
   * true it gets no answer at all, as a request in WebKit was seen never to settle (FR-750), until it is cancelled.
   * Held answers are let go when the test ends. The clock is faked before the viewer opens, so the first request's limit is on it too.
   */
  const openHeld = async () => {
    const svc = transcriptService();
    const asked: Request[] = [];
    const state = { hold: true };
    let letGo!: () => void;
    const ended = new Promise<void>((r) => (letGo = r));
    onTestFinished(() => letGo());
    server.use(
      http.post(url("/projects/:id/sources/:sid/assets/:aid/media-ticket"), async ({ request }) => {
        asked.push(request);
        if (!state.hold) return;
        // A browser settles a cancelled request at once (as a failure); the mock does the same.
        await Promise.race([ended, new Promise((r) => request.signal.addEventListener("abort", r, { once: true }))]);
        if (request.signal.aborted) return HttpResponse.error();
      }),
      ...svc.handlers,
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const view = render(<TranscriptViewer api={api()} projectId="p1" sourceId="s1" />);
    await until(() => expect(screen.getByText("Hello and welcome.")).toBeTruthy());
    await until(() => expect(asked).toHaveLength(1));
    return { svc, view, asked, state };
  };
  const NO_ANSWER_OPENING = "The recording could not be opened. The library service did not answer in time.";

  it("R716 I1: a ticket request that never answers is given up at the limit: the alert in its own words and its button, the request cancelled; the same after “Try the recording again”", async () => {
    const { svc, asked } = await openHeld();
    expect(words()).toBe(OPENING);
    await advance(LIMIT - 1);
    expect(words()).toBe(OPENING);
    expect(asked[0]!.signal.aborted).toBe(false);
    await advance(1);
    await until(() => expect(shown()).toBe("given up"));
    expect(within(note()).getByRole("alert").textContent).toBe(NO_ANSWER_OPENING);
    expect(asked[0]!.signal.aborted).toBe(true);
    expect(svc.log.tickets).toHaveLength(0);
    // Tried again: that request gets no answer either, and it ends the same way, by itself.
    fireEvent.click(within(note()).getByRole("button", { name: "Try the recording again" }));
    await until(() => expect(asked).toHaveLength(2));
    expect(words()).toBe(OPENING);
    await advance(LIMIT);
    await until(() => expect(shown()).toBe("given up"));
    expect(within(note()).getByRole("alert").textContent).toBe(NO_ANSWER_OPENING);
    expect(asked[1]!.signal.aborted).toBe(true);
  });

  it("R716 I1: a renewal whose ticket request never answers stops at the limit with the alert and its button", async () => {
    const { svc, asked, state } = await openHeld();
    // The first ticket answers; the element loads; then the ticket ends and its renewal is never answered.
    state.hold = false;
    await advance(LIMIT);
    await until(() => expect(shown()).toBe("given up"));
    fireEvent.click(within(note()).getByRole("button", { name: "Try the recording again" }));
    await loaded(svc, 1);
    fireEvent(media()!, new Event("loadedmetadata"));
    state.hold = true;
    fireEvent(media()!, new Event("error"));
    await until(() => expect(asked).toHaveLength(3));
    await until(() => expect(words()).toBe(RECONNECTING));
    await advance(LIMIT - 1);
    expect(words()).toBe(RECONNECTING);
    await advance(1);
    await until(() => expect(shown()).toBe("given up"));
    expect(within(note()).getByRole("alert").textContent).toBe("The recording stopped and could not be started again. The library service did not answer in time.");
    expect(asked[2]!.signal.aborted).toBe(true);
  });

  it("R716 I1: a ticket request still waited for is cancelled when the source changes and when the player closes", async () => {
    const { asked, view } = await openHeld();
    view.rerender(<TranscriptViewer api={api()} projectId="p1" sourceId="s2" />);
    await until(() => expect(asked).toHaveLength(2));
    expect(asked[0]!.signal.aborted).toBe(true);
    expect(asked[1]!.signal.aborted).toBe(false);
    view.unmount();
    expect(asked[1]!.signal.aborted).toBe(true);
    // Nothing more is asked for, at the limit or after it.
    await advance(3 * LIMIT);
    expect(asked).toHaveLength(2);
  });
});

describe("TranscriptViewer — player and segments in step", () => {
  it("marks the segment playing and scrolls only the segment list to it, never the window, without moving focus (review I4)", async () => {
    await open();
    await waitFor(() => expect(media()?.getAttribute("src")).toBeTruthy());
    const list = layOut();
    const picker = screen.getByLabelText("Version");
    picker.focus();
    playTo(media()!, 6);
    await waitFor(() => expect(segmentItems()[2]!.getAttribute("aria-current")).toBe("true"));
    expect(within(segmentItems()[2]!).getByText("Now playing")).toBeTruthy();
    expect(segmentItems()[0]!.getAttribute("aria-current")).toBeNull();
    await waitFor(() => expect(list.scrollTop).toBe(200 + 100 - 150));
    expect(scrolled).toEqual([]);
    expect(windowScrolls).toBe(0);
    expect(document.activeElement).toBe(picker);
    // Not announced: the list is not a live region.
    expect(segmentList().closest("[aria-live]")).toBeNull();
  });

  it("smooth scrolling unless reduced motion is asked for", async () => {
    await open();
    await waitFor(() => expect(media()?.getAttribute("src")).toBeTruthy());
    const list = layOut();
    const smooth: unknown[] = [];
    list.scrollTo = ((o: ScrollToOptions) => {
      smooth.push(o);
      list.scrollTop = o.top ?? 0;
    }) as typeof list.scrollTo;
    playTo(media()!, 6);
    await waitFor(() => expect(smooth).toEqual([{ top: 150, behavior: "smooth" }]));
    act(() => setMedia({ reducedMotion: true }));
    list.scrollTop = 0;
    playTo(media()!, 3);
    await waitFor(() => expect(segmentItems()[1]!.getAttribute("aria-current")).toBe("true"));
    // Segment 1 (100-200) is below a list scrolled to 0 with 150 visible: brought into view at once.
    await waitFor(() => expect(list.scrollTop).toBe(50));
    expect(smooth).toHaveLength(1);
  });

  it("Follow playback can be turned off", async () => {
    await open();
    await waitFor(() => expect(media()?.getAttribute("src")).toBeTruthy());
    const list = layOut();
    const toggle = screen.getByRole("checkbox", { name: "Follow playback" }) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    await userEvent.setup().click(toggle);
    expect(toggle.checked).toBe(false);
    playTo(media()!, 6);
    await waitFor(() => expect(segmentItems()[2]!.getAttribute("aria-current")).toBe("true"));
    expect(list.scrollTop).toBe(0);
  });

  it("following pauses while the researcher scrolls the list, and Back to the playing segment resumes it", async () => {
    await open();
    await waitFor(() => expect(media()?.getAttribute("src")).toBeTruthy());
    const list = layOut();
    fireEvent.wheel(list, { deltaY: 40 });
    list.scrollTop = 7;
    playTo(media()!, 6);
    await waitFor(() => expect(segmentItems()[2]!.getAttribute("aria-current")).toBe("true"));
    expect(list.scrollTop).toBe(7);
    await userEvent.setup().click(screen.getByRole("button", { name: "Back to the playing segment" }));
    await waitFor(() => expect(list.scrollTop).toBe(150));
    expect(screen.queryByRole("button", { name: "Back to the playing segment" })).toBeNull();
    playTo(media()!, 0.5);
    await waitFor(() => expect(list.scrollTop).toBe(0));
  });

  it("following pauses while focus is inside the list or a segment is being edited", async () => {
    await open();
    await waitFor(() => expect(media()?.getAttribute("src")).toBeTruthy());
    const list = layOut();
    const user = userEvent.setup();
    act(() => within(segmentItems()[0]!).getByRole("button", { name: "Play from 0:00" }).focus());
    playTo(media()!, 6);
    await waitFor(() => expect(segmentItems()[2]!.getAttribute("aria-current")).toBe("true"));
    expect(list.scrollTop).toBe(0);
    expect(screen.getByRole("button", { name: "Back to the playing segment" })).toBeTruthy();
    await user.click(within(segmentItems()[0]!).getByRole("button", { name: "Edit segment at 0:00" }));
    act(() => screen.getByLabelText("Version").focus());
    playTo(media()!, 3);
    await waitFor(() => expect(segmentItems()[1]!.getAttribute("aria-current")).toBe("true"));
    expect(list.scrollTop).toBe(0);
    // Not offered while the editor is open: it would scroll the list away from it (review M11).
    expect(screen.queryByRole("button", { name: "Back to the playing segment" })).toBeNull();
  });

  it("activating a segment from the keyboard seeks the player", async () => {
    await open();
    await waitFor(() => expect(media()?.getAttribute("src")).toBeTruthy());
    const user = userEvent.setup();
    const button = within(segmentItems()[2]!).getByRole("button", { name: "Play from 0:05" });
    button.focus();
    await user.keyboard("{Enter}");
    expect(media()!.currentTime).toBe(5);
    expect(segmentItems()[2]!.getAttribute("aria-current")).toBe("true");
    expect(document.activeElement).toBe(button);
  });
});

describe("TranscriptViewer — editing and versions", () => {
  it("saving an edit posts a new human-edit version, keeps the machine one, and the picker lists both", async () => {
    const { svc } = await open();
    const user = userEvent.setup();
    await user.click(within(segmentItems()[1]!).getByRole("button", { name: "Edit segment at 0:02" }));
    const field = screen.getByLabelText("Text of the segment at 0:02");
    await user.clear(field);
    await user.type(field, "Thank you for listening.");
    await user.click(screen.getByRole("button", { name: "Save edits as a new version" }));
    await waitFor(() => expect(svc.log.saved).toHaveLength(1));
    const body = svc.log.saved[0]!.body;
    expect(body.format).toBe("vtt");
    expect(body.basedOn).toBe("v1");
    expect(body.text).toBe(
      "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nHello and welcome.\n\n00:00:02.000 --> 00:00:05.000\nThank you for listening.\n\n00:00:05.000 --> 00:00:08.000\nمرحبا بكم\n",
    );
    expect(await screen.findByText(/Saved as a new version/)).toBeTruthy();
    const picker = screen.getByLabelText("Version") as HTMLSelectElement;
    await waitFor(() => expect(document.activeElement).toBe(picker));
    await waitFor(() => expect(picker.options).toHaveLength(2));
    expect(picker.options[0]!.textContent).toMatch(/Speech recognition \(faster-whisper, model small\)/);
    expect(picker.options[1]!.textContent).toMatch(/Edited by a person/);
    expect(picker.value).toBe("h1");
    // Untouched machine-flagged text keeps its flag in the new version (review I3).
    await waitFor(() => expect(segmentItems()[2]!.textContent).toMatch(/Repeated text/));
    // The machine version is still there to open.
    await user.selectOptions(picker, "v1");
    expect(await screen.findByText(/Possibly invented text over silence/)).toBeTruthy();
  });

  it("a failed save keeps the edited text and says why", async () => {
    await open();
    server.use(http.post(url("/projects/:id/sources/:sid/transcripts"), () => serviceErrorBody(409, "READ_ONLY", "The library is read-only.")));
    const user = userEvent.setup();
    await user.click(within(segmentItems()[0]!).getByRole("button", { name: "Edit segment at 0:00" }));
    const field = screen.getByLabelText("Text of the segment at 0:00");
    await user.type(field, " Again.");
    await user.click(screen.getByRole("button", { name: "Save edits as a new version" }));
    expect(await screen.findByText(/This library is read-only/)).toBeTruthy();
    expect((screen.getByLabelText("Text of the segment at 0:00") as HTMLTextAreaElement).value).toBe("Hello and welcome. Again.");
    expect(screen.getByRole("button", { name: "Save edits as a new version" })).toBeTruthy();
  });

  it("a save answer that arrives after the source changed is dropped", async () => {
    const { view } = await open();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    server.use(
      http.post(url("/projects/:id/sources/:sid/transcripts"), async () => {
        await gate;
        return HttpResponse.json({ id: "late", path: "x", derivation: {} });
      }),
    );
    const user = userEvent.setup();
    await user.click(within(segmentItems()[0]!).getByRole("button", { name: "Edit segment at 0:00" }));
    await user.type(screen.getByLabelText("Text of the segment at 0:00"), "!");
    await user.click(screen.getByRole("button", { name: "Save edits as a new version" }));
    view.rerender(<TranscriptViewer api={api()} projectId="p1" sourceId="s2" />);
    await screen.findByRole("heading", { name: /Second interview/ });
    release();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(screen.queryByText(/Saved as a new version/)).toBeNull();
    expect((screen.getByLabelText("Version") as HTMLSelectElement).value).toBe("v1");
    expect([...(screen.getByLabelText("Version") as HTMLSelectElement).options].map((o) => o.value)).toEqual(["v1"]);
  });

  it("a version list that arrives after the source changed is dropped", async () => {
    const svc = transcriptService();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    server.use(
      http.get(url("/projects/:id/sources/:sid/transcripts"), async ({ params }) => {
        if (params.sid === "s1") {
          await gate;
          return HttpResponse.json({ versions: [humanVersion("stale")] });
        }
        return HttpResponse.json({ versions: MACHINE_VERSIONS });
      }),
      ...svc.handlers,
    );
    const view = render(<TranscriptViewer api={api()} projectId="p1" sourceId="s1" />);
    await screen.findByRole("heading", { name: /Interview with a baker/ });
    view.rerender(<TranscriptViewer api={api()} projectId="p1" sourceId="s2" />);
    await screen.findByText("Hello and welcome.");
    release();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    const picker = screen.getByLabelText("Version") as HTMLSelectElement;
    expect([...picker.options].map((o) => o.value)).toEqual(["v1"]);
  });

  it("a transcript that arrives after another version was chosen is dropped", async () => {
    const svc = transcriptService({ versions: [...MACHINE_VERSIONS, humanVersion("h0")], transcripts: { h0: humanTranscript("h0", [{ start: 0, end: 1, lang: "en", text: "Edited words.", flags: null }]) } });
    server.use(...svc.handlers);
    render(<TranscriptViewer api={api()} projectId="p1" sourceId="s1" />);
    await screen.findByText("Edited words.");
    // Opened on the newest (h0); now v1 is slow and h0 is chosen again before it answers.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    server.use(
      http.get(url("/projects/:id/sources/:sid/transcripts/:aid"), async ({ params }) => {
        if (params.aid === "v1") {
          await gate;
          return HttpResponse.json(machineTranscript("v1"));
        }
        return HttpResponse.json(svc.state.transcripts[String(params.aid)]);
      }),
    );
    const user = userEvent.setup();
    const picker = screen.getByLabelText("Version") as HTMLSelectElement;
    await user.selectOptions(picker, "v1");
    await user.selectOptions(picker, "h0");
    await screen.findByText("Edited words.");
    release();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(screen.getByText("Edited words.")).toBeTruthy();
    expect(screen.queryByText("Thanks for watching.")).toBeNull();
  });

  it("guards unsaved edits: leaving, closing the window and switching versions are refused until saved or discarded", async () => {
    await open({ versions: [...MACHINE_VERSIONS, humanVersion("h0")], transcripts: { h0: humanTranscript("h0") } });
    const user = userEvent.setup();
    await user.click(within(segmentItems()[0]!).getByRole("button", { name: "Edit segment at 0:00" }));
    await user.type(screen.getByLabelText("Text of the segment at 0:00"), "!");
    act(() => navigate("/?project=p1"));
    expect(window.location.pathname).toBe("/transcript");
    expect(await screen.findByText(/edits that are not saved/)).toBeTruthy();
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    const picker = screen.getByLabelText("Version") as HTMLSelectElement;
    await user.selectOptions(picker, "v1");
    expect(picker.value).toBe("h0");
    await user.click(screen.getByRole("button", { name: "Discard edits" }));
    expect(screen.queryByLabelText("Text of the segment at 0:00")).toBeNull();
    // Focus does not fall to the page when the button goes (review M5).
    expect(document.activeElement).toBe(screen.getByLabelText("Version"));
    act(() => navigate("/?project=p1"));
    expect(window.location.pathname).toBe("/");
  });
});

describe("TranscriptViewer — transcribe again (a job, Task 62)", () => {
  /** The viewer with the mocked service; resolves once the transcript and the event stream are open. */
  async function openJob(opts: Parameters<typeof transcriptService>[0] = {}) {
    const svc = transcriptService(opts);
    server.use(...svc.handlers);
    const view = render(<TranscriptViewer api={api()} projectId="p1" sourceId="s1" />);
    await screen.findByText("Hello and welcome.");
    await waitFor(() => expect(svc.streams()).toBe(1));
    return { svc, view };
  }
  const button = () => screen.getByRole("button", { name: "Re-transcribe" }) as HTMLButtonElement;
  const runStatus = () => document.querySelector(".ao-tx__progress")!;
  /** A finished run's new version, as the service stores it. */
  function newVersion(svc: ReturnType<typeof transcriptService>, model = "medium") {
    const at = new Date(Date.now() + 60_000).toISOString();
    svc.state.versions.push(machineVersion("v2", "vtt", at, model), machineVersion("j2", "json", at, model));
    svc.state.transcripts.v2 = machineTranscript("v2", [{ start: 0, end: 2, lang: "en", text: "Hello, and welcome.", flags: [] }]);
    return { files: [svc.state.versions.at(-2)!.path, svc.state.versions.at(-1)!.path], flaggedSegments: 0 };
  }

  it("starts a job with the model chosen, shows its progress from the job's events, and the new version appears when it is done", async () => {
    const { svc } = await openJob();
    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText("Speech model"), "medium");
    await user.click(button());
    expect(await screen.findByText(/Transcribing with the medium model/)).toBeTruthy();
    expect(svc.log.transcribed).toEqual([{ sid: "s1", body: { model: "medium" } }]);
    expect(button().disabled).toBe(true);
    const j = svc.state.job!;
    act(() => svc.update({ ...j, status: "running", progress: 0.4, updatedAt: new Date().toISOString() }));
    const bar = (await screen.findByRole("progressbar", { name: "Transcription in progress" })) as HTMLProgressElement;
    await waitFor(() => expect(bar.value).toBeCloseTo(0.4));
    const result = newVersion(svc);
    act(() => svc.update({ ...j, status: "done", progress: 1, result, updatedAt: new Date().toISOString() }));
    expect(await screen.findByText(/The new transcript is ready/)).toBeTruthy();
    const picker = screen.getByLabelText("Version") as HTMLSelectElement;
    await waitFor(() => expect(picker.value).toBe("v2"));
    expect(await screen.findByText("Hello, and welcome.")).toBeTruthy();
    expect(button().disabled).toBe(false);
  });

  it("progress is not announced on every event: the status text changes only with the job's status", async () => {
    const { svc } = await openJob();
    await userEvent.setup().click(button());
    await screen.findByText(/Transcribing with the medium model/);
    const j = svc.state.job!;
    act(() => svc.update({ ...j, status: "running", progress: 0.2, updatedAt: new Date().toISOString() }));
    const bar = (await screen.findByRole("progressbar", { name: "Transcription in progress" })) as HTMLProgressElement;
    await waitFor(() => expect(bar.value).toBeCloseTo(0.2));
    const live = screen.getAllByRole("status").find((el) => el.contains(screen.getByText(/Transcribing with the medium model/)))!;
    const said = live.textContent;
    expect(live.contains(bar)).toBe(false); // the bar is outside the live region
    act(() => svc.update({ ...j, status: "running", progress: 0.6, updatedAt: new Date().toISOString() }));
    await waitFor(() => expect(bar.value).toBeCloseTo(0.6));
    expect(live.textContent).toBe(said);
  });

  it("a run started before the screen opened is shown when it opens (its state is read), and Re-transcribe stays off until it ends", async () => {
    const running = job({ status: "running", progress: 0.5, model: "small" });
    const { svc } = await openJob({ job: running });
    expect(await screen.findByRole("progressbar", { name: "Transcription in progress" })).toBeTruthy();
    expect(screen.getByText(/Transcribing with the small model/)).toBeTruthy();
    expect(button().disabled).toBe(true);
    const result = newVersion(svc, "small");
    act(() => svc.update({ ...running, status: "done", progress: 1, result, updatedAt: new Date().toISOString() }));
    expect(await screen.findByText(/The new transcript is ready/)).toBeTruthy();
    expect(button().disabled).toBe(false);
    expect(svc.log.transcribed).toHaveLength(0);
  });

  it("after the event stream drops, the job's state is read again, so a run that ended meanwhile is not missed", async () => {
    const running = job({ status: "running", progress: 0.5 });
    const { svc } = await openJob({ job: running });
    await screen.findByRole("progressbar", { name: "Transcription in progress" });
    const reads = svc.log.jobReads;
    svc.state.job = { ...running, status: "done", progress: 1, result: newVersion(svc), updatedAt: new Date().toISOString() };
    svc.closeStreams(); // the done event was missed
    await waitFor(() => expect(svc.log.jobReads).toBeGreaterThan(reads), { timeout: 5000 });
    await waitFor(() => expect(button().disabled).toBe(false));
    expect(await screen.findByText("Hello, and welcome.")).toBeTruthy();
  });

  it("Stop sends one request however often it is pressed; the run ends as stopped and focus returns to Re-transcribe", async () => {
    const { svc } = await openJob();
    const user = userEvent.setup();
    await user.click(button());
    const stop = await screen.findByRole("button", { name: "Stop transcribing" });
    await waitFor(() => expect(document.activeElement).toBe(stop)); // Re-transcribe is off now: focus is not left on it
    await user.dblClick(stop);
    await waitFor(() => expect(svc.log.cancelled).toHaveLength(1));
    expect(await screen.findByText(/Stopping/)).toBeTruthy();
    const j = svc.state.job!;
    act(() => svc.update({ ...j, status: "cancelled", error: { code: "CANCELLED", message: "The transcription was stopped before it finished. Nothing was saved." }, updatedAt: new Date().toISOString() }));
    expect(await screen.findByText(/was stopped before it finished/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Stop transcribing" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(button()));
    expect(svc.log.cancelled).toEqual([j.jobId]);
  });

  it("a request refused because the source is already being transcribed shows that run instead of an error", async () => {
    const { svc } = await openJob();
    server.use(
      http.post(url("/projects/:id/sources/:sid/transcribe"), () => {
        svc.state.job = job({ status: "running", progress: 0.3, model: "large-v3" });
        return serviceErrorBody(409, "CONFLICT", "This recording is already being transcribed.", "TRANSCRIPTION_RUNNING");
      }),
    );
    await userEvent.setup().click(button());
    expect(await screen.findByText(/Transcribing with the large-v3 model/)).toBeTruthy();
    expect(screen.getByText(/already being transcribed/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a start whose answer was lost reads the job's state, so the run it may have started is shown, not started twice", async () => {
    const { svc } = await openJob();
    let calls = 0;
    server.use(
      http.post(url("/projects/:id/sources/:sid/transcribe"), () => {
        calls++;
        svc.state.job = job({ status: "queued" });
        return HttpResponse.error();
      }),
    );
    await userEvent.setup().click(button());
    expect(await screen.findByText(/Transcribing with the medium model/)).toBeTruthy();
    expect(button().disabled).toBe(true);
    expect(calls).toBe(1);
    expect(screen.queryByText(/may still be going/)).toBeNull();
  });

  it("a double click starts one job", async () => {
    const { svc } = await openJob();
    await userEvent.setup().dblClick(button());
    await screen.findByText(/Transcribing with the medium model/);
    expect(svc.log.transcribed).toHaveLength(1);
  });

  it("a media helper that is not running is explained once, without the raw reason (review M2)", async () => {
    await openJob();
    server.use(http.post(url("/projects/:id/sources/:sid/transcribe"), () => serviceErrorBody(503, "WORKER_UNAVAILABLE", "The media helper is not running.", "spawn python ENOENT")));
    await userEvent.setup().click(button());
    const msg = await screen.findByText(/media helper that runs speech recognition is not running/);
    expect(msg.textContent!.match(/not running/g)).toHaveLength(1);
    expect(msg.textContent).not.toMatch(/ENOENT/);
    expect(button().disabled).toBe(false);
  });

  it("a run that fails is said in words with what the service reported, never as a raw code (review M2)", async () => {
    const { svc } = await openJob();
    for (const [code, words] of [
      ["MODEL_UNAVAILABLE", /speech model “medium” on this computer could not be loaded/],
      ["INTERRUPTED", /was interrupted before it finished/],
      ["ENCRYPTION_REQUIRED", /encrypted/],
      ["INPUT_NOT_DECRYPTABLE", /could not be decrypted/],
      ["TOOL_FAILED", /speech tool failed/],
      ["SOMETHING_NEW", /could not finish the transcription/],
    ] as const) {
      await userEvent.setup().click(button());
      await screen.findByText(/Transcribing with the medium model/);
      const j = svc.state.job!;
      act(() => svc.update({ ...j, status: "failed", error: { code: "INTERNAL", message: "The media helper could not finish the job.", reason: code }, updatedAt: new Date(Date.now() + 120_000).toISOString() }));
      const msg = await screen.findByText(words);
      expect(msg.textContent).not.toContain(code);
    }
  });

  it("a speech model the job found missing is named, with a link to install it", async () => {
    const { svc } = await openJob();
    await userEvent.setup().click(button());
    await screen.findByText(/Transcribing with the medium model/);
    const j = svc.state.job!;
    act(() => svc.update({ ...j, status: "failed", error: { code: "TOOL_NOT_INSTALLED", message: "A tool this needs is not installed on this computer.", reason: "speech-medium" }, updatedAt: new Date(Date.now() + 120_000).toISOString() }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/speech model “medium” is not installed/i);
    expect(alert.textContent).not.toMatch(/speech-medium|TOOL_NOT_INSTALLED/);
  });

  it("on opening, a failed run newer than the newest version is shown; an older one is not", async () => {
    const failed = job({ status: "failed", error: { code: "INTERNAL", message: "The media helper could not finish the job.", reason: "TOOL_FAILED" }, updatedAt: "2026-11-02T10:00:00.000Z" });
    const first = await openJob({ job: failed });
    expect(await screen.findByText(/speech tool failed/)).toBeTruthy();
    first.view.unmount();
    await openJob({ job: { ...failed, updatedAt: "2026-10-01T10:00:00.000Z" } });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText(/speech tool failed/)).toBeNull();
  });

  it("fix 1 I1: a start the project's rules forbid shows the reason where the researcher clicked", async () => {
    await openJob();
    server.use(http.post(url("/projects/:id/sources/:sid/transcribe"), () => serviceErrorBody(403, "POLICY_DENIED", "This project's rules do not allow that.")));
    await userEvent.setup().click(button());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/rules do not allow/);
    expect(button().disabled).toBe(false);
  });

  it("fix 1 I3: a rerun the rules refused is shown with its reason on opening, and Re-transcribe is on", async () => {
    await openJob({ job: job({ status: "failed", error: { code: "POLICY_DENIED", message: "This project's rules do not allow that." }, updatedAt: "2026-11-05T10:00:00.000Z" }) });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/rules do not allow/);
    expect(button().disabled).toBe(false);
  });

  it("fix 1 M3: a start refused as already running when no run is found says so instead of nothing", async () => {
    const { svc } = await openJob();
    server.use(http.post(url("/projects/:id/sources/:sid/transcribe"), () => serviceErrorBody(409, "CONFLICT", "This recording is already being transcribed. Wait until that has finished, or cancel it, before starting another.", "TRANSCRIPTION_RUNNING")));
    svc.state.job = null;
    await userEvent.setup().click(button());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/already being transcribed/);
  });

  it("fix 1 M2: a run waiting to run again says so, not that it is transcribing", async () => {
    await openJob({ job: job({ status: "queued", waiting: true, model: "small" }) });
    expect(await screen.findByText(/not running in this session of the app: it was interrupted, or it is still finishing/)).toBeTruthy();
    expect(screen.queryByText(/Transcribing with the small model/)).toBeNull();
    expect(button().disabled).toBe(true);
    expect(screen.getByRole("button", { name: "Stop transcribing" })).toBeTruthy();
  });

  it("a bare end event for the run shown (a run that finished after a lock) reads the state again", async () => {
    const waiting = job({ status: "queued", waiting: true, model: "small" });
    const { svc } = await openJob({ job: waiting });
    await screen.findByText(/not running in this session/);
    const reads = svc.log.jobReads;
    svc.state.job = { ...waiting, status: "done", waiting: undefined, updatedAt: new Date().toISOString() } as never;
    act(() => svc.emit("job.progress", { kind: "transcription", jobId: waiting.jobId, done: 0, total: 100, finished: true }));
    await waitFor(() => expect(svc.log.jobReads).toBeGreaterThan(reads));
    await waitFor(() => expect(button().disabled).toBe(false));
  });

  it("fix 1 M3: a run cancelled by a lock is pending: it says it runs at the unlock and Re-transcribe stays off", async () => {
    await openJob({ job: job({ status: "cancelled", error: { code: "PROJECT_LOCKED", message: "The project was locked before the transcription could finish, so nothing was saved. It runs again when the project is unlocked.", reason: "PROJECT_LOCKED" } }) });
    expect(await screen.findByText(/runs again when the project is unlocked/)).toBeTruthy();
    expect(button().disabled).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("an event for another source, and answers after the screen closed, are dropped", async () => {
    const { svc, view } = await openJob();
    act(() => svc.update(job({ sourceId: "s2", status: "running", progress: 0.5 })));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole("progressbar", { name: "Transcription in progress" })).toBeNull();
    expect(button().disabled).toBe(false);
    view.unmount();
    act(() => svc.update(job({ status: "running", progress: 0.5 })));
    await waitFor(() => expect(svc.streams()).toBe(0));
  });
});

describe("TranscriptViewer — a locked project", () => {
  it("opening a locked project's transcript says so and asks for no ticket", async () => {
    const onLocked = vi.fn();
    const svc = transcriptService();
    server.use(
      http.get(url("/projects/:id/sources/:sid"), () => serviceErrorBody(423, "PROJECT_LOCKED", "This project is locked.")),
      http.get(url("/projects/:id/sources/:sid/transcripts"), () => serviceErrorBody(423, "PROJECT_LOCKED", "This project is locked.")),
      ...svc.handlers,
    );
    render(<TranscriptViewer api={api()} projectId="p1" sourceId="s1" onLocked={onLocked} />);
    expect(await screen.findByText(/This project is locked/)).toBeTruthy();
    expect(onLocked).toHaveBeenCalled();
    expect(svc.log.tickets).toHaveLength(0);
  });
});

describe("FR-847: the Speech model list starts on a model that is installed", () => {
  const NOTICE = /is not installed on this computer/;
  const toolsWith = (installed: string[], known: string[] = ["tiny", "small", "medium", "large-v3"]): ToolsApi =>
    ({ catalogue: () => Promise.resolve({ tools: known.map((m) => ({ id: `speech-${m}`, installed: installed.includes(m), usable: installed.includes(m) })) }) }) as unknown as ToolsApi;
  async function openWith(tools: ToolsApi | undefined, opts: Parameters<typeof transcriptService>[0] = {}) {
    const svc = transcriptService(opts);
    server.use(...svc.handlers);
    const view = render(<TranscriptViewer api={api()} projectId="p1" sourceId="s1" {...(tools ? { tools } : {})} />);
    await screen.findByText("Hello and welcome.");
    return { svc, view };
  }
  const picker = () => screen.getByLabelText("Speech model") as HTMLSelectElement;

  it("medium not installed, small and large-v3 installed: the list shows large-v3 and no notice", async () => {
    await openWith(toolsWith(["small", "large-v3"]));
    await waitFor(() => expect(picker().value).toBe("large-v3"));
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it("medium installed: the list shows medium", async () => {
    await openWith(toolsWith(["tiny", "medium", "large-v3"]));
    await new Promise((r) => setTimeout(r, 20));
    expect(picker().value).toBe("medium");
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it("nothing installed: the list shows medium, with the notice as before", async () => {
    await openWith(toolsWith([]));
    expect(await screen.findByText(NOTICE)).toBeTruthy();
    expect(picker().value).toBe("medium");
  });

  it("not known which are installed: the list shows medium", async () => {
    await openWith(undefined);
    expect(picker().value).toBe("medium");
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it("the person's own choice stays when the installed models arrive", async () => {
    let answer!: (r: unknown) => void;
    const tools = { catalogue: () => new Promise((r) => (answer = r)) } as unknown as ToolsApi;
    await openWith(tools);
    await userEvent.setup().selectOptions(picker(), "tiny");
    await act(async () => answer({ tools: ["small", "large-v3"].map((m) => ({ id: `speech-${m}`, installed: true, usable: true })) }));
    expect(picker().value).toBe("tiny");
  });

  it("while a transcription of this source runs with a model, the list shows that model", async () => {
    await openWith(toolsWith(["tiny", "medium"]), { job: job({ model: "tiny", status: "running" }) });
    await waitFor(() => expect(picker().value).toBe("tiny"));
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  describe("FR-852 point 1: the list stays on the model of the run that ended", () => {
    const endRun = (svc: ReturnType<typeof transcriptService>, running: ReturnType<typeof job>) => act(() => svc.update({ ...running, status: "done", progress: 1, result: { files: [], flaggedSegments: 0 }, updatedAt: new Date(Date.now() + 1000).toISOString() }));

    it("a run the list was following ends: the list stays on that run's model", async () => {
      const running = job({ model: "tiny", status: "running" });
      const { svc } = await openWith(toolsWith(["tiny", "medium"]), { job: running });
      await waitFor(() => expect(picker().value).toBe("tiny"));
      endRun(svc, running);
      await screen.findByText(/The new transcript is ready/);
      expect(picker().value).toBe("tiny");
    });

    it("the person's pick after the run ended is kept over the ended run's model", async () => {
      const running = job({ model: "tiny", status: "running" });
      const { svc } = await openWith(toolsWith(["tiny", "medium", "large-v3"]), { job: running });
      await waitFor(() => expect(picker().value).toBe("tiny"));
      endRun(svc, running);
      await screen.findByText(/The new transcript is ready/);
      await userEvent.setup().selectOptions(picker(), "large-v3");
      expect(picker().value).toBe("large-v3");
    });

    it("a run that had already ended before the screen opened does not move the list", async () => {
      // A failed run with an error shows its sentence on the screen once the job has been read and applied; a done run shows nothing.
      const ended = job({ model: "tiny", status: "failed", error: { code: "INTERNAL", message: "It broke." }, updatedAt: new Date(Date.now() + 1000).toISOString() });
      await openWith(toolsWith(["tiny", "medium"]), { job: ended });
      await screen.findByRole("alert");
      expect(picker().value).toBe("medium");
    });

    it("a newer run with another job id that has already ended does not give the list the first run's model", async () => {
      const running = job({ model: "tiny", status: "running" });
      const { svc } = await openWith(toolsWith(["tiny", "medium"]), { job: running });
      await waitFor(() => expect(picker().value).toBe("tiny"));
      const other = job({ jobId: "00000000-0000-4000-8000-0000000000b2", model: "large-v3", status: "done", progress: 1, result: { files: [], flaggedSegments: 0 }, startedAt: new Date(Date.now() + 500).toISOString(), updatedAt: new Date(Date.now() + 1000).toISOString() });
      act(() => svc.update(other));
      await waitFor(() => expect(screen.queryByRole("button", { name: "Stop transcribing" })).toBeNull());
      expect(picker().value).toBe("medium");
    });

    it("when the run ends the list is set to the run's model and never to the starting model in between", async () => {
      const running = job({ model: "tiny", status: "running" });
      const { svc } = await openWith(toolsWith(["tiny", "medium"]), { job: running });
      await waitFor(() => expect(picker().value).toBe("tiny"));
      const taken: string[] = [];
      const list = picker();
      const desc = Object.getOwnPropertyDescriptor(HTMLOptionElement.prototype, "selected")!;
      Object.defineProperty(HTMLOptionElement.prototype, "selected", {
        configurable: true,
        get: desc.get!,
        set(this: HTMLOptionElement, v: boolean) {
          if (v && this.parentElement === list) taken.push(this.value);
          desc.set!.call(this, v);
        },
      });
      try {
        endRun(svc, running);
        await screen.findByText(/The new transcript is ready/);
      } finally {
        Object.defineProperty(HTMLOptionElement.prototype, "selected", desc);
      }
      expect(taken.length).toBeGreaterThan(0);
      expect(new Set(taken)).toEqual(new Set(["tiny"]));
    });

    const later = (ms: number) => new Date(Date.now() + ms).toISOString();
    const DONE = { files: [], flaggedSegments: 0 };
    /** Records every option of the list that is made selected, from now until stop(). */
    function spy(list: HTMLSelectElement) {
      const taken: string[] = [];
      const desc = Object.getOwnPropertyDescriptor(HTMLOptionElement.prototype, "selected")!;
      Object.defineProperty(HTMLOptionElement.prototype, "selected", {
        configurable: true,
        get: desc.get!,
        set(this: HTMLOptionElement, v: boolean) {
          if (v && this.parentElement === list) taken.push(this.value);
          desc.set!.call(this, v);
        },
      });
      return { taken, stop: () => Object.defineProperty(HTMLOptionElement.prototype, "selected", desc) };
    }
    const noStop = () => waitFor(() => expect(screen.queryByRole("button", { name: "Stop transcribing" })).toBeNull());

    it("a second run on another model after the first ended shows the second run's model, during it and after it", async () => {
      const a = job({ model: "tiny", status: "running" });
      const { svc } = await openWith(toolsWith(["tiny", "medium", "large-v3"]), { job: a });
      await waitFor(() => expect(picker().value).toBe("tiny"));
      endRun(svc, a);
      await screen.findByText(/The new transcript is ready/);
      const s = spy(picker());
      const b = job({ jobId: "00000000-0000-4000-8000-0000000000b2", model: "large-v3", status: "running", startedAt: later(2000), updatedAt: later(2000) });
      try {
        act(() => svc.update(b));
        await screen.findByRole("button", { name: "Stop transcribing" });
        expect(picker().value).toBe("large-v3");
        act(() => svc.update({ ...b, status: "done", progress: 1, result: DONE, updatedAt: later(3000) }));
        await noStop();
      } finally {
        s.stop();
      }
      expect(picker().value).toBe("large-v3");
      expect(new Set(s.taken)).toEqual(new Set(["large-v3"]));
    });

    it("a person's Stop keeps the list on the run's model", async () => {
      const a = job({ model: "tiny", status: "running" });
      const { svc } = await openWith(toolsWith(["tiny", "medium", "large-v3"]), { job: a });
      await waitFor(() => expect(picker().value).toBe("tiny"));
      const s = spy(picker());
      try {
        act(() => svc.update({ ...a, status: "cancelled", updatedAt: later(1000) }));
        await noStop();
      } finally {
        s.stop();
      }
      expect(picker().value).toBe("tiny");
      expect(s.taken.every((m) => m === "tiny")).toBe(true);
    });

    it("a failed run keeps the list on the run's model", async () => {
      const a = job({ model: "tiny", status: "running" });
      const { svc } = await openWith(toolsWith(["tiny", "medium", "large-v3"]), { job: a });
      await waitFor(() => expect(picker().value).toBe("tiny"));
      const s = spy(picker());
      try {
        act(() => svc.update({ ...a, status: "failed", error: { code: "INTERNAL", message: "It broke." }, updatedAt: later(1000) }));
        await noStop();
      } finally {
        s.stop();
      }
      expect(picker().value).toBe("tiny");
      expect(s.taken.every((m) => m === "tiny")).toBe(true);
    });

    it("a pick made before a run that was started elsewhere stays during the run and after its end", async () => {
      const { svc } = await openWith(toolsWith(["tiny", "small", "medium"]));
      await userEvent.setup().selectOptions(picker(), "small");
      const a = job({ model: "tiny", status: "running", startedAt: later(500), updatedAt: later(500) });
      act(() => svc.update(a));
      await screen.findByRole("button", { name: "Stop transcribing" });
      expect(picker().value).toBe("small");
      endRun(svc, a);
      await screen.findByText(/The new transcript is ready/);
      expect(picker().value).toBe("small");
    });

    it("a pending run replaced directly by another pending run on another model keeps the second run's model after its end", async () => {
      const a = job({ model: "tiny", status: "running" });
      const { svc } = await openWith(toolsWith(["tiny", "medium", "large-v3"]), { job: a });
      await waitFor(() => expect(picker().value).toBe("tiny"));
      const b = job({ jobId: "00000000-0000-4000-8000-0000000000b2", model: "large-v3", status: "running", startedAt: later(2000), updatedAt: later(2000) });
      act(() => svc.update(b));
      await waitFor(() => expect(picker().value).toBe("large-v3"));
      act(() => svc.update({ ...b, status: "done", progress: 1, result: DONE, updatedAt: later(3000) }));
      await noStop();
      expect(picker().value).toBe("large-v3");
    });
  });
});

describe("FR-862: Re-transcribe waits for the first read of the installed tools; the not-installed line goes when the list moves", () => {
  const LINE = /The speech model “medium” is not installed on this computer, so nothing was transcribed with it\./;
  const toolsWith = (installed: string[]): ToolsApi =>
    ({ catalogue: () => Promise.resolve({ tools: ["tiny", "small", "medium", "large-v3"].map((m) => ({ id: `speech-${m}`, installed: installed.includes(m), usable: installed.includes(m) })) }) }) as unknown as ToolsApi;
  async function openWith(tools: ToolsApi) {
    const svc = transcriptService();
    server.use(...svc.handlers);
    render(<TranscriptViewer api={api()} projectId="p1" sourceId="s1" tools={tools} />);
    await screen.findByText("Hello and welcome.");
    return svc;
  }
  const picker = () => screen.getByLabelText("Speech model") as HTMLSelectElement;
  const button = () => screen.getByRole("button", { name: "Re-transcribe" }) as HTMLButtonElement;
  /** The service refuses a start: the speech model "medium" is not installed. */
  const refuseMedium = () =>
    server.use(http.post(url("/projects/:id/sources/:sid/transcribe"), () => serviceErrorBody(409, "TOOL_NOT_INSTALLED", "A tool this needs is not installed on this computer.", "speech-medium")));

  it("the button is disabled while the tools read is pending and enabled once it answers", async () => {
    let answer!: (r: unknown) => void;
    await openWith({ catalogue: () => new Promise((r) => (answer = r)) } as unknown as ToolsApi);
    expect(button().disabled).toBe(true);
    await act(async () => answer({ tools: ["tiny", "medium"].map((m) => ({ id: `speech-${m}`, installed: true, usable: true })) }));
    expect(button().disabled).toBe(false);
    expect(picker().value).toBe("medium");
  });

  it("the tools read fails: the button is enabled and the list shows medium", async () => {
    let fail!: (e: unknown) => void;
    await openWith({ catalogue: () => new Promise((_, f) => (fail = f)) } as unknown as ToolsApi);
    expect(button().disabled).toBe(true);
    await act(async () => fail(new Error("not reachable")));
    expect(button().disabled).toBe(false);
    expect(picker().value).toBe("medium");
  });

  it("with the tools read held, a click sends no request to start a transcription", async () => {
    const svc = await openWith({ catalogue: () => new Promise(() => {}) } as unknown as ToolsApi);
    await userEvent.setup().click(button());
    fireEvent.click(button());
    await new Promise((r) => setTimeout(r, 30));
    expect(svc.log.transcribed).toEqual([]);
  });

  it("a refusal line for medium goes when the list moves to tiny, an installed model", async () => {
    await openWith(toolsWith(["tiny", "medium"]));
    await waitFor(() => expect(button().disabled).toBe(false));
    refuseMedium();
    const user = userEvent.setup();
    await user.click(button());
    expect(await screen.findByText(LINE)).toBeTruthy();
    await user.selectOptions(picker(), "tiny");
    expect(screen.queryByText(LINE)).toBeNull();
  });

  it("the line stays while the list does not move, and when it moves to a model that is not installed", async () => {
    await openWith(toolsWith(["tiny", "medium"]));
    await waitFor(() => expect(button().disabled).toBe(false));
    refuseMedium();
    const user = userEvent.setup();
    await user.click(button());
    expect(await screen.findByText(LINE)).toBeTruthy();
    await new Promise((r) => setTimeout(r, 30));
    expect(picker().value).toBe("medium");
    expect(screen.queryByText(LINE)).toBeTruthy();
    await user.selectOptions(picker(), "small");
    expect(screen.queryByText(LINE)).toBeTruthy();
  });

  it("R28 F1: a refusal of another kind (the rules forbid it) stays when the list moves to tiny, an installed model", async () => {
    await openWith(toolsWith(["tiny", "medium"]));
    await waitFor(() => expect(button().disabled).toBe(false));
    server.use(http.post(url("/projects/:id/sources/:sid/transcribe"), () => serviceErrorBody(403, "POLICY_DENIED", "This project's rules do not allow that.")));
    const user = userEvent.setup();
    await user.click(button());
    await waitFor(() => expect(screen.queryByRole("alert")?.textContent).toMatch(/rules do not allow/));
    await user.selectOptions(picker(), "tiny");
    expect(picker().value).toBe("tiny");
    expect(screen.queryByRole("alert")?.textContent).toMatch(/rules do not allow/);
  });

  it("R28 F2: a tools answer without a tools list settles the read: the button is enabled and the list shows medium", async () => {
    await openWith({ catalogue: () => Promise.resolve({}) } as unknown as ToolsApi);
    await waitFor(() => expect(button().disabled).toBe(false));
    expect(picker().value).toBe("medium");
  });

  /** The screen with its first-read bound at `ms` (the test seam the screen's other first reads use). */
  async function openWithin(tools: ToolsApi, ms: number) {
    const svc = transcriptService();
    server.use(...svc.handlers);
    render(<TranscriptViewer api={api()} projectId="p1" sourceId="s1" tools={tools} firstReadMs={ms} />);
    await screen.findByText("Hello and welcome.");
    return svc;
  }

  it("R28 F5: a tools read that never answers holds the button only until the first-read bound; then it is enabled and the list shows medium", async () => {
    await openWithin({ catalogue: () => new Promise(() => {}) } as unknown as ToolsApi, 1500);
    expect(button().disabled).toBe(true);
    await waitFor(() => expect(button().disabled).toBe(false), { timeout: 5000 });
    expect(picker().value).toBe("medium");
  });

  it("R28 F5: a tools answer that comes after the bound still moves the list to the installed model and marks the others", async () => {
    let answer!: (r: unknown) => void;
    await openWithin({ catalogue: () => new Promise((r) => (answer = r)) } as unknown as ToolsApi, 1500);
    await waitFor(() => expect(button().disabled).toBe(false), { timeout: 5000 });
    expect(picker().value).toBe("medium");
    await act(async () => answer({ tools: ["tiny", "medium"].map((m) => ({ id: `speech-${m}`, installed: m === "tiny", usable: m === "tiny" })) }));
    expect(picker().value).toBe("tiny");
    expect([...picker().options].find((o) => o.value === "medium")?.textContent).toMatch(/\(not installed\)/);
    expect(button().disabled).toBe(false);
  });

  /** A catalogue read that behaves like the real client: it rejects when its signal is aborted. */
  const abortable = (): { tools: ToolsApi; answer: (r: unknown) => void; signals: AbortSignal[] } => {
    let answer: (r: unknown) => void = () => {};
    const signals: AbortSignal[] = [];
    const tools = {
      catalogue: (signal?: AbortSignal) =>
        new Promise((resolve, reject) => {
          answer = resolve;
          if (signal) {
            signals.push(signal);
            signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
          }
        }),
    } as unknown as ToolsApi;
    return { tools, answer: (r) => answer(r), signals };
  };

  it("R28 C1: the bound does not cancel the tools request: with a read that rejects when aborted, the answer after the bound still moves the list", async () => {
    const held = abortable();
    await openWithin(held.tools, 1500);
    await waitFor(() => expect(button().disabled).toBe(false), { timeout: 5000 });
    expect(held.signals[0]?.aborted).toBe(false);
    await act(async () => held.answer({ tools: ["tiny", "medium"].map((m) => ({ id: `speech-${m}`, installed: m === "tiny", usable: m === "tiny" })) }));
    expect(picker().value).toBe("tiny");
    expect([...picker().options].find((o) => o.value === "medium")?.textContent).toMatch(/\(not installed\)/);
  });

  it("R28 C2: leaving the screen before the bound clears every timer set for the bound", async () => {
    const BOUND = 987654;
    const set = vi.spyOn(globalThis, "setTimeout");
    const clear = vi.spyOn(globalThis, "clearTimeout");
    const held = abortable();
    const svc = transcriptService();
    server.use(...svc.handlers);
    const view = render(<TranscriptViewer api={api()} projectId="p1" sourceId="s1" tools={held.tools} firstReadMs={BOUND} />);
    await screen.findByText("Hello and welcome.");
    const ids = set.mock.calls.flatMap((c, i) => (c[1] === BOUND ? [set.mock.results[i]!.value] : []));
    expect(ids.length).toBeGreaterThan(0);
    view.unmount();
    for (const id of ids) expect(clear.mock.calls.some((c) => c[0] === id)).toBe(true);
  });

  it("when it is not known which models are installed, a move to tiny keeps the line", async () => {
    await openWith({ catalogue: () => Promise.reject(new Error("not reachable")) } as unknown as ToolsApi);
    await waitFor(() => expect(button().disabled).toBe(false));
    refuseMedium();
    const user = userEvent.setup();
    await user.click(button());
    expect(await screen.findByText(LINE)).toBeTruthy();
    await user.selectOptions(picker(), "tiny");
    expect(screen.queryByText(LINE)).toBeTruthy();
  });
});
