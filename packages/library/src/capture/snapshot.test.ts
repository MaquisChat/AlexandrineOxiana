/** The draft of a source from the video downloader's details (FR-1030): dates and creators that YouTube gives in several fields. */
import { verifyDraft } from "@ao/core";
import { describe, expect, it } from "vitest";
import { classifyUrl } from "./platforms.js";
import { buildDraft, stripSnapshot, verificationSnapshot } from "./snapshot.js";

const read = (more: Record<string, unknown>) => {
  const url = "https://www.youtube.com/watch?v=aoTest00009";
  const c = classifyUrl(url);
  const stored = stripSnapshot({ id: "aoTest00009", title: "A synthetic premiere", channel: "Fake Channel", uploader_id: "@fake_channel", webpage_url: url, timestamp: 1772380800, upload_date: "20260301", ...more });
  const snap = verificationSnapshot(stored, c, "yt-dlp");
  const { draft, evidence } = buildDraft(snap, stored, c, "yt-dlp", "2026-12-25T06:00:00.000Z");
  return { stored, draft, report: verifyDraft(draft, evidence, { platformSnapshot: snap }) };
};

describe("a YouTube video's day", () => {
  it.each(["not_live", "was_live"])("a premiere or a past stream (%s) has the day it was shown; the day it was put in stays in the details", (live_status) => {
    const { stored, draft, report } = read({ live_status, release_timestamp: 1772726400, release_date: "20260305" });
    expect(draft.issued).toBe("2026-03-05");
    expect(report.fields["/issued"]!.status).toBe("verified");
    expect(stored).toMatchObject({ timestamp: 1772380800, upload_date: "20260301", release_date: "20260305" });
  });

  it("any other video has the day it was put in, also a song with the day of its release", () => {
    expect(read({ live_status: "not_live", release_date: "20020513" }).draft.issued).toBe("2026-03-01");
  });
});

describe("a YouTube video's creators", () => {
  it("of several channels together are all of them, the video's own first", () => {
    const { draft, report } = read({ creators: ["Fake Channel", "Second Channel", "Third Channel"] });
    expect(draft.creators).toEqual([
      { literal: "Fake Channel", role: "channel", handle: "@fake_channel" }, { literal: "Second Channel", role: "channel" }, { literal: "Third Channel", role: "channel" },
    ]);
    expect(report.overall).not.toBe("needs-review");
  });

  it.each([[["A Singer", "A Player"]], [["Fake Channel"]], [[]], ["Fake Channel"], [null]])("are the channel alone when the list is another's, or holds no other (%j)", (creators) => {
    expect(read({ creators }).draft.creators).toEqual([{ literal: "Fake Channel", role: "channel", handle: "@fake_channel" }]);
  });
});

describe("one Instagram story from the video tool", () => {
  const idOf = (id: string, number = "3100000000000000001") => {
    const url = `https://www.instagram.com/stories/fake.photographer/${number}/`;
    const c = classifyUrl(url);
    const raw = { id, webpage_url: url, timestamp: 1604916000 };
    const snap = verificationSnapshot(raw, c, "yt-dlp");
    const { draft, evidence } = buildDraft(snap, raw, c, "yt-dlp", "2026-12-25T06:00:00.000Z");
    return [draft.identifiers.platformPostId, verifyDraft(draft, evidence, { platformSnapshot: snap }).fields["/identifiers/platformPostId"]!.status];
  };
  it("has the number of its address, which the tool gives in letters; another story than asked for is marked for review", () => {
    expect(idOf("CsFaZNTtgAB")).toEqual(["3100000000000000001", "verified"]);
    expect(idOf("CsFaZNTtgAC")).toEqual(["CsFaZNTtgAC", "conflict"]);
    // The last two signs of Instagram's letters.
    expect(idOf("CsFaZNTtgA-", "3100000000000000062")).toEqual(["3100000000000000062", "verified"]);
    expect(idOf("CsFaZNTtgA_", "3100000000000000063")).toEqual(["3100000000000000063", "verified"]);
  });
});
