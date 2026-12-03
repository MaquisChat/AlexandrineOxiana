/**
 * FR-825 probe (no product change): what lies unsealed under the library's folder while the media worker works on a
 * file of an ENCRYPTED project, and what a lock of that project does to it, at the level of the ENGINE
 * (`WorkerClient.submit` waiting in its poll loop; `repo.lockProject`). The worker is an in-process stand-in that HOLDS
 * its job (it answers "running" until released) and writes its outputs as the real worker does, in the clear, into the
 * `out` folder it is given. Every file under the library's folder is read at each seam (as FR-821's sealed-capture test
 * does). These tests state what IS today. Where today's behaviour leaves something of a locked project readable on
 * disk after the lock has answered (R30, R50), the assertion of the present behaviour carries `FR-825: this is the fault`.
 */
import { createHash, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KeyRing } from "./crypto/keys.js";
import type { Deps } from "./deps.js";
import { openIndex, type IndexDb } from "./index/db.js";
import { createLibrary, openLibrary, type Library } from "./library.js";
import { ProjectLockedError, type Repo } from "./repo/index.js";
import { encryptBytes } from "./repo/io.js";
import { projectDataKey } from "./repo/repo.js";
import { openTestRepo } from "./repo/testing.js";
import { WorkerClient, type JobResult } from "./worker-client.js";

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
}

/** A media worker stand-in that holds each job (status "running") until `release()`; a cancel ends it "cancelled". */
async function heldWorker(onPost: (job: HeldJob) => Promise<void>) {
  const jobs: HeldJob[] = [];
  let released = false;
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: { code: "UNAUTHORIZED", message: "no" } });
    if (req.method === "POST" && req.url === "/jobs") {
      const job: HeldJob = { id: `h${jobs.length + 1}`, body: JSON.parse(Buffer.concat(chunks).toString("utf8")), polls: 0, cancelAsks: 0, cancelled: false };
      await onPost(job);
      jobs.push(job);
      return send(202, { id: job.id });
    }
    const m = /^\/jobs\/([^/]+)(\/cancel)?$/.exec(req.url ?? "");
    const job = jobs.find((j) => j.id === m?.[1]);
    if (!job) return send(404, { error: { code: "NOT_FOUND", message: "no" } });
    if (m![2]) {
      job.cancelAsks++;
      job.cancelled = true;
      return send(202, { id: job.id, status: "running" });
    }
    job.polls++;
    if (job.cancelled) return send(200, { id: job.id, status: "cancelled", progress: 0.5 });
    if (!released) return send(200, { id: job.id, status: "running", progress: 0.5 });
    return send(200, { id: job.id, status: "done", progress: 1, result: { output: job.body.output, meta: {} } });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const close = () => new Promise<void>((r) => server.close(() => r()));
  closers.push(close);
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    token: TOKEN,
    jobs,
    release: () => {
      released = true;
    },
  };
}

/** The transcriber's outputs, written in the clear into the folder the worker is given (as `transcribe.py` does). */
async function writeTranscript(job: HeldJob): Promise<void> {
  await mkdir(job.body.output, { recursive: true });
  await writeFile(join(job.body.output, "transcript.vtt"), `WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n${OUT_MARK}\n`);
  await writeFile(join(job.body.output, "segments.json"), JSON.stringify([{ start: 0, end: 1, text: OUT_MARK }]));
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
async function plainFiles(root = lib.root): Promise<Array<{ path: string; mode: string }>> {
  const found: Array<{ path: string; mode: string }> = [];
  for (const rel of await walk(root)) {
    let raw: Buffer;
    try {
      raw = await readFile(join(root, rel));
    } catch {
      continue;
    }
    if (raw.includes(IN_MARK) || raw.includes(OUT_MARK)) {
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
async function encryptedInput() {
  const { project } = await repo.createProject({ name: "E", governanceYaml: "captureMethods: [manual_upload]\n", encryption: { enabled: true, passphrase: "pw" } });
  const { key, keyId } = projectDataKey(repo, project.id)!;
  const input = join(files, "interview.m4a.enc");
  await writeFile(input, await encryptBytes(key, keyId, `audio bytes ${IN_MARK}`));
  return { pid: project.id, folder: project.folder, input };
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

describe("FR-825 probe, engine: an encrypted project's worker job", () => {
  it("1. during the job, unlocked: the decrypted input (0600) and the worker's outputs lie plain in .tmp/worker-<id>/; gone once it ends", async () => {
    const { pid, input } = await encryptedInput();
    const worker = await heldWorker(writeTranscript);
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const output = join(files, "out", "transcript");
    const run = client.submit(pid, { type: "audio.transcribe", input, inputEncrypted: true, output, params: {}, finish: async () => {} });
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);

    expect(await plainFiles()).toEqual([
      { path: ".tmp/worker-<id>/in/interview.m4a", mode: "600" },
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

    worker.release();
    const r = await run;
    expect(r.encrypted).toBe(true);
    expect(await plainFiles()).toEqual([]); // published sealed; the work folder removed in `finally`
    expect(await workDirs()).toEqual([]);
  });

  it("2a. a lock while submit polls (job with a finish step, as a transcription): submit does not end, no cancel is sent, the plain files outlive the lock until the job ends by itself; then ProjectLockedError, and a journal line is written into the locked project", async () => {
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

    await repo.lockProject(pid);
    expect(repo.isUnlocked(pid)).toBe(false);
    // FR-825: this is the fault — the lock has answered and the decrypted recording and the transcript lie plain on disk.
    expect((await plainFiles()).map((f) => f.path)).toEqual([".tmp/worker-<id>/in/interview.m4a", ".tmp/worker-<id>/out/segments.json", ".tmp/worker-<id>/out/transcript.vtt"]);
    expect(await workDirs()).toHaveLength(1);

    // Fifty poll intervals later: still running, never asked to cancel, still plain (for as long as the worker works).
    const polls = worker.jobs[0]!.polls;
    await pause(50 * POLL_MS);
    expect(settled).toBe(false);
    expect(worker.jobs[0]!.polls).toBeGreaterThan(polls); // the poll loop goes on, blind to the lock
    expect(worker.jobs[0]!.cancelAsks).toBe(0);
    // FR-825: this is the fault — still plain while the project is locked.
    expect(await plainFiles()).toHaveLength(3);

    worker.release();
    const err = await run;
    expect(err).toBeInstanceOf(ProjectLockedError);
    expect(finished).toBe(0);
    expect(worker.jobs[0]!.cancelAsks).toBe(0);
    expect(await plainFiles()).toEqual([]);
    expect(await workDirs()).toEqual([]);
    // FR-825: this is the fault — after the lock, the job writes into the locked project: a (sealed) cancelled-locked line.
    const after = await snapshot();
    expect(changed(before, after).filter((k) => k.startsWith(`${folder}/`))).toEqual([`${folder}/jobs/journal.jsonl`]);
    // ... and the library's index (outside the project's folder) has its jobs row moved on too.
    expect(changed(before, after).filter((k) => !k.startsWith(`${folder}/`))).toEqual(["library.sqlite-shm", "library.sqlite-wal"]);
    expect((db.prepare("SELECT status FROM jobs").all() as Array<{ status: string }>).map((r) => r.status)).toEqual(["cancelled"]);
  });

  it("2b. a lock while submit polls (job WITHOUT a finish step, as OCR and viewing proxies): the job finishes on its captured key, publishes sealed outputs and writes its done line into the locked project", async () => {
    const { pid, folder, input } = await encryptedInput();
    const worker = await heldWorker(async (job) => {
      await mkdir(join(job.body.output, ".."), { recursive: true });
      await writeFile(job.body.output, `%PDF ${OUT_MARK}`);
      await writeFile(`${job.body.output}.txt`, OUT_MARK);
    });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const run = client.submit(pid, { type: "pdf.ocr", input, inputEncrypted: true, output: join(files, "ocr", "ocr.pdf"), params: {} });
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    const before = await snapshot();

    await repo.lockProject(pid);
    // FR-825: this is the fault — plain input and OCR output after the lock has answered.
    expect((await plainFiles()).map((f) => f.path)).toEqual([".tmp/worker-<id>/in/interview.m4a", ".tmp/worker-<id>/out/ocr.pdf", ".tmp/worker-<id>/out/ocr.pdf.txt"]);
    await pause(50 * POLL_MS);
    expect(worker.jobs[0]!.cancelAsks).toBe(0);

    worker.release();
    const r = await run;
    expect(r.encrypted).toBe(true);
    expect(r.files.map((f) => pattern(f.slice(lib.root.length + 1))).sort()).toEqual([".tmp/test-files/ocr/ocr.pdf", ".tmp/test-files/ocr/ocr.pdf.txt"]);
    expect(await plainFiles()).toEqual([]);
    // FR-825: this is the fault — the job ends "done" in the locked project's journal (sealed with the captured key).
    const after = await snapshot();
    expect(changed(before, after).filter((k) => k.startsWith(`${folder}/`))).toEqual([`${folder}/jobs/journal.jsonl`]);
    expect((db.prepare("SELECT status FROM jobs").all() as Array<{ status: string }>).map((r) => r.status)).toEqual(["done"]);
  });

  it("4. a crash leftover (the work folder copied aside mid-job): plain until a WRITABLE open sweeps it, even while the project is locked; a read-only open leaves it", async () => {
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
    // FR-825: this is the fault — a locked project's recording and transcript lie plain until the next writable open.
    expect((await plainFiles()).map((f) => f.path)).toEqual([".tmp/worker-<id>/in/interview.m4a", ".tmp/worker-<id>/out/segments.json", ".tmp/worker-<id>/out/transcript.vtt"]);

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
