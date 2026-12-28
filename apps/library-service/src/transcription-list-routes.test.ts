/**
 * Whole channels (Task 7; R668, R669, R672, R679, R684): the project's transcription list, run by the service one
 * transcription at a time, with Pause, Continue and Stop; "Transcribe everything without a transcript"; the project's
 * automatic transcription switch; the background settings (keeping the Mac awake); and `background.progress` events.
 *
 * The media worker is a stand-in over HTTP behind the real worker client: each transcription is held until the test
 * releases it (or ends at once with `instant`). Every wait is for an event or for the service's own resting state
 * (`state.idle()`), never a timer.
 */
import { writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { EventEmitter } from "node:events";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { Writable } from "node:stream";
import { PolicyDeniedError, WorkerClient, deviceDeps, markTranscriptionEntry, readTranscriptionList, type Deps, type WorkerToolsClient } from "@ao/library";
import { BACKGROUND_EVENT, transcriptionLines, type BackgroundProgressEvent, type CaptureEstimate, type TranscriptionListSummary } from "@ao/shared";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { FAKE_TOOLS_DIR, startToolWorker, type SubmittedJob, type ToolWorker } from "../../../packages/library/src/capture/testing.js";
import { appendJobRecords, readJobJournal, type JobRecord } from "../../../packages/library/src/job-journal.js";
import { projectDataKey } from "../../../packages/library/src/repo/repo.js";
import { createService, type LibraryService, type ServiceOptions, type WorkerProvider } from "./server.js";
import { ownTempPlace, type OwnTempPlace } from "../../../packages/library/src/working-copies-testing.js";

const TOKEN = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const auth = { authorization: `Bearer ${TOKEN}` };
const EXT = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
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
const NO_TRANSCRIPTION = `${GOV.replace("processing:\n  metadata_lookup: []\n", "processing:\n  metadata_lookup: []\n  transcription: []\n")}`;

let tmp: string;
let deps: Deps;
let svc: LibraryService | undefined;
let worker: StubWorker | undefined;
let logs = "";
let clock = new Date("2026-11-26T10:00:00.000Z");

// ---- the stand-in media worker ----

interface Run {
  id: string;
  type: string;
  output: string;
  params: Record<string, unknown>;
  released: boolean;
  cancelled: boolean;
  /** Ends failed with this worker error as soon as it is asked for. */
  fail?: { code: string; message: string; tool?: string };
}

interface StubWorker {
  runs: Run[];
  endpoint: { baseUrl: string; token: string };
  /** Every transcription ends at once. */
  instant: boolean;
  /** Every job posted from now on fails with this worker error. */
  failWith?: { code: string; message: string; tool?: string };
  /** Resolves when the n-th job (1-based) has been posted. */
  posted(n: number): Promise<Run>;
  close(): Promise<void>;
}

async function stubWorker(): Promise<StubWorker> {
  const runs: Run[] = [];
  /** FR-863: the jobs whose end this stand-in has answered. */
  const ended = new Set<string>();
  const waiting: Array<{ n: number; resolve: (r: Run) => void }> = [];
  const w: StubWorker = {
    runs,
    endpoint: { baseUrl: "", token: "stub-token" },
    instant: false,
    posted: (n) =>
      new Promise<Run>((resolve) => {
        if (runs.length >= n) resolve(runs[n - 1]!);
        else waiting.push({ n, resolve });
      }),
    close: async () => {},
  };
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const send = (status: number, body: unknown) => {
      const end = body as { id?: string; status?: string };
      if (status === 200 && end.id !== undefined && (end.status === "done" || end.status === "failed")) ended.add(end.id);
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.method === "POST" && req.url === "/jobs") {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { type: string; output: string; params: Record<string, unknown> };
      const run: Run = { id: `w${runs.length + 1}`, type: body.type, output: body.output, params: body.params, released: w.instant, cancelled: false, ...(w.failWith ? { fail: w.failWith } : {}) };
      runs.push(run);
      for (const x of waiting.splice(0)) {
        if (runs.length >= x.n) x.resolve(runs[x.n - 1]!);
        else waiting.push(x);
      }
      return send(202, { id: run.id });
    }
    const m = /^\/jobs\/([^/]+)(\/cancel)?$/.exec(req.url ?? "");
    const run = runs.find((r) => r.id === m?.[1]);
    if (!run) return send(404, { error: { code: "NOT_FOUND", message: "no" } });
    if (m![2]) {
      // FR-863: a cancel after the job's end was answered is the engine's acknowledgement of that answer, not a cancel of the work.
      if (ended.has(run.id)) {
        return send(202, { id: run.id, status: "cancelled" });
      }
      run.cancelled = true;
      return send(202, { id: run.id, status: "running" });
    }
    if (run.cancelled) return send(200, { id: run.id, status: "cancelled" });
    if (run.fail) return send(200, { id: run.id, status: "failed", error: run.fail });
    if (!run.released && !w.instant) return send(200, { id: run.id, status: "running", progress: 0 });
    await mkdir(run.output, { recursive: true });
    await writeFile(join(run.output, "segments.json"), JSON.stringify([{ start: 0, end: 2, text: "Welcome.", lang: "en", flags: [] }]));
    await writeFile(join(run.output, "transcript.vtt"), "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nWelcome.\n");
    return send(200, { id: run.id, status: "done", progress: 1, result: { output: run.output, meta: { model: run.params.model, detectedLanguages: ["en"], flaggedCount: 0 } } });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  w.endpoint.baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  w.close = () => new Promise<void>((r) => server.close(() => r()));
  return w;
}

function provider(w: { endpoint: { baseUrl: string; token: string } }, catalogue?: Array<{ id: string; installed: boolean }>): WorkerProvider {
  return {
    start: async () => ({
      clientFor: (repo, index) => new WorkerClient({ repo, worker: w.endpoint, pollMs: 5, ...(index ? { index } : {}) }),
      versions: async () => ({}),
      updateTools: async () => ({ ytDlp: { old: null, new: null, managed: false }, galleryDl: { version: null, pinned: true } }),
      ...(catalogue ? { tools: { catalogue: async () => ({ platform: "linux-x64", tools: catalogue }) } as unknown as WorkerToolsClient } : {}),
      stop: async () => {},
    }),
  };
}

// ---- the service ----

let serviceOpts: Partial<ServiceOptions> = {};
async function start(over: Partial<ServiceOptions> = {}): Promise<LibraryService> {
  serviceOpts = {
    token: TOKEN,
    deps,
    worker: worker ? provider(worker) : null,
    autoStartWorker: true,
    closeGraceMs: 2_000,
    now: () => clock,
    logStream: new Writable({ write: (c, _e, cb) => ((logs += c.toString()), cb()) }),
    pairing: { confirmPerMinute: 100 },
    ...over,
  };
  svc = await createService(serviceOpts as ServiceOptions);
  return svc;
}

/** A quit and a relaunch over the same library: the new service opens it and its media helper starts by itself. */
async function restart(): Promise<void> {
  await svc!.close();
  svc = await createService(serviceOpts as ServiceOptions);
  expect((await call({ method: "POST", url: "/libraries/open", body: { path: join(tmp, "Lib") } })).status).toBe(200);
}

async function call(r: { method?: "GET" | "POST" | "PUT"; url: string; body?: unknown; headers?: Record<string, string>; noAuth?: boolean }) {
  const res = await svc!.app.inject({
    method: r.method ?? "GET",
    url: r.url,
    headers: { ...(r.noAuth ? {} : auth), ...(r.body !== undefined ? { "content-type": "application/json" } : {}), ...r.headers },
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

async function openLibrary(): Promise<void> {
  expect((await call({ method: "POST", url: "/libraries", body: { path: join(tmp, "Lib"), name: "Lib" } })).status).toBe(200);
}

async function project(opts: { encrypted?: boolean; gov?: string } = {}): Promise<string> {
  const r = await call({ method: "POST", url: "/projects", body: { name: "Study", governanceYaml: opts.gov ?? GOV, encryption: opts.encrypted ? { enabled: true, passphrase: PASS } : { enabled: false } } });
  expect(r.status, r.body).toBe(200);
  return r.json.project.id as string;
}

/** A source with a recording; `duration` is the platform's length of it, in seconds. */
async function audioSource(pid: string, title: string, duration?: number): Promise<string> {
  const dir = join(tmp, "in");
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${title}.mp3`);
  await writeFile(file, Buffer.alloc(64, title.length));
  const sf = await svc!.state.session!.repo.createSource(
    pid,
    { projectIds: [pid], type: "audio", title: { variants: [{ lang: "en", kind: "original", value: title }] }, creators: [], identifiers: {}, caseAttributes: {}, availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [] },
    [{ path: file, role: "original", handling: "copy" }],
    {
      provenance: {
        captureMethod: "manual_upload", capturedAt: clock.toISOString(), tool: { name: "t", version: "1" }, fileHashes: {}, legal: { status: "public" }, identifiable: false,
        ...(duration !== undefined ? { platformSnapshot: { id: title, duration } } : {}),
      },
    },
  );
  return sf.source.id;
}

const list = async (pid: string): Promise<TranscriptionListSummary> => {
  const r = await call({ url: `/projects/${pid}/transcription-list` });
  expect(r.status, r.body).toBe(200);
  return r.json.list;
};
const listAct = (pid: string, what: "pause" | "continue" | "stop") => call({ method: "POST", url: `/projects/${pid}/transcription-list/${what}` });
const transcribeAll = (pid: string, body: unknown = {}) => call({ method: "POST", url: `/projects/${pid}/transcription-list`, body });
const transcripts = async (pid: string, sid: string) => ((await call({ url: `/projects/${pid}/sources/${sid}/transcripts` })).json as { versions: unknown[] }).versions.length;

/** Every event published from now on. */
function collect(): Array<{ type: string; data: any }> {
  const events: Array<{ type: string; data: any }> = [];
  const off = svc!.state.events.subscribe((e) => events.push(e));
  onTestFinished(() => off?.());
  return events;
}

/** Resolves with the first `background.progress` list of the project (from now on) that `pred` accepts. */
function listEvent(pid: string, pred: (l: TranscriptionListSummary) => boolean): Promise<TranscriptionListSummary> {
  return new Promise((resolve) => {
    const off = svc!.state.events.subscribe((e) => {
      if (e.type !== BACKGROUND_EVENT) return;
      const d = e.data as unknown as BackgroundProgressEvent;
      if (d.projectId === pid && d.transcriptions && pred(d.transcriptions)) {
        off?.();
        resolve(d.transcriptions);
      }
    });
    onTestFinished(() => off?.());
  });
}

/** The test's own temporary place: its helper jobs' working copies lie there (decision 38 b). */
let temp: OwnTempPlace;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-transcription-list-"));
  temp = ownTempPlace(tmp);
  deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
  logs = "";
  clock = new Date("2026-11-26T10:00:00.000Z");
});
afterEach(async () => {
  vi.restoreAllMocks();
  if (worker) worker.instant = true; // a held run ends, so the close need not wait out its grace period
  await svc?.close();
  svc = undefined;
  await worker?.close();
  worker = undefined;
  temp.restore();
  await rm(tmp, { recursive: true, force: true });
});

describe("transcribe everything without a transcript", () => {
  it("transcribe everything says how many and how many hours, then puts them on the list", async () => {
    worker = await stubWorker();
    await start();
    await openLibrary();
    const pid = await project();
    const a = await audioSource(pid, "Alpha", 600);
    const b = await audioSource(pid, "Beta", 1200);
    const c = await audioSource(pid, "Gamma");
    expect((await call({ url: `/projects/${pid}/untranscribed` })).json).toEqual({ count: 3, soundSeconds: 1800, unknownLengths: 1 });

    const events = collect();
    const r = await transcribeAll(pid, { model: "small" });
    expect(r.status, r.body).toBe(200);
    expect(r.json.added).toBe(3);
    expect(r.json.list).toMatchObject({ projectId: pid, state: "running", total: 3, done: 0, failed: 0 });
    // Published before the answer (R679): a screen that showed nothing learns of the list from its stream.
    expect(events.some((e) => e.type === BACKGROUND_EVENT && e.data.projectId === pid && e.data.transcriptions?.total === 3)).toBe(true);
    // On the list now: not counted again, not added again.
    expect((await call({ url: `/projects/${pid}/untranscribed` })).json).toEqual({ count: 0, soundSeconds: 0, unknownLengths: 0 });

    const finished = listEvent(pid, (l) => l.state === "idle" && l.done === 3);
    worker.instant = true;
    for (const run of worker.runs) run.released = true;
    expect(await finished).toMatchObject({ total: 3, done: 3, failed: 0 });
    await svc!.state.idle();
    expect(transcriptionLines(await list(pid)).title).toBe("Transcriptions finished: all 3 done.");
    expect(worker.runs.map((x) => x.params.model)).toEqual(["small", "small", "small"]);
    for (const sid of [a, b, c]) expect(await transcripts(pid, sid)).toBe(2);
    // Nothing is left without a transcript.
    expect((await transcribeAll(pid)).json).toMatchObject({ added: 0 });
  });

  it("transcribe everything is refused by the project's rules (403) and for a speech model that is not installed (409)", async () => {
    worker = await stubWorker();
    await start({ worker: provider(worker, [{ id: "speech-small", installed: false }, { id: "speech-medium", installed: true }]) });
    await openLibrary();
    const denied = await project({ gov: NO_TRANSCRIPTION });
    await audioSource(denied, "Alpha", 60);
    const r = await transcribeAll(denied);
    expect(r.status, r.body).toBe(403);
    expect(r.json.error.code).toBe("POLICY_DENIED");
    expect((await list(denied)).total).toBe(0);

    const pid = await project();
    await audioSource(pid, "Beta", 60);
    const m = await transcribeAll(pid, { model: "small" });
    expect(m.status, m.body).toBe(409);
    expect(m.json.error).toMatchObject({ code: "TOOL_NOT_INSTALLED", reason: "speech-small" });
    expect((await list(pid)).total).toBe(0);
    expect((await transcribeAll(pid, { model: "enormous" })).status).toBe(400);
    expect(worker.runs).toHaveLength(0);
  });
});

describe("the transcription list", () => {
  it("the list transcribes one at a time in order and carries on by itself after a restart", async () => {
    worker = await stubWorker();
    await start();
    await openLibrary();
    const pid = await project();
    const ids = [await audioSource(pid, "One", 60), await audioSource(pid, "Two", 60), await audioSource(pid, "Three", 60)];
    expect((await transcribeAll(pid)).json.added).toBe(3);
    const first = await worker.posted(1);
    expect(worker.runs).toHaveLength(1);
    expect((await list(pid)).current).toMatchObject({ sourceId: ids[0], title: "One" });
    const second = worker.posted(2);
    first.released = true;
    await second;
    expect(worker.runs).toHaveLength(2);
    expect(await list(pid)).toMatchObject({ state: "running", total: 3, done: 1, current: { sourceId: ids[1], title: "Two" } });

    // A quit while the second is transcribed: after the relaunch it runs again, then the third, by themselves.
    await restart();
    const done = listEvent(pid, (l) => l.state === "idle" && l.done === 3);
    await worker.posted(3); // the second, run again after the relaunch
    expect((await list(pid)).current).toMatchObject({ sourceId: ids[1] });
    worker.instant = true;
    expect(await done).toMatchObject({ total: 3, done: 3, failed: 0 });
    await svc!.state.idle();
    expect(worker.runs).toHaveLength(4);
    for (const sid of ids) expect(await transcripts(pid, sid)).toBe(2);
  });

  it("pause lets the transcription in hand finish and stays paused across a restart", async () => {
    worker = await stubWorker();
    await start();
    await openLibrary();
    const pid = await project();
    const one = await audioSource(pid, "One", 60);
    await audioSource(pid, "Two", 60);
    await transcribeAll(pid);
    const first = await worker.posted(1);
    const p = await listAct(pid, "pause");
    expect(p.status, p.body).toBe(200);
    expect(p.json.list).toMatchObject({ state: "paused", total: 2, done: 0 });
    const ended = listEvent(pid, (l) => l.done === 1);
    // Anything started after the pause would end at once: a loop that ignored the pause fails below, not by the time
    // limit (R692 F).
    worker.instant = true;
    first.released = true;
    expect(await ended).toMatchObject({ state: "paused", done: 1, total: 2 });
    await svc!.state.idle();
    expect(worker.runs).toHaveLength(1);
    expect(await transcripts(pid, one)).toBe(2);
    expect(transcriptionLines(await list(pid)).title).toBe("Transcriptions paused: 1 of 2 done.");
    await restart();
    await svc!.state.idle();
    expect(worker.runs).toHaveLength(1);
    expect(await list(pid)).toMatchObject({ state: "paused", done: 1, total: 2 });
  });

  it("continue starts again", async () => {
    worker = await stubWorker();
    worker.instant = true;
    await start();
    await openLibrary();
    const pid = await project();
    await audioSource(pid, "One", 60);
    await audioSource(pid, "Two", 60);
    expect((await listAct(pid, "pause")).status).toBe(200);
    await transcribeAll(pid);
    await svc!.state.idle();
    expect(worker.runs).toHaveLength(0);
    expect(await list(pid)).toMatchObject({ state: "paused", total: 2, done: 0 });
    const done = listEvent(pid, (l) => l.state === "idle" && l.done === 2);
    const c = await listAct(pid, "continue");
    expect(c.status, c.body).toBe(200);
    expect(c.json.list).toMatchObject({ state: "running", total: 2 });
    expect(await done).toMatchObject({ total: 2, done: 2, failed: 0 });
    await svc!.state.idle();
    expect(worker.runs).toHaveLength(2);
  });

  it("stop empties the list and cancels the transcription in hand; the sources stay without transcripts", async () => {
    worker = await stubWorker();
    await start();
    await openLibrary();
    const pid = await project();
    const ids = [await audioSource(pid, "One", 60), await audioSource(pid, "Two", 60)];
    await transcribeAll(pid);
    const first = await worker.posted(1);
    const events = collect();
    const s = await listAct(pid, "stop");
    expect(s.status, s.body).toBe(200);
    expect(s.json.list).toMatchObject({ state: "idle", total: 0, done: 0, failed: 0 });
    expect(transcriptionLines(s.json.list)).toEqual({});
    expect(events.some((e) => e.type === BACKGROUND_EVENT && e.data.projectId === pid && e.data.transcriptions?.total === 0)).toBe(true);
    await svc!.state.idle();
    expect(first.cancelled).toBe(true);
    expect(worker.runs).toHaveLength(1);
    for (const sid of ids) expect(await transcripts(pid, sid)).toBe(0);
    expect((await call({ url: `/projects/${pid}/untranscribed` })).json.count).toBe(2);
    expect(await list(pid)).toMatchObject({ state: "idle", total: 0 });
    // A stop of an idle list is allowed and does only that (R679).
    const again = await listAct(pid, "stop");
    expect(again.status).toBe(200);
    expect(again.json.list).toMatchObject({ state: "idle", total: 0 });
  });

  it("a Stop that falls between starting a job and marking its entry leaves no job running and no entry on the list", async () => {
    worker = await stubWorker();
    await start();
    await openLibrary();
    const pid = await project();
    const sid = await audioSource(pid, "One", 60);
    const t = svc!.state.transcriptions;
    const st = svc!.state;
    const real = t.start.bind(t);
    const cancel = vi.spyOn(t, "cancel");
    let stopped: Promise<unknown> | undefined;
    let loopEnded!: () => void;
    const ended = new Promise<void>((r) => (loopEnded = r));
    vi.spyOn(t, "start").mockImplementation(async (...args) => {
      const job = await real(...args);
      await worker!.posted(1);
      stopped = listAct(pid, "stop"); // answered before the loop marks the entry running
      await stopped;
      // The loop's end is told (its `finally` updates keeping awake once it has left the runner): the wait is bounded
      // by it, so a loop that forgets to cancel fails by the assertion below, not by the time limit (R692 F).
      const realUpdate = st.updateKeepAwake.bind(st);
      vi.spyOn(st, "updateKeepAwake").mockImplementation(() => {
        realUpdate();
        if (st.transcriptionList.memory().length === 0) loopEnded();
      });
      return job;
    });
    await transcribeAll(pid);
    await ended;
    expect(cancel).toHaveBeenCalledTimes(1); // the loop cancelled the job it had just started
    await svc!.state.idle();
    expect(((await stopped) as { status: number }).status).toBe(200);
    expect(worker.runs).toHaveLength(1);
    expect(worker.runs[0]!.cancelled).toBe(true);
    const job = (await call({ url: `/projects/${pid}/sources/${sid}/transcription` })).json.job;
    expect(job.status).toBe("cancelled");
    expect(await list(pid)).toMatchObject({ state: "idle", total: 0, done: 0, failed: 0 });
    expect(svc!.state.transcriptionList.active()).toBe(false);
  });

  it("a source deleted before its turn is skipped and the list goes on", async () => {
    worker = await stubWorker();
    await start();
    await openLibrary();
    const pid = await project();
    const one = await audioSource(pid, "One", 60);
    const two = await audioSource(pid, "Two", 60);
    const three = await audioSource(pid, "Three", 60);
    await transcribeAll(pid);
    const first = await worker.posted(1);
    await svc!.state.session!.repo.deleteSource(pid, two);
    worker.instant = true;
    first.released = true;
    await svc!.state.idle(); // the loop is registered work: a loop that stops at the gone source fails below (R692 F)
    expect(await list(pid)).toMatchObject({ state: "idle", total: 2, done: 2, failed: 0 });
    expect(transcriptionLines(await list(pid)).title).toBe("Transcriptions finished: all 2 done.");
    expect(worker.runs).toHaveLength(2);
    expect(await transcripts(pid, one)).toBe(2);
    expect(await transcripts(pid, three)).toBe(2);
  });

  it("a lock stops the list at once and nothing more is transcribed; the unlock lets it carry on", async () => {
    worker = await stubWorker();
    await start();
    await openLibrary();
    const pid = await project({ encrypted: true });
    const one = await audioSource(pid, "Secret interview one", 60);
    const two = await audioSource(pid, "Secret interview two", 60);
    await transcribeAll(pid);
    const first = await worker.posted(1);
    expect(svc!.state.transcriptionList.memory()).toEqual([{ projectId: pid }]);
    const events = collect();
    expect((await call({ method: "POST", url: `/projects/${pid}/lock` })).status).toBe(200);
    // Nothing of the locked project's list stays in the runner (R30, R50).
    expect(svc!.state.transcriptionList.memory()).toEqual([]);
    expect(svc!.state.transcriptionList.active()).toBe(false);
    first.released = true; // its store step finds the key gone: cancelled as locked, to run again at the unlock (R142)
    await svc!.state.idle();
    // Nor in the transcriptions: no live job, no waiter, no held source (R692 M4).
    expect(svc!.state.transcriptions.memory()).toEqual({ live: [], waiters: [], sources: [] });
    expect(worker.runs).toHaveLength(1);
    expect((await call({ url: `/projects/${pid}/transcription-list` })).status).toBe(423);
    expect(JSON.stringify(events)).not.toMatch(/Secret interview/);
    expect(events.some((e) => e.type === BACKGROUND_EVENT)).toBe(false);

    const done = listEvent(pid, (l) => l.state === "idle" && l.done === 2);
    worker.instant = true;
    expect((await call({ method: "POST", url: `/projects/${pid}/unlock`, body: { secret: PASS } })).status).toBe(200);
    expect(await done).toMatchObject({ total: 2, done: 2, failed: 0 });
    await svc!.state.idle();
    expect(worker.runs).toHaveLength(3); // the first run again, then the second
    expect(await transcripts(pid, one)).toBe(2);
    expect(await transcripts(pid, two)).toBe(2);
  });

  it("a speech model not installed pauses the list and says why; Continue tries again; also for the rerun after a restart (R692)", async () => {
    worker = await stubWorker();
    await start();
    await openLibrary();
    const pid = await project();
    const one = await audioSource(pid, "One", 60);
    const two = await audioSource(pid, "Two", 60);
    worker.failWith = { code: "TOOL_NOT_INSTALLED", message: "not installed", tool: "speech-medium" };
    const events = collect();
    await transcribeAll(pid);
    await worker.posted(1);
    await svc!.state.idle();
    const published = events.filter((e) => e.type === BACKGROUND_EVENT && e.data.projectId === pid && e.data.transcriptions).at(-1);
    expect(published?.data.transcriptions).toMatchObject({ state: "paused", tool: "speech-medium", total: 2, done: 0, failed: 0 });
    expect(svc!.state.transcriptionList.active()).toBe(false);
    expect(worker.runs).toHaveLength(1); // nothing else was tried
    const shown = await list(pid);
    expect(shown).toMatchObject({ state: "paused", tool: "speech-medium", total: 2, done: 0, failed: 0 });
    expect(transcriptionLines(shown).why).toBe("Paused: the speech model “medium” is not installed. Install it from the Optional tools screen, then press Continue.");
    // The entry waits again, not failed: both are still to do.
    const rows = await import("@ao/library").then((m) => m.readTranscriptionList(svc!.state.session!.repo, pid));
    expect(rows.pending.map((e) => [e.entry.sourceId, e.status, e.entry.jobId])).toEqual([[one, "queued", undefined], [two, "queued", undefined]]);

    // Continue clears it and tries again; a quit while it runs, and the rerun after the relaunch finds it missing again.
    delete worker.failWith;
    const c = await listAct(pid, "continue");
    expect(c.status, c.body).toBe(200);
    expect(c.json.list.tool).toBeUndefined();
    await worker.posted(2);
    worker.failWith = { code: "TOOL_NOT_INSTALLED", message: "not installed", tool: "speech-medium" };
    await restart();
    const again = await listEvent(pid, (l) => l.state === "paused");
    expect(again).toMatchObject({ tool: "speech-medium", total: 2, done: 0, failed: 0 });
    await svc!.state.idle();
    expect(worker.runs).toHaveLength(3);

    delete worker.failWith;
    worker.instant = true;
    const done = listEvent(pid, (l) => l.state === "idle" && l.done === 2);
    expect((await listAct(pid, "continue")).status).toBe(200);
    expect(await done).toMatchObject({ total: 2, done: 2, failed: 0 });
    await svc!.state.idle();
    expect((await list(pid)).tool).toBeUndefined();
    for (const sid of [one, two]) expect(await transcripts(pid, sid)).toBe(2);
  });

  it("a loop that fails is tried once more after 30 seconds, then pauses the list and says so (R692)", async () => {
    worker = await stubWorker();
    worker.instant = true;
    const timers: Array<{ fire: () => void; ms: number }> = [];
    let scheduled!: () => void;
    let onSchedule = new Promise<void>((r) => (scheduled = r));
    await start({
      transcriptionListTimer: (fire, ms) => {
        timers.push({ fire, ms });
        scheduled();
        return () => {};
      },
    });
    await openLibrary();
    const pid = await project();
    await audioSource(pid, "One", 60);
    await audioSource(pid, "Two", 60);
    const t = svc!.state.transcriptions;
    const real = t.start.bind(t);
    const spy = vi.spyOn(t, "start").mockRejectedValue(new Error("the journal could not be written"));
    await transcribeAll(pid);
    await svc!.state.idle();
    // Logged, and one retry asked for in 30 seconds; the list is not paused yet.
    expect(logs).toContain("transcription-list failed");
    expect(timers.map((x) => x.ms)).toEqual([30_000]);
    expect(svc!.state.transcriptionList.active()).toBe(false);
    expect((await list(pid)).state).toBe("running");
    // The retry fails too: the list is paused, saying that something went wrong.
    const events = collect();
    timers[0]!.fire();
    await svc!.state.idle();
    expect(spy).toHaveBeenCalledTimes(2);
    expect(timers).toHaveLength(1); // no second retry
    const shown = await list(pid);
    expect(shown).toMatchObject({ state: "paused", stalled: true, total: 2, done: 0 });
    expect(transcriptionLines(shown).why).toBe("Paused: something went wrong while transcribing. Press Continue to try again.");
    expect(events.some((e) => e.type === BACKGROUND_EVENT && e.data.transcriptions?.stalled === true)).toBe(true);

    // Continue clears it; a failure that the retry gets past carries on by itself.
    spy.mockImplementation(real);
    spy.mockRejectedValueOnce(new Error("once more"));
    onSchedule = new Promise<void>((r) => (scheduled = r));
    const c = await listAct(pid, "continue");
    expect(c.json.list.stalled).toBeUndefined();
    await onSchedule;
    await svc!.state.idle();
    expect(timers.map((x) => x.ms)).toEqual([30_000, 30_000]);
    const done = listEvent(pid, (l) => l.state === "idle" && l.done === 2);
    timers[1]!.fire();
    expect(await done).toMatchObject({ total: 2, done: 2, failed: 0 });
    await svc!.state.idle();
    expect((await list(pid)).stalled).toBeUndefined();
  });

  it("a Stop that empties the list as its retry fails leaves it as the Stop left it, not paused (R693)", async () => {
    worker = await stubWorker();
    const timers: Array<() => void> = [];
    await start({ transcriptionListTimer: (fire) => (timers.push(fire), () => {}) });
    await openLibrary();
    const pid = await project();
    await audioSource(pid, "One", 60);
    const t = svc!.state.transcriptions;
    let n = 0;
    vi.spyOn(t, "start").mockImplementation(async () => {
      if (++n === 2) expect((await listAct(pid, "stop")).status).toBe(200); // the Stop lands just before the second failure
      throw new Error("the journal could not be written");
    });
    await transcribeAll(pid);
    await svc!.state.idle();
    expect(timers).toHaveLength(1);
    timers[0]!();
    await svc!.state.idle();
    expect(n).toBe(2);
    const shown = await list(pid);
    expect(shown).toMatchObject({ state: "idle", total: 0, done: 0, failed: 0 });
    expect(shown.stalled).toBeUndefined();
    const rows = await readTranscriptionList(svc!.state.session!.repo, pid);
    expect(rows).toEqual({ state: "running", total: 0, done: 0, failed: 0, pending: [] });
  });

  it("a transcription started by hand at the very moment the list reaches its source is followed, then the list goes on (R692)", async () => {
    worker = await stubWorker();
    await start();
    await openLibrary();
    const pid = await project();
    const one = await audioSource(pid, "One", 60);
    const two = await audioSource(pid, "Two", 60);
    const t = svc!.state.transcriptions;
    const s = svc!.state.session!;
    // The hand start has taken the source and not yet made its job.
    const byHand = t.reserve(pid, one);
    let clashed!: () => void;
    const clash = new Promise<void>((r) => (clashed = r));
    const realReserve = t.reserve.bind(t);
    vi.spyOn(t, "reserve").mockImplementation((...args) => {
      try {
        return realReserve(...args);
      } catch (err) {
        clashed();
        throw err;
      }
    });
    await transcribeAll(pid);
    await clash;
    const client = await svc!.state.workerClient();
    const hand = await t.start(s, client, pid, one, { model: "medium" }, byHand.token);
    byHand.release();
    const run = await worker.posted(1);
    worker.instant = true;
    run.released = true;
    await svc!.state.idle();
    // The list followed the hand-started job (no second transcription of One), then did Two.
    expect(worker.runs).toHaveLength(2);
    expect(await list(pid)).toMatchObject({ state: "idle", total: 2, done: 2, failed: 0 });
    expect((await call({ url: `/projects/${pid}/sources/${one}/transcription` })).json.job).toMatchObject({ jobId: hand.jobId, status: "done" });
    for (const sid of [one, two]) expect(await transcripts(pid, sid)).toBe(2);
  });

  it("a lock landing while a job is being started leaves no live job and no waiter of that project (R692, R693)", async () => {
    worker = await stubWorker();
    await start();
    await openLibrary();
    const pid = await project({ encrypted: true });
    const one = await audioSource(pid, "Secret one", 60);
    expect((await listAct(pid, "pause")).status).toBe(200);
    await transcribeAll(pid);
    await svc!.state.idle();
    const repo = svc!.state.session!.repo;
    const realGet = repo.getSource.bind(repo);
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    onTestFinished(() => open());
    let reached!: () => void;
    const atGate = new Promise<void>((r) => (reached = r));
    // The transcription's own read of its source (inside Transcriptions.start): the lock lands right after it.
    vi.spyOn(repo, "getSource").mockImplementation(async (...args) => {
      const sf = await realGet(...args);
      if (args[1] === one) {
        reached();
        await gate;
      }
      return sf;
    });
    expect((await listAct(pid, "continue")).status).toBe(200);
    await atGate;
    expect((await call({ method: "POST", url: `/projects/${pid}/lock` })).status).toBe(200);
    open();
    await svc!.state.idle();
    expect(worker.runs).toHaveLength(0);
    expect(svc!.state.transcriptionList.memory()).toEqual([]);
    expect(svc!.state.transcriptions.memory()).toEqual({ live: [], waiters: [], sources: [] });
  });

  it("the speed is measured from what this Mac did and the time left follows; before the first, none is given", async () => {
    worker = await stubWorker();
    await start();
    await openLibrary();
    const pid = await project();
    await audioSource(pid, "One", 120);
    await audioSource(pid, "Two", 300);
    await audioSource(pid, "Three");
    await transcribeAll(pid);
    const first = await worker.posted(1);
    const before = await list(pid);
    expect(before).toMatchObject({ soundSecondsLeft: 420, unknownLeft: 1 });
    expect(before.soundPerSecond).toBeUndefined();
    expect(transcriptionLines(before).time).toBe("measuring…");
    // The first took a minute for two minutes of sound.
    const next = listEvent(pid, (l) => l.done === 1);
    clock = new Date(clock.getTime() + 60_000);
    first.released = true;
    const after = await next;
    expect(after).toMatchObject({ soundPerSecond: 2, soundSecondsLeft: 300, unknownLeft: 1 });
    expect(transcriptionLines(after).time).toBe("about 3 minutes left at this Mac's speed (2 minutes of sound per minute), not counting 1 recording of unknown length");

    // The estimate before a capture gives the measured speed of its speech model.
    vi.spyOn(svc!.state.downloads, "estimate").mockResolvedValue({
      kind: "profile", platform: "tiktok", title: "T", count: 1, alreadyInProject: 0, soundSeconds: 60, unknownLengths: 0, listComplete: true,
      freeBytes: null, diskName: null, videoToolsInstalled: null, speechModel: "medium", metadataOnly: false,
    } satisfies CaptureEstimate);
    const e = await call({ method: "POST", url: `/projects/${pid}/capture-estimate`, body: { url: "https://www.tiktok.com/@fake.dancer" } });
    expect(e.status, e.body).toBe(200);
    expect(e.json.measuredSpeed).toBe(2);
    vi.mocked(svc!.state.downloads.estimate).mockResolvedValue({ ...(e.json as CaptureEstimate), measuredSpeed: undefined, speechModel: "small" } as CaptureEstimate);
    const unmeasured = await call({ method: "POST", url: `/projects/${pid}/capture-estimate`, body: { url: "https://www.tiktok.com/@fake.dancer" } });
    expect(unmeasured.json.measuredSpeed).toBeUndefined();
  });
});

/** The entry records of the project's list, by source id (how each ended, with its error code). */
async function entries(pid: string): Promise<Map<string, { status: string; error?: string }>> {
  const s = svc!.state.session!;
  const recs = (await readJobJournal(s.lib.root, s.repo.getProject(pid).folder, pid, projectDataKey(s.repo, pid))).records;
  const out = new Map<string, { status: string; error?: string }>();
  for (const r of recs.values()) if (r.kind === "transcription.entry" && r.entry) out.set(r.entry.sourceId, { status: r.status, ...(r.error ? { error: r.error } : {}) });
  return out;
}

describe("how an entry ends (R692 F)", () => {
  it("the project's rules refusing transcription in the middle of the list fail that entry and pause the list", async () => {
    worker = await stubWorker();
    worker.instant = true;
    await start();
    await openLibrary();
    const pid = await project();
    const ids = [await audioSource(pid, "One", 60), await audioSource(pid, "Two", 60), await audioSource(pid, "Three", 60)];
    const t = svc!.state.transcriptions;
    const real = t.start.bind(t);
    let n = 0;
    vi.spyOn(t, "start").mockImplementation(async (...args) => {
      if (++n === 2) throw new PolicyDeniedError("transcription is not allowed by this project's rules", { action: "process", process: { op: "transcription", provider: "local" } } as never);
      return real(...args);
    });
    await transcribeAll(pid);
    await svc!.state.idle();
    expect(await list(pid)).toMatchObject({ state: "paused", total: 3, done: 1, failed: 1 });
    const e = await entries(pid);
    expect([ids.map((id) => e.get(id))]).toEqual([[{ status: "done" }, { status: "failed", error: "POLICY_DENIED" }, { status: "queued" }]]);
    expect(worker.runs).toHaveLength(1);
    expect(svc!.state.transcriptionList.active()).toBe(false);
  });

  it("a failed job fails its entry with its code, and a job ended UNRECOVERABLE gives TRANSCRIPTION_UNRECOVERABLE", async () => {
    worker = await stubWorker();
    await start();
    await openLibrary();
    const pid = await project();
    const one = await audioSource(pid, "One", 60);
    const two = await audioSource(pid, "Two", 60);
    const three = await audioSource(pid, "Three", 60);
    const s = svc!.state.session!;
    // Three is on the list already, its job recorded before (an older run) as ended UNRECOVERABLE.
    expect((await import("@ao/library").then((m) => m.addToTranscriptionList(s.repo, pid, [{ sourceId: three }]))).added).toBe(1);
    const [head] = (await readTranscriptionList(s.repo, pid)).pending;
    const at = clock.toISOString();
    await appendJobRecords(s.lib.root, s.repo.getProject(pid).folder, projectDataKey(s.repo, pid), [
      { v: 1, id: "old-job", projectId: pid, kind: "audio.transcribe", status: "failed", error: "UNRECOVERABLE", createdAt: at, updatedAt: at, about: { sourceId: three, model: "medium" } },
    ]);
    await markTranscriptionEntry(s.repo, pid, head!.entryId, { status: "running", jobId: "old-job" });
    worker.failWith = { code: "AUDIO_UNREADABLE", message: "the recording could not be read" };
    await transcribeAll(pid);
    await svc!.state.idle();
    expect(await list(pid)).toMatchObject({ state: "idle", total: 3, done: 0, failed: 3 });
    const e = await entries(pid);
    expect([three, one, two].map((id) => e.get(id))).toEqual([
      { status: "failed", error: "TRANSCRIPTION_UNRECOVERABLE" },
      { status: "failed", error: "AUDIO_UNREADABLE" },
      { status: "failed", error: "AUDIO_UNREADABLE" },
    ]);
    expect(worker.runs).toHaveLength(2);
  });

  it("a read-only library refuses each of the four routes that change the list (R684)", async () => {
    await start();
    await openLibrary();
    const pid = await project();
    await audioSource(pid, "One", 60);
    await svc!.close();
    const metaPath = join(tmp, "Lib", "library.json");
    await writeFile(metaPath, JSON.stringify({ ...JSON.parse(await readFile(metaPath, "utf8")), formatVersion: 99 }));
    svc = await createService(serviceOpts as ServiceOptions);
    expect((await call({ method: "POST", url: "/libraries/open", body: { path: join(tmp, "Lib") } })).json).toMatchObject({ mode: "read-only" });
    expect((await call({ url: `/projects/${pid}/transcription-list` })).status).toBe(200); // reading still works
    for (const r of [
      { method: "POST" as const, url: `/projects/${pid}/transcription-list/pause` },
      { method: "POST" as const, url: `/projects/${pid}/transcription-list/continue` },
      { method: "POST" as const, url: `/projects/${pid}/transcription-list/stop` },
      { method: "POST" as const, url: `/projects/${pid}/transcription-list`, body: {} },
    ]) {
      const res = await call(r);
      expect(res.status, r.url).toBe(409);
      expect(res.json.error).toMatchObject({ code: "READ_ONLY", message: "This library is open read-only, so nothing can be changed." });
    }
  });
});

describe("the list and keeping awake", () => {
  it("a loop waiting on a job that nothing runs does not keep the Mac awake (R692)", async () => {
    const spawned: Array<{ killed: boolean }> = [];
    const fakeSpawn = (() => {
      const c = Object.assign(new EventEmitter(), { killed: false, unref: () => {}, kill: () => ((c.killed = true), true) });
      spawned.push(c);
      return c;
    }) as never;
    await start({ worker: null, keepAwake: { platform: "darwin", spawn: fakeSpawn, pid: 1 } });
    await openLibrary();
    const pid = await project();
    const sid = await audioSource(pid, "One", 60);
    // A transcription of the source pending in the journal from before (the media helper is gone: nothing reruns it).
    const s = svc!.state.session!;
    const at = clock.toISOString();
    const rec: JobRecord = { v: 1, id: "pending-job", projectId: pid, kind: "audio.transcribe", status: "queued", createdAt: at, updatedAt: at, about: { sourceId: sid, model: "medium" } };
    await appendJobRecords(s.lib.root, s.repo.getProject(pid).folder, projectDataKey(s.repo, pid), [rec]);
    const { addToTranscriptionList } = await import("@ao/library");
    await addToTranscriptionList(s.repo, pid, [{ sourceId: sid }]);
    const t = svc!.state.transcriptions;
    const realWhenEnded = t.whenEnded.bind(t);
    let waits!: () => void;
    const waiting = new Promise<void>((r) => (waits = r));
    vi.spyOn(t, "whenEnded").mockImplementation((...args) => {
      const p = realWhenEnded(...args);
      waits();
      return p;
    });
    svc!.state.transcriptionList.kick(s, pid);
    await waiting; // the loop follows the pending job and waits on it
    expect((await list(pid)).current?.sourceId).toBe(sid);
    expect(svc!.state.transcriptionList.memory()).toEqual([{ projectId: pid }]);
    expect(svc!.state.transcriptionList.active()).toBe(false);
    expect(spawned.filter((c) => !c.killed)).toHaveLength(0);
  });
});

describe("the list and a move", () => {
  it("no loop starts while a move of the library is in progress; it is started when the move has ended (R692)", async () => {
    worker = await stubWorker();
    worker.instant = true;
    let during: { active: boolean; runs: number } | undefined;
    let pid = "";
    await start({
      beforeMovePlan: async () => {
        // As a download run storing a video, or an unlock, in the move's window.
        const s = svc!.state.session!;
        const { addToTranscriptionList } = await import("@ao/library");
        await addToTranscriptionList(s.repo, pid, [{ sourceId: s.repo.listSourceIds(pid)[0]! }]);
        svc!.state.transcriptionList.kick(s, pid);
        during = { active: svc!.state.transcriptionList.active(), runs: worker!.runs.length };
      },
    });
    await openLibrary();
    pid = await project();
    const one = await audioSource(pid, "One", 60);
    const dest = join(tmp, "Taken");
    await mkdir(dest, { recursive: true });
    await writeFile(join(dest, "something.txt"), "not empty");
    const done = listEvent(pid, (l) => l.state === "idle" && l.done === 1);
    const moved = await call({ method: "POST", url: "/libraries/move", body: { dest } });
    expect(moved.body).toMatch(/error/); // refused at its plan: the folder is not empty
    expect(during).toEqual({ active: false, runs: 0 });
    expect(await done).toMatchObject({ total: 1, done: 1 });
    await svc!.state.idle();
    expect(await transcripts(pid, one)).toBe(2);
  });
});

describe("a run with transcribe", () => {
  const savedEnv = { PATH: process.env.PATH, FAKE_PROFILE_FILE: process.env.FAKE_PROFILE_FILE };
  afterEach(() => {
    process.env.PATH = savedEnv.PATH;
    if (savedEnv.FAKE_PROFILE_FILE === undefined) delete process.env.FAKE_PROFILE_FILE;
    else process.env.FAKE_PROFILE_FILE = savedEnv.FAKE_PROFILE_FILE;
  });

  it("a run with transcribe feeds the list as each video is stored", async () => {
    const id = (n: number) => `71000000000000000${String(n).padStart(2, "0")}`;
    const profileFile = join(tmp, "profile.json");
    writeFileSync(
      profileFile,
      JSON.stringify({
        platform: "tiktok", handle: "fake.dancer", displayName: "Fake Dancer", bio: "Synthetic test profile.", links: [], avatar: "https://p16.example/avatar.jpeg", followers: 1, following: 1,
        items: [3, 2, 1].map((n) => ({ id: id(n), caption: `Dance number ${n}`, timestamp: 1767312000 + n * 86400 })),
      }),
    );
    process.env.PATH = `${FAKE_TOOLS_DIR}${delimiter}${savedEnv.PATH ?? ""}`;
    process.env.FAKE_PROFILE_FILE = profileFile;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    onTestFinished(() => release());
    let reach!: () => void;
    const reached = new Promise<void>((r) => (reach = r));
    const tw: ToolWorker = await startToolWorker({
      beforeCapture: async (job: SubmittedJob) => {
        if (job.input.includes(`/video/${id(1)}`)) {
          reach();
          await gate;
        }
      },
    });
    onTestFinished(() => tw.close());
    await start({ worker: provider({ endpoint: { baseUrl: tw.baseUrl, token: tw.token } }), downloadSleep: async () => {}, downloadFreeBytes: async () => null });
    await openLibrary();
    const pid = await project();
    // Every line the list publishes across the run (R692): its counters only grow, never back to "1 of 1".
    const lines: TranscriptionListSummary[] = [];
    const off = svc!.state.events.subscribe((e) => {
      const d = e.data as unknown as BackgroundProgressEvent;
      if (e.type === BACKGROUND_EVENT && d.projectId === pid && d.transcriptions) lines.push(d.transcriptions);
    });
    onTestFinished(() => off?.());
    const r = await call({ method: "POST", url: `/projects/${pid}/capture-profile`, body: { url: "https://www.tiktok.com/@fake.dancer", options: { transcribe: true } } });
    expect(r.status, r.body).toBe(200);
    await reached;
    // The last video (listed newest first) is still being downloaded; the two stored before it get their transcripts
    // meanwhile: each is put on the list as it is stored, and the list drains (each end is a published event).
    const videos = async () => {
      const s = svc!.state.session!;
      const out: string[] = [];
      for (const sid of s.repo.listSourceIds(pid)) if ((await s.repo.getSource(pid, sid)).assets.some((a) => a.kind === "video")) out.push(sid);
      return out;
    };
    const stored = await videos();
    expect(stored).toHaveLength(2);
    for (;;) {
      const next = listEvent(pid, (l) => l.state === "idle"); // listened for before the check, so no end is missed
      const counts = await Promise.all(stored.map((sid) => transcripts(pid, sid)));
      if (counts.every((n) => n === 2)) break;
      await next;
    }
    expect(tw.submitted.filter((j) => j.type === "audio.transcribe")).toHaveLength(2);
    // The second of the two stored so far is done: "2 of 2", not "1 of 1" (its mark may follow its transcript).
    const settled = listEvent(pid, (l) => l.state === "idle");
    const now = await list(pid);
    expect(now.state === "idle" ? now : await settled).toMatchObject({ state: "idle", total: 2, done: 2, failed: 0 });
    release();
    await svc!.state.idle();
    const all = await videos();
    expect(all).toHaveLength(3);
    for (const sid of all) expect(await transcripts(pid, sid)).toBe(2);
    expect(await list(pid)).toMatchObject({ state: "idle", total: 3, done: 3, failed: 0 });
    expect(transcriptionLines(await list(pid)).title).toBe("Transcriptions finished: all 3 done.");
    expect(tw.submitted.filter((j) => j.type === "audio.transcribe")).toHaveLength(3);
    expect(lines.length).toBeGreaterThan(0);
    for (let i = 1; i < lines.length; i++) {
      expect(lines[i]!.total, `line ${i}`).toBeGreaterThanOrEqual(lines[i - 1]!.total);
      expect(lines[i]!.done, `line ${i}`).toBeGreaterThanOrEqual(lines[i - 1]!.done);
    }
  });
});

describe("the switches", () => {
  it("the automation switch is read and saved", async () => {
    await start();
    await openLibrary();
    const pid = await project();
    expect((await call({ url: `/projects/${pid}/automation` })).json).toEqual({ transcribeNewMedia: false });
    const put = await call({ method: "PUT", url: `/projects/${pid}/automation`, body: { transcribeNewMedia: true } });
    expect(put.status, put.body).toBe(200);
    expect(put.json).toEqual({ transcribeNewMedia: true });
    expect((await call({ url: `/projects/${pid}/automation` })).json).toEqual({ transcribeNewMedia: true });
    expect(svc!.state.session!.repo.getProject(pid).automation).toEqual({ transcribeNewMedia: true });
    const bad = await call({ method: "PUT", url: `/projects/${pid}/automation`, body: { transcribeNewMedia: "yes" } });
    expect(bad.status).toBe(400);
    expect((await call({ url: `/projects/${pid}/automation` })).json).toEqual({ transcribeNewMedia: true });
    // Audited as a change of the project.
    const s = svc!.state.session!;
    const dir = join(s.lib.root, s.repo.getProject(pid).folder, "audit");
    const { readdir } = await import("node:fs/promises");
    let ops = "";
    for (const f of await readdir(dir)) ops += await readFile(join(dir, f), "utf8");
    expect(ops).toContain('"op":"project.automation"');
  });

  it("background settings default to keeping awake and are saved", async () => {
    await start();
    expect((await call({ url: "/settings/background" })).json).toEqual({ keepAwake: true });
    const put = await call({ method: "PUT", url: "/settings/background", body: { keepAwake: false } });
    expect(put.status, put.body).toBe(200);
    expect(put.json).toEqual({ keepAwake: false });
    expect((await call({ url: "/settings/background" })).json).toEqual({ keepAwake: false });
    expect(JSON.parse(await readFile(join(tmp, "config", "background.json"), "utf8"))).toEqual({ keepAwake: false });
    expect((await call({ method: "PUT", url: "/settings/background", body: { keepAwake: 1 } })).status).toBe(400);
    // Read again by the next run of the service.
    await svc!.close();
    await start();
    expect((await call({ url: "/settings/background" })).json).toEqual({ keepAwake: false });
  });

  it("every new route refuses a locked project with 423 and the extension token with 403", async () => {
    await start();
    await openLibrary();
    const pid = await project({ encrypted: true });
    const locked: Array<{ method: "GET" | "POST"; url: string; body?: unknown }> = [
      { method: "GET", url: `/projects/${pid}/transcription-list` },
      { method: "POST", url: `/projects/${pid}/transcription-list/pause` },
      { method: "POST", url: `/projects/${pid}/transcription-list/continue` },
      { method: "POST", url: `/projects/${pid}/transcription-list/stop` },
      { method: "GET", url: `/projects/${pid}/untranscribed` },
      { method: "POST", url: `/projects/${pid}/transcription-list`, body: {} },
      // R692 (I2): the switch of a locked project cannot be read under its key either.
      { method: "GET", url: `/projects/${pid}/automation` },
    ];
    const all: Array<{ method: "GET" | "POST" | "PUT"; url: string; body?: unknown }> = [
      ...locked,
      { method: "PUT", url: `/projects/${pid}/automation`, body: { transcribeNewMedia: true } },
      { method: "GET", url: "/settings/background" },
      { method: "PUT", url: "/settings/background", body: { keepAwake: false } },
    ];
    const code = await call({ method: "POST", url: "/extension/pair" });
    const c = await svc!.app.inject({ method: "POST", url: "/extension/pair/confirm", headers: { origin: EXT, "content-type": "application/json" }, payload: JSON.stringify({ code: code.json.code }) });
    const ext = c.json().token as string;
    for (const r of all) {
      const fromExt = await call({ ...r, noAuth: true, headers: { authorization: `Bearer ${ext}`, origin: EXT } });
      expect(fromExt.status, r.url).toBe(403);
    }
    expect((await call({ method: "POST", url: `/projects/${pid}/lock` })).status).toBe(200);
    for (const r of locked) {
      const res = await call(r);
      expect(res.status, r.url).toBe(423);
      expect(res.json.error.code).toBe("PROJECT_LOCKED");
    }
    // Locked: refused before the body is even read.
    expect((await call({ method: "POST", url: `/projects/${pid}/transcription-list`, body: { model: "enormous" } })).status).toBe(423);
  });
});
