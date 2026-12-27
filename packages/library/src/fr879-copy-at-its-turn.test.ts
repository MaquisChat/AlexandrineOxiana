/**
 * FR-879 (decision 38 (b), task 3, the transcription half): a recording of an encrypted project that waits for its turn
 * (one transcription at a time) has no unencrypted copy yet. The copy is written only once the turn is granted, just
 * before the job's own process starts; a job that never gets its turn (a lock, a stop, a close, a destruction of the
 * recording) never writes one. The turn is given back on every way out, also when the copy itself fails.
 *
 * The job processes are stand-ins the test drives (frames pushed by hand, the exit decided by the test). The slot is the
 * real one, which the test itself holds where a job must wait. Every test has a temporary place of its own (TMPDIR), so
 * that tests running side by side do not meet in one private folder.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { basename, join, relative, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, SourceFile } from "@ao/core";
import { PASS, OPEN_GOV, addSource, makeKit, makeProject, scratchFile, type Kit } from "./export/test-kit.js";
import { beginDestruction, coverPlan, endDestruction, endJobsOn } from "./destroy-jobs.js";
import { parseJobJournal } from "./job-journal.js";
import { acquireSlot, jobProcessSeams, resetSlotsForTest, type JobProcess, type JobProcessExit, type JobProcessLauncher, type JobProcessRequest, type OneJobEvent } from "./job-process.js";
import { ProjectLockedError } from "./repo/errors.js";
import { decryptBytes, encryptBytes } from "./repo/io.js";
import { projectDataKey } from "./repo/repo.js";
import { destroyRaw } from "./retention.js";
import { heldTemp } from "./tmp-registry.js";
import { transcriptionJob } from "./transcription-jobs.js";
import { JobEndedByDestructionError, LOCK_CANCEL_BOUND_MS, WorkerClient, WorkerJobError, WorkerUnavailableError, type JobResult, type WorkerJob } from "./worker-client.js";
import { ownTempPlace, type OwnTempPlace } from "./working-copies-testing.js";

/** Test seam around each atomic copy (the input's decryption is the only one of a transcription's run before its end). */
const copySeam = vi.hoisted(() => ({
  /** Every copy asked for, by its destination, in order. */
  asked: [] as string[],
  before: undefined as undefined | ((src: string, dest: string) => Promise<void>),
  after: undefined as undefined | ((src: string, dest: string) => Promise<void>),
}));
vi.mock("./fs/atomic.js", async (orig) => {
  const real = await orig<typeof import("./fs/atomic.js")>();
  return {
    ...real,
    copyFileAtomic: async (...a: Parameters<typeof real.copyFileAtomic>) => {
      copySeam.asked.push(a[1]);
      await copySeam.before?.(a[0], a[1]);
      const r = await real.copyFileAtomic(...a);
      await copySeam.after?.(a[0], a[1]);
      return r;
    },
  };
});

/** `renameSync` fails with EPERM for a source path this matches (a work folder that cannot be moved aside). */
const renameSeam = vi.hoisted(() => ({ fails: undefined as undefined | ((from: string) => boolean), refused: 0 }));
vi.mock("node:fs", async (orig) => {
  const real = await orig<typeof import("node:fs")>();
  const renameSync = ((from: unknown, to: unknown) => {
    if (renameSeam.fails?.(String(from))) {
      renameSeam.refused++;
      throw Object.assign(new Error("EPERM: operation not permitted, rename"), { code: "EPERM" });
    }
    return real.renameSync(from as string, to as string);
  }) as typeof real.renameSync;
  return { ...real, default: { ...real, renameSync }, renameSync };
});

const IN_MARK = "FR879-input-audio-Hq2Lm6";
const OUT_MARK = "FR879-output-words-Vd8Pn3";
const TEXTS = {
  "segments.json": JSON.stringify([{ start: 0, end: 1, text: OUT_MARK }]),
  "transcript.vtt": `WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n${OUT_MARK}\n`,
};

let kit: Kit;
let files: string;
let temp: OwnTempPlace;
let endpoint: { baseUrl: string; token: string };
/** Every request the long-lived helper's stand-in got. */
let httpRequests: string[];
const cleanups: Array<() => Promise<void> | void> = [];

async function until(fn: () => boolean | Promise<boolean>, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** `p`, or "late" when it has not settled within `ms`. */
const within = <T>(p: Promise<T>, ms: number): Promise<T | "late"> => Promise.race([p, new Promise<"late">((r) => setTimeout(() => r("late"), ms))]);

/** Whether the one transcription slot is free now (taken and given back at once when it is; never left taken). */
async function slotFree(ms = 100): Promise<boolean> {
  const ac = new AbortController();
  let late = false;
  const got = acquireSlot(ac.signal).then(
    (r) => {
      if (late) r();
      return r;
    },
    () => undefined,
  );
  const r = await within(got, ms);
  if (r === "late") {
    late = true;
    ac.abort(new Error("probe"));
    return false;
  }
  r?.();
  return r !== undefined;
}

/** The slot, taken by the test (as another transcription would hold it); given back by the test, or at its end. */
async function holdSlot(): Promise<() => void> {
  const release = await acquireSlot(new AbortController().signal);
  cleanups.push(release);
  return release;
}

/** The helper jobs' work folders: a plain project's in `.tmp`, an encrypted project's in the private folder. */
const workPaths = () => [join(kit.lib.root, ".tmp"), temp.copies()].flatMap((d) => (existsSync(d) ? readdirSync(d) : []).filter((n) => n.startsWith("worker-")).map((n) => join(d, n)));
/** The work folders of jobs that wait (or run): each has its process's own temporary folder. */
const withTmp = () => workPaths().filter((d) => existsSync(join(d, "tmp")));
/** The work folders that hold a folder for the unencrypted input. */
const withIn = () => workPaths().filter((d) => existsSync(join(d, "in")));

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

/** Every file under the library's folder, or in the test's temporary place (as "temp/…"), holding one of `marks` in the clear. */
async function plainFiles(marks: string[] = [IN_MARK, OUT_MARK]): Promise<string[]> {
  const found: string[] = [];
  for (const [place, shown] of [[kit.lib.root, ""], [temp.dir, "temp/"]] as const) {
    for (const rel of await walk(place)) {
      const raw = await readFile(join(place, rel)).catch(() => Buffer.alloc(0));
      if (marks.some((m) => raw.includes(m))) found.push(shown + rel);
    }
  }
  return found.sort();
}

/** Every line of a project's job journal, in order (read with the project unlocked). */
async function journalLines(pid: string): Promise<Array<{ id: string; status: string; error?: string; kept: boolean }>> {
  const folder = kit.repo.getProject(pid).folder;
  const raw = await readFile(join(kit.lib.root, folder, "jobs", "journal.jsonl"), "utf8").catch(() => "");
  const key = projectDataKey(kit.repo, pid);
  return raw
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const r = [...parseJobJournal(`${l}\n`, pid, key ? key.key : null).records.values()][0]!;
      return { id: r.id, status: r.status, ...(r.error ? { error: r.error } : {}), kept: r.job !== undefined };
    });
}
const statuses = async (pid: string) => (await journalLines(pid)).map((l) => [l.status, l.error, l.kept]);

/** An encrypted, unlocked project with one sealed recording in the library's work folder. */
async function encrypted(name = "E"): Promise<{ p: Project; input: string }> {
  const p = await makeProject(kit, OPEN_GOV, true, name);
  const { key, keyId } = projectDataKey(kit.repo, p.id)!;
  const input = join(files, `${name}-interview.m4a.enc`);
  await writeFile(input, await encryptBytes(key, keyId, `audio bytes ${IN_MARK} of ${name}`));
  return { p, input };
}

/** A plain project with one recording in the library's work folder. */
async function plain(name = "P"): Promise<{ p: Project; input: string }> {
  const p = await makeProject(kit, OPEN_GOV, false, name);
  const input = join(files, `${name}-interview.m4a`);
  await writeFile(input, `audio bytes ${IN_MARK} of ${name}`);
  return { p, input };
}

let outs = 0;
/** A transcription job (with a finish step, as the app's) on `input`; `finished` counts its finish steps. */
function tjob(input: string, isEncrypted: boolean, over: Partial<WorkerJob> = {}): WorkerJob & { finished: JobResult[] } {
  const finished: JobResult[] = [];
  return { type: "audio.transcribe", input, inputEncrypted: isEncrypted, output: join(files, `out-${++outs}`, "transcript"), params: {}, finish: async (r) => void finished.push(r), finished, ...over };
}

function newClient(launcher: JobProcessLauncher | undefined) {
  const c = new WorkerClient({ repo: kit.repo, worker: endpoint, pollMs: 10, ...(launcher ? { jobProcess: launcher } : {}) });
  const offers: string[] = [];
  c.setReoffer((pid) => void offers.push(pid));
  cleanups.push(() => c.close());
  return { c, offers };
}

/** A run's outcome, never rejecting; `settled` tells whether it has. */
function track<T>(p: Promise<T>) {
  const t = { settled: false, value: undefined as T | unknown, run: undefined as unknown as Promise<T | unknown> };
  t.run = p
    .then(
      (v) => v,
      (e: unknown) => e,
    )
    .finally(() => {
      t.settled = true;
    });
  void t.run.then((v) => (t.value = v));
  return t;
}

interface FakeProc extends JobProcess {
  kills: number;
  request: JobProcessRequest;
  /** What the input file held when `start` was called (undefined: there was no such file). */
  inputAtStart: string | undefined;
  /** The process's own temporary folder existed, and was empty, when `start` was called. */
  tmpAtStart: string[] | undefined;
  /** Sends `accepted` and `done` (the texts in the frame when asked for, else as files) and exits with code 0. */
  finish(): void;
  exit(e?: Partial<JobProcessExit>): void;
}

/** A launcher whose processes the test drives; `auto`: each finishes by itself after that many milliseconds. */
function fakeLauncher(opts: { exitAfterKillMs?: number; auto?: number } = {}) {
  const procs: FakeProc[] = [];
  let pid = 5_000_000;
  let live = 0;
  let most = 0;
  const launcher: JobProcessLauncher & { procs: FakeProc[]; most(): number } = {
    procs,
    most: () => most,
    start(request, o) {
      const queue: Array<OneJobEvent | "eof"> = [];
      const waiting: Array<(e: OneJobEvent | "eof") => void> = [];
      const push = (e: OneJobEvent | "eof") => {
        const w = waiting.shift();
        if (w) w(e);
        else queue.push(e);
      };
      let resolveExit!: (e: JobProcessExit) => void;
      let gone = false;
      const exited = new Promise<JobProcessExit>((r) => (resolveExit = r));
      const read = <T>(fn: () => T): T | undefined => {
        try {
          return fn();
        } catch {
          return undefined;
        }
      };
      const proc: FakeProc = {
        pid: ++pid,
        kills: 0,
        request,
        inputAtStart: read(() => readFileSync(request.input, "utf8")),
        tmpAtStart: read(() => readdirSync(o.tmpDir)),
        exited,
        next: () => (queue.length ? Promise.resolve(queue.shift()!) : new Promise((r) => waiting.push(r))),
        finish: () => {
          if (gone) return;
          push({ event: "accepted", pid: proc.pid });
          if (request.params?.returnText === true) push({ event: "done", result: { output: request.output, meta: {}, texts: { ...TEXTS } } });
          else {
            mkdirSync(request.output, { recursive: true });
            for (const [name, text] of Object.entries(TEXTS)) writeFileSync(join(request.output, name), text);
            push({ event: "done", result: { output: request.output, meta: {} } });
          }
          proc.exit({ code: 0, signal: null });
        },
        exit: (e = {}) => {
          if (gone) return;
          gone = true;
          live--;
          push("eof");
          resolveExit({ code: null, signal: "SIGKILL", startFailed: false, ...e });
        },
        kill: () => {
          proc.kills++;
          if (opts.exitAfterKillMs !== undefined) setTimeout(() => proc.exit(), opts.exitAfterKillMs);
        },
      };
      live++;
      most = Math.max(most, live);
      procs.push(proc);
      if (opts.auto !== undefined) setTimeout(() => proc.finish(), opts.auto);
      return proc;
    },
  };
  cleanups.push(() => procs.forEach((x) => x.exit())); // a failure leaves no run holding the slot
  return launcher;
}

const DESTROY_GOV = `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
  deidentifiedExportsOnly: true
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
retention:
  rawDataDestroyAfter: 2026-12-01
captureMethods: [manual_upload]
`;

async function recording(p: Project): Promise<SourceFile> {
  const given = [{ path: await scratchFile(kit, "interview.mp3", `RAW interview audio bytes ${IN_MARK}`), role: "original" as const, handling: "copy" as const }];
  return addSource(kit, p, { type: "interview", title: "Interview one", identifiable: true, files: given });
}

beforeEach(async () => {
  kit = await makeKit("ao-fr879-");
  temp = ownTempPlace(kit.tmp);
  files = join(kit.lib.root, ".tmp", "test-files");
  await mkdir(files, { recursive: true });
  httpRequests = [];
  const server = createServer((req, res) => {
    httpRequests.push(`${req.method} ${req.url}`);
    req.resume();
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { code: "INTERNAL", message: "no" } }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  endpoint = { baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`, token: "t" };
  cleanups.push(
    () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  );
});

afterEach(async () => {
  copySeam.asked.length = 0;
  copySeam.before = undefined;
  copySeam.after = undefined;
  renameSeam.fails = undefined;
  renameSeam.refused = 0;
  jobProcessSeams.beforeSpawn = undefined;
  jobProcessSeams.afterSpawn = undefined;
  for (const c of cleanups.splice(0).reverse()) await c();
  temp.restore();
  await kit.close();
  // The one slot is shared by every test of the file: a test that leaves it taken fails here, and the slot is freed.
  let free = await slotFree(20);
  for (const end = Date.now() + 3_000; !free && Date.now() < end; free = await slotFree(20)) await pause(20);
  if (!free) {
    resetSlotsForTest();
    throw new Error("the transcription slot was not free after the test (freed now for the tests after it)");
  }
});

describe("FR-879: an encrypted recording gets its unencrypted copy only when its turn has come", () => {
  it("1, 2. while it waits for its turn: no copy, no byte of the recording in the clear; at its turn: the copy, then the process, then the sealed transcript; nothing left, the slot free", async () => {
    const give = await holdSlot();
    const { p, input } = await encrypted();
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    const job = tjob(input, true);
    const t = track(c.submit(p.id, job));
    await until(() => t.settled || withTmp().length === 1);
    await pause(150);
    expect(t.settled).toBe(false);
    expect(await statuses(p.id)).toEqual([["queued", undefined, true]]);
    const [dir] = workPaths();
    expect(dir).toBe(join(temp.copies(), basename(dir!)));
    expect(readdirSync(dir!)).toEqual(["tmp"]);
    expect(readdirSync(join(dir!, "tmp"))).toEqual([]);
    expect(copySeam.asked).toEqual([]);
    expect(await plainFiles()).toEqual([]);
    expect(launcher.procs).toHaveLength(0);

    give();
    await until(() => launcher.procs.length === 1);
    const proc = launcher.procs[0]!;
    // The copy was complete when the process was started, and it is the one the process was given.
    expect(proc.inputAtStart).toBe(`audio bytes ${IN_MARK} of E`);
    expect(proc.request.input).toBe(join(dir!, "in", "E-interview.m4a"));
    expect(proc.tmpAtStart).toEqual([]);
    expect(copySeam.asked).toEqual([proc.request.input]);
    expect(await plainFiles()).toEqual([`temp/${basename(temp.copies())}/${basename(dir!)}/in/E-interview.m4a`]);
    expect(await slotFree()).toBe(false);
    proc.finish();
    const r = (await within(t.run, 5_000)) as JobResult;
    expect(r).toMatchObject({ type: "audio.transcribe", encrypted: true });
    expect(r.files.map((f) => basename(f)).sort()).toEqual(["segments.json", "transcript.vtt"]);
    const { key } = projectDataKey(kit.repo, p.id)!;
    for (const f of r.files) expect(Buffer.from(await decryptBytes(() => key, await readFile(f))).toString("utf8")).toBe(TEXTS[basename(f) as keyof typeof TEXTS]);
    expect(job.finished).toHaveLength(1);
    expect((await statuses(p.id)).map((s) => s[0])).toEqual(["queued", "running", "done"]);
    expect(workPaths()).toEqual([]);
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(true);
  });

  it("3. two transcriptions of encrypted projects: while the first's process runs the second has no copy; it gets it when the first has ended", async () => {
    const a = await encrypted("A");
    const b = await encrypted("B");
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    const first = track(c.submit(a.p.id, tjob(a.input, true)));
    await until(() => launcher.procs.length === 1);
    const second = track(c.submit(b.p.id, tjob(b.input, true)));
    await until(() => second.settled || withTmp().length === 2);
    await pause(150);
    expect(await statuses(b.p.id)).toEqual([["queued", undefined, true]]);
    expect(copySeam.asked).toHaveLength(1);
    expect(withIn()).toHaveLength(1);
    expect((await plainFiles()).map((f) => basename(f))).toEqual(["A-interview.m4a"]);
    launcher.procs[0]!.finish();
    expect(await within(first.run, 5_000)).toMatchObject({ encrypted: true });
    await until(() => launcher.procs.length === 2);
    expect(launcher.procs[1]!.inputAtStart).toBe(`audio bytes ${IN_MARK} of B`);
    expect((await plainFiles()).map((f) => basename(f))).toEqual(["B-interview.m4a"]);
    launcher.procs[1]!.finish();
    expect(await within(second.run, 5_000)).toMatchObject({ encrypted: true });
    expect(launcher.most()).toBe(1);
    expect(await plainFiles()).toEqual([]);
    expect(workPaths()).toEqual([]);
  });

  it("4. a lock while it waits: cancelled-locked and kept, nothing started, no copy ever asked for, the slot untouched", async () => {
    const give = await holdSlot();
    const { p, input } = await encrypted();
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    const t = track(c.submit(p.id, tjob(input, true)));
    await until(() => t.settled || withTmp().length === 1);
    await pause(50);
    await kit.repo.lockProject(p.id);
    expect(await within(t.run, 5_000)).toBeInstanceOf(ProjectLockedError);
    expect(launcher.procs).toHaveLength(0);
    expect(copySeam.asked).toEqual([]);
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(false); // still the test's: the job that left the queue took nothing
    give();
    expect(await slotFree()).toBe(true);
    await kit.repo.unlockProject(p.id, PASS);
    expect(await statuses(p.id)).toEqual([
      ["queued", undefined, true],
      ["cancelled", "PROJECT_LOCKED", true],
    ]);
    expect(workPaths()).toEqual([]);
  });

  it("5a. the caller's stop while it waits: cancelled as today, no copy ever asked for, the slot untouched", async () => {
    const give = await holdSlot();
    const { p, input } = await encrypted();
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    const ac = new AbortController();
    const t = track(c.submit(p.id, tjob(input, true, { signal: ac.signal })));
    await until(() => t.settled || withTmp().length === 1);
    await pause(50);
    ac.abort();
    const err = await within(t.run, 5_000);
    expect(err).toBeInstanceOf(WorkerJobError);
    expect({ code: (err as WorkerJobError).code, message: (err as WorkerJobError).message }).toEqual({ code: "CANCELLED", message: "the job was cancelled" });
    expect(launcher.procs).toHaveLength(0);
    expect(copySeam.asked).toEqual([]);
    expect(await statuses(p.id)).toEqual([
      ["queued", undefined, true],
      ["cancelled", "CANCELLED", false],
    ]);
    expect(workPaths()).toEqual([]);
    expect(await slotFree()).toBe(false);
    give();
    expect(await slotFree()).toBe(true);
  });

  it("5b. the client's close while it waits: the job stays pending, no copy ever asked for", async () => {
    const give = await holdSlot();
    const { p, input } = await encrypted();
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    const t = track(c.submit(p.id, tjob(input, true)));
    await until(() => t.settled || withTmp().length === 1);
    await pause(50);
    await c.close();
    expect(await within(t.run, 5_000)).toBeInstanceOf(WorkerUnavailableError);
    expect(launcher.procs).toHaveLength(0);
    expect(copySeam.asked).toEqual([]);
    expect(await statuses(p.id)).toEqual([["queued", undefined, true]]);
    expect(workPaths()).toEqual([]);
    expect(await slotFree()).toBe(false);
    give();
    expect(await slotFree()).toBe(true);
  });

  it("5c. a destruction of the recording while its transcription waits: ended by the destruction, no copy ever asked for, the certificate written", async () => {
    const give = await holdSlot();
    const p = await makeProject(kit, DESTROY_GOV, true);
    const sf = await recording(p);
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    const t = track(c.submit(p.id, await transcriptionJob(kit.repo, p.id, sf.source.id, {}, { id: randomUUID() })));
    await until(() => t.settled || withTmp().length === 1);
    await pause(50);
    expect(t.settled).toBe(false);
    kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    const r = await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester", { includeDerived: true });
    expect(await within(t.run, 5_000)).toBeInstanceOf(JobEndedByDestructionError);
    expect(existsSync(r.certificatePath)).toBe(true);
    expect(launcher.procs).toHaveLength(0);
    expect(copySeam.asked.filter((d) => d.includes("worker-"))).toEqual([]);
    expect((await journalLines(p.id)).at(-1)).toMatchObject({ status: "cancelled", kept: false });
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(false);
    give();
    expect(await slotFree()).toBe(true);
  });

  it("5d. granted its turn after its client's close began: nothing started, nothing written, the job stays pending, the slot free", async () => {
    const give = await holdSlot();
    const { p, input } = await encrypted();
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    const t = track(c.submit(p.id, tjob(input, true)));
    await until(() => t.settled || withTmp().length === 1);
    await pause(50);
    const closing = c.close(); // closed at once; the client's stop comes a moment later
    give(); // the slot is given back in that moment: the waiting job is granted it
    await closing;
    expect(await within(t.run, 3_000)).toBeInstanceOf(WorkerUnavailableError);
    expect(launcher.procs).toHaveLength(0);
    expect(copySeam.asked).toEqual([]);
    expect(await statuses(p.id)).toEqual([["queued", undefined, true]]);
    expect(workPaths()).toEqual([]);
    expect(await slotFree()).toBe(true);
  });

  for (const [name, plant, told] of [
    ["a read error", () => Object.assign(new Error("EIO: i/o error, read"), { code: "EIO", errno: -5, syscall: "read" }), "EIO"],
    ["a full disk", () => Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC", errno: -28, syscall: "write" }), "ENOSPC"],
  ] as const) {
    it(`6. ${name} while the copy is made, after the grant: the job fails as today, the turn is free, and the next waiting transcription runs`, async () => {
      const give = await holdSlot();
      const a = await encrypted("A");
      const b = await encrypted("B");
      const launcher = fakeLauncher({ auto: 20 });
      const { c } = newClient(launcher);
      copySeam.before = async (src) => {
        if (src === a.input) throw plant();
      };
      const first = track(c.submit(a.p.id, tjob(a.input, true)));
      await until(() => first.settled || withTmp().length === 1);
      const second = track(c.submit(b.p.id, tjob(b.input, true)));
      await until(() => second.settled || withTmp().length === (first.settled ? 1 : 2));
      give();
      const err = (await within(first.run, 5_000)) as NodeJS.ErrnoException;
      expect(err).toBeInstanceOf(Error);
      expect(err.code).toBe(told);
      expect(await within(second.run, 5_000)).toMatchObject({ type: "audio.transcribe", encrypted: true });
      expect(launcher.procs).toHaveLength(1);
      expect(launcher.procs[0]!.inputAtStart).toBe(`audio bytes ${IN_MARK} of B`);
      expect((await statuses(a.p.id)).map((s) => [s[0], s[1]])).toEqual([
        ["queued", undefined],
        ["failed", "FAILED"],
      ]);
      expect(workPaths()).toEqual([]);
      expect(await plainFiles()).toEqual([]);
      expect(await slotFree()).toBe(true);
    });
  }

  it("6c. a recording that cannot be decrypted (damaged), after the grant: the job fails, nothing readable, and the next waiting transcription runs", async () => {
    const give = await holdSlot();
    const a = await encrypted("A");
    const b = await encrypted("B");
    const sealed = await readFile(a.input);
    await writeFile(a.input, sealed.subarray(0, sealed.length - 9));
    const launcher = fakeLauncher({ auto: 20 });
    const { c } = newClient(launcher);
    const first = track(c.submit(a.p.id, tjob(a.input, true)));
    await until(() => first.settled || withTmp().length === 1);
    const second = track(c.submit(b.p.id, tjob(b.input, true)));
    await until(() => second.settled || withTmp().length === (first.settled ? 1 : 2));
    give();
    expect(await within(first.run, 5_000)).toBeInstanceOf(Error);
    expect(await within(second.run, 5_000)).toMatchObject({ type: "audio.transcribe", encrypted: true });
    expect(launcher.procs).toHaveLength(1);
    expect((await statuses(a.p.id)).map((s) => s[0])).toEqual(["queued", "failed"]);
    expect(workPaths()).toEqual([]);
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(true);
  });

  for (const when of ["before", "after"] as const) {
    it(`7. a lock ${when === "before" ? "as the copy begins" : "just after the copy is complete"}, after the grant: nothing readable once the lock has answered, nothing started, cancelled-locked and kept, the slot free`, async () => {
      const give = await holdSlot();
      const { p, input } = await encrypted();
      const launcher = fakeLauncher();
      const { c } = newClient(launcher);
      let locked: Promise<unknown> | undefined;
      let readableAfterLock: string[] | undefined;
      copySeam[when] = async () => {
        locked = kit.repo.lockProject(p.id).then(async () => {
          readableAfterLock = await plainFiles();
        });
        if (when === "after") await locked;
      };
      const t = track(c.submit(p.id, tjob(input, true)));
      await until(() => t.settled || withTmp().length === 1);
      expect(copySeam.asked).toEqual([]);
      give();
      expect(await within(t.run, LOCK_CANCEL_BOUND_MS + 3_000)).toBeInstanceOf(ProjectLockedError);
      await locked;
      expect(copySeam.asked).toHaveLength(1);
      expect(readableAfterLock).toEqual([]);
      expect(launcher.procs).toHaveLength(0);
      expect(await plainFiles()).toEqual([]);
      expect(await slotFree()).toBe(true);
      await until(() => heldTemp.size === 0, 5_000).catch(() => {});
      await kit.repo.unlockProject(p.id, PASS);
      expect(await statuses(p.id)).toEqual([
        ["queued", undefined, true],
        ["cancelled", "PROJECT_LOCKED", true],
      ]);
    });
  }

  it("8. a lock whose bound passes while the process is alive: the slot stays held until the process has exited, then it is given back, once", async () => {
    const { p, input } = await encrypted();
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    const t = track(c.submit(p.id, tjob(input, true)));
    await until(() => launcher.procs.length === 1);
    expect(launcher.procs[0]!.inputAtStart).toBe(`audio bytes ${IN_MARK} of E`);
    const t0 = Date.now();
    void kit.repo.lockProject(p.id);
    await c.processesEnded(p.id, t0 + LOCK_CANCEL_BOUND_MS);
    expect(await within(t.run, 3_000)).toBeInstanceOf(ProjectLockedError);
    expect(launcher.procs[0]!.kills).toBe(1);
    expect(await plainFiles()).toEqual([]);
    // The killed process has not exited: the turn is still its own; a waiting transcription starts nothing and copies nothing.
    expect(await slotFree()).toBe(false);
    const b = await encrypted("B");
    const second = track(c.submit(b.p.id, tjob(b.input, true)));
    await until(() => second.settled || withTmp().length >= 1);
    await pause(300);
    expect(second.settled).toBe(false);
    expect(launcher.procs).toHaveLength(1);
    expect(copySeam.asked).toHaveLength(1);
    launcher.procs[0]!.exit();
    await until(() => launcher.procs.length === 2, 5_000).catch(() => {});
    expect(launcher.procs).toHaveLength(2);
    expect(launcher.procs[1]!.inputAtStart).toBe(`audio bytes ${IN_MARK} of B`);
    expect(await slotFree()).toBe(false); // given back once: the second holds the only one
    launcher.procs[1]!.finish();
    expect(await within(second.run, 5_000)).toMatchObject({ encrypted: true });
    expect(await slotFree()).toBe(true);
    // Once: the one slot is one slot still.
    const one = await acquireSlot(new AbortController().signal);
    expect(await slotFree()).toBe(false);
    one();
  });

  it("9. a project that is not encrypted: it waits with an empty folder, then starts on the recording itself; result, journal lines and folder names as before", async () => {
    const give = await holdSlot();
    const { p, input } = await plain();
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    const job = tjob(input, false);
    const t = track(c.submit(p.id, job));
    await until(() => t.settled || withTmp().length === 1);
    await pause(100);
    const [dir] = workPaths();
    expect(dir).toBe(join(kit.lib.root, ".tmp", basename(dir!)));
    expect(readdirSync(dir!)).toEqual(["tmp"]);
    expect(await statuses(p.id)).toEqual([["queued", undefined, true]]);
    expect(launcher.procs).toHaveLength(0);
    give();
    await until(() => launcher.procs.length === 1);
    const proc = launcher.procs[0]!;
    expect(proc.request).toEqual({ type: "audio.transcribe", input, output: join(dir!, "out"), params: {} });
    expect(readdirSync(dir!).sort()).toEqual(["out", "tmp"]);
    expect(proc.tmpAtStart).toEqual([]);
    proc.finish();
    const r = (await within(t.run, 5_000)) as JobResult;
    expect(r).toMatchObject({ type: "audio.transcribe", encrypted: false, output: job.output });
    expect(r.files.sort()).toEqual([join(job.output, "segments.json"), join(job.output, "transcript.vtt")]);
    expect(await readFile(join(job.output, "transcript.vtt"), "utf8")).toBe(TEXTS["transcript.vtt"]);
    expect(copySeam.asked.filter((d) => d.includes(basename(dir!)))).toEqual([]);
    expect((await statuses(p.id)).map((s) => s[0])).toEqual(["queued", "running", "done"]);
    expect(workPaths()).toEqual([]);
    expect(await slotFree()).toBe(true);
  });

  it("10. ten quick submissions with stops at chance moments: never two processes at once, never two copies at once; every job ends; nothing is left and the slot is free", async () => {
    const e1 = await encrypted("A");
    const e2 = await encrypted("B");
    const pl = await plain("C");
    const launcher = fakeLauncher({ auto: 15, exitAfterKillMs: 5 });
    const { c } = newClient(launcher);
    let seed = 879;
    const chance = () => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648;
    let mostCopies = 0;
    copySeam.after = async () => {
      mostCopies = Math.max(mostCopies, withIn().filter((d) => readdirSync(join(d, "in")).length > 0).length);
    };
    const runs = [];
    for (let n = 0; n < 10; n++) {
      const from = [e1, e2, pl][n % 3]!;
      const ac = new AbortController();
      runs.push(track(c.submit(from.p.id, tjob(from.input, from !== pl, { signal: ac.signal }))));
      if (chance() < 0.5) setTimeout(() => ac.abort(), Math.floor(chance() * 120));
      await pause(Math.floor(chance() * 10));
    }
    const ends = await within(Promise.all(runs.map((r) => r.run)), 15_000);
    expect(ends).not.toBe("late");
    const outcomes = (ends as unknown[]).map((v) => (v instanceof WorkerJobError ? v.code : v instanceof Error ? v.name : "done"));
    expect(outcomes.filter((o) => o !== "done" && o !== "CANCELLED")).toEqual([]);
    expect(outcomes).toContain("done");
    expect(outcomes).toContain("CANCELLED");
    expect(launcher.most()).toBe(1);
    expect(mostCopies).toBeLessThanOrEqual(1);
    await until(() => workPaths().length === 0, 5_000).catch(() => {});
    expect(workPaths()).toEqual([]);
    // (the plain project's own recording, which the test put there, is no copy)
    expect((await plainFiles()).filter((f) => !f.startsWith(".tmp/test-files/"))).toEqual([]);
    expect(await slotFree()).toBe(true);
  });

  it("11. a client without a launcher takes no turn: its transcription is sent to the helper while the slot is taken", async () => {
    await holdSlot();
    const { p, input } = await plain();
    const { c } = newClient(undefined);
    const err = await within(
      c.submit(p.id, tjob(input, false)).catch((e: unknown) => e),
      5_000,
    );
    expect(err).not.toBe("late");
    expect(httpRequests).toContain("POST /jobs");
    expect(await slotFree()).toBe(false);
  });

  it("12. a destruction in the same moment as the grant, of a work folder that cannot be moved aside: no copy is asked for (the folder is the destruction's to overwrite), nothing started, the slot free", async () => {
    const give = await holdSlot();
    const { p, input } = await encrypted();
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    const t = track(c.submit(p.id, tjob(input, true)));
    await until(() => t.settled || withTmp().length === 1);
    await pause(50);
    const [dir] = workPaths();
    renameSeam.fails = (from) => from === dir;
    const d = beginDestruction(kit.lib.root, p.id);
    coverPlan(d, [{ sourceId: "s1", assetId: "a1", path: relative(kit.lib.root, input).split(sep).join("/") }]);
    // One step: the turn is granted, then the destruction ends the job (its stop is aborted before the job goes on).
    give();
    const ending = endJobsOn(d, 2_000);
    expect(renameSeam.refused).toBe(1); // cut already, and left in place
    expect(await within(t.run, 5_000)).toBeInstanceOf(JobEndedByDestructionError);
    await ending;
    await endDestruction(d, false, 2_000);
    expect(copySeam.asked).toEqual([]);
    expect(launcher.procs).toHaveLength(0);
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(true);
    await until(() => workPaths().length === 0, 5_000).catch(() => {});
    expect(workPaths()).toEqual([]);
  });

  it("13. a job stopped after its copy was made: its copy is gone before the next waiting job is granted the turn", async () => {
    const { p, input } = await encrypted();
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    const ac = new AbortController();
    let copy: string | undefined;
    let copyThereAtGrant: boolean | undefined;
    let next: Promise<void> | undefined;
    copySeam.after = async (_src, dest) => {
      copy = dest;
      expect(existsSync(dest)).toBe(true);
      // The next in the queue (as a second transcription's wait), then the person's stop.
      next = acquireSlot(new AbortController().signal).then((release) => {
        copyThereAtGrant = existsSync(dest);
        release();
      });
      ac.abort();
    };
    const err = await within(c.submit(p.id, tjob(input, true, { signal: ac.signal })).catch((e: unknown) => e), 5_000);
    expect(err).toBeInstanceOf(WorkerJobError);
    expect((err as WorkerJobError).code).toBe("CANCELLED");
    expect(await within(next!, 3_000)).not.toBe("late");
    expect(copy).toBeDefined();
    expect(copyThereAtGrant).toBe(false);
    expect(launcher.procs).toHaveLength(0);
    expect(workPaths()).toEqual([]);
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(true);
  });

  it("14. an input marked encrypted in a project that is not: refused at once, as before, not only when its turn comes", async () => {
    const give = await holdSlot();
    const a = await encrypted("A");
    const pl = await plain("C");
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    const err = await within(c.submit(pl.p.id, tjob(a.input, true)).catch((e: unknown) => e), 3_000);
    expect(err).toBeInstanceOf(WorkerJobError);
    expect({ code: (err as WorkerJobError).code, message: (err as WorkerJobError).message }).toEqual({ code: "INPUT_NOT_DECRYPTABLE", message: "the input is encrypted but the project is not" });
    expect((await statuses(pl.p.id)).map((s) => s[0])).toEqual(["queued", "failed"]);
    expect(copySeam.asked).toEqual([]);
    expect(launcher.procs).toHaveLength(0);
    expect(workPaths()).toEqual([]);
    expect(await slotFree()).toBe(false); // still the test's: the refused job took no turn
    give();
    expect(await slotFree()).toBe(true);
  });

  it("15. the caller's stop in the same moment as the grant: cancelled, no copy asked for, nothing started, the slot free", async () => {
    const give = await holdSlot();
    const { p, input } = await encrypted();
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    const ac = new AbortController();
    const t = track(c.submit(p.id, tjob(input, true, { signal: ac.signal })));
    await until(() => t.settled || withTmp().length === 1);
    await pause(50);
    give(); // granted
    ac.abort(); // and stopped, before the job goes on
    const err = await within(t.run, 5_000);
    expect(err).toBeInstanceOf(WorkerJobError);
    expect((err as WorkerJobError).code).toBe("CANCELLED");
    expect(copySeam.asked).toEqual([]);
    expect(launcher.procs).toHaveLength(0);
    expect(await statuses(p.id)).toEqual([
      ["queued", undefined, true],
      ["cancelled", "CANCELLED", false],
    ]);
    expect(workPaths()).toEqual([]);
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(true);
  });

  it("16. the caller's stop and a lock together while it waits: the caller's stop decides (cancelled), no copy asked for, the slot untouched", async () => {
    const give = await holdSlot();
    const { p, input } = await encrypted();
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    const ac = new AbortController();
    const t = track(c.submit(p.id, tjob(input, true, { signal: ac.signal })));
    await until(() => t.settled || withTmp().length === 1);
    await pause(50);
    ac.abort();
    const locked = kit.repo.lockProject(p.id);
    const err = await within(t.run, 5_000);
    await locked;
    expect(err).toBeInstanceOf(WorkerJobError);
    expect((err as WorkerJobError).code).toBe("CANCELLED");
    expect(copySeam.asked).toEqual([]);
    expect(launcher.procs).toHaveLength(0);
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(false);
    give();
    expect(await slotFree()).toBe(true);
  });

  it("17. a first transcription whose finish step takes a while: its copy is gone when its process has exited, before the second makes its copy and starts", async () => {
    const a = await encrypted("A");
    const b = await encrypted("B");
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    let letFinish!: () => void;
    const held = new Promise<void>((r) => (letFinish = r));
    cleanups.push(() => letFinish());
    let finishing = false;
    const ja = tjob(a.input, true, {
      finish: async () => {
        finishing = true;
        await held;
      },
    });
    const copiesAtCopy: string[][] = [];
    copySeam.after = async () => {
      copiesAtCopy.push((await plainFiles()).map((f) => basename(f)));
    };
    const first = track(c.submit(a.p.id, ja));
    await until(() => launcher.procs.length === 1);
    const second = track(c.submit(b.p.id, tjob(b.input, true)));
    await until(() => second.settled || withTmp().length === 2);
    launcher.procs[0]!.finish();
    await until(() => launcher.procs.length === 2);
    await until(() => finishing);
    expect(first.settled).toBe(false); // the first is still in its finish step
    expect(copiesAtCopy).toEqual([["A-interview.m4a"], ["B-interview.m4a"]]);
    expect((await plainFiles()).map((f) => basename(f))).toEqual(["B-interview.m4a"]);
    letFinish();
    expect(await within(first.run, 5_000)).toMatchObject({ encrypted: true });
    launcher.procs[1]!.finish();
    expect(await within(second.run, 5_000)).toMatchObject({ encrypted: true });
    expect(launcher.most()).toBe(1);
    expect(workPaths()).toEqual([]);
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(true);
  });
});
