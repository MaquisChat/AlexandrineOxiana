import { PAGE_CAPTURE_TEXT as words, PAGE_TRIAL_ERRORS, type PageCaptureProgressEvent } from "@ao/shared";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ApiClientError, SERVICE_NO_ANSWER, type ApiClient, type RequestOptions } from "../api/client";
import { catalogue } from "../test/msw-tools";
import { PastePage } from "./PastePage";

const projectId = "019a6f00-0000-7000-8000-000000000001";
const captureId = "019a6f00-0000-4000-8000-000000000002";
const previous = "019a6f00-0000-4000-8000-000000000003";
const sourceId = "019a6f00-0000-7000-8000-000000000004";
const path = "/projects/" + projectId + "/page-capture";
const url = "https://news.invalid/article?id=private#chapter";
const running = { captureId, phase: "opening" } as const;
const last = { captureId, sourceId, parts: ["pdf" as const], notes: [] };
const finished: PageCaptureProgressEvent = { ...last, phase: "saving", kind: "page", projectId, finished: true };
const warning = "While this job runs, the app keeps a temporary, unencrypted copy in a private folder on this computer. It removes the copy when the job ends or you lock the project.";
const unknown = "The app could not confirm whether the page was saved. Check the library before trying again.";
const restart = "The app could not confirm whether the browser change finished. Quit and reopen the app, then check Optional tools.";
const locked = new ApiClientError(423, { code: "PROJECT_LOCKED", message: url, reason: "private" });

function deferred() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise<unknown>(done => { resolve = done; });
  return { promise, resolve: (value: unknown) => act(async () => { resolve(value); }) };
}

function fixture(installed = true) {
  const status = vi.fn().mockResolvedValue({});
  const start = vi.fn().mockResolvedValue({ captureId });
  const stop = vi.fn().mockResolvedValue(undefined);
  const tool = { ...catalogue()[0], id: "page-browser", group: "capture", installed, usable: installed,
    available: true, managed: installed, components: [], downloadSize: 105_000_000 };
  const request = vi.fn(async (method: string, route: string, options?: RequestOptions) => {
    if (method === "GET" && route === "/tools") return { platform: "darwin-arm64", tools: [tool], jobs: [] };
    if (method === "GET" && route === path) return status(options);
    if (method === "POST" && route === path) return start(options);
    if (method === "POST" && route === path + "/" + captureId + "/stop") return stop(options);
    throw new Error("unexpected request");
  });
  const events = vi.fn();
  const client = { request, events } as unknown as ApiClient;
  const props = { client, projectId, allowed: true, encrypted: false, needsBasis: false, reconnect: 0, onLock: vi.fn() };
  return { status, start, stop, request, events, props, tool };
}

const save = () => screen.getByRole("button", { name: words.save }) as HTMLButtonElement;
const stopButton = () => screen.queryByRole("button", { name: words.stop }) as HTMLButtonElement | null;
const idle = async () => waitFor(() => expect(save().disabled).toBe(false));
const enter = (value: string, label: string = words.label) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
async function submit() {
  await idle();
  enter(url);
  fireEvent.click(save());
}

it("shows P34 instead of a form or download when disabled, and P30–33 once enabled", async () => {
  const { props, request, events } = fixture();
  const view = render(<PastePage {...props} allowed={false} />);
  expect(screen.getByText(words.off)).toBeTruthy();
  expect(screen.queryByLabelText(words.label)).toBeNull();
  await waitFor(() => expect(request.mock.calls.map(call => call[1])).toEqual([path]));
  view.rerender(<PastePage {...props} />);
  await idle();
  expect(screen.getByRole("heading", { name: words.heading })).toBeTruthy();
  expect(screen.getByText(words.description)).toBeTruthy();
  expect(screen.getByText(words.hint)).toBeTruthy();
  expect(screen.queryByLabelText(words.legalBasis)).toBeNull();
  const input = screen.getByLabelText(words.label);
  expect(input.getAttribute("autocomplete")).toBe("off");
  expect(input.getAttribute("spellcheck")).toBe("false");
  enter(url);
  expect(events).not.toHaveBeenCalled();
  expect(request.mock.calls.every(([method]) => method === "GET")).toBe(true);
  expect(document.body.textContent).not.toContain(url);
});

it("shows the first-use offer without starting a download or a capture", async () => {
  const { props, request } = fixture(false);
  render(<PastePage {...props} />);
  await screen.findByText(/Saving a pasted address needs.*105 MB/);
  expect(screen.queryByLabelText(words.label)).toBeNull();
  expect(request.mock.calls.every(([method]) => method === "GET")).toBe(true);
});

it("rejects blank, unsupported, credentialed and social addresses locally", async () => {
  const { props, start } = fixture();
  render(<PastePage {...props} />);
  await idle();
  for (const [value, message] of [
    ["  ", words.address], ["javascript:alert(1)", words.invalid], ["https://news.invalid/\u0001", words.invalid],
    ["https://user:private@youtube.com/", words.credentials], ["https://www.youtube.com./", words.platform],
    ["https://www.instagram.com/p/123", words.platform], ["https://www.tiktok.com/@example", words.platform],
  ] as const) {
    enter(value);
    fireEvent.click(save());
    expect(screen.getByRole("alert").textContent).toContain(message);
    expect(document.activeElement).toBe(screen.getByLabelText(words.label));
  }
  expect(start).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toContain("private");
});

it("rejects invisible basis, trims visible basis and submits at most once while waiting", async () => {
  const { props, start } = fixture();
  const gate = deferred();
  start.mockReturnValue(gate.promise);
  const view = render(<PastePage {...props} needsBasis />);
  await idle();
  expect(screen.getByText(words.legalHint)).toBeTruthy();
  enter("  " + url + "  ");
  enter("\u2800\u200b", words.legalBasis);
  fireEvent.click(save());
  expect(screen.getByText(words.legalRequired)).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByLabelText(words.legalBasis));
  expect(start).not.toHaveBeenCalled();
  enter("  Consent  ", words.legalBasis);
  const form = screen.getByLabelText(words.label).closest("form")!;
  fireEvent.submit(form);
  fireEvent.submit(form);
  view.rerender(<PastePage {...props} reconnect={1} needsBasis />);
  await act(async () => {});
  expect(start.mock.calls.map(([o]) => o.body)).toEqual([{ url, legalBasis: "Consent" }]);
  expect(screen.queryByDisplayValue(url)).toBeNull();
  expect(stopButton()).toBeNull();
  expect(screen.queryByText(words.save)?.closest("button")?.disabled ?? true).toBe(true);
});

it("never sends a once-visible legal basis or retries after reconnect", async () => {
  const { props, start, status } = fixture();
  const view = render(<PastePage {...props} needsBasis />);
  await idle();
  enter("old", words.legalBasis);
  view.rerender(<PastePage {...props} />);
  expect(screen.queryByLabelText(words.legalBasis)).toBeNull();
  status.mockResolvedValue({ running });
  await submit();
  await screen.findByText(words.opening);
  expect(screen.queryByText(warning)).toBeNull();
  expect(start.mock.calls[0]![0].body).toStrictEqual({ url });
  status.mockResolvedValue({ last });
  view.rerender(<PastePage {...props} reconnect={1} />);
  await screen.findByText(words.pdf);
  expect(stopButton()).toBeNull();
  expect(start).toHaveBeenCalledTimes(1);
});

it("restores the current run even with the method off, accepts only matching progress, shows the encrypted notice until finished", async () => {
  const { props, status } = fixture(false);
  status.mockResolvedValue({ running, last: { ...last, captureId: previous } });
  const off = { ...props, allowed: false, encrypted: true };
  const view = render(<PastePage {...off} />);
  await screen.findByText(words.opening);
  expect(screen.getByText(warning)).toBeTruthy();
  expect(stopButton()?.disabled).toBe(false);
  expect(screen.queryByText(words.pdf)).toBeNull();
  view.rerender(<PastePage {...off} progress={{ ...finished, captureId: previous }} />);
  expect(screen.queryByText(words.pdf)).toBeNull();
  view.rerender(<PastePage {...off} progress={{ kind: "page", projectId, captureId, phase: "saving", finished: false }} />);
  await screen.findByText(words.saving);
  view.rerender(<PastePage {...off} progress={finished} />);
  await screen.findByText(words.pdf);
  expect(stopButton()).toBeNull();
  expect(screen.queryByText(warning)).toBeNull();
});

it("recovers a missed finish immediately from status and never echoes the pasted address or untrusted result fields", async () => {
  const { props, status } = fixture();
  render(<PastePage {...props} />);
  await idle();
  status.mockResolvedValue({ last: { ...last, url, title: "<img src=x>", reason: url } });
  await submit();
  const link = await screen.findByRole("link", { name: words.show });
  expect(link.getAttribute("href")).toContain(sourceId);
  expect(document.body.outerHTML).not.toContain(url);
  expect(document.querySelector("img")).toBeNull();
  expect(stopButton()).toBeNull();
});

it("does not lose an immediate finish to the later POST reply", async () => {
  const { props, start, status } = fixture();
  const gate = deferred();
  start.mockReturnValue(gate.promise);
  const view = render(<PastePage {...props} />);
  await submit();
  status.mockResolvedValue({ last });
  view.rerender(<PastePage {...props} progress={finished} />);
  await gate.resolve({ captureId });
  await screen.findByText(words.pdf);
  expect(stopButton()).toBeNull();
  expect(start).toHaveBeenCalledTimes(1);
});

it("never reports an older result for an accepted capture missing from status", async () => {
  const { props, status } = fixture();
  status.mockResolvedValue({ last: { ...last, captureId: previous } });
  render(<PastePage {...props} />);
  await screen.findByText(words.pdf);
  await submit();
  await screen.findByText(unknown);
  expect(screen.queryByText(words.pdf)).toBeNull();
  expect(stopButton()).toBeNull();
});

it("never infers a stopped outcome from a 204, even after a repeated click", async () => {
  const { props, status, stop } = fixture();
  status.mockResolvedValue({ running });
  const view = render(<PastePage {...props} />);
  await screen.findByText(words.opening);
  fireEvent.click(stopButton()!);
  fireEvent.click(stopButton()!);
  await waitFor(() => expect(status.mock.calls.length).toBeGreaterThan(1));
  expect(stop).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(words.stopped)).toBeNull();
  view.rerender(<PastePage {...props} progress={finished} />);
  await screen.findByText(words.pdf);
  expect(stopButton()).toBeNull();
});

it("keeps a committed result through a late Stop reply and an older status read", async () => {
  const { props, status, stop } = fixture();
  const stopping = deferred();
  const stale = deferred();
  status.mockResolvedValue({ running });
  stop.mockReturnValue(stopping.promise);
  const view = render(<PastePage {...props} />);
  await screen.findByText(words.opening);
  fireEvent.click(stopButton()!);
  status.mockReturnValue(stale.promise);
  view.rerender(<PastePage {...props} reconnect={1} />);
  await waitFor(() => expect(status.mock.calls.length).toBeGreaterThan(1));
  view.rerender(<PastePage {...props} reconnect={1} progress={finished} />);
  // The reconnect may report a lock. Keep the finish private until that read answers.
  expect(screen.queryByText(words.pdf)).toBeNull();
  await stopping.resolve(undefined);
  await stale.resolve({ running });
  expect(screen.getByText(words.pdf)).toBeTruthy();
  expect(stopButton()).toBeNull();
});

it("a client switch drops private input and ignores an old client's late reply", async () => {
  const old = fixture();
  const fresh = fixture();
  const gate = deferred();
  old.start.mockReturnValue(gate.promise);
  const view = render(<PastePage {...old.props} />);
  await submit();
  view.rerender(<PastePage {...fresh.props} />);
  await idle();
  await gate.resolve({ captureId });
  expect(old.start.mock.calls[0]![0].signal.aborted).toBe(true);
  expect(screen.queryByDisplayValue(url)).toBeNull();
  expect(stopButton()).toBeNull();
  expect(fresh.request.mock.calls.every(([method]) => method === "GET")).toBe(true);
});

it("a locked status clears the draft and last result and refuses late events", async () => {
  const { props, status } = fixture();
  status.mockResolvedValueOnce({ last }).mockRejectedValue(locked);
  const view = render(<PastePage {...props} />);
  await screen.findByText(words.pdf);
  await idle();
  enter(url);
  view.rerender(<PastePage {...props} reconnect={1} />);
  await waitFor(() => expect(props.onLock).toHaveBeenCalledTimes(1));
  view.rerender(<PastePage {...props} reconnect={1} progress={finished} />);
  expect(document.body.outerHTML).not.toContain(url);
  expect(screen.queryByLabelText(words.label)).toBeNull();
  expect(screen.queryByText(words.pdf)).toBeNull();
});

it.each(["start", "stop"] as const)("423 on %s closes all controls and signals the parent", async which => {
  const f = fixture();
  f[which].mockRejectedValue(locked);
  if (which === "stop") f.status.mockResolvedValue({ running });
  render(<PastePage {...f.props} />);
  if (which === "start") await submit();
  else fireEvent.click(await screen.findByRole("button", { name: words.stop }));
  await waitFor(() => expect(f.props.onLock).toHaveBeenCalledTimes(1));
  expect(document.body.outerHTML).not.toContain(url);
  expect(stopButton()).toBeNull();
  expect(screen.queryByLabelText(words.label)).toBeNull();
});

it("an unanswered first read blocks Save, then retries the read alone", async () => {
  const { props, status, start } = fixture();
  status.mockReturnValueOnce(deferred().promise);
  render(<PastePage {...props} firstReadMs={20} />);
  await screen.findByText(SERVICE_NO_ANSWER);
  expect(screen.queryByText(words.save)?.closest("button")?.disabled ?? true).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await idle();
  expect(start).not.toHaveBeenCalled();
  expect(status.mock.calls[0]![0].signal.aborted).toBe(true);
});

it.each([
  [409, "PAGE_CAPTURE_RUNNING", undefined, words.busy],
  [409, "TOOL_FAILED", "changed", PAGE_TRIAL_ERRORS.changed],
  [409, "CONFLICT", "browser-restart-required", restart],
  [403, "POLICY_DENIED", "Record a legal basis for identifiable data before storing it", words.legalRequired],
  [400, "VALIDATION", "private", unknown],
  [0, "UNAVAILABLE", "private", unknown],
] as const)("maps %s %s %s without displaying untrusted details", async (http, code, reason, message) => {
  const { props, start } = fixture();
  start.mockRejectedValue(new ApiClientError(http, { code, message: url, reason }));
  render(<PastePage {...props} />);
  await submit();
  await screen.findByText(message);
  expect(document.body.outerHTML).not.toContain(url);
  expect(start).toHaveBeenCalledTimes(1);
  if (message === restart) expect(screen.queryByText(words.save)?.closest("button")?.disabled ?? true).toBe(true);
});

it("shows only recognised P65 reasons, including protocol dates", async () => {
  const { props, start } = fixture();
  const reason = "Protocol expired on 2026-10-10";
  start.mockRejectedValueOnce(new ApiClientError(403, { code: "POLICY_DENIED", reason, message: url }))
    .mockRejectedValueOnce(new ApiClientError(403, { code: "POLICY_DENIED", reason: reason + url, message: url }));
  render(<PastePage {...props} />);
  await submit();
  await screen.findByText(words.denied.replace("{reason}", reason));
  await submit();
  await screen.findByText("The project's rules don't allow this.");
  expect(document.body.outerHTML).not.toContain(url);
});

it("rechecks the browser on a missing-tool refusal without starting a download", async () => {
  const { props, start, tool, request } = fixture();
  render(<PastePage {...props} />);
  await idle();
  tool.installed = tool.managed = tool.usable = false;
  start.mockRejectedValue(new ApiClientError(409, { code: "TOOL_NOT_INSTALLED", reason: "page-browser", message: url }));
  await submit();
  await screen.findByText(/Saving a pasted address needs.*105 MB/);
  expect(request.mock.calls.filter(([method]) => method === "POST")).toHaveLength(1);
  expect(document.body.outerHTML).not.toContain(url);
});

it("refuses stale Stop or Save when a reconnect read fails", async () => {
  const { props, status } = fixture();
  status.mockResolvedValueOnce({ running }).mockRejectedValue(new Error(url));
  const view = render(<PastePage {...props} />);
  await screen.findByText(words.opening);
  view.rerender(<PastePage {...props} reconnect={1} />);
  await screen.findByRole("button", { name: "Try again" });
  expect(stopButton()?.disabled ?? true).toBe(true);
  expect(screen.queryByText(words.save)?.closest("button")?.disabled ?? true).toBe(true);
  expect(document.body.outerHTML).not.toContain(url);
});

it("an outdated browser needs an approved, size-specific message", async () => {
  const { props, start } = fixture();
  const message = PAGE_TRIAL_ERRORS.outdated.replace("{size}", "105 MB");
  start.mockRejectedValue(new ApiClientError(409, { code: "TOOL_FAILED", reason: "outdated", message }));
  render(<PastePage {...props} />);
  await submit();
  await screen.findByText(message);
  expect(start).toHaveBeenCalledTimes(1);
});

it("a delayed opening read never reverses the saving phase", async () => {
  const { props, status } = fixture();
  const stale = deferred();
  status.mockResolvedValueOnce({ running }).mockReturnValue(stale.promise);
  const view = render(<PastePage {...props} />);
  await screen.findByText(words.opening);
  view.rerender(<PastePage {...props} reconnect={1} />);
  view.rerender(<PastePage {...props} reconnect={1} progress={{ kind: "page", projectId, captureId, phase: "saving", finished: false }} />);
  await screen.findByText(words.saving);
  await stale.resolve({ running });
  expect(screen.getByText(words.saving)).toBeTruthy();
});

it("never offers Stop for a different id immediately after starting a capture", async () => {
  const { props, status } = fixture();
  status.mockResolvedValueOnce({}).mockResolvedValue({ running: { ...running, captureId: previous } });
  render(<PastePage {...props} />);
  await submit();
  await waitFor(() => expect(status).toHaveBeenCalledTimes(2));
  expect(stopButton()).toBeNull();
  expect(screen.getByText(unknown)).toBeTruthy();
});

it.each(["\n", "\r\n", " "])("rejects two pasted URLs separated by %j before sending either", async separator => {
  const { props, start } = fixture();
  render(<PastePage {...props} />);
  await idle();
  enter("https://one.invalid/" + separator + url);
  fireEvent.click(save());
  expect(start).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toContain(words.invalid);
  expect(document.activeElement).toBe(screen.getByLabelText(words.label));
});

const opening = { kind: "page", projectId, ...running, finished: false } as const;

it.each(["finish", "opening", "start", "lost start", "stop"])("honours a reconnect lock despite a late %s", async event => {
  const { props, status, start, stop } = fixture();
  const gate = deferred();
  const post = deferred();
  const starting = event === "start" || event === "lost start";
  if (event === "lost start") start.mockImplementation(async () => { await post.promise; throw new Error(); });
  else start.mockReturnValue(post.promise);
  stop.mockReturnValue(post.promise);
  status.mockResolvedValueOnce(starting || event === "opening" ? {} : { running })
    .mockImplementationOnce(async () => { await gate.promise; throw locked; })
    .mockRejectedValue(new Error());
  const view = render(<PastePage {...props} />);
  if (starting) await submit();
  else if (event === "opening") await idle();
  else await screen.findByText(words.opening);
  if (event === "stop") fireEvent.click(stopButton()!);
  view.rerender(<PastePage {...props} reconnect={1} />);
  if (event === "finish" || event === "opening") {
    view.rerender(<PastePage {...props} reconnect={1} progress={event === "finish" ? finished : opening} />);
  } else {
    await post.resolve({ captureId });
  }
  await gate.resolve(undefined);
  expect(props.onLock).toHaveBeenCalledTimes(1);
  expect(screen.queryByLabelText(words.label)).toBeNull();
  expect(screen.queryByText(words.pdf)).toBeNull();
  expect(stopButton()).toBeNull();
});

it("can stop a confirmed run while the start reply is still outstanding", async () => {
  const { props, start, status, stop } = fixture();
  start.mockReturnValue(deferred().promise);
  status.mockResolvedValueOnce({}).mockResolvedValue({ running });
  const view = render(<PastePage {...props} />);
  await submit();
  view.rerender(<PastePage {...props} progress={opening} />);
  await screen.findByText(words.opening);
  fireEvent.click(stopButton()!);
  expect(stop).toHaveBeenCalledTimes(1);
  await act(async () => {});
  expect(start).toHaveBeenCalledTimes(1);
});

it.each(["pending", "lost"])("keeps a confirmed finish and releases Save with a %s start reply", async reply => {
  const { props, status, start } = fixture();
  const post = deferred();
  start.mockImplementation(async () => { await post.promise; throw new Error(); });
  status.mockResolvedValueOnce({}).mockResolvedValueOnce({ running }).mockResolvedValue({ last });
  const view = render(<PastePage {...props} />);
  await submit();
  view.rerender(<PastePage {...props} progress={opening} />);
  await screen.findByText(words.opening);
  view.rerender(<PastePage {...props} progress={finished} />);
  await screen.findByText(words.pdf);
  if (reply === "lost") await post.resolve(undefined);
  view.rerender(<PastePage {...props} reconnect={1} progress={finished} />);
  await act(async () => {});
  expect(screen.queryByText(unknown)).toBeNull();
  expect(screen.getByText(words.pdf)).toBeTruthy();
  expect(save().disabled).toBe(false);
  expect(start).toHaveBeenCalledTimes(1);
});

it("never substitutes the previous result when the start reply is lost before a run is confirmed", async () => {
  const { props, status, start } = fixture();
  start.mockRejectedValue(new Error());
  status.mockResolvedValue({ last: { ...last, captureId: previous } });
  render(<PastePage {...props} />);
  await screen.findByText(words.pdf);
  await submit();
  await idle();
  expect(screen.getByText(unknown)).toBeTruthy();
  expect(screen.queryByText(words.pdf)).toBeNull();
  expect(start).toHaveBeenCalledTimes(1);
});

it("recovers a missed finish and targets only the next confirmed run for Stop", async () => {
  const { props, status, stop } = fixture();
  status.mockResolvedValueOnce({ running: { captureId: previous, phase: "saving" } })
    .mockResolvedValue({ running, last: { ...last, captureId: previous } });
  const view = render(<PastePage {...props} />);
  await screen.findByText(words.saving);
  view.rerender(<PastePage {...props} reconnect={1} />);
  await act(async () => {});
  expect(screen.queryByText(unknown)).toBeNull();
  expect(screen.getByText(words.opening)).toBeTruthy();
  fireEvent.click(stopButton()!);
  expect(stop).toHaveBeenCalledTimes(1);
  await act(async () => {});
});

it("does not discard a pending Stop lock after a finish and a new Save attempt", async () => {
  const { props, status, start, stop } = fixture();
  const gate = deferred();
  status.mockResolvedValue({ running });
  stop.mockImplementation(async () => { await gate.promise; throw locked; });
  start.mockReturnValue(deferred().promise);
  const view = render(<PastePage {...props} />);
  await screen.findByText(words.opening);
  fireEvent.click(stopButton()!);
  view.rerender(<PastePage {...props} progress={finished} />);
  await act(async () => {});
  if (screen.queryByText(words.save)?.closest("button")?.disabled === false) await submit();
  await gate.resolve(undefined);
  expect(props.onLock).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(words.pdf)).toBeNull();
  expect(screen.queryByLabelText(words.label)).toBeNull();
});

it.each([true, false])("hands focus to the heading only when removing the focused form (focus stays %s)", async stays => {
  const { props, status } = fixture();
  const gate = deferred();
  status.mockResolvedValueOnce({}).mockReturnValue(gate.promise);
  render(<><button>Other</button><PastePage {...props} /></>);
  await idle();
  enter(url);
  save().focus();
  fireEvent.click(save());
  const other = screen.getByRole("button", { name: "Other" });
  if (!stays) other.focus();
  await gate.resolve({ running });
  await screen.findByText(words.opening);
  expect(document.activeElement).toBe(stays ? screen.getByRole("heading", { name: words.heading }) : other);
});

it("drops a late lock from an old client without closing the new session", async () => {
  const old = fixture();
  const fresh = fixture();
  const gate = deferred();
  old.status.mockImplementation(async () => { await gate.promise; throw locked; });
  const view = render(<PastePage {...old.props} />);
  view.rerender(<PastePage {...fresh.props} />);
  await idle();
  enter(url);
  await gate.resolve(undefined);
  expect(old.props.onLock).not.toHaveBeenCalled();
  expect(fresh.props.onLock).not.toHaveBeenCalled();
  expect(screen.getByDisplayValue(url)).toBeTruthy();
});

it("still refuses a stale result after retrying a failed status read for a lost start", async () => {
  const { props, status, start } = fixture();
  start.mockRejectedValue(new Error());
  status.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error())
    .mockResolvedValue({ last: { ...last, captureId: previous } });
  render(<PastePage {...props} />);
  await submit();
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  await idle();
  expect(screen.getByText(unknown)).toBeTruthy();
  expect(screen.queryByText(words.pdf)).toBeNull();
  expect(start).toHaveBeenCalledTimes(1);
});

it("confirms a fast finish when both events overtake the running status and the start reply hangs", async () => {
  const { props, status, start } = fixture();
  const gate = deferred();
  start.mockReturnValue(deferred().promise);
  status.mockResolvedValueOnce({}).mockReturnValueOnce(gate.promise).mockResolvedValue({ last });
  const view = render(<PastePage {...props} />);
  await submit();
  view.rerender(<PastePage {...props} progress={opening} />);
  view.rerender(<PastePage {...props} progress={finished} />);
  await gate.resolve({ running });
  expect(screen.getByText(words.pdf)).toBeTruthy();
  expect(save().disabled).toBe(false);
  expect(status).toHaveBeenCalledTimes(3);
  expect(start).toHaveBeenCalledTimes(1);
});

it("keeps a late finish private while Stop and the access check are outstanding", async () => {
  const { props, status, stop } = fixture();
  const gate = deferred();
  const check = deferred();
  status.mockResolvedValueOnce({ running }).mockReturnValue(check.promise);
  stop.mockImplementation(async () => { await gate.promise; throw locked; });
  const view = render(<PastePage {...props} />);
  await screen.findByText(words.opening);
  fireEvent.click(stopButton()!);
  view.rerender(<PastePage {...props} progress={finished} />);
  await act(async () => {});
  expect(screen.queryByText(words.pdf)).toBeNull();
  expect(screen.queryByLabelText(words.label)).toBeNull();
  await gate.resolve(undefined);
  await check.resolve({ last });
  expect(props.onLock).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(words.pdf)).toBeNull();
  expect(screen.queryByLabelText(words.label)).toBeNull();
});

it.each([
  ["pending", words.port], ["lost", words.port],
  ["pending", words.pdf], ["lost", words.pdf],
] as const)("recovers an immediate finish with a %s start reply and no running snapshot (%s)", async (reply, result) => {
  const { props, status, start } = fixture();
  const post = deferred();
  start.mockImplementation(async () => { await post.promise; throw new Error(); });
  const outcome = result === words.port ? { captureId, end: "port" as const } : last;
  const done = { ...opening, ...outcome, finished: true } as const;
  status.mockResolvedValueOnce({ last: { captureId: previous, end: "stopped" } })
    .mockResolvedValue({ last: outcome });
  const view = render(<PastePage {...props} />);
  await screen.findByText(words.stopped);
  await submit();
  view.rerender(<PastePage {...props} progress={opening} />);
  view.rerender(<PastePage {...props} progress={done} />);
  await act(async () => {});
  if (reply === "lost") await post.resolve(undefined);
  view.rerender(<PastePage {...props} reconnect={1} progress={done} />);
  await act(async () => {});
  expect(screen.getByText(result)).toBeTruthy();
  expect(screen.queryByText(unknown)).toBeNull();
  expect(save().disabled).toBe(false);
  expect(start).toHaveBeenCalledTimes(1);
});

it.each(["replayed", "unrelated", "other project"])("refuses %s history after losing the start reply", async kind => {
  const { props, status, start } = fixture();
  const post = deferred();
  start.mockImplementation(async () => { await post.promise; throw new Error(); });
  const old = { ...last, captureId: previous };
  status.mockResolvedValueOnce({ last: old }).mockResolvedValue({ last: kind === "other project" ? last : old });
  const view = render(<PastePage {...props} />);
  await screen.findByText(words.pdf);
  await submit();
  const event = { ...finished, captureId: kind === "replayed" ? previous : captureId,
    projectId: kind === "other project" ? sourceId : projectId };
  view.rerender(<PastePage {...props} progress={event} />);
  await post.resolve(undefined);
  view.rerender(<PastePage {...props} progress={event} reconnect={1} />);
  await idle();
  expect(screen.queryByText(words.pdf)).toBeNull();
  expect(screen.getByText(unknown)).toBeTruthy();
  expect(start).toHaveBeenCalledTimes(1);
});

const conflict = new ApiClientError(409, { code: "CONFLICT", message: "This tool is being changed already. Wait until that has finished." });
const missing = new ApiClientError(409, { code: "TOOL_NOT_INSTALLED", reason: "page-browser", message: url });

it.each([
  { reply: "pending", refusal: conflict }, { reply: "lost", refusal: conflict },
  { reply: "pending", refusal: missing }, { reply: "lost", refusal: missing },
])("ignores an old PDF with a $reply start after $refusal.code", async ({ reply, refusal }) => {
  const { props, status, start } = fixture();
  const post = deferred();
  start.mockRejectedValueOnce(refusal).mockImplementation(async () => { await post.promise; throw new Error(); });
  status.mockResolvedValue({ last });
  if (refusal === missing) status.mockResolvedValueOnce({ running });
  const view = render(<PastePage {...props} />);
  if (refusal === missing) {
    await screen.findByText(words.opening);
    view.rerender(<PastePage {...props} progress={finished} />);
  }
  await screen.findByText(words.pdf);
  await submit();
  await idle();
  expect(screen.queryByText(words.pdf)).toBeNull();
  await submit();
  view.rerender(<PastePage {...props} progress={{ ...finished }} />);
  await act(async () => {});
  if (reply === "lost") await post.resolve(undefined);
  expect(screen.queryByText(words.pdf)).toBeNull();
  expect(save().disabled).toBe(reply === "pending");
  if (reply === "lost") expect(screen.getByText(unknown)).toBeTruthy();
  expect(start).toHaveBeenCalledTimes(2);
});

it("recovers a new fast finish after a refusal, a replay and a lost start reply", async () => {
  const { props, status, start } = fixture();
  start.mockRejectedValueOnce(conflict).mockRejectedValue(new Error());
  status.mockResolvedValue({ last: { captureId: previous, end: "stopped" } });
  const view = render(<PastePage {...props} />);
  await screen.findByText(words.stopped);
  await submit();
  await screen.findByText(conflict.message);
  await submit();
  await screen.findByText(unknown);
  view.rerender(<PastePage {...props} progress={{ ...opening, captureId: previous }} />);
  await idle();
  expect(screen.queryByText(words.stopped)).toBeNull();
  status.mockResolvedValue({ last });
  view.rerender(<PastePage {...props} reconnect={1} />);
  await idle();
  expect(screen.getByText(unknown)).toBeTruthy();
  view.rerender(<PastePage {...props} reconnect={1} progress={finished} />);
  await screen.findByText(words.pdf);
  expect(screen.queryByText(unknown)).toBeNull();
  expect(start).toHaveBeenCalledTimes(2);
});

it("checks the status again if the lost start's first progress follows an unconfirmed last result", async () => {
  const { props, status, start } = fixture();
  start.mockRejectedValue(new Error());
  status.mockResolvedValueOnce({ last: { captureId: previous, end: "stopped" } })
    .mockResolvedValue({ last });
  const view = render(<PastePage {...props} />);
  await submit();
  await idle();
  expect(screen.queryByText(words.pdf)).toBeNull();
  expect(screen.getByText(unknown)).toBeTruthy();
  view.rerender(<PastePage {...props} progress={finished} />);
  await act(async () => {});
  expect(screen.getByText(words.pdf)).toBeTruthy();
  expect(status).toHaveBeenCalledTimes(3);
  expect(start).toHaveBeenCalledTimes(1);
});
