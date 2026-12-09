"""FR-872: the voice filter's library (onnxruntime) reports usage to an outside host unless ORT_DISABLE_TELEMETRY is
set before its first import. The worker forces the variable to "1" at the top of ao_worker/__init__.py and of
packaging/entry.py; these tests prove that nothing of the library's reporting happens.

Every child process here gets FRESH, EMPTY folders for HOME, XDG_CACHE_HOME and TMPDIR, every proxy variable pointed
at a listener this test opens on 127.0.0.1, and NO_PROXY empty. "The files" are any file named `deviceid`,
`onnxruntime.db` or `.ses`, or any folder named `Microsoft` or `.onnxruntime`, anywhere under those three folders.
A child without the switch (the control, U3) ends itself, through a watchdog started before its import, at most 3 s
after its start, long before the library's first sending attempt (about 9 s after the import).
"""
from __future__ import annotations

import ast
import importlib.util
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.request
from importlib import metadata
from pathlib import Path

import pytest

WORKER = Path(__file__).resolve().parents[1]
PACKAGING = WORKER / "packaging"
ENTRY = PACKAGING / "entry.py"
INIT = WORKER / "ao_worker" / "__init__.py"
FAKE_SPEECH = WORKER.parents[1] / "packages" / "library" / "tests" / "fixtures" / "fake-speech"
VAR = "ORT_DISABLE_TELEMETRY"
# FR-875/FR-876: the worker forces these three the same way as VAR (the speech library's hub stays offline and sends no
# usage requests; the video downloader's helper program checks for no update).
SWITCHES = (VAR, "HF_HUB_OFFLINE", "HF_HUB_DISABLE_TELEMETRY", "DENO_NO_UPDATE_CHECK")
# Each switch in another spelling, holding the opposite value.
OTHER_SPELLINGS = {"ort_disable_telemetry": "0", "hf_hub_offline": "0", "Hf_Hub_Disable_Telemetry": "0",
                   "Deno_No_Update_Check": "0"}
FILE_NAMES = {"deviceid", "onnxruntime.db", ".ses"}
DIR_NAMES = {"Microsoft", ".onnxruntime"}
PROXY_VARS = ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy")
CONTROL_MESSAGE = ("onnxruntime no longer writes its telemetry files without the switch: read the new version's "
                   "Privacy.md and check FR-872's tests again.")
VERSION_MESSAGE = ("onnxruntime's version changed: read its Privacy.md, run tests/test_no_telemetry.py and the smoke "
                   "test's telemetry checks on a Mac build, then update this number.")
PINNED = "1.32.0"
# The files of the tiny speech model's install (ao_worker/toolpins.py, MODEL_PINS["tiny"]), written by hand so that this
# process does not import ao_worker (which would set the switches here). Should that list grow, the U2 jobs fail with
# MODEL_UNAVAILABLE.
TINY_FILES = ("config.json", "model.bin", "tokenizer.json", "vocabulary.txt")

# The voice filter built the way ao_worker/transcribe.py builds it (speech_regions -> get_speech_timestamps ->
# get_vad_model -> onnxruntime.InferenceSession), on one second of silence.
BUILD_VAD = """
import numpy as np
from ao_worker import transcribe
transcribe.speech_regions(np.zeros(16000, dtype=np.float32))
"""


class Listener:
    """A TCP listener on 127.0.0.1 that every proxy variable of a child points at: it records each connection it
    accepts (and the first bytes sent), answers nothing and closes it."""

    def __init__(self) -> None:
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.sock.bind(("127.0.0.1", 0))
        self.sock.listen(16)
        self.sock.settimeout(0.2)
        self.url = f"http://127.0.0.1:{self.sock.getsockname()[1]}"
        self.accepted: list[str] = []
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._serve, daemon=True)
        self._thread.start()

    def _serve(self) -> None:
        while not self._stop.is_set():
            try:
                conn, _ = self.sock.accept()
            except TimeoutError:
                continue
            except OSError:
                return
            conn.settimeout(1)
            try:
                first = conn.recv(200)
            except OSError:
                first = b""
            self.accepted.append(first.decode("latin-1").split("\r\n", 1)[0] or "(connection, no bytes)")
            conn.close()

    def close(self) -> None:
        self._stop.set()
        self._thread.join(2)
        self.sock.close()


@pytest.fixture
def listener():
    li = Listener()
    yield li
    li.close()


class Fresh:
    """Fresh, empty HOME, XDG_CACHE_HOME and TMPDIR for one child."""

    def __init__(self, base: Path) -> None:
        self.home, self.cache, self.tmp = base / "home", base / "cache", base / "tmp"
        for d in (self.home, self.cache, self.tmp):
            d.mkdir(parents=True)

    def env(self, proxy: str, ort: str | None, **extra: str) -> dict:
        env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "LANG": "C.UTF-8", "HOME": str(self.home),
               "XDG_CACHE_HOME": str(self.cache), "TMPDIR": str(self.tmp), "PYTHONDONTWRITEBYTECODE": "1",
               "NO_PROXY": "", "no_proxy": ""}
        for k in PROXY_VARS:
            env[k] = proxy
        if ort is not None:
            env[VAR] = ort
        env.update(extra)
        return env

    def files(self) -> list[str]:
        out = []
        for d in (self.home, self.cache, self.tmp):
            for p in d.rglob("*"):
                if (p.is_dir() and p.name in DIR_NAMES) or (not p.is_dir() and p.name in FILE_NAMES):
                    out.append(str(p.relative_to(d.parent)))
        return sorted(out)


def _run(argv: list[str], env: dict, timeout: float = 120, **kw) -> subprocess.CompletedProcess:
    return subprocess.run(argv, cwd=WORKER, env=env, capture_output=True, text=True, timeout=timeout, **kw)


# ---------- U1: `import ao_worker` switches it off, whatever the starting environment says ----------

U1_CHILD = f"""
import os, sys, time
import ao_worker
import onnxruntime
{BUILD_VAD}
print("VAR=" + repr(os.environ.get({VAR!r})), flush=True)
time.sleep(1)
"""


@pytest.mark.parametrize("start", [None, "0", "false"], ids=["absent", "zero", "false"])
def test_u1_importing_ao_worker_switches_the_reporting_off(tmp_path, listener, start):
    fresh = Fresh(tmp_path)
    r = _run([sys.executable, "-c", U1_CHILD], fresh.env(listener.url, start))
    assert r.returncode == 0, r.stderr[-2000:]
    assert fresh.files() == [], f"onnxruntime wrote its telemetry files (starting value {start!r})"
    assert "VAR='1'" in r.stdout, f"inside the child the variable is not '1': {r.stdout.strip()}"
    assert listener.accepted == []


# ---------- U7 (FR-875/FR-876): all four switches, through the package, the program's entry and the one-job helper ----
# These children load none of the libraries: they only report what the worker's first lines left in the environment.

U7_REPORT = f"""
import json, os
print("SWITCHES=" + json.dumps(sorted((k, v) for k, v in os.environ.items() if k.upper() in {SWITCHES!r})), flush=True)
"""
U7_CHILDREN = {
    "import ao_worker": "import ao_worker\n",
    "import ao_worker.one_job": "import ao_worker.one_job\n",
    # The program's own first lines (its main() is not run: run_name is not "__main__").
    "packaging/entry.py": f"import runpy\nrunpy.run_path({str(ENTRY)!r}, run_name='fr875')\n",
}


def _u7_start(start: str) -> dict:
    if start == "absent":
        return {}
    if start == "zero":
        return {k: "0" for k in SWITCHES}
    return {**{k: "0" for k in SWITCHES}, **OTHER_SPELLINGS}  # "other spellings": every spelling says "0"


@pytest.mark.parametrize("child", list(U7_CHILDREN))
@pytest.mark.parametrize("start", ["absent", "zero", "other spellings"])
def test_u7_every_switch_is_one_and_in_one_spelling_only(tmp_path, listener, child, start):
    fresh = Fresh(tmp_path)
    env = fresh.env(listener.url, None)
    for k in SWITCHES:
        env.pop(k, None)
    env.update(_u7_start(start))
    r = _run([sys.executable, "-c", U7_CHILDREN[child] + U7_REPORT], env)
    assert r.returncode == 0, r.stderr[-2000:]
    line = next((l for l in r.stdout.splitlines() if l.startswith("SWITCHES=")), None)
    assert line is not None, r.stdout
    assert json.loads(line[len("SWITCHES="):]) == sorted([k, "1"] for k in SWITCHES), \
        f"after {child} (starting environment: {start}) the switches are {line}"
    assert listener.accepted == []


# ---------- U8 (FR-875): the hub's offline switch does what its name says with the installed library ----------
# The child ALWAYS gets HF_HUB_OFFLINE=1 in its starting environment and sets it again after `import ao_worker`, before
# it imports the hub library: the call below is never made without it. HF_HUB_DISABLE_TELEMETRY comes from
# `import ao_worker`, and the test checks that the worker left HF_HUB_OFFLINE at "1". Without the switch (thought,
# never run) the call would ask huggingface.co, through the proxy variables, for the file: the listener would record a
# request.

U8_CHILD = """
import json, os, sys
import ao_worker
print("WORKER_SET=" + repr(os.environ.get("HF_HUB_OFFLINE")), flush=True)
# Whatever the worker did (a fault in it is U7's to find): the call below never runs without the switch.
os.environ["HF_HUB_OFFLINE"] = "1"
import huggingface_hub
from huggingface_hub import constants
print("CONSTANTS=" + json.dumps({"offline": constants.HF_HUB_OFFLINE, "telemetry_off": constants.HF_HUB_DISABLE_TELEMETRY}),
      flush=True)
try:
    huggingface_hub.hf_hub_download("openai/whisper-tiny", "tokenizer.json", cache_dir=sys.argv[1])
    print("RESULT=downloaded", flush=True)
except Exception as e:
    # The library's offline refusal: a LocalEntryNotFoundError raised from OfflineModeIsEnabled.
    print("RESULT=" + type(e).__name__ + "<-" + type(e.__cause__).__name__, flush=True)
"""


def test_u8_the_hub_refuses_a_download_and_asks_nothing(tmp_path, listener):
    fresh = Fresh(tmp_path / "f")
    empty = tmp_path / "empty-cache"
    empty.mkdir()
    env = fresh.env(listener.url, None, HF_HUB_OFFLINE="1", HF_HOME=str(fresh.cache / "hf"))
    r = _run([sys.executable, "-c", U8_CHILD, str(empty)], env)
    assert r.returncode == 0, r.stderr[-2000:]
    out = dict(l.split("=", 1) for l in r.stdout.splitlines() if l.startswith(("WORKER_SET=", "CONSTANTS=", "RESULT=")))
    assert out.get("WORKER_SET") == "'1'", out
    assert json.loads(out["CONSTANTS"]) == {"offline": True, "telemetry_off": True}, out
    assert out["RESULT"] == "LocalEntryNotFoundError<-OfflineModeIsEnabled", out["RESULT"]
    assert listener.accepted == [], f"the hub library connected to the proxy: {listener.accepted}"
    assert not any(p.is_file() for p in empty.rglob("*")), "a file was written into the cache folder"


# ---------- U2: through the program's entry (--self-check) and through `python -m ao_worker.one_job` ----------


@pytest.mark.parametrize("start", [None, "0"], ids=["absent", "zero"])
def test_u2_self_check_of_the_program_writes_no_file(tmp_path, listener, start):
    fresh = Fresh(tmp_path)
    r = _run([sys.executable, str(ENTRY), "--self-check"], fresh.env(listener.url, start))
    out = json.loads(r.stdout)
    # Not empty: the self-check did import onnxruntime and build the voice-filter model.
    assert out["versions"].get("onnxruntime") and out["versions"].get("silero-vad") == "loaded", out
    assert fresh.files() == [], f"onnxruntime wrote its telemetry files (starting value {start!r})"
    assert listener.accepted == []


# The fake speech model the one-job tests use, with the REAL voice filter beside it: the fake's own vad.py says
# "everything is speech" without onnxruntime, so here faster_whisper/vad.py is the installed package's own file, plus
# a mark that its model was built.
VAD_MARK = """

_built_by_the_real_get_vad_model = get_vad_model


def get_vad_model():  # FR-872 test: the real Silero model, built through onnxruntime; leaves a mark
    model = _built_by_the_real_get_vad_model()
    with open(os.environ["FR872_VAD_MARK"], "w") as f:
        f.write(type(model.session).__module__)
    return model
"""


def _fake_speech_with_real_vad(dest: Path) -> Path:
    real = Path(importlib.util.find_spec("faster_whisper").origin).parent
    pkg = dest / "faster_whisper"
    pkg.mkdir(parents=True)
    for name in ("__init__.py", "tokenizer.py", "utils.py"):
        shutil.copyfile(FAKE_SPEECH / "faster_whisper" / name, pkg / name)
    with open(pkg / "utils.py", "a", encoding="utf-8") as f:
        f.write(f"\n\ndef get_assets_path():\n    return {str(real / 'assets')!r}\n")
    (pkg / "vad.py").write_text((real / "vad.py").read_text(encoding="utf-8") + VAD_MARK, encoding="utf-8")
    return dest


def test_u2_one_job_with_the_real_voice_filter_writes_no_file(tmp_path, listener):
    fresh = Fresh(tmp_path / "f")
    fake = _fake_speech_with_real_vad(tmp_path / "fake")
    models = tmp_path / "models"
    snap = models / "models--Systran--faster-whisper-tiny" / "snapshots" / "rev1"
    snap.mkdir(parents=True)
    for f in TINY_FILES:  # every file the install writes (FR-875: the job checks them all)
        (snap / f).write_bytes(b"fake")
    (models / "models--Systran--faster-whisper-tiny" / "refs").mkdir()
    (models / "models--Systran--faster-whisper-tiny" / "refs" / "main").write_text("rev1")
    src = tmp_path / "job" / "in.wav"
    src.parent.mkdir()
    src.write_bytes(b"RIFF fake")
    mark = tmp_path / "vad-mark"
    env = fresh.env(listener.url, None, PYTHONPATH=str(fake), AO_MODELS_DIR=str(models), FR872_VAD_MARK=str(mark))
    request = {"type": "audio.transcribe", "input": str(src), "output": str(tmp_path / "job" / "out"),
               "params": {"model": "tiny", "returnText": True}, "parent": os.getpid()}
    p = subprocess.Popen([sys.executable, "-m", "ao_worker.one_job"], cwd=WORKER, env=env, stdin=subprocess.PIPE,
                         stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        p.stdin.write((json.dumps(request) + "\n").encode())
        p.stdin.flush()
        out, err = [], []
        t = threading.Thread(target=lambda: err.append(p.stderr.read()), daemon=True)
        t.start()
        for raw in p.stdout:  # standard input stays open (the life line) until the last frame
            out.append(json.loads(raw))
            if out[-1].get("event") in ("done", "failed", "refused"):
                break
        p.stdin.close()
        rc = p.wait(60)
        t.join(5)
    finally:
        if p.poll() is None:
            p.kill()
            p.wait()
    assert rc == 0 and out and out[-1]["event"] == "done", (out, (err or [b""])[0][-2000:])
    assert mark.read_text().startswith("onnxruntime"), "the real voice filter was not built: this test would be empty"
    assert fresh.files() == [], "onnxruntime wrote its telemetry files in the one-job helper"
    assert listener.accepted == []


def test_u2_long_lived_worker_with_the_real_voice_filter_writes_no_file(tmp_path, listener):
    # `python -m ao_worker`, as the app starts it (token on stdin, port 0), with fresh folders: one transcription with
    # the fake speech model and the real voice filter, then no file of the library and the worker still alive.
    fresh = Fresh(tmp_path / "f")
    fake = _fake_speech_with_real_vad(tmp_path / "fake")
    models = tmp_path / "models"
    snap = models / "models--Systran--faster-whisper-tiny" / "snapshots" / "rev1"
    snap.mkdir(parents=True)
    for f in TINY_FILES:  # every file the install writes (FR-875: the job checks them all)
        (snap / f).write_bytes(b"fake")
    (models / "models--Systran--faster-whisper-tiny" / "refs").mkdir()
    (models / "models--Systran--faster-whisper-tiny" / "refs" / "main").write_text("rev1")
    src = tmp_path / "job" / "in.wav"
    src.parent.mkdir()
    src.write_bytes(b"RIFF fake")
    mark = tmp_path / "vad-mark"
    token = "0123456789abcdef" * 4
    env = fresh.env(listener.url, None, PYTHONPATH=str(fake), AO_MODELS_DIR=str(models), FR872_VAD_MARK=str(mark),
                    AO_WORKER_PORT="0", PYTHONUNBUFFERED="1")
    direct = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def call(method: str, url: str, body: dict | None = None) -> dict:
        req = urllib.request.Request(url, data=None if body is None else json.dumps(body).encode(), method=method)
        req.add_header("Content-Type", "application/json")
        req.add_header("Authorization", f"Bearer {token}")
        with direct.open(req, timeout=30) as r:
            return json.loads(r.read() or b"null")

    p = subprocess.Popen([sys.executable, "-m", "ao_worker"], cwd=WORKER, env=env, stdin=subprocess.PIPE,
                         stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    try:
        p.stdin.write(token + "\n")
        p.stdin.flush()
        ready = p.stdout.readline()
        assert ready.startswith("AO_WORKER_READY port="), (ready, p.stderr.read()[-2000:] if p.poll() is not None else "")
        base = f"http://127.0.0.1:{int(ready.strip().split('=', 1)[1])}"
        job = call("POST", f"{base}/jobs", {"type": "audio.transcribe", "input": str(src),
                                            "output": str(tmp_path / "job" / "out"), "params": {"model": "tiny"}})
        deadline = time.monotonic() + 120
        while (state := call("GET", f"{base}/jobs/{job['id']}"))["status"] not in ("done", "failed", "cancelled"):
            assert time.monotonic() < deadline, state
            time.sleep(0.1)
        assert state["status"] == "done", state
        assert mark.read_text().startswith("onnxruntime"), "the real voice filter was not built: this test would be empty"
        assert fresh.files() == [], "onnxruntime wrote its telemetry files in the long-lived worker"
        assert p.poll() is None, "the worker ended"
        assert listener.accepted == []
    finally:
        if p.poll() is None:
            p.kill()
        p.wait(10)


# ---------- U3: the control: without the switch the library DOES write its files ----------

# The control's child bounds its OWN life: a watchdog started before the import (a real-time alarm, delivered by the
# kernel even while the interpreter is busy, and a timer as a second line) ends it at most U3_BOUND_S after its start,
# whatever happens to the test. The test waits at most U3_LINE_WAIT_S for its line and measures from its start.
U3_BOUND_S = 3
U3_LINE_WAIT_S = 5
U3_WATCHDOG = f"""
import os, signal, threading
if hasattr(signal, "setitimer"):
    signal.signal(signal.SIGALRM, signal.SIG_DFL)  # a parent's ignored or blocked SIGALRM is inherited through exec
    signal.pthread_sigmask(signal.SIG_UNBLOCK, {{signal.SIGALRM}})
    signal.setitimer(signal.ITIMER_REAL, {U3_BOUND_S - 0.5})
_watchdog = threading.Timer({U3_BOUND_S - 0.4}, os._exit, (3,))
_watchdog.daemon = True
_watchdog.start()
"""
U3_BODY = """
import time
import onnxruntime
print("imported", flush=True)
time.sleep(60)
"""


def _bounded_child(body: str, env: dict, cwd: Path) -> tuple[str, float]:
    """Starts U3_WATCHDOG + `body`; returns its first line (or "" when none came within U3_LINE_WAIT_S) and how long
    it lived from its start. It is killed 1 s after its line, or at once when the line does not come in time."""
    t0 = time.monotonic()
    p = subprocess.Popen([sys.executable, "-c", U3_WATCHDOG + body], cwd=cwd, env=env, stdout=subprocess.PIPE,
                         stderr=subprocess.DEVNULL, text=True)
    lines: list[str] = []
    try:
        reader = threading.Thread(target=lambda: lines.append(p.stdout.readline()), daemon=True)
        reader.start()
        reader.join(U3_LINE_WAIT_S)
        if lines and lines[0].strip():
            time.sleep(max(0.0, min(1.0, t0 + U3_BOUND_S - 0.6 - time.monotonic())))  # within the bound
        p.kill()
        p.wait(5)
    finally:
        if p.poll() is None:
            p.kill()
            p.wait()
    return (lines[0].strip() if lines else ""), time.monotonic() - t0


U3_WARM_UP = """
import signal
if hasattr(signal, "setitimer"):
    signal.signal(signal.SIGALRM, signal.SIG_DFL)
    signal.pthread_sigmask(signal.SIG_UNBLOCK, {signal.SIGALRM})
    signal.setitimer(signal.ITIMER_REAL, 8)
import onnxruntime
"""


def test_u3_control_onnxruntime_alone_writes_its_files(tmp_path, listener):
    # First a load WITH the switch, in folders of its own and bounded (as the smoke test's control does), so that a
    # cold disk does not count against the control's bound.
    warm = Fresh(tmp_path / "warm")
    _run([sys.executable, "-c", U3_WARM_UP], warm.env(listener.url, "1"), timeout=30)
    fresh = Fresh(tmp_path)
    env = fresh.env(listener.url, None)
    assert VAR not in env
    line, lived = _bounded_child(U3_BODY, env, tmp_path)
    assert line == "imported", f"the control did not load onnxruntime within {U3_LINE_WAIT_S} s (line {line!r})"
    assert lived <= U3_BOUND_S, f"the control lived {lived:.1f} s from its start (bound {U3_BOUND_S} s)"
    assert listener.accepted == []
    files = fresh.files()
    assert any(f.endswith("deviceid") for f in files) and any(f.endswith(".ses") for f in files), \
        f"{CONTROL_MESSAGE} (found: {files})"


@pytest.mark.parametrize("late", [False, True], ids=["never-killed", "line-too-late"])
def test_u3_control_child_ends_itself_within_the_bound(tmp_path, late):
    # Stand-ins that load nothing: one that its parent never kills, one whose line would come after the bound.
    body = "import time\n" + ("time.sleep(4)\nprint('imported', flush=True)\n" if late else "") + "time.sleep(60)\n"
    t0 = time.monotonic()
    if late:
        line, lived = _bounded_child(body, {"PATH": os.environ.get("PATH", "/usr/bin:/bin")}, tmp_path)
        assert line == "" and lived <= U3_BOUND_S, (line, lived)
        return
    p = subprocess.Popen([sys.executable, "-c", U3_WATCHDOG + body], cwd=tmp_path, stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL)
    try:
        p.wait(10)
    finally:
        if p.poll() is None:
            p.kill()
            p.wait()
    assert time.monotonic() - t0 <= U3_BOUND_S, f"the control's child lived {time.monotonic() - t0:.1f} s"


# ---------- U4: the network itself: nothing for 20 s after the voice filter was built ----------

U4_CHILD = f"""
import os, time
import ao_worker
import onnxruntime
{BUILD_VAD}
print("built", flush=True)
time.sleep(20)
"""


def test_u4_no_connection_in_the_20_seconds_after_the_voice_filter_is_built(tmp_path, listener):
    fresh = Fresh(tmp_path)
    p = subprocess.Popen([sys.executable, "-c", U4_CHILD], cwd=WORKER, env=fresh.env(listener.url, None),
                         stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    try:
        line = p.stdout.readline()
        built = time.monotonic()
        assert line.strip() == "built", p.stderr.read()[-2000:] if p.poll() is not None else line
        rc = p.wait(60)
        lived = time.monotonic() - built
    finally:
        if p.poll() is None:
            p.kill()
            p.wait()
    assert rc == 0 and lived >= 19.5, (rc, lived)
    assert listener.accepted == [], f"the child connected to the proxy: {listener.accepted}"
    assert fresh.files() == []


# ---------- U5: the order and form of the switch in both files ----------


def _is_switch(node: ast.stmt, var: str = VAR) -> bool:
    if not isinstance(node, ast.Assign) or len(node.targets) != 1:
        return False
    t = node.targets[0]
    return (isinstance(t, ast.Subscript) and ast.unparse(t.value) == "os.environ"
            and isinstance(t.slice, ast.Constant) and t.slice.value == var)


def _first_other_import(body: list[ast.stmt]) -> int:
    for i, node in enumerate(body):
        if isinstance(node, ast.Import) and any(a.name not in ("os", "sys") for a in node.names):
            return i
        if isinstance(node, ast.ImportFrom) and node.module not in ("__future__", "os", "sys"):
            return i
    return len(body)


@pytest.mark.parametrize("var", SWITCHES)
@pytest.mark.parametrize("path", [INIT, ENTRY], ids=["ao_worker/__init__.py", "packaging/entry.py"])
def test_u5_the_switch_comes_before_every_other_import(path, var):
    """Reads the top-level statements only: an import nested in a top-level `if` or `try`, or an `importlib` call,
    before the switch is not seen here. The behaviour tests (U1, U2, U7) catch that: such an import of onnxruntime
    writes the library's files."""
    body = ast.parse(path.read_text(encoding="utf-8")).body
    at = [i for i, node in enumerate(body) if _is_switch(node, var)]
    assert at, f"{path.name}: no top-level `os.environ[{var!r}] = ...`"
    first = _first_other_import(body)
    assert at[0] < first, (f"{path.name}: the switch (statement {at[0]}) must come before the first import other "
                           f"than os, sys and __future__ (statement {first}: {ast.unparse(body[first])[:80]})")


@pytest.mark.parametrize("var", SWITCHES)
@pytest.mark.parametrize("path", [INIT, ENTRY], ids=["ao_worker/__init__.py", "packaging/entry.py"])
def test_u5_the_switch_is_an_assignment_of_one(path, var):
    text = path.read_text(encoding="utf-8")
    tree = ast.parse(text)
    switches = [node for node in tree.body if _is_switch(node, var)]
    assert len(switches) == 1, f"{path.name}: one top-level switch {var} expected, found {len(switches)}"
    value = switches[0].value
    assert isinstance(value, ast.Constant) and value.value == "1", \
        f"{path.name}: the switch {var} must assign the string '1', not {ast.unparse(value)}"
    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "setdefault":
            assert var not in ast.unparse(node), f"{path.name}: setdefault would keep a value from outside"
        if isinstance(node, (ast.Assign, ast.AugAssign, ast.Delete)) and node not in switches and var in ast.unparse(node):
            raise AssertionError(f"{path.name}: the variable is changed again: {ast.unparse(node)[:80]}")


# ---------- U6: a tripwire on the version ----------


def test_u6_onnxruntime_version_is_the_one_checked():
    pins = (PACKAGING / "constraints-macos-arm64.txt").read_text(encoding="utf-8")
    m = re.search(r"^onnxruntime==(\S+)", pins, re.MULTILINE)
    assert m and m.group(1) == PINNED, VERSION_MESSAGE
    assert metadata.version("onnxruntime") == PINNED, VERSION_MESSAGE


# ---------- the smoke test's control (packaging/smoke_test.py, `--telemetry-control`), with stand-in children ----------
# None of these children loads onnxruntime: each stands in for the control's child, and the real home, its caches and
# the temp folders are stand-ins under tmp_path.


def _smoke_module():
    spec = importlib.util.spec_from_file_location("fr872_smoke_test", PACKAGING / "smoke_test.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def smoke(tmp_path, monkeypatch):
    st = _smoke_module()
    rh = tmp_path / "realhome"
    realtmp = tmp_path / "realtmp"
    for d in (rh, realtmp):
        d.mkdir()
    dev = Path("Microsoft") / "DeveloperTools" / ".onnxruntime"
    monkeypatch.setattr(st, "real_home", lambda: rh)
    monkeypatch.setattr(st, "real_places", lambda: [rh / "Library" / "Caches" / dev, rh / ".cache" / dev,
                                                    rh / "Library" / "Application Support" / dev, realtmp / ".ses"])
    monkeypatch.setattr(st, "control_roots", lambda: [rh / "Library" / "Caches", rh / "Library" / "Application Support",
                                                      rh / ".cache", realtmp])
    return st, rh, realtmp


STAND_IN_TAIL = "print('imported', flush=True)\nimport time\ntime.sleep(60)\n"


def _writes(*paths: Path) -> str:
    """A stand-in body that writes `paths` (making their folders), then prints its line and waits."""
    lines = ["import os"]
    for p in paths:
        lines += [f"os.makedirs({str(p.parent)!r}, exist_ok=True)", f"open({str(p)!r}, 'w').write('x')"]
    return "\n".join(lines) + "\n" + STAND_IN_TAIL


def _control_res(st, body: str, first=None):
    st.CONTROL_BODY = body
    info = st.telemetry_control(st.real_listing() if first is None else first)
    res = st.Results(set())
    st.control_checks(res, info)
    return info, res


def _control(st, body: str, first=None) -> tuple[dict, list[str]]:
    info, res = _control_res(st, body, first)
    return info, res.failed


def test_smoke_control_child_starts_its_watchdog_before_it_loads_the_library():
    st = _smoke_module()
    child = st.control_child()
    assert "import onnxruntime" in child
    assert child.index("setitimer") < child.index("import onnxruntime")
    assert child.index("os._exit") < child.index("import onnxruntime")


@pytest.mark.parametrize("body", [STAND_IN_TAIL, "import re\nre.match(r'(a*)*b', 'a' * 64)\n" + STAND_IN_TAIL],
                         ids=["sleeping", "holding-the-interpreter-lock"])
def test_smoke_control_child_is_gone_by_itself_within_the_bound(body):
    st = _smoke_module()
    st.CONTROL_BODY = body
    t0 = time.monotonic()
    p = subprocess.Popen([sys.executable, "-I", "-c", st.control_child()], stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL)
    try:
        p.wait(10)  # nobody kills it
    finally:
        if p.poll() is None:
            p.kill()
            p.wait()
    assert time.monotonic() - t0 <= st.CONTROL_KILL_S, f"the control's child lived {time.monotonic() - t0:.1f} s"


HOLDS_THE_LOCK = "import re\nre.match(r'(a*)*b', 'a' * 64)\n"  # never ends, and never lets the interpreter lock go


def _alarm_ignored() -> None:
    signal.signal(signal.SIGALRM, signal.SIG_IGN)


def _alarm_blocked() -> None:
    signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGALRM})


@pytest.mark.skipif(not hasattr(signal, "setitimer"), reason="no real-time alarm on this system")
@pytest.mark.parametrize("parent", [_alarm_ignored, _alarm_blocked], ids=["alarm-ignored", "alarm-blocked"])
@pytest.mark.parametrize("watchdog", ["control", "warm-up", "u3"])
def test_watchdog_alarm_cannot_be_switched_off_by_the_parent(watchdog, parent):
    # Ruling G: an ignored or blocked SIGALRM is inherited through exec; each watchdog sets it back before its alarm.
    st = _smoke_module()
    source, bound = {"control": (st.CONTROL_WATCHDOG, st.CONTROL_KILL_S),
                     "warm-up": (st.CONTROL_WARM_UP_WATCHDOG, st.CONTROL_WARM_UP_S),
                     "u3": (U3_WATCHDOG, U3_BOUND_S)}[watchdog]
    t0 = time.monotonic()
    p = subprocess.Popen([sys.executable, "-I", "-c", source + HOLDS_THE_LOCK], stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL, preexec_fn=parent)
    try:
        p.wait(bound + 10)  # nobody kills it before
    except subprocess.TimeoutExpired:
        pass
    finally:
        if p.poll() is None:
            p.kill()
            p.wait()
    lived = time.monotonic() - t0
    assert lived <= bound + 0.5, f"the {watchdog} child lived {lived:.1f} s (bound {bound} s, exit {p.returncode})"


def test_smoke_control_with_a_late_line_is_not_in_time_and_fails(smoke):
    st, rh, _ = smoke
    t0 = time.monotonic()
    info, failed = _control(st, "import time\ntime.sleep(4)\n" + STAND_IN_TAIL)  # the review's case 6
    assert time.monotonic() - t0 < 15
    assert info["livedMs"] <= st.CONTROL_KILL_S * 1000, info
    assert not info["lineInTime"], info
    assert any("gone within" in n for n in failed), failed
    assert any("wrote files" in n for n in failed), failed  # nothing loaded: the file checks would prove nothing
    assert "NOT IN TIME" in st.telemetry_line({"files": [], "quiet": [], "control": info})


def test_smoke_control_fails_and_removes_nothing_when_something_else_wrote_before_it(smoke):
    st, rh, _ = smoke
    (rh / ".cache").mkdir()
    first = st.real_listing()
    other = rh / ".cache" / "Microsoft" / "DeveloperTools" / ".onnxruntime" / "deviceid"
    other.parent.mkdir(parents=True)
    other.write_text("another process's")  # the review's case 4: after the first listing, before the control
    info, failed = _control(st, STAND_IN_TAIL, first)
    assert any("unchanged" in n for n in failed), failed
    assert str(other) in info["changedBeforeControl"]
    assert other.read_text() == "another process's"


def _tree(*dirs: Path) -> dict[str, tuple[int, int, bytes]]:
    """Every file and folder under `dirs`: path -> (kind, modification time, content of a file)."""
    out = {}
    for d in dirs:
        for p in [d, *d.rglob("*")]:
            st_ = p.lstat()
            out[str(p)] = (int(p.is_dir()), st_.st_mtime_ns, b"" if p.is_dir() else p.read_bytes())
    return out


def test_smoke_control_removes_nothing_its_child_left_outside_its_own_folders_and_reports_it(smoke, capsys):
    # Ruling N: a child that ignores HOME and TMPDIR (planted) writes into the stand-in real home and temp folder.
    # Everything it wrote stays; the run reports it (the check's detail and a printed line of its own).
    st, rh, realtmp = smoke
    (rh / "Library").mkdir()
    keep = rh / "Library" / "Application Support" / "Kept" / "deviceid"
    keep.parent.mkdir(parents=True)
    keep.write_text("there before")
    dev = rh / ".cache" / "Microsoft" / "DeveloperTools" / ".onnxruntime"
    other_place = rh / "Library" / "Application Support" / "Other" / "Deeper" / "onnxruntime.db"
    wrote = [dev / "deviceid", other_place, realtmp / "sub" / ".ses", keep]
    info, res = _control_res(st, _writes(*wrote))
    assert res.failed == [], res.failed
    # Where it wrote: the listed place, places only the widened look sees, and the temp folder.
    assert {str(p) for p in wrote} <= set(info["realPlaces"]), info
    # Nothing removed: every file and folder it wrote is still there.
    for p in [*wrote, dev, dev.parent, rh / ".cache", other_place.parent, other_place.parent.parent, realtmp / "sub"]:
        assert p.exists(), f"{p} was removed"
    assert keep.read_text() == "x"
    # Reported: in the control's check detail and in one line of its own.
    detail = next(c["detail"] for c in res.checks if "wrote files" in c["name"])
    assert {str(p) for p in wrote} <= set((detail or {}).get("leftOutsideOwnFolders", [])), detail
    lines = [x for x in capsys.readouterr().out.splitlines()
             if x.startswith("telemetry control left outside its own folders:")]
    assert len(lines) == 1 and all(str(p) in lines[0] for p in wrote), lines


def _cut_first_walk(st, monkeypatch) -> None:
    """The control's first walk (before its child) gets a budget of 0 s, as on a cold disk; the second its own."""
    orig, calls = st.named_files, []

    def named_files(roots, skip):
        calls.append(1)
        monkeypatch.setattr(st, "CONTROL_WALK_BUDGET_S", 0 if len(calls) == 1 else 5.0)
        return orig(roots, skip)

    monkeypatch.setattr(st, "named_files", named_files)


@pytest.mark.parametrize("child", ["writes-nothing", "writes-its-fresh-home"])
def test_smoke_control_does_not_count_an_older_file_beyond_a_cut_short_first_walk(smoke, monkeypatch, child):
    # Ruling V: another program's older `deviceid` beyond the first walk's cut (not at a listed place).
    st, rh, realtmp = smoke
    older = rh / "Library" / "Application Support" / "Microsoft" / "DeveloperTools" / "deviceid"
    older.parent.mkdir(parents=True)
    older.write_text("another program's id")
    os.utime(older, ns=(1_600_000_000_000_000_000, 1_600_000_000_000_000_000))
    stale = realtmp / "old" / ".ses"
    stale.parent.mkdir()
    stale.write_text("older")
    before = _tree(rh, realtmp)
    _cut_first_walk(st, monkeypatch)
    rel = Path(".cache") / "Microsoft" / "DeveloperTools" / ".onnxruntime" / "deviceid"
    body = (STAND_IN_TAIL if child == "writes-nothing" else
            f"import os\np = os.path.join(os.environ['HOME'], {str(rel)!r})\nos.makedirs(os.path.dirname(p))\n"
            f"open(p, 'w').write('x')\n" + STAND_IN_TAIL)
    info, failed = _control(st, body)
    # Still there, unchanged, and not counted anywhere.
    assert _tree(rh, realtmp) == before, "a file or folder that was there before the control was changed or removed"
    assert not info["walk"]["firstComplete"], info["walk"]
    for f in (str(older), str(stale)):
        assert f not in info["realPlaces"] and f not in info["leftOutside"], info
        assert not any(f.replace(str(rh), "~", 1) in p or f in p for p in info["places"]), info["places"]
    line = st.telemetry_line({"files": [], "quiet": [], "watchedS": 30, "control": info})
    assert "Application Support" not in line and str(realtmp) not in line and "cut short" in line, line
    if child == "writes-nothing":
        assert [n for n in failed if "wrote files" in n], failed  # blind = red
        assert "prove nothing" in line, line
    else:
        assert failed == [] and info["homeRel"] == [str(rel)], (failed, info)
        assert "control wrote fresh home/" in line, line


def test_smoke_control_that_sees_no_file_fails(smoke):
    st, _, _ = smoke
    info, failed = _control(st, STAND_IN_TAIL)  # the review's case 5
    assert info["lineInTime"] and info["livedMs"] <= st.CONTROL_KILL_S * 1000, info
    assert [n for n in failed if "wrote files" in n], failed
    line = st.telemetry_line({"files": [], "quiet": [], "watchedS": 30, "control": info})
    assert line.startswith("telemetry: ") and "prove nothing" in line and '"' not in line, line


def test_smoke_control_after_cut_short_walks_counts_the_listed_places_and_removes_nothing(smoke, monkeypatch):
    st, rh, _ = smoke
    monkeypatch.setattr(st, "CONTROL_WALK_BUDGET_S", 0)  # the widened look gives up at once
    dev = rh / ".cache" / "Microsoft" / "DeveloperTools" / ".onnxruntime"
    info, failed = _control(st, _writes(dev / "deviceid"))
    assert failed == [] and not info["walk"]["complete"], (failed, info["walk"])
    assert str(dev / "deviceid") in info["realPlaces"]  # a listed place is listed in full, not walked
    assert (dev / "deviceid").exists(), sorted(str(p) for p in rh.rglob("*"))


def _control_info(**over) -> dict:
    """A control's result as `telemetry_control` gives it: in time, wrote into its fresh HOME, nothing else."""
    info = {"inTime": True, "livedMs": 200, "lineInTime": True, "changedBeforeControl": [], "lookedAt": [],
            "homeRel": [".cache/Microsoft/DeveloperTools/.onnxruntime/deviceid"], "tmpRel": [], "realPlaces": [],
            "places": ["fresh home/.cache/Microsoft/DeveloperTools/.onnxruntime/deviceid"], "leftOutside": [],
            "requests": [], "walk": {"complete": True, "firstComplete": True, "unreadable": []},
            "warmUp": {"ended": "exit 0", "ms": 150, "files": [], "requests": []}}
    info.update(over)
    return info


@pytest.mark.parametrize("warm", [{"files": ["home/.cache/Microsoft/DeveloperTools/.onnxruntime/deviceid"]},
                                  {"requests": ["CONNECT fr872.invalid:443"]}], ids=["a-file", "a-request"])
def test_smoke_control_fails_when_its_first_load_with_the_switch_wrote_or_asked(warm):
    # Ruling T, s8: the warm-up's check.
    st = _smoke_module()
    good = st.Results(set())
    st.control_checks(good, _control_info())
    assert good.failed == [], good.failed
    res = st.Results(set())
    st.control_checks(res, _control_info(warmUp={"ended": "exit 0", "ms": 150, "files": [], "requests": [], **warm}))
    assert res.failed == ["telemetry control: the first load WITH the switch wrote no file and made no request"], \
        res.failed


def test_smoke_program_check_looks_where_the_control_wrote(tmp_path):
    # Ruling T, s6: a file at a place the control revealed, which the look by name does not reach (behind a link).
    st = _smoke_module()
    home, tmp, elsewhere = tmp_path / "home", tmp_path / "tmp", tmp_path / "elsewhere"
    for d in (home, tmp, elsewhere):
        d.mkdir()
    rel = Path(".cache") / "Microsoft" / "DeveloperTools" / ".onnxruntime" / "deviceid"
    (elsewhere / rel.relative_to(".cache")).parent.mkdir(parents=True)
    (elsewhere / rel.relative_to(".cache")).write_text("x")
    (home / ".cache").symlink_to(elsewhere, target_is_directory=True)
    assert st.telemetry_files(home, tmp) == []  # the look by name alone does not see it
    res = st.Results(set())
    res.revealed = {"home": [str(rel)], "tmp": [], "real": []}
    st.check_telemetry_files(res, "program", home, tmp)
    assert [n for n in res.failed if n.startswith("program: none of")], res.checks
    assert str(home / rel) in res.info["telemetry"]["files"]


SELF_CHECK_STAND_IN = """
import json, sys, urllib.request
try:  # through the proxy variables, as the library would send
    urllib.request.urlopen("http://fr872.invalid/self-check", timeout=5)
except Exception:  # the sentinel refuses it
    pass
print(json.dumps({"ok": True, "argv": sys.argv[1:]}))
"""


def test_smoke_self_check_is_watched_through_its_proxy_variables(tmp_path):
    # Ruling T, s7 and s15: the self-check's proxy variables point at a sentinel, and a request fails the run.
    st = _smoke_module()
    script = tmp_path / "stand-in.py"
    script.write_text(SELF_CHECK_STAND_IN)
    exe = tmp_path / "ao-worker"
    exe.write_text(f"#!/bin/sh\nexec {sys.executable} -I {script} \"$@\"\n")
    exe.chmod(0o755)
    res = st.Results(set())
    telemetry: dict = {}
    r = st.run_self_check(res, exe, telemetry)
    assert json.loads(r.stdout)["argv"] == ["--self-check"], r.stdout
    assert "self-check: no network request during its whole life" in res.failed, res.checks
    assert telemetry["unexpected"] == ["GET http://fr872.invalid/self-check"], telemetry


@pytest.mark.parametrize(("quiet", "alive", "watched", "ok"),
                         [([], True, 25, True), ([], True, 24, False), ([], False, 30, False),
                          (["CONNECT fr872.invalid:443"], True, 30, False)])
def test_smoke_quiet_check_needs_the_whole_watched_span(quiet, alive, watched, ok):
    # Ruling T, s10: fewer seconds watched than TELEMETRY_QUIET_S fail.
    st = _smoke_module()
    assert st.TELEMETRY_QUIET_S == 25
    assert st.quiet_ok(quiet, alive, watched) is ok


def test_smoke_sentinel_records_every_request_before_it_refuses_it():
    # Ruling S: whatever the method or form of the request.
    st = _smoke_module()
    s = st.Sentinel()
    port = int(s.url.rsplit(":", 1)[1])

    def send(raw: bytes) -> bytes:
        with socket.create_connection(("127.0.0.1", port), timeout=15) as c:
            c.sendall(raw)
            try:
                return c.recv(200)
            except OSError:
                return b""

    try:
        answers = [send(b"PUT http://fr872.invalid/put HTTP/1.1\r\nHost: fr872.invalid\r\nContent-Length: 0\r\n\r\n"),
                   send(b"OPTIONS http://fr872.invalid/ HTTP/1.1\r\n\r\n"),
                   send(b"\x16\x03\x01 garbled line\r\n\r\n"),
                   send(b"\x16\x03\x01\x00\x2a\x01\x00\x00\x26\x03\x03" + bytes(32))]  # a TLS hello, no line end
        records = s.unexpected()
    finally:
        s.close()
    assert all(not a or a.startswith(b"HTTP/1.") and not a.startswith(b"HTTP/1.0 2") for a in answers), answers
    assert "PUT http://fr872.invalid/put" in records and "OPTIONS http://fr872.invalid/" in records, records
    assert len(records) == 4 and all(r for r in records), records
    assert any("garbled line" in r for r in records), records


def test_smoke_telemetry_line_names_at_most_six_places():
    # Ruling L: one line, at most six places, then how many more.
    st = _smoke_module()
    places = [f"real /t{i}/.ses" for i in range(9)]
    line = st.telemetry_line({"files": [], "quiet": [], "watchedS": 30,
                              "control": _control_info(places=places, realPlaces=[p[5:] for p in places])})
    assert line.startswith("telemetry: ") and "\n" not in line and '"' not in line, line
    assert sum(f"/t{i}/" in line for i in range(9)) == 6 and "and 3 more" in line, line


def test_smoke_program_and_control_environments_do_not_inherit_the_build_s_switch(tmp_path, monkeypatch):
    # build-sidecars.mjs runs the smoke test with ORT_DISABLE_TELEMETRY=1 (FR-872 review M-4): the program must still
    # switch the reporting off itself, and the control must still run without the switch.
    st = _smoke_module()
    monkeypatch.setenv(VAR, "1")
    monkeypatch.setenv(VAR.lower(), "1")
    program = st.clean_env(tmp_path, "/bin", tmp_path / "models", tmp_path / "tools", "http://127.0.0.1:9")
    control = st.control_env(tmp_path / "home", tmp_path / "tmp", "http://127.0.0.1:9")
    for env in (program, control):
        assert [k for k in env if k.upper() == VAR] == [], env
