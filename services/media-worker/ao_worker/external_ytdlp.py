"""Install and stage the official yt-dlp release for verified external storage."""

from __future__ import annotations

import os
import shutil
import stat
import tempfile
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import TYPE_CHECKING

from . import download
from .download_storage import check_private_volume
from .external_tool_receipts import ArtifactIntegrityError, ArtifactPin, ArtifactStore, ReceiptError, ReceiptMissingError, ToolReceipts
from .jobs import JobCancelled, JobError

if TYPE_CHECKING:
    from .external_tool_install import InstallStore

_COMPONENT = "yt-dlp"


def install_external_ytdlp(
    store: InstallStore,
    receipts: ToolReceipts,
    private_temp: Path,
    progress: Callable[[int], None],
    cancelled: Callable[[], bool],
) -> str:
    """Install or update on explicit request using the official tag/checksum pair."""
    if store.component != "tools":
        raise ReceiptError("Tool receipts require a verified tools directory.")
    check_private_volume(private_temp)
    info = private_temp.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o700:
        raise ReceiptError("Tool archives require a private local directory.")

    from .tools import SPACE_MARGIN

    def check_cancelled() -> None:
        if cancelled():
            raise JobCancelled()

    def check_space(needed: int = 0) -> None:
        _, available = store.volume_space()
        if available < needed + SPACE_MARGIN or shutil.disk_usage(private_temp).free < SPACE_MARGIN:
            raise JobError("TOOL_WRITE_FAILED", "there is not enough space on the disk to install this tool")

    check_cancelled()
    store.volume_space()  # Establish that the enrolled drive is available before the network lookup.
    tag = download._official_ytdlp_tag(cancelled)
    if _current_is_healthy(store, receipts, tag, check_cancelled):
        return tag
    check_space()
    check_cancelled()
    with tempfile.TemporaryDirectory(prefix=".yt-dlp-", dir=private_temp) as download_dir:
        directory = Path(download_dir)
        release = download._ytdlp_release(cancelled, private_temp=directory, tag=tag)
        check_cancelled()
        artifact = directory / release.asset
        size = download._fetch_ytdlp_asset(release, artifact, progress, cancelled)
        if not 0 < size <= download.YTDLP_MAX_BYTES:
            raise download.ToolError("TOOL_CHECKSUM_MISMATCH", "the download does not match its published checksum, so it was not used")
        check_cancelled()
        check_space(size)
        pin = ArtifactPin(f"{release.asset}-{release.tag}", size, release.sha256)
        with artifact.open("rb") as source:
            receipts.install(_COMPONENT, store, {pin: source}, check_cancelled=check_cancelled)
    return release.tag


def _current_is_healthy(
    store: ArtifactStore, receipts: ToolReceipts, tag: str, check_cancelled: Callable[[], None],
) -> bool:
    check_cancelled()
    try:
        pin, installed_tag = ytdlp_receipt(store, receipts)
        if installed_tag != tag:
            return False
        receipts.verify(_COMPONENT, store, expected_pins=(pin,), check_cancelled=check_cancelled)
    except (ReceiptMissingError, ArtifactIntegrityError, FileNotFoundError):
        return False
    return True


def ytdlp_receipt(store: ArtifactStore, receipts: ToolReceipts) -> tuple[ArtifactPin, str]:
    """Read the current platform's release pin and tag from its local receipt."""
    pins = receipts.pins(_COMPONENT, store)
    asset_prefix = f"{download.ytdlp_asset_name()}-"
    if len(pins) != 1:
        raise ReceiptError("Expected one verified yt-dlp artifact.")
    (pin,) = pins
    tag = pin.name.removeprefix(asset_prefix)
    if not pin.name.startswith(asset_prefix) or not download._TAG_RE.fullmatch(tag) or not 0 < pin.size <= download.YTDLP_MAX_BYTES:
        raise ReceiptError("Invalid yt-dlp release receipt.")

    return pin, tag


@contextmanager
def stage_external_ytdlp(store: ArtifactStore, receipts: ToolReceipts) -> Iterator[tuple[Path, str]]:
    """Yield only the current platform's verified local executable and its release tag."""
    pin, tag = ytdlp_receipt(store, receipts)
    # Require the same pins again so concurrent receipt replacement cannot switch the checked release.
    with receipts.stage(_COMPONENT, store, expected_pins=(pin,)) as directory:
        executable = directory / pin.name
        executable.chmod(0o700)
        yield executable, tag
