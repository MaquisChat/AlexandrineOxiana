import { describe, expect, it } from "vitest";
import { dayIn, eventDay, eventStamp, eventZone, formatModified } from "./dates.js";
import { formatModified as fromNaming } from "./naming.js";

/**
 * FR-807 (R160 as amended): the day something happened, written for a person to read, is read in the project's time zone
 * when one is set and names a zone, else in the computer's. `eventZone` is the one place that decides it.
 */
const DAY_CASES = [
  { what: "a Chicago computer in the evening of 3 December", at: "2026-12-04T02:00:00.000Z", computer: "America/Chicago", project: {}, day: "2026-12-03", stamp: "2026-12-03 2000" },
  { what: "an Auckland computer in the morning of 4 December", at: "2026-12-03T19:00:00.000Z", computer: "Pacific/Auckland", project: {}, day: "2026-12-04", stamp: "2026-12-04 0800" },
  { what: "a Chicago computer, the project set to Pacific/Auckland", at: "2026-12-04T02:00:00.000Z", computer: "America/Chicago", project: { timeZone: "Pacific/Auckland" }, day: "2026-12-04", stamp: "2026-12-04 1500" },
  { what: "a Chicago computer at the spring change", at: "2027-03-14T07:59:57.000Z", computer: "America/Chicago", project: {}, day: "2027-03-14", stamp: "2027-03-14 0159" },
] as const;

describe("FR-807: the day an instant means, in one place", () => {
  for (const c of DAY_CASES) {
    it(`${c.what} reads ${c.day}`, () => {
      expect(eventStamp(c.at, c.project, c.computer)).toBe(c.stamp);
      expect(eventStamp(new Date(c.at), c.project, c.computer)).toBe(c.stamp);
      expect(eventDay(c.at, c.project, c.computer)).toBe(c.day);
    });
  }

  it("a project zone that names no zone counts as unset (as timeZoneName reads it)", () => {
    expect(eventZone({ timeZone: "Mars/Olympus" }, "America/Chicago")).toBe("America/Chicago");
    expect(eventZone({ timeZone: "Etc/GMT+2" }, "America/Chicago")).toBe("America/Chicago");
    expect(eventZone({ timeZone: "" }, "America/Chicago")).toBe("America/Chicago");
    expect(eventDay("2026-12-04T02:00:00.000Z", { timeZone: "Mars/Olympus" }, "America/Chicago")).toBe("2026-12-03");
    expect(eventZone({ timeZone: "pacific/auckland" }, "America/Chicago")).toBe("Pacific/Auckland");
  });

  it("the stored instant stays UTC: only the text a person reads moves", () => {
    expect(dayIn(new Date("2026-12-04T02:00:00.000Z"), "UTC")).toBe("2026-12-04");
    expect(dayIn(new Date("2026-12-04T02:00:00.000Z"), "America/Chicago")).toBe("2026-12-03");
    // One formatter: naming's is this one.
    expect(fromNaming).toBe(formatModified);
  });
  it("review M2: a year below 1000 is written with four digits, as the base's UTC text was", () => {
    expect(formatModified(new Date("0999-01-01T00:00:00.000Z"), "UTC")).toBe("0999-01-01 0000");
    expect(eventDay("0999-01-01T00:00:00.000Z", {}, "UTC")).toBe("0999-01-01");
    expect(eventStamp("0042-06-30T12:34:00.000Z", {}, "UTC")).toBe("0042-06-30 1234");
  });
});
