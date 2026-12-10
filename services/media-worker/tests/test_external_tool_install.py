"""Static archive intake, with the network replaced at the HTTP response boundary."""
import fcntl
import hashlib
import io
import os
import shutil
import threading
from contextlib import contextmanager
from dataclasses import replace
from pathlib import Path

import pytest

from ao_worker import download_storage as storage
from ao_worker import external_tool_install as install
from ao_worker import fetch, toolpins, tools
from ao_worker.external_tool_receipts import ArtifactPin, ReceiptError, ToolReceipts
from ao_worker.jobs import JobCancelled


@pytest.fixture
def setup(tmp_path, monkeypatch):
    root = tmp_path / "external"
    root.mkdir()
    for component in ("tools", "models"):
        (root / component).mkdir()
    token = "13" * 32
    (root / ".ao-download-location").write_text(token)
    monkeypatch.setattr(storage, "_volume_uuid", lambda fd: "21" * 16)
    monkeypatch.setattr(storage, "_birth_ns", lambda info: 56)
    def ident(path):
        return storage.DirectoryIdentity(path.stat().st_ino, 0, 56)
    location = storage.DownloadLocation(str(root), "21" * 16, token, ident(root),
                                        ident(root / "tools"), ident(root / "models"))
    archive = tmp_path / "private"
    archive.mkdir(mode=0o700)
    replies = {}
    pins = []
    for index, data in enumerate((b"zzzz", b"yyyy")):
        original = toolpins.FFMPEG.downloads["macos-arm64"][index]
        pins.append(replace(original, sha256=hashlib.sha256(data).hexdigest(), size=len(data)))
        replies[original.url] = data
    component = replace(toolpins.FFMPEG, downloads={"macos-arm64": tuple(pins)})
    monkeypatch.setitem(toolpins.COMPONENTS, component.id, component)
    monkeypatch.setattr(tools, "platform_key", lambda: "macos-arm64")
    requests = []
    def respond(build, req, cancelled):
        requests.append(req.full_url)
        # Anonymous downloads under the private temp root cannot accumulate after a crash.
        assert list(archive.iterdir()) == []
        return io.BytesIO(replies[req.full_url]), fetch.Sockets()
    monkeypatch.setattr(fetch, "open_watched", respond)
    return location, component, archive, ToolReceipts(tmp_path / "receipts"), replies, requests


def run(setup, *, kind="tools", cancelled=lambda: False):
    location, component, temporary, receipts, _, _ = setup
    progress = tools.Progress(None, 8)
    with storage.open_storage(location, kind) as store:
        install.install_static(component, store, receipts, temporary, progress, cancelled)
    return progress.done


def test_verified_complete_receipt_and_progress(setup):
    location, component, temporary, receipts, replies, requests = setup
    assert run(setup) == 8
    assert requests == list(replies)
    assert list(temporary.iterdir()) == []
    with storage.open_storage(location, "tools") as store:
        plan = install.static_plan(component)
        with receipts.stage(component.id, store, expected_pins=[pin for _, pin in plan]) as stage:
            assert [p.name for _, p in plan] == ["archive-0", "archive-1"]
            for download, pin in plan:
                assert (stage / pin.name).read_bytes() == replies[download.url]


def test_corrupt_update_keeps_previous_receipt(setup):
    _, _, temporary, receipts, replies, _ = setup
    run(setup)
    receipt, = receipts.directory.glob("*.json")
    previous = receipt.read_bytes()
    replies[next(reversed(replies))] = b"nope"
    with pytest.raises(fetch.ToolInstallError) as error:
        run(setup)
    assert error.value.code == "TOOL_CHECKSUM_MISMATCH"
    assert receipt.read_bytes() == previous
    assert list(temporary.iterdir()) == []


def test_cancel_during_external_readback_keeps_previous_receipt(setup, monkeypatch):
    _, _, temporary, receipts, _, _ = setup
    run(setup)
    receipt, = receipts.directory.glob("*.json")
    previous = receipt.read_bytes()
    cancel = False
    readbacks = 0
    original = storage.ArtifactDirectory.open_file
    @contextmanager
    def readback(self, name):
        nonlocal readbacks, cancel
        with original(self, name) as source:
            yield source
        readbacks += 1
        if readbacks == 2:
            cancel = True
    monkeypatch.setattr(storage.ArtifactDirectory, "open_file", readback)
    with pytest.raises(JobCancelled):
        run(setup, cancelled=lambda: cancel)
    assert readbacks == 2 and receipt.read_bytes() == previous
    assert list(temporary.iterdir()) == []


def test_wrong_missing_or_cancelled_storage_does_not_fetch(setup):
    location, _, _, receipts, _, requests = setup
    with pytest.raises(JobCancelled):
        run(setup, cancelled=lambda: True)
    with pytest.raises(ReceiptError):
        run(setup, kind="models")
    Path(location.folder_path).rename(Path(location.folder_path).with_name("unplugged"))
    with pytest.raises(OSError):
        run(setup)
    assert not requests and not receipts.directory.exists()


@pytest.mark.parametrize("arch", ["macos-arm64", "macos-x64"])
def test_all_offered_static_components_use_registry_downloads(monkeypatch, arch):
    monkeypatch.setattr(tools, "platform_key", lambda: arch)
    offered = set()
    for component in toolpins.COMPONENTS.values():
        if component.kind == "pinned" and isinstance(tools.downloads_for(component), tuple):
            plan = install.static_plan(component)
            assert tuple(d for d, _ in plan) == tools.downloads_for(component)
            assert all((d.sha256, d.size) == (pin.sha256, pin.size) for d, pin in plan)
            offered.add(component.id)
        else:
            with pytest.raises((ValueError, tools.JobError)):
                install.static_plan(component)
    assert offered == {"ffmpeg", "gallery-dl", "tessdata", "deno"}
    with pytest.raises(ValueError):
        install.static_plan(replace(toolpins.FFMPEG, hosts=("untrusted.invalid",)))


def test_fetch_rejects_oversize_and_unlisted_host_before_any_receipt(setup, monkeypatch):
    _, component, _, receipts, replies, requests = setup
    first = next(iter(replies))
    replies[first] += b"extra"
    with pytest.raises(fetch.ToolInstallError) as failure:
        run(setup)
    assert failure.value.code == "TOOL_CHECKSUM_MISMATCH"
    assert not receipts.directory.exists()
    requests.clear()
    other = replace(component, hosts=("not-in-plan.invalid",))
    monkeypatch.setitem(toolpins.COMPONENTS, other.id, other)
    with pytest.raises(fetch.ToolInstallError) as failure:
        run((setup[0], other, *setup[2:]))
    assert failure.value.code == "TOOL_DOWNLOAD_FAILED"
    assert not requests and not receipts.directory.exists()


def test_existing_named_download_target_still_preserves_user_file(setup, tmp_path):
    _, component, _, _, _, _ = setup
    target = tmp_path / "existing"
    target.write_bytes(b"keep")
    download, pin = install.static_plan(component)[0]
    with pytest.raises(fetch.ToolInstallError):
        fetch.download(download.url, target, sha256=pin.sha256, size=pin.size,
                       hosts=component.hosts, max_bytes=pin.size)
    assert target.read_bytes() == b"keep"


@pytest.mark.parametrize("low", ["external", "private", "shared"])
def test_insufficient_archive_space_fails_before_requests(setup, monkeypatch, low):
    _, _, private, receipts, _, requests = setup
    run(setup)
    receipt, = receipts.directory.glob("*.json")
    previous = receipt.read_bytes()
    requests.clear()
    private_device = private.stat().st_dev
    needed = tools.SPACE_MARGIN + 8
    external_device = private_device if low == "shared" else private_device + 1
    free_external = needed - 1 if low == "external" else needed
    free_private = needed - 1 if low == "private" else needed
    monkeypatch.setattr(storage.ArtifactDirectory, "volume_space",
                        lambda self: (external_device, free_external), raising=False)
    original = shutil.disk_usage(private)
    monkeypatch.setattr(shutil, "disk_usage", lambda path: original._replace(free=free_private))
    with pytest.raises(tools.JobError) as failure:
        run(setup)
    assert failure.value.code == "TOOL_WRITE_FAILED"
    assert not requests and receipt.read_bytes() == previous


@pytest.mark.parametrize("phase", ["copy", "readback"])
def test_receipt_cancels_between_artifact_reads(setup, monkeypatch, phase):
    location, component, _, receipts, _, _ = setup
    run(setup)
    receipt, = receipts.directory.glob("*.json")
    previous = receipt.read_bytes()
    data = b"x" * (2 * 1024 * 1024 + 1)
    pin = ArtifactPin("archive-0", len(data), hashlib.sha256(data).hexdigest())
    cancelled = False

    class InterruptAfterChunk:
        def __init__(self, source):
            self.source = source

        def read(self, size=-1):
            nonlocal cancelled
            assert not cancelled, "continued reading after cancellation"
            cancelled = True
            return self.source.read(size)

    def check():
        if cancelled:
            raise JobCancelled()

    if phase == "readback":
        original = storage.ArtifactDirectory.open_file
        @contextmanager
        def interrupt(self, name):
            with original(self, name) as candidate:
                yield InterruptAfterChunk(candidate)
        monkeypatch.setattr(storage.ArtifactDirectory, "open_file", interrupt)
    source = io.BytesIO(data)
    if phase == "copy":
        source = InterruptAfterChunk(source)
    with storage.open_storage(location, "tools") as store, pytest.raises(JobCancelled):
        receipts.install(component.id, store, {pin: source}, check_cancelled=check)
    assert receipt.read_bytes() == previous


def test_cancel_while_receipt_lock_is_held(setup, monkeypatch):
    _, _, _, receipts, _, _ = setup
    run(setup)
    receipt, = receipts.directory.glob("*.json")
    previous = receipt.read_bytes()
    waiting = threading.Event()
    cancelled = threading.Event()
    finished = threading.Event()
    errors = []

    def start_install():
        try:
            run(setup, cancelled=cancelled.is_set)
        except BaseException as error:
            errors.append(error)
        finally:
            finished.set()

    with receipt.with_suffix(".lock").open("rb") as owner:
        fcntl.flock(owner.fileno(), fcntl.LOCK_EX)
        flock = fcntl.flock
        def observe(fd, operation):
            waiting.set()
            return flock(fd, operation)
        monkeypatch.setattr(fcntl, "flock", observe)
        thread = threading.Thread(target=start_install)
        thread.start()
        try:
            assert waiting.wait(2)
            cancelled.set()
            assert finished.wait(1), "cancel remained blocked on the receipt lock"
        finally:
            flock(owner.fileno(), fcntl.LOCK_UN)
            thread.join(2)
    assert len(errors) == 1 and isinstance(errors[0], JobCancelled)
    assert receipt.read_bytes() == previous


def test_space_is_read_from_held_component_descriptor(setup, monkeypatch):
    location, _, _, _, _, _ = setup
    root = Path(location.folder_path)
    original = (root / "tools").stat()
    seen = []
    fstatvfs = os.fstatvfs

    def observe(fd):
        assert os.path.samestat(os.fstat(fd), original)
        seen.append(fd)
        return fstatvfs(fd)

    with storage.open_storage(location, "tools") as store:
        root.rename(root.with_name("original"))
        (root / "tools").mkdir(parents=True)
        monkeypatch.setattr(os, "fstatvfs", observe)
        device, available = store.volume_space()
    assert seen and available > 0 and device == original.st_dev
