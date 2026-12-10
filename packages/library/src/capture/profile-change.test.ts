import { expect, it, onTestFinished, vi } from "vitest";
import { addSource, makeKit, makeProject, OPEN_GOV, PASS, scratchFile } from "../export/test-kit.js";
import { profileFieldsChanged, ProjectLockedError } from "../index.js";
import * as io from "../repo/io.js";
import * as assets from "../source-actions.js";
import { profileSnapshot, type ProfileMeta } from "./profile-snapshot.js";

async function setup(encrypted = false) {
  const kit = await makeKit("ao-profile-change-");
  onTestFinished(() => kit.close());
  const project = await makeProject(kit, OPEN_GOV, encrypted);
  const projectId = project.id;
  const { source: { id: sourceId } } = await addSource(kit, project, { title: "Profile", type: "social-post" });
  return {
    repo: kit.repo, projectId, sourceId,
    read: () => profileFieldsChanged(kit.repo, projectId, sourceId),
    lock: () => kit.repo.lockProject(projectId),
    unlock: () => kit.repo.unlockProject(projectId, PASS),
    async snapshot(capturedAt: string, profile: Partial<ProfileMeta> | string) {
      const json = typeof profile === "string" ? profile : JSON.stringify(profileSnapshot("youtube", { links: [], ...profile }, capturedAt, []));
      const fromPath = await scratchFile(kit, "profile-snapshot.json", json);
      await kit.repo.addDerivedAsset(projectId, sourceId, {
        fromPath,
        kind: "profile-snapshot",
        tool: "platform",
        ext: "json",
        metadata: { capturedAt },
        derivation: { parents: [], operation: "profile-snapshot", provider: "platform", ranAt: "youtube", params: { tool: "yt-dlp" }, at: capturedAt, triggeredBy: "capture" },
      });
    },
  };
}

const first = "2026-12-01T09:00:00.000Z";
const second = "2026-12-02T09:00:00Z";
const third = "2026-12-02T09:00:00.001Z";
const site = "https://example.com/";
const otherSite = "https://example.org/";

it("compares the two newest capture times and returns only the changed bio and links", async () => {
  const p = await setup();
  await p.snapshot(third, { displayName: "Current", bio: "New summary", links: [site, otherSite] });
  await p.snapshot(first, { displayName: "Older", bio: "New summary", links: [site, otherSite] });
  await p.snapshot(second, { displayName: "Current", bio: "Previous summary", links: [site] });
  expect(await p.read()).toEqual({ bio: true, links: true });
});

it("returns no change for a first snapshot, reordered or repeated links, or other platform fields", async () => {
  const p = await setup();
  expect(await p.read()).toEqual({});
  await p.snapshot(first, { links: [site, otherSite], followers: 1, following: 2, posts: 3, verified: false, avatar: site });
  expect(await p.read()).toEqual({});
  await p.snapshot(second, { links: [otherSite, otherSite, site], followers: 100, following: 20, posts: 30, verified: true, avatar: otherSite });
  expect(await p.read()).toEqual({});
});

it("reports a display-name change from sealed snapshots and rejects a locked project", async () => {
  const p = await setup(true);
  await p.snapshot(first, { displayName: "Earlier name" });
  await p.snapshot(second, { displayName: "Current name" });
  expect(await p.read()).toEqual({ name: true });
  await p.lock();
  await expect(p.read()).rejects.toBeInstanceOf(ProjectLockedError);
});

it("rejects an unreadable snapshot without putting its text in the error", async () => {
  const p = await setup();
  await p.snapshot(first, { bio: "Previous summary" });
  await p.snapshot(second, "private profile content");
  await expect(p.read()).rejects.toThrow("Invalid profile snapshot");
});

it("a lock followed by an unlock during the first asset read prevents the second asset read", async () => {
  const p = await setup(true);
  await p.snapshot(first, { bio: "First" });
  await p.snapshot(second, { bio: "Second" });
  let enter!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => { enter = resolve; });
  const stalled = new Promise<void>((resolve) => { release = resolve; });
  const read = vi.spyOn(assets, "readAssetText").mockImplementationOnce(async () => {
    enter();
    await stalled;
    return JSON.stringify({ bio: "Second" });
  });
  onTestFinished(() => read.mockRestore());
  const comparing = expect(p.read()).rejects.toBeInstanceOf(ProjectLockedError);
  await started;
  await p.lock();
  await p.unlock();
  release();
  await comparing;
  expect(read).toHaveBeenCalledTimes(1);
});

it("an aborted asset read does not open the file after its source metadata arrives", async () => {
  const p = await setup();
  await p.snapshot(first, {});
  const source = await p.repo.getSource(p.projectId, p.sourceId);
  const asset = source.assets.find((a) => a.kind === "profile-snapshot")!;
  let release!: () => void;
  vi.spyOn(p.repo, "getSource").mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve(source); }));
  const read = vi.spyOn(io, "readMaybe");
  onTestFinished(() => { vi.restoreAllMocks(); });
  const stop = new AbortController();
  const result = assets.readAssetText(p.repo, p.projectId, p.sourceId, asset.id, stop.signal);
  stop.abort(new ProjectLockedError(p.projectId));
  release();
  await expect(result).rejects.toBeInstanceOf(ProjectLockedError);
  expect(read).not.toHaveBeenCalled();
});
