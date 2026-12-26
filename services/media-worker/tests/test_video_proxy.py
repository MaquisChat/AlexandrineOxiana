import json
import os
import subprocess

import pytest


def probe(path):
    out = subprocess.run(["ffprobe", "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(path)],
                         check=True, capture_output=True, text=True).stdout
    return json.loads(out)


def tags(info):
    return {k.lower(): v for k, v in info["format"].get("tags", {}).items()}


def test_fixture_has_location(mov_with_location):
    assert "location" in tags(probe(mov_with_location))


def test_mov_to_mp4_strip_location(worker, mov_with_location, tmp_path):
    out = tmp_path / "proxy.mp4"
    job = worker.run("video.proxy", str(mov_with_location), str(out), {"location": "strip", "maxHeight": 720}, timeout=300)
    assert job["status"] == "done", job
    info = probe(out)
    streams = {s["codec_type"]: s for s in info["streams"]}
    assert streams["video"]["codec_name"] == "h264"
    assert streams["audio"]["codec_name"] == "aac"
    assert streams["video"]["height"] == 720
    assert "mp4" in info["format"]["format_name"]
    t = tags(info)
    assert not any("location" in k or "xyz" in k for k in t), t
    assert t.get("creation_time", "").startswith("2026-03-14T14:15:30")
    assert job["progress"] == 1
    meta = job["result"]["meta"]
    assert 2.5 < meta["durationSec"] < 3.5


def test_mov_to_mp4_coarsen_location(worker, mov_with_location, tmp_path):
    out = tmp_path / "proxy.mp4"
    job = worker.run("video.proxy", str(mov_with_location), str(out), {"location": "coarsen"}, timeout=300)
    assert job["status"] == "done", job
    t = tags(probe(out))
    # ffmpeg's MP4 muxer re-formats the ISO 6709 string with 4 decimals ("+40.7000-074.0000/"):
    # compare the values; the precision beyond one decimal must be gone.
    from ao_worker.location import parse_iso6709

    assert parse_iso6709(t["location"]) == (40.7, -74.0), t["location"]
    assert not any(k != "location" and ("location" in k or "xyz" in k) and parse_iso6709(v) not in (None, (40.7, -74.0)) for k, v in t.items()), t


def test_mov_to_mp4_keep_location(worker, mov_with_location, tmp_path):
    out = tmp_path / "proxy.mp4"
    job = worker.run("video.proxy", str(mov_with_location), str(out), {"location": "keep"}, timeout=300)
    assert job["status"] == "done", job
    assert tags(probe(out))["location"] == "+40.7128-074.0060/"


def test_faststart_moov_before_mdat(worker, mov_with_location, tmp_path):
    out = tmp_path / "proxy.mp4"
    worker.run("video.proxy", str(mov_with_location), str(out), {"location": "strip"}, timeout=300)
    data = out.read_bytes()
    assert data.find(b"moov") < data.find(b"mdat")


def test_odd_source_height_gives_even_output_and_no_workdir_left(worker, tmp_path):
    src = tmp_path / "odd.mov"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x241:rate=10:duration=1",
                    "-c:v", "mpeg4", "-pix_fmt", "yuv420p", str(src)], check=True)
    out = tmp_path / "o.mp4"
    job = worker.run("video.proxy", str(src), str(out), {"location": "strip"}, timeout=120)
    assert job["status"] == "done", job
    assert probe(out)["streams"][0]["height"] == 240
    assert not any(p.name.startswith(".work-") for p in tmp_path.iterdir())


def _mov_with_apple_location(path):
    """An iPhone-style MOV: the location only in the Apple key (com.apple.quicktime.location.ISO6709) and ©xyz."""
    subprocess.run(
        [
            "ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=10:duration=1",
            "-c:v", "mpeg4", "-movflags", "use_metadata_tags",
            "-metadata", "com.apple.quicktime.location.ISO6709=+40.7128-074.0060+010.000/",
            "-metadata", "location=+40.7128-074.0060/",
            "-metadata", "com.apple.quicktime.make=Apple",
            str(path),
        ],
        check=True,
    )


def test_apple_location_key_coarsened(worker, tmp_path):
    from ao_worker.location import parse_iso6709

    src = tmp_path / "IMG_0001.MOV"
    _mov_with_apple_location(src)
    assert "com.apple.quicktime.location.iso6709" in tags(probe(src))
    out = tmp_path / "o.mp4"
    job = worker.run("video.proxy", str(src), str(out), {"location": "coarsen"}, timeout=300)
    assert job["status"] == "done", job
    t = tags(probe(out))
    located = {k: v for k, v in t.items() if "location" in k or "xyz" in k}
    assert located, t
    for v in located.values():
        assert parse_iso6709(v) == (40.7, -74.0), located
    assert t.get("com.apple.quicktime.make") == "Apple"


def test_apple_location_key_stripped(worker, tmp_path):
    src = tmp_path / "IMG_0001.MOV"
    _mov_with_apple_location(src)
    out = tmp_path / "o.mp4"
    job = worker.run("video.proxy", str(src), str(out), {"location": "strip"}, timeout=300)
    assert job["status"] == "done", job
    t = tags(probe(out))
    assert not any("location" in k or "xyz" in k for k in t), t
    assert b"+40.7128" not in out.read_bytes()


@pytest.mark.parametrize("ends, code", [
    ("kill -9 $$", "FFMPEG_FAILED"),
    ("echo 'a.mov: Cannot allocate memory' >&2; exit 1", "FFMPEG_FAILED"),
    ("echo 'a.mov: Invalid data found when processing input' >&2; exit 1", "UNSUPPORTED_INPUT"),
])
def test_only_a_file_that_cannot_be_read_is_called_unreadable(worker, tmp_path, monkeypatch, ends, code):
    """FR-1059: UNSUPPORTED_INPUT is final in the library; what may pass gets another attempt."""
    bin_ = tmp_path / "bin"
    bin_.mkdir()
    for name in ("ffmpeg", "ffprobe"):
        (bin_ / name).write_text(f"#!/bin/sh\n{ends}\n")
        (bin_ / name).chmod(0o755)
    monkeypatch.setenv("PATH", f"{bin_}{os.pathsep}{os.environ['PATH']}")
    src = tmp_path / "a.mov"
    src.write_bytes(b"video")
    job = worker.run("video.proxy", str(src), str(tmp_path / "o.mp4"), {})
    assert job["error"]["code"] == code, job


IO_ERROR = "echo 'a.mkv: Input/output error' >&2; exit 1"


def _ffprobe(monkeypatch, tmp_path, script: str) -> None:
    bin_ = tmp_path / "bin"
    bin_.mkdir()
    (bin_ / "ffprobe").write_text(f"#!/bin/sh\n{script}\n")
    (bin_ / "ffprobe").chmod(0o755)
    monkeypatch.setenv("PATH", f"{bin_}{os.pathsep}{os.environ['PATH']}")


def test_a_video_cut_off_near_its_start_is_unreadable(worker, tmp_path):
    """FR-1059: of such a file, on a sound disk, the real ffprobe says "Input/output error"."""
    whole = tmp_path / "whole.mkv"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc=d=1:s=64x48:r=5", "-c:v", "mpeg4", str(whole)], check=True)
    src = tmp_path / "cut.mkv"
    src.write_bytes(whole.read_bytes()[:200])
    said = subprocess.run(["ffprobe", "-v", "error", str(src)], capture_output=True, text=True).stderr
    assert "Input/output error" in said
    assert worker.run("video.proxy", str(src), str(tmp_path / "o.mp4"), {})["error"]["code"] == "UNSUPPORTED_INPUT"


def test_a_video_the_disk_does_not_give_out_is_not_called_unreadable(worker, tmp_path, monkeypatch):
    from ao_worker import video_proxy

    _ffprobe(monkeypatch, tmp_path, IO_ERROR)

    def fails(*_a, **_k):
        raise OSError(5, "Input/output error")

    monkeypatch.setattr(video_proxy, "open", fails, raising=False)
    src = tmp_path / "a.mkv"
    src.write_bytes(b"video")
    assert worker.run("video.proxy", str(src), str(tmp_path / "o.mp4"), {})["error"]["code"] == "FFMPEG_FAILED"


def test_a_read_error_that_has_passed_is_not_held_against_the_video(worker_env, tmp_path, monkeypatch):
    from ao_worker import video_proxy

    _ffprobe(monkeypatch, tmp_path, f"[ -e '{tmp_path}/once' ] && {{ echo '{{}}'; exit 0; }}\ntouch '{tmp_path}/once'\n{IO_ERROR}")
    src = tmp_path / "a.mkv"
    src.write_bytes(b"video")
    assert video_proxy.probe(src) == {}


def test_a_second_look_that_was_stopped_does_not_make_the_failure_final(worker, tmp_path, monkeypatch):
    _ffprobe(monkeypatch, tmp_path, f"[ -e '{tmp_path}/once' ] && kill -9 $$\ntouch '{tmp_path}/once'\n{IO_ERROR}")
    src = tmp_path / "a.mkv"
    src.write_bytes(b"video")
    assert worker.run("video.proxy", str(src), str(tmp_path / "o.mp4"), {})["error"]["code"] == "FFMPEG_FAILED"
