/**
 * FR-828 Part 0 (Ruling R882), through the service: a lock of an encrypted project while the media worker holds a job
 * of it opens the job's working copy, removes its names and zeroes it 2 seconds later. The lock route's answer never
 * waits for that zeroing (W5b; design B11): with the zeroing held for ever it still answers within the lock's bound
 * and a small margin (at once on this branch; up to the bound once the route waits for the job's end). A destruction in
 * that project waits at most the bound for the zeroing, then fails once with the general sentence, nothing changed (W7,
 * the service's half). The real worker
 * client runs against an in-process stand-in that HOLDS each job ("running" until asked to cancel).
 */
import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WorkerClient, deviceDeps, type Deps } from "@ao/library";
import { entryCount, heldCount, lockOverwriteSeams } from "../../../packages/library/src/lock-overwrites.js";
import { LOCK_CANCEL_BOUND_MS } from "../../../packages/library/src/worker-client.js";
import { ownTempPlace, type OwnTempPlace } from "../../../packages/library/src/working-copies-testing.js";
import { createService, type LibraryService, type ServiceOptions, type WorkerProvider } from "./server.js";
import { workerClientFor } from "./state.js";

const TOKEN = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const auth = { authorization: `Bearer ${TOKEN}` };
const PASS = "correct horse battery staple";
const GOV = `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
  deidentifiedExportsOnly: true
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
retention:
  rawDataDestroyAfter: 2020-01-01
captureMethods: [manual_upload]
`;
const IN_MARK = "FR828P0-service-input-Zt4Wq9";

let tmp: string;
/** The test's own temporary place, with the app's private folder in it, where the job's working copy lies (decision 38 b). */
let temp: OwnTempPlace;
let deps: Deps;
let svc: LibraryService | undefined;
let server: Server | undefined;
const holds: Array<() => void> = [];

interface HeldJob {
  id: string;
  body: { type: string; output: string };
  polls: number;
  cancelAsks: number;
  cancelled: boolean;
}

/** A worker that holds its first job "running" and ends it "cancelled" once asked to cancel. */
async function heldWorker() {
  const jobs: HeldJob[] = [];
  let lastId = 0;
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.method === "POST" && req.url === "/jobs") {
      // Only the first job is held: a rerun (the unlock offers the cut job again) is refused at once, so that it fails
      // and the service's close does not wait for a job held for ever.
      if (jobs.length > 0) return send(500, { error: { code: "INTERNAL", message: "no" } });
      const job: HeldJob = { id: `h${++lastId}`, body: JSON.parse(Buffer.concat(chunks).toString("utf8")), polls: 0, cancelAsks: 0, cancelled: false };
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
    return send(200, { id: job.id, status: "running", progress: 0.5 });
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return { jobs, endpoint: { baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`, token: "stub-token" } };
}

function provider(endpoint: { baseUrl: string; token: string }): WorkerProvider {
  return {
    start: async () => ({
      clientFor: (repo, index) => workerClientFor(WorkerClient, endpoint, repo, index),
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

/** `p`, or "late" when it has not settled within `ms` (so that an answer that never comes fails by assertion). */
const within = <T>(p: Promise<T>, ms: number): Promise<T | "late"> => Promise.race([p, new Promise<"late">((r) => setTimeout(() => r("late"), ms))]);

const libRoot = () => join(tmp, "Lib");

async function source(pid: string, name: string): Promise<{ sid: string; assetId: string }> {
  const dir = join(tmp, "in");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, name), Buffer.from(`audio ${IN_MARK} ${name}`));
  const sf = await svc!.state.session!.repo.createSource(
    pid,
    { projectIds: [pid], type: "interview", title: { variants: [{ lang: "en", kind: "original", value: name }] }, creators: [], identifiers: {}, caseAttributes: {}, availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [] },
    [{ path: join(dir, name), role: "original", handling: "copy" }],
    { provenance: { captureMethod: "manual_upload", capturedAt: new Date().toISOString(), tool: { name: "t", version: "1" }, fileHashes: {}, legal: { status: "consented", basis: "test basis" }, identifiable: true } },
  );
  return { sid: sf.source.id, assetId: sf.assets[0]!.id };
}

/** Holds every zeroing at its start until the returned release (released in afterEach in any case). */
function holdFills(): { release: () => void; calls: number[] } {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  holds.push(release);
  const calls: number[] = [];
  lockOverwriteSeams.beforeFill = async () => {
    calls.push(Date.now());
    await gate;
  };
  return { release, calls };
}

/** A service with an encrypted, unlocked project whose transcription the stand-in worker holds. */
async function heldTranscription() {
  const worker = await heldWorker();
  await start({ worker: provider(worker.endpoint), autoStartWorker: true });
  expect((await call({ method: "POST", url: "/libraries", body: { path: libRoot(), name: "Lib" } })).status).toBe(200);
  const pr = await call({ method: "POST", url: "/projects", body: { name: "Study", governanceYaml: GOV, encryption: { enabled: true, passphrase: PASS } } });
  expect(pr.status, pr.body).toBe(200);
  const pid = pr.json.project.id as string;
  await until(() => !!svc!.state.session?.workerClient);
  await svc!.state.idle();
  const a = await source(pid, "a.mp3");
  const b = await source(pid, "b.mp3");
  const started = await call({ method: "POST", url: `/projects/${pid}/sources/${a.sid}/transcribe`, body: { model: "small" } });
  expect(started.status, started.body).toBe(202);
  await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
  return { worker, pid, a, b };
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr828-p0-service-"));
  temp = ownTempPlace(tmp);
  deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
});
afterEach(async (ctx) => {
  try {
    for (const r of holds.splice(0)) r();
    lockOverwriteSeams.beforeFill = undefined;
    await svc?.close();
    svc = undefined;
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((r) => server!.close(() => r()));
    }
    server = undefined;
    // Every held copy has been zeroed (or counted) and its descriptor closed: a test that leaves one fails here, by its
    // own name, after the registry has been settled (so that the tests after it start clean).
    const left = await until(() => entryCount() === 0 && heldCount() === 0, 10_000).then(
      () => false,
      () => true,
    );
    if (left) {
      const leak = `the test "${ctx.task.name}" left the lock-overwrite registry not empty: ${entryCount()} entries, ${heldCount()} descriptors`;
      lockOverwriteSeams.settle();
      throw new Error(leak);
    }
  } finally {
    temp.restore();
    await rm(tmp, { recursive: true, force: true });
  }
});

describe("FR-828 Part 0, service: the lock route and the zeroing of a job's working copy", () => {
  it("W5b: the lock route's answer does not wait for the zeroing: held for ever, the route still answers within the bound and a margin", async () => {
    const { pid } = await heldTranscription();
    const h = holdFills();
    const t0 = Date.now();
    const answer = await within(call({ method: "POST", url: `/projects/${pid}/lock` }), LOCK_CANCEL_BOUND_MS + 500);
    const took = Date.now() - t0;
    expect(answer).not.toBe("late");
    const lock = answer as Awaited<ReturnType<typeof call>>;
    expect(lock.status, lock.body).toBe(200);
    expect(heldCount()).toBe(1); // this lock held the job's decrypted copy ...
    expect(entryCount()).toBe(1); // ... and its zeroing had not ended when the route answered
    expect(took).toBeLessThan(LOCK_CANCEL_BOUND_MS + 500);
    await until(() => h.calls.length === 1, LOCK_CANCEL_BOUND_MS + 3_000).catch(() => {});
    expect(h.calls).toHaveLength(1); // the zeroing started at the bound, after the answer
    h.release();
  });
  it("W7 (service): a destruction right after a lock and an unlock, while the zeroing is held, answers the general sentence and changes nothing; once it is done the destruction goes through", async () => {
    const { pid, b } = await heldTranscription();
    const h = holdFills();
    expect((await call({ method: "POST", url: `/projects/${pid}/lock` })).status).toBe(200);
    expect((await call({ method: "POST", url: `/projects/${pid}/unlock`, body: { secret: PASS } })).status).toBe(200);
    await until(() => h.calls.length === 1, LOCK_CANCEL_BOUND_MS + 3_000).catch(() => {});
    expect(h.calls).toHaveLength(1);
    const failed = await call({ method: "POST", url: `/projects/${pid}/retention/destroy`, body: { assetIds: [b.assetId], confirm: true } });
    expect(failed.status).toBe(500);
    expect(failed.json).toEqual({ error: { code: "INTERNAL", message: "Something went wrong. Nothing was changed by this request unless it says otherwise." } });
    expect((await call({ url: `/projects/${pid}/retention/certificates` })).json.certificates).toEqual([]);
    h.release();
    await until(() => entryCount() === 0, 5_000);
    const r = await call({ method: "POST", url: `/projects/${pid}/retention/destroy`, body: { assetIds: [b.assetId], confirm: true } });
    expect(r.status, r.body).toBe(200);
    expect((await call({ url: `/projects/${pid}/retention/certificates` })).json.certificates).toHaveLength(1);
  });
});
