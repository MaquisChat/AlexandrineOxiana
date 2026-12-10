import hashlib
import io
import subprocess
from contextlib import contextmanager
from dataclasses import replace
from pathlib import Path

import pytest

from ao_worker import download, download_config, toolpins, tools
from ao_worker.external_tool_receipts import ArtifactPin, ToolReceipts
from ao_worker.jobs import Job, JobContext


def test_unavailable_never_uses_environment_overrides_or_system(monkeypatch, tmp_path):
    monkeypatch.setattr(download_config, "_config", download_config.DownloadConfig("unavailable"))
    for key in ("AO_YTDLP_BIN", "AO_GALLERYDL_BIN", "AO_OCRMYPDF_BIN"):
        monkeypatch.setenv(key, "/old/internal/program")
    for name in ["ffmpeg", "tesseract", "deno", "yt-dlp"]:
        path = tmp_path / name
        path.touch(mode=0o700)
    monkeypatch.setenv("PATH", str(tmp_path))
    assert download.resolve_ytdlp() is None
    assert download.gallerydl_cmd() is None
    assert tools.which("ffmpeg") is None and tools.deno_path() is None
    assert tools.managed_tessdata() is None and tools.gallerydl_lib() is None
    catalogue = tools.catalogue()["tools"]
    assert all(not t["installed"] and not t["available"] for t in catalogue)
    assert {t["unavailableReason"] for t in catalogue} == {"The download folder is unavailable. Reconnect the drive or choose another folder."}


def test_internal_override_is_preserved(monkeypatch):
    monkeypatch.setattr(download_config, "_config", None)
    monkeypatch.setenv("AO_YTDLP_BIN", "/original")
    assert download.resolve_ytdlp() == ("/original", False)


@pytest.fixture
def external_store(tmp_path, monkeypatch):
    from ao_worker import download_resolver as resolver

    external = tmp_path / "external"
    external.mkdir()
    directory = tmp_path / "receipts"
    config = download_config.DownloadConfig("external", object(), directory)
    monkeypatch.setattr(download_config, "_config", config)

    class Store:
        component = "tools"
        binding_id = "a" * 64

        def store(self, source, **kwargs):
            generation = f".ao-artifact-{len(list(external.iterdir())):032x}"
            (external / generation).write_bytes(source.read())
            return generation

        @contextmanager
        def open_file(self, generation):
            with (external / generation).open("rb") as source:
                yield source

    store = Store()

    @contextmanager
    def open_store(location, role):
        assert location is config.location and role == "tools"
        yield store

    monkeypatch.setattr(resolver, "open_storage", open_store)
    return directory, external, store


def test_receipted_component_runs_only_from_private_copy_and_expires_at_job_end(external_store, tmp_path, monkeypatch):
    from ao_worker import download_resolver as resolver
    directory, external, store = external_store
    data = b'#!/bin/sh\nprintf "%s\\n" "$PATH"\n'
    pin = ArtifactPin("archive-0", len(data), hashlib.sha256(data).hexdigest())
    spec = toolpins.Download("https://example.invalid/deno", pin.sha256, pin.size, save_as="deno")
    c = replace(toolpins.DENO, downloads={"any": (spec,)})
    monkeypatch.setitem(toolpins.COMPONENTS, "deno", c)
    ToolReceipts(directory).install("deno", store, {pin: io.BytesIO(data)})
    assert tools.component_status(c).version == c.version
    assert tools.deno_path() is None  # no path can escape a job scope
    job = Job("test", "capture.download", "x", str(tmp_path/"out"), {})
    resolved = []

    def use(job, ctx):
        path = Path(tools.deno_path())
        resolved.append(path)
        assert path.is_relative_to(directory)
        assert path == Path(tools.deno_path())
        proc = ctx.popen([str(path)], stdout=subprocess.PIPE)
        assert proc.stdout.read().strip() == b"/dev/null"
        assert ctx.wait(proc) == 0
        return {}

    resolver.with_runtime(use)(job, JobContext(job))
    assert not resolved[0].exists()
    next(external.iterdir()).write_bytes(b"X" * len(data))
    def bad(job, ctx):
        assert tools.deno_path() is None
    resolver.with_runtime(bad)(job, JobContext(job))

def test_capture_handler_runs_verified_release_without_any_version_probe(external_store, tmp_path, monkeypatch):
    from ao_worker import app
    directory, _, store = external_store
    data = b'#!/bin/sh\nprintf "%s\\n" "$0" "$PATH" "$@" > "$TMPDIR/argv"\n'
    pin = ArtifactPin(f"{download.ytdlp_asset_name()}-2026.01.01", len(data), hashlib.sha256(data).hexdigest())
    ToolReceipts(directory).install("yt-dlp", store, {pin: io.BytesIO(data)})
    monkeypatch.setenv("AO_YTDLP_BIN", "/old/internal/yt-dlp")
    monkeypatch.setattr(download, "tool_version", lambda *_: pytest.fail("executed a version probe"))
    assert tools.component_status(toolpins.YTDLP).version == "2026.01.01"
    job = Job("capture", "capture.download", "https://example.invalid/item", str(tmp_path / "out"), {"metadataOnly": True})
    ctx = JobContext(job)
    result = app.HANDLERS["capture.download"](job, ctx)
    argv = (ctx.workdir / "argv").read_text().splitlines()
    assert Path(argv[0]).is_relative_to(directory) and not Path(argv[0]).exists()
    assert argv[1] == "/dev/null" and "--no-plugin-dirs" in argv and argv[-1] == job.input
    assert result["meta"]["toolVersion"] == "2026.01.01"


def test_job_manager_cancels_owned_child_and_stage_is_released(external_store, tmp_path, monkeypatch):
    import threading
    import time
    from ao_worker import download_resolver as resolver
    from ao_worker.jobs import JobManager
    directory, _, store = external_store
    data = b"#!/bin/sh\nwhile :; do :; done\n"
    pin = ArtifactPin("archive-0", len(data), hashlib.sha256(data).hexdigest())
    spec = toolpins.Download("https://example.invalid/deno", pin.sha256, pin.size, save_as="deno")
    monkeypatch.setitem(toolpins.COMPONENTS, "deno", replace(toolpins.DENO, downloads={"any": (spec,)}))
    ToolReceipts(directory).install("deno", store, {pin: io.BytesIO(data)})
    started = threading.Event()
    launched = []

    def use(job, ctx):
        path = Path(tools.deno_path())
        proc = ctx.popen([str(path)])
        launched.append((proc, path))
        started.set()
        ctx.wait(proc)

    manager = JobManager({"capture.download": resolver.with_runtime(use)})
    try:
        job = manager.submit("capture.download", "x", str(tmp_path / "out"), {})
        assert started.wait(2)
        manager.cancel(job.id)
        deadline = time.monotonic() + 2
        while job.status == "running" and time.monotonic() < deadline:
            time.sleep(0.01)
        assert job.status == "cancelled"
        proc, path = launched[0]
        assert proc.returncode is not None and not path.exists()
    finally:
        manager.shutdown()


def test_health_and_catalogue_of_unavailable_drive_do_not_execute_probes(monkeypatch):
    from ao_worker import app
    monkeypatch.setattr(download_config, "_config", download_config.DownloadConfig("unavailable"))
    def refuse(*args, **kwargs):
        pytest.fail("launched a status subprocess")
    monkeypatch.setattr(subprocess, "Popen", refuse)
    versions = app.versions()
    assert all(versions[key] is None for key in ("ffmpeg", "tesseract", "yt_dlp", "gallery_dl"))
    assert not any(tool["available"] for tool in tools.catalogue()["tools"])


def test_exited_group_leader_leaves_stage_until_descendant_exits(external_store, tmp_path, monkeypatch):
    """Adopt the test grandchild so pytest can reap it after its leader exits."""
    import ctypes
    import signal
    import sys
    import time
    from ao_worker import download_resolver as resolver

    if sys.platform != "linux":
        pytest.skip("this test uses Linux child-subreaper support")
    directory, _, store = external_store
    finish = tmp_path / "finish"
    data = (f"#!{sys.executable}\nimport os,time\npid=os.fork()\n"
            "if pid:\n print(pid, flush=True)\n os._exit(0)\n"
            f"while not os.path.exists({str(finish)!r}): time.sleep(0.01)\n"
            "assert os.path.exists(__file__)\n").encode()
    pin = ArtifactPin("archive-0", len(data), hashlib.sha256(data).hexdigest())
    spec = toolpins.Download("https://example.invalid/deno", pin.sha256, pin.size, save_as="deno")
    monkeypatch.setitem(toolpins.COMPONENTS, "deno", replace(toolpins.DENO, downloads={"any": (spec,)}))
    ToolReceipts(directory).install("deno", store, {pin: io.BytesIO(data)})

    job = Job("descendant", "capture.download", "x", str(tmp_path / "out"), {})
    grandchildren = []
    def launch(job, ctx):
        path = Path(tools.deno_path())
        leader = ctx.popen([str(path)], stdout=subprocess.PIPE, text=True)
        grandchildren.append(int(leader.stdout.readline()))
        assert ctx.wait(leader) == 0 and path.exists()
        return path

    import os
    libc = ctypes.CDLL(None, use_errno=True)
    original = ctypes.c_int()
    assert libc.prctl(37, ctypes.byref(original), 0, 0, 0) == 0  # PR_GET_CHILD_SUBREAPER
    assert libc.prctl(36, 1, 0, 0, 0) == 0  # PR_SET_CHILD_SUBREAPER
    try:
        stage = resolver.with_runtime(launch)(job, JobContext(job))
        assert stage.exists()  # the adopted group member has not yet been reaped
        finish.touch()
        _, status = os.waitpid(grandchildren[0], 0)
        grandchildren.clear()
        assert os.waitstatus_to_exitcode(status) == 0
        # New admissions also collect stages whose recorded groups have exited.
        resolver.with_runtime(lambda job, ctx: {})(job, JobContext(job))
        deadline = time.monotonic() + 2
        while stage.exists() and time.monotonic() < deadline:
            time.sleep(0.01)
        assert not stage.exists()
    finally:
        for pid in grandchildren:
            try:
                os.kill(pid, signal.SIGKILL)
                os.waitpid(pid, 0)
            except ProcessLookupError:
                pass
        assert libc.prctl(36, original.value, 0, 0, 0) == 0


def test_gallery_module_uses_verified_package_even_with_shadowing_current_directory(external_store, tmp_path, monkeypatch):
    import zipfile
    from ao_worker import app
    directory, _, store = external_store
    wheel = io.BytesIO()
    with zipfile.ZipFile(wheel, "w") as archive:
        archive.writestr("gallery_dl/__init__.py", "")
        archive.writestr("gallery_dl/__main__.py", "import os, pathlib\npathlib.Path(os.environ['TMPDIR'], 'executed').write_text(__file__)\n")
    data = wheel.getvalue()
    pin = ArtifactPin("archive-0", len(data), hashlib.sha256(data).hexdigest())
    spec = toolpins.Download("https://example.invalid/wheel", pin.sha256, pin.size,
                             extract_all_under="lib", unpacked=4096)
    c = replace(toolpins.COMPONENTS["gallery-dl"], downloads={"any": (spec,)})
    monkeypatch.setitem(toolpins.COMPONENTS, c.id, c)
    ToolReceipts(directory).install(c.id, store, {pin: io.BytesIO(data)})
    monkeypatch.chdir(tmp_path)
    (tmp_path / "gallery_dl.py").write_text("raise RuntimeError('shadowed')")
    monkeypatch.setenv("AO_GALLERYDL_BIN", "/old/internal/gallery-dl")
    job = Job("images", "capture.download", "https://example.invalid/item", str(tmp_path / "out"), {"tool": "gallery-dl"})
    ctx = JobContext(job)
    result = app.HANDLERS["capture.download"](job, ctx)
    path = Path((ctx.workdir / "executed").read_text())
    assert path.is_relative_to(directory) and not path.exists()
    assert result["meta"]["toolVersion"] == c.version


def test_resolver_never_signals_a_reused_group_id(monkeypatch, tmp_path):
    from ao_worker import download_resolver as resolver
    from unittest.mock import Mock
    import os

    monkeypatch.setattr(download_config, "_config", download_config.DownloadConfig("unavailable"))
    # A reaped group leader no longer owns its numeric ID. Simulate a different group with that ID.
    reaped = Mock(pid=43210, returncode=0)
    reaped.wait.return_value = 0
    observed = []
    present = True
    def probe(pid, sig):
        assert pid == reaped.pid
        observed.append(sig)
        if sig:
            pytest.fail("resolver signalled an unowned process group")
        if not present:
            raise ProcessLookupError
    monkeypatch.setattr(os, "killpg", probe)
    monkeypatch.setattr(JobContext, "popen", lambda *a, **k: reaped)
    job = Job("reused", "capture.download", "x", str(tmp_path / "out"), {})
    closed = []
    def run(job, ctx):
        ctx.stages.callback(closed.append, True)
        proc = ctx.popen(["unused"])
        ctx.wait(proc)
    try:
        resolver.with_runtime(run)(job, JobContext(job))
        assert observed and not closed
    finally:
        present = False
        resolver.with_runtime(lambda *_: {})(job, JobContext(job))
    assert closed == [True]


def test_external_source_ocr_skips_shadowing_working_directory(monkeypatch, tmp_path):
    from ao_worker import ocr
    import sys

    monkeypatch.chdir(tmp_path)
    (tmp_path / "ocrmypdf.py").write_text("raise RuntimeError('loaded cwd module')")
    trusted = tmp_path / "trusted"
    trusted.mkdir()
    (trusted / "ocrmypdf.py").write_text("print('trusted')")
    monkeypatch.setattr(download_config, "_config", download_config.DownloadConfig("external"))
    monkeypatch.setenv("AO_OCRMYPDF_BIN", "/stale")
    cmd = ocr.ocrmypdf_cmd()
    assert cmd[0] == sys.executable
    result = subprocess.run(cmd, env={"PYTHONPATH": str(trusted), "ORT_DISABLE_TELEMETRY": "1"}, capture_output=True, text=True)
    assert (result.returncode, result.stdout.strip()) == (0, "trusted")
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    assert ocr.ocrmypdf_cmd() == [sys.executable, "-m", "ocrmypdf"]


def test_retained_stages_share_a_bounded_job_admission_limit(monkeypatch, tmp_path):
    from ao_worker import download_resolver as resolver
    from ao_worker.jobs import JobError, MAX_RUNNING
    from unittest.mock import Mock
    import os

    owners = resolver._StageOwners()
    monkeypatch.setattr(resolver, "_owners", owners)
    timer = Mock()
    monkeypatch.setattr(resolver.threading, "Timer", timer)
    config = download_config.DownloadConfig("unavailable")
    monkeypatch.setattr(download_config, "_config", config)
    present = True
    def probe(pid, sig):
        assert sig == 0
        if not present:
            raise ProcessLookupError
    monkeypatch.setattr(os, "killpg", probe)
    procs = [Mock(pid=100 + n, returncode=0) for n in range(MAX_RUNNING)]
    monkeypatch.setattr(JobContext, "popen", lambda *a, **k: procs.pop())
    job = Job("cap", "capture.download", "x", str(tmp_path / "out"), {})
    closed = []
    def retain(job, ctx):
        ctx.stages.callback(closed.append, True)
        ctx.wait(ctx.popen(["unused"]))
    def empty(job, ctx):
        return {}
    try:
        for _ in range(MAX_RUNNING):
            resolver.with_runtime(retain)(job, JobContext(job))
        assert timer.call_count == 1
        timer.call_args.args[1]()  # No new timer if a group still exists after the grace period.
        assert timer.call_count == 1 and not closed
        with pytest.raises(JobError):
            resolver.with_runtime(empty)(job, JobContext(job))
        monkeypatch.setattr(download_config, "_config", None)
        assert resolver.with_runtime(empty)(job, JobContext(job)) == {}
    finally:
        present = False
        monkeypatch.setattr(download_config, "_config", config)
        assert resolver.with_runtime(empty)(job, JobContext(job)) == {}
    assert len(closed) == MAX_RUNNING
