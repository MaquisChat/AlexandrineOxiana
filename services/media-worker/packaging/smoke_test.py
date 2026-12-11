"""Smoke test of the packaged worker (run by `node apps/desktop/scripts/build-sidecars.mjs --smoke`).

Starts the packaged `ao-worker` the way the desktop shell will (one executable, a clean
environment, token and port in the environment, ready line on stdout) from a temporary folder,
twice:

1. **No tools**: PATH is an empty folder, the models folder is empty. The worker must start,
   answer /health, make image proxies (HEIC via pillow-heif, DNG via rawpy), and report OCR,
   video proxies and transcription as clear failures instead of crashing.
2. **Tools supplied**: ffmpeg, ffprobe and tesseract from this machine are linked into
   `$AO_TOOLS_DIR/bin`, which is put first on PATH (what the tools manager will do), and the
   `tiny` speech model is in `$AO_MODELS_DIR`. Video proxy, OCR and transcription must work.

On macOS separate artifact removal and catalogue checks use the shell's external-folder descriptor
format and identities read with Darwin's native APIs. They require no installed model or download.

Outputs are checked independently of what the worker reports about them: image proxies are
decoded with Pillow (format, size, not blank), the video proxy is probed and fully decoded with
the supplied ffprobe/ffmpeg, the transcript must contain words of the clip with valid timings.

Each run ends with SIGTERM (in run 2 while a job is running); the worker and every process it
started must be gone afterwards. A worker is also stopped if the test itself fails.

In run 2, while that worker runs, `ao-worker --one-job` (one transcription in a process of its own, FR-828 point 4)
is checked as the engine will use it, a second copy of the program beside the worker: (a) the clip with the `tiny`
model gives `accepted`, progress and one `done` with the texts, exit 0; (b) a clip of more than ten minutes made here
from the clip repeated, killed with SIGKILL (i) 1 s after the start (while starting: the model's load or the
decoding), (ii) right after the first progress frame of the recognition, (iii) in a new run 3 s after that frame
(still recognising), ends within 2 s each time; for (ii) and (iii) the check fails when that frame has not come within
120 s or when the helper ended by itself before the kill (a clip too short); (c) started from
a small parent process that is then SIGKILLed, it is gone within 3 s (its life line; on Linux also
PR_SET_PDEATHSIG); (d) the worker still answers /health after every kill. In (a), (b) and (c), on every system, the
pid in the helper's `accepted` frame must be the pid of the process that was started (a launcher that ran the helper
in a child process would fail here; a kill (i) that comes before `accepted` has nothing to compare). A helper that
ends without its last frame fails its check at once (the end of its output is the signal). One line starting
`one-job:` gives the measured numbers, and `n/a` for anything not measured (the CI run summaries show it).

Network: every proxy variable points at a local "sentinel" that refuses (HTTP 403) and records
each request. Nothing may be requested while starting and answering /health, nor while
transcribing with the model on disk. The only download is that of the `tiny` model, done before
any worker starts (needs `huggingface_hub`, so run this script with the build venv's Python).
No record is thrown away: any request during the whole life of each worker (and of the one-job
helpers beside run 2's worker) fails the run. The worker never downloads a speech model by itself
(a missing model is TOOL_NOT_INSTALLED), so run 1's transcription without a model may make none.

The voice filter's library, onnxruntime, would write a device id and files and send a usage report
about 9 s after its import unless the program switches it off (FR-872; the smoke test does not set
the switch for the program). So: run 2's worker stays alive at least 25 s after its first
transcription was submitted, and no request may come in that time (the seconds really watched are
reported, and fewer than 25 fail); the self-check runs with the proxy variables at a sentinel of its
own, and any request during its life fails the run; after the self-check, each worker and the
one-job checks (each with a fresh HOME and TMPDIR of its own), none of its files (`deviceid`,
`onnxruntime.db`, `.ses`, folders `Microsoft`, `.onnxruntime`) may be under the program's HOME and
TMPDIR; and on macOS and Linux nothing may be new or changed in the real user's folders it may use
when it ignores HOME (`~/Library/Caches`, `~/.cache`, `~/Library/Application Support`:
`Microsoft/DeveloperTools/.onnxruntime`; `.ses` in the temp folder and /tmp), listed before the
first program starts and after the last has ended.

`--telemetry-control` (CI passes it) runs the control FIRST, before the program: onnxruntime alone in
this Python WITHOUT the switch, a fresh HOME and TMPDIR, its life bounded by its own watchdog (gone
within 3 s of its start; the parent waits at most 5 s for its line). It looks where the library
wrote: its fresh HOME and TMPDIR, the listed real places, and every file named like the library's
that is new or changed under the real `~/Library/Caches`, `~/Library/Application Support`, `~/.cache`,
the temp folders and /tmp (a bounded walk; a file it finds counts only when the walk before the child
was complete or had listed that file's folder). The program's file checks then also look at exactly those
places. The run FAILS when the control was not in time, when the listed places changed between the
start and the control (something else writes there), or when the control saw no file or could not load
onnxruntime (the file checks would prove nothing on this system). The smoke test removes nothing outside
its own temporary folders: what the control's child left elsewhere is reported (a line starting
`telemetry control left outside its own folders:`) and stays. One line starting
`telemetry:` sums it up (the CI run summaries show it).

Every acceptance check is required: a missing fixture, model or tool FAILS the run, unless it is
named in `--allow-missing` (model, clip, dng, ffmpeg, tesseract), which turns that absence into a
reported skip. gallery-dl is not inside the worker (R152); run 1 checks that captures needing it or
yt-dlp name the missing tool, and `--gallery-dl-wheel <pinned wheel>` (optional) also runs a
downloaded gallery-dl on the bundle's Python. Exit code 0 when every required check passed. `--report` writes the results as JSON.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import math
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
DOWNLOADED = REPO / "tests" / "fixtures" / "downloaded"
SPEECH_CLIP = DOWNLOADED / "librispeech-voices-sp0307-sg0042.wav"
DNG_FILE = DOWNLOADED / "canon-eos-5d-mark-iii-14bit.dng"
# The clip says "I had that curiosity beside me at this moment." The tiny model must get at least
# two of these words right.
CLIP_WORDS = ("curiosity", "beside", "moment")
TOKEN = "smoke-" + os.urandom(16).hex()
DIRECT = urllib.request.build_opener(urllib.request.ProxyHandler({}))  # our own requests never use a proxy
ABSENCES = ("model", "clip", "dng", "ffmpeg", "tesseract")


class Results:
    def __init__(self, allow_missing: set[str]) -> None:
        self.checks: list[dict] = []
        self.info: dict = {}
        self.allow_missing = allow_missing
        # FR-872: where the control saw the library write (paths relative to its fresh HOME and TMPDIR, real paths);
        # the program's file checks look there too.
        self.revealed: dict[str, list[str]] = {"home": [], "tmp": [], "real": []}

    def check(self, name: str, ok: bool, detail: object = None) -> bool:
        self.checks.append({"name": name, "status": "pass" if ok else "fail", "detail": detail})
        print(f"  {'PASS' if ok else 'FAIL'} {name}" + (f" — {detail}" if detail not in (None, "") else ""), flush=True)
        return ok

    def missing(self, name: str, what: str, reason: str) -> None:
        """A check that could not run because `what` is absent: a failure unless allowed."""
        if what in self.allow_missing:
            self.checks.append({"name": name, "status": "skipped", "detail": f"{reason} (allowed by --allow-missing {what})"})
            print(f"  SKIP {name} — {reason} (allowed by --allow-missing {what})", flush=True)
        else:
            self.check(name, False, f"{reason}; name it in --allow-missing to skip this check")

    @property
    def failed(self) -> list[str]:
        return [c["name"] for c in self.checks if c["status"] == "fail"]


# ---------- network sentinel ----------


class Sentinel:
    """A local HTTP proxy that records every request it receives (any method, a garbled line, a TLS hello) and then
    refuses it (403, or the server's own 400 or 501). No record is ever thrown
    away (FR-872): `take()` returns the records since the last take, and `unexpected()` gives every record of the
    sentinel's whole life (no request is expected)."""

    def __init__(self) -> None:
        self.log: list[tuple[float, str]] = []  # (time.monotonic(), "METHOD target"), every request ever made
        self.cursor = 0  # the records before this index were returned by take()
        self.lock = threading.Lock()
        outer = self

        class H(BaseHTTPRequestHandler):
            timeout = 2  # a request without a line end (a TLS hello) is recorded, then dropped after this

            def handle(self) -> None:
                # Every request is recorded before it is refused, whatever its method or form: its first line, looked
                # at without taking it ("METHOD target" when it reads as one, else the raw bytes).
                try:
                    head = self.connection.recv(512, socket.MSG_PEEK)
                except OSError:
                    head = b""
                first = head.split(b"\n", 1)[0].rstrip(b"\r")
                words = first.split()
                if len(words) >= 2 and all(33 <= b < 127 for b in words[0] + words[1]):
                    record = f"{words[0].decode()} {words[1].decode()}"
                else:
                    record = f"unparsed {first[:120]!r}" if first else "(connection, no bytes)"
                with outer.lock:
                    outer.log.append((time.monotonic(), record))
                super().handle()

            def _refuse(self) -> None:
                self.send_response(403, "blocked by smoke test")
                self.send_header("Content-Length", "0")
                self.send_header("Connection", "close")
                self.end_headers()
                self.close_connection = True

            do_CONNECT = do_GET = do_HEAD = do_POST = _refuse  # noqa: N815

            def log_message(self, *a) -> None:  # noqa: ANN002
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def take(self) -> list[str]:
        """The records since the last take (they stay for `unexpected()`)."""
        with self.lock:
            start, self.cursor = self.cursor, len(self.log)
            return [r for _, r in self.log[start:self.cursor]]

    def since(self, t: float) -> list[str]:
        """Every record made at or after the moment `t` (time.monotonic())."""
        with self.lock:
            return [r for when, r in self.log if when >= t]

    def unexpected(self) -> list[str]:
        """Every record of the sentinel's whole life."""
        with self.lock:
            return [r for _, r in self.log]

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()


# ---------- what the voice filter's library would do by itself (FR-872) ----------

# onnxruntime reports usage to an outside host unless ORT_DISABLE_TELEMETRY is set before its first import; the worker
# forces it (ao_worker/__init__.py, packaging/entry.py). The smoke test does NOT set it for the worker: the program
# must switch it off itself. "The files" the library writes when it is on:
TELEMETRY_FILE_NAMES = {"deviceid", "onnxruntime.db", ".ses"}
TELEMETRY_DIR_NAMES = {"Microsoft", ".onnxruntime"}
TELEMETRY_QUIET_S = 25  # run 2's worker lives at least this long after its first transcription began
# The control's child ends ITSELF at most this long after its start (its first sending attempt: ~9 s after the import),
# whatever happens: a watchdog started before its import (a real-time alarm, which the kernel delivers even while the
# interpreter is busy, and a timer that ends the process as a second line). The parent waits at most
# CONTROL_LINE_WAIT_S for the child's `imported` line, kills it then, and measures its life from its start.
CONTROL_KILL_S = 3
CONTROL_LINE_WAIT_S = 5
# Before each alarm: SIGALRM back to its default disposition and unblocked, so that a parent that ignores or blocks it
# (both are inherited through exec) cannot switch the alarm off.
ALARM_RESET = ("    signal.signal(signal.SIGALRM, signal.SIG_DFL)\n"
               "    signal.pthread_sigmask(signal.SIG_UNBLOCK, {signal.SIGALRM})\n")
CONTROL_WATCHDOG = (
    "import os, signal, threading\n"
    f"if hasattr(signal, 'setitimer'):\n{ALARM_RESET}    signal.setitimer(signal.ITIMER_REAL, {CONTROL_KILL_S - 0.5})\n"
    f"_watchdog = threading.Timer({CONTROL_KILL_S - 0.4}, os._exit, (3,))\n"
    "_watchdog.daemon = True\n"
    "_watchdog.start()\n"
)
CONTROL_BODY = "import onnxruntime\nprint('imported', flush=True)\nimport time\ntime.sleep(60)\n"
# Before the control, the library is loaded once WITH the switch (a cold disk or a first scan of its libraries would
# otherwise count against the control's bound); that load too ends itself 8 s after its start.
CONTROL_WARM_UP_S = 8
CONTROL_WARM_UP_WATCHDOG = (f"import signal\nif hasattr(signal, 'setitimer'):\n{ALARM_RESET}"
                            f"    signal.setitimer(signal.ITIMER_REAL, {CONTROL_WARM_UP_S})\n")
CONTROL_WARM_UP = CONTROL_WARM_UP_WATCHDOG + "import onnxruntime\n"
# The control's widened look (`control_roots()`): files with the library's names, at most this deep under each place,
# within this many seconds per walk.
CONTROL_WALK_DEPTH = 6
CONTROL_WALK_BUDGET_S = 5.0


def control_child() -> str:
    """The control's child: the watchdog first, then the library loaded WITHOUT the switch."""
    return CONTROL_WATCHDOG + CONTROL_BODY


def telemetry_files(*dirs: Path) -> list[str]:
    """The library's files and folders anywhere under `dirs`."""
    out = []
    for d in dirs:
        if d.is_dir():
            for p in d.rglob("*"):
                if (p.is_dir() and p.name in TELEMETRY_DIR_NAMES) or (not p.is_dir() and p.name in TELEMETRY_FILE_NAMES):
                    out.append(str(p))
    return sorted(out)


def real_home() -> Path:
    """The user's real home folder from the password database (not $HOME)."""
    import pwd

    return Path(pwd.getpwuid(os.getuid()).pw_dir)


def real_places() -> list[Path]:
    """Where the library may write when it ignores HOME and TMPDIR: its folder under the real home's caches, and
    `.ses` in the real temp folder and in /tmp."""
    home = real_home()
    dev = Path("Microsoft") / "DeveloperTools" / ".onnxruntime"
    return [home / "Library" / "Caches" / dev, home / ".cache" / dev, home / "Library" / "Application Support" / dev,
            Path(tempfile.gettempdir()) / ".ses", Path("/tmp") / ".ses"]


def real_listing(extra: list[Path] | tuple = ()) -> dict[str, tuple[int, int]]:
    """Path -> (modification time, size) of everything at and under `real_places()` and the places in `extra` (the
    real places the control revealed), on macOS and Linux only."""
    out: dict[str, tuple[int, int]] = {}
    if sys.platform not in ("darwin", "linux"):
        return out
    for place in [*real_places(), *extra]:
        for p in [place, *(place.rglob("*") if place.is_dir() and not place.is_symlink() else [])]:
            try:
                st = p.lstat()
            except OSError:
                continue
            out[str(p)] = (st.st_mtime_ns, st.st_size)
    return out


def listing_changes(before: dict, after: dict) -> list[str]:
    """What is new or changed in `after`."""
    return sorted(p for p, v in after.items() if before.get(p) != v)


def listing_differences(a: dict, b: dict) -> list[str]:
    """What is new, changed or gone between two listings."""
    return sorted(p for p in set(a) | set(b) if a.get(p) != b.get(p))


def darwin_user_dirs() -> list[Path]:
    """On macOS, the per-user temp and cache folders (`confstr`), which may differ from $TMPDIR."""
    out: list[Path] = []
    if sys.platform != "darwin":
        return out
    for name, number in (("CS_DARWIN_USER_TEMP_DIR", 65537), ("CS_DARWIN_USER_CACHE_DIR", 65538)):
        try:
            value = os.confstr(os.confstr_names.get(name, number))
        except (OSError, ValueError):
            value = None
        if value:
            out.append(Path(value))
    return out


def control_roots() -> list[Path]:
    """The real user's places the control's widened look walks: the real home's `Library/Caches`,
    `Library/Application Support` and `.cache`, the temp folders ($TMPDIR, the system's, on macOS the per-user temp and
    cache folders) and /tmp."""
    home = real_home()
    roots = [home / "Library" / "Caches", home / "Library" / "Application Support", home / ".cache"]
    roots += [Path(t) for t in (os.environ.get("TMPDIR"), tempfile.gettempdir()) if t]
    roots += [*darwin_user_dirs(), Path("/tmp")]
    out: list[Path] = []
    seen: set[str] = set()
    for r in roots:
        key = os.path.realpath(r)
        if key not in seen:
            seen.add(key)
            out.append(r)
    return out


def named_files(roots: list[Path], skip: Path) -> dict:
    """A bounded walk by name: every file named `deviceid`, `onnxruntime.db` or `.ses` under `roots` (path ->
    (modification time, size)), at most CONTROL_WALK_DEPTH folders down, within CONTROL_WALK_BUDGET_S; `skip` (the
    control's own fresh folders) is not entered. Also the folders seen, the folders that could not be read (named),
    and whether the walk was complete."""
    files: dict[str, tuple[int, int]] = {}
    dirs: set[str] = set()
    unreadable: set[str] = set()
    deadline = time.monotonic() + CONTROL_WALK_BUDGET_S
    complete = True
    skip_s = str(skip)
    for root in roots:
        if not root.is_dir():
            continue
        depth0 = str(root).rstrip(os.sep).count(os.sep)
        for dirpath, dirnames, filenames in os.walk(root, onerror=lambda e: unreadable.add(str(e.filename))):
            if time.monotonic() > deadline:
                complete = False
                break
            if dirpath == skip_s or dirpath.startswith(skip_s + os.sep):
                dirnames[:] = []
                continue
            dirs.add(dirpath)
            if dirpath.count(os.sep) - depth0 >= CONTROL_WALK_DEPTH:
                dirnames[:] = []
            for f in filenames:
                if f in TELEMETRY_FILE_NAMES:
                    q = os.path.join(dirpath, f)
                    try:
                        st = os.lstat(q)
                    except OSError:
                        continue
                    files[q] = (st.st_mtime_ns, st.st_size)
        if not complete:
            break
    return {"files": files, "dirs": dirs, "unreadable": sorted(unreadable), "complete": complete}


def control_env(home: Path, tmp: Path, proxy: str) -> dict:
    """The control child's environment, built from nothing: WITHOUT the switch, a fresh HOME, no XDG_CACHE_HOME, a fresh
    TMPDIR, every proxy variable at the control's sentinel."""
    env = {"PATH": os.environ.get("PATH", os.defpath), "HOME": str(home), "TMPDIR": str(tmp), "LANG": "C.UTF-8",
           "NO_PROXY": "", "no_proxy": ""}
    for k in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"):
        env[k] = proxy
    return env


def check_telemetry_files(res: Results, label: str, home: Path, tmp: Path) -> None:
    """None of the library's files under the program's HOME and TMPDIR: anywhere by name, and at exactly the places
    the control revealed under its own fresh HOME and TMPDIR (`res.revealed`)."""
    found = set(telemetry_files(home, tmp))
    for base, rels in ((home, res.revealed["home"]), (tmp, res.revealed["tmp"])):
        found.update(str(base / r) for r in rels if (base / r).exists() or (base / r).is_symlink())
    found = sorted(found)
    res.info.setdefault("telemetry", {}).setdefault("files", []).extend(found)
    res.check(f"{label}: none of the voice filter library's telemetry files (deviceid, onnxruntime.db, .ses, "
              f"Microsoft, .onnxruntime) under the program's HOME and TMPDIR, nor where the control wrote",
              not found, found or None)


def check_whole_life(res: Results, label: str, sentinel: Sentinel) -> None:
    left = sentinel.unexpected()
    res.info.setdefault("telemetry", {}).setdefault("unexpected", []).extend(left)
    res.check(f"{label}: no network request by the worker, its helpers or their libraries during the worker's whole "
              f"life", not left, left or None)


def telemetry_control(first: dict) -> dict:
    """The control (`--telemetry-control`), run FIRST, before the program: onnxruntime alone, in this Python, WITHOUT
    the switch (`control_env`), its life bounded by its own watchdog (`control_child`). Says WHERE the files appeared:
    in its fresh HOME and TMPDIR, at the listed real places (listed in full), and where the widened look
    (`control_roots`, `named_files`) finds a file with the library's names that is new or changed during the child's
    life, but only with proof: the walk before the child was complete or had listed that file's folder. A walk-found
    file without that proof counts for nothing. It removes nothing outside its own temporary folder: what its child
    left elsewhere is reported (`leftOutside`) and stays (`deviceid` is shared with other programs). When the listing
    right before the child differs from `first` (something else writes there), `control_checks` fails the run."""
    info: dict = {"places": [], "realPlaces": [], "homeRel": [], "tmpRel": [], "leftOutside": []}
    sentinel = Sentinel()
    base = Path(tempfile.mkdtemp(prefix="ao-worker-smoke-control-"))
    home, tmp = base / "home", base / "tmp"
    home.mkdir()
    tmp.mkdir()
    rhome = real_home()
    roots = control_roots()
    info["lookedAt"] = list(dict.fromkeys(["fresh HOME", "fresh TMPDIR", *(str(p) for p in real_places()),
                                           *(str(r) for r in roots)]))
    try:
        # A first load WITH the switch (in folders of its own, its life bounded below the first sending attempt), so
        # that a cold disk or a first scan of the libraries does not count against the control's own bound.
        warm = base / "warm"
        warm.mkdir()
        w0 = time.monotonic()
        try:
            wr = subprocess.run([sys.executable, "-I", "-c", CONTROL_WARM_UP], cwd=warm, capture_output=True, timeout=30,
                                env={**control_env(warm, warm, sentinel.url), "ORT_DISABLE_TELEMETRY": "1"})
            ended = f"exit {wr.returncode}" if wr.returncode >= 0 else f"signal {-wr.returncode}"
        except subprocess.TimeoutExpired:
            ended = "killed at the 30 s time-out"
        # What it proves: WITH the switch the library wrote no file in its folder and made no request.
        info["warmUp"] = {"ended": ended, "ms": round((time.monotonic() - w0) * 1000),
                          "files": [str(Path(f).relative_to(warm)) for f in telemetry_files(warm)],
                          "requests": sentinel.take()}
        # Right before the child: the listed places (compared with `first`) and a walk by name.
        fresh = real_listing()
        info["changedBeforeControl"] = listing_differences(first, fresh)
        before = named_files(roots, base)
        t0 = time.monotonic()
        p = subprocess.Popen([sys.executable, "-I", "-c", control_child()], cwd=base, env=control_env(home, tmp, sentinel.url),
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        lines: list[str] = []
        reader = threading.Thread(target=lambda: lines.append(p.stdout.readline()), daemon=True)
        reader.start()
        reader.join(CONTROL_LINE_WAIT_S)
        if p.poll() is None:
            p.kill()
        try:
            _, err = p.communicate(timeout=10)
        except subprocess.TimeoutExpired:
            p.kill()
            _, err = p.communicate()
        lived = time.monotonic() - t0
        info["livedMs"] = round(lived * 1000)
        info["lineInTime"] = bool(lines) and lines[0].strip() == "imported"
        info["inTime"] = info["lineInTime"] and lived <= CONTROL_KILL_S
        if not info["lineInTime"]:
            info["noLine"] = {"exit": p.returncode, "stderr": (err or "")[-300:]}
        for label, d, key in (("fresh home", home, "homeRel"), ("fresh tmp", tmp, "tmpRel")):
            for f in telemetry_files(d):
                rel = str(Path(f).relative_to(d))
                info["places"].append(f"{label}/{rel}")
                if Path(f).name in TELEMETRY_FILE_NAMES:
                    info[key].append(rel)
        after = named_files(roots, base)
        # A walk-found file counts only with proof that it is new or changed: the first walk was complete, or had
        # listed its folder (then it saw the file, or its absence). Older files beyond a cut-short first walk would
        # otherwise look new.
        proven, unproven = [], []
        for f, v in after["files"].items():
            if before["files"].get(f) != v:
                (proven if before["complete"] or os.path.dirname(f) in before["dirs"] else unproven).append(f)
        info["walk"] = {"complete": before["complete"] and after["complete"], "firstComplete": before["complete"],
                        "notCountedWithoutProof": len(unproven),
                        "unreadable": sorted(set(before["unreadable"]) | set(after["unreadable"]))}
        listed = listing_changes(fresh, real_listing())
        new = sorted(set(proven) | set(listed))
        info["realPlaces"] = [f for f in new if Path(f).name in TELEMETRY_FILE_NAMES]
        info["places"] += [f"real {f.replace(str(rhome), '~', 1)}" for f in new]
        info["leftOutside"] = new  # reported, never removed
        info["requests"] = sentinel.take()
    finally:
        sentinel.close()
        shutil.rmtree(base, ignore_errors=True)
    return info


def control_checks(res: Results, info: dict) -> None:
    """The control's own checks (only with `--telemetry-control`); then the program's file checks also look at exactly
    the places it revealed."""
    res.check(f"telemetry control: its child (onnxruntime without the switch) printed its line within "
              f"{CONTROL_LINE_WAIT_S} s and was gone within {CONTROL_KILL_S} s of its start",
              info["inTime"], {"livedMs": info["livedMs"], "lineInTime": info["lineInTime"], **({"noLine": info["noLine"]}
                                                                                            if "noLine" in info else {})})
    res.check("telemetry control: the watched places unchanged between the start and the control (else something "
              "else writes there; nothing of it is removed)", not info["changedBeforeControl"],
              info["changedBeforeControl"] or None)
    saw = info["lineInTime"] and bool(info["homeRel"] or info["tmpRel"] or info["realPlaces"])
    # What its child left outside its own folders stays there (never removed: `deviceid` is shared with other
    # programs); it is reported here and in a line of its own, as information, not as a failure.
    left = {"leftOutsideOwnFolders": info["leftOutside"]} if info["leftOutside"] else {}
    cut = {} if info["walk"]["firstComplete"] else {"walk": info["walk"]}
    res.check("telemetry control: onnxruntime without the switch wrote files on this system (else the file checks "
              "prove nothing here)", saw,
              ({**left, **cut} or None) if saw else {"lookedAt": info["lookedAt"], "walk": info["walk"],
                                                     "places": info["places"], **left})
    print(f"telemetry control left outside its own folders: {', '.join(info['leftOutside']) or 'nothing'}", flush=True)
    res.check("telemetry control: no network request by its child", not info["requests"], info["requests"] or None)
    warm = info["warmUp"]
    warm_ok = not warm["files"] and not warm["requests"]
    res.check("telemetry control: the first load WITH the switch wrote no file and made no request", warm_ok, warm)
    res.revealed = {"home": list(info["homeRel"]), "tmp": list(info["tmpRel"]), "real": list(info["realPlaces"])}


TELEMETRY_LINE_PLACES = 6  # the `telemetry:` line names at most this many places, then says how many more


def telemetry_line(t: dict) -> str:
    """The `telemetry:` summary line (the CI run summaries repeat it; it holds no double quote): one line, at most
    TELEMETRY_LINE_PLACES places of the control (each proven, `telemetry_control`), then how many more."""
    files, quiet, control, watched = t.get("files"), t.get("quiet"), t.get("control"), t.get("watchedS")
    part1 = "files n/a" if files is None else ("no file" if not files else f"FILES FOUND ({len(set(files))})")
    span = f"{TELEMETRY_QUIET_S} s" if watched is None else f"{watched} s watched (at least {TELEMETRY_QUIET_S})"
    part2 = (f"requests n/a in {span}" if quiet is None else
             f"no request in {span}" if not quiet else f"{len(quiet)} REQUEST(S) in {span}")
    if watched is not None and watched < TELEMETRY_QUIET_S:
        part2 += " TOO SHORT"
    if t.get("unexpected"):
        part2 += f", {len(t['unexpected'])} unexpected request(s) in the workers' lives"
    if control is None:
        return f"telemetry: {part1}, {part2}; control not run"
    notes = []
    if not control.get("lineInTime"):
        notes.append(f"control NOT IN TIME (no line within {CONTROL_LINE_WAIT_S} s, onnxruntime not loaded)")
    elif not control.get("inTime"):
        notes.append(f"control NOT IN TIME (lived {control.get('livedMs')} ms, bound {CONTROL_KILL_S} s)")
    if control.get("changedBeforeControl"):
        notes.append(f"OTHER WRITES BEFORE THE CONTROL ({len(control['changedBeforeControl'])})")
    if control.get("requests"):
        notes.append(f"{len(control['requests'])} REQUEST(S) by the control")
    if (control.get("walk") or {}).get("firstComplete") is False:
        notes.append("control's first walk cut short (files it found count only in folders it had listed)")
    places = sorted({str(Path(p).parent) if Path(p).name in ("deviceid", "onnxruntime.db") else p
                     for p in control.get("places", []) if Path(p).name in TELEMETRY_FILE_NAMES})
    if control.get("lineInTime") and places:
        named = ", ".join(places[:TELEMETRY_LINE_PLACES])
        more = len(places) - TELEMETRY_LINE_PLACES
        notes.append(f"control wrote {named}{f' and {more} more' if more > 0 else ''} (lived {control.get('livedMs')} ms)")
    else:
        notes.append("the control saw NO FILE: the file checks prove nothing on this system")
    return f"telemetry: {part1}, {part2}; " + "; ".join(notes)


# ---------- the worker ----------


class Worker:
    def __init__(self, exe: Path, env: dict, cwd: Path):
        t0 = time.monotonic()
        self.proc = subprocess.Popen([str(exe)], cwd=cwd, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     stderr=subprocess.PIPE, text=True)
        # The token as the service passes it: one line on standard input, which stays open (R155).
        self.proc.stdin.write(TOKEN + "\n")
        self.proc.stdin.flush()
        self.stderr: list[str] = []
        threading.Thread(target=self._drain, daemon=True).start()
        line = self.proc.stdout.readline()  # the ready line
        self.start_sec = time.monotonic() - t0
        if not line.startswith("AO_WORKER_READY port="):
            self.kill()
            raise RuntimeError(f"no ready line (got {line!r}); stderr: {' | '.join(self.stderr[-10:])}")
        self.port = int(line.strip().split("=", 1)[1])
        self.base = f"http://127.0.0.1:{self.port}"

    def _drain(self) -> None:
        for line in self.proc.stderr:
            self.stderr.append(line.rstrip())

    def kill(self) -> None:
        """Stops the worker however the test ended (SIGTERM, then SIGKILL)."""
        if self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(10)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(10)

    def request(self, method: str, path: str, body: object | None = None, auth: bool = True):
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(self.base + path, data=data, method=method)
        req.add_header("Content-Type", "application/json")
        if auth:
            req.add_header("Authorization", f"Bearer {TOKEN}")
        try:
            with DIRECT.open(req, timeout=30) as r:
                return r.status, json.loads(r.read() or b"null")
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b"null")

    def submit(self, type_: str, input_: Path, output: Path, params: dict | None = None) -> str:
        status, body = self.request("POST", "/jobs", {"type": type_, "input": str(input_), "output": str(output), "params": params or {}})
        if status != 202:
            raise RuntimeError(f"submit {type_}: {status} {body}")
        return body["id"]

    def wait(self, job_id: str, timeout: float, until=("done", "failed", "cancelled")) -> dict:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            status, job = self.request("GET", f"/jobs/{job_id}")
            if status != 200:
                raise RuntimeError(f"job {job_id}: {status} {job}")
            if job["status"] in until:
                return job
            time.sleep(0.1)
        raise RuntimeError(f"job {job_id} not finished after {timeout} s")

    def run(self, type_: str, input_: Path, output: Path, params: dict | None = None, timeout: float = 300) -> dict:
        return self.wait(self.submit(type_, input_, output, params), timeout)


def descendants(pid: int) -> set[int]:
    """Every process below `pid` (via `ps`, which works the same on Linux and macOS)."""
    r = subprocess.run(["ps", "-A", "-o", "pid=,ppid="], capture_output=True, text=True, check=True)
    children: dict[int, list[int]] = {}
    for line in r.stdout.split("\n"):
        parts = line.split()
        if len(parts) == 2:
            children.setdefault(int(parts[1]), []).append(int(parts[0]))
    out, todo = set(), [pid]
    while todo:
        for c in children.get(todo.pop(), []):
            if c not in out:
                out.add(c)
                todo.append(c)
    return out


def alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    r = subprocess.run(["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True)
    return bool(r.stdout.strip()) and not r.stdout.strip().startswith("Z")


# ---------- one transcription in a process of its own (`ao-worker --one-job`) ----------

ONE_JOB_KILL_STARTING_S = 1  # kill (i): this long after the start (the model's load or the decoding)
ONE_JOB_KILL_RECOGNISING_S = 3  # kill (iii): this long after the recognition's first progress frame
ONE_JOB_RECOGNITION_WAIT_S = 120  # kills (ii) and (iii) wait this long at most for that frame
# Progress values: 0.02 once the audio is decoded, 0.05 once the model is loaded; a value above 0.05 comes from a
# recognised segment, so the first such frame says that the recognition has begun.
ONE_JOB_MODEL_LOADED = 0.05
# Kills (ii) and (iii) wait for a value above this; then each asserts that the last value before its kill was above
# ONE_JOB_MODEL_LOADED. Check (c) waits for a value above ONE_JOB_MODEL_LOADED before it kills the parent.
ONE_JOB_RECOGNISING_ABOVE = ONE_JOB_MODEL_LOADED
ONE_JOB_KILL_BOUND_S = 2.0  # SIGKILL to the end of the process, each time
ONE_JOB_ORPHAN_BOUND_S = 3.0  # the parent SIGKILLed to the child gone
LONG_CLIP_MIN_S = 600

# The small parent of check (c): starts the helper, names its pid, sends the job, then waits to be killed.
# The helper's standard output is this parent's, so the smoke test reads the helper's frames too.
ONE_JOB_PARENT = r"""
import json, os, subprocess, sys, time
request = json.loads(sys.argv[2])
request["parent"] = os.getpid()
child = subprocess.Popen([sys.argv[1], "--one-job"], stdin=subprocess.PIPE)
print(json.dumps({"event": "child", "pid": child.pid}), flush=True)
child.stdin.write((json.dumps(request) + "\n").encode())
child.stdin.flush()
while True:
    time.sleep(60)
"""


class OneJob:
    """A process that speaks the one-job line protocol: frames (one JSON object per line) read on a thread, each with
    the seconds since the start; standard input kept open (the life line) until `stop`."""

    def __init__(self, argv: list[str], env: dict, cwd: Path, request: dict | None):
        self.t0 = time.monotonic()
        self.proc = subprocess.Popen(argv, cwd=cwd, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     stderr=subprocess.PIPE)
        self.frames: list[tuple[float, dict]] = []
        self.eof = False  # the end of its output: no further frame can come
        self.malformed: list[str] = []
        self.stderr: list[str] = []
        self.cond = threading.Condition()
        self.reader = threading.Thread(target=self._read, daemon=True)
        self.reader.start()
        threading.Thread(target=self._drain, daemon=True).start()
        if request is not None:
            self.proc.stdin.write((json.dumps(request) + "\n").encode())
            self.proc.stdin.flush()

    def _read(self) -> None:
        for raw in self.proc.stdout:
            t = time.monotonic() - self.t0
            try:
                f = json.loads(raw)
            except ValueError:
                f = None
            with self.cond:
                if isinstance(f, dict):
                    self.frames.append((t, f))
                else:
                    self.malformed.append(raw[:120].decode("ascii", "replace"))
                self.cond.notify_all()
        with self.cond:
            self.eof = True
            self.cond.notify_all()

    def _drain(self) -> None:
        for line in self.proc.stderr:
            self.stderr.append(line.decode("utf-8", "replace").rstrip())
            del self.stderr[:-20]

    def events(self) -> list[str]:
        with self.cond:
            return [f.get("event") for _, f in self.frames]

    def wait_for(self, pred, timeout: float, gone=None) -> bool:
        """True once `pred(frames)` holds. False at the time-out, or AT ONCE when the output has ended or `gone()` (if
        given; looked at a few times a second) says the process that matters has ended: no further frame can come."""
        deadline = time.monotonic() + timeout
        while True:
            with self.cond:
                if pred([f for _, f in self.frames]):
                    return True
                left = deadline - time.monotonic()
                if self.eof or left <= 0:
                    return False
                self.cond.wait(min(left, 0.25) if gone is not None else left)
                if pred([f for _, f in self.frames]):
                    return True
            if gone is not None and gone():
                return False

    def first_recognising(self) -> float | None:
        """The time (since the start) of the first progress frame of the recognition, or None."""
        with self.cond:
            return next((t for t, f in self.frames if f.get("event") == "progress"
                         and f.get("value", 0) > ONE_JOB_RECOGNISING_ABOVE), None)

    def ended(self) -> bool:
        return any(e in ("done", "failed", "refused") for e in self.events())

    def named_pid(self) -> int | None:
        """The process id the helper named in its `accepted` frame (None before that frame, or if it names none)."""
        with self.cond:
            return next((f.get("pid") for _, f in self.frames if f.get("event") == "accepted"), None)

    def accepted(self) -> bool:
        """Whether an `accepted` frame has come (with or without a pid)."""
        return "accepted" in self.events()

    def last_progress(self) -> float | None:
        """The value of the last progress frame so far, or None."""
        with self.cond:
            return next((f.get("value") for _, f in reversed(self.frames) if f.get("event") == "progress"), None)

    def kill_timed(self) -> float | None:
        """SIGKILL; the seconds until waitpid returned. None when nothing was measured: the process had already ended
        before the kill, or it had not ended 10 s after it."""
        if self.proc.poll() is not None:
            return None
        t = time.monotonic()
        self.proc.kill()
        try:
            self.proc.wait(10)
        except subprocess.TimeoutExpired:
            return None
        return time.monotonic() - t

    def stop(self, timeout: float = 10) -> int | None:
        """The exit code once the process ended by itself (standard input still open until then)."""
        try:
            rc = self.proc.wait(timeout)
        except subprocess.TimeoutExpired:
            self.proc.kill()
            self.proc.wait()
            rc = None
        self.reader.join(5)
        try:
            self.proc.stdin.close()
        except OSError:
            pass
        return rc


def make_long_clip(src: Path, dst: Path, min_sec: float) -> float:
    """`src` repeated until at least `min_sec` long (speech throughout, so the recognition is still running at the
    kills); written in the temporary folder, never in the repository. Returns its length in seconds."""
    import wave

    with wave.open(str(src)) as r:
        params = r.getparams()
        frames = r.readframes(r.getnframes())
    times = math.ceil(min_sec / (params.nframes / params.framerate))
    with wave.open(str(dst), "wb") as w:
        w.setparams(params)
        for _ in range(times):
            w.writeframes(frames)
    return times * params.nframes / params.framerate


def one_job_env(env: dict) -> dict:
    """What the engine passes a one-job process: the worker's environment without its port and tools folder."""
    return {k: v for k, v in env.items() if k not in ("AO_WORKER_PORT", "AO_TOOLS_DIR")}


def one_job_line(nums: dict) -> str:
    def ms(v) -> str:
        return "n/a" if v is None else str(round(v * 1000))

    answering = {True: "worker still answering", False: "worker NOT answering", None: "worker n/a"}[nums.get("answering")]
    return (f"one-job: kill to exit max {ms(nums.get('killMax'))} ms; parent killed, child gone in {ms(nums.get('orphan'))} ms; "
            f"{answering}; load tiny {ms(nums.get('load'))} ms")


def run_one_job(res: Results, exe: Path, root: Path, w: Worker, env: dict, have_model: bool, sentinel: Sentinel) -> None:
    """Checks (a) to (d) of `ao-worker --one-job` beside the running worker `w` (see the module's docstring)."""
    print("run 2, --one-job: one transcription in a process of its own, beside the worker", flush=True)
    nums: dict = {}
    names = {
        "a": "one-job (a): the clip with the tiny model: accepted (naming the pid started), progress, one done with the "
             "texts, exit 0, nothing written",
        "b1": f"one-job (b i): a clip of {LONG_CLIP_MIN_S // 60}+ minutes SIGKILLed {ONE_JOB_KILL_STARTING_S} s "
              f"after the start (while starting: the model's load or the decoding) ends within "
              f"{ONE_JOB_KILL_BOUND_S:g} s",
        "b2": f"one-job (b ii): SIGKILLed right after the first progress frame of the recognition (it has begun) ends "
              f"within {ONE_JOB_KILL_BOUND_S:g} s, the helper naming the pid started",
        "b3": f"one-job (b iii): SIGKILLed {ONE_JOB_KILL_RECOGNISING_S} s after that first progress frame in a new run "
              f"(still recognising) ends within {ONE_JOB_KILL_BOUND_S:g} s, the helper naming the pid started",
        "c": f"one-job (c): its parent SIGKILLed, the helper (naming the pid its parent started) is gone within "
             f"{ONE_JOB_ORPHAN_BOUND_S:g} s",
    }
    if not SPEECH_CLIP.exists() or not have_model:
        for n in names.values():
            if not SPEECH_CLIP.exists():
                res.missing(n, "clip", "speech clip missing: run `pnpm fetch-fixtures`")
            else:
                res.missing(n, "model", res.info.get("model", "tiny model not available"))
        line = one_job_line(nums)
        res.info["oneJob"] = line
        print(line, flush=True)
        return
    d = root / "one-job"
    d.mkdir()
    # The helpers get a fresh HOME and TMPDIR of their own, so that a file is reported under the process that wrote it.
    jhome, jtmp = root / "one-job-home", root / "one-job-tmp"
    jhome.mkdir()
    jtmp.mkdir()
    jenv = {**one_job_env(env), "HOME": str(jhome), "TMPDIR": str(jtmp)}
    argv = [str(exe), "--one-job"]

    def request(clip: Path, out: str) -> dict:
        return {"type": "audio.transcribe", "input": str(clip), "output": str(d / out),
                "params": {"model": "tiny", "language": "en", "returnText": True}, "parent": os.getpid()}

    def health() -> bool:
        try:
            status, body = w.request("GET", "/health")
        except OSError:
            return False
        return status == 200 and isinstance(body, dict) and body.get("ok") is True

    answering: list[bool] = []

    # (a) and (d): a whole transcription in a second copy of the program while the worker runs.
    net = sentinel.take()
    res.check("one-job: no network request by the worker before the one-job checks", not net, net or None)
    oj = OneJob(argv, jenv, root, request(SPEECH_CLIP, "a"))
    try:
        helper_gone = lambda: oj.proc.poll() is not None  # noqa: E731
        accepted = oj.wait_for(lambda fs: any(f.get("event") in ("accepted", "refused") for f in fs), 120, helper_gone)
        both = accepted and oj.proc.poll() is None and w.proc.poll() is None and health()
        res.check("one-job (d): the helper and the worker run at once (the worker answers /health meanwhile)", both,
                  None if both else {"events": oj.events(), "helperExit": oj.proc.poll(), "stderr": oj.stderr[-5:]})
        oj.wait_for(lambda fs: any(f.get("event") in ("done", "failed", "refused") for f in fs), 600, helper_gone)
        rc = oj.stop(30)
    finally:
        if oj.proc.poll() is None:
            oj.proc.kill()
    events = oj.events()
    done = [f for _, f in oj.frames if f.get("event") == "done"]
    result = done[0].get("result", {}) if done else {}
    texts = result.get("texts") or {}
    try:
        heard = " ".join(s.get("text", "") for s in json.loads(texts.get("segments.json", "[]"))).lower()
    except (ValueError, AttributeError):
        heard = ""
    found = [x for x in CLIP_WORDS if x in heard]
    named = oj.named_pid()  # a launcher that ran the helper in a child process would name another pid
    ok = (rc == 0 and events[:1] == ["accepted"] and named == oj.proc.pid and "progress" in events
          and events.count("done") == 1 and events[-1] == "done" and not oj.malformed
          and (result.get("meta") or {}).get("model") == "tiny" and sorted(texts) == ["segments.json", "transcript.vtt"]
          and len(found) >= 2 and not (d / "a").exists())
    res.check(names["a"], ok, {"exit": rc, "events": sorted(set(events)), "frames": len(events), "wordsFound": found,
                               "pidStarted": oj.proc.pid, "pidNamed": named, "malformed": oj.malformed[:3],
                               **({} if ok else {"stderr": oj.stderr[-5:]})})
    net = sentinel.take()
    res.check("one-job (a): no network request while transcribing with the model on disk", not net, net or None)
    # The model's load in a fresh process: from the progress frame sent before it (0.02) to the one after (0.05).
    pts = [(t, f.get("value", 0)) for t, f in oj.frames if f.get("event") == "progress"]
    before = [t for t, v in pts if v < 0.05]
    after = [t for t, v in pts if v >= 0.05]
    if before and after:
        nums["load"] = after[0] - before[-1]
    res.info["oneJobSec"] = {"accepted": next((round(t, 2) for t, f in oj.frames if f.get("event") == "accepted"), None),
                             "end": round(oj.frames[-1][0], 2) if oj.frames else None}

    # (b) and (d): SIGKILL (i) while starting, (ii) once the recognition has begun, (iii) while still recognising.
    long_clip = d / "long.wav"
    seconds = make_long_clip(SPEECH_CLIP, long_clip, LONG_CLIP_MIN_S)
    res.info["oneJobLongClipSec"] = round(seconds, 1)
    kills: list[float | None] = []
    for key, how in (("b1", "starting"), ("b2", "begun"), ("b3", "recognising")):
        oj = OneJob(argv, jenv, root, request(long_clip, key))
        why = None  # why nothing was measured
        k: float | None = None
        phase = "starting"
        at_kill: float | None = None  # the last progress value before the kill
        try:
            if how == "starting":
                time.sleep(max(0.0, oj.t0 + ONE_JOB_KILL_STARTING_S - time.monotonic()))
            else:
                began = oj.wait_for(lambda fs: any(f.get("event") == "progress"
                                                   and f.get("value", 0) > ONE_JOB_RECOGNISING_ABOVE for f in fs),
                                    ONE_JOB_RECOGNITION_WAIT_S, lambda: oj.proc.poll() is not None)
                if not began and (oj.eof or oj.proc.poll() is not None or oj.ended()):
                    why = "the helper ended by itself before its recognition began"
                elif not began:
                    why = f"the recognition did not begin within {ONE_JOB_RECOGNITION_WAIT_S} s"
                elif how == "recognising":
                    time.sleep(max(0.0, oj.t0 + oj.first_recognising() + ONE_JOB_KILL_RECOGNISING_S - time.monotonic()))
            if why is None and (oj.proc.poll() is not None or oj.ended()):
                why = ("the helper ended by itself before the kill (the clip was too short)" if oj.ended()
                       else "the helper ended by itself, without a last frame, before the kill")
            with oj.cond:
                last = oj.frames[-1][1] if oj.frames else {}
            phase = str(last.get("value", last.get("event", "starting")))
            at_kill = oj.last_progress()
            if why is None:
                k = oj.kill_timed()
                if k is None:
                    why = "the helper had not ended 10 s after the kill"
        finally:
            if oj.proc.poll() is None:
                oj.proc.kill()
            oj.stop(5)
        named = oj.named_pid()
        # (i) may come before the `accepted` frame; (ii) and (iii) come after it, so they always compare. An
        # `accepted` frame without a pid fails the comparison in every check.
        same_pid = named == oj.proc.pid or (how == "starting" and not oj.accepted())
        # (ii) and (iii) are kills while recognising: the last progress value before the kill must say so.
        recognising = how == "starting" or (at_kill is not None and at_kill > ONE_JOB_MODEL_LOADED)
        ok = why is None and k is not None and k <= ONE_JOB_KILL_BOUND_S and same_pid and recognising
        kills.append(k if same_pid else None)  # the time of another process (a launcher) is not the helper's
        res.check(names[key], ok, {"killToExitMs": None if k is None else round(k * 1000), "phaseAtKill": phase,
                                   "pidStarted": oj.proc.pid, "pidNamed": named, "clipSec": round(seconds, 1),
                                   **({"notKilled": why} if why else {}),
                                   **({} if recognising else {
                                       "notRecognising": f"the last progress value before the kill was {at_kill}, "
                                                         f"not above {ONE_JOB_MODEL_LOADED}: the recognition had not "
                                                         "begun"}),
                                   **({} if ok else {"events": sorted(set(oj.events())), "stderr": oj.stderr[-5:]})})
        answering.append(health())
    if all(k is not None for k in kills):  # a number only when all three kills were measured on the helper
        nums["killMax"] = max(kills)

    # (c): the parent SIGKILLed while the helper recognises.
    parent = OneJob([sys.executable, "-I", "-c", ONE_JOB_PARENT, str(exe), json.dumps(request(long_clip, "c"))], jenv, root, None)
    child_pid = None
    try:
        # Each wait ends at once when the parent or (once named) the helper has ended by itself.
        parent.wait_for(lambda fs: any(f.get("event") == "child" for f in fs), 120,
                        lambda: parent.proc.poll() is not None)
        child_pid = next((f.get("pid") for _, f in parent.frames if f.get("event") == "child"), None)
        started = bool(child_pid) and parent.wait_for(
            lambda fs: any(f.get("event") == "progress" and f.get("value", 0) > ONE_JOB_MODEL_LOADED for f in fs),
            120, lambda: parent.proc.poll() is not None or not alive(child_pid))  # then the helper recognises
        gone = None
        if started and child_pid:
            parent.proc.kill()
            parent.proc.wait(10)
            t = time.monotonic()
            while time.monotonic() - t < 10:
                if not alive(child_pid):
                    gone = time.monotonic() - t
                    break
                time.sleep(0.01)
        named = parent.named_pid()  # the helper's `accepted` frame comes on the parent's standard output
        nums["orphan"] = gone if named == child_pid else None  # a launcher's end is not the helper's
        res.check(names["c"], gone is not None and gone <= ONE_JOB_ORPHAN_BOUND_S and named == child_pid,
                  {"recognising": started, "goneMs": None if gone is None else round(gone * 1000),
                   **({} if started else {"notKilled": "the helper or its parent ended before the recognition began"}),
                   "pidStarted": child_pid, "pidNamed": named,
                   **({} if started else {"events": parent.events(), "stderr": parent.stderr[-5:]})})
    finally:
        if parent.proc.poll() is None:
            parent.proc.kill()
        parent.stop(5)
        if child_pid and alive(child_pid):
            os.kill(child_pid, signal.SIGKILL)
    answering.append(health())

    nums["answering"] = all(answering)
    res.check("one-job (d): the worker still answers /health after every kill", all(answering), answering)
    check_telemetry_files(res, "one-job", jhome, jtmp)
    line = one_job_line(nums)
    res.info["oneJob"] = line
    print(line, flush=True)


# ---------- fixtures and independent checks of outputs ----------


def make_fixtures(d: Path, ffmpeg: str | None) -> dict:
    """A HEIC photo (with content, rotated by EXIF), an image-only PDF and (with ffmpeg) two videos.
    Made with this Python's pillow / pillow-heif and the system ffmpeg; the worker never sees them."""
    import pillow_heif
    from PIL import Image, ImageDraw, ImageFont

    pillow_heif.register_heif_opener()
    out: dict = {}
    heic = d / "IMG_0001.HEIC"
    img = Image.linear_gradient("L").resize((2016, 1512)).convert("RGB")
    draw = ImageDraw.Draw(img)
    draw.rectangle((200, 200, 900, 700), fill=(200, 40, 40))
    draw.ellipse((1100, 600, 1800, 1300), fill=(40, 160, 60))
    exif = Image.Exif()
    exif[0x010F] = "Apple"
    exif[0x0112] = 6  # display rotated 90°: the 2016×1512 photo shows as 1512×2016
    img.save(heic, format="HEIF", exif=exif.tobytes(), quality=60)
    out["heic"] = heic

    # Three pages, so ocrmypdf (--jobs 2) works on pages in parallel and runs tesseract per page.
    # (ocrmypdf 17 uses threads by default, so no process pool is started; entry.py still calls
    # multiprocessing.freeze_support() in case one ever is.)
    pages = []
    for word in ("ARCHIVE", "LEDGER", "FOLIO"):
        page = Image.new("RGB", (1700, 2200), "white")
        ImageDraw.Draw(page).text((200, 300), word, fill="black", font=ImageFont.load_default(size=160))
        pages.append(page)
    pdf = d / "scan.pdf"
    pages[0].save(pdf, "PDF", resolution=200, save_all=True, append_images=pages[1:])
    out["pdf"] = pdf

    if ffmpeg:
        for name, dur, size in (("clip.mov", 2, "640x480"), ("long.mov", 120, "1920x1080")):
            p = d / name
            subprocess.run([ffmpeg, "-v", "error", "-y", "-f", "lavfi", "-i", f"testsrc=size={size}:rate=30:duration={dur}",
                            "-f", "lavfi", "-i", f"sine=frequency=440:duration={dur}",
                            "-c:v", "mpeg4", "-q:v", "5", "-c:a", "pcm_s16le", str(p)], check=True)
            out[name.split(".")[0]] = p
    return out


def inspect_jpeg(path: Path, max_edge: int, portrait: bool | None) -> tuple[bool, dict]:
    """Decodes the proxy with Pillow (not the worker): JPEG, longest edge `max_edge`, orientation,
    and not blank (pixel values vary)."""
    from PIL import Image, ImageStat

    if not path.is_file():
        return False, {"error": "no output file"}
    with Image.open(path) as im:
        im.load()
        fmt, (w, h) = im.format, im.size
        spread = max(ImageStat.Stat(im.convert("L")).stddev)
    facts = {"format": fmt, "width": w, "height": h, "stddev": round(spread, 1)}
    ok = fmt == "JPEG" and max(w, h) == max_edge and spread > 10
    if portrait is not None:
        ok = ok and (h > w) == portrait
    return ok, facts


def probe(ffprobe: Path, path: Path) -> dict:
    r = subprocess.run([str(ffprobe), "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(path)],
                       capture_output=True, text=True)
    return json.loads(r.stdout or "{}") if r.returncode == 0 else {}


def inspect_video(bin_: Path, src: Path, out: Path, height: int) -> tuple[bool, dict]:
    """Probes the proxy with the supplied ffprobe and decodes every frame with the supplied ffmpeg."""
    if not out.is_file():
        return False, {"error": "no output file"}
    info, src_info = probe(bin_ / "ffprobe", out), probe(bin_ / "ffprobe", src)
    v = next((s for s in info.get("streams", []) if s.get("codec_type") == "video"), {})
    a = next((s for s in info.get("streams", []) if s.get("codec_type") == "audio"), {})
    dur, src_dur = float(info.get("format", {}).get("duration") or 0), float(src_info.get("format", {}).get("duration") or 0)
    decode = subprocess.run([str(bin_ / "ffmpeg"), "-v", "error", "-i", str(out), "-f", "null", "-"], capture_output=True, text=True)
    facts = {"container": info.get("format", {}).get("format_name"), "video": v.get("codec_name"), "audio": a.get("codec_name"),
             "height": v.get("height"), "duration": round(dur, 2), "inputDuration": round(src_dur, 2),
             "decodes": decode.returncode == 0 and not decode.stderr.strip()}
    ok = ("mp4" in (facts["container"] or "") and facts["video"] == "h264" and facts["audio"] == "aac"
          and facts["height"] == height and src_dur > 0 and abs(dur - src_dur) <= 0.25 and facts["decodes"])
    return ok, facts


def inspect_transcript(out: Path, duration: float) -> tuple[bool, dict]:
    seg_file, vtt_file = out / "segments.json", out / "transcript.vtt"
    if not seg_file.is_file() or not vtt_file.is_file():
        return False, {"error": "no transcript files"}
    segs = json.loads(seg_file.read_text(encoding="utf-8"))
    text = " ".join(s.get("text", "") for s in segs)
    found = [w for w in CLIP_WORDS if w in text.lower()]
    timed = [s for s in segs if 0 <= s.get("start", -1) < s.get("end", -1) <= duration + 0.5]
    vtt = vtt_file.read_text(encoding="utf-8")
    facts = {"segments": len(segs), "timedSegments": len(timed), "wordsFound": found, "text": text.strip()[:80]}
    return len(found) >= 2 and bool(timed) and vtt.startswith("WEBVTT") and "-->" in vtt, facts


def wav_duration(path: Path) -> float:
    import wave

    with wave.open(str(path)) as w:
        return w.getnframes() / w.getframerate()


def ensure_model(models: Path, allow_download: bool) -> tuple[bool, str]:
    """Makes sure faster-whisper's `tiny` model is in `models` (Hugging Face cache layout)."""
    try:
        from faster_whisper.utils import download_model
    except ImportError:
        return False, "faster_whisper not importable in the smoke test's Python; cannot check or fetch the model"
    try:
        path = download_model("tiny", cache_dir=str(models), local_files_only=True)
        if (Path(path) / "model.bin").is_file():
            return True, f"tiny model already on disk ({Path(path).name})"
    except Exception:  # noqa: BLE001 - not cached
        pass
    if not allow_download:
        return False, "tiny model not on disk and --no-model-download given"
    try:
        path = download_model("tiny", cache_dir=str(models))
        return True, f"tiny model downloaded before the worker started ({Path(path).name})"
    except Exception as e:  # noqa: BLE001
        return False, f"tiny model could not be downloaded: {type(e).__name__}"


# ---------- the runs ----------


def clean_env(root: Path, path: str, models: Path, tools: Path, proxy: str) -> dict:
    """What the shell will pass (startWorker's allowlist), with nothing from this machine's Python."""
    home = root / "home"
    tmp = root / "tmp"
    home.mkdir(exist_ok=True)
    tmp.mkdir(exist_ok=True)
    env = {
        "PATH": path, "HOME": str(home), "TMPDIR": str(tmp), "LANG": "C.UTF-8",
        "AO_WORKER_PORT": "0",
        "AO_MODELS_DIR": str(models), "AO_TOOLS_DIR": str(tools), "PYTHONUNBUFFERED": "1",
    }
    for k in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"):
        env[k] = proxy
    env["NO_PROXY"] = env["no_proxy"] = ""
    return env


def check_darwin_external_removal(res: Results, descriptor: str, settings: Path, tools: Path) -> None:
    # The build venv installs this checkout before packaging. Exercise the Darwin APIs directly.
    from ao_worker.download_config import _decode
    from ao_worker.download_storage import open_storage

    name = "external storage captures, verifies and removes a native artifact generation"
    location = _decode(descriptor, str(settings)).location
    if location is None:
        res.check(name, False, "the native descriptor was refused")
        return
    sample = b"external smoke fixture"
    try:
        with open_storage(location, "tools") as store:
            generation = store.store(io.BytesIO(sample), size=len(sample), sha256=hashlib.sha256(sample).hexdigest())
            with store.removing(generation) as captured:
                if captured is None or captured.read() != sample:
                    raise ValueError("the captured bytes did not match the fixture")
    except (OSError, ValueError) as error:
        res.check(name, False, error.strerror if isinstance(error, OSError) else str(error))
    else:
        res.check(name, not os.path.lexists(tools / generation))


def run_darwin_external_catalogue(res: Results, exe: Path) -> None:
    """Check the packaged worker against native identities, independent of its Python stat support."""
    with tempfile.TemporaryDirectory(prefix="ao-worker-smoke-external-") as tmp:
        root = Path(tmp).resolve()
        folder = root / "downloads"
        settings = root / "settings"
        for directory in (settings, folder / "tools", folder / "models"):
            directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        marker = os.urandom(32).hex()
        (folder / ".ao-download-location").write_text(marker, encoding="ascii")
        oracle = root / "directory-identity"
        # The Mac build already uses Xcode. This program uses the host headers, not the bundle's implementation.
        subprocess.run(["/usr/bin/xcrun", "--sdk", "macosx", "clang", str(HERE / "darwin_directory_identity.c"),
                        "-o", str(oracle)], check=True, capture_output=True, timeout=20)

        descriptor = {"version": 1, "mode": "external", "folder": str(folder), "marker": marker}
        for role, path in (("root", folder), ("tools", folder / "tools"), ("models", folder / "models")):
            inode, sec, nsec, volume = subprocess.check_output([oracle, path], text=True, timeout=5).split()
            if role == "root":
                descriptor["volume"] = volume
            if volume != descriptor["volume"] or volume == "0" * 32:
                raise RuntimeError("external catalogue fixture did not get one native volume UUID")
            descriptor[role] = {"inode": inode, "birthSec": sec, "birthNsec": nsec}

        launch_descriptor = json.dumps(descriptor)
        check_darwin_external_removal(res, launch_descriptor, settings, folder / "tools")
        sentinel = Sentinel()
        worker = None
        try:
            env = clean_env(root, "/usr/bin:/bin:/usr/sbin:/sbin", root / "private-models", root / "private-tools", sentinel.url)
            env.update(AO_CONFIG_DIR=str(settings), AO_EXTERNAL_DOWNLOAD_LOCATION=launch_descriptor)
            worker = Worker(exe, env, cwd=root)

            def check_catalogue(name: str, available: bool) -> None:
                status, catalogue = worker.request("GET", "/tools")
                tools = catalogue.get("tools", []) if isinstance(catalogue, dict) else []
                tiny = next((tool for tool in tools if tool.get("id") == "speech-tiny"), {})
                state = {"http": status, "available": tiny.get("available"), "installed": tiny.get("installed")}
                res.check(name, status == 200 and state["available"] is available and state["installed"] is False, state)

            check_catalogue("external catalogue offers an uninstalled speech model for the native folder", True)
            detached = folder.rename(root / "detached-downloads")
            try:
                check_catalogue("external catalogue detects the missing folder without falling back to private storage", False)
            finally:
                detached.rename(folder)
            check_catalogue("external catalogue offers the speech model again when the native folder returns", True)
        finally:
            try:
                if worker is not None:
                    worker.kill()
                check_telemetry_files(res, "external catalogue", root / "home", root / "tmp")
                net = sentinel.unexpected()
                res.info.setdefault("telemetry", {}).setdefault("unexpected", []).extend(net)
                res.check("external catalogue: no network request during the worker's life", not net, net or None)
            finally:
                sentinel.close()


def sigterm_check(res: Results, w: Worker, label: str, job_id: str | None) -> None:
    if job_id:
        w.wait(job_id, 60, until=("running", "done", "failed", "cancelled"))
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline and not descendants(w.proc.pid):
            time.sleep(0.1)
    before = descendants(w.proc.pid)
    if job_id:
        res.check(f"{label}: a job's child process is running before SIGTERM", bool(before), f"{len(before)} process(es)")
    t0 = time.monotonic()
    w.proc.send_signal(signal.SIGTERM)
    try:
        rc = w.proc.wait(timeout=15)
    except subprocess.TimeoutExpired:
        w.proc.kill()
        rc = None
    elapsed = time.monotonic() - t0
    res.check(f"{label}: SIGTERM ends the worker", rc == 0, f"exit {rc} after {elapsed:.1f} s")
    deadline = time.monotonic() + 6  # the worker's kill grace is 3 s
    left = {p for p in before if alive(p)}
    while left and time.monotonic() < deadline:
        time.sleep(0.2)
        left = {p for p in left if alive(p)}
    res.check(f"{label}: no child process left behind", not left, f"left: {sorted(left)}" if left else None)


def run_without_tools(res: Results, exe: Path, root: Path, fx: dict) -> None:
    print("run 1: no tools, no models", flush=True)
    sentinel = Sentinel()
    empty, models, tools, out = root / "empty-bin", root / "models-empty", root / "tools-empty", root / "out1"
    for d in (empty, models, tools):
        d.mkdir()
    w = Worker(exe, clean_env(root, str(empty), models, tools, sentinel.url), cwd=root)
    try:
        res.info["startSec"] = [round(w.start_sec, 2)]
        res.check("starts and prints its ready line", True, f"{w.start_sec:.2f} s to ready line")
        status, health = w.request("GET", "/health")
        res.check("/health answers", status == 200 and health.get("ok") is True, health if status != 200 else None)
        v = health.get("versions", {}) if isinstance(health, dict) else {}
        res.info["healthVersions"] = v
        res.check("/health reports the bundled libraries",
                  all(v.get(k) for k in ("python", "faster_whisper", "pillow", "pillow_heif", "rawpy", "ocrmypdf")),
                  {k: v.get(k) for k in ("python", "faster_whisper", "pillow_heif", "rawpy", "ocrmypdf")})
        # gallery-dl is not inside the worker any more (GPL-2.0-only): a first-use download (Task 48a).
        res.check("/health reports ffmpeg, tesseract, yt-dlp and gallery-dl as absent",
                  all(v.get(k) is None for k in ("ffmpeg", "tesseract", "yt_dlp", "gallery_dl")),
                  {k: v.get(k) for k in ("ffmpeg", "tesseract", "yt_dlp", "gallery_dl")})
        status, cat = w.request("GET", "/tools")
        res.check("/tools lists the optional tools with nothing downloaded",
                  status == 200 and {t["id"] for t in cat.get("tools", [])} >= {"ffmpeg", "ocr", "video-downloader", "image-downloader", "speech-tiny"},
                  cat if status != 200 else None)
        status, _ = w.request("GET", "/health", auth=False)
        res.check("a request without the token is refused", status == 401, status)
        net = sentinel.take()
        res.check("no network request while starting and answering /health", not net, net or None)

        j = w.run("image.proxy", fx["heic"], out / "heic.jpg", {"maxEdge": 1024})
        ok, facts = inspect_jpeg(out / "heic.jpg", 1024, portrait=True) if j["status"] == "done" else (False, j.get("error"))
        res.check("HEIC photo → JPEG proxy (pillow-heif): decoded by Pillow, 1024 px, EXIF rotation applied, not blank", ok, facts)
        name = "DNG fixture → JPEG proxy (rawpy): decoded by Pillow, 1024 px, not blank"
        if DNG_FILE.exists():
            j = w.run("image.proxy", DNG_FILE, out / "dng.jpg", {"maxEdge": 1024})
            ok, facts = inspect_jpeg(out / "dng.jpg", 1024, portrait=None) if j["status"] == "done" else (False, j.get("error"))
            res.check(name, ok, facts)
        else:
            res.missing(name, "dng", "fixture missing: run `pnpm fetch-fixtures`")

        # gallery-dl is not inside the worker (R152): an image capture names the missing tool, offline.
        j = w.run("capture.download", "https://www.instagram.com/p/AoSmoke0001/", out / "gdl", {"tool": "gallery-dl"})
        err = j.get("error") or {}
        res.check("image capture without the image downloader: TOOL_NOT_INSTALLED naming image-downloader (not a crash)",
                  j["status"] == "failed" and err.get("code") == "TOOL_NOT_INSTALLED" and err.get("tool") == "image-downloader", err)
        j = w.run("capture.download", "https://www.youtube.com/watch?v=AoSmoke0001", out / "ytdl", {"tool": "yt-dlp"})
        err = j.get("error") or {}
        res.check("video capture without the video downloader: TOOL_NOT_INSTALLED naming video-downloader, nothing downloaded",
                  j["status"] == "failed" and err.get("code") == "TOOL_NOT_INSTALLED" and err.get("tool") == "video-downloader", err)

        j = w.run("pdf.ocr", fx["pdf"], out / "ocr.pdf")
        res.check("OCR without tesseract fails clearly, naming the tool (TOOL_NOT_INSTALLED, ocr)",
                  j["status"] == "failed" and j["error"]["code"] == "TOOL_NOT_INSTALLED" and j["error"].get("tool") == "ocr", j.get("error"))
        res.info["ocrWithoutTesseract"] = j.get("error")

        name = "video proxy without ffmpeg fails (no crash)"
        if "clip" in fx:
            j = w.run("video.proxy", fx["clip"], out / "clip.mp4")
            res.check(name, j["status"] == "failed" and (j.get("error") or {}).get("tool") == "ffmpeg", j.get("error"))
            res.info["videoWithoutFfmpeg"] = j.get("error")
        else:
            res.missing(name, "ffmpeg", "no test video: this machine has no ffmpeg to make one")

        if SPEECH_CLIP.exists():
            j = w.run("audio.transcribe", SPEECH_CLIP, out / "t", {"model": "tiny", "language": "en"})
            err = j.get("error") or {}
            res.check("transcription with no model on disk: TOOL_NOT_INSTALLED naming speech-tiny, nothing downloaded",
                      j["status"] == "failed" and err.get("code") == "TOOL_NOT_INSTALLED" and err.get("tool") == "speech-tiny", err)
            res.info["transcribeWithoutModel"] = err
            # The worker never downloads a model by itself: no request at all (FR-872 review M-1).
            net = sentinel.take()
            res.check("no network request while transcribing with no model on disk (nothing downloaded)", not net,
                      net or None)
        sigterm_check(res, w, "run 1", None)
    finally:
        w.kill()
        try:
            check_whole_life(res, "run 1", sentinel)
            check_telemetry_files(res, "run 1", root / "home", root / "tmp")
        finally:
            sentinel.close()


def quiet_ok(quiet: list[str], alive: bool, watched: int) -> bool:
    """Run 2's quiet span: no request, the worker alive, and at least TELEMETRY_QUIET_S seconds really watched."""
    return not quiet and alive and watched >= TELEMETRY_QUIET_S


def run_with_tools(res: Results, exe: Path, root: Path, fx: dict, models: Path, have_model: bool) -> None:
    print("run 2: ffmpeg, ffprobe and tesseract in the tools folder; tiny model on disk", flush=True)
    sentinel = Sentinel()
    tools = root / "tools"
    bin_ = tools / "bin"
    bin_.mkdir(parents=True)
    linked = []
    for name in ("ffmpeg", "ffprobe", "tesseract"):
        found = shutil.which(name)
        if found:
            os.symlink(found, bin_ / name)
            linked.append(name)
    res.info["toolsLinked"] = linked
    out = root / "out2"
    first_transcription: float | None = None  # when the worker's first transcription was submitted
    w = Worker(exe, clean_env(root, str(bin_), models, tools, sentinel.url), cwd=root)
    try:
        res.info["startSec"].append(round(w.start_sec, 2))
        status, health = w.request("GET", "/health")
        v = health.get("versions", {}) if isinstance(health, dict) else {}
        res.check("/health finds the supplied tools", all(v.get(n) for n in ("ffmpeg", "tesseract") if n in linked),
                  {k: v.get(k) for k in ("ffmpeg", "tesseract")})
        net = sentinel.take()
        res.check("no network request while starting and answering /health (run 2)", not net, net or None)

        name = "video proxy with ffmpeg from the tools folder: probed and decoded (MP4, H.264/AAC, 240 lines, input's duration)"
        if "ffmpeg" in linked and "ffprobe" in linked and "clip" in fx:
            j = w.run("video.proxy", fx["clip"], out / "clip.mp4", {"maxHeight": 240})
            ok, facts = inspect_video(bin_, fx["clip"], out / "clip.mp4", 240) if j["status"] == "done" else (False, j.get("error"))
            res.check(name, ok, facts)
        else:
            res.missing(name, "ffmpeg", "ffmpeg/ffprobe not on this machine")

        name = "OCR of 3 pages with tesseract from the tools folder (no ghostscript)"
        if "tesseract" in linked:
            j = w.run("pdf.ocr", fx["pdf"], out / "ocr.pdf")
            text = j.get("result", {}).get("meta", {}).get("sidecarText", "") if j["status"] == "done" else ""
            words = [x for x in ("ARCHIVE", "LEDGER", "FOLIO") if x in text.upper()]
            res.check(name, j["status"] == "done" and j["result"]["meta"]["pages"] == 3 and len(words) == 3,
                      {"pages": j["result"]["meta"]["pages"], "words": words} if j["status"] == "done" else j.get("error"))
        else:
            res.missing(name, "tesseract", "tesseract not on this machine")

        name = (f"transcription of the test clip with the tiny model on disk: at least 2 of {list(CLIP_WORDS)}, "
                "a timed segment, a VTT file")
        if not SPEECH_CLIP.exists():
            res.missing(name, "clip", "speech clip missing: run `pnpm fetch-fixtures`")
        elif not have_model:
            res.missing(name, "model", res.info.get("model", "tiny model not available"))
        else:
            net = sentinel.take()
            res.check("no network request while making the video proxy and the OCR (run 2)", not net, net or None)
            t0 = first_transcription = time.monotonic()
            j = w.run("audio.transcribe", SPEECH_CLIP, out / "t", {"model": "tiny", "language": "en"}, timeout=600)
            ok, facts = inspect_transcript(out / "t", wav_duration(SPEECH_CLIP)) if j["status"] == "done" else (False, j.get("error"))
            if isinstance(facts, dict):
                facts["sec"] = round(time.monotonic() - t0, 1)
            res.check(name, ok, facts)
            net = sentinel.take()
            res.check("no network request while transcribing with the model on disk (the proxy refuses everything)", not net, net or None)

        run_one_job(res, exe, root, w, clean_env(root, str(bin_), models, tools, sentinel.url), have_model, sentinel)

        # FR-872: the voice filter's library would send its first report about 9 s after its import; the worker (and
        # the one-job helpers beside it) stay alive at least TELEMETRY_QUIET_S after the first transcription began.
        name = (f"no network request by the worker's libraries in the {TELEMETRY_QUIET_S} s after its first "
                "transcription (run 2)")
        if first_transcription is None:
            res.missing(name, "clip" if not SPEECH_CLIP.exists() else "model", "no transcription was run")
        else:
            time.sleep(max(0.0, first_transcription + TELEMETRY_QUIET_S - time.monotonic()))
            quiet = sentinel.since(first_transcription)
            # The seconds really watched: from the submit of the first transcription to this look, the worker alive.
            watched = int(time.monotonic() - first_transcription)
            alive_now = w.proc.poll() is None
            res.info.setdefault("telemetry", {}).update(quiet=quiet, watchedS=watched)
            ok = quiet_ok(quiet, alive_now, watched)
            res.check(name, ok, f"watched {watched} s since its first transcription was submitted, worker alive"
                      if ok else {"requests": quiet, "workerAlive": alive_now, "watchedS": watched})

        job = w.submit("video.proxy", fx["long"], out / "long.mp4") if "long" in fx and "ffmpeg" in linked else None
        sigterm_check(res, w, "run 2", job)
    finally:
        w.kill()
        try:
            check_whole_life(res, "run 2", sentinel)
            check_telemetry_files(res, "run 2", root / "home", root / "tmp")
        finally:
            sentinel.close()


def run_self_check(res: Results, exe: Path, telemetry: dict) -> subprocess.CompletedProcess:
    """`exe --self-check`: it imports onnxruntime and builds the voice-filter model, so it gets a fresh HOME and TMPDIR,
    looked at after, and every proxy variable at a sentinel watched for its whole life."""
    sc_root = Path(tempfile.mkdtemp(prefix="ao-worker-smoke-selfcheck-"))
    sc_sentinel = Sentinel()
    try:
        for d in ("home", "tmp"):
            (sc_root / d).mkdir()
        sc_env = {"PATH": os.devnull, "HOME": str(sc_root / "home"), "TMPDIR": str(sc_root / "tmp"),
                  "NO_PROXY": "", "no_proxy": ""}
        for k in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"):
            sc_env[k] = sc_sentinel.url
        r = subprocess.run([str(exe), "--self-check"], capture_output=True, text=True, env=sc_env, timeout=120)
        check_telemetry_files(res, "self-check", sc_root / "home", sc_root / "tmp")
        net = sc_sentinel.unexpected()
        telemetry.setdefault("unexpected", []).extend(net)
        res.check("self-check: no network request during its whole life", not net, net or None)
    finally:
        sc_sentinel.close()
        shutil.rmtree(sc_root, ignore_errors=True)
    return r


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--worker", required=True, type=Path, help="the packaged ao-worker executable")
    ap.add_argument("--models-dir", type=Path, default=Path(os.environ.get("AO_SMOKE_MODELS_DIR") or Path.home() / ".cache" / "ao-worker-smoke-models"),
                    help="where the tiny model is kept between runs (outside the bundle)")
    ap.add_argument("--no-model-download", action="store_true")
    ap.add_argument("--allow-missing", default="", help=f"comma-separated absences reported as skips instead of failures: {', '.join(ABSENCES)}")
    ap.add_argument("--report", type=Path)
    ap.add_argument("--gallery-dl-wheel", type=Path, help="the pinned gallery-dl wheel (ao_worker/toolpins.py), to check the bundle runs it")
    ap.add_argument("--telemetry-control", action="store_true",
                    help="also run the control first: onnxruntime alone in this Python without the switch (FR-872), "
                         "gone within 3 s of its start; fails the run when it is not in time or writes no file, and the "
                         "program's file checks also look where it wrote (CI passes it)")
    args = ap.parse_args()
    allow = {x.strip() for x in args.allow_missing.split(",") if x.strip()}
    if allow - set(ABSENCES):
        ap.error(f"--allow-missing takes {', '.join(ABSENCES)}; not {', '.join(sorted(allow - set(ABSENCES)))}")
    exe = args.worker.resolve()
    res = Results(allow)

    # FR-872: the places outside the smoke root the voice filter's library may use, before anything runs.
    first_listing = real_listing()
    telemetry = res.info.setdefault("telemetry", {})
    if args.telemetry_control:
        # The control runs FIRST, before the program is started at all; the program's file checks then look at exactly
        # the places it revealed too (res.revealed).
        control = telemetry_control(first_listing)
        telemetry["control"] = control
        control_checks(res, control)
    real_extra = [Path(f) for f in res.revealed["real"]]
    program_listing = real_listing(real_extra)  # after the control, before the program first runs
    r = run_self_check(res, exe, telemetry)
    try:
        sc = json.loads(r.stdout)
    except ValueError:
        sc = {"ok": False, "stdout": r.stdout[-500:], "stderr": r.stderr[-500:]}
    res.check("self-check imports every native library (incl. pikepdf, rawpy, onnxruntime, cryptography, Silero VAD)", sc.get("ok"), sc.get("failed") or None)
    tls = (sc.get("versions") or {}).get("tls")
    res.check("the downloads trust the app's own certificate authorities, with the machine's default paths absent (R476)",
              bool(tls) and "tls" not in (sc.get("failed") or {}), tls or (sc.get("failed") or {}).get("tls") or "no tls item in the self-check")
    res.info["selfCheck"] = sc.get("versions")
    r = subprocess.run([str(exe), "-m", "gallery_dl", "--version"], capture_output=True, text=True, env={"PATH": os.devnull}, timeout=60)
    res.check("gallery-dl is not inside the bundle (GPL-2.0-only; a first-use download)", r.returncode != 0, r.stdout.strip() or r.stderr[-300:])
    name = "a downloaded gallery-dl runs with the bundle's Python (`ao-worker -m gallery_dl`, AO_GALLERYDL_LIB)"
    if args.gallery_dl_wheel:
        lib = Path(tempfile.mkdtemp(prefix="ao-smoke-gdl-")) / "lib"
        import zipfile

        with zipfile.ZipFile(args.gallery_dl_wheel) as z:
            z.extractall(lib)  # our own pinned wheel, checked by the caller
        env = {"PATH": os.devnull, "AO_GALLERYDL_LIB": str(lib)}
        r = subprocess.run([str(exe), "-m", "gallery_dl", "--version"], capture_output=True, text=True, env=env, timeout=60)
        res.check(name, r.returncode == 0, r.stdout.strip() or r.stderr[-300:])
        r = subprocess.run([str(exe), "-m", "gallery_dl", "--list-extractors"], capture_output=True, text=True, env=env, timeout=120)
        res.check("the downloaded gallery-dl finds its extractors and the standard library it needs", r.returncode == 0 and "instagram" in r.stdout.lower(),
                  f"{r.stdout.count(chr(10))} lines" if r.returncode == 0 else r.stderr[-300:])
    else:
        # Optional (R152): without a wheel there is nothing of gallery-dl's to run; run 1 checks that a
        # capture needing it reports it as not installed.
        res.info["galleryDlWheelCheck"] = "not run (no --gallery-dl-wheel)"
    r = subprocess.run([str(exe), "--version"], capture_output=True, text=True, env={"PATH": os.devnull}, timeout=60)
    res.check("anything else is refused (not a general interpreter)", r.returncode == 2, r.returncode)

    args.models_dir.mkdir(parents=True, exist_ok=True)
    have_model, how = ensure_model(args.models_dir, not args.no_model_download)
    res.info["model"] = how
    print(f"model: {how}", flush=True)
    # Importing the installed ao_worker for the native check sets HF_HUB_OFFLINE in this process.
    if sys.platform == "darwin":
        run_darwin_external_catalogue(res, exe)

    with tempfile.TemporaryDirectory(prefix="ao-worker-smoke-") as tmp:
        root = Path(tmp)
        fxdir = root / "fixtures"
        fxdir.mkdir()
        fx = make_fixtures(fxdir, shutil.which("ffmpeg"))
        run_without_tools(res, exe, root, fx)
        run_with_tools(res, exe, root, fx, args.models_dir, have_model)

    # FR-872: nothing new or changed where the library may write when it ignores HOME and TMPDIR, nor at the real
    # places where the control wrote.
    changed = listing_changes(program_listing, real_listing(real_extra))
    telemetry.setdefault("files", []).extend(changed)
    res.check("nothing new or changed in the real user's folders the voice filter's library may use "
              "(~/Library/Caches, ~/.cache, ~/Library/Application Support: Microsoft/DeveloperTools/.onnxruntime; "
              ".ses in the temp folder and /tmp; the real places where the control wrote)", not changed, changed or None)
    if "control" in telemetry:
        print(f"telemetry control: {telemetry['control']}", flush=True)
    line = telemetry_line(telemetry)
    res.info["telemetryLine"] = line
    print(line, flush=True)

    failed = res.failed
    skipped = [c["name"] for c in res.checks if c["status"] == "skipped"]
    res.info["ok"] = not failed
    if args.report:
        args.report.write_text(json.dumps({"checks": res.checks, "info": res.info}, indent=1, default=str))
    passed = sum(c["status"] == "pass" for c in res.checks)
    print(f"smoke test: {'PASSED' if not failed else 'FAILED'} ({passed}/{len(res.checks)} checks passed"
          + (f", {len(skipped)} SKIPPED: {'; '.join(skipped)}" if skipped else "") + ")"
          + (f"; failed: {'; '.join(failed)}" if failed else ""), flush=True)
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(main())
