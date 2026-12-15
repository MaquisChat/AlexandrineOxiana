"""Offline admission of the real large-v3 plan, stopping before any transfer."""
import errno
import hashlib
import io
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


@pytest.mark.parametrize("fault", [
    "wrong-volume", "external-full", "private-full", "shared-full", "early-stale", "late-stale",
])
def test_large_v3_install_admission(setup, monkeypatch, fault):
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
    stale_at = {"early-stale": 1, "late-stale": 2}.get(fault)
    checks = 0

    def space(store):
        nonlocal checks
        assert store.component == "models"
        checks += 1
        if checks == stale_at:
            raise OSError(errno.ESTALE, "stale model volume")
        return device, external_free

    def local_space(path):
        assert path == private
        return SimpleNamespace(free=private_free)

    monkeypatch.setattr(download_storage.ArtifactDirectory, "volume_space", space)
    monkeypatch.setattr(shutil, "disk_usage", local_space)
    with monkeypatch.context() as identity:
        if fault == "wrong-volume":
            identity.setattr(download_storage, "_volume_uuid", lambda fd: "34" * 16)
        assert models.is_dir()
        entry = catalogue_entry()
        assert entry["available"] == (fault != "wrong-volume")
        assert entry["remainingSize"] == total
        with pytest.raises(tools.JobError) as failure:
            action("speech-large-v3", "install")
    assert failure.value.tool == "speech-large-v3"
    assert not requests and not network.attempts and files() == before
    if stale_at:
        assert checks == stale_at and failure.value.__cause__.errno == errno.ESTALE
    if fault == "late-stale":
        # Observed classification only. The same ESTALE at admission reports TOOL_UNAVAILABLE.
        assert failure.value.code == "TOOL_WRITE_FAILED"
    elif fault in ("wrong-volume", "early-stale"):
        assert failure.value.code == "TOOL_UNAVAILABLE"
    else:
        assert failure.value.code == "TOOL_WRITE_FAILED"

    # Restore identity and exactly enough space on the same fixture.
    external_free = private_free = needed
    stale_at = None
    assert catalogue_entry()["available"]
    with pytest.raises(ReachedFetch) as reached:
        action("speech-large-v3", "install")
    assert reached.value.args == (toolpins.COMPONENTS["model-large-v3"].downloads["any"][0].url,)
    assert not requests and not network.attempts and files() == before
