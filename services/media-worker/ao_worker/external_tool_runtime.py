"""Materialize a static tool from verified receipts without executing it."""

from __future__ import annotations

import os
import stat
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

from . import unpack
from .external_tool_install import static_plan
from .external_tool_receipts import ArtifactStore, ToolReceipts
from .toolpins import Component, Download


def _destination(root: Path, name: str) -> Path:
    return root / Path(*unpack.safe_relative(name).parts)


def _materialize(download: Download, artifact: Path, runtime: Path) -> None:
    if download.save_as:
        target = _destination(runtime, download.save_as)
        target.parent.mkdir(parents=True, exist_ok=True)
        if os.path.lexists(target):
            raise unpack._unsafe("it contains the same file twice")
        os.rename(artifact, target)
    elif download.extract:
        unpack.extract_zip(artifact, runtime, members=dict(download.extract), max_bytes=download.unpacked)
    else:
        unpack.extract_zip(artifact, runtime, under=download.extract_all_under, max_bytes=download.unpacked)


@contextmanager
def stage_static_tool(component: Component, store: ArtifactStore, receipts: ToolReceipts) -> Iterator[Path]:
    """Yield a private tool directory until the caller has finished with its last child process.

    The worker uses exact paths from this directory, such as the sibling ffmpeg
    and ffprobe executables or the gallery-dl module tree. This does not change
    the process search path.
    """
    plan = static_plan(component)
    with receipts.stage(component.id, store, expected_pins=(pin for _, pin in plan)) as staging:
        runtime = staging / "runtime"
        runtime.mkdir(mode=0o700)
        for download, pin in plan:
            _materialize(download, staging / pin.name, runtime)
        for name in component.executables:
            path = _destination(runtime, name)
            if not os.path.lexists(path) or not stat.S_ISREG(path.lstat().st_mode):
                raise unpack._unsafe("an expected file is missing from it")
            path.chmod(0o700)
        yield runtime
