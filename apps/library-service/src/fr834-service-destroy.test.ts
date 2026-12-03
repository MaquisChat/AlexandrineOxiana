/**
 * FR-834, through the service: the destruction route while the media worker runs a transcription of one of the files
 * it destroys. The route answers as without a job; the running transcription is ended (asked once to cancel) and shows
 * as stopped with nothing saved; nothing of the recording or of the transcript is left in the clear in the library's
 * work folder; a transcription asked for during the destruction is refused with words the service already has.
 * The real worker client runs against an in-process stand-in that HOLDS each job ("running" until released).
 */
import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WorkerClient, deviceDeps, type Deps } from "@ao/library";
import { retentionSeams } from "../../../packages/library/src/retention.js";
import { createService, type LibraryService, type ServiceOptions, type WorkerProvider } from "./server.js";
import { workerClientFor } from "./state.js";

const TOKEN = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const auth = { authorization: `Bearer ${TOKEN}` };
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
const IN_MARK = "FR834-input-bytes-Rt5Yc1";
const OUT_MARK = "FR834-output-bytes-Mn8Vb4";

let tmp: string;
let deps: Deps;
let svc: LibraryService | undefined;
let server: Server | undefined;

interface HeldJob {
  id: string;
  body: { type: string; input: string; output: string; params: Record<string, unknown> };
  polls: number;
  cancelAsks: number;
  cancelled: boolean;
}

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
      const job: HeldJob = { id: `h${++lastId}`, body: JSON.parse(Buffer.concat(chunks).toString("utf8")), polls: 0, cancelAsks: 0, cancelled: false };
      await mkdir(job.body.output, { recursive: true }).catch(() => {});
      await writeFile(join(job.body.output, "transcript.vtt"), `WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n${OUT_MARK}\n`).catch(() => {});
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

async function plainFiles(): Promise<string[]> {
  const found: string[] = [];
  for (const rel of await walk(libRoot())) {
    const raw = await readFile(join(libRoot(), rel)).catch(() => null);
    if (raw && (raw.includes(IN_MARK) || raw.includes(OUT_MARK))) found.push(rel);
  }
  return found.sort();
}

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

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr834-service-"));
  deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
});
afterEach(async () => {
  retentionSeams.betweenPlanAndChange = undefined;
  await svc?.close();
  svc = undefined;
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((r) => server!.close(() => r()));
  }
  server = undefined;
  await rm(tmp, { recursive: true, force: true });
});

describe("FR-834, service: the destruction route while the worker runs a transcription of a file it destroys", () => {
  it("the route answers as without a job; the transcription is ended (one cancel) and shows stopped, nothing saved; nothing plain is left; a transcription asked for during the destruction is refused with existing words", async () => {
    const worker = await heldWorker();
    await start({ worker: provider(worker.endpoint), autoStartWorker: true });
    expect((await call({ method: "POST", url: "/libraries", body: { path: libRoot(), name: "Lib" } })).status).toBe(200);
    const pr = await call({ method: "POST", url: "/projects", body: { name: "Study", governanceYaml: GOV, encryption: { enabled: false } } });
    expect(pr.status, pr.body).toBe(200);
    const pid = pr.json.project.id as string;
    await until(() => !!svc!.state.session?.workerClient);
    await svc!.state.idle();
    const a = await source(pid, "a.mp3");
    const b = await source(pid, "b.mp3");
    const started = await call({ method: "POST", url: `/projects/${pid}/sources/${a.sid}/transcribe`, body: { model: "small" } });
    expect(started.status, started.body).toBe(202);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    expect((await plainFiles()).filter((f) => f.startsWith(".tmp/"))).toHaveLength(1);

    const during: Record<string, { status: number; json: any }> = {};
    retentionSeams.betweenPlanAndChange = async () => {
      during.b = await call({ method: "POST", url: `/projects/${pid}/sources/${b.sid}/transcribe`, body: { model: "small" } });
      during.a = await call({ method: "POST", url: `/projects/${pid}/sources/${a.sid}/transcribe`, body: { model: "small" } });
    };
    const r = await call({ method: "POST", url: `/projects/${pid}/retention/destroy`, body: { assetIds: [a.assetId, b.assetId], confirm: true } });
    expect(r.status, r.body).toBe(200);
    expect(Object.keys(r.json).sort()).toEqual(["amendments", "certificate", "certificateFile", "original", "status"]);
    expect((r.json.original.assets as Array<{ assetId: string }>).map((x) => x.assetId).sort()).toEqual([a.assetId, b.assetId].sort());
    // Asked during the destruction: the file being destroyed (existing words of a file that is no longer there) ...
    expect(during.b).toMatchObject({ status: 409, json: { error: { code: "CONFLICT", message: "The file this would be made from is no longer there." } } });
    // ... and the recording whose transcription was just ended (it is pending until the destruction has returned).
    expect(during.a).toMatchObject({
      status: 409,
      json: { error: { code: "CONFLICT", message: "This recording is already being transcribed. Wait until that has finished, or cancel it, before starting another." } },
    });
    expect(worker.jobs).toHaveLength(1);
    expect(worker.jobs[0]!.cancelAsks).toBe(1);
    expect(await plainFiles()).toEqual([]);
    // The ended transcription: stopped, nothing saved (the service's existing words), also as its journal now records it.
    const job = await call({ url: `/projects/${pid}/sources/${a.sid}/transcription` });
    expect(job.status).toBe(200);
    expect(job.json.job).toMatchObject({ status: "cancelled", error: { code: "CANCELLED", message: "The transcription was stopped before it finished. Nothing was saved." } });
    await svc!.state.idle();
    expect(await plainFiles()).toEqual([]);
  });

  it("R891 3 (M-2): the ended transcription shows stopped, nothing saved AT ONCE, before the destruction has returned", async () => {
    const worker = await heldWorker();
    await start({ worker: provider(worker.endpoint), autoStartWorker: true });
    expect((await call({ method: "POST", url: "/libraries", body: { path: libRoot(), name: "Lib" } })).status).toBe(200);
    const pr = await call({ method: "POST", url: "/projects", body: { name: "Study", governanceYaml: GOV, encryption: { enabled: false } } });
    expect(pr.status, pr.body).toBe(200);
    const pid = pr.json.project.id as string;
    await until(() => !!svc!.state.session?.workerClient);
    await svc!.state.idle();
    const a = await source(pid, "a.mp3");
    const started = await call({ method: "POST", url: `/projects/${pid}/sources/${a.sid}/transcribe`, body: { model: "small" } });
    expect(started.status, started.body).toBe(202);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    let during: { status: number; json: any } | undefined;
    retentionSeams.betweenPlanAndChange = async () => {
      // The job has been ended (the worker confirmed its cancel); the destruction has not returned (its change is next).
      during = await call({ url: `/projects/${pid}/sources/${a.sid}/transcription` });
    };
    const r = await call({ method: "POST", url: `/projects/${pid}/retention/destroy`, body: { assetIds: [a.assetId], confirm: true } });
    expect(r.status, r.body).toBe(200);
    expect(worker.jobs[0]!.cancelAsks).toBe(1);
    expect(during?.status).toBe(200);
    expect(during?.json.job).toMatchObject({ status: "cancelled", error: { code: "CANCELLED", message: "The transcription was stopped before it finished. Nothing was saved." } });
  });
});
