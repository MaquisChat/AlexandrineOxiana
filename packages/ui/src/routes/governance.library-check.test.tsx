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

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

interface Options {
  /** The library the service has open. */
  open?: string;
  /** Each read of the libraries, by its number (1: the opening read): wait for a gate, and answer a library (null: none open). */
  libraries?: Record<number, { wait?: Promise<void>; id?: string | null }>;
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
    projectReads: 0,
    /** The library each rules read named (null: none). */
    gets: [] as Array<string | null>,
    puts: [] as Array<Record<string, unknown>>,
    gets_gate: undefined as Promise<void> | undefined,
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
      const step = o.libraries?.[n];
      if (step?.wait) await step.wait;
      const id = step && "id" in step ? step.id : svc.open;
      return HttpResponse.json({ libraries: [], ...(id ? { current: { libraryId: id, name: "Synthetic library", mode: "read-write" } } : {}) });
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
      const n = svc.gets.length;
      if (svc.gets_gate) await svc.gets_gate;
      const reply = !o.older && named !== null && named !== svc.open ? closed() : answer({ yaml: svc.yaml, sha256: sha(svc.yaml) });
      o.afterGet?.(n);
      return reply;
    }),
    http.put(url("/projects/p1/governance"), async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      svc.puts.push(body);
      const next = svc.nextPuts.shift();
      if (next) return next;
      if (!o.older && typeof body.libraryId === "string" && body.libraryId !== svc.open) return closed();
      svc.yaml = String(body.yaml);
      svc.approved = body.pictureComments !== undefined;
      return answer({ sha256: sha(svc.yaml), loosened: [] });
    }),
  );
  const client = createClient(BASE, TOKEN);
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
