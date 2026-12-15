import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ToolJobResponse, ToolsResponse } from "../packages/shared/src/api/tools.js";
import type { TranscriptListResponse, TranscriptResponse, TranscriptionJobResponse } from "../packages/shared/src/api/transcripts.js";
import { expect, libraryWithProject, test, type AppHarness, type Page } from "./fixtures.js";
import { silentWav } from "./silent-wav.js";

test.use({ fakeControl: true });
test.skip(({ browserName }) => browserName !== "chromium", "This synthetic catalogue check runs in Chromium.");

async function recording(app: AppHarness, page: Page) {
  if (!app.fakes) throw new Error("This test needs fakeControl");
  const { projectId } = await libraryWithProject(app, page, { library: "Recordings", project: "Markets" });
  // Match the fake recogniser's 20 seconds with mono 16-bit PCM silence.
  const wav = join(app.root, "market.wav");
  await writeFile(wav, silentWav(20));
  await page.getByRole("button", { name: "Attach files…" }).click();
  await page.getByRole("textbox", { name: "File paths, one per line" }).fill(wav);
  await page.getByRole("button", { name: "Attach", exact: true }).click();
  const source = page.getByRole("table", { name: "Sources" }).getByRole("button", { name: /market/i });
  await source.click();
  const sources = `/projects/${projectId}/sources`;
  const { items } = (await app.api<{ items: { id: string }[] }>("GET", sources)).body;
  expect(items).toHaveLength(1);
  const base = `${sources}/${items[0]!.id}`;
  const medium = async () => (await app.api<ToolsResponse>("GET", "/tools")).body.tools.find(t => t.id === "speech-medium");
  const job = async () => (await app.api<TranscriptionJobResponse>("GET", `${base}/transcription`)).body.job;
  const model = page.getByRole("combobox", { name: "Speech model" });
  const start = page.getByRole("button", { name: "Re-transcribe" });
  const open = page.getByRole("link", { name: "Play the recording and transcribe it" });
  const transcribe = `${app.baseUrl}${base}/transcribe`;
  const posts: unknown[] = [];
  page.on("request", request => {
    if (request.method() === "POST" && request.url() === transcribe) posts.push(request.postDataJSON());
  });
  async function removeMedium() {
    const removal = await app.api<ToolJobResponse>("POST", "/tools/speech-medium/remove");
    expect(removal.status).toBe(202);
    await expect.poll(medium).toMatchObject({ installed: false, job: { jobId: removal.body.job.jobId, status: "done" } });
  }
  async function disabled() {
    await expect(model).toHaveValue("medium");
    await expect(model.getByRole("option", { selected: true })).toHaveText("medium (not installed)");
    await expect(start).toBeDisabled();
  }
  async function blocked() {
    await disabled();
    await expect(page.getByText(/The speech model “medium” is not installed on this computer\./)).toBeVisible();
  }
  return { fakes: app.fakes, source, base, medium, job, model, start, open, transcribe, posts, removeMedium, disabled, blocked };
}

test("removing medium disables the open viewer without a transcription request", async ({ page, app }) => {
  const { fakes, open, model, start, removeMedium, blocked, posts, job } = await recording(app, page);
  await fakes.installSpeechModel("medium");
  const stream = page.waitForResponse(r => r.request().method() === "GET" && r.url() === `${app.baseUrl}/events` && r.ok());
  await open.click();
  await stream;
  await expect(model.getByRole("option", { selected: true })).toHaveText("medium");
  await expect(start).toBeEnabled();
  await removeMedium();
  await blocked();
  expect(posts).toEqual([]);
  expect(await job()).toBeNull();
});

test("missing medium blocks the first start and removing it later leaves the saved transcript intact", async ({ page, app }) => {
  const { fakes, source, base, medium, job, model, start, open, transcribe, posts, removeMedium, disabled, blocked } = await recording(app, page);
  const alert = page.getByRole("alert").filter({ hasText: /speech model “medium” is not installed/ });
  async function submit() {
    const answer = page.waitForResponse(r => r.request().method() === "POST" && r.url() === transcribe);
    await start.click();
    return answer;
  }
  async function saved() {
    const { versions } = (await app.api<TranscriptListResponse>("GET", `${base}/transcripts`)).body;
    expect(versions.map(v => v.format).sort()).toEqual(["json", "vtt"]);
    return Promise.all(versions.map(async v => {
      const read = await app.api<TranscriptResponse>("GET", `${base}/transcripts/${v.id}`);
      expect(read.status).toBe(200);
      expect(read.body.text).toContain("Welcome to the market in Kumasi.");
      return read.body;
    }));
  }

  await open.click();
  await expect(page.getByRole("region", { name: "Recording" }).locator("audio")).toHaveJSProperty("duration", 20);
  expect(await medium()).toMatchObject({ installed: false });
  await blocked();
  expect(await job()).toBeNull();
  expect(posts).toEqual([]);

  await page.getByRole("link", { name: "Back to library" }).click();
  await fakes.installSpeechModel("medium");
  expect(await medium()).toMatchObject({ installed: true, usable: true, managed: true });
  await source.click();
  await open.click();
  await expect(model).toHaveValue("medium");
  await expect(model.getByRole("option", { selected: true })).toHaveText("medium");
  const accepted = await submit();
  expect(accepted.status()).toBe(202);
  const { job: started } = await accepted.json() as TranscriptionJobResponse;
  await expect.poll(job).toMatchObject({ jobId: started!.jobId, status: "done", model: "medium" });
  const completed = await job();
  const original = await saved();
  const cue = page.getByText("Welcome to the market in Kumasi.", { exact: true });
  await expect(cue).toBeVisible();
  expect(posts).toEqual([{ model: "medium" }]);

  // Remove only the synthetic model in flight, then let the real service answer the original POST.
  await page.route(transcribe, async route => {
    if (route.request().method() !== "POST") return route.fallback();
    await removeMedium();
    await route.fallback();
  }, { times: 1 });
  const reply = await submit();
  expect(reply.status()).toBe(409);
  expect(await reply.json()).toMatchObject({ error: { code: "TOOL_NOT_INSTALLED", reason: "speech-medium" } });
  await disabled();
  await expect(alert).toBeVisible();
  await expect(alert).toContainText("so nothing was transcribed with it.");
  await expect(alert.getByRole("link", { name: /Optional tools/ })).toHaveAttribute("href", "/settings/tools?tool=speech-medium");
  await expect(cue).toBeVisible();
  expect(await job()).toEqual(completed);
  expect(await saved()).toEqual(original);

  await page.getByRole("link", { name: "Back to library" }).click();
  await source.click();
  await page.getByRole("link", { name: "Open the transcript" }).click();
  await blocked();
  await expect(cue).toBeVisible();
  await expect(alert).toHaveCount(0);
  expect(posts).toEqual([{ model: "medium" }, { model: "medium" }]);
});
