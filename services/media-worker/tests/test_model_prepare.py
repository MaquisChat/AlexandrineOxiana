from __future__ import annotations

import hashlib
import io
import socket
from contextlib import contextmanager

import pytest

from ao_worker import model_prepare, model_stage, toolpins, transcribe
from ao_worker.jobs import JobCancelled, JobError
from ao_worker.model_prepare import prepare_model


class Reader:
    binding_id = "a" * 64
    component = "models"

    def __init__(self, artifacts):
        self.artifacts = artifacts

    @contextmanager
    def open_file(self, name):
        if name not in self.artifacts:
            raise FileNotFoundError(name)
        with io.BytesIO(self.artifacts[name]) as stream:
            yield stream


@pytest.fixture
def snapshot(monkeypatch):
    revision, actual_pins = toolpins.MODEL_PINS["tiny"]
    files = {name: f"fixture for {name}".encode() for name, _, _ in actual_pins}
    pins = tuple((name, hashlib.sha256(data).hexdigest(), len(data)) for name, data in files.items())
    monkeypatch.setattr(model_stage, "MODEL_PINS", {"tiny": (revision, pins)})
    monkeypatch.setattr(toolpins, "MODEL_PINS", {"tiny": (revision, pins)})
    names = {name: f".ao-artifact-{index:032x}" for index, name in enumerate(files)}
    reader = Reader({names[name]: data for name, data in files.items()})
    return model_stage.ModelReceipt(reader.binding_id, revision, names), reader, files


@pytest.fixture
def job(tmp_path):
    root = tmp_path / "app-model-jobs"
    root.mkdir(mode=0o700)
    (root / "job").mkdir(mode=0o700)
    with model_stage.open_job_stage(root, "job") as job:
        yield job


def test_prepared_cache_is_resolved_by_existing_offline_model_lookup(job, snapshot, monkeypatch):
    def refuse_network(*args, **kwargs):
        pytest.fail("The offline model lookup attempted a network request")

    monkeypatch.setattr(socket.socket, "connect", refuse_network)
    monkeypatch.setattr(socket.socket, "connect_ex", refuse_network)
    receipt, reader, files = snapshot
    root = prepare_model("tiny", receipt, reader, job)
    assert root == job.path / "models"
    assert {entry.name for entry in job.path.iterdir()} == {"models"}
    repo = root / toolpins.model_folder("tiny")
    assert (repo / "refs" / "main").read_text(encoding="ascii") == receipt.revision
    published = repo / "snapshots" / receipt.revision
    assert {p.name: p.read_bytes() for p in published.iterdir()} == files
    monkeypatch.setenv("AO_MODELS_DIR", str(root))
    assert transcribe.model_path("tiny") == str(published)


def test_missing_external_file_cannot_publish_model_cache(job, snapshot):
    receipt, reader, _ = snapshot
    del reader.artifacts[receipt.generations["tokenizer.json"]]
    with pytest.raises(JobError) as failure:
        prepare_model("tiny", receipt, reader, job)
    assert failure.value.code == "MODEL_UNAVAILABLE"
    assert list(job.path.iterdir()) == []


def test_cancel_after_cache_is_assembled_removes_owned_stages(job, snapshot):
    receipt, reader, _ = snapshot
    with pytest.raises(JobCancelled):
        prepare_model("tiny", receipt, reader, job, cancelled=lambda: (job.path / ".model-prepare").exists())
    assert list(job.path.iterdir()) == []


def test_never_replaces_a_published_model_cache(job, snapshot):
    receipt, reader, _ = snapshot
    cache = prepare_model("tiny", receipt, reader, job)
    original_inode = cache.stat().st_ino
    with pytest.raises(JobError):
        prepare_model("tiny", receipt, reader, job)
    assert cache.stat().st_ino == original_inode
    assert {entry.name for entry in job.path.iterdir()} == {"models"}


def test_empty_destination_created_after_absence_check_is_not_replaced(job, snapshot):
    receipt, reader, _ = snapshot
    destination = job.path / "models"
    original_inode = None

    def insert_destination():
        nonlocal original_inode
        if (job.path / ".model-prepare").exists():
            destination.mkdir(mode=0o700)
            original_inode = destination.stat().st_ino
        return False

    with pytest.raises(JobError):
        prepare_model("tiny", receipt, reader, job, cancelled=insert_destination)
    assert original_inode is not None
    assert destination.stat().st_ino == original_inode
    assert list(destination.iterdir()) == []
    assert {entry.name for entry in job.path.iterdir()} == {"models"}


def test_missing_exclusive_rename_refuses_publication_without_fallback(job, snapshot, monkeypatch):
    receipt, reader, _ = snapshot
    from ao_worker import exclusive_rename
    monkeypatch.setattr(exclusive_rename.ctypes, "CDLL", lambda *args, **kwargs: object())
    with pytest.raises(JobError):
        prepare_model("tiny", receipt, reader, job)
    assert list(job.path.iterdir()) == []


def test_symlink_at_final_path_is_not_followed_or_modified(job, snapshot, tmp_path):
    receipt, reader, _ = snapshot
    directory = tmp_path / "outside-job"
    directory.mkdir()
    (job.path / "models").symlink_to(directory, target_is_directory=True)
    with pytest.raises(JobError):
        prepare_model("tiny", receipt, reader, job)
    assert (job.path / "models").is_symlink()
    assert {entry.name for entry in job.path.iterdir()} == {"models"}
    assert list(directory.iterdir()) == []
