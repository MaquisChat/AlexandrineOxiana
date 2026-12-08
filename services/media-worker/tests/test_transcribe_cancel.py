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
    """Answers like faster-whisper's WhisperModel: segments over the whole audio, one language per window.

    `texts` (FR-825 point 4): the segments' texts, used in turn (default: "words <t>")."""

    def __init__(self, on_detect=None, texts: list[str] | None = None):
        self.detects = 0
        self.on_detect = on_detect
        self.texts = texts

    def transcribe(self, audio, **_kw):
        n = len(audio) // transcribe.SAMPLE_RATE
        text = (lambda i, t: self.texts[i % len(self.texts)]) if self.texts else (lambda i, t: f"words {t}")
        segs = [
            SimpleNamespace(start=float(t), end=float(t + 10), text=text(i, t), avg_logprob=-0.2, no_speech_prob=0.01, compression_ratio=1.2, words=None)
            for i, t in enumerate(range(0, n, 10))
        ]
        return iter(segs), SimpleNamespace(language="en")

    def detect_language(self, _speech):
        self.detects += 1
        if self.on_detect:
            self.on_detect(self.detects)
        return "en", 0.99, []


DEFAULT_PARAMS = {"model": "tiny", "language": "auto"}


def run_job(monkeypatch, tmp_path, model: StandInModel, *, on_decode=None, on_regions=None, loads: list | None = None, params: dict | None = None,
            cancel_after_return: bool = True):
    audio = np.zeros(WINDOWS * transcribe.WINDOW_SEC * transcribe.SAMPLE_RATE, dtype=np.float32)
    src = tmp_path / "in.wav"
    src.write_bytes(b"RIFF")
    out = tmp_path / "out"
    mgr = JobManager({"audio.transcribe": transcribe.run}, cancel_after_return=cancel_after_return)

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
    job = mgr.submit("audio.transcribe", str(src), str(out), dict(DEFAULT_PARAMS) if params is None else params)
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


# ---------- FR-825 point 4: with `returnText` the two texts come back in the result and nothing is written ----------

# Accents, a right-to-left script and an emoji (the participant's words, as the in-memory delivery must carry them).
WORDS = ["Café, naïve Größe déjà vu", "مرحبا بالعالم שלום עולם", "on the record 🎙️ today"]


def _files_under(folder) -> list[str]:
    return sorted(str(p.relative_to(folder)) for p in folder.rglob("*") if p.is_file())


def test_return_text_writes_nothing_and_returns_both_texts(monkeypatch, tmp_path):
    (tmp_path / "flag").mkdir()
    (tmp_path / "files").mkdir()
    flagged, out = run_job(monkeypatch, tmp_path / "flag", StandInModel(texts=WORDS), params={**DEFAULT_PARAMS, "returnText": True})
    plain, files_out = run_job(monkeypatch, tmp_path / "files", StandInModel(texts=WORDS))
    assert flagged.status == "done", flagged.error
    assert plain.status == "done", plain.error
    # With the flag: no output folder and nothing new beside the input.
    assert not out.exists()
    assert _files_under(tmp_path / "flag") == ["in.wav"]
    texts = flagged.result["texts"]
    assert set(texts) == {"segments.json", "transcript.vtt"}
    # Byte for byte what the same run writes without the flag (same serialisation).
    for name in ("segments.json", "transcript.vtt"):
        assert texts[name].encode("utf-8") == (files_out / name).read_bytes()
    assert WORDS[1] in texts["transcript.vtt"]
    assert flagged.result["meta"] == plain.result["meta"]
    assert "texts" not in plain.result


def test_return_text_cancel_in_the_last_flagging_call_returns_no_text(monkeypatch, tmp_path):
    """As the R866 5 test above, with the flag: the cancel inside the last segment of the flagging is seen before the
    texts are returned."""
    mgr_box: dict = {}
    real_flag = hallucination.flag_segments
    seen = {"checks": 0, "segments": 0}

    def spy(segments, regions, check_cancelled=None):
        seen["segments"] = len(segments)

        def check():
            if check_cancelled is not None:
                check_cancelled()
            seen["checks"] += 1
            if seen["checks"] == len(segments):
                cancel_all(mgr_box["mgr"])

        return real_flag(segments, regions, check)

    monkeypatch.setattr(transcribe, "flag_segments", spy)
    job, out = run_job(monkeypatch, tmp_path, StandInModel(texts=WORDS), on_decode=lambda m: mgr_box.setdefault("mgr", m),
                       params={**DEFAULT_PARAMS, "returnText": True})
    assert seen["segments"] > 0 and seen["checks"] == seen["segments"]
    assert job.status == "cancelled"
    assert job.result is None
    assert not out.exists()


def test_return_text_the_handler_itself_sees_the_cancel_before_returning_text(monkeypatch, tmp_path):
    """F2 (R28 fix round): as the test above, on a manager that does NOT turn a handler's return after a cancel into
    `cancelled` (`cancel_after_return=False`): the handler's own last `check_cancelled` comes before the texts are
    returned, so the job still ends cancelled with no result."""
    mgr_box: dict = {}
    real_flag = hallucination.flag_segments
    seen = {"checks": 0, "segments": 0}

    def spy(segments, regions, check_cancelled=None):
        seen["segments"] = len(segments)

        def check():
            if check_cancelled is not None:
                check_cancelled()
            seen["checks"] += 1
            if seen["checks"] == len(segments):
                cancel_all(mgr_box["mgr"])

        return real_flag(segments, regions, check)

    monkeypatch.setattr(transcribe, "flag_segments", spy)
    job, out = run_job(monkeypatch, tmp_path, StandInModel(texts=WORDS), on_decode=lambda m: mgr_box.setdefault("mgr", m),
                       params={**DEFAULT_PARAMS, "returnText": True}, cancel_after_return=False)
    assert mgr_box["mgr"].cancel_after_return is False
    assert seen["segments"] > 0 and seen["checks"] == seen["segments"]
    assert job.status == "cancelled"
    assert job.result is None
    assert not out.exists()


def test_return_text_lone_surrogate_fails_like_files(monkeypatch, tmp_path):
    """A text the files could not hold (a lone surrogate) fails the job the same way with the flag as without it."""
    (tmp_path / "flag").mkdir()
    (tmp_path / "files").mkdir()
    bad = ["fine words", "broken \ud800 text"]
    flagged, out = run_job(monkeypatch, tmp_path / "flag", StandInModel(texts=bad), params={**DEFAULT_PARAMS, "returnText": True})
    plain, _ = run_job(monkeypatch, tmp_path / "files", StandInModel(texts=bad))
    assert plain.status == "failed" and plain.error["code"] == "INTERNAL"
    assert flagged.status == "failed" and flagged.error["code"] == "INTERNAL"
    assert flagged.result is None
    assert not out.exists()
