import { describe, expect, it } from "vitest";
import { checkChangeLine, PROFILE_CHECK_EVERY, SCHEDULED_CHECK_FAILED_WARNING, SCHEDULED_CHECK_TEXT as text, type ScheduledCheckOutcome } from "./scheduled-checks.js";

const date = "7 Dec";
const reason = "<external reason>";

describe("scheduled check copy", () => {
  it.each(PROFILE_CHECK_EVERY)("uses the %s interval and next date in both confirmations", (every) => {
    const confirmation = text.scheduled(every, date);
    expect(confirmation).toContain(text.frequency[every].toLowerCase());
    expect(confirmation.endsWith(`${date}.`)).toBe(true);
    expect(text.captureScheduled(every, date).endsWith(` ${confirmation}`)).toBe(true);
  });

  it("includes the supplied reason in each failure message", () => {
    expect(text.captureScheduleFailed(reason)).toContain(`: ${reason} `);
    expect(text.refused(date, reason)).toMatch(/^7 Dec — [^:]+: <external reason>$/u);
    expect(text.failed(date, reason)).toMatch(/^7 Dec — [^:]+: <external reason>$/u);
    expect(text.refused(date, reason)).not.toBe(text.failed(date, reason));
  });

  it("uses the supplied date for interrupted checks and keeps candidate titles intact", () => {
    expect(text.unfinished(date).startsWith(`${date} — `)).toBe(true);
    expect(text.stopped(date).startsWith(`${date} — `)).toBe(true);
    expect(text.unfinished(date)).not.toBe(text.stopped(date));
    expect(text.candidate("YouTube", "<external title>")).toBe("YouTube · <external title>");
  });
});

const completed: Extract<ScheduledCheckOutcome, { kind: "completed" }> = {
  kind: "completed",
  at: "2026-12-07T09:00:00.000Z",
  runId: "run",
  created: 0,
  removed: 0,
  back: 0,
  edited: 0,
  notSaved: 0,
};

describe("scheduled check results", () => {
  it("reports the change line in order, and uses the empty result when every count is zero", () => {
    expect(checkChangeLine({ ...completed, created: 3, removed: 1, profile: { bio: true } }, "youtube")).toBe("3 new videos, 1 removed, bio changed");
    expect(checkChangeLine(completed, "youtube")).toBe("nothing new");
  });

  it("selects the platform noun and singular or plural forms", () => {
    expect(checkChangeLine({ ...completed, created: 1, edited: 1 }, "youtube")).toBe("1 new video, 1 caption edited");
    expect(checkChangeLine({ ...completed, created: 1 }, "instagram")).toBe("1 new post");
    expect(checkChangeLine({ ...completed, created: 2, back: 1, edited: 2, notSaved: 1, profile: { name: true, links: true } }, "tiktok"))
      .toBe("2 new posts, 1 back on the platform, 2 captions edited, 1 not saved, name changed, links changed");
  });

  it("includes the completed change line and substitutes the warning's project name", () => {
    const line = checkChangeLine(completed, "youtube");
    expect(text.completed(date, line)).toBe(`${date} — ${line}`);
    expect(SCHEDULED_CHECK_FAILED_WARNING).toBe("scheduled-check-failed");
    expect(text.failureWarning("<Project's name>")).toContain("<Project's name>");
    expect(text.failureWarning("<Project's name>")).toContain(`“${text.heading}”`);
  });
});
