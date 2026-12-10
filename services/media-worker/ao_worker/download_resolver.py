"""Bound external catalogue reads and job-scoped, verified executable copies."""
from __future__ import annotations

import os
import subprocess
import threading
from collections.abc import Iterator
from contextlib import ExitStack, contextmanager
from contextvars import ContextVar
from pathlib import Path
from typing import TYPE_CHECKING

from . import download_config, toolpins
from .download_storage import ArtifactDirectory, open_storage
from .external_model_receipts import ModelReceipts
from .external_tool_install import static_plan
from .external_tool_receipts import ToolReceipts
from .external_tool_runtime import stage_static_tool
from .jobs import Handler, Job, JobContext, JobError, KILL_GRACE_SEC, MAX_RUNNING, child_env

if TYPE_CHECKING:
    from .tools import Status

UNAVAILABLE = "The download folder is unavailable. Reconnect the drive or choose another folder."


@contextmanager
def _store(role: str) -> Iterator[ArtifactDirectory]:
    config = download_config.current()
    if config.mode != "external":
        raise OSError(UNAVAILABLE)
    with open_storage(config.location, role) as store:
        yield store


def store_available(role: str) -> bool:
    try:
        with _store(role):
            return True
    except (OSError, ValueError):
        return False


def component_status(c: toolpins.Component) -> Status:
    """Read trusted receipt and current generation sizes; verify content again before use."""
    from .tools import Status

    config = download_config.current()
    try:
        with _store(c.root) as store:
            if c.kind == "model":
                model = c.id.removeprefix("model-")
                receipt = ModelReceipts(config.receipt_root).read(model, store)
                generations = receipt.generations
                sizes = {name: size for name, _, size in toolpins.MODEL_PINS[model][1]}
                version = receipt.revision[:7]
            else:
                receipts = ToolReceipts(config.receipt_root)
                if c.kind == "ytdlp":
                    from .external_ytdlp import ytdlp_receipt
                    pin, version = ytdlp_receipt(store, receipts)
                    pins = (pin,)
                else:
                    pins = tuple(pin for _, pin in static_plan(c))
                    version = c.version
                _, generations = receipts.pinned_generations(c.id, store, expected_pins=pins)
                sizes = {pin.name: pin.size for pin in pins}
            for name, generation in generations.items():
                with store.open_file(generation) as file:
                    if os.fstat(file.fileno()).st_size != sizes[name]:
                        return Status(True, False, "managed", version)
            return Status(True, True, "managed", version)
    except (OSError, ValueError, JobError):
        return Status()


class _Runtime(JobContext):
    """Track each process group that can still use the local stage."""

    def __init__(self, job: Job):
        super().__init__(job)
        self.stages = ExitStack()
        self.components: dict[str, tuple[Path | None, str | None]] = {}
        self.groups: set[subprocess.Popen] = set()

    def component(self, component: str) -> tuple[Path | None, str | None]:
        if component not in self.components:
            self.check_cancelled()
            try:
                with _store("tools") as store:
                    receipts = ToolReceipts(download_config.current().receipt_root)
                    if component == "yt-dlp":
                        from .external_ytdlp import stage_external_ytdlp
                        result = self.stages.enter_context(stage_external_ytdlp(store, receipts))
                    else:
                        c = toolpins.COMPONENTS[component]
                        result = self.stages.enter_context(stage_static_tool(c, store, receipts)), c.version
            except (OSError, ValueError, JobError):
                result = None, None
            self.components[component] = result
        return self.components[component]

    def popen(self, argv: list[str], **kw) -> subprocess.Popen:
        env = child_env(str(self.workdir))
        env.pop("TESSDATA_PREFIX", None)
        env["PATH"] = os.devnull  # An empty PATH would search the current directory.
        env.update(kw.pop("extra_env", {}))
        proc = super().popen(argv, env=env, **kw)
        self.groups.add(proc)
        return proc

    def wait(self, proc: subprocess.Popen) -> int:
        try:
            return super().wait(proc)
        finally:
            if not _group_exists(proc.pid):
                self.groups.discard(proc)

    def group_present(self) -> bool:
        return any(_group_exists(proc.pid) for proc in self.groups)


def _group_exists(pid: int) -> bool:
    try:
        os.killpg(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        # A reused number can belong to someone else. Only defer disposal.
        return True


class _StageOwners:
    """Share one cap across active jobs and stages awaiting process-group exit."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.active = 0
        self.retained: set[_Runtime] = set()
        self.timer: threading.Timer | None = None

    def _collect(self) -> None:
        for runtime in tuple(self.retained):
            if not runtime.group_present():
                runtime.stages.close()
                self.retained.remove(runtime)

    def _after_grace(self) -> None:
        with self.lock:
            self.timer = None
            self._collect()  # One deferred check; later job admissions also collect.

    def reserve(self) -> None:
        with self.lock:
            self._collect()
            if self.active + len(self.retained) >= MAX_RUNNING:
                raise JobError("TOOL_UNAVAILABLE", UNAVAILABLE)
            self.active += 1

    def finish(self, runtime: _Runtime) -> None:
        with self.lock:
            self.active -= 1
            if not runtime.group_present():
                runtime.stages.close()
                return
            # JobManager owns cancellation. After a leader is reaped its numeric ID
            # can be reused; a group with that ID can only keep the stage alive.
            self.retained.add(runtime)
            if self.timer is None:
                self.timer = threading.Timer(KILL_GRACE_SEC + 0.5, self._after_grace)
                self.timer.daemon = True
                self.timer.start()


_owners = _StageOwners()


_runtime: ContextVar[_Runtime | None] = ContextVar("verified_download_runtime", default=None)


def staged(component: str) -> tuple[Path | None, str | None]:
    runtime = _runtime.get()
    return runtime.component(component) if runtime else (None, None)


def with_runtime(handler: Handler) -> Handler:
    """Used only by the long-lived worker's capture, OCR and video handlers."""
    def run(job: Job, ctx: JobContext) -> dict:
        if download_config.current().mode == "internal":
            return handler(job, ctx)
        _owners.reserve()
        runtime = _Runtime(job)
        token = _runtime.set(runtime)
        try:
            return handler(job, runtime)
        finally:
            _runtime.reset(token)
            _owners.finish(runtime)
    return run
