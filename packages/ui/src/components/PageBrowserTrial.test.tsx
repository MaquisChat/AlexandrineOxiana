import { isToolId, PAGE_TRIAL_ERRORS, type ToolInfo, type TrialResult } from "@ao/shared";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { expect, it, vi } from "vitest";
import { catalogue, makeApi, server, toolsService, url, useMsw } from "../test/msw-tools";
import { ToolsSetup } from "../screens/ToolsSetup";

useMsw();

it("recognises the trial browser and distinguishes the twelve approved failure messages", () => {
  expect(isToolId("page-browser")).toBe(true);
  expect(new Set(Object.values(PAGE_TRIAL_ERRORS)).size).toBe(12);
  expect(PAGE_TRIAL_ERRORS["no-picture"]).toBe("The browser made the PDF but could not make the picture of the page.");
});

const heading = "Trial: the browser for saving web pages (temporary)";
const download = "Download the browser and try it";
const again = "Try it again";
const trial = url("/tools/page-browser/trial");
const result: TrialResult = {
  version: "1.2.3.4", signature: "Authority=<test>", quarantined: false,
  pdfBytes: 2000, pdfPages: 1, pictureBase64: "AAAA", pictureWidth: 1280, pictureHeight: 720, seconds: 2.5,
};

function setup(installed = false, updateAvailable = false) {
  const browser: ToolInfo = {
    ...catalogue()[0]!, id: "page-browser", name: "Browser for saving web pages", group: "capture", installed, usable: installed,
    managed: installed, updateAvailable, purpose: "Unreleased purpose", without: "Unreleased hint", components: [],
  };
  const svc = toolsService({ tools: [browser] });
  const starts = vi.fn();
  const reads = vi.fn();
  server.use(
    http.post(trial, async ({ request }) => {
      starts(await request.json());
      return HttpResponse.json({ trialId: "mine" }, { status: 202 });
    }),
    http.get(trial, () => {
      reads();
      return HttpResponse.json({ trialId: "mine", running: reads.mock.calls.length === 1, result });
    }),
    ...svc.handlers,
  );
  const api = makeApi();
  const mount = () => render(<ToolsSetup api={api} pollMs={20} />);
  return { svc, starts, reads, api, mount, view: mount() };
}

it("shows the trial only for a catalogue with the browser", async () => {
  const svc = toolsService();
  server.use(...svc.handlers);
  render(<ToolsSetup api={makeApi()} />);
  await screen.findByText("Video downloader");
  expect(screen.queryByText(heading)).toBeNull();
});

it("downloads on request, polls only its own trial and copies the displayed details", async () => {
  const { svc, starts, reads } = setup();
  await screen.findByRole("heading", { name: heading });
  expect(screen.getByText(/This trial downloads the browser/).textContent).toContain("https://example.com/");
  expect(screen.getByText(/If macOS showed a message/)).toBeTruthy();
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.queryByText(/Unreleased/)).toBeNull();
  expect(svc.state.requests).toEqual(["GET /tools"]);
  const button = screen.getByText(download);
  fireEvent.click(button);
  fireEvent.click(button);
  await screen.findByText("Downloading the browser…");
  await waitFor(() => expect(svc.state.jobs).toHaveLength(1));
  expect(starts).not.toHaveBeenCalled();
  svc.finish("job-1");
  await screen.findByText("Starting the browser and opening the test page…");
  await screen.findByText("The browser works on this computer. It made a PDF of 1 page (2 kB) and a picture of 1280 × 720 pixels in 2.5 seconds.");
  expect(starts.mock.calls).toEqual([[{}]]);
  expect(reads).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("img").getAttribute("src")).toBe("data:image/png;base64,AAAA");
  fireEvent.click(screen.getByText("Details for the developers"));
  const lines = ["Browser: 1.2.3.4", "Signature: Authority=<test>", "The download was marked as quarantined: no"];
  for (const line of lines) expect(screen.getByText(line).dir).toBe("auto");
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  try {
    fireEvent.click(screen.getByText("Copy the details"));
    expect(writeText).toHaveBeenCalledWith(lines.join("\n"));
  } finally {
    Reflect.deleteProperty(navigator, "clipboard");
  }
  fireEvent.click(screen.getByText("Remove"));
  await waitFor(() => expect(svc.state.requests).toContain("POST /tools/page-browser/remove"));
  expect(screen.queryByRole("img")).toBeNull();
});

it("uses the installed browser, shows failure and retries without a download", async () => {
  const { svc, starts } = setup(true);
  server.use(http.get(trial, () => HttpResponse.json({ trialId: "mine", running: false, error: { code: "no-picture", message: PAGE_TRIAL_ERRORS["no-picture"] } }), { once: true }));
  fireEvent.click(await screen.findByText(again));
  await screen.findByText(PAGE_TRIAL_ERRORS["no-picture"]);
  fireEvent.click(screen.getByText(again));
  await screen.findByRole("img");
  expect(starts).toHaveBeenCalledTimes(2);
  expect(svc.state.jobs).toHaveLength(0);
});

it("never launches after remounting with a running download", async () => {
  const { svc, starts, view, mount } = setup();
  fireEvent.click(await screen.findByText(download));
  await screen.findByText("Cancel");
  view.unmount();
  mount();
  await screen.findByText("Cancel");
  svc.finish("job-1");
  await screen.findByText(again);
  expect(starts).not.toHaveBeenCalled();
});

it("a cancellation withdraws consent even if the download wins the race", async () => {
  const { svc, starts } = setup();
  fireEvent.click(await screen.findByText(download));
  fireEvent.click(await screen.findByText("Cancel"));
  await screen.findByText("Stopping…");
  svc.finish("job-1");
  await screen.findByText(again);
  expect(starts).not.toHaveBeenCalled();
});

it("ignores the result of a different trial", async () => {
  const { view, starts } = setup(true);
  const other = vi.fn(() => HttpResponse.json({ trialId: "other", running: false, result }));
  server.use(http.get(trial, other));
  // Press at first insertion, while a passive mount effect could still cancel the new trial.
  const observer = new MutationObserver(() => {
    const button = screen.queryByText(again);
    if (!button) return;
    observer.disconnect();
    fireEvent.click(button);
  });
  observer.observe(view.container, { childList: true, subtree: true });
  try {
    expect((await screen.findByRole("alert")).textContent).toBe("The library service did not answer in time.");
  } finally {
    observer.disconnect();
  }
  expect(starts).toHaveBeenCalledOnce();
  expect(other).toHaveBeenCalledOnce();
  expect(screen.queryByRole("img")).toBeNull();
});

it("an update uses the existing job and leaves launching to the user", async () => {
  const { svc, starts } = setup(true, true);
  await screen.findByText(/This version of the app needs a newer browser/);
  expect(screen.queryByText(again)).toBeNull();
  fireEvent.click(screen.getByText("Update (a newer version is available)"));
  await screen.findByText("Cancel");
  expect(svc.state.requests).toContain("POST /tools/page-browser/update");
  svc.state.tools[0]!.updateAvailable = false;
  svc.finish("job-1");
  await screen.findByText(again);
  expect(starts).not.toHaveBeenCalled();
});

it("a failed download can be tried again, once, with the same explicit button", async () => {
  const { svc, starts } = setup();
  fireEvent.click(await screen.findByText(download));
  await screen.findByText("Cancel");
  svc.finish("job-1", "failed", { code: "BROWSER_KILLED", message: PAGE_TRIAL_ERRORS.killed });
  await screen.findByText(PAGE_TRIAL_ERRORS.killed);
  await waitFor(() => expect((screen.getByText(download) as HTMLButtonElement).disabled).toBe(false));
  expect(starts).not.toHaveBeenCalled();
  expect(screen.queryByText("Try again")).toBeNull();
  fireEvent.click(screen.getByText(download));
  await screen.findByText("Cancel");
  svc.finish("job-2");
  await screen.findByRole("img");
  expect(starts).toHaveBeenCalledTimes(1);
});

it("aborts the trial status request on leaving the screen", async () => {
  const { api, view } = setup(true);
  const read = vi.spyOn(api, "trialStatus").mockImplementation(() => new Promise(() => {}));
  fireEvent.click(await screen.findByText(again));
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  view.unmount();
  expect(read.mock.calls[0]![0].aborted).toBe(true);
});

it("times out even if the status request never answers", async () => {
  const { api } = setup(true);
  const button = await screen.findByText(again);
  vi.spyOn(api, "startTrial").mockResolvedValue({ trialId: "mine" });
  const read = vi.spyOn(api, "trialStatus").mockImplementation(() => new Promise(() => {}));
  vi.useFakeTimers();
  try {
    fireEvent.click(button);
    await act(async () => { await vi.advanceTimersByTimeAsync(151_000); });
    expect(read.mock.calls[0]![0].aborted).toBe(true);
    expect(screen.getByRole("alert").textContent).toBe("The library service did not answer in time.");
    expect((button as HTMLButtonElement).disabled).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it("never carries a pending launch across a client change", async () => {
  const { svc, view, starts } = setup();
  fireEvent.click(await screen.findByText(download));
  await screen.findByText("Cancel");
  view.rerender(<ToolsSetup api={makeApi()} pollMs={20} />);
  svc.finish("job-1");
  await screen.findByText(again);
  await waitFor(() => expect((screen.getByText(again) as HTMLButtonElement).disabled).toBe(false));
  expect(starts).not.toHaveBeenCalled();
});

it.each([true, false])("requires a fresh press after a lost install poll (catalogue unavailable: %s)", async (offline) => {
  const { svc, api, starts } = setup();
  const button = await screen.findByText(download);
  const launch = vi.spyOn(api, "startTrial");
  const poll = vi.spyOn(api, "job").mockRejectedValueOnce(new Error("disconnected"));
  if (offline) {
    server.use(http.get(url("/tools"), () => HttpResponse.json({ error: { code: "UNAVAILABLE", message: "Offline" } }, { status: 503 }), { once: true }));
  }
  fireEvent.click(button);
  if (offline) await screen.findByRole("alert");
  else await waitFor(() => expect(poll).toHaveBeenCalled());
  svc.finish("job-1");
  await screen.findByText(again);
  await waitFor(() => expect((screen.getByText(again) as HTMLButtonElement).disabled).toBe(false));
  expect(launch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText(again));
  await screen.findByRole("img");
  expect(starts).toHaveBeenCalledOnce();
});
