"""`python -m ao_worker.one_job` (packaged: `ao-worker --one-job`): ONE transcription in a process of its own.

The app's engine starts this process for each transcription and ends it with SIGKILL when it must stop at once (a
project locked, a cancel, a destruction, the library's close); the long-lived worker (`python -m ao_worker`) keeps the
other jobs. Nothing needs to be cleaned up at a kill: the process itself writes no file of the job when the request
asks for `returnText`, and its memory goes back to the system with it. (A library the voice filter uses, onnxruntime,
keeps a device id and a small database file in the user's cache folder and a session file in the temp folder; they
hold no word, path or name.)

The line protocol (each line one JSON object, ASCII only):

- Standard input: ONE request line, at most 1 MiB,
  `{"type":"audio.transcribe","input":<abs path>,"output":<abs path>,"params":{...},"parent":<engine pid>}`,
  checked exactly as the worker's `POST /jobs` checks a job. Standard input then stays open: it is the process's
  LIFE LINE. Its end (the engine closed it, crashed or was killed) ends the process with exit code 70, at once
  whatever it is doing, unless it has begun to write its last frame (see below); an end before a whole request line
  arrived ends it with 70 too. The process is gone at most about one second (LIFE_LINE_GRACE_S) after its standard
  input ended, whatever the reader of its standard output does.
- Standard output: frames. `{"event":"accepted","pid":<this process's own id>}` (the engine compares it with the
  process it started: a launcher that ran the helper in a child process would show), then
  `{"event":"progress","value":v}` once per whole percent, then exactly one of
  `{"event":"done","result":{output, meta, texts?}}` or `{"event":"failed","error":{code, message}}`, then exit 0.
  Once that last frame is written whole and flushed, the exit code is 0 whatever happens to standard input
  afterwards. When standard input ends before the process has begun to write the last frame, the exit code is 70
  and no last frame follows. When it ends while the last frame is being written, the process finishes the frame if
  the reader takes it within one second (the whole frame, exit code 0), and otherwise ends with 70 and the frame may
  be cut. Exit code 70 also means that the reader of standard output went away. A caller therefore trusts a `done`
  frame only together with exit code 0. A request that cannot be run gets ONE
  `{"event":"refused","error":{"code":"INVALID_REQUEST",...}}` and exit 2. Anything a library prints goes to standard
  error, never between the frames.
- Standard error: logs (counts and codes only: never a word of a transcript, a path or a file name).

The caller's side:

- it reads the process's standard output to its end, or kills the process;
- it never hands that pipe to another process;
- it keeps the process's standard input open for as long as it wants the result.

It refuses to run with an access token in its environment (it needs none), it sets no core files (a core file would
hold the recording), on Linux it dies with its parent (PR_SET_PDEATHSIG) and is not dumpable (PR_SET_DUMPABLE 0:
no core file even through a crash handler, no reading of its memory by other processes), and it starts no child
process. Not dumpable also means, on Linux, that another process of the same (non-root) user can no longer list the
helper's open files or read its environment (`/proc/<pid>/fd`, `environ`, `maps`, `exe`, `cwd`; `lsof` silently
leaves the helper out), so "nobody holds this file" cannot be proved that way.
"""
from __future__ import annotations

import json
import logging
import math
import os
import sys
import threading
import uuid

from .jobs import Job, JobContext, JobError, execute

log = logging.getLogger("ao_worker.one_job")

EXIT_PARENT_GONE = 70
EXIT_REFUSED = 2
TOKEN_ENV = "AO_WORKER_TOKEN"
JOB_TYPE = "audio.transcribe"
PR_SET_PDEATHSIG = 1
PR_SET_DUMPABLE = 4
NO_CHILD = "no child process in a one-job process"


class Refused(Exception):
    """Why the request is not run; the message names no path and repeats nothing of the request's values."""


def harden() -> None:
    """No core files (they would hold the recording); on Linux, SIGKILL when the parent dies, and not dumpable (no
    core even through a crash handler that pipes cores, no reading of its memory by other processes of the user)."""
    if os.name == "posix":
        import resource

        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    if sys.platform.startswith("linux"):
        try:
            import ctypes
            import signal

            ctypes.CDLL(None, use_errno=True).prctl(PR_SET_PDEATHSIG, int(signal.SIGKILL), 0, 0, 0)
        except Exception:  # noqa: BLE001 - the life line still ends the process
            pass
        try:
            import ctypes

            ctypes.CDLL(None, use_errno=True).prctl(PR_SET_DUMPABLE, 0, 0, 0, 0)
        except Exception:  # noqa: BLE001 - RLIMIT_CORE still holds
            pass


def frame(out, body: dict) -> None:
    out.write(json.dumps(body, ensure_ascii=True) + "\n")
    out.flush()


def send_frame_or_end(out, body: dict) -> None:
    """`frame`, for the `accepted` and `refused` frames: when the reader of standard output is gone, the process ends
    with exit code 70 (no traceback)."""
    try:
        frame(out, body)
    except OSError:
        os._exit(EXIT_PARENT_GONE)


class OneJobContext(JobContext):
    """The job context of a one-job process: progress becomes frames; there is no child process and no workdir.

    `check_cancelled` is inherited: nothing sets the cancel here, the process is killed instead."""

    def __init__(self, job: Job, frames):
        super().__init__(job)
        self._frames = frames
        self._percent: int | None = None

    def progress(self, value: float) -> None:
        super().progress(value)
        percent = math.floor(self.job.progress * 100)
        if percent != self._percent:
            self._percent = percent
            frame(self._frames, {"event": "progress", "value": round(self.job.progress, 4)})

    @property
    def workdir(self):
        raise JobError("INTERNAL", NO_CHILD)

    def popen(self, argv: list[str], **kw):
        raise JobError("INTERNAL", NO_CHILD)


def read_request(fd: int, limit: int) -> bytes | None:
    """The first line on `fd`, without its end; None when the input ends (or fails) before a whole line arrived."""
    buf = bytearray()
    while True:
        nl = buf.find(b"\n")
        if nl != -1:
            if nl > limit:
                raise Refused("the request line is too long")
            return bytes(buf[:nl]).rstrip(b"\r")
        if len(buf) > limit:
            raise Refused("the request line is too long")
        try:
            chunk = os.read(fd, 65536)
        except OSError:
            return None
        if not chunk:
            return None
        buf += chunk


def parse_request(line: bytes) -> tuple[str, str, dict, int]:
    from .app import BadRequest, validate_job

    try:
        body = json.loads(line)
    except Exception:  # noqa: BLE001 - any reason (ValueError, RecursionError for a line nested too deeply, ...)
        raise Refused("the request must be one JSON object on one line") from None
    if not isinstance(body, dict):
        raise Refused("the request must be one JSON object on one line")
    if body.get("type") != JOB_TYPE:
        raise Refused(f"type must be {JOB_TYPE}")
    try:
        _type, input_, output, params = validate_job(body)
    except BadRequest as e:
        raise Refused(str(e)) from None
    parent = body.get("parent")
    if isinstance(parent, bool) or not isinstance(parent, int) or parent <= 0:
        raise Refused("parent must be the process id of the process that started this one")
    return input_, output, params, parent


# Taken by whichever ends the process once the job runs, and never given back: the life line (exit 70) or the last
# frame (written whole and flushed, then exit 0). So a whole last frame comes with 0, and a 70 from a life line that
# got the lock with no last frame. When the life line cannot get it within LIFE_LINE_GRACE_S (the last frame is being
# written and not read), it ends the process itself: 0 if the frame is marked whole, else 70 (the frame cut).
_THE_END = threading.Lock()
# Set by the main thread once the last frame is written whole and flushed, just before its exit with 0.
_LAST_FRAME_WHOLE = threading.Event()
_exit = os._exit  # the ends of the process (a name of the module's own, so that tests can watch them)
# How long the life line's end waits for a last frame that is being written: so the process is gone at most about
# this long after its standard input ended, whatever the reader of its standard output does.
LIFE_LINE_GRACE_S = 1.0


def watch_life_line(fd: int) -> None:
    """Blocks on the life line; its end ends the process at once with 70 (no clean shutdown: nothing is worth
    keeping), unless the last frame is being written: then it waits up to LIFE_LINE_GRACE_S for that frame, and ends
    the process with 0 if the frame was written whole and flushed, else with 70 (the frame cut or unread)."""
    try:
        while os.read(fd, 4096):
            pass
    except OSError:
        pass
    if _THE_END.acquire(timeout=LIFE_LINE_GRACE_S):
        code = EXIT_PARENT_GONE  # the last frame has not been begun, and now never will be
    else:  # the main thread holds the lock: it is writing the last frame
        code = 0 if _LAST_FRAME_WHOLE.is_set() else EXIT_PARENT_GONE
    _exit(code)


def send_last_frame(frames, body: dict) -> None:
    """Writes the last frame (`done` or `failed`) whole, flushes it and ends the process with exit 0; never returns."""
    text = json.dumps(body, ensure_ascii=True) + "\n"
    for stream in (sys.stdout, sys.stderr):  # stray library output still buffered goes to the logs first
        try:
            stream.flush()
        except Exception:  # noqa: BLE001
            pass
    _THE_END.acquire()
    try:
        frames.write(text)
        frames.flush()
    except OSError:  # the reader is gone: the frame did not arrive whole
        _exit(EXIT_PARENT_GONE)
    else:
        _LAST_FRAME_WHOLE.set()
        _exit(0)


def main() -> int:
    # 1. Hardening first.
    harden()
    # 2. Descriptors: the frames go on a private copy of 1; 1 becomes 2, so a library's stray print lands in the
    #    logs; the life line is a private copy of 0, and 0 becomes /dev/null.
    sys.stdout.flush()
    frames = os.fdopen(os.dup(1), "w", encoding="ascii", buffering=1)
    os.dup2(2, 1)
    life = os.dup(0)
    devnull = os.open(os.devnull, os.O_RDONLY)
    os.dup2(devnull, 0)
    os.close(devnull)
    try:
        # 3. No token: this process serves nothing.
        if any(k.upper() == TOKEN_ENV for k in os.environ):
            raise Refused(f"an access token was found in the environment ({TOKEN_ENV}); a one-job process takes none")
        # 4. The request.
        from .app import MAX_BODY

        line = read_request(life, MAX_BODY)
        if line is None:
            os._exit(EXIT_PARENT_GONE)  # the parent died before the request
        input_, output, params, parent = parse_request(line)
    except Refused as e:
        send_frame_or_end(frames, {"event": "refused", "error": {"code": "INVALID_REQUEST", "message": str(e)}})
        return EXIT_REFUSED
    if sys.platform.startswith("linux") and os.getppid() != parent:
        os._exit(EXIT_PARENT_GONE)  # the parent died before PR_SET_PDEATHSIG was set
    # 5. The life line.
    threading.Thread(target=watch_life_line, args=(life,), name="life-line", daemon=True).start()
    # 6. Logs, then the acceptance.
    level = os.environ.get("AO_WORKER_LOG_LEVEL", "INFO").upper()
    logging.basicConfig(level=level if isinstance(logging.getLevelName(level), int) else "INFO", stream=sys.stderr,
                        format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    send_frame_or_end(frames, {"event": "accepted", "pid": os.getpid()})
    # 7. The job.
    from . import transcribe

    job = Job(id=str(uuid.uuid4()), type=JOB_TYPE, input=input_, output=output, params=params)
    job.status = "running"
    ctx = OneJobContext(job, frames)
    log.info("one-job process: job %s accepted", job.id)
    # 8. Run it as the worker runs a job, and send its end (the process ends there, with exit 0).
    status, result, error = execute(job, transcribe.run, ctx, True)
    if status == "done":
        end = {"event": "done", "result": result}
    else:
        end = {"event": "failed", "error": error or {"code": "INTERNAL", "message": f"cancelled in {JOB_TYPE}"}}
    send_last_frame(frames, end)
    return 0  # not reached: send_last_frame ends the process


if __name__ == "__main__":
    sys.exit(main())
