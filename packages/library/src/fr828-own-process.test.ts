/**
 * FR-828 point 4: each transcription runs in a process of its own, which the engine starts and KILLS (SIGKILL) at a
 * lock, a cancel, a destruction of its recording and the library's close (design-FR828P4.md, G.2: K1 to K20, K22 to
 * K25; stage 2 of round 29).
 *
 * Two stand-ins: the program `tests/fixtures/job-process-standin.mjs`, started through the real launcher
 * (`defaultJobProcessLauncher` with its `command`), which speaks the line protocol of `ao_worker.one_job` and behaves as
 * the mode it is given; and, where a test must decide when a process exits, a fake launcher whose `exited` the test
 * resolves by hand. Every process a test starts is ended by the test (afterEach), also when it fails.
 */
import { spawn, spawnSync, type StdioOptions } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Project, SourceFile } from "@ao/core";
import { PASS, OPEN_GOV, addSource, makeKit, makeProject, scratchFile, type Kit } from "./export/test-kit.js";
import { shredSeams } from "./fs/shred.js";
import { parseJobJournal } from "./job-journal.js";
import {
  TRANSCRIPTION_SLOTS,
  acquireSlot,
  defaultJobProcessLauncher,
  jobProcessEnv,
  jobProcessSeams,
  readLines,
  resetSlotsForTest,
  workerArgv,
  type JobProcess,
  type JobProcessExit,
  type JobProcessLauncher,
  type JobProcessRequest,
  type OneJobEvent,
} from "./job-process.js";
import { ProjectLockedError } from "./repo/errors.js";
import { decryptBytes, encryptBytes } from "./repo/io.js";
import { projectDataKey } from "./repo/repo.js";
import { startMediaWorker } from "./media-worker.js";
import { createModelJobStage, reconcileModelJobStages } from "./model-job-stage.js";
import { mediaWorkerSourceDir } from "./resources.js";
import { destroyRaw } from "./retention.js";
import { heldTemp } from "./tmp-registry.js";
import { transcriptionJob } from "./transcription-jobs.js";
import {
  EXIT_AFTER_LAST_FRAME_MS,
  JobEndedByDestructionError,
  JobInterruptedError,
  LOCK_CANCEL_BOUND_MS,
  WorkerClient,
  WorkerJobError,
  WorkerUnavailableError,
  publishSeams,
  runSeams,
  type JobResult,
  type WorkerJob,
  type WorkerEndpoint,
} from "./worker-client.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const STANDIN = resolve(HERE, "../tests/fixtures/job-process-standin.mjs");
const FAKE_SPEECH_BIN = resolve(HERE, "../tests/fixtures/fake-speech/ao-worker");
const REPO_ROOT = resolve(HERE, "../../..");

let scratch: string;
let control: string;
/** Every process started in a test (killed in afterEach if it still runs). */
const started: Array<{ readonly pid?: number | undefined }> = [];
const cleanups: Array<() => Promise<void> | void> = [];

/** Whether `pid` is a running process (a zombie, exited but not yet reaped by its new parent, counts as gone). */
const alive = (pid: number | undefined): boolean => {
  if (pid === undefined) return false;
  try {
    process.kill(pid, 0);
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== "ESRCH";
  }
  if (process.platform !== "linux") return true;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3) !== "Z";
  } catch {
    return false;
  }
};

async function until(fn: () => boolean | Promise<boolean>, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** The real launcher, running the stand-in program in `mode`; each process it starts is recorded. */
function standinLauncher(mode: string, onLog?: (line: string) => void, more: { frameMaxBytes?: number; logLineMaxBytes?: number } = {}): JobProcessLauncher & { procs: JobProcess[] } {
  const real = defaultJobProcessLauncher({ command: [process.execPath, STANDIN, mode], ...(onLog ? { onLog } : {}), ...more });
  const procs: JobProcess[] = [];
  return {
    procs,
    start(request, opts) {
      const p = real.start(request, opts);
      procs.push(p);
      started.push(p);
      return p;
    },
  };
}

/** The stand-in program's launcher, in `modes[n]` for its n-th process (the last mode for any later one). */
function sequenceLauncher(modes: string[]): JobProcessLauncher & { procs: JobProcess[] } {
  const procs: JobProcess[] = [];
  return {
    procs,
    start(request, opts) {
      const p = standinLauncher(modes[Math.min(procs.length, modes.length - 1)]!).start(request, opts);
      procs.push(p);
      return p;
    },
  };
}

/** What the stand-in of `pid` reported it was given. */
function report(pid: number): { request: Record<string, unknown>; argv: string[]; cwd: string; env: Record<string, string> } {
  return JSON.parse(readFileSync(join(control, `standin-${pid}.json`), "utf8"));
}

/** `p`, or "late" when it has not settled within `ms` (so that a wait that never ends fails by assertion). */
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

async function frames(p: JobProcess): Promise<unknown[]> {
  const out: unknown[] = [];
  for (;;) {
    const e = await p.next();
    if (e === "eof") return out;
    out.push(e);
  }
}

const request = (over: Partial<JobProcessRequest> = {}): JobProcessRequest => ({
  type: "audio.transcribe",
  input: join(scratch, "in.wav"),
  output: join(scratch, "job", "out"),
  params: {},
  ...over,
});

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "ao-fr828-"));
  control = join(scratch, "control");
  await mkdir(control);
  await mkdir(join(scratch, "job", "tmp"), { recursive: true });
  await writeFile(join(scratch, "in.wav"), "audio bytes");
  process.env.AO_FAKE_SPEECH_CONTROL = control;
});

afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
  for (const p of started.splice(0)) {
    if (alive(p.pid)) {
      try {
        process.kill(p.pid!, "SIGKILL");
      } catch {
        // gone meanwhile
      }
    }
  }
  delete process.env.AO_FAKE_SPEECH_CONTROL;
  await rm(scratch, { recursive: true, force: true });
  // F5: the one transcription slot is shared by every test of the file: a test that leaves it taken fails here, loudly,
  // and the slot is freed so that the tests after it do not wait on it.
  let free = await slotFree(20);
  for (const end = Date.now() + 3_000; !free && Date.now() < end; free = await slotFree(20)) await new Promise((r) => setTimeout(r, 20));
  if (!free) {
    resetSlotsForTest();
    throw new Error("the transcription slot was not free after the test (freed now for the tests after it)");
  }
});

/** Sets environment variables for one test (restored afterwards). */
function withEnv(vars: Record<string, string | undefined>): void {
  const before = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  cleanups.push(() => {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

describe("FR-828 point 4: the job process launcher", () => {
  it("runs one request through the line protocol: accepted, progress, one done; exit 0; the request line carries this process's id", async () => {
    const launcher = standinLauncher("ok");
    const p = launcher.start(request(), { tmpDir: join(scratch, "job", "tmp") });
    expect(typeof p.pid).toBe("number");
    const got = await frames(p);
    expect(got.map((f) => (f as { event: string }).event)).toEqual(["accepted", "progress", "done"]);
    expect(got[0]).toEqual({ event: "accepted", pid: p.pid }); // the helper's own pid, kept for the engine to compare
    expect(await p.exited).toEqual({ code: 0, signal: null, startFailed: false });
    const r = report(p.pid!);
    expect(r.request).toEqual({ ...request(), parent: process.pid });
  });

  it("any line that is not a frame is `malformed` (not JSON, not an object, an unknown event)", async () => {
    const launcher = standinLauncher("not-json");
    const p = launcher.start(request(), { tmpDir: join(scratch, "job", "tmp") });
    expect(await frames(p)).toEqual([{ event: "accepted", pid: p.pid }, { event: "malformed" }, expect.objectContaining({ event: "done" })]);
    await p.exited;
  });

  it("K3: kill() cannot be refused: a process that traps SIGTERM is dead within 1 s (SIGKILL)", async () => {
    const launcher = standinLauncher("trapterm");
    const p = launcher.start(request(), { tmpDir: join(scratch, "job", "tmp") });
    await until(() => existsSync(join(control, `held-${p.pid}`)));
    const t0 = Date.now();
    p.kill();
    // A SIGTERM (which the stand-in ignores) would never end it: "late" after 1 s, and the next line fails.
    const exit = await within(p.exited, 1_000);
    expect(exit).toEqual({ code: null, signal: "SIGKILL", startFailed: false });
    expect(Date.now() - t0).toBeLessThan(1_050);
    expect(alive(p.pid)).toBe(false);
    expect(() => p.kill()).not.toThrow(); // a second kill of a process gone: nothing
  });

  it("K23 (launcher): a program that does not exist: `exited` resolves (startFailed) at once, the frames end, kill() does not throw", async () => {
    const launcher = defaultJobProcessLauncher({ command: [join(scratch, "no-such-program")] });
    const t0 = Date.now();
    const p = launcher.start(request(), { tmpDir: join(scratch, "job", "tmp") });
    expect(p.pid).toBeUndefined();
    expect(await within(p.exited, 1_000)).toEqual({ code: null, signal: null, startFailed: true });
    expect(Date.now() - t0).toBeLessThan(1_100);
    expect(await p.next()).toBe("eof");
    expect(() => p.kill()).not.toThrow();
  });

  it.runIf(process.platform === "linux" || process.platform === "darwin")("K23: distinguishes exec failures from worker exit codes", async () => {
    const bad = join(scratch, "non-executable");
    await writeFile(bad, "", { mode: 0o600 });
    for (const command of [[bad], ["ao-missing-one-job-program"]]) {
      const p = defaultJobProcessLauncher({ command }).start(request(), { tmpDir: scratch });
      expect(await p.exited).toEqual({ code: null, signal: null, startFailed: true });
      expect(await p.next()).toBe("eof");
    }
    for (const code of [126, 127]) {
      const command = ["/bin/sh", "-c", `exit ${code}`];
      const p = defaultJobProcessLauncher({ command }).start(request(), { tmpDir: scratch });
      expect(await p.exited).toEqual({ code, signal: null, startFailed: false });
    }
  });

  it("K24 (launcher): a chatty standard error (1 MB) does not block the process: its done frame comes and it exits 0; the lines go to onLog", async () => {
    const lines: string[] = [];
    const launcher = standinLauncher("chatty", (l) => lines.push(l));
    const p = launcher.start(request(), { tmpDir: join(scratch, "job", "tmp") });
    // Bounded: an undrained standard error blocks the process for ever in its write.
    const got = await Promise.race([frames(p), new Promise<"blocked">((r) => setTimeout(() => r("blocked"), 10_000))]);
    expect(got).not.toBe("blocked");
    expect((got as unknown[]).at(-1)).toEqual(expect.objectContaining({ event: "done" }));
    expect((await p.exited).code).toBe(0);
    await until(() => lines.filter((l) => l === "x".repeat(1023)).length === 1024, 5_000).catch(() => {
      throw new Error(`onLog got ${lines.length} lines: ${JSON.stringify(lines.filter((l) => !l.startsWith("xxxx")).slice(0, 3))}`);
    });
  });

  it("F7: the line reader keeps at most its bound of one line: the rest of that line is dropped while it is read (reported at once), the next line is whole", async () => {
    const input = new PassThrough();
    const got: Array<[string, boolean]> = [];
    let overflows = 0;
    let ended = false;
    readLines(input, 10, { line: (t, cut) => void got.push([t, cut]), overflow: () => void overflows++, end: () => void (ended = true) });
    input.write("abc\r\n0123");
    input.write("456789ABCDEF");
    await new Promise((r) => setImmediate(r));
    expect(got).toEqual([["abc", false]]);
    expect(overflows).toBe(1); // at the bound, before the line's end has come
    input.write("x".repeat(100_000));
    input.write("GHI\nexactly10!\ntail");
    input.end();
    await until(() => ended, 2_000);
    expect(got).toEqual([
      ["abc", false],
      ["0123456789", true],
      ["exactly10!", false],
      ["tail", false],
    ]);
    expect(overflows).toBe(1);
  });

  it("E: an error on a pipe ends the reader once: the unfinished line is dropped, `end` is called once, nothing is thrown", async () => {
    const input = new PassThrough();
    const got: string[] = [];
    let ends = 0;
    readLines(input, 100, { line: (t) => void got.push(t), end: () => void ends++ });
    // Without a listener of the reader's own, the stream's `error` would end this whole process (an uncaught error).
    expect(input.listenerCount("error")).toBe(1);
    input.write("a\nb");
    await new Promise((r) => setImmediate(r));
    input.destroy(new Error("a read error"));
    await new Promise((r) => setImmediate(r));
    expect(got).toEqual(["a"]);
    expect(ends).toBe(1);
    input.emit("end"); // a later end of the stream does nothing more
    expect(got).toEqual(["a"]);
    expect(ends).toBe(1);
  });

  it("I3: a standard error line longer than its bound reaches onLog cut to the bound; the process still ends normally (its standard error drained)", async () => {
    const lines: string[] = [];
    const launcher = standinLauncher("long-log", (l) => lines.push(l), { logLineMaxBytes: 100 });
    const p = launcher.start(request(), { tmpDir: join(scratch, "job", "tmp") });
    const got = await within(frames(p), 10_000);
    expect(got).not.toBe("late");
    expect((got as unknown[]).at(-1)).toEqual(expect.objectContaining({ event: "done" }));
    expect((await p.exited).code).toBe(0);
    await until(() => lines.some((l) => l.startsWith("y")), 5_000);
    expect(lines.filter((l) => l.startsWith("y"))).toEqual(["y".repeat(100)]);
  });

  it("F7 (the launcher alone): a frame past the bound is given as malformed and the launcher itself kills the process (nobody else does here)", async () => {
    const launcher = standinLauncher("long-frame", undefined, { frameMaxBytes: 1_024 });
    const p = launcher.start(request(), { tmpDir: join(scratch, "job", "tmp") });
    // The stand-in holds after its unfinished frame, and no engine reads a verdict here: only the launcher's own kill ends it.
    const exit = await within(p.exited, 5_000);
    expect(exit).not.toBe("late");
    expect(exit).toMatchObject({ signal: "SIGKILL" });
    expect(await within(frames(p), 5_000)).toEqual([{ event: "accepted", pid: p.pid }, { event: "malformed" }]);
  });

  it("F11: the stand-in, as the helper: a request line it cannot read gets ONE refused frame and exit code 2", async () => {
    const child = spawn(process.execPath, [STANDIN, "ok"], { stdio: ["pipe", "pipe", "ignore"] });
    started.push(child);
    let out = "";
    child.stdout!.on("data", (c: Buffer) => (out += c.toString()));
    const closed = new Promise<number | null>((r) => child.once("close", (code) => r(code)));
    child.stdin!.write("this is not a request\n");
    expect(await within(closed, 10_000)).toBe(2);
    expect(out.split("\n").filter(Boolean).map((l) => JSON.parse(l) as unknown)).toEqual([{ event: "refused", error: { code: "INVALID_REQUEST", message: expect.any(String) } }]);
  });

  it("F11: the stand-in, as the helper: after its last frame an end of its input ends it with 0; before it, with 70", async () => {
    const endWhen = async (mode: string, after: (out: string) => boolean): Promise<number | null> => {
      const child = spawn(process.execPath, [STANDIN, mode], { stdio: ["pipe", "pipe", "ignore"], env: { ...process.env, AO_FAKE_SPEECH_CONTROL: control } });
      started.push(child);
      let out = "";
      child.stdout!.on("data", (c: Buffer) => (out += c.toString()));
      const closed = new Promise<number | null>((r) => child.once("close", (code) => r(code)));
      child.stdin!.write(`${JSON.stringify({ ...request(), parent: process.pid })}\n`);
      await until(() => after(out), 10_000);
      child.stdin!.end();
      const code = await within(closed, 10_000);
      return code === "late" ? -1 : code;
    };
    expect(await endWhen("done-hang", (o) => o.includes('"event":"done"'))).toBe(0);
    expect(await endWhen("hold", (o) => o.includes('"event":"accepted"'))).toBe(70);
  });

  it("R16: the loader's settings (LD_PRELOAD, LD_LIBRARY_PATH, DYLD_INSERT_LIBRARIES) never reach the process", async () => {
    expect(jobProcessEnv({ PATH: "/bin", LD_PRELOAD: "/x.so", ld_preload: "/y.so", LD_LIBRARY_PATH: "/lib", DYLD_INSERT_LIBRARIES: "/z.dylib", LANG: "C" }, "/t")).toEqual({
      PATH: "/bin",
      LANG: "C",
      TMPDIR: "/t",
      TEMP: "/t",
      TMP: "/t",
      PYTHONUNBUFFERED: "1",
      ORT_DISABLE_TELEMETRY: "1",
      HF_HUB_OFFLINE: "1",
      HF_HUB_DISABLE_TELEMETRY: "1",
      DENO_NO_UPDATE_CHECK: "1",
    });
    withEnv({ LD_PRELOAD: "", LD_LIBRARY_PATH: "/nonexistent-ld-path", DYLD_INSERT_LIBRARIES: "/nonexistent.dylib" });
    const launcher = standinLauncher("ok");
    const p = launcher.start(request(), { tmpDir: join(scratch, "job", "tmp") });
    await p.exited;
    expect(Object.keys(report(p.pid!).env).filter((k) => /^(LD_|DYLD_)/i.test(k))).toEqual([]);
  });

  it("K12 (launcher): the process inherits nothing it does not need: no secret, proxy or tools folder; its own TMPDIR; no path added to its command line", async () => {
    withEnv({
      AO_PASSPHRASE: "secret-passphrase",
      AO_WORKER_TOKEN: "secret-token",
      AO_SERVICE_TOKEN: "service-token",
      ao_worker_token: "secret-token-lower",
      AO_TOOLS_DIR: "/tools",
      AO_EXTERNAL_DOWNLOAD_LOCATION: "private-location-descriptor",
      AO_GALLERYDL_LIB: "/gdl",
      HTTPS_PROXY: "http://proxy.invalid:1",
      https_proxy: "http://proxy.invalid:2",
      SSL_CERT_FILE: "/certs.pem",
      AO_MODELS_DIR: "/models",
      AO_WORKER_LOG_LEVEL: "DEBUG",
      LC_ALL: "C.UTF-8",
      TMPDIR: "/the-app-tmp",
      ORT_DISABLE_TELEMETRY: "0",
    });
    const launcher = standinLauncher("ok");
    const tmpDir = join(scratch, "job", "tmp");
    const p = launcher.start(request(), { tmpDir });
    await p.exited;
    const r = report(p.pid!);
    for (const k of ["AO_PASSPHRASE", "AO_WORKER_TOKEN", "AO_SERVICE_TOKEN", "ao_worker_token", "AO_TOOLS_DIR", "AO_EXTERNAL_DOWNLOAD_LOCATION", "AO_GALLERYDL_LIB", "HTTPS_PROXY", "https_proxy", "SSL_CERT_FILE"]) {
      expect(r.env[k], k).toBeUndefined();
    }
    expect(Object.values(r.env).some((v) => v.includes("secret"))).toBe(false);
    expect(r.env.AO_MODELS_DIR).toBe("/models");
    expect(r.env.AO_WORKER_LOG_LEVEL).toBe("DEBUG");
    expect(r.env.LC_ALL).toBe("C.UTF-8");
    expect(r.env.AO_FAKE_SPEECH_CONTROL).toBe(control);
    expect(r.env.PYTHONUNBUFFERED).toBe("1");
    // The voice filter library's usage reporting is off whatever the parent says (T).
    expect(Object.entries(r.env).filter(([k]) => k.toUpperCase() === "ORT_DISABLE_TELEMETRY")).toEqual([["ORT_DISABLE_TELEMETRY", "1"]]);
    expect([r.env.TMPDIR, r.env.TEMP, r.env.TMP]).toEqual([tmpDir, tmpDir, tmpDir]);
    // Its command line is exactly the one given (nothing of the job's paths is added to it).
    expect(r.argv.slice(1)).toEqual([STANDIN, "ok"]);
    expect(r.argv.join(" ")).not.toContain(scratch);
  });

  it.runIf(process.platform === "linux" || process.platform === "darwin")("K12: the launcher closes inherited high descriptors and its status pipe", () => {
    // Supply harmless handles to the fresh library process, independent of the test runner's own descriptors.
    const stdio: Exclude<StdioOptions, string> = Array(146).fill("ignore");
    stdio[1] = "pipe";
    stdio[142] = stdio[145] = 1;
    const fixture = resolve(HERE, "../tests/fixtures/job-process-descriptors.mjs");
    const result = spawnSync(process.execPath, ["--import", "tsx", fixture], { cwd: REPO_ROOT, stdio, encoding: "utf8" });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ code: 0, signal: null, startFailed: false });
  });

  it.runIf(process.platform === "linux")("K12 (launcher): on Linux the process has descriptors 0, 1 and 2 only, while this process holds a database and a file open", async () => {
    const Database = (await import("better-sqlite3")).default;
    const db = new Database(join(scratch, "held.sqlite"));
    db.exec("CREATE TABLE t (x)");
    cleanups.push(() => void db.close());
    const { openSync, closeSync } = await import("node:fs");
    const fd = openSync(join(scratch, "in.wav"), "r");
    cleanups.push(() => closeSync(fd));
    // A shell lists its own descriptors (nothing of Node's own start-up is in it).
    const launcher = defaultJobProcessLauncher({ command: ["/bin/sh", "-c", '(ls /proc/$$/fd) > "$AO_FAKE_SPEECH_CONTROL/fds.part"; mv "$AO_FAKE_SPEECH_CONTROL/fds.part" "$AO_FAKE_SPEECH_CONTROL/fds"; read line; read line'] });
    const p = launcher.start(request(), { tmpDir: join(scratch, "job", "tmp") });
    started.push(p);
    await until(() => existsSync(join(control, "fds")));
    expect(readFileSync(join(control, "fds"), "utf8").split("\n").filter(Boolean).sort()).toEqual(["0", "1", "2"]);
    p.kill();
    await p.exited;
  });

  it("the command line: AO_WORKER_BIN --one-job (packaged), else the venv's python -m ao_worker.one_job in the worker's folder", () => {
    withEnv({ AO_WORKER_BIN: "/opt/ao/ao-worker" });
    expect(workerArgv("one-job")).toEqual({ argv: ["/opt/ao/ao-worker", "--one-job"] });
    expect(workerArgv("worker")).toEqual({ argv: ["/opt/ao/ao-worker"] });
    withEnv({ AO_WORKER_BIN: undefined });
    const dir = mediaWorkerSourceDir();
    if (dir && existsSync(join(dir, ".venv", "bin", "python"))) {
      expect(workerArgv("one-job")).toEqual({ argv: [join(dir, ".venv", "bin", "python"), "-m", "ao_worker.one_job"], cwd: dir });
      expect(workerArgv("worker")).toEqual({ argv: [join(dir, ".venv", "bin", "python"), "-m", "ao_worker"], cwd: dir });
    }
  });

  it("jobProcessEnv: the allow-list, its own temporary folder, unbuffered Python, usage reporting always off", () => {
    const env = jobProcessEnv({ PATH: "/bin", HOME: "/h", Lang: "x", LC_CTYPE: "C", AO_WORKER_TOKEN: "t", AO_PASSPHRASE: "p", NODE_OPTIONS: "--x", PYTHONPATH: "/p", TMP: "/old" }, "/job/tmp");
    expect(env).toEqual({ PATH: "/bin", HOME: "/h", Lang: "x", LC_CTYPE: "C", TMPDIR: "/job/tmp", TEMP: "/job/tmp", TMP: "/job/tmp", PYTHONUNBUFFERED: "1", ORT_DISABLE_TELEMETRY: "1", HF_HUB_OFFLINE: "1", HF_HUB_DISABLE_TELEMETRY: "1", DENO_NO_UPDATE_CHECK: "1" });
  });

  it("FR-875/FR-876: jobProcessEnv: a parent's switches (any letter case) are never copied; the helper always gets all four, \"1\", one spelling each", () => {
    const names = ["ORT_DISABLE_TELEMETRY", "HF_HUB_OFFLINE", "HF_HUB_DISABLE_TELEMETRY", "DENO_NO_UPDATE_CHECK"];
    const parent: NodeJS.ProcessEnv = { PATH: "/bin" };
    for (const k of names) Object.assign(parent, { [k]: "0", [k.toLowerCase()]: "0", [k[0] + k.slice(1).toLowerCase()]: "false" });
    for (const from of [{ PATH: "/bin" }, parent]) {
      const env = jobProcessEnv(from, "/job/tmp");
      expect(Object.entries(env).filter(([k]) => names.includes(k.toUpperCase())).sort()).toEqual(names.map((k) => [k, "1"]).sort());
    }
  });

  it("T: jobProcessEnv: a parent's ORT_DISABLE_TELEMETRY (any letter case) is never copied; the helper always gets exactly one, \"1\"", () => {
    const env = jobProcessEnv({ PATH: "/bin", ORT_DISABLE_TELEMETRY: "0", ort_disable_telemetry: "0" }, "/job/tmp");
    expect(Object.entries(env).filter(([k]) => k.toUpperCase() === "ORT_DISABLE_TELEMETRY")).toEqual([["ORT_DISABLE_TELEMETRY", "1"]]);
  });

  it("K18 (slots): one transcription at a time; a second waits until the first's slot is released; a wait aborted holds nothing", async () => {
    expect(TRANSCRIPTION_SLOTS).toBe(1);
    const first = await acquireSlot(new AbortController().signal);
    let second: (() => void) | undefined;
    const waiting = acquireSlot(new AbortController().signal).then((r) => (second = r));
    const gone = new AbortController();
    const aborted = acquireSlot(gone.signal).then(
      () => "granted",
      (e: unknown) => e,
    );
    await new Promise((r) => setImmediate(r));
    expect(second).toBeUndefined();
    gone.abort(new Error("stopped"));
    expect(((await aborted) as Error).message).toBe("stopped");
    first();
    first(); // a second release gives nothing back
    await waiting;
    expect(second).toBeDefined();
    let third: (() => void) | undefined;
    const thirdWait = acquireSlot(new AbortController().signal).then((r) => (third = r));
    await new Promise((r) => setImmediate(r));
    expect(third).toBeUndefined(); // the double release did not free a second slot
    second!();
    await thirdWait;
    third!();
  });

  it.runIf(process.platform !== "win32" && existsSync(join(REPO_ROOT, "services/media-worker/.venv/bin/python")))(
    "K20 (needs the media worker's venv): the parent's crash ends the child: a script that started `--one-job` through the launcher is SIGKILLed; the child is gone within 2 s",
    async () => {
      const models = join(scratch, "models", "models--Systran--faster-whisper-tiny");
      await mkdir(join(models, "snapshots", "rev1"), { recursive: true });
      await mkdir(join(models, "refs"), { recursive: true });
      // every file of the tiny model's install (FR-875: the job checks them all; ao_worker/toolpins.py)
      for (const f of ["config.json", "model.bin", "tokenizer.json", "vocabulary.txt"]) await writeFile(join(models, "snapshots", "rev1", f), "fake");
      await writeFile(join(models, "refs", "main"), "rev1");
      await writeFile(join(control, "hold-speech"), "");
      const script = join(scratch, "parent.ts");
      await writeFile(
        script,
        [
          `import { defaultJobProcessLauncher } from ${JSON.stringify(join(HERE, "job-process.ts"))};`,
          `const p = defaultJobProcessLauncher().start({ type: "audio.transcribe", input: ${JSON.stringify(join(scratch, "in.wav"))}, output: ${JSON.stringify(join(scratch, "job", "out"))}, params: { model: "tiny", returnText: true } }, { tmpDir: ${JSON.stringify(join(scratch, "job", "tmp"))} });`,
          `process.stdout.write("child " + p.pid + "\\n");`,
          `setInterval(() => {}, 1000);`,
        ].join("\n"),
      );
      const parent = spawn(process.execPath, ["--import", "tsx", script], {
        cwd: REPO_ROOT,
        env: { ...process.env, AO_WORKER_BIN: FAKE_SPEECH_BIN, AO_MODELS_DIR: join(scratch, "models"), AO_FAKE_SPEECH_CONTROL: control },
        stdio: ["ignore", "pipe", "inherit"],
      });
      started.push(parent);
      let out = "";
      parent.stdout!.on("data", (c: Buffer) => (out += c.toString()));
      await until(() => /child \d+/.test(out), 60_000);
      const child = Number(/child (\d+)/.exec(out)![1]);
      started.push({ pid: child });
      // The child is inside the (fake) recognition, held.
      await until(() => readdirSync(control).some((n) => n.startsWith(`held-speech-${child}-`)), 60_000);
      expect(alive(child)).toBe(true);
      const t0 = Date.now();
      parent.kill("SIGKILL");
      await until(() => !alive(child), 2_000);
      expect(Date.now() - t0).toBeLessThan(2_000);
    },
    90_000,
  );
});

// ---------- the engine: WorkerClient with a job process launcher ----------

/** The recording's bytes (sealed in an encrypted project) and the stand-in's text (a participant's words). */
const IN_MARK = "FR828-input-audio-Wn3Yc8";
const OUT_MARK = "FR828-output-words-Rt5Kz1";
const TEXTS = {
  "segments.json": JSON.stringify([{ start: 0, end: 1, text: OUT_MARK }]),
  "transcript.vtt": `WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n${OUT_MARK}\n`,
};

let kit: Kit;
let files: string;
/** Every request the long-lived worker's stand-in got (a client with a launcher must send it no transcription). */
let httpRequests: string[];
let endpoint: WorkerEndpoint;

const release = () => writeFile(join(control, "release"), "");
const heldBy = (p: JobProcess) => existsSync(join(control, `held-${p.pid}`));
const workDirs = async () => (await import("node:fs/promises")).readdir(join(kit.lib.root, ".tmp")).then((n) => n.filter((x) => x.startsWith("worker-")).sort(), () => [] as string[]);

async function walk(dir: string, base = ""): Promise<string[]> {
  const { readdir } = await import("node:fs/promises");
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

/** Every file under the library's folder holding the recording's bytes or the transcript's words in the clear. */
async function plainFiles(marks: string[] = [IN_MARK, OUT_MARK]): Promise<string[]> {
  const found: string[] = [];
  for (const rel of await walk(kit.lib.root)) {
    const raw = await readFile(join(kit.lib.root, rel)).catch(() => Buffer.alloc(0));
    if (marks.some((m) => raw.includes(m))) found.push(rel);
  }
  return found.sort();
}

/** Every line of a project's job journal, in order (read with the project unlocked). */
async function journalLines(pid: string): Promise<Array<{ id: string; status: string; error?: string; kept: boolean; params?: unknown }>> {
  const folder = kit.repo.getProject(pid).folder;
  const raw = await readFile(join(kit.lib.root, folder, "jobs", "journal.jsonl"), "utf8").catch(() => "");
  const key = projectDataKey(kit.repo, pid);
  return raw
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const r = [...parseJobJournal(`${l}\n`, pid, key ? key.key : null).records.values()][0]!;
      return { id: r.id, status: r.status, ...(r.error ? { error: r.error } : {}), kept: r.job !== undefined, ...(r.job ? { params: r.job.params } : {}) };
    });
}

/** An encrypted, unlocked project with one sealed recording in the library's work folder. */
async function encrypted(name = "E", mark = IN_MARK): Promise<{ p: Project; input: string }> {
  const p = await makeProject(kit, OPEN_GOV, true, name);
  const { key, keyId } = projectDataKey(kit.repo, p.id)!;
  const input = join(files, `${name}-interview.m4a.enc`);
  await writeFile(input, await encryptBytes(key, keyId, `audio bytes ${mark}`));
  return { p, input };
}

/** A plain project with one recording in the library's work folder. */
async function plain(name = "P"): Promise<{ p: Project; input: string }> {
  const p = await makeProject(kit, OPEN_GOV, false, name);
  const input = join(files, `${name}-interview.m4a`);
  await writeFile(input, `audio bytes ${IN_MARK}`);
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
  t.run = p.then(
    (v) => v,
    (e: unknown) => e,
  ).finally(() => {
    t.settled = true;
  });
  t.run.then((v) => (t.value = v));
  return t;
}

interface FakeProc extends JobProcess {
  kills: number;
  request: JobProcessRequest;
  /** Whether the project was locked when `start` was called. */
  startedLocked: boolean;
  push(e: OneJobEvent): void;
  /** `eof` false: its standard output stays open (something else holds the pipe). */
  exit(e?: Partial<JobProcessExit>, opts?: { eof?: boolean }): void;
}

/**
 * A launcher whose processes the test drives: frames pushed by hand; `exited` resolves when the test says (`exit`), or
 * `exitAfterKillMs` after a kill (never, when undefined: a process the kernel does not let go).
 */
function fakeLauncher(opts: { exitAfterKillMs?: number; lockedNow?: () => boolean } = {}) {
  const procs: FakeProc[] = [];
  let pid = 4_000_000;
  const launcher: JobProcessLauncher & { procs: FakeProc[] } = {
    procs,
    start(request) {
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
      const proc: FakeProc = {
        pid: ++pid,
        kills: 0,
        request,
        startedLocked: opts.lockedNow?.() ?? false,
        exited,
        next: () => (queue.length ? Promise.resolve(queue.shift()!) : new Promise((r) => waiting.push(r))),
        push: (e) => push(e),
        exit: (e = {}, o = {}) => {
          if (gone) return;
          gone = true;
          if (o.eof !== false) push("eof");
          resolveExit({ code: null, signal: "SIGKILL", startFailed: false, ...e });
        },
        kill: () => {
          proc.kills++;
          if (opts.exitAfterKillMs !== undefined) setTimeout(() => proc.exit(), opts.exitAfterKillMs);
        },
      };
      procs.push(proc);
      return proc;
    },
  };
  return launcher;
}

/** The stand-in program's launcher, counting the processes alive at once. */
function liveLauncher(mode: string) {
  const l = standinLauncher(mode);
  let live = 0;
  let most = 0;
  const wrapped = {
    procs: l.procs,
    most: () => most,
    start(request: JobProcessRequest, o: { tmpDir: string }) {
      const p = l.start(request, o);
      live++;
      most = Math.max(most, live);
      void p.exited.then(() => live--);
      return p;
    },
  };
  return wrapped;
}

describe("FR-828 point 4: the engine runs each transcription in its own process and ends it", () => {
  beforeEach(async () => {
    kit = await makeKit("ao-fr828-engine-");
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
    jobProcessSeams.beforeSpawn = undefined;
    jobProcessSeams.afterSpawn = undefined;
    jobProcessSeams.exitAfterLastFrameMs = undefined;
    runSeams.beforeEnd = undefined;
    shredSeams.failFor = undefined;
    publishSeams.afterFile = undefined;
    await release().catch(() => {});
    for (const c of cleanups.splice(0)) await c();
    for (const p of started.splice(0)) if (alive(p.pid)) process.kill(p.pid!, "SIGKILL");
    await kit.close();
  });

  async function modelPrep(mode: "ok" | "hold" | "late" | "lost" | "http-error" | "symlink") {
    const configDir = realpathSync(scratch);
    const jobs = join(configDir, "external-model-jobs");
    const seen: Array<{ model: string; job: string }> = [];
    const authorization: Array<string | undefined> = [];
    let cancelled = false;
    let resume!: () => void;
    const delayed = new Promise<void>((r) => { resume = r; });
    const server = createServer(async (req, res) => {
      authorization.push(req.headers.authorization);
      const id = "prep-1";
      let result: unknown;
      if (req.url === "/model-preparations") {
        let body = "";
        for await (const chunk of req) body += chunk;
        const prep = JSON.parse(body);
        seen.push(prep);
        const models = join(jobs, prep.job, "models");
        if (mode === "lost" || mode === "http-error") {
          const partial = join(jobs, prep.job, ".model-prepare");
          await mkdir(partial, { mode: 0o700 });
          await writeFile(join(partial, "partial"), "partial", { mode: 0o600 });
          if (mode === "lost") return res.destroy();
          res.writeHead(503, { "Content-Type": "application/json" });
          return res.end(JSON.stringify({ error: { code: "TOOL_UNAVAILABLE", message: "no" } }));
        }
        if (mode === "symlink") await symlink(configDir, models);
        else await mkdir(models, { mode: 0o700 });
        if (mode === "late") await delayed;
        result = { id };
      } else if (req.url === "/jobs/prep-1/cancel") {
        if (mode === "hold" || mode === "late") await rm(join(jobs, seen[0]!.job, "models"), { recursive: true, force: true });
        cancelled = true;
        result = { id, type: "model.prepare", status: "cancelled" };
      } else {
        result = { id, type: "model.prepare", status: cancelled ? "cancelled" : mode === "hold" || mode === "late" ? "running" : "done", result: {} };
      }
      res.writeHead(req.method === "POST" ? 202 : 200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(result));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const exited = new AbortController();
    cleanups.push(() => { exited.abort(); server.closeAllConnections(); return new Promise<void>((r) => server.close(() => r())); });
    endpoint = { baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`, token: "prep-token", modelPreparation: { configDir, workerPid: process.pid, workerExit: exited.signal } };
    return { seen, authorization, jobs, resume, exited, cancelled: () => cancelled };
  }

  it("external model preparation: supplies only the prepared local cache to the real child", async () => {
    const prep = await modelPrep("ok");
    const { p, input } = await plain();
    const launcher = standinLauncher("hold");
    const { c } = newClient(launcher);
    withEnv({ AO_MODELS_DIR: "/previous-models", ao_models_dir: "/previous-alias", AO_EXTERNAL_DOWNLOAD_LOCATION: "private-descriptor", AO_CONFIG_DIR: "/private-settings" });
    const running = c.submit(p.id, tjob(input, false));
    await until(() => launcher.procs.length === 1 && heldBy(launcher.procs[0]!));
    expect(prep.seen).toEqual([{ model: "medium", job: expect.stringMatching(/^[0-9a-f]{32}$/) }]);
    expect(prep.authorization.every((v) => v === "Bearer prep-token")).toBe(true);
    const env = report(launcher.procs[0]!.pid!).env;
    expect(env.AO_MODELS_DIR).toBe(join(prep.jobs, prep.seen[0]!.job, "models"));
    expect(env.ao_models_dir).toBeUndefined();
    expect(env.AO_CONFIG_DIR).toBeUndefined();
    expect(env.AO_EXTERNAL_DOWNLOAD_LOCATION).toBeUndefined();
    expect(Object.values(env)).not.toContain("prep-token");
    expect(existsSync(env.AO_MODELS_DIR!)).toBe(true);
    await release();
    await running;
    expect(alive(launcher.procs[0]!.pid)).toBe(false);
    expect(readdirSync(prep.jobs)).toEqual([]);
  });

  it("external model preparation: rejects a substituted cache without launching or erasing its target", async () => {
    const prep = await modelPrep("symlink");
    const { p, input } = await plain();
    const launcher = standinLauncher("ok");
    const { c } = newClient(launcher);
    await expect(c.submit(p.id, tjob(input, false))).rejects.toMatchObject({ code: "MODEL_UNAVAILABLE" });
    expect(launcher.procs).toHaveLength(0);
    expect(existsSync(scratch)).toBe(true);
    expect(realpathSync(join(prep.jobs, prep.seen[0]!.job, "models"))).toBe(realpathSync(scratch));
  });

  it("external model preparation: lock cancels preparation before any child is started", async () => {
    const prep = await modelPrep("hold");
    const { p, input } = await encrypted();
    const launcher = standinLauncher("ok");
    const { c } = newClient(launcher);
    const run = track(c.submit(p.id, tjob(input, true)));
    await until(() => prep.seen.length === 1);
    void kit.repo.lockProject(p.id);
    expect(await run.run).toBeInstanceOf(ProjectLockedError);
    await until(() => prep.cancelled() && !existsSync(join(prep.jobs, prep.seen[0]!.job)));
    expect(launcher.procs).toHaveLength(0);
  });

  it("external model preparation: a late POST is cancelled by its eventual id after the caller aborts", async () => {
    const prep = await modelPrep("late");
    const { p, input } = await plain();
    const launcher = standinLauncher("ok");
    const { c } = newClient(launcher);
    const stop = new AbortController();
    const run = track(c.submit(p.id, tjob(input, false, { signal: stop.signal })));
    await until(() => prep.seen.length === 1);
    stop.abort();
    expect(await run.run).toMatchObject({ code: "CANCELLED" });
    expect(existsSync(join(prep.jobs, prep.seen[0]!.job))).toBe(true);
    prep.resume();
    await until(() => prep.cancelled() && !existsSync(join(prep.jobs, prep.seen[0]!.job)));
    expect(launcher.procs).toHaveLength(0);
  });

  it("external model preparation: a cache replaced at the final launch check is kept and no process starts", async () => {
    const prep = await modelPrep("ok");
    const { p, input } = await plain();
    const launcher = standinLauncher("ok");
    const { c } = newClient(launcher);
    jobProcessSeams.beforeSpawn = async () => {
      const models = join(prep.jobs, prep.seen[0]!.job, "models");
      await rename(models, join(scratch, "original-models"));
      await mkdir(models, { mode: 0o700 });
      await writeFile(join(models, "keep"), "replacement");
    };
    await expect(c.submit(p.id, tjob(input, false))).rejects.toMatchObject({ code: "MODEL_UNAVAILABLE" });
    expect(launcher.procs).toHaveLength(0);
    expect(await readFile(join(prep.jobs, prep.seen[0]!.job, "models", "keep"), "utf8")).toBe("replacement");
  });

  it("external model preparation: the cache outlives a lock deadline until a late job process is reaped", async () => {
    const prep = await modelPrep("ok");
    const { p, input } = await encrypted();
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    const run = track(c.submit(p.id, tjob(input, true)));
    await until(() => launcher.procs.length === 1);
    const proc = launcher.procs[0]!;
    const models = join(prep.jobs, prep.seen[0]!.job, "models");
    try {
      void kit.repo.lockProject(p.id);
      expect(await run.run).toBeInstanceOf(ProjectLockedError);
      expect(existsSync(models)).toBe(true);
    } finally {
      proc.exit();
    }
    await until(() => !existsSync(models));
  });

  it("external model preparation: a client without a one-job launcher never uses HTTP transcription", async () => {
    await modelPrep("ok");
    const { p, input } = await plain();
    const { c } = newClient(undefined);
    await expect(c.submit(p.id, tjob(input, false))).rejects.toMatchObject({ code: "MODEL_UNAVAILABLE" });
    expect(httpRequests).toEqual([]);
  });

  it("external model preparation: 0755 settings support private 0700 scratch; writable settings and shared scratch are refused", async () => {
    const dir = join(realpathSync(scratch), "settings");
    await mkdir(dir, { mode: 0o755 });
    await chmod(dir, 0o755);
    const stage = createModelJobStage(dir, process.pid);
    await stage.discard();
    const root = join(dir, "external-model-jobs");
    expect(readdirSync(root)).toEqual([]);
    await chmod(root, 0o755);
    expect(() => createModelJobStage(dir, process.pid)).toThrow();
    await chmod(root, 0o700);
    await chmod(dir, 0o777);
    expect(() => createModelJobStage(dir, process.pid)).toThrow();
  });

  it("external model preparation: recovery reclaims a recorded partial stage only after all possible owners are gone", async () => {
    const dir = realpathSync(scratch);
    const jobs = join(dir, "external-model-jobs");
    const live = createModelJobStage(dir, process.pid);
    const lingering = spawn(process.execPath, ["-e", "process.stdin.resume()"], { stdio: ["pipe", "ignore", "ignore"] });
    cleanups.push(() => { lingering.kill(); });
    const source = resolve(HERE, "model-job-stage.ts");
    // A real service process records its own and its worker's PID, leaves partial data, and exits.
    const make = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
      import { createModelJobStage } from ${JSON.stringify(source)};
      import { mkdirSync, writeFileSync } from "node:fs";
      import { join } from "node:path";
      const dir = ${JSON.stringify(dir)};
      const root = join(dir, "external-model-jobs");
      const s = createModelJobStage(dir, process.pid);
      const partial = join(root, s.job, ".model-prepare");
      mkdirSync(partial, { mode: 0o700 });
      writeFileSync(join(partial, "partial"), "partial", { mode: 0o600 });
      const pending = createModelJobStage(dir, process.pid);
      mkdirSync(join(root, pending.job, "models"), { mode: 0o700 });
      pending.beforeSpawn();
      const waiting = createModelJobStage(dir, ${lingering.pid});
      console.log(JSON.stringify([s.job, pending.job, waiting.job]));
    `], { cwd: REPO_ROOT, encoding: "utf8" });
    expect(make.status, make.stderr).toBe(0);
    const [dead, uncertain, waiting] = JSON.parse(make.stdout) as [string, string, string];
    const unknown = join(jobs, "0".repeat(32));
    await mkdir(unknown, { mode: 0o700 });
    await reconcileModelJobStages(dir);
    expect(existsSync(join(jobs, dead))).toBe(false);
    expect(existsSync(join(jobs, live.job))).toBe(true);
    expect(existsSync(join(jobs, uncertain))).toBe(true);
    expect(existsSync(unknown)).toBe(true);
    expect(existsSync(join(jobs, waiting))).toBe(true);
    lingering.stdin.end();
    await until(() => !existsSync(join(jobs, waiting)));
    await live.discard();
  });

  it("external model preparation: a lost POST quarantines partial bytes until the preparer is reaped", async () => {
    const prep = await modelPrep("lost");
    const { p, input } = await plain();
    const launcher = standinLauncher("ok");
    const { c } = newClient(launcher);
    await expect(c.submit(p.id, tjob(input, false))).rejects.toBeInstanceOf(WorkerUnavailableError);
    const job = join(prep.jobs, prep.seen[0]!.job);
    expect(existsSync(join(job, ".model-prepare", "partial"))).toBe(true);
    expect(launcher.procs).toHaveLength(0);
    prep.exited.abort();
    await until(() => !existsSync(job));
  });

  it("external model preparation: an ambiguous HTTP failure quarantines a writer until exit", async () => {
    const prep = await modelPrep("http-error");
    const { p, input } = await plain();
    const launcher = standinLauncher("ok");
    const { c } = newClient(launcher);
    await expect(c.submit(p.id, tjob(input, false))).rejects.toMatchObject({ code: "MODEL_UNAVAILABLE" });
    const job = join(prep.jobs, prep.seen[0]!.job);
    const partial = join(job, ".model-prepare", "partial");
    expect(await readFile(partial, "utf8")).toBe("partial");
    await writeFile(partial, "writer still active");
    expect(launcher.procs).toHaveLength(0);
    prep.exited.abort();
    await until(() => !existsSync(job));
  });

  it.each([undefined, '{"mode":"unavailable"}'])(
    "external model preparation: startup recovers a confirmed stale cache with selection %s",
    async (externalDownloadLocation) => {
      const configDir = realpathSync(scratch);
      const jobs = join(configDir, "external-model-jobs");
      const source = resolve(HERE, "model-job-stage.ts");
      const make = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
        import { createModelJobStage } from ${JSON.stringify(source)};
        import { mkdirSync, writeFileSync } from "node:fs";
        import { join } from "node:path";
        const configDir = ${JSON.stringify(configDir)};
        const stage = createModelJobStage(configDir, process.pid);
        const models = join(configDir, "external-model-jobs", stage.job, "models");
        mkdirSync(models, { mode: 0o700 });
        writeFileSync(join(models, "snapshot"), "stale", { mode: 0o600 });
        console.log(stage.job);
      `], { cwd: REPO_ROOT, encoding: "utf8" });
      expect(make.status, make.stderr).toBe(0);
      const stale = join(jobs, make.stdout.trim());
      const unknown = join(jobs, "0".repeat(32));
      await mkdir(unknown, { mode: 0o700 });
      expect(existsSync(stale)).toBe(true);
      withEnv({ AO_WORKER_BIN: await recordingWorkerBin(scratch) });
      const worker = await startMediaWorker({
        configDir, ...(externalDownloadLocation === undefined ? {} : { externalDownloadLocation }),
      });
      cleanups.push(() => worker.stop());
      expect(existsSync(stale)).toBe(false);
      expect(existsSync(unknown)).toBe(true);
    },
  );

  it("K1: a lock kills the job's process and its end is awaited: the process is gone, nothing plain, cancelled-locked with its job kept, the name free", async () => {
    const { p, input } = await encrypted();
    const launcher = standinLauncher("hold");
    const { c } = newClient(launcher);
    const job = tjob(input, true);
    const t = track(c.submit(p.id, job));
    await until(() => launcher.procs.length === 1 && heldBy(launcher.procs[0]!));
    const proc = launcher.procs[0]!;
    expect(alive(proc.pid)).toBe(true);
    expect(await plainFiles()).toEqual(expect.arrayContaining([expect.stringMatching(/^\.tmp\/worker-[^/]+\/in\//), expect.stringMatching(/^\.tmp\/worker-[^/]+\/out\/partial\.txt$/)]));

    const t0 = Date.now();
    void kit.repo.lockProject(p.id);
    await c.processesEnded(p.id, t0 + LOCK_CANCEL_BOUND_MS);
    expect(alive(proc.pid)).toBe(false);
    expect(await plainFiles()).toEqual([]);
    expect(await t.run).toBeInstanceOf(ProjectLockedError);
    expect(job.finished).toEqual([]);
    expect(heldTemp.has((await workDirs())[0] ?? "none")).toBe(false);
    expect(await workDirs()).toEqual([]);
    await kit.repo.unlockProject(p.id, PASS);
    expect((await journalLines(p.id)).map((l) => [l.status, l.error, l.kept])).toEqual([
      ["queued", undefined, true],
      ["running", undefined, true],
      ["cancelled", "PROJECT_LOCKED", true],
    ]);
    expect(httpRequests).toEqual([]);
  });

  it("K1b: the kill is sent inside lockProject (before it returns)", async () => {
    const { p, input } = await encrypted();
    const launcher = fakeLauncher({ exitAfterKillMs: 0 });
    const { c } = newClient(launcher);
    const t = track(c.submit(p.id, tjob(input, true)));
    await until(() => launcher.procs.length === 1);
    launcher.procs[0]!.push({ event: "accepted", pid: launcher.procs[0]!.pid });
    void kit.repo.lockProject(p.id);
    expect(launcher.procs[0]!.kills).toBe(1);
    expect(await t.run).toBeInstanceOf(ProjectLockedError);
  });

  it("K2: processesEnded waits for the exit, not the kill (the exit comes 300 ms after the kill)", async () => {
    const { p, input } = await encrypted();
    const launcher = fakeLauncher({ exitAfterKillMs: 300 });
    const { c } = newClient(launcher);
    const t = track(c.submit(p.id, tjob(input, true)));
    await until(() => launcher.procs.length === 1);
    const t0 = Date.now();
    void kit.repo.lockProject(p.id);
    let exitedAt = 0;
    void launcher.procs[0]!.exited.then(() => (exitedAt = Date.now()));
    await c.processesEnded(p.id, t0 + LOCK_CANCEL_BOUND_MS);
    expect(exitedAt).toBeGreaterThan(0);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(290);
    expect(await t.run).toBeInstanceOf(ProjectLockedError);
  });

  it("K4: a process that does not exit within the bound: processesEnded and the job end at the bound; the name and the slot stay held; at the late exit the name is freed, the jobs are offered again, once, and the next transcription starts", async () => {
    const { p, input } = await encrypted();
    const launcher = fakeLauncher();
    cleanups.push(() => launcher.procs.forEach((x) => x.exit())); // a failure here leaves no run holding the slot
    const { c, offers } = newClient(launcher);
    const t = track(c.submit(p.id, tjob(input, true)));
    await until(() => launcher.procs.length === 1);
    const t0 = Date.now();
    void kit.repo.lockProject(p.id);
    await c.processesEnded(p.id, t0 + LOCK_CANCEL_BOUND_MS);
    const took = Date.now() - t0;
    expect(took).toBeGreaterThanOrEqual(LOCK_CANCEL_BOUND_MS - 10);
    expect(took).toBeLessThan(LOCK_CANCEL_BOUND_MS + 1_000);
    expect(await within(t.run, 3_000)).toBeInstanceOf(ProjectLockedError);
    const [dir] = await workDirs();
    expect(dir).toBeDefined();
    expect(heldTemp.has(dir!)).toBe(true);
    // A: the one slot stays taken until the killed process exits: another project's transcription starts no process.
    const b = await plain("B");
    const second = track(c.submit(b.p.id, tjob(b.input, false)));
    await until(async () => (await journalLines(b.p.id)).length === 1);
    await new Promise((r) => setTimeout(r, 300));
    expect(launcher.procs).toHaveLength(1);
    expect(second.settled).toBe(false);
    await kit.repo.unlockProject(p.id, PASS);
    expect(offers).toEqual([]);
    launcher.procs[0]!.exit();
    await until(() => !heldTemp.has(dir!), 5_000).catch(() => {});
    expect(heldTemp.has(dir!)).toBe(false);
    expect(await workDirs()).not.toContain(dir);
    await until(() => offers.length > 0, 5_000).catch(() => {});
    expect(offers).toEqual([p.id]);
    // At the exit the slot is given back: the waiting transcription starts its process, and runs to its end.
    await until(() => launcher.procs.length === 2, 5_000).catch(() => {});
    expect(launcher.procs).toHaveLength(2);
    const next = launcher.procs[1]!;
    next.push({ event: "accepted", pid: next.pid });
    next.push({ event: "done", result: { output: next.request.output, meta: {} } });
    next.exit({ code: 0, signal: null });
    expect(await within(second.run, 5_000)).toMatchObject({ type: "audio.transcribe", encrypted: false });
    await c.close(); // nothing more is offered
    expect(offers).toEqual([p.id]);
  });

  it("K5: lock and unlock at once: the job runs again at that unlock, once (one claim, one finish, one done, one stored transcript; started twice)", async () => {
    const { p, input } = await encrypted();
    const launcher = standinLauncher("hold");
    const c = new WorkerClient({ repo: kit.repo, worker: endpoint, pollMs: 10, jobProcess: launcher });
    cleanups.push(() => c.close());
    const finishes: JobResult[] = [];
    const prepare = () => ({ finish: async (r: JobResult) => void finishes.push(r) });
    const offers: Array<Promise<unknown>> = [];
    c.setReoffer((pid) => void offers.push(c.resumePending(pid, { prepare })));
    const job = tjob(input, true, { id: (await import("node:crypto")).randomUUID() });
    const t = track(c.submit(p.id, job));
    await until(() => launcher.procs.length === 1 && heldBy(launcher.procs[0]!));
    void kit.repo.lockProject(p.id);
    await kit.repo.unlockProject(p.id, PASS);
    offers.push(c.resumePending(p.id, { prepare })); // the unlock's own offer (the app's afterUnlock)
    await release();
    expect(await t.run).toBeInstanceOf(ProjectLockedError);
    await until(() => finishes.length > 0 && launcher.procs.length === 2);
    for (let n = 0; n !== offers.length; ) {
      n = offers.length;
      await Promise.all(offers);
    }
    await c.settledFor(p.id, Date.now() + 5_000);
    expect(launcher.procs).toHaveLength(2);
    expect(finishes).toHaveLength(1);
    expect(job.finished).toEqual([]);
    expect((await journalLines(p.id)).map((l) => l.status)).toEqual(["queued", "running", "cancelled", "queued", "running", "done"]);
    const stored = finishes[0]!.files.map((f) => f.slice(f.lastIndexOf("/") + 1)).sort();
    expect(stored).toEqual(["segments.json", "transcript.vtt"]);
    const { key } = projectDataKey(kit.repo, p.id)!;
    expect(Buffer.from(await decryptBytes(() => key, await readFile(finishes[0]!.files.find((f) => f.endsWith(".vtt"))!))).toString("utf8")).toBe(TEXTS["transcript.vtt"]);
    expect(await plainFiles()).toEqual([]);
  });

  it("K6: a lock during the spawn (just after it): killed; never running; cancelled-locked, kept", async () => {
    const { p, input } = await encrypted();
    const launcher = fakeLauncher({ exitAfterKillMs: 0 });
    const { c } = newClient(launcher);
    jobProcessSeams.afterSpawn = async () => {
      launcher.procs[0]!.push({ event: "accepted", pid: launcher.procs[0]!.pid });
      void kit.repo.lockProject(p.id);
    };
    expect(await c.submit(p.id, tjob(input, true)).catch((e: unknown) => e)).toBeInstanceOf(ProjectLockedError);
    expect(launcher.procs).toHaveLength(1);
    expect(launcher.procs[0]!.kills).toBe(1);
    await kit.repo.unlockProject(p.id, PASS);
    expect((await journalLines(p.id)).map((l) => [l.status, l.error, l.kept])).toEqual([
      ["queued", undefined, true],
      ["cancelled", "PROJECT_LOCKED", true],
    ]);
  });

  it("K7: a lock just before the spawn starts nothing; cancelled-locked, kept", async () => {
    const { p, input } = await encrypted();
    const launcher = fakeLauncher({ exitAfterKillMs: 0 });
    const { c } = newClient(launcher);
    jobProcessSeams.beforeSpawn = async () => void kit.repo.lockProject(p.id);
    expect(await c.submit(p.id, tjob(input, true)).catch((e: unknown) => e)).toBeInstanceOf(ProjectLockedError);
    expect(launcher.procs).toHaveLength(0);
    await kit.repo.unlockProject(p.id, PASS);
    expect((await journalLines(p.id)).map((l) => [l.status, l.error, l.kept])).toEqual([
      ["queued", undefined, true],
      ["cancelled", "PROJECT_LOCKED", true],
    ]);
  });

  it("K7b: a lock at any microtask around the spawn: a process is never started on a locked project, and every one started is killed", async () => {
    const { p, input } = await encrypted();
    const launcher = fakeLauncher({ exitAfterKillMs: 0, lockedNow: () => !kit.repo.isUnlocked(p.id) });
    const { c } = newClient(launcher);
    for (let n = 0; n < 12; n++) {
      jobProcessSeams.beforeSpawn = async () => {
        let q: Promise<unknown> = Promise.resolve();
        for (let i = 0; i < n; i++) q = q.then(() => undefined);
        void q.then(() => kit.repo.lockProject(p.id));
      };
      // Bounded: a process started on a locked project and never killed would hold the one slot (A) until it exits.
      expect(await within(c.submit(p.id, tjob(input, true)).catch((e: unknown) => e), 5_000), `lock after ${n} microtasks`).toBeInstanceOf(ProjectLockedError);
      await kit.repo.unlockProject(p.id, PASS);
    }
    expect(launcher.procs.filter((x) => x.startedLocked)).toEqual([]);
    expect(launcher.procs.every((x) => x.kills === 1)).toBe(true);
    // The sweep reached both sides of the spawn.
    expect(launcher.procs.length).toBeGreaterThan(0);
    expect(launcher.procs.length).toBeLessThan(12);
  });

  it("K8: a lock while waiting for the slot: the wait ends at the lock, nothing is ever started for it; cancelled-locked, kept", async () => {
    const a = await plain("A");
    const e = await encrypted("E");
    const launcher = standinLauncher("hold");
    const { c } = newClient(launcher);
    const first = track(c.submit(a.p.id, tjob(a.input, false)));
    await until(() => launcher.procs.length === 1 && heldBy(launcher.procs[0]!));
    const waiting = track(c.submit(e.p.id, tjob(e.input, true)));
    // Waiting for the slot: its input decrypted, its process's temporary folder made (the last step before the wait).
    await until(async () => (await workDirs()).filter((d) => existsSync(join(kit.lib.root, ".tmp", d, "tmp"))).length === 2);
    void kit.repo.lockProject(e.p.id);
    // Its wait ends at the lock, while the first still holds the slot.
    await until(() => waiting.settled, 5_000).catch(() => {});
    expect(waiting.settled).toBe(true);
    expect(waiting.value).toBeInstanceOf(ProjectLockedError);
    expect(first.settled).toBe(false);
    await release();
    expect(((await first.run) as JobResult).files).toHaveLength(2);
    expect(launcher.procs).toHaveLength(1);
    await kit.repo.unlockProject(e.p.id, PASS);
    expect((await journalLines(e.p.id)).map((l) => [l.status, l.error, l.kept])).toEqual([
      ["queued", undefined, true],
      ["cancelled", "PROJECT_LOCKED", true],
    ]);
  });

  it("K9: the person's cancel kills the process and records cancelled; its folder gone; the process dead when submit rejects", async () => {
    const { p, input } = await plain();
    const launcher = standinLauncher("hold");
    const { c } = newClient(launcher);
    const ac = new AbortController();
    const t = track(c.submit(p.id, tjob(input, false, { signal: ac.signal })));
    await until(() => launcher.procs.length === 1 && heldBy(launcher.procs[0]!));
    ac.abort();
    const err = await Promise.race([t.run, new Promise((r) => setTimeout(() => r("late"), 5_000))]);
    expect(err).toBeInstanceOf(WorkerJobError);
    expect((err as WorkerJobError).code).toBe("CANCELLED");
    expect(alive(launcher.procs[0]!.pid)).toBe(false);
    expect(await workDirs()).toEqual([]);
    expect((await journalLines(p.id)).map((l) => [l.status, l.error])).toEqual([
      ["queued", undefined],
      ["running", undefined],
      ["cancelled", "CANCELLED"],
    ]);
  });

  it("K10: a destruction of the recording overwrites the job's folder only after its process has exited; certificate written; the job ended for good", async () => {
    const p = await makeProject(kit, DESTROY_GOV);
    const sf = await recording(p);
    const launcher = standinLauncher("hold");
    const { c } = newClient(launcher);
    const id = (await import("node:crypto")).randomUUID();
    const t = track(c.submit(p.id, await transcriptionJob(kit.repo, p.id, sf.source.id, {}, { id })));
    await until(() => launcher.procs.length === 1 && heldBy(launcher.procs[0]!));
    const proc = launcher.procs[0]!;
    const aliveAtShred: boolean[] = [];
    shredSeams.failFor = (path) => {
      if (path.includes(`worker-${id}-`)) aliveAtShred.push(alive(proc.pid));
      return false;
    };
    kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    const r = await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester", { includeDerived: true });
    expect(aliveAtShred.length).toBeGreaterThan(0);
    expect(aliveAtShred.every((a) => !a)).toBe(true);
    expect(await within(t.run, 5_000)).toBeInstanceOf(JobEndedByDestructionError);
    expect(existsSync(r.certificatePath)).toBe(true);
    expect((await journalLines(p.id)).at(-1)).toMatchObject({ status: "cancelled", kept: false });
    expect(await plainFiles([OUT_MARK])).toEqual([]);
  });

  it("K11: close ends every job process before it resolves; the jobs stay pending; a job waiting for the slot never starts", async () => {
    const a = await plain("A");
    const b = await plain("B");
    const launcher = standinLauncher("hold");
    const { c } = newClient(launcher);
    const first = track(c.submit(a.p.id, tjob(a.input, false)));
    await until(() => launcher.procs.length === 1 && heldBy(launcher.procs[0]!));
    const second = track(c.submit(b.p.id, tjob(b.input, false)));
    await until(async () => (await journalLines(b.p.id)).length === 1);
    await c.close();
    expect(alive(launcher.procs[0]!.pid)).toBe(false);
    expect(await first.run).toBeInstanceOf(WorkerUnavailableError);
    expect(await second.run).toBeInstanceOf(WorkerUnavailableError);
    expect(launcher.procs).toHaveLength(1);
    expect((await journalLines(a.p.id)).map((l) => l.status)).toEqual(["queued", "running"]);
    expect((await journalLines(b.p.id)).map((l) => l.status)).toEqual(["queued"]);
  });

  it("K13: an encrypted project's texts travel on the pipe: nothing plain under the library at any step; stored sealed; returnText sent, never recorded", async () => {
    const { p, input } = await encrypted();
    const launcher = standinLauncher("ok");
    const { c } = newClient(launcher);
    const seen: string[][] = [];
    publishSeams.afterFile = async () => void seen.push(await plainFiles());
    const r = (await c.submit(p.id, tjob(input, true))) as JobResult;
    expect(r.encrypted).toBe(true);
    expect(seen.length).toBe(2);
    expect(seen.flat().filter((f) => !/^\.tmp\/worker-[^/]+\/in\//.test(f))).toEqual([]);
    const { key } = projectDataKey(kit.repo, p.id)!;
    for (const f of r.files) expect(Buffer.from(await decryptBytes(() => key, await readFile(f))).toString("utf8")).toBe(TEXTS[f.slice(f.lastIndexOf("/") + 1) as keyof typeof TEXTS]);
    expect(report(launcher.procs[0]!.pid!).request.params).toEqual({ returnText: true });
    expect((await journalLines(p.id)).map((l) => l.params)).toEqual([{}, {}, undefined]);
    expect(await plainFiles()).toEqual([]);
  });

  for (const mode of ["done-exit-1", "done-exit-70", "done-signal", "done-twice", "not-json", "no-result", "bad-texts"]) {
    it(`K14: a result is used only after a clean exit with exactly one done frame (${mode}): FAILED, nothing stored`, async () => {
      const { p, input } = await encrypted();
      const launcher = standinLauncher(mode);
      const { c } = newClient(launcher);
      const job = tjob(input, true);
      const err = await c.submit(p.id, job).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(WorkerJobError);
      expect((err as WorkerJobError).code).toBe("FAILED");
      expect(job.finished).toEqual([]);
      expect(await walk(dirname(job.output))).toEqual([]);
      expect((await journalLines(p.id)).at(-1)).toMatchObject({ status: "failed", error: "FAILED" });
      expect(await plainFiles()).toEqual([]);
    });
  }

  it("K14c: a result is used only once the process's output has ended (a pipe still held open after the exit: FAILED)", async () => {
    const { p, input } = await plain();
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    const job = tjob(input, false);
    const t = track(c.submit(p.id, job));
    await until(() => launcher.procs.length === 1);
    const proc = launcher.procs[0]!;
    proc.push({ event: "accepted", pid: proc.pid });
    proc.push({ event: "done", result: { output: proc.request.output, meta: {} } });
    proc.exit({ code: 0, signal: null }, { eof: false });
    const err = await t.run;
    expect(err).toBeInstanceOf(WorkerJobError);
    expect((err as WorkerJobError).code).toBe("FAILED");
    expect(job.finished).toEqual([]);
  });

  it("K14b: a failed frame is the job's error (its code recorded)", async () => {
    const { p, input } = await plain();
    const { c } = newClient(standinLauncher("failed"));
    const err = await c.submit(p.id, tjob(input, false)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WorkerJobError);
    expect((err as WorkerJobError).code).toBe("TOOL_NOT_INSTALLED");
    expect((await journalLines(p.id)).at(-1)).toMatchObject({ status: "failed", error: "TOOL_NOT_INSTALLED" });
  });

  for (const mode of ["wrong-pid", "no-pid"]) {
    it(`P: an accepted frame that does not name the started process (${mode}): killed at once, never running, FAILED; nothing stored; the slot free`, async () => {
      const { p, input } = await encrypted();
      const launcher = standinLauncher(mode);
      const { c } = newClient(launcher);
      const job = tjob(input, true);
      // The stand-in holds after its `accepted`: only the engine's kill ends it before the test's release.
      const err = await within(c.submit(p.id, job).catch((e: unknown) => e), 5_000);
      expect(alive(launcher.procs[0]!.pid)).toBe(false);
      expect(err).toBeInstanceOf(WorkerJobError);
      expect((err as WorkerJobError).code).toBe("FAILED");
      expect(launcher.procs).toHaveLength(1);
      expect(job.finished).toEqual([]);
      expect(await walk(dirname(job.output))).toEqual([]);
      expect((await journalLines(p.id)).map((l) => [l.status, l.error])).toEqual([
        ["queued", undefined],
        ["failed", "FAILED"],
      ]);
      expect(await plainFiles()).toEqual([]);
      expect(await slotFree()).toBe(true);
    });
  }

  it("B: a process that sends its last frame and does not exit is killed after EXIT_AFTER_LAST_FRAME_MS: FAILED, nothing stored, the slot free; the next transcription runs", async () => {
    expect(EXIT_AFTER_LAST_FRAME_MS).toBe(10_000);
    jobProcessSeams.exitAfterLastFrameMs = 300; // the test's own bound (the product's is ten seconds)
    const { p, input } = await plain();
    const launcher = sequenceLauncher(["done-hang", "ok"]);
    const { c } = newClient(launcher);
    const job = tjob(input, false);
    const err = await within(c.submit(p.id, job).catch((e: unknown) => e), 5_000);
    expect(err).toBeInstanceOf(WorkerJobError);
    expect((err as WorkerJobError).code).toBe("FAILED");
    expect(alive(launcher.procs[0]!.pid)).toBe(false);
    expect(job.finished).toEqual([]);
    expect(await walk(dirname(job.output))).toEqual([]);
    expect((await journalLines(p.id)).at(-1)).toMatchObject({ status: "failed", error: "FAILED" });
    expect(await plainFiles([OUT_MARK])).toEqual([]);
    expect(await slotFree()).toBe(true);
    const next = await within(c.submit(p.id, tjob(input, false)), 5_000);
    expect((next as JobResult).files).toHaveLength(2);
    expect(launcher.procs).toHaveLength(2);
  });

  it("F7: too long a frame: the process is killed at the bound, FAILED, nothing stored, the slot free", async () => {
    const { p, input } = await plain();
    const launcher = standinLauncher("long-frame", undefined, { frameMaxBytes: 1_024 });
    const { c } = newClient(launcher);
    const job = tjob(input, false);
    // The stand-in holds after its unfinished frame: only a kill ends it before the test's release.
    const err = await within(c.submit(p.id, job).catch((e: unknown) => e), 5_000);
    expect(err).toBeInstanceOf(WorkerJobError);
    expect((err as WorkerJobError).code).toBe("FAILED");
    expect(alive(launcher.procs[0]!.pid)).toBe(false);
    expect(job.finished).toEqual([]);
    expect(await walk(dirname(job.output))).toEqual([]);
    expect((await journalLines(p.id)).at(-1)).toMatchObject({ status: "failed", error: "FAILED" });
    expect(await slotFree()).toBe(true);
  });

  for (const [mode, code] of [
    ["failed-hang", "TOOL_NOT_INSTALLED"],
    ["refused-hang", "INVALID_REQUEST"],
  ] as const) {
    it(`I1: a process that sends its last frame and does not exit is killed after EXIT_AFTER_LAST_FRAME_MS (${mode}): the frame's own code, the slot free`, async () => {
      jobProcessSeams.exitAfterLastFrameMs = 300; // the test's own bound (the product's is ten seconds)
      const { p, input } = await plain();
      const launcher = standinLauncher(mode);
      const { c } = newClient(launcher);
      const job = tjob(input, false);
      // The stand-in never exits by itself: only the engine's kill ends it.
      const err = await within(c.submit(p.id, job).catch((e: unknown) => e), 5_000);
      expect(err).toBeInstanceOf(WorkerJobError);
      expect((err as WorkerJobError).code).toBe(code);
      expect(alive(launcher.procs[0]!.pid)).toBe(false);
      expect(job.finished).toEqual([]);
      expect((await journalLines(p.id)).at(-1)).toMatchObject({ status: "failed", error: code });
      expect(await slotFree()).toBe(true);
    });
  }

  it("I2: a whole done frame, then a line past the frame bound, then exit 0 (the kill lands on a process already gone): malformed, FAILED, nothing stored", async () => {
    const { p, input } = await plain();
    const launcher = standinLauncher("done-overlong", undefined, { frameMaxBytes: 1_024 });
    const { c } = newClient(launcher);
    // Just after the start this process reads nothing until the stand-in has written everything and exited: its last
    // bytes are then in the pipe, and the launcher's kill at the bound cannot end it (it exits 0 on its own).
    jobProcessSeams.afterSpawn = async () => {
      const pid = launcher.procs[0]!.pid;
      const tick = new Int32Array(new SharedArrayBuffer(4));
      for (const end = Date.now() + 5_000; alive(pid) && Date.now() < end; ) Atomics.wait(tick, 0, 0, 5);
    };
    const job = tjob(input, false);
    const err = await within(c.submit(p.id, job).catch((e: unknown) => e), 5_000);
    expect(await launcher.procs[0]!.exited).toEqual({ code: 0, signal: null, startFailed: false });
    expect(err).toBeInstanceOf(WorkerJobError);
    expect((err as WorkerJobError).code).toBe("FAILED");
    expect(job.finished).toEqual([]);
    expect(await walk(dirname(job.output))).toEqual([]);
    expect((await journalLines(p.id)).at(-1)).toMatchObject({ status: "failed", error: "FAILED" });
    expect(await slotFree()).toBe(true);
  });

  for (const [mode, why] of [
    ["done-first-hold", "a done frame before any accepted frame"],
    ["not-json-hold", "a line that is no frame after the accepted frame"],
    ["done-extra-hold", "a frame after the last frame"],
  ] as const) {
    it(`M: a frame the protocol does not allow kills the process at once (${why}): FAILED, never running after it, nothing stored, the slot free`, async () => {
      // B's bound set long here: the kill seen is the malformed frame's, not the bound's.
      jobProcessSeams.exitAfterLastFrameMs = 60_000;
      const { p, input } = await plain();
      const launcher = standinLauncher(mode);
      const { c } = newClient(launcher);
      const job = tjob(input, false);
      // The stand-in holds after the frame: only the engine's kill ends it before the test's release.
      const err = await within(c.submit(p.id, job).catch((e: unknown) => e), 5_000);
      expect(err).toBeInstanceOf(WorkerJobError);
      expect((err as WorkerJobError).code).toBe("FAILED");
      expect(alive(launcher.procs[0]!.pid)).toBe(false);
      expect(launcher.procs).toHaveLength(1);
      expect(job.finished).toEqual([]);
      expect(await walk(dirname(job.output))).toEqual([]);
      const statuses = (await journalLines(p.id)).map((l) => [l.status, l.error]);
      if (mode === "done-first-hold")
        expect(statuses).toEqual([
          ["queued", undefined],
          ["failed", "FAILED"],
        ]);
      else expect(statuses.at(-1)).toEqual(["failed", "FAILED"]);
      expect(await plainFiles([OUT_MARK])).toEqual([]);
      expect(await slotFree()).toBe(true);
    });
  }

  it("I4: a wrong-pid accepted and the right one in one chunk: the second is never taken (decided), the journal is queued then failed FAILED", async () => {
    const { p, input } = await plain();
    const launcher = fakeLauncher({ exitAfterKillMs: 10 });
    const { c } = newClient(launcher);
    const job = tjob(input, false);
    const t = track(c.submit(p.id, job));
    await until(() => launcher.procs.length === 1);
    const proc = launcher.procs[0]!;
    proc.push({ event: "accepted", pid: proc.pid! + 1 });
    proc.push({ event: "accepted", pid: proc.pid });
    const err = await within(t.run, 5_000);
    expect(proc.kills).toBeGreaterThan(0);
    expect(err).toBeInstanceOf(WorkerJobError);
    expect((err as WorkerJobError).code).toBe("FAILED");
    expect((await journalLines(p.id)).map((l) => [l.status, l.error])).toEqual([
      ["queued", undefined],
      ["failed", "FAILED"],
    ]);
    expect(await slotFree()).toBe(true);
  });

  it("K15: a process ended by someone else fails, it is not left pending; a later resumePending runs nothing", async () => {
    const { p, input } = await plain();
    const launcher = standinLauncher("self-kill");
    const { c } = newClient(launcher);
    const err = await c.submit(p.id, tjob(input, false)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WorkerJobError);
    expect((err as WorkerJobError).code).toBe("FAILED");
    expect((await journalLines(p.id)).at(-1)).toMatchObject({ status: "failed", error: "FAILED" });
    expect(await c.resumePending(p.id)).toEqual([]);
    expect(launcher.procs).toHaveLength(1);
  });

  it("K16: progress reaches onProgress once per change", async () => {
    const { p, input } = await plain();
    const { c } = newClient(standinLauncher("progress"));
    const seen: number[] = [];
    await c.submit(p.id, tjob(input, false, { onProgress: (v) => seen.push(v) }));
    expect(seen).toEqual([0.1, 0.25, 0.6]);
  });

  it("K17: a lock kills only its own project's processes; processesEnded and settledFor wait only for their own project", async () => {
    const a = await encrypted("A", IN_MARK);
    const b = await encrypted("B", "FR828-other-audio-Mm4Tq2");
    const launcher = standinLauncher("hold");
    const { c } = newClient(launcher);
    const ta = track(c.submit(a.p.id, tjob(a.input, true)));
    await until(() => launcher.procs.length === 1 && heldBy(launcher.procs[0]!));
    const tb = track(c.submit(b.p.id, tjob(b.input, true)));
    await until(async () => (await journalLines(b.p.id)).length === 1);
    const t0 = Date.now();
    void kit.repo.lockProject(b.p.id);
    await c.processesEnded(b.p.id, t0 + LOCK_CANCEL_BOUND_MS);
    await c.settledFor(b.p.id, t0 + LOCK_CANCEL_BOUND_MS);
    expect(Date.now() - t0).toBeLessThan(LOCK_CANCEL_BOUND_MS - 500);
    expect(tb.settled).toBe(true);
    expect(alive(launcher.procs[0]!.pid)).toBe(true);
    expect(ta.settled).toBe(false);
    // And the other way round: A's own wait waits for A's process (it is held: the bound ends it).
    const t1 = Date.now();
    await c.processesEnded(a.p.id, t1 + 300);
    expect(Date.now() - t1).toBeGreaterThanOrEqual(290);
    await release();
    expect(((await ta.run) as JobResult).files).toHaveLength(2);
  });

  it("K18: at most TRANSCRIPTION_SLOTS (one) processes at once; the second runs once the first has ended", async () => {
    const a = await plain("A");
    const b = await plain("B");
    const launcher = liveLauncher("hold");
    const { c } = newClient(launcher);
    const ta = track(c.submit(a.p.id, tjob(a.input, false)));
    const tb = track(c.submit(b.p.id, tjob(b.input, false)));
    await until(() => launcher.procs.length === 1 && heldBy(launcher.procs[0]!));
    await until(async () => (await journalLines(a.p.id)).length + (await journalLines(b.p.id)).length === 3); // queued twice, running once
    expect(launcher.procs).toHaveLength(1);
    await release();
    expect(((await ta.run) as JobResult).files).toHaveLength(2);
    expect(((await tb.run) as JobResult).files).toHaveLength(2);
    expect(launcher.procs).toHaveLength(2);
    expect(launcher.most()).toBe(TRANSCRIPTION_SLOTS);
  });

  it("K19: a plain project's transcription also runs in its own process and publishes from out/", async () => {
    const { p, input } = await plain();
    const launcher = standinLauncher("ok");
    const { c } = newClient(launcher);
    const job = tjob(input, false);
    const r = (await c.submit(p.id, job)) as JobResult;
    expect(r.encrypted).toBe(false);
    expect(launcher.procs).toHaveLength(1);
    expect(report(launcher.procs[0]!.pid!).request.params).toEqual({});
    expect(r.files.map((f) => f.slice(f.lastIndexOf("/") + 1)).sort()).toEqual(["segments.json", "transcript.vtt"]);
    expect(await readFile(r.files.find((f) => f.endsWith(".vtt"))!, "utf8")).toBe(TEXTS["transcript.vtt"]);
    expect(job.finished).toHaveLength(1);
    expect(await workDirs()).toEqual([]);
    expect(httpRequests).toEqual([]);
  });

  it("K23: a process that cannot be started ends the job within 1 s (WorkerUnavailableError); the job stays pending; the name free; processesEnded resolves at once", async () => {
    const { p, input } = await plain();
    const launcher = defaultJobProcessLauncher({ command: [join(scratch, "no-such-program")] });
    const { c } = newClient(launcher);
    const t0 = Date.now();
    const t = track(c.submit(p.id, tjob(input, false)));
    const err = await Promise.race([t.run, new Promise((r) => setTimeout(() => r("late"), 1_000))]);
    expect(err).toBeInstanceOf(WorkerUnavailableError);
    expect(Date.now() - t0).toBeLessThan(1_100);
    expect((await journalLines(p.id)).map((l) => l.status)).toEqual(["queued"]);
    expect(await workDirs()).toEqual([]);
    const t1 = Date.now();
    await c.processesEnded(p.id, t1 + LOCK_CANCEL_BOUND_MS);
    expect(Date.now() - t1).toBeLessThan(100);
  });

  it("K24: a chatty standard error does not block: the transcript is stored", async () => {
    const { p, input } = await plain();
    const { c } = newClient(standinLauncher("chatty"));
    const t = track(c.submit(p.id, tjob(input, false)));
    const r = await Promise.race([t.run, new Promise((res) => setTimeout(() => res("late"), 10_000))]);
    expect((r as JobResult).files).toHaveLength(2);
  });

  it("K25: settledFor waits for the run's finally: when it resolves the journal's last line is written and no key copy is held", async () => {
    const { p, input } = await encrypted();
    const launcher = standinLauncher("hold");
    const { c } = newClient(launcher);
    const t = track(c.submit(p.id, tjob(input, true)));
    await until(() => launcher.procs.length === 1 && heldBy(launcher.procs[0]!));
    let finallyDone = 0;
    runSeams.beforeEnd = async () => {
      await new Promise((r) => setTimeout(r, 300));
      finallyDone = Date.now();
    };
    const t0 = Date.now();
    void kit.repo.lockProject(p.id);
    await c.settledFor(p.id, t0 + LOCK_CANCEL_BOUND_MS);
    expect(finallyDone).toBeGreaterThan(0);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(290);
    expect(c.heldKeys).toBe(0);
    expect(await t.run).toBeInstanceOf(ProjectLockedError);
    await kit.repo.unlockProject(p.id, PASS);
    expect((await journalLines(p.id)).at(-1)).toMatchObject({ status: "cancelled", error: "PROJECT_LOCKED" });
  });

  it("ruling b (R26): settledFor waits for a running job of another kind of the same project (the worker's HTTP path)", async () => {
    const { p } = await encrypted("H");
    let cancelled = false;
    const seen: string[] = [];
    const server = createServer((req, res) => {
      seen.push(`${req.method} ${req.url}`);
      req.resume();
      res.writeHead(req.method === "POST" && req.url === "/jobs" ? 202 : 200, { "Content-Type": "application/json" });
      if (req.method === "POST" && req.url === "/jobs") return void res.end(JSON.stringify({ id: "w1" }));
      if (req.method === "POST" && req.url?.endsWith("/cancel")) cancelled = true;
      res.end(JSON.stringify({ id: "w1", status: cancelled ? "cancelled" : "running", progress: 0.1 }));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    cleanups.push(
      () =>
        new Promise<void>((r) => {
          server.closeAllConnections();
          server.close(() => r());
        }),
    );
    const launcher = fakeLauncher({ exitAfterKillMs: 0 });
    const c = new WorkerClient({ repo: kit.repo, worker: { baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`, token: "t" }, pollMs: 10, jobProcess: launcher });
    cleanups.push(() => c.close());
    const { key, keyId } = projectDataKey(kit.repo, p.id)!;
    const input = join(files, "scan.png.enc");
    await writeFile(input, await encryptBytes(key, keyId, "png bytes"));
    const ac = new AbortController();
    const run = track(c.submit(p.id, { type: "image.proxy", input, inputEncrypted: true, output: join(files, "proxy", "scan.jpg"), params: {}, signal: ac.signal }));
    await until(() => seen.includes("GET /jobs/w1"));
    const t0 = Date.now();
    await c.settledFor(p.id, t0 + 400);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(390);
    expect(run.settled).toBe(false);
    expect(launcher.procs).toHaveLength(0); // it is not a transcription: the HTTP path
    ac.abort();
    const err = await within(run.run, 5_000);
    expect(err).toBeInstanceOf(WorkerJobError);
    expect((err as WorkerJobError).code).toBe("CANCELLED");
    const t1 = Date.now();
    await c.settledFor(p.id, t1 + LOCK_CANCEL_BOUND_MS);
    expect(Date.now() - t1).toBeLessThan(200);
  });

  it("R23: a running line that cannot be written kills the process (it never runs on untracked); the job ends with that error", async () => {
    const { p, input } = await plain();
    const launcher = standinLauncher("hold");
    const { c } = newClient(launcher);
    const journal = join(kit.lib.root, kit.repo.getProject(p.id).folder, "jobs", "journal.jsonl");
    // Started (the queued line written): the journal's file is put aside and a folder takes its name, so the next
    // write (`running`, at the process's accepted frame) fails.
    jobProcessSeams.afterSpawn = async () => {
      await rename(journal, `${journal}.aside`);
      await mkdir(journal);
    };
    cleanups.push(async () => {
      await rm(journal, { recursive: true, force: true });
      await rename(`${journal}.aside`, journal).catch(() => {});
    });
    const job = tjob(input, false);
    const err = await within(c.submit(p.id, job).catch((e: unknown) => e), 5_000);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(WorkerJobError);
    expect(alive(launcher.procs[0]!.pid)).toBe(false);
    expect(launcher.procs).toHaveLength(1);
    expect(job.finished).toEqual([]);
    expect(await walk(dirname(job.output))).toEqual([]);
  });

  it("R8: a refused frame is a last frame: the job's error is its code (INVALID_REQUEST), never running", async () => {
    const { p, input } = await plain();
    const launcher = standinLauncher("refused");
    const { c } = newClient(launcher);
    const job = tjob(input, false);
    const err = await within(c.submit(p.id, job).catch((e: unknown) => e), 5_000);
    expect(err).toBeInstanceOf(WorkerJobError);
    expect((err as WorkerJobError).code).toBe("INVALID_REQUEST");
    expect(job.finished).toEqual([]);
    expect((await journalLines(p.id)).map((l) => [l.status, l.error])).toEqual([
      ["queued", undefined],
      ["failed", "INVALID_REQUEST"],
    ]);
  });

  it("R21: a done frame before any accepted frame is not taken: FAILED, nothing stored, never running", async () => {
    const { p, input } = await plain();
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    const job = tjob(input, false);
    const t = track(c.submit(p.id, job));
    await until(() => launcher.procs.length === 1);
    const proc = launcher.procs[0]!;
    await mkdir(proc.request.output, { recursive: true });
    await writeFile(join(proc.request.output, "transcript.vtt"), TEXTS["transcript.vtt"]);
    proc.push({ event: "done", result: { output: proc.request.output, meta: {} } });
    proc.exit({ code: 0, signal: null });
    const err = await within(t.run, 5_000);
    expect(err).toBeInstanceOf(WorkerJobError);
    expect((err as WorkerJobError).code).toBe("FAILED");
    expect(job.finished).toEqual([]);
    expect(await walk(dirname(job.output))).toEqual([]);
    expect((await journalLines(p.id)).map((l) => l.status)).toEqual(["queued", "failed"]);
  });

  it("R22: a progress frame before any accepted frame is not passed on (and the run is malformed: FAILED)", async () => {
    const { p, input } = await plain();
    const launcher = fakeLauncher();
    const { c } = newClient(launcher);
    const seenProgress: number[] = [];
    const job = tjob(input, false, { onProgress: (v) => void seenProgress.push(v) });
    const t = track(c.submit(p.id, job));
    await until(() => launcher.procs.length === 1);
    const proc = launcher.procs[0]!;
    proc.push({ event: "progress", value: 0.3 });
    proc.push({ event: "accepted", pid: proc.pid });
    proc.push({ event: "done", result: { output: proc.request.output, meta: {} } });
    proc.exit({ code: 0, signal: null });
    const err = await within(t.run, 5_000);
    expect(seenProgress).toEqual([]);
    expect(err).toBeInstanceOf(WorkerJobError);
    expect((err as WorkerJobError).code).toBe("FAILED");
    expect(job.finished).toEqual([]);
  });

  it("R3: a job granted the slot after its client's close began (another client gave the slot back meanwhile) starts no process; it stays pending", async () => {
    const { p, input } = await plain();
    const launcher = fakeLauncher();
    cleanups.push(() => launcher.procs.forEach((x) => x.exit())); // a failure here leaves no run holding the slot
    const { c } = newClient(launcher);
    // Another client's transcription holds the one slot.
    const other = await acquireSlot(new AbortController().signal);
    cleanups.push(other);
    const t = track(c.submit(p.id, tjob(input, false)));
    // Waiting for the slot: its process's temporary folder made (the last step before the wait).
    await until(async () => (await workDirs()).some((d) => existsSync(join(kit.lib.root, ".tmp", d, "tmp"))));
    await new Promise((r) => setTimeout(r, 50));
    const closing = c.close(); // closed at once; the client's stop comes a moment later
    other(); // the other client gives the slot back in that moment: the waiting job is granted it
    await closing;
    expect(await within(t.run, 3_000)).toBeInstanceOf(WorkerUnavailableError);
    expect(launcher.procs).toHaveLength(0);
    expect((await journalLines(p.id)).map((l) => l.status)).toEqual(["queued"]);
  });

  it("R6: a lock and an unlock while the process runs: once its run has ended (not while it is still claimed) the job is offered again, and runs once", async () => {
    const { p, input } = await encrypted();
    const launcher = standinLauncher("hold");
    const c = new WorkerClient({ repo: kit.repo, worker: endpoint, pollMs: 10, jobProcess: launcher });
    cleanups.push(() => c.close());
    const finishes: JobResult[] = [];
    const prepare = () => ({ finish: async (r: JobResult) => void finishes.push(r) });
    const offers: Array<Promise<unknown>> = [];
    c.setReoffer((pid) => void offers.push(c.resumePending(pid, { prepare })));
    // The run's last steps wait until the unlock (and its own offer, passed over: the job is still claimed) are done.
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    runSeams.beforeEnd = () => gate;
    const t = track(c.submit(p.id, tjob(input, true, { id: (await import("node:crypto")).randomUUID() })));
    await until(() => launcher.procs.length === 1 && heldBy(launcher.procs[0]!));
    void kit.repo.lockProject(p.id);
    await c.processesEnded(p.id, Date.now() + LOCK_CANCEL_BOUND_MS);
    await kit.repo.unlockProject(p.id, PASS);
    expect(await c.resumePending(p.id, { prepare })).toEqual([]); // the unlock's own offer: passed over
    open();
    expect(await within(t.run, 5_000)).toBeInstanceOf(ProjectLockedError);
    await release();
    await until(() => launcher.procs.length === 2, 5_000).catch(() => {});
    expect(launcher.procs).toHaveLength(2);
    await until(() => finishes.length === 1, 5_000).catch(() => {});
    expect(finishes).toHaveLength(1);
    await Promise.all(offers);
    expect((await journalLines(p.id)).map((l) => l.status)).toEqual(["queued", "running", "cancelled", "queued", "running", "done"]);
  });

  it("an interrupt (the library's close) kills the process and leaves the job pending", async () => {
    const { p, input } = await plain();
    const launcher = standinLauncher("hold");
    const { c } = newClient(launcher);
    const ac = new AbortController();
    const t = track(c.submit(p.id, tjob(input, false, { signal: ac.signal })));
    await until(() => launcher.procs.length === 1 && heldBy(launcher.procs[0]!));
    ac.abort(new JobInterruptedError());
    expect(await t.run).toBeInstanceOf(JobInterruptedError);
    expect(alive(launcher.procs[0]!.pid)).toBe(false);
    expect((await journalLines(p.id)).map((l) => l.status)).toEqual(["queued", "running"]);
  });

  it("a client without a launcher keeps the worker's HTTP path (the old path stays for its tests)", async () => {
    const { p, input } = await plain();
    const { c } = newClient(undefined);
    await c.submit(p.id, tjob(input, false)).catch(() => undefined);
    expect(httpRequests[0]).toBe("POST /jobs");
  });
});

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
  const files = [{ path: await scratchFile(kit, "interview.mp3", `RAW interview audio bytes ${IN_MARK}`), role: "original" as const, handling: "copy" as const }];
  return addSource(kit, p, { type: "interview", title: "Interview one", identifiable: true, files });
}

/**
 * A stand-in for the packaged program named by AO_WORKER_BIN: with `--one-job` the line-protocol stand-in ("ok"), else a
 * long-lived worker answering HTTP that records every request (and whether its body names a transcription) in the
 * control folder. Returns the program's path.
 */
async function recordingWorkerBin(dir: string): Promise<string> {
  const worker = join(dir, "worker-standin.mjs");
  await writeFile(
    worker,
    `import { createServer } from "node:http";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
const control = process.env.AO_FAKE_SPEECH_CONTROL;
let started = false;
process.stdin.on("data", () => {
  if (started) return;
  started = true;
  const s = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      appendFileSync(join(control, "http-requests"), req.method + " " + req.url + (body.includes("audio.transcribe") ? " audio.transcribe" : "") + "\\n");
      const ok = req.url === "/health";
      res.writeHead(ok ? 200 : 500, { "Content-Type": "application/json" });
      res.end(JSON.stringify(ok ? { versions: {} } : { error: { code: "INTERNAL", message: "no" } }));
    });
  });
  s.listen(0, "127.0.0.1", () => process.stdout.write("AO_WORKER_READY port=" + s.address().port + "\\n"));
});
process.stdin.on("end", () => process.exit(0));
`,
  );
  const bin = join(dir, "ao-worker");
  await writeFile(bin, `#!/bin/sh\nif [ "$1" = "--one-job" ]; then exec ${JSON.stringify(process.execPath)} ${JSON.stringify(STANDIN)} ok; fi\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(worker)}\n`, { mode: 0o755 });
  return bin;
}

describe("FR-828 point 4: the command line's worker gives the launcher", () => {
  beforeEach(async () => {
    kit = await makeKit("ao-fr828-cli-");
    files = join(kit.lib.root, ".tmp", "test-files");
    await mkdir(files, { recursive: true });
  });
  afterEach(async () => {
    for (const c of cleanups.splice(0)) await c();
    await kit.close();
  });

  it.runIf(process.platform !== "win32")("K22 (command line): startMediaWorker's client runs a transcription in its own process; the worker's HTTP gets none", async () => {
    withEnv({ AO_WORKER_BIN: await recordingWorkerBin(scratch) });
    const mw = await startMediaWorker({ repo: kit.repo });
    cleanups.push(() => mw.stop());
    const { p, input } = await plain();
    const job = tjob(input, false);
    const r = (await mw.client.submit(p.id, job)) as JobResult;
    expect(r.files.map((f) => f.slice(f.lastIndexOf("/") + 1)).sort()).toEqual(["segments.json", "transcript.vtt"]);
    const reports = readdirSync(control).filter((n) => n.startsWith("standin-"));
    expect(reports).toHaveLength(1);
    const http = existsSync(join(control, "http-requests")) ? readFileSync(join(control, "http-requests"), "utf8") : "";
    expect(http).not.toContain("audio.transcribe");
    await mw.client.close();
  });
});
