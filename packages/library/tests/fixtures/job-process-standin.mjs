// A stand-in for the media worker's `--one-job` process (FR-828 point 4, fr828-own-process.test.ts): it speaks the
// same line protocol (one request line on standard input, which then stays open as its life line; frames on standard
// output) without any speech recognition. Its behaviour is the mode named by its first argument. Its control folder is
// AO_FAKE_SPEECH_CONTROL (passed to a job process like the test fake's): there it writes `standin-<pid>.json` (what it
// was given: request, argv, cwd, environment), and while it holds it waits for a file `release` there.
import { appendFileSync, existsSync, mkdirSync, openSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";

const mode = process.argv[2] ?? "ok";
const control = process.env.AO_FAKE_SPEECH_CONTROL;
const OUT_MARK = "FR828-output-words-Rt5Kz1";
const TEXTS = {
  "segments.json": JSON.stringify([{ start: 0, end: 1, text: OUT_MARK }]),
  "transcript.vtt": `WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n${OUT_MARK}\n`,
};

// The exit code once a last frame is written (0; 2 after `refused`), as one_job.py's; until then an end of input is 70.
let afterLast;
const frame = (o) => {
  process.stdout.write(`${JSON.stringify(o)}\n`);
  if (o.event === "done" || o.event === "failed") afterLast ??= 0;
  if (o.event === "refused") afterLast ??= 2;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The life line: its end ends the process at once, whatever it is doing (as one_job.py's): with 70, or, once its last
// frame is written, with that frame's code (0, or 2 after `refused`).
let buf = "";
let got = false;
let request;
process.stdin.on("data", (c) => {
  if (got) return;
  buf += c;
  const nl = buf.indexOf("\n");
  if (nl === -1) return;
  got = true;
  try {
    request = JSON.parse(buf.slice(0, nl));
  } catch {
    request = undefined;
  }
  if (request === null || typeof request !== "object" || Array.isArray(request)) {
    // As one_job.py: a request it cannot read gets ONE `refused` frame and exit code 2.
    frame({ event: "refused", error: { code: "INVALID_REQUEST", message: "the request could not be read" } });
    process.stdout.write("", () => process.exit(2));
    return;
  }
  void run().then(
    // As one_job.py: exit 0 after the last frame (once it is written).
    () => process.stdout.write("", () => process.exit(0)),
    (e) => {
      process.stderr.write(`stand-in failed: ${e?.message}\n`);
      process.exit(3);
    },
  );
});
process.stdin.on("end", () => process.exit(afterLast ?? 70));

if (mode === "trapterm") process.on("SIGTERM", () => {});

function report() {
  if (!control) return;
  writeFileSync(join(control, `standin-${process.pid}.json`), JSON.stringify({ mode, request, argv: process.argv, cwd: process.cwd(), env: process.env }));
}

function result() {
  if (request.params?.returnText === true) return { output: request.output, meta: { model: "standin" }, texts: { ...TEXTS } };
  mkdirSync(request.output, { recursive: true });
  for (const [name, text] of Object.entries(TEXTS)) writeFileSync(join(request.output, name), text);
  return { output: request.output, meta: { model: "standin" } };
}

/** Holds (the input kept open, a mark in the clear in its output folder) until the test writes `release`. */
async function hold() {
  openSync(request.input, "r");
  mkdirSync(request.output, { recursive: true });
  writeFileSync(join(request.output, "partial.txt"), OUT_MARK);
  if (control) writeFileSync(join(control, `held-${process.pid}`), "");
  while (!existsSync(join(control, "release"))) await sleep(10);
  rmSync(join(request.output, "partial.txt"), { force: true }); // its outputs are its two files only
}

async function run() {
  report();
  switch (mode) {
    case "ok":
      // As the helper: `accepted` names its own pid (the engine kills a process whose `accepted` names another, or none).
      frame({ event: "accepted", pid: process.pid });
      frame({ event: "progress", value: 0.5 });
      return frame({ event: "done", result: result() });
    case "hold":
    case "trapterm":
      frame({ event: "accepted", pid: process.pid });
      frame({ event: "progress", value: 0.1 });
      await hold();
      return frame({ event: "done", result: result() });
    case "wrong-pid":
    case "no-pid":
      // An `accepted` that does not name this process (another pid, or none); then it holds: only a kill ends it early.
      frame(mode === "wrong-pid" ? { event: "accepted", pid: process.pid === 1 ? 2 : 1 } : { event: "accepted" });
      await hold();
      return frame({ event: "done", result: result() });
    case "progress":
      frame({ event: "accepted", pid: process.pid });
      for (const v of [0.1, 0.1, 0.25, 0.25, 0.25, 0.6]) frame({ event: "progress", value: v });
      return frame({ event: "done", result: result() });
    case "failed":
      frame({ event: "accepted", pid: process.pid });
      return frame({ event: "failed", error: { code: "TOOL_NOT_INSTALLED", message: "the model is not installed", tool: "speech-medium" } });
    case "done-exit-1":
      frame({ event: "accepted", pid: process.pid });
      frame({ event: "done", result: result() });
      return process.exit(1);
    case "done-exit-70":
      frame({ event: "accepted", pid: process.pid });
      frame({ event: "done", result: result() });
      return await new Promise(() => process.stdout.write("", () => process.exit(70)));
    case "done-signal":
      // Its done frame written, it dies by a signal (not an exit code).
      frame({ event: "accepted", pid: process.pid });
      frame({ event: "done", result: result() });
      return await new Promise(() => process.stdout.write("", () => process.kill(process.pid, "SIGKILL")));
    case "done-hang":
      // Its done frame written, it never exits by itself (only a kill ends it).
      frame({ event: "accepted", pid: process.pid });
      frame({ event: "done", result: result() });
      return await new Promise(() => {});
    case "long-frame":
      // A frame far longer than the test's bound, its end never written; then it holds (only a kill ends it early).
      frame({ event: "accepted", pid: process.pid });
      process.stdout.write(`{"event":"progress","value":0.5,"pad":"${"x".repeat(64 * 1024)}`);
      await hold();
      return frame({ event: "done", result: result() });
    case "refused":
      // As one_job.py for a request it will not run: ONE `refused` frame (no `accepted`), exit code 2.
      frame({ event: "refused", error: { code: "INVALID_REQUEST", message: "the request is not valid" } });
      return await new Promise(() => process.stdout.write("", () => process.exit(2)));
    case "done-twice":
      frame({ event: "accepted", pid: process.pid });
      frame({ event: "done", result: result() });
      return frame({ event: "progress", value: 1 });
    case "not-json":
      frame({ event: "accepted", pid: process.pid });
      process.stdout.write("this is not a frame\n");
      return frame({ event: "done", result: result() });
    case "no-result":
      frame({ event: "accepted", pid: process.pid });
      return process.exit(0);
    case "bad-texts":
      frame({ event: "accepted", pid: process.pid });
      return frame({ event: "done", result: { output: request.output, meta: {}, texts: { "segments.json": TEXTS["segments.json"], "other.txt": "x" } } });
    case "self-kill":
      frame({ event: "accepted", pid: process.pid });
      return process.kill(process.pid, "SIGKILL");
    case "done-first-hold":
      // A done frame before any accepted frame (not allowed); then it holds: only a kill ends it early.
      frame({ event: "done", result: result() });
      await hold();
      return;
    case "not-json-hold":
      // After its accepted frame, a line that is no frame; then it holds: only a kill ends it early.
      frame({ event: "accepted", pid: process.pid });
      process.stdout.write("this is not a frame\n");
      await hold();
      return frame({ event: "done", result: result() });
    case "done-extra-hold":
      // A frame after its last frame (not allowed); then it holds: only a kill ends it early.
      frame({ event: "accepted", pid: process.pid });
      frame({ event: "done", result: result() });
      frame({ event: "progress", value: 1 });
      return await new Promise(() => {});
    case "failed-hang":
      // Its failed frame written, it never exits by itself (only a kill ends it).
      frame({ event: "accepted", pid: process.pid });
      frame({ event: "failed", error: { code: "TOOL_NOT_INSTALLED", message: "the model is not installed", tool: "speech-medium" } });
      return await new Promise(() => {});
    case "refused-hang":
      // Its refused frame written, it never exits by itself (only a kill ends it).
      frame({ event: "refused", error: { code: "INVALID_REQUEST", message: "the request is not valid" } });
      return await new Promise(() => {});
    case "done-overlong":
      // A whole done frame, then a line longer than the test's bound (1 024 bytes) without its end; then exit 0.
      frame({ event: "accepted", pid: process.pid });
      frame({ event: "done", result: result() });
      process.stdout.write("z".repeat(1_100));
      return;
    case "long-log":
      // One standard error line far longer than the test's bound (100 bytes); then a normal end.
      frame({ event: "accepted", pid: process.pid });
      writeSync(2, `${"y".repeat(1_000)}\n`);
      return frame({ event: "done", result: result() });
    case "chatty": {
      frame({ event: "accepted", pid: process.pid });
      // Blocking writes, as a Python library's: a pipe nobody reads blocks here once it is full (64 KiB).
      const line = `${"x".repeat(1023)}\n`;
      for (let i = 0; i < 1024; i++) writeSync(2, line);
      return frame({ event: "done", result: result() });
    }
    default:
      if (control) appendFileSync(join(control, "unknown-mode"), `${mode}\n`);
      return process.exit(4);
  }
}
