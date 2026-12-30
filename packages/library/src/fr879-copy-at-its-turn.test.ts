/**
 * FR-879 (decision 38 (b), task 3, the transcription half): a recording of an encrypted project that waits for its turn
 * (one transcription at a time) has no unencrypted copy yet. The copy is written only once the turn is granted, just
 * before the job's own process starts; a job that never gets its turn (a lock, a stop, a close, a destruction of the
 * recording) never writes one. The turn is given back on every way out, also when the copy itself fails.
 *
 * The job processes are stand-ins the test drives (frames pushed by hand, the exit decided by the test). The slot is the
 * real one, which the test itself holds where a job must wait. Every test has a temporary place of its own (TMPDIR), so
 * that tests running side by side do not meet in one private folder.
 *
 * FR-1210 (tests 18 on): the caller's stop ends a copy in progress; a destruction of the recording that comes between
 * the process's exit and the job's last step zeroes the removed copy through a descriptor the job kept; and a work
 * folder a destruction could not move aside is left to it. What a copy holds after its name has gone is read through a
 * descriptor the test opened while the copy had its name.
 *
 * Tests 33 on (after FR-1210's review) pin lines that no test held: a destruction that comes during the job's very last
 * steps, one that comes while the copy's name is being removed, a lock or a destruction alone during the copy of a job
 * that carries a caller's signal, and that no descriptor is closed on the service's thread.
 *
 * Tests 37 and 38 (FR-1222 (7)): a step of the job's end that throws does not skip the job's last step.
 *
 * Tests 39 and 41 to 44 (FR-1252 (1)): nor does it skip any other step of the job's end (the work folder and its names
 * go, the turn is given back, the place is released), and the first error thrown is the one the caller gets.
 *
 * Tests 45 and 46 (FR-1252 (1), after its review): the same for a work folder left in place to a destruction, and for a
 * step that throws `undefined`. Test 39 also asks the client's sweep whether the job's mark has gone.
 *
 * Tests 47 to 51 (FR-1284): the job's last step and the end of the run have guards between their own lines too. A throw
 * in the last step skips nothing behind it and does not take the place of an error kept from an earlier step; a throw at
 * the end of the run leaves the run settled and out of the client's hand (a lock's answer does not wait for it).
 *
 * Tests 52 and 53 (FR-1284, after its review): a job with a second registration (its result goes into its own folder):
 * after a throw of the first registration's leave the second is left all the same, and when that throws too the caller
 * gets the first error. And the last line of the job's last step throwing alone: the caller gets that error.
 */
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, fstatSync, linkSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { basename, join, relative, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, SourceFile } from "@ao/core";
import { PASS, OPEN_GOV, addSource, makeKit, makeProject, scratchFile, type Kit } from "./export/test-kit.js";
import { beginDestruction, coverPlan, endDestruction, endJobsOn } from "./destroy-jobs.js";
import { shredSeams } from "./fs/shred.js";
import { parseJobJournal } from "./job-journal.js";
import { acquireSlot, jobProcessSeams, resetSlotsForTest, type JobProcess, type JobProcessExit, type JobProcessLauncher, type JobProcessRequest, type OneJobEvent } from "./job-process.js";
import { ProjectLockedError } from "./repo/errors.js";
import { decryptBytes, encryptBytes } from "./repo/io.js";
import { projectDataKey } from "./repo/repo.js";
import { destroyRaw } from "./retention.js";
import { activeTemp, heldTemp } from "./tmp-registry.js";
import { transcriptionJob } from "./transcription-jobs.js";
import { JobEndedByDestructionError, JobInterruptedError, LOCK_CANCEL_BOUND_MS, WorkerClient, WorkerJobError, WorkerUnavailableError, type JobResult, type WorkerJob } from "./worker-client.js";
import { ownTempPlace, type OwnTempPlace } from "./working-copies-testing.js";

/** Test seam around each atomic copy (the input's decryption is the only one of a transcription's run before its end). */
const copySeam = vi.hoisted(() => ({
  /** Every copy asked for, by its destination, in order. */
  asked: [] as string[],
  before: undefined as undefined | ((src: string, dest: string) => Promise<void>),
  after: undefined as undefined | ((src: string, dest: string) => Promise<void>),
  /** The real copy rejected (with `err`); called before the rejection goes on. */
  failed: undefined as undefined | ((err: unknown) => Promise<void>),
  /** Called each time the copy asks whether it may write: once before it opens its file, then before every write. */
  write: undefined as undefined | (() => void),
}));
vi.mock("./fs/atomic.js", async (orig) => {
  const real = await orig<typeof import("./fs/atomic.js")>();
  return {
    ...real,
    copyFileAtomic: async (...a: Parameters<typeof real.copyFileAtomic>) => {
      copySeam.asked.push(a[1]);
      await copySeam.before?.(a[0], a[1]);
      const seen = copySeam.write;
      if (seen) {
        const own = a[2]?.[real.checkWrite];
        a[2] = {
          ...a[2],
          [real.checkWrite]: () => {
            own?.();
            seen();
          },
        };
      }
      let r;
      try {
        r = await real.copyFileAtomic(...a);
      } catch (err) {
        await copySeam.failed?.(err);
        throw err;
      }
      await copySeam.after?.(a[0], a[1]);
      return r;
    },
  };
});

/** Test seam around the zeroing of a file whose name is gone: which files it was asked for (by inode), and a hold before it writes. */
const shredSeam = vi.hoisted(() => ({ hold: undefined as undefined | Promise<void>, inodes: [] as bigint[] }));
vi.mock("./fs/shred.js", async (orig) => {
  const real = await orig<typeof import("./fs/shred.js")>();
  const fs = await import("node:fs");
  return {
    ...real,
    overwriteDetached: async (fd: number) => {
      shredSeam.inodes.push(fs.fstatSync(fd, { bigint: true }).ino);
      await shredSeam.hold;
      return real.overwriteDetached(fd);
    },
  };
});

/** `renameSync` fails with EPERM for a source path this matches (a work folder that cannot be moved aside). */
const renameSeam = vi.hoisted(() => ({ fails: undefined as undefined | ((from: string) => boolean), refused: 0 }));
/**
 * FR-1284 (1): `close` (the asynchronous one) of a descriptor on the file with inode `ino` does the real close, then
 * throws `error`, once (it disarms itself). The file is told by its inode: other closes of the process pass untouched.
 */
const closeSeam = vi.hoisted(() => ({ ino: undefined as undefined | bigint, error: undefined as unknown, thrown: 0 }));
vi.mock("node:fs", async (orig) => {
  const real = await orig<typeof import("node:fs")>();
  const renameSync = ((from: unknown, to: unknown) => {
    if (renameSeam.fails?.(String(from))) {
      renameSeam.refused++;
      throw Object.assign(new Error("EPERM: operation not permitted, rename"), { code: "EPERM" });
    }
    return real.renameSync(from as string, to as string);
  }) as typeof real.renameSync;
  const close = ((fd: number, cb?: (err?: NodeJS.ErrnoException | null) => void) => {
    let hit = false;
    if (closeSeam.ino !== undefined) {
      try {
        hit = real.fstatSync(fd, { bigint: true }).ino === closeSeam.ino;
      } catch {
        // not a descriptor the seam can ask about: closed as it is
      }
    }
    real.close(fd, cb);
    if (hit) {
      closeSeam.ino = undefined;
      closeSeam.thrown++;
      throw closeSeam.error;
    }
  }) as typeof real.close;
  return { ...real, default: { ...real, renameSync, close }, renameSync, close };
});

/**
 * FR-1284 (2): the `leave` of a job's registration (the one without a folder of its own) does the real `leave`, whole,
 * then throws what is armed, once (it disarms itself). In a box, so that `undefined` can be asked for.
 * `armedFolder`: the same for the job's second registration (the one with a folder). `log`: every leave and every
 * planted throw, in their order ("plain", "folder", "plain threw", "folder threw").
 */
const leaveSeam = vi.hoisted(() => ({
  armed: undefined as undefined | { value: unknown },
  armedFolder: undefined as undefined | { value: unknown },
  thrown: 0,
  thrownFolder: 0,
  log: [] as string[],
}));
vi.mock("./destroy-jobs.js", async (orig) => {
  const real = await orig<typeof import("./destroy-jobs.js")>();
  return {
    ...real,
    enterJob: (j: Parameters<typeof real.enterJob>[0]) => {
      const handle = real.enterJob(j);
      if (!handle) return handle;
      return {
        ...handle,
        leave: () => {
          handle.leave();
          if ("folder" in j) {
            leaveSeam.log.push("folder");
            const armedFolder = leaveSeam.armedFolder;
            if (armedFolder === undefined) return;
            leaveSeam.armedFolder = undefined;
            leaveSeam.thrownFolder++;
            leaveSeam.log.push("folder threw");
            throw armedFolder.value;
          }
          leaveSeam.log.push("plain");
          const armed = leaveSeam.armed;
          if (armed === undefined) return;
          leaveSeam.armed = undefined;
          leaveSeam.thrown++;
          leaveSeam.log.push("plain threw");
          throw armed.value;
        },
      };
    },
  };
});

/** Test seam before a removal (`rm` of node:fs/promises): for a path it answers with a promise, the removal begins only once that has settled. */
const rmSeam = vi.hoisted(() => ({ before: undefined as undefined | ((path: string) => Promise<void> | undefined) }));
vi.mock("node:fs/promises", async (orig) => {
  const real = await orig<typeof import("node:fs/promises")>();
  const rm = ((path: unknown, options: unknown) => {
    const held = rmSeam.before?.(String(path));
    const go = () => real.rm(path as string, options as Parameters<typeof real.rm>[1]);
    return held ? held.then(go) : go();
  }) as typeof real.rm;
  return { ...real, default: { ...real, rm }, rm };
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

/** Descriptors the tests opened (closed after each test). */
const opened: number[] = [];
/** A reading descriptor on `p`: what the file holds can be read through it after its name has gone. */
const readFd = (p: string) => {
  const fd = openSync(p, "r");
  opened.push(fd);
  return fd;
};
function readAll(fd: number): Buffer {
  const size = fstatSync(fd).size;
  const buf = Buffer.alloc(size);
  for (let off = 0; off < size; ) {
    const n = readSync(fd, buf, off, size - off, off);
    if (n === 0) break;
    off += n;
  }
  return buf;
}
/** Zeros only, over a length above 0. */
const zeros = (fd: number) => {
  const buf = readAll(fd);
  return buf.length > 0 && buf.every((b) => b === 0);
};
/** Whether this system lists a process's descriptors under /proc (the checks that read them run only there). */
const linux = process.platform === "linux";
/** The descriptors of this process that point at the file with inode `ino` (any name, or none). Linux only. */
function fdsOn(ino: bigint): number[] {
  const out: number[] = [];
  for (const n of readdirSync("/proc/self/fd")) {
    try {
      if (statSync(`/proc/self/fd/${n}`, { bigint: true }).ino === ino) out.push(Number(n));
    } catch {
      // a descriptor closed meanwhile
    }
  }
  return out;
}
/** How often the zeroing of a file whose name is gone was asked for the file with inode `ino`. */
const detachedOn = (ino: bigint) => shredSeam.inodes.filter((i) => i === ino).length;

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
  copySeam.failed = undefined;
  copySeam.write = undefined;
  shredSeam.hold = undefined;
  shredSeam.inodes.length = 0;
  shredSeams.failFor = undefined;
  for (const fd of opened.splice(0)) {
    try {
      closeSync(fd);
    } catch {
      // closed already
    }
  }
  renameSeam.fails = undefined;
  renameSeam.refused = 0;
  closeSeam.ino = undefined;
  closeSeam.error = undefined;
  closeSeam.thrown = 0;
  leaveSeam.armed = undefined;
  leaveSeam.armedFolder = undefined;
  leaveSeam.thrown = 0;
  leaveSeam.thrownFolder = 0;
  leaveSeam.log.length = 0;
  rmSeam.before = undefined;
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

/** A first transcription of an encrypted project, held in its finish step: its process has exited, its copy's name is gone. */
async function heldInFinish(
  opts: {
    finishFails?: boolean;
    atCopy?: (dest: string) => void;
    throwAtEndsFirstStep?: boolean;
    atLastRemovalToo?: boolean;
    /** FR-1284 (1), after its review: only the removal of the job's plain listener throws (not the first step). */
    atLastRemovalOnly?: boolean;
    onLockSignal?: (signal: AbortSignal) => void;
    /** FR-1284 (2), after its review: the job's result goes into the job's own folder (it has a second registration). */
    ownFolder?: boolean;
  } = {},
) {
  const { p, input } = await encrypted();
  // FR-1252 (1): put on before the job is submitted, so that the job's own listeners are seen as they are put on.
  const plant =
    opts.throwAtEndsFirstStep || opts.atLastRemovalOnly
      ? throwAtEndsFirstStep(kit.repo.lockStopOf(p.id), undefined, opts.atLastRemovalToo || opts.atLastRemovalOnly, opts.atLastRemovalOnly)
      : undefined;
  // FR-1284: the project's lock signal, handed out before the job is submitted (for a test's own watch on it).
  opts.onLockSignal?.(kit.repo.lockStopOf(p.id));
  const launcher = fakeLauncher();
  const { c, offers } = newClient(launcher);
  let letFinish!: () => void;
  const held = new Promise<void>((r) => (letFinish = r));
  cleanups.push(() => letFinish());
  let finishing = false;
  let fd = -1;
  let copy = "";
  copySeam.after = async (_src, dest) => {
    copy = dest;
    fd = readFd(dest); // opened while the copy has its name
    opts.atCopy?.(dest);
  };
  const id = randomUUID();
  const job = tjob(input, true, {
    ...(opts.ownFolder ? { id, output: join(kit.lib.root, ".tmp", `worker-${id}`, "transcript") } : {}),
    finish: async () => {
      finishing = true;
      await held;
      if (opts.finishFails) throw new Error("the finish step did not store the transcript");
    },
  });
  const t = track(c.submit(p.id, job));
  await until(() => launcher.procs.length === 1);
  launcher.procs[0]!.finish();
  await until(() => finishing);
  expect(t.settled).toBe(false);
  expect(existsSync(copy)).toBe(false); // the name went at the process's exit, as before
  expect(readAll(fd).toString("utf8")).toBe(`audio bytes ${IN_MARK} of E`);
  const ino = fstatSync(fd, { bigint: true }).ino;
  /** A destruction of the recording, begun and covering it (its jobs not yet ended). */
  const destruction = () => {
    const d = beginDestruction(kit.lib.root, p.id);
    coverPlan(d, [{ sourceId: "s1", assetId: "a1", path: relative(kit.lib.root, input).split(sep).join("/") }]);
    return d;
  };
  return { p, input, c, offers, t, fd, ino, copy: () => copy, letFinish, destruction, plant, launcher };
}
/** On Linux: this process holds no descriptor on the file but the test's own (`fd`). True elsewhere (not checked). */
const onlyTheTests = (ino: bigint, fd: number) => !linux || (fdsOn(ino).length === 1 && fdsOn(ino)[0] === fd);
const cancelledError = { code: "CANCELLED", message: "the job was cancelled" };
const told = (err: unknown) => ({ code: (err as WorkerJobError).code, message: (err as WorkerJobError).message });

describe("FR-1210 (3): the caller's stop ends a copy in progress", () => {
  it("18. the caller's stop as the copy begins: cancelled at once, the copy never completed, nothing started, the folder gone, the slot free", async () => {
    const { p, input } = await encrypted();
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    const ac = new AbortController();
    const completed: string[] = [];
    copySeam.before = async () => ac.abort();
    copySeam.after = async (_src, dest) => void completed.push(dest);
    const err = await within(c.submit(p.id, tjob(input, true, { signal: ac.signal })).catch((e: unknown) => e), 5_000);
    expect(err).toBeInstanceOf(WorkerJobError);
    expect(told(err)).toEqual(cancelledError);
    expect(copySeam.asked).toHaveLength(1);
    expect(completed).toEqual([]); // no file ever stood at the destination
    expect(launcher.procs).toHaveLength(0);
    expect(await statuses(p.id)).toEqual([
      ["queued", undefined, true],
      ["cancelled", "CANCELLED", false],
    ]);
    expect(workPaths()).toEqual([]);
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(true);
  });

  it("19. the caller's stop in the middle of a copy of several megabytes: the rest is not written", async () => {
    const p = await makeProject(kit, OPEN_GOV, true, "E");
    const { key, keyId } = projectDataKey(kit.repo, p.id)!;
    const input = join(files, "long-interview.m4a.enc");
    const megabytes = 12;
    await writeFile(input, await encryptBytes(key, keyId, Buffer.alloc(megabytes * 1024 * 1024, `audio ${IN_MARK} `)));
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    const ac = new AbortController();
    const completed: string[] = [];
    let writes = 0;
    // The copy asks before it opens its file (1) and before each write: the stop comes with the first write.
    copySeam.write = () => {
      if (++writes === 2) ac.abort();
    };
    copySeam.after = async (_src, dest) => void completed.push(dest);
    const err = await within(c.submit(p.id, tjob(input, true, { signal: ac.signal })).catch((e: unknown) => e), 10_000);
    expect(err).toBeInstanceOf(WorkerJobError);
    expect(told(err)).toEqual(cancelledError);
    expect(completed).toEqual([]);
    expect(writes).toBeGreaterThanOrEqual(2);
    expect(writes).toBeLessThan(megabytes / 2); // a whole copy is one write for each megabyte, at least
    expect(launcher.procs).toHaveLength(0);
    expect(workPaths()).toEqual([]);
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(true);
  });

  it("20. an interrupt as the copy begins: the run ends with it, the job stays pending (its line kept), no copy placed, the slot free", async () => {
    const { p, input } = await encrypted();
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    const ac = new AbortController();
    const interrupt = new JobInterruptedError();
    const completed: string[] = [];
    copySeam.before = async () => ac.abort(interrupt);
    copySeam.after = async (_src, dest) => void completed.push(dest);
    const err = await within(c.submit(p.id, tjob(input, true, { signal: ac.signal })).catch((e: unknown) => e), 5_000);
    expect(err).toBe(interrupt);
    expect(completed).toEqual([]);
    expect(launcher.procs).toHaveLength(0);
    expect(await statuses(p.id)).toEqual([["queued", undefined, true]]);
    expect(workPaths()).toEqual([]);
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(true);
  });

  it("21a. the caller's stop and a lock together during the copy: the caller's stop decides (cancelled), nothing readable once the lock has answered", async () => {
    const { p, input } = await encrypted();
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    const ac = new AbortController();
    let locked: Promise<unknown> | undefined;
    let readableAfterLock: string[] | undefined;
    const completed: string[] = [];
    copySeam.before = async () => {
      ac.abort();
      locked = kit.repo.lockProject(p.id).then(async () => {
        readableAfterLock = await plainFiles();
      });
    };
    copySeam.after = async (_src, dest) => void completed.push(dest);
    const err = await within(c.submit(p.id, tjob(input, true, { signal: ac.signal })).catch((e: unknown) => e), LOCK_CANCEL_BOUND_MS + 3_000);
    await locked;
    expect(err).toBeInstanceOf(WorkerJobError);
    expect(told(err)).toEqual(cancelledError);
    expect(completed).toEqual([]);
    expect(readableAfterLock).toEqual([]);
    expect(launcher.procs).toHaveLength(0);
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(true);
    await until(() => heldTemp.size === 0, 5_000).catch(() => {});
    await kit.repo.unlockProject(p.id, PASS);
    expect(await statuses(p.id)).toEqual([
      ["queued", undefined, true],
      ["cancelled", "CANCELLED", false],
    ]);
  });

  it("21b. the caller's stop and a destruction of the recording together during the copy: the caller's stop decides (cancelled), as after a complete copy", async () => {
    const { p, input } = await encrypted();
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    const ac = new AbortController();
    let d: ReturnType<typeof beginDestruction> | undefined;
    let ending: Promise<void> | undefined;
    const completed: string[] = [];
    copySeam.before = async () => {
      ac.abort();
      d = beginDestruction(kit.lib.root, p.id);
      coverPlan(d, [{ sourceId: "s1", assetId: "a1", path: relative(kit.lib.root, input).split(sep).join("/") }]);
      ending = endJobsOn(d, LOCK_CANCEL_BOUND_MS);
    };
    copySeam.after = async (_src, dest) => void completed.push(dest);
    const err = await within(c.submit(p.id, tjob(input, true, { signal: ac.signal })).catch((e: unknown) => e), LOCK_CANCEL_BOUND_MS + 3_000);
    await ending;
    await endDestruction(d!, false, LOCK_CANCEL_BOUND_MS);
    expect(err).toBeInstanceOf(WorkerJobError);
    expect(told(err)).toEqual(cancelledError);
    expect(completed).toEqual([]);
    expect(launcher.procs).toHaveLength(0);
    expect(await statuses(p.id)).toEqual([
      ["queued", undefined, true],
      ["cancelled", "CANCELLED", false],
    ]);
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(true);
    await until(() => workPaths().length === 0, 5_000).catch(() => {});
    expect(workPaths()).toEqual([]);
  });

  it("22. a copy that fails by itself (a damaged recording), and the caller's stop a moment after it has failed: the job fails with the copy's own error, as without a stop; not cancelled", async () => {
    const { p, input } = await encrypted();
    const sealed = await readFile(input);
    await writeFile(input, sealed.subarray(0, sealed.length - 9));
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    const ac = new AbortController();
    let own: unknown;
    copySeam.failed = async (err) => {
      own = err;
      ac.abort();
    };
    const err = await within(c.submit(p.id, tjob(input, true, { signal: ac.signal })).catch((e: unknown) => e), 5_000);
    expect(own).toBeInstanceOf(Error);
    expect(err).toBe(own);
    expect(err).not.toBeInstanceOf(WorkerJobError);
    expect((await statuses(p.id)).map((s) => s[0])).toEqual(["queued", "failed"]);
    expect(launcher.procs).toHaveLength(0);
    expect(workPaths()).toEqual([]);
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(true);
  });

  it("23. a second transcription that waits behind one stopped during its copy is granted the turn and runs", async () => {
    const give = await holdSlot();
    const a = await encrypted("A");
    const b = await encrypted("B");
    const launcher = fakeLauncher({ auto: 20 });
    const { c } = newClient(launcher);
    const ac = new AbortController();
    const completed: string[] = [];
    copySeam.before = async (src) => {
      if (src === a.input) ac.abort();
    };
    copySeam.after = async (src) => void completed.push(src);
    const first = track(c.submit(a.p.id, tjob(a.input, true, { signal: ac.signal })));
    await until(() => first.settled || withTmp().length === 1);
    const second = track(c.submit(b.p.id, tjob(b.input, true)));
    await until(() => second.settled || withTmp().length === (first.settled ? 1 : 2));
    give();
    expect(told(await within(first.run, 5_000))).toEqual(cancelledError);
    expect(await within(second.run, 5_000)).toMatchObject({ type: "audio.transcribe", encrypted: true });
    expect(completed).toEqual([b.input]);
    expect(launcher.procs).toHaveLength(1);
    expect(launcher.procs[0]!.inputAtStart).toBe(`audio bytes ${IN_MARK} of B`);
    expect(workPaths()).toEqual([]);
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(true);
  });

  it("24. a client without a launcher (the job would go to the helper): the caller's stop as the copy begins: cancelled, the copy never completed, nothing sent", async () => {
    const { p, input } = await encrypted();
    const { c } = newClient(undefined);
    const ac = new AbortController();
    const completed: string[] = [];
    copySeam.before = async () => ac.abort();
    copySeam.after = async (_src, dest) => void completed.push(dest);
    const err = await within(c.submit(p.id, tjob(input, true, { signal: ac.signal })).catch((e: unknown) => e), 5_000);
    expect(err).toBeInstanceOf(WorkerJobError);
    expect(told(err)).toEqual(cancelledError);
    expect(copySeam.asked).toHaveLength(1);
    expect(completed).toEqual([]);
    expect(httpRequests).toEqual([]);
    expect(await statuses(p.id)).toEqual([
      ["queued", undefined, true],
      ["cancelled", "CANCELLED", false],
    ]);
    expect(workPaths()).toEqual([]);
    expect(await plainFiles()).toEqual([]);
  });
});

describe("FR-1210 (2): a destruction of the recording between its transcription's process exit and the job's last step", () => {
  for (const destroyed of [true, false]) {
    it(`25${destroyed ? "" : "b"}. the copy's bytes are zeros, the job ends as before, the destruction waits no longer than before${destroyed ? "" : "; after a destruction that failed the job is offered again"}`, async () => {
      const h = await heldInFinish({ finishFails: true });
      const d = h.destruction();
      const t0 = Date.now();
      const ending = endJobsOn(d, LOCK_CANCEL_BOUND_MS);
      // Seen while the finish step is still held: nothing waits for the job's end.
      const zeroed = await until(() => zeros(h.fd), 1_500).then(
        () => true,
        () => false,
      );
      expect(h.t.settled).toBe(false);
      await ending;
      // A job in its finish step is waited for one bound, as before.
      expect(Date.now() - t0).toBeLessThan(LOCK_CANCEL_BOUND_MS + 1_000);
      h.letFinish();
      const t1 = Date.now();
      expect(await within(h.t.run, 5_000)).toBeInstanceOf(JobEndedByDestructionError);
      expect(Date.now() - t1).toBeLessThan(1_000); // the zeroing was done: the job's end waited for nothing
      await endDestruction(d, destroyed, LOCK_CANCEL_BOUND_MS);
      if (destroyed) expect((await journalLines(h.p.id)).at(-1)).toMatchObject({ status: "cancelled", kept: false });
      else {
        expect((await statuses(h.p.id)).map((s) => s[0])).toEqual(["queued", "running"]);
        await until(() => h.offers.includes(h.p.id), 3_000).catch(() => {});
        expect(h.offers).toContain(h.p.id);
      }
      expect(zeroed).toBe(true);
      expect(zeros(h.fd)).toBe(true);
      await until(() => onlyTheTests(h.ino, h.fd), 2_000).catch(() => {});
      expect(onlyTheTests(h.ino, h.fd)).toBe(true);
      expect(await plainFiles()).toEqual([]);
      expect(await slotFree()).toBe(true);
      await until(() => workPaths().length === 0, 5_000).catch(() => {});
      expect(workPaths()).toEqual([]);
    });
  }

  it("26. a destruction in that window whose finish step still stores the transcript: the job is done as before, and the copy's bytes are zeros", async () => {
    const h = await heldInFinish();
    const d = h.destruction();
    const ending = endJobsOn(d, LOCK_CANCEL_BOUND_MS);
    const zeroed = await until(() => zeros(h.fd), 1_500).then(
      () => true,
      () => false,
    );
    h.letFinish();
    expect(await within(h.t.run, 5_000)).toMatchObject({ type: "audio.transcribe", encrypted: true });
    await ending;
    await endDestruction(d, false, LOCK_CANCEL_BOUND_MS);
    expect((await statuses(h.p.id)).map((s) => s[0])).toEqual(["queued", "running", "done"]);
    expect(zeroed).toBe(true);
    await until(() => onlyTheTests(h.ino, h.fd), 2_000).catch(() => {});
    expect(onlyTheTests(h.ino, h.fd)).toBe(true);
    expect(await slotFree()).toBe(true);
  });

  it("27. no destruction: the copy is removed and never written to, and after the job's end the app holds no descriptor on it", async () => {
    const h = await heldInFinish();
    await pause(100);
    expect(readAll(h.fd).toString("utf8")).toBe(`audio bytes ${IN_MARK} of E`);
    h.letFinish();
    expect(await within(h.t.run, 5_000)).toMatchObject({ type: "audio.transcribe", encrypted: true });
    await until(() => onlyTheTests(h.ino, h.fd), 2_000).catch(() => {});
    expect(onlyTheTests(h.ino, h.fd)).toBe(true);
    expect(readAll(h.fd).toString("utf8")).toBe(`audio bytes ${IN_MARK} of E`);
    expect(detachedOn(h.ino)).toBe(0);
    expect(workPaths()).toEqual([]);
    expect(await slotFree()).toBe(true);
  });

  it("28. a lock in that window, no destruction, the finish step still held: the lock answers as fast as before, the app holds no descriptor on the copy shortly after, nothing is written; a destruction after that lock finds nothing to overwrite", async () => {
    const h = await heldInFinish();
    const t0 = Date.now();
    await kit.repo.lockProject(h.p.id);
    expect(Date.now() - t0).toBeLessThan(1_000);
    await until(() => onlyTheTests(h.ino, h.fd), 500).catch(() => {});
    expect(onlyTheTests(h.ino, h.fd)).toBe(true);
    expect(h.t.settled).toBe(false); // the finish step is still held
    const d = h.destruction();
    const ending = endJobsOn(d, LOCK_CANCEL_BOUND_MS);
    await pause(300);
    expect(readAll(h.fd).toString("utf8")).toBe(`audio bytes ${IN_MARK} of E`);
    expect(detachedOn(h.ino)).toBe(0);
    h.letFinish();
    expect(await within(h.t.run, LOCK_CANCEL_BOUND_MS + 3_000)).not.toBe("late");
    await ending;
    await endDestruction(d, false, LOCK_CANCEL_BOUND_MS);
    expect(readAll(h.fd).toString("utf8")).toBe(`audio bytes ${IN_MARK} of E`);
    expect(onlyTheTests(h.ino, h.fd)).toBe(true);
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(true);
    await until(() => heldTemp.size === 0, 5_000).catch(() => {});
  });

  for (const how of ["refused", "second name"] as const) {
    it(`29. the guarded open ${how === "refused" ? "refuses the copy" : "finds a copy with a second name (a link another program made)"}: nothing is held and nothing written; the job and a destruction end as before`, async () => {
      let link: string | undefined;
      const h = await heldInFinish({
        atCopy: (dest) => {
          if (how === "refused") shredSeams.failFor = (path) => path === dest;
          else linkSync(dest, (link = join(temp.dir, `second-name-${randomUUID()}`)));
        },
      });
      if (link) cleanups.push(() => rmSync(link!, { force: true }));
      expect(onlyTheTests(h.ino, h.fd)).toBe(true); // nothing held, while the finish step runs
      const d = h.destruction();
      const ending = endJobsOn(d, LOCK_CANCEL_BOUND_MS);
      await pause(300);
      expect(readAll(h.fd).toString("utf8")).toBe(`audio bytes ${IN_MARK} of E`);
      expect(detachedOn(h.ino)).toBe(0);
      h.letFinish();
      expect(await within(h.t.run, 5_000)).toMatchObject({ type: "audio.transcribe", encrypted: true });
      await ending;
      await endDestruction(d, false, LOCK_CANCEL_BOUND_MS);
      expect(onlyTheTests(h.ino, h.fd)).toBe(true);
      expect(await slotFree()).toBe(true);
    });
  }

  for (const how of ["a lock", "the client's close", "nothing (the bound)"] as const) {
    it(`30. a destruction in that window whose zeroing takes long, the job in its last wait, then ${how}: ${how === "nothing (the bound)" ? "the job's end waits one bound from the zeroing's start, no longer" : "the job's end does not wait for the zeroing"}; the zeroing goes on and the descriptor is closed after it`, async () => {
      const h = await heldInFinish({ finishFails: true });
      let letZero!: () => void;
      shredSeam.hold = new Promise<void>((r) => (letZero = r));
      cleanups.push(() => letZero());
      const d = h.destruction();
      const t0 = Date.now();
      const ending = endJobsOn(d, LOCK_CANCEL_BOUND_MS);
      await until(() => detachedOn(h.ino) === 1, 1_000);
      h.letFinish();
      // The job has left its finish step and its key is gone: it is in its `finally`.
      await until(() => h.c.heldKeys === 0, 1_000);
      await pause(150);
      expect(h.t.settled).toBe(false); // it waits for the zeroing
      expect(readAll(h.fd).toString("utf8")).toBe(`audio bytes ${IN_MARK} of E`);
      if (how === "nothing (the bound)") {
        await h.t.run;
        const took = Date.now() - t0;
        expect(took).toBeGreaterThanOrEqual(LOCK_CANCEL_BOUND_MS - 100);
        expect(took).toBeLessThan(LOCK_CANCEL_BOUND_MS + 1_000);
      } else {
        const t1 = Date.now();
        if (how === "a lock") {
          void kit.repo.lockProject(h.p.id);
          await h.c.settledFor(h.p.id, Date.now() + LOCK_CANCEL_BOUND_MS);
        } else await h.c.close();
        expect(await within(h.t.run, 300)).not.toBe("late");
        expect(Date.now() - t1).toBeLessThan(600);
        expect(Date.now() - t0).toBeLessThan(LOCK_CANCEL_BOUND_MS - 400); // ended by it, not by the bound
      }
      expect(h.t.value).toBeInstanceOf(JobEndedByDestructionError);
      expect(readAll(h.fd).toString("utf8")).toBe(`audio bytes ${IN_MARK} of E`); // the zeroing is still held
      expect(linux ? fdsOn(h.ino).length : 2).toBe(2); // the app's descriptor stays open for it
      letZero();
      await until(() => zeros(h.fd), 2_000).catch(() => {});
      expect(zeros(h.fd)).toBe(true);
      await until(() => onlyTheTests(h.ino, h.fd), 2_000).catch(() => {});
      expect(onlyTheTests(h.ino, h.fd)).toBe(true);
      expect(detachedOn(h.ino)).toBe(1); // begun once
      await ending;
      await endDestruction(d, false, LOCK_CANCEL_BOUND_MS);
      await until(() => heldTemp.size === 0, 5_000).catch(() => {});
    });
  }
});

describe("FR-1210 (4): a work folder that a destruction could not move aside is the destruction's to overwrite in place", () => {
  it("31. cut while its process runs: the copy is not removed at the process's exit; the destruction overwrites it under its name", async () => {
    const { p, input } = await encrypted();
    const launcher = fakeLauncher({ exitAfterKillMs: 20 });
    const { c } = newClient(launcher);
    let fd = -1;
    copySeam.after = async (_src, dest) => void (fd = readFd(dest));
    const t = track(c.submit(p.id, tjob(input, true)));
    await until(() => launcher.procs.length === 1);
    const [dir] = workPaths();
    renameSeam.fails = (from) => from === dir;
    const d = beginDestruction(kit.lib.root, p.id);
    coverPlan(d, [{ sourceId: "s1", assetId: "a1", path: relative(kit.lib.root, input).split(sep).join("/") }]);
    await endJobsOn(d, LOCK_CANCEL_BOUND_MS);
    expect(renameSeam.refused).toBe(1);
    expect(launcher.procs[0]!.kills).toBe(1);
    expect(await within(t.run, 3_000)).toBeInstanceOf(JobEndedByDestructionError);
    expect(zeros(fd)).toBe(true);
    expect(detachedOn(fstatSync(fd, { bigint: true }).ino)).toBe(0); // overwritten where it lay, by the destruction: never through a descriptor the job kept
    await endDestruction(d, false, LOCK_CANCEL_BOUND_MS);
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(true);
    await until(() => workPaths().length === 0, 5_000).catch(() => {});
    expect(workPaths()).toEqual([]);
  });

  it("32. cut when its copy is complete and its process not yet started: the folder is not removed with the turn; the destruction overwrites the copy", async () => {
    const { p, input } = await encrypted();
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    let fd = -1;
    let d: ReturnType<typeof beginDestruction> | undefined;
    let ending: Promise<void> | undefined;
    copySeam.after = async (_src, dest) => {
      fd = readFd(dest);
      const dir = workPaths().find((w) => dest.startsWith(w + sep));
      renameSeam.fails = (from) => from === dir;
      d = beginDestruction(kit.lib.root, p.id);
      coverPlan(d, [{ sourceId: "s1", assetId: "a1", path: relative(kit.lib.root, input).split(sep).join("/") }]);
      ending = endJobsOn(d, LOCK_CANCEL_BOUND_MS);
    };
    const err = await within(c.submit(p.id, tjob(input, true)).catch((e: unknown) => e), 5_000);
    expect(err).toBeInstanceOf(JobEndedByDestructionError);
    await ending;
    expect(renameSeam.refused).toBe(1);
    expect(zeros(fd)).toBe(true);
    expect(launcher.procs).toHaveLength(0);
    await endDestruction(d!, false, LOCK_CANCEL_BOUND_MS);
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(true);
    await until(() => workPaths().length === 0, 5_000).catch(() => {});
    expect(workPaths()).toEqual([]);
  });
});

/**
 * FR-1222 (7): makes the job's last removal of its own name from the names in use (the step just before the job's last
 * step) throw once, after it has done its work. The product has no seam for a throw in the job's end; none of its steps
 * throws today. `name` is the job's work folder's name; removals of other names, and any later one, go on as they are.
 * Since FR-1252 (1) the place of a throw among the end's steps no longer decides what is skipped: nothing is.
 */
function throwAtJobsEnd(name: string) {
  const planted = new Error("planted: a step of the job's end threw");
  let thrown = 0;
  const spy = vi.spyOn(activeTemp, "delete").mockImplementation((n: string) => {
    const had = Set.prototype.delete.call(activeTemp, n);
    if (n === name && thrown === 0) {
      thrown++;
      throw planted;
    }
    return had;
  });
  cleanups.push(() => spy.mockRestore());
  return { planted, thrown: () => thrown, restore: () => spy.mockRestore() };
}

/**
 * FR-1252 (1): makes the very first step of a job's end throw once, after it has done its work: the removal of the job's
 * lock listener from the project's lock signal. `signal` is that signal, taken (`lockStopOf`) before the job is
 * submitted and before any lock, since the listeners must be seen as they are put on and a locked project gives a new
 * signal each time. The job's listener is told apart without its name: of the `abort` listeners put on with `once`,
 * it is the only one put on right behind one put on without `once` (the job's two listeners for a lock, the second
 * being the one its end takes off first). `at` is what stood at the moment of the throw: the work folders there, and
 * which of their names were in use, so that a test can show that the throw came before the work folder's removal.
 * A cleanup removes what a test that fails would leave of the job (the sets of names are shared by the file's tests).
 * `instead`: what is thrown in place of an Error (in a box, so that `undefined` can be asked for).
 * `atLastRemovalToo` (FR-1284 (1)): the removal of the job's other listener for a lock (the plain one, put on right
 * before; the last line of the job's last step) throws once as well, `plantedLast`, after doing its work. Both throws
 * stand in this one plant: a second spy on the same method would take the place of the first.
 * `notAtFirst` (after the review of FR-1284): the first step does not throw; with `atLastRemovalToo`, only the last line does.
 */
function throwAtEndsFirstStep(signal: AbortSignal, instead?: { value: unknown }, atLastRemovalToo = false, notAtFirst = false) {
  const planted: unknown = instead ? instead.value : new Error("planted: the first step of the job's end threw");
  const plantedLast = new Error("planted: the last line of the job's last step threw");
  const jobs = new Set<unknown>();
  const plains = new Set<unknown>();
  let lastPlain: unknown;
  let thrownLast = 0;
  let lastWasPlain = false;
  let thrown = 0;
  const at = { dirs: [] as string[], inUse: [] as boolean[] };
  const add = vi.spyOn(signal, "addEventListener").mockImplementation(function (this: AbortSignal, ...a: unknown[]) {
    if (a[0] === "abort") {
      const once = (a[2] as { once?: boolean } | undefined)?.once === true;
      if (once && lastWasPlain) {
        jobs.add(a[1]);
        plains.add(lastPlain);
      }
      lastWasPlain = !once;
      if (!once) lastPlain = a[1];
    }
    return (EventTarget.prototype.addEventListener as (...x: unknown[]) => void).apply(this, a);
  });
  const remove = vi.spyOn(signal, "removeEventListener").mockImplementation(function (this: AbortSignal, ...a: unknown[]) {
    (EventTarget.prototype.removeEventListener as (...x: unknown[]) => void).apply(this, a);
    if (!notAtFirst && a[0] === "abort" && jobs.has(a[1]) && thrown === 0) {
      thrown++;
      at.dirs = workPaths();
      at.inUse = at.dirs.map((d) => activeTemp.has(basename(d)));
      throw planted;
    }
    if (atLastRemovalToo && a[0] === "abort" && plains.has(a[1]) && thrownLast === 0) {
      thrownLast++;
      throw plantedLast;
    }
  });
  cleanups.push(() => {
    add.mockRestore();
    remove.mockRestore();
    for (const d of at.dirs) {
      rmSync(d, { recursive: true, force: true });
      activeTemp.delete(basename(d));
      heldTemp.delete(basename(d));
    }
  });
  return { planted, thrown: () => thrown, at, plantedLast, thrownLast: () => thrownLast };
}

/**
 * FR-1284 (1): a watch on a project's lock signal, put on before the job is submitted: `left` is every `abort` listener
 * put on it and not taken off since (test 40's count). `throwAtNextOnce(err)`: the next `abort` listener put on with
 * `once` is not put on; the call throws `err` instead, once.
 */
function watchLockSignal(signal: AbortSignal) {
  const left = new Map<unknown, number>();
  let next: { error: unknown } | undefined;
  let thrown = 0;
  const add = vi.spyOn(signal, "addEventListener").mockImplementation(function (this: AbortSignal, ...a: unknown[]) {
    if (a[0] === "abort") {
      if (next && (a[2] as { once?: boolean } | undefined)?.once === true) {
        const { error } = next;
        next = undefined;
        thrown++;
        throw error;
      }
      left.set(a[1], (left.get(a[1]) ?? 0) + 1);
    }
    return (EventTarget.prototype.addEventListener as (...x: unknown[]) => void).apply(this, a);
  });
  const remove = vi.spyOn(signal, "removeEventListener").mockImplementation(function (this: AbortSignal, ...a: unknown[]) {
    if (a[0] === "abort" && left.has(a[1])) left.delete(a[1]);
    return (EventTarget.prototype.removeEventListener as (...x: unknown[]) => void).apply(this, a);
  });
  cleanups.push(() => (add.mockRestore(), remove.mockRestore()));
  return { left: () => [...left.keys()].map((l) => (l as { name?: string }).name), throwAtNextOnce: (error: unknown) => void (next = { error }), thrown: () => thrown };
}

/**
 * FR-1284 (2): whether every run of the project the client has in hand is settled already. No clock is read: the wait
 * (`settledFor`, with a bound far off) must be over within one turn of the event loop, which it is when no run is left
 * unsettled in the client's hand, and is not when one is (it would end at the bound only).
 */
async function settledAtOnce(c: WorkerClient, projectId: string): Promise<boolean> {
  let over = false;
  void c.settledFor(projectId, Date.now() + 5_000).then(() => (over = true));
  await new Promise<void>((r) => setImmediate(r));
  await new Promise<void>((r) => setImmediate(r));
  return over;
}

describe("FR-1210, after its review: lines that no test held", () => {
  it("33. a destruction that comes during the job's very last steps (its work folder is being removed, the job no longer listens for one): the copy's bytes are zeros when the job has ended, the descriptor closed", async () => {
    const h = await heldInFinish();
    const [dir] = workPaths();
    let letRm!: () => void;
    const held = new Promise<void>((r) => (letRm = r));
    cleanups.push(() => letRm());
    let atRm = false;
    rmSeam.before = (path) => {
      if (path !== dir) return undefined;
      atRm = true;
      return held;
    };
    h.letFinish();
    await until(() => atRm, 3_000);
    expect(h.c.heldKeys).toBe(0); // the job is in its `finally`
    expect(detachedOn(h.ino)).toBe(0);
    const d = h.destruction();
    const ending = endJobsOn(d, LOCK_CANCEL_BOUND_MS);
    await pause(100);
    expect(h.t.settled).toBe(false);
    letRm();
    expect(await within(h.t.run, 5_000)).toMatchObject({ type: "audio.transcribe", encrypted: true }); // done before the destruction came
    expect(zeros(h.fd)).toBe(true); // the job's end waited for it
    expect(detachedOn(h.ino)).toBe(1);
    await ending;
    await endDestruction(d, false, LOCK_CANCEL_BOUND_MS);
    await until(() => onlyTheTests(h.ino, h.fd), 2_000).catch(() => {});
    expect(onlyTheTests(h.ino, h.fd)).toBe(true);
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(true);
    await until(() => workPaths().length === 0 && heldTemp.size === 0, 5_000).catch(() => {});
    expect(workPaths()).toEqual([]);
  });

  it("34. a destruction that comes while the copy's name is being removed, of a work folder that cannot be moved aside: the zeroing waits until the name has gone, then the bytes are zeros", async () => {
    const { p, input } = await encrypted();
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    let fd = -1;
    copySeam.after = async (_src, dest) => void (fd = readFd(dest));
    const t = track(c.submit(p.id, tjob(input, true)));
    await until(() => launcher.procs.length === 1);
    const [dir] = workPaths();
    const ino = fstatSync(fd, { bigint: true }).ino;
    let letRm!: () => void;
    const held = new Promise<void>((r) => (letRm = r));
    cleanups.push(() => letRm());
    let atRm = false;
    rmSeam.before = (path) => {
      if (path !== join(dir!, "in")) return undefined;
      atRm = true;
      return held;
    };
    launcher.procs[0]!.finish();
    await until(() => atRm, 3_000);
    expect(existsSync(join(dir!, "in"))).toBe(true); // the removal has begun and is held: the copy still has its name
    renameSeam.fails = (from) => from === dir;
    const d = beginDestruction(kit.lib.root, p.id);
    coverPlan(d, [{ sourceId: "s1", assetId: "a1", path: relative(kit.lib.root, input).split(sep).join("/") }]);
    const ending = endJobsOn(d, LOCK_CANCEL_BOUND_MS);
    await pause(150);
    expect(renameSeam.refused).toBe(1);
    // Zeroing a file that still has a name writes nothing and gives the descriptor up: it must not have been asked for yet.
    expect(detachedOn(ino)).toBe(0);
    expect(readAll(fd).toString("utf8")).toBe(`audio bytes ${IN_MARK} of E`);
    letRm();
    expect(await within(t.run, 5_000)).toBeInstanceOf(JobEndedByDestructionError);
    await until(() => zeros(fd), 2_000).catch(() => {});
    expect(zeros(fd)).toBe(true);
    expect(detachedOn(ino)).toBe(1);
    await ending;
    await endDestruction(d, false, LOCK_CANCEL_BOUND_MS);
    await until(() => onlyTheTests(ino, fd), 2_000).catch(() => {});
    expect(onlyTheTests(ino, fd)).toBe(true);
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(true);
    await until(() => workPaths().length === 0, 5_000).catch(() => {});
    expect(workPaths()).toEqual([]);
  });

  for (const by of ["a lock", "a destruction of the recording"] as const) {
    it(`35. ${by} alone in the middle of a copy of several megabytes, of a job that carries a caller's signal (never used): the rest is not written, the job ends as ${by === "a lock" ? "a lock" : "a destruction"} ends it`, async () => {
      const p = await makeProject(kit, OPEN_GOV, true, "E");
      const { key, keyId } = projectDataKey(kit.repo, p.id)!;
      const input = join(files, "long-interview.m4a.enc");
      const megabytes = 12;
      await writeFile(input, await encryptBytes(key, keyId, Buffer.alloc(megabytes * 1024 * 1024, `audio ${IN_MARK} `)));
      const launcher = fakeLauncher();
      const { c } = newClient(launcher);
      const ac = new AbortController(); // the app's Stop, which nobody presses
      let writes = 0;
      let locked: Promise<unknown> | undefined;
      let d: ReturnType<typeof beginDestruction> | undefined;
      let ending: Promise<void> | undefined;
      // The copy asks before it opens its file (1) and before each write: the lock or the destruction comes with the first write.
      copySeam.write = () => {
        if (++writes !== 2) return;
        if (by === "a lock") locked = kit.repo.lockProject(p.id);
        else {
          d = beginDestruction(kit.lib.root, p.id);
          coverPlan(d, [{ sourceId: "s1", assetId: "a1", path: relative(kit.lib.root, input).split(sep).join("/") }]);
          ending = endJobsOn(d, LOCK_CANCEL_BOUND_MS);
        }
      };
      const err = await within(c.submit(p.id, tjob(input, true, { signal: ac.signal })).catch((e: unknown) => e), 10_000);
      expect(err).toBeInstanceOf(by === "a lock" ? ProjectLockedError : JobEndedByDestructionError);
      expect(ac.signal.aborted).toBe(false);
      expect(writes).toBeGreaterThanOrEqual(2);
      expect(writes).toBeLessThan(megabytes / 2); // a whole copy is one write for each megabyte, at least
      expect(launcher.procs).toHaveLength(0);
      await locked;
      await ending;
      if (d) await endDestruction(d, false, LOCK_CANCEL_BOUND_MS);
      expect(await plainFiles()).toEqual([]);
      expect(await slotFree()).toBe(true);
      await until(() => heldTemp.size === 0, 5_000).catch(() => {});
      if (by === "a lock") {
        await kit.repo.unlockProject(p.id, PASS);
        expect(await statuses(p.id)).toEqual([
          ["queued", undefined, true],
          ["cancelled", "PROJECT_LOCKED", true],
        ]);
      }
    });
  }

  it("36. no descriptor is closed on the service's thread: the job's code has no synchronous close (the last close of a removed file frees its blocks)", () => {
    const source = readFileSync(new URL("./worker-client.ts", import.meta.url), "utf8");
    expect(source).toContain("close as closeFd");
    expect(source).not.toMatch(/closeSync/);
  });

  it("37. FR-1222 (7): a step of the job's end throws after a destruction came during it: the job's last step still runs, the copy's bytes are zeros when the job has ended, the descriptor closed", async () => {
    const h = await heldInFinish();
    const [dir] = workPaths();
    const plant = throwAtJobsEnd(basename(dir!));
    let letRm!: () => void;
    const held = new Promise<void>((r) => (letRm = r));
    cleanups.push(() => letRm());
    let atRm = false;
    rmSeam.before = (path) => {
      if (path !== dir) return undefined;
      atRm = true;
      return held;
    };
    h.letFinish();
    await until(() => atRm, 3_000);
    expect(h.c.heldKeys).toBe(0); // the job is in its `finally`
    expect(detachedOn(h.ino)).toBe(0);
    const d = h.destruction();
    const ending = endJobsOn(d, LOCK_CANCEL_BOUND_MS);
    await pause(100);
    expect(h.t.settled).toBe(false);
    expect(plant.thrown()).toBe(0);
    letRm();
    // The same object, not its text: the run's errors pass through a step that may rewrite a stack.
    expect(await within(h.t.run, 5_000)).toBe(plant.planted);
    expect(plant.thrown()).toBe(1);
    expect(zeros(h.fd)).toBe(true); // the last step ran, and the job's end waited for the zeroing
    expect(detachedOn(h.ino)).toBe(1);
    plant.restore();
    expect(await within(ending, 5_000)).not.toBe("late");
    expect(await within(endDestruction(d, false, LOCK_CANCEL_BOUND_MS), 5_000)).not.toBe("late");
    await until(() => onlyTheTests(h.ino, h.fd), 2_000).catch(() => {});
    expect(onlyTheTests(h.ino, h.fd)).toBe(true);
    expect(activeTemp.has(basename(dir!))).toBe(false);
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(true);
    await until(() => workPaths().length === 0 && heldTemp.size === 0, 5_000).catch(() => {});
    expect(workPaths()).toEqual([]);
    expect(heldTemp.size).toBe(0);
  });

  // On the code before the repair this fails only on Linux: elsewhere `onlyTheTests` is always true, as for test 27.
  it("38. FR-1222 (7): a step of the job's end throws and no destruction came: the copy is never written to, and after the job's end the app holds no descriptor on it", async () => {
    const h = await heldInFinish();
    const [dir] = workPaths();
    const plant = throwAtJobsEnd(basename(dir!));
    h.letFinish();
    expect(await within(h.t.run, 5_000)).toBe(plant.planted);
    expect(plant.thrown()).toBe(1);
    plant.restore();
    await until(() => onlyTheTests(h.ino, h.fd), 2_000).catch(() => {});
    expect(onlyTheTests(h.ino, h.fd)).toBe(true);
    expect(detachedOn(h.ino)).toBe(0);
    expect(readAll(h.fd).toString("utf8")).toBe(`audio bytes ${IN_MARK} of E`);
    expect(activeTemp.has(basename(dir!))).toBe(false);
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(true);
    await until(() => workPaths().length === 0 && heldTemp.size === 0, 5_000).catch(() => {});
    expect(workPaths()).toEqual([]);
    expect(heldTemp.size).toBe(0);
  });

  // The throw of 37 and 38 stands just before the last step. This one stands at the very first step of the job's end,
  // so that the guard cannot be narrowed to the end's tail unseen. FR-1252 (1): no step behind the throw is skipped
  // either: the work folder and its names are gone when the job has ended. (The descriptor alone fails only on Linux.)
  it("39. FR-1222 (7), FR-1252 (1): the first step of the job's end throws and no destruction came: the caller gets that error, the job's last step still runs and so does every step between: the work folder and its names gone, the key dropped, the slot free", async () => {
    const h = await heldInFinish({ throwAtEndsFirstStep: true });
    const plant = h.plant!;
    const [dir] = workPaths();
    const name = basename(dir!);
    h.letFinish();
    expect(await within(h.t.run, 5_000)).toBe(plant.planted);
    expect(plant.thrown()).toBe(1);
    expect(plant.at).toEqual({ dirs: [dir], inUse: [true] }); // the throw came before the work folder's removal
    expect(existsSync(dir!)).toBe(false);
    expect(activeTemp.has(name)).toBe(false);
    expect(heldTemp.has(name)).toBe(false);
    expect(h.c.heldKeys).toBe(0);
    await until(() => onlyTheTests(h.ino, h.fd), 2_000).catch(() => {});
    expect(onlyTheTests(h.ino, h.fd)).toBe(true);
    expect(detachedOn(h.ino)).toBe(0);
    expect(readAll(h.fd).toString("utf8")).toBe(`audio bytes ${IN_MARK} of E`);
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(true);
    expect(workPaths()).toEqual([]);
    // After its review: the job's mark has left the client too. Asked without a cast: the client's sweep of stale work
    // folders (at the start of `resumePending`) passes over a folder named after a job it still has marked as running.
    const stale = join(kit.lib.root, ".tmp", name);
    mkdirSync(stale, { recursive: true });
    cleanups.push(() => rmSync(stale, { recursive: true, force: true }));
    await h.c.resumePending(undefined, { shouldStop: () => true });
    expect(existsSync(stale)).toBe(false);
  });

  it("40. FR-1210 (2), from the review of FR-1222 (7): when a job has ended, nothing it put on the project's lock signal is left there", async () => {
    const { p, input } = await encrypted();
    const signal = kit.repo.lockStopOf(p.id);
    const left = new Map<unknown, number>();
    const add = vi.spyOn(signal, "addEventListener").mockImplementation(function (this: AbortSignal, ...a: unknown[]) {
      if (a[0] === "abort") left.set(a[1], (left.get(a[1]) ?? 0) + 1);
      return (EventTarget.prototype.addEventListener as (...x: unknown[]) => void).apply(this, a);
    });
    const remove = vi.spyOn(signal, "removeEventListener").mockImplementation(function (this: AbortSignal, ...a: unknown[]) {
      if (a[0] === "abort" && left.has(a[1])) left.delete(a[1]);
      return (EventTarget.prototype.removeEventListener as (...x: unknown[]) => void).apply(this, a);
    });
    cleanups.push(() => (add.mockRestore(), remove.mockRestore()));
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    const t = track(c.submit(p.id, tjob(input, true)));
    await until(() => launcher.procs.length === 1);
    expect(left.size).toBeGreaterThan(0); // the job listens for a lock while it runs
    launcher.procs[0]!.finish();
    expect(await within(t.run, 5_000)).toMatchObject({ type: "audio.transcribe", encrypted: true });
    expect(signal.aborted).toBe(false);
    expect([...left.keys()].map((l) => (l as { name?: string }).name)).toEqual([]);
    expect(await slotFree()).toBe(true);
  });

  it("41. FR-1252 (1): the first step of the job's end throws, of a job whose copy failed at its turn: the caller gets that error, and the turn is still given back, the work folder and its names gone", async () => {
    const { p, input } = await encrypted();
    const sealed = await readFile(input);
    await writeFile(input, sealed.subarray(0, sealed.length - 9));
    const plant = throwAtEndsFirstStep(kit.repo.lockStopOf(p.id));
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    let own: unknown;
    copySeam.failed = async (err) => void (own = err);
    const err = await within(c.submit(p.id, tjob(input, true)).catch((e: unknown) => e), 5_000);
    expect(own).toBeInstanceOf(Error); // the copy failed by itself: the job had its turn and never handed it over
    expect(err).toBe(plant.planted);
    expect(plant.thrown()).toBe(1);
    expect(plant.at.dirs).toHaveLength(1);
    expect(plant.at.inUse).toEqual([true]); // the throw came before the work folder's removal
    const name = basename(plant.at.dirs[0]!);
    expect(launcher.procs).toHaveLength(0);
    expect(await slotFree()).toBe(true);
    expect(workPaths()).toEqual([]);
    expect(activeTemp.has(name)).toBe(false);
    expect(heldTemp.has(name)).toBe(false);
    expect(c.heldKeys).toBe(0);
    expect(await plainFiles()).toEqual([]);
  });

  it("42. FR-1252 (1): two steps of the job's end throw, the first and one near its end: the caller gets the first error, the second is thrown too (nothing between was skipped), and nothing after it is skipped either", async () => {
    const h = await heldInFinish({ throwAtEndsFirstStep: true });
    const first = h.plant!;
    const [dir] = workPaths();
    const name = basename(dir!);
    const second = throwAtJobsEnd(name);
    h.letFinish();
    expect(await within(h.t.run, 5_000)).toBe(first.planted);
    expect(first.thrown()).toBe(1);
    expect(second.thrown()).toBe(1);
    second.restore();
    expect(first.at).toEqual({ dirs: [dir], inUse: [true] });
    expect(existsSync(dir!)).toBe(false);
    expect(activeTemp.has(name)).toBe(false);
    expect(heldTemp.has(name)).toBe(false);
    expect(h.c.heldKeys).toBe(0);
    await until(() => onlyTheTests(h.ino, h.fd), 2_000).catch(() => {});
    expect(onlyTheTests(h.ino, h.fd)).toBe(true);
    expect(detachedOn(h.ino)).toBe(0);
    expect(readAll(h.fd).toString("utf8")).toBe(`audio bytes ${IN_MARK} of E`);
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(true);
    expect(workPaths()).toEqual([]);
  });

  it("43. FR-1252 (1): the first step of the job's end throws, of a job a lock cut in the middle of its copy: the caller gets that error, the cancel is recorded as before, and the place the lock held is released, the turn given back", async () => {
    const p = await makeProject(kit, OPEN_GOV, true, "E");
    const { key, keyId } = projectDataKey(kit.repo, p.id)!;
    const input = join(files, "long-interview.m4a.enc");
    const megabytes = 12;
    await writeFile(input, await encryptBytes(key, keyId, Buffer.alloc(megabytes * 1024 * 1024, `audio ${IN_MARK} `)));
    const plant = throwAtEndsFirstStep(kit.repo.lockStopOf(p.id)); // the project's one signal, taken before the lock
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    let writes = 0;
    let locked: Promise<unknown> | undefined;
    let heldAtLock: string[] = [];
    copySeam.write = () => {
      if (++writes !== 2) return;
      heldAtLock = workPaths().map((d) => basename(d));
      locked = kit.repo.lockProject(p.id);
    };
    const err = await within(c.submit(p.id, tjob(input, true)).catch((e: unknown) => e), 10_000);
    expect(err).toBe(plant.planted); // the end's error stands in place of the lock's, as any error of the job's end does
    expect(plant.thrown()).toBe(1);
    expect(heldAtLock).toHaveLength(1);
    expect(launcher.procs).toHaveLength(0);
    expect(await within(locked!, 5_000)).not.toBe("late");
    expect(heldTemp.has(heldAtLock[0]!)).toBe(false);
    expect(activeTemp.has(heldAtLock[0]!)).toBe(false);
    expect(workPaths()).toEqual([]);
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(true);
    expect(c.heldKeys).toBe(0);
    await kit.repo.unlockProject(p.id, PASS);
    expect(await statuses(p.id)).toEqual([
      ["queued", undefined, true],
      ["cancelled", "PROJECT_LOCKED", true],
    ]);
  });

  it("44. FR-1252 (1): the removal of the work folder before the turn's give-back throws, of a job whose copy failed at its turn: the caller gets that error, the turn is given back all the same, and the folder goes at the next removal", async () => {
    const { p, input } = await encrypted();
    const sealed = await readFile(input);
    await writeFile(input, sealed.subarray(0, sealed.length - 9));
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    const planted = new Error("planted: the removal before the turn's give-back threw");
    let failed = false;
    let thrown = 0;
    let dir = "";
    let inUse = false;
    copySeam.failed = async () => void (failed = true);
    // Thrown by the call itself (no rejected promise, which the job's end swallows), at the first removal of the work
    // folder after the copy has failed: the one that stands before the turn's give-back.
    rmSeam.before = (path) => {
      if (!failed || thrown > 0 || !workPaths().includes(path)) return undefined;
      thrown++;
      dir = path;
      inUse = activeTemp.has(basename(path));
      throw planted;
    };
    cleanups.push(() => {
      if (dir === "") return;
      rmSync(dir, { recursive: true, force: true });
      activeTemp.delete(basename(dir));
      heldTemp.delete(basename(dir));
    });
    const err = await within(c.submit(p.id, tjob(input, true)).catch((e: unknown) => e), 5_000);
    expect(err).toBe(planted);
    expect(thrown).toBe(1);
    expect(inUse).toBe(true); // the throw came in the job's end, before its name left the names in use
    expect(launcher.procs).toHaveLength(0);
    expect(await slotFree()).toBe(true);
    expect(workPaths()).toEqual([]);
    expect(activeTemp.has(basename(dir))).toBe(false);
    expect(heldTemp.has(basename(dir))).toBe(false);
    expect(c.heldKeys).toBe(0);
    expect(await plainFiles()).toEqual([]);
  });

  it("45. FR-1252 (1), after its review: the first step of the job's end throws, of a job a destruction cut as it was granted its turn, its work folder left in place (it cannot be moved aside): the caller gets that error, the turn is given back, and the place is released once the destruction has overwritten the folder", async () => {
    const give = await holdSlot();
    const { p, input } = await encrypted();
    const plant = throwAtEndsFirstStep(kit.repo.lockStopOf(p.id));
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    const t = track(c.submit(p.id, tjob(input, true)));
    await until(() => t.settled || withTmp().length === 1);
    await pause(50);
    const [dir] = workPaths();
    const name = basename(dir!);
    renameSeam.fails = (from) => from === dir;
    const d = beginDestruction(kit.lib.root, p.id);
    coverPlan(d, [{ sourceId: "s1", assetId: "a1", path: relative(kit.lib.root, input).split(sep).join("/") }]);
    // As test 12: the turn is granted, then the destruction ends the job (its stop is aborted before the job goes on).
    give();
    const ending = endJobsOn(d, 2_000);
    expect(renameSeam.refused).toBe(1); // cut already, and left in place
    expect(heldTemp.has(name)).toBe(true); // its place is held from the cut on
    expect(await within(t.run, 5_000)).toBe(plant.planted);
    expect(plant.thrown()).toBe(1);
    expect(plant.at).toEqual({ dirs: [dir], inUse: [true] }); // the throw came with the folder there, under its own name
    expect(await within(ending, 5_000)).not.toBe("late");
    expect(await within(endDestruction(d, false, 2_000), 5_000)).not.toBe("late");
    expect(copySeam.asked).toEqual([]);
    expect(launcher.procs).toHaveLength(0);
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(true);
    await until(() => workPaths().length === 0 && !heldTemp.has(name), 5_000).catch(() => {});
    expect(workPaths()).toEqual([]);
    expect(heldTemp.has(name)).toBe(false);
    expect(activeTemp.has(name)).toBe(false);
    expect(c.heldKeys).toBe(0);
  });

  it("46. FR-1252 (1), after its review: the first step of the job's end throws `undefined`: it counts as an error all the same (the run is rejected with it), and nothing is left", async () => {
    const { p, input } = await encrypted();
    const plant = throwAtEndsFirstStep(kit.repo.lockStopOf(p.id), { value: undefined });
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    const run = c.submit(p.id, tjob(input, true)).then(
      () => ["resolved"],
      (e: unknown) => ["rejected", e],
    );
    await until(() => launcher.procs.length === 1);
    launcher.procs[0]!.finish();
    expect(await within(run, 5_000)).toEqual(["rejected", undefined]);
    expect(plant.thrown()).toBe(1);
    expect(plant.at.inUse).toEqual([true]);
    expect(workPaths()).toEqual([]);
    expect(activeTemp.has(basename(plant.at.dirs[0]!))).toBe(false);
    expect(heldTemp.has(basename(plant.at.dirs[0]!))).toBe(false);
    expect(await slotFree()).toBe(true);
    expect(c.heldKeys).toBe(0);
    expect(await plainFiles()).toEqual([]);
  });

  it("47. FR-1284 (1): the first step of the job's end throws and so does the last line of its last step: the caller gets the first error, not the last step's", async () => {
    const h = await heldInFinish({ throwAtEndsFirstStep: true, atLastRemovalToo: true });
    const plant = h.plant!;
    const [dir] = workPaths();
    const name = basename(dir!);
    h.letFinish();
    expect(await within(h.t.run, 5_000)).toBe(plant.planted);
    expect(plant.thrown()).toBe(1);
    expect(plant.thrownLast()).toBe(1); // the last step ran to its last line
    expect(existsSync(dir!)).toBe(false);
    expect(activeTemp.has(name)).toBe(false);
    expect(heldTemp.has(name)).toBe(false);
    expect(h.c.heldKeys).toBe(0);
    await until(() => onlyTheTests(h.ino, h.fd), 2_000).catch(() => {});
    expect(onlyTheTests(h.ino, h.fd)).toBe(true);
    expect(detachedOn(h.ino)).toBe(0);
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(true);
    expect(workPaths()).toEqual([]);
  });

  it("48. FR-1284 (1): the close of the job's descriptor throws in its last step (no destruction, no lock): the caller gets that error, and nothing the job put on the project's lock signal is left there", async () => {
    let watch!: ReturnType<typeof watchLockSignal>;
    const h = await heldInFinish({ onLockSignal: (signal) => void (watch = watchLockSignal(signal)) });
    expect(watch.left().length).toBeGreaterThan(0); // the job listens for a lock while it runs
    const planted = new Error("planted: the close in the job's last step threw");
    closeSeam.error = planted;
    closeSeam.ino = h.ino;
    h.letFinish();
    expect(await within(h.t.run, 5_000)).toBe(planted);
    expect(closeSeam.thrown).toBe(1);
    expect(watch.left()).toEqual([]);
    await until(() => onlyTheTests(h.ino, h.fd), 2_000).catch(() => {});
    expect(onlyTheTests(h.ino, h.fd)).toBe(true); // the real close was done before the throw
    expect(detachedOn(h.ino)).toBe(0);
    expect(readAll(h.fd).toString("utf8")).toBe(`audio bytes ${IN_MARK} of E`);
    expect(h.c.heldKeys).toBe(0);
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(true);
    expect(workPaths()).toEqual([]);
  });

  it("49. FR-1284 (2): the registration's leave throws at the end of the run: the caller gets that error, the run is settled and out of the client's hand at once, and a second job of the project runs and ends", async () => {
    const h = await heldInFinish();
    const planted = new Error("planted: the registration's leave threw at the end of the run");
    leaveSeam.armed = { value: planted };
    h.letFinish();
    expect(await within(h.t.run, 5_000)).toBe(planted);
    expect(leaveSeam.thrown).toBe(1);
    expect(await settledAtOnce(h.c, h.p.id)).toBe(true);
    expect(h.c.heldKeys).toBe(0);
    expect(workPaths()).toEqual([]);
    expect(await slotFree()).toBe(true);
    const second = track(h.c.submit(h.p.id, tjob(h.input, true)));
    await until(() => second.settled || h.launcher.procs.length === 2);
    h.launcher.procs[1]!.finish();
    expect(await within(second.run, 5_000)).toMatchObject({ type: "audio.transcribe", encrypted: true });
    expect(await settledAtOnce(h.c, h.p.id)).toBe(true);
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(true);
    expect(workPaths()).toEqual([]);
  });

  it("50. FR-1284 (2): the registration's leave throws `undefined` at the end of the run: it counts as an error all the same (the run is rejected with it), and the run is settled", async () => {
    const { p, input } = await encrypted();
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    const run = c.submit(p.id, tjob(input, true)).then(
      () => ["resolved"],
      (e: unknown) => ["rejected", e],
    );
    await until(() => launcher.procs.length === 1);
    leaveSeam.armed = { value: undefined };
    launcher.procs[0]!.finish();
    expect(await within(run, 5_000)).toEqual(["rejected", undefined]);
    expect(leaveSeam.thrown).toBe(1);
    expect(await settledAtOnce(c, p.id)).toBe(true);
    expect(workPaths()).toEqual([]);
    expect(await slotFree()).toBe(true);
    expect(c.heldKeys).toBe(0);
    expect(await plainFiles()).toEqual([]);
  });

  it("51. FR-1284 (1): the wait for the zeroing throws in the job's last step (a destruction came during the job's end): the caller gets that error, nothing the job put on the lock signal is left there, and the zeroing goes on by itself: the copy's bytes are zeros, the descriptor closed", async () => {
    let watch!: ReturnType<typeof watchLockSignal>;
    const h = await heldInFinish({ onLockSignal: (signal) => void (watch = watchLockSignal(signal)) });
    const [dir] = workPaths();
    let letRm!: () => void;
    const held = new Promise<void>((r) => (letRm = r));
    cleanups.push(() => letRm());
    let atRm = false;
    rmSeam.before = (path) => {
      if (path !== dir) return undefined;
      atRm = true;
      return held;
    };
    h.letFinish();
    await until(() => atRm, 3_000);
    expect(h.c.heldKeys).toBe(0); // the job is in its `finally`
    const d = h.destruction();
    const ending = endJobsOn(d, LOCK_CANCEL_BOUND_MS);
    await pause(100);
    expect(h.t.settled).toBe(false);
    expect(detachedOn(h.ino)).toBe(0);
    // The next listener put on the lock signal with `once` is the wait's own (the job's end puts on no other from here).
    const planted = new Error("planted: the wait for the zeroing threw in the job's last step");
    watch.throwAtNextOnce(planted);
    letRm();
    expect(await within(h.t.run, 5_000)).toBe(planted);
    expect(watch.thrown()).toBe(1);
    expect(watch.left()).toEqual([]);
    expect(detachedOn(h.ino)).toBe(1); // the zeroing had begun: the throw came at the wait for it
    await until(() => zeros(h.fd), 5_000).catch(() => {});
    expect(zeros(h.fd)).toBe(true);
    expect(await within(ending, 5_000)).not.toBe("late");
    expect(await within(endDestruction(d, false, LOCK_CANCEL_BOUND_MS), 5_000)).not.toBe("late");
    await until(() => onlyTheTests(h.ino, h.fd), 2_000).catch(() => {});
    expect(onlyTheTests(h.ino, h.fd)).toBe(true);
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(true);
    await until(() => workPaths().length === 0 && heldTemp.size === 0, 5_000).catch(() => {});
    expect(workPaths()).toEqual([]);
    expect(heldTemp.size).toBe(0);
  });

  it("52. FR-1284 (2), after its review: a job with a second registration (its result goes into its own folder): the first registration's leave throws at the end of the run and the second's throws too: the second is left all the same, once, the caller gets the first error, and the run is settled", async () => {
    const h = await heldInFinish({ ownFolder: true });
    const planted = new Error("planted: the first registration's leave threw at the end of the run");
    const plantedSecond = new Error("planted: the second registration's leave threw at the end of the run");
    leaveSeam.armed = { value: planted };
    leaveSeam.armedFolder = { value: plantedSecond };
    h.letFinish();
    expect(await within(h.t.run, 5_000)).toBe(planted);
    expect(leaveSeam.thrown).toBe(1);
    // From the first throw on: the second registration is left, once, and nothing else.
    expect(leaveSeam.log.slice(leaveSeam.log.indexOf("plain threw"))).toEqual(["plain threw", "folder", "folder threw"]);
    expect(await settledAtOnce(h.c, h.p.id)).toBe(true);
    expect(h.c.heldKeys).toBe(0);
    expect(workPaths()).toEqual([]);
    expect(await slotFree()).toBe(true);
    expect(await plainFiles()).toEqual([]);
    // Nothing left held: a second job of the project, with a folder of its own as well, runs and ends.
    const again = randomUUID();
    const second = track(h.c.submit(h.p.id, tjob(h.input, true, { id: again, output: join(kit.lib.root, ".tmp", `worker-${again}`, "transcript") })));
    await until(() => second.settled || h.launcher.procs.length === 2);
    h.launcher.procs[1]!.finish();
    expect(await within(second.run, 5_000)).toMatchObject({ type: "audio.transcribe", encrypted: true });
    expect(await settledAtOnce(h.c, h.p.id)).toBe(true);
    expect(workPaths()).toEqual([]);
    expect(await slotFree()).toBe(true);
  });

  it("53. FR-1284 (1), after its review: only the last line of the job's last step throws (the removal of its plain listener for a lock): the caller gets that error, and the line did its work before", async () => {
    const h = await heldInFinish({ atLastRemovalOnly: true });
    const plant = h.plant!;
    h.letFinish();
    expect(await within(h.t.run, 5_000)).toBe(plant.plantedLast);
    expect(plant.thrown()).toBe(0);
    expect(plant.thrownLast()).toBe(1);
    expect(h.c.heldKeys).toBe(0);
    await until(() => onlyTheTests(h.ino, h.fd), 2_000).catch(() => {});
    expect(onlyTheTests(h.ino, h.fd)).toBe(true);
    expect(detachedOn(h.ino)).toBe(0);
    expect(await plainFiles()).toEqual([]);
    expect(await slotFree()).toBe(true);
    expect(workPaths()).toEqual([]);
    expect(await settledAtOnce(h.c, h.p.id)).toBe(true);
  });
});
