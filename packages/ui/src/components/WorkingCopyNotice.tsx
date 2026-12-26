/**
 * Decision 38 (b): the approved notice about the unencrypted copy that a job of an encrypted project keeps in a private
 * folder of this computer (the sentence is shared with the command line, @ao/shared). Once in a section that lists
 * running jobs, not once for each job, and beside the parts a screen reader reads again at each change, never in one.
 */
import { WORKING_COPY_NOTICE } from "@ao/shared";
import "./library.css";

export function WorkingCopyNotice({ id, className = "ao-muted" }: { id?: string | undefined; className?: string }) {
  return (
    <p id={id} className={className}>
      {WORKING_COPY_NOTICE}
    </p>
  );
}
