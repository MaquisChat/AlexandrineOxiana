import json
import os
import time
from pathlib import Path

import pytest

from ao_worker import download
from ao_worker.download import build_ytdlp_args, map_error, strip_url

URL = "https://www.youtube.com/watch?v=abc123"
POST = "https://www.instagram.com/p/XYZ/"


def picture_job(worker, monkeypatch, out, stderr, exit_code=4, written="", **params):
    """A job of the picture tool that writes these files and exactly this text, and ends with this exit status."""
    from conftest import FAKE_BIN

    monkeypatch.setenv("AO_GALLERYDL_BIN", str(FAKE_BIN / "gallery-dl"))
    monkeypatch.setenv("FAKE_GALLERYDL_STDERR", stderr)
    monkeypatch.setenv("FAKE_GALLERYDL_EXIT", str(exit_code))
    monkeypatch.setenv("FAKE_GALLERYDL_WRITE", written)
    return worker.run("capture.download", POST, str(out), {"tool": "gallery-dl", **params})


def test_capture_download_with_fake_ytdlp_lists_files(worker, tmp_path, monkeypatch):
    argv_file = tmp_path / "argv.json"
    monkeypatch.setenv("FAKE_ARGV_FILE", str(argv_file))
    out = tmp_path / "capture"
    job = worker.run("capture.download", URL, str(out), {"tool": "yt-dlp", "maxItems": 5, "dateAfter": "20260101"})
    assert job["status"] == "done", job
    meta = job["result"]["meta"]
    assert job["result"]["output"] == str(out)
    assert meta["tool"] == "yt-dlp" and meta["toolVersion"] == "2026.10.22" and meta["partial"] is False
    assert sorted(Path(f).name for f in meta["infoJson"]) == ["abc123.info.json"]
    # the author's captions in every language, and the automatic one in the language that is spoken
    assert sorted(Path(f).name for f in meta["files"]) == ["abc123.de.vtt", "abc123.en-orig.vtt", "abc123.en.vtt", "abc123.mp4", "abc123.webp"]
    assert all(Path(f).parent == out for f in meta["files"])
    assert job["progress"] == 1
    args = json.loads(argv_file.read_text())
    for flag in ("--write-info-json", "--write-subs", "--abort-on-error", "--write-thumbnail", "--no-overwrites"):
        assert flag in args
    assert "--write-auto-subs" not in args
    assert args[args.index("--sub-langs") + 1] == "-all"  # they are listed, and fetched once the video is there
    assert args[args.index("--sleep-requests") + 1] == "2"
    assert args[args.index("--playlist-end") + 1] == "5"
    assert args[args.index("--dateafter") + 1] == "20260101"
    assert args[-1] == URL


def test_login_required_is_mapped(worker, tmp_path, monkeypatch):
    monkeypatch.setenv("FAKE_YTDLP_MODE", "login")
    job = worker.run("capture.download", URL, str(tmp_path / "c"), {"tool": "yt-dlp"})
    assert job["status"] == "failed"
    assert job["error"]["code"] == "LOGIN_REQUIRED"
    assert "Sign in to confirm" in job["error"]["detail"]


def test_partial_capture_is_kept_and_labeled(worker, tmp_path, monkeypatch):
    # a post with two videos whose second is refused
    monkeypatch.setenv("FAKE_YTDLP_MODE", "ratelimit-video")
    job = worker.run("capture.download", "https://www.instagram.com/reel/post9/", str(tmp_path / "c"), {"tool": "yt-dlp"})
    assert job["status"] == "done"
    meta = job["result"]["meta"]
    assert meta["partial"] is True
    assert meta["errorCode"] == "RATE_LIMITED"
    assert [Path(f).name for f in meta["files"]] == ["part1.mp4", "part1.webp", "part2.webp"]


@pytest.mark.parametrize("mode,code,first", [("ratelimit-first", "RATE_LIMITED", ["part1.webp"]), ("picture-first", "EXTRACTOR_ERROR", [])])
def test_a_first_part_that_fails_does_not_cost_the_others(worker, tmp_path, monkeypatch, mode, code, first):
    monkeypatch.setenv("FAKE_YTDLP_MODE", mode)
    job = worker.run("capture.download", "https://www.instagram.com/reel/post9/", str(tmp_path / "c"), {"tool": "yt-dlp"})
    assert job["status"] == "done", job
    assert (job["result"]["meta"]["partial"], job["result"]["meta"]["errorCode"]) == (True, code)
    assert _names(job) == [*first, "part2.mp4", "part2.webp"]


# ---------- FR-1025: a caption never costs the video ----------


def _names(job):
    return [Path(f).name for f in job["result"]["meta"]["files"]]


@pytest.mark.parametrize("refused,captions", [
    ("translated", ["abc123.de.vtt", "abc123.en-orig.vtt", "abc123.en.vtt"]),  # the machine translations are never asked for
    ("de", ["abc123.en-orig.vtt", "abc123.en.vtt"]),  # one of the author's own
    ("en-orig", ["abc123.de.vtt", "abc123.en.vtt"]),  # the automatic one
    ("de,en,en-orig", []),
])
def test_a_refused_caption_never_costs_the_video(worker, tmp_path, monkeypatch, refused, captions):
    monkeypatch.setenv("FAKE_YTDLP_REFUSED_CAPTIONS", refused)
    job = worker.run("capture.download", URL, str(tmp_path / "c"), {"tool": "yt-dlp"})
    assert job["status"] == "done", job
    meta = job["result"]["meta"]
    assert meta["partial"] is False and "errorCode" not in meta
    assert _names(job) == sorted([*captions, "abc123.mp4", "abc123.webp"])
    assert [Path(f).name for f in meta["infoJson"]] == ["abc123.info.json"]


def test_the_captions_come_by_the_details_file_in_a_run_of_their_own(worker, tmp_path, monkeypatch):
    argv_file = tmp_path / "argv.json"
    monkeypatch.setenv("FAKE_ARGV_FILE", str(argv_file))
    out = tmp_path / "c"
    job = worker.run("capture.download", URL, str(out), {"tool": "yt-dlp", "cookiesFromBrowser": "firefox", "includeComments": True, "quality": "ready"})
    assert job["status"] == "done", job
    assert json.loads(Path(f"{argv_file}.caption").read_text()) == [
        "--ignore-config", "--newline", "--no-color", "-o", "%(id)s.%(ext)s",
        "--ignore-errors", "--no-overwrites", "--skip-download", "--write-subs", "--write-auto-subs", "--sub-langs", "de,en,en-orig",
        "--sleep-subtitles", "2", "--retries", "3", "--cookies-from-browser", "firefox", "--load-info-json", os.path.join(out, "abc123.info.json"),
    ]


def test_only_a_finished_download_asks_for_captions(worker, tmp_path, monkeypatch):
    argv_file = tmp_path / "argv.json"
    monkeypatch.setenv("FAKE_ARGV_FILE", str(argv_file))
    second = Path(f"{argv_file}.caption")
    for flat in ("flatList", "metadataOnly"):
        assert worker.run("capture.download", URL, str(tmp_path / flat), {"tool": "yt-dlp", flat: True})["status"] == "done"
        args = json.loads(argv_file.read_text())
        assert not [a for a in args if "sub" in a], flat  # and no other caption either
        assert not second.exists(), flat
    monkeypatch.setenv("FAKE_YTDLP_MODE", "ratelimit-video")
    assert worker.run("capture.download", URL, str(tmp_path / "c"), {"tool": "yt-dlp"})["status"] == "failed"
    assert not second.exists()
    # Nor does one that ended well without a video, though its details list captions.
    monkeypatch.setenv("FAKE_YTDLP_MODE", "no-video")
    out = tmp_path / "e"
    assert worker.run("capture.download", URL, str(out), {"tool": "yt-dlp"})["status"] == "done"
    assert json.loads((out / "abc123.info.json").read_text())["subtitles"]
    assert not second.exists()
    # Nor does one that ended with an error after its video was finished: the platform may be refusing requests just then.
    out = tmp_path / "d"
    out.mkdir()
    (out / "listed.info.json").write_text(json.dumps({"id": "listed", "subtitles": {"en": SPOKEN}}))
    monkeypatch.setenv("FAKE_YTDLP_STDERR", "ERROR: HTTP Error 429: Too Many Requests")
    monkeypatch.setenv("FAKE_YTDLP_WRITE", "listed.mp4")
    job = worker.run("capture.download", URL, str(out), {"tool": "yt-dlp"})
    assert job["status"] == "done" and job["result"]["meta"]["partial"] is True, job
    assert not second.exists()


@pytest.mark.parametrize("limits", [(0.4, 0.2, 120.0), (60.0, 20.0, 1.0)])  # a time for each caption, and never more than the most
def test_a_caption_that_never_comes_is_given_up(worker, tmp_path, monkeypatch, limits):
    monkeypatch.setenv("FAKE_YTDLP_MODE", "hang-caption")
    monkeypatch.setenv("FAKE_CHILD_PID_FILE", str(tmp_path / "child.pid"))
    monkeypatch.setattr(download, "CAPTIONS_SEC", limits)
    job = worker.run("capture.download", URL, str(tmp_path / "c"), {"tool": "yt-dlp"}, timeout=30)
    assert job["status"] == "done", job
    assert job["result"]["meta"]["partial"] is False
    assert _names(job) == ["abc123.mp4", "abc123.webp"]


def test_a_cancel_while_the_captions_are_fetched_ends_the_job(worker, tmp_path, monkeypatch):
    monkeypatch.setenv("FAKE_YTDLP_MODE", "hang-caption")
    pid_file = tmp_path / "child.pid"
    monkeypatch.setenv("FAKE_CHILD_PID_FILE", str(pid_file))
    job_id = worker.submit("capture.download", URL, str(tmp_path / "c"), {"tool": "yt-dlp"})
    deadline = time.monotonic() + 15
    while not pid_file.exists() and time.monotonic() < deadline:
        time.sleep(0.05)
    assert pid_file.exists()
    worker.request("POST", f"/jobs/{job_id}/cancel")
    assert worker.wait(job_id, 15)["status"] == "cancelled"


def test_tiktok_captions_come_without_a_pause(worker, tmp_path, monkeypatch):
    """They lie on its file servers, and there may be dozens: its machine translations cannot be told apart."""
    argv_file = tmp_path / "argv.json"
    monkeypatch.setenv("FAKE_ARGV_FILE", str(argv_file))
    job = worker.run("capture.download", "https://vm.tiktok.com/ZMabc/", str(tmp_path / "c"), {"tool": "yt-dlp"})
    assert job["status"] == "done", job
    assert "--sleep-subtitles" not in json.loads(Path(f"{argv_file}.caption").read_text())


def test_a_stream_that_is_live_ends_at_once_with_nothing(worker, tmp_path, monkeypatch):
    monkeypatch.setenv("FAKE_YTDLP_MODE", "live")
    job = worker.run("capture.download", URL, str(tmp_path / "c"), {"tool": "yt-dlp"}, timeout=30)
    assert job["status"] == "done", job
    assert (job["result"]["meta"]["files"], job["result"]["meta"]["infoJson"]) == ([], [])


@pytest.mark.parametrize("url", [URL, "https://www.instagram.com/reel/post9/"])
def test_an_ffmpeg_that_cannot_start_is_a_missing_tool_not_a_silent_video(worker, tmp_path, monkeypatch, url):
    monkeypatch.setenv("FAKE_YTDLP_MODE", "broken-ffmpeg")
    job = worker.run("capture.download", url, str(tmp_path / "c"), {"tool": "yt-dlp"})
    assert job["status"] == "failed", job
    assert job["error"]["code"] == "TOOL_NOT_INSTALLED" and job["error"]["tool"] == "ffmpeg"


SPOKEN = [{"url": "https://yt.test/tt?kind=asr&lang=x"}]
TRANSLATED = [{"url": "https://yt.test/tt?kind=asr&lang=x&tlang=y"}]


@pytest.mark.parametrize("info,name", [
    ({"language": "en", "automatic_captions": {"de": TRANSLATED, "en-orig": SPOKEN, "en": SPOKEN}}, "en-orig"),
    ({"automatic_captions": {"de": TRANSLATED, "en": SPOKEN, "en-orig": SPOKEN}}, "en-orig"),
    # a dubbed video has one for each of its sound tracks: the video's own language
    ({"language": "es", "automatic_captions": {"en-orig": SPOKEN, "en": SPOKEN, "es": TRANSLATED, "es-orig": SPOKEN}}, "es-orig"),
    ({"language": "zh-TW", "automatic_captions": {"en-orig": SPOKEN, "zh-Hant-orig": SPOKEN}}, "zh-Hant-orig"),
    # a language that YouTube does not translate has no "-orig" name
    ({"automatic_captions": {"de": TRANSLATED, "tlh": SPOKEN}}, "tlh"),
    ({"automatic_captions": {"de": TRANSLATED}}, None),
    # never a name that the tool would read as a pattern
    ({"automatic_captions": {".*": SPOKEN, "-en": SPOKEN, "all": SPOKEN, "en,all": SPOKEN}}, None),
    ({"automatic_captions": {}}, None), ({"automatic_captions": None}, None), ({"automatic_captions": ["en"]}, None),
    ({"automatic_captions": {"en-orig": [], "en": None, "fr": ["x"]}}, None), ({}, None), ([], None), (None, None),
])
def test_which_automatic_caption_is_the_original(info, name):
    assert download.original_caption(info) == name


@pytest.mark.parametrize("info,names", [
    # an author's second track of a language is named after its number at YouTube
    ({"subtitles": {"en-eEY6_-papPo": SPOKEN, "de": SPOKEN, "live_chat": []}, "automatic_captions": {"en-orig": SPOKEN, "fr": TRANSLATED}}, ["en-eEY6_-papPo", "de", "en-orig"]),
    ({"subtitles": {"tlh": SPOKEN}, "automatic_captions": {"tlh": SPOKEN}}, ["tlh"]),
    ({"subtitles": {".*": SPOKEN, "-en": SPOKEN, "all": SPOKEN}}, []),
    ({"subtitles": None}, []), ({"subtitles": ["en"]}, []), ({}, []), ([], []), (None, []),
])
def test_which_captions_are_fetched(info, names):
    assert download.captions_to_fetch(info) == names


@pytest.mark.parametrize("params", [{}, {"metadataOnly": True}])
def test_a_link_to_one_video_of_a_list_is_that_one_video(worker, tmp_path, params):
    """FR-1026. A post that holds several videos keeps them all (test_partial_capture_is_kept_and_labeled)."""
    job = worker.run("capture.download", URL + "&list=PLlist", str(tmp_path / "c"), {"tool": "yt-dlp", **params})
    assert job["status"] == "done", job
    assert [Path(f).name for f in job["result"]["meta"]["infoJson"]] == ["abc123.info.json"]
    assert not [n for n in _names(job) if not n.startswith("abc123.")]


def test_nothing_of_a_tiktok_list_is_downloaded_but_its_details():
    """FR-1026: a short link may lead to a whole profile. An Instagram post is a list to the tool when it has several videos."""
    for url in ("https://vm.tiktok.com/ZMabc/", "https://www.tiktok.com/@someone/video/7000000000000000001"):
        args = build_ytdlp_args(url, "/out", {})
        assert args[args.index("--playlist-items") + 1] == "0"
    assert "--playlist-items" not in build_ytdlp_args("https://www.tiktok.com/@someone", "/out", {"flatList": True})
    for url in ("https://www.instagram.com/reel/post9/", "https://nottiktok.com/x", "https://tiktok.com.example.org/x"):
        assert "--playlist-items" not in build_ytdlp_args(url, "/out", {})


def test_gallery_dl_via_env_binary(worker, tmp_path, monkeypatch):
    from conftest import FAKE_BIN

    monkeypatch.setenv("AO_GALLERYDL_BIN", str(FAKE_BIN / "gallery-dl"))
    argv_file = tmp_path / "argv.json"
    monkeypatch.setenv("FAKE_ARGV_FILE", str(argv_file))
    archive = tmp_path / "archive.sqlite3"
    job = worker.run("capture.download", "https://www.instagram.com/someone/", str(tmp_path / "g"),
                     {"tool": "gallery-dl", "archiveFile": str(archive)})
    assert job["status"] == "done", job
    meta = job["result"]["meta"]
    assert meta["toolVersion"] == "1.32.19"
    assert [Path(f).name for f in meta["files"]] == ["post_1.jpg"]
    assert [Path(f).name for f in meta["infoJson"]] == ["post_1.jpg.json"]
    args = json.loads(argv_file.read_text())
    assert "--config-ignore" in args  # never the user's own gallery-dl config
    assert "--write-metadata" in args
    assert args[args.index("--sleep") + 1] == "3-8"
    assert args[args.index("--download-archive") + 1] == str(archive)


def test_gallery_dl_waits_before_files_it_downloads_and_not_for_a_list(worker, tmp_path, monkeypatch):
    """FR-1035: the real tool waits --sleep before every file, also with --no-download: a list of 100 pictures took ten
    minutes longer. Its own pause between requests (6 to 12 seconds for Instagram) is not touched."""
    from conftest import FAKE_BIN

    monkeypatch.setenv("AO_GALLERYDL_BIN", str(FAKE_BIN / "gallery-dl"))
    argv_file, waits_file = tmp_path / "argv.json", tmp_path / "waits.jsonl"
    monkeypatch.setenv("FAKE_ARGV_FILE", str(argv_file))
    monkeypatch.setenv("FAKE_WAITS_FILE", str(waits_file))
    seen = []
    for url, params in [("https://www.instagram.com/someone/", {"flatList": True, "metadataOnly": True}), ("https://www.instagram.com/p/XYZ/", {}),
                        ("https://www.instagram.com/p/XYZ/", {"metadataOnly": True})]:
        job = worker.run("capture.download", url, str(tmp_path / f"g{len(seen)}"), {"tool": "gallery-dl", **params})
        assert job["status"] == "done", job
        args = json.loads(argv_file.read_text())
        assert not any("sleep-request" in a for a in args)
        seen.append((url, json.loads(waits_file.read_text().splitlines()[-1])["waits"], "--sleep" in args))
    # The details of a single post: this wait is the only one between one post and the next.
    assert seen == [("https://www.instagram.com/someone/", 0, False), ("https://www.instagram.com/p/XYZ/", 1, True), ("https://www.instagram.com/p/XYZ/", 1, True)]


@pytest.mark.parametrize("url,params", [
    ("https://www.instagram.com/someone/", {"flatList": True, "metadataOnly": True}),
    ("https://www.instagram.com/someone/highlights/", {"flatList": True, "metadataOnly": True}),
    ("https://www.instagram.com/stories/highlights/17900000000000001/", {}),
    ("https://www.instagram.com/p/XYZ/", {}),
    ("https://www.tiktok.com/@someone/photo/7000000000000000002", {}),
])
def test_gallery_dl_keeps_nothing_it_learned_about_a_person(worker, tmp_path, monkeypatch, url, params):
    """FR-1033: the real tool writes what Instagram says about a person into ~/.cache/gallery-dl/cache.sqlite3, in clear
    and without an end, and answers every later list from there."""
    from conftest import FAKE_BIN

    monkeypatch.setenv("AO_GALLERYDL_BIN", str(FAKE_BIN / "gallery-dl"))
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.delenv("XDG_CACHE_HOME", raising=False)
    argv_file = tmp_path / "argv.json"
    monkeypatch.setenv("FAKE_ARGV_FILE", str(argv_file))
    names = []
    for n, name in enumerate(("Old Name", "New Name")):
        monkeypatch.setenv("FAKE_PERSON", json.dumps({"full_name": name}))
        job = worker.run("capture.download", url, str(tmp_path / f"g{n}"), {"tool": "gallery-dl", **params})
        assert job["status"] == "done", job
        details = json.loads(Path(job["result"]["meta"]["infoJson"][0]).read_text())
        names += [details["user"]["full_name"]] if "user" in details else []
    assert names in ([], ["Old Name", "New Name"])
    args = json.loads(argv_file.read_text())
    settings = [b for a, b in zip(args, args[1:]) if a == "-o"]
    assert "user-cache=memory" in settings and "cache.file=:memory:" in settings  # each by itself is enough
    assert [str(p.relative_to(home)) for p in home.rglob("*")] == []


def test_build_ytdlp_args_params():
    args = build_ytdlp_args("https://x.test/p", "/out", {
        "cookiesFromBrowser": "firefox", "archiveFile": "/a.txt", "flatList": True, "dateBefore": "20261231", "metadataOnly": True,
    })
    assert args[args.index("--cookies-from-browser") + 1] == "firefox"
    # the picture tool is told the site: it then reads (and counts) no other site's sign-ins; yt-dlp does not know the form
    for url, browser in (("https://www.instagram.com/p/XYZ/", "chrome/.instagram.com"), ("https://vm.tiktok.com/x/", "chrome/.tiktok.com"),
                         ("https://notinstagram.com/p/", "chrome")):
        g = download.build_gallerydl_args(url, "/out", {"cookiesFromBrowser": "chrome"})
        assert g[g.index("--cookies-from-browser") + 1] == browser
    y = build_ytdlp_args("https://www.instagram.com/reel/XYZ/", "/out", {"cookiesFromBrowser": "chrome"})
    assert y[y.index("--cookies-from-browser") + 1] == "chrome"
    assert args[args.index("--download-archive") + 1] == "/a.txt"
    assert "--flat-playlist" in args and "--skip-download" in args and "--no-playlist" not in args
    assert args[args.index("--datebefore") + 1] == "20261231"
    assert args[args.index("--retries") + 1] == "3"
    assert args[args.index("--sleep-interval") + 1] == "3" and args[args.index("--max-sleep-interval") + 1] == "8"


def test_ytdlp_quality_selects_a_format(monkeypatch):
    from ao_worker import tools
    from ao_worker.download import validate_params
    # The four better choices need ffmpeg, so the job's lookup finds a fake one here.
    monkeypatch.setattr(tools, "which", lambda program: "/fake/ffmpeg")
    bare = build_ytdlp_args("https://x.test/p", "/out", {})
    assert bare[bare.index("-f") + 1] == "b"
    best = build_ytdlp_args("https://x.test/p", "/out", {"quality": "best"})
    assert best[best.index("-f") + 1] == "bv*+ba/b"
    hd = build_ytdlp_args("https://x.test/p", "/out", {"quality": "720p"})
    assert hd[hd.index("-f") + 1] == "bv*+ba/b" and hd[hd.index("-S") + 1] == "res:720,fps,vcodec:h264,acodec:m4a"
    assert hd.index("-f") < hd.index("--")
    assert validate_params("https://x.test/p", {"quality": "1080p"}) is None
    assert validate_params("https://x.test/p", {"quality": "4k"}) is not None
    assert validate_params("https://x.test/p", {"quality": "720p", "tool": "gallery-dl"}) is not None


# Which text of a downloader means which code (`map_error`) is in fixtures/download-error-cases.json, in the
# real tools' own words, and tested by test_download_error_cases.py (FR-773, FR-1029).


def test_ffmpeg_location_is_handed_to_ytdlp_when_found(worker, tmp_path, monkeypatch):
    from ao_worker import tools
    argv_file = tmp_path / "argv.json"
    monkeypatch.setenv("FAKE_ARGV_FILE", str(argv_file))
    monkeypatch.setattr(tools, "which", lambda program: "/fake/bin/ffmpeg")
    job = worker.run("capture.download", URL, str(tmp_path / "c"), {"tool": "yt-dlp"})
    assert job["status"] == "done", job
    args = json.loads(argv_file.read_text())
    assert args[args.index("--ffmpeg-location") + 1] == "/fake/bin/ffmpeg"
    assert args.index("--ffmpeg-location") < args.index("--")
    monkeypatch.setattr(tools, "which", lambda program: None)
    job = worker.run("capture.download", URL, str(tmp_path / "d"), {"tool": "yt-dlp"})
    assert job["status"] == "done", job
    assert "--ffmpeg-location" not in json.loads(argv_file.read_text())


def test_audio_only_extracts_m4a():
    from ao_worker.download import validate_params
    args = build_ytdlp_args("https://x.test/p", "/out", {"quality": "audio"})
    assert args[args.index("-f") + 1] == "ba[ext=m4a]/ba/b"
    assert args[args.index("-x") + 1] == "--audio-format" and args[args.index("--audio-format") + 1] == "m4a"
    assert args.index("-x") < args.index("--")
    assert validate_params("https://x.test/p", {"quality": "audio"}) is None


def test_ready_made_selects_b():
    from ao_worker.download import validate_params
    args = build_ytdlp_args("https://x.test/p", "/out", {"quality": "ready"})
    assert args[args.index("-f") + 1] == "b"
    assert "-x" not in args
    assert validate_params("https://x.test/p", {"quality": "ready"}) is None


def test_ffmpeg_argument_is_added_by_build_ytdlp_args():
    args = build_ytdlp_args("https://x.test/p", "/out", {}, ffmpeg="/fake/ffmpeg")
    assert args[args.index("--ffmpeg-location") + 1] == "/fake/ffmpeg"
    assert "--ffmpeg-location" not in build_ytdlp_args("https://x.test/p", "/out", {})


@pytest.mark.parametrize("quality", ["best", "1080p", "720p", "audio"])
def test_better_qualities_need_ffmpeg(worker, tmp_path, monkeypatch, quality):
    from ao_worker import tools
    argv_file = tmp_path / "argv.json"
    monkeypatch.setenv("FAKE_ARGV_FILE", str(argv_file))
    monkeypatch.setattr(tools, "which", lambda program: None)
    job = worker.run("capture.download", URL, str(tmp_path / "c"), {"tool": "yt-dlp", "quality": quality})
    assert job["status"] == "failed"
    assert job["error"]["code"] == "TOOL_NOT_INSTALLED"
    assert job["error"]["tool"] == "ffmpeg"
    assert not argv_file.exists()  # yt-dlp was never run


def test_ready_made_runs_without_ffmpeg(worker, tmp_path, monkeypatch):
    from ao_worker import tools
    argv_file = tmp_path / "argv.json"
    monkeypatch.setenv("FAKE_ARGV_FILE", str(argv_file))
    monkeypatch.setattr(tools, "which", lambda program: None)
    job = worker.run("capture.download", URL, str(tmp_path / "c"), {"tool": "yt-dlp", "quality": "ready"})
    assert job["status"] == "done", job
    args = json.loads(argv_file.read_text())
    assert args[args.index("-f") + 1] == "b" and "--ffmpeg-location" not in args


def test_platform_reason_is_the_platforms_words_without_links():
    from ao_worker.download import platform_reason
    assert platform_reason("ERROR: [youtube] abc: Video unavailable. https://x.example/?t=1") == "Video unavailable."
    assert platform_reason("x\nERROR: [youtube] a: First reason\nERROR: [tiktok] b: Second\x07 reason\n") == "Second reason"
    long_word = platform_reason("ERROR: [youtube] a: " + "w" * 300)
    assert long_word is not None and len(long_word) <= 200 and long_word.endswith("…")
    assert platform_reason("ERROR: something without a platform tag") is None
    assert platform_reason("") is None


@pytest.mark.parametrize("stderr,want", [
    ("ERROR: [youtube] abc: Sign in to confirm you’re not a bot. Use --cookies-from-browser or --cookies for the authentication. See https://github.com/yt-dlp/yt-dlp/wiki/FAQ for how to manually pass cookies",
     "Sign in to confirm you’re not a bot."),
    ("ERROR: [youtube] abc: Private video. Sign in if you've been granted access to this video",
     "Private video. Sign in if you've been granted access to this video"),
    ("ERROR: [youtube] abc: Video unavailable (caused by <HTTPError 404>)", "Video unavailable"),
    ("ERROR: [youtube] abc: Video unavailable; please report this issue on https://x.example", "Video unavailable"),
    ("ERROR: [youtube] abc: Video unavailable. HTTPSConnectionPool(host='www.youtube.com', port=443): Max retries exceeded with url: /watch?v=abc&bpctr=1", None),
    ("ERROR: [youtube] abc: Video unavailable. Unable to download webpage: HTTP Error 404: Not Found", None),
    ("ERROR: [youtube] abc: Video unavailable <urlopen error [Errno -2] Name or service not known>", None),
    ("ERROR: [youtube] abc: Video unavailable. Traceback (most recent call last)", None),
    ("ERROR: [youtube] abc: Video unavailable. Cookies at /Users/someone/Library/Cookies", None),
    ("ERROR: [youtube] abc: Video unavailable. Cookies at C:\\Users\\someone\\x", None),
    ("ERROR: [youtube] abc: Video unavailable. Try /watch?v=1 for more", None),
    ("ERROR: [youtube] abc: Video un\u202eavailable\u200b now\ufeff", "Video unavailable now"),
])
def test_platform_reason_is_only_the_platforms_own_sentence(stderr, want):
    from ao_worker.download import platform_reason
    assert platform_reason(stderr) == want


def test_platform_reason_hides_the_home_folder(monkeypatch):
    from ao_worker.download import platform_reason
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: Path("/Users/zed")))
    # a path inside the home folder becomes ~/..., and any such path gives nothing at all
    assert platform_reason("ERROR: [youtube] abc: Cannot read /Users/zed/Library/Cookies/x") is None


def test_platform_reason_refuses_a_query_without_a_slash():
    from ao_worker.download import platform_reason
    assert platform_reason("ERROR: [youtube] abc: Video unavailable token=s3cr3t&sig=AAA watch?v=1") is None
    assert platform_reason("ERROR: [youtube] abc: Video unavailable?x=1") is None
    assert platform_reason("ERROR: [youtube] abc: Is it private?") == "Is it private?"


def test_platform_reason_removes_more_invisible_characters():
    from ao_worker.download import platform_reason
    assert platform_reason("ERROR: [youtube] abc: Vid\u061ceo\u2060 un\u00adavailable") == "Video unavailable"


def test_platform_reason_cuts_at_any_program_option_in_any_case():
    from ao_worker.download import platform_reason
    assert platform_reason("ERROR: [youtube] abc: Sign in to confirm. use --cookies-from-browser or --cookies") == "Sign in to confirm."
    assert platform_reason("ERROR: [youtube] abc: Video gone -- really") == "Video gone -- really"
    sign_in = "ERROR: [youtube] abc: Sign in to confirm you’re not a bot. %s --cookies-from-browser or --cookies"
    assert platform_reason(sign_in % "Use") == "Sign in to confirm you’re not a bot."
    assert platform_reason(sign_in % "use") == "Sign in to confirm you’re not a bot."
    assert platform_reason("ERROR: [youtube] abc: This video is private --ask the owner") == "This video is private"


def test_a_long_platform_reason_is_cut_at_a_word_with_an_ellipsis():
    from ao_worker.download import platform_reason
    reason = platform_reason("ERROR: [youtube] abc: " + " ".join(["wordy"] * 80))
    assert reason is not None and len(reason) <= 200 and reason.endswith("…")
    assert reason[:-1].split(" ")[-1] == "wordy"  # not mid-word


@pytest.mark.parametrize("stderr,code,given", [
    ("ERROR: [youtube] abc: Private video. Sign in if you've been granted access to this video", "PRIVATE", True),
    ("ERROR: [youtube] abc: Video unavailable", "NOT_FOUND_OR_REMOVED", True),
    ("ERROR: [youtube] abc: The uploader has not made this video available in your country", "GEO_BLOCKED", True),
    ("ERROR: [youtube] abc: Sign in to confirm you're not a bot", "LOGIN_REQUIRED", True),
    ("ERROR: [youtube] abc: Unable to extract initial player response; please report this issue on https://x.example", "EXTRACTOR_ERROR", False),
    ("ERROR: [youtube] abc: Read timed out", "NETWORK_LOST", False),
    ("ERROR: [youtube] abc: Too Many Requests", "RATE_LIMITED", False),
    ("ERROR: [youtube] abc: No space left on device", "DISK_FULL", False),
])
def test_platform_reason_is_given_only_for_codes_the_platform_explains(worker, tmp_path, monkeypatch, stderr, code, given):
    monkeypatch.setenv("FAKE_YTDLP_STDERR", stderr)
    job = worker.run("capture.download", URL, str(tmp_path / "c"), {"tool": "yt-dlp"})
    assert job["status"] == "failed" and job["error"]["code"] == code
    assert ("platformReason" in job["error"]) is given


@pytest.mark.parametrize("words,shown", [
    ("Join this channel to get access to members-only content like this video, and other exclusive perks.", True),
    ("This video is available to this channel's members on level: Supporter (or any higher level). Join this channel to get access to members-only content and other exclusive perks.", True),
    ("This video is available to this channel's members on level: 429 Club (or any higher level). Join this channel to get access to members-only content and other exclusive perks.", True),
    ("Premieres in 3 hours", True),
    ("Premiere will begin shortly", True),
    ("This live event will begin in 2 days.", True),
    ("This video requires payment to watch.", True),
    ("This video is DRM protected", True),
    # the tool's own words or guesses
    ("Your IP address is blocked from accessing this post", False),
    ("Requested format is not available. Use --list-formats for a list of available formats", False),
    ("The page needs to be reloaded.", False),
])
def test_a_refusal_without_a_code_of_its_own_shows_the_platforms_words(worker, tmp_path, monkeypatch, words, shown):
    monkeypatch.setenv("FAKE_YTDLP_STDERR", "ERROR: [youtube] abc: " + words)
    job = worker.run("capture.download", URL, str(tmp_path / "c"), {"tool": "yt-dlp"})
    assert job["error"]["code"] == "EXTRACTOR_ERROR" and job["error"].get("platformReason") == (words if shown else None)


def test_the_platforms_words_end_with_a_whole_sentence():
    from ao_worker.download import platform_reason
    empty = ("ERROR: [Instagram] CDUMkliABpa: Instagram sent an empty media response. Check if this post is accessible in your browser without being logged-in. "
             "If it is not, then use --cookies-from-browser or --cookies for the authentication. See  https://github.com/yt-dlp/yt-dlp/wiki/FAQ")
    assert platform_reason(empty) == "Instagram sent an empty media response. Check if this post is accessible in your browser without being logged-in."
    assert platform_reason("ERROR: [youtube] abc: This video is gone. " + " ".join(["wordy"] * 80)) == "This video is gone."


def test_failure_json_carries_platform_reason(worker, tmp_path, monkeypatch):
    monkeypatch.setenv("FAKE_YTDLP_MODE", "login")
    job = worker.run("capture.download", URL, str(tmp_path / "c"), {"tool": "yt-dlp"})
    assert job["status"] == "failed"
    assert job["error"]["platformReason"].startswith("Sign in to confirm you’re not a bot.")
    assert "://" not in job["error"]["platformReason"]
    # a job that fails for another reason carries no such key
    from ao_worker.jobs import JobError
    assert "platformReason" not in JobError("X", "m").to_json()
    assert JobError("X", "m", platform_reason="why").to_json()["platformReason"] == "why"


_FORMAT_ROWS = {
    "best": ["-f", "bv*+ba/b", "-S", "res,fps,vcodec:h264,acodec:m4a"],
    "1080p": ["-f", "bv*+ba/b", "-S", "res:1080,fps,vcodec:h264,acodec:m4a"],
    "720p": ["-f", "bv*+ba/b", "-S", "res:720,fps,vcodec:h264,acodec:m4a"],
    "audio": ["-f", "ba[ext=m4a]/ba/b", "-x", "--audio-format", "m4a"],
    "ready": ["-f", "b"],
}


def _format_args(args):
    """The format-related arguments of a yt-dlp argument list, in order."""
    out, i = [], 0
    while i < len(args) and args[i] != "--":
        if args[i] in ("-f", "-S", "--audio-format"):
            out += args[i:i + 2]
            i += 2
            continue
        if args[i] == "-x":
            out.append("-x")
        i += 1
    return out


@pytest.mark.parametrize("quality", list(_FORMAT_ROWS))
def test_each_quality_asks_for_exactly_its_format_arguments(quality):
    args = build_ytdlp_args("https://x.test/p", "/out", {"quality": quality})
    want = _FORMAT_ROWS[quality]
    i = args.index("-f")
    assert args[i:i + len(want)] == want
    assert sorted(_format_args(args)) == sorted(want)


@pytest.mark.parametrize("url", ["https://www.tiktok.com/@someone/video/7000000000000000001", "https://vm.tiktok.com/ZMabc/"])
@pytest.mark.parametrize("quality,fmt", [("best", "b/bv*+ba"), ("1080p", "b/bv*+ba"), ("720p", "b/bv*+ba"), ("audio", "b/ba"), ("ready", "b"), (None, "b/bv*+ba")])
def test_a_tiktok_video_is_asked_for_with_its_own_sound(url, quality, fmt):
    """FR-1027. The only sound that TikTok offers apart is the music record: picture and sound asked for apart gave the song."""
    args = build_ytdlp_args(url, "/out", {"quality": quality} if quality else {}, ffmpeg="/fake/ffmpeg")
    assert _format_args(args) == ["-f", fmt, *_FORMAT_ROWS[quality or "720p"][2:]]


@pytest.mark.parametrize("head,ending", [
    (b"\xff\xd8\xff\xe0\x00\x10JFIF", "jpg"),
    (b"RIFF\x0a\x00\x00\x00WEBPVP8 ", "webp"),  # its length holds a line end
    (b"\x89PNG\r\n\x1a\n", "png"),
    (b"GIF89a", "gif"),
    (b"\x00\x00\x00\x1cftypavif", "avif"),
    (b"\x00\x00\x00\x18ftypheic", "heic"),
    (b"<!DOCTYPE html>", "image"),
    (b"", "image"),
])
@pytest.mark.parametrize("params", [{}, {"metadataOnly": True}])
def test_a_tiktok_thumbnail_is_named_after_what_it_is(worker, tmp_path, monkeypatch, params, head, ending):
    """FR-1027. TikTok's picture addresses end in `.image`, and so does the file that yt-dlp writes."""
    monkeypatch.setenv("FAKE_YTDLP_THUMBNAIL", head.hex())
    job = worker.run("capture.download", "https://www.tiktok.com/@someone/video/7000000000000000001", str(tmp_path / "c"), {"tool": "yt-dlp", **params})
    assert job["status"] == "done", job
    pictures = [f for f in job["result"]["meta"]["files"] if not f.endswith((".mp4", ".vtt"))]
    assert [Path(f).name for f in pictures] == [f"abc123.{ending}"]
    assert Path(pictures[0]).read_bytes() == head


def test_without_ffmpeg_a_video_without_a_ready_made_file_needs_the_tool(worker, tmp_path, monkeypatch):
    """yt-dlp's own choice would save a picture without sound and the sound as a second file."""
    from ao_worker import tools
    monkeypatch.setattr(tools, "which", lambda program: None)
    monkeypatch.setenv("FAKE_YTDLP_MODE", "no-ready-made")
    job = worker.run("capture.download", URL, str(tmp_path / "c"), {"tool": "yt-dlp"})
    assert job["status"] == "failed" and job["error"]["code"] == "TOOL_NOT_INSTALLED" and job["error"]["tool"] == "ffmpeg", job
    # who chose the ready-made file would get none with the tool either
    job = worker.run("capture.download", URL, str(tmp_path / "d"), {"tool": "yt-dlp", "quality": "ready"})
    assert job["status"] == "failed" and job["error"]["code"] == "EXTRACTOR_ERROR", job


def test_no_quality_with_ffmpeg_asks_for_720p_and_without_ffmpeg_for_the_ready_made_file():
    with720 = build_ytdlp_args("https://x.test/p", "/out", {"quality": "720p"}, ffmpeg="/fake/ffmpeg")
    assert build_ytdlp_args("https://x.test/p", "/out", {}, ffmpeg="/fake/ffmpeg") == with720
    bare = build_ytdlp_args("https://x.test/p", "/out", {})
    for flag in ("-S", "--ffmpeg-location", "-x"):
        assert flag not in bare
    # byte for byte, beside the fragments rule
    before = [
        "--ignore-config", "--newline", "--no-color", "-o", "%(id)s.%(ext)s",
        "--write-info-json", "--write-thumbnail", "--no-overwrites",
        "--sleep-requests", "2", "--sleep-interval", "3", "--max-sleep-interval", "8",
        "--retries", "3", "--no-playlist", "-f", "b", "--write-subs", "--sub-langs", "-all", "--abort-on-error", "--match-filters", "!is_live",
        "--", "https://x.test/p",
    ]
    assert [a for a in bare if a != "--abort-on-unavailable-fragments"] == before


def test_metadata_only_and_flat_list_get_no_format_and_are_never_refused_for_ffmpeg(worker, tmp_path, monkeypatch):
    from ao_worker import tools
    for flat in ({"metadataOnly": True}, {"flatList": True}):
        args = build_ytdlp_args("https://x.test/p", "/out", {**flat, "quality": "720p"}, ffmpeg="/fake/ffmpeg")
        for flag in ("-f", "-S", "-x", "--abort-on-unavailable-fragments"):
            assert flag not in args
    argv_file = tmp_path / "argv.json"
    monkeypatch.setenv("FAKE_ARGV_FILE", str(argv_file))
    monkeypatch.setattr(tools, "which", lambda program: None)
    job = worker.run("capture.download", URL, str(tmp_path / "c"), {"tool": "yt-dlp", "metadataOnly": True, "quality": "720p"})
    assert job["status"] == "done", job
    assert "-f" not in json.loads(argv_file.read_text())


def test_merged_videos_are_always_mp4():
    def merges(params, ffmpeg="/fake/ffmpeg"):
        args = build_ytdlp_args("https://x.test/p", "/out", params, ffmpeg=ffmpeg)
        return "--merge-output-format" in args and args[args.index("--merge-output-format") + 1] == "mp4"
    for q in ("best", "1080p", "720p"):
        assert merges({"quality": q}), q
    assert merges({})  # no quality, ffmpeg found: the 720p default
    assert not merges({"quality": "audio"}) and not merges({"quality": "ready"})
    assert not merges({}, ffmpeg=None)
    assert not merges({"flatList": True}) and not merges({"metadataOnly": True, "quality": "720p"})


def test_downloads_abort_on_unavailable_fragments():
    assert "--abort-on-unavailable-fragments" in build_ytdlp_args("https://x.test/p", "/out", {})
    assert "--abort-on-unavailable-fragments" in build_ytdlp_args("https://x.test/p", "/out", {"quality": "ready"})
    assert "--abort-on-unavailable-fragments" not in build_ytdlp_args("https://x.test/p", "/out", {"flatList": True})


def test_a_missing_ffmpeg_during_the_job_is_a_missing_tool_not_a_removed_video(worker, tmp_path, monkeypatch):
    monkeypatch.setenv("FAKE_YTDLP_STDERR", "ERROR: Postprocessing: ffprobe and ffmpeg not found. Please install or provide the path using --ffmpeg-location")
    assert map_error(os.environ["FAKE_YTDLP_STDERR"]) == "TOOL_NOT_INSTALLED"
    job = worker.run("capture.download", URL, str(tmp_path / "c"), {"tool": "yt-dlp"})
    assert job["status"] == "failed"
    assert job["error"]["code"] == "TOOL_NOT_INSTALLED"
    assert job["error"]["tool"] == "ffmpeg"


FIRST = "abc123.info.json,abc123.en.vtt,abc123.webp,abc123.mp4.part"


@pytest.mark.parametrize("stderr,written,code", [
    # yt-dlp writes a carriage return after "ERROR: " here
    ("ERROR: \r[download] Got error: 0 bytes read, 1081120 more expected. Giving up after 3 retries", FIRST, "NETWORK_LOST"),
    ("ERROR: unable to write data: [Errno 28] No space left on device", FIRST, "DISK_FULL"),
    ("ERROR: Postprocessing: ffprobe and ffmpeg not found. Please install or provide the path using --ffmpeg-location",
     FIRST + ",abc123.f137.mp4,abc123.f140.m4a,abc123.f251.webm", "TOOL_NOT_INSTALLED"),
    ("ERROR: [youtube] abc123: HTTP Error 429: Too Many Requests", "abc123.info.json,abc123.en.vtt,abc123.webp", "RATE_LIMITED"),
    ("ERROR: [youtube] abc123: Private video. Sign in if you've been granted access", "abc123.webp", "PRIVATE"),
    # a lost connection fails even when a finished file is there
    ("ERROR: \r[download] Got error: HTTPConnectionPool(host='127.0.0.1', port=8111): Read timed out.. Giving up after 3 retries", FIRST + ",abc123.mp4", "NETWORK_LOST"),
])
def test_a_failure_in_the_middle_of_a_download_is_a_failure(worker, tmp_path, monkeypatch, stderr, written, code):
    monkeypatch.setenv("FAKE_YTDLP_STDERR", stderr)
    monkeypatch.setenv("FAKE_YTDLP_WRITE", written)
    job = worker.run("capture.download", URL, str(tmp_path / "c"), {"tool": "yt-dlp"})
    assert job["status"] == "failed", job
    assert job["error"]["code"] == code
    if code == "TOOL_NOT_INSTALLED":
        assert job["error"]["tool"] == "ffmpeg"


def test_the_picture_tools_lost_connection_is_a_lost_connection(worker, tmp_path, monkeypatch):
    # gallery-dl writes "HttpError:" before these words too; only a number after it is an answer of the site
    job = picture_job(worker, monkeypatch, tmp_path / "c",
                      "[instagram][error] HttpError:  NameResolutionError: Failed to resolve 'www.instagram.com' ([Errno -3] Temporary failure in name resolution)")
    assert job["status"] == "failed" and job["error"]["code"] == "NETWORK_LOST"


@pytest.mark.parametrize("cause,code", [
    ("'429 Too Many Requests' for 'https://scontent.cdninstagram.invalid/pic2_n.jpg?stp=dst-jpg&oh=SIG2'", "RATE_LIMITED"),
    ("('Connection aborted.', RemoteDisconnected('Remote end closed connection without response')) (5/5)", "NETWORK_LOST"),
    ("'403 Forbidden' for 'https://scontent.cdninstagram.invalid/pic2_n.jpg?stp=dst-jpg&oh=SIG2'", None),
])
def test_a_picture_that_was_slowed_down_or_cut_off_fails_the_whole_post(worker, tmp_path, monkeypatch, cause, code):
    # gallery-dl names the cause in a warning, its last line only the file; the other pictures are there. Saved in part, the
    # post would never be completed: it is asked for again as a whole. A picture that is refused for good stays missing.
    job = picture_job(worker, monkeypatch, tmp_path / "c", f"[downloader.http][warning] {cause}\n[download][error] Failed to download 2.jpg",
                      written="1.jpg,1.jpg.json,3.jpg,3.jpg.json")
    if code:
        assert (job["status"], job["error"]["code"] if job.get("error") else None) == ("failed", code)
    else:
        meta = job["result"]["meta"]
        assert (meta["partial"], meta["errorCode"], [Path(f).name for f in meta["files"]]) == (True, "EXTRACTOR_ERROR", ["1.jpg", "3.jpg"])


def test_each_picture_that_failed_has_its_own_cause():
    lost = "[downloader.http][warning] ('Connection aborted.', RemoteDisconnected('Remote end closed connection without response')) (5/5)"
    refused = "[downloader.http][warning] '403 Forbidden' for 'https://scontent.cdninstagram.invalid/pic3_n.jpg?oh=SIG3'"
    assert map_error(f"{lost}\n[download][error] Failed to download 2.jpg\n{refused}\n[download][error] Failed to download 3.jpg") == "NETWORK_LOST"
    # the words of a caption, in a file's name, are not the cause
    assert map_error(f"{refused}\n[download][error] Failed to download 2 we got 429 Too Many Requests.jpg") == "EXTRACTOR_ERROR"


def test_a_wait_that_was_over_does_not_throw_the_post_away(worker, tmp_path, monkeypatch):
    # gallery-dl waited, then the details and two pictures came; the third is refused for good
    job = picture_job(worker, monkeypatch, tmp_path / "c", "[instagram][info] Waiting for 1 minutes until 05:29:26 (429 Too Many Requests)\n"
                      "[downloader.http][warning] '404 Not Found' for 'https://scontent.cdninstagram.invalid/pic2_n.jpg?oh=SIG2'\n"
                      "[download][error] Failed to download 2.jpg", written="1.jpg,1.jpg.json,3.jpg,3.jpg.json")
    meta = job["result"]["meta"]
    assert (meta["partial"], meta["errorCode"], len(meta["files"])) == (True, "EXTRACTOR_ERROR", 2)


def test_instagrams_401_is_a_slow_down_only_with_the_browsers_sign_in(worker, tmp_path, monkeypatch):
    refused = "[instagram][error] HttpError: '401 Unauthorized' for 'https://www.instagram.com/api/v1/media/3700000000000000000/info/'"
    alone = picture_job(worker, monkeypatch, tmp_path / "c", refused)
    assert alone["error"]["code"] == "LOGIN_REQUIRED"
    signed = picture_job(worker, monkeypatch, tmp_path / "d", "[cookies][info] Extracted 1 cookies from Firefox\n" + refused, cookiesFromBrowser="firefox")
    assert signed["error"]["code"] == "RATE_LIMITED"


@pytest.mark.parametrize("stderr,code", [
    ("ERROR: [tiktok:user] market.429: Unable to extract something", "EXTRACTOR_ERROR"),
    ("[tiktok][error] https://www.tiktok.com/@market.404/video/7000000000000000002: Received unknown error code 10999 ('')", "EXTRACTOR_ERROR"),
    ("[instagram][error] Unable to download data:  OSError: [Errno 28] No space left on device: '/out/7_01 429 days at sea.jpg.part'", "DISK_FULL"),
])
def test_words_of_the_person_or_the_post_do_not_decide(stderr, code):
    assert map_error(stderr) == code


TIKTOK_POST = "https://www.tiktok.com/@fake.dancer/video/7000000000000000002"


@pytest.mark.parametrize("line,code", [
    ("Requested post not available", "NOT_FOUND_OR_REMOVED"),
    ("Login required to access this post", "LOGIN_REQUIRED"),
    ("Region locked - Try downloading with a VPN/proxy connection", "GEO_BLOCKED"),
    ("Failed to extract post (AuthorizationError: HTTP redirect to login page ('https://www.tiktok.com/login'))", "LOGIN_REQUIRED"),
    ("Received unknown error code 10999 ('')", "EXTRACTOR_ERROR"),
])
@pytest.mark.parametrize("params", [{}, {"metadataOnly": True}])
def test_a_refusal_that_ends_with_status_0_is_a_failure(worker, tmp_path, monkeypatch, line, code, params):
    job = picture_job(worker, monkeypatch, tmp_path / "c", f"[tiktok][error] {TIKTOK_POST}: {line}\n[tiktok][info] No results for {TIKTOK_POST}", exit_code=0, **params)
    assert job["status"] == "failed" and job["error"]["code"] == code


def test_status_0_with_files_or_without_an_error_line_stays_what_it_was(worker, tmp_path, monkeypatch):
    line = f"[tiktok][error] {TIKTOK_POST}: Requested post not available"
    kept = picture_job(worker, monkeypatch, tmp_path / "c", line, exit_code=0, written="1.jpg,1.jpg.json")
    assert kept["status"] == "done" and kept["result"]["meta"]["partial"] is False
    empty = picture_job(worker, monkeypatch, tmp_path / "d", "[instagram][info] No results for https://www.instagram.com/river.photos/posts/", exit_code=0)
    assert empty["status"] == "done" and empty["result"]["meta"]["files"] == []


def test_one_refused_post_does_not_make_a_list_incomplete(worker, tmp_path, monkeypatch):
    listed = picture_job(worker, monkeypatch, tmp_path / "c", f"[tiktok][error] {TIKTOK_POST}: Requested post not available",
                         exit_code=0, written="1.jpg.json", metadataOnly=True)
    meta = listed["result"]["meta"]
    assert listed["status"] == "done" and (len(meta["infoJson"]), meta["partial"], "errorCode" in meta) == (1, False, False)


def test_after_a_slow_down_a_post_that_is_not_there_is_not_believed():
    gone = f"[tiktok][error] {TIKTOK_POST}: Requested post not available"
    assert map_error(gone) == "NOT_FOUND_OR_REMOVED"
    assert map_error("[tiktok][info] Waiting for 1 minutes until 05:29:26 (429 Too Many Requests)\n" + gone) == "RATE_LIMITED"


def test_a_picture_without_an_address_makes_the_post_incomplete(worker, tmp_path, monkeypatch):
    warned = "[instagram][warning] Missing media in post DNZCmWE8gGQ"
    job = picture_job(worker, monkeypatch, tmp_path / "c", warned, exit_code=0, written="1.jpg,1.jpg.json,3.jpg,3.jpg.json")
    meta = job["result"]["meta"]
    assert meta["partial"] is True and meta["errorCode"] == "MEDIA_MISSING" and len(meta["files"]) == 2
    # details alone (a list, a refresh) are whole without the pictures
    listed = picture_job(worker, monkeypatch, tmp_path / "d", warned, exit_code=0, written="1.jpg.json", metadataOnly=True)
    assert listed["result"]["meta"]["partial"] is False


FULL = "[instagram][error] Unable to download data:  OSError: [Errno 28] No space left on device"


@pytest.mark.parametrize("params", [{}, {"metadataOnly": True}])
def test_a_full_disk_keeps_nothing_of_the_picture_tool(worker, tmp_path, monkeypatch, params):
    job = picture_job(worker, monkeypatch, tmp_path / "c", FULL, exit_code=128, written="1.jpg,1.jpg.json", **params)
    assert job["status"] == "failed" and job["error"]["code"] == "DISK_FULL"


@pytest.mark.parametrize("line", [
    "ERROR: Postprocessing: Conversion failed!",
    "[PYI-17410:ERROR] Failed to extract curl_cffi/_wrapper.abi3.so: decompression resulted in return code -1!\n[PYI-17410:ERROR] Failed to extract entry: curl_cffi/_wrapper.abi3.so.",
])
def test_a_failure_without_a_cause_is_a_full_disk_when_little_space_is_free(worker, tmp_path, monkeypatch, line):
    import collections
    usage = collections.namedtuple("usage", "total used free")
    monkeypatch.setenv("FAKE_YTDLP_STDERR", line)
    monkeypatch.setenv("FAKE_YTDLP_WRITE", "abc123.info.json,abc123.f137.mp4,abc123.f140.m4a")
    for free, code in ((60 * 1024 * 1024, "DISK_FULL"), (50 * 1024 ** 3, "EXTRACTOR_ERROR")):
        monkeypatch.setattr(download.shutil, "disk_usage", lambda p, free=free: usage(10 ** 12, 10 ** 12 - free, free))
        job = worker.run("capture.download", URL, str(tmp_path / code), {"tool": "yt-dlp"})
        assert job["status"] == "failed" and job["error"]["code"] == code


@pytest.mark.parametrize("where,free,size,code", [
    ("everywhere", 1024 ** 3, 1024 ** 3, "DISK_FULL"),  # two streams of 1 GB do not fit joined into the 1 GB that is free
    ("everywhere", 3 * 1024 ** 3, 1024 ** 3, "EXTRACTOR_ERROR"),
    ("work folder", 60 * 1024 ** 2, 1, "DISK_FULL"),
    ("output folder", 60 * 1024 ** 2, 1, "DISK_FULL"),
])
def test_little_space_is_measured_on_both_disks_and_by_the_files_to_join(worker, tmp_path, monkeypatch, where, free, size, code):
    import collections
    usage = collections.namedtuple("usage", "total used free")
    out, real = tmp_path / "c", os.path.getsize

    def disk_usage(p):
        here = "output folder" if Path(p) == out else "work folder"
        left = free if where in ("everywhere", here) else 50 * 1024 ** 3
        return usage(10 ** 12, 10 ** 12 - left, left)

    monkeypatch.setattr(download.shutil, "disk_usage", disk_usage)
    monkeypatch.setattr(download.os.path, "getsize", lambda p: size if str(p).endswith((".mp4", ".m4a")) else real(p))
    monkeypatch.setenv("FAKE_YTDLP_STDERR", "ERROR: Postprocessing: Conversion failed!")
    monkeypatch.setenv("FAKE_YTDLP_WRITE", "abc123.info.json,abc123.f137.mp4,abc123.f140.m4a")
    job = worker.run("capture.download", URL, str(out), {"tool": "yt-dlp"})
    assert job["status"] == "failed" and job["error"]["code"] == code


NOT_JOINED = "WARNING: You have requested merging of multiple formats but ffmpeg is not installed. The formats won't be merged"


@pytest.mark.parametrize("stderr,written,missing", [
    (NOT_JOINED, "abc123.info.json,abc123.f136.mp4,abc123.f140.m4a", True),
    ("WARNING: something else", "abc123.info.json,abc123.f136.mp4,abc123.f140.m4a", True),
    (NOT_JOINED, "abc123.info.json,abc123.mp4", True),
    ("WARNING: something else", "abc123.info.json,abc123.mp4,abc123.fr.vtt", False),  # French captions are no stream
])
def test_an_ffmpeg_that_cannot_start_is_a_missing_tool_never_a_silent_video(worker, tmp_path, monkeypatch, stderr, written, missing):
    monkeypatch.setenv("FAKE_YTDLP_STDERR", stderr)
    monkeypatch.setenv("FAKE_YTDLP_WRITE", written)
    monkeypatch.setenv("FAKE_YTDLP_EXIT", "0")
    job = worker.run("capture.download", URL, str(tmp_path / "c"), {"tool": "yt-dlp"})
    if missing:
        assert job["status"] == "failed" and (job["error"]["code"], job["error"]["tool"]) == ("TOOL_NOT_INSTALLED", "ffmpeg")
    else:
        assert job["status"] == "done"


@pytest.mark.parametrize("params", [{"flatList": True}, {"metadataOnly": True}])
def test_a_list_joins_nothing_and_needs_no_ffmpeg(worker, tmp_path, monkeypatch, params):
    monkeypatch.setenv("FAKE_YTDLP_STDERR", NOT_JOINED)
    monkeypatch.setenv("FAKE_YTDLP_WRITE", "abc123.info.json")
    monkeypatch.setenv("FAKE_YTDLP_EXIT", "0")
    assert worker.run("capture.download", URL, str(tmp_path / "c"), {"tool": "yt-dlp", **params})["status"] == "done"


@pytest.mark.parametrize("line,used", [
    ("[cookies][info] Extracted 1 cookies from Firefox", True),
    ("[cookies][info] Extracted 0 cookies from Firefox", False),
    ("[cookies][info] Extracted 0 cookies from Chrome (12 could not be decrypted)", False),
    ("[instagram][warning] cookies: file is not a database", False),
    ("[instagram][warning] cookies: Unable to find Firefox cookies database", False),
])
def test_a_sign_in_that_the_picture_tool_did_not_use_is_told(worker, tmp_path, monkeypatch, line, used):
    job = picture_job(worker, monkeypatch, tmp_path / "c", line, exit_code=0, written="1.jpg,1.jpg.json", cookiesFromBrowser="firefox")
    assert job["status"] == "done" and ("signInNotUsed" not in job["result"]["meta"]) is used
    refused = f"{line}\n[instagram][error] HttpError: '401 Unauthorized' for 'https://www.instagram.com/api/v1/media/3700000000000000000/info/'"
    slowed = picture_job(worker, monkeypatch, tmp_path / "d", refused, cookiesFromBrowser="firefox")
    assert slowed["error"]["code"] == ("RATE_LIMITED" if used else "LOGIN_REQUIRED")


@pytest.mark.parametrize("line,used", [
    ("WARNING: find-generic-password failed", False),
    ("WARNING: cannot decrypt v10 cookies: no key found", False),
    ("WARNING: [Instagram] CDUMkliABpa: The provided Instagram account cookies are no longer valid", False),
    ("WARNING: [youtube] The provided YouTube account cookies are no longer valid. They have likely been rotated in the browser as a security measure.", False),
    ("WARNING: [youtube] No supported JavaScript runtime could be found.", True),
])
def test_a_sign_in_that_the_video_tool_did_not_use_is_told(worker, tmp_path, monkeypatch, line, used):
    monkeypatch.setenv("FAKE_YTDLP_STDERR", line)
    monkeypatch.setenv("FAKE_YTDLP_EXIT", "0")
    monkeypatch.setenv("FAKE_YTDLP_WRITE", "abc123.info.json,abc123.mp4")
    job = worker.run("capture.download", URL, str(tmp_path / "c"), {"tool": "yt-dlp", "cookiesFromBrowser": "chrome"})
    assert job["status"] == "done" and ("signInNotUsed" not in job["result"]["meta"]) is used
    # nothing is said about a sign-in that nobody asked for
    without = worker.run("capture.download", URL, str(tmp_path / "d"), {"tool": "yt-dlp"})
    assert "signInNotUsed" not in without["result"]["meta"]


def test_a_browser_without_any_cookie_is_told_by_the_video_tool_on_its_output(worker, tmp_path, monkeypatch):
    monkeypatch.setenv("FAKE_YTDLP_STDOUT", "Extracting cookies from firefox\nExtracted 0 cookies from firefox")
    job = worker.run("capture.download", URL, str(tmp_path / "c"), {"tool": "yt-dlp", "cookiesFromBrowser": "firefox"})
    assert job["status"] == "done" and job["result"]["meta"]["signInNotUsed"] is True


def test_the_picture_tools_whole_list():
    """Byte for byte; the library's stand-in for the helper pins the same list (packages/library/src/capture/testing.test.ts)."""
    from ao_worker.download import build_gallerydl_args

    assert build_gallerydl_args("https://www.instagram.com/x/", "/out", {}) == [
        "--config-ignore", "--write-metadata", "-D", ".", "--sleep", "3-8", "-o", "user-cache=memory", "-o", "cache.file=:memory:",
        "--", "https://www.instagram.com/x/",
    ]


def test_a_list_of_the_picture_tool_says_more_and_only_its_error_lines_are_kept(worker, tmp_path, monkeypatch, caplog):
    from ao_worker.download import build_gallerydl_args

    # a profile that cannot be opened names its cause only with --verbose, which also writes pages, tokens and folders
    assert "--verbose" in build_gallerydl_args("https://x.test/p", "/out", {"metadataOnly": True})
    assert "--verbose" not in build_gallerydl_args("https://x.test/p", "/out", {})
    caplog.set_level("DEBUG", logger="ao_worker")
    user = "[instagram][error] NotFoundError: Requested user could not be found"
    said = "\n".join([
        f"[cookies][debug] Extracting cookies from {Path.home()}/.mozilla/firefox/x.default/cookies.sqlite",
        "[instagram][debug] Found 'lsd=TOKENONE' & 'fb_dtsg=TOKENTWO'",
        "[instagram][debug] Server response:",
        "<html><script>window.onerror = 'ERROR: log in to read PRIVATEWORDS'</script></html>",
        user,
        "[instagram][debug] ",
        "Traceback (most recent call last):",
        "gallery_dl.exception.NotFoundError: Requested user could not be found",
    ])
    job = picture_job(worker, monkeypatch, tmp_path / "c", said, metadataOnly=True)
    assert job["status"] == "failed"
    assert job["error"] == {"code": "EXTRACTOR_ERROR", "message": "gallery-dl failed (EXTRACTOR_ERROR)", "detail": user}
    for private in ("TOKENONE", "TOKENTWO", "PRIVATEWORDS", "cookies.sqlite"):
        assert private not in caplog.text
    # the same for a list that was cut short
    cut = picture_job(worker, monkeypatch, tmp_path / "d", said, written="1.jpg.json", metadataOnly=True)
    assert cut["result"]["meta"]["partial"] is True and cut["result"]["meta"]["errorDetail"] == user


@pytest.mark.parametrize("leftover", ["abc.temp.mp4", "abc.fhls-720p.mp4", "abc.f251-drc.webm", "abc.mp4.part", "abc.mp4.ytdl"])
def test_a_failed_join_leaves_no_finished_recording(worker, tmp_path, monkeypatch, leftover):
    monkeypatch.setenv("FAKE_YTDLP_STDERR", "ERROR: Postprocessing: Conversion failed!")
    monkeypatch.setenv("FAKE_YTDLP_WRITE", f"abc123.info.json,abc123.webp,{leftover}")
    job = worker.run("capture.download", URL, str(tmp_path / "c"), {"tool": "yt-dlp"})
    assert job["status"] == "failed", job
    assert job["error"]["code"] == "EXTRACTOR_ERROR"


def test_a_finished_mp4_then_a_429_is_still_partial(worker, tmp_path, monkeypatch):
    # a post with two videos: the second is refused
    monkeypatch.setenv("FAKE_YTDLP_STDERR", "ERROR: unable to download video data: HTTP Error 429: Too Many Requests")
    monkeypatch.setenv("FAKE_YTDLP_WRITE", "post9.info.json,part1.webp,part1.info.json,part1.mp4,part2.webp,part2.info.json")
    job = worker.run("capture.download", URL, str(tmp_path / "c"), {"tool": "yt-dlp"})
    assert job["status"] == "done" and job["result"]["meta"]["partial"] is True


def test_a_finished_media_file_keeps_a_failed_download_partial(worker, tmp_path, monkeypatch):
    monkeypatch.setenv("FAKE_YTDLP_STDERR", "ERROR: unable to download video data: HTTP Error 429: Too Many Requests")
    monkeypatch.setenv("FAKE_YTDLP_WRITE", "part1.info.json,part1.mp4,part2.info.json,part2.f137.mp4")
    job = worker.run("capture.download", URL, str(tmp_path / "c"), {"tool": "yt-dlp"})
    assert job["status"] == "done" and job["result"]["meta"]["partial"] is True
    # unjoined streams alone are not a finished file
    monkeypatch.setenv("FAKE_YTDLP_WRITE", "abc123.info.json,abc123.f137.mp4,abc123.f251.webm")
    job = worker.run("capture.download", URL, str(tmp_path / "d"), {"tool": "yt-dlp"})
    assert job["status"] == "failed" and job["error"]["code"] == "RATE_LIMITED"


LIMITED = "WARNING: [youtube] abc123: Unable to download API page: HTTP Error 429: Too Many Requests (caused by <HTTPError 429: Too Many Requests>)\n"


@pytest.mark.parametrize("params", [{"metadataOnly": True}, {}])
@pytest.mark.parametrize("stderr,code", [
    # yt-dlp tells YouTube's refusal of one video in a warning; its ERROR line has other words (seen offline, 2026.11.23)
    (LIMITED + "ERROR: [youtube] abc123: Failed to extract any player response", "RATE_LIMITED"),
    # an ERROR line that names a reason of its own keeps it
    (LIMITED + "ERROR: [youtube] abc123: Video unavailable", "NOT_FOUND_OR_REMOVED"),
    # captions and the preview picture are not the post
    ("WARNING: Unable to download video subtitles for 'en': HTTP Error 429: Too Many Requests\nERROR: Postprocessing: Conversion failed!", "EXTRACTOR_ERROR"),
    ("WARNING: Unable to download video thumbnail 0: HTTP Error 429: Too Many Requests\nERROR: Postprocessing: Conversion failed!", "EXTRACTOR_ERROR"),
])
def test_a_429_in_a_warning_is_a_slow_down_of_that_post(worker, tmp_path, monkeypatch, params, stderr, code):
    monkeypatch.setenv("FAKE_YTDLP_STDERR", stderr)
    job = worker.run("capture.download", URL, str(tmp_path / "c"), {"tool": "yt-dlp", **params})
    assert (job["status"], job["error"]["code"]) == ("failed", code)


def test_only_format_stream_names_are_unjoined():
    from ao_worker.download import _is_finished_media
    assert _is_finished_media("/o/my-video.mp4") and _is_finished_media("/o/abc.m4a")
    assert not _is_finished_media("/o/abc.f137.mp4") and not _is_finished_media("/o/abc.f251-1.webm")
    assert not _is_finished_media("/o/abc.temp.mp4") and not _is_finished_media("/o/abc.fhls-720p.mp4")
    assert not _is_finished_media("/o/abc.f251-drc.webm") and not _is_finished_media("/o/abc.mp4.ytdl")
    assert not _is_finished_media("/o/abc.webp") and not _is_finished_media("/o/abc.en.vtt")


def test_an_enumeration_keeps_its_partial_rule(worker, tmp_path, monkeypatch):
    monkeypatch.setenv("FAKE_YTDLP_MODE", "ratelimit-flat")
    job = worker.run("capture.download", URL, str(tmp_path / "c"), {"tool": "yt-dlp", "flatList": True})
    assert job["status"] == "done" and job["result"]["meta"]["partial"] is True


def test_strip_url():
    assert strip_url("https://www.instagram.com/reel/XYZ/?igsh=abc#frag") == "https://www.instagram.com/reel/XYZ/"
    assert strip_url("see https://a.test/x?token=1 and http://b.test/?q=2 now") == "see https://a.test/x and http://b.test/ now"
    assert strip_url("https://user:pw@a.test/x") == "https://a.test/x"


def test_prefers_env_then_path_and_never_downloads(worker_env, monkeypatch, tmp_path):
    from conftest import FAKE_BIN

    called = []
    monkeypatch.setattr(download, "_download_ytdlp", lambda dest: called.append(dest))
    assert download.resolve_ytdlp() == (str(FAKE_BIN / "yt-dlp"), False)
    other = tmp_path / "my-yt-dlp"
    other.write_text("#!/bin/sh\n")
    other.chmod(0o755)
    monkeypatch.setenv("AO_YTDLP_BIN", str(other))
    assert download.resolve_ytdlp() == (str(other), False)
    assert called == []


# The managed yt-dlp download (latest tag, SHA2-256SUMS, refused on mismatch) is tested against a
# local file server in test_tools.py (test_video_downloader_installs_..., test_ytdlp_not_matching_...).


def test_gallerydl_dates_are_inclusive_and_validated():
    from ao_worker.download import build_gallerydl_args, validate_params

    # Both, and the number, are asked of whole posts, not of their pictures (FR-1035); the number after the dates. The list
    # is read no further than the first post that is too old and not pinned.
    def limits(params, url="https://www.instagram.com/someone/"):
        args = build_gallerydl_args(url, "/out", params)
        return [(a, b) for a, b in zip(args, args[1:]) if a in ("--range", "--filter", "--post-range", "--post-filter")]

    dates = {"dateAfter": "20260101", "dateBefore": "20261231"}
    wanted = ("--post-filter", "(date >= datetime(2026, 1, 1) or (not pinned and abort())) and date < datetime(2027, 1, 1)")
    assert limits(dates) == [wanted]
    assert limits({**dates, "maxItems": 5}) == [wanted, ("--post-range", "1-5")]
    assert limits({"maxItems": 5}) == [("--post-range", "1-5")]
    assert limits({"dateBefore": "20261231"}) == [("--post-filter", "date < datetime(2027, 1, 1)")]
    # The date the tool gives a highlight is the time it was last watched: the app looks at dates and number itself.
    assert limits({**dates, "maxItems": 5}, "https://www.instagram.com/someone/highlights/") == []
    assert limits({"maxItems": 5}, "https://www.instagram.com/someone/highlights/") == [("--post-range", "1-5")]
    assert validate_params("https://x.test/p", {"dateBefore": "20261340"}) is not None


# ---------- R36: comments; partial enumerations ----------


def test_include_comments_is_accepted_and_validated():
    from ao_worker.download import validate_params

    assert validate_params("https://x.test/p", {"includeComments": True}) is None
    assert validate_params("https://x.test/p", {"includeComments": False}) is None
    assert validate_params("https://x.test/p", {"includeComments": "yes"}) is not None
    assert "--write-comments" in build_ytdlp_args("https://x.test/p", "/out", {"includeComments": True})
    assert "--write-comments" not in build_ytdlp_args("https://x.test/p", "/out", {})


def test_ytdlp_comments_go_to_a_separate_json_file(worker, tmp_path):
    out = tmp_path / "c"
    job = worker.run("capture.download", URL, str(out), {"tool": "yt-dlp", "includeComments": True})
    assert job["status"] == "done", job
    meta = job["result"]["meta"]
    assert [Path(f).name for f in meta["comments"]] == ["abc123.comments.json"]
    assert "abc123.comments.json" not in [Path(f).name for f in meta["files"] + meta["infoJson"]]
    comments = json.loads((out / "abc123.comments.json").read_text())
    assert comments == [{"id": "c1", "author": "someone", "text": "Nice video"}]
    info = json.loads((out / "abc123.info.json").read_text())
    assert "comments" not in info and info["comment_count"] == 1
    assert "commentsUnsupported" not in meta


def test_a_refused_page_of_comments_still_fails_the_download(worker, tmp_path, monkeypatch):
    """A whole-channel run then waits, and asks again."""
    monkeypatch.setenv("FAKE_YTDLP_MODE", "ratelimit-comments")
    job = worker.run("capture.download", URL, str(tmp_path / "c"), {"tool": "yt-dlp", "includeComments": True})
    assert job["status"] == "failed" and job["error"]["code"] == "RATE_LIMITED"


def test_ytdlp_without_comments_writes_no_comments_file(worker, tmp_path):
    job = worker.run("capture.download", URL, str(tmp_path / "c"), {"tool": "yt-dlp"})
    meta = job["result"]["meta"]
    assert meta.get("comments", []) == []
    assert not list((tmp_path / "c").glob("*.comments.json"))


# ---------- FR-840: the number of comments Instagram reports ----------


def _with_comments(worker, monkeypatch, out, extractor_key, reported, rows, **params):
    """A capture with comments from a site that reports `reported` comments (None: no number) and sends `rows` of them."""
    sent = None if rows is None else [{"id": f"c{i}", "author": f"person{i}", "text": f"comment {i}"} for i in range(rows)]
    monkeypatch.setenv("FAKE_YTDLP_COMMENTS", json.dumps({"extractor_key": extractor_key, "reported": reported, "rows": sent}))
    job = worker.run("capture.download", URL, str(out), {"tool": "yt-dlp", "includeComments": True, **params})
    assert job["status"] == "done", job
    meta = job["result"]["meta"]
    info = json.loads((out / "abc123.info.json").read_text())
    assert "comments" not in info and "ao_reported_comment_count" not in info  # the worker's own name is never handed on
    assert [json.loads(Path(f).read_text()) for f in meta["comments"]] == ([] if sent is None else [sent])
    assert [Path(f).name for f in meta["infoJson"]] == ["abc123.info.json"]
    assert {Path(f).suffix for f in meta["files"]} <= {".vtt", ".mp4", ".webp"}  # no further file
    return info


def test_only_a_capture_with_comments_sets_the_reported_count_aside():
    args = build_ytdlp_args("https://x.test/p", "/out", {"includeComments": True, "metadataOnly": True})
    at = args.index("--write-comments")
    assert args[at + 1:at + 3] == ["--parse-metadata", r"%(comment_count)s:^(?P<ao_reported_comment_count>\d+)$"]
    assert at + 2 < args.index("--")
    for params in ({}, {"metadataOnly": True}, {"flatList": True, "metadataOnly": True}):
        assert "--parse-metadata" not in build_ytdlp_args("https://x.test/p", "/out", params)


@pytest.mark.parametrize("reported,rows,params", [
    (5000, 15, {}),
    (5000, 15, {"metadataOnly": True}),
    (15, 15, {}),
    (12, 15, {}),  # fewer than were sent: Instagram's number all the same
    (5000, 0, {}),  # none came
    (0, 0, {}),
])
def test_instagrams_own_comment_count_stays_beside_the_comments(worker, tmp_path, monkeypatch, reported, rows, params):
    count = _with_comments(worker, monkeypatch, tmp_path / "c", "Instagram", reported, rows, **params)["comment_count"]
    assert count == reported and type(count) is int


def test_without_a_reported_count_the_number_fetched_stays(worker, tmp_path, monkeypatch):
    assert _with_comments(worker, monkeypatch, tmp_path / "c", "Instagram", None, 3)["comment_count"] == 3


@pytest.mark.parametrize("extractor_key", ["Youtube", "InstagramStory", None])
def test_the_count_of_every_other_site_is_left_as_ytdlp_writes_it(worker, tmp_path, monkeypatch, extractor_key):
    assert _with_comments(worker, monkeypatch, tmp_path / "c", extractor_key, 5000, 3)["comment_count"] == 3


def test_the_count_set_aside_is_taken_out_when_no_comments_came_at_all(worker, tmp_path, monkeypatch):
    """TikTok: yt-dlp has no comments step for it, so the info file has a count and no `comments`."""
    assert _with_comments(worker, monkeypatch, tmp_path / "c", "TikTok", 5000, None)["comment_count"] == 5000


def test_gallerydl_comments_are_unsupported_and_flagged(worker, tmp_path, monkeypatch):
    from conftest import FAKE_BIN

    monkeypatch.setenv("AO_GALLERYDL_BIN", str(FAKE_BIN / "gallery-dl"))
    argv_file = tmp_path / "argv.json"
    monkeypatch.setenv("FAKE_ARGV_FILE", str(argv_file))
    job = worker.run("capture.download", "https://www.instagram.com/p/XYZ/", str(tmp_path / "g"), {"tool": "gallery-dl", "includeComments": True})
    assert job["status"] == "done", job
    meta = job["result"]["meta"]
    assert meta["commentsUnsupported"] is True
    assert meta.get("comments", []) == []
    assert not any(a.startswith("-") and "comment" in a for a in json.loads(argv_file.read_text()))


def test_an_enumeration_cut_short_is_partial_not_failed(worker, tmp_path, monkeypatch):
    monkeypatch.setenv("FAKE_YTDLP_MODE", "ratelimit-flat")
    job = worker.run("capture.download", "https://www.youtube.com/@someone", str(tmp_path / "c"), {"tool": "yt-dlp", "flatList": True})
    assert job["status"] == "done", job
    meta = job["result"]["meta"]
    assert meta["partial"] is True and meta["errorCode"] == "RATE_LIMITED"
    assert [Path(f).name for f in meta["infoJson"]] == ["abc123.info.json"]
    assert meta["files"] == []


def test_details_only_without_a_details_file_has_failed(worker, tmp_path, monkeypatch):
    """FR-1028: on a full disk the thumbnail is there and the details file, written after it, is not. Nothing asked for came."""
    monkeypatch.setenv("FAKE_YTDLP_STDERR", "ERROR: Cannot write video metadata to JSON file /somewhere/abc123.info.json")
    monkeypatch.setenv("FAKE_YTDLP_WRITE", "abc123.webp")
    job = worker.run("capture.download", URL, str(tmp_path / "c"), {"tool": "yt-dlp", "metadataOnly": True})
    assert job["status"] == "failed" and job["error"]["code"] == "EXTRACTOR_ERROR"
    monkeypatch.setenv("FAKE_YTDLP_WRITE", "abc123.webp,abc123.info.json")
    job = worker.run("capture.download", URL, str(tmp_path / "d"), {"tool": "yt-dlp", "metadataOnly": True})
    assert job["status"] == "done" and job["result"]["meta"]["partial"] is True


def test_a_single_item_with_only_its_info_json_still_fails(worker, tmp_path, monkeypatch):
    # its captions, thumbnail and info JSON are there; the video is refused
    monkeypatch.setenv("FAKE_YTDLP_MODE", "ratelimit-video")
    job = worker.run("capture.download", URL, str(tmp_path / "c"), {"tool": "yt-dlp"})
    assert job["status"] == "failed"
    assert job["error"]["code"] == "RATE_LIMITED"


def test_comments_nobody_asked_for_leave_the_details_file(tmp_path):
    """FR-1007: one post, a post of two parts, a list; at every level, and a number named `comments` is a count and stays."""
    said = [{"id": "c1", "author": "invented_commenter", "text": "An invented remark"}]
    (tmp_path / "one.info.json").write_text(json.dumps({"id": "one", "comment_count": 500, "comments": said}))
    (tmp_path / "part 1.info.json").write_text(json.dumps({"id": "part 1", "comments": 7, "comment_count": 1}))
    (tmp_path / "part 2.info.json").write_text(json.dumps({"id": "part 2", "comments": said}))
    (tmp_path / "list.info.json").write_text(json.dumps({"id": "list", "comments": said, "entries": [{"id": "one", "comments": said}, None]}))
    download._take_out_comments(tmp_path, False)
    left = {p.name: json.loads(p.read_text()) for p in tmp_path.iterdir()}
    assert left == {
        "one.info.json": {"id": "one", "comment_count": 500},
        "part 1.info.json": {"id": "part 1", "comments": 7, "comment_count": 1},
        "part 2.info.json": {"id": "part 2"},
        "list.info.json": {"id": "list", "entries": [{"id": "one"}, None]},
    }


def test_comments_asked_for_move_and_nothing_stays(tmp_path):
    said = [{"id": "c1", "author": "invented_commenter", "text": "An invented remark"}]
    (tmp_path / "one.info.json").write_text(json.dumps({"id": "one", "comment_count": 500, "comments": said, "parts": [{"comments": said}]}))
    download._take_out_comments(tmp_path, True)
    left = {p.name: json.loads(p.read_text()) for p in tmp_path.iterdir()}
    assert left == {"one.info.json": {"id": "one", "comment_count": 500, "parts": [{}]}, "one.comments.json": said}


def test_the_worker_keeps_no_comments_that_nobody_asked_for(worker, tmp_path, monkeypatch):
    monkeypatch.setenv("FAKE_YTDLP_INFO", json.dumps({"comment_count": 1, "comments": [{"id": "c1", "author": "someone", "text": "Nice video"}]}))  # as for a reel: they come unasked
    out = tmp_path / "unasked"
    job = worker.run("capture.download", "https://x.test/p", str(out), {"tool": "yt-dlp"})
    assert job["status"] == "done", job
    assert job["result"]["meta"]["comments"] == []
    assert all("someone" not in p.read_text(errors="replace") for p in out.rglob("*") if p.is_file())
    assert json.loads((out / "abc123.info.json").read_text())["comment_count"] == 1
