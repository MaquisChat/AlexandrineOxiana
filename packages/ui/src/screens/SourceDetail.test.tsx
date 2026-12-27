import { COMMENTS_TEXT } from "@ao/shared";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { server, serviceError, SOURCE_FILE, STYLES, testApi, TOKEN, url, useMockService } from "../test/service";
import {
  CROSSREF,
  FIELD_CREATORS_UNVERIFIED,
  FIELD_DOI_CONFIRMED,
  FIELD_ISSUED_CONFLICT,
  FIELD_PUBLISHER_SINGLE,
  FIELD_TITLE_VERIFIED,
  FIELDS,
  installBlobUrls,
  PICTURE_SOURCE,
  pictureResponse,
  PROXY_FAILED_SOURCE,
  sourceHandlers,
  TRANSCRIPT_SOURCE,
  VERIFIED_SOURCE,
  withFields,
} from "../test/verification";
import { FIELD_LABELS as CORE_FIELD_LABELS } from "@ao/core/verify/checks";
import { CollectionTree } from "../components/CollectionTree";
import { FIELD_LABELS, SourceDetail } from "./SourceDetail";

useMockService();

// Task W9: the details also ask where the source came from; by default it came from no watched folder.
beforeEach(() => {
  server.use(http.get(url("/projects/:id/sources/:sid/watch-origin"), () => HttpResponse.json({ origins: [] })));
});

const handlers = () => [http.get(url("/projects/:id/sources/:sid"), () => HttpResponse.json(SOURCE_FILE)), http.get(url("/styles"), () => HttpResponse.json(STYLES))];

// Task 69 (M2): the date is shown in the researcher's own time zone, so the expected day comes from
// the machine's zone (getDate, not the formatter under test). Mid-November keeps month and year the
// same in every zone, so the test checks the local day and the wording wherever it runs.
const NOTICED_AT = "2026-11-15T12:00:00.000Z";
const NOTICED_TEXT = `No longer available at its source, noticed on Nov ${new Date(NOTICED_AT).getDate()}, 2026`;

describe("SourceDetail", () => {
  it("shows the source's details and files, with user text marked dir=auto", async () => {
    server.use(...handlers());
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
    const region = await screen.findByRole("region", { name: "Source details" });
    const title = await within(region).findByRole("heading", { name: "Ethnography at Work" });
    expect(title.querySelector("[dir=auto]") ?? title.closest("[dir=auto]")).toBeTruthy();
    expect(within(region).getByText("Smith, Jane")).toBeTruthy();
    expect(within(region).getByText("10.1000/xyz")).toBeTruthy();
    expect(within(region).getByText("smith-2019.pdf")).toBeTruthy();
  });

  it("shows where the source came from when it came from a watched folder (Task W9)", async () => {
    server.use(
      ...handlers(),
      http.get(url("/projects/:id/sources/:sid/watch-origin"), () =>
        HttpResponse.json({ origins: [{ watchId: "w1", folderLabel: "Fieldwork", folderRemoved: false, file: "smith-2019.pdf", state: "in-library", presence: "unknown" }] }),
      ),
    );
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
    const origin = await screen.findByRole("region", { name: "Watched folder" });
    expect(origin.textContent).toContain("Came from the watched folder “Fieldwork” as “smith-2019.pdf”.");
  });

  it("after \"Bring in the new version\" the source's files are read again and the new file is in the list (R239 a)", async () => {
    let added = false;
    const withNew = { ...SOURCE_FILE, assets: [...SOURCE_FILE.assets, { ...SOURCE_FILE.assets[0]!, id: "a2", path: "Dissertation/Sources/s1/smith-2019-v2.pdf" }] };
    server.use(
      http.get(url("/projects/:id/sources/:sid"), () => HttpResponse.json(added ? withNew : SOURCE_FILE)),
      http.get(url("/styles"), () => HttpResponse.json(STYLES)),
      http.get(url("/projects/:id/sources/:sid/watch-origin"), () =>
        HttpResponse.json({ origins: [{ watchId: "w1", folderLabel: "Fieldwork", folderRemoved: false, file: "smith-2019.pdf", state: added ? "in-library" : "changed", presence: added ? "unknown" : "local" }] }),
      ),
      http.post(url("/projects/:id/sources/:sid/watch-origin/action"), () => {
        added = true;
        return HttpResponse.json({ done: "attached", sourceId: "s1" });
      }),
    );
    const onChanged = vi.fn();
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} onChanged={onChanged} />);
    const region = await screen.findByRole("region", { name: "Source details" });
    const files = async () => (await within(region).findByRole("heading", { name: "Files" })).nextElementSibling as HTMLElement;
    expect(within(await files()).getAllByRole("listitem")).toHaveLength(1);
    await userEvent.click(await within(region).findByRole("button", { name: /^Bring in the new version/ }));
    await waitFor(async () => expect(within(await files()).getAllByRole("listitem")).toHaveLength(2));
    expect(within(region).getByText("smith-2019-v2.pdf")).toBeTruthy();
    // The parent (the library list) is told once (N3).
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("says in words that the source is no longer available at its source, with the date noticed; nothing while it is available (Task 69, D17)", async () => {
    const gone = { ...SOURCE_FILE, source: { ...SOURCE_FILE.source, availability: { status: "unavailable-on-platform", firstNoticedAt: NOTICED_AT } } };
    server.use(http.get(url("/projects/:id/sources/:sid"), () => HttpResponse.json(gone)), http.get(url("/styles"), () => HttpResponse.json(STYLES)));
    const { unmount } = render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
    const region = await screen.findByRole("region", { name: "Source details" });
    const mark = await within(region).findByRole("note", { name: NOTICED_TEXT });
    expect(mark.textContent).toBe(NOTICED_TEXT);
    unmount();

    const here = { ...SOURCE_FILE, source: { ...SOURCE_FILE.source, availability: { status: "available" } } };
    server.use(http.get(url("/projects/:id/sources/:sid"), () => HttpResponse.json(here)));
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
    const region2 = await screen.findByRole("region", { name: "Source details" });
    await within(region2).findByRole("heading", { name: "Ethnography at Work" });
    expect(within(region2).queryByText(/no longer available/i)).toBeNull();
  });

  it("the title heading itself takes its direction from the text (D7): an Arabic title's heading is dir=auto, not only its inline text", async () => {
    const arabic = { ...SOURCE_FILE, source: { ...SOURCE_FILE.source, title: { variants: [{ lang: "ar", kind: "original", value: "دراسة ميدانية في القاهرة" }] } } };
    server.use(http.get(url("/projects/:id/sources/:sid"), () => HttpResponse.json(arabic)), http.get(url("/styles"), () => HttpResponse.json(STYLES)));
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
    const heading = await screen.findByRole("heading", { level: 2, name: "دراسة ميدانية في القاهرة" });
    expect(heading.getAttribute("dir")).toBe("auto");
    expect(heading.getAttribute("lang")).toBe("ar");
  });

  it("edits the title through PATCH, keeping the other title variants", async () => {
    let body: { title?: { variants: Array<{ value: string }> } } = {};
    server.use(
      ...handlers(),
      http.patch(url("/projects/:id/sources/:sid"), async ({ request }) => {
        body = (await request.json()) as typeof body;
        return HttpResponse.json({ ...SOURCE_FILE, source: { ...SOURCE_FILE.source, title: body.title } });
      }),
    );
    const onChanged = vi.fn();
    const user = userEvent.setup();
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} onChanged={onChanged} />);
    await user.click(await screen.findByRole("button", { name: "Edit details" }));
    const field = screen.getByLabelText("Title");
    await user.clear(field);
    await user.type(field, "Ethnography at Work, revised");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(body.title?.variants[0]).toEqual({ lang: "en", kind: "original", value: "Ethnography at Work, revised" });
    expect(await screen.findByRole("heading", { name: "Ethnography at Work, revised" })).toBeTruthy();
  });

  it("read-only: editing is off", async () => {
    server.use(...handlers());
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly onClose={vi.fn()} />);
    expect(((await screen.findByRole("button", { name: "Edit details" })) as HTMLButtonElement).disabled).toBe(true);
  });

  it("the library turning read-only mid-edit disables Save", async () => {
    server.use(...handlers());
    const user = userEvent.setup();
    const { rerender } = render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: "Edit details" }));
    rerender(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly onClose={vi.fn()} />);
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("citation key and date are user text (dir=auto)", async () => {
    server.use(...handlers());
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
    expect((await screen.findByText("smith2019")).closest("[dir=auto]")).toBeTruthy();
    expect(screen.getByText("2019").closest("[dir=auto]")).toBeTruthy();
  });
});

// ---- Task 34d: verification badges, recheck, pictures, background work, transcript link ----

const second = (fields = [FIELD_PUBLISHER_SINGLE]) => withFields(fields, { source: { ...SOURCE_FILE.source, id: "s2", title: { variants: [{ value: "Second source" }] } } });

describe("SourceDetail: verification (Task 34d)", () => {
  it("shows a badge beside each checked field, with the field and status in its name", async () => {
    server.use(...sourceHandlers(VERIFIED_SOURCE));
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
    const region = await screen.findByRole("region", { name: "Source details" });
    expect(await within(region).findByRole("button", { name: "Title: Verified" })).toBeTruthy();
    expect(within(region).getByRole("button", { name: "Creators: Unverified" })).toBeTruthy();
    expect(within(region).getByRole("button", { name: "Publication date: Conflict" })).toBeTruthy();
    expect(within(region).getByRole("button", { name: "Publisher: Single source" })).toBeTruthy();
    expect(within(region).getByRole("button", { name: "DOI: Confirmed by you" })).toBeTruthy();
    // The heading keeps its own name (the badge sits beside it, not inside it).
    expect(within(region).getByRole("heading", { level: 2, name: "Ethnography at Work" })).toBeTruthy();
  });

  it("a checked field the details do not list (here a missing container) is listed with its badge", async () => {
    const container = { field: "/container", status: "unverified" as const, checks: ["present"], reason: "Container (journal or site name) is missing.", evidence: [] };
    server.use(...sourceHandlers(withFields([...FIELDS, container])));
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
    expect(await screen.findByRole("button", { name: "Container (journal or site name): Unverified" })).toBeTruthy();
  });

  it("choosing a conflicting value posts the researcher's confirmation and the badge then says Confirmed by you", async () => {
    let body: unknown;
    server.use(
      ...sourceHandlers(VERIFIED_SOURCE),
      http.patch(url("/projects/:id/sources/:sid/fields"), async ({ request }) => {
        body = await request.json();
        const issued = { field: "/issued", status: "user-confirmed" as const, checks: ["user"], evidence: FIELD_ISSUED_CONFLICT.evidence };
        return HttpResponse.json(withFields([FIELD_CREATORS_UNVERIFIED, FIELD_DOI_CONFIRMED, issued, FIELD_PUBLISHER_SINGLE, FIELD_TITLE_VERIFIED], { source: { ...SOURCE_FILE.source, issued: "2018" } }));
      }),
    );
    const user = userEvent.setup();
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: "Publication date: Conflict" }));
    await user.click(screen.getByRole("radio", { name: /2018/ }));
    await user.click(screen.getByRole("button", { name: "Confirm this value" }));
    const confirmed = await screen.findByRole("button", { name: "Publication date: Confirmed by you" });
    expect(body).toEqual({ field: "/issued", value: "2018" });
    // R145: focus is back on the badge (re-rendered with its new status), and the page is no longer inert.
    await waitFor(() => expect(document.activeElement).toBe(confirmed));
    expect(document.querySelector("[inert]")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("confirming a missing field moves its badge to the field's own row, and focus follows it there (re-review N1, R145)", async () => {
    const missing = { field: "/publisher", status: "unverified" as const, checks: ["present"], reason: "Publisher is missing.", evidence: [] };
    const noPublisher = { ...SOURCE_FILE.source, publisher: undefined };
    server.use(
      ...sourceHandlers(withFields([FIELD_TITLE_VERIFIED, missing], { source: noPublisher })),
      http.patch(url("/projects/:id/sources/:sid/fields"), async () => {
        const confirmed = { field: "/publisher", status: "user-confirmed" as const, checks: ["user"], evidence: [{ value: "Polity", from: { kind: "user", label: "the researcher" }, at: "2026-11-12T09:00:00.000Z" }] };
        return HttpResponse.json(withFields([FIELD_TITLE_VERIFIED, confirmed], { source: { ...SOURCE_FILE.source, publisher: "Polity" } }));
      }),
    );
    const user = userEvent.setup();
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
    const opener = await screen.findByRole("button", { name: "Publisher: Unverified" });
    // Close without confirming: focus returns to the badge that opened the dialog.
    await user.click(opener);
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(document.activeElement).toBe(opener));
    await user.click(opener);
    await user.type(screen.getByLabelText("Your value"), "Polity{Enter}");
    const confirmed = await screen.findByRole("button", { name: "Publisher: Confirmed by you" });
    expect(confirmed).not.toBe(opener);
    await waitFor(() => expect(document.activeElement).toBe(confirmed));
    expect(document.querySelector("[inert]")).toBeNull();
  });

  it("a DOI is confirmed through the field route under its own key (R149), and its badge then says Confirmed by you", async () => {
    let body: unknown;
    const doiUnverified = { ...FIELD_DOI_CONFIRMED, status: "unverified" as const, reason: "The DOI could not be checked." };
    server.use(
      ...sourceHandlers(withFields([doiUnverified])),
      http.patch(url("/projects/:id/sources/:sid/fields"), async ({ request }) => {
        body = await request.json();
        return HttpResponse.json(withFields([FIELD_DOI_CONFIRMED]));
      }),
    );
    const user = userEvent.setup();
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: "DOI: Unverified" }));
    await user.click(screen.getByRole("button", { name: "Confirm this value" }));
    expect(await screen.findByRole("button", { name: "DOI: Confirmed by you" })).toBeTruthy();
    expect(body).toEqual({ field: "/identifiers/doi", value: "10.1000/xyz" });
  });

  it("a confirm the service refuses is explained in plain words; the popover and the choice stay", async () => {
    server.use(...sourceHandlers(VERIFIED_SOURCE), http.patch(url("/projects/:id/sources/:sid/fields"), () => serviceError(409, "READ_ONLY", "The library is read-only.")));
    const user = userEvent.setup();
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: "Publication date: Conflict" }));
    await user.click(screen.getByRole("radio", { name: /2018/ }));
    await user.click(screen.getByRole("button", { name: "Confirm this value" }));
    const alert = await within(screen.getByRole("dialog")).findByRole("alert");
    expect(alert.textContent).toContain("This library is read-only, so nothing was changed.");
    expect(alert.textContent).not.toContain("{");
    expect((screen.getByRole("radio", { name: /2018/ }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole("button", { name: "Publication date: Conflict" })).toBeTruthy();
  });

  it("a confirm refused because the project was locked returns to the unlock screen", async () => {
    server.use(...sourceHandlers(VERIFIED_SOURCE), http.patch(url("/projects/:id/sources/:sid/fields"), () => serviceError(423, "PROJECT_LOCKED", "This project is locked.")));
    const onLocked = vi.fn();
    const user = userEvent.setup();
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} onLocked={onLocked} />);
    await user.click(await screen.findByRole("button", { name: "Publisher: Single source" }));
    await user.click(screen.getByRole("button", { name: "Confirm this value" }));
    await waitFor(() => expect(onLocked).toHaveBeenCalled());
  });

  it("Recheck calls the route and re-renders the badges; the button is off while it runs", async () => {
    let calls = 0;
    let release: () => void = () => {};
    server.use(
      ...sourceHandlers(VERIFIED_SOURCE),
      http.post(url("/projects/:id/sources/:sid/recheck"), async () => {
        calls++;
        await new Promise<void>((r) => (release = r));
        return HttpResponse.json(withFields([{ ...FIELD_TITLE_VERIFIED, status: "conflict", reason: "The DOI resolves to a different work." }]));
      }),
    );
    const onChanged = vi.fn();
    const user = userEvent.setup();
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} onChanged={onChanged} />);
    await screen.findByRole("button", { name: "Title: Verified" });
    await user.click(screen.getByRole("button", { name: "Recheck" }));
    const busy = await screen.findByRole("button", { name: "Rechecking…" });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    await user.click(busy);
    release();
    expect(await screen.findByRole("button", { name: "Title: Conflict" })).toBeTruthy();
    expect(calls).toBe(1);
    expect(screen.getByText(/Rechecked\./)).toBeTruthy();
    expect(onChanged).toHaveBeenCalled();
  });

  it("Recheck is off in a read-only library", async () => {
    server.use(...sourceHandlers(VERIFIED_SOURCE));
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly onClose={vi.fn()} />);
    expect(((await screen.findByRole("button", { name: "Recheck" })) as HTMLButtonElement).disabled).toBe(true);
  });

  it("a failed recheck says why and keeps the badges", async () => {
    server.use(...sourceHandlers(VERIFIED_SOURCE), http.post(url("/projects/:id/sources/:sid/recheck"), () => serviceError(503, "UNAVAILABLE", "x")));
    const user = userEvent.setup();
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: "Recheck" }));
    expect((await screen.findByRole("alert")).textContent).toBe("x");
    expect(screen.getByRole("button", { name: "Title: Verified" })).toBeTruthy();
  });

  it("a recheck result that arrives after another source was opened is dropped", async () => {
    let release: () => void = () => {};
    server.use(
      http.get(url("/projects/:id/sources/:sid"), ({ params }) => HttpResponse.json(params.sid === "s2" ? second() : VERIFIED_SOURCE)),
      http.get(url("/styles"), () => HttpResponse.json(STYLES)),
      http.post(url("/projects/:id/sources/:sid/recheck"), async () => {
        await new Promise<void>((r) => (release = r));
        return HttpResponse.json(withFields([{ ...FIELD_TITLE_VERIFIED, status: "conflict" }]));
      }),
    );
    const user = userEvent.setup();
    const { rerender } = render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: "Recheck" }));
    rerender(<SourceDetail api={testApi()} projectId="p1" sourceId="s2" readOnly={false} onClose={vi.fn()} />);
    await screen.findByRole("heading", { name: "Second source" });
    release();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByRole("heading", { name: "Second source" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Title: Conflict" })).toBeNull();
    expect(screen.queryByText(/Rechecked\./)).toBeNull();
    expect((screen.getByRole("button", { name: "Recheck" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("evidence read for a source that is no longer shown is dropped", async () => {
    let releaseS1: (() => void) | undefined;
    server.use(
      http.get(url("/projects/:id/sources/:sid"), async ({ params }) => {
        if (params.sid === "s1") await new Promise<void>((r) => (releaseS1 = r));
        return HttpResponse.json(params.sid === "s2" ? second() : VERIFIED_SOURCE);
      }),
      http.get(url("/styles"), () => HttpResponse.json(STYLES)),
    );
    const { rerender } = render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
    await waitFor(() => expect(releaseS1).toBeDefined());
    rerender(<SourceDetail api={testApi()} projectId="p1" sourceId="s2" readOnly={false} onClose={vi.fn()} />);
    await screen.findByRole("heading", { name: "Second source" });
    releaseS1!();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByRole("heading", { name: "Second source" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Title: Verified" })).toBeNull();
  });

  it("reads the source again when refreshKey changes (a project recheck finished), and the badges follow", async () => {
    let reads = 0;
    server.use(
      http.get(url("/projects/:id/sources/:sid"), () => {
        reads++;
        return HttpResponse.json(reads === 1 ? VERIFIED_SOURCE : withFields([{ ...FIELD_TITLE_VERIFIED, status: "unverified" }]));
      }),
      http.get(url("/styles"), () => HttpResponse.json(STYLES)),
    );
    const { rerender } = render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} refreshKey={0} />);
    await screen.findByRole("button", { name: "Title: Verified" });
    rerender(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} refreshKey={1} />);
    expect(await screen.findByRole("button", { name: "Title: Unverified" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Ethnography at Work" })).toBeTruthy();
  });

  it("R137: the badges come from the record's field checks only; a source with no review item waiting still shows its conflict, never 'confirmed by you'", async () => {
    // The library row of s1 says no review is waiting (SOURCES: needsReview false); its date still conflicts.
    server.use(...sourceHandlers(withFields([FIELD_ISSUED_CONFLICT])));
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
    expect(await screen.findByRole("button", { name: "Publication date: Conflict" })).toBeTruthy();
    expect(screen.queryByText("Confirmed by you")).toBeNull();
  });
});

describe("SourceDetail: pictures (R135: read with the token, shown as blobs)", () => {
  let blobs: ReturnType<typeof installBlobUrls>;
  beforeEach(() => {
    blobs = installBlobUrls();
  });
  afterEach(() => blobs.restore());

  it("a saved web page shows its screenshot first and links to the original page PDF", async () => {
    server.use(...sourceHandlers({
      ...PICTURE_SOURCE,
      source: { ...PICTURE_SOURCE.source, type: "webpage", provenance: { captureMethod: "page_fetch" } },
      assets: [...PICTURE_SOURCE.assets, { ...SOURCE_FILE.assets[0], kind: "page-pdf" }],
    }));
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
    const link = await screen.findByRole("link", { name: "Read the PDF" });
    expect(link.getAttribute("href")).toBe("/reader?project=p1&source=s1");
    await waitFor(() => expect(screen.getAllByRole("img")).toHaveLength(2));
    expect(screen.getAllByRole("img").map(i => i.getAttribute("alt"))).toEqual(["Page screenshot: page.png", "Viewing copy: IMG_0001.proxy.jpg"]);
  });

  it("shows the viewing copy and the screenshot as blob pictures read with the token; not the HEIC original, the videos or an SVG", async () => {
    const asked: Array<{ aid: string; auth: string | null }> = [];
    server.use(
      http.get(url("/projects/:id/sources/:sid/assets/:aid/content"), ({ params, request }) => {
        asked.push({ aid: String(params.aid), auth: request.headers.get("authorization") });
        return pictureResponse(params.aid === "a-shot" ? "image/png" : "image/jpeg");
      }),
      ...sourceHandlers(PICTURE_SOURCE),
    );
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
    const region = await screen.findByRole("region", { name: "Source details" });
    await waitFor(() => expect(within(region).getAllByRole("img")).toHaveLength(2));
    const imgs = within(region).getAllByRole("img");
    for (const img of imgs) expect(img.getAttribute("src")).toMatch(/^blob:/);
    expect(imgs.map((i) => i.getAttribute("alt"))).toEqual(["Viewing copy: IMG_0001.proxy.jpg", "Page screenshot: page.png"]);
    expect(asked.map((a) => a.aid).sort()).toEqual(["a-proxy", "a-shot"]);
    for (const a of asked) expect(a.auth).toBe(`Bearer ${TOKEN}`);
    expect(blobs.live()).toHaveLength(2);
  });

  it("revokes the blob URLs when another source is opened and when the screen closes", async () => {
    server.use(...sourceHandlers(PICTURE_SOURCE));
    const { rerender, unmount } = render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByRole("img")).toHaveLength(2));
    const first = blobs.live();
    rerender(<SourceDetail api={testApi()} projectId="p1" sourceId="s2" readOnly={false} onClose={vi.fn()} />);
    await waitFor(() => expect(first.every((u) => blobs.revoked.has(u))).toBe(true));
    await waitFor(() => expect(blobs.live()).toHaveLength(2));
    unmount();
    expect(blobs.live()).toEqual([]);
  });

  it("review F6: on a source change, the old source's pictures are never asked for under the new source's address; a locked project is reported once", async () => {
    const asked: string[] = [];
    server.use(
      http.get(url("/projects/:id/sources/:sid/assets/:aid/content"), ({ request }) => {
        asked.push(new URL(request.url).pathname);
        return serviceError(423, "PROJECT_LOCKED", "This project is locked.");
      }),
      http.get(url("/projects/:id/sources/:sid"), ({ params }) => HttpResponse.json(params.sid === "s2" ? second() : PICTURE_SOURCE)),
      http.get(url("/styles"), () => HttpResponse.json(STYLES)),
    );
    const onLocked = vi.fn();
    const { rerender } = render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} onLocked={onLocked} />);
    await waitFor(() => expect(asked).toHaveLength(2));
    await waitFor(() => expect(onLocked).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 30));
    expect(onLocked).toHaveBeenCalledTimes(1);
    rerender(<SourceDetail api={testApi()} projectId="p1" sourceId="s2" readOnly={false} onClose={vi.fn()} onLocked={onLocked} />);
    await screen.findByRole("heading", { name: "Second source" });
    await new Promise((r) => setTimeout(r, 30));
    expect(asked.filter((p) => p.includes("/sources/s2/"))).toEqual([]);
  });

  it("a picture that arrives after the screen closed is never turned into a blob URL", async () => {
    let release: (() => void) | undefined;
    server.use(
      http.get(url("/projects/:id/sources/:sid/assets/:aid/content"), async () => {
        await new Promise<void>((r) => (release = r));
        return pictureResponse();
      }),
      ...sourceHandlers(PICTURE_SOURCE),
    );
    const { unmount } = render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
    await waitFor(() => expect(release).toBeDefined());
    unmount();
    release!();
    await new Promise((r) => setTimeout(r, 50));
    expect(blobs.created).toEqual([]);
  });

  it("a picture that cannot be read says so in words in its place", async () => {
    server.use(http.get(url("/projects/:id/sources/:sid/assets/:aid/content"), () => serviceError(409, "CONFLICT", "This file is damaged and could not be read.")), ...sourceHandlers(PICTURE_SOURCE));
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
    const msgs = await screen.findAllByText(/could not be shown/);
    expect(msgs).toHaveLength(2);
    expect(msgs[0]!.textContent).toContain("damaged");
    expect(screen.queryAllByRole("img")).toHaveLength(0);
  });

  it("a locked project: the picture read is refused and the screen returns to unlocking", async () => {
    server.use(http.get(url("/projects/:id/sources/:sid/assets/:aid/content"), () => serviceError(423, "PROJECT_LOCKED", "This project is locked.")), ...sourceHandlers(PICTURE_SOURCE));
    const onLocked = vi.fn();
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} onLocked={onLocked} />);
    await waitFor(() => expect(onLocked).toHaveBeenCalled());
    expect(blobs.live()).toEqual([]);
  });

  it("a locked project: the source itself is refused, the screen returns to unlocking, and Recheck is not offered", async () => {
    server.use(http.get(url("/projects/:id/sources/:sid"), () => serviceError(423, "PROJECT_LOCKED", "This project is locked.")), http.get(url("/styles"), () => HttpResponse.json(STYLES)));
    const onLocked = vi.fn();
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} onLocked={onLocked} />);
    await waitFor(() => expect(onLocked).toHaveBeenCalled());
    const recheck = screen.queryByRole("button", { name: "Recheck" }) as HTMLButtonElement | null;
    expect(recheck === null || recheck.disabled).toBe(true);
  });
});

describe("SourceDetail: background work for the source (R84)", () => {
  it("a failed viewing copy is shown with its plain reason and a retry; a waiting one says why it waits", async () => {
    let reads = 0;
    let retried: unknown;
    server.use(
      http.get(url("/projects/:id/sources/:sid"), () => {
        reads++;
        return HttpResponse.json(reads === 1 ? PROXY_FAILED_SOURCE : { ...PROXY_FAILED_SOURCE, pendingProxies: PROXY_FAILED_SOURCE.pendingProxies.map(({ failed: _f, ...j }) => j) });
      }),
      http.get(url("/styles"), () => HttpResponse.json(STYLES)),
      http.post(url("/jobs/retry"), async ({ request }) => {
        retried = await request.json();
        return HttpResponse.json({ retrying: true });
      }),
    );
    const user = userEvent.setup();
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
    const work = await screen.findByRole("region", { name: "Viewing copies and text recognition" });
    const items = within(work).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]!.textContent).toMatch(/viewing copy of IMG_0001\.heic could not be made/i);
    expect(items[0]!.textContent).toContain("still carried a location");
    expect(items[0]!.textContent).toContain("3 attempts");
    expect(items[1]!.textContent).toMatch(/viewing copy of IMG_0001\.mov has not been made yet/i);
    await user.click(within(work).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(retried).toEqual({ projectId: "p1", sourceId: "s1" }));
    await waitFor(() => expect(within(work).queryByText(/could not be made/)).toBeNull());
    expect(within(work).getAllByRole("listitem")).toHaveLength(2);
    expect(within(work).getByRole("status").textContent).toContain("Trying again");
  });

  it("review F4: the service clears a failure after it answers the retry; the screen keeps reading until the retried work settles", async () => {
    // Every job had failed (no waiting job), and the first reads after the retry still show the old failure.
    const onlyFailed = { ...PROXY_FAILED_SOURCE, pendingProxies: [PROXY_FAILED_SOURCE.pendingProxies[0]!] };
    const cleared = { ...onlyFailed, pendingProxies: [{ ...PROXY_FAILED_SOURCE.pendingProxies[0]!, failed: undefined }] };
    const done = { ...onlyFailed, pendingProxies: [] };
    let reads = 0;
    let retried = false;
    server.use(
      http.get(url("/projects/:id/sources/:sid"), () => {
        reads++;
        if (!retried || reads <= 3) return HttpResponse.json(onlyFailed);
        return HttpResponse.json(reads === 4 ? cleared : done);
      }),
      http.get(url("/styles"), () => HttpResponse.json(STYLES)),
      http.post(url("/jobs/retry"), () => {
        retried = true;
        return HttpResponse.json({ retrying: true });
      }),
    );
    const user = userEvent.setup();
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} retryPollMs={20} />);
    const work = await screen.findByRole("region", { name: "Viewing copies and text recognition" });
    await user.click(within(work).getByRole("button", { name: "Try again" }));
    // Not stuck on the old failure: it goes on reading until the job is done and the section goes away.
    await waitFor(() => expect(screen.queryByRole("region", { name: "Viewing copies and text recognition" })).toBeNull(), { timeout: 3000 });
    expect(reads).toBeGreaterThanOrEqual(5);
    const settled = reads;
    await new Promise((r) => setTimeout(r, 100));
    expect(reads).toBe(settled);
  });

  it("re-review N4: a project locked during the follow-up after Try again ends the follow-up and goes to unlock, once", async () => {
    let retried = false;
    let readsAfter = 0;
    server.use(
      http.get(url("/projects/:id/sources/:sid"), () => {
        if (!retried) return HttpResponse.json(PROXY_FAILED_SOURCE);
        readsAfter++;
        return serviceError(423, "PROJECT_LOCKED", "This project is locked.");
      }),
      http.get(url("/styles"), () => HttpResponse.json(STYLES)),
      http.post(url("/jobs/retry"), () => {
        retried = true;
        return HttpResponse.json({ retrying: true });
      }),
    );
    const onLocked = vi.fn();
    const user = userEvent.setup();
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} onLocked={onLocked} retryPollMs={20} />);
    const work = await screen.findByRole("region", { name: "Viewing copies and text recognition" });
    await user.click(within(work).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(onLocked).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 200));
    expect(readsAfter).toBe(1);
    expect(onLocked).toHaveBeenCalledTimes(1);
  });

  it("review F4: answers to the follow-up reads are dropped once another source is shown", async () => {
    let retried = false;
    server.use(
      http.get(url("/projects/:id/sources/:sid"), ({ params }) => {
        if (params.sid === "s2") return HttpResponse.json(second());
        return HttpResponse.json(retried ? { ...PROXY_FAILED_SOURCE, pendingProxies: [] } : PROXY_FAILED_SOURCE);
      }),
      http.get(url("/styles"), () => HttpResponse.json(STYLES)),
      http.post(url("/jobs/retry"), async () => {
        await new Promise((r) => setTimeout(r, 40));
        retried = true;
        return HttpResponse.json({ retrying: true });
      }),
    );
    const user = userEvent.setup();
    const { rerender } = render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} retryPollMs={20} />);
    const work = await screen.findByRole("region", { name: "Viewing copies and text recognition" });
    await user.click(within(work).getByRole("button", { name: "Try again" }));
    rerender(<SourceDetail api={testApi()} projectId="p1" sourceId="s2" readOnly={false} onClose={vi.fn()} retryPollMs={20} />);
    await screen.findByRole("heading", { name: "Second source" });
    await new Promise((r) => setTimeout(r, 150));
    expect(screen.getByRole("heading", { name: "Second source" })).toBeTruthy();
    expect(screen.queryByText(/Trying again/)).toBeNull();
  });

  it("a retry the service refuses is explained, and the failure stays listed", async () => {
    server.use(...sourceHandlers(PROXY_FAILED_SOURCE), http.post(url("/jobs/retry"), () => serviceError(409, "READ_ONLY", "read only")));
    const user = userEvent.setup();
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
    const work = await screen.findByRole("region", { name: "Viewing copies and text recognition" });
    await user.click(within(work).getByRole("button", { name: "Try again" }));
    expect((await within(work).findByRole("alert")).textContent).toContain("This library is read-only");
    expect(within(work).getByText(/could not be made/)).toBeTruthy();
  });

  it("review F11: the field names copied for the badges are the verification report's own", () => {
    expect(FIELD_LABELS).toEqual(CORE_FIELD_LABELS);
  });

  it("review F9/F10: a file with no text says so; waiting work does not claim the media helper is missing", async () => {
    const src = {
      ...SOURCE_FILE,
      fields: [],
      pendingOcr: [{ id: "o1", assetId: "a1", queuedAt: "2026-11-01T10:00:00Z", failed: { code: "NO_TEXT", at: "2026-11-01T10:01:00Z" } }],
      pendingProxies: [{ id: "j9", type: "image.proxy", assetId: "a1", location: "coarsen", queuedAt: "2026-11-01T10:00:00Z" }],
    };
    server.use(...sourceHandlers(src));
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
    const work = await screen.findByRole("region", { name: "Viewing copies and text recognition" });
    const [proxy, ocr] = within(work).getAllByRole("listitem");
    expect(ocr!.textContent).toContain("no text that could be recognised");
    expect(proxy!.textContent).toContain("has not been made yet");
    expect(proxy!.textContent).toContain("waits until it is running");
  });

  it("text recognition that did not finish is listed too, with the same retry", async () => {
    const ocr = { ...SOURCE_FILE, fields: [], pendingOcr: [{ id: "o1", assetId: "a1", queuedAt: "2026-11-01T10:00:00Z", failed: { code: "SOMETHING_NEW", at: "2026-11-01T10:01:00Z" } }] };
    server.use(...sourceHandlers(ocr));
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
    const work = await screen.findByRole("region", { name: "Viewing copies and text recognition" });
    expect(within(work).getByRole("listitem").textContent).toBe("Text recognition of smith-2019.pdf did not finish: the media helper could not finish it (1 attempt).");
    expect(within(work).getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("no background work: no such section", async () => {
    server.use(...sourceHandlers(VERIFIED_SOURCE));
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
    await screen.findByRole("heading", { name: "Ethnography at Work" });
    expect(screen.queryByRole("region", { name: "Viewing copies and text recognition" })).toBeNull();
  });
});

describe("SourceDetail: the transcript entry point", () => {
  it("a source with a transcript links to the transcript viewer for this project and source", async () => {
    server.use(...sourceHandlers(TRANSCRIPT_SOURCE));
    const user = userEvent.setup();
    const before = window.location.pathname + window.location.search;
    render(<SourceDetail api={testApi()} projectId="p 1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
    const link = await screen.findByRole("link", { name: "Open the transcript" });
    expect(link.getAttribute("href")).toBe("/transcript?project=p+1&source=s1");
    await user.click(link);
    expect(window.location.pathname).toBe("/transcript");
    expect(new URLSearchParams(window.location.search).get("project")).toBe("p 1");
    window.history.replaceState(null, "", before);
  });

  it("a recording without a transcript links to the viewer to play and transcribe it (Task 34c's link)", async () => {
    server.use(...sourceHandlers({ ...TRANSCRIPT_SOURCE, assets: TRANSCRIPT_SOURCE.assets.filter((a) => a.kind !== "transcript") }));
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
    const link = await screen.findByRole("link", { name: "Play the recording and transcribe it" });
    expect(link.getAttribute("href")).toBe("/transcript?project=p1&source=s1");
  });

  it("no transcript, no link", async () => {
    server.use(...sourceHandlers(VERIFIED_SOURCE));
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
    await screen.findByRole("heading", { name: "Ethnography at Work" });
    expect(screen.queryByRole("link", { name: "Open the transcript" })).toBeNull();
  });
});

// Task F18b (R340 e, R330 b): how a file was got, from the asset's `acquired` record as the service's answer carries it
// (apps/library-service/src/routes/sources.ts `sourceRecord` passes each asset on as stored).
describe("SourceDetail: how a file was got (F18b; R340 e)", () => {
  const AT = "2026-11-14T12:00:00.000Z";
  const ADDED = `Fetched on Nov ${new Date(AT).getDate()}, 2026.`;
  const tool = { name: "find-and-acquire", version: "0" };
  const asset = (id: string, acquired?: unknown) => ({ ...SOURCE_FILE.assets[0]!, id, path: `Dissertation/Sources/s1/${id}.pdf`, ...(acquired !== undefined ? { acquired } : {}) });
  async function filesWith(assets: unknown[]) {
    server.use(http.get(url("/projects/:id/sources/:sid"), () => HttpResponse.json({ ...SOURCE_FILE, assets })), http.get(url("/styles"), () => HttpResponse.json(STYLES)));
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
    const region = await screen.findByRole("region", { name: "Source details" });
    const list = (await within(region).findByRole("heading", { name: "Files" })).nextElementSibling as HTMLElement;
    return (id: string) => {
      const li = [...list.querySelectorAll(":scope > li")].find((x) => x.textContent?.startsWith(`${id}.pdf`)) as HTMLElement | undefined;
      if (!li) throw new Error(`no file ${id}`);
      return li;
    };
  }
  const how = (li: HTMLElement) => li.querySelector(".ao-source__acquired")?.textContent ?? undefined;

  it("each method and each check result, in words", async () => {
    const file = await filesWith([
      asset("free-match", { method: "free_copy", via: "service", service: "arxiv", address: "https://arxiv.org/pdf/2101.00001", at: AT, tool, access: "public", check: { result: "match", by: "title" } }),
      asset("free-no-service", { method: "free_copy", via: "service", address: "https://europepmc.org/articles/PMC1/pdf", at: AT, tool, access: "public", check: { result: "match", by: "doi" } }),
      asset("free-doab", { method: "free_copy", via: "service", service: "doab", address: "https://library.oapen.org/bitstream/1/2.pdf", at: AT, tool, access: "public" }),
      asset("library-doubt", { method: "library_access", via: "sign-in-window", address: "https://www.publisher.example/doi/pdf/10.5555/x", at: AT, tool, access: "signed-in-session", check: { result: "accepted-after-mismatch", why: "other-doi" } }),
      asset("library-title", { method: "library_access", via: "sign-in-window", address: "https://www.publisher.example/doi/pdf/10.5555/y", at: AT, tool, access: "signed-in-session", check: { result: "accepted-after-mismatch", why: "title-absent" } }),
      asset("later-method", { method: "some_later_way", via: "service", address: "https://files.example.org/a.pdf", at: AT, tool, access: "public" }),
      asset("plain"),
    ]);
    expect(how(file("free-match"))).toBe(`A free copy from arxiv.org, found through arXiv. ${ADDED} The app's check had said it looked like the right file.`);
    expect(how(file("free-no-service"))).toBe(`A free copy from europepmc.org. ${ADDED} The app's check had said it looked like the right file.`);
    expect(how(file("free-doab"))).toBe(`A free copy from library.oapen.org, found through Directory of Open Access Books. ${ADDED}`);
    expect(how(file("library-doubt"))).toBe(`Fetched through your library (www.publisher.example). ${ADDED} You used it although the app's check had a doubt: The file names another DOI as its own.`);
    expect(how(file("library-title"))).toBe(`Fetched through your library (www.publisher.example). ${ADDED} You used it although the app's check had a doubt: The file does not show this record's title with its author.`);
    expect(how(file("later-method"))).toBe(`Got through Find and acquire. ${ADDED}`);
    // A file without such a record shows nothing new.
    expect(how(file("plain"))).toBeUndefined();
    expect(file("plain").textContent).toBe("plain.pdf pdf · 1 KB");
  });

  it("R347 c: a free copy fetched in the app's own window says where the window was opened, never \"A free copy from <host>\"; other ways read as before", async () => {
    const window_ = { method: "free_copy", via: "sign-in-window", at: AT, tool, access: "signed-in-session" };
    const file = await filesWith([
      asset("window-host", { ...window_, address: "https://repository.example.edu/handle/1/2", check: { result: "match", by: "title" } }),
      asset("window-doubt", { ...window_, address: "https://doi.org/10.5555/x", check: { result: "accepted-after-mismatch", why: "other-doi" } }),
      asset("window-no-host", { ...window_, address: "" }),
      asset("service", { method: "free_copy", via: "service", service: "arxiv", address: "https://arxiv.org/pdf/2101.00001", at: AT, tool, access: "public" }),
      asset("later-via", { method: "free_copy", via: "from-a-later-build", address: "https://files.example.org/a.pdf", at: AT, tool, access: "public" }),
      asset("no-via", { method: "free_copy", address: "https://files.example.org/b.pdf", at: AT, tool, access: "public" }),
      asset("library", { method: "library_access", via: "sign-in-window", address: "https://ezproxy.example.edu/x.pdf", at: AT, tool, access: "signed-in-session" }),
    ]);
    expect(how(file("window-host"))).toBe(`Fetched in the app's own window, opened at repository.example.edu. ${ADDED} The app's check had said it looked like the right file.`);
    expect(how(file("window-doubt"))).toBe(`Fetched in the app's own window, opened at doi.org. ${ADDED} You used it although the app's check had a doubt: The file names another DOI as its own.`);
    expect(how(file("window-no-host"))).toBe(`Fetched in the app's own window. ${ADDED}`);
    for (const id of ["window-host", "window-doubt", "window-no-host"]) expect(how(file(id))).not.toMatch(/free copy|library/iu);
    // A service's free copy, and a free copy whose way this build does not know: as before, no service invented.
    expect(how(file("service"))).toBe(`A free copy from arxiv.org, found through arXiv. ${ADDED}`);
    expect(how(file("later-via"))).toBe(`A free copy from files.example.org. ${ADDED}`);
    expect(how(file("no-via"))).toBe(`A free copy from files.example.org. ${ADDED}`);
    expect(how(file("library"))).toBe(`Fetched through your library (ezproxy.example.edu). ${ADDED}`);
    // The host is the record's, shown through UserText.
    expect([...file("window-host").querySelectorAll(".ao-source__acquired [dir=auto]")].map((p) => p.textContent)).toEqual(["repository.example.edu", `Nov ${new Date(AT).getDate()}, 2026`]);
  });

  it("R348 g: a file got through the library in the researcher's own browser says so, with the tab's host; every other way reads as before", async () => {
    const browser = { method: "library_access", via: "browser-extension", at: AT, tool, access: "signed-in-session" };
    const file = await filesWith([
      asset("browser-host", { ...browser, address: "https://www.publisher.example/doi/pdf/10.5555/z", check: { result: "match", by: "title" } }),
      asset("browser-doubt", { ...browser, address: "https://someone:secret@ezproxy.example.edu:8443/x.pdf", check: { result: "accepted-after-mismatch", why: "other-version" } }),
      asset("browser-no-host", { ...browser, address: "" }),
      asset("browser-hostile", { ...browser, address: "javascript:alert(1)" }),
      asset("window-library", { method: "library_access", via: "sign-in-window", address: "https://ezproxy.example.edu/x.pdf", at: AT, tool, access: "signed-in-session" }),
      asset("library-later-via", { method: "library_access", via: "from-a-later-build", address: "https://ezproxy.example.edu/y.pdf", at: AT, tool, access: "signed-in-session" }),
      asset("free-browser-via", { method: "free_copy", via: "browser-extension", address: "https://files.example.org/c.pdf", at: AT, tool, access: "public" }),
    ]);
    expect(how(file("browser-host"))).toBe(`Got through your library in your own browser, sent from www.publisher.example. ${ADDED} The app's check had said it looked like the right file.`);
    expect(how(file("browser-doubt"))).toBe(
      `Got through your library in your own browser, sent from ezproxy.example.edu:8443. ${ADDED} You used it although the app's check had a doubt: The file seems to be another volume, part or edition of this work.`,
    );
    expect(file("browser-doubt").textContent).not.toMatch(/someone|secret/u);
    expect(how(file("browser-no-host"))).toBe(`Got through your library in your own browser. ${ADDED}`);
    expect(how(file("browser-hostile"))).toBe(`Got through your library in your own browser. ${ADDED}`);
    for (const id of ["browser-host", "browser-doubt", "browser-no-host"]) expect(how(file(id))).not.toMatch(/\badd(s|ed)?\b|window/iu);
    // The host is the record's, through UserText.
    expect([...file("browser-host").querySelectorAll(".ao-source__acquired [dir=auto]")].map((p) => p.textContent)).toEqual(["www.publisher.example", `Nov ${new Date(AT).getDate()}, 2026`]);
    // Every other combination as before.
    expect(how(file("window-library"))).toBe(`Fetched through your library (ezproxy.example.edu). ${ADDED}`);
    expect(how(file("library-later-via"))).toBe(`Fetched through your library (ezproxy.example.edu). ${ADDED}`);
    expect(how(file("free-browser-via"))).toBe(`A free copy from files.example.org. ${ADDED}`);
  });

  it("every service as the Search sources screen names it", async () => {
    const names = { openalex: "OpenAlex", unpaywall: "Unpaywall", arxiv: "arXiv", europepmc: "Europe PMC", semanticscholar: "Semantic Scholar", doab: "Directory of Open Access Books", internetarchive: "Internet Archive" };
    const file = await filesWith(Object.keys(names).map((s) => asset(s, { method: "free_copy", via: "service", service: s, address: "https://archive.org/download/x/x.pdf", at: AT, tool, access: "public" })));
    for (const [s, name] of Object.entries(names)) expect(how(file(s))).toBe(`A free copy from archive.org, found through ${name}. ${ADDED}`);
  });

  it("the host is parsed from the recorded address, never taken as given; every part from the record through UserText; hostile values are text", async () => {
    const file = await filesWith([
      asset("userinfo", { method: "library_access", via: "sign-in-window", address: "https://someone:secret@ezproxy.example.edu:8443/x.pdf?token=abc#frag", at: AT, tool, access: "signed-in-session" }),
      asset("markup", { method: "free_copy", via: "service", service: "<img src=x onerror=alert(1)>", address: "https://xn--bcher-kva.example/<b>bold</b>.pdf", at: AT, tool, access: "public", host: "<b>evil</b>" }),
      asset("not-an-address", { method: "free_copy", via: "service", service: "arxiv", address: "javascript:alert(1)", at: AT, tool, access: "public" }),
      asset("garbage", { method: "library_access", via: "sign-in-window", address: "not an address <i>x</i>", at: "not a date", tool, access: "signed-in-session", check: { result: "accepted-after-mismatch", why: "from-a-later-build" } }),
      asset("looks-right-doubt", { method: "free_copy", via: "service", address: "https://arxiv.org/pdf/1", at: AT, tool, access: "public", check: { result: "accepted-after-mismatch", why: "looks-right" } }),
      asset("later-check", { method: "free_copy", via: "service", address: "https://arxiv.org/pdf/1", at: AT, tool, access: "public", check: { result: "some-later-result" } }),
      asset("not-an-object", "free_copy"),
    ]);
    expect(how(file("userinfo"))).toBe(`Fetched through your library (ezproxy.example.edu:8443). ${ADDED}`);
    expect(file("userinfo").textContent).not.toMatch(/someone|secret|token|frag/u);
    // An unknown service is no service; the host is the address's own; markup stays text.
    expect(how(file("markup"))).toBe(`A free copy from xn--bcher-kva.example. ${ADDED}`);
    expect(file("markup").querySelector("img, b")).toBeNull();
    expect(file("markup").textContent).not.toContain("evil");
    // No host can be read: said without one; no date: no "Fetched on"; a check this build does not know: no sentence.
    expect(how(file("not-an-address"))).toBe(`A free copy, found through arXiv. ${ADDED}`);
    expect(how(file("garbage"))).toBe("Fetched through your library.");
    expect(file("garbage").querySelector("i")).toBeNull();
    expect(how(file("looks-right-doubt"))).toBe(`A free copy from arxiv.org. ${ADDED}`);
    expect(how(file("later-check"))).toBe(`A free copy from arxiv.org. ${ADDED}`);
    expect(how(file("not-an-object"))).toBeUndefined();
    // The parts from the record are outside text: bidi-isolated.
    const parts = file("userinfo").querySelectorAll(".ao-source__acquired [dir=auto]");
    expect([...parts].map((p) => p.textContent)).toEqual(["ezproxy.example.edu:8443", `Nov ${new Date(AT).getDate()}, 2026`]);
  });
});

// FR-846 A: after "Destroy raw data" a file's record stays with status "destroyed"; its line says so, without a size.
describe("SourceDetail: a destroyed file's line (FR-846 A)", () => {
  const AT = "2026-12-07T12:00:00.000Z";
  const live = { ...SOURCE_FILE.assets[0]!, id: "live", path: "Dissertation/Sources/s1/live.pdf" };
  const gone = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
    ...SOURCE_FILE.assets[0]!, id, kind: "audio", path: `Dissertation/Sources/s1/${name}`, encrypted: true, bytes: 2048, status: "destroyed", ...extra,
  });
  async function filesWith(assets: unknown[]) {
    server.use(http.get(url("/projects/:id/sources/:sid"), () => HttpResponse.json({ ...SOURCE_FILE, assets })), http.get(url("/styles"), () => HttpResponse.json(STYLES)));
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
    const region = await screen.findByRole("region", { name: "Source details" });
    const list = (await within(region).findByRole("heading", { name: "Files" })).nextElementSibling as HTMLElement;
    return [...list.querySelectorAll(":scope > li")] as HTMLElement[];
  }

  it("a destroyed file's line says destroyed on its date and shows no size and no 'encrypted'", async () => {
    const [liveLi, goneLi] = await filesWith([live, gone("gone", "talk.m4a", { destroyedAt: AT })]);
    expect(goneLi!.textContent).toContain("destroyed on ");
    expect(goneLi!.textContent).toContain(`Dec ${new Date(AT).getDate()}, 2026`);
    expect(goneLi!.textContent).toBe(`talk.m4a audio · destroyed on Dec ${new Date(AT).getDate()}, 2026`);
    expect(goneLi!.textContent).not.toContain("2 KB");
    expect(goneLi!.textContent).not.toContain("encrypted");
    expect(liveLi!.textContent).toBe("live.pdf pdf · 1 KB");
  });

  it("a destroyed file with no recorded date says destroyed", async () => {
    const [li] = await filesWith([gone("gone", "talk.m4a")]);
    expect(li!.textContent).toContain("destroyed");
    expect(li!.textContent).not.toContain("destroyed on");
    expect(li!.textContent).toBe("talk.m4a audio · destroyed");
    cleanup();
    const [bad] = await filesWith([gone("gone2", "talk2.m4a", { destroyedAt: "not a date" })]);
    expect(bad!.textContent).toBe("talk2.m4a audio · destroyed");
  });

  it("the name of a destroyed file is shown as text", async () => {
    const [li] = await filesWith([gone("gone", "<b>x.m4a", { destroyedAt: AT })]);
    expect(li!.textContent).toContain("<b>x.m4a");
    expect(li!.querySelector("b")).toBeNull();
  });
});

// FR-807, decision 37 (c) (R824): the evidence popover's "recorded <day>" is the UTC day of the instant and says "UTC";
// neither the computer's zone nor the project's enters (an older service's record that still names a zone is not read).
// At 10:30 UTC on 3 December it is the 4th in Kiritimati, the 2nd in Pago Pago.
describe("FR-807: the day a field's evidence was recorded", () => {
  for (const c of [
    { what: "a Pago Pago computer, the project set to Pacific/Kiritimati", at: "2026-12-03T10:30:00.000Z", tz: "Pacific/Pago_Pago", zone: "Pacific/Kiritimati", day: "2026-12-03 UTC" },
    { what: "a Kiritimati computer, the project set to Pacific/Pago_Pago", at: "2026-12-03T10:30:00.000Z", tz: "Pacific/Kiritimati", zone: "Pacific/Pago_Pago", day: "2026-12-03 UTC" },
    { what: "a Chicago computer at 20:00 on 3 December", at: "2026-12-04T02:00:00.000Z", tz: "America/Chicago", zone: null, day: "2026-12-04 UTC" },
  ]) {
    it(`${c.what}: "recorded ${c.day}"`, async () => {
      const zone = process.env.TZ;
      process.env.TZ = c.tz;
      onTestFinished(() => {
        if (zone === undefined) delete process.env.TZ;
        else process.env.TZ = zone;
      });
      const title = { ...FIELD_TITLE_VERIFIED, evidence: [{ ...FIELD_TITLE_VERIFIED.evidence[0]!, at: c.at }] };
      server.use(...sourceHandlers(withFields([title], c.zone ? { timeZone: c.zone } : {})));
      const user = userEvent.setup();
      render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />);
      await user.click(await screen.findByRole("button", { name: "Title: Verified" }));
      const list = await screen.findByRole("list", { name: "Evidence for Title" });
      expect(list.textContent).toContain(`, recorded ${c.day}:`);
    });
  }
});

// FR-846 C: a right click on a destroyed file's line opens a small menu, "Hide from this list" (no question asked, no
// visible button, no key on the row); hidden lines are not drawn, and one muted line under the list counts them with
// "List again". The owner's words, character for character.
describe("SourceDetail: hiding a destroyed file's line (FR-846 C)", () => {
  const AT = "2026-12-07T12:00:00.000Z";
  const HID = "2026-12-08T09:00:00.000Z";
  const live = { ...SOURCE_FILE.assets[0]!, id: "live", path: "Dissertation/Sources/s1/live.pdf" };
  const gone = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
    ...SOURCE_FILE.assets[0]!, id, kind: "audio", path: `Dissertation/Sources/s1/${name}`, encrypted: true, bytes: 2048, status: "destroyed", destroyedAt: AT, ...extra,
  });
  const ONE = "1 destroyed file is not listed.";
  const HIDE = "Hide from this list";

  /**
   * The panel over a record the handlers keep: a hide sets the field on that file, List again clears it on every
   * destroyed file. `refuse`: the hide answers with this error instead. Counts every request.
   */
  function serve(assets: Array<Record<string, unknown>>, opts: { refuse?: { status: number; error: Record<string, unknown> } } = {}) {
    let rec = { ...SOURCE_FILE, assets };
    const asked = { reads: 0, hides: [] as string[], shows: 0 };
    server.use(
      http.get(url("/projects/:id/sources/:sid"), () => {
        asked.reads++;
        return HttpResponse.json(rec);
      }),
      http.get(url("/styles"), () => HttpResponse.json(STYLES)),
      http.post(url("/projects/:id/sources/:sid/assets/:aid/hide-row"), ({ params }) => {
        asked.hides.push(String(params.aid));
        if (opts.refuse) return HttpResponse.json({ error: opts.refuse.error }, { status: opts.refuse.status });
        rec = { ...rec, assets: rec.assets.map((a) => (a.id === params.aid ? { ...a, hiddenFromListAt: HID } : a)) };
        return HttpResponse.json(rec);
      }),
      http.post(url("/projects/:id/sources/:sid/show-rows"), () => {
        asked.shows++;
        rec = { ...rec, assets: rec.assets.map((a) => (a.status === "destroyed" ? Object.fromEntries(Object.entries(a).filter(([k]) => k !== "hiddenFromListAt")) : a)) };
        return HttpResponse.json(rec);
      }),
    );
    return asked;
  }
  async function panel(readOnly = false) {
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={readOnly} onClose={vi.fn()} />);
    const region = await screen.findByRole("region", { name: "Source details" });
    const heading = await within(region).findByRole("heading", { name: "Files" });
    return { region, heading };
  }
  const lineOf = (region: HTMLElement, name: string) => [...region.querySelectorAll("li")].find((li) => li.textContent?.startsWith(name)) as HTMLElement | undefined;
  const notListed = (region: HTMLElement) => region.querySelector(".ao-files-hidden") as HTMLElement | null;

  it("a right click on a destroyed line opens a menu named by the file's name, with one item that takes the focus; elsewhere a right click does nothing new", async () => {
    serve([live, gone("gone", "talk.m4a")]);
    const { region, heading } = await panel();
    // Nothing on the destroyed line itself: no button, not focusable, no key.
    const line = lineOf(region, "talk.m4a")!;
    expect(within(line).queryAllByRole("button")).toEqual([]);
    expect(line.hasAttribute("tabindex")).toBe(false);
    expect(screen.queryByRole("menu")).toBeNull();
    // A live line, the heading and the title: the web view's own menu as before (not prevented), no menu of the app's.
    for (const el of [lineOf(region, "live.pdf")!, heading, within(region).getByRole("heading", { name: "Ethnography at Work" })]) {
      expect(fireEvent.contextMenu(el)).toBe(true);
      expect(screen.queryByRole("menu")).toBeNull();
    }
    expect(fireEvent.contextMenu(line)).toBe(false);
    const menu = screen.getByRole("menu", { name: "talk.m4a" });
    const items = within(menu).getAllByRole("menuitem");
    expect(items.map((i) => i.textContent)).toEqual([HIDE]);
    expect(document.activeElement).toBe(items[0]);
    // The menu's name comes from the file's name on the line (shown through UserText), not from new words.
    const labelId = menu.getAttribute("aria-labelledby")!;
    expect(document.getElementById(labelId)?.textContent).toBe("talk.m4a");
    expect(document.getElementById(labelId)?.querySelector("[dir=auto]")?.textContent).toBe("talk.m4a");
  });

  it("Escape closes the menu and gives the focus back to where it was; so does a click outside; nothing is sent", async () => {
    const asked = serve([gone("gone", "talk.m4a")]);
    const { region } = await panel();
    const user = userEvent.setup();
    const recheck = within(region).getByRole("button", { name: "Recheck" });
    recheck.focus();
    fireEvent.contextMenu(lineOf(region, "talk.m4a")!);
    expect(document.activeElement?.textContent).toBe(HIDE);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(recheck);
    fireEvent.contextMenu(lineOf(region, "talk.m4a")!);
    expect(screen.getByRole("menu")).toBeTruthy();
    await user.click(within(region).getByRole("heading", { name: "Ethnography at Work" }));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(recheck);
    expect(asked.hides).toEqual([]);
    expect(lineOf(region, "talk.m4a")).toBeTruthy();
  });

  for (const key of ["{Enter}", " "]) {
    it(`choosing it (${key === " " ? "Space" : "Enter"}) sends one request and asks nothing; the line leaves, the focus goes to the Files heading, and the line under the list counts it`, async () => {
      const asked = serve([live, gone("gone", "talk.m4a")]);
      const { region, heading } = await panel();
      const user = userEvent.setup();
      expect(notListed(region)).toBeNull();
      fireEvent.contextMenu(lineOf(region, "talk.m4a")!);
      await user.keyboard(key);
      await waitFor(() => expect(lineOf(region, "talk.m4a")).toBeUndefined());
      expect(asked.hides).toEqual(["gone"]);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(screen.queryByRole("menu")).toBeNull();
      expect(document.activeElement).toBe(heading);
      expect(lineOf(region, "live.pdf")!.textContent).toBe("live.pdf pdf · 1 KB");
      expect(notListed(region)!.querySelector(".ao-files-hidden__count")!.textContent).toBe(ONE);
      expect(within(notListed(region)!).getByRole("button", { name: "List again" })).toBeTruthy();
      expect(notListed(region)!.classList.contains("ao-muted")).toBe(true);
    });
  }

  it("a click on the item hides the line too; List again sends one request, the lines come back with the same words, the count goes and the focus is on the Files heading", async () => {
    const asked = serve([live, gone("gone", "talk.m4a"), gone("gone2", "second.m4a")]);
    const { region, heading } = await panel();
    const user = userEvent.setup();
    const words = lineOf(region, "talk.m4a")!.textContent;
    expect(words).toBe(`talk.m4a audio · destroyed on Dec ${new Date(AT).getDate()}, 2026`);
    fireEvent.contextMenu(lineOf(region, "talk.m4a")!);
    await user.click(screen.getByRole("menuitem", { name: HIDE }));
    await waitFor(() => expect(lineOf(region, "talk.m4a")).toBeUndefined());
    fireEvent.contextMenu(lineOf(region, "second.m4a")!);
    await user.click(screen.getByRole("menuitem", { name: HIDE }));
    await waitFor(() => expect(lineOf(region, "second.m4a")).toBeUndefined());
    expect(notListed(region)!.querySelector(".ao-files-hidden__count")!.textContent).toBe("2 destroyed files are not listed.");
    await user.click(within(region).getByRole("button", { name: "List again" }));
    await waitFor(() => expect(lineOf(region, "talk.m4a")).toBeTruthy());
    expect(asked.shows).toBe(1);
    expect(asked.hides).toEqual(["gone", "gone2"]);
    expect(lineOf(region, "talk.m4a")!.textContent).toBe(words);
    expect(lineOf(region, "second.m4a")).toBeTruthy();
    expect(notListed(region)).toBeNull();
    expect(document.activeElement).toBe(heading);
  });

  it("a record that holds the field: the line is not drawn and counted, in the plural for several; a live file is always drawn and never counted; all hidden: no 'No files attached.'", async () => {
    serve([live, gone("g1", "a.m4a", { hiddenFromListAt: HID }), gone("g2", "b.m4a", { hiddenFromListAt: HID }), gone("g3", "c.m4a", { hiddenFromListAt: HID }), { ...live, id: "odd", path: "Dissertation/Sources/s1/odd.pdf", hiddenFromListAt: HID }]);
    const { region } = await panel();
    expect(lineOf(region, "a.m4a")).toBeUndefined();
    expect(lineOf(region, "c.m4a")).toBeUndefined();
    expect(lineOf(region, "live.pdf")).toBeTruthy();
    expect(lineOf(region, "odd.pdf")).toBeTruthy();
    expect(notListed(region)!.querySelector(".ao-files-hidden__count")!.textContent).toBe("3 destroyed files are not listed.");
    cleanup();
    serve([gone("g1", "a.m4a", { hiddenFromListAt: HID })]);
    const only = await panel();
    expect(within(only.region).queryByText("No files attached.")).toBeNull();
    expect(notListed(only.region)!.querySelector(".ao-files-hidden__count")!.textContent).toBe(ONE);
  });

  it("a file that still exists is drawn as a normal line even when its record holds the field, and is never counted", async () => {
    serve([{ ...live, hiddenFromListAt: HID }]);
    const { region } = await panel();
    expect(lineOf(region, "live.pdf")!.textContent).toBe("live.pdf pdf · 1 KB");
    expect(notListed(region)).toBeNull();
    expect(within(region).queryByRole("button", { name: "List again" })).toBeNull();
  });

  it("read-only: the menu's item and List again are disabled, and nothing is sent", async () => {
    const asked = serve([gone("gone", "talk.m4a"), gone("g2", "b.m4a", { hiddenFromListAt: HID })]);
    const { region } = await panel(true);
    const user = userEvent.setup();
    expect(fireEvent.contextMenu(lineOf(region, "talk.m4a")!)).toBe(false);
    const item = screen.getByRole("menuitem", { name: HIDE }) as HTMLButtonElement;
    expect(item.disabled).toBe(true);
    // The menu still takes the focus, and Escape closes it.
    expect(screen.getByRole("menu").contains(document.activeElement)).toBe(true);
    await user.click(item);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    const again = within(region).getByRole("button", { name: "List again" }) as HTMLButtonElement;
    expect(again.disabled).toBe(true);
    await user.click(again);
    expect(asked.hides).toEqual([]);
    expect(asked.shows).toBe(0);
    expect(lineOf(region, "talk.m4a")).toBeTruthy();
  });

  it("a refusal: the panel reads the record again and shows the service's own sentence (no new one); the line stays; the focus goes to the Files heading (R29-H H-3)", async () => {
    const reason = "Record a legal basis for identifiable data before storing it";
    const asked = serve([gone("gone", "talk.m4a")], { refuse: { status: 403, error: { code: "POLICY_DENIED", message: "This project's rules do not allow that.", reason } } });
    const { region, heading } = await panel();
    const user = userEvent.setup();
    const reads = asked.reads;
    fireEvent.contextMenu(lineOf(region, "talk.m4a")!);
    await user.keyboard("{Enter}");
    const alert = await within(region).findByRole("alert");
    expect(alert.textContent).toBe(`The project's rules don't allow this. This project's rules do not allow that. ${reason}`);
    await waitFor(() => expect(asked.reads).toBe(reads + 1));
    expect(asked.hides).toEqual(["gone"]);
    expect(lineOf(region, "talk.m4a")).toBeTruthy();
    expect(notListed(region)).toBeNull();
    expect(document.activeElement).toBe(heading);
  });

  it("a refusal of List again also reads the record again and shows the service's sentence", async () => {
    const asked = serve([gone("g2", "b.m4a", { hiddenFromListAt: HID })]);
    server.use(http.post(url("/projects/:id/sources/:sid/show-rows"), () => HttpResponse.json({ error: { code: "READ_ONLY", message: "This library is open read-only, so nothing can be changed." } }, { status: 409 })));
    const { region } = await panel();
    const user = userEvent.setup();
    const reads = asked.reads;
    await user.click(within(region).getByRole("button", { name: "List again" }));
    expect((await within(region).findByRole("alert")).textContent).toBe("This library is read-only, so nothing was changed.");
    await waitFor(() => expect(asked.reads).toBe(reads + 1));
  });

  // ---- R29-H fixes: the busy mark belongs to one request (H-1) ----
  /** A gate a request waits at until the test opens it. */
  const gate = () => {
    let open!: () => void;
    const held = new Promise<void>((r) => (open = r));
    return { held, open };
  };
  /**
   * Several sources' records, kept by the handlers as `serve` keeps one. A hide or List again of a source waits at that
   * source's gate (when it has one) before it changes the record; `answered` counts the changes that got past it.
   * `base`: the record the sources are made from (the source's own fields), SOURCE_FILE by default. `ends`: a source's
   * hide and List again end this way instead of with the record: a refusal (409), a network failure or a lock (423).
   */
  function serveMany(
    bySid: Record<string, Array<Record<string, unknown>>>,
    gates: Record<string, Promise<void>> = {},
    opts: { base?: Record<string, unknown>; ends?: Record<string, "refuse" | "net" | "lock"> } = {},
  ) {
    const base = opts.base ?? SOURCE_FILE;
    const recs: Record<string, { assets: Array<Record<string, unknown>> } & Record<string, unknown>> = {};
    for (const [sid, assets] of Object.entries(bySid)) recs[sid] = { ...base, source: { ...(base.source as Record<string, unknown>), id: sid }, assets };
    const asked = { reads: 0, hides: [] as string[], shows: [] as string[], answered: 0 };
    const ended = (sid: string) => {
      const end = opts.ends?.[sid];
      if (end === "refuse") return HttpResponse.json({ error: { code: "CONFLICT", message: "Something changed in the meantime." } }, { status: 409 });
      if (end === "net") return HttpResponse.error();
      if (end === "lock") return HttpResponse.json({ error: { code: "PROJECT_LOCKED", message: "This project is locked." } }, { status: 423 });
      return undefined;
    };
    server.use(
      http.get(url("/projects/:id/sources/:sid"), ({ params }) => {
        asked.reads++;
        return HttpResponse.json(recs[String(params.sid)]);
      }),
      http.get(url("/styles"), () => HttpResponse.json(STYLES)),
      http.post(url("/projects/:id/sources/:sid/assets/:aid/hide-row"), async ({ params }) => {
        const sid = String(params.sid);
        asked.hides.push(`${sid}/${String(params.aid)}`);
        await gates[sid];
        const end = ended(sid);
        if (end) {
          asked.answered++;
          return end;
        }
        const r = recs[sid]!;
        r.assets = r.assets.map((a) => (a.id === params.aid ? { ...a, hiddenFromListAt: HID } : a));
        asked.answered++;
        return HttpResponse.json(r);
      }),
      http.post(url("/projects/:id/sources/:sid/show-rows"), async ({ params }) => {
        const sid = String(params.sid);
        asked.shows.push(sid);
        await gates[sid];
        const end = ended(sid);
        if (end) {
          asked.answered++;
          return end;
        }
        const r = recs[sid]!;
        r.assets = r.assets.map((a) => (a.status === "destroyed" ? Object.fromEntries(Object.entries(a).filter(([k]) => k !== "hiddenFromListAt")) : a));
        asked.answered++;
        return HttpResponse.json(r);
      }),
    );
    return { asked, recs };
  }
  const props = (api = testApi()) => ({ api, projectId: "p1", readOnly: false, onClose: () => undefined });
  /**
   * The stand-in client: its reads and line changes count when they settle, so that a test can wait for that signal
   * (and one more turn) instead of a fixed time (R29-H T3).
   */
  function countedApi() {
    const api = testApi();
    /** `called`: the calls made (counted when the panel makes them); `settled`: the calls whose promise has settled. */
    const called = { get: 0, hideRow: 0, showRows: 0 };
    const settled = { get: 0, hideRow: 0, showRows: 0 };
    const count =
      <A extends unknown[], R>(name: keyof typeof settled, f: (...a: A) => Promise<R>) =>
      (...a: A) => {
        called[name]++;
        return f(...a).finally(() => {
          settled[name]++;
        });
      };
    const sources = { ...api.sources, get: count("get", api.sources.get), hideRow: count("hideRow", api.sources.hideRow), showRows: count("showRows", api.sources.showRows) };
    return { api: { ...api, sources }, called, settled };
  }
  /** Waits until `n` calls of `what` have settled in the stand-in client, then one more turn for the panel to draw. */
  async function settledTo(settled: Record<string, number>, what: string, n: number) {
    await waitFor(() => expect(settled[what]).toBe(n));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
  const listAgainOf = (region: HTMLElement) => within(region).getByRole("button", { name: "List again" }) as HTMLButtonElement;

  for (const what of ["a hide", "List again"] as const) {
    it(`H-1 (1): another source shown while ${what} is still out: its menu item and its List again are not disabled, and a hide there is sent`, async () => {
      const a = gate();
      const { asked } = serveMany({ s1: [gone("g1", "one.m4a"), gone("g0", "zero.m4a", { hiddenFromListAt: HID })], s2: [gone("g2", "two.m4a"), gone("g3", "three.m4a", { hiddenFromListAt: HID })] }, { s1: a.held });
      const view = render(<SourceDetail {...props()} sourceId="s1" />);
      const region = await screen.findByRole("region", { name: "Source details" });
      await waitFor(() => expect(lineOf(region, "one.m4a")).toBeTruthy());
      if (what === "a hide") {
        fireEvent.contextMenu(lineOf(region, "one.m4a")!);
        fireEvent.click(screen.getByRole("menuitem", { name: HIDE }));
        await waitFor(() => expect(asked.hides).toEqual(["s1/g1"]));
      } else {
        fireEvent.click(listAgainOf(region));
        await waitFor(() => expect(asked.shows).toEqual(["s1"]));
      }
      view.rerender(<SourceDetail {...props()} sourceId="s2" />);
      await waitFor(() => expect(lineOf(region, "two.m4a")).toBeTruthy());
      // Source 1's change is still out.
      expect(asked.answered).toBe(0);
      expect(listAgainOf(region).disabled).toBe(false);
      fireEvent.contextMenu(lineOf(region, "two.m4a")!);
      const item = screen.getByRole("menuitem", { name: HIDE }) as HTMLButtonElement;
      expect(item.disabled).toBe(false);
      fireEvent.click(item);
      await waitFor(() => expect(lineOf(region, "two.m4a")).toBeUndefined());
      expect(asked.hides.filter((h) => h.startsWith("s2/"))).toEqual(["s2/g2"]);
      a.open();
      await waitFor(() => expect(asked.answered).toBe(2));
    });
  }

  it("H-1 (2): the same source read again while a hide is out (refreshKey): the mark is cleared when that hide's answer arrives, and when its refusal arrives", async () => {
    for (const refuse of [false, true]) {
      const a = gate();
      const { asked } = serveMany({ s1: [gone("g1", "one.m4a"), gone("g0", "zero.m4a", { hiddenFromListAt: HID })] }, { s1: a.held });
      if (refuse) {
        server.use(
          http.post(url("/projects/:id/sources/:sid/assets/:aid/hide-row"), async ({ params }) => {
            asked.hides.push(`${String(params.sid)}/${String(params.aid)}`);
            await a.held;
            asked.answered++;
            return HttpResponse.json({ error: { code: "CONFLICT", message: "Something changed in the meantime." } }, { status: 409 });
          }),
        );
      }
      const { api, settled } = countedApi();
      const view = render(<SourceDetail {...props(api)} sourceId="s1" refreshKey={0} />);
      const region = await screen.findByRole("region", { name: "Source details" });
      await waitFor(() => expect(lineOf(region, "one.m4a")).toBeTruthy());
      fireEvent.contextMenu(lineOf(region, "one.m4a")!);
      fireEvent.click(screen.getByRole("menuitem", { name: HIDE }));
      await waitFor(() => expect(listAgainOf(region).disabled).toBe(true));
      const reads = asked.reads;
      const readsSettled = settled.get;
      view.rerender(<SourceDetail {...props(api)} sourceId="s1" refreshKey={1} />);
      await waitFor(() => expect(asked.reads).toBe(reads + 1));
      // R29-H T1: the re-read has been answered and drawn while the hide is still out: the mark stays.
      await settledTo(settled, "get", readsSettled + 1);
      expect(asked.answered).toBe(0);
      expect(listAgainOf(region).disabled).toBe(true);
      a.open();
      await waitFor(() => expect(asked.answered).toBe(1));
      await waitFor(() => expect(listAgainOf(region).disabled).toBe(false));
      if (refuse) {
        expect(await within(region).findByRole("alert")).toBeTruthy();
        fireEvent.contextMenu(lineOf(region, "one.m4a")!);
        expect((screen.getByRole("menuitem", { name: HIDE }) as HTMLButtonElement).disabled).toBe(false);
      } else expect(lineOf(region, "one.m4a")).toBeUndefined();
      cleanup();
    }
  });

  it("H-1 (3): the end of an older request never clears the mark of a newer one, and changes nothing shown for the newer source", async () => {
    const a = gate();
    const b = gate();
    const { asked } = serveMany({ s1: [gone("g1", "one.m4a")], s2: [gone("g2", "two.m4a"), gone("g3", "three.m4a", { hiddenFromListAt: HID })] }, { s1: a.held, s2: b.held });
    const { api, settled } = countedApi();
    const view = render(<SourceDetail {...props(api)} sourceId="s1" />);
    const region = await screen.findByRole("region", { name: "Source details" });
    await waitFor(() => expect(lineOf(region, "one.m4a")).toBeTruthy());
    fireEvent.contextMenu(lineOf(region, "one.m4a")!);
    fireEvent.click(screen.getByRole("menuitem", { name: HIDE }));
    await waitFor(() => expect(asked.hides).toEqual(["s1/g1"]));
    view.rerender(<SourceDetail {...props(api)} sourceId="s2" />);
    await waitFor(() => expect(lineOf(region, "two.m4a")).toBeTruthy());
    fireEvent.contextMenu(lineOf(region, "two.m4a")!);
    fireEvent.click(screen.getByRole("menuitem", { name: HIDE }));
    await waitFor(() => expect(asked.hides).toEqual(["s1/g1", "s2/g2"]));
    expect(listAgainOf(region).disabled).toBe(true);
    // Source 1's answer arrives: source 2 is still marked busy, and its record and lines are still its own.
    a.open();
    await settledTo(settled, "hideRow", 1);
    expect(asked.answered).toBe(1);
    expect(listAgainOf(region).disabled).toBe(true);
    expect(lineOf(region, "two.m4a")).toBeTruthy();
    expect(lineOf(region, "one.m4a")).toBeUndefined();
    expect(notListed(region)!.querySelector(".ao-files-hidden__count")!.textContent).toBe(ONE);
    // Source 2's own answer clears it.
    b.open();
    await waitFor(() => expect(lineOf(region, "two.m4a")).toBeUndefined());
    expect(listAgainOf(region).disabled).toBe(false);
    expect(notListed(region)!.querySelector(".ao-files-hidden__count")!.textContent).toBe("2 destroyed files are not listed.");
  });

  for (const end of ["refuse", "net", "lock"] as const) {
    const said = end === "refuse" ? "refusal (409)" : end === "net" ? "network failure" : "lock (423)";
    it(`R29-H T2: an older hide's ${said} arriving while the newer source's List again is out: no alert, no extra read, no lock handler, the focus unchanged, the newer source still busy`, async () => {
      const a = gate();
      const b = gate();
      const { asked } = serveMany({ s1: [gone("g1", "one.m4a")], s2: [gone("g2", "two.m4a"), gone("g3", "three.m4a", { hiddenFromListAt: HID })] }, { s1: a.held, s2: b.held }, { ends: { s1: end } });
      const { api, called, settled } = countedApi();
      const onLocked = vi.fn();
      const view = render(<SourceDetail {...props(api)} sourceId="s1" onLocked={onLocked} />);
      const region = await screen.findByRole("region", { name: "Source details" });
      await waitFor(() => expect(lineOf(region, "one.m4a")).toBeTruthy());
      fireEvent.contextMenu(lineOf(region, "one.m4a")!);
      fireEvent.click(screen.getByRole("menuitem", { name: HIDE }));
      await waitFor(() => expect(asked.hides).toEqual(["s1/g1"]));
      view.rerender(<SourceDetail {...props(api)} sourceId="s2" onLocked={onLocked} />);
      await waitFor(() => expect(lineOf(region, "two.m4a")).toBeTruthy());
      const again = listAgainOf(region);
      again.focus();
      fireEvent.click(again);
      await waitFor(() => expect(asked.shows).toEqual(["s2"]));
      expect(again.disabled).toBe(true);
      const focused = document.activeElement;
      const reads = called.get;
      const served = asked.reads;
      // Source 1's end arrives while source 2's List again is still out.
      a.open();
      await settledTo(settled, "hideRow", 1);
      expect(asked.answered).toBe(1);
      expect(within(region).queryByRole("alert")).toBeNull();
      expect(called.get).toBe(reads);
      expect(asked.reads).toBe(served);
      expect(onLocked).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(focused);
      expect(listAgainOf(region)).toBe(again);
      expect(again.disabled).toBe(true);
      // Source 2's own answer then lists its lines.
      b.open();
      await settledTo(settled, "showRows", 1);
      expect(lineOf(region, "three.m4a")).toBeTruthy();
      expect(onLocked).not.toHaveBeenCalled();
    });
  }

  // ---- FR-873: the answer of a change outranks every read that was asked before it ----
  /**
   * One source, kept by the handlers: one destroyed file's line is listed and one is hidden, it has checked fields, saved
   * comments and a viewing copy that failed. Every change is made at once and answered with the record. A read takes the
   * record as it is when the request arrives, as the service does; the one after `holdNextRead` then waits with it, a
   * slow older read, until the test lets it go.
   */
  function serveChanges() {
    type Rec = Record<string, unknown> & { source: Record<string, unknown>; assets: Array<Record<string, unknown>>; fields: Array<Record<string, unknown> & { field: string }> };
    const comments = { ...SOURCE_FILE.assets[0]!, id: "comments", kind: "platform-comments", path: "Dissertation/Sources/s1/comments.json", mime: "application/json" };
    let rec: Rec = {
      ...PROXY_FAILED_SOURCE,
      fields: FIELDS.map((f) => ({ ...f })),
      assets: [...PROXY_FAILED_SOURCE.assets, comments, gone("g1", "one.m4a"), gone("g0", "zero.m4a", { hiddenFromListAt: HID })],
    };
    const asked = { reads: 0 };
    let hold: Promise<void> | undefined;
    const change = (next: Partial<Rec>) => {
      rec = { ...rec, ...next } as Rec;
      return HttpResponse.json(rec);
    };
    server.use(
      http.get(url("/projects/:id/sources/:sid"), async () => {
        asked.reads++;
        const now = rec;
        const wait = hold;
        hold = undefined;
        await wait;
        return HttpResponse.json(now);
      }),
      http.get(url("/styles"), () => HttpResponse.json(STYLES)),
      http.post(url("/projects/:id/sources/:sid/assets/:aid/hide-row"), ({ params }) => change({ assets: rec.assets.map((a) => (a.id === params.aid ? { ...a, hiddenFromListAt: HID } : a)) })),
      http.post(url("/projects/:id/sources/:sid/show-rows"), () => change({ assets: rec.assets.map((a) => Object.fromEntries(Object.entries(a).filter(([k]) => k !== "hiddenFromListAt"))) })),
      http.patch(url("/projects/:id/sources/:sid"), async ({ request }) => {
        const patch = (await request.json()) as Record<string, unknown>;
        return change({ source: { ...rec.source, ...patch } });
      }),
      http.post(url("/projects/:id/sources/:sid/recheck"), () => change({ fields: rec.fields.map((f) => (f.field === "/title" ? { ...f, status: "conflict", reason: "The DOI resolves to a different work." } : f)) })),
      http.patch(url("/projects/:id/sources/:sid/fields"), async ({ request }) => {
        const { field, value } = (await request.json()) as { field: string; value: unknown };
        return change({ source: { ...rec.source, [field.slice(1)]: value }, fields: rec.fields.map((f) => (f.field === field ? { ...f, status: "user-confirmed", checks: ["user"] } : f)) });
      }),
      http.post(url("/jobs/retry"), () => HttpResponse.json({ retrying: true })),
    );
    return {
      asked,
      change,
      /** The record as the stand-in holds it now. */
      record: () => rec,
      holdNextRead() {
        const g = gate();
        hold = g.held;
        return g;
      },
    };
  }
  /** Each kind of change the panel draws the answer of: how it is made, and what is then on the screen. */
  const CHANGES: Array<{ what: string; make(region: HTMLElement): void; shown(region: HTMLElement): void }> = [
    {
      what: "a hidden line",
      make: (region) => {
        fireEvent.contextMenu(lineOf(region, "one.m4a")!);
        fireEvent.click(screen.getByRole("menuitem", { name: HIDE }));
      },
      shown: (region) => {
        expect(lineOf(region, "one.m4a")).toBeUndefined();
        expect(notListed(region)?.querySelector(".ao-files-hidden__count")?.textContent).toBe("2 destroyed files are not listed.");
      },
    },
    {
      what: "List again",
      make: (region) => void fireEvent.click(listAgainOf(region)),
      shown: (region) => {
        expect(lineOf(region, "zero.m4a")).toBeTruthy();
        expect(notListed(region)).toBeNull();
      },
    },
    {
      what: "a saved title",
      make: (region) => {
        fireEvent.click(within(region).getByRole("button", { name: "Edit details" }));
        fireEvent.change(within(region).getByLabelText("Title"), { target: { value: "Ethnography at Work, revised" } });
        fireEvent.click(within(region).getByRole("button", { name: "Save" }));
      },
      shown: (region) => {
        expect(within(region).getByRole("heading", { level: 2 }).textContent).toBe("Ethnography at Work, revised");
        expect(within(region).queryByRole("button", { name: "Save" })).toBeNull();
      },
    },
    {
      what: "a recheck",
      make: (region) => void fireEvent.click(within(region).getByRole("button", { name: "Recheck" })),
      shown: (region) => void expect(within(region).queryByRole("button", { name: "Title: Conflict" })).not.toBeNull(),
    },
    {
      what: "a confirmed value",
      make: (region) => {
        fireEvent.click(within(region).getByRole("button", { name: "Publication date: Conflict" }));
        fireEvent.click(screen.getByRole("radio", { name: /2018/ }));
        fireEvent.click(screen.getByRole("button", { name: "Confirm this value" }));
      },
      shown: (region) => {
        expect(within(region).queryByRole("button", { name: "Publication date: Confirmed by you" })).not.toBeNull();
        expect(within(region).queryByText("2018")).not.toBeNull();
      },
    },
  ];
  const commentsOf = (region: HTMLElement) => within(region).queryByRole("region", { name: COMMENTS_TEXT.heading });
  /** Waits until every read the panel asked for has ended, then one more turn for the panel to draw. */
  async function readsEnded(called: Record<string, number>, settled: Record<string, number>) {
    await waitFor(() => expect(settled.get).toBe(called.get));
    await act(() => new Promise<void>((r) => setTimeout(r, 0)));
  }

  for (const c of CHANGES) {
    it(`FR-873: ${c.what}, made while the source is read again: the older read, answered last, does not take it back; one more read brings the saved comments back`, async () => {
      const service = serveChanges();
      const { api, called, settled } = countedApi();
      const view = render(<SourceDetail {...props(api)} sourceId="s1" refreshKey={0} />);
      const region = await screen.findByRole("region", { name: "Source details" });
      await waitFor(() => expect(lineOf(region, "one.m4a")).toBeTruthy());
      expect(commentsOf(region)).not.toBeNull();
      // A second read goes out (a project check finished): it holds the record from before the change.
      const older = service.holdNextRead();
      view.rerender(<SourceDetail {...props(api)} sourceId="s1" refreshKey={1} />);
      await waitFor(() => expect(service.asked.reads).toBe(2));
      c.make(region);
      await waitFor(() => c.shown(region));
      older.open();
      await readsEnded(called, settled);
      c.shown(region);
      await waitFor(() => expect(commentsOf(region)).not.toBeNull());
      c.shown(region);
      expect(called.get).toBe(3);
    });

    it(`FR-873: ${c.what}, made while a read of the 'Try again' follow-up is out: that read, answered last, does not take it back, and the follow-up goes on to its end`, async () => {
      const service = serveChanges();
      const { api, called, settled } = countedApi();
      render(<SourceDetail {...props(api)} sourceId="s1" retryPollMs={20} />);
      const region = await screen.findByRole("region", { name: "Source details" });
      await waitFor(() => expect(lineOf(region, "one.m4a")).toBeTruthy());
      const work = () => within(region).queryByRole("region", { name: "Viewing copies and text recognition" });
      const older = service.holdNextRead();
      fireEvent.click(within(work()!).getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(service.asked.reads).toBe(2));
      c.make(region);
      await waitFor(() => c.shown(region));
      // The next read of the follow-up is held too: what is on the screen until then is what the older one left there.
      const next = service.holdNextRead();
      older.open();
      await waitFor(() => expect(service.asked.reads).toBe(3));
      c.shown(region);
      // The work finishes: the follow-up reads on until it sees that, and then stops.
      service.change({ pendingProxies: [] });
      next.open();
      await waitFor(() => expect(work()).toBeNull());
      await readsEnded(called, settled);
      c.shown(region);
      expect(commentsOf(region)).not.toBeNull();
      expect(called.get).toBe(4);
    });
  }

  it("FR-873: the changes made while no read is out ask for no read", async () => {
    serveChanges();
    const { api, called } = countedApi();
    render(<SourceDetail {...props(api)} sourceId="s1" />);
    const region = await screen.findByRole("region", { name: "Source details" });
    await waitFor(() => expect(lineOf(region, "one.m4a")).toBeTruthy());
    for (const c of CHANGES) {
      c.make(region);
      await waitFor(() => c.shown(region));
    }
    expect(called.get).toBe(1);
    expect(commentsOf(region)).not.toBeNull();
  });

  it.each(["answers", "fails"])("FR-873: the older read %s just after the change, before the screen is redrawn: nothing of it is shown, not even until the next read is answered", async (end) => {
    const before = { ...SOURCE_FILE, assets: [gone("g1", "one.m4a")] };
    const after = { ...SOURCE_FILE, assets: [gone("g1", "one.m4a", { hiddenFromListAt: HID })] };
    server.use(http.get(url("/styles"), () => HttpResponse.json(STYLES)));
    let hidden!: (f: unknown) => void;
    let older!: (f: unknown) => void;
    let reads = 0;
    const real = testApi();
    const answers = [Promise.resolve<unknown>(before), new Promise<unknown>((answer, fail) => (older = end === "fails" ? () => fail(new Error("The older read failed.")) : answer))];
    const sources = {
      ...real.sources,
      // The third read, the one the change asks for, is never answered here.
      get: (() => answers[reads++] ?? new Promise(() => undefined)) as unknown as typeof real.sources.get,
      hideRow: (() => new Promise((r) => (hidden = r))) as unknown as typeof real.sources.hideRow,
    };
    const api = { ...real, sources };
    const view = render(<SourceDetail {...props(api)} sourceId="s1" refreshKey={0} />);
    const region = await screen.findByRole("region", { name: "Source details" });
    await waitFor(() => expect(lineOf(region, "one.m4a")).toBeTruthy());
    view.rerender(<SourceDetail {...props(api)} sourceId="s1" refreshKey={1} />);
    expect(reads).toBe(2);
    fireEvent.contextMenu(lineOf(region, "one.m4a")!);
    fireEvent.click(screen.getByRole("menuitem", { name: HIDE }));
    // React redraws only at the end of `act`: the two answers arrive one after the other before that.
    await act(async () => {
      hidden(after);
      await new Promise((r) => setTimeout(r, 0));
      older(before);
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(lineOf(region, "one.m4a")).toBeUndefined();
    expect(notListed(region)?.querySelector(".ao-files-hidden__count")?.textContent).toBe(ONE);
    expect(within(region).queryByRole("alert")).toBeNull();
    expect(reads).toBe(3);
  });

  it("FR-873: a change made between two reads of the 'Try again' follow-up: the next one, asked for after it, is drawn", async () => {
    const service = serveChanges();
    const { api, called, settled } = countedApi();
    render(<SourceDetail {...props(api)} sourceId="s1" retryPollMs={1500} />);
    const region = await screen.findByRole("region", { name: "Source details" });
    await waitFor(() => expect(lineOf(region, "one.m4a")).toBeTruthy());
    fireEvent.click(within(region).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(called.get).toBe(2));
    await readsEnded(called, settled);
    CHANGES[0]!.make(region);
    await waitFor(() => CHANGES[0]!.shown(region));
    expect(called.get, "the follow-up still waits").toBe(2);
    service.change({ source: { ...PROXY_FAILED_SOURCE.source, publisher: "Harbour Press" } });
    await waitFor(() => expect(within(region).queryByText("Harbour Press")).not.toBeNull(), { timeout: 4000 });
    expect(called.get, "drawn from the very next read").toBe(3);
    CHANGES[0]!.shown(region);
  });

  // ---- FR-1149 (2): the page's read and the "Try again" follow-up's are out together ----
  const HARBOUR = { ...PROXY_FAILED_SOURCE.source, publisher: "Harbour Press" };
  it("FR-1149: a read of the page, answered after a newer read of the 'Try again' follow-up, is not drawn; the saved comments come back all the same", async () => {
    const service = serveChanges();
    const { api, called, settled } = countedApi();
    const view = render(<SourceDetail {...props(api)} sourceId="s1" refreshKey={0} retryPollMs={20} />);
    const region = await screen.findByRole("region", { name: "Source details" });
    await waitFor(() => expect(lineOf(region, "one.m4a")).toBeTruthy());
    const older = service.holdNextRead();
    view.rerender(<SourceDetail {...props(api)} sourceId="s1" refreshKey={1} retryPollMs={20} />);
    await waitFor(() => expect(service.asked.reads).toBe(2));
    service.change({ source: HARBOUR, pendingProxies: [] });
    fireEvent.click(within(region).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(within(region).queryByText("Harbour Press")).not.toBeNull());
    expect(commentsOf(region), "they wait for the page's own read").toBeNull();
    older.open();
    await readsEnded(called, settled);
    expect(within(region).queryByText("Harbour Press")).not.toBeNull();
    expect(within(region).queryByRole("region", { name: "Viewing copies and text recognition" })).toBeNull();
    expect(commentsOf(region)).not.toBeNull();
    expect(called.get).toBe(3);
  });

  it("FR-1149: a read of the 'Try again' follow-up, answered after a newer read of the page, is not drawn, and the follow-up goes on to its end", async () => {
    const service = serveChanges();
    const { api, called, settled } = countedApi();
    const view = render(<SourceDetail {...props(api)} sourceId="s1" refreshKey={0} retryPollMs={20} />);
    const region = await screen.findByRole("region", { name: "Source details" });
    await waitFor(() => expect(lineOf(region, "one.m4a")).toBeTruthy());
    const older = service.holdNextRead();
    fireEvent.click(within(region).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(service.asked.reads).toBe(2));
    service.change({ source: HARBOUR });
    view.rerender(<SourceDetail {...props(api)} sourceId="s1" refreshKey={1} retryPollMs={20} />);
    await waitFor(() => expect(within(region).queryByText("Harbour Press")).not.toBeNull());
    // The follow-up's next read is held too: what is on the screen until then is what the older one left there.
    const next = service.holdNextRead();
    older.open();
    await waitFor(() => expect(service.asked.reads).toBe(4));
    expect(within(region).queryByText("Harbour Press")).not.toBeNull();
    service.change({ pendingProxies: [] });
    next.open();
    await waitFor(() => expect(within(region).queryByRole("region", { name: "Viewing copies and text recognition" })).toBeNull());
    await readsEnded(called, settled);
    expect(within(region).queryByText("Harbour Press")).not.toBeNull();
    expect(commentsOf(region)).not.toBeNull();
    expect(called.get).toBe(5);
  });

  // ---- FR-1149 (3): two changes of a source are out together, and the older one's answer can come last ----
  /**
   * `serveChanges`, with the answers of "Recheck" and of a confirmation held. Each change is made when its request
   * arrives, as the service does, and its answer is the record as it was just then; the answer waits until `open()`.
   */
  function serveHeldChanges(hold: { confirm?: boolean } = {}) {
    const service = serveChanges();
    const recheck = gate();
    const confirm = gate();
    const asked = { rechecks: 0, confirms: 0 };
    onTestFinished(() => {
      recheck.open();
      confirm.open();
    });
    server.use(
      http.post(url("/projects/:id/sources/:sid/recheck"), async () => {
        asked.rechecks++;
        const answer = service.change({ fields: service.record().fields.map((f) => (f.field === "/title" ? { ...f, status: "conflict", reason: "The DOI resolves to a different work." } : f)) });
        await recheck.held;
        return answer;
      }),
      http.patch(url("/projects/:id/sources/:sid/fields"), async ({ request }) => {
        asked.confirms++;
        const { field, value } = (await request.json()) as { field: string; value: unknown };
        const rec = service.record();
        const answer = service.change({ source: { ...rec.source, [field.slice(1)]: value }, fields: rec.fields.map((f) => (f.field === field ? { ...f, status: "user-confirmed", checks: ["user"] } : f)) });
        if (hold.confirm) await confirm.held;
        return answer;
      }),
    );
    return { service, recheck, confirm, asked };
  }
  const RECHECK = CHANGES[3]!;
  const CONFIRM = CHANGES[4]!;
  /** The panel on s1, read once; then "Recheck" is pressed (its answer is held) and a value is confirmed. */
  async function recheckThenConfirm(hold: { confirm?: boolean } = {}) {
    const held = serveHeldChanges(hold);
    const counted = countedApi();
    const onChanged = vi.fn();
    const view = render(<SourceDetail {...props(counted.api)} sourceId="s1" onChanged={onChanged} />);
    const region = await screen.findByRole("region", { name: "Source details" });
    await waitFor(() => expect(lineOf(region, "one.m4a")).toBeTruthy());
    await readsEnded(counted.called, counted.settled);
    expect(counted.called.get).toBe(1);
    RECHECK.make(region);
    await waitFor(() => expect(held.asked.rechecks).toBe(1));
    CONFIRM.make(region);
    await waitFor(() => expect(held.asked.confirms).toBe(1));
    return { ...held, ...counted, view, region, onChanged };
  }

  it("FR-1149 (3): a recheck's answer that comes after the answer of a confirmation sent later is not drawn: the value stays confirmed, and one further read brings what is shown", async () => {
    const { service, recheck, region, called, settled, onChanged } = await recheckThenConfirm();
    await waitFor(() => CONFIRM.shown(region));
    expect(within(region).queryByText(/Rechecked\./), "the recheck's answer is still held").toBeNull();
    // Something else changes in the library meanwhile: only a read made from now on can show it.
    service.change({ source: { ...service.record().source, publisher: "Harbour Press" } });
    recheck.open();
    await within(region).findByText(/Rechecked\./);
    CONFIRM.shown(region);
    await waitFor(() => expect(called.get).toBe(2));
    await readsEnded(called, settled);
    CONFIRM.shown(region);
    RECHECK.shown(region);
    expect(within(region).queryByText("Harbour Press"), "what the further read answered is shown").not.toBeNull();
    expect(called.get, "exactly one further read").toBe(2);
    // The rest of the recheck's end is as ever: its note, its button, the list told.
    expect(within(region).getByText(/Rechecked\./)).toBeTruthy();
    expect((within(region).getByRole("button", { name: "Recheck" }) as HTMLButtonElement).disabled).toBe(false);
    expect(onChanged).toHaveBeenCalledTimes(2);
  });

  it("FR-1149 (3): the same two changes, answered in the order they were sent: both are drawn, and nothing is read again", async () => {
    const { recheck, confirm, region, called, settled } = await recheckThenConfirm({ confirm: true });
    recheck.open();
    await waitFor(() => RECHECK.shown(region));
    expect(within(region).queryByRole("button", { name: "Publication date: Conflict" })).not.toBeNull();
    confirm.open();
    await waitFor(() => CONFIRM.shown(region));
    RECHECK.shown(region);
    await readsEnded(called, settled);
    expect(called.get, "no further read").toBe(1);
  });

  it("FR-1149 (3): a read of the 'Try again' follow-up, sent before the older answer came and answered after it, is not drawn", async () => {
    const { service, recheck, region, called, settled } = await recheckThenConfirm();
    await waitFor(() => CONFIRM.shown(region));
    // The follow-up's read is sent now and held: it holds the record as it is at this moment.
    service.change({ source: { ...service.record().source, publisher: "Tide Books" } });
    const followUp = service.holdNextRead();
    fireEvent.click(within(region).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(service.asked.reads).toBe(2));
    service.change({ source: { ...service.record().source, publisher: "Harbour Press" } });
    // The recheck's older answer arrives: it is not drawn and asks for the record again; that read is held too.
    const again = service.holdNextRead();
    recheck.open();
    await within(region).findByText(/Rechecked\./);
    await waitFor(() => expect(service.asked.reads).toBe(3));
    followUp.open();
    await settledTo(settled, "get", 2);
    expect(within(region).queryByText("Tide Books"), "a read sent before the older change's answer is not drawn").toBeNull();
    CONFIRM.shown(region);
    again.open();
    await within(region).findByText("Harbour Press");
    CONFIRM.shown(region);
    expect(called.get).toBe(3);
  });

  it("FR-1149 (3): the older answer comes after another source was opened: nothing of it is drawn and nothing is read for it", async () => {
    const { recheck, region, called, settled, view, api, service } = await recheckThenConfirm();
    await waitFor(() => CONFIRM.shown(region));
    view.rerender(<SourceDetail {...props(api)} sourceId="s2" />);
    await waitFor(() => expect(called.get).toBe(2));
    await readsEnded(called, settled);
    CONFIRM.shown(region);
    const reads = service.asked.reads;
    recheck.open();
    await act(() => new Promise<void>((r) => setTimeout(r, 60)));
    await readsEnded(called, settled);
    CONFIRM.shown(region);
    expect(within(region).queryByText(/Rechecked\./)).toBeNull();
    expect(service.asked.reads, "nothing is read for the source left behind").toBe(reads);
    expect(called.get).toBe(2);
  });

  it("FR-1149 (3): the older answer comes while 'Edit details' is open with a word typed: the word stays in the form", async () => {
    const { recheck, region, called, settled } = await recheckThenConfirm();
    await waitFor(() => CONFIRM.shown(region));
    fireEvent.click(within(region).getByRole("button", { name: "Edit details" }));
    fireEvent.change(within(region).getByLabelText("Title"), { target: { value: "Ethnography at Work, tides" } });
    recheck.open();
    await waitFor(() => expect(called.get).toBe(2));
    await readsEnded(called, settled);
    expect((within(region).getByLabelText("Title") as HTMLInputElement).value).toBe("Ethnography at Work, tides");
    expect(within(region).queryByRole("button", { name: "Save" })).not.toBeNull();
  });

  // ---- FR-883 (a), (b): where the focus and the menu are after a real right click ----
  describe("FR-883: a right click as a browser makes it, inside the library's main part", () => {
    /** The panel inside the screen's main part, which a press on anything else in it gives the focus to. */
    async function inMain(ctrlClick = false) {
      const asked = serve([live, gone("gone", "talk.m4a")]);
      render(
        <main tabIndex={-1}>
          <SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} />
        </main>,
      );
      const region = await screen.findByRole("region", { name: "Source details" });
      await within(region).findByRole("heading", { name: "Files" });
      const user = userEvent.setup();
      const line = lineOf(region, "talk.m4a")!;
      const recheck = within(region).getByRole("button", { name: "Recheck" });
      const open = async () => {
        if (ctrlClick) {
          await user.keyboard("{Control>}");
          await user.pointer({ target: line, keys: "[MouseLeft>]" });
          fireEvent.contextMenu(line, { ctrlKey: true });
          await user.pointer({ target: line, keys: "[/MouseLeft]" });
          await user.keyboard("{/Control}");
        } else await user.pointer({ target: line, keys: "[MouseRight]" });
        expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: HIDE }));
      };
      recheck.focus();
      return { asked, region, user, line, recheck, open };
    }

    for (const ctrlClick of [false, true]) {
      it(`${ctrlClick ? "a Control-click" : "the right button"}: Escape, Tab and a press on empty space each give the focus back to the control that had it`, async () => {
        const { asked, region, user, recheck, open } = await inMain(ctrlClick);
        for (const close of [() => user.keyboard("{Escape}"), () => user.keyboard("{Tab}"), () => user.click(within(region).getByRole("heading", { name: "Ethnography at Work" }))]) {
          await open();
          await close();
          expect(screen.queryByRole("menu")).toBeNull();
          expect(document.activeElement).toBe(recheck);
        }
        expect(asked.hides).toEqual([]);
      });
    }

    it("a press on another button leaves the focus on that button", async () => {
      const { region, user, open } = await inMain();
      await open();
      const edit = within(region).getByRole("button", { name: "Edit details" });
      await user.pointer({ target: edit, keys: "[MouseLeft>]" });
      expect(screen.queryByRole("menu")).toBeNull();
      expect(document.activeElement).toBe(edit);
    });

    it("a press on a collection in the tree beside it that is not the current one leaves the focus on that row", async () => {
      const { user, open } = await inMain();
      const onSelect = vi.fn();
      render(<CollectionTree collections={[{ id: "c1", name: "Interviews" }] as never} selectedId={undefined} onSelect={onSelect} />);
      const row = screen.getByRole("treeitem", { name: "Interviews" });
      expect(row.tabIndex).toBe(-1);
      await open();
      await user.click(within(row).getByText("Interviews"));
      expect(screen.queryByRole("menu")).toBeNull();
      expect(onSelect).toHaveBeenCalledWith("c1");
      expect(document.activeElement).toBe(row);
    });

    it("a press of the left button alone, and any press on a file that is not destroyed, is the browser's", async () => {
      const { region, line } = await inMain();
      expect(fireEvent.mouseDown(line, { button: 0 })).toBe(true);
      expect(fireEvent.mouseDown(lineOf(region, "live.pdf")!, { button: 2 })).toBe(true);
      expect(fireEvent.mouseDown(line, { button: 2 })).toBe(false);
    });

    /** The line stands at 100, 50 and is 300 wide; the menu is `menu` wide. */
    function laidOut(menu: number) {
      const spy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
        if (this.matches(".ao-file-line--destroyed")) return new DOMRect(100, 50, 300, 20);
        if (this.matches(".ao-file-menu")) return new DOMRect(0, 0, menu, 30);
        return new DOMRect();
      });
      onTestFinished(() => spy.mockRestore());
    }
    const place = () => {
      const { left, top } = screen.getByRole("menu").style;
      return { left, top };
    };

    it("the menu opens where the click was, moved left where it would pass the line's right edge, never past its left edge", async () => {
      serve([gone("gone", "talk.m4a")]);
      const { region } = await panel();
      const line = lineOf(region, "talk.m4a")!;
      laidOut(150);
      fireEvent.contextMenu(line, { clientX: 120, clientY: 60 });
      expect(place()).toEqual({ left: "20px", top: "10px" });
      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
      fireEvent.contextMenu(line, { clientX: 390, clientY: 55 });
      expect(place()).toEqual({ left: "150px", top: "5px" });
      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
      laidOut(400);
      fireEvent.contextMenu(line, { clientX: 390, clientY: 55 });
      expect(place()).toEqual({ left: "0px", top: "5px" });
    });

    it("a right click on the open menu itself moves nothing, and the browser's own menu does not come", async () => {
      const { user, recheck, line } = await inMain();
      laidOut(150);
      fireEvent.contextMenu(line, { clientX: 120, clientY: 60 });
      const menu = screen.getByRole("menu");
      const item = screen.getByRole("menuitem", { name: HIDE });
      expect(fireEvent.mouseDown(item, { button: 2, clientX: 160, clientY: 70 })).toBe(false);
      expect(fireEvent.contextMenu(item, { clientX: 160, clientY: 70 })).toBe(false);
      expect(screen.getByRole("menu")).toBe(menu);
      expect(place()).toEqual({ left: "20px", top: "10px" });
      expect(document.activeElement).toBe(item);
      await user.keyboard("{Escape}");
      expect(document.activeElement).toBe(recheck);
    });

    it("a read of the record that still draws the line leaves the menu in its place", async () => {
      serveMany({ s1: [gone("g1", "one.m4a")] });
      const { api, settled } = countedApi();
      const view = render(<SourceDetail {...props(api)} sourceId="s1" refreshKey={0} />);
      const region = await screen.findByRole("region", { name: "Source details" });
      await waitFor(() => expect(lineOf(region, "one.m4a")).toBeTruthy());
      laidOut(150);
      fireEvent.contextMenu(lineOf(region, "one.m4a")!, { clientX: 120, clientY: 60 });
      const menu = screen.getByRole("menu");
      const reads = settled.get;
      view.rerender(<SourceDetail {...props(api)} sourceId="s1" refreshKey={1} />);
      await settledTo(settled, "get", reads + 1);
      expect(screen.getByRole("menu")).toBe(menu);
      expect(place()).toEqual({ left: "20px", top: "10px" });
    });
  });

  // ---- R29-H fixes: the open menu does not outlive the record it was opened on (H-2) ----
  // R29-H M2 (replaces H-2's "closed when the panel reads its record again"): a read that still draws the line keeps it.
  it("R29-H M2: a re-read the person did not start (refreshKey) that still draws the line leaves the menu open: the same element, the focus still on its item", async () => {
    const { asked } = serveMany({ s1: [gone("g1", "one.m4a")] });
    const { api, settled } = countedApi();
    const view = render(<SourceDetail {...props(api)} sourceId="s1" refreshKey={0} />);
    const region = await screen.findByRole("region", { name: "Source details" });
    await waitFor(() => expect(lineOf(region, "one.m4a")).toBeTruthy());
    fireEvent.contextMenu(lineOf(region, "one.m4a")!);
    const menu = screen.getByRole("menu");
    const item = screen.getByRole("menuitem", { name: HIDE });
    expect(document.activeElement).toBe(item);
    const reads = settled.get;
    view.rerender(<SourceDetail {...props(api)} sourceId="s1" refreshKey={1} />);
    await settledTo(settled, "get", reads + 1);
    expect(screen.getByRole("menu")).toBe(menu);
    expect(menu.isConnected).toBe(true);
    expect(document.activeElement).toBe(item);
    expect(lineOf(region, "one.m4a")).toBeTruthy();
    expect(asked.hides).toEqual([]);
  });

  /**
   * The R29-H M1 to M4 case below. With `zeroMsTimersDueAtOnce`, every 0 ms timer comes due at once. The menu is closed
   * by a read the person did not start, and React runs the effect that gives the focus back in its next scheduler task
   * (setImmediate here). On a busy runner the 0 ms timer that ends a wait can come due before that task (CI #533); here
   * it always does, so that order no longer depends on the machine.
   */
  async function tryAgainFollowUpReads(zeroMsTimersDueAtOnce: boolean) {
    if (zeroMsTimersDueAtOnce) {
      const real = globalThis.setTimeout;
      const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) =>
        ms ? real(fn, ms, ...args) : (queueMicrotask(() => fn(...args)), 0)) as typeof setTimeout);
      onTestFinished(() => spy.mockRestore());
    }
    const { recs } = serveMany({ s1: [...PROXY_FAILED_SOURCE.assets, gone("g1", "one.m4a")] }, {}, { base: PROXY_FAILED_SOURCE });
    server.use(http.post(url("/jobs/retry"), () => HttpResponse.json({ retrying: true })));
    const { api, settled } = countedApi();
    render(<SourceDetail {...props(api)} sourceId="s1" retryPollMs={30} />);
    const region = await screen.findByRole("region", { name: "Source details" });
    await waitFor(() => expect(lineOf(region, "one.m4a")).toBeTruthy());
    const work = await screen.findByRole("region", { name: "Viewing copies and text recognition" });
    fireEvent.click(within(work).getByRole("button", { name: "Try again" }));
    await within(work).findByText("Trying again. This list follows the work as it finishes.");
    const recheck = within(region).getByRole("button", { name: "Recheck" });
    recheck.focus();
    fireEvent.contextMenu(lineOf(region, "one.m4a")!);
    const menu = screen.getByRole("menu");
    const item = screen.getByRole("menuitem", { name: HIDE });
    expect(document.activeElement).toBe(item);
    // M2: two of the follow-up's reads that still draw the line: the menu stays, the same element, with the focus.
    const reads = settled.get;
    await settledTo(settled, "get", reads + 2);
    expect(screen.getByRole("menu")).toBe(menu);
    expect(document.activeElement).toBe(item);
    // M1: hidden elsewhere; the follow-up's next read shows it hidden, and the menu is closed with it.
    recs.s1!.assets = recs.s1!.assets.map((a) => (a.id === "g1" ? { ...a, hiddenFromListAt: HID } : a));
    await waitFor(() => expect(lineOf(region, "one.m4a")).toBeUndefined());
    // CI #533: React runs the effect that gives the focus back in its next scheduler task (setImmediate here), which the
    // 0 ms timer ending the wait above can overtake on a busy runner; one setImmediate turn (in act) lets it run first.
    await act(() => new Promise<void>((resolve) => setImmediate(resolve)));
    const focusWhenClosed = document.activeElement;
    // M3: listed again (here), then more of the follow-up's reads: no menu, and none takes the focus.
    fireEvent.click(listAgainOf(region));
    await waitFor(() => expect(lineOf(region, "one.m4a")).toBeTruthy());
    const later = settled.get;
    await settledTo(settled, "get", later + 1);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement?.closest('[role="menu"]') ?? null).toBeNull();
    // M4: when the read closed the menu, the focus went where Escape puts it (Recheck, where it was before the right click).
    expect(focusWhenClosed).toBe(recheck);
  }

  it("R29-H M1 to M4: the 'Try again' follow-up's reads: one that still draws the line leaves the menu open; one that shows it hidden closes it and gives the focus back; listed again, the line shows no menu and takes no focus", () =>
    tryAgainFollowUpReads(false));

  it("R29-H M1 to M4, whatever the machine's speed: the focus given back when a follow-up read closes the menu (CI #533)", () => tryAgainFollowUpReads(true));

  it("R29-H M4: a menu closed by a read while it holds the focus, opened when no element had the focus: the focus goes to the Files heading, not to the page's body", async () => {
    const { recs } = serveMany({ s1: [gone("g1", "one.m4a"), gone("g2", "two.m4a")] });
    const { api, settled } = countedApi();
    const view = render(<SourceDetail {...props(api)} sourceId="s1" refreshKey={0} />);
    const region = await screen.findByRole("region", { name: "Source details" });
    await waitFor(() => expect(lineOf(region, "one.m4a")).toBeTruthy());
    const heading = within(region).getByRole("heading", { name: "Files" });
    expect(document.activeElement).toBe(document.body);
    fireEvent.contextMenu(lineOf(region, "one.m4a")!);
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: HIDE }));
    recs.s1!.assets = recs.s1!.assets.map((a) => (a.id === "g1" ? { ...a, hiddenFromListAt: HID } : a));
    const reads = settled.get;
    view.rerender(<SourceDetail {...props(api)} sourceId="s1" refreshKey={1} />);
    await settledTo(settled, "get", reads + 1);
    expect(lineOf(region, "one.m4a")).toBeUndefined();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(heading);
  });

  it("R29-H M4: a menu closed by a read (its file no longer in the record) while it holds the focus, when the element it would give the focus back to has left the page: the focus goes to the Files heading", async () => {
    const { recs } = serveMany({ s1: [gone("g1", "one.m4a"), gone("g2", "two.m4a", { hiddenFromListAt: HID })] });
    const { api, settled } = countedApi();
    const view = render(<SourceDetail {...props(api)} sourceId="s1" refreshKey={0} />);
    const region = await screen.findByRole("region", { name: "Source details" });
    await waitFor(() => expect(lineOf(region, "one.m4a")).toBeTruthy());
    const heading = within(region).getByRole("heading", { name: "Files" });
    const again = listAgainOf(region);
    again.focus();
    fireEvent.contextMenu(lineOf(region, "one.m4a")!);
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: HIDE }));
    // Elsewhere: two.m4a is listed again (so List again leaves the page) and one.m4a's file leaves the record.
    recs.s1!.assets = recs.s1!.assets.filter((a) => a.id !== "g1").map((a) => Object.fromEntries(Object.entries(a).filter(([k]) => k !== "hiddenFromListAt")));
    const reads = settled.get;
    view.rerender(<SourceDetail {...props(api)} sourceId="s1" refreshKey={1} />);
    await settledTo(settled, "get", reads + 1);
    expect(lineOf(region, "two.m4a")).toBeTruthy();
    expect(again.isConnected).toBe(false);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(heading);
  });

  for (const way of ["Escape", "Tab", "a press outside"] as const) {
    it(`R29-H M4: ${way} closes a menu opened while List again is out (its button disabled): the focus goes to the Files heading, not to the page's body`, async () => {
      const a = gate();
      const { asked } = serveMany({ s1: [gone("g1", "one.m4a"), gone("g0", "zero.m4a", { hiddenFromListAt: HID })] }, { s1: a.held });
      render(<SourceDetail {...props()} sourceId="s1" />);
      const region = await screen.findByRole("region", { name: "Source details" });
      await waitFor(() => expect(lineOf(region, "one.m4a")).toBeTruthy());
      const heading = within(region).getByRole("heading", { name: "Files" });
      const again = listAgainOf(region);
      again.focus();
      fireEvent.click(again);
      await waitFor(() => expect(asked.shows).toEqual(["s1"]));
      expect(again.disabled).toBe(true);
      fireEvent.contextMenu(lineOf(region, "one.m4a")!);
      const menu = screen.getByRole("menu");
      expect(menu.contains(document.activeElement)).toBe(true);
      if (way === "a press outside") fireEvent.mouseDown(within(region).getByRole("heading", { name: "Ethnography at Work" }));
      else fireEvent.keyDown(menu, { key: way });
      expect(screen.queryByRole("menu")).toBeNull();
      expect(document.activeElement).toBe(heading);
      expect(asked.hides).toEqual([]);
      a.open();
      await waitFor(() => expect(asked.answered).toBe(1));
    });
  }

  it("H-2: the open menu is closed when the source changes, and does not open on the next source's file of the same id", async () => {
    serveMany({ s1: [gone("g1", "one.m4a")], s2: [gone("g1", "other.m4a")] });
    const { api, settled } = countedApi();
    const view = render(<SourceDetail {...props(api)} sourceId="s1" />);
    const region = await screen.findByRole("region", { name: "Source details" });
    await waitFor(() => expect(lineOf(region, "one.m4a")).toBeTruthy());
    fireEvent.contextMenu(lineOf(region, "one.m4a")!);
    expect(screen.getByRole("menu")).toBeTruthy();
    const reads = settled.get;
    view.rerender(<SourceDetail {...props(api)} sourceId="s2" />);
    await settledTo(settled, "get", reads + 1);
    expect(lineOf(region, "other.m4a")).toBeTruthy();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("H-2: a line whose menu was open, then hidden (seen on a new read) and listed again, shows no menu", async () => {
    const { asked, recs } = serveMany({ s1: [gone("g1", "one.m4a"), gone("g2", "two.m4a")] });
    const { api, settled } = countedApi();
    const view = render(<SourceDetail {...props(api)} sourceId="s1" refreshKey={0} />);
    const region = await screen.findByRole("region", { name: "Source details" });
    await waitFor(() => expect(lineOf(region, "one.m4a")).toBeTruthy());
    fireEvent.contextMenu(lineOf(region, "one.m4a")!);
    expect(screen.getByRole("menu", { name: "one.m4a" })).toBeTruthy();
    // Hidden elsewhere (another window): the panel's next read shows it hidden.
    recs.s1!.assets = recs.s1!.assets.map((a) => (a.id === "g1" ? { ...a, hiddenFromListAt: HID } : a));
    view.rerender(<SourceDetail {...props(api)} sourceId="s1" refreshKey={1} />);
    await waitFor(() => expect(lineOf(region, "one.m4a")).toBeUndefined());
    fireEvent.click(listAgainOf(region));
    await settledTo(settled, "showRows", 1);
    expect(lineOf(region, "one.m4a")).toBeTruthy();
    expect(asked.shows).toEqual(["s1"]);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  // ---- R29-H rule F: the focus is moved to the Files heading only when it is lost ----
  it("R29-H F2 (a): a hide asked through the menu that fails on the network, nothing else touched: the focus is on the Files heading", async () => {
    serveMany({ s1: [gone("g1", "one.m4a")] }, {}, { ends: { s1: "net" } });
    const { api, settled } = countedApi();
    render(<SourceDetail {...props(api)} sourceId="s1" />);
    const region = await screen.findByRole("region", { name: "Source details" });
    await waitFor(() => expect(lineOf(region, "one.m4a")).toBeTruthy());
    const heading = within(region).getByRole("heading", { name: "Files" });
    const reads = settled.get;
    fireEvent.contextMenu(lineOf(region, "one.m4a")!);
    fireEvent.click(screen.getByRole("menuitem", { name: HIDE }));
    await settledTo(settled, "hideRow", 1);
    await settledTo(settled, "get", reads + 1);
    expect(await within(region).findByRole("alert")).toBeTruthy();
    expect(lineOf(region, "one.m4a")).toBeTruthy();
    expect(document.activeElement).toBe(heading);
  });

  for (const end of ["answer", "refuse", "net"] as const) {
    it(`R29-H F2 (b): a hide is held and the person is in the Title field of Edit details when its ${end === "answer" ? "answer" : end === "refuse" ? "refusal (409)" : "network failure"} arrives: the focus stays in the Title field`, async () => {
      const a = gate();
      const { asked } = serveMany({ s1: [gone("g1", "one.m4a"), gone("g2", "two.m4a")] }, { s1: a.held }, end === "answer" ? {} : { ends: { s1: end } });
      const { api, settled } = countedApi();
      render(<SourceDetail {...props(api)} sourceId="s1" />);
      const region = await screen.findByRole("region", { name: "Source details" });
      await waitFor(() => expect(lineOf(region, "one.m4a")).toBeTruthy());
      fireEvent.contextMenu(lineOf(region, "one.m4a")!);
      fireEvent.click(screen.getByRole("menuitem", { name: HIDE }));
      await waitFor(() => expect(asked.hides).toEqual(["s1/g1"]));
      fireEvent.click(within(region).getByRole("button", { name: "Edit details" }));
      const title = within(region).getByLabelText("Title") as HTMLInputElement;
      title.focus();
      const reads = settled.get;
      a.open();
      await settledTo(settled, "hideRow", 1);
      if (end === "answer") expect(lineOf(region, "one.m4a")).toBeUndefined();
      else {
        await settledTo(settled, "get", reads + 1);
        expect(await within(region).findByRole("alert")).toBeTruthy();
      }
      expect(title.isConnected).toBe(true);
      expect(document.activeElement).toBe(title);
    });
  }

  for (const end of ["refuse", "net"] as const) {
    it(`R29-H F2 (c): a List again that is ${end === "refuse" ? "refused (409)" : "lost to a network failure"} keeps the focus on its button`, async () => {
      serveMany({ s1: [gone("g1", "one.m4a"), gone("g0", "zero.m4a", { hiddenFromListAt: HID })] }, {}, { ends: { s1: end } });
      const { api, settled } = countedApi();
      render(<SourceDetail {...props(api)} sourceId="s1" />);
      const region = await screen.findByRole("region", { name: "Source details" });
      await waitFor(() => expect(lineOf(region, "one.m4a")).toBeTruthy());
      const again = listAgainOf(region);
      again.focus();
      const reads = settled.get;
      fireEvent.click(again);
      await settledTo(settled, "showRows", 1);
      await settledTo(settled, "get", reads + 1);
      expect(await within(region).findByRole("alert")).toBeTruthy();
      expect(listAgainOf(region)).toBe(again);
      expect(again.disabled).toBe(false);
      expect(document.activeElement).toBe(again);
    });
  }

  it("R29-H F2 (d): List again answered with no hidden line left (its button gone): with the person in the Title field meanwhile, the focus stays there", async () => {
    const a = gate();
    const { asked } = serveMany({ s1: [gone("g1", "one.m4a", { hiddenFromListAt: HID })] }, { s1: a.held });
    const { api, settled } = countedApi();
    render(<SourceDetail {...props(api)} sourceId="s1" />);
    const region = await screen.findByRole("region", { name: "Source details" });
    const again = await waitFor(() => listAgainOf(region));
    again.focus();
    fireEvent.click(again);
    await waitFor(() => expect(asked.shows).toEqual(["s1"]));
    fireEvent.click(within(region).getByRole("button", { name: "Edit details" }));
    const title = within(region).getByLabelText("Title") as HTMLInputElement;
    title.focus();
    a.open();
    await settledTo(settled, "showRows", 1);
    expect(lineOf(region, "one.m4a")).toBeTruthy();
    expect(again.isConnected).toBe(false);
    expect(document.activeElement).toBe(title);
  });

  it("R29-H F2 (e): a menu opened on another destroyed line while List again is out stays open at the answer, the same element, and keeps the focus; Escape then gives it to the Files heading (List again has left the page)", async () => {
    const a = gate();
    const { asked } = serveMany({ s1: [gone("g1", "one.m4a"), gone("g0", "zero.m4a", { hiddenFromListAt: HID })] }, { s1: a.held });
    const { api, settled } = countedApi();
    render(<SourceDetail {...props(api)} sourceId="s1" />);
    const region = await screen.findByRole("region", { name: "Source details" });
    await waitFor(() => expect(lineOf(region, "one.m4a")).toBeTruthy());
    const heading = within(region).getByRole("heading", { name: "Files" });
    const again = listAgainOf(region);
    again.focus();
    fireEvent.click(again);
    await waitFor(() => expect(asked.shows).toEqual(["s1"]));
    fireEvent.contextMenu(lineOf(region, "one.m4a")!);
    const menu = screen.getByRole("menu");
    const had = document.activeElement;
    expect(menu.contains(had)).toBe(true);
    a.open();
    await settledTo(settled, "showRows", 1);
    expect(lineOf(region, "zero.m4a")).toBeTruthy();
    expect(again.isConnected).toBe(false);
    expect(screen.getByRole("menu")).toBe(menu);
    expect(document.activeElement).toBe(had);
    expect((screen.getByRole("menuitem", { name: HIDE }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(heading);
  });

  // ---- R29-H H-4: guards and details with no test before ----
  it("H-4 (c): two fast presses of the menu item send one hide; two fast presses of List again send one request", async () => {
    const a = gate();
    const { asked } = serveMany({ s1: [gone("g1", "one.m4a"), gone("g2", "two.m4a", { hiddenFromListAt: HID })] }, { s1: a.held });
    render(<SourceDetail {...props()} sourceId="s1" />);
    const region = await screen.findByRole("region", { name: "Source details" });
    await waitFor(() => expect(lineOf(region, "one.m4a")).toBeTruthy());
    fireEvent.contextMenu(lineOf(region, "one.m4a")!);
    const item = screen.getByRole("menuitem", { name: HIDE });
    fireEvent.click(item);
    fireEvent.click(item);
    a.open();
    await waitFor(() => expect(lineOf(region, "one.m4a")).toBeUndefined());
    expect(asked.hides).toEqual(["s1/g1"]);
    const b = gate();
    const again = serveMany({ s1: [gone("g1", "one.m4a", { hiddenFromListAt: HID }), gone("g2", "two.m4a", { hiddenFromListAt: HID })] }, { s1: b.held });
    fireEvent.click(listAgainOf(region));
    fireEvent.click(listAgainOf(region));
    b.open();
    await waitFor(() => expect(lineOf(region, "one.m4a")).toBeTruthy());
    expect(again.asked.shows).toEqual(["s1"]);
  });

  it("H-4 (d): hiding a destroyed original leaves its transcript's line and the link to the transcript as they were", async () => {
    const transcript = { ...TRANSCRIPT_SOURCE.assets[1]!, path: "Dissertation/Sources/s1/interview.vtt" };
    serveMany({ s1: [gone("a-audio", "interview.m4a"), transcript] });
    render(<SourceDetail {...props()} sourceId="s1" />);
    const region = await screen.findByRole("region", { name: "Source details" });
    await waitFor(() => expect(lineOf(region, "interview.vtt")).toBeTruthy());
    const words = lineOf(region, "interview.vtt")!.textContent;
    const link = await screen.findByRole("link", { name: "Open the transcript" });
    const href = link.getAttribute("href");
    expect(href).toBe("/transcript?project=p1&source=s1");
    fireEvent.contextMenu(lineOf(region, "interview.m4a")!);
    fireEvent.click(screen.getByRole("menuitem", { name: HIDE }));
    await waitFor(() => expect(lineOf(region, "interview.m4a")).toBeUndefined());
    expect(lineOf(region, "interview.vtt")!.textContent).toBe(words);
    expect(screen.getByRole("link", { name: "Open the transcript" }).getAttribute("href")).toBe(href);
    expect(notListed(region)!.querySelector(".ao-files-hidden__count")!.textContent).toBe(ONE);
  });
});

// FR-997: the record under the open form can change (a value confirmed in its box, a project check that finished). Save
// sends what the person changed in the form, never the text that a field was filled with and nobody touched.
describe("SourceDetail: \"Edit details\" while the record under it changes (FR-997)", () => {
  const OTHER_TITLE = "Ethnography at Work: A Study";
  const TITLE_CONFLICT = {
    ...FIELD_TITLE_VERIFIED, status: "conflict" as const, checks: ["draft-vs-evidence"], reason: "The title recorded here does not match what an online lookup (crossref) says.", current: "Ethnography at Work", values: [{ value: OTHER_TITLE, from: CROSSREF }],
  };

  /** The panel over a record the handlers keep (`first`: fields of it that differ), its form open. `saved`: the body of each save. */
  async function openForm(first: Record<string, unknown> = {}) {
    let rec = withFields([FIELD_ISSUED_CONFLICT, FIELD_PUBLISHER_SINGLE, TITLE_CONFLICT], { source: { ...SOURCE_FILE.source, ...first } }) as ReturnType<typeof withFields> & { source: Record<string, unknown> };
    const change = (source: Record<string, unknown>) => {
      rec = { ...rec, source: { ...rec.source, ...source } };
      return HttpResponse.json(rec);
    };
    const saved: Array<Record<string, unknown>> = [];
    server.use(
      http.get(url("/projects/:id/sources/:sid"), () => HttpResponse.json(rec)),
      http.get(url("/styles"), () => HttpResponse.json(STYLES)),
      http.patch(url("/projects/:id/sources/:sid"), async ({ request }) => {
        const patch = (await request.json()) as Record<string, unknown>;
        saved.push(patch);
        return change(patch);
      }),
      http.patch(url("/projects/:id/sources/:sid/fields"), async ({ request }) => {
        const { field, value } = (await request.json()) as { field: string; value: unknown };
        rec = { ...rec, fields: rec.fields.map((f) => (f.field === field ? { ...f, status: "user-confirmed" as const, checks: ["user"] } : f)) };
        return change({ [field.slice(1)]: value });
      }),
    );
    const at = (refreshKey: number) => <SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} refreshKey={refreshKey} />;
    const view = render(at(0));
    const region = await screen.findByRole("region", { name: "Source details" });
    await within(region).findByRole("heading", { level: 2, name: "Ethnography at Work" });
    const edit = () => void fireEvent.click(within(region).getByRole("button", { name: "Edit details" }));
    edit();
    const input = (name: "Title" | "Date" | "Publisher") => within(region).getByLabelText(name) as HTMLInputElement;
    return {
      region, saved, edit, input,
      type: (name: "Title" | "Date" | "Publisher", value: string) => void fireEvent.change(input(name), { target: { value } }),
      /** Presses Save and waits until the form is closed. */
      async save() {
        fireEvent.click(within(region).getByRole("button", { name: "Save" }));
        await waitFor(() => expect(within(region).queryByRole("button", { name: "Save" })).toBeNull());
      },
      /** The record changes elsewhere, and the panel reads it again under the open form (a project check finished). */
      async changedElsewhere(source: Record<string, unknown>, seen: string) {
        change(source);
        view.rerender(at(1));
        expect(await within(region).findByText(seen)).toBeTruthy();
      },
    };
  }

  it("a title confirmed in its box while the form is open, then only the publisher changed: the save carries the publisher alone, and the confirmed title stays", async () => {
    const { region, saved, edit, input, type, save } = await openForm();
    fireEvent.click(within(region).getByRole("button", { name: "Title: Conflict" }));
    fireEvent.click(screen.getByRole("radio", { name: /A Study/ }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm this value" }));
    await within(region).findByRole("heading", { level: 2, name: OTHER_TITLE });
    // The form keeps the text it was filled with.
    expect(input("Title").value).toBe("Ethnography at Work");
    type("Publisher", "Harbour Press");
    await save();
    expect(saved).toEqual([{ publisher: "Harbour Press" }]);
    expect(within(region).getByRole("heading", { level: 2 }).textContent).toBe(OTHER_TITLE);
    // Opened again, it is filled with the record as it is now.
    edit();
    expect([input("Title").value, input("Date").value, input("Publisher").value]).toEqual([OTHER_TITLE, "2019", "Harbour Press"]);
  });

  it("the record read again under the open form, then only the title changed: the newer date and publisher are not sent back, and the title's other versions are those on the screen", async () => {
    const { region, saved, input, type, save, changedElsewhere } = await openForm();
    const original = { lang: "en", kind: "original", value: "Ethnography at Work" };
    const translation = { lang: "ar", kind: "translation", value: "إثنوغرافيا في العمل" };
    await changedElsewhere({ issued: "2018", publisher: "Polity", title: { variants: [original, translation] } }, "Polity");
    expect([input("Title").value, input("Date").value, input("Publisher").value]).toEqual(["Ethnography at Work", "2019", "University Press"]);
    type("Title", "Ethnography at Work, revised");
    await save();
    expect(saved).toEqual([{ title: { variants: [{ ...original, value: "Ethnography at Work, revised" }, translation] } }]);
    expect(within(region).getByText("2018")).toBeTruthy();
    expect(within(region).getByText("Polity")).toBeTruthy();
  });

  it("a field the person did change wins over the newer record; one typed as the record already says it is not sent", async () => {
    const { region, saved, type, save, changedElsewhere } = await openForm();
    await changedElsewhere({ issued: "2018", publisher: "Polity" }, "Polity");
    type("Date", "2020");
    type("Publisher", "Polity");
    await save();
    expect(saved).toEqual([{ issued: "2020" }]);
    expect(within(region).getByText("2020")).toBeTruthy();
  });

  it("a stored publisher with a space at its end, untouched in the form, is not sent back without it", async () => {
    const { saved, input, type, save } = await openForm({ publisher: "University Press " });
    expect(input("Publisher").value).toBe("University Press ");
    type("Date", "2020");
    await save();
    expect(saved).toEqual([{ issued: "2020" }]);
  });

  it("nothing changed in the form but a space at an end, the record changed under it: Save closes the form and sends nothing", async () => {
    const { region, saved, type, save, changedElsewhere } = await openForm();
    await changedElsewhere({ issued: "2018", publisher: "Polity", title: { variants: [{ lang: "en", kind: "original", value: OTHER_TITLE }] } }, "Polity");
    type("Publisher", "University Press ");
    await save();
    expect(saved).toEqual([]);
    expect(within(region).getByRole("heading", { level: 2 }).textContent).toBe(OTHER_TITLE);
    expect(within(region).getByText("2018")).toBeTruthy();
  });

  it("a save whose answer is lost, the record then read again with what it saved: the first text typed back is sent; a field that save did not carry, and nobody touched, is not", async () => {
    const { region, saved, type, save, changedElsewhere } = await openForm();
    server.use(http.patch(url("/projects/:id/sources/:sid"), () => HttpResponse.error(), { once: true }));
    type("Publisher", "Harbour Press");
    fireEvent.click(within(region).getByRole("button", { name: "Save" }));
    await within(region).findByRole("alert");
    await changedElsewhere({ issued: "2018", publisher: "Harbour Press" }, "Harbour Press");
    type("Publisher", "University Press");
    await save();
    expect(saved).toEqual([{ publisher: "University Press" }]);
    expect(within(region).getByText("2018")).toBeTruthy();
  });

  it("a save that failed is sent again, the same, when Save is pressed again with nothing typed in between", async () => {
    const { region, saved, type, save } = await openForm();
    type("Publisher", "Harbour Press");
    let refused: unknown;
    server.use(
      http.patch(
        url("/projects/:id/sources/:sid"),
        async ({ request }) => {
          refused = await request.json();
          return HttpResponse.json({ error: { code: "INTERNAL", message: "It could not be saved." } }, { status: 500 });
        },
        { once: true },
      ),
    );
    fireEvent.click(within(region).getByRole("button", { name: "Save" }));
    await within(region).findByRole("alert");
    await save();
    expect([refused, ...saved]).toEqual([{ publisher: "Harbour Press" }, { publisher: "Harbour Press" }]);
  });

  it("a record without a date: the untouched empty date is not sent; a date typed and taken away again is not either", async () => {
    const { region, saved, type, save } = await openForm({ issued: undefined });
    type("Date", "2020");
    type("Date", "");
    type("Publisher", "Harbour Press");
    await save();
    expect(saved).toEqual([{ publisher: "Harbour Press" }]);
    expect(region).toBeTruthy();
  });

  it("an emptied title is not sent", async () => {
    const { region, saved, type, save } = await openForm();
    type("Title", "");
    type("Date", "2020");
    await save();
    expect(saved).toEqual([{ issued: "2020" }]);
    expect(within(region).getByRole("heading", { level: 2 }).textContent).toBe("Ethnography at Work");
  });

  it("an emptied date and an emptied publisher are sent, so that a wrong value can be taken away", async () => {
    const { saved, type, save } = await openForm();
    type("Date", "");
    type("Publisher", " ");
    await save();
    expect(saved).toEqual([{ issued: "", publisher: "" }]);
  });
});
