import type { ReactNode } from "react";
import {
  PAGE_CAPTURE_TEXT, PAGE_TRIAL_ERRORS, type PageCaptureEnd, type PageCaptureNote, type PageCaptureOutcome, type PageCapturePart,
} from "@ao/shared";
import { inAppLink, libraryHref, PATHS } from "../navigation";
import { UserText } from "./UserText";

export const PAGE_READ_TEXT = {
  blocked: "Some parts of the page were blocked.",
  limit: "The page reached a loading limit.",
  loading: "The page was still loading after 30 seconds.",
  openFailed: "The app could not open the page. Try again later.",
  unknown: "The app could not confirm whether the page was saved. Check the library before trying again.",
} as const;

const T = PAGE_CAPTURE_TEXT;
const END_TEXT: Record<Exclude<PageCaptureEnd, "start-failed">, string> = {
  "private-address": T.privateAddress,
  port: T.port,
  "no-answer": PAGE_READ_TEXT.openFailed,
  budget: T.budget,
  memory: T.memory,
  download: T.download,
  crashed: T.crashed,
  stopped: T.stopped,
  locked: T.locked,
  closed: T.closed,
  "no-parts": T.none,
  platform: T.platform,
  denied: "The project's rules don't allow this.",
  failed: PAGE_READ_TEXT.unknown,
};

type Ended = Extract<PageCaptureOutcome, { end: PageCaptureEnd }>;
type Saved = Extract<PageCaptureOutcome, { sourceId: string }>;
const PARTS: readonly PageCapturePart[] = ["picture", "pdf", "html"];
const PAIR_LINK_TEXT = "use the browser extension";

function endText({ end, detail }: Ended): string {
  if (end !== "start-failed") return END_TEXT[end];
  switch (detail) {
    case "killed":
    case "wrong-arch":
    case "not-executable":
    case "no-answer":
      return T.startFailed.replace("{one of P9–P12}", PAGE_TRIAL_ERRORS[detail]);
    default:
      // P8 refers to a download that was never installed. The result only establishes a failed start.
      return PAGE_READ_TEXT.openFailed;
  }
}

function noteText(note: PageCaptureNote, { parts, status }: Saved): ReactNode {
  switch (note) {
    case "picture-cut": return parts.includes("picture") ? T.pictureCut : null;
    case "pdf-cut": return parts.includes("pdf") ? T.pdfCut : null;
    case "parts-refused": return PAGE_READ_TEXT.blocked;
    case "data-limit": return PAGE_READ_TEXT.limit;
    case "still-loading": return PAGE_READ_TEXT.loading;
    case "error-status":
      return status !== undefined && Number.isInteger(status) && status >= 400 && status <= 999
        ? <UserText>{T.errorStatus.replace("{status}", String(status))}</UserText>
        : null;
    case "looks-blocked":
      return (
        <>
          {T.looksBlocked.slice(0, -(PAIR_LINK_TEXT.length + 1))}
          <a href={PATHS.extension} onClick={inAppLink}>{PAIR_LINK_TEXT}</a>.
        </>
      );
    // P53 and P54 both claim extracted text was kept. The outcome only names committed files.
    default: return null;
  }
}

export function PageCaptureOutcomeView({ outcome, projectId }: { outcome: PageCaptureOutcome; projectId: string }) {
  if ("end" in outcome) return <p role="alert" className="ao-error">{endText(outcome)}</p>;
  if (!outcome.parts.length) return <p role="alert" className="ao-error">{PAGE_READ_TEXT.unknown}</p>;

  const href = `${libraryHref(projectId)}&source=${encodeURIComponent(outcome.sourceId)}`;
  return (
    <div role="status">
      <ul>
        {PARTS.filter(part => outcome.parts.includes(part)).map(part => <li key={part}>{T[part]}</li>)}
        {outcome.notes.map(note => {
          const text = noteText(note, outcome);
          return text === null ? null : <li key={note}>{text}</li>;
        })}
      </ul>
      <p><a href={href} onClick={inAppLink}>{T.show}</a></p>
    </div>
  );
}
