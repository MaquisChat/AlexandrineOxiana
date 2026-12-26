/**
 * Stage 1, Task 3: the holder of scheduled profile checks (`profile-checks.ts`), with stand-ins for the service state,
 * the download runner, the library's schedule functions and the one door (`startProfileRun`), under fake timers and the
 * fake clock (wall and monotonic) as the timing core's own tests: never a real wait.
 *
 * What it pins: a due check goes through the door with the schedule's options; held is not attempted (nothing written,
 * tried again at the next tick); refused and failed are attempts, recorded once; the attempt is recorded right after the
 * start and the outcome at the run's end; a lock forgets the project and a run cut by it records nothing more; one
 * check at a time in the whole library, whichever core started it; `run`, `items()` and `obstacle` always settle.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { CaptureCancelledError, NotFoundError, PolicyDeniedError, SchedulesNewerError, WorkerUnavailableError, awaitsOutcome, plainReason, type ProfileSchedule, type Repo } from "@ao/library";
import { CAPTURE_RUNNING, CAPTURE_STOPPING, RUN_ALREADY_RUNNING, SCHEDULED_CHECK_TEXT, type DownloadRunState, type DownloadRunSummary, type ScheduledCheckOutcome } from "@ao/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunEnd } from "./downloads.js";
import { ApiError } from "./errors.js";
import * as profileChecksModule from "./profile-checks.js";
import { ProfileChecks, scheduledRunOptions, type ProfileCheckDeps } from "./profile-checks.js";
import type { ServiceState, Session } from "./state.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const T0 = new Date("2027-03-12T09:00:00.000Z").getTime();
const iso = (ms: number) => new Date(ms).toISOString();

/** A schedule as the library keeps it; its address, handle and title name it, so a memory dump can be searched. */
const sch = (id: string, extra: Partial<ProfileSchedule> = {}): ProfileSchedule => ({
  id,
  url: `https://www.tiktok.com/@handle.${id}`,
  platform: "tiktok",
  title: `Title of ${id}`,
  every: "daily",
  options: {},
  setAt: iso(T0 - 30 * DAY),
  paused: false,
  ...extra,
});

interface DoorCall {
  projectId: string;
  url: string;
  opts: Record<string, unknown>;
  how: { startedBy?: string; onEnd?: (e: RunEnd) => void } | undefined;
  runId: string;
  ended: boolean;
  end(e?: Partial<RunEnd>): void;
}
interface Write {
  op: "attempt" | "outcome";
  projectId: string;
  id: string;
  trigger?: string;
  runId?: string;
  outcome?: ScheduledCheckOutcome;
}

let projects: string[];
let schedules: Map<string, ProfileSchedule[]>;
let locked: Set<string>;
let rulesUnreadable: Set<string>;
let unreadableFile: Map<string, Error>;
let hungReads: Set<string>;
let reads: string[];
let writes: Write[];
let denyWrites: boolean;
let goneOnOutcome: boolean;
let doorCalls: DoorCall[];
let doorError: unknown;
let heldIn: Set<string>;
let runsOf: Map<string, Array<{ state: DownloadRunState }>>;
let stopsAsked: string[];
let notes: string[];
let transcribeSwitch: boolean;
let session: Session;
let state: ServiceState;
let holder: ProfileChecks;
let mode: string;
let runCount: number;
/** Each project's download runs as its journal reads, and how often it was read (FR-939). */
let journal: Map<string, Array<{ runId: string; record: { updatedAt: string; run: Record<string, unknown> } }>>;
let journalReads: number;
/** What the holder handed to the service's background work (`state.track`), kept until it settles, as the real one does. */
let tracked: Set<Promise<unknown>>;

const repo = {
  listProjects: () => projects.map((id) => ({ id })),
  isUnlocked: (id: string) => !locked.has(id),
  lockPending: () => false,
  lockAsksOf: () => 0,
  getProject: () => ({ automation: { transcribeNewMedia: transcribeSwitch } }),
};

const deps: ProfileCheckDeps = {
  listSchedules: async (_r: Repo, pid: string) => {
    reads.push(pid);
    if (hungReads.has(pid)) return new Promise<never>(() => {});
    const bad = unreadableFile.get(pid);
    if (bad) throw bad;
    return structuredClone(schedules.get(pid) ?? []);
  },
  recordScheduleAttempt: async (_r: Repo, pid: string, id: string, a: { trigger: "scheduled" | "now"; runId: string }) => {
    writes.push({ op: "attempt", projectId: pid, id, trigger: a.trigger, runId: a.runId });
    if (denyWrites) throw new PolicyDeniedError("The project's rules could not be read", { action: "store" } as never);
    const s = schedules.get(pid)?.find((x) => x.id === id);
    if (!s) throw new NotFoundError("Scheduled check", id);
    s.lastAttempt = { at: iso(Date.now()), trigger: a.trigger, runId: a.runId };
    return structuredClone(s);
  },
  recordScheduleOutcome: async (_r: Repo, pid: string, id: string, o: ScheduledCheckOutcome, attempt?: { trigger: "scheduled" | "now" }, onlyForRun?: string) => {
    // As the library's own (schedules.test.ts): nothing over an attempt that is another's or has its outcome.
    if (onlyForRun !== undefined) {
      const now = schedules.get(pid)?.find((x) => x.id === id);
      if (!now || now.lastAttempt?.runId !== onlyForRun || !awaitsOutcome(now)) throw new NotFoundError("Scheduled check's attempt", id);
    }
    writes.push({ op: "outcome", projectId: pid, id, outcome: o, ...(attempt ? { trigger: attempt.trigger } : {}) });
    if (denyWrites) throw new PolicyDeniedError("The project's rules could not be read", { action: "store" } as never);
    const s = schedules.get(pid)?.find((x) => x.id === id);
    if (!s || goneOnOutcome) throw new NotFoundError("Scheduled check", id);
    if (attempt) s.lastAttempt = { at: o.at, trigger: attempt.trigger };
    s.lastOutcome = o;
    return structuredClone(s);
  },
  profileFieldsChanged: async () => ({}),
  readRuns: async (_r: Repo, pid: string) => (journalReads++, structuredClone(journal.get(pid) ?? []) as never),
  projectPolicy: async (_r: Repo, pid: string) => (rulesUnreadable.has(pid) ? null : ({} as never)),
  startProfileRun: async (_st, _s, projectId, url, opts, how) => {
    const runId = `run-${++runCount}`;
    const call: DoorCall = {
      projectId,
      url,
      opts: opts as unknown as Record<string, unknown>,
      how,
      runId,
      ended: false,
      end: (e = {}) => {
        if (call.ended) return;
        call.ended = true;
        how?.onEnd?.({ runId, state: "finished", cut: false, ...e });
      },
    };
    doorCalls.push(call);
    if (doorError) {
      const err = doorError;
      throw err;
    }
    how?.beforeStart?.();
    return { runId } as DownloadRunSummary;
  },
};

/** A run's report as a run that failed carries it (its code and the engine's reason). */
const failedReport = (errorCode: string, reason: string) =>
  ({ status: "failed", listComplete: false, created: 0, duplicates: 0, incomplete: 0, failed: 0, newlyUnavailable: 0, reappeared: 0, edited: 0, editsNotChecked: 0, items: [], errorCode, reason }) as unknown as NonNullable<RunEnd["report"]>;

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const minutes = (m: number) => advance(m * MIN);
const outcomes = () => writes.filter((w) => w.op === "outcome").map((w) => w.outcome!);
const attempts = () => writes.filter((w) => w.op === "attempt");
const begin = () => holder.startScheduler(state, session);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] });
  vi.setSystemTime(T0);
  projects = ["p1"];
  schedules = new Map([["p1", [sch("s1")]]]);
  locked = new Set();
  rulesUnreadable = new Set();
  unreadableFile = new Map();
  hungReads = new Set();
  reads = [];
  writes = [];
  denyWrites = false;
  goneOnOutcome = false;
  doorCalls = [];
  doorError = undefined;
  heldIn = new Set();
  runsOf = new Map();
  stopsAsked = [];
  notes = [];
  transcribeSwitch = false;
  mode = "read-write";
  runCount = 0;
  journal = new Map();
  journalReads = 0;
  tracked = new Set();
  session = {
    get lib() {
      return { mode, root: "/x", id: "lib" };
    },
    repo,
    closing: new AbortController(),
  } as unknown as Session;
  state = {
    session,
    startsHeld: false,
    shuttingDown: false,
    opts: {
      now: () => new Date(),
      log: { info: (o: { note?: string }) => void notes.push(String(o.note)), warn: (o: { note?: string }) => void notes.push(String(o.note)) },
    },
    downloads: {
      list: async (_s: Session, pid: string) => runsOf.get(pid) ?? [],
      heldIn: (pid: string) => heldIn.has(pid),
      // A run the door started is held by the runner until its end was told.
      held: (runId: string) => doorCalls.some((c) => c.runId === runId && !c.ended),
      request: async (_s: Session, _pid: string, runId: string) => {
        stopsAsked.push(runId);
        return {} as DownloadRunSummary;
      },
    },
    captureStopping: () => undefined,
    publishState: vi.fn(),
    track: (p: Promise<unknown>) => {
      const t = p.catch(() => undefined);
      tracked.add(t);
      void t.finally(() => tracked.delete(t));
    },
  } as unknown as ServiceState;
  holder = new ProfileChecks(deps);
});
afterEach(async () => {
  for (const c of doorCalls) c.end({ cut: true });
  await holder.stopScheduler();
  vi.useRealTimers();
});

describe("a due check goes through the one door", () => {
  it("a due check goes through startProfileRun with startedBy schedule and the schedule's options, until and maxItems absent, since kept", async () => {
    schedules.set("p1", [
      sch("s1", {
        options: { since: "2026-01-01", contentTypes: ["videos"], quality: "720p", cookiesFromBrowser: "firefox", transcribe: true, transcribeModel: "small", includeComments: true, metadataOnly: true },
        legalBasis: "public-task",
      }),
    ]);
    begin();
    await minutes(1);
    expect(doorCalls).toHaveLength(0);
    await minutes(1);
    expect(doorCalls).toHaveLength(1);
    const c = doorCalls[0]!;
    expect(c.projectId).toBe("p1");
    expect(c.url).toBe("https://www.tiktok.com/@handle.s1");
    expect(c.how?.startedBy).toBe("schedule");
    expect(typeof c.how?.onEnd).toBe("function");
    expect(c.opts).toEqual({
      transcribe: true,
      since: "2026-01-01",
      contentTypes: ["videos"],
      quality: "720p",
      cookiesFromBrowser: "firefox",
      transcribeModel: "small",
      includeComments: true,
      metadataOnly: true,
      legalBasis: "public-task",
    });
    expect(c.opts).not.toHaveProperty("until");
    expect(c.opts).not.toHaveProperty("maxItems");
  });

  it("no legal basis stored: none is passed (the capture takes the rules' default itself); transcription follows the project's switch", async () => {
    transcribeSwitch = true;
    expect(scheduledRunOptions(session, "p1", sch("s1"))).toEqual({ transcribe: true });
    expect(scheduledRunOptions(session, "p1", sch("s1", { options: { transcribe: "project-default" } }))).toEqual({ transcribe: true });
    transcribeSwitch = false;
    expect(scheduledRunOptions(session, "p1", sch("s1", { options: { transcribe: "project-default" } }))).toEqual({ transcribe: false });
    expect(scheduledRunOptions(session, "p1", sch("s1", { options: { transcribe: false } }))).toEqual({ transcribe: false });
    // A stored option the set cannot write is never passed on, even if a file held one.
    const odd = sch("s1", { options: { until: "2027-01-01", maxItems: 5 } as never });
    expect(scheduledRunOptions(session, "p1", odd)).toEqual({ transcribe: false });
  });
});

describe("refused and failed are attempts; held is not", () => {
  it("a check the rules refuse starts no run and records the engine's reason", async () => {
    doorError = new PolicyDeniedError("Protocol expired on 2026-12-01", { action: "capture" } as never);
    begin();
    await minutes(2);
    expect(doorCalls).toHaveLength(1);
    expect(attempts()).toEqual([]);
    expect(writes).toEqual([{ op: "outcome", projectId: "p1", id: "s1", trigger: "scheduled", outcome: { kind: "refused", at: iso(T0 + 2 * MIN), reason: "Protocol expired on 2026-12-01" } }]);
    // Asked again only at the next due time: a day later, not at the next tick.
    await minutes(60 * 23);
    expect(doorCalls).toHaveLength(1);
    await minutes(60);
    expect(doorCalls).toHaveLength(2);
    expect(outcomes()).toHaveLength(2);
  });

  it("an acknowledgement withdrawn is recorded as refused, not held", async () => {
    doorError = new ApiError(409, "ACKNOWLEDGEMENT_REQUIRED", "the acknowledgement text", "cookies");
    begin();
    await minutes(2);
    expect(outcomes()).toEqual([{ kind: "refused", at: iso(T0 + 2 * MIN), reason: "the acknowledgement text" }]);
    expect(writes[0]!.trigger).toBe("scheduled");
    await minutes(10);
    expect(doorCalls).toHaveLength(1);
  });

  it("the media helper not running, a tool not installed, another error: failed with the code, once", async () => {
    for (const [err, code] of [
      [new WorkerUnavailableError("x"), "WORKER_UNAVAILABLE"],
      [new ApiError(503, "WORKER_UNAVAILABLE", "x"), "WORKER_UNAVAILABLE"],
      [new ApiError(409, "TOOL_NOT_INSTALLED", "x", "ffmpeg"), "TOOL_NOT_INSTALLED"],
      [new Error("anything"), "CAPTURE_FAILED"],
    ] as const) {
      writes = [];
      doorCalls = [];
      doorError = err;
      schedules.set("p1", [sch("s1")]);
      holder = new ProfileChecks(deps);
      begin();
      await minutes(2);
      expect(writes, code).toEqual([{ op: "outcome", projectId: "p1", id: "s1", trigger: "scheduled", outcome: { kind: "failed", at: expect.any(String), code } }]);
      await minutes(5);
      expect(doorCalls).toHaveLength(1);
      await holder.stopScheduler();
    }
  });

  it("held while another run of the project is held, while one is interrupted or paused-rate-limited, while read-only, while the folder is gone; nothing recorded", async () => {
    begin();
    const cases: Array<[string, () => void, () => void]> = [
      ["busy", () => heldIn.add("p1"), () => heldIn.clear()],
      ["interrupted", () => runsOf.set("p1", [{ state: "finished" }, { state: "interrupted" }]), () => runsOf.clear()],
      ["paused-rate-limited", () => runsOf.set("p1", [{ state: "paused-rate-limited" }]), () => runsOf.clear()],
      ["paused-disk", () => runsOf.set("p1", [{ state: "paused-disk" }]), () => runsOf.clear()],
      ["read-only", () => (mode = "read-only"), () => (mode = "read-write")],
      ["folder gone", () => (mode = "offline"), () => (mode = "read-write")],
      ["rules unreadable", () => rulesUnreadable.add("p1"), () => rulesUnreadable.clear()],
    ];
    for (const [name, on, off] of cases) {
      on();
      await minutes(5);
      expect(doorCalls, name).toHaveLength(0);
      expect(writes, name).toEqual([]);
      off();
    }
    expect(await holder.holdOf(session, "p1")).toBeUndefined();
    // Tried again at the next tick once the hold goes.
    await minutes(1);
    expect(doorCalls).toHaveLength(1);
  });

  it("holdOf names each hold", async () => {
    begin();
    heldIn.add("p1");
    expect(await holder.holdOf(session, "p1")).toBe("busy");
    heldIn.clear();
    runsOf.set("p1", [{ state: "interrupted" }]);
    expect(await holder.holdOf(session, "p1")).toBe("run-waiting");
    for (const st of ["paused", "paused-rate-limited", "paused-disk", "paused-tool"] as const) {
      runsOf.set("p1", [{ state: st }]);
      expect(await holder.holdOf(session, "p1"), st).toBe("run-waiting");
    }
    for (const st of ["finished", "failed", "stopped"] as const) {
      runsOf.set("p1", [{ state: st }]);
      expect(await holder.holdOf(session, "p1"), st).toBeUndefined();
    }
    runsOf.clear();
    rulesUnreadable.add("p1");
    expect(await holder.holdOf(session, "p1")).toBe("rules-unreadable");
    rulesUnreadable.clear();
    mode = "offline";
    expect(await holder.holdOf(session, "p1")).toBe("read-only");
    mode = "read-write";
    (state as { startsHeld: boolean }).startsHeld = true;
    expect(await holder.holdOf(session, "p1")).toBe("read-only");
    (state as { startsHeld: boolean }).startsHeld = false;
    (state as { shuttingDown: boolean }).shuttingDown = true;
    expect(await holder.holdOf(session, "p1")).toBe("read-only");
  });

  it("held while the project's rules cannot be read; the door is not asked and nothing is recorded", async () => {
    rulesUnreadable.add("p1");
    begin();
    await minutes(30);
    expect(doorCalls).toEqual([]);
    expect(writes).toEqual([]);
    rulesUnreadable.clear();
    await minutes(1);
    expect(doorCalls).toHaveLength(1);
  });

  it("the door's own 423, CAPTURE_STOPPING, CAPTURE_RUNNING and RUN_ALREADY_RUNNING are held: nothing written, asked again at the next tick", async () => {
    begin();
    await minutes(1);
    for (const err of [
      new ApiError(423, "PROJECT_LOCKED", "x"),
      new ApiError(409, "CONFLICT", "x", CAPTURE_STOPPING),
      new ApiError(409, "CONFLICT", "x", CAPTURE_RUNNING),
      new ApiError(409, "CONFLICT", "x", RUN_ALREADY_RUNNING),
    ]) {
      doorError = err;
      const before = doorCalls.length;
      await minutes(1);
      expect(doorCalls.length, err.reason ?? err.code).toBe(before + 1);
      expect(writes).toEqual([]);
    }
    doorError = undefined;
    await minutes(1);
    expect(attempts()).toHaveLength(1);
  });
});

describe("a started check", () => {
  it("the attempt is recorded once the run has started; its end records completed with the report's counts", async () => {
    begin();
    await minutes(2);
    expect(attempts()).toEqual([{ op: "attempt", projectId: "p1", id: "s1", trigger: "scheduled", runId: "run-1" }]);
    expect(outcomes()).toEqual([]);
    expect(holder.running("p1", "s1")).toBe(true);
    await minutes(5);
    doorCalls[0]!.end({
      state: "finished",
      report: { status: "completed", listComplete: true, created: 3, duplicates: 9, incomplete: 1, failed: 2, newlyUnavailable: 4, reappeared: 5, edited: 6, editsNotChecked: 0, items: [] },
    });
    await advance(0);
    expect(outcomes()).toEqual([{ kind: "completed", at: iso(T0 + 7 * MIN), runId: "run-1", created: 3, removed: 4, back: 5, edited: 6, notSaved: 3 }]);
    expect(holder.running("p1", "s1")).toBe(false);
    // Not again before its interval.
    await minutes(60);
    expect(doorCalls).toHaveLength(1);
  });

  it("CI #545: from its end told until its outcome is written and the guard freed, recording it is the service's background work", async () => {
    let write!: () => void;
    const writing = new Promise<void>((r) => (write = r));
    holder = new ProfileChecks({ ...deps, recordScheduleOutcome: async (...a) => (await writing, deps.recordScheduleOutcome(...a)) });
    begin();
    await minutes(2);
    expect(doorCalls).toHaveLength(1);
    expect(tracked.size).toBe(0);
    doorCalls[0]!.end({ state: "finished" });
    await advance(0);
    expect(outcomes()).toEqual([]);
    expect(holder.running("p1", "s1")).toBe(true);
    expect(tracked.size).toBe(1);
    write();
    await advance(0);
    expect(outcomes()).toHaveLength(1);
    expect(holder.running("p1", "s1")).toBe(false);
    expect(tracked.size).toBe(0);
  });

  it("CI #545: a run refused at its own start (its end told, then the door throws) leaves nothing tracked unsettled", async () => {
    holder = new ProfileChecks({
      ...deps,
      startProfileRun: async (_st, _s, _pid, _url, _opts, how) => {
        how?.beforeStart?.();
        how?.onEnd?.({ runId: "run-1", state: undefined, cut: false, errorCode: "POLICY_DENIED", reason: "Protocol expired on 2026-12-01" });
        throw new PolicyDeniedError("Protocol expired on 2026-12-01", { action: "capture" } as never);
      },
    });
    begin();
    await expect(holder.checkNow(state, session, "p1", "s1")).rejects.toBeInstanceOf(PolicyDeniedError);
    await advance(0);
    expect(outcomes()).toEqual([{ kind: "refused", at: expect.any(String), reason: "Protocol expired on 2026-12-01" }]);
    expect(holder.memory().going).toBe(0);
    expect(tracked.size).toBe(0);
  });

  it("CI #545: a run cut at its own start (its end told as cut, then the door throws) leaves nothing tracked unsettled", async () => {
    // A lock or a close as the run starts: the end is told cut and the door throws CaptureCancelledError, which counts as
    // held. Nothing is written, and the end's tracked promise must still settle, or the service never reads idle and
    // every later close, switch, quit or move waits its whole grace.
    holder = new ProfileChecks({
      ...deps,
      startProfileRun: async (_st, _s, _pid, _url, _opts, how) => {
        how?.beforeStart?.();
        how?.onEnd?.({ runId: "run-1", state: undefined, cut: true });
        throw new CaptureCancelledError();
      },
    });
    begin();
    await holder.checkNow(state, session, "p1", "s1").catch(() => undefined);
    await advance(0);
    expect(outcomes()).toEqual([]);
    expect(holder.memory().going).toBe(0);
    expect(tracked.size).toBe(0);
  });

  it("CI #545: a run refused at its own start stays tracked until the refused outcome is written", async () => {
    let write!: () => void;
    const writing = new Promise<void>((r) => (write = r));
    holder = new ProfileChecks({
      ...deps,
      recordScheduleOutcome: async (...a) => (await writing, deps.recordScheduleOutcome(...a)),
      startProfileRun: async (_st, _s, _pid, _url, _opts, how) => {
        how?.beforeStart?.();
        how?.onEnd?.({ runId: "run-1", state: undefined, cut: false, errorCode: "POLICY_DENIED", reason: "Protocol expired on 2026-12-01" });
        throw new PolicyDeniedError("Protocol expired on 2026-12-01", { action: "capture" } as never);
      },
    });
    begin();
    const refused = holder.checkNow(state, session, "p1", "s1").catch((e: unknown) => e);
    await advance(0);
    // The guard is free, but the refused outcome is still being written: still the service's background work.
    expect(outcomes()).toEqual([]);
    expect(holder.memory().going).toBe(0);
    expect(tracked.size).toBe(1);
    write();
    expect(await refused).toBeInstanceOf(PolicyDeniedError);
    await advance(0);
    expect(outcomes()).toHaveLength(1);
    expect(tracked.size).toBe(0);
  });

  it("how a run ends: paused, stopped, failed with a code, refused by the rules during the run", async () => {
    const cases: Array<[Partial<RunEnd>, ScheduledCheckOutcome]> = [
      [{ state: "paused" }, { kind: "paused", at: "", runId: "run-1" }],
      [{ state: "paused-rate-limited" }, { kind: "paused", at: "", runId: "run-1" }],
      [{ state: "paused-disk" }, { kind: "paused", at: "", runId: "run-1" }],
      [{ state: "paused-tool", errorCode: "TOOL_NOT_INSTALLED" }, { kind: "paused", at: "", runId: "run-1" }],
      [{ state: "stopped" }, { kind: "stopped", at: "", runId: "run-1" }],
      [{ state: "failed", errorCode: "LIST_INCOMPLETE" }, { kind: "failed", at: "", code: "LIST_INCOMPLETE" }],
      // As the real runner hands them (Ruling R837): a run the engine ended refused carries its report (code and reason);
      // the engine's code for rules changed during a run is POLICY_CHANGED (POLICY_CHANGED_RUN is only its text's key).
      [
        { state: "failed", errorCode: "LEGAL_BASIS_REQUIRED", report: failedReport("LEGAL_BASIS_REQUIRED", plainReason("LEGAL_BASIS_REQUIRED")) },
        { kind: "refused", at: "", reason: plainReason("LEGAL_BASIS_REQUIRED") },
      ],
      [{ state: "failed", errorCode: "POLICY_CHANGED", report: failedReport("POLICY_CHANGED", plainReason("POLICY_CHANGED_RUN")) }, { kind: "refused", at: "", reason: plainReason("POLICY_CHANGED_RUN") }],
      [{ state: "failed", errorCode: "POLICY_DENIED", report: failedReport("POLICY_DENIED", "Platform not approved") }, { kind: "refused", at: "", reason: "Platform not approved" }],
      // The run's own start (or a store) refused after the door: no report; the refusal's code and reason (launch).
      [{ state: "failed", errorCode: "POLICY_DENIED", reason: "Capture method downloader is not enabled for this project" }, { kind: "refused", at: "", reason: "Capture method downloader is not enabled for this project" }],
      // The same, when writing the refusal to the run's journal failed (the state was never told as failed).
      [{ state: "downloading", errorCode: "POLICY_DENIED", reason: "Platform not approved" }, { kind: "refused", at: "", reason: "Platform not approved" }],
      [{ state: "finished" }, { kind: "completed", at: "", runId: "run-1", created: 0, removed: 0, back: 0, edited: 0, notSaved: 0 }],
      [{ state: "downloading", errorCode: "WORKER_UNAVAILABLE" }, { kind: "failed", at: "", code: "WORKER_UNAVAILABLE" }],
      [{ state: undefined }, { kind: "failed", at: "", code: "CAPTURE_FAILED" }],
    ];
    for (const [end, want] of cases) {
      writes = [];
      doorCalls = [];
      runCount = 0;
      schedules.set("p1", [sch("s1")]);
      holder = new ProfileChecks(deps);
      begin();
      await minutes(2);
      doorCalls[0]!.end(end);
      await advance(0);
      expect(outcomes(), JSON.stringify(end)).toEqual([{ ...want, at: expect.any(String) }]);
      await holder.stopScheduler();
    }
  });

  it.each(["changed", "unreadable", "locked"] as const)("records the completion counts and only available profile flags: %s", async (mode) => {
    const compare = vi.fn(async () => {
      if (mode === "locked") {
        holder.forgetProject("p1");
        return { bio: true as const };
      }
      if (mode === "unreadable") throw new Error("private snapshot text");
      return { links: true as const };
    });
    holder = new ProfileChecks({ ...deps, profileFieldsChanged: compare });
    begin();
    await minutes(2);
    const report = { ...failedReport("unused", "private report"), status: "completed" as const, profileSourceId: "private-source", created: 5 };
    doorCalls[0]!.end({ report });
    await advance(0);
    expect(compare).toHaveBeenCalledWith(session.repo, "p1", "private-source", expect.any(AbortSignal));
    if (mode === "locked") {
      expect(outcomes()).toEqual([]);
      expect(state.publishState).not.toHaveBeenCalled();
    } else {
      expect(outcomes()).toEqual([{ kind: "completed", at: expect.any(String), runId: "run-1", created: 5, removed: 0,
        back: 0, edited: 0, notSaved: 0, ...(mode === "changed" ? { profile: { links: true } } : {}) }]);
      expect(state.publishState).toHaveBeenCalledTimes(1);
    }
    expect(JSON.stringify(notes)).not.toContain("private");
  });

  it("a lock releases an unfinished profile comparison so another project's due check runs on the next tick", async () => {
    projects.push("p2");
    schedules.set("p2", [sch("s2")]);
    let release!: (flags: { bio: true }) => void;
    const compare = vi.fn(() => new Promise<{ bio: true }>((resolve) => { release = resolve; }));
    holder = new ProfileChecks({ ...deps, profileFieldsChanged: compare });
    begin();
    await minutes(2);
    expect(doorCalls.map((c) => c.projectId)).toEqual(["p1"]);
    doorCalls[0]!.end({ report: { ...failedReport("unused", "private"), status: "completed", profileSourceId: "private-source" } });
    await advance(0);
    expect(compare).toHaveBeenCalledTimes(1);
    locked.add("p1");
    holder.forgetProject("p1");
    await minutes(1);
    const startedBeforeReadFinished = doorCalls.map((c) => c.projectId);
    release({ bio: true });
    await advance(0);
    expect(startedBeforeReadFinished).toEqual(["p1", "p2"]);
    expect(outcomes()).toEqual([]);
  });

  it("a run cut by a lock records nothing more", async () => {
    begin();
    await minutes(2);
    expect(attempts()).toHaveLength(1);
    locked.add("p1");
    holder.forgetProject("p1");
    doorCalls[0]!.end({ cut: true, state: undefined });
    await advance(0);
    expect(writes).toHaveLength(1);
    // Ended even if the run's end said it was not cut: the project was forgotten meanwhile.
    await holder.stopScheduler();
    locked.clear();
    schedules.set("p1", [sch("s1")]);
    holder = new ProfileChecks(deps);
    writes = [];
    doorCalls = [];
    begin();
    await minutes(2);
    holder.forgetProject("p1");
    doorCalls[0]!.end({ state: "finished" });
    await advance(0);
    expect(outcomes()).toEqual([]);
  });

  it("a run that is listing or downloading after 15 minutes is NOT stopped by the sign-in wait", async () => {
    // Ruling R827 (6), R834 (2): no stop is built (the journal cannot tell an unanswered prompt from a long listing), and
    // the unused SIGN_IN_WAIT_MS is gone.
    expect("SIGN_IN_WAIT_MS" in profileChecksModule).toBe(false);
    const SIGN_IN_WAIT_MS = 15 * MIN;
    schedules.set("p1", [sch("s1", { options: { cookiesFromBrowser: "firefox" } })]);
    begin();
    await minutes(2);
    expect(doorCalls).toHaveLength(1);
    await advance(SIGN_IN_WAIT_MS + 10 * MIN);
    expect(stopsAsked).toEqual([]);
    expect(outcomes()).toEqual([]);
    expect(holder.running("p1", "s1")).toBe(true);
  });

  it("recording refused because the rules became unreadable: swallowed with one fixed note; the core's count stands", async () => {
    denyWrites = true;
    begin();
    await minutes(2);
    expect(attempts()).toHaveLength(1);
    doorCalls[0]!.end({ state: "finished" });
    await advance(0);
    expect(outcomes()).toHaveLength(1);
    expect(notes.filter((n) => n.startsWith("profile checks:"))).toEqual([
      "profile checks: a check could not be recorded, because the project's rules cannot be read",
      "profile checks: a check could not be recorded, because the project's rules cannot be read",
    ]);
    // The schedule's lastAttempt was never written, but the core counted the attempt: not again within the day.
    await minutes(120);
    expect(doorCalls).toHaveLength(1);
    // The next tick holds the project while its rules cannot be read.
    rulesUnreadable.add("p1");
    await minutes(60 * 24);
    expect(doorCalls).toHaveLength(1);
  });

  it("a schedule removed while its run was going: its outcome answers NotFoundError, swallowed, nothing else written", async () => {
    begin();
    await minutes(2);
    schedules.set("p1", []);
    doorCalls[0]!.end({ state: "finished" });
    await advance(0);
    expect(writes.map((w) => w.op)).toEqual(["attempt", "outcome"]);
    expect(notes.filter((n) => n.startsWith("profile checks:"))).toEqual([]);
    // Removed before the attempt was recorded: neither the outcome is asked.
    holder = new ProfileChecks(deps);
    writes = [];
    doorCalls = [];
    schedules.set("p1", [sch("s1")]);
    const orig = deps.startProfileRun;
    const once = { ...deps, startProfileRun: (async (...a: Parameters<typeof orig>) => {
      const r = await orig(...a);
      schedules.set("p1", []);
      return r;
    }) as typeof orig };
    holder = new ProfileChecks(once);
    begin();
    await minutes(2);
    doorCalls[0]!.end({ state: "finished" });
    await advance(0);
    expect(writes.map((w) => w.op)).toEqual(["attempt"]);
  });
});

describe("locks, memory and settling", () => {
  /** Every string reachable from the holder (the service state it was handed left out), keys included. */
  const strings = (root: unknown): string[] => {
    const out: string[] = [];
    const seen = new Set<unknown>();
    const walk = (v: unknown): void => {
      if (typeof v === "string") return void out.push(v);
      if (typeof v !== "object" || v === null || seen.has(v)) return;
      if (v === state || v === session || v === repo || v === deps) return;
      seen.add(v);
      if (v instanceof Map) for (const [k, x] of v) (walk(k), walk(x));
      else if (v instanceof Set) for (const x of v) walk(x);
      else for (const k of Object.keys(v)) (out.push(k), walk((v as Record<string, unknown>)[k]));
    };
    walk(root);
    return out;
  };

  it("a lock forgets the project's schedules in the core and the holder", async () => {
    projects = ["p1", "secret-project"];
    schedules.set("secret-project", [sch("s9", { title: "Fieldnotes" }), sch("s8")]);
    unreadableFile.set("p1", new Error("could not be read"));
    begin();
    await minutes(2);
    // The secret project's check is going; its other schedule was seen by the core.
    expect(doorCalls.map((c) => c.projectId)).toEqual(["secret-project"]);
    // The core met the second schedule (busy) and keeps marks of the running one.
    expect(holder.memory().core.groups).toContain("secret-project");
    locked.add("secret-project");
    holder.forgetProject("secret-project");
    const m = holder.memory();
    expect(m.core.groups).not.toContain("secret-project");
    expect(m.core.keys.some((k) => k.includes("secret-project") || k.includes("s9") || k.includes("s8"))).toBe(false);
    const all = strings(holder).join("\n");
    for (const bad of ["secret-project", "@handle.s9", "@handle.s8", "Fieldnotes", "s9", "s8"]) expect(all, bad).not.toContain(bad);
    // A pass after the lock does not read the locked project.
    doorCalls[0]!.end({ cut: true });
    reads = [];
    await minutes(3);
    expect(reads).not.toContain("secret-project");
    expect(strings(holder).join("\n")).not.toContain("secret-project");
  });

  it("a locked project is never read by a pass; unlocked, its overdue check waits 2 minutes from the unlock", async () => {
    projects = ["p1", "p2"];
    schedules.set("p2", [sch("s2")]);
    locked.add("p2");
    schedules.set("p1", [sch("s1", { lastAttempt: { at: iso(T0), trigger: "scheduled" } })]);
    begin();
    await minutes(30);
    expect(reads.filter((r) => r === "p2")).toEqual([]);
    expect(doorCalls).toEqual([]);
    locked.delete("p2");
    holder.projectOpened("p2");
    await minutes(1);
    expect(doorCalls).toEqual([]);
    await advance(MIN - 1);
    expect(doorCalls).toEqual([]);
    await minutes(1);
    expect(doorCalls.map((c) => c.projectId)).toEqual(["p2"]);
  });

  it("nextDueAt: from the last attempt, the core's waits counted; undefined when paused, locked or stopped", async () => {
    const s = sch("s1", { lastAttempt: { at: iso(T0 - 2 * HOUR), trigger: "scheduled" } });
    expect(holder.nextDueAt(s, "p1")).toBeUndefined();
    begin();
    expect(holder.nextDueAt(s, "p1")).toBe(iso(T0 - 2 * HOUR + DAY));
    expect(holder.nextDueAt(sch("s1", { lastAttempt: { at: iso(T0 - 2 * DAY), trigger: "now" } }), "p1")).toBe(iso(T0 + 2 * MIN));
    expect(holder.nextDueAt({ ...s, paused: true }, "p1")).toBeUndefined();
    // Never set: it counts from when it was set (or resumed).
    expect(holder.nextDueAt(sch("s1", { setAt: iso(T0 - HOUR) }), "p1")).toBe(iso(T0 - HOUR + DAY));
    expect(holder.nextDueAt(sch("s1", { setAt: iso(T0 - 9 * DAY), resumedAt: iso(T0 - HOUR) }), "p1")).toBe(iso(T0 - HOUR + DAY));
    locked.add("p1");
    expect(holder.nextDueAt(s, "p1")).toBeUndefined();
  });

  it("nextDueAt: the project is required; left out, no due time is answered (Ruling R834 (1))", async () => {
    const s = sch("s1", { lastAttempt: { at: iso(T0 - 2 * HOUR), trigger: "scheduled" } });
    begin();
    locked.add("p1");
    // @ts-expect-error the project is required: a schedule carries none, and the lock and the unlock's wait need it
    expect(holder.nextDueAt(s)).toBeUndefined();
    locked.clear();
    expect((holder.nextDueAt as (sch: ProfileSchedule, projectId?: string) => string | undefined)(s)).toBeUndefined();
    expect(holder.nextDueAt(s, "p1")).toBe(iso(T0 - 2 * HOUR + DAY));
  });

  it("one scheduled check at a time in the whole library, whichever core started it", async () => {
    projects = ["p1", "p2"];
    schedules.set("p2", [sch("s2")]);
    begin();
    await minutes(2);
    expect(doorCalls.map((c) => c.projectId)).toEqual(["p1"]);
    // The scheduler is stopped and started again (a refused move) while the first run goes on: a NEW core.
    const before = holder.memory().core;
    await holder.stopScheduler();
    begin();
    expect(holder.memory().core).toEqual({ groups: [], keys: [] });
    expect(before.keys.length).toBeGreaterThan(0);
    await minutes(10);
    expect(doorCalls).toHaveLength(1);
    doorCalls[0]!.end({ state: "finished" });
    await advance(0);
    await minutes(1);
    expect(doorCalls.map((c) => c.projectId)).toEqual(["p1", "p2"]);
  });

  it("stopScheduler returns at once while a run is going and while a read never answers; no timer is left", async () => {
    begin();
    await minutes(2);
    expect(doorCalls).toHaveLength(1);
    await holder.stopScheduler();
    expect(vi.getTimerCount()).toBe(0);
    // A read that never answers.
    doorCalls[0]!.end({ state: "finished" });
    await advance(0);
    hungReads.add("p1");
    holder = new ProfileChecks(deps);
    begin();
    await minutes(3);
    await holder.stopScheduler();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a schedules file that cannot be read, or a newer one: no item of that project; the others go on; one note per project until it reads again", async () => {
    projects = ["p1", "p2", "p3"];
    unreadableFile.set("p1", new Error("The scheduled checks of this project could not be read"));
    unreadableFile.set("p3", new SchedulesNewerError());
    schedules.set("p2", [sch("s2")]);
    begin();
    await minutes(2);
    expect(doorCalls.map((c) => c.projectId)).toEqual(["p2"]);
    doorCalls[0]!.end({ state: "finished" });
    await advance(0);
    await minutes(30);
    expect(doorCalls).toHaveLength(1);
    const fileNotes = () => notes.filter((n) => n === "profile checks: a project's scheduled checks could not be read; none of them runs");
    expect(fileNotes()).toHaveLength(2);
    unreadableFile.delete("p1");
    await minutes(1);
    expect(doorCalls.map((c) => c.projectId)).toEqual(["p2", "p1"]);
    doorCalls[1]!.end({ state: "finished" });
    unreadableFile.set("p1", new Error("again"));
    await minutes(2);
    expect(fileNotes()).toHaveLength(3);
  });

  it("checkNow while held answers 409 CHECK_HELD and writes nothing", async () => {
    begin();
    for (const [on, hold] of [
      [() => heldIn.add("p1"), "busy"],
      [() => runsOf.set("p1", [{ state: "interrupted" }]), "run-waiting"],
      [() => (mode = "read-only"), "read-only"],
      [() => rulesUnreadable.add("p1"), "rules-unreadable"],
    ] as const) {
      heldIn.clear();
      runsOf.clear();
      rulesUnreadable.clear();
      mode = "read-write";
      on();
      const err = await holder.checkNow(state, session, "p1", "s1").catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ApiError);
      expect(err).toMatchObject({ status: 409, code: "CHECK_HELD", reason: hold, message: SCHEDULED_CHECK_TEXT.held[hold] });
    }
    expect(doorCalls).toEqual([]);
    expect(writes).toEqual([]);
  });

  it.each(["s1", "s2"])("Check now for s1 observes which schedule changed during its read (%s)", async (edited) => {
    schedules.set("p1", [sch("s1"), sch("s2")]);
    holder = new ProfileChecks({
      ...deps,
      listSchedules: async (r, pid) => {
        const saved = await deps.listSchedules(r, pid);
        holder.itemsChanged(pid, edited);
        return saved;
      },
    });
    begin();
    const request = holder.checkNow(state, session, "p1", "s1");
    if (edited === "s1") {
      await expect(request).rejects.toMatchObject({ code: "CHECK_HELD", reason: "busy" });
      expect(writes).toEqual([]);
    } else {
      await expect(request).resolves.toEqual({ runId: "run-1" });
      expect(attempts()).toHaveLength(1);
    }
  });

  it("simultaneous Check now requests for different schedules of one project claim one start", async () => {
    schedules.set("p1", [sch("s1"), sch("s2")]);
    let release!: () => void;
    const both = new Promise<void>((r) => (release = r));
    let reads = 0;
    holder = new ProfileChecks({
      ...deps,
      projectPolicy: async (r, pid) => {
        if (++reads === 2) release();
        await both;
        return deps.projectPolicy(r, pid);
      },
    });
    begin();
    const one = holder.checkNow(state, session, "p1", "s1");
    const two = holder.checkNow(state, session, "p1", "s2");
    const answers = await Promise.allSettled([one, two]);
    expect(answers.filter((a) => a.status === "fulfilled")).toHaveLength(1);
    expect(answers.filter((a) => a.status === "rejected")).toMatchObject([{ reason: { code: "CHECK_HELD", reason: "busy" } }]);
    expect(doorCalls).toHaveLength(1);
    expect(attempts()).toHaveLength(1);
    doorCalls[0]!.end();
    await advance(0);
    expect(holder.memory().going).toBe(0);
  });

  it("checkNow starts the check with trigger now, counts for the core, and refuses a second while it runs", async () => {
    begin();
    const r = await holder.checkNow(state, session, "p1", "s1");
    expect(r).toEqual({ runId: "run-1" });
    expect(doorCalls[0]!.how?.startedBy).toBe("schedule");
    expect(attempts()).toEqual([{ op: "attempt", projectId: "p1", id: "s1", trigger: "now", runId: "run-1" }]);
    expect(holder.running("p1", "s1")).toBe(true);
    await expect(holder.checkNow(state, session, "p1", "s1")).rejects.toMatchObject({ status: 409, code: "CHECK_HELD", reason: "busy" });
    doorCalls[0]!.end({ state: "finished" });
    await advance(0);
    // The schedule was due (30 days since it was set), but Check now counted: no scheduled run within the day.
    await minutes(60);
    expect(doorCalls).toHaveLength(1);
    // A refusal at the door is recorded with trigger now, and the refusal itself is answered.
    doorError = new PolicyDeniedError("Protocol expired on 2026-12-01", { action: "capture" } as never);
    await expect(holder.checkNow(state, session, "p1", "s1")).rejects.toBeInstanceOf(PolicyDeniedError);
    expect(writes.at(-1)).toMatchObject({ op: "outcome", trigger: "now", outcome: { kind: "refused", reason: "Protocol expired on 2026-12-01" } });
    await expect(holder.checkNow(state, session, "p1", "nope")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("every note the holder writes is fixed text: no project, address, handle, title or reason", async () => {
    projects = ["p1", "p2"];
    unreadableFile.set("p2", new Error("p2 @handle.s1 Title of s1"));
    denyWrites = true;
    begin();
    await minutes(2);
    doorCalls[0]!.end({ state: "failed", errorCode: "POLICY_DENIED", report: failedReport("POLICY_DENIED", "Protocol expired") });
    await advance(0);
    const fixed = new Set([
      "profile checks: a project's scheduled checks could not be read; none of them runs",
      "profile checks: a check could not be recorded, because the project's rules cannot be read",
    ]);
    expect(notes.length).toBeGreaterThan(0);
    for (const n of notes) expect(fixed.has(n), n).toBe(true);
  });
});

describe("the one door, and a lock during a read", () => {
  it("nothing else in the service starts a profile capture with startedBy schedule", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") ? [join(dir, e.name)] : []));
    const users = files(here).filter((f) => /startedBy:\s*"schedule"/.test(readFileSync(f, "utf8")));
    expect(users.map((f) => relative(here, f))).toEqual(["profile-checks.ts"]);
  });

  it("a project locked while its schedules are being read gives the core nothing of it", async () => {
    projects = ["p1", "p2"];
    schedules.set("p2", [sch("s2")]);
    schedules.set("p1", [sch("s1", { lastAttempt: { at: iso(T0), trigger: "scheduled" } })]);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const read = deps.listSchedules;
    holder = new ProfileChecks({
      ...deps,
      listSchedules: async (r, pid) => {
        if (pid === "p2") await gate;
        return read(r, pid);
      },
    });
    begin();
    await minutes(2);
    // The pass waits on p2's read; the project is locked meanwhile.
    locked.add("p2");
    holder.forgetProject("p2");
    release();
    await advance(0);
    await minutes(3);
    expect(doorCalls).toEqual([]);
    expect(holder.memory().core.groups).not.toContain("p2");
    expect(holder.nextDueAt(sch("s2"), "p2")).toBeUndefined();
  });

  it("a project that counts as locked once its read has come back is left out by the holder itself, before the core is told", async () => {
    projects = ["p1", "p2"];
    // Dated in the future: the core would pin it (a mark of p2) if the item reached it.
    schedules.set("p2", [sch("s2", { lastAttempt: { at: iso(T0 + 5 * DAY), trigger: "scheduled" } })]);
    schedules.set("p1", [sch("s1", { lastAttempt: { at: iso(T0), trigger: "scheduled" } })]);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const read = deps.listSchedules;
    holder = new ProfileChecks({
      ...deps,
      listSchedules: async (r, pid) => {
        const out = await read(r, pid);
        if (pid === "p2") await gate;
        return out;
      },
    });
    begin();
    await minutes(2);
    locked.add("p2"); // the lock is marked; forgetProject has not come yet
    release();
    await advance(0);
    expect(holder.memory().core.groups).not.toContain("p2");
    expect(holder.memory().core.keys.some((k) => k.startsWith("p2"))).toBe(false);
  });

  it("checkNow of a locked project answers 423 before anything; nothing is read, started or counted", async () => {
    begin();
    locked.add("p1");
    reads = [];
    await expect(holder.checkNow(state, session, "p1", "s1")).rejects.toMatchObject({ status: 423, code: "PROJECT_LOCKED" });
    expect(reads).toEqual([]);
    expect(doorCalls).toEqual([]);
    expect(holder.memory().core).toEqual({ groups: [], keys: [] });
  });
});

describe("the holder's own guards (Ruling R837 (6), (7))", () => {
  it("Check now counts as an attempt for the due time even when its attempt could not be recorded", async () => {
    // The record is refused (the schedule's lastAttempt is never written): only the core's own count keeps it from
    // running again at the first pass.
    denyWrites = true;
    begin();
    await holder.checkNow(state, session, "p1", "s1");
    expect(attempts()).toHaveLength(1);
    expect(schedules.get("p1")![0]!.lastAttempt).toBeUndefined();
    doorCalls[0]!.end({ state: "finished" });
    await advance(0);
    await minutes(120);
    expect(doorCalls).toHaveLength(1);
  });

  it("a project locked after the pass looked at it, before the check starts: nothing is started or written", async () => {
    // The lock lands while the pass asks for the project's rules (the last await before the start).
    const policy = deps.projectPolicy;
    holder = new ProfileChecks({
      ...deps,
      projectPolicy: async (r, pid) => {
        locked.add(pid);
        return policy(r, pid);
      },
    });
    begin();
    await minutes(3);
    expect(doorCalls).toEqual([]);
    expect(writes).toEqual([]);
  });

  it("a run told as cut records nothing, even with its project unlocked and the library still open", async () => {
    begin();
    await minutes(2);
    expect(attempts()).toHaveLength(1);
    doorCalls[0]!.end({ cut: true, state: "downloading" });
    await advance(0);
    expect(outcomes()).toEqual([]);
    expect(holder.memory().going).toBe(0);
  });

  it("Check now in one project starts while another project's scheduled check runs; a due check of it does not (one UNATTENDED start at a time)", async () => {
    projects = ["p1", "p2"];
    schedules.set("p2", [sch("s2")]);
    begin();
    await minutes(2);
    expect(doorCalls.map((c) => c.projectId)).toEqual(["p1"]);
    // p2's check is due too, but waits while p1's scheduled check runs.
    await minutes(30);
    expect(doorCalls.map((c) => c.projectId)).toEqual(["p1"]);
    // The person's own "Check now" in p2 is not held by it.
    expect(await holder.checkNow(state, session, "p2", "s2")).toEqual({ runId: "run-2" });
    expect(doorCalls.map((c) => c.projectId)).toEqual(["p1", "p2"]);
    expect(attempts().map((a) => [a.projectId, a.trigger])).toEqual([
      ["p1", "scheduled"],
      ["p2", "now"],
    ]);
  });
});

describe("a run that went on after a library move (Ruling R837 (3))", () => {
  /** The library open again after a move (the same library id) or another library (another id). */
  const reopened = (id: string): Session =>
    ({
      get lib() {
        return { mode, root: `/${id}-moved`, id };
      },
      repo,
      closing: new AbortController(),
    }) as unknown as Session;

  it("its end is recorded in the same library, open where it was moved; in another library nothing is recorded", async () => {
    begin();
    await minutes(2);
    (state as { session: Session }).session = reopened("lib");
    doorCalls[0]!.end({ state: "finished" });
    await advance(0);
    expect(outcomes()).toEqual([{ kind: "completed", at: expect.any(String), runId: "run-1", created: 0, removed: 0, back: 0, edited: 0, notSaved: 0 }]);
    expect(holder.memory().going).toBe(0);
  });

  it("told while another library is open: nothing is recorded, and the guard is freed", async () => {
    begin();
    await minutes(2);
    (state as { session: Session }).session = reopened("other-library");
    doorCalls[0]!.end({ state: "finished" });
    await advance(0);
    expect(outcomes()).toEqual([]);
    expect(holder.memory().going).toBe(0);
  });

  it("a continuation that did not begin again reads interrupted: nothing is recorded (it waits for Resume downloads)", async () => {
    begin();
    await minutes(2);
    doorCalls[0]!.end({ state: "interrupted" });
    await advance(0);
    expect(outcomes()).toEqual([]);
    expect(holder.memory().going).toBe(0);
  });
});

describe("FR-942: the writes a library move waits for (Ruling R1101)", () => {
  /** What the promise has settled to so far (undefined while it is pending). */
  function resultOf<T>(p: Promise<T>): () => T | undefined {
    let r: T | undefined;
    void p.then((v) => (r = v));
    return () => r;
  }
  /** A write of the holder's that waits for `go()` before it is made (by the stand-in library above). */
  function heldWrite(kind: "recordScheduleAttempt" | "recordScheduleOutcome") {
    let go!: () => void;
    const gate = new Promise<void>((r) => (go = r));
    const write = deps[kind] as (...a: unknown[]) => Promise<unknown>;
    const held = async (...a: unknown[]) => {
      await gate;
      return write(...a);
    };
    return { [kind]: held, go } as unknown as Partial<ProfileCheckDeps> & { go(): void };
  }
  const moving = (on: boolean) => void ((state as unknown as { moving: boolean }).moving = on);

  it("the attempt's write, from the door's answer until it is written: a move waits for it, and it is the service's background work (state.idle() waits for it)", async () => {
    const { go, ...attempt } = heldWrite("recordScheduleAttempt");
    holder = new ProfileChecks({ ...deps, ...attempt });
    begin();
    await minutes(2);
    expect(doorCalls).toHaveLength(1);
    expect(attempts()).toEqual([]);
    expect(tracked.size).toBe(1);
    moving(true);
    await holder.stopScheduler();
    const waited = resultOf(holder.settleWrites(10_000, session));
    await advance(5_000);
    expect(waited()).toBeUndefined();
    go();
    await advance(0);
    expect(attempts()).toHaveLength(1);
    expect(waited()).toBe(true);
    expect(tracked.size).toBe(0);
  });

  it("the end, from its end told until its outcome is written and the guard freed", async () => {
    const { go, ...outcome } = heldWrite("recordScheduleOutcome");
    holder = new ProfileChecks({ ...deps, ...outcome });
    begin();
    await minutes(2);
    expect(attempts()).toHaveLength(1);
    doorCalls[0]!.end({ state: "finished" });
    moving(true);
    await holder.stopScheduler();
    const waited = resultOf(holder.settleWrites(10_000, session));
    await advance(5_000);
    expect(waited()).toBeUndefined();
    expect(holder.running("p1", "s1")).toBe(true);
    go();
    await advance(0);
    expect(outcomes()).toHaveLength(1);
    expect(holder.running("p1", "s1")).toBe(false);
    expect(waited()).toBe(true);
  });

  it("a check refused at the door: its outcome's write", async () => {
    doorError = new PolicyDeniedError("Protocol expired on 2026-12-01", { action: "capture" } as never);
    const { go, ...outcome } = heldWrite("recordScheduleOutcome");
    holder = new ProfileChecks({ ...deps, ...outcome });
    begin();
    await minutes(2);
    expect(doorCalls).toHaveLength(1);
    expect(outcomes()).toEqual([]);
    moving(true);
    await holder.stopScheduler();
    const waited = resultOf(holder.settleWrites(10_000, session));
    await advance(5_000);
    expect(waited()).toBeUndefined();
    go();
    await advance(0);
    expect(outcomes()).toEqual([{ kind: "refused", at: expect.any(String), reason: "Protocol expired on 2026-12-01" }]);
    expect(waited()).toBe(true);
  });

  it("the writes are read again until there are none: an end told while the move waits for the attempt is waited for too", async () => {
    const { go: attemptGo, ...attempt } = heldWrite("recordScheduleAttempt");
    const { go: outcomeGo, ...outcome } = heldWrite("recordScheduleOutcome");
    holder = new ProfileChecks({ ...deps, ...attempt, ...outcome });
    begin();
    await minutes(2);
    moving(true);
    await holder.stopScheduler();
    const waited = resultOf(holder.settleWrites(10_000, session));
    await advance(1_000);
    // Told after the wait began (as a run the drain let finish its last video); its outcome is written after the attempt.
    doorCalls[0]!.end({ state: "finished" });
    attemptGo();
    await advance(1_000);
    expect(attempts()).toHaveLength(1);
    expect(outcomes()).toEqual([]);
    expect(waited()).toBeUndefined();
    outcomeGo();
    await advance(0);
    expect(outcomes()).toHaveLength(1);
    expect(waited()).toBe(true);
  });

  it("a write that does not end in its time: the wait answers false and closes nothing (a write begun later is made)", async () => {
    const { go, ...attempt } = heldWrite("recordScheduleAttempt");
    holder = new ProfileChecks({ ...deps, ...attempt });
    begin();
    await minutes(2);
    moving(true);
    await holder.stopScheduler();
    const waited = resultOf(holder.settleWrites(10_000, session));
    await advance(9_999);
    expect(waited()).toBeUndefined();
    await advance(1);
    expect(waited()).toBe(false);
    go();
    doorCalls[0]!.end({ state: "finished" });
    await advance(0);
    expect(attempts()).toHaveLength(1);
    expect(outcomes()).toHaveLength(1);
  });

  it("once a move has waited, no write of a check begins while it is under way, until the checks are started again", async () => {
    begin();
    await minutes(2);
    expect(attempts()).toHaveLength(1);
    moving(true);
    await holder.stopScheduler();
    expect(await holder.settleWrites(10_000, session)).toBe(true);
    // None can begin then in the service (the scheduler is stopped, the runs halted); one that did is refused, with a note.
    doorCalls[0]!.end({ state: "finished" });
    await advance(0);
    expect(outcomes()).toEqual([]);
    expect(notes).toContain("profile checks: a check could not be recorded");
    expect(holder.memory().going).toBe(0);
    // The move refused, or the library opened at its new place: the checks start again, and their writes are made.
    holder.startScheduler(state, session);
    await holder.checkNow(state, session, "p1", "s1");
    expect(attempts()).toHaveLength(2);
    // Only while the move is under way: one that ended without starting the checks again stops nothing.
    await holder.stopScheduler();
    expect(await holder.settleWrites(10_000, session)).toBe(true);
    moving(false);
    doorCalls[1]!.end({ state: "finished" });
    await advance(0);
    expect(outcomes()).toHaveLength(1);
  });

  /** The library `session` is closed (its folder gone: a write there never returns) and the library `next` is opened. */
  async function switchTo(next: { root: string; id: string }): Promise<Session> {
    await holder.stopScheduler();
    (session as unknown as { closing: AbortController }).closing.abort();
    const s = { lib: { mode: "read-write", ...next }, repo, closing: new AbortController() } as unknown as Session;
    (state as unknown as { session: Session }).session = s;
    holder.startScheduler(state, s);
    return s;
  }

  it("only the moved library's writes: a write hung in another library, closed since, does not hold a move of the library open now", async () => {
    holder = new ProfileChecks({ ...deps, recordScheduleAttempt: () => new Promise<never>(() => {}) });
    begin();
    await minutes(2);
    expect(doorCalls).toHaveLength(1);
    const other = await switchTo({ root: "/y", id: "other" });
    moving(true);
    await holder.stopScheduler();
    const waited = resultOf(holder.settleWrites(10_000, other));
    await advance(0);
    expect(waited()).toBe(true);
  });

  it("a write of an earlier opening of the same folder is waited for: it would land in the folder being copied", async () => {
    holder = new ProfileChecks({ ...deps, recordScheduleAttempt: () => new Promise<never>(() => {}) });
    begin();
    await minutes(2);
    expect(doorCalls).toHaveLength(1);
    const again = await switchTo({ root: "/x", id: "lib" });
    moving(true);
    await holder.stopScheduler();
    const waited = resultOf(holder.settleWrites(10_000, again));
    await advance(9_999);
    expect(waited()).toBeUndefined();
    await advance(1);
    expect(waited()).toBe(false);
  });

  it("the end of a run continued after a move is a write into the moved library: a move of it waits for it", async () => {
    const { go, ...outcome } = heldWrite("recordScheduleOutcome");
    holder = new ProfileChecks({ ...deps, ...outcome });
    begin();
    await minutes(2);
    expect(attempts()).toHaveLength(1);
    // The library was moved while the run was halted (not ended): it is open at its new place, and the run went on there.
    await holder.stopScheduler();
    const moved = { lib: { mode: "read-write", root: "/y", id: "lib" }, repo, closing: new AbortController() } as unknown as Session;
    (state as unknown as { session: Session }).session = moved;
    holder.startScheduler(state, moved);
    doorCalls[0]!.end({ state: "finished" });
    // A move of the library at its new place.
    moving(true);
    await holder.stopScheduler();
    const waited = resultOf(holder.settleWrites(10_000, moved));
    await advance(5_000);
    expect(waited()).toBeUndefined();
    go();
    await advance(0);
    expect(outcomes()).toHaveLength(1);
    expect(waited()).toBe(true);
  });

  it("a run refused at its own start, after the door's last check: no attempt is written, and none is left under way", async () => {
    holder = new ProfileChecks({
      ...deps,
      startProfileRun: async (_st, _s, _projectId, _url, _opts, how) => {
        how?.beforeStart?.();
        throw new PolicyDeniedError("Protocol expired on 2026-12-01", { action: "capture" } as never);
      },
    });
    begin();
    await minutes(2);
    expect(outcomes()).toEqual([{ kind: "refused", at: expect.any(String), reason: "Protocol expired on 2026-12-01" }]);
    expect(attempts()).toEqual([]);
    moving(true);
    await holder.stopScheduler();
    const waited = resultOf(holder.settleWrites(10_000, session));
    await advance(0);
    expect(waited()).toBe(true);
  });

  it("a project locked between the door's last check and its answer: no attempt is written, and none is left under way", async () => {
    let answer!: () => void;
    const answered = new Promise<void>((r) => (answer = r));
    holder = new ProfileChecks({
      ...deps,
      // The run starts (the door's last check, `beforeStart`, passed); the door's answer reaches the holder only later.
      startProfileRun: async (...a: Parameters<ProfileCheckDeps["startProfileRun"]>) => {
        const run = await deps.startProfileRun(...a);
        await answered;
        return run;
      },
    });
    begin();
    await minutes(2);
    expect(doorCalls).toHaveLength(1);
    locked.add("p1");
    holder.forgetProject("p1");
    answer();
    await advance(0);
    expect(attempts()).toEqual([]);
    moving(true);
    await holder.stopScheduler();
    const waited = resultOf(holder.settleWrites(10_000, session));
    await advance(0);
    expect(waited()).toBe(true);
  });

  it("the attempt is a write under way from the door's answer, in the same step: a move whose wait begins as the door answers waits for it, and it is written", async () => {
    let answer!: () => void;
    const answered = new Promise<void>((r) => (answer = r));
    holder = new ProfileChecks({
      ...deps,
      // The run starts (the door's last check, `beforeStart`, passed), and the door's answer reaches the holder only later.
      startProfileRun: async (...a: Parameters<ProfileCheckDeps["startProfileRun"]>) => {
        const run = await deps.startProfileRun(...a);
        await answered;
        return run;
      },
    });
    begin();
    await minutes(2);
    expect(doorCalls).toHaveLength(1);
    moving(true);
    await holder.stopScheduler();
    answer();
    // In the same step as the door's answer: the holder's continuation (the attempt's write) has not run yet.
    const waited = resultOf(holder.settleWrites(10_000, session));
    await advance(0);
    expect(waited()).toBe(true);
    expect({ attempts: attempts().length, notes: notes.filter((n) => n.includes("could not be recorded")) }).toEqual({ attempts: 1, notes: [] });
  });
});

describe("FR-939: an attempt without an outcome takes it from its run's journal", () => {
  const COUNTS = { created: 2, removed: 1, back: 0, edited: 3, notSaved: 1 };
  const ATTEMPT = iso(T0 - 60 * MIN);
  const ENDED = iso(T0 - 50 * MIN);
  const waiting = (extra: Partial<ProfileSchedule> = {}) => sch("s1", { lastAttempt: { at: ATTEMPT, trigger: "scheduled", runId: "old-run" }, ...extra });
  const ran = (run: Record<string, unknown>, updatedAt = ENDED) => void journal.set("p1", [{ runId: "old-run", record: { updatedAt, run } }]);
  /** The scheduler started, and the background work of the opening over (no tick of the core has come yet). */
  const opened = async () => {
    begin();
    await advance(0);
    expect(tracked.size).toBe(0);
    expect(doorCalls).toEqual([]);
  };

  it("each way a run ends, as its journal says it; once; a run whose end the journal does not say is left as it is", async () => {
    const table: Array<[Record<string, unknown>, ScheduledCheckOutcome | undefined]> = [
      [{ state: "finished", counts: COUNTS }, { kind: "completed", at: ENDED, runId: "old-run", ...COUNTS }],
      [{ state: "stopped", reason: "x" }, { kind: "stopped", at: ENDED, runId: "old-run" }],
      [{ state: "paused-disk", reason: "x" }, { kind: "paused", at: ENDED, runId: "old-run" }],
      [{ state: "failed", errorCode: "LOGIN_REQUIRED", reason: "x" }, { kind: "failed", at: ENDED, code: "LOGIN_REQUIRED" }],
      [{ state: "failed", errorCode: "POLICY_DENIED", reason: "Protocol expired" }, { kind: "refused", at: ENDED, reason: "Protocol expired" }],
      // A run without its counts (the last part of it was not the whole).
      [{ state: "finished" }, undefined],
      // A run a researcher resumed, or stopped after it was interrupted, or an older build's line: not the check's own end.
      ...[{ state: "finished", counts: COUNTS }, { state: "failed", errorCode: "LOGIN_REQUIRED" }, { state: "stopped" }, { state: "paused-disk" }].map(
        (run): [Record<string, unknown>, undefined] => [{ ...run, byItself: undefined }, undefined],
      ),
      [{ state: "downloading" }, undefined],
      [{ state: "waiting" }, undefined],
      [{ state: "queued" }, undefined],
    ];
    for (const [run, outcome] of table) {
      writes = [];
      schedules.set("p1", [waiting()]);
      ran({ byItself: true, ...run });
      await opened();
      expect(outcomes(), JSON.stringify(run)).toEqual(outcome ? [outcome] : []);
      await opened();
      expect(outcomes(), "again").toHaveLength(outcome ? 1 : 0);
    }
  });

  it("only an older attempt's outcome there: replaced; the clock set back since: dated as its attempt, so that it is not read as unfinished again", async () => {
    schedules.set("p1", [waiting({ lastOutcome: { kind: "failed", at: iso(T0 - 2 * DAY), code: "LOGIN_REQUIRED" } })]);
    ran({ state: "finished", counts: COUNTS, byItself: true }, iso(T0 - 2 * HOUR));
    await opened();
    expect(outcomes()).toEqual([{ kind: "completed", at: ATTEMPT, runId: "old-run", ...COUNTS }]);
    await opened();
    expect(outcomes()).toHaveLength(1);
    // A failure carries no run id: its date alone says that the attempt has its outcome.
    writes = [];
    schedules.set("p1", [waiting()]);
    ran({ state: "failed", errorCode: "LOGIN_REQUIRED", byItself: true }, iso(T0 - 2 * HOUR));
    await opened();
    await opened();
    expect(outcomes()).toEqual([{ kind: "failed", at: ATTEMPT, code: "LOGIN_REQUIRED" }]);
  });

  /** The journal's read, held until `go()`. */
  function heldRead() {
    let go!: () => void;
    const gate = new Promise<void>((r) => (go = r));
    holder = new ProfileChecks({
      ...deps,
      readRuns: async (...a) => {
        await gate;
        return deps.readRuns(...a);
      },
    });
    return go;
  }

  it("a newer check that begins and ends while the journal is read keeps its outcome", async () => {
    const go = heldRead();
    schedules.set("p1", [waiting()]);
    ran({ state: "finished", counts: COUNTS, byItself: true });
    begin();
    await advance(0);
    const newer: ScheduledCheckOutcome = { kind: "stopped", at: iso(T0), runId: "new-run" };
    schedules.set("p1", [sch("s1", { lastAttempt: { at: iso(T0 - MIN), trigger: "now", runId: "new-run" }, lastOutcome: newer })]);
    go();
    await advance(0);
    expect(tracked.size).toBe(0);
    expect(schedules.get("p1")![0]!.lastOutcome).toEqual(newer);
  });

  it("a library move waits for a recovered outcome being written; one that has closed the checks' writes meanwhile has the rest left for the next opening, without a note for each", async () => {
    let go!: () => void;
    const gate = new Promise<void>((r) => (go = r));
    holder = new ProfileChecks({ ...deps, recordScheduleOutcome: async (...a) => (await gate, deps.recordScheduleOutcome(...a)) });
    const moving = (on: boolean) => void ((state as unknown as { moving: boolean }).moving = on);
    schedules.set("p1", [waiting()]);
    ran({ state: "finished", counts: COUNTS, byItself: true });
    begin();
    await advance(0);
    moving(true);
    await holder.stopScheduler();
    let waited: boolean | undefined;
    void holder.settleWrites(10_000, session).then((v) => (waited = v));
    await advance(5_000);
    expect(waited).toBeUndefined();
    go();
    await advance(0);
    expect([waited, outcomes().length]).toEqual([true, 1]);

    moving(false);
    writes = [];
    notes = [];
    const read = heldRead();
    const ids = ["a", "b", "c"];
    schedules.set("p1", ids.map((id) => sch(id, { lastAttempt: { at: ATTEMPT, trigger: "scheduled", runId: id } })));
    journal.set("p1", ids.map((runId) => ({ runId, record: { updatedAt: ENDED, run: { state: "finished", counts: COUNTS, byItself: true } } })));
    begin();
    await advance(0);
    moving(true);
    await holder.stopScheduler();
    expect(await holder.settleWrites(10_000, session)).toBe(true);
    read();
    await advance(0);
    expect([writes, notes.filter((n) => n.includes("could not be recorded"))]).toEqual([[], []]);
    moving(false);
    await opened();
    expect(outcomes()).toHaveLength(3);
  });

  it("nothing is read of a journal, and nothing written, where every attempt has its outcome", async () => {
    schedules.set("p1", [waiting({ lastOutcome: { kind: "refused", at: ENDED, reason: "x" } }), sch("s2")]);
    ran({ state: "finished", counts: COUNTS, byItself: true });
    await opened();
    expect([journalReads, writes]).toEqual([0, []]);
  });

  it("nothing is written into a library open for reading only, a locked project, or one whose rules cannot be read; the unlock recovers it", async () => {
    schedules.set("p1", [waiting()]);
    ran({ state: "finished", counts: COUNTS, byItself: true });
    mode = "read-only";
    begin();
    holder.projectOpened("p1");
    await advance(0);
    expect([journalReads, writes]).toEqual([0, []]);
    mode = "read-write";
    rulesUnreadable.add("p1");
    await opened();
    expect(writes).toEqual([]);
    rulesUnreadable.clear();
    locked.add("p1");
    reads = [];
    await opened();
    expect([reads, writes]).toEqual([[], []]);
    locked.clear();
    holder.projectOpened("p1");
    await advance(0);
    expect(outcomes()).toEqual([{ kind: "completed", at: ENDED, runId: "old-run", ...COUNTS }]);
  });

  it("a check still going when its library is opened again (a move) writes its own outcome: none is taken from the journal", async () => {
    begin();
    await minutes(2);
    expect(attempts()).toHaveLength(1);
    journal.set("p1", [{ runId: "run-1", record: { updatedAt: iso(Date.now()), run: { state: "finished", counts: COUNTS, byItself: true } } }]);
    begin();
    await advance(0);
    expect(outcomes()).toEqual([]);
    doorCalls[0]!.end();
    await advance(0);
    expect(outcomes()).toHaveLength(1);
  });
});
