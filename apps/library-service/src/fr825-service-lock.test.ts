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
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { newId, type PendingProxy } from "@ao/core";
import { WorkerClient, deviceDeps, ocrQueueFor, proxyQueueFor, type Deps } from "@ao/library";
import { editPendingProxies } from "../../../packages/library/src/repo/repo.js";
import { createService, type LibraryService, type ServiceOptions, type WorkerProvider } from "./server.js";
import { makeKit, makeProject } from "../../../packages/library/src/export/test-kit.js";
import { defaultWorkerProvider, workerClientFor } from "./state.js";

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

function provider(w: HeldWorker): WorkerProvider {
  return {
    start: async () => ({
      clientFor: (repo, index) => workerClientFor(WorkerClient, w.endpoint, repo, index),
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
  await svc?.close();
  svc = undefined;
  await worker?.close();
  worker = undefined;
  await rm(tmp, { recursive: true, force: true });
});

/** A service with an encrypted, unlocked project and the worker client in place. */
async function encryptedService(opts: { slowCancel?: boolean } = {}): Promise<string> {
  worker = await heldWorker(opts);
  await start({ worker: provider(worker), autoStartWorker: true });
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
