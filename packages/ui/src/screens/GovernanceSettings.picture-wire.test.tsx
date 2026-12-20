import { createHash, webcrypto } from "node:crypto";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { makeApi, server, url, useMsw } from "../test/msw-governance";
import { GovernanceSettings } from "./GovernanceSettings";

useMsw();
beforeEach(() => { vi.stubGlobal("crypto", webcrypto); });
afterEach(() => { vi.unstubAllGlobals(); });

const path = url("/projects/p/governance");
const base = "# Règles 📷\nconsent:\n  requireStatus: true\n";
const enabled = base + "  instagramPictureComments: true\n";
const sha = (yaml: string) => createHash("sha256").update(yaml).digest("hex");
const readable = { readable: true, issues: [], warnings: [], violations: [] };
const file = (yaml: string, pictureCommentsApproved: boolean) => ({ ...readable, yaml, sha256: sha(yaml), pictureCommentsApproved, libraryId: "l1" });
const saved = (yaml: string, pictureCommentsApproved: boolean) =>
  HttpResponse.json({ ...readable, sha256: sha(yaml), loosened: [], pictureCommentsApproved, libraryId: "l1" });
const enable = { action: "enable", reason: "Private review (A)", by: "Test reviewer" };
const enableBody = { yaml: enabled, baseSha256: sha(base), libraryId: "l1", pictureComments: enable };

function renderSettings(initial: ReturnType<typeof file>, answers: Response[]) {
  const puts: unknown[] = [];
  server.use(
    http.get(path, () => HttpResponse.json(initial)),
    http.put(path, async ({ request }) => {
      puts.push(await request.json());
      return answers.shift() ?? HttpResponse.error();
    }),
    http.get(url("/projects/p/protocol/documents"), () => HttpResponse.json({ documents: [] })),
    http.get(url("/projects/p/retention"), () => HttpResponse.json({ destroyAfter: null, due: [] })),
  );
  render(<GovernanceSettings api={makeApi()} projectId="p" currentLibraryId={() => "l1"} encrypted />);
  return puts;
}

async function open(...answers: Response[]) {
  const puts = renderSettings(file(base, false), answers);
  const card = await screen.findByRole("region", { name: "Consent and provenance" });
  const box = within(card).getByLabelText<HTMLInputElement>("Comments on Instagram picture posts, fetched with your browser's sign-in");
  return { puts, box, save: screen.getByText<HTMLButtonElement>("Save changes") };
}

function record(title: string, reason: string, by: string) {
  const dialog = within(screen.getByRole("dialog", { name: title }));
  fireEvent.change(dialog.getByLabelText("Reason"), { target: { value: reason } });
  fireEvent.change(dialog.getByLabelText("Approved by"), { target: { value: by } });
  fireEvent.click(dialog.getByText("Record reason"));
}

function requestApproval(box: HTMLInputElement, save: HTMLButtonElement) {
  fireEvent.click(box);
  record("Turning on comments on Instagram picture posts for this project", enable.reason, enable.by);
  fireEvent.click(save);
}

it("does not offer rules for editing when GET approval names another revision", async () => {
  const puts = renderSettings({ ...file(enabled, true), sha256: sha(base) }, []);
  await screen.findByText("The rules could not be loaded.");
  expect(screen.queryByLabelText("Comments on Instagram picture posts, fetched with your browser's sign-in")).toBeNull();
  expect(screen.queryByText("Save changes")).toBeNull();
  expect(puts).toStrictEqual([]);
});

it("cannot overwrite unseen changes by enabling from an off GET with another revision's digest", async () => {
  const other = base + "# concurrent study protocol\n";
  const puts = renderSettings({ ...file(base, false), sha256: sha(other) }, [saved(enabled, true)]);
  await screen.findByText(/^(The rules could not be loaded\.|Save changes)$/);
  const box = screen.queryByLabelText<HTMLInputElement>("Comments on Instagram picture posts, fetched with your browser's sign-in");
  if (box && !box.disabled) {
    requestApproval(box, screen.getByText<HTMLButtonElement>("Save changes"));
    await screen.findByText(/^(Saved\.|Reload)$/);
  }
  expect(puts).toStrictEqual([]);
  expect(screen.getByText("The rules could not be loaded.")).toBeTruthy();
  expect(screen.queryByText("Save changes")).toBeNull();
});

it("refuses an ordinary save claiming approval for raw true without intent", async () => {
  const { puts, box, save } = await open(saved(enabled, true));
  fireEvent.click(screen.getByText("View governance.yaml"));
  fireEvent.change(screen.getByLabelText("governance.yaml"), { target: { value: enabled } });
  fireEvent.click(save);
  await screen.findByText(/^(Saved\.|Reload)$/);
  expect(puts).toStrictEqual([{ yaml: enabled, baseSha256: sha(base), libraryId: "l1" }]);
  expect(box.checked).toBe(false);
  expect(screen.queryByText("Saved.")).toBeNull();
  expect(screen.getByText("Reload")).toBeTruthy();
});

it.each([true, false])("never confirms a disable for the previously enabled revision (approval %s)", async (approved) => {
  const { puts, box, save } = await open(saved(enabled, true), saved(enabled, approved));
  requestApproval(box, save);
  await screen.findByText("Saved.");
  fireEvent.click(box);
  fireEvent.click(save);
  await screen.findByText(/^(Saved\.|Reload)$/);
  expect(puts).toStrictEqual([enableBody, { yaml: base, baseSha256: sha(enabled), libraryId: "l1" }]);
  expect(screen.queryByText("Saved.")).toBeNull();
  expect(screen.getByText("Reload")).toBeTruthy();
});

it.each([
  ["missing approval", { sha256: sha(enabled), libraryId: "l1" }],
  ["approval for the previous revision", { sha256: sha(base), pictureCommentsApproved: true, libraryId: "l1" }],
] as const)("requires a reload after an enable returns %s, without retrying as an ordinary edit", async (_, answer) => {
  const { puts, box, save } = await open(HttpResponse.json({ ...readable, loosened: [], ...answer }));
  requestApproval(box, save);
  const reload = await screen.findByText("Reload");
  expect(screen.queryByText("Saved.")).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(box.checked).toBe(false);
  expect(save.disabled).toBe(true);
  server.use(http.get(path, () => HttpResponse.json(file(enabled, true))));
  fireEvent.click(reload);
  await waitFor(() => expect(box.checked).toBe(true));
  expect(puts).toStrictEqual([enableBody]);
});

it("sends the private fields only on enable, carries with a separate ordinary reason, then drops carry on immediate raw removal", async () => {
  const changed = enabled.replace("requireStatus: true", "requireStatus: false");
  const removed = base.replace("requireStatus: true", "requireStatus: false");
  const { puts, box, save } = await open(saved(enabled, true), saved(changed, true), saved(removed, false));
  requestApproval(box, save);
  await screen.findByText("Saved.");
  fireEvent.click(screen.getByLabelText("Every source records its consent status"));
  record("Record a reason", "Status review", "Second reviewer");
  fireEvent.click(save);
  await screen.findByText("Saved.");
  expect(box.checked).toBe(true);
  fireEvent.click(screen.getByText("View governance.yaml"));
  fireEvent.change(screen.getByLabelText("governance.yaml"), { target: { value: removed } });
  fireEvent.click(save);
  await screen.findByText("Saved.");
  expect(box.checked).toBe(false);
  expect(puts).toStrictEqual([
    enableBody,
    { yaml: changed, baseSha256: sha(enabled), reason: "Status review (Second reviewer)", libraryId: "l1", pictureComments: { action: "carry" } },
    { yaml: removed, baseSha256: sha(changed), libraryId: "l1" },
  ]);
});

it("keeps raw true off through a generic reason retry and never carries it on the next save", async () => {
  const refused = HttpResponse.json({ error: { code: "VALIDATION", message: "This change needs a reason." } }, { status: 400 });
  const next = enabled + "# Other edit\n";
  const { puts, box, save } = await open(refused, saved(enabled, false), saved(next, false));
  fireEvent.click(screen.getByText("View governance.yaml"));
  const raw = screen.getByLabelText("governance.yaml");
  fireEvent.change(raw, { target: { value: enabled } });
  fireEvent.click(save);
  await screen.findByRole("dialog", { name: "Record a reason" });
  record("Record a reason", "Ordinary change", "Editor");
  await screen.findByText("Saved.");
  expect(box.checked).toBe(false);
  fireEvent.change(raw, { target: { value: next } });
  fireEvent.click(save);
  await screen.findByText("Saved.");
  expect(puts).toStrictEqual([
    { yaml: enabled, baseSha256: sha(base), libraryId: "l1" },
    { yaml: enabled, baseSha256: sha(base), reason: "Ordinary change (Editor)", libraryId: "l1" },
    { yaml: next, baseSha256: sha(enabled), libraryId: "l1" },
  ]);
  expect(box.checked).toBe(false);
});
