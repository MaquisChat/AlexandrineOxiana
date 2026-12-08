/**
 * Small pieces the Bulk Import screens share: number formatting, plain-language errors, path checks
 * and source-type names.
 */
import { useId, type ReactNode, type Ref } from "react";
import { ApiClientError } from "../../api/client";
import { messageOf, reasonForPeople, unavailableInOwnWords } from "../../api/library";
import { IMPORT_PATHS } from "../../navigation";

const NUMBER = new Intl.NumberFormat("en");

/** 1284 → "1,284". */
export const fmt = (n: number): string => NUMBER.format(n);

/** "1 source" / "1,284 sources". */
export const count = (n: number, one: string, many = `${one}s`): string => `${fmt(n)} ${n === 1 ? one : many}`;

/**
 * The address of an import's report and undo (D1): the wizard, opened on that import. It works for
 * as long as the service keeps the import's record (GET /projects/:id/imports, /imports/:id/report);
 * the report itself offers Undo unless the import was undone.
 */
export const reportHref = (projectId: string, batchId: string): string =>
  `${IMPORT_PATHS.wizard}?project=${encodeURIComponent(projectId)}&batch=${encodeURIComponent(batchId)}`;

/** A batch's state in a few plain words, as the list of imports shows it. */
export function batchStateText(state: string): string {
  switch (state) {
    case "running":
    case "paused":
    case "interrupted":
    case "cancelled":
    case "undone":
    case "finished":
      return state;
    case "failed":
      return "stopped with an error";
    default:
      return "state unknown";
  }
}

/** What the service accepts as an absolute path (routes/import.ts). */
export const isAbsolutePath = (p: string): boolean => /^(\/|[A-Za-z]:[\\/]|\\\\)/.test(p);

export const PATH_HINT = "Enter the full path, starting with / (or with a drive letter such as C:\\ on Windows).";

/** What each service error code means for the researcher (the service's message and reason follow). */
const CODE_TEXT: Record<string, string> = {
  POLICY_DENIED: "The project's rules do not allow this.",
  READ_ONLY: "The library is open read-only, so nothing can be imported or changed.",
  LIBRARY_OFFLINE: "The library's folder cannot be reached (is the drive connected?).",
  PROJECT_LOCKED: "The project is locked: unlock it, then try again.",
  NOT_FOUND: "It was not found; it may have been removed.",
  VALIDATION: "The service could not accept this request.",
  CONFLICT: "This cannot be done in the import's current state.",
  RATE_LIMITED: "Too many requests at once: wait a moment and try again.",
  PAYLOAD_TOO_LARGE: "This is too large to send.",
  WORKER_UNAVAILABLE: "A background helper is not running yet; try again shortly.",
  UNAVAILABLE: "The library service could not be reached.",
  UNAUTHORIZED: "The app is no longer connected to the library service: restart it.",
  FORBIDDEN: "The app is not allowed to do this.",
  INTERNAL: "Something went wrong in the library service.",
};

/**
 * The message to show for a failed request: what the code means, then the service's words and a reason meant for
 * people. FR-779: the app's one rule (api/library.ts) — an unavailable service that answered in its own words (or did not
 * answer in time) is said in them alone, and a reason is shown only for the codes whose reasons are written for people (R718).
 */
export function errorText(err: unknown): string {
  if (err instanceof ApiClientError) {
    const message = messageOf(err);
    // FR-795 (R776): a LIBRARY_OFFLINE with a message (the folder gone, S6; "No library is open.") is said in it alone.
    // FR-847: a POLICY_DENIED with the service's own sentence is said in it (and its reason) alone: the lead says the same thing.
    const lead = unavailableInOwnWords(err) || ((err.code === "LIBRARY_OFFLINE" || err.code === "POLICY_DENIED") && message) ? undefined : CODE_TEXT[err.code];
    const reason = reasonForPeople(err);
    const parts = [lead, message === lead ? undefined : message, reason ? `(${reason})` : undefined];
    return parts.filter(Boolean).join(" ");
  }
  if (err instanceof Error) return err.message;
  return "Something went wrong.";
}

export function ErrorNote({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <p className="ao-import__error" role="alert">
      {error}
    </p>
  );
}

/** Source types (SourceType in @ao/core) with the names the UI shows. */
export const SOURCE_TYPES: Array<{ value: string; label: string }> = [
  { value: "article-journal", label: "Journal article" },
  { value: "book", label: "Book" },
  { value: "chapter", label: "Book chapter" },
  { value: "preprint", label: "Preprint" },
  { value: "report", label: "Report" },
  { value: "thesis", label: "Thesis" },
  { value: "webpage", label: "Web page" },
  { value: "social-post", label: "Social media post" },
  { value: "video", label: "Video" },
  { value: "audio", label: "Audio" },
  { value: "image", label: "Image" },
  { value: "dataset", label: "Dataset" },
  { value: "field-photo", label: "Field photo" },
  { value: "field-video", label: "Field video" },
  { value: "field-recording", label: "Field recording" },
  { value: "interview", label: "Interview" },
  { value: "manuscript", label: "Manuscript" },
  { value: "presentation", label: "Presentation" },
  { value: "other", label: "Other" },
];

export const typeLabel = (t: string): string => SOURCE_TYPES.find((x) => x.value === t)?.label ?? t;

/** A section labelled by its own heading (a landmark region with that name). */
export function Section({ title, level = 2, children, className, headingRef }: { title: string; level?: 2 | 3; children: ReactNode; className?: string; headingRef?: Ref<HTMLHeadingElement> }) {
  const id = useId();
  const H = level === 2 ? "h2" : "h3";
  return (
    <section aria-labelledby={id} className={className}>
      <H id={id} ref={headingRef} {...(headingRef ? { tabIndex: -1 } : {})}>
        {title}
      </H>
      {children}
    </section>
  );
}
