import { afterEach, beforeEach, expect, it } from "vitest";
import { makeKit, makeProject, type Kit } from "../export/test-kit.js";
import { createRun, discardRun, setRunTitle } from "../lists/run-journal.js";
import { profileCandidates } from "../index.js";

let kit: Kit;
let projectId: string;
beforeEach(async () => {
  kit = await makeKit();
  projectId = (await makeProject(kit)).id;
});
afterEach(async () => kit.close());

const add = (id: string, url: string, options: Record<string, unknown> = {}, platform: "youtube" | "instagram" | "tiktok" = "youtube") =>
  createRun(kit.repo, projectId, id, { url, options, platform, title: id, startedBy: "desktop" });

it("the newest run per address, its title and options, until and maxItems left out; a discarded run is not offered", async () => {
  const channel = "https://www.youtube.com/@channel";
  await add("old", channel, { transcribe: true });
  const options = { since: "2026-04-05", contentTypes: ["videos"], quality: "audio", metadataOnly: true, includeComments: true, cookiesFromBrowser: "firefox", transcribe: false, transcribeModel: "small" };
  const latest = await add("latest", channel + "?utm_source=lab", { ...options, until: "2026-06-06", maxItems: 8, legalBasis: "old basis", heldSecret: true, unknown: { data: 1 } });
  await setRunTitle(kit.repo, projectId, "latest", "Current channel title");
  await setRunTitle(kit.repo, projectId, "old", "Older run updated later");
  await add("discard", channel);
  await discardRun(kit.repo, projectId, "discard");
  expect(await profileCandidates(kit.repo, projectId)).toEqual([
    { url: channel, platform: "youtube", title: "Current channel title", options, lastCapturedAt: latest.record.createdAt },
  ]);
});

it("uses only supported profiles and playlists in this project's journal, newest first", async () => {
  const urls = ["https://www.youtube.com/playlist?list=abc", "https://www.instagram.com/researcher/", "https://www.tiktok.com/@researcher"];
  const other = await makeProject(kit);
  await createRun(kit.repo, other.id, "other", { url: "https://www.youtube.com/@elsewhere", platform: "youtube", title: "Other project", options: {}, startedBy: "desktop" });
  await add("playlist", urls[0]!);
  await add("instagram", urls[1]!, {}, "instagram");
  await add("tiktok", urls[2]!, {}, "tiktok");
  await add("unrelated", "https://other.example/@researcher");
  await add("post", "https://www.instagram.com/p/abc/", {}, "instagram");
  expect((await profileCandidates(kit.repo, projectId)).map((p) => [p.url, p.platform])).toEqual([[urls[2], "tiktok"], [urls[1], "instagram"], [urls[0], "youtube"]]);
});

it("leaves out a run with unrepeatable options without losing another profile's check or using an older run", async () => {
  await add("old", "https://www.youtube.com/@unrepeatable");
  await add("future", "https://www.youtube.com/@unrepeatable", { quality: "future-quality" });
  await add("other", "https://www.youtube.com/@other");
  expect((await profileCandidates(kit.repo, projectId)).map((p) => p.title)).toEqual(["other"]);
});
