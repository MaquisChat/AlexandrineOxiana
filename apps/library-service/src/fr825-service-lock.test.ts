/**
 * FR-825: a LOCK of an ENCRYPTED project through the service's lock route while the media worker works on one of its
 * files ends the job, for each kind of job the service starts on such a file: a single transcription started from a
 * source, a transcription from the project's transcription list, OCR of a scanned PDF, a viewing copy of a photo and of
 * a video, and a link capture's download. When the lock route has answered, nothing of the project is left in the clear
 * under the library's folder, and the worker has been (or is being) asked once to cancel. The real worker client runs
 * against an in-process stand-in that HOLDS each job (it answers "running" until released, "cancelled" once asked to
 * cancel) and writes its outputs in the clear into the `out` folder it is given, as the real worker does. Every file
 * under the library's folder is read: during the job, when the lock's answer has come back, a few polls later, and once
 * the held job is released.
 */
import { createServer, type Server } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newId, type PendingProxy } from "@ao/core";
import {
  WorkerClient,
  deviceDeps,
  ocrQueueFor,
  proxyQueueFor,
  watchLibraryFolder,
  type Deps,
  type FolderWatchClock,
  type JobProcess,
  type JobProcessExit,
  type JobProcessLauncher,
  type JobProcessRequest,
  type OneJobEvent,
} from "@ao/library";
import { editPendingProxies } from "../../../packages/library/src/repo/repo.js";
import { acquireSlot, resetSlotsForTest } from "../../../packages/library/src/job-process.js";
import { heldTemp } from "../../../packages/library/src/tmp-registry.js";
import { LOCK_CANCEL_BOUND_MS, runSeams } from "../../../packages/library/src/worker-client.js";
import { createService, type LibraryService, type ServiceOptions, type WorkerProvider } from "./server.js";
import { makeKit, makeProject } from "../../../packages/library/src/export/test-kit.js";
import { LOCK_SETTLE_BOUND_MS, defaultWorkerProvider, workerClientFor } from "./state.js";
import { takeStartupDownloadLocation } from "./startup-download-location.js";

const TOKEN = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const auth = { authorization: `Bearer ${TOKEN}` };
const PASS = "correct horse battery staple";
const GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
processing:
  metadata_lookup: []
captureMethods: [manual_upload, downloader]
`;
const YT = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
/** In every input file (sealed in the project; plain only where the engine decrypted it for the worker). */
const IN_MARK = "FR825-input-bytes-Hq3Lm8";
/** In every output the worker writes (a transcript, OCR text, a proxy, a downloaded video). */
const OUT_MARK = "FR825-output-bytes-Vd6Tp2";

let tmp: string;
let deps: Deps;
let svc: LibraryService | undefined;
let worker: HeldWorker | undefined;

interface HeldJob {
  id: string;
  body: { type: string; input: string; output: string; params: Record<string, unknown> };
  polls: number;
  cancelAsks: number;
  cancelled: boolean;
}
interface HeldWorker {
  jobs: HeldJob[];
  endpoint: { baseUrl: string; token: string };
  release(): void;
  /** `slowCancel`: each job asked to cancel stops now (the next poll says "cancelled"). */
  stopCancelled(): void;
  close(): Promise<void>;
}

/** Writes the job's outputs in the clear, as the real worker's tools do, into the place it is given. */
async function writeOutputs(job: HeldJob): Promise<void> {
  const { type, output } = job.body;
  if (type === "audio.transcribe" || type === "capture.download") {
    await mkdir(output, { recursive: true });
    if (type === "audio.transcribe") {
      await writeFile(join(output, "transcript.vtt"), `WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n${OUT_MARK}\n`);
      await writeFile(join(output, "segments.json"), JSON.stringify([{ start: 0, end: 1, text: OUT_MARK }]));
    } else {
      await writeFile(join(output, "dQw4w9WgXcQ.mp4"), `video ${OUT_MARK}`);
      await writeFile(join(output, "dQw4w9WgXcQ.info.json"), JSON.stringify({ id: "dQw4w9WgXcQ", title: OUT_MARK }));
    }
    return;
  }
  await mkdir(join(output, ".."), { recursive: true });
  await writeFile(output, `${type} ${OUT_MARK}`);
  if (type === "pdf.ocr") await writeFile(`${output}.txt`, OUT_MARK);
}

/** `slowCancel`: a cancel is answered, but the job goes on "running" until `stopCancelled` (a worker slow to stop). */
async function heldWorker(opts: { slowCancel?: boolean } = {}): Promise<HeldWorker> {
  const jobs: HeldJob[] = [];
  /** Ids are given as each send arrives: a job is listed only after `writeOutputs`, so sends at once would share an id. */
  let lastId = 0;
  let released = false;
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.method === "POST" && req.url === "/jobs") {
      const job: HeldJob = { id: `h${++lastId}`, body: JSON.parse(Buffer.concat(chunks).toString("utf8")), polls: 0, cancelAsks: 0, cancelled: false };
      await writeOutputs(job).catch(() => {}); // a place taken away: the real worker's tool would fail the same way
      jobs.push(job);
      return send(202, { id: job.id });
    }
    const m = /^\/jobs\/([^/]+)(\/cancel)?$/.exec(req.url ?? "");
    const job = jobs.find((j) => j.id === m?.[1]);
    if (!job) return send(404, { error: { code: "NOT_FOUND", message: "no" } });
    if (m![2]) {
      job.cancelAsks++;
      if (!opts.slowCancel) job.cancelled = true;
      return send(202, { id: job.id, status: "running" });
    }
    job.polls++;
    if (job.cancelled) return send(200, { id: job.id, status: "cancelled", progress: 0.5 });
    if (!released) return send(200, { id: job.id, status: "running", progress: 0.5 });
    return send(200, { id: job.id, status: "done", progress: 1, result: { output: job.body.output, meta: { model: "small", detectedLanguages: ["en"], flaggedCount: 0 } } });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    jobs,
    endpoint: { baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`, token: "stub-token" },
    release: () => {
      released = true;
    },
    stopCancelled: () => {
      for (const j of jobs) if (j.cancelAsks > 0) j.cancelled = true;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

/** `launcher`: transcriptions run in job processes it starts (FR-828 point 4); without one, on the held worker's HTTP. */
function provider(w: HeldWorker, launcher?: JobProcessLauncher): WorkerProvider {
  return {
    start: async () => ({
      clientFor: (repo, index) => workerClientFor(WorkerClient, w.endpoint, repo, index, launcher),
      versions: async () => ({}),
      updateTools: async () => ({ ytDlp: { old: null, new: null, managed: false }, galleryDl: { version: null, pinned: true } }),
      stop: async () => {},
    }),
  };
}

async function start(over: Partial<ServiceOptions> = {}): Promise<LibraryService> {
  svc = await createService({ token: TOKEN, deps, worker: null, logStream: new Writable({ write: (_c, _e, cb) => cb() }), pairing: { confirmPerMinute: 100 }, ...over });
  return svc;
}

async function call(r: { method?: "GET" | "POST"; url: string; body?: unknown }) {
  const res = await svc!.app.inject({
    method: r.method ?? "GET",
    url: r.url,
    headers: { ...auth, ...(r.body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(r.body !== undefined ? { payload: JSON.stringify(r.body) } : {}),
  });
  let json: any;
  try {
    json = res.json();
  } catch {
    json = undefined;
  }
  return { status: res.statusCode, json, body: res.body };
}

async function until(fn: () => Promise<boolean> | boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
}

const libRoot = () => join(tmp, "Lib");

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

/** Every file under the library's folder holding an input's bytes or an output's bytes in the clear (path patterns). */
async function plainFiles(): Promise<string[]> {
  const found: string[] = [];
  for (const rel of await walk(libRoot())) {
    let raw: Buffer;
    try {
      raw = await readFile(join(libRoot(), rel));
    } catch {
      continue;
    }
    if (raw.includes(IN_MARK) || raw.includes(OUT_MARK)) found.push(rel.replace(UUID, "<id>").replace(/\/in\/[^/]+$/, "/in/<stored name>"));
  }
  return found.sort();
}

/** The work folders in `.tmp` (the worker client's and its callers'). */
const workDirs = async () => (await readdir(join(libRoot(), ".tmp")).catch(() => [] as string[])).filter((n) => /^(worker|capture)-/.test(n)).sort();

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr825-service-"));
  deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
});
afterEach(async () => {
  worker?.release();
  // FR-828 point 4: every fake job process a test left running ends now (nothing holds the transcription slot).
  for (const p of fakeProcs.splice(0)) p.exit();
  runSeams.beforeEnd = undefined;
  await svc?.close();
  svc = undefined;
  await worker?.close();
  worker = undefined;
  await rm(tmp, { recursive: true, force: true });
  // The one transcription slot is shared by every test of the file: a test that leaves it taken fails here, loudly,
  // and the slot is freed so that the tests after it do not wait on it.
  let free = await slotFree();
  for (const end = Date.now() + 3_000; !free && Date.now() < end; free = await slotFree()) await new Promise((r) => setTimeout(r, 20));
  if (!free) {
    resetSlotsForTest();
    throw new Error("the transcription slot was not free after the test (freed now for the tests after it)");
  }
});

/** A service with an encrypted, unlocked project and the worker client in place. */
async function encryptedService(opts: { slowCancel?: boolean; launcher?: JobProcessLauncher; over?: Partial<ServiceOptions> } = {}): Promise<string> {
  worker = await heldWorker(opts);
  await start({ worker: provider(worker, opts.launcher), autoStartWorker: true, ...opts.over });
  expect((await call({ method: "POST", url: "/libraries", body: { path: libRoot(), name: "Lib" } })).status).toBe(200);
  const r = await call({ method: "POST", url: "/projects", body: { name: "Study", governanceYaml: GOV, encryption: { enabled: true, passphrase: PASS } } });
  expect(r.status, r.body).toBe(200);
  await until(() => !!svc!.state.session?.workerClient);
  await svc!.state.idle();
  return r.json.project.id as string;
}

/** A source with one original holding IN_MARK, copied (sealed) into the project. */
async function source(pid: string, type: "audio" | "report" | "image" | "video", name: string, head: Buffer = Buffer.alloc(0)): Promise<{ sid: string; assetId: string }> {
  const dir = join(tmp, "in");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, name), Buffer.concat([head, Buffer.from(` ${IN_MARK} `), Buffer.alloc(64, 1)]));
  const sf = await svc!.state.session!.repo.createSource(
    pid,
    { projectIds: [pid], type, title: { variants: [{ lang: "en", kind: "original", value: name }] }, creators: [], identifiers: {}, caseAttributes: {}, availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [] },
    [{ path: join(dir, name), role: "original", handling: "copy" }],
    { provenance: { captureMethod: "manual_upload", capturedAt: new Date().toISOString(), tool: { name: "t", version: "1" }, fileHashes: {}, legal: { status: "public" }, identifiable: false } },
  );
  return { sid: sf.source.id, assetId: sf.assets[0]!.id };
}

interface Seen {
  during: string[];
  atAnswer: string[];
  /** Three polls of the worker after the lock answered (about 0.6 s at the service's 200 ms). */
  later: string[];
  cancelAsks: number;
  /** Work folders left when the lock answered. */
  dirsAtAnswer: string[];
  /** Once the held job is released and every work folder is gone. */
  afterRelease: string[];
}

/** Starts a job, waits until the worker holds it, locks through the route, and reads the library's folder at each step. */
async function lockDuringHeldJob(pid: string, type: string, startJob: () => Promise<void>): Promise<Seen> {
  await startJob();
  await until(() => worker!.jobs.some((j) => j.body.type === type && j.polls > 0));
  const job = worker!.jobs.find((j) => j.body.type === type)!;
  const during = await plainFiles();
  const lock = await call({ method: "POST", url: `/projects/${pid}/lock` });
  expect(lock.status, lock.body).toBe(200);
  const atAnswer = await plainFiles();
  const dirsAtAnswer = await workDirs();
  const polls = job.polls;
  await until(async () => job.polls >= polls + 3 || (job.cancelled && (await workDirs()).length === 0));
  const later = await plainFiles();
  const cancelAsks = job.cancelAsks;
  worker!.release();
  await until(async () => (await workDirs()).length === 0);
  await svc!.state.idle();
  return { during, atAnswer, later, cancelAsks, dirsAtAnswer, afterRelease: await plainFiles() };
}

/** The decrypted input: named as the stored original without `.enc` (e.g. "2026-12-03 Unknown - talk.mp3.mp3"). */
const IN = (_name: string) => ".tmp/worker-<id>/in/<stored name>";

describe("FR-825, service: the lock route while the worker holds a job of an encrypted project", () => {
  it("3a. a single transcription started from a source: nothing plain when the lock has answered; the worker is asked once to cancel", async () => {
    const pid = await encryptedService();
    const { sid } = await source(pid, "audio", "talk.mp3");
    const seen = await lockDuringHeldJob(pid, "audio.transcribe", async () => {
      expect((await call({ method: "POST", url: `/projects/${pid}/sources/${sid}/transcribe`, body: { model: "small" } })).status).toBe(202);
    });
    const plain = [IN("talk.mp3"), ".tmp/worker-<id>/out/segments.json", ".tmp/worker-<id>/out/transcript.vtt"];
    expect(seen.during).toEqual(plain);
    // FR-825: nothing plain once the lock has answered, nor later; the job is asked once to stop.
    expect(seen.atAnswer).toEqual([]);
    expect(seen.later).toEqual([]);
    expect(seen.cancelAsks).toBe(1);
    expect(seen.afterRelease).toEqual([]);
  });

  it("3b. a transcription from the project's transcription list: the loop and the job end; nothing plain when the lock has answered", async () => {
    const pid = await encryptedService();
    await source(pid, "audio", "talk.mp3");
    const seen = await lockDuringHeldJob(pid, "audio.transcribe", async () => {
      const r = await call({ method: "POST", url: `/projects/${pid}/transcription-list`, body: { model: "small" } });
      expect(r.status, r.body).toBeLessThan(300);
    });
    const plain = [IN("talk.mp3"), ".tmp/worker-<id>/out/segments.json", ".tmp/worker-<id>/out/transcript.vtt"];
    expect(seen.during).toEqual(plain);
    // FR-825: the worker's job ends with the list's loop.
    expect(seen.atAnswer).toEqual([]);
    expect(seen.later).toEqual([]);
    expect(seen.cancelAsks).toBe(1);
    expect(seen.afterRelease).toEqual([]);
  });

  it("3c. OCR of a scanned PDF (the OCR queue): the lock ends it; nothing plain when the lock has answered", async () => {
    const pid = await encryptedService();
    const { sid } = await source(pid, "report", "scan.pdf", Buffer.from("%PDF-1.4\n"));
    const seen = await lockDuringHeldJob(pid, "pdf.ocr", async () => {
      expect(await ocrQueueFor(svc!.state.session!.repo).enqueue(pid, sid)).toBe(1);
    });
    const plain = [IN("scan.pdf"), ".tmp/worker-<id>/out/ocr.pdf", ".tmp/worker-<id>/out/ocr.pdf.txt"];
    expect(seen.during).toEqual(plain);
    // FR-825: ended at the lock.
    expect(seen.atAnswer).toEqual([]);
    expect(seen.later).toEqual([]);
    expect(seen.cancelAsks).toBe(1);
    expect(seen.afterRelease).toEqual([]);
  });

  for (const [type, kind, name, head, out] of [
    ["image.proxy", "image", "photo.jpg", Buffer.from([0xff, 0xd8, 0xff, 0xe0]), "proxy.jpg"],
    ["video.proxy", "video", "clip.mp4", Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]), "proxy.mp4"],
  ] as const) {
    it(`3d. a viewing copy (${type}, the proxy queue): the lock ends it; nothing plain when the lock has answered`, async () => {
      const pid = await encryptedService();
      const { sid, assetId } = await source(pid, kind, name, head);
      const repo = svc!.state.session!.repo;
      const job: PendingProxy = { id: newId(), type, assetId, location: "keep", queuedAt: new Date().toISOString() };
      await editPendingProxies(repo, pid, sid, () => [job]);
      const seen = await lockDuringHeldJob(pid, type, async () => {
        proxyQueueFor(repo).enqueue(pid, sid);
      });
      const plain = [IN(name), `.tmp/worker-<id>/out/${out}`];
      expect(seen.during).toEqual(plain);
      // FR-825: ended at the lock.
      expect(seen.atAnswer).toEqual([]);
      expect(seen.later).toEqual([]);
      expect(seen.cancelAsks).toBe(1);
      expect(seen.afterRelease).toEqual([]);
    });
  }

  it("3f. the unlock afterwards (ruling 3): an OCR and a viewing copy cut by the lock are still pending in their source, and their queues run them again at the unlock", async () => {
    const pid = await encryptedService();
    const repo = svc!.state.session!.repo;
    const pdf = await source(pid, "report", "scan.pdf", Buffer.from("%PDF-1.4\n"));
    const img = await source(pid, "image", "photo.jpg", Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
    await editPendingProxies(repo, pid, img.sid, () => [{ id: newId(), type: "image.proxy", assetId: img.assetId, location: "keep", queuedAt: new Date().toISOString() }]);
    const jobsOf = (type: string) => worker!.jobs.filter((j) => j.body.type === type);
    expect(await ocrQueueFor(repo).enqueue(pid, pdf.sid)).toBe(1);
    proxyQueueFor(repo).enqueue(pid, img.sid);
    await until(() => jobsOf("pdf.ocr").some((j) => j.polls > 0) && jobsOf("image.proxy").some((j) => j.polls > 0));
    expect((await call({ method: "POST", url: `/projects/${pid}/lock` })).status).toBe(200);
    expect(await plainFiles()).toEqual([]);
    await ocrQueueFor(repo).idle();
    await proxyQueueFor(repo).idle();
    await until(async () => (await workDirs()).length === 0);
    expect(jobsOf("pdf.ocr").map((j) => j.cancelAsks)).toEqual([1]);
    expect(jobsOf("image.proxy").map((j) => j.cancelAsks)).toEqual([1]);

    worker!.release();
    expect((await call({ method: "POST", url: `/projects/${pid}/unlock`, body: { secret: PASS } })).status).toBe(200);
    // Not failed, still pending in its source: each queue finds its job again at the unlock and runs it (once).
    // R850 (A): the job journal does NOT run the cut job again (its cancelled-locked line keeps no job: no finish step).
    await until(() => jobsOf("pdf.ocr").length === 2 && jobsOf("image.proxy").length === 2);
    await svc!.state.idle();
    await ocrQueueFor(repo).idle();
    await proxyQueueFor(repo).idle();
    expect(jobsOf("pdf.ocr")).toHaveLength(2); // the cut one and the queue's: nothing more
    expect(jobsOf("image.proxy")).toHaveLength(2);
    expect(await workDirs()).toEqual([]); // no leftover of a journal rerun in `.tmp`
    const sfPdf = await repo.getSource(pid, pdf.sid);
    expect(sfPdf.assets.filter((a) => a.kind === "ocr-text")).toHaveLength(1);
    expect(sfPdf.pendingOcr ?? []).toEqual([]);
    const sfImg = await repo.getSource(pid, img.sid);
    expect((sfImg.pendingProxies ?? []).filter((j) => j.failed?.code === "PROJECT_LOCKED")).toEqual([]);
    expect(jobsOf("pdf.ocr").map((j) => j.cancelAsks)).toEqual([1, 0]);
    expect(jobsOf("image.proxy").map((j) => j.cancelAsks)).toEqual([1, 0]);
    expect(await plainFiles()).toEqual([]);
  });

  it("3g. (R857 3) a transcription cut by the lock whose worker says it stopped only after the unlock: it is offered again once, as the unlock offers it, and its transcript is stored", async () => {
    const pid = await encryptedService({ slowCancel: true });
    const { sid } = await source(pid, "audio", "talk.mp3");
    const transcriptions = () => worker!.jobs.filter((j) => j.body.type === "audio.transcribe");
    const versions = async () => ((await call({ url: `/projects/${pid}/sources/${sid}/transcripts` })).json as { versions: unknown[] }).versions.length;
    expect((await call({ method: "POST", url: `/projects/${pid}/sources/${sid}/transcribe`, body: { model: "small" } })).status).toBe(202);
    await until(() => transcriptions().some((j) => j.polls > 0));
    expect((await call({ method: "POST", url: `/projects/${pid}/lock` })).status).toBe(200);
    expect(await plainFiles()).toEqual([]);
    expect((await call({ method: "POST", url: `/projects/${pid}/unlock`, body: { secret: PASS } })).status).toBe(200);
    await svc!.state.idle();
    // The unlock's own offer found the job's place held (its worker has not said it stopped): nothing ran.
    expect(transcriptions()).toHaveLength(1);
    expect(await versions()).toBe(0);

    worker!.release();
    worker!.stopCancelled();
    await until(async () => (await versions()) > 0); // stored by the rerun's finish step
    await svc!.state.idle();
    expect(transcriptions()).toHaveLength(2);
    expect(transcriptions().map((j) => j.cancelAsks)).toEqual([1, 0]);
    expect(await workDirs()).toEqual([]);
    expect(await plainFiles()).toEqual([]);
  });

  it("3e. a link capture's download (ruling 7): the lock ends the capture, the worker is asked once to cancel, and its plain download is gone when the lock's answer comes back", async () => {
    const pid = await encryptedService();
    const seen = await lockDuringHeldJob(pid, "capture.download", async () => {
      const r = await call({ method: "POST", url: `/projects/${pid}/capture`, body: { urls: [YT] } });
      expect(r.status, r.body).toBeLessThan(300);
    });
    const plain = [".tmp/worker-<id>/out/dQw4w9WgXcQ.info.json", ".tmp/worker-<id>/out/dQw4w9WgXcQ.mp4"];
    expect(seen.during).toEqual(plain);
    // FR-825: gone when the lock has answered.
    expect(seen.atAnswer).toEqual([]);
    expect(seen.cancelAsks).toBe(1);
    expect(seen.later).toEqual([]);
    expect(seen.afterRelease).toEqual([]);
  });
});

// ---------- FR-828 point 4 (round 29, stage 2): the service gives the job process launcher ----------

const STANDIN = join(dirname(fileURLToPath(import.meta.url)), "../../../packages/library/tests/fixtures/job-process-standin.mjs");

/**
 * A stand-in for the packaged program named by AO_WORKER_BIN: with `--one-job` the line-protocol stand-in ("ok"), else a
 * long-lived worker answering HTTP that records every request (and whether its body names a transcription).
 */
async function recordingWorkerBin(dir: string): Promise<string> {
  const program = join(dir, "worker-standin.mjs");
  await writeFile(
    program,
    `import { createServer } from "node:http";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
const control = process.env.AO_FAKE_SPEECH_CONTROL;
let started = false;
process.stdin.on("data", () => {
  if (started) return;
  started = true;
  const s = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      appendFileSync(join(control, "http-requests"), req.method + " " + req.url + (body.includes("audio.transcribe") ? " audio.transcribe" : "") + "\\n");
      const ok = req.url === "/health";
      res.writeHead(ok ? 200 : 500, { "Content-Type": "application/json" });
      res.end(JSON.stringify(ok ? { versions: {} } : { error: { code: "INTERNAL", message: "no" } }));
    });
  });
  s.listen(0, "127.0.0.1", () => process.stdout.write("AO_WORKER_READY port=" + s.address().port + "\\n"));
});
process.stdin.on("end", () => process.exit(0));
`,
  );
  const bin = join(dir, "ao-worker");
  await writeFile(bin, `#!/bin/sh\nif [ "$1" = "--one-job" ]; then exec ${JSON.stringify(process.execPath)} ${JSON.stringify(STANDIN)} ok; fi\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(program)}\n`, { mode: 0o755 });
  return bin;
}

describe("FR-828 point 4, service: the default worker provider gives the job process launcher", () => {
  it("the executable consumes its Mac startup option once and scrubs every spelling on every platform", () => {
    for (const platform of ["darwin", "linux", "win32"] as const) {
      const env = { AO_EXTERNAL_DOWNLOAD_LOCATION: "", ao_external_download_location: "alias", AO_CONFIG_DIR: "/private" };
      // Even an empty explicit value must reach the consumer so it can fail closed.
      expect(takeStartupDownloadLocation(env, platform)).toBe(platform === "darwin" ? "" : undefined);
      expect(env).toEqual({ AO_CONFIG_DIR: "/private" });
      expect(takeStartupDownloadLocation(env, platform)).toBeUndefined();
    }
  });

  it.runIf(process.platform !== "win32")("createService ignores ambient download settings and preserves an explicit startup selection", async () => {
    const key = "AO_EXTERNAL_DOWNLOAD_LOCATION";
    const first = JSON.stringify({ version: 1, mode: "unavailable" });
    const stub = join(tmp, "selection-worker");
    await writeFile(stub, `#!${process.execPath}\nrequire("node:fs").writeFileSync(${JSON.stringify(join(tmp, "selection"))}, process.env.${key} ?? "default"); console.log("AO_WORKER_READY port=1"); process.stdin.resume();\n`, { mode: 0o755 });
    const oldBin = process.env.AO_WORKER_BIN;
    const oldSelection = process.env[key];
    try {
      process.env.AO_WORKER_BIN = stub;
      process.env[key] = "ambient value";
      let genericMacProvider: WorkerProvider;
      try {
        vi.stubGlobal("process", { platform: "darwin", env: process.env });
        genericMacProvider = defaultWorkerProvider();
      } finally {
        vi.unstubAllGlobals();
      }
      for (const options of [{}, { worker: genericMacProvider }, { externalDownloadLocation: first }]) {
        process.env[key] = "ambient value";
        const config = { token: TOKEN, deps, ...options };
        const starting = createService(config);
        config.externalDownloadLocation = "later caller value";
        const service = await starting;
        process.env[key] = "later ambient value";
        try {
          await service.state.ensureWorker();
          expect(await readFile(join(tmp, "selection"), "utf8")).toBe(options.externalDownloadLocation ?? "default");
        } finally {
          await service.close();
        }
      }
    } finally {
      if (oldBin === undefined) delete process.env.AO_WORKER_BIN;
      else process.env.AO_WORKER_BIN = oldBin;
      if (oldSelection === undefined) delete process.env[key];
      else process.env[key] = oldSelection;
    }
  });

  it.runIf(process.platform !== "win32")("K22 (service): with the default provider a transcription reaches the launcher; the worker's HTTP receives no audio.transcribe", async () => {
    const control = join(tmp, "control");
    await mkdir(control, { recursive: true });
    const saved = { bin: process.env.AO_WORKER_BIN, control: process.env.AO_FAKE_SPEECH_CONTROL };
    process.env.AO_WORKER_BIN = await recordingWorkerBin(tmp);
    process.env.AO_FAKE_SPEECH_CONTROL = control;
    const kit = await makeKit("ao-fr828-service-");
    const w = await defaultWorkerProvider().start();
    try {
      const c = w.clientFor(kit.repo);
      const p = await makeProject(kit);
      const input = join(kit.lib.root, ".tmp", "test-files", "talk.m4a");
      await mkdir(dirname(input), { recursive: true });
      await writeFile(input, `audio bytes ${IN_MARK}`);
      const output = join(kit.lib.root, ".tmp", "test-files", "out", "transcript");
      const r = await c.submit(p.id, { type: "audio.transcribe", input, output, params: {}, finish: async () => {} });
      expect(r.files.map((f) => basename(f)).sort()).toEqual(["segments.json", "transcript.vtt"]);
      expect((await readdir(control)).filter((n) => n.startsWith("standin-"))).toHaveLength(1);
      const http = await readFile(join(control, "http-requests"), "utf8").catch(() => "");
      expect(http).not.toContain("audio.transcribe");
      await c.close();
    } finally {
      await w.stop();
      await kit.close();
      if (saved.bin === undefined) delete process.env.AO_WORKER_BIN;
      else process.env.AO_WORKER_BIN = saved.bin;
      if (saved.control === undefined) delete process.env.AO_FAKE_SPEECH_CONTROL;
      else process.env.AO_FAKE_SPEECH_CONTROL = saved.control;
    }
  });

  it("K22 (service): workerClientFor gives the client the launcher it is handed (a client built without one keeps the HTTP path)", () => {
    const seen: unknown[] = [];
    const Fake = function (this: unknown, opts: unknown) {
      seen.push(opts);
    } as unknown as typeof WorkerClient;
    const launcher = { start: () => { throw new Error("not started here"); } };
    workerClientFor(Fake, { baseUrl: "http://127.0.0.1:1", token: "t" }, {} as never, undefined, launcher);
    workerClientFor(Fake, { baseUrl: "http://127.0.0.1:1", token: "t" }, {} as never);
    expect((seen[0] as { jobProcess?: unknown }).jobProcess).toBe(launcher);
    expect((seen[1] as { jobProcess?: unknown }).jobProcess).toBeUndefined();
  });
});

// ---------- FR-828 point 4 (round 29, stage 3): the lock route answers once the project's work has stopped ----------

/** A fake job process the test drives (FR-828 point 4): its frames, its exit, the kills it got. */
interface FakeProc extends JobProcess {
  kills: number;
  request: JobProcessRequest;
  /** Date.now() at its exit (0 while it runs). */
  exitedAt: number;
  exit(e?: Partial<JobProcessExit>): void;
  /** Its job done, as the helper ends one: the done frame (texts on the pipe when asked for), then exit code 0. */
  finish(): void;
}
/** Every fake process of the running test (each ended in afterEach). */
const fakeProcs: FakeProc[] = [];
const TEXTS = {
  "segments.json": JSON.stringify([{ start: 0, end: 1, text: OUT_MARK }]),
  "transcript.vtt": `WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n${OUT_MARK}\n`,
};

/**
 * A launcher whose processes say `accepted` at once and write a mark in the clear into their output folder, as the
 * helper does while it works; each exits `exitAfterKillMs` after a kill, or never by itself (undefined: a process the
 * kernel does not let go) until the test ends it.
 */
function fakeLauncher(opts: { exitAfterKillMs?: number } = {}): JobProcessLauncher & { procs: FakeProc[] } {
  const procs: FakeProc[] = [];
  let pid = 4_100_000;
  return {
    procs,
    start(request) {
      const queue: Array<OneJobEvent | "eof"> = [];
      const waiting: Array<(e: OneJobEvent | "eof") => void> = [];
      const push = (e: OneJobEvent | "eof") => {
        const w = waiting.shift();
        if (w) w(e);
        else queue.push(e);
      };
      let resolveExit!: (e: JobProcessExit) => void;
      const exited = new Promise<JobProcessExit>((r) => (resolveExit = r));
      const proc: FakeProc = {
        pid: ++pid,
        kills: 0,
        request,
        exitedAt: 0,
        exited,
        next: () => (queue.length ? Promise.resolve(queue.shift()!) : new Promise((r) => waiting.push(r))),
        exit: (e = {}) => {
          if (proc.exitedAt) return;
          proc.exitedAt = Date.now();
          push("eof");
          resolveExit({ code: null, signal: "SIGKILL", startFailed: false, ...e });
        },
        kill: () => {
          proc.kills++;
          if (opts.exitAfterKillMs !== undefined) setTimeout(() => proc.exit(), opts.exitAfterKillMs);
        },
        finish: () => {
          const meta = { model: "small", detectedLanguages: ["en"], flaggedCount: 0 };
          if (request.params.returnText === true) push({ event: "done", result: { output: request.output, meta, texts: { ...TEXTS } } });
          else {
            for (const [name, text] of Object.entries(TEXTS)) writeFileSync(join(request.output, name), text);
            push({ event: "done", result: { output: request.output, meta } });
          }
          proc.exit({ code: 0, signal: null });
        },
      };
      mkdirSync(request.output, { recursive: true });
      writeFileSync(join(request.output, "partial.txt"), OUT_MARK);
      push({ event: "accepted", pid: proc.pid });
      procs.push(proc);
      fakeProcs.push(proc);
      return proc;
    },
  };
}

/** Whether the one transcription slot is free now (taken and given back at once when it is; never left taken). */
async function slotFree(ms = 20): Promise<boolean> {
  const ac = new AbortController();
  let late = false;
  const got = acquireSlot(ac.signal).then(
    (r) => {
      if (late) r();
      return r;
    },
    () => undefined,
  );
  const r = await Promise.race([got, new Promise<"late">((res) => setTimeout(() => res("late"), ms))]);
  if (r === "late") {
    late = true;
    ac.abort(new Error("probe"));
    return false;
  }
  r?.();
  return r !== undefined;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** A lock through the route, timed from the request to its answer. */
async function timedLock(pid: string): Promise<{ status: number; json: any; took: number; answeredAt: number }> {
  const t0 = Date.now();
  const r = await call({ method: "POST", url: `/projects/${pid}/lock` });
  const answeredAt = Date.now();
  return { status: r.status, json: r.json, took: answeredAt - t0, answeredAt };
}

/** A transcription of `sid` started through the route; resolves once its job process has been started. */
async function transcribe(launcher: { procs: FakeProc[] }, pid: string, sid: string): Promise<FakeProc> {
  const n = launcher.procs.length;
  const r = await call({ method: "POST", url: `/projects/${pid}/sources/${sid}/transcribe`, body: { model: "small" } });
  expect(r.status, r.body).toBe(202);
  await until(() => launcher.procs.length > n);
  const proc = launcher.procs[n]!;
  // Its `running` line is written (the process said `accepted`): the work folder holds the plain copy and the mark.
  await until(async () => (await plainFiles()).length >= 2);
  return proc;
}

const workerDirsHeld = async () => (await workDirs()).filter((d) => heldTemp.has(d));

describe("FR-828 point 4, service: the lock route answers once the project's work has stopped (at most LOCK_CANCEL_BOUND_MS)", () => {
  it("the service's bound is the engine's", () => {
    expect(LOCK_SETTLE_BOUND_MS).toBe(LOCK_CANCEL_BOUND_MS);
  });

  it("K21: the lock route answers after the transcription process has ended (it exits 300 ms after its kill); nothing plain then", async () => {
    const launcher = fakeLauncher({ exitAfterKillMs: 300 });
    const pid = await encryptedService({ launcher });
    const { sid } = await source(pid, "audio", "talk.mp3");
    const proc = await transcribe(launcher, pid, sid);
    expect(await plainFiles()).toEqual([IN("talk.mp3"), ".tmp/worker-<id>/out/partial.txt"]);
    const lock = await timedLock(pid);
    const plainAtAnswer = await plainFiles();
    console.log(`K21: the lock answered ${lock.took} ms after the request (the process exited ${proc.exitedAt ? lock.answeredAt - proc.exitedAt : "-"} ms before the answer)`);
    expect(lock.status).toBe(200);
    expect(lock.json).toEqual({ unlocked: false });
    expect(proc.kills).toBe(1);
    expect(proc.exitedAt, "the process had exited when the lock answered").toBeGreaterThan(0);
    expect(lock.answeredAt).toBeGreaterThanOrEqual(proc.exitedAt);
    expect(lock.took).toBeGreaterThanOrEqual(290);
    expect(lock.took).toBeLessThan(LOCK_CANCEL_BOUND_MS);
    expect(plainAtAnswer).toEqual([]);
    expect(await workDirs()).toEqual([]);
  });

  it("K21b: a process that never exits: the lock answers at the bound (2.0 to 3.0 s), the state published before the wait, its job's place still held; its late exit frees the place and the slot", async () => {
    const launcher = fakeLauncher();
    const pid = await encryptedService({ launcher });
    const { sid } = await source(pid, "audio", "talk.mp3");
    const proc = await transcribe(launcher, pid, sid);
    // The run's end is slow too (a journal write behind another): the bound is one deadline from the request, not
    // counted again for the settle (counted again, the answer would come at about 4 s).
    runSeams.beforeEnd = () => sleep(2_000);
    // The order of the route's steps: the state is published before the wait begins.
    const steps = vi.spyOn(svc!.state, "lockEncryptedNow");
    const published = vi.spyOn(svc!.state, "publishState");
    const settled = vi.spyOn(svc!.state, "lockSettled");
    const t0 = Date.now();
    const lock = await Promise.race([call({ method: "POST", url: `/projects/${pid}/lock` }), sleep(6_000).then(() => "late" as const)]);
    const took = Date.now() - t0;
    console.log(`K21b: the lock answered ${took} ms after the request`);
    expect(lock, "the lock answered within 6 s").not.toBe("late");
    expect((lock as { status: number }).status).toBe(200);
    expect((lock as { json: unknown }).json).toEqual({ unlocked: false });
    expect(took).toBeGreaterThanOrEqual(LOCK_CANCEL_BOUND_MS - 10);
    expect(took).toBeLessThan(LOCK_CANCEL_BOUND_MS + 1_000);
    expect(settled).toHaveBeenCalledTimes(1);
    const waitBegan = settled.mock.invocationCallOrder[0]!;
    // The three calls follow one another: the lock's own steps, the state published, then the wait.
    expect(published.mock.invocationCallOrder, "the call just before the wait is publishState").toContain(waitBegan - 1);
    expect(steps.mock.invocationCallOrder, "the call just before publishState is the lock's own steps").toContain(waitBegan - 2);
    expect(proc.kills).toBe(1);
    expect(proc.exitedAt).toBe(0);
    const held = await workerDirsHeld();
    expect(held, "the job's place is still held").toHaveLength(1);
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(false);
    // The test ends its process: the place and the slot are given back at its exit.
    runSeams.beforeEnd = undefined;
    proc.exit();
    await until(async () => (await workerDirsHeld()).length === 0, 5_000);
    await until(() => slotFree(), 5_000);
    expect(await workDirs()).toEqual([]);
  });

  it("K21c: the lock waits only for its own project: project B's process never exits; a lock of A answers as soon as A's own work has ended", async () => {
    const launcher = fakeLauncher();
    const a = await encryptedService({ launcher });
    const b = await call({ method: "POST", url: "/projects", body: { name: "Plain study", governanceYaml: GOV, encryption: { enabled: false } } });
    expect(b.status, b.body).toBe(200);
    const bid = b.json.project.id as string;
    const talk = await source(bid, "audio", "talk.mp3");
    const procB = await transcribe(launcher, bid, talk.sid);
    // A's own work: an OCR on the worker, which stops at the lock's cancel.
    const scan = await source(a, "report", "scan.pdf", Buffer.from("%PDF-1.4\n"));
    expect(await ocrQueueFor(svc!.state.session!.repo).enqueue(a, scan.sid)).toBe(1);
    await until(() => worker!.jobs.some((j) => j.body.type === "pdf.ocr" && j.polls > 0));
    const lock = await timedLock(a);
    console.log(`K21c: the lock of A answered ${lock.took} ms after the request (B's process still running)`);
    expect(lock.status).toBe(200);
    expect(worker!.jobs.find((j) => j.body.type === "pdf.ocr")!.cancelAsks).toBe(1);
    expect(lock.took).toBeLessThan(LOCK_CANCEL_BOUND_MS - 500);
    expect(procB.kills).toBe(0);
    expect(procB.exitedAt).toBe(0);
    procB.finish();
    await until(async () => ((await call({ url: `/projects/${bid}/sources/${talk.sid}/transcripts` })).json as { versions: unknown[] }).versions.length > 0);
  });

  it("K21d: the wait covers a job that is not a transcription: an OCR of the project that settles 300 ms after the lock; the answer comes after its settle", async () => {
    const launcher = fakeLauncher();
    const pid = await encryptedService({ launcher });
    const scan = await source(pid, "report", "scan.pdf", Buffer.from("%PDF-1.4\n"));
    expect(await ocrQueueFor(svc!.state.session!.repo).enqueue(pid, scan.sid)).toBe(1);
    await until(() => worker!.jobs.some((j) => j.body.type === "pdf.ocr" && j.polls > 0));
    let settledAt = 0;
    let lockAt = 0;
    runSeams.beforeEnd = async () => {
      await sleep(Math.max(0, lockAt + 300 - Date.now()));
      settledAt = Date.now();
    };
    lockAt = Date.now();
    const lock = await timedLock(pid);
    console.log(`K21d: the lock answered ${lock.took} ms after the request (the OCR's run settled ${settledAt ? settledAt - lockAt : "-"} ms after it)`);
    expect(lock.status).toBe(200);
    expect(launcher.procs).toEqual([]); // not a transcription: the worker's HTTP path
    expect(settledAt, "the OCR's run had settled when the lock answered").toBeGreaterThan(0);
    expect(lock.answeredAt).toBeGreaterThanOrEqual(settledAt);
    expect(lock.took).toBeLessThan(LOCK_CANCEL_BOUND_MS);
    expect(await plainFiles()).toEqual([]);
  });

  it("K21e: no worker client, or no job: the lock answers at once", async () => {
    await start({ worker: null });
    expect((await call({ method: "POST", url: "/libraries", body: { path: libRoot(), name: "Lib" } })).status).toBe(200);
    const r = await call({ method: "POST", url: "/projects", body: { name: "Study", governanceYaml: GOV, encryption: { enabled: true, passphrase: PASS } } });
    expect(r.status, r.body).toBe(200);
    expect(svc!.state.session!.workerClient).toBeUndefined();
    const none = await timedLock(r.json.project.id);
    expect(none.status).toBe(200);
    await svc!.close();
    svc = undefined;
    await rm(libRoot(), { recursive: true, force: true });

    const launcher = fakeLauncher();
    const pid = await encryptedService({ launcher });
    await source(pid, "audio", "talk.mp3");
    const idle = await timedLock(pid);
    console.log(`K21e: no worker client: ${none.took} ms; a worker client and no job: ${idle.took} ms`);
    expect(idle.status).toBe(200);
    expect(none.took).toBeLessThan(1_000);
    expect(idle.took).toBeLessThan(1_000);
  });

  it("K21f: the folder-gone lock does not wait (no route answers after the lock's own steps there)", async () => {
    const probe = { answer: "there" as "there" | "gone", intervals: new Map<number, () => void>(), deferred: [] as Array<() => void>, n: 0, now: 0 };
    const clock: FolderWatchClock = {
      setInterval(fn) {
        probe.intervals.set(++probe.n, fn);
        return probe.n;
      },
      clearInterval(h) {
        probe.intervals.delete(h as number);
      },
      now: () => probe.now,
      defer(fn) {
        probe.deferred.push(fn);
      },
    };
    const stat = (): Promise<unknown> => (probe.answer === "there" ? Promise.resolve({ isFile: () => true }) : Promise.reject(Object.assign(new Error("ENOENT: gone"), { code: "ENOENT" })));
    const tick = async () => {
      probe.now += 5_000;
      for (const f of [...probe.intervals.values()]) f();
      for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
      for (const d of probe.deferred.splice(0)) d();
      for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    };
    const launcher = fakeLauncher();
    const pid = await encryptedService({
      launcher,
      // The going stops the session's work as a close does; its grace is short here (the process never exits).
      over: { watchLibraryFolder: (root, onChange, o = {}) => watchLibraryFolder(root, onChange, { ...o, stat, clock }), folderGone: { keysClock: clock }, closeGraceMs: 200 },
    });
    const { sid } = await source(pid, "audio", "talk.mp3");
    const proc = await transcribe(launcher, pid, sid);
    probe.answer = "gone";
    await tick();
    await tick();
    expect(svc!.state.libraryFolderView()).toMatchObject({ gone: true });
    await svc!.state.folderGoneSettled();
    const settled = vi.spyOn(svc!.state, "lockSettled");
    const lock = await timedLock(pid);
    console.log(`K21f: the lock while the folder is gone answered ${lock.took} ms after the request`);
    expect(lock.status, JSON.stringify(lock.json)).toBe(200);
    expect(lock.json).toEqual({ unlocked: false });
    expect(settled).not.toHaveBeenCalled();
    expect(proc.exitedAt).toBe(0); // its process never exited: a wait for it would have taken the whole bound
    expect(lock.took).toBeLessThan(1_000);
    probe.answer = "there";
  });

  it("a second lock during the wait: both are answered, each after the process's exit and before the bound; the project stays locked", async () => {
    const launcher = fakeLauncher({ exitAfterKillMs: 300 });
    const pid = await encryptedService({ launcher });
    const { sid } = await source(pid, "audio", "talk.mp3");
    const proc = await transcribe(launcher, pid, sid);
    const first = timedLock(pid);
    await sleep(50);
    const second = timedLock(pid);
    const [one, two] = await Promise.all([first, second]);
    console.log(`second lock: answered ${one.took} ms and ${two.took} ms after their requests`);
    expect([one.status, two.status]).toEqual([200, 200]);
    expect(proc.exitedAt).toBeGreaterThan(0);
    expect(one.answeredAt).toBeGreaterThanOrEqual(proc.exitedAt);
    expect(two.answeredAt).toBeGreaterThanOrEqual(proc.exitedAt);
    expect(one.took).toBeLessThan(LOCK_CANCEL_BOUND_MS);
    expect(two.took).toBeLessThan(LOCK_CANCEL_BOUND_MS);
    expect((await call({ url: "/projects" })).json.projects.find((p: { id: string }) => p.id === pid).unlocked).toBe(false);
    expect(launcher.procs).toHaveLength(1);
    expect(await plainFiles()).toEqual([]);
  });

  it("an unlock during the wait: it works, both are answered, the project ends unlocked and its cut transcription is offered again once (D.6)", async () => {
    const launcher = fakeLauncher({ exitAfterKillMs: 300 });
    const pid = await encryptedService({ launcher });
    const { sid } = await source(pid, "audio", "talk.mp3");
    const proc = await transcribe(launcher, pid, sid);
    const lock = timedLock(pid);
    await sleep(50);
    const unlock = call({ method: "POST", url: `/projects/${pid}/unlock`, body: { secret: PASS } });
    const [l, u] = await Promise.all([lock, unlock]);
    console.log(`unlock during the wait: the lock answered ${l.took} ms after its request`);
    expect(l.status).toBe(200);
    expect(u.status, u.body).toBe(200);
    expect(proc.kills).toBe(1);
    expect(l.answeredAt).toBeGreaterThanOrEqual(proc.exitedAt);
    expect((await call({ url: "/projects" })).json.projects.find((p: { id: string }) => p.id === pid).unlocked).toBe(true);
    // Offered again once: one more process, which runs the transcription to its end.
    await until(() => launcher.procs.length === 2);
    launcher.procs[1]!.finish();
    const versions = async () => ((await call({ url: `/projects/${pid}/sources/${sid}/transcripts` })).json as { versions: unknown[] }).versions.length;
    await until(async () => (await versions()) > 0);
    await svc!.state.idle();
    await sleep(300);
    expect(launcher.procs).toHaveLength(2);
    expect(await versions()).toBe(2); // its WebVTT and its segments, once
    expect(await workDirs()).toEqual([]);
    expect(await plainFiles()).toEqual([]);
  });

  it("a close of the library during the wait: both are answered; the lock at the bound", async () => {
    const launcher = fakeLauncher();
    const pid = await encryptedService({ launcher });
    const { sid } = await source(pid, "audio", "talk.mp3");
    const proc = await transcribe(launcher, pid, sid);
    const lock = timedLock(pid);
    await sleep(50);
    const close = call({ method: "POST", url: "/libraries/close" });
    const answered = await Promise.race([lock, sleep(4_000).then(() => "late" as const)]);
    expect(answered, "the lock answered within 4 s").not.toBe("late");
    const l = answered as Awaited<typeof lock>;
    const closed = await Promise.race([close, sleep(20_000).then(() => "late" as const)]);
    expect(closed, "the close answered within 20 s").not.toBe("late");
    const c = closed as Awaited<typeof close>;
    console.log(`close during the wait: the lock answered ${l.took} ms after its request`);
    expect(l.status).toBe(200);
    expect(l.json).toEqual({ unlocked: false });
    expect(c.status, c.body).toBe(200);
    expect(l.took).toBeGreaterThanOrEqual(LOCK_CANCEL_BOUND_MS - 10);
    expect(l.took).toBeLessThan(LOCK_CANCEL_BOUND_MS + 1_000);
    expect(svc!.state.session).toBeUndefined();
    proc.exit();
  });

  it("the service's shutdown during the wait: the lock is answered (at the bound) and the shutdown ends", async () => {
    const launcher = fakeLauncher();
    const pid = await encryptedService({ launcher });
    const { sid } = await source(pid, "audio", "talk.mp3");
    const proc = await transcribe(launcher, pid, sid);
    const lock = timedLock(pid);
    await sleep(50);
    const t0 = Date.now();
    const closing = svc!.close();
    const answered = await Promise.race([lock, sleep(4_000).then(() => "late" as const)]);
    expect(answered, "the lock answered within 4 s").not.toBe("late");
    const l = answered as Awaited<typeof lock>;
    await Promise.race([closing, sleep(20_000)]);
    const tookClose = Date.now() - t0;
    console.log(`shutdown during the wait: the lock answered ${l.took} ms after its request; the shutdown ended ${tookClose} ms after it began`);
    expect(l.status).toBe(200);
    expect(l.json).toEqual({ unlocked: false });
    expect(l.took).toBeGreaterThanOrEqual(LOCK_CANCEL_BOUND_MS - 10);
    expect(l.took).toBeLessThan(LOCK_CANCEL_BOUND_MS + 1_000);
    expect(tookClose).toBeLessThan(20_000);
    svc = undefined;
    proc.exit();
  });

  /**
   * The lock through the route while the machine's clock is set (`Date.now`, which the engine's waits and this test's
   * fake process read too): `shift` is added to the real clock from `when` on, either `afterMs` after the request (the
   * waits have begun) or "steps": right after the lock's own steps, between the route's reading of the time and the wait.
   */
  async function lockWithClockSet(pid: string, shift: number, when: number | "steps"): Promise<{ lock: Awaited<ReturnType<typeof call>> | "late"; t0: number; answeredAt: number }> {
    const real = Date.now.bind(Date);
    let now = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => real() + now);
    const own = svc!.state.lockEncryptedNow.bind(svc!.state);
    const steps =
      when === "steps"
        ? vi.spyOn(svc!.state, "lockEncryptedNow").mockImplementation((s, id, why) => {
            const locking = own(s, id, why);
            now = shift;
            return locking;
          })
        : undefined;
    const set = typeof when === "number" ? setTimeout(() => (now = shift), when) : undefined;
    const t0 = real();
    try {
      const lock = await Promise.race([call({ method: "POST", url: `/projects/${pid}/lock` }), sleep(10_000).then(() => "late" as const)]);
      return { lock, t0, answeredAt: real() };
    } finally {
      clearTimeout(set);
      steps?.mockRestore();
      clock.mockRestore();
    }
  }
  const CLOCK_SET_AT: Array<[string, number | "steps"]> = [
    ["150 ms into the wait", 150],
    ["between the lock's own steps and the wait", "steps"],
  ];

  it.each(CLOCK_SET_AT)("the clock set BACK 60 s (%s): the answer still comes at the bound, not at a settle that comes later", async (_when, when) => {
    const launcher = fakeLauncher({ exitAfterKillMs: 300 });
    const pid = await encryptedService({ launcher });
    const { sid } = await source(pid, "audio", "talk.mp3");
    const proc = await transcribe(launcher, pid, sid);
    // The run's settle comes late (about 6 s after the lock), long after the bound.
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    runSeams.beforeEnd = () => Promise.race([gate, sleep(6_000)]);
    const { lock, t0, answeredAt } = await lockWithClockSet(pid, -60_000, when);
    open();
    const took = answeredAt - t0;
    console.log(`clock set back (${_when}): the lock answered ${took} ms after the request`);
    expect(lock, "the lock answered within 10 s").not.toBe("late");
    const l = lock as Awaited<ReturnType<typeof call>>;
    expect(l.status).toBe(200);
    expect(l.json).toEqual({ unlocked: false });
    expect(proc.exitedAt, "the process had exited when the lock answered").toBeGreaterThan(0);
    expect(took).toBeGreaterThanOrEqual(LOCK_CANCEL_BOUND_MS - 10);
    expect(took, "the answer came within the bound although the clock went back").toBeLessThan(LOCK_CANCEL_BOUND_MS + 1_000);
  });

  it.each(CLOCK_SET_AT)("the clock set FORWARD 60 s (%s): the answer still comes only after the process's exit and the run's settle", async (_when, when) => {
    const launcher = fakeLauncher({ exitAfterKillMs: 300 });
    const pid = await encryptedService({ launcher });
    const { sid } = await source(pid, "audio", "talk.mp3");
    const proc = await transcribe(launcher, pid, sid);
    // The run settles 800 ms after its end begins (the process exits 300 ms after its kill): well inside the bound.
    const real = Date.now.bind(Date);
    let settledAt = 0;
    runSeams.beforeEnd = async () => {
      await sleep(800);
      settledAt = real();
    };
    const { lock, t0, answeredAt } = await lockWithClockSet(pid, 60_000, when);
    console.log(`clock set forward (${_when}): the lock answered ${answeredAt - t0} ms after the request; the run settled ${settledAt ? `${settledAt - t0} ms after it` : "not yet"}`);
    expect(lock, "the lock answered within 10 s").not.toBe("late");
    const l = lock as Awaited<ReturnType<typeof call>>;
    expect(l.status).toBe(200);
    expect(l.json).toEqual({ unlocked: false });
    expect(proc.exitedAt, "the process had exited when the lock answered").toBeGreaterThan(0);
    expect(settledAt, "the run had settled when the lock answered").toBeGreaterThan(0);
    expect(answeredAt).toBeGreaterThanOrEqual(settledAt);
    expect(answeredAt - t0).toBeLessThan(LOCK_CANCEL_BOUND_MS);
  });

  it("a plain project's lock through the route does not wait: its transcription's process is not killed and the job runs on to its end", async () => {
    const launcher = fakeLauncher();
    await encryptedService({ launcher });
    const b = await call({ method: "POST", url: "/projects", body: { name: "Plain study", governanceYaml: GOV, encryption: { enabled: false } } });
    expect(b.status, b.body).toBe(200);
    const bid = b.json.project.id as string;
    const talk = await source(bid, "audio", "talk.mp3");
    const proc = await transcribe(launcher, bid, talk.sid);
    const lock = await timedLock(bid);
    console.log(`plain project: the lock answered ${lock.took} ms after the request`);
    expect(lock.status).toBe(200);
    expect(lock.json).toEqual({ unlocked: false });
    expect(lock.took).toBeLessThan(1_000);
    expect(proc.kills).toBe(0);
    expect(proc.exitedAt).toBe(0);
    proc.finish();
    await until(async () => ((await call({ url: `/projects/${bid}/sources/${talk.sid}/transcripts` })).json as { versions: unknown[] }).versions.length > 0);
    expect(launcher.procs).toHaveLength(1);
  });

  it("lockSettled never rejects: for an id no project has it resolves, at once", async () => {
    const launcher = fakeLauncher();
    await encryptedService({ launcher });
    const t0 = performance.now();
    const outcome = await svc!.state.lockSettled(svc!.state.session!, "no-such-project", performance.now()).then(
      () => "resolved",
      (e: unknown) => `rejected: ${String(e)}`,
    );
    const took = performance.now() - t0;
    expect(outcome).toBe("resolved");
    expect(took).toBeLessThan(1_000);
  });

  it("the wait's timers are cleared: a lock whose work stops early (300 ms) leaves none of the timers set in lockSettled (its own and the engine's two waits') uncleared", async () => {
    const launcher = fakeLauncher({ exitAfterKillMs: 300 });
    const pid = await encryptedService({ launcher });
    const { sid } = await source(pid, "audio", "talk.mp3");
    await transcribe(launcher, pid, sid);
    // Every timer created while lockSettled runs its synchronous part (its own, and the engine's two waits it starts).
    const own = svc!.state.lockSettled.bind(svc!.state);
    let inside = false;
    const realSet = globalThis.setTimeout;
    const realClear = globalThis.clearTimeout;
    const set: Array<{ handle: unknown; ms: number }> = [];
    const cleared = new Set<unknown>();
    const settled = vi.spyOn(svc!.state, "lockSettled").mockImplementation((s, id, at) => {
      inside = true;
      try {
        return own(s, id, at);
      } finally {
        inside = false;
      }
    });
    const setSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: (...a: unknown[]) => void, ms?: number, ...a: unknown[]) => {
      const handle = realSet(fn, ms, ...a);
      if (inside) set.push({ handle, ms: ms ?? 0 });
      return handle;
    }) as unknown as typeof setTimeout);
    const clearSpy = vi.spyOn(globalThis, "clearTimeout").mockImplementation(((h: Parameters<typeof clearTimeout>[0]) => {
      cleared.add(h);
      realClear(h);
    }) as typeof clearTimeout);
    let lock: Awaited<ReturnType<typeof timedLock>>;
    let uncleared: number[];
    try {
      lock = await timedLock(pid);
      uncleared = set.filter((t) => t.ms >= 1 && t.ms <= LOCK_SETTLE_BOUND_MS && !cleared.has(t.handle)).map((t) => t.ms);
    } finally {
      clearSpy.mockRestore();
      setSpy.mockRestore();
      settled.mockRestore();
    }
    const counted = set.filter((t) => t.ms >= 1 && t.ms <= LOCK_SETTLE_BOUND_MS).length;
    console.log(`timers: the lock answered ${lock.took} ms after the request; ${counted} timer(s) of 1 ms to the bound set in lockSettled; uncleared ${JSON.stringify(uncleared)}`);
    expect(lock.status).toBe(200);
    expect(lock.took).toBeLessThan(LOCK_SETTLE_BOUND_MS - 500);
    expect(counted, "timers of 1 ms to the bound were set in lockSettled (its own and the engine's two waits')").toBeGreaterThanOrEqual(1);
    expect(uncleared, "every timer lockSettled set was cleared by the answer").toEqual([]);
  });

  /** Both engine waits of the session's worker client never resolve (the bound then rests on lockSettled's own timer). */
  function engineWaitsNever(): () => void {
    const wc = svc!.state.session!.workerClient!;
    const a = vi.spyOn(wc, "processesEnded").mockImplementation(() => new Promise<void>(() => {}));
    const b = vi.spyOn(wc, "settledFor").mockImplementation(() => new Promise<void>(() => {}));
    return () => {
      a.mockRestore();
      b.mockRestore();
    };
  }

  it("the wait's own timer holds the bound: both engine waits never resolve; the lock answers at the bound", async () => {
    const launcher = fakeLauncher();
    const pid = await encryptedService({ launcher });
    const { sid } = await source(pid, "audio", "talk.mp3");
    await transcribe(launcher, pid, sid);
    const restore = engineWaitsNever();
    let lock: Awaited<ReturnType<typeof timedLock>> | "late";
    try {
      lock = await Promise.race([timedLock(pid), sleep(6_000).then(() => "late" as const)]);
    } finally {
      restore();
    }
    console.log(`own timer: the lock answered ${lock === "late" ? "late" : `${lock.took} ms`} after the request`);
    expect(lock, "the lock answered within 6 s").not.toBe("late");
    const l = lock as Awaited<ReturnType<typeof timedLock>>;
    expect(l.status).toBe(200);
    expect(l.json).toEqual({ unlocked: false });
    expect(l.took).toBeGreaterThanOrEqual(LOCK_CANCEL_BOUND_MS - 10);
    expect(l.took).toBeLessThan(LOCK_CANCEL_BOUND_MS + 1_000);
  });

  it("the time left is never more than the bound: an `at` sixty seconds in the future, both engine waits never resolving, resolves within the bound", async () => {
    const launcher = fakeLauncher();
    const pid = await encryptedService({ launcher });
    const restore = engineWaitsNever();
    let late: ReturnType<typeof setTimeout> | undefined;
    const t0 = performance.now();
    let outcome: string;
    try {
      outcome = await Promise.race([
        svc!.state.lockSettled(svc!.state.session!, pid, performance.now() + 60_000).then(() => "resolved"),
        new Promise<string>((r) => (late = setTimeout(() => r("late"), 4_000))),
      ]);
    } finally {
      clearTimeout(late);
      restore();
    }
    const took = performance.now() - t0;
    console.log(`at in the future: lockSettled ${outcome} after ${Math.round(took)} ms`);
    expect(outcome).toBe("resolved");
    expect(took).toBeLessThan(LOCK_CANCEL_BOUND_MS + 1_000);
  });
});
