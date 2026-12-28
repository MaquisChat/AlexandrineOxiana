/**
 * Stage 1, Task 3: scheduled profile checks in the real service (as downloads-routes.test.ts: the library's in-process
 * stand-in worker running the fake yt-dlp over synthetic TikTok profiles). The wall clock is the service's injected
 * `now`, moved by hand; the core's tick is the service's test option `profileCheckTickMs` (1 s). The timing core counts
 * the LONGER of the wall and the steady clock, so a wall clock moved forward makes a check due without waiting; a wall
 * clock left still lets only real seconds pass, far from the 2 minutes. A test waits for passes of the core (its read
 * of the schedules) and for a run's end, never for a time.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { Writable } from "node:stream";
import { WorkerClient, WorkerJobError, WorkerUnavailableError, deviceDeps, listSchedules, plainReason, readRun, setRunState, setSchedule, type Deps, type ProfileSchedule } from "@ao/library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FAKE_TOOLS_DIR, startToolWorker, type SubmittedJob, type ToolWorker } from "../../../packages/library/src/capture/testing.js";
import { ownTempPlace, type OwnTempPlace } from "../../../packages/library/src/working-copies-testing.js";
import type { RunEnd } from "./downloads.js";
import { ApiError } from "./errors.js";
import type { ProfileCheckDeps } from "./profile-checks.js";
import { createService, type LibraryService, type ServiceOptions, type WorkerProvider } from "./server.js";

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
const T0 = 1767312000;
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const TICK_MS = 1000;

const HANDLES = ["fake.dancer", "other.dancer", "third.dancer"] as const;
const urlOf = (h: string) => `https://www.tiktok.com/@${h}`;
const idOf = (h: number) => (n: number) => `7${h}00000000000000${String(n).padStart(2, "0")}`;
const profile = (handle: string, id: (n: number) => string, n = 3) => ({
  platform: "tiktok",
  handle,
  displayName: `Display ${handle}`,
  bio: "Synthetic test profile. Nothing here is real.",
  links: [],
  avatar: "https://p16.example/avatar.jpeg",
  followers: 1200,
  following: 34,
  items: Array.from({ length: n }, (_, i) => ({ id: id(n - i), caption: `Dance number ${n - i} at the market`, timestamp: T0 + (n - i) * 86400 })),
});

let tmp: string;
let deps: Deps;
let svc: LibraryService;
let tw: ToolWorker;
let profileFile: string;
let profiles: Record<string, ReturnType<typeof profile>>;
let holds: Array<{ pred: (j: SubmittedJob) => boolean; used: boolean; reach: () => void; gate: Promise<void> }>;
const releases: Array<() => void> = [];
const savedEnv = { PATH: process.env.PATH, FAKE_PROFILE_FILE: process.env.FAKE_PROFILE_FILE };
/** The service's wall clock: real time plus what a test moved it by. */
let shift = 0;
const now = () => new Date(Date.now() + shift);

function hold(pred: (j: SubmittedJob) => boolean): { reached: Promise<void>; release(): void } {
  let reach!: () => void;
  const reached = new Promise<void>((r) => (reach = r));
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  releases.push(open);
  holds.push({ pred, used: false, reach, gate });
  return { reached, release: open };
}

async function beforeCapture(job: SubmittedJob): Promise<void> {
  const handle = /@([\w.]+)/.exec(job.input)?.[1];
  if (handle && profiles[handle]) writeFileSync(profileFile, JSON.stringify(profiles[handle]));
  for (const h of holds) {
    if (h.used || !h.pred(job)) continue;
    h.used = true;
    h.reach();
    await h.gate;
  }
}

function provider(): WorkerProvider {
  return {
    async start() {
      return {
        clientFor: (repo, index) => {
          const client = new WorkerClient({ repo, worker: { baseUrl: tw.baseUrl, token: tw.token }, pollMs: 5, ...(index ? { index } : {}) });
          const submit = client.submit.bind(client);
          // A listing a test hangs never comes back until its signal aborts; then it ends as a cancelled job ends.
          vi.spyOn(client, "submit").mockImplementation(async (projectId, job) => {
            if (!job.params?.flatList || !hangListing?.(job.input)) return submit(projectId, job);
            listingReached?.();
            return new Promise<never>((_, reject) => {
              const cancelled = () => reject(new WorkerJobError("CANCELLED", "the job was cancelled"));
              if (job.signal?.aborted) return cancelled();
              job.signal?.addEventListener("abort", cancelled, { once: true });
            });
          });
          return client;
        },
        versions: async () => ({}),
        updateTools: async () => ({ ytDlp: { old: null, new: null, managed: false }, galleryDl: { version: null, pinned: true } }),
        stop: async () => {},
      };
    },
  };
}

let serviceOpts: ServiceOptions;
/** The service with the checks' test tick (a test option of the state, set before any library opens). */
async function createWithTick(): Promise<void> {
  svc = await createService(serviceOpts);
  (svc.state.opts as { profileCheckTickMs?: number }).profileCheckTickMs = TICK_MS;
  watch();
}

async function start(more: Partial<ServiceOptions> = {}): Promise<void> {
  serviceOpts = {
    token: TOKEN,
    deps,
    worker: provider(),
    autoStartWorker: false,
    closeGraceMs: 2_000,
    now,
    logStream: new Writable({ write: (_c, _e, cb) => cb() }),
    pairing: { confirmPerMinute: 100 },
    downloadSleep: async () => {},
    downloadFreeBytes: async () => null,
    ...more,
  } as ServiceOptions;
  await createWithTick();
}

async function call(r: { method?: "GET" | "POST"; url: string; body?: unknown }) {
  const res = await svc.app.inject({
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

async function openLibrary(): Promise<void> {
  expect((await call({ method: "POST", url: "/libraries", body: { path: join(tmp, "Lib"), name: "Lib" } })).status).toBe(200);
}

async function project(opts: { encrypted?: boolean; name?: string } = {}): Promise<string> {
  const r = await call({ method: "POST", url: "/projects", body: { name: opts.name ?? "Study", governanceYaml: GOV, encryption: opts.encrypted ? { enabled: true, passphrase: PASS } : { enabled: false } } });
  expect(r.status, r.body).toBe(200);
  return r.json.project.id;
}

/** A quit and a relaunch over the same library (optionally while a download is held: the close cuts it, then it is let go). */
async function restart(release?: () => void): Promise<void> {
  if (release) {
    const runner = svc.state.downloads;
    const stop = runner.stopProject.bind(runner);
    let cut!: () => void;
    const wasCut = new Promise<void>((r) => (cut = r));
    vi.spyOn(runner, "stopProject").mockImplementation((p, why) => {
      stop(p, why);
      if (why === "close") cut();
    });
    const closing = svc.close();
    await wasCut;
    release();
    await closing;
  } else await svc.close();
  await createWithTick();
  expect((await call({ method: "POST", url: "/libraries/open", body: { path: join(tmp, "Lib") } })).status).toBe(200);
}

const repo = () => svc.state.session!.repo;
const schedule = (pid: string, handle: string) => setSchedule(repo(), pid, { url: urlOf(handle), every: "daily", options: {} });
const runs = async (pid: string) => {
  const r = await call({ url: `/projects/${pid}/downloads` });
  expect(r.status, r.body).toBe(200);
  return r.json.runs as Array<{ runId: string; state: string; url: string }>;
};

// ---- what the test watches: the core's passes, the runner's starts and their ends ----

interface Core {
  idle(): Promise<void>;
}
let passes = 0;
let passWaiters: Array<{ at: number; go: () => void }> = [];
let starts: Array<{ projectId: string; url: string; startedBy: string | undefined }> = [];
let ends: RunEnd[] = [];
let endWaiters: Array<{ at: number; go: () => void }> = [];
let going = 0;
let mostAtOnce = 0;
let reads: string[] = [];
/** Which listings hang (by the address listed), and who is told when one is reached. */
let hangListing: ((input: string) => boolean) | undefined;
let listingReached: (() => void) | undefined;
/** Called as the runner's start is called (after the door let the run through), before the run itself begins. */
let beforeStart: ((projectId: string) => void) | undefined;

/** Watches the new service's holder and runner (each relaunch makes new ones). */
function watch(): void {
  const holder = svc.state.profileChecks as unknown as { items(...a: unknown[]): Promise<unknown>; deps: { listSchedules: typeof listSchedules } };
  const items = holder.items.bind(holder);
  vi.spyOn(holder, "items").mockImplementation(async (...a: unknown[]) => {
    const out = await items(...a);
    passes++;
    for (const w of passWaiters.filter((x) => passes >= x.at)) w.go();
    return out;
  });
  const read = holder.deps.listSchedules;
  holder.deps = { ...holder.deps, listSchedules: (r, pid) => (reads.push(pid), read(r, pid)) };
  const runner = svc.state.downloads;
  const start0 = runner.start.bind(runner);
  vi.spyOn(runner, "start").mockImplementation((s, projectId, url, opts, how) => {
    starts.push({ projectId, url, startedBy: how?.startedBy });
    beforeStart?.(projectId);
    going++;
    mostAtOnce = Math.max(mostAtOnce, going);
    return start0(s, projectId, url, opts, {
      ...how,
      onEnd: (end) => {
        going--;
        ends.push(end);
        for (const w of endWaiters.filter((x) => ends.length >= x.at)) w.go();
        how?.onEnd?.(end);
      },
    });
  });
}

/** Settles after `k` more passes of the core have read the schedules, and those passes have ended. */
async function afterPasses(k: number): Promise<void> {
  const at = passes + k;
  await new Promise<void>((go) => (passes >= at ? go() : passWaiters.push({ at, go })));
  await core()?.idle();
}
/**
 * Settles once `n` runs have ended in all, and a pass of the core has ended after that. The outcome may still be being
 * written (Check now and a library move have no pass that follows it): `idle()` waits for it.
 */
async function afterEnds(n: number): Promise<void> {
  await new Promise<void>((go) => (ends.length >= n ? go() : endWaiters.push({ at: n, go })));
  await afterPasses(1);
}
const core = () => (svc.state.profileChecks as unknown as { core?: Core }).core;
/**
 * From now on each outcome the holder writes waits for `k` more passes of the core first, as a slow write on a busy
 * machine lands (CI #545): later than the one pass `afterEnds` waits for. The write itself goes as before.
 */
function delayOutcomeWrites(k: number): void {
  const holder = svc.state.profileChecks as unknown as { deps: ProfileCheckDeps };
  const record = holder.deps.recordScheduleOutcome;
  holder.deps = {
    ...holder.deps,
    recordScheduleOutcome: async (...a) => {
      const at = passes + k;
      await new Promise<void>((go) => passWaiters.push({ at, go }));
      return record(...a);
    },
  };
}

/**
 * FR-939: holds the holder's profile comparison, which runs after a check's end was told and before its outcome is
 * written (the window a stop may land in). Settles `reached` when the comparison is asked for.
 */
function holdComparison(): { reached: Promise<void>; release(): void } {
  const holder = svc.state.profileChecks as unknown as { deps: ProfileCheckDeps };
  const compare = holder.deps.profileFieldsChanged;
  let reach!: () => void;
  const reached = new Promise<void>((r) => (reach = r));
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  releases.push(open);
  holder.deps = {
    ...holder.deps,
    profileFieldsChanged: async (...a) => {
      reach();
      await gate;
      return compare(...a);
    },
  };
  return { reached, release: open };
}

async function auditLines(pid: string): Promise<number> {
  const s = svc.state.session!;
  const dir = join(s.lib.root, s.repo.getProject(pid).folder, "audit");
  let n = 0;
  for (const f of await readdir(dir)) n += (await readFile(join(dir, f), "utf8")).split("\n").filter((l) => l.trim()).length;
  return n;
}

/** The test's own temporary place: its helper jobs' working copies lie there (decision 38 b). */
let temp: OwnTempPlace;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-profile-checks-"));
  temp = ownTempPlace(tmp);
  deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
  profileFile = join(tmp, "profile.json");
  profiles = Object.fromEntries(HANDLES.map((h, i) => [h, profile(h, idOf(i + 1))]));
  writeFileSync(profileFile, JSON.stringify(profiles[HANDLES[0]]));
  process.env.PATH = `${FAKE_TOOLS_DIR}${delimiter}${savedEnv.PATH ?? ""}`;
  process.env.FAKE_PROFILE_FILE = profileFile;
  holds = [];
  shift = 0;
  passes = 0;
  passWaiters = [];
  starts = [];
  ends = [];
  endWaiters = [];
  going = 0;
  mostAtOnce = 0;
  reads = [];
  beforeStart = undefined;
  hangListing = undefined;
  listingReached = undefined;
  tw = await startToolWorker({ beforeCapture });
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const r of releases.splice(0)) r();
  await svc?.close();
  await tw?.close();
  process.env.PATH = savedEnv.PATH;
  if (savedEnv.FAKE_PROFILE_FILE === undefined) delete process.env.FAKE_PROFILE_FILE;
  else process.env.FAKE_PROFILE_FILE = savedEnv.FAKE_PROFILE_FILE;
  temp.restore();
  await rm(tmp, { recursive: true, force: true });
});

describe("scheduled checks in the service", () => {
  it("three overdue checks after opening run one after another, never two at once, the first no sooner than 2 minutes", async () => {
    await start();
    await openLibrary();
    const pids: string[] = [];
    for (const h of HANDLES) {
      const pid = await project({ name: `Study ${h}` });
      await schedule(pid, h);
      pids.push(pid);
    }
    // Two days on, the app is opened again: all three are overdue.
    shift += 2 * DAY;
    await restart();
    await afterPasses(3);
    expect(starts).toEqual([]);
    // Two minutes after the opening: one after another.
    shift += 2 * MIN;
    await afterEnds(3);
    expect(mostAtOnce).toBe(1);
    expect(starts.map((x) => x.startedBy)).toEqual(["schedule", "schedule", "schedule"]);
    expect(new Set(starts.map((x) => x.projectId))).toEqual(new Set(pids));
    for (const pid of pids) {
      const [sch] = await listSchedules(repo(), pid);
      expect(sch!.lastAttempt).toMatchObject({ trigger: "scheduled", runId: expect.any(String) });
      expect(sch!.lastOutcome).toMatchObject({ kind: "completed", created: 3, removed: 0, back: 0, edited: 0, notSaved: 0, runId: sch!.lastAttempt!.runId });
      // The Capture screen's queue says a check started it.
      const q = await call({ url: `/projects/${pid}/captures` });
      expect(q.json.queues.map((x: { startedBy: string }) => x.startedBy)).toEqual(["schedule"]);
    }
    // Not again before their interval.
    await afterPasses(2);
    expect(starts).toHaveLength(3);
  });

  it("a quit during a check does not start it again after the restart (the run shows interrupted; the check is held run-waiting)", async () => {
    await start();
    await openLibrary();
    const pid = await project();
    await schedule(pid, HANDLES[0]);
    const held = hold((j) => j.input.includes(`/video/${idOf(1)(2)}`));
    shift += 2 * DAY;
    await held.reached;
    expect(starts).toHaveLength(1);
    const [before] = await listSchedules(repo(), pid);
    const runId = before!.lastAttempt!.runId!;
    expect(before!.lastAttempt).toMatchObject({ trigger: "scheduled" });
    expect(before!.lastOutcome).toBeUndefined();
    await restart(held.release);
    expect((await runs(pid)).find((r) => r.runId === runId)).toMatchObject({ state: "interrupted" });
    // Days later, overdue again: held, nothing written, nothing started.
    shift += 3 * DAY;
    await afterPasses(3);
    expect(starts).toHaveLength(1);
    expect(await svc.state.profileChecks.holdOf(svc.state.session!, pid)).toBe("run-waiting");
    const [after] = await listSchedules(repo(), pid);
    expect(after).toEqual(before);
  });

  it("an encrypted project locked: no pass reads it; unlocked: its overdue check runs 2 minutes later", async () => {
    await start();
    await openLibrary();
    const pid = await project({ encrypted: true });
    await schedule(pid, HANDLES[0]);
    expect((await call({ method: "POST", url: `/projects/${pid}/lock` })).status).toBe(200);
    shift += 2 * DAY;
    reads = [];
    await afterPasses(3);
    expect(reads).not.toContain(pid);
    expect(starts).toEqual([]);
    expect(svc.state.profileChecks.memory()).toEqual({ core: { groups: [], keys: [] }, going: 0, unreadable: 0 });
    expect((await call({ method: "POST", url: `/projects/${pid}/unlock`, body: { secret: PASS } })).status).toBe(200);
    await afterPasses(3);
    expect(reads).toContain(pid);
    expect(starts).toEqual([]);
    shift += 2 * MIN;
    await afterEnds(1);
    expect(starts.map((x) => x.projectId)).toEqual([pid]);
    const [sch] = (await listSchedules(repo(), pid)) as ProfileSchedule[];
    expect(sch!.lastOutcome).toMatchObject({ kind: "completed", created: 3 });
  });

  it("a lock during a check cuts it and records nothing more; the core and the holder forget the project", async () => {
    await start();
    await openLibrary();
    const pid = await project({ encrypted: true });
    await schedule(pid, HANDLES[0]);
    const held = hold((j) => j.input.includes(`/video/${idOf(1)(2)}`));
    shift += 2 * DAY;
    await held.reached;
    const [before] = await listSchedules(repo(), pid);
    expect(before!.lastAttempt).toBeDefined();
    expect(svc.state.profileChecks.running(pid, before!.id)).toBe(true);
    expect((await call({ method: "POST", url: `/projects/${pid}/lock` })).status).toBe(200);
    expect(svc.state.profileChecks.running(pid, before!.id)).toBe(false);
    expect(svc.state.profileChecks.memory()).toEqual({ core: { groups: [], keys: [] }, going: 0, unreadable: 0 });
    held.release();
    await afterEnds(1);
    expect(ends[0]!.cut).toBe(true);
    expect((await call({ method: "POST", url: `/projects/${pid}/unlock`, body: { secret: PASS } })).status).toBe(200);
    const [after] = await listSchedules(repo(), pid);
    expect(after).toEqual(before);
  });

  it("held while the project's rules cannot be read; the door is not asked and the audit log gains nothing", async () => {
    await start();
    await openLibrary();
    const pid = await project();
    await schedule(pid, HANDLES[0]);
    const s = svc.state.session!;
    await writeFile(join(s.lib.root, s.repo.getProject(pid).folder, "governance.yaml"), "identifiability: [unclosed\n");
    const lines = await auditLines(pid);
    shift += 2 * DAY;
    await afterPasses(3);
    expect(starts).toEqual([]);
    expect(await auditLines(pid)).toBe(lines);
    expect(await svc.state.profileChecks.holdOf(s, pid)).toBe("rules-unreadable");
    const [sch] = await listSchedules(repo(), pid);
    expect(sch!.lastAttempt).toBeUndefined();
  });

  it("the manual capture-profile route answers as before: the desktop app's queue, never the schedule's", async () => {
    await start();
    await openLibrary();
    const pid = await project();
    const r = await call({ method: "POST", url: `/projects/${pid}/capture-profile`, body: { url: urlOf(HANDLES[0]) } });
    expect(r.status, r.body).toBe(200);
    expect(Object.keys(r.json)).toEqual(["queueId"]);
    expect(starts).toEqual([{ projectId: pid, url: urlOf(HANDLES[0]), startedBy: undefined }]);
    await new Promise<void>((go) => (ends.length >= 1 ? go() : endWaiters.push({ at: 1, go })));
    const q = await call({ url: `/projects/${pid}/captures` });
    expect(q.json.queues.map((x: { startedBy: string }) => x.startedBy)).toEqual(["desktop"]);
  });

  it("CI #545: a Check now outcome written after the core's next pass is still read once the service is idle", async () => {
    await start();
    await openLibrary();
    const pid = await project();
    const sch0 = await schedule(pid, HANDLES[0]);
    delayOutcomeWrites(2);
    const r = await call({ method: "POST", url: `/projects/${pid}/scheduled-checks/${sch0.id}/check-now` });
    expect(r.status, r.body).toBe(200);
    await afterEnds(1);
    await svc.state.idle();
    expect(ends).toEqual([expect.objectContaining({ state: "finished", cut: false })]);
    const [run] = await runs(pid);
    expect(run).toMatchObject({ state: "finished" });
    const [sch] = await listSchedules(repo(), pid);
    expect(sch!.lastOutcome).toMatchObject({ kind: "completed", runId: run!.runId });
    expect(svc.state.profileChecks.memory().going).toBe(0);
  });

  it("CI #545: a check's end is tracked only from its end told, not from its start (a close or a move would wait for the whole check); its attempt's write is tracked too, until it is written", async () => {
    await start();
    await openLibrary();
    const pid = await project();
    await schedule(pid, HANDLES[0]);
    // What the holder hands to the service's background work, and whether it has ended. A close or a move waits for that
    // work (the close for up to the grace, 2 s here), so a check's end tracked from the start of the check would hold them
    // for the whole check. Its attempt's write is tracked too (FR-942), from the door's answer until it is written only.
    const labels: Array<{ what: string; settled: boolean }> = [];
    const track = svc.state.track.bind(svc.state);
    vi.spyOn(svc.state, "track").mockImplementation((p, what = "") => {
      const l = { what, settled: false };
      labels.push(l);
      const settled = () => void (l.settled = true);
      void p.then(settled, settled);
      return track(p, what);
    });
    const ofCheck = () => labels.filter((l) => l.what.includes("scheduled check"));
    const held = hold((j) => j.input.includes(`/video/${idOf(1)(2)}`));
    shift += 2 * DAY;
    await held.reached;
    expect(starts).toHaveLength(1);
    expect(ends).toHaveLength(0);
    expect(svc.state.profileChecks.memory().going).toBe(1);
    // While the run goes on, nothing of the check is tracked unsettled: its attempt's write was, and it has ended.
    await vi.waitFor(() => expect(ofCheck()).toEqual([{ what: "recording a scheduled check's attempt", settled: true }]));
    // Let go: its end is told, and only then is recording it tracked, once.
    held.release();
    await afterEnds(1);
    await svc.state.idle();
    expect(ofCheck().map((l) => l.what)).toEqual(["recording a scheduled check's attempt", "recording a scheduled check's end"]);
    expect(svc.state.profileChecks.memory().going).toBe(0);
  });
});

/** The project's rules file, rewritten as a researcher's change on the Governance screen would leave it. */
function setRules(pid: string, yaml: string): void {
  const s = svc.state.session!;
  writeFileSync(join(s.lib.root, s.repo.getProject(pid).folder, "governance.yaml"), yaml);
}
const NO_DOWNLOADER = GOV.replace("captureMethods: [manual_upload, downloader]", "captureMethods: [manual_upload]");

describe("a check refused by the rules after the door (Ruling R837, I1 and I2)", () => {
  it("the run's own start refused by the rules (changed after the door let it through) is recorded refused with the engine's reason", async () => {
    await start();
    await openLibrary();
    const pid = await project();
    await schedule(pid, HANDLES[0]);
    // The door has allowed the check; the rules change before the run's own decision.
    beforeStart = (p) => setRules(p, NO_DOWNLOADER);
    shift += 2 * DAY;
    await afterEnds(1);
    const [run] = await runs(pid);
    expect(run).toMatchObject({ state: "failed" });
    const reason = (run as { reason?: string }).reason;
    expect(reason).toEqual(expect.any(String));
    expect(ends[0]).toMatchObject({ errorCode: "POLICY_DENIED", reason, cut: false });
    const [sch] = await listSchedules(repo(), pid);
    expect(sch!.lastOutcome).toEqual({ kind: "refused", at: expect.any(String), reason });
  });

  it("rules changed during a run (the engine's POLICY_CHANGED) are recorded refused with the report's own reason", async () => {
    await start();
    await openLibrary();
    const pid = await project();
    await schedule(pid, HANDLES[0]);
    const held = hold((j) => j.input.includes(`/video/${idOf(1)(2)}`));
    shift += 2 * DAY;
    await held.reached;
    setRules(pid, NO_DOWNLOADER);
    held.release();
    await afterEnds(1);
    expect(ends[0]).toMatchObject({ state: "failed", errorCode: "POLICY_CHANGED" });
    const [run] = await runs(pid);
    expect(run).toMatchObject({ state: "failed", reason: plainReason("POLICY_CHANGED_RUN") });
    const [sch] = await listSchedules(repo(), pid);
    expect(sch!.lastOutcome).toEqual({ kind: "refused", at: expect.any(String), reason: plainReason("POLICY_CHANGED_RUN") });
  });
});

describe("the door's order (Ruling R837 (6), M4)", () => {
  it("rules that refuse AND an acknowledgement missing: the door answers with the rules' refusal, by hand and for a check", async () => {
    await start();
    await openLibrary();
    const pid = await project();
    // A check of the address with a browser sign-in, set while the rules allowed it; the acknowledgement was never given.
    await setSchedule(repo(), pid, { url: urlOf(HANDLES[0]), every: "daily", options: { cookiesFromBrowser: "firefox" } });
    setRules(pid, NO_DOWNLOADER);
    const r = await call({ method: "POST", url: `/projects/${pid}/capture-profile`, body: { url: urlOf(HANDLES[0]), options: { cookiesFromBrowser: "firefox" } } });
    expect(r.status, r.body).toBe(403);
    expect(r.json.error.code).toBe("POLICY_DENIED");
    const reason = r.json.error.reason as string;
    expect(reason).toEqual(expect.any(String));
    expect(reason).not.toContain("acknowledg");
    // The scheduled check of that address and options: refused with the rules' reason, not the acknowledgement's.
    shift += 2 * DAY;
    await afterPasses(3);
    const [after] = await listSchedules(repo(), pid);
    expect(after!.lastOutcome).toEqual({ kind: "refused", at: expect.any(String), reason });
    expect(starts).toEqual([]);
  });

  it("a lock landing between the door's two lock checks is refused with 423 and starts nothing", async () => {
    await start();
    await openLibrary();
    const pid = await project({ encrypted: true });
    const workerClient = svc.state.workerClient.bind(svc.state);
    vi.spyOn(svc.state, "workerClient").mockImplementation(async () => {
      expect((await call({ method: "POST", url: `/projects/${pid}/lock` })).status).toBe(200);
      return workerClient();
    });
    const r = await call({ method: "POST", url: `/projects/${pid}/capture-profile`, body: { url: urlOf(HANDLES[0]) } });
    expect(r.status, r.body).toBe(423);
    expect(starts).toEqual([]);
    expect(svc.state.downloads.memory()).toEqual([]);
  });
});

describe("the registration of a check after preflight", () => {
  async function setup(encrypted = false) {
    await start();
    await openLibrary();
    const pid = await project({ encrypted });
    const input = { url: urlOf(HANDLES[0]), every: "daily", options: { quality: "720p" } } as const;
    const sch = await setSchedule(repo(), pid, input);
    const base = `/projects/${pid}/scheduled-checks`;
    let reach!: () => void;
    const reached = new Promise<void>((r) => (reach = r));
    let release!: (installed: boolean) => void;
    const tools = new Promise<boolean>((r) => (release = r));
    vi.spyOn(svc.state.downloads, "videoToolsInstalled").mockImplementationOnce(() => {
      reach();
      return tools;
    });
    return { pid, input, sch, base, action: (verb: string) => call({ method: "POST", url: `${base}/${sch.id}/${verb}` }), reached, release };
  }

  it.each([
    ["lock and unlock", 423, "PROJECT_LOCKED", undefined],
    ["library switch", 409, "LIBRARY_CLOSED", undefined],
    ["starts held", 409, "CHECK_HELD", "read-only"],
    ["another download", 409, "CHECK_HELD", "busy"],
  ] as const)("Check now after %s during Video tools preflight registers nothing", async (change, status, code, reason) => {
    const { pid, sch, action, reached, release } = await setup(change === "lock and unlock");
    const request = action("check-now");
    await reached;
    if (change === "lock and unlock") {
      expect((await call({ method: "POST", url: `/projects/${pid}/lock` })).status).toBe(200);
      expect((await call({ method: "POST", url: `/projects/${pid}/unlock`, body: { secret: PASS } })).status).toBe(200);
    } else if (change === "library switch") {
      expect((await call({ method: "POST", url: "/libraries", body: { path: join(tmp, "Other"), name: "Other" } })).status).toBe(200);
    } else if (change === "starts held") {
      vi.spyOn(svc.state, "startsHeld", "get").mockReturnValue(true);
    } else {
      vi.spyOn(svc.state.downloads, "heldIn").mockImplementation((id) => id === pid);
    }
    const going = svc.state.profileChecks.memory().going;
    release(true);
    const r = await request;
    if (change === "library switch" || change === "lock and unlock") expect(going).toBe(0);
    expect(starts).toEqual([]);
    expect(r.status).toBe(status);
    expect(r.body).not.toContain(sch.url);
    expect(r.json.error.code).toBe(code);
    expect(r.json.error.reason).toBe(reason);
    if (change === "library switch") {
      expect((await call({ method: "POST", url: "/libraries/open", body: { path: join(tmp, "Lib") } })).status).toBe(200);
    }
    expect(await listSchedules(repo(), pid)).toEqual([sch]);
    expect(svc.state.profileChecks.memory().going).toBe(0);
  });

  it.each(["pause", "remove", "set", "pause as tool fails"] as const)("a scheduled start after %s during Video tools preflight records nothing", async (change) => {
    const { pid, input, base, action, reached, release } = await setup();
    shift += 2 * DAY;
    await reached;
    const changed = change === "set"
      ? await call({ method: "POST", url: base, body: { ...input, every: "weekly" } })
      : await action(change === "pause as tool fails" ? "pause" : change);
    expect(changed.status, changed.body).toBe(200);
    const saved = await listSchedules(repo(), pid);
    const going = svc.state.profileChecks.memory().going;
    release(change !== "pause as tool fails");
    await core()!.idle();
    expect(starts).toEqual([]);
    expect(going).toBe(0);
    expect(await listSchedules(repo(), pid)).toEqual(saved);
    expect(svc.state.profileChecks.memory().going).toBe(0);
  });

  it.each(["pause", "remove"] as const)("Check now keeps its claim when a different schedule in this project receives %s", async (change) => {
    const { pid, sch, base, action, reached, release } = await setup();
    const other = await schedule(pid, HANDLES[1]);
    const pending = action("check-now");
    await reached;
    const changed = await call({ method: "POST", url: `${base}/${other.id}/${change}` });
    const claimed = svc.state.profileChecks.running(pid, sch.id);
    release(true);
    const checked = await pending;
    expect(changed.status).toBe(200);
    expect(checked.status, checked.body).toBe(200);
    expect(claimed).toBe(true);
    expect(starts).toEqual([{ projectId: pid, url: sch.url, startedBy: "schedule" }]);
    await afterEnds(1);
  });

  it("Check now continues after another project's schedule changes during preflight", async () => {
    const { action, reached, release } = await setup();
    const other = await project({ name: "Other project" });
    const sch = await schedule(other, HANDLES[1]);
    const pending = action("check-now");
    await reached;
    expect((await call({ method: "POST", url: `/projects/${other}/scheduled-checks/${sch.id}/pause` })).status).toBe(200);
    release(true);
    expect((await pending).status).toBe(200);
    expect(starts).toHaveLength(1);
    await afterEnds(1);
  });
});

describe("a library move during a scheduled check (Ruling R837 (3))", () => {
  const video = (h: number, n: number) => (j: SubmittedJob) => j.input.includes(`/video/${idOf(h)(n)}`);
  /** Moves the library; the download held at the move's stop is let go once the drain has asked the run to stop. */
  async function moveWhileHeld(release: () => void, afterDrain?: () => Promise<void>, to = "Moved"): Promise<void> {
    const drain = svc.state.drainWork.bind(svc.state);
    let first = true;
    vi.spyOn(svc.state, "drainWork").mockImplementation(async (ms, which) => {
      const drained = drain(ms, which);
      if (!first) return drained;
      first = false;
      release();
      const ok = await drained;
      await afterDrain?.();
      return ok;
    });
    const moved = await call({ method: "POST", url: "/libraries/move", body: { dest: join(tmp, to) } });
    expect(moved.body).toContain('"done":true');
    expect(svc.state.session!.lib.root).toBe(join(tmp, to));
  }
  const holderGoing = () => svc.state.profileChecks.memory().going;

  it("the check's outcome is the continuation's real end (completed), told once; never failed CAPTURE_FAILED", async () => {
    await start();
    await openLibrary();
    const pid = await project();
    await schedule(pid, HANDLES[0]);
    const held = hold(video(1, 2));
    shift += 2 * DAY;
    await held.reached;
    await moveWhileHeld(held.release);
    await afterEnds(1);
    await svc.state.idle();
    expect(ends).toHaveLength(1);
    expect(ends[0]).toMatchObject({ state: "finished", cut: false });
    const [run] = await runs(pid);
    expect(run).toMatchObject({ state: "finished" });
    const [sch] = await listSchedules(repo(), pid);
    expect(sch!.lastOutcome).toMatchObject({ kind: "completed", runId: run!.runId });
    expect(holderGoing()).toBe(0);
    await afterPasses(2);
    expect(ends).toHaveLength(1);
  });

  it("FR-1177: the outcome counts what was saved before the move too, once: whole, in part, and a failure that is tried again", async () => {
    await start();
    await openLibrary();
    const pid = await project();
    // Six videos: the first part saves the newest only in part, fails at the next (tried again after the move) and saves two.
    const six = profile(HANDLES[0]!, idOf(1), 6);
    Object.assign(six.items[0]!, { noMedia: true });
    Object.assign(six.items[1]!, { error: "private" });
    profiles[HANDLES[0]!] = six;
    await schedule(pid, HANDLES[0]);
    const held = hold(video(1, 3));
    shift += 2 * DAY;
    await held.reached;
    expect((await runs(pid))[0]).toMatchObject({ total: 6, done: 2, failed: 1 });
    await moveWhileHeld(held.release);
    await afterEnds(1);
    await svc.state.idle();
    const [run] = await runs(pid);
    expect(run).toMatchObject({ state: "finished", total: 6, done: 5, failed: 1 });
    const [sch] = await listSchedules(repo(), pid);
    expect(sch!.lastOutcome).toMatchObject({ kind: "completed", created: 4, removed: 0, back: 0, edited: 0, notSaved: 2, runId: run!.runId });
  });

  it("FR-1072: a video that was here in part and that the check completed before the move is not counted as a new one", async () => {
    await start();
    await openLibrary();
    const pid = await project();
    const three = profile(HANDLES[0]!, idOf(1));
    const part = three.items[0]!;
    profiles[HANDLES[0]!] = { ...three, items: [{ ...part, noMedia: true } as typeof part] };
    expect((await call({ method: "POST", url: `/projects/${pid}/capture`, body: { urls: [`${urlOf(HANDLES[0])}/video/${part.id}`] } })).status).toBe(200);
    await svc.state.idle();
    const [sid] = repo().listSourceIds(pid);
    expect((await repo().getSource(pid, sid!)).source.availability.status).toBe("incomplete");
    // Its video comes now, and one of the two that are new here is in hand when the library moves.
    profiles[HANDLES[0]!] = three;
    await schedule(pid, HANDLES[0]);
    const held = hold(video(1, 2));
    shift += 2 * DAY;
    await held.reached;
    expect((await repo().getSource(pid, sid!)).source.availability.status).toBe("available");
    await moveWhileHeld(held.release);
    await afterEnds(1);
    await svc.state.idle();
    expect((await listSchedules(repo(), pid))[0]!.lastOutcome).toMatchObject({ kind: "completed", created: 2, notSaved: 0 });
  });

  it("FR-1177: a video saved only in part is counted also when it is all that came before the move", async () => {
    await start();
    await openLibrary();
    const pid = await project();
    const six = profile(HANDLES[0]!, idOf(1), 6);
    Object.assign(six.items[0]!, { noMedia: true });
    profiles[HANDLES[0]!] = six;
    await schedule(pid, HANDLES[0]);
    const held = hold(video(1, 6));
    shift += 2 * DAY;
    await held.reached;
    await moveWhileHeld(held.release);
    await afterEnds(1);
    await svc.state.idle();
    expect(ends[0]!.earlier).toEqual({ created: 0, incomplete: 1 });
    const [sch] = await listSchedules(repo(), pid);
    expect(sch!.lastOutcome).toMatchObject({ kind: "completed", created: 5, notSaved: 1 });
  });

  it("FR-1177: after two moves the outcome counts all three parts", async () => {
    await start();
    await openLibrary();
    const pid = await project();
    const six = profile(HANDLES[0]!, idOf(1), 6);
    Object.assign(six.items[0]!, { noMedia: true });
    Object.assign(six.items[1]!, { error: "private" });
    profiles[HANDLES[0]!] = six;
    await schedule(pid, HANDLES[0]);
    const held = hold(video(1, 3));
    const again = hold(video(1, 2));
    shift += 2 * DAY;
    await held.reached;
    await moveWhileHeld(held.release);
    await again.reached;
    await moveWhileHeld(again.release, undefined, "Moved again");
    await afterEnds(1);
    await svc.state.idle();
    const [sch] = await listSchedules(repo(), pid);
    expect(sch!.lastOutcome).toMatchObject({ kind: "completed", created: 4, notSaved: 2 });
  });

  it("FR-1177: a video the project had already is not counted as saved, also when it came before the move", async () => {
    await start();
    await openLibrary();
    const pid = await project();
    profiles[HANDLES[0]!] = profile(HANDLES[0]!, idOf(1), 6);
    await writeFile(join(tmp, "v.mp4"), Buffer.alloc(64, 1));
    await repo().createSource(
      pid,
      { projectIds: [pid], type: "video", title: { variants: [{ lang: "en", kind: "original", value: "Saved on its own before" }] }, creators: [], identifiers: { platform: "tiktok", platformPostId: idOf(1)(5) }, caseAttributes: {}, availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [] },
      [{ path: join(tmp, "v.mp4"), role: "original", handling: "copy" }],
      { provenance: { captureMethod: "manual_upload", capturedAt: now().toISOString(), tool: { name: "t", version: "1" }, fileHashes: {}, legal: { status: "public" }, identifiable: false } },
    );
    await schedule(pid, HANDLES[0]);
    const held = hold(video(1, 3));
    shift += 2 * DAY;
    await held.reached;
    expect((await runs(pid))[0]).toMatchObject({ total: 6, done: 3, failed: 0 });
    await moveWhileHeld(held.release);
    await afterEnds(1);
    await svc.state.idle();
    const [sch] = await listSchedules(repo(), pid);
    expect(sch!.lastOutcome).toMatchObject({ kind: "completed", created: 5, notSaved: 0 });
  });

  it("CI #545: an outcome written after the core's next pass is still read once the service is idle", async () => {
    await start();
    await openLibrary();
    const pid = await project();
    await schedule(pid, HANDLES[0]);
    delayOutcomeWrites(2);
    const held = hold(video(1, 2));
    shift += 2 * DAY;
    await held.reached;
    await moveWhileHeld(held.release);
    await afterEnds(1);
    await svc.state.idle();
    expect(ends).toEqual([expect.objectContaining({ state: "finished", cut: false })]);
    const [run] = await runs(pid);
    expect(run).toMatchObject({ state: "finished" });
    const [sch] = await listSchedules(repo(), pid);
    expect(sch!.lastOutcome).toMatchObject({ kind: "completed", runId: run!.runId });
    expect(holderGoing()).toBe(0);
  });

  it("another project's due check does not start while the continuation runs; it starts after it ended", async () => {
    await start();
    await openLibrary();
    const a = await project({ name: "A" });
    const b = await project({ name: "B" });
    // A's check is weekly (so it is not due again in the days below); B's daily one is set while A's runs.
    await setSchedule(repo(), a, { url: urlOf(HANDLES[0]), every: "weekly", options: {} });
    const held = hold(video(1, 2));
    shift += 8 * DAY;
    await held.reached;
    // B's check is set now: due a day later, so A's is the one going.
    await schedule(b, HANDLES[1]);
    const next = hold(video(1, 1));
    await moveWhileHeld(held.release);
    await next.reached;
    // Two days on, B's check is overdue and the first wait after the opening is over: it still waits for A's continuation.
    shift += 2 * DAY + 2 * MIN;
    // Three passes, or B's start, whichever comes first: a check of B started here would wait in the platform's lane
    // behind A's held video, and no pass would follow it.
    let bStarted!: () => void;
    const bStart = new Promise<void>((go) => (bStarted = go));
    beforeStart = (p) => (p === b ? bStarted() : undefined);
    const at = passes + 3;
    await Promise.race([bStart, new Promise<void>((go) => (passes >= at ? go() : passWaiters.push({ at, go })))]);
    expect(starts.map((x) => x.projectId)).toEqual([a]);
    expect(holderGoing()).toBe(1);
    next.release();
    await afterEnds(2);
    expect(starts.map((x) => x.projectId)).toEqual([a, b]);
    expect(mostAtOnce).toBe(1);
    const [schA] = await listSchedules(repo(), a);
    expect(schA!.lastOutcome).toMatchObject({ kind: "completed" });
  });

  it("after a Stop frees the held run, its continuation reads stopped and frees the guard", async () => {
    await start();
    await openLibrary();
    const pid = await project();
    await schedule(pid, HANDLES[0]);
    const held = hold(video(1, 2));
    shift += 2 * DAY;
    await held.reached;
    const runId = (await runs(pid))[0]!.runId;
    await moveWhileHeld(held.release, async () => {
      expect(svc.state.downloads.held(runId)).toBe(false);
      // Halted by the move, not ended: the check is still going.
      expect(ends).toEqual([]);
      expect(holderGoing()).toBe(1);
      await svc.state.downloads.request(svc.state.session!, pid, runId, "stop");
    });
    await svc.state.idle();
    expect(ends).toEqual([{ runId, state: "stopped", cut: false }]);
    const [sch] = await listSchedules(repo(), pid);
    expect(sch!.lastOutcome).toMatchObject({ kind: "stopped", runId });
    expect(holderGoing()).toBe(0);
  });

  it.each([
    ["Stop", "stop", "stopped"],
    ["Pause", "pause", "paused"],
  ] as const)("a %s asked while the video is held, then a move: the run is told once as it reads and frees the guard", async (_name, ask, state) => {
    await start();
    await openLibrary();
    const pid = await project();
    await schedule(pid, HANDLES[0]);
    const held = hold(video(1, 2));
    shift += 2 * DAY;
    await held.reached;
    const runId = (await runs(pid))[0]!.runId;
    const answer = await call({ method: "POST", url: `/projects/${pid}/downloads/${runId}/${ask}` });
    expect(answer.status, answer.body).toBe(200);
    expect(svc.state.downloads.held(runId)).toBe(true);
    expect(ends).toEqual([]);
    await moveWhileHeld(held.release);
    await svc.state.idle();
    expect(ends).toEqual([{ runId, state, cut: false }]);
    expect((await runs(pid))[0]).toMatchObject({ runId, state });
    const [sch] = await listSchedules(repo(), pid);
    expect(sch!.lastOutcome).toMatchObject({ kind: state, runId });
    expect(holderGoing()).toBe(0);
  });

  it("a continuation dropped because its project is locked after the move is told as cut: nothing is recorded; the guard is freed", async () => {
    await start();
    await openLibrary();
    const pid = await project({ encrypted: true });
    await schedule(pid, HANDLES[0]);
    const held = hold(video(1, 2));
    shift += 2 * DAY;
    await held.reached;
    const [before] = await listSchedules(repo(), pid);
    await moveWhileHeld(held.release);
    await svc.state.idle();
    expect(ends).toHaveLength(1);
    expect(ends[0]!.cut).toBe(true);
    expect(holderGoing()).toBe(0);
    expect((await call({ method: "POST", url: `/projects/${pid}/unlock`, body: { secret: PASS } })).status).toBe(200);
    const [after] = await listSchedules(repo(), pid);
    expect(after).toEqual(before);
  });

  describe("FR-1190: a refused move, and the run's journal reads something else once the move has halted it", () => {
    /** A due check whose second video is held; a move whose drain lets it go, then does `step`, then says it ran out of time. */
    async function refusedMove(step: (pid: string, runId: string) => Promise<void>): Promise<{ pid: string; runId: string }> {
      await start();
      await openLibrary();
      const pid = await project();
      await schedule(pid, HANDLES[0]);
      const held = hold(video(1, 2));
      shift += 2 * DAY;
      await held.reached;
      const runId = (await runs(pid))[0]!.runId;
      const drain = svc.state.drainWork.bind(svc.state);
      vi.spyOn(svc.state, "drainWork").mockImplementationOnce(async (ms, which) => {
        const drained = drain(ms, which);
        held.release();
        expect(await drained).toBe(true);
        expect(svc.state.downloads.held(runId)).toBe(false);
        expect(ends).toEqual([]);
        await step(pid, runId);
        return false;
      });
      const moved = await call({ method: "POST", url: "/libraries/move", body: { dest: join(tmp, "Moved") } });
      expect(moved.status, moved.body).toBe(409);
      expect(svc.state.session!.lib.root).toBe(join(tmp, "Lib"));
      await vi.waitFor(() => expect(ends).toHaveLength(1), { timeout: 20_000 });
      return { pid, runId };
    }
    const outcomeOf = async (pid: string) => (await listSchedules(repo(), pid))[0]!.lastOutcome;

    it("the person resumed it: no outcome is recorded while it goes on or after it, and the guard is free", async () => {
      const next = hold(video(1, 1));
      const { pid, runId } = await refusedMove(async (p, id) => void (await svc.state.downloads.resume(svc.state.session!, p, id)));
      await next.reached;
      await vi.waitFor(() => expect(holderGoing()).toBe(0), { timeout: 20_000 });
      expect(ends).toEqual([{ runId, state: "interrupted", cut: false }]);
      expect(svc.state.downloads.held(runId)).toBe(true);
      expect(await outcomeOf(pid)).toBeUndefined();
      next.release();
      await svc.state.idle();
      expect((await runs(pid))[0]).toMatchObject({ runId, state: "finished" });
      expect(ends).toHaveLength(1);
      expect(await outcomeOf(pid)).toBeUndefined();
    });

    it("it reads finished: the outcome is the journal's own, with its counts", async () => {
      const counts = { created: 3, removed: 1, back: 0, edited: 2, notSaved: 0 };
      const { pid, runId } = await refusedMove(async (p, id) => void (await setRunState(repo(), p, id, "finished", { counts })));
      await svc.state.idle();
      expect(holderGoing()).toBe(0);
      const own = { kind: "completed", at: expect.any(String), runId, ...counts };
      expect([undefined, own]).toContainEqual(await outcomeOf(pid));
      await restart();
      await svc.state.idle();
      expect(await outcomeOf(pid)).toEqual(own);
    });

    it.each(["paused-rate-limited", "paused-disk", "paused-tool"] as const)("it reads %s: the outcome is a pause, told as read", async (state) => {
      const { pid, runId } = await refusedMove(async (p, id) => void (await setRunState(repo(), p, id, state)));
      await svc.state.idle();
      expect(holderGoing()).toBe(0);
      expect(ends).toEqual([{ runId, state, cut: false }]);
      expect(await outcomeOf(pid)).toMatchObject({ kind: "paused", runId });
    });

    it("it reads failed by a refusal: the outcome is that refusal with its reason", async () => {
      const reason = plainReason("POLICY_CHANGED");
      const { pid } = await refusedMove(async (p, id) => void (await setRunState(repo(), p, id, "failed", { errorCode: "POLICY_CHANGED", reason })));
      await svc.state.idle();
      expect(holderGoing()).toBe(0);
      const own = { kind: "refused", at: expect.any(String), reason };
      expect([undefined, own]).toContainEqual(await outcomeOf(pid));
      await restart();
      await svc.state.idle();
      expect(await outcomeOf(pid)).toEqual(own);
    });
  });
});

describe("a scheduled check whose run the product itself paused (FR-1203)", () => {
  const holderGoing = () => svc.state.profileChecks.memory().going;
  /** Runs the test with the stand-in download tool in `mode`, and puts the variable back. */
  async function inToolMode(mode: string | undefined, fn: () => Promise<void>): Promise<void> {
    const before = process.env.FAKE_TOOL_MODE;
    try {
      if (mode !== undefined) process.env.FAKE_TOOL_MODE = mode;
      await fn();
    } finally {
      if (before === undefined) delete process.env.FAKE_TOOL_MODE;
      else process.env.FAKE_TOOL_MODE = before;
    }
  }

  // Each state is reached by the run itself: no journal is written by the test. Without its means (the option, or the
  // tool's mode) the same check finishes and its outcome is `completed`.
  it.each([
    // The disk the library lies on has too little room before the first video.
    ["paused-disk", { downloadFreeBytes: async () => 0 }, undefined],
    // The platform slows every video down; the waits (no real time: `downloadSleep`) are used up.
    ["paused-rate-limited", {}, "ratelimit"],
    // The tool that joins picture and sound cannot start: every later video would fail alike.
    ["paused-tool", {}, "unjoined"],
  ] as const)("the run ends %s: the check's outcome is a pause naming that run, and the guard is free", async (state, options, mode) => {
    await start(options);
    await openLibrary();
    const pid = await project();
    // The slow-down starts at the first video.
    profiles[HANDLES[0]!] = { ...profile(HANDLES[0]!, idOf(1)), rateLimitAfter: 0 } as ReturnType<typeof profile>;
    await schedule(pid, HANDLES[0]);
    await inToolMode(mode, async () => {
      shift += 2 * DAY;
      await afterEnds(1);
      await svc.state.idle();
    });
    expect(starts).toEqual([{ projectId: pid, url: urlOf(HANDLES[0]!), startedBy: "schedule" }]);
    const [run] = await runs(pid);
    expect(run).toMatchObject({ state });
    expect(ends).toHaveLength(1);
    expect(ends[0]).toMatchObject({ runId: run!.runId, state, cut: false });
    const [sch] = await listSchedules(repo(), pid);
    expect(sch!.lastAttempt).toMatchObject({ trigger: "scheduled", runId: run!.runId });
    expect(sch!.lastOutcome).toMatchObject({ kind: "paused", runId: run!.runId });
    expect(holderGoing()).toBe(0);
    // Held as a run that waits: no pass starts it again.
    expect(await svc.state.profileChecks.holdOf(svc.state.session!, pid)).toBe("run-waiting");
    await afterPasses(2);
    expect(starts).toHaveLength(1);
  }, 60_000);
});

describe("a Stop asked during a scheduled check's listing (Ruling R837 (4))", () => {
  it("a listing that hangs: Stop from the downloads list (after a Pause) ends the run stopped, frees the guard, and the next project's check starts", async () => {
    await start();
    await openLibrary();
    const a = await project({ name: "A" });
    const b = await project({ name: "B" });
    // A's check is weekly (not due again below); B's daily one is set later, so A's is the one that hangs.
    await setSchedule(repo(), a, { url: urlOf(HANDLES[0]), every: "weekly", options: {} });
    hangListing = (input) => input.includes(HANDLES[0]);
    const reached = new Promise<void>((go) => (listingReached = go));
    shift += 8 * DAY;
    await reached;
    await schedule(b, HANDLES[1]);
    const runId = (await runs(a))[0]!.runId;
    expect(svc.state.profileChecks.memory().going).toBe(1);
    // A Pause during the listing is left as it was (the run goes on listing); a Stop that follows it ends the run.
    expect((await call({ method: "POST", url: `/projects/${a}/downloads/${runId}/pause` })).status).toBe(200);
    expect(ends).toEqual([]);
    expect(svc.state.downloads.held(runId)).toBe(true);
    const stopped = await call({ method: "POST", url: `/projects/${a}/downloads/${runId}/stop` });
    expect(stopped.status, stopped.body).toBe(200);
    await afterEnds(1);
    expect(ends[0]).toMatchObject({ runId, state: "stopped", cut: false });
    expect((await runs(a))[0]).toMatchObject({ runId, state: "stopped", total: 0 });
    const [schA] = await listSchedules(repo(), a);
    expect(schA!.lastOutcome).toMatchObject({ kind: "stopped", runId });
    expect(svc.state.profileChecks.memory().going).toBe(0);
    // B's check, due a day later, starts at the next pass once it is due.
    shift += 2 * DAY;
    await afterEnds(2);
    expect(starts.map((x) => x.projectId)).toEqual([a, b]);
  });
});

describe("FR-942: a library move and a scheduled check's last writes", () => {
  const video = (h: number, n: number) => (j: SubmittedJob) => j.input.includes(`/video/${idOf(h)(n)}`);
  /** How long after the move first drained its work a held write is let go by itself (see `holdWrites`). */
  const FALLBACK_MS = 5_000;
  /** Set as the move's copy begins (the route's `beforeExecuteMove`); `atCopy` runs then. */
  let copyBegan = false;
  let atCopy: (() => void) | undefined;
  async function startMovable(more: Partial<ServiceOptions> = {}): Promise<void> {
    copyBegan = false;
    atCopy = undefined;
    await start({
      ...more,
      beforeExecuteMove: async () => {
        copyBegan = true;
        atCopy?.();
      },
    });
  }

  /**
   * Holds the holder's schedule writes of one kind at the library's own write (after the holder's checks: a write under
   * way), until the test lets them go: when the move's copy begins, or FALLBACK_MS after the move first drained its work,
   * so that a move that waits for the write is not held until its own limit. Records, for each write, whether it went to
   * the library open when the hold was set (the old one) and whether the move's copy had begun. `done` settles once the
   * first held write has ended, either way.
   */
  function holdWrites(kind: "recordScheduleAttempt" | "recordScheduleOutcome") {
    const holder = svc.state.profileChecks as unknown as { deps: ProfileCheckDeps };
    const write = holder.deps[kind] as (repo: unknown, ...rest: unknown[]) => Promise<unknown>;
    const old = svc.state.session!.repo;
    let reach!: () => void;
    const reached = new Promise<void>((r) => (reach = r));
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    releases.push(open);
    let ended!: () => void;
    const done = new Promise<void>((r) => (ended = r));
    const went: Array<{ old: boolean; afterCopyBegan: boolean }> = [];
    const held = async (repo: unknown, ...rest: unknown[]) => {
      reach();
      await gate;
      went.push({ old: repo === old, afterCopyBegan: copyBegan });
      try {
        return await write(repo, ...rest);
      } finally {
        ended();
      }
    };
    holder.deps = { ...holder.deps, [kind]: held } as ProfileCheckDeps;
    return { reached, release: open, went, done };
  }

  /** Moves the library; `atFirstDrain` runs once the move has asked its work to drain the first time. */
  async function move(atFirstDrain: () => void): Promise<{ status: number; body: string }> {
    const drain = svc.state.drainWork.bind(svc.state);
    let first = true;
    vi.spyOn(svc.state, "drainWork").mockImplementation((ms, which) => {
      const drained = drain(ms, which);
      if (first) {
        first = false;
        atFirstDrain();
      }
      return drained;
    });
    return call({ method: "POST", url: "/libraries/move", body: { dest: join(tmp, "Moved") } });
  }

  it("an outcome write under way as the move begins never lands in the old library once its copy has begun; the moved library has the outcome", async () => {
    await startMovable();
    await openLibrary();
    const pid = await project();
    await schedule(pid, HANDLES[0]);
    const outcome = holdWrites("recordScheduleOutcome");
    atCopy = outcome.release;
    shift += 2 * DAY;
    await outcome.reached;
    // The check's run finished and its end was told just before the move; its outcome is being written.
    expect(ends).toEqual([expect.objectContaining({ state: "finished", cut: false })]);
    const runId = ends[0]!.runId;
    const moved = await move(() => void setTimeout(outcome.release, FALLBACK_MS).unref());
    await outcome.done;
    expect(outcome.went.filter((w) => w.old && w.afterCopyBegan)).toEqual([]);
    await svc.state.idle();
    expect(moved.body).toContain('"done":true');
    expect(svc.state.session!.lib.root).toBe(join(tmp, "Moved"));
    const [sch] = await listSchedules(repo(), pid);
    expect(sch!.lastOutcome).toMatchObject({ kind: "completed", runId });
  });

  it("an outcome write under way as the move begins that ends only after the copy is not lost: the moved library has the outcome", async () => {
    await startMovable();
    await openLibrary();
    const pid = await project();
    await schedule(pid, HANDLES[0]);
    const outcome = holdWrites("recordScheduleOutcome");
    // Let go once the copy has ended and the move opens the library at its new place (the old one is closed by then).
    const openLib = svc.state.openLibrary.bind(svc.state);
    vi.spyOn(svc.state, "openLibrary").mockImplementation(async (root) => {
      outcome.release();
      await outcome.done;
      return openLib(root);
    });
    shift += 2 * DAY;
    await outcome.reached;
    expect(ends).toEqual([expect.objectContaining({ state: "finished", cut: false })]);
    const runId = ends[0]!.runId;
    const moved = await move(() => void setTimeout(outcome.release, FALLBACK_MS).unref());
    await outcome.done;
    await svc.state.idle();
    expect(moved.body).toContain('"done":true');
    expect(svc.state.session!.lib.root).toBe(join(tmp, "Moved"));
    const [sch] = await listSchedules(repo(), pid);
    expect(sch!.lastAttempt).toMatchObject({ runId });
    expect(sch!.lastOutcome).toMatchObject({ kind: "completed", runId });
  });

  it("an attempt write under way as the move begins never lands in the old library once its copy has begun; the moved library has the attempt and the continuation's outcome", async () => {
    await startMovable();
    await openLibrary();
    const pid = await project();
    await schedule(pid, HANDLES[0]);
    const attempt = holdWrites("recordScheduleAttempt");
    atCopy = attempt.release;
    const held = hold(video(1, 2));
    shift += 2 * DAY;
    await attempt.reached;
    await held.reached;
    const runId = (await runs(pid))[0]!.runId;
    // The download held at the move's drain is let go once the drain has asked the run to stop (as moveWhileHeld).
    const moved = await move(() => {
      held.release();
      setTimeout(attempt.release, FALLBACK_MS).unref();
    });
    await attempt.done;
    expect(attempt.went.filter((w) => w.old && w.afterCopyBegan)).toEqual([]);
    expect(moved.body).toContain('"done":true');
    expect(svc.state.session!.lib.root).toBe(join(tmp, "Moved"));
    await afterEnds(1);
    await svc.state.idle();
    const [sch] = await listSchedules(repo(), pid);
    expect(sch!.lastAttempt).toMatchObject({ runId });
    expect(sch!.lastOutcome).toMatchObject({ kind: "completed", runId });
  });

  /** Every schedule write of the holder from now on (attempt or outcome), as `holdWrites` records them, none held. */
  function watchWrites(): Array<{ kind: string; old: boolean; afterCopyBegan: boolean }> {
    const holder = svc.state.profileChecks as unknown as { deps: ProfileCheckDeps };
    const old = svc.state.session!.repo;
    const went: Array<{ kind: string; old: boolean; afterCopyBegan: boolean }> = [];
    const watched = (kind: "recordScheduleAttempt" | "recordScheduleOutcome") => {
      const write = holder.deps[kind] as (repo: unknown, ...rest: unknown[]) => Promise<unknown>;
      return async (repo: unknown, ...rest: unknown[]) => {
        went.push({ kind, old: repo === old, afterCopyBegan: copyBegan });
        return write(repo, ...rest);
      };
    };
    holder.deps = { ...holder.deps, recordScheduleAttempt: watched("recordScheduleAttempt"), recordScheduleOutcome: watched("recordScheduleOutcome") } as ProfileCheckDeps;
    return went;
  }

  /** The service's own sentence when work cannot be paused for a move. */
  const NOT_PAUSED = "Some background work could not be paused in time, so the library was not moved; try again in a moment.";

  it("a move waits for a check's profile comparison and its outcome write (the end told before the move); the moved library has the outcome", async () => {
    await startMovable();
    await openLibrary();
    const pid = await project();
    await schedule(pid, HANDLES[0]);
    const compared = holdComparison();
    atCopy = compared.release;
    const went = watchWrites();
    shift += 2 * DAY;
    await compared.reached;
    expect(ends).toEqual([expect.objectContaining({ state: "finished", cut: false })]);
    const runId = ends[0]!.runId;
    const moved = await move(() => void setTimeout(compared.release, FALLBACK_MS).unref());
    await svc.state.idle();
    expect(went).toEqual([
      { kind: "recordScheduleAttempt", old: true, afterCopyBegan: false },
      { kind: "recordScheduleOutcome", old: true, afterCopyBegan: false },
    ]);
    expect(moved.body).toContain('"done":true');
    expect(svc.state.session!.lib.root).toBe(join(tmp, "Moved"));
    const [sch] = await listSchedules(repo(), pid);
    expect(sch!.lastAttempt).toMatchObject({ runId });
    expect(sch!.lastOutcome).toMatchObject({ kind: "completed", runId });
  });

  it("a check's end told while the move's drain stops its run (its last video ends, so the run finishes) is waited for: its outcome is written before the copy", async () => {
    await startMovable();
    await openLibrary();
    const pid = await project();
    await schedule(pid, HANDLES[0]);
    const last = hold(video(1, 1));
    const outcome = holdWrites("recordScheduleOutcome");
    let endsAtDrain = -1;
    let endsAtCopy = -1;
    atCopy = () => {
      endsAtCopy = ends.length;
      outcome.release();
    };
    shift += 2 * DAY;
    await last.reached;
    const moved = await move(() => {
      endsAtDrain = ends.length;
      last.release();
      setTimeout(outcome.release, FALLBACK_MS).unref();
    });
    await svc.state.idle();
    // Not ended as the drain began; ended (finished, not halted: no video was left) before the copy.
    expect([endsAtDrain, endsAtCopy]).toEqual([0, 1]);
    expect(ends).toEqual([expect.objectContaining({ state: "finished", cut: false })]);
    expect(outcome.went).toEqual([{ old: true, afterCopyBegan: false }]);
    expect(moved.body).toContain('"done":true');
    expect(svc.state.session!.lib.root).toBe(join(tmp, "Moved"));
    const [sch] = await listSchedules(repo(), pid);
    expect(sch!.lastOutcome).toMatchObject({ kind: "completed", runId: ends[0]!.runId });
  });

  it("a check refused at the door while the move takes its plan: the move waits for its outcome, written before the copy; the moved library has it", async () => {
    let planning = async (): Promise<void> => {};
    await startMovable({ beforeMovePlan: () => planning() });
    await openLibrary();
    const pid = await project();
    await schedule(pid, HANDLES[0]);
    // The rules no longer allow the downloader: the door refuses the check (an attempt, recorded refused).
    setRules(pid, NO_DOWNLOADER);
    const outcome = holdWrites("recordScheduleOutcome");
    atCopy = outcome.release;
    // While the move takes its plan (its checks still running, nothing stopped yet), the check comes due and is refused.
    planning = async () => {
      shift += 2 * DAY;
      await outcome.reached;
    };
    const moved = await move(() => void setTimeout(outcome.release, FALLBACK_MS).unref());
    await svc.state.idle();
    expect(starts).toEqual([]);
    expect(outcome.went).toEqual([{ old: true, afterCopyBegan: false }]);
    expect(moved.body).toContain('"done":true');
    expect(svc.state.session!.lib.root).toBe(join(tmp, "Moved"));
    const [sch] = await listSchedules(repo(), pid);
    expect(sch!.lastOutcome).toMatchObject({ kind: "refused", reason: expect.any(String) });
  });

  it("a check whose door answers only once the move has stopped the checks records nothing: nothing of it lands in the old library during the copy", async () => {
    let planning = async (): Promise<void> => {};
    await startMovable({ beforeMovePlan: () => planning() });
    await openLibrary();
    const pid = await project();
    await schedule(pid, HANDLES[0]);
    const went = watchWrites();
    // The door waits for the media helper while the move takes its plan; the helper cannot start, and the door says so
    // (a failure that would be recorded) only once the move's copy has begun.
    let reach!: () => void;
    const reached = new Promise<void>((r) => (reach = r));
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    releases.push(open);
    let answered!: () => void;
    const doorAnswered = new Promise<void>((r) => (answered = r));
    vi.spyOn(svc.state, "workerClient").mockImplementationOnce(async () => {
      reach();
      await gate;
      answered();
      throw new WorkerUnavailableError("the media helper cannot start");
    });
    atCopy = open;
    planning = async () => {
      shift += 2 * DAY;
      await reached;
    };
    const moved = await move(() => {});
    await doorAnswered;
    await svc.state.idle();
    expect(moved.body).toContain('"done":true');
    expect(svc.state.session!.lib.root).toBe(join(tmp, "Moved"));
    expect(starts).toEqual([]);
    expect(went).toEqual([]);
    const [sch] = await listSchedules(repo(), pid);
    expect(sch!.lastAttempt).toBeUndefined();
    expect(sch!.lastOutcome).toBeUndefined();
  });

  it("a write that does not end: the move is refused with the service's sentence after its limit; the checks and the stopped work start again; the write lands later in the old library, still open", async () => {
    await startMovable({ suspendTimeoutMs: 2_000 });
    await openLibrary();
    const pid = await project();
    const other = await project({ name: "Other" });
    await schedule(pid, HANDLES[0]);
    const outcome = holdWrites("recordScheduleOutcome");
    shift += 2 * DAY;
    await outcome.reached;
    const runId = ends[0]!.runId;
    // Another project's capture by hand, held at a video: the move's drain stops it between videos (stopped work).
    const held = hold(video(2, 2));
    const captured = await call({ method: "POST", url: `/projects/${other}/capture-profile`, body: { url: urlOf(HANDLES[1]) } });
    expect(captured.status, captured.body).toBe(200);
    await held.reached;
    const moved = await move(held.release);
    expect(moved.status, moved.body).toBe(409);
    expect(JSON.parse(moved.body).error).toMatchObject({ code: "CONFLICT", message: NOT_PAUSED });
    expect(copyBegan).toBe(false);
    expect(svc.state.moving).toBe(false);
    expect(svc.state.session!.lib.root).toBe(join(tmp, "Lib"));
    // Everything starts again: the checks' scheduler, and the capture stopped between videos.
    expect(core()).toBeDefined();
    expect(svc.state.stoppedWorkCount()).toBe(0);
    expect(outcome.went).toEqual([]);
    outcome.release();
    await svc.state.idle();
    expect(outcome.went).toEqual([{ old: true, afterCopyBegan: false }]);
    const [sch] = await listSchedules(repo(), pid);
    expect(sch!.lastOutcome).toMatchObject({ kind: "completed", runId });
    expect(svc.state.profileChecks.memory().going).toBe(0);
    // The capture went on here, in the library not moved, to its end.
    expect((await runs(other))[0]).toMatchObject({ state: "finished" });
  });

  it("state.idle() waits for a check's attempt write, also while its run is stopped between videos as a move's drain leaves it", async () => {
    await startMovable();
    await openLibrary();
    const pid = await project();
    await schedule(pid, HANDLES[0]);
    // What the holder hands to the service's background work (what `idle()` waits for), and whether it has settled.
    const labels: Array<{ what: string; settled: boolean }> = [];
    const track = svc.state.track.bind(svc.state);
    vi.spyOn(svc.state, "track").mockImplementation((p, what = "") => {
      const l = { what, settled: false };
      labels.push(l);
      const settled = () => void (l.settled = true);
      void p.then(settled, settled);
      return track(p, what);
    });
    const ofAttempt = () => labels.filter((l) => l.what === "recording a scheduled check's attempt");
    const attempt = holdWrites("recordScheduleAttempt");
    const held = hold(video(1, 2));
    shift += 2 * DAY;
    await attempt.reached;
    await held.reached;
    // A move's drain: the run stops between videos, and its continuation waits; no work of the run is left running.
    const drained = svc.state.drainWork(60_000);
    held.release();
    expect(await drained).toBe(true);
    expect(svc.state.stoppedWorkCount()).toBe(1);
    // The attempt's write, held, is background work of the service, not settled: `idle()` waits for it.
    expect(ofAttempt()).toEqual([{ what: "recording a scheduled check's attempt", settled: false }]);
    let settledAtIdle: boolean | undefined;
    const idled = svc.state.idle().then(() => (settledAtIdle = ofAttempt()[0]!.settled));
    attempt.release();
    await idled;
    expect(settledAtIdle).toBe(true);
    const runId = (await runs(pid))[0]!.runId;
    expect((await listSchedules(repo(), pid))[0]!.lastAttempt).toMatchObject({ runId });
    // As after a refused move: the run goes on here, and its end is recorded.
    svc.state.restartStoppedWork();
    await afterEnds(1);
    await svc.state.idle();
    expect((await listSchedules(repo(), pid))[0]!.lastOutcome).toMatchObject({ kind: "completed", runId });
  });

  it("once the move has waited, no write of a check begins until it ends: a check stopped between videos records nothing during the copy; its continuation's end is recorded in the moved library", async () => {
    await startMovable();
    await openLibrary();
    const pid = await project();
    await schedule(pid, HANDLES[0]);
    // Each record the holder begins, and whether the move had waited for the checks' writes then (from its wait, through
    // its copy, to the moved library's opening: while the holder's own guard would refuse it).
    let closed = false;
    const begun: boolean[] = [];
    const holder = svc.state.profileChecks as unknown as { record(...a: unknown[]): Promise<unknown> };
    const record = holder.record.bind(holder);
    vi.spyOn(holder, "record").mockImplementation((...a: unknown[]) => {
      begun.push(closed);
      return record(...a);
    });
    const settle = svc.state.profileChecks.settleWrites.bind(svc.state.profileChecks);
    vi.spyOn(svc.state.profileChecks, "settleWrites").mockImplementation(async (ms, s) => {
      const ok = await settle(ms, s);
      closed = ok;
      return ok;
    });
    let copied = false;
    atCopy = () => (copied = closed);
    const openLib = svc.state.openLibrary.bind(svc.state);
    vi.spyOn(svc.state, "openLibrary").mockImplementation(async (root) => {
      closed = false;
      return openLib(root);
    });
    const held = hold(video(1, 2));
    shift += 2 * DAY;
    await held.reached;
    const runId = (await runs(pid))[0]!.runId;
    // The attempt, before the move.
    await vi.waitFor(() => expect(begun).toEqual([false]));
    const moved = await move(held.release);
    expect(moved.body).toContain('"done":true');
    expect(svc.state.session!.lib.root).toBe(join(tmp, "Moved"));
    await afterEnds(1);
    await svc.state.idle();
    // The move waited, then copied; the attempt was begun before the move, the continuation's outcome after it: none
    // while the move was past its wait.
    expect(copied).toBe(true);
    expect(begun).toEqual([false, false]);
    const [sch] = await listSchedules(repo(), pid);
    expect(sch!.lastAttempt).toMatchObject({ runId });
    expect(sch!.lastOutcome).toMatchObject({ kind: "completed", runId });
  });

  /** A project's audit entries in the library at `root`, as "action/op/result", read now. */
  function auditOf(root: string, folder: string): string[] {
    const dir = join(root, folder, "audit");
    const out: string[] = [];
    for (const f of readdirSync(dir).sort()) {
      for (const l of readFileSync(join(dir, f), "utf8").split("\n")) {
        if (!l.trim()) continue;
        const e = JSON.parse(l) as { action?: string; details?: { op?: string }; decision?: { result?: string } };
        out.push(`${e.action}/${e.details?.op ?? ""}/${e.decision?.result ?? ""}`);
      }
    }
    return out;
  }
  const DOOR_REFUSED = "capture/capture.preflight/deny";

  it("a check's door asked before the move stopped the checks, its decision waiting its turn behind another change: the audit of its refusal is written before the copy (the moved library has it), and nothing lands in the old library once the copy has begun", async () => {
    let planned = async (): Promise<void> => {};
    await startMovable({ afterMovePlan: () => planned() });
    await openLibrary();
    const pid = await project();
    await schedule(pid, HANDLES[0]);
    // The rules no longer allow the downloader: the door refuses the check, and audits its refusal.
    setRules(pid, NO_DOWNLOADER);
    const s = svc.state.session!;
    const folder = s.repo.getProject(pid).folder;
    // As the door is asked, the library's write queue is busy with another change (a slow disk): the door's decision, and
    // the audit of its refusal, wait their turn behind it.
    let free!: () => void;
    const busy = new Promise<void>((r) => (free = r));
    releases.push(free);
    let called!: () => void;
    const doorCalled = new Promise<void>((r) => (called = r));
    const holder = svc.state.profileChecks as unknown as { deps: ProfileCheckDeps };
    const door = holder.deps.startProfileRun;
    holder.deps = {
      ...holder.deps,
      startProfileRun: (...a: Parameters<ProfileCheckDeps["startProfileRun"]>) => {
        void svc.state.writeQueueTurn(s)(() => busy);
        const p = door(...a);
        called();
        return p;
      },
    };
    const went = watchWrites();
    // The plan accepted, the check comes due and its door is asked, before the move stops the checks.
    planned = async () => {
      shift += 2 * DAY;
      await doorCalled;
    };
    let atCopyOld: string[] = [];
    atCopy = () => {
      atCopyOld = auditOf(s.lib.root, folder);
      free();
    };
    const moved = await move(() => void setTimeout(free, FALLBACK_MS).unref());
    await svc.state.idle();
    expect(moved.body).toContain('"done":true');
    expect(svc.state.session!.lib.root).toBe(join(tmp, "Moved"));
    expect(atCopyOld).toContain(DOOR_REFUSED);
    expect(auditOf(s.lib.root, folder)).toEqual(atCopyOld);
    expect(auditOf(join(tmp, "Moved"), folder)).toContain(DOOR_REFUSED);
    // The holder records nothing of it: its door answered once the move had stopped the checks.
    expect(went).toEqual([]);
  });

  it("only the moved library's writes are waited for: a check's write stuck in a library closed since does not hold the move of the library open now; let go, nothing of it lands there", async () => {
    await startMovable({ suspendTimeoutMs: 2_000 });
    await openLibrary();
    const pid = await project();
    await schedule(pid, HANDLES[0]);
    // The attempt's write in library A does not return (a write stuck on a folder that went away).
    const attempt = holdWrites("recordScheduleAttempt");
    shift += 2 * DAY;
    await attempt.reached;
    // The researcher opens another library (A's close waits its grace for A's background work, then goes on).
    const b = await call({ method: "POST", url: "/libraries", body: { path: join(tmp, "LibB"), name: "LibB" } });
    expect(b.status, b.body).toBe(200);
    expect(svc.state.session!.lib.root).toBe(join(tmp, "LibB"));
    const moved = await move(() => {});
    expect(moved.status, moved.body).toBe(200);
    expect(moved.body).toContain('"done":true');
    expect(svc.state.session!.lib.root).toBe(join(tmp, "Moved"));
    // A's write, let go, is made against A's library (closed meanwhile) only; nothing of A is in the moved library.
    attempt.release();
    await attempt.done;
    await svc.state.idle();
    expect(attempt.went.map((w) => w.old)).toEqual([true]);
    expect(svc.state.session!.repo.listProjects()).toEqual([]);
  });

  /**
   * The ways a move is refused once it has waited for the checks' writes: each set up (`arm`) for the next move only, and
   * taken away (the function `arm` returns) once it was refused. `answer`: the refusal's error as the move answers it.
   */
  const IMPORT_NOT_PAUSED = "An import could not be paused in time, so the library was not moved; try again in a moment.";
  const refusedAfterTheWait: Array<{ name: string; more?: Partial<ServiceOptions>; arm: (pid: string) => () => void; answer: { status: number; error: Record<string, unknown> } }> = [
    {
      name: "its copy fails before anything of the switch is marked",
      arm: () => {
        atCopy = () => {
          throw new Error("the copy failed");
        };
        return () => void (atCopy = undefined);
      },
      answer: { status: 200, error: {} },
    },
    {
      name: "an import cannot be paused in time",
      arm: (pid) => {
        const stuck = { projectId: pid, batchId: "b1", handle: { resume() {}, cancel() {}, done: Promise.resolve(undefined) } as never, pending: Promise.resolve(undefined) };
        const spy = vi.spyOn(svc.state, "suspendBatches").mockResolvedValueOnce({ paused: [], stuck: [stuck] });
        return () => spy.mockRestore();
      },
      answer: { status: 409, error: { code: "CONFLICT", message: IMPORT_NOT_PAUSED } },
    },
    {
      name: "its last drain runs out of time",
      arm: () => {
        const drain = svc.state.drainWork.bind(svc.state);
        let n = 0;
        const spy = vi.spyOn(svc.state, "drainWork").mockImplementation((ms, which) => (++n === 2 ? Promise.resolve(false) : drain(ms, which)));
        return () => spy.mockRestore();
      },
      answer: { status: 409, error: { code: "CONFLICT", message: NOT_PAUSED } },
    },
    {
      name: "the watched folders cannot be stopped",
      arm: () => {
        const spy = vi.spyOn(svc.state, "stopWatches").mockRejectedValueOnce(new ApiError(409, "CONFLICT", NOT_PAUSED));
        return () => spy.mockRestore();
      },
      answer: { status: 409, error: { code: "CONFLICT", message: NOT_PAUSED } },
    },
    {
      name: "the library's write queue gives no turn in its time",
      more: { suspendTimeoutMs: 1_000 },
      arm: () => {
        let free!: () => void;
        const busy = new Promise<void>((r) => (free = r));
        releases.push(free);
        void svc.state.writeQueueTurn(svc.state.session!)(() => busy);
        // Let go as a copy begins, should the move not wait for its turn (the old library's close would wait for it).
        atCopy = free;
        return () => {
          atCopy = undefined;
          free();
        };
      },
      answer: { status: 409, error: { code: "CONFLICT", message: NOT_PAUSED } },
    },
  ];
  for (const { name, more, arm, answer } of refusedAfterTheWait) {
    it(`a move refused after its wait for the checks' writes (${name}) closes nothing: a check refused at the door while the next move takes its plan has its outcome in the moved library`, async () => {
      let planning = async (): Promise<void> => {};
      await startMovable({ ...more, beforeMovePlan: () => planning() });
      await openLibrary();
      const pid = await project();
      await schedule(pid, HANDLES[0]);
      await svc.state.idle();
      const waits: boolean[] = [];
      const settle = svc.state.profileChecks.settleWrites.bind(svc.state.profileChecks);
      vi.spyOn(svc.state.profileChecks, "settleWrites").mockImplementation(async (ms, s) => {
        const ok = await settle(ms, s);
        waits.push(ok);
        return ok;
      });
      const undo = arm(pid);
      const first = await call({ method: "POST", url: "/libraries/move", body: { dest: join(tmp, "Moved") } });
      undo();
      // Refused after the move waited for the checks' writes; the library stays where it was, its checks started again.
      expect(waits).toEqual([true]);
      expect(first.status, first.body).toBe(answer.status);
      expect(JSON.parse(first.body.trim().split("\n").at(-1)!).error).toMatchObject(answer.error);
      expect(svc.state.moving).toBe(false);
      expect(svc.state.session!.lib.root).toBe(join(tmp, "Lib"));
      expect(core()).toBeDefined();
      // The next move: while it takes its plan, the check comes due and is refused at the door; its outcome is written.
      const holder = svc.state.profileChecks as unknown as { record(...a: unknown[]): Promise<unknown> };
      const record = holder.record.bind(holder);
      const recorded: Array<Promise<unknown>> = [];
      vi.spyOn(holder, "record").mockImplementation((...a: unknown[]) => {
        const p = record(...a);
        recorded.push(p);
        return p;
      });
      let results: unknown[] = [];
      planning = async () => {
        setRules(pid, NO_DOWNLOADER);
        shift += 2 * DAY;
        await vi.waitFor(() => expect(recorded.length).toBeGreaterThan(0), { timeout: 20_000 });
        results = await Promise.all(recorded);
      };
      const second = await call({ method: "POST", url: "/libraries/move", body: { dest: join(tmp, "Moved2") } });
      await svc.state.idle();
      expect(results).toEqual(["kept"]);
      expect(second.body).toContain('"done":true');
      expect(svc.state.session!.lib.root).toBe(join(tmp, "Moved2"));
      const [sch] = await listSchedules(repo(), pid);
      expect(sch!.lastOutcome).toMatchObject({ kind: "refused" });
    });
  }

  it("a check whose run fails at its own start (its media helper cannot start, after the door's last check) leaves nothing under way: the next move of the library goes ahead", async () => {
    await startMovable({ suspendTimeoutMs: 2_000 });
    await openLibrary();
    const pid = await project();
    await schedule(pid, HANDLES[0]);
    // The door's own media-helper check passes; the run's first call for it, after the door's last check, throws.
    let armed = false;
    beforeStart = () => void (armed = true);
    const workerClient = svc.state.workerClient.bind(svc.state);
    vi.spyOn(svc.state, "workerClient").mockImplementation(async (...a: unknown[]) => {
      if (armed) {
        armed = false;
        throw new WorkerUnavailableError("the media helper cannot start");
      }
      return (workerClient as (...x: unknown[]) => ReturnType<typeof workerClient>)(...a);
    });
    shift += 2 * DAY;
    await afterEnds(1);
    await svc.state.idle();
    expect(starts).toHaveLength(1);
    // Recorded as an attempt that started no run, with its outcome; no attempt of a run is written.
    const [sch] = await listSchedules(repo(), pid);
    expect(sch!.lastAttempt).toBeDefined();
    expect(sch!.lastAttempt).not.toHaveProperty("runId");
    expect(sch!.lastOutcome).toMatchObject({ kind: "failed", code: "WORKER_UNAVAILABLE" });
    const moved = await move(() => {});
    expect(moved.status, moved.body).toBe(200);
    expect(moved.body).toContain('"done":true');
    expect(svc.state.session!.lib.root).toBe(join(tmp, "Moved"));
  });

  it("the end of a check continued after a move, its outcome write under way in the moved library: a second move, of the moved library, waits for it; it is written before that copy begins", async () => {
    await startMovable({ suspendTimeoutMs: 4_000 });
    await openLibrary();
    const pid = await project();
    await schedule(pid, HANDLES[0]);
    const held = hold(video(1, 2));
    // The outcome write is held at the library's own write until let go; each write says where it went and when.
    const holder = svc.state.profileChecks as unknown as { deps: ProfileCheckDeps };
    const write = holder.deps.recordScheduleOutcome;
    let reach!: () => void;
    const reached = new Promise<void>((r) => (reach = r));
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    releases.push(open);
    let movedRepo: unknown;
    const went: Array<{ moved: boolean; afterCopyBegan: boolean }> = [];
    holder.deps = {
      ...holder.deps,
      recordScheduleOutcome: (async (...a: Parameters<typeof write>) => {
        reach();
        await gate;
        went.push({ moved: a[0] === movedRepo, afterCopyBegan: copyBegan });
        return write(...a);
      }) as typeof write,
    };
    shift += 2 * DAY;
    await held.reached;
    // Each move's first drain runs `atDrain` once (the first lets the held download go, so the run stops between videos).
    const drain = svc.state.drainWork.bind(svc.state);
    let atDrain: (() => void) | undefined = held.release;
    vi.spyOn(svc.state, "drainWork").mockImplementation((ms, which) => {
      const drained = drain(ms, which);
      const f = atDrain;
      atDrain = undefined;
      f?.();
      return drained;
    });
    const first = await call({ method: "POST", url: "/libraries/move", body: { dest: join(tmp, "Moved") } });
    expect(first.body).toContain('"done":true');
    movedRepo = svc.state.session!.repo;
    // The run went on in the moved library and ended there; its outcome write is under way there.
    await reached;
    copyBegan = false;
    atCopy = open;
    atDrain = () => void setTimeout(open, 1_500).unref();
    const second = await call({ method: "POST", url: "/libraries/move", body: { dest: join(tmp, "Moved2") } });
    await svc.state.idle();
    expect(second.body).toContain('"done":true');
    expect(svc.state.session!.lib.root).toBe(join(tmp, "Moved2"));
    expect(went).toEqual([{ moved: true, afterCopyBegan: false }]);
    const [sch] = await listSchedules(repo(), pid);
    expect(sch!.lastOutcome).toMatchObject({ kind: "completed" });
  });

  it("FR-946: a check whose run a first move halted does not go on (a stop asked meanwhile), and the stop is being written: a second move waits for it and for the check's outcome; both are written before the copy", async () => {
    await startMovable();
    await openLibrary();
    const pid = await project();
    await schedule(pid, HANDLES[0]);
    const held = hold(video(1, 2));
    shift += 2 * DAY;
    await held.reached;
    const runId = (await runs(pid))[0]!.runId;
    expect((await call({ method: "POST", url: `/projects/${pid}/downloads/${runId}/stop` })).status).toBe(200);
    expect(svc.state.downloads.held(runId)).toBe(true);
    // The journal write of the stop, for the run that does not go on, waits (a slow disk) until let go.
    const runner = svc.state.downloads as unknown as { writeAsked(...a: unknown[]): Promise<unknown> };
    const write = runner.writeAsked.bind(runner);
    let reach!: () => void;
    const reached = new Promise<void>((r) => (reach = r));
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    releases.push(open);
    const wrote: Array<{ afterCopyBegan: boolean }> = [];
    vi.spyOn(runner, "writeAsked").mockImplementation(async (...a: unknown[]) => {
      reach();
      await gate;
      wrote.push({ afterCopyBegan: copyBegan });
      return write(...a);
    });
    // Each move's first drain runs `atDrain` once (the first lets the held download go, so the run stops between videos).
    const drain = svc.state.drainWork.bind(svc.state);
    let atDrain: (() => void) | undefined = held.release;
    vi.spyOn(svc.state, "drainWork").mockImplementation((ms, which) => {
      const drained = drain(ms, which);
      const f = atDrain;
      atDrain = undefined;
      f?.();
      return drained;
    });
    const first = await call({ method: "POST", url: "/libraries/move", body: { dest: join(tmp, "Moved") } });
    expect(first.body).toContain('"done":true');
    await reached;
    // The run has not been told as ended yet: the check is still going, in the moved library.
    expect(ends).toEqual([]);
    expect(svc.state.profileChecks.memory().going).toBe(1);
    const went = watchWrites();
    copyBegan = false;
    atCopy = open;
    atDrain = () => void setTimeout(open, 1_500).unref();
    const second = await call({ method: "POST", url: "/libraries/move", body: { dest: join(tmp, "Moved2") } });
    await svc.state.idle();
    expect(wrote).toEqual([{ afterCopyBegan: false }]);
    // The outcome was written into the library being moved (the one open as `watchWrites` was set), before its copy began.
    expect(went).toEqual([{ kind: "recordScheduleOutcome", old: true, afterCopyBegan: false }]);
    expect(second.body).toContain('"done":true');
    expect(svc.state.session!.lib.root).toBe(join(tmp, "Moved2"));
    expect(ends).toEqual([{ runId, state: "stopped", cut: false }]);
    expect((await runs(pid))[0]).toMatchObject({ runId, state: "stopped" });
    const [sch] = await listSchedules(repo(), pid);
    expect(sch!.lastAttempt).toMatchObject({ runId });
    expect(sch!.lastOutcome).toMatchObject({ kind: "stopped", runId });
    expect(svc.state.profileChecks.memory().going).toBe(0);
    // Asked while the check's run was held: its own end, which an opening may take from the journal (FR-939).
    expect((await readRun(repo(), pid, runId))!.record.run.byItself).toBe(true);
  });
});

/**
 * FR-939: the service quits, switches the library or locks the project between the end of a check's download run and the
 * writing of its outcome. The outcome was lost and the check shown as unfinished until the next one; the next opening (or
 * the unlock) now takes it from the run's own journal.
 */
describe("FR-939: a check whose run ended as the service quit, switched the library or locked the project", () => {
  const video = (h: number, n: number) => (j: SubmittedJob) => j.input.includes(`/video/${idOf(h)(n)}`);
  const COMPLETED = { kind: "completed", created: 3, removed: 0, back: 0, edited: 0, notSaved: 0 };
  const folder = (pid: string) => join(svc.state.session!.lib.root, repo().getProject(pid).folder);
  async function textOf(dir: string): Promise<string> {
    let out = "";
    for (const f of await readdir(dir)) out += await readFile(join(dir, f), "utf8");
    return out;
  }
  const outcomesAudited = async (pid: string) => (await textOf(join(folder(pid), "audit"))).split('"op":"schedule.outcome"').length - 1;
  /** A due check whose run has ended, held before its outcome is written. */
  async function endedCheck(encrypted: boolean): Promise<{ pid: string; runId: string }> {
    await start();
    await openLibrary();
    const pid = await project({ encrypted });
    await schedule(pid, HANDLES[0]);
    const compared = holdComparison();
    shift += 2 * DAY;
    await compared.reached;
    expect(ends).toEqual([expect.objectContaining({ state: "finished", cut: false })]);
    return { pid, runId: ends[0]!.runId };
  }
  async function expectOutcome(pid: string, runId: string): Promise<void> {
    await svc.state.idle();
    const [sch] = await listSchedules(repo(), pid);
    expect(sch!.lastAttempt).toMatchObject({ runId });
    expect(sch!.lastOutcome).toEqual({ ...COMPLETED, runId, at: expect.any(String) });
    expect(await outcomesAudited(pid)).toBe(1);
  }
  const lock = async (pid: string) => expect((await call({ method: "POST", url: `/projects/${pid}/lock` })).status).toBe(200);
  const unlock = async (pid: string) => expect((await call({ method: "POST", url: `/projects/${pid}/unlock`, body: { secret: PASS } })).status).toBe(200);

  it("a quit: the next opening records the outcome from the run's journal, once; the journal's line has counts and no more of the profile than before", async () => {
    const { pid, runId } = await endedCheck(false);
    await restart();
    await expectOutcome(pid, runId);
    await restart();
    await expectOutcome(pid, runId);
    const lines = (await textOf(join(folder(pid), "jobs"))).split("\n").filter((l) => l.includes('"counts"'));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!).run.counts).toEqual({ created: 3, removed: 0, back: 0, edited: 0, notSaved: 0 });
  });

  it("a switch to another library and back", async () => {
    const { pid, runId } = await endedCheck(false);
    expect((await call({ method: "POST", url: "/libraries", body: { path: join(tmp, "LibB"), name: "LibB" } })).status).toBe(200);
    expect((await call({ method: "POST", url: "/libraries/open", body: { path: join(tmp, "Lib") } })).status).toBe(200);
    await expectOutcome(pid, runId);
  });

  it("a lock: the unlock records it; the encrypted project's journal stays sealed", async () => {
    const { pid, runId } = await endedCheck(true);
    await lock(pid);
    await unlock(pid);
    await expectOutcome(pid, runId);
    const journal = await textOf(join(folder(pid), "jobs"));
    expect(journal).not.toBe("");
    for (const plain of ["counts", "created", "fake.dancer", "finished"]) expect(journal).not.toContain(plain);
  });

  it("a lock that cuts the run in the moment its journal reads finished", async () => {
    await start();
    await openLibrary();
    const pid = await project({ encrypted: true });
    await schedule(pid, HANDLES[0]);
    const publish = svc.state.publishBackground.bind(svc.state);
    vi.spyOn(svc.state, "publishBackground").mockImplementation((p, payload) => {
      publish(p, payload);
      if ((payload as { downloads?: { state?: string } }).downloads?.state === "finished") svc.state.downloads.stopProject(p, "lock");
    });
    shift += 2 * DAY;
    await afterEnds(1);
    expect(ends).toEqual([expect.objectContaining({ cut: true })]);
    await lock(pid);
    expect((await call({ url: `/projects/${pid}/downloads` })).status).toBe(423);
    await unlock(pid);
    await expectOutcome(pid, ends[0]!.runId);
  });

  it.each(["a Resume downloads that fails", "a Stop"] as const)("a check a quit left interrupted, then %s by the researcher: that end is not the check's, before the next opening or after it", async (act) => {
    await start();
    await openLibrary();
    const pid = await project();
    await schedule(pid, HANDLES[0]);
    const held = hold(video(1, 2));
    shift += 2 * DAY;
    await held.reached;
    await restart(held.release);
    const [run] = await runs(pid);
    expect(run!.state).toBe("interrupted");
    const mode = process.env.FAKE_TOOL_MODE;
    try {
      if (act === "a Stop") expect((await call({ method: "POST", url: `/projects/${pid}/downloads/${run!.runId}/stop` })).status).toBe(200);
      else {
        process.env.FAKE_TOOL_MODE = "login";
        expect((await call({ method: "POST", url: `/projects/${pid}/downloads/${run!.runId}/resume` })).status).toBeLessThan(300);
      }
      await svc.state.idle();
    } finally {
      if (mode === undefined) delete process.env.FAKE_TOOL_MODE;
      else process.env.FAKE_TOOL_MODE = mode;
    }
    const seen = async () => {
      const [sch] = await listSchedules(repo(), pid);
      return [(await runs(pid))[0]!.state, sch!.lastAttempt?.runId, sch!.lastOutcome];
    };
    const expected = [act === "a Stop" ? "stopped" : "failed", run!.runId, undefined];
    expect(await seen()).toEqual(expected);
    await restart();
    await svc.state.idle();
    expect(await seen()).toEqual(expected);
  });

  it("200 scheduled checks: the opening does not wait for the journal to be read or for an outcome to be written", async () => {
    await start();
    await openLibrary();
    const pid = await project();
    const at = now().toISOString();
    const dir = folder(pid);
    const schedules = Array.from({ length: 200 }, (_, i) => ({
      id: `check-${i}`,
      url: `https://www.tiktok.com/@synthetic.${i}`,
      platform: "tiktok",
      every: "daily",
      options: {},
      setAt: at,
      paused: false,
      lastAttempt: { at, trigger: "scheduled", runId: `run-${i}` },
    }));
    const runLines = schedules.map((_, i) =>
      JSON.stringify({
        v: 1, id: `run-${i}`, projectId: pid, kind: "capture.run", status: "done", createdAt: at, updatedAt: at,
        run: { url: `https://www.tiktok.com/@synthetic.${i}`, title: "t", platform: "tiktok", options: {}, state: "finished", total: 1, done: 1, failed: 0, startedBy: "desktop", byItself: true, counts: { created: 1, removed: 0, back: 0, edited: 0, notSaved: 0 } },
      }),
    );
    await svc.close();
    writeFileSync(join(dir, "schedules.json"), JSON.stringify({ formatVersion: 1, schedules }), { mode: 0o600 });
    mkdirSync(join(dir, "jobs"), { recursive: true });
    writeFileSync(join(dir, "jobs", "journal.jsonl"), `${runLines.join("\n")}\n`, { mode: 0o600 });
    await createWithTick();
    expect((await call({ method: "POST", url: "/libraries/open", body: { path: join(tmp, "Lib") } })).status).toBe(200);
    // Answered while the outcomes are still to be written.
    const atAnswer = (await listSchedules(repo(), pid)).filter((x) => x.lastOutcome).length;
    await svc.state.idle();
    expect((await listSchedules(repo(), pid)).filter((x) => x.lastOutcome?.kind === "completed")).toHaveLength(200);
    expect(atAnswer).toBeLessThan(200);
  });
});
