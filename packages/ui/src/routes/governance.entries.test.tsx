/**
 * FR-956: the Governance form reads its rules a second time once the open library has identified itself. Text typed in a
 * field that is recorded on leaving it is neither lost nor silently ignored when that read is under way. The read turns no
 * control off (FR-937), so a field left meanwhile asks for its reason at once, as at any other time. The read's end keeps
 * what was done when it answers the same rules, and puts none of it into others. A lock or a read-only library, whenever
 * the page learns of it, turns every such field off and puts text typed and not yet left back to the rules (FR-1004).
 */
import { createHash, webcrypto } from "node:crypto";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FILES_BASIS_LABEL, SOCIAL_MEDIA_BASIS_LABEL, WEB_PAGE_BASIS_LABEL } from "@ao/shared";
import { createClient } from "../api/client";
import { navigate, useLocation } from "../navigation";
import { PROCESSING_LABEL, PROCESSING_OPS } from "../screens/governanceModel";
import { BASE, TOKEN, server, url, useMsw } from "../test/msw-governance";
import { GovernanceRoutes } from "./governance";

useMsw();
beforeEach(() => void vi.stubGlobal("crypto", webcrypto));
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const RULES = "captureMethods: [manual_upload]\nprotocol:\n  platforms: [forum]\n  languages: [Farsi, Dari]\n";
/** The rules as changed elsewhere since the first read. */
const OTHERS = `${RULES}  number: P-9\n`;
/** What the service says of rules it read or wrote: with the library they are in (R1088). */
const about = (yaml: string) => ({ sha256: createHash("sha256").update(yaml).digest("hex"), readable: true, issues: [], violations: [], warnings: [], pictureCommentsApproved: false, libraryId: "a" });
/** The rules as the service answers them. */
const answer = (yaml: string) => HttpResponse.json({ yaml, ...about(yaml) });
/**
 * Every field that is recorded when it is left (the lists, then the legal bases), each with something to type into it
 * that loosens the rules.
 */
const LEFT: Array<[string, string]> = [
  ...[...PROCESSING_OPS.map((op) => PROCESSING_LABEL[op]), "Platforms", "Populations", "Languages", "Formats"].map((name): [string, string] => [name, ", archive"]),
  ...[SOCIAL_MEDIA_BASIS_LABEL, WEB_PAGE_BASIS_LABEL, "Default legal basis for records made from typed references (recorded with each such record)"].map((name): [string, string] => [name, "Public task"]),
];

const field = (name: string) => screen.getByRole("textbox", { name }) as HTMLInputElement;
const page = () => field(WEB_PAGE_BASIS_LABEL);
const social = () => field(SOCIAL_MEDIA_BASIS_LABEL);
/** The default for files a person adds themselves (FR-845). */
const files = () => field(FILES_BASIS_LABEL);
/** An edit that needs no reason: a language taken out. */
const dropDari = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.type(field("Languages"), "{Backspace>6/}{Tab}");
  expect(raw().value).not.toContain("Dari");
};
const platforms = () => field("Platforms");
const save = () => screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement;
const raw = () => screen.getByRole("textbox", { name: "governance.yaml", hidden: true }) as HTMLTextAreaElement;
const dialogs = () => screen.queryAllByRole("dialog").length;
const reason = () => within(screen.getByRole("dialog")).getByRole("textbox", { name: "Reason" }) as HTMLTextAreaElement;

/**
 * What the service holds as the page opens and the page has not seen yet: p1 locked (the first project list, which would
 * say so, waits for `list`), the library read-only (in the libraries' answer, which waits for `reread`), or a stream that
 * opens without a first frame (the frame that names the library comes later, with `mode`).
 */
interface Unseen {
  locked?: boolean;
  mode?: string;
  quiet?: boolean;
}

/** Opens the form of p1 with its first rules shown; `reread` starts the second read, which waits for `finish`. */
async function open(unseen: Unseen = {}) {
  let identify!: () => void;
  const identified = new Promise<void>((resolve) => { identify = resolve; });
  let listFirst!: () => void;
  const firstList = new Promise<void>((resolve) => { listFirst = resolve; });
  let lists = 0;
  let settle!: (r: Response) => void;
  const second = new Promise<Response>((resolve) => { settle = resolve; });
  let reads = 0;
  let rules = RULES;
  let locked = unseen.locked ?? false;
  const puts: Array<Record<string, unknown>> = [];
  let push!: (state: Record<string, unknown>) => void;
  const events = new ReadableStream<Uint8Array>({
    start(controller) {
      push = (state) => controller.enqueue(new TextEncoder().encode(`event: library.state\ndata: ${JSON.stringify(state)}\n\n`));
    },
  });
  // The real service opens every stream with the state as it is; this first one does not yet name the library.
  if (!unseen.quiet) push({ open: true });
  server.use(
    http.get(url("/events"), () => new HttpResponse(events, { headers: { "content-type": "text/event-stream" } })),
    http.get(url("/libraries"), async () => {
      await identified;
      return HttpResponse.json({ libraries: [], current: { libraryId: "a", mode: unseen.mode ?? "read-write" } });
    }),
    http.get(url("/projects"), async () => {
      if (++lists === 1 && unseen.locked) await firstList;
      return HttpResponse.json({ projects: [
        { id: "p1", name: "First project", encrypted: true, unlocked: !locked },
        { id: "p2", name: "Second project", encrypted: true, unlocked: true },
      ] });
    }),
    http.get(url("/projects/:id/protocol/documents"), () => HttpResponse.json({ documents: [] })),
    http.get(url("/projects/:id/retention"), () => HttpResponse.json({ destroyAfter: null, due: [] })),
    http.get(url("/projects/p2/governance"), () => answer(RULES)),
    http.get(url("/projects/p1/governance"), () => {
      reads++;
      return reads === 2 ? second : answer(rules);
    }),
    http.put(url("/projects/p1/governance"), async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      puts.push(body);
      rules = String(body.yaml);
      return HttpResponse.json({ ...about(rules), loosened: [] });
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
    },
    /** The first project list answers. */
    list: () => listFirst(),
    /** The second read answers the rules named, as every later one then does, or fails as told. */
    finish: async (r: string | Response = RULES) => {
      if (typeof r === "string") rules = r;
      await act(async () => {
        settle(typeof r === "string" ? answer(r) : r);
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
    },
    lock: (on: boolean) => {
      locked = on;
      push({ open: true, libraryId: "a", mode: "read-write" });
    },
    mode: (mode: string) => push({ open: true, libraryId: "a", mode }),
    reads: () => reads,
    /** What was saved, each as the service received it. */
    puts: () => puts,
  };
}
type Opened = Awaited<ReturnType<typeof open>>;

/** The one dialog open is about `text`; records a reason in it. */
async function record(user: ReturnType<typeof userEvent.setup>, text: string) {
  const dialog = within(screen.getByRole("dialog", { name: "Record a reason" }));
  expect(dialog.getByText(new RegExp(text))).toBeTruthy();
  await user.type(dialog.getByRole("textbox", { name: "Reason" }), "Approved basis");
  await user.type(dialog.getByRole("textbox", { name: "Approved by" }), "Mira Vale");
  await user.click(dialog.getByRole("button", { name: "Record reason" }));
}

it.each(["{Tab}", "{Enter}", "{Enter}{Tab}"])("%s during the second read asks for the reason once; the read's end keeps the dialog and what is typed in it", async (keys) => {
  const { user, reread, finish } = await open();
  await user.type(page(), "Public task");
  await reread();
  expect(document.activeElement).toBe(page());
  await user.keyboard(keys);
  expect(dialogs()).toBe(1);
  await user.type(reason(), "Typed as the read ends: ");
  const typed = reason().value;
  expect(typed).toContain("Typed as the read ends: ");
  await finish();
  expect(reason().value).toBe(typed);
  await record(user, "Public task");
  expect(dialogs()).toBe(0);
  expect(raw().value.match(/Public task/g)).toHaveLength(1);
  expect(page().value).toBe("Public task");
  expect(save().disabled).toBe(false);
});

it("the default for files, left during the second read, asks for its reason once and is written once; the read's end keeps the dialog", async () => {
  const { user, reread, finish } = await open();
  await user.type(files(), "Public");
  await reread();
  expect(document.activeElement).toBe(files());
  await user.keyboard(" task{Tab}");
  expect(dialogs()).toBe(1);
  await finish();
  await record(user, "Public task");
  expect([dialogs(), files().value, page().value, social().value]).toEqual([0, "Public task", "", ""]);
  expect(raw().value.match(/Public task/g)).toHaveLength(1);
  expect(raw().value).toContain("\n    manual-upload: Public task\n");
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

it.each(["before", "after"])("cancelling %s the read ends puts the rules' value back, with focus on the field; returned to and left unchanged, it is not asked about again", async (when) => {
  const { user, reread, finish } = await open();
  await reread();
  await user.type(page(), "Public task{Enter}");
  if (when === "after") await finish();
  expect(dialogs()).toBe(1);
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(dialogs()).toBe(0);
  expect(page().value).toBe("");
  expect(document.activeElement).toBe(page());
  await user.tab();
  if (when === "before") await finish();
  expect(dialogs()).toBe(0);
  expect(raw().value).toBe(RULES);
  expect(save().disabled).toBe(true);
});

it("a field left, returned to and being changed as the read ends keeps its text, and is asked about again only when it is left, with its last text", async () => {
  const { user, reread, finish } = await open();
  await reread();
  await user.type(page(), "Public{Tab}");
  await record(user, "Public");
  await user.type(page(), " task");
  await finish();
  expect(dialogs()).toBe(0);
  expect(document.activeElement).toBe(page());
  await user.tab();
  await record(user, "Public task");
  expect(dialogs()).toBe(0);
  expect(raw().value.match(/Public.*/g)).toEqual(["Public task"]);
});

it.each(["Record reason", "Cancel"])("two fields left during the read are asked about in turn; the read's end keeps “%s” for the first and the dialog for the second", async (press) => {
  const { user, reread, finish } = await open();
  await reread();
  await user.type(social(), "Consent{Tab}");
  if (press === "Cancel") {
    expect(screen.getByRole("dialog").textContent).toContain("Consent");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(social().value).toBe("");
  } else await record(user, "Consent");
  expect(dialogs()).toBe(0);
  await user.type(page(), "Public task{Tab}");
  await finish();
  expect(dialogs()).toBe(1);
  await record(user, "Public task");
  expect(dialogs()).toBe(0);
  expect(raw().value.includes("Consent")).toBe(press !== "Cancel");
  expect(raw().value).toContain("Public task");
});

it("the read's end opens no dialog over a field being typed in, and asks nothing more about one left before", async () => {
  const { user, reread, finish } = await open();
  await reread();
  await user.type(social(), "Consent{Tab}");
  await record(user, "Consent");
  await user.type(page(), "Public");
  await finish();
  expect(dialogs()).toBe(0);
  expect(document.activeElement).toBe(page());
  await user.keyboard(" task");
  expect(page().value).toBe("Public task");
  await user.tab();
  await record(user, "Public task");
  expect(dialogs()).toBe(0);
  expect(raw().value).toContain("Consent");
  expect(raw().value).toContain("Public task");
});

it("list fields left during the read that loosen ask for their reasons, and are written, whether answered before the read ends or after", async () => {
  const { user, reread, finish } = await open();
  await reread();
  await user.clear(platforms());
  await user.tab();
  await record(user, "protocol.platforms");
  await user.type(field("Metadata lookups"), ", examplevendor{Enter}");
  await finish();
  await record(user, "examplevendor");
  expect(dialogs()).toBe(0);
  expect(raw().value).toContain("examplevendor");
  expect(raw().value).not.toContain("forum");
});

it("an entry that needs no reason is written without a dialog, and stays when the read ends", async () => {
  const { user, reread, finish } = await open();
  await reread();
  await user.type(field("Languages"), "{Backspace>6/}{Enter}");
  expect(raw().value).not.toContain("Dari");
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

it("no control that is on as the page opens goes off during the second read; the picture-comment box alone waits for it", async () => {
  const { reread, finish } = await open();
  const controls = () => [...document.querySelectorAll<HTMLInputElement>("main input, main select, main textarea, main button")];
  const off = () => controls().filter((el) => el.disabled || el.readOnly).map((el) => el.labels?.[0]?.textContent ?? el.textContent);
  const waits = "Comments on Instagram picture posts, fetched with your browser's sign-in";
  const nothingToDo = ["Destroy raw data", "Add", "Save changes"];
  expect(controls().length).toBeGreaterThan(50);
  expect(off()).toEqual([waits, ...nothingToDo]);
  await reread();
  expect(off()).toEqual([waits, ...nothingToDo]);
  await finish();
  expect(off()).toEqual(nothingToDo);
});

it.each([
  ["a legal basis, with no other edit", false, page, "Public task{Tab}", ""],
  ["a legal basis, with an edit in the form", true, page, "Public task{Tab}", ""],
  ["the default for files, with no other edit", false, files, "Public task{Tab}", ""],
  ["the default for files, with an edit in the form", true, files, "Public task{Tab}", ""],
  ["a list, with no other edit", false, platforms, "{Backspace>5/}{Tab}", "forum"],
  ["a list, with an edit in the form", true, platforms, "{Backspace>5/}{Tab}", "forum"],
  // Not left: no dialog is open to be closed, and the field, turned off with the form, still shows the rules.
  ["a legal basis, with an edit in the form, still typing", true, page, "Public task", ""],
  ["a list, with an edit in the form, still typing", true, platforms, ", archive", "forum"],
] as const)("a second read that brings other rules commits no entry left meanwhile, and the field shows the rules' value (%s)", async (_what, edited, input, keys, value) => {
  const { user, reread, finish } = await open();
  if (edited) await dropDari(user);
  await reread();
  await user.type(input(), keys);
  expect(dialogs()).toBe(keys.endsWith("{Tab}") ? 1 : 0);
  expect(input().value).not.toBe(value);
  await finish(OTHERS);
  expect(dialogs()).toBe(0);
  expect(input().value).toBe(value);
  expect(save().disabled).toBe(true);
  // The form waits for Reload, which shows the other rules; that read holds nothing back either.
  expect(input().disabled).toBe(true);
  await user.click(screen.getByRole("button", { name: "Reload" }));
  await waitFor(() => expect(input().disabled).toBe(false));
  expect([input().value, dialogs(), save().disabled]).toEqual([value, 0, true]);
  expect(raw().value).toBe(OTHERS);
});

it("text still being typed when other rules arrive never goes into them: the field shows their value and leaving it asks nothing; text typed on them is asked about", async () => {
  const { user, reread, finish } = await open();
  await reread();
  await user.type(page(), "Public");
  await finish(OTHERS);
  expect([page().value, raw().value]).toEqual(["", OTHERS]);
  expect(document.activeElement).toBe(page());
  await user.tab();
  expect([dialogs(), save().disabled]).toEqual([0, true]);
  await user.type(page(), "Public task{Tab}");
  await record(user, "Public task");
  expect(raw().value).toContain("P-9");
  expect(raw().value).toContain("Public task");
});

it.each([
  ["with no other edit", false, "{Tab}", page],
  ["with an edit in the form", true, "{Tab}", page],
  ["with an edit in the form, still typing", true, "", page],
  ["the default for files, with an edit in the form", true, "{Tab}", files],
  ["the default for files, with an edit in the form, still typing", true, "", files],
])("a second read that fails commits nothing and leaves no entry showing (%s)", async (_what, edited, keys, input) => {
  const { user, reread, finish } = await open();
  if (edited) await dropDari(user);
  await reread();
  await user.type(input(), `Public task${keys}`);
  await finish(HttpResponse.json({ error: { code: "INTERNAL", message: "The rules could not be read." } }, { status: 500 }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(dialogs()).toBe(0);
  expect(screen.queryByDisplayValue("Public task")).toBeNull();
  if (edited) {
    await user.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(input().disabled).toBe(false));
    expect([input().value, dialogs()]).toEqual(["", 0]);
  }
});

it.each([
  ["locked", "left", "{Tab}", page],
  ["read-only", "left", "{Tab}", page],
  ["locked", "still typed in", "", page],
  ["read-only", "still typed in", "", page],
  ["locked", "for files left", "{Tab}", files],
  ["read-only", "for files left", "{Tab}", files],
  ["locked", "for files still typed in", "", files],
  ["read-only", "for files still typed in", "", files],
])("a project that becomes %s during the second read drops the entry of a field %s for good", async (state, _what, keys, input) => {
  const { user, reread, finish, lock, mode, reads } = await open();
  await reread();
  await user.type(input(), `Public task${keys}`);
  if (state === "locked") lock(true);
  else mode("read-only");
  await waitFor(() => expect(input().disabled).toBe(true));
  expect(input().value).toBe("");
  await finish();
  expect(dialogs()).toBe(0);
  if (state === "locked") lock(false);
  else mode("read-write");
  await waitFor(() => expect(input().disabled).toBe(false));
  expect(reads()).toBe(3);
  expect([input().value, dialogs(), raw().value]).toEqual(["", 0, RULES]);
});

it("a project that locks during the second read keeps an entry whose reason is recorded, with that reason, and drops the one still typed in", async () => {
  const { user, reread, finish, lock, puts } = await open();
  await reread();
  await user.type(social(), "Consent{Tab}");
  await record(user, "Consent");
  await user.type(page(), "Public");
  lock(true);
  await waitFor(() => expect(page().disabled).toBe(true));
  expect([social().value, page().value]).toEqual(["Consent", ""]);
  await finish();
  lock(false);
  await waitFor(() => expect(page().disabled).toBe(false));
  expect([social().value, page().value, dialogs()]).toEqual(["Consent", "", 0]);
  expect(raw().value).toContain("Consent");
  expect(raw().value).not.toContain("Public");
  // The reason recorded before the lock is saved with the entry: the person is not asked for it again.
  await user.click(save());
  expect(await screen.findByText("Saved.")).toBeTruthy();
  expect(puts()).toEqual([expect.objectContaining({ yaml: raw().value, reason: "Approved basis (Mira Vale)" })]);
  expect(dialogs()).toBe(0);
});

// The order of events FR-956's own lock test had: the second read is over when the lock comes. A library that turns
// read-only then is held to the same.
it.each([
  ["locked", "another field left during the read, its reason recorded", "Record reason", "Consent"],
  ["locked", "another field left during the read, its reason cancelled", "Cancel", ""],
  ["locked", "nothing else done", "", ""],
  ["read-only", "another field left during the read, its reason recorded", "Record reason", "Consent"],
  ["read-only", "another field left during the read, its reason cancelled", "Cancel", ""],
  ["read-only", "nothing else done", "", ""],
])("a project that becomes %s once the second read is over drops what is still typed in a field for good (%s)", async (state, _what, press, kept) => {
  const { user, reread, finish, lock, mode } = await open();
  await reread();
  if (press) await user.type(social(), "Consent{Tab}");
  if (press === "Record reason") await record(user, "Consent");
  if (press === "Cancel") await user.click(screen.getByRole("button", { name: "Cancel" }));
  await user.type(page(), "Public");
  await finish();
  expect([social().value, page().value, page().disabled]).toEqual([kept, "Public", false]);
  if (state === "locked") lock(true);
  else mode("read-only");
  await waitFor(() => expect(page().disabled).toBe(true));
  expect([social().value, page().value]).toEqual([kept, ""]);
  if (state === "locked") lock(false);
  else mode("read-write");
  await waitFor(() => expect(page().disabled).toBe(false));
  expect([social().value, page().value, dialogs()]).toEqual([kept, "", 0]);
  expect(raw().value.includes("Consent")).toBe(kept !== "");
  expect(raw().value).not.toContain("Public");
});

const UNSEEN: Array<[string, Unseen, (h: Opened) => void | Promise<void>]> = [
  ["read-only, as the stream's first frame says when it names the library", { quiet: true }, (h) => h.mode("read-only")],
  ["read-only, as the libraries' answer says when it names the library", { mode: "read-only" }, (h) => h.reread()],
  ["locked, as the first project list says before the library is named", { locked: true }, async (h) => {
    h.list();
    await waitFor(() => expect(page().disabled).toBe(true));
    await h.reread();
  }],
  ["locked, as the project list read for the named library says, with which the second read starts", { locked: true }, (h) => h.reread()],
];
// The page is opened by its link and the rules answer before the project list or the library's mode: the form is on.
it.each(UNSEEN.flatMap(([how, unseen, learn]) => [
  [how, "a legal basis", unseen, learn, page, "Public task"],
  [how, "a list", unseen, learn, platforms, ", archive"],
] as const))("a project found %s: %s typed as the page opened and not yet left goes back to the rules for good", async (_how, _kind, unseen, learn, input, typed) => {
  const h = await open(unseen);
  const rules = input().value;
  expect(input().disabled).toBe(false);
  await h.user.type(input(), typed);
  expect(input().value).toBe(rules + typed);
  await learn(h);
  await waitFor(() => expect(h.reads()).toBe(2));
  await waitFor(() => expect(input().disabled).toBe(true));
  // Off, the field shows the rules: while the second read is out, when it is over, and once the rules can be changed again.
  expect(input().value).toBe(rules);
  await h.finish();
  expect([input().disabled, input().value]).toEqual([true, rules]);
  if (unseen.locked) h.lock(false);
  else h.mode("read-write");
  await waitFor(() => expect(input().disabled).toBe(false));
  expect([input().value, dialogs(), raw().value]).toEqual([rules, 0, RULES]);
  // Left now, it asks nothing: nothing of the person's is in it.
  act(() => input().focus());
  await h.user.tab();
  expect([dialogs(), save().disabled, raw().value]).toEqual([0, true, RULES]);
});

it("every field that is recorded when it is left is off in a locked project and in a read-only library, and on again afterwards", async () => {
  const { reread, finish, lock, mode } = await open();
  await reread();
  await finish();
  const all = LEFT.map(([name]) => name);
  const on = () => all.filter((name) => !field(name).disabled);
  expect(on()).toEqual(all);
  // One field is waited for: the others go off and on in the same step.
  for (const [off, back] of [[() => lock(true), () => lock(false)], [() => mode("read-only"), () => mode("read-write")]] as const) {
    off();
    await waitFor(() => expect(page().disabled).toBe(true));
    expect(on()).toEqual([]);
    back();
    await waitFor(() => expect(page().disabled).toBe(false));
    expect(on()).toEqual(all);
  }
});

it.each(LEFT)("“%s”: what is typed in it goes back to the rules when its reason is cancelled, when a second read brings other rules and when the project locks", async (name, typed) => {
  const { user, reread, finish, lock } = await open();
  const input = () => field(name);
  const rules = input().value;
  // Left, and the reason asked for it cancelled.
  await user.type(input(), `${typed}{Enter}`);
  expect(dialogs()).toBe(1);
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect([input().value, dialogs()]).toEqual([rules, 0]);
  // Typed and not left when a second read brings other rules.
  await reread();
  await user.type(input(), typed);
  expect(input().value).toBe(rules + typed);
  await finish(OTHERS);
  expect([input().value, input().disabled, raw().value]).toEqual([rules, false, OTHERS]);
  // Typed and not left when the project locks: the field is off and shows the rules, for good.
  await user.type(input(), typed);
  expect(input().value).toBe(rules + typed);
  lock(true);
  await waitFor(() => expect(input().disabled).toBe(true));
  expect(input().value).toBe(rules);
  lock(false);
  await waitFor(() => expect(input().disabled).toBe(false));
  expect([input().value, dialogs(), raw().value, save().disabled]).toEqual([rules, 0, OTHERS, true]);
});

it.each([
  ["a legal basis", page],
  ["the default for files", files],
])("another project, chosen during the second read, never receives the entry left meanwhile, nor does the first on return (%s)", async (_what, input) => {
  const { user, reread, finish } = await open();
  await reread();
  await user.type(input(), "Public task{Tab}");
  for (const id of ["p2", "p1"]) {
    act(() => navigate(`/governance?project=${id}`));
    await waitFor(() => expect(input().disabled).toBe(false));
    await finish();
    expect([input().value, dialogs(), save().disabled]).toEqual(["", 0, true]);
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
