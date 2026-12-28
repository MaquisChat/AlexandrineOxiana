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


# ---------- FR-1184: the download tools make the folder of every file they write, with every folder above it ----------

URL = "https://www.youtube.com/watch?v=abc123"
PICTURES = "https://www.instagram.com/p/XYZ/"
NOT_THERE = {"code": "INTERNAL", "message": "FileNotFoundError in capture.download"}


def library(tmp_path) -> tuple[Path, Path]:
    """A library in its place, with the folder it made for a download."""
    old = tmp_path / "Library"
    out = old / ".tmp" / "capture-1"
    out.mkdir(parents=True)
    return old, out


def goes_away(monkeypatch, old: Path, how: str, run: str = "first") -> None:
    """The stand-in tool renames or removes the library before its first write, as a person does in the Finder meanwhile."""
    monkeypatch.setenv("FAKE_MOVE_FIRST", str(old))
    monkeypatch.setenv("FAKE_MOVE_HOW", how)
    monkeypatch.setenv("FAKE_MOVE_RUN", run)


def pictures(monkeypatch) -> None:
    monkeypatch.setenv("AO_GALLERYDL_BIN", str(FAKE_BIN / "gallery-dl"))


def test_a_video_download_whose_library_is_renamed_while_the_tool_runs(worker, tmp_path, monkeypatch):
    """The tool holds the folder, not its name: its files land in the renamed library's `.tmp`, which that library sweeps
    when it is opened. Nothing is made at the old place, and the job ends as every job whose folder is gone."""
    old, out = library(tmp_path)
    goes_away(monkeypatch, old, "rename")
    job = worker.run("capture.download", URL, str(out), {"tool": "yt-dlp", "quality": "ready"})
    assert not old.exists()
    assert (job["status"], job["error"]) == ("failed", NOT_THERE)
    there = tmp_path / "Library.moved" / ".tmp" / "capture-1"
    assert sorted(p.name for p in there.iterdir()) == ["abc123.info.json", "abc123.mp4", "abc123.webp"]


def test_a_video_download_whose_library_is_removed_while_the_tool_runs(worker, tmp_path, monkeypatch):
    old, out = library(tmp_path)
    goes_away(monkeypatch, old, "remove")
    job = worker.run("capture.download", URL, str(out), {"tool": "yt-dlp", "quality": "ready"})
    assert not old.exists()
    assert (job["status"], job["error"]) == ("failed", NOT_THERE)


def test_a_picture_download_whose_library_is_renamed_while_the_tool_runs(worker, tmp_path, monkeypatch):
    """The tool ends well and knows of nothing: without a look at the folder the job would be done, with no files."""
    old, out = library(tmp_path)
    pictures(monkeypatch)
    goes_away(monkeypatch, old, "rename")
    job = worker.run("capture.download", PICTURES, str(out), {"tool": "gallery-dl"})
    assert not old.exists()
    assert (job["status"], job["error"]) == ("failed", NOT_THERE)
    there = tmp_path / "Library.moved" / ".tmp" / "capture-1"
    assert sorted(p.name for p in there.iterdir()) == ["post_1.jpg", "post_1.jpg.json"]


def test_a_picture_download_whose_library_is_removed_while_the_tool_runs(worker, tmp_path, monkeypatch):
    old, out = library(tmp_path)
    pictures(monkeypatch)
    goes_away(monkeypatch, old, "remove")
    job = worker.run("capture.download", PICTURES, str(out), {"tool": "gallery-dl"})
    assert not old.exists()
    assert (job["status"], job["error"]) == ("failed", NOT_THERE)


def test_a_video_download_whose_library_is_renamed_while_the_captions_are_fetched(worker, tmp_path, monkeypatch):
    """The captions come by a second run of the tool, which makes folders as the first does."""
    old, out = library(tmp_path)
    argv_file = tmp_path / "argv.json"
    monkeypatch.setenv("FAKE_ARGV_FILE", str(argv_file))
    goes_away(monkeypatch, old, "rename", run="caption")
    job = worker.run("capture.download", URL, str(out), {"tool": "yt-dlp", "quality": "ready"})
    assert Path(f"{argv_file}.caption").exists()  # the second run was reached
    assert not old.exists()
    assert (job["status"], job["error"]) == ("failed", NOT_THERE)
    there = tmp_path / "Library.moved" / ".tmp" / "capture-1"
    assert {"abc123.mp4", "abc123.de.vtt"} <= {p.name for p in there.iterdir()}


def test_a_list_whose_library_is_renamed_while_the_tool_runs(worker, tmp_path, monkeypatch):
    old, out = library(tmp_path)
    goes_away(monkeypatch, old, "rename")
    job = worker.run("capture.download", "https://www.youtube.com/@someone/videos", str(out), {"tool": "yt-dlp", "flatList": True})
    assert not old.exists()
    assert (job["status"], job["error"]) == ("failed", NOT_THERE)


def test_the_tools_are_started_in_the_folder_and_are_given_no_path_into_the_library_to_write_to(worker, tmp_path, monkeypatch):
    import json

    old, out = library(tmp_path)
    argv_file = tmp_path / "argv.json"
    monkeypatch.setenv("FAKE_ARGV_FILE", str(argv_file))
    monkeypatch.setenv("FAKE_ENV_FILE", str(tmp_path / "env.json"))
    job = worker.run("capture.download", URL, str(out), {"tool": "yt-dlp", "quality": "ready"})
    assert job["status"] == "done", job
    # The folder holds files from the internet: Python loads no code from the folder it is started in (the caption run's here).
    assert json.loads((tmp_path / "env.json").read_text())["PYTHONSAFEPATH"] == "1"
    first, caption = (json.loads(Path(f).read_text()) for f in (argv_file, f"{argv_file}.caption"))
    assert [a for a in first if str(old) in a] == []
    # The details file of the first run is read, not written.
    assert [a for a in caption if str(old) in a] == [str(out / "abc123.info.json")]
    assert caption[caption.index(str(out / "abc123.info.json")) - 1] == "--load-info-json"
    assert first[first.index("-o") + 1] == caption[caption.index("-o") + 1] == "%(id)s.%(ext)s"
    for run in (argv_file, f"{argv_file}.caption"):
        assert os.path.realpath(Path(f"{run}.cwd").read_text()) == os.path.realpath(out)
    # What the job tells of its files is whole paths, as before.
    assert job["result"]["output"] == str(out) and all(os.path.dirname(f) == str(out) for f in job["result"]["meta"]["files"])

    # A run with no second one after it: the first run's own surroundings (the caption run writes over the file above).
    (tmp_path / "env.json").unlink()
    Path(f"{argv_file}.caption").unlink()
    job = worker.run("capture.download", URL, str(old / ".tmp" / "capture-3"), {"tool": "yt-dlp", "metadataOnly": True})
    assert job["status"] == "done" and not Path(f"{argv_file}.caption").exists(), job
    assert json.loads((tmp_path / "env.json").read_text())["PYTHONSAFEPATH"] == "1"

    pictures(monkeypatch)
    out2 = old / ".tmp" / "capture-2"
    job = worker.run("capture.download", PICTURES, str(out2), {"tool": "gallery-dl"})
    assert job["status"] == "done", job
    args = json.loads(argv_file.read_text())
    assert [a for a in args if str(old) in a] == [] and args[args.index("-D") + 1] == "."
    assert os.path.realpath(Path(f"{argv_file}.cwd").read_text()) == os.path.realpath(out2)
    assert [os.path.dirname(f) for f in job["result"]["meta"]["files"]] == [str(out2)]


def test_programs_found_by_a_relative_folder_on_the_path_are_still_found_from_the_jobs_folder(worker, tmp_path, monkeypatch):
    """PATH may name a folder relative to where the helper runs. The tool is started in the job's folder: it, and the
    programs it is told of, are named whole, or they would be looked for from there."""
    import json

    old, out = library(tmp_path)
    progs = tmp_path / "progs"
    progs.mkdir()
    (progs / "yt-dlp").symlink_to(FAKE_BIN / "yt-dlp")
    for name in ("ffmpeg", "deno"):
        (progs / name).write_text("#!/bin/sh\nexit 0\n")
        (progs / name).chmod(0o755)
    monkeypatch.chdir(tmp_path)
    rest = [d for d in os.environ["PATH"].split(os.pathsep) if d != str(FAKE_BIN)]
    monkeypatch.setenv("PATH", os.pathsep.join(["progs", *rest]))
    argv_file = tmp_path / "argv.json"
    monkeypatch.setenv("FAKE_ARGV_FILE", str(argv_file))
    job = worker.run("capture.download", URL, str(out), {"tool": "yt-dlp", "quality": "ready"})
    assert job["status"] == "done", job
    args = json.loads(argv_file.read_text())
    assert args[args.index("--ffmpeg-location") + 1] == str(progs / "ffmpeg")
    assert args[args.index("--js-runtimes") + 1] == f"deno:{progs / 'deno'}"
