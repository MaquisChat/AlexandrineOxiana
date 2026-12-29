/**
 * FR-1209 (1): the reader names, on every request of the library, the library its source was read from: the source's
 * highlights and notes, the parts of its PDF, and the question whether the project is still there. The mocked service
 * has two libraries with the same project and source and refuses a request named for the one that is not open, as the
 * real one does before the request's handler runs. A refusal ends the reader the way the event stream's state already
 * does ("Library closed"), and the refusal's own sentence is never shown. Invented names only.
 *
 * The screen is a stand-in that uses the `api` the route gives it as the real screen does (the list of highlights and
 * a part of the document when it is shown; a change on a press) and, unlike the real one, shows every failure's
 * sentence at once: what it would paint is what a refusal's handler could paint at worst.
 */
import { LIBRARY_CLOSED_TEXT } from "@ao/shared";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useEffect, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReaderApi } from "../api/reader";
import { server, serviceError, SOURCE_FILE, testClient, url, useMockService } from "../test/service";
import { gate, LIB_A as A, LIB_B as B, liveEvents, twoLibraries, watchText } from "../test/twoLibraries";
import { ReaderRoute } from "./reader";

const apis = vi.hoisted(() => ({ seen: [] as unknown[] }));
vi.mock("../screens/Reader", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../screens/Reader")>()),
  ReaderScreen: (p: { api: ReaderApi; projectId: string; sourceId: string; assetId: string; onProjectInDoubt?: () => void }) => {
    const [failure, setFailure] = useState("");
    const said = (e: unknown) => setFailure(e instanceof Error ? e.message : "failed");
    apis.seen.push(p.api);
    useEffect(() => {
      p.api.listAnnotations(p.projectId, p.sourceId).catch(said);
      p.api.documentRange(p.projectId, p.sourceId, p.assetId, 0, 9).catch(said);
      // Only when shown, as the real screen's first reads.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return (
      <div data-testid="reader-screen">
        <button type="button" onClick={() => void p.api.createAnnotation(p.projectId, p.sourceId, { kind: "note" } as never).catch(said)}>stand-in: add</button>
        <button type="button" onClick={() => void p.api.updateAnnotation(p.projectId, p.sourceId, "n1", { note: "An invented note" } as never).catch(said)}>stand-in: change</button>
        <button type="button" onClick={() => void p.api.deleteAnnotation(p.projectId, p.sourceId, "n1").catch(said)}>stand-in: delete</button>
        <button type="button" onClick={() => void p.api.documentRange(p.projectId, p.sourceId, p.assetId, 10, 19).catch(said)}>stand-in: next part</button>
        <button type="button" onClick={() => void p.api.listAnnotations(p.projectId, p.sourceId).catch(said)}>stand-in: list</button>
        <button type="button" onClick={() => p.onProjectInDoubt?.()}>stand-in: ask about the project</button>
        <p data-testid="stand-in-failure">{failure}</p>
      </div>
    );
  },
}));

useMockService();
afterEach(async () => {
  cleanup();
  apis.seen.length = 0;
  await new Promise((r) => setTimeout(r, 20));
});

const SRC = "/projects/p1/sources/s1";
const NOTES = `${SRC}/annotations`;
const DOC = `${SRC}/assets/a1/document`;
const TITLE_A = "An invented source of library A";
const TITLE_B = "An invented source of library B";
const pdf = (sid: string) => ({ id: "a1", sourceId: sid, role: "original", kind: "pdf", path: `Invented/Sources/${sid}/paper.pdf`, encrypted: false, sha256: "0".repeat(64), bytes: 1024, mime: "application/pdf" });
const sourceOf = (sid: string, title: string) => ({ ...SOURCE_FILE, source: { ...SOURCE_FILE.source, id: sid, title: { variants: [{ value: title }] } }, assets: [pdf(sid)] });

/**
 * Library A is open; library B holds a project and sources of the same ids. `changes` is what reached each library's
 * own handlers; a refused request reaches none. `projectsOfB`: B's projects (default: the same project).
 */
function service(o: { projectsOfB?: string[]; assets?: unknown[]; libraries?: () => Promise<void>; titleOfA?: string } = {}) {
  const two = twoLibraries();
  const events = liveEvents();
  const changes: Record<string, string[]> = { [A]: [], [B]: [] };
  let onAdd: (() => Response) | undefined;
  const here = () => two.open() ?? A;
  const changed = (what: string) => () => {
    changes[here()]!.push(what);
    return HttpResponse.json({ id: "n1" });
  };
  server.use(
    two.door,
    events.handler,
    http.get(url("/libraries"), async () => {
      const current = { libraryId: here(), name: "An invented library", mode: "read-write" };
      await o.libraries?.();
      return HttpResponse.json({ libraries: [], current });
    }),
    http.get(url("/projects"), () => HttpResponse.json({ projects: (here() === A ? ["p1"] : (o.projectsOfB ?? ["p1"])).map((id) => ({ id, name: "An invented project", encrypted: false, unlocked: true })) })),
    http.get(url("/projects/p1/sources/:sid"), ({ params }) => HttpResponse.json({ ...sourceOf(String(params.sid), here() === A ? (o.titleOfA ?? TITLE_A) : TITLE_B), ...(o.assets ? { assets: o.assets } : {}) })),
    http.get(url("/projects/p1/sources/:sid/annotations"), () => HttpResponse.json({ annotations: [], count: 0, textChars: 0 })),
    http.post(url("/projects/p1/sources/:sid/annotations"), () => (onAdd ? onAdd() : changed("add")())),
    http.patch(url("/projects/p1/sources/:sid/annotations/:id"), changed("change")),
    http.delete(url("/projects/p1/sources/:sid/annotations/:id"), changed("delete")),
    http.get(url("/projects/p1/sources/:sid/assets/:aid/document"), ({ request }) => {
      const m = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get("range") ?? "")!;
      return new HttpResponse(new Uint8Array(Number(m[2]) - Number(m[1]) + 1), { status: 206, headers: { "content-type": "application/pdf", "content-range": `bytes ${m[1]}-${m[2]}/1024` } });
    }),
  );
  return {
    ...two,
    events,
    changes,
    answerAdd: (f: () => Response) => {
      onAdd = f;
    },
  };
}
type Svc = ReturnType<typeof service>;

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 40))));
const push = async (svc: Svc, type: string, data: unknown) => {
  await act(async () => svc.events.push(type, data));
  await settle();
};
const states = (svc: Svc, library: string) => push(svc, "library.state", { open: true, libraryId: library, mode: "read-write" });
const loc = (source = "s1") => ({ pathname: "/reader", search: `?project=p1&source=${source}` });
const press = (name: string) => screen.getByRole("button", { name: `stand-in: ${name}` });
const failure = () => screen.queryByTestId("stand-in-failure")?.textContent ?? "";

/** The reader on source s1 of library A, its stream open and A stated on it (which asks the project question once). */
async function show(svc: Svc) {
  const client = testClient();
  const view = render(<ReaderRoute client={client} loc={loc()} />);
  await screen.findByTestId("reader-screen");
  await waitFor(() => expect(svc.events.open()).toBe(true));
  await states(svc, A);
  await waitFor(() => expect(svc.of("GET", "/projects")).toHaveLength(1));
  await settle();
  /** The same route (the same client) at another address, or with other limits. */
  const again = (source: string, more: { firstReadMs?: number } = {}) => view.rerender(<ReaderRoute client={client} loc={loc(source)} {...more} />);
  return { ...view, again };
}
const closed = async () => {
  await screen.findByRole("heading", { name: "Library closed" });
  expect(screen.queryByTestId("reader-screen")).toBeNull();
  await settle();
};
/** What the page shows once the stream itself has stated B: the text every refusal must end on. */
async function textWhenTheStreamStatesB(): Promise<string> {
  const svc = service();
  await show(svc);
  svc.serve(B);
  await states(svc, B);
  await closed();
  const text = document.body.textContent ?? "";
  cleanup();
  apis.seen.length = 0;
  return text;
}

describe("Reader — each request names the library the source was read from (FR-1209)", () => {
  it("the first reads of a source name nothing; once it is shown, its highlights, the parts of its PDF, every change and the project question name its library, and the stream and the list of libraries name none", async () => {
    const svc = service();
    const user = userEvent.setup();
    await show(svc);
    for (const b of ["add", "change", "delete", "next part", "list", "ask about the project"]) await user.click(press(b));
    await waitFor(() => expect(svc.of("GET", "/projects")).toHaveLength(2));
    await settle();
    expect(svc.since(0).sort()).toEqual(
      [
        // The route's own first reads, before it knows the library.
        `GET ${SRC} → -`,
        "GET /libraries → -",
        "GET /events → -",
        // The screen's first reads, and everything after.
        `GET ${NOTES} → ${A}`,
        `GET ${DOC} → ${A}`,
        `GET /projects → ${A}`,
        `POST ${NOTES} → ${A}`,
        `PATCH ${NOTES}/n1 → ${A}`,
        `DELETE ${NOTES}/n1 → ${A}`,
        `GET ${DOC} → ${A}`,
        `GET ${NOTES} → ${A}`,
        `GET /projects → ${A}`,
      ].sort(),
    );
    expect(svc.sent.filter((s) => s.refused)).toEqual([]);
    expect(svc.changes).toEqual({ [A]: ["add", "change", "delete"], [B]: [] });
    expect(failure()).toBe("");
    // One api for the screen through all of it.
    expect(new Set(apis.seen).size).toBe(1);
  });

  const cases: Array<{ button: string; refusedAs: string }> = [
    { button: "add", refusedAs: `POST ${NOTES}` },
    { button: "change", refusedAs: `PATCH ${NOTES}/n1` },
    { button: "delete", refusedAs: `DELETE ${NOTES}/n1` },
    { button: "next part", refusedAs: `GET ${DOC}` },
    { button: "list", refusedAs: `GET ${NOTES}` },
    { button: "ask about the project", refusedAs: "GET /projects" },
  ];
  for (const c of cases) {
    it(`“${c.button}” after library B took A's place unheard: named for A and refused; the reader ends with “Library closed”, B is not changed, nothing more is sent, and the refusal's sentence is never shown`, async () => {
      const expected = await textWhenTheStreamStatesB();
      const svc = service();
      const user = userEvent.setup();
      await show(svc);
      const seen = watchText();
      svc.serve(B);
      const from = svc.sent.length;
      await user.click(press(c.button));
      await closed();
      expect(svc.since(from)).toEqual([`${c.refusedAs} → ${A}`]);
      expect(svc.changes).toEqual({ [A]: [], [B]: [] });
      expect(seen.ever(LIBRARY_CLOSED_TEXT)).toBe(false);
      expect(document.body.textContent).toBe(expected);
      expect(screen.getByRole("link", { name: "Go to the library" }).getAttribute("href")).toBe("/?project=p1");
      expect(svc.events.connections()).toBe(1);
      // The stream then states B: the reader stays ended, and nothing is asked.
      await states(svc, B);
      expect(svc.since(from)).toEqual([`${c.refusedAs} → ${A}`]);
      expect(document.body.textContent).toBe(expected);
      expect(seen.ever(LIBRARY_CLOSED_TEXT)).toBe(false);
    });
  }

  it("library B does not hold the project: a refused request ends the reader with “Library closed”, as the stream's state does, not with “Project not found”", async () => {
    const svc = service({ projectsOfB: [] });
    const user = userEvent.setup();
    await show(svc);
    const seen = watchText();
    svc.serve(B);
    await user.click(press("ask about the project"));
    await closed();
    expect(screen.queryByRole("heading", { name: "Project not found" })).toBeNull();
    expect(seen.ever("Project not found")).toBe(false);
    expect(seen.ever(LIBRARY_CLOSED_TEXT)).toBe(false);
  });

  it("FR-995 (3): ended with the title kept (the project is known plain), a right-to-left title is the heading's own text and the heading takes its direction from it", async () => {
    const title = "\u05E9\u05DC\u05D5\u05DD \u05E2\u05D5\u05DC\u05DD";
    const svc = service({ titleOfA: title });
    await show(svc);
    svc.serve(B);
    await states(svc, B);
    await closed();
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1.id).toBe("ao-reader-title");
    expect(h1.textContent).toBe(title);
    expect(h1.getAttribute("dir")).toBe("auto");
    expect(h1.querySelector("[dir]")).toBeNull();
    expect(document.getElementById(screen.getByRole("main").getAttribute("aria-labelledby")!)).toBe(h1);
  });

  it("three refusals together: the reader ends once", async () => {
    const svc = service();
    const user = userEvent.setup();
    await show(svc);
    const seen = watchText();
    const g = gate();
    svc.holdRefusals(g.held);
    svc.serve(B);
    const from = svc.sent.length;
    await user.click(press("add"));
    await user.click(press("next part"));
    await user.click(press("ask about the project"));
    await waitFor(() => expect(svc.sent.slice(from).filter((s) => s.refused && s.named === A)).toHaveLength(3));
    await act(async () => g.release());
    await closed();
    expect(svc.sent.slice(from)).toHaveLength(3);
    expect(svc.changes).toEqual({ [A]: [], [B]: [] });
    expect(seen.ever(LIBRARY_CLOSED_TEXT)).toBe(false);
  });

  it("a request that fails for another reason, and a closed library (no reason given), are said by the screen as before and the reader stays", async () => {
    const svc = service();
    const user = userEvent.setup();
    await show(svc);
    svc.answerAdd(() => serviceError(400, "VALIDATION", "An invented refusal of the service."));
    await user.click(press("add"));
    await waitFor(() => expect(failure()).toBe("An invented refusal of the service."));
    svc.answerAdd(() => serviceError(409, "LIBRARY_CLOSED", LIBRARY_CLOSED_TEXT));
    await user.click(press("add"));
    await waitFor(() => expect(failure()).toBe(LIBRARY_CLOSED_TEXT));
    await settle();
    expect(screen.queryByRole("heading", { name: "Library closed" })).toBeNull();
    await user.click(press("list"));
    await settle();
    expect(svc.of("GET", NOTES).at(-1)).toMatchObject({ named: A, refused: false });
  });

  it("the address changes to another source in the same route: its first reads name nothing, and a service that would refuse A then shows the open library's source as before", async () => {
    const svc = service();
    const view = await show(svc);
    const seen = watchText();
    // B takes A's place unheard; the person follows a link to another source.
    svc.serve(B);
    const from = svc.sent.length;
    view.again("s2");
    await screen.findByRole("heading", { level: 1, name: TITLE_B });
    await settle();
    const first = svc.sent.slice(from);
    // The reads of the new address, sent while what was loaded was still the earlier source's: unnamed, so not refused.
    expect(first.filter((s) => s.path === "/projects/p1/sources/s2" || s.path === "/libraries").map((s) => s.named)).toEqual([null, null]);
    expect(first.filter((s) => s.refused)).toEqual([]);
    expect(first.filter((s) => s.named === A)).toEqual([]);
    // Loaded from B: from then on B is named.
    expect(svc.of("GET", "/projects/p1/sources/s2/annotations").at(-1)).toMatchObject({ named: B, refused: false });
    expect(screen.getByTestId("reader-screen")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "PDF not shown" })).toBeNull();
    expect(seen.ever("This PDF could not be opened.")).toBe(false);
    expect(seen.ever(LIBRARY_CLOSED_TEXT)).toBe(false);
    expect(seen.ever("Library closed")).toBe(false);
  });

  it("the same source is read again in the same route (its time limit changed): that read names nothing, and a service that would refuse A shows the open library's source as before", async () => {
    const svc = service();
    const view = await show(svc);
    const seen = watchText();
    svc.serve(B);
    const from = svc.sent.length;
    view.again("s1", { firstReadMs: 12_345 });
    await screen.findByRole("heading", { level: 1, name: TITLE_B });
    await settle();
    const first = svc.sent.slice(from);
    expect(first.filter((s) => s.path === SRC || s.path === "/libraries").map((s) => s.named)).toEqual([null, null]);
    expect(first.filter((s) => s.refused)).toEqual([]);
    expect(first.filter((s) => s.named === A)).toEqual([]);
    expect(screen.getByTestId("reader-screen")).toBeTruthy();
    expect(seen.ever("This PDF could not be opened.")).toBe(false);
    expect(seen.ever(LIBRARY_CLOSED_TEXT)).toBe(false);
    expect(seen.ever("Library closed")).toBe(false);
  });

  it("a refusal for A that arrives after the route moved to another source changes nothing", async () => {
    const svc = service();
    const user = userEvent.setup();
    const view = await show(svc);
    const seen = watchText();
    const g = gate();
    svc.holdRefusals(g.held);
    svc.serve(B);
    await user.click(press("add"));
    await waitFor(() => expect(svc.of("POST", NOTES)).toEqual([expect.objectContaining({ named: A, refused: true })]));
    view.again("s2");
    await screen.findByRole("heading", { level: 1, name: TITLE_B });
    await settle();
    const count = svc.sent.length;
    const text = document.body.textContent;
    await act(async () => g.release());
    await settle();
    expect(svc.since(count)).toEqual([]);
    expect(document.body.textContent).toBe(text);
    expect(screen.getByTestId("reader-screen")).toBeTruthy();
    expect(seen.ever(LIBRARY_CLOSED_TEXT)).toBe(false);
    expect(seen.ever("Library closed")).toBe(false);
  });

  it("“Looking for the words…”: a refusal of the question which file holds them ends the reader the same way", async () => {
    // The list of libraries says A; by the time the source is shown B has taken its place, unheard.
    const g = gate();
    const svc = service({ assets: [pdf("s1"), { ...pdf("s1"), id: "a2" }], libraries: () => g.held });
    const seen = watchText();
    render(<ReaderRoute client={testClient()} loc={{ pathname: "/reader", search: "?project=p1&source=s1&annotation=n1" }} />);
    await waitFor(() => expect(svc.of("GET", SRC)).toHaveLength(1));
    svc.serve(B);
    await act(async () => g.release());
    await closed();
    expect(svc.of("GET", NOTES)).toEqual([expect.objectContaining({ named: A, refused: true })]);
    expect(seen.ever(LIBRARY_CLOSED_TEXT)).toBe(false);
  });
});
