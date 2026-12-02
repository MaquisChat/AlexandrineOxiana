/**
 * An instant as a person reads it: its day and time in a zone (FR-807). Platform-neutral: no node: imports.
 * The instants themselves stay the ISO UTC text they are stored as; only what is written for a person to read moves.
 */
import { dateRuleZone, eventZone } from "./model/project.js";

export { dateRuleZone, eventZone };

/** `YYYY-MM-DD HHmm` in `tz` (the researcher's), as dated file names write it. */
export function formatModified(date: Date, tz?: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    ...(tz ? { timeZone: tz } : {}),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return `${get("year").padStart(4, "0")}-${get("month")}-${get("day")} ${get("hour")}${get("minute")}`; // "0999", as the base wrote it
}

/** The day (`YYYY-MM-DD`) of an instant in `tz`. */
export function dayIn(at: Date, tz: string): string {
  return formatModified(at, tz).slice(0, 10);
}

/** When something happened, `YYYY-MM-DD HHmm`, in the zone `eventZone` decides (labels and names a person reads). */
export function eventStamp(at: Date | string, project: { timeZone?: string | undefined }, computerZone: string | undefined): string {
  return formatModified(typeof at === "string" ? new Date(at) : at, eventZone(project, computerZone));
}

/** The day something happened, `YYYY-MM-DD`, in the zone `eventZone` decides (a sentence or a screen a person reads). */
export function eventDay(at: Date | string, project: { timeZone?: string | undefined }, computerZone: string | undefined): string {
  return eventStamp(at, project, computerZone).slice(0, 10);
}
