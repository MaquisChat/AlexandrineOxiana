/**
 * Scheduled profile checks (Phase 2, stage 1): a captured YouTube channel, Instagram or TikTok profile captured again
 * by itself every day or every week while the app is open. These are the shapes the library keeps in the project's
 * schedules file and the service and the interface read, along with the routes' requests and responses.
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

/** Why a check waits before making an attempt. */
export type CheckHold = "read-only" | "run-waiting" | "busy" | "rules-unreadable";

/** The service adds a plain-language reason to failed outcomes for display. */
export type ScheduledCheckOutcomeView =
  | Exclude<ScheduledCheckOutcome, { kind: "failed" }>
  | (Extract<ScheduledCheckOutcome, { kind: "failed" }> & { reason: string });

export interface ScheduledCheckView {
  id: string;
  url: string;
  platform: "youtube" | "instagram" | "tiktok";
  title?: string;
  every: ProfileCheckEvery;
  paused: boolean;
  since?: string;
  lastAttemptAt?: string;
  lastOutcome?: ScheduledCheckOutcomeView;
  running: boolean;
  nextDueAt?: string;
  held?: CheckHold;
}

export interface ProfileCandidateView {
  url: string;
  platform: ScheduledCheckView["platform"];
  title: string;
  lastCapturedAt: string;
  options: ScheduledCaptureOptions;
}

export interface ScheduledChecksResponse {
  timeZone?: string;
  checks: ScheduledCheckView[];
  candidates: ProfileCandidateView[];
}

export interface ScheduledCheckSetRequest {
  url: string;
  every: ProfileCheckEvery;
  options?: ScheduledCaptureOptions;
  legalBasis?: string;
  title?: string;
}

export interface ScheduledCheckResponse {
  check: ScheduledCheckView;
}

export const SCHEDULED_CHECK_FAILED_WARNING = "scheduled-check-failed";

/** The changes from a completed check, in the order shown in the Scheduled checks list (S38–S41). */
export function checkChangeLine(outcome: Extract<ScheduledCheckOutcome, { kind: "completed" }>, platform: ScheduledCheckView["platform"]): string {
  const { created, removed, back, edited, notSaved, profile } = outcome;
  const parts: string[] = [];
  if (created > 0) {
    const noun = platform === "youtube" ? "video" : "post";
    parts.push(`${created} new ${noun}${created === 1 ? "" : "s"}`); // S38
  }
  if (removed > 0) parts.push(`${removed} removed`); // S39
  if (back > 0) parts.push(`${back} back on the platform`); // S39
  if (edited > 0) parts.push(`${edited} ${edited === 1 ? "caption" : "captions"} edited`); // S39
  if (notSaved > 0) parts.push(`${notSaved} not saved`); // S39
  if (profile?.name) parts.push("name changed"); // S40
  if (profile?.bio) parts.push("bio changed"); // S40
  if (profile?.links) parts.push("links changed"); // S40
  return parts.length ? parts.join(", ") : "nothing new"; // S41
}

const frequency = { never: "Never", daily: "Every day", weekly: "Every week" } as const;

/** S14 */
function scheduled(every: ProfileCheckEvery, date: string): string {
  return `This profile is checked again ${frequency[every].toLowerCase()}; the next check is on ${date}.`;
}

/** The approved Scheduled checks copy (R935). Dates are formatted by the caller. */
export const SCHEDULED_CHECK_TEXT = {
  checkAgain: "Check again", // S1
  frequency, // S2, S10
  checkAgainHint:
    "With every day or every week, the app captures this profile again by itself while it is open, and saves what is new as this capture does. A check always reads the whole profile: a “Posts until” date and a maximum number of items are not kept for it.", // S3
  sinceHint: "Checks keep the “Posts from” date, so posts removed from the platform are not noticed for this profile.", // S4
  captureScheduled: (every: ProfileCheckEvery, date: string): string => `The capture has started. ${scheduled(every, date)}`, // S5
  captureScheduleFailed: (reason: string): string =>
    `The capture has started, but its scheduled check could not be set: ${reason} Set it under “Scheduled checks” below.`, // S6
  heading: "Scheduled checks", // S7
  intro:
    "These profiles are captured again by themselves while the app is open. A check that was due while the app was closed runs once, a few minutes after the library is opened.", // S8
  empty: "No profile is checked by itself yet. Choose “Check again” when you capture a profile, or add one you captured earlier.", // S9
  columns: { profile: "Profile", frequency: "How often", lastCheck: "Last check", nextCheck: "Next check" }, // S10, S29, S30
  removed: "The scheduled check of this profile is removed. Nothing it captured is removed.", // S11
  actions: { checkNow: "Check now", pause: "Pause", resume: "Resume", remove: "Remove", addProfile: "Add a profile", add: "Add", cancel: "Cancel" }, // S12
  checkStarted: "The check has started. Its progress is shown in the capture queue.", // S13
  scheduled, // S14
  notChecked: "Not checked yet", // S15
  refused: (date: string, reason: string): string => `${date} — could not run: ${reason}`, // S16
  failed: (date: string, reason: string): string => `${date} — failed: ${reason}`, // S17
  completed: (date: string, changeLine: string): string => `${date} — ${changeLine}`, // S18
  unfinished: (date: string): string => `${date} — did not finish. Press “Resume downloads” to go on, or stop that download.`, // S20
  stopped: (date: string): string => `${date} — stopped by you`, // S21
  checking: "Checking now", // S22
  paused: "Paused", // S23
  pausedNextCheck: "—", // S23
  held: {
    "run-waiting": "Waiting: a download of this project did not finish. Press “Resume downloads”, or stop it, and checks go on.", // S24
    busy: "Waiting for another download of this project to finish.", // S25
    "read-only": "Waiting: the library cannot be changed right now.", // S26
    "rules-unreadable": "Waiting: this project's rules cannot be read. Repair them on the Governance screen, and checks go on.", // S42
  } satisfies Record<CheckHold, string>,
  dueNow: "Due now", // S27
  queueStarted: "Started by a scheduled check.", // S28
  candidate: (platformLabel: string, title: string): string => `${platformLabel} · ${title}`, // S29
  addProfileHint: "The check repeats the options of this profile's last capture, with the legal basis you confirm here.", // S31
  legalBasisHint:
    "This project's rules need a legal basis for social-media data that can identify people. Confirm it here; each check records it with what it saves.", // S32
  noCandidates: "There is no profile captured earlier in this project to add. Capture a profile above and choose “Check again”.", // S33
  newer: "The scheduled checks of this project were saved by a newer version of the app, so they do not run here. Update the app to change them.", // S34
  unreadable: "The scheduled checks of this project could not be read, so none of them runs. Nothing else in the project is affected.", // S35
  failureWarning: (projectName: string): string =>
    `The last scheduled check of a profile in ${projectName} could not run or failed. The reason is under “Scheduled checks” on the Capture screen; the check is tried again at its next time.`, // S36
  saveFailed: "This could not be saved.", // S37
} as const;
