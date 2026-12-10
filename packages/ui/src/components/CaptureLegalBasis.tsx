import type { ReactNode, Ref } from "react";

/** The same legal-basis control for a manual capture and an earlier profile added to Scheduled checks. */
export function CaptureLegalBasis({ id, inputRef, value, onChange, required, error, children }: {
  id: string; inputRef: Ref<HTMLInputElement>; value: string; onChange: (value: string) => void;
  required: boolean; error: string | null; children: ReactNode;
}) {
  return (
    <div className="ao-capture__legal">
      <label className="ao-capture__field" htmlFor={id}><span>Legal basis</span></label>
      <input id={id} ref={inputRef} type="text" maxLength={2000} value={value}
        aria-required={required} aria-invalid={error ? true : undefined}
        aria-describedby={`${id}-hint${error ? ` ${id}-error` : ""}`}
        onChange={(e) => onChange(e.target.value)} />
      <span className="ao-capture__hint" id={`${id}-hint`}>{children}</span>
      {error && <span className="ao-capture__field-error" id={`${id}-error`} role="alert">{error}</span>}
    </div>
  );
}
