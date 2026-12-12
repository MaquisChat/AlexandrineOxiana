import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { beforeEach, expect, it, vi } from "vitest";
import { COMMENTS_TEXT as words, type SavedCommentsResponse } from "@ao/shared";
import { Library } from "../screens/Library";
import { SourceDetail } from "../screens/SourceDetail";
import { mockBackground } from "../test/backgroundService";
import { CURRENT_RW, libraryHandlers, server, serviceError, SOURCE_FILE, testApi, url, useMockService } from "../test/service";

useMockService();
const asset = { ...SOURCE_FILE.assets[0]!, kind: "platform-comments", mime: "application/json" };
const path = url("/projects/:id/sources/:sid");
const comments = url("/projects/p1/sources/s1/comments");
const markup = "<img src=x onerror=alert(1)>";
const answer: SavedCommentsResponse = {
  capturedAt: "2026-01-01T02:00:00Z", timeZone: "America/Los_Angeles", total: 3, replies: 1, pseudonymized: false,
  comments: [
    { id: "c", parentId: "a", author: { kind: "uploader" }, text: "reply" },
    { id: "a", author: { kind: "name", text: "<b>Jane</b>" }, text: markup, at: "2025-12-31T01:00:00Z" },
    { id: "b", parentId: "missing", author: { kind: "unknown" }, text: "orphan" },
  ],
};
function props() {
  return { api: testApi(), projectId: "p1", sourceId: "s1", readOnly: true, onClose: vi.fn(), onLocked: vi.fn() };
}
beforeEach(() => {
  server.use(http.get(path, () => HttpResponse.json({ ...SOURCE_FILE, assets: [asset] })),
    http.get(url("/zotero/sync"), () => HttpResponse.json({ links: [] })),
    http.get(url("/projects/:id/sources/:sid/watch-origin"), () => HttpResponse.json({ origins: [] })),
    http.get(comments, () => HttpResponse.json(answer)), ...libraryHandlers());
});
const show = () => screen.findByRole("button", { name: words.show });

it("reads only on Show, renders authors and markup as text in thread order, and clears on Hide", async () => {
  const p = props();
  const reads = vi.fn();
  server.use(http.get(comments, () => { reads(); return HttpResponse.json(answer); }));
  render(<SourceDetail {...p} />);
  const toggle = await show();
  const section = screen.getByRole("region", { name: words.heading });
  expect(section.compareDocumentPosition(screen.getByRole("heading", { name: "Files" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(reads).not.toHaveBeenCalled();
  fireEvent.click(toggle);
  const view = within(section);
  expect((await view.findByText(markup)).getAttribute("dir")).toBe("auto");
  expect(view.getAllByText("<b>Jane</b>").map(node => node.getAttribute("dir"))).toEqual(["auto", "auto"]);
  expect(section.querySelector("img,b")).toBeNull();
  expect(view.getByText(words.notice("31 Dec 2025"))).toBeTruthy();
  expect(view.getByText(/30 Dec 2025, 17:00/)).toBeTruthy();
  expect(view.getByText("3 comments, 1 of them replies")).toBeTruthy();
  const rows = view.getAllByRole("listitem");
  expect(rows.map(row => row.textContent)).toEqual([expect.stringContaining(markup), expect.stringContaining("In reply to <b>Jane</b>"), expect.stringContaining("orphan")]);
  expect(rows[1]?.textContent).toContain(words.uploader);
  expect(rows[2]?.textContent).toContain(words.unknown);
  expect(rows[2]?.textContent).not.toContain("In reply");
  fireEvent.click(view.getByRole("button", { name: words.hide, expanded: true }));
  expect(section.textContent).not.toContain(markup);
  expect(reads).toHaveBeenCalledTimes(1);
});

it("opens a comment hit, numbers names, and bounds the depth of a 2,000-row chain with a cycle", async () => {
  const rows = Array.from({ length: 2000 }, (_, i) => ({
    id: String(i), parentId: String(i ? i - 1 : 1999), text: "row " + i, author: { kind: "number", n: i + 1 },
  }));
  server.use(http.get(comments, () => HttpResponse.json({ ...answer, pseudonymized: true, total: 2001, comments: rows })));
  render(<SourceDetail {...props()} openComments />);
  const section = await screen.findByRole("region", { name: words.heading });
  await waitFor(() => expect(section.textContent).toContain("row 1999"));
  expect(section.querySelectorAll("li")).toHaveLength(2000);
  expect(section.querySelector("li li")).toBeNull();
  for (const text of ["Commenter 1", "Commenter 2000", "31 Dec 2025", words.pseudonymized, "The first 2,000 of 2001 comments are shown."]) {
    expect(section.textContent).toContain(text);
  }
  expect(section.textContent).not.toMatch(/searchable|shown as they were saved/);
});

it("does not offer comments on destroyed files or derived copies", async () => {
  server.use(http.get(path, () => HttpResponse.json({ ...SOURCE_FILE, assets: [{ ...asset, status: "destroyed" }, { ...asset, id: "a2", role: "derived" }] })));
  render(<SourceDetail {...props()} openComments />);
  await screen.findByRole("heading", { name: "Files" });
  expect(screen.queryByText(words.heading)).toBeNull();
});

it("reports a lock to the shell and suppresses raw failure messages", async () => {
  const p = props();
  server.use(http.get(comments, () => serviceError(423, "PROJECT_LOCKED", "secret")));
  render(<SourceDetail {...p} openComments />);
  await waitFor(() => expect(p.onLocked).toHaveBeenCalledTimes(1));
  expect(screen.queryByText(/secret/)).toBeNull();
  server.use(http.get(comments, () => serviceError(500, "COMMENTS_UNREADABLE", "secret")));
  fireEvent.click(await show());
  expect(await screen.findByText(words.unreadable)).toBeTruthy();
  expect(screen.queryByText(/secret/)).toBeNull();
});

it("hiding while reading aborts and discards an answer that ignored cancellation", async () => {
  const p = props();
  let finish!: (data: SavedCommentsResponse) => void;
  const delayed = new Promise<SavedCommentsResponse>(resolve => { finish = resolve; });
  const read = vi.spyOn(p.api.sources, "comments").mockReturnValueOnce(delayed);
  render(<SourceDetail {...p} openComments />);
  await screen.findByText(words.loading);
  fireEvent.click(screen.getByRole("button", { name: words.hide }));
  expect(read.mock.calls[0]?.[2].aborted).toBe(true);
  await act(async () => finish(answer));
  expect(screen.queryByText(markup)).toBeNull();
});

it("drops comments on refresh and project or source switches", async () => {
  const p = props();
  server.use(http.get(url("/projects/:id/sources/:sid/comments"), () => HttpResponse.json(answer)));
  const { rerender } = render(<SourceDetail {...p} />);
  for (const next of [{ refreshKey: 1 }, { refreshKey: 1, sourceId: "s2" }, { refreshKey: 1, sourceId: "s2", projectId: "p2" }]) {
    fireEvent.click(await show());
    await screen.findByText(markup);
    rerender(<SourceDetail {...p} {...next} />);
    expect(screen.queryByText(markup)).toBeNull();
  }
});

it("a policy or lock frame, another library with the same IDs and closure revoke the view", async () => {
  const feed = mockBackground({});
  server.use(...feed.handlers);
  const p = props();
  render(<Library api={p.api} current={{ ...CURRENT_RW, mode: "read-write" }} />);
  await waitFor(() => expect(feed.streams()).toBe(1));
  const state = (data: object) => act(() => feed.emit(data as never, "library.state"));
  state({ ...CURRENT_RW, open: true });
  fireEvent.click(await screen.findByRole("button", { name: "Ethnography at Work" }));
  fireEvent.click(await show());
  await screen.findByText(markup);
  let finish!: (data: SavedCommentsResponse) => void;
  const delayed = new Promise<SavedCommentsResponse>(resolve => { finish = resolve; });
  const read = vi.spyOn(p.api.sources, "comments").mockReturnValueOnce(delayed);
  state({ ...CURRENT_RW, open: true });
  await screen.findByText(words.loading);
  expect(screen.queryByText(markup)).toBeNull();
  read.mockResolvedValueOnce({ ...answer, pseudonymized: true, comments: [
    { id: "x", text: "new view", author: { kind: "number", n: 1 } },
  ] });
  state({ ...CURRENT_RW, open: true });
  await waitFor(() => expect(read.mock.calls[0]?.[2].aborted).toBe(true));
  await act(async () => finish(answer));
  expect(screen.queryByText(markup)).toBeNull();
  await screen.findByText("new view");
  state({ open: true, libraryId: "different" });
  await waitFor(() => expect(screen.queryByText(words.heading)).toBeNull());
  state({ ...CURRENT_RW, open: true });
  fireEvent.click(await show());
  await screen.findByText(markup);
  state({ open: false });
  await waitFor(() => expect(screen.queryByText(words.heading)).toBeNull());
});

it("hiding a comment hit survives a fresh library frame", async () => {
  const p = props();
  const { rerender } = render(<SourceDetail {...p} openComments commentAccess={1} />);
  await screen.findByText(markup);
  fireEvent.click(screen.getByRole("button", { name: words.hide }));
  rerender(<SourceDetail {...p} openComments commentAccess={2} />);
  expect(screen.getByRole("button", { name: words.show })).toBeTruthy();
});

it("an empty capture removes the section without claiming damage", async () => {
  server.use(http.get(comments, () => serviceError(404, "NO_COMMENTS", "empty")));
  render(<SourceDetail {...props()} openComments />);
  await screen.findByRole("heading", { name: "Files" });
  await waitFor(() => expect(screen.queryByText(words.heading)).toBeNull());
  expect(screen.queryByText(words.unreadable)).toBeNull();
});

it("keeps a dismissed hit closed through record refreshes until the title is clicked again", async () => {
  const p = props();
  const read = vi.spyOn(p.api.sources, "comments");
  const { rerender } = render(<SourceDetail {...p} openComments refreshKey={1} />);
  await screen.findByText(markup);
  fireEvent.click(screen.getByRole("button", { name: words.hide }));
  rerender(<SourceDetail {...p} openComments refreshKey={2} />);
  await screen.findByRole("region", { name: words.heading });
  expect(read).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: words.show })).toBeTruthy();
  expect(screen.queryByText(markup)).toBeNull();

  rerender(<SourceDetail {...p} openComments refreshKey={2} readAgain={1} />);
  await screen.findByText(markup);
  expect(read).toHaveBeenCalledTimes(2);
});

it("does not read a dismissed hit on reconnect, but allows Show and a new search hit", async () => {
  const p = props();
  const read = vi.spyOn(p.api.sources, "comments");
  const { rerender } = render(<SourceDetail {...p} openComments commentAccess={1} />);
  await screen.findByText(markup);
  fireEvent.click(screen.getByRole("button", { name: words.hide }));
  rerender(<SourceDetail {...p} openComments commentAccess={null} />);
  expect(screen.queryByText(words.heading)).toBeNull();
  rerender(<SourceDetail {...p} openComments commentAccess={2} />);
  expect(read).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(markup)).toBeNull();

  fireEvent.click(await show());
  await screen.findByText(markup);
  fireEvent.click(screen.getByRole("button", { name: words.hide }));
  rerender(<SourceDetail {...p} openComments={false} commentAccess={2} />);
  await show();
  rerender(<SourceDetail {...p} openComments commentAccess={2} />);
  await screen.findByText(markup);
  expect(read).toHaveBeenCalledTimes(3);
  rerender(<SourceDetail {...p} openComments={false} commentAccess={2} />);
  expect(screen.queryByText(markup)).toBeNull();
  await show();
});
