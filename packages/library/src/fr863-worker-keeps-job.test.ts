/**
 * FR-863: the media worker used to forget a finished job at the request that answered it. An answer cut on its way (a
 * lost connection, a lock, a destruction) could not be asked for again: the work was done and the job ended failed, or
 * its work folder's place stayed held until the app was closed. Now the worker keeps a finished job, result included,
 * until one cancel reaches it, and the engine sends that cancel (its acknowledgement) once it has the job's end, unless a
 * cancel of the job was already answered. After one answered cancel the worker holds nothing of the job's content.
 *
 * The worker here is `keepingWorker` (worker-testing.ts): it keeps and forgets jobs as `ao_worker/jobs.py` does
 * (services/media-worker/tests/test_job_kept.py holds the real one to the same rules).
 */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KeyRing } from "./crypto/keys.js";
import type { Deps } from "./deps.js";
import { openIndex, type IndexDb } from "./index/db.js";
import { journalPath, parseJobJournal, readJobJournal } from "./job-journal.js";
import { createLibrary, type Library } from "./library.js";
import { ProjectLockedError, type Repo } from "./repo/index.js";
import { decryptBytes, encryptBytes } from "./repo/io.js";
import { projectDataKey } from "./repo/repo.js";
import { openTestRepo } from "./repo/testing.js";
import { heldTemp } from "./tmp-registry.js";
import { LOCK_CANCEL_BOUND_MS, WorkerClient, WorkerJobError, WorkerUnavailableError, type JobResult } from "./worker-client.js";
import { keepingWorker as sharedKeepingWorker, type KeepingOptions, type KeptJob } from "./worker-testing.js";
import { ownTempPlace, type OwnTempPlace } from "./working-copies-testing.js";

const FAST = 2 ** 10;
const TOKEN = "stub-token-0123456789";
const POLL_MS = 10;
const OPEN_GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
`;
/** The words the text recognition found: in the worker's files (plain, in the work folder) and in its answer. */
const OUT_MARK = "FR863-recognised-words-Zk4Rt9";

let tmp: string;
let files: string;
let temp: OwnTempPlace;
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

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr863-"));
  temp = ownTempPlace(tmp);
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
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

const keepingWorker = (onSubmit: Parameters<typeof sharedKeepingWorker>[0], opts: KeepingOptions = {}) => sharedKeepingWorker(onSubmit, { ...opts, token: TOKEN, closers });

/** A text recognition's end, as `ocr.py` gives it: the PDF and its text written plain, the text in the answer too. */
async function ocrDone(job: KeptJob): Promise<KeptJob["final"]> {
  await mkdir(dirname(job.body.output), { recursive: true });
  await writeFile(job.body.output, `%PDF ${OUT_MARK}`);
  await writeFile(`${job.body.output}.txt`, OUT_MARK);
  return { status: "done", result: { output: job.body.output, meta: { pages: 1, sidecarText: OUT_MARK } } };
}
const ocrFailed = (): KeptJob["final"] => ({ status: "failed", error: { code: "OCR_FAILED", message: "the text recognition failed" } });

async function until(fn: () => boolean | Promise<boolean>, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 2));
  }
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

const jobStatuses = () => (db.prepare("SELECT status FROM jobs ORDER BY created_at, id").all() as Array<{ status: string }>).map((r) => r.status);
const workDirs = async () => (await Promise.all([join(lib.root, ".tmp"), temp.copies()].map((d) => readdir(d).catch(() => [] as string[])))).flat().filter((n) => n.startsWith("worker-")).sort();

/** Every state the journal of a project recorded for its jobs, line by line (read with the project unlocked). */
async function journalLines(pid: string, folder: string): Promise<string[]> {
  const raw = await readFile(journalPath(lib.root, folder), "utf8").catch(() => "");
  const key = projectDataKey(repo, pid);
  return raw
    .split("\n")
    .filter((l) => l.trim())
    .flatMap((line) => [...parseJobJournal(`${line}\n`, pid, key ? key.key : null).records.values()].map((r) => r.status));
}
async function journalEnd(pid: string, folder: string) {
  const parsed = await readJobJournal(lib.root, folder, pid, projectDataKey(repo, pid));
  return [...parsed.records.values()].map((r) => ({ kind: r.kind, status: r.status, error: r.error, kept: r.job !== undefined }));
}

async function plainProject() {
  const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
  const input = join(files, "scan.pdf");
  await writeFile(input, "%PDF a scan");
  return { pid: project.id, folder: project.folder, input, output: join(files, "ocr", "ocr.pdf") };
}

async function encryptedProject() {
  const { project } = await repo.createProject({ name: "E", governanceYaml: "captureMethods: [manual_upload]\n", encryption: { enabled: true, passphrase: "pw" } });
  const { key, keyId } = projectDataKey(repo, project.id)!;
  const input = join(files, "scan.pdf.enc");
  await writeFile(input, await encryptBytes(key, keyId, "%PDF a scan"));
  return { pid: project.id, folder: project.folder, input, output: join(files, "ocr", "ocr.pdf") };
}

function settle(p: Promise<JobResult>) {
  let settled = false;
  const run = p
    .then((v: JobResult) => v, (e: unknown) => e)
    .finally(() => {
      settled = true;
    });
  return { run, settled: () => settled };
}

const cancelsIn = (requests: string[]) => requests.filter((r) => r.endsWith("/cancel")).length;

describe("FR-863: an answer cut on its way can be asked for again (a job that was done is not recorded failed)", () => {
  it("N1. the answer that carries a finished text recognition is cut half-way: asked again, the job ends done, published once, recorded done once; one acknowledgement, and the worker holds nothing of it", async () => {
    const { pid, folder, input, output } = await plainProject();
    const worker = await keepingWorker(ocrDone, { cutEnds: 1 });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });

    const r = await client.submit(pid, { type: "pdf.ocr", input, output, params: {} });

    expect(r.files.sort()).toEqual([output, `${output}.txt`]);
    expect(await readFile(output, "utf8")).toBe(`%PDF ${OUT_MARK}`);
    expect((r.meta as { sidecarText?: string }).sidecarText).toBe(OUT_MARK);
    expect(jobStatuses()).toEqual(["done"]);
    expect((await journalLines(pid, folder)).filter((l) => l === "done")).toHaveLength(1);
    expect(worker.requests).toEqual(["POST /jobs", "GET /jobs/k1", "GET /jobs/k1", "POST /jobs/k1/cancel"]);
    const job = worker.jobs[0]!;
    expect(job.answered).toEqual(["done"]); // the first answer was cut
    expect({ acks: job.acks, cancels: job.cancels }).toEqual({ acks: 1, cancels: 0 });
    expect(worker.holds(job)).toBe(false);
    expect(await workDirs()).toEqual([]);
  });

  it("N1b. two answers in a row are cut: the same", async () => {
    const { pid, input, output } = await plainProject();
    const worker = await keepingWorker(ocrDone, { cutEnds: 2 });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const r = await client.submit(pid, { type: "pdf.ocr", input, output, params: {} });
    expect(r.files).toHaveLength(2);
    expect(jobStatuses()).toEqual(["done"]);
    expect(worker.jobs[0]!.acks).toBe(1);
    expect(worker.holds(worker.jobs[0]!)).toBe(false);
  });

  it("N1c. a worker of before (it forgets the job at the request that answers it): a whole answer is taken as before, and the acknowledgement it does not know changes nothing", async () => {
    const { pid, input, output } = await plainProject();
    const worker = await keepingWorker(ocrDone, { protocol: "forgetful" });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const r = await client.submit(pid, { type: "pdf.ocr", input, output, params: {} });
    expect(r.files).toHaveLength(2);
    expect(jobStatuses()).toEqual(["done"]);
    expect(worker.requests).toEqual(["POST /jobs", "GET /jobs/k1", "POST /jobs/k1/cancel"]); // answered 404: not known any more
  });
});

describe("FR-863: the engine acknowledges the end of a job once, unless a cancel of it was already answered", () => {
  it("N2a. a job that ends done without a cancel: one acknowledgement after its end was fetched", async () => {
    const { pid, input, output } = await plainProject();
    const worker = await keepingWorker(ocrDone);
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    await client.submit(pid, { type: "pdf.ocr", input, output, params: {} });
    expect(worker.requests).toEqual(["POST /jobs", "GET /jobs/k1", "POST /jobs/k1/cancel"]);
    expect({ acks: worker.jobs[0]!.acks, cancels: worker.jobs[0]!.cancels, holds: worker.holds(worker.jobs[0]!) }).toEqual({ acks: 1, cancels: 0, holds: false });
  });

  it("N2b. a job that ends failed: failed with the worker's code, as before, and acknowledged once", async () => {
    const { pid, input, output } = await plainProject();
    const worker = await keepingWorker(ocrFailed);
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const err = await client.submit(pid, { type: "pdf.ocr", input, output, params: {} }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WorkerJobError);
    expect((err as WorkerJobError).code).toBe("OCR_FAILED");
    expect(jobStatuses()).toEqual(["failed"]);
    expect(worker.requests).toEqual(["POST /jobs", "GET /jobs/k1", "POST /jobs/k1/cancel"]);
    expect(worker.jobs[0]!.acks).toBe(1);
    expect(worker.jobs[0]!.error).toEqual({ code: "OCR_FAILED", message: "the text recognition failed" }); // the worker's own rule: a failed job stays failed
  });

  it("N2c. the caller's cancel was answered while the job ran: the job ends cancelled, and nothing more is sent", async () => {
    const { pid, input, output } = await plainProject();
    const worker = await keepingWorker(ocrDone, { hold: true });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const ac = new AbortController();
    const t = settle(client.submit(pid, { type: "pdf.ocr", input, output, params: {}, signal: ac.signal }));
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    ac.abort();
    await until(() => worker.jobs[0]!.cancels === 1);
    worker.finish(worker.jobs[0]!);
    const err = await t.run;
    expect((err as WorkerJobError).code).toBe("CANCELLED");
    expect(jobStatuses()).toEqual(["cancelled"]);
    expect(cancelsIn(worker.requests)).toBe(1);
    expect({ acks: worker.jobs[0]!.acks, status: worker.jobs[0]!.status }).toEqual({ acks: 0, status: undefined }); // forgotten at the request that answered it
    expect(existsSync(output)).toBe(false);
  });

  it("N2d. a job the worker reports cancelled (a cancel the engine did not send reached it): not acknowledged", async () => {
    const { pid, input, output } = await plainProject();
    const worker = await keepingWorker(ocrDone, { hold: true });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const t = settle(client.submit(pid, { type: "pdf.ocr", input, output, params: {} }));
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    const res = await fetch(`${worker.baseUrl}/jobs/k1/cancel`, { method: "POST", headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(res.status).toBe(202);
    worker.finish(worker.jobs[0]!);
    const err = await t.run;
    expect((err as WorkerJobError).code).toBe("CANCELLED");
    expect(cancelsIn(worker.requests)).toBe(1); // the test's own
    expect(worker.jobs[0]!.acks).toBe(0);
  });

  it("N9. a worker that does not answer the acknowledgement: the job still ends done, within the bound", async () => {
    const { pid, input, output } = await plainProject();
    const worker = await keepingWorker(ocrDone, { hangAcks: true });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const t0 = Date.now();
    const r = await client.submit(pid, { type: "pdf.ocr", input, output, params: {} });
    const took = Date.now() - t0;
    expect(r.files).toHaveLength(2);
    expect(jobStatuses()).toEqual(["done"]);
    expect(took).toBeGreaterThanOrEqual(LOCK_CANCEL_BOUND_MS - 100);
    expect(took).toBeLessThan(LOCK_CANCEL_BOUND_MS + 1_500);
    expect(worker.jobs[0]!.cancelRequests).toBe(1);
  });

  it("N6a. the caller's cancel never reached the worker and the job then ended done: stored as before, and acknowledged, so the worker does not go on holding its result", async () => {
    const { pid, input, output } = await plainProject();
    const worker = await keepingWorker(ocrDone, { hold: true, dropCancels: 1 });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const ac = new AbortController();
    const t = settle(client.submit(pid, { type: "pdf.ocr", input, output, params: {}, signal: ac.signal }));
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    ac.abort();
    await until(() => worker.jobs[0]!.cancelRequests === 1);
    worker.finish(worker.jobs[0]!); // no cancel was registered: it ends done
    const r = (await t.run) as JobResult;
    expect(r.files).toHaveLength(2);
    expect(jobStatuses()).toEqual(["done"]);
    const job = worker.jobs[0]!;
    expect({ requests: job.cancelRequests, cancels: job.cancels, acks: job.acks, holds: worker.holds(job) }).toEqual({ requests: 2, cancels: 0, acks: 1, holds: false });
  });
});

describe("FR-863: the judgement: a cancel that reaches the worker after the job finished, before its end was fetched, wins", () => {
  it("N7a. the caller's cancel finds the job done and not fetched: CANCELLED, nothing published, the worker holds no result; one cancel", async () => {
    const { pid, input, output } = await plainProject();
    const worker = await keepingWorker(ocrDone, { hold: true, onCancel: (job) => worker.finish(job) });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const ac = new AbortController();
    const t = settle(client.submit(pid, { type: "pdf.ocr", input, output, params: {}, signal: ac.signal }));
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    ac.abort();
    const err = await t.run;
    expect(err).toBeInstanceOf(WorkerJobError);
    expect((err as WorkerJobError).code).toBe("CANCELLED");
    expect(jobStatuses()).toEqual(["cancelled"]);
    expect(existsSync(output)).toBe(false);
    expect(existsSync(`${output}.txt`)).toBe(false);
    const job = worker.jobs[0]!;
    expect(job.answered.filter((s) => s !== "running")).toEqual(["cancelled"]);
    expect({ requests: job.cancelRequests, holds: worker.holds(job), status: job.status }).toEqual({ requests: 1, holds: false, status: undefined });
    expect(await workDirs()).toEqual([]);
  });

  it("N7b. the caller's cancel finds the job failed and not fetched: failed with its code, as before; one cancel", async () => {
    const { pid, input, output } = await plainProject();
    const worker = await keepingWorker(ocrFailed, { hold: true, onCancel: (job) => worker.finish(job) });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const ac = new AbortController();
    const t = settle(client.submit(pid, { type: "pdf.ocr", input, output, params: {}, signal: ac.signal }));
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    ac.abort();
    const err = await t.run;
    expect((err as WorkerJobError).code).toBe("OCR_FAILED");
    expect(jobStatuses()).toEqual(["failed"]);
    expect(worker.jobs[0]!.cancelRequests).toBe(1);
  });
});

describe("FR-863, an encrypted project: after a lock the worker holds no result of the job, and its place is freed", () => {
  it("N3. the lock lands while the answer that carries the job's end is being read: lockProject returns within the bound, one cancel, the worker holds no result, the place is free at once (no tail), cancelled-locked", async () => {
    const { pid, folder, input, output } = await encryptedProject();
    const worker = await keepingWorker(ocrDone, { stallEnd: true });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const t = settle(client.submit(pid, { type: "pdf.ocr", input, inputEncrypted: true, output, params: {} }));
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    await pause(30); // half of the answer has arrived
    const [dir] = await workDirs();
    expect(dir).toBeDefined();

    const t0 = Date.now();
    await repo.lockProject(pid);
    const err = await t.run;
    expect(Date.now() - t0).toBeLessThan(LOCK_CANCEL_BOUND_MS - 500);
    expect(err).toBeInstanceOf(ProjectLockedError);
    expect(heldTemp.has(dir!)).toBe(false);
    await client.tailsEnded();
    const job = worker.jobs[0]!;
    expect({ requests: job.cancelRequests, acks: job.acks, holds: worker.holds(job), status: job.status }).toEqual({ requests: 1, acks: 1, holds: false, status: undefined });
    expect(job.answered).toEqual(["cancelled"]);
    expect(existsSync(output)).toBe(false);
    expect(await workDirs()).toEqual([]);
    await repo.unlockProject(pid, "pw");
    expect(await journalEnd(pid, folder)).toEqual([{ kind: "pdf.ocr", status: "cancelled", error: "PROJECT_LOCKED", kept: false }]);
  });

  it("N4. the lock comes when the job is done in the worker and was not fetched yet: one cancel, the worker answers cancelled, the place is freed; nothing published; the worker holds no result", async () => {
    const { pid, folder, input, output } = await encryptedProject();
    const worker = await keepingWorker(ocrDone);
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: 600 });
    const t = settle(client.submit(pid, { type: "pdf.ocr", input, inputEncrypted: true, output, params: {} }));
    await until(() => worker.jobs.length === 1 && jobStatuses()[0] === "running");
    expect(worker.jobs[0]!.status).toBe("done");
    expect(worker.holds(worker.jobs[0]!)).toBe(true);
    const [dir] = await workDirs();
    expect(dir).toBeDefined();

    await repo.lockProject(pid);
    const err = await t.run;
    expect(err).toBeInstanceOf(ProjectLockedError);
    expect(heldTemp.has(dir!)).toBe(false);
    const job = worker.jobs[0]!;
    expect(worker.requests).toEqual(["POST /jobs", "POST /jobs/k1/cancel", "GET /jobs/k1"]);
    expect({ acks: job.acks, holds: worker.holds(job), status: job.status, answered: job.answered }).toEqual({ acks: 1, holds: false, status: undefined, answered: ["cancelled"] });
    expect(existsSync(output)).toBe(false);
    await repo.unlockProject(pid, "pw");
    expect(await journalEnd(pid, folder)).toEqual([{ kind: "pdf.ocr", status: "cancelled", error: "PROJECT_LOCKED", kept: false }]);
  });

  it("N5. the lock comes after the job's end arrived, while the acknowledgement is on its way: the acknowledgement is not cut, no second cancel, nothing published, cancelled-locked", async () => {
    const { pid, folder, input, output } = await encryptedProject();
    const worker = await keepingWorker(ocrDone, { cancelAnswerMs: 400 });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const t = settle(client.submit(pid, { type: "pdf.ocr", input, inputEncrypted: true, output, params: {} }));
    await until(() => (worker.jobs[0]?.cancelRequests ?? 0) === 1);
    const [dir] = await workDirs();

    await repo.lockProject(pid);
    const err = await t.run;
    expect(err).toBeInstanceOf(ProjectLockedError);
    expect(worker.cancelOutcomes).toEqual(["answered"]);
    const job = worker.jobs[0]!;
    expect({ requests: job.cancelRequests, acks: job.acks, holds: worker.holds(job) }).toEqual({ requests: 1, acks: 1, holds: false });
    expect(existsSync(output)).toBe(false);
    expect(heldTemp.has(dir!)).toBe(false);
    await repo.unlockProject(pid, "pw");
    expect(await journalEnd(pid, folder)).toEqual([{ kind: "pdf.ocr", status: "cancelled", error: "PROJECT_LOCKED", kept: false }]);
  });

  it("N6b. the caller's cancel never reached the worker, the job ended done, then the lock: the lock's question fetches the kept job, acknowledges it within the bound, and the worker holds no result", async () => {
    const { pid, input, output } = await encryptedProject();
    const worker = await keepingWorker(ocrDone, { hold: true, dropCancels: 1 });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: 400 });
    const ac = new AbortController();
    const t = settle(client.submit(pid, { type: "pdf.ocr", input, inputEncrypted: true, output, params: {}, signal: ac.signal }));
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    ac.abort();
    await until(() => worker.jobs[0]!.cancelRequests === 1); // sent, cut on its way: nothing registered
    worker.finish(worker.jobs[0]!);
    expect(worker.jobs[0]!.status).toBe("done");
    const [dir] = await workDirs();

    const t0 = Date.now();
    await repo.lockProject(pid);
    const err = await t.run;
    expect(Date.now() - t0).toBeLessThan(LOCK_CANCEL_BOUND_MS);
    expect((err as WorkerJobError).code).toBe("CANCELLED"); // the caller's own abort came too
    const job = worker.jobs[0]!;
    expect({ requests: job.cancelRequests, cancels: job.cancels, acks: job.acks, holds: worker.holds(job) }).toEqual({ requests: 2, cancels: 0, acks: 1, holds: false });
    expect(existsSync(output)).toBe(false);
    expect(heldTemp.has(dir!)).toBe(false);
  });

  it("N6c. the same, and the worker does not answer the acknowledgement: lockProject still returns within the bound counted from the lock, not from the acknowledgement", async () => {
    const { pid, input, output } = await encryptedProject();
    const worker = await keepingWorker(ocrDone, { hold: true, dropCancels: 1, hangAcks: true });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const ac = new AbortController();
    const t = settle(client.submit(pid, { type: "pdf.ocr", input, inputEncrypted: true, output, params: {}, signal: ac.signal }));
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    ac.abort();
    await until(() => worker.jobs[0]!.cancelRequests === 1); // sent, cut on its way: nothing registered
    const job = worker.jobs[0]!;

    const t0 = Date.now();
    const locking = repo.lockProject(pid);
    await pause(LOCK_CANCEL_BOUND_MS / 2);
    worker.finish(job); // half the bound is gone when the job ends done; the lock's next question fetches it
    await until(() => job.cancelRequests === 2); // the acknowledgement: never answered
    await locking;
    await t.run;
    const took = Date.now() - t0;
    expect(took).toBeGreaterThanOrEqual(LOCK_CANCEL_BOUND_MS - 100);
    expect(took).toBeLessThan(LOCK_CANCEL_BOUND_MS + 500);
    expect(existsSync(output)).toBe(false);
  });

  it("N10. the lock's cancel got no answer within the bound; later the worker answers the tail with the job it kept: acknowledged, and only then the place is released", async () => {
    const { pid, input, output } = await encryptedProject();
    const worker = await keepingWorker(ocrDone, { hold: true, hangCancels: 1, cancelAnswerMs: 300 });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const t = settle(client.submit(pid, { type: "pdf.ocr", input, inputEncrypted: true, output, params: {} }));
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    const [dir] = await workDirs();

    await repo.lockProject(pid);
    expect(await t.run).toBeInstanceOf(ProjectLockedError);
    expect(heldTemp.has(dir!)).toBe(true); // nobody said the job ended: its place is held
    const job = worker.jobs[0]!;
    expect({ requests: job.cancelRequests, cancels: job.cancels }).toEqual({ requests: 1, cancels: 0 });

    worker.finish(job); // the cancel was never registered: done, kept with its result
    expect(worker.holds(job)).toBe(true);
    await until(() => job.acks === 1); // the acknowledgement has reached the worker; its answer is on its way
    expect(heldTemp.has(dir!)).toBe(true); // the place goes only after the acknowledgement
    await client.tailsEnded();
    expect(worker.cancelOutcomes).toEqual(["answered"]);
    expect({ requests: job.cancelRequests, acks: job.acks, holds: worker.holds(job) }).toEqual({ requests: 2, acks: 1, holds: false });
    expect(heldTemp.has(dir!)).toBe(false);
    expect(existsSync(output)).toBe(false);
  });

  it("N10b. a close while the tail's acknowledgement waits for its answer does not wait for it, and does not cut it", async () => {
    const { pid, input, output } = await encryptedProject();
    const worker = await keepingWorker(ocrDone, { hold: true, hangCancels: 2 });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const t = settle(client.submit(pid, { type: "pdf.ocr", input, inputEncrypted: true, output, params: {} }));
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    await repo.lockProject(pid);
    expect(await t.run).toBeInstanceOf(ProjectLockedError);
    const job = worker.jobs[0]!;
    const [dir] = await workDirs();
    worker.finish(job);
    await until(() => job.cancelRequests === 2); // the tail fetched the kept job and sent its acknowledgement: not answered

    const t0 = Date.now();
    await client.close();
    expect(Date.now() - t0).toBeLessThan(LOCK_CANCEL_BOUND_MS / 2);
    await client.tailsEnded(); // the acknowledgement ends at its own bound
    expect(Date.now() - t0).toBeGreaterThan(LOCK_CANCEL_BOUND_MS / 2);
    // Nothing is removed after a close: the place stays held, as for every other tail a close ends.
    expect(heldTemp.has(dir!)).toBe(true);
    expect((await workDirs()).includes(dir!)).toBe(true);
  });

  it("an unlocked encrypted project is as a plain one: done, sealed, acknowledged once", async () => {
    const { pid, input, output } = await encryptedProject();
    const worker = await keepingWorker(ocrDone, { cutEnds: 1 });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const r = await client.submit(pid, { type: "pdf.ocr", input, inputEncrypted: true, output, params: {} });
    expect(r.encrypted).toBe(true);
    const sealed = await readFile(output);
    expect(sealed.includes(OUT_MARK)).toBe(false);
    expect((await decryptBytes((id) => ring.get(id), sealed)).toString("utf8")).toBe(`%PDF ${OUT_MARK}`);
    expect({ acks: worker.jobs[0]!.acks, holds: worker.holds(worker.jobs[0]!) }).toEqual({ acks: 1, holds: false });
  });
});

describe("FR-1222 (11): the time limit of a cancel sent for a job of an encrypted project when its worker is given up is made when the cancel is sent; the caller's cancel still has the one made when the run began", () => {
  // The stop of such a cancel carries a time-out (`lockBound`, LOCK_CANCEL_BOUND_MS). It used to be made once, when the
  // job's run began: later than that into the run every cancel sent from the run was refused before it left, and, being
  // counted as sent, kept the lock's own cancel from going out too. The cancel sent when the worker is given up (and the
  // one after a job could not be recorded as running) is now made at the send: these pin that it reaches the worker
  // however long the job has run, and that it still waits neither past a lock nor past the bound.
  // The caller's cancel is NOT mended: mended, it ends a profile's list read at a close of the library as CANCELLED,
  // which writes an audit entry and answers an estimate where neither happened before, and that needs the owner's word.
  // The four tests marked as failing say what it should do; with `callerCancelStop` made at the send (worker-client.ts)
  // they pass as plain tests.
  const LATE = LOCK_CANCEL_BOUND_MS + 300;

  it.fails("the caller's cancel of a job of an encrypted project reaches the worker, also later than the lock's bound into the run", async () => {
    const { pid, input, output } = await encryptedProject();
    const worker = await keepingWorker(ocrDone, { hold: true });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const ac = new AbortController();
    const t = settle(client.submit(pid, { type: "pdf.ocr", input, inputEncrypted: true, output, params: {}, signal: ac.signal }));
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    await pause(LATE);
    const polls = worker.jobs[0]!.polls;
    ac.abort();
    await until(() => worker.jobs[0]!.polls > polls + 3); // the engine has noticed the abort and asked on
    const heard = worker.jobs[0]!.cancelRequests;
    worker.finish(worker.jobs[0]!);
    const err = await t.run;
    expect(heard).toBe(1);
    expect(err).toBeInstanceOf(WorkerJobError);
    expect((err as WorkerJobError).code).toBe("CANCELLED");
    expect(jobStatuses()).toEqual(["cancelled"]);
    expect(cancelsIn(worker.requests)).toBe(1);
    expect(existsSync(output)).toBe(false);
    expect(worker.holds(worker.jobs[0]!)).toBe(false);
  });

  it("the worker stops answering later than the bound into the run: the one cancel of the give-up reaches it, and the job ends as an unavailable worker ends it", async () => {
    const { pid, input, output } = await encryptedProject();
    let deaf = false;
    const worker = await keepingWorker(ocrDone, { hold: true, dropPolls: () => deaf });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const t = settle(client.submit(pid, { type: "pdf.ocr", input, inputEncrypted: true, output, params: {} }));
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    await pause(LATE);
    deaf = true;
    const err = await t.run;
    expect(err).toBeInstanceOf(WorkerUnavailableError);
    const job = worker.jobs[0]!;
    expect({ requests: job.cancelRequests, cancels: job.cancels }).toEqual({ requests: 1, cancels: 1 });
    expect(cancelsIn(worker.requests)).toBe(1);
    expect(existsSync(output)).toBe(false);
  });

  it.fails("the caller's cancel later than the bound, then the lock: the worker has heard the one cancel, and the job ends as the caller's cancel asks", async () => {
    const { pid, input, output } = await encryptedProject();
    const worker = await keepingWorker(ocrDone, { hold: true });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const ac = new AbortController();
    const t = settle(client.submit(pid, { type: "pdf.ocr", input, inputEncrypted: true, output, params: {}, signal: ac.signal }));
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    await pause(LATE);
    const job = worker.jobs[0]!;
    const polls = job.polls;
    ac.abort();
    await until(() => job.polls > polls + 3); // the engine has noticed the abort and asked on
    await repo.lockProject(pid);
    const err = await t.run;
    expect((err as WorkerJobError).code).toBe("CANCELLED");
    expect({ requests: job.cancelRequests, cancels: job.cancels }).toEqual({ requests: 1, cancels: 1 });
    worker.finish(job);
    await client.tailsEnded();
    expect(job.cancelRequests).toBe(1); // one cancel in all: the lock sent none of its own
    expect(worker.holds(job)).toBe(false);
    expect(existsSync(output)).toBe(false);
  });

  it.fails("a cancel sent later than the bound whose answer never comes holds the job up for the bound, counted from the cancel, and no longer", async () => {
    const { pid, input, output } = await encryptedProject();
    const worker = await keepingWorker(ocrDone, { hold: true, hangCancels: 1 });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const ac = new AbortController();
    const t = settle(client.submit(pid, { type: "pdf.ocr", input, inputEncrypted: true, output, params: {}, signal: ac.signal }));
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    await pause(LATE);
    const job = worker.jobs[0]!;
    const polls = job.polls;
    const t0 = Date.now();
    ac.abort();
    await until(() => job.polls > polls + 3, LOCK_CANCEL_BOUND_MS * 4); // the questions go on: the cancel did not wait for ever
    const waited = Date.now() - t0;
    expect({ requests: job.cancelRequests, cancels: job.cancels }).toEqual({ requests: 1, cancels: 0 }); // it arrived; nothing registered
    expect(waited).toBeGreaterThan(LOCK_CANCEL_BOUND_MS / 2); // it was waited for (the bound was not already over)
    // A cancel sent and not answered counts as sent: none follows. The worker never registered it, so the job ends done.
    worker.finish(job);
    const r = (await t.run) as JobResult;
    expect(r.files.sort()).toEqual([output, `${output}.txt`]);
    expect(jobStatuses()).toEqual(["done"]);
    expect({ requests: job.cancelRequests, acks: job.acks, holds: worker.holds(job) }).toEqual({ requests: 2, acks: 1, holds: false });
  });

  it.fails("a lock cuts a cancel sent later than the bound whose answer never comes: the job ends at the lock, not at the cancel's bound", async () => {
    const { pid, input, output } = await encryptedProject();
    const worker = await keepingWorker(ocrDone, { hold: true, hangCancels: 1 });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const ac = new AbortController();
    const t = settle(client.submit(pid, { type: "pdf.ocr", input, inputEncrypted: true, output, params: {}, signal: ac.signal }));
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    await pause(LATE);
    const job = worker.jobs[0]!;
    ac.abort();
    await until(() => job.cancelRequests === 1, LOCK_CANCEL_BOUND_MS * 2); // sent, and waiting for its answer
    worker.finish(job); // ended meanwhile: the lock's question finds it so at once
    const t0 = Date.now();
    await repo.lockProject(pid);
    const err = await t.run;
    const took = Date.now() - t0;
    expect((err as WorkerJobError).code).toBe("CANCELLED");
    expect(took).toBeLessThan(LOCK_CANCEL_BOUND_MS / 2);
    await client.tailsEnded();
    expect(worker.holds(job)).toBe(false);
    expect(existsSync(output)).toBe(false);
  });

  it("the cancel of the give-up whose answer never comes holds the job's end up for the bound, counted from the cancel, and no longer", async () => {
    const { pid, input, output } = await encryptedProject();
    let deaf = false;
    const worker = await keepingWorker(ocrDone, { hold: true, hangCancels: 1, dropPolls: () => deaf });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const t = settle(client.submit(pid, { type: "pdf.ocr", input, inputEncrypted: true, output, params: {} }));
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    await pause(LATE);
    const job = worker.jobs[0]!;
    deaf = true;
    await until(() => job.cancelRequests === 1); // sent, and waiting for its answer
    const t0 = Date.now();
    const err = await t.run;
    const waited = Date.now() - t0;
    expect(err).toBeInstanceOf(WorkerUnavailableError);
    expect(waited).toBeGreaterThan(LOCK_CANCEL_BOUND_MS / 2); // it was waited for (the bound was not already over)
    expect(waited).toBeLessThan(LOCK_CANCEL_BOUND_MS * 2); // and for the bound, not for a longer time or for ever
    expect({ requests: job.cancelRequests, cancels: job.cancels }).toEqual({ requests: 1, cancels: 0 }); // one, never sent again
    expect(existsSync(output)).toBe(false);
  });

  it("a lock cuts the cancel of the give-up whose answer never comes: the job ends at the lock, not at the cancel's bound", async () => {
    const { pid, input, output } = await encryptedProject();
    let deaf = false;
    const worker = await keepingWorker(ocrDone, { hold: true, hangCancels: 1, dropPolls: () => deaf });
    const client = new WorkerClient({ repo, worker, index: { db }, pollMs: POLL_MS });
    const t = settle(client.submit(pid, { type: "pdf.ocr", input, inputEncrypted: true, output, params: {} }));
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    await pause(LATE);
    const job = worker.jobs[0]!;
    deaf = true;
    await until(() => job.cancelRequests === 1); // sent, and waiting for its answer
    const t0 = Date.now();
    await repo.lockProject(pid);
    const err = await t.run;
    const took = Date.now() - t0;
    expect(err).toBeInstanceOf(ProjectLockedError); // the lock ends the job, as it ends any job it cuts
    expect(took).toBeLessThan(LOCK_CANCEL_BOUND_MS * 0.75);
    expect(job.cancelRequests).toBe(1);
    expect(existsSync(output)).toBe(false);
  });
});
