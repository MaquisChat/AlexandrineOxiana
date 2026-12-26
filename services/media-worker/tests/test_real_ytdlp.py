"""The real yt-dlp through the worker, offline (FR-1006): its own program from the pinned wheel, with made-up answers in place of the
sites (fixtures/ytdlp-offline.py). It holds the worker, and the stand-ins of all other tests, to what the tool really does."""
import json
import os
import shlex
import sys
from pathlib import Path

import pytest
from conftest import DOWNLOADED, HERE, need_download

from ao_worker import download
from ao_worker.download import build_ytdlp_args

VERSION = "2026.11.23"
WHEEL = DOWNLOADED / f"yt_dlp-{VERSION}-py3-none-any.whl"
CHANNEL = "https://www.youtube.com/@invented"
VIDEOS = [{"id": f"inventedv{n:02}", "title": f"Invented video {n}", "date": f"2026-{n % 12 + 1:02}-10"} for n in range(40, 0, -1)]
WORLD = {
    "channels": {
        "invented": {"name": "Invented channel", "videos": VIDEOS[-3:], "shorts": [{"id": "inventeds01", "title": "An invented Short", "date": "2026-05-01"}]},
        "many": {"name": "Many videos", "videos": VIDEOS},
        "none": {"name": "Nothing yet", "videos": []},
    },
    "playlists": {"PLinvented01": {"title": "Invented playlist", "owner": "invented", "videos": ["inventedv03", "inventedv01"], "gone": {"inventedv01": "[Private video]"}}},
    "tiktok": {"invented.dancer": {"name": "Invented Dancer", "posts": [{"id": f"730000000000000000{n}", "text": f"Clip {n} #made", "date": f"2026-12-0{n}"} for n in (3, 2, 1)]}},
}


@pytest.fixture
def tool(tmp_path):
    """The program the worker starts as `yt-dlp`. (The worker hands its tools no settings through the environment, so the script carries them.)"""
    need_download(WHEEL)
    script = tmp_path / "real-yt-dlp"
    command = [sys.executable, "-I", str(HERE / "fixtures" / "ytdlp-offline.py"), str(WHEEL), str(tmp_path / "world.json")]
    script.write_text(f'#!/bin/sh\nexec {shlex.join(command)} "$@"\n')
    script.chmod(0o755)
    return script


@pytest.fixture
def ask(tool, worker, tmp_path, monkeypatch):
    monkeypatch.setenv("AO_YTDLP_BIN", str(tool))

    def run(url, world=WORLD, **params):
        (tmp_path / "world.json").write_text(json.dumps(world))
        run.times += 1
        return worker.run("capture.download", url, str(tmp_path / f"job{run.times}"), {"tool": "yt-dlp", **params})

    run.times = 0

    return run


def the_list(job):
    assert job["status"] == "done", job
    meta = job["result"]["meta"]
    [file] = meta["infoJson"]
    return json.loads(Path(file).read_text(encoding="utf-8")), meta


@pytest.mark.skipif(os.environ.get("CI") != "true", reason="only on GitHub")
def test_on_github_the_real_tool_is_there():
    assert WHEEL.exists()  # else every test below is only skipped


@pytest.mark.parametrize("url,name,posts", [
    (f"{CHANNEL}/videos", "Invented channel", [("inventedv03", "Invented video 3", 42), ("inventedv02", "Invented video 2", 42), ("inventedv01", "Invented video 1", 42)]),
    (f"{CHANNEL}/shorts", "Invented channel", [("inventeds01", "An invented Short", None)]),
    ("https://www.youtube.com/playlist?list=PLinvented01", "Invented channel", [("inventedv03", "Invented video 3", 42), ("inventedv01", "[Private video]", None)]),
    ("https://www.tiktok.com/@invented.dancer", None, [(f"730000000000000000{n}", f"Clip {n} #made", 9) for n in (3, 2, 1)]),
    (f"{CHANNEL[:-8]}none/videos", "Nothing yet", []),
])
def test_a_list_comes_with_its_posts(ask, url, name, posts):
    info, meta = the_list(ask(url, flatList=True, metadataOnly=True))
    assert [(e["id"], e["title"], e.get("duration")) for e in info["entries"]] == posts
    assert (info.get("channel"), meta["partial"], meta["toolVersion"]) == (name, False, VERSION)


def names(value):
    """Every key in a JSON value, at every level."""
    if isinstance(value, dict):
        return set(value).union(*map(names, value.values()))
    return set().union(*map(names, value)) if isinstance(value, list) else set()


@pytest.mark.parametrize("url", [f"{CHANNEL}/videos", "https://www.youtube.com/playlist?list=PLinvented01", "https://www.tiktok.com/@invented.dancer"])
def test_the_worker_cleans_a_list_as_the_tool_does(ask, tmp_path, monkeypatch, url):
    """Written with the tool's own cleaning, the same list is the worker's file without the posts: nothing private stays, nothing else goes."""
    mine, _ = the_list(ask(url, flatList=True, metadataOnly=True))
    assert not {k for k in names(mine) if k.startswith("__")} | names(mine) & {"requested_entries", "original_url", "filepath", "http_headers", "cookies"}
    assert str(tmp_path) not in json.dumps(mine) and "Referer" not in names(mine)
    monkeypatch.setattr(download, "build_ytdlp_args", lambda *a, **k: [x for x in build_ytdlp_args(*a, **k) if x != "--no-clean-info-json"])
    monkeypatch.setattr(download, "_clean_lists", lambda _out: 1)
    its_own, _ = the_list(ask(url, flatList=True, metadataOnly=True))
    assert "entries" in mine and "entries" not in its_own  # the fault of FR-1006, told by the tool itself
    for info in (mine, its_own):
        info.pop("entries", None)
        del info["epoch"]
    assert mine == its_own


@pytest.mark.parametrize("breaks,code", [(429, "RATE_LIMITED"), ("lost", "NETWORK_LOST"), ("empty", "EXTRACTOR_ERROR")])
def test_a_list_that_breaks_off_is_partial_and_keeps_its_posts(ask, breaks, code):
    many = {**WORLD["channels"]["many"], "breaks": breaks}
    info, meta = the_list(ask("https://www.youtube.com/@many/videos", {**WORLD, "channels": {"many": many}}, flatList=True, metadataOnly=True))
    assert [e["id"] for e in info["entries"] if e] == [v["id"] for v in VIDEOS[:30]]
    assert (meta["partial"], meta["errorCode"]) == (True, code)


@pytest.mark.parametrize("url,code", [(f"{CHANNEL}/streams", "NO_SUCH_TAB"), ("https://www.youtube.com/@nobody/videos", "NOT_FOUND_OR_REMOVED")])
def test_a_list_that_is_not_there_fails_with_its_reason(ask, url, code):
    job = ask(url, flatList=True, metadataOnly=True)
    assert (job["status"], job["error"]["code"]) == ("failed", code)


# ---------- dates (the ages of a list are held against the library's span() in its real-downloader.test.ts) ----------


def test_a_page_with_a_day_only_gives_the_day_and_no_time(ask):
    for more, date in (({}, (1_775_822_400, "20260410")), ({"dayOnly": True}, (None, "20260410"))):
        world = {"channels": {"invented": {"name": "Invented channel", "videos": [{**VIDEOS[-3], **more}]}}}
        job = ask("https://www.youtube.com/watch?v=inventedv03", world, metadataOnly=True)
        assert job["status"] == "done", job
        info = json.loads(Path(job["result"]["meta"]["infoJson"][0]).read_text(encoding="utf-8"))
        assert (info.get("timestamp"), info["upload_date"]) == date


@pytest.mark.parametrize("params", [{"metadataOnly": True}, {}])
def test_a_video_refused_with_429_is_a_slow_down(ask, params):
    job = ask("https://www.youtube.com/watch?v=inventedv03", {**WORLD, "refuse": {"inventedv03": 429}}, **params)
    assert (job["status"], job["error"]["code"]) == ("failed", "RATE_LIMITED"), job


# ---------- the stand-ins against the real tool ----------

FAKES = {
    "library": HERE.parents[2] / "packages" / "library" / "tests" / "fixtures" / "fake-tools" / "yt-dlp",
    "worker": HERE / "fixtures" / "bin" / "yt-dlp",
}
FAKE_PROFILES = [
    {"platform": "tiktok", "handle": "invented.dancer", "displayName": "Invented Dancer", "items": [{"id": "7300000000000000003", "caption": "Clip 3 #made", "timestamp": 1_780_488_000, "duration": 9}]},
    {"platform": "youtube", "handle": "invented", "displayName": "Invented channel", "bio": "", "avatar": "https://yt.example/a.jpg", "followers": 1,
     "items": [{"id": "inventedv03", "caption": "Invented video 3", "timestamp": 1_775_822_400, "duration": 42}, {"id": "inventeds01", "caption": "An invented Short", "timestamp": 1_777_593_600, "listing": "shorts"}]},
    {"platform": "youtube", "handle": "invented", "displayName": "Invented channel", "playlist": "PLinvented01", "title": "Invented playlist", "bio": "", "followers": 1,
     "items": [{"id": "inventedv03", "caption": "Invented video 3", "timestamp": 1_775_822_400, "duration": 42}]},
]


@pytest.fixture
def keys(ask, tmp_path, monkeypatch):
    """The keys of a list and of its first post, as the tool wrote the file (the worker's own cleaning left out)."""
    (tmp_path / "profiles.json").write_text(json.dumps(FAKE_PROFILES))
    monkeypatch.setenv("FAKE_PROFILE_FILE", str(tmp_path / "profiles.json"))
    monkeypatch.setattr(download, "_clean_lists", lambda _out: 1)

    def of(program, url, uncleaned):
        monkeypatch.setenv("AO_YTDLP_BIN", str(program))
        monkeypatch.setattr(download, "build_ytdlp_args", lambda *a, **k: [x for x in build_ytdlp_args(*a, **k) if uncleaned or x != "--no-clean-info-json"])
        info, _ = the_list(ask(url, flatList=True, metadataOnly=True))
        return set(info), set(info["entries"][0]) if "entries" in info else None

    return of


LISTS = [f"{CHANNEL}/videos", f"{CHANNEL}/shorts", "https://www.youtube.com/playlist?list=PLinvented01", "https://www.tiktok.com/@invented.dancer"]


@pytest.mark.parametrize("uncleaned", [True, False])
@pytest.mark.parametrize("url", LISTS)
def test_the_library_s_stand_in_writes_the_keys_of_the_real_tool(tool, keys, url, uncleaned):
    assert keys(FAKES["library"], url, uncleaned) == keys(tool, url, uncleaned)


@pytest.mark.parametrize("uncleaned", [True, False])
def test_the_worker_s_stand_in_writes_no_key_that_the_real_tool_does_not(tool, keys, uncleaned):
    real = [keys(tool, url, uncleaned) for url in LISTS]
    mine, post = keys(FAKES["worker"], LISTS[0], uncleaned)
    assert mine - set().union(*(r[0] for r in real)) <= {"requested_entries"}  # the real tool writes it for a list that was cut
    assert (post is None) == (not uncleaned) == (real[0][1] is None)
    assert not post or not post - set().union(*(r[1] for r in real))


# ---------- comments nobody asked for (FR-1007) ----------

REEL = {"reels": {"CinventedR1": {"number": "3000000000000000001", "text": "An invented reel", "date": "2026-03-03", "count": 500, "comments": [{"name": f"invented_person_{n}", "text": f"Invented remark {n}"} for n in range(12)]}}}


@pytest.mark.parametrize("wanted", [False, True])
def test_a_reel_s_comments_are_kept_only_when_asked_for(ask, wanted):
    """Nobody is signed in: the real tool sends the comments of a reel either way."""
    job = ask("https://www.instagram.com/reel/CinventedR1/", REEL, metadataOnly=True, includeComments=wanted)
    assert job["status"] == "done", job
    out, meta = Path(job["result"]["output"]), job["result"]["meta"]
    held = [p.name for p in out.rglob("*") if p.is_file() and "nvented_person" in p.read_text(encoding="utf-8", errors="replace")]
    [details] = meta["infoJson"]
    info = json.loads(Path(details).read_text(encoding="utf-8"))
    assert "comments" not in info and info["comment_count"] == 500
    if not wanted:
        assert (held, meta["comments"]) == ([], [])
    else:
        [comments] = meta["comments"]
        assert held == [Path(comments).name] and len(json.loads(Path(comments).read_text(encoding="utf-8"))) == 12


@pytest.mark.parametrize("count,sent", [(500, 15), (5, 5)])
def test_signed_in_instagram_s_own_count_stays_beside_the_comments(ask, count, sent):
    """FR-840: the real tool then writes the number it fetched over Instagram's own, after `--parse-metadata` has read that."""
    reel = {**REEL["reels"]["CinventedR1"], "number": "2929518895037011062", "count": count, "comments": [{"name": f"invented_person_{n}", "text": f"Invented remark {n}"} for n in range(sent)]}
    job = ask("https://www.instagram.com/reel/CinventedR2/", {"signedIn": True, "reels": {"CinventedR2": reel}}, metadataOnly=True, includeComments=True)
    assert job["status"] == "done", job
    [details], [comments] = job["result"]["meta"]["infoJson"], job["result"]["meta"]["comments"]
    info = json.loads(Path(details).read_text(encoding="utf-8"))
    assert (info["id"], info["comment_count"], len(json.loads(Path(comments).read_text(encoding="utf-8")))) == ("CinventedR2", count, sent)
    assert not [k for k in info if k == "comments" or k.startswith("ao_")]
