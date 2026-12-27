/**
 * The rules screen names the library of each rules request and never carries a draft or a decision from one library's
 * rules to another's (the library-switch review, cases 1 to 7), and a destruction names the library of the list it was made
 * on (FR-839). The page's other requests name the library its rules were read from (FR-1013). The real client runs against
 * MSW, as the service answers.
 */
import { createHash, webcrypto } from "node:crypto";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { backgroundApi } from "../api/background";
import { createClient } from "../api/client";
import { BASE, TOKEN, makeApi, server, url, useMsw } from "../test/msw-governance";
import { hang } from "../test/service";
import { GovernanceSettings } from "./GovernanceSettings";

useMsw();
beforeEach(() => { vi.stubGlobal("crypto", webcrypto); });
afterEach(() => { vi.unstubAllGlobals(); });

const path = url("/projects/p/governance");
const label = "Comments on Instagram picture posts, fetched with your browser's sign-in";
const title = "Turning on comments on Instagram picture posts for this project";
const base = "# Test rules\nconsent:\n  requireStatus: true\n";
const enabled = base + "  instagramPictureComments: true\n";
const closedText = "That library has been closed, so nothing was changed.";
const sha = (yaml: string) => createHash("sha256").update(yaml).digest("hex");
const readable = { readable: true, issues: [], warnings: [], violations: [] };
const closed = () => HttpResponse.json({ error: { code: "LIBRARY_CLOSED", message: closedText, reason: "other-library" } }, { status: 409 });

interface Service {
  /** The library the service has open. */
  open: string;
  yaml: string;
  approved: boolean;
  readable: boolean;
  /** An older service: no approval field and no library in its answers; it ignores a named library. */
  older: boolean;
  /** Answers given once each, ahead of the model's own (GET); a promise holds the read until it settles, then the model answers. */
  nextGets: Array<Record<string, unknown> | Response | Promise<void>>;
  /** Answers given once each, ahead of the model's own (PUT). */
  nextPuts: Response[];
  /** The library each read named (null: none). */
  reads: Array<string | null>;
  /** Each read's request signal (aborted when the read is cancelled). */
  signals: AbortSignal[];
  puts: Array<Record<string, unknown>>;
}

function serve(start: Partial<Service> = {}): Service {
  const svc: Service = { open: "lib-a", yaml: base, approved: false, readable: true, older: false, nextGets: [], nextPuts: [], reads: [], signals: [], puts: [], ...start };
  const answer = (extra: Record<string, unknown>) =>
    HttpResponse.json(svc.older ? { ...readable, ...extra } : { ...readable, readable: svc.readable, ...extra, pictureCommentsApproved: svc.approved, libraryId: svc.open });
  server.use(
    http.get(path, async ({ request }) => {
      const named = new URL(request.url).searchParams.get("libraryId");
      svc.reads.push(named);
      svc.signals.push(request.signal);
      const next = svc.nextGets.shift();
      if (next instanceof Promise) await next;
      else if (next instanceof Response) return next;
      else if (next) return HttpResponse.json(next);
      if (!svc.older && named !== null && named !== svc.open) return closed();
      return answer({ yaml: svc.yaml, sha256: sha(svc.yaml) });
    }),
    http.put(path, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      svc.puts.push(body);
      const next = svc.nextPuts.shift();
      if (next) return next;
      if (!svc.older && typeof body.libraryId === "string" && body.libraryId !== svc.open) return closed();
      if (!svc.older && body.pictureComments !== undefined && body.libraryId === undefined) {
        return HttpResponse.json({ error: { code: "CONFLICT", message: "The rules changed since you opened them.", reason: "library-unnamed" } }, { status: 409 });
      }
      svc.yaml = String(body.yaml);
      svc.approved = body.pictureComments !== undefined;
      return answer({ sha256: sha(svc.yaml), loosened: [] });
    }),
    http.get(url("/projects/p/protocol/documents"), () => HttpResponse.json({ documents: [] })),
    http.get(url("/projects/p/retention"), () => HttpResponse.json({ destroyAfter: null, due: [] })),
  );
  return svc;
}

/** The route as the screen sees it: its library now (read through a function), and its two callbacks. */
const route = { library: undefined as string | null | undefined, refused: vi.fn(), requireIdentified: vi.fn() };
beforeEach(() => {
  route.library = undefined;
  route.refused = vi.fn();
  route.requireIdentified = vi.fn();
});

const api = makeApi();
function settings(o: { pending?: boolean; locked?: boolean } = {}) {
  return (
    <GovernanceSettings
      api={api}
      projectId="p"
      encrypted
      currentLibraryId={() => route.library}
      libraryRefused={route.refused}
      libraryIdentityPending={o.pending ?? false}
      requireIdentifiedProjects={route.requireIdentified}
      projectLocked={o.locked ?? false}
    />
  );
}

async function open(o: { pending?: boolean } = {}) {
  const view = render(settings(o));
  const card = await screen.findByRole("region", { name: "Consent and provenance" });
  const box = within(card).getByLabelText<HTMLInputElement>(label);
  fireEvent.click(screen.getByText("View governance.yaml"));
  return {
    ...view,
    box,
    save: () => screen.getByText<HTMLButtonElement>("Save changes"),
    raw: () => screen.getByLabelText<HTMLTextAreaElement>("governance.yaml"),
    /** Lock and unlock the project: the screen reads the rules again, keeping a draft. */
    reread: (pending = o.pending ?? false) => {
      view.rerender(settings({ pending, locked: true }));
      view.rerender(settings({ pending }));
    },
  };
}

function stage(box: HTMLInputElement) {
  fireEvent.click(box);
  const dialog = within(screen.getByRole("dialog", { name: title }));
  fireEvent.change(dialog.getByLabelText("Reason"), { target: { value: "Synthetic review" } });
  fireEvent.change(dialog.getByLabelText("Approved by"), { target: { value: "Synthetic approver" } });
  fireEvent.click(dialog.getByText("Record reason"));
}

/** Lets the screen settle: every answer in the air has arrived and been applied. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

describe("the library a rules request names", () => {
  it("a read names the route's library as it is when the read leaves, and none when it has none (C3)", async () => {
    const svc = serve();
    const { reread } = await open();
    route.library = "lib-a";
    reread();
    await waitFor(() => expect(svc.reads).toHaveLength(2));
    route.library = null;
    reread();
    await waitFor(() => expect(svc.reads).toHaveLength(3));
    route.library = "";
    reread();
    await waitFor(() => expect(svc.reads).toHaveLength(4));
    expect(svc.reads).toEqual([null, "lib-a", null, null]);
  });

  it("a read names the route's library as it is at the moment it is sent, with no render in between (C3)", async () => {
    const svc = serve();
    route.library = "lib-a";
    const { raw, reread } = await open();
    fireEvent.change(raw(), { target: { value: base + "# synthetic draft\n" } });
    svc.yaml = base + "# changed elsewhere\n";
    reread();
    await screen.findByText("The rules could not be saved.");
    // The route's ref moves to lib-b; the screen is not rendered again before Reload sends the read.
    route.library = "lib-b";
    svc.open = "lib-b";
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(svc.reads).toHaveLength(3));
    expect(svc.reads.at(-1)).toBe("lib-b");
  });

  it("drops the late answer of a superseded read: the next save names the library of the read that replaced it", async () => {
    const svc = serve({ yaml: enabled, approved: true });
    route.library = "lib-a";
    // The first read's answer is held while the client hashes it, so it arrives after the read that replaced it.
    const digestGate = gate();
    let digests = 0;
    vi.stubGlobal("crypto", {
      ...webcrypto,
      getRandomValues: webcrypto.getRandomValues.bind(webcrypto),
      subtle: {
        digest: async (alg: string, data: BufferSource) => {
          digests++;
          if (digests === 1) await digestGate.promise;
          return webcrypto.subtle.digest(alg, data);
        },
      },
    });
    const view = render(settings());
    await waitFor(() => expect(svc.reads).toEqual(["lib-a"]));
    await waitFor(() => expect(digests).toBe(1));
    svc.open = "lib-b";
    svc.approved = false;
    route.library = "lib-b";
    view.rerender(settings({ locked: true }));
    view.rerender(settings());
    await waitFor(() => expect(svc.reads).toEqual(["lib-a", "lib-b"]));
    await screen.findByRole("region", { name: "Consent and provenance" });
    digestGate.release();
    await settle();
    fireEvent.click(screen.getByText("View governance.yaml"));
    const raw = screen.getByLabelText<HTMLTextAreaElement>("governance.yaml");
    fireEvent.change(raw, { target: { value: base + "# synthetic edit\n" } });
    fireEvent.click(screen.getByText<HTMLButtonElement>("Save changes"));
    await waitFor(() => expect(svc.puts).toHaveLength(1));
    expect(svc.puts[0]).toMatchObject({ libraryId: "lib-b" });
  });

  it("a save names the library of the rules it was made from, not the route's, also while identity is pending (C2, C3; case 2)", async () => {
    const svc = serve();
    const { raw, save } = await open({ pending: true });
    route.library = "lib-b";
    fireEvent.change(raw(), { target: { value: base + "# synthetic edit\n" } });
    fireEvent.click(save());
    await screen.findByText("Saved.");
    expect(svc.puts).toEqual([{ yaml: base + "# synthetic edit\n", baseSha256: sha(base), libraryId: "lib-a" }]);
  });

  it("a save of an older service's rules names no library (C3, C6)", async () => {
    const svc = serve({ older: true });
    route.library = "lib-a";
    const { raw, save } = await open();
    fireEvent.change(raw(), { target: { value: base + "# synthetic edit\n" } });
    fireEvent.click(save());
    await screen.findByText("Saved.");
    expect(svc.puts).toEqual([{ yaml: base + "# synthetic edit\n", baseSha256: sha(base) }]);
  });
});

describe("a draft never moves to another library's rules (C4; case 1)", () => {
  it.each([
    ["approved rules that ask for picture comments", enabled, true],
    ["rules without approval", base, false],
  ] as const)("a reread answered by another library with the same bytes keeps the draft off its rules (%s)", async (_, yaml, approved) => {
    const svc = serve({ yaml, approved });
    const { rerender, raw, save, box } = await open({ pending: true });
    const draft = yaml + "# synthetic draft\n";
    fireEvent.change(raw(), { target: { value: draft } });
    svc.open = "lib-b";
    route.library = "lib-b";
    rerender(settings({ pending: false }));
    expect(await screen.findByText("The rules could not be saved.")).toBeTruthy();
    expect(screen.getByText("Reload")).toBeTruthy();
    expect(svc.reads).toEqual([null, "lib-b"]);
    expect(raw().value).toBe(draft);
    expect(save().disabled).toBe(true);
    expect(box.checked).toBe(false);
    fireEvent.click(save());
    await settle();
    expect(svc.puts).toEqual([]);
  });

  it("unreadable rules whose approval the client set aside still wait for the route's library (critique 1)", async () => {
    const svc = serve({ yaml: enabled, approved: true, readable: false });
    const { rerender, raw, save } = await open({ pending: true });
    await waitFor(() => expect(route.requireIdentified).toHaveBeenCalled());
    const draft = enabled + "# synthetic repair\n";
    fireEvent.change(raw(), { target: { value: draft } });
    svc.open = "lib-b";
    route.library = "lib-b";
    rerender(settings({ pending: false }));
    expect(await screen.findByText("The rules could not be saved.")).toBeTruthy();
    expect(screen.getByText("Reload")).toBeTruthy();
    expect(svc.reads).toEqual([null, "lib-b"]);
    expect(raw().value).toBe(draft);
    fireEvent.click(save());
    await settle();
    expect(svc.puts).toEqual([]);
  });
});

describe("no decision and no carry from rules the route has not confirmed (C5; case 3)", () => {
  it("offers no approval for rules read from another library than the route's", async () => {
    serve();
    const { rerender, box } = await open();
    route.library = "lib-b";
    rerender(settings());
    expect(box.disabled).toBe(true);
    fireEvent.click(box);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("carries no approval from rules read from another library, and never saves them as an ordinary edit instead", async () => {
    const svc = serve({ yaml: enabled, approved: true });
    const { rerender, box, raw, save } = await open();
    route.library = "lib-b";
    rerender(settings());
    fireEvent.change(raw(), { target: { value: enabled + "# synthetic edit\n" } });
    expect(box.checked).toBe(false);
    expect(save().disabled).toBe(true);
    fireEvent.click(save());
    await settle();
    expect(svc.puts).toEqual([]);
  });

  it("checks the route's library again when Save is pressed", async () => {
    const svc = serve();
    route.library = "lib-a";
    const { rerender, box, save } = await open();
    stage(box);
    route.library = "lib-b";
    fireEvent.click(save());
    await settle();
    expect(svc.puts).toEqual([]);
    route.library = "lib-a";
    rerender(settings());
    fireEvent.click(save());
    await screen.findByText("Saved.");
    expect(svc.puts).toHaveLength(1);
    expect(svc.puts[0]).toMatchObject({ libraryId: "lib-a", pictureComments: { action: "enable" } });
  });

  it("offers no carry while the route's identity is pending again", async () => {
    const svc = serve({ yaml: enabled, approved: true });
    route.library = "lib-a";
    const { rerender, box, raw, save } = await open();
    expect(box.checked).toBe(true);
    rerender(settings({ pending: true }));
    fireEvent.change(raw(), { target: { value: enabled + "# synthetic edit\n" } });
    expect(box.checked).toBe(false);
    expect(save().disabled).toBe(true);
    fireEvent.click(save());
    await settle();
    expect(svc.puts).toEqual([]);
  });
});

describe("an answer that cannot be tied to a library (C1; case 5)", () => {
  it.each([true, false])("is never offered for editing (approval %s, no library)", async (pictureCommentsApproved) => {
    const svc = serve();
    svc.nextGets.push({ ...readable, yaml: base, sha256: sha(base), pictureCommentsApproved });
    render(settings());
    expect(await screen.findByText("The rules could not be loaded.")).toBeTruthy();
    expect(screen.queryByText("Save changes")).toBeNull();
  });
});

describe("a refusal because another library is open (C7; case 4)", () => {
  it("a refused first read says the screen's own sentence and tells the route", async () => {
    serve({ open: "lib-b" });
    route.library = "lib-a";
    render(settings());
    expect(await screen.findByText("The rules could not be loaded.")).toBeTruthy();
    expect(screen.queryByText(closedText)).toBeNull();
    expect(route.refused).toHaveBeenCalledOnce();
  });

  it("a refused reread with a draft shows the recheck and tells the route", async () => {
    const svc = serve();
    route.library = "lib-a";
    const { raw, reread } = await open();
    const draft = base + "# synthetic draft\n";
    fireEvent.change(raw(), { target: { value: draft } });
    svc.open = "lib-b";
    reread();
    expect(await screen.findByText("The rules could not be saved.")).toBeTruthy();
    expect(screen.getByText("Reload")).toBeTruthy();
    expect(raw().value).toBe(draft);
    expect(route.refused).toHaveBeenCalledOnce();
  });

  it("a refused ordinary save says the answer's sentence, keeps the edits and tells the route (R555 point 3)", async () => {
    const svc = serve();
    route.library = "lib-a";
    const { raw, save } = await open();
    const draft = base + "# synthetic draft\n";
    fireEvent.change(raw(), { target: { value: draft } });
    svc.open = "lib-b";
    fireEvent.click(save());
    expect((await screen.findByRole("alert")).textContent).toContain(closedText);
    expect(screen.queryByText(/changed elsewhere/)).toBeNull();
    expect(screen.queryByText("Reload")).toBeNull();
    expect(raw().value).toBe(draft);
    expect(route.refused).toHaveBeenCalledOnce();
  });

  it("a refused enable drops the decision, shows the recheck and tells the route", async () => {
    const svc = serve();
    route.library = "lib-a";
    const { box, save, raw } = await open();
    stage(box);
    svc.open = "lib-b";
    fireEvent.click(save());
    expect(await screen.findByText("The rules could not be saved.")).toBeTruthy();
    expect(screen.getByText("Reload")).toBeTruthy();
    expect(box.checked).toBe(false);
    expect(raw().value).toBe(base);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.body.textContent).not.toMatch(/Synthetic review|Synthetic approver/);
    expect(svc.puts).toHaveLength(1);
    expect(route.refused).toHaveBeenCalledOnce();
  });

  it("a refused carry shows the recheck and tells the route", async () => {
    const svc = serve({ yaml: enabled, approved: true });
    route.library = "lib-a";
    const { raw, save, box } = await open();
    fireEvent.change(raw(), { target: { value: enabled + "# synthetic edit\n" } });
    svc.open = "lib-b";
    fireEvent.click(save());
    expect(await screen.findByText("The rules could not be saved.")).toBeTruthy();
    expect(box.checked).toBe(false);
    expect(svc.puts).toHaveLength(1);
    expect(svc.puts[0]).toMatchObject({ libraryId: "lib-a", pictureComments: { action: "carry" } });
    expect(route.refused).toHaveBeenCalledOnce();
  });
});

describe("a closed library's refusal that names no other library (an older service, or a library closing during a save)", () => {
  const closing = () => HttpResponse.json({ error: { code: "LIBRARY_CLOSED", message: closedText } }, { status: 409 });

  it.each([true, false])("a refused save says the answer's sentence, keeps the edits and tells the route nothing (older service %s; R555 point 3)", async (older) => {
    const svc = serve({ older });
    route.library = "lib-a";
    const { raw, save } = await open();
    const draft = base + "# synthetic draft\n";
    fireEvent.change(raw(), { target: { value: draft } });
    svc.nextPuts.push(closing());
    fireEvent.click(save());
    expect((await screen.findByRole("alert")).textContent).toContain(closedText);
    expect(screen.queryByText(/changed elsewhere/)).toBeNull();
    expect(screen.queryByText("Reload")).toBeNull();
    expect(raw().value).toBe(draft);
    await settle();
    expect(route.refused).not.toHaveBeenCalled();
  });

  it.each([true, false])("a refused first read says the screen's own sentence and tells the route nothing (older service %s)", async (older) => {
    const svc = serve({ older });
    route.library = "lib-a";
    svc.nextGets.push(closing());
    render(settings());
    expect(await screen.findByText("The rules could not be loaded.")).toBeTruthy();
    expect(screen.queryByText(closedText)).toBeNull();
    await settle();
    expect(route.refused).not.toHaveBeenCalled();
  });
});

/**
 * R1088 (the owner's decision of 16 December 2026): a read of the rules refused by a closed library that names no other
 * library (the same library still open) offers "Try again", as an unanswered read does (FR-756): one sentence and one
 * "Try again"; pressed, the rules are read again. A refusal naming another library is the route's to recover from.
 */
describe("R1088: a refused read of the rules with the same library open offers “Try again”", () => {
  const closing = () => HttpResponse.json({ error: { code: "LIBRARY_CLOSED", message: closedText } }, { status: 409 });
  const loadFailed = "The rules could not be loaded.";
  const tryAgain = () => screen.queryAllByRole("button", { name: "Try again" });
  const alerts = () => screen.queryAllByRole("alert").map((a) => a.textContent);
  const heading = () => screen.getByRole("heading", { level: 1, name: "Governance" });

  it.each([true, false])("says that the rules could not be loaded, with one “Try again”; pressed, they are read again and shown, and focus goes to the heading (older service %s)", async (older) => {
    const svc = serve({ older });
    route.library = "lib-a";
    svc.nextGets.push(closing());
    render(settings());
    await screen.findByRole("button", { name: "Try again" });
    expect(alerts()).toEqual([loadFailed]);
    expect(tryAgain()).toHaveLength(1);
    await userEvent.setup().click(tryAgain()[0]!);
    await screen.findByRole("region", { name: "Consent and provenance" });
    expect(tryAgain()).toHaveLength(0);
    expect(alerts()).toEqual([]);
    expect(svc.reads).toEqual(["lib-a", "lib-a"]);
    expect(document.activeElement).toBe(heading());
    expect(route.refused).not.toHaveBeenCalled();
  });

  it("refused again on “Try again”: one sentence and one “Try again” again, focus on the heading; pressed once more, the rules are shown", async () => {
    const svc = serve();
    route.library = "lib-a";
    svc.nextGets.push(closing(), closing());
    render(settings());
    await screen.findByRole("button", { name: "Try again" });
    await userEvent.setup().click(tryAgain()[0]!);
    await waitFor(() => expect(svc.reads).toHaveLength(2));
    await screen.findByRole("button", { name: "Try again" });
    expect(alerts()).toEqual([loadFailed]);
    expect(tryAgain()).toHaveLength(1);
    expect(document.activeElement).toBe(heading());
    await userEvent.setup().click(tryAgain()[0]!);
    await screen.findByRole("region", { name: "Consent and provenance" });
    expect(alerts()).toEqual([]);
    expect(svc.reads).toEqual(["lib-a", "lib-a", "lib-a"]);
    expect(route.refused).not.toHaveBeenCalled();
  });

  it("a refusal naming another library is as before: the route is told once, and no “Try again” is offered", async () => {
    serve({ open: "lib-b" });
    route.library = "lib-a";
    render(settings());
    expect(await screen.findByText(loadFailed)).toBeTruthy();
    await settle();
    expect(alerts()).toEqual([loadFailed]);
    expect(tryAgain()).toHaveLength(0);
    expect(route.refused).toHaveBeenCalledOnce();
  });

  // The fix round's tests (both reviewers): a reread refused after the rules were shown, and what "Try again" then reads.
  const pictureBox = () => within(screen.getByRole("region", { name: "Consent and provenance" })).getByLabelText<HTMLInputElement>(label);

  it("approved rules, a reread refused, the approval withdrawn elsewhere: “Try again” shows the rules as they are now, unapproved", async () => {
    const svc = serve({ yaml: enabled, approved: true });
    route.library = "lib-a";
    const { reread } = await open();
    await waitFor(() => expect(pictureBox().checked).toBe(true));
    svc.nextGets.push(closing());
    reread();
    await screen.findByRole("button", { name: "Try again" });
    expect(alerts()).toEqual([loadFailed]);
    svc.approved = false;
    await userEvent.setup().click(tryAgain()[0]!);
    await screen.findByRole("region", { name: "Consent and provenance" });
    await settle();
    expect(svc.reads).toEqual(["lib-a", "lib-a", "lib-a"]);
    expect(alerts()).toEqual([]);
    expect(pictureBox().checked).toBe(false);
  });

  it("a reread refused with nothing unsaved, the rules changed elsewhere: “Try again” shows the new rules as the saved ones, with nothing to save", async () => {
    const svc = serve();
    route.library = "lib-a";
    const { raw, reread } = await open();
    svc.nextGets.push(closing());
    reread();
    await screen.findByRole("button", { name: "Try again" });
    const other = base + "# changed elsewhere\n";
    svc.yaml = other;
    await userEvent.setup().click(tryAgain()[0]!);
    await screen.findByRole("region", { name: "Consent and provenance" });
    await settle();
    expect(svc.reads).toEqual(["lib-a", "lib-a", "lib-a"]);
    expect(alerts()).toEqual([]);
    expect(document.activeElement).toBe(heading());
    expect(screen.getByText<HTMLButtonElement>("Save changes").disabled).toBe(true);
    expect(raw().value).toBe(other);
  });

  it("a reread keeping a draft, refused by a closed library naming no other: the recheck, no “Try again”, the draft kept, the route told nothing", async () => {
    const svc = serve();
    route.library = "lib-a";
    const { raw, reread } = await open();
    const draft = base + "# synthetic draft\n";
    fireEvent.change(raw(), { target: { value: draft } });
    svc.nextGets.push(closing());
    reread();
    expect(await screen.findByText("The rules could not be saved.")).toBeTruthy();
    await settle();
    expect(screen.queryByText(loadFailed)).toBeNull();
    expect(tryAgain()).toHaveLength(0);
    expect(raw().value).toBe(draft);
    expect(route.refused).not.toHaveBeenCalled();
  });

  it("“Reload” refused by a closed library naming no other, then “Try again”: the service's rules are shown, with no alert and focus on the heading", async () => {
    const svc = serve();
    route.library = "lib-a";
    const { raw, reread } = await open();
    fireEvent.change(raw(), { target: { value: base + "# synthetic draft\n" } });
    const other = base + "# changed elsewhere\n";
    svc.yaml = other;
    reread();
    await screen.findByText("The rules could not be saved.");
    svc.nextGets.push(closing());
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await screen.findByRole("button", { name: "Try again" });
    expect(alerts()).toEqual([loadFailed]);
    await userEvent.setup().click(tryAgain()[0]!);
    await screen.findByRole("region", { name: "Consent and provenance" });
    await settle();
    expect(svc.reads).toEqual(["lib-a", "lib-a", "lib-a", "lib-a"]);
    expect(alerts()).toEqual([]);
    expect(raw().value).toBe(other);
    expect(document.activeElement).toBe(heading());
  });

  it("while the read “Try again” made is out, nothing of the refused “Reload” comes back: no alert, no “Reload”, no discarded draft; the loading words, focus on the heading", async () => {
    const svc = serve();
    route.library = "lib-a";
    const { raw, reread } = await open();
    const draft = base + "# synthetic draft\n";
    fireEvent.change(raw(), { target: { value: draft } });
    svc.nextGets.push(closing());
    reread();
    await screen.findByText("The rules could not be saved.");
    svc.nextGets.push(closing());
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await screen.findByRole("button", { name: "Try again" });
    let answer!: () => void;
    svc.nextGets.push(new Promise<void>((r) => (answer = r)));
    await userEvent.setup().click(tryAgain()[0]!);
    await waitFor(() => expect(svc.reads).toHaveLength(4));
    await settle();
    expect(alerts()).toEqual([]);
    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
    expect(screen.queryByLabelText<HTMLTextAreaElement>("governance.yaml")?.value).not.toBe(draft);
    expect(screen.getByText("Loading the project's rules…")).toBeTruthy();
    expect(document.activeElement).toBe(heading());
    answer();
    await screen.findByRole("region", { name: "Consent and provenance" });
    await settle();
    expect(alerts()).toEqual([]);
    expect(raw().value).toBe(base);
  });

  it("leaving the screen cancels the read “Try again” made (R605 M3)", async () => {
    const svc = serve();
    route.library = "lib-a";
    svc.nextGets.push(closing(), hang());
    const view = render(settings());
    await screen.findByRole("button", { name: "Try again" });
    await userEvent.setup().click(tryAgain()[0]!);
    await waitFor(() => expect(svc.signals).toHaveLength(2));
    expect(svc.signals[1]!.aborted).toBe(false);
    view.unmount();
    await waitFor(() => expect(svc.signals[1]!.aborted).toBe(true));
  });

  it("a reread keeping a draft refused as another library's while “Try again” is offered: the route is told once and “Try again” goes", async () => {
    const svc = serve();
    route.library = "lib-a";
    const { raw, reread } = await open();
    fireEvent.change(raw(), { target: { value: base + "# synthetic draft\n" } });
    svc.yaml = base + "# changed elsewhere\n";
    reread();
    await screen.findByText("The rules could not be saved.");
    svc.nextGets.push(closing());
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await screen.findByRole("button", { name: "Try again" });
    // The page shows the refusal; the draft is still held, so an unlock rereads keeping it, and another library answers.
    svc.open = "lib-b";
    reread();
    await waitFor(() => expect(svc.reads).toHaveLength(4));
    await settle();
    expect(svc.reads).toEqual(["lib-a", "lib-a", "lib-a", "lib-a"]);
    expect(route.refused).toHaveBeenCalledOnce();
    expect(alerts()).toEqual([loadFailed]);
    expect(tryAgain()).toHaveLength(0);
  });
});

/**
 * FR-919 (the owner's decision of 16 December 2026, R1096) with FR-920: after a read refused as another library's, the
 * route reads once which library is open and tells the screen how that read ended. Ended with no library change (the
 * same library found open, or the read failed), the page offers "Try again" beside "The rules could not be loaded.", as
 * after a plain refusal with the same library open (R1094). While that read is out, or when it found another library or
 * none, no "Try again". Here the route is a mock: its read is held until the test ends it.
 */
describe("FR-919: “Try again” once the route's read of the libraries ends with no library change", () => {
  const loadFailed = "The rules could not be loaded.";
  const unreachable = "The library service could not be reached.";
  const tryAgain = () => screen.queryAllByRole("button", { name: "Try again" });
  const alerts = () => screen.queryAllByRole("alert").map((a) => a.textContent);
  const heading = () => screen.getByRole("heading", { level: 1, name: "Governance" });
  /** The route's read of the libraries, held until `end` (true: it ended with no library change). One read answers every refusal made while it is out. */
  function routeRead() {
    const waiting: Array<(unchanged: boolean) => void> = [];
    route.refused = vi.fn(() => new Promise<boolean>((resolve) => waiting.push(resolve)));
    return { end: (unchanged: boolean) => waiting.splice(0).forEach((resolve) => resolve(unchanged)) };
  }

  it("a refused first read: the sentence alone while the route's read is out; ended with the same library open, one “Try again” beside it; pressed, one read naming the library, and the rules are shown", async () => {
    const svc = serve({ open: "lib-b" });
    route.library = "lib-a";
    const read = routeRead();
    render(settings());
    expect(await screen.findByText(loadFailed)).toBeTruthy();
    await settle();
    expect(alerts()).toEqual([loadFailed]);
    expect(tryAgain()).toHaveLength(0);
    expect(route.refused).toHaveBeenCalledOnce();
    svc.open = "lib-a";
    read.end(true);
    await screen.findByRole("button", { name: "Try again" });
    expect(alerts()).toEqual([loadFailed]);
    expect(tryAgain()).toHaveLength(1);
    // Nobody pressed: nothing is read again.
    await settle();
    expect(svc.reads).toEqual(["lib-a"]);
    await userEvent.setup().click(tryAgain()[0]!);
    await screen.findByRole("region", { name: "Consent and provenance" });
    await settle();
    expect(svc.reads).toEqual(["lib-a", "lib-a"]);
    expect(alerts()).toEqual([]);
    expect(tryAgain()).toHaveLength(0);
    expect(document.activeElement).toBe(heading());
    expect(route.refused).toHaveBeenCalledOnce();
  });

  it("the route's read found another library, or none: no “Try again”, the sentence alone, nothing read again", async () => {
    const svc = serve({ open: "lib-b" });
    route.library = "lib-a";
    const read = routeRead();
    render(settings());
    expect(await screen.findByText(loadFailed)).toBeTruthy();
    read.end(false);
    await settle();
    expect(alerts()).toEqual([loadFailed]);
    expect(tryAgain()).toHaveLength(0);
    expect(svc.reads).toEqual(["lib-a"]);
  });

  it("the read “Try again” made is refused as another library's again: “Try again” is withdrawn until the route's next read ends with no change", async () => {
    const svc = serve({ open: "lib-b" });
    route.library = "lib-a";
    const read = routeRead();
    render(settings());
    expect(await screen.findByText(loadFailed)).toBeTruthy();
    read.end(true);
    await screen.findByRole("button", { name: "Try again" });
    await userEvent.setup().click(tryAgain()[0]!);
    await waitFor(() => expect(route.refused).toHaveBeenCalledTimes(2));
    await settle();
    expect(svc.reads).toEqual(["lib-a", "lib-a"]);
    expect(alerts()).toEqual([loadFailed]);
    expect(tryAgain()).toHaveLength(0);
    svc.open = "lib-a";
    read.end(true);
    await screen.findByRole("button", { name: "Try again" });
    await userEvent.setup().click(tryAgain()[0]!);
    await screen.findByRole("region", { name: "Consent and provenance" });
    await settle();
    expect(svc.reads).toEqual(["lib-a", "lib-a", "lib-a"]);
    expect(alerts()).toEqual([]);
  });

  it("FR-934: “Try again” has the focus and a new read is refused as another library's: it goes, and the focus is on the heading; offered again, the focus stays there", async () => {
    const svc = serve({ open: "lib-b" });
    route.library = "lib-a";
    const read = routeRead();
    const view = render(settings());
    expect(await screen.findByText(loadFailed)).toBeTruthy();
    read.end(true);
    await screen.findByRole("button", { name: "Try again" });
    tryAgain()[0]!.focus();
    // Locked and unlocked in another window: the rules are read again, and refused again.
    view.rerender(settings({ locked: true }));
    view.rerender(settings());
    await waitFor(() => expect(tryAgain()).toHaveLength(0));
    expect(svc.reads).toEqual(["lib-a", "lib-a"]);
    expect(alerts()).toEqual([loadFailed]);
    expect(document.activeElement).toBe(heading());
    read.end(true);
    await screen.findByRole("button", { name: "Try again" });
    expect(document.activeElement).toBe(heading());
  });

  it("a newer read of the rules out when the route's read ends: no “Try again” from the older refusal; the newer read's answer is shown", async () => {
    const svc = serve({ open: "lib-b" });
    route.library = "lib-a";
    const read = routeRead();
    const view = render(settings());
    expect(await screen.findByText(loadFailed)).toBeTruthy();
    // The project is locked and unlocked: the rules are read again, and that read is held.
    let answer!: () => void;
    svc.nextGets.push(new Promise<void>((resolve) => (answer = resolve)));
    svc.open = "lib-a";
    view.rerender(settings({ locked: true }));
    view.rerender(settings());
    await waitFor(() => expect(svc.reads).toHaveLength(2));
    read.end(true);
    await settle();
    expect(tryAgain()).toHaveLength(0);
    answer();
    await screen.findByRole("region", { name: "Consent and provenance" });
    await settle();
    expect(tryAgain()).toHaveLength(0);
    expect(alerts()).toEqual([]);
    expect(svc.reads).toEqual(["lib-a", "lib-a"]);
  });

  it("FR-920: “Reload” got no answer, then the kept draft's reread is refused as another library's: the sentence becomes “The rules could not be loaded.”, and “Try again” comes back once the route's read ends with no change", async () => {
    const svc = serve();
    route.library = "lib-a";
    const read = routeRead();
    const { raw, reread } = await open();
    fireEvent.change(raw(), { target: { value: base + "# synthetic draft\n" } });
    const other = base + "# changed elsewhere\n";
    svc.yaml = other;
    reread();
    await screen.findByText("The rules could not be saved.");
    svc.nextGets.push(HttpResponse.error());
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await screen.findByRole("button", { name: "Try again" });
    expect(alerts()).toEqual([unreachable]);
    // Another library opens; the draft is still held, so an unlock rereads keeping it, and that library answers.
    svc.open = "lib-b";
    reread();
    await waitFor(() => expect(route.refused).toHaveBeenCalledOnce());
    await settle();
    expect(svc.reads).toEqual(["lib-a", "lib-a", "lib-a", "lib-a"]);
    expect(alerts()).toEqual([loadFailed]);
    expect(tryAgain()).toHaveLength(0);
    svc.open = "lib-a";
    read.end(true);
    await screen.findByRole("button", { name: "Try again" });
    expect(alerts()).toEqual([loadFailed]);
    expect(tryAgain()).toHaveLength(1);
    await userEvent.setup().click(tryAgain()[0]!);
    await screen.findByRole("region", { name: "Consent and provenance" });
    await settle();
    expect(svc.reads).toEqual(["lib-a", "lib-a", "lib-a", "lib-a", "lib-a"]);
    expect(alerts()).toEqual([]);
    expect(raw().value).toBe(other);
    expect(document.activeElement).toBe(heading());
  });

  it("a reread keeping a draft refused as another library's with no error page shown: the recheck stays, with “Reload” and no “Try again”, when the route's read ends with no change", async () => {
    const svc = serve();
    route.library = "lib-a";
    const read = routeRead();
    const { raw, reread } = await open();
    const draft = base + "# synthetic draft\n";
    fireEvent.change(raw(), { target: { value: draft } });
    svc.open = "lib-b";
    reread();
    expect(await screen.findByText("The rules could not be saved.")).toBeTruthy();
    svc.open = "lib-a";
    read.end(true);
    await settle();
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    expect(screen.queryByText(loadFailed)).toBeNull();
    expect(tryAgain()).toHaveLength(0);
    expect(raw().value).toBe(draft);
    expect(svc.reads).toEqual(["lib-a", "lib-a"]);
  });
});

describe("a decision refused for naming no library (case 7)", () => {
  it.each(["enable", "carry"])("never opens a reason dialog and is sent once, named (%s)", async (kind) => {
    const svc = serve(kind === "carry" ? { yaml: enabled, approved: true } : {});
    route.library = "lib-a";
    const { box, raw, save } = await open();
    svc.nextPuts.push(HttpResponse.json({ error: { code: "CONFLICT", message: "The rules changed since you opened them.", reason: "library-unnamed" } }, { status: 409 }));
    if (kind === "enable") stage(box);
    else fireEvent.change(raw(), { target: { value: enabled + "# synthetic edit\n" } });
    fireEvent.click(save());
    expect(await screen.findByText("The rules could not be saved.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    await settle();
    expect(svc.puts).toHaveLength(1);
    expect(svc.puts[0]).toMatchObject({ libraryId: "lib-a", pictureComments: { action: kind } });
    expect(route.refused).not.toHaveBeenCalled();
  });
});

/**
 * FR-839, as R1088 for the rules: a destruction cannot be undone, so it reaches only the library whose list it was made
 * on. The list of what is due names its library, the press sends that name back, and the service refuses it for any other
 * before anything of the open one is read. The page then reads the list again and tells the route, which follows.
 */
describe("FR-839: the library whose raw files a press destroys", () => {
  interface Due {
    /** The library the list names, when it is not simply the open one (an answer that is malformed). */
    names?: unknown;
    /** The lists asked for so far. */
    lists: number;
    presses: Array<Record<string, unknown>>;
    /** The library whose files each press destroyed. */
    destroyed: string[];
    /** Answers given once each, ahead of the model's own; a promise holds the answer until it settles, then the model answers. */
    nextLists: Array<Response | Promise<void | Response>>;
    nextPresses: Array<Response | Promise<void>>;
  }

  /** The same project in every library, with the same two files due in each; the list's title says which library answered. */
  function due(svc: Service, start: Partial<Due> = {}): Due {
    const d: Due = { lists: 0, presses: [], destroyed: [], nextLists: [], nextPresses: [], ...start };
    server.use(
      http.get(url("/projects/p/retention"), async () => {
        d.lists++;
        const next = await d.nextLists.shift();
        if (next instanceof Response) return next;
        return HttpResponse.json({
          destroyAfter: "2020-01-01",
          timeZone: null,
          due: d.destroyed.includes(svc.open) ? [] : [{ sourceId: "s1", title: `Interview in ${svc.open}`, assetIds: ["a1", "a2"] }],
          ...(svc.older ? {} : { libraryId: "names" in d ? d.names : svc.open }),
        });
      }),
      http.post(url("/projects/p/retention/destroy"), async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        d.presses.push(body);
        const next = d.nextPresses.shift();
        if (next instanceof Response) return next;
        await next;
        if (!svc.older && typeof body.libraryId === "string" && body.libraryId !== svc.open) return closed();
        d.destroyed.push(svc.open);
        return HttpResponse.json({
          certificateFile: "Projects/Field/retention/destruction-2026-12-25 0930.json",
          certificate: { kind: "destruction-certificate", at: "2026-12-25T09:30:00.000Z", actor: "ana", assets: [{ assetId: "a1" }, { assetId: "a2" }], backups: { status: "none", containing: [], deleted: [] }, notice: "Done." },
        });
      }),
    );
    return d;
  }

  const card = () => within(screen.getByRole("region", { name: "Retention and destruction" }));
  const alerts = () => card().queryAllByRole("alert").map((a) => a.textContent);
  function openWindow() {
    fireEvent.click(screen.getByRole("button", { name: "Destroy raw data" }));
    return within(screen.getByRole("dialog", { name: "Destroy raw data" }));
  }
  function confirm(dialog: ReturnType<typeof openWindow>) {
    fireEvent.change(dialog.getByRole("textbox", { name: /Type destroy to confirm/ }), { target: { value: "destroy" } });
    fireEvent.click(dialog.getByRole("button", { name: "Destroy permanently" }));
  }

  it("the press names the library of the list it was made on, not the route's", async () => {
    const svc = serve();
    const d = due(svc);
    route.library = "lib-a";
    await open();
    await screen.findByText("Interview in lib-a");
    route.library = "lib-b";
    confirm(openWindow());
    await waitFor(() => expect(d.destroyed).toEqual(["lib-a"]));
    expect(d.presses).toEqual([{ assetIds: ["a1", "a2"], confirm: true, libraryId: "lib-a" }]);
    await settle();
    expect(alerts()).toEqual([]);
    expect(route.refused).not.toHaveBeenCalled();
  });

  it.each<[string, Partial<Service>, Partial<Due>]>([
    ["an older service's list, which names no library", { older: true }, {}],
    ["a list that names null", {}, { names: null }],
    ["a list that names an empty text", {}, { names: "" }],
    ["a list that names a number", {}, { names: 7 }],
  ])("%s: the press names none, as before", async (_what, service, list) => {
    const svc = serve(service);
    const d = due(svc, list);
    route.library = "lib-a";
    await open();
    await screen.findByText("Interview in lib-a");
    confirm(openWindow());
    await waitFor(() => expect(d.destroyed).toEqual(["lib-a"]));
    expect(d.presses).toEqual([{ assetIds: ["a1", "a2"], confirm: true }]);
  });

  it("another library is open: nothing is destroyed, the answer's sentence stands, the list is read again and the route is told once; the next press is made on that list", async () => {
    const svc = serve();
    const d = due(svc);
    route.library = "lib-a";
    await open();
    await screen.findByText("Interview in lib-a");
    svc.open = "lib-b";
    confirm(openWindow());
    await waitFor(() => expect(d.presses).toHaveLength(1));
    await settle();
    expect(d.destroyed).toEqual([]);
    expect(d.presses).toEqual([{ assetIds: ["a1", "a2"], confirm: true, libraryId: "lib-a" }]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(d.lists).toBe(2);
    expect(screen.queryByText("Interview in lib-a")).toBeNull();
    expect(screen.getByText("Interview in lib-b")).toBeTruthy();
    expect(alerts()).toEqual([closedText]);
    expect(route.refused).toHaveBeenCalledOnce();
    confirm(openWindow());
    await waitFor(() => expect(d.destroyed).toEqual(["lib-b"]));
    expect(d.presses[1]).toEqual({ assetIds: ["a1", "a2"], confirm: true, libraryId: "lib-b" });
    await settle();
    expect(route.refused).toHaveBeenCalledOnce();
  });

  it("the list read again while the window is open, and answered by another library, does not turn the press to that library", async () => {
    const svc = serve();
    const d = due(svc);
    route.library = "lib-a";
    const { raw, save } = await open();
    await screen.findByText("Interview in lib-a");
    // A save of the rules reads the list again; that read is out when the window opens on the first library's list.
    const second = gate();
    d.nextLists.push(second.promise);
    fireEvent.change(raw(), { target: { value: base + "# synthetic edit\n" } });
    fireEvent.click(save());
    await waitFor(() => expect(d.lists).toBe(2));
    const dialog = openWindow();
    svc.open = "lib-b";
    second.release();
    await screen.findByText("Interview in lib-b");
    confirm(dialog);
    await waitFor(() => expect(d.presses).toHaveLength(1));
    await settle();
    expect(d.destroyed).toEqual([]);
    expect(d.presses[0]).toMatchObject({ libraryId: "lib-a" });
    expect(alerts()).toEqual([closedText]);
    expect(route.refused).toHaveBeenCalledOnce();
  });

  it("the list read again while the window is open names more files: the window and the press keep to the files of the list the window was opened on", async () => {
    const svc = serve();
    const d = due(svc);
    route.library = "lib-a";
    const { raw, save } = await open();
    await screen.findByText("Interview in lib-a");
    const second = gate();
    d.nextLists.push(second.promise.then(() => HttpResponse.json({ destroyAfter: "2020-01-01", timeZone: null, libraryId: "lib-b", due: [{ sourceId: "s1", title: "Interview in lib-b", assetIds: ["a1", "a2", "a3"] }] })));
    fireEvent.change(raw(), { target: { value: base + "# synthetic edit\n" } });
    fireEvent.click(save());
    await waitFor(() => expect(d.lists).toBe(2));
    const dialog = openWindow();
    // Another library is opened and answers the read, and the first one is open again at the press.
    second.release();
    await screen.findByText("Interview in lib-b");
    expect(dialog.getByText(/^2 raw originals will be overwritten/)).toBeTruthy();
    confirm(dialog);
    await waitFor(() => expect(d.destroyed).toEqual(["lib-a"]));
    expect(d.presses).toEqual([{ assetIds: ["a1", "a2"], confirm: true, libraryId: "lib-a" }]);
  });

  it("the list cannot be read again after the refusal: the refusal's sentence stays, with the list's own beside it", async () => {
    const svc = serve();
    const d = due(svc);
    route.library = "lib-a";
    await open();
    await screen.findByText("Interview in lib-a");
    svc.open = "lib-b";
    d.nextLists.push(HttpResponse.json({ error: { code: "INTERNAL", message: "The list could not be read." } }, { status: 500 }));
    confirm(openWindow());
    await waitFor(() => expect(d.presses).toHaveLength(1));
    await settle();
    expect(d.destroyed).toEqual([]);
    expect(d.lists).toBe(2);
    expect(alerts()).toEqual([closedText, "The list could not be read."]);
  });

  it.each([
    ["a closed library's that names no other library", 409, { code: "LIBRARY_CLOSED", message: closedText }],
    ["any other", 400, { code: "VALIDATION", message: "Only raw originals that are due for destruction can be destroyed." }],
  ])("a refusal of another kind (%s): its sentence, as before; the list is not read again and the route is told nothing", async (_what, status, error) => {
    const svc = serve();
    const d = due(svc);
    route.library = "lib-a";
    await open();
    await screen.findByText("Interview in lib-a");
    d.nextPresses.push(HttpResponse.json({ error }, { status }));
    confirm(openWindow());
    await waitFor(() => expect(alerts()).toEqual([error.message]));
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(d.lists).toBe(1);
    expect(route.refused).not.toHaveBeenCalled();
  });

  it("the page left while the press is out: refused as another library's, it reads nothing again and tells the route nothing", async () => {
    const svc = serve();
    const d = due(svc);
    route.library = "lib-a";
    const { unmount } = await open();
    await screen.findByText("Interview in lib-a");
    const press = gate();
    d.nextPresses.push(press.promise);
    confirm(openWindow());
    await waitFor(() => expect(d.presses).toHaveLength(1));
    svc.open = "lib-b";
    unmount();
    press.release();
    await settle();
    expect(d.destroyed).toEqual([]);
    expect(d.lists).toBe(1);
    expect(route.refused).not.toHaveBeenCalled();
  });
});

/**
 * FR-1013, as R1088 for the rules: the page's other requests (the time zone, the approval documents, "Back up now", the
 * certificates, the automatic transcription switch) name the library the shown rules were read from, and the service
 * refuses them for any other. Nothing typed, listed or reported for one library stays when another's rules are taken up.
 */
describe("FR-1013: the library of the page's other requests", () => {
  type Write = { what: "zone" | "documents" | "backup" | "switch"; body: Record<string, unknown> | undefined };
  type Read = { what: "documents" | "certificates" | "switch"; named: string | null };
  interface Parts {
    writes: Write[];
    reads: Read[];
    /** What was changed, and in which library. */
    changed: string[];
    /** Each list of what is due waits for the first of these before it is answered. */
    lists: Array<Promise<void>>;
    listsRead: number;
    /** Holds a write, once received, until it settles; then the model answers. */
    hold: Promise<void> | undefined;
    /** Holds each read of the documents, the certificates and the switch, once received, until it settles. */
    holdReads: Promise<void> | undefined;
    /** Answers given once each, ahead of the model's own. */
    nextWrites: Response[];
  }
  const MADE = "A backup of this project was made.";
  const LISTED = "The approval documents could not be listed.";
  const CERTIFICATES = "The destruction certificates could not be read.";
  const SWITCH = "This setting could not be read.";

  function parts(svc: Service): Parts {
    const m: Parts = { writes: [], reads: [], changed: [], lists: [], listsRead: 0, hold: undefined, holdReads: undefined, nextWrites: [] };
    const elsewhere = (named: unknown) => !svc.older && typeof named === "string" && named !== svc.open;
    const read = (what: Read["what"], answer: () => Record<string, unknown>) => async ({ request }: { request: Request }) => {
      const named = new URL(request.url).searchParams.get("libraryId");
      m.reads.push({ what, named });
      if (m.holdReads) await m.holdReads;
      return elsewhere(named) ? closed() : HttpResponse.json(answer());
    };
    const write = (what: Write["what"], answer: (body: Record<string, unknown>) => Record<string, unknown>) => async ({ request }: { request: Request }) => {
      const text = await request.text();
      const body = text ? (JSON.parse(text) as Record<string, unknown>) : undefined;
      m.writes.push({ what, body });
      if (m.hold) await m.hold;
      const next = m.nextWrites.shift();
      if (next) return next;
      if (elsewhere(body?.libraryId)) return closed();
      m.changed.push(`${what} in ${svc.open}`);
      return HttpResponse.json(answer(body ?? {}));
    };
    server.use(
      http.get(url("/projects/p/retention"), async () => {
        m.listsRead++;
        await m.lists.shift();
        return HttpResponse.json({ destroyAfter: null, timeZone: null, due: [], ...(svc.older ? {} : { libraryId: svc.open }) });
      }),
      http.put(url("/projects/p/time-zone"), write("zone", (b) => ({ timeZone: b.timeZone }))),
      http.get(url("/projects/p/protocol/documents"), read("documents", () => ({ documents: [{ name: `approval of ${svc.open}.txt`, bytes: 10, encrypted: false }] }))),
      http.post(url("/projects/p/protocol/documents"), write("documents", () => ({ results: [{ file: "synthetic.txt", outcome: "added" }], documents: [{ name: "synthetic.txt", bytes: 10, encrypted: false }] }))),
      http.post(url("/projects/p/backups"), write("backup", () => ({ backup: { file: "Field.zip", sha256: "b".repeat(64), bytes: 10, pruned: [], warnings: [] } }))),
      http.get(url("/projects/p/retention/certificates"), read("certificates", () => ({ certificates: [] }))),
      http.get(url("/projects/p/automation"), read("switch", () => ({ transcribeNewMedia: false }))),
      http.put(url("/projects/p/automation"), write("switch", (b) => ({ transcribeNewMedia: b.transcribeNewMedia }))),
    );
    return m;
  }

  const background = backgroundApi(createClient(BASE, TOKEN));
  const page = (o: { pending?: boolean } = {}) => (
    <GovernanceSettings
      api={api}
      projectId="p"
      encrypted={false}
      currentLibraryId={() => route.library}
      libraryRefused={route.refused}
      libraryIdentityPending={o.pending ?? false}
      requireIdentifiedProjects={route.requireIdentified}
      background={background}
    />
  );
  const zone = () => screen.getByLabelText<HTMLInputElement>("The project's time zone (protocol and retention dates)");
  const box = () => screen.getByLabelText<HTMLInputElement>("Transcribe captured audio and video automatically");
  const alerts = () => screen.queryAllByRole("alert").map((a) => a.textContent);
  /** The page with every one of its first reads answered. */
  async function shown(m: Parts, o: { pending?: boolean } = {}) {
    const view = render(page(o));
    await screen.findByLabelText("The project's time zone (protocol and retention dates)");
    await waitFor(() => expect(m.reads).toHaveLength(3));
    await waitFor(() => expect(box().disabled).toBe(false));
    await settle();
    return view;
  }

  const saveZone = () => {
    fireEvent.change(zone(), { target: { value: "Europe/Berlin" } });
    fireEvent.click(screen.getByRole("button", { name: "Save time zone" }));
  };
  const addDocument = () => {
    fireEvent.change(screen.getByLabelText("Or add a document by its full path"), { target: { value: "/synthetic/synthetic.txt" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
  };
  const backUp = () => void fireEvent.click(screen.getByRole("button", { name: "Back up now" }));
  const turnOn = () => void fireEvent.click(box());

  const writes = [
    ["the time zone", saveZone, { what: "zone", body: { timeZone: "Europe/Berlin" } }],
    ["approval documents", addDocument, { what: "documents", body: { paths: ["/synthetic/synthetic.txt"] } }],
    ["“Back up now”", backUp, { what: "backup", body: undefined }],
    ["the automatic transcription switch", turnOn, { what: "switch", body: { transcribeNewMedia: true } }],
  ] as const satisfies ReadonlyArray<readonly [string, () => void, Write]>;

  it("the reads name the library the rules were read from, not the route's", async () => {
    const svc = serve();
    const m = parts(svc);
    // The route learns of another library while the rules, lib-a's, are on their way.
    const rules = gate();
    svc.nextGets.push(rules.promise);
    const opened = shown(m);
    await waitFor(() => expect(svc.reads).toEqual([null]));
    route.library = "lib-b";
    rules.release();
    await opened;
    expect(m.reads.map((r) => r.what).sort()).toEqual(["certificates", "documents", "switch"]);
    expect(m.reads.map((r) => r.named)).toEqual(["lib-a", "lib-a", "lib-a"]);
    expect(route.refused).not.toHaveBeenCalled();
  });

  it.each(writes)("%s: the request names the library the rules were read from, not the route's", async (_what, press, sent) => {
    const svc = serve();
    const m = parts(svc);
    route.library = "lib-a";
    await shown(m);
    route.library = "lib-b";
    press();
    await waitFor(() => expect(m.changed).toEqual([`${sent.what} in lib-a`]));
    await settle();
    expect(m.writes).toEqual([{ what: sent.what, body: { ...sent.body, libraryId: "lib-a" } }]);
    expect(alerts()).toEqual([]);
    expect(route.refused).not.toHaveBeenCalled();
    // One read of each at the opening, and none more for naming a library.
    expect(m.reads).toHaveLength(3);
  });

  it.each(writes)("%s: another library is open: nothing is changed, the answer's sentence stands, the route is told once and nothing is sent again", async (_what, press, sent) => {
    const svc = serve();
    const m = parts(svc);
    route.library = "lib-a";
    await shown(m);
    svc.open = "lib-b";
    const lists = m.listsRead;
    press();
    await waitFor(() => expect(m.writes).toHaveLength(1));
    await settle();
    expect(m.changed).toEqual([]);
    expect(m.writes).toEqual([{ what: sent.what, body: { ...sent.body, libraryId: "lib-a" } }]);
    expect(alerts()).toEqual([closedText]);
    expect(route.refused).toHaveBeenCalledOnce();
    expect(m.reads).toHaveLength(3);
    expect(m.listsRead).toBe(lists);
    // What was typed stays until the route changes the form; the switch is back at the saved value.
    if (sent.what === "zone") expect(zone().value).toBe("Europe/Berlin");
    if (sent.what === "switch") expect(box().checked).toBe(false);
  });

  it("refused reads say their own sentences, never that nothing was changed, and tell the route", async () => {
    const svc = serve();
    const m = parts(svc);
    route.library = "lib-a";
    const held = gate();
    m.holdReads = held.promise;
    render(page());
    await waitFor(() => expect(m.reads).toHaveLength(3));
    svc.open = "lib-b";
    held.release();
    expect(await screen.findByText(LISTED)).toBeTruthy();
    expect(await screen.findByText(CERTIFICATES)).toBeTruthy();
    expect(await screen.findByText(SWITCH)).toBeTruthy();
    await settle();
    expect(screen.queryByText(closedText)).toBeNull();
    expect(route.refused).toHaveBeenCalledTimes(3);
    // Nothing is asked again by itself; "Try again" asks for the same library.
    expect(m.reads).toHaveLength(3);
    const again = screen.getAllByRole("button", { name: "Try again" });
    expect(again).toHaveLength(2);
    svc.open = "lib-a";
    for (const b of again) fireEvent.click(b);
    await waitFor(() => expect(m.reads).toHaveLength(5));
    expect(m.reads.map((r) => r.named)).toEqual(Array(5).fill("lib-a"));
    await waitFor(() => expect(screen.queryByText(SWITCH)).toBeNull());
    await waitFor(() => expect(screen.queryByText(CERTIFICATES)).toBeNull());
  });

  it("a zone typed for one library, the list of what is due then answered by another: the zone still names the library of the rules", async () => {
    const svc = serve();
    const m = parts(svc);
    route.library = "lib-a";
    await shown(m);
    fireEvent.change(zone(), { target: { value: "Europe/Berlin" } });
    fireEvent.click(screen.getByText("View governance.yaml"));
    fireEvent.change(screen.getByLabelText("governance.yaml"), { target: { value: base + "# synthetic edit\n" } });
    // The save of the rules reads the list again; another window opens the other library before that is answered.
    const list = gate();
    m.lists.push(list.promise);
    const before = m.listsRead;
    fireEvent.click(screen.getByText("Save changes"));
    await waitFor(() => expect(m.listsRead).toBe(before + 1));
    svc.open = "lib-b";
    list.release();
    await settle();
    expect(zone().value).toBe("Europe/Berlin");
    fireEvent.click(screen.getByRole("button", { name: "Save time zone" }));
    await waitFor(() => expect(m.writes).toHaveLength(1));
    await settle();
    expect(m.writes).toEqual([{ what: "zone", body: { timeZone: "Europe/Berlin", libraryId: "lib-a" } }]);
    expect(m.changed).toEqual([]);
    expect(alerts()).toEqual([closedText]);
  });

  it("another library's rules taken up: nothing typed, listed or reported for the one before stays, and the lists are read again naming the new one", async () => {
    const svc = serve();
    const m = parts(svc);
    const errors = vi.spyOn(console, "error");
    onTestFinished(() => errors.mockRestore());
    const { rerender } = await shown(m, { pending: true });
    addDocument();
    await screen.findByRole("list", { name: "Results of the last drop" });
    backUp();
    await screen.findByText(MADE);
    turnOn();
    await waitFor(() => expect(m.changed).toEqual(["documents in lib-a", "backup in lib-a", "switch in lib-a"]));
    await waitFor(() => expect(box().disabled).toBe(false));
    fireEvent.change(zone(), { target: { value: "Europe/Berlin" } });
    expect(box().checked).toBe(true);
    // The page is never left: the confirming read puts lib-b's rules in the place of lib-a's.
    svc.open = "lib-b";
    route.library = "lib-b";
    rerender(page());
    await waitFor(() => expect(svc.reads).toEqual([null, "lib-b"]));
    await waitFor(() => expect(m.reads).toHaveLength(6));
    await settle();
    expect(m.reads.slice(3).map((r) => r.what).sort()).toEqual(["certificates", "documents", "switch"]);
    expect(m.reads.slice(3).map((r) => r.named)).toEqual(["lib-b", "lib-b", "lib-b"]);
    expect(zone().value).toBe("");
    expect(screen.queryByRole("list", { name: "Results of the last drop" })).toBeNull();
    expect(screen.queryByText(MADE)).toBeNull();
    expect(screen.queryByText("synthetic.txt")).toBeNull();
    expect(screen.getByText("approval of lib-b.txt")).toBeTruthy();
    expect(box().checked).toBe(false);
    expect(alerts()).toEqual([]);
    expect(m.writes).toHaveLength(3);
    // Each part is made anew under a key of its own (React says so when two neighbours share one).
    expect(errors).not.toHaveBeenCalled();
  });

  it.each(writes)("%s: an answer still on its way when another library's rules are taken up reports nothing on them", async (_what, press, sent) => {
    const svc = serve();
    const m = parts(svc);
    const { rerender } = await shown(m, { pending: true });
    const held = gate();
    m.hold = held.promise;
    press();
    await waitFor(() => expect(m.writes).toHaveLength(1));
    svc.open = "lib-b";
    route.library = "lib-b";
    rerender(page());
    await waitFor(() => expect(m.reads).toHaveLength(6));
    await settle();
    // Made in lib-a just before it closed: its answer comes after lib-b's rules are shown.
    m.nextWrites.push(HttpResponse.json({ timeZone: "Europe/Berlin", transcribeNewMedia: true, results: [{ file: "synthetic.txt", outcome: "added" }], documents: [{ name: "synthetic.txt", bytes: 10, encrypted: false }], backup: { file: "Field.zip", sha256: "b".repeat(64), bytes: 10, pruned: [], warnings: [] } }));
    held.release();
    await settle();
    expect(m.writes.map((w) => w.what)).toEqual([sent.what]);
    expect(zone().value).toBe("");
    expect(screen.queryByText("synthetic.txt")).toBeNull();
    expect(screen.queryByText(MADE)).toBeNull();
    expect(box().checked).toBe(false);
    expect(alerts()).toEqual([]);
  });

  it.each(writes)("%s: the page left while the request is out: refused as another library's, the route is told nothing", async (_what, press) => {
    const svc = serve();
    const m = parts(svc);
    route.library = "lib-a";
    const { unmount } = await shown(m);
    const held = gate();
    m.hold = held.promise;
    press();
    await waitFor(() => expect(m.writes).toHaveLength(1));
    svc.open = "lib-b";
    unmount();
    held.release();
    await settle();
    expect(m.changed).toEqual([]);
    expect(route.refused).not.toHaveBeenCalled();
  });

  it("the page left while its reads are out: refused as another library's, the route is told nothing", async () => {
    const svc = serve();
    const m = parts(svc);
    route.library = "lib-a";
    const held = gate();
    m.holdReads = held.promise;
    const { unmount } = render(page());
    await waitFor(() => expect(m.reads).toHaveLength(3));
    svc.open = "lib-b";
    unmount();
    held.release();
    await settle();
    expect(route.refused).not.toHaveBeenCalled();
  });

  it.each(writes)("%s: an older service's rules name no library, so the request names none, as before", async (_what, press, sent) => {
    const m = parts(serve({ older: true }));
    route.library = "lib-a";
    await shown(m);
    press();
    await waitFor(() => expect(m.changed).toEqual([`${sent.what} in lib-a`]));
    expect(m.writes).toEqual([sent]);
    expect(m.reads.map((r) => r.named)).toEqual([null, null, null]);
  });

  it.each(writes)("%s: refused by a closed library that names no other: its sentence, and the route is told nothing", async (_what, press) => {
    const m = parts(serve());
    route.library = "lib-a";
    await shown(m);
    m.nextWrites.push(HttpResponse.json({ error: { code: "LIBRARY_CLOSED", message: closedText } }, { status: 409 }));
    press();
    await waitFor(() => expect(m.writes).toHaveLength(1));
    await settle();
    expect(alerts()).toEqual([closedText]);
    expect(route.refused).not.toHaveBeenCalled();
  });
});
