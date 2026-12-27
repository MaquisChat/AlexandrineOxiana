/**
 * FR-756 (R584, R586, R597): the governance screens' first reads, given up after the time limit when they never settle
 * (neither answered nor failed): the screen's own alert says "The library service did not answer in time." with
 * "Try again", which reads again (the loading words meanwhile) and focus is not lost; a read that FAILS shows what it
 * showed before. The limit is passed small (`firstReadMs`), as FR-750's screens' tests do.
 */
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import { createClient } from "../api/client";
import { GovernanceRoutes } from "../routes/governance";
import { useLocation } from "../navigation";
import { BASE, TOKEN, makeApi, server, url, useMsw } from "../test/msw-governance";
import { holdRouteLimit } from "../test/pageLimits";
import { asksInTurn, hang, REFUSED_READ } from "../test/service";
import { AuditLog } from "./AuditLog";
import { Fieldwork } from "./Fieldwork";
import { GovernanceSettings } from "./GovernanceSettings";

useMsw();
afterEach(() => window.history.replaceState(null, "", "/"));

const PID = "0190f0f0-0000-7000-8000-000000000001";
const P = (path: string) => url(`/projects/${PID}${path}`);
const NO_ANSWER = "The library service did not answer in time.";
const UNREACHABLE = "The library service could not be reached.";
const LIMIT = 300;
const tryAgain = () => screen.queryByRole("button", { name: "Try again" });
const alerts = () => screen.queryAllByRole("alert").map((a) => a.textContent);
const PAGE_ONE = { events: [{ seq: 1, at: "2026-10-01T08:00:00.000Z", actor: "Ana", action: "source.add", decision: { result: "allow" } }], total: 1 };

/** A GET that hangs (never settles) until `answer` is set; then answers with `body`. Counts its requests. */
function held(path: string, body: unknown) {
  const h = { answer: false, count: 0 };
  const gate = hang();
  server.use(
    http.get(path, async () => {
      h.count++;
      if (!h.answer) await gate;
      return HttpResponse.json(body as never);
    }),
  );
  return h;
}

describe("FR-756: Governance (the project's rules)", () => {
  const side = () =>
    server.use(
      http.get(P("/protocol/documents"), () => HttpResponse.json({ documents: [] })),
      http.get(P("/retention"), () => HttpResponse.json({ destroyAfter: null, due: [] })),
    );

  it("a read of the rules that never settles is given up at the limit: the alert and “Try again”; pressed, it reads again, the loading words meanwhile, and focus is not lost", async () => {
    side();
    const h = held(P("/governance"), { yaml: "profiles: []\n", sha256: "a".repeat(64), violations: [] });
    render(<GovernanceSettings api={makeApi()} projectId={PID} firstReadMs={LIMIT} />);
    expect(screen.getByText("Loading the project's rules…")).toBeTruthy();
    await screen.findByRole("button", { name: "Try again" }, { timeout: 5000 });
    expect(alerts()).toEqual([NO_ANSWER]);
    expect(screen.queryByText("Loading the project's rules…")).toBeNull();
    // A second hang: the loading words while it is out, then the alert again.
    await userEvent.setup().click(tryAgain()!);
    expect(screen.getByText("Loading the project's rules…")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1, name: "Governance" }));
    await screen.findByRole("button", { name: "Try again" }, { timeout: 5000 });
    h.answer = true;
    await userEvent.setup().click(tryAgain()!);
    await screen.findByRole("button", { name: "Save changes" });
    expect(tryAgain()).toBeNull();
    expect(alerts()).toEqual([]);
    expect(h.count).toBe(3);
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1, name: "Governance" }));
  });

  it("a read of the rules that FAILS says what it said before, now with “Try again”", async () => {
    side();
    let fail = true;
    server.use(http.get(P("/governance"), () => (fail ? HttpResponse.error() : HttpResponse.json({ yaml: "", sha256: "a".repeat(64), violations: [] }))));
    render(<GovernanceSettings api={makeApi()} projectId={PID} firstReadMs={LIMIT} />);
    await screen.findByRole("button", { name: "Try again" });
    expect(alerts()).toEqual([UNREACHABLE]);
    fail = false;
    await userEvent.setup().click(tryAgain()!);
    await screen.findByRole("button", { name: "Save changes" });
  });

  it("a read of the rules refused with an answer says its sentence as before, with no “Try again”", async () => {
    server.use(http.get(P("/governance"), () => HttpResponse.json({ error: { code: "INTERNAL", message: "The rules could not be read." } }, { status: 500 })));
    render(<GovernanceSettings api={makeApi()} projectId={PID} firstReadMs={LIMIT} />);
    await screen.findByText("The rules could not be read.");
    expect(tryAgain()).toBeNull();
  });
});

describe("FR-756: the audit log", () => {
  const PAGE = { events: [{ seq: 1, at: "2026-10-01T08:00:00.000Z", actor: "Ana", action: "source.add", decision: { result: "allow" } }], total: 1 };

  it("a read of the log that never settles is given up at the limit: the alert and “Try again”; pressed, the log is shown and focus is not lost", async () => {
    server.use(http.get(P("/attention"), () => HttpResponse.json({ marks: [] })));
    const h = held(P("/audit"), PAGE);
    render(<AuditLog api={makeApi()} projectId={PID} firstReadMs={LIMIT} />);
    await screen.findByRole("button", { name: "Try again" }, { timeout: 5000 });
    expect(alerts()).toEqual([NO_ANSWER]);
    expect(screen.queryByRole("table", { name: "Audit events" })).toBeNull();
    h.answer = true;
    await userEvent.setup().click(tryAgain()!);
    await screen.findByRole("table", { name: "Audit events" });
    expect(tryAgain()).toBeNull();
    expect(alerts()).toEqual([]);
    expect(h.count).toBe(2);
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1, name: "Audit log" }));
  });

  // FR-756's remainder (R601 b): the log had no loading words; "Reading the audit log…" is ruled, polite as the others'.
  it("says “Reading the audit log…” (polite) while its page is read and after “Try again”, never beside the alert or the log", async () => {
    server.use(http.get(P("/attention"), () => HttpResponse.json({ marks: [] })));
    const h = held(P("/audit"), PAGE);
    render(<AuditLog api={makeApi()} projectId={PID} firstReadMs={LIMIT} />);
    const words = () => screen.queryByText("Reading the audit log…");
    expect(words()?.getAttribute("role")).toBe("status");
    await screen.findByRole("button", { name: "Try again" }, { timeout: 5000 });
    expect(words()).toBeNull();
    await userEvent.setup().click(tryAgain()!);
    expect(words()?.getAttribute("role")).toBe("status");
    await screen.findByRole("button", { name: "Try again" }, { timeout: 5000 });
    h.answer = true;
    await userEvent.setup().click(tryAgain()!);
    await screen.findByRole("table", { name: "Audit events" });
    expect(words()).toBeNull();
  });

  it("a read of the log that FAILS says what it said before, now with “Try again”", async () => {
    server.use(
      http.get(P("/attention"), () => HttpResponse.json({ marks: [] })),
      http.get(P("/audit"), () => HttpResponse.error()),
    );
    render(<AuditLog api={makeApi()} projectId={PID} firstReadMs={LIMIT} />);
    await screen.findByRole("button", { name: "Try again" });
    expect(alerts()).toEqual([UNREACHABLE]);
  });
});

describe("FR-756: fieldwork", () => {
  it("a read of the records that never settles is given up at the limit: the alert and “Try again”; pressed, it reads again, the loading words meanwhile, and the records are shown", async () => {
    const h = held(P("/participants"), { participants: [], complete: true });
    server.use(
      http.get(P("/sessions"), () => HttpResponse.json({ sessions: [], complete: true })),
      http.get(P("/consents"), () => HttpResponse.json({ consents: [], complete: true })),
    );
    render(<Fieldwork api={makeApi()} projectId={PID} firstReadMs={LIMIT} />);
    expect(screen.getByText("Loading…")).toBeTruthy();
    await screen.findByRole("button", { name: "Try again" }, { timeout: 5000 });
    expect(alerts()).toEqual([NO_ANSWER]);
    h.answer = true;
    await userEvent.setup().click(tryAgain()!);
    await screen.findByRole("heading", { level: 2, name: "Participants" });
    expect(tryAgain()).toBeNull();
    expect(h.count).toBe(2);
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1, name: "Fieldwork" }));
  });

  it("a read of the records that FAILS says what it said before, now with “Try again”", async () => {
    server.use(
      http.get(P("/participants"), () => HttpResponse.error()),
      http.get(P("/sessions"), () => HttpResponse.json({ sessions: [], complete: true })),
      http.get(P("/consents"), () => HttpResponse.json({ consents: [], complete: true })),
    );
    render(<Fieldwork api={makeApi()} projectId={PID} firstReadMs={LIMIT} />);
    await screen.findByRole("button", { name: "Try again" });
    expect(alerts()).toEqual([UNREACHABLE]);
  });
});

describe("FR-756: the governance screens' list of projects", () => {
  function Host() {
    return <GovernanceRoutes client={createClient(BASE, TOKEN)} loc={useLocation()} firstReadMs={LIMIT} />;
  }

  it("a list that never settles is given up at the limit: the alert and “Try again” (not “not in this library”); pressed, the project's screen is shown", async () => {
    const h = held(url("/projects"), { projects: [{ id: "p1", name: "Coastal kinship" }] });
    server.use(
      http.get(url("/projects/p1/audit"), () => HttpResponse.json({ events: [], total: 0 })),
      http.get(url("/projects/p1/attention"), () => HttpResponse.json({ marks: [] })),
    );
    window.history.replaceState(null, "", "/audit");
    render(<Host />);
    expect(screen.getByText("Choose a project first.")).toBeTruthy();
    await screen.findByRole("button", { name: "Try again" }, { timeout: 5000 });
    expect(alerts()).toEqual([NO_ANSWER]);
    h.answer = true;
    await userEvent.setup().click(tryAgain()!);
    await screen.findByRole("heading", { level: 1, name: "Audit log" });
    await waitFor(() => expect((screen.getByRole("combobox", { name: "Project" }) as HTMLSelectElement).value).toBe("p1"));
    expect(tryAgain()).toBeNull();
    expect(alerts()).toEqual([]);
    expect(h.count).toBe(2);
    expect(document.activeElement?.isConnected && document.activeElement !== document.body).toBe(true);
  });

  it("a list given up at the limit leaves the project named in the address shown, never “not in this library”", async () => {
    held(url("/projects"), { projects: [] });
    server.use(
      http.get(url("/projects/p1/audit"), () => HttpResponse.json({ events: [], total: 0 })),
      http.get(url("/projects/p1/attention"), () => HttpResponse.json({ marks: [] })),
    );
    window.history.replaceState(null, "", "/audit?project=p1");
    render(<Host />);
    await screen.findByRole("button", { name: "Try again" }, { timeout: 5000 });
    expect(alerts()).toEqual([NO_ANSWER]);
    expect(screen.getByRole("heading", { level: 1, name: "Audit log" })).toBeTruthy();
    expect(screen.queryByText("Choose a project first.")).toBeNull();
  });

  it("a list that FAILS says what it said before, now with “Try again”", async () => {
    server.use(http.get(url("/projects"), () => HttpResponse.error()));
    window.history.replaceState(null, "", "/audit");
    render(<Host />);
    await screen.findByRole("button", { name: "Try again" });
    expect(alerts()).toEqual([UNREACHABLE]);
    expect(screen.getByText("Choose a project first.")).toBeTruthy();
  });
});

describe("FR-756, R605 M1: the governance route never says the project is not in the library of a list it did not read", () => {
  function Host() {
    return <GovernanceRoutes client={createClient(BASE, TOKEN)} loc={useLocation()} firstReadMs={LIMIT} />;
  }
  const NOT_IN = /not in this library/;
  const screenReads = () =>
    server.use(
      http.get(url("/projects/p1/audit"), () => HttpResponse.json({ events: [], total: 0 })),
      http.get(url("/projects/p1/attention"), () => HttpResponse.json({ marks: [] })),
    );
  /** The list's asks in turn: "fail" (no answer), "hold" (never settles), or the list. */
  function list(asks: Array<"fail" | "hold" | "answer">) {
    let n = 0;
    const gate = hang();
    server.use(
      http.get(url("/projects"), async () => {
        const what = asks[Math.min(n++, asks.length - 1)];
        if (what === "fail") return HttpResponse.error();
        if (what === "hold") await gate;
        return HttpResponse.json({ projects: [{ id: "p1", name: "Coastal kinship" }] });
      }),
    );
    return () => n;
  }

  it("a list that failed, then was given up on “Try again”: never “not in this library”, and the project's screen stays", async () => {
    screenReads();
    const asks = list(["fail", "hold"]);
    window.history.replaceState(null, "", "/audit?project=p1");
    render(<Host />);
    await screen.findByRole("button", { name: "Try again" });
    expect(alerts()).toEqual([UNREACHABLE]);
    expect(screen.queryByText(NOT_IN)).toBeNull();
    await userEvent.setup().click(tryAgain()!);
    await screen.findByRole("button", { name: "Try again" }, { timeout: 5000 });
    expect(asks()).toBe(2);
    expect(alerts()).toEqual([NO_ANSWER]);
    expect(screen.queryByText(NOT_IN)).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Audit log" })).toBeTruthy();
  });

  it("a list given up, then failed on “Try again”: never “not in this library”, and the project's screen stays", async () => {
    screenReads();
    const asks = list(["hold", "fail"]);
    window.history.replaceState(null, "", "/audit?project=p1");
    render(<Host />);
    await screen.findByRole("button", { name: "Try again" }, { timeout: 5000 });
    expect(alerts()).toEqual([NO_ANSWER]);
    await userEvent.setup().click(tryAgain()!);
    await waitFor(() => expect(alerts()).toEqual([UNREACHABLE]));
    expect(asks()).toBe(2);
    expect(screen.queryByText(NOT_IN)).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Audit log" })).toBeTruthy();
    expect(screen.queryByText("Choose a project first.")).toBeNull();
  });
});

describe("FR-756, R605 I2: one sentence and one “Try again” for the page — the route's list and the screen's own reads together", () => {
  function Host() {
    return <GovernanceRoutes client={createClient(BASE, TOKEN)} loc={useLocation()} firstReadMs={LIMIT} />;
  }
  const RULES = { yaml: "profiles: []\n", sha256: "a".repeat(64), violations: [] };
  const LOG = { events: [{ seq: 1, at: "2026-10-01T08:00:00.000Z", actor: "Ana", action: "source.add", decision: { result: "allow" } }], total: 1 };
  /** The route's side reads (the stream never opens; the library's mode is read-write). */
  const routeSide = () =>
    server.use(
      http.get(url("/events"), async () => {
        await hang();
        return new HttpResponse(null);
      }),
      http.get(url("/libraries"), () => HttpResponse.json({ libraries: [], current: { libraryId: "l1", name: "Lib", mode: "read-write" } })),
    );
  /** A GET whose asks are counted: "fail" (no answer), "hold" (never settles) or the body, as `now()` says at each ask. */
  function asked(path: string, body: unknown, now: () => "fail" | "hold" | "answer") {
    const h = { count: 0 };
    const gate = hang();
    server.use(
      http.get(path, async () => {
        h.count++;
        const what = now();
        if (what === "fail") return HttpResponse.error();
        if (what === "hold") await gate;
        return HttpResponse.json(body as never);
      }),
    );
    return h;
  }
  const LIST = { projects: [{ id: "p1", name: "Coastal kinship" }] };
  const SCREENS = [
    {
      path: "/governance",
      read: "/projects/p1/governance",
      body: RULES,
      side: () =>
        server.use(
          http.get(url("/projects/p1/protocol/documents"), () => HttpResponse.json({ documents: [] })),
          http.get(url("/projects/p1/retention"), () => HttpResponse.json({ destroyAfter: null, due: [] })),
        ),
      shown: () => screen.findByRole("button", { name: "Save changes" }),
    },
    {
      path: "/audit",
      read: "/projects/p1/audit",
      body: LOG,
      side: () => server.use(http.get(url("/projects/p1/attention"), () => HttpResponse.json({ marks: [] }))),
      shown: () => screen.findByRole("table", { name: "Audit events" }),
    },
    {
      path: "/fieldwork",
      read: "/projects/p1/participants",
      body: { participants: [], complete: true },
      side: () =>
        server.use(
          http.get(url("/projects/p1/sessions"), () => HttpResponse.json({ sessions: [], complete: true })),
          http.get(url("/projects/p1/consents"), () => HttpResponse.json({ consents: [], complete: true })),
        ),
      shown: () => screen.findByRole("heading", { level: 2, name: "Participants" }),
    },
  ];

  it.each(SCREENS)("on $path: the list given up at the limit and the screen's read failed with no answer say “could not be reached” alone, with one “Try again”, which reads both again", async (s) => {
    routeSide();
    s.side();
    let mode: "fail" | "hold" | "answer" = "hold";
    const list = asked(url("/projects"), LIST, () => (mode === "answer" ? "answer" : "hold"));
    const own = asked(url(s.read), s.body, () => (mode === "answer" ? "answer" : "fail"));
    window.history.replaceState(null, "", `${s.path}?project=p1`);
    render(<Host />);
    await waitFor(() => expect(own.count).toBe(1));
    // Past the list's limit: it is given up after the screen's read failed.
    await new Promise((r) => setTimeout(r, LIMIT + 300));
    expect(alerts()).toEqual([UNREACHABLE]);
    expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
    mode = "answer";
    await userEvent.setup().click(tryAgain()!);
    await s.shown();
    await waitFor(() => expect(alerts()).toEqual([]));
    expect(tryAgain()).toBeNull();
    expect(list.count).toBe(2);
    expect(own.count).toBe(2);
    expect(document.activeElement?.isConnected && document.activeElement !== document.body).toBe(true);
  });

  // R617 N2: the screen said "could not be reached"; the list then given up leaves the page's sentence the same, so the
  // screen's alert stays the one that says it (the same element), never taken away and put again by the route.
  it.each(SCREENS)("on $path: the screen's read failed, then the list given up: the sentence is announced once — the same alert element, one alert put on the page", async (s) => {
    routeSide();
    s.side();
    asked(url("/projects"), LIST, () => "hold");
    const own = asked(url(s.read), s.body, () => "fail");
    // Each element that became an alert: put on the page as one, or an element already there turned into one.
    const put: Element[] = [];
    const watch = new MutationObserver((records) => {
      for (const r of records) {
        if (r.type === "attributes" && r.target instanceof Element && r.target.getAttribute("role") === "alert") put.push(r.target);
        for (const n of r.addedNodes) if (n instanceof Element) put.push(...[n, ...n.querySelectorAll("*")].filter((e) => e.getAttribute("role") === "alert"));
      }
    });
    watch.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["role"] });
    try {
      window.history.replaceState(null, "", `${s.path}?project=p1`);
      render(<Host />);
      await waitFor(() => expect(alerts()).toEqual([UNREACHABLE]));
      expect(own.count).toBe(1);
      const first = screen.getByRole("alert");
      await new Promise((r) => setTimeout(r, LIMIT + 300));
      expect(alerts()).toEqual([UNREACHABLE]);
      expect(screen.getByRole("alert")).toBe(first);
      expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
      expect(put).toHaveLength(1);
      expect(put[0]).toBe(first);
    } finally {
      watch.disconnect();
    }
  });

  it("the list failed, then the screen's read failed with the same words: the route's alert stays the one that says it", async () => {
    routeSide();
    SCREENS[1]!.side();
    let screenAsks = 0;
    const gate = hang();
    let letScreenFail!: () => void;
    const screenMayFail = new Promise<void>((r) => (letScreenFail = r));
    asked(url("/projects"), LIST, () => "fail");
    server.use(
      http.get(url("/projects/p1/audit"), async () => {
        screenAsks++;
        await Promise.race([screenMayFail, gate]);
        return HttpResponse.error();
      }),
    );
    window.history.replaceState(null, "", "/audit?project=p1");
    render(<Host />);
    await waitFor(() => expect(alerts()).toEqual([UNREACHABLE]));
    const first = screen.getByRole("alert");
    letScreenFail();
    await waitFor(() => expect(screenAsks).toBe(1));
    await new Promise((r) => setTimeout(r, 100));
    expect(alerts()).toEqual([UNREACHABLE]);
    expect(screen.getByRole("alert")).toBe(first);
    expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
  });

  it("the mirror: the list failed with no answer and the screen's read given up at the limit say “could not be reached” alone, with one “Try again”, which reads both again", async () => {
    routeSide();
    SCREENS[1]!.side();
    let answer = false;
    const list = asked(url("/projects"), LIST, () => (answer ? "answer" : "fail"));
    const own = asked(url("/projects/p1/audit"), LOG, () => (answer ? "answer" : "hold"));
    window.history.replaceState(null, "", "/audit?project=p1");
    render(<Host />);
    await waitFor(() => expect(own.count).toBe(1));
    await new Promise((r) => setTimeout(r, LIMIT + 300));
    expect(alerts()).toEqual([UNREACHABLE]);
    expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
    answer = true;
    await userEvent.setup().click(tryAgain()!);
    await screen.findByRole("table", { name: "Audit events" });
    await waitFor(() => expect(alerts()).toEqual([]));
    expect(list.count).toBe(2);
    expect(own.count).toBe(2);
  });

  it("both given up at the limit say “did not answer in time” alone, with one “Try again”", async () => {
    routeSide();
    SCREENS[2]!.side();
    asked(url("/projects"), LIST, () => "hold");
    asked(url("/projects/p1/participants"), { participants: [], complete: true }, () => "hold");
    window.history.replaceState(null, "", "/fieldwork?project=p1");
    render(<Host />);
    await new Promise((r) => setTimeout(r, LIMIT + 400));
    expect(alerts()).toEqual([NO_ANSWER]);
    expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
  });

  it("the screen's read failed while the list is still out: the screen's alert alone; its “Try again” reads the list still out again too", async () => {
    routeSide();
    SCREENS[1]!.side();
    let answer = false;
    const list = asked(url("/projects"), LIST, () => (answer ? "answer" : "hold"));
    const own = asked(url("/projects/p1/audit"), LOG, () => (answer ? "answer" : "fail"));
    window.history.replaceState(null, "", "/audit?project=p1");
    // A long limit for the list: it is still out when "Try again" is pressed.
    render(<GovernanceRoutes client={createClient(BASE, TOKEN)} loc={{ pathname: "/audit", search: "?project=p1" }} firstReadMs={10_000} />);
    await screen.findByRole("button", { name: "Try again" });
    expect(alerts()).toEqual([UNREACHABLE]);
    answer = true;
    await userEvent.setup().click(tryAgain()!);
    await screen.findByRole("table", { name: "Audit events" });
    await waitFor(() => expect(list.count).toBe(2));
    expect(own.count).toBe(2);
    await waitFor(() => expect(alerts()).toEqual([]));
  });

  // R1088: the rules' read refused by a closed library naming no other one offers "Try again" as an unanswered read does.
  const LOAD_FAILED = "The rules could not be loaded.";
  /** The rules' read: refused by a closed library (naming no other) until `answer()`, then answered. Counts its asks. */
  function rulesRefused(answer: () => boolean) {
    const h = { count: 0 };
    server.use(
      http.get(url("/projects/p1/governance"), () => {
        h.count++;
        return answer()
          ? HttpResponse.json(RULES)
          : HttpResponse.json({ error: { code: "LIBRARY_CLOSED", message: "That library has been closed, so nothing was changed." } }, { status: 409 });
      }),
    );
    return h;
  }

  it("on /governance: the list given up at the limit and the rules' read refused by a closed library say the list's sentence alone, with one “Try again”, which reads both again (R1088)", async () => {
    routeSide();
    SCREENS[0]!.side();
    let answer = false;
    const list = asked(url("/projects"), LIST, () => (answer ? "answer" : "hold"));
    const own = rulesRefused(() => answer);
    window.history.replaceState(null, "", "/governance?project=p1");
    render(<Host />);
    await waitFor(() => expect(own.count).toBe(1));
    await new Promise((r) => setTimeout(r, LIMIT + 300));
    expect(alerts()).toEqual([NO_ANSWER]);
    expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
    answer = true;
    await userEvent.setup().click(tryAgain()!);
    await SCREENS[0]!.shown();
    await waitFor(() => expect(alerts()).toEqual([]));
    expect(tryAgain()).toBeNull();
    expect(list.count).toBe(2);
    expect(own.count).toBe(2);
  });

  it("on /governance: the rules' read refused by a closed library while the list is still out: the screen's sentence alone, with one “Try again”, which reads the list still out again too (R1088)", async () => {
    routeSide();
    SCREENS[0]!.side();
    let answer = false;
    const list = asked(url("/projects"), LIST, () => (answer ? "answer" : "hold"));
    const own = rulesRefused(() => answer);
    // A long limit for the list: it is still out when "Try again" is pressed.
    render(<GovernanceRoutes client={createClient(BASE, TOKEN)} loc={{ pathname: "/governance", search: "?project=p1" }} firstReadMs={10_000} />);
    await screen.findByRole("button", { name: "Try again" });
    expect(alerts()).toEqual([LOAD_FAILED]);
    expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
    answer = true;
    await userEvent.setup().click(tryAgain()!);
    await SCREENS[0]!.shown();
    await waitFor(() => expect(list.count).toBe(2));
    expect(own.count).toBe(2);
    await waitFor(() => expect(alerts()).toEqual([]));
  });

  it("on /governance: focus on the screen's “Try again” after the rules' read was refused by a closed library, then the list given up: focus goes to the page's “Try again”, never to the page's body (R1088, R641 C2, R647 iii)", async () => {
    routeSide();
    SCREENS[0]!.side();
    asked(url("/projects"), LIST, () => "hold");
    rulesRefused(() => false);
    // The list is given up a little later than the limit elsewhere here, so the refusal is surely shown first.
    render(<GovernanceRoutes client={createClient(BASE, TOKEN)} loc={{ pathname: "/governance", search: "?project=p1" }} firstReadMs={1500} />);
    await screen.findByRole("button", { name: "Try again" });
    expect(alerts()).toEqual([LOAD_FAILED]);
    tryAgain()!.focus();
    expect(document.activeElement).toBe(tryAgain());
    await waitFor(() => expect(alerts()).toEqual([NO_ANSWER]), { timeout: 5000 });
    expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
    expect(document.activeElement).toBe(tryAgain());
  });

  it.each(SCREENS)("on $path: focus on the screen's “Try again” after its read was given up, then the list fails with no answer: focus goes to the page's “Try again” (FR-923)", async (s) => {
    routeSide();
    s.side();
    holdRouteLimit(LIMIT);
    let failList!: () => void;
    const listMayFail = new Promise<void>((r) => (failList = r));
    server.use(
      http.get(url("/projects"), async () => {
        await listMayFail;
        return HttpResponse.error();
      }),
    );
    asked(url(s.read), s.body, () => "hold");
    render(<GovernanceRoutes client={createClient(BASE, TOKEN)} loc={{ pathname: s.path, search: "?project=p1" }} firstReadMs={LIMIT} />);
    await screen.findByRole("button", { name: "Try again" }, { timeout: 5000 });
    expect(alerts()).toEqual([NO_ANSWER]);
    const screensOwn = tryAgain()!;
    expect(screensOwn.closest("main")).not.toBeNull();
    screensOwn.focus();
    failList();
    await waitFor(() => expect(alerts()).toEqual([UNREACHABLE]));
    expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
    expect(tryAgain()).not.toBe(screensOwn);
    expect(tryAgain()!.closest("main")).toBeNull();
    expect(document.activeElement).toBe(tryAgain());
  });

  it("on /fieldwork with its records shown: the read after an unlock given up and its “Try again” focused, then the list fails with no answer: focus goes to the page's “Try again” (FR-923)", async () => {
    let push: ((state: Record<string, unknown>) => void) | undefined;
    server.use(
      http.get(url("/events"), () => {
        const events = new ReadableStream<Uint8Array>({
          start(controller) {
            push = (state) => controller.enqueue(new TextEncoder().encode(`event: library.state\ndata: ${JSON.stringify(state)}\n\n`));
          },
        });
        return new HttpResponse(events, { headers: { "content-type": "text/event-stream" } });
      }),
      http.get(url("/libraries"), () => HttpResponse.json({ libraries: [], current: { libraryId: "l1", name: "Lib", mode: "read-write" } })),
    );
    const s = SCREENS.find((x) => x.path === "/fieldwork")!;
    s.side();
    let unlocked = false;
    let failing = false;
    server.use(http.get(url("/projects"), () => (failing ? HttpResponse.error() : HttpResponse.json({ projects: [{ id: "p1", name: "Coastal kinship", encrypted: true, unlocked }] }))));
    const own = asked(url(s.read), s.body, () => (unlocked ? "hold" : "answer"));
    render(<GovernanceRoutes client={createClient(BASE, TOKEN)} loc={{ pathname: s.path, search: "?project=p1" }} firstReadMs={LIMIT} />);
    await s.shown();
    await screen.findByRole("option", { name: /locked/ });
    await waitFor(() => expect(push).toBeDefined());
    const state = { open: true, libraryId: "l1", mode: "read-write" };
    // The stream's first state is the one the opening reads hold; the next says that something changed: the unlock.
    push!(state);
    const before = own.count;
    unlocked = true;
    push!(state);
    await waitFor(() => expect(own.count).toBeGreaterThan(before));
    await screen.findByRole("button", { name: "Try again" }, { timeout: 5000 });
    expect(alerts()).toContain(NO_ANSWER);
    expect(screen.getByRole("heading", { level: 2, name: "Participants" })).toBeTruthy();
    tryAgain()!.focus();
    failing = true;
    push!(state);
    await waitFor(() => expect(alerts()).toContain(UNREACHABLE));
    expect(alerts()).not.toContain(NO_ANSWER);
    expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
    expect(tryAgain()!.closest("main")).toBeNull();
    expect(document.activeElement).toBe(tryAgain());
  });

  // FR-919 (the owner's decision, R1096): the rules' read refused as another library's, and the route's one read of the
  // libraries then finding the same library open: "Try again" is offered as after a plain refusal (R1094).
  it("on /governance: the rules' read refused as another library's and the route's read finding the same library: the screen's sentence alone with one “Try again”; focused, then the list given up: the page's sentence alone, focus on the page's “Try again”, which reads both again (FR-919, R605 I2, R641 C2)", async () => {
    SCREENS[0]!.side();
    // The stream says nothing until the test pushes a state.
    let push: ((state: Record<string, unknown>) => void) | undefined;
    server.use(
      http.get(url("/events"), () => {
        const events = new ReadableStream<Uint8Array>({
          start(controller) {
            push = (state) => controller.enqueue(new TextEncoder().encode(`event: library.state\ndata: ${JSON.stringify(state)}\n\n`));
          },
        });
        return new HttpResponse(events, { headers: { "content-type": "text/event-stream" } });
      }),
    );
    const libraries = { count: 0 };
    server.use(
      http.get(url("/libraries"), () => {
        libraries.count++;
        return HttpResponse.json({ libraries: [], current: { libraryId: "l1", name: "Lib", mode: "read-write" } });
      }),
    );
    let answer = false;
    const list = asked(url("/projects"), LIST, () => (answer ? "answer" : "hold"));
    const named: Array<string | null> = [];
    server.use(
      http.get(url("/projects/p1/governance"), ({ request }) => {
        const library = new URL(request.url).searchParams.get("libraryId");
        named.push(library);
        // Another library is open, unseen, until "Try again" is pressed: a read naming l1 is refused as that library's (R1088).
        if (library === "l1" && !answer) return HttpResponse.json({ error: { code: "LIBRARY_CLOSED", message: "That library has been closed, so nothing was changed.", reason: "other-library" } }, { status: 409 });
        return HttpResponse.json(RULES);
      }),
    );
    // The list is given up well after the refusal and the route's read, so the screen's "Try again" is surely shown first.
    render(<GovernanceRoutes client={createClient(BASE, TOKEN)} loc={{ pathname: "/governance", search: "?project=p1" }} firstReadMs={2500} />);
    // The rules' first read names no library (the route knows none yet), and is answered.
    await SCREENS[0]!.shown();
    await waitFor(() => expect(push).toBeDefined());
    // The stream names l1 with a mode change: once its words are shown, the route holds l1. The mode back reads the rules
    // again, naming l1, and the list again.
    push!({ open: true, libraryId: "l1", mode: "read-only" });
    await screen.findByText("This library is open read-only here, so its rules cannot be changed.");
    push!({ open: true, libraryId: "l1", mode: "read-write" });
    await screen.findByRole("button", { name: "Try again" }, { timeout: 2000 });
    expect(alerts()).toEqual([LOAD_FAILED]);
    expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
    expect(named).toEqual([null, "l1"]);
    expect(libraries.count).toBe(2);
    tryAgain()!.focus();
    expect(document.activeElement).toBe(tryAgain());
    await waitFor(() => expect(alerts()).toEqual([NO_ANSWER]), { timeout: 5000 });
    expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
    expect(document.activeElement).toBe(tryAgain());
    const listReads = list.count;
    answer = true;
    await userEvent.setup().click(tryAgain()!);
    await SCREENS[0]!.shown();
    await waitFor(() => expect(alerts()).toEqual([]));
    expect(tryAgain()).toBeNull();
    expect(list.count).toBe(listReads + 1);
    expect(named).toEqual([null, "l1", "l1"]);
    expect(libraries.count).toBe(2);
  });
});

describe("FR-756, R605 M3: leaving a governance screen cancels its held read", () => {
  /** A GET that never settles; each ask's request is kept (its signal is read when asserted). */
  function heldRequests(path: string) {
    const requests: Request[] = [];
    const gate = hang();
    server.use(
      http.get(path, async ({ request }) => {
        requests.push(request);
        await gate;
        return HttpResponse.json({});
      }),
    );
    return requests;
  }
  it.each([
    ["the project's rules", "/governance", () => <GovernanceSettings api={makeApi()} projectId={PID} />],
    ["the audit log", "/audit", () => <AuditLog api={makeApi()} projectId={PID} />],
    ["fieldwork", "/participants", () => <Fieldwork api={makeApi()} projectId={PID} />],
  ])("%s: the request's signal is aborted when the screen is left", async (_name, path, el) => {
    server.use(
      http.get(P("/protocol/documents"), () => HttpResponse.json({ documents: [] })),
      http.get(P("/retention"), () => HttpResponse.json({ destroyAfter: null, due: [] })),
      http.get(P("/attention"), () => HttpResponse.json({ marks: [] })),
      http.get(P("/sessions"), () => HttpResponse.json({ sessions: [], complete: true })),
      http.get(P("/consents"), () => HttpResponse.json({ consents: [], complete: true })),
    );
    const requests = heldRequests(P(path));
    const { unmount } = render(el());
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]!.signal.aborted).toBe(false);
    unmount();
    await waitFor(() => expect(requests[0]!.signal.aborted).toBe(true));
  });
});

describe("FR-756, R605 M5: a re-read after an act, given up, never replaces the act's own message", () => {
  /** A GET answered with `body` on its first ask, then held (never settles) until `h.answer` is set. */
  function thenHeld(path: string, body: unknown) {
    const h = { answer: false, count: 0 };
    const gate = hang();
    server.use(
      http.get(path, async () => {
        if (++h.count > 1 && !h.answer) await gate;
        return HttpResponse.json(body as never);
      }),
    );
    return h;
  }

  it("fieldwork: a refused act keeps its message when the re-read after it is given up; the give-up is the screen's alert with “Try again”, which reads again", async () => {
    const h = thenHeld(P("/participants"), { participants: [], complete: true });
    server.use(
      http.get(P("/sessions"), () => HttpResponse.json({ sessions: [], complete: true })),
      http.get(P("/consents"), () => HttpResponse.json({ consents: [], complete: true })),
      http.post(P("/participants"), () => HttpResponse.json({ error: { code: "REFUSED", message: "The participant could not be added." } }, { status: 409 })),
    );
    render(<Fieldwork api={makeApi()} projectId={PID} firstReadMs={LIMIT} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Add participant" }));
    await screen.findByRole("button", { name: "Try again" }, { timeout: 5000 });
    expect(alerts()).toEqual(["The participant could not be added.", NO_ANSWER]);
    h.answer = true;
    await user.click(tryAgain()!);
    await waitFor(() => expect(alerts()).toEqual(["The participant could not be added."]));
    expect(tryAgain()).toBeNull();
    expect(h.count).toBe(3);
  });

  it("the audit log: after a set-aside, a re-read of the log given up keeps the screen's earlier message and says the give-up with “Try again”", async () => {
    const h = thenHeld(P("/audit"), PAGE_ONE);
    let list = [{ id: "m1", kind: "permissions-not-set", action: "library.relink", occurredAt: "2026-11-03T08:00:00.000Z", actor: "ana", canSetAside: true }];
    server.use(
      http.get(P("/attention"), () => HttpResponse.json({ marks: list })),
      http.get(P("/audit/verify"), () => HttpResponse.json({ error: { code: "INTERNAL", message: "The audit log could not be checked." } }, { status: 500 })),
      http.post(P("/attention/m1/set-aside"), () => {
        list = [];
        return HttpResponse.json({ recordedIn: "project" });
      }),
    );
    render(<AuditLog api={makeApi()} projectId={PID} firstReadMs={LIMIT} />);
    const user = userEvent.setup();
    await screen.findByRole("table", { name: "Audit events" });
    await user.click(screen.getByRole("button", { name: "Verify integrity" }));
    await screen.findByText("The audit log could not be checked.");
    await user.click(screen.getByRole("button", { name: /Set aside/ }));
    const dialog = await screen.findByRole("dialog", { name: "Set this aside" });
    await user.type(within(dialog).getByRole("textbox", { name: /Reason/ }), "Recorded on paper");
    await user.click(within(dialog).getByRole("button", { name: "Set aside" }));
    await screen.findByRole("button", { name: "Try again" }, { timeout: 5000 });
    expect(alerts()).toEqual(["The audit log could not be checked.", NO_ANSWER]);
    h.answer = true;
    await user.click(tryAgain()!);
    // A log read that is answered clears the screen's alerts, as it did before.
    await waitFor(() => expect(alerts()).toEqual([]));
    expect(tryAgain()).toBeNull();
    expect(h.count).toBe(3);
  });
});

describe("FR-756, R605 M6: fieldwork's three requests are one read: the failure of one cancels the others at once", () => {
  it("a records request that fails cancels the two still out, long before the limit", async () => {
    const requests: Request[] = [];
    const gate = hang();
    const held = async ({ request }: { request: Request }) => {
      requests.push(request);
      await gate;
      return HttpResponse.json({});
    };
    server.use(http.get(P("/participants"), () => HttpResponse.error()), http.get(P("/sessions"), held), http.get(P("/consents"), held));
    render(<Fieldwork api={makeApi()} projectId={PID} />);
    await screen.findByRole("button", { name: "Try again" });
    expect(alerts()).toEqual([UNREACHABLE]);
    expect(requests).toHaveLength(2);
    await waitFor(() => expect(requests.every((r) => r.signal.aborted)).toBe(true), { timeout: 1000 });
  });
});

describe("FR-756, R605 M11: a late answer after “Try again”, and an answered failure after a give-up", () => {
  const LIST_BODY = { projects: [{ id: "p1", name: "Coastal kinship" }] };
  const side = () =>
    server.use(
      http.get(P("/protocol/documents"), () => HttpResponse.json({ documents: [] })),
      http.get(P("/retention"), () => HttpResponse.json({ destroyAfter: null, due: [] })),
      http.get(P("/attention"), () => HttpResponse.json({ marks: [] })),
      http.get(P("/sessions"), () => HttpResponse.json({ sessions: [], complete: true })),
      http.get(P("/consents"), () => HttpResponse.json({ consents: [], complete: true })),
      http.get(url("/projects/p1/audit"), () => HttpResponse.json({ events: [], total: 0 })),
      http.get(url("/projects/p1/attention"), () => HttpResponse.json({ marks: [] })),
    );
  function ListHost() {
    return <GovernanceRoutes client={createClient(BASE, TOKEN)} loc={useLocation()} firstReadMs={LIMIT} />;
  }
  const CASES = [
    {
      name: "the project's rules",
      read: P("/governance"),
      body: { yaml: "profiles: []\n", sha256: "a".repeat(64), violations: [] },
      el: () => <GovernanceSettings api={makeApi()} projectId={PID} firstReadMs={LIMIT} />,
      shown: () => screen.queryByRole("button", { name: "Save changes" }),
      loading: () => screen.queryByText("Loading the project's rules…"),
    },
    {
      name: "the audit log",
      read: P("/audit"),
      body: { events: [], total: 0 },
      el: () => <AuditLog api={makeApi()} projectId={PID} firstReadMs={LIMIT} />,
      shown: () => screen.queryByRole("table", { name: "Audit events" }),
      // The audit log has no loading words.
      loading: () => screen.getByRole("heading", { level: 1, name: "Audit log" }),
    },
    {
      name: "fieldwork",
      read: P("/participants"),
      body: { participants: [], complete: true },
      el: () => <Fieldwork api={makeApi()} projectId={PID} firstReadMs={LIMIT} />,
      shown: () => screen.queryByRole("heading", { level: 2, name: "Participants" }),
      loading: () => screen.queryByText("Loading…"),
    },
    {
      name: "the governance route's list of projects",
      read: url("/projects"),
      body: LIST_BODY,
      el: () => {
        window.history.replaceState(null, "", "/audit");
        return <ListHost />;
      },
      shown: () => screen.queryByRole("option", { name: "Coastal kinship" }),
      loading: () => screen.queryByText("Choose a project first."),
    },
  ];

  it.each(CASES)("$name: a late answer of the read given up, after “Try again”, changes nothing (its request was cancelled)", async (c) => {
    side();
    const asks = asksInTurn(c.read, ["late", "hold"], () => HttpResponse.json(c.body as never));
    server.use(asks.handler);
    render(c.el());
    await screen.findByRole("button", { name: "Try again" }, { timeout: 5000 });
    expect(asks.signals[0]!.aborted).toBe(true);
    await userEvent.setup().click(tryAgain()!);
    await waitFor(() => expect(asks.count()).toBe(2));
    asks.release();
    await new Promise((r) => setTimeout(r, 150));
    expect(c.shown()).toBeNull();
    expect(c.loading()).toBeTruthy();
    expect(alerts()).toEqual([]);
  });

  it.each(CASES)("$name: an answered failure after a give-up takes the give-up's sentence away (rule ii)", async (c) => {
    side();
    const asks = asksInTurn(c.read, ["hold", "refuse"]);
    server.use(asks.handler);
    render(c.el());
    await screen.findByRole("button", { name: "Try again" }, { timeout: 5000 });
    expect(alerts()).toEqual([NO_ANSWER]);
    await userEvent.setup().click(tryAgain()!);
    await waitFor(() => expect(alerts().some((a) => a?.includes(REFUSED_READ))).toBe(true));
    expect(alerts().some((a) => a?.includes(NO_ANSWER))).toBe(false);
    expect(tryAgain()).toBeNull();
  });
});
