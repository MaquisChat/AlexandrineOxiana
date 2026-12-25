/** The reviewed weekly-check browser rehearsal (Phase 2, stage 1, Task 6). */
import { checkChangeLine, SCHEDULED_CHECK_TEXT as t, type ScheduledCheckOutcome } from "../packages/shared/src/api/scheduled-checks.js";
import { APP_ORIGIN, expect, gotoWhenQuiet, libraryWithProject, OPEN_RULES, plantSchedule, test, type AppHarness, type FakeControl, type Page } from "./fixtures.js";

const LIBRARY = "Scheduled-check library";
const PROJECT = "Scheduled-check study";
const CHANNEL = "https://www.youtube.com/@scheduled.fake";
const video = (id: string, n: number) => ({
  id,
  caption: `Scheduled Channel video ${n}\n#fieldwork`,
  timestamp: 1_767_312_000 + n * 86_400,
  duration: 60,
});
const profile = (items: ReturnType<typeof video>[]) => ({
  platform: "youtube",
  handle: "scheduled.fake",
  displayName: "Scheduled Channel",
  bio: "Synthetic test channel. Nothing here is real.",
  links: [],
  avatar: "https://yt3.example/avatar.jpg",
  followers: 12,
  following: 0,
  items,
});
const INITIAL_PROFILE = profile([video("fakeSched01", 1)]);
const UPDATED_PROFILE = profile([video("fakeSched01", 1), video("fakeSched02", 2)]);

const libraryHeader = (page: Page) => page.locator("header").filter({ has: page.getByRole("heading", { level: 1, name: LIBRARY }) });

async function capturedPostIds(app: AppHarness, projectId: string): Promise<string[]> {
  const list = await app.api<{ items: Array<{ id: string }> }>("GET", `/projects/${projectId}/sources?limit=500`);
  expect(list.status).toBe(200);
  const records = await Promise.all(list.body.items.map(async ({ id }) => {
    const item = await app.api<{ source: { identifiers: Record<string, unknown> } }>("GET", `/projects/${projectId}/sources/${id}`);
    return item.body.source.identifiers.platformPostId;
  }));
  return records.filter((id): id is string => typeof id === "string").sort();
}

async function allowDownloader(page: Page): Promise<void> {
  await libraryHeader(page).getByRole("link", { name: "Governance and records" }).click();
  const methods = page.getByRole("region", { name: "Capture methods" });
  const downloader = methods.getByRole("checkbox", { name: /^Downloader/ });
  await downloader.click();
  const dialog = page.getByRole("dialog", { name: "Record a reason" });
  await dialog.getByRole("textbox", { name: "Reason" }).fill("Public synthetic channel videos");
  await dialog.getByRole("textbox", { name: "Approved by" }).fill("Dr Ana Souza");
  await dialog.getByRole("button", { name: "Record reason" }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
  await page.getByRole("link", { name: "Back to library" }).click();
  await expect(page.getByRole("heading", { level: 1, name: LIBRARY })).toBeVisible();
}

async function captureProfile(page: Page, projectId: string): Promise<void> {
  await page.getByRole("link", { name: "Capture from the web" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Capture" })).toBeVisible();
  await page.getByRole("textbox", { name: "Profile, channel or playlist link" }).fill(CHANNEL);
  await page.getByLabel(t.checkAgain).selectOption("weekly");
  await page.getByRole("button", { name: "Capture profile" }).click();
  await expect(page.getByRole("heading", { level: 3, name: 'Capture channel: "Scheduled Channel"' })).toBeVisible({ timeout: 60_000 });
  const response = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === `/projects/${projectId}/capture-profile`);
  await page.getByRole("button", { name: "Start", exact: true }).click();
  expect((await response).status()).toBe(200);
}

function dated(value: string, timeZone?: string): string {
  const date = new Date(value);
  const year = new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric" });
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    day: "numeric",
    month: "short",
    ...(year.format(date) !== year.format(Date.now()) && { year: "numeric" }),
  }).format(date);
}

test.describe("scheduled profile checks, Chromium rehearsal (Task 6)", () => {
  test.use({ fakeControl: true });

  test("a weekly check falls due, refuses an expired protocol, then pauses and is removed", async ({ page, app, browserName }) => {
    test.skip(browserName !== "chromium", "R289 b: this scenario proves the service's scheduler; it runs in Chromium only.");
    test.setTimeout(8 * 60_000);
    const fakes = app.fakes as FakeControl;
    const { projectId, libraryPath } = await libraryWithProject(app, page, {
      library: LIBRARY,
      project: PROJECT,
      governanceYaml: OPEN_RULES,
    });
    await fakes.setProfile(INITIAL_PROFILE);
    await allowDownloader(page);
    await captureProfile(page, projectId);
    await expect.poll(() => capturedPostIds(app, projectId), { timeout: 120_000 }).toEqual(["fakeSched01"]);
    await expect.poll(async () => (await app.api<{ runs: Array<{ state: string }> }>("GET", `/projects/${projectId}/downloads`)).body.runs[0]?.state, { timeout: 120_000 }).toBe("finished");

    const checksPath = `/projects/${projectId}/scheduled-checks`;
    const first = await app.api<{ checks: Array<{ id: string; every: "weekly"; nextDueAt?: string }>; timeZone?: string }>("GET", checksPath);
    expect(first.status).toBe(200);
    expect(first.body.checks).toHaveLength(1);
    const checkId = first.body.checks[0]!.id;
    const untilNext = Date.parse(first.body.checks[0]!.nextDueAt!) - Date.now();
    expect(untilNext).toBeGreaterThan(604_800_000 - 120_000);
    expect(untilNext).toBeLessThanOrEqual(604_800_000);
    const row = () => page.getByRole("table", { name: t.heading }).getByRole("row").filter({ hasText: "Scheduled Channel" });
    await expect(row()).toContainText(t.frequency.weekly);
    await expect(row()).toContainText(t.notChecked);
    expect(first.body.checks[0]!.nextDueAt).toBeTruthy();
    await expect(row()).toContainText(dated(first.body.checks[0]!.nextDueAt!, first.body.timeZone));

    const lastAttemptAt = new Date(Date.now() - 8 * 86_400_000).toISOString();
    await app.restart(async () => {
      await fakes.setProfile(UPDATED_PROFILE);
      plantSchedule(app, { library: libraryPath, projectId, url: CHANNEL, every: "weekly", lastAttemptAt });
    });
    await gotoWhenQuiet(page, `${APP_ORIGIN}/?project=${encodeURIComponent(projectId)}`);
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY })).toBeVisible();
    await libraryHeader(page).getByRole("link", { name: "Capture from the web" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Capture" })).toBeVisible();
    const captureQueue = page.getByRole("region", { name: "Capture queue" });
    await expect(captureQueue.getByText(t.queueStarted, { exact: true })).toBeVisible({ timeout: 210_000 });
    await expect.poll(() => capturedPostIds(app, projectId), { timeout: 120_000 }).toEqual(["fakeSched01", "fakeSched02"]);
    await expect.poll(async () => {
      const result = await app.api<{ checks: Array<{ lastOutcome?: { kind: string; runId?: string; created?: number } }> }>("GET", checksPath);
      const outcome = result.body.checks[0]?.lastOutcome;
      return outcome?.kind === "completed" && outcome.runId !== "e2e-seed" && outcome.created === 1;
    }).toBe(true);
    let current = await app.api<{ checks: Array<{ id: string; lastOutcome?: { kind: string; at: string; created?: number; removed?: number; back?: number; edited?: number; notSaved?: number } }>; timeZone?: string }>("GET", checksPath);
    expect(current.status).toBe(200);
    expect(current.body.checks[0]?.id).toBe(checkId);
    const outcome = current.body.checks[0]?.lastOutcome;
    if (outcome?.kind !== "completed") throw new Error(`Expected a completed scheduled check, got ${outcome?.kind ?? "no outcome"}`);
    expect(outcome.created).toBe(1);
    await expect(row()).toContainText(t.completed(dated(outcome.at, current.body.timeZone), checkChangeLine(outcome as Extract<ScheduledCheckOutcome, { kind: "completed" }>, "youtube")));

    // Use a date that has already passed in every time zone.
    const expiredDate = "2000-01-01";
    const rules = await app.api<{ yaml: string; sha256: string }>("GET", `/projects/${projectId}/governance`);
    expect(rules.status).toBe(200);
    const expiredYaml = `${rules.body.yaml}protocol:\n  expires: ${expiredDate}\n`;
    const changedRules = await app.api("PUT", `/projects/${projectId}/governance`, { yaml: expiredYaml, baseSha256: rules.body.sha256 });
    expect(changedRules.status).toBe(200);
    await row().getByRole("button", { name: new RegExp(`^${t.actions.checkNow}`) }).click();
    await expect.poll(async () => (await app.api<typeof current.body>("GET", checksPath)).body.checks[0]?.lastOutcome?.kind).toBe("refused");
    current = await app.api<typeof current.body>("GET", checksPath);
    const refusal = current.body.checks[0]?.lastOutcome;
    if (refusal?.kind !== "refused") throw new Error(`Expected a refused scheduled check, got ${refusal?.kind ?? "no outcome"}`);
    const reason = `Protocol expired on ${expiredDate}`;
    await expect(row()).toContainText(t.refused(dated(refusal.at, current.body.timeZone), reason));
    await page.getByRole("link", { name: "Back to library" }).click();
    await expect(page.getByText(t.failureWarning(PROJECT), { exact: true })).toBeVisible();

    await libraryHeader(page).getByRole("link", { name: "Capture from the web" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Capture" })).toBeVisible();
    await row().getByRole("button", { name: new RegExp(`^${t.actions.pause}`) }).click();
    await expect(row()).toContainText(t.paused);
    await page.getByRole("link", { name: "Back to library" }).click();
    await expect(page.getByText(t.failureWarning(PROJECT), { exact: true })).toHaveCount(0);
    await libraryHeader(page).getByRole("link", { name: "Capture from the web" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Capture" })).toBeVisible();
    await row().getByRole("button", { name: new RegExp(`^${t.actions.remove}`) }).click();
    await expect(page.getByText(t.removed, { exact: true })).toBeVisible();
    await expect(page.getByRole("table", { name: t.heading }).getByRole("row").filter({ hasText: "Scheduled Channel" })).toHaveCount(0);
  });
});
