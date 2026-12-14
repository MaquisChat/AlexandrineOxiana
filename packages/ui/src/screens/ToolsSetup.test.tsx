import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { DEFAULT_SPEECH_MODEL, isToolId, PAGE_TRIAL_ERRORS, SPEECH_MODELS, type ToolInfo } from "@ao/shared";
import { http, HttpResponse, type RequestHandler } from "msw";
import { backgroundApi } from "../api/background";
import { mockBackground } from "../test/backgroundService";
import { BASE, catalogue, catalogueWithoutHosts, makeApi, makeClient, onComputer, server, toolsService, url, useMsw, withoutHostsFor } from "../test/msw-tools";
import { asksInTurn, hang, REFUSED_READ } from "../test/service";
import { ToolsSetup } from "./ToolsSetup";

useMsw();

afterEach(() => {
  vi.useRealTimers();
});

const FFMPEG = "Video tools (ffmpeg)";
const card = (name: string) => screen.getByRole("region", { name });
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

async function shown(svc = toolsService(), props: Partial<Parameters<typeof ToolsSetup>[0]> = {}) {
  server.use(...svc.handlers);
  const user = userEvent.setup();
  const view = render(<ToolsSetup api={makeApi()} pollMs={20} {...props} />);
  await screen.findByRole("region", { name: "Video downloader" });
  return { svc, user, view };
}

describe("the optional tools screen", () => {
  it("lists every tool the app can use with its purpose, what stops without it, its size and whether it is installed", async () => {
    await shown();
    for (const t of catalogue()) {
      const c = card(t.name);
      expect(within(c).getByText(t.purpose)).toBeTruthy();
      expect(within(c).getByText(new RegExp(escape(t.without)))).toBeTruthy();
    }
    expect(within(card("Speech model: small")).getByText(/484 MB/)).toBeTruthy();
    expect(within(card("Speech model: small")).getByText("Not installed")).toBeTruthy();
    expect(within(card("Speech model: small")).getByRole("button", { name: "Install Speech model: small" })).toBeTruthy();
  });

  it("offers exactly the speech models of the shared definition (R158), the default among them", async () => {
    await shown();
    const offered = screen.getAllByRole("region", { name: /^Speech model: / }).map((r) => r.getAttribute("aria-labelledby") && within(r).getByRole("heading").textContent);
    expect(offered).toEqual(SPEECH_MODELS.map((m) => `Speech model: ${m}`));
    expect(within(card(`Speech model: ${DEFAULT_SPEECH_MODEL}`)).getByText(/the app's default/i)).toBeTruthy();
  });

  it("gives each speech model a plain hint about speed and accuracy, and names the app's default", async () => {
    await shown();
    expect(within(card("Speech model: tiny")).getByText(/quickest.*least accurate/i)).toBeTruthy();
    expect(within(card("Speech model: medium")).getByText(/the app's default/i)).toBeTruthy();
    expect(within(card("Speech model: large-v3")).getByText(/slowest.*most accurate/i)).toBeTruthy();
  });

  it("offers the video downloader and its JavaScript runtime as one choice", async () => {
    const { user, svc } = await shown();
    const c = card("Video downloader");
    expect(within(c).getByText("Video downloader (yt-dlp)")).toBeTruthy();
    expect(within(c).getByText("JavaScript runtime (deno)")).toBeTruthy();
    expect(within(c).getAllByRole("button", { name: /^Install/ })).toHaveLength(1);
    await user.click(within(c).getByRole("button", { name: "Install Video downloader" }));
    await waitFor(() => expect(svc.state.requests).toContain("POST /tools/video-downloader/install"));
    expect(svc.state.requests.filter((r) => r.startsWith("POST"))).toEqual(["POST /tools/video-downloader/install"]);
  });

  it("shows OCR as unavailable on this computer with its reason, and offers no install", async () => {
    await shown();
    const c = card("Text recognition (OCR)");
    expect(within(c).getByText(/Not available on this computer/)).toBeTruthy();
    expect(within(c).getAllByText(/No signed build of tesseract/).length).toBeGreaterThan(0);
    expect(within(c).queryByRole("button", { name: /Install/ })).toBeNull();
  });

  it("says once what going without ffmpeg means: located media stays proxy pending and is left out of exports", async () => {
    await shown();
    const c = card(FFMPEG);
    expect(within(c).getAllByText(/proxy pending/)).toHaveLength(1);
    expect(within(c).getAllByText(/left out of exports/)).toHaveLength(1);
  });

  it("says it if the catalogue's text does not (an older worker)", async () => {
    const tools = catalogue().map((t) => (t.id === "ffmpeg" ? { ...t, without: "Videos get no viewing copies." } : t));
    await shown(toolsService({ tools }));
    expect(within(card(FFMPEG)).getAllByText(/proxy pending/)).toHaveLength(1);
  });

  it("names every host entry from the catalogue; a *.domain pattern in plain words, never dropped (N1)", async () => {
    await shown();
    expect(screen.getByText(/sends nothing about your projects or about you/i).textContent).toMatch(/addresses listed with the tool/);
    expect(within(card("Speech model: medium")).getByText("Downloads from: huggingface.co, any server under hf.co")).toBeTruthy();
    expect(within(card("Video downloader")).getByText("Downloads from: github.com, objects.githubusercontent.com, release-assets.githubusercontent.com, api.github.com, dl.deno.land")).toBeTruthy();
    expect(within(card(FFMPEG)).getByText("Downloads from: ffmpeg.martin-riedl.de")).toBeTruthy();
  });

  it("a tool that lists no hosts says its publisher's servers are contacted, and the screen claims no complete list", async () => {
    await shown(toolsService({ tools: withoutHostsFor(catalogue(), "image-downloader") }));
    expect(within(card("Image downloader")).getByText("Downloads from: its publisher's servers (the catalogue does not name them).")).toBeTruthy();
    expect(screen.getByText(/sends nothing about your projects or about you/i).textContent).not.toMatch(/addresses listed/);
  });

  it("the screen's general sentence says the servers that host each tool, not its publisher (some are hosted by a third party) (FR-291)", async () => {
    const { view } = await shown();
    const listed = screen.getByText(/sends nothing about your projects or about you/i).textContent!;
    expect(listed).not.toMatch(/publisher/);
    expect(listed).toMatch(/^Each download contacts only the addresses listed with the tool and sends nothing about your projects or about you\./);
    view.unmount();
    await shown(toolsService({ tools: catalogueWithoutHosts() }));
    const unlisted = screen.getByText(/sends nothing about your projects or about you/i).textContent!;
    expect(unlisted).not.toMatch(/publisher/);
    expect(unlisted).toMatch(/^Each download contacts only the servers that host the tool and sends nothing about your projects or about you\./);
  });

  it("without hosts anywhere in the catalogue it names none and claims no list", async () => {
    await shown(toolsService({ tools: catalogueWithoutHosts() }));
    expect(screen.getByText(/sends nothing about your projects or about you/i).textContent).not.toMatch(/addresses listed/);
    expect(within(card(FFMPEG)).getByText("Downloads from: its publisher's servers (the catalogue does not name them).")).toBeTruthy();
  });

  it("shows install progress, announces start, a sparse milestone and the end, and then shows it installed", async () => {
    const { user, svc } = await shown();
    await user.click(screen.getByRole("button", { name: `Install ${FFMPEG}` }));
    expect(await screen.findByRole("progressbar", { name: /Installing Video tools/ })).toBeTruthy();
    const live = screen.getByRole("status", { name: "Tool progress" });
    await waitFor(() => expect(live.textContent).toMatch(/Installing Video tools \(ffmpeg\) started/));
    expect(live.querySelector("[dir=auto]")?.textContent).toBe(FFMPEG); // the name is catalogue text
    const seen: string[] = [];
    const note = () => {
      if (live.textContent && seen[seen.length - 1] !== live.textContent) seen.push(live.textContent);
    };
    const job = svc.jobOf("ffmpeg")!;
    for (const p of [0.1, 0.2, 0.3, 0.4, 0.55, 0.6, 0.7, 0.8, 0.9]) {
      svc.progress(job.jobId, p);
      await waitFor(() => expect(Number(screen.getByRole("progressbar", { name: /Installing Video tools/ }).getAttribute("value"))).toBeCloseTo(p * 100, 0));
      note();
    }
    svc.finish(job.jobId);
    await waitFor(() => expect(within(card(FFMPEG)).getByText("Installed")).toBeTruthy());
    await waitFor(() => expect(live.textContent).toMatch(/Video tools \(ffmpeg\) is installed/i));
    note();
    expect(seen.length).toBeLessThanOrEqual(3);
    expect(seen.some((s) => /half/i.test(s))).toBe(true);
  });

  it("two jobs ending in the same reading are both announced", async () => {
    const { user, svc } = await shown();
    await user.click(screen.getByRole("button", { name: `Install ${FFMPEG}` }));
    await user.click(screen.getByRole("button", { name: "Install Image downloader" }));
    await screen.findByRole("progressbar", { name: /Installing Image downloader/ });
    svc.finish(svc.jobOf("ffmpeg")!.jobId);
    svc.finish(svc.jobOf("image-downloader")!.jobId);
    const live = screen.getByRole("status", { name: "Tool progress" });
    await waitFor(() => expect(live.textContent).toMatch(/Video tools \(ffmpeg\) is installed/));
    expect(live.textContent).toMatch(/Image downloader is installed/);
  });

  it("a double click sends one install request", async () => {
    const { user, svc } = await shown();
    await user.dblClick(screen.getByRole("button", { name: "Install Speech model: small" }));
    await screen.findByRole("progressbar", { name: /Installing Speech model: small/ });
    expect(svc.state.requests.filter((r) => r === "POST /tools/speech-small/install")).toHaveLength(1);
  });

  it("after a cancel it re-reads the catalogue and says what is installed now, never 'nothing was changed'", async () => {
    const { user, svc } = await shown();
    await user.click(screen.getByRole("button", { name: "Install Video downloader" }));
    await screen.findByRole("progressbar", { name: /Installing Video downloader/ });
    // yt-dlp arrived before the cancel; deno did not.
    const vd = svc.state.tools.find((t) => t.id === "video-downloader")!;
    vd.managed = true;
    vd.remainingSize = 40_000_000;
    vd.components = vd.components.map((c) => (c.id === "yt-dlp" ? { ...c, installed: true, usable: true, source: "managed" as const } : c));
    const reads = svc.state.requests.filter((r) => r === "GET /tools").length;
    const live = screen.getByRole("status", { name: "Tool progress" });
    // Every time the live region is written, note it: "Stopping" must be said once, not on every poll (N3).
    const spoken: string[] = [];
    const watch = new MutationObserver(() => spoken.push(live.textContent ?? ""));
    watch.observe(live, { childList: true, subtree: true, characterData: true });
    await user.click(within(card("Video downloader")).getByRole("button", { name: "Cancel installing Video downloader" }));
    // Until the media helper answers: "Stopping…", announced once, and no second Cancel.
    await waitFor(() => expect(within(card("Video downloader")).getByText("Stopping…")).toBeTruthy());
    expect(within(card("Video downloader")).queryByRole("button", { name: /Cancel/ })).toBeNull();
    await waitFor(() => expect(live.textContent).toBe("Stopping Video downloader."));
    const polls = svc.state.requests.length;
    await waitFor(() => expect(svc.state.requests.length).toBeGreaterThan(polls + 8)); // several polls while stopping
    watch.disconnect();
    expect(spoken.filter((t) => t === "Stopping Video downloader.")).toHaveLength(1);
    svc.finish(svc.jobOf("video-downloader")!.jobId, "cancelled");
    await waitFor(() => expect(svc.state.requests.filter((r) => r === "GET /tools").length).toBeGreaterThan(reads));
    const c = card("Video downloader");
    await waitFor(() => expect(within(c).getByText(/Stopped/)).toBeTruthy());
    const said = within(c).getByText(/Stopped/).textContent!;
    expect(said).not.toMatch(/Nothing was changed/i);
    expect(said).toMatch(/Video downloader \(yt-dlp\) is installed/);
    expect(said).toMatch(/JavaScript runtime \(deno\) is not/);
    // The leftover part can be removed, and the rest installed.
    expect(within(c).getByRole("button", { name: "Remove Video downloader" })).toBeTruthy();
    expect(within(c).getByRole("button", { name: "Install Video downloader" })).toBeTruthy();
  });

  it("a cancel that left nothing behind says so from the catalogue", async () => {
    const { user, svc } = await shown();
    await user.click(screen.getByRole("button", { name: "Install Speech model: small" }));
    await screen.findByRole("progressbar", { name: /Installing Speech model: small/ });
    await user.click(within(card("Speech model: small")).getByRole("button", { name: "Cancel installing Speech model: small" }));
    const job = svc.jobOf("speech-small")!;
    await waitFor(() => expect(svc.state.requests).toContain(`POST /tools/jobs/${job.jobId}/cancel`));
    svc.finish(job.jobId, "cancelled");
    await waitFor(() => expect(within(card("Speech model: small")).getByText(/Stopped.*is not installed/)).toBeTruthy());
    expect(within(card("Speech model: small")).queryByRole("progressbar")).toBeNull();
  });

  it("an install that completed before the stop took effect says it is installed and offers Remove", async () => {
    const { user, svc } = await shown();
    await user.click(screen.getByRole("button", { name: "Install Image downloader" }));
    await screen.findByRole("progressbar", { name: /Installing Image downloader/ });
    await user.click(within(card("Image downloader")).getByRole("button", { name: "Cancel installing Image downloader" }));
    await waitFor(() => expect(within(card("Image downloader")).getByText("Stopping…")).toBeTruthy());
    svc.finish(svc.jobOf("image-downloader")!.jobId, "done");
    const c = () => card("Image downloader");
    await waitFor(() => expect(within(c()).getByText(/It finished before the stop took effect\. Image downloader is installed\./)).toBeTruthy());
    expect(within(c()).getByText("Installed")).toBeTruthy();
    expect(within(c()).getByRole("button", { name: "Remove Image downloader" })).toBeTruthy();
    // The live region is written by an effect, one render after the card's own sentence: wait for it.
    await waitFor(() => expect(screen.getByRole("status", { name: "Tool progress" }).textContent).toMatch(/finished before the stop took effect/));
  });

  it("a stop the media helper did not confirm is said plainly, with what the catalogue shows, and nothing is retried", async () => {
    const { user, svc } = await shown();
    await user.click(screen.getByRole("button", { name: "Install Speech model: small" }));
    await screen.findByRole("progressbar", { name: /Installing Speech model: small/ });
    await user.click(within(card("Speech model: small")).getByRole("button", { name: "Cancel installing Speech model: small" }));
    svc.finish(svc.jobOf("speech-small")!.jobId, "failed", { code: "CANCEL_UNCONFIRMED", message: "The media helper did not confirm that it stopped. Check the tools list to see whether the tool is installed." });
    const alert = await within(card("Speech model: small")).findByRole("alert");
    expect(alert.textContent).toMatch(/did not confirm that it stopped/);
    await waitFor(() => expect(alert.textContent).toMatch(/Speech model: small is not installed/));
    expect(within(alert).queryByRole("button")).toBeNull();
    expect(svc.state.requests.filter((r) => r === "POST /tools/speech-small/install")).toHaveLength(1);
  });

  it("a media helper that stops after a stop was asked for: the stop is acknowledged, with what is installed, and no install retry (N2)", async () => {
    const { user, svc } = await shown();
    await user.click(screen.getByRole("button", { name: "Install Video downloader" }));
    await screen.findByRole("progressbar", { name: /Installing Video downloader/ });
    await user.click(within(card("Video downloader")).getByRole("button", { name: "Cancel installing Video downloader" }));
    await waitFor(() => expect(within(card("Video downloader")).getByText("Stopping…")).toBeTruthy());
    const vd = svc.state.tools.find((t) => t.id === "video-downloader")!;
    vd.managed = true;
    vd.components = vd.components.map((c) => (c.id === "yt-dlp" ? { ...c, installed: true, usable: true, source: "managed" as const } : c));
    svc.finish(svc.jobOf("video-downloader")!.jobId, "failed", { code: "WORKER_UNAVAILABLE", message: "The media helper stopped before the job finished. Nothing was left half-installed; try again." });
    const c = () => card("Video downloader");
    await waitFor(() => expect(within(c()).getByText(/^The stop was asked for, and the job ended without finishing\./)).toBeTruthy());
    const said = within(c()).getByText(/^The stop was asked for/).textContent!;
    expect(said).toMatch(/Video downloader \(yt-dlp\) is installed; JavaScript runtime \(deno\) is not installed\./);
    expect(within(c()).queryByRole("button", { name: /Try again/ })).toBeNull();
    expect(within(c()).getByRole("button", { name: "Remove Video downloader" })).toBeTruthy();
  });

  it("a remove offers no Cancel (it cannot be stopped)", async () => {
    const tools = catalogue().map((t) => (t.id === "image-downloader" ? { ...t, installed: true, usable: true, managed: true, remainingSize: 0 } : t));
    const { user } = await shown(toolsService({ tools }));
    await user.click(within(card("Image downloader")).getByRole("button", { name: "Remove Image downloader" }));
    await screen.findByRole("progressbar", { name: /Removing Image downloader/ });
    expect(within(card("Image downloader")).queryByRole("button", { name: /Cancel/ })).toBeNull();
  });

  it("a failed cancel's Try again retries the cancel, never the install (I4)", async () => {
    const { user, svc } = await shown();
    await user.click(screen.getByRole("button", { name: "Install Speech model: medium" }));
    await screen.findByRole("progressbar", { name: /Installing Speech model: medium/ });
    const job = svc.jobOf("speech-medium")!;
    svc.state.failNextCancel = { status: 503, code: "WORKER_UNAVAILABLE", message: "The media helper is not running." };
    await user.click(within(card("Speech model: medium")).getByRole("button", { name: "Cancel installing Speech model: medium" }));
    const alert = await within(card("Speech model: medium")).findByRole("alert");
    expect(alert.textContent).toMatch(/could not be stopped/i);
    await user.click(within(alert).getByRole("button", { name: "Try again: cancel installing Speech model: medium" }));
    await waitFor(() => expect(svc.state.requests.filter((r) => r === `POST /tools/jobs/${job.jobId}/cancel`)).toHaveLength(2));
    expect(svc.state.requests.filter((r) => r === "POST /tools/speech-medium/install")).toHaveLength(1);
  });

  it("a cancel of a job that had already ended re-reads the catalogue and starts nothing", async () => {
    const { user, svc } = await shown();
    await user.click(screen.getByRole("button", { name: "Install Speech model: medium" }));
    await screen.findByRole("progressbar", { name: /Installing Speech model: medium/ });
    svc.state.failNextCancel = { status: 404, code: "NOT_FOUND", message: "That tool job was not found." };
    await user.click(within(card("Speech model: medium")).getByRole("button", { name: "Cancel installing Speech model: medium" }));
    const alert = await within(card("Speech model: medium")).findByRole("alert");
    expect(alert.textContent).toMatch(/had already ended/);
    expect(within(alert).queryByRole("button")).toBeNull();
    expect(svc.state.requests.filter((r) => r.startsWith("POST /tools/speech-medium"))).toHaveLength(1);
  });

  it("a running install is shown again after leaving the screen and coming back (or a reload)", async () => {
    const svc = toolsService();
    const { user, view } = await shown(svc);
    await user.click(screen.getByRole("button", { name: "Install Image downloader" }));
    await screen.findByRole("progressbar", { name: /Installing Image downloader/ });
    svc.progress(svc.jobOf("image-downloader")!.jobId, 0.4);
    view.unmount();
    render(<ToolsSetup api={makeApi()} pollMs={20} />);
    const bar = await screen.findByRole("progressbar", { name: /Installing Image downloader/ });
    expect(Number(bar.getAttribute("value"))).toBeCloseTo(40, 0);
    svc.finish(svc.jobOf("image-downloader")!.jobId);
    await waitFor(() => expect(within(card("Image downloader")).getByText("Installed")).toBeTruthy());
  });

  it("a failed install says why in plain words and Try again repeats the install", async () => {
    const { user, svc } = await shown();
    await user.click(screen.getByRole("button", { name: `Install ${FFMPEG}` }));
    await screen.findByRole("progressbar", { name: /Installing Video tools/ });
    svc.finish(svc.jobOf("ffmpeg")!.jobId, "failed", { code: "TOOL_CHECKSUM_MISMATCH", message: "The downloaded file did not match its published checksum, so it was not installed. Try again later." });
    const alert = await within(card(FFMPEG)).findByRole("alert");
    expect(alert.textContent).toMatch(/did not match its published checksum/);
    expect(alert.textContent).not.toMatch(/TOOL_/);
    await user.click(within(card(FFMPEG)).getByRole("button", { name: `Try again: install ${FFMPEG}` }));
    await waitFor(() => expect(svc.state.requests.filter((r) => r === "POST /tools/ffmpeg/install")).toHaveLength(2));
    await screen.findByRole("progressbar", { name: /Installing Video tools/ });
  });

  it("a refused request says why in plain words, without the helper's start-up text, and Try again repeats it", async () => {
    const { user, svc } = await shown();
    svc.state.failNextPost = { status: 503, code: "WORKER_UNAVAILABLE", message: "The media helper is not running.", reason: "spawn /Users/ana/app/python ENOENT" };
    await user.click(screen.getByRole("button", { name: "Install Speech model: small" }));
    const alert = await within(card("Speech model: small")).findByRole("alert");
    expect(alert.textContent).toMatch(/media helper/);
    expect(alert.textContent).not.toMatch(/ENOENT|\/Users/);
    await user.click(within(card("Speech model: small")).getByRole("button", { name: "Try again: install Speech model: small" }));
    await screen.findByRole("progressbar", { name: /Installing Speech model: small/ });
  });

  it("an installed tool the app manages offers Update and Remove", async () => {
    const tools = catalogue();
    Object.assign(tools.find((t) => t.id === "video-downloader")!, { installed: true, usable: true, managed: true, remainingSize: 0 });
    const { user, svc } = await shown(toolsService({ tools }));
    const c = card("Video downloader");
    expect(within(c).getByText("Installed")).toBeTruthy();
    expect(within(c).queryByRole("button", { name: /^Install/ })).toBeNull();
    await user.click(within(c).getByRole("button", { name: "Update Video downloader" }));
    await waitFor(() => expect(svc.state.requests).toContain("POST /tools/video-downloader/update"));
    svc.finish(svc.jobOf("video-downloader")!.jobId);
    await waitFor(() => expect(within(card("Video downloader")).getByRole("button", { name: "Remove Video downloader" })).toBeTruthy());
    await user.click(within(card("Video downloader")).getByRole("button", { name: "Remove Video downloader" }));
    await waitFor(() => expect(svc.state.requests).toContain("POST /tools/video-downloader/remove"));
  });

  it("a tool found on this computer (not the app's own copy) is shown installed with no Remove", async () => {
    await shown(toolsService({ tools: onComputer(catalogue(), "ffmpeg") }));
    const c = card(FFMPEG);
    expect(within(c).getByText("Installed")).toBeTruthy();
    expect(within(c).getByText(/found on this computer/i)).toBeTruthy();
    expect(within(c).queryByRole("button", { name: /Remove/ })).toBeNull();
  });

  it("a catalogue that cannot be read says so in plain words and offers to try again", async () => {
    const svc = toolsService();
    svc.state.failCatalogue = { status: 503, code: "WORKER_UNAVAILABLE", message: "The media helper could not be started." };
    server.use(...svc.handlers);
    const user = userEvent.setup();
    render(<ToolsSetup api={makeApi()} pollMs={20} />);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/media helper/i);
    delete svc.state.failCatalogue;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByRole("region", { name: "Video downloader" });
  });

  it("an older catalogue reading that answers after a newer one is dropped (it would undo 'Installed')", async () => {
    const { user, svc } = await shown();
    await user.click(screen.getByRole("button", { name: `Install ${FFMPEG}` }));
    await user.click(screen.getByRole("button", { name: "Install Image downloader" }));
    await screen.findByRole("progressbar", { name: /Installing Image downloader/ });
    // The reading that follows ffmpeg's end is held, and answers late with what was true before.
    let release!: () => void;
    const before = catalogue().map((t) => (t.id === "ffmpeg" ? { ...t, installed: true, usable: true, managed: true, remainingSize: 0 } : t));
    svc.state.gates.push({ wait: new Promise<void>((r) => (release = r)), body: { platform: "linux-x64", tools: before, jobs: [] } });
    svc.finish(svc.jobOf("ffmpeg")!.jobId);
    await waitFor(() => expect(svc.state.gates).toHaveLength(0));
    svc.finish(svc.jobOf("image-downloader")!.jobId);
    await waitFor(() => expect(within(card("Image downloader")).getByText("Installed")).toBeTruthy());
    release();
    await new Promise((r) => setTimeout(r, 100));
    expect(within(card("Image downloader")).getByText("Installed")).toBeTruthy();
    expect(within(card("Image downloader")).queryByRole("progressbar")).toBeNull();
  });

  it("brings the named tool into view and focus when the address names one", async () => {
    await shown(toolsService(), { focusTool: "ffmpeg" });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: FFMPEG })));
  });
});

describe("the optional browser for saving web pages", () => {
  const browser = "Browser for saving web pages";
  const download = `Install ${browser}`;
  const restart = "The app could not confirm whether the browser change finished. Quit and reopen the app, then check Optional tools.";

  const purpose = "Opens a web address you paste on the Capture screen in a separate browser, signed out and with nothing of yours, and saves a picture of the whole page, a PDF and its text (Chrome Headless Shell, from Chrome for Testing).";
  const without = "Web pages cannot be saved from a pasted address; they can still be saved with the browser extension.";
  const notice = "This browser is published by Google under the Chromium licences for automated use. The app downloads the exact version it was built with and checks it before every use.";
  const service = (installed = false, extra: Partial<ToolInfo> = {}) => toolsService({ tools: [...catalogue(), {
    ...catalogue()[0]!, id: "page-browser", group: "capture", name: browser, purpose, without, notice,
    installed, usable: installed, managed: installed, downloadSize: 105_000_000, remainingSize: installed ? 0 : 105_000_000, sizeApproximate: true,
    components: [{ ...catalogue()[0]!.components[0]!, id: "page-browser", name: browser, installed, usable: installed, hosts: ["storage.googleapis.com"] }],
    ...extra,
  }] });

  it("keeps the eight distinct real browser errors and drops the trial-only ones and requests", () => {
    expect(isToolId("page-browser")).toBe(true);
    expect(Object.keys(PAGE_TRIAL_ERRORS).sort()).toEqual(["changed", "killed", "no-answer", "not-executable", "not-installed", "outdated", "quarantined", "wrong-arch"]);
    expect(new Set(Object.values(PAGE_TRIAL_ERRORS)).size).toBe(8);
    expect(makeApi()).not.toHaveProperty("startTrial");
    expect(makeApi()).not.toHaveProperty("trialStatus");
  });

  it("lists the browser under Saving from the web with its catalogue wording and no trial or automatic download", async () => {
    const { svc, view } = await shown(service(), { focusTool: "page-browser" });
    const group = screen.getByRole("region", { name: "Saving from the web" });
    const tool = within(group).getByRole("region", { name: browser });
    await waitFor(() => expect(document.activeElement).toBe(within(tool).getByRole("heading", { name: browser, level: 3 })));
    for (const words of [purpose, without, notice, "Downloads from: storage.googleapis.com"]) {
      expect(within(tool).getByText(words).dir).toBe("auto");
    }
    expect(tool.textContent).toContain("Download size: about 105 MB");
    expect(view.container.textContent).not.toMatch(/trial|example\.com|try it again/i);
    expect(within(tool).getByRole("button", { name: download })).toBeTruthy();
    expect(svc.state.requests).toEqual(["GET /tools"]);
  });

  it("installs once on request, recovers progress after remount and removes without opening a page", async () => {
    const { svc, view } = await shown(service());
    const button = screen.getByRole("button", { name: download });
    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    await screen.findByRole("progressbar", { name: `Installing ${browser}` });
    view.unmount();
    svc.progress("job-1", 0.45);
    const { user } = await shown(svc);
    await within(card(browser)).findByText("Installing… 45%");
    svc.finish("job-1");
    await within(card(browser)).findByText("Installed");
    await user.click(within(card(browser)).getByRole("button", { name: `Remove ${browser}` }));
    await within(card(browser)).findByRole("progressbar", { name: `Removing ${browser}` });
    expect(within(card(browser)).queryByRole("button")).toBeNull();
    svc.finish("job-2");
    await within(card(browser)).findByText("Not installed");
    expect(svc.state.requests.filter((r) => r.startsWith("POST"))).toEqual(["POST /tools/page-browser/install", "POST /tools/page-browser/remove"]);
  });

  it("uses the catalogue size in P25 and offers an update without conflicting reinstall advice", async () => {
    const { svc, user } = await shown(service(true, { usable: false, updateAvailable: true, downloadSize: 132_000_000 }));
    const c = within(card(browser));
    const outdated = PAGE_TRIAL_ERRORS.outdated.replace("{size}", "132 MB");
    expect(c.getByText(outdated).dir).toBe("auto");
    expect(c.queryByText("Remove it and install it again.")).toBeNull();
    await user.click(c.getByRole("button", { name: `Update ${browser}` }));
    await c.findByRole("progressbar");
    svc.state.tools.find((t) => t.id === "page-browser")!.updateAvailable = false;
    svc.finish("job-1");
    await c.findByText("Installed");
    expect(c.queryByText(outdated)).toBeNull();
    expect(svc.state.requests.filter((r) => r.startsWith("POST"))).toEqual(["POST /tools/page-browser/update"]);
  });

  it.each(["install", "update"])("refreshes when Cancel finds a completed browser %s before the next poll", async (action) => {
    const update = action === "update";
    const { svc, user } = await shown(service(update, { usable: false, updateAvailable: update }), { pollMs: 60_000 });
    const c = within(card(browser));
    await user.click(c.getByRole("button", { name: update ? `Update ${browser}` : download }));
    const cancel = await c.findByRole("button", { name: /^Cancel/ });
    svc.state.tools.find((t) => t.id === "page-browser")!.updateAvailable = false;
    svc.finish("job-1");
    await user.click(cancel);
    await c.findByText("Installed");
    expect(c.queryByText(PAGE_TRIAL_ERRORS.outdated.replace("{size}", "105 MB"))).toBeNull();
    expect(c.queryByRole("button", { name: download })).toBeNull();
    expect(c.getByRole("button", { name: `Remove ${browser}` })).toBeTruthy();
    expect(svc.state.requests).toEqual(["GET /tools", `POST /tools/page-browser/${action}`, "POST /tools/jobs/job-1/cancel", "GET /tools"]);
  });

  it("withholds stale browser actions until the catalogue confirms the polled result, even across another start", async () => {
    const { svc, user } = await shown(service());
    const c = within(card(browser));
    await user.click(c.getByRole("button", { name: download }));
    await c.findByRole("progressbar");
    let release!: () => void;
    svc.state.holdCatalogue = new Promise((resolve) => (release = resolve));
    onTestFinished(() => release());
    svc.finish("job-1");
    await waitFor(() => expect(svc.state.requests.filter((r) => r === "GET /tools")).toHaveLength(2));
    expect(c.queryByRole("button")).toBeNull();
    expect(c.queryByText("Not installed")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Install Image downloader" }));
    await screen.findByRole("progressbar", { name: "Installing Image downloader" });
    release();
    await c.findByText("Installed");
    expect(c.getByRole("button", { name: `Remove ${browser}` })).toBeTruthy();
    expect(screen.getByRole("progressbar", { name: "Installing Image downloader" })).toBeTruthy();
  });

  it("offers a catalogue retry after a failed refresh without offering the stale browser install", async () => {
    const { svc, user } = await shown(service());
    const c = within(card(browser));
    await user.click(c.getByRole("button", { name: download }));
    await c.findByRole("progressbar");
    svc.state.failCatalogue = { status: 503, code: "WORKER_UNAVAILABLE", message: "The media helper is not running." };
    svc.finish("job-1");
    const error = await screen.findByRole("alert");
    expect(c.queryByRole("button")).toBeNull();
    delete svc.state.failCatalogue;
    await user.click(within(error).getByRole("button"));
    await c.findByText("Installed");
    expect(c.getByRole("button", { name: `Remove ${browser}` })).toBeTruthy();
  });

  it("offers an explicit retry after an ordinary conflict or a confirmed failed download", async () => {
    const { svc, user } = await shown(service());
    const waiting = "This tool is being changed already. Wait until that has finished.";
    svc.state.failNextPost = { status: 409, code: "CONFLICT", message: waiting };
    const c = within(card(browser));
    await user.click(c.getByRole("button", { name: download }));
    expect((await c.findByRole("alert")).textContent).toContain(waiting);
    expect(svc.state.jobs).toHaveLength(0);
    const retry = `Try again: install ${browser}`;
    await user.click(c.getByRole("button", { name: retry }));
    await c.findByRole("progressbar");
    svc.finish("job-1", "failed", { code: "BROWSER_KILLED", message: PAGE_TRIAL_ERRORS.killed });
    await c.findByText(PAGE_TRIAL_ERRORS.killed);
    await user.click(c.getByRole("button", { name: retry }));
    await c.findByRole("progressbar");
    svc.finish("job-2");
    await c.findByText("Installed");
    expect(svc.state.jobs.map((j) => j.action)).toEqual(["install", "install"]);
    expect(svc.state.requests.filter((r) => r.startsWith("POST"))).toEqual(Array(3).fill("POST /tools/page-browser/install"));
  });

  it.each([
    { code: "TOOL_WRITE_FAILED", cancelRequested: false },
    { code: "TOOL_WRITE_FAILED", cancelRequested: true },
    { code: "CANCEL_UNCONFIRMED", cancelRequested: true },
  ])("shows the restart notice for $code after an install (stop requested: $cancelRequested)", async ({ code, cancelRequested }) => {
    const { svc, user } = await shown(service());
    await user.click(screen.getByRole("button", { name: download }));
    const live = screen.getByRole("status", { name: "Tool progress" });
    await waitFor(() => expect(live.textContent).toBe(`Installing ${browser} started.`));
    if (cancelRequested) {
      await user.click(within(card(browser)).getByRole("button", { name: `Cancel installing ${browser}` }));
      await within(card(browser)).findByText("Stopping…");
    }
    const error = { code, message: "unsafe /Users/ana/tools", restartRequired: true as const };
    svc.finish(svc.jobOf("page-browser")!.jobId, "failed", error);
    const alert = await waitFor(() => within(card(browser)).getByRole("alert"));
    expect(alert.textContent).toBe(restart);
    expect(within(alert).getByText(restart).dir).toBe("auto");
    expect(card(browser).textContent).not.toMatch(/stopped|without finishing|What is on this computer now/i);
    expect(live.textContent).not.toMatch(/did not finish|was stopped|is installed/i);
    expect(within(card(browser)).getByRole("heading", { level: 3 })).toBeTruthy();
    expect(within(card(browser)).queryByRole("button")).toBeNull();
    expect(svc.state.requests).not.toContain("POST /tools/page-browser/trial");
  });

  it("keeps the restart notice when the running cancel reply arrives after the final poll", async () => {
    const api = makeApi();
    const cancel = api.cancel;
    let release!: () => void;
    api.cancel = async (...args) => {
      const reply = await cancel(...args);
      await new Promise<void>((resolve) => (release = resolve));
      return reply;
    };
    const { svc, user } = await shown(service(), { api });
    await user.click(screen.getByRole("button", { name: download }));
    await user.click(await screen.findByRole("button", { name: `Cancel installing ${browser}` }));
    await waitFor(() => expect(release).toBeDefined());
    const error = { code: "CANCEL_UNCONFIRMED", message: restart, restartRequired: true as const };
    svc.finish(svc.jobOf("page-browser")!.jobId, "failed", error);
    await screen.findByText(restart);
    vi.spyOn(api, "job").mockImplementation(() => new Promise(() => {}));
    await act(async () => release());
    expect(within(card(browser)).getByRole("alert").textContent).toBe(restart);
    expect(card(browser).textContent).not.toMatch(/Stopping…|Not installed/);
  });

  it.each([
    { installed: false, button: download, action: "install" },
    { installed: true, button: `Update ${browser}`, action: "update" },
    { installed: true, button: `Remove ${browser}`, action: "remove" },
  ])("uses the same restart notice when a later $action is refused", async ({ installed, button, action }) => {
    const { svc, user, view } = await shown(service(installed));
    svc.state.failNextPost = { status: 409, code: "CONFLICT", message: "unsafe /Users/ana/tools", reason: "browser-restart-required" };
    await user.click(screen.getByRole("button", { name: button }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(restart);
    expect(within(alert).getByText(restart).dir).toBe("auto");
    expect(within(card(browser)).getByRole("heading", { level: 3 })).toBeTruthy();
    expect(within(card(browser)).queryByRole("button")).toBeNull();
    expect(svc.state.requests).toContain(`POST /tools/page-browser/${action}`);
    await waitFor(() => expect(document.activeElement).toBe(within(card(browser)).getByRole("heading")));
    view.unmount();
    await shown(svc);
    expect((screen.getByRole("button", { name: button }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("the optional tools screen: a first read that never settles (FR-756, R584, R586)", () => {
  const NO_ANSWER = "The library service did not answer in time.";
  const UNREACHABLE = "The library service could not be reached.";
  const tryAgain = () => screen.queryByRole("button", { name: "Try again" });
  const alerts = () => screen.queryAllByRole("alert").map((a) => a.textContent);

  it("is given up at the limit: the alert (its sentence alone) and “Try again”; pressed, it reads again, the loading words meanwhile, and the tools are shown with focus kept", async () => {
    const svc = toolsService();
    svc.state.gates.push({ wait: hang() }, { wait: hang() });
    server.use(...svc.handlers);
    render(<ToolsSetup api={makeApi()} pollMs={20} firstReadMs={300} />);
    expect(screen.getByText("Reading the list of tools…")).toBeTruthy();
    await screen.findByRole("button", { name: "Try again" }, { timeout: 5000 });
    expect(alerts()).toEqual([`${NO_ANSWER}Try again`]);
    expect(screen.queryByText("Reading the list of tools…")).toBeNull();
    await userEvent.setup().click(tryAgain()!);
    expect(screen.getByText("Reading the list of tools…")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1, name: "Optional tools" }));
    await screen.findByRole("button", { name: "Try again" }, { timeout: 5000 });
    await userEvent.setup().click(tryAgain()!);
    await screen.findByRole("region", { name: "Video downloader" });
    expect(tryAgain()).toBeNull();
    expect(alerts()).toEqual([]);
    expect(svc.state.requests.filter((r) => r === "GET /tools")).toHaveLength(3);
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1, name: "Optional tools" }));
  });

  it("a read that FAILS says what it said before, with “Try again”", async () => {
    server.use(http.get(url("/tools"), () => HttpResponse.error()));
    render(<ToolsSetup api={makeApi()} pollMs={20} firstReadMs={300} />);
    await screen.findByRole("button", { name: "Try again" });
    expect(alerts()).toEqual([`${UNREACHABLE}Try again`]);
  });
});

describe("the optional tools screen: a late answer after “Try again”, and an answered failure after a give-up (FR-756, R605 M11)", () => {
  const NO_ANSWER = "The library service did not answer in time.";
  const tryAgain = () => screen.queryByRole("button", { name: "Try again" });
  const alerts = () => screen.queryAllByRole("alert").map((a) => a.textContent ?? "");

  it("a late answer of the read given up, after “Try again”, changes nothing (its request was cancelled)", async () => {
    server.use(...toolsService().handlers);
    const asks = asksInTurn(url("/tools"), ["late", "hold"], () => undefined);
    server.use(asks.handler);
    render(<ToolsSetup api={makeApi()} pollMs={20} firstReadMs={300} />);
    await screen.findByRole("button", { name: "Try again" }, { timeout: 5000 });
    expect(asks.signals[0]!.aborted).toBe(true);
    await userEvent.setup().click(tryAgain()!);
    await waitFor(() => expect(asks.count()).toBe(2));
    asks.release();
    await new Promise((r) => setTimeout(r, 150));
    expect(screen.queryByRole("region", { name: "Video downloader" })).toBeNull();
    expect(screen.queryByText("Reading the list of tools…")).toBeTruthy();
    expect(alerts().some((a) => a.includes(NO_ANSWER))).toBe(false);
  });

  it("an answered failure after a give-up takes the give-up's sentence away (rule ii)", async () => {
    server.use(...toolsService().handlers);
    const asks = asksInTurn(url("/tools"), ["hold", "refuse"]);
    server.use(asks.handler);
    render(<ToolsSetup api={makeApi()} pollMs={20} firstReadMs={300} />);
    await screen.findByRole("button", { name: "Try again" }, { timeout: 5000 });
    expect(alerts().some((a) => a.includes(NO_ANSWER))).toBe(true);
    await userEvent.setup().click(tryAgain()!);
    await waitFor(() => expect(asks.count()).toBe(2));
    await waitFor(() => expect(alerts().length).toBeGreaterThan(0));
    // The tools screen offers "Try again" on any failed read (as before FR-756).
    expect(alerts().some((a) => a.includes(REFUSED_READ))).toBe(true);
    expect(alerts().some((a) => a.includes(NO_ANSWER))).toBe(false);
  });
});

describe("keeping the Mac awake, on the optional tools screen (whole channels, Task 9)", () => {
  const LABEL = "Keep this Mac awake while downloads or transcriptions run";

  it('the Optional tools screen shows "Keep this Mac awake while downloads or transcriptions run", on by default, and saves it', async () => {
    const m = mockBackground({ noEvents: true, holdSwitches: true }, BASE);
    server.use(...m.handlers);
    await shown(toolsService(), { background: backgroundApi(makeClient()) });
    const section = screen.getByRole("region", { name: "While downloads or transcriptions run" });
    const box = (await within(section).findByRole("checkbox", { name: LABEL })) as HTMLInputElement;
    await waitFor(() => expect(box.checked).toBe(true));
    expect(box.disabled).toBe(false);
    expect(within(section).getByText("The screen may still switch off. Closing the lid still puts the Mac to sleep; downloads and transcriptions carry on when it wakes.")).toBeTruthy();
    expect(box.getAttribute("aria-describedby")).toBeTruthy();
    await userEvent.click(box);
    // Saving: one request per change, the box disabled meanwhile.
    await waitFor(() => expect(m.count("PUT /settings/background")).toBe(1));
    expect(box.disabled).toBe(true);
    expect(box.checked).toBe(false);
    await userEvent.click(box);
    expect(m.count("PUT /settings/background")).toBe(1);
    m.release();
    await waitFor(() => expect(box.disabled).toBe(false));
    expect(box.checked).toBe(false);
    expect(m.bodies("PUT /settings/background")).toEqual([{ keepAwake: false }]);
    expect(m.count("GET /settings/background")).toBe(1);
  });

  it("a failed save of keeping awake puts the switch back and says so", async () => {
    const m = mockBackground(
      { noEvents: true, settingsAnswer: () => HttpResponse.json({ error: { code: "INTERNAL", message: "The setting could not be saved." } }, { status: 500 }) },
      BASE,
    );
    server.use(...m.handlers);
    await shown(toolsService(), { background: backgroundApi(makeClient()) });
    const box = (await screen.findByRole("checkbox", { name: LABEL })) as HTMLInputElement;
    await waitFor(() => expect(box.checked).toBe(true));
    await userEvent.click(box);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("The setting could not be saved.");
    expect(box.checked).toBe(true);
    expect(box.disabled).toBe(false);
    expect(m.count("PUT /settings/background")).toBe(1);
  });

  const SECTION = "While downloads or transcriptions run";
  const dropFocus = (el: HTMLInputElement) => {
    el.disabled = false;
    el.blur();
    el.disabled = true;
  };

  it("a failed first read of keeping awake says so, with Try again; pressed, it reads again and the switch is shown (R684)", async () => {
    const m = mockBackground(
      { noEvents: true, extra: [http.get(`${BASE}/settings/background`, () => HttpResponse.json({ error: { code: "INTERNAL", message: "Something went wrong." } }, { status: 500 }), { once: true })] },
      BASE,
    );
    server.use(...m.handlers);
    await shown(toolsService(), { background: backgroundApi(makeClient()) });
    const section = screen.getByRole("region", { name: SECTION });
    const alert = await within(section).findByRole("alert");
    expect(alert.textContent).toBe("This setting could not be read.Try again");
    const box = within(section).getByRole("checkbox", { name: LABEL }) as HTMLInputElement;
    expect(box.disabled).toBe(true);
    await userEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(box.disabled).toBe(false));
    expect(box.checked).toBe(true);
    expect(within(section).queryByRole("alert")).toBeNull();
    expect(m.count("GET /settings/background")).toBe(1);
    // Focus, which was on "Try again", went to the section's heading, not to the page.
    expect(document.activeElement).toBe(within(section).getByRole("heading", { level: 2, name: SECTION }));
  });

  it("a first read of keeping awake that never answers is given up at the screen's first-read limit, with Try again (R684)", async () => {
    const m = mockBackground({ noEvents: true, holdReads: true }, BASE);
    server.use(...m.handlers);
    await shown(toolsService(), { background: backgroundApi(makeClient()), firstReadMs: 300 });
    const section = screen.getByRole("region", { name: SECTION });
    const alert = await within(section).findByRole("alert", {}, { timeout: 5000 });
    expect(alert.textContent).toBe("This setting could not be read.Try again");
    expect(m.count("GET /settings/background")).toBe(1);
    m.release();
    await userEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    const box = within(section).getByRole("checkbox", { name: LABEL }) as HTMLInputElement;
    await waitFor(() => expect(box.disabled).toBe(false));
    expect(box.checked).toBe(true);
    expect(m.count("GET /settings/background")).toBe(2);
  });

  it("two changes of keeping awake in the same moment send one request (R684)", async () => {
    const m = mockBackground({ noEvents: true }, BASE);
    server.use(...m.handlers);
    await shown(toolsService(), { background: backgroundApi(makeClient()) });
    const box = (await screen.findByRole("checkbox", { name: LABEL })) as HTMLInputElement;
    await waitFor(() => expect(box.disabled).toBe(false));
    // Both changes land before the box re-renders (it is not yet disabled): the synchronous guard holds.
    act(() => {
      fireEvent.click(box);
      fireEvent.click(box);
    });
    await waitFor(() => expect(box.disabled).toBe(false));
    expect(m.bodies("PUT /settings/background")).toEqual([{ keepAwake: false }]);
    expect(box.checked).toBe(false);
  });

  it("focus stays on the switch after a save, and after a failed one (R684)", async () => {
    // Each save is held until the test lets it answer: the first is saved, the second refused.
    const gates: Array<() => void> = [];
    onTestFinished(() => gates.forEach((g) => g()));
    let puts = 0;
    const m = mockBackground(
      {
        noEvents: true,
        extra: [
          http.put(`${BASE}/settings/background`, async ({ request }) => {
            const n = ++puts;
            const body = (await request.json()) as { keepAwake: boolean };
            await new Promise<void>((r) => gates.push(r));
            return n === 1 ? HttpResponse.json(body) : HttpResponse.json({ error: { code: "INTERNAL", message: "The setting could not be saved." } }, { status: 500 });
          }),
        ],
      },
      BASE,
    );
    server.use(...m.handlers);
    await shown(toolsService(), { background: backgroundApi(makeClient()) });
    const box = (await screen.findByRole("checkbox", { name: LABEL })) as HTMLInputElement;
    await waitFor(() => expect(box.disabled).toBe(false));
    for (const outcome of ["saved", "refused"]) {
      await userEvent.click(box);
      await waitFor(() => expect(gates.length).toBe(outcome === "saved" ? 1 : 2));
      expect(box.disabled).toBe(true);
      dropFocus(box);
      expect(document.activeElement).toBe(document.body);
      gates[gates.length - 1]!();
      // The focus itself is waited for (R689), not "enabled" and then focus.
      await waitFor(() => expect(document.activeElement).toBe(box));
      expect(box.disabled).toBe(false);
      // Saved: off now; refused: put back to the saved value (off), with the alert.
      expect(box.checked).toBe(false);
      if (outcome === "refused") expect(screen.getByRole("alert").textContent).toContain("The setting could not be saved.");
    }
  });

  describe("FR-774: a keep-awake setting that cannot be read offers its reset (Task 68's pattern; R692, R693)", () => {
    /** What the service answers when background.json cannot be read (errors.ts, SETTINGS_FILES). */
    const UNREADABLE_FILE = "The setting for keeping this Mac awake could not be read, so it was not changed.";
    const refused = () => HttpResponse.json({ error: { code: "UNAVAILABLE", message: UNREADABLE_FILE, reason: "background" } }, { status: 503 });
    const OFFER = "The setting for keeping this Mac awake on this computer could not be read, so no change can be saved. If this does not go away, reset it.";
    const OPENER = "Reset the setting for keeping this Mac awake…";
    const DIALOG = "Reset the setting for keeping this Mac awake?";

    /** The reset route, counted; `answer` gives its answer (default: reset), held until `gate` settles when given. */
    function resetRoute(answer: (n: number) => Response | undefined = () => undefined) {
      const bodies: unknown[] = [];
      return {
        bodies,
        handler: http.post(`${BASE}/settings/reset`, async ({ request }) => {
          bodies.push(await request.json());
          return answer(bodies.length) ?? HttpResponse.json({ reset: true, keptAs: "background.unreadable-2026-12-01.json" });
        }),
      };
    }

    /** The screen with the switch read (on, the default the service answers for an unreadable file), then a change refused. */
    async function refusedOnce(extra: RequestHandler[] = []) {
      const m = mockBackground({ noEvents: true, settingsAnswer: refused, extra }, BASE);
      server.use(...m.handlers);
      await shown(toolsService(), { background: backgroundApi(makeClient()) });
      const section = screen.getByRole("region", { name: SECTION });
      const box = (await within(section).findByRole("checkbox", { name: LABEL })) as HTMLInputElement;
      await waitFor(() => expect(box.disabled).toBe(false));
      await userEvent.click(box);
      await within(section).findByText(OFFER);
      return { m, section, box };
    }

    it("a change refused because the file cannot be read says so, without the internal word, and offers the reset", async () => {
      const { section, box } = await refusedOnce();
      expect(box.checked).toBe(true);
      expect(box.disabled).toBe(false);
      // ONE alert (as the appearance screen): the service's sentence, then the offer with its button (review Minor 3).
      const texts = within(section).getAllByRole("alert").map((a) => a.textContent);
      expect(texts).toEqual([`${UNREADABLE_FILE}${OFFER}${OPENER}`]);
      expect(within(section).getByRole("alert").contains(within(section).getByRole("button", { name: OPENER }))).toBe(true);
      expect(section.textContent).not.toMatch(/could not be reached|\bbackground\b/);
      expect(within(section).getByRole("button", { name: OPENER })).toBeTruthy();
    });

    it("the reset is confirmed, sends one request for “background” even when pressed twice, and the switch then shows what the service reads; focus goes to the section's heading", async () => {
      const route = resetRoute();
      const reads: Array<() => void> = [];
      onTestFinished(() => reads.forEach((r) => r()));
      let gets = 0;
      // The first read answers the default; the read after the reset is held, then answered "off": shown as read, not assumed.
      const read = http.get(`${BASE}/settings/background`, async () => {
        if (++gets === 1) return HttpResponse.json({ keepAwake: true });
        await new Promise<void>((r) => reads.push(r));
        return HttpResponse.json({ keepAwake: false });
      });
      const { section } = await refusedOnce([route.handler, read]);
      await userEvent.click(within(section).getByRole("button", { name: OPENER }));
      const dialog = await screen.findByRole("dialog", { name: DIALOG });
      expect(dialog.textContent).toContain("This app's setting for keeping this Mac awake on this computer cannot be read. Resetting it puts the setting back to its default, on.");
      expect(dialog.textContent).toContain("The unreadable setting is not deleted: it is kept, renamed, in the app's settings folder.");
      expect(route.bodies).toHaveLength(0);
      // Both presses land before the button re-renders (it is not yet disabled): the synchronous guard holds (R113).
      const confirm = within(dialog).getByRole("button", { name: "Reset the setting" });
      act(() => {
        fireEvent.click(confirm);
        fireEvent.click(confirm);
      });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(route.bodies).toEqual([{ file: "background", confirm: true }]);
      // The read after the reset is on its way: the box shows nothing assumed and cannot be changed.
      await waitFor(() => expect(gets).toBe(2));
      const box = within(section).getByRole("checkbox", { name: LABEL }) as HTMLInputElement;
      expect(box.disabled).toBe(true);
      expect(within(section).queryByText(OFFER)).toBeNull();
      expect(within(section).queryByText(UNREADABLE_FILE)).toBeNull();
      expect(within(section).getByText("The setting for keeping this Mac awake was reset.")).toBeTruthy();
      await waitFor(() => expect(document.activeElement).toBe(within(section).getByRole("heading", { level: 2, name: SECTION })));
      reads.forEach((r) => r());
      await waitFor(() => expect(box.disabled).toBe(false));
      expect(box.checked).toBe(false);
      expect(route.bodies).toHaveLength(1);
    });

    // Only the refusal UNAVAILABLE with reason `background` is about the file (review Minor 1): a service that cannot be
    // reached is also UNAVAILABLE (status 0), and a 503 may carry another reason or none.
    it.each([
      ["the service cannot be reached", () => HttpResponse.error(), "The library service could not be reached."],
      ["a 503 with another reason", () => HttpResponse.json({ error: { code: "UNAVAILABLE", message: "The appearance settings could not be read, so they were not changed.", reason: "appearance" } }, { status: 503 }), "The appearance settings could not be read, so they were not changed."],
      ["a 503 with no reason", () => HttpResponse.json({ error: { code: "UNAVAILABLE", message: "The library is busy. Try again in a moment." } }, { status: 503 }), "The library is busy. Try again in a moment."],
    ])("a change refused because %s offers no reset", async (_name, answer, words) => {
      const m = mockBackground({ noEvents: true, settingsAnswer: answer }, BASE);
      server.use(...m.handlers);
      await shown(toolsService(), { background: backgroundApi(makeClient()) });
      const section = screen.getByRole("region", { name: SECTION });
      const box = (await within(section).findByRole("checkbox", { name: LABEL })) as HTMLInputElement;
      await waitFor(() => expect(box.disabled).toBe(false));
      await userEvent.click(box);
      const alert = await within(section).findByRole("alert");
      await waitFor(() => expect(box.disabled).toBe(false));
      expect(alert.textContent).toContain(words);
      expect(within(section).getAllByRole("alert")).toHaveLength(1);
      expect(within(section).queryByText(OFFER)).toBeNull();
      expect(within(section).queryByRole("button", { name: OPENER })).toBeNull();
      expect(m.bodies("PUT /settings/background")).toEqual([{ keepAwake: false }]);
    });

    it("a reset that fails says so and leaves the offer", async () => {
      const route = resetRoute(() => HttpResponse.json({ error: { code: "INTERNAL", message: "Something went wrong." } }, { status: 500 }));
      const { section } = await refusedOnce([route.handler]);
      const opener = within(section).getByRole("button", { name: OPENER });
      await userEvent.click(opener);
      const dialog = await screen.findByRole("dialog", { name: DIALOG });
      await userEvent.click(within(dialog).getByRole("button", { name: "Reset the setting" }));
      expect((await within(dialog).findByRole("alert")).textContent).toContain("Something went wrong.");
      expect(route.bodies).toHaveLength(1);
      await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(within(section).getByText(OFFER)).toBeTruthy();
      expect(document.activeElement).toBe(within(section).getByRole("button", { name: OPENER }));
      expect(within(section).queryByText("The setting for keeping this Mac awake was reset.")).toBeNull();
    });

    it("FR-779: a reset the service refused in its own words (503) says them alone: no “could not be reached”, no reason word", async () => {
      const route = resetRoute(() => HttpResponse.json({ error: { code: "UNAVAILABLE", message: "The setting could not be set aside, so it was not reset.", reason: "background" } }, { status: 503 }));
      const { section } = await refusedOnce([route.handler]);
      await userEvent.click(within(section).getByRole("button", { name: OPENER }));
      const dialog = await screen.findByRole("dialog", { name: DIALOG });
      await userEvent.click(within(dialog).getByRole("button", { name: "Reset the setting" }));
      expect((await within(dialog).findByRole("alert")).textContent).toBe("The setting could not be set aside, so it was not reset.");
    });

    it("FR-779: a change refused by another 503 in the service's own words shows that sentence alone, the whole alert", async () => {
      // A reason the message does not contain (R718), so that a returning reason shows in the alert.
      const answer = () => HttpResponse.json({ error: { code: "UNAVAILABLE", message: "The appearance settings could not be read, so they were not changed.", reason: "closed" } }, { status: 503 });
      const m = mockBackground({ noEvents: true, settingsAnswer: answer }, BASE);
      server.use(...m.handlers);
      await shown(toolsService(), { background: backgroundApi(makeClient()) });
      const section = screen.getByRole("region", { name: SECTION });
      const box = (await within(section).findByRole("checkbox", { name: LABEL })) as HTMLInputElement;
      await waitFor(() => expect(box.disabled).toBe(false));
      await userEvent.click(box);
      const alert = await within(section).findByRole("alert");
      await waitFor(() => expect(box.disabled).toBe(false));
      expect(alert.textContent).toBe("The appearance settings could not be read, so they were not changed.");
    });
  });

  it("each group of tools is a region named by its heading (its label points at an id without spaces) (R684)", async () => {
    await shown();
    const headings = screen.getAllByRole("heading", { level: 2 });
    expect(headings.length).toBeGreaterThan(0);
    for (const h of headings) expect(h.closest("section")).toBe(screen.getByRole("region", { name: h.textContent ?? "" }));
  });

  it("the Video tools group says they also join the best picture and sound when videos are downloaded (R671)", async () => {
    await shown();
    // The group is found by its heading (its section's label points at an id with a space in it, so it has no name).
    const group = screen.getByRole("heading", { level: 2, name: "Video conversion" }).closest("section") as HTMLElement;
    expect(within(group).getByText("Joins the best picture and sound when videos are downloaded, and makes viewing copies of videos, including copies that leave out or coarsen a recorded location.")).toBeTruthy();
    // The fixture carries the worker catalogue's own two sentences (toolpins.py, the ffmpeg tool).
    const c = card(FFMPEG);
    expect(within(c).getByText("Joins the best picture and sound when videos are downloaded, makes viewing copies of videos, and makes copies that leave out or coarsen a recorded location.")).toBeTruthy();
    expect(within(c).getByText(new RegExp(escape('Videos can be downloaded only as ready-made, lower-quality files, and get no viewing copies. Media that carries a location stays "proxy pending" and is left out of exports until ffmpeg is installed.')))).toBeTruthy();
  });
});
