from __future__ import annotations

import hashlib
import io
from contextlib import contextmanager

import pytest

from ao_worker import external_model_receipts, model_stage
from ao_worker.external_tool_receipts import ArtifactPin, ReceiptError, ToolReceipts
from ao_worker.jobs import JobError


class Store:
    def __init__(self, binding_id="a" * 64, component="models"):
        self.binding_id = binding_id
        self.component = component
        self.artifacts = {}
        self.reads = 0

    def store(self, source, *, size, sha256):
        content = source.read()
        if len(content) != size or hashlib.sha256(content).hexdigest() != sha256:
            raise ReceiptError("Artifact did not verify.")
        generation = f".ao-artifact-{len(self.artifacts):032x}"
        self.artifacts[generation] = content
        return generation

    @contextmanager
    def open_file(self, generation):
        self.reads += 1
        with io.BytesIO(self.artifacts[generation]) as stream:
            yield stream

    @contextmanager
    def removing(self, generation):
        if generation not in self.artifacts:
            yield None
            return
        with self.open_file(generation) as source:
            yield source
        del self.artifacts[generation]


def streams(files):
    return {name: io.BytesIO(data) for name, data in files.items()}


@pytest.fixture
def pinned_models(monkeypatch):
    files = {"model.bin": b"tiny weights", "tokenizer.json": b"tokenizer"}
    revision = "a" * 40
    pins = tuple((name, hashlib.sha256(data).hexdigest(), len(data)) for name, data in files.items())
    alternate = files | {"model.bin": b"small weights"}
    small_pins = tuple((name, hashlib.sha256(data).hexdigest(), len(data)) for name, data in alternate.items())
    all_pins = {"tiny": (revision, pins), "small": (revision, small_pins)}
    monkeypatch.setattr(external_model_receipts, "MODEL_PINS", all_pins)
    monkeypatch.setattr(model_stage, "MODEL_PINS", all_pins)
    return files, revision


def test_latest_complete_receipt_stages_without_reading_bytes_until_job(tmp_path, pinned_models):
    files, revision = pinned_models
    vault = external_model_receipts.ModelReceipts(tmp_path / "receipts")
    store = Store()
    vault.install("tiny", store, streams(files))
    original = vault.read("tiny", store)
    vault.install("tiny", store, streams(files))
    store.reads = 0
    latest = vault.read("tiny", store)
    assert store.reads == 0
    assert latest.binding_id == store.binding_id
    assert latest.revision == revision
    assert latest.generations != original.generations

    root = tmp_path / "jobs"
    root.mkdir(mode=0o700)
    (root / "job").mkdir(mode=0o700)
    with model_stage.open_job_stage(root, "job") as job:
        with model_stage.stage_model("tiny", latest, store, job) as snapshot:
            assert {p.name: p.read_bytes() for p in snapshot.iterdir()} == files


def test_incomplete_inputs_or_failed_update_cannot_replace_valid_model_receipt(tmp_path, pinned_models):
    files, _ = pinned_models
    vault = external_model_receipts.ModelReceipts(tmp_path / "receipts")
    store = Store()
    with pytest.raises(ReceiptError):
        vault.install("tiny", store, streams({"model.bin": files["model.bin"]}))
    assert not store.artifacts
    vault.install("tiny", store, streams(files))
    original = vault.read("tiny", store)
    with pytest.raises(ReceiptError):
        vault.install("tiny", store, streams(files | {"tokenizer.json": b"Tokenizer"}))
    assert vault.read("tiny", store) == original


@pytest.mark.parametrize("bad_store", [Store(component="tools"), Store(binding_id="A" * 64)])
def test_wrong_role_or_invalid_binding_refused_before_any_receipt_or_artifact_io(tmp_path, pinned_models, bad_store):
    files, _ = pinned_models
    directory = tmp_path / "receipts"
    vault = external_model_receipts.ModelReceipts(directory)
    with pytest.raises(ReceiptError):
        vault.install("tiny", bad_store, streams(files))
    with pytest.raises(ReceiptError):
        vault.read("tiny", bad_store)
    assert not directory.exists()
    assert not bad_store.artifacts
    assert bad_store.reads == 0


def test_receipt_bound_to_current_drive_model_family_and_revision(tmp_path, pinned_models, monkeypatch):
    files, revision = pinned_models
    vault = external_model_receipts.ModelReceipts(tmp_path / "receipts")
    store = Store()
    vault.install("tiny", store, streams(files))
    with pytest.raises(ReceiptError):
        vault.read("tiny", Store(binding_id="b" * 64))
    with pytest.raises(ReceiptError):
        vault.read("small", store)
    pins = external_model_receipts.MODEL_PINS["tiny"][1]
    monkeypatch.setattr(external_model_receipts, "MODEL_PINS", {"tiny": ("b" * 40, pins)})
    with pytest.raises(ReceiptError):
        vault.read("tiny", store)
    changed_pins = pins[:-1] + (("tokenizer.json", "c" * 64, len(files["tokenizer.json"])),)
    monkeypatch.setattr(external_model_receipts, "MODEL_PINS", {"tiny": (revision, changed_pins)})
    with pytest.raises(ReceiptError):
        vault.read("tiny", store)


def test_pin_revision_bump_keeps_old_generations_owned_for_explicit_removal(tmp_path, pinned_models, monkeypatch):
    files, original_revision = pinned_models
    directory = tmp_path / "receipts"
    vault = external_model_receipts.ModelReceipts(directory)
    store = Store()
    vault.install("tiny", store, streams(files))
    original = vault.read("tiny", store)
    orphan = ".ao-artifact-" + "f" * 32
    store.artifacts[orphan] = b"unreceipted"

    # Revision changes alone invalidate the active receipt, even if all hashes match.
    new_revision = "b" * 40
    assert new_revision != original_revision
    _, pins = external_model_receipts.MODEL_PINS["tiny"]
    monkeypatch.setitem(external_model_receipts.MODEL_PINS, "tiny", (new_revision, pins))
    with pytest.raises(ReceiptError):
        vault.read("tiny", store)
    root = tmp_path / "jobs"
    root.mkdir(mode=0o700)
    (root / "job").mkdir(mode=0o700)
    with model_stage.open_job_stage(root, "job") as job:
        with pytest.raises(JobError), model_stage.stage_model("tiny", original, store, job):
            pytest.fail("a previous revision was staged")

    vault.install("tiny", store, streams(files))
    current = vault.read("tiny", store)
    assert current.revision == new_revision
    assert current.generations != original.generations
    assert all(name in store.artifacts for name in original.generations.values())

    assert vault.remove("tiny", store, lambda: None)
    assert store.artifacts == {orphan: b"unreceipted"}
    assert not list(directory.glob("models-*.json"))


def test_tool_names_and_receipts_stay_disjoint(tmp_path, pinned_models):
    files, _ = pinned_models
    directory = tmp_path / "receipts"
    models = external_model_receipts.ModelReceipts(directory)
    tools = ToolReceipts(directory)
    tools_store = Store(component="tools")
    models_store = Store()
    data = b"tool"
    pin = ArtifactPin("tool.zip", len(data), hashlib.sha256(data).hexdigest())
    tools.install("ffmpeg", tools_store, {pin: io.BytesIO(data)})
    models.install("tiny", models_store, streams(files))
    expected_tool_key = hashlib.sha256(f"{tools_store.binding_id}\0ffmpeg".encode()).hexdigest()
    assert (directory / f"{expected_tool_key}.json").is_file()
    assert len(list(directory.glob("models-*.json"))) == 1
    with pytest.raises(ReceiptError):
        tools.install("model-tiny", tools_store, {pin: io.BytesIO(data)})
    with pytest.raises(ReceiptError):
        ToolReceipts(directory, role="models").install("ffmpeg", models_store, {pin: io.BytesIO(data)})
    with tools.stage("ffmpeg", tools_store) as stage:
        assert (stage / pin.name).read_bytes() == data
