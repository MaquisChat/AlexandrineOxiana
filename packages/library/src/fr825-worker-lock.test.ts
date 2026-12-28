/**
 * FR-825: the lock of an ENCRYPTED project ends every worker job of that project, at the level of the ENGINE
 * (`WorkerClient.submit`; `repo.lockProject`). While the job runs on an unlocked project, the decrypted input and the
 * worker's outputs lie in `worker-<id>/` in the app's private folder of this computer (decision 38 b; needed: the
 * worker's tools cannot read sealed files). At the lock the
 * wait for the job ends, the worker is asked once to cancel, and the job's whole working folder is removed before
 * `lockProject` has returned; whatever the worker still writes does not land readable under the library's folder. A
 * job cut by a lock publishes nothing; its one write is R142's sealed cancelled-locked line. A project that is not
 * encrypted, and an encrypted project that stays unlocked, are untouched.
 *
 * The worker is an in-process stand-in that HOLDS its job (it answers "running" until released) and writes its outputs
 * as the real worker does, in the clear, into the `out` folder it is given. Every file under the library's folder and in
 * the private one is read at each seam (as FR-821's sealed-capture test does).
 */
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { Readable } from "node:stream";
import { createServer, type Server, type ServerResponse } from "node:http";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { MAGIC, encryptStream } from "./crypto/format.js";
import { KeyRing } from "./crypto/keys.js";
import type { Deps } from "./deps.js";
import { openIndex, type IndexDb } from "./index/db.js";
import { readJobJournal } from "./job-journal.js";
import { createLibrary, openLibrary, type Library } from "./library.js";
import { ProjectLockedError, type Repo } from "./repo/index.js";
import { decryptBytes, encryptBytes } from "./repo/io.js";
import { projectDataKey } from "./repo/repo.js";
import { openTestRepo } from "./repo/testing.js";
import { heldTemp } from "./tmp-registry.js";
import { addSource, type Kit } from "./export/test-kit.js";
import { transcriptVersions } from "./source-actions.js";
import { transcriptionJob, transcriptionRerun } from "./transcription-jobs.js";
import { ownTempPlace, type OwnTempPlace } from "./working-copies-testing.js";
import { JobInterruptedError, LOCK_CANCEL_BOUND_MS, LOCK_TAIL_POLL_MS, WorkerClient, WorkerJobError, WorkerUnavailableError, publishSeams, type JobResult } from "./worker-client.js";

/** Test seam: awaited before and after each atomic copy (the input's decryption, each output's sealing). */
const copySeam: { before?: (src: string, dest: string) => Promise<void>; after?: (src: string) => Promise<void> } = {};
vi.mock("./fs/atomic.js", async (orig) => {
  const real = await orig<typeof import("./fs/atomic.js")>();
  return {
    ...real,
    copyFileAtomic: async (...a: Parameters<typeof real.copyFileAtomic>) => {
      await copySeam.before?.(a[0], a[1]);
      try {
        return await real.copyFileAtomic(...a);
      } finally {
        await copySeam.after?.(a[0]);
      }
    },
  };
});

const FAST = 2 ** 10;
const TOKEN = "stub-token-0123456789";
const POLL_MS = 10;
/** The recording's bytes (the job's input), sealed in the project; found in the clear only where it was decrypted. */
const IN_MARK = "FR825-input-audio-Hq3Lm8";
/** The worker's output text (a participant's words): written plain by the worker into `out`. */
const OUT_MARK = "FR825-output-words-Vd6Tp2";

let tmp: string;
let files: string;
/** This test's own temporary place, with the app's private folder in it (decision 38 b). */
let temp: OwnTempPlace;
let lib: Library;
let ring: KeyRing;
let repo: Repo;
let db: IndexDb;
const closers: Array<() => Promise<void> | void> = [];

function deps(deviceId = "dev-A"): Deps {
  return {
    clock: () => new Date(),
    deviceId,
    hostname: `host-${deviceId}`,
    pid: process.pid,
    isPidAlive: () => true,
    appConfigDir: join(tmp, `config-${deviceId}`),
    settleMs: 0,
    setInterval: () => ({}),
    clearInterval: () => {},
  };
}

interface HeldJob {
  id: string;
  body: { type: string; input: string; output: string; params: Record<string, unknown> };
  polls: number;
  cancelAsks: number;
  /** FR-863: cancels that came after this stand-in had answered the job's end (the engine's acknowledgement). */
  acks: number;
  cancelled: boolean;
  released: boolean;
  /** FR-825 point 4: what the stand-in's done answer carries as `texts` (absent when undefined). */
  texts?: unknown;
  /** The done answer's `meta` (default `{}`). */
  meta?: Record<string, unknown>;
}

/**
 * How the stand-in meets a cancel: "ok" ends the job "cancelled" at once; "never" never answers the cancel, nor any
 * poll after it; "writeAfter" answers the cancel, then goes on writing its outputs into its `out` path (making the
 * folders again) before it reports the job cancelled; "slow" answers the cancel at once but goes on reporting the job
 * "running" until the test ends it (`stop`), as the real transcriber does in a stage without a cancel check.
 */
type CancelMode = "ok" | "never" | "writeAfter" | "slow";

/** A media worker stand-in that holds each job (status "running") until released; a cancel ends it "cancelled". */
async function heldWorker(onPost: (job: HeldJob) => Promise<void>, cancelMode: CancelMode = "ok", opts: { dropPolls?: boolean; dropPost?: boolean; cancelAnswerMs?: number } = {}) {
  const jobs: HeldJob[] = [];
  /** FR-863: the jobs whose end this stand-in has answered. */
  const ended = new Set<string>();
  /** FR-863: which of `requests` (by index) were acknowledgements: a cancel sent after the job's end was answered. */
  const acknowledgements = new Set<number>();
  /** Ids are given as each send arrives (a job is listed only once `onPost` has played it, so several sends at once would
   * otherwise get the same id). */
  let lastId = 0;
  /** Every request the stand-in was sent (with the token), as "METHOD /path", in the order they came. */
  const requests: string[] = [];
  /** `cancelAnswerMs`: how each slowly answered cancel ended: answered, or cut by the client before its answer. */
  const cancelOutcomes: Array<"answered" | "cut"> = [];
  let releasedAll = false;
  const hanging: ServerResponse[] = [];
  /** Writes the stand-in made after the cancel, and whether each failed (the place was taken away). */
  const lateWrites: Array<{ job: string; ok: boolean }> = [];
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const send = (status: number, body: unknown) => {
      const end = body as { id?: string; status?: string };
      if (status === 200 && end.id !== undefined && (end.status === "done" || end.status === "failed")) ended.add(end.id);
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: { code: "UNAUTHORIZED", message: "no" } });
    requests.push(`${req.method} ${req.url}`);
    if (req.method === "POST" && req.url === "/jobs") {
      const job: HeldJob = { id: `h${++lastId}`, body: JSON.parse(Buffer.concat(chunks).toString("utf8")), polls: 0, cancelAsks: 0, acks: 0, cancelled: false, released: false };
      await onPost(job).catch(() => {}); // a place taken away: the real worker's tool would fail the same way
      jobs.push(job);
      // `dropPost`: the worker cuts the send instead of answering it (no id reaches the client), as a worker gone away.
      if (opts.dropPost) return void req.socket.destroy();
      return send(202, { id: job.id });
    }
    const m = /^\/jobs\/([^/]+)(\/cancel)?$/.exec(req.url ?? "");
    const job = jobs.find((j) => j.id === m?.[1]);
    if (!job) return send(404, { error: { code: "NOT_FOUND", message: "no" } });
    if (m![2]) {
      // FR-863: a cancel after the job's end was answered is the engine's acknowledgement of that answer, not a cancel of the work.
      if (ended.has(job.id)) {
        job.acks++;
        acknowledgements.add(requests.length - 1);
        return send(202, { id: job.id, status: "cancelled" });
      }
      job.cancelAsks++;
      if (opts.cancelAnswerMs !== undefined) {
        // The cancel is answered slowly; whether the client let it complete is recorded.
        let cut = false;
        res.on("close", () => {
          if (!res.writableEnded) cut = true;
        });
        await pause(opts.cancelAnswerMs);
        if (cut || res.destroyed) return void cancelOutcomes.push("cut");
        if (cancelMode !== "slow") job.cancelled = true;
        send(202, { id: job.id, status: "running" });
        return void cancelOutcomes.push("answered");
      }
      if (cancelMode === "never") {
        job.cancelled = true;
        hanging.push(res);
        return;
      }
      if (cancelMode === "writeAfter") {
        send(202, { id: job.id, status: "running" });
        // Still at work after the cancel: it writes its outputs again (as a tool killed late would), then stops.
        setTimeout(() => {
          void onPost(job)
            .then(
              () => lateWrites.push({ job: job.id, ok: true }),
              () => lateWrites.push({ job: job.id, ok: false }),
            )
            .finally(() => {
              job.cancelled = true;
            });
        }, 3 * POLL_MS);
        return;
      }
      if (cancelMode !== "slow") job.cancelled = true;
      return send(202, { id: job.id, status: "running" });
    }
    job.polls++;
    // `dropPolls`: the worker does not answer a poll at all (the connection is cut), as a worker gone away.
    if (opts.dropPolls) return void req.socket.destroy();
    if (job.cancelled && cancelMode === "never") {
      hanging.push(res);
      return;
    }
    if (job.cancelled) return send(200, { id: job.id, status: "cancelled", progress: 0.5 });
    if (!releasedAll && !job.released) return send(200, { id: job.id, status: "running", progress: 0.5 });
    return send(200, { id: job.id, status: "done", progress: 1, result: { output: job.body.output, meta: job.meta ?? {}, ...(job.texts !== undefined ? { texts: job.texts } : {}) } });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const close = () =>
    new Promise<void>((r) => {
      for (const h of hanging.splice(0)) h.destroy();
      server.closeAllConnections();
      server.close(() => r());
    });
  closers.push(close);
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    token: TOKEN,
    jobs,
    lateWrites,
    requests,
    acknowledgements,
    cancelOutcomes,
    /** The worker goes away: every connection is cut, a hanging answer included. */
    close,
    release: () => {
      releasedAll = true;
    },
    /** "slow": the job the cancel was asked of stops now (the next poll says "cancelled"). */
    stop: (job: HeldJob) => {
      job.cancelled = true;
    },
  };
}

/** The transcriber's outputs, written in the clear into the folder the worker is given (as `transcribe.py` does). */
async function writeTranscript(job: HeldJob): Promise<void> {
  await mkdir(job.body.output, { recursive: true });
  await writeFile(join(job.body.output, "transcript.vtt"), `WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n${OUT_MARK}\n`);
  await writeFile(join(job.body.output, "segments.json"), JSON.stringify([{ start: 0, end: 1, text: OUT_MARK }]));
}

/** FR-825 point 4: the two texts the in-memory stand-in hands over (each holds the participant's words). */
const MEMORY_TEXTS = {
  "segments.json": JSON.stringify([{ start: 0, end: 1, text: OUT_MARK }]),
  "transcript.vtt": `WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n${OUT_MARK}\n`,
};

/**
 * FR-825 point 4: the transcriber asked for its text (`params.returnText === true`) writes nothing and hands the two
 * texts over in its done answer; not asked, it writes its outputs as `writeTranscript` does.
 */
async function transcriptInMemory(job: HeldJob): Promise<void> {
  if (job.body.params.returnText === true) job.texts = { ...MEMORY_TEXTS };
  else await writeTranscript(job);
}

/** OCR's outputs (a PDF and its text beside it), written in the clear (as `ocr.py` does). */
async function writeOcr(job: HeldJob): Promise<void> {
  await mkdir(join(job.body.output, ".."), { recursive: true });
  await writeFile(job.body.output, `%PDF ${OUT_MARK}`);
  await writeFile(`${job.body.output}.txt`, OUT_MARK);
}

async function walk(dir: string, base = ""): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await walk(join(dir, e.name), rel)));
    else out.push(rel);
  }
  return out;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const pattern = (rel: string) => rel.replace(UUID, "<id>");

/**
 * Every file holding the input's bytes or the output's text in the clear, with its mode: under the library's folder, and
 * in the app's private folder of this computer (as "private/…", decision 38 b).
 */
async function plainFiles(root = lib.root, marks: string[] = [IN_MARK, OUT_MARK]): Promise<Array<{ path: string; mode: string }>> {
  const found: Array<{ path: string; mode: string }> = [];
  for (const [place, shown] of [[root, ""], [temp.copies(), "private/"]] as const) {
    for (const rel of await walk(place)) {
      let raw: Buffer;
      try {
        raw = await readFile(join(place, rel));
      } catch {
        continue;
      }
      if (marks.some((m) => raw.includes(m))) {
        const mode = ((await stat(join(place, rel))).mode & 0o777).toString(8);
        found.push({ path: shown + pattern(rel), mode });
      }
    }
  }
  return found.sort((a, b) => a.path.localeCompare(b.path));
}

/** sha256 of every file under the library's folder but `.tmp` (what a lock must leave untouched afterwards). */
async function snapshot(): Promise<Map<string, string>> {
  const m = new Map<string, string>();
  for (const rel of await walk(lib.root)) {
    if (rel.startsWith(".tmp/")) continue;
    try {
      m.set(rel, createHash("sha256").update(await readFile(join(lib.root, rel))).digest("hex"));
    } catch {
      // gone since the walk
    }
  }
  return m;
}
const changed = (a: Map<string, string>, b: Map<string, string>) =>
  [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k)).sort();

async function until(fn: () => boolean | Promise<boolean>, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The helper jobs' work folders: a plain project's in `.tmp`, an encrypted project's in the private folder. */
const workDirs = async () => (await Promise.all([join(lib.root, ".tmp"), temp.copies()].map((d) => readdir(d).catch(() => [] as string[])))).flat().filter((n) => n.startsWith("worker-")).sort();

/** An encrypted, unlocked project with one sealed recording in the library's work folder. */
async function encryptedInput(name = "E", inputMark = IN_MARK) {
  const { project } = await repo.createProject({ name, governanceYaml: "captureMethods: [manual_upload]\n", encryption: { enabled: true, passphrase: "pw" } });
  const { key, keyId } = projectDataKey(repo, project.id)!;
  const input = join(files, `${name}-interview.m4a.enc`);
  await writeFile(input, await encryptBytes(key, keyId, `audio bytes ${inputMark}`));
  return { pid: project.id, folder: project.folder, input };
}

/** The newest journal line of each job of a project (read with the project unlocked). */
async function journal(pid: string, folder: string) {
  const parsed = await readJobJournal(lib.root, folder, pid, projectDataKey(repo, pid));
  return [...parsed.records.values()].map((r) => ({ kind: r.kind, status: r.status, error: r.error, kept: r.job !== undefined }));
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr825-engine-"));
  temp = ownTempPlace(tmp);
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  files = join(lib.root, ".tmp", "test-files");
  await mkdir(files, { recursive: true });
  repo = await openTestRepo(lib, ring, { scryptN: FAST, actor: "tester" });
  db = openIndex(lib.root);
});

afterEach(async () => {
  copySeam.before = undefined;
  copySeam.after = undefined;
  for (const c of closers.splice(0)) await c();
  try {
    db.close();
  } catch {
    // closed by the test
  }
  await lib.close();
  ring.clear();
  temp.restore();
  await rm(tmp, { recursive: true, force: true });
});

describe("FR-825, engine: the lock of an encrypted project ends its worker jobs", () => {
  it("1. during the job, unlocked (ruling 5): the decrypted input (0600) and the worker's outputs lie plain in worker-<id>/ of the private folder; gone once it ends", async () => {
    const { pid, input } = await encryptedInput();
    const worker = await heldWorker(writeTranscript);
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const output = join(files, "out", "transcript");
    const run = client.submit(pid, { type: "audio.transcribe", input, inputEncrypted: true, output, params: {}, finish: async () => {} });
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);

    expect(await plainFiles()).toEqual([
      { path: "private/worker-<id>/in/E-interview.m4a", mode: "600" },
      // The outputs' modes are the stand-in's (Node's default under this umask); the real worker's tools write with theirs.
      { path: "private/worker-<id>/out/segments.json", mode: expect.any(String) },
      { path: "private/worker-<id>/out/transcript.vtt", mode: expect.any(String) },
    ]);
    const [dir] = await workDirs();
    if (process.platform !== "win32") {
      expect(((await stat(join(temp.copies(), dir!))).mode & 0o777).toString(8)).toBe("700");
      expect(((await stat(join(temp.copies(), dir!, "in"))).mode & 0o777).toString(8)).toBe("700");
      expect(((await stat(join(temp.copies(), dir!, "out"))).mode & 0o777).toString(8)).toBe("700");
    }
    // Fifty poll intervals later the job still runs, untouched: no lock, no cancel.
    await pause(50 * POLL_MS);
    expect(worker.jobs[0]!.cancelAsks).toBe(0);
    expect(await plainFiles()).toHaveLength(3);

    worker.release();
    const r = await run;
    expect(r.encrypted).toBe(true);
    expect(await plainFiles()).toEqual([]); // published sealed; the work folder removed in `finally`
    expect(await workDirs()).toEqual([]);
  });

  it("2a. a lock while submit polls (job with a finish step, as a transcription): nothing plain once lockProject has returned; the worker is asked once to cancel; ProjectLockedError; the one write is the sealed cancelled-locked line", async () => {
    const { pid, folder, input } = await encryptedInput();
    const worker = await heldWorker(writeTranscript);
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    let finished = 0;
    let settled = false;
    const run = client
      .submit(pid, { type: "audio.transcribe", input, inputEncrypted: true, output: join(files, "out", "transcript"), params: {}, finish: async () => void finished++ })
      .then((v: JobResult) => v, (e: unknown) => e)
      .finally(() => {
        settled = true;
      });
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    const before = await snapshot();

    const work = join(temp.copies(), (await workDirs())[0]!);
    expect(existsSync(join(work, "in"))).toBe(true);
    const locking = repo.lockProject(pid);
    // FR-825: the work folder is gone as soon as lockProject has returned (checked before anything else runs).
    expect(existsSync(join(work, "in"))).toBe(false);
    expect(existsSync(join(work, "out"))).toBe(false);
    expect(await plainFiles()).toEqual([]);
    await locking;
    expect(repo.isUnlocked(pid)).toBe(false);
    expect(await plainFiles()).toEqual([]);

    // The wait for the job ends (it does not run on until the worker ends it by itself): the job is never released.
    const err = await run;
    expect(settled).toBe(true);
    expect(err).toBeInstanceOf(ProjectLockedError);
    expect(finished).toBe(0);
    // FR-825: asked once to cancel.
    expect(worker.jobs[0]!.cancelAsks).toBe(1);
    expect(await plainFiles()).toEqual([]);
    expect(await workDirs()).toEqual([]); // the worker confirmed the job ended: nothing is left in its place
    // The one write into the locked project: R142's (sealed) cancelled-locked line.
    const after = await snapshot();
    expect(changed(before, after).filter((k) => k.startsWith(`${folder}/`))).toEqual([`${folder}/jobs/journal.jsonl`]);
    expect(changed(before, after).filter((k) => !k.startsWith(`${folder}/`))).toEqual(["library.sqlite-shm", "library.sqlite-wal"]);
    expect((db.prepare("SELECT status, payload_json FROM jobs").all() as Array<{ status: string; payload_json: string }>)).toEqual([{ status: "cancelled", payload_json: JSON.stringify({ error: "PROJECT_LOCKED" }) }]);
    expect((await readFile(join(lib.root, folder, "jobs", "journal.jsonl"))).includes(OUT_MARK)).toBe(false);
    await pause(20 * POLL_MS);
    expect(worker.jobs[0]!.cancelAsks).toBe(1);
  });

  it("2b. a lock while submit polls (job WITHOUT a finish step, as OCR and viewing proxies): nothing plain once lockProject has returned, nothing published, no done line: cancelled-locked", async () => {
    const { pid, folder, input } = await encryptedInput();
    const worker = await heldWorker(writeOcr);
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const run = client.submit(pid, { type: "pdf.ocr", input, inputEncrypted: true, output: join(files, "ocr", "ocr.pdf"), params: {} }).catch((e: unknown) => e);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    const before = await snapshot();

    repo.lockProject(pid);
    // FR-825: neither the input nor the OCR output is plain once the lock has returned.
    expect(await plainFiles()).toEqual([]);
    const err = await run;
    expect(err).toBeInstanceOf(ProjectLockedError);
    expect(worker.jobs[0]!.cancelAsks).toBe(1);
    // FR-825: nothing published (not even sealed) ...
    expect(await walk(join(files, "ocr"))).toEqual([]);
    expect(await plainFiles()).toEqual([]);
    // ... and the job is not "done": its one line is cancelled-locked (sealed); R850 (A): WITHOUT its job (no finish step:
    // its queue brings it back from its own record, never the journal).
    const after = await snapshot();
    expect(changed(before, after).filter((k) => k.startsWith(`${folder}/`))).toEqual([`${folder}/jobs/journal.jsonl`]);
    expect((db.prepare("SELECT status FROM jobs").all() as Array<{ status: string }>).map((r) => r.status)).toEqual(["cancelled"]);
    await repo.unlockProject(pid, "pw");
    expect(await journal(pid, folder)).toEqual([{ kind: "pdf.ocr", status: "cancelled", error: "PROJECT_LOCKED", kept: false }]);
  });

  it("3. a worker that never answers the cancel: the lock does not wait for it, the folder is gone, submit ends within the bound; what is left in the folder's place holds nothing", async () => {
    const { pid, input } = await encryptedInput();
    const worker = await heldWorker(writeTranscript, "never");
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const run = client.submit(pid, { type: "audio.transcribe", input, inputEncrypted: true, output: join(files, "out", "transcript"), params: {}, finish: async () => {} }).catch((e: unknown) => e);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);

    const t0 = Date.now();
    await repo.lockProject(pid);
    expect(await plainFiles()).toEqual([]);
    const err = await run;
    const took = Date.now() - t0;
    expect(err).toBeInstanceOf(ProjectLockedError);
    expect(worker.jobs[0]!.cancelAsks).toBe(1); // asked once; never answered
    expect(took).toBeGreaterThanOrEqual(LOCK_CANCEL_BOUND_MS - 50);
    expect(took).toBeLessThan(LOCK_CANCEL_BOUND_MS + 10_000); // ends (never hangs); the slack is for a loaded machine
    // The worker never said it stopped: an empty file keeps the folder's place, so nothing it writes can land there.
    const left = await workDirs();
    expect(left).toHaveLength(1);
    const st = await stat(join(temp.copies(), left[0]!));
    expect(st.isFile()).toBe(true);
    expect(st.size).toBe(0);
    expect(await plainFiles()).toEqual([]);
  });

  it("3b. a lock while the job is being sent and a worker that never answers it: submit ends within the bound; nothing plain", async () => {
    const { pid, input } = await encryptedInput();
    let t0 = 0;
    const worker = await heldWorker(async (job) => {
      await writeTranscript(job);
      t0 = Date.now();
      await repo.lockProject(pid); // the lock lands while the worker takes the job ...
      await new Promise(() => {}); // ... and it never answers
    });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const err = await client.submit(pid, { type: "audio.transcribe", input, inputEncrypted: true, output: join(files, "out", "transcript"), params: {}, finish: async () => {} }).catch((e: unknown) => e);
    const took = Date.now() - t0;
    expect(err).toBeInstanceOf(ProjectLockedError);
    expect(took).toBeLessThan(LOCK_CANCEL_BOUND_MS + 10_000);
    expect(await plainFiles()).toEqual([]);
  });

  it("4. a worker that goes on writing into its out path after the cancel: nothing readable under the library's folder afterwards, also after the job's finally", async () => {
    const { pid, input } = await encryptedInput();
    const worker = await heldWorker(writeTranscript, "writeAfter");
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const run = client.submit(pid, { type: "audio.transcribe", input, inputEncrypted: true, output: join(files, "out", "transcript"), params: {}, finish: async () => {} }).catch((e: unknown) => e);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);

    await repo.lockProject(pid);
    expect(await plainFiles()).toEqual([]);
    const err = await run;
    expect(err).toBeInstanceOf(ProjectLockedError);
    // The stand-in wrote after the cancel, and its writes found no place to land.
    expect(worker.lateWrites).toEqual([{ job: "h1", ok: false }]);
    expect(await plainFiles()).toEqual([]);
    expect(await workDirs()).toEqual([]);
    await pause(20 * POLL_MS);
    expect(await plainFiles()).toEqual([]);
  });

  it("5. two jobs of the locked project and one of ANOTHER encrypted, unlocked project: only the locked project's two end", async () => {
    const a = await encryptedInput("A");
    const other = await encryptedInput("B", "FR825-other-project-Zx4Qw7");
    const worker = await heldWorker(writeTranscript);
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const job = (pid: string, input: string, out: string) =>
      client.submit(pid, { type: "audio.transcribe", input, inputEncrypted: true, output: join(files, out, "transcript"), params: {}, finish: async () => {} });
    const a1 = job(a.pid, a.input, "a1").catch((e: unknown) => e);
    const a2 = job(a.pid, a.input, "a2").catch((e: unknown) => e);
    const b = job(other.pid, other.input, "b");
    await until(() => worker.jobs.length === 3 && worker.jobs.every((j) => j.polls > 0));
    const bJob = worker.jobs.find((j) => j.body.input.endsWith("B-interview.m4a"))!;

    await repo.lockProject(a.pid);
    expect(await plainFiles(lib.root, [IN_MARK])).toEqual([]);
    expect((await plainFiles(lib.root, ["FR825-other-project-Zx4Qw7"])).map((f) => f.path)).toEqual(["private/worker-<id>/in/B-interview.m4a"]);
    expect(await a1).toBeInstanceOf(ProjectLockedError);
    expect(await a2).toBeInstanceOf(ProjectLockedError);
    expect(worker.jobs.filter((j) => j !== bJob).map((j) => j.cancelAsks)).toEqual([1, 1]);
    expect(bJob.cancelAsks).toBe(0);
    expect(await workDirs()).toHaveLength(1);
    expect(repo.isUnlocked(other.pid)).toBe(true);

    bJob.released = true;
    const r = await b;
    expect(r.encrypted).toBe(true);
    expect(r.files.map((f) => pattern(f.slice(lib.root.length + 1))).sort()).toEqual([".tmp/test-files/b/transcript/segments.json", ".tmp/test-files/b/transcript/transcript.vtt"]);
    expect(await workDirs()).toEqual([]);
  });

  it("6. a project that is NOT encrypted (ruling 4): a lock call during its job changes nothing: the same results, journal lines and audit entries as a job run without it", async () => {
    const { project } = await repo.createProject({ name: "P", governanceYaml: "identifiability:\n  containsIdentifiable: false\nencryption:\n  atRest: optional\ncaptureMethods: [manual_upload]\n", encryption: { enabled: false } });
    const input = join(files, "plain.m4a");
    await writeFile(input, `audio bytes ${IN_MARK}`);
    const worker = await heldWorker(writeTranscript);
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const audit = async () => (await walk(join(lib.root, project.folder, "audit"))).length;

    const runOnce = async (out: string, lockDuring: boolean) => {
      const n = worker.jobs.length;
      const run = client.submit(project.id, { type: "audio.transcribe", input, output: join(files, out, "transcript"), params: {}, finish: async () => {} });
      await until(() => (worker.jobs[n]?.polls ?? 0) > 0);
      if (lockDuring) await repo.lockProject(project.id);
      expect((await plainFiles()).map((f) => f.path)).toContain(".tmp/worker-<id>/out/transcript.vtt");
      await pause(10 * POLL_MS);
      expect(worker.jobs[n]!.cancelAsks).toBe(0);
      worker.jobs[n]!.released = true;
      const r = await run;
      const contents = await Promise.all(r.files.map(async (f) => [f.slice(join(files, out).length), await readFile(f, "utf8")]));
      return { encrypted: r.encrypted, meta: r.meta, contents };
    };
    const auditBefore = await readFile(join(lib.root, project.folder, "audit", (await readdir(join(lib.root, project.folder, "audit"))).sort().at(-1)!), "utf8");
    const plainRun = await runOnce("x", false);
    const auditMid = await readFile(join(lib.root, project.folder, "audit", (await readdir(join(lib.root, project.folder, "audit"))).sort().at(-1)!), "utf8");
    const lockedRun = await runOnce("y", true);
    const auditAfter = await readFile(join(lib.root, project.folder, "audit", (await readdir(join(lib.root, project.folder, "audit"))).sort().at(-1)!), "utf8");
    expect(lockedRun).toEqual(plainRun);
    expect(await audit()).toBeGreaterThan(0);
    // One audit entry per run (the allow at submission), alike in what they say.
    const entries = (s: string) => s.split("\n").filter(Boolean).map((l) => JSON.parse(l) as { action?: string; details?: unknown; decision?: { result?: string } });
    const ofRun1 = entries(auditMid).slice(entries(auditBefore).length);
    const ofRun2 = entries(auditAfter).slice(entries(auditMid).length);
    expect(ofRun2.map((e) => [e.action, e.decision?.result, e.details])).toEqual(ofRun1.map((e) => [e.action, e.decision?.result, e.details]));
    // The same journal lines: queued, running, done for each.
    const lines = (await readFile(join(lib.root, project.folder, "jobs", "journal.jsonl"), "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l) as { id: string; status: string; error?: string });
    const ids = [...new Set(lines.map((l) => l.id))];
    expect(ids).toHaveLength(2);
    expect(lines.filter((l) => l.id === ids[1]).map((l) => [l.status, l.error])).toEqual(lines.filter((l) => l.id === ids[0]).map((l) => [l.status, l.error]));
    expect(lines.filter((l) => l.id === ids[0]).map((l) => l.status)).toEqual(["queued", "running", "done"]);
    expect(await workDirs()).toEqual([]);
  });

  it("7. the unlock afterwards: a transcription cut by the lock runs again once (R142)", async () => {
    const { pid, folder, input } = await encryptedInput();
    const worker = await heldWorker(writeTranscript);
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const run = client.submit(pid, { type: "audio.transcribe", input, inputEncrypted: true, output: join(files, "out", "transcript"), params: {}, finish: async () => {} }).catch((e: unknown) => e);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    await repo.lockProject(pid);
    worker.release();
    expect(await run).toBeInstanceOf(ProjectLockedError);

    await repo.unlockProject(pid, "pw");
    let stored = 0;
    const out = await client.resumePending(pid, { prepare: () => ({ finish: async () => void stored++ }) });
    expect(out.map((x) => x.error)).toEqual([undefined]);
    expect(stored).toBe(1);
    expect(worker.jobs).toHaveLength(2);
    expect(await client.resumePending(pid)).toEqual([]);
    expect(await journal(pid, folder)).toEqual([{ kind: "audio.transcribe", status: "done", error: undefined, kept: false }]);
    expect(await plainFiles()).toEqual([]);
  });

  it("8. a caller that passes its own signal: the lock ends the job too; the caller's own abort still cancels it as before (CANCELLED, not kept)", async () => {
    const { pid, folder, input } = await encryptedInput();
    const worker = await heldWorker(writeTranscript);
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    // Its own abort, no lock: as before.
    const own = new AbortController();
    const first = client.submit(pid, { type: "audio.transcribe", input, inputEncrypted: true, output: join(files, "o1", "transcript"), params: {}, signal: own.signal, finish: async () => {} }).catch((e: unknown) => e);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    own.abort();
    const e1 = await first;
    expect(e1).toBeInstanceOf(WorkerJobError);
    expect((e1 as WorkerJobError).code).toBe("CANCELLED");
    expect(worker.jobs[0]!.cancelAsks).toBe(1);
    expect(await workDirs()).toEqual([]);
    // With its own signal, never aborted: the lock ends the job.
    const second = client.submit(pid, { type: "audio.transcribe", input, inputEncrypted: true, output: join(files, "o2", "transcript"), params: {}, signal: new AbortController().signal, finish: async () => {} }).catch((e: unknown) => e);
    await until(() => (worker.jobs[1]?.polls ?? 0) > 0);
    await repo.lockProject(pid);
    expect(await plainFiles()).toEqual([]);
    expect(await second).toBeInstanceOf(ProjectLockedError);
    expect(worker.jobs[1]!.cancelAsks).toBe(1);
    await repo.unlockProject(pid, "pw");
    // The caller aborts its own signal right after the lock, in the same turn (as the service ends a capture at a lock):
    // its abort is honoured as before (CANCELLED, not run again), and the worker is still asked only once.
    const own3 = new AbortController();
    const third = client.submit(pid, { type: "audio.transcribe", input, inputEncrypted: true, output: join(files, "o3", "transcript"), params: {}, signal: own3.signal, finish: async () => {} }).catch((e: unknown) => e);
    await until(() => (worker.jobs[2]?.polls ?? 0) > 0);
    const locking = repo.lockProject(pid);
    own3.abort();
    await locking;
    expect(await plainFiles()).toEqual([]);
    const e3 = await third;
    expect(e3).toBeInstanceOf(WorkerJobError);
    expect((e3 as WorkerJobError).code).toBe("CANCELLED");
    expect(worker.jobs[2]!.cancelAsks).toBe(1);
    await repo.unlockProject(pid, "pw");
    expect((await journal(pid, folder)).map((j) => [j.status, j.error, j.kept])).toEqual([
      ["cancelled", "CANCELLED", false],
      ["cancelled", "PROJECT_LOCKED", true],
      ["cancelled", "CANCELLED", false],
    ]);
  });

  it("9. a lock that lands BEFORE the input is decrypted: nothing is decrypted into any work folder, nothing is sent to the worker", async () => {
    const { pid, folder, input } = await encryptedInput();
    const worker = await heldWorker(writeTranscript);
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    let seenAfterCopy: Array<{ path: string; mode: string }> | undefined;
    copySeam.before = async (src) => {
      if (src !== input) return;
      copySeam.before = undefined;
      await repo.lockProject(pid);
      // Read once the decryption has had its chance to write.
      copySeam.after = async () => {
        copySeam.after = undefined;
        seenAfterCopy = await plainFiles();
      };
    };
    const err = await client.submit(pid, { type: "audio.transcribe", input, inputEncrypted: true, output: join(files, "out", "transcript"), params: {}, finish: async () => {} }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProjectLockedError);
    await until(() => seenAfterCopy !== undefined);
    expect(seenAfterCopy).toEqual([]);
    expect(await plainFiles()).toEqual([]);
    expect(worker.jobs).toHaveLength(0);
    expect(await workDirs()).toEqual([]);
    await repo.unlockProject(pid, "pw");
    expect(await journal(pid, folder)).toEqual([{ kind: "audio.transcribe", status: "cancelled", error: "PROJECT_LOCKED", kept: true }]);
  });

  it("10. a lock that lands AFTER the job has ended but before its outputs are published: nothing published, nothing plain, cancelled-locked", async () => {
    const { pid, folder, input } = await encryptedInput();
    const worker = await heldWorker(writeOcr);
    worker.release();
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    let atLock: Array<{ path: string; mode: string }> | undefined;
    copySeam.before = async (src) => {
      if (!src.includes(`${join("out", "ocr.pdf")}`)) return;
      copySeam.before = undefined;
      repo.lockProject(pid);
      atLock = await plainFiles();
    };
    const err = await client.submit(pid, { type: "pdf.ocr", input, inputEncrypted: true, output: join(files, "ocr", "ocr.pdf"), params: {} }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProjectLockedError);
    expect(atLock).toEqual([]);
    expect(await walk(join(files, "ocr"))).toEqual([]);
    expect(await plainFiles()).toEqual([]);
    expect(await workDirs()).toEqual([]);
    expect(worker.jobs[0]!.cancelAsks).toBe(0); // the worker had already ended the job
    await repo.unlockProject(pid, "pw");
    expect(await journal(pid, folder)).toEqual([{ kind: "pdf.ocr", status: "cancelled", error: "PROJECT_LOCKED", kept: false }]);
  });

  it("10c. a lock that lands while the outputs are being sealed, after the first is written: what was written is removed again; nothing published, cancelled-locked", async () => {
    const { pid, folder, input } = await encryptedInput();
    const worker = await heldWorker(writeOcr);
    worker.release();
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    copySeam.before = async (src) => {
      if (!src.endsWith(join("out", "ocr.pdf.txt"))) return; // the second output; ocr.pdf is sealed and written by now
      copySeam.before = undefined;
      expect(await walk(join(files, "ocr"))).toEqual(["ocr.pdf"]);
      repo.lockProject(pid);
    };
    const err = await client.submit(pid, { type: "pdf.ocr", input, inputEncrypted: true, output: join(files, "ocr", "ocr.pdf"), params: {} }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProjectLockedError);
    expect(await walk(join(files, "ocr"))).toEqual([]);
    expect(await plainFiles()).toEqual([]);
    await repo.unlockProject(pid, "pw");
    expect(await journal(pid, folder)).toEqual([{ kind: "pdf.ocr", status: "cancelled", error: "PROJECT_LOCKED", kept: false }]);
  });

  it("10b. a lock that lands as the worker reports the job ended, before anything is published: nothing published, nothing plain, cancelled-locked", async () => {
    const { pid, folder, input } = await encryptedInput();
    const worker = await heldWorker(writeOcr);
    worker.release();
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    let atLock: Array<{ path: string; mode: string }> | undefined;
    const err = await client
      .submit(pid, {
        type: "pdf.ocr", input, inputEncrypted: true, output: join(files, "ocr", "ocr.pdf"), params: {},
        // The worker's last answer ("done", progress 1) is the moment: the job has ended, nothing is published yet.
        onProgress: (p) => {
          if (p === 1 && repo.isUnlocked(pid)) {
            repo.lockProject(pid);
            void plainFiles().then((f) => (atLock = f));
          }
        },
      })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProjectLockedError);
    await until(() => atLock !== undefined);
    expect(atLock).toEqual([]);
    expect(await walk(join(files, "ocr"))).toEqual([]);
    expect(await plainFiles()).toEqual([]);
    expect(await workDirs()).toEqual([]);
    await repo.unlockProject(pid, "pw");
    expect(await journal(pid, folder)).toEqual([{ kind: "pdf.ocr", status: "cancelled", error: "PROJECT_LOCKED", kept: false }]);
  });

  it("11. a crash leftover in the library's own work folder (as a version before decision 38 b leaves it): plain until a WRITABLE open sweeps it, even while the project is locked; a read-only open leaves it", async () => {
    const { pid, input } = await encryptedInput();
    const worker = await heldWorker(writeTranscript);
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const run = client.submit(pid, { type: "audio.transcribe", input, inputEncrypted: true, output: join(files, "out", "transcript"), params: {}, finish: async () => {} }).catch((e: unknown) => e);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    const [live] = await workDirs();
    // The state a crash at this moment left before decision 38 (b): a worker-<id> folder that no running job holds.
    const left = `worker-${randomUUID()}`;
    await cp(join(temp.copies(), live!), join(lib.root, ".tmp", left), { recursive: true });
    await repo.lockProject(pid);
    worker.release();
    await run;
    expect(await workDirs()).toEqual([left]);
    // Such a leftover lies plain until the next writable open.
    expect((await plainFiles()).map((f) => f.path)).toEqual([".tmp/worker-<id>/in/E-interview.m4a", ".tmp/worker-<id>/out/segments.json", ".tmp/worker-<id>/out/transcript.vtt"]);

    // A read-only open of the library (here: a second handle while this process holds it) sweeps nothing.
    const ro = await openLibrary(lib.root, deps("dev-B"));
    expect(ro.mode).toBe("read-only");
    const roRing = new KeyRing();
    await openTestRepo(ro, roRing, { scryptN: FAST, actor: "tester" });
    expect(await workDirs()).toEqual([left]);
    expect(await plainFiles()).toHaveLength(3);
    await ro.close();

    // A writable open, with no key in its ring (the project stays locked), removes it.
    db.close();
    await lib.close();
    ring.clear();
    lib = await openLibrary(join(tmp, "Lib"), deps());
    expect(lib.mode).toBe("read-write");
    ring = new KeyRing();
    repo = await openTestRepo(lib, ring, { scryptN: FAST, actor: "tester" });
    db = openIndex(lib.root);
    expect(repo.isUnlocked(pid)).toBe(false);
    expect(await workDirs()).toEqual([]);
    expect(await plainFiles()).toEqual([]);
  });

  it("10d. (R852 5, probe PF) a lock after the LAST output is sealed, before the job is recorded done: nothing stays published, no done line", async () => {
    const { pid, folder, input } = await encryptedInput();
    const worker = await heldWorker(writeOcr);
    worker.release();
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    copySeam.after = async (src) => {
      if (!src.endsWith(join("out", "ocr.pdf.txt"))) return; // the last output: sealed and in place by now
      copySeam.after = undefined;
      expect((await walk(join(files, "ocr"))).sort()).toEqual(["ocr.pdf", "ocr.pdf.txt"]);
      repo.lockProject(pid);
    };
    const err = await client.submit(pid, { type: "pdf.ocr", input, inputEncrypted: true, output: join(files, "ocr", "ocr.pdf"), params: {} }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProjectLockedError);
    expect(await walk(join(files, "ocr"))).toEqual([]);
    expect(await plainFiles()).toEqual([]);
    expect((db.prepare("SELECT status FROM jobs").all() as Array<{ status: string }>).map((r) => r.status)).toEqual(["cancelled"]);
    await repo.unlockProject(pid, "pw");
    expect(await journal(pid, folder)).toEqual([{ kind: "pdf.ocr", status: "cancelled", error: "PROJECT_LOCKED", kept: false }]);
  });

  it("9b. (R850 (A), M-6) a job WITHOUT a finish step cut by a lock during its decryption (the catch's path, not cancelForLock's): cancelled-locked WITHOUT its job", async () => {
    const { pid, folder, input } = await encryptedInput();
    const worker = await heldWorker(writeOcr);
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    copySeam.before = async (src) => {
      if (src !== input) return;
      copySeam.before = undefined;
      repo.lockProject(pid); // the decryption then fails in the removed folder (or is ended): not through cancelForLock
    };
    const err = await client.submit(pid, { type: "pdf.ocr", input, inputEncrypted: true, output: join(files, "ocr", "ocr.pdf"), params: {} }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProjectLockedError);
    expect(worker.jobs).toHaveLength(0);
    expect(await plainFiles()).toEqual([]);
    await repo.unlockProject(pid, "pw");
    expect(await journal(pid, folder)).toEqual([{ kind: "pdf.ocr", status: "cancelled", error: "PROJECT_LOCKED", kept: false }]);
    // ... and a transcription (a finish step) cut the same way keeps its job (R142), as test 9 shows by the other path.
    copySeam.before = async (src) => {
      if (src !== input) return;
      copySeam.before = undefined;
      repo.lockProject(pid);
    };
    const err2 = await client.submit(pid, { type: "audio.transcribe", input, inputEncrypted: true, output: join(files, "t", "transcript"), params: {}, finish: async () => {} }).catch((e: unknown) => e);
    expect(err2).toBeInstanceOf(ProjectLockedError);
    await repo.unlockProject(pid, "pw");
    expect((await journal(pid, folder)).map((j) => [j.kind, j.error, j.kept])).toEqual([
      ["pdf.ocr", "PROJECT_LOCKED", false],
      ["audio.transcribe", "PROJECT_LOCKED", true],
    ]);
  });
});

/** The place of a job's work folder (in the private folder, or a plain project's in `.tmp`): an empty regular file (held), a folder, or nothing. */
async function placeOf(name: string): Promise<"held" | "folder" | "none" | "other"> {
  const st = await stat(join(temp.copies(), name)).catch(() => stat(join(lib.root, ".tmp", name)).catch(() => undefined));
  if (!st) return "none";
  if (st.isDirectory()) return "folder";
  return st.isFile() && st.size === 0 ? "held" : "other";
}

describe("FR-825 review round (R852): the place of a removed work folder is held until the worker says the job stopped", () => {
  it("12. (R852 1, probe PA) project A's job cut, its worker slow to stop: B locked, unlocked and resumePending(B), then a writable re-open: A's place stays held, its late write fails, nothing plain", async () => {
    const a = await encryptedInput("A");
    const b = await encryptedInput("B", "FR825-other-project-Zx4Qw7");
    const worker = await heldWorker(writeTranscript, "slow");
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    const run = client.submit(a.pid, { type: "audio.transcribe", input: a.input, inputEncrypted: true, output: join(files, "a", "transcript"), params: {}, finish: async () => {} }).catch((e: unknown) => e);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    const [dir] = await workDirs();
    await repo.lockProject(a.pid);
    expect(await run).toBeInstanceOf(ProjectLockedError);
    expect(worker.jobs[0]!.cancelAsks).toBe(1);
    expect(client.heldKeys).toBe(0); // the job has ended: its key copy is gone, though its worker job has not stopped
    expect(await placeOf(dir!)).toBe("held");

    // The unlock of ANOTHER project sweeps `worker-*` (resumePending): A's place is skipped.
    await repo.lockProject(b.pid);
    await repo.unlockProject(b.pid, "pw");
    expect(await client.resumePending(b.pid)).toEqual([]);
    expect(await placeOf(dir!)).toBe("held");
    expect(repo.isUnlocked(a.pid)).toBe(false);
    // The old worker job writes late (mkdir -p out, then its files): it finds no place.
    await expect(writeTranscript(worker.jobs[0]!)).rejects.toThrow();
    expect(await plainFiles()).toEqual([]);

    // A writable open of the library in the same process sweeps `.tmp` too: A's place is skipped.
    await client.close();
    db.close();
    await lib.close();
    ring.clear();
    lib = await openLibrary(join(tmp, "Lib"), deps());
    expect(lib.mode).toBe("read-write");
    ring = new KeyRing();
    repo = await openTestRepo(lib, ring, { scryptN: FAST, actor: "tester" });
    db = openIndex(lib.root);
    expect(repo.isUnlocked(a.pid)).toBe(false);
    expect(await placeOf(dir!)).toBe("held");
    await expect(writeTranscript(worker.jobs[0]!)).rejects.toThrow();
    expect(await plainFiles()).toEqual([]);
  });

  it("13. (R852 1, 2) lock, unlock, lock of the SAME project: the places stay held (the transcription is not run again into its held place); once the worker says the jobs stopped, the tail frees them and the transcription runs again", async () => {
    const { pid, folder, input } = await encryptedInput();
    const worker = await heldWorker(writeTranscript, "slow");
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    const ocr = client.submit(pid, { type: "pdf.ocr", input, inputEncrypted: true, output: join(files, "ocr", "ocr.pdf"), params: {} }).catch((e: unknown) => e);
    const tr = client.submit(pid, { type: "audio.transcribe", input, inputEncrypted: true, output: join(files, "t", "transcript"), params: {}, finish: async () => {} }).catch((e: unknown) => e);
    await until(() => worker.jobs.length === 2 && worker.jobs.every((j) => j.polls > 0));
    const dirs = await workDirs();
    expect(dirs).toHaveLength(2);
    await repo.lockProject(pid);
    expect(await ocr).toBeInstanceOf(ProjectLockedError);
    expect(await tr).toBeInstanceOf(ProjectLockedError);
    expect(worker.jobs.map((j) => j.cancelAsks)).toEqual([1, 1]);
    expect(client.heldKeys).toBe(0);
    for (const d of dirs) expect(await placeOf(d)).toBe("held");

    await repo.unlockProject(pid, "pw");
    let stored = 0;
    const prepare = () => ({ finish: async () => void stored++ });
    // The OCR's line has no job (R850 (A)); the transcription's place is held: neither runs, neither is failed.
    expect(await client.resumePending(pid, { prepare })).toEqual([]);
    expect(worker.jobs).toHaveLength(2);
    for (const d of dirs) expect(await placeOf(d)).toBe("held");
    await repo.lockProject(pid);
    for (const j of worker.jobs) await expect(writeTranscript(j)).rejects.toThrow();
    expect(await plainFiles()).toEqual([]);

    // The worker says the jobs stopped: the tail (no key) removes each empty file; no cancel more.
    worker.stop(worker.jobs[0]!);
    worker.stop(worker.jobs[1]!);
    await client.tailsEnded();
    expect(await workDirs()).toEqual([]);
    expect(worker.jobs.map((j) => j.cancelAsks)).toEqual([1, 1]);

    // Now the transcription runs again at the unlock, once (R142).
    worker.release();
    await repo.unlockProject(pid, "pw");
    expect((await client.resumePending(pid, { prepare })).map((x) => x.error)).toEqual([undefined]);
    expect(stored).toBe(1);
    expect(worker.jobs).toHaveLength(3);
    expect((await journal(pid, folder)).map((j) => [j.kind, j.status, j.error, j.kept])).toEqual([
      ["pdf.ocr", "cancelled", "PROJECT_LOCKED", false],
      ["audio.transcribe", "done", undefined, false],
    ]);
    expect(await workDirs()).toEqual([]);
  });

  it("14. (R852 2, M-3) a lock while the job is being sent, the worker answering AFTER the bound: submit ends at the bound; the tail lets the send finish and sends the ONE cancel by the id that arrives, then frees the place once the worker says it stopped", async () => {
    const { pid, input } = await encryptedInput();
    let t0 = 0;
    const worker = await heldWorker(async (job) => {
      await writeTranscript(job);
      t0 = Date.now();
      await repo.lockProject(pid); // the lock lands while the worker takes the job ...
      await pause(LOCK_CANCEL_BOUND_MS + 300); // ... and it answers only after the bound
    });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    const err = await client.submit(pid, { type: "audio.transcribe", input, inputEncrypted: true, output: join(files, "out", "transcript"), params: {}, finish: async () => {} }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProjectLockedError);
    expect(Date.now() - t0).toBeLessThan(LOCK_CANCEL_BOUND_MS + 300); // not waited for the late answer
    expect(client.heldKeys).toBe(0);
    const [dir] = await workDirs();
    expect(await placeOf(dir!)).toBe("held");
    expect(await plainFiles()).toEqual([]);
    await client.tailsEnded();
    expect(worker.jobs).toHaveLength(1);
    expect(worker.jobs[0]!.cancelAsks).toBe(1); // cancelled by the id that arrived late, once
    expect(worker.jobs[0]!.polls).toBeGreaterThan(0); // asked until it said it stopped
    expect(await workDirs()).toEqual([]);
    expect(await plainFiles()).toEqual([]);
  });

  it("14b. (R852 2) exactly one cancel when the lock lands while the job is being sent and the worker answers WITHIN the bound", async () => {
    const { pid, input } = await encryptedInput();
    const worker = await heldWorker(async (job) => {
      await writeTranscript(job);
      await repo.lockProject(pid);
      await pause(100);
    });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    const err = await client.submit(pid, { type: "audio.transcribe", input, inputEncrypted: true, output: join(files, "out", "transcript"), params: {}, finish: async () => {} }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProjectLockedError);
    await client.tailsEnded();
    expect(worker.jobs[0]!.cancelAsks).toBe(1);
    expect(await workDirs()).toEqual([]);
  });

  it("14c. (R852 2) the tail ends when the client is closed: the place stays held (until the process ends), no cancel more", async () => {
    const { pid, input } = await encryptedInput();
    const worker = await heldWorker(writeTranscript, "slow");
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const run = client.submit(pid, { type: "audio.transcribe", input, inputEncrypted: true, output: join(files, "out", "transcript"), params: {}, finish: async () => {} }).catch((e: unknown) => e);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    const [dir] = await workDirs();
    await repo.lockProject(pid);
    expect(await run).toBeInstanceOf(ProjectLockedError);
    await client.close(); // resolves once the tail has ended
    await client.tailsEnded();
    worker.stop(worker.jobs[0]!);
    await pause(LOCK_TAIL_POLL_MS + 200);
    expect(await placeOf(dir!)).toBe("held");
    expect(worker.jobs[0]!.cancelAsks).toBe(1);
  });

  it("8b. (R852 5, M-4) the caller's abort, THEN the lock, with a worker that answers: exactly one cancel; the caller's outcome stands", async () => {
    const { pid, input } = await encryptedInput();
    const worker = await heldWorker(writeTranscript, "slow");
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    const own = new AbortController();
    const run = client.submit(pid, { type: "audio.transcribe", input, inputEncrypted: true, output: join(files, "out", "transcript"), params: {}, signal: own.signal, finish: async () => {} }).catch((e: unknown) => e);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    own.abort();
    await until(() => worker.jobs[0]!.cancelAsks === 1); // the caller's cancel has reached the worker, which goes on
    await repo.lockProject(pid);
    worker.stop(worker.jobs[0]!);
    const err = await run;
    expect(err).toBeInstanceOf(WorkerJobError);
    expect((err as WorkerJobError).code).toBe("CANCELLED");
    await client.tailsEnded();
    expect(worker.jobs[0]!.cancelAsks).toBe(1);
    expect(await workDirs()).toEqual([]);
  });

  it("15. (R852 3, probe PG) the caller aborts, its cancel hangs (the worker never answers), then the lock: the job has ended and no key copy is left within the bound", async () => {
    const { pid, input } = await encryptedInput();
    const worker = await heldWorker(writeTranscript, "never");
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    const own = new AbortController();
    let settled = false;
    const run = client
      .submit(pid, { type: "audio.transcribe", input, inputEncrypted: true, output: join(files, "out", "transcript"), params: {}, signal: own.signal, finish: async () => {} })
      .catch((e: unknown) => e)
      .finally(() => {
        settled = true;
      });
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    own.abort();
    await until(() => worker.jobs[0]!.cancelAsks === 1); // the caller's cancel is in the air, never answered
    await pause(100);
    expect(settled).toBe(false);
    const t0 = Date.now();
    await repo.lockProject(pid);
    expect(await plainFiles()).toEqual([]);
    await Promise.race([run, pause(LOCK_CANCEL_BOUND_MS + 3_000)]);
    expect(settled).toBe(true);
    expect(Date.now() - t0).toBeLessThan(LOCK_CANCEL_BOUND_MS + 3_000);
    expect(client.heldKeys).toBe(0);
    expect(worker.jobs[0]!.cancelAsks).toBe(1);
  });

  it("16. (R852 4, M-2) a lock in the middle of decrypting a large (endless, generated) input: the decryption stops, the job ends within the bound, no key copy is left", async () => {
    if (process.platform === "win32") return; // a named pipe stands for the large input
    const { pid } = await encryptedInput();
    const { key, keyId } = projectDataKey(repo, pid)!;
    const fifo = join(files, "endless-interview.m4a.enc");
    execFileSync("mkfifo", [fifo]);
    let feeding = true;
    const gen = new Readable({
      read() {
        if (!feeding) return void this.push(null);
        setTimeout(() => this.push(Buffer.alloc(64 * 1024, 0x61)), 1);
      },
    });
    const enc = gen.pipe(encryptStream(Uint8Array.from(key), keyId));
    const sink = createWriteStream(fifo);
    sink.on("error", () => {});
    enc.on("error", () => {});
    enc.pipe(sink);
    onTestFinished(() => {
      feeding = false;
      gen.destroy();
      enc.destroy();
      sink.destroy();
    });
    const worker = await heldWorker(writeTranscript);
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    let settled = false;
    const run = client
      .submit(pid, { type: "audio.transcribe", input: fifo, inputEncrypted: true, output: join(files, "out", "transcript"), params: {}, finish: async () => {} })
      .catch((e: unknown) => e)
      .finally(() => {
        settled = true;
      });
    const decrypted = async () => {
      let n = 0;
      for (const d of await workDirs()) for (const f of await walk(join(temp.copies(), d, "in"))) n += (await stat(join(temp.copies(), d, "in", f)).catch(() => ({ size: 0 }))).size;
      return n;
    };
    await until(async () => (await decrypted()) > 2 * 1024 * 1024); // well into the decryption
    expect(client.heldKeys).toBe(1);
    const t0 = Date.now();
    await repo.lockProject(pid);
    await Promise.race([run, pause(LOCK_CANCEL_BOUND_MS + 3_000)]);
    expect(settled).toBe(true);
    expect(Date.now() - t0).toBeLessThan(LOCK_CANCEL_BOUND_MS + 3_000);
    expect(await run).toBeInstanceOf(ProjectLockedError);
    expect(client.heldKeys).toBe(0);
    expect(worker.jobs).toHaveLength(0);
    expect(await workDirs()).toEqual([]);
  });

  it("17. (R852 7, the review's R15) a job that ended before any lock leaves no listener: a later lock writes no stray empty file", async () => {
    const { pid, input } = await encryptedInput();
    const worker = await heldWorker(writeTranscript);
    worker.release();
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const r = await client.submit(pid, { type: "audio.transcribe", input, inputEncrypted: true, output: join(files, "out", "transcript"), params: {}, finish: async () => {} });
    expect(r.encrypted).toBe(true);
    expect(await workDirs()).toEqual([]);
    await repo.lockProject(pid);
    expect(await workDirs()).toEqual([]);
  });
});

describe("FR-825 follow-up (R857): a job a lock cut is offered again once its place is free and its project unlocked; two more cancels are bounded by the lock", () => {
  const transcribe = (input: string, out: string, signal?: AbortSignal) => ({
    type: "audio.transcribe" as const,
    input,
    inputEncrypted: true,
    output: join(files, out, "transcript"),
    params: {},
    ...(signal ? { signal } : {}),
    finish: async () => {},
  });

  it("18. (R857 3 (i)) lock, unlock BEFORE the worker confirmed, then it confirms: the transcription is offered again once, with no other unlock, and runs once; its place stayed held till then", async () => {
    const { pid, folder, input } = await encryptedInput();
    const worker = await heldWorker(writeTranscript, "slow");
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    const offered = vi.spyOn(client, "resumePending");
    const run = client.submit(pid, transcribe(input, "out")).catch((e: unknown) => e);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    const [dir] = await workDirs();
    await repo.lockProject(pid);
    expect(await run).toBeInstanceOf(ProjectLockedError);
    await repo.unlockProject(pid, "pw");
    // The unlock's own offer (as the service makes it): the place is held, nothing runs, nothing is failed.
    expect(await client.resumePending(pid)).toEqual([]);
    await pause(LOCK_TAIL_POLL_MS + 200);
    expect(await placeOf(dir!)).toBe("held");
    expect(worker.jobs).toHaveLength(1);
    expect(offered).toHaveBeenCalledTimes(1);

    worker.stop(worker.jobs[0]!);
    worker.release();
    await client.tailsEnded();
    expect(offered).toHaveBeenCalledTimes(2);
    expect(offered.mock.calls[1]).toEqual([pid]);
    const again: Awaited<ReturnType<WorkerClient["resumePending"]>> = await offered.mock.results[1]!.value;
    expect(again.map((x) => x.error)).toEqual([undefined]);
    expect(worker.jobs).toHaveLength(2);
    expect(worker.jobs[0]!.cancelAsks).toBe(1);
    expect(await journal(pid, folder)).toEqual([{ kind: "audio.transcribe", status: "done", error: undefined, kept: false }]);
    expect(await workDirs()).toEqual([]);
    expect(await plainFiles()).toEqual([]);
  });

  it("19. (R857 3 (ii)) lock and unlock within the bound, the worker confirming after the unlock: offered again once, runs once", async () => {
    const { pid, folder, input } = await encryptedInput();
    const worker = await heldWorker(writeTranscript, "slow");
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    const offered = vi.spyOn(client, "resumePending");
    const run = client.submit(pid, transcribe(input, "out")).catch((e: unknown) => e);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    const t0 = Date.now();
    await repo.lockProject(pid);
    await repo.unlockProject(pid, "pw");
    // The unlock's own offer: the job is still being ended here (claimed): skipped.
    expect(await client.resumePending(pid)).toEqual([]);
    expect(Date.now() - t0).toBeLessThan(LOCK_CANCEL_BOUND_MS);
    worker.stop(worker.jobs[0]!);
    worker.release();
    expect(await run).toBeInstanceOf(ProjectLockedError);
    await until(() => offered.mock.calls.length === 2);
    expect(offered.mock.calls[1]).toEqual([pid]);
    const again: Awaited<ReturnType<WorkerClient["resumePending"]>> = await offered.mock.results[1]!.value;
    expect(again.map((x) => x.error)).toEqual([undefined]);
    await pause(100);
    expect(offered).toHaveBeenCalledTimes(2);
    expect(worker.jobs).toHaveLength(2);
    expect(await journal(pid, folder)).toEqual([{ kind: "audio.transcribe", status: "done", error: undefined, kept: false }]);
    expect(await workDirs()).toEqual([]);
  });

  it("20. (R857 3 (iii)) the project still locked when the place is freed (by the tail, or at once): nothing is offered, no key is asked for", async () => {
    const { pid, input } = await encryptedInput();
    const worker = await heldWorker(writeTranscript, "slow");
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    const offered = vi.spyOn(client, "resumePending");
    // By the tail.
    const first = client.submit(pid, transcribe(input, "o1")).catch((e: unknown) => e);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    await repo.lockProject(pid);
    expect(await first).toBeInstanceOf(ProjectLockedError);
    worker.stop(worker.jobs[0]!);
    await client.tailsEnded();
    expect(await workDirs()).toEqual([]);
    // At once (the worker confirms within the bound).
    await repo.unlockProject(pid, "pw");
    const second = client.submit(pid, transcribe(input, "o2")).catch((e: unknown) => e);
    await until(() => (worker.jobs[1]?.polls ?? 0) > 0);
    await repo.lockProject(pid);
    worker.stop(worker.jobs[1]!);
    expect(await second).toBeInstanceOf(ProjectLockedError);
    await pause(100);
    expect(await workDirs()).toEqual([]);
    expect(repo.isUnlocked(pid)).toBe(false);
    expect(offered).not.toHaveBeenCalled();
    expect(worker.jobs).toHaveLength(2);
  });

  it("21. (R857 3 (iv)) the client closed before the job's place is freed: nothing is offered", async () => {
    const { pid, input } = await encryptedInput();
    const worker = await heldWorker(writeTranscript, "slow");
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const offered = vi.spyOn(client, "resumePending");
    const run = client.submit(pid, transcribe(input, "out")).catch((e: unknown) => e);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    await repo.lockProject(pid);
    await repo.unlockProject(pid, "pw");
    const closing = client.close();
    worker.stop(worker.jobs[0]!);
    worker.release();
    expect(await run).toBeInstanceOf(ProjectLockedError);
    await closing;
    await pause(100);
    expect(offered).not.toHaveBeenCalled();
    expect(worker.jobs).toHaveLength(1);
  });

  it("22. (R857 3) the unlock's own offer racing the re-offer: the job runs once, never twice at once", async () => {
    const { pid, folder, input } = await encryptedInput();
    let running = 0;
    let most = 0;
    const worker = await heldWorker(async (job) => {
      running++;
      most = Math.max(most, running);
      await writeTranscript(job);
      await pause(50);
      running--;
    }, "slow");
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    const offered = vi.spyOn(client, "resumePending");
    const run = client.submit(pid, transcribe(input, "out")).catch((e: unknown) => e);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    await repo.lockProject(pid);
    await repo.unlockProject(pid, "pw");
    worker.stop(worker.jobs[0]!);
    worker.release();
    expect(await run).toBeInstanceOf(ProjectLockedError);
    const own = client.resumePending(pid); // the unlock's own, at the same moment as the re-offer
    await until(() => offered.mock.calls.length === 2);
    const outs = (await Promise.all([own, ...offered.mock.results.map((r) => r.value)])).flat();
    expect(outs.filter((x) => x.error !== undefined)).toEqual([]);
    expect(new Set(outs.filter((x) => x.result !== undefined).map((x) => x.id)).size).toBe(1);
    expect(worker.jobs).toHaveLength(2);
    expect(most).toBe(1);
    expect(await journal(pid, folder)).toEqual([{ kind: "audio.transcribe", status: "done", error: undefined, kept: false }]);
  });

  it("23. (R857 4) the job not recorded as running: its cancel, never answered, then the lock: settled within the bound plus a margin, no key copy, one cancel in all", async () => {
    const { pid, input } = await encryptedInput();
    const worker = await heldWorker(writeTranscript, "never");
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    const inner = client as unknown as { transition: (...a: unknown[]) => Promise<unknown> };
    const real = inner.transition.bind(client);
    vi.spyOn(inner, "transition").mockImplementation((...a: unknown[]) => (a[1] === "running" ? Promise.reject(new Error("the journal could not be written")) : real(...a)));
    let settled = false;
    const run = client
      .submit(pid, transcribe(input, "out"))
      .catch((e: unknown) => e)
      .finally(() => {
        settled = true;
      });
    await until(() => worker.jobs[0]?.cancelAsks === 1); // its cancel is in the air, never answered
    await pause(100);
    expect(settled).toBe(false);
    expect(client.heldKeys).toBe(1);
    const t0 = Date.now();
    await repo.lockProject(pid);
    await Promise.race([run, pause(LOCK_CANCEL_BOUND_MS + 1_000)]);
    expect(settled).toBe(true);
    expect(Date.now() - t0).toBeLessThan(LOCK_CANCEL_BOUND_MS + 1_000);
    expect(await run).toBeInstanceOf(ProjectLockedError);
    expect(client.heldKeys).toBe(0);
    await pause(200); // the tail has begun
    expect(worker.jobs[0]!.cancelAsks).toBe(1);
    expect(await plainFiles()).toEqual([]);
  });

  it("24. (R857 4) the worker given up (its polls unanswered), its cancel never answered, then the lock: settled within the bound plus a margin, no key copy, one cancel in all", async () => {
    const { pid, input } = await encryptedInput();
    const worker = await heldWorker(writeTranscript, "never", { dropPolls: true });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    let settled = false;
    const run = client
      .submit(pid, transcribe(input, "out"))
      .catch((e: unknown) => e)
      .finally(() => {
        settled = true;
      });
    await until(() => worker.jobs[0]?.cancelAsks === 1); // the give-up cancel is in the air, never answered
    await pause(100);
    expect(settled).toBe(false);
    expect(client.heldKeys).toBe(1);
    const [dir] = await workDirs();
    const t0 = Date.now();
    await repo.lockProject(pid);
    await Promise.race([run, pause(LOCK_CANCEL_BOUND_MS + 1_000)]);
    expect(settled).toBe(true);
    expect(Date.now() - t0).toBeLessThan(LOCK_CANCEL_BOUND_MS + 1_000);
    expect(await run).toBeInstanceOf(ProjectLockedError);
    expect(client.heldKeys).toBe(0);
    await pause(200); // the tail has begun
    expect(worker.jobs[0]!.cancelAsks).toBe(1);
    expect(await plainFiles()).toEqual([]);
    // R866 1 (I-1): the tail gives up on a worker that never answers its status requests; nobody said the job stopped,
    // so the place stays held (the empty file) and the worker's late write still fails.
    await client.tailsEnded();
    expect(await placeOf(dir!)).toBe("held");
    await expect(writeTranscript(worker.jobs[0]!)).rejects.toThrow();
    expect(await plainFiles()).toEqual([]);
    expect(worker.jobs[0]!.cancelAsks).toBe(1);
  });
});

describe("FR-825 second fix round (R866): the place stays held when nobody confirms; a close right after a lock still cancels once; plain projects as before", () => {
  const transcribe = (input: string, out: string, signal?: AbortSignal) => ({
    type: "audio.transcribe" as const,
    input,
    inputEncrypted: true,
    output: join(files, out, "transcript"),
    params: {},
    ...(signal ? { signal } : {}),
    finish: async () => {},
  });
  /** The cancels of a job's work (FR-863: not the acknowledgement of an end the stand-in had answered). */
  const cancels = (w: { requests: string[]; acknowledgements: Set<number> }) => w.requests.filter((r, i) => r.startsWith("POST ") && r.endsWith("/cancel") && !w.acknowledgements.has(i));
  const statusAsks = (w: { requests: string[] }) => w.requests.filter((r) => r.startsWith("GET "));
  /** Nothing rejected unhandled, nothing thrown uncaught, nothing logged, while the test runs. */
  function watchQuiet() {
    const seen: unknown[] = [];
    const onErr = (e: unknown) => void seen.push(e);
    process.on("unhandledRejection", onErr);
    process.on("uncaughtException", onErr);
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m));
    onTestFinished(() => {
      process.off("unhandledRejection", onErr);
      process.off("uncaughtException", onErr);
      for (const l of logs) l.mockRestore();
    });
    return { seen, logged: () => logs.reduce((n, l) => n + l.mock.calls.length, 0) };
  }

  it("24b. (R866 1, I-1) a lock while the job is being sent, the worker cutting the send after the bound: no id, no cancel; the place stays held and the worker's late write fails", async () => {
    const { pid, input } = await encryptedInput();
    const quiet = watchQuiet();
    const worker = await heldWorker(
      async (job) => {
        await writeTranscript(job);
        await repo.lockProject(pid); // the lock lands while the worker takes the job ...
        await pause(LOCK_CANCEL_BOUND_MS + 300); // ... and after the bound it cuts the send
      },
      "ok",
      { dropPost: true },
    );
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    const err = await client.submit(pid, transcribe(input, "out")).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProjectLockedError);
    const [dir] = await workDirs();
    expect(await placeOf(dir!)).toBe("held");
    await until(() => worker.jobs.length === 1); // the send was cut
    await client.tailsEnded();
    expect(cancels(worker)).toEqual([]);
    expect(statusAsks(worker)).toEqual([]);
    expect(await placeOf(dir!)).toBe("held");
    await expect(writeTranscript(worker.jobs[0]!)).rejects.toThrow();
    expect(await plainFiles()).toEqual([]);
    expect(client.heldKeys).toBe(0);
    expect(quiet.seen).toEqual([]);
    expect(quiet.logged()).toBe(0);
  });

  it("25. (R866 2, M-1, probe P1) a lock while the job is being sent, the client closed 100 ms later, the worker answering after 3 s: exactly ONE cancel by the id, no status request; the place stays held; close() did not wait; nothing unhandled, nothing logged", async () => {
    const { pid, input } = await encryptedInput();
    const quiet = watchQuiet();
    let client!: WorkerClient;
    let closing: Promise<void> | undefined;
    let closed = false;
    const worker = await heldWorker(async (job) => {
      await writeTranscript(job);
      await repo.lockProject(pid);
      setTimeout(() => {
        closing = client.close().then(() => {
          closed = true;
        });
      }, 100);
      await pause(3_000);
    });
    client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    const err = await client.submit(pid, transcribe(input, "out")).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProjectLockedError);
    expect(closing).toBeDefined();
    await closing;
    expect(closed).toBe(true); // close() returned before the worker answered the send
    expect(worker.jobs).toHaveLength(0);
    const [dir] = await workDirs();
    expect(await placeOf(dir!)).toBe("held");
    await until(() => cancels(worker).length > 0, 10_000);
    await client.tailsEnded();
    await pause(LOCK_TAIL_POLL_MS + 300);
    expect(cancels(worker)).toEqual(["POST /jobs/h1/cancel"]);
    expect(worker.jobs[0]!.cancelAsks).toBe(1);
    expect(statusAsks(worker)).toEqual([]);
    expect(await placeOf(dir!)).toBe("held"); // nobody confirmed the job stopped
    await expect(writeTranscript(worker.jobs[0]!)).rejects.toThrow();
    expect(await plainFiles()).toEqual([]);
    expect(client.heldKeys).toBe(0);
    expect(quiet.seen).toEqual([]);
    expect(quiet.logged()).toBe(0);
  });

  it("25b. (R866 2) the same order, but the send FAILS (the worker cuts it after 3 s): no cancel (there is no id), no status request; the place stays held", async () => {
    const { pid, input } = await encryptedInput();
    const quiet = watchQuiet();
    let client!: WorkerClient;
    let closing: Promise<void> | undefined;
    const worker = await heldWorker(
      async (job) => {
        await writeTranscript(job);
        await repo.lockProject(pid);
        setTimeout(() => {
          closing = client.close();
        }, 100);
        await pause(3_000);
      },
      "ok",
      { dropPost: true },
    );
    client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    const err = await client.submit(pid, transcribe(input, "out")).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProjectLockedError);
    await closing;
    const [dir] = await workDirs();
    await until(() => worker.jobs.length === 1, 10_000); // the send was cut
    await client.tailsEnded();
    await pause(LOCK_TAIL_POLL_MS + 300);
    expect(cancels(worker)).toEqual([]);
    expect(statusAsks(worker)).toEqual([]);
    expect(await placeOf(dir!)).toBe("held");
    await expect(writeTranscript(worker.jobs[0]!)).rejects.toThrow();
    expect(await plainFiles()).toEqual([]);
    expect(quiet.seen).toEqual([]);
    expect(quiet.logged()).toBe(0);
  });

  it("25c. (R866 2) a lock while the job is being sent, the worker answering after the bound, the client closed AFTER the tail has sent its cancel and begun asking: still exactly one cancel; the place stays held", async () => {
    const { pid, input } = await encryptedInput();
    const quiet = watchQuiet();
    const worker = await heldWorker(async (job) => {
      await writeTranscript(job);
      await repo.lockProject(pid);
      await pause(LOCK_CANCEL_BOUND_MS + 300);
    }, "slow");
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    const err = await client.submit(pid, transcribe(input, "out")).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProjectLockedError);
    const [dir] = await workDirs();
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0, 10_000); // the tail cancelled, and asks how the job stands
    expect(cancels(worker)).toHaveLength(1);
    await pause(LOCK_TAIL_POLL_MS / 2); // between two status requests
    await client.close();
    await client.tailsEnded();
    await pause(LOCK_TAIL_POLL_MS + 300);
    expect(cancels(worker)).toEqual(["POST /jobs/h1/cancel"]);
    expect(await placeOf(dir!)).toBe("held");
    expect(quiet.seen).toEqual([]);
    expect(quiet.logged()).toBe(0);
  });

  it("25d. (R866 2) close() does not wait for a tail that began after it: a close still waiting for another job's write when the bound ends returns once that write is done, before the late cancel is sent", async () => {
    const a = await encryptedInput("A");
    const { project: p } = await repo.createProject({ name: "P", governanceYaml: "identifiability:\n  containsIdentifiable: false\nencryption:\n  atRest: optional\ncaptureMethods: [manual_upload]\n", encryption: { enabled: false } });
    const plainInput = join(files, "plain.m4a");
    await writeFile(plainInput, `audio bytes ${IN_MARK}`);
    const quiet = watchQuiet();
    let client!: WorkerClient;
    let closing: Promise<void> | undefined;
    const worker = await heldWorker(async (job) => {
      await writeTranscript(job);
      if (job.body.input === plainInput) {
        job.released = true; // the plain project's job ends at once ...
        return;
      }
      await repo.lockProject(a.pid); // ... A's is locked while it is being sent, and answered after 3 s
      setTimeout(() => {
        closing = client.close();
      }, 100);
      await pause(3_000);
    });
    client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    // The plain project's job is held in its finish step (a write the close waits for).
    let entered!: () => void;
    const inFinish = new Promise<void>((r) => (entered = r));
    let letGo!: () => void;
    const held = new Promise<void>((r) => (letGo = r));
    const plain = client
      .submit(p.id, { type: "audio.transcribe", input: plainInput, output: join(files, "p", "transcript"), params: {}, finish: async () => { entered(); await held; } })
      .catch((e: unknown) => e);
    await inFinish;
    const err = await client.submit(a.pid, transcribe(a.input, "a")).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProjectLockedError); // the bound has ended: A's tail has begun, after the close
    expect(closing).toBeDefined();
    letGo();
    await closing;
    expect(cancels(worker)).toEqual([]); // the close did not wait for the late tail (A's send is not answered yet)
    await plain;
    await until(() => cancels(worker).length > 0, 10_000);
    await client.tailsEnded();
    expect(cancels(worker)).toEqual(["POST /jobs/h2/cancel"]);
    expect(await placeOf((await workDirs())[0]!)).toBe("held");
    expect(quiet.seen).toEqual([]);
    expect(quiet.logged()).toBe(0);
  });

  /** A stand-in whose POST handler locks the project and then waits for `answer` before it answers (or cuts) the send. */
  async function sendHeldOpen(pid: string, cancelMode: CancelMode, opts: { dropPost?: boolean; cancelAnswerMs?: number } = {}) {
    let answer!: () => void;
    const gate = new Promise<void>((r) => (answer = r));
    const worker = await heldWorker(
      async (job) => {
        await writeTranscript(job);
        await repo.lockProject(pid);
        await gate;
      },
      cancelMode,
      opts,
    );
    onTestFinished(() => answer());
    return { worker, answer };
  }

  it("27. (R869 1) a lock while the job is being sent, the bound passed and the tail begun, THEN the close, the send answered 1 s later: close() had returned, exactly ONE cancel by the id, no status request; the place held; quiet; no key copy", async () => {
    const { pid, input } = await encryptedInput();
    const quiet = watchQuiet();
    const { worker, answer } = await sendHeldOpen(pid, "ok");
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    const err = await client.submit(pid, transcribe(input, "out")).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProjectLockedError); // the bound has passed: the tail has begun, the send still pending
    const [dir] = await workDirs();
    await client.close();
    expect(worker.jobs).toHaveLength(0); // close() returned before the send was answered
    setTimeout(answer, 1_000);
    await until(() => cancels(worker).length > 0, 10_000);
    await client.tailsEnded();
    await pause(LOCK_TAIL_POLL_MS + 300);
    expect(cancels(worker)).toEqual(["POST /jobs/h1/cancel"]);
    expect(statusAsks(worker)).toEqual([]);
    expect(await placeOf(dir!)).toBe("held");
    await expect(writeTranscript(worker.jobs[0]!)).rejects.toThrow();
    expect(await plainFiles()).toEqual([]);
    expect(client.heldKeys).toBe(0);
    expect(quiet.seen).toEqual([]);
    expect(quiet.logged()).toBe(0);
  });

  it("27b. (R869 1) the same order, but the send FAILS after the close: no cancel, no status request; the place held", async () => {
    const { pid, input } = await encryptedInput();
    const quiet = watchQuiet();
    const { worker, answer } = await sendHeldOpen(pid, "ok", { dropPost: true });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    const err = await client.submit(pid, transcribe(input, "out")).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProjectLockedError);
    const [dir] = await workDirs();
    await client.close();
    expect(worker.jobs).toHaveLength(0);
    setTimeout(answer, 1_000);
    await until(() => worker.jobs.length === 1, 10_000); // the send was cut
    await client.tailsEnded();
    await pause(LOCK_TAIL_POLL_MS + 300);
    expect(cancels(worker)).toEqual([]);
    expect(statusAsks(worker)).toEqual([]);
    expect(await placeOf(dir!)).toBe("held");
    await expect(writeTranscript(worker.jobs[0]!)).rejects.toThrow();
    expect(quiet.seen).toEqual([]);
    expect(quiet.logged()).toBe(0);
  });

  it("27c. (R869 1) a close that lands while the tail's one cancel is being answered slowly (the only request in flight): the cancel is not cut, no second cancel, no status request; close() did not wait for it; the place held", async () => {
    const { pid, input } = await encryptedInput();
    const quiet = watchQuiet();
    const { worker, answer } = await sendHeldOpen(pid, "slow", { cancelAnswerMs: 1_000 });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    const err = await client.submit(pid, transcribe(input, "out")).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProjectLockedError);
    const [dir] = await workDirs();
    answer(); // the send is answered after the bound: the tail sends its cancel by the id
    await until(() => cancels(worker).length === 1, 10_000);
    await pause(100); // the cancel is on its way, being answered slowly
    expect(worker.cancelOutcomes).toEqual([]);
    await client.close();
    expect(worker.cancelOutcomes).toEqual([]); // close() returned while the cancel was still unanswered
    await until(() => worker.cancelOutcomes.length === 1, 10_000);
    await client.tailsEnded();
    await pause(LOCK_TAIL_POLL_MS + 300);
    expect(worker.cancelOutcomes).toEqual(["answered"]);
    expect(cancels(worker)).toEqual(["POST /jobs/h1/cancel"]);
    expect(statusAsks(worker)).toEqual([]);
    expect(await placeOf(dir!)).toBe("held");
    expect(quiet.seen).toEqual([]);
    expect(quiet.logged()).toBe(0);
  });

  it("26. (R866 3, M-2, probe P2) a project that is NOT encrypted: the caller cancels, the worker never answers the cancel: still waiting 3.5 s later (no poll since), no held name, no tail, a real folder; it settles when the worker goes", async () => {
    const { project } = await repo.createProject({ name: "P", governanceYaml: "identifiability:\n  containsIdentifiable: false\nencryption:\n  atRest: optional\ncaptureMethods: [manual_upload]\n", encryption: { enabled: false } });
    const input = join(files, "plain.m4a");
    await writeFile(input, `audio bytes ${IN_MARK}`);
    const worker = await heldWorker(writeTranscript, "never");
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    const own = new AbortController();
    let settled = false;
    const run = client
      .submit(project.id, { type: "audio.transcribe", input, output: join(files, "out", "transcript"), params: {}, signal: own.signal, finish: async () => {} })
      .catch((e: unknown) => e)
      .finally(() => {
        settled = true;
      });
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    const [dir] = await workDirs();
    own.abort();
    await until(() => worker.jobs[0]!.cancelAsks === 1);
    const polls = worker.jobs[0]!.polls;
    await pause(3_500);
    expect(settled).toBe(false);
    expect(worker.jobs[0]!.polls).toBe(polls); // still waiting on its cancel, as before: not given up after a bound
    expect(heldTemp.has(dir!)).toBe(false);
    expect((client as unknown as { tails: Set<unknown> }).tails.size).toBe(0);
    expect(await placeOf(dir!)).toBe("folder");
    await worker.close(); // the worker goes
    await until(() => settled, 10_000);
    expect(await run).toBeInstanceOf(WorkerUnavailableError);
    expect(heldTemp.has(dir!)).toBe(false);
    expect(await workDirs()).toEqual([]);
  });
});

describe("FR-825 point 4: an encrypted project's transcript in memory", () => {
  afterEach(() => {
    publishSeams.afterFile = undefined;
  });

  const PLAIN_GOV = "identifiability:\n  containsIdentifiable: false\nencryption:\n  atRest: optional\ncaptureMethods: [manual_upload]\n";

  /** A project (encrypted unless asked) with one source whose recording (holding IN_MARK) is stored in it. */
  async function recording(name = "R", encrypted = true) {
    const { project } = await repo.createProject({
      name,
      governanceYaml: encrypted ? "captureMethods: [manual_upload]\n" : PLAIN_GOV,
      encryption: encrypted ? { enabled: true, passphrase: "pw" } : { enabled: false },
    });
    const audio = join(tmp, "scratch", randomUUID(), "talk.mp3");
    await mkdir(join(audio, ".."), { recursive: true });
    await writeFile(audio, `audio bytes ${IN_MARK}`);
    const kitLike = { repo, clock: { now: new Date() } } as unknown as Kit;
    const sf = await addSource(kitLike, project, { type: "audio" as never, title: "Talk", files: [{ path: audio, role: "original", handling: "copy" }] });
    return { pid: project.id, folder: project.folder, sid: sf.source.id };
  }

  /** Every audit entry of the project, parsed, and the raw text of its audit files. */
  async function audit(folder: string) {
    const dir = join(lib.root, folder, "audit");
    let raw = "";
    for (const f of (await readdir(dir)).sort()) raw += await readFile(join(dir, f), "utf8");
    const events = raw.split("\n").filter(Boolean).map((l) => JSON.parse(l) as { action: string; details?: Record<string, unknown> });
    return { raw, events, stores: events.filter((e) => e.action === "store" && e.details?.op === "asset.derive") };
  }

  /** The newest journal line of job `id`. */
  async function recordOf(pid: string, folder: string, id: string) {
    const parsed = await readJobJournal(lib.root, folder, pid, projectDataKey(repo, pid));
    return parsed.records.get(id);
  }

  const versionsOf = async (pid: string, sid: string) => transcriptVersions(await repo.getSource(pid, sid));
  const keyOf = (pid: string) => {
    const k = projectDataKey(repo, pid)!;
    return (id: string) => (id === k.keyId ? k.key : undefined);
  };
  /** The stored transcript's two files, decrypted (or read) by name. */
  async function storedTexts(pid: string, sid: string): Promise<Record<string, Buffer>> {
    const out: Record<string, Buffer> = {};
    for (const a of await versionsOf(pid, sid)) {
      const raw = await readFile(join(lib.root, ...a.path.split("/")));
      out[a.mime === "text/vtt" ? "transcript.vtt" : "segments.json"] = a.encrypted ? await decryptBytes(keyOf(pid), raw) : raw;
    }
    return out;
  }

  it("28. an encrypted transcription: nothing of the transcript is ever plain under the library, nor in the private folder", async () => {
    const { pid, folder, sid } = await recording();
    const worker = await heldWorker(transcriptInMemory);
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    const id = randomUUID();
    const job = await transcriptionJob(repo, pid, sid, {}, { id });
    const atSeams: unknown[] = [];
    publishSeams.afterFile = async () => void atSeams.push(await plainFiles(lib.root, [OUT_MARK]));
    let finishes = 0;
    let inFinish: unknown;
    let recorded: Record<string, unknown> | undefined;
    const sealed: Record<string, Buffer> = {};
    const modes: Record<string, string> = {};
    const run = client.submit(pid, {
      ...job,
      finish: async (r) => {
        finishes++;
        inFinish = await plainFiles(lib.root, [OUT_MARK]);
        recorded = (await recordOf(pid, folder, id))?.job?.params;
        for (const f of r.files) {
          sealed[basename(f)] = await readFile(f);
          modes[basename(f)] = ((await stat(f)).mode & 0o777).toString(8);
        }
        await job.finish!(r);
      },
    });
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    // (a) the worker is asked for the text.
    expect(worker.jobs[0]!.body.params.returnText).toBe(true);
    // (b) nothing plain while the job is held ...
    expect(await plainFiles(lib.root, [OUT_MARK])).toEqual([]);
    worker.release();
    const r = await run;
    // ... at each sealed file, inside finish, after submit.
    expect(atSeams).toEqual([[], []]);
    expect(inFinish).toEqual([]);
    expect(await plainFiles(lib.root, [OUT_MARK])).toEqual([]);
    // (c) sealed, the stand-in's exact text.
    expect(r.encrypted).toBe(true);
    expect(r.files.map((f) => basename(f)).sort()).toEqual(["segments.json", "transcript.vtt"]);
    for (const name of ["segments.json", "transcript.vtt"] as const) {
      expect(sealed[name]!.subarray(0, MAGIC.length).equals(MAGIC)).toBe(true);
      expect((await decryptBytes(keyOf(pid), sealed[name]!)).toString("utf8")).toBe(MEMORY_TEXTS[name]);
    }
    // F3 (R28 fix round): each sealed file is the owner's alone (0600), as the decrypted input is in test 1.
    if (process.platform !== "win32") expect(modes).toEqual({ "segments.json": "600", "transcript.vtt": "600" });
    const stored = await storedTexts(pid, sid);
    expect(Object.keys(stored).sort()).toEqual(["segments.json", "transcript.vtt"]);
    for (const name of ["segments.json", "transcript.vtt"] as const) expect(stored[name]!.toString("utf8")).toBe(MEMORY_TEXTS[name]);
    // (d) the journal never records the parameter.
    expect(recorded).toEqual(job.params);
    expect(recorded).not.toHaveProperty("returnText");
    // (e) one finish, one governed store naming both files, done once, the work folder gone.
    expect(finishes).toBe(1);
    const { stores } = await audit(folder);
    expect(stores).toHaveLength(1);
    expect((stores[0]!.details as { files?: unknown[] }).files).toHaveLength(2);
    expect(await journal(pid, folder)).toEqual([{ kind: "audio.transcribe", status: "done", error: undefined, kept: false }]);
    expect(await workDirs()).toEqual([]);
  });

  it("29. a plain project's transcription is as before", async () => {
    const { pid, sid } = await recording("P", false);
    const worker = await heldWorker(transcriptInMemory);
    worker.release();
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    const job = await transcriptionJob(repo, pid, sid, {}, { id: randomUUID() });
    const moved: Record<string, string> = {};
    const r = (await client
      .submit(pid, {
        ...job,
        finish: async (res) => {
          for (const f of res.files) moved[basename(f)] = await readFile(f, "utf8");
          await job.finish!(res);
        },
      })
      .catch((e: unknown) => e)) as JobResult;
    expect(worker.jobs[0]!.body.params).not.toHaveProperty("returnText");
    expect(r).not.toBeInstanceOf(Error);
    expect(r.encrypted).toBe(false);
    // The worker's files, moved from `out/` as they were.
    expect(Object.keys(moved).sort()).toEqual(["segments.json", "transcript.vtt"]);
    expect(moved["transcript.vtt"]).toContain(OUT_MARK);
    const stored = await storedTexts(pid, sid);
    expect(stored["transcript.vtt"]!.toString("utf8")).toBe(moved["transcript.vtt"]);
    expect(stored["segments.json"]!.toString("utf8")).toBe(moved["segments.json"]);
  });

  it("30. the sealed files are the worker's text byte for byte", async () => {
    const { pid, sid } = await recording();
    const texts = {
      "segments.json": JSON.stringify([{ start: 0, end: 1, text: `Café naïve Größe ${OUT_MARK}` }, { start: 1, end: 2, text: "مرحبا بالعالم שלום 🎙️ line\rreturn" }]),
      "transcript.vtt": `WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nCafé naïve Größe ${OUT_MARK}\n\n00:00:01.000 --> 00:00:02.000\nمرحبا بالعالم שלום 🎙️ line\rreturn\n`,
    };
    const worker = await heldWorker(async (job) => {
      if (job.body.params.returnText === true) job.texts = texts;
    });
    worker.release();
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    await client.submit(pid, await transcriptionJob(repo, pid, sid, {}, { id: randomUUID() }));
    const versions = await versionsOf(pid, sid);
    expect(versions).toHaveLength(2);
    for (const a of versions) {
      const name = a.mime === "text/vtt" ? "transcript.vtt" : "segments.json";
      const want = Buffer.from(texts[name], "utf8");
      const got = await decryptBytes(keyOf(pid), await readFile(join(lib.root, ...a.path.split("/"))));
      expect(got.equals(want)).toBe(true);
      expect(a.sha256).toBe(createHash("sha256").update(want).digest("hex"));
      expect(a.bytes).toBe(want.length);
    }
  });

  it("31. a lock after the first sealed text (publishSeams.afterFile): nothing plain, nothing published, no finish; cancelled-locked and kept; the unlock runs it again once and stores once", async () => {
    const { pid, folder, sid } = await recording();
    const worker = await heldWorker(transcriptInMemory);
    worker.release();
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    const job = await transcriptionJob(repo, pid, sid, {}, { id: randomUUID() });
    // Published outside the job's own work folder (as a capture's transcript is), so that what was written is seen.
    const finalBase = join(files, "e31", "transcript");
    let locking: Promise<void> | undefined;
    let atLock: unknown;
    publishSeams.afterFile = async () => {
      if (locking) return;
      expect(await walk(finalBase)).toEqual(["segments.json"]);
      locking = repo.lockProject(pid);
      atLock = await plainFiles(lib.root, [OUT_MARK]);
      // The next write fails (as a full disk or a removed folder would): what was written must still be removed.
      await mkdir(join(finalBase, "transcript.vtt"));
    };
    let finished = 0;
    const err = await client.submit(pid, { ...job, output: finalBase, finish: async () => void finished++ }).catch((e: unknown) => e);
    await locking;
    expect(err).toBeInstanceOf(ProjectLockedError);
    expect(atLock).toEqual([]);
    expect(await walk(finalBase)).toEqual([]);
    expect(await plainFiles(lib.root, [OUT_MARK])).toEqual([]);
    expect(finished).toBe(0);
    await repo.unlockProject(pid, "pw");
    expect(await journal(pid, folder)).toEqual([{ kind: "audio.transcribe", status: "cancelled", error: "PROJECT_LOCKED", kept: true }]);
    publishSeams.afterFile = undefined;
    const out = await client.resumePending(pid, { prepare: (rec) => transcriptionRerun(repo, rec) });
    expect(out.map((o) => o.error)).toEqual([undefined]);
    expect(worker.jobs).toHaveLength(2);
    expect(worker.jobs[1]!.body.params.returnText).toBe(true);
    expect(await versionsOf(pid, sid)).toHaveLength(2);
    expect((await audit(folder)).stores).toHaveLength(1);
    expect(await plainFiles(lib.root, [OUT_MARK])).toEqual([]);
  });

  it("32. a lock that lands as the done answer arrives (before the texts are taken): nothing written, nothing plain; cancelled-locked and kept", async () => {
    const { pid, folder, sid } = await recording();
    const worker = await heldWorker(transcriptInMemory);
    worker.release();
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    const job = await transcriptionJob(repo, pid, sid, {}, { id: randomUUID() });
    const finalBase = join(files, "e32", "transcript");
    const atSeams: unknown[] = [];
    publishSeams.afterFile = async () => void atSeams.push(await plainFiles(lib.root, [OUT_MARK]));
    let locking: Promise<void> | undefined;
    // F4 (R28 fix round): no look is taken "at the lock": the lock has no awaited hook, so a walk started here would run
    // on beside the job. Nothing being sealed at all (`atSeams`) and nothing plain afterwards are the guards.
    const err = await client
      .submit(pid, {
        ...job,
        output: finalBase,
        finish: async () => {},
        // The worker's done answer (progress 1) is the moment: the job ended, its texts are in the answer.
        onProgress: (p) => {
          if (p === 1 && !locking) locking = repo.lockProject(pid);
        },
      })
      .catch((e: unknown) => e);
    await locking;
    expect(err).toBeInstanceOf(ProjectLockedError);
    expect(atSeams).toEqual([]);
    expect(await walk(finalBase)).toEqual([]);
    expect(await plainFiles(lib.root, [OUT_MARK])).toEqual([]);
    await repo.unlockProject(pid, "pw");
    expect(await journal(pid, folder)).toEqual([{ kind: "audio.transcribe", status: "cancelled", error: "PROJECT_LOCKED", kept: true }]);
  });

  it("33. a malformed texts answer is refused before anything is written", async () => {
    const { pid, folder, sid } = await recording();
    let next: unknown;
    const worker = await heldWorker(async (job) => {
      job.texts = next;
    });
    worker.release();
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    const cases: Array<[string, unknown]> = [
      ["a third key", { ...MEMORY_TEXTS, "../../escape.txt": OUT_MARK }],
      ["another name for one", { "segments.json": MEMORY_TEXTS["segments.json"], "other.txt": MEMORY_TEXTS["transcript.vtt"] }],
      ["a number as a value", { "segments.json": 5, "transcript.vtt": MEMORY_TEXTS["transcript.vtt"] }],
      ["an array", [MEMORY_TEXTS["segments.json"], MEMORY_TEXTS["transcript.vtt"]]],
      ["a string", MEMORY_TEXTS["transcript.vtt"]],
      ["null", null],
    ];
    for (const [what, texts] of cases) {
      next = texts;
      const id = randomUUID();
      const before = await snapshot();
      const err = await client.submit(pid, await transcriptionJob(repo, pid, sid, {}, { id })).catch((e: unknown) => e);
      expect(err, what).toBeInstanceOf(WorkerJobError);
      expect((err as WorkerJobError).code, what).toBe("FAILED");
      // Nothing changed in the library but the job's journal, the run's audit entry (its allow) and the index.
      const after = await snapshot();
      expect(changed(before, after).filter((k) => !k.endsWith("/jobs/journal.jsonl") && !k.includes("/audit/") && !k.startsWith("library.sqlite")), what).toEqual([]);
      expect((await walk(tmp)).filter((f) => f.endsWith("escape.txt")), what).toEqual([]);
      expect(await versionsOf(pid, sid), what).toEqual([]);
      expect((await audit(folder)).stores, what).toEqual([]);
      const rec = await recordOf(pid, folder, id);
      expect([rec?.status, rec?.error], what).toEqual(["failed", "FAILED"]);
      expect(await plainFiles(lib.root, [OUT_MARK]), what).toEqual([]);
    }
    expect(await workDirs()).toEqual([]);
  });

  it("34. only one of the two texts: nothing stored (both or neither)", async () => {
    const { pid, folder, sid } = await recording();
    const worker = await heldWorker(async (job) => {
      job.texts = { "transcript.vtt": MEMORY_TEXTS["transcript.vtt"] };
    });
    worker.release();
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    const id = randomUUID();
    const err = await client.submit(pid, await transcriptionJob(repo, pid, sid, {}, { id })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WorkerJobError);
    expect((err as WorkerJobError).code).toBe("FAILED");
    expect(await versionsOf(pid, sid)).toEqual([]);
    expect((await audit(folder)).stores).toEqual([]);
    expect((await recordOf(pid, folder, id))?.status).toBe("failed");
  });

  it("35. asked, answered done with neither text nor files: failed, not done, not pending", async () => {
    const { pid, folder, sid } = await recording();
    const worker = await heldWorker(async () => {}); // a worker that hands nothing over
    worker.release();
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    const id = randomUUID();
    const err = await client.submit(pid, await transcriptionJob(repo, pid, sid, {}, { id })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WorkerJobError);
    expect((err as WorkerJobError).code).toBe("FAILED");
    const rec = await recordOf(pid, folder, id);
    expect([rec?.status, rec?.error]).toEqual(["failed", "FAILED"]);
    expect(await versionsOf(pid, sid)).toEqual([]);
    expect(await client.resumePending(pid, { prepare: (r) => transcriptionRerun(repo, r) })).toEqual([]);
    expect(worker.jobs).toHaveLength(1);
  });

  it("36. a worker that ignores returnText still gives a stored transcript", async () => {
    const { pid, folder, sid } = await recording();
    const worker = await heldWorker(writeTranscript); // writes its files whatever it is asked
    worker.release();
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    const r = await client.submit(pid, await transcriptionJob(repo, pid, sid, {}, { id: randomUUID() }));
    expect(worker.jobs[0]!.body.params.returnText).toBe(true);
    expect(r.encrypted).toBe(true);
    const versions = await versionsOf(pid, sid);
    expect(versions).toHaveLength(2);
    expect(versions.every((a) => a.encrypted)).toBe(true);
    const stored = await storedTexts(pid, sid);
    expect(stored["transcript.vtt"]!.toString("utf8")).toContain(OUT_MARK);
    expect(stored["segments.json"]!.toString("utf8")).toContain(OUT_MARK);
    expect(await journal(pid, folder)).toEqual([{ kind: "audio.transcribe", status: "done", error: undefined, kept: false }]);
    expect(await plainFiles(lib.root, [OUT_MARK])).toEqual([]);
  });

  it("37. text answered in a plain project is refused", async () => {
    const { pid, folder, sid } = await recording("P", false);
    const worker = await heldWorker(async (job) => {
      await writeTranscript(job);
      job.texts = { ...MEMORY_TEXTS }; // not asked for
    });
    worker.release();
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    const id = randomUUID();
    const err = await client.submit(pid, await transcriptionJob(repo, pid, sid, {}, { id })).catch((e: unknown) => e);
    expect(worker.jobs[0]!.body.params).not.toHaveProperty("returnText");
    expect(err).toBeInstanceOf(WorkerJobError);
    expect((err as WorkerJobError).code).toBe("FAILED");
    expect(await versionsOf(pid, sid)).toEqual([]);
    expect((await audit(folder)).stores).toEqual([]);
    expect((await recordOf(pid, folder, id))?.status).toBe("failed");
  });

  it("38. the text reaches neither the result's meta, the journal, the index nor the audit log", async () => {
    const { pid, folder, sid } = await recording();
    const meta = { model: "small", detectedLanguages: ["en"], durationSec: 1, flaggedCount: 0 };
    const worker = await heldWorker(async (job) => {
      await transcriptInMemory(job);
      job.meta = meta;
    });
    worker.release();
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    const id = randomUUID();
    const r = await client.submit(pid, await transcriptionJob(repo, pid, sid, {}, { id }));
    expect(JSON.stringify(r.meta)).not.toContain(OUT_MARK);
    expect(Object.keys(r.meta).sort()).toEqual(Object.keys(meta).sort());
    const parsed = await readJobJournal(lib.root, folder, pid, projectDataKey(repo, pid));
    expect(JSON.stringify([...parsed.records.values()])).not.toContain(OUT_MARK);
    expect(JSON.stringify(db.prepare("SELECT * FROM jobs").all())).not.toContain(OUT_MARK);
    expect((await audit(folder)).raw).not.toContain(OUT_MARK);
    expect(await versionsOf(pid, sid)).toHaveLength(2);
  });

  it("39. two transcriptions of one project, then a lock: both cut, one cancel each, nothing plain; both run again once at the unlock and are stored once each", async () => {
    const { pid, folder, sid } = await recording();
    const worker = await heldWorker(transcriptInMemory);
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());
    const a = client.submit(pid, await transcriptionJob(repo, pid, sid, {}, { id: randomUUID() })).catch((e: unknown) => e);
    const b = client.submit(pid, await transcriptionJob(repo, pid, sid, {}, { id: randomUUID() })).catch((e: unknown) => e);
    await until(() => worker.jobs.length === 2 && worker.jobs.every((j) => j.polls > 0));
    await repo.lockProject(pid);
    expect(await plainFiles(lib.root, [OUT_MARK])).toEqual([]);
    expect(await a).toBeInstanceOf(ProjectLockedError);
    expect(await b).toBeInstanceOf(ProjectLockedError);
    expect(worker.jobs.map((j) => j.cancelAsks)).toEqual([1, 1]);
    await repo.unlockProject(pid, "pw");
    worker.release();
    const out = await client.resumePending(pid, { prepare: (rec) => transcriptionRerun(repo, rec) });
    expect(out.map((o) => o.error)).toEqual([undefined, undefined]);
    expect(worker.jobs).toHaveLength(4);
    expect(worker.jobs.slice(2).map((j) => j.body.params.returnText)).toEqual([true, true]);
    expect((await audit(folder)).stores).toHaveLength(2);
    expect(await versionsOf(pid, sid)).toHaveLength(4);
    expect(await plainFiles(lib.root, [OUT_MARK])).toEqual([]);
    expect(await workDirs()).toEqual([]);
  });

  it("40. what a crash would leave: nothing of the transcript plain at any seam, only sealed files to sweep; the rerun asks for the text again and stores once", async () => {
    const { pid, folder, sid } = await recording();
    const worker = await heldWorker(transcriptInMemory);
    worker.release();
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const id = randomUUID();
    const job = await transcriptionJob(repo, pid, sid, {}, { id });
    const atSeams: unknown[] = [];
    let atAnswer: Promise<unknown> | undefined;
    publishSeams.afterFile = async () => void atSeams.push(await plainFiles(lib.root, [OUT_MARK]));
    const left = `worker-sealed-${randomUUID()}`;
    const err = await client
      .submit(pid, {
        ...job,
        onProgress: (p) => {
          if (p === 1) atAnswer = plainFiles(lib.root, [OUT_MARK]);
        },
        finish: async () => {
          atSeams.push(await plainFiles(lib.root, [OUT_MARK]));
          // The state a crash at this moment (before the store) leaves in the library: the job's folder for its sealed
          // result, no job holding it (the decrypted input lies in the private folder, decision 38 b).
          expect(await workDirs()).toEqual([`worker-${id}`, `worker-sealed-${id}`]);
          await cp(join(lib.root, ".tmp", `worker-sealed-${id}`), join(lib.root, ".tmp", left), { recursive: true });
          throw new JobInterruptedError();
        },
      })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(JobInterruptedError);
    expect(await atAnswer).toEqual([]);
    expect(atSeams).toEqual([[], [], []]);
    await client.close();
    // Only sealed files are left behind.
    expect((await walk(join(lib.root, ".tmp", left))).sort()).toEqual(["transcript/segments.json", "transcript/transcript.vtt"]);
    expect(await plainFiles(lib.root, [OUT_MARK])).toEqual([]);
    expect((await recordOf(pid, folder, id))?.status).toBe("running");

    // The next writable opening sweeps the leftover; the rerun asks for the text again and stores once.
    db.close();
    await lib.close();
    ring.clear();
    lib = await openLibrary(join(tmp, "Lib"), deps());
    expect(lib.mode).toBe("read-write");
    ring = new KeyRing();
    repo = await openTestRepo(lib, ring, { scryptN: FAST, actor: "tester" });
    db = openIndex(lib.root);
    expect(await workDirs()).toEqual([]);
    await repo.unlockProject(pid, "pw");
    const again = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => again.close());
    const out = await again.resumePending(pid, { prepare: (rec) => transcriptionRerun(repo, rec) });
    expect(out.map((o) => o.error)).toEqual([undefined]);
    expect(worker.jobs).toHaveLength(2);
    expect(worker.jobs[1]!.body.params.returnText).toBe(true);
    expect((await audit(folder)).stores).toHaveLength(1);
    expect(await versionsOf(pid, sid)).toHaveLength(2);
    expect(await plainFiles(lib.root, [OUT_MARK])).toEqual([]);
  });

  it("41. a job not asked for text and answered done with an empty output is done as before (a plain project's transcription; an encrypted project's capture download)", async () => {
    const worker = await heldWorker(async () => {}); // a worker that writes nothing and hands nothing over
    worker.release();
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    closers.push(() => client.close());

    // (1) A plain project's transcription.
    const plain = await recording("P", false);
    const id1 = randomUUID();
    const job1 = await transcriptionJob(repo, plain.pid, plain.sid, {}, { id: id1 });
    let finished1: string[] | undefined;
    const r1 = (await client.submit(plain.pid, { ...job1, finish: async (r) => void (finished1 = r.files) }).catch((e: unknown) => e)) as JobResult;
    expect(worker.jobs[0]!.body.params).not.toHaveProperty("returnText");
    expect(r1).not.toBeInstanceOf(Error);
    expect(r1.files).toEqual([]);
    expect(finished1).toEqual([]);
    expect((await recordOf(plain.pid, plain.folder, id1))?.status).toBe("done");

    // (2) An encrypted project's job of another type (a capture download).
    const { pid, folder } = await encryptedInput("E41");
    const id2 = randomUUID();
    const r2 = (await client
      .submit(pid, { id: id2, type: "capture.download", input: "https://www.youtube.com/watch?v=abc", output: join(files, "cap41"), params: { tool: "yt-dlp" }, finish: async () => {} })
      .catch((e: unknown) => e)) as JobResult;
    expect(worker.jobs[1]!.body.params).not.toHaveProperty("returnText");
    expect(r2).not.toBeInstanceOf(Error);
    expect(r2.files).toEqual([]);
    expect(r2.encrypted).toBe(true);
    expect((await recordOf(pid, folder, id2))?.status).toBe("done");
  });
});
