// FR-1240 (6): a set-up of the worker's Python environment that fails or is interrupted takes away the
// environment it made itself, and never one that was there before (scripts/setup-py.mjs).
// The real script runs in a temporary folder with a stand-in interpreter: no network, no real Python.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./setup-py.mjs", import.meta.url));
// The stand-in interpreter is a shell script, so the whole file is left out on Windows.
const opts = { skip: process.platform === "win32" };

// Prints nothing in the steps (their output is passed through by the script), notes each call, and ends each
// step with the code the test chose; a step told to wait says when it started and when it ended.
const STAND_IN = `#!/bin/sh
if [ "$1" = "-c" ]; then echo 3.13; exit 0; fi
echo "$*" >> "$FAKE_DIR/calls"
case "$*" in
  "-m venv .venv") mkdir -p .venv/bin 2>/dev/null && cp "$0" .venv/bin/python || exit 1; exit "\${FAKE_VENV_CODE:-0}";;
  "-m pip --version") code=0; wait="\${FAKE_CHECK_WAIT:-0}";;
  "-m pip install --upgrade pip") code="\${FAKE_UPGRADE_CODE:-0}"; wait="\${FAKE_UPGRADE_WAIT:-0}";;
  "-m pip install -e .[test]") code="\${FAKE_INSTALL_CODE:-0}"; wait="\${FAKE_INSTALL_WAIT:-0}";;
  *) exit 64;;
esac
if [ "$wait" != 0 ]; then : > "$FAKE_DIR/started"; sleep "$wait"; : > "$FAKE_DIR/ended"; fi
exit "$code"
`;

function arrange() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "ao-setup-py-"));
  const worker = join(root, "services", "media-worker");
  mkdirSync(worker, { recursive: true });
  // What lies beside the environment in the worker's folder is never the script's to take away.
  writeFileSync(join(worker, "pyproject.toml"), "[project]\n");
  const py = join(root, "fakepy");
  writeFileSync(py, STAND_IN);
  chmodSync(py, 0o755);
  const venv = join(worker, ".venv");
  const vpy = join(venv, "bin", "python");
  return {
    root,
    worker,
    py,
    venv,
    vpy,
    lines: { venv: `> ${py} -m venv .venv`, upgrade: `> ${vpy} -m pip install --upgrade pip`, install: `> ${vpy} -m pip install -e .[test]`, ready: `Worker venv ready: ${join("services", "media-worker", ".venv")}` },
    calls: () => (existsSync(join(root, "calls")) ? readFileSync(join(root, "calls"), "utf8").trim().split("\n") : []),
    /** A whole environment as an earlier run left it, with a file of someone's in it. */
    wholeEnvironment(at = venv) {
      mkdirSync(join(at, "bin"), { recursive: true });
      writeFileSync(join(at, "bin", "python"), STAND_IN);
      chmodSync(join(at, "bin", "python"), 0o755);
      writeFileSync(join(at, "keepsake"), "mine");
    },
    /** The environment this run made is gone, and only that: the worker's folder and what lies beside it stand. */
    onlyTheEnvironmentIsGone() {
      assert.equal(lstatSync(venv, { throwIfNoEntry: false }), undefined, ".venv is gone");
      assert.ok(lstatSync(worker, { throwIfNoEntry: false })?.isDirectory(), "the worker's folder is still there");
      assert.equal(readFileSync(join(worker, "pyproject.toml"), "utf8"), "[project]\n", "the file beside .venv is still there");
    },
    remove: () => rmSync(root, { recursive: true, force: true }),
  };
}

function start(a, env = {}, more = {}) {
  const { PYTHON: _unused, ...rest } = process.env;
  const child = spawn(process.execPath, [SCRIPT], { cwd: a.root, env: { ...rest, PYTHON: a.py, FAKE_DIR: a.root, ...env }, stdio: ["ignore", "pipe", "pipe"], ...more });
  let out = "";
  let err = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (err += d));
  const closed = new Promise((done, fail) => {
    child.on("error", fail);
    child.on("close", (code, signal) => done({ code, signal, out, err, outLines: out.split("\n").filter(Boolean) }));
  });
  return { child, closed };
}

async function until(what, file, ms = 20_000) {
  const end = Date.now() + ms;
  while (!existsSync(file)) {
    assert.ok(Date.now() < end, `${what} within ${ms} ms`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

test("a fresh folder whose install step fails: the step's exit code, today's lines, and the environment made by this run is gone", opts, async () => {
  const a = arrange();
  try {
    const r = await start(a, { FAKE_INSTALL_CODE: "7" }).closed;
    assert.equal(r.code, 7);
    assert.equal(r.signal, null);
    assert.equal(r.out, `${a.lines.venv}\n${a.lines.upgrade}\n${a.lines.install}\n`);
    assert.equal(r.err, "");
    assert.deepEqual(a.calls(), ["-m venv .venv", "-m pip --version", "-m pip install --upgrade pip", "-m pip install -e .[test]"]);
    a.onlyTheEnvironmentIsGone();
  } finally {
    a.remove();
  }
});

test("a fresh folder whose venv step fails after making the folder: exit 1 and the folder is gone", opts, async () => {
  const a = arrange();
  try {
    const r = await start(a, { FAKE_VENV_CODE: "1" }).closed;
    assert.equal(r.code, 1);
    assert.equal(r.out, `${a.lines.venv}\n`);
    assert.equal(r.err, "");
    assert.deepEqual(a.calls(), ["-m venv .venv"]);
    a.onlyTheEnvironmentIsGone();
  } finally {
    a.remove();
  }
});

test("a whole environment that was there before is kept when the install step fails", opts, async () => {
  const a = arrange();
  try {
    a.wholeEnvironment();
    const r = await start(a, { FAKE_INSTALL_CODE: "7" }).closed;
    assert.equal(r.code, 7);
    assert.equal(r.out, `${a.lines.upgrade}\n${a.lines.install}\n`);
    assert.equal(r.err, "");
    assert.ok(existsSync(a.vpy), "the interpreter is still there");
    assert.equal(readFileSync(join(a.venv, "keepsake"), "utf8"), "mine");
  } finally {
    a.remove();
  }
});

test("a folder .venv without an interpreter that was there before is kept, with what it holds, when the install step fails", opts, async () => {
  const a = arrange();
  try {
    mkdirSync(a.venv);
    writeFileSync(join(a.venv, "keepsake"), "mine");
    const r = await start(a, { FAKE_INSTALL_CODE: "7" }).closed;
    assert.equal(r.code, 7);
    assert.equal(r.out, `${a.lines.venv}\n${a.lines.upgrade}\n${a.lines.install}\n`);
    assert.ok(lstatSync(a.venv).isDirectory(), "the folder is still there");
    assert.equal(readFileSync(join(a.venv, "keepsake"), "utf8"), "mine");
  } finally {
    a.remove();
  }
});

test("a link .venv to an environment elsewhere: link and target are untouched when the install step fails", opts, async () => {
  const a = arrange();
  try {
    const elsewhere = join(a.root, "elsewhere");
    a.wholeEnvironment(elsewhere);
    symlinkSync(elsewhere, a.venv);
    const r = await start(a, { FAKE_INSTALL_CODE: "7" }).closed;
    assert.equal(r.code, 7);
    assert.equal(r.out, `${a.lines.upgrade}\n${a.lines.install}\n`);
    assert.ok(lstatSync(a.venv).isSymbolicLink(), "the link is still a link");
    assert.ok(existsSync(join(elsewhere, "bin", "python")), "the target's interpreter is still there");
    assert.equal(readFileSync(join(elsewhere, "keepsake"), "utf8"), "mine");
  } finally {
    a.remove();
  }
});

test("a link .venv that points nowhere is kept when the venv step fails through it", opts, async () => {
  const a = arrange();
  try {
    symlinkSync(join(a.root, "nowhere"), a.venv);
    const r = await start(a).closed;
    assert.equal(r.code, 1);
    assert.equal(r.out, `${a.lines.venv}\n`);
    assert.ok(lstatSync(a.venv).isSymbolicLink(), "the link is still there");
  } finally {
    a.remove();
  }
});

test("every step passes: exit 0, today's lines, and the environment stands", opts, async () => {
  const a = arrange();
  try {
    const r = await start(a).closed;
    assert.equal(r.code, 0);
    assert.equal(r.signal, null);
    assert.equal(r.out, `${a.lines.venv}\n${a.lines.upgrade}\n${a.lines.install}\n${a.lines.ready}\n`);
    assert.equal(r.err, "");
    assert.ok(existsSync(a.vpy), "the interpreter is there");
    // A second run goes into the environment that is there, as before.
    const again = await start(a).closed;
    assert.equal(again.code, 0);
    assert.equal(again.out, `${a.lines.upgrade}\n${a.lines.install}\n${a.lines.ready}\n`);
    assert.ok(existsSync(a.vpy));
  } finally {
    a.remove();
  }
});

test("SIGTERM to the script alone while a step runs: it ends by SIGTERM when that step ends, starts no later step, and its environment is gone", opts, async () => {
  const a = arrange();
  const s = start(a, { FAKE_UPGRADE_WAIT: "2" });
  try {
    await until("the step starts", join(a.root, "started"));
    s.child.kill("SIGTERM");
    const r = await s.closed;
    // On the old script the step runs on as an orphan; let it end before the folder is removed.
    await until("the step ends", join(a.root, "ended"));
    assert.equal(r.signal, "SIGTERM");
    assert.equal(r.code, null);
    assert.equal(r.out, `${a.lines.venv}\n${a.lines.upgrade}\n`, "no line of a later step, no ready line");
    assert.equal(r.err, "");
    assert.deepEqual(a.calls(), ["-m venv .venv", "-m pip --version", "-m pip install --upgrade pip"]);
    a.onlyTheEnvironmentIsGone();
  } finally {
    s.child.kill("SIGKILL");
    await s.closed;
    a.remove();
  }
});

test("SIGINT to the whole group while a step waits: the script ends by SIGINT at once and its environment is gone", opts, async () => {
  const a = arrange();
  const s = start(a, { FAKE_INSTALL_WAIT: "60" }, { detached: true });
  try {
    await until("the step starts", join(a.root, "started"));
    const at = Date.now();
    process.kill(-s.child.pid, "SIGINT");
    const r = await s.closed;
    assert.equal(r.signal, "SIGINT");
    assert.equal(r.code, null);
    assert.ok(Date.now() - at < 20_000, "well before the step's own end");
    assert.ok(!existsSync(join(a.root, "ended")), "the step was stopped, not waited for");
    assert.equal(r.out, `${a.lines.venv}\n${a.lines.upgrade}\n${a.lines.install}\n`);
    assert.equal(r.err, "");
    a.onlyTheEnvironmentIsGone();
  } finally {
    try {
      process.kill(-s.child.pid, "SIGKILL");
    } catch {
      // The group is gone already.
    }
    await s.closed;
    a.remove();
  }
});

test("SIGTERM to the script alone with an environment that was there before: it ends by SIGTERM and the environment is kept", opts, async () => {
  const a = arrange();
  a.wholeEnvironment();
  const s = start(a, { FAKE_UPGRADE_WAIT: "2" });
  try {
    await until("the step starts", join(a.root, "started"));
    s.child.kill("SIGTERM");
    const r = await s.closed;
    await until("the step ends", join(a.root, "ended"));
    assert.equal(r.signal, "SIGTERM");
    assert.equal(r.out, `${a.lines.upgrade}\n`);
    assert.ok(existsSync(a.vpy), "the interpreter is still there");
    assert.equal(readFileSync(join(a.venv, "keepsake"), "utf8"), "mine");
  } finally {
    s.child.kill("SIGKILL");
    await s.closed;
    a.remove();
  }
});

test("SIGHUP to the script alone while a step runs: it ends by SIGHUP when that step ends, starts no later step, and its environment is gone", opts, async () => {
  const a = arrange();
  const s = start(a, { FAKE_UPGRADE_WAIT: "2" });
  try {
    await until("the step starts", join(a.root, "started"));
    s.child.kill("SIGHUP");
    const r = await s.closed;
    // Without a handler the step runs on as an orphan; let it end before the folder is removed.
    await until("the step ends", join(a.root, "ended"));
    assert.equal(r.signal, "SIGHUP");
    assert.equal(r.code, null);
    assert.equal(r.out, `${a.lines.venv}\n${a.lines.upgrade}\n`, "no line of a later step, no ready line");
    assert.equal(r.err, "");
    assert.deepEqual(a.calls(), ["-m venv .venv", "-m pip --version", "-m pip install --upgrade pip"]);
    a.onlyTheEnvironmentIsGone();
  } finally {
    s.child.kill("SIGKILL");
    await s.closed;
    a.remove();
  }
});

test("SIGTERM to the script alone during the silent pip check: it ends by SIGTERM when the check ends, starts no step after it, and its environment is gone", opts, async () => {
  const a = arrange();
  const s = start(a, { FAKE_CHECK_WAIT: "2" });
  try {
    await until("the check starts", join(a.root, "started"));
    s.child.kill("SIGTERM");
    const r = await s.closed;
    await until("the check ends", join(a.root, "ended"));
    assert.equal(r.signal, "SIGTERM");
    assert.equal(r.code, null);
    assert.equal(r.out, `${a.lines.venv}\n`, "no line of a later step, no ready line");
    assert.equal(r.err, "");
    assert.deepEqual(a.calls(), ["-m venv .venv", "-m pip --version"]);
    a.onlyTheEnvironmentIsGone();
  } finally {
    s.child.kill("SIGKILL");
    await s.closed;
    a.remove();
  }
});
