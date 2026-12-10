from __future__ import annotations

import errno
import hashlib
import io
from contextlib import contextmanager
from types import SimpleNamespace

import pytest

from ao_worker import model_stage
from ao_worker.jobs import JobCancelled, JobError
from ao_worker.toolpins import MODEL_PINS


BINDING = "a" * 64


class Reader:
    binding_id = BINDING
    component = "models"

    def __init__(self, artifacts: dict[str, bytes]):
        self.artifacts = artifacts
        self.opened: list[str] = []

    @contextmanager
    def open_file(self, name: str):
        self.opened.append(name)
        with io.BytesIO(self.artifacts[name]) as file:
            yield file


@pytest.fixture
def job_stage(tmp_path):
    root = tmp_path / "model-work"
    root.mkdir(mode=0o700)
    (root / "job").mkdir(mode=0o700)
    with model_stage.open_job_stage(root, "job") as stage:
        yield stage


def receipt(revision, names, binding_id=BINDING):
    return model_stage.ModelReceipt(binding_id, revision, names)


@pytest.fixture
def snapshot(monkeypatch):
    files = {"model.bin": b"weights", "tokenizer.json": b"tokenizer"}
    revision = "pinned-revision"
    pins = tuple((name, hashlib.sha256(data).hexdigest(), len(data)) for name, data in files.items())
    monkeypatch.setattr(model_stage, "MODEL_PINS", {"tiny": (revision, pins)})
    names = {name: f".ao-artifact-{index:032x}" for index, name in enumerate(files)}
    return revision, files, names, Reader({names[name]: data for name, data in files.items()})


def test_verified_stage_contains_only_pinned_files_and_is_removed_on_exit(job_stage, snapshot):
    revision, files, names, reader = snapshot
    with model_stage.stage_model("tiny", receipt(revision, names), reader, job_stage) as stage:
        assert stage.parent == job_stage.path
        assert {item.name: item.read_bytes() for item in stage.iterdir()} == files
    assert list(job_stage.path.iterdir()) == []


@pytest.mark.parametrize("bad_data", [b"short", b"Tokenizer", b"tokenizer-more"])
def test_mismatch_in_last_file_never_exposes_partial_snapshot(job_stage, snapshot, bad_data):
    revision, _, names, reader = snapshot
    reader.artifacts[names["tokenizer.json"]] = bad_data
    with pytest.raises(JobError) as fail:
        with model_stage.stage_model("tiny", receipt(revision, names), reader, job_stage):
            pytest.fail("An unverified snapshot became visible")
    assert fail.value.code == "MODEL_UNAVAILABLE"
    assert list(job_stage.path.iterdir()) == []


def test_real_pin_boundary_rejects_missing_tokenizer_and_foreign_revision(job_stage):
    revision, pins = MODEL_PINS["large-v3"]
    generations = {name: f".ao-artifact-{index:032x}" for index, (name, _, _) in enumerate(pins)}
    reader = Reader({})
    for name, rev, files, code in (
        ("not-a-model", revision, generations, "INVALID_PARAMS"),
        ("large-v3", "different-revision", generations, "MODEL_UNAVAILABLE"),
        ("large-v3", revision, {key: value for key, value in generations.items() if key != "tokenizer.json"}, "MODEL_UNAVAILABLE"),
        ("large-v3", revision, {**generations, "../extra": ".ao-artifact-" + "f" * 32}, "MODEL_UNAVAILABLE"),
    ):
        with pytest.raises(JobError) as fail:
            with model_stage.stage_model(name, receipt(rev, files), reader, job_stage):
                pytest.fail("An invalid receipt became visible")
        assert fail.value.code == code
    assert reader.opened == []
    assert list(job_stage.path.iterdir()) == []


def test_real_snapshot_capacity_is_checked_before_opening_any_artifact(job_stage, monkeypatch):
    revision, pins = MODEL_PINS["large-v3"]
    required = sum(size for _, _, size in pins)
    monkeypatch.setattr(model_stage.os, "fstatvfs", lambda _: SimpleNamespace(f_bavail=required, f_frsize=1))
    names = {name: f".ao-artifact-{index:032x}" for index, (name, _, _) in enumerate(pins)}
    reader = Reader({})
    with pytest.raises(JobError) as fail:
        with model_stage.stage_model("large-v3", receipt(revision, names), reader, job_stage):
            pytest.fail("An oversized snapshot became visible")
    assert fail.value.code == "TOOL_WRITE_FAILED"
    assert reader.opened == []
    assert list(job_stage.path.iterdir()) == []


def test_cancellation_and_consumer_exception_remove_owned_stage(job_stage, snapshot):
    revision, _, names, reader = snapshot
    with pytest.raises(JobCancelled):
        with model_stage.stage_model("tiny", receipt(revision, names), reader, job_stage, cancelled=lambda: True):
            pytest.fail("A cancelled snapshot became visible")
    assert list(job_stage.path.iterdir()) == []
    with pytest.raises(RuntimeError, match="consumer failed"):
        with model_stage.stage_model("tiny", receipt(revision, names), reader, job_stage):
            raise RuntimeError("consumer failed")
    assert list(job_stage.path.iterdir()) == []


def test_reads_are_bounded_and_stop_one_byte_past_the_pin(job_stage, snapshot):
    revision, _, names, _ = snapshot
    reads = []

    class Overlong(Reader):
        @contextmanager
        def open_file(self, name):
            class Stream(io.BytesIO):
                def read(self, size=-1):
                    assert 0 < size <= model_stage.CHUNK
                    reads.append(size)
                    return super().read(size)

            with Stream(b"weights" + b"x" * (2 * model_stage.CHUNK)) as stream:
                yield stream

    with pytest.raises(JobError):
        with model_stage.stage_model("tiny", receipt(revision, names), Overlong({}), job_stage):
            pytest.fail("An overlong artifact became visible")
    assert reads == [len(b"weights") + 1]
    assert list(job_stage.path.iterdir()) == []


def test_external_read_failure_does_not_report_path_or_leave_a_stage(job_stage, snapshot):
    revision, _, names, _ = snapshot

    class Disconnected(Reader):
        def open_file(self, name):
            raise OSError(errno.EIO, "disconnected", "/private/user/downloads")

    with pytest.raises(JobError) as fail:
        with model_stage.stage_model("tiny", receipt(revision, names), Disconnected({}), job_stage):
            pytest.fail("The disconnected snapshot became visible")
    assert fail.value.code == "MODEL_UNAVAILABLE"
    assert "/private/user/downloads" not in str(fail.value.to_json())
    assert list(job_stage.path.iterdir()) == []


@pytest.mark.parametrize(("binding_id", "component"), [("b" * 64, "models"), (BINDING, "tools")])
def test_receipt_must_match_a_live_models_directory_without_io(job_stage, snapshot, binding_id, component):
    revision, _, names, reader = snapshot
    reader.binding_id = binding_id
    reader.component = component
    with pytest.raises(JobError) as fail:
        with model_stage.stage_model("tiny", receipt(revision, names), reader, job_stage):
            pytest.fail("The wrong storage binding or component was accepted")
    assert fail.value.code == "MODEL_UNAVAILABLE"
    assert reader.opened == []
    assert list(job_stage.path.iterdir()) == []


@pytest.mark.parametrize("bad_directory", ["symlink-job", "symlink-root", "public-root", "public-job"])
def test_job_directory_must_be_private_and_no_follow(tmp_path, bad_directory):
    root = tmp_path / "model-work"
    root.mkdir(mode=0o700)
    job = root / "job"
    job.mkdir(mode=0o700)
    if bad_directory == "symlink-job":
        alias = root / "alias"
        alias.symlink_to(job, target_is_directory=True)
        job = alias
    elif bad_directory == "symlink-root":
        alias = tmp_path / "alias"
        alias.symlink_to(root, target_is_directory=True)
        root = alias
    else:
        (root if bad_directory == "public-root" else job).chmod(0o770)
    with pytest.raises(OSError):
        with model_stage.open_job_stage(root, job.name):
            pytest.fail("An unsafe job directory was accepted")


def test_job_directory_must_be_owned_by_the_service_user(tmp_path, monkeypatch):
    root = tmp_path / "model-work"
    root.mkdir(mode=0o700)
    job = root / "job"
    job.mkdir(mode=0o700)
    job_info = job.stat()
    fstat = model_stage.os.fstat

    def foreign_owner(fd):
        info = fstat(fd)
        if model_stage.os.path.samestat(info, job_info):
            return SimpleNamespace(st_uid=info.st_uid + 1, st_mode=info.st_mode)
        return info

    monkeypatch.setattr(model_stage.os, "fstat", foreign_owner)
    with pytest.raises(PermissionError):
        with model_stage.open_job_stage(root, job.name):
            pytest.fail("A directory owned by another user was accepted")


def test_replacing_job_path_during_copy_does_not_publish_or_write_to_replacement(job_stage, snapshot):
    revision, _, names, reader = snapshot
    original = job_stage.path.with_name("moved")

    class Swap(Reader):
        @contextmanager
        def open_file(self, name):
            if not self.opened:
                job_stage.path.rename(original)
                job_stage.path.mkdir(mode=0o700)
            with super().open_file(name) as source:
                yield source

    with pytest.raises(JobError):
        with model_stage.stage_model("tiny", receipt(revision, names), Swap(reader.artifacts), job_stage):
            pytest.fail("A snapshot was published through a replacement directory")
    assert list(job_stage.path.iterdir()) == []
    assert list(original.iterdir()) == []
