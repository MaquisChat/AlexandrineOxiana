"""FR-825 (R852 8): a cancelled transcription stops between the stages and windows it works through, writes nothing
more into its output folder and ends as `cancelled`. A stand-in model (no faster-whisper model on disk) and stand-in
audio; the job runs in the worker's own JobManager, cancelled the worker's own way (`JobManager.cancel`)."""
from __future__ import annotations

import time
from types import SimpleNamespace

import numpy as np
import pytest

from ao_worker import hallucination, transcribe
from ao_worker.jobs import JobCancelled, JobManager

WINDOWS = 8


class StandInModel:
    """Answers like faster-whisper's WhisperModel: segments over the whole audio, one language per window."""

    def __init__(self, on_detect=None):
        self.detects = 0
        self.on_detect = on_detect

    def transcribe(self, audio, **_kw):
        n = len(audio) // transcribe.SAMPLE_RATE
        segs = [
            SimpleNamespace(start=float(t), end=float(t + 10), text=f"words {t}", avg_logprob=-0.2, no_speech_prob=0.01, compression_ratio=1.2, words=None)
            for t in range(0, n, 10)
        ]
        return iter(segs), SimpleNamespace(language="en")

    def detect_language(self, _speech):
        self.detects += 1
        if self.on_detect:
            self.on_detect(self.detects)
        return "en", 0.99, []


def run_job(monkeypatch, tmp_path, model: StandInModel, *, on_decode=None, on_regions=None, loads: list | None = None):
    audio = np.zeros(WINDOWS * transcribe.WINDOW_SEC * transcribe.SAMPLE_RATE, dtype=np.float32)
    src = tmp_path / "in.wav"
    src.write_bytes(b"RIFF")
    out = tmp_path / "out"
    mgr = JobManager({"audio.transcribe": transcribe.run})

    def decode(_path, sampling_rate):
        if on_decode:
            on_decode(mgr)
        return audio

    def regions(a):
        if on_regions:
            on_regions(mgr)
        return [(0.0, len(a) / transcribe.SAMPLE_RATE)]

    def load(name, compute_type):
        if loads is not None:
            loads.append(name)
        return model

    import faster_whisper

    monkeypatch.setattr(faster_whisper, "decode_audio", decode)
    monkeypatch.setattr(transcribe, "speech_regions", regions)
    monkeypatch.setattr(transcribe, "_load_model", load)
    job = mgr.submit("audio.transcribe", str(src), str(out), {"model": "tiny", "language": "auto"})
    deadline = time.monotonic() + 30
    while job.status not in ("done", "failed", "cancelled"):
        assert time.monotonic() < deadline, job.status
        time.sleep(0.01)
    mgr.shutdown()
    return job, out


def cancel_all(mgr: JobManager) -> None:
    for j in list(mgr.jobs.values()):
        mgr.cancel(j.id)


def test_uncancelled_stand_in_writes_its_outputs(monkeypatch, tmp_path):
    model = StandInModel()
    job, out = run_job(monkeypatch, tmp_path, model)
    assert job.status == "done", job.error
    assert model.detects == WINDOWS
    assert sorted(p.name for p in out.iterdir()) == ["segments.json", "transcript.vtt"]


def test_cancel_during_the_language_windows_ends_within_one_window_and_writes_nothing(monkeypatch, tmp_path):
    mgr_box: dict = {}

    def on_detect(n):
        if n == 2:
            cancel_all(mgr_box["mgr"])

    model = StandInModel(on_detect)

    def on_decode(mgr):
        mgr_box["mgr"] = mgr

    job, out = run_job(monkeypatch, tmp_path, model, on_decode=on_decode)
    assert job.status == "cancelled"
    assert model.detects == 2  # the window in hand ends; no further window is detected
    assert not out.exists()  # nothing written into the output folder


def test_cancel_during_decoding_stops_before_the_speech_regions_and_the_model(monkeypatch, tmp_path):
    loads: list = []
    seen: list = []
    model = StandInModel()
    job, out = run_job(monkeypatch, tmp_path, model, on_decode=cancel_all, on_regions=lambda _m: seen.append(1), loads=loads)
    assert job.status == "cancelled"
    assert seen == [] and loads == [] and model.detects == 0
    assert not out.exists()


def test_cancel_before_the_model_is_loaded_does_not_load_it(monkeypatch, tmp_path):
    loads: list = []
    model = StandInModel()
    job, out = run_job(monkeypatch, tmp_path, model, on_regions=cancel_all, loads=loads)
    assert job.status == "cancelled"
    assert loads == []
    assert not out.exists()


def test_cancel_after_the_last_window_stops_before_the_flagging_and_writes_nothing(monkeypatch, tmp_path):
    mgr_box: dict = {}
    flagged: list = []
    real_flag = hallucination.flag_segments

    def on_detect(n):
        if n == WINDOWS:
            cancel_all(mgr_box["mgr"])

    def spy(*a, **kw):
        flagged.append(1)
        return real_flag(*a, **kw)

    monkeypatch.setattr(transcribe, "flag_segments", spy)
    model = StandInModel(on_detect)
    job, out = run_job(monkeypatch, tmp_path, model, on_decode=lambda m: mgr_box.setdefault("mgr", m))
    assert job.status == "cancelled"
    assert model.detects == WINDOWS
    assert flagged == []
    assert not out.exists()


def test_cancel_in_the_last_flagging_call_stops_before_anything_is_written(monkeypatch, tmp_path):
    """R866 5 (M-4): a cancel that arrives inside the LAST segment of the flagging, after its own per-segment check, is
    seen by the check before the output folder is made: no output folder, no output file."""
    mgr_box: dict = {}
    real_flag = hallucination.flag_segments
    seen = {"checks": 0, "segments": 0}

    def spy(segments, regions, check_cancelled=None):
        seen["segments"] = len(segments)

        def check():
            if check_cancelled is not None:
                check_cancelled()  # the per-segment check passes ...
            seen["checks"] += 1
            if seen["checks"] == len(segments):
                cancel_all(mgr_box["mgr"])  # ... and the cancel arrives inside the last segment, after it

        return real_flag(segments, regions, check)

    monkeypatch.setattr(transcribe, "flag_segments", spy)
    model = StandInModel()
    job, out = run_job(monkeypatch, tmp_path, model, on_decode=lambda m: mgr_box.setdefault("mgr", m))
    assert seen["segments"] > 0 and seen["checks"] == seen["segments"]  # the flagging ran to its end
    assert job.status == "cancelled"
    assert not out.exists()  # no output folder, so no output file


def test_flagging_checks_for_a_cancel_between_segments():
    segs = [{"start": float(i), "end": float(i + 1), "text": f"w{i}", "avgLogprob": -0.1, "noSpeechProb": 0.0, "compressionRatio": 1.0} for i in range(10)]
    calls = {"n": 0}

    def check():
        calls["n"] += 1
        if calls["n"] == 3:
            raise JobCancelled()

    with pytest.raises(JobCancelled):
        hallucination.flag_segments(segs, [(0.0, 10.0)], check)
    assert calls["n"] == 3
    # Without a check it behaves as before.
    assert len(hallucination.flag_segments(segs, [(0.0, 10.0)])) == 10
