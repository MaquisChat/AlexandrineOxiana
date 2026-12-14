import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import { libraryHref, navigate, useLocation } from "../navigation";
import { libraryHandlers, PROJECTS, server, serviceError, SOURCE_FILE, testClient, url, useMockService } from "../test/service";
import { LibraryRoutes } from "./library";

useMockService();
afterEach(() => window.history.replaceState(null, "", "/"));

const pid = "019a6f00-0000-7000-8000-000000000001";
const locked = "019a6f00-0000-7000-8000-000000000002";
const sid = "019a6f00-0000-7000-8000-000000000abc";
const saved = libraryHref(pid) + "&source=" + sid;

function open(href: string) {
  const reads: string[][] = [];
  server.use(
    http.get(url("/tools"), () => serviceError(403, "FORBIDDEN", "The tools are managed from the desktop app.")),
    http.get(url("/zotero/sync"), () => HttpResponse.json({ links: [] })),
    http.get(url("/projects/:id/untranscribed"), () => HttpResponse.json({ count: 0, soundSeconds: 0, unknownLengths: 0 })),
    http.get(url("/projects"), () => HttpResponse.json({ projects: [
      { ...PROJECTS.projects[0], id: pid },
      { ...PROJECTS.projects[1], id: locked },
    ] })),
    http.get(url("/projects/:id/sources/:sid"), ({ params }) => {
      reads.push([String(params.id), String(params.sid)]);
      return HttpResponse.json({
        ...SOURCE_FILE,
        source: { ...SOURCE_FILE.source, type: "webpage", id: sid, projectIds: [pid], provenance: { captureMethod: "page_fetch" },
          title: { variants: [{ value: "Saved page" }] } },
        assets: [],
      });
    }),
    http.get(url("/projects/:id/sources/:sid/watch-origin"), () => HttpResponse.json({ origins: [] })),
    ...libraryHandlers(),
  );
  const client = testClient();
  function Route() {
    return <LibraryRoutes client={client} loc={useLocation()} />;
  }
  window.history.replaceState(null, "", href);
  render(<Route />);
  return reads;
}

describe("Show it in the library", () => {
  it("opens and focuses the saved source even outside the first results, consuming the link once", async () => {
    const user = userEvent.setup();
    const reads = open(saved + "&keep=1");
    await screen.findByRole("heading", { name: "Saved page" });
    const details = screen.getByRole("region", { name: "Source details" });
    expect(details.contains(document.activeElement)).toBe(true);
    expect(reads).toEqual([[pid, sid]]);
    expect(window.location.search).toBe(`?project=${pid}&keep=1`);
    await user.click(within(details).getByRole("button", { name: "Close" }));
    await act(async () => navigate(window.location.pathname + window.location.search, { replace: true }));
    expect(screen.queryByRole("region", { name: "Source details" })).toBeNull();
    expect(reads).toEqual([[pid, sid]]);
    await act(async () => navigate(saved));
    await screen.findByRole("heading", { name: "Saved page" });
    expect(reads).toEqual([[pid, sid], [pid, sid]]);
  });

  it("FR-151: reselecting the current project still follows a later address into a locked project", async () => {
    const reads = open(saved);
    await screen.findByRole("heading", { name: "Saved page" });
    await userEvent.setup().click(screen.getByRole("button", { name: /Dissertation/ }));
    await act(async () => navigate(libraryHref(locked) + "&source=" + sid));
    expect(screen.queryByRole("region", { name: /Attach files/ })).toBeNull();
    expect(screen.queryByRole("region", { name: "Source details" })).toBeNull();
    expect(screen.getByLabelText("Passphrase or recovery code")).toBeTruthy();
    expect(window.location.search).toBe(`?project=${locked}`);
    expect(reads).toEqual([[pid, sid]]);
  });

  it("refocuses open details only when the link is followed again", async () => {
    open(saved);
    await screen.findByRole("heading", { name: "Saved page" });
    const project = screen.getByRole("button", { name: /Dissertation/ });
    project.focus();
    await act(async () => navigate(libraryHref(pid), { replace: true }));
    expect(document.activeElement).toBe(project);
    await act(async () => navigate(saved));
    expect(screen.getByRole("region", { name: "Source details" }).contains(document.activeElement)).toBe(true);
    expect(window.location.search).toBe(`?project=${pid}`);
  });

  it("consumes a source for an unknown project while keeping the unknown address and no drop target", async () => {
    const reads = open(libraryHref(sid) + "&source=" + sid + "&keep=1");
    await screen.findByText(/project named in the address is not/);
    expect(screen.queryByRole("region", { name: /Attach files/ })).toBeNull();
    expect(window.location.search).toBe(`?project=${sid}&keep=1`);
    expect(reads).toEqual([]);
  });

  it("drops a locked project's source instead of opening it under the next project", async () => {
    const user = userEvent.setup();
    const reads = open(libraryHref(locked) + "&source=" + sid);
    await screen.findByLabelText("Passphrase or recovery code");
    expect(window.location.search).toBe(`?project=${locked}`);
    await user.click(screen.getByRole("button", { name: /Dissertation/ }));
    await screen.findByRole("button", { name: "Ethnography at Work" });
    expect(screen.queryByRole("region", { name: "Source details" })).toBeNull();
    expect(reads).toEqual([]);
  });

  it.each([
    "/?source=" + sid,
    libraryHref(pid) + "&source=" + sid.toUpperCase(),
    libraryHref(pid) + "&source=..",
    saved + "&source=" + sid,
    saved + "&project=" + locked,
  ])("ignores an unscoped, noncanonical or ambiguous link %s", async (href) => {
    const reads = open(href);
    await screen.findByRole("button", { name: "Ethnography at Work" });
    expect(screen.queryByRole("region", { name: "Source details" })).toBeNull();
    expect(reads).toEqual([]);
    expect(window.location.search).toBe(`?project=${pid}`);
  });
});
