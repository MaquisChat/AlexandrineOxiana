"""The real gallery-dl without a network, for the contract tests (FR-1129). Its own program runs from the unpacked pinned wheel
(scripts/fetch-fixtures.mjs). Only the step that sends a request is replaced: the answers of TikTok and Instagram are made up here
from a JSON file the test writes (the "world"). So the tool's own reading of a post, its files, details, words and exit codes are
the real ones. Everything in the answers is invented; their shape is what the tool's own extractor/tiktok.py and
extractor/instagram.py read.

    python3 -I gallerydl-offline.py <folder of the unpacked wheel> <world.json> <gallery-dl's own arguments>

world = {"tiktok": {"<handle>": {"name", "posts": [post]}}, "instagram": {...}, "record": a file (all three may be left out)}
post = {"id", "text", "date" ("YYYY-MM-DD"), "pictures": number of them, "song": {"id", "title"} (may be left out),
        "refusal": TikTok's number for a refused post, 10204 for one that is gone (may be left out),
        "missing": the picture, counted from 1, whose address answers 404 (may be left out)}
A post that is not in the world is refused with 10204. SECRET marks what must never reach a library (signed addresses).

"instagram": {"users": {name: {"id", "full_name", "private" (may be left out)}},
              "posts": {shortcode: {"owner": name, "date", "caption", "media": ["picture" | "film" | "none" (no address), ...],
                                    "pinned", "place", "tagged": [names], "coauthors": [names] (the last four may be left out)}},
              "feed": {name: [shortcodes]}, "reels": {name: [shortcodes]},
              "highlights": {name: [{"id" (digits), "title", "items": [item]}]}, "stories": {name: [item]},
              item = {"id", "date", "for": whom it is for, as Instagram says it (may be left out)},
              "share": {the link's last part: shortcode},
              "needsSignIn": [any of "post", "page", "person", "list", "highlights", "stories"]: answered with a redirect to the
                             sign-in page when the request carries no `sessionid`,
              "rules": [{"match": a pattern, "status": a number, or "lost": "name" | "cut", "times": how often (left out: always)}],
              "pageSize": posts in one page of a list (12)}
A rule is looked for in "<METHOD> <address>", for a query followed by " <its name> after=<where the page starts>"; the first rule
that matches and is not used up answers: with its status (302: a redirect to the sign-in page), or with a lost connection (the
host's name is not found, or the connection is cut before an answer).
"record" receives one JSON line for each request: {"method", "url", "query", "after", "signedIn", "status"}. A request to one of Instagram's
hosts that nothing here answers has the status "unanswered" (and gets 404): a test must find none."""
import datetime
import http.client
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
    WORLD = json.load(f)
TIKTOK, INSTAGRAM, RECORD = WORLD.get("tiktok", {}), WORLD.get("instagram", {}), WORLD.get("record")
USED = {}  # how often each rule has answered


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


# ---------- Instagram ----------
FILES = "scontent.cdninstagram.invalid"
SIGN_IN = "https://www.instagram.com/accounts/login/"
QUERIES = ["PolarisProfilePageContentQuery", "PolarisProfilePostsTabContentQuery_connection", "PolarisProfileReelsTabContentQuery_connection",
           "PolarisProfileStoryHighlightsTrayContentQuery", "PolarisStoriesV3ReelPageGalleryQuery"]


def seconds(day, hour=12):
    return int(datetime.datetime.fromisoformat(f"{day}T{hour:02}:00:00+00:00").timestamp())


def person(name):
    """What a post, a story or the profile says about a person."""
    user = INSTAGRAM["users"][name]
    return {"pk": user["id"], "id": user["id"], "username": name, "full_name": user["full_name"], "is_private": bool(user.get("private")),
            "friendship_status": {"following": False, "blocking": False, "is_restricted": False, "outgoing_request": False, "is_bestie": False}}


def medium(number, kind, taken):
    out = {"pk": str(number), "id": f"{number}_1", "media_type": 2 if kind == "film" else 1, "original_width": 1080, "original_height": 1350, "taken_at": taken}
    if kind != "none":
        out["image_versions2"] = {"candidates": [{"url": f"https://{FILES}/pic{number}_n.jpg?stp=dst-jpg&oh=SECRET", "width": 1080, "height": 1350}]}
    if kind == "film":
        out["video_versions"] = [{"type": 101, "url": f"https://{FILES}/film{number}.mp4?oh=SECRET", "width": 720, "height": 1280}]
    return out


def ig_post(code):
    """A post as Instagram gives it, in a list and by itself."""
    post = INSTAGRAM["posts"][code]
    number, owner, taken, media = instagram.id_from_shortcode(code), person(post["owner"]), seconds(post["date"]), post["media"]
    out = {**medium(number, media[0], taken), "code": code, "user": owner, "caption": {"pk": "1", "text": post["caption"]} if post.get("caption") else None,
           "like_count": 5, "comment_count": 3, "has_liked": False, "product_type": "clips" if media == ["film"] else "feed"}
    if len(media) > 1:
        out.update(media_type=8, product_type="carousel_container", carousel_media=[{**medium(number + n, kind, taken), "code": code} for n, kind in enumerate(media, 1)])
    if post.get("pinned"):
        out["timeline_pinned_user_ids"] = out["clips_tab_pinned_user_ids"] = [owner["pk"]]
    if place := post.get("place"):
        out["location"] = {"pk": "900000000000001", "name": place, "short_name": place}
    if tagged := post.get("tagged"):
        out["usertags"] = {"in": [{"user": person(name), "position": [0.5, 0.5]} for name in tagged]}
    if coauthors := post.get("coauthors"):
        out["coauthor_producers"] = [person(name) for name in coauthors]
    return out


def reel(whole, name, items, **more):
    """A person's stories, or one highlight: what Instagram calls a reel."""
    newest = max((seconds(i["date"]) for i in items), default=0)
    return {"id": whole, "user": person(name), "latest_reel_media": newest, "seen": 0, **more,
            "items": [{**medium(i["id"], "picture", seconds(i["date"])), "expiring_at": seconds(i["date"]) + 86400,
                       **({"audience": i["for"], "subscription_media_visibility": i["for"]} if "for" in i else {})} for i in items]}


def query(name, asked):
    """The answer to one of the site's named questions, or None."""
    users = {u["id"]: n for n, u in INSTAGRAM.get("users", {}).items()}

    def page(codes):
        start, size = int(asked.get("after") or 0), INSTAGRAM.get("pageSize", 12)
        return codes[start:start + size], {"has_next_page": start + size < len(codes), "end_cursor": str(start + size)}

    if name == "PolarisProfilePageContentQuery":
        return {"user": person(users[str(asked["id"])]) if str(asked["id"]) in users else None}
    if name == "PolarisProfilePostsTabContentQuery_connection":
        codes, info = page(INSTAGRAM.get("feed", {}).get(asked["username"], []))
        return {"xdt_api__v1__feed__user_timeline_graphql_connection": {"edges": [{"node": ig_post(c)} for c in codes], "page_info": info}}
    if name == "PolarisProfileReelsTabContentQuery_connection":
        codes, info = page(INSTAGRAM.get("reels", {}).get(users[str(asked["id"])], []))
        edges = [{"node": {"media": {"code": c, "pk": str(instagram.id_from_shortcode(c))}}} for c in codes]
        return {"fetch__XDTUserDict": {"clips": {"edges": edges, "page_info": info}}}
    if name == "PolarisProfileStoryHighlightsTrayContentQuery":
        mine = INSTAGRAM.get("highlights", {}).get(users[str(asked["user_id"])], [])
        return {"highlights": {"edges": [{"node": {"id": f"highlight:{h['id']}", "title": h["title"]}} for h in mine]}}
    if name == "PolarisStoriesV3ReelPageGalleryQuery":
        found = []
        for whole in asked["reel_ids"]:
            if whole in users and (items := INSTAGRAM.get("stories", {}).get(users[whole])):
                found.append(reel(whole, users[whole], items, reel_type="user_reel"))
            for owner, mine in INSTAGRAM.get("highlights", {}).items():
                found += [reel(whole, owner, h["items"], reel_type="highlight_reel", title=h["title"]) for h in mine if f"highlight:{h['id']}" == whole]
        return {"xdt_api__v1__feed__reels_media__connection": {"edges": [{"node": r} for r in found], "page_info": {"has_next_page": False, "end_cursor": None}}}
    return None


def ig_answer(request, u, asked, signed_in):
    """(status, kind of bytes, bytes, further headers), or None for a request that nothing here answers."""
    def wants(kind):
        return kind in INSTAGRAM.get("needsSignIn", []) and not signed_in

    to_sign_in = 302, "text/html", b"", {"Location": f"{SIGN_IN}?next={urllib.parse.quote(u.path)}"}
    if u.hostname == FILES:
        film = u.path.endswith(".mp4")
        return 200, "video/mp4" if film else "image/jpeg", (b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom" if film else b"\xff\xd8\xff\xe0") + f"made-up {u.path[1:]}".encode(), {}
    if u.hostname == "static.cdninstagram.com":
        script = "".join(f'__d("{name}_instagramRelayOperation",[],(function(a,b,c,d,e,f){{e.exports="{1000 + n}"}}),null);\n' for n, name in enumerate(QUERIES))
        return 200, "text/javascript", script.encode(), {}
    if u.hostname != "www.instagram.com":
        return None
    if u.path == "/accounts/login/":
        return 200, "text/html", b"<html><body>The made-up sign-in page</body></html>", {}
    if u.path.startswith("/share/") and request.method == "HEAD":
        code = INSTAGRAM.get("share", {}).get(u.path.rstrip("/").rsplit("/", 1)[1])
        return (302, "text/html", b"", {"Location": f"https://www.instagram.com/p/{code}/?igsh=SECRET"}) if code else (404, "text/html", b"", {})
    if m := re.fullmatch(r"/api/v1/media/(\d+)/info/", u.path):
        code = instagram.shortcode_from_id(m[1])
        if wants("post"):
            return to_sign_in
        if code not in INSTAGRAM.get("posts", {}):
            return 404, "application/json", b'{"message":"Media not found or unavailable","status":"fail"}', {}
        return 200, "application/json", json.dumps({"items": [ig_post(code)], "num_results": 1, "more_available": False, "status": "ok"}).encode(), {}
    if u.path in ("/graphql/query", "/api/graphql") and request.method == "POST":
        name, variables = asked
        kind = {"PolarisProfilePageContentQuery": "person", "PolarisProfileStoryHighlightsTrayContentQuery": "highlights", "PolarisStoriesV3ReelPageGalleryQuery": "stories"}.get(name, "list")
        if wants(kind):
            return to_sign_in
        data = query(name, variables)
        return None if data is None else (200, "application/json", json.dumps({"data": data, "status": "ok"}).encode(), {})
    if (m := re.fullmatch(r"/(?:([\w.]+)(?:/reels)?/)?", u.path)) and request.method == "GET":  # a person's page, or the first page of the site
        if wants("page"):
            return to_sign_in
        page = '<html><head><script type="application/json" id="__eqmc">{"l":"made-up-lsd","f":"made-up-dtsg"}</script><link rel="preload" href="https://static.cdninstagram.com/rsrc.php/made-up.js" as="script">'
        if user := INSTAGRAM.get("users", {}).get(m[1]):
            page += f'<script type="application/json">{{"profile_id":"{user["id"]}","params":{{"username":"{m[1]}"}}}}</script>'
        return 200, "text/html", (page + "</head><body></body></html>").encode(), {}
    return None


REASONS = {200: "OK", 302: "Found", 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 429: "Too Many Requests", 500: "Internal Server Error"}


def lost(request, how):
    """A connection that does not come about, as `requests` tells it."""
    if how == "cut":
        cut = http.client.RemoteDisconnected("Remote end closed connection without response")
        return requests.exceptions.ConnectionError(urllib3.exceptions.ProtocolError("Connection aborted.", cut), request=request)
    pool = urllib3.HTTPSConnectionPool(urllib.parse.urlsplit(request.url).hostname)
    reason = urllib3.exceptions.NameResolutionError(pool.host, pool, socket.gaierror(-3, "Temporary failure in name resolution"))
    return requests.exceptions.ConnectionError(urllib3.exceptions.MaxRetryError(pool, urllib.parse.urlsplit(request.url).path, reason), request=request)


def instagram_s(request, u):
    """The whole answer to a request to one of Instagram's hosts; an exception for a lost connection."""
    cookies = dict(c.strip().split("=", 1) for c in (request.headers.get("Cookie") or "").split(";") if "=" in c)
    signed_in, asked, line = bool(cookies.get("sessionid")), None, f"{request.method} {request.url}"
    if u.path in ("/graphql/query", "/api/graphql") and request.body:
        form = urllib.parse.parse_qs(request.body if isinstance(request.body, str) else request.body.decode())
        asked = form["fb_api_req_friendly_name"][0], json.loads(form["variables"][0])
        line += f" {asked[0]} after={asked[1].get('after') or 0}"
    note = {"method": request.method, "url": request.url, "query": asked[0] if asked else None, "after": asked[1].get("after") if asked else None, "signedIn": signed_in}
    for n, rule in enumerate(INSTAGRAM.get("rules", [])):
        if re.search(rule["match"], line) and USED.get(n, 0) < rule.get("times", float("inf")):
            USED[n] = USED.get(n, 0) + 1
            if rule.get("lost"):
                record({**note, "status": "lost"})
                raise lost(request, rule["lost"])
            status = rule["status"]
            got = status, "text/html", b"", {"Location": SIGN_IN} if status == 302 else {"Retry-After": "60"} if status == 429 else {}
            break
    else:
        got = ig_answer(request, u, asked, signed_in)
    record({**note, "status": got[0] if got else "unanswered"})
    return got or (404, "text/plain", b"", {})


def record(note):
    if RECORD:
        with open(RECORD, "a", encoding="utf-8") as f:
            f.write(json.dumps(note) + "\n")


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
    u = urllib.parse.urlsplit(request.url)
    if (u.hostname or "").endswith(("instagram.com", "cdninstagram.com", FILES)):
        status, kind, raw, more = instagram_s(request, u)
    else:
        got = answer(request.url)
        status, kind, raw, more = (got, "text/plain", b"", {}) if isinstance(got, int) else (200, got[1], got[0], {})
    response = requests.Response()
    response.status_code, response.reason = status, REASONS[status]
    response.headers.update({"Content-Type": kind, "Content-Length": str(len(raw)), **more})
    response.encoding = "utf-8"
    response.raw = urllib3.HTTPResponse(body=io.BytesIO(raw), headers=response.headers, status=response.status_code, preload_content=False)
    response.url, response.request = request.url, request
    return response


socket.socket.connect = refuse
time.sleep = lambda _seconds: None  # the pauses the worker asks for, and the tool's own between its requests and before a retry
import gallery_dl  # noqa: E402
import requests  # noqa: E402  (the worker's own, as for the app)
import urllib3  # noqa: E402
from gallery_dl.extractor import instagram

assert gallery_dl.__file__.startswith(FOLDER), gallery_dl.__file__
requests.adapters.HTTPAdapter.send = send
sys.exit(gallery_dl.main())
