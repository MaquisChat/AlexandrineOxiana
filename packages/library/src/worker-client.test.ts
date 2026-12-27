import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { AuditEvent } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KeyRing } from "./crypto/keys.js";
import type { Deps } from "./deps.js";
import { openIndex, type IndexDb } from "./index/db.js";
import { createLibrary, type Library } from "./library.js";
import { PolicyDeniedError, ProjectLockedError, type Repo } from "./repo/index.js";
import { decryptBytes, encryptBytes } from "./repo/io.js";
import { projectDataKey } from "./repo/repo.js";
import { openTestRepo } from "./repo/testing.js";
import { randomUUID } from "node:crypto";
import { journalPath, type JobRecord } from "./job-journal.js";
import { JobInterruptedError, WorkerJobError, WorkerUnavailableError, WorkerClient, startWorker, type WorkerHandle, type WorkerJob } from "./worker-client.js";
import { stubWorker as sharedStubWorker } from "./worker-testing.js";
import { ownTempPlace, type OwnTempPlace } from "./working-copies-testing.js";

const FAST = 2 ** 10;
const TOKEN = "stub-token-0123456789";
const OPEN_GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
`;
const NO_TRANSCRIPTION_GOV = `${OPEN_GOV}processing:
  transcription: []
`;

let tmp: string;
/** A folder inside the library for the jobs' inputs and outputs. */
let files: string;
let lib: Library;
let ring: KeyRing;
let repo: Repo;
let db: IndexDb;
const closers: Array<() => Promise<void> | void> = [];

function deps(): Deps {
  return {
    clock: () => new Date(),
    deviceId: "dev-A",
    hostname: "host-A",
    pid: process.pid,
    isPidAlive: () => true,
    appConfigDir: join(tmp, "config"),
    settleMs: 0,
    setInterval: () => ({}),
    clearInterval: () => {},
  };
}

/** In-process stand-in for the Python worker's HTTP API (shared with other suites: worker-testing.ts). */
const stubWorker = (onSubmit: Parameters<typeof sharedStubWorker>[0], opts: Parameters<typeof sharedStubWorker>[1] = {}) =>
  sharedStubWorker(onSubmit, { ...opts, token: TOKEN, closers });

async function auditEvents(projectFolder: string): Promise<AuditEvent[]> {
  const dir = join(lib.root, projectFolder, "audit");
  const out: AuditEvent[] = [];
  for (const f of (await readdir(dir)).sort()) {
    for (const line of (await readFile(join(dir, f), "utf8")).split("\n")) if (line.trim()) out.push(JSON.parse(line) as AuditEvent);
  }
  return out;
}

/** The jobs' work folders: in the library's `.tmp`, and (an encrypted project's, decision 38 b) in the private folder. */
async function workerTempDirs(): Promise<string[]> {
  return (await Promise.all([join(lib.root, ".tmp"), temp.copies()].map((d) => readdir(d).catch(() => [] as string[])))).flat().filter((n) => n.startsWith("worker-"));
}

const jobRows = () => db.prepare("SELECT id, project_id, kind, status FROM jobs ORDER BY created_at, id").all() as Array<Record<string, string>>;

/** The test's own temporary place: its helper jobs' working copies lie there (decision 38 b). */
let temp: OwnTempPlace;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-worker-client-"));
  temp = ownTempPlace(tmp);
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  // Job inputs and outputs live in the library's work folder (R379: the journal stores no absolute
  // path; R400 b: a job writes only below `.tmp`).
  files = join(lib.root, ".tmp", "test-files");
  await mkdir(files, { recursive: true });
  repo = await openTestRepo(lib, ring, { scryptN: FAST, actor: "tester" });
  db = openIndex(lib.root);
});

afterEach(async () => {
  for (const c of closers.splice(0)) await c();
  db.close();
  await lib.close();
  ring.clear();
  temp.restore();
  await rm(tmp, { recursive: true, force: true });
});

describe("WorkerClient.submit", () => {
  it("decrypts an encrypted input into the private folder, encrypts the outputs and removes the temp folder", async () => {
    const { project } = await repo.createProject({ name: "E", governanceYaml: "captureMethods: [manual_upload]\n", encryption: { enabled: true, passphrase: "pw" } });
    const { key, keyId } = projectDataKey(repo, project.id)!;
    const input = join(files, "audio.m4a.enc");
    await writeFile(input, await encryptBytes(key, keyId, "secret audio bytes"));
    const seen: Record<string, unknown> = {};
    const worker = await stubWorker(async (job) => {
      const { input: wIn, output: wOut } = job.body;
      seen.input = wIn;
      seen.plaintext = await readFile(wIn, "utf8");
      seen.dirMode = (await stat(dirname(dirname(wIn)))).mode & 0o777;
      seen.fileMode = (await stat(wIn)).mode & 0o777;
      await mkdir(wOut, { recursive: true });
      await writeFile(join(wOut, "transcript.vtt"), "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nsecret words\n");
      await writeFile(join(wOut, "segments.json"), "[]");
      return { status: "done", result: { output: wOut, meta: { model: "tiny", detectedLanguages: ["en"], durationSec: 1, flaggedCount: 0 } } };
    });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: 10 });
    const output = join(files, "out", "transcript");
    const progress: number[] = [];
    const result = await client.submit(project.id, {
      type: "audio.transcribe", input, inputEncrypted: true, output, params: { model: "tiny" }, onProgress: (p) => progress.push(p),
    });

    expect(String(seen.input).startsWith(join(temp.copies(), "worker-"))).toBe(true);
    expect(seen.plaintext).toBe("secret audio bytes");
    if (process.platform !== "win32") {
      expect(seen.dirMode).toBe(0o700);
      expect(seen.fileMode).toBe(0o600);
    }
    expect(result.encrypted).toBe(true);
    expect(result.output).toBe(output);
    expect(result.files.sort()).toEqual([join(output, "segments.json"), join(output, "transcript.vtt")]);
    const vtt = await readFile(join(output, "transcript.vtt"));
    expect(vtt.includes("secret words")).toBe(false);
    expect((await decryptBytes((id) => ring.get(id), vtt)).toString("utf8")).toContain("secret words");
    expect(progress).toContain(0.5);
    expect(result.meta).toMatchObject({ model: "tiny" });
    expect(await workerTempDirs()).toEqual([]);
    expect(existsSync(String(seen.input))).toBe(false);
    expect(jobRows()).toEqual([{ id: result.id, project_id: project.id, kind: "audio.transcribe", status: "done" }]);
  });

  it("removes the decrypted input after a failed job and reports the worker's error", async () => {
    const { project } = await repo.createProject({ name: "E", governanceYaml: "captureMethods: [manual_upload]\n", encryption: { enabled: true, passphrase: "pw" } });
    const { key, keyId } = projectDataKey(repo, project.id)!;
    const input = join(files, "clip.mov");
    await writeFile(input, await encryptBytes(key, keyId, "video"));
    let workerInput = "";
    const worker = await stubWorker((job) => {
      workerInput = job.body.input;
      return { status: "failed", error: { code: "UNSUPPORTED_INPUT", message: "the input is not a readable video file" } };
    });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: 10 });
    const err = await client
      .submit(project.id, { type: "video.proxy", input, inputEncrypted: true, output: join(files, "out", "proxy.mp4"), params: {} })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WorkerJobError);
    expect((err as WorkerJobError).code).toBe("UNSUPPORTED_INPUT");
    expect(workerInput.startsWith(join(temp.copies(), "worker-"))).toBe(true);
    expect(existsSync(workerInput)).toBe(false);
    expect(await workerTempDirs()).toEqual([]);
    expect(existsSync(join(files, "out", "proxy.mp4"))).toBe(false);
    expect(jobRows().map((r) => r.status)).toEqual(["failed"]);
  });

  it("a failure's platformReason is kept on WorkerJobError", async () => {
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    const worker = await stubWorker(() => ({ status: "failed", error: { code: "NOT_FOUND_OR_REMOVED", message: "the post was not found", platformReason: "Video unavailable." } }));
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: 10 });
    const err = await client
      .submit(project.id, { type: "capture.download", input: "https://www.youtube.com/watch?v=abc", output: join(files, "cap"), params: { tool: "yt-dlp" } })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WorkerJobError);
    expect((err as WorkerJobError).code).toBe("NOT_FOUND_OR_REMOVED");
    expect((err as WorkerJobError).platformReason).toBe("Video unavailable.");

    // A failure naming a tool keeps it too; one without a reason has none.
    const tool = await stubWorker(() => ({ status: "failed", error: { code: "TOOL_NOT_INSTALLED", message: "ffmpeg is not installed", tool: "ffmpeg", platformReason: "Requested format is not available." } }));
    const e2 = await new WorkerClient({ repo, worker: tool, index: { db }, pollMs: 10 })
      .submit(project.id, { type: "capture.download", input: "https://www.youtube.com/watch?v=abd", output: join(files, "cap2"), params: { tool: "yt-dlp" } })
      .catch((e: unknown) => e);
    expect(e2).toMatchObject({ code: "TOOL_NOT_INSTALLED", tool: "ffmpeg", platformReason: "Requested format is not available." });
    const plain = await stubWorker(() => ({ status: "failed", error: { code: "PRIVATE", message: "private" } }));
    const e3 = await new WorkerClient({ repo, worker: plain, index: { db }, pollMs: 10 })
      .submit(project.id, { type: "capture.download", input: "https://www.youtube.com/watch?v=abe", output: join(files, "cap3"), params: { tool: "yt-dlp" } })
      .catch((e: unknown) => e);
    expect((e3 as WorkerJobError).platformReason).toBeUndefined();
  });

  it("a denied transcription throws PolicyDeniedError, is audited, and never contacts the worker", async () => {
    const { project } = await repo.createProject({ name: "D", governanceYaml: NO_TRANSCRIPTION_GOV, encryption: { enabled: false } });
    const input = join(files, "a.wav");
    await writeFile(input, "RIFF");
    const worker = await stubWorker(() => ({ status: "done" }));
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: 10 });
    await expect(client.submit(project.id, { type: "audio.transcribe", input, output: join(files, "t"), params: {} })).rejects.toBeInstanceOf(
      PolicyDeniedError,
    );
    expect(worker.requests).toEqual([]);
    const deny = (await auditEvents(project.folder)).filter((e) => e.decision?.result === "deny");
    expect(deny).toHaveLength(1);
    expect(deny[0]!.action).toBe("process");
    expect(deny[0]!.details).toMatchObject({ op: "worker.audio.transcribe" });
    expect(jobRows()).toEqual([]);
    expect(await workerTempDirs()).toEqual([]);
  });

  it("moves plaintext outputs into place for an unencrypted project and rewrites result paths", async () => {
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    const worker = await stubWorker(async (job) => {
      await mkdir(job.body.output, { recursive: true });
      await writeFile(join(job.body.output, "abc.mp4"), "mp4");
      await writeFile(join(job.body.output, "abc.info.json"), "{}");
      return {
        status: "done",
        result: {
          output: job.body.output,
          meta: { files: [join(job.body.output, "abc.mp4")], infoJson: [join(job.body.output, "abc.info.json")], tool: "yt-dlp", toolVersion: "1", partial: false },
        },
      };
    });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: 10 });
    const output = join(files, "capture");
    const r = await client.submit(project.id, { type: "capture.download", input: "https://www.youtube.com/watch?v=abc", output, params: { tool: "yt-dlp" } });
    expect(worker.jobs.get("j1")!.body.input).toBe("https://www.youtube.com/watch?v=abc");
    expect(r.encrypted).toBe(false);
    expect(await readFile(join(output, "abc.mp4"), "utf8")).toBe("mp4");
    expect(r.meta.files).toEqual([join(output, "abc.mp4")]);
    expect(r.meta.infoJson).toEqual([join(output, "abc.info.json")]);
    expect(await workerTempDirs()).toEqual([]);
  });

  for (const encrypted of [false, true]) {
    it(`FR-655 (WB7 M1): a download's lists name only files of its own folder (${encrypted ? "encrypted" : "plain"} project): a path outside it is dropped, a name with accents stays`, async () => {
      const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: encrypted ? { enabled: true, passphrase: "pw" } : { enabled: false } });
      const outside = join(tmp, "private.mp4"); // a file of the computer, outside the library
      await writeFile(outside, "private");
      const output = join(files, "capture");
      const beside = join(`${output}-2`, "s.mp4"); // in a neighbour folder whose name begins like the job's own
      await mkdir(dirname(beside), { recursive: true });
      await writeFile(beside, "beside");
      const worker = await stubWorker(async (job) => {
        const out = job.body.output;
        // Only a FOLDER named `.work-...` is the worker's scratch folder; any other folder, also one with a dot, is the job's own.
        const inFolder = join(out, ".sub", "deep.mp4");
        await mkdir(dirname(inFolder));
        for (const f of [inFolder, join(out, ".work-abc.mp4")]) await writeFile(f, "own");
        // One accented name composed, one decomposed (as HFS+ keeps them); listed as the folder gives them, as the worker does.
        // Its details are true JSON: a download hands over no other (FR-1074).
        for (const n of ["abc.mp4", "Caf\u00e9 M\u00fcller.mp4", "Zu\u0308rich.jpg", "abc.info.json", "abc.comments.json"]) await writeFile(join(out, n), JSON.stringify(n));
        const own = async (end: RegExp) => (await readdir(out)).filter((n) => end.test(n)).sort().map((n) => join(out, n));
        // The second names the same file by a path that begins in the job's folder and climbs out of it.
        // The last two are no text at all: they are passed by, and do not end the job.
        const others = [outside, [out, ...relative(output, outside).split(sep)].join(sep), beside, 7, null];
        const meta = {
          files: [...others, ...(await own(/\.(mp4|jpg)$/)), inFolder, join(out, "gone.mp4")],
          infoJson: [...others, ...(await own(/\.info\.json$/))],
          comments: [...others, ...(await own(/\.comments\.json$/))],
          tool: "yt-dlp", toolVersion: "1", partial: true, errorCode: "RATE_LIMITED",
        };
        return { status: "done", result: { output: out, meta } };
      });
      const r = await new WorkerClient({ repo, worker, index: { db }, pollMs: 10 }).submit(project.id, { type: "capture.download", input: "https://www.youtube.com/watch?v=abc", output, params: { tool: "yt-dlp" } });
      expect(r.encrypted).toBe(encrypted);
      expect(r.meta).toEqual({
        // The last was never there: it stays listed, so that the capture fails on it as before and does not save the rest without a word.
        files: [".work-abc.mp4", "Caf\u00e9 M\u00fcller.mp4", "Zu\u0308rich.jpg", "abc.mp4", join(".sub", "deep.mp4"), "gone.mp4"].map((n) => join(output, n)),
        infoJson: [join(output, "abc.info.json")],
        comments: [join(output, "abc.comments.json")],
        tool: "yt-dlp", toolVersion: "1", partial: true, errorCode: "RATE_LIMITED",
      });
      expect(r.files).toHaveLength(7);
      expect(r.files).toEqual(expect.arrayContaining([join(output, ".work-abc.mp4"), join(output, ".sub", "deep.mp4")]));
      expect(await readFile(outside, "utf8")).toBe("private");
      expect(await readFile(beside, "utf8")).toBe("beside");
    });
  }

  it("FR-655 (WB7 M1): only a download's lists are checked: the answer of another job stays as the worker gave it", async () => {
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    const input = join(files, "a.png");
    await writeFile(input, "png");
    const meta = { files: ["a word", 7], infoJson: ["a word"], comments: ["a word"] };
    const worker = await stubWorker(async (job) => {
      await writeFile(job.body.output, "jpeg");
      return { status: "done", result: { output: job.body.output, meta } };
    });
    const r = await new WorkerClient({ repo, worker, index: { db }, pollMs: 10 }).submit(project.id, { type: "image.proxy", input, output: join(files, "o.jpg"), params: {} });
    expect(r.meta).toEqual(meta);
  });

  it("FR-826 (1): when the look at the finished file fails, the job fails with that error, and nothing is handed over", async () => {
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    const input = join(files, "a.png");
    const output = join(files, "o.jpg");
    await writeFile(input, "png");
    const worker = await stubWorker(async (job) => {
      await writeFile(job.body.output, "jpeg");
      return { status: "done", result: { output: job.body.output, meta: {} } };
    });
    const seen: string[] = [];
    const check = async (path: string) => {
      seen.push(await readFile(path, "utf8"));
      throw new WorkerJobError("FAILED", "it could not be looked at");
    };
    await expect(new WorkerClient({ repo, worker, index: { db }, pollMs: 10 }).submit(project.id, { type: "image.proxy", input, output, params: {}, check })).rejects.toThrow("it could not be looked at");
    expect(seen).toEqual(["jpeg"]);
    expect(existsSync(output)).toBe(false);
    expect(jobRows().map((r) => r.status)).toEqual(["failed"]);
    expect(await workerTempDirs()).toEqual([]);
  });

  it("cancels the worker job when the signal aborts", async () => {
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    const input = join(files, "a.png");
    await writeFile(input, "png");
    const worker = await stubWorker(() => ({ status: "done", result: { output: "", meta: {} } }), { pollsUntilDone: 1000 });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: 10 });
    const ac = new AbortController();
    const p = client.submit(project.id, { type: "image.proxy", input, output: join(files, "o.jpg"), params: {}, signal: ac.signal, onProgress: () => ac.abort() });
    const err = await p.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WorkerJobError);
    expect((err as WorkerJobError).code).toBe("CANCELLED");
    expect(worker.requests).toContain("POST /jobs/j1/cancel");
    expect(jobRows().map((r) => r.status)).toEqual(["cancelled"]);
    expect(await workerTempDirs()).toEqual([]);
  });

  it("FR-655 (WB7 M2): what is left in the worker's scratch folder (`.work-<id>`, beside the output) is not taken over, and goes with the job's own work folder", async () => {
    const { project } = await repo.createProject({ name: "E", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "pw" } });
    const input = join(files, "scan.pdf");
    await writeFile(input, "pdf");
    const output = join(files, "out", "ocr.pdf");
    const worker = await stubWorker(async (job) => {
      const out = job.body.output;
      await writeFile(out, "searchable pdf");
      await writeFile(`${out}.txt`, "recognised text");
      const left = join(dirname(out), ".work-x", "ocrmypdf.io.y");
      await mkdir(left, { recursive: true });
      await writeFile(join(left, "000001_ocr.txt"), "half-made");
      return { status: "done", result: { output: out, meta: {} } };
    });
    const r = await new WorkerClient({ repo, worker, index: { db }, pollMs: 10 }).submit(project.id, { type: "pdf.ocr", input, output, params: {} });
    expect(r.files).toEqual([output, `${output}.txt`]);
    expect((await readdir(dirname(output))).sort()).toEqual(["ocr.pdf", "ocr.pdf.txt"]);
    expect(await workerTempDirs()).toEqual([]);
  });

  it("keeps a job pending when the worker is unreachable and resubmits it on the next launch", async () => {
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    const input = join(files, "a.png");
    await writeFile(input, "png");
    const down = await stubWorker(() => ({ status: "done" }));
    closers.pop()!(); // close it: connections are refused
    await new Promise((r) => setTimeout(r, 20));
    const offline = new WorkerClient({ repo, worker: down, index: { db }, pollMs: 10 });
    const output = join(files, "o.jpg");
    await expect(offline.submit(project.id, { type: "image.proxy", input, output, params: { maxEdge: 100 } })).rejects.toBeInstanceOf(
      WorkerUnavailableError,
    );
    expect(jobRows().map((r) => r.status)).toEqual(["queued"]);

    const worker = await stubWorker(async (job) => {
      expect(job.body.params).toEqual({ maxEdge: 100 });
      await mkdir(dirname(job.body.output), { recursive: true });
      await writeFile(job.body.output, "jpeg");
      return { status: "done", result: { output: job.body.output, meta: { width: 100 } } };
    });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: 10 });
    const resumed = await client.resumePending();
    expect(resumed).toHaveLength(1);
    expect(resumed[0]!.error).toBeUndefined();
    expect(resumed[0]!.result!.output).toBe(output);
    expect(await readFile(output, "utf8")).toBe("jpeg");
    expect(jobRows().map((r) => r.status)).toEqual(["done"]);
  });

  // `made`: the job's own files, each with a Mac's companion file `._<name>` beside it.
  for (const [type, name, made] of [
    ["image.proxy", "proxy.jpg", ["proxy.jpg"]],
    ["video.proxy", "proxy.mp4", ["proxy.mp4"]],
    ["pdf.ocr", "ocr.pdf", ["ocr.pdf", "ocr.pdf.txt"]],
    ["capture.download", "capture", ["abc.info.json", "abc.mp4"]],
  ] as const) {
    it(`FR-998: a Mac's companion files (\`._<name>\`) beside the files of ${type} are not taken over`, async () => {
      const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
      const download = type === "capture.download";
      const input = download ? "https://www.youtube.com/watch?v=abc" : join(files, "in.bin");
      if (!download) await writeFile(input, "bytes");
      const output = join(files, "out", name);
      const into = download ? output : dirname(output);
      const worker = await stubWorker(async (job) => {
        const dir = download ? job.body.output : dirname(job.body.output);
        for (const n of made) {
          await writeFile(join(dir, n), '"made"'); // true JSON: a download hands over no other details file (FR-1074)
          await writeFile(join(dir, `._${n}`), "Mac OS X");
        }
        // The worker's lists are of what is in its folder, so they name a download's companion files too.
        const listed = (await readdir(dir)).sort().map((n) => join(dir, n));
        const meta = download ? { files: listed.filter((f) => f.endsWith(".mp4")), infoJson: listed.filter((f) => f.endsWith(".json")), comments: [] } : {};
        return { status: "done", result: { output: job.body.output, meta } };
      });
      const r = await new WorkerClient({ repo, worker, index: { db }, pollMs: 10 }).submit(project.id, { type, input, output, params: {} });
      expect(r.files).toEqual(made.map((n) => join(into, n)));
      expect((await readdir(into)).sort()).toEqual([...made]);
      if (download) expect(r.meta).toEqual({ files: [join(into, "abc.mp4")], infoJson: [join(into, "abc.info.json")], comments: [] });
      expect(await workerTempDirs()).toEqual([]);
    });
  }

  it("FR-998: a file of the job's own whose name begins so, with no such file beside it, is taken over as before", async () => {
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    // yt-dlp's list for the address of a search page is named after the words searched for (here "._words").
    const worker = await stubWorker(async (job) => {
      const listed = ["._words.info.json", "abc.info.json"].map((n) => join(job.body.output, n));
      for (const f of listed) await writeFile(f, "{}");
      return { status: "done", result: { output: job.body.output, meta: { files: [], infoJson: listed, comments: [] } } };
    });
    const output = join(files, "capture");
    const r = await new WorkerClient({ repo, worker, index: { db }, pollMs: 10 }).submit(project.id, { type: "capture.download", input: "https://www.youtube.com/results?search_query=._words", output, params: { tool: "yt-dlp" } });
    expect(r.files).toEqual([join(output, "._words.info.json"), join(output, "abc.info.json")]);
    expect(r.meta.infoJson).toEqual(r.files);
  });
});

describe("WorkerClient polling", () => {
  async function imageJob(failPolls: number) {
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    const input = join(files, "a.png");
    await writeFile(input, "png");
    let workerOut = "";
    const worker = await stubWorker(
      async (job) => {
        workerOut = job.body.output;
        await mkdir(dirname(job.body.output), { recursive: true });
        await writeFile(job.body.output, "jpeg");
        return { status: "done", result: { output: job.body.output, meta: {} } };
      },
      { failPolls },
    );
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: 10 });
    const p = client.submit(project.id, { type: "image.proxy", input, output: join(files, "o.jpg"), params: {} });
    return { p, worker, workerOut: () => workerOut };
  }

  it("retries up to 3 failed polls", async () => {
    const { p } = await imageJob(3);
    const r = await p;
    expect(await readFile(r.output, "utf8")).toBe("jpeg");
    expect(jobRows().map((x) => x.status)).toEqual(["done"]);
  });

  it("after 4 failed polls it sends a best-effort cancel, keeps the job pending and only then removes the temp folder", async () => {
    const { p, worker, workerOut } = await imageJob(1000);
    await expect(p).rejects.toBeInstanceOf(WorkerUnavailableError);
    const gets = worker.requests.filter((r) => r.startsWith("GET "));
    expect(gets).toHaveLength(4);
    expect(worker.requests.at(-1)).toBe("POST /jobs/j1/cancel");
    expect(existsSync(workerOut())).toBe(false);
    expect(await workerTempDirs()).toEqual([]);
    expect(jobRows().map((x) => x.status)).toEqual(["running"]);
  });
});

describe("startWorker", () => {
  async function stubScript(body: string): Promise<string> {
    const p = join(tmp, `stub-${Math.random().toString(36).slice(2)}.mjs`);
    await writeFile(p, body);
    return p;
  }

  // A stand-in worker that takes its token as the real one does: the first line of standard input
  // (R155). It reports what it saw of the token elsewhere (environment, arguments).
  const READY_STUB = `import { createServer } from "node:http";
import { createInterface } from "node:readline";
const lines = createInterface({ input: process.stdin });
const token = await new Promise((resolve) => lines.once("line", resolve));
const s = createServer((req, res) => {
  if (req.headers.authorization !== "Bearer " + token) { res.writeHead(401); return res.end("{}"); }
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ ok: true, versions: {}, tokenElsewhere: JSON.stringify(process.env).includes(token) || process.argv.join(" ").includes(token), tokenVar: Object.keys(process.env).filter((k) => /WORKER_TOKEN/i.test(k)), env: { port: process.env.AO_WORKER_PORT, models: process.env.AO_MODELS_DIR, secret: process.env.SOME_APP_SECRET ?? null, hasPath: !!process.env.PATH, proxy: process.env.HTTPS_PROXY ?? null } }));
});
s.listen(0, "127.0.0.1", () => console.log("AO_WORKER_READY port=" + s.address().port));
`;

  it("spawns the worker with a random token and resolves once it prints AO_WORKER_READY; stop() kills it", async () => {
    const script = await stubScript(READY_STUB);
    process.env.SOME_APP_SECRET = "s3cret";
    process.env.HTTPS_PROXY = "http://proxy.test:3128";
    let w: WorkerHandle;
    try {
      w = await startWorker({ command: [process.execPath, script], env: { AO_MODELS_DIR: "/models" } });
    } finally {
      delete process.env.SOME_APP_SECRET;
      delete process.env.HTTPS_PROXY;
    }
    closers.push(() => w.stop());
    expect(w.token).toMatch(/^[0-9a-f]{64}$/);
    const res = await fetch(`${w.baseUrl}/health`, { headers: { Authorization: `Bearer ${w.token}` } });
    expect(res.status).toBe(200);
    // only an allowlisted environment reaches the worker
    // and the token arrived on standard input only (R98, R155): not in the environment or arguments
    expect(await res.json()).toMatchObject({ ok: true, tokenElsewhere: false, tokenVar: [], env: { port: "0", models: "/models", secret: null, hasPath: true, proxy: "http://proxy.test:3128" } });
    const other = await startWorker({ command: [process.execPath, script] });
    closers.push(() => other.stop());
    expect(other.token).not.toBe(w.token);
    await w.stop();
    await expect(fetch(`${w.baseUrl}/health`)).rejects.toThrow();
  });

  it("rejects when the worker exits before it is ready", async () => {
    const script = await stubScript(`console.error("boom: missing module"); process.exit(3);`);
    await expect(startWorker({ command: [process.execPath, script] })).rejects.toThrow(/exited.*3/);
  });

  it("rejects and kills the worker when it is not ready in time", async () => {
    const pidFile = join(tmp, "pid");
    const script = await stubScript(`import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`);
    await expect(startWorker({ command: [process.execPath, script], readyTimeoutMs: 1000 })).rejects.toThrow(/not ready/);
    const pid = Number(await readFile(pidFile, "utf8"));
    await new Promise((r) => setTimeout(r, 200));
    expect(() => process.kill(pid, 0)).toThrow();
  });

  const venvPython = join(
    dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "services", "media-worker", ".venv",
    process.platform === "win32" ? "Scripts/python.exe" : "bin/python",
  );
  it.skipIf(!existsSync(venvPython))("starts the real Python worker from the dev venv", async () => {
    const w = await startWorker({ env: { AO_MODELS_DIR: join(tmp, "models"), AO_TOOLS_DIR: join(tmp, "tools") } });
    closers.push(() => w.stop());
    const res = await fetch(`${w.baseUrl}/health`, { headers: { Authorization: `Bearer ${w.token}` } });
    expect(res.status).toBe(200);
    expect((await res.json()) as { ok: boolean }).toMatchObject({ ok: true });
    const unauth = await fetch(`${w.baseUrl}/health`);
    expect(unauth.status).toBe(401);
  }, 60_000);

  it.skipIf(!existsSync(venvPython) || process.platform === "win32")(
    "a parent killed with SIGKILL leaves no worker: the worker stops when its standard input closes (R155)",
    async () => {
      const pidFile = join(tmp, "worker.pid");
      const parent = await stubScript(`import { writeFileSync } from "node:fs";
import { startWorker } from ${JSON.stringify(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "worker-client.ts")).href)};
const w = await startWorker({ env: { AO_MODELS_DIR: ${JSON.stringify(join(tmp, "models"))}, AO_TOOLS_DIR: ${JSON.stringify(join(tmp, "tools"))} } });
writeFileSync(${JSON.stringify(pidFile)}, String(w.process.pid));
console.log("PARENT_READY");
setInterval(() => {}, 1000);
`);
      const child = spawn(process.execPath, ["--import", "tsx", parent], { stdio: ["ignore", "pipe", "pipe"] });
      closers.push(async () => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      });
      let err = "";
      child.stderr.on("data", (d: Buffer) => (err += d.toString()));
      await new Promise<void>((resolve, reject) => {
        child.stdout.on("data", (d: Buffer) => d.toString().includes("PARENT_READY") && resolve());
        child.once("exit", (code) => reject(new Error(`parent exited (${code}): ${err}`)));
      });
      const pid = Number(await readFile(pidFile, "utf8"));
      expect(() => process.kill(pid, 0)).not.toThrow();
      child.kill("SIGKILL");
      let gone = false;
      for (let i = 0; i < 150 && !gone; i++) {
        await new Promise((r) => setTimeout(r, 100));
        try {
          process.kill(pid, 0);
        } catch {
          gone = true;
        }
      }
      expect(gone).toBe(true);
    },
    60_000,
  );
});

describe("Task 62: jobs the service follows (an id, what it is about, finish, interrupt, close, cancel)", () => {
  const okSubmit = async (job: { body: { output: string } }) => {
    await mkdir(dirname(job.body.output), { recursive: true });
    await writeFile(job.body.output, "jpeg");
    return { status: "done", result: { output: job.body.output, meta: {} } };
  };
  async function setup() {
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    const input = join(files, "a.png");
    await writeFile(input, "png");
    const lines = async () =>
      (await readFile(journalPath(lib.root, project.folder), "utf8").catch(() => ""))
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as JobRecord);
    const bytes = () => readFile(journalPath(lib.root, project.folder)).catch(() => Buffer.alloc(0));
    return { project, input, output: join(files, "out", "a.jpg"), lines, bytes };
  }
  /** A job left pending: submitted while the worker was unreachable. */
  async function pendingJob(projectId: string, input: string, output: string, extra: Partial<WorkerJob> = {}): Promise<string> {
    const down = await stubWorker(() => ({ status: "done" }));
    await closers.pop()!();
    const id = randomUUID();
    await expect(new WorkerClient({ repo, worker: down, index: { db }, pollMs: 5 }).submit(projectId, { id, type: "image.proxy", input, output, params: {}, ...extra })).rejects.toBeInstanceOf(WorkerUnavailableError);
    return id;
  }

  it("a job submitted with its own id is recorded under it, and what it is about is kept on every line, finished too", async () => {
    const { project, input, output, lines } = await setup();
    const client = new WorkerClient({ repo, worker: await stubWorker(okSubmit), index: { db }, pollMs: 5 });
    const id = randomUUID();
    const r = await client.submit(project.id, { id, type: "image.proxy", input, output, params: {}, about: { sourceId: "019a7000-0000-7000-8000-000000000001", model: "small" } });
    expect(r.id).toBe(id);
    const recs = await lines();
    expect(recs.map((x) => [x.id, x.status])).toEqual([
      [id, "queued"],
      [id, "running"],
      [id, "done"],
    ]);
    for (const x of recs) expect(x.about).toEqual({ sourceId: "019a7000-0000-7000-8000-000000000001", model: "small" });
    await expect(client.submit(project.id, { id: "../x", type: "image.proxy", input, output, params: {} })).rejects.toBeInstanceOf(TypeError);
    await expect(client.submit(project.id, { id, type: "image.proxy", input, output, params: {} })).rejects.toThrow(/already/);
  });

  it("finish runs once the outputs are in place and before the job is recorded done; a failing finish records it failed", async () => {
    const { project, input, output, lines } = await setup();
    const client = new WorkerClient({ repo, worker: await stubWorker(okSubmit), index: { db }, pollMs: 5 });
    let seen: unknown;
    await client.submit(project.id, {
      type: "image.proxy",
      input,
      output,
      params: {},
      finish: async (r) => {
        seen = { file: existsSync(output), status: (await lines()).filter((x) => x.id === r.id).at(-1)!.status };
      },
    });
    expect(seen).toEqual({ file: true, status: "running" });
    const err = await client.submit(project.id, { type: "image.proxy", input, output: join(files, "out", "b.jpg"), params: {}, finish: async () => { throw new Error("disk full"); } }).catch((e: unknown) => e);
    expect((err as Error).message).toBe("disk full");
    expect((await lines()).at(-1)).toMatchObject({ status: "failed", error: "FAILED" });
  });

  it("an interrupt leaves the job pending (cancelled in the worker, no final line); the next resubmission runs it once", async () => {
    const { project, input, output, lines } = await setup();
    const slow = await stubWorker(okSubmit, { pollsUntilDone: 100_000 });
    const ac = new AbortController();
    const err = await new WorkerClient({ repo, worker: slow, index: { db }, pollMs: 5 })
      .submit(project.id, { type: "image.proxy", input, output, params: {}, signal: ac.signal, onProgress: () => ac.abort(new JobInterruptedError()) })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(JobInterruptedError);
    expect(slow.requests).toContain("POST /jobs/j1/cancel");
    expect((await lines()).map((x) => x.status)).toEqual(["queued", "running"]);
    const ok = await stubWorker(okSubmit);
    const resumed = await new WorkerClient({ repo, worker: ok, index: { db }, pollMs: 5 }).resumePending();
    expect(resumed.map((x) => x.error)).toEqual([undefined]);
    expect(ok.jobs.size).toBe(1);
    expect(await new WorkerClient({ repo, worker: ok, index: { db }, pollMs: 5 }).resumePending()).toEqual([]);
  });

  it("close(): nothing is written to the journal after it returns, and the job in hand stays pending", async () => {
    const { project, input, output, lines, bytes } = await setup();
    const slow = await stubWorker(okSubmit, { pollsUntilDone: 100_000 });
    const client = new WorkerClient({ repo, worker: slow, index: { db }, pollMs: 5 });
    let finished = false;
    const p = client.submit(project.id, { type: "image.proxy", input, output, params: {}, finish: async () => { finished = true; } }).catch((e: unknown) => e);
    while ((await lines()).length < 2) await new Promise((r) => setTimeout(r, 5));
    await client.close();
    const after = await bytes();
    slow.jobs.get("j1")!.polls = 100_000; // the worker finishes now
    expect(await p).toBeInstanceOf(WorkerUnavailableError);
    expect(finished).toBe(false); // nothing is stored for a closed library
    expect((await bytes()).equals(after)).toBe(true);
    expect((await lines()).at(-1)!.status).toBe("running");
    await expect(client.submit(project.id, { type: "image.proxy", input, output, params: {} })).rejects.toBeInstanceOf(WorkerUnavailableError);
    expect(await client.resumePending()).toEqual([]);
    expect((await bytes()).equals(after)).toBe(true);
    const ok = await stubWorker(okSubmit);
    expect((await new WorkerClient({ repo, worker: ok, index: { db }, pollMs: 5 }).resumePending()).map((x) => x.error)).toEqual([undefined]);
  });

  it("cancelPending records a pending job cancelled, so it is never run again; anything else is left alone", async () => {
    const { project, input, output, lines } = await setup();
    const id = await pendingJob(project.id, input, output);
    const ok = await stubWorker(okSubmit);
    const client = new WorkerClient({ repo, worker: ok, index: { db }, pollMs: 5 });
    expect(await client.cancelPending(project.id, id)).toBe(true);
    expect((await lines()).at(-1)).toMatchObject({ id, status: "cancelled", error: "CANCELLED" });
    expect((await lines()).at(-1)!.job).toBeUndefined();
    expect(await client.cancelPending(project.id, id)).toBe(false);
    expect(await client.cancelPending(project.id, randomUUID())).toBe(false);
    expect(await client.resumePending()).toEqual([]);
    expect(ok.jobs.size).toBe(0);
    expect(jobRows().map((r) => r.status)).toEqual(["cancelled"]);
  });

  it("resumePending: prepare gives each rerun its progress, signal and finish, and onEnd says how it ended", async () => {
    const { project, input, output } = await setup();
    const id = await pendingJob(project.id, input, output, { about: { sourceId: "019a7000-0000-7000-8000-000000000002" } });
    const ok = await stubWorker(okSubmit);
    const seen: string[] = [];
    const out = await new WorkerClient({ repo, worker: ok, index: { db }, pollMs: 5 }).resumePending(undefined, {
      prepare: (rec) => {
        seen.push(`prepare ${rec.id} ${rec.about?.sourceId}`);
        return {
          onProgress: () => seen.push("progress"),
          finish: async (r) => void seen.push(`finish ${r.id}`),
          onEnd: (o) => seen.push(`end ${o.claimed} ${o.result ? "result" : "error"}`),
        };
      },
    });
    expect(out.map((x) => x.id)).toEqual([id]);
    expect(seen[0]).toBe(`prepare ${id} 019a7000-0000-7000-8000-000000000002`);
    expect(seen).toContain(`finish ${id}`);
    expect(seen.at(-1)).toBe("end true result");
  });

  it("fix 1 I3: a rerun the rules refuse ends for good, recorded and audited once; later resubmissions leave it alone", async () => {
    const { project, input, output, lines } = await setup();
    const id = await pendingJob(project.id, input, output);
    const gov = await repo.getGovernance(project.id);
    await repo.setGovernance(project.id, `${OPEN_GOV}processing:\n  image_proxy: []\n`, { baseSha256: gov.sha256 });
    const ok = await stubWorker(okSubmit);
    for (let i = 0; i < 3; i++) {
      const out = await new WorkerClient({ repo, worker: ok, index: { db }, pollMs: 5 }).resumePending();
      if (i === 0) expect(out.map((x) => x.error)).toEqual([expect.any(PolicyDeniedError)]);
      else expect(out).toEqual([]);
    }
    expect(ok.jobs.size).toBe(0);
    expect((await lines()).at(-1)).toMatchObject({ id, status: "failed", error: "POLICY_DENIED" });
    const denies = (await auditEvents(project.folder)).filter((e) => e.decision?.result === "deny");
    expect(denies).toHaveLength(1);
  });

  it("fix 1 I2: a lock while the worker runs: nothing is published or stored, the job is cancelled-locked and runs once at the unlock", async () => {
    const { project } = await repo.createProject({ name: "E", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "pw" } });
    const input = join(files, "a.png");
    await writeFile(input, "png");
    const worker = await stubWorker(okSubmit);
    let finished = 0;
    const err = await new WorkerClient({ repo, worker, index: { db }, pollMs: 5 })
      .submit(project.id, { type: "image.proxy", input, output: join(files, "out", "e.jpg"), params: {}, finish: async () => void finished++, onProgress: () => repo.lockProject(project.id) })
      .catch((e: unknown) => e);
    expect((err as Error).name).toBe("ProjectLockedError");
    expect(finished).toBe(0);
    expect(existsSync(join(files, "out", "e.jpg"))).toBe(false);
    expect(jobRows().map((r) => r.status)).toEqual(["cancelled"]);
    await repo.unlockProject(project.id, "pw");
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: 5 });
    const out = await client.resumePending(project.id, { prepare: () => ({ finish: async () => void finished++ }) });
    expect(out.map((x) => x.error)).toEqual([undefined]);
    expect(finished).toBe(1);
    expect(worker.jobs.size).toBe(2);
    expect(await client.resumePending(project.id)).toEqual([]);
  });

  it("fix 1 I2: a lock during the finish step (the store refused): cancelled-locked, run once at the unlock", async () => {
    const { project } = await repo.createProject({ name: "E", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "pw" } });
    const input = join(files, "a.png");
    await writeFile(input, "png");
    const worker = await stubWorker(okSubmit);
    const err = await new WorkerClient({ repo, worker, index: { db }, pollMs: 5 })
      .submit(project.id, {
        type: "image.proxy",
        input,
        output: join(files, "out", "f.jpg"),
        params: {},
        finish: async () => {
          repo.lockProject(project.id);
          throw new ProjectLockedError(project.id); // what a governed write says on a locked project
        },
      })
      .catch((e: unknown) => e);
    expect((err as Error).name).toBe("ProjectLockedError");
    expect(jobRows().map((r) => r.status)).toEqual(["cancelled"]);
    await repo.unlockProject(project.id, "pw");
    let stored = 0;
    const out = await new WorkerClient({ repo, worker, index: { db }, pollMs: 5 }).resumePending(project.id, { prepare: () => ({ finish: async () => void stored++ }) });
    expect(out.map((x) => x.error)).toEqual([undefined]);
    expect(stored).toBe(1);
    expect(jobRows().map((r) => r.status)).toEqual(["done"]);
  });

  it("fix 1 M8/M9: a close during the finish step waits for it, and its done line is written", async () => {
    const { project, input, output, lines } = await setup();
    const client = new WorkerClient({ repo, worker: await stubWorker(okSubmit), index: { db }, pollMs: 5 });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let inFinish = false;
    const p = client.submit(project.id, { type: "image.proxy", input, output, params: {}, finish: async () => { inFinish = true; await gate; } });
    while (!inFinish) await new Promise((r) => setTimeout(r, 5));
    let closed = false;
    const c = client.close().then(() => (closed = true));
    await new Promise((r) => setTimeout(r, 50));
    expect(closed).toBe(false);
    release();
    await c;
    await p;
    expect((await lines()).at(-1)!.status).toBe("done");
  });

  it("resumePending with a signal: an interrupt stops the job in hand (left pending) and starts no other", async () => {
    const { project, input, lines } = await setup();
    const ids = [];
    for (let i = 0; i < 3; i++) ids.push(await pendingJob(project.id, input, join(files, "out", `${i}.jpg`)));
    const slow = await stubWorker(okSubmit, { pollsUntilDone: 100_000 });
    const ac = new AbortController();
    const out = await new WorkerClient({ repo, worker: slow, index: { db }, pollMs: 5 }).resumePending(undefined, {
      signal: ac.signal,
      prepare: () => ({ onProgress: () => ac.abort(new JobInterruptedError()) }),
    });
    expect(slow.jobs.size).toBe(1);
    expect(out.map((x) => x.error)).toEqual([expect.any(JobInterruptedError)]);
    const newest = new Map((await lines()).map((x) => [x.id, x.status]));
    expect(ids.map((x) => newest.get(x))).toEqual(["running", "queued", "queued"]); // the first left running (pending), the rest untouched
    const ok = await stubWorker(okSubmit);
    expect((await new WorkerClient({ repo, worker: ok, index: { db }, pollMs: 5 }).resumePending()).map((x) => x.error)).toEqual([undefined, undefined, undefined]);
    expect(ok.jobs.size).toBe(3);
  });
});

/**
 * R367 (FR-A8): every kind of job that processes a source's content audits its allowed `process`
 * decision once per run of the job, where the run is authorised; a capture's download is audited by
 * its caller (the capture's one decision), so the client adds nothing for it.
 */
describe("R367: the run audits its allowed `process` decision, once", () => {
  const writeOut = async (job: { body: { output: string; type: string } }) => {
    const file = job.body.type === "audio.transcribe" || job.body.type === "capture.download" ? join(job.body.output, "out.txt") : job.body.output;
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, "out");
    return { status: "done", result: { output: job.body.output, meta: {} } };
  };
  const processEntries = async (folder: string) => (await auditEvents(folder)).filter((e) => e.action === "process");

  const kinds = [
    ["audio.transcribe", "transcription", "a.wav"],
    ["image.proxy", "image_proxy", "a.png"],
    ["video.proxy", "video_proxy", "a.mov"],
    ["pdf.ocr", "ocr", "a.pdf"],
  ] as const;
  for (const [type, op, name] of kinds) {
    it(`${type}: one \`process\` allow entry (op worker.${type}, the asset, ${op}/local), and only one, whether the job succeeds or fails`, async () => {
      const { project } = await repo.createProject({ name: "K", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
      const input = join(files, name);
      await writeFile(input, "bytes");
      const entity = { type: "asset" as const, id: randomUUID() };
      const output = type === "audio.transcribe" ? join(files, "out", "t") : join(files, "out", `o-${name}`);
      const ok = await stubWorker(writeOut);
      await new WorkerClient({ repo, worker: ok, index: { db }, pollMs: 5 }).submit(project.id, { type, input, output, params: {}, entity });
      const after = await processEntries(project.folder);
      expect(after).toHaveLength(1);
      expect(after[0]).toMatchObject({ action: "process", entity, decision: { result: "allow" }, details: { op: `worker.${type}`, process: { op, provider: "local" } } });
      expect(Object.keys(after[0]!.details ?? {}).sort()).toEqual(["op", "process"]);
      // A second job is a second run: its own entry. A failing one is still a processing allowed and begun.
      const failing = await stubWorker(() => ({ status: "failed", error: { code: "UNSUPPORTED_INPUT", message: "no" } }));
      await expect(new WorkerClient({ repo, worker: failing, index: { db }, pollMs: 5 }).submit(project.id, { type, input, output, params: {}, entity })).rejects.toBeInstanceOf(WorkerJobError);
      expect(await processEntries(project.folder)).toHaveLength(2);
      expect((await repo.verifyAudit(project.id)).ok).toBe(true);
    });
  }

  it("capture.download: the client audits nothing (the capture's caller audited its one decision)", async () => {
    const { project } = await repo.createProject({ name: "C", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    const before = (await auditEvents(project.folder)).length;
    const ok = await stubWorker(writeOut);
    await new WorkerClient({ repo, worker: ok, index: { db }, pollMs: 5 }).submit(project.id, { type: "capture.download", input: "https://www.youtube.com/watch?v=abc", output: join(files, "cap"), params: {} });
    expect((await auditEvents(project.folder)).slice(before)).toEqual([]);
  });

  it("one run of a job, one entry: a rerun after a restart, a rerun after an unlock and a lost claim add none", async () => {
    const { project } = await repo.createProject({ name: "E", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "pw" } });
    const input = join(files, "a.png");
    await writeFile(input, "png");
    // Left pending by a worker that went away (a restart follows).
    const down = await stubWorker(() => ({ status: "done" }));
    await closers.pop()!();
    await expect(new WorkerClient({ repo, worker: down, index: { db }, pollMs: 5 }).submit(project.id, { type: "image.proxy", input, output: join(files, "out", "a.jpg"), params: {} })).rejects.toBeInstanceOf(WorkerUnavailableError);
    expect(await processEntries(project.folder)).toHaveLength(1);
    // Cancelled by a lock while the worker runs; runs again at the unlock.
    const ok = await stubWorker(writeOut);
    await expect(
      new WorkerClient({ repo, worker: ok, index: { db }, pollMs: 5 }).submit(project.id, { type: "image.proxy", input, output: join(files, "out", "b.jpg"), params: {}, finish: async () => {}, onProgress: () => repo.lockProject(project.id) }),
    ).rejects.toThrow(ProjectLockedError);
    expect(await processEntries(project.folder)).toHaveLength(2);
    await repo.unlockProject(project.id, "pw");
    // Two resubmissions at once: each pending job runs once, and no rerun audits again.
    const [a, b] = await Promise.all([
      new WorkerClient({ repo, worker: ok, index: { db }, pollMs: 5 }).resumePending(project.id, { prepare: () => ({ finish: async () => {} }) }),
      new WorkerClient({ repo, worker: ok, index: { db }, pollMs: 5 }).resumePending(project.id, { prepare: () => ({ finish: async () => {} }) }),
    ]);
    expect([...a, ...b].filter((x) => x.result !== undefined)).toHaveLength(2);
    expect(await processEntries(project.folder)).toHaveLength(2);
    expect((await repo.verifyAudit(project.id)).ok).toBe(true);
  });

  it("a denial at the run is audited as before: one deny, no allow", async () => {
    const { project } = await repo.createProject({ name: "D", governanceYaml: NO_TRANSCRIPTION_GOV, encryption: { enabled: false } });
    const input = join(files, "a.wav");
    await writeFile(input, "RIFF");
    const worker = await stubWorker(() => ({ status: "done" }));
    await expect(new WorkerClient({ repo, worker, index: { db }, pollMs: 5 }).submit(project.id, { type: "audio.transcribe", input, output: join(files, "t"), params: {} })).rejects.toBeInstanceOf(PolicyDeniedError);
    expect((await processEntries(project.folder)).map((e) => e.decision?.result)).toEqual(["deny"]);
  });
});
