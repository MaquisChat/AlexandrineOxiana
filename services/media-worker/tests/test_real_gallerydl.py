"""The real gallery-dl through the worker, offline (FR-1129): its own program from the pinned wheel, with made-up answers in place
of TikTok and Instagram (fixtures/gallerydl-offline.py). It holds the worker, and the library's stand-in, to what the tool really
does: with a picture post of TikTok, and with Instagram's posts, lists, reels, highlights, stories and sign-in."""
import calendar
import collections
import hashlib
import json
import os
import re
import shlex
import sqlite3
import sys
import time
from pathlib import Path

import pytest
from conftest import DOWNLOADED, HERE, need_download

from ao_worker import download, unpack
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


# ---------- Instagram ----------
# Every case runs twice through the worker's job: with the real tool, whose answers come from the made-up world, and with the
# stand-in the library's tests use, which is told the same in its own way (its mode, and the same people and posts as a profile
# file). What the worker makes of both must be the same.
PAINTER, FRIEND, HERMIT = "invented.painter", "invented.friend", "invented.hermit"
IG = "https://www.instagram.com"
CAROUSEL = "CfAkEcArO01"  # the shortcode of the stand-in's own post (fixtures/capture/instagram-carousel.json): three pictures
SINGLE, FILM = "DAmadeUp001", "DAmadeUpF01"
LISTED = [f"DAmadeUpL{n:02}" for n in range(14)]  # the first is pinned and old, the others go back day by day from 28 November
HIGHLIGHT = {"id": "18000000000000001", "title": "Made-up walks", "items": [{"id": "3500000000000000001", "date": "2026-10-01", "for": "besties"}, {"id": "3500000000000000002", "date": "2026-10-02", "for": "besties"}]}
STORIES = [{"id": "3100000000000000001", "date": "2026-12-01"}, {"id": "3100000000000000002", "date": "2026-12-02"}]
LIST = {"flatList": True, "metadataOnly": True}  # as the library asks for a list (profile-capture.ts, `submit` in its listing)
INFO = r"GET \S+/api/v1/media/\d+/info/"
SECOND_PAGE = r"PolarisProfilePostsTabContentQuery_connection after=12"
PAGE = rf"GET {IG}/{re.escape(PAINTER)}/$"


def instagram_world(**changes):
    posts = {
        SINGLE: {"owner": PAINTER, "date": "2026-11-20", "caption": "One made-up picture #made", "media": ["picture"], "place": "Invented Hall", "tagged": [FRIEND], "coauthors": [FRIEND]},
        CAROUSEL: {"owner": PAINTER, "date": "2026-11-21", "caption": "Three made-up pictures #made #also #made", "media": ["picture"] * 3, "place": "Invented Hall", "tagged": [FRIEND], "coauthors": [FRIEND]},
        FILM: {"owner": PAINTER, "date": "2026-11-22", "caption": "A made-up film", "media": ["film"]},
        **{code: {"owner": PAINTER, "date": f"2026-11-{28 - n:02}", "caption": f"Made-up post {n}", "media": ["picture"] * (2 if n == 4 else 1)} for n, code in enumerate(LISTED)},
    }
    posts[LISTED[0]].update(pinned=True, date="2026-01-05")
    return {
        "users": {PAINTER: {"id": "9100000001", "full_name": "Invented Painter"}, FRIEND: {"id": "9100000002", "full_name": "Invented Friend"},
                  HERMIT: {"id": "9100000003", "full_name": "Invented Hermit", "private": True}},
        "posts": posts, "feed": {PAINTER: LISTED, HERMIT: []}, "reels": {PAINTER: [FILM]}, "highlights": {PAINTER: [HIGHLIGHT]}, "stories": {PAINTER: STORIES},
        "share": {"BAmadeUpLink": CAROUSEL}, **changes,
    }


def profile_file(world, name, **more):
    """The same person and posts, as the stand-in is told them (FAKE_PROFILE_FILE)."""
    def item(code, listing):
        post = world["posts"][code]
        at = calendar.timegm(time.strptime(f"{post['date']} 12", "%Y-%m-%d %H"))
        return {"id": code, "caption": post["caption"], "timestamp": at, "count": len(post["media"]), "pinned": bool(post.get("pinned")), "listing": listing,
                **({"place": post["place"]} if "place" in post else {})}

    items = [item(code, listing) for listing in ("posts", "reels") for code in world[{"posts": "feed"}.get(listing, listing)].get(name, [])]
    highlights = [{"id": h["id"], "title": h["title"], "pictures": [{"id": i["id"], "timestamp": 1790000000 + n} for n, i in enumerate(h["items"])]} for h in world["highlights"].get(name, [])]
    return {"platform": "instagram", "handle": name, "displayName": world["users"][name]["full_name"], "bio": "", "followers": 1, "following": 1,
            "private": bool(world["users"][name].get("private")), "items": items, "highlights": highlights, **more}


def firefox(folder, *names):
    """A made-up cookie store of Firefox where the tool looks for one on Linux, with these cookies of Instagram."""
    profile = folder / "mozilla" / "firefox" / "made-up.default"
    profile.mkdir(parents=True)
    with sqlite3.connect(profile / "cookies.sqlite") as db:
        db.execute("CREATE TABLE moz_cookies (name TEXT, value TEXT, host TEXT, path TEXT, isSecure INTEGER, expiry INTEGER, originAttributes TEXT)")
        db.executemany("INSERT INTO moz_cookies VALUES (?, 'made-up', '.instagram.com', '/', 1, 2147483647, '')", [(n,) for n in names])
    db.close()


_READ_LINE_RE = re.compile(r"\[[^\]\s]+\]\[(?:error|warning)\] |\[[^\]\s]+\]\[info\] .*429 Too Many Requests|gallery_dl\.exception\.\w+: |(?:\[cookies\]\[info\] )?Extracted \d+ cookies from ")


def read_lines(said):
    """The lines download.py looks at (errors, warnings, the waits of a slow-down, the cause at the end of a trace, the cookies
    that were read), without what is invented: numbers, addresses' ends, names of files and posts."""
    out = []
    for line in said.splitlines():
        if _READ_LINE_RE.match(line):
            line = re.sub(r"Extracted (\d+) cookies from .*", lambda m: f"Extracted {'no' if m[1] == '0' else 'some'} cookies", download.strip_url(line))
            line = re.sub(r"(Failed to download|Missing media in post) \S+", r"\1 NAME", line)
            out.append(re.sub(r"\d+", "N", line))
    return out


class Ran:
    def __init__(self, job, said, exit_code, asked, args):
        self.job, self.said, self.exit, self.asked, self.args = job, said, exit_code, asked, args  # `args`: what the worker started the tool with
        meta = job["result"]["meta"] if job["status"] == "done" else {}
        self.details = [json.loads(Path(f).read_text(encoding="utf-8")) for f in meta.get("infoJson", [])]
        self.files = collections.Counter(Path(f).suffix for f in meta.get("files", []))
        error = job.get("error") or {}
        # What the worker makes of the run.
        self.outcome = {
            "status": job["status"], "exit": exit_code, "code": error.get("code"), "reason": error.get("platformReason"),
            "partial": meta.get("partial"), "errorCode": meta.get("errorCode"), "signInNotUsed": meta.get("signInNotUsed", False),
            "files": dict(self.files), "details": len(self.details), "posts": len({d.get("post_shortcode") for d in self.details}),
            "kinds": sorted({(d.get("subcategory"), d.get("type")) for d in self.details}), "lines": read_lines(said),
        }
        self.keys = set().union(*map(set, self.details)) if self.details else set()


@pytest.fixture
def ig(tool, worker, tmp_path, monkeypatch):
    """Runs one case through the worker's job, with the real tool or with the stand-in. Every run has a home, a settings folder
    and a cache folder of its own, so that no sign-in of the person at this computer is ever read (the tool looks for Firefox's
    store under XDG_CONFIG_HOME first)."""
    for name in ("HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME"):
        (tmp_path / name).mkdir()
        monkeypatch.setenv(name, str(tmp_path / name))

    def keeping(program, n):
        """`program`, and what it was started with, what it wrote as errors and how it ended are kept beside the job."""
        script, said = tmp_path / f"keeping{n}", tmp_path / f"said{n}"
        script.write_text(f'#!/bin/sh\ncase " $* " in *" --version "*) exec {shlex.quote(str(program))} "$@";; esac\n'
                          f'printf "%s\\n" "$@" >{shlex.quote(str(said))}.args\n'
                          f'{shlex.quote(str(program))} "$@" 2>{shlex.quote(str(said))}\nend=$?\ncat {shlex.quote(str(said))} >&2\necho $end >{shlex.quote(str(said))}.end\nexit $end\n')
        script.chmod(0o755)
        return script, said

    def run(url, stand_in=None, person=PAINTER, profile=None, no_sign_in=False, browser=None, repeats=False, **changes):
        """`changes`: of the world, and the job's `params`. `stand_in`: its mode, in place of the real tool; `profile`: what its
        profile file says besides; `no_sign_in`: its browser holds none. `repeats`: the tool may ask for the same thing again."""
        params = {k: changes.pop(k) for k in list(changes) if k in ("flatList", "metadataOnly", "maxItems", "dateAfter", "dateBefore")}
        run.times += 1
        record = tmp_path / f"asked{run.times}"
        world = instagram_world(**changes)
        (tmp_path / "world.json").write_text(json.dumps({"instagram": world, "record": str(record)}))
        program, said = keeping(tool if stand_in is None else STAND_IN, run.times)
        monkeypatch.setenv("AO_GALLERYDL_BIN", str(program))
        monkeypatch.setenv("FAKE_TOOL_MODE", stand_in or "ok")
        (tmp_path / "profile.json").write_text(json.dumps(profile_file(world, person, **(profile or {}))))
        monkeypatch.setenv("FAKE_PROFILE_FILE", str(tmp_path / "profile.json"))
        monkeypatch.setenv("FAKE_NO_SIGN_IN", "1") if no_sign_in else monkeypatch.delenv("FAKE_NO_SIGN_IN", raising=False)
        job = worker.run("capture.download", url, str(tmp_path / f"job{run.times}"), {"tool": "gallery-dl", **params, **({"cookiesFromBrowser": browser} if browser else {})})
        asked = [json.loads(line) for line in record.read_text().splitlines()] if record.exists() else []
        if stand_in is None:
            assert [a for a in asked if a["status"] == "unanswered"] == []  # the world answers everything the tool asks
            again = [a for a, n in collections.Counter(json.dumps(a, sort_keys=True) for a in asked).items() if n > 1]
            assert repeats or again == []
        return Ran(job, said.read_text(encoding="utf-8"), int(Path(f"{said}.end").read_text()), asked, Path(f"{said}.args").read_text(encoding="utf-8").splitlines())

    run.times, run.home = 0, tmp_path
    return run


def same(real, stand_in):
    """The worker makes the same of the stand-in's run, and the stand-in writes no detail that the real tool does not."""
    assert stand_in.outcome == real.outcome
    assert sorted(stand_in.keys - real.keys) == []


def tags_as_the_tool_writes_them(ran):
    """The tool's own rule (extractor/instagram.py): every "#word" of the text, each once, sorted. More than one, so that the order shows."""
    for d in ran.details:
        assert d["tags"] == sorted(set(re.findall(r"#\w+", d["description"]))) and len(d["tags"]) > 1, d["tags"]


def fetched(ran):
    """The files the tool asked Instagram's file hosts for."""
    return [a["url"] for a in ran.asked if "scontent" in a["url"]]


def test_one_picture_of_instagram_comes_with_the_details_the_library_reads(ig):
    real = ig(f"{IG}/p/{SINGLE}/")
    assert real.job["status"] == "done", real.job
    meta = real.job["result"]["meta"]
    assert (meta["partial"], meta["toolVersion"], "errorCode" in meta, real.exit) == (False, VERSION, False, 0)
    [d], [file] = real.details, meta["files"]
    assert (dict(real.files), meta["infoJson"]) == ({".jpg": 1}, [f"{file}.json"]) and Path(file).read_bytes().startswith(b"\xff\xd8\xff\xe0made-up")
    assert (d["category"], d["subcategory"], d["type"], d["post_shortcode"], d["shortcode"], d["post_url"]) == ("instagram", "post", "post", SINGLE, SINGLE, f"{IG}/p/{SINGLE}/")
    assert (d["post_id"], d["media_id"], d["num"], d["count"]) == ("3469576937568423221", "3469576937568423221", 1, 1)  # the number the tool makes of the letters
    assert (d["date"], d["post_date"], d["owner_id"], d["username"], d["fullname"]) == ("2026-11-20 12:00:00", "2026-11-20 12:00:00", "9100000001", PAINTER, "Invented Painter")
    assert (d["description"], d["tags"], d["location_name"], d["location_slug"]) == ("One made-up picture #made", ["#made"], "Invented Hall", "invented-hall")
    friend = {"id": "9100000002", "username": FRIEND, "full_name": "Invented Friend"}
    assert (d["tagged_users"], d["coauthors"], d["pinned"], d["video_url"]) == ([friend], [friend], [], None)
    assert real.args[real.args.index("--sleep") + 1] == "3-8"  # a wait before every file; a list has none (below)
    assert [(a["method"], a["url"].split("?")[0], a["signedIn"]) for a in real.asked] == [
        ("GET", f"{IG}/api/v1/media/3469576937568423221/info/", False), ("GET", "https://scontent.cdninstagram.invalid/pic3469576937568423221_n.jpg", False)]
    same(real, ig(f"{IG}/p/{SINGLE}/", stand_in="ok", feed={PAINTER: [SINGLE]}))


def test_the_stand_in_s_own_post_has_no_detail_that_the_real_tool_does_not_write(ig):
    """A post of three pictures: the stand-in's details are the fixture capture/instagram-carousel.json and a few of its own."""
    fixture = json.loads((STAND_IN.parents[1] / "capture" / "instagram-carousel.json").read_text(encoding="utf-8"))
    real, mine = ig(f"{IG}/p/{CAROUSEL}/"), ig(f"{IG}/p/{CAROUSEL}/", stand_in="ok")
    assert (real.outcome["files"], real.outcome["details"], sorted(d["num"] for d in real.details)) == ({".jpg": 3}, 3, [1, 2, 3])
    assert {(d["sidecar_shortcode"], d["post_shortcode"], d["count"]) for d in real.details} == {(CAROUSEL, CAROUSEL, 3)}
    same(real, mine)
    assert set(fixture) <= mine.keys
    tags_as_the_tool_writes_them(real)
    assert [d["tags"] for d in real.details] == [["#also", "#made"]] * 3  # "#made #also #made" in the text
    tags_as_the_tool_writes_them(mine)  # nothing else holds the fixture's tags to the tool's form


def test_a_picture_without_an_address_makes_the_post_partial_with_its_own_code(ig):
    world = instagram_world()
    world["posts"][CAROUSEL]["media"] = ["picture", "none", "picture"]
    real = ig(f"{IG}/p/{CAROUSEL}/", posts=world["posts"])
    assert (real.job["status"], real.exit, real.outcome["files"]) == ("done", 0, {".jpg": 2}), real.job
    assert (real.outcome["partial"], real.outcome["errorCode"], real.outcome["lines"]) == (True, "MEDIA_MISSING", ["[instagram][warning] Missing media in post NAME"])
    assert sorted(d["num"] for d in real.details) == [1, 3] and len(fetched(real)) == 2
    same(real, ig(f"{IG}/p/{CAROUSEL}/", stand_in="missingmedia"))


@pytest.mark.parametrize("how, mode, end", [
    ({"status": 403}, "partialrefused", ("done", None, True, "EXTRACTOR_ERROR")),  # the two others are kept
    ({"status": 429}, "partial", ("failed", "RATE_LIMITED", None, None)),  # the whole post is to be asked for again (FR-1029)
    ({"lost": "cut"}, "partialnetwork", ("failed", "NETWORK_LOST", None, None)),
])
def test_one_picture_of_three_that_does_not_come(ig, how, mode, end):
    """The tool warns with the cause, says which file failed, goes on with the next picture and ends with 4."""
    second = r"pic\d+5_n\.jpg"  # the number of the post ends in 3, those of its pictures in 4, 5 and 6
    real = ig(f"{IG}/p/{CAROUSEL}/", rules=[{"match": second, **how}], repeats="lost" in how)
    out = real.outcome
    assert (out["status"], out["code"], out["partial"], out["errorCode"]) == end and out["exit"] == 4, real.job
    assert out["lines"][-1] == "[download][error] Failed to download NAME" and out["lines"][0].startswith("[downloader.http][warning] ")
    assert len(fetched(real)) == (7 if "lost" in how else 3)  # a lost connection is tried five times
    if end[0] == "done":
        assert (out["files"], sorted(d["num"] for d in real.details)) == ({".jpg": 2}, [1, 3])  # nothing is written of the refused one
    same(real, ig(f"{IG}/p/{CAROUSEL}/", stand_in=mode))


def test_a_post_that_is_gone_is_told_as_gone(ig):
    gone = ig(f"{IG}/p/DAmadeUpGone/")  # nothing in the world: 404
    assert (gone.outcome["status"], gone.outcome["code"], gone.exit, gone.outcome["lines"]) == (
        "failed", "NOT_FOUND_OR_REMOVED", 4, ["[instagram][error] HttpError: 'N Not Found' for 'https://www.instagram.com/api/vN/media/N/info/'"]), gone.job
    same(gone, ig(f"{IG}/p/DAmadeUpGone/", stand_in="notfound"))
    refused = ig(f"{IG}/p/{SINGLE}/", rules=[{"match": INFO, "status": 400}])  # Instagram's other answer for a post that is gone
    assert (refused.outcome["status"], refused.outcome["code"], refused.exit) == ("failed", "NOT_FOUND_OR_REMOVED", 4), refused.job
    assert refused.outcome["lines"] == ["[instagram][error] HttpError: 'N Bad Request' for 'https://www.instagram.com/api/vN/media/N/info/'"]


def test_a_post_that_wants_a_sign_in_is_refused_with_that_reason(ig):
    real = ig(f"{IG}/p/{SINGLE}/", needsSignIn=["post"])
    assert (real.outcome["status"], real.outcome["code"], real.exit, real.outcome["files"], real.outcome["details"]) == ("failed", "LOGIN_REQUIRED", 4, {}, 0), real.job
    assert real.outcome["lines"] == ["[instagram][error] HTTP redirect to login page (https://www.instagram.com/accounts/login/)"]
    assert [a["status"] for a in real.asked] == [302, 200]  # the tool follows the redirect and knows the sign-in page by its address
    same(real, ig(f"{IG}/p/{SINGLE}/", stand_in="login"))
    unknown = ig(f"{IG}/p/{SINGLE}/", rules=[{"match": INFO, "status": 401}])
    assert (unknown.outcome["status"], unknown.outcome["code"], unknown.exit) == ("failed", "LOGIN_REQUIRED", 4), unknown.job


def test_a_slow_down_at_a_post_is_waited_for_four_times_without_waiting(ig):
    started = time.monotonic()
    real = ig(f"{IG}/p/{SINGLE}/", rules=[{"match": INFO, "status": 429}], repeats=True)
    assert time.monotonic() - started < 30  # the tool's four minutes are not slept
    assert (real.outcome["status"], real.outcome["code"], real.exit, len(real.asked)) == ("failed", "RATE_LIMITED", 4, 5), real.job
    assert real.outcome["lines"] == ["[instagram][info] Waiting for N minutes until N:N:N (N Too Many Requests)"] * 4 + [
        "[instagram][error] HttpError: 'N Too Many Requests' for 'https://www.instagram.com/api/vN/media/N/info/'"]
    same(real, ig(f"{IG}/p/{SINGLE}/", stand_in="ratelimit", feed={PAINTER: [SINGLE]}, profile={"rateLimitAfter": 0}))


def test_a_slow_down_that_ends_lets_the_post_through(ig):
    """Instagram says 429 once: the tool waits (not slept here), asks again, and the post is saved whole."""
    real = ig(f"{IG}/p/{SINGLE}/", rules=[{"match": INFO, "status": 429, "times": 1}], repeats=True)
    out = real.outcome
    assert (out["status"], real.exit, out["partial"], out["errorCode"], out["files"], out["details"]) == ("done", 0, False, None, {".jpg": 1}, 1), real.job
    assert out["lines"] == ["[instagram][info] Waiting for N minutes until N:N:N (N Too Many Requests)"]
    assert [a["status"] for a in real.asked] == [429, 200, 200]


def test_a_share_link_leads_to_its_post(ig):
    real = ig(f"{IG}/share/p/BAmadeUpLink/")
    assert (real.outcome["status"], real.outcome["files"], {d["post_shortcode"] for d in real.details}) == ("done", {".jpg": 3}, {CAROUSEL}), real.job
    assert [(a["method"], a["status"]) for a in real.asked][:2] == [("HEAD", 302), ("GET", 200)]


linux_only = pytest.mark.skipif(sys.platform != "linux", reason="the made-up store of Firefox is built where the tool looks for it on Linux")


@linux_only
def test_a_sign_in_of_the_browser_is_sent_and_only_to_instagram(ig):
    firefox(ig.home / "XDG_CONFIG_HOME", "sessionid", "mid")
    real = ig(f"{IG}/p/{SINGLE}/", needsSignIn=["post"], browser="firefox")
    assert (real.outcome["status"], real.outcome["signInNotUsed"], real.outcome["files"]) == ("done", False, {".jpg": 1}), real.job
    assert real.outcome["lines"] == ["[cookies][info] Extracted some cookies"]
    assert [(a["url"].split("/")[2], a["signedIn"]) for a in real.asked] == [("www.instagram.com", True), ("scontent.cdninstagram.invalid", False)]
    same(real, ig(f"{IG}/p/{SINGLE}/", stand_in="ok", browser="firefox", feed={PAINTER: [SINGLE]}))


@linux_only
@pytest.mark.parametrize("store, not_used, line", [
    ((), True, "[cookies][info] Extracted no cookies"),
    (None, True, "[instagram][warning] cookies: Unable to find Firefox cookies database"),
    # Signed out, with other cookies of the site left: neither the tool nor the worker can tell (download.py says so).
    (("mid",), False, "[cookies][info] Extracted some cookies"),
])
def test_a_browser_without_a_sign_in_is_not_called_signed_in(ig, store, not_used, line):
    """The post needs no sign-in and is saved; the record must not say "signed in"."""
    if store is not None:
        firefox(ig.home / "XDG_CONFIG_HOME", *store)
    real = ig(f"{IG}/p/{SINGLE}/", browser="firefox")
    assert (real.outcome["status"], real.outcome["signInNotUsed"], real.outcome["lines"]) == ("done", not_used, [line]), real.job
    assert not any(a["signedIn"] for a in real.asked)
    if store == ():
        same(real, ig(f"{IG}/p/{SINGLE}/", stand_in="ok", no_sign_in=True, browser="firefox", feed={PAINTER: [SINGLE]}))


@linux_only
def test_a_post_that_wants_a_sign_in_is_refused_when_the_browser_holds_none(ig):
    firefox(ig.home / "XDG_CONFIG_HOME")
    real = ig(f"{IG}/p/{SINGLE}/", needsSignIn=["post"], browser="firefox")
    assert (real.outcome["status"], real.outcome["code"], real.exit) == ("failed", "LOGIN_REQUIRED", 4), real.job
    assert real.outcome["lines"] == ["[cookies][info] Extracted no cookies", "[instagram][error] HTTP redirect to login page (https://www.instagram.com/accounts/login/)"]
    same(real, ig(f"{IG}/p/{SINGLE}/", stand_in="login", no_sign_in=True, browser="firefox"))


def codes(ran):
    """The posts whose details were written."""
    return sorted({d["post_shortcode"] for d in ran.details})


def test_a_profile_s_list_is_read_page_by_page_and_no_file_is_fetched(ig):
    real = ig(f"{IG}/{PAINTER}/", **LIST)
    out = real.outcome
    assert (out["status"], real.exit, out["partial"], out["files"], out["details"], out["posts"], out["lines"]) == ("done", 0, False, {}, 15, 14, []), real.job
    assert codes(real) == sorted(LISTED) and fetched(real) == []
    assert "--sleep" not in real.args and "--no-download" in real.args  # no file is fetched, so no wait is asked for before one
    assert [(a["query"], a["after"]) for a in real.asked if a["query"] and "PostsTab" in a["query"]] == [
        ("PolarisProfilePostsTabContentQuery_connection", None), ("PolarisProfilePostsTabContentQuery_connection", "12")]
    assert not any("/info/" in a["url"] for a in real.asked)  # the list itself carries each post's details
    pinned = {d["post_shortcode"]: d["pinned"] for d in real.details}
    assert [code for code in pinned if pinned[code]] == [LISTED[0]] and pinned[LISTED[0]] == ["9100000001"]
    assert {(d["subcategory"], d["user"]["username"]) for d in real.details} == {("posts", PAINTER)}
    same(real, ig(f"{IG}/{PAINTER}/", stand_in="ok", **LIST))


@pytest.mark.parametrize("limits, listed, pages", [
    ({"maxItems": 3}, LISTED[:3], 1),
    # The pinned post is older and left out; the reading ends at the first other post that is too old.
    ({"dateAfter": "20261125"}, LISTED[1:4], 1),
    ({"dateBefore": "20261117"}, [LISTED[0], *LISTED[11:]], 2),
    ({"dateAfter": "20261120", "dateBefore": "20261124", "maxItems": 2}, LISTED[4:6], 1),
])
def test_a_list_is_cut_by_number_and_by_dates_of_whole_posts(ig, limits, listed, pages):
    real = ig(f"{IG}/{PAINTER}/", **LIST, **limits)
    assert (real.outcome["status"], real.exit, codes(real)) == ("done", 0, sorted(listed)), real.job
    assert len([a for a in real.asked if a["query"] and "PostsTab" in a["query"]]) == pages
    same(real, ig(f"{IG}/{PAINTER}/", stand_in="ok", **LIST, **limits))


def test_a_private_profile_gives_an_empty_list_and_a_warning(ig):
    real = ig(f"{IG}/{HERMIT}/", person=HERMIT, **LIST)
    assert (real.outcome["status"], real.exit, real.outcome["details"], real.outcome["lines"]) == ("done", 0, 0, [f"[instagram][warning] {HERMIT}'s posts are private"]), real.job
    same(real, ig(f"{IG}/{HERMIT}/", stand_in="ok", person=HERMIT, **LIST))


def test_a_profile_that_does_not_exist(ig):
    """Whether Instagram answers 404 or a page without the person is not known here: both are run."""
    page = ig(f"{IG}/invented.nobody/", **LIST)
    assert (page.outcome["status"], page.outcome["code"], page.exit) == ("failed", "EXTRACTOR_ERROR", 4), page.job
    assert page.outcome["lines"] == ["[instagram][error] NotFoundError: Requested user could not be found", "gallery_dl.exception.NotFoundError: Requested user could not be found"]
    refused = ig(f"{IG}/invented.nobody/", rules=[{"match": rf"GET {IG}/invented\.nobody/$", "status": 404}], **LIST)
    assert (refused.outcome["status"], refused.outcome["code"], refused.exit) == ("failed", "EXTRACTOR_ERROR", 5), refused.job


@pytest.mark.parametrize("rule, mode, end, kept", [
    ({"match": SECOND_PAGE, "status": 429}, "enumpartial", ("done", None, True, "RATE_LIMITED", 4), 12),
    ({"match": SECOND_PAGE, "lost": "name"}, None, ("done", None, True, "NETWORK_LOST", 4), 12),
    ({"match": PAGE, "status": 429}, "pageratelimit", ("failed", "RATE_LIMITED", None, None, 5), 0),
    ({"match": PAGE, "lost": "name"}, "pagenetwork", ("failed", "NETWORK_LOST", None, None, 5), 0),
    ({"match": "PolarisProfilePostsTabContentQuery_connection after=0", "status": 302}, "login", ("failed", "LOGIN_REQUIRED", None, None, 4), 0),
])
def test_a_list_that_is_cut_off_keeps_what_was_listed_and_names_the_cause(ig, rule, mode, end, kept):
    real = ig(f"{IG}/{PAINTER}/", rules=[rule], repeats=True, **LIST)
    out = real.outcome
    assert (out["status"], out["code"], out["partial"], out["errorCode"], out["exit"]) == end, real.job
    assert out["posts"] == kept and (kept == 0 or codes(real) == sorted(LISTED[:12]))
    if mode:
        same(real, ig(f"{IG}/{PAINTER}/", stand_in=mode, profile={"cutAfter": 12}, **LIST))


def test_reels_are_listed_with_one_question_for_each(ig):
    real = ig(f"{IG}/{PAINTER}/reels/", **LIST)
    assert (real.outcome["status"], real.exit, real.outcome["files"], real.outcome["kinds"]) == ("done", 0, {}, [("reels", "reel")]), real.job
    [d] = real.details
    assert (d["post_shortcode"], d["post_url"], d["video_url"].split("?")[0], d["extension"]) == (FILM, f"{IG}/reel/{FILM}/", "https://scontent.cdninstagram.invalid/film3469576937568230709.mp4", "mp4")
    assert [a["url"] for a in real.asked if "/info/" in a["url"]] == [f"{IG}/api/v1/media/3469576937568230709/info/"] and fetched(real) == []
    same(real, ig(f"{IG}/{PAINTER}/reels/", stand_in="ok", **LIST))


def test_the_highlights_of_a_person_are_listed_as_their_pictures(ig):
    real = ig(f"{IG}/{PAINTER}/highlights/", **LIST)
    assert (real.outcome["status"], real.exit, real.outcome["files"], real.outcome["details"], real.outcome["kinds"]) == ("done", 0, {}, 2, [("highlights", "highlight")]), real.job
    assert {(d["post_id"], d["post_url"], d["highlight_title"], d["username"]) for d in real.details} == {(HIGHLIGHT["id"], f"{IG}/stories/highlights/{HIGHLIGHT['id']}/", "Made-up walks", PAINTER)}
    assert sorted((d["media_id"], d["num"], d["date"]) for d in real.details) == [("3500000000000000001", 1, "2026-10-01 12:00:00"), ("3500000000000000002", 2, "2026-10-02 12:00:00")]
    same(real, ig(f"{IG}/{PAINTER}/highlights/", stand_in="ok", **LIST))


def test_one_highlight_is_saved_with_its_two_pictures(ig):
    url = f"{IG}/stories/highlights/{HIGHLIGHT['id']}/"
    real = ig(url)
    assert (real.outcome["status"], real.exit, real.outcome["partial"], real.outcome["files"], real.outcome["details"]) == ("done", 0, False, {".jpg": 2}, 2), real.job
    assert real.asked[0]["url"] == f"{IG}/"  # no person is named: the tool takes its numbers from the site's first page
    same(real, ig(url, stand_in="ok"))


def test_the_stories_of_a_person_and_of_one_who_has_none(ig):
    real = ig(f"{IG}/stories/{PAINTER}/")
    assert (real.outcome["status"], real.exit, real.outcome["files"], real.outcome["kinds"]) == ("done", 0, {".jpg": 2}, [("stories", "story")]), real.job
    assert {(d["post_id"], d["post_url"], d["username"]) for d in real.details} == {("9100000001", f"{IG}/stories/{PAINTER}/", PAINTER)}  # the whole is the person
    assert sorted((d["media_id"], d["num"]) for d in real.details) == [(STORIES[0]["id"], 1), (STORIES[1]["id"], 2)]
    same(real, ig(f"{IG}/stories/{PAINTER}/", stand_in="ok"))
    none = ig(f"{IG}/stories/{FRIEND}/")  # the tool ends with 0 and writes nothing but "No results"
    assert (none.outcome["status"], none.exit, none.outcome["partial"], none.outcome["files"], none.outcome["details"], none.outcome["lines"]) == ("done", 0, False, {}, 0, []), none.job


def test_nothing_of_instagram_is_left_outside_the_job_s_folder(ig):
    """FR-1033. Without the two settings the worker gives it, the tool keeps Instagram's query numbers, and for a list the
    person, in a file of its own under the cache folder."""
    assert ig(f"{IG}/{PAINTER}/", **LIST).job["status"] == "done"
    assert ig(f"{IG}/stories/highlights/{HIGHLIGHT['id']}/").job["status"] == "done"
    assert [str(p.relative_to(ig.home)) for name in ("HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME") for p in (ig.home / name).rglob("*")] == []
