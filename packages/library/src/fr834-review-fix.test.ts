/**
 * FR-834, after its review (Ruling R891): nothing is overwritten under work that is still running, and work a destruction
 * cut never stores.
 *
 * A destruction sets the work folder of every job and queue item on its files aside at once. At its bound it overwrites
 * and removes the folders of those that have ended; a folder whose job or item has not ended stays set aside (its name
 * held) and is overwritten and removed when that job or item ends. After a change that went through, the destruction waits
 * for those ends at most one more bound in all, then overwrites what is still there regardless; after one that failed it
 * does not wait. A job cut before its finish step never calls it; a queue item cut before its store never calls it. A
 * finish step or store that had begun before the cut and returns normally ends as before (its bytes intact). A folder that
 * could not be moved aside is left by the job to the destruction, which overwrites it in place.
 *
 * The worker is an in-process stand-in (as in fr834-destroy-ends-jobs.test.ts) that HOLDS each job ("running" until
 * released) and writes its outputs in the clear into the folder it is given. `renameSync`, the queues' stores and the
 * journal's claim are wrapped (pass-through unless a test sets a hook).
 */
import { randomUUID } from "node:crypto";
import { createServer, type Server, type ServerResponse } from "node:http";
import { link, mkdir, open, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newId, type Asset, type Project, type SourceFile } from "@ao/core";
import { addSource, makeKit, makeProject, scratchFile, type Kit } from "./export/test-kit.js";
import { beingDestroyed, isSetAsideName, queueSeams } from "./destroy-jobs.js";
import { shredSeams } from "./fs/shred.js";
import { OcrQueue } from "./import/ocr.js";
import { ProxyQueue } from "./import/proxies.js";
import { readJobJournal } from "./job-journal.js";
import { editPendingProxies, projectDataKey, writeQueueTurn } from "./repo/repo.js";
import { destroyRaw, retentionSeams } from "./retention.js";
import { activeTemp, heldTemp, isStaleWorkDir, releasePlace } from "./tmp-registry.js";
import { transcriptionJob, transcriptionRerun } from "./transcription-jobs.js";
import { cutSeams, publishSeams, JobEndedByDestructionError, LOCK_CANCEL_BOUND_MS, WorkerClient, WorkerUnavailableError, type JobResult, type WorkerJob } from "./worker-client.js";
import { ownTempPlace, type OwnTempPlace } from "./working-copies-testing.js";

const hooks = vi.hoisted(() => ({
  /** `renameSync` fails with EPERM for a source path this matches. */
  renameFails: undefined as undefined | ((from: string) => boolean),
  /** Calls of each queue's store. */
  stores: { ocr: 0, proxy: 0 },
  /** Stands in for the OCR queue's store (given the real one). */
  ocrStore: undefined as undefined | ((real: (...a: any[]) => Promise<unknown>, args: any[]) => Promise<unknown>),
  /** Runs before the journal's claim of a record (the claimed record's next state given). */
  beforeClaim: undefined as undefined | ((next: { id: string; status: string }) => Promise<void>),
}));

vi.mock("node:fs", async (orig) => {
  const real = await orig<typeof import("node:fs")>();
  const renameSync = ((from: unknown, to: unknown) => {
    if (hooks.renameFails?.(String(from))) throw Object.assign(new Error("EPERM: operation not permitted, rename"), { code: "EPERM" });
    return real.renameSync(from as string, to as string);
  }) as typeof real.renameSync;
  return { ...real, default: { ...real, renameSync }, renameSync };
});
vi.mock("./repo/repo.js", async (orig) => {
  const real = await orig<typeof import("./repo/repo.js")>();
  return {
    ...real,
    addOcrAsset: (...args: Parameters<typeof real.addOcrAsset>) => {
      hooks.stores.ocr++;
      return hooks.ocrStore ? hooks.ocrStore(real.addOcrAsset as (...a: any[]) => Promise<unknown>, args) : real.addOcrAsset(...args);
    },
    addProxyAsset: (...args: Parameters<typeof real.addProxyAsset>) => {
      hooks.stores.proxy++;
      return real.addProxyAsset(...args);
    },
  };
});
vi.mock("./job-journal.js", async (orig) => {
  const real = await orig<typeof import("./job-journal.js")>();
  return {
    ...real,
    claimJobRecord: async (...args: Parameters<typeof real.claimJobRecord>) => {
      await hooks.beforeClaim?.(args[4] as { id: string; status: string });
      return real.claimJobRecord(...args);
    },
  };
});

const TOKEN = "stub-token-0123456789";
const POLL_MS = 10;
const B = LOCK_CANCEL_BOUND_MS;
const IN_MARK = "FR834F-input-audio-Zt4Qm8";
const OUT_MARK = "FR834F-output-words-Lw6Rc2";

let kit: Kit;
/** The test's own temporary place, with the app's private folder in it, where an encrypted project's copies lie (decision 38 b). */
let temp: OwnTempPlace;
const closers: Array<() => Promise<void> | void> = [];
/** Lets go of what a test held back (before the clients close: a close waits for a finish step in progress). */
const releases: Array<() => void> = [];

beforeEach(async () => {
  kit = await makeKit("ao-fr834f-");
  temp = ownTempPlace(kit.tmp);
  hooks.stores.ocr = 0;
  hooks.stores.proxy = 0;
});
afterEach(async () => {
  for (const r of releases.splice(0)) r();
  retentionSeams.betweenPlanAndChange = undefined;
  queueSeams.beforeStore = undefined;
  publishSeams.afterFile = undefined;
  cutSeams.afterDeadline = undefined;
  hooks.renameFails = undefined;
  shredSeams.failFor = undefined;
  hooks.ocrStore = undefined;
  hooks.beforeClaim = undefined;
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
sharing:
  locationMetadata: keep
`;
const DAY = new Date("2026-12-02T10:15:00.000Z");

// ---------- the stand-in worker ----------

interface HeldJob {
  id: string;
  body: { type: string; input: string; output: string; params: Record<string, unknown> };
  polls: number;
  cancelAsks: number;
  cancelled: boolean;
  released: boolean;
}

/** "ok" ends a job "cancelled" at once when asked; "never" never answers the cancel, nor any poll after it. */
async function heldWorker(onPost: (job: HeldJob) => Promise<void>, cancelMode: "ok" | "never" = "ok") {
  const jobs: HeldJob[] = [];
  /** FR-863: the jobs whose end this stand-in has answered. */
  const ended = new Set<string>();
  let lastId = 0;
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
      job.cancelled = true;
      if (cancelMode === "never") return void hanging.push(res);
      return send(202, { id: job.id, status: "running" });
    }
    job.polls++;
    if (job.cancelled && cancelMode === "never") return void hanging.push(res);
    if (job.cancelled) return send(200, { id: job.id, status: "cancelled", progress: 0.5 });
    if (!job.released) return send(200, { id: job.id, status: "running", progress: 0.5 });
    return send(200, { id: job.id, status: "done", progress: 1, result: { output: job.body.output, meta: {} } });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(
    () =>
      new Promise<void>((r) => {
        for (const h of hanging.splice(0)) h.destroy();
        server.closeAllConnections();
        server.close(() => r());
      }),
  );
  return { baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`, token: TOKEN, jobs };
}

async function writeTranscript(job: HeldJob): Promise<void> {
  await mkdir(job.body.output, { recursive: true });
  await writeFile(join(job.body.output, "transcript.vtt"), `WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n${OUT_MARK}\n`);
}
async function writeFileOutput(job: HeldJob): Promise<void> {
  await mkdir(join(job.body.output, ".."), { recursive: true });
  await writeFile(job.body.output, `${job.body.type} ${OUT_MARK}`);
  if (job.body.type === "pdf.ocr") await writeFile(`${job.body.output}.txt`, `${OUT_MARK} the recognised words of the scan`);
}
const writeAny = (job: HeldJob) => (job.body.type === "audio.transcribe" ? writeTranscript(job) : writeFileOutput(job));

// ---------- helpers ----------

async function until(fn: () => boolean | Promise<boolean>, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  return { open, opened };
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
/** Work folders by name: in `.tmp`, and (an encrypted project's helper jobs) in the private folder. */
const entries = async (prefix: string) => (await Promise.all([tmpDir(), temp.copies()].map((d) => readdir(d).catch(() => [] as string[])))).flat().filter((n) => n.startsWith(prefix)).sort();

async function plainInTmp(): Promise<string[]> {
  const found: string[] = [];
  for (const place of [tmpDir(), temp.copies()]) {
    for (const rel of await walkFiles(place)) {
      const raw = await readFile(join(place, rel)).catch(() => null);
      if (raw && (raw.includes(IN_MARK) || raw.includes(OUT_MARK))) found.push(rel);
    }
  }
  return found.sort();
}

/** Hard links (outside the library) to each file now in `dir`: an overwrite in place shows through them, an unlink does not. */
async function linksTo(dir: string): Promise<Array<{ name: string; link: string; size: number; bytes: Buffer }>> {
  const out: Array<{ name: string; link: string; size: number; bytes: Buffer }> = [];
  const into = join(kit.tmp, "links", randomUUID());
  await mkdir(into, { recursive: true });
  for (const rel of await walkFiles(dir)) {
    const l = join(into, rel.split("/").join("__"));
    await link(join(dir, rel), l);
    const bytes = await readFile(l);
    out.push({ name: rel, link: l, size: bytes.length, bytes });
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
/** Whether each linked file still holds the bytes it held when it was linked. */
async function intact(links: Array<{ link: string; bytes: Buffer }>): Promise<boolean[]> {
  return Promise.all(links.map(async (l) => (await readFile(l.link)).equals(l.bytes)));
}

async function rawSource(p: Project, extra = 0): Promise<SourceFile> {
  const files = [{ path: await scratchFile(kit, "interview.mp3", `RAW interview audio bytes ${IN_MARK}`), role: "original" as const, handling: "copy" as const }];
  for (let i = 0; i < extra; i++) files.push({ path: await scratchFile(kit, `second-${i}.mp3`, `RAW second recording ${i} FR834F-second-${i}`), role: "original", handling: "copy" });
  return addSource(kit, p, { type: "interview", title: "Interview one", identifiable: true, files });
}

async function journalOf(p: Project) {
  const parsed = await readJobJournal(kit.lib.root, kit.repo.getProject(p.id).folder, p.id, projectDataKey(kit.repo, p.id));
  return [...parsed.records.values()].map((r) => ({ id: r.id, status: r.status, error: r.error }));
}

function client(worker: { baseUrl: string; token: string }) {
  const c = new WorkerClient({ repo: kit.repo, worker, pollMs: POLL_MS });
  const offers: string[] = [];
  c.setReoffer((pid) => void offers.push(pid));
  closers.push(() => c.close());
  return { c, offers };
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

/** A job on the original whose output lies in its own work folder (as a transcription's does), with the given finish step. */
function inFolderJob(original: Asset, finish?: WorkerJob["finish"]) {
  const id = randomUUID();
  const job: WorkerJob & { id: string } = {
    id,
    type: "audio.transcribe",
    input: abs(original.path),
    inputEncrypted: original.encrypted,
    output: join(tmpDir(), `worker-${id}`, "transcript"),
    params: {},
    ...(finish ? { finish } : {}),
  };
  return { id, job, dir: `worker-${id}` };
}

/** Stores `bytes` as the original's transcript (as the finish step of a transcription does). */
async function storeTranscript(p: Project, sf: SourceFile, original: Asset, bytes: Buffer): Promise<Asset> {
  const f = await scratchFile(kit, `t-${randomUUID()}.vtt`, bytes);
  const [a] = await kit.repo.addDerivedAssets(p.id, sf.source.id, [
    { fromPath: f, kind: "transcript", tool: "test", ext: "vtt", derivation: { parents: [original.id], operation: "transcription", provider: "test", ranAt: "local", params: {}, at: kit.clock.now.toISOString(), triggeredBy: "tester" } },
  ]);
  return a!;
}

const derivedOf = async (p: Project, sid: string) => (await kit.repo.getSource(p.id, sid)).assets.filter((a) => a.role === "derived");
const isDestroyed = async (p: Project, sid: string, id: string) => (await kit.repo.getSource(p.id, sid)).assets.find((a) => a.id === id)?.status === "destroyed";

/** Reads a file through a descriptor opened now: 8 bytes now, the rest when `rest` opens (as a store that copies it does). */
async function readInTwo(path: string, opened: () => void, rest: Promise<void>): Promise<Buffer> {
  const fh = await open(path, "r");
  try {
    const { size } = await fh.stat();
    const head = Buffer.alloc(8);
    await fh.read(head, 0, 8, 0);
    opened();
    await rest;
    const tail = Buffer.alloc(size - 8);
    await fh.read(tail, 0, size - 8, 8);
    return Buffer.concat([head, tail]);
  } finally {
    await fh.close();
  }
}

type QueueKind = "ocr" | "proxy";
const PREFIX: Record<QueueKind, string> = { ocr: "worker-ocr-", proxy: "worker-proxy-" };

/** A source with one original, its queue entry, and its own queue running on `c`. */
async function queued(kind: QueueKind, p: Project, c: WorkerClient, n = 0) {
  const name = kind === "ocr" ? `scan-${n}.pdf` : `photo-${n}.jpg`;
  const sf = await addSource(kit, p, {
    type: "interview",
    title: `Queued ${n}`,
    identifiable: true,
    files: [{ path: await scratchFile(kit, name, `RAW ${name} bytes ${IN_MARK} ${n}`), role: "original", handling: "copy" }],
  });
  const original = sf.assets[0]!;
  const results: Array<{ ok: boolean; code?: string }> = [];
  let idle: Promise<unknown>;
  if (kind === "ocr") {
    const q = new OcrQueue({ repo: kit.repo, worker: c, attempts: 1 });
    closers.push(() => q.dispose());
    q.onResult((r) => void results.push(r));
    await q.enqueue(p.id, sf.source.id);
    idle = q.idle();
  } else {
    await editPendingProxies(kit.repo, p.id, sf.source.id, () => [{ id: newId(), type: "image.proxy", assetId: original.id, location: "keep", queuedAt: "2026-11-10T09:30:00.000Z" }]);
    const q = new ProxyQueue({ repo: kit.repo, worker: c, attempts: 1 });
    closers.push(() => q.dispose());
    q.onResult((r) => void results.push(r));
    q.enqueue(p.id, sf.source.id);
    idle = q.idle();
  }
  return { sf, original, result: idle.then(() => results) };
}

// ---------- Rule 1: worker jobs ----------

describe("FR-834 (R891 1): a worker job's finish step", () => {
  it("W1 (probe PA1). a finish step that opened the transcript, read 8 bytes, and reads the rest after the bound; the destruction's change fails: the transcript stored for the live original is the worker's, byte for byte; the record is done; the folder is overwritten and gone once the job has ended", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeAny, "ok");
    const { c } = client(worker);
    const opened = gate();
    const rest = gate();
    const read = gate();
    let stored: Asset | undefined;
    const { job, dir } = inFolderJob(original, async (r) => {
      const bytes = await readInTwo(r.files.find((f) => f.endsWith("transcript.vtt"))!, opened.open, rest.opened);
      read.open();
      stored = await storeTranscript(p, sf, original, bytes);
    });
    releases.push(() => rest.open());
    const t = track(c, p, job);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    worker.jobs[0]!.released = true;
    await opened.opened;
    const made = await readFile(join(tmpDir(), dir, "transcript", "transcript.vtt"));
    const links = await linksTo(join(tmpDir(), dir));
    expect(links.map((l) => l.name)).toEqual(["transcript/transcript.vtt"]);
    retentionSeams.betweenPlanAndChange = async () => {
      // The bound has passed: the job (in its finish step) has not ended; what it reads now must still be its own bytes.
      rest.open();
      await read.opened;
      throw new Error("refused for the test");
    };
    kit.clock.now = DAY;
    await expect(destroyRaw(kit.repo, p.id, [original.id], "tester")).rejects.toThrow("refused for the test");
    const res = await t.run;
    expect(res).not.toBeInstanceOf(Error);
    expect(stored).toBeDefined();
    const kept = await readFile(abs(stored!.path));
    expect(kept.equals(made)).toBe(true);
    expect(kept.includes(0)).toBe(false);
    expect((await journalOf(p)).map((r) => r.status)).toEqual(["done"]);
    await until(async () => (await overwritten(links)).every(Boolean));
    await until(async () => (await entries(dir)).length === 0);
    expect(await plainInTmp()).toEqual([]);
  });

  it("W2. a destruction that SUCCEEDS without derived files, and a finish step that enters its store only after the change: the store is refused, nothing is stored, and the folder is overwritten and gone when destroyRaw has returned", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeAny, "ok");
    const { c } = client(worker);
    const inFinish = gate();
    let refused: unknown;
    const { job, dir } = inFolderJob(original, async (r) => {
      const path = r.files.find((f) => f.endsWith("transcript.vtt"))!;
      const fh = await open(path, "r");
      try {
        inFinish.open();
        await until(() => isDestroyed(p, sf.source.id, original.id));
        // Some time after the change (well within the bound), the store begins.
        await new Promise((res) => setTimeout(res, 300));
        refused = await storeTranscript(p, sf, original, await fh.readFile()).catch((e: unknown) => e);
        if (refused instanceof Error) throw refused;
      } finally {
        await fh.close();
      }
    });
    const t = track(c, p, job);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    worker.jobs[0]!.released = true;
    await inFinish.opened;
    const links = await linksTo(join(tmpDir(), dir));
    expect(links.length).toBe(1);
    kit.clock.now = DAY;
    await destroyRaw(kit.repo, p.id, [original.id], "tester");
    expect(t.settled()).toBe(true);
    expect(await t.run).toBeInstanceOf(JobEndedByDestructionError);
    expect(refused).toBeInstanceOf(Error);
    expect(await derivedOf(p, sf.source.id)).toEqual([]);
    expect(await overwritten(links)).toEqual([true]);
    expect(await entries(dir)).toEqual([]);
    expect(await plainInTmp()).toEqual([]);
  });

  it("W3. a job cut BEFORE its finish step (during its publishing, after its last file) never calls it", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeAny, "ok");
    const { c } = client(worker);
    let finishes = 0;
    const job: WorkerJob = { type: "pdf.ocr", input: abs(original.path), inputEncrypted: false, output: join(tmpDir(), `out-${randomUUID()}`, "ocr.pdf"), params: {}, finish: async () => void finishes++ };
    const t = track(c, p, job);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    let destroying: Promise<unknown> | undefined;
    publishSeams.afterFile = async (dest) => {
      if (!dest.endsWith(".txt")) return; // the last of its two files
      const [dir] = await entries("worker-");
      kit.clock.now = DAY;
      destroying = destroyRaw(kit.repo, p.id, [original.id], "tester");
      await until(() => heldTemp.has(dir!));
    };
    worker.jobs[0]!.released = true;
    expect(await t.run).toBeInstanceOf(JobEndedByDestructionError);
    await destroying;
    expect(finishes).toBe(0);
    expect(await plainInTmp()).toEqual([]);
  });

  it("F. after a FAILED destruction, a folder whose job is still running (in its finish step) is NOT overwritten while it runs, and IS once it ends", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeAny, "ok");
    const { c } = client(worker);
    const inFinish = gate();
    const leave = gate();
    releases.push(() => leave.open());
    const { job, dir } = inFolderJob(original, async () => {
      inFinish.open();
      await leave.opened;
    });
    const t = track(c, p, job);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    worker.jobs[0]!.released = true;
    await inFinish.opened;
    const links = await linksTo(join(tmpDir(), dir));
    retentionSeams.betweenPlanAndChange = async () => {
      throw new Error("refused for the test");
    };
    kit.clock.now = DAY;
    const t0 = Date.now();
    await expect(destroyRaw(kit.repo, p.id, [original.id], "tester")).rejects.toThrow("refused for the test");
    // It did not wait for the job after the failure: one bound (its end of the jobs), no second.
    expect(Date.now() - t0).toBeLessThan(2 * B - 200);
    expect(t.settled()).toBe(false);
    expect(await intact(links)).toEqual([true]);
    expect((await entries(dir)).length).toBe(2); // the empty file in its place and the folder set aside
    leave.open();
    await t.run;
    await until(async () => (await overwritten(links)).every(Boolean));
    await until(async () => (await entries(dir)).length === 0);
    expect(await plainInTmp()).toEqual([]);
  });

  it("N. after a SUCCESSFUL destruction with jobs that never end (two in finish steps that never return, and a worker that never answers): destroyRaw returns within two bounds plus a margin, and their folders are overwritten and gone", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeAny, "never");
    const { c } = client(worker);
    const leave = gate();
    releases.push(() => leave.open());
    let inFinish = 0;
    const stuck = [0, 1].map(() =>
      inFolderJob(original, async () => {
        inFinish++;
        await leave.opened;
      }),
    );
    const runs = stuck.map((s) => track(c, p, s.job));
    await until(() => worker.jobs.length === 2 && worker.jobs.every((j) => j.polls > 0));
    for (const j of worker.jobs) j.released = true;
    await until(() => inFinish === 2);
    const polling = track(c, p, { type: "pdf.ocr", input: abs(original.path), inputEncrypted: false, output: join(tmpDir(), `out-${randomUUID()}`, "ocr.pdf"), params: {} });
    await until(() => worker.jobs.length === 3 && worker.jobs[2]!.polls > 0);
    const links = [];
    for (const s of stuck) links.push(...(await linksTo(join(tmpDir(), s.dir))));
    expect(links.length).toBe(2);
    kit.clock.now = DAY;
    const t0 = Date.now();
    // Its own bound: a destruction that waited without end would fail here, not hang.
    const outcome = await Promise.race([
      destroyRaw(kit.repo, p.id, [original.id], "tester").then(() => "returned"),
      new Promise((r) => setTimeout(() => r("still waiting"), 3 * B + 2_000)),
    ]);
    const took = Date.now() - t0;
    expect(outcome).toBe("returned");
    expect(took).toBeGreaterThanOrEqual(2 * B - 50);
    expect(took).toBeLessThan(2 * B + 1_000);
    expect(runs.every((r) => !r.settled())).toBe(true);
    expect(await polling.run).toBeInstanceOf(JobEndedByDestructionError);
    expect(await overwritten(links)).toEqual([true, true]);
    // Only the empty files that hold the places of the two jobs still in their finish steps.
    for (const s of stuck) expect(await entries(s.dir)).toEqual([s.dir]);
    expect(await plainInTmp()).toEqual([]);
    leave.open();
    for (const r of runs) await r.run;
  });
});

// ---------- Rule 1: queue items ----------

describe("FR-834 (R891 1): a queue item's store", () => {
  it("Q1 (probe PA1, OCR). a store that opened the text, read 8 bytes, and reads the rest after the bound; the destruction's change fails: the text stored for the live original is the worker's, byte for byte; the folder is overwritten and gone once the item has ended", async () => {
    const p = await makeProject(kit, GOV(false));
    const worker = await heldWorker(writeAny, "ok");
    const { c } = client(worker);
    const opened = gate();
    const rest = gate();
    const read = gate();
    releases.push(() => rest.open());
    let made: Buffer | undefined;
    hooks.ocrStore = async (real, args) => {
      const input = args[3] as { fromPath: string };
      made = await readFile(input.fromPath);
      const bytes = await readInTwo(input.fromPath, opened.open, rest.opened);
      read.open();
      const copy = await scratchFile(kit, `ocr-${randomUUID()}.txt`, bytes);
      return real(args[0], args[1], args[2], { ...input, fromPath: copy }, args[4]);
    };
    const { sf, original, result } = await queued("ocr", p, c);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    worker.jobs[0]!.released = true;
    await opened.opened;
    const [qdir] = await entries(PREFIX.ocr);
    const links = await linksTo(join(tmpDir(), qdir!));
    expect(links.length).toBeGreaterThan(0);
    retentionSeams.betweenPlanAndChange = async () => {
      rest.open();
      await read.opened;
      throw new Error("refused for the test");
    };
    kit.clock.now = DAY;
    await expect(destroyRaw(kit.repo, p.id, [original.id], "tester")).rejects.toThrow("refused for the test");
    expect(await result).toEqual([expect.objectContaining({ ok: true })]);
    const [text] = await derivedOf(p, sf.source.id);
    const kept = await readFile(abs(text!.path));
    expect(kept.equals(made!)).toBe(true);
    expect(kept.includes(0)).toBe(false);
    await until(async () => (await overwritten(links)).every(Boolean));
    await until(async () => (await entries(PREFIX.ocr)).length === 0);
    expect(heldTemp.has(qdir!)).toBe(false);
    expect(await plainInTmp()).toEqual([]);
  });

  it("Q2 (OCR). a destruction that SUCCEEDS without derived files, and a store that enters the write queue only after the change: refused, nothing stored, the folder overwritten and gone when destroyRaw has returned", async () => {
    const p = await makeProject(kit, GOV(false));
    const worker = await heldWorker(writeAny, "ok");
    const { c } = client(worker);
    const inStore = gate();
    let refused: unknown;
    let original: Asset | undefined;
    let sid = "";
    hooks.ocrStore = async (real, args) => {
      const input = args[3] as { fromPath: string };
      const fh = await open(input.fromPath, "r");
      try {
        inStore.open();
        await until(() => isDestroyed(p, sid, original!.id));
        await new Promise((res) => setTimeout(res, 300));
        const copy = await scratchFile(kit, `ocr-${randomUUID()}.txt`, await fh.readFile());
        return await real(args[0], args[1], args[2], { ...input, fromPath: copy }, args[4]).catch((e: unknown) => {
          refused = e;
          throw e;
        });
      } finally {
        await fh.close();
      }
    };
    const q = await queued("ocr", p, c);
    original = q.original;
    sid = q.sf.source.id;
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    worker.jobs[0]!.released = true;
    await inStore.opened;
    const [qdir] = await entries(PREFIX.ocr);
    const links = await linksTo(join(tmpDir(), qdir!));
    kit.clock.now = DAY;
    await destroyRaw(kit.repo, p.id, [original.id], "tester");
    expect(await overwritten(links)).toEqual(links.map(() => true));
    expect(await entries(PREFIX.ocr)).toEqual([]);
    expect(heldTemp.has(qdir!)).toBe(false);
    expect(refused).toBeInstanceOf(Error);
    expect(await q.result).toEqual([expect.objectContaining({ ok: false, code: "PENDING" })]);
    expect(await derivedOf(p, sid)).toEqual([]);
    expect(await plainInTmp()).toEqual([]);
  });

  for (const kind of ["ocr", "proxy"] as const) {
    it(`Q3 (${kind}). an item cut BEFORE its store never calls it`, async () => {
      const p = await makeProject(kit, GOV(false));
      const worker = await heldWorker(writeAny, "ok");
      const { c } = client(worker);
      const atStore = gate();
      const go = gate();
      releases.push(() => go.open());
      queueSeams.beforeStore = async () => {
        atStore.open();
        await go.opened;
      };
      const { sf, original, result } = await queued(kind, p, c);
      await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
      worker.jobs[0]!.released = true;
      await atStore.opened;
      const [qdir] = await entries(PREFIX[kind]);
      kit.clock.now = DAY;
      const destroying = destroyRaw(kit.repo, p.id, [original.id], "tester");
      await until(() => heldTemp.has(qdir!));
      go.open();
      await destroying;
      expect(hooks.stores[kind]).toBe(0);
      expect(await result).toEqual([expect.objectContaining({ ok: false, code: "PENDING" })]);
      expect(await derivedOf(p, sf.source.id)).toEqual([]);
      expect(await walkFiles(tmpDir())).toEqual([]);
    });
  }
});

// ---------- Rule 2: a folder that cannot be moved aside ----------

describe("FR-834 (R891 2): a work folder that cannot be moved aside", () => {
  it("PB1. the move aside fails (EPERM) and the worker confirms the cancel: the job leaves its folder to the destruction, which overwrites it in place (hard links read zeros) before it returns", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeAny, "ok");
    const { c } = client(worker);
    const id = randomUUID();
    const job = await transcriptionJob(kit.repo, p.id, sf.source.id, {}, { id });
    const t = track(c, p, job);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    const dir = `worker-${id}`;
    const links = await linksTo(join(tmpDir(), dir));
    expect(links.length).toBeGreaterThan(0);
    hooks.renameFails = (from) => from.endsWith(dir);
    kit.clock.now = DAY;
    await destroyRaw(kit.repo, p.id, [original.id], "tester");
    expect(await t.run).toBeInstanceOf(JobEndedByDestructionError);
    expect(worker.jobs[0]!.cancelAsks).toBe(1);
    expect(await overwritten(links)).toEqual(links.map(() => true));
    expect(await plainInTmp()).toEqual([]);
    await until(async () => (await entries(dir)).length === 0 && !heldTemp.has(dir));
  });
});

// ---------- Rule 3: what the review asked to pin ----------

describe("FR-834 (R891 3): the order after a success, the one bound for queue items, the queue folder's empty file", () => {
  it("N9. after a successful destruction the ended job's record is ended BEFORE the refusal is lifted: a resubmission fired the moment the refusal lifts finds nothing pending and starts no rerun on another recording of the source", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p, 1);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeAny, "ok");
    const { c, offers } = client(worker);
    const id = randomUUID();
    const t = track(c, p, await transcriptionJob(kit.repo, p.id, sf.source.id, {}, { id }));
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    const ref = { root: kit.lib.root, projectId: p.id, input: abs(original.path) };
    let prepared = 0;
    let fired: Promise<unknown> | undefined;
    let firedDone = false;
    let watching = true;
    releases.push(() => void (watching = false));
    let seen = false;
    const watch = () => {
      if (!watching || fired) return;
      if (beingDestroyed(ref)) seen = true;
      else if (seen) {
        fired = c
          .resumePending(p.id, {
            prepare: (rec) => {
              prepared++;
              return transcriptionRerun(kit.repo, rec);
            },
          })
          .finally(() => void (firedDone = true));
        return;
      }
      setTimeout(watch, 1);
    };
    let refusedAtEnd: boolean | undefined;
    hooks.beforeClaim = async (next) => {
      if (next.id !== id || next.status !== "cancelled") return;
      refusedAtEnd = beingDestroyed(ref);
      // Already lifted: the resubmission fired at that moment goes as far as it goes before the end is written.
      if (fired) await until(() => prepared > 0 || firedDone);
    };
    kit.clock.now = DAY;
    watch();
    await destroyRaw(kit.repo, p.id, [original.id], "tester");
    expect(await t.run).toBeInstanceOf(JobEndedByDestructionError);
    expect(refusedAtEnd).toBe(true);
    await until(() => fired !== undefined);
    await fired;
    expect(prepared).toBe(0);
    expect(worker.jobs).toHaveLength(1);
    expect(offers).toEqual([]);
    expect(await journalOf(p)).toEqual([{ id, status: "cancelled", error: "CANCELLED" }]);
  });

  it("N11. three queue items stuck in the write queue on files of one destruction: the destruction waits for them ONE bound in all", async () => {
    const p = await makeProject(kit, GOV(false));
    const worker = await heldWorker(writeAny, "ok");
    const { c } = client(worker);
    let atStore = 0;
    queueSeams.beforeStore = async () => void atStore++;
    const items = [await queued("ocr", p, c, 0), await queued("proxy", p, c, 1), await queued("ocr", p, c, 2)];
    await until(() => worker.jobs.length === 3 && worker.jobs.every((j) => j.polls > 0));
    // Another change holds the write queue: each store waits behind it.
    const turn = gate();
    releases.push(() => turn.open());
    const held = writeQueueTurn(kit.repo)(() => turn.opened);
    for (const j of worker.jobs) j.released = true;
    await until(() => atStore === 3);
    let atChange = 0;
    retentionSeams.betweenPlanAndChange = async () => {
      atChange = Date.now();
      turn.open();
    };
    kit.clock.now = DAY;
    const t0 = Date.now();
    await destroyRaw(kit.repo, p.id, items.map((i) => i.original.id), "tester");
    const took = Date.now() - t0;
    await held;
    expect(atChange - t0).toBeGreaterThanOrEqual(B - 50);
    expect(atChange - t0).toBeLessThan(2 * B - 200);
    expect(took).toBeLessThan(2 * B);
    for (const i of items) expect(await i.result).toEqual([expect.objectContaining({ ok: false, code: "PENDING" })]);
    expect(await walkFiles(tmpDir())).toEqual([]);
  });

  it("N25. a queue folder's empty file is still there, its name held, while its item has not ended, and gone once it has", async () => {
    const p = await makeProject(kit, GOV(false));
    const worker = await heldWorker(writeAny, "ok");
    const { c } = client(worker);
    const inStore = gate();
    const leave = gate();
    releases.push(() => leave.open());
    hooks.ocrStore = async () => {
      inStore.open();
      await leave.opened;
      throw new Error("the store gave up");
    };
    const { original, result } = await queued("ocr", p, c);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    worker.jobs[0]!.released = true;
    await inStore.opened;
    const [qdir] = await entries(PREFIX.ocr);
    const links = await linksTo(join(tmpDir(), qdir!));
    kit.clock.now = DAY;
    await destroyRaw(kit.repo, p.id, [original.id], "tester");
    // Overwritten regardless after the success's one more bound; the item has not ended: its empty file holds the place.
    expect(await overwritten(links)).toEqual(links.map(() => true));
    expect(await entries(PREFIX.ocr)).toEqual([qdir]);
    const st = await stat(join(tmpDir(), qdir!));
    expect(st.isFile() && st.size === 0).toBe(true);
    expect(heldTemp.has(qdir!)).toBe(true);
    leave.open();
    expect(await result).toEqual([expect.objectContaining({ ok: false, code: "PENDING" })]);
    await until(() => !heldTemp.has(qdir!));
    expect(await entries(PREFIX.ocr)).toEqual([]);
  });
});

// ---------- Ruling R892: the wait for a job that ends at its own deadline ----------

/** `n` jobs on the original, each polling a worker that never confirms a cancel; their folders and hard links to their files. */
async function pollingJobs(p: Project, original: Asset, n: number) {
  const worker = await heldWorker(writeAny, "never");
  const { c } = client(worker);
  const runs = Array.from({ length: n }, () =>
    track(c, p, { type: "pdf.ocr", input: abs(original.path), inputEncrypted: false, output: join(tmpDir(), `out-${randomUUID()}`, "ocr.pdf"), params: {} }),
  );
  await until(() => worker.jobs.length === n && worker.jobs.every((j) => j.polls > 0));
  const dirs = await entries("worker-");
  expect(dirs).toHaveLength(n);
  const links = [];
  for (const d of dirs) links.push(...(await linksTo(join(tmpDir(), d))));
  expect(links.length).toBe(2 * n);
  /** Each job's folder set aside (`worker-<id>-<uuid>`) is gone; only the empty files holding their places are left. */
  const asideGone = async () => (await entries("worker-")).every((e) => dirs.includes(e));
  return { runs, links, asideGone };
}

const race = <T>(p: Promise<T>, ms: number) => Promise.race([p.then(() => "returned" as const, () => "returned" as const), new Promise<"still waiting">((r) => setTimeout(() => r("still waiting"), ms))]);

describe("FR-834 (R892 1): before its change, a destruction waits for a job outside its folder-reading steps that ends at its own deadline, one more bound in all", () => {
  it("A. a FAILED destruction, three polling jobs each ending 300 ms after the destruction's first timer: when destroyRaw has returned every job has settled and its folder is overwritten and gone; it took bound + 300 ms, not more", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const { runs, links, asideGone } = await pollingJobs(p, original, 3);
    cutSeams.afterDeadline = () => new Promise((r) => setTimeout(r, 300));
    retentionSeams.betweenPlanAndChange = async () => {
      throw new Error("refused for the test");
    };
    kit.clock.now = DAY;
    const t0 = Date.now();
    await expect(destroyRaw(kit.repo, p.id, [original.id], "tester")).rejects.toThrow("refused for the test");
    const took = Date.now() - t0;
    expect(runs.map((r) => r.settled())).toEqual([true, true, true]);
    expect(await overwritten(links)).toEqual(links.map(() => true));
    expect(await asideGone()).toBe(true);
    expect(took).toBeGreaterThanOrEqual(B + 250);
    expect(took).toBeLessThan(2 * B);
    for (const r of runs) expect(await r.run).toBeInstanceOf(JobEndedByDestructionError);
    expect(await plainInTmp()).toEqual([]);
  });

  it("B1. three such jobs that do NOT end, a SUCCESSFUL destruction: it returns within three bounds plus a margin (one bound, one more for the jobs' own end, one more after the change), and their folders are overwritten and gone", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const { runs, links, asideGone } = await pollingJobs(p, original, 3);
    const hold = gate();
    releases.push(() => hold.open());
    cutSeams.afterDeadline = () => hold.opened;
    kit.clock.now = DAY;
    const t0 = Date.now();
    const outcome = await race(destroyRaw(kit.repo, p.id, [original.id], "tester"), 4 * B + 2_000);
    const took = Date.now() - t0;
    expect(outcome).toBe("returned");
    expect(took).toBeGreaterThanOrEqual(3 * B - 50);
    expect(took).toBeLessThan(3 * B + 1_000);
    expect(runs.some((r) => r.settled())).toBe(false);
    expect(await overwritten(links)).toEqual(links.map(() => true));
    expect(await asideGone()).toBe(true);
    expect(await plainInTmp()).toEqual([]);
    hold.open();
    for (const r of runs) expect(await r.run).toBeInstanceOf(JobEndedByDestructionError);
  });

  it("B2. such a job that does NOT end, a FAILED destruction: it returns within two bounds plus a margin; the folder is not overwritten under the job, and is once it ends", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const { runs, links, asideGone } = await pollingJobs(p, original, 1);
    const hold = gate();
    releases.push(() => hold.open());
    cutSeams.afterDeadline = () => hold.opened;
    retentionSeams.betweenPlanAndChange = async () => {
      throw new Error("refused for the test");
    };
    kit.clock.now = DAY;
    const t0 = Date.now();
    const done = destroyRaw(kit.repo, p.id, [original.id], "tester");
    done.catch(() => {});
    const outcome = await race(done, 3 * B + 2_000);
    const took = Date.now() - t0;
    expect(outcome).toBe("returned");
    await expect(done).rejects.toThrow("refused for the test");
    expect(took).toBeGreaterThanOrEqual(2 * B - 50);
    expect(took).toBeLessThan(2 * B + 1_000);
    expect(runs[0]!.settled()).toBe(false);
    expect(await intact(links)).toEqual(links.map(() => true));
    hold.open();
    expect(await runs[0]!.run).toBeInstanceOf(JobEndedByDestructionError);
    await until(async () => (await overwritten(links)).every(Boolean) && (await asideGone()));
    expect(await plainInTmp()).toEqual([]);
  });
});

// ---------- Ruling R894 1: a later destruction takes over a job an earlier, failed one cut ----------

/** A transcription of the source's first recording, held in its finish step; its folder's hard links. */
async function heldInFinish(p: Project, sf: SourceFile) {
  const worker = await heldWorker(writeAny, "ok");
  const { c, offers } = client(worker);
  const id = randomUUID();
  const base = await transcriptionJob(kit.repo, p.id, sf.source.id, {}, { id });
  const inFinish = gate();
  const leave = gate();
  releases.push(() => leave.open());
  const t = track(c, p, {
    ...base,
    finish: async (r: JobResult) => {
      inFinish.open();
      await leave.opened;
      await base.finish!(r);
    },
  });
  await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
  worker.jobs[0]!.released = true;
  await inFinish.opened;
  const links = await linksTo(join(tmpDir(), `worker-${id}`));
  expect(links.length).toBeGreaterThan(0);
  return { worker, c, offers, id, t, links, leave };
}

describe("FR-834 (R894 1): a destruction takes over a job that an earlier, failed destruction of the same file cut", () => {
  it("X1. destruction 1 fails at the seam, destruction 2 of the same original succeeds: nothing is overwritten under the job before the change; when destroyRaw returns (within two bounds and a margin) its folder reads zeros and the certificate names the original; once the job ends its record is cancelled and nothing is offered again", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p, 1);
    const original = sf.assets[0]!;
    const { worker, offers, id, t, links, leave } = await heldInFinish(p, sf);
    let attempt = 0;
    let intactAtChange: boolean[] | undefined;
    retentionSeams.betweenPlanAndChange = async () => {
      if (attempt++ === 0) throw new Error("refused for the test");
      intactAtChange = await intact(links);
    };
    kit.clock.now = DAY;
    await expect(destroyRaw(kit.repo, p.id, [original.id], "tester")).rejects.toThrow("refused for the test");
    expect(t.settled()).toBe(false);
    const t0 = Date.now();
    const d2 = destroyRaw(kit.repo, p.id, [original.id], "tester");
    const outcome = await race(d2, 3 * B + 2_000);
    const took = Date.now() - t0;
    expect(outcome).toBe("returned");
    const r2 = await d2;
    expect(intactAtChange).toEqual(links.map(() => true));
    expect(took).toBeGreaterThanOrEqual(2 * B - 50);
    expect(took).toBeLessThan(2 * B + 1_000);
    expect(t.settled()).toBe(false);
    expect(await overwritten(links)).toEqual(links.map(() => true));
    expect(await plainInTmp()).toEqual([]);
    expect(JSON.stringify(r2.original)).toContain(original.id);
    leave.open();
    expect(await t.run).toBeInstanceOf(JobEndedByDestructionError);
    await until(async () => (await journalOf(p))[0]?.status === "cancelled");
    await new Promise((r) => setTimeout(r, 300));
    expect(await journalOf(p)).toEqual([{ id, status: "cancelled", error: "CANCELLED" }]);
    expect(offers).toEqual([]);
    expect(worker.jobs).toHaveLength(1);
    expect(await derivedOf(p, sf.source.id)).toEqual([]);
  });

  it("X2. both destructions fail: the job is not overwritten under it, is once it ends; its record stays pending and is offered again ONCE", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p, 1);
    const original = sf.assets[0]!;
    const { offers, id, t, links, leave } = await heldInFinish(p, sf);
    retentionSeams.betweenPlanAndChange = async () => {
      throw new Error("refused for the test");
    };
    kit.clock.now = DAY;
    await expect(destroyRaw(kit.repo, p.id, [original.id], "tester")).rejects.toThrow("refused for the test");
    await expect(destroyRaw(kit.repo, p.id, [original.id], "tester")).rejects.toThrow("refused for the test");
    expect(t.settled()).toBe(false);
    expect(await intact(links)).toEqual(links.map(() => true));
    leave.open();
    expect(await t.run).toBeInstanceOf(JobEndedByDestructionError);
    await until(async () => (await overwritten(links)).every(Boolean));
    await until(() => offers.length > 0);
    await new Promise((r) => setTimeout(r, 300));
    expect(offers).toEqual([p.id]);
    expect(await journalOf(p)).toEqual([{ id, status: "running", error: undefined }]);
    await until(async () => (await entries(`worker-${id}`)).length === 0);
    expect(await plainInTmp()).toEqual([]);
  });

  it("X3. a job that ended BETWEEN the two destructions is not touched by the second: told once (offered once), its record as the first left it", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p, 1);
    const original = sf.assets[0]!;
    const { offers, id, t, links, leave } = await heldInFinish(p, sf);
    let attempt = 0;
    retentionSeams.betweenPlanAndChange = async () => {
      if (attempt++ === 0) throw new Error("refused for the test");
    };
    kit.clock.now = DAY;
    await expect(destroyRaw(kit.repo, p.id, [original.id], "tester")).rejects.toThrow("refused for the test");
    leave.open();
    expect(await t.run).toBeInstanceOf(JobEndedByDestructionError);
    await until(async () => (await overwritten(links)).every(Boolean));
    await until(() => offers.length > 0);
    const before = await journalOf(p);
    await destroyRaw(kit.repo, p.id, [original.id], "tester");
    await new Promise((r) => setTimeout(r, 300));
    expect(offers).toEqual([p.id]);
    expect(await journalOf(p)).toEqual(before);
    expect(before).toEqual([{ id, status: "running", error: undefined }]);
  });
});

// ---------- Ruling R894 2: a rerun never moves to another recording ----------

describe("FR-834 (R894 2): a pending transcription is never run on another recording because its own was destroyed", () => {
  it("R1. a pending record whose recording is destroyed, a second recording in the source: the rerun prepares and starts nothing, stores nothing, and the record ends cancelled", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p, 1);
    const original = sf.assets[0]!;
    const down = await heldWorker(writeAny);
    await closers.pop()!();
    const id = randomUUID();
    const job = await transcriptionJob(kit.repo, p.id, sf.source.id, {}, { id });
    await expect(new WorkerClient({ repo: kit.repo, worker: down, pollMs: POLL_MS }).submit(p.id, job)).rejects.toBeInstanceOf(WorkerUnavailableError);
    kit.clock.now = DAY;
    await destroyRaw(kit.repo, p.id, [original.id], "tester");
    const worker = await heldWorker(writeAny, "ok");
    const { c, offers } = client(worker);
    const resumed = c.resumePending(p.id, { prepare: (rec) => transcriptionRerun(kit.repo, rec) });
    await race(resumed, 1_500);
    expect(worker.jobs.map((j) => j.body.input)).toEqual([]);
    expect(await resumed).toEqual([]);
    expect(await entries(`worker-${id}`)).toEqual([]);
    expect(await derivedOf(p, sf.source.id)).toEqual([]);
    expect(await journalOf(p)).toEqual([{ id, status: "cancelled", error: "CANCELLED" }]);
    expect(offers).toEqual([]);
  });

  it("P7. an encrypted project locked during the success's second wait; the job ends while locked; at the unlock the record ends cancelled and no rerun starts, also once the held place is freed", async () => {
    const p = await makeProject(kit, GOV(true), true);
    const sf = await rawSource(p, 1);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeAny, "never");
    const { c } = client(worker);
    const id = randomUUID();
    const t = track(c, p, await transcriptionJob(kit.repo, p.id, sf.source.id, {}, { id }));
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    const hold = gate();
    releases.push(() => hold.open());
    cutSeams.afterDeadline = () => hold.opened;
    kit.clock.now = DAY;
    const d = destroyRaw(kit.repo, p.id, [original.id], "tester");
    await until(() => isDestroyed(p, sf.source.id, original.id), 20_000);
    await kit.repo.lockProject(p.id);
    await d;
    hold.open();
    expect(await t.run).toBeInstanceOf(JobEndedByDestructionError);
    await new Promise((r) => setTimeout(r, 300));
    await kit.repo.unlockProject(p.id, "correct horse battery staple");
    const rerun = { prepare: (rec: Parameters<typeof transcriptionRerun>[1]) => transcriptionRerun(kit.repo, rec) };
    await c.resumePending(p.id, rerun);
    await new Promise((r) => setTimeout(r, 300));
    expect(worker.jobs).toHaveLength(1);
    expect(await journalOf(p)).toEqual([{ id, status: "cancelled", error: "CANCELLED" }]);
    // The held place freed (as the tail does once the worker says the job ended): still nothing runs.
    releasePlace(join(temp.copies(), `worker-${id}`));
    expect(await c.resumePending(p.id, rerun)).toEqual([]);
    await new Promise((r) => setTimeout(r, 300));
    expect(worker.jobs).toHaveLength(1);
    expect(await derivedOf(p, sf.source.id)).toEqual([]);
    expect(await journalOf(p)).toEqual([{ id, status: "cancelled", error: "CANCELLED" }]);
  });
});

// ---------- Ruling R894 3: what the second look found unpinned ----------

describe("FR-834 (R894 3): a folder overwritten in place, and the success's wait for each job", () => {
  it("PB2 (OCR). the move aside of the item's folder fails (EPERM) and the item ends during the destruction: the destruction overwrites the folder in place (hard links read zeros) before it returns; the item does not remove it plainly", async () => {
    const p = await makeProject(kit, GOV(false));
    const worker = await heldWorker(writeAny, "ok");
    const { c } = client(worker);
    const atStore = gate();
    const go = gate();
    releases.push(() => go.open());
    queueSeams.beforeStore = async () => {
      atStore.open();
      await go.opened;
    };
    const { sf, original, result } = await queued("ocr", p, c);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    worker.jobs[0]!.released = true;
    await atStore.opened;
    const [qdir] = await entries(PREFIX.ocr);
    const links = await linksTo(join(tmpDir(), qdir!));
    expect(links.length).toBeGreaterThan(0);
    hooks.renameFails = (from) => from.endsWith(qdir!);
    kit.clock.now = DAY;
    const destroying = destroyRaw(kit.repo, p.id, [original.id], "tester");
    await until(() => heldTemp.has(qdir!));
    go.open();
    expect(await result).toEqual([expect.objectContaining({ ok: false, code: "PENDING" })]);
    await destroying;
    expect(hooks.stores.ocr).toBe(0);
    expect(await overwritten(links)).toEqual(links.map(() => true));
    expect(await derivedOf(p, sf.source.id)).toEqual([]);
    expect(await plainInTmp()).toEqual([]);
    await until(async () => (await entries(PREFIX.ocr)).length === 0 && !heldTemp.has(qdir!));
  });

  it("PB3. the move aside fails (EPERM) and the worker never confirms the cancel: the folder is overwritten in place; the empty file is put back after it, so a late write of the worker cannot make the folder again; the place stays held", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeAny, "never");
    const { c } = client(worker);
    const id = randomUUID();
    const t = track(c, p, await transcriptionJob(kit.repo, p.id, sf.source.id, {}, { id }));
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    const dir = `worker-${id}`;
    const links = await linksTo(join(tmpDir(), dir));
    expect(links.length).toBeGreaterThan(0);
    hooks.renameFails = (from) => from.endsWith(dir);
    kit.clock.now = DAY;
    await destroyRaw(kit.repo, p.id, [original.id], "tester");
    expect(await t.run).toBeInstanceOf(JobEndedByDestructionError);
    expect(await overwritten(links)).toEqual(links.map(() => true));
    expect(await entries(dir)).toEqual([dir]);
    const st = await stat(join(tmpDir(), dir));
    expect(st.isFile() && st.size === 0).toBe(true);
    expect(heldTemp.has(dir)).toBe(true);
    // The worker's late write (`mkdir -p` of its output folder) fails on the empty file.
    await expect(mkdir(join(tmpDir(), dir, "out"), { recursive: true })).rejects.toThrow();
    expect(await plainInTmp()).toEqual([]);
  });

  it("PB4. the move aside fails (EPERM) and the worker confirms at once: when the job has ended, its place is still held until the destruction has overwritten the folder", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeAny, "ok");
    const { c } = client(worker);
    const id = randomUUID();
    const dir = `worker-${id}`;
    let heldAtEnd: boolean | undefined;
    const run = c.submit(p.id, await transcriptionJob(kit.repo, p.id, sf.source.id, {}, { id })).then(
      () => undefined,
      (e: unknown) => {
        heldAtEnd = heldTemp.has(dir); // the same tick as the job's end: before any overwrite has finished
        return e;
      },
    );
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    const links = await linksTo(join(tmpDir(), dir));
    hooks.renameFails = (from) => from.endsWith(dir);
    kit.clock.now = DAY;
    const destroying = destroyRaw(kit.repo, p.id, [original.id], "tester");
    expect(await run).toBeInstanceOf(JobEndedByDestructionError);
    expect(heldAtEnd).toBe(true);
    await destroying;
    expect(await overwritten(links)).toEqual(links.map(() => true));
    await until(async () => (await entries(dir)).length === 0 && !heldTemp.has(dir));
  });

  it("S6. two jobs in finish steps released 300 ms and 1500 ms after a successful change: neither folder is overwritten before its own job's end, and both read zeros when destroyRaw returns", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeAny, "ok");
    const { c } = client(worker);
    const leaves = [gate(), gate()];
    for (const l of leaves) releases.push(() => l.open());
    let inFinish = 0;
    const jobs = leaves.map((l) =>
      inFolderJob(original, async () => {
        inFinish++;
        await l.opened;
      }),
    );
    const runs = jobs.map((j) => track(c, p, j.job));
    await until(() => worker.jobs.length === 2 && worker.jobs.every((j) => j.polls > 0));
    for (const j of worker.jobs) j.released = true;
    await until(() => inFinish === 2);
    const links = [await linksTo(join(tmpDir(), jobs[0]!.dir)), await linksTo(join(tmpDir(), jobs[1]!.dir))];
    retentionSeams.betweenPlanAndChange = async () => {
      // The change follows at once: each finish step is let go this long after it.
      setTimeout(() => leaves[0]!.open(), 300);
      setTimeout(() => leaves[1]!.open(), 1_500);
    };
    kit.clock.now = DAY;
    let returned = false;
    const under: number[] = [];
    const d = destroyRaw(kit.repo, p.id, [original.id], "tester").finally(() => void (returned = true));
    while (!returned) {
      for (const i of [0, 1]) {
        const settled = runs[i]!.settled();
        if (!settled && (await overwritten(links[i]!)).some(Boolean) && !runs[i]!.settled()) under.push(i);
      }
      await new Promise((r) => setTimeout(r, 5));
    }
    await d;
    expect(under).toEqual([]);
    expect(runs.map((r) => r.settled())).toEqual([true, true]);
    for (const l of links) expect(await overwritten(l)).toEqual(l.map(() => true));
    expect(await plainInTmp()).toEqual([]);
  });
});

describe("FR-834 S13 (Ruling R894 4): the set-aside name is let go after a successful overwrite", () => {
  it("S13. a destruction that cut a job and moved its folder aside, and overwrote it: no set-aside name stays in use, and a sweep would take that name", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    const worker = await heldWorker(writeAny, "ok");
    const { c } = client(worker);
    const id = randomUUID();
    const t = track(c, p, await transcriptionJob(kit.repo, p.id, sf.source.id, {}, { id }));
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    const dir = `worker-${id}`;
    // Where the destruction overwrote: the folder's set-aside name (the overwrite is let through, only seen).
    const seen: string[] = [];
    shredSeams.failFor = (path) => {
      seen.push(path);
      return false;
    };
    kit.clock.now = DAY;
    await destroyRaw(kit.repo, p.id, [original.id], "tester");
    expect(await t.run).toBeInstanceOf(JobEndedByDestructionError);
    const asideNames = [...new Set(seen.filter((s) => s.startsWith(join(tmpDir(), `${dir}-`))).map((s) => s.slice(tmpDir().length + 1).split(/[\\/]/u)[0]!))];
    expect(asideNames).toHaveLength(1);
    expect(asideNames[0]!.startsWith(`${dir}-`)).toBe(true);
    expect(isSetAsideName(asideNames[0]!)).toBe(true);
    expect([...activeTemp].filter(isSetAsideName)).toEqual([]);
    expect(isStaleWorkDir(asideNames[0]!)).toBe(true);
  });
});
