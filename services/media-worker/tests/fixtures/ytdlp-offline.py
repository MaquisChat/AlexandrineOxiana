"""The real yt-dlp without a network, for the contract tests (FR-1006). Its own program runs from the pinned wheel
(scripts/fetch-fixtures.mjs). Only the step that sends a request is replaced: every site's answer is made up here from a
JSON file the test writes (the "world"), which may change between two runs. So the tool's own reading of the sites, its
lists, info files, words and exit codes are the real ones. Everything in the answers is invented.

    python3 -I ytdlp-offline.py <wheel> <world.json> <yt-dlp's own arguments>

world = {"channels": {"<handle>": {"name", "videos": [video], "shorts": [video], "breaks": 429 | "lost" | "empty"}},
         "playlists": {"<id>": {"title", "owner": "<handle>", "videos": ["<video id>"], "gone": {"<video id>": "[Deleted video]"}}},
         "tiktok": {"<handle>": {"name", "posts": [{"id", "text", "date"}]}},
         "reels": {"<code>": {"number", "text", "date", "count", "comments": [{"name", "text"}]}},
         "signedIn": true (Instagram: as with the cookies of a signed-in browser; "number" must then be the code's own),
         "now": "YYYY-MM-DDTHH:MM+00:00" (the clock of this program; without it the machine's), "refuse": {"<video id>": 429}}
video = {"id" (11 characters), "title", "date" ("YYYY-MM-DD"), "dayOnly": true (its page says the day and no time)}. Lists stand newest first, as the sites give them.
"breaks": what the second page of the list answers. SECRET marks what must never reach a library (signed addresses)."""
import datetime
import io
import json
import re
import socket
import sys
import time
import urllib.parse

WHEEL, WORLD_FILE = sys.argv[1:3]
del sys.argv[1:3]
sys.dont_write_bytecode = True
sys.path.insert(0, WHEEL)
with open(WORLD_FILE, encoding="utf-8") as f:
    WORLD = {"channels": {}, "playlists": {}, "tiktok": {}, "reels": {}, "refuse": {}, **json.load(f)}
NOW = datetime.datetime.fromisoformat(WORLD["now"]) if "now" in WORLD else None
PAGE = 30  # posts on one page of a YouTube channel


def refuse(*_args, **_kwargs):
    raise OSError("no network in this program")


def seconds(day):
    return int(datetime.datetime.fromisoformat(f"{day}T12:00:00+00:00").timestamp())


def ago(day):
    """YouTube's lists give no date, only this."""
    days = int((NOW.timestamp() if NOW else time.time()) - seconds(day)) // 86400
    for unit, size in (("year", 365), ("month", 30), ("week", 7), ("day", 1)):
        if days >= size:
            return f"{days // size} {unit}{'s' if days // size > 1 else ''} ago"
    return "3 hours ago"


def script(kind, data):
    return f'<html><body><script {kind}>{json.dumps(data)}</script></body></html>'


# ---------- YouTube ----------
def pictures(video):
    return [{"url": f"https://i.ytimg.com/vi/{video['id']}/hqdefault.jpg?sqp=SECRET", "width": 336, "height": 188}]


def web(url):
    return {"commandMetadata": {"webCommandMetadata": {"url": url}}}


def in_videos(video):
    return {"richItemRenderer": {"content": {"lockupViewModel": {
        "contentId": video["id"], "contentType": "LOCKUP_CONTENT_TYPE_VIDEO",
        "metadata": {"lockupMetadataViewModel": {"title": {"content": video["title"]}, "metadata": {"contentMetadataViewModel": {"metadataRows": [
            {"metadataParts": [{"text": {"content": "1.2K views"}}, {"text": {"content": ago(video["date"])}, "accessibilityLabel": ago(video["date"])}]}]}}}},
        "contentImage": {"thumbnailViewModel": {"image": {"sources": pictures(video)}, "overlays": [{"thumbnailBottomOverlayViewModel": {"badges": [
            {"thumbnailBadgeViewModel": {"text": "0:42", "badgeStyle": "THUMBNAIL_OVERLAY_BADGE_STYLE_DEFAULT"}}]}}]}}}}}}


def in_shorts(video):
    return {"richItemRenderer": {"content": {"shortsLockupViewModel": {
        "entityId": f"shorts-shelf-item-{video['id']}", "onTap": {"innertubeCommand": {"reelWatchEndpoint": {"videoId": video["id"]}, **web(f"/shorts/{video['id']}")}},
        "overlayMetadata": {"primaryText": {"content": video["title"]}, "secondaryText": {"content": "5.6K views"}},
        "thumbnailViewModel": {"thumbnailViewModel": {"image": {"sources": pictures(video)}}}}}}}


def owner(handle):
    return {"runs": [{"text": WORLD["channels"][handle]["name"], "navigationEndpoint": {"browseEndpoint": {"browseId": channel_id(handle), "canonicalBaseUrl": f"/@{handle}"}, **web(f"/@{handle}")}}]}


def in_playlist(video, handle, gone):
    row = {"videoId": video["id"], "title": {"runs": [{"text": gone or video["title"]}]}, "thumbnail": {"thumbnails": [] if gone else pictures(video)}}
    if not gone:
        row.update(lengthSeconds="42", shortBylineText=owner(handle), videoInfo={"runs": [{"text": "1.2K views"}, {"text": " • "}, {"text": ago(video["date"])}]})
    return {"playlistVideoRenderer": row}


def channel_id(handle):
    return "UC" + (re.sub(r"\W", "", handle) + "x" * 22)[:22]


def page(handle, tab, start):
    videos = WORLD["channels"][handle][tab]
    rows = [(in_shorts if tab == "shorts" else in_videos)(v) for v in videos[start:start + PAGE]]
    if start + PAGE < len(videos):
        rows.append({"continuationItemRenderer": {"continuationEndpoint": {"continuationCommand": {"token": f"{handle}|{tab}|{start + PAGE}", "request": "CONTINUATION_REQUEST_TYPE_BROWSE"}}}})
    return rows


def channel(handle, asked):
    tabs = [t for t in ("videos", "shorts") if t in WORLD["channels"][handle]]
    chosen = asked if asked in tabs else None  # a tab the channel does not have: YouTube shows the first page instead
    name = WORLD["channels"][handle]["name"]
    shown = [{"tabRenderer": {"title": "Home", "selected": chosen is None, "endpoint": web(f"/@{handle}/featured"), "content": {"sectionListRenderer": {"contents": []}}}}]
    for t in tabs:
        content = {"selected": True, "content": {"richGridRenderer": {"contents": page(handle, t, 0)}}} if t == chosen else {}
        shown.append({"tabRenderer": {"title": t.capitalize(), "endpoint": web(f"/@{handle}/{t}"), **content}})
    return {"contents": {"twoColumnBrowseResultsRenderer": {"tabs": shown}},
            "metadata": {"channelMetadataRenderer": {"title": name, "description": f"About {name}.", "externalId": channel_id(handle), "vanityChannelUrl": f"http://www.youtube.com/@{handle}",
                                                     "avatar": {"thumbnails": [{"url": "https://yt3.googleusercontent.com/avatar=s900", "width": 900, "height": 900}]}}},
            "header": {"pageHeaderRenderer": {"content": {"pageHeaderViewModel": {"metadata": {"contentMetadataViewModel": {"metadataRows": [
                {"metadataParts": [{"text": {"content": f"@{handle}"}}]}, {"metadataParts": [{"text": {"content": "1.2K subscribers"}}]}]}}}}}}}


def playlist(pid, with_gone):
    p = WORLD["playlists"][pid]
    gone, known = p.get("gone", {}), {v["id"]: v for v in WORLD["channels"][p["owner"]]["videos"]}
    rows = [in_playlist(known.get(i, {"id": i}), p["owner"], gone.get(i)) for i in p["videos"] if with_gone or i not in gone]
    count = {"runs": [{"text": str(len(p["videos"]))}, {"text": " videos"}]}
    return {"contents": {"twoColumnBrowseResultsRenderer": {"tabs": [{"tabRenderer": {"selected": True, "content": {"sectionListRenderer": {"contents": [{"itemSectionRenderer": {"contents": [
                {"playlistVideoListRenderer": {"playlistId": pid, "contents": rows}}]}}]}}}}]}},
            "metadata": {"playlistMetadataRenderer": {"title": p["title"], "description": "A made-up playlist"}},
            "header": {"playlistHeaderRenderer": {"playlistId": pid, "title": {"simpleText": p["title"]}, "numVideosText": count, "ownerText": owner(p["owner"]), "privacy": "PUBLIC",
                                                  "byline": [{"playlistBylineRenderer": {"text": count}}]}}}


def maker(video_id):
    return next(((handle, v) for handle, c in WORLD["channels"].items() for v in c.get("videos", []) + c.get("shorts", []) if v["id"] == video_id), None)


def player(video_id):
    if not (found := maker(video_id)):
        return {"playabilityStatus": {"status": "ERROR", "reason": "Video unavailable"}}
    handle, v = found
    return {"playabilityStatus": {"status": "OK"},
            "videoDetails": {"videoId": video_id, "title": v["title"], "lengthSeconds": "42", "channelId": channel_id(handle), "shortDescription": f"{v['title']}, told in full.",
                             "viewCount": "1234", "thumbnail": {"thumbnails": pictures(v)}},
            "microformat": {"playerMicroformatRenderer": {"uploadDate": v["date"] if v.get("dayOnly") else f"{v['date']}T12:00:00+00:00", "ownerProfileUrl": f"http://www.youtube.com/@{handle}"}},
            "streamingData": {"formats": [{"itag": 18, "url": f"https://rr1---sn-invented.googlevideo.com/videoplayback?id={video_id}&sig=SECRET", "mimeType": 'video/mp4; codecs="avc1.42001E, mp4a.40.2"',
                                           "bitrate": 100000, "width": 640, "height": 360, "contentLength": "2028", "quality": "medium", "qualityLabel": "360p", "audioSampleRate": "44100"}]}}


def youtube(path, query, body):
    settings = {"INNERTUBE_API_KEY": "invented", "INNERTUBE_CONTEXT": {"client": {"clientName": "WEB", "clientVersion": "2.20261120.01.00", "hl": "en"}}, "INNERTUBE_CONTEXT_CLIENT_NAME": 1, "VISITOR_DATA": "invented"}

    def shown(data, more=""):
        return f"<html><head><script>ytcfg.set({json.dumps(settings)});</script></head><body><script>var ytInitialData = {json.dumps(data)};</script>{more}</body></html>"

    m = re.fullmatch(r"/@([\w.-]+)(?:/(\w+))?", path)
    if m:
        return shown(channel(m[1], m[2])) if m[1] in WORLD["channels"] else 404
    if path == "/playlist":
        return shown(playlist(query["list"][0], False)) if query["list"][0] in WORLD["playlists"] else 404
    video_id = query["v"][0] if path == "/watch" else json.loads(body).get("videoId") if path.startswith("/youtubei/v1/") else None
    if video_id in WORLD["refuse"]:  # its page, its player and what stands beside it
        return WORLD["refuse"][video_id]
    if path == "/watch":
        found = maker(query["v"][0])
        below = [{"videoSecondaryInfoRenderer": {"owner": {"videoOwnerRenderer": {"title": owner(found[0])}}}}] if found else []
        return shown({"contents": {"twoColumnWatchNextResults": {"results": {"results": {"contents": below}}}}}, f"<script>var ytInitialPlayerResponse = {json.dumps(player(query['v'][0]))};</script>")
    if path == "/youtubei/v1/player":
        return player(video_id)
    if path == "/youtubei/v1/browse":
        asked = json.loads(body)
        if "continuation" not in asked:
            return playlist(asked["browseId"][2:], True)  # a playlist, with the places of its deleted and private videos
        handle, tab, start = asked["continuation"].split("|")
        breaks = WORLD["channels"][handle].get("breaks")
        if breaks:
            return {"responseContext": {}} if breaks == "empty" else breaks
        return {"onResponseReceivedActions": [{"appendContinuationItemsAction": {"continuationItems": page(handle, tab, int(start))}}]}
    return 404


# ---------- TikTok ----------
def tiktok(path, query):
    def user(handle):
        return {"id": "7100000000000000001", "uniqueId": handle, "nickname": WORLD["tiktok"][handle]["name"], "secUid": "MS4wLjABAAAA" + (handle + "_" * 64)[:64]}

    def clip(handle, p):
        return {"id": p["id"], "desc": p["text"], "createTime": seconds(p["date"]), "author": user(handle), "stats": {"playCount": 5, "commentCount": 2},
                "video": {"duration": 9, "cover": "https://p16-sign.tiktokcdn.com/1.jpg?x-signature=SECRET", "playAddr": f"https://v16-webapp.tiktok.com/{p['id']}.mp4?signature=SECRET", "width": 576, "height": 1024}}

    def shown(scope, data):
        return script('id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json"', {"__DEFAULT_SCOPE__": {scope: data}})

    m = re.fullmatch(r"/@([\w.-]+)(?:/video/(\d+))?", path)
    if m and m[1] in WORLD["tiktok"]:
        posts = WORLD["tiktok"][m[1]]["posts"]
        if m[2]:
            clips = [clip(m[1], p) for p in posts if p["id"] == m[2]]
            return shown("webapp.video-detail", {"statusCode": 0, "itemInfo": {"itemStruct": clips[0]}} if clips else {"statusCode": 10204})
        return shown("webapp.user-detail", {"statusCode": 0, "userInfo": {"user": user(m[1]), "stats": {"videoCount": len(posts)}, "itemList": [1]}})
    if path == "/api/creator/item_list/":
        handle = query["secUid"][0][12:].rstrip("_")
        older = [p for p in WORLD["tiktok"][handle]["posts"] if seconds(p["date"]) < int(query["cursor"][0]) // 1000]
        return {"itemList": [clip(handle, p) for p in older[:15]], "hasMorePrevious": len(older) > 15, "statusCode": 0}
    return 404


# ---------- Instagram: a reel. Nobody signed in: its comments come with it; signed in: they are asked for by themselves ----------
def instagram(path, body):
    if path == "/":
        return script('id="__eqmc" type="application/json"', {"l": "invented"})
    if path == "/api/v1/web/get_ruling_for_content/":
        return {"status": "ok"}
    reel = next((r for code, r in WORLD["reels"].items() if code in path or r["number"] in path + urllib.parse.unquote((body or b"").decode())), None)
    if not reel:
        return 404
    post = {"pk": reel["number"], "user": {"pk": "1", "username": "invented", "full_name": "Invented Person"}, "caption": {"text": reel["text"]}, "taken_at": seconds(reel["date"]), "comment_count": reel["count"],
            "video_versions": [{"url": "https://scontent.cdninstagram.com/reel.mp4?oh=SECRET", "type": 101, "width": 640, "height": 1136}], "video_duration": 5.0, "has_audio": True,
            "image_versions2": {"candidates": [{"url": "https://scontent.cdninstagram.com/reel.jpg?oh=SECRET", "width": 640, "height": 1136}]}}
    rows = [{"node": {"pk": str(100 + i), "text": c["text"], "created_at": seconds(reel["date"]) + i, "user": {"pk": str(900 + i), "username": c["name"]}}} for i, c in enumerate(reel["comments"])]
    if path.startswith("/api/v1/media/"):
        return {"items": [post], "status": "ok"} if path.endswith("/info/") else {"comments": [r["node"] for r in rows], "comment_count": reel["count"], "has_more_comments": True, "status": "ok"}
    data = {"data": {"xig_polaris_media": {"if_not_gated_logged_out": post, "comments_connection": {"edges": rows}}}}
    if path == "/api/graphql":
        return data
    return script('type="application/json" data-sjs', {"require": [[["x", {"__bbox": {"require": [["RelayPrefetchedStreamCache", [{"__bbox": {"result": data}}]]]}}]]]})


# ---------- the one replaced step ----------
def answer(url, body):
    u = urllib.parse.urlparse(url)
    if u.path.endswith(".mp4") or u.hostname.endswith(".googlevideo.com"):
        return b"\x00\x00\x00\x18ftypmp42" + b"0" * 2016
    if u.hostname == "www.youtube.com":
        return youtube(u.path, urllib.parse.parse_qs(u.query), body)
    if u.hostname == "www.tiktok.com":
        return tiktok(u.path, urllib.parse.parse_qs(u.query))
    if u.hostname == "www.instagram.com":
        return instagram(u.path, body)
    return b"\xff\xd8\xff\xe0made-up picture"


def send(_self, request):
    from yt_dlp.networking.common import Response
    from yt_dlp.networking.exceptions import HTTPError, TransportError

    body = request.data
    got = answer(request.url, body if body is None or isinstance(body, bytes) else b"".join(body))
    if got == "lost":
        raise TransportError("[Errno 104] Connection reset by peer")
    raw = got if isinstance(got, bytes) else b"" if isinstance(got, int) else (got if isinstance(got, str) else json.dumps(got)).encode()
    kind = "image/jpeg" if raw[:3] == b"\xff\xd8\xff" else "video/mp4" if raw[4:8] == b"ftyp" else "text/html" if raw[:1] == b"<" else "application/json"
    response = Response(io.BytesIO(raw), request.url, {"Content-Type": kind, "Content-Length": str(len(raw))}, status=got if isinstance(got, int) else 200)
    if isinstance(got, int):
        raise HTTPError(response)
    return response


socket.socket.connect = refuse
time.sleep = lambda _seconds: None  # the pauses the worker asks for
import yt_dlp  # noqa: E402
from yt_dlp.networking.common import RequestDirector  # noqa: E402

assert yt_dlp.__file__.startswith(WHEEL), yt_dlp.__file__
RequestDirector.send = send
if WORLD.get("signedIn"):
    from yt_dlp.extractor.instagram import InstagramBaseIE

    InstagramBaseIE._is_logged_in = True
if NOW:  # "3 weeks ago" becomes a date in yt_dlp.utils._utils, by its own `now`
    import types

    from yt_dlp.utils import _utils

    class Clock(datetime.datetime):
        @classmethod
        def now(cls, tz=None):
            return NOW.astimezone(tz)

    _utils.dt = types.SimpleNamespace(**{**vars(datetime), "datetime": Clock})
yt_dlp.main()
