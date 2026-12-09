"""FR-828 point 4: a transcription in a process of its own (`python -m ao_worker.one_job`, `ao-worker --one-job`).

The engine starts one such process per transcription, writes the job as ONE line on its standard input, keeps that
input open as the process's life line, and reads frames (one JSON object per line) on its standard output.
"""
from __future__ import annotations

import io
import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

from ao_worker import jobs
from ao_worker.jobs import Job, JobCancelled, JobContext, JobError, JobManager
from ao_worker.toolpins import MODEL_PINS

WORKER = Path(__file__).resolve().parents[1]
FAKE_SPEECH = WORKER.parents[1] / "packages" / "library" / "tests" / "fixtures" / "fake-speech"
WORDS = "Kumasi"  # in the fake's segments, in J4's error and in the recording's file name

# ---------- J9: jobs.execute, the body of JobManager._run, moved unchanged ----------

RESULT = {"output": "/out", "meta": {"n": 1}}


def _raise(exc):
    def handler(job, ctx):
        raise exc
    return handler


def _returns(job, ctx):
    return RESULT


def _cancel_then(handler):
    """The job's cancel is asked for while the handler runs."""
    def wrapped(job, ctx):
        job.cancel_event.set()
        return handler(job, ctx)
    return wrapped


CASES = [
    # (name, handler, cancel_after_return, expected tuple)
    ("done", _returns, True, ("done", RESULT, None)),
    ("done after a cancel, media job", _cancel_then(_returns), True, ("cancelled", RESULT, None)),
    ("done after a cancel, tool job", _cancel_then(_returns), False, ("done", RESULT, None)),
    ("cancelled", _raise(JobCancelled()), True, ("cancelled", None, None)),
    ("job error", _raise(JobError("UNSUPPORTED_INPUT", "the input has no decodable audio")), True,
     ("failed", None, {"code": "UNSUPPORTED_INPUT", "message": "the input has no decodable audio"})),
    ("job error after a cancel", _cancel_then(_raise(JobError("X", "y"))), True, ("cancelled", None, None)),
    ("any other error", _raise(ValueError("Kumasi market words")), True,
     ("failed", None, {"code": "INTERNAL", "message": "ValueError in audio.transcribe"})),
    ("any other error after a cancel", _cancel_then(_raise(ValueError("w"))), True, ("cancelled", None, None)),
]


def _job() -> Job:
    return Job(id="j-1", type="audio.transcribe", input="/in.wav", output="/out", params={})


@pytest.mark.parametrize("name,handler,car,expected", CASES, ids=[c[0] for c in CASES])
def test_execute_maps_errors_as_run_did(name, handler, car, expected):
    job = _job()
    assert jobs.execute(job, handler, JobContext(job), car) == expected
    # And `_run`, which now calls it, ends the job exactly as before the move.
    m = JobManager({"audio.transcribe": handler}, cancel_after_return=car)
    run_job = m.submit("audio.transcribe", "/in.wav", "/out", {})
    with m.cond:
        m.cond.wait_for(lambda: run_job.status in jobs.TERMINAL, 5)
    status, result, error = expected
    assert run_job.status == status
    assert run_job.result == (result if status == "done" else None)
    assert run_job.error == (error if status == "failed" else None)


# ---------- the one-job process, run as the engine runs it ----------


def _is_frame(line: str) -> bool:
    try:
        return isinstance(json.loads(line), dict)
    except ValueError:
        return False


class Helper:
    """One `ao_worker.one_job` process with pipes on 0, 1 and 2; standard error is drained on a thread."""

    def __init__(self, tmp_path: Path, prelude: str = "", env: dict | None = None, as_module: bool = False,
                 preexec_fn=None, close_input_when=None, pause_reading_when=None, read_output: bool = True,
                 unbuffered: bool = True):
        self.tmp = tmp_path
        self._close_when = close_input_when  # a predicate on a frame: standard input is closed the moment one is read
        self._close_lock = threading.Lock()
        # A predicate on the bytes read so far: the moment it holds, standard output is no longer read (the pipe stays
        # open) until `resume_reading` (or the process's end, in `wait`).
        self._pause_when = pause_reading_when
        self.reading_paused = threading.Event()
        self._resume = threading.Event()
        self.control = tmp_path / "control"
        self.control.mkdir(exist_ok=True)
        models = tmp_path / "models"
        snap = models / "models--Systran--faster-whisper-tiny" / "snapshots" / "rev1"
        snap.mkdir(parents=True, exist_ok=True)
        for f, _, _ in MODEL_PINS["tiny"][1]:  # every file the install writes (FR-875: the job checks them all)
            (snap / f).write_bytes(b"fake")
        (models / "models--Systran--faster-whisper-tiny" / "refs").mkdir(exist_ok=True)
        (models / "models--Systran--faster-whisper-tiny" / "refs" / "main").write_text("rev1")
        base = {k: v for k, v in os.environ.items() if not k.upper().startswith(("AO_", "PYTHON"))}
        base.update(PYTHONPATH=str(FAKE_SPEECH), AO_MODELS_DIR=str(models),
                    AO_FAKE_SPEECH_CONTROL=str(self.control), AO_WORKER_LOG_LEVEL="DEBUG")
        if unbuffered:  # else `sys.stdout` is block-buffered, as in the packaged program
            base["PYTHONUNBUFFERED"] = "1"
        base.update(env or {})
        if as_module:
            argv = [sys.executable, "-m", "ao_worker.one_job"]
        else:
            argv = [sys.executable, "-c", prelude + "\nimport sys\nfrom ao_worker import one_job\nsys.exit(one_job.main())\n"]
        self.p = subprocess.Popen(argv, cwd=WORKER, env=base, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE, preexec_fn=preexec_fn)
        self._err = bytearray()
        self._out = bytearray()
        self._threads = [threading.Thread(target=self._drain, args=(self.p.stderr, self._err), daemon=True)]
        if read_output:  # else the test reads (or closes) `p.stdout` itself
            self._threads.append(threading.Thread(target=self._read_frames, daemon=True))
        for t in self._threads:
            t.start()

    @staticmethod
    def _drain(stream, buf: bytearray) -> None:
        for chunk in iter(lambda: stream.read1(65536), b""):
            buf.extend(chunk)

    def _read_frames(self) -> None:
        seen = 0  # the whole lines already looked at
        for chunk in iter(lambda: self.p.stdout.read1(65536), b""):
            self._out.extend(chunk)
            if self._pause_when is not None and self._pause_when(bytes(self._out)):
                self._pause_when = None
                self.reading_paused.set()
                self._resume.wait()
            if self._close_when is None:
                continue
            whole = bytes(self._out).split(b"\n")[:-1]
            if any(_is_frame(line.decode("ascii", "replace")) and self._close_when(json.loads(line))
                   for line in whole[seen:]):
                self._close_when = None
                self.close_input()
            seen = len(whole)

    def send(self, data: bytes) -> None:
        try:
            self.p.stdin.write(data)
            self.p.stdin.flush()
        except BrokenPipeError:
            pass

    def close_input(self) -> None:
        with self._close_lock:
            try:
                self.p.stdin.close()
            except BrokenPipeError:
                pass

    def resume_reading(self) -> None:
        self._resume.set()

    def wait(self, timeout: float = 60) -> int:
        try:
            rc = self.p.wait(timeout)
        except subprocess.TimeoutExpired:
            self.p.kill()
            self.p.wait()
            self.resume_reading()
            raise AssertionError(f"the one-job process did not end within {timeout} s") from None
        self.resume_reading()  # the process has ended: what is left in the pipe is read, and the reader ends
        for t in self._threads:
            t.join(5)
        self.close_input()
        return rc

    def finish(self, timeout: float = 60) -> int:
        """Waits for the end with standard input still open (the life line), then closes it."""
        return self.wait(timeout)

    @property
    def stdout(self) -> bytes:
        return bytes(self._out)

    @property
    def stderr(self) -> str:
        return self._err.decode("utf-8", "replace")

    def frames(self) -> list[dict]:
        lines = self.stdout.decode("ascii", "replace").splitlines()
        bad = [line[:80] for line in lines if not _is_frame(line)]
        assert not bad, f"lines on standard output that are not frames (one JSON object each): {bad}"
        return [json.loads(line) for line in lines]

    def kill(self) -> None:
        if self.p.poll() is None:
            self.p.kill()
            self.p.wait()
        self.resume_reading()


@pytest.fixture
def helpers():
    made: list[Helper] = []
    yield made
    for h in made:
        h.kill()


def _start(helpers, tmp_path, **kw) -> Helper:
    h = Helper(tmp_path, **kw)
    helpers.append(h)
    return h


def _request(tmp_path: Path, **over) -> dict:
    src = tmp_path / "job" / "in" / f"{WORDS} market interview.wav"
    src.parent.mkdir(parents=True, exist_ok=True)
    src.write_bytes(b"RIFF fake")
    body = {"type": "audio.transcribe", "input": str(src), "output": str(tmp_path / "job" / "out"),
            "params": {"model": "tiny", "returnText": True}, "parent": os.getpid()}
    body.update(over)
    return body


def _line(body: dict) -> bytes:
    return (json.dumps(body) + "\n").encode()


def _refused(h: Helper) -> dict:
    frames = h.frames()
    assert [f["event"] for f in frames] == ["refused"], frames
    return frames[0]["error"]


def test_one_job_answers_accepted_progress_and_done_with_texts(tmp_path, helpers):
    h = _start(helpers, tmp_path, as_module=True)
    h.send(_line(_request(tmp_path)))
    assert h.finish() == 0, h.stderr
    frames = h.frames()
    events = [f["event"] for f in frames]
    # The helper names its own process id: the engine (and the smoke test) compare it with the one they started,
    # so a launcher that ran the helper in a child process would show.
    assert frames[0] == {"event": "accepted", "pid": h.p.pid}
    assert events[-1] == "done" and events.count("done") == 1
    assert set(events) == {"accepted", "progress", "done"}
    values = [f["value"] for f in frames if f["event"] == "progress"]
    assert values and values == sorted(values) and len(set(values)) == len(values)
    result = frames[-1]["result"]
    assert sorted(result["texts"]) == ["segments.json", "transcript.vtt"]
    assert result["meta"]["model"] == "tiny"
    assert WORDS in result["texts"]["transcript.vtt"]  # the text travels on the pipe ...
    assert WORDS not in h.stderr  # ... and never in the logs
    # Nothing written under the job's folder: only the input copy is there.
    assert sorted(p.name for p in (tmp_path / "job").rglob("*")) == sorted(["in", f"{WORDS} market interview.wav"])


HANDLER_CALLED = """
import os
from ao_worker import image_proxy, transcribe
def _called(job, ctx):
    open(os.environ["CALLED_MARK"], "w").close()
    return {"output": job.output, "meta": {}}
image_proxy.run = _called
transcribe.run = _called
"""


def test_one_job_refuses_other_job_types(tmp_path, helpers):
    mark = tmp_path / "called"
    h = _start(helpers, tmp_path, prelude=HANDLER_CALLED, env={"CALLED_MARK": str(mark)})
    h.send(_line(_request(tmp_path, type="image.proxy", params={})))
    assert h.finish() == 2
    assert _refused(h)["code"] == "INVALID_REQUEST"
    assert not mark.exists()


def test_one_job_validates_like_the_worker(tmp_path, helpers):
    mark = tmp_path / "called"
    h = _start(helpers, tmp_path, prelude=HANDLER_CALLED, env={"CALLED_MARK": str(mark)})
    h.send(_line(_request(tmp_path, params={"model": "huge"})))
    assert h.finish() == 2
    err = _refused(h)
    assert err == {"code": "INVALID_REQUEST", "message": "params.model must be one of large-v3, medium, small, tiny"}
    assert not mark.exists()


def test_one_job_failure_carries_no_text(tmp_path, helpers):
    prelude = f"""
from ao_worker import transcribe
def _boom(job, ctx):
    raise ValueError("{WORDS} market words")
transcribe.run = _boom
"""
    h = _start(helpers, tmp_path, prelude=prelude)
    h.send(_line(_request(tmp_path)))
    assert h.finish() == 0
    frames = h.frames()
    assert [f["event"] for f in frames] == ["accepted", "failed"]
    assert frames[-1]["error"] == {"code": "INTERNAL", "message": "ValueError in audio.transcribe"}
    assert WORDS not in h.stdout.decode("ascii")
    assert WORDS not in h.stderr
    assert "ValueError" in h.stderr  # the log was written (DEBUG), with the kind of error only


def _wait_for(pred, timeout: float, what: str) -> None:
    deadline = time.monotonic() + timeout
    while not pred():
        if time.monotonic() > deadline:
            raise AssertionError(f"timed out waiting for {what}")
        time.sleep(0.02)


def test_one_job_ends_at_end_of_input_while_busy(tmp_path, helpers):
    h = _start(helpers, tmp_path)
    (h.control / "hold-speech").write_text("hold")
    h.send(_line(_request(tmp_path)))
    _wait_for(lambda: any(h.control.glob(f"held-speech-{h.p.pid}-*")), 30, "the fake to hold the transcription")
    t0 = time.monotonic()
    h.close_input()
    rc = h.wait(10)
    elapsed = time.monotonic() - t0
    assert rc == 70
    # A bound for a busy machine: the test is about ending at the input's end while busy (the smoke test measures
    # the time itself on the packaged program).
    assert elapsed < 5.0, f"exit took {elapsed:.3f} s"
    events = [f["event"] for f in h.frames()]
    assert "done" not in events and "failed" not in events


def _check_the_end(rc: int, raw: bytes) -> str:
    """The exit code and the last frame agree: 0 with a whole last frame (`done` or `failed`, nothing after it), or
    70 with no whole last frame. Returns the last frame's event (or "none")."""
    *whole, tail = raw.split(b"\n")
    ends = [i for i, line in enumerate(whole)
            if _is_frame(line.decode("ascii", "replace")) and json.loads(line).get("event") in ("done", "failed")]
    if rc == 0:
        assert ends == [len(whole) - 1] and tail == b"", f"exit 0 without one whole last frame: {raw[-200:]!r}"
        return json.loads(whole[-1])["event"]
    assert rc == 70, f"exit {rc}"
    assert not ends, f"exit 70 after a whole last frame: {raw[-200:]!r}"
    return "none"


SLOW_SHUTDOWN = """
import atexit, time
atexit.register(time.sleep, 1.0)  # a library's slow clean-up at the interpreter's end
"""


def test_input_closed_the_moment_done_arrives_after_a_slow_shutdown_exits_0(tmp_path, helpers):
    """Once the last frame is whole, the exit code is 0 whatever happens to standard input afterwards."""
    h = _start(helpers, tmp_path, prelude=SLOW_SHUTDOWN, close_input_when=lambda f: f.get("event") == "done")
    h.send(_line(_request(tmp_path)))
    rc = h.wait(60)
    assert _check_the_end(rc, h.stdout) == "done", h.stderr


def test_input_closed_the_moment_done_arrives_exits_0_every_time(tmp_path, helpers):
    """The reviewer's probe: the engine closes standard input as soon as it has read `done`; 20 runs."""
    codes = []
    for i in range(20):
        d = tmp_path / str(i)
        d.mkdir()
        h = _start(helpers, d, close_input_when=lambda f: f.get("event") == "done")
        h.send(_line(_request(d)))
        rc = h.wait(60)
        codes.append(rc)
        assert _check_the_end(rc, h.stdout) == "done", (codes, h.stderr)


QUICK_JOB = """
import os, time
from ao_worker import transcribe
def _quick(job, ctx):
    end = time.monotonic() + float(os.environ["JOB_MS"]) / 1000
    while time.monotonic() < end:
        pass
    text = "x" * int(os.environ["TEXT_BYTES"])
    return {"output": job.output, "meta": {}, "texts": {"segments.json": text, "transcript.vtt": ""}}
transcribe.run = _quick
"""


@pytest.mark.parametrize("text_bytes", [10, 4 << 20], ids=["small frame", "4 MB frame"])
def test_input_closed_just_before_the_end_never_mixes_the_codes(tmp_path, helpers, text_bytes):
    """Standard input closed at `accepted` while a short job ends: either a whole last frame and exit 0, or exit 70
    and no whole last frame; never a half frame with 0 nor a whole one with 70.

    What this proves: the two never mix, in whichever order the race falls. What it does not prove: that both
    outcomes occur (every run could fall the same way); the 70 side is shown deterministically by
    `test_input_closed_while_the_job_still_runs_exits_70_every_time`, the 0 side by the tests that close standard
    input once `done` has arrived."""
    seen = []
    for ms in (0, 0, 1, 1, 2, 3, 5, 8, 13, 21):
        d = tmp_path / f"{len(seen)}"
        d.mkdir()
        h = _start(helpers, d, prelude=QUICK_JOB, env={"JOB_MS": str(ms), "TEXT_BYTES": str(text_bytes)},
                   close_input_when=lambda f: f.get("event") == "accepted")
        h.send(_line(_request(d)))
        rc = h.wait(60)
        seen.append((ms, rc, _check_the_end(rc, h.stdout)))
    assert all(rc in (0, 70) for _, rc, _ in seen), seen


GOES_ON = """
import time
from ao_worker import transcribe
def _goes_on(job, ctx):
    ctx.progress(0.5)
    end = time.monotonic() + 60
    while time.monotonic() < end:
        time.sleep(0.01)
    return {"output": job.output, "meta": {}, "texts": {"segments.json": "x", "transcript.vtt": ""}}
transcribe.run = _goes_on
"""


def test_input_closed_while_the_job_still_runs_exits_70_every_time(tmp_path, helpers):
    """The 70 side, deterministically: standard input closed once a progress frame has come, while the job goes on
    for a minute: exit 70 and no whole last frame, every time."""
    for i in range(5):
        d = tmp_path / str(i)
        d.mkdir()
        h = _start(helpers, d, prelude=GOES_ON, close_input_when=lambda f: f.get("event") == "progress")
        h.send(_line(_request(d)))
        rc = h.wait(30)
        assert rc == 70, (i, rc, h.stderr[-500:])
        assert _check_the_end(rc, h.stdout) == "none"
        assert [f["event"] for f in h.frames()] == ["accepted", "progress"]


WAIT_FOR_GO = """
import os, time
from ao_worker import transcribe
def _wait_for_go(job, ctx):
    while not os.path.exists(os.environ["GO_FILE"]):
        time.sleep(0.01)
    return {"output": job.output, "meta": {}, "texts": {"segments.json": "x", "transcript.vtt": ""}}
transcribe.run = _wait_for_go
"""


def test_standard_output_closed_before_the_last_frame_exits_70(tmp_path, helpers):
    """The reader of standard output goes away after `accepted`, before the last frame (standard input stays open):
    the last frame cannot be written, exit 70, no traceback."""
    go = tmp_path / "go"
    h = _start(helpers, tmp_path, prelude=WAIT_FOR_GO, env={"GO_FILE": str(go)}, read_output=False)
    h.send(_line(_request(tmp_path)))
    first = h.p.stdout.readline()
    assert json.loads(first) == {"event": "accepted", "pid": h.p.pid}
    h.p.stdout.close()  # no thread of this test reads it: the pipe's read end is closed for real
    go.write_text("go")
    rc = h.wait(30)
    assert rc == 70, h.stderr[-800:]
    assert "Traceback" not in h.stderr


STRAY_UNFLUSHED = """
from ao_worker import transcribe
def _stray(job, ctx):
    print("a library's stray line, never flushed")  # sys.stdout is block-buffered here
    return {"output": job.output, "meta": {}, "texts": {"segments.json": "x", "transcript.vtt": ""}}
transcribe.run = _stray
"""


def test_stray_output_still_buffered_reaches_the_logs_before_the_end(tmp_path, helpers):
    """Without PYTHONUNBUFFERED (as in the packaged program), a library's print that nobody flushed is still in
    `sys.stdout`'s buffer when the job ends; the helper flushes it to standard error before its exit, which skips
    the interpreter's own flush."""
    h = _start(helpers, tmp_path, prelude=STRAY_UNFLUSHED, unbuffered=False)
    h.send(_line(_request(tmp_path)))
    assert h.finish() == 0, h.stderr
    assert h.frames()[-1]["event"] == "done"
    assert "a library's stray line, never flushed" in h.stderr


def test_the_last_frame_is_written_and_the_exit_called_with_the_lock_held(monkeypatch):
    """`_THE_END` is taken before the last frame's write begins and is still held when the exit with 0 is called, so
    the life line cannot end the process in between with 70."""
    from ao_worker import one_job

    monkeypatch.setattr(one_job, "_THE_END", threading.Lock())  # a lock of this test's own
    seen: list[tuple[str, bool]] = []

    class Frames:
        def write(self, text):
            seen.append(("write", one_job._THE_END.locked()))

        def flush(self):
            seen.append(("flush", one_job._THE_END.locked()))

    monkeypatch.setattr(one_job, "_exit", lambda code: seen.append((f"exit {code}", one_job._THE_END.locked())))
    try:
        one_job.send_last_frame(Frames(), {"event": "done", "result": {}})
    finally:
        one_job._LAST_FRAME_WHOLE.clear()
        if one_job._THE_END.locked():
            one_job._THE_END.release()
    assert seen == [("write", True), ("flush", True), ("exit 0", True)]


# What a Mac would do, emulated: the helper's module sees another system, so no PR_SET_PDEATHSIG and no check of
# the parent (the helper's own code paths only; it is not a Mac).
MAC_LIKE = """
import sys as _sys
from ao_worker import one_job as _oj
class _MacSys:
    platform = "darwin"
    def __getattr__(self, k):
        return getattr(_sys, k)
_oj.sys = _MacSys()
"""

LAST_FRAME_BYTES = 4 << 20  # many times a pipe's buffer (64 KiB on Linux, 16 to 64 KiB on a Mac)


def _inside_the_last_frame(helpers, tmp_path: Path, prelude: str = "") -> Helper:
    """A helper whose last frame (`done`, 4 MB) is being written while nobody reads it: the reader stops at the first
    bytes of that frame, so the helper is known to be inside the write (holding `_THE_END`)."""
    h = _start(helpers, tmp_path, prelude=QUICK_JOB + prelude,
               env={"JOB_MS": "0", "TEXT_BYTES": str(LAST_FRAME_BYTES)},
               pause_reading_when=lambda out: b'{"event": "done"' in out)
    h.send(_line(_request(tmp_path)))
    _wait_for(h.reading_paused.is_set, 60, "the first bytes of the last frame")
    return h


@pytest.mark.parametrize("prelude", ["", MAC_LIKE], ids=["this system", "mac-like"])
def test_input_closed_while_an_unread_last_frame_is_written_exits_70(tmp_path, helpers, prelude):
    """Standard input ends while the last frame is stuck in the write (its reader takes nothing more): the helper is
    gone within the life line's grace time (1 s; 5 s here for a busy machine) with exit 70, whatever the reader of
    standard output does."""
    h = _inside_the_last_frame(helpers, tmp_path, prelude)
    t0 = time.monotonic()
    h.close_input()
    rc = h.wait(5)  # kills the helper and fails if it has not ended by then
    elapsed = time.monotonic() - t0
    assert rc == 70, (rc, h.stderr[-500:])
    assert _check_the_end(rc, h.stdout) == "none"
    assert elapsed < 5.0, f"exit took {elapsed:.3f} s"
    assert "Traceback" not in h.stderr


def test_input_closed_while_the_last_frame_is_written_and_then_read_exits_0(tmp_path, helpers):
    """The same, but the reader takes the rest of the frame at once after standard input ended: the frame is finished
    within the grace time, whole, with exit 0."""
    h = _inside_the_last_frame(helpers, tmp_path)
    h.close_input()
    h.resume_reading()
    rc = h.wait(60)
    assert _check_the_end(rc, h.stdout) == "done", (rc, h.stderr[-500:])
    last = json.loads(h.stdout.splitlines()[-1])
    assert len(last["result"]["texts"]["segments.json"]) == LAST_FRAME_BYTES


def test_the_life_line_s_end_while_the_last_frame_is_written(monkeypatch):
    """The life line's end with the lock held by another thread (the main thread writing the last frame): after the
    grace time it ends the process with 0 when that frame is marked whole and flushed, else with 70; with the lock
    free, with 70 at once."""
    from ao_worker import one_job

    codes: list[int] = []
    monkeypatch.setattr(one_job, "_exit", codes.append)  # records the code; the test process lives on
    monkeypatch.setattr(one_job, "_THE_END", threading.Lock())  # a lock of this test's own
    stuck: list[threading.Thread] = []

    def life_line_ends() -> float:
        """Runs the life line on a pipe that has ended; the seconds it took. Fails if it does not return."""
        r, w = os.pipe()
        os.close(w)
        t = threading.Thread(target=one_job.watch_life_line, args=(r,), daemon=True)
        t0 = time.monotonic()
        t.start()
        t.join(10)
        took = time.monotonic() - t0
        if t.is_alive():
            stuck.append(t)
        assert not t.is_alive(), "the life line still waits for the lock 10 s after its end"
        os.close(r)
        return took

    held, release = threading.Event(), threading.Event()
    the_lock = one_job._THE_END

    def holder() -> None:
        with the_lock:
            held.set()
            release.wait()

    t = threading.Thread(target=holder, daemon=True)
    t.start()
    assert held.wait(10)
    try:
        one_job._LAST_FRAME_WHOLE.set()
        took_whole = life_line_ends()
        one_job._LAST_FRAME_WHOLE.clear()
        took_cut = life_line_ends()
    finally:
        one_job._LAST_FRAME_WHOLE.clear()
        if not stuck:  # a life line still waiting would take the lock and exit once this test's patches are gone
            release.set()
            t.join(10)
    assert codes == [0, 70]
    assert one_job.LIFE_LINE_GRACE_S == 1.0
    assert took_whole >= 0.9 * one_job.LIFE_LINE_GRACE_S and took_cut >= 0.9 * one_job.LIFE_LINE_GRACE_S
    # The lock free (the last frame not begun): 70 without waiting; the life line keeps the lock.
    took_free = life_line_ends()
    assert codes == [0, 70, 70]
    assert took_free < 0.9 * one_job.LIFE_LINE_GRACE_S
    assert one_job._THE_END.locked()
    one_job._THE_END.release()


def test_the_last_frame_is_marked_whole_only_after_its_flush(monkeypatch):
    """The mark the life line reads (`_LAST_FRAME_WHOLE`) is set after the last frame's write and flush, before the
    exit with 0."""
    from ao_worker import one_job

    seen: list[tuple[str, bool]] = []

    class Frames:
        def write(self, text):
            seen.append(("write", one_job._LAST_FRAME_WHOLE.is_set()))

        def flush(self):
            seen.append(("flush", one_job._LAST_FRAME_WHOLE.is_set()))

    monkeypatch.setattr(one_job, "_exit",
                        lambda code: seen.append((f"exit {code}", one_job._LAST_FRAME_WHOLE.is_set())))
    monkeypatch.setattr(one_job, "_THE_END", threading.Lock())  # a lock of this test's own
    try:
        one_job.send_last_frame(Frames(), {"event": "done", "result": {}})
    finally:
        one_job._LAST_FRAME_WHOLE.clear()
        if one_job._THE_END.locked():
            one_job._THE_END.release()
    assert seen == [("write", False), ("flush", False), ("exit 0", True)]


@pytest.mark.parametrize("case", ["accepted", "refused"])
def test_standard_output_closed_before_the_first_frame_exits_70(tmp_path, helpers, case):
    """The reader of standard output is gone before the `accepted` frame (or a `refused` one) can be written: exit 70
    (the reader went away), no traceback, and the job is not run."""
    mark = tmp_path / "called"
    h = _start(helpers, tmp_path, prelude=HANDLER_CALLED, env={"CALLED_MARK": str(mark)}, read_output=False)
    h.p.stdout.close()  # no thread of this test reads it: the pipe's read end is closed for real
    h.send(_line(_request(tmp_path)) if case == "accepted" else b"not json\n")
    rc = h.wait(30)
    assert rc == 70, h.stderr[-800:]
    assert "Traceback" not in h.stderr
    assert WORDS not in h.stderr
    assert not mark.exists()


def test_one_job_refuses_children(tmp_path, monkeypatch):
    from ao_worker.one_job import OneJobContext

    job = Job(id="j", type="audio.transcribe", input=str(tmp_path / "in.wav"), output=str(tmp_path / "out"), params={})
    ctx = OneJobContext(job, io.StringIO())
    with pytest.raises(JobError) as e:
        ctx.popen([sys.executable, "-c", f"open({str(tmp_path / 'ran')!r}, 'w')"])
    assert e.value.code == "INTERNAL"
    with pytest.raises(JobError) as e:
        ctx.workdir  # noqa: B018 - the property is the call
    assert e.value.code == "INTERNAL"
    # popen refuses by itself, not only because the workdir does.
    monkeypatch.setattr(OneJobContext, "workdir", property(lambda self: tmp_path))
    with pytest.raises(JobError) as e:
        ctx.popen([sys.executable, "-c", f"open({str(tmp_path / 'ran')!r}, 'w')"])
    assert e.value.code == "INTERNAL"
    time.sleep(0.3)
    assert sorted(p.name for p in tmp_path.iterdir()) == []


def test_progress_frames_once_per_whole_percent(tmp_path):
    from ao_worker.one_job import OneJobContext

    job = Job(id="j", type="audio.transcribe", input="/in", output="/out", params={})
    out = io.StringIO()
    ctx = OneJobContext(job, out)
    for v in (0.02, 0.021, 0.029, 0.03, 0.025, 0.5, 2.0):
        ctx.progress(v)
    frames = [json.loads(line) for line in out.getvalue().splitlines()]
    assert frames == [{"event": "progress", "value": v} for v in (0.02, 0.03, 0.5, 1.0)]
    assert job.progress == 1.0
    assert not ctx.cancelled


REPORT_HARDENING = """
import ctypes, resource, sys
from ao_worker import transcribe
def _report(job, ctx):
    import os
    st, null = os.fstat(0), os.stat(os.devnull)
    meta = {"core": list(resource.getrlimit(resource.RLIMIT_CORE)),
            "stdin_is_devnull": (st.st_rdev, st.st_ino) == (null.st_rdev, null.st_ino)}
    if sys.platform.startswith("linux"):
        sig = ctypes.c_int(-1)
        ctypes.CDLL(None, use_errno=True).prctl(2, ctypes.byref(sig), 0, 0, 0)  # PR_GET_PDEATHSIG
        meta["pdeathsig"] = sig.value
    return {"output": job.output, "meta": meta}
transcribe.run = _report
"""


def _allow_core_files() -> None:
    """preexec_fn: whatever this machine's default, the helper starts with core files allowed."""
    import resource

    hard = resource.getrlimit(resource.RLIMIT_CORE)[1]
    resource.setrlimit(resource.RLIMIT_CORE, (hard, hard))


@pytest.mark.skipif(os.name != "posix", reason="POSIX only")
def test_one_job_sets_no_core_files(tmp_path, helpers):
    h = _start(helpers, tmp_path, prelude=REPORT_HARDENING, preexec_fn=_allow_core_files)
    h.send(_line(_request(tmp_path)))
    assert h.finish() == 0, h.stderr
    meta = h.frames()[-1]["result"]["meta"]
    assert meta["core"] == [0, 0]
    assert meta["stdin_is_devnull"]  # the engine's pipe is not on descriptor 0 any more
    if sys.platform.startswith("linux"):
        assert meta["pdeathsig"] == 9  # SIGKILL when the parent dies


@pytest.mark.skipif(not sys.platform.startswith("linux"), reason="PR_SET_DUMPABLE is Linux's")
def test_harden_makes_the_process_not_dumpable():
    """After harden() no core file is written even by a crash handler that pipes cores, and no other process of the
    same user can read the helper's memory: prctl(PR_GET_DUMPABLE) reads 0. (J1 runs a whole job through main
    afterwards.)"""
    code = ("import ctypes\nfrom ao_worker import one_job\n"
            "libc = ctypes.CDLL(None, use_errno=True)\n"
            "before = libc.prctl(3, 0, 0, 0, 0)\n"  # PR_GET_DUMPABLE
            "one_job.harden()\n"
            "print(before, libc.prctl(3, 0, 0, 0, 0))\n")
    r = subprocess.run([sys.executable, "-c", code], cwd=WORKER, capture_output=True, text=True, timeout=60)
    assert r.returncode == 0, r.stderr
    before, after = r.stdout.split()
    assert before == "1", "the child should start dumpable, or this test proves nothing"
    assert after == "0", f"PR_GET_DUMPABLE after harden(): {after}"


RECORD_AT_READ = """
import ctypes, json, os, resource, sys
from ao_worker import one_job
_real_read = one_job.read_request
def _record(fd, limit):
    rec = {"core": list(resource.getrlimit(resource.RLIMIT_CORE))}
    if sys.platform.startswith("linux"):
        sig = ctypes.c_int(-1)
        ctypes.CDLL(None, use_errno=True).prctl(2, ctypes.byref(sig), 0, 0, 0)  # PR_GET_PDEATHSIG
        rec["pdeathsig"] = sig.value
    tmp = os.environ["RECORD"] + ".tmp"
    with open(tmp, "w") as f:
        json.dump(rec, f)
    os.replace(tmp, os.environ["RECORD"])
    return _real_read(fd, limit)
one_job.read_request = _record
"""


@pytest.mark.skipif(os.name != "posix", reason="POSIX only")
def test_one_job_hardening_runs_before_the_request_is_read(tmp_path, helpers):
    """No request is sent: the helper is hardened while it still waits for one (not only inside the job)."""
    record = tmp_path / "at-read.json"
    h = _start(helpers, tmp_path, prelude=RECORD_AT_READ, env={"RECORD": str(record)}, preexec_fn=_allow_core_files)
    _wait_for(record.exists, 30, "the helper to start reading its request")
    rec = json.loads(record.read_text())
    assert rec["core"] == [0, 0], f"core files still allowed while the request is read: {rec}"
    if sys.platform.startswith("linux"):
        assert rec["pdeathsig"] == 9, f"no PR_SET_PDEATHSIG while the request is read: {rec}"
    h.close_input()
    assert h.wait(30) == 70
    assert h.stdout == b""


@pytest.mark.skipif(os.name != "posix", reason="POSIX only")
def test_a_read_error_on_the_life_line_before_the_request_is_its_end(tmp_path, helpers):
    """Standard input that cannot be read (here a folder, put on descriptor 0 once Python has started, since Python
    itself refuses to start on one) ends the helper as a closed one does: exit 70."""
    prelude = f"import os\nos.dup2(os.open({str(tmp_path)!r}, os.O_RDONLY), 0)\n"
    h = _start(helpers, tmp_path, prelude=prelude)
    assert h.wait(30) == 70, h.stderr
    assert h.stdout == b""
    assert "Traceback" not in h.stderr


@pytest.mark.skipif(os.name != "posix", reason="POSIX only")
def test_a_read_error_on_the_life_line_while_running_is_its_end(tmp_path):
    """The life-line watcher reads a descriptor that fails (a folder): the process ends with exit 70."""
    code = ("import os\nfrom ao_worker import one_job\n"
            f"one_job.watch_life_line(os.open({str(tmp_path)!r}, os.O_RDONLY))\n")
    r = subprocess.run([sys.executable, "-c", code], cwd=WORKER, capture_output=True, timeout=60)
    assert r.returncode == 70, r.stderr.decode("utf-8", "replace")
    assert b"Traceback" not in r.stderr


def _line_of(tmp_path: Path, size: int) -> bytes:
    """A valid job's request line of exactly `size` bytes before its end of line."""
    body = _request(tmp_path)
    body["params"]["pad"] = ""
    body["params"]["pad"] = "x" * (size - len(json.dumps(body)))
    data = json.dumps(body).encode()
    assert len(data) == size
    return data


@pytest.mark.parametrize("case", ["2 MiB line", "2 MiB and no end of line", "1 MiB and one byte"])
def test_one_job_line_size_is_bounded(tmp_path, helpers, case):
    from ao_worker.app import MAX_BODY

    mark = tmp_path / "called"
    h = _start(helpers, tmp_path, prelude=HANDLER_CALLED, env={"CALLED_MARK": str(mark)})
    data = {"2 MiB line": _line_of(tmp_path, 2 << 20) + b"\n",
            "2 MiB and no end of line": _line_of(tmp_path, 2 << 20),  # standard input stays open: no end comes
            "1 MiB and one byte": _line_of(tmp_path, MAX_BODY + 1) + b"\n"}[case]
    writer = threading.Thread(target=h.send, args=(data,), daemon=True)
    writer.start()
    assert h.finish(30) == 2
    err = _refused(h)
    assert err["code"] == "INVALID_REQUEST" and "too long" in err["message"]
    assert not mark.exists()


def test_one_job_line_of_exactly_the_bound_is_run(tmp_path, helpers):
    from ao_worker.app import MAX_BODY

    mark = tmp_path / "called"
    h = _start(helpers, tmp_path, prelude=HANDLER_CALLED, env={"CALLED_MARK": str(mark)})
    writer = threading.Thread(target=h.send, args=(_line_of(tmp_path, MAX_BODY) + b"\n",), daemon=True)
    writer.start()
    assert h.finish(30) == 0, h.stderr
    assert h.frames()[-1]["event"] == "done"
    assert mark.exists()


def test_stray_print_does_not_break_the_frames(tmp_path, helpers):
    prelude = """
import os
from ao_worker import transcribe
_real = transcribe._load_model
def _noisy(*a, **k):
    print("a library's own line", flush=True)
    os.write(1, b"another stray line\\n")
    return _real(*a, **k)
transcribe._load_model = _noisy
"""
    h = _start(helpers, tmp_path, prelude=prelude)
    h.send(_line(_request(tmp_path)))
    assert h.finish() == 0, h.stderr
    frames = h.frames()  # every line parses
    assert frames[-1]["event"] == "done"
    assert "a library's own line" in h.stderr and "another stray line" in h.stderr


def test_empty_request_exits_70(tmp_path, helpers):
    h = _start(helpers, tmp_path)
    h.close_input()
    assert h.wait(30) == 70
    assert h.stdout == b""


def test_input_closed_inside_the_line_exits_70(tmp_path, helpers):
    h = _start(helpers, tmp_path)
    h.send(_line(_request(tmp_path))[:40])
    h.close_input()
    assert h.wait(30) == 70
    assert h.stdout == b""


def test_token_in_environment_is_refused(tmp_path, helpers):
    for i, name in enumerate(("AO_WORKER_TOKEN", "ao_worker_token")):
        d = tmp_path / str(i)
        d.mkdir()
        h = _start(helpers, d, env={name: "t" * 40})
        h.send(_line(_request(d)))
        assert h.finish() == 2
        err = _refused(h)
        assert err["code"] == "INVALID_REQUEST"
        assert "t" * 40 not in h.stdout.decode("ascii") + h.stderr


@pytest.mark.parametrize("line", [b"not json\n", b"[1, 2]\n", b"\xff\xfe\n"], ids=["text", "array", "bytes"])
def test_a_request_that_is_not_one_json_object_is_refused(tmp_path, helpers, line):
    h = _start(helpers, tmp_path)
    h.send(line)
    assert h.finish() == 2
    assert _refused(h)["code"] == "INVALID_REQUEST"


NOT_ONE_OBJECT = "the request must be one JSON object on one line"


def _deep(depth: int) -> str:
    return "[" * depth + "]" * depth


@pytest.mark.parametrize("case", ["deep nesting", "deep nesting in params"])
def test_a_request_that_cannot_be_parsed_for_any_reason_is_refused(tmp_path, helpers, case):
    """json raises RecursionError, not ValueError, for a line nested too deeply (well under 1 MiB): still ONE
    `refused` frame with exit 2, no traceback, and nothing of the request in the message."""
    mark = tmp_path / "called"
    h = _start(helpers, tmp_path, prelude=HANDLER_CALLED, env={"CALLED_MARK": str(mark)})
    if case == "deep nesting":
        line = (_deep(200_000) + "\n").encode()
    else:
        body = json.dumps(_request(tmp_path, params={"model": "tiny", "x": "@@"}))
        line = (body.replace('"@@"', _deep(200_000)) + "\n").encode()
    assert len(line) < 1 << 20
    h.send(line)
    assert h.finish() == 2, h.stderr
    assert _refused(h) == {"code": "INVALID_REQUEST", "message": NOT_ONE_OBJECT}
    assert "Traceback" not in h.stderr
    assert WORDS not in h.stdout.decode("ascii") + h.stderr
    assert not mark.exists()


@pytest.mark.parametrize("parent", [None, "1", True, 0, -5], ids=["missing", "text", "bool", "zero", "negative"])
def test_the_parent_must_be_a_process_id(tmp_path, helpers, parent):
    body = _request(tmp_path)
    if parent is None:
        del body["parent"]
    else:
        body["parent"] = parent
    h = _start(helpers, tmp_path)
    h.send(_line(body))
    assert h.finish() == 2
    assert _refused(h)["code"] == "INVALID_REQUEST"


@pytest.mark.skipif(not sys.platform.startswith("linux"), reason="the parent is checked on Linux, after PR_SET_PDEATHSIG")
def test_a_parent_already_gone_exits_70(tmp_path, helpers):
    h = _start(helpers, tmp_path)
    h.send(_line(_request(tmp_path, parent=1)))  # not this helper's parent
    assert h.finish() == 70
    assert h.stdout == b""


def test_frames_are_one_ascii_line_whatever_the_text(tmp_path, helpers):
    prelude = """
from ao_worker import transcribe
def _texts(job, ctx):
    return {"output": job.output, "meta": {}, "texts": {"segments.json": "Akwaaba\\u2028 line\\none \\u00e9 \\u4e2d", "transcript.vtt": ""}}
transcribe.run = _texts
"""
    h = _start(helpers, tmp_path, prelude=prelude)
    h.send(_line(_request(tmp_path)))
    assert h.finish() == 0, h.stderr
    raw = h.stdout
    assert raw.isascii()
    lines = raw.splitlines()
    assert len(lines) == 2
    assert json.loads(lines[1])["result"]["texts"]["segments.json"] == "Akwaaba  line\none é 中"


def test_a_cancelled_end_is_a_failed_frame(tmp_path, helpers):
    prelude = """
from ao_worker import transcribe
from ao_worker.jobs import JobCancelled
def _cancelled(job, ctx):
    raise JobCancelled()
transcribe.run = _cancelled
"""
    h = _start(helpers, tmp_path, prelude=prelude)
    h.send(_line(_request(tmp_path)))
    assert h.finish() == 0
    frames = h.frames()
    assert frames[-1] == {"event": "failed", "error": {"code": "INTERNAL", "message": "cancelled in audio.transcribe"}}


def test_a_job_error_is_a_failed_frame_with_its_code(tmp_path, helpers):
    h = _start(helpers, tmp_path)
    (tmp_path / "models" / "models--Systran--faster-whisper-tiny" / "snapshots" / "rev1" / "model.bin").unlink()
    h.send(_line(_request(tmp_path)))
    assert h.finish() == 0
    err = h.frames()[-1]["error"]
    assert err["code"] == "MODEL_UNAVAILABLE" and err["tool"] == "speech-tiny"


def test_the_fake_speech_script_runs_one_job(tmp_path, helpers):
    """The engine's tests start `<fake-speech>/ao-worker --one-job` as they would start the packaged program."""
    h = _start(helpers, tmp_path)  # only for the planted model and the control folder
    h.close_input()
    h.wait(30)
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith(("AO_", "PYTHON"))}
    env.update(AO_MODELS_DIR=str(tmp_path / "models"), AO_FAKE_SPEECH_CONTROL=str(h.control))
    p = subprocess.Popen([str(FAKE_SPEECH / "ao-worker"), "--one-job"], env=env, stdin=subprocess.PIPE,
                         stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    try:
        p.stdin.write(_line(_request(tmp_path)))
        p.stdin.flush()
        out = p.stdout.read()  # to the end: the process wrote its frames and exited
        assert p.wait(30) == 0
    finally:
        p.stdin.close()
        if p.poll() is None:
            p.kill()
            p.wait()
    frames = [json.loads(line) for line in out.decode("ascii").splitlines()]
    assert frames[0] == {"event": "accepted", "pid": p.pid} and frames[-1]["event"] == "done"
    assert sorted(frames[-1]["result"]["texts"]) == ["segments.json", "transcript.vtt"]


def test_the_fake_speech_script_runs_the_helper_only_for_exactly_one_job(tmp_path, helpers):
    """`--one-job` with another argument is not the helper's mode: the script starts the long-lived worker, which
    refuses the extra argument and exits 2, and no `accepted` frame comes.

    Standard input stays open until the process has ended: were the script to run the helper here, the helper would
    run the whole job and exit 0 (not race with a closing input), so the one assertion on the exit code below catches
    it every time."""
    h = _start(helpers, tmp_path)  # only for the planted model and the control folder
    h.close_input()
    h.wait(30)
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith(("AO_", "PYTHON"))}
    env.update(AO_MODELS_DIR=str(tmp_path / "models"), AO_FAKE_SPEECH_CONTROL=str(h.control))
    p = subprocess.Popen([str(FAKE_SPEECH / "ao-worker"), "--one-job", "extra"], env=env, stdin=subprocess.PIPE,
                         stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    out = bytearray()
    reader = threading.Thread(target=lambda: out.extend(p.stdout.read()), daemon=True)
    reader.start()
    try:
        try:
            p.stdin.write(_line(_request(tmp_path)))
            p.stdin.flush()
        except BrokenPipeError:  # the worker may have refused and ended before reading it
            pass
        rc = p.wait(60)
        reader.join(10)
    finally:
        if p.poll() is None:
            p.kill()
            p.wait()
        try:
            p.stdin.close()
        except BrokenPipeError:
            pass
    assert rc == 2, f"exit {rc}, output {bytes(out[:200])!r}"
    assert b'"accepted"' not in out, bytes(out[:200])
