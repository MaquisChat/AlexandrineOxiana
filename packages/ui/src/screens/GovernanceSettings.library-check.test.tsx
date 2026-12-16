/**
 * The rules screen names the library of each rules request and never carries a draft or a decision from one library's
 * rules to another's (the library-switch review, cases 1 to 7). The real client runs against MSW, as the service answers.
 */
import { createHash, webcrypto } from "node:crypto";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeApi, server, url, useMsw } from "../test/msw-governance";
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
  /** Answers given once each, ahead of the model's own (GET). */
  nextGets: Array<Record<string, unknown> | Response>;
  /** Answers given once each, ahead of the model's own (PUT). */
  nextPuts: Response[];
  /** The library each read named (null: none). */
  reads: Array<string | null>;
  puts: Array<Record<string, unknown>>;
}

function serve(start: Partial<Service> = {}): Service {
  const svc: Service = { open: "lib-a", yaml: base, approved: false, readable: true, older: false, nextGets: [], nextPuts: [], reads: [], puts: [], ...start };
  const answer = (extra: Record<string, unknown>) =>
    HttpResponse.json(svc.older ? { ...readable, ...extra } : { ...readable, readable: svc.readable, ...extra, pictureCommentsApproved: svc.approved, libraryId: svc.open });
  server.use(
    http.get(path, ({ request }) => {
      const named = new URL(request.url).searchParams.get("libraryId");
      svc.reads.push(named);
      const next = svc.nextGets.shift();
      if (next instanceof Response) return next;
      if (next) return HttpResponse.json(next);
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
