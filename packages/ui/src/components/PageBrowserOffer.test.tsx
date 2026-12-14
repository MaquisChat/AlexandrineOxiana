import { PAGE_TRIAL_ERRORS, type ToolInfo, type ToolJob } from "@ao/shared";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { StrictMode } from "react";
import { expect, it, vi } from "vitest";
import { SERVICE_NO_ANSWER, type ApiClient } from "../api/client";
import { catalogue, makeClient, server, toolsService, url, useMsw } from "../test/msw-tools";
import { PageBrowserOffer } from "./PageBrowserOffer";

useMsw();

const download = "Download the browser";
const restart = "The app could not confirm whether the browser change finished. Quit and reopen the app, then check Optional tools.";
const waiting = "This tool is being changed already. Wait until that has finished.";
const current = { installed: true, usable: true, managed: true, remainingSize: 0 };
const running: ToolJob = {
  toolId: "page-browser", action: "install", jobId: "active", status: "running", progress: 0.22, startedAt: "2026-12-14T01:00:00Z",
};
const uncertain = { code: "CANCEL_UNCONFIRMED", message: "private", restartRequired: true as const };

function service(props: Partial<ToolInfo> = {}, jobs: ToolJob[] = []) {
  const tool: ToolInfo = {
    ...catalogue()[0]!, id: "page-browser", group: "capture", name: "Browser for saving web pages", components: [],
    downloadSize: 105_100_000, remainingSize: 105_100_000, ...props,
  };
  const svc = toolsService({ tools: [tool], jobs });
  server.use(...svc.handlers);
  return svc;
}

function offer(client = makeClient(), firstReadMs?: number) {
  return (
    <PageBrowserOffer client={client} pollMs={10} firstReadMs={firstReadMs}>
      <input aria-label="Web address" />
    </PageBrowserOffer>
  );
}

function held() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  return { wait, release };
}

function blocked() {
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByText(download)).toBeNull();
  expect(screen.queryByText(/private/)).toBeNull();
}

it("offers P24, starts one install on an explicit click, and waits for a fresh catalogue after completion", async () => {
  const svc = service();
  const submit = vi.fn();
  render(<form onSubmit={submit}>{offer()}</form>);
  const button = await screen.findByRole("button", { name: download });
  expect(screen.getByText("Saving a pasted address needs the browser for saving web pages, a download of about 105 MB used only for this. It is downloaded once from Google's Chrome for Testing site and checked before every use.")).toBeTruthy();
  expect(svc.state.requests).toEqual(["GET /tools"]);
  expect(screen.queryByRole("textbox")).toBeNull();
  button.focus();
  fireEvent.click(button);
  fireEvent.click(button);
  await screen.findByText("Downloading the browser… 0%");
  await waitFor(() => expect(svc.state.jobs).toHaveLength(1));
  svc.progress("job-1", 0.634);
  await screen.findByText("Downloading the browser… 63%");
  expect(screen.getByRole("progressbar", { name: /Downloading the browser/ }).getAttribute("value")).toBe("63");
  expect(document.activeElement).not.toBe(document.body);
  expect(screen.getByRole("link").getAttribute("href")).toContain("tool=page-browser");
  blocked();
  const gate = held();
  svc.state.gates.push(gate);
  svc.finish("job-1");
  await waitFor(() => expect(svc.state.gates).toHaveLength(0));
  blocked();
  gate.release();
  await screen.findByRole("textbox");
  expect(submit).not.toHaveBeenCalled();
  expect(svc.state.requests).toContain("GET /tools/jobs/job-1");
  expect(svc.state.requests.filter((r) => !r.startsWith("GET /tools/jobs/"))).toEqual(["GET /tools", "POST /tools/page-browser/install", "GET /tools"]);
});

it("accepts a current managed installation and withdraws the form immediately on a connection change", async () => {
  const svc = service(current);
  const view = render(offer());
  await screen.findByRole("textbox");
  svc.state.tools = [];
  view.rerender(offer());
  blocked();
  await screen.findByRole("link");
  blocked();
});

it.each(["link", "outside"])("returns focus to the panel only when the disappearing link held it (focus on %s)", async (where) => {
  const svc = service();
  render(<><button>Outside</button>{offer()}</>);
  fireEvent.click(await screen.findByText(download));
  const link = await screen.findByRole("link");
  const panel = screen.getByRole("status").parentElement;
  const outside = screen.getByText("Outside");
  link.focus();
  if (where === "outside") outside.focus();
  await waitFor(() => expect(svc.state.jobs).toHaveLength(1));
  svc.progress("job-1", 0.5);
  await screen.findByText("Downloading the browser… 50%");
  expect(document.activeElement).toBe(where === "link" ? link : outside);
  svc.finish("job-1");
  await screen.findByRole("textbox");
  expect(document.activeElement).toBe(where === "link" ? panel : outside);
});

it.each([
  { managed: false },
  { usable: false },
  { managed: false, installed: false, usable: false, available: false },
  { managed: false, installed: false, usable: false, downloadSize: 0 },
])("does not use or overwrite an unsuitable browser %o", async (props) => {
  const svc = service({ ...current, ...props });
  render(offer());
  await screen.findByRole("link");
  blocked();
  expect(svc.state.requests).toEqual(["GET /tools"]);
});

it("uses the real size even for P25, without assuming that an unusable browser has changed", async () => {
  service({ ...current, usable: false, updateAvailable: true, downloadSize: 124_000_000 });
  render(offer());
  await screen.findByText(PAGE_TRIAL_ERRORS.outdated.replace("{size}", "124 MB"));
  blocked();
});

it("follows an existing install (including a stop), without following another tool or automatically retrying", async () => {
  const job = { ...running };
  const svc = service({ downloadSize: 125_000_000 }, [job, { ...running, jobId: "other", toolId: "ocr" }]);
  render(offer());
  await screen.findByText("Downloading the browser… 22%");
  blocked();
  job.cancelRequested = true;
  await screen.findByText("Stopping…");
  blocked();
  svc.finish(job.jobId, "cancelled");
  await screen.findByText(/Stopped\./);
  expect(screen.getByText(/a download of about 125 MB/)).toBeTruthy();
  expect(screen.getByText(download)).toBeTruthy();
  expect(svc.state.requests.every((r) => r === "GET /tools" || r === "GET /tools/jobs/active")).toBe(true);
});

it.each(["remove", "update"] as const)("waits out an existing %s even when the old catalogue says usable", async (action) => {
  const svc = service(current, [{ ...running, action }]);
  render(offer());
  await screen.findByText(waiting);
  blocked();
  svc.finish("active");
  if (action === "remove") await screen.findByText(download);
  else await screen.findByRole("textbox");
  expect(svc.state.requests.filter((r) => r.startsWith("POST"))).toEqual([]);
});

it.each([
  ["BROWSER_WRONG_ARCH", PAGE_TRIAL_ERRORS["wrong-arch"]],
  ["TOOL_DOWNLOAD_UNTRUSTED", "The download was stopped because the secure connection to the publisher could not be verified, so nothing was installed. A VPN, a security program or a network that inspects secure connections can cause this: try again without it, or on another network."],
  ["TOOL_DOWNLOAD_FAILED", "The download did not finish. Check the internet connection, then try again."],
] as const)("explains %s, never installs again on its own, and ignores unapproved error text", async (code, message) => {
  const svc = service();
  render(offer());
  fireEvent.click(await screen.findByText(download));
  await waitFor(() => expect(svc.state.jobs).toHaveLength(1));
  svc.finish("job-1", "failed", { code, message: "private" });
  expect((await screen.findByRole("alert")).textContent).toBe(message);
  expect(screen.queryByText(/private/)).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(svc.state.requests.filter((r) => r.startsWith("POST"))).toEqual(["POST /tools/page-browser/install"]);
});

it("does not trust a successful install alone if the catalogue still says unusable", async () => {
  const svc = service({}, [{ ...running }]);
  render(offer());
  await screen.findByRole("progressbar");
  svc.finish("active");
  svc.state.tools[0]!.usable = false;
  await screen.findByText("Remove it and install it again.");
  blocked();
});

it.each(["catalogue", "job", "refusal"] as const)("keeps R1069 on %s even with a usable-looking browser or a private message", async (source) => {
  const svc = source === "refusal" ? service() : service(current, [{ ...running }]);
  if (source === "catalogue") svc.finish("active", "failed", uncertain);
  if (source === "refusal") svc.state.failNextPost = { status: 409, code: "CONFLICT", reason: "browser-restart-required", message: "private" };
  render(offer());
  if (source === "job") {
    await screen.findByRole("progressbar");
    svc.finish("active", "failed", uncertain);
  }
  if (source === "refusal") fireEvent.click(await screen.findByText(download));
  await screen.findByText(restart);
  blocked();
  expect(screen.queryByRole("button")).toBeNull();
});

it("keeps an ordinary busy refusal distinct and rechecks by GET only", async () => {
  const svc = service();
  svc.state.failNextPost = { status: 409, code: "CONFLICT", message: "private" };
  render(offer());
  fireEvent.click(await screen.findByText(download));
  await screen.findByText(waiting);
  blocked();
  fireEvent.click(screen.getByText("Try again"));
  await screen.findByText(download);
  expect(svc.state.requests).toEqual(["GET /tools", "POST /tools/page-browser/install", "GET /tools"]);
});

it.each(["install", "poll"])("explains a missing helper during %s and rechecks by GET only", async (operation) => {
  const svc = service();
  const error = { code: "WORKER_UNAVAILABLE", message: "private message", reason: "private reason" };
  if (operation === "install") svc.state.failNextPost = { status: 503, ...error };
  else server.use(http.get(url("/tools/jobs/job-1"), () => HttpResponse.json({ error }, { status: 503 })));
  render(offer());
  fireEvent.click(await screen.findByText(download));
  const alert = await screen.findByRole("alert");
  const lead = operation === "install" ? "Installing Browser for saving web pages could not be started. " : "";
  expect(alert.firstElementChild?.textContent).toBe(lead + "The media helper is not running. Restart the app, then try again.");
  blocked();
  if (operation === "poll") svc.finish("job-1", "cancelled");
  fireEvent.click(screen.getByText("Try again"));
  await screen.findByText(download);
  expect(svc.state.requests).toEqual(["GET /tools", "POST /tools/page-browser/install", "GET /tools"]);
});

it.each([{ jobId: "other" }, { toolId: "ocr" }, { action: "remove" }])("discards a poll for another job %o", async (wrong) => {
  const svc = service(current, [{ ...running }]);
  server.use(http.get(url("/tools/jobs/active"), () => HttpResponse.json({ job: { ...running, ...wrong, status: "done" } })));
  render(offer());
  await screen.findByRole("alert");
  blocked();
  expect(svc.state.requests).toEqual(["GET /tools"]);
});

it("never polls a job for another tool named by the install response", async () => {
  const svc = service();
  server.use(http.post(url("/tools/page-browser/install"), () => HttpResponse.json({ job: { ...running, toolId: "ocr" } })));
  render(offer());
  fireEvent.click(await screen.findByText(download));
  await screen.findByRole("alert");
  blocked();
  expect(svc.state.requests).toEqual(["GET /tools"]);
});

it("gives up an unanswered catalogue and ignores a late success after a manual recheck", async () => {
  const svc = service(current);
  const gate = held();
  svc.state.gates.push(gate);
  const client = makeClient();
  render(offer(client, 150));
  await screen.findByText(SERVICE_NO_ANSWER);
  blocked();
  svc.state.tools = [];
  fireEvent.click(screen.getByText("Try again"));
  await waitFor(() => expect(svc.state.requests).toHaveLength(2));
  await screen.findByRole("link");
  await act(async () => gate.release());
  blocked();
});

it("aborts a pending install, ignores its late reply and never posts twice under StrictMode", async () => {
  const svc = service();
  const gate = held();
  const client = makeClient();
  const request = client.request;
  let signal: AbortSignal | undefined;
  client.request = async <T,>(method: Parameters<ApiClient["request"]>[0], path: string, opts?: Parameters<ApiClient["request"]>[2]) => {
    if (method !== "POST") return request<T>(method, path, opts);
    signal = opts?.signal;
    await gate.wait;
    return { job: { ...running, status: "failed", error: uncertain } } as T;
  };
  const view = render(<StrictMode>{offer(client)}</StrictMode>);
  const button = await screen.findByText(download);
  fireEvent.click(button);
  expect(signal?.aborted).toBe(false);
  svc.state.tools = [];
  view.rerender(<StrictMode>{offer()}</StrictMode>);
  expect(signal?.aborted).toBe(true);
  await screen.findByRole("link");
  await act(async () => gate.release());
  expect(screen.queryByText(restart)).toBeNull();
  blocked();
});
