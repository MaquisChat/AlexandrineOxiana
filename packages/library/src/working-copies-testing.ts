/**
 * Test-only (not exported from the package): a temporary place of the test's own, for tests that run helper jobs of
 * encrypted projects. Their working copies lie in the private folder the app makes in the temporary place
 * (working-copies.ts, decision 38 b); tests that run side by side must not meet, or clear, each other's.
 *
 * Also a second copy of the app in a real process of its own, which a test kills in the middle of such a job, and the
 * stand-in of the media helper both use.
 */
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, realpathSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface OwnTempPlace {
  /** The place, by its real path: TMPDIR until `restore`. */
  dir: string;
  /** The private folder this process made in it; while there is none, a path where nothing is. */
  copies(): string;
  /** TMPDIR as it was before. */
  restore(): void;
}

/** Sets TMPDIR to a new folder in `scratch`, the test's own folder (which the test removes at its end). */
export function ownTempPlace(scratch: string): OwnTempPlace {
  const dir = join(realpathSync(scratch), "temporary");
  mkdirSync(dir);
  const before = process.env.TMPDIR;
  process.env.TMPDIR = dir;
  return {
    dir,
    copies: () => join(dir, readdirSync(dir, { withFileTypes: true }).find((e) => e.isDirectory() && e.name.startsWith(`ao-copies-${process.pid}-`))?.name ?? "no-private-folder"),
    restore: () => {
      if (before === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = before;
    },
  };
}

/** Every file under `dir` (relative) that holds one of `marks` in the clear. */
export async function readable(dir: string, marks: string[], base = ""): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(join(dir, base), { withFileTypes: true }).catch(() => [])) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await readable(dir, marks, rel)));
    else if (e.isFile()) {
      const raw = await readFile(join(dir, rel)).catch(() => null);
      if (raw && marks.some((m) => raw.includes(m))) out.push(rel);
    }
  }
  return out.sort();
}

// ---------- the media helper's stand-in ----------

export interface HeldHelperJob {
  id: string;
  body: { type: string; input: string; output: string; params: Record<string, unknown> };
  polls: number;
  cancelled: boolean;
  released: boolean;
}
export interface HeldHelper {
  endpoint: { baseUrl: string; token: string };
  jobs: HeldHelperJob[];
  close(): Promise<void>;
}

export interface HelperParts {
  /** Writes the job's files in place of the transcription's. */
  write?: (job: HeldHelperJob) => Promise<void>;
  /** What a released job ends with, in place of a finished transcription (`status` and `result` or `error`). */
  end?: (job: HeldHelperJob) => Record<string, unknown>;
}

/**
 * Writes `words` as the outputs of a transcription, in the clear, where it was asked to (or what `parts` says), and holds
 * the job ("running") until released or cancelled.
 */
export async function heldHelper(words: string, parts: HelperParts = {}): Promise<HeldHelper> {
  const jobs: HeldHelperJob[] = [];
  /** FR-863: the jobs whose end this stand-in has answered. */
  const ended = new Set<string>();
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const send = (status: number, body: unknown) => {
      const end = body as { id?: string; status?: string };
      if (status === 200 && end.id !== undefined && (end.status === "done" || end.status === "failed")) ended.add(end.id);
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.method === "POST" && req.url === "/jobs") {
      const job: HeldHelperJob = { id: `h${jobs.length + 1}`, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as HeldHelperJob["body"], polls: 0, cancelled: false, released: false };
      if (parts.write) await parts.write(job);
      else {
        await mkdir(job.body.output, { recursive: true }).catch(() => {});
        await writeFile(join(job.body.output, "transcript.vtt"), `WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n${words}\n`).catch(() => {});
        await writeFile(join(job.body.output, "segments.json"), JSON.stringify([{ start: 0, end: 1, text: words }])).catch(() => {});
      }
      jobs.push(job);
      return send(202, { id: job.id });
    }
    const m = /^\/jobs\/([^/]+)(\/cancel)?$/.exec(req.url ?? "");
    const job = jobs.find((j) => j.id === m?.[1]);
    if (!job) return send(404, { error: { code: "NOT_FOUND", message: "no" } });
    if (m![2]) {
      // FR-863: a cancel after the job's end was answered is the engine's acknowledgement of that answer, not a cancel of the work.
      if (ended.has(job.id)) {
        return send(202, { id: job.id, status: "cancelled" });
      }
      job.cancelled = true;
      return send(202, { id: job.id, status: "running" });
    }
    job.polls++;
    if (job.cancelled) return send(200, { id: job.id, status: "cancelled", progress: 0.5 });
    if (!job.released) return send(200, { id: job.id, status: "running", progress: 0.5 });
    if (parts.end) return send(200, { id: job.id, progress: 1, ...parts.end(job) });
    return send(200, { id: job.id, status: "done", progress: 1, result: { output: job.body.output, meta: { model: "tiny", detectedLanguages: ["en"], flaggedCount: 0 } } });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    endpoint: { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: "stub-token-0123456789" },
    jobs,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}

// ---------- a second copy of the app ----------

const HERE = dirname(fileURLToPath(import.meta.url));

/** What the second process runs: it opens the library, unlocks the project and starts a transcription (or saves a link); a line on its input ends it. */
const APP = `
import { randomUUID } from "node:crypto";
import { KeyRing } from ${JSON.stringify(join(HERE, "crypto/keys.ts"))};
import { openLibrary } from ${JSON.stringify(join(HERE, "library.ts"))};
import { openTestRepo } from ${JSON.stringify(join(HERE, "repo/testing.ts"))};
import { createLinkCapture } from ${JSON.stringify(join(HERE, "capture/link-capture.ts"))};
import { transcriptionJob } from ${JSON.stringify(join(HERE, "transcription-jobs.ts"))};
import { WorkerClient } from ${JSON.stringify(join(HERE, "worker-client.ts"))};
const o = JSON.parse(process.argv[2]);
process.env.TMPDIR = o.temporary;
const isPidAlive = (p) => { try { process.kill(p, 0); return true; } catch { return false; } };
const lib = await openLibrary(o.root, { clock: () => new Date(), deviceId: "dev-B", hostname: o.hostname, pid: process.pid, isPidAlive, appConfigDir: o.config, settleMs: 0 });
if (lib.mode !== "read-write") throw new Error("the library opened " + lib.mode);
const repo = await openTestRepo(lib, new KeyRing(), { actor: "tester" });
if (o.passphrase !== undefined) await repo.unlockProject(o.project, o.passphrase);
process.stdin.once("data", () => process.exit(0));
const worker = new WorkerClient({ repo, worker: o.helper, pollMs: 20 });
(o.link !== undefined
  ? createLinkCapture({ repo, worker }).captureUrl(o.project, o.link, { transcribe: false })
  : worker.submit(o.project, await transcriptionJob(repo, o.project, o.source, { model: "tiny" }, { id: randomUUID() })))
  .catch((e) => process.stderr.write("the second app's job failed: " + e.message + "\\n"));
`;

export interface SecondApp {
  pid: number;
  /** The job the helper holds for it. */
  job: HeldHelperJob;
  /** Ended from outside, with no last step of its own (SIGKILL). */
  kill(): Promise<void>;
  /** Ends itself in the middle of its job (`process.exit`), as an app that is quit. */
  quit(): Promise<void>;
}

/**
 * A second copy of the app, a real process: it opens the library at `root` (closed by then), unlocks the project with
 * `passphrase` (left out: it is not encrypted) and transcribes `source`, or saves the post at `link`. Resolves once it is in the middle of the job: the helper has written its words
 * and holds it. `scratch` is where its script goes; `temporary` its temporary place; `hostname` the computer it says it is.
 */
export async function secondApp(o: { scratch: string; temporary: string; root: string; project: string; source?: string; link?: string; passphrase?: string; hostname: string; helper: HeldHelper }): Promise<SecondApp> {
  const script = join(o.scratch, "second-app.mts");
  await writeFile(script, APP);
  const { helper, scratch, ...rest } = o;
  const before = helper.jobs.length;
  // Its temporary place is set by the script itself: tsx keeps what it has translated in the machine's own.
  const machine = { ...process.env };
  delete machine.TMPDIR;
  const child = spawn(process.execPath, ["--import", "tsx", script, JSON.stringify({ ...rest, config: join(scratch, "second-config"), helper: helper.endpoint })], {
    cwd: join(HERE, "../../.."),
    env: machine,
    stdio: ["pipe", "ignore", "pipe"],
  });
  let said = "";
  child.stderr.on("data", (d) => (said += String(d)));
  const ended = new Promise<void>((r) => child.once("close", () => r()));
  const end = Date.now() + 90_000;
  while (!((helper.jobs[before]?.polls ?? 0) > 1)) {
    if (child.exitCode !== null || Date.now() > end) {
      child.kill("SIGKILL");
      throw new Error(`the second app did not get into the middle of its job: ${said}`);
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  return {
    pid: child.pid!,
    job: helper.jobs[before]!,
    kill: () => {
      child.kill("SIGKILL");
      return ended;
    },
    quit: () => {
      child.stdin.write("quit\n");
      return ended;
    },
  };
}
