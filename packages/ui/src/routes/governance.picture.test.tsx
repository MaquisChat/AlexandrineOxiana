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

async function openProject() {
  vi.stubGlobal("crypto", webcrypto);
  const writes: unknown[] = [];
  const saved = new Map<string, string>();
  const readable = { readable: true, issues: [], violations: [], warnings: [] };
  let unlocked = true;
  let push!: (mode: string) => void;
  const events = new ReadableStream<Uint8Array>({
    start(controller) {
      push = (mode) => controller.enqueue(new TextEncoder().encode(`event: library.state\ndata: ${JSON.stringify({ open: true, mode })}\n\n`));
      push("read-write");
    },
  });
  server.use(
    http.get(url("/events"), () => new HttpResponse(events, { headers: { "content-type": "text/event-stream" } })),
    http.get(url("/libraries"), () => HttpResponse.json({ libraries: [], current: { mode: "read-write" } })),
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
      return HttpResponse.json({ ...readable, yaml, sha256: sha256(yaml), pictureCommentsApproved });
    }),
    http.put(url("/projects/:id/governance"), async ({ params, request }) => {
      const id = String(params.id);
      const body = await request.json() as { yaml: string };
      writes.push({ id, body });
      saved.set(id, body.yaml);
      return HttpResponse.json({ ...readable, sha256: sha256(body.yaml), loosened: ["consent.instagramPictureComments"], pictureCommentsApproved: true });
    }),
  );
  const client = createClient(BASE, TOKEN);
  function Host() {
    return <GovernanceRoutes client={client} loc={useLocation()} />;
  }
  window.history.replaceState(null, "", "/governance?project=p1");
  render(<Host />);
  await screen.findByText("Nothing is due for destruction.");
  expect(box().checked).toBe(false);
  expect(screen.getByText(notice)).toBeTruthy();
  await waitFor(() => expect(box().disabled).toBe(false));
  return {
    writes,
    change(state: "locked" | "read-only" | "read-write") {
      unlocked = state !== "locked";
      push(state === "read-only" ? state : "read-write");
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

async function saveFreshDecision(id: string, writes: unknown[]) {
  enterDecision(fresh, true);
  expect(writes).toEqual([]);
  fireEvent.click(save());
  await screen.findByText("Saved.");
  expect(writes).toEqual([{
    id,
    body: { baseSha256: sha256(rules(id, false)), yaml: rules(id, true), pictureComments: { action: "enable", ...fresh } },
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
    await saveFreshDecision("p1", writes);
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
    await saveFreshDecision("p2", writes);
    await user.selectOptions(picker(), "p1");
    await screen.findByText("Nothing is due for destruction.");
    expectDiscarded();
    enterDecision(fresh, false);
    expect(writes).toHaveLength(1);
  });
});

it("turns a saved approval off on lock and waits for fresh proof on unlock", async () => {
  const { change, writes } = await openProject();
  await saveFreshDecision("p1", writes);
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
    return HttpResponse.json({ yaml, sha256: sha256(yaml), readable: true, issues: [], violations: [], warnings: [], pictureCommentsApproved: true });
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
