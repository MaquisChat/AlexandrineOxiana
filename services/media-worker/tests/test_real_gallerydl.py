"""The real gallery-dl through the worker, offline (FR-1129): its own program from the pinned wheel, with made-up answers in place
of TikTok (fixtures/gallerydl-offline.py). It holds the worker, and the library's stand-in, to what the tool really does with a
picture post. Instagram is not covered here."""
import hashlib
import json
import os
import shlex
import sys
from pathlib import Path

import pytest
from conftest import DOWNLOADED, HERE, need_download

from ao_worker import unpack
from ao_worker.toolpins import GALLERYDL

VERSION = "1.32.19"
WHEEL = DOWNLOADED / f"gallery_dl-{VERSION}-py3-none-any.whl"
STAND_IN = HERE.parents[2] / "packages" / "library" / "tests" / "fixtures" / "fake-tools" / "gallery-dl"
NUMBER = "7300000000000000001"
POST = f"https://www.tiktok.com/@invented.dancer/photo/{NUMBER}"


def world(**changes):
    post = {"id": NUMBER, "text": "Three made-up pictures #made", "date": "2026-12-01", "pictures": 3, "song": {"id": "6900000000000000001", "title": "An invented song"}, **changes}
    return {"tiktok": {"invented.dancer": {"name": "Invented Dancer", "posts": [post]}}}


@pytest.fixture
def tool(tmp_path):
    """The program the worker starts as `gallery-dl`, unpacked as the app does. (The worker hands its tools no settings through the environment, so the script carries them.)"""
    need_download(WHEEL)
    [pin] = GALLERYDL.downloads["any"]
    unpack.extract_zip(WHEEL, tmp_path / "files", under=pin.extract_all_under, max_bytes=pin.unpacked)
    script = tmp_path / "real-gallery-dl"
    command = [sys.executable, "-I", str(HERE / "fixtures" / "gallerydl-offline.py"), str(tmp_path / "files" / pin.extract_all_under), str(tmp_path / "world.json")]
    script.write_text(f'#!/bin/sh\nexec {shlex.join(command)} "$@"\n')
    script.chmod(0o755)
    return script


@pytest.fixture
def ask(tool, worker, tmp_path, monkeypatch):
    def run(url=POST, program=tool, **changes):
        (tmp_path / "world.json").write_text(json.dumps(world(**changes)))
        monkeypatch.setenv("AO_GALLERYDL_BIN", str(program))
        run.times += 1
        return worker.run("capture.download", url, str(tmp_path / f"job{run.times}"), {"tool": "gallery-dl"})

    run.times, run.tool = 0, tool
    return run


def saved(job):
    """Each file's details and bytes, in the order of the post (the song has the number 0)."""
    meta = job["result"]["meta"]
    assert sorted(f"{f}.json" for f in meta["files"]) == sorted(meta["infoJson"])  # each has its own details, and there are no others
    both = [(json.loads(Path(f"{f}.json").read_text(encoding="utf-8")), Path(f).read_bytes()) for f in meta["files"]]
    return sorted(both, key=lambda x: x[0]["num"])


@pytest.mark.skipif(os.environ.get("CI") != "true", reason="only on GitHub")
def test_on_github_the_real_tool_is_there():
    assert WHEEL.exists()  # else the tests below are only skipped


def test_it_is_the_version_that_the_app_installs():
    """A newer pin must not leave these tests with the old tool."""
    need_download(WHEEL)
    [pin] = GALLERYDL.downloads["any"]
    assert (GALLERYDL.version, pin.url.rsplit("/", 1)[1]) == (VERSION, WHEEL.name)
    assert hashlib.sha256(WHEEL.read_bytes()).hexdigest() == pin.sha256


def test_a_picture_post_comes_with_its_pictures_in_order_and_its_song(ask):
    job = ask()
    assert job["status"] == "done", job
    meta = job["result"]["meta"]
    assert (meta["partial"], meta["toolVersion"], "errorCode" in meta) == (False, VERSION, False)
    song, *pictures = saved(job)
    assert (song[0]["type"], song[0]["num"], song[1]) == ("audio", 0, b"ID3made-up song")
    assert [(d["type"], d["num"], data) for d, data in pictures] == [("image", n, f"\xff\xd8\xff\xe0made-up picture {n}".encode("latin1")) for n in (1, 2, 3)]
    assert {(d["id"], d["desc"], d["user"], d["date"]) for d, _ in [song, *pictures]} == {(NUMBER, "Three made-up pictures #made", "invented.dancer", "2026-12-01 12:00:00")}


def test_a_post_that_tiktok_refuses_is_a_failure_in_the_words_the_stand_in_has(ask, monkeypatch):
    """The tool ends with status 0 here; only its error line tells the refusal."""
    job = ask(refusal=10204)
    assert (job["status"], job["error"]["code"]) == ("failed", "NOT_FOUND_OR_REMOVED"), job
    monkeypatch.setenv("FAKE_TOOL_MODE", "ttgone")
    assert ask(program=STAND_IN)["error"] == job["error"]


def test_a_picture_that_is_gone_makes_the_post_partial_and_the_others_are_kept(ask):
    job = ask(missing=2)
    assert job["status"] == "done", job
    meta = job["result"]["meta"]
    assert (meta["partial"], meta["errorCode"]) == (True, "EXTRACTOR_ERROR")  # as test_download.py has it with invented lines
    assert "404 Not Found" in meta["errorDetail"] and "SECRET" not in meta["errorDetail"]
    assert [d["num"] for d, _ in saved(job)] == [0, 1, 3]


def test_the_stand_in_writes_no_detail_that_the_real_tool_does_not(ask):
    """The stand-in's details are the fixture capture/tiktok-photo.json and a few of its own. The real tool passes on what TikTok
    says of the post (that part is made up here) and adds its own names."""
    fixture = json.loads((STAND_IN.parents[1] / "capture" / "tiktok-photo.json").read_text(encoding="utf-8"))
    url = f"https://www.tiktok.com/@fake.dancer/photo/{fixture['id']}"
    real, mine = [{d["type"]: set(d) for d, _ in saved(ask(address, program))} for address, program in ((POST, ask.tool), (url, STAND_IN))]
    assert set(real) == set(mine) == {"image", "audio"}
    assert {kind: sorted(mine[kind] - real[kind]) for kind in mine} == {"image": [], "audio": []}
    assert set(fixture) <= mine["image"]


def test_nothing_is_left_outside_the_job_s_folder(ask, tmp_path, monkeypatch):
    """FR-1033, for a TikTok post only. For one the tool opens no memory of its own, with or without the settings the worker gives
    it, so this does not prove them: test_download.py does, with the stand-in."""
    for name in ("HOME", "XDG_CACHE_HOME"):
        folder = tmp_path / name
        folder.mkdir()
        monkeypatch.setenv(name, str(folder))
    assert ask()["status"] == "done"
    assert [p for name in ("HOME", "XDG_CACHE_HOME") for p in (tmp_path / name).rglob("*")] == []
