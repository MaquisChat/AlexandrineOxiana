// Creates services/media-worker/.venv and installs the worker with its test dependencies.
// Uses $PYTHON, else python3.13 / python3.12 / python3 (needs Python 3.12+).
// A run that fails or is interrupted removes the .venv it made itself, never one that was there before.
import { existsSync, lstatSync, rmSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const dir = "services/media-worker";
const win = process.platform === "win32";
const candidates = process.env.PYTHON ? [process.env.PYTHON] : win ? ["py -3.13", "py -3.12", "python"] : ["python3.13", "python3.12", "python3"];

function version(cmd) {
  const [exe, ...args] = cmd.split(" ");
  const r = spawnSync(exe, [...args, "-c", "import sys; print(f'{sys.version_info[0]}.{sys.version_info[1]}')"], { encoding: "utf8" });
  if (r.status !== 0) return null;
  const [maj, min] = r.stdout.trim().split(".").map(Number);
  return maj === 3 && min >= 12 ? { exe, args } : null;
}

const py = candidates.map(version).find(Boolean);
if (!py) {
  console.error(`No Python 3.12+ found (tried: ${candidates.join(", ")}). Set PYTHON to a Python 3.12+ interpreter.`);
  process.exit(1);
}
const venvDir = join(dir, ".venv");
// True only when this run makes the environment where nothing at all was before (FR-1240 (6)).
let made = false;
let signalled = null;
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => (signalled ??= sig));
// Leaves when a signal came or the step failed; first takes away what this run made. Says nothing.
const settle = async (status) => {
  // A signal sent to this process alone is held while a step runs: one turn of the event loop lets it be noted.
  await new Promise((done) => setImmediate(done));
  if (!signalled && status === 0) return;
  if (made) {
    try {
      rmSync(venvDir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // Nothing more can be done here.
    }
  }
  if (!signalled) process.exit(status ?? 1);
  // Die by the same signal, as a run without the handlers would.
  process.removeAllListeners(signalled);
  process.kill(process.pid, signalled);
  setInterval(() => {}, 1000);
  await new Promise(() => {});
};
const run = async (exe, args, opts = {}) => {
  console.log(`> ${[exe, ...args].join(" ")}`);
  const r = spawnSync(exe, args, { stdio: "inherit", cwd: dir, ...opts });
  await settle(r.status);
};
const venvPython = win ? join(".venv", "Scripts", "python.exe") : join(".venv", "bin", "python");
if (!existsSync(join(dir, venvPython))) {
  try {
    // lstat, not existsSync: a link that points nowhere was there before.
    made = lstatSync(venvDir, { throwIfNoEntry: false }) === undefined;
  } catch {
    made = false;
  }
  await run(py.exe, [...py.args, "-m", "venv", ".venv"]);
}
const vpy = join(process.cwd(), dir, venvPython);
// A venv made by other tools (e.g. `uv venv`) may have no pip.
const hasPip = spawnSync(vpy, ["-m", "pip", "--version"], { stdio: "ignore" }).status === 0;
await settle(0);
if (!hasPip) await run(vpy, ["-m", "ensurepip", "--upgrade"]);
await run(vpy, ["-m", "pip", "install", "--upgrade", "pip"]);
await run(vpy, ["-m", "pip", "install", "-e", ".[test]"]);
console.log(`Worker venv ready: ${join(dir, ".venv")}`);
