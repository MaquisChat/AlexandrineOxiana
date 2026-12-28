/**
 * FR-834: a destruction ends the media worker's jobs that run on its files, and destroys their work folders.
 *
 * While the worker runs a job on a file, the job's work folder `<library>/.tmp/worker-<id>/` holds the worker's results
 * (a transcript, OCR text, a viewing copy); an encrypted project's lies in the app's private folder of this computer
 * (decision 38 b) and holds a decrypted copy of the input too. A destruction of
 * that file (and of what was made from it) ends every such job before its change, as a lock ends an encrypted project's
 * job (one cancel, a wait bounded by LOCK_CANCEL_BOUND_MS, the job's promise settled), in plain projects too; every file
 * of the work folder is overwritten and then unlinked with the destruction's own `shredPath`, and an empty file holds the
 * folder's place until the worker says the job ended. From before the plan until the destruction has returned, no new
 * job starts on a file of the plan. After a destruction that went through, the ended job is never run again (its journal
 * record is ended "cancelled"); after one that failed, it stays pending and runs again.
 *
 * The worker is an in-process stand-in (as in fr825-worker-lock.test.ts) that HOLDS each job ("running" until released)
 * and writes its outputs in the clear into the `out` folder it is given, as the real worker does.
 */
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, fstatSync, openSync, readSync, readdirSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import { link, mkdir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { newId, verifyChain, type Asset, type AuditEvent, type Project, type SourceFile } from "@ao/core";
import { addSource, auditEvents, makeKit, makeProject, plainOf, scratchFile, type Kit } from "./export/test-kit.js";
import { queueSeams, retrySeams } from "./destroy-jobs.js";
import { lockOverwriteSeams, overwritesSettled } from "./lock-overwrites.js";
import { shredSeams } from "./fs/shred.js";
import { OcrQueue } from "./import/ocr.js";
import { ProxyQueue } from "./import/proxies.js";
import { readJobJournal } from "./job-journal.js";
import { NoMediaError } from "./capture/link-capture.js";
import { DestroyPlanStaleError, ProjectLockedError } from "./repo/errors.js";
import { editPendingProxies, projectDataKey, writeQueueTurn } from "./repo/repo.js";
import { SimulatedCrash } from "./repo/testing.js";
import { destroyRaw, retentionSeams } from "./retention.js";
import { activeTemp, heldTemp } from "./tmp-registry.js";
import { transcriptionJob, transcriptionRerun } from "./transcription-jobs.js";
import {
  publishSeams,
  DestructionInProgressError,
  JobEndedByDestructionError,
  JobInterruptedError,
  LOCK_CANCEL_BOUND_MS,
  WorkerClient,
  WorkerJobError,
  type JobResult,
  type WorkerJob,
} from "./worker-client.js";
import { keepingWorker } from "./worker-testing.js";
import { ownTempPlace, type OwnTempPlace } from "./working-copies-testing.js";

// FR-837 (R892): `renameSync` is wrapped (pass-through unless a test sets the hook), as in fr834-review-fix.test.ts.
const hooks = vi.hoisted(() => ({
  /** `renameSync` fails with EPERM for a source path this matches. */
  renameFails: undefined as undefined | ((from: string) => boolean),
}));
vi.mock("node:fs", async (orig) => {
  const real = await orig<typeof import("node:fs")>();
  const renameSync = ((from: unknown, to: unknown) => {
    if (hooks.renameFails?.(String(from))) throw Object.assign(new Error("EPERM: operation not permitted, rename"), { code: "EPERM" });
    return real.renameSync(from as string, to as string);
  }) as typeof real.renameSync;
  return { ...real, default: { ...real, renameSync }, renameSync };
});

const TOKEN = "stub-token-0123456789";
const POLL_MS = 10;
/** The recording's bytes (the job's input); found in the clear only in a plain project's stored file or a decrypted copy. */
const IN_MARK = "FR834-input-audio-Pq7Wd3";
/** The worker's output text (a participant's words): written plain by the worker into `out`. */
const OUT_MARK = "FR834-output-words-Kx2Hb9";

let kit: Kit;
/** The test's own temporary place, with the app's private folder in it, where an encrypted project's copies lie (decision 38 b). */
let temp: OwnTempPlace;
const closers: Array<() => Promise<void> | void> = [];
/** Lets go of what a test held back (before the clients close: a close waits for a finish step in progress). */
const releases: Array<() => void> = [];
const unhandled: unknown[] = [];
const onUnhandled = (e: unknown) => void unhandled.push(e);

beforeEach(async () => {
  kit = await makeKit("ao-fr834-");
  temp = ownTempPlace(kit.tmp);
  unhandled.length = 0;
  process.on("unhandledRejection", onUnhandled);
  process.on("uncaughtException", onUnhandled);
});
afterEach(async () => {
  retentionSeams.betweenPlanAndChange = undefined;
  shredSeams.failFor = undefined;
  queueSeams.beforeStore = undefined;
  publishSeams.afterFile = undefined;
  retrySeams.delaysMs = undefined;
  hooks.renameFails = undefined;
  for (const r of releases.splice(0)) r();
  process.off("unhandledRejection", onUnhandled);
  process.off("uncaughtException", onUnhandled);
  for (const c of closers.splice(0)) await c();
  temp.restore();
  await kit.close();
});

const GOV = (encrypted: boolean) => `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
  deidentifiedExportsOnly: true
encryption:
  atRest: ${encrypted ? "required" : "optional"}
consent:
  requireLegalBasis: false
retention:
  rawDataDestroyAfter: 2026-12-01
captureMethods: [manual_upload]
`;

// ---------- the stand-in worker (as fr825-worker-lock.test.ts's) ----------

interface HeldJob {
  id: string;
  body: { type: string; input: string; output: string; params: Record<string, unknown> };
  polls: number;
  cancelAsks: number;
  cancelled: boolean;
  released: boolean;
  /** FR-825 point 4: what the stand-in's done answer carries as `texts` (absent when undefined). */
  texts?: unknown;
}

/**
 * "ok" ends the job "cancelled" at once; "never" never answers the cancel, nor any poll after it; "slow" answers the
 * cancel at once but goes on reporting the job "running" until the test ends it (`stop`).
 */
type CancelMode = "ok" | "never" | "slow";

async function heldWorker(onPost: (job: HeldJob) => Promise<void>, cancelMode: CancelMode = "ok", opts: { onCancel?: (job: HeldJob) => void | Promise<void> } = {}) {
  const jobs: HeldJob[] = [];
  /** FR-863: the jobs whose end this stand-in has answered. */
  const ended = new Set<string>();
  let lastId = 0;
  const requests: string[] = [];
  const hanging: ServerResponse[] = [];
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
      const job: HeldJob = { id: `h${++lastId}`, body: JSON.parse(Buffer.concat(chunks).toString("utf8")), polls: 0, cancelAsks: 0, cancelled: false, released: false };
      await onPost(job).catch(() => {});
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
      job.cancelAsks++;
      await opts.onCancel?.(job);
      if (cancelMode === "never") {
        job.cancelled = true;
        hanging.push(res);
        return;
      }
      if (cancelMode !== "slow") job.cancelled = true;
      return send(202, { id: job.id, status: "running" });
    }
    job.polls++;
    if (job.cancelled && cancelMode === "never") {
      hanging.push(res);
      return;
    }
    if (job.cancelled) return send(200, { id: job.id, status: "cancelled", progress: 0.5 });
    if (!job.released) return send(200, { id: job.id, status: "running", progress: 0.5 });
    return send(200, { id: job.id, status: "done", progress: 1, result: { output: job.body.output, meta: { model: "small", detectedLanguages: ["en"], flaggedCount: 0 }, ...(job.texts !== undefined ? { texts: job.texts } : {}) } });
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
    requests,
    close,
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

/** FR-825 point 4: the transcriber asked for its text hands it over in its done answer and writes nothing. */
async function transcriptInMemory(job: HeldJob): Promise<void> {
  if (job.body.params.returnText !== true) return writeTranscript(job);
  job.texts = {
    "segments.json": JSON.stringify([{ start: 0, end: 1, text: OUT_MARK }]),
    "transcript.vtt": `WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n${OUT_MARK}\n`,
  };
}

/** A file output (a viewing copy, OCR's PDF and its text), written in the clear. */
async function writeFileOutput(job: HeldJob): Promise<void> {
  await mkdir(join(job.body.output, ".."), { recursive: true });
  await writeFile(job.body.output, `${job.body.type} ${OUT_MARK}`);
  if (job.body.type === "pdf.ocr") await writeFile(`${job.body.output}.txt`, OUT_MARK);
}

const writeAny = (job: HeldJob) => (job.body.type === "audio.transcribe" ? writeTranscript(job) : writeFileOutput(job));

// ---------- helpers ----------

async function until(fn: () => boolean | Promise<boolean>, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}

async function walkFiles(dir: string, base = ""): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await walkFiles(join(dir, e.name), rel)));
    else out.push(rel);
  }
  return out;
}

const tmpDir = () => join(kit.lib.root, ".tmp");
const abs = (rel: string) => join(kit.lib.root, ...rel.split("/"));

/** Every file in `places` holding one of the marks in the clear. */
async function plainIn(places: string[], marks: string[]): Promise<string[]> {
  const found: string[] = [];
  for (const place of places) {
    for (const rel of await walkFiles(place)) {
      const raw = await readFile(join(place, rel)).catch(() => null);
      if (raw && marks.some((m) => raw.includes(m))) found.push(rel);
    }
  }
  return found.sort();
}

/** Every file under the library's `.tmp`, or in the private folder, holding the given marks in the clear. */
const plainInTmp = (marks: string[] = [IN_MARK, OUT_MARK]) => plainIn([tmpDir(), temp.copies()], marks);

/** Every file of the whole library, or in the private folder, holding the mark in the clear. */
const plainAnywhere = (mark: string) => plainIn([kit.lib.root, temp.copies()], [mark]);

/** Every file under the library's `.tmp` and in the private folder. */
const workFiles = async () => [...(await walkFiles(tmpDir())), ...(await walkFiles(temp.copies()))];

/** Hard links (outside the library) to each file now in `dir`: an overwrite in place shows through them, an unlink does not. */
async function linksTo(dir: string): Promise<Array<{ name: string; link: string; size: number }>> {
  const out: Array<{ name: string; link: string; size: number }> = [];
  const into = join(kit.tmp, "links", randomUUID());
  await mkdir(into, { recursive: true });
  for (const rel of await walkFiles(dir)) {
    const l = join(into, rel.split("/").join("__"));
    await link(join(dir, rel), l);
    out.push({ name: rel, link: l, size: (await stat(l)).size });
  }
  return out;
}

/** Whether each linked file now holds only zeros, at its full length (overwritten in place). */
async function overwritten(links: Array<{ link: string; size: number }>): Promise<boolean[]> {
  const out: boolean[] = [];
  for (const l of links) {
    const b = await readFile(l.link);
    out.push(b.length === l.size && l.size > 0 && b.every((x) => x === 0));
  }
  return out;
}

/** The work folders by name: in `.tmp`, and (an encrypted project's helper jobs) in the private folder. */
const workEntries = async () => (await Promise.all([tmpDir(), temp.copies()].map((d) => readdir(d).catch(() => [] as string[])))).flat().filter((n) => n.startsWith("worker-")).sort();

async function rawSource(p: Project, extra = 0, mark = IN_MARK): Promise<SourceFile> {
  const files = [{ path: await scratchFile(kit, "interview.mp3", `RAW interview audio bytes ${mark}`), role: "original" as const, handling: "copy" as const }];
  for (let i = 0; i < extra; i++) files.push({ path: await scratchFile(kit, `second-${i}.mp3`, `RAW second recording ${i} FR834-second-${i}`), role: "original", handling: "copy" });
  return addSource(kit, p, { type: "interview", title: "Interview one", identifiable: true, files });
}

async function deriveFrom(p: Project, sourceId: string, parent: string, kind: string, ext: string, body: string): Promise<Asset> {
  const f = await scratchFile(kit, `d.${ext}`, body);
  const [a] = await kit.repo.addDerivedAssets(p.id, sourceId, [
    {
      fromPath: f,
      kind,
      tool: "test",
      ext,
      derivation: { parents: [parent], operation: kind, provider: "test", ranAt: "local", params: {}, at: kit.clock.now.toISOString(), triggeredBy: "tester" },
    },
  ]);
  return a!;
}

/** A job on a stored file (its path), its output in a work folder of its own under `.tmp`. */
const fileJob = (a: Asset, type: WorkerJob["type"] = "pdf.ocr", over: Partial<WorkerJob> = {}): WorkerJob => ({
  type,
  input: abs(a.path),
  inputEncrypted: a.encrypted,
  output: join(tmpDir(), `out-${randomUUID()}`, type === "pdf.ocr" ? "ocr.pdf" : "proxy.jpg"),
  params: {},
  ...over,
});

const destroyEvents = (events: AuditEvent[]) => events.filter((e) => e.action === "delete" && (e.details as { op?: string }).op === "retention.destroy");
const statusOf = async (p: Project, sid: string, id: string) => (await kit.repo.getSource(p.id, sid)).assets.find((a) => a.id === id)?.status;
async function certAssets(p: Project, path: string): Promise<string[]> {
  const c = JSON.parse((await plainOf(kit, p, path.slice(kit.lib.root.length + 1).split("\\").join("/"))).toString("utf8")) as { assets: Array<{ assetId: string }> };
  return c.assets.map((a) => a.assetId).sort();
}
async function journalOf(p: Project) {
  const parsed = await readJobJournal(kit.lib.root, kit.repo.getProject(p.id).folder, p.id, projectDataKey(kit.repo, p.id));
  return [...parsed.records.values()].map((r) => ({ id: r.id, kind: r.kind, status: r.status, error: r.error, kept: r.job !== undefined }));
}

function client(worker: { baseUrl: string; token: string }) {
  const c = new WorkerClient({ repo: kit.repo, worker, pollMs: POLL_MS });
  const offers: string[] = [];
  c.setReoffer((pid) => void offers.push(pid));
  closers.push(() => c.close());
  return { c, offers };
}

/** Starts a transcription of the source's recording (the real job, with its finish step that stores the transcript). */
async function transcribe(c: WorkerClient, p: Project, sf: SourceFile) {
  const id = randomUUID();
  const job = await transcriptionJob(kit.repo, p.id, sf.source.id, {}, { id });
  let settled = false;
  const run = c
    .submit(p.id, job)
    .then((v: JobResult) => v, (e: unknown) => e)
    .finally(() => {
      settled = true;
    });
  return { id, run, settled: () => settled };
}

function track(c: WorkerClient, p: Project, job: WorkerJob) {
  let settled = false;
  const run = c
    .submit(p.id, job)
    .then((v: JobResult) => v, (e: unknown) => e)
    .finally(() => {
      settled = true;
    });
  return { run, settled: () => settled };
}

const DAY = new Date("2026-12-02T10:15:00.000Z");

describe("FR-834: a destruction ends the worker jobs on its files and destroys their work folders", () => {
  it("1. a PLAIN project: a transcription running on the original, destroyed with derived files: the job has settled, its folder's files were overwritten then unlinked, an empty file holds the place, a late write fails, nothing plain in .tmp, one cancel; certificate and audit chain right", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeTranscript, "slow");
    const { c } = client(worker);
    const t = await transcribe(c, p, sf);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    const dir = `worker-${t.id}`;
    const links = await linksTo(join(tmpDir(), dir));
    expect(links.map((l) => l.name).sort()).toEqual(["out/segments.json", "out/transcript.vtt"]);
    expect(await plainInTmp([OUT_MARK])).toEqual([`${dir}/out/segments.json`, `${dir}/out/transcript.vtt`]);
    const shredded: string[] = [];
    shredSeams.failFor = (path) => {
      shredded.push(path);
      return false;
    };

    kit.clock.now = DAY;
    const r = await destroyRaw(kit.repo, p.id, [original.id], "tester", { includeDerived: true });
    // The job has settled by the time the destruction returns.
    expect(t.settled()).toBe(true);
    expect(await t.run).toBeInstanceOf(JobEndedByDestructionError);
    // Every file of the work folder was overwritten in place (zeros at its full length) by shredPath, then unlinked.
    expect(await overwritten(links)).toEqual([true, true]);
    expect(shredded.filter((s) => s.includes(`${dir}-`)).map((s) => s.slice(s.indexOf(`${dir}-`) + dir.length + 1).replace(/^[^/\\]+[/\\]/, "")).sort()).toEqual(["out/segments.json", "out/transcript.vtt"]);
    // The empty file holds the folder's place while the worker has not said the job ended; the worker's late write fails.
    expect(await workEntries()).toEqual([dir]);
    const st = await stat(join(tmpDir(), dir));
    expect(st.isFile()).toBe(true);
    expect(st.size).toBe(0);
    expect(heldTemp.has(dir)).toBe(true);
    await expect(writeTranscript(worker.jobs[0]!)).rejects.toThrow();
    expect(await plainInTmp()).toEqual([]);
    expect(await plainAnywhere(IN_MARK)).toEqual([]);
    expect(worker.jobs[0]!.cancelAsks).toBe(1);
    // The destruction itself is as it is without a job.
    expect(await certAssets(p, r.certificatePath)).toEqual([original.id]);
    const events = await auditEvents(kit, p);
    expect(verifyChain(events).ok).toBe(true);
    expect((await kit.repo.verifyAudit(p.id)).ok).toBe(true);
    expect(destroyEvents(events)).toHaveLength(1);
    expect(await statusOf(p, sf.source.id, original.id)).toBe("destroyed");
    // The worker now says the job stopped: the place is freed; still one cancel.
    worker.stop(worker.jobs[0]!);
    await c.tailsEnded();
    expect(await workEntries()).toEqual([]);
    expect(heldTemp.has(dir)).toBe(false);
    expect(worker.jobs[0]!.cancelAsks).toBe(1);
    expect(unhandled).toEqual([]);
  });

  it("FR-863 (N8): a destruction when the job is done in the worker and its end was not fetched yet: the one cancel drops what the worker kept, the worker answers cancelled, the place is freed; nothing stored, and the worker holds no result", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    // A worker that keeps and forgets its jobs as the real one does (worker-testing.ts): the job has ended before it is asked.
    const worker = await keepingWorker(
      async (job) => {
        await mkdir(job.body.output, { recursive: true });
        await writeFile(join(job.body.output, "transcript.vtt"), `WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n${OUT_MARK}\n`);
        await writeFile(join(job.body.output, "segments.json"), JSON.stringify([{ start: 0, end: 1, text: OUT_MARK }]));
        return { status: "done", result: { output: job.body.output, meta: { model: "small", detectedLanguages: ["en"], flaggedCount: 0, words: OUT_MARK } } };
      },
      { token: TOKEN, closers },
    );
    const c = new WorkerClient({ repo: kit.repo, worker, pollMs: 800 }); // the engine asks only after 800 ms
    closers.push(() => c.close());
    const t = await transcribe(c, p, sf);
    await until(() => worker.jobs.length === 1);
    await new Promise((r) => setTimeout(r, 100));
    expect(worker.requests).toEqual(["POST /jobs"]);
    expect(worker.holds(worker.jobs[0]!)).toBe(true);

    kit.clock.now = DAY;
    await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester", { includeDerived: true });
    expect(t.settled()).toBe(true);
    expect(await t.run).toBeInstanceOf(JobEndedByDestructionError);
    const job = worker.jobs[0]!;
    expect(worker.requests).toEqual(["POST /jobs", "POST /jobs/k1/cancel", "GET /jobs/k1"]);
    expect({ acks: job.acks, holds: worker.holds(job), status: job.status, answered: job.answered }).toEqual({ acks: 1, holds: false, status: undefined, answered: ["cancelled"] });
    await c.tailsEnded();
    expect(heldTemp.has(`worker-${t.id}`)).toBe(false);
    expect(await workEntries()).toEqual([]);
    expect(await plainInTmp()).toEqual([]);
    expect(await statusOf(p, sf.source.id, sf.assets[0]!.id)).toBe("destroyed");
    expect(unhandled).toEqual([]);
  });

  it("2. an ENCRYPTED, unlocked project: the decrypted copy of the input and the plain outputs are overwritten then unlinked; nothing plain is left", async () => {
    const p = await makeProject(kit, GOV(true), true);
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    expect(original.encrypted).toBe(true);
    const worker = await heldWorker(writeTranscript, "slow");
    const { c } = client(worker);
    const t = await transcribe(c, p, sf);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    const dir = `worker-${t.id}`;
    const links = await linksTo(join(temp.copies(), dir));
    expect(links.map((l) => l.name.replace(/^in\/.*$/, "in/<input>")).sort()).toEqual(["in/<input>", "out/segments.json", "out/transcript.vtt"]);
    expect((await plainInTmp([IN_MARK])).length).toBe(1);

    kit.clock.now = DAY;
    const r = await destroyRaw(kit.repo, p.id, [original.id], "tester", { includeDerived: true });
    expect(t.settled()).toBe(true);
    expect(await t.run).toBeInstanceOf(JobEndedByDestructionError);
    expect(await overwritten(links)).toEqual([true, true, true]);
    expect(await plainAnywhere(IN_MARK)).toEqual([]);
    expect(await plainAnywhere(OUT_MARK)).toEqual([]);
    expect((await stat(join(temp.copies(), dir))).size).toBe(0);
    await expect(writeTranscript(worker.jobs[0]!)).rejects.toThrow();
    expect(worker.jobs[0]!.cancelAsks).toBe(1);
    expect(c.heldKeys).toBe(0);
    expect(await certAssets(p, r.certificatePath)).toEqual([original.id]);
    expect(verifyChain(await auditEvents(kit, p)).ok).toBe(true);
    worker.stop(worker.jobs[0]!);
    await c.tailsEnded();
    expect(await workEntries()).toEqual([]);
  });

  it("3. a worker that never answers: two jobs (the original's and its viewing copy's) are ended together; the destruction returns within the bound plus a margin, the folders are destroyed, the names stay held", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const proxy = await deriveFrom(p, sf.source.id, original.id, "proxy", "jpg", `PROXY ${IN_MARK}`);
    const worker = await heldWorker(writeAny, "never");
    const { c } = client(worker);
    const a = await transcribe(c, p, sf);
    const b = track(c, p, fileJob(proxy, "image.proxy"));
    await until(() => worker.jobs.length === 2 && worker.jobs.every((j) => j.polls > 0));
    const links = [...(await linksTo(join(tmpDir(), `worker-${a.id}`)))];
    const dirs = await workEntries();
    expect(dirs).toHaveLength(2);
    for (const d of dirs) if (d !== `worker-${a.id}`) links.push(...(await linksTo(join(tmpDir(), d))));

    kit.clock.now = DAY;
    const t0 = Date.now();
    await destroyRaw(kit.repo, p.id, [original.id], "tester");
    const took = Date.now() - t0;
    expect(a.settled() && b.settled()).toBe(true);
    expect(took).toBeGreaterThanOrEqual(LOCK_CANCEL_BOUND_MS - 50);
    // Ended together: not one bound after another.
    expect(took).toBeLessThan(2 * LOCK_CANCEL_BOUND_MS - 200);
    expect(await a.run).toBeInstanceOf(JobEndedByDestructionError);
    expect(await b.run).toBeInstanceOf(JobEndedByDestructionError);
    expect((await overwritten(links)).every(Boolean)).toBe(true);
    expect(worker.jobs.map((j) => j.cancelAsks)).toEqual([1, 1]);
    expect(await workEntries()).toEqual(dirs);
    for (const d of dirs) {
      expect((await stat(join(tmpDir(), d))).size).toBe(0);
      expect(heldTemp.has(d)).toBe(true);
    }
    expect(await plainInTmp()).toEqual([]);
    expect(await plainAnywhere(IN_MARK)).toEqual([]);
    expect(unhandled).toEqual([]);
  });

  it("4a. with derived files: a job on the viewing copy and a job on a derived text are both ended", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const proxy = await deriveFrom(p, sf.source.id, original.id, "proxy", "jpg", "PROXY bytes");
    const text = await deriveFrom(p, sf.source.id, original.id, "ocr-text", "txt", "derived words");
    const worker = await heldWorker(writeAny, "ok");
    const { c } = client(worker);
    const onProxy = track(c, p, fileJob(proxy, "image.proxy"));
    const onText = track(c, p, fileJob(text, "pdf.ocr"));
    await until(() => worker.jobs.length === 2 && worker.jobs.every((j) => j.polls > 0));
    kit.clock.now = DAY;
    const r = await destroyRaw(kit.repo, p.id, [original.id], "tester", { includeDerived: true });
    expect(await onProxy.run).toBeInstanceOf(JobEndedByDestructionError);
    expect(await onText.run).toBeInstanceOf(JobEndedByDestructionError);
    expect(worker.jobs.map((j) => j.cancelAsks)).toEqual([1, 1]);
    expect(await certAssets(p, r.certificatePath)).toEqual([original.id, proxy.id, text.id].sort());
    expect(await plainInTmp([OUT_MARK])).toEqual([]);
    expect(await workEntries()).toEqual([]);
  });

  it("4b. without derived files: the job on the viewing copy is ended; the job on the derived text (not in the plan) is left running and stores its result", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const proxy = await deriveFrom(p, sf.source.id, original.id, "proxy", "jpg", "PROXY bytes");
    const text = await deriveFrom(p, sf.source.id, original.id, "ocr-text", "txt", "derived words");
    const worker = await heldWorker(writeAny, "ok");
    const { c } = client(worker);
    const onProxy = track(c, p, fileJob(proxy, "image.proxy"));
    let finished = 0;
    const onText = track(c, p, fileJob(text, "pdf.ocr", { finish: async () => void finished++ }));
    await until(() => worker.jobs.length === 2 && worker.jobs.every((j) => j.polls > 0));
    const textJob = worker.jobs.find((j) => j.body.type === "pdf.ocr")!;
    kit.clock.now = DAY;
    const r = await destroyRaw(kit.repo, p.id, [original.id], "tester");
    expect(await onProxy.run).toBeInstanceOf(JobEndedByDestructionError);
    expect(onText.settled()).toBe(false);
    expect(textJob.cancelAsks).toBe(0);
    expect(await certAssets(p, r.certificatePath)).toEqual([original.id, proxy.id].sort());
    textJob.released = true;
    const res = (await onText.run) as JobResult;
    expect(res.files.map((f) => f.slice(f.lastIndexOf("/") + 1)).sort()).toEqual(["ocr.pdf", "ocr.pdf.txt"]);
    expect(finished).toBe(1);
  });

  it("5. a job on another original of the same source (not destroyed) and a transcription of another source are left running; they finish and store their results", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p, 1);
    const [a, b] = sf.assets;
    const other = await rawSource(p, 0, "FR834-other-source");
    const worker = await heldWorker(writeAny, "ok");
    const { c } = client(worker);
    let finished = 0;
    const onB = track(c, p, fileJob(b!, "pdf.ocr", { finish: async () => void finished++ }));
    const onOther = await transcribe(c, p, other);
    await until(() => worker.jobs.length === 2 && worker.jobs.every((j) => j.polls > 0));
    kit.clock.now = DAY;
    await destroyRaw(kit.repo, p.id, [a!.id], "tester", { includeDerived: true });
    expect(onB.settled() || onOther.settled()).toBe(false);
    expect(worker.jobs.map((j) => j.cancelAsks)).toEqual([0, 0]);
    for (const j of worker.jobs) j.released = true;
    expect(((await onB.run) as JobResult).files).toHaveLength(2);
    expect(finished).toBe(1);
    expect(((await onOther.run) as JobResult).files).toHaveLength(2);
    const stored = (await kit.repo.getSource(p.id, other.source.id)).assets.filter((x) => x.kind === "transcript");
    expect(stored.length).toBeGreaterThan(0);
    expect(await statusOf(p, sf.source.id, b!.id)).toBeUndefined();
  });

  it("6. a new job on a planned file, started between the plan and the change: refused (typed), nothing sent, nothing copied, no folder made, no record; after the destruction it is refused as today", async () => {
    const p = await makeProject(kit, GOV(true), true);
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeAny, "ok");
    const { c } = client(worker);
    const id = randomUUID();
    let refused: unknown;
    let viaTranscription: unknown;
    let entriesDuring: string[] = [];
    retentionSeams.betweenPlanAndChange = async () => {
      refused = await c.submit(p.id, { ...fileJob(original, "audio.transcribe"), output: join(tmpDir(), `worker-${id}`, "transcript"), id }).catch((e: unknown) => e);
      viaTranscription = await transcriptionJob(kit.repo, p.id, sf.source.id, {}, { id: randomUUID() }).catch((e: unknown) => e);
      entriesDuring = await workEntries();
    };
    kit.clock.now = DAY;
    await destroyRaw(kit.repo, p.id, [original.id], "tester");
    expect(refused).toBeInstanceOf(DestructionInProgressError);
    expect(viaTranscription).toBeInstanceOf(DestructionInProgressError);
    expect(worker.requests).toEqual([]);
    expect(entriesDuring).toEqual([]);
    expect(await journalOf(p)).toEqual([]);
    expect(await plainAnywhere(IN_MARK)).toEqual([]);
    // After it: refused as today (the recording is destroyed: the transcription's job cannot be made).
    expect(await transcriptionJob(kit.repo, p.id, sf.source.id, {}, { id: randomUUID() }).catch((e: unknown) => e)).toBeInstanceOf(NoMediaError);
  });

  it("7. a late derived file makes the plan stale (FR-832) and a job runs on that late file: the next attempt ends it and destroys its folder", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeAny, "ok");
    const { c } = client(worker);
    let late: Asset | undefined;
    let onLate: ReturnType<typeof track> | undefined;
    let links: Array<{ name: string; link: string; size: number }> = [];
    const attempts: number[] = [];
    retentionSeams.betweenPlanAndChange = async ({ attempt }) => {
      attempts.push(attempt);
      if (attempt !== 0) return;
      late = await deriveFrom(p, sf.source.id, original.id, "ocr-text", "txt", "late words");
      onLate = track(c, p, fileJob(late, "pdf.ocr"));
      await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
      const [d] = await workEntries();
      links = await linksTo(join(tmpDir(), d!));
      // The late file is not in this attempt's plan: its job is not refused and not ended.
      expect(worker.jobs[0]!.cancelAsks).toBe(0);
    };
    kit.clock.now = DAY;
    const r = await destroyRaw(kit.repo, p.id, [original.id], "tester", { includeDerived: true });
    expect(attempts).toEqual([0, 1]);
    expect(await onLate!.run).toBeInstanceOf(JobEndedByDestructionError);
    expect(worker.jobs[0]!.cancelAsks).toBe(1);
    expect(links.length).toBeGreaterThan(0);
    expect((await overwritten(links)).every(Boolean)).toBe(true);
    expect(await plainInTmp([OUT_MARK])).toEqual([]);
    expect(await certAssets(p, r.certificatePath)).toEqual([original.id, late!.id].sort());
  });

  it("8. every attempt stale: the destruction fails; the ended job is still pending, is offered again and resumePending runs it again; new jobs on those files are allowed again", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeAny, "ok");
    const { c, offers } = client(worker);
    const t = await transcribe(c, p, sf);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    retentionSeams.betweenPlanAndChange = async ({ attempt }) => void (await deriveFrom(p, sf.source.id, original.id, "ocr-text", "txt", `late ${attempt}`));
    kit.clock.now = DAY;
    const err = await destroyRaw(kit.repo, p.id, [original.id], "tester", { includeDerived: true }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DestroyPlanStaleError);
    expect(await t.run).toBeInstanceOf(JobEndedByDestructionError);
    expect(worker.jobs[0]!.cancelAsks).toBe(1);
    expect(await journalOf(p)).toEqual([{ id: t.id, kind: "audio.transcribe", status: "running", error: undefined, kept: true }]);
    expect(offers).toEqual([p.id]);
    retentionSeams.betweenPlanAndChange = undefined;
    // Run again, with its finish step (as the app's rerun gives it).
    const ran = c.resumePending(p.id, { prepare: (rec) => transcriptionRerun(kit.repo, rec) });
    await until(() => worker.jobs.length === 2 && worker.jobs[1]!.polls > 0);
    worker.jobs[1]!.released = true;
    const out = await ran;
    expect(out.map((o) => ({ id: o.id, ok: o.result !== undefined }))).toEqual([{ id: t.id, ok: true }]);
    expect((await journalOf(p)).map((r) => r.status)).toEqual(["done"]);
    // A new job on the same file is not refused.
    const again = track(c, p, fileJob(original, "pdf.ocr"));
    await until(() => worker.jobs.length === 3);
    worker.jobs[2]!.released = true;
    expect(((await again.run) as JobResult).files).toHaveLength(2);
  });

  it("9. after a destruction that went through: resumePending, the client's re-offer and a restart never run the ended job; the journal shows it ended (cancelled), never failed", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeTranscript, "ok");
    const { c, offers } = client(worker);
    const t = await transcribe(c, p, sf);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    kit.clock.now = DAY;
    await destroyRaw(kit.repo, p.id, [original.id], "tester");
    expect(await t.run).toBeInstanceOf(JobEndedByDestructionError);
    expect(await journalOf(p)).toEqual([{ id: t.id, kind: "audio.transcribe", status: "cancelled", error: "CANCELLED", kept: false }]);
    expect(offers).toEqual([]);
    expect(await c.resumePending(p.id)).toEqual([]);
    expect(await c.resumePending()).toEqual([]);
    // A restart: a new client on the same library, the default re-offer.
    const kit2 = await kit.reopen();
    const fresh = new WorkerClient({ repo: kit2, worker, pollMs: POLL_MS });
    closers.push(() => fresh.close());
    expect(await fresh.resumePending()).toEqual([]);
    expect(worker.jobs).toHaveLength(1);
    expect((await journalOf(p)).filter((r) => r.status === "failed")).toEqual([]);
  });

  it("10a. a lock of the project while the destruction is ending its job: one cancel in all, nothing unhandled, the folder destroyed, the name released once the worker says the job ended", async () => {
    const p = await makeProject(kit, GOV(true), true);
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    let locked = false;
    const worker = await heldWorker(writeTranscript, "slow", {
      onCancel: async () => {
        locked = true;
        await kit.repo.lockProject(p.id);
      },
    });
    const { c } = client(worker);
    const t = await transcribe(c, p, sf);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    const dir = `worker-${t.id}`;
    // FR-828 Part 0 (C.5.2): the lock takes the set-aside folder, and a file with a second name is never written there
    // (B1): read descriptors held on its files (not hard links) show the zeros.
    const held = (await walkFiles(join(temp.copies(), dir))).map((rel) => openSync(join(temp.copies(), dir, rel), "r"));
    onTestFinished(() => held.forEach((fd) => closeSync(fd)));
    kit.clock.now = DAY;
    const err = await destroyRaw(kit.repo, p.id, [original.id], "tester").catch((e: unknown) => e);
    expect(locked).toBe(true);
    expect(err).toBeInstanceOf(ProjectLockedError);
    expect(t.settled()).toBe(true);
    expect(await t.run).toBeInstanceOf(JobEndedByDestructionError);
    expect(await overwritesSettled(p.id, Date.now() + 10_000)).toEqual({ pending: 0 });
    expect(held.map(heldZeros)).toEqual([true, true, true]);
    expect(await plainInTmp()).toEqual([]);
    expect(heldTemp.has(dir)).toBe(true);
    worker.stop(worker.jobs[0]!);
    await c.tailsEnded();
    expect(heldTemp.has(dir)).toBe(false);
    expect(await workEntries()).toEqual([]);
    expect(worker.jobs[0]!.cancelAsks).toBe(1);
    expect(unhandled).toEqual([]);
    // The destruction did not happen: the job stays pending and runs again at the unlock.
    await kit.repo.unlockProject(p.id, "correct horse battery staple");
    expect((await journalOf(p)).map((r) => r.status)).toEqual(["running"]);
  });

  it("10a-link. as 10a, with a working file to which another program has given a SECOND NAME (a hard link): the lock deletes it and counts it in its log line, it does not overwrite it (a lock writes only into files that have no name left); the set-aside name is gone when lockProject returns; the second name still holds the content", async () => {
    const lines: string[] = [];
    lockOverwriteSeams.log = (l) => void lines.push(l);
    onTestFinished(() => {
      lockOverwriteSeams.log = undefined;
    });
    const p = await makeProject(kit, GOV(true), true);
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    let locked = false;
    let asideAtLock: string[] | undefined;
    let asideBefore: string[] | undefined;
    const worker = await heldWorker(writeTranscript, "slow", {
      onCancel: async () => {
        locked = true;
        asideBefore = readdirSync(temp.copies()).filter((n) => n.startsWith(`${dir}-`));
        await kit.repo.lockProject(p.id);
        asideAtLock = readdirSync(temp.copies()).filter((n) => n.startsWith(`${dir}-`));
      },
    });
    const { c } = client(worker);
    const t = await transcribe(c, p, sf);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    const dir = `worker-${t.id}`;
    const rels = await walkFiles(join(temp.copies(), dir));
    const input = rels.find((r) => r.startsWith("in/"))!;
    expect(input).toBeDefined();
    // Another program gives the decrypted copy of the input a second name (outside the library).
    const second = join(kit.tmp, `second-name-${randomUUID()}`);
    await link(join(temp.copies(), dir, input), second);
    const content = await readFile(second);
    expect(content.includes(IN_MARK)).toBe(true);
    const others = rels.filter((r) => r !== input);
    const held = others.map((rel) => openSync(join(temp.copies(), dir, rel), "r"));
    onTestFinished(() => held.forEach((fd) => closeSync(fd)));
    kit.clock.now = DAY;
    const err = await destroyRaw(kit.repo, p.id, [original.id], "tester").catch((e: unknown) => e);
    expect(locked).toBe(true);
    expect(err).toBeInstanceOf(ProjectLockedError);
    expect(await t.run).toBeInstanceOf(JobEndedByDestructionError);
    expect(asideBefore).toHaveLength(1);
    expect(asideAtLock).toEqual([]);
    expect(await overwritesSettled(p.id, Date.now() + 10_000)).toEqual({ pending: 0 });
    expect((await readFile(second)).equals(content)).toBe(true);
    expect(held.map(heldZeros)).toEqual(others.map(() => true));
    expect(lines).toEqual(["A lock deleted 1 working files of a job without overwriting them, and 0 overwrites of working files failed (FR-828)."]);
    expect(await plainInTmp()).toEqual([]);
    worker.stop(worker.jobs[0]!);
    await c.tailsEnded();
    expect(await workEntries()).toEqual([]);
    expect(unhandled).toEqual([]);
  });

  it("10a-stale. a lock and an unlock after the destruction began and before its cut (the project's lock stop is then a new one); a job that started after the unlock is cut; a lock inside the worker's cancel takes its set-aside folder: no set-aside name is left when lockProject returns, and the held descriptors read zeros", async () => {
    const p = await makeProject(kit, GOV(true), true);
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    let dir: string | undefined;
    let asideAtLock: string[] | undefined;
    let held: number[] = [];
    onTestFinished(() => held.forEach((fd) => closeSync(fd)));
    const worker = await heldWorker(writeTranscript, "slow", {
      onCancel: async () => {
        await kit.repo.lockProject(p.id);
        asideAtLock = readdirSync(temp.copies()).filter((n) => n.startsWith(`${dir}-`));
      },
    });
    const { c } = client(worker);
    let t: Awaited<ReturnType<typeof transcribe>> | undefined;
    // The destruction's first read of a source (after `beginDestruction`, before its plan is covered): the project is
    // locked and unlocked there, and the job starts after the unlock.
    const getSource = kit.repo.getSource.bind(kit.repo);
    let once = false;
    vi.spyOn(kit.repo, "getSource").mockImplementation(async (projectId: string, id: string) => {
      if (!once) {
        once = true;
        await kit.repo.lockProject(p.id);
        await kit.repo.unlockProject(p.id, "correct horse battery staple");
        t = await transcribe(c, p, sf);
        await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
        dir = `worker-${t.id}`;
        held = (await walkFiles(join(temp.copies(), dir))).map((rel) => openSync(join(temp.copies(), dir!, rel), "r"));
      }
      return getSource(projectId, id);
    });
    kit.clock.now = DAY;
    const err = await destroyRaw(kit.repo, p.id, [original.id], "tester").catch((e: unknown) => e);
    expect(once).toBe(true);
    expect(err).toBeInstanceOf(ProjectLockedError);
    expect(await t!.run).toBeInstanceOf(JobEndedByDestructionError);
    expect(asideAtLock).toEqual([]);
    expect(await overwritesSettled(p.id, Date.now() + 10_000)).toEqual({ pending: 0 });
    expect(held.length).toBeGreaterThan(0);
    expect(held.map(heldZeros)).toEqual(held.map(() => true));
    expect(await plainInTmp()).toEqual([]);
    worker.stop(worker.jobs[0]!);
    await c.tailsEnded();
    expect(await workEntries()).toEqual([]);
    expect(unhandled).toEqual([]);
  });

  it("10b. a destruction while a lock is ending the same job (lock, unlock, destroy within the bound): one cancel in all, nothing unhandled, nothing readable, the name released once; the ended job never runs again", async () => {
    const p = await makeProject(kit, GOV(true), true);
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeTranscript, "slow");
    const { c } = client(worker);
    const t = await transcribe(c, p, sf);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    const dir = `worker-${t.id}`;
    await kit.repo.lockProject(p.id);
    await kit.repo.unlockProject(p.id, "correct horse battery staple");
    expect(t.settled()).toBe(false); // the lock's bound has not run out
    kit.clock.now = DAY;
    await destroyRaw(kit.repo, p.id, [original.id], "tester");
    expect(t.settled()).toBe(true);
    expect(await t.run).toBeInstanceOf(ProjectLockedError);
    expect(await plainAnywhere(IN_MARK)).toEqual([]);
    expect(await plainInTmp()).toEqual([]);
    expect((await stat(join(temp.copies(), dir))).size).toBe(0);
    worker.stop(worker.jobs[0]!);
    await c.tailsEnded();
    expect(heldTemp.has(dir)).toBe(false);
    expect(await workEntries()).toEqual([]);
    expect(worker.jobs[0]!.cancelAsks).toBe(1);
    expect(unhandled).toEqual([]);
    expect(await journalOf(p)).toEqual([{ id: t.id, kind: "audio.transcribe", status: "cancelled", error: "CANCELLED", kept: false }]);
    expect(await c.resumePending(p.id)).toEqual([]);
    expect(worker.jobs).toHaveLength(1);
  });

  it("11. a crash between the jobs' end and the destruction's change: at the next start nothing of the folder is readable, and the job (its destruction did not happen) runs again", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeTranscript, "ok");
    const { c } = client(worker);
    const t = await transcribe(c, p, sf);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    const dir = `worker-${t.id}`;
    const links = await linksTo(join(tmpDir(), dir));
    let plainAtCrash: string[] = ["not looked"];
    retentionSeams.betweenPlanAndChange = async () => {
      plainAtCrash = await plainInTmp();
      throw new SimulatedCrash("the process died between the jobs' end and the change");
    };
    kit.clock.now = DAY;
    await expect(destroyRaw(kit.repo, p.id, [original.id], "tester")).rejects.toBeInstanceOf(SimulatedCrash);
    expect(plainAtCrash).toEqual([]);
    expect(await overwritten(links)).toEqual([true, true]);
    retentionSeams.betweenPlanAndChange = undefined;
    await c.close();
    const again = await kit.reopen();
    expect(await plainInTmp()).toEqual([]);
    expect(existsSync(join(tmpDir(), dir))).toBe(false);
    expect(await statusOf(p, sf.source.id, original.id)).toBeUndefined();
    const fresh = new WorkerClient({ repo: again, worker, pollMs: POLL_MS });
    closers.push(() => fresh.close());
    const ran = fresh.resumePending(p.id, { prepare: (rec) => transcriptionRerun(again, rec) });
    await until(() => worker.jobs.length === 2 && worker.jobs[1]!.polls > 0);
    worker.jobs[1]!.released = true;
    expect((await ran).map((o) => ({ id: o.id, ok: o.result !== undefined }))).toEqual([{ id: t.id, ok: true }]);
  });
  it("12. a PLAIN project whose caller's own cancel the worker never answers (it waits for ever, as before FR-834): the destruction still ends the job within the bound, with no second cancel", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeAny, "never");
    const { c } = client(worker);
    const ac = new AbortController();
    const t = track(c, p, fileJob(original, "pdf.ocr", { signal: ac.signal }));
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    ac.abort();
    await until(() => worker.jobs[0]!.cancelAsks === 1);
    kit.clock.now = DAY;
    const t0 = Date.now();
    await destroyRaw(kit.repo, p.id, [original.id], "tester");
    expect(Date.now() - t0).toBeLessThan(2 * LOCK_CANCEL_BOUND_MS - 200);
    expect(t.settled()).toBe(true);
    const err = await t.run;
    expect(err).toBeInstanceOf(WorkerJobError);
    expect((err as WorkerJobError).code).toBe("CANCELLED");
    expect(worker.jobs[0]!.cancelAsks).toBe(1);
    expect(await plainInTmp()).toEqual([]);
  });

  it("13. a job held in its finish step (not bounded by the worker): the destruction waits for it no longer than two bounds in all (R891 1); its folder (the published transcript) is destroyed all the same", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeTranscript, "ok");
    const { c } = client(worker);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    onTestFinished(() => release());
    let inFinish = false;
    const id = randomUUID();
    const t = track(c, p, { ...fileJob(original, "audio.transcribe"), id, output: join(tmpDir(), `worker-${id}`, "transcript"), finish: async () => {
      inFinish = true;
      await held;
    } });
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    worker.jobs[0]!.released = true;
    await until(() => inFinish);
    const links = await linksTo(join(tmpDir(), `worker-${id}`));
    expect(links.length).toBeGreaterThan(0);
    kit.clock.now = DAY;
    const t0 = Date.now();
    await destroyRaw(kit.repo, p.id, [original.id], "tester");
    const took = Date.now() - t0;
    expect(took).toBeGreaterThanOrEqual(2 * LOCK_CANCEL_BOUND_MS - 50);
    expect(took).toBeLessThan(2 * LOCK_CANCEL_BOUND_MS + 1_000);
    expect((await overwritten(links)).every(Boolean)).toBe(true);
    expect(await plainInTmp()).toEqual([]);
    release();
    await t.run;
  });
  it("14. a job left pending on a planned file (interrupted earlier) is not run, nor prepared, by a resubmission during the destruction; nothing is reported for it and nothing is sent", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeTranscript, "ok");
    const { c } = client(worker);
    const ac = new AbortController();
    const id = randomUUID();
    const job = await transcriptionJob(kit.repo, p.id, sf.source.id, {}, { id });
    const first = c.submit(p.id, { ...job, signal: ac.signal }).catch((e: unknown) => e);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    ac.abort(new JobInterruptedError());
    expect(await first).toBeInstanceOf(JobInterruptedError);
    expect((await journalOf(p)).map((r) => r.status)).toEqual(["running"]);
    let prepared = 0;
    let during: unknown;
    retentionSeams.betweenPlanAndChange = async () => {
      during = await c.resumePending(p.id, {
        prepare: (rec) => {
          prepared++;
          return transcriptionRerun(kit.repo, rec);
        },
      });
    };
    kit.clock.now = DAY;
    await destroyRaw(kit.repo, p.id, [original.id], "tester");
    expect(during).toEqual([]);
    expect(prepared).toBe(0);
    expect(worker.jobs).toHaveLength(1);
  });
});

// ---------- Ruling R882: the OCR and viewing-copy queues' own folders; a destruction during the publishing step ----------

/** As GOV, with the location rule "keep" (a viewing copy is then stored without reading its tags). */
const GOVQ = (encrypted: boolean) => `${GOV(encrypted)}sharing:
  locationMetadata: keep
`;

type QueueKind = "ocr" | "proxy";
const PREFIX: Record<QueueKind, string> = { ocr: "worker-ocr-", proxy: "worker-proxy-" };
const queueEntries = async (kind: QueueKind) => (await readdir(tmpDir()).catch(() => [] as string[])).filter((n) => n.startsWith(PREFIX[kind]));

/** A source with one original (a scanned PDF for OCR, a photo for a viewing copy), its queue entry, and its queue running on `c`. */
async function queued(kind: QueueKind, p: Project, c: WorkerClient) {
  const name = kind === "ocr" ? "scan.pdf" : "photo.jpg";
  const sf = await addSource(kit, p, {
    type: "interview",
    title: "Queued one",
    identifiable: true,
    files: [{ path: await scratchFile(kit, name, `RAW ${name} bytes ${IN_MARK}`), role: "original", handling: "copy" }],
  });
  const original = sf.assets[0]!;
  let result: Promise<unknown>;
  if (kind === "ocr") {
    const q = new OcrQueue({ repo: kit.repo, worker: c, attempts: 1 });
    closers.push(() => q.dispose());
    const results: unknown[] = [];
    q.onResult((r) => void results.push(r));
    await q.enqueue(p.id, sf.source.id);
    result = q.idle().then(() => results);
  } else {
    await editPendingProxies(kit.repo, p.id, sf.source.id, () => [{ id: newId(), type: "image.proxy", assetId: original.id, location: "keep", queuedAt: "2026-11-10T09:30:00.000Z" }]);
    const q = new ProxyQueue({ repo: kit.repo, worker: c, attempts: 1 });
    closers.push(() => q.dispose());
    const results: unknown[] = [];
    q.onResult((r) => void results.push(r));
    q.enqueue(p.id, sf.source.id);
    result = q.idle().then(() => results);
  }
  return { sf, original, result };
}

const pendingOf = async (kind: QueueKind, p: Project, sid: string) => {
  const sf = await kit.repo.getSource(p.id, sid);
  return (kind === "ocr" ? sf.pendingOcr : sf.pendingProxies) ?? [];
};

/** Every file under `.tmp` and in the private folder is empty (an empty file holding a worker folder's place until the worker says its job ended). */
async function onlyEmptyInTmp(): Promise<boolean> {
  for (const place of [tmpDir(), temp.copies()]) for (const rel of await walkFiles(place)) if ((await stat(join(place, rel))).size > 0) return false;
  return true;
}

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  return { open, opened };
}

describe("FR-834 (Ruling R882 A): a destruction covers the OCR and viewing-copy queues' own folders", () => {
  for (const kind of ["ocr", "proxy"] as const) {
    it(`${kind} (i): while its worker job runs: the queue's folder (and the job's) overwritten then removed; nothing readable under .tmp when the destruction returns; the entry dropped`, async () => {
      const p = await makeProject(kit, GOVQ(false));
      const worker = await heldWorker(writeAny, "ok");
      const { c } = client(worker);
      const { sf, original, result } = await queued(kind, p, c);
      await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
      const [qdir] = await queueEntries(kind);
      expect(qdir).toBeDefined();
      // Content in the queue's own folder while the job runs (as a step of the queue may leave there).
      await writeFile(join(tmpDir(), qdir!, "partial.bin"), `partial ${OUT_MARK}`);
      const links = [];
      for (const d of await workEntries()) links.push(...(await linksTo(join(tmpDir(), d))));
      expect(links.some((l) => l.name === "partial.bin")).toBe(true);
      kit.clock.now = DAY;
      await destroyRaw(kit.repo, p.id, [original.id], "tester");
      expect(await overwritten(links)).toEqual(links.map(() => true));
      expect(await queueEntries(kind)).toEqual([]);
      expect(heldTemp.has(qdir!)).toBe(false);
      expect(await plainInTmp()).toEqual([]);
      expect(await onlyEmptyInTmp()).toBe(true);
      expect(await result).toEqual([expect.objectContaining({ ok: false, code: "PENDING" })]);
      expect(await pendingOf(kind, p, sf.source.id)).toEqual([]);
      expect(worker.jobs[0]!.cancelAsks).toBe(1);
      await c.tailsEnded();
      expect(await workFiles()).toEqual([]);
    });

    for (const encrypted of kind === "proxy" ? [false, true] : [false]) {
      it(`${kind} (ii)${encrypted ? " ENCRYPTED" : ""}: after its worker job, before the store: the published files overwritten then removed; nothing under .tmp when the destruction returns`, async () => {
        const p = await makeProject(kit, GOVQ(encrypted), encrypted);
        const worker = await heldWorker(writeAny, "ok");
        const { c } = client(worker);
        const atStore = gate();
        const go = gate();
        queueSeams.beforeStore = async () => {
          atStore.open();
          await go.opened;
        };
        const { sf, original, result } = await queued(kind, p, c);
        await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
        worker.jobs[0]!.released = true;
        await atStore.opened;
        const [qdir] = await queueEntries(kind);
        const links = await linksTo(join(tmpDir(), qdir!));
        expect(links.length).toBeGreaterThan(0);
        // FR-826 (1): no readable copy for the check beside the sealed one.
        if (encrypted) expect(await plainInTmp()).toEqual([]);
        else expect((await plainInTmp([OUT_MARK])).length).toBeGreaterThan(0);
        kit.clock.now = DAY;
        const destroying = destroyRaw(kit.repo, p.id, [original.id], "tester");
        // The store goes on once the destruction has reached the item.
        await until(() => heldTemp.has(qdir!));
        go.open();
        await destroying;
        expect(await overwritten(links)).toEqual(links.map(() => true));
        expect(await workFiles()).toEqual([]);
        expect(heldTemp.has(qdir!)).toBe(false);
        expect(await result).toEqual([expect.objectContaining({ ok: false, code: "PENDING" })]);
        expect(await pendingOf(kind, p, sf.source.id)).toEqual([]);
        expect((await kit.repo.getSource(p.id, sf.source.id)).assets.filter((a) => a.role === "derived")).toEqual([]);
      });
    }

    it(`${kind} (iii): while its store waits in the write queue: the folder is not overwritten under the waiting item (R891 1), and is once it has ended; nothing under .tmp when the destruction returns`, async () => {
      const p = await makeProject(kit, GOVQ(false));
      const worker = await heldWorker(writeAny, "ok");
      const { c } = client(worker);
      const atStore = gate();
      queueSeams.beforeStore = async () => atStore.open();
      const { sf, original, result } = await queued(kind, p, c);
      await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
      // Another change holds the write queue: the store will wait behind it.
      const turn = gate();
      const held = writeQueueTurn(kit.repo)(() => turn.opened);
      worker.jobs[0]!.released = true;
      await atStore.opened;
      const [qdir] = await queueEntries(kind);
      const links = await linksTo(join(tmpDir(), qdir!));
      expect(links.length).toBeGreaterThan(0);
      let seen: boolean[] = [];
      retentionSeams.betweenPlanAndChange = async () => {
        // At the bound the item (its store waiting) has not ended: its folder is not overwritten under it (R891 1).
        seen = await overwritten(links);
        turn.open();
      };
      kit.clock.now = DAY;
      const t0 = Date.now();
      await destroyRaw(kit.repo, p.id, [original.id], "tester");
      expect(Date.now() - t0).toBeLessThan(2 * LOCK_CANCEL_BOUND_MS);
      await held;
      expect(seen).toEqual(links.map(() => false));
      expect(await overwritten(links)).toEqual(links.map(() => true));
      expect(await workFiles()).toEqual([]);
      expect(await result).toEqual([expect.objectContaining({ ok: false, code: "PENDING" })]);
      expect(await pendingOf(kind, p, sf.source.id)).toEqual([]);
      expect((await kit.repo.getSource(p.id, sf.source.id)).assets.filter((a) => a.role === "derived")).toEqual([]);
    });

    it(`${kind}: with no destruction near it, the folder is removed plainly (not overwritten) and the result stored`, async () => {
      const p = await makeProject(kit, GOVQ(false));
      const worker = await heldWorker(writeAny, "ok");
      const { c } = client(worker);
      let links: Awaited<ReturnType<typeof linksTo>> = [];
      queueSeams.beforeStore = async () => {
        const [qdir] = await queueEntries(kind);
        links = await linksTo(join(tmpDir(), qdir!));
      };
      const { sf, result } = await queued(kind, p, c);
      await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
      worker.jobs[0]!.released = true;
      expect(await result).toEqual([expect.objectContaining({ ok: true })]);
      expect(links.length).toBeGreaterThan(0);
      expect(await overwritten(links)).toEqual(links.map(() => false));
      expect(await queueEntries(kind)).toEqual([]);
      expect(await pendingOf(kind, p, sf.source.id)).toEqual([]);
      expect((await kit.repo.getSource(p.id, sf.source.id)).assets.filter((a) => a.role === "derived")).toHaveLength(1);
    });
  }

  it("ocr: a destruction that FAILS after it reached the item: the entry stays pending (not failed) and runs again to its end", async () => {
    const p = await makeProject(kit, GOVQ(false));
    const worker = await heldWorker(writeAny, "ok");
    const { c } = client(worker);
    const { sf, original, result } = await queued("ocr", p, c);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    retentionSeams.betweenPlanAndChange = async () => {
      throw new Error("refused for the test");
    };
    kit.clock.now = DAY;
    await expect(destroyRaw(kit.repo, p.id, [original.id], "tester")).rejects.toThrow("refused for the test");
    retentionSeams.betweenPlanAndChange = undefined;
    expect(await result).toEqual([expect.objectContaining({ ok: false, code: "PENDING" })]);
    const left = await pendingOf("ocr", p, sf.source.id);
    expect(left).toHaveLength(1);
    expect(left[0]!.failed).toBeUndefined();
    expect(await queueEntries("ocr")).toEqual([]);
    const q = new OcrQueue({ repo: kit.repo, worker: c, attempts: 1 });
    closers.push(() => q.dispose());
    const again = q.resumePending(p.id);
    await until(() => worker.jobs.length >= 2 && worker.jobs[worker.jobs.length - 1]!.polls > 0);
    for (const j of worker.jobs) j.released = true;
    const out = await again;
    expect(out.some((r) => r.ok)).toBe(true);
    expect(await pendingOf("ocr", p, sf.source.id)).toEqual([]);
  });
});

describe("FR-834 (Ruling R882 B): a destruction during the publishing step", () => {
  it("what the job already published when the destruction cut it is overwritten before it is removed", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeAny, "ok");
    const { c } = client(worker);
    const job = fileJob(original, "pdf.ocr");
    const t = track(c, p, job);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    const first = gate();
    const go = gate();
    let links: Awaited<ReturnType<typeof linksTo>> = [];
    publishSeams.afterFile = async () => {
      if (links.length) return;
      links = await linksTo(join(job.output, ".."));
      first.open();
      await go.opened;
    };
    worker.jobs[0]!.released = true;
    await first.opened;
    expect(links.length).toBe(1);
    const dir = (await workEntries())[0]!;
    kit.clock.now = DAY;
    const destroying = destroyRaw(kit.repo, p.id, [original.id], "tester");
    await until(() => heldTemp.has(dir));
    go.open();
    await destroying;
    expect(await t.run).toBeInstanceOf(JobEndedByDestructionError);
    expect(await overwritten(links)).toEqual([true]);
    expect(existsSync(join(job.output, "..", links[0]!.name))).toBe(false);
    expect(await plainInTmp()).toEqual([]);
  });
});

describe("FR-825 point 4: a destruction while an encrypted project's transcript is sealed from memory", () => {
  it("a destruction of the recording while the texts are sealed: the job ends; every sealed text written was shredded and is gone; nothing readable of the transcript anywhere", async () => {
    const p = await makeProject(kit, GOV(true), true);
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(transcriptInMemory, "ok");
    const { c } = client(worker);
    const id = randomUUID();
    const job = await transcriptionJob(kit.repo, p.id, sf.source.id, {}, { id });
    // Published outside the job's own work folder, so that only the job's own removal reaches what it wrote.
    const finalBase = join(tmpDir(), `out-${randomUUID()}`, "transcript");
    const t = track(c, p, { ...job, output: finalBase });
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    expect(worker.jobs[0]!.body.params.returnText).toBe(true);
    const first = gate();
    const go = gate();
    const sealed: string[] = [];
    publishSeams.afterFile = async (dest) => {
      sealed.push(dest);
      if (sealed.length > 1) return;
      first.open();
      await go.opened;
    };
    const shredded: string[] = [];
    shredSeams.failFor = (path) => {
      shredded.push(path);
      return false;
    };
    worker.jobs[0]!.released = true;
    await first.opened;
    expect(await plainAnywhere(OUT_MARK)).toEqual([]);
    const dir = `worker-${id}`;
    kit.clock.now = DAY;
    const destroying = destroyRaw(kit.repo, p.id, [original.id], "tester", { includeDerived: true });
    await until(() => heldTemp.has(dir));
    go.open();
    const r = await destroying;
    expect(await t.run).toBeInstanceOf(JobEndedByDestructionError);
    expect(sealed.length).toBeGreaterThan(0);
    for (const f of sealed) {
      expect(shredded).toContain(f);
      expect(existsSync(f)).toBe(false);
    }
    expect(await walkFiles(finalBase)).toEqual([]);
    expect(await plainAnywhere(OUT_MARK)).toEqual([]);
    expect(await plainAnywhere(IN_MARK)).toEqual([]);
    expect(await certAssets(p, r.certificatePath)).toEqual([original.id]);
  });

  it("decision 38 b: a pending transcription is not run again while the place of its sealed result is held: refused, nothing sent, nothing written; once the place is free it runs, once, and its transcript is stored", async () => {
    const p = await makeProject(kit, GOV(true), true);
    const sf = await rawSource(p);
    const worker = await heldWorker(transcriptInMemory, "ok");
    const { c } = client(worker);
    const ac = new AbortController();
    const id = randomUUID();
    const job = await transcriptionJob(kit.repo, p.id, sf.source.id, {}, { id });
    const first = c.submit(p.id, { ...job, signal: ac.signal }).catch((e: unknown) => e);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    ac.abort(new JobInterruptedError());
    expect(await first).toBeInstanceOf(JobInterruptedError);
    const again = () => c.resumePending(p.id, { prepare: (rec) => transcriptionRerun(kit.repo, rec) });
    // As a destruction leaves it that cut the job and is still busy with the folder: its empty file, and the name held.
    const name = `worker-sealed-${id}`;
    await writeFile(join(tmpDir(), name), "");
    heldTemp.add(name);
    try {
      const before = await journalOf(p);
      expect(await Promise.race([again(), settleWithin(5_000, () => worker.jobs.length > 1).then(() => "it ran")])).toEqual([]);
      expect(worker.jobs).toHaveLength(1);
      expect((await stat(join(tmpDir(), name))).isFile()).toBe(true);
      expect(await workEntries()).toEqual([name]);
      expect(await journalOf(p)).toEqual(before);
    } finally {
      heldTemp.delete(name);
    }
    const run = again();
    await until(() => (worker.jobs[1]?.polls ?? 0) > 0);
    worker.jobs[1]!.released = true;
    expect(await run).toEqual([expect.objectContaining({ id, result: expect.anything() })]);
    expect(worker.jobs).toHaveLength(2);
    expect((await kit.repo.getSource(p.id, sf.source.id)).assets.some((a) => a.kind === "transcript")).toBe(true);
    expect(await workEntries()).toEqual([]);
  });

  it("decision 38 b: a destruction that FAILS while the sealed texts are written: the job is offered again once the place of its sealed result is free, runs once, and its transcript is stored", async () => {
    const p = await makeProject(kit, GOV(true), true);
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(transcriptInMemory, "ok");
    const { c } = client(worker);
    const t = await transcribe(c, p, sf);
    const name = `worker-sealed-${t.id}`;
    // An offer that comes while the place is held would be refused (the test above): it is only noted here.
    const heldAtOffer: boolean[] = [];
    const reruns: Array<Promise<unknown>> = [];
    c.setReoffer((pid) => {
      heldAtOffer.push(heldTemp.has(name));
      if (!heldTemp.has(name)) reruns.push(c.resumePending(pid, { prepare: (rec) => transcriptionRerun(kit.repo, rec) }));
    });
    const go = gate();
    releases.push(() => go.open());
    let writing = false;
    publishSeams.afterFile = async () => {
      if (writing) return;
      writing = true;
      await go.opened;
    };
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    worker.jobs[0]!.released = true;
    await until(() => writing);
    // The job still holds its folders when the destruction fails; it ends a moment later.
    retentionSeams.betweenPlanAndChange = async () => {
      expect(heldTemp.has(name)).toBe(true);
      setTimeout(() => go.open(), 100);
      throw new Error("the change fails");
    };
    kit.clock.now = DAY;
    await expect(destroyRaw(kit.repo, p.id, [original.id], "tester")).rejects.toThrow("the change fails");
    expect(await t.run).toBeInstanceOf(JobEndedByDestructionError);
    await settleWithin(5_000, () => (worker.jobs[1]?.polls ?? 0) > 0);
    expect(heldAtOffer).toEqual([true, false]);
    expect(worker.jobs).toHaveLength(2);
    worker.jobs[1]!.released = true;
    expect(await Promise.all(reruns)).toEqual([[expect.objectContaining({ id: t.id, result: expect.anything() })]]);
    expect(worker.jobs).toHaveLength(2);
    expect((await kit.repo.getSource(p.id, sf.source.id)).assets.some((a) => a.kind === "transcript")).toBe(true);
    expect(await workEntries()).toEqual([]);
  });
});

// ---------- FR-837 (Ruling R892): a set-aside folder whose overwrite fails is tried again ----------

/**
 * The owner's delays here: the first long enough to look at what a destruction left before the first retry, also on a
 * busy machine (M3 of the review: 1 s). The waits for the next try count from it (`NEXT_TRY_MS`).
 */
const RETRY_DELAYS = [1_000, 50, 50, 50];
/** How long a test waits for what the first retry does: the first delay and three seconds more. */
const NEXT_TRY_MS = RETRY_DELAYS[0]! + 3_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Waits until `fn` holds or `ms` has passed (never throws: the assertions after it say what was wrong). */
async function settleWithin(ms: number, fn: () => boolean | Promise<boolean>): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end && !(await fn())) await sleep(5);
}

/** The overwrite of every `out/transcript.vtt` is refused the first `times` times; returns the count of tries on it. */
function refuseTranscript(times: number): () => number {
  let n = 0;
  shredSeams.failFor = (path) => path.endsWith(`${sep}out${sep}transcript.vtt`) && ++n <= times;
  return () => n;
}

/**
 * A job on the original whose output lies in its own work folder (`worker-<id>/out`), held in its finish step (a step
 * that reads its folder: a destruction does not wait for it before its change) until `leave` opens.
 */
function heldInFinish(c: WorkerClient, p: Project, original: Asset) {
  const leave = gate();
  releases.push(() => leave.open());
  let entered = false;
  const id = randomUUID();
  const dir = `worker-${id}`;
  const t = track(c, p, {
    ...fileJob(original, "audio.transcribe"),
    id,
    output: join(tmpDir(), dir, "out"),
    finish: async () => {
      entered = true;
      await leave.opened;
    },
  });
  return { id, dir, t, leave, entered: () => entered };
}

/** Starts `j`, lets the worker finish, and waits until the job is in its finish step; links to its folder's files. */
async function intoFinish(worker: Awaited<ReturnType<typeof heldWorker>>, j: ReturnType<typeof heldInFinish>) {
  await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
  worker.jobs[0]!.released = true;
  await until(j.entered);
  // (An encrypted project's lies in the private folder and also holds the decrypted input, under `in/`.)
  const links = await linksTo(join(existsSync(join(temp.copies(), j.dir)) ? temp.copies() : tmpDir(), j.dir));
  expect(links.map((l) => l.name).filter((n) => !n.startsWith("in/")).sort()).toEqual(["out/segments.json", "out/transcript.vtt"]);
  // The change goes through at once after the seam; the finish step is let go 300 ms later (the job ends then).
  retentionSeams.betweenPlanAndChange = async () => void setTimeout(() => j.leave.open(), 300);
  return links;
}

const holdsWords = async (l: { link: string }) => (await readFile(l.link)).includes(OUT_MARK);

/** Zeros only, over a length above 0, read through a held descriptor. */
function heldZeros(fd: number): boolean {
  const size = fstatSync(fd).size;
  const buf = Buffer.alloc(size);
  for (let off = 0; off < size; ) {
    const n = readSync(fd, buf, off, size - off, off);
    if (n === 0) break;
    off += n;
  }
  return size > 0 && buf.every((x) => x === 0);
}

describe("FR-837 (R892): a set-aside work folder whose overwrite fails after a destruction is tried again", () => {
  it("R1. a failed overwrite after a change that went through: the destruction returns with its certificate, the folder is held (its name in use), and the next try overwrites and removes it", async () => {
    retrySeams.delaysMs = RETRY_DELAYS;
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeTranscript, "ok");
    const { c } = client(worker);
    const j = heldInFinish(c, p, original);
    const links = await intoFinish(worker, j);
    const tries = refuseTranscript(1);
    kit.clock.now = DAY;
    const r = await destroyRaw(kit.repo, p.id, [original.id], "tester");
    const held = retrySeams.held();
    expect(tries()).toBe(1);
    expect(held).toHaveLength(1);
    expect(basename(held[0]!).startsWith(`${j.dir}-`)).toBe(true);
    expect(activeTemp.has(basename(held[0]!))).toBe(true);
    expect(await certAssets(p, r.certificatePath)).toEqual([original.id]);
    await settleWithin(NEXT_TRY_MS, async () => (await overwritten(links)).every(Boolean) && retrySeams.held().length === 0);
    expect(await overwritten(links)).toEqual([true, true]);
    expect(existsSync(held[0]!)).toBe(false);
    expect(activeTemp.has(basename(held[0]!))).toBe(false);
    expect(retrySeams.held()).toEqual([]);
    expect(await plainInTmp()).toEqual([]);
    await j.t.run;
  });

  it("R6. an ENCRYPTED project locked while the owner waits: the job's two folders (the working copy's, and the sealed result's) are gone when lockProject has returned (no await between), nothing plain is left, and nothing is tried after", async () => {
    retrySeams.delaysMs = RETRY_DELAYS;
    const p = await makeProject(kit, GOV(true), true);
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeTranscript, "ok");
    const { c } = client(worker);
    const j = heldInFinish(c, p, original);
    await intoFinish(worker, j);
    const tries = refuseTranscript(Infinity);
    kit.clock.now = DAY;
    await destroyRaw(kit.repo, p.id, [original.id], "tester");
    const held = retrySeams.held();
    const locking = kit.repo.lockProject(p.id);
    const goneAtLock = held.map((h) => !existsSync(h));
    await locking;
    expect(held.map((h) => dirname(h)).sort()).toEqual([temp.copies(), tmpDir()].sort());
    expect(goneAtLock).toEqual([true, true]);
    expect(await plainAnywhere(IN_MARK)).toEqual([]);
    expect(await plainAnywhere(OUT_MARK)).toEqual([]);
    const n = tries();
    await sleep(RETRY_DELAYS.reduce((a, b) => a + b, 0) + 200);
    expect(tries()).toBe(n);
    expect(retrySeams.held()).toEqual([]);
    await j.t.run;
  });

  it("R7. the library's close while the owner waits: the close returns within the bound and a margin, the folder is gone, and nothing is tried after", async () => {
    retrySeams.delaysMs = RETRY_DELAYS;
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeTranscript, "ok");
    const { c } = client(worker);
    const j = heldInFinish(c, p, original);
    await intoFinish(worker, j);
    const tries = refuseTranscript(Infinity);
    kit.clock.now = DAY;
    await destroyRaw(kit.repo, p.id, [original.id], "tester");
    await j.t.run;
    const held = retrySeams.held();
    expect(held).toHaveLength(1);
    const t0 = Date.now();
    await kit.lib.close();
    expect(Date.now() - t0).toBeLessThan(LOCK_CANCEL_BOUND_MS + 1_000);
    expect(existsSync(held[0]!)).toBe(false);
    expect(retrySeams.held()).toEqual([]);
    const n = tries();
    await sleep(RETRY_DELAYS.reduce((a, b) => a + b, 0) + 200);
    expect(tries()).toBe(n);
  });

  it("R8a. a folder left in place (it cannot be moved aside) whose overwrite fails: its place stays held and it is not removed plainly; the next try overwrites it", async () => {
    retrySeams.delaysMs = RETRY_DELAYS;
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeTranscript, "ok");
    const { c } = client(worker);
    const j = heldInFinish(c, p, original);
    const links = await intoFinish(worker, j);
    hooks.renameFails = (from) => from.endsWith(j.dir);
    refuseTranscript(1);
    kit.clock.now = DAY;
    await destroyRaw(kit.repo, p.id, [original.id], "tester");
    const place = join(tmpDir(), j.dir);
    expect(heldTemp.has(j.dir)).toBe(true);
    expect(existsSync(place) && (await stat(place)).isDirectory()).toBe(true);
    expect(await holdsWords(links.find((l) => l.name === "out/transcript.vtt")!)).toBe(true);
    await settleWithin(NEXT_TRY_MS, async () => (await overwritten(links)).every(Boolean));
    expect(await overwritten(links)).toEqual([true, true]);
    // The last overwrite is a few milliseconds before the folder's removal and the empty file: wait for the owner's end
    // (or for the place to be no longer a folder) before looking (M2 of the review).
    await settleWithin(1_000, async () => retrySeams.held().length === 0 || !(await stat(place).then((s) => s.isDirectory(), () => false)));
    // The place: the empty file put back, or already gone with its name once the job's end released it.
    const st = await stat(place).catch(() => null);
    expect(st === null || (st.isFile() && st.size === 0)).toBe(true);
    await settleWithin(1_000, () => !existsSync(place) && !heldTemp.has(j.dir));
    expect(heldTemp.has(j.dir)).toBe(false);
    await j.t.run;
  });

  it("R8b. a folder left in place that can be moved at the hand-over: moved to a set-aside name at once (its name in use), and the next try overwrites it", async () => {
    retrySeams.delaysMs = RETRY_DELAYS;
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeTranscript, "ok");
    const { c } = client(worker);
    const j = heldInFinish(c, p, original);
    const links = await intoFinish(worker, j);
    let renames = 0;
    hooks.renameFails = (from) => from.endsWith(j.dir) && renames++ === 0;
    refuseTranscript(1);
    kit.clock.now = DAY;
    await destroyRaw(kit.repo, p.id, [original.id], "tester");
    const place = join(tmpDir(), j.dir);
    const st = await stat(place).catch(() => null);
    expect(st === null || (st.isFile() && st.size === 0)).toBe(true);
    const aside = (await readdir(tmpDir())).filter((n) => n.startsWith(`${j.dir}-`));
    expect(aside).toHaveLength(1);
    expect((await stat(join(tmpDir(), aside[0]!))).isDirectory()).toBe(true);
    expect(activeTemp.has(aside[0]!)).toBe(true);
    await settleWithin(NEXT_TRY_MS, async () => (await overwritten(links)).every(Boolean));
    expect(await overwritten(links)).toEqual([true, true]);
    await j.t.run;
  });

  it("R10. a failed overwrite before the change still fails the destruction (nothing destroyed, no destroy entry), and the folder is overwritten by the next try", async () => {
    retrySeams.delaysMs = RETRY_DELAYS;
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeTranscript, "ok");
    const { c } = client(worker);
    const t = await transcribe(c, p, sf);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    const links = await linksTo(join(tmpDir(), `worker-${t.id}`));
    expect(links.map((l) => l.name).sort()).toEqual(["out/segments.json", "out/transcript.vtt"]);
    refuseTranscript(1);
    kit.clock.now = DAY;
    const err = await destroyRaw(kit.repo, p.id, [original.id], "tester").catch((e: unknown) => e);
    expect((err as Error).message).toBe("simulated overwrite failure");
    expect(await statusOf(p, sf.source.id, original.id)).toBeUndefined();
    expect(destroyEvents(await auditEvents(kit, p))).toEqual([]);
    await settleWithin(NEXT_TRY_MS, async () => (await overwritten(links)).every(Boolean));
    expect(await overwritten(links)).toEqual([true, true]);
    expect(await t.run).toBeInstanceOf(JobEndedByDestructionError);
  });

  it("R11. a folder left in place after a FAILED destruction: once the owner has overwritten it and its place is released, the job runs again (one cancel in all)", async () => {
    retrySeams.delaysMs = RETRY_DELAYS;
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeTranscript, "ok");
    const { c } = client(worker);
    // The app's re-offer: the project's pending jobs are run again (as at an unlock).
    const reruns: Array<Promise<unknown>> = [];
    c.setReoffer((pid) => void reruns.push(c.resumePending(pid, { prepare: (rec) => transcriptionRerun(kit.repo, rec) }).catch((e: unknown) => e)));
    const t = await transcribe(c, p, sf);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    const dir = `worker-${t.id}`;
    hooks.renameFails = (from) => from.endsWith(dir);
    refuseTranscript(1);
    // The change would fail here too (the overwrite before it fails first).
    retentionSeams.betweenPlanAndChange = async () => {
      throw new Error("the change fails");
    };
    kit.clock.now = DAY;
    const err = await destroyRaw(kit.repo, p.id, [original.id], "tester").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(await statusOf(p, sf.source.id, original.id)).toBeUndefined();
    await settleWithin(RETRY_DELAYS[0]! + 4_000, () => worker.jobs.length >= 2);
    expect(worker.jobs).toHaveLength(2);
    expect(worker.jobs[1]!.body.output).toContain(t.id);
    expect(worker.jobs[0]!.cancelAsks).toBe(1);
    worker.jobs[1]!.released = true;
    await Promise.all(reruns);
    await t.run;
  });

  it("R8c. a folder left in place whose rename fails at the hand-over and works at the next try: that try moves it to a set-aside name first and overwrites it there", async () => {
    retrySeams.delaysMs = RETRY_DELAYS;
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeTranscript, "ok");
    const { c } = client(worker);
    const j = heldInFinish(c, p, original);
    const links = await intoFinish(worker, j);
    // The cut's move aside and the hand-over's move are refused; the next one goes through.
    let renames = 0;
    hooks.renameFails = (from) => from.endsWith(j.dir) && ++renames <= 2;
    // Where each overwrite of the transcript is tried; the first is refused.
    const tried: string[] = [];
    shredSeams.failFor = (path) => path.endsWith(`${sep}out${sep}transcript.vtt`) && tried.push(path) === 1;
    kit.clock.now = DAY;
    await destroyRaw(kit.repo, p.id, [original.id], "tester");
    const place = join(tmpDir(), j.dir);
    expect(renames).toBe(2);
    expect(retrySeams.held()).toEqual([place]);
    await settleWithin(NEXT_TRY_MS, async () => (await overwritten(links)).every(Boolean) && retrySeams.held().length === 0);
    expect(await overwritten(links)).toEqual([true, true]);
    expect(renames).toBe(3);
    expect(tried).toHaveLength(2);
    expect(tried[0]).toBe(join(place, "out", "transcript.vtt"));
    expect(basename(dirname(dirname(tried[1]!))).startsWith(`${j.dir}-`)).toBe(true);
    expect(retrySeams.held()).toEqual([]);
    await j.t.run;
  });

  it("I3. a folder left in place whose place is taken by another folder before the next try: that folder is never moved to a set-aside name, and its bytes are not overwritten", async () => {
    retrySeams.delaysMs = RETRY_DELAYS;
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeTranscript, "ok");
    const { c } = client(worker);
    const j = heldInFinish(c, p, original);
    await intoFinish(worker, j);
    hooks.renameFails = (from) => from.endsWith(j.dir);
    refuseTranscript(Infinity);
    kit.clock.now = DAY;
    await destroyRaw(kit.repo, p.id, [original.id], "tester");
    const place = join(tmpDir(), j.dir);
    expect(retrySeams.held()).toEqual([place]);
    // Another folder takes the place (the owner's is renamed away), and from now on a rename would go through.
    await rename(place, join(kit.tmp, `away-${randomUUID()}`));
    await mkdir(place);
    await writeFile(join(place, "theirs.txt"), "someone else's words");
    const [theirs] = await linksTo(place);
    hooks.renameFails = undefined;
    await settleWithin(NEXT_TRY_MS, () => retrySeams.held().length === 0);
    expect(retrySeams.held()).toEqual([]);
    expect((await readdir(tmpDir())).filter((n) => n.startsWith(`${j.dir}-`))).toEqual([]);
    expect((await readFile(theirs!.link)).toString("utf8")).toBe("someone else's words");
    // (Not asserted: that the folder keeps its name. The job's end step, once the owner is done, releases the place and
    // removes plainly what is there: question Q2 of the review, noted on the FR-837 entry.)
    await j.t.run;
  });

  it("I5. a first try that fails after the library's close was called: the folder is removed within the bound, the name is let go, and nothing is tried after", async () => {
    retrySeams.delaysMs = RETRY_DELAYS;
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeTranscript, "ok");
    const { c } = client(worker);
    const j = heldInFinish(c, p, original);
    await intoFinish(worker, j);
    // The change fails, and the job stays in its finish step past the destruction: its folder's first try comes when it ends.
    retentionSeams.betweenPlanAndChange = async () => {
      throw new Error("the change fails");
    };
    const tries = refuseTranscript(Infinity);
    kit.clock.now = DAY;
    const err = await destroyRaw(kit.repo, p.id, [original.id], "tester").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(tries()).toBe(0);
    const aside = (await readdir(tmpDir())).filter((n) => n.startsWith(`${j.dir}-`));
    expect(aside).toHaveLength(1);
    const closing = kit.lib.close();
    j.leave.open();
    await settleWithin(LOCK_CANCEL_BOUND_MS + 1_000, () => tries() >= 1 && retrySeams.held().length === 0 && !existsSync(join(tmpDir(), aside[0]!)) && !activeTemp.has(aside[0]!));
    expect(tries()).toBe(1);
    expect(existsSync(join(tmpDir(), aside[0]!))).toBe(false);
    expect(retrySeams.held()).toEqual([]);
    expect(activeTemp.has(aside[0]!)).toBe(false);
    await sleep(RETRY_DELAYS.reduce((a, b) => a + b, 0) + 200);
    expect(tries()).toBe(1);
    await closing;
    await j.t.run;
  });

  it("I6. a folder left in place whose worker has not said the job stopped (the tail path): after the next try the place is the empty file again, its name held, and a late mkdir -p fails", async () => {
    retrySeams.delaysMs = RETRY_DELAYS;
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeTranscript, "never");
    const { c } = client(worker);
    const t = await transcribe(c, p, sf);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    const dir = `worker-${t.id}`;
    const place = join(tmpDir(), dir);
    const links = await linksTo(place);
    expect(links.map((l) => l.name).sort()).toEqual(["out/segments.json", "out/transcript.vtt"]);
    hooks.renameFails = (from) => from.endsWith(dir);
    refuseTranscript(1);
    kit.clock.now = DAY;
    const err = await destroyRaw(kit.repo, p.id, [original.id], "tester").catch((e: unknown) => e);
    expect((err as Error).message).toBe("simulated overwrite failure");
    expect(retrySeams.held()).toEqual([place]);
    await settleWithin(NEXT_TRY_MS, async () => retrySeams.held().length === 0 && (await overwritten(links)).every(Boolean));
    expect(await overwritten(links)).toEqual([true, true]);
    expect(retrySeams.held()).toEqual([]);
    const st = await stat(place).catch(() => null);
    expect(st !== null && st.isFile() && st.size === 0).toBe(true);
    expect(heldTemp.has(dir)).toBe(true);
    expect(await mkdir(join(place, "out"), { recursive: true }).then(() => "made", () => "refused")).toBe("refused");
    expect(await t.run).toBeInstanceOf(JobEndedByDestructionError);
  });
});
