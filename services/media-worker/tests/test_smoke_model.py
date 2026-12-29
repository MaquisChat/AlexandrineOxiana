"""FR-888: the smoke test's `ensure_model` (packaging/smoke_test.py) counts the `tiny` model as present only when
every file the worker asks for is there (`ao_worker.toolpins.MODEL_PINS`), and fetches again when one is missing.

No network, no real model, no `faster_whisper`: a stand-in `download_model` records the calls.
"""
from __future__ import annotations

import importlib.util
import os
import subprocess
import sys
import types
from pathlib import Path

import pytest

from ao_worker import toolpins

PACKAGING = Path(__file__).resolve().parents[1] / "packaging"
FILES = ("config.json", "model.bin", "tokenizer.json", "vocabulary.txt")
SNAPSHOT = "snapshot-fr888"
PRIVATE = "ao_smoke_toolpins"


def _smoke_module():
    spec = importlib.util.spec_from_file_location("fr888_smoke_test", PACKAGING / "smoke_test.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def st(monkeypatch):
    # The smoke test loads the worker's list under a private module name; no other test file may see it.
    monkeypatch.delitem(sys.modules, PRIVATE, raising=False)
    yield _smoke_module()
    sys.modules.pop(PRIVATE, None)


@pytest.fixture
def hub(tmp_path, monkeypatch):
    """A stand-in for faster_whisper.utils: `calls` records each call; the call that may fetch completes the folder."""
    models = tmp_path / "models"
    folder = models / SNAPSHOT
    folder.mkdir(parents=True)
    calls: list[dict] = []

    def download_model(name, cache_dir=None, local_files_only=False):
        calls.append({"name": name, "cache_dir": cache_dir, "local_files_only": local_files_only})
        if not local_files_only:
            for f in FILES:
                (folder / f).write_bytes(b"x")
        return str(folder)

    utils = types.ModuleType("faster_whisper.utils")
    utils.download_model = download_model
    package = types.ModuleType("faster_whisper")
    package.utils = utils
    monkeypatch.setitem(sys.modules, "faster_whisper", package)
    monkeypatch.setitem(sys.modules, "faster_whisper.utils", utils)
    return models, folder, calls


def _put(folder: Path, names) -> None:
    for f in names:
        (folder / f).write_bytes(b"x")


def _fetched(models, folder, calls, answer) -> None:
    assert answer == (True, f"tiny model downloaded before the worker started ({SNAPSHOT})")
    assert calls == [
        {"name": "tiny", "cache_dir": str(models), "local_files_only": True},
        {"name": "tiny", "cache_dir": str(models), "local_files_only": False},
    ]
    assert sorted(p.name for p in folder.iterdir()) == sorted(FILES)


def test_model_bin_alone_is_not_the_model_and_is_fetched_again(st, hub):
    models, folder, calls = hub
    _put(folder, ["model.bin"])
    _fetched(models, folder, calls, st.ensure_model(models, True))


def test_model_bin_alone_without_downloads_is_not_on_disk(st, hub):
    models, folder, calls = hub
    _put(folder, ["model.bin"])
    assert st.ensure_model(models, False) == (False, "tiny model not on disk and --no-model-download given")
    assert calls == [{"name": "tiny", "cache_dir": str(models), "local_files_only": True}]
    assert [p.name for p in folder.iterdir()] == ["model.bin"]


@pytest.mark.parametrize("allow_download", [True, False])
def test_all_four_files_are_the_model_and_nothing_is_fetched(st, hub, allow_download):
    models, folder, calls = hub
    _put(folder, FILES)
    assert st.ensure_model(models, allow_download) == (True, f"tiny model already on disk ({SNAPSHOT})")
    assert calls == [{"name": "tiny", "cache_dir": str(models), "local_files_only": True}]


@pytest.mark.parametrize("absent", FILES)
def test_each_missing_file_is_fetched_again(st, hub, absent):
    models, folder, calls = hub
    _put(folder, [f for f in FILES if f != absent])
    _fetched(models, folder, calls, st.ensure_model(models, True))


@pytest.mark.parametrize("absent", FILES)
def test_each_missing_file_without_downloads_is_not_on_disk(st, hub, absent):
    models, folder, calls = hub
    _put(folder, [f for f in FILES if f != absent])
    assert st.ensure_model(models, False) == (False, "tiny model not on disk and --no-model-download given")
    assert len(calls) == 1


def test_a_folder_in_place_of_a_file_is_not_that_file(st, hub):
    models, folder, calls = hub
    _put(folder, [f for f in FILES if f != "vocabulary.txt"])
    (folder / "vocabulary.txt").mkdir()
    assert st.ensure_model(models, False) == (False, "tiny model not on disk and --no-model-download given")


def test_the_smoke_test_checks_the_workers_own_list(st):
    pinned = tuple(f for f, _, _ in toolpins.MODEL_PINS["tiny"][1])
    assert pinned == FILES  # the list this file was written against
    assert tuple(st.tiny_model_files()) == pinned



def _worker_folder(tmp_path, monkeypatch, st, toolpins_source):
    """Points the smoke test at a stand-in checkout: `HERE.parent / "ao_worker" / "toolpins.py"` under tmp_path."""
    here = tmp_path / "checkout" / "packaging"
    here.mkdir(parents=True)
    (here.parent / "ao_worker").mkdir()
    if toolpins_source is not None:
        (here.parent / "ao_worker" / "toolpins.py").write_text(toolpins_source, encoding="utf-8")
    monkeypatch.setattr(st, "HERE", here)


def test_the_list_is_read_from_the_workers_file_not_written_down_twice(st, hub, tmp_path, monkeypatch):
    # A different list in the worker's file is the list the smoke test asks for.
    _worker_folder(tmp_path, monkeypatch, st,
                   'MODEL_PINS = {"tiny": ("rev", (("other.bin", "", 0), ("other.json", "", 0)))}\n')
    models, folder, calls = hub
    assert tuple(st.tiny_model_files()) == ("other.bin", "other.json")
    _put(folder, FILES)
    assert st.ensure_model(models, False) == (False, "tiny model not on disk and --no-model-download given")
    _put(folder, ["other.bin", "other.json"])
    assert st.ensure_model(models, False) == (True, f"tiny model already on disk ({SNAPSHOT})")


@pytest.mark.parametrize("source", [None, "MODEL_PINS = {}\nraise RuntimeError('half loaded')\n"])
@pytest.mark.parametrize("allow_download", [True, False])
def test_a_list_that_cannot_be_read_is_an_error_and_leaves_nothing_behind(st, hub, tmp_path, monkeypatch, source,
                                                                         allow_download):
    # Not "not cached": no answer, no call to the hub, and no half-loaded module left for the next call.
    _worker_folder(tmp_path, monkeypatch, st, source)
    models, folder, calls = hub
    _put(folder, FILES)
    with pytest.raises(FileNotFoundError if source is None else RuntimeError):
        st.ensure_model(models, allow_download)
    assert calls == []
    assert PRIVATE not in sys.modules
    with pytest.raises(FileNotFoundError if source is None else RuntimeError):
        st.tiny_model_files()


CHILD = r"""
import importlib.util, os, sys, types
from pathlib import Path
smoke, models = sys.argv[1], Path(sys.argv[2])
folder = models / "snap"
calls = []
def download_model(name, cache_dir=None, local_files_only=False):
    calls.append(local_files_only)
    return str(folder)
utils = types.ModuleType("faster_whisper.utils"); utils.download_model = download_model
package = types.ModuleType("faster_whisper"); package.utils = utils
sys.modules["faster_whisper"] = package; sys.modules["faster_whisper.utils"] = utils
spec = importlib.util.spec_from_file_location("fr888_child_smoke", smoke)
st = importlib.util.module_from_spec(spec)
spec.loader.exec_module(st)
path_before = list(sys.path)
answer = st.ensure_model(models, True)
print(repr((answer[0], calls, [m for m in sys.modules if m == "ao_worker" or m.startswith("ao_worker.")],
            sorted(k for k in os.environ if k.startswith("HF_") or k.startswith("TRANSFORMERS_")
                   or k in ("DO_NOT_TRACK", "ORT_DISABLE_TELEMETRY")),
            sys.path == path_before)))
"""


def test_the_check_neither_loads_the_worker_package_nor_changes_the_environment(tmp_path):
    # As the build starts the smoke test: `python -I`. A child, because pytest has loaded `ao_worker` already.
    models = tmp_path / "models"
    (models / "snap").mkdir(parents=True)
    (models / "snap" / "model.bin").write_bytes(b"x")
    env = {k: v for k, v in os.environ.items()
           if not (k.startswith("HF_") or k.startswith("TRANSFORMERS_") or k.startswith("PYTHON")
                   or k in ("DO_NOT_TRACK", "ORT_DISABLE_TELEMETRY"))}
    done = subprocess.run([sys.executable, "-I", "-c", CHILD, str(PACKAGING / "smoke_test.py"), str(models)],
                          env=env, capture_output=True, text=True, timeout=60)
    assert done.returncode == 0, done.stderr
    assert done.stdout.strip() == repr((True, [True, False], [], [], True))
