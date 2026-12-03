import { describe, expect, it } from "vitest";
import { dayIn, eventDay, eventDayForFolderName, eventStamp, formatModified } from "./dates.js";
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
