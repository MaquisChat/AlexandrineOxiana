import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { http } from "msw";
import { afterEach, expect, it, vi } from "vitest";
import { toolsApi } from "../api/tools";
import { transcriptApi } from "../api/transcripts";
import { catalogue, onComputer } from "../test/msw-tools";
import { serviceErrorBody, transcriptService } from "../test/msw-transcripts";
import { server, testClient, url, useMockService } from "../test/service";
import { TranscriptViewer } from "./TranscriptViewer";

useMockService();

const folder = "The download folder is unavailable. Reconnect the drive or choose another folder.";
const missing = catalogue().map((t) => t.group === "speech" ? { ...t, available: false, unavailableReason: folder } : t);
const restored = onComputer(onComputer(catalogue(), "speech-small"), "speech-medium");
const snapshot = (tools = restored) => ({ tools, jobs: [], platform: "linux-x64" });

afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  await new Promise((resolve) => setTimeout(resolve, 20)); // media ticket revocation
  vi.restoreAllMocks();
});

async function open(locked = false) {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  const svc = transcriptService();
  server.use(...svc.handlers);
  if (locked) server.use(http.get(url("/projects/:id/sources/:sid"), () => serviceErrorBody(423, "PROJECT_LOCKED", "This project is locked.")));
  const client = testClient();
  const tools = toolsApi(client);
  const read = vi.spyOn(tools, "catalogue").mockResolvedValue(snapshot(missing));
  const view = render(<TranscriptViewer api={transcriptApi(client)} tools={tools} projectId="p1" sourceId="s1" />);
  await screen.findByText(locked ? /This project is locked/ : folder);
  await waitFor(() => expect(svc.log.jobReads).toBe(2));
  expect(svc.streams()).toBe(1);
  read.mockClear();
  return { read, svc, view };
}

const focus = () => act(async () => { window.dispatchEvent(new Event("focus")); });
const visibility = () => act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
const tick = () => act(async () => { vi.advanceTimersByTime(10_000); });

it("rechecks on focus without a tool event, keeps the chosen model and draft, and stops once restored", async () => {
  const { read, svc } = await open();
  const picker = screen.getByLabelText<HTMLSelectElement>("Speech model");
  const button = screen.getByRole<HTMLButtonElement>("button", { name: "Re-transcribe" });
  fireEvent.change(picker, { target: { value: "small" } });
  fireEvent.click(screen.getAllByRole("button", { name: /Edit segment at/ })[0]!);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Unsaved edit" } });
  expect(button.disabled).toBe(true);
  read.mockResolvedValue(snapshot());
  await focus();
  expect(button.disabled).toBe(false);
  expect(screen.queryByText(folder)).toBeNull();
  expect(picker.value).toBe("small");
  expect(screen.getByDisplayValue("Unsaved edit")).toBeTruthy();
  await focus();
  await visibility();
  await tick();
  expect(read).toHaveBeenCalledTimes(1);
  expect(svc.log.reads).toEqual(["v1"]);
  expect(svc.log.transcribed).toEqual([]);
  expect(svc.log.saved).toEqual([]);
  expect(svc.streams()).toBe(1);
});

it("checks when visible again, skips a slow read and retries on the next visible interval", async () => {
  const { read, view } = await open();
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  await visibility();
  await focus();
  await tick();
  expect(read).not.toHaveBeenCalled();
  let release!: () => void;
  read.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve(snapshot(missing)); }));
  hidden.mockReturnValue(false);
  await visibility();
  expect(read).toHaveBeenCalledTimes(1);
  await focus();
  await tick();
  expect(read).toHaveBeenCalledTimes(1);
  expect(read.mock.calls[0]?.[0]?.aborted).toBe(false);
  await act(async () => release());
  await tick();
  expect(read).toHaveBeenCalledTimes(2);
  view.unmount();
  await focus();
  await visibility();
  await tick();
  expect(read).toHaveBeenCalledTimes(2);
});

it("does not recheck while locked", async () => {
  const { read } = await open(true);
  await focus();
  await visibility();
  await tick();
  expect(read).not.toHaveBeenCalled();
});
