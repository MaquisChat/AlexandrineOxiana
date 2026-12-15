import type { ToolJob, ToolsResponse } from "@ao/shared";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, expect, it, vi } from "vitest";
import { toolsApi } from "../api/tools";
import { transcriptApi } from "../api/transcripts";
import { catalogue, onComputer, toolsService } from "../test/msw-tools";
import { job, serviceErrorBody, transcriptService } from "../test/msw-transcripts";
import { asksInTurn, BASE, server, testClient, url, useMockService } from "../test/service";
import { TranscriptViewer } from "./TranscriptViewer";

useMockService();

afterEach(async () => {
  cleanup();
  // Allow the ticket revocation to reach MSW before its handlers are reset.
  await new Promise((resolve) => setTimeout(resolve, 20));
  vi.restoreAllMocks();
});

const missing = { code: "TOOL_NOT_INSTALLED", reason: "speech-medium", message: "A tool this needs is not installed on this computer." };
const tiny = onComputer(catalogue(), "speech-tiny");
const both = onComputer(tiny, "speech-medium").map((t) =>
  t.id === "speech-medium" ? { ...t, managed: true, components: t.components.map((c) => ({ ...c, source: "managed" as const })) } : t,
);

function viewer(initial = both) {
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  const client = testClient();
  const api = transcriptApi(client);
  const tools = toolsApi(client);
  const read = vi.spyOn(tools, "catalogue");
  const { state, handlers } = toolsService({ tools: initial, base: BASE });
  const svc = transcriptService();
  server.use(...handlers, ...svc.handlers);

  // Simulate a reply already on its way, even if the request is subsequently aborted.
  function holdNext() {
    const snapshot: ToolsResponse = { platform: state.platform, tools: state.tools, jobs: [...state.jobs] };
    let release!: () => void;
    read.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve(snapshot); }));
    return () => act(async () => release());
  }

  async function open({ streamReady = true, firstReadMs = 20_000 } = {}) {
    const view = render(<TranscriptViewer api={api} firstReadMs={firstReadMs} projectId="p1" sourceId="s1" tools={tools} />);
    await screen.findByText("Hello and welcome.");
    await waitFor(() => expect(svc.log.jobReads).toBe(streamReady ? 2 : 1)); // mount and stream open
    expect(svc.streams()).toBe(streamReady ? 1 : 0);
    const picker = screen.getByLabelText<HTMLSelectElement>("Speech model");
    const button = screen.getByRole<HTMLButtonElement>("button", { name: "Re-transcribe" });
    const user = userEvent.setup();
    await user.selectOptions(picker, "tiny");
    await user.selectOptions(picker, "medium");
    return { view, picker, button, user };
  }

  // As in routes/tools.ts, the terminal event carries the job, with no outer "finished" flag.
  function finish(action: ToolJob["action"], status: ToolJob["status"] = "done") {
    const change: ToolJob = {
      jobId: crypto.randomUUID(), toolId: "speech-medium", action, status,
      startedAt: "2026-11-04T10:00:00.000Z", finishedAt: "2026-11-04T10:01:00.000Z",
      progress: status === "done" ? 1 : 0.4,
    };
    if (status === "done") {
      state.tools = action === "remove" ? tiny : both;
      change.result = action === "remove" ? { removed: ["model-medium"] } : { installed: ["model-medium"] };
    } else if (status === "failed") change.error = { code: "TOOL_UPDATE_FAILED", message: "Update failed." };
    state.jobs.push(change);
    act(() => svc.emit("job.progress", { kind: "tool", job: change }));
  }

  return { svc, state, read, holdNext, open, finish, api };
}

it("refreshes after install and removal without losing a manual choice, reloading the transcript or opening another stream", async () => {
  const { svc, read, open, finish } = viewer(tiny);
  const { picker, button, user } = await open();
  const notice = /The speech model “medium” is not installed on this computer/;
  await screen.findByText(notice);
  expect(button.disabled).toBe(true);
  finish("install");
  await waitFor(() => expect(button.disabled).toBe(false));
  expect(picker.selectedOptions[0]?.textContent).toBe("medium");
  expect(screen.queryByText(notice)).toBeNull();

  finish("remove");
  await screen.findByText(notice);
  expect(picker.selectedOptions[0]?.textContent).toBe("medium (not installed)");
  expect(button.disabled).toBe(true);
  await user.click(button);
  expect(svc.log.transcribed).toEqual([]);
  expect(read).toHaveBeenCalledTimes(4);
  expect(svc.log.reads).toEqual(["v1"]);
  expect(svc.log.jobReads).toBe(2);
  expect(svc.streams()).toBe(1);
});

it("ignores a late opening snapshot and a late refresh, and cancels a pending read on leaving", async () => {
  const { read, open, holdNext, finish } = viewer();
  const releaseInitial = holdNext();
  const { picker, button, view } = await open();
  expect(button.disabled).toBe(true);
  finish("remove");
  await waitFor(() => expect(picker.selectedOptions[0]?.textContent).toBe("medium (not installed)"));
  await releaseInitial();
  expect(button.disabled).toBe(true);
  const releaseOlder = holdNext();
  finish("update", "failed");
  await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
  finish("install");
  await waitFor(() => expect(button.disabled).toBe(false));
  await releaseOlder();
  expect(button.disabled).toBe(false);
  expect(picker.selectedOptions[0]?.textContent).toBe("medium");
  const releaseLast = holdNext();
  finish("update", "cancelled");
  await waitFor(() => expect(read).toHaveBeenCalledTimes(5));
  view.unmount();
  expect(read.mock.calls.at(-1)?.[0]?.aborted).toBe(true);
  await releaseLast();
});

it("catches a missed removal on reconnection", async () => {
  const { svc, state, open, read } = viewer();
  const { picker, button } = await open();
  await waitFor(() => expect(button.disabled).toBe(false));
  svc.closeStreams();
  state.tools = tiny;
  await waitFor(() => expect(button.disabled).toBe(true));
  expect(picker.value).toBe("medium");
  expect(read).toHaveBeenCalledTimes(3);
});

it("rereads after a 409 without repeating the request or losing the refusal", async () => {
  const { state, open, read } = viewer();
  const { button, user } = await open();
  await waitFor(() => expect(button.disabled).toBe(false));
  const refuse = vi.fn(() => serviceErrorBody(409, missing.code, missing.message, missing.reason));
  server.use(http.post(url("/projects/p1/sources/s1/transcribe"), refuse));
  state.tools = tiny;
  await user.click(button);
  await screen.findByRole("alert");
  await waitFor(() => expect(button.disabled).toBe(true));
  expect(screen.getByRole("alert").textContent).toContain("so nothing was transcribed with it.");
  expect(screen.getByRole("link", { name: /Install it from the Optional tools screen/ }).getAttribute("href")).toContain("speech-medium");
  await user.click(button);
  expect(refuse).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledTimes(3);
});

it("refreshes for a live missing-model failure, ignoring unrelated jobs and download progress", async () => {
  const { svc, state, open, read } = viewer();
  const { button, user } = await open();
  await waitFor(() => expect(button.disabled).toBe(false));
  await user.click(button);
  await screen.findByText(/Transcribing with the medium model/);
  const running = svc.state.job!;
  const other: ToolJob = { jobId: crypto.randomUUID(), toolId: "ocr", action: "install", status: "done", progress: 1, startedAt: running.startedAt, finishedAt: running.updatedAt };
  act(() => {
    svc.emit("job.progress", { kind: "tool", job: other });
    svc.emit("job.progress", { kind: "tool", job: { ...other, toolId: "speech-small", status: "running", finishedAt: undefined, progress: 0.2 } });
    svc.update({ ...running, sourceId: "other", status: "failed", error: missing });
    svc.update({ ...running, status: "running", progress: 0.3 });
  });
  await screen.findByRole("progressbar", { name: "Transcription in progress" });
  expect(read).toHaveBeenCalledTimes(2);
  state.tools = tiny;
  act(() => svc.update({ ...running, status: "failed", error: missing }));
  await screen.findByRole("alert");
  await waitFor(() => expect(button.disabled).toBe(true));
  expect(read).toHaveBeenCalledTimes(3);
  expect(svc.log.transcribed).toEqual([{ sid: "s1", body: { model: "medium" } }]);
});

it("catches a removal between the opening catalogue and the first event subscription", async () => {
  const { svc, state, read, open } = viewer();
  const stream = asksInTurn(url("/events"), ["late"]);
  server.use(stream.handler);
  const { picker, button, user } = await open({ streamReady: false });
  await waitFor(() => expect(button.disabled).toBe(false));
  expect(stream.count()).toBe(1);
  expect(read).toHaveBeenCalledTimes(1);

  state.tools = tiny;
  stream.release();
  await waitFor(() => expect(svc.log.jobReads).toBe(2));
  await waitFor(() => expect(button.disabled).toBe(true));
  expect(picker.selectedOptions[0]?.textContent).toBe("medium (not installed)");
  expect(read).toHaveBeenCalledTimes(2);
  expect(svc.streams()).toBe(1);
  await user.click(button);
  expect(svc.log.transcribed).toEqual([]);
});

it("checks again when a catalogue already in flight at connection answers with an old snapshot", async () => {
  const { state, read, holdNext, open } = viewer();
  const release = holdNext();
  const { picker, button } = await open();
  expect(read).toHaveBeenCalledTimes(1);
  expect(read.mock.calls[0]?.[0]?.aborted).toBe(false);
  expect(button.disabled).toBe(true);
  state.tools = tiny;
  await release();
  await waitFor(() => expect(picker.selectedOptions[0]?.textContent).toBe("medium (not installed)"));
  expect(button.disabled).toBe(true);
  expect(read).toHaveBeenCalledTimes(2);
});

it("checks the catalogue on Try again after unlocking while keeping the edit and choice", async () => {
  const { svc, state, open, read } = viewer();
  const { user } = await open();
  const segment = "Text of the segment at 0:00";
  await user.click(screen.getByRole("button", { name: "Edit segment at 0:00" }));
  await user.type(screen.getByLabelText(segment), " Again.");
  server.use(http.post(url("/projects/:id/sources/:sid/transcripts"), () => serviceErrorBody(423, "PROJECT_LOCKED", "This project is locked.")));
  await user.click(screen.getByRole("button", { name: "Save edits as a new version" }));
  await screen.findByText(/This project is locked/);
  expect(screen.queryByLabelText(segment)).toBeNull();
  svc.closeStreams();
  state.tools = tiny;
  await user.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(svc.log.jobReads).toBe(4));
  expect((await screen.findByLabelText<HTMLTextAreaElement>(segment)).value).toBe("Hello and welcome. Again.");
  const picker = screen.getByLabelText<HTMLSelectElement>("Speech model");
  await waitFor(() => expect(picker.selectedOptions[0]?.textContent).toBe("medium (not installed)"));
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Re-transcribe" }).disabled).toBe(true);
  expect(read).toHaveBeenCalledTimes(3);
  expect(svc.streams()).toBe(1);
});

it("refreshes when a bare end leads to a missing-model failure in the journal", async () => {
  const { state, svc, open, read } = viewer();
  const { user, button, picker } = await open();
  await user.click(button);
  await screen.findByText(/Transcribing with the medium model/);
  state.tools = tiny;
  const failed = { ...svc.state.job!, status: "failed" as const, error: missing };
  svc.state.job = failed;
  act(() => svc.emit("job.progress", { kind: "transcription", jobId: failed.jobId, done: 0, total: 100, finished: true }));
  await screen.findByRole("alert");
  expect(svc.log.jobReads).toBe(3);
  await waitFor(() => expect(picker.selectedOptions[0]?.textContent).toBe("medium (not installed)"));
  expect(button.disabled).toBe(true);
  expect(read).toHaveBeenCalledTimes(3);
});

it("does not refresh again for a failure already in the journal at opening", async () => {
  const { svc, open, read } = viewer();
  svc.state.job = job({ status: "failed", error: missing });
  await open();
  expect(read).toHaveBeenCalledTimes(2);
});

it("refreshes once for a live missing-model failure even if no pending run was seen", async () => {
  const { state, svc, open, read } = viewer();
  const { picker, button } = await open();
  state.tools = tiny;
  const failed = job({ status: "failed", error: missing });
  act(() => svc.update(failed));
  await waitFor(() => expect(picker.selectedOptions[0]?.textContent).toBe("medium (not installed)"));
  expect(button.disabled).toBe(true);
  await act(async () => svc.update(failed));
  expect(read).toHaveBeenCalledTimes(3);
});

it("checks after the first-read bound even if the opening request hangs, discarding its stale answer", async () => {
  const { state, read, open, holdNext } = viewer();
  const release = holdNext();
  state.tools = tiny;
  const { picker, button } = await open({ firstReadMs: 1500 });
  expect(read).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(picker.selectedOptions[0]?.textContent).toBe("medium (not installed)"));
  await release();
  expect(button.disabled).toBe(true);
  expect(picker.selectedOptions[0]?.textContent).toBe("medium (not installed)");
  expect(read).toHaveBeenCalledTimes(2);
});

it("ignores an opening callback delivered after leaving the viewer", async () => {
  const { api, open, read } = viewer();
  const events = vi.spyOn(api, "events");
  const jobs = vi.spyOn(api, "transcription");
  const stream = asksInTurn(url("/events"), ["late"]);
  server.use(stream.handler);
  const { view } = await open({ streamReady: false });
  const subscription = events.mock.calls[0]![0];
  view.unmount();
  expect(subscription.signal?.aborted).toBe(true);
  subscription.onOpen!();
  stream.release();
  expect(jobs).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledTimes(1);
});
