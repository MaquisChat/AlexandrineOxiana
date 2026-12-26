"""FR-1165: a job writes into the library. When the library's folder was moved or renamed meanwhile, the job makes nothing at
the old place: an empty folder there would keep the library from being named back. It ends with the error of a folder that is
not there."""
import os
import time
from pathlib import Path

import pytest
from PIL import Image

from conftest import FAKE_BIN
from ao_worker import image_proxy, ocr, video_proxy
from ao_worker.jobs import Job, JobContext, JobManager
from test_transcribe_cancel import StandInModel, run_job


def moved(tmp_path) -> tuple[Path, Path]:
    """A library's old place, which is gone, and the folder within it that the library had made for a job's output."""
    old = tmp_path / "Library"
    return old, old / ".tmp" / "job" / "out"


def end(type_: str, handler, src: Path, out: Path, params: dict | None = None) -> Job:
    mgr = JobManager({type_: handler})
    job = mgr.submit(type_, str(src), str(out), params or {})
    deadline = time.monotonic() + 30
    while job.status not in ("done", "failed", "cancelled"):
        assert time.monotonic() < deadline, job.status
        time.sleep(0.01)
    mgr.shutdown()
    return job


def test_the_scratch_folder_of_a_job(tmp_path):
    old, out = moved(tmp_path)
    ctx = JobContext(Job(id="j-1", type="t", input="/in", output=str(out / "x.bin"), params={}))
    with pytest.raises(FileNotFoundError):
        ctx.workdir
    assert not old.exists()


def test_a_picture(tmp_path):
    old, out = moved(tmp_path)
    src = tmp_path / "in.png"
    Image.new("RGB", (8, 8)).save(src)
    job = end("image.proxy", image_proxy.run, src, out / "x.jpg")
    assert (job.status, job.error) == ("failed", {"code": "INTERNAL", "message": "FileNotFoundError in image.proxy"})
    assert not old.exists()


def test_a_video(tmp_path, monkeypatch):
    old, out = moved(tmp_path)
    src = tmp_path / "in.mov"
    src.write_bytes(b"film")
    monkeypatch.setattr(video_proxy, "_program", lambda name: name)
    monkeypatch.setattr(video_proxy, "probe", lambda *_a: {"streams": [{"codec_type": "video"}], "format": {}})
    job = end("video.proxy", video_proxy.run, src, out / "x.mp4")
    assert (job.status, job.error) == ("failed", {"code": "INTERNAL", "message": "FileNotFoundError in video.proxy"})
    assert not old.exists()


def test_a_scan(tmp_path, monkeypatch):
    from ao_worker import tools

    old, out = moved(tmp_path)
    src = tmp_path / "in.pdf"
    src.write_bytes(b"%PDF-1.4")
    monkeypatch.setattr(tools, "which", lambda name: f"/usr/bin/{name}")
    monkeypatch.setattr(ocr, "pages_to_redo", lambda *_a: None)
    monkeypatch.setenv("AO_OCRMYPDF_BIN", str(FAKE_BIN / "fake-ocrmypdf"))
    job = end("pdf.ocr", ocr.run, src, out / "x.pdf")
    assert (job.status, job.error) == ("failed", {"code": "INTERNAL", "message": "FileNotFoundError in pdf.ocr"})
    assert not old.exists()


def test_a_download(worker, tmp_path):
    old, out = moved(tmp_path)
    job = worker.run("capture.download", "https://example.com/v", str(out), {"tool": "yt-dlp"})
    assert (job["status"], job["error"]) == ("failed", {"code": "INTERNAL", "message": "FileNotFoundError in capture.download"})
    assert not old.exists()


def test_a_transcription_whose_library_is_moved_while_it_runs(monkeypatch, tmp_path):
    """Its output folder is made at its end, long after its beginning."""
    old = tmp_path / "Library"
    job_folder = old / ".tmp" / "job"
    job_folder.mkdir(parents=True)

    def move(_n):
        if old.exists():
            os.rename(old, tmp_path / "Renamed")

    job, out = run_job(monkeypatch, job_folder, StandInModel(on_detect=move))
    assert out == job_folder / "out"
    assert (job.status, job.error) == ("failed", {"code": "INTERNAL", "message": "FileNotFoundError in audio.transcribe"})
    assert not old.exists()


@pytest.mark.parametrize("there", [True, False], ids=["the folder is there", "only the one it lies in is there"])
def test_with_the_library_in_its_place_the_last_folder_is_made_as_before(tmp_path, there):
    out = tmp_path / "Library" / ".tmp" / "job" / "out"
    (out if there else out.parent).mkdir(parents=True)
    src = tmp_path / "in.png"
    Image.new("RGB", (8, 8)).save(src)
    job = end("image.proxy", image_proxy.run, src, out / "x.jpg")
    assert job.status == "done", job.error
    assert [p.name for p in out.iterdir()] == ["x.jpg"]
