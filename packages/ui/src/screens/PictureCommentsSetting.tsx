import { useId } from "react";
import { ReasonDialog } from "../components/ReasonDialog";

const notice = "Instaloader uses your signed-in account to request comments and replies. This can make many requests. Instagram may limit or suspend your account. Comments can include people's names and other personal information.";

export function PictureCommentsSetting({ checked, disabled, onChange, whyId }: {
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
  whyId?: string | undefined;
}) {
  const noticeId = useId();
  return (
    <div className="ao-field">
      <label className="ao-choice">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          aria-describedby={whyId ? `${noticeId} ${whyId}` : noticeId}
          onChange={(e) => onChange(e.target.checked)}
        />
        Comments on Instagram picture posts, fetched with your browser's sign-in
      </label>
      <p id={noticeId} className="ao-hint">{notice}</p>
    </div>
  );
}

export function PictureCommentsReason({ onConfirm, onCancel }: {
  onConfirm: (reason: string, by: string) => void;
  onCancel: () => void;
}) {
  return (
    <ReasonDialog
      title="Turning on comments on Instagram picture posts for this project"
      message={notice}
      maxJoinedLength={2000}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}
