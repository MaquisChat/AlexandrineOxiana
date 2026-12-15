/** FR-907: only the selected speech model's catalogue entry can confirm an unavailable download folder. */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, expect, it, vi } from "vitest";
import { toolsApi } from "../api/tools";
import { transcriptApi } from "../api/transcripts";
import { catalogue, onComputer, toolsService } from "../test/msw-tools";
import { job, serviceErrorBody, transcriptService } from "../test/msw-transcripts";
import { BASE, server, testClient, url, useMockService } from "../test/service";
import { TranscriptViewer } from "./TranscriptViewer";

useMockService();

const FOLDER = "The download folder is unavailable. Reconnect the drive or choose another folder.";
const unavailable = { available: false, unavailableReason: FOLDER };
const picker = () => screen.getByLabelText("Speech model") as HTMLSelectElement;
const retry = () => screen.getByRole("button", { name: "Re-transcribe" }) as HTMLButtonElement;
const installLink = () => screen.queryByRole("link", { name: /Optional tools/ });

afterEach(async () => {
  cleanup();
  await new Promise((r) => setTimeout(r, 20));
  vi.restoreAllMocks();
});

function withMedium(change: { available: boolean; unavailableReason?: string }) {
  return catalogue().map((t) => (t.id === "speech-medium" ? { ...t, ...change } : t));
}

async function openViewer(tools = catalogue(), previous: ReturnType<typeof job> | null = null) {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  window.history.replaceState(null, "", "/transcript?project=p1&source=s1");
  const svc = transcriptService({ media: "audio", job: previous });
  const list = toolsService({ base: BASE, tools });
  server.use(...svc.handlers);
  server.use(...list.handlers);
  render(<TranscriptViewer api={transcriptApi(testClient())} tools={toolsApi(testClient())} projectId="p1" sourceId="s1" />);
  await screen.findByText("Hello and welcome.");
  // Tiny is absent throughout. Wait until the catalogue has reached the picker.
  await screen.findByRole("option", { name: /tiny.*not installed/ });
  return { user: userEvent.setup(), log: svc.log, list: list.state, svc };
}

function expectFolderNotice() {
  expect(picker().value).toBe("medium");
  expect(retry().disabled).toBe(true);
  expect.soft(screen.queryAllByText(FOLDER)).toHaveLength(1);
  expect.soft(picker().selectedOptions[0]!.textContent).not.toMatch(/not installed/);
  expect.soft(document.body.textContent).not.toMatch(/is not installed|Install it from/);
  expect.soft(installLink()).toBeNull();
}

it("choosing unavailable medium shows only the folder advice and sends nothing; an installed model still works", async () => {
  const { user, log } = await openViewer(onComputer(withMedium(unavailable), "speech-small"));
  expect(picker().value).toBe("small");
  expect(screen.queryByText(FOLDER)).toBeNull();
  await user.selectOptions(picker(), "medium");
  expectFolderNotice();
  await user.click(retry());
  expect(log.transcribed).toEqual([]);

  await user.selectOptions(picker(), "small");
  expect(screen.queryByText(FOLDER)).toBeNull();
  await user.click(retry());
  await screen.findByText(/Transcribing with the small model/);
  expect(log.transcribed).toEqual([{ sid: "s1", body: { model: "small" } }]);
});

it("a reachable empty folder keeps the usual install link for medium", async () => {
  await openViewer();
  expect(screen.queryByText(FOLDER)).toBeNull();
  expect(screen.getByText(/The speech model “medium” is not installed/)).toBeTruthy();
  expect(installLink()?.getAttribute("href")).toBe("/settings/tools?tool=speech-medium");
  expect(retry().disabled).toBe(true);
});

it.each([
  { available: true, unavailableReason: FOLDER },
  { available: false, unavailableReason: "Untrusted details" },
  { available: false, unavailableReason: FOLDER + " Untrusted details" },
])("does not infer folder trouble or echo the reason from %o", async (entry) => {
  await openViewer(withMedium(entry));
  expect(document.body.textContent).not.toMatch(/download folder is unavailable|Untrusted details/);
  expect(retry().disabled).toBe(true);
});

const missing = { code: "TOOL_NOT_INSTALLED", message: "A tool this needs is not installed on this computer.", reason: "speech-medium" };
function refuseMedium(onRefusal?: () => void) {
  server.use(http.post(url("/projects/:id/sources/:sid/transcribe"), () => {
    onRefusal?.();
    return serviceErrorBody(409, missing.code, missing.message, missing.reason);
  }));
}

it.each(["refused start", "failed run"])("a %s shows only the folder advice until the model is usable again", async (kind) => {
  const installed = onComputer(catalogue(), "speech-medium");
  const { user, list, svc } = await openViewer(installed);
  expect(retry().disabled).toBe(false);
  if (kind === "refused start") refuseMedium(() => { list.tools = withMedium(unavailable); });
  await user.click(retry());
  if (kind === "failed run") {
    await screen.findByText(/Transcribing with the medium model/);
    list.tools = withMedium(unavailable);
    act(() => svc.update({ ...svc.state.job!, status: "failed", error: missing }));
  }
  await screen.findByText(FOLDER);
  expectFolderNotice();

  list.tools = installed;
  act(() => svc.closeStreams());
  await waitFor(() => expect(retry().disabled).toBe(false), { timeout: 5000 });
  expect(picker().value).toBe("medium");
  expect(screen.queryByText(FOLDER)).toBeNull();
  expect(installLink()).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

it.each(["refused start", "failed run"])("a later removal does not revive a %s but a new refusal still appears", async (kind) => {
  const installed = onComputer(catalogue(), "speech-medium");
  const { user, list, svc } = await openViewer(installed);
  function finish(action: "install" | "remove") {
    list.tools = action === "install" ? installed : catalogue();
    act(() => svc.emit("job.progress", { kind: "tool", job: { toolId: "speech-medium", action, status: "done" } }));
  }
  if (kind === "refused start") refuseMedium(() => { list.tools = catalogue(); });
  await user.click(retry());
  if (kind === "failed run") {
    await screen.findByText(/Transcribing with the medium model/);
    list.tools = catalogue();
    act(() => svc.update({ ...svc.state.job!, status: "failed", error: missing }));
  }
  await screen.findByRole("option", { name: /medium.*not installed/ });
  expect(retry().disabled).toBe(true);
  expect(installLink()).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toMatch(/so nothing was transcribed with it/);

  finish("install");
  await waitFor(() => expect(retry().disabled).toBe(false));
  expect(installLink()).toBeNull();
  finish("remove");
  await screen.findByRole("option", { name: /medium.*not installed/ });
  expect(installLink()).toBeTruthy();
  expect(screen.queryByText(/so nothing was transcribed with it/)).toBeNull();

  finish("install");
  await waitFor(() => expect(retry().disabled).toBe(false));
  refuseMedium();
  await user.click(retry());
  expect((await screen.findByRole("alert")).textContent).toMatch(/so nothing was transcribed with it/);
});

it("a confirmed unavailable folder replaces a failed run’s reinstall advice", async () => {
  const error = { code: "INTERNAL", message: "Failed", reason: "MODEL_UNAVAILABLE" };
  const { user } = await openViewer(onComputer(withMedium(unavailable), "speech-small"), job({ status: "failed", error }));
  await screen.findByText(/Remove it and install it again/);
  await user.selectOptions(picker(), "medium");
  expectFolderNotice();
  expect(screen.queryByText(/Remove it and install it again/)).toBeNull();
});

it("a confirmed unavailable folder does not hide a policy error", async () => {
  const error = { code: "POLICY_DENIED", message: "This project's rules do not allow that." };
  await openViewer(withMedium(unavailable), job({ status: "failed", error }));
  await screen.findByText(FOLDER);
  expect(await screen.findByText(/rules do not allow/)).toBeTruthy();
});

it("retiring a refusal leaves an unrelated job error visible", async () => {
  const installed = onComputer(catalogue(), "speech-medium");
  const error = { code: "POLICY_DENIED", message: "This project's rules do not allow that." };
  const { user, list, svc } = await openViewer(installed, job({ status: "failed", error }));
  await screen.findByText(/rules do not allow/);
  refuseMedium(() => { list.tools = catalogue(); });
  await user.click(retry());
  await screen.findByRole("option", { name: /medium.*not installed/ });
  list.tools = installed;
  act(() => svc.emit("job.progress", { kind: "tool", job: { toolId: "speech-medium", action: "install", status: "done" } }));
  await waitFor(() => expect(retry().disabled).toBe(false));
  expect(screen.queryByText(/rules do not allow/)).toBeTruthy();
});
