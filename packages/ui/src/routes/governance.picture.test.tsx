import { createHash, webcrypto } from "node:crypto";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createClient } from "../api/client";
import { navigate, useLocation } from "../navigation";
import { BASE, TOKEN, server, url, useMsw } from "../test/msw-governance";
import { GovernanceRoutes } from "./governance";

useMsw();
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const label = "Comments on Instagram picture posts, fetched with your browser's sign-in";
const notice = "Instaloader uses your signed-in account to request comments and replies. This can make many requests. Instagram may limit or suspend your account. Comments can include people's names and other personal information.";
const title = "Turning on comments on Instagram picture posts for this project";
const locked = "This project is locked, so its rules cannot be changed until it is unlocked.";
const readOnly = "This library is open read-only here, so its rules cannot be changed.";
const old = { reason: "Discarded decision", by: "First reviewer" };
const fresh = { reason: "Independent decision", by: "Second reviewer" };
const rules = (id: string, on: boolean) => `# Règles ${id}\nconsent:\n  instagramPictureComments: ${on}\n`;
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const box = () => screen.getByRole("checkbox", { name: label }) as HTMLInputElement;
const save = () => screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement;

const writable = { open: true, libraryId: "a", mode: "read-write" };

async function openProject(first?: Promise<void>, approved = false) {
  vi.stubGlobal("crypto", webcrypto);
  const writes: unknown[] = [];
  const saved = new Map<string, string>();
  if (approved) saved.set("p1", rules("p1", true));
  const readable = { readable: true, issues: [], violations: [], warnings: [] };
  let unlocked = true;
  // The library the service has open: it follows every pushed state that names one.
  let current = "a";
  let push!: (state: Record<string, unknown>) => void;
  const events = new ReadableStream<Uint8Array>({
    start(controller) {
      push = (state) => {
        if (typeof state.libraryId === "string") current = state.libraryId;
        controller.enqueue(new TextEncoder().encode(`event: library.state\ndata: ${JSON.stringify(state)}\n\n`));
      };
      if (!first) push(writable);
    },
  });
  server.use(
    http.get(url("/events"), () => new HttpResponse(events, { headers: { "content-type": "text/event-stream" } })),
    http.get(url("/libraries"), async () => {
      if (first) await first;
      return HttpResponse.json({ libraries: [], current: writable });
    }),
    http.get(url("/projects"), () => HttpResponse.json({ projects: [
      { id: "p1", name: "First project", encrypted: true, unlocked },
      { id: "p2", name: "Second project", encrypted: true, unlocked: true },
    ] })),
    http.get(url("/projects/:id/protocol/documents"), () => HttpResponse.json({ documents: [] })),
    http.get(url("/projects/:id/retention"), () => HttpResponse.json({ destroyAfter: null, due: [] })),
    http.get(url("/projects/:id/governance"), ({ params }) => {
      const id = String(params.id);
      const yaml = saved.get(id) ?? rules(id, false);
      const pictureCommentsApproved = saved.has(id) && (id !== "p1" || unlocked);
      return HttpResponse.json({ ...readable, yaml, sha256: sha256(yaml), pictureCommentsApproved, libraryId: current });
    }),
    http.put(url("/projects/:id/governance"), async ({ params, request }) => {
      const id = String(params.id);
      const body = await request.json() as { yaml: string };
      writes.push({ id, body });
      saved.set(id, body.yaml);
      return HttpResponse.json({ ...readable, sha256: sha256(body.yaml), loosened: ["consent.instagramPictureComments"], pictureCommentsApproved: true, libraryId: current });
    }),
  );
  const client = createClient(BASE, TOKEN);
  function Host() {
    return <GovernanceRoutes client={client} loc={useLocation()} />;
  }
  window.history.replaceState(null, "", "/governance?project=p1");
  render(<Host />);
  await screen.findByText("Nothing is due for destruction.");
  expect(screen.getByText(notice)).toBeTruthy();
  if (!first) {
    await waitFor(() => expect(box().disabled).toBe(false));
    expect(box().checked).toBe(false);
  }
  return {
    writes,
    push,
    library: () => current,
    change(state: "locked" | "read-only" | "read-write") {
      unlocked = state !== "locked";
      push(state === "read-only" ? { ...writable, mode: state } : writable);
    },
  };
}

function enterDecision(details: typeof fresh, stage: boolean) {
  fireEvent.click(box());
  const dialog = within(screen.getByRole("dialog", { name: title }));
  const reason = dialog.getByRole("textbox", { name: "Reason" }) as HTMLTextAreaElement;
  const by = dialog.getByRole("textbox", { name: "Approved by" }) as HTMLInputElement;
  expect([reason.value, by.value]).toEqual(["", ""]);
  fireEvent.change(reason, { target: { value: details.reason } });
  fireEvent.change(by, { target: { value: details.by } });
  if (stage) {
    fireEvent.click(dialog.getByRole("button", { name: "Record reason" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(save().disabled).toBe(false);
  }
}

function expectDiscarded() {
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(box().checked).toBe(false);
  expect(save().disabled).toBe(true);
  for (const value of [old.reason, old.by]) {
    expect(document.body.textContent).not.toContain(value);
    expect(screen.queryByDisplayValue(value)).toBeNull();
  }
}

async function saveFreshDecision(id: string, writes: unknown[], libraryId: string) {
  enterDecision(fresh, true);
  expect(writes).toEqual([]);
  fireEvent.click(save());
  await screen.findByText("Saved.");
  expect(writes).toEqual([{
    id,
    body: { baseSha256: sha256(rules(id, false)), yaml: rules(id, true), libraryId, pictureComments: { action: "enable", ...fresh } },
  }]);
  expect(box().checked).toBe(true);
  expect(save().disabled).toBe(true);
}

describe.each([
  { phase: "with the dialog open", staged: false },
  { phase: "after recording the reason", staged: true },
])("picture comments $phase", ({ staged }) => {
  it.each([
    ["locked", locked],
    ["read-only", readOnly],
  ] as const)("discards the decision when the project becomes %s and requires a fresh reason after access returns", async (state, why) => {
    const { change, writes } = await openProject();
    enterDecision(old, staged);
    change(state);
    await screen.findByText(why);
    expectDiscarded();
    expect(box().disabled).toBe(true);
    change("read-write");
    await waitFor(() => expect(box().disabled).toBe(false));
    expectDiscarded();
    await saveFreshDecision("p1", writes, "a");
  });

  it("keeps the decision out of the next project and forgets it on return", async () => {
    const { writes } = await openProject();
    enterDecision(old, staged);
    const user = userEvent.setup();
    const picker = () => screen.getByRole("combobox", { name: "Project" });
    // History can change while the modal makes the project picker inert.
    if (staged) await user.selectOptions(picker(), "p2");
    else act(() => navigate("/governance?project=p2"));
    await screen.findByText("Nothing is due for destruction.");
    expectDiscarded();
    await saveFreshDecision("p2", writes, "a");
    await user.selectOptions(picker(), "p1");
    await screen.findByText("Nothing is due for destruction.");
    expectDiscarded();
    enterDecision(fresh, false);
    expect(writes).toHaveLength(1);
  });
});

it("turns a saved approval off on lock and waits for fresh proof on unlock", async () => {
  const { change, writes, library } = await openProject();
  await saveFreshDecision("p1", writes, "a");
  change("locked");
  await screen.findByText(locked);
  expect(box().disabled).toBe(true);
  expect(box().checked).toBe(false);

  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let reading = false;
  server.use(http.get(url("/projects/p1/governance"), async () => {
    reading = true;
    await gate;
    const yaml = rules("p1", true);
    return HttpResponse.json({ yaml, sha256: sha256(yaml), readable: true, issues: [], violations: [], warnings: [], pictureCommentsApproved: true, libraryId: library() });
  }));
  try {
    change("read-write");
    await waitFor(() => expect(screen.queryByText(locked)).toBeNull());
    await waitFor(() => expect(reading).toBe(true));
    expect(box().checked).toBe(false);
  } finally {
    release();
  }
  await waitFor(() => expect(box().checked).toBe(true));
  expect(writes).toHaveLength(1);
});

function nextProjectList() {
  server.use(http.get(url("/projects"), () => HttpResponse.json({
    projects: [{ id: "p1", name: "Refreshed project", encrypted: true, unlocked: true }],
  })));
}

it.each(["closing and reopening", "switching libraries", "batched mode changes", "a closed library response"])(
  "discards a staged approval after %s even with identical project id and rules",
  async (scenario) => {
    const { push, writes } = await openProject();
    enterDecision(old, true);
    nextProjectList();
    if (scenario === "batched mode changes") {
      push({ ...writable, mode: "read-only" });
      push(writable);
    } else if (scenario === "switching libraries") {
      push({ ...writable, libraryId: "b" });
    } else {
      server.use(http.get(url("/projects"), () => HttpResponse.json(
        { error: { code: "LIBRARY_CLOSED", message: "No library." } }, { status: 409 },
      ), { once: true }));
      push(scenario === "a closed library response" ? writable : { open: false });
      await screen.findByText("No library.");
      expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
      push(writable);
    }
    await screen.findByText(/Refreshed project/);
    await waitFor(() => expect(box().disabled).toBe(false));
    if (!save().disabled) {
      fireEvent.click(save());
      await screen.findByText("Saved.");
    }
    expect(writes).toEqual([]);
    expectDiscarded();
    await saveFreshDecision("p1", writes, scenario === "switching libraries" ? "b" : "a");
  },
);

it("keeps ordinary edits through a project list refresh in the same writable library", async () => {
  const { push } = await openProject();
  fireEvent.click(screen.getByRole("button", { name: "View governance.yaml" }));
  const yaml = rules("p1", false) + "# unsaved change\n";
  fireEvent.change(screen.getByLabelText("governance.yaml"), { target: { value: yaml } });
  nextProjectList();
  push(writable);
  await screen.findByText(/Refreshed project/);
  expect((screen.getByLabelText("governance.yaml") as HTMLTextAreaElement).value).toBe(yaml);
  expect(save().disabled).toBe(false);
});

it("drops an enable still computing its hash when a lock arrives before dispatch", async () => {
  const { change, writes } = await openProject();
  enterDecision(old, true);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const digest = webcrypto.subtle.digest.bind(webcrypto.subtle);
  const spy = vi.spyOn(webcrypto.subtle, "digest").mockImplementationOnce(async (algorithm, bytes) => {
    await gate;
    return digest(algorithm, bytes);
  });
  try {
    fireEvent.click(save());
    expect(spy).toHaveBeenCalled();
    change("locked");
    await screen.findByText(locked);
    expectDiscarded();
    change("read-write");
    await waitFor(() => expect(box().disabled).toBe(false));
    expect(writes).toEqual([]);
    await act(async () => {
      release();
      await spy.mock.results[0]!.value;
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(writes).toEqual([]);
    expectDiscarded();
  } finally {
    release();
    spy.mockRestore();
  }
});

it.each(["event", "list"])("waits for the first library identity from the %s, fresh project names and fresh rules before asking for approval", async (source) => {
  let identify!: () => void;
  const initial = new Promise<void>((resolve) => { identify = resolve; });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  try {
    const { push, writes, library } = await openProject(initial);
    await screen.findByText(/First project/);
    expect(box().disabled).toBe(true);
    fireEvent.click(box());
    expectDiscarded();

    nextProjectList();
    let reading = false;
    server.use(http.get(url("/projects/p1/governance"), async () => {
      reading = true;
      await gate;
      const yaml = rules("p1", false);
      return HttpResponse.json({ yaml, sha256: sha256(yaml), readable: true, issues: [], violations: [], warnings: [], pictureCommentsApproved: false, libraryId: library() });
    }));
    if (source === "event") push({ open: true, libraryId: "b" });
    else identify();
    await waitFor(() => expect(reading).toBe(true));
    expect(box().disabled).toBe(true);
    release();
    await waitFor(() => expect(box().disabled).toBe(false));
    const picker = screen.getByRole("combobox", { name: "Project" }) as HTMLSelectElement;
    expect(picker.selectedOptions[0]?.textContent).toContain("Refreshed project");
    // An event can identify the library even if the opening list never answers.
    await saveFreshDecision("p1", writes, source === "event" ? "b" : "a");
  } finally {
    identify();
    release();
  }
});

it("keeps approval disabled if the first identified library's project list fails until a fresh list succeeds", async () => {
  let identify!: () => void;
  const initial = new Promise<void>((resolve) => { identify = resolve; });
  try {
    const { push, writes } = await openProject(initial);
    await screen.findByText(/First project/);
    nextProjectList();
    server.use(http.get(url("/projects"), () => HttpResponse.error(), { once: true }));
    push({ ...writable, libraryId: "b" });
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(box().disabled).toBe(true);
    fireEvent.click(box());
    expectDiscarded();
    expect(writes).toEqual([]);
    fireEvent.click(retry);
    await waitFor(() => expect(box().disabled).toBe(false));
    expect(screen.getByText(/Refreshed project/)).toBeTruthy();
  } finally {
    identify();
  }
});

it("preserves an ordinary draft and waits to carry its approval until the first library is identified", async () => {
  let identify!: () => void;
  const initial = new Promise<void>((resolve) => { identify = resolve; });
  try {
    const { writes } = await openProject(initial, true);
    fireEvent.click(screen.getByRole("button", { name: "View governance.yaml" }));
    const yaml = rules("p1", true) + "# ordinary edit\n";
    fireEvent.change(screen.getByLabelText("governance.yaml"), { target: { value: yaml } });
    expect(box().checked).toBe(false);
    expect(save().disabled).toBe(true);
    identify();
    await waitFor(() => expect(box().checked).toBe(true));
    expect((screen.getByLabelText("governance.yaml") as HTMLTextAreaElement).value).toBe(yaml);
    expect(writes).toEqual([]);
    fireEvent.click(save());
    await screen.findByText("Saved.");
    expect(writes).toEqual([{ id: "p1", body: { yaml, baseSha256: sha256(rules("p1", true)), libraryId: "a", pictureComments: { action: "carry" } } }]);
  } finally {
    identify();
  }
});
