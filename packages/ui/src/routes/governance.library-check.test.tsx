/**
 * The Governance page and the one library the service holds open: a rules read or save names its library, a draft made
 * on one library's rules never reaches another's, and after the service refuses because another library is open the
 * page finds out which one with one read of the libraries (the library-switch review, cases 1 to 7).
 */
import { createHash, webcrypto } from "node:crypto";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createClient } from "../api/client";
import { useLocation } from "../navigation";
import { BASE, TOKEN, server, url, useMsw } from "../test/msw-governance";
import { GovernanceRoutes } from "./governance";

useMsw();
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
  between.act = undefined;
  between.onLibraries = undefined;
});

const label = "Comments on Instagram picture posts, fetched with your browser's sign-in";
const title = "Turning on comments on Instagram picture posts for this project";
const base = "# Synthetic rules\nconsent:\n  requireStatus: true\n";
const closedText = "That library has been closed, so nothing was changed.";
const sha = (yaml: string) => createHash("sha256").update(yaml).digest("hex");
const readable = { readable: true, issues: [], warnings: [], violations: [] };
const closed = () => HttpResponse.json({ error: { code: "LIBRARY_CLOSED", message: closedText, reason: "other-library" } }, { status: 409 });
const box = () => screen.getByRole("checkbox", { name: label }) as HTMLInputElement;
const save = () => screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement;
const raw = () => screen.getByLabelText("governance.yaml") as HTMLTextAreaElement;
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

/**
 * FR-937: the moment after the screen has handled a rules read's answer and before React renders what it decided, when a
 * browser can still handle a person's input on the handlers of the render before. Armed by `inTheWindow`, the next rules
 * read's answer runs `act` in a microtask queued as the screen reads the answer's `field` for the `nth` time (the client
 * reads some fields first itself): it runs once the screen's handling is over, and before React's render, which comes in a
 * later task. A refusal naming another library is handled by asking the route which library is open: armed by
 * `whenTheLibrariesAreRead`, `act` is queued as that read of the libraries leaves, from inside the screen's handling.
 */
const between = { act: undefined as (() => void) | undefined, field: "timeZone", nth: 1, ran: false, onLibraries: undefined as (() => void) | undefined };
function inTheWindow(field: string, nth: number, act: () => void) {
  Object.assign(between, { act, field, nth, ran: false });
}
function whenTheLibrariesAreRead(act: () => void) {
  Object.assign(between, { onLibraries: act, ran: false });
}
const windowFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const onLibraries = between.onLibraries;
  if (onLibraries && new URL(href).pathname === "/libraries") {
    between.onLibraries = undefined;
    queueMicrotask(() => {
      between.ran = true;
      onLibraries();
    });
  }
  const res = await fetch(input, init);
  const act = between.act;
  if (!act || (init?.method ?? "GET") !== "GET" || new URL(href).pathname !== "/projects/p1/governance" || !res.ok) return res;
  between.act = undefined;
  const body = (await res.json()) as Record<string, unknown>;
  const { field, nth } = between;
  const value = body[field];
  let reads = 0;
  Object.defineProperty(body, field, {
    configurable: true,
    enumerable: true,
    get() {
      if (++reads === nth) {
        queueMicrotask(() => {
          between.ran = true;
          act();
        });
      }
      return value;
    },
  });
  return { ok: true, status: res.status, headers: res.headers, json: async () => body } as unknown as Response;
}) as typeof fetch;

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

interface Options {
  /** The library the service has open. */
  open?: string;
  /** Each read of the libraries, by its number (1: the opening read): wait for a gate, and answer a library (null: none open), or fail with no answer. */
  libraries?: Record<number, { wait?: Promise<void>; id?: string | null; fail?: boolean }>;
  /** A state the event stream opens with (none: the stream says nothing until a test pushes). */
  initial?: Record<string, unknown>;
  /** An older service: no approval field and no library in its rules answers. */
  older?: boolean;
  /** Called after each rules read has been answered, with its number. */
  afterGet?: (n: number) => void;
  firstReadMs?: number;
}

function openPage(o: Options = {}) {
  vi.stubGlobal("crypto", webcrypto);
  const svc = {
    open: o.open ?? "lib-a",
    yaml: base,
    approved: false,
    libraryReads: 0,
    /** The signal of each read of the libraries, by its number (1: the opening read). */
    librarySignals: [] as AbortSignal[],
    /** The reads of the libraries out now (from their asking until answered, failed or cancelled), and the most at once. */
    librariesOut: 0,
    mostLibrariesOut: 0,
    projectReads: 0,
    /** The library each rules read named (null: none). */
    gets: [] as Array<string | null>,
    /** Each rules read's request signal (aborted when the read is cancelled), by the order of `gets`. */
    getSignals: [] as AbortSignal[],
    puts: [] as Array<Record<string, unknown>>,
    gets_gate: undefined as Promise<void> | undefined,
    /** Holds each rules save, once received, until it settles. */
    puts_gate: undefined as Promise<void> | undefined,
    /** The violations each rules read reports (none unless a test says otherwise). */
    violations: [] as Array<Record<string, unknown>>,
    /** Answers given once each to the rules reads, ahead of the model's own. */
    nextGets: [] as Response[],
    nextPuts: [] as Response[],
  };
  // Each opening of the stream gets its own; a push goes to the one opened last.
  let push!: (state: Record<string, unknown>) => void;
  const events = () => new ReadableStream<Uint8Array>({
    start(controller) {
      push = (state) => controller.enqueue(new TextEncoder().encode(`event: library.state\ndata: ${JSON.stringify(state)}\n\n`));
      if (o.initial) push(o.initial);
    },
  });
  const answer = (extra: Record<string, unknown>) =>
    HttpResponse.json(o.older ? { ...readable, ...extra } : { ...readable, ...extra, pictureCommentsApproved: svc.approved, libraryId: svc.open });
  server.use(
    http.get(url("/events"), () => new HttpResponse(events(), { headers: { "content-type": "text/event-stream" } })),
    http.get(url("/libraries"), async ({ request }) => {
      const n = ++svc.libraryReads;
      svc.librarySignals[n] = request.signal;
      svc.mostLibrariesOut = Math.max(svc.mostLibrariesOut, ++svc.librariesOut);
      let out = true;
      const end = () => {
        if (out) svc.librariesOut--;
        out = false;
      };
      request.signal.addEventListener("abort", end, { once: true });
      try {
        const step = o.libraries?.[n];
        if (step?.wait) await step.wait;
        if (step?.fail) return HttpResponse.error();
        const id = step && "id" in step ? step.id : svc.open;
        return HttpResponse.json({ libraries: [], ...(id ? { current: { libraryId: id, name: "Synthetic library", mode: "read-write" } } : {}) });
      } finally {
        end();
      }
    }),
    http.get(url("/projects"), () => {
      svc.projectReads++;
      return HttpResponse.json({ projects: [{ id: "p1", name: "First project", encrypted: false, unlocked: true }] });
    }),
    http.get(url("/projects/p1/protocol/documents"), () => HttpResponse.json({ documents: [] })),
    http.get(url("/projects/p1/retention"), () => HttpResponse.json({ destroyAfter: null, due: [] })),
    http.get(url("/projects/p1/audit"), () => HttpResponse.json({ events: [], total: 0 })),
    http.get(url("/projects/p1/attention"), () => HttpResponse.json({ marks: [] })),
    http.get(url("/projects/p1/governance"), async ({ request }) => {
      const named = new URL(request.url).searchParams.get("libraryId");
      svc.gets.push(named);
      svc.getSignals.push(request.signal);
      const n = svc.gets.length;
      if (svc.gets_gate) await svc.gets_gate;
      const reply = svc.nextGets.shift() ?? (!o.older && named !== null && named !== svc.open ? closed() : answer({ yaml: svc.yaml, sha256: sha(svc.yaml), violations: svc.violations }));
      o.afterGet?.(n);
      return reply;
    }),
    http.put(url("/projects/p1/governance"), async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      svc.puts.push(body);
      if (svc.puts_gate) await svc.puts_gate;
      const next = svc.nextPuts.shift();
      if (next) return next;
      if (!o.older && typeof body.libraryId === "string" && body.libraryId !== svc.open) return closed();
      svc.yaml = String(body.yaml);
      svc.approved = body.pictureComments !== undefined;
      return answer({ sha256: sha(svc.yaml), loosened: [] });
    }),
  );
  const client = createClient(BASE, TOKEN, { fetch: windowFetch });
  function Host() {
    return <GovernanceRoutes client={client} loc={useLocation()} {...(o.firstReadMs !== undefined ? { firstReadMs: o.firstReadMs } : {})} />;
  }
  window.history.replaceState(null, "", "/governance?project=p1");
  render(<Host />);
  return { svc, push: (state: Record<string, unknown>) => push(state) };
}

/** Opens the rules editor and types a draft into it. */
async function draft(text = base + "# synthetic draft\n") {
  await screen.findByRole("button", { name: "Save changes" });
  if (!screen.queryByLabelText("governance.yaml")) fireEvent.click(screen.getByRole("button", { name: "View governance.yaml" }));
  fireEvent.change(raw(), { target: { value: text } });
  return text;
}

/** The opening read names lib-a; the page waits until the rules it shows are confirmed as lib-a's. */
async function confirmedOnA(o: Options = {}) {
  const page = openPage(o);
  await waitFor(() => expect(box().disabled).toBe(false));
  return page;
}

describe("the Governance page and the library it holds open", () => {
  it("case D1: a draft made on one library's rules is not saved into another library holding the same bytes (C3, C4)", async () => {
    const opening = gate();
    try {
      const { svc, push } = openPage({ libraries: { 1: { wait: opening.promise } } });
      const text = await draft();
      svc.open = "lib-b";
      push({ open: true, libraryId: "lib-b", mode: "read-write" });
      expect(await screen.findByText("The rules could not be saved.")).toBeTruthy();
      expect(svc.gets).toEqual([null, "lib-b"]);
      expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
      expect(raw().value).toBe(text);
      expect(save().disabled).toBe(true);
      fireEvent.click(save());
      await settle();
      expect(svc.puts).toEqual([]);
      fireEvent.click(screen.getByRole("button", { name: "Reload" }));
      await waitFor(() => expect(raw().value).toBe(base));
      expect(svc.gets).toEqual([null, "lib-b", "lib-b"]);
    } finally {
      opening.release();
    }
  });

  it("a save names the library its rules were read from while the page's identity is pending (C3; case 2)", async () => {
    const opening = gate();
    try {
      const { svc } = openPage({ libraries: { 1: { wait: opening.promise } } });
      const text = await draft();
      fireEvent.click(save());
      await screen.findByText("Saved.");
      expect(svc.puts).toEqual([{ yaml: text, baseSha256: sha(base), libraryId: "lib-a" }]);
    } finally {
      opening.release();
    }
  });

  it("a refused save makes one read of the libraries and follows the library that is open (C7; case 4)", async () => {
    const second = gate();
    const { svc } = await confirmedOnA({ libraries: { 2: { wait: second.promise } } });
    const projectReads = svc.projectReads;
    svc.open = "lib-b";
    const text = await draft();
    fireEvent.click(save());
    expect((await screen.findByRole("alert")).textContent).toContain(closedText);
    await waitFor(() => expect(svc.libraryReads).toBe(2));
    expect(raw().value).toBe(text);
    second.release();
    await waitFor(() => expect(svc.gets.at(-1)).toBe("lib-b"));
    await screen.findByRole("button", { name: "Save changes" });
    expect(screen.queryByText(closedText)).toBeNull();
    await settle();
    expect(svc.projectReads).toBe(projectReads + 1);
    expect(svc.libraryReads).toBe(2);
    expect(svc.puts).toHaveLength(1);
  });

  it("a refused read says the rules could not be loaded, and the page follows the library that is open (C7)", async () => {
    const first = gate();
    const second = gate();
    const page = openPage({
      libraries: { 1: { wait: first.promise, id: "lib-a" }, 2: { wait: second.promise } },
      afterGet: (n) => {
        if (n === 1) {
          page.svc.open = "lib-b";
          first.release();
        }
      },
    });
    expect(await screen.findByText("The rules could not be loaded.")).toBeTruthy();
    expect(screen.queryByText(closedText)).toBeNull();
    expect(page.svc.gets).toEqual([null, "lib-a"]);
    await waitFor(() => expect(page.svc.libraryReads).toBe(2));
    second.release();
    await screen.findByRole("button", { name: "Save changes" });
    expect(page.svc.gets.at(-1)).toBe("lib-b");
  });

  it("the same library still open: nothing changes (C7)", async () => {
    const { svc } = await confirmedOnA();
    const projectReads = svc.projectReads;
    svc.nextPuts.push(closed());
    const text = await draft();
    fireEvent.click(save());
    expect((await screen.findByRole("alert")).textContent).toContain(closedText);
    await waitFor(() => expect(svc.libraryReads).toBe(2));
    await settle();
    expect(svc.projectReads).toBe(projectReads);
    expect(raw().value).toBe(text);
    expect(screen.getByRole("alert").textContent).toContain(closedText);
  });

  it("no library open: the form is dropped as for a closed library (C7)", async () => {
    const { svc } = await confirmedOnA({ libraries: { 2: { id: null } } });
    svc.nextPuts.push(closed());
    await draft();
    fireEvent.click(save());
    expect(await screen.findByText("Choose a project first.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
    expect(svc.libraryReads).toBe(2);
  });

  it("never has two reads of the libraries in the air: a refusal waits for the opening read (C7)", async () => {
    const opening = gate();
    const { svc } = openPage({ libraries: { 1: { wait: opening.promise, id: "lib-b" } } });
    await draft();
    svc.open = "lib-b";
    fireEvent.click(save());
    expect((await screen.findByRole("alert")).textContent).toContain(closedText);
    await settle();
    expect(svc.libraryReads).toBe(1);
    opening.release();
    await waitFor(() => expect(svc.libraryReads).toBe(2));
    await waitFor(() => expect(svc.gets.at(-1)).toBe("lib-b"));
    await screen.findByRole("button", { name: "Save changes" });
    await settle();
    expect(svc.libraryReads).toBe(2);
  });

  it("two refusals close together make one read of the libraries (C7)", async () => {
    const second = gate();
    const { svc, push } = await confirmedOnA({ libraries: { 2: { wait: second.promise } } });
    svc.open = "lib-b";
    await draft();
    fireEvent.click(save());
    expect((await screen.findByRole("alert")).textContent).toContain(closedText);
    await waitFor(() => expect(svc.libraryReads).toBe(2));
    const reads = svc.gets.length;
    push({ open: true, libraryId: "lib-a", mode: "read-only" });
    await screen.findByText("This library is open read-only here, so its rules cannot be changed.");
    push({ open: true, libraryId: "lib-a", mode: "read-write" });
    expect(await screen.findByText("The rules could not be saved.")).toBeTruthy();
    expect(svc.gets.slice(reads)).toEqual(["lib-a"]);
    await settle();
    expect(svc.libraryReads).toBe(2);
    second.release();
    await waitFor(() => expect(svc.gets.at(-1)).toBe("lib-b"));
    await settle();
    expect(svc.libraryReads).toBe(2);
  });

  it("leaving the Governance pages while the libraries are read changes nothing (C7)", async () => {
    const second = gate();
    const { svc } = await confirmedOnA({ libraries: { 2: { wait: second.promise } } });
    svc.open = "lib-b";
    await draft();
    fireEvent.click(save());
    expect((await screen.findByRole("alert")).textContent).toContain(closedText);
    await waitFor(() => expect(svc.libraryReads).toBe(2));
    const projectReads = svc.projectReads;
    expect(svc.librarySignals[2]?.aborted).toBe(false);
    fireEvent.click(screen.getByRole("link", { name: "Audit log" }));
    expect(await screen.findByRole("heading", { name: "Audit log", level: 1 })).toBeTruthy();
    // The recovery read itself is cancelled, not only its answer thrown away.
    await waitFor(() => expect(svc.librarySignals[2]?.aborted).toBe(true));
    second.release();
    await settle();
    expect(svc.projectReads).toBe(projectReads);
    fireEvent.click(screen.getByRole("link", { name: "Governance" }));
    await waitFor(() => expect(svc.libraryReads).toBe(3));
  });

  it("a recovery waiting for the opening read is given up when the person leaves: coming back makes no stray read (C7)", async () => {
    const opening = gate();
    try {
      const { svc } = openPage({ libraries: { 1: { wait: opening.promise, id: "lib-b" } } });
      await draft();
      svc.open = "lib-b";
      fireEvent.click(save());
      expect((await screen.findByRole("alert")).textContent).toContain(closedText);
      await settle();
      expect(svc.libraryReads).toBe(1);
      fireEvent.click(screen.getByRole("link", { name: "Audit log" }));
      expect(await screen.findByRole("heading", { name: "Audit log", level: 1 })).toBeTruthy();
      fireEvent.click(screen.getByRole("link", { name: "Governance" }));
      await waitFor(() => expect(svc.libraryReads).toBe(2));
      await screen.findByRole("button", { name: "Save changes" });
      await settle();
      await settle();
      const projectReads = svc.projectReads;
      opening.release();
      await settle();
      await settle();
      expect(svc.libraryReads).toBe(2);
      expect(svc.projectReads).toBe(projectReads);
    } finally {
      opening.release();
    }
  });

  it("a recovery read of the libraries that is given up lets a later refusal read them again (C7, critique 2)", async () => {
    const never = new Promise<void>(() => {});
    const { svc } = await confirmedOnA({ libraries: { 2: { wait: never } }, firstReadMs: 1_000 });
    svc.open = "lib-b";
    await draft();
    fireEvent.click(save());
    expect((await screen.findByRole("alert")).textContent).toContain(closedText);
    await waitFor(() => expect(svc.libraryReads).toBe(2));
    await new Promise((resolve) => setTimeout(resolve, 1_300));
    fireEvent.click(save());
    await waitFor(() => expect(svc.puts).toHaveLength(2));
    await waitFor(() => expect(svc.libraryReads).toBe(3));
    await settle();
    expect(svc.libraryReads).toBe(3);
  });

  it("a recovery answer older than a library change the stream reported is dropped (C7, critique 4)", async () => {
    const second = gate();
    const { svc, push } = await confirmedOnA({ libraries: { 2: { wait: second.promise, id: "lib-b" } } });
    svc.open = "lib-b";
    await draft();
    fireEvent.click(save());
    expect((await screen.findByRole("alert")).textContent).toContain(closedText);
    await waitFor(() => expect(svc.libraryReads).toBe(2));
    const projectReads = svc.projectReads;
    svc.open = "lib-c";
    push({ open: true, libraryId: "lib-c", mode: "read-write" });
    await waitFor(() => expect(svc.gets.at(-1)).toBe("lib-c"));
    await screen.findByRole("button", { name: "Save changes" });
    second.release();
    await settle();
    expect(svc.projectReads).toBe(projectReads + 1);
    expect(svc.gets.at(-1)).toBe("lib-c");
    expect(svc.gets).not.toContain("lib-b");
  });

  it("an older service closing its library during a save: one read of the libraries in all, and the refusal shown as R555 point 3 rules (C6, R468 M1)", async () => {
    const { svc } = openPage({ older: true, initial: { open: true, mode: "read-write" } });
    svc.nextPuts.push(HttpResponse.json({ error: { code: "LIBRARY_CLOSED", message: closedText } }, { status: 409 }));
    const text = await draft();
    fireEvent.click(save());
    expect((await screen.findByRole("alert")).textContent).toContain(closedText);
    expect(screen.queryByText(/changed elsewhere/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
    expect(raw().value).toBe(text);
    await settle();
    await settle();
    expect(svc.libraryReads).toBe(1);
  });

  it("an older service: no library demanded, no extra read, saves name none (C6; case 6)", async () => {
    const { svc, push } = openPage({ older: true, initial: { open: true, mode: "read-write" } });
    const text = await draft();
    fireEvent.click(save());
    await screen.findByText("Saved.");
    expect(svc.puts).toEqual([{ yaml: text, baseSha256: sha(base) }]);
    push({ open: true, mode: "read-only" });
    await screen.findByText("This library is open read-only here, so its rules cannot be changed.");
    push({ open: true, mode: "read-write" });
    await waitFor(() => expect(svc.gets).toHaveLength(2));
    await waitFor(() => expect(save().disabled).toBe(true));
    expect(screen.queryByText("The rules could not be loaded.")).toBeNull();
    expect(svc.gets.at(-1)).toBe("lib-a");
    expect(svc.libraryReads).toBe(1);
    await waitFor(() => expect(svc.projectReads).toBe(3));
  });

  it("the approval control waits until the page has confirmed the library the rules were read from (C5; case 3)", async () => {
    const opening = gate();
    const reread = gate();
    try {
      const { svc, push } = openPage({ libraries: { 1: { wait: opening.promise } } });
      await screen.findByRole("button", { name: "Save changes" });
      expect(box().disabled).toBe(true);
      svc.open = "lib-b";
      svc.gets_gate = reread.promise;
      push({ open: true, libraryId: "lib-b", mode: "read-write" });
      await waitFor(() => expect(svc.gets).toEqual([null, "lib-b"]));
      expect(box().disabled).toBe(true);
      reread.release();
      await waitFor(() => expect(box().disabled).toBe(false));
      fireEvent.click(box());
      const dialog = within(screen.getByRole("dialog", { name: title }));
      fireEvent.change(dialog.getByLabelText("Reason"), { target: { value: "Synthetic review" } });
      fireEvent.change(dialog.getByLabelText("Approved by"), { target: { value: "Synthetic approver" } });
      fireEvent.click(dialog.getByText("Record reason"));
      fireEvent.click(save());
      await screen.findByText("Saved.");
      expect(svc.puts).toHaveLength(1);
      expect(svc.puts[0]).toMatchObject({ libraryId: "lib-b", pictureComments: { action: "enable" } });
    } finally {
      opening.release();
      reread.release();
    }
  });
});

/**
 * FR-919 (the owner's decision of 16 December 2026, R1096) with FR-920: after a rules read refused as another library's,
 * the page reads once which library is open. When that read ends with no library change (the same library found open, or
 * the read failed), the page offers "Try again" beside "The rules could not be loaded.", as after a plain refusal with
 * the same library open (R1094). Never while that read is out; when it finds another library, or none, the page follows
 * it as before.
 */
describe("FR-919: “Try again” after a refusal naming another library, once the page's read of the libraries ends with no change", () => {
  const loadFailed = "The rules could not be loaded.";
  const tryAgain = () => screen.queryAllByRole("button", { name: "Try again" });
  const alerts = () => screen.queryAllByRole("alert").map((a) => a.textContent);

  /**
   * The rules are first read before the page knows its library (naming none; lib-a answers). The page then confirms lib-a
   * and reads them again naming it; that read is refused as another library's, lib-b being open by then. The page's
   * read of the libraries that follows (the second) waits for `second`, then answers as `step` says.
   */
  async function refusedOnceConfirmed(step: { id?: string | null; fail?: boolean }) {
    const first = gate();
    const second = gate();
    const page = openPage({
      libraries: { 1: { wait: first.promise, id: "lib-a" }, 2: { wait: second.promise, ...step } },
      afterGet: (n) => {
        if (n === 1) {
          page.svc.open = "lib-b";
          first.release();
        }
      },
    });
    expect(await screen.findByText(loadFailed)).toBeTruthy();
    expect(page.svc.gets).toEqual([null, "lib-a"]);
    await waitFor(() => expect(page.svc.libraryReads).toBe(2));
    return { ...page, second };
  }

  it.each([
    ["finds the same library open", { id: "lib-a" }],
    ["fails", { fail: true }],
  ] as const)("the read of the libraries %s: no “Try again” while it is out; then one beside the sentence; pressed, one rules read naming the library, and the rules are shown", async (_, step) => {
    const { svc, second } = await refusedOnceConfirmed(step);
    await settle();
    expect(alerts()).toEqual([loadFailed]);
    expect(tryAgain()).toHaveLength(0);
    svc.open = "lib-a";
    second.release();
    await screen.findByRole("button", { name: "Try again" });
    expect(alerts()).toEqual([loadFailed]);
    expect(tryAgain()).toHaveLength(1);
    // Nobody pressed: nothing is read again.
    await settle();
    expect(svc.gets).toEqual([null, "lib-a"]);
    const projectReads = svc.projectReads;
    fireEvent.click(tryAgain()[0]!);
    await screen.findByRole("button", { name: "Save changes" });
    await settle();
    expect(svc.gets).toEqual([null, "lib-a", "lib-a"]);
    expect(alerts()).toEqual([]);
    expect(tryAgain()).toHaveLength(0);
    expect(svc.libraryReads).toBe(2);
    expect(svc.projectReads).toBe(projectReads);
  });

  it("the read of the libraries finds another library: no “Try again”; the page follows that library as before", async () => {
    const { svc, second } = await refusedOnceConfirmed({ id: "lib-b" });
    await settle();
    expect(tryAgain()).toHaveLength(0);
    second.release();
    await screen.findByRole("button", { name: "Save changes" });
    await settle();
    expect(svc.gets.at(-1)).toBe("lib-b");
    expect(alerts()).toEqual([]);
    expect(tryAgain()).toHaveLength(0);
    expect(svc.libraryReads).toBe(2);
  });

  it("the read of the libraries finds none open: no “Try again”; the form goes as for a closed library, as before", async () => {
    const { svc, second } = await refusedOnceConfirmed({ id: null });
    await settle();
    expect(tryAgain()).toHaveLength(0);
    second.release();
    expect(await screen.findByText("Choose a project first.")).toBeTruthy();
    await settle();
    expect(tryAgain()).toHaveLength(0);
    expect(screen.queryByText(loadFailed)).toBeNull();
    expect(svc.gets).toEqual([null, "lib-a"]);
    expect(svc.libraryReads).toBe(2);
  });

  it("a read refused while the read of the libraries made for an earlier refusal is out is answered by that read: “Try again” once it ends with no change, one read of the libraries in all", async () => {
    const second = gate();
    const { svc, push } = await confirmedOnA({ libraries: { 2: { wait: second.promise, id: "lib-a" } } });
    svc.open = "lib-b";
    await draft();
    fireEvent.click(save());
    expect((await screen.findByRole("alert")).textContent).toContain(closedText);
    await waitFor(() => expect(svc.libraryReads).toBe(2));
    // The draft is undone; a mode change and back reads the rules again with nothing unsaved, and that read is refused too.
    fireEvent.change(raw(), { target: { value: base } });
    push({ open: true, libraryId: "lib-a", mode: "read-only" });
    await screen.findByText("This library is open read-only here, so its rules cannot be changed.");
    const reads = svc.gets.length;
    push({ open: true, libraryId: "lib-a", mode: "read-write" });
    expect(await screen.findByText(loadFailed)).toBeTruthy();
    expect(svc.gets.slice(reads)).toEqual(["lib-a"]);
    await settle();
    expect(tryAgain()).toHaveLength(0);
    svc.open = "lib-a";
    second.release();
    await screen.findByRole("button", { name: "Try again" });
    expect(alerts()).toEqual([loadFailed]);
    fireEvent.click(tryAgain()[0]!);
    await screen.findByRole("button", { name: "Save changes" });
    await settle();
    expect(svc.gets.slice(reads)).toEqual(["lib-a", "lib-a"]);
    expect(alerts()).toEqual([]);
    expect(svc.libraryReads).toBe(2);
  });

  it("FR-920: “Reload” got no answer, then the kept draft's reread is refused as another library's: the sentence becomes “The rules could not be loaded.”, with no “Try again” while the read of the libraries is out; once it ends with no change, “Try again”; pressed, the rules are shown", async () => {
    const second = gate();
    const { svc, push } = await confirmedOnA({ libraries: { 2: { wait: second.promise, id: "lib-a" } } });
    await draft();
    const other = base + "# changed elsewhere\n";
    svc.yaml = other;
    // A mode change and back: the rules are read again keeping the draft; they changed, so the recheck.
    push({ open: true, libraryId: "lib-a", mode: "read-only" });
    await screen.findByText("This library is open read-only here, so its rules cannot be changed.");
    push({ open: true, libraryId: "lib-a", mode: "read-write" });
    expect(await screen.findByText("The rules could not be saved.")).toBeTruthy();
    svc.nextGets.push(HttpResponse.error());
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await screen.findByRole("button", { name: "Try again" });
    expect(alerts()).toEqual(["The library service could not be reached."]);
    // Another library opens, unseen. The draft is still held, so the next mode change and back rereads keeping it.
    svc.open = "lib-b";
    const reads = svc.gets.length;
    const projectReads = svc.projectReads;
    push({ open: true, libraryId: "lib-a", mode: "read-only" });
    await waitFor(() => expect(svc.projectReads).toBe(projectReads + 1));
    push({ open: true, libraryId: "lib-a", mode: "read-write" });
    await waitFor(() => expect(svc.libraryReads).toBe(2));
    await settle();
    expect(svc.gets.slice(reads)).toEqual(["lib-a"]);
    expect(alerts()).toEqual([loadFailed]);
    expect(tryAgain()).toHaveLength(0);
    svc.open = "lib-a";
    second.release();
    await screen.findByRole("button", { name: "Try again" });
    expect(alerts()).toEqual([loadFailed]);
    expect(tryAgain()).toHaveLength(1);
    fireEvent.click(tryAgain()[0]!);
    await screen.findByRole("button", { name: "Save changes" });
    await settle();
    expect(svc.gets.slice(reads)).toEqual(["lib-a", "lib-a"]);
    expect(alerts()).toEqual([]);
    expect(raw().value).toBe(other);
    expect(svc.libraryReads).toBe(2);
  });

  /**
   * Review M1 of the FR-919 fix round: a rules read is refused as another library's (lib-b being open) and the page's read
   * of the libraries made for it (the second) is held. Meanwhile the stream reports lib-b, so the page follows it, and the
   * new screen's read, naming lib-b, is refused as another library's too: lib-c is open by then. The held read's answer
   * is older than the change the stream reported, so it is dropped; the new refusal must not wait on it alone.
   */
  const readOnly = "This library is open read-only here, so its rules cannot be changed.";
  async function switchedWhileOut(third: { wait?: Promise<void>; id?: string | null; fail?: boolean } = {}) {
    const second = gate();
    const page = await confirmedOnA({ libraries: { 2: { wait: second.promise, id: "lib-a" }, 3: third } });
    page.svc.open = "lib-b";
    // A mode change and back reads the rules again with nothing unsaved; that read is refused.
    page.push({ open: true, libraryId: "lib-a", mode: "read-only" });
    await screen.findByText(readOnly);
    page.push({ open: true, libraryId: "lib-a", mode: "read-write" });
    expect(await screen.findByText(loadFailed)).toBeTruthy();
    await waitFor(() => expect(page.svc.libraryReads).toBe(2));
    const gets = page.svc.gets.length;
    page.svc.open = "lib-c";
    page.push({ open: true, libraryId: "lib-b", mode: "read-write" });
    await waitFor(() => expect(page.svc.gets.slice(gets)).toEqual(["lib-b"]));
    expect(await screen.findByText(loadFailed)).toBeTruthy();
    return { ...page, second, gets };
  }

  it("the stream reports another library while the read of the libraries is out, and the new screen's read is refused as a third library's: that refusal waits for the read out, then the page reads the libraries again and follows the third library; never two reads of the libraries out", async () => {
    const { svc, second, gets } = await switchedWhileOut();
    await settle();
    expect(svc.libraryReads).toBe(2);
    expect(alerts()).toEqual([loadFailed]);
    expect(tryAgain()).toHaveLength(0);
    second.release();
    await waitFor(() => expect(svc.libraryReads).toBe(3));
    await screen.findByRole("button", { name: "Save changes" });
    await settle();
    expect(svc.gets.slice(gets)).toEqual(["lib-b", "lib-c"]);
    expect(alerts()).toEqual([]);
    expect(tryAgain()).toHaveLength(0);
    expect(svc.libraryReads).toBe(3);
    expect(svc.mostLibrariesOut).toBe(1);
  });

  it.each([
    ["finds the library the page now holds open", { id: "lib-b" }],
    ["fails", { fail: true }],
  ] as const)("the same, and the page's new read of the libraries %s: no “Try again” while it is out; then one beside the sentence; pressed, one rules read naming that library, and the rules are shown", async (_, step) => {
    const third = gate();
    const { svc, second, gets } = await switchedWhileOut({ wait: third.promise, ...step });
    second.release();
    await waitFor(() => expect(svc.libraryReads).toBe(3));
    await settle();
    expect(alerts()).toEqual([loadFailed]);
    expect(tryAgain()).toHaveLength(0);
    svc.open = "lib-b";
    third.release();
    await screen.findByRole("button", { name: "Try again" });
    expect(alerts()).toEqual([loadFailed]);
    expect(tryAgain()).toHaveLength(1);
    // Nobody pressed: nothing is read again.
    await settle();
    expect(svc.gets.slice(gets)).toEqual(["lib-b"]);
    fireEvent.click(tryAgain()[0]!);
    await screen.findByRole("button", { name: "Save changes" });
    await settle();
    expect(svc.gets.slice(gets)).toEqual(["lib-b", "lib-b"]);
    expect(alerts()).toEqual([]);
    expect(tryAgain()).toHaveLength(0);
    expect(svc.libraryReads).toBe(3);
    expect(svc.mostLibrariesOut).toBe(1);
  });

  it("the same, then the stream reports the third library and that new screen's read is refused as a fourth library's while the first read is still out: the recovery replaced while it waited makes no read; one read follows the fourth library; never two reads of the libraries out", async () => {
    const third = gate();
    const { svc, push, second, gets } = await switchedWhileOut({ wait: third.promise });
    svc.open = "lib-d";
    push({ open: true, libraryId: "lib-c", mode: "read-write" });
    await waitFor(() => expect(svc.gets.slice(gets)).toEqual(["lib-b", "lib-c"]));
    expect(await screen.findByText(loadFailed)).toBeTruthy();
    await settle();
    expect(svc.libraryReads).toBe(2);
    expect(tryAgain()).toHaveLength(0);
    second.release();
    await waitFor(() => expect(svc.libraryReads).toBe(3));
    await settle();
    // The recovery for the lib-c refusal, replaced while it waited, read nothing: one read out, the newest recovery's.
    expect(svc.libraryReads).toBe(3);
    expect(svc.mostLibrariesOut).toBe(1);
    expect(alerts()).toEqual([loadFailed]);
    expect(tryAgain()).toHaveLength(0);
    third.release();
    await screen.findByRole("button", { name: "Save changes" });
    await settle();
    expect(svc.gets.slice(gets)).toEqual(["lib-b", "lib-c", "lib-d"]);
    expect(alerts()).toEqual([]);
    expect(tryAgain()).toHaveLength(0);
    expect(svc.libraryReads).toBe(3);
    expect(svc.mostLibrariesOut).toBe(1);
  });

  it("the stream reports another library and then the first again while the read of the libraries is out, and the new screen's read naming the first is refused as a third library's: the page reads the libraries again and follows the third library", async () => {
    const second = gate();
    const { svc, push } = await confirmedOnA({ libraries: { 2: { wait: second.promise, id: "lib-a" } } });
    svc.open = "lib-b";
    push({ open: true, libraryId: "lib-a", mode: "read-only" });
    await screen.findByText(readOnly);
    push({ open: true, libraryId: "lib-a", mode: "read-write" });
    expect(await screen.findByText(loadFailed)).toBeTruthy();
    await waitFor(() => expect(svc.libraryReads).toBe(2));
    const gets = svc.gets.length;
    // The page follows lib-b, and lib-b's rules are shown.
    push({ open: true, libraryId: "lib-b", mode: "read-write" });
    await waitFor(() => expect(svc.gets.slice(gets)).toEqual(["lib-b"]));
    await screen.findByRole("button", { name: "Save changes" });
    // Back to lib-a, the library the held read was made for; lib-c is open by the time the rules are read.
    svc.open = "lib-c";
    push({ open: true, libraryId: "lib-a", mode: "read-write" });
    await waitFor(() => expect(svc.gets.slice(gets)).toEqual(["lib-b", "lib-a"]));
    expect(await screen.findByText(loadFailed)).toBeTruthy();
    await settle();
    expect(svc.libraryReads).toBe(2);
    expect(tryAgain()).toHaveLength(0);
    second.release();
    await waitFor(() => expect(svc.libraryReads).toBe(3));
    await screen.findByRole("button", { name: "Save changes" });
    await settle();
    expect(svc.gets.slice(gets)).toEqual(["lib-b", "lib-a", "lib-c"]);
    expect(alerts()).toEqual([]);
    expect(svc.libraryReads).toBe(3);
    expect(svc.mostLibrariesOut).toBe(1);
  });
});

/**
 * The one red browser test of the full verification at `9aa85534` (scenario 9's set-up, `allowCapture` in
 * `e2e/capture.spec.ts`). The page shows the rules, every control offered, before it has confirmed its library; a moment
 * later it confirms it and reads the rules again naming it (R1088). A person's action on a control offered as the page
 * opens is not lost or undone by that. In Chromium, a click that came as the controls were turned off for that read
 * reached a box that was off: no reason was asked for, and the click still "succeeded". A focused field turned off is
 * left the same way, and what was typed in it is dropped.
 */
describe("a person acting as the page opens, while it confirms its library", () => {
  const reasonDialog = () => screen.queryByRole("dialog", { name: "Record a reason" });

  const method = (name: RegExp) => within(screen.getByRole("region", { name: "Capture methods" })).getByRole<HTMLInputElement>("checkbox", { name });
  const browserCapture = () => method(/^Browser capture/);
  const downloader = () => method(/^Downloader/);
  const profileBox = (name: string) => within(screen.getByRole("group", { name: "Compliance profiles" })).getByRole<HTMLInputElement>("checkbox", { name });
  const profileNames = ["University IRB", "GDPR", "HIPAA", "Funder DMP"];
  const formats = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Formats" });
  /** A legal-basis field: committed when it is left, as a list field is. */
  const socialBasis = () => screen.getByRole<HTMLInputElement>("textbox", { name: /^Default legal basis for social-media captures/ });
  const recheckStatus = "The rules could not be saved.";

  /**
   * The rules are shown before the library is confirmed (the opening read of the libraries waits, then answers `first`'s
   * library, else the one open); a later rules read is held until `reread` is released.
   */
  async function shownUnconfirmed(first: { id?: string } = {}, rules?: { yaml: string; approved: boolean }) {
    const opening = gate();
    const reread = gate();
    const page = openPage({ libraries: { 1: { wait: opening.promise, ...first } } });
    if (rules) Object.assign(page.svc, rules);
    await screen.findByRole("region", { name: "Capture methods" });
    page.svc.gets_gate = reread.promise;
    return { ...page, opening, reread };
  }

  /**
   * The page confirms its library: the opening read of the libraries answers lib-a, the projects are read again, and the
   * page's read naming the library is out (held by the service until `reread` is released).
   */
  async function confirm(o: { svc: { projectReads: number; gets: unknown[] }; opening: { release: () => void } }) {
    o.opening.release();
    await waitFor(() => expect(o.svc.projectReads).toBe(2));
    await waitFor(() => expect(o.svc.gets).toHaveLength(2));
  }

  /** Records a reason in the open dialog. */
  function record(reason = "Synthetic reason") {
    const dialog = within(screen.getByRole("dialog", { name: "Record a reason" }));
    fireEvent.change(dialog.getByRole("textbox", { name: "Reason" }), { target: { value: reason } });
    fireEvent.change(dialog.getByRole("textbox", { name: "Approved by" }), { target: { value: "Synthetic approver" } });
    fireEvent.click(dialog.getByRole("button", { name: "Record reason" }));
  }

  it("a click on a loosening control offered as the page opens, made as the page confirms its library, asks for its reason; the ticked box and the reason are saved, naming the library", async () => {
    const page = await shownUnconfirmed();
    try {
      expect(browserCapture().disabled).toBe(false);
      await confirm(page);
      fireEvent.click(browserCapture());
      expect(reasonDialog(), "the click asked for a reason").not.toBeNull();
      // The page's own read ends while the dialog is open: the dialog stays.
      page.reread.release();
      await settle();
      expect(reasonDialog(), "the dialog is still open").not.toBeNull();
      record();
      expect(browserCapture().checked).toBe(true);
      await waitFor(() => expect(save().disabled).toBe(false));
      fireEvent.click(save());
      await screen.findByText("Saved.");
      expect(page.svc.puts).toHaveLength(1);
      expect(page.svc.puts[0]).toMatchObject({ libraryId: "lib-a", reason: "Synthetic reason (Synthetic approver)" });
      expect(String(page.svc.puts[0]!.yaml)).toContain("browser_capture");
    } finally {
      page.opening.release();
      page.reread.release();
    }
  });

  it("a list typed as the page opens, its field left as the page confirms its library, asks for its reason; what was typed is saved", async () => {
    const page = await shownUnconfirmed();
    try {
      const formats = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Formats" });
      fireEvent.change(formats(), { target: { value: "Synthetic format" } });
      await confirm(page);
      fireEvent.blur(formats());
      expect(reasonDialog(), "leaving the field asked for a reason").not.toBeNull();
      page.reread.release();
      await settle();
      record();
      await waitFor(() => expect(save().disabled).toBe(false));
      fireEvent.click(save());
      await screen.findByText("Saved.");
      expect(page.svc.puts).toHaveLength(1);
      expect(page.svc.puts[0]).toMatchObject({ libraryId: "lib-a", reason: "Synthetic reason (Synthetic approver)" });
      expect(String(page.svc.puts[0]!.yaml)).toContain("Synthetic format");
    } finally {
      page.opening.release();
      page.reread.release();
    }
  });

  it("no control offered as the page opens is turned off while the page confirms its library: a checkbox, the profile boxes, a select, a text field, the date fields, a list field, a legal-basis field, the raw editor, and “Save changes” with a draft", async () => {
    const page = await shownUnconfirmed();
    try {
      const text = await draft();
      const controls = () => ({
        checkbox: browserCapture().disabled,
        profiles: profileNames.map((name) => profileBox(name).disabled),
        select: screen.getByRole<HTMLSelectElement>("combobox", { name: "Encryption at rest" }).disabled,
        text: screen.getByRole<HTMLInputElement>("textbox", { name: "Protocol number" }).disabled,
        destroyAfter: screen.getByLabelText<HTMLInputElement>("Destroy raw data after").disabled,
        approvedFrom: screen.getByLabelText<HTMLInputElement>("Approved from").disabled,
        list: formats().disabled,
        basis: socialBasis().disabled,
        raw: raw().readOnly,
        save: save().disabled,
      });
      const on = { checkbox: false, profiles: profileNames.map(() => false), select: false, text: false, destroyAfter: false, approvedFrom: false, list: false, basis: false, raw: false, save: false };
      expect(controls()).toEqual(on);
      await confirm(page);
      expect(page.svc.gets).toEqual([null, "lib-a"]);
      expect(controls(), "while the page's read naming its library is out").toEqual(on);
      page.reread.release();
      await settle();
      expect(controls()).toEqual(on);
      expect(raw().value).toBe(text);
    } finally {
      page.opening.release();
      page.reread.release();
    }
  });

  it("the read naming the library answers the same rules: a dialog opened meanwhile stays open; the reasons recorded and the edits typed meanwhile are kept, and saved naming the library", async () => {
    const page = await shownUnconfirmed();
    try {
      await confirm(page);
      fireEvent.click(browserCapture());
      record("First synthetic reason");
      fireEvent.change(screen.getByRole("textbox", { name: "Protocol number" }), { target: { value: "SYN-1" } });
      fireEvent.click(downloader());
      expect(reasonDialog()).not.toBeNull();
      page.reread.release();
      await settle();
      expect(page.svc.gets).toEqual([null, "lib-a"]);
      expect(reasonDialog(), "the dialog is still open").not.toBeNull();
      expect(browserCapture().checked).toBe(true);
      expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Protocol number" }).value).toBe("SYN-1");
      record("Second synthetic reason");
      expect(downloader().checked).toBe(true);
      expect(screen.queryByText(recheckStatus)).toBeNull();
      fireEvent.click(save());
      await screen.findByText("Saved.");
      expect(page.svc.puts).toHaveLength(1);
      expect(page.svc.puts[0]).toMatchObject({ libraryId: "lib-a", reason: "First synthetic reason (Synthetic approver); Second synthetic reason (Synthetic approver)" });
      expect(String(page.svc.puts[0]!.yaml)).toMatch(/browser_capture[\s\S]*downloader/);
      expect(String(page.svc.puts[0]!.yaml)).toContain("SYN-1");
    } finally {
      page.opening.release();
      page.reread.release();
    }
  });

  it("the read naming the library answers other rules after the person acted: “The rules could not be saved.” with “Reload”, the dialog closed, nothing saved; “Reload” shows the new rules", async () => {
    const page = await shownUnconfirmed();
    try {
      await confirm(page);
      fireEvent.click(browserCapture());
      record();
      fireEvent.click(downloader());
      expect(reasonDialog()).not.toBeNull();
      const elsewhere = base + "# synthetic change made elsewhere\n";
      page.svc.yaml = elsewhere;
      page.reread.release();
      expect(await screen.findByText(recheckStatus)).toBeTruthy();
      expect(reasonDialog(), "the dialog is closed").toBeNull();
      expect(save().disabled).toBe(true);
      fireEvent.click(save());
      await settle();
      expect(page.svc.puts).toEqual([]);
      fireEvent.click(screen.getByRole("button", { name: "Reload" }));
      await waitFor(() => expect(screen.queryByText(recheckStatus)).toBeNull());
      fireEvent.click(screen.getByRole("button", { name: "View governance.yaml" }));
      expect(raw().value).toBe(elsewhere);
      expect(browserCapture().checked).toBe(false);
      expect(save().disabled).toBe(true);
      expect(page.svc.gets).toEqual([null, "lib-a", "lib-a"]);
      expect(page.svc.puts).toEqual([]);
    } finally {
      page.opening.release();
      page.reread.release();
    }
  });

  it("the page confirms another library holding the same bytes, and its read answers that library's rules after the person acted: the same; nothing of the first library's draft is saved into the other", async () => {
    const page = await shownUnconfirmed({ id: "lib-b" });
    try {
      page.svc.open = "lib-b";
      await confirm(page);
      expect(page.svc.gets).toEqual([null, "lib-b"]);
      fireEvent.click(browserCapture());
      record();
      fireEvent.click(downloader());
      expect(reasonDialog()).not.toBeNull();
      page.reread.release();
      expect(await screen.findByText(recheckStatus)).toBeTruthy();
      expect(reasonDialog(), "the dialog is closed").toBeNull();
      expect(save().disabled).toBe(true);
      fireEvent.click(save());
      await settle();
      expect(page.svc.puts).toEqual([]);
      fireEvent.click(screen.getByRole("button", { name: "Reload" }));
      await waitFor(() => expect(screen.queryByText(recheckStatus)).toBeNull());
      expect(browserCapture().checked).toBe(false);
      expect(save().disabled).toBe(true);
      expect(page.svc.gets).toEqual([null, "lib-b", "lib-b"]);
      expect(page.svc.puts).toEqual([]);
    } finally {
      page.opening.release();
      page.reread.release();
    }
  });

  it("the read naming the library fails with nothing done: the page as before (the read's failure, no form)", async () => {
    const page = await shownUnconfirmed();
    try {
      await confirm(page);
      page.svc.nextGets.push(HttpResponse.json({ error: { code: "INTERNAL", message: "Synthetic failure." } }, { status: 500 }));
      page.reread.release();
      expect(await screen.findByText("Synthetic failure.")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
      expect(screen.queryByText(recheckStatus)).toBeNull();
    } finally {
      page.opening.release();
      page.reread.release();
    }
  });

  it("the read naming the library fails after the person acted: “The rules could not be saved.” with “Reload”, the dialog closed, nothing saved", async () => {
    const page = await shownUnconfirmed();
    try {
      await confirm(page);
      fireEvent.click(browserCapture());
      record();
      fireEvent.click(downloader());
      expect(reasonDialog()).not.toBeNull();
      page.svc.nextGets.push(HttpResponse.json({ error: { code: "INTERNAL", message: "Synthetic failure." } }, { status: 500 }));
      page.reread.release();
      expect(await screen.findByText(recheckStatus)).toBeTruthy();
      expect(screen.queryByText("Synthetic failure.")).toBeNull();
      expect(reasonDialog(), "the dialog is closed").toBeNull();
      expect(browserCapture().checked).toBe(true);
      expect(save().disabled).toBe(true);
      fireEvent.click(save());
      await settle();
      expect(page.svc.puts).toEqual([]);
      expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    } finally {
      page.opening.release();
      page.reread.release();
    }
  });

  it("“Save changes” pressed while the read naming the library is out: the save names the library, the read is cancelled at once and its late answer changes nothing; the library is checked again once the save has settled", async () => {
    const page = await shownUnconfirmed();
    const held = gate();
    try {
      await confirm(page);
      const text = await draft();
      page.svc.puts_gate = held.promise;
      fireEvent.click(save());
      await waitFor(() => expect(page.svc.puts).toHaveLength(1));
      expect(page.svc.getSignals[1]!.aborted, "the read out when the save was pressed is cancelled while the save is held").toBe(true);
      expect(page.svc.gets, "no read is made while the save is held").toEqual([null, "lib-a"]);
      held.release();
      await screen.findByText("Saved.");
      expect(page.svc.puts).toEqual([{ yaml: text, baseSha256: sha(base), libraryId: "lib-a" }]);
      await waitFor(() => expect(page.svc.gets).toEqual([null, "lib-a", "lib-a"]));
      // Both reads are let go. The cancelled one was made for the rules from before the save, so its answer, if taken, would
      // say they changed (the recheck); the new one answers the saved rules.
      page.reread.release();
      await settle();
      expect(screen.queryByText(recheckStatus)).toBeNull();
      expect(raw().value).toBe(text);
      expect(save().disabled).toBe(true);
      expect(page.svc.puts).toHaveLength(1);
    } finally {
      held.release();
      page.opening.release();
      page.reread.release();
    }
  });

  it("“Save changes” pressed while the read naming another library, confirmed meanwhile, is out: the save names the library its rules were read from, the open library refuses it and nothing is written; the check made again says the rules could not be saved", async () => {
    const page = await shownUnconfirmed({ id: "lib-b" });
    try {
      page.svc.open = "lib-b";
      await confirm(page);
      expect(page.svc.gets).toEqual([null, "lib-b"]);
      const text = await draft();
      fireEvent.click(save());
      await waitFor(() => expect(page.svc.puts).toHaveLength(1));
      expect(page.svc.puts[0]).toEqual({ yaml: text, baseSha256: sha(base), libraryId: "lib-a" });
      expect(page.svc.getSignals[1]!.aborted).toBe(true);
      await waitFor(() => expect(page.svc.gets).toEqual([null, "lib-b", "lib-b"]));
      page.reread.release();
      expect(await screen.findByText(recheckStatus)).toBeTruthy();
      expect(page.svc.yaml).toBe(base);
      expect(raw().value).toBe(text);
      expect(save().disabled).toBe(true);
      fireEvent.click(save());
      await settle();
      expect(page.svc.puts).toHaveLength(1);
    } finally {
      page.opening.release();
      page.reread.release();
    }
  });

  it("the picture-comment box and the carry of an approval wait while the read naming the library is out, as they wait for the library (R1084, R1088)", async () => {
    const approved = base + "  instagramPictureComments: true\n";
    const page = await shownUnconfirmed({}, { yaml: approved, approved: true });
    try {
      const text = await draft(approved + "# synthetic draft\n");
      expect(box().disabled).toBe(true);
      expect(box().checked).toBe(false);
      expect(save().disabled).toBe(true);
      await confirm(page);
      expect(page.svc.gets).toEqual([null, "lib-a"]);
      expect(box().disabled, "the box waits while the read naming the library is out").toBe(true);
      expect(box().checked).toBe(false);
      expect(save().disabled, "the carry waits while the read naming the library is out").toBe(true);
      fireEvent.click(save());
      await settle();
      expect(page.svc.puts).toEqual([]);
      page.reread.release();
      await waitFor(() => expect(box().disabled).toBe(false));
      expect(box().checked).toBe(true);
      expect(raw().value).toBe(text);
      fireEvent.click(save());
      await screen.findByText("Saved.");
      expect(page.svc.puts).toHaveLength(1);
      expect(page.svc.puts[0]).toMatchObject({ yaml: text, libraryId: "lib-a", pictureComments: { action: "carry" } });
    } finally {
      page.opening.release();
      page.reread.release();
    }
  });

  it("a refusal of the read naming the library after the person acted goes to the route as before: the recheck while the libraries are read, then the page follows the library that is open; nothing is saved", async () => {
    const opening = gate();
    const second = gate();
    const reread = gate();
    const page = openPage({ libraries: { 1: { wait: opening.promise }, 2: { wait: second.promise } } });
    try {
      await screen.findByRole("region", { name: "Capture methods" });
      page.svc.gets_gate = reread.promise;
      await confirm({ svc: page.svc, opening });
      fireEvent.click(browserCapture());
      record();
      fireEvent.click(downloader());
      expect(reasonDialog()).not.toBeNull();
      page.svc.open = "lib-b";
      reread.release();
      expect(await screen.findByText(recheckStatus)).toBeTruthy();
      expect(reasonDialog(), "the dialog is closed").toBeNull();
      await waitFor(() => expect(page.svc.libraryReads).toBe(2));
      expect(save().disabled).toBe(true);
      second.release();
      await waitFor(() => expect(page.svc.gets.at(-1)).toBe("lib-b"));
      await screen.findByRole("button", { name: "Save changes" });
      expect(page.svc.gets).toEqual([null, "lib-a", "lib-b"]);
      expect(page.svc.libraryReads).toBe(2);
      expect(page.svc.puts).toEqual([]);
    } finally {
      opening.release();
      second.release();
      reread.release();
    }
  });

  /**
   * FR-937 (both reviews): the confirming read turns nothing off, so an input handled after the screen has judged its answer
   * and before React has rendered that judgement would run on the handlers of the render before: the rules shown before,
   * with the controls on. What an input does is computed from the rules on the page at its moment, and no save carries rules
   * read from one revision or library on the base of another.
   */
  const libB = "# Synthetic rules of the second library\nconsent:\n  requireStatus: true\naudit:\n  enabled: true\n";

  it("W1: the read naming the library answers another library's rules, nothing done; a profile ticked as the answer is handled is ticked on that library's rules, and what is saved keeps them", async () => {
    const page = await shownUnconfirmed({ id: "lib-b" });
    try {
      page.svc.open = "lib-b";
      page.svc.yaml = libB;
      fireEvent.click(screen.getByRole("button", { name: "View governance.yaml" }));
      await confirm(page);
      expect(page.svc.gets).toEqual([null, "lib-b"]);
      // What is on the page as the tick comes: the answer's rules (else the tick came before the answer was handled).
      let shown: string | undefined;
      inTheWindow("timeZone", 1, () => {
        shown = raw().value;
        fireEvent.click(profileBox("University IRB"));
      });
      page.reread.release();
      await waitFor(() => expect(between.ran).toBe(true));
      expect(shown, "lib-b's rules were on the page as the tick came").toBe(libB);
      await settle();
      expect(profileBox("University IRB").checked).toBe(true);
      expect(save().disabled).toBe(false);
      fireEvent.click(save());
      await screen.findByText("Saved.");
      expect(page.svc.puts.filter((p) => p.baseSha256 === sha(libB) && !String(p.yaml).startsWith(libB)), "no save carries other rules on lib-b's base").toEqual([]);
      expect(raw().value.startsWith(libB), "the tick was made on the rules shown at its moment").toBe(true);
      expect(page.svc.puts).toHaveLength(1);
      expect(page.svc.puts[0]).toMatchObject({ baseSha256: sha(libB), libraryId: "lib-b" });
      expect(page.svc.yaml).toContain("audit:\n  enabled: true");
      expect(page.svc.yaml).toContain("- irb");
    } finally {
      page.opening.release();
      page.reread.release();
    }
  });

  it("W2: the read naming the library answers another library's rules, nothing done; a loosening clicked as the answer is handled asks its reason on that library's rules, and the reason is saved with them only", async () => {
    const page = await shownUnconfirmed({ id: "lib-b" });
    try {
      page.svc.open = "lib-b";
      page.svc.yaml = libB;
      fireEvent.click(screen.getByRole("button", { name: "View governance.yaml" }));
      await confirm(page);
      let shown: string | undefined;
      inTheWindow("timeZone", 1, () => {
        shown = raw().value;
        fireEvent.click(browserCapture());
      });
      page.reread.release();
      await waitFor(() => expect(between.ran).toBe(true));
      expect(shown, "lib-b's rules were on the page as the click came").toBe(libB);
      await settle();
      expect(reasonDialog(), "the loosening asks for its reason").not.toBeNull();
      record();
      await waitFor(() => expect(save().disabled).toBe(false));
      fireEvent.click(save());
      await screen.findByText("Saved.");
      expect(page.svc.puts.filter((p) => p.baseSha256 === sha(libB) && !String(p.yaml).startsWith(libB)), "no save carries other rules on lib-b's base").toEqual([]);
      expect(raw().value.startsWith(libB), "the loosening was made on the rules shown at its moment").toBe(true);
      expect(page.svc.puts).toHaveLength(1);
      expect(page.svc.puts[0]).toMatchObject({ baseSha256: sha(libB), libraryId: "lib-b", reason: "Synthetic reason (Synthetic approver)" });
      expect(page.svc.yaml).toContain("audit:\n  enabled: true");
      expect(page.svc.yaml).toContain("browser_capture");
    } finally {
      page.opening.release();
      page.reread.release();
    }
  });

  it("W3: the read naming the library answers the same library's rules, changed elsewhere, nothing done; a keystroke in the editor as the answer is handled adds to those rules, and a save never undoes the change made elsewhere", async () => {
    const page = await shownUnconfirmed();
    try {
      fireEvent.click(screen.getByRole("button", { name: "View governance.yaml" }));
      await confirm(page);
      const elsewhere = base + "# synthetic change made elsewhere\n";
      page.svc.yaml = elsewhere;
      // A keystroke adds to what the editor holds at its moment.
      let shown: string | undefined;
      inTheWindow("timeZone", 1, () => {
        shown = raw().value;
        fireEvent.change(raw(), { target: { value: raw().value + "# synthetic keystroke\n" } });
      });
      page.reread.release();
      await waitFor(() => expect(between.ran).toBe(true));
      expect(shown, "the rules changed elsewhere were on the page as the keystroke came").toBe(elsewhere);
      await settle();
      expect(raw().value, "the keystroke was made on the rules shown at its moment").toBe(elsewhere + "# synthetic keystroke\n");
      if (!save().disabled) {
        fireEvent.click(save());
        await screen.findByText("Saved.");
      }
      expect(page.svc.puts.filter((p) => !String(p.yaml).includes("# synthetic change made elsewhere")), "no save undoes the change made elsewhere").toEqual([]);
      expect(page.svc.yaml).toContain("# synthetic change made elsewhere");
      expect(page.svc.puts).toEqual([{ yaml: elsewhere + "# synthetic keystroke\n", baseSha256: sha(elsewhere), libraryId: "lib-a" }]);
    } finally {
      page.opening.release();
      page.reread.release();
    }
  });

  it("W4: the person acted, and the read naming the library answers another library's rules; a click as the answer is handled leaves “The rules could not be saved.” standing, with “Save changes” off", async () => {
    const page = await shownUnconfirmed({ id: "lib-b" });
    try {
      page.svc.open = "lib-b";
      await confirm(page);
      fireEvent.change(screen.getByRole("textbox", { name: "Protocol number" }), { target: { value: "SYN-1" } });
      // The client reads the answer's library once itself; the screen's own read is the second.
      let recheckShown: boolean | undefined;
      inTheWindow("libraryId", 2, () => {
        recheckShown = screen.queryByText(recheckStatus) !== null;
        fireEvent.click(downloader());
      });
      page.reread.release();
      await waitFor(() => expect(between.ran).toBe(true));
      expect(recheckShown, "the recheck was on the page as the click came").toBe(true);
      await settle();
      expect(screen.queryByText(recheckStatus), "the recheck stands").not.toBeNull();
      expect(reasonDialog()).toBeNull();
      expect(downloader().checked).toBe(false);
      expect(save().disabled).toBe(true);
      fireEvent.click(save());
      await settle();
      expect(page.svc.puts).toEqual([]);
      expect(page.svc.gets).toEqual([null, "lib-b"]);
    } finally {
      page.opening.release();
      page.reread.release();
    }
  });

  /** M-a: the confirming read changes the status only to set the recheck. */
  const violation = { control: "audit.enabled", profile: "irb", required: true, actual: false };
  const violationLine = /audit\.enabled: IRB requires true/;

  it("“Saved.” from a save made while the read naming the library is out stays when the check made again answers", async () => {
    const page = await shownUnconfirmed();
    try {
      await confirm(page);
      await draft();
      fireEvent.click(save());
      await screen.findByText("Saved.");
      await waitFor(() => expect(page.svc.gets).toEqual([null, "lib-a", "lib-a"]));
      // The check made again answers with a violation, shown once its answer has been taken.
      page.svc.violations = [violation];
      page.reread.release();
      await screen.findByText(violationLine);
      expect(screen.queryByText("Saved."), "“Saved.” stays").not.toBeNull();
      expect(screen.queryByText(recheckStatus)).toBeNull();
    } finally {
      page.opening.release();
      page.reread.release();
    }
  });

  it("the error of a save made while the read naming the library is out stays when the check made again answers", async () => {
    const page = await shownUnconfirmed();
    try {
      await confirm(page);
      const text = await draft();
      page.svc.nextPuts.push(HttpResponse.json({ error: { code: "INTERNAL", message: "Synthetic save failure." } }, { status: 500 }));
      fireEvent.click(save());
      await screen.findByText(/Synthetic save failure/);
      await waitFor(() => expect(page.svc.gets).toEqual([null, "lib-a", "lib-a"]));
      page.svc.violations = [violation];
      page.reread.release();
      await screen.findByText(violationLine);
      expect(screen.queryByText(/Synthetic save failure/), "the save's error stays").not.toBeNull();
      expect(raw().value).toBe(text);
      expect(save().disabled).toBe(false);
    } finally {
      page.opening.release();
      page.reread.release();
    }
  });

  it("the recheck closes the reason dialog the person is typing in: focus goes to “Reload” (R641 C2, R647)", async () => {
    const page = await shownUnconfirmed({ id: "lib-b" });
    try {
      page.svc.open = "lib-b";
      await confirm(page);
      fireEvent.click(downloader());
      const reason = within(screen.getByRole("dialog", { name: "Record a reason" })).getByRole("textbox", { name: "Reason" });
      fireEvent.change(reason, { target: { value: "Synthetic reason" } });
      expect(document.activeElement).toBe(reason);
      page.reread.release();
      expect(await screen.findByText(recheckStatus)).toBeTruthy();
      expect(reasonDialog()).toBeNull();
      expect(document.activeElement, "focus is on “Reload”").toBe(screen.getByRole("button", { name: "Reload" }));
    } finally {
      page.opening.release();
      page.reread.release();
    }
  });

  /**
   * M-c: text typed in a list or legal-basis field is committed when the field is left. Typed on one revision and not yet
   * left, it never carries over to other rules: it goes when the read naming the library answers other rules, and when
   * "Reload" reads the rules again after a recheck.
   */
  const elsewhere = base + "# synthetic change made elsewhere\n";
  const others = [
    { case: "another library holding the same bytes", library: "lib-b", yaml: base },
    { case: "the same library, its rules changed elsewhere", library: "lib-a", yaml: elsewhere },
  ];

  it.each(others)("nothing else done, the read naming the library answers other rules ($case): a list and a legal basis typed and not left are reset; leaving them asks nothing and saves nothing", async ({ library, yaml }) => {
    const page = await shownUnconfirmed({ id: library });
    try {
      page.svc.open = library;
      page.svc.yaml = yaml;
      await confirm(page);
      fireEvent.change(formats(), { target: { value: "Synthetic format" } });
      fireEvent.change(socialBasis(), { target: { value: "Synthetic basis" } });
      expect(box().disabled, "the picture box waits for the read").toBe(true);
      page.reread.release();
      await waitFor(() => expect(box().disabled).toBe(false));
      expect(screen.queryByText(recheckStatus)).toBeNull();
      expect(formats().value, "the list typed on the rules before").toBe("");
      expect(socialBasis().value, "the legal basis typed on the rules before").toBe("");
      fireEvent.blur(formats());
      fireEvent.blur(socialBasis());
      expect(reasonDialog()).toBeNull();
      expect(save().disabled).toBe(true);
      fireEvent.click(save());
      await settle();
      expect(page.svc.puts).toEqual([]);
    } finally {
      page.opening.release();
      page.reread.release();
    }
  });

  it.each([
    { field: "a list", typed: "Synthetic format", input: formats },
    { field: "a legal basis", typed: "Synthetic basis", input: socialBasis },
  ])("nothing else done, the read naming the library answers another library's rules: $field typed and not left, left as the answer is handled, asks nothing and saves nothing", async ({ typed, input }) => {
    const page = await shownUnconfirmed({ id: "lib-b" });
    try {
      page.svc.open = "lib-b";
      await confirm(page);
      fireEvent.change(input(), { target: { value: typed } });
      let shown: string | undefined;
      inTheWindow("timeZone", 1, () => {
        shown = input().value;
        fireEvent.blur(input());
      });
      page.reread.release();
      await waitFor(() => expect(between.ran).toBe(true));
      expect(shown, "the field showed the rules as it was left").toBe("");
      await settle();
      expect(reasonDialog(), "leaving the field asked nothing").toBeNull();
      expect(input().value).toBe("");
      expect(box().disabled).toBe(false);
      expect(save().disabled).toBe(true);
      fireEvent.click(save());
      await settle();
      expect(page.svc.puts).toEqual([]);
    } finally {
      page.opening.release();
      page.reread.release();
    }
  });

  it.each(others)("the person acted, and the read naming the library answers other rules ($case): after “Reload” a list typed and not left shows the rules; leaving it asks nothing and saves nothing", async ({ library, yaml }) => {
    const page = await shownUnconfirmed({ id: library });
    try {
      page.svc.open = library;
      page.svc.yaml = yaml;
      await confirm(page);
      fireEvent.change(screen.getByRole("textbox", { name: "Protocol number" }), { target: { value: "SYN-1" } });
      fireEvent.change(formats(), { target: { value: "Synthetic format" } });
      page.reread.release();
      expect(await screen.findByText(recheckStatus)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Reload" }));
      await waitFor(() => expect(screen.queryByText(recheckStatus)).toBeNull());
      await waitFor(() => expect(formats().disabled).toBe(false));
      expect(formats().value).toBe("");
      fireEvent.blur(formats());
      expect(reasonDialog()).toBeNull();
      expect(save().disabled).toBe(true);
      fireEvent.click(save());
      await settle();
      expect(page.svc.puts).toEqual([]);
      expect(page.svc.gets).toEqual([null, library, library]);
    } finally {
      page.opening.release();
      page.reread.release();
    }
  });

  it("“Reload” after a recheck made by a reread with a draft: a list typed and not left shows the rules; leaving it asks nothing", async () => {
    const { svc, push } = await confirmedOnA();
    await draft();
    fireEvent.change(formats(), { target: { value: "Synthetic format" } });
    svc.yaml = elsewhere;
    push({ open: true, libraryId: "lib-a", mode: "read-only" });
    await screen.findByText("This library is open read-only here, so its rules cannot be changed.");
    push({ open: true, libraryId: "lib-a", mode: "read-write" });
    expect(await screen.findByText(recheckStatus)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(raw().value).toBe(elsewhere));
    await waitFor(() => expect(formats().disabled).toBe(false));
    expect(formats().value).toBe("");
    fireEvent.blur(formats());
    expect(reasonDialog()).toBeNull();
    expect(save().disabled).toBe(true);
  });

  it("W5: the person acted, and the read naming the library is refused as another library's; a click as the refusal is handled leaves “The rules could not be saved.” standing, with “Save changes” off, and nothing is saved", async () => {
    const opening = gate();
    const second = gate();
    const reread = gate();
    // The route's read of the libraries after the refusal is held: the page stays as the screen left it.
    const page = openPage({ libraries: { 1: { wait: opening.promise }, 2: { wait: second.promise } } });
    try {
      await screen.findByRole("region", { name: "Capture methods" });
      page.svc.gets_gate = reread.promise;
      await confirm({ svc: page.svc, opening });
      fireEvent.change(screen.getByRole("textbox", { name: "Protocol number" }), { target: { value: "SYN-1" } });
      page.svc.open = "lib-b";
      // The screen asks the route which library is open from inside its handling of the refusal.
      let recheckShown: boolean | undefined;
      whenTheLibrariesAreRead(() => {
        recheckShown = screen.queryByText(recheckStatus) !== null;
        fireEvent.click(downloader());
      });
      reread.release();
      await waitFor(() => expect(between.ran).toBe(true));
      expect(recheckShown, "the recheck was on the page as the click came").toBe(true);
      await settle();
      expect(screen.queryByText(recheckStatus), "the recheck stands").not.toBeNull();
      expect(reasonDialog()).toBeNull();
      expect(downloader().checked).toBe(false);
      expect(save().disabled).toBe(true);
      fireEvent.click(save());
      await settle();
      expect(page.svc.puts).toEqual([]);
      expect(page.svc.gets).toEqual([null, "lib-a"]);
      expect(page.svc.libraryReads).toBe(2);
    } finally {
      opening.release();
      second.release();
      reread.release();
    }
  });

  it("nothing else done, the read naming the library answers the same rules: a list and a legal basis typed and not left stay; leaving each asks its reason, and both are saved naming the library", async () => {
    const page = await shownUnconfirmed();
    try {
      await confirm(page);
      fireEvent.change(formats(), { target: { value: "Synthetic format" } });
      fireEvent.change(socialBasis(), { target: { value: "Synthetic basis" } });
      page.reread.release();
      await waitFor(() => expect(box().disabled).toBe(false));
      expect(page.svc.gets).toEqual([null, "lib-a"]);
      expect(formats().value, "the list typed on these rules").toBe("Synthetic format");
      expect(socialBasis().value, "the legal basis typed on these rules").toBe("Synthetic basis");
      fireEvent.blur(formats());
      expect(reasonDialog(), "leaving the list asks its reason").not.toBeNull();
      record("First synthetic reason");
      fireEvent.blur(socialBasis());
      expect(reasonDialog(), "leaving the legal basis asks its reason").not.toBeNull();
      record("Second synthetic reason");
      await waitFor(() => expect(save().disabled).toBe(false));
      fireEvent.click(save());
      await screen.findByText("Saved.");
      expect(page.svc.puts).toHaveLength(1);
      expect(page.svc.puts[0]).toMatchObject({ libraryId: "lib-a", reason: "First synthetic reason (Synthetic approver); Second synthetic reason (Synthetic approver)" });
      expect(String(page.svc.puts[0]!.yaml)).toContain("Synthetic format");
      expect(String(page.svc.puts[0]!.yaml)).toContain("Synthetic basis");
    } finally {
      page.opening.release();
      page.reread.release();
    }
  });

  /**
   * R641 C2, R647 (iii): when the recheck turns off the field the person is in, focus goes to "Reload", as when it closes
   * their dialog (a browser drops focus from a field turned off; jsdom leaves it there). Focus elsewhere is not taken.
   */
  const protocolNumber = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Protocol number" });

  it("the recheck turns off the field the person is typing in: focus goes to “Reload”", async () => {
    const page = await shownUnconfirmed({ id: "lib-b" });
    try {
      page.svc.open = "lib-b";
      await confirm(page);
      protocolNumber().focus();
      fireEvent.change(protocolNumber(), { target: { value: "SYN-1" } });
      expect(document.activeElement).toBe(protocolNumber());
      page.reread.release();
      expect(await screen.findByText(recheckStatus)).toBeTruthy();
      expect(protocolNumber().disabled).toBe(true);
      expect(document.activeElement, "focus is on “Reload”").toBe(screen.getByRole("button", { name: "Reload" }));
    } finally {
      page.opening.release();
      page.reread.release();
    }
  });

  it.each([
    { where: "outside the screen (a link of the Governance pages)", target: () => screen.getByRole("link", { name: "Audit log" }) },
    { where: "on a control of the screen the recheck leaves on (“View governance.yaml”)", target: () => screen.getByRole("button", { name: "View governance.yaml" }) },
  ])("the recheck does not take focus that is $where", async ({ target }) => {
    const page = await shownUnconfirmed({ id: "lib-b" });
    try {
      page.svc.open = "lib-b";
      await confirm(page);
      fireEvent.change(protocolNumber(), { target: { value: "SYN-1" } });
      target().focus();
      expect(document.activeElement).toBe(target());
      page.reread.release();
      expect(await screen.findByText(recheckStatus)).toBeTruthy();
      expect(document.activeElement, "focus stays where the person put it").toBe(target());
    } finally {
      page.opening.release();
      page.reread.release();
    }
  });

  it("no recheck: the read naming the library answers the same rules, and focus stays in the field the person is typing in", async () => {
    const page = await shownUnconfirmed();
    try {
      await confirm(page);
      protocolNumber().focus();
      fireEvent.change(protocolNumber(), { target: { value: "SYN-1" } });
      // The answer reports a violation, shown once it has been taken.
      page.svc.violations = [violation];
      page.reread.release();
      await screen.findByText(violationLine);
      expect(screen.queryByText(recheckStatus)).toBeNull();
      expect(protocolNumber().disabled).toBe(false);
      expect(document.activeElement, "focus stays in the field").toBe(protocolNumber());
    } finally {
      page.opening.release();
      page.reread.release();
    }
  });
});

/**
 * FR-839: a destruction names the library whose list it was made on. Refused because another library is open, the page
 * finds out which one with one read of the libraries and follows it, as after a refused save of the rules (C7).
 */
describe("FR-839: a destruction refused because another library is open", () => {
  it("nothing is destroyed; the list is read again, and after one read of the libraries the page follows the library that is open", async () => {
    const second = gate();
    try {
      const { svc } = openPage({ libraries: { 2: { wait: second.promise } } });
      const lists: string[] = [];
      const presses: Array<Record<string, unknown>> = [];
      const destroyed: string[] = [];
      server.use(
        http.get(url("/projects/p1/retention"), () => {
          lists.push(svc.open);
          return HttpResponse.json({ destroyAfter: "2020-01-01", timeZone: null, due: [{ sourceId: "s1", title: `Interview in ${svc.open}`, assetIds: ["a1"] }], libraryId: svc.open });
        }),
        http.post(url("/projects/p1/retention/destroy"), async ({ request }) => {
          const body = (await request.json()) as Record<string, unknown>;
          presses.push(body);
          if (typeof body.libraryId === "string" && body.libraryId !== svc.open) return closed();
          destroyed.push(svc.open);
          return HttpResponse.json({
            certificateFile: "Projects/First project/retention/destruction-2026-12-25 0930.json",
            certificate: { kind: "destruction-certificate", at: "2026-12-25T09:30:00.000Z", actor: "ana", assets: [{ assetId: "a1" }], backups: { status: "none", containing: [], deleted: [] }, notice: "Done." },
          });
        }),
      );
      await waitFor(() => expect(box().disabled).toBe(false));
      await screen.findByText("Interview in lib-a");
      const projectReads = svc.projectReads;
      const listsBefore = lists.length;
      svc.open = "lib-b";
      fireEvent.click(screen.getByRole("button", { name: "Destroy raw data" }));
      const dialog = within(screen.getByRole("dialog", { name: "Destroy raw data" }));
      fireEvent.change(dialog.getByRole("textbox", { name: /Type destroy to confirm/ }), { target: { value: "destroy" } });
      fireEvent.click(dialog.getByRole("button", { name: "Destroy permanently" }));
      await waitFor(() => expect(presses).toHaveLength(1));
      await settle();
      expect(destroyed).toEqual([]);
      expect(presses).toEqual([{ assetIds: ["a1"], confirm: true, libraryId: "lib-a" }]);
      expect(screen.getByRole("alert").textContent).toBe(closedText);
      expect(lists.slice(listsBefore)).toEqual(["lib-b"]);
      expect(svc.libraryReads).toBe(2);
      expect(svc.gets).not.toContain("lib-b");
      second.release();
      await waitFor(() => expect(svc.gets.at(-1)).toBe("lib-b"));
      await screen.findByRole("button", { name: "Save changes" });
      await screen.findByText("Interview in lib-b");
      await settle();
      expect(screen.queryByText(closedText)).toBeNull();
      expect(svc.projectReads).toBe(projectReads + 1);
      expect(svc.libraryReads).toBe(2);
      expect(presses).toHaveLength(1);
      expect(destroyed).toEqual([]);
    } finally {
      second.release();
    }
  });
});

/**
 * FR-1013: the page's other requests name the library its rules were read from. Several refused together because another
 * library is open are answered by one read of the libraries, and the page then follows the library that is open.
 */
describe("FR-1013: other requests of the page refused because another library is open", () => {
  it("“Back up now” and “Save time zone” refused together make one read of the libraries; then the page follows the open library", async () => {
    const second = gate();
    const { svc } = openPage({ libraries: { 2: { wait: second.promise } } });
    const sent: Array<Record<string, unknown> | null> = [];
    const changed: string[] = [];
    const change = (what: string, answer: Record<string, unknown>) => async ({ request }: { request: Request }) => {
      const text = await request.text();
      const body = text ? (JSON.parse(text) as Record<string, unknown>) : null;
      sent.push(body);
      if (typeof body?.libraryId === "string" && body.libraryId !== svc.open) return closed();
      changed.push(`${what} in ${svc.open}`);
      return HttpResponse.json(answer);
    };
    server.use(
      http.put(url("/projects/p1/time-zone"), change("zone", { timeZone: "Europe/Berlin" })),
      http.post(url("/projects/p1/backups"), change("backup", { backup: { file: "First.zip", sha256: "b".repeat(64), bytes: 10, pruned: [], warnings: [] } })),
    );
    try {
      await waitFor(() => expect(box().disabled).toBe(false));
      const zone = () => screen.getByLabelText("The project's time zone (protocol and retention dates)") as HTMLInputElement;
      await waitFor(() => expect(zone()).toBeTruthy());
      const projectReads = svc.projectReads;
      svc.open = "lib-b";
      fireEvent.change(zone(), { target: { value: "Europe/Berlin" } });
      fireEvent.click(screen.getByRole("button", { name: "Back up now" }));
      fireEvent.click(screen.getByRole("button", { name: "Save time zone" }));
      await waitFor(() => expect(sent).toHaveLength(2));
      await waitFor(() => expect(screen.getAllByRole("alert").map((a) => a.textContent)).toEqual([closedText, closedText]));
      await settle();
      expect(changed).toEqual([]);
      expect(sent).toEqual(expect.arrayContaining([{ libraryId: "lib-a" }, { timeZone: "Europe/Berlin", libraryId: "lib-a" }]));
      expect(svc.libraryReads).toBe(2);
      expect(zone().value).toBe("Europe/Berlin");
      second.release();
      await waitFor(() => expect(svc.gets.at(-1)).toBe("lib-b"));
      await screen.findByRole("button", { name: "Save changes" });
      await waitFor(() => expect(zone().value).toBe(""));
      await settle();
      expect(screen.queryByText(closedText)).toBeNull();
      expect(svc.libraryReads).toBe(2);
      expect(svc.projectReads).toBe(projectReads + 1);
      expect(sent).toHaveLength(2);
      expect(changed).toEqual([]);
    } finally {
      second.release();
    }
  });
});
