import type { DownloadRunListResponse } from "../packages/shared/src/api/background.js";
import type { CaptureStartedResponse } from "../packages/shared/src/api/capture.js";
import { COMMENTS_TEXT as t } from "../packages/shared/src/api/sources.js";
import { expect, libraryWithProject, test } from "./fixtures.js";

const RULES = `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: true
encryption:
  atRest: required
processing:
  metadata_lookup: []
captureMethods: [downloader]
consent:
  requireLegalBasis: true
  defaultLegalBasis:
    social-media: Public task for synthetic channel research
`;

const FIRST = "Estuary survey at low tide";
const SECOND = "Estuary survey at high tide";

test.use({ fakeControl: true });

test("saved comments start closed and show numbered authors for the selected video", async ({ page, app, browserName }) => {
  test.skip(browserName !== "chromium", "This rehearsal runs in Chromium");
  const { projectId } = await libraryWithProject(app, page, {
    library: "Saved comments library",
    project: "Estuary research",
    governanceYaml: RULES,
    passphrase: "Synthetic project passphrase",
  });
  const fakes = app.fakes!;
  await fakes.setProfile({
    platform: "youtube",
    handle: "saved.comments.fake",
    displayName: "Estuary Survey",
    items: [
      { id: "fakeCmmt002", caption: SECOND, timestamp: 1_767_398_400, duration: 60 },
      { id: "fakeCmmt001", caption: FIRST, timestamp: 1_767_312_000, duration: 60 },
    ],
  });
  const capture = await app.api<CaptureStartedResponse>("POST", `/projects/${projectId}/capture-profile`, {
    url: "https://www.youtube.com/@saved.comments.fake",
    options: { includeComments: true, transcribe: false, contentTypes: ["videos"] },
  });
  expect(capture.status, JSON.stringify(capture.body)).toBe(200);
  await expect.poll(async () => {
    const result = await app.api<DownloadRunListResponse>("GET", `/projects/${projectId}/downloads`);
    return result.body.runs?.find((run) => run.runId === capture.body.queueId);
  }, { timeout: 60_000 }).toMatchObject({ state: "finished", done: 2, failed: 0 });
  expect(fakes.runs("yt-dlp").filter((args) => args.includes("--write-comments"))).toHaveLength(2);

  await page.reload();
  const sources = page.getByRole("table", { name: "Sources" });
  const details = page.getByRole("region", { name: "Source details" });
  const comments = details.getByRole("region", { name: t.heading, exact: true });
  const show = comments.getByRole("button", { name: t.show, exact: true });
  const hide = comments.getByRole("button", { name: t.hide, exact: true });
  const firstComment = details.getByText("Lovely!", { exact: true });
  const secondComment = details.getByText("Where is this?", { exact: true });

  await test.step("the captured video's saved comments start closed", async () => {
    await sources.getByRole("button", { name: FIRST, exact: true }).click();
    await expect(details.getByRole("heading", { name: FIRST, exact: true })).toBeVisible();
    await expect(comments.getByRole("heading", { name: t.heading, exact: true })).toBeVisible();
    await expect(show).toBeVisible();
    await expect(firstComment).toHaveCount(0);
    await expect(secondComment).toHaveCount(0);
  });

  await test.step("show reveals the saved words and the policy's numbered authors", async () => {
    await show.click();
    await expect(hide).toBeVisible();
    await expect(comments.getByText(t.count(2, 0), { exact: true })).toBeVisible();
    await expect(comments.getByText(t.pseudonymized, { exact: true })).toBeVisible();
    await expect(comments.getByText(t.commenter(1), { exact: true })).toBeVisible();
    await expect(comments.getByText(t.commenter(2), { exact: true })).toBeVisible();
    await expect(firstComment).toBeVisible();
    await expect(secondComment).toBeVisible();
    await expect(details.getByText(/commenter_one|commenter_two/)).toHaveCount(0);
  });

  await test.step("hiding and opening another video both leave the comments closed", async () => {
    await hide.click();
    await expect(show).toBeVisible();
    await expect(firstComment).toHaveCount(0);
    await expect(secondComment).toHaveCount(0);

    await show.click();
    await expect(firstComment).toBeVisible();
    await sources.getByRole("button", { name: SECOND, exact: true }).click();
    await expect(details.getByRole("heading", { name: SECOND, exact: true })).toBeVisible();
    await expect(show).toBeVisible();
    await expect(firstComment).toHaveCount(0);
    await expect(secondComment).toHaveCount(0);
  });

  await test.step("a saved comment finds both videos and the title narrows the hits to one open thread", async () => {
    const search = page.getByRole("searchbox", { name: "Search sources" });
    await search.fill("Lovely");
    await expect(sources.getByText(t.hit, { exact: true })).toHaveCount(2);
    await search.fill("Lovely low");
    await expect(sources.getByRole("button", { name: SECOND, exact: true })).toHaveCount(0);
    const row = sources.getByRole("row").filter({ hasText: FIRST });
    await expect(row.getByText(t.hit, { exact: true })).toBeVisible();
    await row.getByRole("button", { name: FIRST, exact: true }).click();
    await expect(details.getByRole("heading", { name: FIRST, exact: true })).toBeVisible();
    await expect(hide).toBeVisible();
    await expect(firstComment).toBeVisible();
    await expect(comments.getByText(t.commenter(1), { exact: true })).toBeVisible();
  });
});
