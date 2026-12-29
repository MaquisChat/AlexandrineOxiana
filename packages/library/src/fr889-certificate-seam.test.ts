/**
 * FR-889 (Ruling R982, finding S5-F10): a destruction writes its certificate while a lock's late entry is still pending.
 *
 * A destruction of raw files waits ONCE for the project's working copies that a lock removed to be zeroed
 * (`overwritesSettled`, retention.ts, after `endJobsOn` and before the change). A lock that lands after that wait makes
 * a new entry (the folder a job still running left set aside is taken by the lock: its names are removed, its files
 * are zeroed up to one bound later), and nothing waits for that entry before the certificate is written inside the
 * change, nor before the destruction answers. These tests reach the two windows with the real `destroyRaw`, a real job
 * held in its finish step, and a real lock of an ENCRYPTED project (only an encrypted project has a lock stop that
 * aborts):
 *
 *   A (window 1): the lock, and an unlock, at the existing seam between the plan and the change.
 *   B (window 2): the lock ASKED inside the change, in its real read of the project's `retention` folder (`namesIn`,
 *      repo/destroy.ts, three lines before the certificate is made). The product has no seam there: a module mock of
 *      repo/io.js, of this file only, runs the test's hook and then the real read. No turn is added that the product
 *      does not have. What B shows is "reached by a lock asked during the change's read of the retention folder",
 *      nothing wider.
 *
 * The lines marked "AS BUILT (FR-889)" state what the code does today: the destruction answers inside the entry's
 * bound, with the entry pending and the held files not yet zeroed. A repair ("the destruction's last step waits once
 * more") would turn them into: the answer no earlier than the zeroing, 0 pending, every held file zeros. They are soft
 * expectations, so that one run shows each of them and whether everything after them still holds. Every other
 * expectation must hold with or without such a repair: the destruction went through with one certificate, and
 * afterwards every entry is zeroed and nothing plain is left.
 *
 * What the pair tells apart, and what it does not reach (shown by planted faults at the review, none committed):
 *   - a repair of window 1 only (a second wait before the change) flips A's three lines and leaves B's as they are; a
 *     wait at the return, after a change that went through, flips all six. Such a repair answers only a few
 *     milliseconds past the bound, so the pending and the zeros lines are the deciding ones, not the timing line;
 *   - B also measures the moment the certificate's file appears in the retention folder (a watcher started at the
 *     ask): the lock's entry is pending and the held files are not zeroed at that moment. A plain expectation;
 *   - the zeroing is expected no later than the lock's bound and `ZERO_MARGIN_MS` after the lock (the bound itself is
 *     pinned by the fr828 tests; here it only keeps a zeroing at twice the bound from passing);
 *   - NOT reached here: what the cut job is told when the destruction ends (`endDestruction`'s "went through"): in
 *     both tests the lock has already taken the set-aside folder by then. fr834-destroy-ends-jobs.test.ts covers it.
 *
 * No hard link to any file of the work folder anywhere here: a file with a second name is never zeroed by the lock's
 * hold (fs/shred.ts: only link count 1). Read descriptors only.
 *
 * Helpers copied from fr834-destroy-ends-jobs.test.ts (the stand-in worker, `writeTranscript`, `until`, `walkFiles`,
 * `rawSource`, `fileJob`, `client`, `track`, `gate`, `heldInFinish`, `heldZeros`, `destroyEvents`, `GOV`, `DAY`, the
 * setup and teardown; of `intoFinish` only its first three lines) and fr892-lock-aside-queues.test.ts (the hook of a
 * module mock, `say`, the teardown's wait for the lock's registry). Synthetic data only.
 */
import { AsyncResource } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Asset, AuditEvent, Project, SourceFile } from "@ao/core";
import { addSource, auditEvents, makeKit, makeProject, scratchFile, PASS, type Kit } from "./export/test-kit.js";
import { entryCount, heldCount, overwritesSettled } from "./lock-overwrites.js";
import { destroyRaw, retentionSeams, type DestroyResult } from "./retention.js";
import { LOCK_CANCEL_BOUND_MS, WorkerClient, type JobResult, type WorkerJob } from "./worker-client.js";
import { ownTempPlace, type OwnTempPlace } from "./working-copies-testing.js";

const hooks = vi.hoisted(() => ({
  /** Runs once, inside the change's real read of the project's `retention` folder, before the real read. */
  beforeCertificate: undefined as undefined | ((dir: string) => void),
  /** How often that hook ran. */
  ran: 0,
}));

// Of this file only: the real module with `namesIn` wrapped (it passes everything through).
vi.mock("./repo/io.js", async (orig) => {
  const real = await orig<typeof import("./repo/io.js")>();
  return {
    ...real,
    namesIn: (dir: string) => {
      const hook = hooks.beforeCertificate;
      if (hook && basename(dir) === "retention") {
        hooks.beforeCertificate = undefined;
        hooks.ran++;
        hook(dir);
      }
      return real.namesIn(dir);
    },
  };
});

const TOKEN = "stub-token-0123456789";
const POLL_MS = 10;
const B = LOCK_CANCEL_BOUND_MS;
/** How long after the lock's bound the zeroing of the entry may end at the latest (well under a second bound). */
const ZERO_MARGIN_MS = 1_500;
/** The recording's bytes (the job's input); in the clear only in a decrypted copy. */
const IN_MARK = "FR889-input-audio-Wm4Tz8";
/** The worker's output text, written plain by the worker into `out`. */
const OUT_MARK = "FR889-output-words-Jc6Rn2";

let kit: Kit;
/** The test's own temporary place, with the app's private folder in it, where an encrypted project's copies lie. */
let temp: OwnTempPlace;
const closers: Array<() => Promise<void> | void> = [];
/** Lets go of what a test held back (before the clients close: a close waits for a finish step in progress). */
const releases: Array<() => void> = [];
/** The read descriptors a test holds on the work folder's files. */
const fds: number[] = [];
/** The encrypted projects a test made: locked after each test, so that every owner left ends. */
const toLock: string[] = [];
const unhandled: unknown[] = [];
const onUnhandled = (e: unknown) => void unhandled.push(e);
/** What the runs showed, said once per test in the log (the report quotes it). */
const say = (line: string) => console.info(`[fr889] ${line}`);

beforeEach(async () => {
  kit = await makeKit("ao-fr889-");
  temp = ownTempPlace(kit.tmp);
  hooks.ran = 0;
  unhandled.length = 0;
  process.on("unhandledRejection", onUnhandled);
  process.on("uncaughtException", onUnhandled);
});
afterEach(async () => {
  for (const r of releases.splice(0)) r();
  retentionSeams.betweenPlanAndChange = undefined;
  hooks.beforeCertificate = undefined;
  for (const c of closers.splice(0)) await c();
  // lock-overwrites.ts is process-wide: no entry or descriptor is left for the next test.
  for (const id of toLock.splice(0)) {
    await kit.repo.lockProject(id).catch(() => {});
    await overwritesSettled(id, Date.now() + 5_000);
  }
  await until(() => entryCount() === 0 && heldCount() === 0, 10_000).catch(() => {});
  for (const fd of fds.splice(0)) closeSync(fd);
  process.off("unhandledRejection", onUnhandled);
  process.off("uncaughtException", onUnhandled);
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
const DAY = new Date("2026-12-02T10:15:00.000Z");

// ---------- the stand-in worker (fr834-destroy-ends-jobs.test.ts; the cancel mode "ok" only) ----------

interface HeldJob {
  id: string;
  body: { type: string; input: string; output: string; params: Record<string, unknown> };
  polls: number;
  cancelAsks: number;
  cancelled: boolean;
  released: boolean;
}

/** Holds each job "running" until released; a cancel ends it "cancelled" at once. */
async function heldWorker(onPost: (job: HeldJob) => Promise<void>) {
  const jobs: HeldJob[] = [];
  const ended = new Set<string>();
  let lastId = 0;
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
      if (ended.has(job.id)) return send(202, { id: job.id, status: "cancelled" });
      job.cancelAsks++;
      job.cancelled = true;
      return send(202, { id: job.id, status: "running" });
    }
    job.polls++;
    if (job.cancelled) return send(200, { id: job.id, status: "cancelled", progress: 0.5 });
    if (!job.released) return send(200, { id: job.id, status: "running", progress: 0.5 });
    return send(200, { id: job.id, status: "done", progress: 1, result: { output: job.body.output, meta: { detectedLanguages: ["en"], flaggedCount: 0 } } });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(
    () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  );
  return { baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`, token: TOKEN, jobs };
}

/** The transcriber's outputs, written in the clear into the folder the worker is given. */
async function writeTranscript(job: HeldJob): Promise<void> {
  await mkdir(job.body.output, { recursive: true });
  await writeFile(join(job.body.output, "transcript.vtt"), `WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n${OUT_MARK}\n`);
  await writeFile(join(job.body.output, "segments.json"), JSON.stringify([{ start: 0, end: 1, text: OUT_MARK }]));
}

// ---------- helpers (fr834-destroy-ends-jobs.test.ts) ----------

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

/** Every file under the library's `.tmp`, or in the private folder, holding a mark in the clear. */
async function plainInTmp(): Promise<string[]> {
  const found: string[] = [];
  for (const place of [tmpDir(), temp.copies()]) {
    for (const rel of await walkFiles(place)) {
      const raw = await readFile(join(place, rel)).catch(() => null);
      if (raw && [IN_MARK, OUT_MARK].some((m) => raw.includes(m))) found.push(rel);
    }
  }
  return found.sort();
}

async function rawSource(p: Project, name = "interview.mp3"): Promise<SourceFile> {
  const files = [{ path: await scratchFile(kit, name, `RAW interview audio bytes ${IN_MARK}`), role: "original" as const, handling: "copy" as const }];
  return addSource(kit, p, { type: "interview", title: "Interview one", identifiable: true, files });
}

/** A job on a stored file (its path). */
const fileJob = (a: Asset, type: WorkerJob["type"], over: Partial<WorkerJob> = {}): WorkerJob => ({
  type,
  input: abs(a.path),
  inputEncrypted: a.encrypted,
  output: join(tmpDir(), `out-${randomUUID()}`, "proxy.jpg"),
  params: {},
  ...over,
});

const destroyEvents = (events: AuditEvent[]) => events.filter((e) => e.action === "delete" && (e.details as { op?: string }).op === "retention.destroy");

function client(worker: { baseUrl: string; token: string }) {
  const c = new WorkerClient({ repo: kit.repo, worker, pollMs: POLL_MS });
  c.setReoffer(() => {});
  closers.push(() => c.close());
  return c;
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

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  return { open, opened };
}

/**
 * A job on the original whose output lies in its own work folder (`worker-<id>/out`), held in its finish step (a
 * destruction waits one bound for it and then leaves its folder set aside) until `leave` opens.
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

/**
 * An encrypted project with one recording, and a job on it that is in its finish step, with read descriptors (no hard
 * links) on every file of its work folder: the decrypted input and the two outputs.
 */
async function setting() {
  const p = await makeProject(kit, GOV(true), true);
  toLock.push(p.id);
  expect(kit.repo.lockStopOf(p.id).aborted).toBe(false);
  const sf = await rawSource(p);
  const original = sf.assets[0]!;
  const worker = await heldWorker(writeTranscript);
  const c = client(worker);
  const j = heldInFinish(c, p, original);
  // (The first three lines of fr834's `intoFinish`; no links.)
  await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
  worker.jobs[0]!.released = true;
  await until(j.entered);
  const folder = join(existsSync(join(temp.copies(), j.dir)) ? temp.copies() : tmpDir(), j.dir);
  const names = (await walkFiles(folder)).sort();
  expect(names.filter((n) => n.startsWith("in/")).length).toBeGreaterThan(0);
  expect(names.filter((n) => !n.startsWith("in/"))).toEqual(["out/segments.json", "out/transcript.vtt"]);
  const held = names.map((rel) => openSync(join(folder, rel), "r"));
  fds.push(...held);
  expect(held.map(heldZeros)).toEqual(held.map(() => false));
  expect(entryCount()).toBe(0);
  return { p, original, j, held, names };
}

/** The one certificate of the one destruction in the audit log (the project unlocked): its file exists. */
async function oneCertificate(p: Project): Promise<string> {
  const events = destroyEvents(await auditEvents(kit, p));
  expect(events).toHaveLength(1);
  const name = (events[0]!.details as { certificate?: string }).certificate;
  expect(typeof name).toBe("string");
  const path = join(kit.lib.root, kit.repo.getProject(p.id).folder, "retention", name!);
  expect(existsSync(path)).toBe(true);
  return path;
}

/** With or without a repair: every entry of the project ends, every held file is zeros, nothing plain is left. */
async function allZeroedAfter(p: Project, held: number[], lockedAt: number): Promise<void> {
  expect(await overwritesSettled(p.id, lockedAt + B + ZERO_MARGIN_MS), `every entry zeroed within the bound and ${ZERO_MARGIN_MS} ms after the lock`).toEqual({ pending: 0 });
  expect(held.map(heldZeros)).toEqual(held.map(() => true));
  expect(await plainInTmp()).toEqual([]);
  expect(unhandled).toEqual([]);
}

describe("FR-889: the certificate of a destruction and a lock's late entry", () => {
  it("A (window 1). a lock and an unlock between the destruction's one wait and its change: the destruction goes through with its certificate; AS BUILT it answers while the lock's entry is pending and the working copy's files are not yet zeroed; afterwards all are zeroed", async () => {
    const { p, original, j, held } = await setting();
    let seamRuns = 0;
    let laterAttempts = 0;
    let lockedAt = 0;
    let pendingAtSeam = -1;
    retentionSeams.betweenPlanAndChange = async ({ attempt }) => {
      if (attempt !== 0) return void laterAttempts++;
      seamRuns++;
      lockedAt = Date.now();
      // The lock takes the folder the destruction left set aside: an entry, zeroed one bound from now.
      await kit.repo.lockProject(p.id);
      pendingAtSeam = entryCount();
      await kit.repo.unlockProject(p.id, PASS);
      j.leave.open();
      await until(j.t.settled);
    };
    kit.clock.now = DAY;
    const res = await destroyRaw(kit.repo, p.id, [original.id], "tester").catch((e: unknown) => e as Error);
    const returnedAt = Date.now();
    const zerosAtReturn = held.map(heldZeros);
    const pendingAtReturn = (await overwritesSettled(p.id, Date.now())).pending;
    const took = returnedAt - lockedAt;
    say(`A: answered ${took} ms after the lock (bound ${B}); pending at the seam ${pendingAtSeam}, at the return ${pendingAtReturn}; zeros at the return ${JSON.stringify(zerosAtReturn)}`);

    // Preconditions: the window was reached, once, on the first plan.
    expect(seamRuns, "the seam ran once").toBe(1);
    expect(laterAttempts, "a second attempt would be a stale plan: not this window").toBe(0);
    expect(pendingAtSeam, "the lock at the seam made no entry: the window was not reached").toBeGreaterThanOrEqual(1);

    // The destruction went through.
    expect(res).not.toBeInstanceOf(Error);
    const cert = await oneCertificate(p);
    expect((res as DestroyResult).certificatePath).toBe(cert);

    // AS BUILT (FR-889): the destruction answers before the entry's bound (a failure here on unrepaired code means the
    // run was too slow to show anything), with the entry pending and held files still holding their bytes. A repair
    // turns these into: answered no earlier than the zeroing, 0 pending, all zeros.
    expect.soft(took, "AS BUILT (FR-889): answered inside the entry's bound (on unrepaired code a failure means the run was too slow to show anything)").toBeLessThan(B);
    expect.soft(pendingAtReturn, "AS BUILT (FR-889): the lock's entry is pending when the destruction answers").toBeGreaterThanOrEqual(1);
    expect.soft(zerosAtReturn.every(Boolean), "AS BUILT (FR-889): not every held file is zeroed when the destruction answers").toBe(false);

    await allZeroedAfter(p, held, lockedAt);
    await j.t.run;
  });

  it("B (window 2). a lock asked inside the change, in its read of the retention folder just before the certificate: the certificate is written all the same; AS BUILT the destruction answers while the lock's entry is pending and the working copy's files are not yet zeroed; afterwards all are zeroed", async () => {
    const { p, original, j, held } = await setting();
    // Asked as a real lock is: from outside the change's own turn (what still gets the key after a lock goes by that).
    const ask = AsyncResource.bind(() => kit.repo.lockProject(p.id));
    let locking: Promise<unknown> | undefined;
    let lockedAt = 0;
    let pendingAtAsk = -1;
    // Read at the moment the certificate's file first appears in the retention folder (a watcher started at the ask).
    let atCertificate: undefined | { ms: number; pending: number; zeros: boolean[] };
    let watch: ReturnType<typeof setInterval> | undefined;
    releases.push(() => clearInterval(watch));
    hooks.beforeCertificate = (dir) => {
      lockedAt = Date.now();
      const look = () => {
        if (!readdirSync(dir).some((n) => n.startsWith("destruction-"))) return;
        clearInterval(watch);
        atCertificate = { ms: Date.now() - lockedAt, pending: entryCount(), zeros: held.map(heldZeros) };
      };
      watch = setInterval(look, 1);
      // Not awaited: the key is wiped only after the change this runs in.
      locking = ask().then(
        () => "locked",
        (e: unknown) => e,
      );
      pendingAtAsk = entryCount();
      j.leave.open();
    };
    kit.clock.now = DAY;
    const res = await destroyRaw(kit.repo, p.id, [original.id], "tester").catch((e: unknown) => e as Error);
    const returnedAt = Date.now();
    const zerosAtReturn = held.map(heldZeros);
    const pendingAtReturn = (await overwritesSettled(p.id, Date.now())).pending;
    const took = returnedAt - lockedAt;
    const answer = res instanceof Error ? `rejected (${res.constructor.name})` : "resolved";
    say(`B: the certificate's file appeared ${atCertificate?.ms} ms after the lock was asked, pending then ${atCertificate?.pending}, zeros then ${JSON.stringify(atCertificate?.zeros)}`);
    say(`B: destroyRaw ${answer}; answered ${took} ms after the lock was asked (bound ${B}); pending at the ask ${pendingAtAsk}, at the return ${pendingAtReturn}; zeros at the return ${JSON.stringify(zerosAtReturn)}`);

    // Preconditions: the hook ran once, inside the change, and the lock asked there made its entry in that step.
    expect(hooks.ran, "the wrapped read of the retention folder ran the hook once").toBe(1);
    expect(locking, "the lock was asked").toBeDefined();
    expect(pendingAtAsk, "the lock asked in the change made no entry: the window was not reached").toBeGreaterThanOrEqual(1);

    // AS BUILT (FR-889): the destruction answers although the project is locked by then (what it answers is not forced
    // here: see the line said above), before the entry's bound, with the entry pending and held files not yet zeroed.
    // A repair turns the three lines below into: answered no earlier than the zeroing, 0 pending, all zeros.
    expect.soft(took, "AS BUILT (FR-889): answered inside the entry's bound (on unrepaired code a failure means the run was too slow to show anything)").toBeLessThan(B);
    expect.soft(pendingAtReturn, "AS BUILT (FR-889): the lock's entry is pending when the destruction answers").toBeGreaterThanOrEqual(1);
    expect.soft(zerosAtReturn.every(Boolean), "AS BUILT (FR-889): not every held file is zeroed when the destruction answers").toBe(false);

    // The certificate's file appeared while the lock's entry was pending and no held file was zeroed (measured, not
    // inferred from the return). Plain: a repair at the return does not change it. (After the soft lines above, so that
    // one run shows all of them.)
    expect(atCertificate, "the watcher never saw the certificate's file appear in the retention folder").toBeDefined();
    expect(atCertificate?.pending, "the lock's entry was no longer pending when the certificate's file appeared").toBeGreaterThanOrEqual(1);
    expect(atCertificate?.zeros, "a held file was already zeroed when the certificate's file appeared").toEqual(held.map(() => false));

    expect(await locking).toBe("locked");
    await until(j.t.settled);
    await allZeroedAfter(p, held, lockedAt);

    // The fact that matters: the certificate was written although the lock had been asked and its entry was pending
    // (the moment its file appeared is measured above; here: it is the one certificate of the one destruction).
    await kit.repo.unlockProject(p.id, PASS);
    const cert = await oneCertificate(p);
    if (!(res instanceof Error)) expect((res as DestroyResult).certificatePath).toBe(cert);
    await j.t.run;
  });
});
