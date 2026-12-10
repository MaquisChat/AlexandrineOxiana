"""Produce a complete offline model cache inside an owned transcription job."""
from __future__ import annotations

import ctypes
import errno
import os
import sys
from collections.abc import Callable
from pathlib import Path

from .jobs import JobCancelled
from .model_stage import (
    ArtifactReader,
    JobStage,
    ModelReceipt,
    _new_stage,
    _no_space,
    _open_private_dir,
    _unavailable,
    _verified_model,
)
from .toolpins import model_folder


def _publish_cache(source: str, job_fd: int) -> None:
    if sys.platform == "darwin":
        symbol, no_replace = "renameatx_np", 0x00000004  # Darwin RENAME_EXCL
    elif sys.platform == "linux":
        symbol, no_replace = "renameat2", 1  # Linux RENAME_NOREPLACE
    else:
        raise OSError(errno.ENOTSUP, "exclusive model cache publication is unavailable")
    libc = ctypes.CDLL(None, use_errno=True)
    rename = getattr(libc, symbol, None)
    if rename is None:
        raise OSError(errno.ENOTSUP, "exclusive model cache publication is unavailable")
    rename.argtypes = (ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint)
    rename.restype = ctypes.c_int
    if rename(job_fd, os.fsencode(source), job_fd, b"models", no_replace) != 0:
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error))


def prepare_model(
    model: str,
    receipt: ModelReceipt,
    artifacts: ArtifactReader,
    job: JobStage,
    *,
    cancelled: Callable[[], bool] | None = None,
) -> Path:
    """Publish `models/` under the existing private job directory.

    The caller supplies a live job directory from the app's local staging
    root. It owns the published directory until the transcription process
    exits and removes the job directory on failure, cancellation, or exit.
    The child receives only this cache root, never the external config.
    """
    with _verified_model(model, receipt, artifacts, job, cancelled=cancelled) as (snapshot, snapshot_fd):
        name = model_folder(model)
        try:
            with _new_stage(job, ".model-prepare") as (pending, pending_fd):
                # Exclusive pending directory serializes publication for this job.
                try:
                    os.stat("models", dir_fd=job._job, follow_symlinks=False)
                except FileNotFoundError:
                    pass
                else:
                    raise _unavailable(model)
                os.mkdir(name, mode=0o700, dir_fd=pending_fd)
                with _open_private_dir(name, pending_fd) as cache_fd:
                    os.mkdir("snapshots", mode=0o700, dir_fd=cache_fd)
                    os.mkdir("refs", mode=0o700, dir_fd=cache_fd)
                    with _open_private_dir("snapshots", cache_fd) as snapshots:
                        if not os.path.samestat(os.fstat(snapshot_fd), snapshot.lstat()):
                            raise OSError(errno.ESTALE, "model stage directory changed")
                        os.rename(snapshot.name, receipt.revision, src_dir_fd=job._job, dst_dir_fd=snapshots)
                        if not os.path.samestat(
                            os.fstat(snapshot_fd), os.stat(receipt.revision, dir_fd=snapshots, follow_symlinks=False),
                        ):
                            raise OSError(errno.ESTALE, "model stage directory changed")
                    with _open_private_dir("refs", cache_fd) as refs:
                        fd = os.open("main", os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=refs)
                        with os.fdopen(fd, "w", encoding="ascii") as file:
                            file.write(receipt.revision)
                if cancelled and cancelled():
                    raise JobCancelled()
                job._check()
                if not os.path.samestat(os.fstat(pending_fd), pending.lstat()):
                    raise OSError(errno.ESTALE, "model cache directory changed")
                _publish_cache(pending.name, job._job)
        except OSError as exc:
            if exc.errno in (errno.ENOSPC, errno.EDQUOT):
                raise _no_space() from None
            raise _unavailable(model) from None
    return job.path / "models"
