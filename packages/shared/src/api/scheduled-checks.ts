/**
 * Scheduled profile checks (Phase 2, stage 1): a captured YouTube channel, Instagram or TikTok profile captured again
 * by itself every day or every week while the app is open. These are the shapes the library keeps in the project's
 * schedules file and the service and the interface read; the routes' requests and responses come with the list.
 */
import type { DownloadQuality } from "./background.js";
import type { CaptureBrowser, CaptureContentType } from "./capture.js";

/** How often a profile is checked: only every day or every week. */
export const PROFILE_CHECK_EVERY = ["daily", "weekly"] as const;
export type ProfileCheckEvery = (typeof PROFILE_CHECK_EVERY)[number];

/** The interval of each choice, in milliseconds. */
export const PROFILE_CHECK_INTERVAL_MS: Record<ProfileCheckEvery, number> = { daily: 86_400_000, weekly: 604_800_000 };

/**
 * The options a check repeats. A check always reads the whole profile: a "Posts until" date (`until`) and a maximum
 * number of items (`maxItems`) are never kept; `since` is.
 */
export interface ScheduledCaptureOptions {
  since?: string;
  contentTypes?: CaptureContentType[];
  metadataOnly?: true;
  includeComments?: true;
  quality?: DownloadQuality;
  cookiesFromBrowser?: CaptureBrowser;
  transcribe?: boolean | "project-default";
  transcribeModel?: string;
}

/** Which of the profile's own fields changed between the last two snapshots. */
export interface ProfileFieldsChanged {
  name?: true;
  bio?: true;
  links?: true;
}

/** How a check ended. */
export type ScheduledCheckOutcome =
  | { kind: "completed"; at: string; runId: string; created: number; removed: number; back: number; edited: number; notSaved: number; profile?: ProfileFieldsChanged }
  | { kind: "refused"; at: string; reason: string }
  | { kind: "failed"; at: string; code: string }
  | { kind: "paused"; at: string; runId: string }
  | { kind: "stopped"; at: string; runId: string };
