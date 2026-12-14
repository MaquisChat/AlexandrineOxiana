import { CAPTURE_RULES_UNREADABLE_TEXT, PAGE_CAPTURE_TEXT as t, type PageCaptureStatus } from "@ao/shared";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterAll, beforeAll, expect, it, onTestFinished } from "vitest";
import { BASE, errorResponse, mockCapture, OPEN_RULES, P1, P2, server, type CaptureSetup } from "../test/captureService";
import { catalogue } from "../test/msw-tools";
import { Capture } from "./Capture";

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());

const rules = OPEN_RULES.replace("[downloader]", "[downloader, page_fetch]");
const withDefault = rules + "    web-page: Consent\n";
const address = "https://example.test/research";
const path = `/projects/${P1}/page-capture`;
const captureId = "934ad13d-97e7-4b41-b5d1-833ebefd1bda";
const running = { captureId, phase: "opening" } as const;
const saved = { captureId, sourceId: "019a6f00-0000-7000-8000-000000000003", parts: ["pdf"], notes: [] } satisfies PageCaptureStatus["last"];
const event = { kind: "page", projectId: P1, phase: "saving", finished: true, ...saved };
const browser = { ...catalogue()[0]!, id: "page-browser", group: "capture", installed: true, managed: true, usable: true, components: [] };

function setup(options: CaptureSetup = {}) {
  const m = mockCapture({ governance: { [P1]: rules }, tools: [browser], ...options });
  const view = render(<Capture client={m.client} projectId={P1} />);
  return { m, view };
}

it("shows the switched-off explanation after the profile, without a page form", async () => {
  setup({ governance: { [P1]: OPEN_RULES } });
  const off = await screen.findByText(t.off);
  const profile = screen.getByRole("form", { name: "Capture profile" });
  expect(profile.compareDocumentPosition(off) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(off.closest("form")).toBeNull();
  expect(screen.queryByLabelText(t.label)).toBeNull();
});

it("keeps the social basis and page basis separate and follows only this project's page progress on its one stream", async () => {
  let status: PageCaptureStatus = {};
  const { m } = setup({
    encrypted: [P1], pageStatus: () => status,
    pageStart: () => {
      status = { running };
      return { captureId };
    },
  });
  const input = await screen.findByLabelText(t.label);
  expect(input.closest("form")).not.toBe(screen.getByRole("form", { name: "Capture profile" }));
  expect(screen.queryByText(/temporary, unencrypted copy/)).toBeNull();
  fireEvent.change(screen.getByLabelText("Legal basis"), { target: { value: "For links" } });
  fireEvent.change(input, { target: { value: address } });
  fireEvent.change(screen.getByLabelText(t.legalBasis), { target: { value: "For pages" } });
  const save = screen.getByRole("button", { name: t.save });
  await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(save);
  await screen.findByText(t.opening);
  expect(m.bodies(`POST ${path}`)).toEqual([{ url: address, legalBasis: "For pages" }]);
  expect(m.bodies(`POST /projects/${P1}/capture`)).toEqual([]);
  expect(m.bodies(`POST /projects/${P1}/capture-estimate`)).toEqual([]);
  expect(screen.getByText(/temporary, unencrypted copy/)).toBeTruthy();
  await waitFor(() => expect(m.queueReads()).toBe(1));
  await act(async () => {
    m.emit("capture.progress", { ...event, projectId: P2 });
    m.emit("capture.progress", { ...event, phase: "nonsense" });
    m.emit("capture.progress", { ...event, queueId: "wrong", phase: "nonsense" });
    m.emit("capture.progress", { kind: "page", projectId: P1, captureId, phase: "saving", finished: false });
  });
  await screen.findByText(t.saving);
  expect(screen.queryByText(t.pdf)).toBeNull();
  status = { last: saved };
  act(() => m.emit("capture.progress", { ...event, url: "private-value", title: "<img src=private-value>" }));
  await screen.findByText(t.pdf);
  expect(document.body.textContent).not.toContain("private-value");
  expect(screen.queryByText(/temporary, unencrypted copy/)).toBeNull();
  expect(m.streams()).toBe(1);
  expect(m.bodies(`GET /projects/${P1}/captures/wrong`)).toEqual([]);
  expect((screen.getByLabelText("Legal basis") as HTMLInputElement).value).toBe("For links");
});

it("leaves a valid page default to the service and recovers a finish missed during a disconnection", async () => {
  let status: PageCaptureStatus = { running };
  const { m } = setup({ governance: { [P1]: withDefault }, pageStatus: () => status });
  await screen.findByText(t.opening);
  expect(screen.queryByText(/temporary, unencrypted copy/)).toBeNull();
  await waitFor(() => expect(m.queueReads()).toBe(1));
  const reads = m.bodies(`GET ${path}`).length;
  status = { last: saved };
  act(() => m.closeStreams());
  await screen.findByText(t.pdf, undefined, { timeout: 3000 });
  expect(m.bodies(`GET ${path}`).length).toBeGreaterThan(reads);
  expect(m.streams()).toBe(1);
  await screen.findByLabelText(t.label);
  expect(screen.queryByLabelText(t.legalBasis)).toBeNull();
});

it("requires a readable policy and an explicit unlocked project with known encryption", async () => {
  const { m, view } = setup({ unreadable: [P1] });
  await screen.findByText(CAPTURE_RULES_UNREADABLE_TEXT);
  await screen.findByText("Thesis");
  expect(screen.queryByText(t.heading)).toBeNull();
  expect(m.bodies(`GET ${path}`)).toEqual([]);
  view.unmount();

  for (const flags of [{ unlocked: false, encrypted: true }, { encrypted: false }, { unlocked: true }]) {
    const next = setup({
      extra: [http.get(`${BASE}/projects`, () => HttpResponse.json({ projects: [{ id: P1, name: "Private", ...flags }] }))],
    });
    await screen.findByText("Private");
    await waitFor(() => expect(screen.queryByText(/Reading this project's rules/)).toBeNull());
    expect(screen.queryByText(t.heading)).toBeNull();
    expect(next.m.bodies(`GET ${path}`)).toEqual([]);
    next.view.unmount();
  }
});

it("drops a draft on service or project change and does not reuse the previous project's permission while reading", async () => {
  let release!: () => void;
  const hold = new Promise<void>(r => { release = r; });
  onTestFinished(release);
  const { m, view } = setup({
    extra: [http.get(`${BASE}/projects/${P2}/governance`, async () => { await hold; })],
  });
  const input = await screen.findByLabelText(t.label);
  fireEvent.change(input, { target: { value: address } });
  const client = { ...m.client };
  view.rerender(<Capture client={client} projectId={P1} />);
  expect(screen.queryByDisplayValue(address)).toBeNull();
  const fresh = await screen.findByLabelText(t.label);
  fireEvent.change(fresh, { target: { value: address } });
  view.rerender(<Capture client={client} projectId={P2} />);
  await screen.findByText("Fieldwork");
  expect(screen.queryByDisplayValue(address)).toBeNull();
  expect(screen.queryByText(t.heading)).toBeNull();
  expect(m.bodies(`GET /projects/${P2}/page-capture`)).toEqual([]);
  release();
  await screen.findByText(t.off);
});

it("clears the draft when the library closes or changes even if the project id is reused", async () => {
  const governance = { [P1]: rules };
  const { m } = setup({ governance });
  const input = await screen.findByLabelText(t.label);
  await waitFor(() => expect(m.queueReads()).toBe(1));
  fireEvent.change(input, { target: { value: address } });
  act(() => m.emit("library.state", { open: false }));
  await waitFor(() => expect(screen.queryByText(t.heading)).toBeNull());
  expect(screen.queryByDisplayValue(address)).toBeNull();
  act(() => m.emit("library.state", { open: true, libraryId: "lib-1" }));
  fireEvent.change(await screen.findByLabelText(t.label), { target: { value: address } });
  governance[P1] = OPEN_RULES;
  act(() => m.emit("library.state", { open: true, libraryId: "lib-2" }));
  await screen.findByText(t.off);
  expect(screen.queryByDisplayValue(address)).toBeNull();
});

it("a confirmed lock from the page route clears the screen's capture permission", async () => {
  setup({
    encrypted: [P1],
    extra: [http.get(`${BASE}${path}`, () => errorResponse(423, "PROJECT_LOCKED", "Project locked."))],
  });
  await screen.findByText(/This project is locked/);
  expect(screen.queryByText(t.heading)).toBeNull();
});

it("forgets the result and ignores page events received while locked, including after unlock", async () => {
  let locked = false;
  let status: PageCaptureStatus = { last: saved };
  const { m } = setup({
    encrypted: [P1],
    pageStatus: () => status,
    scheduleReadError: () => locked ? errorResponse(423, "PROJECT_LOCKED", "Project locked.") : undefined,
  });
  await screen.findByLabelText(t.label);
  await waitFor(() => expect(m.queueReads()).toBe(1));
  await screen.findByText(t.pdf);
  locked = true;
  status = {};
  act(() => m.emit("library.state", { open: true }));
  await screen.findByText(/This project is locked/);
  expect(screen.queryByText(t.pdf)).toBeNull();
  expect(screen.queryByText(t.heading)).toBeNull();
  act(() => m.emit("capture.progress", event));
  locked = false;
  act(() => m.emit("library.state", { open: true }));
  await screen.findByLabelText(t.label);
  expect(screen.queryByText(t.pdf)).toBeNull();
});

const open = { open: true, libraryId: "lib-1" };

it("drops a draft and result on lock even if scheduled checks fail, and sees an unlock on the same stream", async () => {
  let locked = false;
  const { m } = setup({
    extra: [http.get(`${BASE}/projects`, () => HttpResponse.json({
      projects: [{ id: P1, name: "Private", encrypted: true, unlocked: !locked }],
    }))],
    scheduleReadError: () => locked ? HttpResponse.error() : undefined,
    pageStatus: () => ({ last: saved }),
  });
  await screen.findByText(t.pdf);
  await waitFor(() => expect(m.queueReads()).toBe(1));
  fireEvent.change(await screen.findByLabelText(t.label), { target: { value: address } });
  locked = true;
  act(() => m.emit("library.state", open));
  await screen.findByText(/This project is locked/);
  expect(screen.queryByDisplayValue(address)).toBeNull();
  expect(screen.queryByText(t.pdf)).toBeNull();
  locked = false;
  act(() => m.emit("library.state", open));
  await screen.findByLabelText(t.label);
  expect(screen.queryByDisplayValue(address)).toBeNull();
  expect(m.streams()).toBe(1);
});

it("revokes the page before delayed reads settle, even if an immediate unlock overtakes the lock", async () => {
  let release!: () => void;
  const hold = new Promise<void>(r => { release = r; });
  onTestFinished(release);
  let locked = false;
  let waiting = false;
  const { m } = setup({
    encrypted: [P1],
    extra: [
      http.get(`${BASE}/projects`, async () => {
        if (!locked) return;
        await hold;
        return HttpResponse.json({ projects: [{ id: P1, name: "Private", encrypted: true, unlocked: false }] });
      }),
      http.get(`${BASE}/projects/${P1}/scheduled-checks`, async () => {
        if (!locked) return;
        waiting = true;
        await hold;
        return errorResponse(423, "PROJECT_LOCKED", "Project locked.");
      }),
    ],
  });
  const input = await screen.findByLabelText(t.label);
  await waitFor(() => expect(m.settled(`GET /projects/${P1}/scheduled-checks`)).toBe(1));
  fireEvent.change(input, { target: { value: address } });
  locked = true;
  act(() => m.emit("library.state", open));
  await waitFor(() => expect(waiting).toBe(true));
  expect(screen.queryByText(t.heading)).toBeNull();
  act(() => m.emit("capture.progress", event));
  locked = false;
  act(() => m.emit("library.state", open));
  await screen.findByLabelText(t.label);
  release();
  await waitFor(() => expect(m.settled(`GET /projects/${P1}/scheduled-checks`)).toBeGreaterThanOrEqual(3));
  expect(screen.queryByDisplayValue(address)).toBeNull();
  expect(screen.queryByText(t.pdf)).toBeNull();
  expect(screen.getByLabelText(t.label)).toBeTruthy();
});

it("checks new rules on an unchanged library and project without discarding the links form", async () => {
  const governance = { [P1]: rules };
  const { m } = setup({ governance });
  await screen.findByLabelText(t.label);
  await waitFor(() => expect(m.queueReads()).toBe(1));
  await act(async () => m.emit("library.state", open));
  fireEvent.change(await screen.findByLabelText(t.label), { target: { value: address } });
  fireEvent.change(screen.getByLabelText("Legal basis"), { target: { value: "For links" } });
  governance[P1] = OPEN_RULES;
  act(() => m.emit("library.state", open));
  await screen.findByText(t.off);
  expect(screen.queryByDisplayValue(address)).toBeNull();
  expect(screen.getByDisplayValue("For links")).toBeTruthy();
});

it("losing the stream before its first state retires the draft and checks the replacement project's rules and encryption", async () => {
  let replaced = false;
  let status: PageCaptureStatus = {};
  const governance = { [P1]: withDefault };
  const { m } = setup({
    governance,
    extra: [http.get(`${BASE}/projects`, () => HttpResponse.json({
      projects: [{ id: P1, name: replaced ? "Second" : "First", encrypted: replaced, unlocked: true }],
    }))],
    pageStatus: () => status,
  });
  const input = await screen.findByLabelText(t.label);
  await waitFor(() => expect(m.queueReads()).toBe(1));
  fireEvent.change(input, { target: { value: address } });
  await act(async () => m.closeStreams());
  expect(screen.queryByText(t.heading)).toBeNull();
  replaced = true;
  status = { running };
  governance[P1] = rules;
  await waitFor(() => expect(m.queueReads()).toBe(2));
  await act(async () => m.emit("library.state", { open: true, libraryId: "lib-2" }));
  await screen.findByText(/temporary, unencrypted copy/);
  expect(screen.getByText("Second")).toBeTruthy();
  status = { last: saved };
  act(() => m.emit("capture.progress", event));
  await screen.findByLabelText(t.legalBasis);
  expect(screen.queryByDisplayValue(address)).toBeNull();
  expect(m.bodies(`POST ${path}`)).toEqual([]);
  expect(m.streams()).toBe(1);
});
