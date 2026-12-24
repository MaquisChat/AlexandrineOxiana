/**
 * FR-956: the Governance form reads its rules a second time once the open library has identified itself. Text typed in a
 * field that is recorded on leaving it is neither lost nor silently ignored when that read is under way.
 */
import { createHash, webcrypto } from "node:crypto";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SOCIAL_MEDIA_BASIS_LABEL, WEB_PAGE_BASIS_LABEL } from "@ao/shared";
import { createClient } from "../api/client";
import { navigate, useLocation } from "../navigation";
import { BASE, TOKEN, server, url, useMsw } from "../test/msw-governance";
import { GovernanceRoutes } from "./governance";

useMsw();
beforeEach(() => void vi.stubGlobal("crypto", webcrypto));
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const RULES = "captureMethods: [manual_upload]\nprotocol:\n  platforms: [forum]\n  languages: [Farsi, Dari]\n";
const answer = (yaml: string) => HttpResponse.json({ yaml, sha256: createHash("sha256").update(yaml).digest("hex"), readable: true, issues: [], violations: [], warnings: [], pictureCommentsApproved: false });

const field = (name: string) => screen.getByRole("textbox", { name }) as HTMLInputElement;
const page = () => field(WEB_PAGE_BASIS_LABEL);
const social = () => field(SOCIAL_MEDIA_BASIS_LABEL);
/** An edit that needs no reason: a language taken out. */
const dropDari = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.type(field("Languages"), "{Backspace>6/}{Tab}");
  expect(raw().value).not.toContain("Dari");
};
const platforms = () => field("Platforms");
const save = () => screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement;
const raw = () => screen.getByRole("textbox", { name: "governance.yaml", hidden: true }) as HTMLTextAreaElement;
const dialogs = () => screen.queryAllByRole("dialog").length;

/** Opens the form of p1 with its first rules shown; `reread` starts the second read, which waits for `finish`. */
async function open() {
  let identify!: () => void;
  const identified = new Promise<void>((resolve) => { identify = resolve; });
  let settle!: (r: Response) => void;
  const second = new Promise<Response>((resolve) => { settle = resolve; });
  let reads = 0;
  let locked = false;
  let push!: (state: Record<string, unknown>) => void;
  const events = new ReadableStream<Uint8Array>({
    start(controller) {
      push = (state) => controller.enqueue(new TextEncoder().encode(`event: library.state\ndata: ${JSON.stringify(state)}\n\n`));
    },
  });
  // The real service opens every stream with the state as it is; this first one does not yet name the library.
  push({ open: true });
  server.use(
    http.get(url("/events"), () => new HttpResponse(events, { headers: { "content-type": "text/event-stream" } })),
    http.get(url("/libraries"), async () => {
      await identified;
      return HttpResponse.json({ libraries: [], current: { libraryId: "a", mode: "read-write" } });
    }),
    http.get(url("/projects"), () => HttpResponse.json({ projects: [
      { id: "p1", name: "First project", encrypted: true, unlocked: !locked },
      { id: "p2", name: "Second project", encrypted: true, unlocked: true },
    ] })),
    http.get(url("/projects/:id/protocol/documents"), () => HttpResponse.json({ documents: [] })),
    http.get(url("/projects/:id/retention"), () => HttpResponse.json({ destroyAfter: null, due: [] })),
    http.get(url("/projects/p2/governance"), () => answer(RULES)),
    http.get(url("/projects/p1/governance"), () => {
      reads++;
      return reads === 2 ? second : answer(RULES);
    }),
  );
  const client = createClient(BASE, TOKEN);
  function Host() {
    return <GovernanceRoutes client={client} loc={useLocation()} />;
  }
  window.history.replaceState(null, "", "/governance?project=p1");
  render(<Host />);
  await screen.findByText("Nothing is due for destruction.");
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "View governance.yaml" }));
  return {
    user,
    reread: async () => {
      identify();
      await waitFor(() => expect(reads).toBe(2));
      await waitFor(() => expect(raw().readOnly).toBe(true));
    },
    finish: async (r: Response = answer(RULES)) => {
      await act(async () => {
        settle(r);
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
    },
    lock: (on: boolean) => {
      locked = on;
      push({ open: true, libraryId: "a", mode: "read-write" });
    },
    mode: (mode: string) => push({ open: true, libraryId: "a", mode }),
    reads: () => reads,
  };
}

/** The one dialog open is about `text`; records a reason in it. */
async function record(user: ReturnType<typeof userEvent.setup>, text: string) {
  const dialog = within(screen.getByRole("dialog", { name: "Record a reason" }));
  expect(dialog.getByText(new RegExp(text))).toBeTruthy();
  await user.type(dialog.getByRole("textbox", { name: "Reason" }), "Approved basis");
  await user.type(dialog.getByRole("textbox", { name: "Approved by" }), "Mira Vale");
  await user.click(dialog.getByRole("button", { name: "Record reason" }));
}

it.each(["{Tab}", "{Enter}", "{Enter}{Tab}"])("%s during the second read asks for the reason once, when the read ends", async (keys) => {
  const { user, reread, finish } = await open();
  await user.type(page(), "Public task");
  await reread();
  expect(document.activeElement).toBe(page());
  await user.keyboard(keys);
  expect(dialogs()).toBe(0);
  expect(raw().value).toBe(RULES);
  await finish();
  await record(user, "Public task");
  expect(dialogs()).toBe(0);
  expect(raw().value.match(/Public task/g)).toHaveLength(1);
  expect(page().value).toBe("Public task");
  expect(save().disabled).toBe(false);
});

it("typing goes on across the whole second read, and leaving the field afterwards asks as usual", async () => {
  const { user, reread, finish } = await open();
  await user.type(page(), "Public");
  await reread();
  await user.keyboard(" task");
  await finish();
  expect(dialogs()).toBe(0);
  expect(document.activeElement).toBe(page());
  await user.keyboard(" for study");
  expect(page().value).toBe("Public task for study");
  await user.tab();
  await record(user, "Public task for study");
  expect(raw().value).toContain("Public task for study");
});

it("a field left and returned to unchanged is still asked about once; cancelling puts the rules' value back", async () => {
  const { user, reread, finish } = await open();
  await reread();
  await user.type(page(), "Public task");
  await user.tab();
  await user.click(page());
  await finish();
  expect(dialogs()).toBe(1);
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(dialogs()).toBe(0);
  expect(page().value).toBe("");
  expect(document.activeElement).toBe(page());
  expect(raw().value).toBe(RULES);
  expect(save().disabled).toBe(true);
});

it("a field left, returned to and changed is asked about only when it is left again, with its last text", async () => {
  const { user, reread, finish } = await open();
  await reread();
  await user.type(page(), "Public");
  await user.tab();
  await user.type(page(), " task");
  await finish();
  expect(dialogs()).toBe(0);
  await user.tab();
  await record(user, "Public task");
  expect(dialogs()).toBe(0);
});

it.each(["Record reason", "Cancel"])("two fields left during the read are asked about in turn; the second survives “%s” for the first", async (press) => {
  const { user, reread, finish } = await open();
  await reread();
  await user.type(social(), "Consent");
  await user.tab();
  await user.type(page(), "Public task");
  await user.tab();
  await finish();
  if (press === "Cancel") {
    expect(screen.getByRole("dialog").textContent).toContain("Consent");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(social().value).toBe("");
  } else await record(user, "Consent");
  expect(dialogs()).toBe(1);
  await record(user, "Public task");
  expect(dialogs()).toBe(0);
  expect(raw().value.includes("Consent")).toBe(press !== "Cancel");
  expect(raw().value).toContain("Public task");
});

it("the dialog for a field left during the read waits while another field is being typed in", async () => {
  const { user, reread, finish } = await open();
  await reread();
  await user.type(social(), "Consent");
  await user.tab();
  await user.type(page(), "Public");
  await finish();
  expect(dialogs()).toBe(0);
  await user.keyboard(" task");
  expect(page().value).toBe("Public task");
  await user.tab();
  await record(user, "Consent");
  await record(user, "Public task");
  expect(dialogs()).toBe(0);
});

it("a list field left during the read is written when the read ends; one that loosens asks for its reason", async () => {
  const { user, reread, finish } = await open();
  await reread();
  await user.clear(platforms());
  await user.tab();
  await user.type(field("Metadata lookups"), ", examplevendor{Enter}");
  expect(raw().value).toBe(RULES);
  await finish();
  await record(user, "protocol.platforms");
  await record(user, "examplevendor");
  expect(dialogs()).toBe(0);
  expect(raw().value).toContain("examplevendor");
  expect(raw().value).not.toContain("forum");
});

it("an entry that needs no reason is written when the read ends, without a dialog", async () => {
  const { user, reread, finish } = await open();
  await reread();
  await user.type(field("Languages"), "{Backspace>6/}{Enter}");
  expect(raw().value).toBe(RULES);
  await finish();
  expect(dialogs()).toBe(0);
  expect(field("Languages").value).toBe("Farsi");
  expect(raw().value).not.toContain("Dari");
});

it("an edit already in the form is kept, and the field left during the read is added to it", async () => {
  const { user, reread, finish } = await open();
  await dropDari(user);
  await reread();
  await user.type(page(), "Public task{Tab}");
  await finish();
  await record(user, "Public task");
  expect(raw().value).not.toContain("Dari");
  expect(raw().value).toContain("Public task");
});

it("everything but the fields recorded on leaving stays off during the second read", async () => {
  const { reread, finish } = await open();
  const others = () => [...document.querySelectorAll<HTMLInputElement>(".ao-cards input, .ao-cards select, .ao-fieldset input")]
    .filter((el) => el.type !== "text" && !el.disabled);
  await reread();
  expect(others()).toEqual([]);
  expect(field("Protocol number").disabled).toBe(true);
  expect(save().disabled).toBe(true);
  expect(raw().readOnly).toBe(true);
  expect([page().disabled, platforms().disabled]).toEqual([false, false]);
  await finish();
  expect(others().length).toBeGreaterThan(0);
});

it.each([
  ["with no other edit", false],
  ["with an edit in the form", true],
])("a second read that brings other rules commits no held entry, and the field shows the rules' value (%s)", async (_what, edited) => {
  const { user, reread, finish } = await open();
  if (edited) await dropDari(user);
  await reread();
  await user.type(page(), "Public task{Tab}");
  await user.clear(platforms());
  await user.tab();
  await finish(answer(`${RULES}  number: P-9\n`));
  expect(dialogs()).toBe(0);
  expect(page().value).toBe("");
  expect(platforms().value).toBe("forum");
  expect(raw().value).not.toContain("Public task");
  if (edited) {
    // The form waits for Reload; that read holds nothing back either.
    expect(page().disabled).toBe(true);
    await user.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(page().disabled).toBe(false));
    expect([page().value, dialogs()]).toEqual(["", 0]);
  } else {
    expect(raw().value).toContain("P-9");
    expect(save().disabled).toBe(true);
  }
});

it("text still being typed when other rules arrive stays, and is asked about when the field is left", async () => {
  const { user, reread, finish } = await open();
  await reread();
  await user.type(page(), "Public");
  await finish(answer(`${RULES}  number: P-9\n`));
  await user.keyboard(" task{Tab}");
  await record(user, "Public task");
  expect(raw().value).toContain("P-9");
  expect(raw().value).toContain("Public task");
});

it.each([
  ["with no other edit", false, "{Tab}"],
  ["with an edit in the form", true, "{Tab}"],
  ["with an edit in the form, still typing", true, ""],
])("a second read that fails commits nothing and leaves no entry showing (%s)", async (_what, edited, keys) => {
  const { user, reread, finish } = await open();
  if (edited) await dropDari(user);
  await reread();
  await user.type(page(), `Public task${keys}`);
  await finish(HttpResponse.json({ error: { code: "INTERNAL", message: "The rules could not be read." } }, { status: 500 }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(dialogs()).toBe(0);
  expect(screen.queryByDisplayValue("Public task")).toBeNull();
  if (edited) {
    await user.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(page().disabled).toBe(false));
    expect([page().value, dialogs()]).toEqual(["", 0]);
  }
});

it.each(["locked", "read-only"])("a project that becomes %s during the second read drops the held entry for good", async (state) => {
  const { user, reread, finish, lock, mode, reads } = await open();
  await reread();
  await user.type(page(), "Public task{Tab}");
  if (state === "locked") lock(true);
  else mode("read-only");
  await waitFor(() => expect(page().disabled).toBe(true));
  expect(page().value).toBe("");
  await finish();
  expect(dialogs()).toBe(0);
  if (state === "locked") lock(false);
  else mode("read-write");
  await waitFor(() => expect(page().disabled).toBe(false));
  expect(reads()).toBe(3);
  expect([page().value, dialogs(), raw().value]).toEqual(["", 0, RULES]);
});

it("a project that locks while a held entry waits for another field drops both", async () => {
  const { user, reread, finish, lock } = await open();
  await reread();
  await user.type(social(), "Consent{Tab}");
  await user.type(page(), "Public");
  await finish();
  lock(true);
  await waitFor(() => expect(page().disabled).toBe(true));
  expect([social().value, page().value]).toEqual(["", ""]);
  lock(false);
  await waitFor(() => expect(page().disabled).toBe(false));
  expect([social().value, page().value, dialogs()]).toEqual(["", "", 0]);
});

it("another project, chosen during the second read, never receives the held entry, nor does the first on return", async () => {
  const { user, reread, finish } = await open();
  await reread();
  await user.type(page(), "Public task{Tab}");
  for (const id of ["p2", "p1"]) {
    act(() => navigate(`/governance?project=${id}`));
    await waitFor(() => expect(page().disabled).toBe(false));
    await finish();
    expect([page().value, dialogs(), save().disabled]).toEqual(["", 0, true]);
  }
});

it("leaving the screen during the second read asks nothing later", async () => {
  const { user, reread, finish } = await open();
  await reread();
  await user.type(page(), "Public task{Tab}");
  act(() => navigate("/missing-files?project=p1"));
  await finish();
  expect(dialogs()).toBe(0);
});
