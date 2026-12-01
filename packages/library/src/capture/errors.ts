/**
 * Link-capture errors and the plain-language reasons shown to the researcher. Reasons are fixed
 * sentences: they never carry cookies, tokens, URLs or file paths from the tools' output.
 */
import { isSpeechModel } from "@ao/shared";

import { COOKIES_ACKNOWLEDGEMENT, HELD_SECRET_NOTE } from "@ao/core";

/** The one-time explanation (spec 5.1): defined once in @ao/core for the library and the interface (R146). */
export { COOKIES_ACKNOWLEDGEMENT };

/**
 * Capturing with the browser session needs the researcher's one-time acknowledgement, recorded in
 * the project (`repo.acknowledge(projectId, kind)`). Nothing was downloaded.
 */
export class AcknowledgementRequiredError extends Error {
  override name = "AcknowledgementRequiredError";
  readonly explanation: string;
  constructor(
    readonly projectId: string,
    readonly kind: "cookies" = "cookies",
  ) {
    super(COOKIES_ACKNOWLEDGEMENT);
    this.explanation = COOKIES_ACKNOWLEDGEMENT;
  }
}

/**
 * A capture ended from outside while it ran (its project was locked, or its library closed or
 * moved): from then on nothing more is stored for it, whatever the project's state is later
 * (Task 63 fix round 2, I3). Thrown out of a profile run; a link's outcome is CANCELLED.
 */
export class CaptureCancelledError extends Error {
  override name = "CaptureCancelledError";
  constructor() {
    super("The capture was ended, so nothing more was saved.");
  }
}

const REASONS: Record<string, string> = {
  LOGIN_REQUIRED: "This post needs a signed-in session. Try again with 'Use my browser session'.",
  PRIVATE: "This post is private. It can only be saved through a signed-in session that is allowed to see it.",
  RATE_LIMITED: "The platform is limiting requests right now. Wait a while, then try again.",
  NOT_FOUND_OR_REMOVED: "This post could not be found. It may have been removed, or the link may be wrong.",
  GEO_BLOCKED: "This post is not available in your country or region.",
  EXTRACTOR_ERROR: "The downloader could not read this page. The platform may have changed; updating the capture tools may help.",
  WORKER_UNAVAILABLE: "The media helper is not running, so nothing was downloaded. Restart the app and try again.",
  UNSUPPORTED_URL: "This link is not a YouTube, Instagram or TikTok post, so the downloader cannot capture it.",
  PROFILE_CAPTURE_UNAVAILABLE: "Whole profiles, channels and playlists are captured with the profile archive, which is not available here.",
  NOTHING_SAVED: "The downloader finished but saved no media or platform data for this link.",
  CANCELLED: "The capture was cancelled. Nothing was saved.",
  NO_MEDIA: "The post's details were saved, but no media file came back from the platform.",
  LEGAL_BASIS_REQUIRED: "Record a legal basis for this project's social-media data, then try again.",
  INTERRUPTED: "The capture was interrupted before it finished. Capture the link again.",
  POLICY_CHANGED: "This project's rules changed during the download, so nothing was saved.",
  POLICY_CHANGED_RUN: "This project's rules changed during the capture. Posts saved before the change are kept; nothing else was saved.",
  RATE_LIMITED_PAUSED: "The platform is limiting requests, so the profile capture was paused. Run it again later; it continues where it stopped.",
  INVALID_OPTIONS: "Some profile capture options are not valid. Check the dates (YYYY-MM-DD) and the maximum number of items.",
  TOOL_NOT_INSTALLED: "A tool this needs is not installed on this computer, so nothing was saved. Install it from the Optional tools screen, then try again.",
  // Whole channels (download runs).
  RATE_LIMITED_GAVE_UP: "The platform kept limiting requests for 12 hours, so the capture was paused.",
  RUN_PAUSED: "The capture was paused.",
  RUN_STOPPED: "The capture was stopped. What was downloaded stays in the library.",
  DISK_NEARLY_FULL: "The capture was paused because the disk is nearly full.",
  NETWORK_LOST: "The connection was lost three times.",
  DISK_FULL: "The disk became full during the download, so nothing of it was kept.",
  NETWORK_LOST_GAVE_UP: "The connection stayed lost for 12 hours, so the capture was paused.",
  // A Resume whose listing did not come back whole: the videos past the cut are still to do (R678).
  LIST_INCOMPLETE: "The platform's list came back incomplete, so some videos could not be looked for.",
  // Resume downloads asked of a run that has nothing left to do (R680).
  RUN_FINISHED: "These downloads have finished, so there is nothing to resume.",
};

/** What each optional tool (Task 48a catalogue id) is called in a sentence. */
function toolName(tool: string | undefined): string {
  if (tool === "video-downloader") return "The video downloader";
  if (tool === "image-downloader") return "The image downloader";
  if (tool === "ffmpeg") return "The video tools (ffmpeg)";
  if (tool === "ocr") return "Text recognition (OCR)";
  // The speech models are the shared ones (R158): no list of names of its own here.
  const model = tool?.startsWith("speech-") ? tool.slice("speech-".length) : "";
  if (isSpeechModel(model)) return `The ${model} speech model`;
  return "A tool this needs";
}

/** Failures that are not the fetch's own (the app, the project, the helper, a tool, the disk, the platform's pace). */
const NOT_THE_FETCH: ReadonlySet<string> = new Set([
  "WORKER_UNAVAILABLE", "UNSUPPORTED_URL", "PROFILE_CAPTURE_UNAVAILABLE", "CANCELLED", "LEGAL_BASIS_REQUIRED", "INTERRUPTED",
  "POLICY_CHANGED", "POLICY_CHANGED_RUN", "POLICY_DENIED", "PROJECT_LOCKED", "INVALID_OPTIONS", "CAPTURE_FAILED",
  "RATE_LIMITED", "RATE_LIMITED_PAUSED", "RATE_LIMITED_GAVE_UP", "RUN_PAUSED", "RUN_STOPPED", "RUN_FINISHED",
  "DISK_NEARLY_FULL", "DISK_FULL", "NETWORK_LOST", "NETWORK_LOST_GAVE_UP", "LIST_INCOMPLETE",
]);

/**
 * FR-665 (R389 a): a failed capture whose address held a user name, a password or a secret parameter that the stored
 * address does not keep (`held`, the one boolean the job remembers; never the removed text): when its fetch failed (the
 * platform refused, or nothing came back), its sentence is followed by HELD_SECRET_NOTE and it is marked `heldSecret`.
 * Anything else is returned as it is (a success, a failure of another cause, one already marked).
 */
export function noteHeldSecret<T extends { status: string; errorCode?: string; reason?: string; heldSecret?: true }>(x: T, held: boolean): T {
  const code = x.errorCode;
  if (!held || x.heldSecret || x.status !== "failed" || code === undefined || NOT_THE_FETCH.has(code) || code.startsWith("TOOL_")) return x;
  return { ...x, heldSecret: true, reason: x.reason ? `${x.reason} ${HELD_SECRET_NOTE}` : HELD_SECRET_NOTE };
}

/** The plain sentence for a capture that stopped because its optional tool is missing (R126). */
export function toolMissingReason(tool: string | undefined): string {
  return `${toolName(tool)} is not installed on this computer, so nothing was saved. Install it from the Optional tools screen, then capture the link again.`;
}

/** The note on a source saved without its transcript because the speech model is missing. */
export function transcriptToolMissingNote(tool: string | undefined): string {
  const name = toolName(tool);
  return `The source was saved, but the transcript could not be made: ${name.charAt(0).toLowerCase()}${name.slice(1)} is not installed on this computer. Install it from the Optional tools screen, then transcribe the source.`;
}
const FALLBACK = "Something went wrong while saving this link. Nothing was saved.";

/** The fixed plain-language sentence for an error code (a generic one for unknown codes). */
export function plainReason(code: string): string {
  return REASONS[code] ?? FALLBACK;
}

/** The availability reason of a source whose capture stopped part-way. */
export function incompleteReason(code: string): string {
  const why = REASONS[code];
  return why ? `Only part of this post was saved. ${why}` : "Only part of this post was saved.";
}
