/**
 * An instant as a person reads it: its day and time (FR-807). Platform-neutral: no node: imports.
 * The instants themselves stay the ISO UTC text they are stored as.
 *
 * The owner's decision 37 is (c) (Ruling R824): the day and time something happened, where the app writes it for a
 * person to read (a sentence, a screen, the label and file name of an original), stay the UTC day and time and say so
 * with the word "UTC" (`eventStamp`, `eventDay`). So a date that carries "UTC" is UTC; a date without it is the
 * project's day (its time zone, else the computer's: R160 as amended, `dateRuleZone`). The one exception is a source
 * folder's date (`eventDayForFolderName`): the bare UTC day, as the folder name's own form has no room for the word.
 * Where a screen shows a stored instant whole (the audit log, a destruction certificate), the text stays as stored and
 * the word follows it (`eventInstant`, FR-807 (1)).
 */
import { dateRuleZone } from "./model/project.js";

export { dateRuleZone };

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

const instant = (at: Date | string): Date => (typeof at === "string" ? new Date(at) : at);

/** When something happened, `YYYY-MM-DD HHmm UTC`: the UTC day and time, saying so (labels and names a person reads). */
export function eventStamp(at: Date | string): string {
  return `${formatModified(instant(at), "UTC")} UTC`;
}

/**
 * The day something happened, `YYYY-MM-DD UTC`: the UTC day, saying so (a sentence or a screen a person reads). It is
 * `eventStamp` without its time, so the two always write the day, and the word, alike.
 */
export function eventDay(at: Date | string): string {
  const [day, , ...word] = eventStamp(at).split(" ");
  return [day, ...word].join(" ");
}

/** A whole ISO instant in UTC, as the app stores one: to the second, up to nine digits after it, and "Z". */
const STORED_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/;

/**
 * A stored instant shown whole (the audit log, a destruction certificate): the text as it is, then the word,
 * `2026-12-03T08:43:12.123Z UTC`. Nothing is rewritten, so two events of one minute stay told apart by their seconds.
 * Some of these texts come from files a person could have altered, so a text is called UTC only when it is one: a
 * whole instant ending in "Z" that names a real day and time. Anything else is returned as written. Never throws.
 */
export function eventInstant(at: string): string {
  if (typeof at !== "string" || !STORED_INSTANT.test(at)) return at;
  const ms = Date.parse(at);
  // A day or an hour the calendar does not have (30 February, hour 24) can still parse, as another moment: not called UTC.
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 19) !== at.slice(0, 19)) return at;
  return `${at} UTC`;
}

/** The bare UTC day, `YYYY-MM-DD`, used only for a source folder's date when no issued date is known. */
export function eventDayForFolderName(at: Date | string): string {
  return dayIn(instant(at), "UTC");
}
