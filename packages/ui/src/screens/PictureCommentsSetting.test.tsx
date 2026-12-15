import { fireEvent, isInaccessible, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ReasonDialog } from "../components/ReasonDialog";
import { PictureCommentsReason, PictureCommentsSetting } from "./PictureCommentsSetting";

const label = "Comments on Instagram picture posts, fetched with your browser's sign-in";
const notice = "Instaloader uses your signed-in account to request comments and replies. This can make many requests. Instagram may limit or suspend your account. Comments can include people's names and other personal information.";
const title = "Turning on comments on Instagram picture posts for this project";

describe("picture comments in project rules", () => {
  it("links the visible notice to the checkbox and leaves both changes to the parent", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { rerender } = render(<PictureCommentsSetting checked={false} disabled={false} onChange={onChange} />);
    const checkbox = screen.getByRole("checkbox", { name: label, description: notice, checked: false }) as HTMLInputElement;
    expect(isInaccessible(screen.getByText(notice))).toBe(false);
    await user.click(screen.getByText(label));
    expect(onChange.mock.calls).toEqual([[true]]);
    expect(checkbox.checked).toBe(false);

    rerender(<PictureCommentsSetting checked disabled={false} onChange={onChange} />);
    expect(checkbox.checked).toBe(true);
    checkbox.focus();
    await user.keyboard(" ");
    expect(onChange.mock.calls).toEqual([[true], [false]]);
    expect(checkbox.checked).toBe(true);
  });

  it("keeps the notice and explains why the checkbox is disabled", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <>
        <p id="why">Read only</p>
        <PictureCommentsSetting checked disabled whyId="why" onChange={onChange} />
      </>,
    );
    const checkbox = screen.getByRole("checkbox", { name: label, description: `${notice} Read only`, checked: true }) as HTMLInputElement;
    expect(checkbox.disabled).toBe(true);
    await user.click(checkbox);
    expect(onChange).not.toHaveBeenCalled();
  });
});

function openReason() {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  render(<PictureCommentsReason onConfirm={onConfirm} onCancel={onCancel} />);
  const dialog = within(screen.getByRole("dialog", { name: title, description: notice }));
  const reason = dialog.getByRole("textbox", { name: "Reason" });
  const by = dialog.getByRole("textbox", { name: "Approved by" });
  const record = dialog.getByRole("button", { name: "Record reason" }) as HTMLButtonElement;
  const cancel = dialog.getByRole("button", { name: "Cancel" });
  return { dialog, reason, by, record, cancel, onConfirm, onCancel };
}

describe("the reason for turning on picture comments", () => {
  it("shows the approved heading and risk, traps focus and cancels with Escape", async () => {
    const user = userEvent.setup();
    const { dialog, reason, record, cancel, onCancel, onConfirm } = openReason();
    expect(dialog.getByRole("heading", { name: title })).toBeTruthy();
    expect(isInaccessible(dialog.getByText(notice))).toBe(false);
    expect(record.disabled).toBe(true);
    expect(document.activeElement).toBe(reason);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(cancel);
    await user.tab();
    expect(document.activeElement).toBe(reason);
    await user.keyboard("{Escape}");
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("Cancel discards even a valid entry", async () => {
    const user = userEvent.setup();
    const { reason, by, cancel, onConfirm, onCancel } = openReason();
    await user.type(reason, "Pilot");
    await user.type(by, "Ana");
    await user.click(cancel);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it.each(["   ", "\u200b\u2800\u0301\u0001", "Ana\uD800"])("blocks %j in either field, including on direct submission", (value) => {
    const { reason, by, record, onConfirm } = openReason();
    for (const [why, who] of [[value, "Ana"], ["Pilot", value]]) {
      fireEvent.change(reason, { target: { value: why } });
      fireEvent.change(by, { target: { value: who } });
      expect(record.disabled).toBe(true);
      fireEvent.submit(record.form!);
      expect(onConfirm).not.toHaveBeenCalled();
    }
  });

  it("counts the trimmed reason and parenthesized approver in UTF-16 units and returns them separately", () => {
    const { reason, by, record, onConfirm } = openReason();
    const text = "x".repeat(1995);
    fireEvent.change(reason, { target: { value: ` ${text} ` } });
    fireEvent.change(by, { target: { value: " 𠮷田 " } });
    expect(record.disabled).toBe(true);
    fireEvent.submit(record.form!);
    expect(onConfirm).not.toHaveBeenCalled();

    fireEvent.change(by, { target: { value: " 𠮷 " } });
    expect(record.disabled).toBe(false);
    fireEvent.click(record);
    expect(onConfirm.mock.calls).toEqual([[text, "𠮷"]]);
  });

  it("leaves the shared dialog's original title and length behavior intact", () => {
    const onConfirm = vi.fn();
    render(<ReasonDialog message="Other rule" onConfirm={onConfirm} onCancel={() => {}} />);
    const dialog = within(screen.getByRole("dialog", { name: "Record a reason" }));
    const text = "x".repeat(2000);
    fireEvent.change(dialog.getByRole("textbox", { name: "Reason" }), { target: { value: text } });
    fireEvent.change(dialog.getByRole("textbox", { name: "Approved by" }), { target: { value: "Ana" } });
    fireEvent.click(dialog.getByRole("button", { name: "Record reason" }));
    expect(onConfirm).toHaveBeenCalledWith(text, "Ana");
  });
});
