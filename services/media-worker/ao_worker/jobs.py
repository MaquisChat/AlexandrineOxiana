"""In-memory job queue: at most MAX_RUNNING jobs at once, cancellable, child processes in their own group.

The Node side owns persistence; a restarted worker starts with no jobs.
"""
from __future__ import annotations

import logging
import os
import shutil
import signal
import subprocess
import sys
import threading
import time
import uuid
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

log = logging.getLogger("ao_worker.jobs")

MAX_RUNNING = 2
KILL_GRACE_SEC = 3.0

JOB_TYPES = ("audio.transcribe", "capture.download", "image.proxy", "video.proxy", "pdf.ocr")
# Installing, updating and removing an optional tool (tools.py); started by POST /tools/<id>/<action>, not /jobs.
TOOL_JOB_TYPES = ("tool.install", "tool.update", "tool.remove")
TERMINAL = ("done", "failed", "cancelled")
# A finished job is forgotten once its terminal state was fetched, or this long after it ended. FR-863: a media job
# (`keep_until_acknowledged`) is kept, its result included, until one cancel reaches the worker: an answer lost on its
# way can be asked for again. That cancel drops the result; the request after it, or this bound, forgets the job.
RETAIN_FINISHED_SEC = 600.0

# Environment a child tool may inherit (everything else, the API token included, is withheld).
CHILD_ENV_NAMES = frozenset({
    "PATH", "HOME", "USER", "LOGNAME", "USERPROFILE", "LANG", "LANGUAGE", "TZ",
    "SYSTEMROOT", "SystemRoot", "WINDIR", "windir", "COMSPEC", "PATHEXT", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA",
    "DBUS_SESSION_BUS_ADDRESS",  # browser cookie decryption via the desktop keyring
    "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "no_proxy", "all_proxy",
    "SSL_CERT_FILE", "SSL_CERT_DIR", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE",
    "TESSDATA_PREFIX",
})
CHILD_ENV_PREFIXES: tuple[str, ...] = ("LC_", "XDG_")
# Forced to "1" in every child tool's environment, any other spelling removed first (FR-872, FR-875, FR-876).
OFF_SWITCHES = ("ORT_DISABLE_TELEMETRY", "HF_HUB_OFFLINE", "HF_HUB_DISABLE_TELEMETRY", "DENO_NO_UPDATE_CHECK")


def child_env(tmpdir: str | None = None) -> dict[str, str]:
    """The allowlisted environment for a child tool, with TMPDIR/TEMP/TMP set to `tmpdir`."""
    env = {k: v for k, v in os.environ.items() if k in CHILD_ENV_NAMES or k.startswith(CHILD_ENV_PREFIXES)}
    env.pop("AO_WORKER_TOKEN", None)
    # FR-872: a tool that loads onnxruntime must not report usage to an outside host, whatever came from outside.
    # FR-875/FR-876: nor reach the speech library's hub (downloads, usage requests), nor let deno check for an update.
    for k in [k for k in env if k.upper() in OFF_SWITCHES]:
        del env[k]
    env.update(dict.fromkeys(OFF_SWITCHES, "1"))
    if tmpdir:
        env.update(TMPDIR=tmpdir, TEMP=tmpdir, TMP=tmpdir)
    return env


class JobError(Exception):
    """A job failure with a stable code. `message` and `detail` must not contain user file paths or full URLs."""

    def __init__(self, code: str, message: str, detail: str | None = None, tool: str | None = None,
                 platform_reason: str | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.detail = detail
        # The optional tool (tools.py catalogue id) the failure is about, e.g. TOOL_NOT_INSTALLED.
        self.tool = tool
        # The platform's own words for why it refused (download.platform_reason), links removed.
        self.platform_reason = platform_reason

    def to_json(self) -> dict:
        return {"code": self.code, "message": self.message, **({"detail": self.detail} if self.detail else {}),
                **({"tool": self.tool} if self.tool else {}),
                **({"platformReason": self.platform_reason} if self.platform_reason else {})}


class JobCancelled(Exception):
    pass


@dataclass
class Job:
    id: str
    type: str
    input: str
    output: str
    params: dict
    status: str = "queued"
    progress: float = 0.0
    result: dict | None = None
    error: dict | None = None
    created: float = field(default_factory=time.time)
    finished: float | None = None
    workdir: str | None = None
    spawned: bool = False
    cancel_event: threading.Event = field(default_factory=threading.Event)
    procs: list = field(default_factory=list)
    lock: threading.Lock = field(default_factory=threading.Lock)

    def to_json(self) -> dict:
        out: dict[str, Any] = {"id": self.id, "type": self.type, "status": self.status, "progress": round(self.progress, 4)}
        if self.result is not None:
            out["result"] = self.result
        if self.error is not None:
            out["error"] = self.error
        return out


class JobContext:
    """What a handler gets: progress reporting, cancellation checks and process spawning."""

    def __init__(self, job: Job):
        self.job = job

    @property
    def cancelled(self) -> bool:
        return self.job.cancel_event.is_set()

    def check_cancelled(self) -> None:
        if self.cancelled:
            raise JobCancelled()

    def progress(self, value: float) -> None:
        self.job.progress = max(self.job.progress, min(1.0, max(0.0, float(value))))

    @property
    def workdir(self) -> Path:
        """Private (0700) scratch folder next to the output, `.work-<job id>`; removed when the job ends.

        Child processes get it as TMPDIR/TEMP/TMP, so their temporary copies of (decrypted) inputs
        never land in the system temp folder.
        """
        with self.job.lock:
            if self.job.workdir is None:
                d = Path(self.job.output).parent / f".work-{self.job.id}"
                # Here and in every job: only the last folder is made, inside one that is there. The output lies in the
                # library, and a library that was moved meanwhile must not get its old folder back (FR-1165).
                d.parent.mkdir(exist_ok=True)
                d.mkdir(mode=0o700, exist_ok=True)
                if os.name != "nt":
                    os.chmod(d, 0o700)
                self.job.workdir = str(d)
            return Path(self.job.workdir)

    def popen(self, argv: list[str], **kw) -> subprocess.Popen:
        """Starts a child in its own process group (killed as a group on cancel), with an allowlisted
        environment (never the API token) whose temp folder is the job's workdir."""
        self.check_cancelled()
        env = child_env(str(self.workdir))
        env.update(kw.pop("extra_env", None) or {})
        kw.setdefault("env", env)
        if os.name == "nt":
            kw.setdefault("creationflags", subprocess.CREATE_NEW_PROCESS_GROUP)
        else:
            kw.setdefault("start_new_session", True)
        p = subprocess.Popen(argv, **kw)
        with self.job.lock:
            self.job.spawned = True
            self.job.procs.append(p)
            cancelled = self.job.cancel_event.is_set()
        if cancelled:
            kill_tree(p)
        return p

    def wait(self, p: subprocess.Popen) -> int:
        """Waits for a child; raises JobCancelled when the job was cancelled meanwhile."""
        rc = p.wait()
        with self.job.lock:
            if p in self.job.procs:
                self.job.procs.remove(p)
        self.check_cancelled()
        return rc


def kill_tree(p: subprocess.Popen) -> None:
    """Terminates a child's whole process group, then kills what is left after a grace period."""
    if p.poll() is not None and os.name == "nt":
        return
    if os.name == "nt":
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(p.pid)], capture_output=True)
        return
    try:
        pgid = os.getpgid(p.pid)
    except ProcessLookupError:
        pgid = p.pid  # leader exited; its group may still have members
    try:
        os.killpg(pgid, signal.SIGTERM)
    except ProcessLookupError:
        return

    def _reap():
        deadline = time.monotonic() + KILL_GRACE_SEC
        while time.monotonic() < deadline:
            try:
                os.killpg(pgid, 0)
            except ProcessLookupError:
                return
            p.poll()
            time.sleep(0.05)
        try:
            os.killpg(pgid, signal.SIGKILL)
        except ProcessLookupError:
            pass

    threading.Thread(target=_reap, daemon=True).start()


Handler = Callable[[Job, JobContext], dict]


class JobManager:
    def __init__(self, handlers: dict[str, Handler], max_running: int = MAX_RUNNING, cancel_after_return: bool = True,
                 keep_until_acknowledged: bool = False):
        # cancel_after_return: a job whose handler finished although a cancel was asked for is still
        # recorded as cancelled (media jobs: their output is discarded). False for tool installs: an
        # install that completed is installed, whatever arrived after its last cancel check.
        self.cancel_after_return = cancel_after_return
        # keep_until_acknowledged (FR-863; the media jobs of the worker): a finished job stays, result included, until a
        # cancel reaches it (see `get` and `cancel`). Off: it is forgotten at the request that answers its end.
        self.keep_until_acknowledged = keep_until_acknowledged
        self.handlers = handlers
        self.max_running = max_running
        self.jobs: dict[str, Job] = {}
        self.queue: deque[Job] = deque()
        self.running = 0
        self.cond = threading.Condition()
        self._stop = False

    def submit(self, type_: str, input_: str, output: str, params: dict) -> Job:
        job = Job(id=str(uuid.uuid4()), type=type_, input=input_, output=output, params=params)
        with self.cond:
            self._evict_old()
            self.jobs[job.id] = job
            self.queue.append(job)
            log.info("job %s queued type=%s", job.id, type_)
            self._dispatch()
        return job

    def get(self, job_id: str) -> Job | None:
        """The job; a finished job is forgotten once it has been fetched (and RETAIN_FINISHED_SEC after it ended).

        FR-863: a manager that keeps forgets it at the fetch only when a cancel was asked for it; otherwise the job
        stays, result included, and every later fetch answers the same.
        """
        with self.cond:
            self._evict_old()
            job = self.jobs.get(job_id)
            if job is not None and job.status in TERMINAL and (not self.keep_until_acknowledged or job.cancel_event.is_set()):
                del self.jobs[job_id]
            return job

    def _evict_old(self) -> None:
        now = time.time()
        for jid in [j.id for j in self.jobs.values() if j.finished is not None and now - j.finished > RETAIN_FINISHED_SEC]:
            del self.jobs[jid]

    def cancel(self, job_id: str) -> Job | None:
        with self.cond:
            self._evict_old()
            job = self.jobs.get(job_id)
            if job is None:
                return None
            if job.status == "queued":
                self.queue.remove(job)
                job.status = "cancelled"
                job.finished = time.time()
                job.cancel_event.set()
                log.info("job %s cancelled while queued", job.id)
                return job
            if job.status != "running":
                if not self.keep_until_acknowledged:
                    return job
                # FR-863: the job had ended and was kept: this cancel is where its result goes. A bare record takes
                # its place (nothing of the job's content: no result, no paths, no parameters), which the next fetch
                # forgets, as it forgets any cancelled job. The old object is left as it is: a request that fetched
                # it a moment ago may still be writing its answer.
                bare = Job(id=job.id, type=job.type, input="", output="", params={},
                           status="cancelled" if job.status == "done" else job.status, progress=job.progress,
                           error=job.error, created=job.created, finished=job.finished)
                bare.cancel_event.set()
                self.jobs[job_id] = bare
                log.info("job %s acknowledged", job.id)
                return bare
            # Set under the manager's lock, as `_run` writes the job's end under it: a cancel finds the job either
            # running (then `_run` sees it and sets no result) or ended (above).
            job.cancel_event.set()
        with job.lock:
            procs = list(job.procs)
        for p in procs:
            kill_tree(p)
        log.info("job %s cancel requested", job.id)
        return job

    def shutdown(self, timeout: float = KILL_GRACE_SEC + 2) -> None:
        """Cancels every job and waits (bounded) for running ones to end, so their children are reaped."""
        with self.cond:
            self._stop = True
            ids = [j.id for j in self.jobs.values() if j.status in ("queued", "running")]
        for i in ids:
            self.cancel(i)
        with self.cond:
            self.cond.wait_for(lambda: self.running == 0, timeout)

    # ---- internals ----

    def _dispatch(self) -> None:
        """Starts queued jobs while a slot is free. Caller holds self.cond."""
        while not self._stop and self.queue and self.running < self.max_running:
            job = self.queue.popleft()
            job.status = "running"
            self.running += 1
            threading.Thread(target=self._run, args=(job,), name=f"job-{job.id}", daemon=True).start()

    def _run(self, job: Job) -> None:
        ctx = JobContext(job)
        log.info("job %s running type=%s", job.id, job.type)
        status, result, error = "failed", None, None
        try:
            # The handler is looked up inside `execute`, as before: a missing one is a failed job, not a dead thread.
            status, result, error = execute(job, lambda j, c: self.handlers[j.type](j, c), ctx, self.cancel_after_return)
        finally:
            with job.lock:
                procs = list(job.procs)
            for p in procs:
                if p.poll() is None:
                    kill_tree(p)
            # Scratch files go before the terminal state is visible.
            _remove_workdir(job, delayed=job.spawned and status != "done")
            with self.cond:
                # FR-863: a cancel that came after the handler's last look (see `execute`) still ends a media job
                # cancelled, without its result: the job's end is written under the lock a cancel is registered under.
                if status == "done" and self.cancel_after_return and job.cancel_event.is_set():
                    status = "cancelled"
                    log.info("job %s cancelled", job.id)
                if status == "done":
                    job.result = result
                    job.progress = 1.0
                elif status == "failed":
                    job.error = error
                job.finished = time.time()
                job.status = status
                self.running -= 1
                self._dispatch()
                self.cond.notify_all()


def execute(job: Job, handler: Handler, ctx: JobContext, cancel_after_return: bool) -> tuple[str, dict | None, dict | None]:
    """Runs one job's handler and maps its end to `(status, result, error)`: the worker's `_run` and the one-job
    process (one_job.py) end a job the same way. An error's text never carries the exception's own words."""
    status, result, error = "failed", None, None
    try:
        result = handler(job, ctx)
        if job.cancel_event.is_set() and cancel_after_return:
            raise JobCancelled()
        status = "done"
        log.info("job %s done", job.id)
    except JobCancelled:
        status = "cancelled"
        log.info("job %s cancelled", job.id)
    except JobError as e:
        if job.cancel_event.is_set():
            status = "cancelled"
        else:
            error = e.to_json()
            log.warning("job %s failed code=%s", job.id, e.code)
    except Exception as e:  # noqa: BLE001 - any handler bug is a failed job, never a crashed worker
        if job.cancel_event.is_set():
            status = "cancelled"
        else:
            error = {"code": "INTERNAL", "message": f"{type(e).__name__} in {job.type}"}
            log.error("job %s failed with %s", job.id, type(e).__name__)
    return status, result, error


def _remove_workdir(job: Job, delayed: bool) -> None:
    """Removes the job's workdir now, and again once killed process groups are surely gone."""
    if not job.workdir:
        return
    shutil.rmtree(job.workdir, ignore_errors=True)
    if delayed:
        def later() -> None:
            time.sleep(KILL_GRACE_SEC + 0.5)
            shutil.rmtree(job.workdir, ignore_errors=True)

        threading.Thread(target=later, daemon=True).start()


def python_executable() -> str:
    return sys.executable
