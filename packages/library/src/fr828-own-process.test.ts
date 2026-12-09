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
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  TRANSCRIPTION_SLOTS,
  acquireSlot,
  defaultJobProcessLauncher,
  jobProcessEnv,
  workerArgv,
  type JobProcess,
  type JobProcessLauncher,
  type JobProcessRequest,
} from "./job-process.js";
import { mediaWorkerSourceDir } from "./resources.js";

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
function standinLauncher(mode: string, onLog?: (line: string) => void): JobProcessLauncher & { procs: JobProcess[] } {
  const real = defaultJobProcessLauncher({ command: [process.execPath, STANDIN, mode], ...(onLog ? { onLog } : {}) });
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

/** What the stand-in of `pid` reported it was given. */
function report(pid: number): { request: Record<string, unknown>; argv: string[]; cwd: string; env: Record<string, string> } {
  return JSON.parse(readFileSync(join(control, `standin-${pid}.json`), "utf8"));
}

/** `p`, or "late" when it has not settled within `ms` (so that a wait that never ends fails by assertion). */
const within = <T>(p: Promise<T>, ms: number): Promise<T | "late"> => Promise.race([p, new Promise<"late">((r) => setTimeout(() => r("late"), ms))]);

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
    expect(await p.exited).toEqual({ code: 0, signal: null, startFailed: false });
    const r = report(p.pid!);
    expect(r.request).toEqual({ ...request(), parent: process.pid });
  });

  it("any line that is not a frame is `malformed` (not JSON, not an object, an unknown event)", async () => {
    const launcher = standinLauncher("not-json");
    const p = launcher.start(request(), { tmpDir: join(scratch, "job", "tmp") });
    expect(await frames(p)).toEqual([{ event: "accepted" }, { event: "malformed" }, expect.objectContaining({ event: "done" })]);
    await p.exited;
  });

  it("K3: kill() cannot be refused: a process that traps SIGTERM is dead within 200 ms (SIGKILL)", async () => {
    const launcher = standinLauncher("trapterm");
    const p = launcher.start(request(), { tmpDir: join(scratch, "job", "tmp") });
    await until(() => existsSync(join(control, `held-${p.pid}`)));
    const t0 = Date.now();
    p.kill();
    const exit = await within(p.exited, 200);
    expect(Date.now() - t0).toBeLessThan(250);
    expect(exit).toEqual({ code: null, signal: "SIGKILL", startFailed: false });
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

  it("K12 (launcher): the process inherits nothing it does not need: no secret, proxy or tools folder; its own TMPDIR; no path added to its command line", async () => {
    withEnv({
      AO_PASSPHRASE: "secret-passphrase",
      AO_WORKER_TOKEN: "secret-token",
      AO_SERVICE_TOKEN: "service-token",
      ao_worker_token: "secret-token-lower",
      AO_TOOLS_DIR: "/tools",
      AO_GALLERYDL_LIB: "/gdl",
      HTTPS_PROXY: "http://proxy.invalid:1",
      https_proxy: "http://proxy.invalid:2",
      SSL_CERT_FILE: "/certs.pem",
      AO_MODELS_DIR: "/models",
      AO_WORKER_LOG_LEVEL: "DEBUG",
      LC_ALL: "C.UTF-8",
      TMPDIR: "/the-app-tmp",
    });
    const launcher = standinLauncher("ok");
    const tmpDir = join(scratch, "job", "tmp");
    const p = launcher.start(request(), { tmpDir });
    await p.exited;
    const r = report(p.pid!);
    for (const k of ["AO_PASSPHRASE", "AO_WORKER_TOKEN", "AO_SERVICE_TOKEN", "ao_worker_token", "AO_TOOLS_DIR", "AO_GALLERYDL_LIB", "HTTPS_PROXY", "https_proxy", "SSL_CERT_FILE"]) {
      expect(r.env[k], k).toBeUndefined();
    }
    expect(Object.values(r.env).some((v) => v.includes("secret"))).toBe(false);
    expect(r.env.AO_MODELS_DIR).toBe("/models");
    expect(r.env.AO_WORKER_LOG_LEVEL).toBe("DEBUG");
    expect(r.env.LC_ALL).toBe("C.UTF-8");
    expect(r.env.AO_FAKE_SPEECH_CONTROL).toBe(control);
    expect(r.env.PYTHONUNBUFFERED).toBe("1");
    expect([r.env.TMPDIR, r.env.TEMP, r.env.TMP]).toEqual([tmpDir, tmpDir, tmpDir]);
    // Its command line is exactly the one given (nothing of the job's paths is added to it).
    expect(r.argv.slice(1)).toEqual([STANDIN, "ok"]);
    expect(r.argv.join(" ")).not.toContain(scratch);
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

  it("jobProcessEnv: the allow-list, its own temporary folder, unbuffered Python", () => {
    const env = jobProcessEnv({ PATH: "/bin", HOME: "/h", Lang: "x", LC_CTYPE: "C", AO_WORKER_TOKEN: "t", AO_PASSPHRASE: "p", NODE_OPTIONS: "--x", PYTHONPATH: "/p", TMP: "/old" }, "/job/tmp");
    expect(env).toEqual({ PATH: "/bin", HOME: "/h", Lang: "x", LC_CTYPE: "C", TMPDIR: "/job/tmp", TEMP: "/job/tmp", TMP: "/job/tmp", PYTHONUNBUFFERED: "1" });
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
      await writeFile(join(models, "snapshots", "rev1", "model.bin"), "fake");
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
