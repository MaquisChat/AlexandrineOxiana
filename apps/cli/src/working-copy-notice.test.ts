/**
 * Decision 38 (b), task 1, on the command line: `transcribe`, `capture` and `capture-profile` say once, before the work begins, that the app
 * keeps an unencrypted copy in a private folder of this computer, for an encrypted project only. It is a progress line
 * (standard error), so `--json` output stays clean. The media worker is the stand-in that answers transcriptions and the listing of a channel; each
 * command has a temporary place of its own, where it leaves no working copy behind.
 */
import { spawn } from "node:child_process";
import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { OPEN_GOV, PASS, addSource, makeKit, makeProject, scratchFile, type Kit } from "../../../packages/library/src/export/test-kit.js";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const NOTICE = "While this job runs, the app keeps a temporary, unencrypted copy in a private folder on this computer. It removes the copy when the job ends or you lock the project.";
const LINK = "https://www.youtube.com/watch?v=aoTest00001";
const CHANNEL = "https://www.youtube.com/@aotest";

let kit: Kit;
let env: NodeJS.ProcessEnv;
const recording: Record<string, string> = {};

beforeAll(async () => {
  kit = await makeKit("ao-cli-copies-");
  for (const [name, encrypted] of [["Sealed", true], ["Plain", false]] as const) {
    const project = await makeProject(kit, OPEN_GOV, encrypted, name);
    const sf = await addSource(kit, project, { type: "interview", title: "Interview", files: [{ path: await scratchFile(kit, `${name}.mp3`, "synthetic sound"), role: "original", handling: "copy" }] });
    recording[name] = sf.source.id;
  }
  await kit.lib.close();
  const temporary = join(kit.tmp, "temporary");
  await mkdir(temporary, { mode: 0o700 });
  env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("AO_") && !k.startsWith("FAKE_") && k !== "INIT_CWD"));
  Object.assign(env, {
    TMPDIR: temporary,
    AO_CONFIG_DIR: join(kit.tmp, "cli-config"),
    AO_TOOLS_DIR: join(kit.tmp, "tools"),
    AO_WORKER_BIN: join(REPO_ROOT, "apps/cli/tests/stub-transcribe-worker.mjs"),
    AO_PASSPHRASE: PASS,
  });
});
afterAll(() => kit.close());

/** Runs the command (from source, through tsx) on the library. */
function ao(...args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const child = spawn(process.execPath, ["--import", "tsx", join(REPO_ROOT, "apps/cli/src/index.ts"), "--library", kit.lib.root, ...args], { cwd: REPO_ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  const text = { stdout: "", stderr: "" };
  child.stdout.on("data", (d: Buffer) => (text.stdout += d.toString("utf8")));
  child.stderr.on("data", (d: Buffer) => (text.stderr += d.toString("utf8")));
  return new Promise((resolve) => child.on("close", (code) => resolve({ code, ...text })));
}
const lines = (text: string) => text.split("\n").filter(Boolean);
/** The app's private folders in the commands' temporary place. */
const left = async () => (await readdir(env.TMPDIR!)).filter((n) => n.startsWith("ao-copies-"));

it("transcribe: once for an encrypted project, before the transcription; the output for programs has none of it", async () => {
  const r = await ao("transcribe", recording.Sealed!, "--project", "Sealed");
  expect(r.code, r.stderr).toBe(0);
  expect(lines(r.stderr)).toEqual(["Transcribing (this can take a while)...", NOTICE]);
  expect(r.stdout).toMatch(/^transcribed {2}/);
  expect(await left()).toEqual([]);

  const j = await ao("--json", "transcribe", recording.Sealed!, "--project", "Sealed");
  expect(j.code, j.stderr).toBe(0);
  expect(JSON.parse(j.stdout)).toMatchObject({ flaggedSegments: 1 });
  expect(j.stdout).not.toContain("unencrypted copy");
  expect(lines(j.stderr).filter((l) => l === NOTICE)).toHaveLength(1);
});

it("capture: once for an encrypted project, before the first link", async () => {
  const r = await ao("--json", "capture", LINK, "https://www.youtube.com/watch?v=aoTest00002", "--project", "Sealed", "--no-transcribe");
  // The stand-in worker downloads nothing: both links fail.
  expect(lines(r.stderr)).toEqual([NOTICE, "[1/2] failed", "[2/2] failed"]);
  expect(JSON.parse(r.stdout).items).toHaveLength(2);
  expect(await left()).toEqual([]);
});

it("capture-profile: once for an encrypted project, before the first video; the output for programs has none of it", async () => {
  // The stand-in worker lists two videos and downloads neither.
  const videos = ["Captured 1 of 2 posts", "Captured 2 of 2 posts"];
  const r = await ao("capture-profile", CHANNEL, "--project", "Sealed");
  expect(lines(r.stderr)).toEqual([NOTICE, ...videos]);
  expect(r.stdout).not.toContain("unencrypted copy");
  expect(await left()).toEqual([]);

  const j = await ao("--json", "capture-profile", CHANNEL, "--project", "Sealed");
  expect(lines(j.stderr)).toEqual([NOTICE, ...videos]);
  expect(JSON.parse(j.stdout).items).toHaveLength(2);
  expect(j.stdout).not.toContain("unencrypted copy");
  expect(await left()).toEqual([]);
});

it("none of them says it of a project that is not encrypted", async () => {
  const t = await ao("transcribe", recording.Plain!, "--project", "Plain");
  expect(t.code, t.stderr).toBe(0);
  expect(lines(t.stderr)).toEqual(["Transcribing (this can take a while)..."]);
  const c = await ao("capture", LINK, "--project", "Plain", "--no-transcribe");
  expect(lines(c.stderr)).toEqual(["[1/1] failed"]);
  const p = await ao("capture-profile", CHANNEL, "--project", "Plain");
  expect(lines(p.stderr)).toEqual(["Captured 1 of 2 posts", "Captured 2 of 2 posts"]);
});
