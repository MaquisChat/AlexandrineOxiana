import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import { App, ROUTES } from "./App";
import { navigate, PATHS } from "./navigation";
import { DEFAULT_APPEARANCE } from "./theme/appearance";
import { L1_TEXT, n1Text, S1_TEXT, S2_TEXT, stopWaitingName } from "./components/SourceWaitNotice";
import { BASE, CURRENT_RW, libraryHandlers, PROJECTS, server, sse, TOKEN, url, useMockService } from "./test/service";

const PID = "01890a5d-ac96-774b-bcce-b302099a8057";

useMockService();
afterEach(() => window.history.replaceState(null, "", "/"));

const service = { baseUrl: BASE, token: TOKEN };
const appearance = () => [
  http.get(url("/settings/appearance"), () => HttpResponse.json(DEFAULT_APPEARANCE)),
  http.get(url("/settings/researcher"), () => HttpResponse.json({ name: null })),
  http.get(url("/tools"), () => HttpResponse.json({ error: { code: "FORBIDDEN", message: "The tools are managed from the desktop app." } }, { status: 403 })),
];

function at(path: string) {
  window.history.replaceState(null, "", path);
}

describe("the app's one router (R118)", () => {
  it("has one route table covering the library, import, review queue and appearance paths", () => {
    const owners = (p: string) => ROUTES.filter((r) => r.matches(p)).length;
    for (const p of ["/", "/library", "/import", "/import/review", "/settings/appearance", "/governance", "/audit", "/fieldwork", "/move-library", "/missing-files"]) expect(owners(p)).toBe(1);
    expect(owners("/nowhere")).toBe(0);
  });

  it("shows the library at / with no Back to library link", async () => {
    server.use(...appearance(), ...libraryHandlers());
    render(<App service={service} />);
    expect(await screen.findByRole("navigation", { name: "Projects" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Back to library" })).toBeNull();
  });

  it("Appearance link opens the settings in place; Back to library returns without a reload", async () => {
    server.use(...appearance(), ...libraryHandlers());
    const user = userEvent.setup();
    render(<App service={service} />);
    await user.click(await screen.findByRole("link", { name: "Appearance" }));
    expect(window.location.pathname).toBe(PATHS.appearance);
    expect(window.location.hash).toBe("");
    expect(await screen.findByRole("heading", { name: /Appearance/ })).toBeTruthy();
    expect(await screen.findByRole("textbox", { name: "Your name as researcher" })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Projects" })).toBeNull();
    const back = screen.getByRole("link", { name: "Back to library" });
    expect(back.getAttribute("href")).toBe("/");
    await user.click(back);
    expect(window.location.pathname).toBe("/");
    expect(await screen.findByRole("navigation", { name: "Projects" })).toBeTruthy();
  });

  it("/import/review shows the review queue with a working Back to library link", async () => {
    server.use(...appearance(), ...libraryHandlers(), http.get(url("/projects/:id/imports"), () => HttpResponse.json({ batches: [] })));
    at(PATHS.reviewQueue);
    const user = userEvent.setup();
    render(<App service={service} />);
    expect(await screen.findByRole("combobox", { name: "Import" })).toBeTruthy();
    await user.click(screen.getByRole("link", { name: "Back to library" }));
    expect(await screen.findByRole("navigation", { name: "Projects" })).toBeTruthy();
  });

  it("the library's needs-review link reaches the review queue", async () => {
    server.use(...appearance(), ...libraryHandlers(), http.get(url("/projects/:id/imports"), () => HttpResponse.json({ batches: [] })));
    render(<App service={service} />);
    await screen.findByRole("navigation", { name: "Projects" });
    act(() => navigate(PATHS.reviewQueue));
    expect(await screen.findByRole("combobox", { name: "Import" })).toBeTruthy();
    act(() => window.history.back());
    await waitFor(() => expect(window.location.pathname).toBe("/"));
    expect(await screen.findByRole("navigation", { name: "Projects" })).toBeTruthy();
  });

  it("the Import link in the library opens the wizard for the selected project", async () => {
    server.use(...appearance(), ...libraryHandlers());
    const user = userEvent.setup();
    render(<App service={service} />);
    const header = (await screen.findByRole("heading", { level: 1 })).closest("header")!;
    await user.click(await within(header).findByRole("link", { name: "Import" }));
    expect(window.location.pathname).toBe(PATHS.importWizard);
    expect(new URLSearchParams(window.location.search).get("project")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to library" })).toBeTruthy();
  });

  it("the Capture link beside Import opens the Capture screen for the selected project, by keyboard too (D10)", async () => {
    server.use(
      ...appearance(),
      // The Capture screen takes only real project ids (UUIDv7).
      http.get(url("/projects"), () => HttpResponse.json({ projects: [{ ...PROJECTS.projects[0], id: PID }] })),
      ...libraryHandlers(),
      // The Capture screen's own requests are not this test's subject.
      http.all(url("/*"), () => HttpResponse.json({ error: { code: "NOT_FOUND", message: "Not in this test." } }, { status: 404 })),
    );
    const user = userEvent.setup();
    render(<App service={service} />);
    const header = (await screen.findByRole("heading", { level: 1 })).closest("header")!;
    const link = await within(header).findByRole("link", { name: "Capture from the web" });
    expect(link.getAttribute("href")).toBe(`${PATHS.capture}?project=${PID}`);
    // In the same row as Import, right after it.
    const row = [...link.parentElement!.children];
    expect(row[row.indexOf(link) - 1]?.textContent).toBe("Import");
    // Reached with the keyboard: Tab moves onto it from Import, Enter follows it.
    within(header).getByRole("link", { name: "Import" }).focus();
    await user.tab();
    expect(document.activeElement).toBe(link);
    await user.keyboard("{Enter}");
    expect(window.location.pathname).toBe(PATHS.capture);
    expect(new URLSearchParams(window.location.search).get("project")).toBe(PID);
    expect(await screen.findByRole("heading", { level: 1, name: "Capture" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to library" }).getAttribute("href")).toBe(`/?project=${PID}`);
  });

  it("Governance and records opens the Task 36 screens for the library's project, with Back to library", async () => {
    server.use(...appearance(), ...libraryHandlers(), http.get(url("/projects/:id/governance"), () => HttpResponse.json({ yaml: "", sha256: "a".repeat(64), violations: [] })));
    const user = userEvent.setup();
    render(<App service={service} />);
    const header = (await screen.findByRole("heading", { level: 1 })).closest("header")!;
    await user.click(await within(header).findByRole("link", { name: "Governance and records" }));
    expect(window.location.pathname).toBe(PATHS.governance);
    expect(new URLSearchParams(window.location.search).get("project")).toBe("p1");
    expect(await screen.findByRole("navigation", { name: "Governance and library" })).toBeTruthy();
    await user.click(screen.getByRole("link", { name: "Back to library" }));
    expect(await screen.findByRole("navigation", { name: "Projects" })).toBeTruthy();
  });

  describe("the library honours the project in the address (41b2 I1)", () => {
    const TWO = {
      projects: [
        { id: "p1", name: "Dissertation", folder: "Dissertation", encrypted: false, unlocked: true, profiles: [] },
        { id: "p3", name: "Second", folder: "Second", encrypted: false, unlocked: true, profiles: [] },
        { id: "p2", name: "Clinic interviews", folder: "Clinic interviews", encrypted: true, unlocked: false, profiles: [] },
      ],
    };
    const handlers = () => [
      ...appearance(),
      http.get(url("/projects"), () => HttpResponse.json(TWO)),
      http.get(url("/projects/:id/governance"), () => HttpResponse.json({ yaml: "", sha256: "a".repeat(64), violations: [] })),
      http.get(url("/projects/:id/retention"), () => HttpResponse.json({ destroyAfter: null, due: [] })),
      http.get(url("/projects/:id/retention/certificates"), () => HttpResponse.json({ certificates: [] })),
      http.get(url("/projects/:id/protocol/documents"), () => HttpResponse.json({ documents: [] })),
      ...libraryHandlers(),
    ];
    const selected = async () => {
      const nav = await screen.findByRole("navigation", { name: "Projects" });
      await waitFor(() => expect(nav.querySelector("[aria-current]")).not.toBeNull());
      return nav.querySelector("[aria-current]")!.textContent;
    };

    it("Governance → Back to library, and the browser's Back, return to the project that was selected", async () => {
      server.use(...handlers());
      const user = userEvent.setup();
      render(<App service={service} />);
      await user.click(await screen.findByRole("button", { name: /Second/ }));
      expect(new URLSearchParams(window.location.search).get("project")).toBe("p3");
      const header = (await screen.findByRole("heading", { level: 1 })).closest("header")!;
      await user.click(await within(header).findByRole("link", { name: "Governance and records" }));
      expect(window.location.search).toBe("?project=p3");
      await screen.findByRole("navigation", { name: "Governance and library" });
      await user.click(screen.getByRole("link", { name: "Back to library" }));
      expect(await selected()).toMatch(/Second/);
      expect(window.location.pathname + window.location.search).toBe("/?project=p3");
      expect(screen.getByRole("region", { name: "Attach files to Second" })).toBeTruthy();
      // The browser's Back: to governance, then to the library entry.
      await act(async () => {
        window.history.back();
        await new Promise((r) => setTimeout(r, 50));
      });
      await screen.findByRole("navigation", { name: "Governance and library" });
      await act(async () => {
        window.history.back();
        await new Promise((r) => setTimeout(r, 50));
      });
      expect(await selected()).toMatch(/Second/);
    });

    it("with no project in the address, selects the first and writes it into the address", async () => {
      server.use(...handlers());
      render(<App service={service} />);
      expect(await selected()).toMatch(/Dissertation/);
      await waitFor(() => expect(window.location.search).toBe("?project=p1"));
    });

    it("an unknown project id selects nothing and says so; no files can be dropped until a project is chosen", async () => {
      server.use(...handlers());
      at("/?project=nope");
      const user = userEvent.setup();
      render(<App service={service} />);
      expect((await screen.findByRole("alert")).textContent).toMatch(/project named in the address is not in this library/);
      expect(screen.getByRole("navigation", { name: "Projects" }).querySelector("[aria-current]")).toBeNull();
      expect(screen.queryByRole("region", { name: /Attach files/ })).toBeNull();
      await user.click(screen.getByRole("button", { name: /Second/ }));
      expect(await screen.findByRole("region", { name: "Attach files to Second" })).toBeTruthy();
      expect(screen.queryByText(/not in this library/)).toBeNull();
      expect(window.location.search).toBe("?project=p3");
    });

    it("a later change of the address's project is followed while the library stays open (FR-151)", async () => {
      server.use(...handlers());
      at("/?project=p3");
      render(<App service={service} />);
      expect(await selected()).toMatch(/Second/);
      await screen.findByRole("region", { name: "Attach files to Second" });
      await act(async () => navigate("/?project=p1"));
      expect(await screen.findByRole("region", { name: "Attach files to Dissertation" })).toBeTruthy();
      expect(await selected()).toMatch(/Dissertation/);
      expect(window.location.search).toBe("?project=p1");
    });

    it("a locked project named in the address is selected and asks to be unlocked", async () => {
      server.use(...handlers());
      at("/library?project=p2");
      render(<App service={service} />);
      expect(await selected()).toMatch(/Clinic interviews/);
      expect(await screen.findByLabelText("Passphrase or recovery code")).toBeTruthy();
      expect(screen.queryByRole("region", { name: /Attach files/ })).toBeNull();
    });
  });

  it("an unknown path says so and offers Back to library", async () => {
    server.use(...appearance(), ...libraryHandlers());
    at("/nowhere");
    render(<App service={service} />);
    expect(screen.getByRole("heading", { name: "Page not found" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to library" })).toBeTruthy();
  });

  it("a file dropped anywhere outside a drop zone does not navigate the app away", () => {
    server.use(...appearance(), ...libraryHandlers());
    render(<App service={service} />);
    expect(fireEvent.dragOver(document.body)).toBe(false);
    expect(fireEvent.drop(document.body)).toBe(false);
  });

  it("text dragged into a field still drops there; files dropped on a field are still stopped (41b1 M9)", () => {
    server.use(...appearance(), ...libraryHandlers());
    render(<App service={service} />);
    const field = document.createElement("textarea");
    document.body.appendChild(field);
    const text = { dataTransfer: { types: ["text/plain"], getData: () => "words" } };
    expect(fireEvent.dragOver(field, text)).toBe(true);
    expect(fireEvent.drop(field, text)).toBe(true);
    expect(fireEvent.drop(field, { dataTransfer: { types: ["Files"], files: [] } })).toBe(false);
    expect(fireEvent.drop(document.body, text)).toBe(false);
    field.remove();
  });
});

describe("the notice that saving waits on a silent file (FR-783)", () => {
  it("the notice shows on the About screen", async () => {
    const wait = { id: "w-1", projectId: "p2", project: "Clinic interviews", folder: "Fieldwork audio", stopping: false };
    server.use(
      ...appearance(),
      http.get(url("/events"), () => sse([{ type: "library.state", data: { open: true, ...CURRENT_RW, integrityWarnings: [], projectWarnings: {}, sourceWait: wait } }])),
    );
    at(`${PATHS.about}?project=p1`);
    render(<App service={service} />);
    // The person is on "Back to library" when the notice appears: it keeps focus (R744 M1).
    const back = screen.getByRole("link", { name: "Back to library" });
    back.focus();
    expect(document.activeElement).toBe(back);
    const stop = await screen.findByRole("button", { name: stopWaitingName("Clinic interviews") });
    const notice = stop.closest('[role="status"]')!;
    expect(notice.firstElementChild?.textContent).toBe(n1Text("Clinic interviews"));
    // At the top of the screen, above "Back to library".
    expect(notice.compareDocumentPosition(back) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.activeElement).toBe(back);
  });
});

describe("the library's folder not answering (FR-786)", () => {
  it("L1 shows on the About screen", async () => {
    const wait = { id: "w-1", projectId: "p2", project: "Clinic interviews", folder: "Fieldwork audio", stopping: false };
    server.use(
      ...appearance(),
      http.get(url("/events"), () =>
        sse([{ type: "library.state", data: { open: true, ...CURRENT_RW, integrityWarnings: [], projectWarnings: {}, sourceWait: wait, libraryFolder: { lockWaiting: false } } }]),
      ),
    );
    at(`${PATHS.about}?project=p1`);
    render(<App service={service} />);
    const back = screen.getByRole("link", { name: "Back to library" });
    back.focus();
    const notice = (await screen.findByText(L1_TEXT)).closest('[role="status"]')!;
    expect(notice.textContent).toBe(L1_TEXT);
    // At the top of the screen, above "Back to library", with no button (L1 hides round 20's notice).
    expect(notice.compareDocumentPosition(back) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(notice.querySelector("button")).toBeNull();
    expect(screen.queryByRole("button", { name: stopWaitingName("Clinic interviews") })).toBeNull();
    expect(document.activeElement).toBe(back);
  });

  it("S1 shows on the About screen", async () => {
    const wait = { id: "w-1", projectId: "p2", project: "Clinic interviews", folder: "Fieldwork audio", stopping: false };
    server.use(
      ...appearance(),
      http.get(url("/events"), () =>
        sse([
          {
            type: "library.state",
            data: { open: true, ...CURRENT_RW, mode: "read-only", readOnlyReason: "offline", integrityWarnings: [], projectWarnings: {}, sourceWait: wait, libraryFolder: { lockWaiting: false, gone: true } },
          },
        ]),
      ),
    );
    at(`${PATHS.about}?project=p1`);
    render(<App service={service} />);
    const back = screen.getByRole("link", { name: "Back to library" });
    back.focus();
    const notice = (await screen.findByText(S1_TEXT)).closest('[role="status"]')!;
    expect(notice.textContent).toBe(`${S1_TEXT} ${S2_TEXT}`);
    // At the top of the screen, above "Back to library", with no button (S hides round 20's notice).
    expect(notice.compareDocumentPosition(back) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(notice.querySelector("button")).toBeNull();
    expect(screen.queryByRole("button", { name: stopWaitingName("Clinic interviews") })).toBeNull();
    expect(document.activeElement).toBe(back);
  });
});
