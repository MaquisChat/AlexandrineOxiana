import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FILES_BASIS_LABEL, WEB_PAGE_BASIS_LABEL } from "@ao/shared";
import { ApiClientError } from "../api/client";
import type { GovernanceApi, GovernanceFile, GovernanceSaved } from "../api/governance";
import { makeApi } from "../test/msw-governance";
import { GovernanceSettings } from "./GovernanceSettings";

const name = "Comments on Instagram picture posts, fetched with your browser's sign-in";
const title = "Turning on comments on Instagram picture posts for this project";
const base = "# Protocol review\nconsent:\n  requireStatus: true\n";
const enabled = base + "  instagramPictureComments: true\n";
const sha = "a".repeat(64);
const saved = (pictureCommentsApproved: boolean): GovernanceSaved => ({
  pictureCommentsApproved, violations: [], readable: true, issues: [], warnings: [], loosened: [], sha256: "b".repeat(64), libraryId: "l1",
});
/** The route's library: the one these rules were read from. */
const library = () => "l1";
const file = (yaml: string, approved: boolean): GovernanceFile => ({ ...saved(approved), yaml, sha256: sha });

async function open(initial = file(base, false)) {
  const getGovernance = vi.fn<GovernanceApi["getGovernance"]>().mockResolvedValue(initial);
  const putGovernance = vi.fn<GovernanceApi["putGovernance"]>().mockResolvedValue(saved(false));
  const api: GovernanceApi = {
    ...makeApi(), getGovernance, putGovernance,
    protocolDocuments: async () => ({ documents: [] }),
    retention: async () => ({ destroyAfter: null, due: [] }),
    certificates: async () => ({ certificates: [] }),
  };
  const view = render(<GovernanceSettings api={api} projectId="p" currentLibraryId={library} encrypted />);
  const consent = await screen.findByRole("region", { name: "Consent and provenance" });
  const box = within(consent).getByLabelText<HTMLInputElement>(name);
  const save = screen.getByText<HTMLButtonElement>("Save changes");
  fireEvent.click(screen.getByText("View governance.yaml"));
  const raw = screen.getByLabelText<HTMLTextAreaElement>("governance.yaml");
  return { ...view, api, getGovernance, putGovernance, box, save, raw };
}

function confirm(dialog: HTMLElement, reason: string, by: string) {
  fireEvent.change(within(dialog).getByLabelText("Reason"), { target: { value: reason } });
  fireEvent.change(within(dialog).getByLabelText("Approved by"), { target: { value: by } });
  fireEvent.click(within(dialog).getByText("Record reason"));
}

function stage(box: HTMLInputElement) {
  fireEvent.click(box);
  confirm(screen.getByRole("dialog", { name: title }), "Private review", "Test approver");
}

/** Whether the fields recorded on leaving them are off: one of a single text, one of a list (FR-956). */
const entriesOff = () => [WEB_PAGE_BASIS_LABEL, "Platforms"].map((label) => screen.getByLabelText<HTMLInputElement>(label).disabled);

describe("Governance approval for Instagram picture comments", () => {
  it("stages an isolated edit and sends the dedicated fields only on Save changes, then turns off with an ordinary save", async () => {
    const { box, putGovernance, raw, save } = await open();
    expect(box.checked).toBe(false);
    stage(box);
    expect(box.checked).toBe(true);
    expect(screen.queryByText("Saved.")).toBeNull();
    expect(putGovernance).not.toHaveBeenCalled();
    expect(raw.value).toBe(enabled);
    expect(raw.readOnly).toBe(true);
    expect(screen.getByLabelText<HTMLInputElement>("HIPAA").disabled).toBe(true);
    fireEvent.change(raw, { target: { value: "profiles: [gdpr]\n" } });
    expect(raw.value).toBe(enabled);
    putGovernance.mockResolvedValueOnce(saved(true));
    fireEvent.click(save);
    expect(box.disabled).toBe(true);
    expect(putGovernance.mock.calls).toEqual([["p", enabled, sha, undefined, { action: "enable", reason: "Private review", by: "Test approver" }, expect.any(AbortSignal), "l1"]]);
    await screen.findByText("Saved.");
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    expect(screen.queryByText("Saved.")).toBeNull();
    expect(raw.value).toBe(base);
    fireEvent.click(save);
    await screen.findByText("Saved.");
    expect(putGovernance.mock.calls[1]).toEqual(["p", base, saved(true).sha256, undefined, undefined, undefined, "l1"]);
    expect(box.checked).toBe(false);
  });

  it("keeps the fields recorded on leaving them off from ticking the box until the staged approval is withdrawn", async () => {
    const { box } = await open();
    expect(entriesOff()).toEqual([false, false]);
    fireEvent.click(box);
    expect(entriesOff()).toEqual([true, true]);
    confirm(screen.getByRole("dialog", { name: title }), "Private review", "Test approver");
    expect(entriesOff()).toEqual([true, true]);
    fireEvent.click(box);
    expect(entriesOff()).toEqual([false, false]);
  });

  it("keeps the fields recorded on leaving them off while an ordinary save is under way", async () => {
    const { putGovernance, raw, save } = await open();
    let finish!: (answer: GovernanceSaved) => void;
    putGovernance.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    fireEvent.change(raw, { target: { value: base + "# unrelated\n" } });
    expect(entriesOff()).toEqual([false, false]);
    fireEvent.click(save);
    expect(putGovernance).toHaveBeenCalledTimes(1);
    expect(entriesOff()).toEqual([true, true]);
    await act(async () => finish(saved(false)));
    await screen.findByText("Saved.");
    expect(entriesOff()).toEqual([false, false]);
  });

  it("cancels at the dialog or by unticking, restoring the exact file without pooling the private reason", async () => {
    const original = base + "  instagramPictureComments: false # keep\n";
    const { box, putGovernance, raw, save } = await open(file(original, false));
    fireEvent.click(box);
    fireEvent.click(screen.getByText("Cancel"));
    expect(box.checked).toBe(false);
    expect(raw.value).toBe(original);
    stage(box);
    fireEvent.click(box);
    expect(raw.value).toBe(original);
    expect(save.disabled).toBe(true);
    const changed = original + "# unrelated\n";
    fireEvent.change(raw, { target: { value: changed } });
    expect(box.disabled).toBe(true);
    fireEvent.click(save);
    await screen.findByText("Saved.");
    expect(putGovernance.mock.calls).toEqual([["p", changed, sha, undefined, undefined, undefined, "l1"]]);
  });

  it.each([undefined, "false", "true", null])("disables an old or malformed approval status %j", async (status) => {
    const { box } = await open({ ...file(base, false), pictureCommentsApproved: status as unknown as boolean });
    expect(box.checked).toBe(false);
    expect(box.disabled).toBe(true);
  });

  it("still allows an ordinary edit with an older service and never infers approval from a raw true", async () => {
    const olderRules = file(enabled, true);
    delete olderRules.pictureCommentsApproved;
    delete olderRules.libraryId;
    const olderSave = saved(false);
    delete olderSave.pictureCommentsApproved;
    delete olderSave.libraryId;
    const { box, raw, save, putGovernance } = await open(olderRules);
    const draft = enabled + "# another edit\n";
    putGovernance.mockResolvedValueOnce(olderSave);
    fireEvent.change(raw, { target: { value: draft } });
    fireEvent.click(save);
    await screen.findByText("Saved.");
    expect(putGovernance.mock.calls).toEqual([["p", draft, sha, undefined]]);
    expect(box.disabled).toBe(true);
    expect(box.checked).toBe(false);
  });

  it("requires a reload when a save disabling verified approval omits the new status", async () => {
    const { box, save, putGovernance } = await open(file(enabled, true));
    const omitted = saved(false);
    delete omitted.pictureCommentsApproved;
    putGovernance.mockResolvedValueOnce(omitted);
    fireEvent.click(box);
    fireEvent.click(save);
    await screen.findByText("Reload");
    expect(screen.queryByText("Saved.")).toBeNull();
    expect(save.disabled).toBe(true);
  });

  it("never displays or carries approval from unreadable rules", async () => {
    const { box, raw, save, putGovernance } = await open({ ...file(enabled, true), readable: false });
    expect(box.disabled).toBe(true);
    expect(box.checked).toBe(false);
    const draft = enabled + "# correction\n";
    fireEvent.change(raw, { target: { value: draft } });
    fireEvent.click(save);
    await screen.findByText("Saved.");
    expect(putGovernance.mock.calls).toEqual([["p", draft, sha, undefined, undefined, undefined, "l1"]]);
  });

  it("requires an ordinary cleanup save before an unverified request can be enabled", async () => {
    const { box, raw, save, putGovernance } = await open(file(enabled, false));
    expect(box.checked).toBe(false);
    expect(box.disabled).toBe(true);
    fireEvent.change(raw, { target: { value: base } });
    expect(box.disabled).toBe(true);
    fireEvent.click(save);
    await screen.findByText("Saved.");
    expect(putGovernance.mock.calls).toEqual([["p", base, sha, undefined, undefined, undefined, "l1"]]);
    expect(box.disabled).toBe(false);
    stage(box);
    expect(screen.queryByText("Saved.")).toBeNull();
  });

  it("lets an approved project correct a raw validation error and carry approval on retry", async () => {
    const { box, raw, save, putGovernance } = await open(file(enabled, true));
    const corrected = enabled + "# keep this edit\n";
    const draft = corrected + "protcol: {}\n";
    const message = "governance.yaml is invalid:\nprotcol: unknown key (check spelling) in governance.yaml";
    putGovernance.mockRejectedValueOnce(new ApiClientError(400, { code: "VALIDATION", message })).mockResolvedValueOnce(saved(true));
    fireEvent.change(raw, { target: { value: draft } });
    fireEvent.click(save);
    expect((await screen.findByRole("alert")).textContent).toContain(message);
    expect(screen.queryByText("Reload")).toBeNull();
    expect(raw.value).toBe(draft);
    expect(raw.readOnly).toBe(false);
    expect(box.checked).toBe(true);
    fireEvent.change(raw, { target: { value: corrected } });
    fireEvent.click(save);
    await screen.findByText("Saved.");
    expect(putGovernance.mock.calls).toEqual([
      ["p", draft, sha, undefined, { action: "carry" }, expect.any(AbortSignal), "l1"],
      ["p", corrected, sha, undefined, { action: "carry" }, expect.any(AbortSignal), "l1"],
    ]);
    expect(box.checked).toBe(true);
  });

  it("carries the approval over a save of the default legal basis for files a person adds themselves (FR-845)", async () => {
    const { box, raw, save, putGovernance } = await open(file(enabled, true));
    putGovernance.mockResolvedValue(saved(true));
    const field = screen.getByLabelText<HTMLInputElement>(FILES_BASIS_LABEL);
    const type = (value: string) => {
      fireEvent.change(field, { target: { value } });
      fireEvent.blur(field);
    };
    type("Public task");
    confirm(screen.getByRole("dialog", { name: "Record a reason" }), "Our own files", "Reviewer");
    const filled = enabled + "  defaultLegalBasis:\n    manual-upload: Public task\n";
    expect(raw.value).toBe(filled);
    fireEvent.click(save);
    await screen.findByText("Saved.");
    expect(box.checked).toBe(true);
    type("");
    const emptied = enabled + "  defaultLegalBasis: {}\n";
    fireEvent.click(save);
    await screen.findByText("Saved.");
    expect(putGovernance.mock.calls).toEqual([
      ["p", filled, sha, "Our own files (Reviewer)", { action: "carry" }, expect.any(AbortSignal), "l1"],
      ["p", emptied, saved(true).sha256, undefined, { action: "carry" }, expect.any(AbortSignal), "l1"],
    ]);
    expect(box.checked).toBe(true);
  });

  it("rechecks a carry on a server failure even when its message asks for a reason", async () => {
    const { raw, save, putGovernance } = await open(file(enabled, true));
    putGovernance.mockRejectedValueOnce(new ApiClientError(500, { code: "VALIDATION", message: "This change needs a reason." }));
    fireEvent.change(raw, { target: { value: enabled + "# another edit\n" } });
    fireEvent.click(save);
    await screen.findByText("Reload");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(raw.readOnly).toBe(true);
    expect(save.disabled).toBe(true);
  });

  it("keeps explicit carry on the raw reason retry, using the actual text ahead of the delayed parse", async () => {
    const { box, raw, save, putGovernance } = await open(file(enabled, true));
    expect(box.checked).toBe(true);
    const changed = enabled + "audit: { enabled: false }\n";
    putGovernance.mockRejectedValueOnce(new ApiClientError(400, { code: "VALIDATION", message: "This change needs a reason." })).mockResolvedValueOnce(saved(true));
    fireEvent.change(raw, { target: { value: changed } });
    fireEvent.click(save);
    confirm(await screen.findByRole("dialog", { name: "Record a reason" }), "Ordinary edit", "Reviewer");
    await screen.findByText("Saved.");
    expect(putGovernance.mock.calls).toEqual([
      ["p", changed, sha, undefined, { action: "carry" }, expect.any(AbortSignal), "l1"],
      ["p", changed, sha, "Ordinary edit (Reviewer)", { action: "carry" }, expect.any(AbortSignal), "l1"],
    ]);
    fireEvent.change(raw, { target: { value: base } });
    fireEvent.click(save);
    await screen.findByText("Saved.");
    expect(putGovernance.mock.calls[2]).toEqual(["p", base, saved(true).sha256, undefined, undefined, undefined, "l1"]);
    expect(box.checked).toBe(false);
  });

  it("does not rewrite an aliased permission or offer to save it", async () => {
    const alias = "consent:\n  instagramPictureComments: &on true\n  requireStatus: *on\n";
    const { box, raw, save, putGovernance } = await open(file(alias, true));
    fireEvent.click(box);
    expect(screen.getByText("The rules could not be saved.")).toBeTruthy();
    expect(raw.value).toBe(alias);
    expect(box.checked).toBe(true);
    expect(save.disabled).toBe(true);
    expect(putGovernance).not.toHaveBeenCalled();
  });

  it("keeps a rejected carry off until a reload, even across raw edits and read-only mode", async () => {
    const { api, rerender, box, raw, save, putGovernance } = await open(file(enabled, true));
    const draft = enabled + "# another edit\n";
    fireEvent.change(raw, { target: { value: draft } });
    expect(box.checked).toBe(true);
    expect(box.disabled).toBe(true);
    fireEvent.click(save);
    await screen.findByText("Reload");
    expect(putGovernance.mock.calls).toEqual([["p", draft, sha, undefined, { action: "carry" }, expect.any(AbortSignal), "l1"]]);
    expect(screen.queryByText("Saved.")).toBeNull();
    expect(box.checked).toBe(false);
    expect(box.disabled).toBe(true);
    fireEvent.change(raw, { target: { value: base } });
    expect(raw.value).toBe(draft);
    expect(save.disabled).toBe(true);
    rerender(<GovernanceSettings api={api} projectId="p" currentLibraryId={library} encrypted readOnlyReason="Read only" />);
    expect(box.checked).toBe(false);
    expect(screen.getByText("Reload")).toBeTruthy();
  });

  it("does not rebase unrelated edits when the saved file changed while locked", async () => {
    const { api, rerender, raw, save, box, getGovernance, putGovernance } = await open(file(enabled, true));
    const draft = enabled + "# keep my edit\n";
    fireEvent.change(raw, { target: { value: draft } });
    rerender(<GovernanceSettings api={api} projectId="p" currentLibraryId={library} encrypted projectLocked />);
    getGovernance.mockResolvedValueOnce({ ...file(enabled + "# external edit\n", true), sha256: "c".repeat(64) });
    rerender(<GovernanceSettings api={api} projectId="p" currentLibraryId={library} encrypted />);
    await screen.findByText("Reload");
    expect(raw.value).toBe(draft);
    expect(box.checked).toBe(false);
    expect(save.disabled).toBe(true);
    expect(putGovernance).not.toHaveBeenCalled();
  });

  it.each(["conflict", "reason", "unapproved"])("does not retry a failed enable as a general edit (%s)", async (failure) => {
    const { box, save, putGovernance, getGovernance } = await open();
    if (failure === "conflict") putGovernance.mockRejectedValueOnce(new ApiClientError(409, { code: "CONFLICT", message: "The rules could not be saved." }));
    if (failure === "reason") putGovernance.mockRejectedValueOnce(new ApiClientError(400, { code: "VALIDATION", message: "Private review needs a reason." }));
    stage(box);
    fireEvent.click(save);
    const reload = await screen.findByText("Reload");
    expect(screen.queryByText("Saved.")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("alert").textContent).not.toMatch(/changed elsewhere|Private review/);
    expect(box.checked).toBe(false);
    expect(save.disabled).toBe(true);
    getGovernance.mockResolvedValueOnce(file(enabled, true));
    fireEvent.click(reload);
    await waitFor(() => expect(box.checked).toBe(true));
    expect(putGovernance).toHaveBeenCalledTimes(1);
  });

  it("refreshes approval after a lock without discarding unrelated edits", async () => {
    const { api, rerender, raw, save, box, getGovernance, putGovernance } = await open(file(enabled, true));
    const draft = enabled + "# keep my edit\n";
    fireEvent.change(raw, { target: { value: draft } });
    rerender(<GovernanceSettings api={api} projectId="p" currentLibraryId={library} encrypted projectLocked />);
    expect(box.checked).toBe(false);
    expect(save.disabled).toBe(true);
    getGovernance.mockResolvedValueOnce(file(enabled, false));
    rerender(<GovernanceSettings api={api} projectId="p" currentLibraryId={library} encrypted />);
    await waitFor(() => expect(save.disabled).toBe(false));
    expect(getGovernance).toHaveBeenCalledTimes(2);
    expect(raw.value).toBe(draft);
    expect(box.checked).toBe(false);
    fireEvent.click(save);
    await screen.findByText("Saved.");
    expect(putGovernance.mock.calls).toEqual([["p", draft, sha, undefined, undefined, undefined, "l1"]]);
  });

  it("resets a list awaiting a reason on lock while keeping the raw draft", async () => {
    const yaml = enabled + "protocol:\n  platforms: [youtube]\n";
    const { api, rerender, raw, save } = await open(file(yaml, true));
    const draft = yaml + "# keep this edit\n";
    fireEvent.change(raw, { target: { value: draft } });
    const platforms = screen.getByLabelText<HTMLInputElement>("Platforms");
    fireEvent.change(platforms, { target: { value: "youtube, vimeo" } });
    fireEvent.keyDown(platforms, { key: "Enter" });
    expect(screen.getByRole("dialog", { name: "Record a reason" })).toBeTruthy();
    rerender(<GovernanceSettings api={api} projectId="p" currentLibraryId={library} encrypted projectLocked />);
    expect(screen.queryByRole("dialog")).toBeNull();
    rerender(<GovernanceSettings api={api} projectId="p" currentLibraryId={library} encrypted />);
    await waitFor(() => expect(save.disabled).toBe(false));
    expect(raw.value).toBe(draft);
    expect(platforms.value).toBe("youtube");
  });

  it.each(["lock", "unmount"])("cancels a pending carry on %s", async (action) => {
    const { api, rerender, unmount, raw, save, putGovernance } = await open(file(enabled, true));
    putGovernance.mockReturnValueOnce(new Promise(() => {}));
    fireEvent.change(raw, { target: { value: enabled + "# another edit\n" } });
    fireEvent.click(save);
    const signal = putGovernance.mock.calls[0]![5];
    expect(signal?.aborted).toBe(false);
    if (action === "lock") rerender(<GovernanceSettings api={api} projectId="p" currentLibraryId={library} encrypted projectLocked />);
    else unmount();
    expect(signal?.aborted).toBe(true);
  });

  it("drops a late enable response after read-only mode, even after editing resumes", async () => {
    const { api, rerender, raw, save, box, putGovernance } = await open();
    let finish!: (result: GovernanceSaved) => void;
    putGovernance.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    stage(box);
    fireEvent.click(save);
    rerender(<GovernanceSettings api={api} projectId="p" currentLibraryId={library} encrypted readOnlyReason="Read only" />);
    expect(putGovernance.mock.calls[0]![5]?.aborted).toBe(true);
    expect(box.checked).toBe(false);
    expect(raw.value).toBe(base);
    rerender(<GovernanceSettings api={api} projectId="p" currentLibraryId={library} encrypted />);
    await act(async () => finish(saved(true)));
    expect(screen.queryByText("Saved.")).toBeNull();
    expect(box.checked).toBe(false);
    expect(raw.value).toBe(base);
    expect(save.disabled).toBe(true);
  });
});
