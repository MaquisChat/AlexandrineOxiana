"""capture.download: yt-dlp (managed standalone binary) and gallery-dl (an optional download).

yt-dlp resolution order (ADR 0009): `AO_YTDLP_BIN`, then the managed binary in `AO_TOOLS_DIR`,
then `yt-dlp` on PATH. A capture never downloads it: when none exists the job fails with
`TOOL_NOT_INSTALLED` (tool `video-downloader`), and the first-use tools dialogue installs it
(`install_ytdlp`: the official standalone release, verified against that release's SHA2-256SUMS).
yt-dlp is told which JavaScript runtime to use (`--js-runtimes deno:<path>`, ADR 0014) whenever
one is installed. gallery-dl is no longer inside the worker (GPL-2.0-only): `AO_GALLERYDL_BIN`, else
the app's own copy in the tools folder (tools.py), run as `python -m gallery_dl`; else the job fails
with `TOOL_NOT_INSTALLED` (tool `image-downloader`).

Comments (`includeComments`): yt-dlp `--write-comments` puts them in the info JSON; the worker moves
them to `<id>.comments.json` next to it (listed in `meta.comments`, never in `files` or `infoJson`).
Comments that a site sends unasked are taken out and not kept (FR-1007).
gallery-dl has no comment support for the platforms used here: the option is ignored and
`meta.commentsUnsupported` is true.

A list (`flatList`): yt-dlp takes the posts (`entries`) out of every info JSON it cleans, so a list is asked
for uncleaned (`--no-clean-info-json`) and cleaned here, the posts kept (`_clean_lists`, FR-1006).

An enumeration (`flatList` or `metadataOnly`) that stops with an error after writing metadata is
returned as partial (`meta.partial`, `meta.errorCode`), not failed; a list only when at least one post came. A list the tool
calls whole but warns about (`_SHORT_LIST_RE`) is partial too; one without `entries` fails.

Privacy: URLs are logged without query string, fragment or credentials; cookie options are never
logged; error details are redacted the same way.
"""
from __future__ import annotations

import datetime
import json
import logging
import os
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

from . import fetch, toolpins
from .jobs import Job, JobCancelled, JobContext, JobError, child_env, kill_tree

log = logging.getLogger("ao_worker.download")

TOOLS = ("yt-dlp", "gallery-dl")
BROWSERS = ("chrome", "firefox", "safari", "edge", "brave")
# yt-dlp format selection per quality choice (best video+audio, falling back to the best single file).
_H264_AAC = "vcodec:h264,acodec:m4a"
QUALITY_FORMATS = {
    "best": "bv*+ba/b",
    "1080p": "bv*+ba/b",
    "720p": "bv*+ba/b",
    "audio": "ba[ext=m4a]/ba/b",
    "ready": "b",
}
# TikTok offers some videos without their sound, and the only sound it offers apart is the music record: picture and sound
# asked for apart would give the song in place of the post's own sound. A finished file goes first (FR-1027).
TIKTOK_FORMATS = {"best": "b/bv*+ba", "1080p": "b/bv*+ba", "720p": "b/bv*+ba", "audio": "b/ba"}
# Format sorting per quality choice. `res:N` takes the best picture whose SMALLER side is at most N (an
# upright video is not thrown out by a height filter) and never fails for lack of a match; the H.264/AAC
# preference comes after the size, so the codec never lowers the size, and yt-dlp joins that pair into an
# MP4 that plays in the app on every Mac.
QUALITY_SORT = {
    "best": f"res,fps,{_H264_AAC}",
    "1080p": f"res:1080,fps,{_H264_AAC}",
    "720p": f"res:720,fps,{_H264_AAC}",
}
# Extra yt-dlp arguments per quality choice ("Audio only" is saved as an m4a file).
QUALITY_EXTRA_ARGS = {"audio": ["-x", "--audio-format", "m4a"]}
# Only "ready" (a file already joined by the platform) can be saved without ffmpeg: the others join
# picture and sound, or extract the sound, and refuse to run rather than save a lower quality silently.
QUALITY_WITHOUT_FFMPEG = ("ready",)
# Asked for nothing: the default quality of the app, and without ffmpeg the ready-made file that the tools screen promises
# (yt-dlp's own choice would be picture and sound as two files, when no ready-made one is offered).
DEFAULT_QUALITY = "720p"
READY_MADE = "ready"
DATE_RE = re.compile(r"^\d{8}$")
YTDLP_RELEASES = "https://github.com/yt-dlp/yt-dlp/releases/"
# Hosts the release files may come from (GitHub redirects downloads to its file host): the
# catalogue's own list for yt-dlp, so what the screen names is what is enforced (R158).
YTDLP_HOSTS = toolpins.COMPONENTS["yt-dlp"].hosts
# Largest file accepted as the yt-dlp program (it is about 38 MB) and as the checksum list.
YTDLP_MAX_BYTES = 200 * 1024 * 1024
SUMS_MAX_BYTES = 1024 * 1024
_TAG_RE = re.compile(r"^\d{4}\.\d{2}\.\d{2}(\.\d+)?$")

ERROR_CODES = ("NO_SUCH_TAB", "LOGIN_REQUIRED", "RATE_LIMITED", "NOT_FOUND_OR_REMOVED", "GEO_BLOCKED", "PRIVATE", "EXTRACTOR_ERROR", "DISK_FULL", "NETWORK_LOST", "TOOL_NOT_INSTALLED")

# First match wins; the order matters ("Private video. Sign in if ..." is PRIVATE, not LOGIN_REQUIRED).
_ERROR_PATTERNS = [
    # A YouTube channel without the type of video that was asked for (the library lists its other types).
    ("NO_SUCH_TAB", re.compile(r"This channel does not have a \w+ tab")),
    ("TOOL_NOT_INSTALLED", re.compile(r"ffmpeg not found|ffmpeg is not installed", re.I)),
    ("PRIVATE", re.compile(r"private video|this (account|profile|user) is private|is private\b|private (account|profile|post)", re.I)),
    ("GEO_BLOCKED", re.compile(r"not (made this video )?available in your (country|region|location)|geo[- ]?(restrict|block)", re.I)),
    # 5xx: the server asks to be tried later. Placed before NOT_FOUND_OR_REMOVED ("Service Unavailable").
    ("RATE_LIMITED", re.compile(
        r"\b429\b|too many requests|rate[- ]?limit|HTTP ?Error:? '?5\d\d|content isn'?t available, try again later", re.I)),
    ("LOGIN_REQUIRED", re.compile(
        r"sign in to confirm|log ?in required|login required|requires? (a )?log ?in|--cookies|authentication|"
        r"age[- ]?restricted|you need to log in|log in to", re.I)),
    ("DISK_FULL", re.compile(r"No space left on device|ENOSPC|disk (is )?full", re.I)),
    ("NETWORK_LOST", re.compile(
        r"urlopen error|timed out|Connection (reset|refused|aborted)|Network is unreachable|No route to host|"
        r"Temporary failure in name resolution|Name or service not known|nodename nor servname|"
        r"getaddrinfo failed|Remote end closed connection|IncompleteRead|"
        r"Did not get any data blocks|fragment \d+ not found", re.I)),
    ("NOT_FOUND_OR_REMOVED", re.compile(
        r"video unavailable|has been removed|\b404\b|not found|does not exist|no longer available|"
        r"has been deleted|account (has been )?(terminated|suspended)|unavailable", re.I)),
]


class ToolError(JobError):
    pass


# ---------- redaction ----------

_URL_RE = re.compile(r"\b[a-zA-Z][a-zA-Z0-9+.-]*://[^\s'\"<>]+")


def _strip_one(u: str) -> str:
    try:
        parts = urlsplit(u)
    except ValueError:
        return "<url>"
    host = parts.hostname or ""
    if parts.port:
        host = f"{host}:{parts.port}"
    return urlunsplit((parts.scheme, host, parts.path, "", ""))


def strip_url(text: str) -> str:
    """Every URL in `text` without credentials, query string or fragment."""
    return _URL_RE.sub(lambda m: _strip_one(m.group(0)), text)


def redact(text: str) -> str:
    """URLs stripped, the home folder shown as ~ (cookie stores and other user files live there)."""
    out = strip_url(text)
    home = str(Path.home())
    if len(home) > 1:
        out = out.replace(home, "~")
    return out


def map_error(stderr: str) -> str:
    # yt-dlp writes `ERROR: ...`, gallery-dl `[instagram][error] ...`; warnings are not the failure.
    lines = [l for l in stderr.splitlines() if "ERROR" in l or re.search(r"\]\[error\]", l, re.I)]
    text = "\n".join(lines) if lines else stderr
    # An HTTP answer means the connection worked: such a text is never a lost connection.
    http_answer = re.search(r"HTTP ?Error", text, re.I) is not None
    for code, pat in _ERROR_PATTERNS:
        if code == "NETWORK_LOST" and http_answer:
            continue
        if pat.search(text):
            return code
    return "EXTRACTOR_ERROR"


_PLATFORM_REASON_RE = re.compile(r"ERROR: \[[^\]]+\] [^:]+: (.+)")
# Control characters, and the invisible direction and zero-width characters.
_CONTROL_RE = re.compile("[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff\u061c\u2060\u00ad]")
PLATFORM_REASON_MAX = 200
# The platform's words end where yt-dlp starts speaking for itself.
_REASON_CUTS = ("; please report", " (caused by", " See ")
_OPTION_CUT_RE = re.compile(r"\s+(?:use\s+)?--[A-Za-z]", re.I)  # " Use --cookies": the program speaking; only "use" goes with it
_REASON_REFUSED = ("Errno", "urlopen", "ConnectionPool", "HTTP Error", "Traceback",
                   "/Users/", "/home/", "/var/", "/tmp/", "~/")
_DRIVE_RE = re.compile(r"\b[A-Za-z]:[\\/]")
# Only for these failures is the platform's sentence about the video; for the rest it is yt-dlp's or Python's.
PLATFORM_REASON_CODES = ("PRIVATE", "GEO_BLOCKED", "NOT_FOUND_OR_REMOVED", "LOGIN_REQUIRED")


def platform_reason(stderr: str) -> str | None:
    """The platform's own sentence from the last `ERROR: [platform] id: <reason>` line, or None.

    Redacted, links and invisible characters removed, cut where yt-dlp starts speaking itself, and
    None when what is left is empty or carries a Python or network detail or a path. At most 200
    characters, cut at a word and ended with an ellipsis. Callers give it only for the codes in
    PLATFORM_REASON_CODES."""
    reason = None
    for line in stderr.splitlines():
        m = _PLATFORM_REASON_RE.search(line)
        if m:
            reason = m.group(1)
    if reason is None:
        return None
    reason = _CONTROL_RE.sub("", redact(reason))
    cuts = [reason.find(c) for c in _REASON_CUTS if c in reason]
    option = _OPTION_CUT_RE.search(reason)
    if option:
        cuts.append(option.start())
    if cuts:
        reason = reason[: min(cuts)]
    reason = re.sub(r" {2,}", " ", _URL_RE.sub("", reason)).strip()
    if not reason or any(bad in reason for bad in _REASON_REFUSED) or _DRIVE_RE.search(reason):
        return None
    slash = reason.find("/")
    if slash != -1 and "?" in reason[slash:]:
        return None
    q = reason.find("?")
    if q != -1 and "=" in reason[q:]:  # a query string, with or without the path before it
        return None
    if len(reason) > PLATFORM_REASON_MAX:
        head = reason[: PLATFORM_REASON_MAX - 1]
        space = head.rfind(" ")
        reason = (head[:space] if space > 0 else head).rstrip() + "…"
    return reason


# ---------- yt-dlp binary management ----------


def tools_dir() -> Path:
    d = os.environ.get("AO_TOOLS_DIR")
    if d:
        return Path(d)
    base = Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache")
    return base / "ao-worker" / "tools"


def ytdlp_asset_name() -> str:
    machine = platform.machine().lower()
    if sys.platform == "win32":
        return "yt-dlp_arm64.exe" if machine in ("arm64", "aarch64") else "yt-dlp.exe"
    if sys.platform == "darwin":
        return "yt-dlp_macos"
    return "yt-dlp_linux_aarch64" if machine in ("arm64", "aarch64") else "yt-dlp_linux"


def managed_ytdlp_path() -> Path:
    return tools_dir() / ("yt-dlp.exe" if sys.platform == "win32" else "yt-dlp")


def _fetch(url: str, cancelled=None) -> bytes:
    """A small file (the checksum list), downloaded like every tool file: the same redirect rules,
    connect and header limits, stall limit, deadline and cancel."""
    fd, tmp = tempfile.mkstemp(prefix=".yt-dlp.sums.", dir=tools_dir() if tools_dir().is_dir() else None)
    os.close(fd)
    os.unlink(tmp)  # fetch.download creates it itself (and only ever deletes what it created)
    try:
        try:
            fetch.download(url, Path(tmp), sha256=None, size=None, hosts=YTDLP_HOSTS, max_bytes=SUMS_MAX_BYTES, cancelled=cancelled)
        except fetch.ToolInstallError as e:
            if e.code == "TOOL_CHECKSUM_MISMATCH":
                raise ToolError("TOOL_DOWNLOAD_FAILED", "the yt-dlp checksum list is larger than expected") from e
            raise
        return Path(tmp).read_bytes()
    finally:
        Path(tmp).unlink(missing_ok=True)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):  # noqa: ANN002, ANN003 - urllib's signature
        return None


def _latest_tag(cancelled=None) -> str:
    """The latest release tag, from the redirect of `releases/latest/download/SHA2-256SUMS`
    (→ `…/releases/download/<tag>/SHA2-256SUMS`)."""
    req = urllib.request.Request(YTDLP_RELEASES + "latest/download/SHA2-256SUMS", method="HEAD", headers={"User-Agent": fetch.USER_AGENT})
    location = ""
    try:
        r, _ = fetch.open_watched(lambda s: urllib.request.build_opener(_NoRedirect, *fetch.watched_handlers(s)), req, cancelled)
        r.close()
    except urllib.error.HTTPError as e:
        if e.code in (301, 302, 303, 307, 308):
            location = e.headers.get("Location", "")
        else:
            raise
    tag = location.split("/releases/download/", 1)[-1].split("/", 1)[0] if "/releases/download/" in location else ""
    if not _TAG_RE.match(tag):
        raise ToolError("TOOL_DOWNLOAD_FAILED", "could not determine the latest yt-dlp release")
    return tag


def _download_ytdlp(dest: Path, progress=None, cancelled=None) -> None:
    """Downloads the official standalone yt-dlp release to `dest`, verified against SHA2-256SUMS
    before it is made executable; nothing is left behind on failure or cancel."""
    asset = ytdlp_asset_name()
    try:
        # One tag for both files, so a release published in between cannot mix checksums and binary.
        tag = _latest_tag(cancelled)
        base = f"{YTDLP_RELEASES}download/{tag}/"
        sums = _fetch(base + "SHA2-256SUMS", cancelled).decode("utf-8", "replace")
    except (ToolError, JobCancelled):
        raise
    except JobError as e:
        raise ToolError(e.code, e.message, e.detail) from e
    except (OSError, ValueError) as e:
        if fetch.untrusted(e):  # the release lookup's own connection (R476 b)
            raise ToolError("TOOL_DOWNLOAD_UNTRUSTED", fetch.UNTRUSTED_MESSAGE, fetch.failure_detail(e)) from e
        raise ToolError("TOOL_DOWNLOAD_FAILED", "yt-dlp could not be downloaded", fetch.failure_detail(e)) from e
    expected = None
    for line in sums.splitlines():
        parts = line.split()
        if len(parts) == 2 and parts[1].lstrip("*") == asset and re.fullmatch(r"[0-9a-fA-F]{64}", parts[0]):
            expected = parts[0].lower()
    if expected is None:
        raise ToolError("TOOL_CHECKSUM_MISMATCH", "the yt-dlp release lists no checksum for this computer's program")
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.parent / f".yt-dlp.{os.getpid()}.{os.urandom(6).hex()}"
    try:
        try:
            fetch.download(base + asset, tmp, sha256=expected, size=None, hosts=YTDLP_HOSTS, max_bytes=YTDLP_MAX_BYTES,
                           progress=progress, cancelled=cancelled)
        except fetch.ToolInstallError as e:
            raise ToolError(e.code, e.message.replace("the download", "the yt-dlp download"), e.detail) from e
        os.chmod(tmp, 0o755)  # verified: only now is it made executable
        from .tools import _strip_quarantine

        _strip_quarantine(tmp)
        if tool_version([str(tmp)]) is None:
            raise ToolError("TOOL_UNUSABLE", "the downloaded yt-dlp does not run on this computer, so it was not installed")
        os.replace(tmp, dest)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise
    log.info("installed managed yt-dlp %s", tag)


def install_ytdlp(progress=None, cancelled=None) -> None:
    """The video downloader's first part (tools.py): the latest release into the tools folder."""
    _download_ytdlp(managed_ytdlp_path(), progress=progress, cancelled=cancelled)


def resolve_ytdlp(download: bool = False) -> tuple[str, bool] | None:
    """(path, managed). Env override, managed binary, PATH. With `download`, the latest release is
    installed when nothing else exists (only `POST /tools/update` asks for that; a capture never does)."""
    env = os.environ.get("AO_YTDLP_BIN")
    if env:
        return env, False
    managed = managed_ytdlp_path()
    if managed.is_file():
        return str(managed), True
    found = shutil.which("yt-dlp")
    if found:
        return found, False
    if not download:
        return None
    _download_ytdlp(managed)
    return str(managed), True


def gallerydl_cmd() -> tuple[list[str], dict[str, str]] | None:
    """(argv, extra environment) for gallery-dl: `AO_GALLERYDL_BIN`, else the app's own copy; None when neither."""
    env = os.environ.get("AO_GALLERYDL_BIN")
    if env:
        return [env], {}
    from .tools import gallerydl_env, gallerydl_lib

    lib = gallerydl_lib()
    if lib is None:
        return None
    return [sys.executable, "-m", "gallery_dl"], gallerydl_env(lib)


def tool_version(argv: list[str]) -> str | None:
    try:
        r = subprocess.run([*argv, "--version"], capture_output=True, text=True, timeout=30, env=child_env())
    except (OSError, subprocess.TimeoutExpired):
        return None
    if r.returncode != 0:
        return None
    lines = r.stdout.strip().splitlines()
    return lines[0].strip() if lines else None


def ytdlp_version() -> str | None:
    r = resolve_ytdlp(download=False)
    return tool_version([r[0]]) if r else None


def gallerydl_version() -> str | None:
    cmd = gallerydl_cmd()
    if cmd is None:
        return None
    from .tools import run_version

    return run_version([*cmd[0], "--version"], cmd[1])


def update_tools() -> dict:
    """`POST /tools/update`: updates the managed yt-dlp; others are reported unchanged."""
    r = resolve_ytdlp(download=False)
    if r is None:
        _download_ytdlp(managed_ytdlp_path())
        r = (str(managed_ytdlp_path()), True)
        old = None
    else:
        old = tool_version([r[0]])
    path, managed = r
    if managed and old is not None:
        try:
            p = subprocess.run([path, "--update-to", "stable"], capture_output=True, text=True, timeout=600, env=child_env())
        except (OSError, subprocess.TimeoutExpired) as e:
            raise ToolError("TOOL_UPDATE_FAILED", "yt-dlp could not be updated", type(e).__name__) from e
        if p.returncode != 0:
            raise ToolError("TOOL_UPDATE_FAILED", "yt-dlp could not be updated", redact("\n".join((p.stderr or p.stdout).splitlines()[-5:])))
    new = tool_version([path])
    log.info("tools update: yt-dlp managed=%s %s -> %s", managed, old, new)
    return {
        "ytDlp": {"old": old, "new": new, "managed": managed},
        "galleryDl": {"version": gallerydl_version(), "pinned": True},
    }


# ---------- arguments ----------


def _on(site: str, url: str) -> bool:
    host = urlsplit(url).hostname or ""
    return host == site or host.endswith(f".{site}")


def _on_tiktok(url: str) -> bool:
    return _on("tiktok.com", url)


def build_ytdlp_args(url: str, out: str, params: dict, js_runtime: str | None = None, ffmpeg: str | None = None) -> list[str]:
    args = [
        "--ignore-config", "--newline", "--no-color",
        "-o", os.path.join(out, "%(id)s.%(ext)s"),
        "--write-info-json", "--write-thumbnail", "--no-overwrites",
        "--sleep-requests", "2", "--sleep-interval", "3", "--max-sleep-interval", "8",
        "--retries", "3",
    ]
    if params.get("archiveFile"):
        args += ["--download-archive", params["archiveFile"]]
    if params.get("flatList"):
        args += ["--flat-playlist", "--no-clean-info-json"]  # cleaned by _clean_lists (FR-1006)
        # YouTube's lists give no date but "3 weeks ago": asked for as a rough one (the library's date limits use it).
        args += ["--extractor-args", "youtubetab:approximate_date"]
    else:
        # One post is asked for: an address that names a list as well (`watch?v=…&list=…`) gives its one video, and one filmed
        # with several cameras one view (FR-1026). A post that holds several videos keeps them all.
        args.append("--no-playlist")
    if _on_tiktok(url) and not params.get("flatList"):
        # A short link may lead to a whole profile. No post of TikTok's is a list: of a list only its own info JSON comes.
        args += ["--playlist-items", "0"]
    if params.get("maxItems"):
        args += ["--playlist-end", str(int(params["maxItems"]))]
    if params.get("dateAfter"):
        args += ["--dateafter", params["dateAfter"]]
    if params.get("dateBefore"):
        args += ["--datebefore", params["dateBefore"]]
    if params.get("metadataOnly"):
        args.append("--skip-download")
    if params.get("includeComments"):
        args.append("--write-comments")
    if params.get("cookiesFromBrowser"):
        args += ["--cookies-from-browser", params["cookiesFromBrowser"]]
    enumeration = bool(params.get("flatList") or params.get("metadataOnly"))
    quality = params.get("quality") or (DEFAULT_QUALITY if ffmpeg else READY_MADE)
    if not enumeration:
        args += ["-f", TIKTOK_FORMATS.get(quality, "b") if _on_tiktok(url) else QUALITY_FORMATS[quality]]
        if quality in QUALITY_SORT:
            args += ["-S", QUALITY_SORT[quality]]
        args += QUALITY_EXTRA_ARGS.get(quality, [])
        if quality in QUALITY_SORT:
            # Above 1080p the sort gives a VP9 picture with AAC sound, which would be joined into .mkv,
            # a file the app cannot play; mp4 always.
            args += ["--merge-output-format", "mp4"]
    if not enumeration:
        # No caption yet: yt-dlp fetches them before the video, and one refused would end the run with nothing saved. They
        # are only listed in the info JSON (without --write-subs TikTok's are not); _fetch_captions gets them (FR-1025).
        args += ["--write-subs", "--sub-langs", "-all"]
        # An ffmpeg that cannot start ends the run before the download; without this, picture and sound stay two files.
        # Not for Instagram: a post there may have several parts, and one that fails (a picture does) would end the run
        # before the others are saved; run() looks for the tool's warning instead.
        if not _on("instagram.com", url):
            args.append("--abort-on-error")
        # A stream that is live now would keep the job until it ends: nothing is saved of it.
        args += ["--match-filters", "!is_live"]
        # A video whose pieces could not all be fetched fails; it is never stored cut short.
        args.append("--abort-on-unavailable-fragments")
    if ffmpeg:
        args += ["--ffmpeg-location", ffmpeg]
    if js_runtime:
        # Named explicitly (ADR 0014, R133): yt-dlp needs a JavaScript runtime for YouTube.
        args += ["--js-runtimes", f"deno:{js_runtime}"]
    return [*args, "--", url]


# The longest the second run of a download, for the captions, may take: at the start, for each caption, and at most.
CAPTIONS_SEC = (60.0, 5.0, 300.0)
# A caption's name that --sub-langs takes as it stands (it reads patterns, lists and "all").
_CAPTION_NAME_RE = re.compile(r"(?!all$)[A-Za-z0-9][A-Za-z0-9_-]*")


def original_caption(info: object) -> str | None:
    """The name of the automatic caption in the language that is spoken (YouTube: `en-orig`), or None. The others are
    machine translations (`tlang` in their address). A dubbed video has one for each of its sound tracks: the video's
    own language goes first."""
    captions = info.get("automatic_captions") if isinstance(info, dict) else None
    if not isinstance(captions, dict):
        return None
    own = str(info.get("language") or "").split("-")[0]
    spoken = [name for name, forms in captions.items() if _CAPTION_NAME_RE.fullmatch(name) and isinstance(forms, list)
              and forms and isinstance(forms[0], dict) and "tlang=" not in str(forms[0].get("url"))]
    return min(spoken, key=lambda n: (n.split("-")[0] != own, not n.endswith("-orig")), default=None)


def captions_to_fetch(info: object) -> list[str]:
    """The names of the captions the author gave, in every language, then of the automatic one in the language that is
    spoken; never a live chat (it lasts as long as the stream), nor YouTube's machine translations (about 157 for one
    video; it refuses them after a few)."""
    given = info.get("subtitles") if isinstance(info, dict) else None
    names = [n for n in (given if isinstance(given, dict) else ()) if n != "live_chat" and _CAPTION_NAME_RE.fullmatch(n)]
    spoken = original_caption(info)
    return names if spoken is None or spoken in names else [*names, spoken]


def _fetch_captions(ctx: JobContext, cmd: list[str], out: Path, url: str) -> None:
    """After a finished download, by a run of its own: the captions. It reads the first run's info JSON, so it asks for no
    page again. A caption that is refused, late or missing leaves the download as it is (FR-1025); a cancel ends the job,
    as at any other moment."""
    start, each, most = CAPTIONS_SEC
    for info in sorted(out.glob("*.info.json")):
        try:
            names = captions_to_fetch(json.loads(info.read_text(encoding="utf-8")))
            if not names:
                continue
            proc = ctx.popen([
                *cmd, "--ignore-config", "--newline", "--no-color", "-o", os.path.join(out, "%(id)s.%(ext)s"),
                "--ignore-errors", "--no-overwrites", "--skip-download", "--write-subs", "--write-auto-subs", "--sub-langs", ",".join(names),
                # TikTok's lie on its file servers, often dozens: no pause between them.
                *([] if _on_tiktok(url) else ["--sleep-subtitles", "2"]), "--retries", "3", "--load-info-json", str(info),
            ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL)
            late = threading.Timer(min(start + each * len(names), most), kill_tree, [proc])
            late.start()
            try:
                rc = ctx.wait(proc)
            finally:
                late.cancel()
            stem = info.name.removesuffix("info.json")
            came = sum(any(p.name.startswith(f"{stem}{n}.") for p in out.iterdir()) for n in names)
            log.info("capture job %s captions rc=%s kept=%d of %d", ctx.job.id, rc, came, len(names))
        except (OSError, ValueError) as e:
            log.warning("capture job %s captions: %s", ctx.job.id, type(e).__name__)


def _gdl_date(d: str, plus_days: int = 0) -> str:
    day = datetime.date(int(d[:4]), int(d[4:6]), int(d[6:])) + datetime.timedelta(days=plus_days)
    return f"datetime({day.year}, {day.month}, {day.day})"


_HIGHLIGHTS_LIST = re.compile(r"instagram\.com/[^/]+/highlights/?$")


def build_gallerydl_args(url: str, out: str, params: dict) -> list[str]:
    args = ["--config-ignore", "--write-metadata", "-D", out]
    if not params.get("flatList"):
        # Before every file, also one that is not downloaded: a list downloads none (FR-1035). The tool's own pause
        # between its requests to the platform (6 to 12 seconds for Instagram) stays as it is, for a list too.
        args += ["--sleep", "3-8"]
    # The tool keeps what it learned about a person without an end, and answers every later list from there, in a file of
    # its own outside the job's folder: nothing is kept for a later run, and there is no file at all (FR-1033).
    args += ["-o", "user-cache=memory", "-o", "cache.file=:memory:"]
    if params.get("archiveFile"):
        args += ["--download-archive", params["archiveFile"]]
    # Dates and the number are asked of whole posts: --filter and --range look at their pictures one by one (FR-1035).
    filters = []
    if params.get("dateAfter"):
        # Posts and reels are listed newest first, pinned ones before them whatever their age: the list is read no
        # further than the first post that is too old and not pinned.
        filters.append(f"(date >= {_gdl_date(params['dateAfter'])} or (not pinned and abort()))")
    if params.get("dateBefore"):
        filters.append(f"date < {_gdl_date(params['dateBefore'], 1)}")  # inclusive, like yt-dlp --datebefore
    # The date the tool gives a highlight is the time the signed-in person last watched it, so it is asked for no date
    # then, and for no number either (it would be counted before the dates): the app looks at both itself.
    if not (filters and _HIGHLIGHTS_LIST.search(url)):
        if filters:
            args += ["--post-filter", " and ".join(filters)]
        if params.get("maxItems"):
            args += ["--post-range", f"1-{int(params['maxItems'])}"]
    if params.get("metadataOnly"):
        args.append("--no-download")
    if params.get("cookiesFromBrowser"):
        args += ["--cookies-from-browser", params["cookiesFromBrowser"]]
    return [*args, "--", url]


def validate_params(url: str, params: dict) -> str | None:
    """An error message, or None when the request is acceptable."""
    try:
        parts = urlsplit(url)
    except ValueError:
        return "input must be an http(s) URL"
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return "input must be an http(s) URL"
    if params.get("tool", "yt-dlp") not in TOOLS:
        return "params.tool must be yt-dlp or gallery-dl"
    b = params.get("cookiesFromBrowser")
    if b is not None and b not in BROWSERS:
        return "params.cookiesFromBrowser is not a supported browser"
    a = params.get("archiveFile")
    if a is not None and (not isinstance(a, str) or not os.path.isabs(a)):
        return "params.archiveFile must be an absolute path"
    for k in ("flatList", "metadataOnly", "includeComments"):
        if k in params and not isinstance(params[k], bool):
            return f"params.{k} must be a boolean"
    q = params.get("quality")
    if q is not None and (q not in QUALITY_FORMATS or params.get("tool", "yt-dlp") != "yt-dlp"):
        return "params.quality must be best, 1080p, 720p, audio or ready (yt-dlp only)"
    m = params.get("maxItems")
    if m is not None and (isinstance(m, bool) or not isinstance(m, int) or m < 1):
        return "params.maxItems must be a positive integer"
    for k in ("dateAfter", "dateBefore"):
        v = params.get(k)
        if v is not None:
            if not isinstance(v, str) or not DATE_RE.match(v):
                return f"params.{k} must be YYYYMMDD"
            try:
                datetime.datetime.strptime(v, "%Y%m%d")
            except ValueError:
                return f"params.{k} is not a real date"
    return None


# ---------- job ----------

_PCT = re.compile(r"^\[download\]\s+(\d+(?:\.\d+)?)%")
_ITEM = re.compile(r"Downloading (?:item|video) (\d+) of (\d+)")
_SKIP_SUFFIXES = (".part", ".ytdl", ".temp", ".tmp")


COMMENTS_SUFFIX = ".comments.json"


def _list_outputs(out: Path, tool: str, archive: str | None) -> tuple[list[str], list[str], list[str]]:
    files, infos, comments = [], [], []
    if not out.exists():
        return files, infos, comments
    for p in sorted(out.rglob("*")):
        if not p.is_file() or p.name.endswith(_SKIP_SUFFIXES) or ".part-Frag" in p.name:
            continue
        if archive and os.path.abspath(p) == os.path.abspath(archive):
            continue
        if p.name.endswith(COMMENTS_SUFFIX):
            comments.append(str(p))
            continue
        is_info = p.name.endswith(".info.json") if tool == "yt-dlp" else p.suffix == ".json"
        (infos if is_info else files).append(str(p))
    return files, infos, comments


# What a picture's first bytes say it is.
_PICTURE_STARTS = [(re.compile(start, re.S), ending) for start, ending in (
    (rb"\xff\xd8\xff", "jpg"), (rb"RIFF....WEBP", "webp"), (rb"\x89PNG", "png"), (rb"GIF8", "gif"),
    (rb"....ftypavi[fs]", "avif"), (rb"....ftyp(hei[cx]|mif1)", "heic"))]


def _name_thumbnails(out: Path) -> None:
    """TikTok's picture addresses end in `.image`, and yt-dlp names the thumbnail so: it gets its true ending (FR-1027)."""
    for p in out.glob("*.image"):
        try:
            with p.open("rb") as f:
                head = f.read(12)
            for start, ending in _PICTURE_STARTS:
                if start.match(head):
                    p.rename(p.with_suffix(f".{ending}"))
                    break
        except OSError as e:
            log.warning("a thumbnail kept its name: %s", type(e).__name__)


# yt-dlp's warning when picture and sound stay two files because ffmpeg cannot start.
_NOT_JOINED = "merging of multiple formats but ffmpeg is not installed"
# After these a download never counts as partial, whatever was written.
DOWNLOAD_FAILS_ALWAYS = ("NETWORK_LOST", "DISK_FULL", "TOOL_NOT_INSTALLED")
_MEDIA_SUFFIXES = {".mp4", ".m4v", ".mov", ".mkv", ".webm", ".avi", ".flv", ".3gp", ".ts", ".mpg", ".mpeg",
                   ".mp3", ".m4a", ".aac", ".opus", ".ogg", ".oga", ".wav", ".flac", ".weba"}
_UNJOINED_RE = re.compile(r"\.f[^.]+\.[^.]+$")  # abc.f137.mp4, abc.fhls-720p.mp4: one stream, not yet joined


def _is_finished_media(path: str) -> bool:
    """A video or audio file that is not an unjoined stream (`.part` and `.ytdl` files are never listed)."""
    name = Path(path).name
    if ".temp." in name or ".part" in name or name.endswith(".ytdl"):  # a join or download still in progress
        return False
    return Path(name).suffix.lower() in _MEDIA_SUFFIXES and not _UNJOINED_RE.search(name)


# What yt-dlp takes out of an info JSON it cleans (`YoutubeDL.sanitize_info`, the same from 2024.12.23 to 2026.11.23),
# but for `entries`, the posts of a list; and what a post in a list can carry besides: request headers and cookies.
_PRIVATE_KEYS = frozenset({
    "requested_downloads", "requested_formats", "requested_subtitles", "requested_entries", "filepath", "_filename",
    "filename", "infojson_filename", "original_url", "playlist_autonumber", "_format_sort_fields", "http_headers", "cookies",
})


def _cleaned(value: object) -> object:
    if isinstance(value, dict):
        return {k: _cleaned(v) for k, v in value.items() if v is not None and not k.startswith("__") and k not in _PRIVATE_KEYS}
    return [_cleaned(v) for v in value] if isinstance(value, list) else value


def _rewrite_json(path: Path, value: object) -> None:
    """Replaces a JSON file in one step (`.tmp` files are never listed)."""
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(value), encoding="utf-8")
    os.replace(tmp, path)


# A list that ended early although the tool reports success (both are only warnings to it, in the same words from 2024.12.23
# to 2026.11.23): a page that stayed empty, or posts in a form the tool cannot read.
_SHORT_LIST_RE = re.compile(r"Incomplete data received(?!\. Retrying)|Unsupported lockup view model content type")
# YouTube's 429 for a post, told only in a warning (the captions and the preview picture are not the post).
_LIMITED_WARNING_RE = re.compile(r"^WARNING:(?!.*(?:subtitles|thumbnail)).*HTTP Error 429", re.M)


def _clean_lists(out: Path) -> int | None:
    """Cleans each info JSON of a list as yt-dlp cleans every other one and keeps its posts. Gives how many posts there are;
    None when no file holds a list of posts at all."""
    posts = None
    for p in sorted(out.rglob("*.info.json")):
        try:
            info = json.loads(p.read_text(encoding="utf-8"))
        except ValueError:  # cut off while it was written: nothing can be read from it
            continue
        entries = info.get("entries") if isinstance(info, dict) else None
        if isinstance(entries, list):
            posts = (posts or 0) + sum(isinstance(e, dict) for e in entries)
        _rewrite_json(p, _cleaned(info))
    return posts


def _without_comments(value: object) -> object:
    """The same without any list named `comments`, at every level (a number of that name is a count and stays)."""
    if isinstance(value, dict):
        return {k: _without_comments(v) for k, v in value.items() if not (k == "comments" and isinstance(v, list))}
    return [_without_comments(v) for v in value] if isinstance(value, list) else value


def _take_out_comments(out: Path, wanted: bool) -> None:
    """Takes people's comments out of every info JSON of yt-dlp (FR-1007): the tool sends them for some sites whether they
    were asked for or not. Asked for (`wanted`), a post's comments go to `<id>.comments.json` next to it; otherwise nothing
    of them is kept."""
    for p in sorted(out.rglob("*.info.json")):
        try:
            info = json.loads(p.read_text(encoding="utf-8"))
        except ValueError:  # cut off while it was written: nothing can be read from it
            continue
        rest = _without_comments(info)
        if rest == info:
            continue
        if wanted and isinstance(info, dict) and isinstance(info.get("comments"), list):
            _rewrite_json(p.with_name(p.name[: -len(".info.json")] + COMMENTS_SUFFIX), info["comments"])
        _rewrite_json(p, rest)


def run(job: Job, ctx: JobContext) -> dict:
    params = job.params
    tool = params.get("tool", "yt-dlp")
    out = Path(job.output)
    out.mkdir(parents=True, exist_ok=True)
    log.info("capture job %s tool=%s url=%s", job.id, tool, strip_url(job.input))
    from . import tools
    from .tools import deno_path, not_installed

    extra_env: dict[str, str] = {}
    if tool == "yt-dlp":
        resolved = resolve_ytdlp(download=False)
        if resolved is None:
            raise not_installed("video-downloader")
        ffmpeg = tools.which("ffmpeg")
        downloads = not (params.get("flatList") or params.get("metadataOnly"))
        if ffmpeg is None and downloads and params.get("quality") not in (None, *QUALITY_WITHOUT_FFMPEG):
            raise not_installed("ffmpeg")
        cmd = [resolved[0]]
        version = tool_version(cmd)
        argv = [*cmd, *build_ytdlp_args(job.input, str(out), params, js_runtime=deno_path(), ffmpeg=ffmpeg)]
    else:
        g = gallerydl_cmd()
        if g is None:
            raise not_installed("image-downloader")
        cmd, extra_env = g
        version = gallerydl_version()
        argv = [*cmd, *build_gallerydl_args(job.input, str(out), params)]

    with tempfile.TemporaryFile(mode="w+", encoding="utf-8", errors="replace", dir=ctx.workdir) as errf:
        proc = ctx.popen(argv, stdout=subprocess.PIPE, stderr=errf, stdin=subprocess.DEVNULL,
                         text=True, encoding="utf-8", errors="replace", bufsize=1, extra_env=extra_env)
        assert proc.stdout is not None
        item, items = 1, 1
        for line in proc.stdout:
            m = _ITEM.search(line)
            if m:
                item, items = int(m.group(1)), max(1, int(m.group(2)))
                continue
            m = _PCT.match(line.strip())
            if m:
                ctx.progress(min(0.99, ((item - 1) + float(m.group(1)) / 100) / items))
        rc = ctx.wait(proc)
        errf.seek(0)
        stderr = errf.read()

    if tool == "yt-dlp" and downloads and _NOT_JOINED in stderr:
        raise not_installed("ffmpeg")
    if tool == "yt-dlp" and downloads and rc == 0 and any(_is_finished_media(str(f)) for f in out.iterdir()):
        _fetch_captions(ctx, cmd, out, job.input)
    comments_wanted = bool(params.get("includeComments"))
    is_list = tool == "yt-dlp" and bool(params.get("flatList"))
    posts = _clean_lists(out) if is_list else None
    if tool == "yt-dlp":
        _take_out_comments(out, comments_wanted)
        _name_thumbnails(out)
    files, infos, comments = _list_outputs(out, tool, params.get("archiveFile"))
    meta = {"files": files, "infoJson": infos, "comments": comments, "tool": tool, "toolVersion": version, "partial": False}
    if comments_wanted and tool != "yt-dlp":
        meta["commentsUnsupported"] = True
    enumeration = bool(params.get("flatList") or params.get("metadataOnly"))
    # A list that came without its posts, or shorter than the tool should have made it, is told by no exit code.
    unread = is_list and rc == 0 and (posts is None or _SHORT_LIST_RE.search(stderr) is not None)
    if rc != 0 or unread:
        code = "EXTRACTOR_ERROR" if unread else map_error(stderr)
        # yt-dlp tells YouTube's refusal of one video only as a warning; its ERROR line names no reason.
        if tool == "yt-dlp" and code == "EXTRACTOR_ERROR" and _LIMITED_WARNING_RE.search(stderr):
            code = "RATE_LIMITED"
        detail = redact("\n".join(stderr.strip().splitlines()[-20:]))
        if tool == "yt-dlp" and not enumeration:
            # Info JSON and the thumbnail are written before the picture and sound, so they
            # prove nothing. A lost connection, a full disk or a vanished ffmpeg always fails; any other
            # failure is partial only when a finished video or audio file was written.
            keep = code not in DOWNLOAD_FAILS_ALWAYS and any(_is_finished_media(f) for f in files)
        elif is_list:
            keep = bool(posts)  # nothing listed: the list failed, with its own reason
        else:
            # Asked for a list or for details, only a details file is an answer (FR-1028).
            keep = bool(infos if enumeration else files)
        if keep:
            log.warning("capture job %s partial code=%s", job.id, code)
            meta.update(partial=True, errorCode=code, errorDetail=detail)
        else:
            # ffmpeg went away while the job ran, or it is missing and no ready-made file is offered in place of the default quality.
            no_ready_made = tool == "yt-dlp" and ffmpeg is None and not params.get("quality") and "Requested format is not available" in stderr
            if code == "TOOL_NOT_INSTALLED" or no_ready_made:
                raise not_installed("ffmpeg")
            raise JobError(code, f"{tool} failed ({code})", detail, platform_reason=platform_reason(stderr) if code in PLATFORM_REASON_CODES else None)
    log.info("capture job %s finished files=%d", job.id, len(files))
    return {"output": str(out), "meta": meta}
