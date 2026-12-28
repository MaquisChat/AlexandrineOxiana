"""The live check of the video downloader (scripts/live_check.py, R133) is never run by a test: it uses the network. Its
second step is, with the stand-in tool in the place of the installed one: it starts the tool with the arguments of a
capture, which name no folder, so it has to start it in its temporary folder as a capture does (FR-1184)."""
import importlib.util
import os
import shutil
import sys
import types
from pathlib import Path

from conftest import FAKE_BIN

SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "live_check.py"


def test_the_live_check_reads_the_details_from_its_own_folder_and_leaves_nothing_where_it_was_started(worker_env, tmp_path, monkeypatch, capsys):
    from ao_worker import tools

    started = tmp_path / "started"
    started.mkdir()
    monkeypatch.chdir(started)
    # The tools folder is named from the folder the check is started in, as a developer may name it.
    (started / "kept").mkdir()
    shutil.copy(FAKE_BIN / "yt-dlp", started / "kept" / "yt-dlp")  # where the installed one lies: nothing is installed
    monkeypatch.setattr(tools, "_managed", lambda c: Path("there"))
    monkeypatch.setattr(tools, "component_status", lambda c: types.SimpleNamespace(version="1", source="stand-in", usable=True))
    monkeypatch.setattr(tools, "deno_path", lambda: None)
    monkeypatch.delenv("CI", raising=False)
    monkeypatch.setenv("AO_TOOLS_DIR", "set by the check")  # the check sets it itself: put back after the test
    monkeypatch.setenv("FAKE_YTDLP_INFO", '{"formats": [{"format_id": "18"}], "title": "Test video"}')
    monkeypatch.setenv("FAKE_ENV_FILE", str(tmp_path / "env.json"))
    monkeypatch.setattr(sys, "argv", ["live_check.py", "--network", "--tools-dir", "kept"])
    monkeypatch.setattr(sys, "path", list(sys.path))
    spec = importlib.util.spec_from_file_location("live_check_under_test", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

    code = module.main()

    said = capsys.readouterr()
    assert code == 0, said
    assert "abc123: 'Test video', 1 formats" in said.out
    assert sorted(os.listdir(started)) == ["kept"] and sorted(os.listdir(started / "kept")) == ["yt-dlp"]
    import json

    assert json.loads((tmp_path / "env.json").read_text())["PYTHONSAFEPATH"] == "1"
