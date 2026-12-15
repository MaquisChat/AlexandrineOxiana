import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse } from "msw";
import { afterEach, expect, it, vi } from "vitest";
import { TranscriptRoute } from "../routes/transcript";
import { transcriptService } from "../test/msw-transcripts";
import { catalogue, onComputer } from "../test/msw-tools";
import { asksInTurn, server, testClient, url, useMockService } from "../test/service";

useMockService();

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("blocks deliberately selected medium when the delayed catalogue reports it missing, then submits installed tiny", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const svc = transcriptService();
  const tools = onComputer(catalogue(), "speech-tiny");
  const read = asksInTurn(url("/tools"), ["late"], () => HttpResponse.json({ platform: "linux-x64", tools, jobs: [] }));
  server.use(read.handler, ...svc.handlers);
  render(<TranscriptRoute client={testClient()} loc={{ pathname: "/transcript", search: "?project=p1&source=s1" }} />);

  await screen.findByText("Hello and welcome.");
  await waitFor(() => expect(read.count()).toBeGreaterThan(0));
  const picker = screen.getByLabelText<HTMLSelectElement>("Speech model");
  const button = screen.getByRole<HTMLButtonElement>("button", { name: "Re-transcribe" });
  const user = userEvent.setup();
  expect(button.disabled).toBe(true);
  await user.selectOptions(picker, "tiny");
  expect(picker.value).toBe("tiny");
  expect(button.disabled).toBe(true);
  await user.selectOptions(picker, "medium");
  expect(picker.value).toBe("medium");
  expect(button.disabled).toBe(true);
  await user.click(button);
  expect(svc.log.transcribed).toEqual([]);

  read.release();
  const notice = /The speech model “medium” is not installed on this computer\./;
  await screen.findByText(notice);
  expect(picker.value).toBe("medium");
  expect(button.disabled).toBe(true);
  await user.click(button);
  expect(svc.log.transcribed).toEqual([]);

  await user.selectOptions(picker, "tiny");
  expect(screen.queryByText(notice)).toBeNull();
  expect(button.disabled).toBe(false);
  await user.click(button);
  await waitFor(() => expect(svc.log.transcribed).toEqual([{ sid: "s1", body: { model: "tiny" } }]));
});
