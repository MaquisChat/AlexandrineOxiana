/**
 * FR-825: the lock of an ENCRYPTED project ends every worker job of that project, at the level of the ENGINE
 * (`WorkerClient.submit`; `repo.lockProject`). While the job runs on an unlocked project, the decrypted input and the
 * worker's outputs lie in `.tmp/worker-<id>/` (needed: the worker's tools cannot read sealed files). At the lock the
 * wait for the job ends, the worker is asked once to cancel, and the job's whole working folder is removed before
 * `lockProject` has returned; whatever the worker still writes does not land readable under the library's folder. A
 * job cut by a lock publishes nothing; its one write is R142's sealed cancelled-locked line. A project that is not
 * encrypted, and an encrypted project that stays unlocked, are untouched.
 *
 * The worker is an in-process stand-in that HOLDS its job (it answers "running" until released) and writes its outputs
 * as the real worker does, in the clear, into the `out` folder it is given. Every file under the library's folder is
 * read at each seam (as FR-821's sealed-capture test does).
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeyRing } from "./crypto/keys.js";
import type { Deps } from "./deps.js";
import { openIndex, type IndexDb } from "./index/db.js";
import { readJobJournal } from "./job-journal.js";
import { createLibrary, openLibrary, type Library } from "./library.js";
import { ProjectLockedError, type Repo } from "./repo/index.js";
import { encryptBytes } from "./repo/io.js";
import { projectDataKey } from "./repo/repo.js";
import { openTestRepo } from "./repo/testing.js";
import { LOCK_CANCEL_BOUND_MS, WorkerClient, WorkerJobError, type JobResult } from "./worker-client.js";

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
  cancelled: boolean;
  released: boolean;
}

/**
 * How the stand-in meets a cancel: "ok" ends the job "cancelled" at once; "never" never answers the cancel, nor any
 * poll after it; "writeAfter" answers the cancel, then goes on writing its outputs into its `out` path (making the
 * folders again) before it reports the job cancelled.
 */
type CancelMode = "ok" | "never" | "writeAfter";

/** A media worker stand-in that holds each job (status "running") until released; a cancel ends it "cancelled". */
async function heldWorker(onPost: (job: HeldJob) => Promise<void>, cancelMode: CancelMode = "ok") {
  const jobs: HeldJob[] = [];
  let releasedAll = false;
  const hanging: ServerResponse[] = [];
  /** Writes the stand-in made after the cancel, and whether each failed (the place was taken away). */
  const lateWrites: Array<{ job: string; ok: boolean }> = [];
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: { code: "UNAUTHORIZED", message: "no" } });
    if (req.method === "POST" && req.url === "/jobs") {
      const job: HeldJob = { id: `h${jobs.length + 1}`, body: JSON.parse(Buffer.concat(chunks).toString("utf8")), polls: 0, cancelAsks: 0, cancelled: false, released: false };
      await onPost(job).catch(() => {}); // a place taken away: the real worker's tool would fail the same way
      jobs.push(job);
      return send(202, { id: job.id });
    }
    const m = /^\/jobs\/([^/]+)(\/cancel)?$/.exec(req.url ?? "");
    const job = jobs.find((j) => j.id === m?.[1]);
    if (!job) return send(404, { error: { code: "NOT_FOUND", message: "no" } });
    if (m![2]) {
      job.cancelAsks++;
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
      job.cancelled = true;
      return send(202, { id: job.id, status: "running" });
    }
    job.polls++;
    if (job.cancelled && cancelMode === "never") {
      hanging.push(res);
      return;
    }
    if (job.cancelled) return send(200, { id: job.id, status: "cancelled", progress: 0.5 });
    if (!releasedAll && !job.released) return send(200, { id: job.id, status: "running", progress: 0.5 });
    return send(200, { id: job.id, status: "done", progress: 1, result: { output: job.body.output, meta: {} } });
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
    release: () => {
      releasedAll = true;
    },
  };
}

/** The transcriber's outputs, written in the clear into the folder the worker is given (as `transcribe.py` does). */
async function writeTranscript(job: HeldJob): Promise<void> {
  await mkdir(job.body.output, { recursive: true });
  await writeFile(join(job.body.output, "transcript.vtt"), `WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n${OUT_MARK}\n`);
  await writeFile(join(job.body.output, "segments.json"), JSON.stringify([{ start: 0, end: 1, text: OUT_MARK }]));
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

/** Every file under the library's folder holding the input's bytes or the output's text in the clear, with its mode. */
async function plainFiles(root = lib.root, marks: string[] = [IN_MARK, OUT_MARK]): Promise<Array<{ path: string; mode: string }>> {
  const found: Array<{ path: string; mode: string }> = [];
  for (const rel of await walk(root)) {
    let raw: Buffer;
    try {
      raw = await readFile(join(root, rel));
    } catch {
      continue;
    }
    if (marks.some((m) => raw.includes(m))) {
      const mode = ((await stat(join(root, rel))).mode & 0o777).toString(8);
      found.push({ path: pattern(rel), mode });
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

const workDirs = async () => (await readdir(join(lib.root, ".tmp")).catch(() => [] as string[])).filter((n) => n.startsWith("worker-")).sort();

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
  await rm(tmp, { recursive: true, force: true });
});

describe("FR-825, engine: the lock of an encrypted project ends its worker jobs", () => {
  it("1. during the job, unlocked (ruling 5): the decrypted input (0600) and the worker's outputs lie plain in .tmp/worker-<id>/; gone once it ends", async () => {
    const { pid, input } = await encryptedInput();
    const worker = await heldWorker(writeTranscript);
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const output = join(files, "out", "transcript");
    const run = client.submit(pid, { type: "audio.transcribe", input, inputEncrypted: true, output, params: {}, finish: async () => {} });
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);

    expect(await plainFiles()).toEqual([
      { path: ".tmp/worker-<id>/in/E-interview.m4a", mode: "600" },
      // The outputs' modes are the stand-in's (Node's default under this umask); the real worker's tools write with theirs.
      { path: ".tmp/worker-<id>/out/segments.json", mode: expect.any(String) },
      { path: ".tmp/worker-<id>/out/transcript.vtt", mode: expect.any(String) },
    ]);
    const [dir] = await workDirs();
    if (process.platform !== "win32") {
      expect(((await stat(join(lib.root, ".tmp", dir!))).mode & 0o777).toString(8)).toBe("700");
      expect(((await stat(join(lib.root, ".tmp", dir!, "in"))).mode & 0o777).toString(8)).toBe("700");
      expect(((await stat(join(lib.root, ".tmp", dir!, "out"))).mode & 0o777).toString(8)).toBe("700");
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

    const [dir] = await workDirs();
    const locking = repo.lockProject(pid);
    // FR-825: the work folder is gone as soon as lockProject has returned (checked before anything else runs).
    expect(existsSync(join(lib.root, ".tmp", dir!, "in"))).toBe(false);
    expect(existsSync(join(lib.root, ".tmp", dir!, "out"))).toBe(false);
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
    // ... and the job is not "done": its one line is cancelled-locked (sealed), its job kept.
    const after = await snapshot();
    expect(changed(before, after).filter((k) => k.startsWith(`${folder}/`))).toEqual([`${folder}/jobs/journal.jsonl`]);
    expect((db.prepare("SELECT status FROM jobs").all() as Array<{ status: string }>).map((r) => r.status)).toEqual(["cancelled"]);
    await repo.unlockProject(pid, "pw");
    expect(await journal(pid, folder)).toEqual([{ kind: "pdf.ocr", status: "cancelled", error: "PROJECT_LOCKED", kept: true }]);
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
    const st = await stat(join(lib.root, ".tmp", left[0]!));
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
    expect((await plainFiles(lib.root, ["FR825-other-project-Zx4Qw7"])).map((f) => f.path)).toEqual([".tmp/worker-<id>/in/B-interview.m4a"]);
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

  it("9. a lock that lands BEFORE the input is decrypted: nothing is decrypted into the library's folder, nothing is sent to the worker", async () => {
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
    expect(await journal(pid, folder)).toEqual([{ kind: "pdf.ocr", status: "cancelled", error: "PROJECT_LOCKED", kept: true }]);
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
    expect(await journal(pid, folder)).toEqual([{ kind: "pdf.ocr", status: "cancelled", error: "PROJECT_LOCKED", kept: true }]);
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
    expect(await journal(pid, folder)).toEqual([{ kind: "pdf.ocr", status: "cancelled", error: "PROJECT_LOCKED", kept: true }]);
  });

  it("11. a crash leftover (ruling 8, not built here): plain until a WRITABLE open sweeps it, even while the project is locked; a read-only open leaves it", async () => {
    const { pid, input } = await encryptedInput();
    const worker = await heldWorker(writeTranscript);
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const run = client.submit(pid, { type: "audio.transcribe", input, inputEncrypted: true, output: join(files, "out", "transcript"), params: {}, finish: async () => {} }).catch((e: unknown) => e);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    const [live] = await workDirs();
    // The state a crash at this moment leaves: a worker-<id> folder that no running job holds.
    const left = `worker-${randomUUID()}`;
    await cp(join(lib.root, ".tmp", live!), join(lib.root, ".tmp", left), { recursive: true });
    await repo.lockProject(pid);
    worker.release();
    await run;
    expect(await workDirs()).toEqual([left]);
    // Not built here (ruling 8): a crash's leftover lies plain until the next writable open.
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
});
