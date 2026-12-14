/** Desktop only. POST /projects/:id/page-capture starts a capture. POST …/:captureId/stop asks it to stop. */
export interface PageCaptureRequest {
  url: string;
  legalBasis?: string;
}

export interface PageCaptureStart {
  captureId: string;
}

export type PageCapturePhase = "opening" | "saving";

// Mirror the library's PastedPageResult, PageNote, FetchEnd and BrowserStartFailure in this browser-safe package.
const PARTS = ["picture", "pdf", "html"] as const;
const NOTES = [
  "picture-cut", "pdf-cut", "looks-blocked", "picture-too-large", "pdf-too-large", "html-too-large",
  "still-loading", "data-limit", "parts-refused", "error-status",
] as const;
const ENDS = [
  "private-address", "port", "no-answer", "budget", "memory", "download", "crashed", "start-failed",
  "stopped", "locked", "closed", "no-parts", "platform", "denied", "failed",
] as const;
const START_FAILURES = ["quarantined", "killed", "wrong-arch", "not-executable", "no-answer", "crashed"] as const;

export type PageCapturePart = (typeof PARTS)[number];
export type PageCaptureNote = (typeof NOTES)[number];
export type PageCaptureEnd = (typeof ENDS)[number];
export type PageCaptureStartFailure = (typeof START_FAILURES)[number];

export type PageCaptureResult =
  | { sourceId: string; parts: PageCapturePart[]; status?: number; notes: PageCaptureNote[]; htmlNote?: "refused" }
  | { end: PageCaptureEnd; detail?: PageCaptureStartFailure };

export type PageCaptureOutcome = PageCaptureStart & PageCaptureResult;

/** GET /projects/:id/page-capture. Only for the current project and unlocked session. */
export interface PageCaptureStatus {
  running?: PageCaptureStart & { phase: PageCapturePhase };
  last?: PageCaptureOutcome;
}

export type PageCaptureProgressEvent = { kind: "page"; projectId: string; phase: PageCapturePhase } & (
  | ({ finished: false } & PageCaptureStart)
  | ({ finished: true } & PageCaptureOutcome)
);

// Canonical source ids (core/ids.ts). Never pass an arbitrary string through as an id.
const SOURCE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function known<T extends string>(codes: readonly T[], value: unknown): value is T {
  return codes.some(code => code === value);
}

/**
 * Build a fresh result before caching or publishing. Never copy a URL, title, error message,
 * unverified policy reason, or ids belonging to the service's event envelope.
 */
export function cleanPageCaptureResult(value: unknown): PageCaptureResult {
  const failed = { end: "failed" } as const;
  if (!value || typeof value !== "object" || Array.isArray(value)) return failed;
  const field = (key: string): unknown => Object.getOwnPropertyDescriptor(value, key)?.value;
  const end = field("end");
  if (end !== undefined) {
    if (!known(ENDS, end) || Object.hasOwn(value, "sourceId") || Object.hasOwn(value, "parts")) return failed;
    const detail = field("detail");
    return end === "start-failed" && known(START_FAILURES, detail) ? { end, detail } : { end };
  }

  const sourceId = field("sourceId");
  const status = field("status");
  const rawParts = field("parts");
  const rawNotes = field("notes");
  if (typeof sourceId !== "string" || !SOURCE_ID.test(sourceId) ||
      !Array.isArray(rawParts) || !rawParts.length || rawParts.length > PARTS.length) {
    return failed;
  }

  const parts: PageCapturePart[] = [];
  for (const part of rawParts) {
    if (!known(PARTS, part) || parts.includes(part)) return failed;
    parts.push(part);
  }
  const notes: PageCaptureNote[] = [];
  for (const note of Array.isArray(rawNotes) ? rawNotes : []) {
    if (known(NOTES, note) && !notes.includes(note)) notes.push(note);
  }
  const refused = field("htmlNote") === "refused" && !parts.includes("html");
  // The page was stored even if a server's response status was not a three-digit code.
  const hasStatus = typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 999;
  return { sourceId, parts, notes, ...(hasStatus ? { status } : {}), ...(refused ? { htmlNote: "refused" } : {}) };
}

/**
 * Approved copy (P30–P66), not a mapping from codes. A result cannot establish a private
 * network vs a port refusal (P44), a 30s timeout (P46), or a byte vs request cutoff (P51).
 * P36/P53/P54 require evidence of each part and extracted text. Use R1060 for partial saves.
 */
export const PAGE_CAPTURE_TEXT = {
  heading: "Save a web page", // P30
  description: "Paste the address of a web page. The app opens it once in its own browser, signed out and with nothing of yours, and saves a picture of the whole page, a PDF, its text and its details.", // P31
  label: "Web page address", // P32
  save: "Save the page", // P32
  stop: "Stop", // P32
  hint: "For a page behind a sign-in or a consent banner, use the browser extension instead: it saves the page as you see it.", // P33
  off: "Saving pasted addresses is switched off in this project's rules. Turn on “Pasted addresses” on the Governance screen to use it.", // P34
  opening: "Opening the page…", // P35
  saving: "Saving the page…", // P35
  saved: "The page is saved: a picture, a PDF and its text.", // P36
  show: "Show it in the library", // P36
  htmlRefused: "The page is saved as a picture and a PDF; its HTML was not kept: {note}", // P36
  legalBasis: "Legal basis for this page", // P37
  legalHint: "This project's rules need a legal basis for web pages that can identify people, and give no default. It is recorded with the page.", // P37
  legalRequired: "Enter the legal basis for this page. This project's rules need one for web pages that can identify people, and they give no default.", // P38
  address: "Paste the address of a web page.", // P39
  platform: "This is a YouTube, Instagram or TikTok address. Capture it under “Capture links” or “Capture profile” above, which save the post with its details.", // P42
  privateAddress: "The page was not saved: its address leads to this computer or to a private network (such as a home or office network), which the app's browser never opens.", // P43
  privateParts: "Some parts of the page were not loaded, because they are on this computer or on a private network; the saved copy shows the page without them.", // P44
  port: "The page was not saved: its address uses a port other than the usual web ports (80 and 443), which the app's browser does not open.", // P45
  noAnswerWithin30s: "The page did not answer within 30 seconds, so nothing was saved. Try again later.", // P46
  stillLoading: "The page was still loading after 30 seconds; it is saved as it was then.", // P47
  budget: "Saving the page took longer than 90 seconds, so it was stopped and nothing was saved.", // P48
  pictureCut: "The picture shows only the top of the page (16,384 pixels), because the page is longer than that.", // P49
  pdfCut: "The PDF holds only the first 100 pages of this page.", // P50
  byteLimit: "The page loaded more than 100 MB, so loading was stopped there; the page is saved as it was then.", // P51
  memory: "The page used more memory than the app allows (1.5 GB), so it was stopped and nothing was saved.", // P52
  pdfTooLarge: "The page's PDF was larger than 50 MB, so it was not kept; the picture and the text were.", // P53
  pictureTooLarge: "The page's picture was larger than 25 MB, so it was not kept; the PDF and the text were.", // P54
  errorStatus: "The address answered “{status}” (for example, page not found). The page is saved as the site showed it.", // P55
  looksBlocked: "The saved page looks empty or blocked: the site may need a sign-in, show a consent banner, or refuse automated browsers. To save it as you see it, use the browser extension.", // P56
  download: "The address leads to a file to download, not a web page, so nothing was saved. To keep a file from the web, download it and add it to the library.", // P57
  busy: "Another page is being saved. Wait until it has finished, then try again.", // P59
  stopped: "Stopped. Nothing was saved.", // P60
  locked: "Stopped because the project was locked. Nothing of the page was kept.", // P61
  closed: "Stopped because the library was closed or moved. Nothing was saved.", // P62
  crashed: "The app's browser stopped unexpectedly while opening the page, so nothing was saved. Try again; if it happens again, the page may be too heavy for it.", // P63
  startFailed: "The browser for saving web pages could not be started: {one of P9–P12}", // P64
  denied: "The page was not saved: {reason}", // P65
  pdfLabel: "page PDF", // P66
  invalid: "This is not a web address. It must start with https:// or http://.",
  credentials: "This link contains a user name or password. Remove it from the link (the part before @), then capture.",
  picture: "Picture saved.",
  pdf: "PDF saved.",
  html: "Page HTML saved.",
  none: "The page was not saved. No part of it could be kept.",
} as const;
