import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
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
  pictureCommentsApproved, violations: [], readable: true, issues: [], warnings: [], loosened: [], sha256: "b".repeat(64),
});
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
  const view = render(<GovernanceSettings api={api} projectId="p" encrypted />);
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
    expect(putGovernance.mock.calls).toEqual([["p", enabled, sha, undefined, { action: "enable", reason: "Private review", by: "Test approver" }]]);
    await screen.findByText("Saved.");
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    expect(screen.queryByText("Saved.")).toBeNull();
    expect(raw.value).toBe(base);
    fireEvent.click(save);
    await screen.findByText("Saved.");
    expect(putGovernance.mock.calls[1]).toEqual(["p", base, saved(true).sha256, undefined]);
    expect(box.checked).toBe(false);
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
    expect(putGovernance.mock.calls).toEqual([["p", changed, sha, undefined]]);
  });

  it.each([undefined, "false", "true", null])("disables an old or malformed approval status %j", async (status) => {
    const { box } = await open({ ...file(base, false), pictureCommentsApproved: status as unknown as boolean });
    expect(box.checked).toBe(false);
    expect(box.disabled).toBe(true);
  });

  it("still allows an ordinary edit with an older service and never infers approval from a raw true", async () => {
    const olderRules = file(enabled, true);
    delete olderRules.pictureCommentsApproved;
    const olderSave = saved(false);
    delete olderSave.pictureCommentsApproved;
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

  it("never displays or carries approval from unreadable rules", async () => {
    const { box, raw, save, putGovernance } = await open({ ...file(enabled, true), readable: false });
    expect(box.disabled).toBe(true);
    expect(box.checked).toBe(false);
    const draft = enabled + "# correction\n";
    fireEvent.change(raw, { target: { value: draft } });
    fireEvent.click(save);
    await screen.findByText("Saved.");
    expect(putGovernance.mock.calls).toEqual([["p", draft, sha, undefined]]);
  });

  it("requires an ordinary cleanup save before an unverified request can be enabled", async () => {
    const { box, raw, save, putGovernance } = await open(file(enabled, false));
    expect(box.checked).toBe(false);
    expect(box.disabled).toBe(true);
    fireEvent.change(raw, { target: { value: base } });
    expect(box.disabled).toBe(true);
    fireEvent.click(save);
    await screen.findByText("Saved.");
    expect(putGovernance.mock.calls).toEqual([["p", base, sha, undefined]]);
    expect(box.disabled).toBe(false);
    stage(box);
    expect(screen.queryByText("Saved.")).toBeNull();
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
      ["p", changed, sha, undefined, { action: "carry" }],
      ["p", changed, sha, "Ordinary edit (Reviewer)", { action: "carry" }],
    ]);
    fireEvent.change(raw, { target: { value: base } });
    fireEvent.click(save);
    await screen.findByText("Saved.");
    expect(putGovernance.mock.calls[2]).toEqual(["p", base, saved(true).sha256, undefined]);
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
    expect(putGovernance.mock.calls).toEqual([["p", draft, sha, undefined, { action: "carry" }]]);
    expect(screen.queryByText("Saved.")).toBeNull();
    expect(box.checked).toBe(false);
    expect(box.disabled).toBe(true);
    fireEvent.change(raw, { target: { value: base } });
    expect(raw.value).toBe(draft);
    expect(save.disabled).toBe(true);
    rerender(<GovernanceSettings api={api} projectId="p" encrypted readOnlyReason="Read only" />);
    expect(box.checked).toBe(false);
    expect(screen.getByText("Reload")).toBeTruthy();
  });

  it("does not rebase unrelated edits when the saved file changed while locked", async () => {
    const { api, rerender, raw, save, box, getGovernance, putGovernance } = await open(file(enabled, true));
    const draft = enabled + "# keep my edit\n";
    fireEvent.change(raw, { target: { value: draft } });
    rerender(<GovernanceSettings api={api} projectId="p" encrypted projectLocked />);
    getGovernance.mockResolvedValueOnce({ ...file(enabled + "# external edit\n", true), sha256: "c".repeat(64) });
    rerender(<GovernanceSettings api={api} projectId="p" encrypted />);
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
    rerender(<GovernanceSettings api={api} projectId="p" encrypted projectLocked />);
    expect(box.checked).toBe(false);
    expect(save.disabled).toBe(true);
    getGovernance.mockResolvedValueOnce(file(enabled, false));
    rerender(<GovernanceSettings api={api} projectId="p" encrypted />);
    await waitFor(() => expect(save.disabled).toBe(false));
    expect(getGovernance).toHaveBeenCalledTimes(2);
    expect(raw.value).toBe(draft);
    expect(box.checked).toBe(false);
    fireEvent.click(save);
    await screen.findByText("Saved.");
    expect(putGovernance.mock.calls).toEqual([["p", draft, sha, undefined]]);
  });

  it("drops a late enable response after read-only mode, even after editing resumes", async () => {
    const { api, rerender, raw, save, box, putGovernance } = await open();
    let finish!: (result: GovernanceSaved) => void;
    putGovernance.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    stage(box);
    fireEvent.click(save);
    rerender(<GovernanceSettings api={api} projectId="p" encrypted readOnlyReason="Read only" />);
    expect(box.checked).toBe(false);
    expect(raw.value).toBe(base);
    rerender(<GovernanceSettings api={api} projectId="p" encrypted />);
    await act(async () => finish(saved(true)));
    expect(screen.queryByText("Saved.")).toBeNull();
    expect(box.checked).toBe(false);
    expect(raw.value).toBe(base);
    expect(save.disabled).toBe(true);
  });
});
