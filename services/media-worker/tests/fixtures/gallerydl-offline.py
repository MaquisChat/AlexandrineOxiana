"""The real gallery-dl without a network, for the contract tests (FR-1129). Its own program runs from the unpacked pinned wheel
(scripts/fetch-fixtures.mjs). Only the step that sends a request is replaced: TikTok's answers are made up here from a JSON file
the test writes (the "world"). So the tool's own reading of a post, its files, details, words and exit codes are the real ones.
Everything in the answers is invented; their shape is what the tool's own extractor/tiktok.py reads.

    python3 -I gallerydl-offline.py <folder of the unpacked wheel> <world.json> <gallery-dl's own arguments>

world = {"tiktok": {"<handle>": {"name", "posts": [post]}}}
post = {"id", "text", "date" ("YYYY-MM-DD"), "pictures": number of them, "song": {"id", "title"} (may be left out),
        "refusal": TikTok's number for a refused post, 10204 for one that is gone (may be left out),
        "missing": the picture, counted from 1, whose address answers 404 (may be left out)}
A post that is not in the world is refused with 10204. SECRET marks what must never reach a library (signed addresses)."""
import datetime
import io
import json
import re
import socket
import sys
import time
import urllib.parse

FOLDER, WORLD_FILE = sys.argv[1:3]
del sys.argv[1:3]
sys.dont_write_bytecode = True
sys.path.insert(0, FOLDER)
with open(WORLD_FILE, encoding="utf-8") as f:
    TIKTOK = json.load(f)["tiktok"]


def refuse(*_args, **_kwargs):
    raise OSError("no network in this program")


def post_page(handle, number):
    post = next((p for p in TIKTOK.get(handle, {}).get("posts", []) if p["id"] == number), {"refusal": 10204})
    if "refusal" in post:
        detail = {"statusCode": post["refusal"], "statusMsg": "item doesn't exist"}
    else:
        detail = {"statusCode": 0, "itemInfo": {"itemStruct": item(handle, post)}}
    data = {"__DEFAULT_SCOPE__": {"webapp.video-detail": detail}}
    return f'<html><body><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">{json.dumps(data)}</script></body></html>'


def item(handle, post):
    def picture(n):
        return {"imageURL": {"urlList": [f"https://p16-sign.tiktokcdn.com/tos/{post['id']}p{n}~tplv-photomode-image.jpeg?x-expires=1&x-signature=SECRET"]}, "imageWidth": 1080, "imageHeight": 1440}

    out = {
        "id": post["id"], "desc": post["text"], "createTime": int(datetime.datetime.fromisoformat(f"{post['date']}T12:00:00+00:00").timestamp()),
        "author": {"id": "7100000000000000001", "uniqueId": handle, "nickname": TIKTOK[handle]["name"], "secUid": "MS4wLjABAAAA" + (handle + "_" * 64)[:64], "verified": False, "relation": 0,
                   "avatarThumb": "https://p16-sign.tiktokcdn.com/avatar.jpeg?x-signature=SECRET"},
        "authorStats": {"followerCount": 12}, "stats": {"diggCount": 10, "shareCount": 1, "commentCount": 2, "collectCount": 5, "playCount": 100},
        "digged": False, "collected": False, "locationCreated": "GB", "poi": {"id": "900000000000001", "name": "Invented Hall", "address": "1 Invented Quay"},
        "imagePost": {"images": [picture(n + 1) for n in range(post["pictures"])]},
    }
    if song := post.get("song"):
        out["music"] = {"id": song["id"], "title": song["title"], "authorName": "Invented Singer", "duration": 60, "playUrl": f"https://sf16.tiktokcdn.com/obj/{song['id']}.mp3?x-signature=SECRET"}
    return out


# ---------- the one replaced step ----------
def answer(url):
    """The bytes and their kind, or a number: an answer without anything."""
    u = urllib.parse.urlsplit(url)
    if u.hostname == "www.tiktok.com" and (m := re.fullmatch(r"/@([\w.-]+)/video/(\d+)", u.path)):
        return post_page(m[1], m[2]).encode(), "text/html"
    if u.hostname == "p16-sign.tiktokcdn.com" and (m := re.match(r"/tos/(\d+)p(\d+)~", u.path)):
        post = next(p for person in TIKTOK.values() for p in person["posts"] if p["id"] == m[1])
        return 404 if post.get("missing") == int(m[2]) else (f"\xff\xd8\xff\xe0made-up picture {m[2]}".encode("latin1"), "image/jpeg")
    if u.hostname == "sf16.tiktokcdn.com":
        return b"ID3made-up song", "audio/mpeg"
    return 404


def send(_self, request, **_kwargs):
    got = answer(request.url)
    raw, kind = (b"", "text/plain") if isinstance(got, int) else got
    response = requests.Response()
    response.status_code, response.reason = (got, "Not Found") if isinstance(got, int) else (200, "OK")
    response.headers.update({"Content-Type": kind, "Content-Length": str(len(raw))})
    response.encoding = "utf-8"
    response.raw = urllib3.HTTPResponse(body=io.BytesIO(raw), headers=response.headers, status=response.status_code, preload_content=False)
    response.url, response.request = request.url, request
    return response


socket.socket.connect = refuse
time.sleep = lambda _seconds: None  # the pauses the worker asks for
import gallery_dl  # noqa: E402
import requests  # noqa: E402  (the worker's own, as for the app)
import urllib3  # noqa: E402

assert gallery_dl.__file__.startswith(FOLDER), gallery_dl.__file__
requests.adapters.HTTPAdapter.send = send
sys.exit(gallery_dl.main())
