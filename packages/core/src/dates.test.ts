import { describe, expect, it, onTestFinished, vi } from "vitest";
import { dayIn, eventDay, eventDayForFolderName, eventInstant, eventStamp, formatModified } from "./dates.js";
import * as dates from "./dates.js";
import * as project from "./model/project.js";
import { formatModified as fromNaming } from "./naming.js";

/**
 * FR-807, the owner's decision 37 = (c) (Ruling R824): the day something happened, written for a person to read, stays
 * the UTC day and says so with the word "UTC". No project zone and no computer zone enter it.
 */
const UTC_CASES = [
  { what: "just before UTC midnight", at: "2026-12-03T23:59:00.000Z", day: "2026-12-03", stamp: "2026-12-03 2359" },
  { what: "just after UTC midnight", at: "2026-12-04T00:01:00.000Z", day: "2026-12-04", stamp: "2026-12-04 0001" },
  { what: "the evening of 3 December in Chicago (UTC 02:00 on the 4th)", at: "2026-12-04T02:00:00.000Z", day: "2026-12-04", stamp: "2026-12-04 0200" },
  { what: "the morning of 4 December in Auckland (UTC 19:00 on the 3rd)", at: "2026-12-03T19:00:00.000Z", day: "2026-12-03", stamp: "2026-12-03 1900" },
] as const;

describe("FR-807, decision 37 (c): the day an instant means is the UTC day, and says so", () => {
  for (const c of UTC_CASES) {
    it(`${c.what}: ${c.day} UTC`, () => {
      expect(eventStamp(c.at)).toBe(`${c.stamp} UTC`);
      expect(eventStamp(new Date(c.at))).toBe(`${c.stamp} UTC`);
      expect(eventDay(c.at)).toBe(`${c.day} UTC`);
      expect(eventDay(new Date(c.at))).toBe(`${c.day} UTC`);
      expect(eventDayForFolderName(c.at)).toBe(c.day);
      expect(eventDayForFolderName(new Date(c.at))).toBe(c.day);
    });
  }

  it("no project and no computer zone enter: the functions take the instant alone, and eventZone is gone", () => {
    expect(eventStamp.length).toBe(1);
    expect(eventDay.length).toBe(1);
    expect(eventDayForFolderName.length).toBe(1);
    expect("eventZone" in project).toBe(false);
    expect("eventZone" in dates).toBe(false);
  });

  it("the stored instant stays UTC: only the text a person reads moves", () => {
    expect(dayIn(new Date("2026-12-04T02:00:00.000Z"), "UTC")).toBe("2026-12-04");
    expect(dayIn(new Date("2026-12-04T02:00:00.000Z"), "America/Chicago")).toBe("2026-12-03");
    // One formatter: naming's is this one.
    expect(fromNaming).toBe(formatModified);
  });
  it("review M2: a year below 1000 is written with four digits, as the base's UTC text was", () => {
    expect(formatModified(new Date("0999-01-01T00:00:00.000Z"), "UTC")).toBe("0999-01-01 0000");
    expect(eventDay("0999-01-01T00:00:00.000Z")).toBe("0999-01-01 UTC");
    expect(eventDayForFolderName("0999-01-01T00:00:00.000Z")).toBe("0999-01-01");
    expect(eventStamp("0042-06-30T12:34:00.000Z")).toBe("0042-06-30 1234 UTC");
  });
});

/**
 * FR-807 (1), decision 37 (c): where a screen shows a stored instant whole (the audit log, a destruction certificate),
 * the text stays as it is and the word "UTC" follows it. Only a whole ISO instant ending in "Z" is called UTC: some of
 * these texts come from files a person could have altered.
 */
describe("FR-807 (1): eventInstant keeps the stored instant as written and says UTC after it", () => {
  for (const at of [
    "2026-12-03T08:43:12.123Z",
    "2026-12-03T08:43:12Z",
    "2026-12-03T23:59:59.9Z",
    "2026-12-03T08:43:12.123456789Z", // a finer clock than today's
    "2024-02-29T00:00:00.000Z",
  ]) {
    it(`${at}: the same text, then the word`, () => {
      expect(eventInstant(at)).toBe(`${at} UTC`);
    });
  }

  for (const [what, at] of [
    ["an offset", "2026-12-03T08:43:12+01:00"],
    ["an offset of zero", "2026-12-03T08:43:12.000+00:00"],
    ["a bare day", "2026-12-03"],
    ["no seconds", "2026-12-03T08:43Z"],
    ["no zone", "2026-12-03T08:43:12.123"],
    ["a small z", "2026-12-03T08:43:12.123z"],
    ["a space for the T", "2026-12-03 08:43:12.123Z"],
    ["ten digits after the dot", "2026-12-03T08:43:12.1234567890Z"],
    ["a dot and no digit", "2026-12-03T08:43:12.Z"],
    ["an empty text", ""],
    ["the screen's question mark", "?"],
    ["words", "yesterday"],
    ["a trailing space", "2026-12-03T08:43:12.123Z "],
    ["a leading space", " 2026-12-03T08:43:12.123Z"],
    ["a trailing line break", "2026-12-03T08:43:12.123Z\n"],
    ["a second line", "2026-12-03T08:43:12.123Z\nand more"],
    ["a second line that is an instant", "not a time\n2026-12-03T08:43:12.123Z"],
    ["the word already there", "2026-12-03T08:43:12.123Z UTC"],
    ["a month that does not exist", "2026-13-03T08:43:12.123Z"],
    ["an hour that does not exist", "2026-12-03T25:43:12.123Z"],
    ["a day that month does not have", "2026-02-30T08:43:12.123Z"],
    ["29 February of a common year", "2026-02-29T00:00:00.000Z"],
    ["hour 24", "2026-12-03T24:00:00.000Z"],
    ["what a damaged log's object reads as", "[object Object]"],
  ] as const) {
    it(`${what}: shown as written, without the word`, () => {
      expect(eventInstant(at)).toBe(at);
    });
  }

  it("takes the text alone and never throws", () => {
    expect(eventInstant.length).toBe(1);
    expect(() => eventInstant("\u0000")).not.toThrow();
  });

  it("the whole text must be the instant, whatever the engine's date parser lets pass", () => {
    // This engine's parser refuses these by itself; another one (the desktop app's, a browser's) may be laxer.
    const lax = vi.spyOn(Date, "parse").mockReturnValue(Date.UTC(2026, 11, 3, 8, 43, 12, 123));
    onTestFinished(() => lax.mockRestore());
    for (const at of ["2026-12-03T08:43:12.123Z ", "2026-12-03T08:43:12.123Z (local)", "2026-12-03T08:43:12.123Z\nUTC", " 2026-12-03T08:43:12.123Z", "on 2026-12-03T08:43:12.123Z"]) {
      expect(eventInstant(at)).toBe(at);
    }
    expect(eventInstant("2026-12-03T08:43:12.123Z")).toBe("2026-12-03T08:43:12.123Z UTC");
  });

  it("is exported beside eventStamp and eventDay", async () => {
    const index = await import("./index.js");
    expect(index.eventInstant).toBe(eventInstant);
  });
});
