import hashlib
import io
import stat
import threading
from contextlib import contextmanager

import pytest

from ao_worker import external_tool_receipts as receipts


class Artifacts:
    """Inert external storage. The test can replace any generation after verification."""

    def __init__(self, binding_id="a" * 64, component="tools"):
        self.binding_id = binding_id
        self.component = component
        self.files = {}
        self.opened = []

    def store(self, source, *, size, sha256):
        name = f".ao-artifact-{len(self.files):032x}"
        self.files[name] = source.read()
        return name

    @contextmanager
    def open_file(self, name):
        self.opened.append(name)
        yield io.BytesIO(self.files[name])


def pin(name, content):
    return receipts.ArtifactPin(name, len(content), hashlib.sha256(content).hexdigest())


def install(vault, artifacts, *inputs):
    return vault.install("ffmpeg", artifacts, {pin(name, data): io.BytesIO(data) for name, data in inputs})


@pytest.fixture
def setup(tmp_path):
    return receipts.ToolReceipts(tmp_path / "receipts"), Artifacts()


def test_only_recorded_generations_stage_in_private_files(setup):
    vault, artifacts = setup
    artifacts.store(io.BytesIO(b"orphan"), size=6, sha256="")
    with pytest.raises(receipts.ReceiptError), vault.stage("ffmpeg", artifacts):
        pytest.fail("an unrecorded artifact was admitted")
    assert artifacts.opened == []

    install(vault, artifacts, ("ffmpeg.zip", b"mpeg"), ("ffprobe.zip", b"probe"))
    with pytest.raises(receipts.ReceiptError), vault.stage(
        "ffmpeg", artifacts, expected_pins=(pin("ffmpeg.zip", b"other platform"),),
    ):
        pytest.fail("unexpected pins were admitted")
    with vault.stage("ffmpeg", artifacts) as stage:
        assert (stage / "ffmpeg.zip").read_bytes() == b"mpeg"
        assert (stage / "ffprobe.zip").read_bytes() == b"probe"
        assert stat.S_IMODE(stage.stat().st_mode) == 0o700
        assert stat.S_IMODE((stage / "ffmpeg.zip").stat().st_mode) == 0o600
    assert not stage.exists()
    assert all(stat.S_IMODE(p.stat().st_mode) == 0o600 for p in stage.parent.glob("*.json"))


def test_receipts_from_two_verified_tools_directories_are_isolated(setup):
    vault, first = setup
    second = Artifacts(binding_id="b" * 64)
    install(vault, first, ("ffmpeg.zip", b"first disk"))
    name = next(iter(first.files))
    second.files[name] = first.files[name]
    with pytest.raises(receipts.ReceiptError), vault.stage("ffmpeg", second):
        pytest.fail("a receipt from the first directory was admitted on the second")
    assert second.opened == []
    install(vault, second, ("ffmpeg.zip", b"other disk"))

    for storage, expected in ((first, b"first disk"), (second, b"other disk")):
        with vault.stage("ffmpeg", storage) as stage:
            assert (stage / "ffmpeg.zip").read_bytes() == expected


def test_model_handle_cannot_create_receipts_or_stage_tools(setup):
    vault, _ = setup
    models = Artifacts(component="models")
    with pytest.raises(receipts.ReceiptError, match="tools directory"):
        install(vault, models, ("ffmpeg.zip", b"tool"))
    with pytest.raises(receipts.ReceiptError, match="tools directory"), vault.stage("ffmpeg", models):
        pytest.fail("a models handle supplied tools")
    assert not vault.directory.exists()
    assert not models.files and not models.opened


def test_failed_parent_sync_prevents_initial_publication_and_stage_does_not_create_directory(setup, monkeypatch):
    vault, artifacts = setup
    with pytest.raises(receipts.ReceiptError), vault.stage("ffmpeg", artifacts):
        pytest.fail("a missing receipts directory supplied a receipt")
    assert not vault.directory.exists()

    def refuse_sync(fd):
        assert receipts.os.fstat(fd).st_ino == vault.directory.parent.stat().st_ino
        raise OSError("parent sync failed")

    with monkeypatch.context() as m:
        m.setattr(receipts.os, "fsync", refuse_sync)
        with pytest.raises(OSError, match="parent sync failed"):
            install(vault, artifacts, ("ffmpeg.zip", b"not yet"))
    assert not list(vault.directory.iterdir())
    assert not artifacts.files
    install(vault, artifacts, ("ffmpeg.zip", b"after sync"))
    with vault.stage("ffmpeg", artifacts) as stage:
        assert (stage / "ffmpeg.zip").read_bytes() == b"after sync"


@pytest.mark.parametrize("contents", [b"same", b"x", b"too many bytes"])
def test_rejects_replaced_external_content_and_cleans_private_staging(setup, contents):
    vault, artifacts = setup
    install(vault, artifacts, ("ffmpeg.zip", b"good"))
    (name,) = artifacts.files
    artifacts.files[name] = contents
    with pytest.raises(receipts.ReceiptError), vault.stage("ffmpeg", artifacts):
        pytest.fail("tampered bytes were admitted")
    assert not list(vault.directory.glob(".stage-*"))


def test_failed_multi_artifact_update_preserves_old_receipt(setup):
    vault, artifacts = setup
    install(vault, artifacts, ("ffmpeg.zip", b"old"))
    with pytest.raises(receipts.ReceiptError):
        vault.install("ffmpeg", artifacts, {
            pin("ffmpeg.zip", b"new"): io.BytesIO(b"new"),
            pin("ffprobe.zip", b"expected"): io.BytesIO(b"altered!"),
        })
    with vault.stage("ffmpeg", artifacts) as stage:
        assert (stage / "ffmpeg.zip").read_bytes() == b"old"
        assert not (stage / "ffprobe.zip").exists()


def test_failed_receipt_replace_preserves_previous_and_never_activates_new_bytes(setup, monkeypatch):
    vault, artifacts = setup
    install(vault, artifacts, ("ffmpeg.zip", b"old"))

    def refuse_publication(*args):
        raise OSError("receipt update interrupted before publication")

    with monkeypatch.context() as m:
        m.setattr(receipts.os, "replace", refuse_publication)
        with pytest.raises(OSError, match="interrupted"):
            install(vault, artifacts, ("ffmpeg.zip", b"new"))
    assert b"new" in artifacts.files.values()
    assert not list(vault.directory.glob(".receipt-*"))
    with vault.stage("ffmpeg", artifacts) as stage:
        assert (stage / "ffmpeg.zip").read_bytes() == b"old"


def test_directory_sync_failure_reports_uncertainty_after_publication(setup, monkeypatch):
    vault, artifacts = setup
    install(vault, artifacts, ("ffmpeg.zip", b"old"))
    fsync = receipts.os.fsync

    def refuse_directory_sync(fd):
        if receipts.os.fstat(fd).st_ino == vault.directory.stat().st_ino:
            raise OSError("directory sync interrupted")
        fsync(fd)

    with monkeypatch.context() as m:
        m.setattr(receipts.os, "fsync", refuse_directory_sync)
        with pytest.raises(receipts.ReceiptDurabilityError):
            install(vault, artifacts, ("ffmpeg.zip", b"new"))
    assert b"old" in artifacts.files.values()
    with vault.stage("ffmpeg", artifacts) as stage:
        assert (stage / "ffmpeg.zip").read_bytes() == b"new"


def test_concurrent_update_serializes_writers_and_readers_see_complete_receipt(setup):
    vault, artifacts = setup
    install(vault, artifacts, ("ffmpeg.zip", b"old"), ("ffprobe.zip", b"old"))
    first_in_store, release_first, second_started = (threading.Event() for _ in range(3))
    observations = []
    errors = []
    store = artifacts.store

    def delayed_store(source, **kwargs):
        data = source.read()
        observations.append(data)
        if data == b"first":
            first_in_store.set()
            assert release_first.wait(5)
        return store(io.BytesIO(data), **kwargs)

    def update(content, started=None):
        try:
            if started:
                started.set()
            install(vault, artifacts, ("ffmpeg.zip", content), ("ffprobe.zip", content + b" probe"))
        except BaseException as exc:
            errors.append(exc)

    artifacts.store = delayed_store
    first = threading.Thread(target=update, args=(b"first",))
    second = threading.Thread(target=update, args=(b"second", second_started))
    first.start()
    try:
        assert first_in_store.wait(5)
        second.start()
        assert second_started.wait(5)
        with vault.stage("ffmpeg", artifacts) as stage:
            assert (stage / "ffmpeg.zip").read_bytes() == (stage / "ffprobe.zip").read_bytes() == b"old"
    finally:
        release_first.set()
        first.join(5)
        if second.ident is not None:
            second.join(5)
    assert not first.is_alive() and not second.is_alive()
    assert not errors
    assert observations == [b"first", b"first probe", b"second", b"second probe"]
    with vault.stage("ffmpeg", artifacts) as stage:
        assert (stage / "ffmpeg.zip").read_bytes() == b"second"
        assert (stage / "ffprobe.zip").read_bytes() == b"second probe"


def test_a_reader_uses_its_receipt_snapshot_even_when_current_receipt_changes(setup):
    vault, artifacts = setup
    install(vault, artifacts, ("ffmpeg.zip", b"old ffmpeg"), ("ffprobe.zip", b"old ffprobe"))
    old_generations = tuple(artifacts.files)
    open_file = artifacts.open_file

    @contextmanager
    def replace_current_before_reading(generation):
        artifacts.open_file = open_file
        install(vault, artifacts, ("ffmpeg.zip", b"new ffmpeg"), ("ffprobe.zip", b"new ffprobe"))
        with open_file(generation) as source:
            yield source

    artifacts.open_file = replace_current_before_reading
    with vault.stage("ffmpeg", artifacts) as stage:
        assert (stage / "ffmpeg.zip").read_bytes() == b"old ffmpeg"
        assert (stage / "ffprobe.zip").read_bytes() == b"old ffprobe"
    assert all(generation in artifacts.files for generation in old_generations)
    with vault.stage("ffmpeg", artifacts) as stage:
        assert (stage / "ffmpeg.zip").read_bytes() == b"new ffmpeg"
        assert (stage / "ffprobe.zip").read_bytes() == b"new ffprobe"


def test_refuses_public_receipt_directory_and_symbolic_link(tmp_path):
    public = tmp_path / "public"
    public.mkdir(mode=0o755)
    public.chmod(0o755)
    alias = tmp_path / "alias"
    alias.symlink_to(public)
    for path in (public, alias):
        with pytest.raises(receipts.ReceiptError):
            install(receipts.ToolReceipts(path), Artifacts(), ("ffmpeg.zip", b"good"))


def test_refuses_nonprivate_and_linked_receipt_files(setup):
    vault, artifacts = setup
    install(vault, artifacts, ("ffmpeg.zip", b"good"))
    (receipt,) = vault.directory.glob("*.json")
    receipt.chmod(0o644)
    artifacts.opened.clear()
    with pytest.raises(receipts.ReceiptError, match="private file"), vault.stage("ffmpeg", artifacts):
        pytest.fail("a public receipt was read")
    receipt.chmod(0o600)
    target = receipt.rename(vault.directory / "renamed")
    receipt.symlink_to(target)
    with pytest.raises(receipts.ReceiptError), vault.stage("ffmpeg", artifacts):
        pytest.fail("a linked receipt was read")
    assert artifacts.opened == []
