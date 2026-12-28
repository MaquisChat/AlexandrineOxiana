import json
import os
import subprocess
import sys

import pytest

from conftest import SPEECH_CLIP, need_download

pytestmark = pytest.mark.slow


def test_transcribes_speech_clip(worker, tmp_path, tiny_on_disk):
    clip = need_download(SPEECH_CLIP)
    out = tmp_path / "t"
    job = worker.run("audio.transcribe", str(clip), str(out), {"model": "tiny", "language": "auto"}, timeout=600)
    assert job["status"] == "done", job
    vtt = (out / "transcript.vtt").read_text()
    assert vtt.startswith("WEBVTT")
    assert "-->" in vtt
    segments = json.loads((out / "segments.json").read_text())
    assert segments, "no segments"
    for s in segments:
        assert s["lang"] == "en"
        assert set(s) >= {"start", "end", "text", "lang", "avgLogprob", "noSpeechProb", "compressionRatio", "flags"}
        assert 0 <= s["start"] <= s["end"]
    text = " ".join(s["text"] for s in segments).lower()
    assert "curiosity" in text
    meta = job["result"]["meta"]
    assert meta["model"] == "tiny"
    assert meta["detectedLanguages"] == ["en"]
    assert 3.0 < meta["durationSec"] < 4.0
    assert meta["flaggedCount"] == sum(1 for s in segments if s["flags"])
    assert job["result"]["output"] == str(out)


def _fetch_env(env: dict) -> dict:
    """The environment of the child that fetches the tiny model (FR-875 ruling 2): `env` without HF_HUB_OFFLINE (in
    any spelling), with ORT_DISABLE_TELEMETRY=1 and HF_HUB_DISABLE_TELEMETRY=1."""
    on = ("ORT_DISABLE_TELEMETRY", "HF_HUB_DISABLE_TELEMETRY")
    out = {k: v for k, v in env.items() if k.upper() not in ("HF_HUB_OFFLINE", *on)}
    out.update(dict.fromkeys(on, "1"))
    return out


# The child that fetches the tiny model: it does not import ao_worker (which would switch the hub offline).
FETCH_CHILD = """
import sys
from faster_whisper.utils import download_model
download_model("tiny", cache_dir=sys.argv[1])
"""
FETCH_LIMIT_S = 600


@pytest.fixture
def tiny_on_disk(worker_env):
    """The tiny model in AO_MODELS_DIR. This process stays offline (it imported ao_worker): it looks on disk only. On a
    miss, a child Python fetches the model once (FR-875 ruling 2), then this process looks on disk again."""
    from faster_whisper.utils import download_model

    models = str(worker_env["models"])

    def on_disk():
        try:
            return download_model("tiny", cache_dir=models, local_files_only=True)
        except Exception:  # noqa: BLE001 - not (wholly) on disk
            return None

    path = on_disk()
    if path:
        return path
    try:
        r = subprocess.run([sys.executable, "-c", FETCH_CHILD, models], env=_fetch_env(dict(os.environ)),
                           capture_output=True, text=True, timeout=FETCH_LIMIT_S)
        said = (r.stdout + r.stderr).strip().splitlines()[-10:]
        if r.returncode != 0:
            said.insert(0, f"(the child ended with exit code {r.returncode})")
    except subprocess.TimeoutExpired as e:
        out = (e.stdout or b"") + (e.stderr or b"")
        said = [f"(the child ran out of time after {FETCH_LIMIT_S} s)",
                *(out.decode("utf-8", "replace") if isinstance(out, bytes) else out).strip().splitlines()[-10:]]
    path = on_disk()
    if not path:
        raise RuntimeError("the tiny speech model could not be fetched for the tests; the last lines the child wrote:\n"
                           + "\n".join(said))
    return path


@pytest.mark.parametrize("given", [
    {},
    {"HF_HUB_OFFLINE": "1", "hf_hub_offline": "1", "ORT_DISABLE_TELEMETRY": "0", "Ort_Disable_Telemetry": "0",
     "HF_HUB_DISABLE_TELEMETRY": "0", "hf_hub_disable_telemetry": "0"},
], ids=["empty", "offline-and-switches-off"])
def test_fetch_child_is_online_with_both_reporting_switches_on(given):
    env = _fetch_env({"PATH": "/bin", **given})
    assert [k for k in env if k.upper() == "HF_HUB_OFFLINE"] == [], env
    assert sorted((k, v) for k, v in env.items() if k.upper() in ("ORT_DISABLE_TELEMETRY", "HF_HUB_DISABLE_TELEMETRY")) \
        == [("HF_HUB_DISABLE_TELEMETRY", "1"), ("ORT_DISABLE_TELEMETRY", "1")], env
    assert env["PATH"] == "/bin"


def test_model_on_disk_loads_without_any_network_contact(worker, tmp_path, tiny_on_disk, no_network):
    from ao_worker import transcribe

    transcribe._model_cache.clear()  # make this job load the model, not reuse one in memory
    out = tmp_path / "t"
    job = worker.run("audio.transcribe", str(need_download(SPEECH_CLIP)), str(out), {"model": "tiny", "language": "en"}, timeout=600)
    assert job["status"] == "done", job
    assert "curiosity" in " ".join(s["text"] for s in json.loads((out / "segments.json").read_text())).lower()
    assert no_network.attempts == []


def test_missing_model_is_named_and_never_downloaded(worker, worker_env, tmp_path, monkeypatch, no_network):
    """Task 48 replaces R144's automatic first download: an absent model fails the job, naming the tool."""
    from ao_worker import transcribe

    transcribe._model_cache.clear()
    monkeypatch.setenv("AO_MODELS_DIR", str(tmp_path / "no-models"))
    job = worker.run("audio.transcribe", str(need_download(SPEECH_CLIP)), str(tmp_path / "t"), {"model": "tiny", "language": "en"}, timeout=120)
    assert job["status"] == "failed", job
    assert job["error"]["code"] == "TOOL_NOT_INSTALLED"
    assert job["error"]["tool"] == "speech-tiny"
    assert "not installed" in job["error"]["message"]
    assert no_network.attempts == []


def _damaged_copy(tiny_path: str, dest) -> None:
    """A copy of the models folder holding tiny, with the snapshot's model.bin removed."""
    import shutil
    from pathlib import Path

    snapshot = Path(tiny_path)
    cache = snapshot.parents[2]  # <cache>/models--Systran--faster-whisper-tiny/snapshots/<rev>
    shutil.copytree(cache, dest, symlinks=True)
    (dest / snapshot.relative_to(cache) / "model.bin").unlink()


def test_damaged_model_on_disk_is_reported_and_not_downloaded(worker_env, tmp_path, monkeypatch, tiny_on_disk):
    from conftest import NoNetwork

    from ao_worker import transcribe
    from ao_worker.jobs import JobError

    _damaged_copy(tiny_on_disk, tmp_path / "models")
    monkeypatch.setenv("AO_MODELS_DIR", str(tmp_path / "models"))
    nn = NoNetwork(monkeypatch)
    with pytest.raises(JobError) as e:
        transcribe.model_path("tiny")
    assert e.value.code == "MODEL_UNAVAILABLE"
    assert "incomplete or damaged" in e.value.message and "could not be downloaded" not in e.value.message
    assert nn.attempts == []


def test_unreadable_models_folder_is_reported_and_not_downloaded(worker_env, tmp_path, monkeypatch):
    from conftest import NoNetwork

    from ao_worker import transcribe
    from ao_worker.jobs import JobError

    not_a_folder = tmp_path / "models"
    not_a_folder.write_text("not a folder")
    monkeypatch.setenv("AO_MODELS_DIR", str(not_a_folder))
    nn = NoNetwork(monkeypatch)
    with pytest.raises(JobError) as e:
        transcribe.model_path("tiny")
    assert e.value.code == "MODEL_UNAVAILABLE"
    # A next step that fits the case (FR-254, R467 M8): the FOLDER cannot be read, so installing the
    # model again would not help; no path in it.
    assert e.value.message == "the folder that holds the speech models could not be read, so the tiny model could not be used; check that the folder can be read, then try again"
    assert str(not_a_folder) not in e.value.message
    assert nn.attempts == []


FOLDER_UNREADABLE = "the folder that holds the speech models could not be read, so the tiny model could not be used; check that the folder can be read, then try again"


@pytest.mark.skipif(os.geteuid() == 0, reason="root ignores permissions; the monkeypatched tests below prove the logic")
@pytest.mark.parametrize("mode", [0o000, 0o600])
def test_models_folder_that_cannot_be_searched_is_not_called_not_installed(worker_env, tmp_path, monkeypatch, mode):
    """FR-254, R481 b: a real models folder without search (or read) permission is "could not be read"."""
    from ao_worker import transcribe
    from ao_worker.jobs import JobError

    folder = tmp_path / "models"
    (folder / "models--Systran--faster-whisper-tiny").mkdir(parents=True)
    monkeypatch.setenv("AO_MODELS_DIR", str(folder))
    folder.chmod(mode)
    try:
        with pytest.raises(JobError) as e:
            transcribe.model_path("tiny")
    finally:
        folder.chmod(0o700)
    assert e.value.code == "MODEL_UNAVAILABLE" and e.value.message == FOLDER_UNREADABLE
    assert str(folder) not in e.value.message


@pytest.mark.parametrize("refused", ["the folder cannot be listed", "the model's folder inside cannot be looked up"])
def test_models_folder_refusing_access_is_could_not_be_read(worker_env, tmp_path, monkeypatch, refused):
    """The same condition as above made by refusing the call itself (this machine runs as root)."""
    from ao_worker import transcribe
    from ao_worker.jobs import JobError

    folder = tmp_path / "models"
    folder.mkdir()
    monkeypatch.setenv("AO_MODELS_DIR", str(folder))
    repo = folder / "models--Systran--faster-whisper-tiny"
    real_scandir, real_lstat = os.scandir, os.lstat

    def scandir(p=".", *a, **k):
        if refused.startswith("the folder") and os.fspath(p) == str(folder):
            raise PermissionError(13, "Permission denied")
        return real_scandir(p, *a, **k)

    def lstat(p, *a, **k):
        if refused.startswith("the model's") and os.fspath(p) == str(repo):
            raise PermissionError(13, "Permission denied")
        return real_lstat(p, *a, **k)

    monkeypatch.setattr(os, "scandir", scandir)
    monkeypatch.setattr(os, "lstat", lstat)
    with pytest.raises(JobError) as e:
        transcribe.model_path("tiny")
    assert e.value.code == "MODEL_UNAVAILABLE" and e.value.message == FOLDER_UNREADABLE
    assert str(folder) not in e.value.message


def test_model_absent_from_a_readable_models_folder_is_not_installed(worker_env, tmp_path, monkeypatch):
    from ao_worker import transcribe
    from ao_worker.jobs import JobError

    (tmp_path / "models").mkdir()
    monkeypatch.setenv("AO_MODELS_DIR", str(tmp_path / "models"))
    with pytest.raises(JobError) as e:
        transcribe.model_path("tiny")
    assert e.value.code == "TOOL_NOT_INSTALLED" and e.value.tool == "speech-tiny"


def test_model_that_cannot_be_loaded_says_what_to_do(worker_env, tmp_path, monkeypatch):
    import faster_whisper

    from ao_worker import transcribe
    from ao_worker.jobs import JobError

    def unreadable(*_a, **_k):
        raise OSError("bad weights")

    monkeypatch.setattr(transcribe, "model_path", lambda name: str(tmp_path))
    monkeypatch.setattr(faster_whisper, "WhisperModel", unreadable)
    transcribe._model_cache.clear()
    with pytest.raises(JobError) as e:
        transcribe._load_model("tiny", "int8")
    assert e.value.code == "MODEL_UNAVAILABLE"
    assert e.value.message == "the tiny model on disk could not be loaded; remove it and install it again from the Optional tools screen"


def test_absent_model_is_never_downloaded(worker_env, tmp_path, monkeypatch):
    from conftest import NoNetwork

    from ao_worker import transcribe
    from ao_worker.jobs import JobError

    monkeypatch.setenv("AO_MODELS_DIR", str(tmp_path / "models"))  # does not exist yet: absent
    nn = NoNetwork(monkeypatch)
    with pytest.raises(JobError) as e:
        transcribe.model_path("tiny")
    assert e.value.code == "TOOL_NOT_INSTALLED" and e.value.tool == "speech-tiny"
    assert nn.attempts == []


def test_silence_yields_no_unflagged_segments(worker, tmp_path, tiny_on_disk):
    silence = tmp_path / "silence.wav"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono", "-t", "10", str(silence)], check=True)
    out = tmp_path / "t"
    job = worker.run("audio.transcribe", str(silence), str(out), {"model": "tiny"}, timeout=600)
    assert job["status"] == "done", job
    segments = json.loads((out / "segments.json").read_text())
    assert all(s["flags"] for s in segments)
    assert (out / "transcript.vtt").read_text().startswith("WEBVTT")


def test_rejects_unknown_model(worker, tmp_path):
    status, body = worker.request("POST", "/jobs", {"type": "audio.transcribe", "input": str(tmp_path / "a.wav"), "output": str(tmp_path), "params": {"model": "huge"}})
    assert status == 400


# ---------- FR-875: an incomplete model folder is refused before the speech library sees it ----------
# With `tokenizer.json` missing, the speech library would ask its hub for one; any file of the model's install that
# is missing fails the job with the existing "incomplete or damaged" failure, and the loader is never called.


def _incomplete(name: str) -> str:
    return f"the {name} model on disk is incomplete or damaged; install it again from the Optional tools screen"


def _plant_model(models, name: str):
    """A model folder as the install writes it (every file of the model's pinned list, refs/main)."""
    from ao_worker import toolpins

    rev, files = toolpins.MODEL_PINS[name]
    repo = models / toolpins.model_folder(name)
    snap = repo / "snapshots" / rev
    snap.mkdir(parents=True)
    (repo / "refs").mkdir()
    (repo / "refs" / "main").write_text(rev)
    for f, _, _ in files:
        (snap / f).write_bytes(b"planted model file")
    return snap


class _LoaderSpy:
    def __init__(self) -> None:
        self.calls: list = []

    def __call__(self, *args, **kwargs):
        self.calls.append(args)
        return ("loaded", args[0])


@pytest.fixture
def loader(tmp_path, monkeypatch):
    """AO_MODELS_DIR in tmp_path, no model kept in memory, and the speech library's loader replaced by a spy."""
    import faster_whisper

    from ao_worker import transcribe

    monkeypatch.setenv("AO_MODELS_DIR", str(tmp_path / "models"))
    monkeypatch.setattr(transcribe, "_model_cache", {})
    spy = _LoaderSpy()
    monkeypatch.setattr(faster_whisper, "WhisperModel", spy)
    return spy


@pytest.mark.parametrize("name", ["tiny", "small", "medium", "large-v3"])
def test_complete_model_folder_is_loaded_as_today(tmp_path, loader, name):
    from pathlib import Path

    from ao_worker import transcribe

    snap = _plant_model(tmp_path / "models", name)
    assert transcribe._load_model(name, "int8") == ("loaded", str(snap))
    assert [Path(c[0]) for c in loader.calls] == [snap]


MISSING = [
    ("tiny", "tokenizer.json"), ("tiny", "vocabulary.txt"), ("tiny", "config.json"), ("tiny", "model.bin"),
    ("small", "tokenizer.json"), ("medium", "vocabulary.txt"),
    # large-v3's list is longer: these two files are its own
    ("large-v3", "preprocessor_config.json"), ("large-v3", "vocabulary.json"), ("large-v3", "tokenizer.json"),
]


@pytest.mark.parametrize("how", ["removed", "a folder", "a dangling link"])
@pytest.mark.parametrize(("name", "missing"), MISSING)
def test_incomplete_model_folder_is_refused_and_never_loaded(tmp_path, loader, caplog, name, missing, how):
    import logging

    from ao_worker import transcribe
    from ao_worker.jobs import JobError

    caplog.set_level(logging.INFO, logger="ao_worker.transcribe")
    snap = _plant_model(tmp_path / "models", name)
    (snap / missing).unlink()
    if how == "a folder":
        (snap / missing).mkdir()
    elif how == "a dangling link":
        (snap / missing).symlink_to(tmp_path / "nowhere")
    err = None
    try:
        transcribe._load_model(name, "int8")
    except JobError as e:
        err = e
    assert loader.calls == [], f"the speech library's loader was called on a folder without {missing} ({how})"
    assert err is not None, f"a folder without {missing} ({how}) was not refused"
    assert (err.code, err.message, err.tool) == ("MODEL_UNAVAILABLE", _incomplete(name), f"speech-{name}")
    logged = [r.getMessage() for r in caplog.records if r.name == "ao_worker.transcribe"]
    assert any(missing in m for m in logged), f"no log line names {missing}: {logged}"
    assert not any(str(tmp_path) in m for m in logged), f"a log line holds a path: {logged}"


def test_model_path_refuses_a_folder_without_tokenizer_json(tmp_path, loader):
    """The check is model_path's own (every caller gets it, not only the loader)."""
    from ao_worker import transcribe
    from ao_worker.jobs import JobError

    snap = _plant_model(tmp_path / "models", "tiny")
    (snap / "tokenizer.json").unlink()
    err = None
    try:
        transcribe.model_path("tiny")
    except JobError as e:
        err = e
    assert err is not None, "model_path returned a folder without tokenizer.json"
    assert (err.code, err.message) == ("MODEL_UNAVAILABLE", _incomplete("tiny"))


# ---------- FR-875 F1: any other failure of the speech library's loader is "could not be loaded" ----------
# A tokenizer.json that is there but empty or not JSON passes the check above; the speech library then raises a plain
# Exception, which must give the same readable failure as a damaged model.bin, not an INTERNAL one.

COULD_NOT_LOAD_TINY = "the tiny model on disk could not be loaded; remove it and install it again from the Optional tools screen"


class _OddLoaderFailure(Exception):
    """A failure type the worker has never heard of: its name, and no fixed word, must be the error's detail."""


# FR-894 (L3): the detail is the failure's type name in both "could not be loaded" branches, and absent for a
# compute type the device does not support.
@pytest.mark.parametrize(("raised", "code", "message", "detail"), [
    (Exception("the tokenizer could not be read"), "MODEL_UNAVAILABLE", COULD_NOT_LOAD_TINY, "Exception"),
    (ValueError("float16 is not supported"), "INVALID_PARAMS", "compute type int8 is not supported on this device", None),
    (_OddLoaderFailure("something else"), "MODEL_UNAVAILABLE", COULD_NOT_LOAD_TINY, "_OddLoaderFailure"),
    (RuntimeError("the engine gave up"), "MODEL_UNAVAILABLE", COULD_NOT_LOAD_TINY, "RuntimeError"),
    (OSError("bad weights"), "MODEL_UNAVAILABLE", COULD_NOT_LOAD_TINY, "OSError"),
], ids=["plain-exception", "value-error-still-first", "odd-exception", "runtime-error", "os-error"])
def test_any_other_loader_failure_is_could_not_be_loaded(tmp_path, monkeypatch, raised, code, message, detail):
    import faster_whisper

    from ao_worker import transcribe
    from ao_worker.jobs import JobError

    def failing(*_a, **_k):
        raise raised

    monkeypatch.setattr(transcribe, "model_path", lambda name: str(tmp_path))
    monkeypatch.setattr(transcribe, "_model_cache", {})
    monkeypatch.setattr(faster_whisper, "WhisperModel", failing)
    err = None
    try:
        transcribe._load_model("tiny", "int8")
    except Exception as e:  # noqa: BLE001 - whatever escapes is the answer under test
        err = e
    assert isinstance(err, JobError), f"{type(raised).__name__} from the loader was answered with {err!r}, not a JobError"
    assert (err.code, err.message) == (code, message)
    assert err.detail == detail
    assert transcribe._model_cache == {}


# ---------- FR-894: what the loader's catch-all must let through ----------
# L3: a KeyboardInterrupt or a SystemExit during a load is not a failed job; it leaves the loader as itself.
# L1: a JobError or a JobCancelled raised inside the loader's `try` is already an answer of the worker's own and
# leaves unchanged (nothing raises one there today; this holds the day something does).


def _loader_that_raises(monkeypatch, tmp_path, raised):
    import faster_whisper

    from ao_worker import transcribe

    def failing(*_a, **_k):
        raise raised

    monkeypatch.setattr(transcribe, "model_path", lambda name: str(tmp_path))
    monkeypatch.setattr(transcribe, "_model_cache", {})
    monkeypatch.setattr(faster_whisper, "WhisperModel", failing)
    return transcribe


@pytest.mark.parametrize("raised", [KeyboardInterrupt(), SystemExit(3)], ids=["keyboard-interrupt", "system-exit"])
def test_an_interrupt_or_an_exit_during_a_load_leaves_the_loader_as_itself(tmp_path, monkeypatch, raised):
    transcribe = _loader_that_raises(monkeypatch, tmp_path, raised)
    with pytest.raises(type(raised)) as e:
        transcribe._load_model("tiny", "int8")
    assert e.value is raised
    assert transcribe._model_cache == {}


def test_a_job_error_from_inside_the_load_leaves_unchanged(tmp_path, monkeypatch):
    from ao_worker.jobs import JobError

    raised = JobError("TOOL_NOT_INSTALLED", "a text of its own", "a detail of its own", tool="speech-tiny")
    transcribe = _loader_that_raises(monkeypatch, tmp_path, raised)
    with pytest.raises(JobError) as e:
        transcribe._load_model("tiny", "int8")
    assert e.value is raised
    assert (e.value.code, e.value.message, e.value.detail, e.value.tool) == (
        "TOOL_NOT_INSTALLED", "a text of its own", "a detail of its own", "speech-tiny")
    assert transcribe._model_cache == {}


def test_a_cancel_from_inside_the_load_leaves_as_a_cancel(tmp_path, monkeypatch):
    from ao_worker.jobs import JobCancelled

    raised = JobCancelled()
    transcribe = _loader_that_raises(monkeypatch, tmp_path, raised)
    err = None
    try:
        transcribe._load_model("tiny", "int8")
    except Exception as e:  # noqa: BLE001 - whatever escapes is the answer under test
        err = e
    assert err is raised, f"a JobCancelled from inside the load was answered with {err!r}"
    assert transcribe._model_cache == {}


@pytest.mark.parametrize("kind", ["job-error", "cancel"])
def test_a_job_ends_as_the_loader_s_own_answer_says(tmp_path, monkeypatch, kind):
    """The same two through the worker's own JobManager: the job fails with the JobError's own code, text, detail and
    tool, and a JobCancelled ends it as cancelled, not failed."""
    import time

    import numpy as np

    from ao_worker import sound
    from ao_worker.jobs import JobCancelled, JobError, JobManager

    raised = (JobError("TOOL_NOT_INSTALLED", "a text of its own", "a detail of its own", tool="speech-tiny")
              if kind == "job-error" else JobCancelled())
    transcribe = _loader_that_raises(monkeypatch, tmp_path, raised)
    audio = np.zeros(transcribe.WINDOW_SEC * transcribe.SAMPLE_RATE, dtype=np.int16)
    monkeypatch.setattr(sound, "read_sound", lambda _path, _check_cancelled: audio)
    monkeypatch.setattr(transcribe, "speech_regions", lambda a: [(0.0, len(a) / transcribe.SAMPLE_RATE)])
    src = tmp_path / "in.wav"
    src.write_bytes(b"RIFF")
    mgr = JobManager({"audio.transcribe": transcribe.run})
    job = mgr.submit("audio.transcribe", str(src), str(tmp_path / "out"), {"model": "tiny", "language": "auto"})
    deadline = time.monotonic() + 30
    while job.status not in ("done", "failed", "cancelled"):
        assert time.monotonic() < deadline, job.status
        time.sleep(0.01)
    mgr.shutdown()
    if kind == "job-error":
        assert (job.status, job.error) == ("failed", {"code": "TOOL_NOT_INSTALLED", "message": "a text of its own",
                                                      "detail": "a detail of its own", "tool": "speech-tiny"})
    else:
        assert (job.status, job.error) == ("cancelled", None)
    assert not (tmp_path / "out").exists()


def _tiny_copy_with_tokenizer(tiny_path: str, dest, content: bytes) -> None:
    """A models folder `dest` holding a copy of the tiny model alone (its refs and its snapshot, every link followed:
    plain files, FR-894), with the copy's tokenizer.json replaced by a plain file holding `content`. Nothing else of
    the fixture's folder is copied, and that folder is never written: the copy's file is removed and written anew."""
    import shutil
    from pathlib import Path

    snapshot = Path(tiny_path)
    repo = snapshot.parents[1]  # <models folder>/models--Systran--faster-whisper-tiny/snapshots/<rev>
    shutil.copytree(repo / "refs", dest / repo.name / "refs")
    shutil.copytree(snapshot, dest / repo.name / "snapshots" / snapshot.name)  # follows links
    tok = dest / repo.name / "snapshots" / snapshot.name / "tokenizer.json"
    tok.unlink()
    tok.write_bytes(content)


# FR-894 (L4): the copy is the tiny model alone, as plain files, whatever else the models folder holds and however
# the speech library's hub laid the model out. Planted folders: no real model is needed.


def _models_folder_with_neighbours(models, layout: str):
    """A models folder holding tiny, medium and a store at its top. Returns tiny's snapshot and the file that holds
    tiny's tokenizer.json. `plain`: files in the snapshot, as the app's install writes them. `hub-links`: each
    snapshot file is a link to the model's own blobs. `shared-store`: those blobs are links again, into the store."""
    from ao_worker import toolpins

    _plant_model(models, "medium")
    (models / "blobs" / "95").mkdir(parents=True)
    (models / "blobs" / "95" / "another-model-s-weights").write_bytes(b"not tiny's")
    if layout == "plain":
        snap = _plant_model(models, "tiny")
        return snap, snap / "tokenizer.json"
    rev, files = toolpins.MODEL_PINS["tiny"]
    repo = models / toolpins.model_folder("tiny")
    snap = repo / "snapshots" / rev
    snap.mkdir(parents=True)
    (repo / "refs").mkdir()
    (repo / "refs" / "main").write_text(rev)
    (repo / "blobs").mkdir()
    held = None
    for i, (f, _, _) in enumerate(files):
        blob = repo / "blobs" / f"etag{i}"
        if layout == "shared-store":
            store = models / "blobs" / "95" / f"hash{i}"
            store.write_bytes(b"planted model file")
            blob.symlink_to(os.path.join("..", "..", "blobs", "95", f"hash{i}"))
        else:
            store = blob
            blob.write_bytes(b"planted model file")
        (snap / f).symlink_to(os.path.join("..", "..", "blobs", f"etag{i}"))
        if f == "tokenizer.json":
            held = store
    assert held is not None
    return snap, held


@pytest.mark.parametrize("layout", ["plain", "hub-links", "shared-store"])
def test_the_broken_tokenizer_copy_holds_the_tiny_model_alone_as_plain_files(tmp_path, monkeypatch, layout):
    from pathlib import Path

    from ao_worker import toolpins, transcribe

    source = tmp_path / "source"
    snap, held = _models_folder_with_neighbours(source, layout)
    monkeypatch.setenv("AO_MODELS_DIR", str(source))
    found = transcribe.model_path("tiny")  # the source is a model the worker would use
    assert Path(found) == snap
    source_before = sorted((str(p.relative_to(source)), p.is_symlink(), None if p.is_dir() else p.read_bytes())
                           for p in source.rglob("*"))

    dest = tmp_path / "models"
    _tiny_copy_with_tokenizer(found, dest, b"x")

    assert sorted(p.name for p in dest.iterdir()) == [toolpins.model_folder("tiny")]
    monkeypatch.setenv("AO_MODELS_DIR", str(dest))
    copy = Path(transcribe.model_path("tiny"))
    assert copy == dest / toolpins.model_folder("tiny") / "snapshots" / snap.name
    assert [str(p.relative_to(dest)) for p in dest.rglob("*") if p.is_symlink()] == []
    # nothing else of the model's folder either: its own blobs would double the copy
    assert sorted(p.name for p in (dest / toolpins.model_folder("tiny")).iterdir()) == ["refs", "snapshots"]
    assert [p.name for p in (dest / toolpins.model_folder("tiny") / "snapshots").iterdir()] == [snap.name]
    files = {p.name: p.read_bytes() for p in copy.iterdir()}
    assert sorted(files) == sorted(f for f, _, _ in toolpins.MODEL_PINS["tiny"][1])
    assert files.pop("tokenizer.json") == b"x"
    assert set(files.values()) == {b"planted model file"}
    assert held.read_bytes() == b"planted model file" and not held.is_symlink()
    assert sorted((str(p.relative_to(source)), p.is_symlink(), None if p.is_dir() else p.read_bytes())
                  for p in source.rglob("*")) == source_before


@pytest.mark.parametrize("content", [b"", b"this is not json"], ids=["empty", "not-json"])
def test_real_model_with_a_broken_tokenizer_is_could_not_be_loaded(worker_env, tmp_path, monkeypatch, tiny_on_disk,
                                                                   content):
    from conftest import NoNetwork

    from ao_worker import transcribe
    from ao_worker.jobs import JobError

    before = (os.path.realpath(os.path.join(tiny_on_disk, "tokenizer.json")),
              os.path.getsize(os.path.join(tiny_on_disk, "tokenizer.json")))
    _tiny_copy_with_tokenizer(tiny_on_disk, tmp_path / "models", content)
    monkeypatch.setenv("AO_MODELS_DIR", str(tmp_path / "models"))
    monkeypatch.setattr(transcribe, "_model_cache", {})
    nn = NoNetwork(monkeypatch)
    err = None
    try:
        transcribe._load_model("tiny", "int8")
    except Exception as e:  # noqa: BLE001 - whatever escapes is the answer under test
        err = e
    assert isinstance(err, JobError), f"a tiny model with a broken tokenizer.json was answered with {err!r}, not a JobError"
    assert (err.code, err.message) == ("MODEL_UNAVAILABLE", COULD_NOT_LOAD_TINY)
    assert nn.attempts == []
    assert (os.path.realpath(os.path.join(tiny_on_disk, "tokenizer.json")),
            os.path.getsize(os.path.join(tiny_on_disk, "tokenizer.json"))) == before
