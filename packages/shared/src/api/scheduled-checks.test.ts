import { describe, expect, it } from "vitest";
import { PROFILE_CHECK_EVERY, SCHEDULED_CHECK_TEXT as text } from "./scheduled-checks.js";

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
