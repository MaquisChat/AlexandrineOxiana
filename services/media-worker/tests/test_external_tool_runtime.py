import hashlib
import io
import os
import stat
import zipfile
from contextlib import contextmanager
from dataclasses import replace

import pytest

from ao_worker import toolpins, unpack
from ao_worker.external_tool_receipts import ArtifactPin, ReceiptError, ToolReceipts
from ao_worker.external_tool_runtime import stage_static_tool
from ao_worker.fetch import ToolInstallError


class Artifacts:
    binding_id = "a" * 64
    component = "tools"

    def __init__(self):
        self.files = {}

    def store(self, source, *, size, sha256):
        name = f".ao-artifact-{len(self.files):032x}"
        self.files[name] = source.read()
        return name

    @contextmanager
    def open_file(self, name):
        yield io.BytesIO(self.files[name])


def archive(*entries):
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w") as zip_file:
        for name, contents in entries:
            zip_file.writestr(name, contents)
    return data.getvalue()


def download(data, **layout):
    return toolpins.Download("https://example.invalid/pinned", hashlib.sha256(data).hexdigest(), len(data), **layout)


def component(monkeypatch, archives, executables=()):
    tool = toolpins.Component(
        "test-tool", "Test tool", "1", "MIT", "pinned", "tools", "test-tool",
        downloads={"any": tuple(archives)}, executables=executables,
    )
    monkeypatch.setitem(toolpins.COMPONENTS, tool.id, tool)
    return tool


def install(vault, storage, tool, *contents):
    vault.install(tool.id, storage, {
        ArtifactPin(f"archive-{idx}", len(data), hashlib.sha256(data).hexdigest()): io.BytesIO(data)
        for idx, data in enumerate(contents)
    })


@pytest.fixture
def setup(tmp_path):
    return ToolReceipts(tmp_path / "receipts"), Artifacts()


def test_verified_ffmpeg_pair_handoff_is_private_and_lifetime_scoped(setup, monkeypatch):
    vault, storage = setup
    mpeg = archive(("ffmpeg", b"mpeg"), ("not-selected", b"ignored"))
    probe = archive(("ffprobe", b"probe"))
    tool = component(monkeypatch, (
        download(mpeg, extract=(("ffmpeg", "ffmpeg"),), unpacked=16),
        download(probe, extract=(("ffprobe", "ffprobe"),), unpacked=16),
    ), executables=("ffmpeg", "ffprobe"))
    install(vault, storage, tool, mpeg, probe)
    previous_path = os.environ.get("PATH")
    with stage_static_tool(tool, storage, vault) as stage:
        assert stage.is_absolute()
        assert stat.S_IMODE(stage.stat().st_mode) == 0o700
        assert {file.name for file in stage.iterdir()} == {"ffmpeg", "ffprobe"}
        assert (stage / "ffmpeg").read_bytes() == b"mpeg"
        assert (stage / "ffprobe").read_bytes() == b"probe"
        assert all(stat.S_IMODE(path.stat().st_mode) == 0o700 for path in stage.iterdir())
        assert os.environ.get("PATH") == previous_path
    assert not stage.exists()
    assert not list(vault.directory.glob(".stage-*"))


def test_gallery_module_and_tessdata_use_their_pinned_layout_without_execute_bits(setup, monkeypatch):
    vault, storage = setup
    wheel = archive(("gallery_dl/__init__.py", b"# module"))
    tessdata = b"language data"
    tool = component(monkeypatch, (
        download(wheel, extract_all_under="lib", unpacked=32),
        download(tessdata, save_as="eng.traineddata"),
    ))
    install(vault, storage, tool, wheel, tessdata)
    with pytest.raises(RuntimeError, match="consumer stops"), stage_static_tool(tool, storage, vault) as stage:
        for path, content in ((stage / "lib/gallery_dl/__init__.py", b"# module"), (stage / "eng.traineddata", tessdata)):
            assert path.read_bytes() == content
            assert stat.S_IMODE(path.stat().st_mode) & 0o111 == 0
        raise RuntimeError("consumer stops")
    assert not stage.exists()


def test_rejects_valid_receipt_for_a_different_pin_before_runtime_handoff(setup, monkeypatch):
    vault, storage = setup
    trusted, other = b"correct", b"altered"
    tool = component(monkeypatch, (download(trusted, save_as="deno"),), executables=("deno",))
    install(vault, storage, tool, other)
    with pytest.raises(ReceiptError, match="expected pins"), stage_static_tool(tool, storage, vault):
        pytest.fail("receipt without the current built-in pin was exposed")
    assert not list(vault.directory.glob(".stage-*"))


def test_unregistered_component_and_dynamic_updater_are_not_static_tools(setup):
    vault, storage = setup
    for tool in (replace(toolpins.DENO), toolpins.YTDLP):
        with pytest.raises(ValueError, match="built-in static tool"), stage_static_tool(tool, storage, vault):
            pytest.fail("an unapproved component was exposed")
    assert not vault.directory.exists()


def test_all_artifacts_are_verified_before_unpacking_starts(setup, monkeypatch):
    vault, storage = setup
    mpeg = archive(("ffmpeg", b"mpeg"))
    probe = archive(("ffprobe", b"probe"))
    tool = component(monkeypatch, (
        download(mpeg, extract=(("ffmpeg", "ffmpeg"),), unpacked=16),
        download(probe, extract=(("ffprobe", "ffprobe"),), unpacked=16),
    ))
    install(vault, storage, tool, mpeg, probe)
    storage.files[list(storage.files)[1]] = b"#" * len(probe)

    def unexpected_unpack(*args, **kwargs):
        pytest.fail("tried to unpack before verifying the complete receipt")

    monkeypatch.setattr(unpack, "extract_zip", unexpected_unpack)
    with pytest.raises(ReceiptError, match="digest"), stage_static_tool(tool, storage, vault):
        pytest.fail("tampered bytes were exposed")
    assert not list(vault.directory.glob(".stage-*"))


@pytest.mark.parametrize("bad", ["../outside", "link"])
def test_verified_archive_with_a_link_or_traversal_never_reaches_a_caller(setup, monkeypatch, bad):
    vault, storage = setup
    entry = zipfile.ZipInfo(bad)
    if bad == "link":
        entry.create_system = 3
        entry.external_attr = (stat.S_IFLNK | 0o777) << 16
    data = archive(("deno", b"runtime"), (entry, b"outside"))
    # Even a correct archive pin does not bypass validation of unselected entries.
    tool = component(monkeypatch, (download(data, extract=(("deno", "deno"),), unpacked=32),), executables=("deno",))
    install(vault, storage, tool, data)
    with pytest.raises(ToolInstallError, match="archive was refused"), stage_static_tool(tool, storage, vault):
        pytest.fail("unsafe archive yielded a runtime")
    assert not list(vault.directory.glob(".stage-*"))


def test_refuses_runtime_when_a_declared_executable_is_missing(setup, monkeypatch):
    vault, storage = setup
    data = b"one program"
    tool = component(monkeypatch, (download(data, save_as="ffmpeg"),), executables=("ffmpeg", "ffprobe"))
    install(vault, storage, tool, data)
    with pytest.raises(ToolInstallError, match="expected file"), stage_static_tool(tool, storage, vault):
        pytest.fail("incomplete executable set yielded a runtime")
    assert not list(vault.directory.glob(".stage-*"))
