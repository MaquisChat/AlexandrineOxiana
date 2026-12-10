import { SCHEDULED_CHECK_TEXT as text, type ProfileCheckEvery, type ScheduledCheckResponse, type ScheduledChecksResponse, type ScheduledCheckSetRequest } from "@ao/shared";
import { ApiClientError, type ApiClient } from "./client";
import type { ProfileCaptureOptions } from "./capture";

/** Only the options the project keeps for a repeating capture. */
export function scheduleFromCapture(url: string, title: string, every: ProfileCheckEvery, capture: ProfileCaptureOptions): ScheduledCheckSetRequest {
  const { since, contentTypes, metadataOnly, includeComments, quality, cookiesFromBrowser, transcribe, transcribeModel, legalBasis } = capture;
  return {
    url,
    every,
    ...(title && { title }),
    ...(legalBasis && { legalBasis }),
    options: {
      ...(since && { since }),
      ...(contentTypes && { contentTypes }),
      ...(metadataOnly && { metadataOnly: true }),
      ...(includeComments && { includeComments: true }),
      ...(quality && { quality }),
      ...(cookiesFromBrowser && { cookiesFromBrowser }),
      ...(transcribe !== undefined && { transcribe }),
      ...(transcribeModel && { transcribeModel }),
    },
  };
}

/** Use the project's current year, including when the computer is still on the other side of New Year. */
export function scheduledDate(iso: string, timeZone?: string): string {
  const year = new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric" });
  const date = new Date(iso);
  return new Intl.DateTimeFormat("en-GB", {
    timeZone, day: "numeric", month: "short", ...(year.format(date) !== year.format(Date.now()) && { year: "numeric" }),
  }).format(date);
}

export function scheduleWriteReason(err: unknown): string {
  if (!(err instanceof ApiClientError)) return text.saveFailed;
  if (err.code === "SCHEDULES_NEWER") return text.newer;
  if (err.code === "POLICY_DENIED") return err.reason || err.message;
  if (err.message === text.unreadable || err.code === "CHECK_HELD" || err.code === "ACKNOWLEDGEMENT_REQUIRED" || err.code === "VALIDATION") return err.message;
  return text.saveFailed;
}

export function scheduledChecksApi(client: ApiClient, projectId: string) {
  const path = `/projects/${encodeURIComponent(projectId)}/scheduled-checks`;
  const item = (id: string) => `${path}/${encodeURIComponent(id)}`;
  return {
    list: (signal: AbortSignal) => client.request<ScheduledChecksResponse>("GET", path, { signal }),
    set: (body: ScheduledCheckSetRequest) => client.request<ScheduledCheckResponse>("POST", path, { body }),
    pause: (id: string) => client.request<ScheduledCheckResponse>("POST", `${item(id)}/pause`),
    resume: (id: string) => client.request<ScheduledCheckResponse>("POST", `${item(id)}/resume`),
    checkNow: (id: string) => client.request<{ runId: string }>("POST", `${item(id)}/check-now`),
    remove: (id: string) => client.request<{ removed: true }>("POST", `${item(id)}/remove`),
  };
}
