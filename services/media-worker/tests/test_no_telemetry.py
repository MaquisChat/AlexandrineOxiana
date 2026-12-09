"""FR-872: the voice filter's library (onnxruntime) reports usage to an outside host unless ORT_DISABLE_TELEMETRY is
set before its first import. The worker forces the variable to "1" at the top of ao_worker/__init__.py and of
packaging/entry.py; these tests prove that nothing of the library's reporting happens.

Every child process here gets FRESH, EMPTY folders for HOME, XDG_CACHE_HOME and TMPDIR, every proxy variable pointed
at a listener this test opens on 127.0.0.1, and NO_PROXY empty. "The files" are any file named `deviceid`,
`onnxruntime.db` or `.ses`, or any folder named `Microsoft` or `.onnxruntime`, anywhere under those three folders.
A child without the switch (the control, U3) is killed long before the library's first sending attempt (about 9 s
after the import).
"""
from __future__ import annotations

import ast
import importlib.util
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
from importlib import metadata
from pathlib import Path

import pytest

WORKER = Path(__file__).resolve().parents[1]
PACKAGING = WORKER / "packaging"
ENTRY = PACKAGING / "entry.py"
INIT = WORKER / "ao_worker" / "__init__.py"
FAKE_SPEECH = WORKER.parents[1] / "packages" / "library" / "tests" / "fixtures" / "fake-speech"
VAR = "ORT_DISABLE_TELEMETRY"
FILE_NAMES = {"deviceid", "onnxruntime.db", ".ses"}
DIR_NAMES = {"Microsoft", ".onnxruntime"}
PROXY_VARS = ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy")
CONTROL_MESSAGE = ("onnxruntime no longer writes its telemetry files without the switch: read the new version's "
                   "Privacy.md and check FR-872's tests again.")
VERSION_MESSAGE = ("onnxruntime's version changed: read its Privacy.md, run tests/test_no_telemetry.py and the smoke "
                   "test's telemetry checks on a Mac build, then update this number.")
PINNED = "1.32.0"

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
    (snap / "model.bin").write_bytes(b"fake")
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


# ---------- U3: the control: without the switch the library DOES write its files ----------

U3_CHILD = """
import sys, time
import onnxruntime
print("imported", flush=True)
time.sleep(60)
"""


def test_u3_control_onnxruntime_alone_writes_its_files(tmp_path, listener):
    fresh = Fresh(tmp_path)
    env = fresh.env(listener.url, None)
    assert VAR not in env
    p = subprocess.Popen([sys.executable, "-c", U3_CHILD], cwd=tmp_path, env=env, stdout=subprocess.PIPE,
                         stderr=subprocess.DEVNULL, text=True)
    try:
        line = p.stdout.readline()
        imported = time.monotonic()
        assert line.strip() == "imported", f"the control could not import onnxruntime: {line!r}"
        time.sleep(1)  # at most 3 s after the import (the first sending attempt comes about 9 s after it)
        p.kill()
        p.wait(5)
        ended = time.monotonic() - imported
    finally:
        if p.poll() is None:
            p.kill()
            p.wait()
    assert ended <= 5, f"the control lived {ended:.1f} s after its import"
    assert listener.accepted == []
    files = fresh.files()
    assert any(f.endswith("deviceid") for f in files) and any(f.endswith(".ses") for f in files), \
        f"{CONTROL_MESSAGE} (found: {files})"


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


def _is_switch(node: ast.stmt) -> bool:
    if not isinstance(node, ast.Assign) or len(node.targets) != 1:
        return False
    t = node.targets[0]
    return (isinstance(t, ast.Subscript) and ast.unparse(t.value) == "os.environ"
            and isinstance(t.slice, ast.Constant) and t.slice.value == VAR)


def _first_other_import(body: list[ast.stmt]) -> int:
    for i, node in enumerate(body):
        if isinstance(node, ast.Import) and any(a.name not in ("os", "sys") for a in node.names):
            return i
        if isinstance(node, ast.ImportFrom) and node.module not in ("__future__", "os", "sys"):
            return i
    return len(body)


@pytest.mark.parametrize("path", [INIT, ENTRY], ids=["ao_worker/__init__.py", "packaging/entry.py"])
def test_u5_the_switch_comes_before_every_other_import(path):
    body = ast.parse(path.read_text(encoding="utf-8")).body
    at = [i for i, node in enumerate(body) if _is_switch(node)]
    assert at, f"{path.name}: no top-level `os.environ[{VAR!r}] = ...`"
    first = _first_other_import(body)
    assert at[0] < first, (f"{path.name}: the switch (statement {at[0]}) must come before the first import other "
                           f"than os, sys and __future__ (statement {first}: {ast.unparse(body[first])[:80]})")


@pytest.mark.parametrize("path", [INIT, ENTRY], ids=["ao_worker/__init__.py", "packaging/entry.py"])
def test_u5_the_switch_is_an_assignment_of_one(path):
    text = path.read_text(encoding="utf-8")
    tree = ast.parse(text)
    switches = [node for node in tree.body if _is_switch(node)]
    assert len(switches) == 1, f"{path.name}: one top-level switch expected, found {len(switches)}"
    value = switches[0].value
    assert isinstance(value, ast.Constant) and value.value == "1", \
        f"{path.name}: the switch must assign the string '1', not {ast.unparse(value)}"
    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "setdefault":
            assert VAR not in ast.unparse(node), f"{path.name}: setdefault would keep a value from outside"
        if isinstance(node, (ast.Assign, ast.AugAssign, ast.Delete)) and node not in switches and VAR in ast.unparse(node):
            raise AssertionError(f"{path.name}: the variable is changed again: {ast.unparse(node)[:80]}")


# ---------- U6: a tripwire on the version ----------


def test_u6_onnxruntime_version_is_the_one_checked():
    pins = (PACKAGING / "constraints-macos-arm64.txt").read_text(encoding="utf-8")
    m = re.search(r"^onnxruntime==(\S+)", pins, re.MULTILINE)
    assert m and m.group(1) == PINNED, VERSION_MESSAGE
    assert metadata.version("onnxruntime") == PINNED, VERSION_MESSAGE
