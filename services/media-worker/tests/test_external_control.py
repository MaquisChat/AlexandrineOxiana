import hashlib
import io
from dataclasses import replace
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


def test_model_upgrade_hides_old_revision_and_removes_both_owned_generations(external, monkeypatch):
    location, _, receipts, replies, requests, _ = external
    files = {"model.bin": b"tiny weights", "tokenizer.json": b"{}"}
    pins = tuple((name, hashlib.sha256(data).hexdigest(), len(data)) for name, data in files.items())

    def publish_pins(revision):
        monkeypatch.setitem(toolpins.MODEL_PINS, "tiny", (revision, pins))
        component = toolpins._model_component("tiny")
        monkeypatch.setitem(toolpins.COMPONENTS, component.id, component)
        for download, data in zip(component.downloads["any"], files.values(), strict=True):
            replies[download.url] = data
        return component

    original = publish_pins("1" * 40)
    assert action("speech-tiny", "install")["installed"] == ["model-tiny"]
    folder = Path(location.folder_path) / "models"
    first_generation = set(folder.iterdir())
    assert len(first_generation) == len(files)
    assert tools.component_status(original).version == original.version

    upgraded = publish_pins("2" * 40)
    state = tools.component_status(upgraded)
    assert not state.installed and not state.usable
    assert requests == [download.url for download in original.downloads["any"]]
    assert action("speech-tiny", "update")["installed"] == ["model-tiny"]
    assert requests == [download.url for component in (original, upgraded) for download in component.downloads["any"]]
    state = tools.component_status(upgraded)
    assert state.installed and state.usable and state.version == upgraded.version
    active_generation = set(folder.iterdir())
    assert first_generation < active_generation
    assert len(active_generation) == 2 * len(files)

    orphan = folder / (".ao-artifact-" + "f" * 32)
    orphan.write_bytes(b"unrelated")
    assert action("speech-tiny", "remove")["removed"] == ["model-tiny"]
    assert list(folder.iterdir()) == [orphan]
    assert orphan.read_bytes() == b"unrelated"
    assert not list(receipts.directory.glob("*.json"))


def test_legacy_and_job_update_use_authenticated_adapter(external, monkeypatch):
    location, component, receipts, replies, _, resolver = external
    from ao_worker.external_tool_install import static_plan
    deno = replace(toolpins.DENO, downloads=component.downloads)
    monkeypatch.setitem(toolpins.COMPONENTS, deno.id, deno)
    with download_storage.open_storage(location, "tools") as store:
        receipts.install(deno.id, store, {p: io.BytesIO(replies[d.url]) for d, p in static_plan(deno)})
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
    action("ffmpeg", "install")
    requests.clear()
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


def upgrade_ffmpeg_pins(external, monkeypatch):
    _, component, _, replies, _, _ = external
    downloads = []
    for download in tools.downloads_for(component):
        data = replies[download.url] + b" new version"
        replies[download.url] = data
        downloads.append(replace(download, sha256=hashlib.sha256(data).hexdigest(), size=len(data)))
    monkeypatch.setitem(toolpins.COMPONENTS, component.id, replace(component, downloads={"any": tuple(downloads)}))


def test_partial_remove_of_retired_generations_can_resume(external, monkeypatch):
    from ao_worker.jobs import JobCancelled
    location, _, receipts, _, _, _ = external
    action("ffmpeg", "install")
    upgrade_ffmpeg_pins(external, monkeypatch)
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


def test_cancelled_replacement_preserves_ownership_without_adopting_orphans(external, monkeypatch):
    import io
    from ao_worker.external_tool_receipts import ArtifactPin
    from ao_worker.jobs import JobCancelled
    location, _, receipts, _, _, _ = external
    action("ffmpeg", "install")
    upgrade_ffmpeg_pins(external, monkeypatch)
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
        with pytest.raises(tools.JobError if volume == "external" else OSError) as denied:
            install_static(toolpins.COMPONENTS["ffmpeg"], store, receipts, receipts.directory,
                           tools.Progress(None, 1), lambda: False)
        if volume == "external":
            assert denied.value.code == "TOOL_UNAVAILABLE"
            assert denied.value.message == "The download folder is unavailable. Reconnect the drive or choose another folder."
            assert denied.value.__cause__.errno == errno.EROFS
        else:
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


@pytest.fixture(params=["tools", "models"])
def installed_component(external, monkeypatch, request):
    location, _, receipts, replies, requests, resolver = external
    role = request.param
    tool = "ffmpeg"
    if role == "models":
        tool = "speech-tiny"
        data = b"pinned model"
        spec = (("model.bin", hashlib.sha256(data).hexdigest(), len(data)),)
        monkeypatch.setitem(toolpins.MODEL_PINS, "tiny", ("1" * 40, spec))
        component = toolpins._model_component("tiny")
        monkeypatch.setitem(toolpins.COMPONENTS, component.id, component)
        replies[component.downloads["any"][0].url] = data
    action(tool, "install")
    requests.clear()
    receipt, = receipts.directory.glob("*.json")
    folder = Path(location.folder_path) / role
    first = folder / json.loads(receipt.read_text())["artifacts"][0]["generation"]
    return tool, receipt, first, requests, resolver


def test_explicit_repair_checks_bytes_and_retains_unverified_retired_file(installed_component):
    tool, receipt, first, requests, resolver = installed_component
    resolver.component_status = lambda c: tools.Status(True, True, "managed", c.version)
    assert action(tool, "update")["skipped"] and not requests
    original = first.read_bytes()
    damaged = bytes(byte ^ 1 for byte in original)
    first.write_bytes(damaged)
    assert action(tool, "install")["installed"] and requests
    requests.clear()
    assert action(tool, "install")["skipped"] and not requests
    assert action(tool, "remove")["removed"]
    assert not receipt.exists() and set(first.parent.iterdir()) == {first}
    assert first.read_bytes() == damaged


@pytest.mark.parametrize("damage", ["unreadable", "malformed", "retired"])
def test_invalid_receipt_never_authorizes_repair_download(installed_component, damage):
    tool, receipt, first, requests, _ = installed_component
    if damage == "unreadable":
        receipt.chmod(0o644)
    elif damage == "malformed":
        receipt.write_bytes(b"{")
    else:
        record = json.loads(receipt.read_text())
        record["retired"] = [42]
        receipt.write_text(json.dumps(record))
    with pytest.raises(tools.JobError):
        action(tool, "update")
    assert not requests
    assert first.exists()


def test_missing_generation_is_repaired_without_trusting_catalogue(installed_component):
    tool, _, first, requests, resolver = installed_component
    resolver.component_status = lambda c: tools.Status(True, True, "managed", c.version)
    first.unlink()
    assert action(tool, "update")["installed"] and requests
    assert action(tool, "remove")["removed"]
    assert not list(first.parent.iterdir())


def test_ambiguous_retired_generation_retains_receipt(installed_component, monkeypatch):
    from ao_worker import external_tool_receipts
    tool, receipt, first, _, _ = installed_component
    first.write_bytes(b"X" * first.stat().st_size)
    assert action(tool, "update")["installed"]
    saved = receipt.read_bytes()
    verify = external_tool_receipts._verified_copy
    def swap_while_verifying(source, pin, target=None):
        try:
            return verify(source, pin, target)
        except external_tool_receipts.ArtifactIntegrityError:
            # The rejected bytes are in custody; another writer occupies the original name.
            first.write_bytes(b"substitute")
            raise
    monkeypatch.setattr(external_tool_receipts, "_verified_copy", swap_while_verifying)
    with pytest.raises(tools.JobError):
        action(tool, "remove")
    assert first.read_bytes() == b"substitute" and receipt.read_bytes() == saved


def test_denied_external_read_is_not_a_repair_or_remove_authorization(installed_component, monkeypatch):
    from contextlib import contextmanager
    tool, receipt, first, requests, _ = installed_component
    saved = receipt.read_bytes()
    @contextmanager
    def denied(self, name):
        raise PermissionError()
        yield
    monkeypatch.setattr(download_storage.ArtifactDirectory, "open_file", denied)
    for operation in ("install", "remove"):
        with pytest.raises(tools.JobError):
            action(tool, operation)
    assert not requests and receipt.read_bytes() == saved and first.exists()


def test_generation_replaced_at_custody_boundary_is_restored(external, monkeypatch):
    import os
    location, _, receipts, _, _, _ = external
    action("ffmpeg", "install")
    receipt, = receipts.directory.glob("*.json")
    name = json.loads(receipt.read_text())["artifacts"][0]["generation"]
    folder = Path(location.folder_path) / "tools"
    original = folder / "moved-original"
    replacement = b"other writer"
    def substitute():
        if not original.exists():
            (folder / name).rename(original)
            (folder / name).write_bytes(replacement)

    unlink = os.unlink
    def at_old_unlink(path, *, dir_fd=None):
        if path == name and dir_fd is not None and os.path.samestat(os.fstat(dir_fd), folder.stat()):
            substitute()
        return unlink(path, dir_fd=dir_fd)
    monkeypatch.setattr(os, "unlink", at_old_unlink)
    rename = getattr(download_storage, "rename_noreplace", None)
    def at_claim(source_fd, source, destination_fd, destination):
        if source == name:
            substitute()
        return rename(source_fd, source, destination_fd, destination)
    monkeypatch.setattr(download_storage, "rename_noreplace", at_claim, raising=False)

    with pytest.raises(tools.JobError):
        action("ffmpeg", "remove")
    assert (folder / name).read_bytes() == replacement
    assert original.read_bytes() == b"zzzz" and receipt.exists()


@pytest.mark.parametrize("replaced", [False, True], ids=["original", "same-content-substitute"])
def test_interrupted_capture_resumes_using_original_identity(external, monkeypatch, replaced):
    import os
    location, _, receipts, _, _, _ = external
    action("ffmpeg", "install")
    receipt, = receipts.directory.glob("*.json")
    name = json.loads(receipt.read_text())["artifacts"][0]["generation"]
    folder = Path(location.folder_path) / "tools"
    original = folder / "moved-original"
    rename = download_storage.rename_noreplace

    def stop_after_claim(source_fd, source, destination_fd, destination):
        if destination == "captured":
            if replaced:
                (folder / name).rename(original)
                (folder / name).write_bytes(original.read_bytes())
            rename(source_fd, source, destination_fd, destination)
            os._exit(79)
        rename(source_fd, source, destination_fd, destination)

    child = os.fork()
    if child == 0:
        download_storage.rename_noreplace = stop_after_claim
        try:
            action("ffmpeg", "remove")
        finally:
            os._exit(80)
    _, status = os.waitpid(child, 0)
    assert os.waitstatus_to_exitcode(status) == 79 and not (folder / name).exists()
    if replaced:
        # Byte equality does not turn the captured substitute into the original inode.
        for _ in range(2):
            with pytest.raises(tools.JobError):
                action("ffmpeg", "remove")
            assert receipt.exists() and (folder / name).read_bytes() == original.read_bytes()
        (folder / name).rename(folder / "preserved-substitute")
        original.rename(folder / name)
    assert action("ffmpeg", "remove")["removed"] == ["ffmpeg"]
    assert not receipt.exists()
    expected = {"preserved-substitute"} if replaced else set()
    assert {p.name for p in folder.iterdir()} == expected


def test_substitute_at_final_unlink_never_gets_deleted(external, monkeypatch):
    import os
    location, _, receipts, _, _, _ = external
    action("ffmpeg", "install")
    receipt, = receipts.directory.glob("*.json")
    names = [item["generation"] for item in json.loads(receipt.read_text())["artifacts"]]
    folder = Path(location.folder_path) / "tools"
    unlink = os.unlink
    def arrive_before_unlink(path, *, dir_fd=None):
        if path == "captured" and not (folder / names[0]).exists():
            assert not os.path.samestat(os.fstat(dir_fd), folder.stat())
            (folder / names[0]).write_bytes(b"arrived last")
        return unlink(path, dir_fd=dir_fd)
    monkeypatch.setattr(os, "unlink", arrive_before_unlink)
    assert action("ffmpeg", "remove")["removed"]
    assert list(folder.iterdir()) == [folder / names[0]]
    assert (folder / names[0]).read_bytes() == b"arrived last"


@pytest.mark.parametrize("error_kind", ["EROFS", "EACCES", "ENOTSUP"])
def test_denied_exclusive_claim_preserves_data_and_receipt(external, monkeypatch, error_kind):
    import errno
    import os
    location, _, receipts, _, _, _ = external
    action("ffmpeg", "install")
    receipt, = receipts.directory.glob("*.json")
    saved = receipt.read_bytes()
    folder = Path(location.folder_path) / "tools"
    before = {entry: entry.read_bytes() for entry in folder.iterdir()}
    rename = download_storage.rename_noreplace
    def deny_claim(source_fd, source, destination_fd, destination):
        if destination == "captured":
            code = getattr(errno, error_kind)
            raise OSError(code, os.strerror(code))
        rename(source_fd, source, destination_fd, destination)
    monkeypatch.setattr(download_storage, "rename_noreplace", deny_claim)
    with pytest.raises(tools.JobError):
        action("ffmpeg", "remove")
    assert receipt.read_bytes() == saved and all(entry.read_bytes() == data for entry, data in before.items())
    monkeypatch.setattr(download_storage, "rename_noreplace", rename)
    assert action("ffmpeg", "remove")["removed"] and not list(folder.iterdir())
