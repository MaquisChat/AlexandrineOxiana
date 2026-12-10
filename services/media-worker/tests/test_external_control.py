import hashlib
import json
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

from ao_worker import download, download_config, download_storage, toolpins, tools
from ao_worker.external_model_receipts import ModelReceipts
from test_external_tool_install import setup


class Context:
    cancelled = False
    def progress(self, n): pass
    def check_cancelled(self): pass


def action(tool, op):
    return tools.run(SimpleNamespace(type=f"tool.{op}", id="test", input=tool), Context())


@pytest.fixture
def external(setup, monkeypatch):
    location, component, _, receipts, replies, requests = setup
    config = download_config.DownloadConfig("external", location, receipts.directory)
    monkeypatch.setattr(download_config, "current", lambda: config)
    status = SimpleNamespace(component_status=lambda c: tools.Status())
    monkeypatch.setitem(sys.modules, "ao_worker.download_resolver", status)
    monkeypatch.setattr(tools, "install_component", lambda *a: pytest.fail("internal installer invoked"))
    monkeypatch.setattr(tools, "remove_component", lambda *a: pytest.fail("internal removal invoked"))
    return location, component, receipts, replies, requests, status


def test_tool_job_installs_and_removes_only_recorded_files(external):
    location, component, receipts, _, requests, _ = external
    assert action("ffmpeg", "install")["installed"] == ["ffmpeg"]
    assert len(requests) == 2
    folder = Path(location.folder_path) / "tools"
    orphan = folder / (".ao-artifact-" + "a" * 32)
    orphan.write_bytes(b"unrecorded")
    assert action("ffmpeg", "remove")["removed"] == ["ffmpeg"]
    assert list(folder.iterdir()) == [orphan]
    assert not list(receipts.directory.glob("*.json"))
    assert action("ffmpeg", "remove")["removed"] == []


def test_external_removal_refuses_substitute_and_resumes(external):
    location, _, receipts, _, _, _ = external
    action("ffmpeg", "install")
    receipt, = receipts.directory.glob("*.json")
    record = json.loads(receipt.read_text())
    folder = Path(location.folder_path) / "tools"
    first, last = (folder / item["generation"] for item in record["artifacts"])
    backup = last.read_bytes()
    other = folder / "keep"
    other.write_bytes(backup)
    last.unlink()
    last.symlink_to(other)
    with pytest.raises(tools.JobError):
        action("ffmpeg", "remove")
    assert receipt.exists() and not first.exists() and last.is_symlink()
    assert other.read_bytes() == backup
    last.unlink()
    last.write_bytes(b"wrong")
    with pytest.raises(tools.JobError):
        action("ffmpeg", "remove")
    assert last.read_bytes() == b"wrong" and receipt.exists()
    last.write_bytes(backup)
    assert action("ffmpeg", "remove")["removed"] == ["ffmpeg"]
    assert list(folder.iterdir()) == [other]


def test_absent_drive_and_malformed_choice_block_both_routes(external, monkeypatch):
    location, _, _, _, requests, _ = external
    Path(location.folder_path).rename(Path(location.folder_path).with_name("away"))
    for mode in ("external", "unavailable"):
        if mode == "unavailable":
            monkeypatch.setattr(download_config, "current", lambda: download_config.DownloadConfig("unavailable"))
        for operation in (lambda: action("ffmpeg", "install"), lambda: action("ffmpeg", "remove"),
                          download.update_tools):
            with pytest.raises(tools.JobError) as failure:
                operation()
            assert failure.value.code == "TOOL_UNAVAILABLE"
    assert not requests


def test_exact_model_downloads_and_removal(external, monkeypatch):
    location, _, receipts, replies, requests, _ = external
    files = (("one.bin", b"tiny data"), ("two.json", b"{}"))
    spec = tuple((name, hashlib.sha256(data).hexdigest(), len(data)) for name, data in files)
    monkeypatch.setitem(toolpins.MODEL_PINS, "tiny", ("1" * 40, spec))
    component = toolpins._model_component("tiny")
    monkeypatch.setitem(toolpins.COMPONENTS, component.id, component)
    for d, (_, data) in zip(component.downloads["any"], files):
        replies[d.url] = data
    assert action("speech-tiny", "install")["installed"] == ["model-tiny"]
    assert requests == [d.url for d in component.downloads["any"]]
    with download_storage.open_storage(location, "models") as store:
        assert ModelReceipts(receipts.directory).read("tiny", store).revision == "1" * 40
    assert action("speech-tiny", "remove")["removed"] == ["model-tiny"]


def test_legacy_and_job_update_use_authenticated_adapter(external, monkeypatch):
    _, _, _, _, _, resolver = external
    resolver.component_status = lambda c: tools.Status(True, True, "managed", "2026.2")
    calls = []
    def install(store, receipts, private_temp, progress, cancelled):
        assert store.component == "tools" and private_temp == receipts.directory
        calls.append(store.binding_id)
        return "2026.3"
    monkeypatch.setitem(sys.modules, "ao_worker.external_ytdlp", SimpleNamespace(install_external_ytdlp=install))
    legacy = download.update_tools()
    assert legacy["ytDlp"] == {"old": "2026.2", "new": "2026.3", "managed": True}
    result = action("video-downloader", "update")
    assert result["updated"][0]["new"] == "2026.3"
    assert result["skipped"] == ["deno"]
    assert len(calls) == 2


def test_external_remove_after_mount_path_replacement_leaves_substitute_alone(external, monkeypatch):
    location, _, receipts, _, _, _ = external
    action("ffmpeg", "install")
    root = Path(location.folder_path)
    held = root.with_name("held")
    original = download_storage.ArtifactDirectory.removing
    from contextlib import contextmanager
    @contextmanager
    def swap(self, name):
        if not held.exists():
            root.rename(held)
            (root / "tools").mkdir(parents=True)
            for artifact in (held / "tools").iterdir():
                (root / "tools" / artifact.name).write_bytes(artifact.read_bytes())
        with original(self, name) as source:
            yield source
    monkeypatch.setattr(download_storage.ArtifactDirectory, "removing", swap)
    assert action("ffmpeg", "remove")["removed"] == ["ffmpeg"]
    assert not list((held / "tools").iterdir())
    assert len(list((root / "tools").iterdir())) == 2


def test_configured_storage_skips_existing_component_without_fetch(external):
    _, _, _, _, requests, status = external
    status.component_status = lambda c: tools.Status(True, True, "managed", c.version)
    result = action("ffmpeg", "install")
    assert result["skipped"] == ["ffmpeg"] and not result["installed"] and not requests


def test_http_tool_jobs_and_update_use_selected_location(external, monkeypatch):
    import threading
    from ao_worker import app
    from conftest import Client, TOKEN

    location, _, _, _, _, _ = external
    monkeypatch.setattr(tools, "sweep", lambda: pytest.fail("swept old internal installs"))
    server = app.make_server(TOKEN)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        client = Client(f"http://127.0.0.1:{server.server_address[1]}")
        status, job = client.request("POST", "/tools/ffmpeg/install")
        assert status == 202
        finished = client.wait(job["id"])
        assert finished["result"]["installed"] == ["ffmpeg"]
        Path(location.folder_path).rename(Path(location.folder_path).with_name("gone"))
        status, body = client.request("POST", "/tools/update")
        assert status == 502 and body["error"]["code"] == "TOOL_UNAVAILABLE"
    finally:
        server.manager.shutdown()
        server.tool_manager.shutdown()
        server.shutdown()
        server.server_close()
        thread.join()


def test_remove_reclaims_all_receipted_generations_and_leaves_orphan(external):
    import io
    from ao_worker.external_tool_receipts import ArtifactPin
    location, _, receipts, _, _, _ = external
    tool = "ffmpeg"
    with download_storage.open_storage(location, "tools") as store:
        for data in (b"release A", b"release B", b"release C"):
            pin = ArtifactPin("archive-0", len(data), hashlib.sha256(data).hexdigest())
            receipts.install(tool, store, {pin: io.BytesIO(data)})
            with receipts.stage(tool, store, expected_pins=[pin]) as stage:
                assert (stage / "archive-0").read_bytes() == data
        orphan = store.store(io.BytesIO(b"x"), size=1, sha256=hashlib.sha256(b"x").hexdigest())
        folder = Path(location.folder_path) / "tools"
        assert len(list(folder.iterdir())) == 4
        assert receipts.remove(tool, store, lambda: None)
        assert [p.name for p in folder.iterdir()] == [orphan]


def test_partial_remove_of_retired_generations_can_resume(external):
    from ao_worker.jobs import JobCancelled
    location, _, receipts, _, _, _ = external
    action("ffmpeg", "install")
    action("ffmpeg", "update")
    folder = Path(location.folder_path) / "tools"
    assert len(list(folder.iterdir())) == 4
    receipt, = receipts.directory.glob("*.json")
    saved = receipt.read_bytes()
    def cancel_after_first_unlink():
        if len(list(folder.iterdir())) < 4:
            raise JobCancelled()
    with download_storage.open_storage(location, "tools") as store:
        with pytest.raises(JobCancelled):
            receipts.remove("ffmpeg", store, cancel_after_first_unlink)
        assert receipt.read_bytes() == saved
        assert receipts.remove("ffmpeg", store, lambda: None)
    assert not list(folder.iterdir()) and not receipt.exists()


def test_cancelled_replacement_preserves_ownership_without_adopting_orphans(external):
    import io
    from ao_worker.external_tool_receipts import ArtifactPin
    from ao_worker.jobs import JobCancelled
    location, _, receipts, _, _, _ = external
    action("ffmpeg", "install")
    action("ffmpeg", "update")
    receipt, = receipts.directory.glob("*.json")
    saved = receipt.read_bytes()
    folder = Path(location.folder_path) / "tools"
    known = set(folder.iterdir())
    def cancel_when_new_generation_exists():
        if set(folder.iterdir()) - known:
            raise JobCancelled()
    data = b"new"
    pin = ArtifactPin("archive-0", len(data), hashlib.sha256(data).hexdigest())
    with download_storage.open_storage(location, "tools") as store:
        with pytest.raises(JobCancelled):
            receipts.install("ffmpeg", store, {pin: io.BytesIO(data)}, check_cancelled=cancel_when_new_generation_exists)
        assert receipt.read_bytes() == saved
        # A failure may leave an unreceipted generation, which explicit Remove must also leave alone.
        unexpected = set(folder.iterdir()) - known
        assert receipts.remove("ffmpeg", store, lambda: None)
    assert set(folder.iterdir()) == unexpected


@pytest.mark.parametrize("volume", ["external", "private"])
def test_readonly_volume_refuses_mutations_before_network(external, monkeypatch, volume):
    import os
    location, _, receipts, _, requests, _ = external
    action("ffmpeg", "install")
    requests.clear()
    folder = Path(location.folder_path) / "tools"
    receipt, = receipts.directory.glob("*.json")
    before = receipt.read_bytes()
    names = set(folder.iterdir())
    read_only = (folder if volume == "external" else receipts.directory).stat()
    fstatvfs = os.fstatvfs

    def mounted_readonly(fd):
        usage = fstatvfs(fd)
        if os.path.samestat(os.fstat(fd), read_only):
            return SimpleNamespace(f_flag=usage.f_flag | os.ST_RDONLY, f_bavail=usage.f_bavail,
                                   f_frsize=usage.f_frsize)
        return usage

    monkeypatch.setattr(os, "fstatvfs", mounted_readonly)
    monkeypatch.setattr(download, "_official_ytdlp_tag", lambda *a: pytest.fail("network lookup"))
    for mutation in (lambda: action("ffmpeg", "install"), lambda: action("ffmpeg", "remove"), download.update_tools):
        with pytest.raises(tools.JobError) as error:
            mutation()
        assert error.value.code == "TOOL_UNAVAILABLE"
    from ao_worker.external_tool_install import install_static
    from ao_worker.external_ytdlp import install_external_ytdlp
    import errno
    with download_storage.open_storage(location, "tools") as store:
        with pytest.raises(OSError) as denied:
            install_static(toolpins.COMPONENTS["ffmpeg"], store, receipts, receipts.directory,
                           tools.Progress(None, 1), lambda: False)
        assert denied.value.errno == errno.EROFS
        with pytest.raises(OSError) as denied:
            install_external_ytdlp(store, receipts, receipts.directory, lambda _: None, lambda: False)
        assert denied.value.errno == errno.EROFS
    assert not requests and receipt.read_bytes() == before and set(folder.iterdir()) == names
    if volume == "external":
        with download_storage.open_storage(location, "tools") as store, receipts.stage("ffmpeg", store) as stage:
            assert (stage / "archive-0").read_bytes() == b"zzzz"


@pytest.mark.parametrize("role", ["external", "private"])
@pytest.mark.parametrize("mode", [0o500, 0o600])
def test_directory_denial_on_writable_volume_stops_mutation(external, monkeypatch, role, mode):
    import os
    location, _, receipts, _, requests, _ = external
    action("ffmpeg", "install")
    requests.clear()
    folder = Path(location.folder_path) / "tools"
    receipt, = receipts.directory.glob("*.json")
    saved = receipt.read_bytes()
    artifacts = set(folder.iterdir())
    denied = folder if role == "external" else receipts.directory
    assert not os.statvfs(denied).f_flag & os.ST_RDONLY
    old_mode = denied.stat().st_mode & 0o777
    denied.chmod(mode)
    try:
        if os.access(denied, os.W_OK | os.X_OK):
            pytest.skip("test account can override directory permissions")
        monkeypatch.setattr(download, "_official_ytdlp_tag", lambda *a: pytest.fail("network lookup"))
        for mutation in (lambda: action("ffmpeg", "install"), download.update_tools,
                         lambda: action("ffmpeg", "remove")):
            with pytest.raises(tools.JobError) as failed:
                mutation()
            assert failed.value.code == "TOOL_UNAVAILABLE"
        if role == "external" and mode == 0o500:
            with download_storage.open_storage(location, "tools") as store, receipts.stage("ffmpeg", store) as stage:
                assert (stage / "archive-0").read_bytes() == b"zzzz"
    finally:
        denied.chmod(old_mode)
    assert not requests and receipt.read_bytes() == saved and set(folder.iterdir()) == artifacts


@pytest.mark.parametrize("unsupported", [False, True], ids=["acl-denied", "unsupported"])
def test_descriptor_access_denial_fails_closed(external, monkeypatch, unsupported):
    import os
    location, _, _, _, requests, _ = external
    component = (Path(location.folder_path) / "tools").stat()
    access = os.access
    checked = []

    def check(path, mode, *, dir_fd=None, **kwargs):
        if dir_fd is not None and os.path.samestat(os.fstat(dir_fd), component):
            checked.append((path, mode))
            if unsupported:
                raise NotImplementedError()
            return False
        return access(path, mode, dir_fd=dir_fd, **kwargs)

    monkeypatch.setattr(os, "access", check)
    with pytest.raises(tools.JobError) as failed:
        action("ffmpeg", "install")
    assert failed.value.code == "TOOL_UNAVAILABLE"
    assert checked == [(".", os.W_OK | os.X_OK)] and not requests
