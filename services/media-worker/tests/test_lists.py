"""Lists of posts (`flatList`, FR-1006): asked for with their posts, cleaned here, and what an early end means. The stand-in does what
the real tool does; test_real_ytdlp.py holds it to that."""
import json
from pathlib import Path

import pytest

from ao_worker import download
from ao_worker.download import build_ytdlp_args

LIST = "https://www.youtube.com/@invented/videos"
PRIVATE = ("SECRET", "http_headers", "Referer", "original_url", "requested_entries", "filepath", "__x_forwarded_for_ip", "null")


def _list(worker, out, **params):
    return worker.run("capture.download", LIST, str(out), {"tool": "yt-dlp", "flatList": True, "metadataOnly": True, **params})


def _read(job):
    """The one info JSON of a list the worker handed on, and its text."""
    assert job["status"] == "done", job
    [file] = job["result"]["meta"]["infoJson"]
    text = Path(file).read_text(encoding="utf-8")
    return json.loads(text), text


def test_only_a_list_is_asked_for_uncleaned():
    args = build_ytdlp_args(LIST, "/out", {"flatList": True, "metadataOnly": True})
    assert "--flat-playlist" in args and "--no-clean-info-json" in args and args.index("--no-clean-info-json") < args.index("--")
    assert args[args.index("--extractor-args") + 1] == "youtubetab:approximate_date"
    for params in ({}, {"metadataOnly": True}, {"includeComments": True}):
        others = build_ytdlp_args(LIST, "/out", params)
        assert "--no-clean-info-json" not in others and "youtubetab:approximate_date" not in others


def test_a_list_keeps_its_posts_and_nothing_private(worker, tmp_path):
    job = _list(worker, tmp_path / "c")
    info, text = _read(job)
    assert [(e["id"], e["title"], e["duration"]) for e in info["entries"]] == [("post2", "Post 2", 42.0), ("post1", "Post 1", 42.0)]
    assert job["result"]["meta"]["partial"] is False
    for word in (*PRIVATE, str(tmp_path)):
        assert word not in text, word


def test_a_list_inside_a_list_is_cleaned_too(worker, tmp_path, monkeypatch):
    """The bare address of a channel: its tabs, each with its posts."""
    inner = {"_type": "playlist", "id": "tab", "original_url": "SECRET", "requested_entries": [1], "entries": [{"id": "post1", "http_headers": {"Cookie": "SECRET"}, "__x": 1}]}
    monkeypatch.setenv("FAKE_YTDLP_INFO", json.dumps({"entries": [inner]}))
    info, text = _read(_list(worker, tmp_path / "c"))
    assert info["entries"] == [{"_type": "playlist", "id": "tab", "entries": [{"id": "post1"}]}]
    assert "SECRET" not in text


def test_cookies_and_comments_of_a_post_in_a_list_are_not_handed_on(worker, tmp_path, monkeypatch):
    post = {"id": "post1", "cookies": "SECRET", "comment_count": 1, "comments": [{"id": "c1", "author": "invented_commenter", "text": "An invented remark"}]}
    monkeypatch.setenv("FAKE_YTDLP_INFO", json.dumps({"entries": [post]}))
    job = _list(worker, tmp_path / "c")
    info, text = _read(job)
    assert info["entries"] == [{"id": "post1", "comment_count": 1}]
    assert "SECRET" not in text and "invented_commenter" not in text
    assert job["result"]["meta"]["comments"] == []


def test_a_list_that_breaks_off_keeps_the_posts_it_has(worker, tmp_path, monkeypatch):
    monkeypatch.setenv("FAKE_YTDLP_MODE", "ratelimit-flat")
    job = _list(worker, tmp_path / "c")
    info, _ = _read(job)
    assert [e and e["id"] for e in info["entries"]] == ["post2", "post1", None]
    assert (job["result"]["meta"]["partial"], job["result"]["meta"]["errorCode"]) == (True, "RATE_LIMITED")


def test_a_list_that_breaks_off_before_its_first_post_fails_with_its_reason(worker, tmp_path, monkeypatch):
    monkeypatch.setenv("FAKE_YTDLP_MODE", "ratelimit-flat")
    monkeypatch.setenv("FAKE_YTDLP_INFO", json.dumps({"entries": [None]}))
    job = _list(worker, tmp_path / "c")
    assert (job["status"], job["error"]["code"]) == ("failed", "RATE_LIMITED")


@pytest.mark.parametrize("warning,partial", [
    ("[youtube:tab] Incomplete data received. Giving up after 3 retries", True),
    ("[youtube:tab] Unsupported lockup view model content type: LOCKUP_CONTENT_TYPE_INVENTED", True),
    ("[youtube:tab] Incomplete data received. Retrying (1/3)...", False),
    ("[youtube] No supported JavaScript runtime could be found.", False),
])
def test_a_list_the_tool_calls_whole_but_warns_about_is_not_whole(worker, tmp_path, monkeypatch, warning, partial):
    monkeypatch.setenv("FAKE_YTDLP_WARNING", warning)
    job = _list(worker, tmp_path / "c")
    info, _ = _read(job)
    assert len(info["entries"]) == 2
    assert (job["result"]["meta"]["partial"], job["result"]["meta"].get("errorCode")) == ((True, "EXTRACTOR_ERROR") if partial else (False, None))


def test_a_list_whose_file_holds_no_list_fails(worker, tmp_path, monkeypatch):
    """What a later tool that names or hides the posts otherwise would give: never "a channel without posts"."""
    monkeypatch.setenv("FAKE_YTDLP_INFO", json.dumps({"entries": None}))
    job = _list(worker, tmp_path / "c")
    assert (job["status"], job["error"]["code"]) == ("failed", "EXTRACTOR_ERROR")


def test_a_channel_without_posts_is_an_empty_list(worker, tmp_path, monkeypatch):
    monkeypatch.setenv("FAKE_YTDLP_INFO", json.dumps({"entries": []}))
    job = _list(worker, tmp_path / "c")
    assert _read(job)[0]["entries"] == [] and job["result"]["meta"]["partial"] is False


def test_a_list_that_cannot_be_cleaned_is_not_handed_on(worker, tmp_path, monkeypatch):
    def full(_path, _value):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(download, "_rewrite_json", full)
    job = _list(worker, tmp_path / "c")
    assert job["status"] == "failed" and "result" not in job
