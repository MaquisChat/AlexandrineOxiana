"""Install pinned optional tool archives into an already verified external tools store."""
from __future__ import annotations

import errno
import os
import shutil
import stat
import tempfile
from collections.abc import Callable, Iterator
from contextlib import ExitStack, contextmanager
from pathlib import Path
from typing import TYPE_CHECKING, BinaryIO, Protocol

from . import fetch, toolpins
from .download_storage import check_private_volume
from .external_tool_receipts import ArtifactPin, ArtifactStore, ReceiptError, ToolReceipts
from .jobs import JobCancelled, JobError
from .toolpins import Component, Download, Unavailable

if TYPE_CHECKING:
    from .tools import Progress

DOWNLOAD_FOLDER_UNAVAILABLE = "The download folder is unavailable. Reconnect the drive or choose another folder."


class InstallStore(ArtifactStore, Protocol):
    def volume_space(self) -> tuple[int, int]: ...


def static_plan(component: Component) -> tuple[tuple[Download, ArtifactPin], ...]:
    from .tools import downloads_for

    if toolpins.COMPONENTS.get(component.id) is not component or component.kind != "pinned" or component.root != "tools":
        raise ValueError("expected a built-in static tool component")
    downloads = downloads_for(component)
    if isinstance(downloads, Unavailable):
        raise JobError("TOOL_UNAVAILABLE", downloads.reason)
    if not downloads:
        raise ValueError("static tool has no pinned downloads")
    return tuple((download, ArtifactPin(f"archive-{index}", download.size, download.sha256))
                 for index, download in enumerate(downloads))


@contextmanager
def download_inputs(
    component: Component, plan: tuple[tuple[Download, ArtifactPin], ...], store: InstallStore,
    private_temp: Path, progress: Progress, cancelled: Callable[[], bool],
) -> Iterator[tuple[dict[ArtifactPin, BinaryIO], Callable[[], None]]]:
    """Fetch the admitted plan into anonymous files and close them together."""
    if store.component != component.root:
        raise ReceiptError("Tool receipts require a verified download directory.")
    check_private_volume(private_temp)
    info = private_temp.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o700:
        raise ReceiptError("Tool archives require a private local directory.")

    from .tools import SPACE_MARGIN

    archive_bytes = sum(pin.size for _, pin in plan)
    try:
        external_device, external_free = store.volume_space()
    except OSError as error:
        if error.errno in (errno.ESTALE, errno.ENODEV, errno.ENXIO, errno.EROFS, errno.EACCES):
            raise JobError("TOOL_UNAVAILABLE", DOWNLOAD_FOLDER_UNAVAILABLE) from error
        raise
    # On one volume the anonymous source files and all new generations coexist.
    needed = archive_bytes * (2 if external_device == info.st_dev else 1) + SPACE_MARGIN
    if min(external_free, shutil.disk_usage(private_temp).free) < needed:
        raise JobError("TOOL_WRITE_FAILED", "there is not enough space on the disk to install this tool")

    def check_cancelled() -> None:
        if cancelled():
            raise JobCancelled()

    with ExitStack() as files:
        inputs = {}
        for download, pin in plan:
            check_cancelled()
            archive = files.enter_context(tempfile.TemporaryFile(dir=private_temp))
            fetch.download(download.url, archive.fileno(), sha256=pin.sha256, size=pin.size,
                           hosts=component.hosts, max_bytes=pin.size, progress=progress.add, cancelled=cancelled)
            archive.seek(0)
            inputs[pin] = archive
        check_cancelled()
        yield inputs, check_cancelled


def install_static(component: Component, store: InstallStore, receipts: ToolReceipts, private_temp: Path,
                   progress: Progress, cancelled: Callable[[], bool]) -> None:
    plan = static_plan(component)
    with download_inputs(component, plan, store, private_temp, progress, cancelled) as (inputs, check):
        receipts.install(component.id, store, inputs, check_cancelled=check)
