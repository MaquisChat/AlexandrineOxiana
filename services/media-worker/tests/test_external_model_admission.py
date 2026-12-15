"""Offline admission of the real large-v3 plan, stopping before any transfer."""
import errno
import hashlib
import io
import os
from pathlib import Path
import shutil
from types import SimpleNamespace

import pytest

from ao_worker import download_config, download_storage, fetch, toolpins, tools
from ao_worker.external_tool_receipts import ArtifactPin, ToolReceipts
from conftest import NoNetwork
from test_external_control import action
from test_external_tool_install import setup


class ReachedFetch(Exception):
    """The healthy control stops at the first pinned input."""


def catalogue_entry():
    return next(t for t in tools.catalogue()["tools"] if t["id"] == "speech-large-v3")


UNAVAILABLE = ("TOOL_UNAVAILABLE", "The download folder is unavailable. Reconnect the drive or choose another folder.")
LOW_SPACE = ("TOOL_WRITE_FAILED", "there is not enough space on the disk to install this tool")
WRITE_FAILED = ("TOOL_WRITE_FAILED", "the tool could not be written to the tools folder")


@pytest.mark.parametrize("fault, error, expected", [
    ("wrong-volume", None, UNAVAILABLE),
    ("external-full", None, LOW_SPACE),
    ("private-full", None, LOW_SPACE),
    ("shared-full", None, LOW_SPACE),
    ("early-stale", errno.ESTALE, UNAVAILABLE),
    ("late-stale", errno.ESTALE, UNAVAILABLE),
    ("no-device", errno.ENODEV, UNAVAILABLE),
    ("detached", errno.ENXIO, UNAVAILABLE),
    ("read-only", errno.EROFS, UNAVAILABLE),
    ("external-access", errno.EACCES, UNAVAILABLE),
    ("private-access", errno.EACCES, WRITE_FAILED),
    ("disk-full", errno.ENOSPC, LOW_SPACE),
    ("quota", errno.EDQUOT, LOW_SPACE),
    ("generic-io", errno.EIO, WRITE_FAILED),
    ("private-stale", errno.ESTALE, WRITE_FAILED),
])
def test_large_v3_install_admission(setup, monkeypatch, fault, error, expected):
    location, _, _, receipts, _, requests = setup
    network = NoNetwork(monkeypatch)
    private = receipts.directory
    models = Path(location.folder_path) / "models"
    config = download_config.DownloadConfig("external", location, private)
    monkeypatch.setattr(download_config, "current", lambda: config)

    # Seed a superseded generation without changing the registry or fetching a model.
    old = ArtifactPin("0" * 40 + "-model.bin", 3, hashlib.sha256(b"old").hexdigest())
    with download_storage.open_storage(location, "models") as store:
        model_receipts = ToolReceipts(private, role="models")
        model_receipts.install("model-large-v3", store, {old: io.BytesIO(b"old")})
        model_receipts.verify("model-large-v3", store, expected_pins=[old], check_cancelled=lambda: None)

    def files():
        return {p: p.read_bytes() for root in (models, private) for p in root.iterdir()}

    def stop(url, fd, **kwargs):
        raise ReachedFetch(url)

    monkeypatch.setattr(fetch, "download", stop)
    before = files()
    total = sum(size for _, _, size in toolpins.MODEL_PINS["large-v3"][1])
    shared = fault == "shared-full"
    needed = total * (2 if shared else 1) + tools.SPACE_MARGIN
    device = private.stat().st_dev if shared else private.stat().st_dev + 1
    external_free = needed - 1 if fault in ("external-full", "shared-full") else needed
    private_free = needed - 1 if fault in ("private-full", "shared-full") else needed
    fail_at = 1 if fault == "early-stale" else 2
    checks = 0

    def space(store):
        nonlocal checks
        assert store.component == "models"
        checks += 1
        if error and fault != "private-stale" and checks == fail_at:
            raise OSError(error, "external model volume")
        return device, external_free

    def local_space(path):
        assert path == private
        if error and fault == "private-stale":
            raise OSError(error, "private volume")
        return SimpleNamespace(free=private_free)

    monkeypatch.setattr(shutil, "disk_usage", local_space)
    with monkeypatch.context() as admission:
        if error == errno.EACCES:
            target = (models if fault == "external-access" else private).stat()
            access = os.access

            def lose_access(path, mode, *, dir_fd=None, **kwargs):
                nonlocal checks
                if dir_fd is not None and os.path.samestat(os.fstat(dir_fd), target):
                    assert (path, mode) == (".", os.W_OK | os.X_OK)
                    checks += 1
                    if checks == fail_at:
                        return False
                return access(path, mode, dir_fd=dir_fd, **kwargs)

            admission.setattr(os, "access", lose_access)
        else:
            admission.setattr(download_storage.ArtifactDirectory, "volume_space", space)
        if fault == "wrong-volume":
            admission.setattr(download_storage, "_volume_uuid", lambda fd: "34" * 16)
        assert models.is_dir()
        entry = catalogue_entry()
        assert entry["available"] == (fault != "wrong-volume")
        assert entry["remainingSize"] == total
        with pytest.raises(tools.JobError) as failure:
            action("speech-large-v3", "install")
    assert failure.value.tool == "speech-large-v3"
    assert not requests and not network.attempts and files() == before
    if error:
        assert checks == fail_at and failure.value.__cause__.errno == error
    assert (failure.value.code, failure.value.message) == expected

    # Restore identity and exactly enough space on the same fixture.
    monkeypatch.setattr(download_storage.ArtifactDirectory, "volume_space", space)
    external_free = private_free = needed
    error = None
    assert catalogue_entry()["available"]
    with pytest.raises(ReachedFetch) as reached:
        action("speech-large-v3", "install")
    assert reached.value.args == (toolpins.COMPONENTS["model-large-v3"].downloads["any"][0].url,)
    assert not requests and not network.attempts and files() == before
