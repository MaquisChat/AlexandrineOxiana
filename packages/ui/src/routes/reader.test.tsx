/**
 * The reader's route (Task R7): `/reader?project=<id>&source=<id>[&asset=<id>][&annotation=<id>]`,
 * ids only; the way in from a source ("Read the PDF"); the route reads the source and the library's
 * mode and opens the first PDF, offering a "File" choice when the source has several.
 */
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ROUTES, routeFor } from "../App";
import { isReadablePdf, ReaderLink } from "../components/ReaderLink";
import { PATHS, useLocation } from "../navigation";
import { CURRENT_RW, LIBRARIES, PROJECTS, server, serviceError, SOURCE_FILE, sse, testClient, url, useMockService } from "../test/service";
import { isReaderPath, readerHref } from "./reader";

// The screen itself is tested in screens/Reader.test.tsx; here only which document it is given.
vi.mock("../screens/Reader", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../screens/Reader")>()),
  ReaderScreen: (p: { projectId: string; sourceId: string; assetId?: string; annotationId?: string; readOnly: boolean }) => (
    <p data-testid="reader-screen">{`${p.projectId}|${p.sourceId}|${p.assetId ?? "-"}|${p.annotationId ?? "-"}|${p.readOnly ? "read-only" : "read-write"}`}</p>
  ),
}));

useMockService();

afterEach(async () => {
  cleanup();
  await new Promise((r) => setTimeout(r, 20));
  window.history.replaceState(null, "", "/");
});

function Host() {
  return routeFor(useLocation(), testClient());
}

const pdf = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  sourceId: "s1",
  role: "original",
  kind: "pdf",
  path: `Dissertation/Sources/s1/${name}`,
  encrypted: false,
  sha256: "0".repeat(64),
  bytes: 1024,
  mime: "application/pdf",
  ...extra,
});

function serve(opts: { assets?: unknown[]; mode?: "read-write" | "read-only"; source?: () => Response } = {}) {
  const requests: string[] = [];
  server.use(
    // The reader listens for the library's state (A9); nothing is sent here.
    http.get(url("/events"), () => sse([])),
    http.get(url("/projects"), () => HttpResponse.json(PROJECTS)),
    http.get(url("/libraries"), ({ request }) => {
      requests.push(request.url);
      return HttpResponse.json({ ...LIBRARIES, current: { ...CURRENT_RW, mode: opts.mode ?? "read-write" } });
    }),
    http.get(url("/projects/:id/sources/:sid"), ({ request }) => {
      requests.push(request.url);
      return opts.source ? opts.source() : HttpResponse.json({ ...SOURCE_FILE, assets: opts.assets ?? SOURCE_FILE.assets });
    }),
  );
  return requests;
}

/** An invented title that begins with a right-to-left letter (Hebrew). */
const RTL_TITLE = "\u05E9\u05DC\u05D5\u05DD \u05E2\u05D5\u05DC\u05DD";

describe("reader route (Task R7)", () => {
  beforeEach(() => window.history.replaceState(null, "", "/"));

  it("readerHref carries ids only", () => {
    expect(PATHS.reader).toBe("/reader");
    expect(isReaderPath("/reader")).toBe(true);
    expect(isReaderPath("/reader/")).toBe(true);
    expect(isReaderPath("/transcript")).toBe(false);
    expect(ROUTES.some((r) => r.matches("/reader"))).toBe(true);
    expect(readerHref("p 1", "s/1")).toBe("/reader?project=p+1&source=s%2F1");
    expect(readerHref("p1", "s1", { assetId: "a1" })).toBe("/reader?project=p1&source=s1&asset=a1");
    expect(readerHref("p1", "s1", { assetId: "a1", annotationId: "n1" })).toBe("/reader?project=p1&source=s1&asset=a1&annotation=n1");
    expect(readerHref("p1", "s1", { annotationId: "n1" })).toBe("/reader?project=p1&source=s1&annotation=n1");
    // Nothing but these four names is ever in the address.
    const q = new URLSearchParams(readerHref("p1", "s1", { assetId: "a1", annotationId: "n1" }).split("?")[1]);
    expect([...q.keys()]).toEqual(["project", "source", "asset", "annotation"]);
  });

  it("a live original PDF offers Read the PDF, which opens the reader in place", async () => {
    expect(isReadablePdf({ role: "original", kind: "pdf", mime: "application/pdf" })).toBe(true);
    expect(isReadablePdf({ role: "original", kind: "pdf", mime: "application/pdf", status: "destroyed" })).toBe(false);
    expect(isReadablePdf({ role: "derived", kind: "ocr-text", mime: "application/pdf" })).toBe(false);
    expect(isReadablePdf({ role: "original", kind: "image", mime: "image/png" })).toBe(false);
    const none = render(<ReaderLink projectId="p1" sourceId="s1" assets={[{ role: "original", kind: "video", mime: "video/mp4" }]} />);
    expect(none.container.textContent).toBe("");
    none.unmount();

    serve();
    render(<ReaderLink projectId="p1" sourceId="s1" assets={[{ role: "original", kind: "pdf", mime: "application/pdf" }]} />);
    const link = screen.getByRole("link", { name: "Read the PDF" });
    expect(link.getAttribute("href")).toBe("/reader?project=p1&source=s1");
    await userEvent.setup().click(link);
    expect(window.location.pathname).toBe("/reader");
    expect(window.location.search).toBe("?project=p1&source=s1");
  });

  it("opens the first PDF of the source, read-write, with Back to library for its project", async () => {
    serve();
    window.history.replaceState(null, "", "/reader?project=p1&source=s1");
    render(<Host />);
    expect((await screen.findByTestId("reader-screen")).textContent).toBe("p1|s1|a1|-|read-write");
    expect(screen.getByRole("link", { name: "Back to library" }).getAttribute("href")).toBe("/?project=p1");
    // The source's title, through UserText.
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1.textContent).toContain("Ethnography at Work");
    expect(h1.getAttribute("dir")).toBe("auto");
    // One file: no choice offered.
    expect(screen.queryByRole("group", { name: "File" })).toBeNull();
  });

  it("FR-995 (3): a right-to-left title is the heading's own text, so the heading itself takes its direction from it", async () => {
    serve({ source: () => HttpResponse.json({ ...SOURCE_FILE, source: { ...SOURCE_FILE.source, title: { variants: [{ value: RTL_TITLE }] } } }) });
    window.history.replaceState(null, "", "/reader?project=p1&source=s1");
    render(<Host />);
    await screen.findByTestId("reader-screen");
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1.tagName).toBe("H1");
    expect(h1.id).toBe("ao-reader-title");
    expect(h1.textContent).toBe(RTL_TITLE);
    expect(h1.getAttribute("dir")).toBe("auto");
    // A descendant with a direction of its own would hide the letters from the heading's "auto" (it would stay left-to-right).
    expect(h1.querySelector("[dir]")).toBeNull();
    expect(h1.children).toHaveLength(0);
    // The page is still named by this heading, and there is one element of that id.
    expect(screen.getByRole("main").getAttribute("aria-labelledby")).toBe("ao-reader-title");
    expect(document.querySelectorAll("#ao-reader-title")).toHaveLength(1);
    expect(document.getElementById("ao-reader-title")).toBe(h1);
  });

  it("FR-995 (3): a source without a title keeps the plain heading, with no direction set", async () => {
    serve({ source: () => HttpResponse.json({ ...SOURCE_FILE, source: { ...SOURCE_FILE.source, title: { variants: [{ value: "" }] } } }) });
    window.history.replaceState(null, "", "/reader?project=p1&source=s1");
    render(<Host />);
    await screen.findByTestId("reader-screen");
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1.id).toBe("ao-reader-title");
    expect(h1.textContent).toBe("Reader");
    expect(h1.hasAttribute("dir")).toBe(false);
    expect(h1.querySelector("[dir]")).toBeNull();
    expect(document.getElementById(screen.getByRole("main").getAttribute("aria-labelledby")!)).toBe(h1);
  });

  it("FR-995 (3): a title of only spaces stays the heading's text as it is, not the plain heading", async () => {
    serve({ source: () => HttpResponse.json({ ...SOURCE_FILE, source: { ...SOURCE_FILE.source, title: { variants: [{ value: "  " }] } } }) });
    window.history.replaceState(null, "", "/reader?project=p1&source=s1");
    render(<Host />);
    await screen.findByTestId("reader-screen");
    const h1 = document.getElementById("ao-reader-title")!;
    expect(h1.tagName).toBe("H1");
    // As before the change: only an empty title gives the plain heading; spaces are shown as they were given.
    expect(h1.textContent).toBe("  ");
    expect(h1.getAttribute("dir")).toBe("auto");
    expect(h1.children).toHaveLength(0);
    expect(document.querySelectorAll("#ao-reader-title")).toHaveLength(1);
  });

  it("a read-only library opens the reader read-only", async () => {
    serve({ mode: "read-only" });
    window.history.replaceState(null, "", "/reader?project=p1&source=s1&annotation=n1");
    render(<Host />);
    expect((await screen.findByTestId("reader-screen")).textContent).toBe("p1|s1|a1|n1|read-only");
  });

  it("with several PDFs it opens the first and offers a File choice by file name, which moves to the other", async () => {
    serve({ assets: [pdf("a1", "chapter-1.pdf"), pdf("a9", "gone.pdf", { status: "destroyed" }), { ...pdf("x1", "scan.png"), mime: "image/png", kind: "image" }, pdf("a2", "chapter-2.pdf")] });
    window.history.replaceState(null, "", "/reader?project=p1&source=s1");
    render(<Host />);
    expect((await screen.findByTestId("reader-screen")).textContent).toBe("p1|s1|a1|-|read-write");
    const group = screen.getByRole("group", { name: "File" });
    const radios = within(group).getAllByRole("radio");
    expect(radios.map((r) => r.closest("label")?.textContent)).toEqual(["chapter-1.pdf", "chapter-2.pdf"]);
    expect((radios[0] as HTMLInputElement).checked).toBe(true);
    await userEvent.setup().click(radios[1]!);
    expect(window.location.search).toBe("?project=p1&source=s1&asset=a2");
    await waitFor(() => expect(screen.getByTestId("reader-screen").textContent).toBe("p1|s1|a2|-|read-write"));
  });

  it("an asset named in the address that is not a readable PDF of the source opens the first one", async () => {
    serve({ assets: [pdf("a1", "chapter-1.pdf"), pdf("a2", "chapter-2.pdf")] });
    window.history.replaceState(null, "", "/reader?project=p1&source=s1&asset=a2");
    render(<Host />);
    expect((await screen.findByTestId("reader-screen")).textContent).toBe("p1|s1|a2|-|read-write");
    cleanup();
    window.history.replaceState(null, "", "/reader?project=p1&source=s1&asset=zz");
    render(<Host />);
    expect((await screen.findByTestId("reader-screen")).textContent).toBe("p1|s1|a1|-|read-write");
  });

  it("a source with no PDF says so", async () => {
    serve({ assets: [{ ...pdf("x1", "scan.png"), mime: "image/png", kind: "image" }] });
    window.history.replaceState(null, "", "/reader?project=p1&source=s1");
    render(<Host />);
    expect(await screen.findByText("This source has no PDF that can be shown here.")).toBeTruthy();
    expect(screen.queryByTestId("reader-screen")).toBeNull();
  });

  it("a locked project and an unreachable service each say so in plain words", async () => {
    serve({ source: () => serviceError(423, "PROJECT_LOCKED", "This project is locked. Its passphrase is needed.") as unknown as Response });
    window.history.replaceState(null, "", "/reader?project=p1&source=s1");
    render(<Host />);
    expect(await screen.findByText("This project is locked. Unlock it in the library to read its files.")).toBeTruthy();
    // A locked project points to the library; trying again here cannot help (A9).
    expect(screen.getByRole("main").querySelector(".ao-reader-state a")?.getAttribute("href")).toBe("/?project=p1");
    expect(screen.getByRole("link", { name: "Go to the library" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open again" })).toBeNull();
    cleanup();
    let up = false;
    server.use(
      http.get(url("/libraries"), () => (up ? HttpResponse.json({ ...LIBRARIES, current: CURRENT_RW }) : HttpResponse.error())),
      http.get(url("/projects/:id/sources/:sid"), () => (up ? HttpResponse.json(SOURCE_FILE) : HttpResponse.error())),
    );
    render(<Host />);
    expect(await screen.findByText("The library service could not be reached, so this PDF cannot be shown. Try again in a moment.")).toBeTruthy();
    // Out of reach: trying again can help, and it reads the source again.
    up = true;
    await userEvent.setup().click(screen.getByRole("button", { name: "Open again" }));
    expect((await screen.findByTestId("reader-screen")).textContent).toBe("p1|s1|a1|-|read-write");
  });

  // R480 e: the service marks a linked file it cannot find now (`linked.missing`, no path); the reader opens the first
  // PDF that can be reached and still lists every PDF of the source.
  const missingLink = (id: string, name: string) => pdf(id, name, { path: `../Drive/${name}`, linked: { libraryRelativePath: `../Drive/${name}`, missing: true } });
  const reachableLink = (id: string, name: string) => pdf(id, name, { path: `../Drive/${name}`, linked: { libraryRelativePath: `../Drive/${name}` } });

  it("R480 e: a source with its missing linked PDF and the copy added beside it opens the copy, and lists both", async () => {
    serve({ assets: [missingLink("a1", "linked.pdf"), pdf("a2", "free copy.pdf")] });
    window.history.replaceState(null, "", "/reader?project=p1&source=s1");
    render(<Host />);
    expect((await screen.findByTestId("reader-screen")).textContent).toBe("p1|s1|a2|-|read-write");
    const radios = within(screen.getByRole("group", { name: "File" })).getAllByRole("radio");
    expect(radios.map((r) => r.closest("label")?.textContent)).toEqual(["linked.pdf", "free copy.pdf"]);
    expect(radios.map((r) => (r as HTMLInputElement).checked)).toEqual([false, true]);
    // Choosing the missing one opens it as asked (the screen then says what it says today).
    await userEvent.setup().click(radios[0]!);
    expect(window.location.search).toBe("?project=p1&source=s1&asset=a1");
    await waitFor(() => expect(screen.getByTestId("reader-screen").textContent).toBe("p1|s1|a1|-|read-write"));
  });

  it("R480 e: a linked PDF that can be reached is opened first, as before", async () => {
    serve({ assets: [reachableLink("a1", "linked.pdf"), pdf("a2", "free copy.pdf")] });
    window.history.replaceState(null, "", "/reader?project=p1&source=s1");
    render(<Host />);
    expect((await screen.findByTestId("reader-screen")).textContent).toBe("p1|s1|a1|-|read-write");
  });

  it("R480 e: a missing PDF asked for in the address is opened as asked", async () => {
    serve({ assets: [missingLink("a1", "linked.pdf"), pdf("a2", "free copy.pdf")] });
    window.history.replaceState(null, "", "/reader?project=p1&source=s1&asset=a1");
    render(<Host />);
    expect((await screen.findByTestId("reader-screen")).textContent).toBe("p1|s1|a1|-|read-write");
  });

  it("R480 e: when no PDF of the source can be reached, the first is opened as today; without the flag, too", async () => {
    serve({ assets: [missingLink("a1", "linked.pdf")] });
    window.history.replaceState(null, "", "/reader?project=p1&source=s1");
    render(<Host />);
    expect((await screen.findByTestId("reader-screen")).textContent).toBe("p1|s1|a1|-|read-write");
    expect(screen.queryByRole("group", { name: "File" })).toBeNull();
    cleanup();
    serve({ assets: [missingLink("a1", "one.pdf"), missingLink("a2", "two.pdf")] });
    render(<Host />);
    expect((await screen.findByTestId("reader-screen")).textContent).toBe("p1|s1|a1|-|read-write");
    cleanup();
    // An older service sends no flag: the first PDF, as today.
    serve({ assets: [pdf("a1", "linked.pdf", { path: "../Drive/linked.pdf", linked: { libraryRelativePath: "../Drive/linked.pdf" } }), pdf("a2", "free copy.pdf")] });
    render(<Host />);
    expect((await screen.findByTestId("reader-screen")).textContent).toBe("p1|s1|a1|-|read-write");
  });

  it("an address without a source says what to do", () => {
    window.history.replaceState(null, "", "/reader?project=p1");
    render(<Host />);
    expect(screen.getByText(/No source is named in this address/)).toBeTruthy();
  });
});
