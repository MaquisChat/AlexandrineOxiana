import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { CURRENT_RW, libraryHandlers, server, SOURCE_FILE, testApi, url, useMockService } from "../test/service";
import { mockBackground } from "../test/backgroundService";
import { Library } from "./Library";

useMockService();

/** FR-853: a click on the title of the source whose panel is open reads that source again. */
describe("FR-853: the title of the source whose panel is open", () => {
  function open(onRead: () => unknown = () => SOURCE_FILE) {
    let reads = 0;
    server.use(
      http.get(url("/projects/:id/sources/:sid"), () => {
        reads++;
        return HttpResponse.json(onRead() as Record<string, unknown>);
      }),
      ...mockBackground({}).handlers,
      ...libraryHandlers(),
      http.get(url("/zotero/sync"), () => HttpResponse.json({ links: [] })),
    );
    render(<Library api={testApi()} current={CURRENT_RW as never} />);
    return { reads: () => reads };
  }
  const title = () => screen.findByRole("button", { name: "Ethnography at Work" });

  it("a second click on the same title reads the source again and the panel shows the new state", async () => {
    let publisher = "First House";
    const seen = open(() => ({ ...SOURCE_FILE, source: { ...SOURCE_FILE.source, publisher } }));
    const user = userEvent.setup();
    await user.click(await title());
    await screen.findByRole("heading", { name: "Ethnography at Work" });
    await waitFor(() => expect(seen.reads()).toBe(1));
    publisher = "Second House";
    await user.click(await title());
    await waitFor(() => expect(seen.reads()).toBe(2));
    expect(await screen.findByText(/Second House/)).toBeTruthy();
  });

  it("with the Edit details form open, the click reads nothing and the typed words stay", async () => {
    const seen = open();
    const user = userEvent.setup();
    await user.click(await title());
    await user.click(await screen.findByRole("button", { name: "Edit details" }));
    const field = screen.getByLabelText("Title");
    await user.type(field, " (typed)");
    await waitFor(() => expect(seen.reads()).toBe(1));
    await user.click(await title());
    await new Promise((r) => setTimeout(r, 50));
    expect(seen.reads()).toBe(1);
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toMatch(/\(typed\)$/);
  });
});
