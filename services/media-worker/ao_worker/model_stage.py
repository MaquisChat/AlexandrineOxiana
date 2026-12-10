"""Stage a pinned model from external artifacts in the caller's private job folder."""
from __future__ import annotations

import errno
import hashlib
import os
import re
import secrets
import shutil
import stat
from collections.abc import Callable, Iterator, Mapping
from contextlib import AbstractContextManager, ExitStack, contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO, Protocol

from .fetch import CHUNK
from .jobs import JobCancelled, JobError
from .toolpins import MODEL_PINS
from .tools import SPACE_MARGIN


class ArtifactReader(Protocol):
    """A borrowed, already anchored download directory."""

    @property
    def binding_id(self) -> str: ...

    @property
    def component(self) -> str: ...

    def open_file(self, name: str) -> AbstractContextManager[BinaryIO]: ...


@dataclass(frozen=True)
class ModelReceipt:
    binding_id: str
    revision: str
    generations: Mapping[str, str]


def _private(fd: int) -> os.stat_result:
    info = os.fstat(fd)
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077:
        raise PermissionError(errno.EACCES, "model job directory is not private")
    return info


@contextmanager
def _open_private_dir(path: Path | str, parent: int | None = None) -> Iterator[int]:
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
    try:
        _private(fd)
        yield fd
    finally:
        os.close(fd)


@dataclass(frozen=True)
class JobStage:
    path: Path
    _root: int
    _job: int

    def _check(self) -> None:
        root = _private(self._root)
        job = _private(self._job)
        if (
            self.path.parent.resolve(strict=True) != self.path.parent
            or not os.path.samestat(root, self.path.parent.lstat())
            or not os.path.samestat(job, os.stat(self.path.name, dir_fd=self._root, follow_symlinks=False))
            or job.st_dev != root.st_dev
        ):
            raise OSError(errno.ESTALE, "model job directory changed")


@contextmanager
def open_job_stage(local_root: Path, job_name: str) -> Iterator[JobStage]:
    """Borrow an existing private job directory directly below a trusted local root.

    The job manager supplies a canonical app-controlled local root and its own
    job basename. It must establish local placement and clean up after a killed
    process. Neither value comes from an optional storage setting or UI path.
    """
    if not local_root.is_absolute() or job_name in ("", ".", "..") or Path(job_name).name != job_name:
        raise OSError(errno.EINVAL, "invalid model job directory")
    with _open_private_dir(local_root) as root, _open_private_dir(job_name, root) as job:
        stage = JobStage(local_root / job_name, root, job)
        stage._check()
        yield stage


@contextmanager
def _new_stage(job: JobStage, name: str | None = None) -> Iterator[tuple[Path, int]]:
    name = name or "verified-model-" + secrets.token_hex(16)
    os.mkdir(name, mode=0o700, dir_fd=job._job)
    with _open_private_dir(name, job._job) as fd:
        try:
            yield job.path / name, fd
        finally:
            try:
                entry = os.stat(name, dir_fd=job._job, follow_symlinks=False)
            except FileNotFoundError:
                entry = None
            if entry is not None and os.path.samestat(entry, os.fstat(fd)):
                shutil.rmtree(name, dir_fd=job._job)


def _unavailable(model: str) -> JobError:
    return JobError(
        "MODEL_UNAVAILABLE",
        f"the {model} model on disk is incomplete or damaged; install it again from the Optional tools screen",
        tool=f"speech-{model}",
    )


def _no_space() -> JobError:
    return JobError("TOOL_WRITE_FAILED", "there is not enough space on the disk to install this tool")


def _copy_pinned(
    source: BinaryIO, output: BinaryIO, size: int, sha256: str, cancelled: Callable[[], bool] | None,
) -> bool:
    digest = hashlib.sha256()
    remaining = size
    while True:
        if cancelled and cancelled():
            raise JobCancelled()
        chunk = source.read(min(CHUNK, remaining + 1))
        if not chunk:
            return remaining == 0 and digest.hexdigest() == sha256
        if len(chunk) > remaining:
            return False
        if output.write(chunk) != len(chunk):
            raise OSError(errno.EIO, "short model stage write")
        digest.update(chunk)
        remaining -= len(chunk)


@contextmanager
def _verified_model(
    model: str,
    receipt: ModelReceipt,
    artifacts: ArtifactReader,
    job_stage: JobStage,
    *,
    cancelled: Callable[[], bool] | None = None,
) -> Iterator[tuple[Path, int]]:
    """Yield only a fully verified snapshot; delete it when the consumer leaves.

    The receipt supplies the revision and maps pinned basenames to opaque external
    generation names. The built-in pins alone determine the accepted filenames,
    sizes and hashes. The caller keeps the app-private job folder for the duration
    of this context and owns its cleanup if the process cannot run this context's exit.
    """
    pin = MODEL_PINS.get(model)
    if pin is None:
        raise JobError("INVALID_PARAMS", f"params.model must be one of {', '.join(reversed(MODEL_PINS))}")
    pinned_revision, files = pin
    generations = dict(receipt.generations)
    if (
        artifacts.component != "models"
        or re.fullmatch(r"[0-9a-f]{64}", receipt.binding_id) is None
        or artifacts.binding_id != receipt.binding_id
        or receipt.revision != pinned_revision
        or generations.keys() != {name for name, _, _ in files}
    ):
        raise _unavailable(model)
    if cancelled and cancelled():
        raise JobCancelled()

    try:
        job_stage._check()
        usage = os.fstatvfs(job_stage._job)
        needed = sum(size for _, _, size in files)
        if usage.f_bavail * usage.f_frsize < needed + SPACE_MARGIN:
            raise _no_space()
    except OSError:
        raise _unavailable(model) from None

    with ExitStack() as cleanup:
        try:
            stage, stage_fd = cleanup.enter_context(_new_stage(job_stage))

            def open_output(path: str, flags: int) -> int:
                return os.open(path, flags | os.O_NOFOLLOW, 0o600, dir_fd=stage_fd)

            for name, sha256, size in files:
                with artifacts.open_file(generations[name]) as source, open(name, "xb", opener=open_output) as output:
                    if not _copy_pinned(source, output, size, sha256, cancelled):
                        raise _unavailable(model)
            job_stage._check()
            if not os.path.samestat(_private(stage_fd), stage.lstat()):
                raise OSError(errno.ESTALE, "model stage directory changed")
        except OSError as exc:
            if exc.errno in (errno.ENOSPC, errno.EDQUOT):
                raise _no_space() from None
            raise _unavailable(model) from None
        except ValueError:
            raise _unavailable(model) from None
        yield stage, stage_fd


@contextmanager
def stage_model(
    model: str,
    receipt: ModelReceipt,
    artifacts: ArtifactReader,
    job_stage: JobStage,
    *,
    cancelled: Callable[[], bool] | None = None,
) -> Iterator[Path]:
    """Yield a verified snapshot for the duration of this context."""
    with _verified_model(model, receipt, artifacts, job_stage, cancelled=cancelled) as (stage, _):
        yield stage
