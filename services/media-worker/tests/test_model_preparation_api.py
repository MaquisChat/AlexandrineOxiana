from __future__ import annotations

import hashlib
import io
import logging
import threading
from contextlib import contextmanager

import pytest

from ao_worker import download_config, external_model_receipts, model_prepare_job, model_stage, toolpins
from ao_worker.download_config import DownloadConfig


PATH = "/model-preparations"
NAME = "b" * 32


class Store:
    binding_id = "a" * 64
    component = "models"

    def __init__(self):
        self.artifacts = {}
        self.opens = []

    def store(self, source, *, size, sha256):
        data = source.read()
        assert len(data) == size
        assert hashlib.sha256(data).hexdigest() == sha256
        name = f".ao-artifact-{len(self.artifacts):032x}"
        self.artifacts[name] = data
        return name

    @contextmanager
    def open_file(self, generation):
        self.opens.append(generation)
        with io.BytesIO(self.artifacts[generation]) as stream:
            yield stream


@pytest.fixture
def external(tmp_path, monkeypatch):
    config = tmp_path / "settings"
    config.mkdir(mode=0o700)
    root = config / "external-model-jobs"
    receipts = config / "external-download-receipts"
    location = object()
    choice = DownloadConfig("external", location, receipts)
    monkeypatch.setattr(download_config, "_config", choice)
    revision, pins = toolpins.MODEL_PINS["tiny"]
    data = {name: name.encode("ascii") for name, _, _ in pins}
    synthetic_pins = tuple((name, hashlib.sha256(value).hexdigest(), len(value)) for name, value in data.items())
    synthetic = {"tiny": (revision, synthetic_pins)}
    monkeypatch.setattr(external_model_receipts, "MODEL_PINS", synthetic)
    monkeypatch.setattr(model_stage, "MODEL_PINS", synthetic)
    store = Store()
    external_model_receipts.ModelReceipts(receipts).install("tiny", store, {k: io.BytesIO(v) for k, v in data.items()})
    store.opens.clear()

    @contextmanager
    def verified_storage(descriptor, role):
        assert descriptor is location and role == "models"
        yield store

    monkeypatch.setattr(model_prepare_job, "open_storage", verified_storage)
    return root, store, data, revision


def submit(worker):
    status, body = worker.request("POST", PATH, {"model": "tiny", "job": NAME})
    assert status == 202 and body.keys() == {"id"}
    return body["id"]


def make_job(root):
    root.mkdir(mode=0o700)
    job = root / NAME
    job.mkdir(mode=0o700)
    return job


def test_only_authenticated_preparation_endpoint_accepts_exact_body(worker, external):
    root, store, _, _ = external
    request = {"model": "tiny", "job": NAME}
    for token in (None, "wrong"):
        assert worker.request("POST", PATH, request, token=token)[0] == 401
    for body in (
        [],
        {},
        request | {"model": "unknown"},
        request | {"model": []},
        request | {"job": f"../{NAME}"},
        request | {"job": NAME.upper()},
        request | {"path": "/private/anything"},
    ):
        assert worker.request("POST", PATH, body)[0] == 400
    assert worker.request("POST", "/jobs", {
        "type": "model.prepare", "input": "/some/input", "output": "/some/output", "params": request,
    })[0] == 400
    assert not root.exists()
    assert store.opens == []


def test_pinned_preparation_publishes_only_fixed_child_without_reporting_paths(worker, external, no_network, caplog):
    root, store, data, revision = external
    caplog.set_level(logging.DEBUG, logger="ao_worker")
    job = make_job(root)
    status = worker.wait(submit(worker))
    assert status["type"] == "model.prepare"
    assert status["status"] == "done"
    assert status["result"] == {}
    assert set(status) == {"id", "type", "status", "progress", "result"}
    assert {file.name for file in job.iterdir()} == {"models"}
    cache = job / "models" / toolpins.model_folder("tiny")
    assert (cache / "refs" / "main").read_text() == revision
    published = cache / "snapshots" / revision
    assert {item.name: item.read_bytes() for item in published.iterdir()} == data
    assert str(root) not in caplog.text and store.binding_id not in caplog.text
    assert not no_network.attempts


@pytest.mark.parametrize("mode", ["internal", "unavailable"])
def test_default_and_unavailable_selection_never_touch_job_root(worker, external, monkeypatch, mode):
    root, store, _, _ = external
    monkeypatch.setattr(download_config, "_config", DownloadConfig(mode))
    status = worker.wait(submit(worker))
    assert status["status"] == "failed"
    assert status["error"]["code"] == "MODEL_UNAVAILABLE"
    assert not root.exists()
    assert store.opens == []


def test_missing_and_substituted_local_job_are_never_created_or_used(worker, external, tmp_path):
    root, store, _, _ = external
    status = worker.wait(submit(worker))
    assert status["status"] == "failed"
    assert not root.exists()
    root.mkdir(mode=0o700)
    status = worker.wait(submit(worker))
    assert status["status"] == "failed"
    assert not (root / NAME).exists()
    substitute = tmp_path / "substitute"
    substitute.mkdir(mode=0o700)
    (root / NAME).symlink_to(substitute, target_is_directory=True)
    status = worker.wait(submit(worker))
    assert status["status"] == "failed"
    assert (root / NAME).is_symlink()
    assert list(substitute.iterdir()) == []
    assert store.opens == []


def test_replaced_storage_binding_does_not_use_previous_receipt(worker, external):
    root, store, _, _ = external
    job = make_job(root)
    store.binding_id = "c" * 64
    status = worker.wait(submit(worker))
    assert status["status"] == "failed"
    assert status["error"]["code"] == "MODEL_UNAVAILABLE"
    assert list(job.iterdir()) == []
    assert store.opens == []


def test_cancel_before_publication_releases_owned_stage_but_leaves_job(worker, external, monkeypatch):
    root, store, _, _ = external
    job = make_job(root)
    entered = threading.Event()
    release = threading.Event()
    original_open = store.open_file

    @contextmanager
    def pause_open(generation):
        entered.set()
        assert release.wait(5)
        with original_open(generation) as source:
            yield source

    monkeypatch.setattr(store, "open_file", pause_open)
    job_id = submit(worker)
    try:
        assert entered.wait(5)
        assert worker.request("POST", f"/jobs/{job_id}/cancel")[0] == 202
    finally:
        release.set()
    status = worker.wait(job_id)
    assert status["status"] == "cancelled"
    assert job.is_dir()
    assert list(job.iterdir()) == []
