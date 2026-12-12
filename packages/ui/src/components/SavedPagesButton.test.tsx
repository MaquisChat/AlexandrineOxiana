import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { expect, it } from "vitest";
import { PAGE_TEXT_TEXT as words } from "@ao/shared";
import { Library } from "../screens/Library";
import { CURRENT_RW, libraryHandlers, server, serviceError, testApi, url, useMockService } from "../test/service";

useMockService();

const path = url("/projects/:id/page-text");
const current = { ...CURRENT_RW, mode: "read-write" } as const;
const state = { open: true, ...current };
const job = { jobId: "one", total: 3 };
const button = () => screen.findByRole<HTMLButtonElement>("button", { name: words.button });

function show() {
  let stream: ReadableStreamDefaultController<Uint8Array>;
  const send = (type: string, data: unknown) => stream.enqueue(new TextEncoder().encode(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`));
  server.use(http.get(url("/zotero/sync"), () => HttpResponse.json({ links: [], readOnly: false, settingsNewer: false, keyStored: false, automatic: false, everyMinutes: 60 })));
  server.use(http.get(url("/events"), () => new HttpResponse(new ReadableStream({
    start(c) {
      stream = c;
      send("library.state", state);
    },
  }), { headers: { "content-type": "text/event-stream" } })));
  render(<Library api={testApi()} current={current} />);
  return {
    send,
    progress: (data: object) => send("job.progress", { kind: "page-text", ...job, projectId: "p1", done: 2, finished: false, ...data }),
  };
}

it("shows the approved explanation, starts once, follows only that job and counts again after the press", async () => {
  let missing = 3;
  let starts = 0;
  server.use(
    http.get(path, () => HttpResponse.json({ missing, running: null })),
    http.post(path, () => { starts++; return HttpResponse.json(job); }),
    ...libraryHandlers(),
  );
  const { progress } = show();
  const user = userEvent.setup();
  const press = await button();
  expect(screen.getByText(words.missing(3))).toBeTruthy();
  expect(screen.getByText("The app makes the text of saved pages searchable. It also records any title, author, date and site the pages provide. Your edits are kept.")).toBeTruthy();
  await user.dblClick(press);
  expect(starts).toBe(1);
  expect(press.disabled).toBe(true);
  expect(screen.getByText(words.reading)).toBeTruthy();
  progress({ jobId: "other", finished: true });
  progress({ projectId: "p2", finished: true });
  progress({});
  const bar = await screen.findByRole("progressbar", { name: words.progress });
  await waitFor(() => expect(bar.getAttribute("value")).toBe("2"));
  expect(bar.closest("[role=status]")).toBeNull();
  expect(screen.getByRole("status", { name: "Background jobs" }).textContent).toBe("");
  missing = 1;
  progress({ done: 3, finished: true, added: 2, failed: 1 });
  await screen.findByText("Finished: 2 pages made searchable, 1 could not be read.");
  await screen.findByText(words.missing(1));
  expect((await button()).disabled).toBe(false);
});

it("picks up a running job even at zero missing, then hides the press and keeps the result", async () => {
  let running: (typeof job & { done: number }) | null = { ...job, done: 1 };
  server.use(http.get(path, () => HttpResponse.json({ missing: 0, running })), ...libraryHandlers());
  const { progress } = show();
  expect((await button()).disabled).toBe(true);
  running = null;
  progress({ done: 3, finished: true, added: 3 });
  await screen.findByText(words.finished(3));
  expect(screen.queryByText(words.button)).toBeNull();
});

it("handles an end before the start reply and never exposes counts after lock", async () => {
  let answer!: () => void;
  const held = new Promise<void>(resolve => { answer = resolve; });
  server.use(
    http.get(path, () => HttpResponse.json({ missing: 3, running: null })),
    http.post(path, async () => { await held; return HttpResponse.json(job); }),
    ...libraryHandlers(),
  );
  const { progress } = show();
  await userEvent.click(await button());
  progress({ finished: true, stopped: "locked" });
  answer();
  await screen.findByText(words.stopped);
  expect(screen.queryByText(words.missing(3))).toBeNull();
  expect(screen.queryByText(words.button)).toBeNull();
});

it("does not count a locked selection or show a previous project's late answer", async () => {
  const reads: string[] = [];
  let answer!: () => void;
  const held = new Promise<void>(resolve => { answer = resolve; });
  server.use(http.get(path, async ({ params }) => {
    reads.push(String(params.id));
    await held;
    return HttpResponse.json({ missing: 3, running: null });
  }), ...libraryHandlers());
  show();
  await waitFor(() => expect(reads).toContain("p1"));
  await userEvent.click(await screen.findByRole("button", { name: /Clinic interviews/ }));
  answer();
  await screen.findByLabelText(/Passphrase/i);
  expect(reads).not.toContain("p2");
  expect(screen.queryByText(words.button)).toBeNull();
});

it("recounts on a state change and drops all page information when the library goes away", async () => {
  let missing = 0;
  let reads = 0;
  server.use(http.get(path, () => { reads++; return HttpResponse.json({ missing, running: null }); }), ...libraryHandlers());
  const { send } = show();
  await waitFor(() => expect(reads).toBeGreaterThan(0));
  expect(screen.queryByText(words.button)).toBeNull();
  missing = 2;
  send("library.state", state);
  await button();
  send("source.wait", { libraryFolder: { lockWaiting: false, gone: true } });
  await waitFor(() => expect(screen.queryByText(words.button)).toBeNull());
  send("library.state", state);
  await button();
  send("library.state", { ...state, libraryId: "elsewhere" });
  await waitFor(() => expect(screen.queryByText(words.button)).toBeNull());
});

it("shows a conflict once and adopts the job already running", async () => {
  let busy = false;
  server.use(
    http.get(path, () => HttpResponse.json({ missing: 3, running: busy ? { ...job, done: 1 } : null })),
    http.post(path, () => { busy = true; return serviceError(409, "PAGE_TEXT_RUNNING", words.running); }),
    ...libraryHandlers(),
  );
  show();
  await userEvent.click(await button());
  await screen.findByText(words.running);
  await screen.findByRole("progressbar", { name: words.progress });
  expect((await button()).disabled).toBe(true);
});

it("an HTTP lock refusal clears the selection's counts without displaying service details", async () => {
  server.use(
    http.get(path, () => HttpResponse.json({ missing: 1, running: null })),
    http.post(path, () => serviceError(423, "PROJECT_LOCKED", "private")),
    ...libraryHandlers(),
  );
  show();
  await userEvent.click(await button());
  await screen.findByLabelText(/Passphrase/i);
  expect(screen.queryByText(words.missing(1))).toBeNull();
  expect(screen.queryByText(/private/)).toBeNull();
});

it("does not restore progress when a start is answered after closure", async () => {
  let answer!: () => void;
  const held = new Promise<void>(resolve => { answer = resolve; });
  server.use(
    http.get(path, () => HttpResponse.json({ missing: 1, running: null })),
    http.post(path, async () => { await held; return HttpResponse.json(job); }),
    ...libraryHandlers(),
  );
  const { send } = show();
  await userEvent.click(await button());
  send("library.state", { open: false });
  await waitFor(() => expect(screen.queryByText(words.button)).toBeNull());
  answer();
  await held;
  expect(screen.queryByText(words.reading)).toBeNull();
});

it("a failed start uses the approved failure text and allows a retry", async () => {
  server.use(
    http.get(path, () => HttpResponse.json({ missing: 1, running: null })),
    http.post(path, () => serviceError(500, "INTERNAL", "مثال")),
    ...libraryHandlers(),
  );
  show();
  await userEvent.click(await button());
  const failure = await screen.findByText(/The saved pages could not be made searchable\..*مثال/);
  expect(failure.dir).toBe("auto");
  expect((await button()).disabled).toBe(false);
});
