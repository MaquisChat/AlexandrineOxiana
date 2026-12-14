import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { TranscriptListResponse, TranscriptResponse, TranscriptionJobResponse, TranscriptVersionSummary } from "../packages/shared/src/api/transcripts.js";
import { expect, libraryWithProject, test } from "./fixtures.js";

test.use({ fakeControl: true });
test.skip(({ browserName }) => browserName !== "chromium", "This synthetic lock and resume check runs in Chromium.");

// 90 seconds of silence, mono 16-bit PCM. Only the speech recogniser supplies words.
function silentWav() {
  const rate = 16000;
  const bytes = rate * 2 * 90;
  const wav = Buffer.alloc(44 + bytes);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + bytes, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(bytes, 40);
  return wav;
}

test("a transcription resumed on unlock shows its later cue automatically and keeps the earlier version", async ({ page, app }) => {
  const fakes = app.fakes;
  if (!fakes) throw new Error("This test needs fakeControl");
  const project = "Synthetic recordings";
  const passphrase = "Synthetic recording test passphrase";
  await fakes.installSpeechModel("tiny");
  const { projectId } = await libraryWithProject(app, page, { library: "Speech study", project, passphrase });
  const wav = join(app.root, "recording.wav");
  await writeFile(wav, silentWav());
  await page.getByRole("button", { name: "Attach files…" }).click();
  await page.getByRole("textbox", { name: "File paths, one per line" }).fill(wav);
  await page.getByRole("button", { name: "Attach", exact: true }).click();
  const source = page.getByRole("table", { name: "Sources" }).getByRole("button", { name: /recording/i });
  await source.click();
  await page.getByRole("link", { name: "Play the recording and transcribe it" }).click();
  await expect(page.getByRole("region", { name: "Recording" }).locator("audio")).toHaveJSProperty("duration", 90);

  const sources = `/projects/${projectId}/sources`;
  const { items } = (await app.api<{ items: { id: string }[] }>("GET", sources)).body;
  expect(items).toHaveLength(1);
  const base = `${sources}/${items[0]!.id}`;
  let transcribePosts = 0;
  page.on("request", request => {
    if (request.method() === "POST" && new URL(request.url()).pathname === `${base}/transcribe`) transcribePosts++;
  });
  const versions = async () => (await app.api<TranscriptListResponse>("GET", `${base}/transcripts`)).body.versions;
  const job = async () => (await app.api<TranscriptionJobResponse>("GET", `${base}/transcription`)).body.job;
  const model = page.getByRole("combobox", { name: "Speech model" });
  const start = page.getByRole("button", { name: "Re-transcribe" });
  const picker = page.getByRole("combobox", { name: "Version" });
  const segments = page.getByRole("list", { name: "Transcript segments" }).getByRole("listitem");
  const first = { start: 44, end: 48, text: "The first bell rings." };
  const later = { start: 71, end: 75, text: "The second bell rings." };
  const timings = ["00:00:44.000 --> 00:00:48.000", "00:01:11.000 --> 00:01:15.000"];

  // A run stores two assets. The viewer uses the WebVTT id and shows cue starts, not ends.
  async function savedRun(run: TranscriptVersionSummary[], cues: typeof first[]) {
    expect(run.map(v => v.format).sort()).toEqual(["json", "vtt"]);
    for (const v of run) {
      const read = await app.api<TranscriptResponse>("GET", `${base}/transcripts/${v.id}`);
      expect(read.status).toBe(200);
      expect(read.body).toMatchObject({ id: v.id, format: v.format, origin: "machine", segments: cues });
      // Either response can take its segments from the companion file. Check each file's own text.
      if (v.format === "json") {
        expect(JSON.parse(read.body.text)).toMatchObject(cues);
      } else {
        const blocks = read.body.text.replaceAll("\r\n", "\n").trimEnd().split("\n\n")
          .filter(block => !/^NOTE flags: [^\n]*$/.test(block));
        expect(blocks).toEqual(["WEBVTT", ...cues.map((cue, i) => `${timings[i]}\n${cue.text}`)]);
      }
    }
    return run.find(v => v.format === "vtt")!.id;
  }

  const v1 = await test.step("save the short version with tiny", async () => {
    await writeFile(join(app.root, "fake-control", "speech-48"), "");
    await model.selectOption("tiny");
    await start.click();
    await expect.poll(async () => (await versions()).length).toBe(2);
    const saved = await versions();
    const id = await savedRun(saved, [first]);
    await expect(picker).toHaveValue(id);
    await expect(segments.last()).toContainText(first.text);
    return { saved, id };
  });

  await writeFile(join(app.root, "fake-control", "speech-75"), "");
  await fakes.holdSpeech();
  const progress = page.getByRole("progressbar", { name: "Transcription in progress" });
  const running = async () => {
    await expect.poll(() => fakes.heldSpeech()).toBe(1);
    await expect(progress).toBeVisible();
    const current = await job();
    expect(current).toMatchObject({ status: "running", model: "tiny" });
    return current!.jobId;
  };
  const jobId = await test.step("lock during the second run, then open the viewer during its automatic restart", async () => {
    await model.selectOption("tiny");
    await start.click();
    const id = await running();
    await page.getByRole("link", { name: "Back to library" }).click();
    const line = page.getByText(/Transcribing recordings/);
    await expect(line).toBeVisible();
    await page.getByRole("button", { name: "Lock project" }).click();
    const locked = page.getByRole("region", { name: `${project} is locked` });
    await expect(locked).toBeVisible();
    await expect(line).toBeHidden();
    expect(fakes.heldSpeech()).toBe(0);
    await locked.getByLabel("Passphrase or recovery code").fill(passphrase);
    await locked.getByRole("button", { name: "Unlock" }).click();
    await expect.poll(() => fakes.heldSpeech()).toBe(1);
    await source.click();
    await page.getByRole("link", { name: "Open the transcript" }).click();
    expect(await running()).toBe(id);
    expect(await versions()).toEqual(v1.saved);
    await expect(picker).toHaveValue(v1.id);
    await expect(segments).toHaveCount(1);
    await expect(segments.last().getByText(first.text, { exact: true })).toBeVisible();
    return id;
  });

  await fakes.releaseSpeech();
  await expect.poll(job).toMatchObject({ jobId, status: "done" });
  const saved = await versions();
  expect(saved).toHaveLength(4);
  expect(saved).toEqual(expect.arrayContaining(v1.saved));
  const v2 = await savedRun(saved.filter(v => !v1.saved.some(old => old.id === v.id)), [first, later]);
  expect(v2).not.toBe(v1.id);
  await savedRun(v1.saved, [first]);
  await test.step("the viewer selects the new saved version without a manual switch", async () => {
    await expect(picker.getByRole("option")).toHaveCount(2);
    await expect(picker).toHaveValue(v2);
    await expect(segments).toHaveCount(2);
    await expect(segments.last().getByText(later.text, { exact: true })).toBeVisible();
    await expect(segments.last().getByRole("button", { name: "Play from 1:11" })).toBeVisible();
  });

  await test.step("choosing the absent medium model blocks another run and leaves both versions intact", async () => {
    await expect(start).toBeEnabled();
    expect(transcribePosts).toBe(2);
    await model.selectOption("medium");
    await expect(page.getByText(/The speech model “medium” is not installed on this computer\./)).toBeVisible();
    await expect(start).toBeDisabled();
    expect(await versions()).toEqual(saved);
    await picker.selectOption(v1.id);
    await expect(segments).toHaveCount(1);
    await expect(segments.last()).toContainText(first.text);
    await picker.selectOption(v2);
    await expect(segments.last()).toContainText(later.text);
    expect(transcribePosts).toBe(2);
  });
});
